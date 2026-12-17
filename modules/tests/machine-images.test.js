import test from 'node:test';
import assert from 'node:assert/strict';
import { addImage, setMain, reorder, moved, removeImage, fitSize, isJpegDataUrl, MAX_IMAGES } from '../machine-images.js';

const J = 'data:image/jpeg;base64,AAAA';
const make = (n) => { let l = []; for (let i = 1; i <= n; i++) l = addImage(l, { id: 'p' + i, thumb: J }); return l; };

test('the first picture is main, positions count up, at most five', () => {
  const l = make(5);
  assert.deepEqual(l.map((p) => [p.id, p.position, p.is_main]), [['p1', 1, true], ['p2', 2, false], ['p3', 3, false], ['p4', 4, false], ['p5', 5, false]]);
  assert.throws(() => addImage(l, { id: 'p6', thumb: J }), /högst 5/);
  assert.equal(MAX_IMAGES, 5);
});
test('main can be moved to another picture and there is always exactly one', () => {
  const l = setMain(make(3), 'p3');
  assert.deepEqual(l.map((p) => p.is_main), [false, false, true]);
  assert.throws(() => setMain(l, 'nope'), /finns inte/);
});
test('reordering needs every id exactly once', () => {
  const l = reorder(make(3), ['p3', 'p1', 'p2']);
  assert.deepEqual(l.map((p) => [p.id, p.position]), [['p3', 1], ['p1', 2], ['p2', 3]]);
  assert.throws(() => reorder(make(3), ['p1', 'p2']), /varje bild/);
  assert.throws(() => reorder(make(3), ['p1', 'p1', 'p2']), /varje bild/);
  assert.throws(() => reorder(make(3), ['p1', 'p2', 'zz']), /varje bild/);
});
test('moved() swaps with the neighbour and stops at the ends', () => {
  const l = make(3);
  assert.deepEqual(moved(l, 'p2', -1), ['p2', 'p1', 'p3']);
  assert.deepEqual(moved(l, 'p2', 1), ['p1', 'p3', 'p2']);
  assert.deepEqual(moved(l, 'p1', -1), ['p1', 'p2', 'p3']);
  assert.deepEqual(moved(l, 'p3', 1), ['p1', 'p2', 'p3']);
});
test('removing the main picture hands main to the first one left; positions close up', () => {
  const l = removeImage(make(3), 'p1');
  assert.deepEqual(l.map((p) => [p.id, p.position, p.is_main]), [['p2', 1, true], ['p3', 2, false]]);
  assert.deepEqual(removeImage(make(3), 'p2').map((p) => [p.id, p.position, p.is_main]), [['p1', 1, true], ['p3', 2, false]]);
  assert.deepEqual(removeImage(make(1), 'p1'), []);
  assert.throws(() => removeImage(make(1), 'zz'), /finns inte/);
});
test('the functions do not change their input', () => {
  const l = make(2); const copy = JSON.stringify(l);
  setMain(l, 'p2'); reorder(l, ['p2', 'p1']); removeImage(l, 'p1'); addImage(l, { id: 'x', thumb: J });
  assert.equal(JSON.stringify(l), copy);
});
test('fitSize scales the longest side down and never up', () => {
  assert.deepEqual(fitSize(4000, 3000, 1280), { width: 1280, height: 960 });
  assert.deepEqual(fitSize(3000, 4000, 480), { width: 360, height: 480 });
  assert.deepEqual(fitSize(800, 600, 1280), { width: 800, height: 600 });
  assert.deepEqual(fitSize(0, 0, 100), { width: 1, height: 1 });
});
test('only small JPEG data addresses count as pictures', () => {
  assert.equal(isJpegDataUrl(J), true);
  assert.equal(isJpegDataUrl('data:image/svg+xml;base64,AAAA'), false);
  assert.equal(isJpegDataUrl('https://evil.example/x.jpg'), false);
  assert.equal(isJpegDataUrl(null), false);
});
