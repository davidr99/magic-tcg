// Named ways of casting: optional and alternative costs, casting from other zones, cards put aside in
// exile, face-down cards, and copies of spells. Cards without any of these never reach this file.
import type {
  AbilityCost, Action, AfterEffect, Amt, AsideKind, CardDef, ChoiceEffect, CastNowStep, CastWay, Cond, CostTake, Effect, EffectCtx, GameEvent, GameState,
  Permanent, PlayerId, QueuedTrigger, StackItem, TargetKind, Zone,
} from './types.js';
import { triggerSpellCast } from './actions.js';
import {
  ALL_COLORS, addCosts, adjustCost, canPayMana, cardInZoneMatches, checkCond, costWithX, defOf, effectivePower, evalAmt, findPermanent, hasX, isInstantSpeed,
  manaSources, opponentOf, parseManaCost, parseQuery, permsMatching, reduceGeneric, targetCandidates,
} from './core.js';
import { canSacrifice } from './r2-rules.js';
import { donePaying, mayHelp, onlyPool, startPaying } from './by-hand.js';
import { attachPermanent, loseLife, movePermToZone, payManaCost, putCardOntoBattlefield, requestChoice, sacrificePermanent, tapPerm } from './effects.js';
import { putCounters } from './amounts.js';
import { refreshDerived } from './layers.js';
import { graveyardOf } from './replace.js';
import { castForbidden, castWithFlash } from './rules.js';
import { castVariants, hasPossibleBlockers, inHandOrPlayable, modeSets, playSource, rebaseTargets, spellParts, targetCombos, type CastVariant, type PlaySource } from './legal.js';
import { FACE_DOWN_SPELL, forSpell } from './r2-tokens.js';
import { anyTurnSpecial, priced, pricedTargets, prices, specialPrice, useNext } from './r2-costs.js';
import { settlePaid, spellSpending, spendingHow, spendingOn, spentLast, untilWhen } from './r2-mana.js';
import { shuffle } from './rng.js';
import { collectTriggers, describeTarget, triggerWard } from './triggers.js';
import { offeringLeft, splicedDef, splicedOn } from './r2-amounts.js';

const EVERY = 'q:{}' as const;

// ---------------------------------------------------------------------------
// Derived definitions
// ---------------------------------------------------------------------------

/** What a face-down creature looks like to everyone. */
export const FACE_DOWN: CardDef = {
  id: 'facedown', name: 'Face-down creature', manaCost: null, manaValue: 0, colors: [], typeLine: 'Creature', cardTypes: ['creature'], supertypes: [], subtypes: [],
  power: 2, toughness: 2, keywords: [], oracleText: '',
};
const FACE_DOWN_WARD: CardDef = { ...FACE_DOWN, id: 'facedown:ward', ward: '{2}', oracleText: 'Ward {2}' };
/** A card in exile that this viewer may not look at. */
export const HIDDEN_CARD: CardDef = { ...FACE_DOWN, id: 'facedown:card', name: 'Face-down card', typeLine: 'Card', cardTypes: [], power: undefined, toughness: undefined };

/** The card with the characteristics a way of casting gives it. */
function changed(def: CardDef, way: CastWay): CardDef {
  if (way.faceDown) return def.cast?.morph?.ward ? FACE_DOWN_WARD : FACE_DOWN;
  return way.as ? { ...def, ...way.as, id: `${def.id}~${way.name}`, art: def.art ?? def.id } : def;
}

/** Give a card a new instance id, so that nobody can tell which card went face down. */
export function freshId(state: GameState, id: string): string {
  const fresh = `f${state.nextInstance++}`;
  state.cardOf[fresh] = state.cardOf[id]!;
  delete state.cardOf[id];
  return fresh;
}

export const FACE_DOWN_WAY = 'Face down';
export const wayOf = (def: CardDef, name: string | undefined): CastWay | undefined => (name === FACE_DOWN_WAY && def.cast?.morph
  ? { name, cost: '{3}', timing: 'sorcery', faceDown: true } : name ? def.cast?.ways?.find((w) => w.name === name) : undefined);

/** Is anything about casting this card handled here? */
export function castsSpecially(def: CardDef): boolean {
  const c = def.cast;
  return !!c && !!(c.ways || c.extras || c.morph || c.spend || c.help === 'delve' || c.suspend || c.only || c.additional?.take || c.additional?.lifeX || c.modes?.costs || c.modes?.each
    || c.less?.some((x) => x.aim || x.if?.k === 'used'));
}

/** Cards outside the hand that one of their own ways of casting may work for. */
export function castSources(state: GameState, player: PlayerId): string[] {
  const ps = state.players[player];
  return [
    ...ps.graveyard.filter((id) => defOf(state, id).cast?.ways?.some((w) => w.from === 'graveyard')),
    ...ps.exile.filter((id) => ps.aside?.[id] ? ps.aside[id].turn < state.turn && ps.aside[id].how !== 'suspended' && ps.aside[id].how !== 'rebound' : defOf(state, id).cast?.ways?.some((w) => w.from === 'exile')),
  ];
}

// ---------------------------------------------------------------------------
// Costs
// ---------------------------------------------------------------------------

/** One thing to choose while paying. */
export interface Need { take: CostTake; ids: string[]; count: number; max: number; power?: number; mv?: number }

function needsOf(state: GameState, player: PlayerId, card: string, costs: readonly (AbilityCost | undefined)[], x = 0): Need[] {
  const takes: CostTake[] = [];
  for (const c of costs) {
    if (c?.sac) takes.push({ from: 'battlefield', do: 'sacrifice', q: c.sac.q, count: c.sac.count, text: `Sacrifice ${c.sac.count === 1 ? 'a permanent' : `${c.sac.count} permanents`}` });
    if (c?.tapOther) takes.push({ from: 'battlefield', do: 'tap', q: c.tapOther.q, count: c.tapOther.count, text: `Tap ${c.tapOther.count === 1 ? 'a permanent' : `${c.tapOther.count} permanents`}` });
    if (c?.bounce) takes.push({ from: 'battlefield', do: c.bounce.exile ? 'exile' : 'bounce', q: c.bounce.q, count: c.bounce.count, text: `${c.bounce.exile ? 'Exile' : 'Return to hand'} ${c.bounce.count === 1 ? 'a permanent' : `${c.bounce.count} permanents`}` });
    if (c?.exileGy) takes.push({ from: 'graveyard', do: 'exile', q: c.exileGy.q ?? EVERY, count: c.exileGy.count, text: `Exile ${c.exileGy.count === 1 ? 'a card' : `${c.exileGy.count} cards`} from your graveyard` });
    if (c?.discard) takes.push({ from: 'hand', do: 'discard', q: c.discardQ ?? EVERY, count: c.discard, text: `Discard ${c.discard === 1 ? 'a card' : `${c.discard} cards`}` });
    takes.push(...(c?.take ?? []));
  }
  // What the cost already taps or uses up itself cannot be tapped (or used up) again.
  const itself = (how: CostTake['do']): boolean => costs.some((c) => !!c && (!!c.sacrifice || !!c.exileHere || !!c.bounceSelf || (!!c.tap && how === 'tap')));
  const ps = state.players[player];
  // The same cost paid several times is one choice of several things, not one choice after another.
  const single = (t: CostTake): boolean => t.count > 0 && !t.x && !t.random && t.power === undefined && t.mv === undefined && t.do !== 'emerge' && t.do !== 'offering' && t.do !== 'harmonize';
  const merged = takes.filter((t, i) => !single(t) || takes.indexOf(t) === i).map((t) => {
    const times = single(t) ? takes.filter((o) => o === t).length : 1;
    return times > 1 ? { ...t, count: t.count * times, text: `${t.text} (${times} times)` } : t;
  });
  return merged.map((take): Need => {
    const inZone = (id: string): boolean => id !== card && [take.q, ...(take.or ? [take.or] : [])].some((q) => cardInZoneMatches(defOf(state, id), parseQuery(q)));
    const mine = (): string[] => [...new Set([take.q, ...(take.or ? [take.or] : [])].flatMap((q) => permsMatching(state, q, player, card)))]
      .filter((p) => p.controller === player && !(p.id === card && itself(take.do)) && !((take.do === 'tap' || take.do === 'harmonize') && p.tapped) && !((take.do === 'sacrifice' || take.do === 'emerge') && !canSacrifice(state, p))).map((p) => p.id);
    const ids = take.from === 'hand' ? ps.hand.filter(inZone) : take.from === 'graveyard' ? ps.graveyard.filter(inZone)
      : take.from === 'battlefield' ? mine() : [...mine(), ...ps.hand.filter(inZone)];
    const open = take.power !== undefined || take.mv !== undefined || take.off !== undefined;
    const count = take.x ? x : take.off !== undefined ? 0 : open ? 1 : take.count;
    return { take, ids, count, max: open ? ids.length : count, ...(take.power !== undefined ? { power: take.power } : {}), ...(take.mv !== undefined ? { mv: take.mv } : {}) };
  });
}

