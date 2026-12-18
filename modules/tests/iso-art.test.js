import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isoArt, shapeFor } from '../iso-art.js';

test('every model gets a picture: valid SVG, decorative, only numbers and fixed colours', () => {
  for (const [code, cat] of [['MRC30', 'maskin'], ['ST5OV', 'maskin'], ['ST5VC', 'utrustning'], ['IC325', 'maskin'], ['IC650712', 'maskin'], ['DPV-H', 'utrustning'], ['FM-H', 'utrustning'], ['XYZ', 'maskin'], ['', 'utrustning'], [null, undefined]]) {
    const s = isoArt(code, cat, 88);
    assert.match(s, /^<svg class="iso" xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[-\d. ]+" width="88" height="\d+" aria-hidden="true" focusable="false">/);
    assert.ok(s.endsWith('</svg>'));
    assert.doesNotMatch(s, /NaN|undefined|Infinity|<script|on\w+=/);
    assert.ok((s.match(/<polygon /g) || []).length >= 9, code);
  }
});

test('which picture belongs to which model', () => {
  assert.equal(shapeFor('MRC30'), 'rig'); assert.equal(shapeFor('ST5OV'), 'silo'); assert.equal(shapeFor('ST5VC'), 'cell');
  assert.equal(shapeFor('IC310'), 'pump'); assert.equal(shapeFor('FM-H'), 'meter'); assert.equal(shapeFor('DPV-H'), 'logger');
  assert.equal(shapeFor('NYTT', 'utrustning'), 'logger'); assert.equal(shapeFor('NYTT', 'maskin'), 'box');
});

test('the size is kept sensible', () => { assert.match(isoArt('MRC30', 'maskin', 5000), /width="160"/); assert.match(isoArt('MRC30', 'maskin', 1), /width="24"/); });

test('the equipment is listed apart, the cards carry the picture, a piece of equipment lists the machines it fits and starts a booking with itself ticked', () => {
  const dash = fs.readFileSync(new URL('../../js/pages/dashboard.js', import.meta.url), 'utf8');
  assert.match(dash, /Tillbehör och utrustning/); assert.match(dash, /isoArt\(m\.model_code, m\.model_category/);
  const mach = fs.readFileSync(new URL('../../js/pages/machine.js', import.meta.url), 'utf8');
  assert.match(mach, /Passar bra med/); assert.match(mach, /withItems: \[m\.model_code\]/); assert.match(mach, /data-act="rentwith"/);
  const ev = fs.readFileSync(new URL('../../js/pages/event-dialog.js', import.meta.url), 'utf8');
  assert.match(ev, /withItems = \[\]/); assert.match(ev, /pick\.items\.add\(String\(c\)\.toUpperCase\(\)\)/);
  const css = fs.readFileSync(new URL('../../css/app.css', import.meta.url), 'utf8');
  // the viewer's picture is fitted to the stage with object-fit (a max-height of 100% in a grid let a tall picture grow past the screen: "zooms in and dies")
  assert.match(css, /\.imgv-stage > img \{[^}]*width: 100%; height: 100%;[^}]*object-fit: contain/);
});
