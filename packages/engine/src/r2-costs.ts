// Effects that change what spells and abilities cost: the cheaper first spell each turn, coloured reductions, minimum
// costs, and prices that depend on what is targeted (each distinct price is offered as its own way of casting).
import type { ActivatedAbility, CardDef, Effect, EffectCtx, GameState, Permanent, PlayerId, StaticEffect, TargetKind } from './types.js';
import { addCosts, cardInZoneMatches, checkCond, defOf, evalAmt, findPermanent, isLegalTarget, parseManaCost, parseQuery, permMatches, reduceGeneric } from './core.js';
import { spendingNow } from './r2-mana.js';
import { abilityHolders } from './walkers.js';

type CostLess = Extract<StaticEffect, { kind: 'costLess' }>;
type AbilityLess = Extract<StaticEffect, { kind: 'abilityLess' }>;

/** Does a cost change apply to this spell (apart from its query, condition and targets)? */
export function costApplies(state: GameState, st: CostLess, player: PlayerId, id: string, def: CardDef): boolean {
  const on = spendingNow();
  if (st.how) {
    const from = on?.kind === 'spell' && on.id === id ? on.from : (['hand', 'graveyard', 'exile'] as const).find((z) => state.players[player][z].includes(id));
    if (st.how === 'notOwned') { if (on?.kind !== 'spell' || on.id !== id || on.owner === player) return false; } else if (st.how === 'faceDown') { if (!on?.faceDown) return false; } else if (st.how === 'flashback') { if (!on?.flashback) return false; } else if (st.how === 'dash') { if (on?.way !== 'Dash') return false; } else if (st.how === 'kicked') { if (!on?.kicked) return false; } else if (st.how === 'notHand' ? from === 'hand' : from !== st.how) return false;
  }
  if (on?.faceDown && st.how !== 'faceDown' && st.q !== 'q:{}' && /"(?:st|sup|c|mc|mvmin|nm|name)":/.test(st.q)) return false;
  if (st.x && !def.manaCost?.includes('{X}')) return false;
  if (st.nth !== undefined) {
    const q = parseQuery(st.q);
    const before = (state.turnFacts?.spells?.[player] ?? []).filter((c) => state.cardDefs[c] && cardInZoneMatches(state.cardDefs[c]!, q)).length;
    if (before !== st.nth - 1) return false;
  }
  if (st.whoseTurn && (st.whoseTurn === 'own') !== (state.activePlayer === player)) return false;
  return true;
}

