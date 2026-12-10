// When is each service task next due on a machine? Combines the model's task template with the machine's own
// append-only service records. Pure (no DOM, no database) so the rule is tested.
//
//   dueTasks(tasks, records, { now, hoursNow }) -> [{ task, lastDone, nextDue, status: 'overdue'|'soon'|'ok'|'never'|'hours'|'asneeded'|'first', ... }]
//
// A record matches a task by task_id, or - for something typed by hand - by identical text. Calendar-based tasks
// (days / months) get a nextDue date; hour-based tasks need the machine's operating hours, so they show "var N:e timme"
// and, when hoursNow and the hours of the last record are known, how many hours remain.

import { addDays } from './holidays-se.js';

const MS_DAY = 86400000;
const dateOf = (v) => new Date(v).toISOString().slice(0, 10);

function addMonths(isoDate, n) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const total = (m - 1) + n;
  const ny = y + Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();   // 31 Jan + 1 month = 28/29 Feb, never "31 Feb"
  return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** the records that count: a corrected record is replaced by the one pointing at it (the old row stays in the history) */
export function currentRecords(records = []) {
  const replaced = new Set(records.map((r) => r.corrects_id).filter(Boolean));
  return records.filter((r) => !replaced.has(r.id));
}

/** the highest hour-meter reading among the records that count, or null */
export function latestHours(records = []) {
  const all = currentRecords(records).map((r) => r.operating_hours).filter((h) => h != null);
  return all.length ? Math.max(...all) : null;
}

/** an hour-meter reading worth asking about: lower than before, or more hours than the machine can have run since */
export function oddHours(hours, records = [], now = new Date()) {
  const prev = latestHours(records);
  if (hours == null || prev == null) return null;
  const last = Math.max(...currentRecords(records).filter((r) => r.operating_hours === prev).map((r) => new Date(r.done_at).getTime()));
  const possible = Math.max(500, ((now.getTime() - last) / MS_DAY) * 24);
  return hours < prev || hours - prev > possible ? prev : null;
}

export function dueTasks(tasks = [], records = [], { now = new Date(), hoursNow = null, soonDays = 14 } = {}) {
  const today = dateOf(now);
  records = currentRecords(records);
  return tasks.filter((t) => !t.archived_at).map((t) => {
    const mine = records
      .filter((r) => r.task_id === t.id || (!r.task_id && r.task === t.task))
      .sort((a, b) => new Date(b.done_at) - new Date(a.done_at));
    const last = mine[0] || null;
    const base = { task: t, lastDone: last ? last.done_at : null, lastHours: last ? last.operating_hours ?? null : null, nextDue: null, daysLeft: null, hoursLeft: null };

    if (t.kind === 'asneeded') return { ...base, status: 'asneeded' };
    if (t.kind === 'first') {
      return { ...base, status: last ? 'ok' : 'first', hoursLeft: !last && hoursNow !== null ? Math.max(0, t.every_hours - hoursNow) : null };
    }
    let nextDue = null;
    if (t.every_days || t.every_months) {
      const from = last ? dateOf(last.done_at) : null;
      if (from) nextDue = t.every_months ? addMonths(from, t.every_months) : addDays(from, t.every_days);
    }
    let hoursLeft = null;
    if (t.every_hours && last && last.operating_hours != null && hoursNow !== null) hoursLeft = last.operating_hours + t.every_hours - hoursNow;

    let status;
    if (!last) status = (t.every_days || t.every_months) ? 'never' : 'hours';
    else if (nextDue) {
      const daysLeft = Math.round((new Date(nextDue + 'T00:00:00Z') - new Date(today + 'T00:00:00Z')) / MS_DAY);
      base.daysLeft = daysLeft;
      status = daysLeft < 0 ? 'overdue' : daysLeft <= soonDays ? 'soon' : 'ok';
    } else if (hoursLeft !== null) status = hoursLeft <= 0 ? 'overdue' : hoursLeft <= 50 ? 'soon' : 'ok';
    else status = 'hours';
    return { ...base, nextDue, hoursLeft, status };
  });
}

const ORDER = { overdue: 0, soon: 1, never: 2, first: 3, hours: 4, ok: 5, asneeded: 6 };
export const sortDue = (list) => [...list].sort((a, b) => (ORDER[a.status] - ORDER[b.status]) || (a.nextDue || '9').localeCompare(b.nextDue || '9'));

export const STATUS_LABEL = {
  overdue: 'Försenad', soon: 'Snart', never: 'Aldrig utförd', first: 'Efter första timmarna', hours: 'Efter driftstimmar', ok: 'I tid', asneeded: 'Vid behov',
};
