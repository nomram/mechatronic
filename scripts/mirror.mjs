// Nightly mirror to the SECOND database (Nhost or any Postgres):  node scripts/mirror.mjs
//   SOURCE_DATABASE_URL   Supabase connection string (pooler) of the read-only role `mirror_reader` (supabase/mirror_reader.sql)
//   TARGET_DATABASE_URL   the second provider's Postgres connection string
// Fails (exit 1) on tampering - the workflow turns that into a GitHub issue. Never prints a connection string.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import path from 'node:path';
import { syncMirror, checkAnchors, TamperError } from './lib/mirror-core.mjs';
import { dbConfig } from './lib/db-connect.mjs';

const src = process.env.SOURCE_DATABASE_URL; const dst = process.env.TARGET_DATABASE_URL;
if (!src || !dst) { console.error('SOURCE_DATABASE_URL and TARGET_DATABASE_URL must be set'); process.exit(2); }
const connect = async (url) => { const c = new pg.Client(dbConfig(url)); await c.connect(); return c; };
const wrap = (c) => ({ query: (s, p) => c.query(s, p) });

let a; let b;
try {
  a = await connect(src); b = await connect(dst);
  await a.query('set default_transaction_read_only = on');           // the source is only ever read
  await b.query(fs.readFileSync(fileURLToPath(new URL('../mirror/mirror_schema.sql', import.meta.url)), 'utf8'));
  // 1. published anchors (a Bitcoin-timestamped hash per day) must still match the database - 2. then the mirror sync
  const dir = fileURLToPath(new URL('../anchors', import.meta.url));
  const anchors = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => ({ ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), file: f })) : [];
  console.log(`anchors checked against the database: ${await checkAnchors(wrap(a), anchors)}`);
  const r = await syncMirror(wrap(a), wrap(b), { log: (m) => console.log(m) });
  console.log(`OK: audit ${r.auditTotal} rows (head #${r.head.id}), ${r.rows} table rows mirrored`);
} catch (e) {
  if (e instanceof TamperError) { console.error(`TAMPER DETECTED: ${e.message}`); process.exit(3); }
  console.error('Mirror failed:', e && e.message ? e.message.replace(/postgres(ql)?:\/\/\S+/gi, '[url]') : 'unknown error'); process.exit(1);
} finally { await Promise.allSettled([a && a.end(), b && b.end()]); }
