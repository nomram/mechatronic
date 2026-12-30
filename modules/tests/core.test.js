// Run: node --test modules/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { holidaysSE, dayInfo, easterSunday, isRedDay, isoWeek, addDays } from '../holidays-se.js';
import { parseMachineNumber, nextMachineNumber, formatMachineNumber, normalizeModelCode, isValidMachineNumber, looseMachineNumber } from '../machine-number.js';
import { currentRecords, latestHours, oddHours } from '../service-due.js';
import { countResults, maySign } from '../checklist.js';
import { normalizePhone, smsLink, mailtoLink, telLink, prolongMessage, shareLinks } from '../contact-links.js';
import { availability, daysRemainingLabel, stateLabel, stateClass, bookedAfter, toApiShape } from '../availability.js';
import { isLocked, lockLabel, progress, nextOpenIndex, DEFAULT_TEMPLATES } from '../checklist.js';
import { verifyChain, nextLink, GENESIS } from '../hash-chain.js';
import { stockholmToIso, isoToStockholm, buildEventRange, monthGrid, weekDays, eventOnDay, normalizeRange, formatRange } from '../calendar-range.js';
import { searchProducts, similarity, editDistance } from '../search.js';
import { SERVICE_TEMPLATES, describeInterval } from '../seed-service.js';

// ---------- holidays ----------
test('Easter Sunday is right for known years', () => {
  assert.equal(easterSunday(2024), '2024-03-31');
  assert.equal(easterSunday(2025), '2025-04-20');
  assert.equal(easterSunday(2026), '2026-04-05');
  assert.equal(easterSunday(2027), '2027-03-28');
});
test('Swedish red days 2026', () => {
  const h = holidaysSE(2026);
  assert.equal(h.get('2026-04-03').name, 'Långfredagen');
  assert.equal(h.get('2026-04-06').name, 'Annandag påsk');
  assert.equal(h.get('2026-05-14').name, 'Kristi himmelsfärds dag');
  assert.equal(h.get('2026-05-24').name, 'Pingstdagen');
  assert.equal(h.get('2026-06-06').name, 'Sveriges nationaldag');
  assert.equal(h.get('2026-06-20').name, 'Midsommardagen');      // Saturday 20-26 June
  assert.equal(h.get('2026-06-19').name, 'Midsommarafton');
  assert.equal(h.get('2026-10-31').name, 'Alla helgons dag');    // Saturday 31 Oct - 6 Nov
  assert.equal(h.get('2026-12-25').name, 'Juldagen');
});
test('red day = Sunday or public holiday; eves and Saturdays are not red', () => {
  assert.equal(isRedDay('2026-12-06'), true);   // a Sunday
  assert.equal(isRedDay('2026-12-24'), false);  // Julafton is an eve
  assert.equal(dayInfo('2026-12-24').kind, 'eve');
  assert.equal(isRedDay('2026-12-05'), false);  // a Saturday
  assert.equal(isRedDay('2026-12-25'), true);
});
test('date helpers', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(isoWeek('2026-12-03'), 49);
  assert.equal(isoWeek('2027-01-01'), 53);
});

// ---------- machine numbers ----------
test('machine numbers parse on the last hyphen', () => {
  assert.deepEqual(parseMachineNumber('IC325-1'), { model: 'IC325', seq: 1 });
  assert.deepEqual(parseMachineNumber('ic650-710-3'), { model: 'IC650-710', seq: 3 });
  assert.equal(parseMachineNumber('IC325'), null);
  assert.equal(parseMachineNumber('IC325-0'), null);
  assert.equal(parseMachineNumber('IC325-x'), null);
  assert.equal(isValidMachineNumber('<script>-1'), false);
});
test('next number is max + 1 and never reuses a retired number', () => {
  assert.equal(nextMachineNumber('IC325', []), 'IC325-1');
  assert.equal(nextMachineNumber('ic325', ['IC325-1', 'IC325-2', 'IC310-9']), 'IC325-3');
  assert.equal(nextMachineNumber('IC325', ['IC325-1', 'IC325-5']), 'IC325-6');
  assert.equal(nextMachineNumber('IC650-710', ['IC650-710-1']), 'IC650-710-2');
});
test('model codes are cleaned', () => {
  assert.equal(normalizeModelCode(' ic 325 '), 'IC325');
  assert.equal(normalizeModelCode('IC<3>25'), 'IC325');
  assert.throws(() => formatMachineNumber('', 1));
  assert.throws(() => formatMachineNumber('IC325', 0));
});

