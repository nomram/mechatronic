import test from 'node:test';
import assert from 'node:assert/strict';
import { matches, searchFleet } from '../fleet-search.js';

const rig = { number: 'MRC30-1', name: '', model_code: 'MRC30', model_name: 'MR C 30', model_manufacturer: 'MARINI', model_category: 'maskin' };
const pump = { number: 'IC325-1', name: 'Demo-pump A', model_code: 'IC325', model_name: 'IC325', model_manufacturer: 'HÄNY', model_category: 'maskin', serial: 'DEMO-0001' };
const flow = { number: 'FM-H-1', name: '', model_code: 'FM-H', model_name: 'Flödesmätare Häny', model_manufacturer: 'HÄNY', model_category: 'utrustning' };

test('the fleet is found by number, model, maker and what kind of thing it is', () => {
  for (const q of ['mrc30', 'MR C 30', 'mr-c-30', 'marini']) assert.ok(matches(rig, q), q);
  assert.ok(matches(pump, 'häny ic325') && matches(pump, 'DEMO-0001') && matches(pump, 'pump'));
  assert.ok(matches(flow, 'flödesmätare') && matches(flow, 'tillbehör'));
  assert.ok(!matches(rig, 'häny') && !matches(pump, 'marini'));
});

test('a number that starts with what was typed comes first, machines before accessories; nothing typed finds nothing', () => {
  assert.deepEqual(searchFleet([flow, pump, rig], 'häny').map((m) => m.number), ['IC325-1', 'FM-H-1']);
  assert.deepEqual(searchFleet([rig, pump], 'ic3').map((m) => m.number), ['IC325-1']);
  assert.deepEqual(searchFleet([rig, pump], '  '), []);
});
