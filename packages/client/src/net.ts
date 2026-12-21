// WebSocket connection with automatic reconnect.
import type { ClientMessage, ServerMessage } from '@magic-tcg/protocol';

/** ws(s)://<host>/<app base>/ws — derived from where the app's scripts are served. */
export function socketUrl(): string {
  const scriptUrl = import.meta.url;
  let base: URL;
  try {
    base = new URL('..', scriptUrl);
    if (base.origin !== location.origin) base = new URL('.', location.href);
  } catch {
    base = new URL('.', location.href);
  }
  const url = new URL('ws', base);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.search = '';
  url.hash = '';
  return url.toString();
}

export type ConnStatus = 'connecting' | 'open' | 'closed';

function isOffline(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  } catch {
    return false;
  }
}

export class Connection {
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(
    private readonly url: string,
    private readonly handlers: {
      onOpen: () => void;
      onMessage: (m: ServerMessage) => void;
      onStatus: (s: ConnStatus) => void;
    },
  ) {}

  start(): void {
    this.stopped = false;
    if (isOffline()) {
      this.handlers.onStatus('closed');
      return;
    }
    this.open();
  }

  private open(): void {
    this.handlers.onStatus('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.handlers.onStatus('open');
      this.handlers.onOpen();
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.send({ type: 'ping', t: Date.now() }), 25_000);
    };
    ws.onmessage = (ev) => {
      let m: ServerMessage;
      try {
        m = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        return;
      }
      this.handlers.onMessage(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.handlers.onStatus('closed');
      if (!this.stopped) this.scheduleReconnect();
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  private scheduleReconnect(): void {
    if (this.timer || isOffline()) return;
    const delay = Math.min(8000, 400 * 2 ** this.retry) + Math.random() * 300;
    this.retry++;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.open();
    }, delay);
  }

  nudge(): void {
    if (this.ws || this.stopped || isOffline()) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.retry = 0;
    this.open();
  }

  send(m: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  stop(): void {
    this.stopped = true;
    this.ws?.close();
  }
}
