// The mirror's logic, with the two databases passed in as { query(sql, params) -> { rows } } so the same code runs against
// real Postgres connections (scripts/mirror.mjs) and embedded ones (the tests).
//
// What it guarantees, in this order:
//   1. The mirror's newest audit row must still exist, UNCHANGED, in the source. If the source rewrote history (even with a
//      perfectly self-consistent new chain) the hash of that row differs -> TAMPER, nothing is copied, the job fails loudly.
//   2. The rows after it must extend the chain correctly (verifyChain from the mirror's head) - a broken chain is not copied.
//   3. Only then are new audit rows appended and every table snapshotted.
import { verifyChain, GENESIS } from '../../modules/hash-chain.js';

export const TABLES = ['workshops', 'profiles', 'machine_models', 'machines', 'calendar_events', 'service_tasks', 'service_records',
  'inspection_templates', 'inspections', 'inspection_items', 'parts_requests', 'products', 'settings', 'subscriptions', 'machine_images', 'model_documents', 'booking_requests'];
const keyOf = (r) => String(r.id ?? r.key ?? r.code);

export class TamperError extends Error { constructor(msg, detail) { super(msg); this.name = 'TamperError'; this.detail = detail; } }

export async function syncMirror(source, target, { log = () => {}, batch = 500 } = {}) {
  // ---- audit log -----------------------------------------------------------------------------------------------------
  const mh = (await target.query('select id, hash from mirror.audit_log order by id desc limit 1')).rows[0] || { id: 0, hash: GENESIS };
  if (Number(mh.id) > 0) {
    const same = (await source.query('select hash from public.audit_log where id = $1', [mh.id])).rows[0];
    if (!same) throw new TamperError(`the source no longer has audit row #${mh.id} that the mirror holds (rows were removed)`, { id: Number(mh.id) });
    if (same.hash !== mh.hash) throw new TamperError(`audit row #${mh.id} differs between the source and the mirror (history was rewritten)`, { id: Number(mh.id) });
  }
  const fresh = (await source.query('select id, ts, actor, actor_email, action, entity, entity_id, details, prev_hash, canon, hash from public.audit_log where id > $1 order by id', [mh.id])).rows;
  const v = await verifyChain(fresh, { expectedPrev: mh.hash });
  if (!v.ok) throw new TamperError(`the source audit chain is broken at row #${v.brokenAt}: ${v.reason}`, { id: v.brokenAt });
  for (let i = 0; i < fresh.length; i += batch) {
    const chunk = fresh.slice(i, i + batch);
    await target.query(`insert into mirror.audit_log (id, ts, actor, actor_email, action, entity, entity_id, details, prev_hash, canon, hash)
      select (x->>'id')::bigint, (x->>'ts')::timestamptz, nullif(x->>'actor','')::uuid, x->>'actor_email', x->>'action', x->>'entity', x->>'entity_id', x->'details', x->>'prev_hash', x->>'canon', x->>'hash'
      from jsonb_array_elements($1::jsonb) x on conflict (id) do nothing`, [JSON.stringify(chunk)]);
  }
  log(`audit log: ${fresh.length} new row(s), chain verified up to #${fresh.length ? fresh[fresh.length - 1].id : mh.id}`);

  // ---- every other table, row by row as JSON ------------------------------------------------------------------------------
  let total = 0;
  for (const t of TABLES) {
    const rows = (await source.query(`select to_jsonb(t) as data from public.${t} t`)).rows.map((r) => ({ table_name: t, row_id: keyOf(r.data), data: r.data }));
    for (let i = 0; i < rows.length; i += batch) {
      await target.query(`insert into mirror.snapshot (table_name, row_id, data)
        select x->>'table_name', x->>'row_id', x->'data' from jsonb_array_elements($1::jsonb) x
        on conflict (table_name, row_id) do update set data = excluded.data, synced_at = now() where mirror.snapshot.data is distinct from excluded.data`, [JSON.stringify(rows.slice(i, i + batch))]);
    }
    total += rows.length; log(`${t}: ${rows.length} row(s)`);
  }
  const head = (await source.query('select id, hash from public.audit_log order by id desc limit 1')).rows[0] || { id: 0, hash: GENESIS };
  const count = Number((await target.query('select count(*) n from mirror.audit_log')).rows[0].n);
  await target.query('insert into mirror.sync_runs (source_head_id, source_head_hash, audit_rows, note) values ($1, $2, $3, $4)', [head.id, head.hash, count, `snapshot of ${total} rows`]);
  return { auditNew: fresh.length, auditTotal: count, rows: total, head };
}

/**
 * Every anchor ever published (anchors/<date>.json: id + hash) must still match the SAME row in the source database.
 * @param {{query: Function}} source
 * @param {{id:number, hash:string, file?:string}[]} anchors
 */
export async function checkAnchors(source, anchors) {
  for (const a of anchors) {
    const row = (await source.query('select hash from public.audit_log where id = $1', [a.id])).rows[0];
    if (!row) throw new TamperError(`anchored audit row #${a.id} (${a.file || 'anchor'}) no longer exists in the database`, { id: a.id });
    if (row.hash !== a.hash) throw new TamperError(`audit row #${a.id} no longer matches the hash that was anchored (${a.file || 'anchor'}): history was rewritten`, { id: a.id });
  }
  return anchors.length;
}
