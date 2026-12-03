// Turns a PDF into everything the site needs to serve it as an encrypted, searchable manual - in the ADMIN'S BROWSER, so no server ever sees the
// plain manual. Pure orchestration: text extraction and OCR are passed in (js/ocr.js supplies the real ones, the tests supply fakes).
//
//   1. pages with a text layer keep their text; pages without one ("scanned") are read by OCR,
//   2. the text becomes passages (modules/rag.js) = the searchable index the assistant uses,
//   3. the PDF and the index are each encrypted with the same fresh key (modules/manual-crypto.js),
//   4. the result is a list of files for manuals/<MODEL>/ - ready to commit to GitHub (js/github-publish.js) or to download as a ZIP.
import { chunkPages } from './rag.js';
import { encryptManual, importKey, newKey, BLOCKS_PER_VOLUME } from './manual-crypto.js';

export const MIN_TEXT_CHARS = 20;                      // a page with fewer letters than this is treated as a scan
export const MODEL_RE = /^[A-Z0-9][A-Z0-9._-]{0,29}$/;
const enc = new TextEncoder();

export class BuildCancelled extends Error { constructor() { super('Avbrutet'); this.name = 'BuildCancelled'; } }

/**
 * @param {{
 *   pdf: Uint8Array, model: string, name?: string, pages: {page:number,text:string}[],
 *   ocr?: (page:number) => Promise<string>, key?: string, blocksPerVolume?: number, blockSize?: number,
 *   onProgress?: (p:{phase:'ocr'|'index'|'encrypt'|'done', done:number, total:number}) => void, signal?: AbortSignal
 * }} o
 */
export async function buildManualPackage({ pdf, model, name = '', pages, ocr = null, key = '', blocksPerVolume = BLOCKS_PER_VOLUME, blockSize, onProgress = () => {}, signal }) {
  model = String(model || '').toUpperCase();
  if (!MODEL_RE.test(model)) throw new Error('Ogiltig modellkod.');
  if (!(pdf instanceof Uint8Array) || pdf.length < 100 || new TextDecoder('latin1').decode(pdf.subarray(0, 8)).indexOf('%PDF-') !== 0) throw new Error('Filen är inte en PDF.');
  if (!Array.isArray(pages) || !pages.length) throw new Error('PDF-filen har inga sidor.');
  const cancelled = () => { if (signal && signal.aborted) throw new BuildCancelled(); };

  // ---- 1. OCR only where there is no text -------------------------------------------------------------------------------------------------------
  const texts = pages.map((p) => ({ page: p.page, text: String(p.text || '') }));
  const scanned = texts.filter((p) => p.text.replace(/\s/g, '').length < MIN_TEXT_CHARS).map((p) => p.page);
  const ocrDone = []; const ocrFailed = [];
  if (ocr && scanned.length) {
    for (let i = 0; i < scanned.length; i++) {
      cancelled(); onProgress({ phase: 'ocr', done: i, total: scanned.length });
      const n = scanned[i];
      try { const t = String(await ocr(n) || '').replace(/[ \t]+/g, ' ').trim(); if (t.replace(/\s/g, '').length >= 3) { texts.find((p) => p.page === n).text = t; ocrDone.push(n); } else ocrFailed.push(n); }
      catch (e) { if (e instanceof BuildCancelled) throw e; ocrFailed.push(n); }
    }
    onProgress({ phase: 'ocr', done: scanned.length, total: scanned.length });
  }
  const empty = texts.filter((p) => p.text.replace(/\s/g, '').length < 3).map((p) => p.page);          // blank pages and pages OCR could not read

  // ---- 2. the searchable index ---------------------------------------------------------------------------------------------------------------------
  cancelled(); onProgress({ phase: 'index', done: 0, total: 1 });
  const chunks = chunkPages(texts);
  const indexJson = { v: 1, model, name: name || model, pages: texts.length, chunks, ocr: ocrDone };
  const indexBytes = enc.encode(JSON.stringify(indexJson));
  onProgress({ phase: 'index', done: 1, total: 1 });

  // ---- 3. encrypt both with one fresh key -------------------------------------------------------------------------------------------------------
  cancelled(); onProgress({ phase: 'encrypt', done: 0, total: 2 });
  const keyB64 = key || newKey();
  const cryptoKey = await importKey(keyB64);
  const opts = { blocksPerVolume, ...(blockSize ? { blockSize } : {}) };
  const main = await encryptManual(pdf, cryptoKey, { name: name || model, ...opts });
  cancelled(); onProgress({ phase: 'encrypt', done: 1, total: 2 });
  const text = await encryptManual(indexBytes, cryptoKey, { name: 'text', prefix: 'txt', ...opts });
  onProgress({ phase: 'encrypt', done: 2, total: 2 });

  // ---- 4. the files ------------------------------------------------------------------------------------------------------------------------------------
  const dir = `manuals/${model}`;
  const files = [
    { path: `${dir}/manifest.json`, data: enc.encode(JSON.stringify(main.manifest, null, 1) + '\n') },
    ...main.volumes.map((v) => ({ path: `${dir}/${v.file}`, data: v.data })),
    { path: `${dir}/text.manifest.json`, data: enc.encode(JSON.stringify(text.manifest, null, 1) + '\n') },
    ...text.volumes.map((v) => ({ path: `${dir}/${v.file}`, data: v.data })),
  ];
  const totalBytes = files.reduce((n, f) => n + f.data.length, 0);
  onProgress({ phase: 'done', done: 1, total: 1 });
  return {
    key: keyB64, model, dir, files, manifest: main.manifest,
    stats: { pages: texts.length, scanned: scanned.length, ocrRead: ocrDone.length, ocrFailed, empty, passages: chunks.length, chars: texts.reduce((n, p) => n + p.text.length, 0), pdfBytes: pdf.length, totalBytes, files: files.length },
  };
}
