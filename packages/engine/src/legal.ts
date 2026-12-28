// Legality checks shared by action validation, auto-pass logic, the views and the bot.
import { abilityPrice, priced, pricedTargets, prices, reducePips } from './r2-costs.js';
import { spellSpending, spendingHow, spendingOn } from './r2-mana.js';
import { onlyPool } from './by-hand.js';
import { helpingPower, type HelpKind } from './r2-mechanics.js';
import { abilityCostPayable, aimedTargets, castSources, castsSpecially, specialActions, wayParts, wayVariants } from './castways.js';
import type {
  Action, ActivatedAbility, AbilityCost, CardDef, Color, Effect, GameState, Permanent, PlayerId, StaticEffect, TargetKind,
} from './types.js';
import { requiredBlocks } from './block-rules.js';
import {
  addCosts, adjustCost, canAttackNow, canBlockNow, canPayMana, cardInZoneMatches, checkCond, evalAmt, reduceGeneric, costWithX, defOf, effectivePower, findPermanent, hasKeyword, hasSubtype, hasX, isCreatureCard,
  isInstantSpeed, isQuery, keywordsOf, manaSources, opponentOf, parseQuery, permMatches, permsMatching, reading, sumStatic, targetCandidates,
} from './core.js';
import { attackTargetsError, loyaltyBlockReason, loyaltyOf, sorceryOnly } from './walkers.js';
import { castWays, craftMaterials, faceDef, hasCastFaces, isSpecialAction, landFaces, otherCastable, timingAllows, type CastWay } from './multipart.js';
import { countersOn } from './amounts.js';
import { bindX, slotOpen, splitSecond, tied } from './r2-amounts.js';
import { forSpell } from './r2-tokens.js';
import { blockCap, blockFloor, paramBlockReason } from './blocking.js';
import { canSacrifice, looseKind, blockersError, bindRefs, attackersError, barredFromAttack, blockerOf, sameBlockerError, trimAttackers } from './r2-rules.js';
import { attackTax, castForbidden, castWithFlash, hasRule, paramQuery, paramsOf } from './rules.js';

/** All target kinds a card's cast action must satisfy (spell targets plus ETB targets, in order). */
export function spellTargetKinds(def: CardDef): TargetKind[] {
  return (def.targets ?? []).map((t) => t.kind);
}

export function abilityTargetKinds(ability: ActivatedAbility): TargetKind[] {
  return ability.targets ?? [];
}

/**
 * All ordered target combinations for the given kinds. Returns [] when no target is legal.
 * Each separate target slot may choose any legal target, including the same permanent/player
 * as another slot (e.g. Agony Warp or Bounty of Might with multiple "target creature" sentences).
 */
export function targetCombos(
  state: GameState, player: PlayerId, asked: TargetKind[], sourceId?: string, optional?: readonly boolean[], colors: readonly Color[] = [], from?: CardDef, x?: number,
): string[][] {
  const kinds = bindX(asked, x);
  return kinds ? reading(state, () => combosFor(state, player, kinds, sourceId, optional, colors, from, x)) : [];
}

function combosFor(
  state: GameState, player: PlayerId, kinds: TargetKind[], sourceId?: string, optional?: readonly boolean[], colors: readonly Color[] = [], from?: CardDef, x?: number,
): string[][] {
  if (kinds.length === 0) return [[]];
  // An optional slot (an enters-the-battlefield trigger's target) with no legal choice is left empty ('').
  // A slot may depend on what an earlier one chose ("target creature that player controls").
  const bound = kinds.map((k) => k.includes('"@chosen') || (x !== undefined && k.includes('"xv"')));
  const lists = kinds.map((k, i) => {
    const l = slotOpen(state, player, k, sourceId) ? targetCandidates(state, player, bound[i] ? looseKind(k) : k, sourceId, colors, from) : [];
    const q = isQuery(k) ? parseQuery(k) : null;
    if (q?.opt) return [...l, ''];
    return l.length === 0 && optional?.[i] ? [''] : l;
  });
  if (lists.some((l) => l.length === 0)) return [];
  const out: string[][] = [];
  const chosen: string[] = [];
  const differ = kinds.map((k) => isQuery(k) && !!parseQuery(k).diff);
  const reps = kinds.map((k) => (isQuery(k) ? parseQuery(k).rep : undefined));
  const cap = reps.some(Boolean) || kinds.length > 3 ? 2000 : 256;
  const single = kinds.map((k) => isQuery(k) && !!parseQuery(k).one);
  // With very many choices, targets that mean the same are only offered in one order.
  const same = kinds.map((k) => isQuery(k) && !!parseQuery(k).same);
  const ordered = same.some(Boolean) && lists.reduce((n, l) => n * l.length, 1) > cap;
  const ties = kinds.map((k) => isQuery(k) && !!parseQuery(k).tie);
  const rec = (i: number): void => {
    if (out.length >= cap) return;
    if (i === lists.length) {
      out.push([...chosen]);
      return;
    }
    for (const id of lists[i]!) {
      // Dividing among targets: the same ones may repeat, in list order, up to the allowed number of different ones.
      const rep = reps[i];
      if (rep && i > 0 && chosen[i - 1] !== id && (lists[i]!.indexOf(id) < lists[i]!.indexOf(chosen[i - 1]!) || new Set([...chosen, id]).size > rep)) continue;
      if (differ[i] && id !== '' && chosen.includes(id)) continue;
      if (ordered && same[i] && id !== '' && i > 0 && lists[i]!.indexOf(id) < lists[i - 1]!.indexOf(chosen[i - 1]!)) continue;
      if (ties[i] && i > 0 && !tied(state, kinds[i]!, chosen[0]!, id)) continue;
      if (bound[i] && id !== '' && !targetCandidates(state, player, bindRefs(kinds[i]!, { targets: chosen, ...(x !== undefined ? { x } : {}) }), sourceId, colors, from).includes(id)) continue;
      if (single[i] && id !== '' && i > 0 && state.players.p1.graveyard.includes(id) !== state.players.p1.graveyard.includes(chosen[0]!)) continue;
      // Leaving out an earlier optional target instead of a later one is the same choice.
      if (differ[i] && id !== '' && i > 0 && chosen[i - 1] === '') continue;
      chosen.push(id);
      rec(i + 1);
      chosen.pop();
      if (out.length >= cap) return;
    }
  };
  if (ordered && kinds.every((k) => isQuery(k) && parseQuery(k).opt)) {
    // Any number of targets: fewer targets first, so that small choices are never left out.
    const pool = lists[0]!.filter((x) => x !== '');
    const add = (from: number, left: number): void => {
      if (out.length >= cap) return;
      if (!left) { out.push([...chosen]); return; }
      for (let i = from; i <= pool.length - left; i++) { chosen.push(pool[i]!); add(i + 1, left - 1); chosen.pop(); }
    };
    for (let n = 0; n <= Math.min(pool.length, lists.filter((l) => l.some(Boolean)).length); n++) add(0, n);
    return out;
  }
  rec(0);
  // Trailing empty optional slots are dropped, so a creature whose ETB trigger has no target is cast with no targets.
  return out.map((c) => {
    let n = c.length;
    while (n > 0 && c[n - 1] === '') n--;
    return n === c.length ? c : c.slice(0, n);
  });
}

