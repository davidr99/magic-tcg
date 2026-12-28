// Turn flow, priority, stack resolution, combat and state-based cleanup.
import { noteAttackers } from './r2-steal.js';
import { emptyPools } from './r2-mana.js';
import { castFacts, splitPaid } from './castways.js';
import type { GameEvent, GameState, Permanent, PlayerId, StackItem, Step, TargetKind } from './types.js';
import {
  canAttackNow, defOf, effectiveToughness, findPermanent, hasKeyword, isCreatureCard,
  isLegalTarget, keywordsOf, opponentOf, reading,
} from './core.js';
import {
  checkStateBasedActions, cleanupDiscard, clearEndOfTurnEffects, damagePermanent, damagePlayer, drawCards, endGame, loseLife,
  movePermToZone, payManaCost, putCardOntoBattlefield, runEffects, tapPerm, untapPerm, sacrificePermanent,
} from './effects.js';
import { combatPower } from './blocking.js';
import { askEntering } from './entry.js';
import { lastDef } from './layers.js';
import { graveyardOf } from './replace.js';
import { attackTax, hasRule } from './rules.js';
import { blockerBlockReason, hasInstantActions, hasPossibleBlockers, possibleAttackers, spellParts } from './legal.js';
import { advanceSagas, leaveStack, passDayAndNight, sacrificeFinishedSagas } from './multipart.js';
import { caresAbout, collectTriggers, flushTriggers, hasUpkeepTriggers } from './triggers.js';
import { applyLegendRule, endUntilNextTurn, isWalker } from './walkers.js';
import { bump, markMoment } from './turn-facts.js';
import { bindX, moreEntering, dredgeDraws, emptyPoolsBut } from './r2-amounts.js';
import { noteTurnEnd, bindRefs, payBlockTax, askBand, bandBlocks, blockerOf, divideBlockDamage, newTurnRules, nextPlayer, noteDuels, otherNextStep, spareVictim, staysTapped, untapChoices } from './r2-rules.js';

function emit(events: GameEvent[], e: GameEvent): void {
  events.push(e);
}

// ---------------------------------------------------------------------------
// Priority and step flow
// ---------------------------------------------------------------------------

/** True when the priority holder has nothing meaningful to decide and may be auto-passed. */
export function shouldAutoPass(state: GameState, p: PlayerId): boolean {
  return reading(state, () => shouldAutoPassNow(state, p));
}
function shouldAutoPassNow(state: GameState, p: PlayerId): boolean {
  if (state.phase !== 'play' || state.priority !== p) return false;
  const isActive = p === state.activePlayer;
  // Mana tapped for by hand would be lost with the step.
  if (state.floated?.length) return false;
  const instants = hasInstantActions(state, p);

  // The active player always chooses when to leave a main phase with an empty stack.
  if (isActive && state.stack.length === 0 && (state.step === 'main1' || state.step === 'main2')) return false;

  // Declaring attackers: the active player decides if any creature can attack.
  if (isActive && state.step === 'declareAttackers' && state.combat === null) {
    return !instants && possibleAttackers(state, p).length === 0;
  }
  // Declaring blockers: the defending player decides if any block is possible.
  if (!isActive && state.step === 'declareBlockers' && state.combat && !state.combat.blocksDeclared) {
    return !instants && !hasPossibleBlockers(state, p);
  }
  return !instants;
}

/** Apply one pass of priority for `p`, resolving the stack or advancing the step when both players pass. */
export function doPass(state: GameState, p: PlayerId, events: GameEvent[]): void {
  if (state.priority !== p) return;
  if (state.consecutivePasses === 0) {
    state.consecutivePasses = 1;
    state.priority = opponentOf(p);
    return;
  }
  state.consecutivePasses = 0;
  if (state.stack.length > 0) {
    resolveTopOfStack(state, events);
    return;
  }
  advanceStep(state, events);
}

/** Something has just entered, such as a card that came back from exile, and still needs a decision. */
const waitsToEnter = (state: GameState): boolean => !!state.entering?.length || !!state.arriving?.length;

