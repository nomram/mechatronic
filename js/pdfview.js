// The manual viewer: PDF.js (vendored, same origin) reading from an encrypted-range reader (modules/manual-crypto.js).
//
// Opening is quick because PDF.js asks for byte ranges: the first request fetches a few blocks, the first page renders, and PDF.js then
// continues to fetch the rest IN ORDER in the background while you read. Pages are drawn only when they scroll near the screen and
// released again when far away, so even a 600-page manual stays light on a phone.
//
// Reading controls: previous / next / first / last page, a jump history (Back and Forward return to where a search, a citation or the
// outline sent you from), rotate one page or all, fit width / fit page / zoom, night mode, the manual's own table of contents, search.
// For the annotation layer it announces every page that has just been drawn (onPageReady) or released (onPageRelease).
//
// Hardening: PDF.js runs with isEvalSupported:false and XFA off (the settings that close the known font-eval hole), and the page's
// Content-Security-Policy has no 'unsafe-eval'. The PDF is never given a URL the browser could navigate to.

const PDFJS = new URL('../vendor/pdfjs/pdf.min.mjs', import.meta.url).href;
const WORKER = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const FONTS = new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href;     // the 14 standard PDF fonts, for PDFs that do not embed them

let cssLoaded = false;
function loadCss() {
  if (cssLoaded) return; cssLoaded = true;
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = new URL('../vendor/pdfjs/pdf_viewer.css', import.meta.url).href; document.head.appendChild(l);
}
const safeJson = (s, d) => { try { return JSON.parse(s) || d; } catch { return d; } };

/**
 * @param {{scroll:HTMLElement, pages:HTMLElement, reader:object, onStatus?:Function, rotationKey?:string}} o
 */
