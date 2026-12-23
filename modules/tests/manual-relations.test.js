import test from 'node:test';
import assert from 'node:assert/strict';
import { itemsIn, family, itemsOfConversation, manualsOf, RELATED } from '../manual-relations.js';
import { buildIndex, search } from '../rag.js';

const MODELS = ['IC310', 'IC311', 'IC325', 'IC650712', 'DPV-H', 'FM-H', 'HEMH-20', 'TE1000', 'MRC30', 'ID800', 'MA5002ID', 'MR6PN', 'MA100S3R', 'ST5OV', 'ST5VC']
  .map((code) => ({ code, manual_path: ['FM-H', 'DPV-H'].includes(code) ? null : 'manuals/' + code }));

test('a question names its item by code, machine number or everyday word', () => {
  assert.deepEqual(itemsIn('Hur byter jag olja på IC310-1?', MODELS), ['IC310']);
  assert.deepEqual(itemsIn('flödesmätaren visar fel', MODELS), ['FM-H']);
  assert.deepEqual(itemsIn('MR-6 PN tryckluft', MODELS), ['MR6PN']);
  assert.deepEqual(itemsIn('vilket vridmoment har hemh?', MODELS), ['HEMH-20']);
  assert.deepEqual(itemsIn('vilka maskiner är lediga?', MODELS), []);
});

test('each item reaches its relatives and nothing else', () => {
  assert.deepEqual(family(['IC310']), ['IC310', 'IC311', 'FM-H', 'DPV-H']);
  assert.deepEqual(family(['HEMH-20']), ['HEMH-20', 'TE1000']);
  assert.deepEqual(family(['MR6PN']).filter((c) => /^IC|HEMH|ST5|MRC/.test(c)), []);
  for (const [code, rel] of Object.entries(RELATED)) assert.ok(!rel.includes(code), code);
});

test('a follow-up keeps the item of the question before it', () => {
  assert.deepEqual(itemsOfConversation('och hur ofta?', ['service på IC325'], MODELS), { items: ['IC325'], inherited: true });
  assert.deepEqual(itemsOfConversation('och HEMH då?', ['service på IC325'], MODELS), { items: ['HEMH-20'], inherited: false });
});

test('only the manuals and documents of the family are read and searched; a shared file is found under the code it is loaded as', () => {
  const docs = [{ code: 'FMH-FLODE', model_code: 'FM-H', path: 'manuals/IC-FLODESMATARE' }, { code: 'PUMP-DOC', model_code: 'IC310', path: 'manuals/PUMP' }, { code: 'PUMP-DOC-311', model_code: 'IC311', path: 'manuals/PUMP' }];
  assert.deepEqual(manualsOf(family(['IC325']), MODELS, docs), ['IC325', 'FMH-FLODE']);
  assert.deepEqual(manualsOf(['IC311'], MODELS, docs), ['IC311', 'PUMP-DOC']);
  assert.deepEqual(manualsOf(['MR6PN'], MODELS, docs), ['MR6PN']);
  assert.deepEqual(family(['MR6PN']), ['MR6PN', 'MA100S3R']);
  const index = buildIndex([{ model: 'IC325', page: 1, text: 'byt hydraulolja' }, { model: 'HEMH-20', page: 2, text: 'byt hydraulolja' }]);
  assert.deepEqual(search(index, 'hydraulolja', { model: ['IC325'] }).map((h) => h.doc.model), ['IC325']);
  assert.deepEqual(search(index, 'hydraulolja', { model: [] }), []);
});
