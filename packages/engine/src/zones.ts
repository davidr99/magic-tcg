// Moving cards between zones, copying and chance: the effects behind "look at the top five cards",
// "reveal cards until", "each player votes", "flip a coin", "copy target spell" and the like.
//
// Most of them work on two lists kept while an ability resolves: the pool (cards being looked at)
// and the remembered cards ("those cards"). `gather` fills the pool, `take` lets a player choose
// from it, `place` moves cards. Cards never leave their zone until they are moved.
import type {
  CardDef, CardRef, CopyExcept, Dest, Effect, EffectCtx, EffectTarget, EnterHow, GameEvent, GameState, MvRange, PendingChoice, Permanent, PlayerId, QueryKind,
  StackItem, Zone, ZoneEffect, ZoneOp, AfterEffect, ChoiceEffect,
} from './types.js';
import { coverExiled } from './r2-steal.js';
import { splitPaid } from './castways.js';
import { useNext } from './r2-costs.js';
import { spellSpending, spendingOn } from './r2-mana.js';
import {
  canPayMana, cardInZoneMatches, gyNowOk, cardNameOf, checkCond, defOf, evalAmt, findPermanent, hasKeyword, hasX, isQuery, opponentOf, parseQuery, permsMatching, targetCandidates,
} from './core.js';
import {
  attachPermanent, drawCards, loseLife, movePermToZone, payManaCost, putCardOntoBattlefield, requestChoice, resolvePermanentTargets, resolvePlayerTargets, shuffleLibrary,
} from './effects.js';
import { costBlockReason, costChoices, modeSets, spellParts, variantTargets } from './legal.js';
import { nextRandom, shuffle } from './rng.js';
import { triggerWard } from './triggers.js';
import { payChosen, triggerSpellCast } from './actions.js';
import { enterRoom, ventureStep } from './dungeons.js';
import { putCounters } from './amounts.js';
import { bindX } from './r2-amounts.js';
import { graveyardOf } from './replace.js';
import { refreshDerived } from './layers.js';
import { copyFaces, resetFace } from './multipart.js';
import { cloneChoices, copyCounters, copySources, moreExcept, settleExcept, shortKey } from './r2-tokens.js';

const ZONE_KINDS = new Set([
  'gather', 'gatherUntil', 'take', 'place', 'moveAll', 'eachDoes', 'setEach', 'playerMay', 'flip', 'roll', 'vote', 'clash', 'copySpell', 'retarget',
  'link', 'recall', 'showMem', 'untilNextTurn', 'drawReveal', 'enterRoom', 'returnSpell', 'castFree', 'mayPlay', 'exileDown', 'becomeCopy', 'exileIfDies', 'haste', 'enterAs', 'venture', 'initiative',
]);
export const isZoneEffect = (e: Effect): e is ZoneEffect => ZONE_KINDS.has(e.kind);

const PLAYERS = ['p1', 'p2'] as const;
const CARD_ZONES = ['hand', 'library', 'graveyard', 'exile'] as const;
type CardZone = typeof CARD_ZONES[number];

/** Which of the four card zones holds this card, and whose. */
export function whereIs(state: GameState, id: string): { owner: PlayerId; zone: CardZone } | null {
  for (const owner of PLAYERS) for (const zone of CARD_ZONES) if (state.players[owner][zone].includes(id)) return { owner, zone };
  return null;
}

const defIds = (state: GameState, ids: readonly string[]): string[] => ids.map((id) => state.cardOf[id] ?? id);
const refs = (state: GameState, ids: readonly string[]): CardRef[] => ids.map((id) => ({ instanceId: id, cardId: state.cardOf[id] ?? '' }));
const names = (state: GameState, ids: readonly string[]): string => ids.map((id) => cardNameOf(state, id)).join(', ');
const plural = (n: number, one: string, many = `${one}s`): string => (n === 1 ? `a ${one}` : `${n} ${many}`);

const DEST_TEXT: Record<Dest, string> = {
  hand: 'put into hand', battlefield: 'put onto the battlefield', graveyard: 'put into the graveyard', discard: 'discard', exile: 'exile', top: 'put on top of the library',
  bottom: 'put on the bottom of the library', bottomRandom: 'put on the bottom of the library', library: 'shuffle into the library', second: 'put second from the top', none: 'choose',
};

// ---------------------------------------------------------------------------
// Entering the battlefield with a decision (Auras, Clones)
// ---------------------------------------------------------------------------

const isAura = (def: CardDef): boolean => def.subtypes.includes('Aura');

/** Does the card need a decision before it can enter without having been cast? */
export function needsEntryChoice(def: CardDef): boolean {
  return isAura(def) || !!def.cloneOf;
}

/** What an Aura put onto the battlefield by `player` could enchant (this does not target). */
export function auraHosts(state: GameState, id: string, player: PlayerId): string[] {
  const def = defOf(state, id);
  const kind = def.targets?.[0]?.kind;
  if (!kind) return [];
  const list = isQuery(kind) ? permsMatching(state, kind, player, id).map((x) => x.id) : targetCandidates(state, player, kind, id, def.colors).filter((x) => x !== 'p1' && x !== 'p2');
  return list.filter((x) => !def.colors.some((c) => hasKeyword(state, findPermanent(state, x)!.perm, `pro${c}`)));
}

function applyHow(state: GameState, perm: Permanent, how: EnterHow | undefined, events: GameEvent[]): void {
  if (!how) return;
  if (how.counters) putCounters(state, perm, '+1', how.counters, events);
  if (how.named) putCounters(state, perm, how.named.name, how.named.count, events);
  if (how.haste) (perm.modifiers ??= []).push({ power: 0, toughness: 0, keywords: ['haste'], expires: 'permanent' });
  if (how.exileIfLeaves) perm.exileIfLeaves = true;
  if (how.attacking && state.combat && state.activePlayer === perm.controller && !state.combat.damageDone && defOf(state, perm.id).cardTypes.includes('creature')) state.combat.attackers.push(perm.id);
}

/** Take a card out of whichever zone it is in. */
function pull(state: GameState, id: string): { owner: PlayerId; zone: CardZone } | null {
  const at = whereIs(state, id);
  if (!at) return null;
  const list = state.players[at.owner][at.zone];
  list.splice(list.indexOf(id), 1);
  return at;
}

