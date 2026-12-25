// A short-lived read cache in front of the Supabase api, so moving between pages (and opening a dialog that needs the same list) does not ask
// the database the same question again and again: it matters on a phone, where every question is a network round trip.
//  - the same read asked while it is still running shares ONE request
//  - a finished read is reused for `ttl` milliseconds (15 s)
//  - ANY write (create / update / set / cancel / send ...) empties the cache before and after it runs, so what you just changed is never stale
//  - other people's changes show up after at most `ttl` (the pages that must be live - a running inspection, messages, calls - are not cached)
const READS = new Set([
  'machines.list', 'machines.get', 'models.list', 'workshops.list', 'events.list',
  'service.tasksAll', 'service.recordsAll', 'service.fixes', 'service.tasks', 'service.records',
  'inspections.list', 'inspections.templates', 'inspections.board', 'inspections.notes', 'inspections.itemsFor',
  'parts.list', 'documents.list', 'products.facets', 'products.count', 'settings.orderInfo', 'users.list',
]);
// lists that hardly ever change (the models, the workshops, the documents, the filters, the checklists) are kept longer: they are asked on
// nearly every page, and a write by anyone on this device still empties them at once
export const LONG = new Set(['models.list', 'workshops.list', 'documents.list', 'products.facets', 'settings.orderInfo', 'inspections.templates']);
// names that change data; anything starting like this clears the cache
export const WRITE = /^(create|update|save|set|add|archive|unarchive|cancel|delete|remove|send|start|complete|verify|request|import|sync|book|mark|attach|detach|assign|reset|upload|change|toggle|answer|decline|ping|logout|login|invite|clear|publish|restore|rename|pause|resume|deactivate|activate|approve|edit|lock|unlock|link|unlink|move|apply|accept|reject|submit|record|order|connect|disconnect|reorder|rotate|release|watch|unwatch|dismiss)/i;

export function withReadCache(api, { ttl = 15000, longTtl = 120000, max = 150, now = () => Date.now() } = {}) {
  const store = new Map();                       // key -> { at, p }
  const clear = () => store.clear();
  const copy = (v) => { try { return typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)); } catch { return v; } };

  for (const ns of Object.keys(api)) {
    const obj = api[ns];
    if (!obj || typeof obj !== 'object' || ns === 'auth') continue;
    for (const method of Object.keys(obj)) {
      const fn = obj[method]; if (typeof fn !== 'function') continue;
      const name = `${ns}.${method}`;
      if (READS.has(name)) {
        obj[method] = (...args) => {
          let key; try { key = name + '|' + JSON.stringify(args); } catch { return fn.apply(obj, args); }
          const hit = store.get(key);
          if (hit && now() - hit.at < (LONG.has(name) ? longTtl : ttl)) return hit.p.then(copy);
          const entry = { at: now(), p: Promise.resolve(fn.apply(obj, args)) };
          store.set(key, entry);
          entry.p.catch(() => { if (store.get(key) === entry) store.delete(key); });      // a failure is never remembered
          if (store.size > max) store.delete(store.keys().next().value);
          return entry.p.then(copy);
        };
      } else if (WRITE.test(method)) {
        obj[method] = async (...args) => { clear(); try { return await fn.apply(obj, args); } finally { clear(); } };
      }
    }
  }
  api.cache = { clear, size: () => store.size };
  return api;
}
