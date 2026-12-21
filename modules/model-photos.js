// Extra product pictures per model, shown as a strip one can scroll sideways on a machine's page (the first is the model's main picture
// where it has one in img/models/<CODE>.webp). Files live in img/models/. A model without an entry here shows only its main picture.
export const MODEL_PHOTOS = {
  MR6PN: [
    { file: 'MR6PN.webp', alt: 'MR-6 PN, ritning i 3D' },
    { file: 'MR6PN-2.webp', alt: 'MR-6 PN, från andra sidan' },
    { file: 'MR6PN-3.webp', alt: 'MR-6 PN utomhus' },
    { file: 'MR6PN-4.webp', alt: 'MR-6 PN på arbetsplats inomhus' },
  ],
  'FM-H': [
    { file: 'FM-H-2.webp', alt: 'Häny flödesmätare, foto' },
  ],
};
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const INDEX = new Map(Object.keys(MODEL_PHOTOS).map((k) => [norm(k), k]));
/** @returns {{ src: string, alt: string }[]} the extra pictures of a model (by code or name, ignoring case and dashes), [] when none */
export const modelPhotos = (code) => { const k = INDEX.get(norm(code)); return k ? MODEL_PHOTOS[k].map((p) => ({ src: 'img/models/' + p.file, alt: p.alt })) : []; };
