// The assistant's lookups, the part without a network or a page: what each step is called on screen, and how what was found is written for
// the model (short lines, everything capped). js/assistant-lookups.js fetches the data; the steps themselves are checked in
// supabase/functions/_shared/assistant-agent.js. Pure and tested.
import { cleanText } from './sanitize.js';
import { compact } from './search.js';
import { calculate } from './calc.js';
import { buildEventRange, eventDays, todayStockholm } from './calendar-range.js';

const one = (v, n = 80) => cleanText(v, { max: n }).replace(/\s+/g, ' ');
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : v ? todayStockholm(new Date(v)) : '');          // a stored time -> the Swedish calendar day
const dm = (d) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;
const span = (s) => (s.fran === s.till ? dm(s.fran) : `${dm(s.fran)}-${dm(s.till)}`);
export const KIND = { rental: 'uthyrning', service: 'service', reserved: 'reserverad' };

/** the line shown for a step while it runs and afterwards */
export function stepLabel(s) {
  switch (s.verktyg) {
    case 'manual': return `Manual${s.modell ? ' ' + s.modell : 'erna'}: ${s.fraga}`;
    case 'sida': return `Läser ${s.modell} sidan ${s.sida}`;
    case 'delar': return `Delar: ${s.fraga}`;
    case 'maskin': return `Maskin ${s.maskin}`;
    case 'lediga': return `Lediga ${span(s)}${s.modell ? ': ' + s.modell : ''}`;
    case 'bokningar': return `Bokningar ${span(s)}${s.maskin ? ': ' + s.maskin : ''}`;
    case 'service': return `Service: ${s.maskin || s.modell}`;
    case 'bestallningar': return `Beställda delar${s.maskin || s.fraga ? ': ' + [s.fraga, s.maskin].filter(Boolean).join(', ') : ''}`;
    case 'losningar': return `Tidigare lösningar${s.maskin || s.modell ? ' ' + (s.maskin || s.modell) : ''}: ${s.fraga}`;
    case 'rakna': return `Räknar: ${s.fraga}`;
    default: return 'Slår upp';
  }
}

/** a sum -> { ok, text (for the model), detail (for the person) } */
export function doCalc(expr) {
  try { const r = calculate(expr); const line = `${expr} = ${r.text}`; return { ok: true, text: line + (r.note ? ` (${r.note})` : ''), detail: `= ${r.text}` }; }
  catch (e) { return { ok: false, text: `Kunde inte räkna ut "${expr}": ${e.message}`, detail: e.message }; }
}

/** an article: number, name, who makes it, how many there are and on which shelf. A shelf this person may not see arrives empty. */
export function partLine(p) {
  return [p.part_number, one(p.name_sv || p.name_en, 70) || 'utan namn', one(p.manufacturer, 30), p.stock === null || p.stock === undefined ? 'saldo okänt' : `saldo ${p.stock}`, p.location ? `hylla ${one(p.location, 40)}` : '', p.btk ? `BTK ${p.btk}` : ''].filter(Boolean).join(' | ');
}
export function partsText(res, max = 8) {
  const exact = (res && res.exact) || []; const similar = (res && res.similar) || [];
  if (exact.length) return { ok: true, text: exact.slice(0, max).map(partLine).join('\n') + (exact.length > max ? `\n(${exact.length - max} till)` : ''), detail: exact.length === 1 ? partLine(exact[0]) : `${exact.length} artiklar` };
  if (similar.length) return { ok: true, text: `Ingen exakt träff${res.didYouMean ? ` (menades "${res.didYouMean}"?)` : ''}. Liknande:\n` + similar.slice(0, 5).map(partLine).join('\n'), detail: `Ingen exakt träff, ${similar.length} liknande` };
  return { ok: false, text: 'Artikeln finns inte i katalogen.', detail: 'Finns inte i katalogen' };
}

const overlaps = (e, from, to) => { const r = buildEventRange({ startDate: from, endDate: to, allDay: true }); return !e.cancelled_at && Date.parse(e.starts_at) < Date.parse(r.ends_at) && Date.parse(e.ends_at) > Date.parse(r.starts_at); };
export function bookingLine(e) { return `${e.machine_number} ${KIND[e.kind] || e.kind} ${eventDays(e).from} - ${eventDays(e).to}${e.title ? ' (' + one(e.title, 50) + ')' : ''}`; }

