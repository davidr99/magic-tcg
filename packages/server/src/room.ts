// A room: two seats, deck selection, one authoritative game at a time.
import {
  applyAction, createGame, getLegalActions, getPlayerView, opponentOf, redactEvents, validateDeck,
  type Action, type GameEvent, type GameState, type PlayerId,
} from '@magic-tcg/engine';
import { ALL_CARDS, CARDS_BY_ID, COMPUTER_NAME, STARTER_DECKS, chooseBotAction, getStarterDeck, validatePlayableDeck } from '@magic-tcg/cards';
import type { BotDifficulty, ChatLine, DeckSelection, ErrorCode, RoomState, Seat, ServerMessage } from '@magic-tcg/protocol';
import type { Logger } from './util.js';

export interface Session {
  token: string;
  name: string;
  send: ((msg: ServerMessage) => void) | null;
  room: Room | null;
  seat: Seat | null;
  lastSeen: number;
}

export interface RoomEnv {
  graceMs: number;
  seed: () => number;
  logger: Logger;
  now: () => number;
  botStepMs?: number;
  onEmpty: (room: Room) => void;
  tap?: (room: Room, seat: Seat, msg: ServerMessage) => void;
}

interface SeatInfo {
  session: Session;
  ready: boolean;
  deck: DeckSelection | null;
  deckLabel: string | null;
  deckCards: string[] | null;
  disconnectedAt: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const SEATS: Seat[] = ['p1', 'p2'];
const CHAT_HISTORY = 60;

/** The player who must act next, or null when waiting on nobody in particular. */
export function botActor(state: GameState): PlayerId | null {
  if (state.phase === 'ended') return null;
  if (state.pending) return state.pending.player;
  if (state.phase === 'setup') return !state.mulligan.p1.kept ? 'p1' : !state.mulligan.p2.kept ? 'p2' : null;
  return state.priority;
}

export class Room {
  status: 'waiting' | 'playing' | 'finished' = 'waiting';
  readonly seats: Record<Seat, SeatInfo | null> = { p1: null, p2: null };
  game: GameState | null = null;
  seq = 0;
  wins: Record<Seat, number> = { p1: 0, p2: 0 };
  rematch: Record<Seat, boolean> = { p1: false, p2: false };
  chat: ChatLine[] = [];
  lastActivity: number;
  readonly createdAt: number;
  gamesPlayed = 0;
  botSeat: Seat | null = null;
  botDifficulty: BotDifficulty = 'normal';
  private botTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly botStepMs: number;

  constructor(readonly code: string, private readonly env: RoomEnv) {
    this.lastActivity = env.now();
    this.createdAt = env.now();
    this.botStepMs = env.botStepMs ?? 620;
  }

  private send(seat: Seat, msg: ServerMessage): void {
    const s = this.seats[seat];
    if (!s?.session.send) return;
    this.env.tap?.(this, seat, msg);
    try {
      s.session.send(msg);
    } catch (e) {
      this.env.logger.warn(`send failed in room ${this.code}`, e);
    }
  }

  private error(seat: Seat, code: ErrorCode, reason: string): void {
    this.send(seat, { type: 'error', code, reason });
  }

  private touch(): void {
    this.lastActivity = this.env.now();
  }

  occupiedSeats(): Seat[] {
    return SEATS.filter((s) => this.seats[s] !== null);
  }

  isEmpty(): boolean {
    return this.occupiedSeats().length === 0;
  }

  anyConnected(): boolean {
    return this.occupiedSeats().some((s) => this.seats[s]!.session.send !== null);
  }

  roomStateFor(you: Seat): RoomState {
    return {
      code: this.code,
      status: this.status,
      you,
      players: this.occupiedSeats().map((seat) => {
        const s = this.seats[seat]!;
        return {
          seat,
          name: s.session.name,
          connected: seat === this.botSeat ? true : s.session.send !== null,
          ready: s.ready,
          deck: s.deckLabel,
          deckValid: s.deckCards !== null,
        };
      }),
      wins: { ...this.wins },
      rematchRequested: { ...this.rematch },
      computerSeat: this.botSeat,
      computerDifficulty: this.botSeat ? this.botDifficulty : null,
    };
  }

