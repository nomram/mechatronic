import test from 'node:test';
import assert from 'node:assert/strict';
import { equipmentOn, hostOf, gearList, planConnect, connectNotes, connectLabel } from '../equipment.js';

const mk = (id, number, model_code, category, extra = {}) => ({ id, number, model_code, model_category: category, ...extra });
const ic1 = mk('a', 'IC310-1', 'IC310', 'maskin', { model_manufacturer: 'HÄNY' }), ic2 = mk('b', 'IC325-1', 'IC325', 'maskin', { model_manufacturer: 'HÄNY' });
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
  const st5 = mk('s', 'ST5OV-1', 'ST5OV', 'maskin', { model_manufacturer: 'AHLM' }), vc = mk('v', 'ST5VC-1', 'ST5VC', 'utrustning');
  assert.equal(fits(vc, st5), true); assert.equal(fits(vc, ic1), false); assert.equal(fits(dpv, ic1), true); assert.equal(fits(dpv, st5), true);
  assert.equal(planConnect([st5, vc], 'v', 's').ok, true);
  const no = planConnect([ic1, vc], 'v', 'a'); assert.deepEqual([no.ok, no.conflict], [false, 'invalid']); assert.match(no.message, /ST-5/);
});

test('Marini rigs and the TEI drill take no connected equipment; Häny and AHLM machines do', async () => {
  const { fits, takesEquipment, gearManuals } = await import('../equipment.js');
  const gear = [{ id: 'g1', number: 'DPV-H-1', model_code: 'DPV-H', model_category: 'utrustning' }, { id: 'g2', number: 'FM-H-1', model_code: 'FM-H', model_category: 'utrustning' }, { id: 'g3', number: 'ST5VC-1', model_code: 'ST5VC', model_category: 'utrustning' }];
  const hany = { id: 'h', model_code: 'IC310', model_manufacturer: 'HÄNY' }, ahlm = { id: 'a', model_code: 'ST5OV', model_manufacturer: 'AHLM' };
  const marini = { id: 'm', model_code: 'MRC30', model_manufacturer: 'MARINI' }, tei = { id: 't', model_code: 'HEMH-20', model_manufacturer: 'TEI ROCK DRILLS' };
  assert.ok(fits(gear[0], hany) && fits(gear[1], hany) && fits(gear[0], ahlm) && fits(gear[1], ahlm));
  assert.ok(!fits(gear[0], marini) && !fits(gear[1], marini) && !fits(gear[0], tei) && !fits(gear[2], hany) && fits(gear[2], ahlm));
  assert.ok(takesEquipment(gear, hany) && takesEquipment(gear, ahlm) && !takesEquipment(gear, marini) && !takesEquipment(gear, tei));
  assert.equal(planConnect([...gear, marini], 'g1', 'm').ok, false);
  // the manual buttons follow the pairs
  const models = [{ code: 'DPV-H', manual_path: 'manuals/DPV-H' }, { code: 'FM-H' }, { code: 'ST5VC', manual_path: 'manuals/ST5VC' }];
  const docs = [[], [{ code: 'FMH-FLODE', title: 'Flödesmätare' }], []];
  const m = gearManuals(gear, models, docs);
  assert.deepEqual(m.map((x) => x.label), ['Manual - DPV-H', 'Manual - FM-H', 'Manual - ST5VC']);
  assert.equal(m[1].href, '#/manual/FMH-FLODE');
  assert.deepEqual(gearManuals([gear[0]], models, [[]]).map((x) => x.label), ['Manual - DPV-H']);
  assert.deepEqual(gearManuals([], models, []), []);
});

test('the note for the mechanic: connect each unit on the machine, in number order', () => {
  const named = (x, n) => ({ ...x, model_name: n });
  const all = [ic1, ic2, named({ ...fm, host_id: 'a' }, 'Flödesmätare Häny'), named({ ...dpv, host_id: 'a' }, 'DPV-H dataloggare'), named({ ...dpv2, host_id: 'b', archived_at: 'x' }, 'DPV-H dataloggare')];
  assert.deepEqual(connectNotes(all, 'a'), ['Koppla DPV-H-1 (DPV-H dataloggare) till IC310-1', 'Koppla FM-H-1 (Flödesmätare Häny) till IC310-1']);
  assert.deepEqual(connectNotes(all, 'b'), [], 'an archived unit is not mentioned');
  assert.deepEqual(connectNotes(all, 'd'), [], 'equipment itself gets none');
  assert.deepEqual(connectNotes(all, 'nope'), []);
  assert.equal(connectLabel({ number: 'ST5VC-1', model_code: 'ST5VC' }, { number: 'ST5OV-1' }), 'Koppla ST5VC-1 (ST5VC) till ST5OV-1');
});
