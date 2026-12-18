// The booking dialog, shared by the calendar and the machine page: pick type, machine, date + exact time (or whole days).
// Mechanics and admins both use it. "Ta bort bokningen" takes it out of the calendar; the row itself is kept (marked cancelled) so the log stays whole.
import { html } from '../util.js';
import { openDialog, toast, confirmDialog, icon } from '../ui.js';
import { buildEventRange, formatRange, isoToStockholm, todayStockholm, stockholmToIso } from '../../modules/calendar-range.js';
import { addDays, dayInfo } from '../../modules/holidays-se.js';
import { createRangePicker } from '../range-picker.js';
import { weekEnd, weekStart } from '../../modules/range-pick.js';
import { describeHistory, changeLines } from '../../modules/event-history.js';
import { describeRange, rentalDays, freeDayList } from '../../modules/range-pick.js';

const KINDS = [['rental', 'Uthyrning'], ['service', 'Service / besiktning'], ['reserved', 'Reserverad']];
const KIND_ICON = { rental: 'key', service: 'wrench', reserved: 'bookmark' };
const countHolidaysPref = () => { try { return localStorage.getItem('mp_count_holidays') === '1'; } catch { return false; } };

/**
 * (kind presets the type: 'rental' | 'service' | 'reserved')
 * @param {{api:object, machines:{id:string,number:string,name:string}[], event?:object, machineId?:string, range?:{start:string,end:string,startTime?:string,endTime?:string}}} o
 * @returns {Promise<boolean>} true if something was saved
 */
