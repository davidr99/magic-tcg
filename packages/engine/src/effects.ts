// Effect interpreter, pending choices, state-based actions and shared mutations.
import { damageStays, moreEntering, bindLimits, manaSwaps, swapMana, keywordEvent, topOnly, answerR2Choice, dredgeDraws, isR2Effect, noteFirstDraw, r2StateChecks, runR2Effect } from './r2-amounts.js';
import { uncoverGone } from './r2-steal.js';
import { answerWayChoice, discardCard, entered, isWayEffect, noteHit, restoreCard, runWayEffect, unattachedReturns } from './castways.js';
import type {
  Action, AfterEffect, Amt, CardDef, CardRef, Color, Color2, DamageKind, DelayedAt, Effect, EffectCtx, EffectTarget, GameEvent,
  GameState, Keyword, Payment, PendingChoice, PickAct, Permanent, PermanentEffectTarget, PlayerId, QueuedTrigger, StackItem, TargetKind, TokenAbilities, TokenExtras, ZoneEffect,
} from './types.js';
import {
  MAX_HAND_SIZE, canPayMana, cardInZoneMatches, cardNameOf, checkCond, defOf, effectivePower, effectiveToughness, evalAmt,
  findPermanent, findStackItem, hasKeyword, hasSubtype, infoAbout, isBasicLand, isQuery, isTokenId, keywordsOf, knownInfo, knownSpell, opponentOf,
  manaSources, parseQuery, permsMatching, planMana, sumStatic, reading,
} from './core.js';
import {
  chooseEnteringFace, copiedFace, copyFaces, finishEntering, fromExileTransformed, leaveStack, mayTransformSelf, resetFace, returnTransformed,
  setCount, setDay, setFace, transformPermanent, unlockDoor,
} from './multipart.js';
import { choiceValues, resolveEntry, withChoice } from './entry.js';
import { lastDef, nextStamp, refreshDerived } from './layers.js';
import {
  counterCount, damageAmount, drawAmount, enterChanges, graveyardInstead, graveyardOf, lifeGainAmount, lifeLossAmount, tokenCount,
  energyAmount,
} from './replace.js';
import { cantBeCountered, handLimit, hasRule, protectsFrom } from './rules.js';
import { nextRandom, shuffle } from './rng.js';
import { addNamedCounters, attackedBy, createEmblem, endAnimation, endEmblems, finishLegendRule, isWalker, loyaltyOf, markDamage, useShield } from './walkers.js';
import { bump, markMoment, noteFacts } from './turn-facts.js';
import { bindRefs, blockerOf, canSacrifice, endHeld, endTurnPhased, holdOver, hostPlayer, leaveCombat, playerProtected } from './r2-rules.js';
import { scaledEmblem } from './r2-costs.js';
import { applyMechanic, attachWherePossible, makeBearer, ringTempts, startEngines } from './r2-mechanics.js';
import { addTied, compleated, emptyPools, extraFromTap, manaChoice, manaTags, notePaid, setTied, watchesMana } from './r2-mana.js';
import { acting, addDone, noteDone, putCounters, spendCounter } from './amounts.js';
import { rebaseTargets } from './legal.js';
import { choosePayment } from './payment.js';
import { donePaying, fromPool, onlyPool, paysNow } from './by-hand.js';
import { applyAmountEffect, cumulativeUpkeep, finishAmountChoice, turnIncubator } from './amount-effects.js';
import { MORE_TOKENS } from './r2-tokens.js';
import { copyCounters, copySources, printedToken, ownerOf, r2TokenEffect, settleExcept } from './r2-tokens.js';
import { answerZoneChoice, copiedDef, isZoneEffect, needsEntryChoice, processEntering, rememberSpell, runZoneEffect } from './zones.js';

function emit(events: GameEvent[], e: GameEvent): void {
  events.push(e);
}

// ---------------------------------------------------------------------------
// Mana payment
// ---------------------------------------------------------------------------

export function payManaCost(state: GameState, player: PlayerId, cost: string, events: GameEvent[], exclude: readonly string[] = [], help?: 'convoke' | 'improvise' | 'waterbend'): boolean {
  const byHand = paysNow(player);
  const real = new Set(byHand ? [] : manaSources(state, player, exclude).map((x) => x.perm.id));
  const plan = byHand ? fromPool(player, true, () => planMana(state, player, cost, exclude, help)).out : choosePayment(state, player, cost, exclude, help);
  if (!plan) {
    if (byHand && !onlyPool(player) && canPayMana(state, player, cost, exclude, help)) throw new Error(`Tap for mana first: this costs ${cost}`);
    return false;
  }
  donePaying();
  const { sources } = plan;
  for (const id of sources) {
    const found = findPermanent(state, id);
    if (!found) continue;
    tapPerm(state, found.perm, events);
    if (real.has(id) && defOf(state, id).mana?.sacrifice) movePermToZone(state, id, 'graveyard', events, { reason: 'sacrifice' });
  }
  setPool(state, player, plan.pool);
  setTied(state, player, plan.tied ?? []);
  notePaid({ riders: plan.riders ?? [], kinds: plan.kinds ?? [], spent: plan.spent ?? '' });
  if (watchesMana(state)) for (const id of sources) if (real.has(id)) emit(events, { type: 'tappedForMana', player, permanentId: id });
  const helped = sources.filter((id) => !real.has(id)).length;
  emit(events, { type: 'manaPaid', player, cost, sources, ...(helped ? { helped } : {}) });
  return true;
}

/** Tap a permanent; abilities that watch for that only see a change. */
export function tapPerm(_state: GameState, perm: Permanent, events: GameEvent[]): void {
  if (perm.tapped) return;
  perm.tapped = true;
  emit(events, { type: 'tapped', player: perm.controller, permanentId: perm.id });
}

export function untapPerm(_state: GameState, perm: Permanent, events: GameEvent[]): void {
  // A stun counter comes off instead.
  if (!perm.tapped || spendCounter(perm, 'stun')) return;
  perm.tapped = false;
  emit(events, { type: 'untapped', player: perm.controller, permanentId: perm.id });
}

export function setPool(state: GameState, player: PlayerId, pool: Color2[]): void {
  if (pool.length) state.players[player].mana = pool;
  else delete state.players[player].mana;
}

// ---------------------------------------------------------------------------
// Drawing, life and damage
// ---------------------------------------------------------------------------

export function drawCards(state: GameState, player: PlayerId, count: number, events: GameEvent[], drawStep = false): string[] {
  const ps = state.players[player];
  count = drawAmount(state, player, count, drawStep);
  const drawn: string[] = [];
  for (let i = 0; i < count; i++) {
    if (ps.library.length === 0) {
      ps.deckOut = true;
      break;
    }
    const id = ps.library.shift()!;
    ps.hand.push(id);
    drawn.push(id);
  }
  // Events carry card definitions (not instance ids) so clients can name the cards the viewer drew;
  // redactEvents strips them for the opponent.
  noteFirstDraw(state, player, drawn);
  if (drawn.length > 0) emit(events, { type: 'cardsDrawn', player, cards: drawn.map((id) => state.cardOf[id] ?? id), count: drawn.length });
  return drawn;
}

export function gainLife(state: GameState, player: PlayerId, amount: number, events: GameEvent[]): void {
  if (amount <= 0) return;
  const ps = state.players[player];
  amount = lifeGainAmount(state, player, amount);
  if (amount < 0) loseLife(state, player, -amount, events);
  if (amount <= 0) return;
  ps.life += amount;
  emit(events, { type: 'lifeGained', player, amount, total: ps.life });
  // "Whenever you gain life" triggers.
  if (!state.pending && state.phase === 'play') {
    for (const perm of [...ps.battlefield]) {
      if (!findPermanent(state, perm.id)) continue;
      const def = defOf(state, perm.id);
      if (def.lifeGainTrigger?.length) {
        runEffects(state, { controller: player, sourceId: perm.id, targets: [] }, def.lifeGainTrigger, 'none', events);
        if (state.pending) break;
      }
    }
  }
}

export function loseLife(state: GameState, player: PlayerId, amount: number, events: GameEvent[]): void {
  if (amount > 0) amount = lifeLossAmount(state, player, amount);
  if (amount <= 0) return;
  const ps = state.players[player];
  ps.life -= amount;
  emit(events, { type: 'lifeLost', player, amount, total: ps.life });
}

/** All damage this source would deal is prevented. */
function harmless(state: GameState, sourceId: string | null): boolean {
  const src = sourceId ? findPermanent(state, sourceId)?.perm : undefined;
  return !!src && hasKeyword(state, src, 'harmless');
}

/** Deal damage to a permanent from a source (usually a creature, for lifelink/deathtouch). */
export function damagePermanent(
  state: GameState, perm: Permanent, amount: number, sourceId: string | null, controller: PlayerId | undefined,
  kind: DamageKind, events: GameEvent[], colors?: readonly Color[], by?: CardDef,
): void {
  if (amount <= 0 || (kind === 'combat' && state.turnFacts?.fog)) return;
  if (!findPermanent(state, perm.id)) return;
  const stoppable = !hasRule(state, 'p1', 'noPrevent');
  if (stoppable && (hasKeyword(state, perm, 'unharmed') || harmless(state, sourceId))) return;
  if (perm.prevent && stoppable) {
    const stop = Math.min(perm.prevent, amount);
    perm.prevent -= stop;
    amount -= stop;
    if (amount <= 0) return;
  }
  const src = sourceId ? findPermanent(state, sourceId)?.perm : undefined;
  // Damage from a source of a colour this has protection from is prevented.
  const origin = sourceId ? lastDef(state, sourceId) : by;
  const from = colors ?? (origin?.colors ?? []);
  if (stoppable && protectsFrom(keywordsOf(state, perm), from, origin)) return;
  amount = damageAmount(state, perm, amount, { ...(sourceId ? { id: sourceId } : {}), ...(origin ? { def: origin } : {}), ...(controller ? { controller } : {}) }, kind);
  if (amount <= 0 || (stoppable && useShield(state, perm))) return;
  const shrinks = src && (hasKeyword(state, src, 'infect') || hasKeyword(state, src, 'wither'));
  if (shrinks && isCreaturePerm(state, perm)) {
    acting.player = controller ?? src.controller;
    putCounters(state, perm, '-1', amount, events);
    if (isWalker(state, perm)) addNamedCounters(state, perm, 'loyalty', -amount);
  } else markDamage(state, perm, amount);
  if (src) {
    const kws = keywordsOf(state, src);
    if (kws.has('deathtouch')) perm.deathtouchDamage = true;
    src.dealt = true;
  }
  emit(events, { type: 'damageDealt', target: perm.id, source: sourceId, ...(!sourceId && by ? { card: by.id } : {}), amount, kind, ...(controller ? { controller } : {}) });
  if (src && controller) {
    const kws = keywordsOf(state, src);
    if (kws.has('lifelink') && amount > 0) gainLife(state, src.controller, amount, events);
  }
}

export function damagePlayer(
  state: GameState, target: PlayerId, amount: number, sourceId: string | null, controller: PlayerId | undefined,
  kind: DamageKind, events: GameEvent[], by?: CardDef,
): void {
  if (amount <= 0 || (kind === 'combat' && state.turnFacts?.fog)) return;
  if (harmless(state, sourceId) && !hasRule(state, target, 'noPrevent')) return;
  const shield = state.players[target].prevent;
  if (shield && !hasRule(state, target, 'noPrevent')) {
    const stop = Math.min(shield, amount);
    state.players[target].prevent = shield - stop;
    amount -= stop;
    if (amount <= 0) return;
  }
  const origin = sourceId ? lastDef(state, sourceId) : by;
  if (playerProtected(state, target, origin, controller) && !hasRule(state, target, 'noPrevent')) return;
  amount = damageAmount(state, target, amount, { ...(sourceId ? { id: sourceId } : {}), ...(origin ? { def: origin } : {}), ...(controller ? { controller } : {}) }, kind);
  if (amount <= 0) return;
  const src = sourceId ? findPermanent(state, sourceId)?.perm : undefined;
  if (src) src.dealt = true;
  const hurt = ((state.turnFacts ??= {}).damaged ??= []);
  if (!hurt.includes(target)) hurt.push(target);
  const toxic = src && kind === 'combat' ? defOf(state, src.id).toxic : undefined;
  if (toxic) state.players[target].poison = (state.players[target].poison ?? 0) + toxic;
  if (src && kind === 'combat') noteHit(state, src);
  if (src && kind === 'combat' && state.monarch === target) { state.monarch = src.controller; keywordEvent(events, src.controller, 'monarch'); }
  if (src && kind === 'combat' && state.initiative === target && src.controller !== target) (state.triggerQueue ??= []).push({ controller: src.controller, source: src.id, text: 'Take the initiative', targets: [], chosen: [], effects: [{ kind: 'initiative' }] });
  if (src && hasKeyword(state, src, 'infect')) state.players[target].poison = (state.players[target].poison ?? 0) + amount;
  else if (!hasRule(state, target, 'lifeLocked') && !hasRule(state, target, 'damageNoLoss')) state.players[target].life -= lifeLossAmount(state, target, amount);
  emit(events, { type: 'damageDealt', target, source: sourceId, ...(!sourceId && by ? { card: by.id } : {}), amount, kind, ...(controller ? { controller } : {}), ...(src && hasKeyword(state, src, 'infect') ? { poison: true } : {}) });
  if (src && controller) {
    const kws = keywordsOf(state, src);
    if (kws.has('lifelink')) gainLife(state, src.controller, amount, events);
  }
}

// ---------------------------------------------------------------------------
// Zone movement
// ---------------------------------------------------------------------------

export interface MoveResult {
  perm: Permanent;
  owner: PlayerId;
  controller: PlayerId;
  def: CardDef;
  wasToken: boolean;
  to: 'graveyard' | 'exile' | 'hand' | 'library';
}

