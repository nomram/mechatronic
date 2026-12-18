// Turns a photo picked on a phone or computer into the two small JPEGs stored with a machine: a picture (longest side 1280 px)
// and a small copy (480 px). Done in the browser, so nothing large is ever sent. The photo's rotation is applied, and the
// EXIF data (including any GPS position) is dropped because the canvas only keeps the pixels.
import { fitSize, MAX_SIDE, MAX_THUMB_SIDE, MAX_PHOTO_CHARS, MAX_THUMB_CHARS } from '../modules/machine-images.js';
import { MSG_PHOTO_SIDE, MSG_THUMB_SIDE, MSG_PHOTO_CHARS, MSG_THUMB_CHARS } from '../modules/messages-view.js';

async function decode(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* an older browser: use the <img> route below */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    return img;
  } finally { URL.revokeObjectURL(url); }
}

function encode(source, max, maxChars) {
  const w = source.width || source.naturalWidth, h = source.height || source.naturalHeight;
  const { width, height } = fitSize(w, h, max);
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const g = canvas.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, width, height); g.drawImage(source, 0, 0, width, height);
  for (const q of [0.82, 0.72, 0.62, 0.5, 0.4]) {
    const out = canvas.toDataURL('image/jpeg', q);
    if (out.length <= maxChars) return out;
  }
  throw new Error('Bilden blev för stor. Prova en annan bild.');
}

/** file -> { photo, thumb } (JPEG data addresses within the database's limits). Sizes: a machine's pictures, or - for a chat message - smaller ones (they are removed after 3 months). */
export const prepareMessageImage = (file) => prepareImage(file, { photoSide: MSG_PHOTO_SIDE, thumbSide: MSG_THUMB_SIDE, photoChars: MSG_PHOTO_CHARS, thumbChars: MSG_THUMB_CHARS });
export async function prepareImage(file, { photoSide = MAX_SIDE, thumbSide = MAX_THUMB_SIDE, photoChars = MAX_PHOTO_CHARS, thumbChars = MAX_THUMB_CHARS } = {}) {
  if (!file || !/^image\//.test(file.type)) throw new Error('Välj en bildfil.');
  if (file.size > 30 * 1024 * 1024) throw new Error('Bilden är för stor (max 30 MB).');
  let source;
  try { source = await decode(file); } catch { throw new Error('Bilden kunde inte läsas. Prova en JPEG- eller PNG-bild.'); }
  const result = { photo: encode(source, photoSide, photoChars), thumb: encode(source, thumbSide, thumbChars) };
  if (source.close) source.close();
  return result;
}
