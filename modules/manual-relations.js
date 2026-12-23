// Which manuals a question needs. A question about one item reads that item's manuals, then its relatives' if that was not enough, and never
// the others'. Only a question that names nothing reads everything. No DOM.
import { findModels } from './assistant-plan.js';

// who belongs with whom (model codes). A machine reaches its equipment; equipment made for one machine reaches that machine; the data logger
// and the flow meter fit many pumps, so a question about them stays with them.
export const RELATED = {
  IC310: ['IC311', 'FM-H', 'DPV-H'],
  IC311: ['IC310', 'FM-H', 'DPV-H'],
  IC325: ['FM-H', 'DPV-H'],
  IC650712: ['FM-H', 'DPV-H'],
  'HEMH-20': ['TE1000'],
  TE1000: ['HEMH-20'],
  MRC30: ['ID800', 'MA5002ID'],
  ID800: ['MRC30'],
  MA5002ID: ['MRC30'],
  ST5OV: ['ST5VC'],
  ST5VC: ['ST5OV'],
  MR6PN: ['MA100S3R'],
  MA100S3R: ['MR6PN'],
};

// what people call things when they do not write the code (the question is lower-cased, å ä ö kept)
const CALLED = [
  [/flödesmät|flowmet/, ['FM-H']],
  [/datalogg|\bdpv/, ['DPV-H']],
  [/vågcell/, ['ST5VC']],
  [/\bst[- ]?5\b(?![- ]?(ov|vc))/, ['ST5OV']],
  [/\bhemh/, ['HEMH-20']],
  [/\bte[- ]?1000/, ['TE1000']],
  [/\btei\b/, ['HEMH-20', 'TE1000']],
  [/\bmrc?[- ]?c?[- ]?30\b/, ['MRC30']],
  [/\bmr[- ]?6/, ['MR6PN']],
  [/\bic[- ]?650/, ['IC650712']],
  [/\bid[- ]?800/, ['ID800']],
  [/\bma[- ]?500/, ['MA5002ID']],
  [/\bma[- ]?100/, ['MA100S3R']],
];

/** the model codes a text is about, by code, machine number or everyday name */
export function itemsIn(text, models = []) {
  const out = findModels(text, models);
  const t = String(text || '').toLowerCase();
  for (const [re, codes] of CALLED) if (re.test(t)) for (const c of codes) if (!out.includes(c)) out.push(c);
  return out;
}

/** those items and their relatives (the items first) */
export function family(items) {
  const out = [...new Set(items)];
  for (const c of [...out]) for (const r of RELATED[c] || []) if (!out.includes(r)) out.push(r);
  return out;
}

/**
 * The items the conversation is about now: the ones this question names, else the ones an earlier question named (a follow-up).
 * @returns {{items: string[], inherited: boolean}} inherited = not said this time, so a poor result may look further
 */
export function itemsOfConversation(text, earlier, models) {
  const now = itemsIn(text, models);
  if (now.length) return { items: now, inherited: false };
  for (const q of [...(earlier || [])].reverse().slice(0, 3)) { const before = itemsIn(q, models); if (before.length) return { items: before, inherited: true }; }
  return { items: [], inherited: false };
}

/**
 * The codes of the manuals and documents of these models, as the manual store knows them. A file shared by several models is loaded under one
 * code only, so a document is found by its file.
 * @param {string[]} codes  model codes
 * @param {object[]} models  rows with code and manual_path
 * @param {object[]} docs  document rows: code, model_code, path (the first row of each path is the code it is loaded under)
 */
export function manualsOf(codes, models, docs) {
  const loadedAs = new Map(); for (const d of docs || []) if (!loadedAs.has(d.path)) loadedAs.set(d.path, d.code);
  const out = [];
  for (const c of codes) {
    if ((models || []).some((m) => m.code === c && m.manual_path)) out.push(c);
    for (const d of docs || []) if (d.model_code === c) out.push(loadedAs.get(d.path));
  }
  return [...new Set(out)];
}
