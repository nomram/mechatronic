// Product search that finds EXACTLY what was typed first, then things that are similar, then offers "Menade du ...?".
// Same behaviour as the database function search_products() (pg_trgm) so the local demo mode and the real backend
// agree; this module is also what the tests pin down.
//
//   const r = searchProducts(products, '714 842');
//   r.exact    - part number or name matches what was typed (ignoring case, spaces, dots, dashes)
//   r.similar  - not exact, but close (shares most letter triples)
//   r.didYouMean - a suggested corrected query when nothing exact was found, else ''

const strip = (s) => String(s ?? '').toLowerCase().normalize('NFC');
// part numbers: "714.842", "714 842" and "714-842" are the same thing
export const compact = (s) => strip(s).replace(/[^a-z0-9åäö]/g, '');
const words = (s) => strip(s).split(/[^a-z0-9åäö]+/).filter(Boolean);

export function trigrams(s) {
  const t = `  ${strip(s).replace(/[^a-z0-9åäö]+/g, ' ').trim()} `;
  const set = new Set();
  for (let i = 0; i + 3 <= t.length; i++) set.add(t.slice(i, i + 3));
  return set;
}

/** pg_trgm-style similarity, 0..1 */
export function similarity(a, b) {
  const A = trigrams(a);
  const B = trigrams(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const g of A) if (B.has(g)) shared++;
  return shared / (A.size + B.size - shared);
}

export function editDistance(a, b) {
  const m = a.length; const n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

const haystack = (p) => [p.part_number, p.name_sv, p.name_en, p.manufacturer, p.alt_numbers, p.comments].filter(Boolean).join(' ');

export function searchProducts(products, query, { limit = 50, minSimilarity = 0.25 } = {}) {
  const q = String(query ?? '').trim();
  if (!q) return { exact: [], similar: [], didYouMean: '' };
  const qc = compact(q);
  const qWords = words(q);

  const exact = [];
  const rest = [];
  for (const p of products) {
    const num = compact(`${p.part_number ?? ''}${p.alt_numbers ? ' ' + p.alt_numbers : ''}`);
    const hay = strip(haystack(p));
    const partHit = qc.length >= 3 && (compact(p.part_number) === qc || num.includes(qc));
    const wordHit = qWords.length > 0 && qWords.every((w) => hay.includes(w));
    if (partHit || wordHit) exact.push({ p, score: compact(p.part_number) === qc ? 2 : partHit ? 1.5 : 1 });
    else rest.push(p);
  }
  exact.sort((a, b) => b.score - a.score);

  const similar = rest
    .map((p) => ({ p, score: Math.max(similarity(q, p.part_number), similarity(q, p.name_sv), similarity(q, p.name_en)) }))
    .filter((x) => x.score >= minSimilarity)
    .sort((a, b) => b.score - a.score);

  let didYouMean = '';
  if (!exact.length) didYouMean = suggest(products, q);
  return { exact: exact.slice(0, limit).map((x) => x.p), similar: similar.slice(0, limit).map((x) => x.p), didYouMean };
}

/** The best corrected spelling of the query, built word by word from words that actually occur in the catalogue. */
export function suggest(products, query) {
  const vocab = new Set();
  for (const p of products) for (const w of words(haystack(p))) if (w.length >= 3) vocab.add(w);
  const qWords = words(query);
  if (!qWords.length) return '';
  let changed = false;
  const out = qWords.map((w) => {
    if (w.length < 3 || vocab.has(w)) return w;
    let best = w; let bestD = Infinity;
    for (const v of vocab) {
      if (Math.abs(v.length - w.length) > 2) continue;
      const d = editDistance(w, v);
      if (d < bestD) { bestD = d; best = v; }
    }
    const allowed = w.length <= 4 ? 1 : 2;
    if (bestD <= allowed && best !== w) { changed = true; return best; }
    return w;
  });
  return changed ? out.join(' ') : '';
}
