import test from 'node:test';
import assert from 'node:assert/strict';
import { optionsOf, takenBy, freeUnit, unitsOf, bookingPlan, groupMates, cleanOptions, joinTogether } from '../booking-extras.js';

const model = { options: [
  { kind: 'item', label: 'DPV-H dataloggare', model: 'dpv-h' },
  { kind: 'item', label: 'Flödesmätare Häny', model: 'FM-H' },
  { kind: 'item', label: 'again', model: 'DPV-H' },                                        // the same model twice: kept once
  { kind: 'choice', label: 'Vågcell', choices: ['Med vågcell', 'Utan vågcell'], default: 'Utan vågcell' },
  { kind: 'choice', label: 'Bad', choices: ['only one'] },                                  // needs two to be a choice
  { kind: 'script', label: '<script>' }, null, 7,
] };

test('optionsOf: items and choices are read defensively', () => {
  const o = optionsOf(model);
  assert.deepEqual(o.items, [{ label: 'DPV-H dataloggare', model: 'DPV-H' }, { label: 'Flödesmätare Häny', model: 'FM-H' }]);
  assert.deepEqual(o.choices, [{ label: 'Vågcell', choices: ['Med vågcell', 'Utan vågcell'], default: 'Utan vågcell' }]);
  assert.deepEqual(optionsOf(null), { items: [], choices: [] });
  assert.deepEqual(optionsOf({ options: 'x' }), { items: [], choices: [] });
  assert.equal(optionsOf({ options: [{ kind: 'choice', label: 'V', choices: ['a', 'b'], default: 'zzz' }] }).choices[0].default, 'a');   // an unknown default falls back to the first
});

const D = (d, h = 0) => new Date(Date.UTC(2026, 5, d, h)).toISOString();
const machines = [{ id: 'm1', number: 'IC310-1', model_code: 'IC310' }, { id: 'd1', number: 'DPV-H-1', model_code: 'DPV-H' }, { id: 'd2', number: 'DPV-H-2', model_code: 'DPV-H' }, { id: 'f1', number: 'FM-H-1', model_code: 'FM-H' }, { id: 'x', number: 'DPV-H-3', model_code: 'DPV-H', archived_at: 'y' }];
const events = [
  { id: 'e1', machine_id: 'd1', starts_at: D(10), ends_at: D(12), kind: 'rental' },
  { id: 'e2', machine_id: 'd2', starts_at: D(10), ends_at: D(12), kind: 'rental', cancelled_at: D(1) },
];

test('takenBy / freeUnit: overlap counts, a cancelled booking and the edited booking do not', () => {
  assert.equal(takenBy(events, 'd1', D(11), D(13)).length, 1);
  assert.equal(takenBy(events, 'd1', D(12), D(13)).length, 0, 'back to back is fine');
  assert.equal(takenBy(events, 'd1', D(11), D(13), ['e1']).length, 0, 'the booking being edited is ignored');
  assert.equal(takenBy(events, 'd2', D(10), D(12)).length, 0, 'cancelled');
  assert.equal(freeUnit(machines, events, 'DPV-H', D(10), D(12)).id, 'd2');               // d1 is taken, d2 free (its booking is cancelled)
  assert.equal(freeUnit(machines, events, 'DPV-H', D(10), D(12), ['d2']), null, 'excluded');
  assert.equal(freeUnit(machines, events, 'NOPE', D(10), D(12)), null);
  assert.equal(freeUnit(machines, events, 'DPV-H', D(20), D(21)).id, 'd1');
  assert.deepEqual(unitsOf(machines, events, 'DPV-H', D(10), D(12)).map((u) => [u.machine.id, u.taken.length]), [['d1', 1], ['d2', 0]]);   // the archived one is left out
});