/** Run state-based actions and auto-pass until input is needed or the game ends. */
export function settle(state: GameState, events: GameEvent[]): void {
  let guard = 0;
  while (guard++ < 500) {
    if (state.phase !== 'play' || state.pending) return;
    if (state.entering && askEntering(state, events)) return;
    checkStateBasedActions(state, events);
    collectTriggers(state, events);
    if (state.phase !== 'play' || state.pending) return;
    // Asked before anything else happens.
    if (waitsToEnter(state)) continue;
    if (applyLegendRule(state, events)) return;
    if (state.turnEnding) {
      delete state.turnEnding;
      delete state.triggerQueue;
      state.combat = null;
      state.step = 'end';
      cleanupStep(state, events);
      continue;
    }
    if (state.priority && flushTriggers(state, events)) continue;
    if (sacrificeFinishedSagas(state, events)) continue;
    if (state.step === 'combatDamage' && state.stack.length === 0) {
      resolveCombatDamage(state, events);
      if (state.phase !== 'play' || state.pending) return;
      if (betweenRounds(state)) continue;
      state.combat = null;
      state.step = 'endCombat';
      state.priority = state.activePlayer;
      state.consecutivePasses = 0;
      emit(events, { type: 'stepChanged', player: state.activePlayer, step: state.step, turn: state.turn });
      continue;
    }
    if (!state.priority) return;
    if (shouldAutoPass(state, state.priority)) {
      doPass(state, state.priority, events);
      continue;
    }
    return;
  }
}

export function advanceStep(state: GameState, events: GameEvent[]): void {
  if (state.phase !== 'play') return;
  const prev = state.step;
  const active = state.activePlayer;
  // Unspent mana empties as each step ends.
  emptyPoolsBut(state, prev, () => emptyPools(state));
  switch (prev) {
    case 'upkeep':
      drawAndBeginMain(state, events);
      return;
    case 'draw':
      beginMain(state, events);
      return;
    case 'main1':
      state.step = otherNextStep(state, prev, events) ?? 'beginCombat';
      break;
    case 'beginCombat':
      state.step = 'declareAttackers';
      state.combat = null;
      break;
    case 'declareAttackers': {
      if (!state.combat || state.combat.attackers.length === 0) {
        state.combat = null;
        state.step = 'endCombat';
      } else {
        state.step = 'declareBlockers';
      }
      break;
    }
    case 'declareBlockers': {
      if (state.combat?.attackers.length && !state.combat.blocksDeclared && caresAbout(state, 'unblocked', active)) {
        // Nothing was blocked: abilities that watch for that trigger before damage.
        performDeclareBlockers(state, opponentOf(active), {}, events);
        return;
      }
      if (!state.combat || state.combat.attackers.length === 0) {
        state.combat = null;
        state.step = 'endCombat';
      } else {
        state.step = 'combatDamage';
      }
      break;
    }
    case 'combatDamage':
      state.combat = null;
      state.step = 'endCombat';
      break;
    case 'endCombat':
      state.combat = null;
      state.step = otherNextStep(state, prev, events) ?? 'main2';
      break;
    case 'main2':
      state.step = otherNextStep(state, prev, events) ?? 'end';
      break;
    case 'end':
      cleanupStep(state, events);
      return;
    default:
      state.step = 'main1';
      break;
  }
  state.consecutivePasses = 0;
  emit(events, { type: 'stepChanged', player: active, step: state.step, turn: state.turn });
  if (state.step === 'combatDamage') {
    resolveCombatDamage(state, events);
    if (state.phase !== 'play' || state.pending || betweenRounds(state)) return;
    state.combat = null;
    state.step = 'endCombat';
    state.priority = active;
    state.consecutivePasses = 0;
    emit(events, { type: 'stepChanged', player: active, step: state.step, turn: state.turn });
    return;
  }
  if (state.step === 'declareBlockers') state.priority = opponentOf(active);
  else state.priority = active;
}

function cleanupStep(state: GameState, events: GameEvent[]): void {
  const active = state.activePlayer;
  emit(events, { type: 'turnEnded', player: active, turn: state.turn });
  for (const p of ['p1', 'p2'] as const) for (const perm of state.players[p].battlefield.filter((x) => x.brief)) sacrificePermanent(state, perm, events);
  if (cleanupDiscard(state, active, events)) {
    state.priority = null;
    return;
  }
  clearEndOfTurnEffects(state);
  beginNextTurn(state, events);
}

