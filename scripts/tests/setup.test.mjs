// Run: node --test "scripts/tests/*.test.mjs"   - the setup helpers: nothing secret leaks, nothing typed is lost, failures are noticed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeSetupFiles, pagesAddress, projectRef, renderSecrets, FUNCTIONS } from '../setup-files.mjs';
import { checkSetup } from '../check-setup.mjs';
import { idleExpired, LIMIT_MS } from '../../js/idle-lock.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mp-setup-'));
const value = (env, name) => new RegExp(`^${name}=(.*)$`, 'm').exec(env)[1];

test('addresses come from the repository remote, and a project ref or URL is accepted', () => {
  assert.deepEqual(pagesAddress('https://github.com/Someone/shop.git\n'), { origin: 'https://someone.github.io', site: 'https://someone.github.io/shop' });
  assert.deepEqual(pagesAddress('git@github.com:someone/someone.github.io.git'), { origin: 'https://someone.github.io', site: 'https://someone.github.io' });
  assert.equal(pagesAddress('https://gitlab.com/a/b'), null);
  assert.equal(projectRef('https://abcdefghijklmnop.supabase.co/'), 'abcdefghijklmnop');
  assert.equal(projectRef('abcdefghijklmnop'), 'abcdefghijklmnop');
  assert.equal(projectRef('https://evil.example.com'), '');
});

test('running it again keeps what was typed and generated, and fills in the project later', () => {
  const out = tmp(); const remote = 'https://github.com/someone/shop';
  writeSetupFiles({ out, remote });
  const first = fs.readFileSync(path.join(out, 'secrets.env'), 'utf8');
  assert.match(value(first, 'FUNCTION_URL'), /YOUR-PROJECT-REF/);
  assert.equal(value(first, 'ALLOWED_ORIGINS'), 'https://someone.github.io');
  assert.ok(value(first, 'THROTTLE_SALT').length >= 40 && value(first, 'THROTTLE_SALT') !== value(first, 'CHALLENGE_SECRET'));
  const password = fs.readFileSync(path.join(out, 'mirror-password.txt'), 'utf8').trim();
  fs.writeFileSync(path.join(out, 'secrets.env'), first.replace('GMAIL_USER=', 'GMAIL_USER=sender@example.com') + 'MAIL_PROVIDER=gmail\n');

  writeSetupFiles({ out, remote, ref: 'abcdefghijklmnop' });
  const second = fs.readFileSync(path.join(out, 'secrets.env'), 'utf8');
  assert.equal(value(second, 'GMAIL_USER'), 'sender@example.com');
  assert.equal(value(second, 'MAIL_PROVIDER'), 'gmail');
  assert.equal(value(second, 'THROTTLE_SALT'), value(first, 'THROTTLE_SALT'));
  assert.equal(value(second, 'FUNCTION_URL'), 'https://abcdefghijklmnop.supabase.co/functions/v1/fleet-mail');
  assert.equal(fs.readFileSync(path.join(out, 'mirror-password.txt'), 'utf8').trim(), password);

  const role = fs.readFileSync(path.join(out, '4-backup-role.sql'), 'utf8');
  assert.ok(role.includes(`password '${password}'`) && !role.includes("password 'CHANGE-ME'"));
  const db = fs.readFileSync(path.join(out, '1-database.sql'), 'utf8');
  assert.ok(db.indexOf('create table') < db.indexOf('insert into public.machine_models'), 'schema first, then seed');
  assert.ok(!db.includes(password) && !second.includes(password), 'the backup password stays out of the other files');
});

test('no secret name starts with SUPABASE_ (the CLI refuses those)', () => {
  assert.ok(!/^SUPABASE_/m.test(renderSecrets('', {})));
});

// a stand-in for a Supabase project and the published site
function project({ signupOff = true, tableStatus = 401, missing = '', allow = 'https://someone.github.io', connected = true, seen = [] } = {}) {
  return async (url, init = {}) => {
    seen.push({ url, headers: init.headers || {} });
    const u = new URL(url);
    const res = (status, body, headers = {}) => new Response(body === null ? null : typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
    if (u.host === 'someone.github.io') return res(200, connected ? 'supabaseUrl: "https://abcdefghijklmnop.supabase.co"' : 'supabaseUrl: ""');
    if (u.pathname === '/rest/v1/rpc/public_machine') return res(200, null);
    if (u.pathname.startsWith('/rest/v1/')) return res(tableStatus, tableStatus === 200 ? [] : { code: '42501' });
    if (u.pathname === '/auth/v1/settings') return res(200, { disable_signup: signupOff });
    const fn = u.pathname.split('/').at(-1);
    if (fn === missing) return res(404, { message: 'not found' });
    if (init.method === 'OPTIONS') return res(204, null, { 'access-control-allow-origin': allow });
    return res(200, { country: 'SE', allowed: true });
  };
}
const args = { url: 'https://abcdefghijklmnop.supabase.co', key: 'sb_publishable_abcdefghij1234567890', site: 'https://someone.github.io/shop' };

test('a finished setup passes every check, and only the public key is ever sent, only to the project', async () => {
  const seen = [];
  const r = await checkSetup({ ...args, fetchImpl: project({ seen }) });
  assert.deepEqual(r.filter((x) => !x.ok), []);
  assert.equal(r.length, 7 + FUNCTIONS.length);
  for (const s of seen) if (!s.url.startsWith(args.url)) assert.equal(s.headers.apikey, undefined);
});

test('open tables, open sign-up, a missing function, a wrong origin and demo mode are all reported', async () => {
  const r = await checkSetup({ ...args, fetchImpl: project({ signupOff: false, tableStatus: 200, missing: 'assistant', allow: 'https://other.example', connected: false }) });
  const bad = r.filter((x) => !x.ok).map((x) => x.name).join(' | ');
  for (const part of ['machines table', 'Sign-up', 'assistant', 'login-gate', 'connected to this project']) assert.ok(bad.includes(part), part + ' not reported: ' + bad);
});

test('a secret key or a foreign address is refused before anything is sent', async () => {
  let sent = 0; const fetchImpl = async () => { sent++; return new Response('{}'); };
  await assert.rejects(checkSetup({ ...args, key: 'sb_secret_abcdefghij1234567890', fetchImpl }), /PUBLIC/);
  await assert.rejects(checkSetup({ ...args, url: 'https://evil.example.com', fetchImpl }), /supabase\.co/);
  assert.equal(sent, 0);
});

test('a login without "remember me" times out after one idle month, a remembered one never', () => {
  assert.equal(LIMIT_MS, 30 * 24 * 3600 * 1000);
  assert.equal(idleExpired('1000000', 1000000 + 11 * 60 * 1000), false);       // ten minutes no longer signs anyone out
  assert.equal(idleExpired(null, 1e12), false);
  assert.equal(idleExpired('1000000', 1000000 + LIMIT_MS - 1), false);
  assert.equal(idleExpired('1000000', 1000000 + LIMIT_MS), true);
});
