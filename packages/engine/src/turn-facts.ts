// What happened this turn, counted from the events, and which events happened at the same time.
import { findPermanent } from './core.js';
import type { CardDef, GameEvent, GameState, PlayerId, TurnFact } from './types.js';

/** Event-list positions where a new moment starts: events with no boundary between them are simultaneous. */
const bounds = new WeakMap<GameEvent[], number[]>();

export function markMoment(events: GameEvent[]): void {
  const list = bounds.get(events);
  if (!list) bounds.set(events, [events.length]);
  else if (list[list.length - 1] !== events.length) list.push(events.length);
}

/** Start and end of the moment event `i` belongs to. */
export function momentOf(events: GameEvent[], i: number): [number, number] {
  let from = 0;
  for (const b of bounds.get(events) ?? []) {
    if (b > i) return [from, b];
    from = b;
  }
  return [from, events.length];
}

export function bump(state: GameState, f: TurnFact, player: PlayerId, n = 1): void {
  const tally = ((state.turnFacts ??= {}).tally ??= {});
  tally[`${f}:${player}`] = (tally[`${f}:${player}`] ?? 0) + n;
}

function noteLog(state: GameState, ev: 'died' | 'in' | 'sac' | 'toGy', p: PlayerId, id: string): void {
  ((state.turnFacts ??= {}).log ??= []).push({ ev, p, id });
}

export function factOf(state: GameState, f: TurnFact, who: 'you' | 'opp' | 'any', player: PlayerId): number {
  const tally = state.turnFacts?.tally;
  if (!tally) return 0;
  const of = (p: PlayerId): number => tally[`${f}:${p}`] ?? 0;
  const other: PlayerId = player === 'p1' ? 'p2' : 'p1';
  return who === 'you' ? of(player) : who === 'opp' ? of(other) : of(player) + of(other);
}

const PERMANENT = ['creature', 'artifact', 'enchantment', 'land', 'planeswalker'];
const lasting = (def: CardDef | undefined): boolean => !!def && !def.isToken && def.cardTypes.some((t) => PERMANENT.includes(t));

const seen = new WeakMap<GameEvent[], number>();