function enough(state: GameState, need: Need, ids: readonly string[]): boolean {
  if (ids.length < need.count) return false;
  const total = (f: (id: string) => number): number => ids.reduce((n, id) => n + Math.max(0, f(id)), 0);
  if (need.power !== undefined && total((id) => powerOf(state, id)) < need.power) return false;
  return need.mv === undefined || total((id) => defOf(state, id).manaValue) >= need.mv;
}

const powerOf = (state: GameState, id: string): number => {
  const perm = findPermanent(state, id)?.perm;
  return perm ? effectivePower(state, perm) : defOf(state, id).power ?? 0;
};

/** How much generic mana the chosen objects take off the cost. */
function discount(state: GameState, need: Need, ids: readonly string[]): number {
  if (need.take.do === 'delve') return ids.length;
  if (need.take.off) return ids.length * need.take.off;
  if (need.take.do === 'emerge') return ids.reduce((n, id) => n + defOf(state, id).manaValue, 0);
  return need.take.do === 'harmonize' ? ids.reduce((n, id) => n + powerOf(state, id), 0) : 0;
}

/** What is left of a mana cost once these objects have paid towards it. */
function lessened(state: GameState, cost: string, need: Need, ids: readonly string[]): string {
  if (need.take.do !== 'offering') return reduceGeneric(cost, discount(state, need, ids));
  for (const id of ids) cost = offeringLeft(cost, defOf(state, id).manaCost ?? '');
  return cost;
}

type ManaHelp = 'convoke' | 'improvise' | undefined;

interface Plan { ok: boolean; next?: Need; cost: string; exclude: string[] }

/**
 * Work out whether the mana and every need can be paid given the choices made so far (`picks`, one list
 * per need from the first on), and what may still be chosen for the next one.
 */
function plan(state: GameState, player: PlayerId, cost: string, needs: readonly Need[], picks: readonly string[][], help: ManaHelp): Plan {
  const used = new Set(picks.flat());
  const exclude: string[] = [];
  const sources = needs.some((n) => n.take.from !== 'graveyard' && n.take.from !== 'hand') ? new Set(manaSources(state, player).map((s) => s.perm.id)) : new Set<string>();
  /** It cannot also give mana: it gets tapped, or it is used up by making mana. */
  const clash = (need: Need, id: string): boolean => (need.take.do === 'tap' || need.take.do === 'harmonize')
    ? sources.has(id) || help === 'convoke' || (help === 'improvise' && defOf(state, id).cardTypes.includes('artifact'))
    : sources.has(id) && !!defOf(state, id).mana?.sacrifice;
  picks.forEach((ids, i) => {
    for (const id of ids) if (clash(needs[i]!, id)) exclude.push(id);
    cost = lessened(state, cost, needs[i]!, ids);
  });
  let next: Need | undefined;
  for (let i = picks.length; i < needs.length; i++) {
    const need = { ...needs[i]!, ids: needs[i]!.ids.filter((id) => !used.has(id)) };
    let greedy: string[];
    if (need.take.do === 'delve') {
      const most = mayHelp(player) ? Math.min(parseManaCost(cost).generic, need.ids.length) : 0;
      let k = 0;
      while (k < most && !canPayMana(state, player, reduceGeneric(cost, k), exclude, help)) k++;
      need.count = k;
      need.max = most;
      greedy = need.ids.slice(0, k);
    } else if (need.take.off !== undefined) {
      // As many as wanted, but at least enough to make the rest payable.
      const order = mayHelp(player) ? [...need.ids].sort((a, b) => Number(clash(need, a)) - Number(clash(need, b))) : [];
      const cost0 = cost;
      const off = (n: number): boolean => canPayMana(state, player, reduceGeneric(cost0, n * need.take.off!), [...exclude, ...order.slice(0, n).filter((id) => clash(need, id))], help);
      let k = 0;
      while (k < order.length && !off(k)) k++;
      need.count = k;
      need.max = order.length;
      greedy = order.slice(0, k);
    } else if (need.take.do === 'emerge' || need.take.do === 'offering' || need.take.do === 'harmonize') {
      const full = cost;
      need.ids = need.ids.filter((id) => canPayMana(state, player, lessened(state, full, need, [id]), clash(need, id) ? [...exclude, id] : exclude, help));
      greedy = need.ids.slice(0, 1);
    } else {
      const free = need.ids.filter((id) => !clash(need, id));
      const busy = need.ids.filter((id) => clash(need, id));
      // Keep only as many mana makers as still leaves the mana payable.
      let n = busy.length;
      while (n > 0 && !canPayMana(state, player, cost, [...exclude, ...busy.slice(0, n)], help)) n--;
      need.ids = need.ids.filter((id) => free.includes(id) || busy.indexOf(id) < n);
      const later = new Set(needs.slice(i + 1).flatMap((x) => x.ids));
      const order = [...free, ...busy.slice(0, n)].sort((a, b) => Number(later.has(a)) - Number(later.has(b)));
      greedy = [];
      for (const id of order) if (!enough(state, need, greedy)) greedy.push(id);
      need.max = Math.min(need.max, need.ids.length);
    }
    if (!enough(state, need, greedy)) return { ok: false, cost, exclude };
    if (!next) {
      if (need.count === 1 && need.max === 1 && i + 1 < needs.length) {
        need.ids = need.ids.filter((id) => plan(state, player, cost, needs.slice(i), [[id]], help).ok);
        if (!need.ids.length) return { ok: false, cost, exclude };
        if (!need.ids.includes(greedy[0]!)) greedy = [need.ids[0]!];
      }
      next = need;
    }
    for (const id of greedy) { used.add(id); if (clash(need, id)) exclude.push(id); }
    cost = lessened(state, cost, need, greedy);
  }
  return { ok: canPayMana(state, player, cost, exclude, help), ...(next ? { next } : {}), cost, exclude };
}

function costPayable(state: GameState, player: PlayerId, costs: readonly (AbilityCost | undefined)[], x = 0): boolean {
  const ps = state.players[player];
  const life = costs.reduce((n, c) => n + (c?.life ?? 0) + (c?.lifeX ? x : 0), 0);
  const energy = costs.reduce((n, c) => n + (c?.energy ?? 0), 0);
  return (life === 0 || ps.life >= life) && (ps.energy ?? 0) >= energy;
}

/** The next choice of payment, or the complete payment. Forced payments are filled in. */
function nextPayment(state: GameState, player: PlayerId, cost: string, needs: readonly Need[], pay: string[] | undefined, split: number[] | undefined, help: ManaHelp): { picks: string[][] } | { ask: Need } | { error: string } {
  const picks: string[][] = [];
  let at = 0;
  let part = 0;
  for (let i = 0; i < needs.length; i++) {
    const p = plan(state, player, cost, needs, picks, help);
    if (!p.ok || !p.next) return { error: 'This cost cannot be paid' };
    const need = p.next;
    if (need.take.random) {
      // Nothing to choose: picked by the same random numbers however often this is worked out.
      const pool = shuffle(need.ids, { rng: state.rng + i });
      picks.push(pool.slice(0, need.count));
      continue;
    }
    if (need.max === 0) { picks.push([]); continue; }
    if (need.ids.length === need.count && need.max === need.count) { picks.push(need.ids); continue; }
    let given: string[] | undefined;
    if (split) {
      if (part < split.length) { given = (pay ?? []).slice(at, at + split[part]!); at += split[part]!; part++; }
    } else if (pay && at === 0) { given = pay; at = pay.length; }
    if (!given) return { ask: need };
    if (new Set(given).size !== given.length || given.length > need.max || given.some((id) => !need.ids.includes(id)) || !enough(state, need, given)) return { error: 'Invalid payment for this cost' };
    picks.push(given);
  }
  if (!plan(state, player, cost, needs, picks, help).ok) return { error: 'Not enough mana' };
  return { picks };
}

const zoneOf = (need: Need): Zone => (need.take.from === 'behold' ? 'hand' : need.take.from);

function askPayment(state: GameState, player: PlayerId, need: Need, events: GameEvent[], resume: { effect: Extract<ChoiceEffect, { kind: 'payCost' | 'castNow' }>; ctx: EffectCtx; remaining: Effect[]; after: AfterEffect }): void {
  const none = need.count === 0;
  requestChoice(state, events, {
    player, kind: 'cards', purpose: 'payCost', zone: zoneOf(need), prompt: `${need.take.text}${none ? '.' : ' to pay the cost (choose none to cancel).'}`,
    candidates: need.ids.map((id) => ({ instanceId: id, cardId: state.cardOf[id] ?? '' })), min: 0, max: need.max, resume,
  });
}

