// Checks an answer against what the assistant actually had in front of it: page references, article numbers, machine numbers and figures with a
// unit. No second model call (it would cost quota, and guess as well): a plain comparison. What cannot be found is marked for the person, not
// removed - it may still be right, it just has no support in the data. Pure and tested.
import { unitOf, calculate } from './calc.js';
import { compact } from './search.js';

const NUM = String.raw`\d{1,3}(?:[ \u00a0]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?`;
const UNIT = String.raw`mbar|bar|kpa|mpa|psi|l\/min|l\/h|l\/s|liter\/min|m[³3]\/h|m[³3]\/min|m[³3]|liter|ml|cl|dl|l|mm|cm|km|meter|m|kg|ton|gram|g|kw|hk|hp|nm|kn|°\s?c|°\s?f|driftstimmar|driftstimme|timmar|timme|tim|h|rpm|varv\/min|r\/min|volt|v|ampere|a|hz`;
const BEFORE = String.raw`(?<![\p{L}\d.,/-])`; const AFTER = String.raw`(?![\p{L}\d/³²])`;
const FIGURE = new RegExp(`${BEFORE}(${NUM})(?:\\s?(?:-|–|till)\\s?(${NUM}))?\\s?(${UNIT})${AFTER}`, 'giu');
const BARE = new RegExp(`${BEFORE}(${NUM})(?![\\p{L}\\d]|[.,]\\d)`, 'gu');
const LONE_UNIT = new RegExp(`(?<![\\p{L}])(${UNIT})${AFTER}`, 'giu');
const OWN = { rpm: ['varv', 1], 'varv/min': ['varv', 1], 'r/min': ['varv', 1], v: ['spänning', 1], volt: ['spänning', 1], a: ['ström', 1], ampere: ['ström', 1], hz: ['frekvens', 1], '°c': ['grader C', 1], '°f': ['grader F', 1], driftstimmar: ['tid', 3600], driftstimme: ['tid', 3600], timme: ['tid', 3600], meter: ['längd', 1000], gram: ['vikt', 0.001], 'liter/min': ['flöde', 1] };
const measure = (u) => { const k = u.toLowerCase().replace(/\s/g, ''); return OWN[k] || unitOf(k); };
const realUnit = (u) => !(u.length === 1 && /[av]/.test(u));                              // "3 a" and "2 v" are words, "3 A" and "24 V" are units

const value = (t) => Number(t.replace(/[ \u00a0]/g, '').replace(',', '.'));
/** the readings of a number in the data: an English manual writes 1,000 for a thousand */
const readings = (t) => { const v = value(t); return /^\d{1,3}(?:[.,]\d{3})+$/.test(t) ? [v, Number(t.replace(/[.,]/g, ''))] : [v]; };
/** half a step of the last digit written: 447 stands for 446,5-447,5 */
const halfStep = (t) => { const d = /[.,](\d+)$/.exec(t); return 0.5 * 10 ** -(d ? d[1].length : 0); };

function figuresIn(text) {
  const out = [];
  for (const m of String(text).matchAll(FIGURE)) {
    if (!realUnit(m[3])) continue; const u = measure(m[3]); if (!u) continue;
    out.push({ raw: m[0], at: m.index, nums: [m[1], m[2]].filter(Boolean), kind: u[0], factor: u[1] });
  }
  return out;
}

/** every figure in the data, by what it measures; a number without a unit of its own takes the units close by (tables: "Tryck (bar) | 100") */
function known(text) {
  const byKind = new Map(); const add = (kind, v) => { if (!byKind.has(kind)) byKind.set(kind, []); byKind.get(kind).push(v); };
  const taken = [];
  for (const f of figuresIn(text)) { for (const n of f.nums) for (const v of readings(n)) add(f.kind, v * f.factor); taken.push([f.at, f.at + f.raw.length]); }
  const free = (i) => !taken.some(([a, b]) => i >= a && i < b);
  const units = [...text.matchAll(LONE_UNIT)].filter((m) => realUnit(m[1]) && free(m.index)).map((m) => ({ at: m.index, u: measure(m[1]) })).filter((x) => x.u);
  if (units.length) for (const m of text.matchAll(BARE)) if (free(m.index)) for (const x of units) if (Math.abs(x.at - m.index) <= 60) for (const v of readings(m[1])) add(x.u[0], v * x.u[1]);
  return byKind;
}

