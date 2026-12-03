// Drafts of processed manuals: the encrypted files and the key wait here, in THIS browser, until the admin publishes them to GitHub (at a
// good moment - on Wi-Fi, when the token is at hand). Nothing is uploaded by saving a draft. One draft per model; publishing or deleting removes it.
// The draft holds the decryption key, so it is only kept for the signed-in admin (user id in the record) and is shown only to them.
const DB = 'mp-manual-drafts'; const STORE = 'drafts';

function open() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('Webbläsaren tillåter inte lagring av utkast.'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' }); };
    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error || new Error('lagringsfel')); req.onblocked = () => reject(new Error('lagringen är blockerad'));
  });
}
const run = (db, mode, fn) => new Promise((resolve, reject) => { const t = db.transaction(STORE, mode); const r = fn(t.objectStore(STORE)); t.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined); t.onerror = () => reject(t.error); t.onabort = () => reject(t.error); });

const idOf = (user, model) => `${user}|${String(model).toUpperCase()}`;

/** @param {{user:string, model:string, name:string, key:string, isPublic:boolean, files:{path:string,data:Uint8Array}[], stats:object}} d */
export async function saveDraft(d) {
  const db = await open(); await run(db, 'readwrite', (s) => s.put({ id: idOf(d.user, d.model), user: String(d.user), model: d.model.toUpperCase(), name: d.name, key: d.key, isPublic: !!d.isPublic, files: d.files, stats: d.stats, createdAt: Date.now() }));
}
export async function getDraft(user, model) {
  const db = await open(); const r = await run(db, 'readonly', (s) => s.get(idOf(user, model))); return r && r.user === String(user) ? r : null;
}
export async function removeDraft(user, model) {
  const db = await open(); await run(db, 'readwrite', (s) => s.delete(idOf(user, model)));
}
export async function listDrafts(user) {
  const db = await open(); const all = await run(db, 'readonly', (s) => s.getAll()); return (all || []).filter((x) => x.user === String(user)).sort((a, b) => b.createdAt - a.createdAt);
}
