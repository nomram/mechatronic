// Gives a manual a light copy that opens fast, and keeps the original next to it as the "HQ" version.
//   MANUAL_KEY=<the manual's key> node scripts/make-lite-manual.mjs <folder under manuals/>      (needs: npm i --no-save pdf-lib sharp)
//   before: manuals/X = the original            after: manuals/X = light copy, manuals/X-HQ = the original (same key), manuals/hq.json lists the X-HQ folders
// The key is the same for both, so nothing changes in the database. If the light copy would not be clearly smaller, nothing is changed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReader, encryptManual, importKey, validateManifest, BLOCKS_PER_VOLUME } from '../modules/manual-crypto.js';
import { makeLite } from './lib/pdf-lite.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const folder = (process.argv[2] || '').replace(/^manuals[\\/]/, '').replace(/[\\/]+$/, '');
if (!/^[A-Za-z0-9._-]{1,40}$/.test(folder) || folder.endsWith('-HQ')) { console.error('usage: MANUAL_KEY=... node scripts/make-lite-manual.mjs <folder>'); process.exit(2); }
const keyB64 = process.env.MANUAL_KEY || ''; if (!/^[A-Za-z0-9_-]{43}=?$/.test(keyB64)) { console.error('MANUAL_KEY is missing or not a key'); process.exit(2); }
const dir = path.join(root, 'manuals', folder); const hq = dir + '-HQ';
const src = fs.existsSync(hq) ? hq : dir;
if (fs.existsSync(hq)) { console.log(`${folder}: already has an HQ copy`); process.exit(0); }

const key = await importKey(keyB64);
const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8')));
const reader = createReader({ manifest, key, baseUrl: 'http://local/', fetchImpl: async (url, init) => {
  const f = fs.readFileSync(path.join(src, url.split('/').pop())); const m = /bytes=(\d+)-(\d+)/.exec(init.headers.Range);
  const part = f.subarray(Number(m[1]), Number(m[2]) + 1); return { status: 206, arrayBuffer: async () => part.buffer.slice(part.byteOffset, part.byteOffset + part.length) };
} });
const original = await reader.readAll();
const lite = await makeLite(original, { log: (s) => console.log('  ' + s) });
const mb = (n) => (n / 1048576).toFixed(1);
if (lite.bytes.length > original.length * 0.8) { console.log(`${folder}: ${mb(original.length)} MB -> ${mb(lite.bytes.length)} MB, not worth a second copy; unchanged`); process.exit(0); }

const enc = await encryptManual(new Uint8Array(lite.bytes), key, { name: manifest.name, blocksPerVolume: BLOCKS_PER_VOLUME });
fs.renameSync(dir, hq);                                                   // the original becomes the HQ copy
fs.mkdirSync(dir);
for (const v of enc.volumes) fs.writeFileSync(path.join(dir, v.file), v.data);
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(enc.manifest, null, 1) + '\n');
for (const f of fs.readdirSync(hq)) if (/^txt-\d{3}\.bin$/.test(f) || f === 'text.manifest.json') fs.copyFileSync(path.join(hq, f), path.join(dir, f));   // the search text is the same
const listFile = path.join(root, 'manuals', 'hq.json');
const list = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, 'utf8')) : [];
if (!list.includes(folder)) list.push(folder);
fs.writeFileSync(listFile, JSON.stringify(list.sort(), null, 1) + '\n');
console.log(`${folder}: ${mb(original.length)} MB -> ${mb(lite.bytes.length)} MB (light), original kept as ${folder}-HQ`);
