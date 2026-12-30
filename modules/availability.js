// What a customer (and a mechanic) needs to know about a machine's availability, derived from its calendar events.
// Pure: takes a list of events and "now", returns a small summary. The database computes the same thing for the
// public page (public_machine() in schema.sql); this module is for the logged-in views and for tests of the rule.
//
// Event kinds: 'rental' (rented out), 'service' (being serviced / inspected), 'reserved' (booked ahead).
// A reservation that covers "now" reads as "reserverad": the machine is promised to somebody, so it is not free. A rental, service or running
// inspection says more and goes first. "until" of a rental is where the renting ends, also when a reservation follows (see bookedAfter).
// A machine is "busy" while any rental or service event covers "now"; the busy period runs to the END of the LATEST
// event that is chained to it (events that start before the previous one ends), so back-to-back bookings read as one
// period. daysRemaining counts whole days up to that end, rounding up, so "1 dag kvar" lasts until the minute it is free.
// A machine with an unfinished INCOMING inspection is standing in the workshop: it reads as service ("Besiktas"), never as free.

const DAY = 86400000;

const ts = (v) => (v instanceof Date ? v.getTime() : new Date(v).getTime());

/**
 * @param {{kind:string, starts_at:string|Date, ends_at:string|Date}[]} events
 * @param {Date} [now]
 * @param {{inspecting?:boolean}} [o] inspecting: an incoming inspection is running or paused
 * @returns {{state:'ledig'|'uthyrd'|'service'|'reserverad', until:Date|null, daysRemaining:number|null, nextStart:Date|null, nextKind:string|null}}
 */
export function availability(events = [], now = new Date(), { inspecting = false } = {}) {
  const t = now.getTime();
  const all = events
    .filter((e) => ['rental', 'service', 'reserved'].includes(e.kind) && Number.isFinite(ts(e.starts_at)) && Number.isFinite(ts(e.ends_at)) && ts(e.ends_at) > ts(e.starts_at))
    .map((e) => ({ kind: e.kind, s: ts(e.starts_at), e: ts(e.ends_at) }))
    .sort((a, b) => a.s - b.s);

  const covers = (b) => b.s <= t && b.e > t;
  const firm = all.filter((b) => b.kind !== 'reserved');
  const reserved = !inspecting && !firm.some(covers) && all.some(covers);
  const blocking = reserved ? all : firm;
  const current = blocking.find(covers);
  const upcoming = all.find((b) => b.s > t);
  const base = {
    nextStart: upcoming ? new Date(upcoming.s) : null,
    nextKind: upcoming ? upcoming.kind : null,
  };
  if (!current) return inspecting ? { state: 'service', until: null, daysRemaining: null, inspecting: true, ...base } : { state: 'ledig', until: null, daysRemaining: null, ...base };

  // follow a chain of overlapping / touching events so the end shown is when the machine is really free
  let end = current.e;
  for (const b of blocking) if (b.s <= end && b.e > end) end = b.e;
  // the state label comes from the event that covers now (service wins if both cover it: it is the stricter fact)
  const state = reserved ? 'reserverad' : blocking.some((b) => covers(b) && b.kind === 'service') ? 'service' : 'uthyrd';
  return { state, until: new Date(end), daysRemaining: Math.max(1, Math.ceil((end - t) / DAY)), ...base };
}

export function daysRemainingLabel(n) {
  if (n === null || n === undefined) return '';
  return n === 1 ? '1 dag kvar' : `${n} dagar kvar`;
}

export const STATE_LABEL = { ledig: 'Ledig', uthyrd: 'Uthyrd', service: 'På service', reserverad: 'Reserverad' };
/** the words for a summary in the API shape */
export const stateLabel = (a) => (a.inspecting ? 'Besiktas' : STATE_LABEL[a.state]);

/** the colour of the badge */
export const stateClass = (a) => ({ ledig: 'ok', service: 'service', reserverad: 'reserved' }[(a || {}).state || 'ledig'] || 'rental');
/** (API shape) rented or on service, and reserved for somebody the moment that ends: then it is not "free again" */
export const bookedAfter = (a) => !!a && a.state !== 'reserverad' && a.next_kind === 'reserved' && !!a.until && !!a.next_start && ts(a.next_start) <= ts(a.until);

/** The same summary in the shape the database and the API use (snake_case, ISO strings). */
export function toApiShape(a) {
  return { state: a.state, until: a.until ? a.until.toISOString() : null, days_remaining: a.daysRemaining, next_start: a.nextStart ? a.nextStart.toISOString() : null, next_kind: a.nextKind, ...(a.inspecting ? { inspecting: true } : {}) };
}
