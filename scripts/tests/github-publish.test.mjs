// Run: node --test "scripts/tests/*.test.mjs"  - the publisher against an in-memory fake of GitHub's Git Data API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publishFiles, checkFiles, checkToken, PublishError, toBase64 } from '../../js/github-publish.js';

const TOKEN = 'github_pat_' + 'A'.repeat(40);

function fakeGitHub({ push = true, tokenOk = true, raceOnce = false, existing = [] } = {}) {
  const st = { blobs: new Map(), trees: new Map(), commits: new Map(), refs: { main: 'c0' }, log: [], raced: false };
  st.trees.set('t0', new Map(existing.map((p) => [p, 'oldsha'])));
  st.commits.set('c0', { sha: 'c0', tree: { sha: 't0' } });
  let n = 0;
  const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url); const path = u.pathname; const m = init.method || 'GET';
    st.log.push(`${m} ${path}`);
    if ((init.headers.Authorization || '') !== `Bearer ${TOKEN}` || !tokenOk) return json(401, { message: 'Bad credentials' });
    const body = init.body ? JSON.parse(init.body) : null;
    if (path === '/user') return json(200, { login: 'nomram', id: 4242 });
    if (path === '/repos/nomram/mechatronic') return json(200, { permissions: { push }, private: false });
    if (path === '/repos/nomram/mechatronic/git/ref/heads/main') return json(200, { object: { sha: st.refs.main } });
    let mm;
    if ((mm = /\/git\/commits\/(\w+)$/.exec(path)) && m === 'GET') return json(200, st.commits.get(mm[1]));
    if (path.endsWith('/git/blobs')) { const sha = 'b' + ++n; st.blobs.set(sha, body); return json(201, { sha }); }
    if ((mm = /\/git\/trees\/(\w+)$/.exec(path)) && m === 'GET') return json(200, { tree: [...st.trees.get(mm[1]).keys()].map((p) => ({ path: p, type: 'blob' })) });
    if (path.endsWith('/git/trees')) {
      const base = new Map(st.trees.get(body.base_tree)); for (const t of body.tree) { if (t.sha === null) base.delete(t.path); else base.set(t.path, t.sha); }
      const sha = 't' + ++n; st.trees.set(sha, base); return json(201, { sha });
    }
    if (path.endsWith('/git/commits') && m === 'POST') { const sha = 'c' + ++n; st.commits.set(sha, { sha, tree: { sha: body.tree }, body }); return json(201, { sha }); }
    if (path.endsWith('/git/refs/heads/main') && m === 'PATCH') {
      if (raceOnce && !st.raced) { st.raced = true; st.refs.main = 'cX'; st.commits.set('cX', { sha: 'cX', tree: { sha: 't0' } }); return json(422, { message: 'Update is not a fast forward' }); }
      if (body.force !== false) return json(422, { message: 'force not allowed' });
      st.refs.main = body.sha; return json(200, {});
    }
    return json(404, { message: 'Not Found' });
  };
  return { fetchImpl, st };
}
const f = (p, n = 8) => ({ path: p, data: new Uint8Array(n).fill(7) });
const files = [f('manuals/IC325/manifest.json'), f('manuals/IC325/vol-001.bin', 100), f('manuals/IC325/vol-002.bin'), f('manuals/IC325/text.manifest.json'), f('manuals/IC325/txt-001.bin')];
const base = { token: TOKEN, owner: 'nomram', repo: 'mechatronic', files };

test('publishes the files in one commit authored with the noreply address', async () => {
  const gh = fakeGitHub(); const steps = [];
  const r = await publishFiles({ ...base, fetchImpl: gh.fetchImpl, onProgress: (p) => steps.push(p.step), message: 'Lägg till manual IC325' });
  assert.equal(r.login, 'nomram'); assert.match(r.url, /^https:\/\/github\.com\/nomram\/mechatronic\/commit\/c/);
  const c = [...gh.st.commits.values()].find((x) => x.body); assert.deepEqual(c.body.parents, ['c0']); assert.equal(c.body.message, 'Lägg till manual IC325');
  assert.equal(c.body.author.email, '4242+nomram@users.noreply.github.com'); assert.equal(c.body.committer.name, 'nomram');
  const tree = gh.st.trees.get(c.tree.sha); assert.equal(tree.size, 5); assert.ok(tree.has('manuals/IC325/vol-002.bin'));
  assert.equal(gh.st.refs.main, r.commit); assert.ok(steps.includes('Laddar upp filer') && steps.includes('Sparar'));
  assert.equal([...gh.st.blobs.values()][0].encoding, 'base64'); assert.equal([...gh.st.blobs.values()][1].content, toBase64(new Uint8Array(100).fill(7)));
});

