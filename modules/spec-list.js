// The technical text of a model (machine_models.notes, written as ordinary sentences) turned into the bullet list the website uses:
// the first sentence is the description, every other sentence is a bullet, and "Max flöde 1,5 m³/h" becomes the label "Max flöde" + the value.
// Pure and forgiving: a text it cannot make sense of simply becomes one paragraph. Also: which page of betongakuten.se belongs to a model.

const SENTENCE = /(?<=[.!?])\s+(?=[A-ZÅÄÖ]|\dD-)/;
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** split at commas that are not inside brackets, and not a decimal comma (1,5) */
function topLevelCommas(s) {
  const out = []; let depth = 0; let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth++; else if (c === ')') depth = Math.max(0, depth - 1);
    if (c === ',' && depth === 0 && s[i + 1] === ' ') { out.push(cur); cur = ''; i++; continue; }
    cur += c;
  }
  out.push(cur); return out.map((x) => x.trim()).filter(Boolean);
}

/** "Max flöde 1,5 m³/h" -> { label: 'Max flöde', value: '1,5 m³/h' };  "Tillval: klämma" -> { label: 'Tillval', value: 'klämma' }; else { text } */
function bullet(s) {
  const t = s.replace(/\.$/, '').trim();
  const colon = /^([^:()]{2,28}):\s+(.+)$/.exec(t);
  if (colon) return { label: colon[1], value: colon[2] };
  const m = /^(\S+(?:\s[a-zåäö][^\s\d]*){0,2})\s(\d.*)$/.exec(t);
  if (m && !/^\d/.test(m[1])) return { label: m[1].charAt(0).toUpperCase() + m[1].slice(1), value: m[2] };
  return { text: t.charAt(0).toUpperCase() + t.slice(1) };
}

/** @returns {{ intro: string, items: ({label:string,value:string}|{text:string})[] }} */
export function specItems(notes) {
  const lines = String(notes || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { intro: '', items: [] };
  const sentences = lines.flatMap((l) => l.split(SENTENCE)).map((s) => s.trim()).filter(Boolean);
  if (sentences.length < 2) return { intro: sentences[0] || '', items: [] };
  const [intro, ...rest] = sentences;
  const items = [];
  for (const s of rest) {
    const parts = topLevelCommas(s.replace(/\.$/, ''));
    if (parts.length > 1 && parts.every((p) => /\d/.test(p))) for (const p of parts) items.push(bullet(p));
    else items.push(bullet(s));
  }
  return { intro, items };
}

export const SITE_BASE = 'https://www.betongakuten.se/produkter/';
/** model code -> the model's page on the company website (path below /produkter/) */
export const MODEL_SITE = {
  IC310: 'haeny/manuella-pumpar/ic-310-ic-311',
  IC311: 'haeny/manuella-pumpar/ic-311',
  IC325: 'haeny/manuella-pumpar/ic-325-ic325-ccp',
  IC650712: 'haeny/manuella-pumpar/ic-650-712v',
  'DPV-H': 'haeny/manuella-pumpar/dataloggare-dpv',
  MRC30: 'marini/crawlers/mr-c-30',
  MR6PN: 'marini/sl%C3%A4ntstabilisering/mr-6',
  ST5OV: 'ahlm/st-5',
  ST5VC: 'ahlm/st-5',
  'HEMH-20': 'tei/borrmaster/hemh',
};
const SITE_INDEX = new Map(Object.keys(MODEL_SITE).map((k) => [norm(k), k]));
/** @returns {string} the website address for a model (code or name, ignoring case and dashes), '' when the site has no page for it */
export const modelSiteUrl = (code) => { const k = SITE_INDEX.get(norm(code)); return k ? SITE_BASE + MODEL_SITE[k] : ''; };
