// Small helpers: HTML escaping template tag, delegated events, formatting.
// Rule of the house: nothing a user typed ever reaches innerHTML except through html`...` (which escapes every
// interpolation) or raw() of something this code built. Handlers are wired by data-act attributes + one listener,
// never inline onclick="..." (which would decode entities before running them).

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"'`]/g, (c) => ESC[c]);

const TRUSTED = new WeakSet();    // only objects made by raw() count as markup: a JSON value from the server that happens to carry a "__raw" key is just data and gets escaped
export const raw = (s) => { const o = { __raw: String(s ?? '') }; Object.defineProperty(o, 'toString', { value() { return this.__raw; } }); TRUSTED.add(o); return o; };   // toString: assigning it to innerHTML just works
const toHtml = (v) => (Array.isArray(v) ? v.map(toHtml).join('') : v && typeof v === 'object' && TRUSTED.has(v) ? v.__raw : esc(v));
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s; if (i < vals.length) out += toHtml(vals[i]); });
  return raw(out);
}
export const asHtml = (v) => toHtml(v);

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** One listener per root: data-act="name" (+ data-id, data-*) on any element inside. handlers[name](el, event). */
export function delegate(root, handlers, type = 'click') {
  root.addEventListener(type, (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || !root.contains(el)) return;
    const fn = handlers[el.dataset.act];
    if (fn) { if (el.tagName === 'A' && !el.dataset.native) e.preventDefault(); fn(el, e); }
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function debounce(fn, ms = 200) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

export function formField(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else out[el.name] = el.value;
  }
  return out;
}

/** The URL a QR label / share link points at: this page + #/m/<number>. */
// The address a QR label carries: a long random token (never the machine number), so a visitor cannot walk through the fleet.
// product photos of the models (img/models/<CODE>.webp, taken from the company site); only listed codes have one, so no broken images.
// A code or a model name ("ST5OV", "ST-5 OV", "st 5 ov") is matched ignoring case, spaces and dashes.
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const PHOTO_CODES = new Map(['IC310', 'IC311', 'IC325', 'IC650712', 'MRC30', 'MR6PN', 'DPV-H', 'ST5OV', 'HEMH-20', 'ID800', 'MA5002ID', 'TE1000', 'MA100S3R'].map((c) => [norm(c), c]));
// small = the 240 px copy (img/models/thumb/) for lists and cards: the first page never loads the big pictures
export const modelPhoto = (v, small = false) => { const c = PHOTO_CODES.get(norm(v)); return c ? `img/models/${small ? 'thumb/' : ''}${c}.webp` : ''; };
// the ST-5 and the flow meter are shown with the still of their 3D model instead (a light and a dark one: the one that matches the app's background is shown)
const MODEL_STILLS = { FMH: 'FM-H', ST5OV: 'ST5OV-utan', ST5VC: 'ST5OV-vagcell' };
/** @returns {{ l: string, d: string } | string} a light/dark pair of stills, or the one photo, or '' */
export const cardPhoto = (v, small = false) => { const s = MODEL_STILLS[norm(v)]; return s ? (small ? { l: `img/models/thumb/3d-${s}-l.webp`, d: `img/models/thumb/3d-${s}-d.webp` } : { l: `img/models/3d/${s}-l.webp`, d: `img/models/3d/${s}-d.webp` }) : modelPhoto(v, small); };
/** the picture of a model as markup ('' when it has none). wide = a full-width banner (the public page), else a square of `size` px */
export function modelPic(v, { cls = '', size = 72, alt = '', wide = false } = {}) {
  const p = cardPhoto(v, !wide && Number(size) <= 120); if (!p) return '';
  const a2 = esc(alt);
  if (typeof p === 'string') return wide ? html`<img class="pub-photo model-photo" src="${p}" alt="${alt}" style="margin-bottom:12px">` : html`<img class="model-thumb ${cls}" src="${p}" alt="${alt}" width="${size}" height="${size}" style="width:${Number(size)}px;height:${Number(size)}px" loading="lazy">`;
  return wide ? raw(`<span class="model-still wide"><img class="pub-photo still-l" src="${p.l}" alt="${a2}"><img class="pub-photo still-d" src="${p.d}" alt=""></span>`)
    : raw(`<span class="model-still ${esc(cls)}" data-still="${esc(norm(v))}" style="width:${Number(size)}px;height:${Number(size)}px"><img class="still-l" src="${p.l}" alt="${a2}" width="${Number(size)}" height="${Number(size)}" loading="lazy"><img class="still-d" src="${p.d}" alt="" width="${Number(size)}" height="${Number(size)}" loading="lazy"></span>`);
}
export const labelUrl = (token) => `${location.origin}${location.pathname}#/q/${encodeURIComponent(token)}`;
/** 24 hex characters = 96 random bits, same shape as the database's machines.public_token */
export const newToken = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');

export const fmtDateTime = (iso) => {
  try { return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Stockholm' }).format(new Date(iso)); } catch { return ''; }
};
export const fmtDate = (iso) => {
  try { return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'medium', timeZone: 'Europe/Stockholm' }).format(new Date(iso)); } catch { return ''; }
};
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
export const clone = (o) => JSON.parse(JSON.stringify(o));

/** Offers a text file as a download (CSV exports). Works on Android and iOS Safari (which hands it to the share sheet). */
export function downloadText(filename, text, type = 'text/csv;charset=utf-8') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener'; a.style.display = 'none';
  document.body.appendChild(a); a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 4000);
}

/**
 * Sizes an element to the space that is really left on the screen (below its own top edge, above the phone's bottom bar) and keeps
 * it right when the window or the on-screen keyboard changes. Returns a function that stops the listening.
 */
export function fitHeight(el, { minHeight = 320, extra = 8 } = {}) {
  const run = () => {
    const nav = document.querySelector('.nav'); const mobile = matchMedia('(max-width: 860px)').matches;
    const reserve = (mobile && nav ? nav.getBoundingClientRect().height + 4 : 24) + extra;
    const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    el.style.height = Math.max(minHeight, Math.floor(vh - el.getBoundingClientRect().top - reserve)) + 'px';
  };
  run();
  window.addEventListener('resize', run);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', run);
  return () => { window.removeEventListener('resize', run); if (window.visualViewport) window.visualViewport.removeEventListener('resize', run); };
}
