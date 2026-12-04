// Lays out the bookings of one calendar week as bars across the day cells (like Google Calendar): a booking over several days is ONE bar
// that keeps the same row on every day it covers, so it reads as one block. A bar that began in the previous week (or goes on into the next)
// is "open" on that side - the border is left off there, to show that it continues.
import { eventDaySpan } from './range-pick.js';

/**
 * @param {string[]} days seven 'YYYY-MM-DD' strings, Monday first
 * @param {{id:string, starts_at:string, ends_at:string, cancelled_at?:string|null}[]} events
 * @param {number} maxLanes rows shown; bars beyond that are counted per day in `hidden`
 * @returns {{segments:{ev:object, c0:number, c1:number, cl:boolean, cr:boolean, lane:number}[], hidden:number[], lanes:number}}
 */
export function layoutWeek(days, events, maxLanes = 3) {
  const first = days[0]; const last = days[6];
  const items = [];
  for (const ev of events) {
    if (ev.cancelled_at) continue;
    const s = eventDaySpan(ev);
    if (s.last < first || s.first > last) continue;
    const c0 = s.first < first ? 0 : days.indexOf(s.first); const c1 = s.last > last ? 6 : days.indexOf(s.last);
    items.push({ ev, c0, c1, cl: s.first < first, cr: s.last > last, len: s.last > s.first ? 1 : 0, start: new Date(ev.starts_at).getTime() });
  }
  // earlier start first, longer first (so long bars take the top rows), then by time for a stable order
  items.sort((a, b) => a.c0 - b.c0 || (b.c1 - b.c0) - (a.c1 - a.c0) || a.start - b.start || (a.ev.id < b.ev.id ? -1 : 1));
  const laneEnd = []; const segments = []; const hidden = [0, 0, 0, 0, 0, 0, 0];
  for (const it of items) {
    let lane = laneEnd.findIndex((end) => end < it.c0);
    if (lane < 0) { lane = laneEnd.length; laneEnd.push(-1); }
    laneEnd[lane] = it.c1;
    if (lane >= maxLanes) { for (let c = it.c0; c <= it.c1; c++) hidden[c]++; continue; }
    segments.push({ ev: it.ev, c0: it.c0, c1: it.c1, cl: it.cl, cr: it.cr, lane });
  }
  return { segments, hidden, lanes: Math.min(laneEnd.length, maxLanes) };
}
