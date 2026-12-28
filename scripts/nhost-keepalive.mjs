// Keeps the Nhost backup project awake and tells us when it is not. Nhost's free plan pauses a project after a week of inactivity, and
// what it counts as activity is not documented - so each run does BOTH kinds: a real database query (the backup table) and plain HTTPS
// requests to the project's own services. A project that has been paused answers neither: the run fails and a GitHub issue says so.
//   BACKUP_TARGET_DATABASE_URL=...  node scripts/nhost-keepalive.mjs
import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { dbConfig } from './lib/db-connect.mjs';

/** the project's HTTPS addresses, worked out from its Postgres host (<project>.db.<region>.nhost.run); [] for anything that is not Nhost */
export function nhostEndpoints(connectionString) {
  let host = '';
  try { host = new URL(connectionString).hostname; } catch { return []; }
  const m = /^([a-z0-9]+)\.db\.([a-z0-9-]+)\.nhost\.run$/i.exec(host);
  if (!m) return [];
  const [, sub, region] = m;
  return [`https://${sub}.hasura.${region}.nhost.run/healthz`, `https://${sub}.auth.${region}.nhost.run/v1/version`];
}

async function main() {
  const url = process.env.BACKUP_TARGET_DATABASE_URL;
  if (!url) { console.log('No Nhost destination is set (BACKUP_TARGET_DATABASE_URL): nothing to keep awake.'); return 0; }
  let failed = 0;
  const db = new pg.Client({ ...dbConfig(url), connectionTimeoutMillis: 30000 });
  try {
    await db.connect();
    const r = await db.query("select count(*)::int n, max(updated_at) last from backup.files").catch(() => db.query('select 1 n'));
    console.log(`Database answered (${r.rows[0].n} stored file(s)).`);
  } catch (e) {
    failed++; console.error(`::error::The Nhost database did not answer (${String(e.code || e.message).slice(0, 60)}). The project is probably PAUSED: open the Nhost dashboard and unpause it.`);
  } finally { await db.end().catch(() => {}); }
  for (const ep of nhostEndpoints(url)) {
    try { const res = await fetch(ep, { signal: AbortSignal.timeout(30000) }); console.log(`Service answered (HTTP ${res.status}).`); }   // any answer is traffic; only silence is a problem
    catch (e) { failed++; console.error(`::error::A service of the Nhost project did not answer (${String(e.cause && e.cause.code || e.name).slice(0, 40)}).`); }
  }
  return failed ? 1 : 0;
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exit(await main());
