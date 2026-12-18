import test from 'node:test';
import assert from 'node:assert/strict';
import { optionsOf, takenBy, freeUnit, unitsOf, bookingPlan, groupMates, cleanOptions } from '../booking-extras.js';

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
