// Generate PWA icons (PNG) without any image dependencies.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'packages', 'client', 'public', 'icons');
fs.mkdirSync(OUT, { recursive: true });

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y, size);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function lerp(a, b, t) { return a + (b - a) * t; }
function mix(c1, c2, t) { return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)]; }

function starAlpha(px, py, cx, cy, R, r, points = 4) {
  const dx = px - cx, dy = py - cy;
  const ang = Math.atan2(dy, dx);
  const dist = Math.hypot(dx, dy);
  const seg = (Math.PI * 2) / points;
  const a = ((ang % seg) + seg) % seg;
  const half = seg / 2;
  // Star edge radius for this angle.
  const rad = r + ((R - r) * (1 - Math.abs(a - half) / half));
  return Math.max(0, Math.min(1, rad - dist + 0.5));
}

function makeIcon(size) {
  return png(size, (x, y) => {
    const cx = size / 2, cy = size / 2;
    // Rounded-corner transparency.
    const radius = size * 0.2;
    const dx = Math.max(radius - x, x - (size - radius), 0);
    const dy = Math.max(radius - y, y - (size - radius), 0);
    const corner = dx * dx + dy * dy;
    if (corner > radius * radius) return [0, 0, 0, 0];
    const d = Math.hypot(x - cx, y - cy) / (size * 0.5);
    let col = mix([24, 16, 66], [8, 6, 24], Math.min(1, d));
    // Ring.
    if (d > 0.80 && d < 0.88) col = mix([224, 154, 46], [122, 59, 214], (x + y) / (2 * size));
    // Four-point star.
    const a1 = starAlpha(x, y, cx, cy, size * 0.36, size * 0.13, 4);
    const colStar = mix([255, 227, 154], [224, 154, 46], 0.5 * (x + y) / size);
    if (a1 > 0) col = mix(col, colStar, a1);
    // Inner dark diamond + centre gem.
    const a2 = starAlpha(x, y, cx, cy, size * 0.21, size * 0.08, 4);
    if (a2 > 0) col = mix(col, [20, 14, 52], a2);
    const dc = Math.hypot(x - cx, y - cy);
    if (dc < size * 0.055) col = [255, 227, 154];
    return [Math.round(col[0]), Math.round(col[1]), Math.round(col[2]), 255];
  });
}
for (const size of [192, 512]) {
  const buf = makeIcon(size);
  fs.writeFileSync(path.join(OUT, `icon-${size}.png`), buf);
  console.log(`Wrote icons/icon-${size}.png (${buf.length} bytes)`);
}

// Android launcher icons (mdpi..xxxhdpi) when the android/ folder exists.
const ANDROID_RES = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');
if (fs.existsSync(ANDROID_RES)) {
  const densities = [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]];
  for (const [density, size] of densities) {
    const dir = path.join(ANDROID_RES, `mipmap-${density}`);
    fs.mkdirSync(dir, { recursive: true });
    const buf = makeIcon(size);
    fs.writeFileSync(path.join(dir, 'ic_launcher.png'), buf);
    console.log(`Wrote android mipmap-${density}/ic_launcher.png (${buf.length} bytes)`);
  }
}
