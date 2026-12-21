import test from 'node:test';
import assert from 'node:assert/strict';
import { specItems, modelSiteUrl, MODEL_SITE } from '../spec-list.js';
import { EXTRA_MODELS, PUMP_NOTES } from '../seed-equipment.js';

test('a model text becomes a description and bullets with labels', () => {
  const r = specItems('Injekteringspump ZMP 610. Max flöde 1,5 m³/h, max tryck 100 bar, 9,1 kW. Blandare/omrörare 100/150 l.');
  assert.equal(r.intro, 'Injekteringspump ZMP 610.');
  assert.deepEqual(r.items[0], { label: 'Max flöde', value: '1,5 m³/h' });
  assert.deepEqual(r.items[1], { label: 'Max tryck', value: '100 bar' });
  assert.deepEqual(r.items[2], { text: '9,1 kW' });
  assert.deepEqual(r.items[3], { label: 'Blandare/omrörare', value: '100/150 l' });
});
test('commas inside brackets stay, a sentence with a colon gets its label, one sentence stays a paragraph', () => {
  const r = specItems('MARINI MR-6 PN: portabel borrvagn. Rotationshuvud EP 95 (80 daNm, 40 rpm) eller EP 120 (120 daNm, 45 rpm). Tillval: pneumatisk klämma och säkerhetsbur. Vikt 300 kg (kort slag) eller 330 kg.');
  assert.match(r.intro, /^MARINI MR-6 PN/);
  assert.deepEqual(r.items[0], { text: 'Rotationshuvud EP 95 (80 daNm, 40 rpm) eller EP 120 (120 daNm, 45 rpm)' });
  assert.deepEqual(r.items[1], { label: 'Tillval', value: 'pneumatisk klämma och säkerhetsbur' });
  assert.deepEqual(r.items[2], { label: 'Vikt', value: '300 kg (kort slag) eller 330 kg' });
  assert.deepEqual(specItems('Bara en mening här'), { intro: 'Bara en mening här', items: [] });
  assert.deepEqual(specItems(''), { intro: '', items: [] }); assert.deepEqual(specItems(null), { intro: '', items: [] });
});
test('every seeded text parses into several bullets without losing words', () => {
  for (const m of EXTRA_MODELS.filter((x) => x.notes.length > 120)) {
    const r = specItems(m.notes); assert.ok(r.intro && r.items.length >= 1, m.code);
    const back = [r.intro, ...r.items.map((x) => x.label ? x.label + ' ' + x.value : x.text)].join(' ').toLowerCase().replace(/[^a-zåäö0-9]/g, '');
    assert.ok(back.length >= m.notes.toLowerCase().replace(/[^a-zåäö0-9]/g, '').length * 0.97, m.code + ' keeps its words');
  }
  for (const t of Object.values(PUMP_NOTES)) assert.ok(specItems(t).items.length >= 2);
});
test('website pages: models are found by code or name, others have none, addresses are the company site over https', () => {
  assert.equal(modelSiteUrl('MR6PN'), 'https://www.betongakuten.se/produkter/marini/sl%C3%A4ntstabilisering/mr-6');
  assert.equal(modelSiteUrl('st-5 ov'), 'https://www.betongakuten.se/produkter/ahlm/st-5');
  assert.equal(modelSiteUrl('FM-H'), ''); assert.equal(modelSiteUrl(''), '');
  for (const p of Object.values(MODEL_SITE)) assert.match(p, /^[a-zA-Z0-9%-]+(\/[a-zA-Z0-9%-]+)+$/);
});
