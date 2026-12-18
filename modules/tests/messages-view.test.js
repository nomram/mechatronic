import test from 'node:test';
import assert from 'node:assert/strict';
import { threadKey, myCursor, theirCursor, buildThreads, layoutThread, dayLabel, initials, hueOf, groupReactions, chatTitle, emojiKey, isReaction, foreignPair, REACTIONS, PICKER } from '../messages-view.js';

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

const CAT = '11111111-1111-4111-8111-111111111111'; const GRP = '22222222-2222-4222-8222-222222222222';
const ann = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', bo = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', me = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ppl = [{ id: me, name: 'Jag Själv' }, { id: ann, name: 'Anna Berg' }, { id: bo, name: 'Bo Lind' }];

test('group chats: their messages go to the group, which has its own read position, name and unread count', () => {
  const chats = [{ id: GRP, name: null, created_at: '2026-12-18T07:00:00Z' }]; const members = [me, ann, bo].map((u) => ({ chat_id: GRP, user_id: u }));
  const ms = [{ id: 5, sender_id: ann, recipient_id: null, chat_id: GRP, body: 'hej', created_at: '2026-12-18T08:00:00Z' }, { id: 6, sender_id: bo, recipient_id: null, chat_id: GRP, body: 'hej igen', created_at: '2026-12-18T08:01:00Z' }];
  assert.equal(threadKey(ms[0], me), GRP);
  const t = buildThreads(ms, ppl, me, [{ user_id: me, thread: GRP, read_upto: 5 }], { chats, members });
  const g = t.find((x) => x.key === GRP);
  assert.equal(g.kind, 'group'); assert.equal(g.name, 'Anna, Bo'); assert.equal(g.unread, 1); assert.equal(g.msgs.length, 2);
  assert.equal(t.find((x) => x.key === 'all').unread, 0, 'a group message is not an announcement');
  assert.equal(chatTitle({ id: GRP, name: 'Bygget' }, members, ppl, me), 'Bygget');
  assert.equal(buildThreads([], ppl, me, [], { chats, members }).find((x) => x.key === GRP).msgs.length, 0, 'a new group without messages is in the list');
});

test('the administrators\' overview: other people\'s chats are listed last, read only, never unread', () => {
  const ms = [
    { id: 1, sender_id: ann, recipient_id: bo, body: 'privat', created_at: '2026-12-18T08:00:00Z', foreign: true },
    { id: 2, sender_id: bo, recipient_id: ann, body: 'svar', created_at: '2026-12-18T08:01:00Z', foreign: true },
    { id: 3, sender_id: ann, recipient_id: me, body: 'till mig', created_at: '2026-12-18T07:00:00Z' },
  ];
  const t = buildThreads(ms, ppl, me, [], {});
  const f = t.find((x) => x.kind === 'foreign');
  assert.equal(f.key, 'x_' + [ann, bo].sort().join('_')); assert.equal(f.readOnly, true); assert.equal(f.unread, 0); assert.equal(f.msgs.length, 2); assert.equal(f.name, 'Anna Berg och Bo Lind');
  assert.deepEqual(foreignPair(f.key), [ann, bo].sort());
  assert.equal(t[t.length - 1].kind, 'foreign', 'foreign chats come after everything that is the person\'s own');
  assert.equal(t.find((x) => x.key === ann).unread, 1);
  assert.equal(foreignPair('x_nope'), null);
});

test('reactions: the friendly emojis only, grouped in a fixed order, mine marked; a heart with or without its variation selector is the same', () => {
  assert.deepEqual(REACTIONS.slice(0, 3), ['👍', '❤️', '😂']); assert.ok(REACTIONS.every((e) => PICKER.includes(e)));
  assert.equal(emojiKey('❤️'), emojiKey('❤')); assert.ok(isReaction('❤')); assert.ok(!isReaction('💩'));
  const rx = [{ message_id: 7, user_id: ann, emoji: '❤' }, { message_id: 7, user_id: me, emoji: '👍' }, { message_id: 7, user_id: bo, emoji: '👍' }, { message_id: 8, user_id: bo, emoji: '😂' }];
  const g = groupReactions(rx, 7, me);
  assert.deepEqual(g.map((x) => [x.emoji, x.count, x.mine]), [['👍', 2, true], ['❤️', 1, false]]);
  assert.deepEqual(groupReactions(rx, 9, me), []);
});