/** Called after a pending cleanup discard is completed. */
export function finishCleanup(state: GameState, events: GameEvent[]): void {
  clearEndOfTurnEffects(state);
  if (state.phase === 'play') beginNextTurn(state, events);
}

export function beginNextTurn(state: GameState, events: GameEvent[]): void {
  noteTurnEnd(state);
  state.turn++;
  if (state.turn > state.turnLimit) {
    emit(events, { type: 'turnLimitReached' });
    const p1 = state.players.p1, p2 = state.players.p2;
    let winner: PlayerId;
    if (p1.life !== p2.life) winner = p1.life > p2.life ? 'p1' : 'p2';
    else if (p1.library.length !== p2.library.length) winner = p1.library.length > p2.library.length ? 'p1' : 'p2';
    else winner = opponentOf(state.activePlayer);
    endGame(state, winner, 'turnLimit', events);
    return;
  }
  if (state.day) passDayAndNight(state, events);
  state.activePlayer = nextPlayer(state, events);
  newTurnRules(state);
  endUntilNextTurn(state, state.activePlayer);
  finishUntap(state, events);
}

/** The untap step, once its choices have been made, and what follows it. */
export function finishUntap(state: GameState, events: GameEvent[]): void {
  const p = state.activePlayer;
  const ps = state.players[p];
  state.step = 'upkeep';
  state.combat = null;
  state.priority = null;
  if (untapChoices(state, p, events)) return;
  const untapped: GameEvent[] = [];
  for (const perm of ps.battlefield) {
    if (staysTapped(state, perm.id)) { /* It stays as it is. */ }
    else if (perm.stunned) delete perm.stunned;
    else if (!hasKeyword(state, perm, 'doesntUntap')) untapPerm(state, perm, untapped);
    perm.summoningSick = false;
    delete perm.abilityUses;
  }
  for (const perm of state.players[opponentOf(p)].battlefield) {
    delete perm.abilityUses;
    if (perm.tapped && hasKeyword(state, perm, 'untapsEachTurn')) perm.tapped = false;
  }
  delete state.untapPlan;
  ps.landsPlayedThisTurn = 0;
  state.step = 'main1';
  state.combat = null;
  state.consecutivePasses = 0;
  state.priority = p;
  emit(events, { type: 'turnStarted', player: p, turn: state.turn });
  events.push(...untapped);
  // The upkeep step only stops the game when something triggers in it.
  if (hasUpkeepTriggers(state, p) && !hasRule(state, p, 'skipUpkeep')) {
    state.step = 'upkeep';
    emit(events, { type: 'stepChanged', player: p, step: 'upkeep', turn: state.turn });
    return;
  }
  drawAndBeginMain(state, events);
}

function drawAndBeginMain(state: GameState, events: GameEvent[]): void {
  const p = state.activePlayer;
  state.step = 'main1';
  state.consecutivePasses = 0;
  state.priority = p;
  // The first player skips their draw on turn 1.
  if (!(state.turn === 1 && p === state.firstPlayer) && !hasRule(state, p, 'skipDraw')) {
    const dredge = dredgeDraws(state, p, 1, true);
    if (dredge) {
      state.step = 'draw';
      emit(events, { type: 'stepChanged', player: p, step: 'draw', turn: state.turn });
      runEffects(state, { controller: p, targets: [] }, dredge, 'none', events);
      return;
    }
    drawCards(state, p, 1, events, true);
  }
  // The draw step only stops the game when something triggers in it.
  if (caresAbout(state, 'drawStep', p)) {
    state.step = 'draw';
    emit(events, { type: 'stepChanged', player: p, step: 'draw', turn: state.turn });
    return;
  }
  beginMain(state, events);
}

function beginMain(state: GameState, events: GameEvent[]): void {
  const p = state.activePlayer;
  state.step = 'main1';
  state.consecutivePasses = 0;
  state.priority = p;
  emit(events, { type: 'stepChanged', player: p, step: 'main1', turn: state.turn });
  advanceSagas(state, events);
}

// ---------------------------------------------------------------------------
// Stack resolution
// ---------------------------------------------------------------------------

