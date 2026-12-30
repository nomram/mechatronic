// Icons, dialogs and toasts. Icons are inline SVG (line style, 24px grid) - no icon font, no network.
import { html, raw, asHtml, delegate } from './util.js';

// One line style on a 24px grid. A value is the outline path; [outline, solid] adds a filled part (dots, the theme half).
const P = {
  menu: 'M4 6h16M4 12h16M4 18h16',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  pin: 'M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.500C19 14.800 12 21 12 21zM12 7.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z',
  home: 'M3 11l9-8 9 8M5 10v10h14V10M10 20v-6h4v6',
  machine: 'M4 8h11v8H4zM15 11h2a3 3 0 0 1 3 3v2M9.5 8V4.5M7 4.5h5M7 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM15 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  settings: 'M4 7h9M17 7h3M15 5v4M4 17h3M11 17h9M9 15v4',
  calendar: 'M5 5h14a1.5 1.5 0 0 1 1.5 1.5V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V6.5A1.5 1.5 0 0 1 5 5zM3.5 10h17M8 3v4M16 3v4',
  cardbig: 'M6 4h12a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 18 20H6a1.5 1.5 0 0 1-1.5-1.5v-13A1.5 1.5 0 0 1 6 4zM8 13h8M8 16.5h5',
  cardmid: 'M4.5 4.5h6v6h-6zM13.5 4.500h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z',
  cardsmall: 'M4 4h4v4H4zM10 4h4v4h-4zM16 4h4v4h-4zM4 10h4v4H4zM10 10h4v4h-4zM16 10h4v4h-4zM4 16h4v4H4zM10 16h4v4h-4zM16 16h4v4h-4z',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  checklist: 'M3.5 6.5l1.8 1.8L8.5 5M3.5 16.5l1.8 1.8L8.5 15M12 7h8.5M12 17h8.5',
  box: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  inbox: 'M3 13l3-8h12l3 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 13h5l1.5 2.5h5L16 13h5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-3.3 2.9-5.5 6.5-5.5s6.5 2.2 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.8c2.1.8 3.5 2.6 3.5 5.2',
  log: 'M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5M8.5 13h7M8.5 17h5',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 20h1',
  link: 'M14 4h6v6M20 4l-9 9M18 14v5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 19V8.5A1.5 1.5 0 0 1 5.5 7H10',
  phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1.5 1.5 0 0 1-1.5 1.5C10.5 20 4 13.5 3.5 5.5A1.5 1.5 0 0 1 5 4z',
  sms: ['M5 4.5h14A1.5 1.5 0 0 1 20.5 6v9a1.5 1.5 0 0 1-1.5 1.5H9l-4.5 4v-4A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5z', 'M7 10.5a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0zM10.8 10.5a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0zM14.6 10.5a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0z'],
  mail: 'M4.5 5.5h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM4 7l8 6 8-6',
  share: 'M18 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM6 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8.2 10.8l7.6-4.1M8.2 13.2l7.6 4.1',
  book: 'M12 6c-2-1.5-4.5-2-8.5-2v14c4 0 6.500.5 8.5 2 2-1.5 4.5-2 8.5-2V4c-4 0-6.500.5-8.5 2zM12 6v14',
  add: 'M12 5v14M5 12h14',
  pause: 'M8.5 5v14M15.5 5v14',
  play: 'M7 5l12 7-12 7z',
  basket: 'M2.5 9.5h19M4.2 9.5l1.6 9.2a1.6 1.6 0 0 0 1.6 1.3h9.2a1.6 1.6 0 0 0 1.6-1.3l1.6-9.2M7.5 9.5L11 4M16.5 9.5L13 4M9.5 13v4M14.5 13v4M12 13v4',
  smile: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.2 13.8a4.2 4.2 0 0 0 7.6 0M9 9.6h.01M15 9.6h.01',
  photo: 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 16.5l5-5 4 4 2.500-2.500 5 5M9 8.600h.01',
  wrench: 'M14.7 6.3a4 4 0 0 0-5.3 5.2l-6 6a1.7 1.7 0 0 0 2.4 2.4l6-6a4 4 0 0 0 5.2-5.3l-2.6 2.6-2.3-2.3z',
  close: 'M6 6l12 12M18 6L6 18',
  key: 'M8 11.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM10.5 13L20 3.5M16 7.5l2.5 2.5M13.5 10l2 2',
  bookmark: 'M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z',
  zoomin: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4M8 11h6M11 8v6',
  zoomout: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4M8 11h6',
  headset: 'M4 14v-2a8 8 0 0 1 16 0v2M4 14h2.5v5H5a1 1 0 0 1-1-1zM20 14h-2.5v5H19a1 1 0 0 0 1-1zM17.5 19.5c0 1-2 1.5-5.5 1.5',
  back: 'M19 12H5M11 6l-6 6 6 6',
  next: 'M9 5l7 7-7 7',
  prev: 'M15 5l-7 7 7 7',
  theme: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 3a9 9 0 0 1 0 18z'],
  copy: 'M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  lock: 'M6 10.5h12a1.5 1.5 0 0 1 1.5 1.5v7.5A1.5 1.5 0 0 1 18 21H6a1.5 1.5 0 0 1-1.5-1.5V12A1.5 1.5 0 0 1 6 10.5zM8 10.5V7a4 4 0 0 1 8 0v3.5',
  user: 'M12 11.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 21c0-3.6 3.4-6 7.5-6s7.5 2.4 7.5 6',
  logout: 'M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4M16 8l4 4-4 4M20 12H9',
  camera: 'M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  chat: 'M5 5h14a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-7l-4.500 3.500V17H5a1.5 1.5 0 0 1-1.500-1.500v-9A1.5 1.5 0 0 1 5 5zM8 9.500h8M8 12.500h5',
  send: 'M20.500 3.500L10 14M20.500 3.500l-6.500 17-4-7-7-4z',
  trash: 'M5 7h14M10 7V4.500h4V7M7 7l1 13h8l1-13M10.500 11v6M13.500 11v6',
  edit: 'M4 20l1-4.5L16 4.5a2.1 2.1 0 0 1 3 3L8 18.5zM14 6.5l3 3',
  minus: 'M6 12h12',
  warn: 'M12 4L2.5 20h19zM12 10v4M12 17h.01',
  print: 'M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v7H7z',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  mic: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21',
  pan: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
  first: 'M17 6l-6 6 6 6M7 6v12',
  last: 'M7 6l6 6-6 6M17 6v12',
  rotate: 'M20 12a8 8 0 1 1-2.5-5.8M20 4v5h-5',
  undo: 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  redo: 'M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
  highlighter: 'M14 4l6 6-8 8H8l-2-2v-4zM6 16l-3 4h6l1-1M11 7l6 6',
  note: 'M5 4h14a1 1 0 0 1 1 1v9l-6 6H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM20 14h-6v6M8 9h8M8 13h3',
  eraser: 'M8 20l-4.5-4.5a1.5 1.5 0 0 1 0-2.1L13 4a1.5 1.5 0 0 1 2.1 0l5 5a1.5 1.5 0 0 1 0 2.1L11 20zM8 20h12M8.5 8.5l7 7',
  more: ['', 'M10.3 5a1.7 1.7 0 1 0 3.4 0 1.7 1.7 0 1 0-3.4 0zM10.3 12a1.7 1.7 0 1 0 3.4 0 1.7 1.7 0 1 0-3.4 0zM10.3 19a1.7 1.7 0 1 0 3.4 0 1.7 1.7 0 1 0-3.4 0z'],
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  split: 'M3.5 5.5h17v13h-17zM12 5.5v13',
  spark: 'M11 3l2 5.5 5.5 2-5.5 2-2 5.5-2-5.5-5.5-2 5.5-2zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z',
  shield: 'M12 3l8 3v5c0 5-3.4 8.5-8 10-4.6-1.5-8-5-8-10V6zM8.5 12l2.5 2.5 4.5-4.5',
};

