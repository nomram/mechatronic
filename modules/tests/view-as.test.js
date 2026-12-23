import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VIEWS, canPreview, validView, viewedUser, viewedApi } from '../view-as.js';

const admin = { id: 'a', email: 'a@x.se', display_name: 'Ada', role: 'admin', active: true };
const fake = () => ({
  mode: 'local',
  auth: { verify: async () => ({ id: 'a', role: 'admin', active: true }) },
  customer: { park: async () => ['park'], machine: async (n) => n, calendar: async () => [], request: async () => 'SENT', saveInfo: async () => 'SAVED' },
  assistant: { customerQuota: async () => ({ limit: 1 }), customerChat: async () => 'ASKED' },
});

test('only an active administrator can change the view: everyone else gets exactly what they had', () => {
  const api = fake();
  for (const user of [null, { ...admin, role: 'mechanic' }, { ...admin, role: 'user' }, { ...admin, role: 'pending' }, { ...admin, active: false }]) {
    assert.equal(canPreview(user), false);
    for (const as of Object.keys(VIEWS)) { assert.equal(viewedUser(user, as), user); assert.equal(viewedApi(api, user, as), api); }
  }
});

test('a view can only lower: there is none that gives admin, and unknown words do nothing', () => {
  assert.ok(Object.values(VIEWS).every((v) => v.role !== 'admin'));
  for (const as of ['admin', '', 'root', '__proto__', 'constructor', 'toString', undefined]) { assert.equal(validView(admin, as), ''); assert.equal(viewedUser(admin, as), admin); }
  assert.deepEqual([viewedUser(admin, 'mechanic').role, viewedUser(admin, 'user').role, viewedUser(admin, 'partner').partner], ['mechanic', 'user', true]);
  assert.equal(admin.role, 'admin');
});

test('the assistant is told the lowered role', async () => {
  assert.equal((await viewedApi(fake(), admin, 'mechanic').auth.verify()).role, 'mechanic');
});

test('looking as a customer shows the park and sends or saves nothing', async () => {
  const api = viewedApi(fake(), admin, 'partner');
  assert.equal(api.mode, 'local');
  assert.deepEqual(await api.customer.park(), ['park']);
  assert.deepEqual(await api.customer.myRequests(), []);
  assert.equal((await api.customer.info()).partner, true);
  for (const name of ['request', 'cancelRequest', 'watch', 'unwatch', 'saveInfo', 'deleteAccount', 'dismissNotice']) await assert.rejects(api.customer[name](), /förhandsvisning/);
  await assert.rejects(api.assistant.customerChat({}), /förhandsvisning/);
});

test('every customer call of the real backend has a stand-in (a new one must be added to the preview on purpose)', () => {
  const src = readFileSync(new URL('../../js/api/supabase.js', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf('customer: {'), src.indexOf('requests: {', src.indexOf('customer: {')));
  const real = [...block.matchAll(/^\s+async (\w+)\(/gm)].map((m) => m[1]).sort();
  assert.ok(real.length >= 12);
  assert.deepEqual(Object.keys(viewedApi(fake(), admin, 'user').customer).sort(), real);
});