/** Do what paying says to the chosen objects. */
function usePicks(state: GameState, player: PlayerId, needs: readonly Need[], picks: readonly string[][], events: GameEvent[]): void {
  const ps = state.players[player];
  needs.forEach((need, i) => {
    const ids = picks[i]!;
    const shown = ids.filter((id) => ps.hand.includes(id));
    if (need.take.do === 'reveal' && shown.length) events.push({ type: 'revealed', player, from: 'hand', cards: shown.map((id) => state.cardOf[id] ?? id) });
    for (const id of ids) {
      const perm = findPermanent(state, id)?.perm;
      switch (need.take.do) {
        case 'sacrifice': case 'emerge': case 'offering': if (perm) sacrificePermanent(state, perm, events); break;
        case 'tap': case 'harmonize': if (perm) tapPerm(state, perm, events); break;
        case 'bounce': if (perm) movePermToZone(state, id, 'hand', events, { reason: 'returnToHand' }); break;
        case 'blight': if (perm) putCounters(state, perm, '+1', -(need.take.n ?? 1), events, true); break;
        case 'discard': discardCard(state, player, id, events); break;
        case 'exile': case 'delve': {
          if (perm) { movePermToZone(state, id, 'exile', events, { reason: 'exile' }); break; }
          const from = need.take.from === 'hand' ? 'hand' : 'graveyard';
          ps[from].splice(ps[from].indexOf(id), 1);
          ps.exile.push(id);
          events.push({ type: 'cardsMoved', player, cards: [state.cardOf[id] ?? id], from, to: 'exile', count: 1 });
          break;
        }
        case 'reveal': break;
      }
    }
  });
}

/** The cost with preferred pips worked into it: they take the place of matching, hybrid or generic mana. */
function preferPips(cost: string, want: string): string | null {
  const parsed = parseManaCost(cost);
  const pips = [...parsed.pips] as string[];
  let { generic } = parsed;
  const out: string[] = [];
  for (const w of parseManaCost(want).pips as string[]) {
    let i = pips.indexOf(w);
    if (i < 0) i = pips.findIndex((p) => p.length === 3 && p.includes(w));
    if (i >= 0) pips.splice(i, 1);
    else if (generic > 0) generic--;
    else return null;
    out.push(w);
  }
  return `${generic > 0 ? `{${generic}}` : ''}${[...out, ...pips].map((p) => `{${p}}`).join('')}`;
}

/** Pay mana the way the card likes best; returns the mana spent. */
function paySpell(state: GameState, player: PlayerId, cost: string, spend: 'colors' | string[] | undefined, events: GameEvent[], exclude: readonly string[], help: ManaHelp): string | null {
  const wants: string[] = [];
  const asked = !onlyPool(player);
  if (spend === 'colors') {
    const sets = Array.from({ length: 32 }, (_, i) => ALL_COLORS.filter((_c, b) => i & (1 << b))).sort((a, b) => b.length - a.length);
    wants.push(...sets.map((s) => s.map((c) => `{${c}}`).join('')));
  } else if (spend) wants.push(...spend);
  wants.push('');
  // The next way is tried before the player hears that there is too little mana.
  startPaying();
  for (const w of wants) {
    const c = w ? preferPips(cost, w) : cost;
    if (c === null) continue;
    if (!payManaCost(state, player, c, events, exclude, help)) continue;
    const last = events.at(-1);
    if (last?.type === 'manaPaid') last.cost = cost;
    return spentLast();
  }
  donePaying();
  return asked && payManaCost(state, player, cost, events, exclude, help) ? spentLast() : null;
}

// ---------------------------------------------------------------------------
// Ways to cast
// ---------------------------------------------------------------------------

function sorceryTime(state: GameState, player: PlayerId): boolean {
  return state.activePlayer === player && (state.step === 'main1' || state.step === 'main2') && state.stack.length === 0;
}

/** Your declare blockers step, once the defending player has blocked or chosen not to. */
export function blocksDone(state: GameState, player: PlayerId): boolean {
  return state.activePlayer === player && state.step === 'declareBlockers' && !!state.combat && (!!state.combat.blocksDeclared || state.priority === player);
}

function rightTime(state: GameState, player: PlayerId, def: CardDef, way: CastWay | undefined): boolean {
  if (way?.timing === 'instant') return !sorceryTime(state, player);
  if (way?.timing === 'blocks') return blocksDone(state, player);
  return sorceryTime(state, player) || (way?.timing !== 'sorcery' && (isInstantSpeed(def) || castWithFlash(state, player, def)));
}

/** What a card is cast for when an effect allows it. */
export interface Forced { cost?: string; pay?: AbilityCost }

function modeCost(def: CardDef, modes: readonly number[] | undefined): string {
  const m = def.cast?.modes;
  if (!m || !modes) return '';
  return addCosts(...modes.map((i) => m.costs?.[i]), ...(m.each ? modes.slice(1).map(() => m.each!) : []));
}

/** Everything that has to be paid for a variant: mana (before reductions) and other costs. */
function bill(def: CardDef, v: Omit<CastVariant, 'cost'>, forced?: Forced): { mana: string; costs: (AbilityCost | undefined)[]; way?: CastWay } {
  const way = wayOf(def, v.way);
  if (way?.faceDown) return { mana: way.cost!, costs: [], way };
  const extras = (v.extra ?? []).map((n) => def.cast!.extras!.find((e) => e.name === n)!);
  const printed = v.flashback ? def.cast?.flashback : def.manaCost;
  const alt = v.kicked && !def.cast?.kicker ? def.cast?.alt?.cost : undefined;
  return {
    mana: addCosts(forced ? forced.cost ?? '' : alt ?? way?.cost ?? printed, way?.plus, v.kicked ? def.cast?.kicker : '', ...extras.map((e) => e.cost), modeCost(def, v.modes)),
    costs: [def.cast?.additional, forced?.pay, way?.pay, ...extras.map((e) => e.pay)], ...(way ? { way } : {}),
  };
}

export const paidNames = (def: CardDef, v: Pick<CastVariant, 'way' | 'extra' | 'kicked'>): string[] => [
  ...(v.way ? [v.way] : []), ...(v.extra ?? []), ...(v.kicked && def.cast?.kicker ? ['Kicker'] : []),
];

function settledCost(state: GameState, player: PlayerId, id: string, def: CardDef, v: Omit<CastVariant, 'cost'>, mana: string, forced?: Forced): string {
  const way = wayOf(def, v.way);
  const source = usualSource(state, player, id, v, forced);
  // Free casting does not combine with another way to pay.
  if (source?.free && !v.way && !(v.kicked && !def.cast?.kicker) && !hasX(def.manaCost)) mana = bill(def, v, { cost: '' }).mana;
  if (source?.cost !== undefined && !v.way) mana = bill(def, v, { cost: source.cost }).mana;
  let cost = adjustCost(state, player, id, costWithX(mana, v.x ?? 0), way ? changed(def, way) : def, paidNames(def, v));
  // Mana of any type may be spent on it; or it is free, though not on top of another way to pay.
  if (source?.anyMana) cost = cost.replace(/\{(?!X|\d)[^}]+\}/g, '{1}');
  if (v.aimed && !way?.faceDown) cost = reduceGeneric(cost, (def.cast?.less ?? []).filter((l) => l.aim).reduce((n, l) => n + l.n, 0));
  if (v.price !== undefined) cost = priced(cost, v.price);
  return cost;
}

function needsFor(state: GameState, player: PlayerId, id: string, def: CardDef, b: ReturnType<typeof bill>, x: number | undefined): Need[] {
  const needs = needsOf(state, player, id, b.costs, x);
  if (def.cast?.help === 'delve' && !b.way?.faceDown) needs.push(...needsOf(state, player, id, [{ take: [{ from: 'graveyard', do: 'delve', q: EVERY, count: 0, text: 'Delve: exile cards from your graveyard, each paying for {1}' }] }]));
  return needs;
}
const helpOf = (def: CardDef, way: CastWay | undefined): ManaHelp => (way?.faceDown || def.cast?.help === 'delve' ? undefined : def.cast?.help as ManaHelp);

function extraSets(def: CardDef): string[][] {
  let sets: string[][] = [[]];
  for (const e of def.cast?.extras ?? []) sets = sets.flatMap((s) => Array.from({ length: e.many ? 9 : 2 }, (_, n) => [...s, ...Array<string>(n).fill(e.name)]));
  return sets;
}

/** The terms an effect lets this card be cast on, when it is not one of its own ways that makes it possible. */
function usualSource(state: GameState, player: PlayerId, id: string, v: Pick<CastVariant, 'way' | 'flashback'>, forced?: Forced): PlaySource | null {
  if (forced || v.flashback) return null;
  const way = wayOf(defOf(state, id), v.way);
  return way?.from || way?.aside ? null : playSource(state, player, id);
}