/** Shift chosenN / controllerOfN references, for modes whose targets follow others. */
export function rebaseTargets(effects: Effect[], by: number): Effect[] {
  if (by === 0) return effects;
  return JSON.parse(JSON.stringify(effects).replace(/"(chosen|controllerOf|worn:chosen)(\d)(?=[":])/g, (_m, w: string, d: string) => `"${w}${Number(d) + by}`)) as Effect[];
}

/** The targets and effects of a spell cast with the given modes. */
export function spellParts(def: CardDef, modes?: readonly number[], how: { way?: string; extra?: string[] } = {}): { kinds: TargetKind[]; optional: boolean[]; effects: Effect[] } {
  const own = how.way || how.extra ? wayParts(def, { ...how, ...(modes ? { modes: [...modes] } : {}) }) : null;
  if (own) return own;
  const specs = def.targets ?? [];
  const kinds = specs.map((t) => t.kind);
  const optional = specs.map((t) => t.for === 'etb');
  const effects = [...(def.spellEffects ?? [])];
  for (const i of modes ?? []) {
    const mode = def.cast?.modes?.list[i];
    if (!mode) continue;
    effects.push(...rebaseTargets(mode.effects, kinds.length));
    for (const k of mode.targets ?? []) { kinds.push(k); optional.push(false); }
  }
  return { kinds, optional, effects };
}

/** One way to cast a card: chosen X, modes, kicker and flashback, with the resulting mana cost. */
export interface CastVariant {
  x?: number; modes?: number[]; kicked?: boolean; flashback?: boolean; face?: number; cost: string;
  /** Named way of casting and optional costs. */
  way?: string; extra?: string[];
  /** The price holds only when it targets what makes it cheaper (not part of the action). */
  aimed?: boolean;
  /** The same for effects that change the price by target (see r2-costs.ts). */
  price?: string;
}

export function modeSets(def: CardDef, kicked = false, extra: readonly string[] = []): (number[] | undefined)[] {
  const m = def.cast?.modes;
  if (!m) return [undefined];
  const { min, max } = m.paid && extra.includes(m.paid.name) ? m.paid : { min: m.min, max: kicked && m.kickedMax ? m.kickedMax : m.max };
  const out: number[][] = [];
  const rec = (from: number, cur: number[]): void => {
    if (cur.length >= min) out.push(cur);
    if (cur.length < max) for (let i = from; i < m.list.length; i++) rec(m.repeat ? i : i + 1, [...cur, i]);
  };
  rec(0, []);
  return out;
}

/** Values of X the player can pay for (at least 1). */
function xValues(state: GameState, player: PlayerId, cost: string, exclude: readonly string[] = [], final: (c: string) => string = (c) => c, help?: 'convoke' | 'improvise' | 'waterbend'): number[] {
  const most = manaSources(state, player, exclude).reduce((n, src) => n + src.units.length, 0) + (state.players[player].mana?.length ?? 0) + (state.players[player].tiedMana?.length ?? 0);
  const out: number[] = [];
  for (let x = 1; x <= Math.min(most + (help ? 10 : 5), 30); x++) {
    if (!canPayMana(state, player, final(costWithX(cost, x)), exclude, help)) break;
    out.push(x);
  }
  return out;
}

/** Every affordable way to cast the card from where it is (targets not considered). */
export function castVariants(state: GameState, player: PlayerId, instanceId: string): CastVariant[] {
  return spendingOn(spellSpending(state, player, instanceId), () => castVariantsNow(state, player, instanceId));
}
function castVariantsNow(state: GameState, player: PlayerId, instanceId: string): CastVariant[] {
  if (castsSpecially(defOf(state, instanceId)) && !hasCastFaces(defOf(state, instanceId))) return wayVariants(state, player, instanceId);
  const ways = castWays(state, player, instanceId);
  if (!hasCastFaces(defOf(state, instanceId))) return ways.flatMap((w) => faceVariants(state, player, instanceId, w));
  // Each face has its own timing.
  return ways.filter((w) => timingAllows(state, player, w.def) && !costBlockReason(state, player, w.def.cast?.additional, instanceId)).flatMap((w) => faceVariants(state, player, instanceId, w));
}

function faceVariants(state: GameState, player: PlayerId, instanceId: string, way: CastWay): CastVariant[] {
  return forSpell(way.def, () => faceVariantsOf(state, player, instanceId, way));
}
function faceVariantsOf(state: GameState, player: PlayerId, instanceId: string, { face, def, cost: base, graveyard: flashback }: CastWay): CastVariant[] {
  const final = (c: string): string => adjustCost(state, player, instanceId, c, def);
  const help = def.cast?.help as 'convoke' | 'improvise' | undefined;
  const out: CastVariant[] = [];
  spendingHow({ def, flashback: !!flashback, kicked: false, faceDown: false });
  // Evoke, dash and the like replace the mana cost; the choice travels as "kicked".
  const alt = !flashback && def.cast?.alt && checkCond(state, def.cast.alt.if, { controller: player, sourceId: instanceId }) ? def.cast.alt.cost : undefined;
  for (const kicked of def.cast?.kicker || alt !== undefined ? [false, true] : [false]) {
    const cost = kicked ? alt ?? addCosts(base, def.cast!.kicker) : base;
    spendingHow({ kicked: kicked && !!def.cast?.kicker, way: kicked && !def.cast?.kicker ? def.cast?.alt?.name : undefined });
    const byTarget = (modes: number[] | undefined) => prices(state, player, def, () => { const p = spellParts(def, modes, {}); return targetCombos(state, player, p.kinds, undefined, p.optional, def.colors, def); });
    if (byTarget(modeSets(def, kicked)[0])[0] !== undefined || modeSets(def, kicked).some((m) => byTarget(m)[0] !== undefined)) {
      for (const modes of modeSets(def, kicked)) for (const price of byTarget(modes)) {
        const pay = (c: string): string => priced(final(c), price);
        const list: { x?: number; cost: string }[] = hasX(cost) ? xValues(state, player, cost, [], pay, help).map((x) => ({ x, cost: pay(costWithX(cost, x)) })) : canPayMana(state, player, pay(cost), [], help) ? [{ cost: pay(cost) }] : [];
        for (const v of list) out.push({ ...v, ...(modes ? { modes } : {}), ...(kicked ? { kicked: true } : {}), ...(flashback ? { flashback: true } : {}), ...(face ? { face } : {}), ...(price !== undefined ? { price } : {}) });
      }
      continue;
    }
    const paid: { x?: number; cost: string }[] = hasX(cost)
      ? xValues(state, player, cost, [], final, help).map((x) => ({ x, cost: final(costWithX(cost, x)) }))
      : canPayMana(state, player, final(cost), [], help) ? [{ cost: final(cost) }] : [];
    for (const v of paid) for (const modes of modeSets(def, kicked)) {
      out.push({ ...v, ...(modes ? { modes } : {}), ...(kicked ? { kicked: true } : {}), ...(flashback ? { flashback: true } : {}), ...(face ? { face } : {}) });
    }
  }
  return out;
}

