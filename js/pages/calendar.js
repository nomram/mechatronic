// Kalender: a Google-Calendar-like month and week view of every machine's rentals, services and reservations, with Swedish
// red days. Drag over days (month) or over hours (week) to pick an approximate time, then fine-tune the exact start and
// end in the dialog. Mechanics and admins can both book; nothing is ever deleted (bookings are cancelled).
import { html, raw, delegate, $, $$ } from '../util.js';
import { icon } from '../ui.js';
import { openEventDialog } from './event-dialog.js';
import { monthGrid, weekDays, monthName, normalizeRange, eventOnDay, formatRange, todayStockholm, stockholmToIso, isoToStockholm, prettyDate } from '../../modules/calendar-range.js';
import { addDays, dayInfo, isoWeek } from '../../modules/holidays-se.js';
import { layoutWeek } from '../../modules/calendar-layout.js';
import { weekEnd } from '../../modules/range-pick.js';
import { freeMachines, joinTogether } from '../../modules/booking-extras.js';

const FULL_KEY = 'mp_cal_fullday';
const FREE_KEY = 'mp_cal_free';
let showFree = false; try { showFree = localStorage.getItem(FREE_KEY) === '1'; } catch { /* default: off */ }
let fullDay = false; try { fullDay = localStorage.getItem(FULL_KEY) === '1'; } catch { /* default: working hours */ }
const state = { view: 'month', anchor: null, machine: '' };   // survives re-renders (after saving a booking)
const KIND = { rental: 'Uthyrning', service: 'Service', reserved: 'Reserverad' };
const WD = ['mån', 'tis', 'ons', 'tor', 'fre', 'lör', 'sön'];
const MAX_LANES = 3;                                   // booking rows shown per week; the rest becomes "+n"