/** Every affordable way to cast the card from where it is (targets not considered). */
export function wayVariants(state: GameState, player: PlayerId, id: string, forced?: Forced): CastVariant[] {
  return spendingOn(spellSpending(state, player, id), () => wayVariantsNow(state, player, id, forced));
}
const howPaid = (def: CardDef, v: Pick<CastVariant, 'way' | 'kicked' | 'flashback' | 'extra'>): Parameters<typeof spendingHow>[0] => ({
  kicked: (!!v.kicked && !!def.cast?.kicker) || !!v.extra?.some((n) => /kicker/i.test(n)), flashback: !!v.flashback, faceDown: v.way === FACE_DOWN_WAY, ...(v.way ? { way: v.way } : v.kicked && !def.cast?.kicker && def.cast?.alt ? { way: def.cast.alt.name } : {}),
});
function wayVariantsNow(state: GameState, player: PlayerId, id: string, forced?: Forced): CastVariant[] {
  const def = defOf(state, id);
  const ps = state.players[player];
  const c = def.cast ?? {};
  const ctx = { controller: player, sourceId: id };
  const usual = inHandOrPlayable(state, player, id);
  const aside = ps.aside?.[id];
  const ready = !!aside && aside.turn < state.turn && ps.exile.includes(id);
  const bases: Omit<CastVariant, 'cost'>[] = [];
  if (!checkCond(state, c.only, ctx)) return [];
  if (forced) bases.push(...(c.mustWay ? c.ways!.map((w) => ({ way: w.name })) : [{}]));
  else {
    if ((usual || (ready && aside.how === 'warped')) && !c.mustWay && def.manaCost !== null && rightTime(state, player, def, undefined)) {
      bases.push({});
      if (c.alt && checkCond(state, c.alt.if, ctx)) bases.push({ kicked: true });
    }
    if (c.flashback !== undefined && ps.graveyard.includes(id) && rightTime(state, player, def, undefined)) bases.push({ flashback: true });
    if (c.morph && usual) bases.push({ way: FACE_DOWN_WAY });
    for (const w of c.ways ?? []) {
      const here = w.aside ? ready && aside.how === w.aside : w.from === 'hand' ? ps.hand.includes(id) : w.from ? ps[w.from].includes(id) && !aside : usual || (ready && aside.how === 'warped');
      if (here && checkCond(state, w.if, ctx)) bases.push({ way: w.name });
    }
  }
  const out: CastVariant[] = [];
  for (const base of bases) {
    const way = wayOf(def, base.way);
    if (!forced && !rightTime(state, player, def, way)) continue;
    const sets = way?.faceDown ? [[]] : extraSets(def);
    const dead = new Set<string>();
    for (const extra of sets) {
      // One more payment of a cost that already could not be paid is hopeless.
      if (extra.length > 1 && dead.has(extra.slice(0, -1).join())) { dead.add(extra.join()); continue; }
      let any = false;
      for (const kicked of c.kicker && !way?.faceDown ? [false, true] : [!!base.kicked]) for (const modes of way?.faceDown ? [undefined] : modeSets(def, kicked, extra)) {
        const v: Omit<CastVariant, 'cost'> = { ...base, ...(extra.length ? { extra } : {}), ...(kicked ? { kicked } : {}), ...(modes ? { modes } : {}) };
        const b = bill(def, v, forced);
        spendingHow(howPaid(def, v));
        const byTarget = way?.faceDown ? [undefined] : prices(state, player, def, () => { const p = spellParts(def, modes, v); return targetCombos(state, player, p.kinds, undefined, p.optional, def.colors, def); });
        const chooseX = hasX(b.mana) || b.costs.some((k) => k?.lifeX || k?.take?.some((t) => t.x));
        const free = !chooseX && hasX(def.manaCost) && !way?.faceDown;
        const xs: (number | undefined)[] = chooseX ? Array.from({ length: 20 }, (_, i) => i + 1) : [free ? 0 : undefined];
        const aims = !way?.faceDown && c.less?.some((l) => l.aim) ? [false, true] : [false];
        for (const x of xs) {
          let ok = false;
          for (const price of byTarget) for (const aimed of aims) {
            const w = { ...v, ...(x !== undefined ? { x } : {}), ...(aimed ? { aimed } : {}), ...(price !== undefined ? { price } : {}) };
            const cost = settledCost(state, player, id, def, w, b.mana, forced);
            if (!costPayable(state, player, b.costs, x) || !forSpell(way?.faceDown ? FACE_DOWN_SPELL : def, () => plan(state, player, cost, needsFor(state, player, id, def, b, x), [], helpOf(def, way))).ok) continue;
            ok = true;
            out.push({ ...w, cost });
          }
          if (!ok) break;
          any = true;
        }
      }
      if (!any) dead.add(extra.join());
      if (out.length > 300) return out;
    }
  }
  return out;
}

/** Targets and effects when cast this way; null when the printed ones apply. */
export function wayParts(def: CardDef, v: Pick<CastVariant, 'way' | 'extra' | 'modes'>): { kinds: TargetKind[]; optional: boolean[]; effects: Effect[] } | null {
  const way = wayOf(def, v.way);
  if (way?.faceDown) return { kinds: [], optional: [], effects: [] };
  const other = way?.spell ?? (v.extra ?? []).map((n) => def.cast?.extras?.find((e) => e.name === n)?.spell).find(Boolean);
  const added = splicedOn(def, v.extra);
  const specs = other ? other.targets ?? [] : way?.as?.targets ?? (added.length ? def.targets ?? [] : undefined);
  if (!specs) return null;
  const kinds = specs.map((t) => t.kind);
  const optional = specs.map((t) => t.for === 'etb');
  const effects = [...(other?.effects ?? (added.length ? def.spellEffects ?? [] : []))];
  for (const i of v.modes ?? []) {
    const mode = def.cast?.modes?.list[i];
    if (!mode) continue;
    effects.push(...rebaseTargets(mode.effects, kinds.length));
    for (const k of mode.targets ?? []) { kinds.push(k); optional.push(false); }
  }
  for (const s of added) {
    effects.push(...rebaseTargets(s.effects, kinds.length));
    for (const t of s.targets ?? []) { kinds.push(t.kind); optional.push(t.for === 'etb'); }
  }
  return { kinds, optional, effects };
}

/** Of these target choices, the ones that go with the price: a reduction for what it targets applies or not. */
export function aimedTargets(state: GameState, player: PlayerId, def: CardDef, v: Pick<CastVariant, 'aimed' | 'way' | 'price'>, combos: string[][]): string[][] {
  if (v.price !== undefined) combos = pricedTargets(state, player, def, v.price, combos);
  const aims = (def.cast?.less ?? []).filter((l) => l.aim);
  if (!aims.length || wayOf(def, v.way)?.faceDown) return combos;
  const good = new Set(aims.flatMap((l) => targetCandidates(state, player, l.aim!, undefined, def.colors)));
  return combos.filter((t) => t.some((id) => good.has(id)) === !!v.aimed);
}

const sameList = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

export function isVariant(v: CastVariant, a: Extract<Action, { type: 'castSpell' }>): boolean {
  return v.x === a.x && !!v.kicked === !!a.kicked && !!v.flashback === !!a.flashback && sameList(v.modes, a.modes) && v.way === a.way && sameList(v.extra, a.extra);
}

// ---------------------------------------------------------------------------
// Casting
// ---------------------------------------------------------------------------

