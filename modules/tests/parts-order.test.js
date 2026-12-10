// Run: node --test "modules/tests/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOrder, mailtoUrl, mergeRequests, requestLine, validEmail, REQ_STATUS } from '../parts-order.js';
import { itemLocked, itemEditable, signatureText, boardOrder, canFinish, STATUS_LABEL } from '../checklist.js';

const R = (id, part, name, qty, machine, note = '') => ({ id, part_number: part, name, qty, machine_number: machine, note });

test('the same part asked for twice is one line with the sum; different parts stay apart', () => {
  const m = mergeRequests([R('1', '714.842', 'Kolvtätning', 2, 'IC325-1'), R('2', '714.842', 'Kolvtätning', 1, 'IC325-2'), R('3', '', 'Fettpatron', 1, 'IC310-1'), R('4', '', 'fettpatron', 2, 'IC310-1')]);
  assert.equal(m.length, 2); assert.equal(m[0].qty, 3); assert.deepEqual([...m[0].machines], ['IC325-1', 'IC325-2']); assert.equal(m[1].qty, 3); assert.deepEqual(m[0].ids, ['1', '2']);
});

test('the order text lists every part with number, quantity and machine', () => {
  const o = buildOrder({ company: 'Verkstad AB', signer: 'Anna', requests: [R('1', '714.842', 'Kolvtätning 80 mm', 2, 'IC325-1', 'slitage'), R('2', '', 'Fettpatron', 1, 'IC310-1')] });
  assert.equal(o.subject, 'Beställning från Verkstad AB'); assert.equal(o.count, 2); assert.deepEqual(o.ids, ['1', '2']);
  assert.match(o.body, /- 2 st {2}714\.842 {2}Kolvtätning 80 mm {2}\(IC325-1\) - slitage/); assert.match(o.body, /- 1 st {2}Fettpatron {2}\(IC310-1\)/); assert.match(o.body, /Anna\nVerkstad AB$/);
  assert.equal(requestLine(R('x', '', 'Del', 1, ''), ''), '- 1 st  Del');
});

test('mailto: only for a valid address; long orders are cut and flagged; line breaks survive', () => {
  assert.equal(mailtoUrl('inte-en-adress', 's', 'b').url, ''); assert.ok(validEmail('order@leverantor.se')); assert.ok(!validEmail('a@b')); assert.ok(!validEmail('a@b.se, c@d.se'));
  const small = mailtoUrl('order@leverantor.se', 'Beställning', 'rad 1\nrad 2'); assert.match(small.url, /^mailto:order%40leverantor\.se\?subject=Best%C3%A4llning&body=rad%201%0D%0Arad%202$/); assert.equal(small.truncated, false);
  const big = mailtoUrl('order@leverantor.se', 'B', Array.from({ length: 200 }, (_, i) => `- ${i} st  1234.${i}  Lång benämning på delen`).join('\n'));
  assert.ok(big.url.length <= 1900); assert.equal(big.truncated, true);
});

test('a signed point locks 24 h after ITS signature; an open one never locks; only a running inspection can be worked on', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const signed = (h) => ({ done: true, done_at: new Date(now.getTime() - h * 3600000).toISOString() });
  assert.equal(itemLocked(signed(2), now), false); assert.equal(itemLocked(signed(24), now), true); assert.equal(itemLocked({ done: false }, now), false);
  assert.equal(itemLocked({ done: true, done_at: 'junk' }, now), true);          // unusable time: fail closed
  assert.equal(itemEditable({ status: 'open' }, signed(2), now), true); assert.equal(itemEditable({ status: 'paused' }, { done: false }, now), false);
  assert.equal(itemEditable({ status: 'done' }, { done: false }, now), false); assert.equal(itemEditable({ status: 'open' }, signed(30), now), false);
  assert.equal(signatureText({ done: true, done_by_name: 'Anna', done_at: '2026-12-10T08:05:00Z' }, () => '09:05'), 'Anna 09:05'); assert.equal(signatureText({ done: false }), '');
  assert.deepEqual(STATUS_LABEL, { open: 'Pågår', paused: 'Pausad', done: 'Klar', cancelled: 'Avbruten' }); assert.equal(REQ_STATUS.requested, 'Att beställa');
});

test('the incoming board has the latest on top; an inspection can only be finished when every point is signed', () => {
  const l = boardOrder([{ id: 'a', created_at: '2026-12-01T08:00:00Z' }, { id: 'c', created_at: '2026-12-03T08:00:00Z' }, { id: 'b', created_at: '2026-12-02T08:00:00Z' }]);
  assert.deepEqual(l.map((x) => x.id), ['c', 'b', 'a']);
  assert.equal(canFinish([{ done: true }, { done: true }]), true); assert.equal(canFinish([{ done: true }, { done: false }]), false); assert.equal(canFinish([]), false);
});
