import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8');

test('fleet: real photos on the cards, equipment below the machines, equipment lists the machines it fits and books them with itself ticked', () => {
  const dash = read('js/pages/dashboard.js');
  assert.match(dash, /Tillbehör och utrustning/); assert.match(dash, /cardPhoto\(m\.model_code\)/);
  assert.ok(dash.indexOf('mach.map(card)') < dash.indexOf('gear.map(card)'));          // machines first, equipment under them
  const mach = read('js/pages/machine.js');
  assert.match(mach, /Passar bra med/); assert.match(mach, /withItems: \[m\.model_code\]/); assert.match(mach, /data-act="rentwith"/);
  const ev = read('js/pages/event-dialog.js');
  assert.match(ev, /withItems = \[\]/); assert.match(ev, /pick\.items\.add\(String\(c\)\.toUpperCase\(\)\)/);
  // every picture a card can show exists
  const util = read('js/util.js');
  for (const f of [...util.matchAll(/img\/models\/3d\/[\w-]+\.webp/g)].map((m) => m[0])) assert.ok(fs.existsSync(new URL('../../' + f, import.meta.url)), f);
});

test('the image viewer fits the picture to the stage with object-fit (a max-height of 100% in a grid let a tall picture grow past the screen)', () => {
  assert.match(read('css/app.css'), /\.imgv-stage > img \{[^}]*width: 100%; height: 100%;[^}]*object-fit: contain/);
});