/**
 * Re-check an item's targets as it resolves. Targets that are no longer legal (gone, or now
 * hexproof/shroud, or no longer matching the target restriction) are blanked so their effects do
 * nothing. `fizzled` is true when the item had targets and none of them is still legal.
 */
function recheckTargets(
  state: GameState, item: StackItem, kinds: readonly TargetKind[],
): { targets: string[]; fizzled: boolean } {
  const sourceId = item.kind === 'ability' ? item.card : undefined;
  const from = item.kind === 'ability' ? lastDef(state, item.card) : sourceId ? lastDef(state, sourceId) : defOf(state, item.card);
  const { colors } = from;
  let had = 0;
  let legal = 0;
  kinds = bindX(kinds, item.x) ?? kinds;
  const targets = item.targets.map((id, i) => {
    if (!id) return '';
    had++;
    const kind = kinds[i];
    if (!kind || isLegalTarget(state, item.controller, bindRefs(kind, { targets: item.targets, subject: item.subject, subjectPlayer: item.subjectPlayer, mem: item.mem, paid: item.paid }), id, sourceId, colors, from)) {
      legal++;
      return id;
    }
    return '';
  });
  return { targets, fizzled: had > 0 && legal === 0 };
}

export function resolveTopOfStack(state: GameState, events: GameEvent[]): void {
  const item = state.stack.pop();
  state.priority = state.activePlayer;
  state.consecutivePasses = 0;
  if (!item) return;
  const def = item.kind === 'spell' ? defOf(state, item.card) : lastDef(state, item.card);
  if (item.kind === 'spell') {
    const { kinds, effects } = spellParts(def, item.modes, splitPaid(def, item));
    const { targets, fizzled } = recheckTargets(state, item, kinds);
    const how = castFacts(item);
    const owner = item.owner ?? item.controller;
    const isPermanent = def.cardTypes.includes('creature') || def.cardTypes.includes('artifact') || def.cardTypes.includes('enchantment') || def.cardTypes.includes('planeswalker');
    const enter = { events, runEtb: false, wasCast: item.fromHand ? 'hand' as const : 'other' as const, owner, ...how, item };
    if (isPermanent) {
      const isAura = def.subtypes.some((s) => s.toLowerCase() === 'aura') || !!def.static?.some((s) => s.kind === 'attachedPump' || s.kind === 'attachedCantAttackOrBlock');
      if (isAura) {
        const targetId = targets[0];
        if (targetId === 'p1' || targetId === 'p2') {
          putCardOntoBattlefield(state, item.card, item.controller, { ...enter, auraTarget: targetId });
          emit(events, { type: 'spellResolved', player: item.controller, card: def.id });
          return;
        }
        const target = targetId ? findPermanent(state, targetId)?.perm : undefined;
        if (!target && item.used?.includes('Bestow')) {
          // Its target is gone: a bestowed card enters as a creature.
          if (item.trueCard) state.cardOf[item.card] = item.trueCard;
          putCardOntoBattlefield(state, item.card, item.controller, { ...enter, item: undefined });
          emit(events, { type: 'spellResolved', player: item.controller, card: defOf(state, item.card).id });
          return;
        }
        if (!target) {
          leaveStack(state, item, item.flashback ? 'exile' : 'graveyard', events);
          emit(events, { type: 'spellFizzled', player: item.controller, card: def.id });
          return;
        }
        putCardOntoBattlefield(state, item.card, item.controller, { ...enter, auraTarget: target.id });
        emit(events, { type: 'spellResolved', player: item.controller, card: def.id });
        return;
      }
      // A permanent spell only targets through its ETB trigger: the permanent always enters, and the
      // trigger simply skips any target that has become illegal.
      putCardOntoBattlefield(state, item.card, item.controller, enter);
      emit(events, { type: 'spellResolved', player: item.controller, card: def.id });
      if (def.etb?.length && !fizzled) {
        const here = findPermanent(state, item.card)?.perm;
        if (here) moreEntering(state, here, def);
        runEffects(state, { controller: item.controller, sourceId: item.card, stackItemId: item.id, targets, ...how }, def.etb, 'finishResolution', events, 'spell');
      }
      return;
    }
    // Instant / sorcery: the card goes to the graveyard as the spell finishes resolving. A spell
    // whose targets are all illegal does not resolve at all.
    leaveStack(state, item, item.flashback ? 'exile' : item.kicked && def.cast?.buyback && !fizzled ? 'hand' : 'graveyard', events, !fizzled);
    if (fizzled) {
      emit(events, { type: 'spellFizzled', player: item.controller, card: def.id });
      return;
    }
    emit(events, { type: 'spellResolved', player: item.controller, card: def.id });
    if (effects.length) {
      runEffects(state, { controller: item.controller, stackItemId: item.id, targets, card: item.card, ...(def.faceOf ? { spellDef: def.id } : {}), ...how }, effects, 'finishResolution', events, 'spell');
    }
    return;
  }
  // Triggered ability.
  if (item.effects) {
    const { targets, fizzled } = recheckTargets(state, item, item.targetKinds ?? []);
    if (fizzled) {
      emit(events, { type: 'spellFizzled', player: item.controller, card: def.id });
      return;
    }
    runEffects(state, {
      controller: item.controller, sourceId: item.card, stackItemId: item.id, targets, ...(item.subject ? { subject: item.subject } : {}),
      ...(item.subjectPlayer ? { subjectPlayer: item.subjectPlayer } : {}), ...(item.amount !== undefined ? { amount: item.amount } : {}), ...(item.x !== undefined ? { x: item.x } : {}),
      ...(item.x !== undefined ? { x: item.x } : {}), ...(item.turned !== undefined ? { turned: item.turned } : {}), ...(item.mem ? { mem: item.mem } : {}), ...(item.paid ? { paid: item.paid } : {}),
      ...(item.spell ? { spell: item.spell, ...castFacts(item.spell) } : {}),
    }, item.effects, 'finishResolution', events, 'ability');
    return;
  }
  // Activated ability.
  const ability = def.activated?.[item.abilityIndex ?? -1];
  if (ability) {
    const { targets, fizzled } = recheckTargets(state, item, ability.targets ?? []);
    if (fizzled) {
      emit(events, { type: 'spellFizzled', player: item.controller, card: def.id });
      return;
    }
    runEffects(state, { controller: item.controller, sourceId: item.card, stackItemId: item.id, targets, ...(item.x !== undefined ? { x: item.x } : {}), ...(item.paid ? { paid: item.paid } : {}) }, ability.effects, 'finishResolution', events, 'ability');
  }
}