/** Remove a permanent from the battlefield and send it to another zone. */
export function movePermToZone(
  state: GameState,
  permanentId: string,
  to: 'graveyard' | 'exile' | 'hand' | 'library' | 'battlefield',
  events: GameEvent[],
  opts: { reason?: string; toTop?: boolean; silent?: boolean } = {},
): MoveResult | null {
  const found = findPermanent(state, permanentId);
  if (!found) return null;
  const { perm, player } = found;
  const def = defOf(state, perm.id);
  if (perm.exileIfLeaves || (to === 'graveyard' && def.exileInstead)) to = 'exile';
  if (to === 'graveyard' && def.cardTypes.includes('creature') && (perm.exileIfDies || perm.counters?.finality || perm.modifiers?.some((x) => x.keywords?.includes('exileIfDies')))) to = 'exile';
  const instead = to === 'graveyard' ? graveyardInstead(state, perm) : undefined;
  if (instead) to = instead === 'exile' || instead === 'hand' ? instead : 'library';
  if (instead === 'libraryTop') opts = { ...opts, toTop: true };
  const ps = state.players[player];
  // Remember how it last existed, for "when this dies" and "that creature's power".
  const known: NonNullable<GameState['left']>[string] = { perm: { ...perm }, creature: def.cardTypes.includes('creature'), ...(state.derived?.[perm.id] ? { def } : {}), card: def.id, ...knownInfo(state, perm) };
  if (state.linked?.[perm.id]) {
    known.linked = state.linked[perm.id]!;
    delete state.linked[perm.id];
  }
  (state.left ??= {})[perm.id] = known;
  delete perm.lasting;
  endAnimation(state, perm);
  if (perm.copiedFrom) {
    state.cardOf[perm.id] = perm.copiedFrom;
    delete perm.copiedFrom;
  }
  resetFace(state, perm.id);
  if (to === 'graveyard' && def.cardTypes.includes('creature')) (state.turnFacts ??= {}).died = true;
  const idx = ps.battlefield.findIndex((x) => x.id === perm.id);
  if (idx >= 0) ps.battlefield.splice(idx, 1);
  // Detach this aura from its target.
  if (perm.attachedTo) {
    const target = findPermanent(state, perm.attachedTo)?.perm;
    if (target) target.attachments = target.attachments.filter((x) => x !== perm.id);
  }
  // Auras attached to this permanent become unattached (SBA sends them to the graveyard).
  for (const aid of perm.attachments) {
    const a = findPermanent(state, aid)?.perm;
    if (a) a.attachedTo = undefined;
  }
  const wasToken = !!perm.isToken || isTokenId(state, perm.id);
  const owner = perm.owner;
  const dest = to === 'battlefield' ? 'graveyard' : to;
  if (!wasToken) {
    if (dest === 'graveyard') state.players[owner].graveyard.push(perm.id);
    else if (dest === 'exile') state.players[owner].exile.push(perm.id);
    else if (dest === 'hand') state.players[owner].hand.push(perm.id);
    else if (dest === 'library') {
      if (opts.toTop) state.players[owner].library.unshift(perm.id);
      else state.players[owner].library.push(perm.id);
      if (instead === 'libraryShuffle') shuffleLibrary(state, owner, events);
    }
  }
  refreshDerived(state);
  restoreCard(state, { id: perm.id, ...(perm.trueCard ? { trueCard: perm.trueCard } : {}), ...(perm.faceDown ? { faceDown: perm.faceDown } : {}) }, perm.controller, events);
  if (!opts.silent) {
    emit(events, {
      type: 'permanentLeft', owner, controller: perm.controller, card: def.id, permanentId: perm.id,
      to: dest, token: wasToken, reason: opts.reason ?? 'effect',
    });
  }
  // "Exile ... until this leaves the battlefield": the cards return now.
  for (const id of perm.exiledUntilLeaves ?? []) {
    for (const p of ['p1', 'p2'] as const) {
      const at = state.players[p].exile.indexOf(id);
      if (at < 0) continue;
      state.players[p].exile.splice(at, 1);
      putCardOntoBattlefield(state, id, p, { events, reason: 'return' });
    }
  }
  for (const id of perm.handUntilLeaves ?? []) {
    const p = state.players.p1.exile.includes(id) ? 'p1' : state.players.p2.exile.includes(id) ? 'p2' : null;
    if (!p) continue;
    state.players[p].exile.splice(state.players[p].exile.indexOf(id), 1);
    state.players[p].hand.push(id);
    emit(events, { type: 'cardsMoved', player: p, cards: [state.cardOf[id]!], from: 'exile', to: 'hand', count: 1 });
  }
  return { perm, owner, controller: perm.controller, def, wasToken, to: dest };
}

/** Put a card instance from a non-battlefield zone onto the battlefield. */
export function putCardOntoBattlefield(
  state: GameState, instanceId: string, controller: PlayerId,
  opts: { tapped?: boolean; isTokenDef?: boolean; auraTarget?: string; events?: GameEvent[]; reason?: string; runEtb?: boolean; owner?: PlayerId; x?: number; kicked?: boolean; wasCast?: 'hand' | 'other'; decided?: boolean; used?: string[]; spent?: string; spentKinds?: string[]; from?: Permanent['from']; item?: StackItem; down?: { card: string } } = {},
): Permanent {
  chooseEnteringFace(state, instanceId);
  const def = defOf(state, instanceId);
  if (def.entersOpp) { opts = { ...opts, owner: opts.owner ?? controller }; controller = opponentOf(controller); }
  const events = opts.events ?? [];
  const perm: Permanent = {
    id: instanceId,
    owner: opts.owner ?? controller,
    controller,
    tapped: !!opts.tapped || !!def.entersTapped || !!def.entersPay || (!!def.entersTappedUnless && !checkCond(state, def.entersTappedUnless, { controller, sourceId: instanceId })),
    summoningSick: true,
    enteredTurn: state.turn,
    damage: 0,
    plus1Counters: 0,
    attachments: [],
    isToken: !!def.isToken,
    ...(opts.wasCast ? { wasCast: opts.wasCast } : {}),
    stamp: nextStamp(state),
    ...(opts.kicked ? { kicked: true } : {}), ...(opts.x !== undefined ? { x: opts.x } : {}),
    ...(opts.used ? { used: opts.used } : {}), ...(opts.spent ? { spent: opts.spent } : {}), ...(opts.spentKinds ? { spentKinds: opts.spentKinds } : {}), ...(opts.from ? { from: opts.from } : {}),
    ...(opts.down ? { trueCard: opts.down.card, faceDown: 'manifest' as const } : {}),
  };
  const how = { ...(opts.used ? { used: opts.used } : {}), ...(opts.spent ? { spent: opts.spent } : {}), ...(opts.spentKinds ? { spentKinds: opts.spentKinds } : {}), ...(opts.from ? { from: opts.from } : {}) };
  if (!opts.decided && !opts.auraTarget && needsEntryChoice(def)) {
    // What an Aura enchants or a Clone copies is decided first (see processEntering).
    const cast = { ...(opts.x !== undefined ? { x: opts.x } : {}), ...(opts.kicked ? { kicked: true } : {}), ...(opts.wasCast ? { wasCast: opts.wasCast } : {}), ...(opts.item ? { item: opts.item } : {}), ...how };
    (state.arriving ??= []).push({ card: instanceId, controller, owner: perm.owner, how: { ...(opts.tapped ? { tapped: true } : {}), ...(Object.keys(cast).length ? { cast } : {}) } });
    return perm;
  }
  const extra: [string, number][] = [];
  for (const c of [def.entersCounters, ...(def.moreCounters ?? [])]) {
    if (!c || !(c.if?.k === 'wasCast' ? (c.if.hand ? opts.wasCast === 'hand' : !!opts.wasCast) : checkCond(state, c.if, { controller, sourceId: instanceId, kicked: opts.kicked, used: [], spent: '', ...how }))) continue;
    const name = c.name ?? '+1';
    extra.push([name, putCounters(state, perm, name, c.count * evalAmt(state, c.per, { controller, sourceId: instanceId, x: opts.x ?? 0, used: [], spent: '', ...how }))]);
  }
  for (const w of opts.item?.entersWith ?? []) if (w.plus1) extra.push(['+1', putCounters(state, perm, '+1', w.plus1)]);
  if (def.loyalty !== undefined) perm.counters = { loyalty: counterCount(state, perm, def.loyalty - compleated(def, opts.used), true), ...perm.counters };
  enterChanges(state, perm);
  for (const what of def.choose ?? []) (state.entering ??= []).push({ perm: perm.id, what });
  if (opts.auraTarget === 'p1' || opts.auraTarget === 'p2') perm.attachedTo = opts.auraTarget;
  else if (opts.auraTarget) {
    const target = findPermanent(state, opts.auraTarget)?.perm;
    if (!target) return perm;
    perm.attachedTo = target.id;
    target.attachments.push(perm.id);
  }
  state.players[controller].battlefield.push(perm);
  if (opts.item) entered(state, perm, opts.item);
  refreshDerived(state);
  emit(events, { type: 'permanentEntered', player: controller, card: def.id, permanentId: perm.id, token: !!def.isToken, tapped: perm.tapped });
  for (const [name, count] of extra) if (count > 0) emit(events, { type: 'countersPut', player: controller, permanentId: perm.id, count, ...(name === '+1' ? {} : { name }), by: controller });
  if (opts.auraTarget) emit(events, { type: 'permanentAttached', card: def.id, permanentId: perm.id, target: opts.auraTarget });
  finishEntering(state, perm, events);
  if (def.cardTypes.includes('land') && opts.runEtb !== false) triggerLandfall(state, controller, perm.id, events);
  if (opts.runEtb !== false && def.etb?.length && !state.pending) {
    moreEntering(state, perm, def);
    runEffects(state, { controller, sourceId: perm.id, targets: [] }, def.etb, 'none', events);
  }
  return perm;
}

/** Create a token permanent on the battlefield. */
const tokenIds = (state: GameState): string[] => (['p1', 'p2'] as const).flatMap((p) => state.players[p].battlefield.filter((x) => x.isToken).map((x) => x.id));

/** Definition ids of tokens with other card types or supertypes than usual differ by this. */
const tokenKind = (spec: TokenExtras): string => (spec.types || spec.supers ? `${(spec.types ?? []).join('+')}/${(spec.supers ?? []).join('+')}:` : '');

export function createToken(
  state: GameState, controller: PlayerId, spec: { count: number; power: number; toughness: number; colors: Color[]; subtypes: string[]; name?: string; keywords?: Keyword[]; artifact?: boolean; enchantment?: boolean; noncreature?: boolean; land?: boolean; snow?: boolean; tapped?: boolean; attacking?: boolean; abilities?: TokenAbilities; text?: string; atEnd?: 'sacrifice' | 'exile'; endAt?: DelayedAt; legendary?: boolean } & TokenExtras,
  events: GameEvent[],
): void {
  const subtypeLabel = spec.subtypes.length ? spec.subtypes.join(' ') : spec.types ? '' : 'Creature';
  const artifact = !!spec.artifact;
  const defId = `token:${tokenKind(spec)}${artifact ? 'artifact:' : ''}${spec.enchantment ? 'enchantment:' : ''}${spec.noncreature ? 'noncreature:' : ''}${spec.land ? 'land:' : ''}${spec.snow ? 'snow:' : ''}${spec.name ?? subtypeLabel}:${spec.power}:${spec.toughness}:${spec.colors.join('')}:${(spec.keywords ?? []).join(',')}${spec.text ? `:${spec.text}` : ''}${spec.legendary ? ':legendary' : ''}${spec.abilities ? `:${spec.abilities.text}` : ''}`;
  if (!state.cardDefs[defId]) {
    const def: CardDef = {
      id: defId,
      name: spec.name ?? `${subtypeLabel} Token`,
      manaCost: null, manaValue: 0, colors: spec.colors,
      typeLine: `Token ${artifact ? 'Artifact ' : ''}Creature - ${subtypeLabel}`,
      cardTypes: ['creature', ...(artifact ? ['artifact' as const] : []), ...(spec.enchantment ? ['enchantment' as const] : [])], supertypes: spec.legendary ? ['legendary'] : [], subtypes: spec.subtypes,
      power: spec.power, toughness: spec.toughness,
      keywords: spec.keywords ?? [], oracleText: spec.text ?? '', isToken: true, tokenColors: spec.colors,
    };
    if (spec.legendary) def.supertypes = ['legendary'];
    if (spec.types || spec.supers) {
      const types = spec.types ?? def.cardTypes;
      const all = [...(spec.supers ?? []), ...def.supertypes.filter((x) => !spec.supers?.includes(x))];
      const cap = (x: string): string => x[0]!.toUpperCase() + x.slice(1);
      Object.assign(def, { cardTypes: types, supertypes: all, typeLine: `Token ${[...all, ...types].map(cap).join(' ')}${subtypeLabel ? ` - ${subtypeLabel}` : ''}` });
      if (!types.includes('creature') && !spec.subtypes.includes('Vehicle')) { delete def.power; delete def.toughness; }
    }
    if (spec.snow) def.supertypes = [...def.supertypes, 'snow'];
    if (spec.land) def.cardTypes = [...def.cardTypes, 'land'];
    if (spec.noncreature) {
      def.cardTypes = def.cardTypes.filter((x) => x !== 'creature');
      def.typeLine = `Token ${artifact ? 'Artifact ' : ''}${spec.land ? 'Land ' : ''}- ${spec.subtypes.join(' ')}`.replace(/ - $/, '');
      if (!spec.subtypes.includes('Vehicle')) { delete def.power; delete def.toughness; }
    }
    if (spec.abilities) {
      const { text, keywords, ...own } = spec.abilities;
      Object.assign(def, own, { oracleText: text ?? spec.text ?? '', keywords: [...new Set([...def.keywords, ...(keywords ?? [])])] });
    }
    state.cardDefs[defId] = def;
  }
  const count = tokenCount(state, controller, spec.count, state.cardDefs[defId]);
  for (let i = 0; i < count; i++) {
    const id = `k${state.nextInstance++}`;
    state.cardOf[id] = defId;
    const perm: Permanent = {
      id, owner: controller, controller, tapped: !!spec.tapped || !!state.cardDefs[defId]!.entersTapped, summoningSick: true, enteredTurn: state.turn,
      damage: 0, plus1Counters: 0, attachments: [], isToken: true, stamp: nextStamp(state),
    };
    enterChanges(state, perm);
    state.players[controller].battlefield.push(perm);
    if (spec.attacking && state.combat && state.activePlayer === controller && !state.combat.damageDone) state.combat.attackers.push(id);
    emit(events, { type: 'permanentEntered', player: controller, card: defId, permanentId: id, token: true, tapped: perm.tapped });
    emit(events, { type: 'tokenCreated', player: controller, permanentId: id, card: defId });
    if (spec.atEnd) (state.delayed ??= []).push({ controller, source: id, effects: [{ kind: spec.atEnd, target: 'self' }], targets: [], ...(spec.endAt ? { at: spec.endAt } : {}) });
  }
  refreshDerived(state);
}

