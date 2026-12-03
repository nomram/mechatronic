// Run: node --test "modules/tests/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toView, fromView, viewSize, simplify, pathD, distanceTo, hit, sanitizeAnn, normalizeDoc, mergeDocs, docKey, countAnns, summarize, LIMITS } from '../annotations.js';

const W = 600; const H = 800;
test('a point maps to the screen and back for every rotation', () => {
  for (const rot of [0, 90, 180, 270, 360, -90]) {
    for (const [x, y] of [[0, 0], [600, 800], [123.4, 567.8], [300, 10]]) {
      const [vx, vy] = toView(rot, W, H, x, y); const { w, h } = viewSize(((rot % 360) + 360) % 360, W, H);
      assert.ok(vx >= -1e-9 && vx <= w + 1e-9 && vy >= -1e-9 && vy <= h + 1e-9, `${rot}: inside the rotated page`);
      const [bx, by] = fromView(rot, W, H, vx, vy);
      assert.ok(Math.abs(bx - x) < 1e-9 && Math.abs(by - y) < 1e-9, `${rot} round trip`);
    }
  }
  assert.deepEqual(toView(90, W, H, 0, 0), [800, 0]);          // the top-left corner goes to the top-right when turned clockwise
  assert.deepEqual(toView(180, W, H, 0, 0), [600, 800]);
  assert.deepEqual(viewSize(90, W, H), { w: 800, h: 600 });
});

test('simplify keeps the shape of a stroke with far fewer points', () => {
  const pts = Array.from({ length: 400 }, (_, i) => [i, Math.sin(i / 20) * 30]);
  const s = simplify(pts, 0.6);
  assert.ok(s.length < 140 && s.length > 10); assert.deepEqual(s[0], pts[0]); assert.deepEqual(s[s.length - 1], pts[399]);
  assert.deepEqual(simplify([[0, 0], [1, 1]]), [[0, 0], [1, 1]]);
  assert.equal(simplify([[0, 0], [5, 0], [10, 0]]).length, 2);       // a straight line needs two points
});

test('path data is deterministic, rotated, and a single tap is a dot', () => {
  assert.equal(pathD([[10, 20]], 0, W, H), 'M10 20l0.01 0');
  assert.match(pathD([[0, 0], [10, 10], [20, 0]], 0, W, H), /^M0 0Q10 10 15 5L20 0$/);
  assert.match(pathD([[0, 0], [10, 10]], 90, W, H), /^M800 0/);
});

test('eraser hit-testing', () => {
  const s = { type: 'stroke', width: 4, points: [[0, 0], [100, 0]] };
  assert.equal(distanceTo(s.points, 50, 5), 5);
  assert.equal(hit(s, 50, 5), true); assert.equal(hit(s, 50, 40), false); assert.equal(hit(s, 150, 0, 8), false);
  assert.equal(hit({ type: 'note', x: 10, y: 10 }, 20, 12), true);
});

const stroke = (o = {}) => ({ id: 'abc12345', type: 'stroke', tool: 'pen', color: '#ef5350', width: 2, points: [[1, 2], [3, 4]], at: 1, ...o });
test('annotations from storage or a file are validated', () => {
  assert.ok(sanitizeAnn(stroke()));
  assert.equal(sanitizeAnn(stroke({ color: 'red' })), null); assert.equal(sanitizeAnn(stroke({ color: 'url(javascript:1)' })), null);
  assert.equal(sanitizeAnn(stroke({ tool: 'laser' })), null); assert.equal(sanitizeAnn(stroke({ width: 9999 })), null);
  assert.equal(sanitizeAnn(stroke({ points: [] })), null); assert.equal(sanitizeAnn(stroke({ points: [[1, NaN]] })), null); assert.equal(sanitizeAnn(stroke({ points: [[1]] })), null);
  assert.equal(sanitizeAnn(stroke({ points: Array.from({ length: LIMITS.points + 1 }, () => [1, 1]) })), null);
  assert.equal(sanitizeAnn(stroke({ id: '../../x' })), null); assert.equal(sanitizeAnn(null), null); assert.equal(sanitizeAnn({ type: 'script' }), null);
  const n = sanitizeAnn({ id: 'note0001', type: 'note', x: 5, y: 6, color: '#FDD835', text: 'Byt\u0000 <b>fort</b>‮' });
  assert.equal(n.color, '#fdd835'); assert.equal(n.text, 'Byt <b>fort</b>');            // control/bidi characters removed; markup is kept as TEXT (rendered with textContent)
});

test('a library document is normalised and bounded', () => {
  const doc = normalizeDoc({ v: 1, model: 'IC325', sha: 'a'.repeat(64), name: 'Manual', updated: 5, pages: { 3: [stroke(), { bad: 1 }], x: [stroke({ id: 'zzzzzzz1' })], 99999: [stroke({ id: 'zzzzzzz2' })], 4: 'nope' } });
  assert.deepEqual(Object.keys(doc.pages), ['3']); assert.equal(doc.pages[3].length, 1); assert.equal(countAnns(doc), 1);
  assert.equal(normalizeDoc({ v: 2 }), null); assert.equal(normalizeDoc({ v: 1, model: '../x', sha: 'a'.repeat(64) }), null); assert.equal(normalizeDoc({ v: 1, model: 'IC', sha: 'zz' }), null);
  assert.equal(normalizeDoc({ v: 1, model: 'IC', sha: 'a'.repeat(16), pages: { 1: Array.from({ length: LIMITS.perPage + 50 }, (_, i) => stroke({ id: 'id' + String(i).padStart(6, '0') })) } }).pages[1].length, LIMITS.perPage);
});

test('merging an import keeps everything and never duplicates', () => {
  const a = normalizeDoc({ v: 1, model: 'IC325', sha: 'a'.repeat(32), updated: 1, pages: { 1: [stroke({ id: 'same0001' })], 2: [stroke({ id: 'only_a01' })] } });
  const b = normalizeDoc({ v: 1, model: 'IC325', sha: 'a'.repeat(32), updated: 9, pages: { 1: [stroke({ id: 'same0001' }), stroke({ id: 'only_b01' })], 3: [stroke({ id: 'only_b02' })] } });
  const m = mergeDocs(a, b);
  assert.deepEqual(Object.keys(m.pages).sort(), ['1', '2', '3']); assert.equal(m.pages[1].length, 2); assert.equal(m.updated, 9); assert.equal(countAnns(m), 4);
  assert.deepEqual(summarize(m).map((s) => s.page), [1, 2, 3]);
});

test('library keys are per person, per manual, per manual version', () => {
  assert.equal(docKey('u1', 'ic325', 'ABCDEF0123456789zz'), 'u1|IC325|ABCDEF0123456789');
  assert.notEqual(docKey('u1', 'IC325', 'a'.repeat(16)), docKey('u2', 'IC325', 'a'.repeat(16)));
  assert.notEqual(docKey('u1', 'IC325', 'a'.repeat(16)), docKey('u1', 'IC325', 'b'.repeat(16)));
});
