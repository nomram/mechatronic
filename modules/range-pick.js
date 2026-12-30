// The logic behind the booking calendar (pick a FROM and a TO date, like when booking a flight), as pure functions:
//   * a first click sets the start, a second click the end (in either order); in "weeks" mode a click means the whole week,
//     Monday to SUNDAY - so Saturday and Sunday always come with the week;
//   * describeRange() turns a range into the sentence shown under the calendar ("14 dagar · 2 veckor · v. 50-51");
//   * conflicts() finds the bookings of the same machine that overlap the range.
// Dates are plain 'YYYY-MM-DD' strings (Stockholm calendar days).
import { addDays, weekdayOf, isoWeek, dayInfo } from './holidays-se.js';
import { isoToStockholm } from './calendar-range.js';

export const weekStart = (d) => addDays(d, -((weekdayOf(d) + 6) % 7));
export const weekEnd = (d) => addDays(weekStart(d), 6);
export const isWeekend = (d) => { const w = weekdayOf(d); return w === 0 || w === 6; };
export const daysBetween = (a, b) => {
  const [y1, m1, d1] = a.split('-').map(Number); const [y2, m2, d2] = b.split('-').map(Number);
  const at = (y, m, d) => new Date(0).setUTCFullYear(y, m - 1, d);            // Date.UTC would read the year 2 as 1902
  return Math.round((at(y2, m2, d2) - at(y1, m1, d1)) / 86400000);
};

const snapStart = (d, mode) => (mode === 'weeks' ? weekStart(d) : d);
const snapEnd = (d, mode) => (mode === 'weeks' ? weekEnd(d) : d);

/** @typedef {{start:string, end:string, anchor:string|null, picking:boolean}} PickState */

/** @returns {PickState} */
export const newState = (start, end, mode = 'days') => ({ start: snapStart(start, mode), end: snapEnd(end || start, mode), anchor: null, picking: false });

/** one click on a day (or on a week number: pass any day of that week with mode 'weeks') */
export function pickDay(s, day, mode = 'days') {
  if (!s.picking) return { start: snapStart(day, mode), end: snapEnd(day, mode), anchor: day, picking: true };
  const lo = s.anchor <= day ? s.anchor : day; const hi = s.anchor <= day ? day : s.anchor;
  return { start: snapStart(lo, mode), end: snapEnd(hi, mode), anchor: null, picking: false };
}

/** what the range would be if the second click landed on `hover` (null when nothing is being picked) */
export function previewRange(s, hover, mode = 'days') {
  if (!s.picking || !hover) return null;
  const lo = s.anchor <= hover ? s.anchor : hover; const hi = s.anchor <= hover ? hover : s.anchor;
  return { start: snapStart(lo, mode), end: snapEnd(hi, mode) };
}

/** switching between days and weeks re-snaps the chosen range */
export const withMode = (s, mode) => newState(s.start, s.end, mode);

