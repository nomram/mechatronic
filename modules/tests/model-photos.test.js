import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MODEL_PHOTOS, modelPhotos } from '../model-photos.js';

test('extra model pictures: found by code or by name, every file exists, a model without any gives none', () => {
  assert.equal(modelPhotos('MR6PN').length, 4);
  assert.equal(modelPhotos('mr-6 pn').length, 4);
  assert.equal(modelPhotos('FM-H')[0].src, 'img/models/FM-H-2.webp');
  assert.deepEqual(modelPhotos('IC310'), []); assert.deepEqual(modelPhotos(''), []); assert.deepEqual(modelPhotos(null), []);
  assert.equal(modelPhotos('MR6PN')[0].src, 'img/models/MR6PN.webp', 'the main picture comes first');
  for (const list of Object.values(MODEL_PHOTOS)) for (const p of list) {
    assert.ok(fs.existsSync(new URL('../../img/models/' + p.file, import.meta.url)), p.file);
    assert.ok(p.alt.length > 3);
    assert.ok(fs.statSync(new URL('../../img/models/' + p.file, import.meta.url)).size < 150000, p.file + ' is light');
  }
});
