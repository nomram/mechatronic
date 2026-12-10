// Prepares everything that has to be pasted or typed during setup, in private/setup/ (git-ignored, never published):
//   npm run setup:files                      before the Supabase project exists
//   npm run setup:files -- <project-ref>     again afterwards, to fill in the project's address
// Safe to run again: values you have typed and passwords already generated are kept. Nothing secret is printed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FUNCTIONS = ['login-gate', 'admin-users', 'fleet-mail', 'assistant'];
const random = () => crypto.randomBytes(32).toString('base64url');   // letters, digits, - and _ only: safe in SQL, .env and URLs

/** GitHub Pages addresses from the repository's remote URL; null when it is not a GitHub repository */
export function pagesAddress(remote) {
  const m = /github\.com[:/]([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(\.git)?\/?$/.exec(String(remote || '').trim());
  if (!m) return null;
  const origin = `https://${m[1].toLowerCase()}.github.io`;
  return { origin, site: m[2].toLowerCase() === `${m[1].toLowerCase()}.github.io` ? origin : `${origin}/${m[2]}` };
}

/** accepts a project ref or the project URL */
export function projectRef(text) {
  const m = /^(?:https:\/\/)?([a-z0-9]{10,40})(?:\.supabase\.co\/?)?$/.exec(String(text || '').trim());
  return m ? m[1] : '';
}

/** the function secrets as an env file; non-empty values already in `existing` always win */
export function renderSecrets(existing, { pages = null, ref = '' } = {}) {
  const have = {};
  for (const line of String(existing || '').split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line);
    if (m && m[2].trim() && !m[2].includes('YOUR-')) have[m[1]] = m[2];
  }
  const rows = [
    ['# Gmail account that sends the mail: type these two yourself (the app password without spaces).'],
    ['GMAIL_USER', ''],
    ['GMAIL_APP_PASSWORD', ''],
    ['MAIL_FROM_NAME', 'Maskinpark'],
    ['# Where the app lives.'],
    ['ALLOWED_ORIGINS', pages ? pages.origin : 'https://YOUR-NAME.github.io'],
    ['SITE_URL', pages ? pages.site : 'https://YOUR-NAME.github.io/YOUR-REPO'],
    ['FUNCTION_URL', `https://${ref || 'YOUR-PROJECT-REF'}.supabase.co/functions/v1/fleet-mail`],
    ['# Random, generated for you. Leave them as they are.'],
    ['THROTTLE_SALT', random()],
    ['CHALLENGE_SECRET', random()],
  ];
  const known = new Set(rows.map((r) => r[0]));
  const extra = Object.keys(have).filter((k) => !known.has(k)).map((k) => `${k}=${have[k]}`);
  return [...rows.map(([k, v]) => (v === undefined ? k : `${k}=${have[k] ?? v}`)), ...extra].join('\n') + '\n';
}

export function writeSetupFiles({ out = path.join(root, 'private', 'setup'), ref = '', remote = '' } = {}) {
  fs.mkdirSync(out, { recursive: true });
  const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
  const sql = (name) => fs.readFileSync(path.join(root, 'supabase', name), 'utf8');
  const put = (name, text) => fs.writeFileSync(path.join(out, name), text);

  const passwordFile = path.join(out, 'mirror-password.txt');
  const password = read(passwordFile).trim() || random();
  if (!/^[A-Za-z0-9_-]{20,}$/.test(password)) throw new Error('mirror-password.txt must be at least 20 letters, digits, - or _ (delete it to get a new one)');

  const mirror = sql('mirror_reader.sql');
  if (!mirror.includes("password 'CHANGE-ME'")) throw new Error('supabase/mirror_reader.sql has no CHANGE-ME password to fill in');

  put('1-database.sql', `${sql('schema.sql')}\n\n${sql('seed.sql')}`);
  put('2-first-admin.sql', "-- Run AFTER you have added your own user (Authentication > Users > Add user). Put that e-mail address between the quotes.\nselect public.bootstrap_first_admin('YOUR-EMAIL');\n");
  put('3-check-database.sql', sql('schema_audit.sql'));
  put('4-backup-role.sql', mirror.replace("password 'CHANGE-ME'", () => `password '${password}'`));
  put('mirror-password.txt', password + '\n');
  put('secrets.env', renderSecrets(read(path.join(out, 'secrets.env')), { pages: pagesAddress(remote), ref }));
  return { out, ref };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = process.argv[2] || '';
  const ref = projectRef(arg);
  if (arg && !ref) { console.error('Give the project ref (the first part of https://<ref>.supabase.co) or that whole address.'); process.exit(1); }
  let remote = ''; try { remote = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' }); } catch { /* no remote: placeholders */ }
  try {
    const r = writeSetupFiles({ ref, remote });
    console.log(`Ready in ${path.relative(root, r.out)} (not committed, not published):`);
    for (const f of fs.readdirSync(r.out).sort()) console.log('  ' + f);
    console.log(ref ? 'Now type GMAIL_USER and GMAIL_APP_PASSWORD into secrets.env. Then follow docs/SETUP.md.'
      : 'Follow docs/SETUP.md. After creating the project, run this again with the project ref.');
  } catch (e) { console.error('setup-files failed:', e.message); process.exit(1); }
}