type NamedToken = Extract<Effect, { kind: 'namedToken' }>['name'];
const NAMED_TOKENS: Record<Exclude<NamedToken, keyof typeof MORE_TOKENS>, Partial<CardDef>> = {
  Treasure: { oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.', mana: { colors: ['any'], sacrifice: true } },
  Food: { oracleText: '{2}, {T}, Sacrifice this artifact: You gain 3 life.', activated: [{ name: 'Gain 3 life', cost: { mana: '{2}', tap: true, sacrifice: true }, effects: [{ kind: 'gainLife', player: 'you', amount: 3 }] }] },
  Clue: { oracleText: '{2}, Sacrifice this artifact: Draw a card.', activated: [{ name: 'Draw a card', cost: { mana: '{2}', sacrifice: true }, effects: [{ kind: 'draw', player: 'you', count: 1 }] }] },
  Blood: { oracleText: '{1}, {T}, Discard a card, Sacrifice this artifact: Draw a card.', activated: [{ name: 'Draw a card', cost: { mana: '{1}', tap: true, sacrifice: true, discard: 1 }, effects: [{ kind: 'draw', player: 'you', count: 1 }] }] },
  Gold: { oracleText: 'Sacrifice this artifact: Add one mana of any color.', activated: (['W', 'U', 'B', 'R', 'G'] as const).map((c) => ({ name: `Add {${c}}`, cost: { sacrifice: true }, effects: [{ kind: 'addMana' as const, mana: [c] }] })) },
  Map: { oracleText: '{1}, {T}, Sacrifice this artifact: Target creature you control explores. Activate only as a sorcery.', activated: [{ name: 'Target creature you control explores', cost: { mana: '{1}', tap: true, sacrifice: true }, targets: ['q:{"t":["creature"],"ctl":"you"}'], effects: [{ kind: 'explore', target: 'chosen0' }], sorcery: true }] },
  Lander: { oracleText: '{2}, {T}, Sacrifice this artifact: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.', activated: [{ name: 'Search for a basic land', cost: { mana: '{2}', tap: true, sacrifice: true }, effects: [{ kind: 'search', q: 'q:{"sup":["basic"],"t":["land"]}', count: 1, to: 'battlefield', tapped: true }] }] },
  Junk: { oracleText: '{T}, Sacrifice this artifact: Exile the top card of your library. You may play that card this turn. Activate only as a sorcery.', activated: [{ name: 'Exile the top card of your library; you may play it this turn', cost: { tap: true, sacrifice: true }, effects: [{ kind: 'impulse', count: 1 }], sorcery: true }] },
  Mutagen: { oracleText: '{1}, {T}, Sacrifice this artifact: Put a +1/+1 counter on target creature. Activate only as a sorcery.', activated: [{ name: 'Put a +1/+1 counter on target creature', cost: { mana: '{1}', tap: true, sacrifice: true }, targets: ['q:{"t":["creature"]}'], effects: [{ kind: 'addCounters', target: 'chosen0', count: 1 }], sorcery: true }] },
};

/** Create Treasure, Food, Clue and similar tokens. */
export function createNamedToken(state: GameState, controller: PlayerId, name: NamedToken, count: number, tapped: boolean, events: GameEvent[]): void {
  const defId = `token:${name}`;
  state.cardDefs[defId] ??= {
    id: defId, name: `${name} Token`, manaCost: null, manaValue: 0, colors: [], typeLine: `Token Artifact - ${name}`, cardTypes: ['artifact'],
    supertypes: [], subtypes: [name], keywords: [], oracleText: '', isToken: true, tokenColors: [], ...{ ...MORE_TOKENS, ...NAMED_TOKENS }[name],
  };
  count = tokenCount(state, controller, count, state.cardDefs[defId]);
  for (let i = 0; i < count; i++) {
    const id = `k${state.nextInstance++}`;
    state.cardOf[id] = defId;
    const perm: Permanent = {
      id, owner: controller, controller, tapped, summoningSick: true, enteredTurn: state.turn, damage: 0, plus1Counters: 0, attachments: [], isToken: true, stamp: nextStamp(state),
    };
    enterChanges(state, perm);
    state.players[controller].battlefield.push(perm);
    emit(events, { type: 'permanentEntered', player: controller, card: defId, permanentId: id, token: true, tapped: perm.tapped });
    emit(events, { type: 'tokenCreated', player: controller, permanentId: id, card: defId });
  }
  refreshDerived(state);
}

function triggerLandfall(state: GameState, player: PlayerId, landId: string, events: GameEvent[]): void {
  if (state.phase !== 'play' || state.pending) return;
  for (const perm of [...state.players[player].battlefield]) {
    if (!findPermanent(state, perm.id)) continue;
    const def = defOf(state, perm.id);
    if (def.landfallTrigger?.length) {
      runEffects(state, { controller: player, sourceId: perm.id, targets: [] }, def.landfallTrigger, 'none', events);
      if (state.pending) break;
    }
  }
}

// ---------------------------------------------------------------------------
// Target resolution helpers
// ---------------------------------------------------------------------------

function targetAt(ctx: EffectCtx, idx: number): string | undefined {
  return ctx.targets[idx];
}

export function resolvePlayerTargets(state: GameState, ctx: EffectCtx, target: EffectTarget): PlayerId[] {
  const opp = opponentOf(ctx.controller);
  switch (target) {
    case 'you':
    case 'self':
      return [ctx.controller];
    case 'opponent':
    case 'eachOpponent':
      return [opp];
    case 'eachPlayer':
      // Turn order: the active player first.
      return [state.activePlayer, opponentOf(state.activePlayer)];
    case 'defender':
      return [opponentOf(state.activePlayer)];
    case 'triggerPlayer':
      return [ctx.subjectPlayer ?? ctx.controller];
    case 'each':
      return ctx.each ? [ctx.each] : [];
    case 'hostPlayer': { const p = hostPlayer(state, ctx.sourceId); return p ? [p] : []; }
    case 'otherThan0': return ctx.targets[0] === 'p1' ? ['p2'] : ctx.targets[0] === 'p2' ? ['p1'] : [];
    case 'controllerOf0':
    case 'controllerOf1':
    case 'controllerOfSubject': {
      const info = infoAbout(state, ctx, target === 'controllerOf0' ? ctx.targets[0] : target === 'controllerOf1' ? ctx.targets[1] : ctx.subject);
      if (info) return [info.controller];
      // "That player or that planeswalker's controller" when a player was chosen.
      const ref = target === 'controllerOf0' ? ctx.targets[0] : target === 'controllerOf1' ? ctx.targets[1] : undefined;
      if (ref === 'p1' || ref === 'p2') return [ref];
      // The controller of a spell, even one that has left the stack.
      const spell = ref ? state.stack.find((x) => x.id === ref) ?? Object.values(state.goneSpells ?? {}).find((x) => x.id === ref) : undefined;
      return spell ? [spell.controller] : [];
    }
    case 'ownerOf0':
    case 'ownerOf1':
    case 'ownerOfSubject': return ownerOf(state, target === 'ownerOfSubject' ? ctx.subject : ctx.targets[Number(target.slice(7))]);
    case 'chosen0':
    case 'chosen1':
    case 'chosen2':
    case 'chosen3':
    case 'chosen4':
    case 'chosen5':
    case 'chosen6':
    case 'chosen7': {
      const ref = targetAt(ctx, Number(target.slice(6)));
      return ref === 'p1' || ref === 'p2' ? [ref] : [];
    }
    default:
      return [];
  }
}

export function resolvePermanentTargets(state: GameState, ctx: EffectCtx, target: string): Permanent[] {
  const out: Permanent[] = [];
  const add = (id: string | undefined) => {
    if (!id) return;
    const p = findPermanent(state, id)?.perm;
    if (p && !out.includes(p)) out.push(p);
  };
  const all = (): Permanent[] => [...state.players.p1.battlefield, ...state.players.p2.battlefield];
  const opp = opponentOf(ctx.controller);
  switch (target) {
    case 'chosen0': add(targetAt(ctx, 0)); break;
    case 'chosen1': add(targetAt(ctx, 1)); break;
    case 'chosen2': case 'chosen3': case 'chosen4': case 'chosen5': case 'chosen6': case 'chosen7': add(targetAt(ctx, Number(target.slice(6)))); break;
    case 'self':
    case 'triggerCreature':
      add(ctx.sourceId);
      break;
    case 'allCreatures':
      for (const p of all()) if (isCreaturePerm(state, p)) out.push(p);
      break;
    case 'allOtherCreatures':
      for (const p of all()) if (isCreaturePerm(state, p) && p.id !== ctx.sourceId) out.push(p);
      break;
    case 'creaturesYouControl':
      for (const p of state.players[ctx.controller].battlefield) if (isCreaturePerm(state, p)) out.push(p);
      break;
    case 'otherCreaturesYouControl':
      for (const p of state.players[ctx.controller].battlefield) if (isCreaturePerm(state, p) && p.id !== ctx.sourceId) out.push(p);
      break;
    case 'opponentsCreatures':
      for (const p of state.players[opp].battlefield) if (isCreaturePerm(state, p)) out.push(p);
      break;
    case 'allArtifacts':
      for (const p of all()) if (defOf(state, p.id).cardTypes.includes('artifact')) out.push(p);
      break;
    case 'allEnchantments':
      for (const p of all()) if (defOf(state, p.id).cardTypes.includes('enchantment')) out.push(p);
      break;
    case 'allNonlandPermanents':
      for (const p of all()) if (!defOf(state, p.id).cardTypes.includes('land')) out.push(p);
      break;
    case 'subject': add(ctx.subject); break;
    case 'mem': for (const id of ctx.mem ?? []) add(id); break;
    case 'attachedTo': add(ctx.sourceId ? (findPermanent(state, ctx.sourceId)?.perm ?? state.left?.[ctx.sourceId]?.perm)?.attachedTo : undefined); break;
    default:
      if (target.startsWith('id:')) { add(target.slice(3)); break; }
      if (target.startsWith('worn:')) {
        const [, on, kinds] = target.split(':') as [string, string, string];
        const hosts = resolvePermanentTargets(state, ctx, on);
        const gone = hosts.length ? [] : [state.left?.[on === 'self' ? ctx.sourceId ?? '' : on === 'subject' ? ctx.subject ?? '' : targetAt(ctx, Number(on.slice(6))) ?? '']?.perm];
        for (const host of [...hosts, ...gone]) for (const id of host?.attachments ?? []) {
          const p = findPermanent(state, id)?.perm;
          if (p && kinds.split('+').some((k) => hasSubtype(defOf(state, id), k))) add(id);
        }
        break;
      }
      if (isQuery(target)) {
        target = bindRefs(target, ctx);
        // In a spell, "each other creature" is other than the ones it already spoke of.
        const from = ctx.sourceId ?? ctx.card;
        const spoken = parseQuery(target).oth && from && defOf(state, from).cardTypes.some((t) => t === 'instant' || t === 'sorcery') ? [...ctx.targets, ...(ctx.mem ?? [])] : [];
        out.push(...permsMatching(state, target, ctx.controller, ctx.sourceId).filter((p) => (!ctx.side || p.controller === ctx.side) && !spoken.includes(p.id)));
      }
      break;
  }
  return out;
}

const times = (state: GameState, ctx: EffectCtx, n: number, per: Amt | undefined): number => (per ? n * evalAmt(state, per, ctx) : n);

function isCreaturePerm(state: GameState, p: Permanent): boolean {
  return defOf(state, p.id).cardTypes.includes('creature');
}

function addPump(perm: Permanent, power: number, toughness: number, keywords: Keyword[] | undefined, sourceId?: string, until?: PlayerId, stamp?: number): void {
  if (!perm.modifiers) perm.modifiers = [];
  perm.modifiers.push({ power, toughness, ...(stamp ? { stamp } : {}), ...(keywords?.length ? { keywords } : {}), ...(until ? { expires: 'nextTurn' as const, by: until } : { expires: 'endOfTurn' as const }), ...(sourceId ? { sourceId } : {}) });
}

// ---------------------------------------------------------------------------
// Immediate effects
// ---------------------------------------------------------------------------

function applyImmediateEffect(
  state: GameState, ctx: EffectCtx, e: Exclude<Effect, { kind: 'discard' | 'scry' | 'searchLand' | 'may' | 'cond' | 'search' | 'dig' | 'edict' | 'handPick' | 'unless' | 'forPlayers' | 'asPlayer' | 'choose' | 'nameChoice' } | ZoneEffect>,
  events: GameEvent[], stackKind: DamageKind, remaining: Effect[] = [], after: AfterEffect = 'none',
): void {
  const opp = opponentOf(ctx.controller);
  if ('side' in e && e.side) {
    const side = resolvePlayerTargets(state, ctx, e.side)[0];
    if (!side) return;
    ctx = { ...ctx, side };
  }
  switch (e.kind) {
    case 'damage': {
      const amount = Math.max(0, times(state, ctx, e.amount, e.per));
      const source = (e.from === 'subject' ? ctx.subject : e.from?.startsWith('id:') ? e.from.slice(3) : e.from ? ctx.targets[Number(e.from.slice(6))] : ctx.sourceId) || null;
      const by = source ? lastDef(state, source) : ctx.card ? state.cardDefs[ctx.spellDef ?? ''] ?? defOf(state, ctx.card) : undefined;
      const toPerm = (p: Permanent): void => {
        const before = events.length;
        damagePermanent(state, p, amount, source, ctx.controller, stackKind, events, by?.colors ?? [], by);
        if (e.exile && events.slice(before).some((x) => x.type === 'damageDealt' && x.target === p.id)) addPump(p, 0, 0, ['exileIfDies']);
      };
      const toPlayer = (p: PlayerId): void => damagePlayer(state, p, amount, source, ctx.controller, stackKind, events, by);
      const t = e.target;
      if (t === 'chosen0' || t === 'chosen1' || t === 'chosen2' || t === 'chosen3' || t === 'chosen4' || t === 'chosen5' || t === 'chosen6' || t === 'chosen7') {
        const ref = targetAt(ctx, Number(t.slice(6)));
        if (ref === 'p1' || ref === 'p2') toPlayer(ref);
        else resolvePermanentTargets(state, ctx, t).forEach(toPerm);
      } else if (t === 'attacked' || t === 'subjectAttacked') {
        const at = attackedBy(state, t === 'attacked' ? ctx.sourceId : ctx.subject);
        const walker = at ? findPermanent(state, at)?.perm : undefined;
        if (at === 'p1' || at === 'p2') toPlayer(at);
        else if (walker) toPerm(walker);
      } else if (t === 'opponent' || t === 'eachOpponent' || t === 'eachPlayer' || t === 'you' || t === 'triggerPlayer' || t === 'controllerOf0' || t === 'controllerOf1' || t === 'controllerOfSubject' || t === 'defender' || t === 'hostPlayer') {
        resolvePlayerTargets(state, ctx, t).forEach(toPlayer);
      } else {
        resolvePermanentTargets(state, ctx, t === 'eachCreature' ? 'allCreatures' : t).forEach(toPerm);
      }
      break;
    }
    case 'destroy': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) {
        if (hasKeyword(state, perm, 'indestructible')) continue;
        if (useShield(state, perm)) continue;
        if (!perm.regen || e.noRegen) { addDone(ctx, 'destroyed', 1); addDone(ctx, perm.controller === ctx.controller ? 'destroyedYours' : 'destroyedTheirs', 1); (ctx.goneIds ??= []).push(perm.id); }
        perm.markedDestroyed = true;
        if (e.noRegen) delete perm.regen;
      }
      break;
    }
    case 'exile': {
      const perms = resolvePermanentTargets(state, ctx, e.target);
      for (const perm of perms) {
        if (e.controllerGainsLife) {
          const gain = effectivePower(state, perm);
          gainLife(state, perm.controller, gain, events);
        }
        const source = e.untilLeaves && ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm : undefined;
        // If the source already left, "until it leaves" has ended and nothing is exiled.
        if (e.untilLeaves && !source) continue;
        const moved = movePermToZone(state, perm.id, 'exile', events, { reason: 'exile' });
        if (source && moved && !moved.wasToken) (source.exiledUntilLeaves ??= []).push(perm.id);
      }
      break;
    }
    case 'returnToHand': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) {
        movePermToZone(state, perm.id, 'hand', events, { reason: 'returnToHand' });
      }
      break;
    }
    case 'pump': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) {
        addPump(perm, times(state, ctx, e.power, e.per), times(state, ctx, e.toughness, e.per), e.keywords, ctx.sourceId, e.duration === 'yourNextTurn' ? ctx.controller : undefined, e.keywords ? nextStamp(state) : undefined);
      }
      break;
    }
    case 'change': {
      const stamp = nextStamp(state);
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) (perm.changes ??= []).push({ stamp, st: { ...e.change, kind: 'change', to: 'self' } });
      refreshDerived(state);
      break;
    }
    case 'tap': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) {
        if (!e.keep) tapPerm(state, perm, events);
        if (e.stun) perm.stunned = true;
      }
      break;
    }
    case 'untap': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) untapPerm(state, perm, events);
      break;
    }
    case 'addCounters': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) putCounters(state, perm, '+1', times(state, ctx, e.count, e.per), events, true);
      break;
    }
    case 'fight': {
      const a = findPermanent(state, (e.a === 'self' ? ctx.sourceId : e.a === 'subject' ? ctx.subject : e.a === 'attachedTo' ? resolvePermanentTargets(state, ctx, 'attachedTo')[0]?.id : targetAt(ctx, e.a === 'chosen0' ? 0 : 1)) ?? '')?.perm;
      const b = findPermanent(state, (e.b === 'subject' ? ctx.subject : targetAt(ctx, e.b === 'chosen0' ? 0 : 1)) ?? '')?.perm;
      if (!a || !b || a.id === b.id) break;
      const pa = effectivePower(state, a);
      const pb = effectivePower(state, b);
      // Simultaneous damage; both powers were read before any was dealt. A creature with 0 power deals none.
      damagePermanent(state, a, pb, b.id, b.controller, 'fight', events);
      damagePermanent(state, b, pa, a.id, a.controller, 'fight', events);
      break;
    }
    case 'draw': {
      for (const p of resolvePlayerTargets(state, ctx, e.player)) drawCards(state, p, times(state, ctx, e.count, e.per), events);
      break;
    }
    case 'gainLife': {
      for (const p of resolvePlayerTargets(state, ctx, e.player)) gainLife(state, p, times(state, ctx, e.amount, e.per), events);
      break;
    }
    case 'loseLife': {
      for (const p of resolvePlayerTargets(state, ctx, e.player)) loseLife(state, p, times(state, ctx, e.amount, e.per), events);
      break;
    }
    case 'mill': {
      for (const p of resolvePlayerTargets(state, ctx, e.player)) {
        const ps = state.players[p];
        const n = Math.min(times(state, ctx, e.count, e.per), ps.library.length);
        const moved = ps.library.splice(0, n);
        for (const id of moved) (e.exile ? ps.exile : graveyardOf(state, p, id)).push(id);
        if (moved.length) emit(events, { type: 'cardsMoved', player: p, cards: moved.map((id) => state.cardOf[id] ?? id), from: 'library', to: e.exile || (moved.length > 0 && ps.exile.includes(moved[0]!)) ? 'exile' : 'graveyard', count: moved.length });
      }
      break;
    }
    case 'createTokens': {
      const firstToken = state.nextInstance;
      const had = e.note ? tokenIds(state) : [];
      const hosts = e.attachTo ? resolvePermanentTargets(state, ctx, e.attachTo) : [undefined];
      for (const host of hosts) for (const p of resolvePlayerTargets(state, ctx, e.forPlayer ?? 'you')) {
        const size = e.perPower ? evalAmt(state, e.perPower, ctx) : 1;
        const from = state.nextInstance;
        createToken(state, p, {
          ...e, power: e.sizes?.power ? evalAmt(state, e.sizes.power, ctx) : e.power * size, toughness: e.sizes?.toughness ? evalAmt(state, e.sizes.toughness, ctx) : e.toughness * size, count: times(state, ctx, e.count, e.per),
        }, events);
        if (host) for (const x of [...state.players[p].battlefield]) if (Number(x.id.slice(1)) >= from && x.isToken && x.id !== host.id) attachPermanent(state, x, host, events);
      if (e.hasteNow) hasteForTurn(state, firstToken);
      }
      if (e.attachSource) {
        // Living weapon and friends: the source is attached to the token just made.
        const me = ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm : undefined;
        const made = state.players[ctx.controller].battlefield.at(-1);
        if (me && made?.isToken) attachPermanent(state, me, made, events);
      }
      if (e.note) ctx.mem = [...(e.noteMore ? ctx.mem ?? [] : []), ...tokenIds(state).filter((id) => !had.includes(id))];
      break;
    }
    case 'counterSpell': {
      counterStackItem(state, stackRef(state, ctx, e.target), events, e.exile);
      break;
    }
    case 'counterUnlessPay': {
      const targetId = stackRef(state, ctx, e.target);
      const item = targetId ? findStackItem(state, targetId) : undefined;
      if (!item) break;
      const spellController = item.controller;
      const parsedCost = e.cost ?? `{${times(state, ctx, e.amount, e.per)}}`;
      if (!canPayMana(state, spellController, parsedCost)) {
        counterStackItem(state, targetId, events);
        break;
      }
      // Pause and ask the spell's controller whether to pay.
      requestChoice(state, events, {
        player: spellController, kind: 'yesNo', purpose: 'counterUnlessPay',
        prompt: `Pay ${parsedCost} to stop your ${item.kind === 'spell' ? cardNameOf(state, item.card) : 'ability'} from being countered?`,
        resume: {
          effect: { kind: 'counterUnlessPay', player: spellController, spellId: targetId!, amount: e.amount, cost: parsedCost },
          ctx, remaining, after,
        },
      });
      break;
    }
    case 'returnFromGraveyardToHand': {
      const id = ctx.targets[0];
      if (!id) break;
      const ps = state.players[ctx.controller];
      const idx = ps.graveyard.indexOf(id);
      if (idx < 0) break;
      ps.graveyard.splice(idx, 1);
      ps.hand.push(id);
      emit(events, { type: 'cardsMoved', player: ctx.controller, cards: [state.cardOf[id] ?? id], from: 'graveyard', to: 'hand', count: 1 });
      break;
    }
    case 'namedToken': {
      const had = e.note ? tokenIds(state) : [];
      for (const p of resolvePlayerTargets(state, ctx, e.forPlayer ?? 'you')) createNamedToken(state, p, e.name, times(state, ctx, e.count, e.per), !!e.tapped, events);
      if (e.note) ctx.mem = [...(e.noteMore ? ctx.mem ?? [] : []), ...tokenIds(state).filter((id) => !had.includes(id))];
      break;
    }
    case 'toLibrary': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) {
        movePermToZone(state, perm.id, 'library', events, { reason: 'library', toTop: !!e.top });
        if (e.shuffle) shuffleLibrary(state, perm.owner, events);
      }
      break;
    }
    case 'sacrifice': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) {
        if (perm.controller !== ctx.controller) continue;
        sacrificePermanent(state, perm, events);
      }
      break;
    }
    case 'fromGraveyard': {
      const id = e.target === 'self' ? ctx.sourceId : e.target === 'subject' ? ctx.subject : targetAt(ctx, Number(e.target.slice(6)));
      if (id) moveFromGraveyard(state, ctx, id, e, events);
      break;
    }
    case 'exileGraveyard': {
      for (const p of resolvePlayerTargets(state, ctx, e.player)) {
        const ps = state.players[p];
        // A resolving spell is not in the graveyard yet.
        const moved = ps.graveyard.filter((id) => id !== ctx.card);
        ps.graveyard = ps.graveyard.filter((id) => id === ctx.card);
        ps.exile.push(...moved);
        ctx.mem = [...moved];
        if (moved.length) emit(events, { type: 'cardsMoved', player: p, cards: moved.map((id) => state.cardOf[id] ?? id), from: 'graveyard', to: 'exile', count: moved.length });
      }
      break;
    }
    case 'attach': {
      const me = ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm : undefined;
      const to = resolvePermanentTargets(state, ctx, e.target)[0];
      if (me && to && to.id !== me.id) attachPermanent(state, me, to, events);
      break;
    }
    case 'gainControl': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) {
        if (perm.controller === ctx.controller) continue;
        const before = perm.controller;
        changeControl(state, perm, ctx.controller, events);
        if (e.untilEndOfTurn) perm.controlReturnsTo ??= before;
        else {
          delete perm.controlReturnsTo;
          if (perm.heldBy?.hold) delete perm.heldBy;
        }
      }
      break;
    }
    case 'giveAway':
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) {
        const to = e.to ? resolvePlayerTargets(state, ctx, e.to)[0] : opponentOf(ctx.controller);
        if (!to || perm.controller === to) continue;
        changeControl(state, perm, to, events);
        delete perm.controlReturnsTo;
      }
      break;
    case 'regenerate': {
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) perm.regen = (perm.regen ?? 0) + 1;
      break;
    }
    case 'addMana': {
      const n = e.per ? evalAmt(state, e.per, ctx) : 1;
      const src = ctx.sourceId && state.cardOf[ctx.sourceId] ? lastDef(state, ctx.sourceId) : undefined;
      const kinds = src && e.player === undefined ? manaTags(src) : undefined;
      const swaps = manaSwaps(state);
      const source = swaps.length && ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm : undefined;
      const tapped = source && defOf(state, source.id).activated?.some((a) => a.cost.tap && a.effects.some((x) => x.kind === 'addMana')) ? source : undefined;
      for (const p of e.player ? resolvePlayerTargets(state, ctx, e.player) : [ctx.controller]) {
        let made = Array.from({ length: n }, () => e.mana).flat();
        if (tapped) made = swapMana(state, swaps, tapped, made.map((c) => [c])).map((u) => (u[0] === 'any' ? 'C' : u[0]!));
        if (ctx.made && p === ctx.controller) ctx.made = [...ctx.made, ...made];
        // Mana with a restriction or a longer life is kept apart.
        if (e.only || e.rider || e.keep || kinds) addTied(state, p, made.map((c) => ({ c, ...(e.only ? { only: e.only } : {}), ...(e.rider ? { rider: e.rider } : {}), ...(e.keep ? { keep: true } : {}), ...(kinds ? { kinds } : {}), ...(ctx.sourceId ? { src: ctx.sourceId } : {}) })));
        else setPool(state, p, [...(state.players[p].mana ?? []), ...made]);
      }
      break;
    }
    case 'tapExtra': {
      const perm = findPermanent(state, ctx.sourceId ?? '')?.perm ?? state.left?.[ctx.sourceId ?? '']?.perm;
      if (!perm || !ctx.made?.length) break;
      const extra = extraFromTap(state, ctx.controller, perm, ctx.made);
      if (extra.length) setPool(state, ctx.controller, [...(state.players[ctx.controller].mana ?? []), ...extra]);
      if (watchesMana(state)) events.push({ type: 'tappedForMana', player: ctx.controller, permanentId: perm.id });
      break;
    }
    case 'doubleMana': {
      const ps = state.players[ctx.controller];
      const all = [...(ps.mana ?? []), ...(ps.tiedMana ?? []).flatMap((x) => x.c)];
      if (all.length) ps.mana = [...(ps.mana ?? []), ...all];
      break;
    }
    case 'emptyMana': for (const p of resolvePlayerTargets(state, ctx, e.player)) { delete state.players[p].mana; delete state.players[p].tiedMana; } break;
    case 'spellEnters': {
      const plus1 = (e.plus1 ?? 0) * (e.per ? evalAmt(state, e.per, ctx) : 1);
      const item = state.stack.find((x) => x.kind === 'spell' && x.card === ctx.subject);
      if (item) (item.entersWith ??= []).push({ ...(plus1 ? { plus1 } : {}), ...(e.keywords ? { keywords: e.keywords } : {}), ...(e.until ? { until: e.until } : {}) });
      break;
    }
    case 'noteResolved': {
      const tally = ((state.turnFacts ??= {}).tally ??= {});
      const key = `#resolved:${ctx.sourceId ?? ''}:${e.key}`;
      ctx.resolved = tally[key] = (tally[key] ?? 0) + 1;
      break;
    }
    case 'reflex':
      (state.triggerQueue ??= []).push({
        controller: ctx.controller, source: ctx.sourceId ?? ctx.card ?? '', text: e.text, targets: e.targets ?? [], chosen: [], effects: e.effects, ...(e.upTo ? { upTo: true } : {}),
        ...(ctx.subject ? { subject: ctx.subject } : {}), ...(ctx.subjectPlayer ? { subjectPlayer: ctx.subjectPlayer } : {}), ...(ctx.amount !== undefined ? { amount: ctx.amount } : {}), ...(ctx.mem?.length ? { mem: [...ctx.mem] } : {}), ...(ctx.paid ? { paid: ctx.paid } : {}),
      });
      break;
    case 'delay':
      // Combat damage and the end of combat are one step here: what is put off until then happens right after.
      if (e.at === 'endCombat' && state.step === 'endCombat') {
        (state.triggerQueue ??= []).push({
          controller: ctx.controller, source: ctx.sourceId ?? ctx.card ?? '', text: 'At end of combat', targets: [], chosen: [...ctx.targets], effects: e.effects,
          ...(ctx.subject ? { subject: ctx.subject } : {}), ...(ctx.subjectPlayer ? { subjectPlayer: ctx.subjectPlayer } : {}),
        });
        break;
      }
      (state.delayed ??= []).push({ controller: ctx.controller, source: ctx.sourceId ?? ctx.card ?? '', effects: e.fix ? JSON.parse(JSON.stringify(e.effects).replaceAll('{"n":"x"}', JSON.stringify({ n: 'const', v: evalAmt(state, e.fix, ctx) }))) as Effect[] : e.effects, targets: [...ctx.targets], ...(e.at ? { at: e.at } : {}), ...(e.at === 'nextTurnEnd' ? { turn: state.turn } : {}), ...(ctx.subject ? { subject: ctx.subject } : {}), ...(ctx.mem?.length ? { mem: [...ctx.mem] } : {}), ...(ctx.subjectPlayer ? { subjectPlayer: ctx.subjectPlayer } : {}) });
      break;
    case 'removeFromCombat':
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) leaveCombat(state, perm.id);
      break;
    case 'skipUntap':
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) perm.stunned = true;
      break;
    case 'cantBlockMe':
      if (ctx.sourceId) for (const perm of resolvePermanentTargets(state, ctx, e.target)) (perm.cantBlockIds ??= []).push(ctx.sourceId);
      break;
    case 'provoke':
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) perm.provokedBy = ctx.sourceId;
      break;
    case 'prevent': {
      const amount = times(state, ctx, e.amount, e.per);
      const t = e.target;
      const ref = t === 'chosen0' || t === 'chosen1' || t === 'chosen2' ? targetAt(ctx, Number(t.slice(6))) : t === 'you' ? ctx.controller : undefined;
      if (ref === 'p1' || ref === 'p2') state.players[ref].prevent = (state.players[ref].prevent ?? 0) + amount;
      else for (const perm of resolvePermanentTargets(state, ctx, t as PermanentEffectTarget)) perm.prevent = (perm.prevent ?? 0) + amount;
      break;
    }
    case 'named': {
      const n = times(state, ctx, e.count, e.per);
      for (const perm of resolvePermanentTargets(state, ctx, e.target ?? 'self')) {
        const d = defOf(state, perm.id);
        // Counters that chapters and levels watch.
        if (n > 0 && (e.name === 'lore' || (d.faces && !d.saga && e.name !== 'loyalty'))) {
          const put = counterCount(state, perm, n, true);
          setCount(state, perm, e.name, (perm.counters?.[e.name] ?? 0) + put, events);
          emit(events, { type: 'countersPut', player: perm.controller, permanentId: perm.id, count: put, name: e.name, by: ctx.controller });
        } else if (d.faces && !d.saga && e.name !== 'loyalty') setCount(state, perm, e.name, (perm.counters?.[e.name] ?? 0) + n, events);
        else putCounters(state, perm, e.name, n, events);
      }
      break;
    }
    case 'energy':
      gainEnergy(state, e.player ? opp : ctx.controller, times(state, ctx, e.count, e.per), events);
      break;
    case 'speed': case 'ringTempted': case 'saddle': case 'crewed': case 'attachThese': case 'unattach':
      applyMechanic(state, ctx, e, 'count' in e ? times(state, ctx, e.count, e.per) : 1, events);
      break;
    case 'animate':
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) animate(state, perm, e, ctx.controller);
      break;
    case 'copyToken': {
      // What is copied may be gone, or a card in another zone: "When this dies, create a token that's a copy of it."
      const from = e.printed ? [{ perm: undefined, card: printedToken(state, e.printed) }] : copySources(state, ctx, e.of);
      const who = e.forPlayer ? resolvePlayerTargets(state, ctx, e.forPlayer) : [ctx.controller];
      const spec = { ...e, count: times(state, ctx, e.count, e.per), ...(e.except ? { except: settleExcept(state, ctx, e.except) } : {}) };
      if (!e.noteMore) ctx.mem = [];
      for (const p of who) for (const { perm, card } of from) copyToken(state, ctx, p, perm, card, spec, events);
      break;
    }
    case 'extraTurn':
      (state.extraTurns ??= []).unshift(...resolvePlayerTargets(state, ctx, e.player ?? 'you'));
      break;
    case 'emblem': {
      const from = ctx.sourceId ?? ctx.card;
      for (const p of resolvePlayerTargets(state, ctx, e.player ?? 'you')) createEmblem(state, p, from ? defOf(state, from) : undefined, e.scale ? scaledEmblem(state, e, ctx) : ctx.x === undefined ? e : JSON.parse(JSON.stringify(e).replaceAll('{"n":"x"}', `{"n":"const","v":${ctx.x}}`)) as typeof e, events);
      break;
    }
    case 'loseGame': {
      const loser = resolvePlayerTargets(state, ctx, e.player)[0];
      if (loser) state.players[loser].lost = true;
      break;
    }
    case 'setLife':
      for (const p of resolvePlayerTargets(state, ctx, e.player)) {
        const diff = e.amount - state.players[p].life;
        if (diff > 0) gainLife(state, p, diff, events);
        else if (diff < 0) loseLife(state, p, -diff, events);
      }
      break;
    case 'monarch':
      state.monarch = ctx.controller;
      keywordEvent(events, ctx.controller, 'monarch');
      break;
    case 'impulse': {
      const ps = state.players[ctx.controller];
      const cards = ps.library.splice(0, e.count);
      ps.exile.push(...cards);
      const until = state.turn + (e.next ? (state.activePlayer === ctx.controller ? 2 : 1) : 0);
      (ps.playable ??= []).push(...cards.map((id) => ({ id, until })));
      if (cards.length) emit(events, { type: 'cardsMoved', player: ctx.controller, cards: cards.map((id) => state.cardOf[id] ?? id), from: 'library', to: 'exile', count: cards.length });
      break;
    }
    case 'fog':
      (state.turnFacts ??= {}).fog = true;
      break;
    case 'shuffle':
      for (const p of resolvePlayerTargets(state, ctx, e.player)) shuffleLibrary(state, p, events);
      break;
    case 'transform':
      for (const perm of resolvePermanentTargets(state, ctx, e.target)) if (!turnIncubator(state, perm) && mayTransformSelf(state, ctx, perm)) transformPermanent(state, perm, events);
      break;
    case 'flickerBack': {
      const id = ctx.sourceId;
      if (!id) break;
      const to = e.ownerControls ? findPermanent(state, id)?.perm.owner ?? ctx.controller : ctx.controller;
      if (e.fromExile) fromExileTransformed(state, id, undefined, events);
      else returnTransformed(state, id, to, events);
      break;
    }
    case 'setDay':
      setDay(state, e.to, events);
      break;
    case 'mark': {
      const me = ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm : undefined;
      if (me) setCount(state, me, e.name, e.to, events);
      break;
    }
    case 'unlock': {
      const me = ctx.sourceId ? findPermanent(state, ctx.sourceId)?.perm : undefined;
      if (me) unlockDoor(state, me, e.door, events);
      break;
    }
    case 'noop':
      break;
    default:
      applyAmountEffect(state, ctx, e, events, { remaining, after, stackKind });
      break;
  }
}

