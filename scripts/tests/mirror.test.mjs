// Run: node --test "scripts/tests/*.test.mjs"   - the backup mirror against two embedded databases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { syncMirror, TamperError, TABLES } from '../lib/mirror-core.mjs';

const rd = (p) => fs.readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

async function makeSource() {
  const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
  await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create schema auth;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;`);
  await db.exec(rd('../../supabase/schema.sql')); await db.exec(rd('../../supabase/seed.sql'));
  return db;
}
async function makeTarget() { const db = new PGlite(); await db.exec(rd('../../mirror/mirror_schema.sql')); return db; }
const add = (db, n) => db.exec(Array.from({ length: n }, (_, i) => `select public.audit_append('test.event', 'test', '${i}', '{"n":${i}}'::jsonb);`).join('\n'));

test('first sync copies the log and every table; a second sync is a no-op', async () => {
  const src = await makeSource(); const dst = await makeTarget();
  await add(src, 5);
  const r1 = await syncMirror(src, dst);
  assert.ok(r1.auditNew >= 5); assert.equal(r1.auditTotal, r1.auditNew);
  const snap = (await dst.query('select table_name, count(*) n from mirror.snapshot group by 1')).rows;
  assert.ok(snap.find((x) => x.table_name === 'service_tasks' && Number(x.n) === 120));
  assert.ok(snap.find((x) => x.table_name === 'machine_models' && Number(x.n) === 11));
  assert.equal(snap.length, 7);   // only tables that have rows: workshops, models, machines (the two pieces of equipment), documents, service tasks, templates, settings
  const r2 = await syncMirror(src, dst);
  assert.equal(r2.auditNew, 0);
  assert.equal(Number((await dst.query('select count(*) n from mirror.audit_log')).rows[0].n), r1.auditTotal);
});

test('new rows are appended and verified against the mirror\'s head', async () => {
  const src = await makeSource(); const dst = await makeTarget();
  await add(src, 3); await syncMirror(src, dst);
  await add(src, 4);
  const r = await syncMirror(src, dst);
  assert.equal(r.auditNew, 4);
});

test('a rewritten history is detected, even if the attacker recomputes a consistent chain', async () => {
  const src = await makeSource(); const dst = await makeTarget();
  await add(src, 5); await syncMirror(src, dst);
  // the attacker (superuser) edits an old row and re-hashes the whole chain from there on, so the SOURCE alone still verifies
  await src.exec(`alter table public.audit_log disable trigger audit_block_update_trg`);
  const { rows } = await src.query('select id, prev_hash, canon from public.audit_log order by id');
  let prev = rows[0].prev_hash;
  for (const r of rows) {
    const canon = r.id === 2 ? r.canon + ' forged' : r.canon;
    const hash = (await src.query(`select encode(extensions.digest($1 || E'\\n' || $2, 'sha256'), 'hex') h`, [prev, canon])).rows[0].h;
    await src.query('update public.audit_log set prev_hash = $1, canon = $2, hash = $3 where id = $4', [prev, canon, hash, r.id]);
    prev = hash;
  }
  await assert.rejects(() => syncMirror(src, dst), (e) => e instanceof TamperError && /differs/.test(e.message));
  // the good copy in the mirror is untouched
  const mirrored = (await dst.query('select canon from mirror.audit_log where id = 2')).rows[0].canon;
  assert.ok(!mirrored.includes('forged'));
});

test('removed rows and a broken extension are refused, and the mirror itself refuses edits', async () => {
  const src = await makeSource(); const dst = await makeTarget();
  await add(src, 4); await syncMirror(src, dst);
  await assert.rejects(() => dst.exec(`update mirror.audit_log set action = 'x'`), /append-only/);
  await assert.rejects(() => dst.exec(`delete from mirror.audit_log`), /append-only/);
  await src.exec(`alter table public.audit_log disable trigger audit_block_update_trg`);
  await add(src, 2);
  await src.exec(`update public.audit_log set canon = canon || 'x' where id = (select max(id) from public.audit_log)`);
  await assert.rejects(() => syncMirror(src, dst), (e) => e instanceof TamperError && /broken/.test(e.message));
  await src.exec(`alter table public.audit_log disable trigger audit_block_update_trg; alter table public.audit_log disable trigger audit_block_truncate_trg; delete from public.audit_log where id = 3`);
  await assert.rejects(() => syncMirror(src, dst), TamperError);
});

test('anchors: a published hash must still match the database row', async () => {
  const { checkAnchors } = await import('../lib/mirror-core.mjs');
  const src = await makeSource();
  await add(src, 3);
  const rows = (await src.query('select id, hash from public.audit_log order by id')).rows;
  const anchors = [{ id: Number(rows[2].id), hash: rows[2].hash, file: '2026-12-03.json' }];
  assert.equal(await checkAnchors(src, anchors), 1);
  await assert.rejects(() => checkAnchors(src, [{ id: Number(rows[2].id), hash: '0'.repeat(64), file: 'x.json' }]), TamperError);
  await assert.rejects(() => checkAnchors(src, [{ id: 99999, hash: 'a'.repeat(64) }]), TamperError);
  assert.equal(await checkAnchors(src, []), 0);
});
