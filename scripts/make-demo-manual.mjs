// Builds a small sample manual (a real, valid 40-page PDF written by hand - no library) and encrypts it as manuals/DEMO/ with the
// FIXED, PUBLIC demo key from modules/demo-manual.js. It exists so demo mode and the tests have a manual to open; it is not a real
// manual and its key is not secret.   node scripts/make-demo-manual.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptManual, importKey } from '../modules/manual-crypto.js';
import { DEMO_MANUAL_KEY, DEMO_FILE_ID } from '../modules/demo-manual.js';
import { buildTextIndex } from './lib/pdf-text.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const latin1 = (s) => Buffer.from(s, 'latin1');

/** A minimal valid PDF: N pages of Helvetica text (WinAnsi, so å ä ö work). */
export function makePdf(pages) {
  const objs = [];                                                    // 1-based object bodies (Buffers)
  const add = (b) => { objs.push(Buffer.isBuffer(b) ? b : latin1(b)); return objs.length; };
  const catalog = add('<< /Type /Catalog /Pages 2 0 R >>');
  add('PLACEHOLDER');                                                 // 2: pages, filled below
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids = [];
  pages.forEach((p) => {
    const esc = (s) => s.replace(/[\\()]/g, '\\$&');
    let y = 780; let c = `BT /F2 20 Tf 56 ${y} Td (${esc(p.title)}) Tj ET\n`; y -= 40;
    for (const line of p.lines) { c += `BT /F1 11 Tf 56 ${y} Td (${esc(line)}) Tj ET\n`; y -= 16; }
    c += `BT /F1 9 Tf 56 30 Td (Demomanual - sida ${p.n}) Tj ET\n`;
    const content = add(Buffer.concat([latin1(`<< /Length ${Buffer.byteLength(c, 'latin1')} >>\nstream\n`), latin1(c), latin1('endstream')]));
    const page = add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`);
    kids.push(page);
  });
  objs[1] = latin1(`<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`);
  const head = latin1('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const parts = [head]; const offsets = []; let pos = head.length;
  objs.forEach((b, i) => { const chunk = Buffer.concat([latin1(`${i + 1} 0 obj\n`), b, latin1('\nendobj\n')]); offsets.push(pos); pos += chunk.length; parts.push(chunk); });
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((o) => { xref += String(o).padStart(10, '0') + ' 00000 n \n'; });
  xref += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
  parts.push(latin1(xref));
  return Buffer.concat(parts);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const topics = ['Säkerhet och varningar', 'Installation', 'Idrifttagning', 'Daglig skötsel', 'Veckoskötsel', 'Hydraulaggregat', 'Blandningspump', 'Ventiler och kulor', 'Kolvtätningar', 'Felsökning'];
  const pages = Array.from({ length: 40 }, (_, i) => {
    const n = i + 1; const t = topics[i % topics.length];
    return { n, title: `Kapitel ${Math.floor(i / 4) + 1}: ${t}`, lines: [
      `Sida ${n}. Detta är en exempeltext i demomanualen - inte en riktig manual.`,
      `Artikelnummer 714.842 Kolvtätning 80 mm byts vid läckage (se avsnitt ${n}.1).`,
      `Artikelnummer 221.250 Oljefilterpatron kontrolleras varje månad.`,
      `Fettpatron 330.015 fylls på enligt serviceschemat.`,
      'Kontrollera ventilsäten och ventilkulor för slitage.',
      'Byt hydraulolja och filterpatron efter 1000 driftstimmar.',
      i % 7 === 0 ? 'OBS! Stäng av och trycklös maskinen innan underhåll.' : 'Rengör maskinen dagligen.',
    ] };
  });
  const pdf = makePdf(pages);
  const key = await importKey(DEMO_MANUAL_KEY);
  const { manifest, volumes } = await encryptManual(new Uint8Array(pdf), key, { name: 'Demomanual (exempel)', blockSize: 4096, blocksPerVolume: 6, fileId: Uint8Array.from(DEMO_FILE_ID) });
  const dir = path.join(root, 'manuals', 'DEMO');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (/^vol-\d{3}\.bin$/.test(f) || f === 'manifest.json') fs.unlinkSync(path.join(dir, f));
  for (const v of volumes) fs.writeFileSync(path.join(dir, v.file), v.data);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');
  fs.writeFileSync(path.join(root, 'icons', '..', 'manuals', 'DEMO', 'demo.pdf.sha256'), manifest.sha256 + '\n');
  const t = await buildTextIndex(pdf, { model: 'DEMO', name: manifest.name });
  const enc = await encryptManual(new TextEncoder().encode(JSON.stringify(t.json)), key, { name: 'text', prefix: 'txt', blockSize: 4096, blocksPerVolume: 6, fileId: Uint8Array.from([0xca, 0xfe, 0xba, 0xbe]) });
  for (const f of fs.readdirSync(dir)) if (/^txt-\d{3}\.bin$/.test(f) || f === 'text.manifest.json') fs.unlinkSync(path.join(dir, f));
  for (const v of enc.volumes) fs.writeFileSync(path.join(dir, v.file), v.data);
  fs.writeFileSync(path.join(dir, 'text.manifest.json'), JSON.stringify(enc.manifest, null, 1) + '\n');
  console.log(`text index: ${t.json.pages} pages, ${t.json.chunks.length} passages, empty pages: ${t.emptyPages.length}`);
  console.log(`manuals/DEMO: ${pdf.length} bytes -> ${volumes.length} volume(s), sha256 ${manifest.sha256.slice(0, 16)}…`);
}
