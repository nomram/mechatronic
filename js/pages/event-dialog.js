// The booking dialog, shared by the calendar and the machine page: pick type, machine, date + exact time (or whole days).
// Mechanics and admins both use it. Nothing is deleted: "Avboka" marks the booking cancelled and it stays in the log.
import { html } from '../util.js';
import { openDialog, toast, confirmDialog, icon } from '../ui.js';
import { buildEventRange, isoToStockholm, todayStockholm } from '../../modules/calendar-range.js';
import { addDays, dayInfo } from '../../modules/holidays-se.js';

const KINDS = [['rental', 'Uthyrning'], ['service', 'Service / besiktning'], ['reserved', 'Reserverad']];

/**
 * @param {{api:object, machines:{id:string,number:string,name:string}[], event?:object, machineId?:string, range?:{start:string,end:string,startTime?:string,endTime?:string}}} o
 * @returns {Promise<boolean>} true if something was saved
 */
export async function openEventDialog({ api, machines, event = null, machineId = '', range = null }) {
  let v;
  if (event) {
    const a = isoToStockholm(event.starts_at); const b = isoToStockholm(event.ends_at);
    v = { kind: event.kind, machine_id: event.machine_id, allDay: !!event.all_day, startDate: a.date, startTime: a.time,
      endDate: event.all_day ? addDays(b.date, -1) : b.date, endTime: b.time, title: event.title || '', note: event.note || '' };
  } else {
    const d = range ? range.start : todayStockholm();
    v = { kind: 'service', machine_id: machineId || (machines[0] && machines[0].id) || '', allDay: !range || !range.startTime, startDate: d, startTime: (range && range.startTime) || '08:00',
      endDate: range ? range.end : d, endTime: (range && range.endTime) || '16:00', title: '', note: '' };
  }
  const readOnlyMachine = !!event || !!machineId;
  let saved = false;

  await openDialog({
    body: html`<div class="row"><h2 class="grow">${event ? 'Ändra bokning' : 'Ny bokning'}</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      <form id="ef" class="stack" style="gap:14px">
        <div class="seg" role="group" aria-label="Typ">${KINDS.map(([k, l]) => html`<button type="button" data-act="kind" data-k="${k}" aria-pressed="${k === v.kind}">${l}</button>`)}</div>
        <label class="field"><span>Maskin</span><select name="machine_id" ${readOnlyMachine ? 'disabled' : ''}>${machines.map((m) => html`<option value="${m.id}" ${m.id === v.machine_id ? 'selected' : ''}>${m.number}${m.name ? ` - ${m.name}` : ''}</option>`)}</select></label>
        <label class="check"><input type="checkbox" name="allDay" ${v.allDay ? 'checked' : ''}> Hela dagar</label>
        <div class="row wrap">
          <label class="field grow"><span>Startdatum</span><input type="date" name="startDate" value="${v.startDate}" required></label>
          <label class="field grow" data-time><span>Starttid</span><input type="time" name="startTime" value="${v.startTime}"></label></div>
        <div class="row wrap">
          <label class="field grow"><span>Slutdatum</span><input type="date" name="endDate" value="${v.endDate}" required></label>
          <label class="field grow" data-time><span>Sluttid</span><input type="time" name="endTime" value="${v.endTime}"></label></div>
        <div id="hint" class="muted"></div>
        <label class="field"><span>Rubrik (valfritt)</span><input type="text" name="title" maxlength="120" value="${v.title}"></label>
        <label class="field"><span>Anteckning</span><textarea name="note" maxlength="2000">${v.note}</textarea></label>
        <div class="actions">${event && !event.cancelled_at ? html`<button type="button" class="btn danger" data-act="cancel" style="margin-right:auto">Avboka</button>` : ''}
          <button type="button" class="btn text" data-act="close">Stäng</button><button class="btn primary" type="submit">Spara</button></div>
      </form>`,
    on: {
      kind: (el, e, c) => { v.kind = el.dataset.k; c.dlg.querySelectorAll('[data-act="kind"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === v.kind))); },
      cancel: async (el, e, c) => {
        if (await confirmDialog({ title: 'Avboka bokningen?', text: 'Den tas inte bort - den markeras som avbokad och finns kvar i loggen.', ok: 'Avboka', danger: true })) {
          await api.events.cancel(event.id); saved = true; toast('Bokningen är avbokad'); c.close();
        }
      },
    },
    onOpen: (dlg) => {
      const f = dlg.querySelector('#ef');
      const sync = () => {
        dlg.querySelectorAll('[data-time]').forEach((x) => x.classList.toggle('hidden', f.elements.allDay.checked));
        const sd = f.elements.startDate.value; const ed = f.elements.endDate.value;
        const notes = [sd, ed].filter(Boolean).map((d) => dayInfo(d)).filter((i) => i.red || i.kind === 'eve').map((i) => `${i.iso}: ${i.name || 'söndag'}`);
        dlg.querySelector('#hint').textContent = notes.length ? `Obs: ${notes.join(' · ')}` : '';
      };
      f.addEventListener('input', sync); f.addEventListener('change', sync); sync();
    },
    onSubmit: async (form, c) => {
      const el = form.elements;
      const r = buildEventRange({ startDate: el.startDate.value, startTime: el.startTime.value, endDate: el.endDate.value, endTime: el.endTime.value, allDay: el.allDay.checked });
      const machine_id = event ? event.machine_id : (el.machine_id.value || machineId);
      if (!machine_id) throw new Error('Välj en maskin.');
      if (event) await api.events.update(event.id, { kind: v.kind, title: el.title.value, note: el.note.value, ...r });
      else await api.events.create({ machine_id, kind: v.kind, title: el.title.value, note: el.note.value, ...r });
      saved = true; toast('Bokningen är sparad'); c.close();
    },
  });
  return saved;
}