/** Haste for the turn, for tokens just created. */
function hasteForTurn(state: GameState, first: number): void {
  for (let i = first; i < state.nextInstance; i++) {
    const perm = findPermanent(state, `k${i}`)?.perm;
    if (perm) (perm.modifiers ??= []).push({ power: 0, toughness: 0, keywords: ['haste'], expires: 'endOfTurn' });
  }
}

export function shuffleLibrary(state: GameState, player: PlayerId, events: GameEvent[]): void {
  state.players[player].library = shuffle(state.players[player].library, state);
  emit(events, { type: 'libraryShuffled', player });
}

export function sacrificePermanent(state: GameState, perm: Permanent, events: GameEvent[]): void {
  if (!canSacrifice(state, perm)) return;
  const def = defOf(state, perm.id);
  const moved = movePermToZone(state, perm.id, 'graveyard', events, { reason: 'sacrifice' });
  if (moved?.to === 'graveyard' && def.cardTypes.includes('creature')) runDiesTrigger(state, moved.controller, perm.id, def, events);
}

/** Give a player energy counters, or take some away. */
function gainEnergy(state: GameState, player: PlayerId, n: number, events: GameEvent[]): void {
  const ps = state.players[player];
  if (n > 0) n = energyAmount(state, player, n);
  ps.energy = Math.max(0, (ps.energy ?? 0) + n);
  if (n > 0) emit(events, { type: 'energyGained', player, count: n });
}

