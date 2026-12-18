import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newKey, encryptBackup, decryptBackup, rowCount, BACKUP_FORMAT } from '../../modules/backup-format.js';
import { planRotation, DAY } from '../../modules/backup-rotation.js';
import { BACKUP_TABLES } from '../../modules/backup-tables.js';
import { backupToLocal, staffOf } from '../../modules/backup-to-local.js';
import { runBackup } from '../lib/backup-core.mjs';
import { sign, s3Client } from '../lib/s3.mjs';
import { pull, push } from '../lib/backup-store.mjs';

const sample = (n = 3) => ({ format: BACKUP_FORMAT, created_at: new Date().toISOString(), source: { audit_head: null }, skipped: [], tables: { machines: Array.from({ length: n }, (_, i) => ({ id: 'm' + i, number: 'IC325-' + i })) } });

test('a backup opens with its key and with nothing else', async () => {
  const k = newKey(); assert.equal(k.length, 43);
  const bytes = await encryptBackup(sample(), k);
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 4)), 'MPB1');
  assert.equal(rowCount(await decryptBackup(bytes, k)), 3);
  await assert.rejects(decryptBackup(bytes, newKey()), /Nyckeln stämmer inte/);
  await assert.rejects(decryptBackup(bytes, 'abc'), /Nyckeln är inte giltig/);
  const bad = Uint8Array.from(bytes); bad[bad.length - 5] ^= 1;                       // one flipped bit anywhere is noticed
  await assert.rejects(decryptBackup(bad, k), /skadad/);
  await assert.rejects(decryptBackup(new Uint8Array(100), k), /inte en Maskinpark/);
});

test('the file holds no readable data', async () => {
  const bytes = await encryptBackup(sample(), newKey());
  assert.ok(!Buffer.from(bytes).includes('IC325'));
});

test('rotation: a nightly copy replaces yesterday, the long-term copy lives 14 days and is then replaced', () => {
  const now = Date.parse('2026-12-18T03:00:00Z');
  const at = (d) => new Date(now - d * DAY).toISOString();
  assert.equal(planRotation({ now, daily: null, keep: null, newRows: 10 }).replaceKeep, true);                       // first night
  assert.equal(planRotation({ now, daily: { at: at(1), rows: 10 }, keep: { at: at(5), rows: 10 }, newRows: 10 }).replaceKeep, false);
  assert.equal(planRotation({ now, daily: { at: at(1), rows: 10 }, keep: { at: at(13.9), rows: 10 }, newRows: 10 }).replaceKeep, false);
  assert.equal(planRotation({ now, daily: { at: at(1), rows: 10 }, keep: { at: at(14), rows: 10 }, newRows: 10 }).replaceKeep, true);
  assert.equal(planRotation({ now, daily: { at: at(1), rows: 10 }, keep: { at: 'junk', rows: 10 }, newRows: 10 }).replaceKeep, true);
});

test('rotation never lets an empty or much smaller copy replace a good one', () => {
  const now = Date.now(); const good = { at: new Date(now - DAY).toISOString(), rows: 1000 };
  assert.equal(planRotation({ now, daily: good, keep: good, newRows: 0 }).ok, false);
  assert.equal(planRotation({ now, daily: good, keep: good, newRows: 400 }).ok, false);
  assert.equal(planRotation({ now, daily: good, keep: good, newRows: 400, force: true }).ok, true);
  assert.equal(planRotation({ now, daily: good, keep: good, newRows: 900 }).ok, true);
});

