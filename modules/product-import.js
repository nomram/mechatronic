// Maps rows from a CSV (as the stock app exports it, or any similar file) onto the catalogue's columns.
// Pure: the page parses the file with PapaParse (header: true) and hands the row objects here.
//
// Columns are matched by NAME, ignoring case, spaces and punctuation ("itemname(english)" = "Item name English"), so a
// slightly different export still works. The stock app's columns:
//   Manufacturer, BTKnumber, itemnumber, itemname(english), itemname(swedish), itemnumber2, itemnumber3, Comments, Link
// The part number is `itemnumber`; when a row has none, its BTK number stands in (the stock app's own identifier).
// A row with neither is skipped (and counted) rather than guessed at. Nothing is hashed or merged by similarity: two
// rows are "the same product" only when manufacturer + part number are equal.

import { cleanText, cleanUrl } from './sanitize.js';

const norm = (h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9åäö]/g, '');

const ALIASES = {
  manufacturer: ['manufacturer', 'tillverkare', 'brand', 'märke', 'foretag', 'företag'],
  btk: ['btknumber', 'btk', 'btknr'],
  part_number: ['itemnumber', 'itemnumber1', 'partnumber', 'part', 'artikelnummer', 'artikelnr', 'artnr', 'articlenumber', 'sku'],
  name_en: ['itemnameenglish', 'nameenglish', 'nameen', 'englishname', 'description'],
  name_sv: ['itemnameswedish', 'namesvenska', 'namesv', 'namn', 'benämning', 'benamning', 'artikelnamn', 'produktnamn'],
  alt2: ['itemnumber2', 'altnumber', 'altnumber2'],
  alt3: ['itemnumber3', 'altnumber3'],
  comments: ['comments', 'comment', 'kommentar', 'kommentarer', 'notes', 'anteckning'],
  link: ['link', 'url', 'länk', 'lank'],
};

/** Which of the file's headers feeds which field. */
export function detectColumns(headers) {
  const byNorm = new Map(headers.map((h) => [norm(h), h]));
  const map = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    for (const n of names) if (byNorm.has(norm(n))) { map[field] = byNorm.get(norm(n)); break; }
  }
  return map;
}

/**
 * @param {Record<string,string>[]} rows
 * @returns {{ products: object[], skipped: number, columns: Record<string,string>, usable: boolean }}
 */
export function mapProductRows(rows) {
  const headers = rows.length ? Object.keys(rows[0]) : [];
  const col = detectColumns(headers);
  const usable = !!(col.part_number || col.btk);
  const get = (r, f) => (col[f] ? r[col[f]] : '');
  const products = []; let skipped = 0;
  for (const r of rows) {
    const part = cleanText(get(r, 'part_number'), { max: 60 }) || cleanText(get(r, 'btk'), { max: 60 });
    if (!part) { skipped++; continue; }
    const alts = [get(r, 'alt2'), get(r, 'alt3')].map((v) => cleanText(v, { max: 100 })).filter(Boolean);
    products.push({
      manufacturer: cleanText(get(r, 'manufacturer'), { max: 80 }),
      part_number: part,
      btk: cleanText(get(r, 'btk'), { max: 40 }),
      name_sv: cleanText(get(r, 'name_sv'), { max: 300 }),
      name_en: cleanText(get(r, 'name_en'), { max: 300 }),
      alt_numbers: alts.join(' ').slice(0, 300),
      comments: cleanText(get(r, 'comments'), { max: 1000 }),
      link: cleanUrl(get(r, 'link')),
    });
  }
  // the same manufacturer + part number twice in one file would update the same row twice; keep the last
  const seen = new Map();
  for (const p of products) seen.set(`${p.manufacturer}\u0000${p.part_number}`, p);
  return { products: [...seen.values()], skipped, duplicates: products.length - seen.size, columns: col, usable };
}
