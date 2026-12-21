// Download the locally bundled card images (curated cards used by starter decks
// and featured cards) into packages/client/public/mtg/cards/<id>.jpg.
// Usage: node scripts/sync-card-assets.mjs [--force]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = path.join(ROOT, 'scripts', 'curated-image-manifest.json');
const OUT = path.join(ROOT, 'packages', 'client', 'public', 'mtg', 'cards');
if (!fs.existsSync(MANIFEST)) {
  console.error('Missing scripts/curated-image-manifest.json. Run `npm run cards:build` first.');
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const force = process.argv.includes('--force');
fs.mkdirSync(OUT, { recursive: true });

let downloaded = 0, skipped = 0, failed = 0;
const queue = [...manifest];
async function worker() {
  while (queue.length) {
    const entry = queue.shift();
    const dest = path.join(OUT, `${entry.id}.jpg`);
    if (!force && fs.existsSync(dest) && fs.statSync(dest).size > 1000) { skipped++; continue; }
    const url = `https://cards.scryfall.io/normal/front/${entry.id[0]}/${entry.id[1]}/${entry.imageId || entry.id}.jpg`;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'MagicTCG/1.0', Accept: 'image/jpeg' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1000) throw new Error('empty image');
      fs.writeFileSync(dest, buf);
      downloaded++;
      await new Promise((r) => setTimeout(r, 90));
    } catch (e) {
      failed++;
      console.warn(`failed ${entry.name} (${entry.id}): ${e.message}`);
    }
  }
}
await Promise.all(Array.from({ length: 4 }, () => worker()));
console.log(`Curated card images: ${downloaded} downloaded, ${skipped} already present, ${failed} failed (of ${manifest.length}).`);
if (failed > 0) process.exit(1);