export function attachPermanent(state: GameState, perm: Permanent, to: Permanent, events: GameEvent[]): void {
  const old = perm.attachedTo ? findPermanent(state, perm.attachedTo)?.perm : undefined;
  if (old) old.attachments = old.attachments.filter((x) => x !== perm.id);
  perm.attachedTo = to.id;
  perm.stamp = nextStamp(state);
  to.attachments.push(perm.id);
  refreshDerived(state);
  emit(events, { type: 'permanentAttached', card: defOf(state, perm.id).id, permanentId: perm.id, target: to.id });
}

export function changeControl(state: GameState, perm: Permanent, to: PlayerId, events: GameEvent[]): void {
  const from = state.players[perm.controller].battlefield;
  from.splice(from.indexOf(perm), 1);
  if (state.combat) {
    leaveCombat(state, perm.id);
  }
  perm.controller = to;
  delete perm.bearer;
  perm.summoningSick = true;
  state.players[to].battlefield.push(perm);
  refreshDerived(state);
  emit(events, { type: 'controlChanged', permanentId: perm.id, card: defOf(state, perm.id).id, player: to });
}

/** Turn a permanent into a creature (or bigger creature) until end of turn by swapping in a changed definition. */
export function animate(state: GameState, perm: Permanent, e: Extract<Effect, { kind: 'animate' }>, by: PlayerId): void {
  if (perm.animatedForGood && !e.lasting) return;
  const base = perm.lasting?.card ?? perm.animatedFrom ?? state.cardOf[perm.id]!;
  const def = state.cardDefs[base]!;
  const id = `${base}~${[e.power, e.toughness, e.keywords, e.subtypes, e.colors, e.artifact, e.lasting].map((x) => String(x ?? '')).join('~')}`;
  state.cardDefs[id] ??= {
    ...def, id, art: def.art ?? base,
    cardTypes: e.lasting ? ['creature' as const] : [...new Set([...def.cardTypes, 'creature' as const, ...(e.artifact ? ['artifact' as const] : [])])],
    power: e.power ?? def.power ?? 0, toughness: e.toughness ?? def.toughness ?? 0,
    keywords: [...new Set([...def.keywords, ...(e.keywords ?? [])])],
    subtypes: [...new Set([...def.subtypes, ...(e.subtypes ?? [])])],
    ...(e.colors ? { colors: e.colors } : {}),
    // A new base size replaces one the card defines for itself.
    ...(e.power !== undefined && def.static ? { static: def.static.filter((x) => !(x.kind === 'bonus' && x.cda)) } : {}),
  };
  state.cardOf[perm.id] = id;
  perm.animatedFrom ??= base;
  if (e.duration) perm.lasting = { card: id, until: e.duration === 'permanent' ? 'always' : by };
  if (def.faces || def.faceOf) perm.animation = e;
  if (e.lasting) perm.animatedForGood = true;
  perm.animatedAt = nextStamp(state);
  refreshDerived(state);
}

export function copyToken(state: GameState, ctx: EffectCtx, controller: PlayerId, of: Permanent | undefined, cardId: string, e: Extract<Effect, { kind: 'copyToken' }>, events: GameEvent[]): void {
  let def = state.cardDefs[of?.animatedFrom ?? cardId];
  if (!def) return;
  const face = of && (def.faces || def.faceOf) ? copiedFace(state, of.id) : 0;
  if (def.faceOf) def = state.cardDefs[def.faceOf]!;
  const id = copiedDef(state, def.id, e.except, true);
  const count = tokenCount(state, controller, e.count, state.cardDefs[id]);
  for (let i = 0; i < count; i++) {
    const inst = `k${state.nextInstance++}`;
    state.cardOf[inst] = id;
    if (face) setFace(state, inst, face);
    const perm = putCardOntoBattlefield(state, inst, controller, { events, tapped: e.tapped, reason: 'token' });
    (ctx.mem ??= []).push(inst);
    if (!findPermanent(state, inst)) {
      // It still has to be decided what this copy of an Aura or a Clone enchants or copies.
      state.arriving!.at(-1)!.how = { ...(e.tapped ? { tapped: true } : {}), ...(e.haste ? { haste: true } : {}), ...(e.attacking ? { attacking: true } : {}), ...(e.except?.counters ? { counters: e.except.counters } : {}) };
      continue;
    }
    if (e.except?.counters) putCounters(state, perm, '+1', e.except.counters, events);
    copyCounters(state, perm, e.except, true, events);
    if (e.attacking && state.combat && state.activePlayer === controller && !state.combat.damageDone) state.combat.attackers.push(inst);
    emit(events, { type: 'tokenCreated', player: controller, permanentId: perm.id, card: state.cardOf[inst]! });
    if (e.haste) (perm.modifiers ??= []).push({ power: 0, toughness: 0, keywords: ['haste'], expires: 'permanent' });
    if (e.exileAtEnd || e.atEnd) (state.delayed ??= []).push({ controller, source: perm.id, effects: [{ kind: e.atEnd ?? 'exile', target: 'self' }], targets: [] });
  }
}

function moveFromGraveyard(state: GameState, ctx: EffectCtx, id: string, e: Extract<Effect, { kind: 'fromGraveyard' }>, events: GameEvent[]): void {
  const owner = (['p1', 'p2'] as const).find((p) => state.players[p].graveyard.includes(id));
  if (!owner) return;
  const ps = state.players[owner];
  ps.graveyard.splice(ps.graveyard.indexOf(id), 1);
  const card = state.cardOf[id] ?? id;
  if (e.to === 'battlefield') {
    emit(events, { type: 'cardsMoved', player: owner, cards: [card], from: 'graveyard', to: 'battlefield', count: 1 });
    if (e.transformed && defOf(state, id).transforms) setFace(state, id, 1);
    const perm = putCardOntoBattlefield(state, id, e.ownerControls ? owner : ctx.controller, { events, owner, tapped: e.tapped });
    if (e.counters) putCounters(state, perm, '+1', e.counters, events, true);
    if (e.with) putCounters(state, perm, e.with.name, e.with.count, events);
    if (e.haste) (perm.modifiers ??= []).push({ power: 0, toughness: 0, keywords: ['haste'], expires: 'permanent' });
    if (e.exileIfLeaves) perm.exileIfLeaves = true;
    return;
  }
  if (e.to === 'hand') ps.hand.push(id);
  else if (e.to === 'exile') ps.exile.push(id);
  else if (e.to === 'libraryTop') ps.library.unshift(id);
  else ps.library.push(id);
  emit(events, { type: 'cardsMoved', player: owner, cards: [card], from: 'graveyard', to: e.to === 'hand' || e.to === 'exile' ? e.to : 'library', count: 1 });
}

export function counterStackItem(state: GameState, stackId: string | undefined, events: GameEvent[], exile = false): boolean {
  if (!stackId) return false;
  const idx = state.stack.findIndex((x) => x.id === stackId);
  if (idx < 0) return false;
  const item = state.stack[idx]!;
  if (item.uncounterable) return false;
  if (item.kind === 'spell' && (defOf(state, item.card).keywords.includes('uncounterable') || cantBeCountered(state, item.controller, defOf(state, item.card)))) return false;
  state.stack.splice(idx, 1);
  if (item.kind === 'spell') {
    const card = defOf(state, item.card).id;
    leaveStack(state, item, exile || item.flashback ? 'exile' : 'graveyard', events);
    emit(events, { type: 'spellCountered', player: item.controller, card, by: 'countermagic' });
  } else {
    emit(events, { type: 'spellCountered', player: item.controller, card: defOf(state, item.card).id, by: 'countermagic' });
  }
  return true;
}

/** The stack item an effect counters: a target, or the spell the event was about. */
function stackRef(state: GameState, ctx: EffectCtx, target: 'chosen0' | 'subject'): string | undefined {
  return target === 'chosen0' ? ctx.targets[0] : state.stack.find((x) => x.kind === 'spell' && x.card === ctx.subject)?.id;
}

// ---------------------------------------------------------------------------
// Choices and the effect loop
// ---------------------------------------------------------------------------

export function requestChoice(
  state: GameState, events: GameEvent[],
  opts: {
    player: PlayerId; kind: PendingChoice['kind']; purpose: string; prompt: string; zone?: PendingChoice['zone'];
    candidates?: CardRef[]; min?: number; max?: number; options?: string[]; aims?: PendingChoice['aims']; resume: PendingChoice['resume'];
  },
): void {
  const id = `c${state.nextChoiceId++}`;
  const pending: PendingChoice = {
    id, player: opts.player, kind: opts.kind, purpose: opts.purpose, prompt: opts.prompt,
    ...(opts.zone ? { zone: opts.zone } : {}), ...(opts.candidates ? { candidates: opts.candidates } : {}),
    ...(opts.min !== undefined ? { min: opts.min } : {}), ...(opts.max !== undefined ? { max: opts.max } : {}),
    ...(opts.options ? { options: opts.options } : {}), ...(opts.aims ? { aims: opts.aims } : {}), resume: opts.resume,
  };
  state.pending = pending;
  emit(events, { type: 'choiceRequested', player: opts.player, choiceId: id, purpose: opts.purpose });
}

export function refs(state: GameState, ids: string[]): CardRef[] {
  return ids.map((id) => ({ instanceId: id, cardId: state.cardOf[id] ?? '' }));
}

function handCandidates(state: GameState, player: PlayerId): CardRef[] {
  return state.players[player].hand.map((id) => ({ instanceId: id, cardId: state.cardOf[id] ?? '' }));
}

/**
 * Run a list of effects in order. Returns null if a pending choice interrupted
 * resolution, otherwise the `after` marker so the caller can finish the action.
 */
