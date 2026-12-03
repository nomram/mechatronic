// Annotations on the manual: pen, highlighter, text notes, eraser, undo / redo. Saved only in this browser, in the signed-in person's own
// library (js/annot-store.js) - never to a server. Geometry and validation live in modules/annotations.js (tested); this file draws.
//
// Drawing goes into one SVG per rendered page. Points are kept in the page's own unrotated space, so a note stays on the same word when
// the page is zoomed or rotated. Everything is built with the DOM API from validated numbers and colours - no annotation text or
// attribute value is ever parsed as HTML.
import { TOOLS, COLORS, simplify, pathD, fromView, toView, viewSize, hit, sanitizeAnn, newId, countAnns, LIMITS } from '../modules/annotations.js';
import { openDialog, toast, confirmDialog, icon } from './ui.js';
import { html } from './util.js';

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (name, attrs = {}) => { const e = document.createElementNS(NS, name); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };

/**
 * @param {{viewer:object, library:object, model:string, sha:string, name:string}} o
 */
export async function createAnnotator({ viewer, library, model, sha, name }) {
  let doc = (await library.load(model, sha)) || { v: 1, model, sha, name, updated: 0, pages: {} };
  let tool = 'hand'; let color = COLORS[0];
  const undo = []; const redo = [];                                  // { op: 'add' | 'del', page, ann }
  const layers = new Map();                                          // page -> { el, svg, info }
  const listeners = new Set(); let saveT = null; let dirty = false; let saving = false; let failed = false;
  const emit = () => listeners.forEach((f) => { try { f(state()); } catch { /* UI only */ } });
  const list = (n) => (doc.pages[n] || (doc.pages[n] = []));
  const state = () => ({ tool, color, canUndo: undo.length > 0, canRedo: redo.length > 0, total: countAnns(doc), saving, failed, dirty, persistent: library.persistent });

  // ---- saving (debounced; flushed when leaving) -------------------------------------------------------------------------------------------
  async function flush() {
    clearTimeout(saveT); saveT = null; if (!dirty) return;
    dirty = false; saving = true; emit();
    try { doc = (await library.save(doc)) || doc; failed = false; } catch { failed = true; dirty = true; }
    saving = false; emit();
  }
  const touch = () => { dirty = true; failed = false; clearTimeout(saveT); saveT = setTimeout(flush, 700); emit(); };

  // ---- drawing a page's annotations ---------------------------------------------------------------------------------------------------------
  function paint(n) {
    const L = layers.get(n); if (!L) return;
    const { el, info } = L;
    L.svg.replaceChildren(); el.querySelectorAll('.ann-note').forEach((b) => b.remove());
    const v = viewSize(info.rot, info.W, info.H);
    L.svg.setAttribute('viewBox', `0 0 ${v.w} ${v.h}`);
    for (const a of doc.pages[n] || []) {
      if (a.type === 'stroke') {
        const p = svgEl('path', { d: pathD(a.points, info.rot, info.W, info.H), fill: 'none', stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-opacity': TOOLS[a.tool].opacity });
        L.svg.appendChild(p);
      } else if (a.type === 'note') {
        const [vx, vy] = toView(info.rot, info.W, info.H, a.x, a.y);
        const b = document.createElement('button'); b.type = 'button'; b.className = 'ann-note';
        b.style.left = `${(vx / v.w) * 100}%`; b.style.top = `${(vy / v.h) * 100}%`; b.style.background = a.color;
        b.title = a.text.slice(0, 120); b.setAttribute('aria-label', 'Anteckning: ' + a.text.slice(0, 80)); b.textContent = '✎';
        b.addEventListener('click', (e) => { e.stopPropagation(); editNote(n, a); });
        el.appendChild(b);
      }
    }
    syncMode();
  }
  function syncMode() {
    for (const L of layers.values()) {
      const drawing = tool !== 'hand';
      L.svg.style.pointerEvents = drawing ? 'auto' : 'none'; L.svg.style.touchAction = drawing ? 'none' : 'auto';
      L.svg.style.cursor = tool === 'erase' ? 'cell' : tool === 'note' ? 'copy' : drawing ? 'crosshair' : 'default';
      L.el.classList.toggle('annotating', drawing);
    }
  }

  // ---- pointer handling on a page's overlay -----------------------------------------------------------------------------------------------------
  function toBase(L, e) {
    const r = L.svg.getBoundingClientRect(); const v = viewSize(L.info.rot, L.info.W, L.info.H);
    return fromView(L.info.rot, L.info.W, L.info.H, ((e.clientX - r.left) / r.width) * v.w, ((e.clientY - r.top) / r.height) * v.h);
  }
  function add(n, ann, record = true) {
    const clean = sanitizeAnn(ann); if (!clean) return null;
    const l = list(n);
    if (l.length >= LIMITS.perPage || countAnns(doc) >= LIMITS.perDoc) { toast('Det finns för många anteckningar på sidan.', { error: true }); return null; }
    l.push(clean); if (record) { undo.push({ op: 'add', page: n, ann: clean }); redo.length = 0; }
    paint(n); touch(); return clean;
  }
  function remove(n, id, record = true) {
    const l = list(n); const i = l.findIndex((x) => x.id === id); if (i < 0) return;
    const [ann] = l.splice(i, 1); if (!l.length) delete doc.pages[n];
    if (record) { undo.push({ op: 'del', page: n, ann }); redo.length = 0; }
    paint(n); touch();
  }
  function attachPointer(L) {
    let drawing = null; let erasing = false;
    const svg = L.svg;
    svg.addEventListener('pointerdown', (e) => {
      if (tool === 'hand' || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      try { svg.setPointerCapture(e.pointerId); } catch { /* capture is a convenience: drawing still works without it */ }
      const [x, y] = toBase(L, e);
      if (tool === 'note') { newNote(L.n, x, y); return; }
      if (tool === 'erase') { erasing = true; eraseAt(L, x, y); return; }
      const spec = TOOLS[tool];
      const path = svgEl('path', { fill: 'none', stroke: color, 'stroke-width': spec.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-opacity': spec.opacity });
      svg.appendChild(path); drawing = { pts: [[x, y]], path };
      path.setAttribute('d', pathD(drawing.pts, L.info.rot, L.info.W, L.info.H));
    });
    svg.addEventListener('pointermove', (e) => {
      if (erasing) { const [x, y] = toBase(L, e); eraseAt(L, x, y); return; }
      if (!drawing) return;
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of events.length ? events : [e]) { const p = toBase(L, ev); const last = drawing.pts[drawing.pts.length - 1]; if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.4 && drawing.pts.length < LIMITS.points) drawing.pts.push(p); }
      drawing.path.setAttribute('d', pathD(drawing.pts, L.info.rot, L.info.W, L.info.H));
    });
    const end = () => {
      erasing = false; if (!drawing) return;
      const d = drawing; drawing = null; d.path.remove();
      const pts = simplify(d.pts, 0.5);
      add(L.n, { id: newId(), type: 'stroke', tool, color, width: TOOLS[tool].width, points: pts, at: Date.now() });
    };
    svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', () => { erasing = false; if (drawing) { drawing.path.remove(); drawing = null; } });
  }
  function eraseAt(L, x, y) {
    const scale = Math.max(0.3, viewer.scale());
    const tol = 9 / scale;                                           // about 9 screen pixels, whatever the zoom
    const found = (doc.pages[L.n] || []).slice().reverse().find((a) => hit(a, x, y, tol));
    if (found) remove(L.n, found.id);
  }

  // ---- notes ------------------------------------------------------------------------------------------------------------------------------------------
  async function noteDialog(initial) {
    let result = null;
    await openDialog({
      body: html`<h2>${initial ? 'Ändra anteckning' : 'Ny anteckning'}</h2>
        <form id="nf" class="stack" style="gap:12px"><label class="field"><span>Text</span><textarea name="t" maxlength="${LIMITS.noteChars}" rows="5" autofocus>${initial ? initial.text : ''}</textarea></label>
          <div class="row">${COLORS.map((c) => html`<label class="check"><input type="radio" name="c" value="${c}" ${c === (initial ? initial.color : color) ? 'checked' : ''}><span style="display:inline-block;width:22px;height:22px;border-radius:50%;background:${c}"></span></label>`)}</div>
          <p class="muted" style="margin:0">Sparas bara i den här webbläsaren, i ditt eget bibliotek.</p>
          <div class="actions">${initial ? html`<button type="button" class="btn danger" data-act="del" style="margin-right:auto">Ta bort</button>` : ''}<button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Spara</button></div></form>`,
      on: { del: (el, e, c) => { result = { del: true }; c.close(); } },
      onSubmit: async (form, c) => { result = { text: form.elements.t.value, color: form.elements.c.value }; c.close(); },
    });
    return result;
  }
  async function newNote(n, x, y) {
    const r = await noteDialog(null); if (!r || r.del || !r.text.trim()) return;
    add(n, { id: newId(), type: 'note', x, y, text: r.text, color: r.color, at: Date.now() });
  }
  async function editNote(n, a) {
    const r = await noteDialog(a); if (!r) return;
    if (r.del) return remove(n, a.id);
    const clean = sanitizeAnn({ ...a, text: r.text, color: r.color }); if (!clean || !clean.text.trim()) return;
    const l = list(n); const i = l.findIndex((x) => x.id === a.id); if (i < 0) return;
    undo.push({ op: 'del', page: n, ann: a }); undo.push({ op: 'add', page: n, ann: clean }); redo.length = 0;     // undo restores the old text
    l[i] = clean; paint(n); touch();
  }

  // ---- hooks into the viewer -----------------------------------------------------------------------------------------------------------------------
  viewer.onPageReady((n, el, info) => {
    el.querySelectorAll('.ann-layer').forEach((x) => x.remove());
    const svg = svgEl('svg', { class: 'ann-layer', preserveAspectRatio: 'none' });
    el.appendChild(svg);
    const L = { n, el, svg, info }; layers.set(n, L); attachPointer(L); paint(n);
  });
  viewer.onPageRelease((n) => { layers.delete(n); });

  return {
    state, onState(f) { listeners.add(f); f(state()); return () => listeners.delete(f); },
    setTool(t) { tool = ['hand', 'pen', 'highlight', 'note', 'erase'].includes(t) ? t : 'hand'; syncMode(); emit(); },
    setColor(c) { if (COLORS.includes(c)) { color = c; emit(); } },
    COLORS,
    undo() {
      const a = undo.pop(); if (!a) return; redo.push(a);
      if (a.op === 'add') remove(a.page, a.ann.id, false); else add(a.page, a.ann, false);
      if (a.page !== viewer.current) viewer.goTo(a.page);
      emit();
    },
    redo() {
      const a = redo.pop(); if (!a) return; undo.push(a);
      if (a.op === 'add') add(a.page, a.ann, false); else remove(a.page, a.ann.id, false);
      if (a.page !== viewer.current) viewer.goTo(a.page);
      emit();
    },
    async clearPage(n) {
      const l = doc.pages[n]; if (!l || !l.length) return toast('Inga anteckningar på den här sidan.');
      if (!(await confirmDialog({ title: `Ta bort alla anteckningar på sidan ${n}?`, text: 'Det går att ångra direkt med Ångra.', ok: 'Ta bort', danger: true }))) return;
      for (const a of l.slice()) remove(n, a.id);
    },
    pageCount: (n) => (doc.pages[n] || []).length,
    flush,
    destroy() { flush(); layers.clear(); listeners.clear(); },
  };
}