export function variantTargets(state: GameState, player: PlayerId, def: CardDef, v: Pick<CastVariant, 'modes' | 'face' | 'way' | 'extra' | 'aimed' | 'x' | 'price'>): string[][] {
  def = faceDef(def, v.face);
  const { kinds, optional } = spellParts(def, v.modes, v);
  return aimedTargets(state, player, def, v, targetCombos(state, player, kinds, undefined, optional, def.colors, def, v.x));
}

export function totalPower(state: GameState, ids: readonly string[], how: HelpKind = 'crew'): number {
  return ids.reduce((n, id) => n + helpingPower(state, id, how), 0);
}

/** What may be sacrificed or discarded for a cost, and how many are needed; null when the cost has no such choice. */
export function costChoices(state: GameState, player: PlayerId, cost: AbilityCost | undefined, card: string): { ids: string[]; count: number; power?: number; zone: 'battlefield' | 'hand' | 'graveyard'; prompt: string; how?: 'tap' | 'bounce' | 'exile' | 'counter' } | null {
  if (cost?.crew !== undefined) {
    const ids = state.players[player].battlefield.filter((x) => x.id !== card && !x.tapped && defOf(state, x.id).cardTypes.includes('creature') && (cost.saddle || !hasKeyword(state, x, 'cantCrew'))).map((x) => x.id);
    return { ids, count: 1, power: cost.crew, zone: 'battlefield', prompt: `${cost.saddle ? 'Saddle' : 'Crew'} ${cost.crew}: tap creatures with total power ${cost.crew} or more (choose none to cancel).` };
  }
  if (cost?.craft) return { ids: craftMaterials(state, player, cost.craft, card), count: 1, zone: 'battlefield', prompt: 'Exile one of these to craft (choose none to cancel).' };
  if (cost?.sac) {
    const { q } = cost.sac;
    const ids = reading(state, () => permsMatching(state, q, player, card).filter((x) => x.controller === player && canSacrifice(state, x)).map((x) => x.id));
    return { ids, count: cost.sac.count, zone: 'battlefield', prompt: `Sacrifice ${cost.sac.count === 1 ? 'a permanent' : `${cost.sac.count} permanents`} to pay the cost (choose none to cancel).` };
  }
  if (cost?.tapOther) {
    // Something that also makes the mana for this cost is only offered while the rest can still pay.
    const ids = permsMatching(state, cost.tapOther.q, player, card).filter((x) => x.controller === player && !x.tapped && !(x.id === card && (cost.tap || cost.sacrifice))).map((x) => x.id)
      .filter((id) => !cost.mana || !defOf(state, id).mana || canPayMana(state, player, costWithX(cost.mana, hasX(cost.mana) ? 1 : 0), [id, ...(cost.tap ? [card] : [])]));
    return { ids, count: cost.tapOther.count, zone: 'battlefield', prompt: `Tap ${cost.tapOther.count === 1 ? 'a permanent' : `${cost.tapOther.count} permanents`} to pay the cost (choose none to cancel).`, how: 'tap' };
  }
  if (cost?.bounce) {
    const ids = permsMatching(state, cost.bounce.q, player, card).filter((x) => x.controller === player).map((x) => x.id);
    return { ids, count: cost.bounce.count, zone: 'battlefield', prompt: cost.bounce.exile ? 'Exile a permanent to pay the cost (choose none to cancel).' : `Return ${cost.bounce.count === 1 ? 'a permanent' : `${cost.bounce.count} permanents`} to hand to pay the cost (choose none to cancel).`, how: cost.bounce.exile ? 'exile' : 'bounce' };
  }
  if (cost?.exileGy) {
    const q = cost.exileGy.q ? parseQuery(cost.exileGy.q) : null;
    const ids = state.players[player].graveyard.filter((id) => id !== card && (!q || cardInZoneMatches(defOf(state, id), q)));
    return { ids, count: cost.exileGy.count, zone: 'graveyard', prompt: `Exile ${cost.exileGy.count === 1 ? 'a card' : `${cost.exileGy.count} cards`} from your graveyard to pay the cost (choose none to cancel).`, how: 'exile' };
  }
  if (cost?.counterFrom) {
    const ids = permsMatching(state, cost.counterFrom.q, player, card).filter((x) => x.controller === player && countersOn(x, cost.counterFrom!.name) > 0).map((x) => x.id);
    return { ids, count: 1, zone: 'battlefield', prompt: 'Remove a counter from one of these to pay the cost (choose none to cancel).', how: 'counter' };
  }
  if (cost?.discard) {
    const dq = cost.discardQ ? parseQuery(cost.discardQ) : null;
    const ids = state.players[player].hand.filter((id) => id !== card && (!dq || cardInZoneMatches(defOf(state, id), dq)));
    return { ids, count: cost.discard, zone: 'hand', prompt: `Discard ${cost.discard === 1 ? 'a card' : `${cost.discard} cards`} to pay the cost (choose none to cancel).` };
  }
  return null;
}

