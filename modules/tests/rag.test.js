// Run: node --test "modules/tests/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold, stem, tokens, expandTerms, chunkPages, buildIndex, search, snippet, buildPassages } from '../rag.js';

const docs = [
  { model: 'IC325', page: 161, text: 'Check the valve seats and valve balls for wear and replace if necessary. Clean the pump housing. O-rings should be checked monthly.' },
  { model: 'IC325', page: 162, text: 'Change the oil filter after the first 100 operating hours. Replace hydraulic oil and filter cartridge after 1000 hours.' },
  { model: 'IC325', page: 45, text: 'Replace the piston seals and guide rings. Piston seal part number 714.842. Shaft seal replacement when leaking.' },
  { model: 'IC310', page: 105, text: 'Kontrollera ventilsäten och ventilkulor för slitage och byt vid behov. Rengör pumphuset dagligen.' },
  { model: 'IC310', page: 106, text: 'Byt oljefilter efter de första 100 driftstimmarna. Byt hydraulolja och filterpatron efter 1000 timmar.' },
  { model: 'FLOW', page: 12, text: 'Error code E14: sensor signal lost. Check the cable and the connector. Warning: switch off the power before servicing.' },
];
const idx = buildIndex(docs);
const top = (q, o) => search(idx, q, o).map((r) => `${r.doc.model}:${r.doc.page}`);

test('folding, stemming and tokens', () => {
  assert.equal(fold('Kolvtätning ÅÄÖ'), 'kolvtatning aao');
  assert.equal(stem('ventilkulor'), stem('ventilkula'));
  assert.equal(stem('seals'), stem('seal')); assert.equal(stem('olja'), 'olja'); assert.equal(stem('714842'), '714842');
  assert.deepEqual(tokens('714.842'), ['714842', '714', '842']);
  assert.ok(tokens('714-842').includes('714842')); assert.ok(tokens('714 842').includes('714842'));
  assert.ok(tokens('HB-12345').includes('hb12345'));
  assert.ok(!tokens('och the är').length);
});

test('a part number is found however it is typed', () => {
  for (const q of ['714.842', '714-842', '714842', '714 842']) assert.equal(top(q)[0], 'IC325:45', q);
});

test('Swedish questions find English pages through the glossary (and vice versa)', () => {
  assert.equal(top('byt kolvtätning')[0], 'IC325:45');                      // "piston seal"
  assert.equal(top('hur ofta ska hydrauloljan bytas')[0].split(':')[1], '162');   // English page about hydraulic oil
  assert.equal(top('valve balls wear')[0], 'IC325:161');
  assert.ok(top('ventilkula slitage').includes('IC325:161') && top('ventilkula slitage').includes('IC310:105'));
  assert.equal(top('felkod E14')[0], 'FLOW:12');                            // "Error code"
  assert.equal(top('kabel')[0], 'FLOW:12');
});

test('typed words beat glossary words; one manual can be chosen', () => {
  assert.equal(top('oljefilter')[0].split(':')[1] === '162' || top('oljefilter')[0] === 'IC310:106', true);
  assert.deepEqual(top('oljefilter', { model: 'IC310' }), ['IC310:106', ...top('oljefilter', { model: 'IC310' }).slice(1)]);
  assert.ok(search(idx, 'oljefilter', { model: 'IC310' }).every((r) => r.doc.model === 'IC310'));
});

test('stemming makes plural and definite forms match', () => {
  assert.equal(top('ventilsätena')[0], 'IC310:105');
  assert.ok(top('seals').includes('IC325:45'));
});

test('empty, junk and unknown queries are safe', () => {
  assert.deepEqual(search(idx, ''), []); assert.deepEqual(search(idx, 'och the'), []); assert.deepEqual(search(idx, 'zzzzqqqq'), []);
  assert.deepEqual(search(buildIndex([]), 'ventil'), []);
  assert.ok(expandTerms(tokens('piston')).length > 0);
});

