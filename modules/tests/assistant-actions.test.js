import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAction, extractActions, describeAction, MAX_ACTIONS, PAGES } from '../assistant-actions.js';

test('actions: only exactly the allowed actions with sane values are accepted', () => {
  assert.deepEqual(validateAction({ action: 'open_machine', number: ' ic325-1 ' }), { action: 'open_machine', number: 'IC325-1' });
  assert.equal(validateAction({ action: 'delete_machine', number: 'IC325-1' }), null);              // not in the list
  assert.equal(validateAction({ action: 'open_page', page: 'admin' }), null);                       // admin pages are never offered
  assert.equal(validateAction({ action: 'open_page', page: '__proto__' }), null);
  assert.equal(validateAction({ action: 'open_page', page: 'kalender' }).page, 'kalender');
  assert.equal(validateAction(null), null); assert.equal(validateAction([]), null); assert.equal(validateAction('x'), null);
});
test('actions: bookings need real, ordered, reasonably short date ranges', () => {
  const ok = validateAction({ action: 'book', number: 'IC325-1', kind: 'rental', from: '2026-12-20', to: '2026-12-22', title: 'Kund AB' });
  assert.deepEqual(ok, { action: 'book', number: 'IC325-1', kind: 'rental', from: '2026-12-20', to: '2026-12-22', title: 'Kund AB' });
  assert.equal(validateAction({ action: 'book', number: 'A', kind: 'rental', from: '2026-12-22', to: '2026-12-20' }), null);   // backwards
  assert.equal(validateAction({ action: 'book', number: 'A', kind: 'rental', from: '2026-02-30', to: '2026-03-01' }), null);   // no such day
  assert.equal(validateAction({ action: 'book', number: 'A', kind: 'sell', from: '2026-12-20', to: '2026-12-20' }), null);      // unknown kind
  assert.equal(validateAction({ action: 'book', number: 'A', kind: 'rental', from: '2026-01-01', to: '2030-01-01' }), null);   // years long
  assert.equal(validateAction({ action: 'book', number: 'A', kind: 'rental', from: '2026-12-20' }).to, '2026-12-20');           // one day
});
test('actions: text is cleaned and capped; empty required fields are refused', () => {
  const a = validateAction({ action: 'send_message', to: 'Anna', body: 'Hej\u202e\r\nBcc: x ' + 'y'.repeat(2000) });
  assert.ok(!/[\r\n\u202e]/.test(a.body)); assert.equal(a.body.length, 1000);
  assert.equal(validateAction({ action: 'send_message', to: '', body: 'x' }), null);
  assert.equal(validateAction({ action: 'set_location', number: 'IC325-1', place: '  ' }), null);
});
test('actions: part orders keep only valid lines', () => {
  const a = validateAction({ action: 'order_parts', number: 'IC325-1', items: [{ part: '714.850', qty: 2 }, { part: '', qty: 1 }, { part: 'X', qty: 0 }, { part: 'Y', qty: 1000 }, null] });
  assert.deepEqual(a.items, [{ part: '714.850', qty: 2 }]);
  assert.equal(validateAction({ action: 'order_parts', number: 'IC325-1', items: [] }), null);
  assert.equal(validateAction({ action: 'order_parts', number: 'IC325-1', items: 'x' }), null);
});
test('actions: lines in an answer are lifted out; bad ones, repeats and extras are dropped', () => {
  const reply = 'Jag bokar den åt dig.\n[[HANDLING {"action":"book","number":"IC325-1","kind":"reserved","from":"2026-12-20","to":"2026-12-21"}]]\n[[HANDLING {"action":"nuke"}]]\n[[HANDLING not json]]\n[[HANDLING {"action":"open_machine","number":"IC325-1"}]]\n[[HANDLING {"action":"open_machine","number":"IC325-1"}]]';
  const r = extractActions(reply);
  assert.equal(r.text, 'Jag bokar den åt dig.'); assert.deepEqual(r.actions.map((a) => a.action), ['book', 'open_machine']); assert.equal(r.dropped, 3);
  const many = extractActions(Array.from({ length: 12 }, (_, i) => `[[HANDLING {"action":"search_products","query":"q${i}"}]]`).join('\n'));
  assert.equal(many.actions.length, MAX_ACTIONS); assert.equal(many.dropped, 12 - MAX_ACTIONS);
  assert.deepEqual(extractActions('bara text'), { text: 'bara text', actions: [], dropped: 0 });
  assert.deepEqual(extractActions(null), { text: '', actions: [], dropped: 0 });
});
test('actions: every action has a card that says whether it changes anything', () => {
  for (const a of [{ action: 'open_machine', number: 'A' }, { action: 'open_page', page: 'katalog' }, { action: 'search_products', query: 'x' }, { action: 'call', number: 'A' }]) assert.equal(describeAction(a).writes, false);
  for (const a of [{ action: 'book', number: 'A', kind: 'rental', from: '2026-12-20', to: '2026-12-21', title: '' }, { action: 'set_location', number: 'A', place: 'Lund' }, { action: 'record_service', number: 'A', task: 't', note: '' },
    { action: 'send_message', to: 'Anna', body: 'x' }, { action: 'order_parts', number: 'A', items: [{ part: 'P', qty: 1 }], note: '' }, { action: 'start_inspection', number: 'A' }]) { const d = describeAction(a); assert.equal(d.writes, true); assert.ok(d.title && d.button); }
  assert.equal(describeAction({ action: 'book', number: 'A', kind: 'rental', from: '2026-12-20', to: '2026-12-22', title: 'K' }).lines[1], '20/12 - 22/12');
  assert.ok(Object.values(PAGES).every((h) => h.startsWith('#/') && !h.includes('admin')));
});

test('actionGate: only a real, active mechanic or admin may run an action (checked against a fresh profile)', async () => {
  const { actionGate, ADMIN_ONLY } = await import('../assistant-actions.js');
  const act = { action: 'book' };
  assert.equal(actionGate(act, { id: 'u1', role: 'mechanic', active: true }, 'u1'), '');
  assert.equal(actionGate(act, { id: 'u1', role: 'admin', active: true }, 'u1'), '');
  assert.match(actionGate(act, null, 'u1'), /inte inloggad/);
  assert.match(actionGate(act, { id: 'u1', role: 'pending', active: true }, 'u1'), /inte godkänt/);
  assert.match(actionGate(act, { id: 'u1', role: 'customer', active: true }, 'u1'), /inte godkänt/);
  assert.match(actionGate(act, { id: 'u1', role: 'mechanic', active: false }, 'u1'), /avstängt/);
  assert.match(actionGate(act, { id: 'u2', role: 'admin', active: true }, 'u1'), /ändrats/);       // someone else is signed in now
  ADMIN_ONLY.add('book');
  try { assert.match(actionGate(act, { id: 'u1', role: 'mechanic', active: true }, 'u1'), /administratör/); assert.equal(actionGate(act, { id: 'u1', role: 'admin', active: true }, 'u1'), ''); }
  finally { ADMIN_ONLY.delete('book'); }
});
