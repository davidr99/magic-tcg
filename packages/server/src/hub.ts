// Transport-independent message router: sessions, rooms, rate limits.
import { PROTOCOL_VERSION, type ClientMessage, type ServerMessage } from '@magic-tcg/protocol';
import { Room, type RoomEnv, type Session } from './room.js';
import { parseClientMessage } from './validate.js';
import {
  RateLimiter, consoleLogger, makeRoomCode, makeToken, normalizeRoomCode, randomSeed, sanitizeChat, sanitizeName, type Logger,
} from './util.js';

export interface Conn {
  send(msg: ServerMessage): void;
  close(code?: number, reason?: string): void;
}

export interface HubOptions {
  graceMs?: number;
  roomIdleMs?: number;
  roomMaxIdleMs?: number;
  sessionIdleMs?: number;
  rateLimit?: { capacity: number; refillPerSec: number };
  chatRateLimit?: { capacity: number; refillPerSec: number };
  seed?: () => number;
  botStepMs?: number;
  logger?: Logger;
  now?: () => number;
  tap?: RoomEnv['tap'];
}

interface ConnState {
  session: Session | null;
  bucket: RateLimiter;
  chatBucket: RateLimiter;
  lastRateWarn: number;
  dropped: number;
}

export class Hub {
  readonly rooms = new Map<string, Room>();
  readonly sessions = new Map<string, Session>();
  private readonly conns = new Map<Conn, ConnState>();
  private readonly opts: Required<Omit<HubOptions, 'logger' | 'now' | 'seed' | 'tap'>>;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly seed: () => number;
  private readonly tap: RoomEnv['tap'];

  constructor(options: HubOptions = {}) {
    this.opts = {
      graceMs: options.graceMs ?? 120_000,
      roomIdleMs: options.roomIdleMs ?? 15 * 60_000,
      roomMaxIdleMs: options.roomMaxIdleMs ?? 6 * 3600_000,
      sessionIdleMs: options.sessionIdleMs ?? 30 * 60_000,
      rateLimit: options.rateLimit ?? { capacity: 60, refillPerSec: 15 },
      chatRateLimit: options.chatRateLimit ?? { capacity: 6, refillPerSec: 1 },
      botStepMs: options.botStepMs ?? 620,
    };
    this.logger = options.logger ?? consoleLogger;
    this.now = options.now ?? Date.now;
    this.seed = options.seed ?? randomSeed;
    this.tap = options.tap;
  }

  get connectionCount(): number {
    return this.conns.size;
  }

  onConnect(conn: Conn): void {
    const { capacity, refillPerSec } = this.opts.rateLimit;
    this.conns.set(conn, {
      session: null,
      bucket: new RateLimiter(capacity, refillPerSec, this.now),
      chatBucket: new RateLimiter(this.opts.chatRateLimit.capacity, this.opts.chatRateLimit.refillPerSec, this.now),
      lastRateWarn: 0,
      dropped: 0,
    });
  }

  onClose(conn: Conn): void {
    const st = this.conns.get(conn);
    this.conns.delete(conn);
    const session = st?.session;
    if (!session || session.send === null) return;
    if (st && (session as SessionWithConn).conn !== conn) return;
    session.send = null;
    (session as SessionWithConn).conn = null;
    session.lastSeen = this.now();
    try {
      session.room?.disconnected(session);
    } catch (e) {
      this.logger.error('disconnect handling failed', e);
    }
  }

  onMessage(conn: Conn, raw: string): void {
    const st = this.conns.get(conn);
    if (!st) return;
    if (!st.bucket.take()) {
      st.dropped++;
      const t = this.now();
      if (t - st.lastRateWarn > 1000) {
        st.lastRateWarn = t;
        this.safeSend(conn, { type: 'error', code: 'rateLimited', reason: 'Too many messages; slow down' });
      }
      if (st.dropped > 500) conn.close(1008, 'rate limit');
      return;
    }
    const parsed = parseClientMessage(raw);
    if (!parsed.ok) {
      this.safeSend(conn, { type: 'error', code: 'badMessage', reason: parsed.reason });
      return;
    }
    try {
      this.handle(conn, st, parsed.msg);
    } catch (e) {
      this.logger.error(`error handling ${parsed.msg.type}`, e);
      this.safeSend(conn, { type: 'error', code: 'internal', reason: 'Server error while handling that message' });
    }
  }

  private safeSend(conn: Conn, msg: ServerMessage): void {
    try {
      conn.send(msg);
    } catch (e) {
      this.logger.warn('send failed', e);
    }
  }

  private bind(conn: Conn, st: ConnState, session: Session): void {
    const s = session as SessionWithConn;
    if (s.conn && s.conn !== conn) {
      const old = s.conn;
      const oldSt = this.conns.get(old);
      if (oldSt) oldSt.session = null;
      this.safeSend(old, { type: 'error', code: 'badSession', reason: 'This session was opened in another window' });
      old.close(4000, 'replaced');
    }
    s.conn = conn;
    s.send = (msg) => conn.send(msg);
    s.lastSeen = this.now();
    st.session = session;
  }