/** Put a card onto the battlefield; returns a follow-up effect when a decision is needed first. */
function enter(state: GameState, id: string, controller: PlayerId, how: EnterHow | undefined, events: GameEvent[]): Effect[] {
  const def = defOf(state, id);
  if (def.cardTypes.includes('instant') || def.cardTypes.includes('sorcery')) return [];
  const at = whereIs(state, id);
  if (!at) return [];
  const host = how?.host ? findPermanent(state, how.host)?.perm : undefined;
  if (how?.host !== undefined && isAura(def)) {
    if (!host || !auraHosts(state, id, how.ownerControls ? at.owner : controller).includes(host.id)) return [];
    pull(state, id);
    events.push({ type: 'cardsMoved', player: at.owner, cards: defIds(state, [id]), from: at.zone, to: 'battlefield', count: 1 });
    applyHow(state, putCardOntoBattlefield(state, id, how.ownerControls ? at.owner : controller, { events, owner: at.owner, tapped: how.tapped, auraTarget: host.id }), how, events);
    return [];
  }
  if (needsEntryChoice(def)) {
    // An Aura with nothing to enchant stays where it is.
    if (isAura(def) && auraHosts(state, id, how?.ownerControls ? at.owner : controller).length === 0) return [];
    return [{ kind: 'enterAs', card: id, controller: how?.ownerControls ? at.owner : controller, owner: at.owner, ...(how ? { how } : {}) }];
  }
  pull(state, id);
  events.push({ type: 'cardsMoved', player: at.owner, cards: defIds(state, [id]), from: at.zone, to: 'battlefield', count: 1 });
  const perm = putCardOntoBattlefield(state, id, how?.ownerControls ? at.owner : controller, { events, owner: at.owner, tapped: how?.tapped });
  applyHow(state, perm, how, events);
  if (host && host.id !== perm.id && def.subtypes.includes('Equipment') && defOf(state, host.id).cardTypes.includes('creature')) attachPermanent(state, perm, host, events);
  return [];
}

