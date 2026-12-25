// Plan, then act: the assistant first works out WHAT the person wants to know and WHERE that kind of answer is found, and only then
// looks there - instead of searching everything for every question. "What is the mixer volume of the IC 310?" is a basic fact about a
// model: it is in the model's facts (the data sheet / brochure text kept per model), not in 200 pages of manual, so that is checked first
// and, when it answers the question, nothing else is searched or loaded. A service interval is looked up in the service tasks, a spare
// part in the catalogue, a status in the fleet data, a fault or a "how do I" in the manuals.
//
// Pure and deterministic (no model call, so it costs no quota and also works with no AI at all). The page supplies the sources.
import { fold, tokens, stem } from './rag.js';

// ---- 1. what is being asked --------------------------------------------------------------------------------------------------------------
// aspects of a model's data: what the question mentions (`ask`, tested on folded text) and how a fact line about it looks (`fact`, folded too)
export const ASPECTS = [
  { key: 'mixer', label: 'blandare/omrörare', ask: /blandar|omror|mixer|agitator|paddel/, fact: /blandar|omror|mixer|agitator/ },
  { key: 'flow', label: 'flöde', ask: /\bflod|\bflode|\bflow|m3 ?\/ ?h|l ?\/ ?min|kapacitet|capacity/, fact: /flode|m3 ?\/ ?h|l ?\/ ?min|kapacitet/ },
  { key: 'pressure', label: 'tryck', ask: /\btryck|\bbar\b|pressure/, fact: /\btryck|\bbar\b/ },
  { key: 'power', label: 'effekt', ask: /effekt|\bkw\b|\bmotor|watt|\bhk\b|power|elforbrukning/, fact: /\bkw\b|effekt|\bmotor/ },
  { key: 'weight', label: 'vikt', ask: /\bvikt|\btung|weigh|\bkg\b/, fact: /\bvikt|\bkg\b/ },
  { key: 'size', label: 'mått', ask: /\bmatt\b|dimension|storlek|\bhojd|\bbredd|\blangd|\bmm\b|\bsize/, fact: /\bmatt\b|\bmm\b|dimension/ },
  { key: 'volume', label: 'volym', ask: /volym|\bliter|\blitre|volume|\brymmer|\brymd|\bfylla|\bfyll/, fact: /\b\d[\d.,/ ]*\s?(l|liter)\b|volym/, generic: true },
];

const has = (re, t) => re.test(t);
const INTENT_RULES = [
  // order matters: the first rule that matches wins
  ['action', /\b(boka|avboka|boka om|flytta bokningen|ring upp|oppna|starta besiktning|skicka ett|skicka meddelande|sms:a|mejla)\b/],
  ['fault', /\b(fel|felkod|larm|alarm|error|fungerar inte|funkar inte|strular|krangel|kranglar|karvar|lacker|lackage|trasig|stannar|vibrerar|skakar|knackar|oljud|varfor|tappar|slocknar|fastnar|fastnat|overhettad|overhettas|felsok|felsoka|felsokning|startar inte|gar inte|pumpar inte|gar sonder|inget tryck|for lagt tryck)\b/],
  ['part', /\b(reservdel|reservdelar|artikelnummer|artikelnr|bestall|reservdelsnummer|spare|part number|packning|tatning|kolv|slang|filter)\b|\b\d{3}\.\d{3}\b/],
  ['service', /\b(service|intervall|underhall|byta|smorj|smorja|oljebyte|hur ofta|nar ska|ska servas|servicetimmar|timmar mellan)\b/],
  ['status', /\b(ledig|lediga|uthyrd|uthyrda|bokad|bokade|tillganglig|var star|vilken maskin|vilka maskiner|forsenad|forsenade|nar kommer|nar ar|hyrs ut|retur)\b/],
  ['howto', /\b(hur gor jag|hur startar|hur stanger|hur staller|hur rengor|hur monterar|hur kalibrerar|hur anvander|instruktion|steg for steg|anvisning)\b/],
];

/** @returns {{ intent: string, aspects: string[], confidence: 'high'|'medium'|'low' }} */
export function classify(text) {
  const t = fold(text);
  const aspects = ASPECTS.filter((a) => has(a.ask, t)).map((a) => a.key);
  for (const [intent, re] of INTENT_RULES) if (has(re, t)) {
    // "filter" / "olja" can also be part of a service question about the model: a part word AND a service word means service
    if (intent === 'part' && has(INTENT_RULES.find((r) => r[0] === 'service')[1], t)) return { intent: 'service', aspects, confidence: 'medium' };
    return { intent, aspects, confidence: 'high' };
  }
  if (aspects.length) return { intent: 'spec', aspects, confidence: 'high' };
  if (/\b(vad ar|hur stor|hur tung|hur mycket|hur manga|hur hog|max|maximal|specifikation|teknisk|data)\b/.test(t)) return { intent: 'spec', aspects, confidence: 'medium' };
  return { intent: 'general', aspects, confidence: 'low' };
}

/** which models a text is about: "ic 310", "IC-310", "ic310", "mr c 30" and "st-5 ov" all find IC310 / MRC30 / ST5OV; a machine number ("IC310-1") finds its model */
export function findModels(text, models) {
  const toks = fold(text).split(/[^a-z0-9]+/).filter(Boolean);
  const byKey = new Map(); for (const m of models || []) { const k = fold(m.code).replace(/[^a-z0-9]/g, ''); if (k.length >= 3) byKey.set(k, m.code); }
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    for (let n = 1; n <= 3 && i + n <= toks.length; n++) {
      const code = byKey.get(toks.slice(i, i + n).join(''));
      if (code && !out.includes(code)) out.push(code);
    }
  }
  return out;
}