export function runEffects(
  state: GameState, ctx: EffectCtx, effects: Effect[], after: AfterEffect, events: GameEvent[], stackKind: DamageKind = 'spell',
): AfterEffect | null {
  if (!ctx.known) {
    ctx = { ...ctx, known: {} };
    for (const id of [...ctx.targets, ctx.sourceId, ctx.subject]) {
      const perm = id ? findPermanent(state, id)?.perm : undefined;
      if (perm) ctx.known![perm.id] = knownInfo(state, perm);
      const spell = id && !perm ? state.stack.find((x) => x.kind === 'spell' && (x.id === id || (id === ctx.subject && x.card === id))) : undefined;
      if (spell) ctx.known![id!] = knownSpell(state, spell);
    }
  }
  for (let i = 0; i < effects.length; i++) {
    if (state.phase === 'ended' || state.pending) return null;
    markMoment(events);
    noteFacts(state, events);
    acting.player = ctx.controller;
    const e = bindLimits(state, ctx, effects[i]!);
    const remaining = effects.slice(i + 1);
    if (isR2Effect(e)) {
      const at = events.length;
      const next = runR2Effect(state, ctx, e, remaining, after, events);
      noteDone(ctx, events, at);
      if (next === null) return null;
      if (next.length) return runEffects(state, ctx, [...next, ...remaining], after, events, stackKind);
      continue;
    }
    if (e.kind === 'draw') {
      const dredge = resolvePlayerTargets(state, ctx, e.player).map((p) => ({ p, ways: dredgeDraws(state, p, times(state, ctx, e.count, e.per)) }));
      if (dredge.some((x) => x.ways)) {
        const n = times(state, ctx, e.count, e.per);
        return runEffects(state, ctx, [...dredge.flatMap((x): Effect[] => x.ways ?? [{ kind: 'draw', player: x.p === ctx.controller ? 'you' : 'opponent', count: n }]), ...remaining], after, events, stackKind);
      }
    }
    if (isWayEffect(e)) {
      const next = runWayEffect(state, ctx, e, remaining, after, events);
      if (next === null) return null;
      if (next.length) return runEffects(state, ctx, [...next, ...remaining], after, events, stackKind);
      continue;
    }
    switch (e.kind) {
      case 'discard': {
        const players = resolvePlayerTargets(state, ctx, e.player);
        const player = players[0];
        if (!player) break;
        const hand = state.players[player].hand;
        if (players.length > 1) {
          const each = players.map((p): Effect => ({ ...e, player: p === ctx.controller ? 'you' : 'opponent' }));
          return runEffects(state, ctx, [...each, ...remaining], after, events, stackKind);
        }
        if (hand.length === 0) break;
        const n = Math.min(times(state, ctx, e.count, e.per), hand.length);
        if (n <= 0) break;
        if (e.random || n === hand.length) {
          { const at = events.length; randomDiscard(state, player, n, events); noteDone(ctx, events, at); }
          break;
        }
        requestChoice(state, events, {
          player, kind: 'cards', purpose: 'discard', prompt: `Discard ${n} card${n === 1 ? '' : 's'}.`, zone: 'hand',
          candidates: handCandidates(state, player), min: n, max: n,
          resume: { effect: { kind: 'discard', player, count: n }, ctx, remaining, after },
        });
        return null;
      }
      case 'scry': {
        const players = resolvePlayerTargets(state, ctx, e.player);
        const player = players[0];
        if (!player) break;
        const lib = state.players[player].library;
        const n = Math.min(times(state, ctx, e.count, e.per), lib.length);
        if (n <= 0) break;
        const candidates: CardRef[] = lib.slice(0, n).map((id) => ({ instanceId: id, cardId: state.cardOf[id] ?? '' }));
        requestChoice(state, events, {
          player, kind: 'cards', purpose: 'scry', zone: 'library',
          prompt: `${e.surveil ? 'Surveil' : 'Scry'} ${n}: choose any number of the top ${n} card${n === 1 ? '' : 's'} to put ${e.surveil ? 'into your graveyard' : 'on the bottom of your library'}.`,
          candidates, min: 0, max: n,
          resume: { effect: { kind: 'scry', player, count: n, ...(e.surveil ? { surveil: true } : {}) }, ctx, remaining, after },
        });
        return null;
      }
      case 'searchLand': {
        const player = ctx.controller;
        const lib = state.players[player].library;
        const lands = lib.filter((id) => isBasicLand(defOf(state, id)));
        if (lands.length === 0) {
          state.players[player].library = shuffle(lib, state);
          emit(events, { type: 'libraryShuffled', player });
          break;
        }
        const n = Math.min(e.count, lands.length);
        requestChoice(state, events, {
          player, kind: 'cards', purpose: 'search', zone: 'library',
          prompt: e.count > 1 ? `Search your library for up to ${n} basic land cards.` : 'Search your library for a basic land card.',
          candidates: lands.map((id) => ({ instanceId: id, cardId: state.cardOf[id] ?? '' })), min: n, max: n,
          resume: { effect: { kind: 'searchLand', player, count: n, tapped: e.tapped, ...(e.oneToHand ? { oneToHand: true } : {}) }, ctx, remaining, after },
        });
        return null;
      }
      case 'nameChoice': {
        const { values, options, prompt } = choiceValues(state, ctx.controller, e.what);
        if (values.length === 0) break;
        requestChoice(state, events, {
          player: ctx.controller, kind: 'option', purpose: 'entry', prompt, options,
          resume: { effect: { kind: 'entry', player: ctx.controller, what: e.what, values, effects: e.effects }, ctx, remaining, after },
        });
        return null;
      }
      case 'cond': {
        const branch = checkCond(state, e.if, ctx) ? e.effects : e.otherwise ?? [];
        return runEffects(state, ctx, [...branch, ...remaining], after, events, stackKind);
      }
      case 'may': {
        const player = e.who ? resolvePlayerTargets(state, ctx, e.who)[0] : ctx.controller;
        if (!player) break;
        if (e.cost && !canPayMana(state, player, e.cost)) {
          return runEffects(state, ctx, [...(e.otherwise ?? []), ...remaining], after, events, stackKind);
        }
        requestChoice(state, events, {
          player, kind: 'yesNo', purpose: 'may', prompt: e.prompt,
          resume: { effect: { kind: 'may', player, ...(e.cost ? { cost: e.cost } : {}), effects: e.effects, otherwise: e.otherwise ?? [] }, ctx, remaining, after },
        });
        return null;
      }
      case 'asPlayer':
        ctx = { ...ctx };
        if (e.player) ctx.subjectPlayer = e.player; else delete ctx.subjectPlayer;
        if (e.be) ctx.controller = e.be;
        break;
      case 'forPlayers': {
        const list = resolvePlayerTargets(state, ctx, e.who).flatMap((p): Effect[] => [{ kind: 'asPlayer', player: p, ...(e.act ? { be: p } : {}) }, ...e.effects]);
        return runEffects(state, ctx, [...list, { kind: 'asPlayer', ...(ctx.subjectPlayer ? { player: ctx.subjectPlayer } : {}), ...(e.act ? { be: ctx.controller } : {}) }, ...remaining], after, events, stackKind);
      }
      case 'manaChoice': {
        const next = manaChoice(state, ctx, e);
        return runEffects(state, ctx, [...next, ...remaining], after, events, stackKind);
      }
      case 'choose': {
        const player = resolvePlayerTargets(state, ctx, e.who ?? 'you')[0];
        if (!player) break;
        const usable = e.options.filter((o) => checkCond(state, o.if, ctx));
        if (usable.length <= 1) return runEffects(state, ctx, [...(usable[0]?.effects ?? []), ...remaining], after, events, stackKind);
        requestChoice(state, events, {
          player, kind: 'option', purpose: 'choose', prompt: e.prompt, options: usable.map((o) => o.text),
          resume: { effect: { kind: 'choose', player, options: usable.map((o) => o.effects) }, ctx, remaining, after },
        });
        return null;
      }
      case 'unless': {
        const player = resolvePlayerTargets(state, ctx, e.who)[0];
        if (!player) break;
        const pay = e.pay.energyPer ? { energy: evalAmt(state, e.pay.energyPer, ctx) } : e.pay;
        const ask = paymentChoice(state, ctx, player, pay);
        if (!ask) return runEffects(state, ctx, [...e.effects, ...remaining], after, events, stackKind);
        requestChoice(state, events, {
          player, ...ask, purpose: 'unless', prompt: `${e.prompt}${ask.kind === 'cards' ? ' (Choose none to decline.)' : ''}`,
          resume: { effect: { kind: 'unless', player, pay, effects: e.effects, then: e.then ?? [] }, ctx, remaining, after },
        });
        return null;
      }
      case 'search': {
        const player = e.who ? resolvePlayerTargets(state, ctx, e.who)[0] : ctx.controller;
        if (!player) break;
        const q = parseQuery(e.q);
        const found = state.players[player].library.filter((id) => cardInZoneMatches(defOf(state, id), q));
        if (found.length === 0) {
          shuffleLibrary(state, player, events);
          break;
        }
        const n = Math.min(e.count, found.length);
        requestChoice(state, events, {
          player, kind: 'cards', purpose: 'search', zone: 'library', prompt: `Search your library for ${n === 1 ? 'a matching card' : `up to ${n} matching cards`}.`,
          candidates: refs(state, found), min: 0, max: n,
          resume: { effect: { kind: 'search', player, to: e.to, ...(e.tapped ? { tapped: true } : {}) }, ctx, remaining, after },
        });
        return null;
      }
      case 'dig': {
        const player = ctx.controller;
        const top = state.players[player].library.slice(0, e.count);
        if (top.length === 0) break;
        const q = e.q ? parseQuery(e.q) : null;
        const ok = q ? top.filter((id) => cardInZoneMatches(defOf(state, id), q)) : top;
        const n = Math.min(e.take, ok.length);
        if (e.reveal === 'all') events.push({ type: 'revealed', player, cards: top.map((id) => state.cardOf[id]!), from: 'library' });
        requestChoice(state, events, {
          player, kind: 'cards', purpose: 'dig', zone: 'library',
          prompt: `You see ${top.map((id) => cardNameOf(state, id)).join(', ')}. ${n ? `Put ${e.optional ? 'up to ' : ''}${n} into your hand` : 'None can be taken'}; the rest go ${e.rest === 'top' ? 'back on top of your library' : e.rest === 'bottom' ? 'on the bottom of your library' : 'to your graveyard'}.`,
          candidates: refs(state, ok), min: e.optional ? 0 : n, max: n,
          resume: { effect: { kind: 'dig', player, count: top.length, rest: e.rest, ...(e.reveal === 'taken' ? { reveal: true } : {}) }, ctx, remaining, after },
        });
        return null;
      }
      case 'handPick': {
        const victim = resolvePlayerTargets(state, ctx, e.player)[0];
        if (!victim) break;
        const q = e.q ? parseQuery(e.q) : null;
        const ok = state.players[victim].hand.filter((id) => !q || cardInZoneMatches(defOf(state, id), q));
        if (ok.length === 0) break;
        requestChoice(state, events, {
          player: ctx.controller, kind: 'cards', purpose: 'handPick', zone: 'hand',
          prompt: `Your opponent holds ${state.players[victim].hand.map((id) => cardNameOf(state, id)).join(', ')}. Choose a card to ${e.exile ? 'exile' : 'discard'}.`,
          candidates: refs(state, ok), min: 1, max: 1,
          resume: { effect: { kind: 'handPick', player: ctx.controller, victim, ...(e.exile ? { exile: true } : {}) }, ctx, remaining, after },
        });
        return null;
      }
      case 'edict': {
        const players = resolvePlayerTargets(state, ctx, e.player);
        const player = players[0];
        if (!player) break;
        if (players.length > 1) remaining.unshift(...players.slice(1).map((p): Effect => ({ ...e, player: p === ctx.controller ? 'you' : 'opponent' })));
        const mine = topOnly(state, permsMatching(state, bindRefs(e.q, ctx), player, ctx.sourceId).filter((x) => (e.any || x.controller === player) && (e.act || canSacrifice(state, x))), e.top);
        const n = Math.min(times(state, ctx, e.count, e.per), mine.length);
        if (!e.act && (player === ctx.controller || e.note)) ctx.paid = [];
        if (e.note) ctx.noteAll = true;
        if (e.act === 'note') ctx.mem = [];
        ctx.host = e.act === 'attach' ? resolvePermanentTargets(state, ctx, e.host ?? 'self')[0]?.id : undefined;
        if (n <= 0 || (mine.length <= n && !e.upTo)) {
          { const at = events.length; for (const perm of n > 0 ? mine : []) actOnPick(state, ctx, perm, e.act, events); noteDone(ctx, events, at); }
          if (players.length > 1) return runEffects(state, ctx, remaining, after, events, stackKind);
          break;
        }
        requestChoice(state, events, {
          player, kind: 'cards', purpose: e.act ? 'pick' : 'sacrifice', zone: 'battlefield', prompt: pickPrompt(e.act, n, !!e.upTo),
          candidates: refs(state, mine.map((x) => x.id)), min: e.upTo ? 0 : n, max: n,
          resume: { effect: { kind: 'edict', player, count: n, ...(e.act ? { act: e.act } : {}) }, ctx, remaining, after },
        });
        return null;
      }
      default: {
        if (e.kind === 'ringTempts') return runEffects(state, ctx, [...ringTempts(state, ctx.controller, events), ...remaining], after, events, stackKind);
        if (e.kind === 'cumulative') return runEffects(state, ctx, [...cumulativeUpkeep(state, ctx, e), ...remaining], after, events, stackKind);
        const at = events.length;
        const more = r2TokenEffect(state, ctx, e, events);
        if (more) { if (more.length) return runEffects(state, ctx, [...more, ...remaining], after, events, stackKind); break; }
        if (isZoneEffect(e)) {
          const next = runZoneEffect(state, ctx, e, remaining, after, events);
          noteDone(ctx, events, at);
          if (state.pending) return null;
          if (next?.length) return runEffects(state, ctx, [...next, ...remaining], after, events, stackKind);
          break;
        }
        applyImmediateEffect(state, ctx, e, events, stackKind, remaining, after);
        noteDone(ctx, events, at);
        if (!state.pending && e.kind === 'proliferate') return runEffects(state, ctx, remaining, after, events, stackKind);
        if (state.pending) return null;
        break;
      }
    }
  }
  if (after === 'finishResolution') {
    // The caller (flow or action dispatcher) runs state-based actions and priority after it regains control.
    return 'finishResolution';
  }
  return after;
}

const PICK: Record<PickAct, [string, string]> = {
  hand: ['Return', ' to hand'], tap: ['Tap', ''], untap: ['Untap', ''], exile: ['Exile', ''], counter: ['Put a +1/+1 counter on', ''], destroy: ['Destroy', ''], bury: ['Destroy', ''],
  attach: ['Attach', ''], bearer: ['Choose as your Ring-bearer', ''], note: ['Choose', ''],
};

function pickPrompt(act: PickAct | undefined, n: number, upTo: boolean): string {
  const [verb, tail] = act ? PICK[act] : ['Sacrifice', ''];
  return `${verb} ${upTo ? 'up to ' : ''}${n} permanent${n === 1 ? '' : 's'}${tail}.`;
}

/** Sacrifice a permanent its controller picked, or do what the effect says instead. */
function actOnPick(state: GameState, ctx: EffectCtx, perm: Permanent, act: PickAct | undefined, events: GameEvent[]): void {
  switch (act) {
    case undefined:
      // "Sacrifice a creature. You gain life equal to that creature's toughness."
      if (perm.controller === ctx.controller || ctx.noteAll) ctx.paid = [perm.id];
      sacrificePermanent(state, perm, events);
      break;
    case 'hand': movePermToZone(state, perm.id, 'hand', events, { reason: 'returnToHand' }); break;
    case 'exile': movePermToZone(state, perm.id, 'exile', events, { reason: 'exile' }); break;
    case 'tap': tapPerm(state, perm, events); break;
    case 'untap': untapPerm(state, perm, events); break;
    case 'counter': putCounters(state, perm, '+1', 1, events); break;
    case 'bury': applyImmediateEffect(state, { ...ctx, targets: [perm.id] }, { kind: 'destroy', target: 'chosen0', noRegen: true }, events, 'ability'); break;
    case 'attach': attachWherePossible(state, perm, findPermanent(state, ctx.host ?? '')?.perm, events); break;
    case 'bearer': makeBearer(state, perm); break;
    case 'note': (ctx.mem ??= []).push(perm.id); break;
    case 'destroy': applyImmediateEffect(state, { ...ctx, targets: [perm.id] }, { kind: 'destroy', target: 'chosen0' }, events, 'ability'); break;
  }
}

