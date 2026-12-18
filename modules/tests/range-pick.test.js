// Run: node --test "modules/tests/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newState, pickDay, previewRange, withMode, describeRange, rentalDays, weekStart, weekEnd, conflicts, busyDays, eventDaySpan, daysBetween } from '../range-pick.js';
import { layoutWeek } from '../calendar-layout.js';
import { stockholmToIso } from '../calendar-range.js';

const allDay = (id, a, b, kind = 'rental') => ({ id, kind, starts_at: stockholmToIso(a, '00:00'), ends_at: stockholmToIso(b.replace(/(\d+)$/, (m) => String(Number(m) + 1).padStart(2, '0')), '00:00'), all_day: true });

test('week helpers: Monday to Sunday', () => {
  assert.equal(weekStart('2026-12-03'), '2026-11-30');      // a Thursday
  assert.equal(weekEnd('2026-12-03'), '2026-12-06');         // Sunday
  assert.equal(weekStart('2026-11-30'), '2026-11-30'); assert.equal(weekEnd('2026-12-06'), '2026-12-06');
  assert.equal(daysBetween('2026-12-01', '2026-12-25'), 24);
});

test('two clicks pick from and to, in either order', () => {
  let s = newState('2026-12-03');
  s = pickDay(s, '2026-12-10'); assert.ok(s.picking); assert.equal(s.start, '2026-12-10');
  s = pickDay(s, '2026-12-14'); assert.deepEqual([s.start, s.end, s.picking], ['2026-12-10', '2026-12-14', false]);
  s = pickDay(s, '2026-12-20'); s = pickDay(s, '2026-12-15'); assert.deepEqual([s.start, s.end], ['2026-12-15', '2026-12-20']);   // the end was clicked first
  s = pickDay(s, '2026-12-22'); s = pickDay(s, '2026-12-22'); assert.deepEqual([s.start, s.end], ['2026-12-22', '2026-12-22']);   // same day twice = one day
});

test('weeks mode always includes the whole week with Saturday and Sunday', () => {
  let s = newState('2026-12-03', '2026-12-03', 'weeks'); assert.deepEqual([s.start, s.end], ['2026-11-30', '2026-12-06']);
  s = pickDay(s, '2026-12-09', 'weeks');                      // a Wednesday: the week starts
  assert.deepEqual([s.start, s.end], ['2026-12-07', '2026-12-13']);
  s = pickDay(s, '2026-12-18', 'weeks');                      // a Friday two weeks on: the range ends on the Sunday after it
  assert.deepEqual([s.start, s.end], ['2026-12-07', '2026-12-20']);
  const p = previewRange(pickDay(newState('2026-12-01', '2026-12-01', 'weeks'), '2026-12-09', 'weeks'), '2026-12-02', 'weeks');
  assert.deepEqual(p, { start: '2026-11-30', end: '2026-12-13' });
  assert.equal(previewRange(newState('2026-12-01'), '2026-12-05'), null);
  const back = withMode({ start: '2026-12-02', end: '2026-12-10', anchor: null, picking: false }, 'weeks'); assert.deepEqual([back.start, back.end], ['2026-11-30', '2026-12-13']);
});

test('describing a range', () => {
  const d = describeRange('2026-12-07', '2026-12-20'); assert.equal(d.days, 14); assert.equal(d.weeks, 2); assert.equal(d.weekLabel, 'v. 50-51'); assert.equal(d.weekendDays, 4);
  assert.match(d.text, /mån 7 dec - sön 20 dec · 14 dagar · 2 veckor · v\. 50-51/);
  const one = describeRange('2026-12-24', '2026-12-24'); assert.equal(one.days, 1); assert.equal(one.weeks, null); assert.match(one.text, /^tors 24 dec · 1 dag · v\. 52$/); assert.equal(one.redDays, 0);
  assert.equal(describeRange('2026-12-25', '2026-12-26').redDays, 2);   // Christmas Day (Fri) and Boxing Day (Sat) are public holidays
  assert.equal(describeRange('', '').days, 0);
  assert.equal(describeRange('2026-12-10', '2026-12-09').days, 0);
});

