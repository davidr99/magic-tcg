// Assemble the lightweight web bundle bundled inside the Android APK:
// app shell (HTML/JS/CSS/manifest/icons) + card back + the curated card faces
// that the starter decks and featured cards use. Other catalogue art falls back to the CDN when online.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'packages/client/dist');
const www = join(root, 'android/app/src/main/assets/www');

if (!existsSync(dist)) {
  console.error('packages/client/dist not found - run `npm run build` first');
  process.exit(1);
}

rmSync(www, { recursive: true, force: true });
mkdirSync(join(www, 'assets'), { recursive: true });
mkdirSync(join(www, 'icons'), { recursive: true });
mkdirSync(join(www, 'mtg/cards'), { recursive: true });

for (const f of ['index.html', 'manifest.webmanifest', 'favicon.svg']) {
  const src = join(dist, f);
  if (existsSync(src)) copyFileSync(src, join(www, f));
}
if (existsSync(join(dist, 'icons'))) cpSync(join(dist, 'icons'), join(www, 'icons'), { recursive: true });
for (const f of readdirSync(join(dist, 'assets'))) {
  if (/\.(js|css|woff2?|svg|png|webp)$/i.test(f)) copyFileSync(join(dist, 'assets', f), join(www, 'assets', f));
}
if (existsSync(join(dist, 'mtg/card-back.svg'))) copyFileSync(join(dist, 'mtg/card-back.svg'), join(www, 'mtg/card-back.svg'));

const manifestPath = join(root, 'scripts/curated-image-manifest.json');
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : [];
let images = 0;
for (const entry of manifest) {
  const src = join(dist, 'mtg/cards', `${entry.id}.jpg`);
  if (existsSync(src)) {
    copyFileSync(src, join(www, 'mtg/cards', `${entry.id}.jpg`));
    images++;
  }
}

let bytes = 0;
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else bytes += st.size;
  }
};
walk(www);
console.log(`android assets ready: ${images}/${manifest.length} curated images, ${(bytes / 1024 / 1024).toFixed(1)} MB in ${www}`);
