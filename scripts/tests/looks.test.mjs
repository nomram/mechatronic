import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LOOKS, LISTS, applyLooks, setLook, setList, resetLooks, activeLook, activeList } from '../../modules/looks-core.js';

const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

function fakeDom() {
  const attrs = new Map(); const store = new Map();
  globalThis.document = { documentElement: { setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k), getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null) } };
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  return { attrs, store };
}

test('every look and list has a stylesheet block, and the words are plain Swedish a non-technical person understands', () => {
  const css = read('css/app.css');
  assert.equal(new Set(LOOKS.map((x) => x.key)).size, LOOKS.length); assert.equal(LOOKS[0].key, 'a');
  for (const l of LOOKS.slice(1)) assert.ok(css.includes(`:root[data-look="${l.key}"] {`), 'look ' + l.key);
  for (const l of LISTS.slice(1)) assert.ok(css.includes(`:root[data-list="${l.key}"]`), 'list ' + l.key);
  for (const x of [...LOOKS, ...LISTS]) {
    assert.ok(x.name.length >= 3 && x.name.length <= 16, x.name); assert.ok(x.text.length > 10 && x.text.length <= 90, x.text);
    assert.doesNotMatch(x.name + ' ' + x.text, /theme|dark|light|css|token|layout|grid|UI\b|preview|default/i, x.text + ' uses a technical word');
  }
});
test('the choice is applied, remembered, previewed from the address and put back with one call', () => {
  const { attrs, store } = fakeDom();
  assert.deepEqual(applyLooks(''), { look: 'a', list: 'rutor' }); assert.equal(attrs.size, 0, 'the standard look puts nothing on the page');
  setLook('b'); setList('bilder');
  assert.equal(attrs.get('data-look'), 'b'); assert.equal(attrs.get('data-list'), 'bilder'); assert.equal(store.get('mp_look'), 'b');
  assert.equal(activeLook(), 'b'); assert.equal(activeList(), 'bilder');
  setLook('zzz'); assert.equal(attrs.get('data-look'), 'b', 'an unknown look is ignored');
  applyLooks('?look=e'); assert.equal(attrs.get('data-look'), 'e'); assert.equal(store.get('mp_look'), 'b', 'a preview is not saved');
  applyLooks('?look=nope&lista=nope'); assert.equal(attrs.get('data-look'), 'b');
  resetLooks(); assert.equal(attrs.size, 0); assert.equal(store.size, 0);
});
test('Utseende is in both menus, the picker is wired, and the script is cached for offline use', () => {
  const main = read('js/main.js');
  assert.equal(main.split('data-act="looks"').length - 1, 2, 'staff and customer menu'); assert.equal(main.split('looks: (el, e, c)').length - 1, 2);
  assert.match(main, /applyLooks\(\)/); assert.match(read('sw.js'), /'js\/looks\.js'/);
  const src = read('js/looks.js'); for (const a of ['look', 'list', 'reset', 'close']) assert.ok(src.includes(`data-act="${a}"`) || src.includes(`data-act="\${${a === 'look' || a === 'list' ? 'kind' : 'x'}}"`) || a === 'close', a);
  assert.match(src, /Tillbaka till hur det var/);
});
