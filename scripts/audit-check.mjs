// Runs supabase/schema_audit.sql in the embedded Postgres after schema + seed, to prove the audit query itself works and
// that a fresh install passes it (everything "ok" except the two expected TODO/MISSING rows). npm run test:audit
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const rd = (p) => fs.readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}'::jsonb, invited_at timestamptz, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated; alter default privileges in schema public grant all on functions to anon, authenticated;`);
await db.exec(rd('../supabase/schema.sql')); await db.exec(rd('../supabase/seed.sql'));
const r = await db.query(rd('../supabase/schema_audit.sql').replace(/;\s*$/, ''));
let bad = 0;
for (const row of r.rows) { const ok = row.status.startsWith('ok'); const expected = row['#'] === 10 || row['#'] === 14; if (!ok && !expected) bad++; console.log(`${ok ? 'ok  ' : expected ? 'todo' : 'FAIL'} #${row['#']} ${row.what} -> ${row.status}`); }
console.log(bad ? `\n${bad} unexpected failure(s)` : '\nfresh install passes the audit (#10 and #14 are expected until you create the first admin and verify the tasks)');
process.exit(bad ? 1 : 0);
