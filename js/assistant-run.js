// Runs ONE action the assistant proposed, after the person pressed "Bekräfta" on its card. It uses the same api methods as the rest of the
// app, so it can do exactly what that person can do by hand and no more: the database rules and the audit log apply as usual. The action
// arrives already validated (modules/assistant-actions.js); here the machine / person / article it names is looked up and the work is done.
// @returns {Promise<string>} a short Swedish sentence about what happened (shown on the card); throws ApiError when it could not be done.
import { ApiError } from './api/errors.js';
import { PAGES } from '../modules/assistant-actions.js';
import { buildEventRange } from '../modules/calendar-range.js';
import { isLive } from '../modules/checklist.js';
import { confirmDialog } from './ui.js';
import { openCallWindow } from './call.js';

const enc = encodeURIComponent;
async function machineByNumber(api, number) {
  const m = (await api.machines.list()).find((x) => String(x.number).toUpperCase() === number);
  if (!m) throw new ApiError('notfound', `Det finns ingen maskin med numret ${number}.`);
  return m;
}
const KIND = { rental: 'Uthyrning', service: 'Service / besiktning', reserved: 'Reserverad' };

export async function runAction(a, ctx) {
  const { api } = ctx;
  switch (a.action) {
    case 'open_machine': { const m = await machineByNumber(api, a.number); ctx.go(`#/m/${enc(m.number)}`); return `Öppnade ${m.number}.`; }
    case 'open_page': ctx.go(PAGES[a.page]); return 'Öppnade sidan.';
    case 'search_products': ctx.go(`#/katalog?q=${enc(a.query)}`); return `Sökte efter ${a.query}.`;
    case 'call': { const m = await machineByNumber(api, a.number); openCallWindow({ api, user: ctx.user, machine: m }); return 'Samtalsfönstret är öppet.'; }

    case 'start_inspection': {
      const m = await machineByNumber(api, a.number);
      const t = (await api.inspections.templates()); const tpl = t.find((x) => x.kind === 'incoming') || t[0];
      if (!tpl) throw new ApiError('notfound', 'Det finns ingen besiktningsmall.');
      const running = (await api.inspections.list(m.id)).find((i) => i.kind === tpl.kind && isLive(i));
      const id = running ? running.id : await api.inspections.start(m.id, tpl.id);
      ctx.go(`#/m/${enc(m.number)}/besiktning/${id}`);
      return running ? `Besiktningen på ${m.number} pågår redan - öppnade den.` : `Besiktning startad på ${m.number}.`;
    }

    case 'set_location': { const m = await machineByNumber(api, a.number); await api.machines.update(m.id, { location_text: a.place }); return `${m.number} står nu: ${a.place}.`; }

    case 'book': {
      const m = await machineByNumber(api, a.number);
      const r = buildEventRange({ startDate: a.from, endDate: a.to, allDay: true });
      const taken = (await api.events.list({ from: r.starts_at, to: r.ends_at })).filter((x) => x.machine_id === m.id && !x.cancelled_at);
      if (taken.length && !(await confirmDialog({ title: `${m.number} är redan bokad`, text: taken.slice(0, 3).map((x) => `${KIND[x.kind] || x.kind}${x.title ? ' "' + x.title + '"' : ''}`).join(' · '), ok: 'Boka ändå', cancel: 'Avbryt' }))) throw new ApiError('conflict', 'Ingen bokning gjordes.');
      await api.events.create({ machine_id: m.id, kind: a.kind, title: a.title, note: '', ...r });
      return `${m.number} är bokad (${KIND[a.kind]}).`;
    }

    case 'record_service': {
      const m = await machineByNumber(api, a.number);
      const tasks = await api.service.tasks(m.model_code).catch(() => []);
      const want = a.task.toLowerCase();
      const hit = tasks.find((t) => String(t.task).toLowerCase() === want) || tasks.find((t) => want.includes(String(t.task).toLowerCase()) || String(t.task).toLowerCase().includes(want));
      await api.service.addRecord({ machine_id: m.id, task_id: hit ? hit.id : null, task: hit ? hit.task : a.task, note: a.note });
      return `Service registrerad på ${m.number}${hit ? '' : ' (som fri text)'}.`;
    }

    case 'send_message': {
      const people = await api.messages.people();
      const q = a.to.toLowerCase();
      const all = /^(alla|all)$/.test(q);
      const hits = all ? [] : people.filter((p) => String(p.name).toLowerCase() === q || String(p.name).toLowerCase().startsWith(q));
      if (!all && hits.length !== 1) throw new ApiError('invalid', hits.length ? `Flera personer heter "${a.to}" - skriv hela namnet.` : `Jag hittar ingen som heter "${a.to}".`);
      await api.messages.send(all ? null : hits[0].id, a.body);
      return all ? 'Meddelandet är skickat till alla.' : `Meddelandet är skickat till ${hits[0].name}.`;
    }

    case 'order_parts': {
      const m = await machineByNumber(api, a.number);
      let n = 0;
      for (const it of a.items) {
        const found = await api.products.search(it.part).catch(() => ({ exact: [] }));
        const p = found.exact.find((x) => x.part_number.toLowerCase().replace(/[^a-z0-9]/g, '') === it.part.toLowerCase().replace(/[^a-z0-9]/g, '')) || found.exact[0];
        await api.parts.request({ machine_id: m.id, product_id: p ? p.id : null, part_number: p ? p.part_number : it.part, name: p ? (p.name_sv || p.name_en || it.part) : it.part, qty: it.qty, note: a.note });
        n++;
      }
      return `${n} ${n === 1 ? 'rad' : 'rader'} i beställningslistan. Skicka den till lagret från Beställningar.`;
    }
    default: throw new ApiError('invalid', 'Den handlingen kan jag inte göra.');
  }
}
