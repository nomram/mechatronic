// Run: node --test modules/tests/call-link.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEAR_URL, callName, nearBase, startUrl, joinUrl, parseJoinInput } from '../call-link.js';

const TOKEN = 'a'.repeat(64);

test('callName: one clean line, at most 40 characters, with a fallback', () => {
  assert.equal(callName('  Anna \n Lind  '), 'Anna Lind');
  assert.equal(callName('A' + String.fromCodePoint(0x202e) + 'B' + String.fromCodePoint(0) + 'C'), 'ABC');
  assert.equal(callName('x'.repeat(80)).length, 40);
  assert.equal(callName(''), 'Mekaniker');
  assert.equal(callName('', ''), '');
});

test('nearBase accepts https (and localhost) only, without credentials, query or hash', () => {
  assert.equal(nearBase(NEAR_URL), 'https://nomsams.github.io/letsdo/');
  assert.equal(nearBase('https://example.org/app?x=1#y'), 'https://example.org/app/');
  assert.equal(nearBase('http://localhost:5173'), 'http://localhost:5173/');
  assert.equal(nearBase('http://example.org/'), null);
  assert.equal(nearBase('javascript:alert(1)'), null);
  assert.equal(nearBase('https://user:pw@example.org/'), null);
  assert.equal(nearBase('not a url'), null);
});

test('startUrl asks the call app to start, with a safe name', () => {
  assert.equal(startUrl(NEAR_URL, { mode: 'guided', name: 'Anna' }), 'https://nomsams.github.io/letsdo/#start=guided&role=guide&name=Anna');
  assert.equal(startUrl(NEAR_URL, { mode: 'voice', role: 'camera' }), 'https://nomsams.github.io/letsdo/#start=voice&role=camera');
  assert.match(startUrl(NEAR_URL, { mode: 'video', name: 'A&B=C' }), /name=A%26B%3DC$/);
  assert.throws(() => startUrl(NEAR_URL, { mode: 'hack' }));
  assert.throws(() => startUrl('http://evil.example/', { mode: 'video' }));
});

test('joinUrl needs a complete, well-formed invitation', () => {
  assert.equal(joinUrl(NEAR_URL, { peer: 'abc-1', token: TOKEN, name: 'Anna' }), `https://nomsams.github.io/letsdo/#call=abc-1&key=${TOKEN}&name=Anna`);
  assert.throws(() => joinUrl(NEAR_URL, { peer: 'bad peer', token: TOKEN }));
  assert.throws(() => joinUrl(NEAR_URL, { peer: 'abc', token: 'short' }));
});

test('parseJoinInput reads a code or an invitation link, and nothing else', () => {
  assert.deepEqual(parseJoinInput('482 913'), { kind: 'code', code: '482913' });
  assert.deepEqual(parseJoinInput(' 482-913 '), { kind: 'code', code: '482913' });
  assert.deepEqual(parseJoinInput(`https://nomsams.github.io/letsdo/#call=abc&key=${TOKEN}`), { kind: 'invite', peer: 'abc', token: TOKEN });
  assert.equal(parseJoinInput(`https://evil.example/letsdo/#call=abc&key=${TOKEN}`).kind, 'bad');
  assert.equal(parseJoinInput(`https://nomsams.github.io/other/#call=abc&key=${TOKEN}`).kind, 'bad');
  assert.equal(parseJoinInput('https://nomsams.github.io/letsdo/#call=abc&key=short').kind, 'bad');
  assert.equal(parseJoinInput('12345').kind, 'bad');
  assert.equal(parseJoinInput('').kind, 'bad');
});

import { helpUrl, nearMessage } from '../call-link.js';
test('helpUrl: a quiet waiting call that reports to the asking page only', () => {
  const u = helpUrl(NEAR_URL, { parent: 'https://nomram.github.io/mechatronic/#/q/abc', name: 'Kund' });
  const h = new URLSearchParams(u.split('#')[1]);
  assert.equal(h.get('start'), 'guided'); assert.equal(h.get('role'), 'camera'); assert.equal(h.get('embed'), 'wait');
  assert.equal(h.get('parent'), 'https://nomram.github.io');                       // origin only: no path, no token
  assert.throws(() => helpUrl('http://evil.example/', { parent: 'https://x.se' }));
  assert.throws(() => helpUrl(NEAR_URL, { parent: 'not a url' }));
});
test('nearMessage: only the known shapes from the call app', () => {
  assert.deepEqual(nearMessage({ source: 'near', type: 'code', code: '482913', expiresIn: 600 }), { type: 'code', code: '482913' });
  assert.deepEqual(nearMessage({ source: 'near', type: 'state', state: 'connected' }), { type: 'state', state: 'connected' });
  assert.deepEqual(nearMessage({ source: 'near', type: 'ready' }), { type: 'ready' });
  for (const bad of [null, 'x', {}, { source: 'other', type: 'ready' }, { source: 'near', type: 'code', code: '12345' }, { source: 'near', type: 'code', code: '<b>' }, { source: 'near', type: 'state', state: 'boom' }])
    assert.equal(nearMessage(bad), null);
});