/** How a payment is offered to the player, or null when they cannot make it. */
function paymentChoice(state: GameState, ctx: EffectCtx, player: PlayerId, pay: Payment): Pick<PendingChoice, 'kind' | 'zone' | 'candidates' | 'min' | 'max'> | null {
  const ps = state.players[player];
  const pick = (ids: string[], n: number, zone: PendingChoice['zone']) => (ids.length < n ? null : { kind: 'cards' as const, zone, candidates: refs(state, ids), min: 0, max: n });
  if (pay.with) {
    const { with: also, ...rest } = pay;
    return paymentChoice(state, ctx, player, also) ? paymentChoice(state, ctx, player, rest) : null;
  }
  if (pay.blight) return pick(state.players[player].battlefield.filter((x) => defOf(state, x.id).cardTypes.includes('creature')).map((x) => x.id), 1, 'battlefield');
  if (pay.mana !== undefined) return canPayMana(state, player, pay.mana, [], pay.waterbend ? 'waterbend' : undefined) ? { kind: 'yesNo' } : null;
  if (pay.life !== undefined) return ps.life >= pay.life ? { kind: 'yesNo' } : null;
  if (pay.energy !== undefined) return (ps.energy ?? 0) >= pay.energy ? { kind: 'yesNo' } : null;
  if (pay.sacSelf) return findPermanent(state, ctx.sourceId ?? '')?.perm.controller === player && canSacrifice(state, findPermanent(state, ctx.sourceId!)!.perm) ? { kind: 'yesNo' } : null;
  const perms = pay.sac ?? pay.bounce ?? pay.tap;
  if (perms) return pick(permsMatching(state, perms.q, player, ctx.sourceId).filter((x) => x.controller === player && !(pay.tap && x.tapped) && (!pay.sac || canSacrifice(state, x))).map((x) => x.id), perms.count, 'battlefield');
  const cards = pay.discard ?? pay.gy;
  if (!cards) return null;
  const q = cards.q ? parseQuery(cards.q) : null;
  const ids = (pay.discard ? ps.hand : ps.graveyard).filter((id) => !q || cardInZoneMatches(defOf(state, id), q));
  if (pay.discard?.random) return ids.length < cards.count ? null : { kind: 'yesNo' };
  return pick(ids, cards.count, pay.discard ? 'hand' : 'graveyard');
}

