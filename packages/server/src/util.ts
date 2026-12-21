import { randomBytes, randomInt } from 'node:crypto';
import { MAX_CHAT_LENGTH, MAX_NAME_LENGTH, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '@magic-tcg/protocol';

// Control characters (C0, DEL, C1), zero-width and bidi-override characters.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

export function sanitizeName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.replace(UNSAFE_CHARS, '').replace(/\s+/g, ' ').trim() : '';
  const cut = [...s].slice(0, MAX_NAME_LENGTH).join('').trim();
  return cut || 'Planeswalker';
}

export function sanitizeChat(raw: string): string {
  const s = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '');
  return [...s.trim()].slice(0, MAX_CHAT_LENGTH).join('').replace(/\n{3,}/g, '\n\n');
}

export function makeRoomCode(exists: (code: string) => boolean): string {
  for (let attempt = 0; attempt < 1000; attempt++) {
    let code = '';
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
    if (!exists(code)) return code;
  }
  throw new Error('Could not allocate a room code');
}

export function normalizeRoomCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.toUpperCase().replace(/[\s-]/g, '');
  if (s.length !== ROOM_CODE_LENGTH) return null;
  for (const ch of s) if (!ROOM_CODE_ALPHABET.includes(ch)) return null;
  return s;
}

export function makeToken(): string {
  return randomBytes(24).toString('base64url');
}

export function randomSeed(): number {
  return randomInt(0, 0x7fffffff);
}

export class RateLimiter {
  private tokens: number;
  private last: number;
  constructor(private readonly capacity: number, private readonly refillPerSec: number, private readonly now: () => number = Date.now) {
    this.tokens = capacity;
    this.last = now();
  }
  take(n = 1): boolean {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) / 1000) * this.refillPerSec);
    this.last = t;
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }
}

export interface Logger {
  info(msg: string, extra?: unknown): void;
  warn(msg: string, extra?: unknown): void;
  error(msg: string, extra?: unknown): void;
}

export const consoleLogger: Logger = {
  info: (m, e) => console.log(`[magic-tcg] ${m}`, ...(e === undefined ? [] : [e])),
  warn: (m, e) => console.warn(`[magic-tcg] ${m}`, ...(e === undefined ? [] : [e])),
  error: (m, e) => console.error(`[magic-tcg] ${m}`, ...(e === undefined ? [] : [e])),
};

export const silentLogger: Logger = { info: () => {}, warn: () => {}, error: () => {} };
