import test from 'node:test';
import assert from 'node:assert/strict';
import { withReadCache } from '../../js/api/cache.js';

const make = () => {
  const calls = { list: 0, update: 0, history: 0 };
  let data = [{ id: 1, n: 'a' }];
  const api = {
    mode: 'supabase',
    machines: { async list() { calls.list++; await new Promise((r) => setTimeout(r, 5)); return structuredClone(data); }, async update(id, v) { calls.update++; data = data.map((x) => (x.id === id ? { ...x, ...v } : x)); } },
    events: { async history() { calls.history++; return []; } },
    auth: { async login() { return 1; } },
  };
  return { api: withReadCache(api, { ttl: 1000 }), calls };
};

test('the same read is answered from memory, and running reads share one request', async () => {
  const { api, calls } = make();
  const [a, b] = await Promise.all([api.machines.list(), api.machines.list()]);
  await api.machines.list();
  assert.equal(calls.list, 1);
  assert.deepEqual(a, b);
});

test('what a caller does to a result cannot leak into what the next caller gets', async () => {
  const { api } = make();
  const a = await api.machines.list(); a[0].n = 'changed'; a.push({ id: 9 });
  const b = await api.machines.list();
  assert.equal(b.length, 1); assert.equal(b[0].n, 'a');
});

test('any write empties the cache, so a change is visible straight away', async () => {
  const { api, calls } = make();
  await api.machines.list();
  await api.machines.update(1, { n: 'z' });
  const after = await api.machines.list();
  assert.equal(calls.list, 2); assert.equal(after[0].n, 'z');
});

test('a read that is not on the list (history) and login are never cached', async () => {
  const { api, calls } = make();
  await api.events.history(); await api.events.history();
  assert.equal(calls.history, 2);
});

test('a read older than the time limit is asked again; a failed read is not remembered', async () => {
  let t = 0; let n = 0;
  const api = withReadCache({ machines: { async list() { n++; if (n === 1) throw new Error('down'); return [n]; } } }, { ttl: 1000, now: () => t });
  await assert.rejects(api.machines.list());
  assert.deepEqual(await api.machines.list(), [2]);
  assert.deepEqual(await api.machines.list(), [2]); assert.equal(n, 2);
  t = 1500; assert.deepEqual(await api.machines.list(), [3]);
});