test('chunking keeps page numbers, splits long pages, drops empty ones', () => {
  const long = Array.from({ length: 60 }, (_, i) => `Mening nummer ${i} handlar om underhåll av pumpen.`).join(' ');
  const c = chunkPages([{ page: 1, text: 'kort' }, { page: 2, text: '' }, { page: 3, text: long }]);
  assert.equal(c.filter((x) => x.p === 1).length, 1); assert.equal(c.filter((x) => x.p === 2).length, 0);
  const p3 = c.filter((x) => x.p === 3); assert.ok(p3.length >= 2); assert.ok(p3.every((x) => x.t.length <= 1500));
});

test('snippets and passages for the language model', () => {
  const s = snippet('x'.repeat(400) + ' kolvtätning byts vid läckage ' + 'y'.repeat(400), 'kolvtatning');
  assert.ok(s.includes('kolvtätning') && s.length < 400);
  const res = search(idx, 'olja filter', { k: 6 });
  const p = buildPassages(res, { budget: 200 });
  assert.ok(p.length >= 1 && p[0].label.startsWith('[')); assert.ok(p.reduce((n, x) => n + x.text.length, 0) < 400);
  const dup = buildPassages([{ doc: docs[0], score: 2 }, { doc: docs[0], score: 1 }], { perPage: 1 });
  assert.equal(dup.length, 1);
});

test('it is fast enough for a few thousand pages', () => {
  const words = 'pump ventil kolv packning olja filter tryck flöde kontrollera byt rengör hydraulik motor kabel sensor larm fett kula säte slang'.split(' ');
  let seed = 1; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const big = Array.from({ length: 4000 }, (_, i) => ({ model: 'M' + (i % 5), page: i, text: Array.from({ length: 280 }, () => words[Math.floor(rnd() * words.length)] + (rnd() < 0.05 ? Math.floor(rnd() * 900 + 100) : '')).join(' ') }));
  const t0 = Date.now(); const bi = buildIndex(big); const built = Date.now() - t0;
  const t1 = Date.now(); for (let i = 0; i < 20; i++) search(bi, 'byt kolvtätning packning ' + (100 + i)); const per = (Date.now() - t1) / 20;
  assert.ok(built < 25000, 'index build ms ' + built); assert.ok(per < 400, 'search ms ' + per);   // ~1.6 s alone; generous because the suites run in parallel
});

// ---------- the demo manual's real extraction + encrypted text index (end to end) ----------
import fs from 'node:fs';
import { createReader, importKey } from '../manual-crypto.js';
import { DEMO_MANUAL_KEY } from '../demo-manual.js';
test('demo manual: the encrypted text index decrypts, parses, and answers a part-number question with the right page', async () => {
  const dir = new URL('../../manuals/DEMO/', import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL('text.manifest.json', dir), 'utf8'));
  const fetchImpl = async (url, init) => { const buf = fs.readFileSync(new URL(url.split('/').pop(), dir)); const m = /bytes=(\d+)-(\d+)/.exec(init.headers.Range); return { status: 206, arrayBuffer: async () => new Uint8Array(buf.subarray(Number(m[1]), Number(m[2]) + 1)).buffer }; };
  const reader = createReader({ manifest, key: await importKey(DEMO_MANUAL_KEY), baseUrl: 'x', fetchImpl });
  const json = JSON.parse(new TextDecoder().decode(await reader.readAll()));
  assert.equal(json.pages, 40); assert.ok(json.chunks.length >= 40);
  const ix = buildIndex(json.chunks.map((c) => ({ model: 'DEMO', page: c.p, text: c.t })));
  const hit = search(ix, 'byt kolvtätning 714842', { k: 3 });
  assert.ok(hit.length === 3 && hit.every((h) => /714\.842/.test(h.doc.text)));
  assert.ok(search(ix, 'Stäng av och trycklös maskinen')[0].doc.text.includes('trycklös'));
});
