// Builds the folder that GitHub Pages publishes (_site/): ONLY the files the browser needs - never tests, scripts, SQL, secrets or
// the git-ignored private/ folder. Run by .github/workflows/pages.yml:   node scripts/build-site.mjs [outDir]
//
//   LLM_CONFIG (JSON, repository VARIABLE, printed by ml/upload.py) names the offline assistant model; GITHUB_REPOSITORY (set by Actions) tells
//   the admin upload where to publish manuals. The origins in LLM_CONFIG are added to the page's connect-src (and nothing else is).
//   SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY   (public values, repository VARIABLES) are written into the published js/config.js, so the keys
//   never need to be committed. Without them the committed config (demo mode) is published. The older name SUPABASE_ANON_KEY works too.
//   A secret or service_role key is REFUSED, so pasting the wrong key into the variable fails the build instead of leaking it.
//
// The build also proves the site is complete: every import in the shipped JS must resolve to a shipped file, and every file the
// service worker precaches must exist.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const INCLUDE = ['index.html', 'reset.html', 'robots.txt', 'manifest.webmanifest', 'sw.js', '.nojekyll', 'css', 'js', 'modules', 'icons', 'vendor', 'manuals', 'img', 'models'];
// shared logic the browser imports from the Edge Functions' folder (pure files only - never an index.ts)
export const EXTRA = ['supabase/functions/_shared/lockout.js', 'supabase/functions/_shared/drag-verify.js', 'supabase/functions/_shared/assistant-core.js', 'supabase/functions/_shared/assistant-agent.js'];
const SKIP = [/(^|\/)tests?\//, /\.test\.m?js$/, /\.map$/, /(^|\/)\.DS_Store$/, /(^|\/)node_modules\//, /(^|\/)private\//];

function walk(dir, base, out) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (SKIP.some((re) => re.test(rel))) continue;
    if (e.isDirectory()) walk(rel, base, out); else out.push(rel);
  }
}

/** the JWT's role claim ('anon' | 'service_role' | ...), or '' when it is not a JWT */
export function jwtRole(token) {
  try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8')).role || ''; } catch { return ''; }
}

/** true only for a key that may be published: a new "publishable" key, or the older anon token */
export function isPublicKey(key) {
  return /^sb_publishable_[A-Za-z0-9_-]{10,200}$/.test(String(key)) || jwtRole(key) === 'anon';
}

const HTTPS_URL = /^https:\/\/[a-z0-9.-]+(:\d+)?\/[\x21-\x7e]*$/i;
const SRI = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/;

/** validates the LLM_CONFIG variable (JSON) and returns the object that goes into config.js; throws a clear error otherwise */
export function parseLlmConfig(text) {
  let j; try { j = JSON.parse(text); } catch { throw new Error('LLM_CONFIG is not valid JSON'); }
  if (!j || typeof j !== 'object') throw new Error('LLM_CONFIG must be a JSON object');
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(j.modelId || '')) throw new Error('LLM_CONFIG.modelId is missing or has odd characters');
  const urls = Array.isArray(j.modelUrls) ? j.modelUrls : [];
  if (!urls.length || urls.length > 4 || !urls.every((u) => typeof u === 'string' && HTTPS_URL.test(u))) throw new Error('LLM_CONFIG.modelUrls must be 1-4 https URLs');
  if (typeof j.modelLib !== 'string' || !HTTPS_URL.test(j.modelLib)) throw new Error('LLM_CONFIG.modelLib must be an https URL');
  const integrity = {};
  for (const [k, v] of Object.entries(j.integrity || {})) { if (!['config', 'model_lib', 'tokenizer'].includes(k) || !SRI.test(v)) throw new Error('LLM_CONFIG.integrity has a bad entry: ' + k); integrity[k] = v; }
  const sizeGB = Number(j.sizeGB); const contextWindow = Number(j.contextWindow || 4096);
  if (!(sizeGB >= 0 && sizeGB < 20) || !(contextWindow >= 512 && contextWindow <= 32768)) throw new Error('LLM_CONFIG.sizeGB / contextWindow are out of range');
  return { modelId: j.modelId, modelUrls: urls.map((u) => u.replace(/\/+$/, '')), modelLib: j.modelLib, integrity, sizeGB, contextWindow: Math.round(contextWindow) };
}

export function parseRepository(text) {
  const m = /^([A-Za-z0-9._-]{1,100})\/([A-Za-z0-9._-]{1,100})$/.exec(String(text || ''));
  if (!m || /^\.+$/.test(m[1]) || /^\.+$/.test(m[2])) throw new Error('GITHUB_REPOSITORY must look like owner/repo');
  return { owner: m[1], repo: m[2] };
}

