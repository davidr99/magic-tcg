// Fast production client build for the Android bundle / local testing:
// bundles the app shell and curated card art without the full public directory.
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const run = (args, env = {}) => {
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

run([join(root, 'scripts/prepare-light-public.mjs')]);
run([join(root, 'node_modules/vite/bin/vite.js'), 'build', 'packages/client'], { MTCG_LIGHT: '1' });
run([join(root, 'scripts/build-sw.mjs')]);
