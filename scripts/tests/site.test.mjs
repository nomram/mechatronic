// Run: node --test "scripts/tests/*.test.mjs"   - the published site is complete, clean, and cannot leak a privileged key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSite, checkClosure, renderConfig, jwtRole } from '../build-site.mjs';

const jwt = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role, iss: 'supabase' })).toString('base64url')}.sig`;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mp-site-'));

test('the site contains what the browser needs and nothing else', () => {
  const out = tmp(); const r = buildSite({ out, env: {} });
  assert.ok(r.files.includes('index.html') && r.files.includes('js/main.js') && r.files.includes('sw.js') && r.files.includes('vendor/pdfjs/pdf.min.mjs'));
  assert.ok(r.files.includes('supabase/functions/_shared/lockout.js') && r.files.includes('supabase/functions/_shared/assistant-core.js'));
  for (const f of r.files) {
    assert.ok(!/\.test\.m?js$/.test(f) && !/(^|\/)tests\//.test(f), 'test file shipped: ' + f);
    assert.ok(!/^(private|scripts|node_modules|\.git|\.github|\.claude)\//.test(f), 'internal file shipped: ' + f);
    assert.ok(!/\.(sql|ts|key|env)$/.test(f), 'server-side file shipped: ' + f);
  }
  assert.ok(!r.files.some((f) => f.startsWith('supabase/functions/') && !f.startsWith('supabase/functions/_shared/')));
  assert.ok(r.files.some((f) => f.startsWith('manuals/DEMO/')));                      // demo mode keeps its sample manual
  assert.deepEqual(checkClosure(r.out, r.files), []);                                 // every import and every precached file is there
  assert.ok(fs.readFileSync(path.join(out, 'js/config.js'), 'utf8').includes("supabaseUrl: ''"));
});

test('with Supabase variables the config is injected and the demo manual is left out', () => {
  const out = tmp();
  const r = buildSite({ out, env: { SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co', SUPABASE_ANON_KEY: jwt('anon') } });
  const cfg = fs.readFileSync(path.join(out, 'js/config.js'), 'utf8');
  assert.match(cfg, /supabaseUrl: "https:\/\/abcdefghijklmnop\.supabase\.co"/);
  assert.ok(!r.files.some((f) => f.startsWith('manuals/DEMO/')));
  assert.deepEqual(checkClosure(r.out, r.files), []);
});

test('a service_role key or a malformed URL is refused, so it can never be published', () => {
  assert.equal(jwtRole(jwt('anon')), 'anon'); assert.equal(jwtRole(jwt('service_role')), 'service_role'); assert.equal(jwtRole('nonsense'), '');
  assert.throws(() => renderConfig('https://abcdefghijklmnop.supabase.co', jwt('service_role')), /refused/);
  assert.throws(() => renderConfig('https://abcdefghijklmnop.supabase.co', 'not-a-jwt'), /refused/);
  assert.throws(() => renderConfig('http://evil.example', jwt('anon')), /must look like/);
  assert.throws(() => renderConfig('https://abcdefghijklmnop.supabase.co.evil.com', jwt('anon')), /must look like/);
  assert.throws(() => buildSite({ out: tmp(), env: { SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co', SUPABASE_ANON_KEY: jwt('service_role') } }), /refused/);
});

test('closure check catches a missing file', () => {
  const out = tmp(); const r = buildSite({ out, env: {} });
  fs.appendFileSync(path.join(out, 'js/main.js'), "\nimport('./pages/does-not-exist.js');\n");
  assert.ok(checkClosure(r.out, r.files).some((p) => p.includes('does-not-exist')));
});