test('stale volumes of the same manual are removed in the same commit; other manuals are untouched', async () => {
  const gh = fakeGitHub({ existing: ['manuals/IC325/vol-003.bin', 'manuals/IC325/vol-004.bin', 'manuals/IC310/vol-001.bin', 'README.md', '.github/workflows/pages.yml'] });
  const r = await publishFiles({ ...base, fetchImpl: gh.fetchImpl });
  assert.deepEqual(r.removed.sort(), ['manuals/IC325/vol-003.bin', 'manuals/IC325/vol-004.bin']);
  const tree = gh.st.trees.get([...gh.st.commits.values()].find((x) => x.body).tree.sha);
  assert.ok(!tree.has('manuals/IC325/vol-003.bin') && tree.has('manuals/IC310/vol-001.bin') && tree.has('README.md') && tree.has('.github/workflows/pages.yml'));
});

test('only encrypted-manual files can be written: nothing else is accepted, and nothing is sent', async () => {
  for (const evil of ['.github/workflows/pages.yml', 'index.html', 'js/config.js', 'manuals/IC325/../../js/main.js', 'manuals/IC325/evil.js', 'manuals/ic325/manifest.json', '/manuals/IC325/manifest.json', 'manuals/IC325/sub/vol-001.bin']) {
    const gh = fakeGitHub();
    await assert.rejects(() => publishFiles({ ...base, files: [...files, f(evil)], fetchImpl: gh.fetchImpl }), (e) => e instanceof PublishError && e.code === 'files', evil);
    assert.equal(gh.st.log.length, 0, 'a request was sent for ' + evil);
  }
  assert.match(checkFiles([f('manuals/A/manifest.json'), f('manuals/B/vol-001.bin')]), /samma manual/);
  assert.match(checkFiles([f('manuals/A/vol-001.bin')]), /manifest/); assert.match(checkFiles([]), /Inga filer/);
  assert.match(checkFiles([{ path: 'manuals/A/manifest.json', data: new Uint8Array(0) }]), /Tom fil/);
  assert.match(checkFiles([{ path: 'manuals/A/manifest.json', data: { length: 96 * 1048576 } }]), /Otillåten|Tom fil|för stor/);
});

test('a bad token, missing write access and a missing repo give clear errors that never contain the token', async () => {
  const cases = [[{ tokenOk: false }, 'auth'], [{ push: false }, 'forbidden']];
  for (const [opts, code] of cases) {
    const gh = fakeGitHub(opts);
    const e = await publishFiles({ ...base, fetchImpl: gh.fetchImpl }).catch((x) => x);
    assert.ok(e instanceof PublishError && e.code === code, code); assert.ok(!String(e.message).includes(TOKEN) && !JSON.stringify(e).includes(TOKEN));
  }
  await assert.rejects(() => publishFiles({ ...base, token: 'short' }), (e) => e.code === 'token');
  await assert.rejects(() => publishFiles({ ...base, owner: '../x' }), (e) => e.code === 'config');
  await assert.rejects(() => publishFiles({ ...base, repo: 'a b' }), (e) => e.code === 'config');
  const net = await publishFiles({ ...base, fetchImpl: async () => { throw new Error('offline'); } }).catch((x) => x); assert.equal(net.code, 'network');
});

test('a push race is retried on top of the new head', async () => {
  const gh = fakeGitHub({ raceOnce: true }); const r = await publishFiles({ ...base, fetchImpl: gh.fetchImpl });
  assert.equal(gh.st.refs.main, r.commit); const final = gh.st.commits.get(r.commit); assert.deepEqual(final.body.parents, ['cX']);
  assert.equal([...gh.st.blobs.keys()].length, 5);                                          // blobs were uploaded once, not once per attempt
});

test('the token check', async () => {
  assert.deepEqual(await checkToken({ token: TOKEN, owner: 'nomram', repo: 'mechatronic', fetchImpl: fakeGitHub().fetchImpl }), { ok: true, private: false });
  assert.equal((await checkToken({ token: TOKEN, owner: 'nomram', repo: 'mechatronic', fetchImpl: fakeGitHub({ push: false }).fetchImpl })).ok, false);
  assert.equal((await checkToken({ token: TOKEN, owner: 'nomram', repo: 'mechatronic', fetchImpl: fakeGitHub({ tokenOk: false }).fetchImpl })).ok, false);
  assert.equal((await checkToken({ token: TOKEN, owner: 'a', repo: 'b', fetchImpl: async () => { throw new Error('x'); } })).ok, false);
});
