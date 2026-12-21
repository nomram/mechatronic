// OCR for the pages of a PDF that have no text layer (scans). Build time only, Node. Needs (not in package.json, install with --no-save):
//   npm i --no-save tesseract.js @tesseract.js-data/eng @napi-rs/canvas      (+ @tesseract.js-data/swe for Swedish)
// The language data comes from the npm package on disk: nothing is downloaded while it runs.
import path from 'node:path';
import { createRequire } from 'node:module';

/** @returns {Promise<Map<number,string>>} page number -> recognised text, for the pages asked for */
export async function ocrPages(bytes, pageNumbers, { lang = 'eng', scale = 2, log = () => {} } = {}) {
  const require = createRequire(import.meta.url);
  const { createWorker } = await import('tesseract.js');
  const { createCanvas } = await import('@napi-rs/canvas');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const langPath = path.join(path.dirname(require.resolve(`@tesseract.js-data/${lang}/package.json`)), '4.0.0_best_int');   // one language per run
  const worker = await createWorker(lang, 1, { langPath, gzip: true, cacheMethod: 'none' });
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  const out = new Map(); let done = 0;
  for (const n of pageNumbers) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
    const { data } = await worker.recognize(canvas.toBuffer('image/png'));
    out.set(n, (data.text || '').replace(/[ \t]+\n/g, '\n').replace(/ {2,}/g, ' ').trim());
    page.cleanup(); done++;
    if (done % 10 === 0) log(`OCR ${done}/${pageNumbers.length}`);
  }
  await worker.terminate(); await task.destroy();
  return out;
}
