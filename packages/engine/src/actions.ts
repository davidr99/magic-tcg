// Public engine entry points: create games, validate and apply actions, enumerate legal actions.
import type {
  Action, ApplyResult, CardDef, CreateGameResult, DeckInput, GameConfig, GameEvent, GameState, PlayerId, TargetKind,
} from './types.js';
import {
  DECK_SIZE, DEFAULT_TURN_LIMIT, ENGINE_VERSION, MAX_COPIES, OPENING_HAND, STARTING_LIFE, defOf, findPermanent,
  isBasicLand, isCreatureCard, opponentOf, parseManaCost, opponentOf as other,
} from './core.js';
import {
  beginNextTurn, doPass, finishCleanup, performDeclareAttackers, performDeclareBlockers, settle,
} from './flow.js';
import {
  checkStateBasedActions, completePendingEffect, endGame, loseLife, movePermToZone, payManaCost,
  putCardOntoBattlefield, requestMulliganBottom, runDiesTrigger, runEffects,
} from './effects.js';
import {
  abilityTargetKinds, activationBlockReason, castBlockReason, castTargetCombos, playLandBlockReason, spellTargetKinds, targetCombos,
  validateDeclareAttackers, validateDeclareBlockers,
} from './legal.js';
import { nextRandom, seedToRng, shuffle } from './rng.js';

export { ENGINE_VERSION } from './core.js';

export class EngineError extends Error {}
class ActionError extends Error {}

// ---------------------------------------------------------------------------
// Card and deck validation
// ---------------------------------------------------------------------------

const VALID_CARD_TYPES = new Set(['land', 'creature', 'artifact', 'enchantment', 'instant', 'sorcery', 'planeswalker']);
const VALID_KEYWORDS = new Set([
  'flying', 'reach', 'vigilance', 'haste', 'trample', 'firstStrike', 'doubleStrike', 'deathtouch', 'lifelink',
  'hexproof', 'shroud', 'defender', 'menace', 'flash', 'indestructible', 'prowess', 'unblockable', 'cantBlock',
]);
const VALID_TARGET_KINDS = new Set<string>([
  'anyTarget', 'creature', 'creatureYouControl', 'opponentCreature', 'otherCreature', 'nonblackCreature',
  'nonartifactCreature', 'nonartifactNonblackCreature', 'artifact', 'enchantment', 'artifactOrEnchantment',
  'permanent', 'nonlandPermanent', 'nonlandPermanentYouControl', 'permanentYouControl', 'land', 'player', 'opponent', 'anyPlayer',
  'spell', 'creatureSpell', 'noncreatureSpell', 'creatureInYourGraveyard', 'instantOrSorceryInYourGraveyard',
  'creatureInAnyGraveyard',
]);
const VALID_EFFECTS = new Set([
  'damage', 'destroy', 'exile', 'returnToHand', 'pump', 'tap', 'untap', 'addCounters', 'fight', 'draw', 'discard',
  'gainLife', 'loseLife', 'mill', 'scry', 'createTokens', 'searchLand', 'counterSpell', 'counterUnlessPay',
  'returnFromGraveyardToHand', 'noop',
]);

function checkEffectList(list: unknown, where: string, errs: string[]): void {
  if (list === undefined) return;
  if (!Array.isArray(list)) {
    errs.push(`${where}: effects must be an array`);
    return;
  }
  for (const e of list) {
    if (!e || typeof e !== 'object' || !VALID_EFFECTS.has((e as { kind?: string }).kind ?? '')) {
      errs.push(`${where}: unknown effect ${JSON.stringify((e as { kind?: string })?.kind)}`);
      continue;
    }
    const eff = e as { kind: string; amount?: unknown; count?: unknown; target?: unknown };
    if (eff.kind === 'damage' && (typeof eff.amount !== 'number' || eff.amount < 0)) errs.push(`${where}: damage amount must be a non-negative number`);
    if ((eff.kind === 'draw' || eff.kind === 'discard' || eff.kind === 'mill' || eff.kind === 'scry') && (typeof eff.count !== 'number' || eff.count < 0)) errs.push(`${where}: ${eff.kind} count must be a non-negative number`);
  }
}