// The Maskinpark mark: a blue tile, an "M" drawn as one pump hose, and a drop of grout from its end (orange, as in the Betongåkuten logo).
// Inline, so it needs no request and can draw itself (draw = true); every copy gets its own gradient id.
let logoCount = 0;
export const logoMark = (size = 32, { draw = false, className = '' } = {}) => {
  const id = `lgm${++logoCount}`;
  return raw(`<svg class="logo${draw ? ' draw' : ''} ${className}" viewBox="0 0 64 64" width="${size}" height="${size}" aria-hidden="true" focusable="false"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4f93ff"/><stop offset="1" stop-color="#1747b8"/></linearGradient></defs><rect width="64" height="64" rx="18" fill="url(#${id})"/><path d="M0 18C0 8 8 0 18 0h28c10 0 18 8 18 18v6C46 34 20 32 0 22z" fill="#fff" opacity=".1"/><path class="lg-m" pathLength="100" d="M18 46V20l14 17 14-17v14" fill="none" stroke="#fff" stroke-width="6.6" stroke-linecap="round" stroke-linejoin="round"/><circle class="lg-drop" cx="46" cy="46" r="4.6" fill="#ffa43a"/></svg>`);
};

export const icon = (name, size = 24) => {
  const def = P[name] || P.box;
  const [line, solid] = Array.isArray(def) ? def : [def, ''];
  return raw(`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${line ? `<path d="${line}"/>` : ''}${solid ? `<path d="${solid}" fill="currentColor" stroke="none"/>` : ''}</svg>`);
};