/** Cast a card for a chosen variant with everything settled. */
function castCard(state: GameState, player: PlayerId, id: string, v: CastVariant, targets: string[], picks: string[][], events: GameEvent[], forced?: Forced, haste?: boolean): StackItem {
  return spendingOn({ ...spellSpending(state, player, id), ...howPaid(defOf(state, id), v) }, () => castCardNow(state, player, id, v, targets, picks, events, forced, haste));
}
function castCardNow(state: GameState, player: PlayerId, id: string, v: CastVariant, targets: string[], picks: string[][], events: GameEvent[], forced?: Forced, haste?: boolean): StackItem {
  const def = defOf(state, id);
  const b = bill(def, v, forced);
  const needs = needsFor(state, player, id, def, b, v.x);
  const paidFor = b.way?.faceDown ? FACE_DOWN_SPELL : def;
  const p = forSpell(paidFor, () => plan(state, player, v.cost, needs, picks, helpOf(def, b.way)));
  const spent = p.ok ? forSpell(paidFor, () => paySpell(state, player, p.cost, def.cast?.spend, events, p.exclude, helpOf(def, b.way))) : null;
  if (spent === null) throw new Error('Not enough mana');
  const ps = state.players[player];
  const source = usualSource(state, player, id, v, forced);
  const from = source?.zone ?? (['hand', 'graveyard', 'exile'] as const).find((z) => ps[z].includes(id));
  if (!from) throw new Error('That card is not in your hand');
  const zone = state.players[source?.owner ?? player][from];
  zone.splice(zone.indexOf(id), 1);
  if (source?.via) ((state.turnFacts ??= {}).playedFrom ??= []).push(source.via);
  if (from === 'exile') ps.playable = ps.playable?.filter((x) => x.id !== id);
  ((state.turnFacts ??= {}).spells ??= {})[player] = [...(state.turnFacts.spells?.[player] ?? []), def.id];
  if (ps.aside?.[id]) delete ps.aside[id];
  for (const c of b.costs) {
    if (c?.life || c?.lifeX) loseLife(state, player, (c.life ?? 0) + (c.lifeX ? v.x ?? 0 : 0), events);
    if (c?.energy) ps.energy = (ps.energy ?? 0) - c.energy;
  }
  let card = id;
  let trueCard: string | undefined;
  if (b.way?.faceDown || b.way?.as) {
    trueCard = state.cardOf[id]!;
    if (b.way.faceDown) card = freshId(state, id);
    const as = changed(def, b.way);
    state.cardDefs[as.id] ??= as;
    state.cardOf[card] = as.id;
  }
  const added = splicedOn(def, v.extra);
  if (added.length) {
    trueCard ??= state.cardOf[id]!;
    const as = splicedDef(def, wayParts(def, v)!, added);
    state.cardDefs[as.id] ??= as;
    state.cardOf[card] = as.id;
    v = { ...v, modes: undefined };
    events.push({ type: 'revealed', player, cards: added.map((s) => s.card) });
  }
  const used = [...paidNames(def, v), ...(forced?.cost !== undefined ? ['Madness'] : [])];
  const item: StackItem = {
    id: `s${state.nextStackId++}`, kind: 'spell', controller: player, card, targets: [...targets], from, spent, ...(def.isToken ? { copy: true } : {}), ...(from === 'hand' ? { fromHand: true } : {}), ...(source && source.owner !== player ? { owner: source.owner } : {}),
    ...(v.x !== undefined ? { x: v.x } : {}), ...(v.modes ? { modes: v.modes } : {}),
    ...(v.kicked || used.some((n) => n.startsWith('Kicker') || n === 'Multikicker') ? { kicked: true } : {}),
    ...(v.flashback || b.way?.exile || source?.exileAfter ? { flashback: true } : {}), ...(used.length ? { used } : {}), ...(picks.flat().length ? { paid: picks.flat() } : {}), ...(trueCard ? { trueCard } : {}), ...(haste ? { haste } : {}),
  };
  settlePaid(state, item, events);
  useNext(state, player, card, def);
  state.stack.push(item);
  if (b.way?.timing === 'blocks' && state.combat) state.combat.blocksDeclared = true;
  usePicks(state, player, needs, picks, events);
  events.push({ type: 'spellCast', player, card: state.cardOf[card]!, stackId: item.id, targets: [...targets] });
  collectTriggers(state, events);
  triggerWard(state, item);
  return item;
}

/** Handle a castSpell action for a card with special ways of casting. False when a payment choice is pending. */
export function castByWay(state: GameState, player: PlayerId, action: Extract<Action, { type: 'castSpell' }>, targetsOf: (v: CastVariant) => string[][], events: GameEvent[]): boolean {
  const def = defOf(state, action.card);
  const same = castVariants(state, player, action.card).filter((v) => isVariant(v, action));
  if (!same.length) throw new Error('This spell cannot be cast that way');
  const targets = action.targets ?? [];
  const variant = same.find((v) => targetsOf(v).some((c) => sameList(c, targets)));
  if (!variant) throw new Error('Invalid or missing targets for this spell');
  const b = bill(def, variant);
  const pay = spendingOn({ ...spellSpending(state, player, action.card), ...howPaid(def, variant) }, () => forSpell(b.way?.faceDown ? FACE_DOWN_SPELL : def, () => nextPayment(state, player, variant.cost, needsFor(state, player, action.card, def, b, variant.x), action.pay, action.split, helpOf(def, b.way))));
  if ('error' in pay) throw new Error(pay.error);
  if ('ask' in pay) { askForAction(state, player, pay.ask, action, events); return false; }
  castCard(state, player, action.card, variant, targets, pay.picks, events);
  return true;
}

function askForAction(state: GameState, player: PlayerId, need: Need, action: Action, events: GameEvent[]): void {
  askPayment(state, player, need, events, {
    effect: {
      kind: 'payCost', player, count: need.count, action, more: true, ...(need.count === 0 ? { any: true } : {}),
      ...(need.power !== undefined ? { power: need.power } : {}), ...(need.mv !== undefined ? { mv: need.mv } : {}),
    }, ctx: { controller: player, targets: [] }, remaining: [], after: 'none',
  });
}

/** The action again, with one more payment filled in; null when the player cancelled. */
export function withPayment(effect: Extract<ChoiceEffect, { kind: 'payCost' }>, selected: string[]): Action | null {
  if (!selected.length && !effect.any) return null;
  const a = effect.action as Extract<Action, { type: 'castSpell' | 'activateAbility' | 'special' }>;
  return { ...a, pay: [...(a.pay ?? []), ...selected], split: [...(a.split ?? []), selected.length] };
}

// ---------------------------------------------------------------------------
// Costs of abilities
// ---------------------------------------------------------------------------

export function abilityCostPayable(state: GameState, player: PlayerId, cost: AbilityCost, card: string, mana = cost.mana ?? '', x?: number): boolean {
  return costPayable(state, player, [cost], x) && plan(state, player, mana, needsOf(state, player, card, [cost], x), [], undefined).ok;
}

/** Settle what an ability's cost takes. Null when the player has been asked. Pays everything but mana, tapping and the source. */
export function payAbilityTakes(state: GameState, player: PlayerId, action: Extract<Action, { type: 'activateAbility' }>, cost: AbilityCost, mana: string, events: GameEvent[]): { exclude: string[]; finish: () => void } | null {
  const needs = needsOf(state, player, action.permanent, [cost], action.x);
  const pay = nextPayment(state, player, mana, needs, action.pay, action.split, undefined);
  if ('error' in pay) throw new Error(pay.error);
  if ('ask' in pay) { askForAction(state, player, pay.ask, action, events); return null; }
  return {
    exclude: plan(state, player, mana, needs, pay.picks, undefined).exclude,
    finish: () => {
      if (cost.lifeX) loseLife(state, player, action.x ?? 0, events);
      if (cost.take?.some((t) => parseQuery(t.q).unb) && state.combat) state.combat.blocksDeclared = true;
      usePicks(state, player, needs, pay.picks, events);
    },
  };
}

// ---------------------------------------------------------------------------
// Special actions: suspend, foretell, plot, turning face up
// ---------------------------------------------------------------------------

type Special = Extract<Action, { type: 'special' }>;

/** Turn-up costs of a face-down permanent. */
function turnUpCosts(state: GameState, perm: Permanent): { alt?: boolean; cost: string; pay?: AbilityCost }[] {
  const real = perm.trueCard ? state.cardDefs[perm.trueCard] : undefined;
  if (!real || !perm.faceDown) return [];
  const m = real.cast?.morph;
  return [
    ...(m ? [{ cost: m.cost && !m.ward ? specialPrice(state, perm.controller, 'morph', m.cost) : m.cost ?? '', ...(m.pay ? { pay: m.pay } : {}) }] : []),
    ...(perm.faceDown === 'manifest' && real.cardTypes.includes('creature') && real.manaCost ? [{ alt: true, cost: costWithX(real.manaCost, 0) }] : []),
  ];
}

function specialCosts(state: GameState, player: PlayerId, card: string, how: Special['how']): { x?: number; alt?: boolean; cost: string; pay?: AbilityCost }[] {
  if (how === 'faceUp') {
    const perm = findPermanent(state, card)?.perm;
    return perm?.controller === player ? turnUpCosts(state, perm) : [];
  }
  if (!state.players[player].hand.includes(card)) return [];
  const def = defOf(state, card);
  const c = def.cast;
  if (how === 'foretell') return c?.foretell && (state.activePlayer === player || anyTurnSpecial(state, player, 'foretell')) ? [{ cost: specialPrice(state, player, 'foretell', '{2}') }] : [];
  if (how === 'plot') return c?.plot !== undefined && sorceryTime(state, player) ? [{ cost: specialPrice(state, player, 'plot', c.plot) }] : [];
  if (!c?.suspend || !(sorceryTime(state, player) || isInstantSpeed(def))) return [];
  if (!hasX(c.suspend.cost)) return [{ cost: c.suspend.cost }];
  return Array.from({ length: 20 }, (_, i) => ({ x: i + 1, cost: costWithX(c.suspend!.cost, i + 1) }));
}

