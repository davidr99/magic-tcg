// `npm run dev`: builds the shared packages, then runs (1) tsc in watch mode for the
// server, (2) the game server with --watch on port 3000, and (3) the Vite dev server
// on port 5173, which proxies /ws to the game server. Open http://localhost:5173.
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;
const tsc = join(root, 'node_modules/typescript/bin/tsc');
const vite = join(root, 'node_modules/vite/bin/vite.js');
const projects = ['packages/engine', 'packages/cards', 'packages/protocol', 'packages/server'];

console.log('[dev] building engine, cards, protocol and server.');
const first = spawnSync(node, [tsc, '-b', ...projects], { cwd: root, stdio: 'inherit' });
if (first.status !== 0) process.exit(first.status ?? 1);

const children = [];
function run(name, args, opts = {}) {
  const child = spawn(node, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...opts.env } });
  child.on('exit', (code) => {
    console.log(`[dev] ${name} exited (${code})`);
    shutdown(code ?? 0);
  });
  children.push(child);
}
let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (!c.killed) c.kill();
  setTimeout(() => process.exit(code), 300);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

run('tsc --watch', [tsc, '-b', '-w', '--preserveWatchOutput', ...projects]);
run('server', ['--watch', 'packages/server/dist/index.js'], { env: { PORT: process.env.PORT ?? '3000' } });
run('vite', [vite, 'packages/client']);
console.log('[dev] open http://localhost:5173 (use a second browser tab or window as your opponent)');
