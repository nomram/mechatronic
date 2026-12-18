import test from 'node:test';
import assert from 'node:assert/strict';
import { threadKey, myCursor, theirCursor, buildThreads, layoutThread, dayLabel, initials, hueOf } from '../messages-view.js';

const ME = 'me'; const ANN = 'ann'; const BO = 'bo';
const msg = (id, from, to, at, body = 'x') => ({ id, sender_id: from, recipient_id: to, body, created_at: at });
const people = [{ id: ME, name: 'Jag' }, { id: ANN, name: 'Anna Berg' }, { id: BO, name: 'Bo' }];

test('which conversation a message belongs to', () => {
  assert.equal(threadKey(msg(1, ANN, null, '2026-12-18T08:00:00Z'), ME), 'all');
  assert.equal(threadKey(msg(2, ANN, ME, '2026-12-18T08:00:00Z'), ME), ANN);            // from her to me: her thread
  assert.equal(threadKey(msg(3, ME, ANN, '2026-12-18T08:00:00Z'), ME), ANN);            // from me to her: also her thread
});

test('the list: everyone is there, Alla first, most recent first, unread counted from the read position', () => {
  const ms = [msg(1, ANN, ME, '2026-12-18T08:00:00Z'), msg(2, ME, ANN, '2026-12-18T08:01:00Z'), msg(3, BO, null, '2026-12-18T09:00:00Z'), msg(4, BO, ME, '2026-12-18T09:05:00Z')];
  const t = buildThreads(ms, people, ME, [{ user_id: ME, thread: ANN, read_upto: 1 }]);
  assert.deepEqual(t.map((x) => x.key), ['all', BO, ANN]);
  assert.equal(t.find((x) => x.key === 'all').unread, 1);                              // Bo's announcement
  assert.equal(t.find((x) => x.key === BO).unread, 1);
  assert.equal(t.find((x) => x.key === ANN).unread, 0);                                // read up to 1; the id 2 is my own message
  const quiet = buildThreads([], people, ME);
  assert.deepEqual(quiet.map((x) => x.key), ['all', ANN, BO]);                         // no messages: A-Z
  assert.equal(buildThreads([msg(9, 'gone', ME, '2026-12-18T09:00:00Z')], people, ME).find((x) => x.key === 'gone').name, 'Okänd');
});

test('read positions: mine, and the other person\'s in our chat', () => {
  const c = [{ user_id: ME, thread: ANN, read_upto: '7' }, { user_id: ANN, thread: ME, read_upto: 5 }, { user_id: ANN, thread: BO, read_upto: 9 }];
  assert.equal(myCursor(c, ANN, ME), 7); assert.equal(myCursor(c, BO, ME), 0);
  assert.equal(theirCursor(c, ANN, ME), 5); assert.equal(theirCursor(c, BO, ME), 0);
});

test('the thread: day separators, an unread divider, bubbles grouped by sender within 5 minutes', () => {
  const ms = [
    msg(1, ANN, ME, '2026-12-17T10:00:00Z'),
    msg(2, ME, ANN, '2026-12-18T08:00:00Z'), msg(3, ME, ANN, '2026-12-18T08:02:00Z'), msg(4, ME, ANN, '2026-12-18T08:30:00Z'),
    msg(5, ANN, ME, '2026-12-18T08:31:00Z'),
  ];
  const l = layoutThread(ms, { me: ME, seenUpto: 4, today: '2026-12-18' });
  assert.deepEqual(l.filter((x) => x.type === 'day').map((x) => x.label), ['Igår', 'Idag']);
  assert.equal(l.filter((x) => x.type === 'unread').length, 1);
  assert.equal(l[l.findIndex((x) => x.type === 'unread') + 1].m.id, 5);                // the divider sits right before the first new message
  const m = l.filter((x) => x.type === 'msg');
  assert.deepEqual(m.map((x) => [x.m.id, x.first, x.last]), [[1, true, true], [2, true, false], [3, false, true], [4, true, true], [5, true, true]]);
  assert.ok(m.filter((x) => x.mine).length === 3);
  // nothing new: no divider
  assert.equal(layoutThread(ms, { me: ME, seenUpto: 99, today: '2026-12-18' }).filter((x) => x.type === 'unread').length, 0);
});

test('labels, initials and colours', () => {
  assert.equal(dayLabel('2026-12-18', '2026-12-18'), 'Idag'); assert.equal(dayLabel('2026-12-17', '2026-12-18'), 'Igår'); assert.equal(dayLabel('2026-12-10', '2026-12-18'), 'tors 10 dec');
  assert.equal(initials('Anna Berg'), 'AB'); assert.equal(initials('Demo Mekaniker'), 'DM'); assert.equal(initials('bo'), 'BO'); assert.equal(initials(''), '?');
  assert.equal(hueOf('Anna Berg'), hueOf('Anna Berg')); assert.notEqual(hueOf('Anna Berg'), hueOf('Bo')); assert.ok(hueOf('x') >= 0 && hueOf('x') < 360);
});
