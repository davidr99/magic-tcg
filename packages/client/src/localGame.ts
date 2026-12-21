// Offline single-player session: the authoritative rules engine and the Computer
// opponent run directly in the browser (no WebSocket server required). It emits the
// same ServerMessage stream as the network server, so the existing UI is reused.
import {
  applyAction, createGame, getLegalActions, getPlayerView, redactEvents, validateDeck,
  type Action, type GameEvent, type GameState, type PlayerId,
} from '@magic-tcg/engine';
import {
  ALL_CARDS, CARDS_BY_ID, COMPUTER_NAME, STARTER_DECKS, chooseBotAction, getStarterDeck, validatePlayableDeck,
  type BotDifficulty,
} from '@magic-tcg/cards';
import type { ClientMessage, DeckSelection, RoomPlayer, RoomState, ServerMessage } from '@magic-tcg/protocol';

export interface LocalSessionDeps {
  deliver: (msg: ServerMessage) => void;
  seed?: () => number;
  botStepMs?: number;
  now?: () => number;
}

function actorOf(g: GameState): PlayerId | null {
  if (g.phase === 'ended') return null;
  if (g.pending) return g.pending.player;
  if (g.phase === 'setup') return !g.mulligan.p1.kept ? 'p1' : !g.mulligan.p2.kept ? 'p2' : null;
  return g.priority;
}

export class LocalGameSession {
  readonly code = 'LOCAL';
  private status: 'waiting' | 'playing' | 'finished' = 'waiting';
  private humanName = 'Planeswalker';
  private humanDeck: { selection: DeckSelection; cards: string[]; label: string } | null = null;
  private humanReady = false;
  private botDeckId: string;
  private botDeckCards: string[];
  private game: GameState | null = null;
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wins: Record<PlayerId, number> = { p1: 0, p2: 0 };
  private rematch: Record<PlayerId, boolean> = { p1: false, p2: false };
  private readonly createdAt = Date.now();
  private matchCounter = 0;
  private disposed = false;
  private readonly seed: () => number;
  private readonly botStepMs: number;
  private readonly now: () => number;

