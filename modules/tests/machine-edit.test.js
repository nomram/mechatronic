import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedFields, clashing, sameSerial } from '../machine-edit.js';

const before = { name: 'Pump', serial: 'A1', notes: 'rad 1\nrad 2', assigned_to: null };

test('only what was changed is sent; line endings and outer spaces are not a change', () => {
  assert.deepEqual(changedFields(before, { name: 'Pump ', serial: 'A1', notes: 'rad 1\r\nrad 2', assigned_to: '' }), []);
  assert.deepEqual(changedFields(before, { name: 'Pumpen', serial: 'A1', notes: before.notes }), ['name']);
});

test('a clash is a field both sides changed, to different things', () => {
  const after = { name: 'Pumpen', serial: 'B2', notes: before.notes };
  assert.deepEqual(clashing(before, { ...before, notes: 'en kollegas anteckning' }, after), []);
  assert.deepEqual(clashing(before, { ...before, serial: 'C3' }, after), ['serial']);
  assert.deepEqual(clashing(before, { ...before, serial: 'B2' }, after), []);
});

test('the same serial number on another active machine is found', () => {
  const list = [{ id: 1, serial: 'ab-7' }, { id: 2, serial: 'AB-7 ' }, { id: 3, serial: 'AB-7', archived_at: 'x' }, { id: 4, serial: '' }];
  assert.deepEqual(sameSerial(list, 'AB-7', 1).map((m) => m.id), [2]);
  assert.deepEqual(sameSerial(list, '  '), []);
});
