import test from 'node:test';
import assert from 'node:assert/strict';
import { equipmentOn, hostOf, gearList, planConnect } from '../equipment.js';

const mk = (id, number, model_code, category, extra = {}) => ({ id, number, model_code, model_category: category, ...extra });
const ic1 = mk('a', 'IC310-1', 'IC310', 'maskin'), ic2 = mk('b', 'IC325-1', 'IC325', 'maskin');
const dpv = mk('d', 'DPV-H-1', 'DPV-H', 'utrustning'), dpv2 = mk('e', 'DPV-H-2', 'DPV-H', 'utrustning'), fm = mk('f', 'FM-H-1', 'FM-H', 'utrustning');

test('what sits where', () => {
  const all = [ic1, ic2, { ...dpv, host_id: 'a' }, { ...fm, host_id: 'a' }, dpv2, { ...mk('g', 'FM-H-2', 'FM-H', 'utrustning'), host_id: 'b', archived_at: 'x' }];
  assert.deepEqual(equipmentOn(all, 'a').map((x) => x.number), ['DPV-H-1', 'FM-H-1']);
  assert.deepEqual(equipmentOn(all, 'b'), []);                                         // an archived unit does not count
  assert.equal(hostOf(all, all[2]).number, 'IC310-1'); assert.equal(hostOf(all, dpv2), null);
  assert.equal(hostOf([{ ...ic1, archived_at: 'x' }, { ...dpv, host_id: 'a' }], { ...dpv, host_id: 'a' }), null);   // its machine is archived: free
  assert.equal(gearList(all).length, 3);
});

test('connecting: free, already on another machine, a second unit of a kind', () => {
  const free = planConnect([ic1, ic2, dpv], 'd', 'a');
  assert.deepEqual(free, { ok: true, set: [{ id: 'd', host_id: 'a' }], equipment: 'DPV-H-1', host: 'IC310-1', was: undefined });
  const on1 = [ic1, ic2, { ...dpv, host_id: 'a' }];
  assert.equal(planConnect(on1, 'd', 'a').unchanged, true);
  const c = planConnect(on1, 'd', 'b');
  assert.deepEqual([c.ok, c.conflict, c.host, c.new_host], [false, 'elsewhere', 'IC310-1', 'IC325-1']);
  const r = planConnect(on1, 'd', 'b', true);
  assert.deepEqual(r.set, [{ id: 'd', host_id: 'b' }]); assert.equal(r.was, 'IC310-1');
  const twin = [ic1, { ...dpv, host_id: 'a' }, dpv2];
  const t = planConnect(twin, 'e', 'a');
  assert.deepEqual([t.ok, t.conflict, t.unit], [false, 'host_has', 'DPV-H-1']);
  assert.deepEqual(planConnect(twin, 'e', 'a', true).set, [{ id: 'd', host_id: null }, { id: 'e', host_id: 'a' }]);
});

test('only equipment goes on a machine; unknown or archived things are refused', () => {
  assert.equal(planConnect([ic1, ic2], 'a', 'b').conflict, 'invalid');
  assert.equal(planConnect([ic1, dpv, fm], 'd', 'f').conflict, 'invalid');
  assert.equal(planConnect([ic1, dpv], 'd', 'zzz').conflict, 'invalid');
  assert.equal(planConnect([{ ...ic1, archived_at: 'x' }, dpv], 'd', 'a').conflict, 'invalid');
});

test('the ST-5 VC weigh cell only fits ST-5 machines; the rest goes on any machine', async () => {
  const { fits } = await import('../equipment.js');
  const st5 = mk('s', 'ST5OV-1', 'ST5OV', 'maskin'), vc = mk('v', 'ST5VC-1', 'ST5VC', 'utrustning');
  assert.equal(fits(vc, st5), true); assert.equal(fits(vc, ic1), false); assert.equal(fits(dpv, ic1), true); assert.equal(fits(dpv, st5), true);
  assert.equal(planConnect([st5, vc], 'v', 's').ok, true);
  const no = planConnect([ic1, vc], 'v', 'a'); assert.deepEqual([no.ok, no.conflict], [false, 'invalid']); assert.match(no.message, /ST-5/);
});
