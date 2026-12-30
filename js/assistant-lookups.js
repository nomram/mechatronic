// Does the lookups in the assistant's plan. Every one only READS, through the same api methods as the rest of the app - so it finds exactly what
// the signed-in person may see, nothing more (the database decides, as always). What is found goes back to the model as short text.
import { buildPassages } from '../modules/rag.js';
import { dueTasks, sortDue, STATUS_LABEL } from '../modules/service-due.js';
import { describeInterval } from '../modules/seed-service.js';
import { equipmentOn, hostOf, locked } from '../modules/equipment.js';
import { cleanText } from '../modules/sanitize.js';
import { compact } from '../modules/search.js';
import { buildEventRange, eventDays, todayStockholm } from '../modules/calendar-range.js';
import { doCalc, partsText, freeMachines, freeText, bookingLine, orderLine, ordersText, serviceText } from '../modules/assistant-tools.js';
import { family } from '../modules/manual-relations.js';
import { findFixes, fixesText } from '../modules/assistant-guide.js';
import * as logger from './logger.js';

const none = (text, detail = text) => ({ ok: false, text, detail });
const later = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const interval = (t) => describeInterval({ kind: t.kind, days: t.every_days, months: t.every_months, hours: t.every_hours });

/**
 * @param {object} o  api, rag (js/rag-store.js), manualCodes, readManuals(codes), nearManuals() = the manuals of what the question is about
 * @returns {(step) => Promise<{ok:boolean, text:string, detail:string, hits?:object[]}>}
 */
