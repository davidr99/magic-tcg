// Integration harness: every playable card is cast/played at least once, targeted spells are
// given legal targets, pending choices are answered, and every activated ability is activated.
import { describe, expect, it } from 'vitest';
import {
  activationBlockReason, applyAction, castBlockReason, cloneState, createGame, effectiveToughness, getLegalActions, parseManaCost,
  type Action, type CardDef, type GameState,
} from '../src/index.js';
import { ALL_CARDS, CARDS_BY_ID, CURATED_IDS } from '@magic-tcg/cards';

const MOUNTAIN = CURATED_IDS['Mountain']!;
const ID_BY_NAME: Record<string, string> = Object.fromEntries(ALL_CARDS.map((c) => [c.name, c.id]));
const CARD_BY_NAME: Record<string, CardDef> = Object.fromEntries(ALL_CARDS.map((c) => [c.name, c]));

const BASE = createGame(
  { cards: ALL_CARDS, skipDeckValidation: true, skipMulligans: true, firstPlayer: 'p1', turnLimit: 120 },
  [Array(60).fill(MOUNTAIN), Array(60).fill(MOUNTAIN)],
  20261221,
).state;

function blank(): GameState {
  const s = cloneState(BASE);
  s.phase = 'play';
  s.turn = 3;
  s.activePlayer = 'p1';
  s.priority = 'p1';
  s.step = 'main1';
  s.consecutivePasses = 0;
  s.stack = [];
  s.combat = null;
  s.pending = null;
  s.winner = null;
  s.endReason = null;
  s.mulligan = { p1: { count: 0, kept: true }, p2: { count: 0, kept: true } };
  for (const p of ['p1', 'p2'] as const) {
    s.players[p].life = 40;
    s.players[p].hand = [];
    s.players[p].library = [];
    s.players[p].graveyard = [];
    s.players[p].exile = [];
    s.players[p].battlefield = [];
    s.players[p].landsPlayedThisTurn = 0;
    s.players[p].deckOut = false;
  }
  return s;
}

function cardId(nameOrId: string): string {
  if (CARDS_BY_ID[nameOrId]) return nameOrId;
  const id = ID_BY_NAME[nameOrId];
  if (!id) throw new Error(`Unknown card ${nameOrId}`);
  return id;
}

function addCardInstance(s: GameState, nameOrId: string): string {
  const id = cardId(nameOrId);
  if (!s.cardDefs[id]) s.cardDefs[id] = CARDS_BY_ID[id]!;
  const inst = `c${s.nextInstance++}`;
  s.cardOf[inst] = id;
  return inst;
}

function addToHand(s: GameState, p: 'p1' | 'p2', nameOrId: string): string {
  const id = addCardInstance(s, nameOrId);
  s.players[p].hand.push(id);
  return id;
}

function addToLibrary(s: GameState, p: 'p1' | 'p2', cards: string[]): void {
  for (const c of cards) s.players[p].library.push(addCardInstance(s, c));
}

function addToBoard(s: GameState, p: 'p1' | 'p2', nameOrId: string): string {
  const id = addCardInstance(s, nameOrId);
  s.players[p].battlefield.push({
    id, owner: p, controller: p, tapped: false, summoningSick: false, enteredTurn: s.turn,
    damage: 0, plus1Counters: 0, attachments: [],
  });
  return id;
}

/** Add a generic artifact permanent so artifact-targeting spells always have a target. */
function addDummyArtifact(s: GameState): string {
  const defId = 'test:relic';
  if (!s.cardDefs[defId]) {
    s.cardDefs[defId] = {
      id: defId, name: 'Test Relic', manaCost: '{0}', manaValue: 0, colors: [], typeLine: 'Artifact',
      cardTypes: ['artifact'], supertypes: [], subtypes: [], keywords: [], oracleText: '',
    };
  }
  const id = `c${s.nextInstance++}`;
  s.cardOf[id] = defId;
  s.players.p2.battlefield.push({ id, owner: 'p2', controller: 'p2', tapped: false, summoningSick: false, enteredTurn: s.turn, damage: 0, plus1Counters: 0, attachments: [] });
  return id;
}

function landForPip(pip: string): string {
  if (pip === 'W') return 'Plains';
  if (pip === 'U') return 'Island';
  if (pip === 'B') return 'Swamp';
  if (pip === 'R') return 'Mountain';
  if (pip === 'G') return 'Forest';
  if (pip === 'S') return 'Snow-Covered Forest';
  // {2/W}: the coloured half is enough.
  if (/^2\/[WUBRG]$/.test(pip)) return landForPip(pip[2]!);
  return 'Wastes';
}

