// Public engine entry points: create games, validate and apply actions, enumerate legal actions.
import { noteActivation, useNext } from './r2-costs.js';
import { extraFromTap, settlePaid, spellSpending, spendingOn, watchesMana } from './r2-mana.js';
import { castByWay, castsSpecially, doSpecial, payAbilityTakes, discardCard, specialActions, withPayment } from './castways.js';
import type {
  AbilityCost, Action, ActivatedAbility, ApplyResult, Permanent, CardDef, CreateGameResult, DeckInput, GameConfig, GameEvent, GameState, PlayerId, StackItem, StaticEffect, TargetKind,
} from './types.js';
import {
  DECK_SIZE, DEFAULT_TURN_LIMIT, ENGINE_VERSION, MAX_COPIES, OPENING_HAND, STARTING_LIFE, defOf, findPermanent,
  costWithX, isBasicLand, isCreatureCard, isQuery, keywordsOf, opponentOf, parseManaCost, parseQuery, opponentOf as other, reading,
} from './core.js';
import {
  beginNextTurn, doPass, finishCleanup, finishUntap, performDeclareAttackers, performDeclareBlockers, settle,
} from './flow.js';
import {
  checkStateBasedActions, completePendingEffect, endGame, loseLife, movePermToZone, payManaCost, setPool,
  putCardOntoBattlefield, randomDiscard, requestChoice, requestMulliganBottom, runDiesTrigger, runEffects, sacrificePermanent, tapPerm, untapPerm,
} from './effects.js';
import { acting, changeCounters, putCounters } from './amounts.js';
import { noteHelp } from './r2-mechanics.js';
import { manaActions, tapForMana, untapMana } from './mana-tap.js';
import { decidedBy, fromPool, paysChoice, startPaying, donePaying } from './by-hand.js';
import { collectTriggers, triggerWard } from './triggers.js';
import { mustDeclareBlocks } from './blocking.js';
import { graveyardOf } from './replace.js';
import { R2_EFFECTS, usesX } from './r2-amounts.js';
import { paramQuery } from './rules.js';
import {
  abilityCosts, abilitySources, abilityTargetKinds, abilityTargets, activationBlockReason, castBlockReason, castVariants, castableCards, costChoices, isManaAbility, totalPower,
  playLandBlockReason, playSource, playableElsewhere, requiredAttackers, targetCombos, variantTargets,
  validateDeclareAttackers, validateDeclareBlockers,
} from './legal.js';
import { someHaveToAttack } from './r2-rules.js';
import { baseDefOf, faceDef, isSpecialAction, landFaces, makePreparedCopy, setFace } from './multipart.js';
import { nextRandom, seedToRng, shuffle } from './rng.js';
import { payLoyalty } from './walkers.js';
import { forSpell } from './r2-tokens.js';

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
  'unharmed', 'harmless',
  'cantAttack', 'mustAttack', 'doesntUntap', 'blocksOnlyFlying', 'uncounterable', 'fear', 'intimidate', 'shadow', 'horsemanship',
  'skulk', 'changeling', 'infect', 'wither', 'plainswalk', 'islandwalk', 'swampwalk', 'mountainwalk', 'forestwalk',
  'proW', 'proU', 'proB', 'proR', 'proG',
  'noCombatDamage', 'mustBlock', 'mustBeBlocked', 'lure', 'cantAttackAlone', 'cantBlockAlone', 'flanking',
  'startEngines',
  'ignoresDefender', 'untapsEachTurn', 'noActivate', 'noActivateNonMana', 'cantCrew',
  'ascend', 'storied', 'splitSecond',
  'assignsToughness', 'umbraArmor', 'exileIfDies', 'pro$color',
  'mayStayTapped', 'phasing', 'banding', 'attacksAlone', 'cantRegen', 'noSpells', 'attacksPlayer', 'cantSacrifice',
]);
const VALID_STATICS = new Set([
  'anthem', 'attachedPump', 'attachedCantAttackOrBlock', 'bonus', 'costLess', 'extraLand', 'noMaxHand', 'control', 'change', 'rule', 'replace', 'abilityLess', 'playFrom', 'topCard', 'castSelf', 'openHand', 'extraTrigger',
  'tapMana', 'keepMana', 'manaAsAny', 'specialLess',
]);

function validKeyword(k: string): boolean {
  if (VALID_KEYWORDS.has(k)) return true;
  const m = /^(pro|hexfrom|shroudfrom|cantBlock|notBy|onlyBy|minBlockers|maxBlockers|ward|walk|moreBlocks|goaded|attackWith|blockWith|lureBy|helps):(.+)$/.exec(k);
  if (!m) return false;
  if (m[1] === 'goaded') return true;
  if (m[1] === 'helps') return /^(?:crew|saddle|station)(?:\+(?:crew|saddle|station))*=(?:toughness|x?\d+)$/.test(m[2]!);
  if (m[1] === 'ward') return parseManaCost(m[2]!).valid;
  try { return typeof paramQuery(m[2]!) === (m[1]!.endsWith('Blockers') || m[1] === 'moreBlocks' ? 'number' : 'object'); } catch { return false; }
}