// a database that answers "select to_jsonb(t) ..." for every table
function fakeDb(rowsPerTable, { failing = [] } = {}) {
  return { async query(sql) {
    const t = (/from public\.([a-z_]+)/.exec(sql) || [])[1];
    if (/order by id desc limit 1/.test(sql)) return { rows: [{ id: 7, hash: 'abc' }] };
    if (failing.includes(t)) { const e = new Error('permission denied for table ' + t); e.code = '42501'; throw e; }
    return { rows: Array.from({ length: rowsPerTable }, (_, i) => ({ data: { id: `${t}-${i}`, key: `${t}-${i}`, value: i } })) };
  } };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mp-bk-test-'));

test('backup job: writes daily + keep + index, keeps keep for 14 days, then replaces it', async () => {
  const key = newKey(); const d1 = tmp(); const d2 = tmp(); const d3 = tmp(); const d4 = tmp();
  const t0 = Date.parse('2026-12-01T03:00:00Z');
  const a = await runBackup({ db: fakeDb(5), key, outDir: d1, now: t0 });
  assert.equal(a.replacedKeep, true); assert.equal(a.rows, 5 * BACKUP_TABLES.length);
  const b = await runBackup({ db: fakeDb(5), key, prevDir: d1, outDir: d2, now: t0 + DAY });
  assert.equal(b.replacedKeep, false);
  const idx2 = JSON.parse(fs.readFileSync(path.join(d2, 'index.json'), 'utf8'));
  assert.equal(idx2.keep.at, new Date(t0).toISOString()); assert.equal(idx2.daily.at, new Date(t0 + DAY).toISOString());
  assert.deepEqual(fs.readFileSync(path.join(d2, 'keep.bkp')), fs.readFileSync(path.join(d1, 'keep.bkp')));            // the old long-term file is carried over
  const c = await runBackup({ db: fakeDb(6), key, prevDir: d2, outDir: d3, now: t0 + 14 * DAY });
  assert.equal(c.replacedKeep, true);
  const idx3 = JSON.parse(fs.readFileSync(path.join(d3, 'index.json'), 'utf8'));
  assert.equal(idx3.keep.at, idx3.daily.at);
  const opened = await decryptBackup(fs.readFileSync(path.join(d3, 'keep.bkp')), key);
  assert.equal(opened.tables.machines.length, 6); assert.deepEqual(opened.source.audit_head, { id: 7, hash: 'abc' });
  // a failing run (too few rows) leaves the previous files alone
  await assert.rejects(runBackup({ db: fakeDb(1), key, prevDir: d3, outDir: d4, now: t0 + 15 * DAY }), /för lite/);
  assert.ok(!fs.existsSync(path.join(d4, 'daily.bkp')));
});

test('backup job: an unreadable core table fails loudly, an optional one is skipped and noted', async () => {
  const key = newKey();
  await assert.rejects(runBackup({ db: fakeDb(2, { failing: ['machines'] }), key, outDir: tmp() }), /Kunde inte läsa tabellen machines/);
  const r = await runBackup({ db: fakeDb(2, { failing: ['messages'] }), key, outDir: tmp() });
  assert.deepEqual(r.skipped, ['messages']);
});

test('request signing matches the example in the AWS documentation', () => {
  const r = sign({ method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', headers: { range: 'bytes=0-9' }, payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    region: 'us-east-1', keyId: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', date: new Date('2013-05-24T00:00:00Z') });
  assert.equal(r.signature, 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

test('bucket round trip through the S3 client (fake server): upload replaces, pull fetches', async () => {
  const store = new Map(); const seen = [];
  const fetchImpl = async (url, { method, headers, body }) => {
    const p = decodeURIComponent(new URL(url).pathname); seen.push({ method, p, auth: headers.authorization });
    if (method === 'PUT') { store.set(p, Buffer.from(body)); return new Response(null, { status: 200 }); }
    if (method === 'GET') return store.has(p) ? new Response(store.get(p)) : new Response(null, { status: 404 });
    store.delete(p); return new Response(null, { status: 204 });
  };
  const s3 = s3Client({ endpoint: 'https://s3.example-provider.test', region: 'eu-central-003', bucket: 'bk', keyId: 'id', secret: 'secret', prefix: 'maskinpark', fetchImpl });
  assert.equal(await pull(s3, tmp()), false);                                                         // first run: nothing there
  const key = newKey(); const out = tmp();
  const r = await runBackup({ db: fakeDb(4), key, outDir: out });
  await push(s3, out, { keepChanged: r.replacedKeep });
  assert.deepEqual([...store.keys()].sort(), ['/bk/maskinpark/daily.bkp', '/bk/maskinpark/index.json', '/bk/maskinpark/keep.bkp']);
  assert.ok(seen.every((x) => /^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/eu-central-003\/s3\/aws4_request, SignedHeaders=.*host.*, Signature=[0-9a-f]{64}$/.test(x.auth)));
  const prev = tmp(); assert.equal(await pull(s3, prev), true);
  const r2 = await runBackup({ db: fakeDb(4), key, prevDir: prev, outDir: tmp(), now: Date.now() + DAY });
  assert.equal(r2.replacedKeep, false);
  assert.throws(() => s3Client({ endpoint: '', bucket: 'x', keyId: 'a', secret: 'b' }), /ofullständiga/);
});

test('emergency data: a backup becomes the local backend shape and only active staff can be chosen', async () => {
  const obj = { ...sample(), tables: {
    profiles: [{ id: 'u1', email: 'a@x.se', display_name: 'Anna', role: 'admin', active: true }, { id: 'u2', email: 'b@x.se', display_name: 'Bo', role: 'mechanic', active: false }, { id: 'u3', email: 'c@x.se', display_name: '', role: 'pending', active: true }],
    settings: [{ key: 'contact_name', value: 'Kontakt' }], machines: [{ id: 'm1', number: 'IC325-1' }], machine_models: [{ code: 'IC325', name: 'x', manual_path: 'secret/path' }],
  } };
  const d = backupToLocal(obj);
  assert.equal(d.machines.length, 1); assert.equal(d.settings.contact_name, 'Kontakt'); assert.equal(d.models[0].manual_path, null);
  assert.ok(d.users.every((u) => u.password === null));
  assert.deepEqual(staffOf(d).map((u) => u.id), ['u1']);
  assert.deepEqual(backupToLocal({}).machines, []);
});

test('the database store (Nhost) keeps one row per file name: writing replaces', async () => {
  const { pgStore } = await import('../lib/backup-store.mjs');
  const rows = new Map(); const sqls = [];
  const db = { async query(sql, p) {
    sqls.push(sql);
    if (/^insert into backup\.files/.test(sql)) { rows.set(p[0], p[1]); return { rows: [] }; }
    if (/^select data/.test(sql)) return { rows: rows.has(p[0]) ? [{ data: rows.get(p[0]) }] : [] };
    if (/^delete/.test(sql)) { rows.delete(p[0]); return { rows: [] }; }
    return { rows: [] };
  } };
  const st = pgStore(db);
  assert.equal(await st.get('daily.bkp'), null);
  await st.put('daily.bkp', Buffer.from('one')); await st.put('daily.bkp', Buffer.from('two'));
  assert.equal((await st.get('daily.bkp')).toString(), 'two'); assert.equal(rows.size, 1);
  assert.ok(sqls.filter((s) => /create schema/.test(s)).length === 1);                             // the table is created once
  const out = tmp(); const key = newKey();
  const r = await runBackup({ db: fakeDb(3), key, outDir: out });
  await push(st, out, { keepChanged: r.replacedKeep });
  const dir = tmp(); assert.equal(await pull(st, dir), true);
  assert.equal(rowCount(await decryptBackup(fs.readFileSync(path.join(dir, 'keep.bkp')), key)), 3 * BACKUP_TABLES.length);
});
