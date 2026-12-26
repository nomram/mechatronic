import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LOOKS, DENSITIES, LISTS, SETTINGS, applyLooks, setChoice, resetLooks, activeChoice } from '../../modules/looks-core.js';

const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

function fakeDom() {
  const attrs = new Map(); const store = new Map();
  globalThis.document = { documentElement: { setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k), getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null) } };
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  return { attrs, store };
}

test('every look, density and list has a stylesheet block, and the words are plain Swedish a non-technical person understands', () => {
  const css = read('css/app.css');
  for (const s of Object.values(SETTINGS)) {
    assert.equal(new Set(s.items.map((x) => x.key)).size, s.items.length); assert.equal(s.items[0].key, s.dflt);
    for (const x of s.items.slice(1)) assert.ok(css.includes(`:root[${s.attr}="${x.key}"]`) || (x.key === 'kompakt' && css.includes(':root[data-cards] .mk-holder')), s.attr + ' ' + x.key);
    for (const x of s.items) {
      assert.ok(x.name.length >= 3 && x.name.length <= 16, x.name); assert.ok(x.text.length > 10 && x.text.length <= 95, x.text);
      assert.doesNotMatch(x.name + ' ' + x.text, /theme|dark|light|css|token|layout|grid|UI\b|preview|default|pixel/i, x.text + ' uses a technical word');
      if (s !== SETTINGS.cards) assert.ok(css.includes(`.look-sw.${s === SETTINGS.look ? 'look' : s === SETTINGS.density ? 'density' : 'list'}`), 'swatch css');
    }
  }
  assert.ok(LOOKS.length >= 8 && DENSITIES.length === 3 && LISTS.length >= 6);
});
test('the choices are applied, remembered, previewed from the address and put back with one call', () => {
  const { attrs, store } = fakeDom();
  assert.deepEqual(applyLooks(''), { look: 'a', density: 'normal', list: 'kort', cards: 'stora' }); assert.equal(attrs.size, 0, 'the standard choices put nothing on the page');
  setChoice('look', 'g'); setChoice('density', 'mini'); setChoice('list', 'tabell'); setChoice('cards', 'mini'); assert.equal(attrs.get('data-cards'), 'mini'); assert.equal(store.get('mp_cards'), 'mini');
  assert.equal(attrs.get('data-look'), 'g'); assert.equal(attrs.get('data-density'), 'mini'); assert.equal(attrs.get('data-list'), 'tabell'); assert.equal(store.get('mp_look'), 'g');
  assert.equal(activeChoice('density'), 'mini');
  setChoice('look', 'zzz'); setChoice('nonsense', 'a'); assert.equal(attrs.get('data-look'), 'g', 'an unknown choice is ignored');
  applyLooks('?look=e&tathet=tat'); assert.equal(attrs.get('data-look'), 'e'); assert.equal(attrs.get('data-density'), 'tat'); assert.equal(store.get('mp_look'), 'g', 'a preview is not saved');
  applyLooks('?look=nope&lista=nope'); assert.equal(attrs.get('data-look'), 'g'); assert.equal(attrs.get('data-list'), 'tabell');
  resetLooks(); assert.equal(attrs.size, 0); assert.equal(store.size, 0);
});
test('Utseende is in both menus, the picker is wired, and the scripts are cached for offline use', () => {
  const main = read('js/main.js');
  assert.equal(main.split('data-act="looks"').length - 1, 2, 'staff and customer menu'); assert.equal(main.split('looks: (el, e, c)').length - 1, 2);
  assert.match(main, /applyLooks\(\)/); assert.match(read('sw.js'), /'js\/looks\.js'/); assert.match(read('sw.js'), /'modules\/looks-core\.js'/);
  const src = read('js/looks.js'); for (const a of ['pick', 'reset', 'close']) assert.ok(src.includes(`data-act="${a}"`) && src.includes(a === 'close' ? 'data-act="close"' : `${a}:`), a);
  assert.match(src, /Tillbaka till hur det var/);
});
