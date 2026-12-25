// The manuals' searchable text, loaded on demand: for each model that has an encrypted text index (manuals/<MODEL>/text.manifest.json),
// download it (a few hundred KB to a few MB - the browser caches it), decrypt it with the manual's key, and build one in-memory BM25
// index across all loaded manuals (modules/rag.js). Nothing is sent anywhere: this is just reading and searching, so the "knowledge" part
// of the assistant works offline-from-AI and costs nothing, with or without any Groq key.
import { buildIndex, search } from '../modules/rag.js';
import { importKey, createReader, validateManifest } from '../modules/manual-crypto.js';
import * as logger from './logger.js';

export function createRagStore(api) {
  const loaded = new Map();                    // model code -> { model, name, pages, chunks } | { model, missing: true }
  const pending = new Map();                   // model code -> Promise (so two questions never load the same manual twice)
  let index = null;

  async function loadOne(code, onProgress) {
    try {
      const info = await api.manuals.get(code);
      if (!info) { loaded.set(code, { model: code, missing: true }); return; }
      const res = await fetch(new URL(`${info.path}/text.manifest.json`, document.baseURI), { cache: 'no-cache' });
      if (!res.ok) { loaded.set(code, { model: code, missing: true, why: 'no text index' }); return; }
      const manifest = validateManifest(await res.json());
      const reader = createReader({ manifest, key: await importKey(info.key), baseUrl: new URL(`${info.path}/`, document.baseURI).href });
      const bytes = await reader.readAll((p) => onProgress && onProgress(code, p));
      const json = JSON.parse(new TextDecoder().decode(bytes));
      if (!json || json.v !== 1 || !Array.isArray(json.chunks)) throw new Error('bad text index');
      loaded.set(code, { model: code, name: json.name || info.name || code, pages: json.pages || 0, chunks: json.chunks.filter((c) => c && Number.isInteger(c.p) && typeof c.t === 'string') });
      index = null;
      logger.info('Manualtext inläst:', code, loaded.get(code).chunks.length, 'avsnitt');
    } catch (e) {
      logger.warn('Manualtexten för', code, 'kunde inte läsas in:', e && e.message);
      loaded.set(code, { model: code, missing: true, why: e && e.message });
    }
  }

  return {
    /** make sure these manuals are loaded (in parallel); progress(code, 0..1) */
    async load(codes, onProgress) {
      await Promise.all(codes.filter((c) => !loaded.has(c)).map((c) => {
        if (!pending.has(c)) pending.set(c, loadOne(c, onProgress).finally(() => pending.delete(c)));
        return pending.get(c);
      }));
    },
    available() { return [...loaded.values()].filter((x) => x.chunks).map((x) => ({ model: x.model, name: x.name, pages: x.pages, passages: x.chunks.length })); },
    has: (code) => !!(loaded.get(code) && loaded.get(code).chunks),
    /** one page's whole text ('' when it is not loaded or has none); the passages it is stored as overlap a little */
    page(code, p) {
      const m = loaded.get(code); let out = '';
      for (const c of (m && m.chunks) || []) if (c.p === p) { let k = Math.min(400, out.length, c.t.length); while (k > 0 && !out.endsWith(c.t.slice(0, k))) k--; out += (out && !k ? '\n' : '') + c.t.slice(k); }
      return out;
    },
    search(query, { model = null, k = 8 } = {}) {
      if (!index) index = buildIndex([...loaded.values()].filter((x) => x.chunks).flatMap((x) => x.chunks.map((c) => ({ model: x.model, page: c.p, text: c.t }))));
      return search(index, query, { k, model });
    },
  };
}

// one store for the whole app: the manuals stay loaded while you move between the assistant and the catalogue
let shared = null;
export const sharedRagStore = (api) => shared || (shared = createRagStore(api));
