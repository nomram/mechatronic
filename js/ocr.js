// Reading a PDF in the admin's browser for the manual upload: the text layer where there is one (PDF.js, the same engine as the viewer),
// and OCR (Tesseract.js, Swedish + English + German) for scanned pages. Nothing leaves the browser except the library and language files
// that Tesseract downloads once (jsDelivr and tessdata.projectnaptha.com; cached afterwards).
//
// PDF.js draws with requestAnimationFrame, which browsers PAUSE in a background tab - a long OCR job would stall the moment you switch tabs.
// While a job runs, frames are driven by a timer instead (see withTimerFrames), and the screen is kept awake where the browser allows.
import * as logger from './logger.js';

const PDFJS = new URL('../vendor/pdfjs/pdf.min.mjs', import.meta.url).href;
const WORKER = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const FONTS = new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href;
const TESSERACT = { src: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js', integrity: 'sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F' };
export const OCR_LANGS = 'swe+eng+deu';
const MAX_OCR_PIXELS = 4_200_000;                          // about 200 dpi on an A4 page: sharp enough for small print, light enough for memory

/** run `fn` with requestAnimationFrame replaced by a timer (so rendering continues in a background tab) and the screen kept awake */
export async function withTimerFrames(fn) {
  const raf = window.requestAnimationFrame; const caf = window.cancelAnimationFrame; let lock = null;
  window.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 0);
  window.cancelAnimationFrame = (id) => clearTimeout(id);
  try { if (navigator.wakeLock) lock = await navigator.wakeLock.request('screen'); } catch { /* optional */ }
  try { return await fn(); }
  finally { window.requestAnimationFrame = raf; window.cancelAnimationFrame = caf; try { if (lock) await lock.release(); } catch { /* released */ } }
}

/** @returns {Promise<{numPages:number, extractText:(onProgress?:Function)=>Promise<{page:number,text:string}[]>, renderPage:(n:number)=>Promise<HTMLCanvasElement>, destroy:()=>void}>} */
export async function openPdfForUpload(bytes) {
  const pdfjs = await import(PDFJS);
  pdfjs.GlobalWorkerOptions.workerSrc = WORKER;
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, enableXfa: false, useSystemFonts: false, standardFontDataUrl: FONTS });   // slice: PDF.js takes ownership of the buffer
  const pdf = await task.promise;
  return {
    numPages: pdf.numPages,
    async extractText(onProgress = () => {}) {
      const pages = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n); const tc = await page.getTextContent();
        let text = ''; for (const it of tc.items) { text += it.str; text += it.hasEOL ? '\n' : ' '; }
        pages.push({ page: n, text: text.replace(/[ \t]+\n/g, '\n').replace(/ {2,}/g, ' ').trim() }); page.cleanup();
        if (n % 5 === 0 || n === pdf.numPages) onProgress(n, pdf.numPages);
      }
      return pages;
    },
    async renderPage(n) {
      const page = await pdf.getPage(n); const base = page.getViewport({ scale: 1 });
      const scale = Math.min(3.2, Math.sqrt(MAX_OCR_PIXELS / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas'); canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, canvas, viewport }).promise; page.cleanup();
      return canvas;
    },
    destroy() { try { task.destroy(); } catch { /* already gone */ } },
  };
}

let tessLoading = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (tessLoading) return tessLoading;
  tessLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script'); s.src = TESSERACT.src; s.integrity = TESSERACT.integrity; s.crossOrigin = 'anonymous';
    s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('OCR-biblioteket startade inte.')));
    s.onerror = () => { tessLoading = null; reject(new Error('OCR-biblioteket kunde inte hämtas (kontrollera anslutningen).')); };
    document.head.appendChild(s);
  });
  return tessLoading;
}

/** @param {{onStatus?:(text:string, progress?:number)=>void}} o  @returns {Promise<{recognize:(canvas:HTMLCanvasElement)=>Promise<string>, terminate:()=>Promise<void>}>} */
export async function createOcr({ onStatus = () => {} } = {}) {
  const T = await loadTesseract();
  onStatus('Hämtar OCR-motorn och språkfiler (en gång)…', 0);
  const worker = await T.createWorker(OCR_LANGS.split('+'), 1, { logger: (m) => { if (m && m.status) onStatus(m.status, m.progress); }, errorHandler: (e) => logger.warn('OCR:', e && e.message) });
  return {
    async recognize(canvas) { const { data } = await worker.recognize(canvas); return String(data && data.text || ''); },
    async terminate() { try { await worker.terminate(); } catch { /* done */ } },
  };
}