const WD = ['söndag', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag'];
const WD_SHORT = ['sön', 'mån', 'tis', 'ons', 'tors', 'fre', 'lör'];
const MON = ['jan', 'feb', 'mars', 'april', 'maj', 'juni', 'juli', 'aug', 'sep', 'okt', 'nov', 'dec'];
export const longDate = (d) => `${WD_SHORT[weekdayOf(d)]} ${Number(d.slice(8))} ${MON[Number(d.slice(5, 7)) - 1]}`;
export const weekdayName = (d) => WD[weekdayOf(d)];

/** @returns {{days:number, weeks:number|null, weekLabel:string, weekendDays:number, redDays:number, text:string}} */
export function describeRange(start, end) {
  if (!start || !end || end < start) return { days: 0, weeks: null, weekLabel: '', weekendDays: 0, redDays: 0, text: '' };
  const days = daysBetween(start, end) + 1;
  const whole = weekStart(start) === start && weekEnd(end) === end;
  const w1 = isoWeek(start); const w2 = isoWeek(end);
  const weekLabel = w1 === w2 ? `v. ${w1}` : `v. ${w1}-${w2}`;
  let weekendDays = 0; let redDays = 0;
  for (let i = 0, d = start; i < days && i < 800; i++, d = addDays(d, 1)) { if (isWeekend(d)) weekendDays++; if (dayInfo(d).red && !(weekdayOf(d) === 0)) redDays++; }
  const weeks = whole ? days / 7 : null;
  const span = start === end ? longDate(start) : `${longDate(start)} - ${longDate(end)}`;
  const parts = [`${days} ${days === 1 ? 'dag' : 'dagar'}`];
  if (weeks) parts.push(`${weeks} ${weeks === 1 ? 'vecka' : 'veckor'}`);
  parts.push(weekLabel);
  return { days, weeks, weekLabel, weekendDays, redDays, span, text: `${span} · ${parts.join(' · ')}` };
}

/** the days off inside a range (Saturday, Sunday, public holidays), each once, with the holiday's name: for showing the calculation */
export function freeDayList(start, end) {
  const out = [];
  if (!start || !end || end < start) return out;
  const days = daysBetween(start, end) + 1;
  for (let i = 0, d = start; i < days && i < 800; i++, d = addDays(d, 1)) { const info = dayInfo(d); if (isWeekend(d) || info.red) out.push({ day: d, text: `${longDate(d)}${info.name ? ' (' + info.name + ')' : ''}` }); }
  return out;
}

/**
 * Rental days: every calendar day counted as is, then the days off taken away (Saturday, Sunday and public holidays - each day once, even when a
 * holiday falls on a Saturday). With countHolidays the days off stay in. A range of 14 days with 4 days off is 10 rental days.
 * @returns {{days:number, freeDays:number, rentDays:number}}
 */
export function rentalDays(start, end, { countHolidays = false } = {}) {
  if (!start || !end || end < start) return { days: 0, freeDays: 0, rentDays: 0 };
  const days = daysBetween(start, end) + 1;
  let freeDays = 0;
  for (let i = 0, d = start; i < days && i < 800; i++, d = addDays(d, 1)) if (isWeekend(d) || dayInfo(d).red) freeDays++;
  return { days, freeDays, rentDays: countHolidays ? days : days - freeDays };
}

/** first and last calendar day (Stockholm) an event touches; an end at exactly midnight belongs to the day before */
export function eventDaySpan(ev) {
  const a = isoToStockholm(ev.starts_at); const b = isoToStockholm(ev.ends_at);
  let last = b.time === '00:00' ? addDays(b.date, -1) : b.date;
  if (last < a.date) last = a.date;
  return { first: a.date, last };
}

/** bookings (not cancelled) that share a day with the range; pass only the machine's own events */
export function conflicts(start, end, events, { ignoreId = null } = {}) {
  if (!start || !end) return [];
  return events.filter((e) => !e.cancelled_at && e.id !== ignoreId).map((e) => ({ e, ...eventDaySpan(e) })).filter((x) => x.first <= end && x.last >= start)
    .sort((a, b) => (a.first < b.first ? -1 : 1)).map((x) => ({ id: x.e.id, kind: x.e.kind, title: x.e.title || '', first: x.first, last: x.last }));
}

/** days of the machine's bookings as a map date -> kind (for the dots in the picker); rental/service win over reserved */
export function busyDays(events, { ignoreId = null, from, to } = {}) {
  const out = new Map();
  for (const e of events) {
    if (e.cancelled_at || e.id === ignoreId) continue;
    const { first, last } = eventDaySpan(e);
    for (let d = first < from ? from : first, n = 0; d <= last && d <= to && n < 800; d = addDays(d, 1), n++) {
      if (out.get(d) !== 'rental' && out.get(d) !== 'service') out.set(d, e.kind);
    }
  }
  return out;
}
