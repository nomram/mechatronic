// Date maths for the calendar: month grids, drag selections, and date+time <-> timestamp conversion in Swedish time.
// Dates are plain 'YYYY-MM-DD' strings and times 'HH:MM'; timestamps are ISO strings in UTC. Conversion goes through
// Intl with the Europe/Stockholm zone, so summer/winter time is always right and there is no date library.

import { addDays, weekdayOf } from './holidays-se.js';

export const TZ = 'Europe/Stockholm';

const pad = (n) => String(n).padStart(2, '0');

/** The offset of Stockholm from UTC (in ms) at the given UTC instant. */
function zoneOffsetMs(utcMs) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** 'YYYY-MM-DD' + 'HH:MM' read as Stockholm wall-clock time -> ISO UTC string. */
export function stockholmToIso(date, time = '00:00') {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  // two passes settle the offset even right at a daylight-saving change
  let t = guess - zoneOffsetMs(guess);
  t = guess - zoneOffsetMs(t);
  return new Date(t).toISOString();
}

/** ISO UTC string -> { date: 'YYYY-MM-DD', time: 'HH:MM' } in Stockholm. */
export function isoToStockholm(iso) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** Today's date in Stockholm as 'YYYY-MM-DD' (not the browser's zone). */
export const todayStockholm = (now = new Date()) => isoToStockholm(now.toISOString()).date;

/** the first and last calendar day of a booking, as people mean them. Times are stored in UTC, where the 28th begins on the 27th at 23:00. */
export function eventDays(ev) {
  const from = isoToStockholm(new Date(ev.starts_at).toISOString()).date;
  const to = isoToStockholm(new Date(new Date(ev.ends_at).getTime() - 1).toISOString()).date;
  return { from, to: to < from ? from : to };
}

/** Two dragged days in any order -> an inclusive { start, end } range. */
export function normalizeRange(a, b) {
  return a <= b ? { start: a, end: b } : { start: b, end: a };
}

/**
 * The form values of the "exact time" dialog -> timestamps. An all-day range covers whole days, ending at the start of
 * the day AFTER the last one (so "3-5 Dec" blocks the 3rd, 4th and 5th completely).
 */
export function buildEventRange({ startDate, startTime = '08:00', endDate, endTime = '16:00', allDay = false }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(endDate || '')) throw new Error('Ange datum');
  if (endDate < startDate) throw new Error('Slutet måste vara efter starten');
  if (allDay) return { starts_at: stockholmToIso(startDate, '00:00'), ends_at: stockholmToIso(addDays(endDate, 1), '00:00'), all_day: true };
  if (!/^\d{2}:\d{2}$/.test(startTime || '') || !/^\d{2}:\d{2}$/.test(endTime || '')) throw new Error('Ange tid');
  const starts_at = stockholmToIso(startDate, startTime);
  const ends_at = stockholmToIso(endDate, endTime);
  if (new Date(ends_at) <= new Date(starts_at)) throw new Error('Slutet måste vara efter starten');
  return { starts_at, ends_at, all_day: false };
}

/** What a booking made by hand may span: a sensible year, and at most what the database takes. Throws with a Swedish sentence. */
export function checkBookingDates(startDate, endDate, today = todayStockholm()) {
  const last = Number(today.slice(0, 4)) + 5;
  for (const d of [startDate, endDate]) { const y = Number(String(d).slice(0, 4)); if (!(y >= 2020 && y <= last)) throw new Error(`Ange ett datum mellan 2020 och ${last}.`); }
  if ((Date.parse(endDate) - Date.parse(startDate)) / 864e5 > 798) throw new Error('En bokning kan vara högst 800 dagar.');
}

/** Weeks (Monday first) covering a month: array of arrays of 7 'YYYY-MM-DD' strings. */
export function monthGrid(year, month /* 1-12 */) {
  const first = `${year}-${pad(month)}-01`;
  const offset = (weekdayOf(first) + 6) % 7; // Monday = 0
  let d = addDays(first, -offset);
  const monthEnd = addDays(month === 12 ? `${year + 1}-01-01` : `${year}-${pad(month + 1)}-01`, -1);
  const weeks = [];
  while (d <= monthEnd) {
    const row = [];
    for (let i = 0; i < 7; i++) { row.push(d); d = addDays(d, 1); }
    weeks.push(row);
  }
  return weeks;
}

/** The 7 days (Monday first) of the week containing a date. */
export function weekDays(isoDate) {
  const offset = (weekdayOf(isoDate) + 6) % 7;
  const start = addDays(isoDate, -offset);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Does an event (timestamps) touch the given Stockholm calendar day? */
export function eventOnDay(ev, isoDay) {
  const dayStart = new Date(stockholmToIso(isoDay, '00:00')).getTime();
  const dayEnd = new Date(stockholmToIso(addDays(isoDay, 1), '00:00')).getTime();
  return new Date(ev.starts_at).getTime() < dayEnd && new Date(ev.ends_at).getTime() > dayStart;
}

const MONTHS = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
export const monthName = (m) => MONTHS[m - 1];
const SHORT = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

/** '3 dec' / '3 dec 2026' */
export function prettyDate(iso, { year = false } = {}) {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${SHORT[m - 1]}${year ? ` ${y}` : ''}`;
}

/** the Stockholm day of a date or a timestamp */
export const dayOf = (v) => (String(v).length > 10 ? isoToStockholm(v).date : String(v));
/** '3 dec', with the year when it is not this one */
export const shortDay = (v, today = todayStockholm()) => (v ? prettyDate(dayOf(v), { year: dayOf(v).slice(0, 4) !== today.slice(0, 4) }) : '');
/** the same for where a period ends: an end at midnight belongs to the day before */
export const lastShortDay = (v, today = todayStockholm()) => shortDay(v && String(v).length > 10 ? new Date(Date.parse(v) - 1000).toISOString() : v, today);

/** '3 dec 08:00 – 5 dec 16:00' (or '3–5 dec' for all-day events), Stockholm time. */
export function formatRange(ev) {
  const a = isoToStockholm(ev.starts_at);
  const b = isoToStockholm(ev.ends_at);
  if (ev.all_day) {
    const last = addDays(b.date, -1);
    return a.date === last ? prettyDate(a.date) : `${prettyDate(a.date)} – ${prettyDate(last)}`;
  }
  return a.date === b.date
    ? `${prettyDate(a.date)} ${a.time}–${b.time}`
    : `${prettyDate(a.date)} ${a.time} – ${prettyDate(b.date)} ${b.time}`;
}