/** A changed copy of a definition: what a Clone or a "copy, except" token looks like. */
export function copiedDef(state: GameState, sourceDef: string, except: CopyExcept | undefined, token: boolean): string {
  let def = state.cardDefs[sourceDef]!;
  const base = def.faceOf ? state.cardDefs[def.faceOf]! : def;
  // Levels, doors and flipped halves are counted anew; one side of a double-faced card is copied on its own.
  if (def.faceOf && !base.transforms) def = base;
  const alone = !token && !!base.transforms;
  if (!except && !alone && token === !!def.isToken) return def.id;
  const id = `${token ? 'copy' : 'as'}:${def.id.replace(/^(?:copy|as):/, '')}${except ? `~${shortKey(JSON.stringify(except))}` : ''}`;
  if (!state.cardDefs[id]) {
    const { isToken: _t, faces: _f, faceOf: _o, transforms: _x, ...rest } = def;
    const e = except ?? {};
    const creatureSub = (x: string): boolean => !['Aura', 'Equipment', 'Vehicle', 'Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].includes(x);
    state.cardDefs[id] = {
      ...rest, id, art: def.art ?? def.id, ...(token ? { isToken: true } : {}), ...(alone ? {} : { ...(def.transforms ? { transforms: true } : {}), ...copyFaces(def, id) }),
      cardTypes: [...new Set([...def.cardTypes, ...(e.addTypes ?? [])])],
      subtypes: [...new Set([...(e.onlySubtypes ? [...def.subtypes.filter((x) => !creatureSub(x)), ...e.onlySubtypes] : def.subtypes), ...(e.addSubtypes ?? [])])],
      supertypes: e.nonlegendary ? def.supertypes.filter((x) => x !== 'legendary') : def.supertypes,
      keywords: [...new Set([...def.keywords, ...(e.keywords ?? [])])],
      ...(e.colors ? { colors: e.colors } : {}), ...(e.noCost ? { manaCost: null, manaValue: 0 } : {}),
      ...(e.power !== undefined ? { power: e.power } : {}), ...(e.toughness !== undefined ? { toughness: e.toughness } : {}),
    };
    if (except) moreExcept(state.cardDefs[id]!, except);
  }
  return id;
}

/** The definition other objects see when they copy this permanent. */
export function copyableDef(state: GameState, perm: Permanent): string {
  return perm.animatedFrom ?? state.cardOf[perm.id]!;
}

/** Make `perm` a copy of a definition, remembering its own card. */
function becomeCopy(state: GameState, perm: Permanent, sourceDef: string, except: CopyExcept | undefined, endOfTurn: boolean, untilTurnOf?: PlayerId): void {
  const token = !!perm.isToken;
  const id = copiedDef(state, sourceDef, except, token);
  if (endOfTurn) perm.animatedFrom ??= state.cardOf[perm.id]!;
  else if (untilTurnOf) { perm.animatedFrom ??= state.cardOf[perm.id]!; perm.lasting = { card: id, until: untilTurnOf }; }
  else {
    if (perm.animatedFrom) { state.cardOf[perm.id] = perm.animatedFrom; delete perm.animatedFrom; }
    perm.copiedFrom ??= state.cardOf[perm.id]!;
  }
  state.cardOf[perm.id] = id;
  refreshDerived(state);
}

/** Finish entering once the host or the copied permanent is known. */
function finishEntry(state: GameState, e: Extract<ZoneEffect, { kind: 'enterAs' }>, chosen: string | undefined, events: GameEvent[]): void {
  const at = pull(state, e.card);
  if (at) events.push({ type: 'cardsMoved', player: at.owner, cards: defIds(state, [e.card]), from: at.zone, to: 'battlefield', count: 1 });
  const def = defOf(state, e.card);
  const own = state.cardOf[e.card]!;
  if (isAura(def) && !(chosen && findPermanent(state, chosen))) return;
  let extra = 0, mine = false;
  if (def.cloneOf && chosen) {
    const of = findPermanent(state, chosen)?.perm;
    if (of || whereIs(state, chosen)) {
      state.cardOf[e.card] = copiedDef(state, of ? copyableDef(state, of) : state.cardOf[chosen]!, def.cloneOf.except, !!def.isToken);
      extra = def.cloneOf.except?.counters ?? 0;
      mine = of?.controller === e.controller;
    }
  }
  const perm = putCardOntoBattlefield(state, e.card, e.controller, { events, owner: e.owner, tapped: e.how?.tapped || (!!def.cloneOf?.tapped && !!chosen), ...e.how?.cast, ...(isAura(def) ? { auraTarget: chosen, decided: true } : { decided: true }) });
  if (state.cardOf[e.card] !== own) perm.copiedFrom = own;
  if (extra) putCounters(state, perm, '+1', extra, events);
  if (chosen && def.cloneOf) copyCounters(state, perm, def.cloneOf.except, mine, events);
  applyHow(state, perm, e.how, events);
}

/** Ask for the next waiting decision of a card that is about to enter. Returns true while one is pending. */
export function processEntering(state: GameState, events: GameEvent[]): boolean {
  while (state.arriving?.length && !state.pending) {
    const next = state.arriving.shift()!;
    if (state.arriving.length === 0) delete state.arriving;
    const e: ZoneEffect = { kind: 'enterAs', ...next, loose: true };
    const ctx: EffectCtx = { controller: next.controller, targets: [] };
    runZoneEffect(state, ctx, e, [], 'none', events);
  }
  return !!state.pending;
}

// ---------------------------------------------------------------------------
// Moving cards
// ---------------------------------------------------------------------------

/** Move cards or permanents, wherever they are. Returns follow-up effects for entries needing a decision. */
export function moveObjects(state: GameState, ids: readonly string[], to: Dest, how: EnterHow | undefined, controller: PlayerId, events: GameEvent[]): Effect[] {
  if (to === 'none' || ids.length === 0) return [];
  if (to === 'battlefield') return ids.flatMap((id) => (findPermanent(state, id) ? [] : enter(state, id, controller, how, events)));
  const later: Effect[] = [];
  const shuffleFor = new Set<PlayerId>();
  // The first card listed ends up on top.
  const order = to === 'top' || to === 'second' ? [...ids].reverse() : to === 'bottomRandom' ? shuffle([...ids], state) : ids;
  const groups = new Map<string, { player: PlayerId; from: CardZone; cards: string[] }>();
  for (const id of order) {
    const perm = findPermanent(state, id)?.perm;
    if (perm) {
      const zone = to === 'hand' || to === 'exile' ? to : to === 'graveyard' || to === 'discard' ? 'graveyard' : 'library';
      const moved = movePermToZone(state, id, zone, events, { reason: zone === 'hand' ? 'returnToHand' : zone, toTop: to === 'top' || to === 'second' });
      if (moved && !moved.wasToken) {
        if (to === 'second') sink(state, moved.owner);
        if (to === 'library') shuffleFor.add(moved.owner);
      }
      continue;
    }
    const at = pull(state, id);
    if (!at) continue;
    const ps = state.players[at.owner];
    if (to === 'hand' || to === 'exile') ps[to].push(id);
    else if (to === 'graveyard' || to === 'discard') graveyardOf(state, at.owner, id).push(id);
    else if (to === 'top') ps.library.unshift(id);
    else if (to === 'second') ps.library.splice(Math.min(1, ps.library.length), 0, id);
    else {
      ps.library.push(id);
      if (to === 'library') shuffleFor.add(at.owner);
    }
    if (to === 'discard' && at.zone === 'hand') { events.push({ type: 'cardDiscarded', player: at.owner, card: state.cardOf[id] ?? id }); continue; }
    const key = `${at.owner}${at.zone}`;
    if (!groups.has(key)) groups.set(key, { player: at.owner, from: at.zone, cards: [] });
    groups.get(key)!.cards.push(state.cardOf[id] ?? id);
  }
  const zone = to === 'hand' || to === 'exile' ? to : to === 'graveyard' || to === 'discard' ? 'graveyard' : 'library';
  for (const g of groups.values()) if (g.from !== zone || zone !== 'library') events.push({ type: 'cardsMoved', player: g.player, cards: g.cards, from: g.from, to: zone, count: g.cards.length });
  for (const p of shuffleFor) shuffleLibrary(state, p, events);
  return later;
}

function sink(state: GameState, player: PlayerId): void {
  const lib = state.players[player].library;
  const [top] = lib.splice(0, 1);
  if (top) lib.splice(Math.min(1, lib.length), 0, top);
}

// ---------------------------------------------------------------------------
// Copies of spells
// ---------------------------------------------------------------------------

export function stackItemFor(state: GameState, ctx: EffectCtx, target: 'chosen0' | 'subject' | 'this' | 'mem'): StackItem | undefined {
  if (target === 'chosen0') return state.stack.find((x) => x.id === ctx.targets[0]);
  if (target === 'mem') return state.stack.find((x) => x.id === ctx.mem?.[0]);
  const card = target === 'this' ? ctx.card ?? ctx.spell?.card : ctx.subject;
  if (!card) return undefined;
  return state.stack.find((x) => x.kind === 'spell' && x.card === card) ?? state.goneSpells?.[card] ?? (target === 'this' ? ctx.spell : undefined);
}

/** Remember a spell that leaves the stack while an ability on the stack or in the queue still refers to it. */
export function rememberSpell(state: GameState, item: StackItem): void {
  if (item.kind !== 'spell') return;
  (state.goneSpells ??= {})[item.card] = { ...item, as: state.cardOf[item.card]! };
}

export function copyOnStack(state: GameState, item: StackItem, controller: PlayerId, except: CopyExcept | undefined, events: GameEvent[]): StackItem {
  if (item.kind === 'ability') {
    const twin: StackItem = { ...item, id: `s${state.nextStackId++}`, controller, targets: [...item.targets] };
    state.stack.push(twin);
    return twin;
  }
  const was = item.as ?? state.cardOf[item.card]!;
  const def = state.cardDefs[was]!;
  const permanent = !def.cardTypes.includes('instant') && !def.cardTypes.includes('sorcery');
  const card = `k${state.nextInstance++}`;
  state.cardOf[card] = copiedDef(state, was, except, permanent);
  const { flashback: _f, owner: _o, fromHand: _h, from: _z, as: _a, haste: _q, trueCard, ...rest } = item;
  const copy: StackItem = { ...rest, id: `s${state.nextStackId++}`, card, controller, copy: true, targets: [...item.targets], ...(trueCard ? { trueCard: copiedDef(state, trueCard, except, permanent) } : {}) };
  state.stack.push(copy);
  events.push({ type: 'spellCopied', player: controller, card: state.cardOf[card]!, stackId: copy.id });
  return copy;
}

/** Short description of something that can be targeted. */
export function describeObject(state: GameState, viewer: PlayerId, id: string): string {
  if (id === 'p1' || id === 'p2') return id === viewer ? 'You' : 'Your opponent';
  if (id === '') return 'No target';
  const item = state.stack.find((x) => x.id === id);
  if (item) return `${defOf(state, item.card).name} (on the stack)`;
  const perm = findPermanent(state, id)?.perm;
  const name = cardNameOf(state, id);
  if (perm) return `${name} (${perm.controller === viewer ? 'yours' : "opponent's"}${perm.tapped ? ', tapped' : ''})`;
  return `${name} (graveyard)`;
}

// ---------------------------------------------------------------------------
// The effects
// ---------------------------------------------------------------------------

/** Where a card or permanent is now, and whose it is. */
function spot(state: GameState, id: string): { owner: PlayerId; zone: Zone } | null {
  const perm = findPermanent(state, id)?.perm;
  return perm ? { owner: perm.controller, zone: 'battlefield' } : whereIs(state, id);
}

/** Cards among `ids` that match the query. */
export function matchingCards(state: GameState, ids: readonly string[], q: QueryKind | undefined): string[] {
  if (!q) return [...ids];
  const parsed = parseQuery(q);
  return ids.filter((id) => !!state.cardOf[id] && gyNowOk(state, id, parsed) && cardInZoneMatches(defOf(state, id), parsed));
}

function reveal(state: GameState, player: PlayerId, ids: readonly string[], from: 'library' | 'hand', events: GameEvent[]): void {
  if (ids.length) events.push({ type: 'revealed', player, cards: defIds(state, ids), from });
}

/** Run one effect. Returns effects to run next, or undefined. A choice may be pending afterwards. */
export function runZoneEffect(state: GameState, ctx: EffectCtx, e: ZoneEffect, remaining: Effect[], after: AfterEffect, events: GameEvent[]): Effect[] | undefined {
  const ask = (player: PlayerId, op: ZoneOp, opts: { kind: PendingChoice['kind']; purpose: string; prompt: string; zone?: Zone; ids?: string[]; min?: number; max?: number; options?: string[]; aims?: PendingChoice['aims'] }): undefined => {
    requestChoice(state, events, {
      player, kind: opts.kind, purpose: opts.purpose, prompt: opts.prompt, ...(opts.zone ? { zone: opts.zone } : {}),
      ...(opts.ids ? { candidates: refs(state, opts.ids) } : {}), ...(opts.min !== undefined ? { min: opts.min } : {}), ...(opts.max !== undefined ? { max: opts.max } : {}),
      ...(opts.options ? { options: opts.options } : {}), ...(opts.aims ? { aims: opts.aims } : {}),
      resume: { effect: { kind: 'zone', player, e, op }, ctx, remaining, after },
    });
    return undefined;
  };
  const who = (t: EffectTarget | undefined): PlayerId | undefined => (t ? resolvePlayerTargets(state, ctx, t)[0] : ctx.controller);
  const inRange = (id: string, mv: MvRange | undefined): boolean => {
    const v = mv ? defOf(state, id).manaValue : 0;
    return !mv || ((!mv.min || v >= evalAmt(state, mv.min, ctx)) && (!mv.max || v <= evalAmt(state, mv.max, ctx)));
  };
  const count = (n: number | undefined, per: Parameters<typeof evalAmt>[1]): number => (per ? (n ?? 1) * evalAmt(state, per, ctx) : n ?? 1);
  switch (e.kind) {
    case 'gather': {
      if (e.from[0] === 'mem') {
        ctx.pool = [...(ctx.mem ?? [])];
        ctx.whole = true;
        return undefined;
      }
      ctx.pool = [];
      delete ctx.mem;
      for (const p of e.player ? resolvePlayerTargets(state, ctx, e.player) : [ctx.controller]) {
        const ps = state.players[p];
        for (const from of e.from) {
          if (from === 'mem') continue;
          if (from === 'battlefield') {
            ctx.pool.push(...permsMatching(state, e.q ?? 'q:{}', p, ctx.sourceId).filter((x) => x.controller === p).map((x) => x.id));
            continue;
          }
          let ids: string[];
          if (from === 'top') ids = ps.library.slice(0, Math.max(0, count(e.count, e.per)));
          else if (from === 'randomHand') {
            const left = [...ps.hand];
            ids = [];
            for (let i = Math.min(count(e.count, e.per), left.length); i > 0; i--) ids.push(...left.splice(Math.floor(nextRandom(state) * left.length), 1));
          } else ids = ps[from].filter((id) => id !== ctx.card || from !== 'graveyard');
          ids = matchingCards(state, ids, e.q);
          ctx.pool.push(...ids);
          if (e.reveal && from !== 'graveyard') reveal(state, p, ids, from === 'top' || from === 'library' ? 'library' : 'hand', events);
        }
      }
      ctx.mem = [...ctx.pool];
      ctx.seen = [...ctx.pool];
      ctx.whole = true;
      return undefined;
    }
    case 'gatherUntil': {
      delete ctx.whole;
      const p = who(e.player);
      ctx.pool = [];
      ctx.mem = [];
      if (!p) return undefined;
      const want = count(e.count, e.per);
      const seen: string[] = [];
      for (const id of state.players[p].library) {
        if (ctx.mem.length >= want) break;
        seen.push(id);
        (matchingCards(state, [id], e.q).length ? ctx.mem : ctx.pool).push(id);
      }
      ctx.seen = seen;
      if (!e.hidden) reveal(state, p, seen, 'library', events);
      return undefined;
    }
    case 'take': {
      const p = who(e.who);
      if (!e.add) {
        ctx.mem = [];
        delete ctx.whole;
      }
      if (!p) return undefined;
      if (e.found) ctx.pool = [...(ctx.seen ?? [])];
      const pool = (ctx.pool ?? []).filter((id) => spot(state, id));
      let ok = matchingCards(state, pool, e.q).filter((id) => inRange(id, e.mv));
      if (e.totalMv !== undefined) ok = ok.filter((id) => defOf(state, id).manaValue <= e.totalMv!);
      const max = Math.min(Math.max(0, count(e.max, e.per)), ok.length);
      const min = Math.min(e.min ?? max, max);
      if (e.random) {
        const picked: string[] = [];
        for (let i = 0; i < max; i++) picked.push(...ok.splice(Math.floor(nextRandom(state) * ok.length), 1));
        return taken(state, ctx, e, picked, events);
      }
      const at = pool[0] ? spot(state, pool[0])! : null;
      const hidden = pool.some((id) => { const z = spot(state, id)!; return z.zone === 'library' || z.zone === 'hand'; });
      // Nothing to decide: everything is taken, or there is nothing to see or take.
      if (min === max && max === ok.length && !(e.ordered && max > 1) && (max > 0 || pool.length === 0 || !hidden)) return taken(state, ctx, e, ok, events);
      const zone: Zone = pool.some((id) => spot(state, id)!.zone === 'library') ? 'library' : at?.zone ?? 'hand';
      const others = ok.length < pool.length && pool.length <= 30 && hidden;
      const verb = DEST_TEXT[e.to];
      const from = at?.owner ?? p;
      const good = p === from ? !['graveyard', 'discard', 'bottom', 'bottomRandom', 'exile', 'library'].includes(e.to) : !['hand', 'battlefield', 'top'].includes(e.to) || (e.to === 'battlefield' && p === ctx.controller);
      return ask(p, { op: 'take', good, from }, {
        kind: 'cards', purpose: 'take', zone,
        prompt: `${others ? `You see ${names(state, pool)}. ` : ''}${max === 0 ? (e.to === 'none' && !others ? `You see ${names(state, pool)}.` : e.to === 'none' ? '' : 'No card can be chosen.') : `Choose ${min === max ? plural(max, 'card') : `${min ? `${min} to ` : 'up to '}${max} card${max === 1 ? '' : 's'}`} to ${verb}${e.ordered && max > 1 ? ' (the first one you pick ends up on top)' : ''}.`}${e.totalMv !== undefined ? ` Their total mana value can be at most ${e.totalMv}.` : ''}`,
        ids: ok, min, max,
      });
    }
    case 'place': {
      let ids: string[];
      if (e.what === 'mem') ids = [...(ctx.mem ?? [])];
      else if (e.what === 'pool') ids = (ctx.pool ?? []).filter((id) => ctx.whole || !ctx.mem?.includes(id));
      else if (e.what === 'self') ids = ctx.sourceId ? [ctx.sourceId] : [];
      else if (e.what === 'card') ids = ctx.card ? [ctx.card] : [];
      else if (e.what === 'subject') ids = ctx.subject ? [ctx.subject] : [];
      else if (isQuery(e.what)) {
        const q = parseQuery(e.what);
        const owners = q.ctl === 'you' ? [ctx.controller] : q.ctl === 'opp' ? [opponentOf(ctx.controller)] : PLAYERS;
        ids = q.z === 'gy' ? owners.flatMap((o) => matchingCards(state, state.players[o].graveyard, e.what as QueryKind).filter((id) => id !== ctx.card && !(q.oth && id === ctx.sourceId))) : permsMatching(state, e.what, ctx.controller, ctx.sourceId).map((x) => x.id);
      } else ids = [ctx.targets[Number(e.what.slice(6))] ?? ''].filter(Boolean);
      if (e.from) ids = ids.filter((id) => (e.from === 'battlefield' ? !!findPermanent(state, id) : whereIs(state, id)?.zone === e.from));
      else ids = ids.filter((id) => findPermanent(state, id) || whereIs(state, id));
      const how = e.how?.attach ? { ...e.how, host: resolvePermanentTargets(state, ctx, e.how.attach)[0]?.id ?? '' } : e.how;
      const more = moveObjects(state, ids, e.to, how, ctx.controller, events);
      if (!e.keep) {
        ctx.mem = ids;
        delete ctx.whole;
      }
      return more;
    }
    case 'moveAll': {
      const more: Effect[] = [];
      for (const p of resolvePlayerTargets(state, ctx, e.player)) {
        const ids = e.from.flatMap((z) => matchingCards(state, state.players[p][z], e.q).filter((id) => id !== ctx.card));
        more.push(...moveObjects(state, ids, e.to, e.how, ctx.controller, events));
        // Shuffling happens even when no card was moved.
        if (e.to === 'library' && ids.length === 0) shuffleLibrary(state, p, events);
      }
      return more;
    }
    case 'eachDoes': {
      const all = resolvePlayerTargets(state, ctx, e.player);
      // The active player decides first.
      const order = [...all].sort((a, b) => Number(b === state.activePlayer) - Number(a === state.activePlayer));
      return order.flatMap((id): Effect[] => [{ kind: 'setEach', id }, ...e.effects]);
    }
    case 'setEach':
      ctx.each = e.id;
      return undefined;
    case 'playerMay': {
      const p = who(e.who);
      if (!p) return undefined;
      if (e.cost && !canPayMana(state, p, e.cost)) return e.otherwise;
      return ask(p, { op: 'ifYes', ...(e.cost ? { cost: e.cost } : {}), effects: e.effects, otherwise: e.otherwise ?? [] }, { kind: 'yesNo', purpose: 'may', prompt: e.prompt });
    }
    case 'flip': {
      const p = who(e.who) ?? ctx.controller;
      ctx.wins = 0;
      ctx.losses = 0;
      const n = e.untilLose ? 1000 : count(e.count, e.per);
      for (let i = 0; i < n; i++) {
        const won = nextRandom(state) < 0.5;
        events.push({ type: 'coinFlipped', player: p, won });
        if (won) ctx.wins++;
        else ctx.losses++;
        if (e.untilLose && !won) break;
      }
      return undefined;
    }
    case 'roll': {
      ctx.rolled = 0;
      for (let i = 0; i < (e.count ?? 1); i++) {
        const result = 1 + Math.floor(nextRandom(state) * e.sides);
        ctx.rolled += result;
        events.push({ type: 'dieRolled', player: ctx.controller, sides: e.sides, result });
      }
      return undefined;
    }
    case 'vote':
      ctx.votes = e.options.map(() => 0);
      return ask(ctx.controller, { op: 'vote', votes: [...ctx.votes] }, { kind: 'option', purpose: 'vote', prompt: 'Cast your vote.', options: e.options });
    case 'clash': {
      const tops = [ctx.controller, opponentOf(ctx.controller)].map((p) => state.players[p].library[0]);
      const mv = tops.map((id) => (id ? defOf(state, id).manaValue : -1));
      ctx.wins = mv[0]! > mv[1]! ? 1 : 0;
      ctx.losses = 1 - ctx.wins;
      const out: Effect[] = [];
      [ctx.controller, opponentOf(ctx.controller)].forEach((p, i) => {
        const id = tops[i];
        if (!id) return;
        reveal(state, p, [id], 'library', events);
        const player: EffectTarget = i ? 'opponent' : 'you';
        out.push({ kind: 'playerMay', who: player, prompt: `Clash: you revealed ${cardNameOf(state, id)}. Put it on the bottom of your library?`, effects: [{ kind: 'gather', from: ['top'], player, count: 1 }, { kind: 'place', what: 'pool', to: 'bottom' }] });
      });
      return out;
    }
    case 'copySpell': {
      const item = stackItemFor(state, ctx, e.target);
      const p = who(e.who);
      if (!item || !p) return undefined;
      const out: Effect[] = [];
      for (let i = count(e.count, e.per); i > 0; i--) {
        const copy = copyOnStack(state, item, p, e.except, events);
        if (e.retarget && copy.targets.length) out.push({ kind: 'retarget', item: copy.id, slot: 0 });
      }
      return out;
    }
    case 'retarget': {
      const item = state.stack.find((x) => x.id === e.item);
      if (!item || e.slot >= item.targets.length) return undefined;
      const next: Effect = { ...e, slot: e.slot + 1 };
      const by = e.by ?? item.controller;
      const def = defOf(state, item.card);
      let kinds = item.kind === 'spell' ? spellParts(def, item.modes, splitPaid(def, item)).kinds : item.targetKinds ?? def.activated?.[item.abilityIndex ?? -1]?.targets ?? [];
      const now0 = bindX(kinds, item.x);
      if (now0) kinds = now0;
      const kind = kinds[e.slot];
      const now = item.targets[e.slot]!;
      if (!kind || now === '') return [next];
      const differ = isQuery(kind) && parseQuery(kind).diff;
      const ids = targetCandidates(state, item.controller, kind, item.kind === 'spell' ? undefined : item.card, def.colors).filter((id) => id !== now && id !== item.id && !(differ && item.targets.includes(id))).slice(0, 49);
      if (ids.length === 0) return [next];
      if (e.must) return ask(by, { op: 'retarget', ids }, { kind: 'option', purpose: 'retarget', prompt: `Choose the new target for ${def.name}.`, options: ids.map((id) => describeObject(state, by, id)), aims: { ids, from: item.id } });
      return ask(by, { op: 'retarget', ids: [now, ...ids] }, {
        kind: 'option', purpose: 'retarget', prompt: `Choose target${item.targets.length > 1 ? ` ${e.slot + 1}` : ''} for ${e.by ? '' : 'the copy of '}${def.name}.`,
        options: [`Keep ${describeObject(state, by, now)}`, ...ids.map((id) => describeObject(state, by, id))], aims: { ids: [now, ...ids], from: item.id, now },
      });
    }
    case 'returnSpell': {
      const item = stackItemFor(state, ctx, e.target);
      const at = item ? state.stack.indexOf(item) : -1;
      if (!item || at < 0) return undefined;
      state.stack.splice(at, 1);
      rememberSpell(state, item);
      if (item.copy || item.kind !== 'spell') return undefined;
      const owner = item.owner ?? item.controller;
      resetFace(state, item.card);
      const ps = state.players[owner];
      if (item.flashback) ps.exile.push(item.card);
      else if (e.to === 'hand') ps.hand.push(item.card);
      else if (e.to === 'top') ps.library.unshift(item.card);
      else if (e.to === 'exile') ps.exile.push(item.card);
      else ps.library.push(item.card);
      const to = item.flashback || e.to === 'exile' ? 'exile' : e.to === 'hand' ? 'hand' : 'library';
      events.push({ type: 'cardsMoved', player: owner, cards: defIds(state, [item.card]), from: 'stack', to, count: 1 });
      if (e.to === 'library' && !item.flashback) shuffleLibrary(state, owner, events);
      ctx.mem = [item.card];
      return undefined;
    }
    case 'castFree': {
      const p = ctx.controller;
      const ps = state.players[p];
      const from = e.from === 'hand' ? ps.hand : e.from === 'graveyard' ? ps.graveyard : e.from === 'mem' ? ctx.mem ?? [] : ctx.pool ?? [];
      const ok = matchingCards(state, from.filter((id) => whereIs(state, id)), e.q).filter((id) => inRange(id, e.mv) && canCastFree(state, p, id));
      if (ok.length === 0) return undefined;
      return ask(p, { op: 'castCard' }, { kind: 'cards', purpose: 'castFree', zone: whereIs(state, ok[0]!)!.zone, prompt: 'You may cast a spell without paying its mana cost.', ids: ok, min: 0, max: 1 });
    }
    case 'mayPlay': {
      const until = e.until === 'always' ? 1e9 : e.until === 'endStep' ? state.turn + (state.activePlayer !== ctx.controller ? 1 : state.step === 'end' ? 2 : 0) : state.turn + (e.until === 'next' ? (state.activePlayer === ctx.controller ? 2 : 1) : 0);
      const ids = (e.what === 'chosen0' ? [ctx.targets[0] ?? ''] : ctx.mem ?? []).filter((id) => whereIs(state, id)?.zone === 'exile');
      if (ids.length) {
        (state.players[ctx.controller].playable ??= []).push(...ids.map((id) => ({
          id, until, ...(e.until === 'endStep' ? { tillEnd: true } : {}), ...(e.free ? { free: true } : {}), ...(e.anyMana ? { anyMana: true } : {}), ...(e.exileAfter ? { exileAfter: true } : {}), ...(e.castOnly ? { castOnly: true } : {}), ...(e.if ? { if: e.if } : {}),
        })));
      }
      return undefined;
    }
    case 'exileDown': {
      const ids = (e.what === 'mem' ? ctx.mem ?? [] : ctx.pool ?? []).filter((id) => whereIs(state, id));
      const at = events.length;
      moveObjects(state, ids, 'exile', undefined, ctx.controller, events);
      coverExiled(state, ids, e.look === 'nobody' ? '' : ctx.controller, events, at);
      ctx.mem = ids;
      delete ctx.whole;
      return undefined;
    }
    case 'becomeCopy': {
      const from = copySources(state, ctx, e.of)[0];
      if (from) for (const perm of resolvePermanentTargets(state, ctx, e.target)) if (perm.id !== from.perm?.id) becomeCopy(state, perm, from.card, e.except && settleExcept(state, ctx, e.except), !!e.endOfTurn, e.yourNextTurn ? ctx.controller : undefined);
      return undefined;
    }
    case 'exileIfDies':
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) if (!e.damaged || perm.damage > 0) perm.exileIfDies = true;
      return undefined;
    case 'haste':
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) (perm.modifiers ??= []).push({ power: 0, toughness: 0, keywords: e.keywords ?? ['haste'], expires: 'permanent' });
      return undefined;
    case 'enterAs': {
      const def = defOf(state, e.card);
      if (!e.loose && !whereIs(state, e.card)) return undefined;
      if (isAura(def)) {
        const hosts = auraHosts(state, e.card, e.controller);
        if (hosts.length === 0) {
          if (e.loose && !def.isToken) graveyardOf(state, e.owner, e.card).push(e.card);
          return undefined;
        }
        if (hosts.length === 1) { finishEntry(state, e, hosts[0], events); return undefined; }
        return ask(e.controller, { op: 'host' }, { kind: 'cards', purpose: 'auraHost', zone: 'battlefield', prompt: `Choose what ${def.name} enchants.`, ids: hosts, min: 1, max: 1 });
      }
      const options = def.cloneOf && checkCond(state, def.cloneOf.if, { controller: e.controller, targets: [] }) ? cloneChoices(state, def.cloneOf.q, e.controller, e.card) : [];
      if (options.length === 0) { finishEntry(state, e, undefined, events); return undefined; }
      return ask(e.controller, { op: 'clone' }, { kind: 'cards', purpose: 'clone', zone: findPermanent(state, options[0]!) ? 'battlefield' : 'graveyard', prompt: `${def.name} ${def.cloneOf!.must ? 'enters' : 'may enter'} as a copy of one of these.`, ids: options, min: def.cloneOf!.must ? 1 : 0, max: 1 });
    }
    case 'link': {
      const ids = e.of === 'mem' ? ctx.mem ?? [] : [ctx.targets[Number(e.of.slice(6))] ?? ''];
      const found = ids.filter((id) => whereIs(state, id)?.zone === 'exile');
      if (!ctx.sourceId || !found.length) return undefined;
      if (e.untilLeaves) {
        const perm = findPermanent(state, ctx.sourceId)?.perm;
        if (perm) (perm.handUntilLeaves ??= []).push(...found);
        return undefined;
      }
      // An ability whose source has already left goes with what that source exiled before.
      const gone = !findPermanent(state, ctx.sourceId) ? state.left?.[ctx.sourceId] : undefined;
      if (gone) gone.linked = [...(gone.linked ?? []), ...found];
      else (state.linked ??= {})[ctx.sourceId] = [...(state.linked[ctx.sourceId] ?? []), ...found];
      return undefined;
    }
    case 'recall': {
      const src = ctx.sourceId ?? '';
      const ids = (e.gone ? state.left?.[src]?.linked : state.linked?.[src] ?? state.left?.[src]?.linked) ?? [];
      // "Each other card exiled with it": not the ones this ability has just dealt with.
      const now = e.q && parseQuery(e.q).oth ? ctx.mem ?? [] : [];
      ctx.mem = matchingCards(state, ids.filter((id) => !now.includes(id) && whereIs(state, id)?.zone === 'exile'), e.q);
      return undefined;
    }
    case 'showMem': {
      const id = ctx.mem?.[0];
      const at = id ? whereIs(state, id) : null;
      if (at && (at.zone === 'library' || at.zone === 'hand')) reveal(state, at.owner, ctx.mem!, at.zone, events);
      return undefined;
    }
    case 'untilNextTurn':
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) (perm.modifiers ??= []).push({ power: e.power, toughness: e.toughness, ...(e.keywords ? { keywords: e.keywords } : {}), expires: 'nextTurn', by: ctx.controller });
      return undefined;
    case 'drawReveal': {
      const drawn = drawCards(state, ctx.controller, count(e.count, undefined), events);
      reveal(state, ctx.controller, drawn, 'hand', events);
      ctx.mem = drawn;
      return undefined;
    }
    case 'enterRoom':
      enterRoom(state, ctx.controller, ctx.sourceId ?? ctx.card ?? '', e.dungeon, e.room, events);
      return undefined;
    case 'venture':
      return ventureStep(state, ctx.controller, !!e.undercity, events);
    case 'initiative':
      state.initiative = ctx.controller;
      return [{ kind: 'venture', undercity: true }];
  }
}

