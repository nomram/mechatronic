// Remembers where the user has been, so "back" really goes back (and lands where they were):
//  - every history entry gets a number; the address of each entry, its scroll position and the view state of its page (search text, filter ...)
//    are kept for this tab (sessionStorage), so going back to the catalogue shows the same search and the same scroll position
//  - the back link on a page points at the page you came from and names it ("Katalog"), and a click does history.back()
//  - switching between the tabs of one machine replaces the history entry, so one "back" leaves the machine instead of stepping through tabs
const KEY = 'mp_nav';
const LABELS = { '': 'Maskiner', maskiner: 'Maskiner', m: 'Maskin', kalender: 'Kalender', katalog: 'Katalog', skanna: 'Skanna', assistent: 'Assistent', loggar: 'Loggar', anteckningar: 'Anteckningar', admin: 'Admin', manual: 'Manual' };
const MAX = 80;                                               // entries kept; older ones are forgotten

let H = { i: 0, hashes: [], scroll: {}, mem: {} };
try { const s = JSON.parse(sessionStorage.getItem(KEY) || 'null'); if (s && Array.isArray(s.hashes)) H = { i: 0, scroll: {}, mem: {}, ...s }; } catch { /* a fresh start */ }
let tracked = null;                                           // the address of the entry on screen
let popped = false;                                           // the last move was back/forward (not a new link)
let replaceNext = false;                                      // the next move replaces the entry (machine tabs)

const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(H)); } catch { /* storage full or off: nothing is remembered, nothing breaks */ } };
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
window.addEventListener('popstate', () => { popped = true; });

/** Call at the start of every navigation (not for a redraw of the same page). */
export function arrive() {
  const hash = location.hash;
  if (hash === tracked) return { back: false };
  if (tracked !== null) H.scroll[H.i] = Math.round(window.scrollY);            // where the page we are leaving was scrolled to
  const st = history.state;
  const back = popped; popped = false;
  if (st && Number.isInteger(st.mpi)) H.i = st.mpi;                              // back / forward / reload: the entry's number is known
  else if (replaceNext) { /* same entry, new address */ }
  else if (tracked === null && !H.hashes.length) H.i = 0;                        // first page of this tab
  else {
    H.i += 1;                                                                    // a new entry; everything "forward" of it is gone
    for (const k of Object.keys(H.mem)) if (Number(k) >= H.i) delete H.mem[k];
    for (const k of Object.keys(H.scroll)) if (Number(k) >= H.i) delete H.scroll[k];
  }
  replaceNext = false;
  H.hashes.length = H.i; H.hashes[H.i] = hash;
  if (H.i > MAX) { H.hashes[H.i - MAX] = null; delete H.mem[H.i - MAX]; delete H.scroll[H.i - MAX]; }
  try { history.replaceState({ ...(history.state || {}), mpi: H.i }, ''); } catch { /* ignore */ }
  tracked = hash; save();
  return { back };
}

/** View state of the page on screen: survives going to another page and back (but not a new visit). */
export function memory() {
  const m = () => (H.mem[H.i] || (H.mem[H.i] = {}));
  return { get: (k, d) => (k in m() ? m()[k] : d), set: (k, v) => { m()[k] = v; save(); } };
}

/** Scrolls to where this entry was left (after going back); pages that load slowly get a second and third try. */
export function restoreScroll() {
  const y = H.scroll[H.i]; if (!y) return false;
  const go = () => window.scrollTo({ top: y });
  go(); setTimeout(() => { if (Math.abs(window.scrollY - y) > 4) go(); }, 250); setTimeout(() => { if (Math.abs(window.scrollY - y) > 4) go(); }, 900);
  return true;
}

const labelOf = (hash) => { const p = String(hash || '').replace(/^#\/?/, '').split('?')[0].split('/')[0]; return Object.prototype.hasOwnProperty.call(LABELS, p) ? LABELS[p] : ''; };

/** The back link of the page points at the page we came from. */
export function retargetBack(root) {
  const link = (root || document).querySelector('a.back'); const prev = H.i > 0 ? H.hashes[H.i - 1] : null;
  if (!link || !prev) return;
  const label = labelOf(prev); if (!label) return;
  link.setAttribute('href', prev); link.dataset.hist = '1'; link.title = `Tillbaka till ${label.toLowerCase()} (Esc)`;
  const last = link.lastChild; if (last && last.nodeType === 3) last.textContent = ` ${label}`;
}

/** One global handler: back links that know their history, and machine tabs that replace the entry. */
export function installClicks() {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const a = e.target.closest && e.target.closest('a'); if (!a) return;
    if (a.matches('a.back[data-hist]') && H.i > 0) { e.preventDefault(); history.back(); return; }
    if (a.closest('nav.tabs') && a.getAttribute('href') && a.getAttribute('href').startsWith('#/m/') && a.getAttribute('href') !== location.hash) {
      e.preventDefault(); replaceNext = true; location.replace(a.getAttribute('href'));
    }
  });
}