const ABOUT = /(?:\bca\.?|cirka|ungefär|omkring|runt|drygt|knappt|nästan|~|≈)\s*$/i;
/** "2 × 45 = 90 Nm": a sum shown in the answer that adds up needs no other support */
function shownSum(text, f) {
  const m = /([\d\s.,()+*×·:/^-]*\d[\d\s.,()+*×·:/^-]*[+*×·:/^-][\d\s.,()+*×·:/^-]*?)=\s*(?:ca\.?|cirka)?\s*$/.exec(text.slice(Math.max(0, f.at - 90), f.at)); if (!m) return false;
  try { return Math.abs(calculate(m[1].trim()).value - value(f.nums[0])) <= halfStep(f.nums[0]) + 1e-9; } catch { return false; }
}

const PART = /(?<![\p{L}\d.,-])(?:\d{2,4}\.\d{3}(?:\.\d{1,4})?|[A-Z]{0,4}-?\d{5,}[A-Z0-9-]*)(?![\p{L}\d]|[.,]\d)/gu;
const CITE = /\[([A-Za-z0-9][A-Za-z0-9._-]*) s\.(\d{1,4})\]/g;
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {string} answer
 * @param {{data?:string, said?:string[], machines?:string[], models?:string[]}} o  data = everything the model was given for this answer;
 *        said = what the person wrote (their own figures are not to be questioned); machines / models = the numbers and codes that exist
 * @returns {{ok:number, bad:{text:string, kind:'sida'|'nummer'|'maskin'|'värde'}[]}}  ok = how many statements were found in the data
 */
export function checkAnswer(answer, { data = '', said = [], machines = [], models = [] } = {}) {
  const base = [data, ...said].join('\n'); const bad = []; let ok = 0; const seen = new Set();
  const judge = (text, kind, good) => { const k = kind + text; if (seen.has(k)) return; seen.add(k); if (good) ok++; else bad.push({ text, kind }); };
  const plain = String(answer || '').replace(/\*\*/g, '');

  const pages = new Set([...base.matchAll(CITE)].map((m) => `${m[1].toUpperCase()}:${Number(m[2])}`));
  for (const m of plain.matchAll(CITE)) judge(`${m[1].toUpperCase()} s.${Number(m[2])}`, 'sida', pages.has(`${m[1].toUpperCase()}:${Number(m[2])}`));
  const text = plain.replace(CITE, (x) => ' '.repeat(x.length));

  const words = base.split(/[\s|,;()[\]"]+/).map((w) => compact(w)).filter(Boolean); const tokens = new Set(words);
  for (let i = 1; i < words.length; i++) if (/\d$/.test(words[i - 1]) && /^\d/.test(words[i])) tokens.add(words[i - 1] + words[i]);      // "714 842"
  for (const m of text.matchAll(PART)) judge(m[0], 'nummer', tokens.has(compact(m[0])));

  const have = new Set(machines.map((x) => String(x).toUpperCase()));
  for (const c of [...models].sort((a, b) => b.length - a.length)) for (const m of text.matchAll(new RegExp(`(?<![A-Za-z0-9-])${reEsc(c)}-\\d{1,3}(?![A-Za-z0-9-])`, 'gi'))) if (!models.some((x) => x.toUpperCase() === m[0].toUpperCase())) judge(m[0], 'maskin', have.has(m[0].toUpperCase()));

  const values = known(base.replace(CITE, ' '));
  for (const f of figuresIn(text)) {
    const about = ABOUT.test(text.slice(Math.max(0, f.at - 12), f.at)); const list = values.get(f.kind) || [];
    const found = f.nums.every((n) => { const v = value(n) * f.factor; const tol = Math.max(halfStep(n) * f.factor, about ? v * 0.06 : 0) + 1e-9; return v === 0 || list.some((e) => Math.abs(e - v) <= tol); });
    judge(f.raw, 'värde', found || shownSum(text, f));
  }
  return { ok, bad: bad.slice(0, 12) };
}

const KIND = { sida: 'sidan', nummer: 'numret', maskin: 'maskinen', värde: 'värdet' };
/** the line under the answer; '' when there was nothing to check */
export function checkLine(c) {
  if (!c || (!c.ok && !c.bad.length)) return '';
  if (!c.bad.length) return c.ok === 1 ? 'Kontrollerat: uppgiften finns i underlaget.' : `Kontrollerat: ${c.ok} uppgifter finns i underlaget.`;
  return `Hittar inte stöd för ${c.bad.slice(0, 4).map((b) => `${KIND[b.kind]} ${b.text}`).join(', ')}${c.bad.length > 4 ? ` och ${c.bad.length - 4} till` : ''}. Kontrollera innan du använder det.`;
}
/** the question behind "Kolla igen" */
export const recheckQuestion = (c) => `Kontrollera det här igen och säg var det står: ${c.bad.slice(0, 5).map((b) => b.text).join(', ')}.`;
