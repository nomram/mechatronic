// The picker for the looks in modules/looks-core.js: choices apply at once, one button puts everything back. Plain Swedish only.
import { html, asHtml } from './util.js';
import { icon, openDialog } from './ui.js';
import { LOOKS, DENSITIES, LISTS, activeChoice, setChoice, resetLooks } from '../modules/looks-core.js';
export { applyLooks } from '../modules/looks-core.js';

const SECTIONS = [
  ['look', 'Stil', LOOKS, 'Färger och former.'],
  ['density', 'Täthet', DENSITIES, 'Hur mycket som får plats. Går att välja till vilken stil som helst.'],
  ['list', 'Maskinlistan', LISTS, 'Hur maskinerna visas på första sidan.'],
];

const choice = (kind, x, on) => html`<button type="button" class="look-choice" data-act="pick" data-kind="${kind}" data-k="${x.key}" aria-pressed="${on}">
  <span class="look-sw ${kind}" data-k="${x.key}" aria-hidden="true"><i></i><i></i><i></i></span>
  <span class="grow"><b>${x.name}</b><span class="muted small">${x.text}</span></span><span class="look-tick" aria-hidden="true">${on ? icon('check', 20) : ''}</span></button>`;

/** the picker: choices apply at once, one button puts everything back */
export function openLookPicker() {
  const body = () => html`<div class="row"><div class="grow"><h2>Utseende</h2><div class="muted">Välj hur appen ska se ut. Det går alltid att byta tillbaka. Valet gäller bara den här telefonen eller datorn.</div></div>
      <button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
    <div class="stack" style="gap:10px">${SECTIONS.map(([kind, title, items, help]) => html`<h3 class="look-h">${title}</h3><div class="muted small" style="margin-top:-6px">${help}</div>
      <div class="look-group">${items.map((x) => choice(kind, x, x.key === activeChoice(kind)))}</div>`)}
      <div class="row wrap look-actions"><button type="button" class="btn" data-act="reset">Tillbaka till hur det var</button><button type="button" class="btn primary" data-act="close">Klart</button></div></div>`;
  const redraw = (c) => { const box = c.dlg.querySelector('.look-box'); if (box) box.innerHTML = asHtml(body()); };
  return openDialog({
    wide: true,
    body: html`<div class="look-box">${body()}</div>`,
    on: {
      pick: (el, e, c) => { setChoice(el.dataset.kind, el.dataset.k); redraw(c); },
      reset: (el, e, c) => { resetLooks(); redraw(c); },
    },
  });
}

/** the small button at the bottom of the screen that opens the picker (shown to administrators, who compare looks) */
export function mountLookPill() {
  if (document.getElementById('look-pill')) return;
  const b = document.createElement('button');
  b.id = 'look-pill'; b.type = 'button'; b.className = 'look-pill'; b.setAttribute('aria-label', 'Välj utseende');
  b.innerHTML = asHtml(icon('theme', 16)) + '<span>Utseende</span>';
  b.addEventListener('click', () => openLookPicker());
  document.body.appendChild(b);
}
export const unmountLookPill = () => { const b = document.getElementById('look-pill'); if (b) b.remove(); };