/** which machines have nothing booked in the whole period (equipment follows the same rule; what is built onto another machine follows that one) */
export function freeMachines(machines, events, { fran, till, modell = '' }) {
  const m = compact(modell); const free = []; const taken = [];
  for (const x of machines || []) {
    if (x.archived_at || (m && !compact(x.model_code).startsWith(m))) continue;
    const hits = (events || []).filter((e) => (e.machine_id === x.id || (x.host_id && e.machine_id === x.host_id && x.locked)) && overlaps(e, fran, till));
    (hits.length ? taken : free).push({ m: x, hits });
  }
  return { free, taken };
}
export function freeText(r, s) {
  if (!r.free.length && !r.taken.length) return { ok: false, text: `Det finns ingen maskin av modellen ${s.modell}.`, detail: 'Ingen sådan modell' };
  const f = r.free.map((x) => `${x.m.number} (${x.m.model_code})`);
  return { ok: true, detail: f.length ? `${f.length} lediga: ${r.free.slice(0, 6).map((x) => x.m.number).join(', ')}${f.length > 6 ? ' …' : ''}` : 'Ingen är ledig hela perioden',
    text: `Lediga hela perioden ${s.fran} - ${s.till}: ${f.join(', ') || 'ingen'}.\n` + (r.taken.length ? 'Upptagna någon del av perioden:\n' + r.taken.slice(0, 15).map((x) => bookingLine({ ...x.hits[0], machine_number: x.m.number })).join('\n') : '') };
}

const PART_STATUS = { requested: 'önskad', ordered: 'beställd', received: 'mottagen', cancelled: 'avbeställd' };
export const orderLine = (p) => `${p.qty} × ${p.part_number || ''} ${one(p.name, 60)} | ${p.machine_number} | ${PART_STATUS[p.status] || p.status} ${day(p.ordered_at || p.created_at)}${p.note ? ' | ' + one(p.note, 60) : ''}`.replace(/\s+/g, ' ');
export function matchOrders(rows, { fraga = '', maskin = '' } = {}) {
  const q = compact(fraga);
  return (rows || []).filter((p) => (!maskin || String(p.machine_number).toUpperCase() === maskin) && (!q || compact(p.part_number).includes(q) || compact(p.name).includes(q)));
}
export function ordersText(rows, s) {
  const hit = matchOrders(rows, s); const open = hit.filter((p) => p.status === 'requested' || p.status === 'ordered');
  if (!hit.length) return { ok: false, text: 'Inget i beställningslistan passar.', detail: 'Inget i beställningslistan' };
  return { ok: true, text: [...open, ...hit.filter((p) => !open.includes(p))].slice(0, 14).map(orderLine).join('\n'), detail: `${open.length} på väg, ${hit.length - open.length} avslutade` };
}

/** service points with when they were done and when they are due. `due` comes from modules/service-due.js */
export function serviceText(due, describe, labels) {
  if (!due.length) return { ok: false, text: 'Inga servicepunkter är inlagda.', detail: 'Inga servicepunkter' };
  const bad = due.filter((d) => d.status === 'overdue').length;
  return { ok: true, detail: `${due.length} punkter${bad ? `, ${bad} försenade` : ''}`, text: due.slice(0, 22).map((d) => `${one(d.task.task, 90)} | ${describe(d.task)} | ${d.lastDone ? 'senast ' + day(d.lastDone) : 'aldrig registrerad'}${d.nextDue ? ' | nästa ' + day(d.nextDue) : ''} | ${labels[d.status] || d.status}`).join('\n') };
}

/** the results of a round, in the order of the plan, sharing the room */
export function joinResults(steps, results, max = 5400) {
  const each = Math.floor(max / Math.max(1, steps.length)); let spare = 0;
  return steps.map((s, i) => {
    const t = String((results[i] && results[i].text) || 'Gick inte att slå upp.'); const room = each + spare - 60;
    const cut = t.length > room ? t.slice(0, Math.max(0, room)).replace(/\s+\S*$/, '') + ' …(kortat)' : t; spare = Math.max(0, room - cut.length);
    return `[${i + 1}] ${stepLabel(s).slice(0, 90)}\n${cut}`;
  }).join('\n\n');
}

// ---- after the answer ----------------------------------------------------------------------------------------------------------------------
/** takes the line [[NÄSTA a | b | c]] out of an answer -> { text, next: string[] } */
export function splitNext(reply) {
  let next = [];
  const text = String(reply ?? '').replace(/\[\[\s*NÄSTA\s+([^\]]*)\]\]/gi, (_, list) => { next = list.split('|').map((x) => one(x, 90)).filter((x) => x.length > 3); return ''; }).replace(/\[\[\s*NÄSTA[^\]]*$/i, '');
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), next: [...new Set(next)].slice(0, 3) };
}

/** article numbers and model names worth looking for in a picture's description: only what was READ (the TEXT line), not the prose */
export function readInPicture(description) {
  const m = /^\s*\**TEXT:?\**:?\s*([\s\S]*?)(?=^\s*\**(?:VISAR|SKICK|MÅTT|OSÄKERT)\b|$(?![\s\S]))/im.exec(String(description || ''));
  return m ? one(m[1], 300) : '';
}