/** Enough untapped basic lands to pay a mana cost (generic mana is paid with Forests, which can pay any generic cost). */
function addManaLands(s: GameState, p: 'p1' | 'p2', cost: string | null | undefined): void {
  const parsed = parseManaCost(cost);
  if (!parsed.valid) throw new Error(`Unsupported mana cost ${cost}`);
  for (const pip of parsed.pips) addToBoard(s, p, landForPip(pip));
  for (let i = 0; i < parsed.generic; i++) addToBoard(s, p, 'Forest');
}

const LIBRARY_BASICS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Mountain', 'Forest', 'Island', 'Swamp', 'Plains', 'Mountain', 'Forest'];

function addCommonBattlefields(s: GameState, opts: { ownCreature?: boolean } = {}): void {
  if (opts.ownCreature) addToBoard(s, 'p1', 'Grizzly Bears');
  addToBoard(s, 'p2', 'Grizzly Bears');
  addToBoard(s, 'p2', 'Glorious Anthem');
  addToBoard(s, 'p2', 'Mountain');
  addDummyArtifact(s);
  addToLibrary(s, 'p1', LIBRARY_BASICS);
  addToLibrary(s, 'p2', LIBRARY_BASICS);
}

/** Answer every pending choice: select the minimum number of candidates, accept yes/no, option 0. */
function answerAll(s: GameState): GameState {
  let guard = 0;
  while (s.pending && guard++ < 25) {
    const ch = s.pending;
    let action: Action;
    if (ch.kind === 'cards') {
      const selected = (ch.candidates ?? []).slice(0, ch.min ?? 0).map((c) => c.instanceId);
      action = { type: 'resolveChoice', choiceId: ch.id, selected };
    } else if (ch.kind === 'yesNo') {
      action = { type: 'resolveChoice', choiceId: ch.id, yes: true };
    } else {
      action = { type: 'resolveChoice', choiceId: ch.id, option: 0 };
    }
    const r = applyAction(s, ch.player, action);
    if (!r.ok) throw new Error(`pending choice rejected: ${r.error}`);
    s = r.state;
  }
  if (guard >= 25) throw new Error('pending choices did not settle');
  return s;
}

function resolveAll(s: GameState): GameState {
  let guard = 0;
  s = answerAll(s);
  while (s.phase === 'play' && s.stack.length > 0 && guard++ < 40) {
    if (s.pending) { s = answerAll(s); continue; }
    if (!s.priority) break;
    const r = applyAction(s, s.priority, { type: 'pass' });
    if (!r.ok) throw new Error(`pass rejected: ${r.error}`);
    s = r.state;
    s = answerAll(s);
  }
  if (s.stack.length > 0) throw new Error(`stack did not resolve (${s.stack.map((x) => x.card).join(', ')})`);
  return s;
}

function doAction(s: GameState, player: 'p1' | 'p2', action: Action): GameState {
  const r = applyAction(s, player, action);
  if (!r.ok) throw new Error(`action rejected (${JSON.stringify(action)}): ${r.error}`);
  return answerAll(r.state);
}

function testLand(def: CardDef): void {
  let s = blank();
  addToLibrary(s, 'p1', LIBRARY_BASICS);
  const id = addToHand(s, 'p1', def.id);
  s = doAction(s, 'p1', { type: 'playLand', card: id });
  const perm = s.players.p1.battlefield.find((p) => p.id === id);
  if (!perm) throw new Error('land did not enter the battlefield');
  if (def.etb?.length) {
    // ETB triggers (e.g. gain lands) have already run during playLand.
    expect(s.players.p1.life).toBeGreaterThanOrEqual(40);
  }
}

