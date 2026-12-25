import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, formatNumber } from '../calc.js';
import { stepLabel, doCalc, partsText, freeMachines, freeText, matchOrders, ordersText, joinResults, splitNext, readInPicture, bookingLine } from '../assistant-tools.js';
import { buildEventRange, eventDays } from '../calendar-range.js';
import { validateAction, describeAction } from '../assistant-actions.js';
import { renderChat, buildContext } from '../assistant.js';
import { planConversation, wantsActions } from '../assistant-memory.js';
import { makePlan } from '../assistant-plan.js';

const text = (s) => calculate(s).text;
test('calculator: arithmetic, Swedish numbers, precedence and percent', () => {
  assert.equal(text('3 * 1 250,5'), '3 751,5'); assert.equal(text('2+3*4'), '14'); assert.equal(text('(2+3)*4'), '20'); assert.equal(text('2^3^2'), '512'); assert.equal(text('-2^2'), '-4');
  assert.equal(text('100*(1+25%)'), '125'); assert.equal(text('0,1+0,2'), '0,3'); assert.equal(text('max(1; 2,5; 2)'), '2,5'); assert.equal(text('avrunda(2,345; 2)'), '2,35'); assert.equal(formatNumber(1234567), '1 234 567');
});
test('calculator: units and dates', () => {
  assert.equal(text('35 bar -> psi'), '507,632 psi'); assert.equal(text('1,5 m³/h -> l/min'), '25 l/min'); assert.equal(text('20 °C -> F'), '68 °F'); assert.equal(text('1 tum -> mm'), '25,4 mm');
  assert.equal(text('2027-01-03 - 2026-12-25'), '9 dagar'); assert.equal(text('2026-12-25 + 14'), '2027-01-08'); assert.equal(text('dagar(2026-12-25; 2027-01-03)'), '9 dagar');
});
test('calculator: grout adds up - cement and water for a volume give that volume back', () => {
  const c = calculate('bruk_cement(500; 0,8)').value; const w = calculate('bruk_vatten(500; 0,8)').value;
  assert.ok(Math.abs(w / c - 0.8) < 1e-9); assert.ok(Math.abs(calculate(`bruk_liter(${c}; 0.8)`).value - 500) < 1e-6);
  assert.ok(Math.abs(calculate('hal_liter(76; 20)').value - 90.73) < 0.01); assert.equal(text('effekt_kw(100; 60)'), '10 kW');
});
test('calculator: what cannot be worked out says so, and nothing is run as code', () => {
  for (const s of ['', '1/0', '2+', 'alert(1)', 'constructor(1)', '__proto__', '5 kg -> bar', '9999^999', '2026-02-30 + 1', '1;2', '1'.repeat(300), 'bruk_cement(0; 1)', '[].x']) assert.throws(() => calculate(s), Error, s);
  assert.equal(doCalc('1/0').ok, false);
});