/** Abilities that just make mana resolve at once and never give a reason to stop and wait. */
export function isManaAbility(a: ActivatedAbility): boolean {
  return (a.makesMana || a.effects[0]?.kind === 'addMana' || a.effects[0]?.kind === 'manaChoice') && !a.targets?.length && a.cost.loyalty === undefined;
}

/** The permanents whose tapping costs the least mana. */
export function leastUseful(state: GameState, ids: readonly string[], count: number): string[] {
  return [...ids].sort((a, b) => Number(!!defOf(state, a).mana) - Number(!!defOf(state, b).mana)).slice(0, count);
}

export function costBlockReason(state: GameState, player: PlayerId, cost: AbilityCost | undefined, card: string): string | null {
  if (cost?.energy && (state.players[player].energy ?? 0) < cost.energy) return 'Not enough energy';
  if (cost?.counter) {
    const perm = findPermanent(state, card)?.perm;
    const have = countersOn(perm, cost.counter.name);
    if (have < cost.counter.count) return 'Not enough counters';
  }
  if (cost?.counterX && countersOn(findPermanent(state, card)?.perm, cost.counterX) < 1) return 'Not enough counters';
  if (cost?.millCards && state.players[player].library.length < cost.millCards) return 'Not enough cards to mill';
  if (cost?.granter) {
    const by = findPermanent(state, cost.granter.id)?.perm;
    const { act } = cost.granter;
    if (!by || (act === 'sacrifice' && by.controller !== player) || (act === 'unattach' && by.attachedTo !== card) || (act === 'tap' && by.tapped)) return 'The cost cannot be paid';
  }
  if (cost?.untapThis && !findPermanent(state, card)?.perm.tapped) return 'This permanent is not tapped';
  if (cost?.discardRandom && state.players[player].hand.filter((id) => id !== card).length < cost.discardRandom) return 'Not enough cards to discard';
  if (cost?.life && (state.players[player].life < cost.life || hasRule(state, player, 'lifeLocked'))) return 'Not enough life';
  if (cost?.take) return abilityCostPayable(state, player, cost, card, '', 1) ? null : 'The cost cannot be paid';
  const need = costChoices(state, player, cost, card);
  if (need?.power !== undefined && totalPower(state, need.ids, cost?.saddle ? 'saddle' : 'crew') < need.power) return `Not enough power to ${cost?.saddle ? 'saddle' : 'crew'}`;
  if (need && need.ids.length < need.count) return need.zone === 'hand' ? 'Not enough cards to discard' : need.how ? 'Nothing to pay the cost with' : 'Nothing to sacrifice';
  if (need?.how === 'tap' && need.count > 1 && cost?.mana && !canPayMana(state, player, costWithX(cost.mana, hasX(cost.mana) ? 1 : 0), [...leastUseful(state, need.ids, need.count), ...(cost.tap ? [card] : [])])) return 'Not enough mana';
  return null;
}

/** Target combinations for casting a card without modes. */
export function castTargetCombos(state: GameState, player: PlayerId, def: CardDef): string[][] {
  const specs = def.targets ?? [];
  return targetCombos(state, player, specs.map((t) => t.kind), undefined, specs.map((t) => t.for === 'etb'), def.colors, def);
}

/** Returns null if `player` may cast the card in hand right now, else a readable reason. */
/** Cards in hand, and exiled cards an effect lets the player play. */
export function inHandOrPlayable(state: GameState, player: PlayerId, id: string): boolean {
  return playSource(state, player, id) !== null;
}

/** Where `player` may play or cast this card from, and on what terms (flashback aside). */
export interface PlaySource { zone: 'hand' | 'exile' | 'graveyard' | 'library'; owner: PlayerId; free?: boolean; cost?: string; anyMana?: boolean; exileAfter?: boolean; castOnly?: boolean; via?: string; only?: number }
export function playSource(state: GameState, player: PlayerId, id: string): PlaySource | null {
  const ps = state.players[player];
  const zone = ps.hand.includes(id) ? 'hand' : ps.graveyard.includes(id) ? 'graveyard' : ps.library[0] === id ? 'library' : null;
  if (!zone) {
    const entry = ps.playable?.find((x) => x.id === id && checkCond(state, x.if, { controller: player }));
    if (!entry) return ps.exile.includes(id) && castsSelf(state, player, id, 'exile') ? { zone: 'exile', owner: player, castOnly: true } : null;
    const owner = (['p1', 'p2'] as const).find((p) => state.players[p].exile.includes(id));
    if (!owner) return null;
    return { zone: 'exile', owner, ...(entry.free ? { free: true } : {}), ...(entry.cost !== undefined ? { cost: entry.cost } : {}), ...(entry.anyMana ? { anyMana: true } : {}), ...(entry.exileAfter ? { exileAfter: true } : {}), ...(entry.castOnly ? { castOnly: true } : {}), ...(entry.only !== undefined ? { only: entry.only } : {}) };
  }
  const from = zone === 'library' ? 'top' : zone;
  for (const { st, id: via } of playFromStatics(state, player)) {
    if (st.zone !== from || !cardInZoneMatches(defOf(state, id), parseQuery(st.q))) continue;
    if (st.oncePerTurn && state.activePlayer !== player) continue;
    if (st.oncePerTurn && state.turnFacts?.playedFrom?.includes(via)) continue;
    if (!checkCond(state, st.if, { controller: player, sourceId: via })) continue;
    return { zone, owner: player, ...(st.free ? { free: true } : {}), ...(st.exileAfter ? { exileAfter: true } : {}), ...(st.oncePerTurn ? { via } : {}) };
  }
  if (zone === 'graveyard' && castsSelf(state, player, id, 'graveyard')) return { zone, owner: player, castOnly: true };
  return zone === 'hand' ? { zone, owner: player } : null;
}

const castsSelf = (state: GameState, player: PlayerId, id: string, zone: 'graveyard' | 'exile'): boolean => !!defOf(state, id).static?.some((s) => s.kind === 'castSelf' && s.zone === zone && checkCond(state, s.if, { controller: player, sourceId: id }));

function playFromStatics(state: GameState, player: PlayerId): { st: Extract<StaticEffect, { kind: 'playFrom' }>; id: string }[] {
  const out: { st: Extract<StaticEffect, { kind: 'playFrom' }>; id: string }[] = [];
  for (const perm of state.players[player].battlefield) for (const st of defOf(state, perm.id).static ?? []) if (st.kind === 'playFrom') out.push({ st, id: perm.id });
  return out;
}

