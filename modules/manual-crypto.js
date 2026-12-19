// Encrypted manuals on a public static site, readable on demand.
//
// WHY: the manuals are large (hundreds of pages) and live in the site's own repository. They must not be readable or indexable by
// search engines or scrapers, yet a mechanic must be able to open one instantly - and watch the rest arrive while reading.
//
// HOW: the PDF is cut into 64 KB blocks, each encrypted separately with AES-256-GCM (authenticated). The ciphertext blocks are
// stored back to back in "volume" files of at most ~39 MB (GitHub refuses files over 100 MB). A manifest says how it is laid out.
// Because every block stands alone, the viewer asks the server for just the bytes it needs (an HTTP Range request), decrypts them
// in the browser and hands them to PDF.js - so page 1 appears after one small request, and PDF.js then pulls the rest in order in
// the background. Downloading simply reads every block and gives back the original, byte-for-byte identical PDF.
//
// Block i:   iv  = fileId (4 random bytes) || i (8 bytes, big endian)        never repeats for a key
//            aad = "mp-manual-v1:<i>/<total>"                                 a block cannot be moved, dropped or replayed
// The decryption KEY is not in the repository: staff get it from the database after logging in; for a manual an admin marked
// "public", anyone scanning the QR code gets it. So the files on GitHub are opaque noise to a crawler.
//
// Pure (WebCrypto only) - runs in the browser, in Node (the encrypt script, the tests).

export const FORMAT = 1;
export const BLOCK = 65536;
export const TAG = 16;
export const BLOCKS_PER_VOLUME = 600;          // 600 x (64 KB + 16 B) = about 39 MB

const enc = new TextEncoder();
const subtle = () => globalThis.crypto.subtle;

export class ManualError extends Error { constructor(code, message) { super(message); this.name = 'ManualError'; this.code = code; } }

// ---- small helpers ----------------------------------------------------------------------------------------------------------
export const b64urlToBytes = (s) => {
  const t = String(s).trim().replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
export const bytesToB64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
export const fromHex = (h) => Uint8Array.from(String(h).match(/.{2}/g) || [], (x) => parseInt(x, 16));

export async function sha256Hex(bytes) { return toHex(new Uint8Array(await subtle().digest('SHA-256', bytes))); }

export function newKey() { return bytesToB64url(globalThis.crypto.getRandomValues(new Uint8Array(32))); }

export async function importKey(keyB64url) {
  let raw;
  try { raw = b64urlToBytes(keyB64url); } catch { throw new ManualError('key', 'the key is not valid base64'); }
  if (raw.length !== 32) throw new ManualError('key', 'the key must be 32 bytes (43 characters)');
  return subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function ivFor(fileId, index) {
  const iv = new Uint8Array(12);
  iv.set(fileId, 0);
  new DataView(iv.buffer).setBigUint64(4, BigInt(index), false);
  return iv;
}
const aadFor = (index, total) => enc.encode(`mp-manual-v1:${index}/${total}`);

// ---- encrypt (build time: scripts/encrypt-manual.mjs) -------------------------------------------------------------------------
/**
 * @param {Uint8Array} plain  the whole PDF
 * @param {CryptoKey} key
 * @returns {Promise<{manifest: object, volumes: {file:string, data:Uint8Array}[]}>}
 */
export async function encryptManual(plain, key, { name = '', blockSize = BLOCK, blocksPerVolume = BLOCKS_PER_VOLUME, fileId, prefix = 'vol' } = {}) {
  if (prefix !== 'vol' && prefix !== 'txt') throw new ManualError('manifest', 'prefix must be vol or txt');
  const id = fileId || globalThis.crypto.getRandomValues(new Uint8Array(4));
  const total = Math.max(1, Math.ceil(plain.length / blockSize));
  const volumes = [];
  for (let v = 0; v * blocksPerVolume < total; v++) {
    const first = v * blocksPerVolume; const last = Math.min(total, first + blocksPerVolume);
    const parts = [];
    for (let i = first; i < last; i++) {
      const chunk = plain.subarray(i * blockSize, Math.min(plain.length, (i + 1) * blockSize));
      parts.push(new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: ivFor(id, i), additionalData: aadFor(i, total) }, key, chunk)));
    }
    const data = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0; for (const p of parts) { data.set(p, o); o += p.length; }
    volumes.push({ file: `${prefix}-${String(v + 1).padStart(3, '0')}.bin`, blocks: last - first, data });
  }
  const manifest = {
    v: FORMAT, name: String(name).slice(0, 120), bytes: plain.length, blockSize, blocks: total, fileId: toHex(id),
    sha256: await sha256Hex(plain), created: new Date().toISOString(),
    volumes: volumes.map((x) => ({ file: x.file, blocks: x.blocks, bytes: x.data.length })),
  };
  return { manifest, volumes: volumes.map((x) => ({ file: x.file, data: x.data })) };
}

