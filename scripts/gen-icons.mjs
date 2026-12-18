// Draws the app icon (the Maskinpark mark: a white "M" hose with an orange drop on a blue tile) as PNG files with no dependencies - a tiny anti-aliased rasteriser plus
// a PNG encoder (zlib from Node). Run once; the PNGs are committed:   node scripts/gen-icons.mjs
//   icons/icon-192.png, icons/icon-512.png        - "any" purpose (rounded square)
//   icons/icon-maskable-512.png                   - full bleed, glyph inside the safe zone (Android adaptive icons)
//   icons/apple-touch-icon.png (180)              - iOS home screen (iOS rounds it itself, so full bleed)
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'icons');
fs.mkdirSync(out, { recursive: true });

const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const segDist = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax; const dy = by - ay; const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

// The mark, in a 64-unit grid (the same numbers as logoMark() in js/ui.js): an "M" drawn as one pump hose, its right end dripping a drop of grout.
const MARK = { strokes: [[18, 46, 18, 20], [18, 20, 32, 37], [32, 37, 46, 20], [46, 20, 46, 34]], width: 6.6, drop: [46, 46, 4.6] };
const lerp = (a, b, t) => a + (b - a) * t;

function render(size, { rounded, k }) {
  const buf = Buffer.alloc(size * size * 4);
  const radius = rounded ? size * 0.28 : 0;
  const to = (v) => (0.5 + (v - 32) / 64 * k) * size;               // grid unit -> pixel, k = how much of the tile the mark may use
  const strokes = MARK.strokes.map((s) => s.map(to)); const sw = MARK.width / 64 * k * size;
  const drop = [to(MARK.drop[0]), to(MARK.drop[1]), MARK.drop[2] / 64 * k * size];
  const c0 = [0x4f, 0x93, 0xff]; const c1 = [0x17, 0x47, 0xb8]; const orange = [0xff, 0xa4, 0x3a];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let cov = 0; let ink = 0; let dr = 0;
    for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
      const px = x + (sx + 0.5) / 3; const py = y + (sy + 0.5) / 3;
      let inside = true;
      if (rounded) {
        const cx = Math.min(Math.max(px, radius), size - radius); const cy = Math.min(Math.max(py, radius), size - radius);
        inside = Math.hypot(px - cx, py - cy) <= radius;
      }
      if (!inside) continue;
      cov++;
      if (Math.hypot(px - drop[0], py - drop[1]) <= drop[2]) dr++;
      else if (strokes.some((s) => segDist(px, py, s[0], s[1], s[2], s[3]) <= sw / 2)) ink++;
    }
    const i = (y * size + x) * 4; const a = cov / 9;
    const t = Math.min(1, Math.max(0, ((x + 0.5) + (y + 0.5)) / (2 * size)));
    const bg = [0, 1, 2].map((n) => lerp(c0[n], c1[n], t));
    const fi = cov ? ink / cov : 0; const fd = cov ? dr / cov : 0;
    for (let n = 0; n < 3; n++) buf[i + n] = Math.round(bg[n] * (1 - fi - fd) + 255 * fi + orange[n] * fd);
    buf[i + 3] = Math.round(a * 255);
  }
  return buf;
}

const files = [
  ['icon-192.png', 192, { rounded: true, k: 0.78 }],
  ['icon-512.png', 512, { rounded: true, k: 0.78 }],
  ['icon-maskable-512.png', 512, { rounded: false, k: 0.56 }],
  ['apple-touch-icon.png', 180, { rounded: false, k: 0.66 }],
];
for (const [name, size, opt] of files) { fs.writeFileSync(path.join(out, name), png(size, render(size, opt))); console.log('wrote icons/' + name); }
