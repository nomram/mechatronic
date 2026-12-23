import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, MASK, actionLabel, changesOf, objectName, nameMap, matches, rowText } from '../audit-view.js';

const id = '11111111-2222-3333-4444-555555555555', hostId = '99999999-2222-3333-4444-555555555555';
const names = nameMap({ machines: [{ id, number: 'DPV-H-1' }, { id: hostId, number: 'IC325-1' }], users: [{ id: 'u1', display_name: 'Ada' }] });
const row = { id: 7, ts: '2026-12-23T10:00:00Z', actor: 'u1', actor_email: 'a@x.se', action: 'update', entity: 'machines', entity_id: id,
  details: { changes: { host_id: { from: null, to: hostId }, updated_at: { from: 'x', to: 'y' } } } };

test('a change reads as who, what, which thing and from what to what', () => {
  assert.equal(actionLabel(row), 'Ändrade maskin');
  assert.equal(objectName(row, names), 'DPV-H-1');
  assert.deepEqual(changesOf(row, names).map((c) => [c.label, c.from, c.to]), [['Sitter på', '—', 'IC325-1']]);
});

test('secrets are masked wherever they sit, and the text of a row never holds them', () => {
  const bad = { new: { number: 'X-1', public_token: 'tok-123', nested: [{ api_key: 'k-456', password: 'p-789', p256dh: 'd-1', token_hash: 'h-2' }] } };
  assert.equal(redact(bad).new.public_token, MASK);
  const text = rowText({ ...row, action: 'insert', details: bad }, names);
  for (const s of ['tok-123', 'k-456', 'p-789', 'd-1', 'h-2']) assert.ok(!text.includes(s), s);
  const changed = changesOf({ ...row, details: { changes: { public_token: { from: 'old-secret', to: 'new-secret' } } } });
  assert.equal(changed[0].to, MASK);
  assert.ok(!JSON.stringify(changed).includes('secret'));
  assert.equal(redact({ key: 'contact_name', public: true }).key, 'contact_name');   // the name of a setting is not a secret
});

test('the filters: words from anywhere in the row, the person and the kind of event', () => {
  assert.ok(matches(row, { q: 'dpv ic325 ada' }, names));
  assert.ok(!matches(row, { q: 'ic999' }, names));
  assert.ok(matches(row, { who: 'a@x.se', what: 'Ändrade maskin' }, names));
  assert.ok(!matches(row, { who: 'b@x.se' }, names));
});
