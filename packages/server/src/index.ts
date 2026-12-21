#!/usr/bin/env node
// Production entry point: `node packages/server/dist/index.js`
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMagicServer } from './server.js';

const here = dirname(fileURLToPath(import.meta.url));
const defaultStatic = resolve(here, '../../client/dist');
const staticDir = process.env.STATIC_DIR ? resolve(process.env.STATIC_DIR) : defaultStatic;
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST || undefined;
const graceSeconds = Number(process.env.RECONNECT_GRACE_SECONDS ?? 120);
const allowedOrigins = process.env.ALLOWED_ORIGINS?.split(',').map((s) => s.trim()).filter(Boolean);

process.on('uncaughtException', (e) => console.error('[magic-tcg] uncaught exception', e));
process.on('unhandledRejection', (e) => console.error('[magic-tcg] unhandled rejection', e));

const server = await createMagicServer({
  port,
  host,
  staticDir: existsSync(staticDir) ? staticDir : null,
  graceMs: Math.max(5, graceSeconds) * 1000,
  ...(allowedOrigins && allowedOrigins.length ? { allowedOrigins } : {}),
});

console.log(`[magic-tcg] listening on http://${host ?? 'localhost'}:${server.port} (WebSocket at /ws)`);
if (!existsSync(staticDir)) console.log(`[magic-tcg] no client build found at ${staticDir}; serving the API only`);

const shutdown = () => {
  console.log('[magic-tcg] shutting down');
  server.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
