// A persistent copy of the encrypted manual blocks this device has already downloaded (Cache Storage), so a manual is downloaded ONCE:
// the next time it is opened (also offline) every block comes from the device. What is stored is still the encrypted block - exactly
// the bytes GitHub sent - so it is useless without the key, which is only fetched for a signed-in person. A block never changes (a
// new upload has a new fileId), so nothing here expires; only the total size is kept in check: the least recently opened manuals go first.
const HOST = 'https://blocks.invalid/';
const IDX = 'mp_blk_idx';

/**
 * @param {{ name?: string, maxBytes?: number, storage?: CacheStorage, ls?: Storage, now?: () => number }} [o]
 * @returns {{ get(fileId:string, i:number): Promise<Uint8Array|null>, put(fileId:string, i:number, data:Uint8Array): Promise<void>, clear(): Promise<void> } | null}
 */
export function createBlockStore({ name = 'mp-manual-blocks', maxBytes = 250 * 1024 * 1024, storage = globalThis.caches, ls = globalThis.localStorage, now = Date.now } = {}) {
  if (!storage || typeof storage.open !== 'function') return null;
  const readIdx = () => { try { return JSON.parse(ls.getItem(IDX) || '{}') || {}; } catch { return {}; } };
  const writeIdx = (x) => { try { ls.setItem(IDX, JSON.stringify(x)); } catch { /* full or blocked: the cache still works, only its size accounting is lost */ } };
  const url = (fileId, i) => `${HOST}${encodeURIComponent(fileId)}/${i}`;
  const open = () => storage.open(name);
  let lastTouch = 0;

  async function evict(keep) {
    const idx = readIdx(); let total = Object.values(idx).reduce((n, e) => n + (e.b || 0), 0);
    if (total <= maxBytes) return;
    const cache = await open();
    for (const [id, e] of Object.entries(idx).sort((a, b) => (a[1].t || 0) - (b[1].t || 0))) {
      if (total <= maxBytes) break;
      if (id === keep) continue;
      for (const req of await cache.keys()) if (req.url.startsWith(`${HOST}${encodeURIComponent(id)}/`)) await cache.delete(req);
      total -= e.b || 0; delete idx[id];
    }
    writeIdx(idx);
  }

  return {
    async get(fileId, i) {
      try {
        const res = await (await open()).match(url(fileId, i));
        if (!res) return null;
        const t = now(); if (t - lastTouch > 60_000) { lastTouch = t; const idx = readIdx(); if (idx[fileId]) { idx[fileId].t = t; writeIdx(idx); } }
        return new Uint8Array(await res.arrayBuffer());
      } catch { return null; }
    },
    async put(fileId, i, data) {
      try {
        await (await open()).put(url(fileId, i), new Response(data, { headers: { 'Content-Type': 'application/octet-stream' } }));
        const idx = readIdx(); const e = idx[fileId] || { b: 0, t: 0 }; e.b += data.length; e.t = now(); idx[fileId] = e; writeIdx(idx);
        if (Math.random() < 0.05) await evict(fileId);
      } catch { /* a full disk or private mode: the manual simply is not kept */ }
    },
    async clear() { try { await storage.delete(name); ls.removeItem(IDX); } catch { /* nothing to clear */ } },
    evict,
  };
}