const ev = (machine_id, a, b, kind = 'rental') => ({ machine_id, machine_number: machine_id, kind, ...buildEventRange({ startDate: a, endDate: b, allDay: true }) });
test('a booking is told with the days people mean, not the UTC ones', () => {
  assert.deepEqual(eventDays(ev('a', '2026-12-28', '2026-12-30')), { from: '2026-12-28', to: '2026-12-30' }); assert.deepEqual(eventDays(ev('a', '2026-07-01', '2026-07-01')), { from: '2026-07-01', to: '2026-07-01' });
  assert.match(bookingLine(ev('a', '2026-12-28', '2026-12-30')), /2026-12-28 - 2026-12-30/);
  assert.match(buildContext({ today: '2026-12-25', machines: [], events: [ev('IC325-1', '2026-12-28', '2026-12-30')] }), /IC325-1 uthyrning 2026-12-28 - 2026-12-30/);
});
test('free machines: the whole period, by calendar day, and what is built on follows its machine', () => {
  const ms = [{ id: 'a', number: 'IC325-1', model_code: 'IC325' }, { id: 'b', number: 'IC325-2', model_code: 'IC325' }, { id: 'c', number: 'IC310-1', model_code: 'IC310' }, { id: 't', number: 'TE1000-1', model_code: 'TE1000', host_id: 'a', locked: true }, { id: 'x', number: 'IC325-9', model_code: 'IC325', archived_at: '2026-01-01' }];
  const evs = [ev('a', '2027-01-04', '2027-01-06')]; const free = (fran, till, modell) => freeMachines(ms, evs, { fran, till, modell }).free.map((x) => x.m.number);
  assert.deepEqual(free('2027-01-05', '2027-01-08', 'IC 325'), ['IC325-2']); assert.deepEqual(free('2027-01-01', '2027-01-03', 'IC325'), ['IC325-1', 'IC325-2']); assert.deepEqual(free('2027-01-07', '2027-01-08', 'IC325'), ['IC325-1', 'IC325-2']);
  assert.ok(!free('2027-01-06', '2027-01-06').includes('TE1000-1'));
  assert.equal(freeText(freeMachines(ms, evs, { fran: '2027-01-05', till: '2027-01-05', modell: 'ZZ' }), { modell: 'ZZ' }).ok, false);
});
test('parts: shelf and stock are told, an unknown stock is said to be unknown', () => {
  const r = partsText({ exact: [{ part_number: '714.842', name_sv: 'Kolvtätning', manufacturer: 'HÄNY', stock: 4, location: 'B12', btk: '77' }], similar: [] });
  assert.equal(r.text, '714.842 | Kolvtätning | HÄNY | saldo 4 | hylla B12 | BTK 77');
  assert.match(partsText({ exact: [{ part_number: 'x', name_en: 'Seal', stock: null }] }).text, /saldo okänt/); assert.match(partsText({ exact: [{ part_number: 'x', name_en: 'Seal', stock: 0 }] }).text, /saldo 0/); assert.equal(partsText({ exact: [], similar: [] }).ok, false);
});
test('orders: found by number however it is typed, by name and by machine', () => {
  const rows = [{ part_number: '714.842', name: 'Kolvtätning', qty: 2, status: 'ordered', machine_number: 'IC325-1', created_at: '2026-12-01T10:00:00Z' }, { part_number: '1', name: 'Filter', qty: 1, status: 'received', machine_number: 'IC310-1', created_at: '2026-12-01T10:00:00Z' }];
  assert.equal(matchOrders(rows, { fraga: '714 842' }).length, 1); assert.equal(matchOrders(rows, { fraga: 'filter', maskin: 'IC325-1' }).length, 0); assert.equal(ordersText(rows, {}).detail, '1 på väg, 1 avslutade');
});
test('results share the room and keep their order', () => {
  const steps = [{ verktyg: 'rakna', fraga: '1+1' }, { verktyg: 'manual', fraga: 'olja' }, { verktyg: 'delar', fraga: 'x' }];
  const out = joinResults(steps, [{ text: '1+1 = 2' }, { text: 'ord '.repeat(3000) }, null], 3000);
  assert.ok(out.length <= 3100); assert.ok(out.indexOf('[1]') < out.indexOf('[2]') && out.indexOf('[2]') < out.indexOf('[3]')); assert.match(out, /kortat/); assert.match(out, /Gick inte att slå upp/);
  assert.equal(stepLabel({ verktyg: 'lediga', fran: '2027-01-04', till: '2027-01-08', modell: 'IC325' }), 'Lediga 4/1-8/1: IC325');
});
test('suggested next questions are taken out of the answer', () => {
  assert.deepEqual(splitNext('Hylla B12.\n\n[[NÄSTA Lägg två i korgen | Var sitter den? | Var sitter den?]]'), { text: 'Hylla B12.', next: ['Lägg två i korgen', 'Var sitter den?'] });
  assert.deepEqual(splitNext('Klart [[NÄSTA avklippt'), { text: 'Klart', next: [] }); assert.deepEqual(splitNext('Bara svar'), { text: 'Bara svar', next: [] });
});
test('a picture: what was read on it picks the model, and is remembered in words', () => {
  const seen = 'VISAR: en märkskylt på en pump.\nTEXT: HÄNY IC 325, Nr 4711\nSKICK: rostig.';
  assert.equal(readInPicture(seen), 'HÄNY IC 325, Nr 4711'); assert.equal(readInPicture('**TEXT:** 714.842'), '714.842'); assert.equal(readInPicture('VISAR: en slang'), '');
  assert.deepEqual(makePlan('Vad är det här?', [{ code: 'IC325' }, { code: 'IC310' }], seen).models, ['IC325']); assert.deepEqual(makePlan('Passar den på IC310?', [{ code: 'IC325' }, { code: 'IC310' }], seen).models, ['IC310']);
  assert.match(planConversation([{ role: 'user', content: 'Vad är det?', see: seen, t: 1 }, { role: 'assistant', text: true, content: 'En skylt.', t: 2 }, { role: 'user', content: 'Och nu?', t: 3 }]).messages[0].content, /Skickade en bild: .*IC 325/);
});
test('new actions: the basket and the state of an ordered part', () => {
  assert.deepEqual(validateAction({ action: 'parts_status', part: '714.842', status: 'received', number: 'ic325-1' }), { action: 'parts_status', part: '714.842', status: 'received', number: 'IC325-1' });
  assert.equal(validateAction({ action: 'parts_status', part: '1', status: 'constructor' }), null); assert.equal(validateAction({ action: 'add_to_basket', items: [{ part: '', qty: 1 }] }), null);
  assert.equal(describeAction(validateAction({ action: 'add_to_basket', items: [{ part: '714.842', qty: 2 }] })).lines[0], '2 × 714.842'); assert.equal(describeAction({ action: 'parts_status', part: 'a', status: 'received' }).title, 'Ta emot del');
  for (const t of ['Tätningen har kommit', 'Lägg två i korgen', 'ta emot 714.842']) assert.equal(wantsActions(t), true, t);
});
test('a table in an answer becomes a table, and stays harmless', () => {
  const h = renderChat('Jämförelse:\n| Modell | Tryck |\n|---|---|\n| IC310 | **100 bar** |\n| <img src=x onerror=1> | 60 |\n\nKlart.', {});
  assert.match(h, /<th>Modell<\/th>/); assert.match(h, /<td><strong>100 bar<\/strong><\/td>/); assert.doesNotMatch(h, /<img/); assert.match(h, /<p>Klart\.<\/p>/); assert.doesNotMatch(renderChat('a | b', {}), /<table/);
});
