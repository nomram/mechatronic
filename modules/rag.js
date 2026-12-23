// Retrieval over the manuals - the "knowledge" half of the assistant, with no server, no embeddings model and no cost.
//
// WHY NOT VECTOR SEARCH: a good multilingual embedding model is 100+ MB - too heavy for a phone, and it would have to run for every
// question. The manuals are at most a few thousand pages, so classic keyword ranking (BM25) is fast, tiny and very good at what
// mechanics ask for: part numbers, component names, error codes, intervals. Its weak spot is language (a Swedish question about
// "kolvtätning" against an English manual that says "piston seal"), which is covered by a built-in sv / en / de GLOSSARY of the
// vocabulary of this trade, and by an optional query rewrite by the language model.
//
// Pure: chunk pages -> build an index -> search. Everything is deterministic and unit-tested.

const FOLD = { å: 'a', ä: 'a', ö: 'o', é: 'e', è: 'e', ü: 'u', ß: 'ss', æ: 'a', ø: 'o' };
export const fold = (s) => String(s ?? '').toLowerCase().normalize('NFC').replace(/[åäöéèüßæø]/g, (c) => FOLD[c]);

const STOP = new Set(('och att det som en ett är på av för med till den de inte om har har kan ska vid från eller men var hur vad vilken vilka när där här sig ut upp ' +
  'the a an and or of to in on for with is are be by at as it this that from not can will if how what which when where ' +
  'der die das und oder von zu mit ist sind für auf bei als nicht den dem des').split(/\s+/).map(fold));

// very light suffix stripping, applied to documents AND queries (so it only has to be consistent, not linguistically perfect)
const SUFFIXES = ['arnas', 'ornas', 'ernas', 'ations', 'ation', 'ningar', 'ningen', 'arna', 'orna', 'erna', 'ning', 'heten', 'ings', 'ing', 'ande', 'ades', 'edly', 'het', 'ies', 'ed', 'es', 'ar', 'er', 'or', 'en', 'et', 'na', 'ad', 'at', 'as', 'ly', 's', 'a', 'e'];
const stemCache = new Map();
function stemOnce(w) {
  if (w.length < 5) return w;
  for (const suf of SUFFIXES) if (w.endsWith(suf) && w.length - suf.length >= 4) return w.slice(0, -suf.length);
  return w;
}
export function stem(w) {
  if (/\d/.test(w)) return w;
  let r = stemCache.get(w);
  if (r === undefined) {
    r = stemOnce(w);
    // a second pass trims a leftover vowel ("ventilsätena" -> "ventilsäte" -> "ventilsät", like "ventilsäten")
    if (r !== w && r.length > 4 && (r.endsWith('a') || r.endsWith('e'))) r = r.slice(0, -1);
    else if (r === w && w.length > 5 && w.endsWith('e')) r = w.slice(0, -1);       // "valve" and "valves" meet at "valv"
    if (stemCache.size < 200000) stemCache.set(w, r);
  }
  return r;
}

/** words -> stems. Part numbers are kept whole AND in pieces: "714.842", "714-842" and "714842" all produce 714842. */
export function tokens(text, { keepStop = false } = {}) {
  let s = fold(text);
  s = s.replace(/(\d{2,})[.\-/ ](\d{2,})/g, (m, a, b) => ` ${a}${b} ${a} ${b} `);               // 714.842 -> 714842 714 842
  s = s.replace(/\b([a-z]{1,4})[-. ]?(\d{3,})\b/g, (m, a, b) => ` ${a}${b} ${m} `);              // HB-12345 -> hb12345
  const out = [];
  for (const w of s.split(/[^a-z0-9]+/)) { if (!w) continue; if (!keepStop && STOP.has(w)) continue; if (w.length < 2 && !/\d/.test(w)) continue; out.push(stem(w)); }
  return out;
}