// ---------- contact links ----------
test('phone numbers normalise to +46', () => {
  assert.equal(normalizePhone('070-123 45 67'), '+46701234567');
  assert.equal(normalizePhone('+46 8 123 456 78'), '+46812345678');
  assert.equal(normalizePhone('0046701234567'), '+46701234567');
  assert.equal(normalizePhone('abc'), '');
  assert.equal(normalizePhone('12'), '');
  assert.equal(normalizePhone('070-1234567; rm -rf'), '');
});
test('mail / sms / tel links', () => {
  assert.equal(telLink('0701234567'), 'tel:+46701234567');
  assert.match(smsLink({ to: '0701234567', body: 'Hej å ä ö' }), /^sms:\+46701234567\?&body=Hej%20%C3%A5/);
  assert.equal(smsLink({ to: 'nope', body: 'x' }), '');
  assert.match(mailtoLink({ to: 'a@b.se', subject: 'Å', body: 'x\ny' }), /^mailto:a@b\.se\?subject=%C3%85&body=x%0Ay$/);
  assert.equal(mailtoLink({ to: 'a@b.se?bcc=evil@x.se' }), '');   // header injection through the recipient
  assert.equal(mailtoLink({ to: '' }), '');
});
test('prolong message is prefilled in Swedish', () => {
  const m = prolongMessage({ number: 'IC325-1', until: '2026-12-20T10:00:00Z', name: 'Anna' });
  assert.equal(m.subject, 'Förlängning av hyra: IC325-1');
  assert.match(m.body, /maskin IC325-1 \(hyran slutar 2026-12-20\)/);
  assert.match(m.body, /Anna/);
  const s = shareLinks({ number: 'IC325-1', url: 'https://x.se/#/m/IC325-1' });
  assert.match(s.mail, /^mailto:\?subject=/);
  assert.match(s.sms, /^sms:\?&body=/);
});

// ---------- availability ----------
test('availability: free, rented with days left, service, chained bookings', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  assert.equal(availability([], now).state, 'ledig');
  const rented = availability([{ kind: 'rental', starts_at: '2026-12-01T00:00:00Z', ends_at: '2026-12-10T12:00:00Z' }], now);
  assert.equal(rented.state, 'uthyrd');
  assert.equal(rented.daysRemaining, 7);
  assert.equal(daysRemainingLabel(1), '1 dag kvar');
  assert.equal(daysRemainingLabel(7), '7 dagar kvar');
  const chained = availability([
    { kind: 'rental', starts_at: '2026-12-01T00:00:00Z', ends_at: '2026-12-05T00:00:00Z' },
    { kind: 'service', starts_at: '2026-12-05T00:00:00Z', ends_at: '2026-12-08T00:00:00Z' },
  ], now);
  assert.equal(chained.until.toISOString(), '2026-12-08T00:00:00.000Z');
  const svc = availability([{ kind: 'service', starts_at: '2026-12-02T00:00:00Z', ends_at: '2026-12-04T00:00:00Z' }], now);
  assert.equal(svc.state, 'service');
  const future = availability([{ kind: 'rental', starts_at: '2026-12-20T00:00:00Z', ends_at: '2026-12-25T00:00:00Z' }], now);
  assert.equal(future.state, 'ledig');
  assert.equal(future.nextKind, 'rental');
  assert.equal(availability([{ kind: 'rental', starts_at: 'junk', ends_at: 'junk' }], now).state, 'ledig');
});
test('availability: a reservation that covers now is not free, and what is really going on goes first', () => {
  const now = new Date('2026-12-30T12:00:00Z'); const ev = (kind, a, b) => ({ kind, starts_at: a + 'T00:00:00Z', ends_at: b + 'T00:00:00Z' });
  const res = ev('reserved', '2026-12-26', '2027-03-09');
  const r = availability([res], now); assert.equal(r.state, 'reserverad'); assert.equal(r.until.toISOString(), '2027-03-09T00:00:00.000Z'); assert.equal(stateLabel(r), 'Reserverad'); assert.equal(stateClass(r), 'reserved');
  assert.equal(availability([res, ev('rental', '2026-12-28', '2027-01-05')], now).state, 'uthyrd');
  assert.equal(availability([res, ev('service', '2026-12-28', '2027-01-05')], now).state, 'service');
  const chk = availability([res], now, { inspecting: true }); assert.equal(stateLabel(chk), 'Besiktas');
  assert.equal(availability([res, ev('rental', '2027-03-09', '2027-04-01')], now).until.toISOString(), '2027-04-01T00:00:00.000Z');      // free first after the rental that follows
  const later = availability([ev('reserved', '2027-01-10', '2027-01-20')], now); assert.equal(later.state, 'ledig'); assert.equal(later.nextKind, 'reserved');
  const then = availability([ev('rental', '2026-12-20', '2027-01-05'), ev('reserved', '2027-01-05', '2027-01-20')], now);
  assert.equal(then.until.toISOString(), '2027-01-05T00:00:00.000Z'); assert.equal(bookedAfter(toApiShape(then)), true); assert.equal(bookedAfter(toApiShape(r)), false);
});

