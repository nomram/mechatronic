// What the phone thinks it heard, read again with this workshop in mind. "i c trehundratio" is IC310 and "714 punkt 842" an article number: such
// certain cases are simply written right. "hemma 20" is PROBABLY HEMH-20: that is asked about, one word at a time, and nothing is changed unless
// the person taps it. Works on the text only (the speech recognition is the browser's own). Pure and tested.
import { fold, GLOSSARY } from './rag.js';
import { editDistance } from './search.js';

// ---- numbers said in words ------------------------------------------------------------------------------------------------------------------------
const ATOM = { noll: 0, ett: 1, en: 1, tva: 2, tre: 3, fyra: 4, fem: 5, sex: 6, sju: 7, atta: 8, nio: 9, tio: 10, elva: 11, tolv: 12, tretton: 13, fjorton: 14, femton: 15, sexton: 16, sjutton: 17, arton: 18, nitton: 19, tjugo: 20, trettio: 30, fyrtio: 40, femtio: 50, sextio: 60, sjuttio: 70, attio: 80, nittio: 90, hundra: 100, tusen: 1000 };
const ATOMS = Object.keys(ATOM).sort((a, b) => b.length - a.length).join('|');
const IS_NUMBER = new RegExp(`^(?:${ATOMS})+$`); const SPLIT = new RegExp(ATOMS, 'g');
/** "trehundratio" -> "310", "sex hundra femtio sju hundra tolv" (as words) -> "650712"; '' when a word is not a number */
export function numberFrom(words) {
  const atoms = []; for (const w of words) { const f = fold(w); if (!IS_NUMBER.test(f)) return ''; atoms.push(...f.match(SPLIT).map((a) => ATOM[a])); }
  let out = ''; let cur = null; let last = Infinity;                      // `last` = the size of the previous part: a number only continues with something smaller
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    if (cur !== null && cur >= 100 && a < 10 && atoms[i + 1] === 100) { out += cur; cur = null; }            // "... femtio | sju hundra": a new number
    if (cur === null) { cur = a; last = a >= 100 ? 100 : a >= 20 ? 10 : a >= 10 || a === 0 ? 0 : 1; if (a < 10 && a > 0) last = 0.5; continue; }
    if (a === 100 && cur > 0 && cur < 10) { cur *= 100; last = 100; }
    else if (a === 1000 && cur > 0 && cur < 1000) { cur *= 1000; last = 1000; }
    else if (a < last && a > 0 && ((last === 10 && a < 10) || (last >= 100 && a < 100))) { cur += a; last = a >= 20 ? 10 : 0.5; }
    else { out += cur; cur = a; last = a >= 100 ? 100 : a >= 20 ? 10 : 0.5; }
  }
  return out + (cur === null ? '' : cur);
}

const LETTER = { ce: 'c', se: 'c', si: 'c', ha: 'h', ho: 'h', em: 'm', en: 'n', el: 'l', ell: 'l', er: 'r', ar: 'r', arr: 'r', es: 's', ess: 's', te: 't', ti: 't', de: 'd', di: 'd', pe: 'p', ve: 'v', ef: 'f', eff: 'f', ij: 'i', aj: 'i', a: 'a', e: 'e', i: 'i', c: 'c', h: 'h', m: 'm', r: 'r', s: 's', t: 't', d: 'd', p: 'p', v: 'v', f: 'f', n: 'n', o: 'o', b: 'b', be: 'b' };
const DASH = new Set(['streck', 'bindestreck', 'minus', 'dash', '-']);
const UNIT_NEXT = /^(bar|liter|l|kg|kilo|gram|mm|cm|meter|m|timmar|timme|tim|h|dagar|dag|veckor|vecka|manader|kronor|kr|stycken|st|procent|grader|psi|newtonmeter|nm|kw|minuter|km|volt|ampere)$/;

/** the letters and digits of some heard words, the way a code is written: ["i","c","trehundratio"] -> "ic310" */
function spell(words, named = true) {
  let out = ''; let run = []; let dash = false; const flush = () => { if (run.length) { out += numberFrom(run); run = []; } };
  words.forEach((w) => {
    const f = fold(w).replace(/[^a-z0-9-]/g, ''); if (!f) return;
    if (DASH.has(f)) { flush(); dash = true; return; }
    if (IS_NUMBER.test(f) && (out || run.length)) { run.push(f); return; }
    flush(); if (/[a-z0-9]-\d/.test(f)) dash = true;
    out += (named && LETTER[f]) || f.replace(/-/g, '');
  });
  flush(); return { key: out, dash };
}
const digits = (s) => s.replace(/\D/g, ''); const letters = (s) => s.replace(/\d/g, '');
const keyOf = (code) => fold(code).replace(/[^a-z0-9]/g, '');

const GLOSS = new Set(GLOSSARY.map((g) => g[0]).join(' ').split(/\s+/).map(fold));

/**
 * @param {string} heard  the best transcript
 * @param {{codes?:string[], machines?:string[], alternatives?:string[]}} o  codes / machines that exist; the recogniser's other guesses
 * @returns {{text:string, fixed:{from:string,to:string}[], asks:{from:string,to:string,score:number}[]}}  text = with the certain ones written right
 */