/** Cards outside the hand that `player` may currently play or cast. */
export function playableElsewhere(state: GameState, player: PlayerId): string[] {
  const ps = state.players[player];
  const ids = (ps.playable ?? []).map((x) => x.id);
  const zones = new Set(playFromStatics(state, player).map((x) => x.st.zone));
  if (zones.has('graveyard')) ids.push(...ps.graveyard);
  else ids.push(...ps.graveyard.filter((id) => castsSelf(state, player, id, 'graveyard')));
  ids.push(...ps.exile.filter((id) => castsSelf(state, player, id, 'exile')));
  if (zones.has('top') && ps.library[0]) ids.push(ps.library[0]);
  return [...new Set(ids)].filter((id) => playSource(state, player, id) !== null);
}

export function castBlockReason(state: GameState, player: PlayerId, instanceId: string, requirePriority = true): string | null {
  if (state.phase !== 'play') return 'The game is not in progress';
  const def = defOf(state, instanceId);
  if (hasCastFaces(def)) return facedCastBlockReason(state, player, instanceId, requirePriority);
  const inHand = inHandOrPlayable(state, player, instanceId);
  if (!inHand && !(def.cast?.flashback && state.players[player].graveyard.includes(instanceId)) && !castSources(state, player).includes(instanceId)) return 'That card is not in your hand';
  if (def.cardTypes.includes('land') && !def.cast?.morph) return 'Lands are played, not cast';
  if (requirePriority && state.priority !== player) return 'You do not have priority';
  const stopped = castForbidden(state, player, def) ?? (splitSecond(state) ? 'A spell with split second is waiting to resolve' : null);
  if (stopped) return stopped;
  if (def.cast?.ways || def.cast?.morph) {
    // Each way of casting has its own timing.
  } else if (isInstantSpeed(def) || castWithFlash(state, player, def)) {
    if (requirePriority && state.priority !== player) return 'You do not have priority';
  } else {
    if (state.activePlayer !== player) return 'You can only cast this during your own main phase';
    if (state.step !== 'main1' && state.step !== 'main2') return 'You can only cast this during your main phase';
    if (state.stack.length > 0) return 'You can only cast this when the stack is empty';
  }
  const why = costBlockReason(state, player, def.cast?.additional, instanceId);
  if (why) return why;
  const variants = castVariants(state, player, instanceId);
  if (variants.length === 0) return `Not enough mana (needs ${(inHand ? def.manaCost : def.cast?.flashback) ?? '0'})`;
  if (((def.targets?.length ?? 0) > 0 || def.cast?.modes) && !variants.some((v) => variantTargets(state, player, def, v).length > 0)) return 'No legal targets';
  return null;
}

/** The same for a card with several castable faces: null when at least one can be cast. */
function facedCastBlockReason(state: GameState, player: PlayerId, instanceId: string, requirePriority: boolean): string | null {
  const ways = castWays(state, player, instanceId);
  if (ways.length === 0) return 'You cannot cast that card from there';
  if (requirePriority && state.priority !== player) return 'You do not have priority';
  if (!ways.some((w) => timingAllows(state, player, w.def))) return 'You can only cast this during your own main phase when the stack is empty';
  const variants = castVariants(state, player, instanceId);
  if (variants.length === 0) return `Not enough mana (needs ${ways.map((w) => w.cost || '0').join(' or ')})`;
  return variants.some((v) => variantTargets(state, player, defOf(state, instanceId), v).length > 0) ? null : 'No legal targets';
}

/** Returns null if `player` may play the land right now, else a reason. */
export function playLandBlockReason(state: GameState, player: PlayerId, instanceId: string, face?: number): string | null {
  if (state.phase !== 'play') return 'The game is not in progress';
  if (state.priority !== player) return 'You do not have priority';
  if (state.activePlayer !== player) return 'You can only play a land during your own turn';
  if (state.step !== 'main1' && state.step !== 'main2') return 'You can only play a land during your main phase';
  if (state.stack.length > 0) return 'You can only play a land when the stack is empty';
  const source = playSource(state, player, instanceId);
  if (!source) return 'That card is not in your hand';
  const def = defOf(state, instanceId);
  if (!landFaces(def).includes(face ?? 0)) return 'That card is not a land';
  if (source.only !== undefined && source.only !== (face ?? 0)) return 'You may not play that part of the card';
  if (hasRule(state, player, 'cantPlayLand')) return 'An effect stops you playing lands';
  if (source.castOnly) return 'You may cast that card, not play it';
  if (state.players[player].landsPlayedThisTurn >= 1 + sumStatic(state, player, 'extraLand')) return 'You have already played a land this turn';
  return null;
}

