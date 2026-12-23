// Checks a finished setup from the outside, with only what any visitor has (the project address and the PUBLIC key):
//   npm run setup:check -- https://<ref>.supabase.co sb_publishable_...  [https://<user>.github.io/<repo>]
// The third value defaults to this repository's GitHub Pages address. It changes nothing, signs in as nobody and sends no mail.
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isPublicKey } from './build-site.mjs';
import { FUNCTIONS, pagesAddress } from './setup-files.mjs';
import { publicKeyHeaders } from '../modules/keys.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** returns [{ name, ok, hint }]; hint says what to do when not ok */
export async function checkSetup({ url, key, site, fetchImpl = fetch }) {
  const base = String(url || '').replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9-]{10,40}\.supabase\.co$/.test(base)) throw new Error('The project address must look like https://<ref>.supabase.co');
  if (!isPublicKey(key)) throw new Error('Give the PUBLIC key (sb_publishable_...). A secret or service_role key must never be used here.');
  const origin = new URL(site).origin;
  const results = [];
  const check = async (name, hint, test) => {
    let ok = false; let detail = '';
    try { const r = await test(); ok = r === true; if (!ok && typeof r === 'string') detail = r; } catch (e) { detail = e.name === 'TimeoutError' ? 'no answer' : 'could not connect'; }
    results.push({ name, ok, hint: ok ? '' : (detail ? `${hint} (${detail})` : hint) });
  };
  const call = (p, init = {}) => fetchImpl(base + p, { ...init, signal: AbortSignal.timeout(20000), headers: { ...publicKeyHeaders(key), ...(init.headers || {}) } });

  await check('Database is set up', 'Run private/setup/1-database.sql in the SQL Editor', async () => {
    // what a visitor's scanned label calls, with a label that does not exist: answers without telling anything
    const r = await call('/rest/v1/rpc/public_machine', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ p_token: '0'.repeat(24) }) });
    return r.ok || `HTTP ${r.status}`;
  });
  for (const table of ['machines', 'profiles', 'audit_log']) {
    await check(`A visitor cannot read the ${table} table`, 'STOP: run 3-check-database.sql and fix what it reports before adding real data', async () => {
      const r = await call(`/rest/v1/${table}?select=*&limit=1`);
      return r.status === 401 || r.status === 403 || `HTTP ${r.status}`;
    });
  }
  await check('Sign-up is switched off', 'Authentication > Sign In / Providers: turn off "Allow new users to sign up"', async () => {
    const r = await call('/auth/v1/settings');
    if (!r.ok) return `HTTP ${r.status}`;
    return (await r.json()).disable_signup === true;
  });
  for (const fn of FUNCTIONS) {
    await check(`Function ${fn} is deployed and accepts the app`, `Deploy it, and set the secrets (ALLOWED_ORIGINS=${origin})`, async () => {
      const r = await fetchImpl(`${base}/functions/v1/${fn}`, { method: 'OPTIONS', signal: AbortSignal.timeout(20000), headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } });
      if (r.status === 404) return 'not deployed';
      if (!r.ok) return `HTTP ${r.status}`;
      return r.headers.get('access-control-allow-origin') === origin || 'ALLOWED_ORIGINS does not include the app';
    });
  }
  await check('Login service answers and lets this country in', 'If "HTTP 401": switch off "Verify JWT" for the four functions. If the country is refused: Admin > Inställningar', async () => {
    const r = await call('/functions/v1/login-gate', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ action: 'check' }) });
    if (!r.ok) return `HTTP ${r.status}`;
    const j = await r.json();
    if (!j.country) return 'no country was reported: logins will be refused - tell the developer';
    return j.allowed === true || `country ${j.country} is not allowed`;
  });
  await check('Published app is connected to this project', 'Set the repository variables SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY, then run the "pages" workflow', async () => {
    const r = await fetchImpl(`${String(site).replace(/\/+$/, '')}/js/config.js`, { signal: AbortSignal.timeout(20000), cache: 'no-store' });
    if (!r.ok) return `HTTP ${r.status}`;
    return (await r.text()).includes(base) || 'still in demo mode';
  });
  return results;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [url = process.env.SUPABASE_URL, key = process.env.SUPABASE_PUBLISHABLE_KEY, given] = process.argv.slice(2);
  let site = given;
  if (!site) try { site = pagesAddress(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' }))?.site; } catch { /* ask below */ }
  if (!url || !key || !site) { console.error('Usage: npm run setup:check -- https://<ref>.supabase.co sb_publishable_... [site address]'); process.exit(2); }
  try {
    const results = await checkSetup({ url, key, site });
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FIX '} ${r.name}${r.ok ? '' : '\n       ' + r.hint}`);
    const bad = results.filter((r) => !r.ok).length;
    console.log(bad ? `\n${bad} thing(s) left.` : '\nAll good.');
    process.exitCode = bad ? 1 : 0;
  } catch (e) { console.error(e.message); process.exit(2); }
}