  broadcastRoom(): void {
    for (const seat of this.occupiedSeats()) this.send(seat, { type: 'roomState', room: this.roomStateFor(seat) });
  }

  private systemChat(text: string): void {
    this.pushChat({ from: 'system', name: 'Magic TCG', text, at: this.env.now() });
  }

  private pushChat(line: ChatLine): void {
    this.chat.push(line);
    if (this.chat.length > CHAT_HISTORY) this.chat.splice(0, this.chat.length - CHAT_HISTORY);
    for (const seat of this.occupiedSeats()) this.send(seat, { type: 'chat', line });
  }

  private sendGameView(seat: Seat, events?: GameEvent[]): void {
    const g = this.game;
    if (!g) return;
    if (events && events.length) this.send(seat, { type: 'events', events: redactEvents(events, seat), seq: this.seq });
    const view = getPlayerView(g, seat);
    this.send(seat, {
      type: 'gameView', view, legalActions: getLegalActions(g, seat), pendingChoice: view.pending, seq: this.seq,
    });
  }

  // ---------------------------------------------------------------------------
  // Membership
  // ---------------------------------------------------------------------------

  join(session: Session): Seat | null {
    const free = SEATS.find((s) => this.seats[s] === null);
    if (!free) return null;
    this.seats[free] = { session, ready: false, deck: null, deckLabel: null, deckCards: null, disconnectedAt: null, timer: null };
    session.room = this;
    session.seat = free;
    this.touch();
    this.wins = { p1: 0, p2: 0 };
    this.rematch = { p1: false, p2: false };
    if (this.status === 'finished') {
      this.status = 'waiting';
      this.game = null;
    }
    for (const line of this.chat) this.send(free, { type: 'chat', line });
    this.systemChat(`${session.name} joined the room.`);
    this.broadcastRoom();
    return free;
  }

  addComputer(deckId?: string, difficulty: BotDifficulty = 'normal'): Seat | null {
    if (this.botSeat) return null;
    const free = SEATS.find((s) => this.seats[s] === null);
    if (!free) return null;
    this.botDifficulty = difficulty;
    const deck = this.pickComputerDeck(deckId);
    const botSession: Session = { token: `bot-${this.code}`, name: COMPUTER_NAME, send: null, room: this, seat: free, lastSeen: this.env.now() };
    this.seats[free] = {
      session: botSession, ready: true, deck: { kind: 'starter', deckId: deck.id }, deckLabel: deck.id,
      deckCards: [...deck.cards], disconnectedAt: null, timer: null,
    };
    this.botSeat = free;
    this.touch();
    this.systemChat(`${COMPUTER_NAME} joined the room as your opponent.`);
    this.broadcastRoom();
    return free;
  }

  private pickComputerDeck(preferredId?: string) {
    const enabled = STARTER_DECKS.filter((d) => validatePlayableDeck(d.cards).ok);
    const pool = enabled.length ? enabled : STARTER_DECKS;
    if (preferredId) {
      const picked = pool.find((d) => d.id === preferredId);
      if (picked) return picked;
    }
    const index = Math.abs(Math.trunc(this.env.seed())) % pool.length;
    return pool[index] ?? pool[0]!;
  }

  private resetComputerDeck(): void {
    if (!this.botSeat) return;
    const info = this.seats[this.botSeat];
    if (!info) return;
    const deck = this.pickComputerDeck();
    info.deck = { kind: 'starter', deckId: deck.id };
    info.deckLabel = deck.id;
    info.deckCards = [...deck.cards];
    info.ready = true;
  }

  private removeComputer(): void {
    if (this.botTimer) { clearTimeout(this.botTimer); this.botTimer = null; }
    if (!this.botSeat) return;
    const info = this.seats[this.botSeat];
    if (info?.timer) clearTimeout(info.timer);
    this.seats[this.botSeat] = null;
    this.botSeat = null;
  }

