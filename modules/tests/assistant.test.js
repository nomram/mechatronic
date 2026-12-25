// Run: node --test "modules/tests/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, mentionedMachines, mentionedModels, citationsIn, renderChat, listItems, wantsMessage, wantsChecklist, QUICK_PROMPTS } from '../assistant.js';

test('the fleet snapshot is compact, labelled, and carries what the model needs', () => {
  const ctx = buildContext({
    today: '2026-12-03',
    machines: [
      { number: 'IC325-1', name: 'Pump A', model_code: 'IC325', availability: { state: 'uthyrd', until: '2026-12-10T12:00:00Z', days_remaining: 7 }, accessories: ['Datalogger DPV-H'], notes: 'Läcker lite' },
      { number: 'IC310-1', name: '', model_code: 'IC310', availability: { state: 'ledig', next_start: '2026-12-20T00:00:00Z' } },
    ],
    due: { 'IC325-1': { overdue: 2, soon: 1, tasks: ['Byt oljefilter'] } },
    events: [{ machine_number: 'IC325-1', kind: 'rental', starts_at: '2026-12-01T00:00:00Z', ends_at: '2026-12-10T00:00:00Z', title: 'Hyra' }],
    inspections: [{ machine_number: 'IC310-1', name: 'Inkommande besiktning', done: 2, total: 5 }],
  });
  assert.match(ctx, /^IDAG: 2026-12-03/);
  assert.match(ctx, /IC325-1 \| Pump A \| IC325 \| uthyrd till 2026-12-10 \(7 dagar kvar\) \| försenat 2, snart 1 \[Byt oljefilter\] \| Läcker lite \| tillbehör: Datalogger DPV-H/);
  assert.match(ctx, /IC310-1 \| - \| IC310 \| ledig, nästa bokning 2026-12-20 \| inget försenat/);
  assert.match(ctx, /IC310-1 Inkommande besiktning 2\/5 klara/);
  const many = buildContext({ today: 'x', machines: Array.from({ length: 300 }, (_, i) => ({ number: 'M-' + i, name: 'Maskin ' + i, model_code: 'M', availability: { state: 'ledig' } })) }, { maxChars: 2000 });
  assert.ok(many.length <= 2000 && many.endsWith('(utdraget kortat)'));
});

test('which machines and models a question is about', () => {
  const nums = ['IC325-1', 'IC325-10', 'IC310-1'];
  assert.deepEqual(mentionedMachines('hur mår ic325-1 och IC325-10?', nums).sort(), ['IC325-1', 'IC325-10']);
  assert.deepEqual(mentionedMachines('IC325-100 finns inte', nums), []);
  assert.deepEqual(mentionedModels('byt olja på en ic650-710 eller IC325', ['IC650-710', 'IC650', 'IC325', 'IC310']), ['IC650-710', 'IC325']);
  assert.deepEqual(mentionedModels('maskin IC325-1', ['IC325']), []);        // a machine number is not the bare model
});

test('citations are found once each, in order', () => {
  assert.deepEqual(citationsIn('Se [IC325 s.161] och [ic310 s.105]. Igen [IC325 s.161]. Nej [x s.]'), [{ model: 'IC325', page: 161 }, { model: 'IC310', page: 105 }]);
});

test('answers are rendered as escaped HTML with only safe links', () => {
  const html = renderChat('Hej **fet** <img src=x onerror=alert(1)>\n- punkt [IC325 s.161]\n- IC325-1 är uthyrd\n\n1. ett\n2. två\n### Rubrik\n<script>alert(1)</script> [NOPE s.1] [IC325 s.9999999]', { machines: ['IC325-1'], manuals: ['IC325'] });
  assert.ok(!/<script|<img|onerror=/.test(html.replace(/&lt;[^]*?&gt;/g, '')), html);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('<strong>fet</strong>'));
  assert.ok(html.includes('<a class="cite" href="#/manual/IC325?p=161">IC325 s.161</a>'));
  assert.ok(html.includes('<a href="#/m/IC325-1">IC325-1</a>'));
  assert.ok(html.includes('<ul><li>') && html.includes('<ol><li>') && html.includes('<p><strong>Rubrik</strong></p>'));
  assert.ok(html.includes('[NOPE s.1]') && !html.includes('manual/NOPE'));          // unknown manuals are not linked
  assert.equal((html.match(/href=/g) || []).length, 2);                            // only: the IC325 s.161 link and the machine link (a 7-digit page is not a citation)
});

test('a link attribute can never be broken out of', () => {
  const html = renderChat('[IC325 s.1] IC325-1"onmouseover="x', { machines: ['IC325-1'], manuals: ['IC325'] });
  assert.ok(!/ onmouseover=/.test(html.replace(/&quot;/g, '"').replace(/<a[^>]*>/g, '').replace(/"onmouseover="x/, '')), html);
  assert.ok(!html.includes('"onmouseover'));
});

test('an answer still draws when a manual code is missing from the list', () => {
  const html = renderChat('Se [IC325 s.3]', { manuals: [undefined, 'ic325'] });
  assert.ok(html.includes('href="#/manual/IC325?p=3"'), html);
});

test('checklist items and message drafts', () => {
  assert.deepEqual(listItems('Förslag:\n- Byt packningar [IC325 s.45]\n* Kontrollera **kulor**\n3. Provkör\nText'), ['Byt packningar', 'Kontrollera kulor', 'Provkör']);
  assert.equal(wantsMessage('Skriv ett SMS till kunden'), true); assert.equal(wantsMessage('vad kostar det'), false);
  assert.equal(wantsChecklist('Skapa en checklista'), true);
  assert.ok(QUICK_PROMPTS.length >= 5 && QUICK_PROMPTS.every((p) => p.label && p.text));
});
