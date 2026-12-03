// Run: node --test "modules/tests/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapProductRows, detectColumns } from '../product-import.js';
import { dueTasks, sortDue } from '../service-due.js';

test('the stock app export maps onto the catalogue', () => {
  const rows = [
    { Manufacturer: 'HÄNY', BTKnumber: 'BTK000123', itemnumber: '714.842', 'itemname(english)': 'Piston seal', 'itemname(swedish)': 'Kolvtätning', itemnumber2: 'A-1', itemnumber3: 'B-2', Comments: 'ok', Link: 'example.com/x' },
    { Manufacturer: 'HÄNY', BTKnumber: 'BTK000124', itemnumber: '', 'itemname(swedish)': 'Utan artikelnummer' },
    { Manufacturer: '', BTKnumber: '', itemnumber: '', 'itemname(swedish)': 'Tom rad' },
  ];
  const r = mapProductRows(rows);
  assert.equal(r.usable, true);
  assert.equal(r.products.length, 2);
  assert.equal(r.skipped, 1);
  assert.equal(r.products[0].part_number, '714.842');
  assert.equal(r.products[0].name_sv, 'Kolvtätning');
  assert.equal(r.products[0].alt_numbers, 'A-1 B-2');
  assert.equal(r.products[0].link, 'https://example.com/x');
  assert.equal(r.products[1].part_number, 'BTK000124');        // BTK number stands in when there is no part number
});
test('headers are matched ignoring case and punctuation, other spellings work', () => {
  const c = detectColumns(['Artikelnummer', 'Benämning', 'TILLVERKARE', 'Kommentar']);
  assert.equal(c.part_number, 'Artikelnummer'); assert.equal(c.name_sv, 'Benämning'); assert.equal(c.manufacturer, 'TILLVERKARE'); assert.equal(c.comments, 'Kommentar');
  assert.equal(mapProductRows([{ foo: 'x' }]).usable, false);
});
test('hostile values are cleaned, links must be http(s), duplicates collapse', () => {
  const r = mapProductRows([
    { itemnumber: '1‮23', 'itemname(swedish)': 'Namn\u0000med​skräp', Link: 'javascript:alert(1)' },
    { itemnumber: '1‮23', 'itemname(swedish)': 'Senare rad vinner' },
  ]);
  assert.equal(r.products.length, 1); assert.equal(r.duplicates, 1);
  assert.equal(r.products[0].part_number, '123');
  assert.equal(r.products[0].name_sv, 'Senare rad vinner');
  assert.equal(mapProductRows([{ itemnumber: '9', Link: 'javascript:alert(1)' }]).products[0].link, '');
});

