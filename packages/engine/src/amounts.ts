// Dynamic amounts, turn tallies, counters with rules meaning and the conditions built on them.
import type {
  Amt, AmtObject, CardDef, Color, Cond, DoneFact, EffectCtx, EffectTarget, GameEvent, GameState, Keyword, Permanent, PlayerId, Query,
} from './types.js';
import {
  cardInZoneMatches, checkCond, defOf, effectivePower, effectiveToughness, evalAmt, findPermanent, hasSubtype, infoAbout, isQuery,
  opponentOf, parseQuery, permMatches, permsMatching, valueOf,
} from './core.js';
import { counterCount } from './replace.js';
import { lastDef } from './layers.js';
import { manaOfSpell, r2Cond, r2Uses } from './r2-amounts.js';
import { rulesCond } from './r2-rules.js';
import { aimsAt, hasStatus, objectAmount } from './r2-tokens.js';
import { commonType, whenAmount } from './r2-facts.js';
import { helpingPower, mayAccelerate } from './r2-mechanics.js';

type Ctx = Partial<EffectCtx> & { controller: PlayerId };

// ---------------------------------------------------------------------------
// Things counted during a turn
// ---------------------------------------------------------------------------

const sides = (ctx: Ctx, who: 'you' | 'opp' | 'any'): PlayerId[] => (who === 'you' ? [ctx.controller] : who === 'opp' ? [opponentOf(ctx.controller)] : ['p1', 'p2']);

/** Record what an effect did, for "... this way". Reads the events it produced. */
export function noteDone(ctx: EffectCtx, events: readonly GameEvent[], from: number): void {
  for (let i = from; i < events.length; i++) {
    const e = events[i]!;
    if (e.type === 'lifeLost') addDone(ctx, 'lifeLost', e.amount);
    else if (e.type === 'lifeGained') addDone(ctx, 'lifeGained', e.amount);
    else if (e.type === 'damageDealt') addDone(ctx, 'damage', e.amount);
    else if (e.type === 'cardDiscarded') { addDone(ctx, 'discarded', 1); (ctx.movedCards ??= []).push({ card: e.card, p: e.player, how: 'discarded' }); }
    else if (e.type === 'cardsDrawn') addDone(ctx, 'drawn', e.count);
    else if (e.type === 'permanentLeft') { addDone(ctx, 'left', 1); (ctx.goneIds ??= []).push(e.permanentId); }
    else if (e.type === 'cardsMoved' && e.from === 'library' && e.to === 'graveyard') { addDone(ctx, 'milled', e.count); for (const card of e.cards) (ctx.movedCards ??= []).push({ card, p: e.player, how: 'milled' }); }
    else if (e.type === 'cardsMoved' && e.to === 'exile') for (const card of e.cards) (ctx.movedCards ??= []).push({ card, p: e.player, how: 'exiledCards' });
  }
}
export function addDone(ctx: EffectCtx, what: DoneFact, n: number): void {
  if (n > 0) (ctx.done ??= {})[what] = (ctx.done[what] ?? 0) + n;
}

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

/** The instance id an amount or condition is about. */
export function objectId(state: GameState, ctx: Ctx, of: AmtObject): string | undefined {
  if (of === 'self') return ctx.sourceId;
  if (of === 'subject') return ctx.subject;
  if (of === 'attachedTo') return ctx.sourceId ? (findPermanent(state, ctx.sourceId)?.perm ?? state.left?.[ctx.sourceId]?.perm)?.attachedTo : undefined;
  return ctx.targets?.[Number(of.slice(6))];
}

function playerOf(state: GameState, ctx: Ctx, who: EffectTarget): PlayerId | undefined {
  if (who === 'you' || who === 'self') return ctx.controller;
  if (who === 'opponent' || who === 'eachOpponent') return opponentOf(ctx.controller);
  if (who === 'triggerPlayer') return ctx.subjectPlayer ?? ctx.controller;
  if (/^chosen/.test(who)) {
    const ref = ctx.targets?.[Number(who.slice(6))];
    return ref === 'p1' || ref === 'p2' ? ref : undefined;
  }
  const about = who === 'controllerOfSubject' ? ctx.subject : who === 'controllerOf0' ? ctx.targets?.[0] : who === 'controllerOf1' ? ctx.targets?.[1] : undefined;
  return infoAbout(state, ctx, about)?.controller;
}

const PARTY = ['Cleric', 'Rogue', 'Warrior', 'Wizard'];
function partySize(state: GameState, player: PlayerId): number {
  const can = state.players[player].battlefield.map((x) => defOf(state, x.id)).filter((d) => d.cardTypes.includes('creature')).map((d) => PARTY.filter((r) => hasSubtype(d, r)));
  const holder = new Map<string, number>();
  const place = (i: number, seen: Set<string>): boolean => can[i]!.some((r) => {
    if (seen.has(r)) return false;
    seen.add(r);
    const held = holder.get(r);
    if (held !== undefined && !place(held, seen)) return false;
    holder.set(r, i);
    return true;
  });
  return can.reduce((n, _, i) => n + (place(i, new Set()) ? 1 : 0), 0);
}