const minute = (iso) => Math.floor(new Date(iso).getTime() / 60000);       // the form knows minutes, not seconds: a booking is only 'moved' when its minute changes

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
  const readOnlyMachine = !event && !!machineId;               // an existing booking can be moved to another machine
  let machineEvents = [];
  let saved = false;

  await openDialog({
    wide: true,
    body: html`<div class="row"><h2 class="grow">${icon('calendar', 22)} ${event ? 'Ändra bokning' : 'Ny bokning'}</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      ${event ? html`<div class="muted ev-sum">${icon(KIND_ICON[event.kind] || 'calendar', 16)} ${KINDS.find((k) => k[0] === event.kind)[1]} · ${(machines.find((m) => m.id === event.machine_id) || {}).number || event.machine_number || ''} · ${formatRange(event)}${event.cancelled_at ? ' · borttagen' : ''}</div>` : ''}
      <form id="ef" class="stack" style="gap:14px">
        <div class="seg kinds" role="group" aria-label="Typ">${KINDS.map(([k, l]) => html`<button type="button" data-act="kind" data-k="${k}" aria-pressed="${k === v.kind}">${icon(KIND_ICON[k], 18)}<span>${l}</span></button>`)}</div>
        <label class="field"><span>${icon('machine', 16)} Maskin</span><select name="machine_id" ${readOnlyMachine ? 'disabled' : ''}>${machines.map((m) => html`<option value="${m.id}" ${m.id === v.machine_id ? 'selected' : ''}>${m.number}${m.name ? ` - ${m.name}` : ''}</option>`)}</select></label>
        <div class="row wrap" style="gap:10px"><span class="muted">${icon('calendar', 16)} Boka</span><div class="seg" role="group" aria-label="Period"><button type="button" data-act="mode" data-m="days" aria-pressed="${mode === 'days'}">Dagar</button><button type="button" data-act="mode" data-m="weeks" aria-pressed="${mode === 'weeks'}">Veckor</button></div><span class="muted" id="modehint"></span></div>
        <div id="rpbox"></div>
        <div class="days-row"><button type="button" class="days-sum" data-act="calc" aria-expanded="false" aria-controls="calc" title="Visa hur det räknas"><b id="days-main"></b><i id="days-rest"></i></button>
          <label class="check"><input type="checkbox" name="allDay" ${v.allDay ? 'checked' : ''}> Hela dagar</label></div>
        <div id="calc" class="calc hidden" role="region" aria-label="Så räknas dagarna"></div>
        <div class="dt-grid">
          <label class="field"><span>Startdatum</span><input type="date" name="startDate" value="${v.startDate}" required></label>
          <label class="field" data-time><span>Starttid</span><input type="time" name="startTime" value="${v.startTime}"></label>
          <label class="field"><span>Slutdatum</span><input type="date" name="endDate" value="${v.endDate}" required></label>
          <label class="field" data-time><span>Sluttid</span><input type="time" name="endTime" value="${v.endTime}"></label></div>
        <div id="hint" class="muted"></div>
        ${event ? html`<div id="diff" class="banner hidden" role="status" aria-live="polite"></div>` : ''}
        <label class="field"><span>Rubrik (valfritt)</span><input type="text" name="title" maxlength="120" value="${v.title}"></label>
        <label class="field"><span>Anteckning</span><textarea name="note" maxlength="2000">${v.note}</textarea></label>
        <div class="actions">${event && !event.cancelled_at ? html`<button type="button" class="btn danger" data-act="cancel" style="margin-right:auto">${icon('trash', 18)} Ta bort bokningen</button>` : ''}
          <button type="button" class="btn text" data-act="close">Stäng</button><button class="btn primary" type="submit">${event ? 'Spara ändringar' : 'Spara'}</button></div>
      </form>
      ${event ? html`<div class="art-sec apart"><h3>Ändringshistorik</h3><div id="hist" class="stack" style="gap:10px"><div class="muted">Läser…</div></div><div class="muted small">Varje ändring sparas med namn och tid och går inte att ta bort.</div></div>` : ''}`,
    on: {
      mode: (el, e, c) => { mode = el.dataset.m; c.dlg.querySelectorAll('[data-act="mode"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === mode))); c.dlg.__setMode(mode); },
      kind: (el, e, c) => { v.kind = el.dataset.k; c.dlg.querySelectorAll('[data-act="kind"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === v.kind))); },
      calc: (el, e, c) => { const box = c.dlg.querySelector('#calc'); const open = box.classList.toggle('hidden') === false; el.setAttribute('aria-expanded', String(open)); },
      holi: (el, e, c) => { try { localStorage.setItem('mp_count_holidays', countHolidaysPref() ? '0' : '1'); } catch { /* not remembered */ } c.dlg.__days(); },
      cancel: async (el, e, c) => {
        if (await confirmDialog({ title: 'Ta bort bokningen?', text: 'Den försvinner från kalendern. Raden finns kvar i loggen som avbokad.', ok: 'Ta bort', danger: true })) {
          await api.events.cancel(event.id); saved = true; toast('Bokningen är borttagen'); c.close();
        }
      },
    },
    onOpen: (dlg) => {
      const f = dlg.querySelector('#ef');
      const machineNow = () => (f.elements.machine_id.value || (event && event.machine_id) || machineId);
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
      // what this save would change, shown before saving: "Slut: 5 mar → 7 mar"
      const showDiff = () => {
        const box = dlg.querySelector('#diff'); if (!box || !event) return;
        let r; try { r = buildEventRange({ startDate: f.elements.startDate.value, startTime: f.elements.startTime.value, endDate: f.elements.endDate.value, endTime: f.elements.endTime.value, allDay: f.elements.allDay.checked }); } catch { box.classList.add('hidden'); return; }
        const num = (id) => (machines.find((m) => m.id === id) || {}).number || '?';
        const changes = {};
        const nowMachine = f.elements.machine_id.value || event.machine_id;
        if (nowMachine !== event.machine_id) changes.machine_id = { from: num(event.machine_id), to: num(nowMachine) };
        if (v.kind !== event.kind) changes.kind = { from: event.kind, to: v.kind };
        if (minute(r.starts_at) !== minute(event.starts_at)) changes.starts_at = { from: event.starts_at, to: r.starts_at };
        if (minute(r.ends_at) !== minute(event.ends_at)) changes.ends_at = { from: event.ends_at, to: r.ends_at };
        if (!!r.all_day !== !!event.all_day) changes.all_day = { from: !!event.all_day, to: !!r.all_day };
        if (f.elements.title.value.trim() !== (event.title || '').trim()) changes.title = { from: event.title || '', to: f.elements.title.value.trim() };
        if (f.elements.note.value.trim() !== (event.note || '').trim()) changes.note = { from: event.note || '', to: f.elements.note.value.trim() };
        const lines = changeLines({ action: 'update', details: { changes } }, { allDay: !!r.all_day });
        box.classList.toggle('hidden', !lines.length);
        box.replaceChildren(); if (!lines.length) return;
        const b = document.createElement('b'); b.textContent = 'Du ändrar:'; const ul = document.createElement('ul'); ul.style.cssText = 'margin:4px 0 0;padding-left:18px';
        for (const t of lines) { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); }
        box.append(b, ul);
      };
      // the number of days: the result first in bold, the rest in italics; a click shows how it is counted
      const daysText = () => {
        const s = f.elements.startDate.value, e2 = f.elements.endDate.value;
        const main = dlg.querySelector('#days-main'), rest = dlg.querySelector('#days-rest'), calc = dlg.querySelector('#calc');
        if (!ISO.test(s) || !ISO.test(e2) || e2 < s) { main.textContent = ''; rest.textContent = ''; calc.replaceChildren(); return; }
        const count = countHolidaysPref(); const rd = rentalDays(s, e2, { countHolidays: count }); const d = describeRange(s, e2);
        const dag = (n) => `${n} ${n === 1 ? 'dag' : 'dagar'}`; const hyr = (n) => `${n} ${n === 1 ? 'hyresdag' : 'hyresdagar'}`;
        const bits = [];
        if (rd.freeDays && !count) bits.push(`${dag(rd.days)} totalt`); 
        if (rd.freeDays && count) bits.push('helgdagar räknas med');
        if (d.weeks) bits.push(`${d.weeks} ${d.weeks === 1 ? 'vecka' : 'veckor'}`);
        bits.push(d.weekLabel);
        main.textContent = rd.freeDays ? hyr(rd.rentDays) : dag(rd.days);
        rest.textContent = ' · ' + bits.join(' · ');
        // the calculation (built with DOM calls: the names of holidays are never put in as markup)
        calc.replaceChildren();
        const line = (text, strong) => { const p = document.createElement('div'); if (strong) { const b = document.createElement('b'); b.textContent = text; p.appendChild(b); } else p.textContent = text; calc.appendChild(p); return p; };
        line(`${dag(rd.days)}: ${d.span}`);
        if (rd.freeDays) {
          const free = freeDayList(s, e2);
          line(count ? `Helg- och röda dagar (${free.length}) räknas med, så inget dras av.` : `− ${free.length} helg- och röda dagar:`);
          const ul = document.createElement('ul'); ul.style.cssText = 'margin:2px 0 4px;padding-left:18px'; for (const x of free.slice(0, 40)) { const li = document.createElement('li'); li.textContent = x.text; ul.appendChild(li); } calc.appendChild(ul);
          line(`= ${hyr(rd.rentDays)}`, true);
          const b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.dataset.act = 'holi'; b.setAttribute('aria-pressed', String(count)); b.textContent = 'Räkna med helgdagar'; calc.appendChild(b);
        } else line('Inga helg- eller röda dagar i perioden.');
      };
      dlg.__days = daysText;
      const sync = () => {
        const wk = mode === 'weeks';
        if (wk) f.elements.allDay.checked = true;
        f.elements.allDay.disabled = wk;
        dlg.querySelector('#modehint').textContent = wk ? 'hela veckor, måndag-söndag' : '';
        dlg.querySelectorAll('[data-time]').forEach((x) => x.classList.toggle('hidden', f.elements.allDay.checked));
        const sd = f.elements.startDate.value; const ed = f.elements.endDate.value;
        const notes = [sd, ed].filter(Boolean).map((d) => dayInfo(d)).filter((i) => i.red || i.kind === 'eve').map((i) => `${i.iso}: ${i.name || 'söndag'}`);
        dlg.querySelector('#hint').textContent = notes.length ? `Obs: ${notes.join(' · ')}` : '';
        daysText();
        showDiff();
      };
      f.addEventListener('input', sync); f.addEventListener('change', sync); sync();
      // who changed this booking, when, and from what to what
      if (event) {
        const hist = dlg.querySelector('#hist');
        Promise.resolve(api.events.history(event.id)).then((rows) => {
          const items = describeHistory(rows, { allDay: !!event.all_day });
          hist.replaceChildren();
          if (!items.length) { const m = document.createElement('div'); m.className = 'muted'; m.textContent = 'Inga ändringar är sparade än.'; hist.appendChild(m); return; }
          for (const it of items) {
            const box = document.createElement('div'); box.className = 'hist-item';
            const head = document.createElement('div'); const who = document.createElement('b'); who.textContent = it.who; const when = document.createElement('span'); when.className = 'muted'; when.textContent = ' · ' + it.when; head.append(who, when);
            const ul = document.createElement('ul'); ul.style.cssText = 'margin:2px 0 0;padding-left:18px';
            for (const t of it.lines) { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); }
            box.append(head, ul); hist.appendChild(box);
          }
        }).catch(() => { hist.textContent = 'Historiken kunde inte läsas just nu.'; });
      }
    },
    onSubmit: async (form, c) => {
      const el = form.elements;
      const r = buildEventRange({ startDate: el.startDate.value, startTime: el.startTime.value, endDate: el.endDate.value, endTime: el.endTime.value, allDay: el.allDay.checked });
      const machine_id = el.machine_id.value || (event && event.machine_id) || machineId;
      if (!machine_id) throw new Error('Välj en maskin.');
      // already taken at that time: it can still be booked (a service visit during a rental is real), but only after a yes
      const moved = !event || minute(r.starts_at) !== minute(event.starts_at) || minute(r.ends_at) !== minute(event.ends_at);
      const taken = moved ? (await api.events.list({ from: r.starts_at, to: r.ends_at })).filter((x) => x.machine_id === machine_id && !x.cancelled_at && (!event || x.id !== event.id)) : [];
      if (taken.length && !await confirmDialog({ title: 'Maskinen är redan bokad', text: taken.slice(0, 3).map((x) => `${KINDS.find((k) => k[0] === x.kind)[1]}${x.title ? ' "' + x.title + '"' : ''}: ${formatRange(x)}`).join(' · '), ok: 'Boka ändå', cancel: 'Ändra datum', danger: true })) return;
      // only what really changed is sent, so the history shows exactly that (an untouched time keeps its seconds)
      if (event) {
        const patch = { kind: v.kind, title: el.title.value, note: el.note.value, all_day: r.all_day };
        if (minute(r.starts_at) !== minute(event.starts_at)) patch.starts_at = r.starts_at;
        if (minute(r.ends_at) !== minute(event.ends_at)) patch.ends_at = r.ends_at;
        if (machine_id !== event.machine_id) patch.machine_id = machine_id;
        await api.events.update(event.id, patch);
      }
      else await api.events.create({ machine_id, kind: v.kind, title: el.title.value, note: el.note.value, ...r });
      saved = true; toast('Bokningen är sparad'); c.close();
    },
  });
  return saved;
}