// ---------- service due ----------
const T = (o) => ({ id: o.id, task: o.task || o.id, kind: 'recurring', every_days: null, every_months: null, every_hours: null, archived_at: null, ...o });
const NOW = new Date('2026-12-03T10:00:00Z');
test('calendar-based tasks: never / ok / soon / overdue', () => {
  const tasks = [T({ id: 'a', every_months: 3 }), T({ id: 'b', every_months: 3 }), T({ id: 'c', every_months: 3 }), T({ id: 'd', every_months: 3 })];
  const recs = [{ task_id: 'a', done_at: '2026-11-20T08:00:00Z' }, { task_id: 'b', done_at: '2026-09-10T08:00:00Z' }, { task_id: 'c', done_at: '2026-06-01T08:00:00Z' }];
  const r = Object.fromEntries(dueTasks(tasks, recs, { now: NOW }).map((d) => [d.task.id, d]));
  assert.equal(r.a.status, 'ok'); assert.equal(r.a.nextDue, '2027-02-20');
  assert.equal(r.b.status, 'soon'); assert.equal(r.b.nextDue, '2026-12-10');
  assert.equal(r.c.status, 'overdue');
  assert.equal(r.d.status, 'never');
});
test('month arithmetic clamps to the end of a shorter month', () => {
  const r = dueTasks([T({ id: 'a', every_months: 1 })], [{ task_id: 'a', done_at: '2027-01-31T08:00:00Z' }], { now: new Date('2027-01-31T09:00:00Z') });
  assert.equal(r[0].nextDue, '2027-02-28');
});
test('hour-based, first-hours and as-needed tasks', () => {
  const tasks = [T({ id: 'h', every_hours: 1000 }), T({ id: 'f', kind: 'first', every_hours: 100 }), T({ id: 'n', kind: 'asneeded' }), T({ id: 'old', every_days: 7, archived_at: '2026-01-01' })];
  const recs = [{ task_id: 'h', done_at: '2026-10-01T08:00:00Z', operating_hours: 500 }];
  const r = Object.fromEntries(dueTasks(tasks, recs, { now: NOW, hoursNow: 1480 }).map((d) => [d.task.id, d]));
  assert.equal(r.h.hoursLeft, 20); assert.equal(r.h.status, 'soon');
  assert.equal(r.f.status, 'first'); assert.equal(r.f.hoursLeft, 0);
  assert.equal(r.n.status, 'asneeded');
  assert.equal(r.old, undefined);                                     // archived tasks are not listed
});
test('a hand-typed record matches a task by identical text; list sorts overdue first', () => {
  const tasks = [T({ id: 'a', task: 'Byt filter', every_days: 7 }), T({ id: 'b', task: 'Smörj', every_days: 30 })];
  const recs = [{ task_id: null, task: 'Byt filter', done_at: '2026-11-01T08:00:00Z' }, { task_id: 'b', done_at: '2026-12-01T08:00:00Z' }];
  const list = sortDue(dueTasks(tasks, recs, { now: NOW }));
  assert.equal(list[0].task.id, 'a'); assert.equal(list[0].status, 'overdue');
  assert.equal(list[1].status, 'ok');
});

// ---------- csv export ----------
import { csvCell, toCsv, safeFileName } from '../csv.js';
test('csv: quoting, semicolons, newlines, booleans and numbers', () => {
  assert.equal(csvCell('a;b'), '"a;b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('rad1\nrad2'), '"rad1\nrad2"');
  assert.equal(csvCell(null), ''); assert.equal(csvCell(undefined), '');
  assert.equal(csvCell(true), 'ja'); assert.equal(csvCell(false), 'nej');
  assert.equal(csvCell(42), '42'); assert.equal(csvCell(-5), '-5'); assert.equal(csvCell(NaN), '');
});
test('csv: formula injection is neutralised in text cells', () => {
  for (const evil of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\t=1', '=HYPERLINK("http://x","y")']) {
    assert.ok(csvCell(evil).replace(/^"/, '').startsWith("'"), evil);
  }
  assert.equal(csvCell('normal text'), 'normal text');
  assert.equal(csvCell('IC325-1'), 'IC325-1');                 // a hyphen inside is fine
});
test('csv: header, BOM, CRLF and column getters', () => {
  const out = toCsv([{ a: 'x', n: 1 }, { a: '=evil', n: 2 }], [{ key: 'a', label: 'Namn' }, { key: 'n', label: 'Tal' }, { label: 'Dubbel', get: (r) => r.n * 2 }]);
  assert.ok(out.startsWith('﻿Namn;Tal;Dubbel\r\n'));
  assert.ok(out.includes("x;1;2\r\n")); assert.ok(out.includes("'=evil;2;4\r\n"));
  assert.equal(toCsv([], [{ key: 'a', label: 'A' }], { bom: false }), 'A\r\n');
  const f = safeFileName('../../etc/pass wd?.csv'); assert.ok(!f.includes('/') && !f.includes('..') && !f.startsWith('.') && f.endsWith('.csv'), f); assert.equal(safeFileName(''), 'export'); assert.equal(safeFileName('flotta-2026-12-03.csv'), 'flotta-2026-12-03.csv');
});