/** Bring the turn's tallies up to date with the events so far. */
export function noteFacts(state: GameState, events: GameEvent[]): void {
  const from = seen.get(events) ?? 0;
  if (from >= events.length) return;
  seen.set(events, events.length);
  for (let i = from; i < events.length; i++) {
    const e = events[i]!;
    switch (e.type) {
      case 'turnStarted':
        if (state.turnFacts?.tally) delete state.turnFacts.tally;
        if (state.turnFacts?.log) delete state.turnFacts.log;
        (state.turnFacts ??= {}).gyStart = [...state.players.p1.graveyard, ...state.players.p2.graveyard];
        if (!state.turnFacts.gyStart!.length) delete state.turnFacts.gyStart;
        break;
      case 'lifeGained': bump(state, 'gained', e.player, e.amount); break;
      case 'lifeLost': bump(state, 'lost', e.player, e.amount); break;
      case 'damageDealt':
        if (e.source && !state.turnFacts?.dealers?.includes(e.source)) ((state.turnFacts ??= {}).dealers ??= []).push(e.source);
        if (e.target === 'p1' || e.target === 'p2') {
          if (!e.poison) bump(state, 'lost', e.target, e.amount);
          if (e.kind !== 'combat') bump(state, 'noncombat', e.target, e.amount);
        } else if (e.source) {
          const by = (((state.turnFacts ??= {}).hurtBy ??= {})[e.target] ??= []);
          if (!by.includes(e.source)) by.push(e.source);
        } else (((state.turnFacts ??= {}).hurtBy ??= {})[e.target] ??= []);
        break;
      case 'permanentLeft': {
        bump(state, 'left', e.controller);
        const def = state.cardDefs[e.card];
        if (e.to === 'graveyard') noteLog(state, 'toGy', e.owner, e.permanentId);
        if (e.reason === 'sacrifice') { bump(state, 'sacrificed', e.controller); noteLog(state, 'sac', e.controller, e.permanentId); for (const t of new Set([...(def?.cardTypes ?? []), ...(def?.subtypes ?? [])])) bump(state, `sac:${t.toLowerCase()}`, e.controller); }
        if (state.left?.[e.permanentId]?.creature ?? def?.cardTypes.includes('creature')) bump(state, 'leftCreature', e.controller);
        if (e.to === 'graveyard' && !e.token && def?.cardTypes.includes('creature')) bump(state, 'gyCreature', e.owner);
        if (!def?.cardTypes.includes('land')) bump(state, 'leftNonland', e.controller);
        if (e.to === 'graveyard') {
          if (state.left?.[e.permanentId]?.creature ?? def?.cardTypes.includes('creature')) { bump(state, 'died', e.controller); noteLog(state, 'died', e.controller, e.permanentId); }
          if (!e.token && lasting(def)) bump(state, 'descended', e.owner);
        }
        break;
      }
      case 'cardDiscarded':
        bump(state, 'discarded', e.player);
        if (lasting(state.cardDefs[e.card])) bump(state, 'descended', e.player);
        if (state.cardDefs[e.card]?.cardTypes.includes('creature')) bump(state, 'gyCreature', e.player);
        break;
      case 'cardsMoved':
        if (e.to === 'graveyard') { const n = e.cards.filter((c) => lasting(state.cardDefs[c])).length; if (n) bump(state, 'descended', e.player, n); const m = e.cards.filter((c) => state.cardDefs[c]?.cardTypes.includes('creature')).length; if (m) bump(state, 'gyCreature', e.player, m); }
        if (e.from === 'graveyard') bump(state, 'gyLeft', e.player, e.count);
        break;
      case 'cardsDrawn': bump(state, 'drawn', e.player, e.count); break;
      case 'permanentEntered': {
        noteLog(state, 'in', e.player, e.permanentId);
        const def = state.cardDefs[e.card];
        if (!def) break;
        const types = def.cardTypes;
        bump(state, 'in', e.player);
        ((state.turnFacts ??= {}).came ??= []).push({ id: e.permanentId, by: e.player, ...(findPermanent(state, e.permanentId)?.perm.faceDown ? {} : { card: e.card }) });
        if (types.includes('creature')) bump(state, 'inCreature', e.player);
        if (types.includes('artifact')) bump(state, 'inArtifact', e.player);
        if (types.includes('enchantment')) bump(state, 'inEnchantment', e.player);
        if (types.includes('land')) bump(state, 'inLand', e.player); else bump(state, 'inNonland', e.player);
        if (e.token) bump(state, 'tokens', e.player);
        break;
      }
      case 'attacked': bump(state, 'attackers', e.player, e.attackers.length); break;
      case 'spellCast': {
        const types = state.cardDefs[e.card]?.cardTypes ?? [];
        const item = state.stack.find((x) => x.id === e.stackId);
        bump(state, 'cast', e.player);
        bump(state, types.includes('creature') ? 'castCreature' : 'castNoncreature', e.player);
        if (types.includes('instant') || types.includes('sorcery')) bump(state, 'castSpell', e.player);
        if (item?.used?.includes('Warp')) bump(state, 'warped', e.player);
        if (item?.fromHand) bump(state, 'castHand', e.player);
        if (item?.flashback) bump(state, 'gyLeft', e.player);
        if (isCrime(state, e.player, e.targets)) bump(state, 'crime', e.player);
        break;
      }
      case 'abilityActivated': case 'abilityTriggered':
        if (isCrime(state, e.player, e.targets)) bump(state, 'crime', e.player);
        break;
      default: break;
    }
  }
}

/** Targeting an opponent, something they control, or a card in their graveyard. */
export function isCrime(state: GameState, player: PlayerId, targets: readonly string[]): boolean {
  const opp: PlayerId = player === 'p1' ? 'p2' : 'p1';
  const them = state.players[opp];
  return targets.some((id) => id === opp || them.battlefield.some((x) => x.id === id) || them.graveyard.includes(id)
    || state.stack.some((x) => x.id === id && x.controller === opp));
}