// ---- glossary: equivalent terms across Swedish, English and German (all folded + stemmed when loaded) -------------------------------
export const GLOSSARY = [
  ['packning tatning tatningar', 'seal seals packing gasket', 'dichtung manschette'],
  ['kolv kolvtatning', 'piston', 'kolben'],
  ['ventil', 'valve', 'ventil'],
  ['kula ventilkula', 'ball valve-ball', 'kugel'],
  ['sate ventilsate', 'seat valve-seat', 'sitz ventilsitz'],
  ['hydraulolja hydrauloljan', 'hydraulic oil', 'hydraulikol'],
  ['olja', 'oil', 'ol'],
  ['oljefilter', 'oil filter', 'olfilter'],
  ['luftfilter', 'air filter', 'luftfilter'],
  ['filter filterpatron', 'filter cartridge', 'filter filterpatrone'],
  ['fett smorj smorjning fettpatron', 'grease lubricate lubrication grease-cartridge', 'fett schmieren schmierung fettpatrone'],
  ['tryck', 'pressure', 'druck'],
  ['tryckprov tryckprovning', 'pressure-test', 'druckprufung'],
  ['flode', 'flow', 'durchfluss'],
  ['kontrollera kontroll', 'check inspect inspection', 'prufen kontrolle'],
  ['byt byte', 'replace replacement change exchange', 'wechseln austausch wechsel'],
  ['lackage', 'leak leakage', 'leck undicht'],
  ['slitage', 'wear', 'verschleiss'],
  ['sprick', 'crack', 'riss'],
  ['rengor rengoring', 'clean cleaning', 'reinigen reinigung'],
  ['omrorare omroraraxel propeller', 'agitator stirrer mixer shaft', 'ruhrwerk ruhrwelle'],
  ['blandningspump', 'mixing-pump mixer-pump', 'mischpumpe'],
  ['injektionspump', 'injection-pump', 'injektionspumpe'],
  ['hydraulaggregat', 'hydraulic-unit power-pack', 'hydraulikaggregat'],
  ['vattenbad', 'water-bath water-box', 'wasserbad'],
  ['slang slangar', 'hose hoses', 'schlauch schlauche'],
  ['kabel kablage', 'cable wiring', 'kabel verdrahtung'],
  ['avstang stang-av', 'shut-off switch-off', 'ausschalten'],
  ['varning obs', 'warning caution', 'warnung achtung'],
  ['sakerhet', 'safety', 'sicherheit'],
  ['felkod fel larm', 'error fault alarm', 'fehler storung'],
  ['underhall service skotsel', 'maintenance servicing', 'wartung'],
  ['montering installation', 'assembly installation mounting', 'montage'],
  ['driftstimmar timmar', 'operating-hours hours', 'betriebsstunden'],
  ['axeltatning', 'shaft-seal', 'wellendichtung'],
  ['styrring styrningsband', 'guide-ring guide-band', 'fuhrungsring'],
  ['o-ring oring', 'o-ring', 'o-ring'],
  ['flodesmatare', 'flow-meter flowmeter', 'durchflussmesser'],
  ['motor', 'motor', 'motor'],
];
const GLOSS_MAP = (() => {
  const groups = GLOSSARY.map((g) => g.flatMap((line) => line.split(/\s+/)).map((entry) => tokens(entry.replace(/-/g, ' '), { keepStop: true })));
  const map = new Map();
  groups.forEach((entries, gi) => { for (const toks of entries) for (const t of toks) { if (!map.has(t)) map.set(t, new Set()); map.get(t).add(gi); } });
  return { groups, map };
})();

/** query tokens -> extra terms from the glossary (other languages / related words), with a lower weight */
export function expandTerms(queryTokens) {
  const extra = new Set(); const have = new Set(queryTokens);
  for (const t of queryTokens) {
    for (const gi of GLOSS_MAP.map.get(t) || []) for (const toks of GLOSS_MAP.groups[gi]) for (const x of toks) if (!have.has(x)) extra.add(x);
  }
  return [...extra];
}

