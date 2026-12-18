import test from 'node:test';
import assert from 'node:assert/strict';
import { add, setQty, remove, normalize, units, lines, toOrderLines, clampQty, MAX_LINES, MAX_QTY } from '../basket.js';

const a = { id: 'a1', part_number: '714.850', name: 'Packning 90 mm', manufacturer: 'HÄNY', btk: 'BTK1' };
const b = { id: 'b2', part_number: 'X-5521', name: 'Packbox', manufacturer: 'Schwing' };

test('basket: adding the same article again adds to its quantity; other articles get their own line', () => {
  let l = add([], a, 2).list; l = add(l, b, 1).list; l = add(l, a, 3).list;
  assert.equal(lines(l), 2); assert.equal(l[0].qty, 5); assert.equal(units(l), 6);
});
test('basket: quantity is a whole number from 1 to 999, whatever is typed', () => {
  assert.equal(clampQty('0'), 1); assert.equal(clampQty(-4), 1); assert.equal(clampQty('abc'), 1); assert.equal(clampQty(2.6), 3); assert.equal(clampQty(5000), MAX_QTY);
  assert.equal(add([], a, 5000).list[0].qty, MAX_QTY); assert.equal(add([{ ...a, qty: 999 }], a, 5).list[0].qty, MAX_QTY);
  assert.equal(setQty([{ ...a, qty: 2 }], 'a1', 0)[0].qty, 1);
});
test('basket: change and remove a line; removing an unknown id changes nothing', () => {
  let l = add(add([], a, 1).list, b, 1).list;
  l = setQty(l, 'b2', 7); assert.equal(l[1].qty, 7);
  assert.deepEqual(remove(l, 'a1').map((x) => x.id), ['b2']); assert.equal(remove(l, 'zzz').length, 2);
});
test('basket: it is full at the line limit, but an article already inside can still grow', () => {
  let l = []; for (let i = 0; i < MAX_LINES; i++) l = add(l, { id: 'id' + i, part_number: 'P' + i, name: '' }, 1).list;
  assert.equal(l.length, MAX_LINES);
  const r = add(l, { id: 'new', part_number: 'N', name: '' }, 1); assert.equal(r.full, true); assert.equal(r.list.length, MAX_LINES);
  assert.equal(add(l, { id: 'id0', part_number: 'P0', name: '' }, 4).list[0].qty, 5);
});
test('basket: what comes back from storage is cleaned (junk, duplicates, control characters, too long)', () => {
  const n = normalize([null, 5, 'x', { id: '', part_number: 'x' }, { id: 'k', part_number: '', name: '' }, { id: 'a', part_number: 'A\u0000B', name: 'n', qty: '3' }, { id: 'a', part_number: 'dup', qty: 1 }]);
  assert.deepEqual(n, [{ id: 'a', part_number: 'A B', name: 'n', manufacturer: '', btk: '', qty: 3 }]);
  assert.deepEqual(normalize('nope'), []);
});
test('basket: the order lines match what the warehouse mail accepts', () => {
  assert.deepEqual(toOrderLines(add([], a, 2).list), [{ qty: 2, part_number: '714.850', name: 'Packning 90 mm', machine: '', note: '' }]);
});