function taken(state: GameState, ctx: EffectCtx, e: Extract<ZoneEffect, { kind: 'take' }>, ids: string[], events: GameEvent[]): Effect[] {
  ctx.pool = (ctx.pool ?? []).filter((id) => !ids.includes(id));
  ctx.mem = [...(e.add ? ctx.mem ?? [] : []), ...ids];
  if (e.reveal && ids.length) {
    const at = whereIs(state, ids[0]!);
    if (at && (at.zone === 'library' || at.zone === 'hand')) reveal(state, at.owner, ids, at.zone, events);
  }
  return moveObjects(state, ids, e.to, e.how, ctx.controller, events);
}

// ---------------------------------------------------------------------------
// Casting without paying, during a resolution
// ---------------------------------------------------------------------------

function freeWays(state: GameState, player: PlayerId, id: string, modes: number[] | undefined): string[][] {
  return variantTargets(state, player, defOf(state, id), { ...(modes ? { modes } : {}), x: 0 });
}

export function canCastFree(state: GameState, player: PlayerId, id: string): boolean {
  const def = defOf(state, id);
  if (def.cardTypes.includes('land') || costBlockReason(state, player, def.cast?.additional, id)) return false;
  return modeSets(def).some((m) => freeWays(state, player, id, m).length > 0);
}

