// Encrypts a manual (PDF) into the blocks + volumes the site serves.   node scripts/encrypt-manual.mjs <file.pdf> <MODEL> ["Visningsnamn"]
//   -> manuals/<MODEL>/manifest.json + vol-001.bin, vol-002.bin ...   (commit these; to GitHub they are meaningless noise)
//   -> private/manual-keys/<MODEL>.key                                 (the decryption key - git-ignored; NEVER commit it)
// Then paste the printed key into the app: Admin > Modeller > <model> > Manual (it is stored in the database, and only logged-in staff -
// or, if you tick "Offentlig", people scanning the QR code - can fetch it). See modules/manual-crypto.js for the format.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptManual, importKey, newKey, BLOCKS_PER_VOLUME } from '../modules/manual-crypto.js';
import { buildTextIndex } from './lib/pdf-text.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const skipText = process.argv.includes('--no-text');
const ocrArg = process.argv.find((a) => a === '--ocr' || a.startsWith('--ocr='));       // --ocr (English) or --ocr=swe: read the scanned pages with OCR so the assistant can search them
const [input, modelArg, nameArg] = args;
if (!input || !modelArg) { console.error('usage: node scripts/encrypt-manual.mjs <file.pdf> <MODEL> ["Display name"]'); process.exit(2); }
const model = modelArg.toUpperCase();
if (!/^[A-Z0-9][A-Z0-9._-]{0,29}$/.test(model)) { console.error('MODEL must be letters, digits, . _ - (for example IC325)'); process.exit(2); }

const plain = new Uint8Array(fs.readFileSync(input));
if (plain.length < 100 || new TextDecoder('latin1').decode(plain.subarray(0, 8)).indexOf('%PDF-') !== 0) { console.error('that file is not a PDF'); process.exit(1); }

const keyB64 = process.env.MANUAL_KEY || newKey();                      // MANUAL_KEY lets you re-encrypt (e.g. an updated manual) under the same key
const key = await importKey(keyB64);
const { manifest, volumes } = await encryptManual(plain, key, { name: nameArg || path.basename(input, path.extname(input)), blocksPerVolume: BLOCKS_PER_VOLUME });

const dir = path.join(root, 'manuals', model);
fs.mkdirSync(dir, { recursive: true });
for (const f of fs.readdirSync(dir)) if (/^vol-\d{3}\.bin$/.test(f) || f === 'manifest.json') fs.unlinkSync(path.join(dir, f));   // only our own files (the text files are replaced below)
for (const v of volumes) fs.writeFileSync(path.join(dir, v.file), v.data);
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');

const keyDir = path.join(root, 'private', 'manual-keys');
fs.mkdirSync(keyDir, { recursive: true });
fs.writeFileSync(path.join(keyDir, `${model}.key`), keyB64 + '\n');

const mb = (n) => (n / 1048576).toFixed(1);
// the searchable text (for the AI assistant's knowledge): same key, same format, files txt-NNN.bin + text.manifest.json
if (!skipText) {
  const ocr = ocrArg ? async (pages) => { const { ocrPages } = await import('./lib/pdf-ocr.mjs'); console.log(`OCR of ${pages.length} page(s) without text ...`); return ocrPages(plain, pages, { lang: ocrArg.split('=')[1] || 'eng', log: console.log }); } : undefined;
  const t = await buildTextIndex(plain, { model, name: manifest.name, ocr });
  if (t.ocrDone) console.log(`OCR: ${t.ocrDone} page(s) read from images`);
  const tb = new TextEncoder().encode(JSON.stringify(t.json));
  const enc = await encryptManual(tb, key, { name: 'text', prefix: 'txt', blocksPerVolume: BLOCKS_PER_VOLUME });
  for (const f of fs.readdirSync(dir)) if (/^txt-\d{3}\.bin$/.test(f) || f === 'text.manifest.json') fs.unlinkSync(path.join(dir, f));
  for (const v of enc.volumes) fs.writeFileSync(path.join(dir, v.file), v.data);
  fs.writeFileSync(path.join(dir, 'text.manifest.json'), JSON.stringify(enc.manifest, null, 1) + '\n');
  console.log(`text index: ${t.json.pages} pages, ${t.json.chunks.length} passages, ${(tb.length / 1024).toFixed(0)} KB (encrypted: ${(enc.volumes.reduce((n, v) => n + v.data.length, 0) / 1024).toFixed(0)} KB)`);
  if (t.emptyPages.length) console.log(`WARNING: ${t.emptyPages.length} page(s) have no text layer (scanned images?) and cannot be searched: ${t.emptyPages.slice(0, 20).join(', ')}${t.emptyPages.length > 20 ? ' ...' : ''}\n         Run the PDF through OCR first (for example ocrmypdf) and encrypt again.`);
}

console.log(`\n${manifest.name}: ${mb(manifest.bytes)} MB -> ${volumes.length} file(s) in manuals/${model}/ (${mb(volumes.reduce((n, v) => n + v.data.length, 0))} MB)`);
console.log(`SHA-256 of the original: ${manifest.sha256}`);
console.log(`\nKEY for ${model} (also saved in private/manual-keys/${model}.key, which git ignores):\n\n  ${keyB64}\n`);
console.log(`Next: commit manuals/${model}/, then in the app: Admin > Modeller > ${model} > Manual: folder "manuals/${model}", paste the key, tick "Offentlig" only if customers may open it.`);