export async function render(ctx) {
  const { api } = ctx;
  if (!state.anchor) state.anchor = todayStockholm();
  const today = todayStockholm();
  // the week shows the working day (07-19) by default and fits on screen; "Hela dygnet" shows all 24 hours
  const H0 = fullDay ? 0 : 7; const H1 = fullDay ? 24 : 19; const HOUR_PX = fullDay ? 30 : 36; const GRID_H = (H1 - H0) * HOUR_PX;
  const [y, mo] = state.anchor.split('-').map(Number);
  const weeks = monthGrid(y, mo);
  const days7 = weekDays(state.anchor);
  const first = state.view === 'month' ? weeks[0][0] : days7[0];
  const last = state.view === 'month' ? weeks[weeks.length - 1][6] : days7[6];
  const [machines, events] = await Promise.all([api.machines.list(), api.events.list({ from: stockholmToIso(addDays(first, -1), '00:00'), to: stockholmToIso(addDays(last, 2), '00:00') })]);
  const evs = joinTogether(events, state.machine);      // what was booked together is one line
  const byId = new Map(events.map((e) => [e.id, e]));
  // which machines are free on a day (when "Visa lediga" is on); with one machine chosen above, the OTHER machines are the interesting ones
  const others = machines.filter((m) => !state.machine || m.id !== state.machine);
  const freeOn = (d) => (showFree ? freeMachines(others, events, stockholmToIso(d, '00:00'), stockholmToIso(addDays(d, 1), '00:00')) : []);
  const freeTip = (list) => (list.length ? 'Lediga: ' + list.map((m) => m.number).join(', ') : 'Inga lediga maskiner');
  const freeBadge = (d) => { if (!showFree) return ''; const l = freeOn(d); return html`<span class="free ${l.length ? '' : 'none'}" title="${freeTip(l)}" aria-label="${freeTip(l)}">${l.length}</span>`; };

  const title = state.view === 'month' ? `${monthName(mo)} ${y}` : `Vecka ${isoWeek(state.anchor)} · ${prettyDate(days7[0])} – ${prettyDate(days7[6], { year: true })}`;
  const evChip = (e, extra = '') => html`<span class="ev ${e.kind} ${e.cancelled_at ? 'cancelled' : ''}" data-act="ev" data-id="${e.id}" title="${KIND[e.kind]} · ${e.machine_number}${e.title ? ' · ' + e.title : ''}" ${raw(extra)}>${e.machine_number}${e.title ? ' ' + e.title : ''}</span>`;

  // Month: one block per week. A booking over several days is ONE bar across its days (same row all the way) with a solid border that is
  // open where it continues into the next / from the previous week - so you can see which days belong together.
  const barLabel = (e) => `${e.machine_number}${e.title ? ' ' + e.title : ''}`;
  const bar = (s) => html`<span class="ev ${s.ev.kind} ${s.cl ? 'cl' : ''} ${s.cr ? 'cr' : ''}" data-act="ev" data-id="${s.ev.id}" title="${KIND[s.ev.kind]} · ${barLabel(s.ev)}" style="grid-column:${s.c0 + 2} / ${s.c1 + 3};grid-row:${s.lane + 2}">${barLabel(s.ev)}</span>`;
  const monthHtml = html`<div class="month" id="grid">
    <div class="mhead"><div class="dow" title="Veckonummer">v.</div>${WD.map((d, i) => html`<div class="dow ${i >= 5 ? 'we' : ''}" style="${i === 6 ? 'color:var(--danger)' : ''}">${d}</div>`)}</div>
    ${weeks.map((w) => {
      const L = layoutWeek(w, evs, MAX_LANES); const more = L.hidden.some((n) => n > 0);
      return html`<div class="mweek" style="--lanes:${L.lanes};--moreh:${more ? '14px' : '0px'}">
        <button type="button" class="wk" data-wk="${w[0]}" title="Markera hela veckan (måndag-söndag)" aria-label="Vecka ${isoWeek(w[0])}">${isoWeek(w[0])}</button>
        ${w.map((d, i) => { const info = dayInfo(d);
          return html`<div class="day ${d.slice(5, 7) !== String(mo).padStart(2, '0') ? 'other' : ''} ${i >= 5 ? 'we' : ''} ${info.red ? 'red' : ''} ${d === today ? 'today' : ''}" data-d="${d}" style="grid-column:${i + 2}">
            <div class="dh"><span class="dn">${Number(d.slice(8))}</span>${info.name ? html`<span class="hol ${info.kind === 'eve' ? 'eve' : ''}">${info.name}</span>` : ''}${freeBadge(d)}</div></div>`; })}
        ${L.segments.map(bar)}
        ${L.hidden.map((n, i) => (n ? html`<button type="button" class="more" data-act="more" data-d="${w[i]}" style="grid-column:${i + 2};grid-row:${L.lanes + 2}" aria-label="${n} bokningar till - visa veckan">+${n}</button>` : ''))}
      </div>`;
    })}
  </div>`;

  const dayMs = (d) => new Date(stockholmToIso(d, '00:00')).getTime();
  const weekHtml = html`<div class="scroll-x"><div class="week" id="grid" style="--hpx:${HOUR_PX}px">
    <div class="colh"></div>${days7.map((d) => { const i = dayInfo(d); return html`<div class="colh ${i.red ? 'red' : ''} ${i.weekday === 0 || i.weekday === 6 ? 'we' : ''}"><div class="muted ${i.red ? '' : ''}" style="${i.red ? 'color:var(--danger)' : ''}">${WD[(i.weekday + 6) % 7]}</div>
      <div class="dn" style="${d === today ? 'background:var(--primary);color:var(--primary-ink)' : i.red ? 'color:var(--danger)' : ''}">${Number(d.slice(8))}</div>${showFree ? (() => { const l = freeOn(d); return html`<div class="free-n ${l.length ? '' : 'none'}" title="${freeTip(l)}">${l.length} lediga</div>`; })() : ''}${i.name ? html`<div class="hol ${i.kind === 'eve' ? 'eve' : ''}" style="font-size:10px;color:${i.kind === 'eve' ? 'var(--muted)' : 'var(--danger)'}">${i.name}</div>` : ''}</div>`; })}
    <div class="hours" id="hours">${Array.from({ length: H1 - H0 }, (_, i) => html`<div>${String(H0 + i).padStart(2, '0')}:00</div>`)}</div>
    ${days7.map((d) => {
      const i = dayInfo(d); const s0 = dayMs(d); const s1 = dayMs(addDays(d, 1));
      const list = evs.filter((e) => eventOnDay(e, d) && !e.cancelled_at);
      // overlapping bookings share the column side by side (greedy lanes) instead of covering each other
      const laneOf = new Map(); const ends = [];
      list.slice().sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at)).forEach((e) => {
        const s = new Date(e.starts_at).getTime(); let i = ends.findIndex((x) => x <= s);
        if (i < 0) { i = ends.length; ends.push(0); }
        ends[i] = new Date(e.ends_at).getTime(); laneOf.set(e.id, i);
      });
      const lanes = Math.max(1, ends.length);
      return html`<div class="col ${i.red ? 'red' : ''} ${i.weekday === 0 || i.weekday === 6 ? 'we' : ''}" data-d="${d}" style="height:${GRID_H}px">
        ${Array.from({ length: H1 - H0 }, () => html`<div class="slot"></div>`)}
        ${list.map((e) => {
          const s = Math.max(new Date(e.starts_at).getTime(), s0); const en = Math.min(new Date(e.ends_at).getTime(), s1);
          // a booking partly or fully outside the shown hours is clamped to the edge, so it never disappears
          let top = ((s - s0) / 3600000 - H0) * HOUR_PX; let h = Math.max(18, ((en - s) / 3600000) * HOUR_PX - 2);
          if (top < 0) { h += top; top = 0; }
          h = Math.max(18, Math.min(h, GRID_H - top)); top = Math.min(top, GRID_H - 18);
          const lane = laneOf.get(e.id) || 0;
          return evChip(e, `style="top:${top}px;height:${h}px;left:calc(${(lane * 100) / lanes}% + 2px);width:calc(${100 / lanes}% - 4px);right:auto"`);
        })}</div>`;
    })}
  </div></div>`;

  return {
    title: 'Kalender',
    html: html`<div class="stack">
      <div class="cal-head">
        <h1 style="margin-right:8px">Kalender</h1>
        <button class="btn" data-act="today">Idag</button>
        <button class="icon-btn" data-act="prev" aria-label="Föregående">${icon('prev')}</button><button class="icon-btn" data-act="next" aria-label="Nästa">${icon('next')}</button>
        <h2>${title}</h2><span class="grow"></span>
        <label class="cal-free" title="Visa hur många maskiner som är lediga varje dag (hovra eller tryck för vilka)"><input type="checkbox" id="freeck" ${showFree ? 'checked' : ''}> Visa lediga</label>
        <label class="field" style="min-width:170px"><span class="sr">Maskin</span><select id="mf"><option value="">Alla maskiner</option>${machines.map((m) => html`<option value="${m.id}" ${m.id === state.machine ? 'selected' : ''}>${m.number}</option>`)}</select></label>
        ${state.view === 'week' ? html`<button class="btn" data-act="fullday" aria-pressed="${fullDay}" title="Visa veckan som arbetsdag (07-19) eller hela dygnet">${fullDay ? 'Visa 07-19' : 'Hela dygnet'}</button>` : ''}<div class="seg"><button data-act="view" data-v="month" aria-pressed="${state.view === 'month'}">Månad</button><button data-act="view" data-v="week" aria-pressed="${state.view === 'week'}">Vecka</button></div>
      </div>
      <div class="legend"><span><i style="background:var(--rental)"></i>Uthyrning</span><span><i style="background:var(--service)"></i>Service</span><span><i class="striped"></i>Reserverad (randig)</span><span style="color:var(--danger)"><i style="background:var(--danger)"></i>Röd dag / helgdag</span><span>Dra över dagar eller timmar för att boka · klicka på ett veckonummer för hela veckan</span></div>
      ${state.view === 'month' ? monthHtml : weekHtml}
      <button class="fab" data-act="new">${icon('add')} Ny bokning</button>
    </div>`,
    mount(root) {
      const reload = () => ctx.refresh();
      const step = (n) => { state.anchor = state.view === 'month' ? (() => { const d = new Date(Date.UTC(y, mo - 1 + n, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`; })() : addDays(state.anchor, 7 * n); reload(); };
      const book = async (range) => { if (await openEventDialog({ api, machines, machineId: state.machine, range })) reload(); };
      delegate(root, {
        today: () => { state.anchor = todayStockholm(); reload(); },
        prev: () => step(-1), next: () => step(1),
        view: (el) => { state.view = el.dataset.v; reload(); },
        fullday: () => { fullDay = !fullDay; try { localStorage.setItem(FULL_KEY, fullDay ? '1' : '0'); } catch { /* not remembered */ } reload(); },
        new: () => book(null),
        more: (el, e) => { e.stopPropagation(); state.view = 'week'; state.anchor = el.dataset.d; reload(); },
        ev: async (el, e) => { e.stopPropagation(); const ev = byId.get(el.dataset.id); if (await openEventDialog({ api, machines, event: ev })) reload(); },
      });
      $('#mf', root).addEventListener('change', (e) => { state.machine = e.target.value; reload(); });
      $('#freeck', root).addEventListener('change', (e) => { showFree = e.target.checked; try { localStorage.setItem(FREE_KEY, showFree ? '1' : '0'); } catch { /* not remembered */ } reload(); });

      const grid = $('#grid', root);
      let lastType = 'mouse';
      grid.addEventListener('pointerdown', (e) => { lastType = e.pointerType || 'mouse'; }, true);

      if (state.view === 'month') {
        // mouse / pen: drag across days.   touch: tap the first day, tap the last day, then "Boka" (a drag would scroll the page)
        let from = null; let to = null; let down = false;
        let anchor = null; let tapSel = null; let bar = null; let wkAnchor = null;
        const paint = (r) => { $$('.day', grid).forEach((c) => { const d = c.dataset.d; c.classList.toggle('sel', !!r && d >= r.start && d <= r.end); }); };
        const dayAt = (x, y2) => { const el = document.elementFromPoint(x, y2); const c = el && el.closest('.day'); return c ? c.dataset.d : null; };
        const clearBar = () => { if (bar) bar.remove(); bar = null; anchor = null; wkAnchor = null; tapSel = null; paint(null); };
        const showBar = () => {
          if (!bar) { bar = document.createElement('div'); bar.className = 'selbar'; root.appendChild(bar); }
          const wl = isoWeek(tapSel.start) === isoWeek(tapSel.end) ? isoWeek(tapSel.start) : `${isoWeek(tapSel.start)}-${isoWeek(tapSel.end)}`;
          const label = tapSel.weeks ? `v. ${wl} · ${prettyDate(tapSel.start)} - ${prettyDate(tapSel.end)}` : tapSel.start === tapSel.end ? prettyDate(tapSel.start) : `${prettyDate(tapSel.start)} - ${prettyDate(tapSel.end)}`;
          const booked = tapSel.start === tapSel.end ? evs.filter((e) => !e.cancelled_at && eventOnDay(e, tapSel.start)) : [];
          bar.innerHTML = html`${booked.length ? html`<div class="daylist">${booked.map((e) => html`<button type="button" data-act="ev" data-id="${e.id}"><b>${e.machine_number}</b> ${KIND[e.kind]}${e.title ? ' · ' + e.title : ''}<span class="muted">${formatRange(e)}</span></button>`)}</div>` : ''}${showFree ? (() => { const l = freeMachines(others, events, stockholmToIso(tapSel.start, '00:00'), stockholmToIso(addDays(tapSel.end, 1), '00:00')); return html`<div class="freeline">${tapSel.start === tapSel.end ? 'Lediga' : 'Lediga hela perioden'}: ${l.length ? l.map((m) => m.number).join(', ') : 'inga'}</div>`; })() : ''}<span class="grow">${label}</span><button class="btn text" data-bar="cancel">Avbryt</button><button class="btn primary" data-bar="book">Boka</button>`.__raw;
        };
        grid.addEventListener('pointerdown', (e) => {
          if (e.pointerType === 'touch' || e.target.closest('.ev')) return;
          const d = dayAt(e.clientX, e.clientY); if (!d) return; down = true; from = d; to = d; grid.classList.add('dragging'); paint(normalizeRange(from, to));
        });
        grid.addEventListener('pointermove', (e) => { if (!down || e.pointerType === 'touch') return; const d = dayAt(e.clientX, e.clientY); if (d && d !== to) { to = d; paint(normalizeRange(from, to)); } });
        grid.addEventListener('pointerup', (e) => {
          if (!down || e.pointerType === 'touch') return;
          down = false; grid.classList.remove('dragging'); const r = normalizeRange(from, to || from); from = null; to = null; paint(null); book({ start: r.start, end: r.end });
        });
        grid.addEventListener('pointercancel', () => { down = false; grid.classList.remove('dragging'); from = to = null; paint(null); });
        grid.addEventListener('click', (e) => {
          if (lastType !== 'touch' || e.target.closest('.ev')) return;
          const c = e.target.closest('.day'); if (!c) return;
          const d = c.dataset.d; wkAnchor = null;
          if (anchor && tapSel && tapSel.start === tapSel.end && d === anchor) { const r = tapSel; clearBar(); return book({ start: r.start, end: r.end }); }   // second tap on the same day = just that day
          if (!anchor) anchor = d;
          tapSel = normalizeRange(anchor, d); paint(tapSel); showBar();
        });
        // a week number selects the whole week (Monday to Sunday); a second one extends the selection to a span of weeks
        grid.addEventListener('click', (e) => {
          const w = e.target.closest('.wk'); if (!w) return;
          const mon = w.dataset.wk; const sun = weekEnd(mon);
          if (!wkAnchor || !tapSel || !tapSel.weeks) { wkAnchor = mon; anchor = null; tapSel = { start: mon, end: sun, weeks: true }; }
          else { const lo = wkAnchor < mon ? wkAnchor : mon; const hi = wkAnchor < mon ? mon : wkAnchor; wkAnchor = null; tapSel = { start: lo, end: weekEnd(hi), weeks: true }; }
          paint(tapSel); showBar();
        });
        root.addEventListener('click', (e) => {
          const b = e.target.closest('[data-bar]'); if (!b) return;
          const r = tapSel; clearBar();
          if (b.dataset.bar === 'book' && r) book({ start: r.start, end: r.end, weeks: !!r.weeks });
        });
      } else {
        const wrap = grid.parentElement; if (fullDay) { wrap.style.maxHeight = '68vh'; wrap.style.maxHeight = '68dvh'; wrap.style.overflowY = 'auto'; wrap.scrollTop = 7 * HOUR_PX; }
        let col = null; let y0 = 0; let y1 = 0; let box = null;
        const snap = (py) => Math.min(H1 * 60, Math.max(H0 * 60, H0 * 60 + Math.round(((py / HOUR_PX) * 60) / 30) * 30));
        const mm = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
        const draw = () => {
          if (!box) { box = document.createElement('div'); box.className = 'sel'; col.appendChild(box); }
          const a = Math.min(y0, y1); const b = Math.min(H1 * 60, Math.max(y0, y1, a + 30));
          box.style.top = `${((a - H0 * 60) / 60) * HOUR_PX}px`; box.style.height = `${((b - a) / 60) * HOUR_PX}px`;
        };
        // mouse / pen: drag over hours.   touch: tap a time - the dialog opens with a one-hour block there to adjust
        grid.addEventListener('pointerdown', (e) => {
          if (e.pointerType === 'touch' || e.target.closest('.ev')) return;
          const c = e.target.closest('.col'); if (!c) return;
          col = c; const rect = c.getBoundingClientRect(); y0 = y1 = snap(e.clientY - rect.top); draw(); c.setPointerCapture(e.pointerId);
        });
        grid.addEventListener('pointermove', (e) => { if (!col) return; const rect = col.getBoundingClientRect(); y1 = snap(e.clientY - rect.top); draw(); });
        grid.addEventListener('pointerup', () => {
          if (!col) return;
          const d = col.dataset.d; const a = Math.min(y0, y1); const b = Math.min(H1 * 60, Math.max(y0, y1, a + 60));
          if (box) box.remove(); box = null; col = null;
          book({ start: d, end: d, startTime: mm(a), endTime: b >= 24 * 60 ? '23:59' : mm(b) });
        });
        grid.addEventListener('pointercancel', () => { if (box) box.remove(); box = null; col = null; });
        grid.addEventListener('click', (e) => {
          if (lastType !== 'touch' || e.target.closest('.ev')) return;
          const c = e.target.closest('.col'); if (!c) return;
          const a = snap(e.clientY - c.getBoundingClientRect().top); const b = Math.min(H1 * 60, a + 60);
          book({ start: c.dataset.d, end: c.dataset.d, startTime: mm(Math.min(a, 23 * 60)), endTime: b >= 24 * 60 ? '23:59' : mm(b) });
        });
      }
    },
  };
}
