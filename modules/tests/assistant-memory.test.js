import test from 'node:test';
import assert from 'node:assert/strict';
import { planConversation, digest, dayLabel, calendarHint, nowHint, followUpQuery, searchRequest, wantsActions, currentSessionStart, SESSION_GAP_MS } from '../assistant-memory.js';
import { validateAction, describeAction } from '../assistant-actions.js';

const H = 3600e3;
const u = (content, t) => ({ role: 'user', content, t });
const a = (content, t, extra = {}) => ({ role: 'assistant', content, t, text: true, ...extra });

test('a long pause starts a new session: only the latest session goes in whole, the earlier ones become the digest', () => {
  const day1 = Date.UTC(2026, 11, 15, 8); const day4 = Date.UTC(2026, 11, 18, 9);
  const hist = [u('Hur byter jag packning på IC325-1?', day1), a('Se [IC325 s.161]: lossa kolven…', day1 + 1000), u('Tack', day1 + 60000), a('Varsågod', day1 + 61000),
    u('Vilka maskiner är lediga?', day4), a('IC325-2 och IC650-1.', day4 + 1000), u('Och imorgon?', day4 + 5000)];
  const p = planConversation(hist, { now: day4 + 6000 });
  assert.deepEqual(p.messages.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.ok(p.messages[0].content.startsWith('Vilka maskiner'));
  assert.match(p.summary, /packning/);
  assert.match(p.summary, /IC325-1/);
  assert.ok(!/imorgon/i.test(p.summary), 'the current session is not in the digest');
  assert.equal(currentSessionStart(hist.filter((m) => m.role)), 4);
});

test('within one session a long chat is kept whole at the end and folded into the digest at the start', () => {
  const t0 = Date.UTC(2026, 11, 18, 8); const hist = [];
  for (let i = 0; i < 30; i++) { hist.push(u(`Fråga nummer ${i} om maskin IC325-${(i % 3) + 1} ` + 'x'.repeat(200), t0 + i * 60000)); hist.push(a(`Svar ${i} ` + 'y'.repeat(300), t0 + i * 60000 + 500)); }
  hist.push(u('Och den sista?', t0 + 40 * 60000));
  const p = planConversation(hist, { now: t0 + 41 * 60000 });
  assert.ok(p.messages.length >= 4 && p.messages.length < 40);
  assert.equal(p.messages[0].role, 'user'); assert.equal(p.messages[p.messages.length - 1].content, 'Och den sista?');
  assert.ok(p.messages.reduce((n, m) => n + m.content.length, 0) < 5200);
  assert.ok(p.summary.length > 0 && p.summary.length < 1400);
  assert.match(p.summary, /Fråga nummer 0|utelämnade/);
});

test('what the person confirmed or refused is part of the memory, so a booking is never proposed twice', () => {
  const t = Date.UTC(2026, 11, 18, 8);
  const act = { action: 'book', number: 'IC325-1', kind: 'rental', from: '2026-12-21', to: '2026-12-25', title: '' };
  const hist = [u('Boka IC325-1 nästa vecka', t), a('Jag föreslår uthyrning mån-fre.', t + 1, { acts: [{ a: act, state: 'done', msg: '' }] }), u('Tack, och service på IC650-1 fredag?', t + 9)];
  const p = planConversation(hist, { now: t + 10 });
  assert.match(p.messages[1].content, /\[Förslag - utfört: Boka IC325-1\]/);
  const old = digest([hist[0], hist[1]], { now: t });
  assert.match(old, /Utfört på användarens inrådan: Boka IC325-1/);
});

test('answers that were only search results or errors are not sent as if the assistant had said them', () => {
  const hist = [u('hej', 1), { role: 'assistant', content: 'Jag fick inget AI-svar just nu', passages: [] }, u('Hur mår du?', 2)];
  const p = planConversation(hist, { now: 3 });
  assert.deepEqual(p.messages.map((m) => m.content), ['hej', 'Hur mår du?']);
});

test('dates are worked out for the model: tomorrow, next Monday, next week', () => {
  const h = calendarHint('2026-12-18', '14:05');
  assert.match(h, /IDAG är fredag 2026-12-18 kl 14:05, vecka 51/);
  assert.match(h, /imorgon 2026-12-19/); assert.match(h, /Nästa vecka \(v\.52\): mån 2026-12-21/);
  assert.match(nowHint({ today: '2026-12-18', name: 'Anna', role: 'mechanic', machine: 'IC325-1' }), /Du pratar med Anna \(mekaniker\)[\s\S]*IC325-1/);
  assert.equal(dayLabel(Date.UTC(2026, 11, 18, 12), Date.UTC(2026, 11, 18, 18)), 'idag');
});

test('a short follow-up is searched together with the question before it', () => {
  const hist = [u('Hur byter man kolvtätningen på IC325?', 1), a('Se sidan 161.', 2)];
  assert.match(followUpQuery('och den andra?', hist), /kolvtätningen/);
  assert.equal(followUpQuery('hur ofta ska hydrauloljan bytas på pumpen', hist), 'hur ofta ska hydrauloljan bytas på pumpen');
});

test('[[SÖK ...]] is recognised only as a whole reply', () => {
  assert.equal(searchRequest('[[SÖK piston seal kolvtätning]]'), 'piston seal kolvtätning');
  assert.equal(searchRequest('Här är svaret [[SÖK x]]'), '');
});

test('the long list of actions is only sent for requests that look like actions', () => {
  assert.equal(wantsActions('Boka IC325-1 på måndag', []), true);
  assert.equal(wantsActions('Beställ två packningar', []), true);
  assert.equal(wantsActions('Hur byter man packning?', []), false);
  assert.equal(wantsActions('ja', [u('boka', 1), a('ok', 2, { acts: [{ a: { action: 'open_page', page: 'kalender' }, state: 'open' }] })]), true);
});

test('new actions: change and cancel a booking, send an order - validated, and described for the card', () => {
  const ch = validateAction({ action: 'change_booking', number: 'ic325-1', on: '2026-12-22', from: '2026-12-23', to: '2026-12-28', new_number: 'IC325-2' });
  assert.deepEqual(ch, { action: 'change_booking', number: 'IC325-1', on: '2026-12-22', from: '2026-12-23', to: '2026-12-28', new_number: 'IC325-2' });
  assert.equal(validateAction({ action: 'change_booking', number: 'IC325-1', on: '2026-12-22' }), null, 'nothing to change');
  assert.equal(validateAction({ action: 'change_booking', number: 'IC325-1', on: '2026-12-22', from: '2026-12-30', to: '2026-12-28' }), null, 'ends before it starts');
  assert.equal(validateAction({ action: 'change_booking', number: 'IC325-1', on: '2026-02-30', title: 'x' }), null, 'impossible date');
  assert.deepEqual(validateAction({ action: 'cancel_booking', number: 'IC325-1', on: '2026-12-22' }), { action: 'cancel_booking', number: 'IC325-1', on: '2026-12-22' });
  const so = validateAction({ action: 'send_order', items: [{ part: '714.842', qty: 2 }, { part: '', qty: 1 }, { part: 'x', qty: 0 }], note: 'brådskande' });
  assert.deepEqual(so, { action: 'send_order', items: [{ part: '714.842', qty: 2 }], note: 'brådskande' });
  assert.equal(validateAction({ action: 'send_order', items: [] }), null);
  for (const x of [ch, so]) { const d = describeAction(x); assert.equal(d.writes, true); assert.ok(d.title && d.button); }
  assert.match(describeAction(so).lines[0], /2 × 714\.842/);
});
