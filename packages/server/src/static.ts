// Minimal static file server for the built client (with SPA fallback and a small card-image proxy).
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { CATALOGUE_BY_ID, catalogueImageId } from '@magic-tcg/cards';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.apk': 'application/vnd.android.package-archive',
};

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' ws: wss:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
};

async function serveCardImage(cacheDir: string, cardId: string, side: 'front' | 'back', req: IncomingMessage, res: ServerResponse): Promise<void> {
  const entry = CATALOGUE_BY_ID[cardId];
  if (!entry) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Unknown card'); return; }
  const imgId = catalogueImageId(entry);
  if (!imgId) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('No image'); return; }
  const cached = join(cacheDir, `${cardId}${side === 'back' ? '-back' : ''}.jpg`);
  let buf: Buffer | null = null;
  try {
    if (existsSync(cached) && statSync(cached).size > 1000) buf = readFileSync(cached);
  } catch { buf = null; }
  if (!buf) {
    try {
      const url = `https://cards.scryfall.io/normal/${side}/${imgId[0]}/${imgId[1]}/${imgId}.jpg`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15_000);
      const r = await fetch(url, { headers: { 'User-Agent': 'MagicTCG/1.0', Accept: 'image/jpeg' }, signal: ctrl.signal });
      clearTimeout(timer);
      if (!r.ok) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Image unavailable'); return; }
      buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 1000) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Image unavailable'); return; }
      try {
        mkdirSync(cacheDir, { recursive: true });
        writeFileSync(cached, buf);
      } catch { /* cache is best-effort */ }
    } catch {
      if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Image unavailable'); }
      return;
    }
  }
  res.writeHead(200, {
    'Content-Type': 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') res.end();
  else res.end(buf);
}

export function createStaticHandler(rootDir: string | null) {
  const root = rootDir ? resolve(rootDir) : null;
  const hasClient = !!root && existsSync(join(root, 'index.html'));
  const imageCacheDir = root ? join(root, '.img-cache') : '';

  return function handle(req: IncomingMessage, res: ServerResponse): void {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain' });
      res.end('Method not allowed');
      return;
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad request');
      return;
    }
    if (pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (pathname.startsWith('/img/')) {
      const id = pathname.slice('/img/'.length);
      const back = /^[a-z0-9-]{36}-back$/i.test(id);
      if (!back && !/^[a-z0-9-]{36}$/i.test(id)) { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end('Bad card id'); return; }
      void serveCardImage(imageCacheDir, back ? id.slice(0, 36) : id, back ? 'back' : 'front', req, res);
      return;
    }
    if (!hasClient || !root) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
      res.end('Magic TCG server is running, but the client has not been built.\nRun `npm run build` (or use `npm run dev`).\n');
      return;
    }
    if (pathname.includes('\0')) {
      res.writeHead(400);
      res.end();
      return;
    }
    let file = resolve(root, '.' + normalize('/' + pathname));
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(403);
      res.end();
      return;
    }
    let st = safeStat(file);
    if (st?.isDirectory()) {
      file = join(file, 'index.html');
      st = safeStat(file);
    }
    if (!st || !st.isFile()) {
      // SPA fallback for extension-less paths; real 404 for missing assets.
      if (extname(pathname) === '') {
        file = join(root, 'index.html');
        st = safeStat(file);
      }
      if (!st) {
        res.writeHead(404, { 'Content-Type': 'text/plain', ...SECURITY_HEADERS });
        res.end('Not found');
        return;
      }
    }
    const ext = extname(file).toLowerCase();
    const immutable = /[\\/]assets[\\/]/.test(file.slice(root.length));
    // Mark HTML responses as coming from the game server so the client uses the same-origin /img proxy first.
    if (ext === '.html') {
      let html = readFileSync(file, 'utf8');
      html = html.replace('<head>', '<head><meta name="mtg-server" content="1">');
      const body = Buffer.from(html, 'utf8');
      res.writeHead(200, {
        'Content-Type': MIME['.html']!, 'Content-Length': body.length, 'Cache-Control': 'no-cache', ...SECURITY_HEADERS,
      });
      if (req.method === 'HEAD') res.end();
      else res.end(body);
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...SECURITY_HEADERS,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  };
}

function safeStat(p: string) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}
