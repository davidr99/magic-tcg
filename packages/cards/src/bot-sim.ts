// Look-ahead for the computer opponent: try an option on a copy of the game, let everything resolve,
// and compare the boards. Used for cards whose text the hand-written heuristics do not know.
import {
  applyAction, completeBlocks, defOf, effectivePower, effectiveToughness, keywordsOf, opponentOf, reading, shuffle,
  type Action, type CardDef, type GameState, type PendingChoice, type Permanent, type PlayerId,
} from '@magic-tcg/engine';
import { emblemsValue, walkerValue } from './bot-walkers.js';

const known = new WeakMap<CardDef, boolean>();

/** Does the card use abilities only the look-ahead can judge? */
export function needsSim(def: CardDef): boolean {
  let v = known.get(def);
  if (v === undefined) {
    v = !!(def.triggers || def.cast || def.entersCounters || def.loyalty !== undefined || def.faces || def.faceOf || def.moreCounters || def.cloneOf) || /"q:|"kind":"(?:bonus|costLess|control|named|cond|may|per|animate|emblem|setLife|loseGame|doubleCounters|moveCounters|removeCounters|playerCounters|proliferate|populate|amass|bolster|explore|connive|incubate|divide|cumulative|switchPT|basePT|roleToken|payX|change|rule|replace|abilityLess|choose|nameChoice|gather|gatherUntil|take|place|moveAll|eachDoes|playerMay|flip|roll|vote|clash|copySpell|returnSpell|castFree|mayPlay|becomeCopy|exileIfDies|haste|untilNextTurn|drawReveal|venture|initiative|playFrom|topCard|reflex|recall)"|"per":/.test(JSON.stringify([def.targets, def.spellEffects, def.static, def.activated]));
    known.set(def, v);
  }
  return v;
}

function permValue(state: GameState, perm: Permanent, lasting: boolean): number {
  return baseValue(state, perm, lasting) + progress(state, perm);
}

/** What levels, a solved Case, a prepared spell and unread chapters are worth. */
function progress(state: GameState, perm: Permanent): number {
  const { marks, counters } = perm;
  const last = defOf(state, perm.id).saga?.last;
  return (marks?.classLevel ?? 0) * 1.2 + (marks?.solved ? 2.5 : 0) + (marks?.prepared ? 1.8 : 0) + Math.min(counters?.level ?? 0, 12) * 0.7
    + (last ? (last - (counters?.lore ?? 0)) * 0.8 : 0);
}

function baseValue(state: GameState, perm: Permanent, lasting: boolean): number {
  const def = defOf(state, perm.id);
  if (def.cardTypes.includes('planeswalker')) return walkerValue(state, perm);
  if (def.cardTypes.includes('creature') && !(lasting && perm.animatedFrom)) {
    let power = effectivePower(state, perm);
    let tough = effectiveToughness(state, perm);
    if (lasting) for (const m of perm.modifiers ?? []) if (m.expires === 'endOfTurn') { power -= m.power; tough -= m.toughness; }
    const kw = keywordsOf(state, perm);
    if (tough <= 0) return 0;
    if (perm.faceDown) tough += 0.8;
    const stuck = kw.has('cantAttack') || (kw.has('doesntUntap') && perm.tapped) ? 0.35 : 1;
    let v = 1.5 + (Math.max(0, power) * 1.3 + tough * 0.7) * stuck;
    for (const k of ['flying', 'deathtouch', 'lifelink', 'trample', 'firstStrike', 'doubleStrike', 'hexproof', 'indestructible', 'menace', 'unblockable', 'vigilance'] as const) if (kw.has(k)) v += 0.6 * stuck;
    if (def.mana || def.activated || def.triggers) v += 0.8;
    return v + (perm.stunned || perm.counters?.stun ? -0.8 : 0) + (perm.tapped ? -0.05 : 0);
  }
  if (def.cardTypes.includes('land')) return 2.2;
  return (perm.isToken ? 0.8 : 1.6) + def.manaValue * 0.5 + (perm.plus1Counters > 0 ? perm.plus1Counters * 0.8 : 0);
}

function sideValue(state: GameState, p: PlayerId, lasting: boolean): number {
  const ps = state.players[p];
  // Life matters more the less there is of it.
  let v = 6 * Math.log2(Math.max(1, ps.life + 2)) + Math.min(ps.hand.length, 8) * 2;
  for (const perm of ps.battlefield) v += permValue(state, perm, lasting);
  v += (ps.energy ?? 0) * 0.25 + (ps.playable?.length ?? 0) * 1.4 - (ps.poison ?? 0) * 1.2 + (ps.experience ?? 0) * 0.8;
  for (const [id, a] of Object.entries(ps.aside ?? {})) if (ps.exile.includes(id)) v += a.how === 'suspended' ? Math.max(1, 2.6 + defOf(state, id).manaValue * 0.4 - (a.time ?? 0) * 0.35) : 2.8;
  if (state.monarch === p) v += 2;
  if (ps.emblems) v += emblemsValue(state, p, lasting);
  if (ps.library.length < 5) v -= (5 - ps.library.length) * 2;
  return v;
}

