import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CARD_SIZES, SETTINGS } from '../looks-core.js';

const read = (f) => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
test('card size: normal cards are the default, with two compact sizes that both have their own style', () => {
  assert.deepEqual(CARD_SIZES.map((x) => x.key), ['stora', 'kompakt', 'mini']); assert.equal(SETTINGS.cards.dflt, 'stora');
  const css = read('css/app.css'); assert.match(css, /:root\[data-cards\] :is\(\.mk-text, \.mk-facts/); assert.match(css, /:root\[data-cards="mini"\] \.mk-holder/); assert.match(css, /:root\[data-list\] \.card-size \{ display: none/);
});
test('card size: the buttons have names, also where a choice under a card is only + or −', () => {
  const page = read('js/pages/dashboard.js'); assert.match(page, /data-act="cardsize"[^>]*aria-pressed=[^>]*aria-label=/);
  assert.match(read('js/card-view.js'), /title="\$\{title\}" aria-label="\$\{title\}"/);
});

test('a card can be chosen while another is still landing: every pile has its own swap, and a swap draws only its own pile', () => {
  const s = read('js/card-view.js'); const bring = s.slice(s.indexOf('async function bring('), s.indexOf('// ---- pointing'));
  assert.doesNotMatch(bring, /busy = true|[^e]draw\(\)/); assert.match(bring, /prev\.swapped/); assert.match(bring, /runs\.delete\(m\.id\)/);
  // what is seen is what is pressed: the unseen new card and tab take no presses, the old card's marks do until they are covered
  assert.match(bring, /real\.style\.opacity = 0; real\.style\.pointerEvents = 'none'/); assert.match(bring, /slot\.style\.opacity = 0; slot\.style\.pointerEvents = 'none'/);
  assert.match(bring, /slot\.style\.opacity = ''; slot\.style\.pointerEvents = ''/); assert.match(read('css/app.css'), /\.mk-flyer\.live \.mk-badge/);
});