// ---------- checklist lock ----------
test('the 24 hour lock', () => {
  const created = '2026-12-03T10:00:00Z';
  assert.equal(isLocked(created, new Date('2026-12-04T09:59:59Z')), false);
  assert.equal(isLocked(created, new Date('2026-12-04T10:00:00Z')), true);
  assert.equal(isLocked('not a date'), true);          // unreadable -> locked, never open by accident
  assert.equal(lockLabel(created, new Date('2026-12-03T12:00:00Z')), 'Redigerbar i 22 h 0 min till');
  assert.equal(lockLabel(created, new Date('2026-12-05T00:00:00Z')), 'Låst');
});
test('progress and next open item', () => {
  const items = [{ done: true }, { done: false }, { done: true }, { done: false }];
  assert.deepEqual(progress(items), { done: 2, total: 4, percent: 50, complete: false });
  assert.equal(nextOpenIndex(items, 1), 3);
  assert.equal(nextOpenIndex(items, 3), 1);   // wraps around
  assert.equal(nextOpenIndex([{ done: true }], 0), null);
  assert.equal(progress([]).complete, false);
  assert.equal(DEFAULT_TEMPLATES.length, 2);
  assert.ok(DEFAULT_TEMPLATES.every((t) => t.items.length === 5));
});

// ---------- hash chain ----------
async function build(n) {
  const rows = []; let prev = GENESIS;
  for (let i = 1; i <= n; i++) {
    const canon = `${i}\n2026-12-03T10:0${i}:00Z\nactor\naction${i}\n{}`;
    const hash = await nextLink(prev, canon);
    rows.push({ id: i, prev_hash: prev, canon, hash });
    prev = hash;
  }
  return rows;
}
test('an intact chain verifies', async () => {
  const rows = await build(5);
  const r = await verifyChain(rows);
  assert.equal(r.ok, true);
  assert.equal(r.checked, 5);
  assert.equal(r.head, rows[4].hash);
});
test('editing, deleting, reordering or forging breaks the chain', async () => {
  const rows = await build(5);
  const edited = rows.map((r) => ({ ...r })); edited[2].canon += ' tampered';
  assert.equal((await verifyChain(edited)).brokenAt, 3);
  const removed = rows.filter((r) => r.id !== 3);
  const rm = await verifyChain(removed);
  assert.equal(rm.ok, false); assert.equal(rm.brokenAt, 3);
  const swapped = [rows[0], rows[2], rows[1], rows[3], rows[4]];
  assert.equal((await verifyChain(swapped)).ok, false);
  // an attacker who edits a row AND recomputes its own hash still breaks the NEXT row's prev_hash link
  const forged = rows.map((r) => ({ ...r })); forged[1].canon += 'x'; forged[1].hash = await nextLink(forged[1].prev_hash, forged[1].canon);
  const f = await verifyChain(forged);
  assert.equal(f.ok, false); assert.equal(f.brokenAt, 3);
  // a slice can be verified against a known preceding hash (the anchored head)
  const slice = await verifyChain(rows.slice(2), { expectedPrev: rows[1].hash });
  assert.equal(slice.ok, true);
  assert.equal((await verifyChain([])).ok, true);
});

