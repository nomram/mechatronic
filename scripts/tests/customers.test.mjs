// The customer side of the demo backend: what a customer may see and do, the steps of a booking, notices, watching, deleting the account.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.sessionStorage = { ...globalThis.localStorage, getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = globalThis.window || globalThis;
const { createLocalApi } = await import('../../js/api/local.js');

const api = createLocalApi();
const as = async (email) => { await api.auth.logout(); return api.auth.login({ email, password: 'demo', remember: false }); };
const ymd = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const ask = (machine_id, o = {}) => api.customer.request({ machine_id, kind: 'book', rent_type: 'vecka', start_date: ymd(2), end_date: ymd(8), location: 'Malmö', details: 'x', name: 'Kalle', phone: '+46 70 123 45 67', email: 'kund@demo.local', preferred: 'email', consent: true, ...o });
let park; let ic; let req;

test('a customer is a user with no staff rights; the staff screens refuse them', async () => {
  const u = await as('kund@demo.local'); assert.equal(u.role, 'user');
  for (const f of [() => api.machines.list(), () => api.requests.list(), () => api.users.list(), () => api.settings.get(), () => api.audit.list()]) await assert.rejects(f, /behörighet|forbidden|admin/i);
  park = await api.customer.park(); ic = park.find((m) => m.number === 'IC310-1');
  assert.ok(park.length > 3 && ['ledig', 'uthyrd', 'reserverad'].includes(ic.state.state));
  assert.ok(!JSON.stringify(park).includes('demo.local'));          // nobody's name or address in the park
});

test('a request needs the consent box, a good phone number and dates', async () => {
  await assert.rejects(ask(ic.id, { consent: false }), /godkänna/);
  await assert.rejects(ask(ic.id, { phone: '12ab' }), /Mobilnumret/);
  await assert.rejects(ask(ic.id, { end_date: ymd(-1) }), /Slutdatumet/);
  await assert.rejects(ask(ic.id, { start_date: ymd(-5), end_date: ymd(1) }), /Startdatumet/);
  await assert.rejects(ask(ic.id, { preferred: 'phone', phone: '' }), /nummer/);
});

test('a request goes to the staff; the customer follows it; an admin approves; the customer is told and gets the manual', async () => {
  req = await ask(ic.id);
  assert.equal((await api.customer.myRequests())[0].status, 'ny');
  await as('admin@demo.local');
  const row = (await api.requests.list()).find((r) => r.id === req); assert.equal(row.contact_phone, '+46 70 123 45 67');
  await as('mekaniker@demo.local'); await assert.rejects(api.requests.setStage(req, 'godkand', ic.id), /administratör/);   // approving is the administrator's
  await as('admin@demo.local'); await api.requests.setStage(req, 'godkand', ic.id);
  await assert.rejects(api.requests.setStage(req, 'uthyrd', null), /går inte/);       // godkänd -> uthyrd is not a step
  await as('kund@demo.local');
  const m = await api.customer.machine('IC310-1');
  assert.deepEqual([m.mine, m.my_status, m.state.state], [true, 'godkand', 'ledig']);       // booked for a later day: free until then
  assert.ok(m.state.nextStart);
  assert.ok(m.contact);
  assert.ok((await api.customer.notices()).some((n) => /godkänt/.test(n.title)));
  await as('partner@demo.local');
  const other = await api.customer.machine('IC310-1'); assert.deepEqual([other.mine, other.contact, other.manual], [false, null, null]);
  assert.equal((await api.customer.myRequests()).length, 0);                           // another customer's request is not visible
});

