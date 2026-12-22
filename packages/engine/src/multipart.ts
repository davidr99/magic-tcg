// Cards with more than one part: other faces, Sagas, levels, doors, prepared spells, day and night.
//
// `CardDef.faces` lists the other parts of a card; face 0 is the card itself and face n is
// `faces[n - 1]`. While a face is on the stack or the battlefield the instance's definition is the
// face's own (its id is `<card id>#<n>`); everywhere else it is the card itself again.
import type {
  ActivatedAbility, CardDef, Cond, EffectCtx, GameEvent, GameState, Permanent, PlayerId, StackItem,
} from './types.js';
import { restoreCard, setAside } from './castways.js';
import { defOf, findPermanent, hasX, isInstantSpeed, permsMatching, cardInZoneMatches, parseQuery } from './core.js';
import { playSource } from './legal.js';
import { rememberSpell } from './zones.js';
import { graveyardOf } from './replace.js';
import { bump } from './turn-facts.js';
import { animate, movePermToZone, putCardOntoBattlefield, sacrificePermanent, shuffleLibrary } from './effects.js';

/** The card an instance is, whichever face it is showing. */
export function baseDefOf(state: GameState, id: string): CardDef {
  const shown = findPermanent(state, id)?.perm.animatedFrom ?? state.cardOf[id]!;
  const def = state.cardDefs[shown]!;
  return def.faceOf ? state.cardDefs[def.faceOf] ?? def : def;
}

/** Definition of face `n` (0 or nothing: the card itself). */
export function faceDef(base: CardDef, n: number | undefined): CardDef {
  return n ? base.faces?.[n - 1] ?? base : base;
}

/** Which face an instance is showing. */
export function faceOf(state: GameState, id: string): number {
  const base = baseDefOf(state, id);
  const shown = findPermanent(state, id)?.perm.animatedFrom ?? state.cardOf[id]!;
  return 1 + (base.faces ?? []).findIndex((f) => f.id === shown);
}

/** Show another face. */
export function setFace(state: GameState, id: string, n: number): void {
  const def = faceDef(baseDefOf(state, id), n);
  state.cardDefs[def.id] ??= def;
  const perm = findPermanent(state, id)?.perm;
  if (perm?.animatedFrom) {
    perm.animatedFrom = def.id;
    if (perm.animation) {
      const until = perm.lasting?.until;
      delete perm.lasting;
      animate(state, perm, perm.animation, perm.controller);
      if (until && perm.lasting) (perm.lasting as { until: typeof until }).until = until;
    }
  } else state.cardOf[id] = def.id;
}

/** The card is only itself once it leaves the stack or the battlefield. */
export function resetFace(state: GameState, id: string): void {
  const base = state.cardDefs[state.cardOf[id]!]?.faceOf;
  if (base) state.cardOf[id] = base;
}

/** Run `fn` with a permanent that left looking the way it last did. */
export function asItWas<T>(state: GameState, id: string | undefined, fn: () => T): T {
  const left = id && !findPermanent(state, id) ? state.left?.[id] : undefined;
  if (!id || !left || (!left.def && !state.cardDefs[left.card ?? ''])) return fn();
  const now = state.cardOf[id]!, derived = state.derived;
  if (left.card) state.cardOf[id] = left.card;
  if (left.def) state.derived = { ...derived, [id]: left.def };
  try {
    return fn();
  } finally {
    state.cardOf[id] = now;
    if (derived) state.derived = derived; else delete state.derived;
  }
}

// ---------------------------------------------------------------------------
// Casting and playing faces
// ---------------------------------------------------------------------------

/** A way to cast a card from where it is: which face, at which base cost. */
export interface CastWay { face?: number; def: CardDef; cost: string; graveyard?: boolean }

const castable = (def: CardDef): boolean => !!def.split || !!def.faces?.some((f) => f.castFrom);
/** Must the faces be looked at to know whether this can be cast? */
export const hasCastFaces = castable;