/** Checks a list of static abilities, including the abilities they grant. */
function checkStatics(list: unknown, where: string, errs: string[]): void {
  if (!Array.isArray(list)) { errs.push(`${where}: static must be an array`); return; }
  for (const s of list as StaticEffect[]) {
    if (!s || !VALID_STATICS.has(s.kind)) { errs.push(`${where}: unknown static effect`); continue; }
    if ('to' in s && typeof s.to === 'string' && s.to !== 'attached' && s.to !== 'self' && !validTargetKind(s.to)) errs.push(`${where}: static has a bad query`);
    for (const k of (s.kind === 'bonus' && s.keywords) || []) if (!validKeyword(k)) errs.push(`${where}: unknown keyword "${k}"`);
    if (s.kind !== 'change') continue;
    if (s.statics) checkStatics(s.statics, where, errs);
    if (s.activated || s.triggers) {
      errs.push(...validateCardDef({ id: `${where} grant`, name: 'grant', manaCost: null, cardTypes: ['artifact'], keywords: [], colors: [], ...(s.activated ? { activated: s.activated } : {}), ...(s.triggers ? { triggers: s.triggers } : {}) }));
    }
  }
}
const VALID_TARGET_KINDS = new Set<string>([
  'anyTarget', 'creature', 'creatureYouControl', 'opponentCreature', 'otherCreature', 'nonblackCreature',
  'nonartifactCreature', 'nonartifactNonblackCreature', 'artifact', 'enchantment', 'artifactOrEnchantment',
  'permanent', 'nonlandPermanent', 'nonlandPermanentYouControl', 'permanentYouControl', 'land', 'player', 'opponent', 'anyPlayer',
  'spell', 'creatureSpell', 'noncreatureSpell', 'creatureInYourGraveyard', 'instantOrSorceryInYourGraveyard',
  'creatureInAnyGraveyard',
]);
const WAY_KINDS = ['manifest', 'castNow', 'cascade', 'restBottom', 'suspendTick', 'ninja', 'warpExile', 'reconfigure'];
const VALID_EFFECTS = new Set([
  'damage', 'destroy', 'exile', 'returnToHand', 'pump', 'change', 'tap', 'untap', 'addCounters', 'fight', 'draw', 'discard',
  'gainLife', 'loseLife', 'mill', 'scry', 'createTokens', 'searchLand', 'counterSpell', 'counterUnlessPay',
  'returnFromGraveyardToHand', 'noop', 'toLibrary', 'namedToken', 'search', 'dig', 'fromGraveyard', 'exileGraveyard', 'sacrifice',
  'edict', 'attach', 'gainControl', 'regenerate', 'addMana', 'manaChoice', 'may', 'cond', 'delay', 'shuffle', 'fog', 'prevent', 'named', 'energy', 'monarch', 'impulse', 'animate', 'copyToken', 'handPick', 'extraTurn', 'emblem', 'loseGame', 'setLife',
  'transform', 'flickerBack', 'setDay', 'mark', 'unlock',
  'unless', 'forPlayers', 'choose', 'reflex', 'removeFromCombat', 'skipUntap', 'provoke', 'cantBlockMe',
  'emptyMana', 'doubleMana', 'tapExtra', 'giveAway', 'spellEnters', 'noteResolved',
  'speed', 'ringTempts', 'ringTempted', 'saddle', 'crewed', 'attachThese', 'unattach',
  'doubleCounters', 'moveCounters', 'removeCounters', 'playerCounters', 'proliferate', 'populate', 'amass', 'bolster', 'explore', 'connive', 'incubate', 'divide',
  'takeControl', 'ownersControl', 'exchangeControl', 'whileHeld', 'goad', 'phaseOut', 'phaseSwap', 'extraPhases', 'skipNext', 'winGame', 'lifeSwap', 'becomeBlocked',
  'moveAttachment', 'mustBlockIt', 'tapAnyNumber', 'doubleSize', 'changeWhile', 'swapSizes', 'tapSwap', 'swapSides', 'startingLife',
  'cumulative', 'become', 'switchPT', 'basePT', 'roleToken', 'payX', 'nameChoice',
  'gather', 'gatherUntil', 'take', 'place', 'moveAll', 'eachDoes', 'playerMay', 'flip', 'roll', 'vote', 'clash', 'copySpell', 'returnSpell',
  ...R2_EFFECTS,
  'castFree', 'mayPlay', 'exileDown', 'becomeCopy', 'exileIfDies', 'haste', 'untilNextTurn', 'drawReveal', 'link', 'recall', 'showMem', 'venture', 'initiative',
  ...WAY_KINDS,
  'perObject', 'whenLater', 'markOnce', 'copyForEach', 'copyCard', 'copyCardCast', 'copyCardEnd',
  'tokensBlock', 'ownersRegain', 'dungeonDone',
]);
const VALID_TRIGGERS = new Set([
  'enters', 'dies', 'leaves', 'toGraveyard', 'attacks', 'attacksAlone', 'youAttack', 'blocks', 'becomesBlocked', 'combatDamagePlayer',
  'damagePlayer', 'dealtDamage', 'upkeep', 'endStep', 'beginCombat', 'cast', 'gainLife', 'draw', 'discard', 'sacrificed',
  'loyaltyAbility',
  'main1', 'transforms', 'dayChanges', 'chapter', 'levels', 'unlocked',
  'castSelf', 'cycle', 'tapsForMana', 'taps', 'untaps', 'targeted', 'countersPut', 'blocksCreature', 'blockedBy', 'damageCreature', 'combatDamageCreature',
  'dealsDamage', 'dealsCombatDamage', 'dealtCombatDamage', 'playerDamaged', 'loseLife', 'scry', 'surveil', 'gyLeave', 'crime', 'expend',
  'unblocked', 'youBlocked', 'drawStep', 'main2', 'endCombat', 'state', 'exerts',
  'explored', 'coinWon', 'keywordAction',
  'crews', 'saddles', 'becomesCrewed', 'becomesSaddled', 'ringTempts', 'getEnergy',
  'turnedUp',
  'tokenMade', 'activates', 'attached', 'cardToGy', 'landPlayed', 'dungeonDone',
]);

function validTargetKind(kind: unknown): boolean {
  if (typeof kind !== 'string') return false;
  if (!isQuery(kind)) return VALID_TARGET_KINDS.has(kind);
  try {
    return typeof parseQuery(kind) === 'object';
  } catch {
    return false;
  }
}

/** Every chosenN an effect list mentions must have a matching target. */
function checkChosen(effects: unknown, slots: number, where: string, errs: string[]): void {
  // Emblems, tokens and abilities made by an effect, and a "when you do" part, have targets of their own; those are checked with them.
  const own = JSON.stringify(effects ?? [], (k, v: unknown) => (k === 'triggers' || k === 'abilities' || k === 'change' || (v as { kind?: string } | null)?.kind === 'reflex' ? undefined : v));
  for (const m of own.matchAll(/"(?:chosen|controllerOf)(\d)"/g)) {
    if (Number(m[1]) >= slots) errs.push(`${where}: uses target ${m[1]} but has ${slots}`);
  }
}

