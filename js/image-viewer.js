// A full-screen picture viewer: zoom (buttons, mouse wheel, double tap / double click, pinch), drag to move a zoomed picture, next / previous
// (buttons, arrow keys, swipe) when there are several, a strip of thumbnails, and X (or Esc) to go back to where you were.
//
// items: [{ src?: string, load?: () => Promise<string>, thumb?: string, alt?: string }]  - `load` is for pictures that are fetched when opened
// (a machine's pictures are stored in the database; only the small thumbnail is on the page).
import { html, asHtml } from './util.js';
import { icon, trackDialog } from './ui.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const MAX = 6, DOUBLE = 2.5;
const okSrc = (u) => typeof u === 'string' && /^(https:|data:image\/|blob:|img\/models\/)/.test(u);

/** @returns {Promise<void>} resolves when the viewer is closed */
export function openImageViewer({ items = [], index = 0, title = '' } = {}) {
  const list = items.filter(Boolean);
  if (!list.length) return Promise.resolve();
  return new Promise((resolve) => {
    let i = clamp(index, 0, list.length - 1), scale = 1, tx = 0, ty = 0, token = 0;
    const many = list.length > 1;
    const dlg = document.createElement('dialog');
    dlg.className = 'imgv'; dlg.setAttribute('aria-label', title || 'Bild');
    dlg.innerHTML = asHtml(html`
      <div class="imgv-bar"><span class="imgv-count" id="v-count" aria-live="polite"></span><span class="imgv-title">${title}</span>
        <button type="button" class="imgv-btn" data-v="out" aria-label="Zooma ut" title="Zooma ut (-)">${icon('zoomout', 22)}</button>
        <button type="button" class="imgv-btn" data-v="in" aria-label="Zooma in" title="Zooma in (+)">${icon('zoomin', 22)}</button>
        <button type="button" class="imgv-btn" data-v="fit" aria-label="Anpassa till skärmen" title="Anpassa (0)">${icon('expand', 22)}</button>
        <button type="button" class="imgv-btn imgv-x" data-v="close" aria-label="Stäng" title="Stäng (Esc)">${icon('close', 24)}</button></div>
      <div class="imgv-stage" id="v-stage">
        <img id="v-img" alt="" draggable="false">
        <div class="imgv-msg" id="v-msg">Laddar…</div>
        ${many ? html`<button type="button" class="imgv-nav prev" data-v="prev" aria-label="Föregående bild" title="Föregående (←)">${icon('prev', 28)}</button>
          <button type="button" class="imgv-nav next" data-v="next" aria-label="Nästa bild" title="Nästa (→)">${icon('next', 28)}</button>` : ''}
      </div>
      ${many ? html`<div class="imgv-strip" id="v-strip">${list.map((x, n) => html`<button type="button" data-v="go" data-i="${n}" aria-label="Bild ${n + 1}">${okSrc(x.thumb || x.src) ? html`<img src="${x.thumb || x.src}" alt="" draggable="false">` : html`<span>${n + 1}</span>`}</button>`)}</div>` : ''}`);
    document.body.appendChild(dlg);
    const $ = (s) => dlg.querySelector(s);
    const stage = $('#v-stage'), img = $('#v-img'), msg = $('#v-msg'), count = $('#v-count');

    // the picture fills the stage box and is drawn "contain": its real on-screen size is the fitted size, which is what limits the panning
    const fitted = () => { const w = img.naturalWidth || 1, h = img.naturalHeight || 1, k = Math.min(stage.clientWidth / w, stage.clientHeight / h); return { w: w * k, h: h * k }; };
    const bounds = () => { const f = fitted(); return { x: Math.max(0, (f.w * scale - stage.clientWidth) / 2), y: Math.max(0, (f.h * scale - stage.clientHeight) / 2) }; };
    const apply = () => {
      const b = bounds(); tx = clamp(tx, -b.x, b.x); ty = clamp(ty, -b.y, b.y);
      if (scale === 1) { tx = 0; ty = 0; }
      img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
      dlg.classList.toggle('zoomed', scale > 1);
      dlg.querySelector('[data-v="out"]').disabled = scale <= 1; dlg.querySelector('[data-v="in"]').disabled = scale >= MAX;
    };
    // zoom so that the point (cx, cy) of the screen stays where it is
    const zoomAt = (factor, cx, cy) => {
      const r = stage.getBoundingClientRect(); const px = cx - (r.left + r.width / 2), py = cy - (r.top + r.height / 2);
      const s2 = clamp(scale * factor, 1, MAX); const k = s2 / scale;
      tx = px - (px - tx) * k; ty = py - (py - ty) * k; scale = s2; apply();
    };
    const center = () => { const r = stage.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
    const reset = () => { scale = 1; tx = 0; ty = 0; apply(); };

    async function show(n) {
      i = (n + list.length) % list.length; const my = ++token; reset();
      count.textContent = many ? `${i + 1} / ${list.length}` : '';
      dlg.querySelectorAll('#v-strip button').forEach((b) => { const on = Number(b.dataset.i) === i; b.setAttribute('aria-current', String(on)); if (on) b.scrollIntoView({ block: 'nearest', inline: 'center' }); });
      img.alt = list[i].alt || ''; msg.textContent = 'Laddar…'; msg.classList.remove('hidden'); img.classList.add('loading');
      try {
        const src = list[i].src || (list[i].load ? await list[i].load() : '');
        if (my !== token) return;
        if (!okSrc(src)) throw new Error('no picture');
        img.onload = () => { if (my === token) { msg.classList.add('hidden'); img.classList.remove('loading'); apply(); } };
        img.onerror = () => { if (my === token) { msg.textContent = 'Bilden kunde inte visas.'; msg.classList.remove('hidden'); } };
        img.src = src;
        const next = list[(i + 1) % list.length]; if (many && next.src && okSrc(next.src)) { const pre = new Image(); pre.src = next.src; }      // the next one is fetched while this one is looked at
      } catch { if (my === token) { msg.textContent = 'Bilden kunde inte visas.'; msg.classList.remove('hidden'); } }
    }

    const close = () => { if (dlg.open) dlg.close(); };
    dlg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]'); if (!b) return;
      const v = b.dataset.v;
      if (v === 'close') close();
      else if (v === 'next') show(i + 1); else if (v === 'prev') show(i - 1);
      else if (v === 'go') show(Number(b.dataset.i));
      else if (v === 'in') { const [x, y] = center(); zoomAt(1.5, x, y); }
      else if (v === 'out') { const [x, y] = center(); zoomAt(1 / 1.5, x, y); }
      else if (v === 'fit') reset();
    });
    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' && many) { e.preventDefault(); show(i + 1); }
      else if (e.key === 'ArrowLeft' && many) { e.preventDefault(); show(i - 1); }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); const [x, y] = center(); zoomAt(1.5, x, y); }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); const [x, y] = center(); zoomAt(1 / 1.5, x, y); }
      else if (e.key === '0') { e.preventDefault(); reset(); }
      else e.stopPropagation();
    });
    stage.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.18 : 1 / 1.18, e.clientX, e.clientY); }, { passive: false });

    // pointer: one finger / the mouse moves a zoomed picture or swipes between pictures; two fingers pinch; a quick second tap zooms
    const ptrs = new Map(); let g = null; let lastTap = { t: 0, x: 0, y: 0 };
    stage.addEventListener('pointerdown', (e) => {
      if (e.target.closest('[data-v]')) return;
      stage.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; g = { pinch: true, d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: scale }; }
      else if (ptrs.size === 1) g = { x: e.clientX, y: e.clientY, tx, ty, moved: 0, t: Date.now() };
    });
    stage.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId) || !g) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (g.pinch && ptrs.size >= 2) { const [a, b] = [...ptrs.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y) || 1; zoomAt((clamp(g.s * d / g.d, 1, MAX)) / scale, (a.x + b.x) / 2, (a.y + b.y) / 2); return; }
      if (g.pinch) return;
      const dx = e.clientX - g.x, dy = e.clientY - g.y; g.moved = Math.max(g.moved, Math.hypot(dx, dy));
      if (scale > 1) { tx = g.tx + dx; ty = g.ty + dy; apply(); dlg.classList.add('panning'); }
    });
    const end = (e) => {
      if (!ptrs.has(e.pointerId)) return;
      const was = g; ptrs.delete(e.pointerId); dlg.classList.remove('panning');
      if (!was || was.pinch) { if (!ptrs.size) g = null; return; }
      g = null;
      const dx = e.clientX - was.x, dy = e.clientY - was.y;
      if (scale === 1 && many && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) { show(i + (dx < 0 ? 1 : -1)); return; }     // swipe
      if (was.moved < 8 && e.type === 'pointerup') {                                                                                     // a tap
        const now = Date.now();
        if (now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) { lastTap.t = 0; if (scale > 1) reset(); else zoomAt(DOUBLE, e.clientX, e.clientY); }
        else lastTap = { t: now, x: e.clientX, y: e.clientY };
      }
    };
    stage.addEventListener('pointerup', end); stage.addEventListener('pointercancel', end);
    window.addEventListener('resize', apply);

    const release = trackDialog(dlg);                      // the phone's Back button closes the viewer first, not the dialog under it
    dlg.addEventListener('close', () => { window.removeEventListener('resize', apply); dlg.remove(); release(); resolve(); });
    dlg.showModal();
    const x = $('.imgv-x'); if (x) x.focus();
    show(i);
  });
}
