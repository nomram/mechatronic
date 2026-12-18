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
