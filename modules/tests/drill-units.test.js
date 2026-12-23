import test from 'node:test';
import assert from 'node:assert/strict';
import { drillChoice, unitsInRequest, mountedText, DRILL_PREFIX } from '../drill-units.js';
import { fits, planConnect } from '../equipment.js';

test('a choice is needed: a rotary head, a drifter, both with one mounted, or the customer\'s own', () => {
  assert.equal(drillChoice({}).ok, false); assert.match(drillChoice({}).error, /Använd egen/);
  assert.deepEqual(drillChoice({ own: true, chosen: ['ID800'] }).units, []);
  const one = drillChoice({ chosen: ['MA5002ID'] }); assert.equal(one.mounted, 'MA5002ID'); assert.equal(one.text, 'Borrhammare MA 500/2 ID monterad.');
  assert.equal(drillChoice({ chosen: ['ID800', 'MA5002ID'] }).ok, false, 'two: which one is mounted?');
  const two = drillChoice({ chosen: ['ID800', 'MA5002ID'], mount: 'MA5002ID' });
  assert.equal(two.text, 'Borrhammare MA 500/2 ID monterad. Rotator ID 800 följer med omonterad.');
  assert.match(mountedText(''), /ingen rotator eller borrhammare/); assert.match(mountedText('ID800'), /rotator ID 800 monterad/);
});
test('the units named on the first line of a request are read back; the person\'s own words are not', () => {
  const two = drillChoice({ chosen: ['ID800', 'MA5002ID'], mount: 'ID800' });
  assert.deepEqual(unitsInRequest(DRILL_PREFIX + two.text + '\n\nHej'), ['ID800', 'MA5002ID']);
  assert.deepEqual(unitsInRequest(DRILL_PREFIX + drillChoice({ own: true }).text + '\n\njag har en ID 800'), []);
  assert.deepEqual(unitsInRequest('Kan jag få en ID 800?'), []);
});
test('they go on the MR C 30 only, one mounted at a time; the flow meter stays off the ST-5', () => {
  const mk = (id, code, category, extra = {}) => ({ id, number: code + '-1', model_code: code, model_category: category, ...extra });
  const rig = mk('r', 'MRC30', 'maskin', { model_manufacturer: 'MARINI' }); const st5 = mk('s', 'ST5OV', 'maskin', { model_manufacturer: 'AHLM' });
  const rot = mk('a', 'ID800', 'utrustning'); const ham = mk('b', 'MA5002ID', 'utrustning'); const fm = mk('f', 'FM-H', 'utrustning');
  assert.equal(fits(rot, rig), true); assert.equal(fits(ham, st5), false); assert.equal(fits(fm, st5), false);
  const r = planConnect([rig, { ...rot, host_id: 'r' }, ham], 'b', 'r'); assert.equal(r.ok, false); assert.equal(r.conflict, 'host_has'); assert.equal(r.unit_id, 'a');
});
