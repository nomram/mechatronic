import test from 'node:test';
import assert from 'node:assert/strict';
import { firstFree, workday, nextWorkday, mountedGear, sameModelFree, rentTypeOf, titlesOf, usualDays } from '../booking-defaults.js';
import { freeUnit } from '../booking-extras.js';
import { stockholmToIso } from '../calendar-range.js';
import { describeRange } from '../range-pick.js';
import { addDays, dayInfo, holidaysSE } from '../holidays-se.js';

const busy = (a, b, more = {}) => ({ starts_at: stockholmToIso(a, '00:00'), ends_at: stockholmToIso(b, '00:00'), ...more });      // b = the day after the last

test('the first free period: skips what is booked, starts on a working day, fits in a gap only when it is long enough', () => {
  assert.deepEqual(firstFree([], { from: '2027-01-11', days: 7 }), { start: '2027-01-11', end: '2027-01-17' });
  assert.equal(workday('2027-01-01'), '2027-01-04'); assert.equal(nextWorkday('2027-01-08'), '2027-01-11');       // New Year's Day on a Friday; Friday to Monday
  assert.deepEqual(firstFree([busy('2027-01-08', '2027-01-16')], { from: '2027-01-11', days: 1 }), { start: '2027-01-18', end: '2027-01-18' });      // free on a Saturday: Monday
  const two = [busy('2027-01-11', '2027-01-13'), busy('2027-01-15', '2027-01-20')];
  assert.equal(firstFree(two, { from: '2027-01-11', days: 2 }).start, '2027-01-13'); assert.equal(firstFree(two, { from: '2027-01-11', days: 7 }).start, '2027-01-20');
  assert.equal(firstFree([busy('2027-01-11', '2027-02-01', { cancelled_at: 'x' })], { from: '2027-01-11' }).start, '2027-01-11');
  assert.equal(firstFree([busy('2027-01-01', '2029-03-20')], { from: '2027-01-11' }), null);
  assert.equal(usualDays('service'), 1); assert.equal(usualDays('reserved'), 7);
});

test('what sits on the machine comes along; what sits on another machine is taken last', () => {
  const g = (id, code, host) => ({ id, number: id, model_code: code, model_category: 'utrustning', host_id: host });
  const host = { id: 'p', number: 'IC325-1', model_code: 'IC325', model_options: [{ kind: 'item', label: 'DPV-H', model: 'DPV-H' }] };
  const ms = [host, g('d1', 'DPV-H', 'other'), g('d2', 'DPV-H', null), g('d3', 'DPV-H', 'p'), g('f1', 'FM-H', 'p')];
  assert.deepEqual(mountedGear(ms, host), { items: ['DPV-H'], extras: ['f1'] }); assert.deepEqual(mountedGear(ms, null), { items: [], extras: [] });
  assert.deepEqual(mountedGear(ms, host, (m) => m.id === 'f1').extras, []);
  const s = stockholmToIso('2027-01-11', '00:00'), e = stockholmToIso('2027-01-18', '00:00');
  assert.equal(freeUnit(ms, [], 'DPV-H', s, e, [], { hostId: 'p' }).id, 'd3'); assert.equal(freeUnit(ms, [], 'DPV-H', s, e).id, 'd2');
  assert.equal(freeUnit(ms, [], 'DPV-H', s, e, [], { hostId: 'p', prefer: 'd1' }).id, 'd1');
  assert.equal(freeUnit(ms, [{ machine_id: 'd3', starts_at: s, ends_at: e }], 'DPV-H', s, e, [], { hostId: 'p' }).id, 'd2');
  const a = { id: 'a', model_code: 'X' }, b = { id: 'b', model_code: 'X' };
  assert.equal(sameModelFree([a, b], [], a, s, e).id, 'b'); assert.equal(sameModelFree([a, b], [{ machine_id: 'b', starts_at: s, ends_at: e }], a, s, e), null);
});

test('the rest follows from the dates and from earlier bookings', () => {
  assert.equal(rentTypeOf('2027-01-11', '2027-01-15'), 'dag'); assert.equal(rentTypeOf('2027-01-11', '2027-01-17'), 'vecka'); assert.equal(rentTypeOf('2027-01-11', '', true), 'tillsvidare');
  assert.deepEqual(titlesOf([{ title: 'Skanska', starts_at: '1' }, { title: 'NCC', starts_at: '3' }, { title: 'skanska', starts_at: '2' }, { title: 'Bokning', starts_at: '4' }, { title: '', starts_at: '5' }]), ['NCC', 'skanska']);
});

test('a year that is half typed (0002, 0020, 0202) is a date like any other: nothing hangs or slips', () => {
  for (const d of ['0002-03-04', '0020-03-04', '0202-03-04', '0001-01-01']) { assert.equal(addDays(addDays(d, 400), -400), d); assert.ok(describeRange(d, '2027-03-01').days > 600000); assert.ok(dayInfo(d).weekdayName); }
  assert.equal(addDays('0202-01-01', 1), '0202-01-02'); assert.equal(dayInfo('2027-01-01').weekdayName, 'fredag'); assert.ok(holidaysSE(NaN));
});
