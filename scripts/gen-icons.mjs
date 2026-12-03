// Draws the app icon (a white "M" on the accent blue) as PNG files with no dependencies - a tiny anti-aliased rasteriser plus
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

function render(size, { rounded, glyph }) {
  const buf = Buffer.alloc(size * size * 4);
  const bg = [0x1a, 0x73, 0xe8]; const radius = rounded ? size * 0.22 : 0;
  // the M as four strokes inside a glyph box (fractions of the size)
  const g = glyph; const L = 0.5 - g / 2; const R = 0.5 + g / 2; const T = 0.5 - g / 2 * 1.05; const B = 0.5 + g / 2 * 1.05;
  const pts = [[L, B, L, T], [L, T, 0.5, 0.5 + g * 0.12], [0.5, 0.5 + g * 0.12, R, T], [R, T, R, B]].map((s) => s.map((v) => v * size));
  const stroke = size * 0.085;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    // 3x3 supersampling for smooth edges
    let cov = 0; let ink = 0;
    for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
      const px = x + (sx + 0.5) / 3; const py = y + (sy + 0.5) / 3;
      let inside = true;
      if (rounded) {
        const cx = Math.min(Math.max(px, radius), size - radius); const cy = Math.min(Math.max(py, radius), size - radius);
        inside = Math.hypot(px - cx, py - cy) <= radius;
      }
      if (inside) { cov++; if (pts.some((s) => segDist(px, py, s[0], s[1], s[2], s[3]) <= stroke / 2)) ink++; }
    }
    const i = (y * size + x) * 4; const a = cov / 9; const f = cov ? ink / cov : 0;
    buf[i] = Math.round(bg[0] * (1 - f) + 255 * f); buf[i + 1] = Math.round(bg[1] * (1 - f) + 255 * f); buf[i + 2] = Math.round(bg[2] * (1 - f) + 255 * f); buf[i + 3] = Math.round(a * 255);
  }
  return buf;
}

const files = [
  ['icon-192.png', 192, { rounded: true, glyph: 0.46 }],
  ['icon-512.png', 512, { rounded: true, glyph: 0.46 }],
  ['icon-maskable-512.png', 512, { rounded: false, glyph: 0.34 }],
  ['apple-touch-icon.png', 180, { rounded: false, glyph: 0.4 }],
];
for (const [name, size, opt] of files) { fs.writeFileSync(path.join(out, name), png(size, render(size, opt))); console.log('wrote icons/' + name); }