  constructor(private readonly difficulty: BotDifficulty, private readonly deps: LocalSessionDeps) {
    this.seed = deps.seed ?? (() => (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
    this.botStepMs = deps.botStepMs ?? 620;
    this.now = deps.now ?? Date.now;
    const first = this.pickBotDeck();
    this.botDeckId = first.id;
    this.botDeckCards = [...first.cards];
  }

  private pickBotDeck() {
    const enabled = STARTER_DECKS.filter((d) => validatePlayableDeck(d.cards).ok);
    const pool = enabled.length ? enabled : STARTER_DECKS;
    const i = Math.abs(Math.trunc(this.seed())) % pool.length;
    return pool[i] ?? pool[0]!;
  }

  open(humanName: string): void {
    this.humanName = humanName.trim() || 'Planeswalker';
    this.broadcastRoom();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  private roomState(): RoomState {
    const players: RoomPlayer[] = [
      {
        seat: 'p1', name: this.humanName, connected: true, ready: this.humanReady,
        deck: this.humanDeck?.label ?? null, deckValid: !!this.humanDeck,
      },
      { seat: 'p2', name: COMPUTER_NAME, connected: true, ready: true, deck: this.botDeckId, deckValid: true },
    ];
    return {
      code: this.code, status: this.status, players, you: 'p1', wins: { ...this.wins },
      rematchRequested: { ...this.rematch }, computerSeat: 'p2', computerDifficulty: this.difficulty,
    };
  }

  private deliver(msg: ServerMessage): void {
    if (this.disposed) return;
    this.deps.deliver(msg);
  }

  private broadcastRoom(): void {
    this.deliver({ type: 'roomState', room: this.roomState() });
  }

  private error(code: Extract<ServerMessage, { type: 'error' }>['code'], reason: string): void {
    this.deliver({ type: 'error', code, reason });
  }

  private matchId(): string {
    return `LOCAL-${this.createdAt}-${this.matchCounter}`;
  }

  private sendGameView(events?: GameEvent[]): void {
    const g = this.game;
    if (!g) return;
    if (events && events.length) this.deliver({ type: 'events', events: redactEvents(events, 'p1'), seq: this.seq });
    const view = getPlayerView(g, 'p1');
    this.deliver({
      type: 'gameView', view, legalActions: getLegalActions(g, 'p1'), pendingChoice: view.pending, seq: this.seq,
    });
  }

  private startGame(): void {
    if (!this.humanDeck) return;
    let created;
    try {
      created = createGame({ cards: ALL_CARDS }, { p1: this.humanDeck.cards, p2: this.botDeckCards }, this.seed() >>> 0);
    } catch (e) {
      this.error('internal', 'The game could not be started. Try another deck.');
      return;
    }
    this.game = created.state;
    this.seq = 1;
    this.status = 'playing';
    this.matchCounter++;
    this.rematch = { p1: false, p2: false };
    this.humanReady = false;
    this.deliver({ type: 'gameStarted', you: 'p1', opponentName: COMPUTER_NAME, firstPlayer: created.state.firstPlayer });
    this.broadcastRoom();
    this.sendGameView(created.events);
    this.scheduleBot(450);
  }

  private scheduleBot(delayMs = this.botStepMs): void {
    if (this.disposed || !this.game || this.status !== 'playing') return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.runBotStep();
    }, delayMs);
  }

  private fallbackBotAction(g: GameState, bot: PlayerId): Action | null {
    if (g.pending && g.pending.player === bot) {
      const ch = g.pending;
      if (ch.kind === 'cards') return { type: 'resolveChoice', choiceId: ch.id, selected: (ch.candidates ?? []).slice(0, ch.min ?? 0).map((c) => c.instanceId) };
      if (ch.kind === 'yesNo') return { type: 'resolveChoice', choiceId: ch.id, yes: false };
      return { type: 'resolveChoice', choiceId: ch.id, option: 0 };
    }
    if (g.phase === 'setup' && !g.mulligan[bot].kept) return { type: 'keepHand' };
    if (g.phase === 'play' && g.priority === bot) return { type: 'pass' };
    return null;
  }

  private runBotStep(): void {
    const g = this.game;
    if (!g || this.status !== 'playing' || this.disposed) return;
    const bot: PlayerId = 'p2';
    const actor = actorOf(g);
    if (actor !== bot) return;
    let action: Action | null = null;
    try {
      action = chooseBotAction(g, bot, this.difficulty);
    } catch {
      action = null;
    }
    if (!action) action = this.fallbackBotAction(g, bot);
    if (!action) return;
    let r = applyAction(g, bot, action);
    if (!r.ok) {
      const fallback = this.fallbackBotAction(g, bot);
      if (fallback) r = applyAction(g, bot, fallback);
    }
    if (!r.ok) {
      const c = applyAction(g, bot, { type: 'concede' });
      if (c.ok) this.commit(c.state, c.events);
      return;
    }
    this.commit(r.state, r.events);
  }

  private commit(state: GameState, events: GameEvent[]): void {
    this.game = state;
    this.seq++;
    this.sendGameView(events);
    if (state.phase === 'ended') this.finish();
    else this.scheduleBot();
  }

  private finish(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const g = this.game!;
    const winner = g.winner as PlayerId;
    this.status = 'finished';
    this.wins[winner]++;
    this.rematch = { p1: false, p2: false };
    this.deliver({
      type: 'gameEnded', winner, reason: g.endReason!, youWon: winner === 'p1', matchId: this.matchId(),
    });
    this.broadcastRoom();
  }

  private humanAct(action: Action): void {
    if (this.status !== 'playing' || !this.game) return this.error('illegalAction', 'No game in progress');
    const g = this.game;
    let r;
    try {
      r = applyAction(g, 'p1', action);
    } catch {
      return this.error('internal', 'The rules engine hit an error processing that action');
    }
    if (!r.ok) return this.error('illegalAction', r.error);
    this.commit(r.state, r.events);
  }

  send(msg: ClientMessage): void {
    if (this.disposed) return;
    switch (msg.type) {
      case 'selectDeck': {
        if (this.status === 'playing') return this.error('illegalAction', 'You cannot change decks during a game');
        let cards: string[];
        let label: string;
        if (msg.deck.kind === 'starter') {
          const sd = getStarterDeck(msg.deck.deckId);
          if (!sd) return this.error('invalidDeck', `Unknown starter deck "${msg.deck.deckId}"`);
          if (!validatePlayableDeck(sd.cards).ok) return this.error('invalidDeck', 'That starter deck is disabled because it contains cards that are not playable');
          cards = [...sd.cards];
          label = sd.id;
        } else {
          const v = validateDeck(msg.deck.cards, CARDS_BY_ID);
          if (!v.ok) return this.error('invalidDeck', v.errors.slice(0, 5).join('; '));
          cards = [...msg.deck.cards];
          label = 'custom';
        }
        this.humanDeck = { selection: msg.deck, cards, label };
        this.humanReady = false;
        this.rematch = { p1: false, p2: false };
        this.broadcastRoom();
        return;
      }
      case 'ready': {
        if (this.status === 'playing') return this.error('illegalAction', 'The game is already running');
        if (msg.ready && !this.humanDeck) return this.error('notReady', 'Choose a deck first');
        this.humanReady = msg.ready;
        if (msg.ready && this.humanDeck) this.startGame();
        else this.broadcastRoom();
        return;
      }
      case 'rematch': {
        if (this.status !== 'finished') return this.error('illegalAction', 'There is no finished game to rematch');
        this.rematch.p1 = true;
        this.rematch.p2 = true;
        const next = this.pickBotDeck();
        this.botDeckId = next.id;
        this.botDeckCards = [...next.cards];
        this.startGame();
        return;
      }
      case 'gameAction':
        this.humanAct(msg.action);
        return;
      case 'resolveChoice': {
        const { choiceId, selected, yes, option } = msg;
        this.humanAct({ type: 'resolveChoice', choiceId, ...(selected ? { selected } : {}), ...(yes !== undefined ? { yes } : {}), ...(option !== undefined ? { option } : {}) });
        return;
      }
      case 'concede':
        this.humanAct({ type: 'concede' });
        return;
      case 'chat': {
        const text = msg.text.trim().slice(0, 300);
        if (text) this.deliver({ type: 'chat', line: { from: 'p1', name: this.humanName, text, at: this.now() } });
        return;
      }
      case 'leaveRoom': {
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        if (this.status === 'playing' && this.game) {
          const r = applyAction(this.game, 'p1', { type: 'concede' });
          if (r.ok) this.commit(r.state, r.events);
        }
        this.disposed = true;
        this.deps.deliver({ type: 'leftRoom' });
        return;
      }
      case 'ping':
        this.deliver({ type: 'pong', t: msg.t });
        return;
      default:
        return;
    }
  }
}