function testCast(def: CardDef): void {
  let s = blank();
  addCommonBattlefields(s, { ownCreature: true });
  addManaLands(s, 'p1', def.manaCost);
  addToLibrary(s, 'p2', LIBRARY_BASICS);
  const handId = addToHand(s, 'p1', def.id);
  if (def.targets?.some((t) => t.for === 'etb' && ['creatureInYourGraveyard', 'instantOrSorceryInYourGraveyard', 'creatureInAnyGraveyard'].includes(t.kind))) {
    s.players.p1.graveyard.push(addCardInstance(s, 'Grizzly Bears'));
  }
  const acts = getLegalActions(s, 'p1').filter((a): a is Extract<Action, { type: 'castSpell' }> => a.type === 'castSpell' && a.card === handId);
  if (acts.length === 0) {
    throw new Error(`not castable: ${castBlockReason(s, 'p1', handId) ?? 'no legal target combination'}`);
  }
  s = doAction(s, 'p1', acts[0]!);
  s = resolveAll(s);
  // "You lose the game" is meant to end it.
  if (s.phase === 'ended' && s.endReason === 'effect' && def.spellEffects?.some((e) => e.kind === 'loseGame')) return;
  if (s.phase === 'ended') throw new Error(`game ended unexpectedly while resolving (${s.endReason})`);
  const isPermanent = def.cardTypes.includes('creature') || def.cardTypes.includes('artifact') || def.cardTypes.includes('enchantment');
  if (isPermanent) {
    const onBoard = s.players.p1.battlefield.some((p) => p.id === handId);
    // "It becomes your choice of a 3/3 creature, ...": it has a size from the start.
    const shaped = def.choose?.some((c) => c.c === 'word' && c.list.every((x) => /^\d+\/[1-9]/.test(x)));
    if (shaped && !onBoard) throw new Error('did not take any of its shapes');
    const zeroToughnessCreature = !shaped && def.cardTypes.includes('creature') && (def.toughness ?? 1) <= 0;
    // A size worked out from the game (domain, life, cards in hand) decides for itself whether the creature survives.
    const own = s.players.p1.battlefield.find((p) => p.id === handId);
    if (def.cardTypes.includes('creature') && /"per":/.test(JSON.stringify(def.static ?? null))) {
      if (own ? effectiveToughness(s, own) <= 0 : !s.players.p1.graveyard.includes(handId)) throw new Error('its toughness and where it ended up do not agree');
      return;
    }
    // Death's Shadow gets -1/-1 for each point of life, so at this much life it dies at once, as printed.
    const shrinksItself = !!def.static?.some((x) => x.kind === 'bonus' && x.to === 'self' && x.toughness < 0) && s.players.p1.graveyard.includes(handId);
    if (!onBoard && !zeroToughnessCreature && !shrinksItself) {
      throw new Error(`permanent did not enter the battlefield (graveyard=${s.players.p1.graveyard.includes(handId)})`);
    }
    if (zeroToughnessCreature && !s.players.p1.graveyard.includes(handId)) {
      throw new Error('0-toughness creature should have entered and then died to state-based actions');
    }
  } else {
    // "Exile this spell", "shuffle this spell into your library", "return this spell to your hand".
    const own = (def.spellEffects ?? []).find((e) => e.kind === 'place' && e.what === 'card');
    // Ending the turn exiles everything on the stack, and paradigm the first spell of its name.
    const ends = JSON.stringify(def.spellEffects ?? []).match(/"kind":"(?:endTurn|paradigm)"/);
    const zone = ends ? 'exile' : own?.kind === 'place' && (own.to === 'exile' || own.to === 'library' || own.to === 'hand') ? own.to : 'graveyard';
    // Back in the hand it may be the card its own random discard hits (Hanabi Blast).
    const discarded = zone === 'hand' && /"discard"/.test(JSON.stringify(def.spellEffects)) && s.players.p1.graveyard.includes(handId);
    // "If you win the flip, return this spell to its owner's hand."
    const returned = (def.spellEffects ?? []).some((e) => e.kind === 'cond' && e.effects.some((x) => x.kind === 'place' && x.what === 'card' && x.to === 'hand')) && s.players.p1.hand.includes(handId);
    // "If return gets more votes, ... then you exile this card."
    const exiled = (def.spellEffects ?? []).some((e) => e.kind === 'cond' && e.effects.some((x) => x.kind === 'place' && x.what === 'card' && x.to === 'exile')) && s.players.p1.exile.includes(handId);
    if (!s.players.p1[zone].includes(handId) && !discarded && !returned && !exiled) throw new Error(`instant/sorcery did not go to the ${zone} after resolving`);
  }
}

function testCounter(def: CardDef): void {
  const kinds = (def.targets ?? []).map((t) => t.kind);
  const oppSpellName = kinds.includes('creatureSpell') ? 'Wind Drake' : 'Divination';
  let s = blank();
  s.activePlayer = 'p2';
  s.priority = 'p2';
  s.turn = 4;
  addManaLands(s, 'p1', def.manaCost);
  addToBoard(s, 'p2', 'Island');
  addToBoard(s, 'p2', 'Island');
  addToBoard(s, 'p2', 'Island');
  addToLibrary(s, 'p1', LIBRARY_BASICS);
  addToLibrary(s, 'p2', LIBRARY_BASICS);
  const oppId = addToHand(s, 'p2', oppSpellName);
  const counterId = addToHand(s, 'p1', def.id);
  const oppCast = getLegalActions(s, 'p2').find((a): a is Extract<Action, { type: 'castSpell' }> => a.type === 'castSpell' && a.card === oppId);
  if (!oppCast) throw new Error('could not set up an opposing spell on the stack');
  let r = applyAction(s, 'p2', oppCast);
  if (!r.ok) throw new Error(`opposing spell rejected: ${r.error}`);
  s = answerAll(r.state);
  if (s.stack.length === 0) throw new Error('opposing spell resolved before the counterspell could be cast');
  const counterCast = getLegalActions(s, 'p1').find((a): a is Extract<Action, { type: 'castSpell' }> => a.type === 'castSpell' && a.card === counterId);
  if (!counterCast) throw new Error(`counter card not castable: ${castBlockReason(s, 'p1', counterId) ?? 'no legal target'}`);
  r = applyAction(s, 'p1', counterCast);
  if (!r.ok) throw new Error(`counter cast rejected: ${r.error}`);
  s = resolveAll(answerAll(r.state));
  if (s.phase === 'ended') throw new Error(`game ended unexpectedly (${s.endReason})`);
  if (!s.players.p1.graveyard.includes(counterId)) throw new Error('counterspell did not end up in the graveyard');
}