  private handle(conn: Conn, st: ConnState, msg: ClientMessage): void {
    if (msg.type === 'ping') {
      this.safeSend(conn, { type: 'pong', t: msg.t });
      return;
    }
    if (msg.type === 'hello') {
      if (msg.protocolVersion !== PROTOCOL_VERSION) {
        this.safeSend(conn, { type: 'error', code: 'versionMismatch', reason: `Server speaks protocol ${PROTOCOL_VERSION}; please reload the page` });
        conn.close(1008, 'version');
        return;
      }
      if (st.session) {
        this.safeSend(conn, { type: 'welcome', protocolVersion: PROTOCOL_VERSION, sessionToken: st.session.token, name: st.session.name });
        return;
      }
      const session: SessionWithConn = { token: makeToken(), name: 'Planeswalker', send: null, room: null, seat: null, lastSeen: this.now(), conn: null };
      this.sessions.set(session.token, session);
      this.bind(conn, st, session);
      this.safeSend(conn, { type: 'welcome', protocolVersion: PROTOCOL_VERSION, sessionToken: session.token });
      return;
    }
    if (msg.type === 'reconnect') {
      const session = this.sessions.get(msg.sessionToken);
      if (!session) {
        this.safeSend(conn, { type: 'error', code: 'badSession', reason: 'Session expired' });
        return;
      }
      if (st.session && st.session !== session) this.dropSessionIfIdle(st.session);
      this.bind(conn, st, session);
      this.safeSend(conn, { type: 'welcome', protocolVersion: PROTOCOL_VERSION, sessionToken: session.token, name: session.name });
      if (session.room) session.room.reconnected(session);
      else this.safeSend(conn, { type: 'leftRoom', reason: 'Your seat was released while you were away.' });
      return;
    }

    const session = st.session;
    if (!session) {
      this.safeSend(conn, { type: 'error', code: 'badMessage', reason: 'Send hello first' });
      return;
    }
    session.lastSeen = this.now();

    switch (msg.type) {
      case 'createRoom': {
        session.name = sanitizeName(msg.name);
        session.room?.leave(session, `${session.name} left.`);
        const code = makeRoomCode((c) => this.rooms.has(c));
        const room = this.newRoom(code);
        room.join(session);
        if (msg.vsComputer) room.addComputer(undefined, msg.difficulty ?? 'normal');
        this.logger.info(`room ${code} created${msg.vsComputer ? ` (vs computer, ${msg.difficulty ?? 'normal'})` : ''}`);
        return;
      }
      case 'joinRoom': {
        const code = normalizeRoomCode(msg.code);
        const room = code ? this.rooms.get(code) : undefined;
        if (!room) {
          this.safeSend(conn, { type: 'error', code: 'roomNotFound', reason: 'No room with that code. Check the code and try again.' });
          return;
        }
        if (session.room === room) {
          room.reconnected(session);
          return;
        }
        if (room.occupiedSeats().length >= 2) {
          this.safeSend(conn, { type: 'error', code: 'roomFull', reason: 'That room already has two players' });
          return;
        }
        session.name = sanitizeName(msg.name);
        session.room?.leave(session, `${session.name} left.`);
        room.join(session);
        return;
      }
      case 'leaveRoom': {
        const room = session.room;
        if (room) room.leave(session, `${session.name} left the game and forfeits.`);
        this.safeSend(conn, { type: 'leftRoom' });
        return;
      }
      default:
        break;
    }

    const room = session.room;
    const seat = session.seat;
    if (!room || !seat) {
      this.safeSend(conn, { type: 'error', code: 'notInRoom', reason: 'You are not in a room' });
      return;
    }
    switch (msg.type) {
      case 'selectDeck':
        room.selectDeck(seat, msg.deck);
        return;
      case 'ready':
        room.setReady(seat, msg.ready);
        return;
      case 'gameAction':
        room.act(seat, msg.action);
        return;
      case 'resolveChoice': {
        const { choiceId, selected, yes, option } = msg;
        room.act(seat, { type: 'resolveChoice', choiceId, ...(selected ? { selected } : {}), ...(yes !== undefined ? { yes } : {}), ...(option !== undefined ? { option } : {}) });
        return;
      }
      case 'concede':
        room.act(seat, { type: 'concede' });
        return;
      case 'rematch':
        room.requestRematch(seat);
        return;
      case 'chat': {
        if (!st.chatBucket.take()) {
          this.safeSend(conn, { type: 'error', code: 'rateLimited', reason: 'You are chatting too fast' });
          return;
        }
        const text = sanitizeChat(msg.text);
        if (text) room.chatFrom(seat, text);
        return;
      }
    }
  }

  private newRoom(code: string): Room {
    const room = new Room(code, {
      graceMs: this.opts.graceMs,
      seed: this.seed,
      logger: this.logger,
      now: this.now,
      botStepMs: this.opts.botStepMs,
      onEmpty: (r) => this.removeRoom(r),
      ...(this.tap ? { tap: this.tap } : {}),
    });
    this.rooms.set(code, room);
    return room;
  }

  private removeRoom(room: Room): void {
    room.dispose();
    if (this.rooms.get(room.code) === room) this.rooms.delete(room.code);
    this.logger.info(`room ${room.code} closed`);
  }

  private dropSessionIfIdle(session: Session): void {
    if (!session.room) this.sessions.delete(session.token);
  }

  sweep(): void {
    const t = this.now();
    for (const room of [...this.rooms.values()]) {
      const idle = t - room.lastActivity;
      if (room.isEmpty() || (!room.anyConnected() && idle > this.opts.roomIdleMs) || idle > this.opts.roomMaxIdleMs) {
        for (const seat of room.occupiedSeats()) {
          const s = room.seats[seat]!.session;
          s.room = null;
          s.seat = null;
          s.send?.({ type: 'leftRoom', reason: 'The room was closed after being idle' });
        }
        this.removeRoom(room);
      }
    }
    for (const [token, s] of this.sessions) {
      if (s.send === null && !s.room && t - s.lastSeen > this.opts.sessionIdleMs) this.sessions.delete(token);
    }
  }

  dispose(): void {
    for (const room of this.rooms.values()) room.dispose();
    this.rooms.clear();
    this.sessions.clear();
  }
}

type SessionWithConn = Session & { conn: Conn | null };