// ---- manifest validation ------------------------------------------------------------------------------------------------------
/** Checks a manifest read from the network before trusting any number in it. Throws ManualError('manifest'). */
export function validateManifest(m) {
  const bad = (why) => { throw new ManualError('manifest', `bad manifest: ${why}`); };
  if (!m || typeof m !== 'object' || m.v !== FORMAT) bad('unknown format');
  const int = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
  if (!int(m.bytes, 1, 2 ** 31)) bad('bytes');
  if (!int(m.blockSize, 1024, 1 << 22)) bad('blockSize');
  if (m.blocks !== Math.ceil(m.bytes / m.blockSize)) bad('blocks do not match bytes');
  if (!/^[0-9a-f]{8}$/.test(m.fileId)) bad('fileId');
  if (!/^[0-9a-f]{64}$/.test(m.sha256)) bad('sha256');
  if (!Array.isArray(m.volumes) || !m.volumes.length || m.volumes.length > 200) bad('volumes');
  const per = m.volumes[0].blocks;
  if (!int(per, 1, 100000)) bad('blocks per volume');
  let blocks = 0; let cipher = 0;
  m.volumes.forEach((v, i) => {
    if (!/^(vol|txt)-\d{3}\.bin$/.test(v.file)) bad('volume name');
    const last = i === m.volumes.length - 1;
    if (!int(v.blocks, 1, per) || (!last && v.blocks !== per)) bad('volume layout');
    if (!int(v.bytes, 1, 2 ** 31)) bad('volume bytes');
    blocks += v.blocks; cipher += v.bytes;
  });
  if (blocks !== m.blocks) bad('volume blocks do not add up');
  if (cipher !== m.bytes + m.blocks * TAG) bad('ciphertext size does not match');
  return m;
}

// ---- read (the viewer, the download, the tests) --------------------------------------------------------------------------------
/**
 * Random-access reader over the encrypted volumes.
 * @param {{manifest:object, key:CryptoKey, baseUrl:string, fetchImpl?:Function, cacheBlocks?:number, onBytes?:(n:number)=>void, store?:{get:Function,put:Function}|null}} o
 * store: an optional persistent block store (modules/block-store.js): blocks already on the device are never downloaded again.
 */
