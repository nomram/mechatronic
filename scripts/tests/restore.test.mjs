// A real restore round trip: database A (schema + seed + some activity) -> dump -> encrypt -> decrypt -> an EMPTY database B -> same data, intact audit chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { dump } from '../lib/backup-core.mjs';
import { restoreInto } from '../lib/restore-core.mjs';
import { encryptBackup, decryptBackup, newKey } from '../../modules/backup-format.js';
import { BACKUP_TABLES } from '../../modules/backup-tables.js';
import { verifyChain, GENESIS } from '../../modules/hash-chain.js';

const SCHEMA = fs.readFileSync(new URL('../../supabase/schema.sql', import.meta.url), 'utf8');
const SEED = fs.readFileSync(new URL('../../supabase/seed.sql', import.meta.url), 'utf8');
const STUB = `create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}'::jsonb, invited_at timestamptz, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated; alter default privileges in schema public grant all on functions to anon, authenticated;`;
async function fresh(seed) {
  const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
  await db.exec(STUB); await db.exec(SCHEMA); await db.exec('grant usage on schema extensions to anon, authenticated'); if (seed) await db.exec(SEED);
  return db;
}
const count = async (db, t) => Number((await db.query(`select count(*) n from public.${t}`)).rows[0].n);

test('restore round trip: the backup of a working database rebuilds the same data in an empty one, with the audit chain intact', { timeout: 120000 }, async () => {
  const a = await fresh(true);
  await a.query(`insert into auth.users (email) values ('admin@test.se'), ('mech@test.se')`);
  await a.exec(`select public.bootstrap_first_admin('admin@test.se')`);
  assert.ok(await count(a, 'audit_log') > 0);

  const obj = await dump(a);
  const key = newKey(); const opened = await decryptBackup(await encryptBackup(obj, key), key);   // through the real file format
  const b = await fresh(false);
  assert.equal(await count(b, 'machine_models'), 0);                                              // really empty
  await restoreInto(b, opened);

  for (const t of BACKUP_TABLES) assert.equal(await count(b, t.name), await count(a, t.name), `${t.name}: same number of rows`);
  assert.equal(await count(b, 'service_tasks'), 120);
  const ra = (await a.query('select to_jsonb(t) d from public.machines t order by id')).rows.map((r) => r.d);
  const rb = (await b.query('select to_jsonb(t) d from public.machines t order by id')).rows.map((r) => r.d);
  assert.deepEqual(rb, ra);                                                                        // identical content, not just counts

  const chain = (await b.query('select id, ts, actor, actor_email, action, entity, entity_id, details, prev_hash, canon, hash from public.audit_log order by id')).rows;
  const v = await verifyChain(chain, { expectedPrev: GENESIS });
  assert.equal(v.ok, true, 'the restored audit chain still verifies: ' + v.reason + ' at ' + v.brokenAt + ' (first prev ' + String(chain[0].prev_hash).slice(0, 12) + ')');
  assert.equal(chain[chain.length - 1].hash, obj.source.audit_head.hash);

  // a second load into the now-filled database is refused before anything changes
  await assert.rejects(restoreInto(b, opened), /inte en tom databas/);
  assert.equal(await count(b, 'machines'), await count(a, 'machines'));
  assert.equal(await count(b, 'audit_log'), await count(a, 'audit_log'));
});

test('a restore that fails half way leaves nothing behind', { timeout: 120000 }, async () => {
  const b = await fresh(false);
  const obj = { tables: { workshops: [{ id: '11111111-1111-1111-1111-111111111111', name: 'W', created_at: new Date().toISOString() }], machine_models: [{ code: 'X', no_such_column: 1 }].map(() => ({ code: null })) } };
  await assert.rejects(restoreInto(b, obj));
  assert.equal(await count(b, 'workshops'), 0);
});
