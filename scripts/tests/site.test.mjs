// Run: node --test "scripts/tests/*.test.mjs"   - the published site is complete, clean, and cannot leak a privileged key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSite, checkClosure, renderConfig, jwtRole, parseLlmConfig, parseRepository, addConnectSources } from '../build-site.mjs';
import { publicKeyHeaders } from '../../modules/keys.js';

const jwt = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role, iss: 'supabase' })).toString('base64url')}.sig`;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mp-site-'));

test('the site contains what the browser needs and nothing else', () => {
  const out = tmp(); const r = buildSite({ stubBlobs: true, out, env: {} });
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
  const r = buildSite({ stubBlobs: true, out, env: { SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co', SUPABASE_ANON_KEY: jwt('anon') } });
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
  assert.throws(() => buildSite({ stubBlobs: true, out: tmp(), env: { SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co', SUPABASE_ANON_KEY: jwt('service_role') } }), /refused/);
});

test('closure check catches a missing file', () => {
  const out = tmp(); const r = buildSite({ stubBlobs: true, out, env: {} });
  fs.appendFileSync(path.join(out, 'js/main.js'), "\nimport('./pages/does-not-exist.js');\n");
  assert.ok(checkClosure(r.out, r.files).some((p) => p.includes('does-not-exist')));
});

const LLM = { modelId: 'Qwen2.5-3B-Instruct-q4f16_1-MLC', modelUrls: ['https://models.example.org/Qwen2.5-3B-Instruct-q4f16_1-MLC/resolve/main/', 'https://huggingface.co/someone/Qwen2.5-3B-Instruct-q4f16_1-MLC/resolve/main/'],
  modelLib: 'https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/web-llm-models/v0_2_87/base/x-webgpu.wasm', integrity: { config: 'sha256-' + 'A'.repeat(43) + '=' }, sizeGB: 1.9, contextWindow: 4096 };

test('LLM_CONFIG and the repository reach config.js, and the model hosts (only) are added to the CSP', () => {
  const out = tmp();
  const r = buildSite({ stubBlobs: true, out, env: { LLM_CONFIG: JSON.stringify(LLM), GITHUB_REPOSITORY: 'nomram/mechatronic' } });
  assert.ok(r.llm && r.github && !r.configured);
  const cfg = fs.readFileSync(path.join(out, 'js/config.js'), 'utf8');
  assert.match(cfg, /supabaseUrl: ""/); assert.match(cfg, /"modelId":"Qwen2.5-3B-Instruct-q4f16_1-MLC"/); assert.match(cfg, /"owner":"nomram"/);
  const idx = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.match(idx, /connect-src [^;"]*https:\/\/models\.example\.org/);
  assert.match(idx, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.ok(!/'unsafe-eval'/.test(idx), "plain 'unsafe-eval' must never be allowed");
  assert.deepEqual(checkClosure(r.out, r.files), []);
});

test('a bad LLM_CONFIG or repository name fails the build instead of being published', () => {
  for (const bad of ['nope', '[]', JSON.stringify({ ...LLM, modelUrls: ['http://insecure.example/x/'] }), JSON.stringify({ ...LLM, modelUrls: [] }), JSON.stringify({ ...LLM, modelId: '../x' }),
    JSON.stringify({ ...LLM, modelLib: 'javascript:alert(1)' }), JSON.stringify({ ...LLM, integrity: { config: 'md5-zzz' } }), JSON.stringify({ ...LLM, sizeGB: 900 }), JSON.stringify({ ...LLM, modelUrls: ['https://a.example/x/ y'] })]) {
    assert.throws(() => parseLlmConfig(bad), /LLM_CONFIG/, bad);
  }
  assert.throws(() => buildSite({ stubBlobs: true, out: tmp(), env: { LLM_CONFIG: 'nope' } }), /LLM_CONFIG/);
  assert.throws(() => parseRepository('a/b/c'), /GITHUB_REPOSITORY/); assert.throws(() => parseRepository('../x'), /GITHUB_REPOSITORY/);
  assert.deepEqual(parseRepository('nomram/mechatronic'), { owner: 'nomram', repo: 'mechatronic' });
  assert.equal(parseLlmConfig(JSON.stringify(LLM)).modelUrls[0], 'https://models.example.org/Qwen2.5-3B-Instruct-q4f16_1-MLC/resolve/main');
  const meta = `<meta content="connect-src 'self'; img-src">`;
  assert.equal(addConnectSources(meta, null), meta);
  assert.equal(addConnectSources(meta, parseLlmConfig(JSON.stringify(LLM))), `<meta content="connect-src 'self' https://models.example.org https://huggingface.co https://raw.githubusercontent.com; img-src">`);
});

test('the new publishable key is accepted, the new secret key is refused, and both variable names work', () => {
  const url = 'https://abcdefghijklmnop.supabase.co';
  for (const name of ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY']) {
    const out = tmp(); const r = buildSite({ stubBlobs: true, out, env: { SUPABASE_URL: url, [name]: 'sb_publishable_abcdefghij1234567890' } });
    assert.ok(r.configured);
    assert.ok(fs.readFileSync(path.join(out, 'js', 'config.js'), 'utf8').includes('sb_publishable_abcdefghij1234567890'));
  }
  for (const bad of ['sb_secret_abcdefghij1234567890', 'sb_publishable_', 'hello'])
    assert.throws(() => buildSite({ stubBlobs: true, out: tmp(), env: { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: bad } }), /refused/);
});

test('a publishable key is sent as apikey only; the old anon key also as a bearer token', () => {
  assert.deepEqual(publicKeyHeaders('sb_publishable_x'), { apikey: 'sb_publishable_x' });
  assert.deepEqual(publicKeyHeaders('eyJ.a.b'), { apikey: 'eyJ.a.b', Authorization: 'Bearer eyJ.a.b' });
});