/** Take coloured mana off a cost; what does not fit is lost, or with `spill` comes off the generic part. */
export function reducePips(cost: string, less: string, times = 1, spill = false): string {
  const pips = [...cost.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
  let extra = 0;
  for (let k = 0; k < times; k++) for (const c of parseManaCost(less).pips) {
    let i = pips.indexOf(c);
    if (i < 0) i = pips.findIndex((p) => p.includes('/') && p.split('/').includes(c));
    if (i >= 0) pips.splice(i, 1); else extra++;
  }
  const out = pips.map((p) => `{${p}}`).join('');
  return spill && extra ? reduceGeneric(out, extra) : out;
}

const sizeOf = (cost: string): number => { const p = parseManaCost(cost); return p.pips.length + p.generic; };
/** Raise a cost to at least `n` mana. */
export const atLeast = (cost: string, n: number): string => (sizeOf(cost) < n ? reduceGeneric(cost, sizeOf(cost) - n) : cost);

// ---------------------------------------------------------------------------
// Prices that depend on the targets
// ---------------------------------------------------------------------------

const aims = new WeakMap<CardDef, (CostLess | AbilityLess)[] | null>();
function aimed(state: GameState): { st: CostLess | AbilityLess; source: Permanent; controller: PlayerId }[] {
  const out: { st: CostLess | AbilityLess; source: Permanent; controller: PlayerId }[] = [];
  for (const p of ['p1', 'p2'] as const) for (const source of abilityHolders(state, p)) {
    const def = defOf(state, source.id);
    let list = aims.get(def);
    if (list === undefined) {
      const found = (def.static ?? []).filter((s): s is CostLess | AbilityLess => (s.kind === 'costLess' || s.kind === 'abilityLess') && !!s.aim);
      aims.set(def, list = found.length ? found : null);
    }
    for (const st of list ?? []) out.push({ st, source, controller: p });
  }
  return out;
}

const NONE = '0|';
/** What these targets do to the price: generic mana less, and mana more. */
function priceOf(state: GameState, player: PlayerId, def: CardDef, targets: readonly string[], ability?: { a: ActivatedAbility; id: string }): string {
  const real = [...new Set(targets.filter((t) => t !== ''))];
  let less = 0;
  let more = '';
  let pips = '';
  for (const x of (ability ? ability.a.aims : def.cast?.aims) ?? []) {
    const kinds = Array.isArray(x.aim) ? x.aim : [x.aim];
    const hits = kinds.includes('any') ? real.length : real.filter((t) => kinds.some((k) => isLegalTarget(state, player, k as TargetKind, t))).length;
    if (hits < (x.two ? 2 : 1)) continue;
    const times = x.colors ? defOf(state, real[0]!).colors.length : x.per ? evalAmt(state, x.per, { controller: player, sourceId: ability?.id ?? spendingNow()?.id ?? '', targets: [...targets] }) : x.each ? hits : 1;
    if (x.n >= 0) less += x.n * times; else more += `{${-x.n * times}}`;
    if (x.pips) pips += x.pips.repeat(times);
  }
  if (!ability && def.cast?.strive) for (let i = 1; i < real.length; i++) more += def.cast.strive;
  for (const { st, source, controller } of aimed(state)) {
    if ((st.kind === 'abilityLess') !== !!ability) continue;
    const who = st.who ?? 'you';
    if (who !== 'any' && (who === 'you') !== (controller === player)) continue;
    const ctx = { controller, sourceId: source.id };
    if (!checkCond(state, st.if, ctx)) continue;
    if (st.kind === 'costLess') {
      if (!cardInZoneMatches(def, parseQuery(st.q)) || !costApplies(state, st, player, spendingNow()?.id ?? '', def)) continue;
    } else if (!abilityApplies(state, st, source, controller, player, ability!.id, ability!.a)) continue;
    const hits = real.filter((t) => st.aim === 'any' || (st.aim === 'self' ? t === source.id : st.aim === 'attached' ? t === source.attachedTo : isLegalTarget(state, controller, st.aim as TargetKind, t))).length;
    if (!hits) continue;
    const n = st.n * (st.per ? evalAmt(state, st.per, ctx) : 1) * (st.eachAim ? hits : 1);
    if (n >= 0) less += n; else more += `{${-n}}`;
    if (st.kind === 'costLess' && st.add) more += st.add;
  }
  return `${less}|${more}${pips ? `|${pips}` : ''}`;
}

/** The different prices these target choices lead to; undefined when targets never change the price. */
export function prices(state: GameState, player: PlayerId, def: CardDef, combos: () => string[][], ability?: { a: ActivatedAbility; id: string }): (string | undefined)[] {
  if (!(ability ? ability.a.aims : def.cast?.strive ?? def.cast?.aims) && !aimed(state).length) return [undefined];
  const all = [...new Set(combos().map((t) => priceOf(state, player, def, t, ability)))];
  return all.length === 1 && all[0] === NONE ? [undefined] : all.length ? all : [undefined];
}

export function priced(cost: string, price: string | undefined): string {
  if (!price || price === NONE) return cost;
  const [less, more, pips] = price.split('|') as [string, string, string?];
  return reduceGeneric(reducePips(mergeGeneric(addCosts(cost, more)), pips ?? '', 1, true), Number(less));
}
/** One generic number instead of several. */
export const mergeGeneric = (cost: string): string => ((cost.match(/\{\d+\}/g)?.length ?? 0) > 1 ? reduceGeneric(reduceGeneric(cost, -1), 1) : cost);

/** The target choices that go with this price. */
export function pricedTargets(state: GameState, player: PlayerId, def: CardDef, price: string | undefined, combos: string[][], ability?: { a: ActivatedAbility; id: string }): string[][] {
  return price === undefined ? combos : combos.filter((t) => priceOf(state, player, def, t, ability) === price);
}

// ---------------------------------------------------------------------------
// Abilities
// ---------------------------------------------------------------------------

function abilityApplies(state: GameState, st: AbilityLess, source: Permanent, controller: PlayerId, player: PlayerId, id: string, ability: ActivatedAbility): boolean {
  const who = st.who ?? 'you';
  if (who !== 'any' && (who === 'you') !== (controller === player)) return false;
  if (st.equip && ability.name !== 'Equip') return false;
  if (st.word && (st.word === 'unlock' ? ability.effects[0]?.kind !== 'unlock' : ability.word !== st.word)) return false;
  if (st.named && !(ability.name ?? '').toLowerCase().startsWith(st.named)) return false;
  if (st.noMana && (ability.effects[0]?.kind === 'addMana' || ability.effects[0]?.kind === 'manaChoice')) return false;
  if (st.whoseTurn && (st.whoseTurn === 'own') !== (state.activePlayer === player)) return false;
  if ((st.zone ?? 'battlefield') !== (ability.zone ?? 'battlefield')) return st.zone === 'any';
  if (st.zone && st.zone !== 'any') return cardInZoneMatches(defOf(state, id), parseQuery(st.q));
  const perm = findPermanent(state, id)?.perm;
  if (!perm) return st.zone === 'any' && cardInZoneMatches(defOf(state, id), parseQuery(st.q));
  if (st.q === 'attached' ? source.attachedTo !== id : !permMatches(state, perm, parseQuery(st.q), controller, source.id)) return false;
  return st.nth === undefined || (state.turnFacts?.tally?.[`#activate:${player}:${st.q}`] ?? 0) === st.nth - 1;
}

/** The mana cost of an ability after everything that makes it cheaper or dearer (apart from its targets). */
export function abilityPrice(state: GameState, player: PlayerId, id: string, ability: ActivatedAbility, mana: string): string {
  let less = 0, least = 0;
  let more = '';
  for (const p of ['p1', 'p2'] as const) for (const source of abilityHolders(state, p)) for (const st of defOf(state, source.id).static ?? []) {
    if (st.kind !== 'abilityLess' || st.aim || !abilityApplies(state, st, source, p, player, id, ability) || !checkCond(state, st.if, { controller: p, sourceId: source.id })) continue;
    const n = st.n * (st.per ? evalAmt(state, st.per, { controller: p, sourceId: source.id }) : 1);
    if (n < 0) { more += `{${-n}}`; continue; }
    less += n;
    least = Math.max(least, st.min);
  }
  if (more) mana = mergeGeneric(addCosts(mana, more));
  const generic = /\{(\d+)\}/.exec(mana);
  if (!generic || less === 0) return mana;
  const pips = (mana.match(/\{/g)?.length ?? 1) - 1;
  const n = Number(generic[1]);
  const now = Math.min(n, Math.max(0, n - less, least - pips));
  return mana.replace(generic[0], now > 0 || pips === 0 ? `{${now}}` : '');
}

/** Mana in a cost that may be paid with life because of what the player controls (Defiler of Vigor, K'rrik). */
export function lifePips(state: GameState, player: PlayerId, cost: string, spell?: CardDef): string {
  if (!/\{[^}]*[WUBRG]/.test(cost)) return cost;
  for (const source of abilityHolders(state, player)) for (const st of defOf(state, source.id).static ?? []) {
    if (st.kind !== 'lifePip' || !!st.all !== !spell || (spell && !cardInZoneMatches(spell, parseQuery(st.q)))) continue;
    if (st.all) { cost = cost.replaceAll(`{${st.color}}`, `{${st.color}/P}`).replace(/\{([WUBRGC2])\/([WUBRG])\}/g, (all, a, b) => (a === st.color || b === st.color ? `{${a}/${b}/P}` : all)); continue; }
    if (cost.includes(`{${st.color}}`)) cost = cost.replace(`{${st.color}}`, `{${st.color}/P}`);
    else { let done = false; cost = cost.replace(/\{([WUBRG])\/([WUBRG])\}/g, (all, a, b) => (!done && (a === st.color || b === st.color) ? (done = true, `{${a}/${b}/P}`) : all)); }
  }
  return cost;
}

/** What plotting, foretelling or turning a card with morph face up costs after everything that changes it. */
export function specialPrice(state: GameState, player: PlayerId, how: 'plot' | 'foretell' | 'morph', cost: string): string {
  let n = 0;
  for (const p of ['p1', 'p2'] as const) for (const source of abilityHolders(state, p)) for (const st of defOf(state, source.id).static ?? []) {
    if (st.kind === 'specialLess' && st.how === how && (st.who === 'any' || p === player)) n += st.n;
  }
  return n ? reduceGeneric(mergeGeneric(cost), n) : cost;
}
export const anyTurnSpecial = (state: GameState, player: PlayerId, how: 'foretell'): boolean => abilityHolders(state, player).some((p) => defOf(state, p.id).static?.some((st) => st.kind === 'specialLess' && st.how === how && st.anyTurn));

/** An effect that changes costs by an amount read as it is made. */
export function scaledEmblem(state: GameState, e: Extract<Effect, { kind: 'emblem' }>, ctx: EffectCtx): Extract<Effect, { kind: 'emblem' }> {
  const times = evalAmt(state, e.scale, ctx);
  return { ...e, text: `${e.text} (${times})`, static: (e.static ?? []).map((st, i) => (i === 0 && st.kind === 'costLess' ? { ...st, n: st.n * times } : st)) };
}

/** A spell was cast: effects about "the next spell" that were about it are used up. */
export function useNext(state: GameState, player: PlayerId, id: string, def: CardDef): void {
  const ps = state.players[player];
  if (!ps.emblems?.length) return;
  const left = ps.emblems.filter((x) => !(defOf(state, x.id).static ?? []).some((st) => st.kind === 'costLess' && st.next && cardInZoneMatches(def, parseQuery(st.q)) && costApplies(state, st, player, id, def)));
  if (left.length === ps.emblems.length) return;
  if (left.length) ps.emblems = left; else delete ps.emblems;
}

/** Count activations for "the first ... ability you activate each turn". */
export function noteActivation(state: GameState, player: PlayerId, id: string): void {
  for (const source of abilityHolders(state, player)) for (const st of defOf(state, source.id).static ?? []) {
    if (st.kind !== 'abilityLess' || st.nth === undefined) continue;
    const perm = findPermanent(state, id)?.perm;
    if (!perm || !permMatches(state, perm, parseQuery(st.q), player, source.id)) continue;
    const key = `#activate:${player}:${st.q}`;
    const tally = ((state.turnFacts ??= {}).tally ??= {});
    tally[key] = (tally[key] ?? 0) + 1;
    return;
  }
}