// ---------------------------------------------------------------------------
// Declaring attackers and blockers (called by the action dispatcher)
// ---------------------------------------------------------------------------

export function performDeclareAttackers(state: GameState, player: PlayerId, attackers: string[], events: GameEvent[], at: Record<string, string> = {}): void {
  const walkers = Object.entries(at).filter(([, id]) => id !== 'p1' && id !== 'p2');
  const targets = walkers.length ? { targets: Object.fromEntries(walkers) } : {};
  const combat = { attackers: [...attackers], ...targets, blocks: {}, blocksDeclared: false, damageDone: false };
  state.combat = combat;
  const tax = attackTax(state, player, attackers.length, attackers);
  const life = attackTax(state, player, attackers.length, attackers, true);
  if (life > 0) loseLife(state, player, life, events);
  if (tax > 0) payManaCost(state, player, `{${tax}}`, events);
  for (const id of attackers) {
    const perm = findPermanent(state, id)?.perm;
    if (!perm) continue;
    if (!hasKeyword(state, perm, 'vigilance')) tapPerm(state, perm, events);
    perm.fought = 'attacked';
    perm.attackedTurn = state.turn;
  }
  bump(state, 'attackers', player, attackers.length);
  if (attackers.length) (state.turnFacts ??= {}).attacked = player;
  noteAttackers(state, attackers);
  emit(events, { type: 'attacked', player, attackers: [...attackers], ...targets });
  // Attack triggers are non-targeted and resolve immediately.
  for (const id of attackers) {
    const perm = findPermanent(state, id)?.perm;
    if (!perm) continue;
    const def = defOf(state, id);
    if (def.attackTrigger?.length) {
      runEffects(state, { controller: player, sourceId: id, targets: [] }, def.attackTrigger, 'none', events, 'ability');
      if (state.pending) break;
    }
  }
  state.priority = opponentOf(player);
  state.consecutivePasses = 0;
  askBand(state, player, events);
}

