import { test } from 'node:test';
import assert from 'node:assert/strict';
import { takePlace, giveBack } from './daily-limit.js';
import { subscriptionToken } from './sub-token.js';

// the little of the database client the limit uses
function fakeDb() {
  const rows = []; let next = 1;
  return {
    rows,
    from: () => ({
      insert: (r) => ({ select: () => ({ single: async () => { const row = { ...r, id: next++, at: new Date().toISOString() }; rows.push(row); return { data: { id: row.id }, error: null }; } }) }),
      select: () => ({ eq: (c, key) => ({ gte: async () => ({ data: rows.filter((r) => r.key_hash === key), error: null }) }) }),
      delete: () => ({ eq: async (c, id) => { const i = rows.findIndex((r) => r.id === id); if (i >= 0) rows.splice(i, 1); return { error: null }; } }),
    }),
  };
}
const today = () => true;

test('questions sent at the same moment cannot pass the daily limit', async () => {
  const db = fakeDb();
  const all = await Promise.all(Array.from({ length: 12 }, () => takePlace(db, 'q:a', 5, today)));
  assert.equal(all.filter((p) => p.ok).length, 5);
  assert.equal(db.rows.length, 5);                                    // the refused ones gave their place back
  assert.deepEqual(all.filter((p) => p.ok).map((p) => p.used), [1, 2, 3, 4, 5]);
});

test('a question that got no answer does not count', async () => {
  const db = fakeDb();
  const p = await takePlace(db, 'q:a', 1, today);
  assert.equal((await takePlace(db, 'q:a', 1, today)).ok, false);
  await giveBack(db, p.id);
  assert.equal((await takePlace(db, 'q:a', 1, today)).ok, true);
});

test('the unsubscribe link stays the same from mail to mail, per address and per secret', async () => {
  const s = 'a-long-enough-server-secret';
  const a = await subscriptionToken(s, 'Kund@Example.com ');
  assert.match(a, /^[0-9a-f]{48}$/);
  assert.equal(await subscriptionToken(s, 'kund@example.com'), a);
  assert.notEqual(await subscriptionToken(s, 'annan@example.com'), a);
  assert.notEqual(await subscriptionToken(s + 'x', 'kund@example.com'), a);
  assert.notEqual(await subscriptionToken('', 'kund@example.com'), await subscriptionToken('', 'kund@example.com'));   // no secret: never guessable
});
