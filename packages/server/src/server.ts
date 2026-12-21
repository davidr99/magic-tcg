// HTTP (static client) + WebSocket (/ws) server for Magic TCG.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { MAX_MESSAGE_BYTES, type ServerMessage } from '@magic-tcg/protocol';
import { Hub, type Conn, type HubOptions } from './hub.js';
import { createStaticHandler } from './static.js';
import { consoleLogger } from './util.js';

export interface MagicServerOptions extends HubOptions {
  port?: number;
  host?: string;
  staticDir?: string | null;
  heartbeatMs?: number;
  sweepMs?: number;
  allowedOrigins?: string[];
}

export interface MagicServer {
  http: Server;
  hub: Hub;
  port: number;
  close(): Promise<void>;
}

export { Hub } from './hub.js';
export type { HubOptions, Conn } from './hub.js';

export async function createMagicServer(options: MagicServerOptions = {}): Promise<MagicServer> {
  const logger = options.logger ?? consoleLogger;
  const hub = new Hub({ ...options, logger });
  const serveStatic = createStaticHandler(options.staticDir ?? null);
  const http = createServer((req, res) => {
    try {
      serveStatic(req, res);
    } catch (e) {
      logger.error('static handler failed', e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });
  const alive = new WeakMap<WebSocket, boolean>();

  http.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url ?? '/', 'http://x').pathname;
    } catch {
      /* fallthrough */
    }
    const originOk = !options.allowedOrigins || options.allowedOrigins.includes(req.headers.origin ?? '');
    if (!(pathname === '/ws' || pathname.endsWith('/ws')) || !originOk) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws: WebSocket) => {
    alive.set(ws, true);
    const conn: Conn = {
      send(msg: ServerMessage) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
      },
      close(code?: number, reason?: string) {
        try {
          ws.close(code, reason);
        } catch {
          ws.terminate();
        }
      },
    };
    hub.onConnect(conn);
    ws.on('pong', () => alive.set(ws, true));
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        conn.send({ type: 'error', code: 'badMessage', reason: 'Binary messages are not supported' });
        return;
      }
      const raw = Array.isArray(data) ? Buffer.concat(data).toString('utf8') : data.toString();
      hub.onMessage(conn, raw);
    });
    ws.on('close', () => hub.onClose(conn));
    ws.on('error', (e) => logger.warn('socket error', e.message));
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, options.heartbeatMs ?? 30_000);
  heartbeat.unref();
  const sweeper = setInterval(() => {
    try {
      hub.sweep();
    } catch (e) {
      logger.error('sweep failed', e);
    }
  }, options.sweepMs ?? 60_000);
  sweeper.unref();

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port ?? 3000, options.host, () => {
      http.off('error', reject);
      resolve();
    });
  });
  const port = (http.address() as AddressInfo).port;

  return {
    http,
    hub,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(heartbeat);
        clearInterval(sweeper);
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        hub.dispose();
        http.close(() => resolve());
        http.closeAllConnections?.();
      }),
  };
}