export function readDictation(heard, { codes = [], machines = [], alternatives = [] } = {}) {
  const words = String(heard || '').trim().split(/\s+/).filter(Boolean);
  const vocab = [...machines.map((c) => ({ code: c, key: keyOf(c), machine: true })), ...codes.map((c) => ({ code: c, key: keyOf(c), machine: false }))].filter((v) => v.key.length >= 3 && /\d/.test(v.key));
  const out = []; const fixed = []; const asks = [];
  for (let i = 0; i < words.length;) {
    // article numbers: "714 punkt 842"
    if (/^\d{2,4}$/.test(words[i]) && /^punkt$/i.test(words[i + 1] || '') && /^\d{3}[.,?!]?$/.test(words[i + 2] || '')) {
      const to = `${words[i]}.${words[i + 2].slice(0, 3)}`; fixed.push({ from: words.slice(i, i + 3).join(' '), to }); out.push(to + words[i + 2].slice(3)); i += 3; continue;
    }
    let best = null; let nth = null;                                                    // nth: maybe one certain machine ("ic 325 ett")
    for (let n = Math.min(8, words.length - i); n >= 1; n--) {
      const part = words.slice(i, i + n);
      const plain = spell(part, false); const spelt = spell(part);
      const next = fold(words[i + n] || '').replace(/[^a-z]/g, ''); if (numberFrom([next]) && next) continue;                      // the number goes on: a longer piece is the whole of it
      for (const named of [false, true]) for (const v of vocab) {
        const { key, dash } = named ? spelt : plain; if (key.length < 3 || !/^[a-z]+\d/.test(key)) continue;
        let score = 0;
        if (key === v.key) score = v.machine && !dash && n > 1 && /^\d{1,2}$|^(ett|en|tva|tre|fyra|fem|sex)$/.test(fold(part[n - 1])) ? 0.85 : 1;        // "ic 310 två" may be two of them
        else if (digits(key) === digits(v.key)) { const a = letters(key); const b = letters(v.key); const sim = 1 - editDistance(a, b) / Math.max(a.length, b.length); score = sim > 0.3 && a[0] === b[0] ? 0.5 + 0.45 * sim : 0; }
        if (score < 1 && (UNIT_NEXT.test(next) || /^år\b/i.test(words[i + n] || ''))) score = 0;
        if (score === 0.85 && (!nth || n > nth.n)) nth = { n, code: v.code };
        if (score >= 0.68 && (!best || score > best.score || (score === best.score && n > best.n))) best = { score, n, code: v.code };
      }
    }
    if (best) {
      const part = words.slice(i, i + best.n); const tail = (/[.,?!]+$/.exec(part[part.length - 1]) || [''])[0]; const from = part.join(' ').slice(0, tail ? -tail.length : undefined);
      if (best.score === 1 && nth && nth.n > best.n && !tail) asks.push({ from: [best.code, ...words.slice(i + best.n, i + nth.n)].join(' ').replace(/[.,?!]+$/, ''), to: nth.code, score: 0.85 });
      if (best.score === 1) { if (from !== best.code) fixed.push({ from, to: best.code }); out.push(best.code + tail); }
      else { asks.push({ from, to: best.code, score: best.score }); out.push(...part); }
      i += best.n; continue;
    }
    // a compound heard as two words: "kolv tätning"
    const next = words[i + 1]; const both = next ? fold(words[i] + next).replace(/[.,?!]+$/, '') : '';
    if (both && both.length > 6 && GLOSS.has(both)) { const to = words[i] + next.toLowerCase(); fixed.push({ from: `${words[i]} ${next}`, to: to.replace(/[.,?!]+$/, '') }); out.push(to); i += 2; continue; }
    // a workshop word among the recogniser's other guesses, where the first guess is not one
    const w = fold(words[i]).replace(/[^a-z0-9]/g, '');
    if (w.length > 2 && !GLOSS.has(w)) for (let k = 0; k < alternatives.length; k++) {
      const alt = String(alternatives[k]).trim().split(/\s+/); if (alt.length !== words.length) continue;
      const a = alt[i].replace(/[.,?!]+$/, ''); const f = fold(a); if (f === w || !GLOSS.has(f)) continue;
      asks.push({ from: words[i].replace(/[.,?!]+$/, ''), to: a, score: Math.max(0.5, 0.75 - k * 0.08) }); break;
    }
    out.push(words[i]); i++;
  }
  const seen = new Set();
  return { text: out.join(' '), fixed, asks: asks.filter((a) => fold(a.from) !== fold(a.to) && !seen.has(a.from + a.to) && seen.add(a.from + a.to)).slice(0, 5) };
}

/** puts an accepted word into the text, wherever it now stands (the person may have typed meanwhile); null when it is no longer there */
export function acceptWord(text, ask) {
  const at = String(text).toLowerCase().indexOf(ask.from.toLowerCase());
  return at < 0 ? null : text.slice(0, at) + ask.to + text.slice(at + ask.from.length);
}
