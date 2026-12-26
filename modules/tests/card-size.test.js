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
