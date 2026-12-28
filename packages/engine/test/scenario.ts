// Test helpers: build controlled board states from real card definitions.
import {
  applyAction, createGame, getLegalActions, type Action, type CardDef, type GameEvent, type GameState, type Permanent, type PlayerId,
} from '../src/index.js';
import { ALL_CARDS, CARDS_BY_ID, CURATED_IDS } from '@magic-tcg/cards';

export const CARD_ID_BY_NAME: Record<string, string> = Object.fromEntries(ALL_CARDS.map((c) => [c.name, c.id]));

export function cardId(nameOrId: string): string {
  if (CARDS_BY_ID[nameOrId]) return nameOrId;
  const id = CARD_ID_BY_NAME[nameOrId];
  if (!id) throw new Error(`Unknown test card "${nameOrId}"`);
  return id;
}

export interface ScenarioOptions {
  /** Cards the game knows from the start (all of them unless given); others are added as they are put somewhere. */
  cards?: typeof ALL_CARDS;
  p1Hand?: string[];
  p2Hand?: string[];
  p1Board?: string[];
  p2Board?: string[];
  p1Sick?: string[];
  p2Sick?: string[];
  p1Library?: string[];
  p2Library?: string[];
  p1Graveyard?: string[];
  p2Graveyard?: string[];
  p1Exile?: string[];
  p2Exile?: string[];
  p1Life?: number;
  p2Life?: number;
  active?: PlayerId;
  turn?: number;
  step?: GameState['step'];
  p1Tapped?: string[];
  p2Tapped?: string[];
}

export function addCard(state: GameState, player: PlayerId, nameOrId: string): string {
  const id = cardId(nameOrId);
  if (!state.cardDefs[id]) state.cardDefs[id] = CARDS_BY_ID[id]!;
  const inst = `c${state.nextInstance++}`;
  state.cardOf[inst] = id;
  void player;
  return inst;
}

export function addPermanent(state: GameState, player: PlayerId, nameOrId: string, opts: { tapped?: boolean; sick?: boolean; controller?: PlayerId } = {}): string {
  const id = addCard(state, player, nameOrId);
  const def = CARDS_BY_ID[cardId(nameOrId)]!;
  const perm: Permanent = {
    id, owner: player, controller: opts.controller ?? player,
    tapped: !!opts.tapped, summoningSick: !!opts.sick, enteredTurn: state.turn,
    damage: 0, plus1Counters: 0, attachments: [], isToken: !!def.isToken,
  };
  state.players[player].battlefield.push(perm);
  return id;
}

/** Put a card made up for the test onto the battlefield, for rules that no playable card uses. */
export function addCustom(state: GameState, player: PlayerId, def: Partial<CardDef> & { name: string }): string {
  const card = `test:${def.name}`;
  state.cardDefs[card] = {
    id: card, manaCost: null, manaValue: 0, colors: [], typeLine: 'Enchantment', cardTypes: ['enchantment'], supertypes: [], subtypes: [], keywords: [], oracleText: '', ...def,
  } as CardDef;
  const id = `c${state.nextInstance++}`;
  state.cardOf[id] = card;
  state.players[player].battlefield.push({ id, owner: player, controller: player, tapped: false, summoningSick: false, enteredTurn: state.turn, damage: 0, plus1Counters: 0, attachments: [] });
  return id;
}

/** New games, by first player and seed: loading the whole card pool every time is slow. */
const newGames = new Map<string, GameState>();
function newGame(firstPlayer: PlayerId, seed: number, cards = ALL_CARDS): GameState {
  const key = `${firstPlayer} ${seed} ${cards.length}`;
  let made = newGames.get(key);
  if (!made) {
    const mountains = Array(60).fill(CURATED_IDS['Mountain']!);
    made = createGame({ cards, skipDeckValidation: true, skipMulligans: true, firstPlayer, turnLimit: 80 }, [mountains, mountains], seed).state;
    newGames.set(key, made);
  }
  const { cardDefs, ...rest } = made;
  return { ...structuredClone(rest), cardDefs: { ...cardDefs } };
}