/** Returns null if `player` may activate ability `idx` of `permId` right now, else a reason. */
export function activationBlockReason(state: GameState, player: PlayerId, permId: string, idx: number, requirePriority = true): string | null {
  if (state.phase !== 'play') return 'The game is not in progress';
  if (!state.cardOf[permId]) return 'No such permanent';
  const def = defOf(state, permId);
  const ability = def.activated?.[idx];
  if (!ability) return 'No such ability';
  const perm = findPermanent(state, permId)?.perm;
  if (ability.zone) {
    if (!state.players[player][ability.zone].includes(permId)) return `That card is not in your ${ability.zone}`;
  } else {
    if (!perm) return 'That permanent is no longer on the battlefield';
    if (perm.controller !== player && !ability.any) return 'You do not control that permanent';
    const kws = keywordsOf(state, perm);
    if (kws.has('noActivate') || (kws.has('noActivateNonMana') && !isManaAbility(ability))) return 'An effect stops this ability being activated';
    if (ability.once && perm.abilityUses?.[`a${idx}`]) return 'You can only activate this once each turn';
    const whyLoyalty = loyaltyBlockReason(state, perm, ability);
    if (whyLoyalty) return whyLoyalty;
    if (ability.times && (perm.abilityUses?.[`a${idx}`] ?? 0) >= ability.times) return `You can only activate this ${ability.times} times each turn`;
    if (ability.onceEver && perm.usedModes?.includes(-1 - idx)) return 'You can only activate this once';
  }
  if (requirePriority && state.priority !== player) return 'You do not have priority';
  if (splitSecond(state) && !isManaAbility(ability)) return 'A spell with split second is waiting to resolve';
  if (sorceryOnly(state, player, permId, ability)) {
    if (state.activePlayer !== player) return 'You can only activate this during your own main phase';
    if (state.step !== 'main1' && state.step !== 'main2') return 'You can only activate this during your main phase';
    if (state.stack.length > 0) return 'You can only activate this when the stack is empty';
  }
  const cost = ability.cost;
  if (cost.untap && perm) {
    if (!perm.tapped) return 'This permanent is not tapped';
    if (isCreatureCard(def) && perm.summoningSick && !hasKeyword(state, perm, 'haste')) return 'This creature has summoning sickness';
  }
  if (cost.untapThis && perm && isCreatureCard(def) && perm.summoningSick && !hasKeyword(state, perm, 'haste')) return 'This creature has summoning sickness';
  if (cost.tap && perm) {
    if (perm.tapped) return 'This permanent is already tapped';
    if (isCreatureCard(def) && perm.summoningSick && !hasKeyword(state, perm, 'haste')) return 'This creature has summoning sickness';
  }
  if (ability.if && !checkCond(state, ability.if, { controller: player, sourceId: permId })) return 'You cannot activate this right now';
  const whyCost = costBlockReason(state, player, cost, permId);
  if (whyCost) return whyCost;
  // A permanent tapped as part of the cost cannot also be tapped for mana to pay it.
  if (cost.take && !(cost.mana && hasX(cost.mana) ? abilityCostPayable(state, player, cost, permId, costWithX(cost.mana, 0), 0) : abilityCostPayable(state, player, cost, permId))) return 'The cost cannot be paid';
  if (cost.mana && abilityCosts(state, player, permId, ability).length === 0) return `Not enough mana (needs ${cost.mana})`;
  const kinds = abilityTargetKinds(ability);
  if (kinds.length > 0 && targetCombos(state, player, kinds, permId, undefined, def.colors).length === 0) return 'No legal targets';
  if (kinds.some((k) => k.includes('"xv"')) && !abilityCosts(state, player, permId, ability).some(({ x }) => targetCombos(state, player, kinds, permId, undefined, def.colors, undefined, x).length > 0)) return 'No legal targets';
  if (cost.sacrifice && !cost.exileHere && canSacrifice(state, findPermanent(state, permId)?.perm ?? null) === false) return 'That permanent cannot be sacrificed';
  return null;
}

/** The printed mana cost of an ability after its own reductions. */
function cheaper(state: GameState, player: PlayerId, permId: string, ability: ActivatedAbility): string {
  let mana = ability.cost.mana ?? '';
  let n = 0;
  for (const l of ability.less ?? []) {
    const ctx = { controller: player, sourceId: permId };
    if (!checkCond(state, l.if, ctx)) continue;
    if (l.to !== undefined) mana = l.to;
    n += (l.n ?? 0) * evalAmt(state, l.per, ctx);
    if (l.pips) mana = reducePips(mana, l.pips, evalAmt(state, l.per, ctx), true);
  }
  return reduceGeneric(mana, n);
}

/** Payable mana costs of an ability, one per value of X. */
export function abilityCosts(state: GameState, player: PlayerId, permId: string, ability: ActivatedAbility): AbilityPrice[] {
  const def = defOf(state, permId);
  return spendingOn({ kind: ability.effects[0]?.kind === 'unlock' ? 'unlock' : ability.effects[0]?.kind === 'mark' ? 'level' : 'ability', player, def, id: permId, ability }, () => {
    const mana = abilityPrice(state, player, permId, ability, cheaper(state, player, permId, ability));
    return prices(state, player, def, () => targetCombos(state, player, abilityTargetKinds(ability), permId, undefined, def.colors), { a: ability, id: permId })
      .flatMap((price) => costsAt(state, player, permId, ability, priced(mana, price)).map((c) => (price === undefined ? c : { ...c, price })));
  });
}
export interface AbilityPrice { x?: number; mana: string; /** Only for targets that lead to this price. */ price?: string }
/** The target choices of an ability that go with one of its prices. */
export function abilityTargets(state: GameState, player: PlayerId, permId: string, ability: ActivatedAbility, price: string | undefined, combos: string[][]): string[][] {
  return pricedTargets(state, player, defOf(state, permId), price, combos, { a: ability, id: permId });
}
function costsAt(state: GameState, player: PlayerId, permId: string, ability: ActivatedAbility, mana: string): { x?: number; mana: string }[] {
  const exclude = ability.cost.tap ? [permId] : [];
  const help = ability.cost.waterbend ? 'waterbend' : undefined;
  if (ability.cost.loyalty === 'X') {
    const perm = findPermanent(state, permId)?.perm;
    return Array.from({ length: (perm ? loyaltyOf(state, perm) : 0) + 1 }, (_, x) => ({ x, mana }));
  }
  if (ability.cost.counterX) {
    if (!canPayMana(state, player, mana, exclude)) return [];
    return Array.from({ length: Math.min(30, countersOn(findPermanent(state, permId)?.perm, ability.cost.counterX)) }, (_, i) => ({ x: i + 1, mana }));
  }
  if (hasX(mana) && ability.xIs) {
    const only = evalAmt(state, ability.xIs, { controller: player, sourceId: permId });
    return xValues(state, player, mana, exclude, undefined, help).filter((x) => x === only).map((x) => ({ x, mana: costWithX(mana, x) }));
  }
  if (ability.cost.lifeX || ability.cost.take?.some((t) => t.x)) {
    // X is how much life is paid, or how many are used up; the same X may be in the mana cost.
    const out: { x?: number; mana: string }[] = [];
    for (let x = 0; x <= 30; x++) {
      const price = hasX(mana) ? costWithX(mana, x) : mana;
      if (abilityCostPayable(state, player, ability.cost, permId, price, x) && canPayMana(state, player, price, exclude)) out.push({ x, mana: price });
      else if (x > 0) break;
    }
    return out;
  }
  if (hasX(mana)) return xValues(state, player, mana, exclude, undefined, help).map((x) => ({ x, mana: costWithX(mana, x) }));
  return canPayMana(state, player, mana, exclude, help) ? [{ mana }] : [];
}

/** Cards whose abilities or flashback may be usable by `player`, wherever they are. */
export function abilitySources(state: GameState, player: PlayerId): string[] {
  const ps = state.players[player];
  return [
    ...ps.battlefield.map((x) => x.id),
    ...state.players[opponentOf(player)].battlefield.map((x) => x.id).filter((id) => defOf(state, id).activated?.some((a) => a.any)),
    ...ps.hand.filter((id) => defOf(state, id).activated?.some((a) => a.zone === 'hand')),
    ...ps.graveyard.filter((id) => defOf(state, id).activated?.some((a) => a.zone === 'graveyard')),
  ];
}