/** Make a payment; false when it was declined or fell through. */
function makePayment(state: GameState, ctx: EffectCtx, player: PlayerId, pay: Payment, yes: boolean, selected: string[], events: GameEvent[]): boolean {
  const ps = state.players[player];
  if (pay.with) {
    const { with: also, ...rest } = pay;
    if (!yes && selected.length === 0) return false;
    return makePayment(state, ctx, player, also, true, [], events) && makePayment(state, ctx, player, rest, yes, selected, events);
  }
  if (pay.blight) {
    const perm = selected[0] ? findPermanent(state, selected[0])?.perm : undefined;
    if (!perm) return false;
    putCounters(state, perm, '+1', -pay.blight, events, true);
    ctx.paid = [perm.id];
    return true;
  }
  const n = (pay.sac ?? pay.bounce ?? pay.tap ?? pay.gy ?? (pay.discard?.random ? undefined : pay.discard))?.count;
  if (n !== undefined) {
    if (selected.length === 0) return false;
    if (selected.length !== n) throw new Error(`Choose ${n}, or none to decline`);
    if (pay.discard) moveSelectedFromHandToGraveyard(state, player, selected, events);
    else if (pay.gy) {
      ps.graveyard = ps.graveyard.filter((id) => !selected.includes(id));
      ps.exile.push(...selected);
      emit(events, { type: 'cardsMoved', player, cards: selected.map((id) => state.cardOf[id] ?? id), from: 'graveyard', to: 'exile', count: n });
    } else for (const id of selected) {
      const perm = findPermanent(state, id)?.perm;
      if (perm) actOnPick(state, ctx, perm, pay.sac ? undefined : pay.bounce ? 'hand' : 'tap', events);
    }
    if (pay.sac) ctx.paid = [...selected];
    return true;
  }
  if (!yes) return false;
  if (pay.mana !== undefined) return payManaCost(state, player, pay.mana, events, [], pay.waterbend ? 'waterbend' : undefined);
  if (pay.life !== undefined) loseLife(state, player, pay.life, events);
  else if (pay.energy !== undefined) ps.energy = (ps.energy ?? 0) - pay.energy;
  else if (pay.discard) randomDiscard(state, player, pay.discard.count, events);
  else if (pay.sacSelf) {
    const me = findPermanent(state, ctx.sourceId ?? '')?.perm;
    if (!me) return false;
    sacrificePermanent(state, me, events);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Resolving pending choices
// ---------------------------------------------------------------------------

export function moveSelectedFromHandToGraveyard(state: GameState, player: PlayerId, selected: string[], events: GameEvent[]): void {
  for (const id of selected) discardCard(state, player, id, events);
}

/** Complete the currently pending choice. Throws an Error with a readable message on invalid input. */
export function completePendingEffect(state: GameState, action: Extract<Action, { type: 'resolveChoice' }>, events: GameEvent[]): AfterEffect | null {
  const pending = state.pending;
  if (!pending) throw new Error('There is no pending choice');
  if (action.choiceId !== pending.id) throw new Error('That choice is no longer pending');
  const resume = { ...pending.resume };
  const ctx = resume.ctx;
  const effect = resume.effect;
  const at = events.length;
  let more: Effect[] = [];

  if (pending.kind === 'cards') {
    const selected = action.selected ?? [];
    if (!Array.isArray(selected) || selected.some((x) => typeof x !== 'string')) throw new Error('Invalid selection');
    const unique = [...new Set(selected)];
    if (unique.length !== selected.length) throw new Error('A card can only be selected once');
    const min = pending.min ?? 0;
    const max = pending.max ?? (pending.candidates?.length ?? 0);
    if (selected.length < min || selected.length > max) throw new Error(`Select ${min === max ? min : `${min}-${max}`} card${max === 1 ? '' : 's'}`);
    const candidateIds = new Set((pending.candidates ?? []).map((c) => c.instanceId));
    if (selected.some((id) => !candidateIds.has(id))) throw new Error('Selected a card that is not a valid option');

    if (effect.kind === 'zone') more = answerZoneChoice(state, ctx, effect, { selected }, resume, events);
    else if (effect.kind === 'discard' || effect.kind === 'cleanupDiscard') {
      const ps = state.players[effect.player];
      // Selected cards must still be in hand.
      if (selected.some((id) => !ps.hand.includes(id))) throw new Error('Selected a card that is not in hand');
      moveSelectedFromHandToGraveyard(state, effect.player, selected, events);
    } else if (effect.kind === 'scry') {
      const ps = state.players[effect.player];
      const top = ps.library.slice(0, effect.count);
      const topSet = new Set(top);
      if (selected.some((id) => !topSet.has(id))) throw new Error('Selected a card that is not on top of your library');
      const rest = top.filter((id) => !selected.includes(id));
      // Keep selected order for the bottom, preserving top order otherwise.
      const bottom = selected.filter((id) => topSet.has(id));
      ps.library = [...rest, ...ps.library.slice(effect.count), ...(effect.surveil ? [] : bottom)];
      if (effect.surveil && bottom.length) {
        for (const id of bottom) graveyardOf(state, effect.player, id).push(id);
        emit(events, { type: 'cardsMoved', player: effect.player, cards: bottom.map((id) => state.cardOf[id] ?? id), from: 'library', to: 'graveyard', count: bottom.length });
      }
      emit(events, { type: 'scryed', player: effect.player, count: effect.count, ...(effect.surveil ? { surveil: true } : {}) });
    } else if (effect.kind === 'searchLand') {
      const ps = state.players[effect.player];
      // In order selected: first to battlefield (tapped), extras to hand when oneToHand.
      let first = true;
      for (const id of selected) {
        const idx = ps.library.indexOf(id);
        if (idx < 0) continue;
        ps.library.splice(idx, 1);
        if (effect.oneToHand && !first) {
          ps.hand.push(id);
          emit(events, { type: 'searched', player: effect.player, card: state.cardOf[id] ?? '', to: 'hand' });
        } else {
          const perm = putCardOntoBattlefield(state, id, effect.player, { tapped: effect.tapped, events, reason: 'search' });
          emit(events, { type: 'searched', player: effect.player, card: state.cardOf[id] ?? '', to: 'battlefield' });
          void perm;
        }
        first = false;
      }
      ps.library = shuffle(ps.library, state);
      emit(events, { type: 'libraryShuffled', player: effect.player });
    } else if (effect.kind === 'handPick') {
      const ps = state.players[effect.victim];
      if (!effect.exile) for (const id of selected) discardCard(state, effect.victim, id, events);
      else {
        ps.hand = ps.hand.filter((id) => !selected.includes(id));
        ps.exile.push(...selected);
        for (const id of selected) emit(events, { type: 'cardsMoved', player: effect.victim, cards: [state.cardOf[id] ?? id], from: 'hand', to: 'exile', count: 1 });
      }
    } else if (effect.kind === 'legendRule') {
      finishLegendRule(state, effect.ids, selected, events);
    } else if (effect.kind === 'edict') {
      for (const id of selected) {
        const perm = findPermanent(state, id)?.perm;
        if (perm) actOnPick(state, ctx, perm, effect.act, events);
      }
    } else if (effect.kind === 'unless') {
      resume.remaining = [...(makePayment(state, ctx, effect.player, effect.pay, false, selected, events) ? effect.then : effect.effects), ...resume.remaining];
    } else if (effect.kind === 'search') {
      const ps = state.players[effect.player];
      ps.library = ps.library.filter((id) => !selected.includes(id));
      for (const id of selected) {
        if (effect.to === 'hand') ps.hand.push(id);
        else if (effect.to === 'battlefield') putCardOntoBattlefield(state, id, effect.player, { tapped: effect.tapped, events, reason: 'search' });
        emit(events, { type: 'searched', player: effect.player, card: state.cardOf[id] ?? '', to: effect.to === 'battlefield' ? 'battlefield' : 'hand' });
      }
      shuffleLibrary(state, effect.player, events);
      if (effect.to === 'top') ps.library.unshift(...selected);
    } else if (effect.kind === 'dig') {
      if (effect.reveal && selected.length) events.push({ type: 'revealed', player: effect.player, cards: selected.map((id) => state.cardOf[id]!), from: 'library' });
      const ps = state.players[effect.player];
      const top = ps.library.splice(0, effect.count);
      const rest = top.filter((id) => !selected.includes(id));
      ps.hand.push(...selected);
      if (selected.length) emit(events, { type: 'cardsMoved', player: effect.player, cards: selected.map((id) => state.cardOf[id] ?? id), from: 'library', to: 'hand', count: selected.length });
      if (effect.rest === 'bottom') ps.library.push(...rest);
      else if (effect.rest === 'top') ps.library.unshift(...rest);
      else {
        for (const id of rest) graveyardOf(state, effect.player, id).push(id);
        if (rest.length) emit(events, { type: 'cardsMoved', player: effect.player, cards: rest.map((id) => state.cardOf[id] ?? id), from: 'library', to: 'graveyard', count: rest.length });
      }
    } else if (effect.kind === 'entry') {
      resolveEntry(state, effect, selected.length > 0, selected[0], events);
    } else if (effect.kind === 'mulliganBottom') {
      const ps = state.players[effect.player];
      for (const id of selected) {
        const idx = ps.hand.indexOf(id);
        if (idx < 0) continue;
        ps.hand.splice(idx, 1);
        ps.library.push(id);
      }
      if (selected.length) emit(events, { type: 'cardsMoved', player: effect.player, cards: selected.map((id) => state.cardOf[id] ?? id), from: 'hand', to: 'library', count: selected.length });
    }
  } else if (pending.kind === 'yesNo') {
    const yes = action.yes === true;
    if (action.yes !== undefined && typeof action.yes !== 'boolean') throw new Error('Invalid answer');
    if (effect.kind === 'zone') more = answerZoneChoice(state, ctx, effect, { yes }, resume, events);
    else if (effect.kind === 'counterUnlessPay') {
      if (yes && payManaCost(state, effect.player, effect.cost, events)) {
        // The spell's controller paid; the counterspell does nothing.
      } else {
        counterStackItem(state, effect.spellId, events);
      }
    } else if (effect.kind === 'may') {
      const did = yes && (!effect.cost || payManaCost(state, effect.player, effect.cost, events));
      resume.remaining = [...(did ? effect.effects : effect.otherwise), ...resume.remaining];
    } else if (effect.kind === 'unless') {
      resume.remaining = [...(makePayment(state, ctx, effect.player, effect.pay, yes, [], events) ? effect.then : effect.effects), ...resume.remaining];
    } else if (effect.kind === 'entry') resolveEntry(state, effect, yes, undefined, events);
  } else if (pending.kind === 'option') {
    const option = action.option;
    if (typeof option !== 'number' || !Number.isInteger(option) || option < 0 || option >= (pending.options?.length ?? 0)) {
      throw new Error('Choose one of the listed options');
    }
    const next = state.triggerQueue?.[0];
    if (effect.kind === 'choose') resume.remaining = [...effect.options[option]!, ...resume.remaining];
    else if (effect.kind === 'payX') { /* finished below */ } else if (next?.choose && effect.kind === 'triggerMode') pickTriggerMode(state, next, effect.indices[option]!);
    else if (effect.kind === 'entry') {
      if (effect.perm) resolveEntry(state, effect, true, effect.values[option], events);
      else resume.remaining = [...withChoice(effect, effect.values[option]!), ...resume.remaining];
    } else if (effect.kind === 'zone') more = answerZoneChoice(state, ctx, effect, { option }, resume, events);
    else if (next && effect.kind === 'triggerTarget') next.chosen.push(effect.ids[option]!);
    else if (next?.modes && effect.kind === 'triggerMode') {
      const picked = effect.indices[option]!;
      const mode = next.modes[picked]!;
      if (next.exert) {
        const me = findPermanent(state, next.source)?.perm;
        if (me && picked === 0) {
          me.stunned = true;
          emit(events, { type: 'exerted', player: me.controller, permanentId: me.id, card: defOf(state, me.id).id });
        }
        delete next.exert;
      }
      next.targets = mode.targets ?? [];
      next.effects = mode.effects;
      next.text = mode.text;
      delete next.modes;
    }
  }

  // A zone effect may have asked its next question, which then carries the remaining effects.
  const asked = state.pending !== pending;
  if (!asked) state.pending = null;
  resume.remaining = [...finishAmountChoice(state, pending, { selected: action.selected ?? [], yes: action.yes === true, option: action.option ?? 0 }, events), ...resume.remaining];
  noteDone(ctx, events, at);
  emit(events, { type: 'choiceResolved', player: pending.player, choiceId: pending.id });
  if (asked) return null;
  resume.remaining = [...more, ...resume.remaining];
  resume.remaining = [...answerWayChoice(state, ctx, effect, action, events), ...answerR2Choice(state, ctx, effect, action, events), ...resume.remaining];
  // Execute the rest of the interrupted effect list.
  if (resume.remaining.length === 0) return resume.after;
  return runEffects(state, ctx, resume.remaining, resume.after, events, 'spell');
}

/** One more mode of a trigger that lets you choose several; -1 ends the choosing. */
function pickTriggerMode(state: GameState, t: QueuedTrigger, index: number): void {
  const taken = (t.taken ??= []);
  if (index >= 0) taken.push(index);
  if (index >= 0 && taken.length < Math.min(t.choose!.max, t.modes!.length)) return;
  const targets: TargetKind[] = [];
  const effects: Effect[] = [];
  const text: string[] = [];
  for (const i of [...taken].sort((a, b) => a - b)) {
    const mode = t.modes![i]!;
    effects.push(...rebaseTargets(mode.effects, targets.length));
    targets.push(...(mode.targets ?? []));
    text.push(mode.text);
  }
  if (t.choose!.fresh) {
    const perm = findPermanent(state, t.source)?.perm;
    if (perm) (perm.usedModes ??= []).push(...taken);
  }
  t.targets = targets;
  t.effects = effects;
  t.text = text.join('; ');
  delete t.modes;
  delete t.choose;
  delete t.taken;
}

/** Build a legal resolveChoice action for a pending "yes/no" prompt (helper for tests/UI). */
export function yesNoAction(choiceId: string, yes: boolean): Action {
  return { type: 'resolveChoice', choiceId, yes };
}

// ---------------------------------------------------------------------------
// State-based actions
// ---------------------------------------------------------------------------

/** Umbra armour: if the creature would be destroyed, remove its damage and destroy an Aura on it instead. */
function saveWithArmor(state: GameState, perm: Permanent, tough: number, events: GameEvent[]): boolean {
  if (!perm.attachments.length || hasKeyword(state, perm, 'indestructible')) return false;
  if (!perm.markedDestroyed && perm.damage < tough && !(perm.deathtouchDamage && perm.damage > 0)) return false;
  const aura = perm.attachments.map((id) => findPermanent(state, id)?.perm).find((x) => x && hasKeyword(state, x, 'umbraArmor') && !hasKeyword(state, x, 'indestructible'));
  if (!aura) return false;
  perm.damage = 0;
  perm.deathtouchDamage = false;
  perm.markedDestroyed = false;
  movePermToZone(state, aura.id, 'graveyard', events, { reason: 'destroy' });
  return true;
}

/** Protection makes Auras fall off, except the protection an "it doesn't remove this Aura" Aura itself grants. */
function protectedFromAura(state: GameState, host: Permanent, aura: Permanent, def: CardDef): boolean {
  if (!protectsFrom(keywordsOf(state, host), def.colors, def)) return false;
  if (!def.keepsAura) return true;
  aura.attachedTo = undefined;
  const without = protectsFrom(keywordsOf(state, host), def.colors, def);
  aura.attachedTo = host.id;
  return without;
}

interface DiedInfo {
  cardId: string;
  controller: PlayerId;
  permId: string;
  def: CardDef;
}

/** Auras that say "you control enchanted creature": hand permanents over and back. */
function updateHeldPermanents(state: GameState, events: GameEvent[]): void {
  const all = [...state.players.p1.battlefield, ...state.players.p2.battlefield];
  for (const perm of all) {
    if (!perm.heldBy) continue;
    // The reasons someone controls it, newest first; the ones that have ended are taken out.
    for (let held: Permanent['heldBy'] | undefined = perm.heldBy, newer: Permanent['heldBy']; held; held = held.prev) {
      if (!holdOver(state, perm, held)) { newer = held; continue; }
      if (newer) {
        newer.from = held.from;
        if (held.prev) newer.prev = held.prev; else delete newer.prev;
        continue;
      }
      const { from, prev } = held;
      if (prev) perm.heldBy = prev; else delete perm.heldBy;
      if (perm.controlReturnsTo) perm.controlReturnsTo = from;
      else if (perm.controller !== from) changeControl(state, perm, from, events);
    }
  }
  for (const aura of all) {
    if (!aura.attachedTo || !defOf(state, aura.id).static?.some((x) => x.kind === 'control')) continue;
    const host = findPermanent(state, aura.attachedTo)?.perm;
    if (!host || host.controller === aura.controller) continue;
    let held = host.heldBy;
    while (held && held.aura !== aura.id) held = held.prev;
    if (held) continue;
    host.heldBy = { aura: aura.id, from: host.controller, ...(host.heldBy ? { prev: host.heldBy } : {}) };
    changeControl(state, host, aura.controller, events);
  }
}

export function checkStateBasedActions(state: GameState, events: GameEvent[]): void {
  refreshDerived(state);
  r2StateChecks(state);
  if (state.arriving && processEntering(state, events)) return;
  updateHeldPermanents(state, events);
  endHeld(state, events);
  if (state.phase !== 'play') return;
  startEngines(state, events);
  uncoverGone(state);
  let guard = 0;
  while (guard++ < 60 && state.phase === 'play') {
    markMoment(events);
    if (guard > 1) refreshDerived(state);
    // Something that stops being a creature is no longer attacking or blocking.
    if (state.combat) {
      const fights = (id: string): boolean => { const perm = findPermanent(state, id)?.perm; return !perm || isCreaturePerm(state, perm); };
      if (!state.combat.attackers.every(fights)) state.combat.attackers = state.combat.attackers.filter(fights);
      for (const id of Object.keys(state.combat.blocks)) if (!fights(blockerOf(id))) leaveCombat(state, blockerOf(id));
    }
    // Player loss conditions.
    const lost: PlayerId[] = [];
    for (const p of ['p1', 'p2'] as const) {
      if (hasRule(state, p, 'cantLose')) continue;
      if ((state.players[p].life <= 0 && !hasRule(state, p, 'zeroLife')) || state.players[p].deckOut || state.players[p].lost || (state.players[p].poison ?? 0) >= 10) lost.push(p);
    }
    if (lost.length > 0) {
      let winner: PlayerId;
      if (lost.length === 2) winner = opponentOf(state.activePlayer);
      else winner = opponentOf(lost[0]!);
      const reason = state.players[lost[0]!].deckOut && state.players[lost[0]!].life > 0 ? 'deckOut' : state.players[lost[0]!].lost ? 'effect' : 'life';
      endGame(state, winner, reason, events);
      return;
    }

    let changed = false;
    const died: DiedInfo[] = [];

    // Mostly nothing dies, which is quicker to find out in one look.
    const dying = reading(state, () => (['p1', 'p2'] as const).some((p) => state.players[p].battlefield.some((perm) => {
      const def = defOf(state, perm.id);
      if (perm.markedDestroyed || (def.cardTypes.includes('planeswalker') && loyaltyOf(state, perm) <= 0)) return true;
      if (!def.cardTypes.includes('creature')) return false;
      const tough = effectiveToughness(state, perm);
      return tough <= 0 || perm.damage >= tough || (!!perm.deathtouchDamage && perm.damage > 0);
    })));
    // Creatures with lethal damage, toughness 0, or destroyed effects — and any other
    // permanent (land, artifact, enchantment) marked by a destroy effect.
    for (const p of dying ? ['p1', 'p2'] as const : []) {
      for (const perm of [...state.players[p].battlefield]) {
        if (!findPermanent(state, perm.id)) continue;
        const def = defOf(state, perm.id);
        // Working out keywords is slow, and only something about to die needs it.
        const indestructible = (): boolean => hasKeyword(state, perm, 'indestructible');
        const destroyed = !!perm.markedDestroyed;
        const isCreature = def.cardTypes.includes('creature');
        if (def.cardTypes.includes('planeswalker') && loyaltyOf(state, perm) <= 0) {
          movePermToZone(state, perm.id, 'graveyard', events, { reason: 'loyalty' });
          changed = true;
          continue;
        }
        if (!isCreature) {
          if (destroyed) {
            if (indestructible()) {
              perm.markedDestroyed = false;
            } else {
              movePermToZone(state, perm.id, 'graveyard', events, { reason: 'destroy' });
              changed = true;
            }
          }
          continue;
        }
        const tough = effectiveToughness(state, perm);
        const lethalDamage = perm.damage >= tough || (tough <= 0 && perm.damage >= 0) || (!!perm.deathtouchDamage && perm.damage > 0);
        if (!lethalDamage && !destroyed) continue;
        if (tough > 0 && saveWithArmor(state, perm, tough, events)) { changed = true; continue; }
        if (tough > 0 && indestructible()) {
          if (destroyed) perm.markedDestroyed = false;
          continue;
        }
        if ((lethalDamage || destroyed) && tough > 0 && perm.regen && !hasKeyword(state, perm, 'cantRegen')) {
          // A regeneration shield replaces the destruction: tap it, heal it, remove it from combat.
          perm.regen--;
          tapPerm(state, perm, events);
          perm.damage = 0;
          perm.deathtouchDamage = false;
          perm.markedDestroyed = false;
          if (state.combat) {
            leaveCombat(state, perm.id);
          }
          emit(events, { type: 'regenerated', permanentId: perm.id, card: def.id, player: perm.controller });
          changed = true;
          continue;
        }
        if (lethalDamage || destroyed) {
          const reason: 'damage' | 'destroy' | 'toughness' = destroyed && !(perm.damage >= tough) ? 'destroy' : (tough <= 0 ? 'toughness' : 'damage');
          const moved = movePermToZone(state, perm.id, 'graveyard', events, { reason });
          if (moved) {
            if (moved.to === 'graveyard') emit(events, { type: 'creatureDestroyed', permanentId: perm.id, card: def.id, controller: perm.controller, reason });
            if (moved.to === 'graveyard' && def.dies?.length) died.push({ cardId: def.id, controller: perm.controller, permId: perm.id, def });
          }
          changed = true;
        }
      }
    }

    // Auras attached to nothing / to an illegal object go to the graveyard.
    for (const p of ['p1', 'p2'] as const) {
      for (const perm of [...state.players[p].battlefield]) {
        if (!findPermanent(state, perm.id)) continue;
        if (perm.trueCard && !perm.attachedTo && unattachedReturns(state, perm)) { changed = true; continue; }
        const def = defOf(state, perm.id);
        if (perm.attachedTo && def.subtypes.includes('Equipment')) {
          const on = findPermanent(state, perm.attachedTo)?.perm;
          if (!on || !isCreaturePerm(state, on) || protectsFrom(keywordsOf(state, on), def.colors, def)) {
            if (on) on.attachments = on.attachments.filter((x) => x !== perm.id);
            delete perm.attachedTo;
            if (perm.trueCard) unattachedReturns(state, perm);
          }
          continue;
        }
        const isAura = def.subtypes.some((s) => s.toLowerCase() === 'aura') || (def.cardTypes.includes('enchantment') && def.static?.some((s) => s.kind === 'attachedPump' || s.kind === 'attachedCantAttackOrBlock'));
        if (!isAura) continue;
        const host = perm.attachedTo ? findPermanent(state, perm.attachedTo)?.perm : undefined;
        if ((perm.attachedTo === 'p1' || perm.attachedTo === 'p2') && !playerProtected(state, perm.attachedTo, def, perm.controller)) continue;
        const valid = !!host && !protectedFromAura(state, host, perm, def);
        if (!valid) {
          if (host && perm.trueCard) host.attachments = host.attachments.filter((x) => x !== perm.id);
          if (unattachedReturns(state, perm)) { changed = true; continue; }
          movePermToZone(state, perm.id, 'graveyard', events, { reason: 'aura' });
          changed = true;
        }
      }
    }

    // Run dies triggers once after the board has settled for this pass.
    for (const d of died) {
      if (state.phase !== 'play' || state.pending) break;
      runDiesTrigger(state, d.controller, d.permId, d.def, events);
    }

    if (!changed) break;
    if (state.pending) break;
  }
}

/** Run a creature's "when this creature dies" trigger (after it has been put into a graveyard). */
export function runDiesTrigger(state: GameState, controller: PlayerId, permId: string, def: CardDef, events: GameEvent[]): void {
  if (!def.dies?.length || state.phase !== 'play' || state.pending) return;
  runEffects(state, { controller, sourceId: permId, targets: [] }, def.dies, 'none', events, 'ability');
}

export function endGame(state: GameState, winner: PlayerId, reason: GameState['endReason'], events: GameEvent[]): void {
  if (state.phase === 'ended') return;
  state.phase = 'ended';
  state.winner = winner;
  state.endReason = reason;
  state.priority = null;
  state.pending = null;
  emit(events, { type: 'gameEnded', winner, reason: reason ?? 'life' });
}

/** Ask a player who kept a mulligan hand to put `count` cards on the bottom of their library. */
export function requestMulliganBottom(state: GameState, player: PlayerId, count: number, events: GameEvent[]): void {
  requestChoice(state, events, {
    player, kind: 'cards', purpose: 'mulliganBottom', zone: 'hand',
    prompt: `London mulligan: put ${count} card${count === 1 ? '' : 's'} from your hand on the bottom of your library.`,
    candidates: handCandidates(state, player), min: count, max: count,
    resume: {
      effect: { kind: 'mulliganBottom', player, count },
      ctx: { controller: player, targets: [] }, remaining: [], after: 'finishMulligan',
    },
  });
}

/** Discard down to the maximum hand size at cleanup (returns true if a choice was created). */
export function cleanupDiscard(state: GameState, player: PlayerId, events: GameEvent[]): boolean {
  const hand = state.players[player].hand;
  const most = handLimit(state, player, MAX_HAND_SIZE);
  const excess = hand.length - most;
  if (excess <= 0 || sumStatic(state, player, 'noMaxHand') > 0) return false;
  const candidates = handCandidates(state, player);
  requestChoice(state, events, {
    player, kind: 'cards', purpose: 'cleanupDiscard', zone: 'hand',
    prompt: `Discard ${excess} card${excess === 1 ? '' : 's'} down to ${most}.`,
    candidates, min: excess, max: excess,
    resume: { effect: { kind: 'cleanupDiscard', player, count: excess }, ctx: { controller: player, targets: [] }, remaining: [], after: 'finishCleanup' },
  });
  return true;
}

/** Clear marked damage and temporary modifiers at end of turn. */
export function clearEndOfTurnEffects(state: GameState): void {
  state.left = {};
  if (state.turnFacts?.cast) state.lastCast = { ...state.turnFacts.cast };
  else delete state.lastCast;
  delete state.goneSpells;
  delete state.turnFacts;
  emptyPools(state, true);
  endEmblems(state, 'endOfTurn');
  endTurnPhased(state);
  for (const p of ['p1', 'p2'] as const) {
    delete state.players[p].prevent;
    for (const emblem of state.players[p].emblems ?? []) delete emblem.abilityUses;
    const playable = state.players[p].playable?.filter((x) => x.until > state.turn);
    if (playable?.length) state.players[p].playable = playable;
    else delete state.players[p].playable;
    for (const perm of [...state.players[p].battlefield]) {
      if (perm.controlReturnsTo) {
        const to = perm.controlReturnsTo;
        delete perm.controlReturnsTo;
        changeControl(state, perm, to, []);
      }
      delete perm.regen;
      delete perm.provokedBy;
      delete perm.cantBlockIds;
      delete perm.fought;
      delete perm.exileIfDies;
      delete perm.prevent;
      if (!perm.animatedForGood) endAnimation(state, perm);
      if (!damageStays(state, perm)) perm.damage = 0;
      perm.deathtouchDamage = false;
      perm.markedDestroyed = false;
      if (perm.modifiers?.length) {
        perm.modifiers = perm.modifiers.filter((m) => m.expires !== 'endOfTurn');
        if (perm.modifiers.length === 0) delete perm.modifiers;
      }
      if (perm.changes) {
        perm.changes = perm.changes.filter((c) => c.stays || c.held);
        if (!perm.changes.length) delete perm.changes;
      }
      delete perm.abilityUses;
    }
  }
}

/** Discard N cards at random (used by the computer / tests when a random discard is needed). */
export function randomDiscard(state: GameState, player: PlayerId, count: number, events: GameEvent[]): void {
  const ps = state.players[player];
  const n = Math.min(count, ps.hand.length);
  for (let i = 0; i < n; i++) {
    const idx = Math.floor(nextRandom(state) * ps.hand.length);
    discardCard(state, player, ps.hand[idx]!, events);
  }
}