/** supabase: {url,key} or null (demo mode); llm: parsed object or null; github: {owner,repo} or null */
export function renderConfigFull({ supabase = null, llm = null, github = null } = {}) {
  if (supabase) {
    if (!/^https:\/\/[a-z0-9-]{10,40}\.supabase\.co$/.test(supabase.url)) throw new Error('SUPABASE_URL must look like https://<project-ref>.supabase.co');
    if (!isPublicKey(supabase.key)) throw new Error('SUPABASE_PUBLISHABLE_KEY must be the public key (sb_publishable_... or the old "anon" key) - a secret or service_role key (or anything else) is refused');
  }
  const cfg = {
    supabaseUrl: supabase ? supabase.url : '', supabaseAnonKey: supabase ? supabase.key : '', appName: 'Maskinpark',
    llm: llm || { modelId: '', modelUrls: [], modelLib: '', integrity: {}, sizeGB: 0, contextWindow: 4096 },
    github: { owner: github ? github.owner : '', repo: github ? github.repo : '', branch: 'main' },
  };
  const body = Object.entries(cfg).map(([k, v]) => `  ${k}: ${JSON.stringify(v)},`).join('\n');
  return `// Generated by scripts/build-site.mjs from repository variables (all public values).\nexport const config = {\n${body}\n};\n`;
}

export function renderConfig(url, key) { return renderConfigFull({ supabase: { url, key } }); }

/** adds the model hosts from LLM_CONFIG to the page's connect-src (only those, and only https) */
export function addConnectSources(indexHtml, llm) {
  if (!llm) return indexHtml;
  const hosts = new Set(); for (const u of [...llm.modelUrls, llm.modelLib]) hosts.add(new URL(u).origin);
  const extra = [...hosts].filter((o) => !indexHtml.includes(o + ' ') && !indexHtml.includes(o + ';'));
  if (!extra.length) return indexHtml;
  if (!/connect-src [^;"]*/.test(indexHtml)) throw new Error('index.html has no connect-src to extend');
  return indexHtml.replace(/connect-src ([^;"]*)/, (m, list) => `connect-src ${list.trim()} ${extra.join(' ')}`);
}

export function buildSite({ out = path.join(root, '_site'), env = process.env, stubBlobs = false } = {}) {   // stubBlobs: the tests do not need the 250 MB of encrypted manuals copied again and again
  fs.rmSync(out, { recursive: true, force: true });
  const files = [];
  for (const item of INCLUDE) {
    const abs = path.join(root, item); if (!fs.existsSync(abs)) continue;
    if (fs.statSync(abs).isDirectory()) walk(item, item, files); else files.push(item);
  }
  files.push(...EXTRA);
  const key = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY;
  const configured = !!(env.SUPABASE_URL && key);
  const llm = env.LLM_CONFIG ? parseLlmConfig(env.LLM_CONFIG) : null;
  const github = env.GITHUB_REPOSITORY ? parseRepository(env.GITHUB_REPOSITORY) : null;
  const shipped = new Set();
  for (const rel of files) {
    if (configured && rel.startsWith('manuals/DEMO/')) continue;                 // the sample manual is for demo mode only
    const dst = path.join(out, rel); fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (stubBlobs && /^manuals\/.+\.bin$/.test(rel)) fs.writeFileSync(dst, ''); else fs.copyFileSync(path.join(root, rel), dst);
    shipped.add(rel);
  }
  if (configured || llm || github) fs.writeFileSync(path.join(out, 'js', 'config.js'), renderConfigFull({ supabase: configured ? { url: env.SUPABASE_URL, key } : null, llm, github }));
  if (llm) { const p = path.join(out, 'index.html'); fs.writeFileSync(p, addConnectSources(fs.readFileSync(p, 'utf8'), llm)); }
  return { out, files: [...shipped], configured, llm: !!llm, github: !!github };
}

/** every relative import in shipped JS must point at a shipped file; returns the list of problems */
export function checkClosure(out, files) {
  const set = new Set(files); const problems = [];
  for (const rel of files.filter((f) => /\.m?js$/.test(f) && !f.startsWith('vendor/'))) {
    const src = fs.readFileSync(path.join(out, rel), 'utf8');
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
      if (!set.has(target)) problems.push(`${rel} imports ${m[1]} -> ${target} (not shipped)`);
    }
    for (const m of src.matchAll(/new URL\(\s*['"](\.\.?\/[^'"]+)['"]\s*,\s*import\.meta\.url/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
      const isDir = m[1].endsWith('/');                                              // a folder URL (e.g. the PDF fonts): something inside it must be shipped
      if (isDir ? !files.some((f) => f.startsWith(target.endsWith('/') ? target : target + '/')) : !set.has(target)) problems.push(`${rel} loads ${m[1]} -> ${target} (not shipped)`);
    }
  }
  const sw = fs.readFileSync(path.join(out, 'sw.js'), 'utf8');
  const shell = /const SHELL = \[([^\]]*)\]/.exec(sw);
  if (shell) for (const m of shell[1].matchAll(/'([^']+)'/g)) if (m[1] !== './' && !set.has(m[1])) problems.push(`sw.js precaches ${m[1]} (not shipped)`);
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const out = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, '_site');
  try {
    const r = buildSite({ out });
    const problems = checkClosure(r.out, r.files);
    if (problems.length) { console.error('The site is incomplete:\n - ' + problems.join('\n - ')); process.exit(1); }
    console.log(`site built: ${r.files.length} files in ${path.relative(root, r.out) || '.'} (${r.configured ? 'connected to Supabase' : 'demo mode: no SUPABASE_* variables set'})`);
  } catch (e) { console.error('build-site failed:', e.message); process.exit(1); }
}