// ---- chunking -----------------------------------------------------------------------------------------------------------------------
/** pages -> chunks of at most ~max characters; each keeps its page number (so every answer can cite a page) */
export function chunkPages(pages, { max = 1400, overlap = 160 } = {}) {
  const out = [];
  for (const { page, text } of pages) {
    const t = String(text || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    if (t.length < 3) continue;
    if (t.length <= max) { out.push({ p: page, t }); continue; }
    let i = 0;
    while (i < t.length) {
      let end = Math.min(t.length, i + max);
      if (end < t.length) { const cut = Math.max(t.lastIndexOf('\n', end), t.lastIndexOf('. ', end)); if (cut > i + max * 0.5) end = cut + 1; }
      out.push({ p: page, t: t.slice(i, end).trim() });
      if (end >= t.length) break;
      i = Math.max(end - overlap, i + 1);
    }
  }
  return out;
}

// ---- BM25 ---------------------------------------------------------------------------------------------------------------------------
/** @param {{model:string, page:number, text:string}[]} docs */
export function buildIndex(docs) {
  const postings = new Map(); const lens = new Int32Array(docs.length);
  docs.forEach((d, i) => {
    const tf = new Map(); const toks = tokens(d.text);
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    lens[i] = toks.length;
    for (const [t, n] of tf) { let l = postings.get(t); if (!l) postings.set(t, (l = [])); l.push(i, n); }
  });
  let total = 0; for (const l of lens) total += l;
  return { docs, postings, lens, N: docs.length, avgdl: docs.length ? total / docs.length : 0 };
}

/** @returns {{doc:object, score:number}[]} best first. opts.model limits to one manual; opts.k = how many. */
export function search(index, query, { k = 6, model = null, k1 = 1.4, b = 0.75 } = {}) {
  const base = tokens(query);
  if (!base.length || !index.N) return [];
  const weights = new Map(base.map((t) => [t, 1]));
  for (const t of expandTerms(base)) if (!weights.has(t)) weights.set(t, 0.45);          // glossary terms count, but less than what was typed
  const scores = new Map();
  for (const [term, w] of weights) {
    const list = index.postings.get(term); if (!list) continue;
    const df = list.length / 2; const idf = Math.log(1 + (index.N - df + 0.5) / (df + 0.5));
    for (let j = 0; j < list.length; j += 2) {
      const di = list[j]; const tf = list[j + 1];
      if (model && (Array.isArray(model) ? !model.includes(index.docs[di].model) : index.docs[di].model !== model)) continue;      // one manual, or a list of them
      scores.set(di, (scores.get(di) || 0) + w * idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * index.lens[di]) / index.avgdl))));
    }
  }
  const out = [...scores].map(([di, score]) => ({ doc: index.docs[di], score }));
  out.sort((a, c) => c.score - a.score);
  // an exact phrase in the text is a strong sign - checked only for the best candidates (folding every page would be slow)
  const q = fold(query).trim();
  const head = out.slice(0, Math.max(k * 4, 30));
  if (q.length >= 4) for (const r of head) if (fold(r.doc.text).includes(q)) r.score *= 1.3;
  head.sort((a, c) => c.score - a.score);
  return head.slice(0, k);
}

/** a readable excerpt around the best-matching terms */
export function snippet(text, query, len = 280) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  if (flat.length <= len) return flat;
  const low = fold(flat); let at = -1;
  for (const w of fold(query).split(/[^a-z0-9.]+/).filter((x) => x.length > 2)) { const i = low.indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i; }
  const start = Math.max(0, (at < 0 ? 0 : at) - 60);
  return (start > 0 ? '…' : '') + flat.slice(start, start + len).trim() + (start + len < flat.length ? '…' : '');
}

/**
 * Picks the passages that go to the language model: best first, never more than `budget` characters, at most `perPage` per page,
 * each labelled "[IC325 s.161]" so the answer can cite it.
 */
export function buildPassages(results, { budget = 6000, perPage = 1 } = {}) {
  const used = new Map(); const out = []; let size = 0;
  for (const r of results) {
    const key = r.doc.model + ':' + r.doc.page; if ((used.get(key) || 0) >= perPage) continue;
    const label = `[${r.doc.model} s.${r.doc.page}]`; const text = r.doc.text.length > 1500 ? r.doc.text.slice(0, 1500) + '…' : r.doc.text;
    if (size + text.length + label.length > budget && out.length) break;
    used.set(key, (used.get(key) || 0) + 1); size += text.length + label.length + 2; out.push({ label, model: r.doc.model, page: r.doc.page, text });
  }
  return out;
}