export function createReader({ manifest, key, baseUrl, fetchImpl = (...a) => globalThis.fetch(...a), cacheBlocks = 64, onBytes = () => {}, store = null }) {
  validateManifest(manifest);
  const { blockSize, blocks, bytes } = manifest;
  const fileId = fromHex(manifest.fileId);
  const per = manifest.volumes[0].blocks;
  const stride = blockSize + TAG;
  const cache = new Map();                                  // block index -> plaintext (small LRU)
  const base = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
  const inflight = new Map();                               // block index -> Promise (so two readers never fetch the same block twice)
  let fetched = 0; let network = 0;
  const hex = manifest.fileId;

  const blockLen = (i) => (i === blocks - 1 ? bytes - i * blockSize : blockSize);
  const remember = (i, data) => { cache.set(i, data); if (cache.size > cacheBlocks) cache.delete(cache.keys().next().value); };

  async function netRun(first, last) {                       // inclusive block indexes inside ONE volume -> Map(block -> ciphertext)
    const v = Math.floor(first / per);
    const local = (i) => (i - v * per) * stride;
    const lastLen = blockLen(last) + TAG;
    const from = local(first); const to = local(last) + lastLen - 1;
    const res = await fetchImpl(base + manifest.volumes[v].file, { headers: { Range: `bytes=${from}-${to}` }, cache: 'force-cache' });
    if (!(res.status === 206 || res.status === 200)) throw new ManualError('network', `HTTP ${res.status}`);
    let buf = new Uint8Array(await res.arrayBuffer());
    if (res.status === 200 && buf.length >= to + 1) buf = buf.subarray(from, to + 1);   // a server that ignored Range sent everything
    if (buf.length !== to - from + 1) throw new ManualError('network', 'the server returned the wrong number of bytes');
    network += buf.length;
    const out = new Map();
    for (let i = first; i <= last; i++) { const s = local(i) - from; out.set(i, buf.slice(s, s + blockLen(i) + TAG)); }
    return out;
  }

  async function fetchRun(first, last) {                     // blocks from the device when it has them, the rest from the server in as few requests as possible
    const cipher = new Map(); const local = new Set();
    if (store) await Promise.all(Array.from({ length: last - first + 1 }, async (_, k) => { const c = await store.get(hex, first + k); if (c && c.length === blockLen(first + k) + TAG) { cipher.set(first + k, c); local.add(first + k); } }));
    const misses = []; for (let i = first; i <= last; i++) if (!cipher.has(i)) { const r = misses[misses.length - 1]; if (r && i === r[1] + 1) r[1] = i; else misses.push([i, i]); }
    for (const [a, b] of misses) for (const [i, c] of await netRun(a, b)) { cipher.set(i, c); if (store) store.put(hex, i, c); }
    const out = new Map();
    for (let i = first; i <= last; i++) {
      const c = cipher.get(i); fetched += c.length; onBytes(fetched);
      const open = (data) => subtle().decrypt({ name: 'AES-GCM', iv: ivFor(fileId, i), additionalData: aadFor(i, blocks) }, key, data);
      try { out.set(i, new Uint8Array(await open(c))); } catch {
        if (!local.has(i)) throw new ManualError('integrity', `block ${i} failed authentication (wrong key, or the file was changed)`);
        try { const fresh = (await netRun(i, i)).get(i); store.put(hex, i, fresh); out.set(i, new Uint8Array(await open(fresh))); }     // a damaged copy on the device: download that block again
        catch { throw new ManualError('integrity', `block ${i} failed authentication (wrong key, or the file was changed)`); }
      }
    }
    return out;
  }

  async function ensure(first, last) {
    const need = [];
    for (let i = first; i <= last; i++) if (!cache.has(i) && !inflight.has(i)) need.push(i);
    // contiguous runs that stay inside one volume -> one request each
    const runs = [];
    for (const i of need) {
      const r = runs[runs.length - 1];
      if (r && i === r[1] + 1 && Math.floor(i / per) === Math.floor(r[0] / per)) r[1] = i; else runs.push([i, i]);
    }
    for (const [a, b] of runs) {
      const p = fetchRun(a, b);
      for (let i = a; i <= b; i++) inflight.set(i, p.then((m) => m.get(i)));
      p.then((m) => { for (const [i, d] of m) remember(i, d); }).catch(() => {}).finally(() => { for (let i = a; i <= b; i++) inflight.delete(i); });
    }
    return Promise.all(Array.from({ length: last - first + 1 }, (_, k) => cache.get(first + k) || inflight.get(first + k)));
  }

  return {
    bytes,
    manifest,
    get fetchedBytes() { return fetched; },                 // bytes handed to the viewer (from the device or the network)
    get networkBytes() { return network; },                 // of those, bytes that really came over the network
    /** plaintext bytes [begin, end) of the PDF */
    async read(begin, end) {
      end = Math.min(end, bytes);
      if (!Number.isInteger(begin) || begin < 0 || begin >= end) throw new ManualError('range', 'bad range');
      const first = Math.floor(begin / blockSize); const last = Math.floor((end - 1) / blockSize);
      const parts = await ensure(first, last);
      const out = new Uint8Array(end - begin);
      parts.forEach((p, k) => {
        const i = first + k; const s = Math.max(begin, i * blockSize); const e = Math.min(end, i * blockSize + p.length);
        out.set(p.subarray(s - i * blockSize, e - i * blockSize), s - begin);
      });
      return out;
    },
    /** the whole original PDF (for "Ladda ner"); verified against the manifest's SHA-256 */
    async readAll(onProgress = () => {}) {
      const out = new Uint8Array(bytes); const step = 32;
      for (let i = 0; i < blocks; i += step) {
        const end = Math.min(bytes, (i + step) * blockSize);
        out.set(await this.read(i * blockSize, end), i * blockSize);
        onProgress(Math.min(1, end / bytes));
      }
      if ((await sha256Hex(out)) !== manifest.sha256) throw new ManualError('integrity', 'the downloaded file does not match its checksum');
      return out;
    },
  };
}