/** Validate the structural integrity of a card definition. Returns [] when valid. */
export function validateCardDef(def: unknown): string[] {
  const errs: string[] = [];
  if (!def || typeof def !== 'object') return ['card definition must be an object'];
  const d = def as Partial<CardDef>;
  const where = d.id ? `card "${d.id}"` : 'card';
  if (typeof d.id !== 'string' || !d.id) errs.push('missing id');
  if (typeof d.name !== 'string' || !d.name) errs.push(`${where}: missing name`);
  if (d.manaCost !== null && d.manaCost !== undefined) {
    if (typeof d.manaCost !== 'string') errs.push(`${where}: manaCost must be a string or null`);
    else if (!parseManaCost(d.manaCost).valid) errs.push(`${where}: unsupported mana cost "${d.manaCost}"`);
  }
  if (!Array.isArray(d.cardTypes) || d.cardTypes.length === 0) errs.push(`${where}: cardTypes must be a non-empty array`);
  else for (const t of d.cardTypes) if (!VALID_CARD_TYPES.has(t)) errs.push(`${where}: unknown card type "${t}"`);
  if (!Array.isArray(d.keywords)) errs.push(`${where}: keywords must be an array`);
  else for (const k of d.keywords) if (!VALID_KEYWORDS.has(k)) errs.push(`${where}: unknown keyword "${k}"`);
  if (!Array.isArray(d.colors)) errs.push(`${where}: colors must be an array`);
  else for (const c of d.colors) if (!['W', 'U', 'B', 'R', 'G'].includes(c)) errs.push(`${where}: invalid colour "${c}"`);
  if (d.cardTypes?.includes('creature')) {
    if (typeof d.power !== 'number' || !Number.isFinite(d.power)) errs.push(`${where}: creature needs numeric power`);
    if (typeof d.toughness !== 'number' || !Number.isFinite(d.toughness)) errs.push(`${where}: creature needs numeric toughness`);
  }
  if (d.targets !== undefined) {
    if (!Array.isArray(d.targets)) errs.push(`${where}: targets must be an array`);
    else for (const t of d.targets) {
      if (!t || (t.for !== 'spell' && t.for !== 'etb')) errs.push(`${where}: target spec must have for "spell" or "etb"`);
      if (!t || !VALID_TARGET_KINDS.has(t.kind)) errs.push(`${where}: unknown target kind "${t?.kind}"`);
    }
  }
  if (d.mana && (!Array.isArray(d.mana.colors) || d.mana.colors.length === 0)) errs.push(`${where}: mana.colors must be non-empty`);
  checkEffectList(d.spellEffects, `${where} spellEffects`, errs);
  checkEffectList(d.etb, `${where} etb`, errs);
  checkEffectList(d.dies, `${where} dies`, errs);
  checkEffectList(d.attackTrigger, `${where} attackTrigger`, errs);
  checkEffectList(d.lifeGainTrigger, `${where} lifeGainTrigger`, errs);
  checkEffectList(d.landfallTrigger, `${where} landfallTrigger`, errs);
  if (d.spellCastTrigger) {
    checkEffectList(d.spellCastTrigger.effects, `${where} spellCastTrigger`, errs);
    if (!['noncreature', 'instantOrSorcery', 'creature'].includes(d.spellCastTrigger.filter)) errs.push(`${where}: invalid spellCastTrigger filter`);
  }
  if (d.activated !== undefined) {
    if (!Array.isArray(d.activated)) errs.push(`${where}: activated must be an array`);
    else d.activated.forEach((a, i) => {
      if (!a || typeof a !== 'object' || !a.cost) errs.push(`${where}: activated[${i}] needs a cost`);
      else {
        if (a.cost.mana && !parseManaCost(a.cost.mana).valid) errs.push(`${where}: activated[${i}] has unsupported mana cost`);
        if (a.targets) for (const k of a.targets) if (!VALID_TARGET_KINDS.has(k)) errs.push(`${where}: activated[${i}] unknown target kind "${k}"`);
      }
      checkEffectList(a?.effects, `${where} activated[${i}]`, errs);
    });
  }
  if (d.static !== undefined) {
    if (!Array.isArray(d.static)) errs.push(`${where}: static must be an array`);
    else for (const s of d.static) {
      if (!s || !['anthem', 'attachedPump', 'attachedCantAttackOrBlock'].includes((s as { kind?: string }).kind ?? '')) errs.push(`${where}: unknown static effect`);
    }
  }
  return errs;
}

