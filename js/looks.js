// The picker for the looks in modules/looks-core.js: choices apply at once, one button puts everything back. Plain Swedish only.
import { html, asHtml } from './util.js';
import { icon, openDialog } from './ui.js';
import { LOOKS, LISTS, activeLook, activeList, setLook, setList, resetLooks } from '../modules/looks-core.js';
export { applyLooks } from '../modules/looks-core.js';

const choice = (kind, x, on) => html`<button type="button" class="look-choice" data-act="${kind}" data-k="${x.key}" aria-pressed="${on}">
  ${kind === 'look' ? html`<span class="look-sw" data-k="${x.key}" aria-hidden="true"><i></i><i></i><i></i></span>` : html`<span class="look-sw list" data-k="${x.key}" aria-hidden="true"><i></i><i></i><i></i></span>`}
  <span class="grow"><b>${x.name}</b><span class="muted small">${x.text}</span></span><span class="look-tick" aria-hidden="true">${on ? icon('check', 20) : ''}</span></button>`;

/** the picker: choices apply at once, one button puts everything back */
export function openLookPicker() {
  const body = () => html`<div class="row"><div class="grow"><h2>Utseende</h2><div class="muted">Välj hur appen ska se ut. Det går alltid att byta tillbaka. Valet gäller bara den här telefonen eller datorn.</div></div>
      <button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
    <div class="stack" style="gap:10px"><h3 class="look-h">Stil</h3>${LOOKS.map((x) => choice('look', x, x.key === activeLook()))}
      <h3 class="look-h">Maskinlistan</h3>${LISTS.map((x) => choice('list', x, x.key === activeList()))}
      <div class="row wrap" style="justify-content:space-between;gap:8px;margin-top:6px"><button type="button" class="btn" data-act="reset">Tillbaka till hur det var</button><button type="button" class="btn primary" data-act="close">Klart</button></div></div>`;
  const redraw = (c) => { const box = c.dlg.querySelector('.look-box'); if (box) box.innerHTML = asHtml(body()); };
  return openDialog({
    body: html`<div class="look-box">${body()}</div>`,
    on: {
      look: (el, e, c) => { setLook(el.dataset.k); redraw(c); },
      list: (el, e, c) => { setList(el.dataset.k); redraw(c); },
      reset: (el, e, c) => { resetLooks(); redraw(c); },
    },
  });
}

/** the small button at the bottom of the screen that opens the picker (shown to administrators, who compare looks) */
export function mountLookPill() {
  if (document.getElementById('look-pill')) return;
  const b = document.createElement('button');
  b.id = 'look-pill'; b.type = 'button'; b.className = 'look-pill'; b.setAttribute('aria-label', 'Välj utseende');
  b.innerHTML = String(icon('theme', 16)) + '<span>Utseende</span>';
  b.addEventListener('click', () => openLookPicker());
  document.body.appendChild(b);
}
export const unmountLookPill = () => { const b = document.getElementById('look-pill'); if (b) b.remove(); };