function castFreely(state: GameState, ctx: EffectCtx, e: Extract<ZoneEffect, { kind: 'castFree' }>, op: Extract<ZoneOp, { op: 'castModes' | 'castTarget' | 'castPay' }>, pay: string[], events: GameEvent[]): void {
  const player = ctx.controller;
  const def = defOf(state, op.card);
  const spending = spellSpending(state, player, op.card);
  const at = pull(state, op.card);
  if (!at) return;
  spendingOn(spending, () => useNext(state, player, op.card, def));
  const targets = op.op === 'castModes' ? [] : [...op.targets];
  while (targets.length && targets.at(-1) === '') targets.pop();
  const modes = op.op === 'castModes' ? undefined : op.modes;
  const extra = def.cast?.additional;
  if (extra?.life) loseLife(state, player, extra.life, events);
  if (extra?.energy) state.players[player].energy = (state.players[player].energy ?? 0) - extra.energy;
  const item: StackItem = {
    id: `s${state.nextStackId++}`, kind: 'spell', controller: player, card: op.card, targets, ...(modes ? { modes } : {}),
    ...(ctx.copies?.includes(op.card) ? { copy: true } : {}), ...(hasX(def.manaCost) ? { x: 0 } : {}), ...(e.exileAfter ? { flashback: true } : {}), ...(at.owner !== player ? { owner: at.owner } : {}),
    ...(at.zone === 'hand' ? { fromHand: true, from: 'hand' as const } : { from: at.zone }), ...(pay.length ? { paid: pay } : {}),
  };
  state.stack.push(item);
  payChosen(state, player, pay, events, extra);
  events.push({ type: 'spellCast', player, card: def.id, stackId: item.id, targets: [...targets] });
  triggerWard(state, item);
  triggerSpellCast(state, player, def, events);
}