/** Every face `player` may cast from where the card is, before looking at timing and mana. */
export function castWays(state: GameState, player: PlayerId, id: string): CastWay[] {
  const def = defOf(state, id);
  const ps = state.players[player];
  const inGraveyard = ps.graveyard.includes(id);
  const inHand = ps.hand.includes(id);
  const source = playSource(state, player, id);
  const perm = inGraveyard || source ? undefined : ps.battlefield.find((x) => x.id === id);
  const out: CastWay[] = [];
  if (perm) {
    if (perm.marks?.prepared) baseDefOf(state, id).faces?.forEach((f, i) => { if (f.castFrom === 'prepared') out.push({ face: i + 1, def: f, cost: f.manaCost ?? '' }); });
    return out;
  }
  // From some places a card may be cast for nothing, or with mana of any type.
  const price = (cost: string): string => (source?.cost !== undefined ? source.cost : source?.free && !(source.zone === 'hand' && hasX(cost)) ? '' : source?.anyMana ? cost.replace(/\{(?!X|\d)[^}]+\}/g, '{1}') : cost);
  if (inGraveyard && def.cast?.flashback !== undefined) out.push({ def, cost: def.cast.flashback, graveyard: true });
  if (source && !def.split && !def.cardTypes.includes('land')) out.push({ def, cost: price(def.manaCost ?? '') });
  def.faces?.forEach((f, i) => {
    if (f.cardTypes.includes('land')) return;
    const cost = f.castCost ?? f.manaCost ?? '';
    if (f.castFrom === 'graveyard') { if (inGraveyard) out.push({ face: i + 1, def: f, cost, graveyard: true }); return; }
    const ok = f.castFrom === 'handOnly' ? inHand : f.castFrom === 'hand' && !!source && (source.only === undefined || source.only === i + 1);
    if (ok) out.push({ face: i + 1, def: f, cost: price(cost) });
  });
  return out;
}

/** May a spell with these characteristics be cast at this moment? */
export function timingAllows(state: GameState, player: PlayerId, def: CardDef): boolean {
  return isInstantSpeed(def) || (state.activePlayer === player && (state.step === 'main1' || state.step === 'main2') && state.stack.length === 0);
}

/** Permanents with a prepared spell, and graveyard cards with a face castable from there. */
export function otherCastable(state: GameState, player: PlayerId): string[] {
  const ps = state.players[player];
  return [
    ...ps.graveyard.filter((id) => { const d = defOf(state, id); return d.cast?.flashback === undefined && d.faces?.some((f) => f.castFrom === 'graveyard'); }),
    ...ps.battlefield.filter((x) => x.marks?.prepared).map((x) => x.id),
  ];
}

/** Faces of a card in hand that can be played as a land. */
export function landFaces(def: CardDef): number[] {
  const out = def.cardTypes.includes('land') ? [0] : [];
  def.faces?.forEach((f, i) => { if (f.castFrom === 'hand' && f.cardTypes.includes('land')) out.push(i + 1); });
  return out;
}

/** A prepared spell is a copy: a new object that stops existing when it leaves the stack. */
export function makePreparedCopy(state: GameState, permId: string, face: number): string {
  const def = faceDef(baseDefOf(state, permId), face);
  state.cardDefs[def.id] ??= def;
  const id = `k${state.nextInstance++}`;
  state.cardOf[id] = def.id;
  delete findPermanent(state, permId)!.perm.marks!.prepared;
  return id;
}

/** Put the card of a spell that is leaving the stack without becoming a permanent where it goes. */
export function leaveStack(state: GameState, item: StackItem, to: 'graveyard' | 'exile' | 'hand', events: GameEvent[], resolved = false): void {
  const def = defOf(state, item.card);
  rememberSpell(state, item);
  if (item.copy) return;
  restoreCard(state, item, item.controller, events);
  resetFace(state, item.card);
  // Cards go to their owner's zones.
  const owner = item.owner ?? item.controller;
  const ps = state.players[owner];
  if (resolved && to === 'graveyard' && item.used?.includes('Buyback')) to = 'hand';
  if (resolved && to === 'graveyard' && def.cast?.rebound && item.from === 'hand') {
    ps.exile.push(item.card);
    setAside(state, owner, item.card, 'rebound', events);
  } else if (resolved && def.after === 'adventure') {
    ps.exile.push(item.card);
    // It may be cast as the creature for as long as it stays exiled.
    (state.players[item.controller].playable ??= []).push({ id: item.card, until: 1e9, only: 0 });
  } else if (resolved && def.after === 'shuffle') {
    ps.library.push(item.card);
    shuffleLibrary(state, owner, events);
  } else {
    const pile = to === 'graveyard' ? graveyardOf(state, owner, item.card) : ps[to];
    pile.push(item.card);
    if (pile === ps.graveyard && !defOf(state, item.card).cardTypes.some((t) => t === 'instant' || t === 'sorcery')) bump(state, 'descended', owner);
  }
}

// ---------------------------------------------------------------------------
// Entering the battlefield
// ---------------------------------------------------------------------------

