// Copies the PDF.js files the manual viewer needs from node_modules into vendor/pdfjs/ (committed, so the site serves them from its
// OWN origin - the Content-Security-Policy then needs no extra script host, and the worker can load). Run after changing the version:
//   npm install --save-dev pdfjs-dist@<version> && node scripts/vendor-pdfjs.mjs
// The LEGACY build is used on purpose: it runs on older iOS / Android WebViews. PDF.js must stay >= 4.2.67 (earlier versions have a
// code-execution flaw, CVE-2024-4367); the viewer also passes isEvalSupported:false.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'node_modules', 'pdfjs-dist');
const dst = path.join(root, 'vendor', 'pdfjs');
fs.mkdirSync(dst, { recursive: true });
const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
const files = [['legacy/build/pdf.min.mjs', 'pdf.min.mjs'], ['legacy/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'], ['web/pdf_viewer.css', 'pdf_viewer.css'], ['LICENSE', 'LICENSE']];
for (const [from, to] of files) {
  if (!fs.existsSync(path.join(src, from))) { console.error('missing in pdfjs-dist:', from); process.exit(1); }
  fs.copyFileSync(path.join(src, from), path.join(dst, to));
  console.log(`vendor/pdfjs/${to}  ${(fs.statSync(path.join(dst, to)).size / 1024).toFixed(0)} KB`);
}
// the 14 standard PDF fonts (Helvetica, Times, ...): PDFs that use them without embedding them need these files to render correctly
fs.cpSync(path.join(src, 'standard_fonts'), path.join(dst, 'standard_fonts'), { recursive: true });
console.log('vendor/pdfjs/standard_fonts/');
fs.writeFileSync(path.join(dst, 'VERSION'), `pdfjs-dist ${pkg.version} (legacy build)\n`);
console.log('PDF.js', pkg.version);
