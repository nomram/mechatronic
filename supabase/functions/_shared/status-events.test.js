import test from 'node:test';
import assert from 'node:assert/strict';
import { flagsOf, diffFlags, wording, relevantFor, wantsEmail, compose, KINDS } from './status-events.js';

const NOW = new Date('2026-12-18T10:00:00Z');
const ev = (kind, s, e, extra = {}) => ({ kind, starts_at: s, ends_at: e, ...extra });

test('flags: a rental or service event covers now, a cancelled one never does, a future or past one does not', () => {
  assert.deepEqual(flagsOf({ events: [ev('rental', '2026-12-17T00:00:00Z', '2026-12-20T00:00:00Z')] }, NOW), { inspecting: false, rented: true, service: false });
  assert.deepEqual(flagsOf({ events: [ev('service', '2026-12-18T09:00:00Z', '2026-12-18T11:00:00Z')], inspecting: true }, NOW), { inspecting: true, rented: false, service: true });
  assert.equal(flagsOf({ events: [ev('rental', '2026-12-17T00:00:00Z', '2026-12-20T00:00:00Z', { cancelled_at: '2026-12-17T01:00:00Z' })] }, NOW).rented, false);
  assert.equal(flagsOf({ events: [ev('rental', '2026-12-19T00:00:00Z', '2026-12-20T00:00:00Z')] }, NOW).rented, false);
  assert.equal(flagsOf({ events: [ev('rental', '2026-12-10T00:00:00Z', '2026-12-18T10:00:00Z')] }, NOW).rented, false);      // ends exactly now: over
  assert.equal(flagsOf({ events: [ev('reserved', '2026-12-17T00:00:00Z', '2026-12-20T00:00:00Z')] }, NOW).rented, false);   // a reservation is not a rental
});

test('the four events the administrators asked for, and service', () => {
  const none = { inspecting: false, rented: false, service: false };
  assert.deepEqual(diffFlags(none, { ...none, inspecting: true }), ['incoming']);
  assert.deepEqual(diffFlags({ ...none, inspecting: true }, none), ['inspection_done']);
  assert.deepEqual(diffFlags(none, { ...none, rented: true }), ['rented_out']);
  assert.deepEqual(diffFlags({ ...none, rented: true }, none), ['rental_ended']);
  assert.deepEqual(diffFlags(none, { ...none, service: true }), ['service_started']);
  assert.deepEqual(diffFlags({ ...none, service: true }, none), ['service_ended']);
  assert.deepEqual(diffFlags(none, none), []);
  // inspection finished and rented out in the same round: both are told, in that order
  assert.deepEqual(diffFlags({ ...none, inspecting: true }, { ...none, rented: true }), ['inspection_done', 'rented_out']);
  for (const k of ['incoming', 'inspection_done', 'rented_out', 'rental_ended']) assert.ok(KINDS.includes(k));
});

test('wording: passed, with faults, cancelled', () => {
  assert.match(wording('inspection_done', { result: 'passed' }), /godkänd/);
  assert.match(wording('inspection_done', { result: 'faults', faults: 2 }), /klar med 2 fel/);
  assert.match(wording('inspection_done', { result: 'cancelled' }), /avbröts/);
  assert.match(wording('incoming'), /kommit in till mekaniker/);
  assert.match(wording('rented_out'), /uthyrning/);
  assert.match(wording('rental_ended'), /hyresperioden är slut/);
});

test('who hears about which machine', () => {
  const admin = { id: 'a', role: 'admin' }; const mech = { id: 'm', role: 'mechanic' };
  assert.equal(relevantFor(admin, { assigned_to: 'someone-else' }), true);
  assert.equal(relevantFor(mech, { assigned_to: null }), true);
  assert.equal(relevantFor(mech, { assigned_to: 'm' }), true);
  assert.equal(relevantFor(mech, { assigned_to: 'x' }), false);
});

test('mail: administrators by default, mechanics only when they chose it, a stored choice always wins', () => {
  assert.equal(wantsEmail({ role: 'admin' }, null), true);
  assert.equal(wantsEmail({ role: 'mechanic' }, null), false);
  assert.equal(wantsEmail({ role: 'admin' }, { email: false }), false);
  assert.equal(wantsEmail({ role: 'mechanic' }, { email: true }), true);
});

test('one message per person: subject, link, Stockholm time and a text message that fits 160 characters', () => {
  const one = compose([{ machine: { number: 'IC325-1', name: 'Demo-pump A' }, kind: 'inspection_done', outcome: { result: 'passed' } }], { siteUrl: 'https://x.example/app/', now: NOW });
  assert.equal(one.subject, 'IC325-1: besiktningen är godkänd - inga fel');
  assert.match(one.text, /https:\/\/x\.example\/app\/#\/m\/IC325-1/);
  assert.match(one.text, /11:00/);                                                    // 10:00 UTC is 11:00 in Stockholm in December
  const many = compose(Array.from({ length: 12 }, (_, i) => ({ machine: { number: `IC325-${i + 1}` }, kind: 'rented_out' })), { now: NOW });
  assert.equal(many.subject, 'Maskinpark: 12 statusändringar');
  assert.ok(many.sms.length <= 160 && many.sms.endsWith('…'));
  assert.ok(one.sms.length <= 160);
  assert.ok(!/\r|\n/.test(one.subject));
});
