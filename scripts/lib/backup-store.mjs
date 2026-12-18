// Where the backup files live between nights. "S3" = a bucket at another provider (Backblaze B2, Cloudflare R2, ...): fixed file names, so writing
// today's file REPLACES yesterday's (that is the rotation). "Folder" = a plain directory (used by the tests and for the optional GitHub copy).
import fs from 'node:fs';
import path from 'node:path';
import { s3Client } from './s3.mjs';

export const FILES = ['daily.bkp', 'keep.bkp'];

export function s3FromEnv(env = process.env) {
  if (!env.BACKUP_S3_BUCKET) return null;
  return s3Client({ endpoint: env.BACKUP_S3_ENDPOINT, region: env.BACKUP_S3_REGION || 'auto', bucket: env.BACKUP_S3_BUCKET, keyId: env.BACKUP_S3_KEY_ID, secret: env.BACKUP_S3_SECRET, prefix: env.BACKUP_S3_PREFIX || 'maskinpark' });
}

/** download what is in the bucket into dir (index.json first: with no index there is no previous backup) */
export async function pull(s3, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const idx = await s3.get('index.json'); if (!idx) return false;
  fs.writeFileSync(path.join(dir, 'index.json'), idx);
  const keep = await s3.get('keep.bkp'); if (keep) fs.writeFileSync(path.join(dir, 'keep.bkp'), keep);
  else { fs.rmSync(path.join(dir, 'index.json')); return false; }                   // an index without its file is no usable history
  return true;
}

/** upload the new files; the index goes last so it never points at a file that is not there yet */
export async function push(s3, dir, { keepChanged }) {
  await s3.put('daily.bkp', fs.readFileSync(path.join(dir, 'daily.bkp')));
  if (keepChanged) await s3.put('keep.bkp', fs.readFileSync(path.join(dir, 'keep.bkp')));
  await s3.put('index.json', fs.readFileSync(path.join(dir, 'index.json')));
}

// ---- a Postgres database as the store (Nhost, or any second provider): one table, fixed file names, so writing replaces ----
export const PG_STORE_SQL = `create schema if not exists backup;
create table if not exists backup.files (name text primary key, data bytea not null, updated_at timestamptz not null default now());`;

/** @param {{query:Function}} db a connection to the SECOND provider's database (write access to its own schema "backup" only) */
export function pgStore(db) {
  let ready = false;
  const init = async () => { if (!ready) { await db.query(PG_STORE_SQL); ready = true; } };
  return {
    async put(name, body) { await init(); await db.query('insert into backup.files (name, data, updated_at) values ($1, $2, now()) on conflict (name) do update set data = excluded.data, updated_at = now()', [name, Buffer.from(body)]); },
    async get(name) { await init(); const r = await db.query('select data from backup.files where name = $1', [name]); return r.rows[0] ? Buffer.from(r.rows[0].data) : null; },
    async del(name) { await init(); await db.query('delete from backup.files where name = $1', [name]); },
  };
}
