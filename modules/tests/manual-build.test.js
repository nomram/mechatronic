// Run: node --test "modules/tests/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildManualPackage, BuildCancelled } from '../manual-build.js';
import { createReader, importKey, validateManifest } from '../manual-crypto.js';
import { buildIndex, search } from '../rag.js';

const pdfBytes = () => { const b = new Uint8Array(150_000); for (let i = 0; i < b.length; i++) b[i] = (i * 7 + (i >> 9)) & 255; b.set(new TextEncoder().encode('%PDF-1.7\n')); return b; };
const pages = [
  { page: 1, text: 'Kapitel 1. Kolvtätning 714.842 byts vid läckage.' },
  { page: 2, text: '' },                                   // a scan
  { page: 3, text: '   ' },                                // a scan
  { page: 4, text: 'Hydraulolja HLP 46 byts efter 1000 timmar.' },
  { page: 5, text: '' },                                   // a scan that OCR cannot read
];
const ocrText = { 2: 'Ventilkulor och ventilsäten kontrolleras varje månad.', 3: 'Fettpatron 330.015 fylls på enligt schema.' };

function serve(files) {
  const map = new Map(files.map((f) => [f.path.split('/').pop(), f.data]));
  return async (url, init) => {
    const d = map.get(String(url).split('/').pop()); if (!d) return { status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    const m = /bytes=(\d+)-(\d+)/.exec(init.headers.Range); return { status: 206, arrayBuffer: async () => new Uint8Array(d.subarray(Number(m[1]), Number(m[2]) + 1)).buffer };
  };
}

test('OCR runs only on pages without text; the result is an encrypted, searchable package', async () => {
  const calls = []; const phases = [];
  const pdf = pdfBytes();
  const pkg = await buildManualPackage({ pdf, model: 'ic325', name: 'Manual IC325', pages, ocr: async (n) => { calls.push(n); return ocrText[n] || ''; }, blockSize: 4096, blocksPerVolume: 8, onProgress: (p) => phases.push(p.phase) });
  assert.deepEqual(calls, [2, 3, 5]);                                                  // pages 1 and 4 have text: never OCR'd
  assert.deepEqual({ scanned: pkg.stats.scanned, ocrRead: pkg.stats.ocrRead, failed: pkg.stats.ocrFailed, empty: pkg.stats.empty }, { scanned: 3, ocrRead: 2, failed: [5], empty: [5] });
  assert.deepEqual([...new Set(phases)], ['ocr', 'index', 'encrypt', 'done']);
  assert.equal(pkg.model, 'IC325'); assert.equal(pkg.dir, 'manuals/IC325'); assert.equal(pkg.key.length, 43);
  const names = pkg.files.map((f) => f.path.replace('manuals/IC325/', ''));
  assert.ok(names.includes('manifest.json') && names.includes('text.manifest.json') && names.some((n) => /^vol-001\.bin$/.test(n)) && names.some((n) => /^txt-001\.bin$/.test(n)));
  assert.ok(pkg.files.every((f) => /^manuals\/IC325\/(manifest\.json|text\.manifest\.json|vol-\d{3}\.bin|txt-\d{3}\.bin)$/.test(f.path)));

  // what is published must open with the key, as the same PDF - and the index must answer from the OCR'd pages
  const key = await importKey(pkg.key); const fetchImpl = serve(pkg.files); const get = (n) => JSON.parse(new TextDecoder().decode(pkg.files.find((f) => f.path.endsWith('/' + n)).data));
  const reader = createReader({ manifest: validateManifest(get('manifest.json')), key, baseUrl: 'x', fetchImpl });
  assert.deepEqual(await reader.readAll(), pdf);
  const tr = createReader({ manifest: validateManifest(get('text.manifest.json')), key, baseUrl: 'x', fetchImpl });
  const idx = JSON.parse(new TextDecoder().decode(await tr.readAll()));
  assert.deepEqual(idx.ocr, [2, 3]); assert.equal(idx.pages, 5);
  const ix = buildIndex(idx.chunks.map((c) => ({ model: 'IC325', page: c.p, text: c.t })));
  assert.equal(search(ix, 'fettpatron 330015')[0].doc.page, 3);                        // found on a page that was only an image
  assert.equal(search(ix, 'ventilsäten')[0].doc.page, 2);
});

test('plaintext never appears in the published files', async () => {
  const pkg = await buildManualPackage({ pdf: pdfBytes(), model: 'IC325', pages, ocr: async (n) => ocrText[n] || '', blockSize: 4096 });
  const all = Buffer.concat(pkg.files.filter((f) => /\.bin$/.test(f.path)).map((f) => Buffer.from(f.data))).toString('latin1');
  for (const secret of ['%PDF-1.7', 'Kolvtätning', 'Fettpatron', 'ventilsäten', 'Hydraulolja']) assert.ok(!all.includes(secret), secret + ' leaked');
  assert.ok(!JSON.stringify(pkg.files.filter((f) => /manifest/.test(f.path)).map((f) => Buffer.from(f.data).toString())).includes(pkg.key));   // the key is not in the manifests
});

test('an existing key can be reused (updating a manual keeps its key)', async () => {
  const a = await buildManualPackage({ pdf: pdfBytes(), model: 'IC325', pages });
  const b = await buildManualPackage({ pdf: pdfBytes(), model: 'IC325', pages, key: a.key });
  assert.equal(b.key, a.key);
});

test('bad input is refused; cancelling stops the work', async () => {
  const ok = { pdf: pdfBytes(), model: 'IC325', pages };
  await assert.rejects(() => buildManualPackage({ ...ok, model: '../etc' }), /modellkod/);
  await assert.rejects(() => buildManualPackage({ ...ok, pdf: new Uint8Array(500) }), /inte en PDF/);
  await assert.rejects(() => buildManualPackage({ ...ok, pages: [] }), /inga sidor/);
  const ac = new AbortController(); let n = 0;
  await assert.rejects(() => buildManualPackage({ ...ok, ocr: async () => { if (++n === 2) ac.abort(); return 'text text'; }, signal: ac.signal }), BuildCancelled);
  assert.ok(n <= 3);
  const r = await buildManualPackage({ ...ok, ocr: async (p) => { if (p === 2) throw new Error('worker died'); return 'Bra text här'; } });
  assert.ok(r.stats.ocrFailed.includes(2));                                              // one failing page does not sink the whole upload
});
