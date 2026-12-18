// Read or restore a backup file.
//   node scripts/restore.mjs --file daily.bkp --key <BACKUP_KEY> --info            what is in it (counts per table, date, audit head)
//   node scripts/restore.mjs --file daily.bkp --key <KEY> --json out.json           the whole content as readable JSON (guard that file: it is NOT encrypted)
//   TARGET_DATABASE_URL=... node scripts/restore.mjs --file daily.bkp --key <KEY> --restore
//        loads the rows into an EMPTY database that already has supabase/schema.sql applied (a new Supabase project, or the second provider's Postgres).
//   Instead of --file you can read the copy straight from the backup database:  --from-db [--name keep.bkp]   (BACKUP_TARGET_DATABASE_URL, the Nhost string).
//   Anything not given (key, URL) is asked for with the typing hidden, so secrets need not go into a shell history.
//        Triggers are switched off for the load (session_replication_role = replica), so the audit log keeps its original hashes; existing rows are never overwritten.
// The key can also come from the environment (BACKUP_KEY) so it need not be typed into a shell history. Nothing is printed except counts.
import fs from 'node:fs';
import pg from 'pg';
import readline from 'node:readline';
import { decryptBackup, rowCount } from '../modules/backup-format.js';
import { BACKUP_TABLES } from '../modules/backup-tables.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const has = (n) => process.argv.includes(n);
const ask = (q) => new Promise((resolve) => {                     // typing is not echoed
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(s); };
  rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); resolve(a.trim()); });
});
const file = arg('--file'); const fromDb = has('--from-db');
if (!file && !fromDb) { console.error('--file <backup> or --from-db is required'); process.exit(2); }
const key = arg('--key') || process.env.BACKUP_KEY || await ask('Backup key (hidden): ');
let bytes;
if (fromDb) {
  const url = process.env.BACKUP_TARGET_DATABASE_URL || await ask('Nhost connection string (hidden): ');
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  try { await c.connect(); const r = await c.query('select data, updated_at from backup.files where name = $1', [arg('--name') || 'daily.bkp']); if (!r.rows[0]) { console.error('No such file in backup.files'); process.exit(1); } bytes = r.rows[0].data; console.log('Stored in the database at ' + r.rows[0].updated_at.toISOString()); }
  catch (e) { console.error('Could not read the backup database:', String(e.message).replace(/postgres(ql)?:\/\/\S+/gi, '[url]')); process.exit(1); }
  finally { await c.end().catch(() => {}); }
} else bytes = fs.readFileSync(file);
const obj = await decryptBackup(bytes, key).catch((e) => { console.error(e.message); process.exit(1); });

if (has('--info') || (!has('--json') && !has('--restore'))) {
  console.log(`Backup made ${obj.created_at}; ${rowCount(obj)} rows; audit head ${obj.source.audit_head ? '#' + obj.source.audit_head.id : 'none'}`);
  for (const t of BACKUP_TABLES) console.log(`  ${t.name.padEnd(22)} ${obj.tables[t.name] ? obj.tables[t.name].length : 'not in this backup'}`);
}
if (has('--json')) { fs.writeFileSync(arg('--json'), JSON.stringify(obj, null, 2)); console.log('written (unencrypted!): ' + arg('--json')); }
if (has('--restore')) {
  const url = process.env.TARGET_DATABASE_URL; if (!url) { console.error('TARGET_DATABASE_URL must be set'); process.exit(2); }
  const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
  try {
    await c.connect(); await c.query('begin'); await c.query("set local session_replication_role = replica");
    for (const t of BACKUP_TABLES) {
      const rows = obj.tables[t.name]; if (!rows || !rows.length) continue;
      for (let i = 0; i < rows.length; i += 500) {
        await c.query(`insert into public.${t.name} select * from jsonb_populate_recordset(null::public.${t.name}, $1::jsonb) on conflict do nothing`, [JSON.stringify(rows.slice(i, i + 500))]);
      }
      console.log(`${t.name}: ${rows.length}`);
    }
    await c.query('commit'); console.log('Restored. Invite the users again (Auth is not part of the backup), then run the audit chain check in the app.');
  } catch (e) { await c.query('rollback').catch(() => {}); console.error('Restore failed and was rolled back:', String(e.message).replace(/postgres(ql)?:\/\/\S+/gi, '[url]')); process.exit(1); }
  finally { await c.end().catch(() => {}); }
}