export function freshGame(opts: ScenarioOptions = {}, seed = 12345): GameState {
  const state = newGame(opts.active ?? 'p1', seed, opts.cards);
  // Reset to a controlled main phase.
  const active = opts.active ?? 'p1';
  state.phase = 'play';
  state.turn = opts.turn ?? 1;
  state.activePlayer = active;
  state.priority = active;
  state.step = opts.step ?? 'main1';
  state.consecutivePasses = 0;
  state.stack = [];
  state.combat = null;
  state.pending = null;
  state.winner = null;
  state.endReason = null;
  for (const p of ['p1', 'p2'] as const) {
    state.players[p].life = p === 'p1' ? opts.p1Life ?? 20 : opts.p2Life ?? 20;
    state.players[p].hand = [];
    state.players[p].library = [];
    state.players[p].graveyard = [];
    state.players[p].exile = [];
    state.players[p].battlefield = [];
    state.players[p].landsPlayedThisTurn = 0;
    state.players[p].deckOut = false;
  }
  state.mulligan.p1 = { count: 0, kept: true };
  state.mulligan.p2 = { count: 0, kept: true };
  for (const c of opts.p1Hand ?? []) state.players.p1.hand.push(addCard(state, 'p1', c));
  for (const c of opts.p2Hand ?? []) state.players.p2.hand.push(addCard(state, 'p2', c));
  for (const c of opts.p1Board ?? []) addPermanent(state, 'p1', c, { sick: (opts.p1Sick ?? []).includes(c), tapped: (opts.p1Tapped ?? []).includes(c) });
  for (const c of opts.p2Board ?? []) addPermanent(state, 'p2', c, { sick: (opts.p2Sick ?? []).includes(c), tapped: (opts.p2Tapped ?? []).includes(c) });
  for (const c of opts.p1Library ?? []) state.players.p1.library.push(addCard(state, 'p1', c));
  for (const c of opts.p2Library ?? []) state.players.p2.library.push(addCard(state, 'p2', c));
  for (const c of opts.p1Graveyard ?? []) state.players.p1.graveyard.push(addCard(state, 'p1', c));
  for (const c of opts.p2Graveyard ?? []) state.players.p2.graveyard.push(addCard(state, 'p2', c));
  for (const c of opts.p1Exile ?? []) state.players.p1.exile.push(addCard(state, 'p1', c));
  for (const c of opts.p2Exile ?? []) state.players.p2.exile.push(addCard(state, 'p2', c));
  return state;
}

export function play(state: GameState, player: PlayerId, action: Action): { state: GameState; events: GameEvent[] } {
  const r = applyAction(state, player, action);
  if (!r.ok) throw new Error(`Action rejected (${JSON.stringify(action)}): ${r.error}`);
  return { state: r.state, events: r.events };
}

export function expectRejected(state: GameState, player: PlayerId, action: Action): string {
  const r = applyAction(state, player, action);
  if (r.ok) throw new Error(`Expected action to be rejected but it succeeded: ${JSON.stringify(action)}`);
  return r.error;
}

/** Pass priority for whichever player currently has it. */
export function passPriority(state: GameState): GameState {
  if (!state.priority) throw new Error('No priority holder');
  return play(state, state.priority, { type: 'pass' }).state;
}

/** Pass priority until the stack is empty (resolving all pending spells/abilities). */
export function resolveStack(state: GameState): GameState {
  let s = state;
  for (let i = 0; i < 30 && s.stack.length > 0; i++) s = passPriority(s);
  if (s.stack.length > 0) throw new Error('Stack did not resolve');
  return s;
}

/** Play a land for the active player from hand by name. */
export function playLandByName(state: GameState, player: PlayerId, name: string): GameState {
  const id = state.players[player].hand.find((x) => CARDS_BY_ID[state.cardOf[x]!]?.name === name);
  if (!id) throw new Error(`No ${name} in ${player}'s hand`);
  return play(state, player, { type: 'playLand', card: id }).state;
}

/** Find a hand card instance by name. */
export function handCard(state: GameState, player: PlayerId, name: string): string {
  const id = state.players[player].hand.find((x) => CARDS_BY_ID[state.cardOf[x]!]?.name === name);
  if (!id) throw new Error(`No ${name} in ${player}'s hand (has ${state.players[player].hand.map((x) => CARDS_BY_ID[state.cardOf[x]!]?.name).join(', ')})`);
  return id;
}

export function boardCard(state: GameState, player: PlayerId, name: string): Permanent {
  const perm = state.players[player].battlefield.find((x) => CARDS_BY_ID[state.cardOf[x.id]!]?.name === name);
  if (!perm) throw new Error(`No ${name} on ${player}'s battlefield`);
  return perm;
}

export function passUntil(state: GameState, pred: (s: GameState) => boolean, max = 30): GameState {
  let s = state;
  for (let i = 0; i < max && !pred(s); i++) {
    if (s.phase !== 'play' || s.pending || !s.priority) break;
    s = passPriority(s);
  }
  if (!pred(s)) throw new Error(`Condition not reached after ${max} passes (step=${s.step}, turn=${s.turn}, priority=${s.priority}, stack=${s.stack.length})`);
  return s;
}

/** Pass priority until control reaches `step` for the active player (main phases wait for the active player). */
export function reachStep(state: GameState, step: GameState['step']): GameState {
  return passUntil(state, (s) => s.activePlayer === 'p1' && s.step === step && s.priority === 'p1' && s.stack.length === 0 && !s.pending);
}

/** Get the legal actions for a player as a convenience. */
export function legal(state: GameState, player: PlayerId): Action[] {
  return getLegalActions(state, player);
}
