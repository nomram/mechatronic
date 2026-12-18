// Nightly backup:  node scripts/backup.mjs [--out folder] [--prev folder] [--force]
//   SOURCE_DATABASE_URL  the read-only role mirror_reader (the same secret the mirror uses)
//   BACKUP_KEY           32 random bytes, base64url (node scripts/backup-key.mjs makes one)
// Where the files go (any or all of these; the previous copy is read from the first one that has it):
//   BACKUP_TARGET_DATABASE_URL  a Postgres at another provider (Nhost): table backup.files, created on first use
//   BACKUP_S3_*                 a bucket (BUCKET, ENDPOINT, KEY_ID, SECRET, optional REGION and PREFIX): Backblaze B2, Cloudflare R2 ...
//   --out <folder>              a plain folder
// Writes daily.bkp (the newest), keep.bkp (held for 14 days, then replaced by the newest) and index.json. Each destination is read back and compared
// to what was written. Never prints a connection string, a key or any row.
import pg from 'pg';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { runBackup } from './lib/backup-core.mjs';
import { s3FromEnv, pgStore, pull, push } from './lib/backup-store.mjs';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const clean = (m) => String(m || 'unknown error').replace(/postgres(ql)?:\/\/\S+/gi, '[url]');
const url = process.env.SOURCE_DATABASE_URL; const key = process.env.BACKUP_KEY; const targetUrl = process.env.BACKUP_TARGET_DATABASE_URL;
if (!url || !key) { console.error('SOURCE_DATABASE_URL and BACKUP_KEY must be set'); process.exit(2); }
const s3 = s3FromEnv();
if (!s3 && !targetUrl && !arg('--out')) { console.error('No destination: set BACKUP_TARGET_DATABASE_URL (Nhost) or BACKUP_S3_*, or give --out <folder>'); process.exit(2); }
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let src; let dst;
try {
  const stores = [];
  if (targetUrl) { dst = new pg.Client({ connectionString: targetUrl, ssl: { rejectUnauthorized: false } }); await dst.connect(); stores.push(['database', pgStore({ query: (s, p) => dst.query(s, p) })]); }
  if (s3) stores.push(['bucket', s3]);
  const out = arg('--out') || fs.mkdtempSync(path.join(os.tmpdir(), 'mp-backup-'));
  let prev = arg('--prev');
  for (const [name, st] of stores) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-backup-prev-'));
    if (await pull(st, dir)) { prev = dir; console.log(`previous backup fetched from the ${name}`); break; }
  }
  if (!prev && stores.length) console.log('no previous backup found (first run)');

  src = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } }); await src.connect();
  await src.query('set default_transaction_read_only = on');
  const r = await runBackup({ db: { query: (s, p) => src.query(s, p) }, key, prevDir: prev, outDir: out, force: process.argv.includes('--force'), log: (m) => console.log(m) });
  const want = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')).daily.sha256;
  for (const [name, st] of stores) {
    await push(st, out, { keepChanged: r.replacedKeep });
    const back = await st.get('daily.bkp');                          // what the destination now holds must be byte-for-byte what was written
    if (!back || sha(back) !== want) throw new Error(`Filen i ${name} stämmer inte med den som skrevs`);
    console.log(`stored in the ${name} and read back: identical`);
  }
  console.log(`OK: ${r.rows} rows, ${r.bytes} bytes; long-term copy ${r.replacedKeep ? 'replaced' : 'kept'} (${r.reason})${r.skipped.length ? '; skipped tables: ' + r.skipped.join(', ') : ''}`);
} catch (e) {
  console.error('Backup failed:', clean(e && e.message)); process.exit(1);
} finally { for (const c of [src, dst]) if (c) await c.end().catch(() => {}); }