/** Settle which face a card enters with. */
export function chooseEnteringFace(state: GameState, id: string): void {
  const def = defOf(state, id);
  // A Room that was not cast enters with both doors locked.
  if (def.room && !def.faceOf) setFace(state, id, 4);
  if (def.entersDay || def.daybound) state.day ??= 'day';
  if (def.daybound === 'day' && state.day === 'night') setFace(state, id, 1);
}

/** Lore counters, prepared marks and doors of a permanent that has just entered. */
export function finishEntering(state: GameState, perm: Permanent, events: GameEvent[]): void {
  const def = defOf(state, perm.id);
  if (def.entersPrepared) perm.marks = { ...perm.marks, prepared: 1 };
  if (def.saga && !def.choose?.some((x) => x.c === 'readAhead')) addLore(state, perm, 1, events);
  if (def.faceOf && baseDefOf(state, perm.id).room) {
    const n = faceOf(state, perm.id);
    if (n < 3) events.push({ type: 'doorUnlocked', player: perm.controller, permanentId: perm.id, card: def.id, door: n });
  }
}

export function addLore(state: GameState, perm: Permanent, n: number, events: GameEvent[]): void {
  setCount(state, perm, 'lore', (perm.counters?.lore ?? 0) + n, events);
}

/** Change a counter (or class level) that chapters and stages depend on. */
export function setCount(state: GameState, perm: Permanent, name: string, to: number, events: GameEvent[]): void {
  const mark = MARKS.has(name);
  const from = (mark ? perm.marks : perm.counters)?.[name] ?? 0;
  const next = Math.max(0, to);
  if (mark) perm.marks = { ...perm.marks, [name]: next };
  else perm.counters = { ...perm.counters, [name]: next };
  syncStage(state, perm);
  if (name === 'lore' || name === 'classLevel') events.push({ type: 'countReached', player: perm.controller, permanentId: perm.id, card: defOf(state, perm.id).id, name, from, to: next });
}

/** These are designations rather than counters, so nothing that moves counters may touch them. */
const MARKS = new Set(['classLevel', 'solved', 'prepared']);

/** Classes, Cases and level-up creatures have different abilities at each stage. */
export function syncStage(state: GameState, perm: Permanent): void {
  const base = baseDefOf(state, perm.id);
  if (!base.stages) return;
  const { counter, at } = base.stages;
  const have = (MARKS.has(counter) ? perm.marks : perm.counters)?.[counter] ?? 0;
  const n = at.filter((x) => x <= have).length;
  if (n !== faceOf(state, perm.id)) setFace(state, perm.id, n);
}

// ---------------------------------------------------------------------------
// Transforming, day and night, doors
// ---------------------------------------------------------------------------

/** Turn a double-faced permanent over, or flip a flip card. */
export function transformPermanent(state: GameState, perm: Permanent, events: GameEvent[], byDaybound = false): void {
  const base = baseDefOf(state, perm.id);
  const at = faceOf(state, perm.id);
  if (base.flips) {
    if (at === 0) setFace(state, perm.id, 1);
    return;
  }
  // Permanents with daybound or nightbound only transform as day and night change.
  if (!base.transforms || (base.daybound && !byDaybound)) return;
  setFace(state, perm.id, at === 0 ? 1 : 0);
  perm.turned = (perm.turned ?? 0) + 1;
  const subtypes = defOf(state, perm.id).subtypes;
  if (perm.attachedTo && !subtypes.includes('Aura') && !subtypes.includes('Equipment')) {
    const host = findPermanent(state, perm.attachedTo)?.perm;
    if (host) host.attachments = host.attachments.filter((x) => x !== perm.id);
    delete perm.attachedTo;
  }
  events.push({ type: 'transformed', player: perm.controller, permanentId: perm.id, card: defOf(state, perm.id).id });
}

/** "Transform this" does nothing if it already transformed since the ability was put on the stack. */
export function mayTransformSelf(state: GameState, ctx: EffectCtx, perm: Permanent): boolean {
  return perm.id !== ctx.sourceId || ctx.turned === undefined || ctx.turned === (perm.turned ?? 0);
}

export function setDay(state: GameState, to: 'day' | 'night', events: GameEvent[]): void {
  const before = state.day;
  if (before === to) return;
  state.day = to;
  events.push({ type: 'dayChanged', to, ...(before ? { from: before } : {}) });
  for (const p of ['p1', 'p2'] as const) for (const perm of state.players[p].battlefield) {
    const { daybound } = defOf(state, perm.id);
    if (daybound && daybound !== to) transformPermanent(state, perm, events, true);
  }
}