test('a booking is on the days it covers; a midnight end belongs to the day before', () => {
  const e = allDay('a', '2026-12-07', '2026-12-09'); assert.deepEqual(eventDaySpan(e), { first: '2026-12-07', last: '2026-12-09' });
  const timed = { id: 't', kind: 'service', starts_at: stockholmToIso('2026-12-08', '08:00'), ends_at: stockholmToIso('2026-12-08', '16:00') };
  assert.deepEqual(eventDaySpan(timed), { first: '2026-12-08', last: '2026-12-08' });
  const cs = conflicts('2026-12-09', '2026-12-12', [e, timed, { ...allDay('c', '2026-12-09', '2026-12-09'), cancelled_at: '2026-12-01T00:00:00Z' }]);
  assert.deepEqual(cs.map((c) => c.id), ['a']);
  assert.deepEqual(conflicts('2026-12-09', '2026-12-12', [e], { ignoreId: 'a' }), []);
  assert.deepEqual(conflicts('2026-12-10', '2026-12-12', [e]), []);
  const b = busyDays([e, allDay('r', '2026-12-08', '2026-12-08', 'reserved')], { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(b.get('2026-12-08'), 'rental'); assert.equal(b.get('2026-12-10'), undefined);
});

test('week layout: one bar per booking, same row on every day, open ends where it continues', () => {
  const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
  const long = allDay('long', '2026-12-03', '2026-12-09');   // began in the previous week
  const mid = allDay('mid', '2026-12-08', '2026-12-08');
  const late = allDay('late', '2026-12-10', '2026-12-20');   // goes on into the next week
  const L = layoutWeek(days, [late, mid, long, { ...allDay('x', '2026-12-07', '2026-12-07'), cancelled_at: 'now' }]);
  const by = Object.fromEntries(L.segments.map((s) => [s.ev.id, s]));
  assert.equal(L.segments.length, 3); assert.ok(!by.x);
  assert.deepEqual([by.long.c0, by.long.c1, by.long.cl, by.long.cr, by.long.lane], [0, 2, true, false, 0]);
  assert.deepEqual([by.mid.c0, by.mid.c1, by.mid.lane], [1, 1, 1]);                       // below the long bar that covers Tuesday
  assert.deepEqual([by.late.c0, by.late.c1, by.late.cl, by.late.cr, by.late.lane], [3, 6, false, true, 0]);   // starts after "long" ends: back in row 0
  assert.equal(L.lanes, 2);
});

test('more bars than rows: the extra ones are counted per day', () => {
  const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
  const evs = ['a', 'b', 'c', 'd', 'e'].map((id) => allDay(id, '2026-12-08', '2026-12-09'));
  const L = layoutWeek(days, evs, 3);
  assert.equal(L.segments.length, 3); assert.equal(L.lanes, 3); assert.deepEqual(L.hidden, [0, 2, 2, 0, 0, 0, 0]);
});

test('rental days: count every day, then take away weekends and public holidays - each day once', () => {
  // Mon 7 - Sun 20 Dec 2026: 14 days, 4 weekend days
  assert.deepEqual(rentalDays('2026-12-07', '2026-12-20'), { days: 14, freeDays: 4, rentDays: 10 });
  // counting the days off keeps them in
  assert.deepEqual(rentalDays('2026-12-07', '2026-12-20', { countHolidays: true }), { days: 14, freeDays: 4, rentDays: 14 });
  // Christmas Day (Fri) and Boxing Day (Sat) 2026: Friday is a holiday, Saturday is both weekend and holiday -> counted once
  assert.deepEqual(rentalDays('2026-12-25', '2026-12-27'), { days: 3, freeDays: 3, rentDays: 0 });
  assert.deepEqual(rentalDays('2026-12-23', '2026-12-28'), { days: 6, freeDays: 3, rentDays: 3 });     // Wed, Thu (an eve is a work day), Fri holiday, Sat, Sun, Mon
  assert.deepEqual(rentalDays('2026-12-08', '2026-12-08'), { days: 1, freeDays: 0, rentDays: 1 });
  assert.deepEqual(rentalDays('', ''), { days: 0, freeDays: 0, rentDays: 0 });
});

import { freeDayList as _freeDayList, rentalDays as _rentalDays, describeRange as _describeRange } from '../range-pick.js';
test('the calculation behind "hyresdagar": the days off are listed, each once, and add up to the days taken away', () => {
  const list = _freeDayList('2026-12-15', '2026-12-28');                 // 14 days: two weekends and Christmas Day + Boxing Day (Fri 25 / Sat 26) + Sunday 27
  const r = _rentalDays('2026-12-15', '2026-12-28');
  assert.equal(list.length, r.freeDays);
  assert.equal(r.days - r.freeDays, r.rentDays);
  assert.ok(list.some((x) => /juldagen/i.test(x.text)), 'a holiday carries its name');
  assert.equal(_describeRange('2026-12-15', '2026-12-28').span, 'tis 15 dec - mån 28 dec');
  assert.deepEqual(_freeDayList('2026-12-28', '2026-12-15'), []);
});