/** `costs` is filled with the mana each of them costs. */
export function specialActions(state: GameState, player: PlayerId, costs?: Map<string, string>): Special[] {
  if (state.phase !== 'play' || state.priority !== player || state.pending) return [];
  const ps = state.players[player];
  const out: Special[] = [];
  const add = (card: string, how: Special['how']): void => {
    for (const s of specialCosts(state, player, card, how)) {
      if (!abilityCostPayable(state, player, s.pay ?? {}, card, s.cost)) continue;
      const action: Special = { type: 'special', card, how, ...(s.x !== undefined ? { x: s.x } : {}), ...(s.alt ? { alt: true } : {}) };
      costs?.set(JSON.stringify(action), s.cost);
      out.push(action);
    }
  };
  for (const id of ps.hand) {
    const c = defOf(state, id).cast;
    if (c?.suspend) add(id, 'suspend');
    if (c?.foretell) add(id, 'foretell');
    if (c?.plot !== undefined) add(id, 'plot');
  }
  for (const perm of ps.battlefield) if (perm.faceDown) add(perm.id, 'faceUp');
  return out;
}

/** Take a special action; false when a payment choice is pending. The player keeps priority. */
export function doSpecial(state: GameState, player: PlayerId, action: Special, events: GameEvent[]): boolean {
  if (typeof action.card !== 'string' || !specialActions(state, player).some((a) => a.card === action.card && a.how === action.how && a.x === action.x && !!a.alt === !!action.alt)) throw new Error('You cannot do that right now');
  const s = specialCosts(state, player, action.card, action.how).find((c) => c.x === action.x && !!c.alt === !!action.alt)!;
  const needs = needsOf(state, player, action.card, [s.pay]);
  const pay = nextPayment(state, player, s.cost, needs, action.pay, action.split, undefined);
  if ('error' in pay) throw new Error(pay.error);
  if ('ask' in pay) { askForAction(state, player, pay.ask, action, events); return false; }
  if (s.cost && !payManaCost(state, player, s.cost, events, plan(state, player, s.cost, needs, pay.picks, undefined).exclude)) throw new Error('Not enough mana');
  if (s.pay?.life) loseLife(state, player, s.pay.life, events);
  usePicks(state, player, needs, pay.picks, events);
  if (action.how === 'faceUp') {
    const perm = findPermanent(state, action.card)?.perm;
    if (perm) turnFaceUp(state, perm, events, !action.alt);
  } else {
    const ps = state.players[player];
    ps.hand.splice(ps.hand.indexOf(action.card), 1);
    const id = action.how === 'foretell' ? freshId(state, action.card) : action.card;
    ps.exile.push(id);
    const time = defOf(state, id).cast?.suspend?.time;
    setAside(state, player, id, ({ foretell: 'foretold', plot: 'plotted', suspend: 'suspended' } as const)[action.how], events, action.how === 'suspend' ? (time === 'x' ? action.x! : time) : undefined);
  }
  state.consecutivePasses = 0;
  return true;
}

export function setAside(state: GameState, player: PlayerId, id: string, how: AsideKind, events: GameEvent[], time?: number): void {
  (state.players[player].aside ??= {})[id] = { how, turn: state.turn, ...(time !== undefined ? { time } : {}) };
  events.push({ type: 'setAside', player, card: state.cardOf[id]!, how });
}

/** Turn a face-down permanent face up. */
export function turnFaceUp(state: GameState, perm: Permanent, events: GameEvent[], byMorph = false): void {
  if (!perm.faceDown || !perm.trueCard) return;
  state.cardOf[perm.id] = perm.trueCard;
  delete perm.animatedFrom;
  delete perm.trueCard;
  delete perm.faceDown;
  const def = defOf(state, perm.id);
  if (byMorph && def.cast?.morph?.mega) putCounters(state, perm, '+1', 1, events);
  refreshDerived(state);
  events.push({ type: 'turnedFaceUp', player: perm.controller, permanentId: perm.id, card: def.id });
}

// ---------------------------------------------------------------------------
// Hooks for zone changes, discards and combat
// ---------------------------------------------------------------------------

/** A permanent left the battlefield: it is its real card again, and a face-down one is shown to everyone. */
export function restoreCard(state: GameState, thing: { id?: string; card?: string; trueCard?: string; faceDown?: string }, player: PlayerId, events: GameEvent[]): void {
  if (!thing.trueCard) return;
  const id = thing.card ?? thing.id!;
  const wasDown = state.cardOf[id]!.startsWith('facedown');
  state.cardOf[id] = thing.trueCard;
  if (wasDown || thing.faceDown) events.push({ type: 'revealed', player, cards: [thing.trueCard] });
}

/** Discard a card from hand: to the graveyard, or to exile if it has madness. */
export function discardCard(state: GameState, player: PlayerId, id: string, events: GameEvent[]): void {
  const ps = state.players[player];
  const at = ps.hand.indexOf(id);
  if (at < 0) return;
  ps.hand.splice(at, 1);
  const def = defOf(state, id);
  if (def.cast?.ways?.some((w) => w.if?.k === 'discardedNow')) ((state.turnFacts ??= {}).discarded ??= []).push(id);
  const m = def.cast?.madness;
  if (m) {
    ps.exile.push(id);
    queueFrom(state, player, id, `Madness ${m.cost}`, [{ kind: 'castNow', cost: m.cost, ...(m.pay ? { pay: m.pay } : {}), else: 'graveyard' }]);
  } else graveyardOf(state, player, id).push(id);
  events.push({ type: 'cardDiscarded', player, card: def.id });
}

function queueFrom(state: GameState, player: PlayerId, source: string, text: string, effects: Effect[], more: Partial<QueuedTrigger> = {}): void {
  (state.triggerQueue ??= []).push({ controller: player, source, text, targets: [], chosen: [], effects, ...more });
}

/** Remember which kinds of creatures connected this turn (prowl, freerunning). */
export function noteHit(state: GameState, src: Permanent): void {
  const def = defOf(state, src.id);
  const hit = (((state.turnFacts ??= {}).hit ??= {})[src.controller] ??= []);
  for (const s of def.keywords.includes('changeling') ? ['*'] : def.subtypes) if (!hit.includes(s)) hit.push(s);
}

/** Suspended and rebounding cards act at their owner's upkeep. */
export function asideWakes(state: GameState, player: PlayerId): boolean {
  return Object.entries(state.players[player].aside ?? {}).some(([id, a]) => (a.how === 'suspended' || a.how === 'rebound') && state.players[player].exile.includes(id));
}
export function queueAside(state: GameState, player: PlayerId): void {
  const ps = state.players[player];
  for (const [id, a] of Object.entries(ps.aside ?? {})) {
    if (!ps.exile.includes(id)) { delete ps.aside![id]; continue; }
    if (a.how === 'suspended') queueFrom(state, player, id, 'Remove a time counter', [{ kind: 'suspendTick' }]);
    else if (a.how === 'rebound') {
      delete ps.aside![id];
      queueFrom(state, player, id, 'Rebound', [{ kind: 'castNow' }]);
    }
  }
}

/** "When you cast this spell" abilities. */
export function queueOwnCast(state: GameState, item: StackItem, before: number): void {
  const def = defOf(state, item.card);
  for (const t of def.triggers ?? []) {
    if (t.on !== 'cast' || t.who !== 'self') continue;
    const facts = castFacts(item);
    if (!checkCond(state, t.if, { controller: item.controller, sourceId: item.card, targets: [], amount: before, ...facts })) continue;
    queueFrom(state, item.controller, item.card, t.text ?? `${def.name} trigger`, t.effects, {
      targets: t.targets ?? [], amount: before, spell: { ...item, targets: [...item.targets] },
      ...(t.if ? { if: t.if } : {}), ...(t.upTo ? { upTo: true } : {}), ...(t.modes ? { modes: t.modes } : {}),
    });
  }
}

/** How a spell was cast, for the permanent it becomes and for its effects. */
export function castFacts(item: StackItem): { x?: number; kicked?: boolean; used?: string[]; paid?: string[]; spent?: string; spentKinds?: string[]; from?: Zone } {
  return {
    ...(item.x !== undefined ? { x: item.x } : {}), ...(item.kicked ? { kicked: true } : {}), ...(item.used ? { used: item.used } : {}), ...(item.paid ? { paid: item.paid } : {}),
    ...(item.spent ? { spent: item.spent } : {}), ...(item.spentKinds ? { spentKinds: item.spentKinds } : {}), ...(item.from ? { from: item.from } : {}),
  };
}

/** Finish a permanent that a spell just became. */
export function entered(state: GameState, perm: Permanent, item: StackItem): void {
  if (item.trueCard) {
    perm.trueCard = item.trueCard;
    if (state.cardOf[perm.id]!.startsWith('facedown')) perm.faceDown = 'morph';
  }
  if (item.haste && defOf(state, perm.id).cardTypes.includes('creature')) (perm.modifiers ??= []).push({ power: 0, toughness: 0, keywords: ['haste'], expires: 'permanent' });
  for (const w of item.entersWith ?? []) if (w.keywords && defOf(state, perm.id).cardTypes.includes('creature')) (perm.modifiers ??= []).push({ power: 0, toughness: 0, keywords: w.keywords, ...untilWhen(perm, w.until) });
  const def = item.trueCard ? state.cardDefs[item.trueCard]! : defOf(state, perm.id);
  const way = item.used?.map((n) => wayOf(def, n)).find(Boolean);
  if (way?.attacking) joinAttack(state, perm);
  if (way?.brief) perm.brief = true;
  if (way?.name === 'Warp') (state.delayed ??= []).push({ controller: perm.controller, source: perm.id, effects: [{ kind: 'warpExile' }], targets: [] });
}

