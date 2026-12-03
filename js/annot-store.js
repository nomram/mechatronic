// A person's annotation library: stored in THIS browser (IndexedDB), under their own user id - never sent to any server.
// If the browser blocks IndexedDB (some private modes) it falls back to memory for the session and says so, so nothing is lost silently.
// "Exportera" / "Importera" move a library between devices as a file the person controls.
import { normalizeDoc, mergeDocs, docKey, countAnns } from '../modules/annotations.js';
import * as logger from './logger.js';

const DB = 'mp-annotations'; const STORE = 'docs';
const mem = new Map();                                   // fallback (and a cache of what failed to persist)

function open() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('no indexedDB'));
    let req; try { req = indexedDB.open(DB, 1); } catch (e) { return reject(e); }
    req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' }).createIndex('user', 'user'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('indexedDB error'));
    req.onblocked = () => reject(new Error('indexedDB blocked'));
  });
}
const tx = (db, mode, fn) => new Promise((resolve, reject) => { const t = db.transaction(STORE, mode); const out = fn(t.objectStore(STORE)); t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined); t.onerror = () => reject(t.error); t.onabort = () => reject(t.error); });

/** @param {string} userId  the signed-in person's id (the library is private to them in this browser) */
export async function openLibrary(userId) {
  let db = null;
  try { db = await open(); } catch (e) { logger.warn('Anteckningar sparas bara under den här sessionen (webbläsaren tillåter inte lagring):', e && e.message); }
  const user = String(userId);
  const k = (model, sha) => docKey(user, model, sha);

  return {
    persistent: !!db,
    async load(model, sha) {
      const key = k(model, sha);
      if (db) { try { const rec = await tx(db, 'readonly', (s) => s.get(key)); if (rec && rec.user === user) return normalizeDoc(rec.doc); } catch { /* fall through */ } }
      const m = mem.get(key); return m ? normalizeDoc(m.doc) : null;
    },
    async save(doc) {
      const clean = normalizeDoc(doc); if (!clean) throw new Error('ogiltiga anteckningar');
      clean.updated = Date.now();
      const rec = { key: k(clean.model, clean.sha), user, doc: clean };
      if (!countAnns(clean)) { await this.remove(clean.model, clean.sha); return clean; }       // an empty library entry is not kept
      mem.set(rec.key, rec);
      if (db) { try { await tx(db, 'readwrite', (s) => s.put(rec)); } catch (e) { logger.warn('Anteckningarna kunde inte sparas i webbläsaren:', e && e.message); throw e; } }
      return clean;
    },
    async remove(model, sha) {
      const key = k(model, sha); mem.delete(key);
      if (db) { try { await tx(db, 'readwrite', (s) => s.delete(key)); } catch { /* nothing to remove */ } }
    },
    /** every library entry of this person */
    async list() {
      const out = new Map();
      if (db) { try { const all = await tx(db, 'readonly', (s) => s.index('user').getAll(user)); for (const r of all) { const d = normalizeDoc(r.doc); if (d) out.set(r.key, d); } } catch { /* memory only */ } }
      for (const [key, r] of mem) if (r.user === user && !out.has(key)) { const d = normalizeDoc(r.doc); if (d) out.set(key, d); }
      return [...out.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0));
    },
    async exportAll() { return { app: 'maskinpark-annotations', v: 1, exported: new Date().toISOString(), docs: await this.list() }; },
    /** merges a file into the library (never deletes anything); returns how many annotations were added */
    async importAll(json) {
      if (!json || json.app !== 'maskinpark-annotations' || json.v !== 1 || !Array.isArray(json.docs)) throw new Error('Det här är inte en anteckningsfil från Maskinpark.');
      let added = 0;
      for (const raw of json.docs.slice(0, 200)) {
        const d = normalizeDoc(raw); if (!d) continue;
        const have = await this.load(d.model, d.sha);
        const merged = have ? mergeDocs(have, d) : d;
        added += countAnns(merged) - (have ? countAnns(have) : 0);
        await this.save(merged);
      }
      return added;
    },
  };
}
