import { describe, expect, it } from 'vitest';
import {
  BOT_DIFFICULTIES, MAX_CHAT_LENGTH, MAX_MESSAGE_BYTES, MAX_NAME_LENGTH, PROTOCOL_VERSION, ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH, type MessageOf, type ServerMessage,
} from '../src/index.js';

describe('protocol constants and types', () => {
  it('defines stable limits and an unambiguous room-code alphabet', () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(MAX_CHAT_LENGTH).toBe(300);
    expect(MAX_NAME_LENGTH).toBe(24);
    expect(MAX_MESSAGE_BYTES).toBe(16 * 1024);
    expect(ROOM_CODE_LENGTH).toBe(5);
    expect(ROOM_CODE_ALPHABET).toHaveLength(31);
    for (const ch of '01ILO') expect(ROOM_CODE_ALPHABET).not.toContain(ch);
    expect(BOT_DIFFICULTIES).toEqual(['easy', 'normal', 'hard']);
  });

  it('narrows server messages by type', () => {
    const msg: ServerMessage = { type: 'pong', t: 42 };
    const pong: MessageOf<ServerMessage, 'pong'> = msg as MessageOf<ServerMessage, 'pong'>;
    expect(pong.t).toBe(42);
  });
});