export function devotion(state: GameState, player: PlayerId, colors: readonly Color[]): number {
  let n = 0;
  for (const perm of state.players[player].battlefield) {
    for (const m of (defOf(state, perm.id).manaCost ?? '').matchAll(/\{([^}]+)\}/g)) if (m[1]!.split('/').some((x) => (colors as string[]).includes(x.toUpperCase()))) n++;
  }
  return n;
}

const BASIC_TYPES = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];

/** Counters of one kind ('+1' = +1/+1, '-1' = -1/-1, 'any' = all kinds together). */
export function countersOn(perm: Permanent | undefined, name: string): number {
  if (!perm) return 0;
  if (name === '+1') return Math.max(0, perm.plus1Counters);
  if (name === '-1') return Math.max(0, -perm.plus1Counters);
  if (name !== 'any') return perm.counters?.[name] ?? 0;
  return Math.abs(perm.plus1Counters) + Object.entries(perm.counters ?? {}).reduce((n, [k, v]) => n + (MARKERS.has(k) ? 0 : v), 0);
}
/** Entries of `counters` that only remember something and are not real counters. */
export const MARKERS = new Set(['monstrous', 'renowned', 'devoured', 'tribute']);

const permOf = (state: GameState, id: string | undefined): Permanent | undefined => (id ? findPermanent(state, id)?.perm ?? state.left?.[id]?.perm : undefined);


