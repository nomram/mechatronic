// The manual viewer: PDF.js (vendored, same origin) reading from an encrypted-range reader (modules/manual-crypto.js).
//
// Opening is quick because PDF.js asks for byte ranges: the first request fetches a few blocks, the first page renders, and
// PDF.js then continues to fetch the rest IN ORDER in the background while you read (its "auto fetch"). Pages are drawn only when
// they scroll near the screen and released again when far away, so even a 600-page manual stays light on a phone.
//
// Hardening: PDF.js runs with isEvalSupported:false and XFA off (the settings that close the known font-eval hole), and the page's
// Content-Security-Policy has no 'unsafe-eval'. The PDF is never given a URL the browser could navigate to.

const PDFJS = new URL('../vendor/pdfjs/pdf.min.mjs', import.meta.url).href;
const WORKER = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

let cssLoaded = false;
function loadCss() {
  if (cssLoaded) return; cssLoaded = true;
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = new URL('../vendor/pdfjs/pdf_viewer.css', import.meta.url).href; document.head.appendChild(l);
}

/**
 * @param {{scroll:HTMLElement, pages:HTMLElement, reader:object, onStatus?:Function}} o
 * @returns {Promise<{numPages:number, goTo:Function, zoom:Function, fit:Function, search:Function, onPage:Function, destroy:Function, getZoom:Function}>}
 */
export async function openViewer({ scroll, pages, reader, onStatus = () => {} }) {
  loadCss();
  const pdfjs = await import(PDFJS);
  pdfjs.GlobalWorkerOptions.workerSrc = WORKER;

  // the first bytes straight away, the rest on request
  const initial = await reader.read(0, Math.min(reader.bytes, 64 * 1024));
  const transport = new pdfjs.PDFDataRangeTransport(reader.bytes, initial);
  transport.requestDataRange = (begin, end) => {
    reader.read(begin, Math.min(end, reader.bytes)).then((chunk) => transport.onDataRange(begin, chunk)).catch((e) => onStatus({ error: e }));
  };
  const task = pdfjs.getDocument({ range: transport, length: reader.bytes, disableStream: true, isEvalSupported: false, enableXfa: false, useSystemFonts: false });
  task.onProgress = (p) => onStatus({ loaded: reader.fetchedBytes, total: reader.bytes, p });
  const pdf = await task.promise;
  const N = pdf.numPages;

  // ---- layout -------------------------------------------------------------------------------------------------------------
  const first = await pdf.getPage(1);
  const base = first.getViewport({ scale: 1 });
  let zoomFactor = 1;                                    // 1 = fit width
  let alive = true;
  const els = []; const rendered = new Map(); const sizes = new Map();
  const fitScale = () => Math.max(0.2, (scroll.clientWidth - 16) / base.width);
  const cssScale = () => Math.min(5, Math.max(0.3, fitScale() * zoomFactor));
  const sizeFor = (n) => { const v = sizes.get(n) || { w: base.width, h: base.height }; const s = cssScale(); return { w: Math.floor(v.w * s), h: Math.floor(v.h * s) }; };

  pages.innerHTML = '';
  for (let n = 1; n <= N; n++) {
    const el = document.createElement('div');
    el.className = 'pdf-page'; el.dataset.n = String(n);
    el.innerHTML = '<div class="pdf-ph">Sida ' + n + '</div>';
    pages.appendChild(el); els.push(el);
  }
  const applySizes = () => els.forEach((el, i) => { const s = sizeFor(i + 1); el.style.width = s.w + 'px'; el.style.height = s.h + 'px'; });
  applySizes();

  // ---- rendering ------------------------------------------------------------------------------------------------------------
  const MAX_PIXELS = 3_000_000;                           // keep canvases phone-sized
  async function renderPage(n) {
    if (!alive || rendered.has(n)) return;
    const slot = { cancelled: false, task: null, text: null }; rendered.set(n, slot);
    try {
      const page = await pdf.getPage(n);
      if (!alive || slot.cancelled) return;
      const scale = cssScale();
      const viewport = page.getViewport({ scale });
      sizes.set(n, { w: viewport.width / scale, h: viewport.height / scale });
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
      // selectable text (for "Sök i katalogen")
      const layer = document.createElement('div'); layer.className = 'textLayer';
      layer.style.setProperty('--scale-factor', String(scale)); layer.style.setProperty('--total-scale-factor', String(scale));
      el.appendChild(layer);
      try { slot.text = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport }); await slot.text.render(); } catch { /* the page is readable without the text layer */ }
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
    const el = els[n - 1]; el.querySelectorAll('canvas').forEach((c) => { c.width = 0; c.height = 0; });   // hand the memory back (iOS is strict)
    el.innerHTML = '<div class="pdf-ph">Sida ' + n + '</div>';
  }
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const n = Number(en.target.dataset.n);
      if (en.isIntersecting) renderPage(n);
      else if (rendered.size > 8) release(n);             // keep a few around so scrolling back is instant
    }
  }, { root: scroll, rootMargin: '900px 0px' });
  els.forEach((el) => io.observe(el));

  // ---- current page ----------------------------------------------------------------------------------------------------------
  let pageCb = () => {}; let current = 1;
  const onScroll = () => {
    const top = scroll.getBoundingClientRect().top + 24; let n = current;
    for (let i = 0; i < els.length; i++) { const r = els[i].getBoundingClientRect(); if (r.bottom > top) { n = i + 1; break; } }
    if (n !== current) { current = n; pageCb(n, N); }
  };
  scroll.addEventListener('scroll', onScroll, { passive: true });

  let resizeT;
  const relayout = () => {
    const keep = current;
    for (const n of [...rendered.keys()]) release(n);
    applySizes();
    els[keep - 1] && els[keep - 1].scrollIntoView({ block: 'start' });
    els.forEach((el) => { io.unobserve(el); io.observe(el); });
  };
  const onResize = () => { clearTimeout(resizeT); resizeT = setTimeout(relayout, 250); };
  window.addEventListener('resize', onResize);

  // ---- search --------------------------------------------------------------------------------------------------------------
  const texts = new Map();
  let searchToken = 0;
  async function pageText(n) {
    if (texts.has(n)) return texts.get(n);
    const page = await pdf.getPage(n); const tc = await page.getTextContent();
    const t = tc.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ');
    texts.set(n, t); return t;
  }
  const compact = (s) => s.toLowerCase().replace(/[^a-z0-9åäö]/g, '');

  return {
    numPages: N,
    task,
    onPage(cb) { pageCb = cb; cb(current, N); },
    goTo(n) { const i = Math.min(N, Math.max(1, Math.floor(n))); els[i - 1].scrollIntoView({ block: 'start' }); current = i; pageCb(i, N); },
    getZoom: () => zoomFactor,
    zoom(f) { zoomFactor = Math.min(4, Math.max(0.5, f)); relayout(); return zoomFactor; },
    fit() { zoomFactor = 1; relayout(); return zoomFactor; },
    /** @param {(hit:{page:number, snippet:string}) => void} onHit  @param {(done:number,total:number)=>void} onProgress @returns {Promise<number>} number of hits */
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