// ---------- calendar ----------
test('Stockholm time conversion handles summer and winter time', () => {
  assert.equal(stockholmToIso('2026-12-03', '08:00'), '2026-12-03T07:00:00.000Z');   // CET = UTC+1
  assert.equal(stockholmToIso('2026-07-01', '08:00'), '2026-07-01T06:00:00.000Z');   // CEST = UTC+2
  assert.deepEqual(isoToStockholm('2026-07-01T06:00:00.000Z'), { date: '2026-07-01', time: '08:00' });
  assert.deepEqual(isoToStockholm('2026-12-03T23:30:00.000Z'), { date: '2026-12-04', time: '00:30' });
  assert.equal(stockholmToIso('2026-03-29', '12:00'), '2026-03-29T10:00:00.000Z');   // day the clocks go forward
});
test('event ranges: timed, all-day, and invalid', () => {
  const t = buildEventRange({ startDate: '2026-12-03', startTime: '08:00', endDate: '2026-12-03', endTime: '12:00' });
  assert.equal(t.starts_at, '2026-12-03T07:00:00.000Z');
  assert.equal(t.all_day, false);
  const a = buildEventRange({ startDate: '2026-12-03', endDate: '2026-12-05', allDay: true });
  assert.equal(a.ends_at, '2026-12-05T23:00:00.000Z');   // midnight after the 5th, Stockholm
  assert.throws(() => buildEventRange({ startDate: '2026-12-03', startTime: '12:00', endDate: '2026-12-03', endTime: '08:00' }));
  assert.throws(() => buildEventRange({ startDate: '', endDate: '2026-12-03' }));
  assert.deepEqual(normalizeRange('2026-12-09', '2026-12-03'), { start: '2026-12-03', end: '2026-12-09' });
  assert.equal(formatRange(a), '3 dec – 5 dec');
  assert.equal(formatRange(t), '3 dec 08:00–12:00');
});
test('month grid starts on Monday and covers the month', () => {
  const g = monthGrid(2026, 12);
  assert.equal(g[0][0], '2026-11-30');            // Dec 1 2026 is a Tuesday
  assert.ok(g.flat().includes('2026-12-31'));
  assert.ok(g.every((w) => w.length === 7));
  assert.equal(monthGrid(2026, 2)[0][0], '2026-01-26');
  assert.deepEqual(weekDays('2026-12-03')[0], '2026-11-30');
  const ev = { starts_at: '2026-12-03T07:00:00.000Z', ends_at: '2026-12-05T10:00:00.000Z' };
  assert.equal(eventOnDay(ev, '2026-12-04'), true);
  assert.equal(eventOnDay(ev, '2026-12-06'), false);
});

// ---------- search ----------
const catalog = [
  { part_number: '714.842', name_sv: 'Kolvtätning 80 mm', name_en: 'Piston seal 80 mm', manufacturer: 'HÄNY' },
  { part_number: '714.900', name_sv: 'O-ring 50x3', name_en: 'O-ring 50x3', manufacturer: 'HÄNY' },
  { part_number: '221.100', name_sv: 'Hydraulolja HLP 46', name_en: 'Hydraulic oil', manufacturer: 'HÄNY' },
];
test('search finds the exact part number however it is typed', () => {
  for (const q of ['714.842', '714 842', '714-842', '714842']) assert.equal(searchProducts(catalog, q).exact[0].part_number, '714.842');
});
test('search finds names, then similar items, then suggests a correction', () => {
  assert.equal(searchProducts(catalog, 'o-ring').exact[0].part_number, '714.900');
  const typo = searchProducts(catalog, 'kolvtatning');
  assert.equal(typo.exact.length, 0);
  assert.equal(typo.similar[0].part_number, '714.842');
  const dym = searchProducts(catalog, 'hydrulolja');
  assert.equal(dym.didYouMean, 'hydraulolja');
  assert.equal(searchProducts(catalog, '').exact.length, 0);
  assert.equal(searchProducts(catalog, 'zzzzzz').similar.length, 0);
});
test('similarity and edit distance basics', () => {
  assert.equal(similarity('abc', 'abc'), 1);
  assert.ok(similarity('kolvtätning', 'kolvtatning') > 0.4);
  assert.equal(editDistance('kitten', 'sitting'), 3);
});

