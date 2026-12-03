// "Publicera till GitHub": commits the encrypted manual files to the repository through GitHub's Git Data API, from the admin's browser.
// The admin pastes a FINE-GRAINED personal access token (this repository only, "Contents: read and write", short expiry). The token lives only in
// memory for this one action: it is never stored, never logged, and never part of an error message.
//
// Safety rails:
//   * only files that look like an encrypted manual may be written: manuals/<MODEL>/{manifest.json | text.manifest.json | vol-NNN.bin | txt-NNN.bin}.
//     Anything else (a workflow, a script, index.html...) is refused before a single request is made - a bug or a hijacked page cannot
//     use this function to change code;
//   * the commit is authored as "<login> <id>+<login>@users.noreply.github.com", so a private email address is never written into history;
//   * stale volumes of the same manual (a new, shorter version) are removed in the same commit;
//   * a push race (someone else committed meanwhile) is retried on top of the new head.
const API = 'https://api.github.com';
const PATH_RE = /^manuals\/[A-Z0-9][A-Z0-9._-]{0,29}\/(manifest\.json|text\.manifest\.json|vol-\d{3}\.bin|txt-\d{3}\.bin)$/;
const NAME_RE = /^(?!\.+$)[A-Za-z0-9._-]{1,100}$/;                // not '.' or '..'

export class PublishError extends Error { constructor(code, message) { super(message); this.name = 'PublishError'; this.code = code; } }

export function toBase64(bytes) {
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}

/** @returns the first problem with the file list, or '' */
export function checkFiles(files) {
  if (!Array.isArray(files) || !files.length) return 'Inga filer att publicera.';
  const dirs = new Set();
  for (const f of files) {
    if (!f || !PATH_RE.test(f.path)) return `Otillåten sökväg: ${String(f && f.path).slice(0, 80)}`;
    if (!(f.data instanceof Uint8Array) || !f.data.length) return `Tom fil: ${f.path}`;
    if (f.data.length > 95 * 1048576) return `Filen är för stor för GitHub (över 95 MB): ${f.path}`;
    dirs.add(f.path.split('/')[1]);
  }
  if (dirs.size !== 1) return 'Alla filer måste tillhöra samma manual.';
  if (!files.some((f) => f.path.endsWith('/manifest.json'))) return 'manifest.json saknas.';
  return '';
}

/**
 * @param {{token:string, owner:string, repo:string, branch?:string, files:{path:string,data:Uint8Array}[], message?:string,
 *          fetchImpl?:Function, onProgress?:(p:{step:string, done:number, total:number})=>void}} o
 * @returns {Promise<{commit:string, url:string, login:string, removed:string[]}>}
 */