export function castableCards(state: GameState, player: PlayerId): string[] {
  const ps = state.players[player];
  return [...new Set([...ps.hand, ...playableElsewhere(state, player), ...ps.graveyard.filter((id) => defOf(state, id).cast?.flashback !== undefined), ...otherCastable(state, player), ...castSources(state, player)])];
}

/** Does `player` (who currently has priority) have any instant-speed spell or ability to use? */
export function hasInstantActions(state: GameState, player: PlayerId): boolean {
  if (state.phase !== 'play' || state.priority !== player) return false;
  for (const id of castableCards(state, player)) {
    const def = defOf(state, id);
    if (!isInstantSpeed(def) && !hasCastFaces(def) && !def.faceOf && !castWithFlash(state, player, def) && !def.cast?.ways?.some((w) => w.timing === 'instant' || w.timing === 'blocks')) continue;
    if (castBlockReason(state, player, id, true) === null) return true;
  }
  if (state.players[player].battlefield.some((x) => x.faceDown) && specialActions(state, player).some((a) => a.how === 'faceUp')) return true;
  for (const id of abilitySources(state, player)) {
    const def = defOf(state, id);
    if (!def.activated?.length) continue;
    for (let i = 0; i < def.activated.length; i++) {
      if (sorceryOnly(state, player, id, def.activated[i]!) || isManaAbility(def.activated[i]!) || isSpecialAction(def.activated[i]!)) continue;
      if (activationBlockReason(state, player, id, i, true) === null) return true;
    }
  }
  return false;
}

/** Creatures that could legally be declared as attackers right now. */
export function possibleAttackers(state: GameState, player: PlayerId): string[] {
  if (state.phase !== 'play' || state.activePlayer !== player || state.step !== 'declareAttackers' || state.combat !== null) return [];
  return state.players[player].battlefield.filter((p) => canAttackNow(state, p)).map((p) => p.id);
}

/** Reason a specific blocker cannot block a specific attacker, or null if legal. */
export function blockerBlockReason(state: GameState, blockerId: string, attackerId: string): string | null {
  const combat = state.combat;
  if (!combat) return 'There is no combat';
  blockerId = blockerOf(blockerId);
  const defender = opponentOf(state.activePlayer);
  const blockerFound = findPermanent(state, blockerId);
  if (!blockerFound || blockerFound.perm.controller !== defender) return 'You do not control that blocker';
  const blocker = blockerFound.perm;
  if (!canBlockNow(state, blocker)) return 'That creature cannot block';
  if (!combat.attackers.includes(attackerId)) return 'That creature is not attacking';
  const attackerFound = findPermanent(state, attackerId);
  if (!attackerFound || attackerFound.perm.controller !== state.activePlayer) return 'That attacker is no longer attacking';
  const attacker = attackerFound.perm;
  const aKws = keywordsOf(state, attacker);
  const bKws = keywordsOf(state, blocker);
  if (aKws.has('unblockable')) return 'That attacker cannot be blocked';
  if (aKws.has('flying') && !bKws.has('flying') && !bKws.has('reach')) return 'Only flying or reach creatures can block a flying attacker';
  return evasionReason(state, attacker, blocker);
}

const LANDWALK = { plainswalk: 'Plains', islandwalk: 'Island', swampwalk: 'Swamp', mountainwalk: 'Mountain', forestwalk: 'Forest' } as const;

/** Evasion abilities other than flying and "can't be blocked". */
export function evasionReason(state: GameState, attacker: Permanent, blocker: Permanent): string | null {
  const a = keywordsOf(state, attacker);
  const b = keywordsOf(state, blocker);
  const aDef = defOf(state, attacker.id);
  const bDef = defOf(state, blocker.id);
  const artifact = bDef.cardTypes.includes('artifact');
  if (b.has('blocksOnlyFlying') && !a.has('flying')) return 'That creature can only block creatures with flying';
  if (a.has('shadow') !== b.has('shadow')) return 'Shadow creatures can only block and be blocked by shadow creatures';
  if (a.has('horsemanship') && !b.has('horsemanship')) return 'Only creatures with horsemanship can block that attacker';
  if (a.has('fear') && !artifact && !bDef.colors.includes('B')) return 'Only artifact or black creatures can block an attacker with fear';
  if (a.has('intimidate') && !artifact && !bDef.colors.some((c) => aDef.colors.includes(c))) return 'Only artifact creatures or ones sharing a colour can block an attacker with intimidate';
  if (a.has('skulk') && effectivePower(state, blocker) > effectivePower(state, attacker)) return 'A creature with greater power cannot block an attacker with skulk';
  const only = aDef.blockLimit?.only;
  if (blocker.cantBlockIds?.includes(attacker.id)) return 'That creature cannot block this attacker this turn';
  if (aDef.blockLimit?.stronger && effectivePower(state, blocker) > effectivePower(state, attacker)) return 'Creatures with greater power cannot block this attacker';
  if (only && !only.some((x) => permMatches(state, blocker, parseQuery(x), attacker.controller, attacker.id))) return 'That creature cannot block this attacker';
  if (aDef.blockLimit?.weaker && effectivePower(state, blocker) < effectivePower(state, attacker)) return 'Creatures with less power cannot block this attacker';
  const cannot = bDef.cantBlockQ;
  if (cannot && permMatches(state, attacker, parseQuery(cannot), blocker.controller, blocker.id)) return 'That creature cannot block this attacker';
  const limit = aDef.blockLimit?.q;
  if (limit && permMatches(state, blocker, parseQuery(limit), attacker.controller, attacker.id)) return 'That creature cannot block this attacker';
  const why = paramBlockReason(state, attacker, blocker, a, b);
  if (why) return why;
  if (bDef.colors.some((c) => a.has(`pro${c}`))) return 'That attacker has protection from the blocker\'s colour';
  for (const [kw, land] of Object.entries(LANDWALK)) {
    if (a.has(kw as keyof typeof LANDWALK) && state.players[blocker.controller].battlefield.some((x) => defOf(state, x.id).cardTypes.includes('land') && hasSubtype(defOf(state, x.id), land))) {
      return `That attacker has ${kw}`;
    }
  }
  return null;
}