// ---------- seed data ----------
test('service templates exist for every model, all unverified, with sources', () => {
  assert.deepEqual(SERVICE_TEMPLATES.map((t) => t.model), ['IC310', 'IC311', 'IC325', 'IC650712']);
  for (const t of SERVICE_TEMPLATES) {
    assert.equal(t.tasks.length, 30);
    assert.ok(t.tasks.every((x) => x.verified === false && x.manual));
  }
  assert.equal(describeInterval({ days: 7 }), 'Varje vecka');
  assert.equal(describeInterval({ months: 12 }), 'Varje år');
  assert.equal(describeInterval({ kind: 'first', hours: 500 }), 'Efter de första 500 driftstimmarna');
  assert.equal(describeInterval({ kind: 'asneeded' }), 'Vid behov');
});

test('a machine that is taken in reads as being checked, not as free', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  const a = availability([], now, { inspecting: true });
  assert.equal(a.state, 'service'); assert.equal(a.inspecting, true); assert.equal(a.until, null);
  const rented = availability([{ kind: 'rental', starts_at: '2026-12-01T00:00:00Z', ends_at: '2026-12-10T00:00:00Z' }], now, { inspecting: true });
  assert.equal(rented.state, 'uthyrd');                                          // the booking still stands until someone ends it
});

test('loosely typed machine numbers', () => {
  for (const t of ['IC325-1', 'ic325 1', 'IC 325-1', 'IC 325 1', 'IC325–1', 'IC325_1', 'IC325 - 1', 'IC325-01']) assert.equal(looseMachineNumber(t), 'IC325-1', t);
  assert.equal(looseMachineNumber('ic650-710 3'), 'IC650-710-3');
  for (const t of ['', 'IC325', 'kolvtätning', 'IC325-0', '1']) assert.equal(looseMachineNumber(t), '', t);
});

test('a corrected service record no longer counts, and an odd hour reading is noticed', () => {
  const recs = [
    { id: 'a', operating_hours: 4400, done_at: '2026-11-01T08:00:00Z' },
    { id: 'b', operating_hours: 45000, done_at: '2026-12-01T08:00:00Z' },
    { id: 'c', operating_hours: 4500, done_at: '2026-12-01T08:00:00Z', corrects_id: 'b' },
  ];
  assert.deepEqual(currentRecords(recs).map((r) => r.id), ['a', 'c']);
  assert.equal(latestHours(recs), 4500);
  const now = new Date('2026-12-02T08:00:00Z');
  assert.equal(oddHours(45000, recs, now), 4500); assert.equal(oddHours(450, recs, now), 4500);
  assert.equal(oddHours(4520, recs, now), null); assert.equal(oddHours(100, [], now), null);
});

test('findings: unsigned, signed and who may change them', () => {
  const items = [{ done: true, result: 'fault', done_by: 'u1' }, { done: true }, { done: false }];
  assert.deepEqual(countResults(items), { ok: 1, fault: 1, na: 0, open: 1 });
  assert.equal(maySign(items[0], { id: 'u2', role: 'mechanic' }), false);
  assert.equal(maySign(items[0], { id: 'u1', role: 'mechanic' }), true);
  assert.equal(maySign(items[0], { id: 'u2', role: 'admin' }), true);
  assert.equal(maySign(items[2], { id: 'u2', role: 'mechanic' }), true);
});

test('booking dates: an end before the start is refused, and so are unreasonable years and lengths', async () => {
  const { checkBookingDates, shortDay, lastShortDay } = await import('../calendar-range.js');
  assert.throws(() => buildEventRange({ startDate: '2026-12-10', endDate: '2026-12-09', allDay: true }), /efter starten/);
  assert.doesNotThrow(() => checkBookingDates('2026-12-10', '2027-03-01', '2026-12-27'));
  assert.throws(() => checkBookingDates('1900-01-01', '2026-12-10', '2026-12-27'), /mellan 2020 och 2031/);
  assert.throws(() => checkBookingDates('2026-12-10', '2099-01-01', '2026-12-27'), /mellan 2020 och 2031/);
  assert.throws(() => checkBookingDates('2026-12-10', '2029-12-10', '2026-12-27'), /högst 800 dagar/);
  // a whole day that ends at Swedish midnight is shown as the day it was, and another year is written out
  assert.match(lastShortDay('2026-12-31T23:00:00.000Z', '2026-12-27'), /31 dec/);
  assert.doesNotMatch(shortDay('2026-12-10', '2026-12-27'), /2026/);
  assert.match(shortDay('2027-01-10', '2026-12-27'), /2027/);
});