// ---------- toasts ----------
let toastHost;
export function toast(msg, { error = false, ms = 3800, action = '', onAction = null } = {}) {
  if (!toastHost) { toastHost = document.createElement('div'); toastHost.className = 'toasts'; toastHost.setAttribute('role', 'status'); toastHost.setAttribute('aria-live', 'polite'); document.body.appendChild(toastHost); }
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' err' : '');
  el.textContent = msg;                                 // textContent: a message is never parsed as HTML
  if (action) {
    toastHost.querySelectorAll('.toast.undo').forEach((t) => t.remove());     // only the latest thing can be undone from here
    el.classList.add('undo');
    const b = document.createElement('button'); b.type = 'button'; b.textContent = action;
    b.addEventListener('click', () => { el.remove(); onAction(); }, { once: true });      // a double press acts once
    el.appendChild(b);
  }
  toastHost.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

// ---------- dialogs ----------
// Works with the native <dialog> where it exists, and with a plain overlay where it does not (iOS before 15.4). On Android the
// hardware Back button closes the dialog instead of leaving the page: each open dialog pushes one history entry, and Back pops it.
const openStack = [];
let popping = false;
let settling = null;      // closing a dialog moves history back one step, which takes the browser a moment
let settled = null;

/** resolves once that step is done: navigate or open the next dialog only after it, or the step would undo them */
export const dialogsSettled = () => settling || Promise.resolve();
function stepBack() {
  popping = true;
  settling = new Promise((resolve) => {
    settled = () => { settled = null; settling = null; resolve(); };
    setTimeout(() => settled && settled(), 500);                 // a browser that never reports it must not hang the app
  });
  history.back();
  return settling;
}

window.addEventListener('popstate', () => {
  if (popping) { popping = false; if (settled) settled(); return; }
  const top = openStack[openStack.length - 1];
  if (top) top.dismiss();                       // Back = close the topmost dialog
});

/** For a dialog that is built elsewhere (the picture viewer): it joins the same Back-button handling as openDialog. Call the returned function when it has closed. */
export function trackDialog(dlg) {
  const entry = { viaBack: false, dismiss: () => { entry.viaBack = true; try { dlg.close(); } catch { /* already closed */ } } };
  history.pushState({ mpDialog: true }, '');
  openStack.push(entry);
  return () => { const i = openStack.indexOf(entry); if (i >= 0) openStack.splice(i, 1); return history.state && history.state.mpDialog && !entry.viaBack ? stepBack() : Promise.resolve(); };
}

let titleNo = 0;
/**
 * Opens a modal dialog. `body` is an html`` value. `on` maps data-act names to handlers; `onSubmit` handles the form (the submit
 * buttons are disabled while it runs, so a double tap can never save twice). Resolves when closed (Esc, backdrop, Back, dlg.close()).
 */