function testAbilities(def: CardDef): void {
  if (!def.activated?.length) return;
  for (let idx = 0; idx < def.activated.length; idx++) {
    const ability = def.activated[idx]!;
    let s = blank();
    addManaLands(s, 'p1', ability.cost.mana);
    addCommonBattlefields(s, { ownCreature: true });
    addToLibrary(s, 'p1', LIBRARY_BASICS);
    const sourceId = addToBoard(s, 'p1', def.id);
    const acts = getLegalActions(s, 'p1').filter((a): a is Extract<Action, { type: 'activateAbility' }> => a.type === 'activateAbility' && a.permanent === sourceId && a.ability === idx);
    if (acts.length === 0) {
      throw new Error(`ability ${idx} (${ability.name ?? 'unnamed'}) has no legal activation: ${activationBlockReason(s, 'p1', sourceId, idx) ?? 'no legal target combination'}`);
    }
    s = doAction(s, 'p1', acts[0]!);
    s = resolveAll(s);
    // "Target player loses the game" is meant to end it.
    if (s.phase === 'ended' && s.endReason === 'effect' && ability.effects.some((e) => e.kind === 'loseGame')) continue;
    if (s.phase === 'ended') throw new Error(`game ended while activating ability ${idx} (${s.endReason})`);
  }
}

/** Cards using query targets, triggers or casting options are covered by the every-card slices instead. */
const SIMPLE_CARDS = ALL_CARDS.filter((d) => !d.triggers && !d.cast && !d.entersCounters && !/q:\{|\{[WUBRG]\/|\{X\}/.test(JSON.stringify([d.manaCost, d.targets, d.spellEffects, d.static, d.activated, d.faces]))
  && (d.activated ?? []).every((a) => !a.zone && !a.if && Object.keys(a.cost).every((k) => ['mana', 'tap', 'sacrifice', 'life'].includes(k))));

describe('every simple playable card can be played', () => {
  it('casts/plays all playable cards and activates every activated ability without error', () => {
    const failures: string[] = [];
    let tested = 0;
    for (const def of SIMPLE_CARDS) {
      tested++;
      try {
        if (def.cardTypes.includes('land')) testLand(def);
        else if (def.spellEffects?.some((e) => e.kind === 'counterSpell' || e.kind === 'counterUnlessPay')) testCounter(def);
        else testCast(def);
        testAbilities(def);
      } catch (e) {
        failures.push(`${def.name} [${def.id}]: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    expect(tested).toBeGreaterThan(1500);
    expect(failures.length, failures.slice(0, 50).join("\n")).toBe(0);
  });
});

describe('ETB-targeted permanents', () => {
  it('can be cast onto an empty board when their ETB trigger has no legal target', () => {
    const failures: string[] = [];
    const etbOnly = ALL_CARDS.filter((d) => (d.targets?.length ?? 0) > 0 && d.targets!.every((t) => t.for === 'etb'));
    for (const def of etbOnly) {
      try {
        let s = blank();
        addManaLands(s, 'p1', def.manaCost);
        addToLibrary(s, 'p1', LIBRARY_BASICS);
        addToLibrary(s, 'p2', LIBRARY_BASICS);
        const handId = addToHand(s, 'p1', def.id);
        const acts = getLegalActions(s, 'p1').filter((a) => a.type === 'castSpell' && a.card === handId);
        const needsTarget = def.targets!.some((t) => !['creatureInYourGraveyard', 'instantOrSorceryInYourGraveyard', 'creatureInAnyGraveyard', 'creature', 'otherCreature', 'opponentCreature', 'creatureYouControl', 'nonlandPermanent', 'artifact', 'enchantment', 'artifactOrEnchantment'].includes(t.kind));
        if (acts.length === 0) throw new Error(`not castable: ${castBlockReason(s, 'p1', handId)}`);
        if (!needsTarget && acts.some((a) => a.type === 'castSpell' && (a.targets?.length ?? 0) > 0)) throw new Error('unexpected target');
        s = resolveAll(doAction(s, 'p1', acts[0]!));
        if (!s.players.p1.battlefield.some((p) => p.id === handId)) throw new Error('did not enter the battlefield');
      } catch (e) {
        failures.push(`${def.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    expect(etbOnly.length).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  });
});