/** How good the position is for `player`; `lasting` ignores effects that end this turn. */
export function evaluate(state: GameState, player: PlayerId, lasting: boolean): number {
  return reading(state, () => evaluateNow(state, player, lasting));
}
function evaluateNow(state: GameState, player: PlayerId, lasting: boolean): number {
  if (state.phase === 'ended') return state.winner === player ? 1000 : state.winner ? -1000 : 0;
  return sideValue(state, player, lasting) - sideValue(state, opponentOf(player), lasting);
}

export type Answer = (state: GameState, player: PlayerId, pending: PendingChoice, depth: number) => Action;

/** Moves the look-ahead may still try before the current decision settles for its defaults. */
let budget = 0;
export function setBudget(n: number): void { budget = n; }

/** Pass until the stack is empty (and combat is over, when `combat`), answering choices on the way. */
export function playOut(state: GameState, combat: boolean, answer: Answer, depth: number): GameState {
  let s = state;
  for (let i = 0; i < 40 && s.phase === 'play'; i++) {
    let who: PlayerId;
    let action: Action;
    if (s.pending) {
      who = s.pending.player;
      action = answer(s, who, s.pending, depth);
    } else {
      const fighting = combat && !!s.combat && !s.combat.damageDone;
      if ((s.stack.length === 0 && !fighting && !s.triggerQueue?.length) || !s.priority) break;
      who = s.priority;
      action = { type: 'pass' };
    }
    budget--;
    let r = applyAction(s, who, action);
    // Passing is refused when a creature must block.
    if (!r.ok && s.step === 'declareBlockers' && !s.pending) r = applyAction(s, who, { type: 'declareBlockers', blocks: completeBlocks(s, who, {}) });
    if (!r.ok) break;
    s = r.state;
  }
  return s;
}

/**
 * The look-ahead must not see what no player could know: it plays on with other random numbers
 * and with the unseen part of both libraries in another order.
 */
function guess(state: GameState): GameState {
  const holder = { rng: Math.imul(state.rng ^ 0x5bd1e995, 0x9e3779b1) >>> 0 };
  const seen = new Set([...(state.pending?.candidates ?? []).map((c) => c.instanceId), ...(state.pending?.resume.ctx.pool ?? []), ...(state.pending?.resume.ctx.mem ?? [])]);
  // Library cards a pending decision is about (a scry looks at the top ones) keep their places.
  const mix = (lib: string[]): string[] => {
    const eff = state.pending?.resume.effect;
    const top = eff && 'count' in eff && typeof eff.count === 'number' ? eff.count : 0;
    const spots = lib.map((_, i) => i).filter((i) => i >= top && !seen.has(lib[i]!));
    const cards = shuffle(spots.map((i) => lib[i]!), holder);
    const out = [...lib];
    spots.forEach((at, i) => { out[at] = cards[i]!; });
    return out;
  };
  const side = (p: PlayerId): GameState['players'][PlayerId] => {
    // A player who taps their lands by hand is played as if they were tapped for them.
    const { paysByHand: _, ...rest } = state.players[p];
    return { ...rest, library: mix(rest.library) };
  };
  return {
    ...state,
    players: { p1: side('p1'), p2: side('p2') },
    rng: holder.rng,
  };
}

/** Value of taking `action` compared with nothing; null when it is not allowed. */
export function tryAction(state: GameState, player: PlayerId, action: Action, answer: Answer, depth: number, combat = false): number | null {
  if (budget <= 0) return null;
  budget--;
  const r = applyAction(guess(state), player, action);
  if (!r.ok) return null;
  return evaluate(playOut(r.state, combat, answer, depth), player, !combat);
}

/** Pick the best of several actions. */
export function bestOf(state: GameState, player: PlayerId, actions: Action[], answer: Answer, depth: number, combat = false): { action: Action; value: number } | null {
  let best: { action: Action; value: number } | null = null;
  for (const action of actions) {
    const value = tryAction(state, player, action, answer, depth, combat);
    if (value !== null && (!best || value > best.value + 0.001)) best = { action, value };
  }
  return best;
}

/** Keep the list short but varied: every `n`th entry when there are too many. */
export function thin<T>(list: T[], max: number): T[] {
  if (list.length <= max) return list;
  const step = list.length / max;
  return Array.from({ length: max }, (_, i) => list[Math.floor(i * step)]!);
}
