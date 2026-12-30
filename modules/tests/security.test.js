import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { html, raw, asHtml } from '../../js/util.js';
import { wipePrivateData } from '../../js/private-data.js';

const read = (p) => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8');

test('markup is only what raw() / html`` made: a server value that carries a "__raw" key is text, not HTML', () => {
  const fromServer = JSON.parse('{"__raw":"<img src=x onerror=alert(1)>"}');
  assert.equal(asHtml(html`<p>${fromServer}</p>`), '<p>[object Object]</p>');
  assert.equal(asHtml(html`<p>${'<b>x</b>'}</p>`), '<p>&lt;b&gt;x&lt;/b&gt;</p>');
  assert.equal(asHtml(html`<p>${raw('<b>ok</b>')}</p>`), '<p><b>ok</b></p>');
  assert.equal(asHtml(html`<ul>${[1, 2].map((n) => html`<li>${n}</li>`)}</ul>`), '<ul><li>1</li><li>2</li></ul>');
  assert.equal(asHtml(html`<a title="${'"><script>'}">`), '<a title="&quot;&gt;&lt;script&gt;">');
});

test('signing out removes what is private to the person (own key, conversation, drafts, basket) and keeps device settings', () => {
  const storage = { mp_groq_key: 'gsk_x', mp_chat_v2_u1: '[]', mp_drafts: '{}', mp_basket_u1: '[]', mp_ai_usage: '{}', mp_theme: 'dark', mp_size: 'large', mp_tour_v1: '1', other: '1' };
  Object.defineProperty(storage, 'removeItem', { value: (k) => { delete storage[k]; } });          // like localStorage: the keys are the enumerable properties
  assert.equal(wipePrivateData(storage), 5);
  assert.deepEqual(Object.keys(storage).sort(), ['mp_size', 'mp_theme', 'mp_tour_v1', 'other']);
});

