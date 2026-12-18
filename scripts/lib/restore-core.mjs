// Loads a decrypted backup into an EMPTY database that already has supabase/schema.sql. All or nothing (one transaction); triggers are off for the
// load (session_replication_role = replica) so the audit log keeps its original hashes.
//
// "Empty" means: no rows in any table of the backup except audit_log and settings. Installing schema.sql itself writes a settings row and so an audit
// row; those two tables are replaced by the backup's (the chain must be the backup's own, from row 1). Anything else already present means this is
// not a fresh database, and the restore stops before it has changed anything.
import { BACKUP_TABLES } from '../../modules/backup-tables.js';

const REPLACED = new Set(['audit_log', 'settings']);

export async function restoreInto(db, obj, { log = () => {}, batch = 500 } = {}) {
  await db.query('begin');
  try {
    await db.query('set local session_replication_role = replica');
    const role = (await db.query("select current_setting('session_replication_role') v")).rows[0].v;
    if (role !== 'replica') throw new Error('Databasen tillåter inte att utlösare stängs av under inläsningen (session_replication_role): återställningen avbröts.');
    for (const t of BACKUP_TABLES) {
      if (REPLACED.has(t.name)) continue;
      if (!(await db.query('select to_regclass($1) r', ['public.' + t.name])).rows[0].r) continue;      // a table this schema does not have (yet): nothing to check
      const n = Number((await db.query(`select count(*) n from public.${t.name}`)).rows[0].n);
      if (n > 0) throw new Error(`Målet är inte en tom databas: ${t.name} har redan ${n} rader. Inget har ändrats.`);
    }
    for (const t of REPLACED) await db.query(`delete from public.${t}`);
    for (const t of BACKUP_TABLES) {
      const rows = obj.tables[t.name]; if (!rows || !rows.length) continue;
      for (let i = 0; i < rows.length; i += batch) {
        await db.query(`insert into public.${t.name} overriding system value select * from jsonb_populate_recordset(null::public.${t.name}, $1::jsonb)`, [JSON.stringify(rows.slice(i, i + batch))]);
      }
      // a counter column (identity / serial) must carry on after the highest restored id, or the next new row would collide
      const seq = (await db.query("select case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = $2 and column_name = 'id') then pg_get_serial_sequence($1, 'id') end s", ['public.' + t.name, t.name])).rows[0];
      if (seq && seq.s) await db.query(`select setval($1, (select coalesce(max(id), 1) from public.${t.name}))`, [seq.s]);
      log(`${t.name}: ${rows.length}`);
    }
    const head = obj.source && obj.source.audit_head;
    if (head) {
      const got = (await db.query('select id, hash from public.audit_log order by id desc limit 1')).rows[0];
      if (!got || Number(got.id) !== Number(head.id) || got.hash !== head.hash) throw new Error('Granskningsloggen stämmer inte med säkerhetskopian efter inläsningen: återställningen avbröts.');
    }
    await db.query('commit');
  } catch (e) { await db.query('rollback').catch(() => {}); throw e; }
}