export async function openViewer({ scroll, pages, reader, onStatus = () => {}, rotationKey = '' }) {
  loadCss();
  const pdfjs = await import(PDFJS);
  pdfjs.GlobalWorkerOptions.workerSrc = WORKER;

  // the first bytes straight away, the rest on request
  const initial = await reader.read(0, Math.min(reader.bytes, 64 * 1024));
  const transport = new pdfjs.PDFDataRangeTransport(reader.bytes, initial);
  transport.requestDataRange = (begin, end) => {
    reader.read(begin, Math.min(end, reader.bytes)).then((chunk) => transport.onDataRange(begin, chunk)).catch((e) => onStatus({ error: e }));
  };
  const task = pdfjs.getDocument({ range: transport, length: reader.bytes, disableStream: true, isEvalSupported: false, enableXfa: false, useSystemFonts: false, standardFontDataUrl: FONTS });
  task.onProgress = (p) => onStatus({ loaded: reader.fetchedBytes, total: reader.bytes, p });
  const pdf = await task.promise;
  const N = pdf.numPages;

  // ---- state -------------------------------------------------------------------------------------------------------------------
  const first = await pdf.getPage(1);
  const natural = first.getViewport({ scale: 1 });                         // page 1 in its own orientation: the size guess for every placeholder
  let zoomFactor = 1;                                                      // 1 = fit width
  let alive = true; let night = false;
  const els = []; const rendered = new Map(); const sizes = new Map();    // sizes: n -> { w, h, base } natural size and the page's own rotation
  const userRot = new Map(Object.entries(rotationKey ? safeJson(localStorage.getItem(rotationKey), {}) : {}).map(([k, v]) => [Number(k), ((Number(v) % 360) + 360) % 360]));
  const cb = { page: () => {}, ready: [], release: [], zoom: () => {} };
  const saveRot = () => { if (!rotationKey) return; try { localStorage.setItem(rotationKey, JSON.stringify(Object.fromEntries([...userRot].filter(([, v]) => v)))); } catch { /* not remembered */ } };

  const sizeOf = (n) => sizes.get(n) || { w: natural.width, h: natural.height, base: first.rotate || 0 };
  const rotOf = (n) => userRot.get(n) || 0;
  const viewOf = (n, scale) => { const s = sizeOf(n); const r = (s.base + rotOf(n)) % 360; const swap = r % 180 !== 0; return { w: (swap ? s.h : s.w) * scale, h: (swap ? s.w : s.h) * scale, rot: r }; };
  const pageW = () => Math.max(1, scroll.clientWidth - 16);
  const fitScale = () => Math.max(0.2, pageW() / (viewOf(1, 1).w || natural.width));
  const cssScale = () => Math.min(6, Math.max(0.25, fitScale() * zoomFactor));

  pages.innerHTML = '';
  for (let n = 1; n <= N; n++) {
    const el = document.createElement('div');
    el.className = 'pdf-page'; el.dataset.n = String(n);
    el.innerHTML = `<div class="pdf-ph">Sida ${n}</div>`;
    pages.appendChild(el); els.push(el);
  }
  const applySizes = () => els.forEach((el, i) => { const v = viewOf(i + 1, cssScale()); el.style.width = Math.floor(v.w) + 'px'; el.style.height = Math.floor(v.h) + 'px'; });
  applySizes();

  // ---- rendering ------------------------------------------------------------------------------------------------------------------
  const MAX_PIXELS = 3_000_000;                           // keep canvases phone-sized
  async function renderPage(n) {
    if (!alive || rendered.has(n)) return;
    const slot = { cancelled: false, task: null, text: null }; rendered.set(n, slot);
    try {
      const page = await pdf.getPage(n);
      if (!alive || slot.cancelled) return;
      const nat = page.getViewport({ scale: 1, rotation: page.rotate });
      sizes.set(n, { w: nat.width, h: nat.height, base: page.rotate });
      const scale = cssScale();
      const viewport = page.getViewport({ scale, rotation: (page.rotate + rotOf(n)) % 360 });
      let ratio = Math.min(window.devicePixelRatio || 1, 2);
      if (viewport.width * viewport.height * ratio * ratio > MAX_PIXELS) ratio = Math.sqrt(MAX_PIXELS / (viewport.width * viewport.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width * ratio); canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = Math.floor(viewport.width) + 'px'; canvas.style.height = Math.floor(viewport.height) + 'px';
      const ctx = canvas.getContext('2d', { alpha: false });
      const el = els[n - 1];
      el.style.width = canvas.style.width; el.style.height = canvas.style.height;
      slot.task = page.render({ canvasContext: ctx, canvas, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null });
      await slot.task.promise;
      if (!alive || slot.cancelled) return;
      el.innerHTML = ''; el.appendChild(canvas);
      const layer = document.createElement('div'); layer.className = 'textLayer';            // selectable text (for "Sök i katalogen")
      layer.style.setProperty('--scale-factor', String(scale)); layer.style.setProperty('--total-scale-factor', String(scale));
      el.appendChild(layer);
      try { slot.text = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport }); await slot.text.render(); } catch { /* the page is readable without the text layer */ }
      if (alive && !slot.cancelled) cb.ready.forEach((f) => { try { f(n, el, { W: nat.width, H: nat.height, rot: rotOf(n), baseRot: page.rotate, view: { w: viewport.width, h: viewport.height } }); } catch { /* an annotation problem must not break reading */ } });
    } catch (e) {
      rendered.delete(n);
      if (e && e.name === 'RenderingCancelledException') return;
      if (alive) els[n - 1].innerHTML = '<div class="pdf-ph">Sidan kunde inte visas</div>';
      onStatus({ error: e, page: n });
    }
  }
  function release(n) {
    const slot = rendered.get(n); if (!slot) return;
    slot.cancelled = true; try { slot.task && slot.task.cancel(); } catch { /* already done */ }
    try { slot.text && slot.text.cancel(); } catch { /* already done */ }
    rendered.delete(n);
    cb.release.forEach((f) => { try { f(n); } catch { /* ignore */ } });
    const el = els[n - 1]; el.querySelectorAll('canvas').forEach((c) => { c.width = 0; c.height = 0; });   // hand the memory back (iOS is strict)
    el.innerHTML = `<div class="pdf-ph">Sida ${n}</div>`;
  }
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const n = Number(en.target.dataset.n);
      if (en.isIntersecting) renderPage(n);
      else if (rendered.size > 8) release(n);             // keep a few around so scrolling back is instant
    }
  }, { root: scroll, rootMargin: '900px 0px' });
  els.forEach((el) => io.observe(el));

  // ---- position and jump history -----------------------------------------------------------------------------------------------------
  let current = 1; let trail = [1]; let ti = 0;
  const onScroll = () => {
    const top = scroll.getBoundingClientRect().top + 24; let n = current;
    for (let i = 0; i < els.length; i++) { const r = els[i].getBoundingClientRect(); if (r.bottom > top) { n = i + 1; break; } }
    if (n !== current) { current = n; cb.page(n, N); }
  };
  scroll.addEventListener('scroll', onScroll, { passive: true });
  const clampPage = (n) => Math.min(N, Math.max(1, Math.floor(Number(n)) || 1));
  const scrollTo = (n) => { els[n - 1].scrollIntoView({ block: 'start' }); current = n; cb.page(n, N); };

  const relayout = (keep = current) => {
    for (const n of [...rendered.keys()]) release(n);
    applySizes(); cb.zoom(zoomFactor, cssScale());
    els[keep - 1] && els[keep - 1].scrollIntoView({ block: 'start' });
    els.forEach((el) => { io.unobserve(el); io.observe(el); });
  };
  let resizeT;
  const onResize = () => { clearTimeout(resizeT); resizeT = setTimeout(() => relayout(), 250); };
  window.addEventListener('resize', onResize);

  // ---- search ------------------------------------------------------------------------------------------------------------------------------
  const texts = new Map(); let searchToken = 0;
  async function pageText(n) {
    if (texts.has(n)) return texts.get(n);
    const page = await pdf.getPage(n); const tc = await page.getTextContent();
    const t = tc.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ');
    texts.set(n, t); return t;
  }
  const compact = (s) => s.toLowerCase().replace(/[^a-z0-9åäö]/g, '');

  // ---- the manual's own table of contents -------------------------------------------------------------------------------------------------
  async function outline() {
    let raw = null; try { raw = await pdf.getOutline(); } catch { raw = null; }
    const resolve = async (dest) => {
      try { const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest; if (!Array.isArray(d)) return null; const r = d[0]; return Number.isInteger(r) ? r + 1 : (await pdf.getPageIndex(r)) + 1; } catch { return null; }
    };
    const walk = (items, depth) => (items || []).slice(0, 400).map((it) => ({ title: String(it.title || '').slice(0, 160), depth, go: () => resolve(it.dest), items: depth < 4 ? walk(it.items, depth + 1) : [] }));
    return raw ? walk(raw, 0) : [];
  }

  return {
    numPages: N,
    task,
    // -- events
    onPage(f) { cb.page = f; f(current, N); },
    onPageReady(f) { cb.ready.push(f); for (const n of rendered.keys()) { const el = els[n - 1]; if (el.querySelector('canvas')) { const s = sizeOf(n); f(n, el, { W: s.w, H: s.h, rot: rotOf(n), baseRot: s.base, view: viewOf(n, cssScale()) }); } } },
    onPageRelease(f) { cb.release.push(f); },
    onZoom(f) { cb.zoom = f; f(zoomFactor, cssScale()); },
    // -- moving around
    get current() { return current; },
    goTo(n, { record = true } = {}) {
      n = clampPage(n); if (n === current) return;
      if (record) { trail = trail.slice(0, ti + 1); trail[ti] = current; trail.push(n); ti++; }
      scrollTo(n);
    },
    next() { this.goTo(current + 1, { record: false }); }, prev() { this.goTo(current - 1, { record: false }); },
    first() { this.goTo(1); }, last() { this.goTo(N); },
    canBack: () => ti > 0, canForward: () => ti < trail.length - 1,
    back() { if (ti > 0) { trail[ti] = current; ti--; scrollTo(trail[ti]); } },
    forward() { if (ti < trail.length - 1) { trail[ti] = current; ti++; scrollTo(trail[ti]); } },
    // -- zoom
    getZoom: () => zoomFactor, scale: () => cssScale(),
    zoom(f) { zoomFactor = Math.min(4, Math.max(0.5, f)); relayout(); return zoomFactor; },
    fitWidth() { zoomFactor = 1; relayout(); return zoomFactor; },
    fitPage() { const v = viewOf(current, 1); zoomFactor = Math.min(4, Math.max(0.5, ((scroll.clientHeight - 20) / v.h) / fitScale())); relayout(); return zoomFactor; },
    // -- rotation (remembered per manual)
    rotate(n, delta = 90) { n = clampPage(n); userRot.set(n, (((rotOf(n) + delta) % 360) + 360) % 360); saveRot(); relayout(n); return rotOf(n); },
    rotateAll(delta = 90) { for (let n = 1; n <= N; n++) userRot.set(n, (((rotOf(n) + delta) % 360) + 360) % 360); saveRot(); relayout(current); },
    getRotation: rotOf,
    // -- look
    setNight(on) { night = !!on; scroll.classList.toggle('night', night); return night; }, isNight: () => night,
    outline,
    // -- search
    /** @param {(hit:{page:number, snippet:string}) => void} onHit  @param {(done:number,total:number)=>void} onProgress @returns {Promise<number>} */
    async search(query, onHit, onProgress = () => {}) {
      const token = ++searchToken; const q = String(query).trim().toLowerCase(); if (q.length < 2) return 0;
      const cq = compact(q); let hits = 0;
      for (let n = 1; n <= N; n++) {
        if (token !== searchToken || !alive) return hits;
        let t; try { t = await pageText(n); } catch { continue; }
        const low = t.toLowerCase(); let idx = low.indexOf(q); let per = 0;
        while (idx >= 0 && per < 3) { onHit({ page: n, snippet: (idx > 30 ? '…' : '') + t.slice(Math.max(0, idx - 30), idx + q.length + 40) + '…' }); hits++; per++; idx = low.indexOf(q, idx + q.length); }
        if (!per && cq.length >= 4 && compact(t).includes(cq)) { onHit({ page: n, snippet: t.slice(0, 80) + '…' }); hits++; }   // "714842" finds "714.842"
        if (n % 5 === 0 || n === N) onProgress(n, N);
      }
      return hits;
    },
    cancelSearch() { searchToken++; },
    destroy() {
      alive = false; io.disconnect(); clearTimeout(resizeT);
      scroll.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onResize);
      for (const n of [...rendered.keys()]) release(n);
      try { task.destroy(); } catch { /* already gone */ }
      try { pdf.destroy(); } catch { /* already gone */ }
    },
  };
}