function joinAttack(state: GameState, perm: Permanent): void {
  if (!defOf(state, perm.id).cardTypes.includes('creature')) return;
  perm.tapped = true;
  if (state.combat && state.activePlayer === perm.controller && !state.combat.damageDone) state.combat.attackers.push(perm.id);
}

/** A bestowed or reconfigured permanent that is attached to nothing is a creature again. Returns true if it was one. */
export function unattachedReturns(state: GameState, perm: Permanent): boolean {
  if (!perm.trueCard || perm.faceDown || !/~(Bestow|Reconfigure)$/.test(state.cardOf[perm.id]!)) return false;
  state.cardOf[perm.id] = perm.trueCard;
  delete perm.trueCard;
  delete perm.attachedTo;
  refreshDerived(state);
  return true;
}

// ---------------------------------------------------------------------------
// Conditions and amounts
// ---------------------------------------------------------------------------

export function wayAmount(state: GameState, a: Extract<Amt, { n: 'used' | 'spent' }>, ctx: Partial<EffectCtx> & { controller: PlayerId }, src: Permanent | undefined): number {
  if (a.n === 'used') return (ctx.used ?? src?.used ?? []).filter((n) => n === a.name).length;
  const of = a.of && state.turnFacts?.paidWith?.[(a.of === 'subject' ? ctx.subject : ctx.targets?.[0]) ?? ''];
  const s = a.of ? (of ? of.s : '') : ctx.spent ?? src?.spent ?? '';
  if (a.from) return ((a.of ? of && of.kinds : ctx.spentKinds ?? src?.spentKinds) ?? []).filter((k) => k === a.from).length;
  if (a.c === 'colored') return [...s].filter((c) => c !== 'C').length;
  if (a.c === 'same') return Math.max(...ALL_COLORS.map((c) => [...s].filter((x) => x === c).length));
  if (a.pairs) return Math.floor([...s].filter((c) => c === a.c).length / 2);
  if (a.c === 'colors') return ALL_COLORS.filter((c) => s.includes(c)).length;
  return a.c ? [...s].filter((c) => c === a.c).length : s.length;
}

