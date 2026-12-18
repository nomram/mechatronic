// The history of one booking, in plain Swedish: who changed it, when, and from what to what.
// Input: the rows of public.event_history() (the tamper-evident audit log): { id, ts, actor_name, action, details }.
import { isoToStockholm, prettyDate } from './calendar-range.js';
import { addDays } from './holidays-se.js';

const KIND = { rental: 'Uthyrning', service: 'Service / besiktning', reserved: 'Reserverad' };
const clip = (t, n = 80) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const quoted = (t) => (String(t ?? '').trim() ? `"${clip(t)}"` : 'ingen');

/** "18 dec 14:32" in Stockholm time */
export function whenText(iso) {
  const p = isoToStockholm(iso);
  return `${prettyDate(p.date, { year: p.date.slice(0, 4) !== isoToStockholm(new Date().toISOString()).date.slice(0, 4) })} ${p.time}`;
}

/** one point in time: a whole day (all-day bookings, where the end is the day after the last day) or a day and a time */
function pointText(iso, { allDay, isEnd }) {
  if (!iso) return 'okänt';
  const p = isoToStockholm(iso);
  if (allDay) return prettyDate(isEnd ? addDays(p.date, -1) : p.date);
  return `${prettyDate(p.date)} ${p.time}`;
}

const yesNo = (v) => (v ? 'ja' : 'nej');

/** the readable lines of one change */
export function changeLines(row, { allDay = false } = {}) {
  const d = row.details || {};
  if (row.action === 'insert') {
    const n = d.new || {};
    const ad = !!n.all_day;
    return [`Skapade bokningen: ${KIND[n.kind] || n.kind || 'bokning'}, ${pointText(n.starts_at, { allDay: ad })} – ${pointText(n.ends_at, { allDay: ad, isEnd: true })}${n.title ? ` (${clip(n.title, 40)})` : ''}`];
  }
  const c = d.changes || {};
  const ad = c.all_day ? !!c.all_day.to : allDay;              // how the times were written when this change was made
  const out = [];
  if (c.cancelled_at) out.push(c.cancelled_at.to ? 'Tog bort bokningen' : 'Återställde bokningen');
  if (c.kind) out.push(`Typ: ${KIND[c.kind.from] || c.kind.from} → ${KIND[c.kind.to] || c.kind.to}`);
  if (c.machine_id) out.push(`Maskin: ${c.machine_id.from || '?'} → ${c.machine_id.to || '?'}`);
  if (c.starts_at) out.push(`Start: ${pointText(c.starts_at.from, { allDay: ad })} → ${pointText(c.starts_at.to, { allDay: ad })}`);
  if (c.ends_at) out.push(`Slut: ${pointText(c.ends_at.from, { allDay: ad, isEnd: true })} → ${pointText(c.ends_at.to, { allDay: ad, isEnd: true })}`);
  if (c.all_day) out.push(`Hela dagar: ${yesNo(c.all_day.from)} → ${yesNo(c.all_day.to)}`);
  if (c.title) out.push(`Rubrik: ${quoted(c.title.from)} → ${quoted(c.title.to)}`);
  if (c.note) out.push(`Anteckning: ${quoted(c.note.from)} → ${quoted(c.note.to)}`);
  return out;
}

/** newest first: [{ id, when, who, lines }] - entries that changed nothing readable are left out */
export function describeHistory(rows, { allDay = false } = {}) {
  return (Array.isArray(rows) ? rows : []).map((r) => ({ id: r.id, ts: r.ts, when: whenText(r.ts), who: r.actor_name || 'okänd användare', lines: changeLines(r, { allDay }) }))
    .filter((x) => x.lines.length).sort((a, b) => String(b.ts).localeCompare(String(a.ts)) || b.id - a.id);
}
