// Troubleshooting one step at a time, and what is learned from it. The model asks ONE thing per answer and ends it with [[VAL Ja | Nej | Vet inte]],
// which become buttons; what has been checked so far is kept here and told to it every time, so nothing is asked twice even in a long talk.
// When the fault is found the person can save what solved it. That is an ordinary entry in the machine's service log (insert-only, signed, no new
// table), written so that it can be found again: "Löst fel: tappar tryck", with the solution as the note. Pure and tested.
import { cleanText } from './sanitize.js';
import { tokens, stem, expandTerms } from './rag.js';
import { currentRecords } from './service-due.js';
import { SESSION_GAP_MS } from './assistant-memory.js';

const one = (v, n) => cleanText(v, { max: n }).replace(/\s+/g, ' ').trim();

// ---- the answer's choices --------------------------------------------------------------------------------------------------------------------
/** takes the line [[VAL a | b | c]] out of an answer -> { text, choices } */
export function splitChoices(reply) {
  let choices = [];
  const text = String(reply ?? '').replace(/\[\[\s*VAL\s+([^\]]*)\]\]/gi, (_, l) => { choices = l.split('|').map((x) => one(x, 60)).filter(Boolean); return ''; }).replace(/\[\[\s*VAL\b[^\]]*$/i, '');
  choices = [...new Set(choices)].slice(0, 5);
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), choices: choices.length >= 2 ? choices : [] };
}

/** the question an answer ends with: its last question, else its last lines */
export function askedIn(text) {
  const t = String(text || '').replace(/\*\*/g, '').replace(/\[[^\]]*s\.\d+\]/g, '').replace(/\s+/g, ' ').trim();
  const q = t.match(/[^.!?]*\?/g);
  return one(q ? q[q.length - 1] : t.slice(-160), 160);
}

/**
 * The fault being worked on, from the stored talk (the question just asked is LAST).
 * @param {(text:string) => boolean} isNew  is this text a new fault, and not an answer to the question?
 * @returns {null | { problem:string, steps:{q:string, a:string}[] }}   null when the message before it was not one with choices
 */
export function faultCase(history, now = Date.now(), isNew = () => false) {
  const list = (history || []).filter((m) => m && typeof m.content === 'string'); let i = list.length - 1;
  if (i < 2 || list[i].role !== 'user') return null;
  const steps = []; let problem = '';
  while (i >= 1) {
    const a = list[i]; let j = i - 1;
    while (j >= 0 && list[j].role === 'assistant' && !list[j].text) j--;                        // "stopped" and "no AI answer" lie between without breaking it
    const q = list[j]; if (!q || q.role !== 'assistant' || !(q.choices || []).length || q.solved) break;
    if (q.t && (a.t || now) - q.t > SESSION_GAP_MS) break;
    let k = j - 1; while (k >= 0 && list[k].role !== 'user') k--;
    const chosen = q.choices.includes(a.content.trim());
    if (!chosen && a.om && k >= 0 && list[k].om !== a.om) break;                                 // "Fråga om den" was pressed on something else: a new subject
    if (!chosen && isNew(a.content)) break;
    steps.unshift({ q: askedIn(q.content), a: one(a.content, 140) });
    i = k;
    if (i >= 0) problem = one(list[i].content, 300) + (list[i].see ? ` (bild: ${one(list[i].see, 200)})` : '');
  }
  return steps.length ? { problem, steps } : null;
}

/** what the model is told about it */
export const caseText = (c) => (c ? `FELSÖKNING PÅGÅR\nProblem: ${c.problem}\nRedan kontrollerat:\n${c.steps.slice(-9).map((s, i) => `${i + 1}. ${s.q} -> ${s.a}`).join('\n')}` : '');

// ---- what solved it ----------------------------------------------------------------------------------------------------------------------------
export const FIX_PREFIX = 'Löst fel: ';
/** @returns {{task:string, note:string}|null} the service-log entry */
export function fixEntry({ problem, solution }) {
  const p = one(problem, 300); const s = cleanText(solution, { max: 1500, multiline: true }).trim();
  return p && s ? { task: FIX_PREFIX + p, note: s } : null;
}
export const isFix = (r) => !!r && String(r.task || '').startsWith(FIX_PREFIX);

const GENERAL = new Set(['pump', 'pumpen', 'maskin', 'maskinen', 'fel', 'felet', 'problem', 'fungerar', 'funkar', 'inte', 'helt', 'bara', 'nar', 'har', 'den', 'det'].map(stem));
const wordsOf = (t) => tokens(t).map(stem).filter((w) => w.length > 2 && !GENERAL.has(w));

/**
 * Earlier solutions that resemble a fault, best first.
 * @param {object[]} records  service records with note, machine_id, done_at
 * @param {{fraga:string, maskin?:string, family?:string[]}} o  family = model codes to prefer (the model asked about and its relatives)
 */
export function findFixes(records, machines, { fraga, maskin = '', family = [] }, max = 4) {
  const byId = new Map((machines || []).map((m) => [m.id, m])); const asked = tokens(fraga || '');
  const own = new Set(wordsOf(fraga)); const wide = new Set(expandTerms(asked).map(stem).filter((w) => !GENERAL.has(w)));
  const out = [];
  for (const r of currentRecords(records || []).filter(isFix)) {
    const m = byId.get(r.machine_id); const same = !!m && !!maskin && m.number.toUpperCase() === maskin.toUpperCase(); const near = !!m && family.includes(m.model_code);
    if (!same && family.length && !near) continue;                                       // another kind of machine: its faults say nothing about this one
    const has = new Set(wordsOf(`${r.task.slice(FIX_PREFIX.length)} ${r.note}`)); let score = 0;
    for (const w of has) score += own.has(w) ? 2 : wide.has(w) ? 1 : 0;
    if (!score && !(own.size === 0 && (same || near))) continue;
    out.push({ problem: r.task.slice(FIX_PREFIX.length), solution: r.note || '', number: m ? m.number : '', model: m ? m.model_code : '', day: String(r.done_at || '').slice(0, 10), score: score + (same ? 1.5 : 0) + (near ? 0.5 : 0) });
  }
  return out.sort((a, b) => b.score - a.score || b.day.localeCompare(a.day)).slice(0, max);
}
export function fixesText(list) {
  if (!list.length) return { ok: false, text: 'Inga liknande fel har sparats tidigare.', detail: 'Inget liknande har sparats' };
  return { ok: true, detail: list.length === 1 ? `${list[0].number}: ${one(list[0].solution, 120)}` : `${list.length} liknande fel, senast på ${list[0].number}`, text: list.map((f) => `${f.number} (${f.model}) ${f.day}: ${one(f.problem, 160)} -> ${one(f.solution, 320)}`).join('\n') };
}