export function performDeclareBlockers(state: GameState, player: PlayerId, blocks: Record<string, string>, events: GameEvent[]): void {
  if (!state.combat) return;
  payBlockTax(state, player, blocks, events);
  blocks = bandBlocks(state, blocks);
  noteDuels(state, blocks);
  state.combat.blocks = { ...blocks };
  state.combat.blocksDeclared = true;
  for (const id of Object.keys(blocks).map(blockerOf)) {
    const perm = findPermanent(state, id)?.perm;
    if (perm) perm.fought ??= 'blocked';
  }
  emit(events, { type: 'blocked', player, blocks: { ...blocks } });
  state.priority = opponentOf(player);
  state.consecutivePasses = 0;
}

// ---------------------------------------------------------------------------
// Combat damage
// ---------------------------------------------------------------------------

export function resolveCombatDamage(state: GameState, events: GameEvent[]): void {
  const combat = state.combat;
  if (!combat || combat.damageDone) return;
  const active = state.activePlayer;
  const defender = opponentOf(active);
  const attackerIds = combat.attackers.filter((id) => {
    const p = findPermanent(state, id)?.perm;
    return !!p && p.controller === active && isCreatureCard(defOf(state, p.id));
  });
  if (attackerIds.length === 0) {
    combat.damageDone = true;
    emit(events, { type: 'combatDamageDone', player: active });
    return;
  }
  const participantIds = new Set<string>(attackerIds);
  for (const [b, a] of Object.entries(combat.blocks)) {
    if (!attackerIds.includes(a)) continue;
    const bp = findPermanent(state, blockerOf(b))?.perm;
    if (bp && bp.controller === defender) participantIds.add(bp.id);
  }
  const hasFirst = [...participantIds].some((id) => {
    const p = findPermanent(state, id)?.perm;
    if (!p) return false;
    const kws = keywordsOf(state, p);
    return kws.has('firstStrike') || kws.has('doubleStrike');
  });
  if (hasFirst && !combat.firstStrikeRoundDone) {
    combat.firstStrikeRoundDone = true;
    dealCombatRound(state, events, combat, true);
    checkStateBasedActions(state, events);
    // What triggered on first-strike damage resolves before the other creatures deal theirs.
    collectTriggers(state, events);
    if (state.phase !== 'play') combat.damageDone = true;
    if (state.phase !== 'play' || state.pending || state.triggerQueue?.length || waitsToEnter(state)) return;
    dealCombatRound(state, events, combat, false);
    checkStateBasedActions(state, events);
  } else {
    dealCombatRound(state, events, combat, false);
    checkStateBasedActions(state, events);
  }
  combat.damageDone = true;
  emit(events, { type: 'combatDamageDone', player: active });
}

/** First-strike damage has been dealt and its triggers are waiting; the rest of the damage comes after them. */
function betweenRounds(state: GameState): boolean {
  if (!state.combat?.firstStrikeRoundDone || state.combat.damageDone) return false;
  state.priority = state.activePlayer;
  state.consecutivePasses = 0;
  return true;
}

function eligibleForRound(perm: Permanent, state: GameState, firstRound: boolean): boolean {
  const kws = keywordsOf(state, perm);
  const first = kws.has('firstStrike') || kws.has('doubleStrike');
  const normal = !kws.has('firstStrike') || kws.has('doubleStrike');
  return firstRound ? first : normal;
}

