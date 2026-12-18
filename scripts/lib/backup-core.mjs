// The nightly backup: read every table, write one encrypted file, rotate (see modules/backup-rotation.js). Used by scripts/backup.mjs and the tests.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BACKUP_TABLES } from '../../modules/backup-tables.js';
import { BACKUP_FORMAT, encryptBackup, decryptBackup, rowCount } from '../../modules/backup-format.js';
import { planRotation } from '../../modules/backup-rotation.js';

/** @param {{query:Function}} db  a read-only connection */
export async function dump(db, { log = () => {} } = {}) {
  const tables = {}; const skipped = [];
  for (const t of BACKUP_TABLES) {
    try { tables[t.name] = (await db.query(`select to_jsonb(t) as data from public.${t.name} t${t.name === 'audit_log' ? ' order by id' : ''}`)).rows.map((r) => r.data); log(`${t.name}: ${tables[t.name].length} row(s)`); }
    catch (e) {
      if (t.core) throw new Error(`Kunde inte läsa tabellen ${t.name}: ${String(e && e.message).slice(0, 120)}`);
      skipped.push(t.name); log(`${t.name}: skipped (${String(e && e.code || e && e.message).slice(0, 60)})`);
    }
  }
  const head = (await db.query('select id, hash from public.audit_log order by id desc limit 1')).rows[0];
  return { format: BACKUP_FORMAT, created_at: new Date().toISOString(), source: { audit_head: head ? { id: Number(head.id), hash: head.hash } : null }, skipped, tables };
}

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readIndex = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')); } catch { return null; } };

/**
 * Makes today's backup and writes the files that are to be published into outDir: daily.bkp, keep.bkp, index.json.
 * prevDir holds what was published last time (it may be missing: the first run).
 */
export async function runBackup({ db, key, prevDir, outDir, now = Date.now(), keepDays = 14, force = false, log = () => {} }) {
  const prev = prevDir && fs.existsSync(prevDir) ? readIndex(prevDir) : null;
  const obj = await dump(db, { log }); obj.created_at = new Date(now).toISOString();
  const rows = rowCount(obj);
  const plan = planRotation({ now, daily: prev && prev.daily, keep: prev && prev.keep, newRows: rows, keepDays, force });
  if (!plan.ok) throw new Error(plan.reason);
  const bytes = await encryptBackup(obj, key);
  await decryptBackup(bytes, key);                                    // the file is read back before it is trusted: a copy that cannot be opened is no backup
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'daily.bkp'), bytes);
  const meta = { at: obj.created_at, rows, bytes: bytes.length, sha256: sha(bytes), audit_head: obj.source.audit_head, skipped: obj.skipped };
  let keepMeta;
  if (plan.replaceKeep) { fs.writeFileSync(path.join(outDir, 'keep.bkp'), bytes); keepMeta = { ...meta }; }
  else { fs.copyFileSync(path.join(prevDir, 'keep.bkp'), path.join(outDir, 'keep.bkp')); keepMeta = prev.keep; }
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify({ format: 1, keep_days: keepDays, daily: meta, keep: keepMeta }, null, 2) + '\n');
  return { rows, bytes: bytes.length, replacedKeep: plan.replaceKeep, reason: plan.reason, skipped: obj.skipped };
}
