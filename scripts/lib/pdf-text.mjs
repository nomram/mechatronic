// Extracts the text of every page of a PDF (build time, Node) with PDF.js - the same engine the viewer uses.
// A page with almost no text is probably a scanned image: it cannot be searched or quoted until it is run through OCR, so those
// pages are reported (the assistant will simply not find them, rather than guess).
import { chunkPages } from '../../modules/rag.js';

export async function extractPages(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const tc = await page.getTextContent();
    let text = '';
    for (const it of tc.items) { text += it.str; text += it.hasEOL ? '\n' : ' '; }
    pages.push({ page: n, text: text.replace(/[ \t]+\n/g, '\n').replace(/ {2,}/g, ' ').trim() });
    page.cleanup();
  }
  await task.destroy();
  return pages;
}

/** @returns {{ json: object, emptyPages: number[], chars: number }} the searchable text of a manual, ready to encrypt */
export async function buildTextIndex(bytes, { model, name }) {
  const pages = await extractPages(bytes);
  const emptyPages = pages.filter((p) => p.text.replace(/\s/g, '').length < 20).map((p) => p.page);
  const chunks = chunkPages(pages);
  return { json: { v: 1, model, name, pages: pages.length, chunks }, emptyPages, chars: pages.reduce((n, p) => n + p.text.length, 0) };
}
