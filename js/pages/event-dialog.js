// The booking dialog, shared by the calendar and the machine page: pick type, machine, date + exact time (or whole days).
// Mechanics and admins both use it. "Ta bort bokningen" takes it out of the calendar; the row itself is kept (marked cancelled) so the log stays whole.
import { locked } from '../../modules/equipment.js';
import { html, modelPic } from '../util.js';
import { openDialog, toast, confirmDialog, icon } from '../ui.js';
import { buildEventRange, checkBookingDates, formatRange, isoToStockholm, todayStockholm, stockholmToIso } from '../../modules/calendar-range.js';
import { addDays, dayInfo } from '../../modules/holidays-se.js';
import { createRangePicker } from '../range-picker.js';
import { daysBetween, weekEnd, weekStart } from '../../modules/range-pick.js';
import { describeHistory, changeLines } from '../../modules/event-history.js';
import { describeRange, rentalDays, freeDayList } from '../../modules/range-pick.js';
import { optionsOf, takenBy, freeUnit, bookingPlan, groupMates } from '../../modules/booking-extras.js';
import { LENGTHS, usualDays, firstFree, mountedGear, sameModelFree, titlesOf } from '../../modules/booking-defaults.js';
import { customerPeriods } from '../../modules/customer-state.js';
import { prettyDate } from '../../modules/calendar-range.js';
import { DRILL_HOST, DRILL_UNITS, DRILL_PREFIX, drillChoice } from '../../modules/drill-units.js';
import { drillFields, wireDrill } from '../drill-fields.js';

const KINDS = [['rental', 'Uthyrning'], ['service', 'Service / besiktning'], ['reserved', 'Reserverad']];
const KIND_ICON = { rental: 'key', service: 'wrench', reserved: 'bookmark' };
const KIND_WORD = { rental: 'Uthyrning', service: 'Service', reserved: 'Reserverad' };
const LAST_KIND = 'mp_last_kind';                   // rental or reserved, whichever was used last: what "Ny bokning" starts with
const lastKind = () => { try { return localStorage.getItem(LAST_KIND) === 'reserved' ? 'reserved' : 'rental'; } catch { return 'rental'; } };
const countHolidaysPref = () => { try { return localStorage.getItem('mp_count_holidays') === '1'; } catch { return false; } };

/**
 * (kind presets the type: 'rental' | 'service' | 'reserved')
 * @param {{api:object, machines:{id:string,number:string,name:string}[], event?:object, machineId?:string, range?:{start:string,end:string,startTime?:string,endTime?:string}}} o
 * @returns {Promise<boolean>} true if something was saved
 */
const minute = (iso) => Math.floor(new Date(iso).getTime() / 60000);       // the form knows minutes, not seconds: a booking is only 'moved' when its minute changes

