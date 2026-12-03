// Run: node --test "modules/tests/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encryptManual, createReader, importKey, newKey, validateManifest, ManualError, b64urlToBytes, bytesToB64url, sha256Hex, TAG } from '../manual-crypto.js';

// a fake server that honours Range requests (and counts them), like GitHub Pages does
function server(volumes, { ignoreRange = false } = {}) {
  const files = new Map(volumes.map((v) => [v.file, v.data])); const log = [];
  const fetchImpl = async (url, init = {}) => {
    const name = url.split('/').pop(); const data = files.get(name);
    if (!data) return { status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    const m = /bytes=(\d+)-(\d+)/.exec((init.headers || {}).Range || '');
    log.push(m ? [name, Number(m[1]), Number(m[2])] : [name]);
    if (!m || ignoreRange) return { status: 200, arrayBuffer: async () => data.slice().buffer };
    return { status: 206, arrayBuffer: async () => data.slice(Number(m[1]), Number(m[2]) + 1).buffer };
  };
  return { fetchImpl, log, files };
}
const pdfLike = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + (i >> 8) * 7) & 255; b.set(new TextEncoder().encode('%PDF-1.7\n')); return b; };

test('round trip: every random range reads back the original bytes (small blocks, several volumes)', async () => {
  const plain = pdfLike(10_000);
  const keyB64 = newKey(); const key = await importKey(keyB64);
  const { manifest, volumes } = await encryptManual(plain, key, { name: 'Test', blockSize: 1024, blocksPerVolume: 3 });
  assert.equal(manifest.blocks, 10); assert.equal(volumes.length, 4); assert.equal(manifest.bytes, 10_000);
  assert.equal(volumes.reduce((n, v) => n + v.data.length, 0), 10_000 + 10 * TAG);
  const srv = server(volumes);
  const r = createReader({ manifest, key, baseUrl: 'https://x.test/manuals/T', fetchImpl: srv.fetchImpl, cacheBlocks: 4 });
  for (const [a, b] of [[0, 1], [0, 1024], [1023, 1025], [2048, 4096], [3000, 9999], [9999, 10_000], [0, 10_000], [5000, 5001]]) {
    assert.deepEqual(await r.read(a, b), plain.subarray(a, b), `${a}-${b}`);
  }
  assert.deepEqual(await r.read(9000, 20_000), plain.subarray(9000));        // an end past the file is clamped
});

test('the first read is small: page 1 does not need the whole file', async () => {
  const plain = pdfLike(300_000); const key = await importKey(newKey());
  const { manifest, volumes } = await encryptManual(plain, key, { blockSize: 4096, blocksPerVolume: 20 });
  const srv = server(volumes);
  const r = createReader({ manifest, key, baseUrl: 'https://x.test/m', fetchImpl: srv.fetchImpl });
  await r.read(0, 8192);
  assert.ok(r.fetchedBytes < 10_000, 'fetched ' + r.fetchedBytes);
  assert.equal(srv.log.length, 1); assert.deepEqual(srv.log[0].slice(0, 2), ['vol-001.bin', 0]);
});

test('a run of blocks across a volume boundary becomes one request per volume; the same block is never fetched twice', async () => {
  const plain = pdfLike(40_000); const key = await importKey(newKey());
  const { manifest, volumes } = await encryptManual(plain, key, { blockSize: 1024, blocksPerVolume: 10 });
  const srv = server(volumes); const r = createReader({ manifest, key, baseUrl: 'b', fetchImpl: srv.fetchImpl });
  await r.read(8 * 1024, 12 * 1024);                              // blocks 8..11: two volumes
  assert.equal(srv.log.length, 2);
  await Promise.all([r.read(8 * 1024, 9 * 1024), r.read(8 * 1024, 9 * 1024), r.read(8 * 1024 + 500, 8 * 1024 + 600)]);
  assert.equal(srv.log.length, 2);                                  // all served from memory / the in-flight request
});

test('readAll returns the exact original and verifies its checksum', async () => {
  const plain = pdfLike(70_001); const key = await importKey(newKey());
  const { manifest, volumes } = await encryptManual(plain, key, { blockSize: 2048, blocksPerVolume: 5 });
  const r = createReader({ manifest, key, baseUrl: 'b', fetchImpl: server(volumes).fetchImpl });
  let last = 0; const all = await r.readAll((p) => { last = p; });
  assert.deepEqual(all, plain); assert.equal(last, 1); assert.equal(await sha256Hex(all), manifest.sha256);
});

test('a server that ignores Range (sends 200 + everything) still works', async () => {
  const plain = pdfLike(9000); const key = await importKey(newKey());
  const { manifest, volumes } = await encryptManual(plain, key, { blockSize: 1024, blocksPerVolume: 4 });
  const r = createReader({ manifest, key, baseUrl: 'b', fetchImpl: server(volumes, { ignoreRange: true }).fetchImpl });
  assert.deepEqual(await r.read(2000, 7000), plain.subarray(2000, 7000));
});

