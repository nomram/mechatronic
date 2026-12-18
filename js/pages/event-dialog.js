// The booking dialog, shared by the calendar and the machine page: pick type, machine, date + exact time (or whole days).
// Mechanics and admins both use it. "Ta bort bokningen" takes it out of the calendar; the row itself is kept (marked cancelled) so the log stays whole.
import { html } from '../util.js';
import { openDialog, toast, confirmDialog, icon } from '../ui.js';
import { buildEventRange, formatRange, isoToStockholm, todayStockholm, stockholmToIso } from '../../modules/calendar-range.js';
import { addDays, dayInfo } from '../../modules/holidays-se.js';
import { createRangePicker } from '../range-picker.js';
import { weekEnd, weekStart } from '../../modules/range-pick.js';

const KINDS = [['rental', 'Uthyrning'], ['service', 'Service / besiktning'], ['reserved', 'Reserverad']];

/**
 * (kind presets the type: 'rental' | 'service' | 'reserved')
 * @param {{api:object, machines:{id:string,number:string,name:string}[], event?:object, machineId?:string, range?:{start:string,end:string,startTime?:string,endTime?:string}}} o
 * @returns {Promise<boolean>} true if something was saved
 */
export async function openEventDialog({ api, machines, event = null, machineId = '', range = null, kind = '' }) {
  let v;
  if (event) {
    const a = isoToStockholm(event.starts_at); const b = isoToStockholm(event.ends_at);
    v = { kind: event.kind, machine_id: event.machine_id, allDay: !!event.all_day, startDate: a.date, startTime: a.time,
      endDate: event.all_day ? addDays(b.date, -1) : b.date, endTime: b.time, title: event.title || '', note: event.note || '' };
  } else {
    const d = range ? range.start : todayStockholm();
    v = { kind: kind || 'service', machine_id: machineId || (machines[0] && machines[0].id) || '', allDay: !range || !range.startTime, startDate: d, startTime: (range && range.startTime) || '08:00',
      endDate: range ? range.end : d, endTime: (range && range.endTime) || '16:00', title: '', note: '' };
  }
  let mode = !event && range && range.weeks ? 'weeks' : 'days';
  if (mode === 'weeks') { v.startDate = weekStart(v.startDate); v.endDate = weekEnd(v.endDate); v.allDay = true; }
  const readOnlyMachine = !!event || !!machineId;
  let machineEvents = [];
  let saved = false;

  await openDialog({
    wide: true,
    body: html`<div class="row"><h2 class="grow">${event ? 'Ändra bokning' : 'Ny bokning'}</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      <form id="ef" class="stack" style="gap:14px">
        <div class="seg" role="group" aria-label="Typ">${KINDS.map(([k, l]) => html`<button type="button" data-act="kind" data-k="${k}" aria-pressed="${k === v.kind}">${l}</button>`)}</div>
        <label class="field"><span>Maskin</span><select name="machine_id" ${readOnlyMachine ? 'disabled' : ''}>${machines.map((m) => html`<option value="${m.id}" ${m.id === v.machine_id ? 'selected' : ''}>${m.number}${m.name ? ` - ${m.name}` : ''}</option>`)}</select></label>
        <div class="row wrap" style="gap:10px"><span class="muted">Boka</span><div class="seg" role="group" aria-label="Period"><button type="button" data-act="mode" data-m="days" aria-pressed="${mode === 'days'}">Dagar</button><button type="button" data-act="mode" data-m="weeks" aria-pressed="${mode === 'weeks'}">Veckor</button></div><span class="muted" id="modehint"></span></div>
        <div id="rpbox"></div>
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
        <div class="actions">${event && !event.cancelled_at ? html`<button type="button" class="btn danger" data-act="cancel" style="margin-right:auto">${icon('trash', 18)} Ta bort bokningen</button>` : ''}
          <button type="button" class="btn text" data-act="close">Stäng</button><button class="btn primary" type="submit">Spara</button></div>
      </form>`,
    on: {
      mode: (el, e, c) => { mode = el.dataset.m; c.dlg.querySelectorAll('[data-act="mode"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === mode))); c.dlg.__setMode(mode); },
      kind: (el, e, c) => { v.kind = el.dataset.k; c.dlg.querySelectorAll('[data-act="kind"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === v.kind))); },
      cancel: async (el, e, c) => {
        if (await confirmDialog({ title: 'Ta bort bokningen?', text: 'Den försvinner från kalendern. Raden finns kvar i loggen som avbokad.', ok: 'Ta bort', danger: true })) {
          await api.events.cancel(event.id); saved = true; toast('Bokningen är borttagen'); c.close();
        }
      },
    },
    onOpen: (dlg) => {
      const f = dlg.querySelector('#ef');
      const machineNow = () => (event ? event.machine_id : (f.elements.machine_id.value || machineId));
      const picker = createRangePicker({
        start: v.startDate, end: v.endDate, mode, ignoreId: event ? event.id : null,
        events: () => machineEvents.filter((e) => e.machine_id === machineNow()),
        onChange: (r) => { f.elements.startDate.value = r.start; f.elements.endDate.value = r.end; sync(); },
      });
      dlg.querySelector('#rpbox').appendChild(picker.el);
      // the dates can also be typed; the picker follows
      const ISO = /^\d{4}-\d{2}-\d{2}$/;
      const fromInputs = () => { const s = f.elements.startDate.value; const e2 = f.elements.endDate.value; if (ISO.test(s) && ISO.test(e2) && e2 >= s) picker.setRange(s, e2); };
      f.elements.startDate.addEventListener('change', fromInputs); f.elements.endDate.addEventListener('change', fromInputs);
      f.elements.machine_id.addEventListener('change', () => picker.refresh());
      // switching to weeks: whole weeks, Monday to Sunday, always whole days - Saturday and Sunday come with them
      dlg.__setMode = (m) => { picker.setMode(m); sync(); };
      // the machine's other bookings (shown in the picker so you can see what is taken); a failure here only means no markings
      const today = todayStockholm();
      Promise.resolve(api.events.list({ from: stockholmToIso(addDays(today, -62), '00:00'), to: stockholmToIso(addDays(today, 500), '00:00') })).then((l) => { machineEvents = Array.isArray(l) ? l : []; picker.refresh(); }).catch(() => {});
      const sync = () => {
        const wk = mode === 'weeks';
        if (wk) f.elements.allDay.checked = true;
        f.elements.allDay.disabled = wk;
        dlg.querySelector('#modehint').textContent = wk ? 'hela veckor, måndag-söndag' : '';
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
      // already taken at that time: it can still be booked (a service visit during a rental is real), but only after a yes
      const moved = !event || r.starts_at !== event.starts_at || r.ends_at !== event.ends_at;
      const taken = moved ? (await api.events.list({ from: r.starts_at, to: r.ends_at })).filter((x) => x.machine_id === machine_id && !x.cancelled_at && (!event || x.id !== event.id)) : [];
      if (taken.length && !await confirmDialog({ title: 'Maskinen är redan bokad', text: taken.slice(0, 3).map((x) => `${KINDS.find((k) => k[0] === x.kind)[1]}${x.title ? ' "' + x.title + '"' : ''}: ${formatRange(x)}`).join(' · '), ok: 'Boka ändå', cancel: 'Ändra datum', danger: true })) return;
      if (event) await api.events.update(event.id, { kind: v.kind, title: el.title.value, note: el.note.value, ...r });
      else await api.events.create({ machine_id, kind: v.kind, title: el.title.value, note: el.note.value, ...r });
      saved = true; toast('Bokningen är sparad'); c.close();
    },
  });
  return saved;
}
