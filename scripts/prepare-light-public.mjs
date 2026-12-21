// Create packages/client/public-light containing the app shell and bundled curated card faces.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'packages/client/public');
const out = join(root, 'packages/client/public-light');

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'mtg/cards'), { recursive: true });
for (const f of ['favicon.svg', 'manifest.webmanifest']) {
  if (existsSync(join(pub, f))) copyFileSync(join(pub, f), join(out, f));
}
if (existsSync(join(pub, 'icons'))) cpSync(join(pub, 'icons'), join(out, 'icons'), { recursive: true });
if (existsSync(join(pub, 'download'))) cpSync(join(pub, 'download'), join(out, 'download'), { recursive: true });
if (existsSync(join(pub, 'mtg/card-back.svg'))) copyFileSync(join(pub, 'mtg/card-back.svg'), join(out, 'mtg/card-back.svg'));

const manifestPath = join(root, 'scripts/curated-image-manifest.json');
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : [];
let n = 0;
for (const entry of manifest) {
  const src = join(pub, 'mtg/cards', `${entry.id}.jpg`);
  if (existsSync(src)) {
    copyFileSync(src, join(out, 'mtg/cards', `${entry.id}.jpg`));
    n++;
  }
}
console.log(`light public ready: ${n}/${manifest.length} curated images -> ${out}`);