test('tampering, a wrong key, truncation and swapped blocks are all refused', async () => {
  const plain = pdfLike(8192); const key = await importKey(newKey());
  const { manifest, volumes } = await encryptManual(plain, key, { blockSize: 1024, blocksPerVolume: 4 });
  // flipped bit
  const evil = volumes.map((v) => ({ file: v.file, data: v.data.slice() })); evil[0].data[500] ^= 1;
  await assert.rejects(() => createReader({ manifest, key, baseUrl: 'b', fetchImpl: server(evil).fetchImpl }).read(0, 1024), (e) => e instanceof ManualError && e.code === 'integrity');
  // wrong key
  const other = await importKey(newKey());
  await assert.rejects(() => createReader({ manifest, key: other, baseUrl: 'b', fetchImpl: server(volumes).fetchImpl }).read(0, 10), (e) => e.code === 'integrity');
  // truncated volume
  const cut = volumes.map((v) => ({ file: v.file, data: v.data.slice(0, v.data.length - 100) }));
  await assert.rejects(() => createReader({ manifest, key, baseUrl: 'b', fetchImpl: server(cut).fetchImpl }).read(3072, 4096), (e) => e.code === 'network');
  // two equal-length blocks swapped inside the volume: the index is part of the nonce and the AAD, so they no longer authenticate
  const swapped = volumes.map((v) => ({ file: v.file, data: v.data.slice() })); const s = 1024 + TAG;
  const a = swapped[0].data.slice(0, s); const b = swapped[0].data.slice(s, 2 * s); swapped[0].data.set(b, 0); swapped[0].data.set(a, s);
  await assert.rejects(() => createReader({ manifest, key, baseUrl: 'b', fetchImpl: server(swapped).fetchImpl }).read(0, 1024), (e) => e.code === 'integrity');
  // a missing volume
  await assert.rejects(() => createReader({ manifest, key, baseUrl: 'b', fetchImpl: server([]).fetchImpl }).read(0, 10), (e) => e.code === 'network');
});

test('the full download is checked against the manifest checksum even if blocks are individually valid', async () => {
  const plain = pdfLike(4096); const key = await importKey(newKey());
  const { manifest, volumes } = await encryptManual(plain, key, { blockSize: 1024, blocksPerVolume: 8 });
  const lie = { ...manifest, sha256: '0'.repeat(64) };
  await assert.rejects(() => createReader({ manifest: lie, key, baseUrl: 'b', fetchImpl: server(volumes).fetchImpl }).readAll(), (e) => e.code === 'integrity');
});

test('manifest validation rejects anything inconsistent', async () => {
  const plain = pdfLike(5000); const key = await importKey(newKey());
  const { manifest } = await encryptManual(plain, key, { blockSize: 1024, blocksPerVolume: 2 });
  assert.doesNotThrow(() => validateManifest(manifest));
  const mut = (f) => { const m = JSON.parse(JSON.stringify(manifest)); f(m); return m; };
  for (const [name, m] of [
    ['version', mut((x) => { x.v = 2; })], ['bytes', mut((x) => { x.bytes = 0; })], ['blocks', mut((x) => { x.blocks = 99; })],
    ['fileId', mut((x) => { x.fileId = 'zz'; })], ['sha', mut((x) => { x.sha256 = 'abc'; })],
    ['volume name', mut((x) => { x.volumes[0].file = '../../etc/passwd'; })], ['layout', mut((x) => { x.volumes[0].blocks = 1; })],
    ['sizes', mut((x) => { x.volumes[0].bytes += 1; })], ['empty', mut((x) => { x.volumes = []; })], ['null', null],
  ]) assert.throws(() => validateManifest(m), ManualError, name);
});

test('key helpers', async () => {
  const k = newKey(); assert.equal(k.length, 43); assert.equal(bytesToB64url(b64urlToBytes(k)), k);
  await assert.rejects(() => importKey('short'), ManualError);
});

// ---------- the shipped demo manual ----------
import fs from 'node:fs';
import { DEMO_MANUAL_KEY } from '../demo-manual.js';
test('the shipped demo manual opens with the demo key, as a real PDF, in several volumes', async () => {
  const dir = new URL('../../manuals/DEMO/', import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', dir), 'utf8'));
  assert.ok(manifest.volumes.length >= 2);
  const fetchImpl = async (url, init) => {
    const buf = fs.readFileSync(new URL(url.split('/').pop(), dir)); const m = /bytes=(\d+)-(\d+)/.exec(init.headers.Range);
    return { status: 206, arrayBuffer: async () => new Uint8Array(buf.subarray(Number(m[1]), Number(m[2]) + 1)).buffer };
  };
  const reader = createReader({ manifest, key: await importKey(DEMO_MANUAL_KEY), baseUrl: 'x', fetchImpl });
  const all = await reader.readAll();
  assert.equal(new TextDecoder().decode(all.subarray(0, 8)), '%PDF-1.4'); assert.match(new TextDecoder('latin1').decode(all.subarray(all.length - 12)), /%%EOF/);
  // the wrong key is refused outright
  const wrong = await importKey(newKey());
  await assert.rejects(() => createReader({ manifest, key: wrong, baseUrl: 'x', fetchImpl }).read(0, 10), (e) => e.code === 'integrity');
});