  leave(session: Session, reason: string): void {
    const seat = session.seat;
    if (!seat || this.seats[seat]?.session !== session) return;
    if (this.status === 'playing') this.forfeit(seat, reason);
    const finished = this.status === 'finished';
    const info = this.seats[seat]!;
    if (info.timer) clearTimeout(info.timer);
    this.seats[seat] = null;
    if (this.botSeat === seat) this.botSeat = null;
    else this.removeComputer();
    session.room = null;
    session.seat = null;
    this.touch();
    if (!finished) {
      this.status = 'waiting';
      this.game = null;
      this.wins = { p1: 0, p2: 0 };
      this.rematch = { p1: false, p2: false };
      for (const s of this.occupiedSeats()) this.seats[s]!.ready = false;
    }
    if (this.isEmpty()) {
      this.env.onEmpty(this);
      return;
    }
    this.systemChat(`${session.name} left the room.`);
    this.broadcastRoom();
  }

  disconnected(session: Session): void {
    const seat = session.seat;
    if (!seat) return;
    const info = this.seats[seat];
    if (!info || info.session !== session) return;
    info.disconnectedAt = this.env.now();
    if (info.timer) clearTimeout(info.timer);
    info.timer = setTimeout(() => this.graceExpired(session), this.env.graceMs);
    info.timer.unref?.();
    const other = opponentOf(seat);
    this.send(other, { type: 'opponentDisconnected', graceSeconds: Math.ceil(this.env.graceMs / 1000) });
    this.broadcastRoom();
  }

  private graceExpired(session: Session): void {
    const seat = session.seat;
    if (!seat || this.seats[seat]?.session !== session || session.send !== null) return;
    this.seats[seat]!.timer = null;
    this.env.logger.info(`room ${this.code}: ${seat} did not return in time`);
    if (this.status === 'playing') this.forfeit(seat, `${session.name} did not reconnect in time and forfeits.`);
    this.leave(session, `${session.name} did not reconnect in time.`);
  }

  reconnected(session: Session): void {
    const seat = session.seat;
    if (!seat) return;
    const info = this.seats[seat];
    if (!info || info.session !== session) return;
    if (info.timer) clearTimeout(info.timer);
    info.timer = null;
    const wasAway = info.disconnectedAt !== null;
    info.disconnectedAt = null;
    this.touch();
    this.send(seat, { type: 'roomState', room: this.roomStateFor(seat) });
    for (const line of this.chat) this.send(seat, { type: 'chat', line });
    if (this.game && this.status !== 'waiting') {
      const other = this.seats[opponentOf(seat)];
      this.send(seat, { type: 'gameStarted', you: seat, opponentName: other?.session.name ?? 'Opponent', firstPlayer: this.game.firstPlayer });
      this.sendGameView(seat);
      if (this.game.phase === 'ended' && this.game.winner) {
        this.send(seat, { type: 'gameEnded', winner: this.game.winner, reason: this.game.endReason!, youWon: this.game.winner === seat, matchId: this.matchId() });
      }
    }
    if (wasAway) this.send(opponentOf(seat), { type: 'opponentReconnected' });
    if (this.botSeat && this.game && this.status === 'playing') this.scheduleBot(300);
    this.broadcastRoom();
  }

  dispose(): void {
    if (this.botTimer) { clearTimeout(this.botTimer); this.botTimer = null; }
    for (const seat of SEATS) {
      const t = this.seats[seat]?.timer;
      if (t) clearTimeout(t);
    }
  }

  // ---------------------------------------------------------------------------
  // Lobby
  // ---------------------------------------------------------------------------

