// What a CUSTOMER (användare / partner) may know about a machine: available, rented or reserved - and nothing about who, why in detail, or what for.
// The database does this in supabase/schema.sql (customer_state, customer_calendar); the demo backend uses this same file, and the two are tested against each other's rules.
import { availability } from './availability.js';
import { isoToStockholm, stockholmToIso } from './calendar-range.js';

const DAY = 86400000;
export const DEFAULT_BUFFER_DAYS = 3;

/** The day `days` working days after `from` (Saturday and Sunday do not count; public holidays are not known). */
export function addWorkingDays(from, days) {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  let n = 0;
  while (n < Math.max(0, Number(days) || 0)) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) n++; }
  return d;
}
const ts = (v) => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v));
// days are days in Sweden: an end at midnight belongs to the day before, and the whole last day of the inspection counts
const bufferUntil = (endsAt, buffer) => addWorkingDays(new Date(`${isoToStockholm(new Date(ts(endsAt) - 1000).toISOString()).date}T00:00:00Z`), buffer);
const endOfBuffer = (endsAt, buffer) => new Date(stockholmToIso(new Date(bufferUntil(endsAt, buffer).getTime() + DAY).toISOString().slice(0, 10), '00:00'));

/** Short, neutral explanations of the words a customer sees. */
export const TERMS = {
  ledig: ['Ledig', 'Maskinen kan bokas.'],
  uthyrd: ['Uthyrd', 'Maskinen är uthyrd just nu.'],
  reserverad: ['Reserverad', 'Maskinen går inte att boka just nu. Det kan bero på att den är bokad, transporteras, kontrolleras eller är på service.'],
  bokad: ['Bokad', 'Någon har bokat maskinen.'],
  transport: ['Transport', 'Maskinen är på väg till eller från en kund.'],
  kontroll: ['Kontroll', 'En mekaniker går igenom maskinen efter uthyrning. Den kommer tillbaka i maskinparken när kontrollen är klar.'],
  service: ['Service', 'Maskinen servas i verkstaden.'],
  tillsvidare: ['Tillsvidare', 'Maskinen hyrs tills vidare, utan bestämt slutdatum.'],
};

/**
 * opts: { events (calendar events of this machine), requests (booking requests naming this machine), inspecting, releasedAt, bufferDays, defaultBuffer }
 * -> { state: 'ledig'|'uthyrd'|'reserverad', why: null|'bokad'|'transport'|'kontroll'|'service', until: ISO|null, open: boolean, nextStart: ISO|null }
 */
export function customerState({ events = [], requests = [], inspecting = false, releasedAt = null, bufferDays = null, defaultBuffer = DEFAULT_BUFFER_DAYS } = {}, now = new Date()) {
  const t = now.getTime();
  const live = events.filter((e) => !e.cancelled_at);
  const nexts = live.filter((e) => ['rental', 'service', 'reserved'].includes(e.kind) && ts(e.starts_at) > t).map((e) => ts(e.starts_at));
  const nextStart = nexts.length ? new Date(Math.min(...nexts)).toISOString() : null;
  const av = availability(live, now, { inspecting });

  if (av.state === 'uthyrd') {
    const open = live.some((e) => e.kind === 'rental' && e.open_ended && ts(e.starts_at) <= t && ts(e.ends_at) > t);
    return { state: 'uthyrd', why: null, until: open || !av.until ? null : new Date(av.until).toISOString(), open, nextStart };
  }
  if (av.state === 'service') return { state: 'reserverad', why: av.inspecting ? 'kontroll' : 'service', until: av.until ? new Date(av.until).toISOString() : null, open: false, nextStart };
  if (requests.some((r) => r.status === 'kontroll_klar' || r.status === 'skickad')) return { state: 'reserverad', why: 'transport', until: null, open: false, nextStart };
  const res = live.filter((e) => e.kind === 'reserved' && ts(e.starts_at) <= t && ts(e.ends_at) > t);
  if (res.length) return { state: 'reserverad', why: 'bokad', until: new Date(Math.min(...res.map((e) => ts(e.ends_at)))).toISOString(), open: false, nextStart };

  const ended = live.filter((e) => e.kind === 'rental' && ts(e.ends_at) <= t).map((e) => ts(e.ends_at));
  if (ended.length) {
    const last = Math.max(...ended);
    if (!releasedAt || ts(releasedAt) < last) {
      const buf = bufferDays ?? defaultBuffer;
      if (t < endOfBuffer(last, buf).getTime()) return { state: 'reserverad', why: 'kontroll', until: bufferUntil(last, buf).toISOString().slice(0, 10), open: false, nextStart };
    }
  }
  return { state: 'ledig', why: null, until: null, open: false, nextStart };
}

