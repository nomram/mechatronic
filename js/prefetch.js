// Preloading: what the user is likely to tap next is fetched in the browser's idle time, so the tap feels instant.
//  - warmApp():      the code of every main page (once, after login / on start)
//  - warmManual():   from a machine page: the manual's reader code, its list of blocks and the access key (the PDF itself is read in pieces)
// Everything here is best effort: an error is swallowed (it only means the next tap loads normally), nothing is written anywhere, and nothing
// runs on a slow or data-saving connection.
const idle = (fn) => (window.requestIdleCallback ? window.requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 400));
const saveData = () => { const c = navigator.connection; return !!(c && (c.saveData || /(^|-)2g$/.test(c.effectiveType || ''))); };
const once = new Set();

/**
 * "On intent": a finger or the pointer on a link to a machine starts fetching that machine before the tap is finished (the page asks for it
 * first thing, and the read cache hands over the very same request). A swipe that was a scroll only costs one small read.
 * @param {{machines:{get:Function}}} api
 */
export function warmOnIntent(api) {
  if (once.has('intent') || typeof document === 'undefined') return; once.add('intent');
  const seen = new Map();
  const on = (ev) => {
    if (saveData()) return;
    const a = ev.target && ev.target.closest ? ev.target.closest('a[href^="#/m/"]') : null; if (!a) return;
    const num = decodeURIComponent((a.getAttribute('href').split('/')[2] || '').split('?')[0]); if (!num) return;
    const t = Date.now(); if (t - (seen.get(num) || 0) < 10_000) return; seen.set(num, t);
    try { Promise.resolve(api.machines.get(num)).catch(() => {}); } catch { /* best effort */ }
  };
  document.addEventListener('touchstart', on, { passive: true }); document.addEventListener('pointerover', on, { passive: true });
}

const PAGES = ['dashboard', 'machine', 'calendar', 'catalog', 'scan', 'assistant', 'messages', 'notes', 'manual', 'logs', 'admin'];

export function warmApp() {
  if (saveData() || once.has('app')) return; once.add('app');
  let i = 0;
  const next = () => { if (i >= PAGES.length) return; const f = PAGES[i++]; import(`./pages/${f}.js`).catch(() => {}).finally(() => idle(next)); };
  idle(next);
}

/** @param {{manuals:{get:Function}, documents?:{list:Function}}} api  @param {string} model  a model code (the extra documents of the model are warmed too) */
export function warmManual(api, model) {
  if (saveData() || !model || once.has('m:' + model)) return; once.add('m:' + model);
  idle(async () => {
    try {
      const info = await api.manuals.get(model);
      if (info && info.path) await fetch(new URL(`${info.path}/manifest.json`, document.baseURI), { cache: 'no-cache' }).catch(() => {});
      await import('./pdfview.js').catch(() => {});                                   // the reader
      import('../vendor/pdfjs/pdf.min.mjs').catch(() => {});                          // PDF.js itself (the same URL the reader imports, so it is ready)
      fetch(new URL('vendor/pdfjs/pdf.worker.min.mjs', document.baseURI)).catch(() => {});
    } catch { /* best effort */ }
  });
}
