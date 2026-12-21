// @magic-tcg/protocol — WebSocket message types between browser client and server.
// Types only (plus constants). All messages are JSON objects with a `type` field.
import type { Action, ChoiceView, EndReason, GameEvent, PlayerId, PlayerView } from '@magic-tcg/engine';

/** Bump when a message shape changes incompatibly. Sent in `hello` / `welcome`. */
export const PROTOCOL_VERSION = 1;
export const MAX_CHAT_LENGTH = 300;
export const MAX_NAME_LENGTH = 24;
/** Room codes use this alphabet (no 0/O, 1/I/L ambiguity). */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 5;
export const MAX_MESSAGE_BYTES = 16 * 1024;

export type Seat = PlayerId;

export type DeckSelection =
  | { kind: 'starter'; deckId: string }
  | { kind: 'custom'; cards: string[] };

export type BotDifficulty = 'easy' | 'normal' | 'hard';
export const BOT_DIFFICULTIES: readonly BotDifficulty[] = ['easy', 'normal', 'hard'];

export interface RoomPlayer {
  seat: Seat;
  name: string;
  connected: boolean;
  ready: boolean;
  deck: string | null;
  deckValid: boolean;
}

export type RoomStatus = 'waiting' | 'playing' | 'finished';

export interface RoomState {
  code: string;
  status: RoomStatus;
  players: RoomPlayer[];
  you: Seat;
  wins: Record<Seat, number>;
  rematchRequested: Record<Seat, boolean>;
  computerSeat?: Seat | null;
  computerDifficulty?: BotDifficulty | null;
}

export interface ChatLine {
  from: Seat | 'system';
  name: string;
  text: string;
  at: number;
}

export type ClientMessage =
  | { type: 'hello'; protocolVersion: number }
  | { type: 'createRoom'; name: string; vsComputer?: boolean; difficulty?: BotDifficulty }
  | { type: 'joinRoom'; code: string; name: string }
  | { type: 'selectDeck'; deck: DeckSelection }
  | { type: 'ready'; ready: boolean }
  | { type: 'gameAction'; action: Action }
  | { type: 'resolveChoice'; choiceId: string; selected?: string[]; yes?: boolean; option?: number }
  | { type: 'concede' }
  | { type: 'rematch' }
  | { type: 'chat'; text: string }
  | { type: 'reconnect'; sessionToken: string }
  | { type: 'leaveRoom' }
  | { type: 'ping'; t: number };

export type ClientMessageType = ClientMessage['type'];

export type ErrorCode =
  | 'badMessage' | 'versionMismatch' | 'roomNotFound' | 'roomFull' | 'notInRoom' | 'invalidDeck' | 'notReady'
  | 'illegalAction' | 'badSession' | 'rateLimited' | 'internal';

export type ServerMessage =
  | { type: 'welcome'; protocolVersion: number; sessionToken: string; name?: string }
  | { type: 'roomState'; room: RoomState }
  | { type: 'leftRoom'; reason?: string }
  | { type: 'gameStarted'; you: Seat; opponentName: string; firstPlayer: Seat }
  | { type: 'gameView'; view: PlayerView; legalActions: Action[]; pendingChoice: ChoiceView | null; seq: number }
  | { type: 'events'; events: GameEvent[]; seq: number }
  | { type: 'error'; code: ErrorCode; reason: string }
  | { type: 'opponentDisconnected'; graceSeconds: number }
  | { type: 'opponentReconnected' }
  | { type: 'gameEnded'; winner: Seat; reason: EndReason; youWon: boolean; matchId: string }
  | { type: 'chat'; line: ChatLine }
  | { type: 'pong'; t: number };

export type ServerMessageType = ServerMessage['type'];

export type MessageOf<U extends { type: string }, T extends U['type']> = Extract<U, { type: T }>;
