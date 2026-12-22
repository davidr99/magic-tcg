// Replacement and prevention effects: "if ... would ..., instead". Each place where damage, life, draws, tokens, counters,
// leaving for a graveyard or entering happens asks here how the event is changed. With no such static in play this is one
// pass over the battlefield.
import type { CardDef, DamageKind, GameState, Permanent, PlayerId, ReplaceStatic } from './types.js';
import { cardInZoneMatches, checkCond, defOf, evalAmt, findPermanent, parseQuery, permMatches } from './core.js';
import { hasRule } from './rules.js';

interface Active { st: ReplaceStatic; source: Permanent; controller: PlayerId }

function active(state: GameState, on: ReplaceStatic['on']): Active[] {
  let out: Active[] | undefined;
  for (const p of ['p1', 'p2'] as const) for (const source of state.players[p].battlefield) {
    const statics = defOf(state, source.id).static;
    if (!statics) continue;
    for (const st of statics) {
      if (st.kind === 'replace' && st.on === on && checkCond(state, st.if, { controller: p, sourceId: source.id })) (out ??= []).push({ st, source, controller: p });
    }
  }
  return out ?? [];
}

const whose = (a: Active, player: PlayerId): boolean => {
  const who = a.st.who ?? 'you';
  return who === 'any' || (who === 'you') === (a.controller === player);
};

function covers(state: GameState, a: Active, target: Permanent | PlayerId): boolean {
  const { to } = a.st;
  if (!to) return true;
  return to.some((t) => {
    if (typeof target === 'string') return t === 'you' ? target === a.controller : t === 'opp' ? target !== a.controller : false;
    if (t === 'self') return target.id === a.source.id;
    if (t === 'attached') return target.id === a.source.attachedTo;
    return t !== 'you' && t !== 'opp' && permMatches(state, target, parseQuery(t), a.controller, a.source.id);
  });
}

/** What deals damage: a permanent, or a card (a spell, or a source that has left). */
export interface DamageSource { id?: string; def?: CardDef; controller?: PlayerId }

function fromMatches(state: GameState, a: Active, src: DamageSource): boolean {
  const want = a.st.src;
  if (!want) return true;
  if (want === 'self') return src.id === a.source.id;
  if (want === 'attached') return !!src.id && src.id === a.source.attachedTo;
  const q = parseQuery(want);
  const perm = src.id ? findPermanent(state, src.id)?.perm : undefined;
  if (perm) return permMatches(state, perm, q, a.controller, a.source.id);
  if (!src.def || !cardInZoneMatches(src.def, q)) return false;
  return !q.ctl || (src.controller !== undefined && (q.ctl === 'you') === (src.controller === a.controller));
}

/**
 * How much damage is really dealt. Prevention comes first and additions last, the order the damaged player would choose.
 * Counters that replace or go with the damage are put on the permanent here.
 */
export function damageAmount(state: GameState, target: Permanent | PlayerId, amount: number, src: DamageSource, kind: DamageKind): number {
  const list = active(state, 'damage').filter((a) => (a.st.combat === undefined || a.st.combat === (kind === 'combat')) && covers(state, a, target) && fromMatches(state, a, src));
  if (list.length === 0 || amount <= 0) return amount;
  const stoppable = !hasRule(state, 'p1', 'noPrevent') && !hasRule(state, 'p2', 'noPrevent');
  const n = (a: Active, v: number): number => v * evalAmt(state, a.st.per, { controller: a.controller, sourceId: a.source.id });
  if (stoppable) for (const a of list) {
    if (amount <= 0) return 0;
    const { st } = a;
    if (st.atMost !== undefined && amount > st.atMost) continue;
    const before = amount;
    if (st.prevent === 'all') {
      if (st.counters?.startsWith('remove') && typeof target !== 'string') target.plus1Counters -= Math.min(Math.max(0, target.plus1Counters), st.counters === 'removeOne' ? 1 : amount);
      amount = 0;
    } else if (st.allBut !== undefined) amount = Math.min(amount, st.allBut);
    else if (st.prevent !== undefined) amount = Math.max(0, amount - n(a, st.prevent));
    if (st.counters === 'add' && before > amount && typeof target !== 'string') target.plus1Counters += before - amount;
  }
  if (stoppable) for (const a of list) if (a.st.half) amount = Math.floor(amount / 2);
  for (const a of list) if (a.st.times !== undefined) amount *= a.st.times;
  for (const a of list) if (a.st.plus !== undefined && amount > 0) amount = Math.max(0, amount + n(a, a.st.plus));
  return amount;
}