  selectDeck(seat: Seat, deck: DeckSelection): void {
    const info = this.seats[seat]!;
    if (this.status === 'playing') return this.error(seat, 'illegalAction', 'You cannot change decks during a game');
    let cards: string[];
    let label: string;
    if (deck.kind === 'starter') {
      const sd = getStarterDeck(deck.deckId);
      if (!sd) return this.error(seat, 'invalidDeck', `Unknown starter deck "${deck.deckId}"`);
      if (!validatePlayableDeck(sd.cards).ok) return this.error(seat, 'invalidDeck', 'That starter deck is disabled because it contains cards that are not playable');
      cards = [...sd.cards];
      label = sd.id;
    } else {
      const v = validateDeck(deck.cards, CARDS_BY_ID);
      if (!v.ok) return this.error(seat, 'invalidDeck', v.errors.slice(0, 5).join('; '));
      cards = [...deck.cards];
      label = 'custom';
    }
    info.deck = deck;
    info.deckCards = cards;
    info.deckLabel = label;
    info.ready = false;
    this.rematch = { p1: false, p2: false };
    this.touch();
    this.broadcastRoom();
  }

  setReady(seat: Seat, ready: boolean): void {
    const info = this.seats[seat]!;
    if (this.status === 'playing') return this.error(seat, 'illegalAction', 'The game is already running');
    if (ready && !info.deckCards) return this.error(seat, 'notReady', 'Choose a deck first');
    info.ready = ready;
    this.touch();
    const both = SEATS.every((s) => this.seats[s]?.ready && this.seats[s]?.deckCards);
    if (both) this.startGame();
    else this.broadcastRoom();
  }

  requestRematch(seat: Seat): void {
    if (this.status !== 'finished') return this.error(seat, 'illegalAction', 'There is no finished game to rematch');
    if (!this.seats[opponentOf(seat)]) return this.error(seat, 'notReady', 'Your opponent has left the room');
    this.rematch[seat] = true;
    this.touch();
    if (this.botSeat) {
      this.rematch[this.botSeat] = true;
      this.resetComputerDeck();
      this.startGame();
      return;
    }
    if (SEATS.every((s) => this.rematch[s])) this.startGame();
    else {
      this.systemChat(`${this.seats[seat]!.session.name} wants a rematch.`);
      this.broadcastRoom();
    }
  }

  chatFrom(seat: Seat, text: string): void {
    this.touch();
    this.pushChat({ from: seat, name: this.seats[seat]!.session.name, text, at: this.env.now() });
  }

  // ---------------------------------------------------------------------------
  // Game
  // ---------------------------------------------------------------------------

  private matchId(): string {
    return `${this.code}-${this.createdAt}-${this.gamesPlayed}`;
  }

  private startGame(): void {
    const p1 = this.seats.p1!;
    const p2 = this.seats.p2!;
    const seed = this.env.seed() >>> 0;
    let created;
    try {
      created = createGame({ cards: ALL_CARDS }, { p1: p1.deckCards!, p2: p2.deckCards! }, seed);
    } catch (e) {
      this.env.logger.error(`room ${this.code}: createGame failed`, e);
      p1.ready = p2.ready = false;
      for (const s of SEATS) this.error(s, 'internal', 'The game could not be started. Try another deck.');
      this.broadcastRoom();
      return;
    }
    this.game = created.state;
    this.seq = 1;
    this.status = 'playing';
    this.gamesPlayed++;
    this.rematch = { p1: false, p2: false };
    p1.ready = p2.ready = false;
    this.touch();
    this.env.logger.info(`room ${this.code}: game ${this.gamesPlayed} started (seed ${seed})`);
    for (const seat of SEATS) {
      this.send(seat, {
        type: 'gameStarted', you: seat, opponentName: this.seats[opponentOf(seat)]!.session.name, firstPlayer: created.state.firstPlayer,
      });
    }
    this.broadcastRoom();
    for (const seat of SEATS) this.sendGameView(seat, created.events);
    this.systemChat(`Game ${this.gamesPlayed} begins. ${this.seats[created.state.firstPlayer]!.session.name} goes first.`);
    if (this.botSeat) this.scheduleBot(500);
  }

