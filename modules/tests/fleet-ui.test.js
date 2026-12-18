import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8');

test('fleet: real photos on the cards, equipment below the machines, equipment lists the machines it fits and books them with itself ticked', () => {
  const dash = read('js/pages/dashboard.js');
  assert.match(dash, /Tillbehör och utrustning/); assert.match(dash, /modelPic\(m\.model_code/);
  assert.ok(dash.indexOf('mach.map(card)') < dash.indexOf('gear.map(card)'));          // machines first, equipment under them
  const mach = read('js/pages/machine.js');
  assert.match(mach, /Passar bra med/); assert.match(mach, /withItems: \[m\.model_code\]/); assert.match(mach, /data-act="rentwith"/);
  const ev = read('js/pages/event-dialog.js');
  assert.match(ev, /withItems = \[\]/); assert.match(ev, /pick\.items\.add\(String\(c\)\.toUpperCase\(\)\)/);
  // every picture a card can show exists
  const util = read('js/util.js');
  for (const v of [...util.matchAll(/'([A-Za-z0-9-]+)'?: '((?:FM-H|ST5OV-utan|ST5OV-vagcell))'/g)].map((m) => m[2])) for (const t of ['l', 'd']) assert.ok(fs.existsSync(new URL('../../img/models/3d/' + v + '-' + t + '.webp', import.meta.url)), v);
});

test('the image viewer fits the picture to the stage with object-fit (a max-height of 100% in a grid let a tall picture grow past the screen)', () => {
  assert.match(read('css/app.css'), /\.imgv-stage > img \{[^}]*width: 100%; height: 100%;[^}]*object-fit: contain/);
});

test('one helper draws the model picture everywhere (cards, machine page, public QR page, admin): photo, or the light/dark stills of the 3D model; names match like codes', async () => {
  globalThis.location = { origin: 'x', pathname: '/' };
  const { modelPic, modelPhoto, cardPhoto } = await import('../../js/util.js');
  assert.equal(modelPhoto('ST-5 OV'), 'img/models/ST5OV.webp'); assert.equal(modelPhoto('mr c 30'), 'img/models/MRC30.webp'); assert.equal(modelPhoto('nytt'), '');
  assert.deepEqual(cardPhoto('ST-5 OV'), { l: 'img/models/3d/ST5OV-utan-l.webp', d: 'img/models/3d/ST5OV-utan-d.webp' });
  assert.deepEqual(cardPhoto('FM-H'), { l: 'img/models/3d/FM-H-l.webp', d: 'img/models/3d/FM-H-d.webp' });
  const s = String(modelPic('ST5OV', { size: 72 }));
  assert.match(s, /still-l/); assert.match(s, /still-d/); assert.match(s, /width:72px/);
  assert.match(String(modelPic('IC325')), /model-thumb/); assert.equal(String(modelPic('nytt')), '');
  assert.match(String(modelPic('ST-5 OV', { wide: true })), /model-still wide/);
  for (const f of ['js/pages/machine.js', 'js/pages/public.js', 'js/pages/admin.js', 'js/pages/dashboard.js']) assert.match(read(f), /modelPic\(/, f);
});