export function wayCond(state: GameState, c: Extract<Cond, { k: 'used' | 'spent' | 'castFrom' | 'castCount' | 'hitBy' | 'during' | 'attached' | 'blocksDone' | 'discardedNow' }>, ctx: Partial<EffectCtx> & { controller: PlayerId }, src: Permanent | undefined): boolean {
  switch (c.k) {
    case 'used': return wayAmount(state, { n: 'used', name: c.name }, ctx, src) >= (c.min ?? 1);
    case 'spent': return wayAmount(state, { n: 'spent', c: c.c }, ctx, src) >= c.min;
    case 'castFrom': { const from = c.of ? (findPermanent(state, ctx.subject ?? '')?.perm ?? state.left?.[ctx.subject ?? '']?.perm)?.from : ctx.from ?? src?.from; return c.zone === 'any' ? !!from : from === c.zone; }
    case 'castCount': return (state.turnFacts?.cast?.[ctx.controller] ?? 0) >= c.min;
    case 'hitBy': { const hit = state.turnFacts?.hit?.[ctx.controller] ?? []; return hit.some((s) => s === '*' || c.st.includes(s)); }
    case 'during': {
      if (c.steps && !c.steps.includes(state.step)) return false;
      if (c.blocked === undefined) return true;
      const blocked = state.step === 'combatDamage' || state.step === 'endCombat' || (state.step === 'declareBlockers' && (!!state.combat?.blocksDeclared || state.priority === state.activePlayer || !hasPossibleBlockers(state, opponentOf(state.activePlayer))));
      return c.blocked === blocked;
    }
    case 'attached': return !!src?.attachedTo;
    case 'blocksDone': return blocksDone(state, ctx.controller);
    case 'discardedNow': return !!ctx.sourceId && !!state.turnFacts?.discarded?.includes(ctx.sourceId);
  }
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

type WayEffect = Extract<Effect, { kind: 'manifest' | 'castNow' | 'cascade' | 'restBottom' | 'suspendTick' | 'ninja' | 'warpExile' | 'reconfigure' }>;
export const WAY_EFFECTS = ['manifest', 'castNow', 'cascade', 'restBottom', 'suspendTick', 'ninja', 'warpExile', 'reconfigure'] as const;
export const isWayEffect = (e: Effect): e is WayEffect => (WAY_EFFECTS as readonly string[]).includes(e.kind);

function putFaceDown(state: GameState, player: PlayerId, id: string, cloak: boolean | undefined, events: GameEvent[], attach?: string): Permanent {
  const card = freshId(state, id);
  const real = state.cardOf[card]!;
  const as = cloak ? FACE_DOWN_WARD : FACE_DOWN;
  state.cardDefs[as.id] ??= as;
  state.cardOf[card] = as.id;
  events.push({ type: 'cardsMoved', player, cards: [as.id], from: 'library', to: 'battlefield', count: 1 });
  const perm = putCardOntoBattlefield(state, card, player, { events, reason: 'manifest', down: { card: real } });
  const gear = attach ? findPermanent(state, attach)?.perm : undefined;
  if (gear) attachPermanent(state, gear, perm, events);
  return perm;
}

/** Run one of this file's effects. Returns effects to run next, or null when a choice is pending. */
export function runWayEffect(state: GameState, ctx: EffectCtx, e: WayEffect, remaining: Effect[], after: AfterEffect, events: GameEvent[]): Effect[] | null {
  const me = ctx.controller;
  const ps = state.players[me];
  switch (e.kind) {
    case 'manifest': {
      if (e.dread) {
        const top = ps.library.slice(0, 2);
        if (top.length < 2) { ctx.mem = ps.library.splice(0, top.length).map((id) => putFaceDown(state, me, id, e.cloak, events, e.attach ? ctx.sourceId : undefined).id); return []; }
        requestChoice(state, events, {
          player: me, kind: 'cards', purpose: 'manifestDread', zone: 'library', prompt: 'Choose the card to put onto the battlefield face down; the other goes to your graveyard.',
          candidates: top.map((id) => ({ instanceId: id, cardId: state.cardOf[id]! })), min: 1, max: 1,
          resume: { effect: { kind: 'manifestDread', player: me, ...(e.cloak ? { cloak: true } : {}), ...(e.attach ? { attach: true } : {}) }, ctx, remaining, after },
        });
        return null;
      }
      const n = Math.min(ps.library.length, e.count * (e.per ? evalAmt(state, e.per, ctx) : 1));
      ctx.mem = ps.library.splice(0, n).map((id) => putFaceDown(state, me, id, e.cloak, events, e.attach ? ctx.sourceId : undefined).id);
      return [];
    }
    case 'cascade': {
      const valueOf = (spell: StackItem): number => { const def = defOf(state, spell.card); return def.manaValue + (spell.x ?? 0) * ((def.manaCost ?? '').match(/\{X\}/g)?.length ?? 0); };
      const limit = e.per ? evalAmt(state, e.per, ctx) : e.discover ?? (ctx.spell ? valueOf(ctx.spell) - 1 : -1);
      const gone: string[] = [];
      let hit: string | undefined;
      while (ps.library.length && !hit) {
        const id = ps.library.shift()!;
        gone.push(id);
        const d = defOf(state, id);
        if (!d.cardTypes.includes('land') && d.manaValue <= limit) hit = id;
      }
      ps.exile.push(...gone);
      if (gone.length) events.push({ type: 'cardsMoved', player: me, cards: gone.map((id) => state.cardOf[id]!), from: 'library', to: 'exile', count: gone.length });
      return [...(hit ? [{ kind: 'castNow' as const, id: hit, ...(e.discover !== undefined || e.per ? { else: 'hand' as const } : {}) }] : []), { kind: 'restBottom', ids: gone }];
    }
    case 'restBottom': {
      const rest = shuffle(e.ids.filter((id) => ps.exile.includes(id)), state);
      ps.exile = ps.exile.filter((id) => !rest.includes(id));
      ps.library.push(...rest);
      if (rest.length) events.push({ type: 'cardsMoved', player: me, cards: [], from: 'exile', to: 'library', count: rest.length });
      return [];
    }
    case 'suspendTick': {
      const id = ctx.sourceId!;
      const a = ps.aside?.[id];
      if (!a || a.how !== 'suspended' || !ps.exile.includes(id)) return [];
      a.time = (a.time ?? 1) - 1;
      if (a.time > 0) return [];
      delete ps.aside![id];
      return [{ kind: 'castNow', haste: true }];
    }
    case 'ninja': {
      const id = ctx.sourceId!;
      if (!ps.hand.includes(id)) return [];
      ps.hand.splice(ps.hand.indexOf(id), 1);
      joinAttack(state, putCardOntoBattlefield(state, id, me, { events, tapped: true, reason: 'ninjutsu' }));
      return [];
    }
    case 'warpExile': {
      const perm = findPermanent(state, ctx.sourceId ?? '')?.perm;
      if (!perm?.used?.includes('Warp')) return [];
      const moved = movePermToZone(state, perm.id, 'exile', events, { reason: 'exile' });
      if (moved && !moved.wasToken) setAside(state, moved.owner, perm.id, 'warped', events);
      return [];
    }
    case 'reconfigure': {
      const perm = findPermanent(state, ctx.sourceId ?? '')?.perm;
      if (!perm) return [];
      if (e.off) {
        const host = perm.attachedTo ? findPermanent(state, perm.attachedTo)?.perm : undefined;
        if (host) host.attachments = host.attachments.filter((x) => x !== perm.id);
        unattachedReturns(state, perm);
        return [];
      }
      if (!perm.attachedTo || perm.trueCard) return [];
      const def = defOf(state, perm.id);
      const as: CardDef = { ...def, id: `${def.id}~Reconfigure`, art: def.art ?? def.id, cardTypes: def.cardTypes.filter((t) => t !== 'creature'), power: undefined, toughness: undefined };
      state.cardDefs[as.id] ??= as;
      perm.trueCard = def.id;
      state.cardOf[perm.id] = as.id;
      refreshDerived(state);
      return [];
    }
    case 'castNow': return castNow(state, ctx, e, remaining, after, events);
  }
}

/** The way and optional costs among the names recorded for a spell. */
export function splitPaid(def: CardDef, item: { used?: string[] }): { way?: string; extra?: string[] } {
  const way = item.used?.find((n) => wayOf(def, n));
  const extra = item.used?.filter((n) => def.cast?.extras?.some((x) => x.name === n));
  return { ...(way ? { way } : {}), ...(extra?.length ? { extra } : {}) };
}

function variantLabel(def: CardDef, v: CastVariant): string {
  const parts = [
    ...(v.way ? [v.way] : []), ...new Set((v.extra ?? []).map((n) => { const k = v.extra!.filter((x) => x === n).length; return k > 1 ? `${n} x${k}` : n; })),
    ...(v.kicked ? [def.cast?.kicker ? `Kicker ${def.cast.kicker}` : def.cast?.alt?.name ?? 'Kicked'] : []), ...(v.x ? [`X = ${v.x}`] : []), ...(v.modes ?? []).map((i) => def.cast!.modes!.list[i]!.text),
    ...(v.aimed ? ['cheaper targets'] : []),
  ];
  return `${parts.join(', ') || 'As printed'}${v.cost ? ` (${v.cost})` : ''}`;
}

function castNow(state: GameState, ctx: EffectCtx, e: Extract<Effect, { kind: 'castNow' }>, remaining: Effect[], after: AfterEffect, events: GameEvent[]): Effect[] | null {
  const me = ctx.controller;
  const id = e.id ?? ctx.sourceId ?? '';
  const ps = state.players[me];
  const step: CastNowStep = e.step ?? {};
  const give = (): Effect[] => {
    if (e.else && ps.exile.includes(id)) {
      ps.exile.splice(ps.exile.indexOf(id), 1);
      ps[e.else].push(id);
      events.push({ type: 'cardsMoved', player: me, cards: [state.cardOf[id]!], from: 'exile', to: e.else, count: 1 });
    }
    return [];
  };
  if (!ps.exile.includes(id) && !ps.hand.includes(id) && !ps.graveyard.includes(id)) return [];
  if (step.how === -1) return give();
  const def = defOf(state, id);
  if (def.cardTypes.includes('land') || castForbidden(state, me, def)) return give();
  const forced: Forced = { ...(e.cost !== undefined ? { cost: e.cost } : {}), ...(e.pay ? { pay: e.pay } : {}) };
  const ways = wayVariants(state, me, id, forced).map((v) => {
    const parts = spellParts(def, v.modes, v);
    return { v, combos: aimedTargets(state, me, def, v, targetCombos(state, me, parts.kinds, undefined, parts.optional, def.colors, undefined, v.x)) };
  }).filter((w) => w.combos.length);
  if (!ways.length) return give();
  const ask = (what: 'cast' | 'how' | 'target', ids: string[], options?: string[], prompt = ''): null => {
    requestChoice(state, events, {
      player: me, kind: what === 'cast' ? 'yesNo' : 'option', purpose: what === 'cast' ? 'castNow' : 'castHow', prompt, ...(options ? { options } : {}), ...(what === 'target' ? { aims: { ids, from: id, ...(step.targets?.length ? { picked: [...step.targets] } : {}) } } : {}),
      resume: { effect: { kind: 'castNow', player: me, effect: { ...e, step }, ask: what, ids }, ctx, remaining, after },
    });
    return null;
  };
  if (!e.step) return ask('cast', [], undefined, `Cast ${def.name} ${e.cost !== undefined ? `for ${e.cost || 'no mana'}` : 'without paying its mana cost'}?`);
  if (step.how === undefined && ways.length > 1) {
    const some = ways.slice(0, 50);
    return ask('how', some.map((w) => JSON.stringify(w.v)), some.map((w) => variantLabel(def, w.v)), `${def.name}: how do you cast it?`);
  }
  // Mana tapped for in the meantime can rule out what was picked.
  const way = step.how === undefined ? ways[0] : ways.find((w) => JSON.stringify(w.v) === step.how);
  if (!way) return give();
  const { v, combos } = way;
  const chosen = step.targets ?? [];
  for (;;) {
    const left = combos.filter((c) => chosen.every((t, i) => (c[i] ?? '') === t));
    if (chosen.length >= Math.max(...left.map((c) => c.length))) break;
    const ids = [...new Set(left.map((c) => c[chosen.length] ?? ''))];
    if (ids.length === 1) { chosen.push(ids[0]!); continue; }
    step.targets = chosen;
    return ask('target', ids.slice(0, 50), ids.slice(0, 50).map((t) => (t ? describeTarget(state, me, t) : 'No target')), `${def.name}: choose a target.`);
  }
  while (chosen.length && !chosen.at(-1)) chosen.pop();
  const b = bill(def, v, forced);
  const pay = forSpell(def, () => nextPayment(state, me, v.cost, needsFor(state, me, id, def, b, v.x), step.pay, step.pay ? step.split : undefined, helpOf(def, b.way)));
  if ('error' in pay) return give();
  if ('ask' in pay) {
    const { ask: need } = pay;
    askPayment(state, me, need, events, {
      effect: {
        kind: 'castNow', player: me, effect: { ...e, step: { ...step, targets: chosen } }, ask: 'pay', ids: [], count: need.count,
        ...(need.power !== undefined ? { power: need.power } : {}), ...(need.mv !== undefined ? { mv: need.mv } : {}),
      }, ctx, remaining, after,
    });
    return null;
  }
  castCard(state, me, id, v, chosen, pay.picks, events, forced, e.haste);
  triggerSpellCast(state, me, def, events);
  return [];
}

/** Take in the answer to one of this file's choices; returns effects to run before the rest. */
export function answerWayChoice(state: GameState, ctx: EffectCtx, effect: ChoiceEffect, answer: { selected?: string[]; yes?: boolean; option?: number }, events: GameEvent[]): Effect[] {
  if (effect.kind === 'manifestDread') {
    const ps = state.players[effect.player];
    const top = ps.library.splice(0, 2);
    const pick = answer.selected![0]!;
    const other = top.find((id) => id !== pick)!;
    ctx.mem = [putFaceDown(state, effect.player, pick, effect.cloak, events, effect.attach ? ctx.sourceId : undefined).id];
    graveyardOf(state, effect.player, other).push(other);
    events.push({ type: 'cardsMoved', player: effect.player, cards: [state.cardOf[other]!], from: 'library', to: 'graveyard', count: 1 });
  } else if (effect.kind === 'castNow') {
    const step: CastNowStep = { ...effect.effect.step };
    if (effect.ask === 'cast') { if (!answer.yes) step.how = -1; }
    else if (effect.ask === 'how') step.how = effect.ids[answer.option!]!;
    else if (effect.ask === 'target') step.targets = [...(step.targets ?? []), effect.ids[answer.option!]!];
    else if (!answer.selected!.length && (effect.count ?? 0) > 0) step.how = -1;
    else { step.pay = [...(step.pay ?? []), ...answer.selected!]; step.split = [...(step.split ?? []), answer.selected!.length]; }
    return [{ ...effect.effect, step }];
  }
  return [];
}
