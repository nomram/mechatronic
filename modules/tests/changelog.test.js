import test from 'node:test';
import assert from 'node:assert/strict';
import { CHANGELOG, APP_VERSION, unseen } from '../changelog.js';

test('the changelog is the same for every role: no word about who gets what, administrator improvements are one general line', () => {
  assert.ok(CHANGELOG.length >= 1); assert.equal(APP_VERSION, CHANGELOG[0].id);
  const ids = CHANGELOG.map((e) => e.id); assert.equal(new Set(ids).size, ids.length); assert.deepEqual([...ids].sort().reverse(), ids, 'newest first');
  for (const e of CHANGELOG) {
    assert.match(e.id, /^\d{4}-\d{2}-\d{2}(-\d{1,2})?$/); assert.ok(e.title && e.items.length);
    for (const line of [e.title, ...e.items]) {
      assert.doesNotMatch(line, /mekaniker|kunder?\b|endast|bara administrat|bara för/i, line);
      if (/admin/i.test(line)) assert.equal(line, 'Förbättringar i administrationen.', 'administrator things are one general line');
    }
  }
});

test('who gets which notice', () => {
  const log = [{ id: '2026-03-01' }, { id: '2026-02-01' }, { id: '2026-01-01' }, { id: '2025-12-01' }];
  assert.deepEqual(unseen('2026-03-01', log), []);                                  // up to date
  assert.deepEqual(unseen('2026-02-01', log).map((e) => e.id), ['2026-03-01']);
  assert.deepEqual(unseen('2025-12-01', log, 2).map((e) => e.id), ['2026-03-01', '2026-02-01']);     // at most `max`
  assert.deepEqual(unseen('', log).map((e) => e.id), ['2026-03-01']);                // nothing known: only the newest
  assert.deepEqual(unseen('2024-01-01', log).map((e) => e.id), ['2026-03-01']);      // a version we do not know about
});

test('the notice is wired in: shown after login, reachable from the account menu, offline, and not on top of the guide', async () => {
  const fs = await import('node:fs');
  const main = fs.readFileSync(new URL('../../js/main.js', import.meta.url), 'utf8');
  assert.match(main, /maybeShowWhatsNew\(\{ tourDone: tourDone\(\) \}\)/); assert.match(main, /data-act="whatsnew"/); assert.match(main, /whatsnew: \(el, e, c\)/);
  const wn = fs.readFileSync(new URL('../../js/whats-new.js', import.meta.url), 'utf8');
  assert.match(wn, /if \(!tourDone\) \{ mark\(\); return; \}/);
});