/** Amounts that core's evalAmt does not work out itself. */
export function evalMore(state: GameState, a: Amt, ctx: Ctx, printed: boolean): number {
  const val = (x: Amt): number => evalAmt(state, x, ctx, printed);
  switch (a.n) {
    case 'const': return a.v;
    case 'pips': {
      const cost = (id: string): number => ((lastDef(state, id).manaCost ?? '').match(/\{[^}]+\}/g) ?? []).filter((x) => x.includes(a.c)).length;
      if (a.q) return permsMatching(state, a.q, ctx.controller, ctx.sourceId, printed).reduce((n, x) => n + cost(x.id), 0);
      const id = a.of && objectId(state, ctx, a.of);
      return id && state.cardOf[id] ? cost(id) : 0;
    }
    case 'own': return val(a.a);
    case 'gap': return Math.abs(val(a.a) - val(a.b));
    case 'colorsOf': { const id = objectId(state, ctx, a.of); return id && state.cardOf[id] ? lastDef(state, id).colors.length : 0; }
    case 'castMana': return manaOfSpell(state, ctx.subject);
    case 'speed': return state.players[ctx.controller].speed ?? 0;
    case 'unspent': { const ps = state.players[ctx.controller]; return [...(ps.mana ?? []), ...(ps.tiedMana ?? []).map((m) => m.c)].filter((c) => !a.c || c === a.c).length; }
    case 'ringTempted': return state.players[ctx.controller].ring ?? 0;
    case 'commonType': return commonType(state, a, ctx);
    case 'when': return whenAmount(state, a, ctx);
    case 'sum': return a.all.reduce((n, x) => n + val(x), 0);
    case 'max': return Math.max(...a.all.map(val));
    case 'min': return Math.min(...a.all.map(val));
    case 'times': return a.by * val(a.a);
    case 'half': return a.up ? Math.ceil(val(a.a) / 2) : Math.floor(val(a.a) / 2);
    case 'life': case 'handOf': case 'library': case 'graveyard': case 'poison': case 'experience': {
      const p = playerOf(state, ctx, a.who);
      if (!p) return 0;
      const ps = state.players[p];
      if (a.n === 'life') return Math.max(0, ps.life);
      if (a.n === 'handOf') return ps.hand.length;
      if (a.n === 'library') return ps.library.length;
      if (a.n === 'graveyard') return ps.graveyard.filter((id) => id !== ctx.card).length;
      return (a.n === 'poison' ? ps.poison : ps.experience) ?? 0;
    }
    case 'greatest': case 'total': {
      const q = parseQuery(a.q);
      const values = q.z === 'gy'
        ? (['p1', 'p2'] as const).filter((p) => !q.ctl || (p === ctx.controller) === (q.ctl === 'you')).flatMap((p) => state.players[p].graveyard)
          .filter((id) => id !== ctx.card && cardInZoneMatches(defOf(state, id), q)).map((id) => { const d = defOf(state, id); return (a.of === 'mv' ? d.manaValue : a.of === 'power' ? d.power : a.of === 'toughness' ? d.toughness : 0) ?? 0; })
        : permsMatching(state, a.q, ctx.controller, ctx.sourceId, printed).map((x) => valueOf(state, x, a.of, printed));
      return a.n === 'total' ? values.reduce((n, v) => n + v, 0) : Math.max(0, ...values);
    }
    case 'distinct': {
      const seen = new Set<string>();
      const q = parseQuery(a.q);
      const add = (def: CardDef, perm?: Permanent): void => {
        if (a.of === 'color') for (const c of def.colors) seen.add(c);
        else seen.add(String(a.of === 'name' ? def.name : a.of === 'mv' ? def.manaValue : perm ? valueOf(state, perm, 'power', printed) : def.power ?? 0));
      };
      if (q.z === 'gy') {
        for (const p of ['p1', 'p2'] as const) if (!q.ctl || (p === ctx.controller) === (q.ctl === 'you')) for (const id of state.players[p].graveyard) if (id !== ctx.card && cardInZoneMatches(defOf(state, id), q)) add(defOf(state, id));
      } else for (const x of permsMatching(state, a.q, ctx.controller, ctx.sourceId, printed)) add(defOf(state, x.id), x);
      return seen.size;
    }
    case 'devotion': return devotion(state, ctx.controller, a.c);
    case 'domain': return BASIC_TYPES.filter((t) => state.players[ctx.controller].battlefield.some((x) => defOf(state, x.id).cardTypes.includes('land') && hasSubtype(defOf(state, x.id), t))).length;
    case 'party': return partySize(state, ctx.controller);
    case 'cardTypes': return new Set(state.players[ctx.controller].graveyard.filter((id) => id !== ctx.card).flatMap((id) => typesOnCard(defOf(state, id)))).size;
    case 'spells': {
      const q = parseQuery(a.q);
      return sides(ctx, a.who).reduce((n, p) => n + (state.turnFacts?.spells?.[p] ?? []).filter((id) => { const d = state.cardDefs[id]; return !!d && cardInZoneMatches(d, q); }).length, 0);
    }
    case 'linkedCards': return (state.linked?.[ctx.sourceId ?? ''] ?? []).filter((id) => state.players.p1.exile.includes(id) || state.players.p2.exile.includes(id)).length;
    case 'done': return ctx.done?.[a.what] ?? 0;
    case 'objs': case 'log': return objectAmount(state, a, ctx);
    case 'truth': return checkCond(state, a.if, ctx) ? 1 : 0;
    case 'paid': {
      const ids = ctx.paid ?? [];
      if (a.of === 'count') return ids.length;
      if (a.of === 'station') return ids.reduce((n, id) => n + (findPermanent(state, id) ? helpingPower(state, id, 'station') : Math.max(0, state.left?.[id]?.power ?? 0)), 0);
      return ids.reduce((n, id) => {
        const left = state.left?.[id];
        const def = defOf(state, id);
        return n + Math.max(0, left ? left[a.of as 'power'] : (a.of === 'mv' ? def.manaValue : a.of === 'power' ? def.power : def.toughness) ?? 0);
      }, 0);
    }
    case 'countersOn':
      if (isQuery(a.of)) return permsMatching(state, a.of, ctx.controller, ctx.sourceId, printed).reduce((n, x) => n + countersOn(x, a.name), 0);
      return countersOn(permOf(state, objectId(state, ctx, a.of as AmtObject)), a.name);
    default: return 0;
  }
}

/** Card types printed on a card, including kindred, which the engine otherwise leaves out. */
function typesOnCard(def: CardDef): string[] {
  return /\b(?:Kindred|Tribal)\b/.test(def.typeLine) ? [...def.cardTypes, 'kindred'] : def.cardTypes;
}

// ---------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------