/** Continue casting: ask for the next open decision, or put the spell on the stack. */
function castNext(
  state: GameState, ctx: EffectCtx, e: Extract<ZoneEffect, { kind: 'castFree' }>, card: string, modes: number[] | undefined, targets: string[],
  resume: { remaining: Effect[]; after: AfterEffect }, events: GameEvent[],
): void {
  const player = ctx.controller;
  const def = defOf(state, card);
  const ask = (op: ZoneOp, opts: { kind: PendingChoice['kind']; purpose: string; prompt: string; options?: string[]; aims?: PendingChoice['aims']; ids?: string[]; n?: number; zone?: Zone }): void => {
    requestChoice(state, events, {
      player, kind: opts.kind, purpose: opts.purpose, prompt: opts.prompt, ...(opts.options ? { options: opts.options } : {}), ...(opts.aims ? { aims: opts.aims } : {}), ...(opts.zone ? { zone: opts.zone } : {}),
      ...(opts.ids ? { candidates: refs(state, opts.ids), min: opts.n ?? 1, max: opts.n ?? 1 } : {}),
      resume: { ...resume, effect: { kind: 'zone', player, e, op }, ctx },
    });
  };
  if (def.cast?.modes && !modes) {
    const sets = modeSets(def).filter((m) => m && freeWays(state, player, card, m).length > 0).slice(0, 50) as number[][];
    if (sets.length !== 1) return ask({ op: 'castModes', card, sets }, { kind: 'option', purpose: 'castFree', prompt: `${def.name}: choose how to cast it.`, options: sets.map((m) => m.map((i) => def.cast!.modes!.list[i]!.text).join('; ')) });
    modes = sets[0];
  }
  for (;;) {
    const ways = freeWays(state, player, card, modes).filter((c) => targets.every((t, i) => (c[i] ?? '') === t));
    if (ways.every((c) => c.length <= targets.length)) break;
    const ids = [...new Set(ways.map((c) => c[targets.length] ?? ''))].slice(0, 50);
    if (ids.length === 1) { targets.push(ids[0]!); continue; }
    return ask({ op: 'castTarget', card, ...(modes ? { modes } : {}), targets, ids }, { kind: 'option', purpose: 'triggerTarget', prompt: `${def.name}: choose a target.`, options: ids.map((id) => describeObject(state, player, id)), aims: { ids, from: card, ...(targets.length ? { picked: [...targets] } : {}) } });
  }
  const need = costChoices(state, player, def.cast?.additional, card);
  const pay = { op: 'castPay' as const, card, ...(modes ? { modes } : {}), targets };
  if (need && need.ids.length > need.count) return ask(pay, { kind: 'cards', purpose: 'payCost', prompt: need.prompt.replace(' (choose none to cancel)', ''), ids: need.ids, n: need.count, zone: need.zone });
  castFreely(state, ctx, e, pay, need?.ids ?? [], events);
}

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

