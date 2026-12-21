// Test helpers: a real `ws` client with an inbox.
import WebSocket from 'ws';
import { PROTOCOL_VERSION, type ClientMessage, type MessageOf, type ServerMessage } from '@magic-tcg/protocol';

type SM = ServerMessage;
type Waiter = { pred: (m: SM) => boolean; resolve: (m: SM) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

export class TestClient {
  readonly received: SM[] = [];
  private cursor = 0;
  private waiters: Waiter[] = [];
  private listeners: ((m: SM) => void)[] = [];
  closed = false;
  token: string | null = null;

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const m = JSON.parse(data.toString()) as SM;
      if (m.type === 'welcome') this.token = m.sessionToken;
      this.received.push(m);
      for (const l of this.listeners) l(m);
      for (const w of [...this.waiters]) {
        if (w.pred(m)) {
          clearTimeout(w.timer);
          this.waiters.splice(this.waiters.indexOf(w), 1);
          w.resolve(m);
        }
      }
    });
    ws.on('close', () => { this.closed = true; });
  }

  static async connect(port: number, path = '/ws'): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return new TestClient(ws);
  }

  static async hello(port: number): Promise<TestClient> {
    const c = await TestClient.connect(port);
    c.send({ type: 'hello', protocolVersion: PROTOCOL_VERSION });
    await c.next('welcome');
    return c;
  }

  send(m: ClientMessage | Record<string, unknown>): void {
    this.ws.send(JSON.stringify(m));
  }

  sendRaw(s: string): void {
    this.ws.send(s);
  }

  onMessage(fn: (m: SM) => void): void {
    this.listeners.push(fn);
  }

  /** Resolve with the first message of `type` (matching pred) received after the cursor; advances the cursor. */
  next<T extends SM['type']>(type: T, pred: (m: MessageOf<SM, T>) => boolean = () => true, timeoutMs = 8000): Promise<MessageOf<SM, T>> {
    const match = (m: SM) => m.type === type && pred(m as MessageOf<SM, T>);
    for (let i = this.cursor; i < this.received.length; i++) {
      if (match(this.received[i]!)) {
        this.cursor = i + 1;
        return Promise.resolve(this.received[i] as MessageOf<SM, T>);
      }
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error(`timeout waiting for ${type}; last: ${JSON.stringify(this.received.slice(-3)).slice(0, 700)}`));
      }, timeoutMs);
      this.waiters.push({
        pred: match,
        resolve: (m) => { this.cursor = this.received.length; resolve(m as MessageOf<SM, T>); },
        reject, timer,
      });
    });
  }

  /** Wait for a message of `type` satisfying pred, ignoring the cursor (may already have arrived). */
  waitFor<T extends SM['type']>(type: T, pred: (m: MessageOf<SM, T>) => boolean = () => true, timeoutMs = 8000): Promise<MessageOf<SM, T>> {
    const existing = [...this.received].reverse().find((m) => m.type === type && pred(m as MessageOf<SM, T>));
    if (existing) return Promise.resolve(existing as MessageOf<SM, T>);
    return this.next(type, pred, timeoutMs);
  }

  latest<T extends SM['type']>(type: T): MessageOf<SM, T> | undefined {
    for (let i = this.received.length - 1; i >= 0; i--) if (this.received[i]!.type === type) return this.received[i] as MessageOf<SM, T>;
    return undefined;
  }

  count(type: SM['type']): number {
    return this.received.filter((m) => m.type === type).length;
  }

  clear(): void {
    this.received.length = 0;
    this.cursor = 0;
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}
