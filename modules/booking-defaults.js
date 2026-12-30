// Sensible first choices for a booking, so that most bookings need one choice (the machine) and a press on save. Everything here is a suggestion that
// the person can change. Shared by the staff's booking dialog, the customer's request and the admin's list of requests. Pure functions, no DOM.
import { addDays, dayInfo } from './holidays-se.js';
import { daysBetween, eventDaySpan } from './range-pick.js';
import { optionsOf, takenBy } from './booking-extras.js';

/** the lengths offered as one press */
export const LENGTHS = [[1, '1 dag'], [7, '1 vecka'], [14, '2 veckor'], [28, '4 veckor']];
/** a visit to the workshop is a day, a rental a week */
export const usualDays = (kind) => (kind === 'service' ? 1 : 7);

const isOff = (d) => { const i = dayInfo(d); return i.red || i.weekend; };
/** the day itself, or the next one that is not a Saturday, Sunday or public holiday */
export function workday(d) { for (let n = 0; n < 15 && isOff(d); n++) d = addDays(d, 1); return d; }
export const nextWorkday = (d) => workday(addDays(d, 1));

/**
 * The first period of `days` days, on or after `from`, that touches none of the busy periods. It starts on a working day.
 * @param {{starts_at:string, ends_at:string, cancelled_at?:string|null}[]} busy
 * @returns {{start:string, end:string}|null} null when there is none within `horizon` days
 */
export function firstFree(busy, { from, days = 7, horizon = 730 }) {
  const spans = (busy || []).filter((e) => !e.cancelled_at).map(eventDaySpan); const last = addDays(from, horizon);
  for (let start = workday(from); start <= last; start = workday(start)) {
    const end = addDays(start, days - 1);
    const hits = spans.filter((s) => s.first <= end && s.last >= start);
    if (!hits.length) return { start, end };
    start = addDays(hits.reduce((m, s) => (s.last > m ? s.last : m), start), 1);
  }
  return null;
}

/** the equipment that sits on this machine and is rented out with it: `items` are the models the machine's own options name, `extras` the rest (ids) */
export function mountedGear(machines, host, skip = () => false) {
  const items = []; const extras = [];
  if (!host) return { items, extras };
  const named = new Set(optionsOf({ options: host.model_options }).items.map((i) => i.model));
  for (const m of machines || []) {
    if (m.host_id !== host.id || m.archived_at || m.model_category !== 'utrustning' || skip(m)) continue;
    if (named.has(m.model_code) && !items.includes(m.model_code)) items.push(m.model_code); else extras.push(m.id);
  }
  return { items, extras };
}

/** another unit of the same model that is free in the period, else null */
export const sameModelFree = (machines, events, machine, startIso, endIso) => (machine && (machines || []).find((m) => m.id !== machine.id && m.model_code === machine.model_code && !m.archived_at && !takenBy(events, m.id, startIso, endIso).length)) || null;

/** the customer's "Typ av hyra" follows from the dates */
export const rentTypeOf = (start, end, open = false) => (open ? 'tillsvidare' : daysBetween(start, end) + 1 >= 7 ? 'vecka' : 'dag');

/** earlier titles, the latest first, each once: to pick from instead of typing a customer's name again */
export function titlesOf(events, max = 30) {
  const seen = new Map();
  for (const e of (events || []).slice().sort((a, b) => (a.starts_at < b.starts_at ? 1 : -1))) {
    const t = String(e.title || '').trim(); if (t && t !== 'Bokning' && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
  }
  return [...seen.values()].slice(0, max);
}