/** Abilities an effect hands out: an emblem's, or those printed on a token. */
function checkNested(e: { triggers?: unknown; abilities?: { triggers?: unknown; activated?: unknown } }, where: string, errs: string[]): void {
  const parts = [e.triggers, e.abilities?.triggers, e.abilities?.activated].flatMap((x) => (Array.isArray(x) ? x : [])) as { on?: string; targets?: unknown[]; effects?: unknown; modes?: { targets?: unknown[]; effects?: unknown }[] }[];
  for (const t of parts) {
    if (t.on !== undefined && !VALID_TRIGGERS.has(t.on)) errs.push(`${where}: unknown trigger "${t.on}"`);
    for (const part of [t, ...(t.modes ?? [])]) {
      for (const k of part.targets ?? []) if (!validTargetKind(k)) errs.push(`${where}: nested ability has unknown target kind`);
      checkEffectList(part.effects, `${where} nested`, errs);
      checkChosen(part.effects, part.targets?.length ?? 0, `${where} nested`, errs);
    }
  }
}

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
    if ((e as { kind?: string }).kind === 'createTokens') checkAbilities((e as { abilities?: Partial<CardDef> }).abilities, `${where} token`, errs);
    const eff = e as { kind: string; amount?: unknown; count?: unknown; target?: unknown; effects?: unknown; otherwise?: unknown };
    checkNested(e as Parameters<typeof checkNested>[0], where, errs);
    checkEffectList(eff.effects, where, errs);
    checkEffectList(eff.otherwise, where, errs);
    checkEffectList((e as { then?: unknown }).then, where, errs);
    if (eff.kind === 'reflex') {
      const kinds = (e as { targets?: string[] }).targets ?? [];
      for (const k of kinds) if (!validTargetKind(k)) errs.push(`${where}: unknown target kind "${k}"`);
      checkChosen(eff.effects, kinds.length, where, errs);
    }
    if (eff.kind === 'choose') for (const o of (e as { options?: { effects?: unknown }[] }).options ?? []) checkEffectList(o.effects, where, errs);
    if (eff.kind === 'change') checkStatics([{ ...(e as { change?: object }).change, kind: 'change', to: 'self' }], where, errs);
    if (eff.kind === 'damage' && (typeof eff.amount !== 'number' || eff.amount < 0)) errs.push(`${where}: damage amount must be a non-negative number`);
    if ((eff.kind === 'draw' || eff.kind === 'discard' || eff.kind === 'mill' || eff.kind === 'scry') && (typeof eff.count !== 'number' || eff.count < 0)) errs.push(`${where}: ${eff.kind} count must be a non-negative number`);
  }
}

