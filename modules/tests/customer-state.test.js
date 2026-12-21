import test from 'node:test';
import assert from 'node:assert/strict';
import { addWorkingDays, customerState, customerPeriods, NEXT_STAGES, STAGES, PHONE_RE } from '../customer-state.js';

const D = (s) => new Date(s);
const iso = (d) => d.toISOString().slice(0, 10);

test('working days skip Saturday and Sunday', () => {
  assert.equal(iso(addWorkingDays(D('2026-12-17T10:00:00Z'), 3)), '2026-12-22');   // Thu + 3 = Tue
  assert.equal(iso(addWorkingDays(D('2026-12-18T10:00:00Z'), 1)), '2026-12-21');   // Fri + 1 = Mon
  assert.equal(iso(addWorkingDays(D('2026-12-18T10:00:00Z'), 0)), '2026-12-18');
});

const rental = (s, e, extra = {}) => ({ kind: 'rental', starts_at: s, ends_at: e, ...extra });

test('a machine is available, rented, kept for inspection, then available again', () => {
  const ev = [rental('2026-12-10T00:00:00Z', '2026-12-17T00:00:00Z')];
  assert.equal(customerState({ events: ev }, D('2026-12-12T00:00:00Z')).state, 'uthyrd');
  const after = customerState({ events: ev }, D('2026-12-18T09:00:00Z'));
  assert.deepEqual([after.state, after.why], ['reserverad', 'kontroll']);
  assert.equal(customerState({ events: ev }, D('2026-12-23T09:00:00Z')).state, 'ledig');     // 17 + 3 working days = 22, whole day counts
  assert.equal(customerState({ events: ev, bufferDays: 0 }, D('2026-12-18T09:00:00Z')).state, 'ledig');
  assert.equal(customerState({ events: ev, releasedAt: '2026-12-18T08:00:00Z' }, D('2026-12-18T09:00:00Z')).state, 'ledig');       // a mechanic said: inspected
  assert.equal(customerState({ events: ev, releasedAt: '2026-12-16T08:00:00Z' }, D('2026-12-18T09:00:00Z')).state, 'reserverad');    // released BEFORE the rental ended: no
});

test('an open-ended ("tillsvidare") rental has no end to show', () => {
  const s = customerState({ events: [rental('2026-12-01T00:00:00Z', '2029-02-08T00:00:00Z', { open_ended: true })] }, D('2026-12-12T00:00:00Z'));
  assert.deepEqual([s.state, s.open, s.until], ['uthyrd', true, null]);
});

test('reserved: booked, in transport, or on service - and never any names or notes', () => {
  const booked = customerState({ events: [{ kind: 'reserved', starts_at: '2026-12-10T00:00:00Z', ends_at: '2026-12-20T00:00:00Z', title: 'SECRET', note: 'SECRET' }] }, D('2026-12-12T00:00:00Z'));
  assert.deepEqual([booked.state, booked.why], ['reserverad', 'bokad']);
  assert.ok(!JSON.stringify(booked).includes('SECRET'));
  const transport = customerState({ requests: [{ status: 'skickad' }] }, D('2026-12-12T00:00:00Z'));
  assert.deepEqual([transport.state, transport.why], ['reserverad', 'transport']);
  const service = customerState({ events: [{ kind: 'service', starts_at: '2026-12-10T00:00:00Z', ends_at: '2026-12-20T00:00:00Z' }] }, D('2026-12-12T00:00:00Z'));
  assert.deepEqual([service.state, service.why], ['reserverad', 'service']);
});

test('the calendar shows the inspection days after a rental, not after a released one', () => {
  const m = { id: 'm1', number: 'IC325-1' };
  const ev = [rental('2026-12-10T00:00:00Z', '2026-12-17T00:00:00Z', { title: 'SECRET' })];
  const p = customerPeriods({ machine: m, events: ev, from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(p.map((x) => [x.kind, x.why]), [['uthyrd', 'hyrd'], ['reserverad', 'kontroll']]);
  assert.ok(!JSON.stringify(p).includes('SECRET'));
  assert.equal(customerPeriods({ machine: m, events: ev, from: '2026-12-01', to: '2026-12-31', releasedAt: '2026-12-18T00:00:00Z' }).length, 1);
});

test('the steps of a booking only move forward, and every step has a way on', () => {
  for (const s of STAGES.slice(0, -1)) assert.ok(NEXT_STAGES[s].length, s);
  assert.deepEqual(NEXT_STAGES.avslutad, []);
  assert.ok(!NEXT_STAGES.uthyrd.includes('avbruten'));
});

test('phone numbers: with or without country code, nothing odd', () => {
  for (const ok of ['+46 70 123 45 67', '070-123 45 67', '+4670123456']) assert.match(ok, PHONE_RE, ok);
  for (const bad of ['12ab', '123', 'abc', '+', '<script>']) assert.doesNotMatch(bad, PHONE_RE, bad);
});