function dealCombatRound(state: GameState, events: GameEvent[], combat: NonNullable<GameState['combat']>, firstRound: boolean): void {
  const active = state.activePlayer;
  const defender = opponentOf(active);
  markMoment(events);

  // Attacking creatures deal damage.
  for (const attackerId of combat.attackers) {
    const attacker = findPermanent(state, attackerId)?.perm;
    if (!attacker || attacker.controller !== active) continue;
    if (!eligibleForRound(attacker, state, firstRound) || hasKeyword(state, attacker, 'noCombatDamage')) continue;
    const power = combatPower(state, attacker);
    if (power <= 0) continue;
    // What gets through hits the player or planeswalker it attacks; nothing if that planeswalker is gone.
    const hit = (amount: number): void => {
      const at = combat.targets?.[attackerId];
      if (!at) { damagePlayer(state, defender, amount, attackerId, active, 'combat', events); return; }
      const walker = findPermanent(state, at)?.perm;
      if (walker && walker.controller === defender && isWalker(state, walker)) damagePermanent(state, walker, amount, attackerId, active, 'combat', events);
    };

    // A creature that was ever blocked stays blocked even if its blockers have left.
    const assignedBlockers = Object.entries(combat.blocks).filter(([, a]) => a === attackerId).map(([b]) => blockerOf(b));
    const aliveBlockers = assignedBlockers
      .map((b) => findPermanent(state, b)?.perm)
      .filter((p): p is Permanent => !!p && p.controller === defender && isCreatureCard(defOf(state, p.id)));

    if (aliveBlockers.length === 0) {
      // Unblocked, or blocked creatures all left before this damage round.
      const aKws = keywordsOf(state, attacker);
      const wasBlocked = assignedBlockers.length > 0 || !!combat.forced?.includes(attackerId);
      if (!wasBlocked || aKws.has('trample')) {
        hit(power);
      }
      continue;
    }

    const aKws = keywordsOf(state, attacker);
    if (aliveBlockers.some((x) => hasKeyword(state, x, 'banding'))) {
      // The defending player divides the damage.
      damagePermanent(state, spareVictim(state, power, aKws.has('deathtouch'), aliveBlockers), power, attackerId, active, 'combat', events);
      continue;
    }
    // Deterministic damage assignment order: weakest blockers first. Without trample all damage
    // must be assigned to the blockers (the last blocker takes any leftover); with trample only
    // lethal damage is assigned to each blocker and the rest goes to the defending player.
    aliveBlockers.sort((a, b) => effectiveToughness(state, a) - effectiveToughness(state, b) || a.id.localeCompare(b.id));
    let remaining = power;
    for (let i = 0; i < aliveBlockers.length && remaining > 0; i++) {
      const blocker = aliveBlockers[i]!;
      const isLast = i === aliveBlockers.length - 1;
      const tough = effectiveToughness(state, blocker);
      const lethalNeeded = aKws.has('deathtouch') ? 1 : Math.max(0, tough - blocker.damage);
      let assign: number;
      if (!isLast) assign = Math.min(remaining, Math.max(1, lethalNeeded));
      else if (aKws.has('trample')) assign = Math.min(remaining, Math.max(0, lethalNeeded));
      else assign = remaining;
      if (assign <= 0) continue;
      damagePermanent(state, blocker, assign, attackerId, active, 'combat', events);
      remaining -= assign;
    }
    if (remaining > 0 && aKws.has('trample')) {
      hit(remaining);
    }
  }

  // Blocking creatures deal damage to the attackers they block.
  for (const blockerId of new Set(Object.keys(combat.blocks).map(blockerOf))) {
    const blocker = findPermanent(state, blockerId)?.perm;
    if (!blocker || blocker.controller !== defender) continue;
    if (!eligibleForRound(blocker, state, firstRound) || hasKeyword(state, blocker, 'noCombatDamage')) continue;
    const power = combatPower(state, blocker);
    if (power <= 0) continue;
    const against = Object.entries(combat.blocks).filter(([b, a]) => blockerOf(b) === blockerId && combat.attackers.includes(a))
      .map(([, a]) => findPermanent(state, a)?.perm).filter((x): x is Permanent => !!x && x.controller === active);
    for (const [attacker, amount] of divideBlockDamage(state, blocker, power, against)) damagePermanent(state, attacker, amount, blockerId, defender, 'combat', events);
  }
  markMoment(events);
}

/** Exported for tests: check whether a creature would be destroyed by lethal damage right now. */
export function isLethallyDamaged(state: GameState, perm: Permanent): boolean {
  const tough = effectiveToughness(state, perm);
  return perm.damage >= tough || !!perm.deathtouchDamage || tough <= 0;
}

/** Convenience helper for moving a creature that blocks; used by the bot. */
export function canCreatureBlock(state: GameState, blockerId: string, attackerId: string): boolean {
  return blockerBlockReason(state, blockerId, attackerId) === null;
}

/** Debug helper for tests. */
export function _canAttack(state: GameState, perm: Permanent): boolean {
  return canAttackNow(state, perm);
}