/** Conditions that core's checkCond does not work out itself. */
export function checkMore(state: GameState, c: Cond, ctx: Ctx, printed: boolean): boolean {
  switch (c.k) {
    case 'amt': {
      const n = evalAmt(state, c.a, ctx, printed) - (c.cmp ? evalAmt(state, c.cmp, ctx, printed) : 0);
      return n >= (c.min ?? -Infinity) && n <= (c.max ?? Infinity);
    }
    case 'more': { const a = evalAmt(state, c.a, ctx, printed), b = evalAmt(state, c.b, ctx, printed); return c.eq ? a >= b : a > b; }
    case 'objs': { const n = objectAmount(state, { n: 'objs', of: c.of, ...(c.q ? { q: c.q } : {}) }, ctx); return n >= (c.min ?? (c.max === undefined ? 1 : 0)) && n <= (c.max ?? Infinity); }
    case 'aims': return aimsAt(state, c, ctx);
    case 'status': return hasStatus(state, c, ctx);
    case 'alike': {
      const names = permsMatching(state, c.q, ctx.controller, ctx.sourceId).filter((x) => x.controller === ctx.controller).map((x) => defOf(state, x.id).name);
      return names.some((n) => names.filter((x) => x === n).length >= c.n);
    }
    case 'onceDone': {
      // How often the ability did it this turn.
      const done = (findPermanent(state, ctx.sourceId ?? '')?.perm ?? state.left?.[ctx.sourceId ?? '']?.perm)?.abilityUses?.[c.key] ?? 0;
      return c.n === undefined ? done > 0 : done === c.n;
    }
    case 'step': return c.at.includes(state.step);
    case 'beforeAttacks': return state.step === 'upkeep' || state.step === 'main1' || state.step === 'beginCombat' || (state.step === 'declareAttackers' && !state.combat);
    case 'never': return false;
    case 'isSource': return !!ctx.sourceId && objectId(state, ctx, c.of) === ctx.sourceId;
    case 'uses': case 'objFits': return r2Uses(state, c, ctx);
    case 'chose': { const at = ctx.sourceId ? findPermanent(state, ctx.sourceId) : undefined; return !!at && Object.values(at.perm.chosen ?? {}).includes(c.v); }
    case 'honor': case 'paired': return r2Cond(state, c, ctx.controller, ctx.sourceId);
    case 'playedLand': return state.players[ctx.controller].landsPlayedThisTurn > 0;
    case 'resolvedNth': { const n = ctx.resolved ?? 0; return c.orMore ? n >= c.n : n === c.n; }
    case 'mayAccelerate': return mayAccelerate(state, ctx.controller);
    case 'is': {
      let id = objectId(state, ctx, c.of);
      if (id) id = ctx.known?.[id]?.spell ?? id;
      const perm = permOf(state, id);
      if (perm) return permMatches(state, perm, parseQuery(c.q), ctx.controller, undefined, printed);
      return !!id && !!state.cardOf[id] && cardInZoneMatches(defOf(state, id), parseQuery(c.q));
    }
    default: return rulesCond(state, c, ctx) ?? checkCond(state, c, ctx, printed);
  }
}

/** The parts of a query about counters and this turn's history. */
export function extraPermMatch(state: GameState, perm: Permanent, q: Query): boolean {
  if (q.cn && countersOn(perm, q.cn) <= 0) return false;
  if (q.fresh !== undefined && (perm.enteredTurn === state.turn) !== q.fresh) return false;
  if (q.raided !== undefined && (perm.attackedTurn === state.turn) !== q.raided) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Counters with a meaning of their own
// ---------------------------------------------------------------------------

const KEYWORD_COUNTERS: readonly string[] = ['flying', 'firstStrike', 'doubleStrike', 'deathtouch', 'haste', 'hexproof', 'indestructible', 'lifelink', 'menace', 'reach', 'trample', 'vigilance', 'shadow'];
export function counterKeywords(perm: Permanent): Keyword[] {
  if (!perm.counters) return [];
  return KEYWORD_COUNTERS.filter((k) => (perm.counters![k] ?? 0) > 0) as Keyword[];
}

/** Add (or remove, when negative) counters of a kind; the number never goes below zero. */
export function changeCounters(perm: Permanent, name: string, n: number): void {
  // Taking away +1/+1 counters must not leave -1/-1 counters behind, and the other way round.
  if (name === '+1') { perm.plus1Counters += n >= 0 ? n : -Math.min(-n, Math.max(0, perm.plus1Counters)); return; }
  if (name === '-1') { perm.plus1Counters += n >= 0 ? -n : Math.min(-n, Math.max(0, -perm.plus1Counters)); return; }
  const left = Math.max(0, (perm.counters?.[name] ?? 0) + n);
  (perm.counters ??= {})[name] = left;
}

/** Who is doing what happens now: the one whose spell, ability or creature puts counters on something. */
export const acting: { player?: PlayerId } = {};

/** Put counters of a kind on a permanent, as many as replacement effects make of it; returns how many. A negative number takes them off. */
export function putCounters(state: GameState, perm: Permanent, name: string, n: number, events?: GameEvent[], signed = false): number {
  if (signed && n < 0) { name = '-1'; n = -n; }
  if (n <= 0) { if (n < 0) changeCounters(perm, name, n); return n; }
  const count = name === '-1' ? -counterCount(state, perm, -n) : counterCount(state, perm, n, name !== '+1');
  if (count <= 0) return 0;
  changeCounters(perm, name, count);
  events?.push({ type: 'countersPut', player: perm.controller, permanentId: perm.id, count, ...(name === '+1' ? {} : { name }), ...(acting.player ? { by: acting.player } : {}) });
  return count;
}

/** Use up one counter that replaces an event (stun, shield). */
export function spendCounter(perm: Permanent, name: 'stun' | 'shield'): boolean {
  if (!perm.counters?.[name]) return false;
  perm.counters[name]--;
  return true;
}