export function createLookups({ api, rag, manualCodes, readManuals, nearManuals }) {
  // one question asks for the same lists several times: fetched once
  const memo = new Map(); const once = (key, f) => { if (!memo.has(key)) memo.set(key, f()); return memo.get(key); };
  const machines = () => once('machines', () => api.machines.list());
  const machine = async (number) => (await machines()).find((m) => compact(m.number) === compact(number));
  const events = (fran, till) => once(`ev${fran}${till}`, () => { const r = buildEventRange({ startDate: fran, endDate: till, allDay: true }); return api.events.list({ from: r.starts_at, to: r.ends_at }).then((l) => l.filter((e) => !e.cancelled_at).sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at))); });
  const manualCode = (modell) => { const c = compact(modell); return c ? manualCodes.filter((x) => compact(x) === c || compact(x).startsWith(c)) : []; };

  const tools = {
    async manual({ fraga, modell }) {
      let codes = modell ? manualCode(modell) : nearManuals();
      if (modell && !codes.length) return none(`Det finns ingen manual för ${modell}. Manualer finns för: ${manualCodes.slice(0, 40).join(', ')}.`, 'Ingen manual för den modellen');
      if (!codes.length) codes = manualCodes;
      await readManuals(codes);
      const hits = rag.search(fraga, { model: codes.filter((c) => rag.has(c)), k: 6 });
      if (!hits.length) return none(`Inga träffar för "${fraga}"${modell ? ' i ' + modell : ''}. Prova andra ord.`, 'Inga träffar');
      const p = buildPassages(hits, { budget: 2600, perPage: 1 });
      return { ok: true, hits, text: p.map((x) => `${x.label} ${x.text}`).join('\n---\n'), detail: `Hittade på ${p.slice(0, 4).map((x) => `${x.model} s.${x.page}`).join(', ')}` };
    },
    async sida({ modell, sida }) {
      const codes = manualCode(modell); if (!codes.length) return none(`Det finns ingen manual för ${modell}.`, 'Ingen sådan manual');
      const code = codes.find((c) => compact(c) === compact(modell)) || codes[0]; await readManuals([code]);
      const t = rag.page(code, sida); return t ? { ok: true, text: `[${code} s.${sida}] ${t}`, detail: `[${code} s.${sida}]` } : none(`Sidan ${sida} i ${code} har ingen text (kanske en ritning): hänvisa till [${code} s.${sida}].`, 'Sidan har ingen text');
    },
    async delar({ fraga }) {
      let r = await api.products.search(fraga);
      if (!r.exact.length && r.didYouMean) { const again = await api.products.search(r.didYouMean); if (again.exact.length) r = again; }
      return partsText(r);
    },
    async maskin({ maskin }) {
      const all = await machines(); const m = await machine(maskin);
      if (!m) return none(`Det finns ingen maskin ${maskin}. Maskiner: ${all.map((x) => x.number).join(', ')}.`, 'Finns inte');
      const today = todayStockholm(); const end = later(today, 120);
      const [tasks, records, evs, parts] = await Promise.all([api.service.tasks(m.model_code), api.service.records(m.id), events(today, end), once('parts', () => api.parts.list())]);
      const a = m.availability || {}; const due = dueTasks(tasks, records).filter((d) => d.status === 'overdue' || d.status === 'soon'); const host = hostOf(all, m); const gear = equipmentOn(all, m.id);
      const mine = evs.filter((e) => e.machine_id === m.id); const open = parts.filter((p) => p.machine_id === m.id && (p.status === 'requested' || p.status === 'ordered'));
      const state = !a.state || a.state === 'ledig' ? 'ledig' : `${{ service: 'på service', reserverad: 'reserverad' }[a.state] || 'uthyrd'} till ${a.until ? eventDays({ starts_at: 0, ends_at: a.until }).to : 'vidare'}`;
      const text = [
        `${m.number} ${m.name || ''} (${m.model_code})${m.serial ? ', serienr ' + m.serial : ''}: ${state}.`,
        m.location_text ? `Plats: ${m.location_text}.` : 'Plats: inte angiven.',
        host ? `Sitter på ${host.number}.` : '', gear.length ? `Kopplad utrustning: ${gear.map((g) => g.number).join(', ')}.` : '',
        m.notes ? `Anteckning: ${cleanText(m.notes, { max: 400 })}` : '',
        mine.length ? 'Bokningar:\n' + mine.slice(0, 6).map(bookingLine).join('\n') : 'Inga kommande bokningar.',
        due.length ? 'Service att göra:\n' + due.slice(0, 6).map((d) => `${d.task.task} (${STATUS_LABEL[d.status] || d.status}${d.nextDue ? ', ' + String(d.nextDue).slice(0, 10) : ''})`).join('\n') : 'Ingen service är försenad.',
        records.length ? 'Senast utfört:\n' + records.slice(0, 4).map((r) => `${String(r.done_at).slice(0, 10)} ${r.task}${r.note ? ' - ' + cleanText(r.note, { max: 80 }) : ''}`).join('\n') : '',
        open.length ? 'Delar på väg:\n' + open.slice(0, 6).map(orderLine).join('\n') : '',
      ].filter(Boolean).join('\n');
      return { ok: true, text, detail: `${state}${due.length ? `, ${due.length} service att göra` : ''}${open.length ? `, ${open.length} delar på väg` : ''}` };
    },
    async lediga(s) {
      const [all, evs] = await Promise.all([machines(), events(s.fran, s.till)]);
      return freeText(freeMachines(all.map((m) => ({ ...m, locked: locked(m) })), evs, s), s);
    },
    async bokningar({ fran, till, maskin }) {
      const l = (await events(fran, till)).filter((e) => !maskin || compact(e.machine_number) === compact(maskin));
      return l.length ? { ok: true, text: l.slice(0, 30).map(bookingLine).join('\n') + (l.length > 30 ? `\n(${l.length - 30} till)` : ''), detail: `${l.length} ${l.length === 1 ? 'bokning' : 'bokningar'}` } : { ok: true, text: `Inga bokningar${maskin ? ' på ' + maskin : ''} ${fran} - ${till}.`, detail: 'Inga bokningar' };
    },
    async service({ maskin, modell }) {
      const m = maskin ? await machine(maskin) : null; if (maskin && !m) return none(`Det finns ingen maskin ${maskin}.`, 'Finns inte');
      const code = m ? m.model_code : ((await once('models', () => api.models.list())).find((x) => compact(x.code) === compact(modell)) || {}).code;
      if (!code) return none(`Modellen ${modell} finns inte.`, 'Ingen sådan modell');
      const [tasks, records] = await Promise.all([api.service.tasks(code), m ? api.service.records(m.id) : []]);
      if (m) return serviceText(sortDue(dueTasks(tasks, records)), interval, STATUS_LABEL);
      return tasks.length ? { ok: true, text: tasks.slice(0, 30).map((t) => `${t.task} | ${interval(t)}`).join('\n'), detail: `${tasks.length} servicepunkter` } : none('Inga servicepunkter är inlagda.');
    },
    async bestallningar(s) { return ordersText(await once('parts', () => api.parts.list()), s); },
    async losningar({ fraga, maskin, modell }) {
      const [all, fixes] = await Promise.all([machines(), once('fixes', () => api.service.fixes())]);
      const m = maskin ? all.find((x) => compact(x.number) === compact(maskin)) : null; const code = m ? m.model_code : modell ? (all.find((x) => compact(x.model_code) === compact(modell)) || {}).model_code : '';
      return fixesText(findFixes(fixes, all, { fraga, maskin: m ? m.number : '', family: code ? family([code]) : [] }));
    },
    async rakna({ fraga }) { return doCalc(fraga); },
  };

  return async (step) => {
    try { return await tools[step.verktyg](step); }
    catch (e) { logger.warn('Uppslaget', step.verktyg, 'misslyckades:', e && e.message); return none('Gick inte att läsa just nu.'); }
  };
}