/** Abilities given to a token are checked like a card's own. */
function checkAbilities(d: Partial<CardDef> | undefined, where: string, errs: string[]): void {
  for (const t of d?.triggers ?? []) {
    if (!VALID_TRIGGERS.has(t.on)) errs.push(`${where}: unknown trigger "${t.on}"`);
    checkEffectList(t.effects, where, errs);
    checkChosen(t.effects, t.targets?.length ?? 0, where, errs);
  }
  for (const a of d?.activated ?? []) {
    if (a.cost.mana && !parseManaCost(costWithX(a.cost.mana, 1)).valid) errs.push(`${where}: unsupported mana cost`);
    checkEffectList(a.effects, where, errs);
    checkChosen(a.effects, a.targets?.length ?? 0, where, errs);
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
    else if (!parseManaCost(costWithX(d.manaCost, 1)).valid) errs.push(`${where}: unsupported mana cost "${d.manaCost}"`);
  }
  if (!Array.isArray(d.cardTypes) || d.cardTypes.length === 0) errs.push(`${where}: cardTypes must be a non-empty array`);
  else for (const t of d.cardTypes) if (!VALID_CARD_TYPES.has(t)) errs.push(`${where}: unknown card type "${t}"`);
  if (!Array.isArray(d.keywords)) errs.push(`${where}: keywords must be an array`);
  else for (const k of d.keywords) if (!validKeyword(k)) errs.push(`${where}: unknown keyword "${k}"`);
  if (!Array.isArray(d.colors)) errs.push(`${where}: colors must be an array`);
  else for (const c of d.colors) if (!['W', 'U', 'B', 'R', 'G'].includes(c)) errs.push(`${where}: invalid colour "${c}"`);
  if (d.cardTypes?.includes('creature')) {
    if (typeof d.power !== 'number' || !Number.isFinite(d.power)) errs.push(`${where}: creature needs numeric power`);
    if (typeof d.toughness !== 'number' || !Number.isFinite(d.toughness)) errs.push(`${where}: creature needs numeric toughness`);
  }
  if (d.cardTypes?.includes('planeswalker') && (typeof d.loyalty !== 'number' || d.loyalty < 0)) errs.push(`${where}: planeswalker needs a starting loyalty`);
  if (d.targets !== undefined) {
    if (!Array.isArray(d.targets)) errs.push(`${where}: targets must be an array`);
    else for (const t of d.targets) {
      if (!t || (t.for !== 'spell' && t.for !== 'etb')) errs.push(`${where}: target spec must have for "spell" or "etb"`);
      if (!t || !validTargetKind(t.kind)) errs.push(`${where}: unknown target kind "${t?.kind}"`);
    }
  }
  if (d.mana && (!Array.isArray(d.mana.colors) || (d.mana.colors.length === 0 && !d.mana.from))) errs.push(`${where}: mana.colors must be non-empty`);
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
  const slots = d.targets?.length ?? 0;
  checkChosen(d.spellEffects, slots, where, errs);
  checkChosen(d.etb, slots, where, errs);
  for (const t of d.triggers ?? []) {
    if (!VALID_TRIGGERS.has(t.on)) errs.push(`${where}: unknown trigger "${t.on}"`);
    for (const part of [t, ...(t.modes ?? [])]) {
      for (const k of part.targets ?? []) if (!validTargetKind(k)) errs.push(`${where}: trigger has unknown target kind "${k}"`);
      checkEffectList(part.effects, `${where} trigger`, errs);
      checkChosen(part.effects, part.targets?.length ?? 0, `${where} trigger`, errs);
    }
  }
  for (const m of d.cast?.modes?.list ?? []) {
    for (const k of m.targets ?? []) if (!validTargetKind(k)) errs.push(`${where}: mode has unknown target kind "${k}"`);
    checkEffectList(m.effects, `${where} mode`, errs);
    checkChosen(m.effects, m.targets?.length ?? 0, `${where} mode`, errs);
  }
  for (const s of [...(d.cast?.ways ?? []), ...(d.cast?.extras ?? [])]) {
    if (!s.spell) continue;
    for (const t of s.spell.targets ?? []) if (!validTargetKind(t.kind)) errs.push(`${where}: ${s.name} has unknown target kind "${t.kind}"`);
    checkEffectList(s.spell.effects, `${where} ${s.name}`, errs);
    checkChosen(s.spell.effects, s.spell.targets?.length ?? 0, `${where} ${s.name}`, errs);
  }
  for (const c of [d.cast?.kicker, d.cast?.flashback, d.cast?.alt?.cost, d.cast?.plot, d.cast?.suspend?.cost, d.cast?.morph?.cost, d.cast?.madness?.cost, d.cast?.modes?.each,
    ...(d.cast?.modes?.costs ?? []), ...(d.cast?.ways ?? []).flatMap((w) => [w.cost, w.plus]), ...(d.cast?.extras ?? []).map((e) => e.cost)]) if (c && !parseManaCost(costWithX(c, 1)).valid) errs.push(`${where}: unsupported cost "${c}"`);
  if (d.activated !== undefined) {
    if (!Array.isArray(d.activated)) errs.push(`${where}: activated must be an array`);
    else d.activated.forEach((a, i) => {
      if (!a || typeof a !== 'object' || !a.cost) errs.push(`${where}: activated[${i}] needs a cost`);
      else {
        if (a.cost.mana && !parseManaCost(costWithX(a.cost.mana, 1)).valid) errs.push(`${where}: activated[${i}] has unsupported mana cost`);
        if (a.targets) for (const k of a.targets) if (!validTargetKind(k)) errs.push(`${where}: activated[${i}] unknown target kind "${k}"`);
      }
      checkEffectList(a?.effects, `${where} activated[${i}]`, errs);
      checkChosen(a?.effects, a?.targets?.length ?? 0, `${where} activated[${i}]`, errs);
    });
  }
  if (d.static !== undefined) checkStatics(d.static, where, errs);
  for (const f of d.faces ?? []) {
    errs.push(...validateCardDef(f));
    if (f.faceOf !== d.id) errs.push(`${where}: face "${f.id}" belongs to another card`);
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

/** Card pools already turned into maps: the full pool is large and the same for every game. */
const poolMaps = new WeakMap<CardDef[], { size: number; map: Record<string, CardDef> }>();

function defsToMap(defs: Record<string, CardDef> | CardDef[]): Record<string, CardDef> {
  if (!Array.isArray(defs)) return defs;
  // The whole pool is thousands of cards: index a list once, not for every game.
  let known = poolMaps.get(defs);
  if (!known || known.size !== defs.length) poolMaps.set(defs, known = { size: defs.length, map: Object.fromEntries(defs.map((d) => [d.id, d])) });
  return known.map;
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
    if (!isBasicLand(def) && !def.anyNumber) byName.set(def.name, (byName.get(def.name) ?? 0) + 1);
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
    ...(config.life !== undefined && config.life !== STARTING_LIFE ? { startLife: config.life } : {}),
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
  } else if (after === 'finishUntap') {
    finishUntap(state, events);
    settle(state, events);
  } else if (after === 'finishMulligan') {
    continueMulligan(state, events);
  } else {
    settle(state, events);
  }
}

const sameModes = (a: number[] | undefined, b: number[] | undefined): boolean => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/**
 * Settle the sacrifices or discards a cost needs. Returns the chosen ids, or null when the player
 * has been asked to choose (the action is applied again with their answer).
 */
function chosenPayment(state: GameState, player: PlayerId, action: Extract<Action, { type: 'castSpell' | 'activateAbility' }>, cost: AbilityCost | undefined, card: string, events: GameEvent[]): string[] | null {
  const need = costChoices(state, player, cost, card);
  if (!need) return [];
  if (action.pay) {
    if (need.power !== undefined) {
      if (new Set(action.pay).size !== action.pay.length || action.pay.some((id) => !need.ids.includes(id)) || totalPower(state, action.pay, cost?.saddle ? 'saddle' : 'crew') < need.power) throw new ActionError('Those creatures do not have enough power');
      return action.pay;
    }
    if (action.pay.length !== need.count || new Set(action.pay).size !== need.count || action.pay.some((id) => !need.ids.includes(id))) throw new ActionError('Invalid payment for this cost');
    return action.pay;
  }
  if (need.ids.length === need.count) return need.ids;
  const most = need.power !== undefined ? need.ids.length : need.count;
  requestChoice(state, events, {
    player, kind: 'cards', purpose: 'payCost', zone: need.zone, prompt: need.prompt,
    candidates: need.ids.map((id) => ({ instanceId: id, cardId: state.cardOf[id] ?? '' })), min: 0, max: most,
    resume: { effect: { kind: 'payCost', player, count: need.power !== undefined ? 0 : need.count, action }, ctx: { controller: player, targets: [] }, remaining: [], after: 'none' },
  });
  return null;
}

export function payChosen(state: GameState, player: PlayerId, ids: string[], events: GameEvent[], cost?: AbilityCost): void {
  const ps = state.players[player];
  for (const id of ids) {
    const perm = findPermanent(state, id)?.perm;
    if (cost?.tapOther) { if (perm) perm.tapped = true; continue; }
    if (cost?.bounce) { movePermToZone(state, id, cost.bounce.exile ? 'exile' : 'hand', events, { reason: cost.bounce.exile ? 'exile' : 'returnToHand' }); continue; }
    if (cost?.counterFrom) { if (perm) changeCounters(perm, cost.counterFrom.name, -1); continue; }
    if (cost?.exileGy) {
      ps.graveyard.splice(ps.graveyard.indexOf(id), 1);
      ps.exile.push(id);
      events.push({ type: 'cardsMoved', player, cards: [state.cardOf[id] ?? id], from: 'graveyard', to: 'exile', count: 1 });
      continue;
    }
    if (perm) sacrificePermanent(state, perm, events);
    else if (ps.hand.includes(id)) discardCard(state, player, id, events);
  }
}

/** Exile a permanent or a card in a graveyard to pay a cost. */
function exileForCost(state: GameState, id: string, events: GameEvent[]): void {
  if (movePermToZone(state, id, 'exile', events, { reason: 'exile' })) return;
  for (const p of ['p1', 'p2'] as const) {
    const ps = state.players[p];
    if (!ps.graveyard.includes(id)) continue;
    ps.graveyard = ps.graveyard.filter((x) => x !== id);
    ps.exile.push(id);
    events.push({ type: 'cardsMoved', player: p, cards: [state.cardOf[id] ?? id], from: 'graveyard', to: 'exile', count: 1 });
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
  if (action.type === 'autoPay') {
    if (typeof action.on !== 'boolean') throw new ActionError('Say whether to pay automatically');
    if (action.on) delete state.players[player].paysByHand;
    else state.players[player].paysByHand = true;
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

  const tapping = action.type === 'tapForMana' || action.type === 'untapMana';
  if (state.pending && !(tapping && paysChoice(state, player))) {
    if (action.type !== 'resolveChoice') throw new ActionError('Resolve the pending choice first');
    if (state.pending.player !== player) throw new ActionError('That choice belongs to your opponent');
    if (paysChoice(state, player)) delete state.floated;
    const paying = state.pending.resume.effect;
    if (paying.kind === 'payCost') {
      if (action.choiceId !== state.pending.id) throw new ActionError('That choice is no longer pending');
      const pay = action.selected ?? [];
      if (paying.more) {
        const again = withPayment(paying, pay);
        events.push({ type: 'choiceResolved', player, choiceId: state.pending.id });
        state.pending = null;
        if (again) applyActionInPlace(state, player, again, events);
        return;
      }
      if (pay.length !== 0 && paying.count !== 0 && pay.length !== paying.count) throw new ActionError(`Choose ${paying.count}, or none to cancel`);
      events.push({ type: 'choiceResolved', player, choiceId: state.pending.id });
      state.pending = null;
      if (pay.length > 0) applyActionInPlace(state, player, { ...paying.action, pay } as Action, events);
      return;
    }
    const after = completePendingEffect(state, action, events);
    handleAfterChoice(state, after, events);
    return;
  }

  const stackBefore = state.stack.length;
  if (!tapping) delete state.floated;
  switch (action.type) {
    case 'keepHand':
    case 'mulligan':
      throw new ActionError('The game has already started');
    case 'resolveChoice':
      throw new ActionError('There is no pending choice');
    case 'pass': {
      if (state.priority !== player) throw new ActionError('You do not have priority');
      if (state.activePlayer === player && state.step === 'declareAttackers' && !state.combat && requiredAttackers(state, player).length > 0) {
        throw new ActionError('A creature that attacks each combat if able must attack');
      }
      if (state.activePlayer === player && state.step === 'declareAttackers' && !state.combat && someHaveToAttack(state, player).length > 0) throw new ActionError('At least one creature has to attack');
      if (mustDeclareBlocks(state, player)) throw new ActionError('A creature that must block, or be blocked, has to be');
      doPass(state, player, events);
      settle(state, events);
      return;
    }
    case 'playLand': {
      if (typeof action.card !== 'string') throw new ActionError('Missing land card');
      const why = playLandBlockReason(state, player, action.card, action.face);
      if (why) throw new ActionError(why);
      const ps = state.players[player];
      const source = playSource(state, player, action.card)!;
      const from = state.players[source.owner][source.zone];
      if (source.via) ((state.turnFacts ??= {}).playedFrom ??= []).push(source.via);
      const idx = from.indexOf(action.card);
      if (idx < 0) throw new ActionError('That card is not in your hand');
      from.splice(idx, 1);
      if (source.zone === 'exile') ps.playable = ps.playable?.filter((x) => x.id !== action.card);
      if (action.face) setFace(state, action.card, action.face);
      const def = defOf(state, action.card);
      ps.landsPlayedThisTurn++;
      const perm = putCardOntoBattlefield(state, action.card, player, { events, runEtb: true, reason: 'land', owner: source.owner });
      events.push({ type: 'landPlayed', player, card: def.id, permanentId: perm.id, ...(source.zone === 'hand' ? {} : { from: source.zone }) });
      if (def.entersPay && ps.life >= def.entersPay && !state.pending) {
        requestChoice(state, events, {
          player, kind: 'yesNo', purpose: 'may', prompt: `Pay ${def.entersPay} life so ${def.name} enters untapped?`,
          resume: {
            effect: { kind: 'may', player, effects: [{ kind: 'loseLife', player: 'you', amount: def.entersPay }, { kind: 'untap', target: 'self' }], otherwise: [] },
            ctx: { controller: player, sourceId: perm.id, targets: [] }, remaining: [], after: 'none',
          },
        });
      }
      state.consecutivePasses = 0;
      // Playing a land does not use the stack and keeps priority with the active player.
      settle(state, events);
      return;
    }
    case 'castSpell': {
      if (typeof action.card !== 'string') throw new ActionError('Missing spell card');
      startPaying();
      const why = castBlockReason(state, player, action.card, true);
      if (why) throw new ActionError(why);
      // Cards that may be spliced onto it are only known to its definition in hand.
      const def = faceDef(action.extra?.some((x) => x.startsWith('Splice ')) ? defOf(state, action.card) : baseDefOf(state, action.card), action.face);
      if (castsSpecially(def)) {
        if (!castByWay(state, player, action, (v) => variantTargets(state, player, def, v), events)) return;
        triggerSpellCast(state, player, defOf(state, state.stack.at(-1)?.card ?? action.card), events);
        state.priority = opponentOf(player);
        state.consecutivePasses = 0;
        settle(state, events);
        return;
      }
      const same = castVariants(state, player, action.card).filter((v) => (v.face ?? 0) === (action.face ?? 0) && v.x === action.x && !!v.kicked === !!action.kicked && !!v.flashback === !!action.flashback && sameModes(v.modes, action.modes));
      if (!same.length) throw new ActionError('This spell cannot be cast that way');
      const targets = action.targets ?? [];
      const spending = { ...spellSpending(state, player, action.card, def), kicked: !!action.kicked && !!def.cast?.kicker, flashback: !!action.flashback };
      const fits = (v: (typeof same)[number]): string[][] => spendingOn(spending, () => variantTargets(state, player, def, { modes: v.modes, x: v.x, ...(v.price !== undefined ? { price: v.price } : {}) }));
      const variant = same.find((v) => fits(v).some((c) => sameTargets(c, targets))) ?? same[0]!;
      const combos = fits(variant);
      if (!combos.some((c) => sameTargets(c, targets))) {
        throw new ActionError(combos.length === 1 && combos[0]!.length === 0 ? 'This spell takes no targets' : 'Invalid or missing targets for this spell');
      }
      const extra = def.cast?.additional;
      const pay = chosenPayment(state, player, action, extra, action.card, events);
      if (!pay) return;
      const source = variant.flashback ? null : playSource(state, player, action.card);
      // Pay mana (auto-tap).
      if (!spendingOn(spending, () => forSpell(def, () => payManaCost(state, player, variant.cost, events, extra?.tapOther ? pay : [], def.cast?.help as 'convoke' | 'improvise' | undefined)))) throw new ActionError('Not enough mana');
      const ps = state.players[player];
      const copy = def.castFrom === 'prepared';
      const zone = source ? state.players[source.owner][source.zone] : ps.graveyard;
      if (source?.via) ((state.turnFacts ??= {}).playedFrom ??= []).push(source.via);
      const idx = zone.indexOf(action.card);
      if (idx < 0 && !copy) throw new ActionError('That card is not in your hand');
      if (!copy) ((state.turnFacts ??= {}).spells ??= {})[player] = [...(state.turnFacts.spells?.[player] ?? []), def.id];
      const from = copy ? undefined : source?.zone ?? 'graveyard' as const;
      if (!copy) zone.splice(idx, 1);
      if (!copy && source?.zone === 'exile') ps.playable = ps.playable?.filter((x) => x.id !== action.card);
      const card = copy ? makePreparedCopy(state, action.card, action.face!) : action.card;
      if (action.face && !copy) setFace(state, card, action.face);
      if (extra?.life) loseLife(state, player, extra.life, events);
      const stackId = `s${state.nextStackId++}`;
      const item: StackItem = {
        id: stackId, kind: 'spell', controller: player, card, targets: [...targets], ...(copy ? { copy: true } : {}),
        ...(variant.x !== undefined ? { x: variant.x } : {}), ...(variant.modes ? { modes: variant.modes } : {}),
        ...(variant.kicked ? { kicked: true } : {}), ...(variant.flashback || source?.exileAfter ? { flashback: true } : {}), ...(zone === ps.hand ? { fromHand: true } : {}),
        ...(from ? { from } : {}), ...(pay.length ? { paid: pay } : {}),
        ...(source && source.owner !== player ? { owner: source.owner } : {}),
      };
      spendingOn(spending, () => { settlePaid(state, item, events); useNext(state, player, action.card, def); });
      state.stack.push(item);
      payChosen(state, player, pay, events, extra);
      events.push({ type: 'spellCast', player, card: def.id, stackId, targets: [...targets] });
      collectTriggers(state, events);
      triggerWard(state, item);
      triggerSpellCast(state, player, def, events);
      state.priority = opponentOf(player);
      state.consecutivePasses = 0;
      settle(state, events);
      return;
    }
    case 'activateAbility': {
      if (typeof action.permanent !== 'string' || !Number.isInteger(action.ability)) throw new ActionError('Invalid ability activation');
      startPaying();
      const why = activationBlockReason(state, player, action.permanent, action.ability, true);
      if (why) throw new ActionError(why);
      const def = defOf(state, action.permanent);
      const ability = def.activated![action.ability]!;
      const perm = ability.zone ? undefined : findPermanent(state, action.permanent)?.perm;
      // Paying the cost can end what grants the ability.
      const granted = !!state.derived?.[action.permanent];
      const kinds = abilityTargetKinds(ability);
      const combos = targetCombos(state, player, kinds, action.permanent, undefined, def.colors, undefined, action.x);
      const targets = action.targets ?? [];
      if (kinds.length === 0) {
        if (targets.length !== 0) throw new ActionError('This ability takes no targets');
      } else if (!combos.some((c) => sameTargets(c, targets))) {
        throw new ActionError('Invalid or missing targets for this ability');
      }
      const cost = ability.cost;
      const paid = abilityCosts(state, player, action.permanent, ability).find((c) => c.x === action.x && (c.price === undefined || abilityTargets(state, player, action.permanent, ability, c.price, [targets]).length > 0));
      if (!paid) throw new ActionError('Not enough mana');
      const spending = { kind: ability.effects[0]?.kind === 'unlock' ? 'unlock' as const : ability.effects[0]?.kind === 'mark' ? 'level' as const : 'ability' as const, player, def, id: action.permanent, ability };
      const takes = cost.take ? spendingOn(spending, () => payAbilityTakes(state, player, action, cost, paid.mana, events)) : undefined;
      if (takes === null) return;
      const pay = takes ? [] : chosenPayment(state, player, action, cost, action.permanent, events);
      if (!pay) return;
      if (paid.mana && !spendingOn(spending, () => payManaCost(state, player, paid.mana, events, [...(cost.tap ? [action.permanent] : []), ...(cost.tapOther ? pay : []), ...(takes?.exclude ?? [])], cost.waterbend ? 'waterbend' : undefined))) throw new ActionError('Not enough mana');
      donePaying();
      noteActivation(state, player, action.permanent);
      if (cost.life) loseLife(state, player, cost.life, events);
      if (perm) payLoyalty(state, perm, ability, paid.x);
      if (perm && (ability.once || ability.times)) (perm.abilityUses ??= {})[`a${action.ability}`] = (perm.abilityUses[`a${action.ability}`] ?? 0) + 1;
      if (perm && ability.onceEver) (perm.usedModes ??= []).push(-1 - action.ability);
      acting.player = player;
      if (perm && cost.addCounter) putCounters(state, perm, cost.addCounter.name, cost.addCounter.count, events);
      if (perm && cost.counterX) changeCounters(perm, cost.counterX, -(paid.x ?? 0));
      if (cost.discardRandom) randomDiscard(state, player, cost.discardRandom, events);
      if (cost.discardHand) payChosen(state, player, [...state.players[player].hand], events);
      if (cost.tap && perm) {
        if (perm.tapped) throw new ActionError('This permanent is already tapped');
        tapPerm(state, perm, events);
      }
      if (cost.untap && perm) untapPerm(state, perm, events);
      if (cost.granter) runEffects(state, { controller: player, sourceId: action.permanent, targets: [] }, [{ kind: cost.granter.act, target: `id:${cost.granter.id}` }], 'none', events, 'ability');
      if (cost.untapThis && perm) { perm.tapped = false; events.push({ type: 'untapped', player: perm.controller, permanentId: perm.id }); }
      if (cost.exertThis && perm) perm.stunned = true;
      if (cost.millCards) runEffects(state, { controller: player, sourceId: action.permanent, targets: [] }, [{ kind: 'mill', player: 'you', count: cost.millCards }], 'none', events, 'ability');
      if (cost.energy) state.players[player].energy = (state.players[player].energy ?? 0) - cost.energy;
      if (cost.counter && perm) {
        changeCounters(perm, cost.counter.name, -cost.counter.count);
      }
      takes?.finish();
      if (cost.craft) {
        for (const id of [...pay, action.permanent]) exileForCost(state, id, events);
      } else if (cost.crew !== undefined) {
        for (const id of pay) tapPerm(state, findPermanent(state, id)!.perm, events);
        if (perm) noteHelp(state, perm, pay, cost.saddle ? 'saddle' : 'crew', events);
      }
      else payChosen(state, player, pay, events, cost);
      if (perm && cost.bounceSelf) movePermToZone(state, perm.id, 'hand', events, { reason: 'returnToHand' });
      if (perm && cost.exileHere) movePermToZone(state, perm.id, 'exile', events, { reason: 'exile' });
      if (perm && cost.exertSelf) perm.stunned = true;
      if (ability.zone && (cost.discardSelf || cost.exileSelf)) {
        const ps = state.players[player];
        ps[ability.zone].splice(ps[ability.zone].indexOf(action.permanent), 1);
        if (cost.discardSelf) {
          graveyardOf(state, player, action.permanent).push(action.permanent);
          events.push({ type: 'cardDiscarded', player, card: def.id });
        } else {
          ps.exile.push(action.permanent);
          events.push({ type: 'cardsMoved', player, cards: [def.id], from: ability.zone, to: 'exile', count: 1 });
        }
      }
      let sacrificed: ReturnType<typeof movePermToZone> = null;
      if (cost.sacrifice && perm) {
        sacrificed = movePermToZone(state, perm.id, 'graveyard', events, { reason: 'sacrifice' });
      }
      if (isManaAbility(ability) || isSpecialAction(ability)) {
        // Mana abilities do not use the stack.
        if (sacrificed?.to === 'graveyard' && def.cardTypes.includes('creature')) runDiesTrigger(state, sacrificed.controller, action.permanent, def, events);
        // Mana whose colour or amount is still to be settled is counted as it is made.
        const later = !!perm && !!cost.tap && isManaAbility(ability) && ability.effects[0]?.kind !== 'addMana';
        runEffects(state, { controller: player, sourceId: action.permanent, targets: [], ...(paid.x !== undefined ? { x: paid.x } : {}), ...(pay.length ? { paid: pay } : {}), ...(later ? { made: [] } : {}) }, later ? [...ability.effects, { kind: 'tapExtra' }] : ability.effects, 'none', events, 'ability');
        if (perm && cost.tap && !later && isManaAbility(ability)) tappedByHand(state, player, perm, ability, events);
        settle(state, events);
        return;
      }
      const stackId = `s${state.nextStackId++}`;
      const abilityName = ability.name || `${def.name} ability`;
      const item: StackItem = {
        id: stackId, kind: 'ability', controller: player, card: action.permanent, targets: [...targets],
        abilityIndex: action.ability, abilityName, ...(paid.x !== undefined ? { x: paid.x } : {}), ...(pay.length ? { paid: pay } : {}),
        // The abilities of a card with several faces may be different ones by the time this resolves.
        ...(def.faces || def.faceOf ? { effects: ability.effects, targetKinds: kinds } : {}),
        ...(def.transforms ? { turned: perm?.turned ?? 0 } : {}),
        // An ability granted by another permanent resolves even if that permanent has left.
        ...(granted || state.derived?.[action.permanent] ? { effects: ability.effects, targetKinds: kinds } : {}),
      };
      if (paid.mana) spendingOn(spending, () => settlePaid(state, item, events));
      state.stack.push(item);
      triggerWard(state, item);
      events.push({ type: 'abilityActivated', player, permanent: action.permanent, card: def.id, ability: action.ability, name: abilityName, targets: [...targets], stackId, ...(ability.cost.loyalty !== undefined ? { loyalty: true } : {}) });
      // A creature sacrificed as a cost dies: its "when this creature dies" trigger runs.
      if (sacrificed?.to === 'graveyard' && isCreatureCard(def)) runDiesTrigger(state, sacrificed.controller, action.permanent, def, events);
      state.priority = opponentOf(player);
      state.consecutivePasses = 0;
      settle(state, events);
      return;
    }
    case 'tapForMana':
    case 'untapMana': {
      if (!state.pending && state.priority !== player) throw new ActionError('You do not have priority');
      if (action.type === 'untapMana') {
        if (!untapMana(state, player, action.permanent)) throw new ActionError('That can no longer be taken back');
        return;
      }
      if (!tapForMana(state, player, action.permanent, action.mana, events)) throw new ActionError('It cannot be tapped for that mana now');
      settle(state, events);
      // Once something else came of it, such as a trigger, it stays tapped.
      if (events.some((e) => e.type !== 'tapped') || state.stack.length > stackBefore) state.floated!.at(-1)!.fixed = true;
      return;
    }
    case 'special': {
      if (state.priority !== player) throw new ActionError('You do not have priority');
      startPaying();
      if (!doSpecial(state, player, action, events)) return;
      donePaying();
      settle(state, events);
      return;
    }
    case 'declareAttackers': {
      startPaying();
      const why = validateDeclareAttackers(state, player, action.attackers, action.targets);
      if (why) throw new ActionError(why);
      donePaying();
      performDeclareAttackers(state, player, action.attackers, events, action.targets);
      settle(state, events);
      return;
    }
    case 'declareBlockers': {
      startPaying();
      const why = validateDeclareBlockers(state, player, action.blocks);
      if (why) throw new ActionError(why);
      donePaying();
      performDeclareBlockers(state, player, action.blocks, events);
      settle(state, events);
      return;
    }
    default:
      throw new ActionError('Unknown action');
  }
}

/** A permanent was tapped for mana by hand: what that adds, and the event others watch for. */
function tappedByHand(state: GameState, player: PlayerId, perm: Permanent, ability: ActivatedAbility, events: GameEvent[]): void {
  const e = ability.effects[0];
  if (e?.kind !== 'addMana' || (findPermanent(state, perm.id) ?? state.left?.[perm.id]) === undefined) return;
  const extra = extraFromTap(state, player, perm, e.mana);
  if (extra.length) setPool(state, player, [...(state.players[player].mana ?? []), ...extra]);
  if (watchesMana(state)) events.push({ type: 'tappedForMana', player, permanentId: perm.id });
}

export function triggerSpellCast(state: GameState, player: PlayerId, castDef: CardDef, events: GameEvent[]): void {
  if (state.phase !== 'play' || state.pending) return;
  const isCreatureSpell = castDef.cardTypes.includes('creature');
  const isInstantOrSorcery = castDef.cardTypes.includes('instant') || castDef.cardTypes.includes('sorcery');
  // Looked up in one go, as working out keywords is slow; the bonus itself hands out no keywords.
  const prowess = new Set(isCreatureSpell ? [] : reading(state, () => state.players[player].battlefield.filter((perm) => { const def = defOf(state, perm.id); return def.cardTypes.includes('creature') && (def.keywords.includes('prowess') || keywordsOf(state, perm).has('prowess')); }).map((perm) => perm.id)));
  for (const perm of [...state.players[player].battlefield]) {
    if (!findPermanent(state, perm.id)) continue;
    const def = defOf(state, perm.id);
    // Prowess is a keyword trigger on creatures.
    if (prowess.has(perm.id)) {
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

/** Deep copy of plain JSON-like data (much faster than going through JSON text). */
function copyData<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(copyData) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const key in value) {
    const v = value[key];
    if (v !== undefined) out[key] = v !== null && typeof v === 'object' ? copyData(v) : v;
  }
  return out as T;
}

/** Deep-clone a game state.  */
export function cloneState(state: GameState): GameState {
  // Definitions never change once made, so clones share them.
  const { cardDefs, derived, ...rest } = state;
  return { ...copyData(rest), cardDefs: { ...cardDefs }, ...(derived ? { derived } : {}) };
}

/** Apply an action for `player`. Never mutates the input state. */
export function applyAction(state: GameState, player: PlayerId, action: Action): ApplyResult {
  if (player !== 'p1' && player !== 'p2') return { ok: false, error: 'Invalid player' };
  const next = cloneState(state);
  const events: GameEvent[] = [];
  try {
    const act = (): void => applyActionInPlace(next, player, action, events);
    // Passing pays for nothing.
    if (action?.type === 'pass') act();
    else decidedBy(next, player, act);
    // An effect waiting for a choice may already have triggered something.
    collectTriggers(next, events);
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
  return reading(state, () => (state.players[player].paysByHand && !state.pending && state.priority === player ? actionsByHand(state, player) : listActions(state, player)));
}
/** For a player who pays by hand: what they could do after tapping for mana, and what each action still costs them. */
function actionsByHand(state: GameState, player: PlayerId): Action[] {
  const costs = new Map<string, string>();
  const all = new Map(listActions(state, player, costs).map((a) => [JSON.stringify(a), a]));
  const now = fromPool(player, true, () => listActions(state, player, costs));
  const possible = new Set(now.out.map((a) => JSON.stringify(a)));
  const covered = now.helped ? new Set(fromPool(player, false, () => listActions(state, player)).out.map((a) => JSON.stringify(a))) : possible;
  for (const a of now.out) all.set(JSON.stringify(a), a);
  return [...all].map(([key, a]) => {
    const cost = costs.get(key);
    return cost && !covered.has(key) ? { ...a, toPay: { cost, ...(possible.has(key) ? {} : { short: true as const }) } } as Action : a;
  });
}
/** `costs` is filled with the mana that actions cost, by their JSON text. */
function listActions(state: GameState, player: PlayerId, costs?: Map<string, string>): Action[] {
  if (state.phase === 'ended') return [];
  const concede: Action = { type: 'concede' };
  if (state.pending) {
    if (state.pending.player !== player) return [concede];
    return [{ type: 'resolveChoice', choiceId: state.pending.id }, ...(paysChoice(state, player) ? manaActions(state, player) : []), concede];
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
  const add = (a: Action, cost: string): void => { costs?.set(JSON.stringify(a), cost); out.push(a); };
  const ps = state.players[player];
  for (const id of new Set([...ps.hand, ...playableElsewhere(state, player)])) for (const face of landFaces(defOf(state, id))) if (playLandBlockReason(state, player, id, face) === null) out.push({ type: 'playLand', card: id, ...(face ? { face } : {}) });
  for (const id of castableCards(state, player)) {
    if (castBlockReason(state, player, id, true) !== null) continue;
    const def = defOf(state, id);
    for (const { cost, aimed, price, ...how } of castVariants(state, player, id)) {
      for (const targets of variantTargets(state, player, def, { ...how, ...(aimed ? { aimed } : {}), ...(price !== undefined ? { price } : {}) })) {
        add({ type: 'castSpell', card: id, ...how, ...(targets.length ? { targets } : {}) }, cost);
      }
    }
  }
  out.push(...specialActions(state, player, costs), ...manaActions(state, player));
  for (const id of abilitySources(state, player)) {
    const def = defOf(state, id);
    if (!def.activated?.length) continue;
    for (let i = 0; i < def.activated.length; i++) {
      if (activationBlockReason(state, player, id, i, true) !== null) continue;
      const ability = def.activated[i]!;
      const kinds = abilityTargetKinds(ability);
      const byX = kinds.some((k) => usesX(k) || k.includes('"xv"'));
      const combos = byX ? [] : targetCombos(state, player, kinds, id, undefined, def.colors);
      for (const { x, price, mana } of abilityCosts(state, player, id, ability)) for (const targets of byX ? targetCombos(state, player, kinds, id, undefined, def.colors, undefined, x) : abilityTargets(state, player, id, ability, price, combos)) {
        add({ type: 'activateAbility', permanent: id, ability: i, ...(x !== undefined ? { x } : {}), ...(targets.length ? { targets } : {}) }, mana);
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
