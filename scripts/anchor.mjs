// Daily anchor: reads the audit log's newest link (id + hash - harmless to publish) through the public audit_head() function and
// writes it to anchors/<date>.txt (the hash, which the workflow then timestamps on the Bitcoin chain with OpenTimestamps)
// and anchors/<date>.json (id, hash, time). The proof file (.ots) proves the hash EXISTED no later than the Bitcoin block it was
// included in - so even a complete, perfectly consistent rewrite of the database and its mirror cannot back-date new history.
//   SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY (public values)  ->  node scripts/anchor.mjs
import fs from 'node:fs';
import { publicKeyHeaders } from '../modules/keys.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const url = process.env.SUPABASE_URL; const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
if (!url || !key) { console.error('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be set'); process.exit(2); }
const res = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/audit_head`, { method: 'POST', headers: { ...publicKeyHeaders(key), 'Content-Type': 'application/json' }, body: '{}' });
if (!res.ok) { console.error(`audit_head failed: HTTP ${res.status}`); process.exit(1); }
const head = await res.json();
if (!head || !/^[0-9a-f]{64}$/.test(head.hash) || !Number.isInteger(Number(head.id))) { console.error('unexpected answer from audit_head'); process.exit(1); }
if (Number(head.id) === 0) { console.log('the audit log is empty - nothing to anchor yet'); process.exit(0); }

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'anchors');
fs.mkdirSync(dir, { recursive: true });
const day = new Date().toISOString().slice(0, 10);
const stamp = path.join(dir, `${day}.json`);
if (fs.existsSync(stamp)) {
  const prev = JSON.parse(fs.readFileSync(stamp, 'utf8'));
  if (Number(prev.id) === Number(head.id) && prev.hash === head.hash) { console.log('already anchored this head today'); process.exit(0); }
}
fs.writeFileSync(path.join(dir, `${day}.txt`), head.hash + '\n');
fs.writeFileSync(stamp, JSON.stringify({ id: Number(head.id), hash: head.hash, at: head.at, anchored_at: new Date().toISOString() }, null, 2) + '\n');
console.log(`anchor ${day}: audit row #${head.id} ${head.hash.slice(0, 16)}…`);