test('after the rental the machine is kept for inspection, and the person watching hears when it is free', async () => {
  await as('partner@demo.local'); await api.customer.watch(ic.id, false);
  await as('admin@demo.local');
  for (const s of ['kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll']) await api.requests.setStage(req, s);
  await as('kund@demo.local');
  const during = await api.customer.machine('IC310-1'); assert.deepEqual([during.mine, during.state.state, during.state.why], [false, 'reserverad', 'kontroll']);      // access ended, neutral state
  await as('partner@demo.local'); assert.ok(!(await api.customer.notices()).some((n) => n.kind === 'available'));
  await as('admin@demo.local'); await api.requests.setStage(req, 'avslutad');
  await as('kund@demo.local'); assert.equal((await api.customer.machine('IC310-1')).state.state, 'ledig');
  assert.ok((await api.customer.notices()).some((n) => /tillbaka/.test(n.title)));
  await as('partner@demo.local');
  const n = await api.customer.notices(); assert.equal(n.filter((x) => x.kind === 'available').length, 1);
  assert.deepEqual((await api.customer.machine('IC310-1')).watching, { machine: false, model: false });          // the watch ends after one notice
  await api.customer.dismissNotice(n[0].id); assert.equal((await api.customer.notices()).length, 0);
});

test('the assistant for customers: 5 questions a day, partners 10', async () => {
  await as('kund@demo.local');
  for (let i = 0; i < 5; i++) await api.assistant.customerChat({ messages: [{ role: 'user', content: 'hej' }], passages: '' });
  await assert.rejects(api.assistant.customerChat({ messages: [{ role: 'user', content: 'hej' }], passages: '' }), /frågor för i dag/);
  assert.deepEqual(await api.assistant.customerQuota(), { limit: 5, used: 5 });
  await as('partner@demo.local'); assert.equal((await api.assistant.customerQuota()).limit, 10);
});

test('deleting the account removes the login and the personal details but keeps the booking for the books', async () => {
  await as('kund@demo.local');
  const id = await ask(ic.id, { start_date: ymd(20), end_date: ymd(25) });
  await api.customer.deleteAccount('demo');
  await assert.rejects(as('kund@demo.local'), /Fel e-post/);
  await as('admin@demo.local');
  const row = (await api.requests.list(true)).find((r) => r.id === id);
  assert.deepEqual([row.contact_name, row.contact_phone, row.contact_email, row.location, row.details, row.user_id], ['', '', '', '', '', null]);
  assert.ok(row.machine_number);
});

test('the pieces are wired: routes, nav, precache, handlers', () => {
  const main = read('js/main.js'); const sw = read('sw.js'); const cust = read('js/pages/customer.js');
  assert.match(main, /isCustomer\(\)/); assert.match(main, /CUSTOMER_NAV/);
  for (const f of ['js/pages/customer.js', 'js/pages/requests.js', 'js/api/local-customer.js', 'modules/customer-state.js']) assert.ok(sw.includes(`'${f}'`), f);
  // a customer may not reach a staff route
  assert.match(main, /isCustomer\(\) && first !== 'q' && first !== 'msg'[\s\S]{0,900}return go\('#\/'\)/);
  // every data-act in the customer page has a handler there
  const acts = new Set([...cust.matchAll(/data-act="([a-z]+)"/g)].map((m) => m[1]));
  for (const a of acts) if (a !== 'close') assert.match(cust, new RegExp(`\\b${a}\\s*[:(]`), a);
  // the terms the user asked for are on the account page
  assert.match(cust, /går inte att ångra/); assert.match(cust, /bokföringsskäl/);
});

test('the SQL: customers read no table, only functions; sign-up cannot make anyone a customer', () => {
  const sql = read('supabase/schema.sql');
  for (const t of ['booking_requests', 'customer_info', 'customer_notices', 'machine_watches', 'customer_outbox']) assert.match(sql, new RegExp(`revoke all on public\\.booking_requests[\\s\\S]*${t}`), t);
  assert.doesNotMatch(sql, /create policy [^;]*on public\.booking_requests/);
  assert.match(sql, /customer_may_open/);
  assert.match(read('supabase/functions/admin-users/index.ts'), /ROLES = \['pending', 'mechanic', 'admin', 'user'\]/);
});
