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
} from './core.js';
export {
  castBlockReason, playLandBlockReason, activationBlockReason, hasInstantActions, targetCombos, castTargetCombos,
  possibleAttackers, hasPossibleBlockers, blockerBlockReason, validateDeclareAttackers as checkDeclareAttackers,
  validateDeclareBlockers as checkDeclareBlockers,
} from './legal.js';
export { nextRandom, seedToRng } from './rng.js';
