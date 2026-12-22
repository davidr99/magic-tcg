// Public API of @magic-tcg/engine.
export * from './types.js';
export {
  createGame, createQuickGame, applyAction, checkAction, getLegalActions, cloneState, cardDefOf,
  validateDeck, validateCardDef, loadCards, EngineError, validateDeclareAttackers, validateDeclareBlockers,
} from './actions.js';
export { getPlayerView, redactEvents, spectatorView } from './view.js';
export type {
  PlayerView, PlayerSideView, PermanentView, StackItemView, CombatView, ChoiceView,
} from './view.js';
export {
  ENGINE_VERSION, DECK_SIZE, MAX_COPIES, STARTING_LIFE, MAX_HAND_SIZE, OPENING_HAND, DEFAULT_TURN_LIMIT,
  opponentOf, defOf, parseManaCost, manaValueOfCost, targetCandidates, isLegalTarget, targetLabel,
  effectivePower, effectiveToughness, keywordsOf, hasKeyword, canAttackNow, canBlockNow, findPermanent,
  canPayMana, findManaPayment, manaSources, isBasicLand, isInstantSpeed, ALL_COLORS, COLOR_NAMES,
  costWithX, isQuery, parseQuery, permMatches, cardInZoneMatches, knownInfo, reading,
} from './core.js';
export {
  playSource, playableElsewhere, castBlockReason, playLandBlockReason, activationBlockReason, hasInstantActions, targetCombos, castTargetCombos,
  possibleAttackers, requiredAttackers, evasionReason, hasPossibleBlockers, castVariants, spellParts, abilityCosts, costChoices, isManaAbility, leastUseful, castableCards, abilitySources, blockerBlockReason, validateDeclareAttackers as checkDeclareAttackers,
  validateDeclareBlockers as checkDeclareBlockers,
} from './legal.js';
export { someHaveToAttack } from './r2-rules.js';
export { attackableWalkers, attackedBy, isWalker, loyaltyOf } from './walkers.js';
export { castWays, faceDef, hasCastFaces, landFaces } from './multipart.js';
export { completeBlocks, requiredBlocks } from './block-rules.js';
export { blockerOf, blocksAllowed, sameBlockerError } from './r2-rules.js';
export { helpingPower, bearerOf } from './r2-mechanics.js';
export { nextRandom, seedToRng, shuffle } from './rng.js';
export { blockCap, blockFloor, combatPower } from './blocking.js';
export { CREATURE_TYPES } from './creature-types.js';
export { DUNGEONS } from './dungeons.js';
export { FACE_DOWN_WAY, castsSpecially, specialActions } from './castways.js';
