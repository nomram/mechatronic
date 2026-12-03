// Small helpers: HTML escaping template tag, delegated events, formatting.
// Rule of the house: nothing a user typed ever reaches innerHTML except through html`...` (which escapes every
// interpolation) or raw() of something this code built. Handlers are wired by data-act attributes + one listener,
// never inline onclick="..." (which would decode entities before running them).

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"'`]/g, (c) => ESC[c]);

export const raw = (s) => ({ __raw: String(s ?? '') });
const toHtml = (v) => (Array.isArray(v) ? v.map(toHtml).join('') : v && typeof v === 'object' && '__raw' in v ? v.__raw : esc(v));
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
export const machineUrl = (number) => `${location.origin}${location.pathname}#/m/${encodeURIComponent(number)}`;

export const fmtDateTime = (iso) => {
  try { return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Stockholm' }).format(new Date(iso)); } catch { return ''; }
};
export const fmtDate = (iso) => {
  try { return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'medium', timeZone: 'Europe/Stockholm' }).format(new Date(iso)); } catch { return ''; }
};
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
export const clone = (o) => JSON.parse(JSON.stringify(o));