/** Called as a turn begins, before the active player changes. */
export function passDayAndNight(state: GameState, events: GameEvent[]): void {
  const n = state.lastCast?.[state.activePlayer] ?? 0;
  if (state.day === 'day' && n === 0) setDay(state, 'night', events);
  else if (state.day === 'night' && n >= 2) setDay(state, 'day', events);
}

export function unlockDoor(state: GameState, perm: Permanent, door: 1 | 2, events: GameEvent[]): void {
  const at = faceOf(state, perm.id);
  if (!baseDefOf(state, perm.id).room || at === door || at === 3) return;
  setFace(state, perm.id, at === 4 ? door : 3);
  events.push({ type: 'doorUnlocked', player: perm.controller, permanentId: perm.id, card: defOf(state, perm.id).id, door, ...(at === 4 ? {} : { full: true }) });
}

/** "Exile this, then return it to the battlefield transformed." */
export function returnTransformed(state: GameState, id: string, player: PlayerId, events: GameEvent[]): void {
  const perm = findPermanent(state, id)?.perm;
  if (!perm) return;
  const moved = movePermToZone(state, id, 'exile', events, { reason: 'exile' });
  if (moved && !moved.wasToken) fromExileTransformed(state, id, player, events);
}

export function fromExileTransformed(state: GameState, id: string, player: PlayerId | undefined, events: GameEvent[]): void {
  const owner = (['p1', 'p2'] as const).find((p) => state.players[p].exile.includes(id));
  if (!owner || !defOf(state, id).transforms) return;
  const ps = state.players[owner];
  ps.exile.splice(ps.exile.indexOf(id), 1);
  setFace(state, id, 1);
  putCardOntoBattlefield(state, id, player ?? owner, { events, owner, reason: 'return' });
}

// ---------------------------------------------------------------------------
// Sagas
// ---------------------------------------------------------------------------

/** After the draw step, the active player's Sagas each get a lore counter. */
export function advanceSagas(state: GameState, events: GameEvent[]): void {
  for (const perm of [...state.players[state.activePlayer].battlefield]) if (defOf(state, perm.id).saga) addLore(state, perm, 1, events);
}

/** A Saga is sacrificed once its last chapter has finished. */
export function sacrificeFinishedSagas(state: GameState, events: GameEvent[]): boolean {
  let did = false;
  for (const p of ['p1', 'p2'] as const) for (const perm of [...state.players[p].battlefield]) {
    syncStage(state, perm);
    const last = defOf(state, perm.id).saga?.last;
    if (last === undefined || (perm.counters?.lore ?? 0) < last) continue;
    if (state.stack.some((x) => x.card === perm.id && x.chapter) || state.triggerQueue?.some((x) => x.source === perm.id && x.chapter)) continue;
    sacrificePermanent(state, perm, events);
    did = true;
  }
  return did;
}

// ---------------------------------------------------------------------------
// Odds and ends
// ---------------------------------------------------------------------------

export function multipartCond(state: GameState, c: Extract<Cond, { k: 'lastTurnSpells' | 'day' }>): boolean {
  if (c.k === 'day') return state.day === c.is;
  const a = state.lastCast?.p1 ?? 0, b = state.lastCast?.p2 ?? 0;
  return c.max !== undefined ? a + b <= c.max : Math.max(a, b) >= (c.min ?? 0);
}

/** Unlocking a door is a special action: it does not use the stack. */
export const isSpecialAction = (a: ActivatedAbility): boolean => a.effects[0]?.kind === 'unlock';

/** What may be exiled for craft: other permanents you control and cards in your graveyard. */
export function craftMaterials(state: GameState, player: PlayerId, q: string, self: string): string[] {
  return [
    ...permsMatching(state, q, player, self).filter((x) => x.controller === player && x.id !== self).map((x) => x.id),
    ...state.players[player].graveyard.filter((id) => cardInZoneMatches(defOf(state, id), parseQuery(q))),
  ];
}

/** Definition for a token copy of a card with several faces: its faces are tokens too. */
export function copyFaces(def: CardDef, id: string): Partial<CardDef> {
  return def.faces ? { faces: def.faces.map((f, i) => ({ ...f, id: `${id}#${i + 1}`, faceOf: id, isToken: true })) } : {};
}

/** Which face a token copy of a permanent shows. */
export function copiedFace(state: GameState, id: string): number {
  const base = baseDefOf(state, id);
  if (base.room) return 4;
  return base.stages || base.flips ? 0 : faceOf(state, id);
}