/** The periods a customer sees in the calendar between two dates: rented / reserved, and the inspection days after a rental. No names, no notes. */
export function customerPeriods({ machine, events = [], from, to, releasedAt = null, bufferDays = null, defaultBuffer = DEFAULT_BUFFER_DAYS }) {
  const f = ts(from), e = ts(to); const out = [];
  for (const ev of events) {
    if (ev.cancelled_at) continue;
    const s = ts(ev.starts_at), en = ts(ev.ends_at);
    if (s < e && en > f) out.push({ machine_id: machine.id, number: machine.number, kind: ev.kind === 'rental' ? 'uthyrd' : 'reserverad', why: ev.kind === 'rental' ? 'hyrd' : ev.kind === 'service' ? 'service' : 'bokad', starts_at: new Date(s).toISOString(), ends_at: new Date(en).toISOString(), open: !!ev.open_ended });
    if (ev.kind === 'rental' && !ev.open_ended && (!releasedAt || ts(releasedAt) < en)) {
      const bs = en, be = endOfBuffer(en, bufferDays ?? defaultBuffer).getTime();
      if (bs < e && be > f) out.push({ machine_id: machine.id, number: machine.number, kind: 'reserverad', why: 'kontroll', starts_at: new Date(bs).toISOString(), ends_at: new Date(be).toISOString(), open: false });
    }
  }
  return out.sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

// ---- the steps of a booking, shared by the staff screen and the customer's "Mina bokningar" ----------------------------------------------
export const STAGES = ['ny', 'godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll', 'avslutad'];
export const STAGE_LABEL = { ny: 'Ny', godkand: 'Godkänd', kontroll_klar: 'Kontroll klar', skickad: 'Skickad', uthyrd: 'Uthyrd', aterlamnad: 'Återlämnad', pa_kontroll: 'På kontroll', avslutad: 'Avslutad', avvisad: 'Avvisad', avbruten: 'Avbruten' };
// what the customer is told about each step
export const STAGE_TEXT = {
  ny: 'Vi har tagit emot din förfrågan och återkommer.',
  godkand: 'Vi har godkänt din bokning. En mekaniker kontrollerar utrustningen innan den skickas ut.',
  kontroll_klar: 'Utrustningen är kontrollerad och görs redo för transport.',
  skickad: 'Maskinen är skickad.',
  uthyrd: 'Maskinen är uthyrd till dig.',
  aterlamnad: 'Tack! En mekaniker kontrollerar maskinen nu och den kommer tillbaka till maskinparken efter kontrollen.',
  pa_kontroll: 'En mekaniker kontrollerar maskinen nu och den kommer tillbaka till maskinparken efter kontrollen.',
  avslutad: 'Klart. Tack för hyran.',
  avvisad: 'Vi kunde tyvärr inte erbjuda den här bokningen.',
  avbruten: 'Förfrågan är avbruten.',
};
// the next step(s) staff can take from a step (same table as set_booking_stage in the database)
export const NEXT_STAGES = {
  ny: ['godkand', 'avvisad'], godkand: ['kontroll_klar', 'skickad', 'avbruten'], kontroll_klar: ['skickad', 'uthyrd', 'avbruten'], skickad: ['uthyrd', 'aterlamnad', 'avbruten'],
  uthyrd: ['aterlamnad'], aterlamnad: ['pa_kontroll', 'avslutad'], pa_kontroll: ['avslutad'], avslutad: [], avvisad: [], avbruten: [],
};
// a booking in these steps gives the customer the manual (and, later, the position of the machine)
export const ACCESS_STAGES = ['godkand', 'kontroll_klar', 'skickad', 'uthyrd'];
// approved and not yet finished: the booking belongs to a request, and is only changed through it
export const HELD_STAGES = ['godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll'];
// out on a job: the account cannot be removed by its owner
export const OUT_STAGES = ['kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll'];
// names only an administrator may carry
export const RESERVED_NAMES = ['admin', 'administratör', 'administrator', 'system'];
export const RENT_TYPES = { dag: 'Dag', vecka: 'Vecka', tillsvidare: 'Tillsvidare' };
export const PHONE_RE = /^\+?[0-9][0-9 ()-]{6,18}$/;
