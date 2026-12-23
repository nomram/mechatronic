import test from 'node:test';
import assert from 'node:assert/strict';
import { check, stage, unstage, stale, describe, applyOrder, effective } from '../card-draft.js';

const mk = (id, number, model_code, category, extra = {}) => ({ id, number, model_code, model_category: category, ...extra });
const a = mk('a', 'IC310-1', 'IC310', 'maskin', { model_manufacturer: 'HÄNY' }), b = mk('b', 'IC325-1', 'IC325', 'maskin', { model_manufacturer: 'HÄNY' });
const d1 = mk('d1', 'DPV-H-1', 'DPV-H', 'utrustning', { host_id: 'a' }), d2 = mk('d2', 'DPV-H-2', 'DPV-H', 'utrustning'), f = mk('f', 'FM-H-1', 'FM-H', 'utrustning');
const all = [a, b, d1, d2, f];

test('a change is only planned: the machines are untouched, and one that ends where it began is gone', () => {
  let d = stage(all, {}, 'f', 'a');
  assert.deepEqual(d, { f: { base: null, host: 'a' } });
  assert.equal(f.host_id, undefined); assert.equal(effective(all, d).find((x) => x.id === 'f').host_id, 'a');
  d = stage(all, d, 'f', 'b'); assert.deepEqual(d.f, { base: null, host: 'b' }, 'the start stays the saved place');
  assert.deepEqual(stage(all, d, 'f', null), {});
  assert.deepEqual(describe(all, stage(all, {}, 'd1', 'b')).map((c) => c.text), ['Flytta DPV-H-1 från IC310-1 till IC325-1']);
  assert.deepEqual(describe(all, stage(all, {}, 'd1', null)).map((c) => c.text), ['Koppla loss DPV-H-1 från IC310-1']);
});

test('one of each kind counts the planned changes too, and undo takes back what stands in the way', () => {
  assert.equal(check(all, {}, 'd2', 'a').conflict, 'host_has');
  const off = stage(all, {}, 'd1', null);
  assert.equal(check(all, off, 'd2', 'a').ok, true, 'free once the other one is planned off');
  const both = stage(all, off, 'd2', 'a');
  assert.equal(check(all, both, 'd1', 'a').conflict, 'host_has');
  assert.deepEqual(unstage(all, both, 'd1'), {}, 'DPV-H-1 goes back, so DPV-H-2 cannot stay planned there');
  assert.deepEqual(unstage(all, both, 'd2'), off);
});

test('sent in an order that never puts two of a kind on a machine on the way', () => {
  const swapped = [a, b, d1, { ...d2, host_id: 'b' }];
  const d = { d1: { base: 'a', host: 'b' }, d2: { base: 'b', host: 'a' } };
  assert.deepEqual(applyOrder(swapped, d), [{ op: 'disconnect', gear: 'd1' }, { op: 'connect', gear: 'd2', host: 'a' }, { op: 'connect', gear: 'd1', host: 'b' }]);
  const chain = { d2: { base: null, host: 'a' }, d1: { base: 'a', host: 'b' } };
  assert.deepEqual(applyOrder(all, chain), [{ op: 'connect', gear: 'd1', host: 'b' }, { op: 'connect', gear: 'd2', host: 'a' }]);
});

test('a change somebody else made meanwhile is noticed, so nothing is sent over it', () => {
  const d = stage(all, {}, 'd1', 'b');
  assert.deepEqual(stale(all, d), []);
  assert.deepEqual(stale([a, b, { ...d1, host_id: null }, d2], d), ['d1']);
  assert.deepEqual(stale([a, b, d2], d), ['d1'], 'archived or gone');
});
