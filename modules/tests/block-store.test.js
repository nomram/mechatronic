// Run: node --test "modules/tests/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encryptManual, createReader, importKey, newKey } from '../manual-crypto.js';
import { createBlockStore } from '../block-store.js';

// in-memory stand-ins for Cache Storage and localStorage
function fakeCaches() {
  const stores = new Map();
  const make = () => { const m = new Map(); return {
    match: async (u) => { const r = m.get(typeof u === 'string' ? u : u.url); return r ? r.clone() : undefined; },
    put: async (u, r) => { m.set(typeof u === 'string' ? u : u.url, r); },
    keys: async () => [...m.keys()].map((url) => ({ url })),
    delete: async (req) => m.delete(typeof req === 'string' ? req : req.url), _m: m }; };
  return { open: async (n) => { if (!stores.has(n)) stores.set(n, make()); return stores.get(n); }, delete: async (n) => stores.delete(n), _stores: stores };
}
const fakeLs = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
function server(volumes) {
  const files = new Map(volumes.map((v) => [v.file, v.data])); const log = [];
  return { log, fetchImpl: async (url, init = {}) => { const data = files.get(url.split('/').pop()); const m = /bytes=(\d+)-(\d+)/.exec((init.headers || {}).Range || ''); log.push([Number(m[1]), Number(m[2])]); return { status: 206, arrayBuffer: async () => data.slice(Number(m[1]), Number(m[2]) + 1).buffer }; } };
}
const pdfLike = (n) => { const u = new Uint8Array(n); for (let i = 0; i < n; i++) u[i] = (i * 31 + 7) & 255; u.set(new TextEncoder().encode('%PDF-1.4\n')); return u; };

test('a manual is downloaded once: a second reader (a later visit) reads everything from the device', async () => {
  const plain = pdfLike(20_000); const key = await importKey(newKey());
  const { manifest, volumes } = await encryptManual(plain, key, { blockSize: 1024, blocksPerVolume: 8 });
  const caches = fakeCaches(); const ls = fakeLs();
  const srv = server(volumes);
  const r1 = createReader({ manifest, key, baseUrl: 'https://x.test/m', fetchImpl: srv.fetchImpl, store: createBlockStore({ storage: caches, ls }) });
  assert.deepEqual(await r1.read(0, 20_000), plain);
  await new Promise((r) => setTimeout(r, 20));                                     // the writes to the store are not awaited by the reader
  const firstVisit = srv.log.length; assert.ok(firstVisit > 0 && r1.networkBytes > 0);
  const r2 = createReader({ manifest, key, baseUrl: 'https://x.test/m', fetchImpl: srv.fetchImpl, store: createBlockStore({ storage: caches, ls }) });
  assert.deepEqual(await r2.read(0, 20_000), plain);
  assert.equal(srv.log.length, firstVisit, 'no request on the second visit'); assert.equal(r2.networkBytes, 0); assert.equal(r2.fetchedBytes, r1.fetchedBytes);
  // only blocks that are missing are requested, as one run each
  const caches2 = fakeCaches(); const store = createBlockStore({ storage: caches2, ls: fakeLs() });
  const srv2 = server(volumes);
  await createReader({ manifest, key, baseUrl: 'b', fetchImpl: srv2.fetchImpl, store }).read(0, 4096); await new Promise((r) => setTimeout(r, 20));
  const before = srv2.log.length;
  const r3 = createReader({ manifest, key, baseUrl: 'b', fetchImpl: srv2.fetchImpl, store });
  assert.deepEqual(await r3.read(2048, 8192), plain.subarray(2048, 8192));        // blocks 2-3 are on the device, 4-7 are not
  assert.equal(srv2.log.length - before, 1);
});

test('a damaged copy on the device is downloaded again instead of breaking the manual', async () => {
  const plain = pdfLike(5_000); const key = await importKey(newKey());
  const { manifest, volumes } = await encryptManual(plain, key, { blockSize: 1024, blocksPerVolume: 8 });
  const caches = fakeCaches(); const store = createBlockStore({ storage: caches, ls: fakeLs() });
  const srv = server(volumes);
  await createReader({ manifest, key, baseUrl: 'b', fetchImpl: srv.fetchImpl, store }).read(0, 5000); await new Promise((r) => setTimeout(r, 20));
  const m = (await caches.open('mp-manual-blocks'))._m; const k = [...m.keys()][1]; m.set(k, new Response(new Uint8Array(1040)));      // right length, wrong bytes
  const r = createReader({ manifest, key, baseUrl: 'b', fetchImpl: srv.fetchImpl, store });
  assert.deepEqual(await r.read(0, 5000), plain);
});

test('the store keeps its size: the least recently opened manual goes first, the one in use stays; no Cache Storage = no store', async () => {
  assert.equal(createBlockStore({ storage: null }), null);
  const caches = fakeCaches(); let t = 1000; const ls = fakeLs();
  const store = createBlockStore({ storage: caches, ls, maxBytes: 3000, now: () => t });
  for (const [id, at] of [['old', 1], ['mid', 2], ['new', 3]]) { t = at * 100_000; await store.put(id, 0, new Uint8Array(1500)); }
  await store.evict('new');
  assert.equal(await store.get('old', 0), null); assert.ok(await store.get('mid', 0)); assert.ok(await store.get('new', 0));
  await store.clear(); assert.equal(await store.get('new', 0), null);
});