export async function publishFiles({ token, owner, repo, branch = 'main', files, message = 'Lägg till manual', fetchImpl = (...a) => globalThis.fetch(...a), onProgress = () => {} }) {
  if (!token || typeof token !== 'string' || token.length < 20 || /\s/.test(token)) throw new PublishError('token', 'Ange en giltig åtkomsttoken.');
  if (!NAME_RE.test(owner || '') || !NAME_RE.test(repo || '') || !/^[A-Za-z0-9._\/-]{1,100}$/.test(branch)) throw new PublishError('config', 'GitHub-repot är inte inställt (owner/repo).');
  const bad = checkFiles(files); if (bad) throw new PublishError('files', bad);
  const dir = files[0].path.split('/').slice(0, 2).join('/');

  async function gh(method, path, body) {
    let res;
    try { res = await fetchImpl(`${API}${path}`, { method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); }
    catch { throw new PublishError('network', 'Det går inte att nå GitHub just nu.'); }
    let data = null; try { data = await res.json(); } catch { /* no body */ }
    if (res.ok) return data;
    const code = res.status === 401 ? 'auth' : res.status === 403 ? 'forbidden' : res.status === 404 ? 'notfound' : res.status === 422 || res.status === 409 ? 'conflict' : 'github';
    const msg = { auth: 'GitHub godkände inte token (fel, utgången eller återkallad).', forbidden: 'Token saknar behörighet (kräver Contents: Read and write för det här repot) eller så är gränsen nådd.',
      notfound: 'Repot eller grenen hittades inte, eller så har token inte åtkomst till det.', conflict: 'Någon annan hann ändra grenen.', github: `GitHub svarade med ett fel (${res.status}).` }[code];
    const e = new PublishError(code, msg); e.status = res.status; e.detail = data && data.message; throw e;
  }
  const repoPath = `/repos/${owner}/${repo}`;

  // who is committing, and may they?
  const user = await gh('GET', '/user');
  const info = await gh('GET', repoPath);
  if (!info.permissions || !info.permissions.push) throw new PublishError('forbidden', 'Token har inte skrivrättighet till repot.');
  const email = `${user.id}+${user.login}@users.noreply.github.com`;

  const blobs = new Map();                                              // path -> sha (kept across retries)
  for (let attempt = 0; attempt < 3; attempt++) {
    onProgress({ step: 'Läser grenen', done: 0, total: files.length });
    const ref = await gh('GET', `${repoPath}/git/ref/heads/${branch}`);
    const head = ref.object.sha;
    const headCommit = await gh('GET', `${repoPath}/git/commits/${head}`);
    let n = 0;
    for (const f of files) {                                            // sequential: each blob is tens of MB; memory stays bounded
      if (!blobs.has(f.path)) { const b = await gh('POST', `${repoPath}/git/blobs`, { content: toBase64(f.data), encoding: 'base64' }); blobs.set(f.path, b.sha); }
      onProgress({ step: 'Laddar upp filer', done: ++n, total: files.length });
    }
    // files of this manual that are no longer part of it (an older, longer version) go in the same commit
    const existing = await gh('GET', `${repoPath}/git/trees/${headCommit.tree.sha}?recursive=1`);
    const keep = new Set(files.map((f) => f.path));
    const removed = (existing.tree || []).filter((t) => t.type === 'blob' && t.path.startsWith(dir + '/') && PATH_RE.test(t.path) && !keep.has(t.path)).map((t) => t.path);
    const tree = await gh('POST', `${repoPath}/git/trees`, { base_tree: headCommit.tree.sha, tree: [
      ...files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', sha: blobs.get(f.path) })),
      ...removed.map((p) => ({ path: p, mode: '100644', type: 'blob', sha: null })),
    ] });
    const when = new Date().toISOString(); const who = { name: user.login, email, date: when };
    const commit = await gh('POST', `${repoPath}/git/commits`, { message, tree: tree.sha, parents: [head], author: who, committer: who });
    onProgress({ step: 'Sparar', done: files.length, total: files.length });
    try {
      await gh('PATCH', `${repoPath}/git/refs/heads/${branch}`, { sha: commit.sha, force: false });
      return { commit: commit.sha, url: `https://github.com/${owner}/${repo}/commit/${commit.sha}`, login: user.login, removed };
    } catch (e) { if (!(e instanceof PublishError) || e.code !== 'conflict' || attempt === 2) throw e; /* the branch moved: build the commit again on the new head */ }
  }
  throw new PublishError('conflict', 'Grenen ändrades hela tiden. Försök igen.');
}

/** a quick check before the long upload: is the token valid and does it have write access? */
export async function checkToken({ token, owner, repo, fetchImpl = (...a) => globalThis.fetch(...a) }) {
  const res = await fetchImpl(`${API}/repos/${owner}/${repo}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } }).catch(() => null);
  if (!res) return { ok: false, why: 'Det går inte att nå GitHub just nu.' };
  if (res.status === 401) return { ok: false, why: 'Token godkänns inte.' };
  if (res.status === 404) return { ok: false, why: 'Repot hittades inte med den här token.' };
  if (!res.ok) return { ok: false, why: `GitHub svarade ${res.status}.` };
  const j = await res.json().catch(() => ({}));
  return j.permissions && j.permissions.push ? { ok: true, private: !!j.private } : { ok: false, why: 'Token har inte skrivrättighet (Contents: Read and write).' };
}