// ---- 2. where the answer is, in what order -------------------------------------------------------------------------------------------------
export const SOURCES = {
  fakta: { label: 'Modellens fakta' },
  service: { label: 'Servicepunkterna' },
  manual: { label: 'Manualerna' },
  katalog: { label: 'Artikelkatalogen' },
  maskindata: { label: 'Maskindata' },
};
const PATHS = {
  spec: ['fakta', 'manual'],
  service: ['service', 'manual'],
  fault: ['manual', 'fakta'],
  part: ['katalog', 'manual'],
  howto: ['manual', 'service'],
  status: ['maskindata'],
  action: ['maskindata'],
  general: ['manual', 'katalog', 'maskindata'],
};
export const INTENT_LABEL = { spec: 'tekniska data', service: 'service och underhåll', fault: 'felsökning', part: 'reservdel eller artikel', howto: 'en instruktion', status: 'maskinläge och bokningar', action: 'att få något gjort', general: 'en allmän fråga' };

/** the plan for a question: { intent, aspects, models, steps: ['fakta', 'manual'], summary } */
export function makePlan(text, models = [], seen = '') {
  const c = classify(text); const own = findModels(text, models); const found = own.length ? own : findModels(seen, models);      // `seen`: what could be read in a picture
  const steps = PATHS[c.intent].filter((s) => (s !== 'fakta' && s !== 'service') || found.length);   // facts and service points belong to a model: without one, look in the manuals
  const aspects = c.aspects.map((k) => ASPECTS.find((a) => a.key === k).label);
  const summary = `Jag tolkar det som en fråga om ${INTENT_LABEL[c.intent]}${aspects.length ? ` (${aspects.join(', ')})` : ''}${found.length ? ` för ${found.join(', ')}` : ''}.`;
  return { ...c, models: found, steps: steps.length ? steps : ['manual'], summary };
}

// ---- 3. the facts of a model -------------------------------------------------------------------------------------------------------------
/** the sentences of a model's notes ("Max flöde 1,5 m³/h, max tryck 100 bar, 9,1 kW." stays one sentence) */
export function sentences(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=[A-ZÅÄÖ0-9])/).map((s) => s.trim()).filter(Boolean);
}

/** the fact lines that answer the aspects asked about (all of them when no aspect was named) */
export function factLines(models, wanted, aspectKeys = []) {
  const out = []; const specific = aspectKeys.filter((k) => !ASPECTS.find((a) => a.key === k).generic);
  const use = (specific.length ? specific : aspectKeys).map((k) => ASPECTS.find((a) => a.key === k)).filter(Boolean);
  for (const m of models || []) {
    if (!wanted.includes(m.code)) continue;
    for (const s of sentences(m.notes)) {
      const f = fold(s);
      const hit = use.length ? use.some((a) => a.fact.test(f)) : true;
      if (hit) out.push({ model: m.code, name: m.name, text: s });
    }
  }
  return out;
}

/** the service tasks of the model that the question is about (by shared words), as readable lines */
const GENERIC = new Set(['pump', 'maskin', 'modell', 'enhet', 'injekteringspump', 'hur', 'jag', 'ska', 'vad', 'nar'].map((w) => stem(w)));      // in nearly every question about a pump: not a sign that a task is meant
export function matchTasks(tasks, question, describe = () => '') {
  const q = new Set(tokens(question).map((w) => stem(w)).filter((w) => !GENERIC.has(w)));
  const hits = [];
  for (const t of tasks || []) {
    const words = tokens(t.task).map((w) => stem(w));
    if (words.some((w) => w.length > 3 && !GENERIC.has(w) && q.has(w))) hits.push({ task: t.task, interval: describe(t) });
  }
  return hits;
}

// ---- 4. act: follow the path, stop when a step has the answer ---------------------------------------------------------------------------------
/**
 * @param plan  from makePlan
 * @param sources  { fakta, service, manual, katalog, maskindata }: each async ({ plan }) => { found: boolean, answers?: boolean, detail: string, ...whatever the page needs }
 * @param onStep  (source, 'start'|'done', result?) for the "thinking" line
 * @returns {Promise<{ plan, trace: {source,label,found,answers,detail,skipped?}[], results: object, answeredBy: string|null }>}
 */
export async function runPlan(plan, sources, onStep = () => {}) {
  const trace = []; const results = {}; let answeredBy = null;
  for (const s of plan.steps) {
    const label = SOURCES[s].label;
    if (answeredBy) { trace.push({ source: s, label, found: false, answers: false, detail: 'Behövdes inte.', skipped: true }); continue; }
    onStep(s, 'start');
    let r;
    try { r = await sources[s]({ plan }); } catch (e) { r = { found: false, detail: 'Gick inte att läsa just nu.' }; }
    r = r || { found: false, detail: '' };
    results[s] = r;
    trace.push({ source: s, label, found: !!r.found, answers: !!r.answers, detail: String(r.detail || '') });
    onStep(s, 'done', r);
    if (r.answers) answeredBy = s;
  }
  return { plan, trace, results, answeredBy };
}
