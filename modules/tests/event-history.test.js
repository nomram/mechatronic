import test from 'node:test';
import assert from 'node:assert/strict';
import { describeHistory, changeLines } from '../event-history.js';

const row = (id, ts, who, action, details) => ({ id, ts, actor_name: who, action, details });

test('history: a booking that was created and then moved says who, what and from/to', () => {
  const h = describeHistory([
    row(1, '2031-03-01T10:00:00Z', 'Anna', 'insert', { new: { kind: 'rental', starts_at: '2031-03-03T07:00:00Z', ends_at: '2031-03-05T07:00:00Z', all_day: false, title: 'Pumpen' } }),
    row(2, '2031-03-02T09:30:00Z', 'Bo', 'update', { changes: { ends_at: { from: '2031-03-05T07:00:00Z', to: '2031-03-07T07:00:00Z' }, title: { from: 'Pumpen', to: '' } } }),
  ]);
  assert.equal(h.length, 2);
  assert.equal(h[0].who, 'Bo');                                                   // newest first
  assert.deepEqual(h[0].lines, ['Slut: 5 mar 08:00 → 7 mar 08:00', 'Rubrik: "Pumpen" → ingen']);
  assert.match(h[1].lines[0], /^Skapade bokningen: Uthyrning, 3 mar 08:00 – 5 mar 08:00 \(Pumpen\)$/);
});
test('history: all-day bookings show whole days, the end being the last day', () => {
  const l = changeLines(row(3, '2031-03-02T09:30:00Z', 'Bo', 'update', { changes: { ends_at: { from: '2031-03-06T23:00:00Z', to: '2031-03-09T23:00:00Z' } } }), { allDay: true });
  assert.deepEqual(l, ['Slut: 6 mar → 9 mar']);
});
test('history: machine, type, removal and restore are readable; empty updates are left out', () => {
  const l = changeLines(row(4, 'x', 'A', 'update', { changes: { machine_id: { from: 'IC325-1', to: 'IC325-2' }, kind: { from: 'rental', to: 'service' }, cancelled_at: { from: null, to: '2031-01-01T00:00:00Z' } } }));
  assert.deepEqual(l, ['Tog bort bokningen', 'Typ: Uthyrning → Service / besiktning', 'Maskin: IC325-1 → IC325-2']);
  assert.deepEqual(changeLines(row(5, 'x', 'A', 'update', { changes: { cancelled_at: { from: '2031-01-01T00:00:00Z', to: null } } })), ['Återställde bokningen']);
  assert.deepEqual(describeHistory([row(6, '2031-03-02T09:30:00Z', 'A', 'update', { changes: { id: { from: 1, to: 2 } } })]), []);
  assert.deepEqual(describeHistory(null), []);
});
test('history: long notes are clipped and a missing name reads as unknown', () => {
  const h = describeHistory([row(7, '2031-03-02T09:30:00Z', '', 'update', { changes: { note: { from: '', to: 'x'.repeat(200) } } })]);
  assert.equal(h[0].who, 'okänd användare'); assert.ok(h[0].lines[0].length < 120); assert.match(h[0].lines[0], /^Anteckning: ingen → "x+…"$/);
});