export async function openEventDialog({ api, machines, event = null, machineId = '', range = null, kind = '', withItems = [], withUnit = '' }) {
  let v;
  if (event) {
    const a = isoToStockholm(event.starts_at); const b = isoToStockholm(event.ends_at);
    v = { kind: event.kind, machine_id: event.machine_id, allDay: !!event.all_day, startDate: a.date, startTime: a.time,
      endDate: event.all_day ? addDays(b.date, -1) : b.date, endTime: b.time, title: event.title || '', note: event.note || '' };
  } else {
    const d = range ? range.start : todayStockholm();
    // no machine is guessed: a booking on the wrong one is worse than one press more
    v = { kind: kind || lastKind(), machine_id: machineId || '', allDay: !range || !range.startTime, startDate: d, startTime: (range && range.startTime) || '08:00',
      endDate: range ? range.end : d, endTime: (range && range.endTime) || '16:00', title: '', note: '' };
  }
  let mode = !event && range && range.weeks ? 'weeks' : 'days';
  if (mode === 'weeks') { v.startDate = weekStart(v.startDate); v.endDate = weekEnd(v.endDate); v.allDay = true; }
  // a booking that ended over a day ago is the administrator's to change (calendar_events_past_guard): others may read it
  const me = api.auth && api.auth.user ? api.auth.user() : null;
  const ended = (x) => !!me && me.role !== 'admin' && Date.parse(x.ends_at) < Date.now() - 86400000;
  const pastLocked = !!event && ended(event);
  let touched = !!event || !!range;                            // the dates were chosen by a person: then nothing here moves them
  let len = usualDays(v.kind); let lenChosen = false;
  let choosing = !v.machine_id; let loaded = false; let failed = false;            // the list of machines is open; the bookings have been read
  machines = machines.filter((m) => !locked(m) || (event && event.machine_id === m.id));      // built on another machine: it goes with that one
  let machineEvents = [];
  let saved = false;
  // what is booked together with this machine: the model's choices ("Med vågcell"), pieces of equipment it can be booked with (DPV-H ...), and anything else you add
  const pick = { choice: {}, items: new Set(), extras: [], drill: null, itemsTouched: false, extrasTouched: false };
  // a new rental or reservation of the MR C 30 asks which rotary head or drifter goes with it
  const isDrill = (code) => DRILL_UNITS.some((d) => d.model === code);
  const asksDrill = (m) => !event && !!m && m.model_code === DRILL_HOST && v.kind !== 'service' && machines.some((x) => isDrill(x.model_code) && !x.archived_at);
  const mountedOn = (m) => (machines.find((x) => x.host_id === m.id && isDrill(x.model_code) && !x.archived_at) || {}).model_code || '';
  if (!event) for (const c of withItems) pick.items.add(String(c).toUpperCase());          // started from a piece of equipment: it is ticked from the start
  const machineOf = (id) => machines.find((m) => m.id === id) || null;

  await openDialog({
    wide: true,
    body: html`<div class="row"><h2 class="grow">${icon('calendar', 22)} ${event ? 'Ändra bokning' : 'Ny bokning'}</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      ${event ? html`<div class="muted ev-sum">${icon(KIND_ICON[event.kind] || 'calendar', 16)} ${KINDS.find((k) => k[0] === event.kind)[1]} · ${(machines.find((m) => m.id === event.machine_id) || {}).number || event.machine_number || ''} · ${formatRange(event)}${event.cancelled_at ? ' · borttagen' : ''}</div>` : ''}
      ${pastLocked ? html`<div class="banner" role="status">Bokningen är avslutad. Bara en administratör kan ändra den.</div>` : ''}
      <form id="ef" class="stack" style="gap:14px">
        <div class="seg kinds" role="group" aria-label="Typ">${KINDS.map(([k, l]) => html`<button type="button" data-act="kind" data-k="${k}" aria-pressed="${k === v.kind}" ${k === v.kind ? 'autofocus' : ''}>${icon(KIND_ICON[k], 18)}<span>${l}</span></button>`)}</div>
        <input type="hidden" name="machine_id" value="${v.machine_id}"><div id="mpick"></div>
        <div id="mopts" class="stack" style="gap:10px"></div>
        <div class="row wrap lens" role="group" aria-label="Hur länge?">${LENGTHS.map(([n, l]) => html`<button type="button" class="chip" data-act="len" data-n="${n}" aria-pressed="false">${l}</button>`)}<span class="muted small" id="why"></span></div>
        <div id="rpbox"></div>
        <div id="fix" class="row wrap hidden" style="gap:8px"></div>
        <div class="days-row"><button type="button" class="days-sum" data-act="calc" aria-expanded="false" aria-controls="calc" title="Visa hur det räknas"><b id="days-main"></b><i id="days-rest"></i></button>
          <span id="hint" class="muted days-hint"></span></div>
        <div id="calc" class="calc hidden" role="region" aria-label="Så räknas dagarna"></div>
        <details class="more-opts" ${v.allDay ? '' : 'open'}><summary>Klockslag, hela veckor eller skriv datum</summary><div class="stack" style="gap:12px">
        <div class="row wrap" style="gap:10px"><div class="seg" role="group" aria-label="Period"><button type="button" data-act="mode" data-m="days" aria-pressed="${mode === 'days'}">Dagar</button><button type="button" data-act="mode" data-m="weeks" aria-pressed="${mode === 'weeks'}">Veckor</button></div><span class="muted" id="modehint"></span>
          <label class="check"><input type="checkbox" name="allDay" ${v.allDay ? 'checked' : ''}> Hela dagar</label></div>
        <div class="dt-grid">
          <label class="field"><span>Startdatum</span><input type="date" name="startDate" value="${v.startDate}" min="2020-01-01" max="${Number(todayStockholm().slice(0, 4)) + 5}-12-31"></label>
          <label class="field" data-time><span>Starttid</span><input type="time" name="startTime" value="${v.startTime}"></label>
          <label class="field"><span>Slutdatum</span><input type="date" name="endDate" value="${v.endDate}" min="2020-01-01" max="${Number(todayStockholm().slice(0, 4)) + 5}-12-31"></label>
          <label class="field" data-time><span>Sluttid</span><input type="time" name="endTime" value="${v.endTime}"></label></div></div></details>
        ${event ? html`<div id="diff" class="banner hidden" role="status" aria-live="polite"></div>` : ''}
        ${event ? html`<div id="grp" class="stack hidden" style="gap:8px"></div>` : html`<div class="stack" style="gap:8px"><div id="extras" class="stack" style="gap:8px"></div><div><button type="button" class="btn" data-act="addextra">${icon('add', 18)} Lägg till maskin eller utrustning</button></div></div>`}
        <label class="field"><span>Kund eller jobb (valfritt)</span><input type="text" name="title" maxlength="120" value="${v.title}" list="ev-titles" autocomplete="off"></label><datalist id="ev-titles"></datalist>
        <details class="more-opts" ${v.note ? 'open' : ''}><summary>Anteckning</summary><label class="field"><span class="sr">Anteckning</span><textarea name="note" maxlength="2000">${v.note}</textarea></label></details>
        <div class="actions"><div id="sumline" class="sumline" aria-live="polite"></div>${event && !event.cancelled_at && !pastLocked ? html`<button type="button" class="btn danger" data-act="cancel" style="margin-right:auto">${icon('trash', 18)} Ta bort bokningen</button>` : ''}
          <button type="button" class="btn text" data-act="close">Stäng</button>${pastLocked ? '' : html`<button class="btn primary" type="submit">${event ? 'Spara ändringar' : 'Boka'}</button>`}</div>
      </form>
      ${event ? html`<div class="art-sec apart"><h3>Ändringshistorik</h3><div id="hist" class="stack" style="gap:10px"><div class="muted">Läser…</div></div><div class="muted small">Varje ändring sparas med namn och tid och går inte att ta bort.</div></div>` : ''}`,
    on: {
      mode: (el, e, c) => { mode = el.dataset.m; c.dlg.querySelectorAll('[data-act="mode"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === mode))); c.dlg.__setMode(mode); },
      kind: (el, e, c) => { v.kind = el.dataset.k; c.dlg.querySelectorAll('[data-act="kind"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === v.kind))); if (!lenChosen) len = usualDays(v.kind); c.dlg.__suggest(); c.dlg.__sync(); },
      len: (el, e, c) => { len = Number(el.dataset.n); lenChosen = true; c.dlg.__length(); },
      mopen: (el, e, c) => { choosing = !choosing; c.dlg.__machines(); },
      mset: (el, e, c) => c.dlg.__choose(el.dataset.id),
      moveto: (el, e, c) => { touched = true; c.dlg.__range(el.dataset.s, el.dataset.e); },
      calc: (el, e, c) => { const box = c.dlg.querySelector('#calc'); const open = box.classList.toggle('hidden') === false; el.setAttribute('aria-expanded', String(open)); },
      holi: (el, e, c) => { try { localStorage.setItem('mp_count_holidays', countHolidaysPref() ? '0' : '1'); } catch { /* not remembered */ } c.dlg.__days(); },
      addextra: (el, e, c) => { const main = (c.dlg.querySelector('#ef').elements.machine_id.value) || machineId; const used = new Set([main, ...pick.extras]);
        const next = c.dlg.__nextExtra(used); if (!next) { toast('Det finns inga fler maskiner att lägga till'); return; } pick.extrasTouched = true; pick.extras.push(next.id); c.dlg.__extras(); },
      rmextra: (el, e, c) => { pick.extrasTouched = true; pick.extras.splice(Number(el.dataset.i), 1); c.dlg.__extras(); },
      cancelall: async (el, e, c) => {
        const mates = groupMates(machineEvents, event);
        if (await confirmDialog({ title: `Ta bort hela bokningen (${mates.length + 1} st)?`, text: [event, ...mates].map((x) => x.machine_number || (machineOf(x.machine_id) || {}).number).join(', ') + ' tas bort från kalendern. Raderna finns kvar i loggen som avbokade.', ok: 'Ta bort alla', danger: true })) {
          if (mates.some(ended)) { toast('En del av bokningen är redan avslutad. Bara en administratör kan ta bort hela.', { error: true }); return; }      // before anything is cancelled: all or nothing
          for (const x of [event, ...mates]) await api.events.cancel(x.id);
          saved = true; toast('Bokningen är borttagen'); c.close();
        }
      },
      cancel: async (el, e, c) => {
        if (await confirmDialog({ title: 'Ta bort bokningen?', text: 'Den försvinner från kalendern. Raden finns kvar i loggen som avbokad.', ok: 'Ta bort', danger: true })) {
          await api.events.cancel(event.id); saved = true; toast('Bokningen är borttagen'); c.close();
        }
      },
    },
    onOpen: (dlg) => {
      const f = dlg.querySelector('#ef');
      if (pastLocked) for (const part of f.children) if (!part.classList.contains('actions')) { part.inert = true; part.style.opacity = '.65'; }      // to read, not to change
      const machineNow = () => (f.elements.machine_id.value || (event && event.machine_id) || machineId);
      const picker = createRangePicker({
        start: v.startDate, end: v.endDate, mode, ignoreId: event ? event.id : null,
        events: () => machineEvents.filter((e) => e.machine_id === machineNow()),
        onChange: (r) => { touched = true; f.elements.startDate.value = r.start; f.elements.endDate.value = r.end; sync(); },
      });
      dlg.querySelector('#rpbox').appendChild(picker.el);
      // the dates can also be typed; the picker follows
      const ISO = /^\d{4}-\d{2}-\d{2}$/;
      const fromInputs = () => { const s = f.elements.startDate.value; const e2 = f.elements.endDate.value; touched = true; if (ISO.test(s) && ISO.test(e2) && e2 >= s && s >= '2020-01-01') picker.setRange(s, e2); };      // not while the year is half typed
      const setRange = (s, e2) => { picker.setRange(s, e2); const r = picker.range; f.elements.startDate.value = r.start; f.elements.endDate.value = r.end; sync(); };
      dlg.__range = setRange;
      // the machine and what sits on it have to be free together. After a rental come the days when it is checked, so a new rental does not start on them.
      const mineIds = () => (event ? [event.id, ...groupMates(machineEvents, event).map((x) => x.id)] : []);
      const busyOf = (m) => {
        const own = machineEvents.filter((e) => !mineIds().includes(e.id)); const of = (id) => own.filter((e) => e.machine_id === id && !e.cancelled_at);
        if (v.kind === 'service') return of(m.id);
        const gear = machines.filter((x) => x.host_id === m.id && !x.archived_at && x.model_category === 'utrustning').flatMap((x) => of(x.id));
        return [...customerPeriods({ machine: m, events: of(m.id), from: '2020-01-01T00:00:00Z', to: '2100-01-01T00:00:00Z', releasedAt: m.released_at || null, bufferDays: m.buffer_days ?? null }), ...gear];
      };
      const suggestion = (m) => firstFree(m ? busyOf(m) : [], { from: todayStockholm(), days: len });
      // nobody has chosen dates yet: the first period the machine is free
      const NOT_READ = 'Bokningarna gick inte att läsa just nu. Tiden kan vara upptagen.';
      const suggest = () => {
        if (touched) return;
        const p = suggestion(machineOf(machineNow())); if (p) setRange(p.start, p.end);
        dlg.querySelector('#why').textContent = failed ? NOT_READ : p && machineNow() && loaded ? 'Första lediga tiden är ifylld. Ändra om du vill.' : '';
      };
      dlg.__suggest = suggest;
      dlg.__length = () => {
        if (mode === 'weeks') { const was = touched; dlg.querySelector('[data-act="mode"][data-m="days"]').click(); touched = was; }
        if (touched) setRange(f.elements.startDate.value || todayStockholm(), addDays(f.elements.startDate.value || todayStockholm(), len - 1)); else suggest();
      };
      // which machine: a row with a picture; "Byt" opens the list, the free ones first
      const renderMachines = () => {
        const box = dlg.querySelector('#mpick'); const m = machineOf(machineNow()); const r = rangeNow();
        const free = (x) => !r || !takenBy(machineEvents, x.id, r.starts_at, r.ends_at, mineIds()).length;
        const state = (x) => { if (!loaded) return ''; if (touched ? free(x) : !firstFreeLater(x)) return html`<span class="badge ok"><span class="dot"></span>Ledig</span>`; const p = touched ? null : suggestion(x); return html`<span class="badge">${p ? `Ledig ${prettyDate(p.start)}` : 'Upptagen'}</span>`; };
        const row = (x, act, end) => html`<button type="button" class="m-row" data-act="${act}" data-id="${x.id}">${modelPic(x.model_code, { cls: 'm-pic', size: 44 })}<span class="grow"><b>${x.number}</b><span class="muted small">${x.name || x.model_name || ''}</span></span>${end}</button>`;
        const isFree = (x) => (touched ? free(x) : !firstFreeLater(x));
        const list = machines.filter((x) => !x.archived_at || x.id === machineNow()).slice().sort((a, b) => (a.model_category === 'utrustning') - (b.model_category === 'utrustning') || (loaded ? isFree(b) - isFree(a) : 0));
        const part = (rows, title) => (rows.length ? html`<div class="m-title">${title}</div>${rows.map((x) => row(x, 'mset', state(x)))}` : '');
        box.innerHTML = html`${m ? row(m, 'mopen', html`${choosing ? '' : state(m)}<span class="m-swap">${choosing ? 'Stäng' : 'Byt'}</span>`) : html`<div class="m-ask">${icon('machine', 18)} <b>Vilken maskin?</b> <span class="muted small">Resten fylls i åt dig.</span></div>`}
          ${choosing ? html`<div class="m-list">${part(list.filter((x) => x.model_category !== 'utrustning' && x !== m), 'Maskiner')}${part(list.filter((x) => x.model_category === 'utrustning' && x !== m), 'Tillbehör och utrustning')}</div>` : ''}`;
      };
      const firstFreeLater = (x) => { const p = suggestion(x); const d = suggestion(null); return !p || (d && p.start > d.start); };
      dlg.__machines = renderMachines;
      dlg.__choose = (id) => {
        f.elements.machine_id.value = id; choosing = false;
        Object.assign(pick, { choice: {}, items: new Set(), extras: pick.extrasTouched ? pick.extras.filter((x) => x !== id) : [], drill: null, itemsTouched: false });
        picker.refresh(); suggest(); sync(); renderOpts(); renderExtras(); renderMachines();
        const b = dlg.querySelector('#mpick .m-row'); if (b) b.focus({ preventScroll: true });
      };
      // the equipment that sits on the machine is ticked from the start, when it is free those days (not for a visit to the workshop)
      const tickMounted = () => {
        const m = machineOf(machineNow()); const r = rangeNow(); if (event || !m || !r) return;
        const gear = v.kind === 'service' ? { items: [], extras: [] } : mountedGear(machines, m, (x) => locked(x) || (m.model_code === DRILL_HOST && isDrill(x.model_code)));
        const ok = (x) => x && !takenBy(machineEvents, x.id, r.starts_at, r.ends_at).length;
        if (!pick.itemsTouched) pick.items = new Set([...withItems.map((c) => String(c).toUpperCase()), ...gear.items.filter((c) => ok(machines.find((x) => x.host_id === m.id && x.model_code === c)))]);
        if (!pick.extrasTouched) pick.extras = gear.extras.filter((id) => ok(machineOf(id)));
      };
      // the dates are taken: the two ways out, one press each
      const renderFix = () => {
        const box = dlg.querySelector('#fix'); const m = machineOf(machineNow()); const r = rangeNow(); const s = f.elements.startDate.value;
        const hit = loaded && m && r && !picker.picking && takenBy(machineEvents, m.id, r.starts_at, r.ends_at, mineIds()).length;
        const days = hit ? describeRange(s, f.elements.endDate.value).days : 0;
        const p = hit ? firstFree(busyOf(m), { from: s < todayStockholm() ? todayStockholm() : s, days }) : null; const other = hit ? sameModelFree(machines, machineEvents, m, r.starts_at, r.ends_at) : null;
        box.classList.toggle('hidden', !(p || other));
        box.innerHTML = html`${p ? html`<button type="button" class="chip" data-act="moveto" data-s="${p.start}" data-e="${p.end}">${icon('calendar', 16)} Flytta till ${prettyDate(p.start)}${p.end === p.start ? '' : ` – ${prettyDate(p.end)}`}</button>` : ''}${other ? html`<button type="button" class="chip" data-act="mset" data-id="${other.id}">${icon('machine', 16)} Ta ${other.number} i stället</button>` : ''}`;
      };
      const renderSum = () => {
        const m = machineOf(machineNow()); const box = dlg.querySelector('#sumline'); if (!box || event) return;
        const drill = m && asksDrill(m) && pick.drill && !pick.drill.own ? pick.drill.chosen.length : 0; const n = [...pick.items].filter((c) => !(m && asksDrill(m) && isDrill(c))).length + pick.extras.length + drill;
        const s = f.elements.startDate.value; const e2 = f.elements.endDate.value;
        const bad = !s || !e2 ? 'Välj datum' : e2 < s ? 'Slutet är före starten' : s < '2020-01-01' ? 'Kontrollera datumen' : '';
        const year = s.slice(0, 4) !== e2.slice(0, 4) && daysBetween(s, e2) > 300 ? ` ${e2.slice(0, 4)}` : '';
        box.textContent = !m ? 'Välj en maskin' : bad || `${KIND_WORD[v.kind]}: ${m.number}${n ? ` + ${n} tillbehör` : ''}, ${s === e2 ? prettyDate(s) : `${prettyDate(s)} – ${prettyDate(e2)}${year}`}`;
      };
      f.elements.startDate.addEventListener('change', fromInputs); f.elements.endDate.addEventListener('change', fromInputs);
      const rangeNow = () => { try { return buildEventRange({ startDate: f.elements.startDate.value, startTime: f.elements.startTime.value, endDate: f.elements.endDate.value, endTime: f.elements.endTime.value, allDay: f.elements.allDay.checked }); } catch { return null; } };
      const stateOf = (m) => { const r = rangeNow(); if (!r) return ''; const t = takenBy(machineEvents, m.id, r.starts_at, r.ends_at, event ? [event.id] : []); return t.length ? 'bokad' : 'ledig'; };
      // choices and equipment that belong to the chosen machine's model
      const renderOpts = () => {
        tickMounted();
        const box = dlg.querySelector('#mopts'); const m = machineOf(machineNow());
        const o = optionsOf({ options: m && m.model_options });
        for (const c of o.choices) if (!pick.choice[c.label]) pick.choice[c.label] = (event && (event.options || []).find((x) => c.choices.includes(x))) || c.default;
        const r = rangeNow();
        const itemRow = (it) => {
          const unit = r ? freeUnit(machines, machineEvents, it.model, r.starts_at, r.ends_at, [], { hostId: m.id, prefer: withUnit }) : null;
          const exists = machines.some((x) => x.model_code === it.model);
          return html`<label class="check"><input type="checkbox" data-item="${it.model}" ${pick.items.has(it.model) ? 'checked' : ''} ${exists ? '' : 'disabled'}><span>Med ${it.label} <span class="muted small">${!exists ? '(finns inte inlagd)' : unit ? (unit.host_id === m.id ? `(${unit.number} sitter på maskinen)` : `(${unit.number} är ledig${machineOf(unit.host_id) ? `, sitter på ${machineOf(unit.host_id).number}` : ''})`) : '(ingen ledig de dagarna)'}</span></span></label>`;
        };
        const rig = asksDrill(m); const items = o.items.filter((it) => !(rig && isDrill(it.model)));
        if (rig && !pick.drill) { const on = mountedOn(m); const want = DRILL_UNITS.map((d) => d.model).filter((c) => pick.items.has(c)); const chosen = want.length ? want : on ? [on] : []; pick.drill = { chosen, mount: chosen.includes(on) ? on : '', own: false }; }
        box.innerHTML = html`${rig ? drillFields(pick.drill, mountedOn(m)) : ''}${o.choices.map((c, i) => html`<label class="field"><span>${c.label}</span><select data-choice="${c.label}">${c.choices.map((x) => html`<option value="${x}" ${pick.choice[c.label] === x ? 'selected' : ''}>${x}</option>`)}</select></label>`)}${!event && items.length ? html`<div class="stack" style="gap:6px">${items.map(itemRow)}</div>` : ''}`;
        box.classList.toggle('hidden', !rig && !o.choices.length && (event || !items.length));
      };
      dlg.querySelector('#mopts').addEventListener('change', (e) => {
        const t = e.target; if (t.dataset.choice) pick.choice[t.dataset.choice] = t.value; if (t.dataset.item) { pick.itemsTouched = true; if (t.checked) pick.items.add(t.dataset.item); else pick.items.delete(t.dataset.item); }
      });
      // the extra machines of a new booking: one row each, with whether it is free for the chosen days
      const renderExtras = () => {
        const box = dlg.querySelector('#extras'); if (!box) return;
        const main = machineNow();
        pick.extras = pick.extras.filter((id) => id !== main);
        box.innerHTML = html`${pick.extras.map((id, i) => html`<div class="row" style="gap:8px"><label class="field grow" style="margin:0"><span class="sr">Maskin eller utrustning</span><select data-extra="${i}">${machines.filter((m) => m.id !== main && (m.id === id || !pick.extras.includes(m.id))).map((m) => html`<option value="${m.id}" ${m.id === id ? 'selected' : ''}>${m.number}${m.name ? ' - ' + m.name : ''} (${stateOf(m)})</option>`)}</select></label><button type="button" class="icon-btn" data-act="rmextra" data-i="${i}" aria-label="Ta bort raden">${icon('close')}</button></div>`)}`;
      };
      dlg.querySelector('#extras')?.addEventListener('change', (e) => { const i = e.target.dataset.extra; if (i !== undefined) { pick.extrasTouched = true; pick.extras[Number(i)] = e.target.value; renderExtras(); } });
      dlg.__extras = renderExtras;
      dlg.__nextExtra = (used) => machines.find((m) => !used.has(m.id) && stateOf(m) === 'ledig') || machines.find((m) => !used.has(m.id));   // a free one first
      // an existing booking that was made together with others: who, and whether a change goes for all of them
      const renderGroup = () => {
        const box = dlg.querySelector('#grp'); if (!box || !event) return;
        const mates = groupMates(machineEvents, event);
        box.classList.toggle('hidden', !mates.length); if (!mates.length) return;
        box.innerHTML = html`<div class="banner"><b>Bokad tillsammans med:</b> ${mates.map((x) => html`<span class="chip">${x.machine_number || (machineOf(x.machine_id) || {}).number}${(x.options || []).length ? ' · ' + x.options.join(', ') : ''}</span>`)}</div>
          <label class="check"><input type="checkbox" name="syncgrp" checked> Ändra datum och typ även för de andra i samma bokning</label>
          ${event.cancelled_at || pastLocked ? '' : html`<div><button type="button" class="btn danger" data-act="cancelall">${icon('trash', 18)} Ta bort hela bokningen (${mates.length + 1})</button></div>`}`;
      };
      renderMachines(); renderOpts(); renderExtras();
      // the days that are filled in are a guess until the bookings have been read: the button waits for that
      const book = event ? null : f.querySelector('[type="submit"]'); if (book) { book.disabled = true; book.textContent = 'Läser bokningar…'; }
      const ready = () => { if (book) { book.disabled = false; book.textContent = 'Boka'; } };
      wireDrill(dlg.querySelector('#mopts'), () => pick.drill);
      // switching to weeks: whole weeks, Monday to Sunday, always whole days - Saturday and Sunday come with them
      dlg.__setMode = (m) => { picker.setMode(m); sync(); };
      // the machine's other bookings (shown in the picker so you can see what is taken); a failure here only means no markings
      const today = todayStockholm();
      Promise.resolve(api.events.list({ from: stockholmToIso(addDays(today, -62), '00:00'), to: stockholmToIso(addDays(today, 500), '00:00') })).then((l) => { machineEvents = Array.isArray(l) ? l : []; loaded = true; picker.refresh(); suggest(); sync(); renderMachines(); renderOpts(); renderExtras(); renderGroup(); renderFix(); renderSum();
        dlg.querySelector('#ev-titles').innerHTML = html`${titlesOf(machineEvents).map((t) => html`<option value="${t}"></option>`)}`; }).catch(() => { failed = true; suggest(); sync(); dlg.querySelector('#why').textContent = NOT_READ; }).finally(ready);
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
        const notes = [...new Set([sd, ed].filter(Boolean))].map((d) => dayInfo(d)).filter((i) => i.red || i.kind === 'eve').map((i) => `${i.iso}: ${i.name || 'söndag'}`);
        dlg.querySelector('#hint').textContent = notes.length ? `Obs: ${notes.join(' · ')}` : '';
        daysText();
        const n = describeRange(sd, ed).days; dlg.querySelectorAll('[data-act="len"]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.n) === n)));
        if (touched) dlg.querySelector('#why').textContent = '';
        renderFix(); renderSum();
        showDiff();
        if (dlg.__opts) dlg.__opts();
      };
      // availability lines follow the dates (but a click inside the options must not rebuild them under the cursor)
      let optTimer = null;
      dlg.__sync = () => { sync(); renderMachines(); renderOpts(); renderExtras(); renderSum(); };
      dlg.__opts = () => { clearTimeout(optTimer); optTimer = setTimeout(() => { if (dlg.contains(document.activeElement) && document.activeElement.matches('#mopts input, #mopts select, #extras select')) return; if (!dlg.contains(document.activeElement) || !document.activeElement.closest('#mpick')) renderMachines(); renderOpts(); renderExtras(); renderSum(); }, 250); };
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
      if (pastLocked) return;
      const el = form.elements;
      const r = buildEventRange({ startDate: el.startDate.value, startTime: el.startTime.value, endDate: el.endDate.value, endTime: el.endTime.value, allDay: el.allDay.checked });
      checkBookingDates(el.startDate.value, el.endDate.value);
      const machine_id = el.machine_id.value || (event && event.machine_id) || machineId;
      if (!machine_id) { c.dlg.querySelector('#mpick').scrollIntoView({ block: 'center' }); throw new Error('Välj en maskin.'); }
      // already taken at that time: it can still be booked (a service visit during a rental is real), but only after a yes
      const moved = !event || minute(r.starts_at) !== minute(event.starts_at) || minute(r.ends_at) !== minute(event.ends_at);
      const main = machineOf(machine_id) || { id: machine_id, number: '?' };
      const choices = Object.values(pick.choice);
      // everything this save books: the machine, the pieces of equipment ticked under it and the extra machines
      let plan = [{ machine: main, options: [], role: 'main' }];
      let drillLine = '';                                  // written first in the rig's note: which unit the mechanic mounts
      if (!event) {
        const o = optionsOf({ options: main.model_options });
        const itemUnits = []; const itemLabels = [];
        let wanted = o.items.filter((x) => pick.items.has(x.model));
        if (asksDrill(main)) {
          const d = drillChoice(pick.drill || {});
          if (!d.ok) throw new Error(d.error);
          wanted = [...wanted.filter((x) => !isDrill(x.model)), ...DRILL_UNITS.filter((u) => d.units.includes(u.model))];
          drillLine = DRILL_PREFIX + d.text;
          if (d.own) itemLabels.push('Egen borrutrustning'); else itemLabels.push('Monterad: ' + DRILL_UNITS.find((u) => u.model === d.mounted).label);
        }
        for (const it of wanted) {
          const unit = freeUnit(machines, machineEvents, it.model, r.starts_at, r.ends_at, [main.id, ...pick.extras], { hostId: main.id, prefer: withUnit }) || machines.find((x) => x.model_code === it.model && !x.archived_at);
          if (!unit) throw new Error(`Det finns ingen ${it.label} inlagd.`);
          itemUnits.push(unit); itemLabels.push('Med ' + it.label);
        }
        plan = bookingPlan({ main, choices: o.choices.map((c) => pick.choice[c.label] || c.default), itemLabels, itemUnits, extraIds: pick.extras, machines });
      }
      const fresh = (moved || plan.length > 1) ? await api.events.list({ from: r.starts_at, to: r.ends_at }) : [];
      const taken = plan.flatMap((p) => (moved || p.role !== 'main' ? takenBy(fresh, p.machine.id, r.starts_at, r.ends_at, event ? [event.id] : []) : []).map((x) => ({ x, p })));
      if (taken.length && !await confirmDialog({ title: plan.length > 1 ? 'Något är redan bokat' : 'Maskinen är redan bokad', text: taken.slice(0, 4).map(({ x, p }) => `${plan.length > 1 ? p.machine.number + ': ' : ''}${KINDS.find((k) => k[0] === x.kind)[1]}${x.title ? ' "' + x.title + '"' : ''}: ${formatRange(x)}`).join(' · '), ok: 'Boka ändå', cancel: 'Ändra datum', danger: true })) return;
      // only what really changed is sent, so the history shows exactly that (an untouched time keeps its seconds)
      if (event) {
        const patch = { kind: v.kind, title: el.title.value, note: el.note.value, all_day: r.all_day };
        if (minute(r.starts_at) !== minute(event.starts_at)) patch.starts_at = r.starts_at;
        if (minute(r.ends_at) !== minute(event.ends_at)) patch.ends_at = r.ends_at;
        if (machine_id !== event.machine_id) patch.machine_id = machine_id;
        const o = optionsOf({ options: main.model_options });
        if (o.choices.length) {
          const keep = (event.options || []).filter((x) => !o.choices.some((c) => c.choices.includes(x)));
          const next = [...keep, ...o.choices.map((c) => pick.choice[c.label] || c.default)];
          if (JSON.stringify(next) !== JSON.stringify(event.options || [])) patch.options = next;
        }
        await api.events.update(event.id, patch);
        // the others booked together with it follow the dates and the type (not title, note or machine)
        const sync = el.syncgrp && el.syncgrp.checked;
        if (sync) for (const m of groupMates(machineEvents, event)) {
          const mp = { kind: v.kind, all_day: r.all_day };
          if (minute(r.starts_at) !== minute(m.starts_at)) mp.starts_at = r.starts_at;
          if (minute(r.ends_at) !== minute(m.ends_at)) mp.ends_at = r.ends_at;
          await api.events.update(m.id, mp);
        }
      } else {
        const group = plan.length > 1 ? (crypto.randomUUID ? crypto.randomUUID() : null) : null;
        const made = [];
        try {
          for (const p of plan) made.push(await api.events.create({ machine_id: p.machine.id, kind: v.kind, title: el.title.value, note: p.role === 'main' && drillLine ? [drillLine, el.note.value].filter(Boolean).join('\n') : el.note.value, ...r, group_id: group, options: p.options }));
        } catch (err) {                                   // all or nothing: what was already made is taken back
          for (const x of made) { try { await api.events.cancel(x.id); } catch { /* the log keeps it either way */ } }
          throw err;
        }
        if (v.kind !== 'service') { try { localStorage.setItem(LAST_KIND, v.kind); } catch { /* not remembered */ } }
        const ids = made.map((x) => x && x.id).filter(Boolean);
        saved = true; c.close();
        toast(`Bokat: ${plan.map((p) => p.machine.number).join(' + ')}, ${formatRange(r)}`, { ms: 10000, ...(ids.length === plan.length ? { action: 'Ångra', onAction: async () => {
          try { for (const id of ids) await api.events.cancel(id); toast('Bokningen är borttagen'); window.dispatchEvent(new Event('mp:refresh')); } catch (err) { toast(err.message || 'Det gick inte att ångra.', { error: true }); }
        } } : {}) });
        return;
      }
      saved = true; toast('Bokningen är sparad'); c.close();
    },
  });
  return saved;
}