/** Amounts a player would rather have more of: additions come before multiplication. */
function better(list: Active[], amount: number): number {
  for (const a of list) if (a.st.plus !== undefined) amount += a.st.plus;
  for (const a of list) if (a.st.times !== undefined) amount *= a.st.times;
  return Math.max(0, amount);
}

/** Life gained; negative when the player loses life instead. */
export function lifeGainAmount(state: GameState, player: PlayerId, amount: number): number {
  if (hasRule(state, player, 'lifeLocked') || hasRule(state, player, 'cantGain')) return 0;
  const list = active(state, 'gainLife').filter((a) => whose(a, player));
  if (list.length === 0) return amount;
  const n = better(list, amount);
  return list.some((a) => a.st.lose) ? -n : n;
}

export const energyAmount = (state: GameState, player: PlayerId, count: number): number => better(active(state, 'energy').filter((a) => whose(a, player)), count);

export function lifeLossAmount(state: GameState, player: PlayerId, amount: number): number {
  if (hasRule(state, player, 'lifeLocked')) return 0;
  return better(active(state, 'loseLife').filter((a) => whose(a, player)), amount);
}

export function drawAmount(state: GameState, player: PlayerId, count: number, drawStep = false): number {
  const list = active(state, 'draw').filter((a) => whose(a, player));
  if (list.length === 0) return count;
  let total = 0;
  for (let i = 0; i < count; i++) total += better(drawStep && i === 0 ? list.filter((a) => !a.st.exceptDrawStep) : list, 1);
  return total;
}

export function tokenCount(state: GameState, player: PlayerId, count: number, def?: CardDef): number {
  if (count <= 0) return count;
  return better(active(state, 'token').filter((a) => whose(a, player) && (!a.st.to || !def || a.st.to.some((t) => t.startsWith('q:') && cardInZoneMatches(def, parseQuery(t))))), count);
}

/** How many +1/+1 (or, when negative, -1/-1) counters are really put on the permanent; `named` for other kinds. */
export function counterCount(state: GameState, perm: Permanent, count: number, named = false): number {
  if (count === 0 || (named && count < 0)) return count;
  const sign = count < 0 ? -1 : 1;
  return sign * better(active(state, 'counter').filter((a) => (a.st.sign === undefined || (!named && a.st.sign === sign)) && covers(state, a, perm)), Math.abs(count));
}

/** Where a permanent about to be put into a graveyard goes instead. */
export function graveyardInstead(state: GameState, perm: Permanent): ReplaceStatic['zone'] {
  return active(state, 'graveyard').find((a) => {
    if (!a.st.any || a.st.to?.includes('self')) return covers(state, a, perm);
    // "Into an opponent's graveyard" is about who owns the card.
    return (a.st.to ?? []).some((t) => {
      const q = t.startsWith('q:') ? parseQuery(t) : {};
      return (!q.ctl || (q.ctl === 'you') === (perm.owner === a.controller)) && permMatches(state, perm, { ...q, ctl: undefined }, a.controller, a.source.id);
    });
  })?.st.zone;
}

/** The pile a card from another zone (or a resolved spell) lands in when it would be put into its owner's graveyard. */
export function graveyardOf(state: GameState, owner: PlayerId, id: string): string[] {
  const ps = state.players[owner];
  const def = defOf(state, id);
  const hit = def.static?.some((st) => st.kind === 'replace' && st.on === 'graveyard' && st.any && st.zone === 'exile' && st.to?.includes('self')) || active(state, 'graveyard').some((a) => {
    if (!a.st.any || a.st.zone !== 'exile') return false;
    return !a.st.to || a.st.to.some((t) => {
      if (!t.startsWith('q:')) return false;
      const q = parseQuery(t);
      return cardInZoneMatches(def, q) && (!q.ctl || (q.ctl === 'you') === (owner === a.controller));
    });
  });
  return hit ? ps.exile : ps.graveyard;
}

/** Changes to how a permanent enters: tapped, and with extra +1/+1 counters. */
export function enterChanges(state: GameState, perm: Permanent): void {
  let untapped = false;
  for (const a of active(state, 'enter')) {
    if (a.source.id === perm.id || !covers(state, a, perm)) continue;
    if (a.st.tapped) perm.tapped = true;
    if (a.st.untapped) untapped = true;
    if (a.st.plusCounters) perm.plus1Counters += a.st.plusCounters * evalAmt(state, a.st.per, { controller: a.controller, sourceId: a.source.id });
  }
  if (untapped) perm.tapped = false;
}