test('the page may load scripts only from the exact libraries it uses, not from whole CDNs', () => {
  const csp = read('index.html').match(/Content-Security-Policy" content="([^"]+)"/)[1];
  const script = csp.match(/script-src ([^;]+)/)[1];
  assert.doesNotMatch(script, /cdnjs\.cloudflare\.com(?!\/ajax\/libs\/)/, 'cdnjs hosts hundreds of libraries, some of which run any markup as code');
  assert.doesNotMatch(script, /cdn\.jsdelivr\.net(?!\/npm\/)/, 'jsdelivr /gh/ serves anybody\'s repository');
  assert.match(csp, /object-src 'none'/); assert.match(csp, /base-uri 'self'/);
  assert.doesNotMatch(script, /'unsafe-inline'|'unsafe-eval'/);
  for (const tag of read('index.html').match(/<script [^>]*src="https:[^>]*>/g) || []) assert.match(tag, /integrity="sha384-/, tag);
});

test('the Edge Functions: outward mail and free-form SMS are administrator only, no published default secrets, mail headers cannot be injected', () => {
  const fm = read('supabase/functions/fleet-mail/index.ts');
  assert.match(fm, /if \(action === 'broadcast'\) \{\s*\n\s*if \(me\.role !== 'admin'\)/);
  assert.match(fm, /if \(action === 'sms'\) \{\s*\n\s*if \(me\.role !== 'admin'\)/);
  assert.match(fm, /takePlace\(service, okey, 12, within\(3600_000\)\)/);
  // a text to the number the person typed in: limited, and the order confirmation is given the catalogue's numbers, never free text
  const smsMe = fm.slice(fm.indexOf("if (action === 'sms_me')"), fm.indexOf("if (action === 'sms_staff')"));
  assert.ok(smsMe.indexOf('takePlace(service') > 0 && smsMe.indexOf('takePlace(service') < smsMe.indexOf('sendSms('), 'the limit comes before the send');
  assert.match(fm, /orderSms\(items, new Set\(Object\.keys\(stock\)\)\)/);
  const lg = read('supabase/functions/login-gate/index.ts');
  assert.doesNotMatch(lg, /\|\| 'change-me'/); assert.doesNotMatch(lg, /CHALLENGE_SECRET'\) \|\| salt/);
  // the password check must get past Supabase's captcha protection, and that secret key must not travel back to the browser
  assert.match(lg, /grant_type=password`, \{\s*\n\s*method: 'POST', headers: \{ apikey: keys\.secret, Authorization: `Bearer \$\{keys\.secret\}`/);
  assert.doesNotMatch(lg, /json\([^\n]*keys\.secret/);
  const mail = read('supabase/functions/_shared/mail.js');
  assert.match(mail, /const oneLine = /); assert.match(mail, /isPlainEmail\(to\)/);
  for (const f of ['admin-users', 'assistant', 'fleet-mail']) assert.match(read(`supabase/functions/${f}/index.ts`), /role !== 'admin'|\['mechanic', 'admin'\]\.includes\(me\.role\)/, f);
});

test('the database: anon can run nothing but the customer\'s own functions', () => {
  const s = read('supabase/schema.sql');
  assert.match(s, /revoke execute on function public\.search_products\(text, int\) from public, anon;/);
  assert.match(s, /grant execute on function public\.public_machine\(text\), public\.audit_head\(\),\s*\n\s*public\.keepalive_ping\(\), public\.get_manual_key\(text\) to anon, authenticated;/);
  assert.match(s, /revoke execute on function public\.public_contact\(\) from public, anon;/);      // the contact details need a scanned label
});

test('signing out starts the app afresh, so nothing held in the tab reaches the next person', () => {
  const main = read('js/main.js');
  assert.match(main, /function startOver\(\) \{[^}]*location\.reload\(\)/);
  assert.match(main, /api\.auth\.onChange\([\s\S]{0,300}?startOver\(\)/);
  assert.match(main, /mp:session-expired[^\n]*startOver\(\)/);
});

test('a screen that cannot hover still gets the choices under the cards', () => {
  assert.match(read('css/app.css'), /@media \(hover: none\), \(pointer: coarse\) \{ \.mk-menu \{ visibility: visible/);
});

test("a login that ran out leaves the notes for their owner, and clears them when someone else signs in", async () => {
  const { claimDevice } = await import('../../js/private-data.js');
  const store = { getItem(k) { return this[k] ?? null; }, setItem(k, v) { this[k] = String(v); }, removeItem(k) { delete this[k]; } };
  claimDevice('anna', store);
  store.mp_groq_key = 'gsk_x'; store.mp_drafts = '{}'; store.mp_theme = 'dark';
  assert.equal(claimDevice('anna', store), false); assert.equal(store.mp_drafts, '{}');
  claimDevice(null, store); assert.equal(store.mp_groq_key, 'gsk_x');
  assert.equal(claimDevice('bertil', store), true);
  assert.deepEqual([store.mp_groq_key, store.mp_drafts, store.mp_theme], [undefined, undefined, 'dark']);
});

test("the database's own Swedish reason reaches the screen", async () => {
  const { fromSupabase } = await import('../../js/api/errors.js');
  const busy = fromSupabase({ code: 'P0001', message: 'Maskinen är redan upptagen under den tiden.' });
  assert.deepEqual([busy.code, busy.message], ['invalid', 'Maskinen är redan upptagen under den tiden.']);
  assert.equal(fromSupabase({ code: '42501', message: 'Bara en administratör kan godkänna en bokning.' }).code, 'forbidden');
  assert.equal(fromSupabase({ code: '42501', message: 'inte behörig' }).message, 'Du har inte behörighet till det här.');
  assert.equal(fromSupabase({ code: 'P0001', message: 'unknown template' }).message, 'Något gick fel. Försök igen.');
});

test('no SQL file can put back the account deletion that trusts the age of the token', () => {
  for (const f of fs.readdirSync(new URL('../../supabase/', import.meta.url)).filter((n) => n.endsWith('.sql'))) {
    const fn = read('supabase/' + f).match(/create or replace function public\.delete_my_account\(\)[\s\S]*?\nend \$\$;/)?.[0];
    if (!fn) continue;
    assert.match(fn, /a ->> 'method' = 'password'/, f); assert.doesNotMatch(fn, />> 'iat'/, f);
  }
});

test('changing the password sends the current one to the server, so a stolen session is not enough', () => {
  assert.match(read('js/api/supabase.js'), /updateUser\(\{ password: pw, current_password: /);
  assert.match(read('js/main.js'), /setPassword\(a, form\.elements\.cur\.value\)/);
});
