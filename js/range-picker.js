// A "from - to" date picker for bookings, like the calendars on flight and hotel sites: tap the first day, tap the last day, and the whole
// period is shown as one band (week numbers in the margin, weekends tinted, public holidays red, days where the machine is already booked
// marked). In "weeks" mode a tap means the whole week, Monday to Sunday - so Saturday and Sunday always come with it.
// All logic is in modules/range-pick.js; this file only draws and listens.
import { html, asHtml } from './util.js';
import { icon } from './ui.js';
import { monthGrid, monthName, todayStockholm, prettyDate } from '../modules/calendar-range.js';
import { addDays, dayInfo, isoWeek, weekdayOf } from '../modules/holidays-se.js';
import { newState, pickDay, previewRange, withMode, describeRange, conflicts, busyDays, weekdayName, longDate, weekEnd } from '../modules/range-pick.js';

const KIND = { rental: 'Uthyrning', service: 'Service', reserved: 'Reserverad' };
const WD = ['m', 't', 'o', 't', 'f', 'l', 's'];

/**
 * @param {{start:string, end:string, mode?:'days'|'weeks', events?:()=>object[], ignoreId?:string|null, onChange?:(r:{start:string,end:string,mode:string, final:boolean})=>void}} o
 */
export function createRangePicker({ start, end, mode = 'days', events = () => [], ignoreId = null, min = '', onChange = () => {} }) {
  const el = document.createElement('div'); el.className = 'rp';
  let st = newState(start, end || start, mode);
  let view = { y: Number(st.start.slice(0, 4)), m: Number(st.start.slice(5, 7)) };
  let hover = null;
  let weekendFrom = null;                       // the end date before "with Saturday and Sunday" was switched on (so it can be switched off again)
  let drag = null;                              // mouse / pen: press on one day, release on another
  let countHolidays = false; try { countHolidays = localStorage.getItem('mp_count_holidays') === '1'; } catch { /* default: not counted */ }
  // a pressed week number is a finished choice, shown as such - a second week can still be added to it
  const weekHeld = () => st.picking && mode === 'days' && st.end > st.start;
  const open = () => st.picking && !weekHeld();
  const today = todayStockholm();
  const monthsShown = () => (el.clientWidth >= 520 || (!el.clientWidth && window.innerWidth >= 700) ? 2 : 1);
  const shift = (n) => { const d = new Date(Date.UTC(view.y, view.m - 1 + n, 1)); view = { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 }; };

  function monthHtml(y, m, busy) {
    const prefix = `${y}-${String(m).padStart(2, '0')}`;
    const rows = monthGrid(y, m).map((w) => html`<button type="button" class="rp-wk" data-act="rp-wk" data-d="${w[0]}" aria-label="Vecka ${isoWeek(w[0])}, markera hela veckan">${isoWeek(w[0])}</button>${w.map((d, i) => {
      if (!d.startsWith(prefix)) return html`<span class="rp-d blank"></span>`;
      const info = dayInfo(d); const b = busy.get(d);
      const inR = !open() && d >= st.start && d <= st.end; const pv = hover && d >= hover.start && d <= hover.end;
      const isS = !open() ? d === st.start : d === st.anchor; const isE = !open() && d === st.end;
      const cls = ['rp-d', i >= 5 ? 'we' : '', info.red ? 'red' : '', d === today ? 'today' : '', inR ? 'in' : '', pv ? 'pv' : '', isS ? 's' : '', isE ? 'e' : '', i === 0 ? 'mon' : '', i === 6 ? 'sun' : '', b ? `busy b-${b}` : ''].filter(Boolean).join(' ');
      const label = `${weekdayName(d)} ${Number(d.slice(8))} ${monthName(m)}${info.name ? ', ' + info.name : ''}${b ? ', ' + KIND[b] : ''}`;
      return html`<button type="button" class="${cls}" data-act="rp-day" data-d="${d}" aria-label="${label}" aria-pressed="${isS || isE}" title="${info.name || ''}" ${min && d < min ? 'disabled' : ''}>${Number(d.slice(8))}</button>`;
    })}`);
    return html`<div class="rp-m"><div class="rp-mt">${monthName(m)} ${y}</div>
      <div class="rp-g"><span class="rp-h">v.</span>${WD.map((d, i) => html`<span class="rp-h ${i >= 5 ? 'we' : ''}">${d}</span>`)}${rows}</div></div>`;
  }

  function summary() {
    const hasRange = !open();
    if (open()) return html`<div class="rp-sum"><b>${mode === 'weeks' ? 'Välj sista veckan' : 'Välj slutdatum'}</b> <span class="muted">Start: ${longDate(st.start)}. Tryck på samma ${mode === 'weeks' ? 'vecka' : 'dag'} igen för bara ${mode === 'weeks' ? 'den' : 'en dag'}.</span></div>`;
    const d = describeRange(st.start, st.end);
    const cs = hasRange ? conflicts(st.start, st.end, events(), { ignoreId }) : [];
    const endsFriday = weekdayOf(st.end) === 5 && st.start <= st.end;
    return html`<div class="rp-sum"><b>${d.span}</b>${weekHeld() ? html` <span class="muted">Tryck på en vecka till för en längre tid.</span>` : ''}
      <div class="rp-opts">
        ${(endsFriday && d.days > 1) || weekendFrom ? html`<button type="button" class="chip" data-act="rp-weekend" aria-pressed="${!!weekendFrom}">${weekendFrom ? icon('check', 14) : ''} Med lördag och söndag</button>` : ''}
      </div>
      ${cs.length ? html`<div class="banner rp-warn">Maskinen är redan bokad: ${cs.slice(0, 3).map((c) => `${KIND[c.kind]}${c.title ? ' "' + c.title + '"' : ''} ${c.first === c.last ? prettyDate(c.first) : prettyDate(c.first) + '-' + prettyDate(c.last)}`).join(' · ')}${cs.length > 3 ? ` och ${cs.length - 3} till` : ''}.</div>` : ''}</div>`;
  }

  function render() {
    const n = monthsShown(); const busy = busyDays(events(), { ignoreId, from: `${view.y}-${String(view.m).padStart(2, '0')}-01`, to: addDays(`${view.y}-${String(view.m).padStart(2, '0')}-01`, 70) });
    const months = []; for (let i = 0; i < n; i++) { const d = new Date(Date.UTC(view.y, view.m - 1 + i, 1)); months.push([d.getUTCFullYear(), d.getUTCMonth() + 1]); }
    el.innerHTML = asHtml(html`<div class="rp-head"><button type="button" class="icon-btn" data-act="rp-prev" aria-label="Föregående månad">${icon('prev')}</button>
        <button type="button" class="btn text rp-today" data-act="rp-today">Idag</button><span class="grow"></span>
        <button type="button" class="icon-btn" data-act="rp-next" aria-label="Nästa månad">${icon('next')}</button></div>
      <div class="rp-months n${n}">${months.map(([y, m]) => monthHtml(y, m, busy))}</div>
      <div class="rp-legend"><span><i class="lg-we"></i>helg</span><span><i class="lg-red"></i>röd dag</span><span><i class="lg-busy"></i>maskinen är bokad</span></div>${summary()}`);
  }

  const emit = (final) => { if (min && st.start < min) { st = { ...st, start: min, end: st.end < min ? min : st.end }; render(); } onChange({ start: st.start, end: st.end, mode, final }); };
  function jumpTo(d) { const y = Number(d.slice(0, 4)); const m = Number(d.slice(5, 7)); const n = monthsShown(); const first = view.y * 12 + view.m; const cur = y * 12 + m; if (cur < first || cur > first + n - 1) view = { y, m }; }

  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b || !el.contains(b)) return; e.preventDefault();
    const act = b.dataset.act;
    if (min && act === 'rp-wk' && weekEnd(b.dataset.d) < min) return;
    if (act === 'rp-prev') { shift(-1); hover = null; render(); }
    else if (act === 'rp-next') { shift(1); hover = null; render(); }
    else if (act === 'rp-today') { view = { y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) }; render(); }
    else if (act === 'rp-day') { if (justDragged) return; st = pickDay(weekHeld() ? { ...st, picking: false } : st, b.dataset.d, mode); weekendFrom = null; hover = null; render(); emit(!st.picking); }
    else if (act === 'rp-wk') {                                   // a week number: the whole week, Monday to Sunday (a second one extends it)
      const mon = b.dataset.d;
      if (st.picking && mode === 'weeks') st = pickDay(st, mon, 'weeks');
      else if (mode === 'weeks') st = pickDay(newState(mon, mon, 'weeks'), mon, 'weeks');
      else if (st.picking) { const lo = st.anchor < mon ? st.anchor : mon; const hi = st.anchor < mon ? weekEnd(mon) : weekEnd(st.anchor); st = { start: lo, end: hi, anchor: null, picking: false }; }
      else st = { start: mon, end: weekEnd(mon), anchor: mon, picking: true };
      weekendFrom = null; hover = null; render(); emit(!st.picking);
    } else if (act === 'rp-weekend') {                             // a switch: on adds Saturday and Sunday, off puts the end back
      if (weekendFrom) { st = { start: st.start, end: weekendFrom, anchor: null, picking: false }; weekendFrom = null; }
      else { weekendFrom = st.end; st = { start: st.start, end: addDays(st.end, 2), anchor: null, picking: false }; }
      render(); emit(true);
    } else if (act === 'rp-count') { countHolidays = !countHolidays; try { localStorage.setItem('mp_count_holidays', countHolidays ? '1' : '0'); } catch { /* not remembered */ } render(); }
  });
  // mouse / pen: press on a day, drag to another day, release = the whole period (touch keeps tap-tap: a drag would scroll the page)
  let justDragged = false;
  const paintPreview = (r, hoverDay) => { hover = r; if (hover) hover.hoverDay = hoverDay; el.querySelectorAll('.rp-d[data-d]').forEach((x) => x.classList.toggle('pv', !!hover && x.dataset.d >= hover.start && x.dataset.d <= hover.end)); };
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    const c = e.target.closest('.rp-d[data-act="rp-day"]'); if (!c) return;
    drag = { from: c.dataset.d, to: c.dataset.d };
  });
  el.addEventListener('pointerover', (e) => {
    if (!drag) return;
    const c = e.target.closest('.rp-d[data-act="rp-day"]'); if (!c || c.dataset.d === drag.to) return;
    drag.to = c.dataset.d; el.classList.add('dragging');
    paintPreview(previewRange({ picking: true, anchor: drag.from }, drag.to, mode), drag.to);
  });
  const endDrag = (e) => {
    if (!drag) return;
    const d = drag; drag = null; el.classList.remove('dragging');
    const under = e && Number.isFinite(e.clientX) ? document.elementFromPoint(e.clientX, e.clientY) : null;      // where it was let go, even if no move event was seen on the way
    const at = under && under.closest && under.closest('.rp-d[data-act="rp-day"]'); if (at && el.contains(at)) d.to = at.dataset.d;
    if (d.to === d.from) return;                                        // no movement: it was a click, the click handler does the rest
    const r = previewRange({ picking: true, anchor: d.from }, d.to, mode); if (!r) return;
    st = { start: r.start, end: r.end, anchor: null, picking: false }; weekendFrom = null; hover = null;
    justDragged = true; setTimeout(() => { justDragged = false; }, 0);
    render(); emit(true);
  };
  document.addEventListener('pointerup', endDrag); document.addEventListener('pointercancel', () => { drag = null; el.classList.remove('dragging'); });
  el.addEventListener('pointerover', (e) => {
    if (drag || !open() || e.pointerType === 'touch') return;
    const c = e.target.closest('[data-d]'); const d = c && c.dataset.act === 'rp-day' ? c.dataset.d : null; if (!d || (hover && d === hover.hoverDay)) return;
    hover = previewRange(st, d, mode); if (hover) hover.hoverDay = d;
    el.querySelectorAll('.rp-d[data-d]').forEach((x) => x.classList.toggle('pv', !!hover && x.dataset.d >= hover.start && x.dataset.d <= hover.end));
  });
  el.addEventListener('pointerleave', () => { if (hover) { hover = null; el.querySelectorAll('.rp-d.pv').forEach((x) => x.classList.remove('pv')); } });
  window.addEventListener('resize', () => { if (el.isConnected) render(); });

  render();
  return {
    el,
    get range() { return { start: st.start, end: st.end }; },
    get picking() { return open(); },
    setRange(s, e2) { st = newState(s, e2 || s, mode); weekendFrom = null; jumpTo(st.start); render(); },
    setMode(m) { mode = m; st = withMode({ ...st, picking: false }, m); hover = null; render(); emit(true); },
    refresh() { render(); },
  };
}