export function openDialog({ body, wide = false, on = {}, onSubmit = null, onOpen = null }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = wide ? 'wide' : '';
    dlg.innerHTML = `<div class="dlg">${asHtml(body)}</div>`;
    const heading = dlg.querySelector('h2'); if (heading) { if (!heading.id) heading.id = `dlg-title-${++titleNo}`; dlg.setAttribute('aria-labelledby', heading.id); }      // what a screen reader says when it opens
    document.body.appendChild(dlg);

    const native = typeof dlg.showModal === 'function';
    let backdrop = null;
    let closed = false;
    const entry = {};
    // what somebody has typed into a form here; leaving by Esc, Back or a click beside the dialog asks before it is thrown away
    let typed = false;
    let asking = false;
    dlg.addEventListener('input', (e) => { const t = e.target; if (t.closest && t.closest('form') && t.matches('textarea, input:not([type=search]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range]):not([type=hidden])')) typed = true; });
    async function leave(viaBack) {
      if (!typed) { entry.viaBack = viaBack; return finish(null); }
      if (viaBack) history.pushState({ mpDialog: true }, '');           // Back took our step: put it back while we ask
      if (asking) return;
      asking = true;
      const yes = await confirmDialog({ title: 'Stänga utan att spara?', text: 'Det du har skrivit går förlorat.', ok: 'Stäng', cancel: 'Skriv vidare', danger: true });
      asking = false;
      if (yes) { entry.viaBack = false; finish(null); }
    }

    function finish(value) {
      if (closed) return;
      closed = true;
      const i = openStack.indexOf(entry); if (i >= 0) openStack.splice(i, 1);
      try { if (native) dlg.close(); else dlg.removeAttribute('open'); } catch { /* already closed */ }
      dlg.remove(); if (backdrop) backdrop.remove();
      // we pushed one history entry when opening; take it back unless Back itself closed us
      const done = () => resolve(value === undefined ? null : value);
      if (history.state && history.state.mpDialog && !entry.viaBack) stepBack().then(done); else done();
    }

    history.pushState({ mpDialog: true }, '');
    openStack.push(entry);
    // Back pressed: the browser already moved history, so only close (do not go back again)
    entry.dismiss = () => { leave(true); };
    entry.force = () => { entry.viaBack = true; finish(null); };        // the page changed underneath: nothing to ask

    dlg.addEventListener('cancel', (e) => { e.preventDefault(); leave(false); });   // Esc
    // only a press that both starts and ends beside the dialog: selecting text and letting go outside is not a wish to close
    let beside = false;
    dlg.addEventListener('pointerdown', (e) => { beside = e.target === dlg; });
    dlg.addEventListener('click', (e) => { if (e.target === dlg && beside) leave(false); beside = false; });
    delegate(dlg, {
      close: () => { entry.viaBack = false; finish(null); },
      ...Object.fromEntries(Object.entries(on).map(([k, f]) => [k, (el, e) => f(el, e, { close: (v) => { entry.viaBack = false; finish(v); }, dlg })])),
    });
    dlg.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!onSubmit) return;
      const buttons = [...e.target.querySelectorAll('button[type="submit"], button:not([type])')];
      buttons.forEach((b) => { b.disabled = true; });
      try { await onSubmit(e.target, { close: (v) => { entry.viaBack = false; finish(v); }, dlg }); }
      catch (err) { toast((err && err.message) || 'Något gick fel', { error: true }); }
      finally { buttons.forEach((b) => { b.disabled = false; }); }
    });

    if (native) dlg.showModal();
    else { backdrop = document.createElement('div'); backdrop.className = 'dialog-backdrop'; document.body.appendChild(backdrop); dlg.classList.add('polyfill'); dlg.setAttribute('open', ''); }
    if (onOpen) onOpen(dlg, { close: (v) => { entry.viaBack = false; finish(v); } });
    const first = dlg.querySelector('[autofocus], input:not([type=hidden]):not([type=checkbox]), select, textarea');
    if (first && !matchMedia('(pointer: coarse)').matches) first.focus();    // on a phone, do not pop the keyboard up unasked
  });
}

export async function confirmDialog({ title, text = '', ok = 'OK', cancel = 'Avbryt', danger = false }) {
  const r = await openDialog({
    body: html`<h2>${title}</h2>${text ? html`<p class="muted">${text}</p>` : ''}
      <div class="actions"><button class="btn text" data-act="close">${cancel}</button><button class="btn ${danger ? 'danger' : 'primary'}" data-act="yes">${ok}</button></div>`,
    on: { yes: (el, e, c) => c.close('yes') },
  });
  return r === 'yes';
}

/** Close every open dialog without touching history - used when the page changes underneath them. */
export function closeAllDialogs() {
  for (const e of [...openStack]) { if (e.force) e.force(); else { e.viaBack = true; e.dismiss(); } }
  document.querySelectorAll('dialog, .dialog-backdrop').forEach((d) => d.remove());
}

/**
 * A small context menu at the pointer (right click, long press). items: [{ label, danger, disabled, run }]. Closes on a click anywhere
 * else, Esc, scrolling or resizing. Everything it offers must also be reachable by visible buttons: this is a shortcut, never the only way.
 */
export function contextMenu(ev, items) {
  ev.preventDefault();
  document.querySelectorAll('.ctx-menu').forEach((m) => m.remove());
  const menu = document.createElement('div');
  menu.className = 'ctx-menu'; menu.setAttribute('role', 'menu');
  for (const it of items.filter(Boolean)) {
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'menuitem'); b.textContent = it.label; b.disabled = !!it.disabled;
    if (it.danger) b.className = 'danger';
    b.addEventListener('click', () => { close(); it.run(); });
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const w = menu.offsetWidth; const h = menu.offsetHeight;
  menu.style.left = `${Math.max(4, Math.min(ev.clientX, innerWidth - w - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(ev.clientY, innerHeight - h - 4))}px`;
  const first = menu.querySelector('button:not([disabled])'); if (first) first.focus();
  function close() { menu.remove(); document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key, true); removeEventListener('scroll', close, true); removeEventListener('resize', close); }
  function away(e) { if (!menu.contains(e.target)) close(); }
  function key(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', key, true); addEventListener('scroll', close, true); addEventListener('resize', close);
}
