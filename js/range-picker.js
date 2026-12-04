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
export function createRangePicker({ start, end, mode = 'days', events = () => [], ignoreId = null, onChange = () => {} }) {
  const el = document.createElement('div'); el.className = 'rp';
  let st = newState(start, end || start, mode);
  let view = { y: Number(st.start.slice(0, 4)), m: Number(st.start.slice(5, 7)) };
  let hover = null;
  const today = todayStockholm();
  const monthsShown = () => (el.clientWidth >= 520 || (!el.clientWidth && window.innerWidth >= 700) ? 2 : 1);
  const shift = (n) => { const d = new Date(Date.UTC(view.y, view.m - 1 + n, 1)); view = { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 }; };

  function monthHtml(y, m, busy) {
    const prefix = `${y}-${String(m).padStart(2, '0')}`;
    const rows = monthGrid(y, m).map((w) => html`<button type="button" class="rp-wk" data-act="rp-wk" data-d="${w[0]}" aria-label="Vecka ${isoWeek(w[0])}, markera hela veckan">${isoWeek(w[0])}</button>${w.map((d, i) => {
      if (!d.startsWith(prefix)) return html`<span class="rp-d blank"></span>`;
      const info = dayInfo(d); const b = busy.get(d);
      const inR = !st.picking && d >= st.start && d <= st.end; const pv = hover && d >= hover.start && d <= hover.end;
      const isS = !st.picking ? d === st.start : d === st.anchor; const isE = !st.picking && d === st.end;
      const cls = ['rp-d', i >= 5 ? 'we' : '', info.red ? 'red' : '', d === today ? 'today' : '', inR ? 'in' : '', pv ? 'pv' : '', isS ? 's' : '', isE ? 'e' : '', i === 0 ? 'mon' : '', i === 6 ? 'sun' : '', b ? `busy b-${b}` : ''].filter(Boolean).join(' ');
      const label = `${weekdayName(d)} ${Number(d.slice(8))} ${monthName(m)}${info.name ? ', ' + info.name : ''}${b ? ', ' + KIND[b] : ''}`;
      return html`<button type="button" class="${cls}" data-act="rp-day" data-d="${d}" aria-label="${label}" aria-pressed="${isS || isE}" title="${info.name || ''}">${Number(d.slice(8))}</button>`;
    })}`);
    return html`<div class="rp-m"><div class="rp-mt">${monthName(m)} ${y}</div>
      <div class="rp-g"><span class="rp-h">v.</span>${WD.map((d, i) => html`<span class="rp-h ${i >= 5 ? 'we' : ''}">${d}</span>`)}${rows}</div></div>`;
  }

  function summary() {
    const hasRange = !st.picking;
    if (st.picking) return html`<div class="rp-sum"><b>${mode === 'weeks' ? 'Välj sista veckan' : 'Välj slutdatum'}</b> <span class="muted">Start: ${longDate(st.start)}. Tryck på samma ${mode === 'weeks' ? 'vecka' : 'dag'} igen för bara ${mode === 'weeks' ? 'den' : 'en dag'}.</span></div>`;
    const d = describeRange(st.start, st.end);
    const cs = hasRange ? conflicts(st.start, st.end, events(), { ignoreId }) : [];
    const endsFriday = weekdayOf(st.end) === 5 && st.start <= st.end;
    return html`<div class="rp-sum"><b>${d.text}</b>
      ${d.weekendDays && !d.weeks ? html`<span class="muted"> · ${d.weekendDays} ${d.weekendDays === 1 ? 'helgdag' : 'helgdagar'} ingår</span>` : ''}
      ${endsFriday && d.days > 1 ? html` <button type="button" class="btn text rp-add" data-act="rp-weekend">Inkludera lördag och söndag</button>` : ''}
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

  const emit = (final) => onChange({ start: st.start, end: st.end, mode, final });
  function jumpTo(d) { const y = Number(d.slice(0, 4)); const m = Number(d.slice(5, 7)); const n = monthsShown(); const first = view.y * 12 + view.m; const cur = y * 12 + m; if (cur < first || cur > first + n - 1) view = { y, m }; }

  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b || !el.contains(b)) return; e.preventDefault();
    const act = b.dataset.act;
    if (act === 'rp-prev') { shift(-1); hover = null; render(); }
    else if (act === 'rp-next') { shift(1); hover = null; render(); }
    else if (act === 'rp-today') { view = { y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) }; render(); }
    else if (act === 'rp-day') { st = pickDay(st, b.dataset.d, mode); hover = null; render(); emit(!st.picking); }
    else if (act === 'rp-wk') {                                   // a week number: the whole week, Monday to Sunday (a second one extends it)
      const mon = b.dataset.d;
      if (st.picking && mode === 'weeks') st = pickDay(st, mon, 'weeks');
      else if (mode === 'weeks') st = pickDay(newState(mon, mon, 'weeks'), mon, 'weeks');
      else if (st.picking) { const lo = st.anchor < mon ? st.anchor : mon; const hi = st.anchor < mon ? weekEnd(mon) : weekEnd(st.anchor); st = { start: lo, end: hi, anchor: null, picking: false }; }
      else st = { start: mon, end: weekEnd(mon), anchor: mon, picking: true };
      hover = null; render(); emit(!st.picking);
    } else if (act === 'rp-weekend') { st = { start: st.start, end: addDays(st.end, 2), anchor: null, picking: false }; render(); emit(true); }
  });
  el.addEventListener('pointerover', (e) => {
    if (!st.picking || e.pointerType === 'touch') return;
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
    get picking() { return st.picking; },
    setRange(s, e2) { st = newState(s, e2 || s, mode); jumpTo(st.start); render(); },
    setMode(m) { mode = m; st = withMode({ ...st, picking: false }, m); hover = null; render(); emit(true); },
    refresh() { render(); },
  };
}