/**
 * Carry out the answer to a zone effect's choice. Returns the effects to run before the interrupted
 * ones. When it asks another question itself, `state.pending` changes and carries the rest.
 */
export function answerZoneChoice(
  state: GameState, ctx: EffectCtx, choice: Extract<ChoiceEffect, { kind: 'zone' }>, answer: { selected?: string[]; yes?: boolean; option?: number },
  resume: { remaining: Effect[]; after: AfterEffect }, events: GameEvent[],
): Effect[] {
  const { e, op } = choice;
  const option = answer.option ?? 0;
  const selected = answer.selected ?? [];
  switch (op.op) {
    case 'take':
      if (e.kind !== 'take') return [];
      if (e.totalMv !== undefined && selected.reduce((n, id) => n + defOf(state, id).manaValue, 0) > e.totalMv) throw new Error(`The total mana value can be at most ${e.totalMv}`);
      return taken(state, ctx, e, selected, events);
    case 'ifYes': return answer.yes && (!op.cost || payManaCost(state, choice.player, op.cost, events)) ? op.effects : op.otherwise;
    case 'vote': {
      if (e.kind !== 'vote') return [];
      const votes = [...op.votes];
      votes[option] = (votes[option] ?? 0) + 1;
      events.push({ type: 'voted', player: choice.player, option: e.options[option]! });
      ctx.votes = votes;
      if (choice.player !== ctx.controller) return [];
      const player = opponentOf(ctx.controller);
      requestChoice(state, events, {
        player, kind: 'option', purpose: 'vote', prompt: `Cast your vote. Your opponent voted for ${e.options[option]}.`, options: e.options,
        resume: { ...resume, effect: { kind: 'zone', player, e, op: { op: 'vote', votes } }, ctx },
      });
      return [];
    }
    case 'retarget': {
      if (e.kind !== 'retarget') return [];
      const item = state.stack.find((x) => x.id === e.item);
      if (item && op.ids[option] !== undefined) {
        item.targets[e.slot] = op.ids[option]!;
        if (option > 0 || e.must) triggerWard(state, { ...item, targets: [op.ids[option]!] });
      }
      return [{ ...e, slot: e.slot + 1 }];
    }
    case 'castCard': {
      if (e.kind !== 'castFree' || !selected[0]) return [];
      const more = (e.count ?? 1) - 1;
      const before = state.pending;
      if (more > 0) resume = { ...resume, remaining: [{ ...e, count: more }, ...resume.remaining] };
      castNext(state, ctx, e, selected[0], undefined, [], resume, events);
      return more > 0 && state.pending === before ? [{ ...e, count: more }] : [];
    }
    case 'castModes':
      if (e.kind === 'castFree') castNext(state, ctx, e, op.card, op.sets[option], [], resume, events);
      return [];
    case 'castTarget':
      if (e.kind === 'castFree') castNext(state, ctx, e, op.card, op.modes, [...op.targets, op.ids[option] ?? ''], resume, events);
      return [];
    case 'castPay':
      if (e.kind === 'castFree') castFreely(state, ctx, e, op, selected, events);
      return [];
    case 'host':
    case 'clone':
      if (e.kind === 'enterAs') finishEntry(state, e, selected[0], events);
      return [];
  }
}