  private scheduleBot(delayMs = this.botStepMs): void {
    if (!this.botSeat || !this.game || this.status !== 'playing') return;
    if (this.botTimer) clearTimeout(this.botTimer);
    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      this.runBotStep();
    }, delayMs);
    this.botTimer.unref?.();
  }

  private fallbackBotAction(g: GameState, bot: Seat): Action | null {
    if (g.pending && g.pending.player === bot) {
      const ch = g.pending;
      if (ch.kind === 'cards') {
        return { type: 'resolveChoice', choiceId: ch.id, selected: (ch.candidates ?? []).slice(0, ch.min ?? 0).map((c) => c.instanceId) };
      }
      if (ch.kind === 'yesNo') return { type: 'resolveChoice', choiceId: ch.id, yes: false };
      return { type: 'resolveChoice', choiceId: ch.id, option: 0 };
    }
    if (g.phase === 'setup' && !g.mulligan[bot].kept) return { type: 'keepHand' };
    if (g.phase === 'play' && g.priority === bot) return { type: 'pass' };
    return null;
  }

  private runBotStep(): void {
    const g = this.game;
    const bot = this.botSeat;
    if (!g || !bot || this.status !== 'playing') return;
    if (g.phase === 'ended') return;
    const actor = botActor(g);
    if (actor !== bot) return;

    let action: Action | null = null;
    try {
      action = chooseBotAction(g, bot, this.botDifficulty);
    } catch (e) {
      this.env.logger.warn(`room ${this.code}: bot action selection failed`, e);
      action = null;
    }
    if (!action) {
      this.env.logger.warn(`room ${this.code}: bot chooser returned no action; using fallback`);
      action = this.fallbackBotAction(g, bot);
    }
    if (!action) return;

    let r = applyAction(g, bot, action);
    if (!r.ok) {
      this.env.logger.warn(`room ${this.code}: bot action rejected (${r.error}); using fallback`);
      const fallback = this.fallbackBotAction(g, bot);
      if (fallback) r = applyAction(g, bot, fallback);
    }
    if (!r.ok) {
      this.env.logger.error(`room ${this.code}: bot fallback failed (${r.error}); computer concedes`);
      const c = applyAction(g, bot, { type: 'concede' });
      if (c.ok) this.commit(c.state, c.events);
      return;
    }
    this.commit(r.state, r.events);
  }

  act(seat: Seat, action: Action): void {
    if (this.status !== 'playing' || !this.game) return this.error(seat, 'illegalAction', 'No game in progress');
    let r;
    try {
      r = applyAction(this.game, seat, action);
    } catch (e) {
      this.env.logger.error(`room ${this.code}: engine threw on ${JSON.stringify(action)}`, e);
      return this.error(seat, 'internal', 'The rules engine hit an error processing that action');
    }
    if (!r.ok) return this.error(seat, 'illegalAction', r.error);
    this.commit(r.state, r.events);
  }

  private commit(state: GameState, events: GameEvent[]): void {
    this.game = state;
    this.seq++;
    this.touch();
    for (const seat of SEATS) this.sendGameView(seat, events);
    if (state.phase === 'ended') this.finish();
    else this.scheduleBot();
  }

  private forfeit(seat: Seat, message: string): void {
    if (this.status !== 'playing' || !this.game) return;
    const r = applyAction(this.game, seat, { type: 'concede' });
    if (!r.ok) {
      this.env.logger.error(`room ${this.code}: forfeit failed: ${r.error}`);
      return;
    }
    this.systemChat(message);
    this.commit(r.state, r.events);
  }

  private finish(): void {
    if (this.botTimer) { clearTimeout(this.botTimer); this.botTimer = null; }
    const g = this.game!;
    const winner = g.winner as PlayerId;
    this.status = 'finished';
    this.wins[winner]++;
    this.rematch = { p1: false, p2: false };
    for (const seat of SEATS) this.send(seat, { type: 'gameEnded', winner, reason: g.endReason!, youWon: winner === seat, matchId: this.matchId() });
    const name = this.seats[winner]?.session.name ?? winner;
    this.systemChat(`${name} wins game ${this.gamesPlayed} (${g.endReason}).`);
    this.broadcastRoom();
  }
}