export function loadCards(defs: CardDef[]): Record<string, CardDef> {
  const out: Record<string, CardDef> = {};
  const errs: string[] = [];
  for (const d of defs) {
    for (const e of validateCardDef(d)) errs.push(e);
    if (out[d.id]) errs.push(`duplicate card id "${d.id}"`);
    out[d.id] = d;
  }
  if (errs.length) throw new EngineError(`Invalid card definitions:\n${errs.join('\n')}`);
  return out;
}

function defsToMap(defs: Record<string, CardDef> | CardDef[]): Record<string, CardDef> {
  if (Array.isArray(defs)) return Object.fromEntries(defs.map((d) => [d.id, d]));
  return defs;
}

/** Validate a deck: exactly 60 cards, max 4 copies by name (basic lands unlimited), at least one land. */
export function validateDeck(cardIds: string[], defs: Record<string, CardDef> | CardDef[]): { ok: boolean; errors: string[] } {
  const pool = defsToMap(defs);
  const errors: string[] = [];
  if (!Array.isArray(cardIds)) return { ok: false, errors: ['Deck must be a list of card ids'] };
  if (cardIds.length !== DECK_SIZE) errors.push(`Deck must have exactly ${DECK_SIZE} cards (has ${cardIds.length})`);
  const byName = new Map<string, number>();
  let lands = 0;
  for (const id of cardIds) {
    const def = pool[id];
    if (!def) {
      errors.push(`Unknown or unplayable card "${id}"`);
      continue;
    }
    if (def.cardTypes.includes('land')) lands++;
    if (!isBasicLand(def)) byName.set(def.name, (byName.get(def.name) ?? 0) + 1);
  }
  for (const [name, n] of byName) {
    if (n > MAX_COPIES) errors.push(`Too many copies of "${name}" (${n} > ${MAX_COPIES})`);
  }
  if (lands === 0) errors.push('Deck needs at least one land');
  return { ok: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// Game creation
// ---------------------------------------------------------------------------

function normalizeDecks(decks: DeckInput): [string[], string[]] {
  if (Array.isArray(decks)) return [decks[0] ?? [], decks[1] ?? []];
  return [decks.p1 ?? [], decks.p2 ?? []];
}

function moveTopToHand(ps: GameState['players'][PlayerId], count: number): void {
  for (let i = 0; i < count && ps.library.length > 0; i++) ps.hand.push(ps.library.shift()!);
}

export function createGame(config: GameConfig, decks: DeckInput, seed: number): CreateGameResult {
  if (!config || !config.cards) throw new EngineError('Game config needs a card pool');
  const pool = defsToMap(config.cards);
  const [p1Deck, p2Deck] = normalizeDecks(decks);
  if (!config.skipDeckValidation) {
    const e1 = validateDeck(p1Deck, pool).errors;
    const e2 = validateDeck(p2Deck, pool).errors;
    if (e1.length || e2.length) {
      throw new EngineError(`Invalid decks:${e1.length ? ` p1: ${e1.join('; ')}` : ''}${e2.length ? ` p2: ${e2.join('; ')}` : ''}`);
    }
  }
  const cardDefs: Record<string, CardDef> = {};
  const cardOf: Record<string, string> = {};
  let nextInstance = 1;
  const buildLibrary = (deck: string[]): string[] => {
    const ids: string[] = [];
    for (const cardId of deck) {
      const def = pool[cardId];
      if (!def) throw new EngineError(`Unknown card "${cardId}" in deck`);
      cardDefs[def.id] = def;
      const inst = `c${nextInstance++}`;
      cardOf[inst] = def.id;
      ids.push(inst);
    }
    const holder = { rng: seedToRng((seed ^ (nextInstance * 2654435761)) >>> 0) };
    void holder;
    return ids;
  };
  const p1Lib = buildLibrary(p1Deck);
  const p2Lib = buildLibrary(p2Deck);

  const state: GameState = {
    version: ENGINE_VERSION,
    seed: seed >>> 0,
    rng: seedToRng(seed >>> 0),
    cardDefs,
    cardOf,
    nextInstance,
    nextStackId: 1,
    nextChoiceId: 1,
    phase: 'setup',
    turn: 0,
    turnLimit: config.turnLimit ?? DEFAULT_TURN_LIMIT,
    activePlayer: config.firstPlayer ?? 'p1',
    firstPlayer: config.firstPlayer ?? 'p1',
    priority: null,
    step: 'main1',
    consecutivePasses: 0,
    players: {
      p1: { life: config.life ?? STARTING_LIFE, library: p1Lib, hand: [], graveyard: [], exile: [], battlefield: [], landsPlayedThisTurn: 0, deckOut: false },
      p2: { life: config.life ?? STARTING_LIFE, library: p2Lib, hand: [], graveyard: [], exile: [], battlefield: [], landsPlayedThisTurn: 0, deckOut: false },
    },
    stack: [],
    combat: null,
    pending: null,
    mulligan: { p1: { count: 0, kept: false }, p2: { count: 0, kept: false } },
    winner: null,
    endReason: null,
  };
  state.players.p1.library = shuffle(p1Lib, state);
  state.players.p2.library = shuffle(p2Lib, state);
  const events: GameEvent[] = [];
  state.firstPlayer = config.firstPlayer ?? (nextRandom(state) < 0.5 ? 'p1' : 'p2');
  state.activePlayer = opponentOf(state.firstPlayer);
  state.turn = 0;
  moveTopToHand(state.players.p1, OPENING_HAND);
  moveTopToHand(state.players.p2, OPENING_HAND);
  events.push({ type: 'gameCreated', firstPlayer: state.firstPlayer, life: config.life ?? STARTING_LIFE });

  if (config.skipMulligans) {
    state.mulligan.p1 = { count: 0, kept: true };
    state.mulligan.p2 = { count: 0, kept: true };
    startPlay(state, events);
  }
  return { state, events };
}

function continueMulligan(state: GameState, events: GameEvent[]): void {
  if (state.phase !== 'setup' || state.pending) return;
  if (!state.mulligan.p1.kept || !state.mulligan.p2.kept) return;
  for (const p of ['p1', 'p2'] as const) {
    const m = state.mulligan[p];
    if (m.count > 0 && state.players[p].hand.length > OPENING_HAND - m.count) {
      requestMulliganBottom(state, p, m.count, events);
      return;
    }
  }
  startPlay(state, events);
}

function startPlay(state: GameState, events: GameEvent[]): void {
  state.phase = 'play';
  state.priority = state.firstPlayer;
  // beginNextTurn flips the active player; set it to the opponent of the first player first.
  state.activePlayer = opponentOf(state.firstPlayer);
  beginNextTurn(state, events);
  settle(state, events);
}

// ---------------------------------------------------------------------------
// Applying actions
// ---------------------------------------------------------------------------

function sameTargets(a: string[], b: string[] | undefined): boolean {
  if (!b || a.length !== b.length) return false;
  return a.every((x, i) => x === b[i]);
}

function handleAfterChoice(state: GameState, after: ReturnType<typeof completePendingEffect>, events: GameEvent[]): void {
  if (state.phase === 'ended') return;
  if (after === 'finishCleanup') {
    finishCleanup(state, events);
    settle(state, events);
  } else if (after === 'finishMulligan') {
    continueMulligan(state, events);
  } else {
    settle(state, events);
  }
}

function applyActionInPlace(state: GameState, player: PlayerId, action: Action, events: GameEvent[]): void {
  if (!action || typeof action !== 'object' || typeof (action as { type?: unknown }).type !== 'string') {
    throw new ActionError('Invalid action');
  }
  if (state.phase === 'ended') throw new ActionError('The game has already ended');

  if (action.type === 'concede') {
    endGame(state, opponentOf(player), 'concede', events);
    return;
  }

  if (state.phase === 'setup') {
    if (state.pending) {
      if (action.type !== 'resolveChoice') throw new ActionError('Resolve the pending choice first');
      if (state.pending.player !== player) throw new ActionError('That choice belongs to your opponent');
      const after = completePendingEffect(state, action, events);
      handleAfterChoice(state, after, events);
      return;
    }
    if (action.type === 'keepHand') {
      if (state.mulligan[player].kept) throw new ActionError('You already kept your hand');
      state.mulligan[player].kept = true;
      events.push({ type: 'keptHand', player, mulligans: state.mulligan[player].count });
      continueMulligan(state, events);
      return;
    }
    if (action.type === 'mulligan') {
      if (state.mulligan[player].kept) throw new ActionError('You already kept your hand');
      if (state.mulligan[player].count >= 7) throw new ActionError('You cannot mulligan again');
      const ps = state.players[player];
      ps.library.push(...ps.hand);
      ps.hand = [];
      ps.library = shuffle(ps.library, state);
      state.mulligan[player].count++;
      moveTopToHand(ps, OPENING_HAND);
      events.push({ type: 'mulliganTaken', player, count: state.mulligan[player].count });
      return;
    }
    throw new ActionError('Choose to keep or mulligan your opening hand');
  }

  if (state.pending) {
    if (action.type !== 'resolveChoice') throw new ActionError('Resolve the pending choice first');
    if (state.pending.player !== player) throw new ActionError('That choice belongs to your opponent');
    const after = completePendingEffect(state, action, events);
    handleAfterChoice(state, after, events);
    return;
  }

  switch (action.type) {
    case 'keepHand':
    case 'mulligan':
      throw new ActionError('The game has already started');
    case 'resolveChoice':
      throw new ActionError('There is no pending choice');
    case 'pass': {
      if (state.priority !== player) throw new ActionError('You do not have priority');
      doPass(state, player, events);
      settle(state, events);
      return;
    }
    case 'playLand': {
      if (typeof action.card !== 'string') throw new ActionError('Missing land card');
      const why = playLandBlockReason(state, player, action.card);
      if (why) throw new ActionError(why);
      const ps = state.players[player];
      const idx = ps.hand.indexOf(action.card);
      if (idx < 0) throw new ActionError('That card is not in your hand');
      const def = defOf(state, action.card);
      ps.hand.splice(idx, 1);
      ps.landsPlayedThisTurn++;
      const perm = putCardOntoBattlefield(state, action.card, player, { events, runEtb: true, reason: 'land' });
      events.push({ type: 'landPlayed', player, card: def.id, permanentId: perm.id });
      state.consecutivePasses = 0;
      // Playing a land does not use the stack and keeps priority with the active player.
      settle(state, events);
      return;
    }
    case 'castSpell': {
      if (typeof action.card !== 'string') throw new ActionError('Missing spell card');
      const why = castBlockReason(state, player, action.card, true);
      if (why) throw new ActionError(why);
      const def = defOf(state, action.card);
      const kinds = spellTargetKinds(def);
      const combos = castTargetCombos(state, player, def);
      const targets = action.targets ?? [];
      if (kinds.length === 0) {
        if (targets.length !== 0) throw new ActionError('This spell takes no targets');
      } else if (!combos.some((c) => sameTargets(c, targets))) {
        throw new ActionError('Invalid or missing targets for this spell');
      }
      // Pay mana (auto-tap).
      if (!payManaCost(state, player, def.manaCost ?? '', events)) throw new ActionError('Not enough mana');
      const ps = state.players[player];
      const idx = ps.hand.indexOf(action.card);
      if (idx < 0) throw new ActionError('That card is not in your hand');
      ps.hand.splice(idx, 1);
      const stackId = `s${state.nextStackId++}`;
      state.stack.push({ id: stackId, kind: 'spell', controller: player, card: action.card, targets: [...targets] });
      events.push({ type: 'spellCast', player, card: def.id, stackId, targets: [...targets] });
      triggerSpellCast(state, player, def, events);
      state.priority = opponentOf(player);
      state.consecutivePasses = 0;
      settle(state, events);
      return;
    }
    case 'activateAbility': {
      if (typeof action.permanent !== 'string' || !Number.isInteger(action.ability)) throw new ActionError('Invalid ability activation');
      const why = activationBlockReason(state, player, action.permanent, action.ability, true);
      if (why) throw new ActionError(why);
      const found = findPermanent(state, action.permanent);
      if (!found) throw new ActionError('That permanent is no longer on the battlefield');
      const perm = found.perm;
      const def = defOf(state, perm.id);
      const ability = def.activated![action.ability]!;
      const kinds = abilityTargetKinds(ability);
      const combos = targetCombos(state, player, kinds, perm.id);
      const targets = action.targets ?? [];
      if (kinds.length === 0) {
        if (targets.length !== 0) throw new ActionError('This ability takes no targets');
      } else if (!combos.some((c) => sameTargets(c, targets))) {
        throw new ActionError('Invalid or missing targets for this ability');
      }
      const cost = ability.cost;
      if (cost.mana && !payManaCost(state, player, cost.mana, events, cost.tap ? [perm.id] : [])) throw new ActionError('Not enough mana');
      if (cost.life) loseLife(state, player, cost.life, events);
      if (cost.tap) {
        if (perm.tapped) throw new ActionError('This permanent is already tapped');
        perm.tapped = true;
      }
      let sacrificed: ReturnType<typeof movePermToZone> = null;
      if (cost.sacrifice) {
        sacrificed = movePermToZone(state, perm.id, 'graveyard', events, { reason: 'sacrifice' });
      }
      const stackId = `s${state.nextStackId++}`;
      const abilityName = ability.name || `${def.name} ability`;
      state.stack.push({
        id: stackId, kind: 'ability', controller: player, card: perm.id, targets: [...targets],
        abilityIndex: action.ability, abilityName,
      });
      events.push({ type: 'abilityActivated', player, permanent: perm.id, card: def.id, ability: action.ability, name: abilityName, targets: [...targets] });
      // A creature sacrificed as a cost dies: its "when this creature dies" trigger runs.
      if (sacrificed && isCreatureCard(def)) runDiesTrigger(state, sacrificed.controller, perm.id, def, events);
      state.priority = opponentOf(player);
      state.consecutivePasses = 0;
      settle(state, events);
      return;
    }
    case 'declareAttackers': {
      const why = validateDeclareAttackers(state, player, action.attackers);
      if (why) throw new ActionError(why);
      performDeclareAttackers(state, player, action.attackers, events);
      settle(state, events);
      return;
    }
    case 'declareBlockers': {
      const why = validateDeclareBlockers(state, player, action.blocks);
      if (why) throw new ActionError(why);
      performDeclareBlockers(state, player, action.blocks, events);
      settle(state, events);
      return;
    }
    default:
      throw new ActionError('Unknown action');
  }
}

function triggerSpellCast(state: GameState, player: PlayerId, castDef: CardDef, events: GameEvent[]): void {
  if (state.phase !== 'play' || state.pending) return;
  const isCreatureSpell = castDef.cardTypes.includes('creature');
  const isInstantOrSorcery = castDef.cardTypes.includes('instant') || castDef.cardTypes.includes('sorcery');
  for (const perm of [...state.players[player].battlefield]) {
    if (!findPermanent(state, perm.id)) continue;
    const def = defOf(state, perm.id);
    // Prowess is a keyword trigger on creatures.
    if (!isCreatureSpell && def.cardTypes.includes('creature') && def.keywords.includes('prowess')) {
      runEffects(state, { controller: player, sourceId: perm.id, targets: [] }, [{ kind: 'pump', target: 'self', power: 1, toughness: 1 }], 'none', events, 'ability');
    }
    const trig = def.spellCastTrigger;
    if (trig) {
      const match = trig.filter === 'noncreature' ? !isCreatureSpell : trig.filter === 'instantOrSorcery' ? isInstantOrSorcery : isCreatureSpell;
      if (match) {
        runEffects(state, { controller: player, sourceId: perm.id, targets: [] }, trig.effects, 'none', events, 'ability');
      }
    }
    if (state.pending) break;
  }
}

/** Deep-clone a game state. Card definitions are plain JSON and cloned too. */
export function cloneState(state: GameState): GameState {
  return JSON.parse(JSON.stringify(state)) as GameState;
}

/** Apply an action for `player`. Never mutates the input state. */
export function applyAction(state: GameState, player: PlayerId, action: Action): ApplyResult {
  if (player !== 'p1' && player !== 'p2') return { ok: false, error: 'Invalid player' };
  const next = cloneState(state);
  const events: GameEvent[] = [];
  try {
    applyActionInPlace(next, player, action, events);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true, state: next, events };
}

/** Dry-run validation: returns null when legal, otherwise a readable reason. */
export function checkAction(state: GameState, player: PlayerId, action: Action): string | null {
  const r = applyAction(state, player, action);
  return r.ok ? null : r.error;
}

export function cardDefOf(state: GameState, instanceId: string): CardDef {
  return defOf(state, instanceId);
}

/** Enumerate concrete legal actions for `player` (always includes concede while the game runs). */
export function getLegalActions(state: GameState, player: PlayerId): Action[] {
  if (state.phase === 'ended') return [];
  const concede: Action = { type: 'concede' };
  if (state.pending) {
    if (state.pending.player !== player) return [concede];
    return [{ type: 'resolveChoice', choiceId: state.pending.id }, concede];
  }
  if (state.phase === 'setup') {
    const list: Action[] = [];
    if (!state.mulligan[player].kept) {
      list.push({ type: 'keepHand' });
      if (state.mulligan[player].count < 7) list.push({ type: 'mulligan' });
    }
    list.push(concede);
    return list;
  }
  if (state.priority !== player) return [concede];
  const out: Action[] = [];
  const ps = state.players[player];
  for (const id of ps.hand) {
    if (playLandBlockReason(state, player, id) === null) out.push({ type: 'playLand', card: id });
    if (castBlockReason(state, player, id, true) === null) {
      const def = defOf(state, id);
      const combos = castTargetCombos(state, player, def);
      for (const targets of combos) {
        out.push({ type: 'castSpell', card: id, ...(targets.length ? { targets } : {}) });
      }
    }
  }
  for (const perm of ps.battlefield) {
    const def = defOf(state, perm.id);
    if (!def.activated?.length) continue;
    for (let i = 0; i < def.activated.length; i++) {
      if (activationBlockReason(state, player, perm.id, i, true) !== null) continue;
      const combos = targetCombos(state, player, abilityTargetKinds(def.activated[i]!), perm.id);
      for (const targets of combos) {
        out.push({ type: 'activateAbility', permanent: perm.id, ability: i, ...(targets.length ? { targets } : {}) });
      }
    }
  }
  out.push({ type: 'pass' });
  out.push(concede);
  // Deduplicate identical actions.
  const seen = new Set<string>();
  return out.filter((a) => {
    const key = JSON.stringify(a);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Helper: start a game with no mulligans (used by the bot's simulations and tests). */
export function createQuickGame(config: GameConfig, decks: DeckInput, seed: number): CreateGameResult {
  return createGame({ ...config, skipMulligans: true }, decks, seed);
}

export { validateDeclareAttackers, validateDeclareBlockers };
// Re-exported type convenience for callers that build custom activated abilities.
export type { TargetKind };
// Keep imports used in type-only contexts referenced.
void other; void isCreatureCard; void checkStateBasedActions;