/** Creatures that attack each combat if able and could attack now. */
export function requiredAttackers(state: GameState, player: PlayerId): string[] {
  // Nobody has to pay to attack.
  if (attackTax(state, player, 1) > 0) return [];
  const able = possibleAttackers(state, player);
  const need = able.filter((id) => {
    const kws = keywordsOf(state, findPermanent(state, id)!.perm);
    return kws.has('mustAttack') && !(kws.has('cantAttackAlone') && able.length === 1) && attackTax(state, player, 1, [id]) === 0 && attackTax(state, player, 1, [id], true) === 0 && !barredFromAttack(state, findPermanent(state, id)!.perm, null);
  });
  // As many as may attack together.
  return need.length > 1 ? trimAttackers(state, player, need, need) : need;
}

/** True if the defending player has any legal block available. */
export function hasPossibleBlockers(state: GameState, defender: PlayerId): boolean {
  if (state.phase !== 'play' || state.activePlayer === defender || state.step !== 'declareBlockers') return false;
  const combat = state.combat;
  if (!combat || combat.attackers.length === 0 || combat.blocksDeclared) return false;
  const blockers = state.players[defender].battlefield.filter((p) => canBlockNow(state, p));
  for (const attackerId of combat.attackers) {
    const attacker = findPermanent(state, attackerId)?.perm;
    if (!attacker) continue;
    const eligible = blockers.filter((b) => blockerBlockReason(state, b.id, attackerId) === null);
    const need = blockFloor(state, attacker);
    if (eligible.length >= need) return true;
  }
  return false;
}

/** Does a creature that has to attack stay behind though it could join (or, when only some may attack, take the place of) the others? */
function requiredUnmet(state: GameState, player: PlayerId, attacking: ReadonlySet<string>): boolean {
  const need = requiredAttackers(state, player);
  if (need.every((id) => attacking.has(id))) return false;
  const must = (id: string): boolean => hasKeyword(state, findPermanent(state, id)!.perm, 'mustAttack');
  return [...attacking].filter(must).length < need.length;
}

export function validateDeclareAttackers(state: GameState, player: PlayerId, attackers: string[], targets?: Record<string, string>): string | null {
  if (state.phase !== 'play') return 'The game is not in progress';
  if (state.priority !== player || state.activePlayer !== player) return 'Not your turn to attack';
  if (state.step !== 'declareAttackers') return 'You can only declare attackers in your declare attackers step';
  if (state.combat !== null) return 'Attackers have already been declared';
  if (!Array.isArray(attackers)) return 'Invalid attackers';
  const seen = new Set<string>();
  for (const id of attackers) {
    if (typeof id !== 'string' || seen.has(id)) return 'Invalid attacker list';
    seen.add(id);
    const found = findPermanent(state, id);
    if (!found || found.perm.controller !== player) return 'You do not control that creature';
    if (!canAttackNow(state, found.perm)) {
      const kws = keywordsOf(state, found.perm);
      if (kws.has('defender') && !kws.has('ignoresDefender')) return 'A creature with defender cannot attack';
      if (found.perm.summoningSick && !kws.has('haste')) return 'That creature has summoning sickness';
      if (found.perm.tapped) return 'That creature is tapped';
      return 'That creature cannot attack';
    }
  }
  const together = attackersError(state, player, attackers, targets);
  if (together) return together;
  if (attackTax(state, player, attackers.length, attackers, true) > state.players[player].life) return 'You do not have enough life to attack with that many creatures';
  const tax = attackTax(state, player, attackers.length, attackers);
  if (tax > 0 && !canPayMana(state, player, `{${tax}}`)) return `Attacking with these creatures costs {${tax}}${onlyPool(player) ? ': tap for the mana first' : ''}`;
  if (requiredUnmet(state, player, seen)) return 'A creature that attacks each combat if able must attack';
  if (attackers.length === 1 && hasKeyword(state, findPermanent(state, attackers[0]!)!.perm, 'cantAttackAlone')) return "That creature can't attack alone";
  return attackTargetsError(state, player, attackers, targets);
}

export function validateDeclareBlockers(state: GameState, player: PlayerId, blocks: Record<string, string>): string | null {
  if (state.phase !== 'play') return 'The game is not in progress';
  const defender = opponentOf(state.activePlayer);
  if (player !== defender) return 'Only the defending player declares blockers';
  if (state.priority !== player) return 'You do not have priority';
  if (state.step !== 'declareBlockers') return 'You can only declare blockers in the declare blockers step';
  const combat = state.combat;
  if (!combat || combat.attackers.length === 0) return 'There is nothing to block';
  if (combat.blocksDeclared) return 'Blockers have already been declared';
  if (!blocks || typeof blocks !== 'object' || Array.isArray(blocks)) return 'Invalid blocks';
  const counts: Record<string, number> = {};
  for (const [blockerId, attackerId] of Object.entries(blocks)) {
    if (typeof attackerId !== 'string') return 'Invalid blocks';
    const why = blockerBlockReason(state, blockerId, attackerId);
    if (why) return why;
    counts[attackerId] = (counts[attackerId] ?? 0) + 1;
  }
  for (const attackerId of combat.attackers) {
    const attacker = findPermanent(state, attackerId)?.perm;
    if (!attacker) continue;
    const most = blockCap(state, attacker);
    if (most !== undefined && (counts[attackerId] ?? 0) > most) return `That attacker can't be blocked by more than ${most} creature${most === 1 ? '' : 's'}`;
    const n = counts[attackerId] ?? 0;
    const least = blockFloor(state, attacker);
    if (n > 0 && n < least) return hasKeyword(state, attacker, 'menace') && least === 2 ? 'A creature with menace can only be blocked by two or more creatures' : `That attacker can only be blocked by ${least} or more creatures`;
  }
  const twice = sameBlockerError(state, blocks);
  if (twice) return twice;
  const ids = [...new Set(Object.keys(blocks).map(blockerOf))];
  if (ids.length === 1 && hasKeyword(state, findPermanent(state, ids[0]!)!.perm, 'cantBlockAlone')) return "That creature can't block alone";
  const together = blockersError(state, player, blocks, ids);
  if (together) return together;
  if (requiredBlocks(state, player, blocks)) return 'A creature must block if able';
  return null;
}

/** Convenience: can `player` take any priority action that is not just passing? (Used by bot/tests.) */
export function hasAnyPriorityAction(state: GameState, player: PlayerId): boolean {
  if (state.priority !== player) return false;
  if (hasInstantActions(state, player)) return true;
  if (state.activePlayer === player && state.stack.length === 0) {
    if (state.step === 'main1' || state.step === 'main2') return true;
  }
  if (state.step === 'declareAttackers' && state.combat === null && possibleAttackers(state, player).length > 0) return true;
  if (state.step === 'declareBlockers' && hasPossibleBlockers(state, player)) return true;
  return false;
}