test('bookingPlan: the main booking first, no machine twice, options kept', () => {
  const main = machines[0];
  const plan = bookingPlan({ main, choices: ['Med vågcell'], itemLabels: ['Med DPV-H dataloggare'], itemUnits: [machines[1], machines[1], null], extraIds: ['f1', 'm1', 'd1', 'nope'], machines });
  assert.deepEqual(plan.map((p) => [p.machine.id, p.role]), [['m1', 'main'], ['d1', 'item'], ['f1', 'extra']]);
  assert.deepEqual(plan[0].options, ['Med vågcell', 'Med DPV-H dataloggare']);
  assert.deepEqual(plan[1].options, ['Till IC310-1']);
  assert.deepEqual(plan[2].options, ['Med IC310-1']);
});

test('groupMates and cleanOptions', () => {
  const evs = [{ id: 'a', group_id: 'g' }, { id: 'b', group_id: 'g' }, { id: 'c', group_id: 'g', cancelled_at: 'x' }, { id: 'd', group_id: 'h' }, { id: 'e' }];
  assert.deepEqual(groupMates(evs, evs[0]).map((x) => x.id), ['b']);
  assert.deepEqual(groupMates(evs, evs[4]), []);
  assert.deepEqual(cleanOptions(['  Med   vågcell ', '', 5, 'x'.repeat(200)]).map((s) => s.length), [11, 80]);
  assert.equal(cleanOptions(Array.from({ length: 30 }, (_, i) => 'o' + i)).length, 10);
});

test('freeMachines: nothing booked inside the period, cancelled and archived ones aside', async () => {
  const { freeMachines } = await import('../booking-extras.js');
  const ms = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd', archived_at: 'x' }];
  const evs = [{ machine_id: 'a', starts_at: D(10), ends_at: D(12) }, { machine_id: 'b', starts_at: D(10), ends_at: D(12), cancelled_at: D(1) }];
  assert.deepEqual(freeMachines(ms, evs, D(11), D(13)).map((m) => m.id), ['b', 'c']);
  assert.deepEqual(freeMachines(ms, evs, D(12), D(13)).map((m) => m.id), ['a', 'b', 'c'], 'back to back is free');
  assert.deepEqual(freeMachines(ms, evs, D(11), D(13), ['c']).map((m) => m.id), ['b']);
});

test('the calendar: what was booked together is one line, the machine first', () => {
  const e = (id, n, more = {}) => ({ id, machine_id: 'm-' + n, machine_number: n, kind: 'reserved', title: 'Bygget', starts_at: '2026-12-25T23:00:00+00:00', ends_at: '2027-03-08T23:00:00+00:00', group_id: 'g', options: [], cancelled_at: null, ...more });
  const ev = [e('1', 'ID800-1', { options: ['Till MRC30-1'] }), e('2', 'MA5002ID-1', { options: ['Till MRC30-1'] }), e('3', 'MRC30-1', { options: ['Monterad: Rotator ID 800', 'Med Rotator ID 800'] }), e('4', 'IC325-1', { group_id: null })];
  const lines = joinTogether(ev);
  assert.deepEqual(lines.map((x) => x.machine_number), ['MRC30-1 + ID800-1 + MA5002ID-1', 'IC325-1']); assert.equal(lines[0].id, '3'); assert.equal(lines[0].together.length, 3);
  // chosen in the filter: the whole line, and pressing it opens that machine's own booking
  const one = joinTogether(ev, 'm-ID800-1'); assert.deepEqual(one.map((x) => [x.id, x.machine_number]), [['1', 'MRC30-1 + ID800-1 + MA5002ID-1']]);
  // one that was moved, or is something else, stands on its own; a removed one is gone
  assert.deepEqual(joinTogether([ev[2], e('1', 'ID800-1', { ends_at: '2027-02-01T23:00:00+00:00' }), e('2', 'MA5002ID-1', { cancelled_at: '2026-12-30T00:00:00Z' })]).map((x) => x.machine_number), ['MRC30-1', 'ID800-1']);
  // an approved request: the others carry the id of the main booking, which has no group itself
  assert.equal(joinTogether([e('b', 'ID800-1', { group_id: 'a' }), e('a', 'MRC30-1', { group_id: null })])[0].machine_number, 'MRC30-1 + ID800-1');
  assert.deepEqual(joinTogether(null), []);
});
