import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { dbConfig } from '../lib/db-connect.mjs';

const supa = 'postgresql://mirror_reader.abc:p%40ss@aws-0-eu-central-1.pooler.supabase.com:5432/postgres';
const nhost = 'postgres://postgres:secret@abc.db.eu-central-1.nhost.run:5432/abc';

test('database connections check the certificate, with Supabase\'s own authority for Supabase hosts', () => {
  const a = dbConfig(supa, {});
  assert.equal(a.connectionString, supa); assert.equal(a.ssl.rejectUnauthorized, true);
  const ca = new crypto.X509Certificate(a.ssl.ca);
  assert.match(ca.subject, /Supabase Root 2021 CA/); assert.ok(new Date(ca.validTo) > new Date(), 'the pinned certificate has expired');
  assert.equal(dbConfig(supa.replace('.supabase.com', '.supabase.co'), {}).ssl.ca, a.ssl.ca);
  assert.deepEqual(dbConfig(nhost, {}).ssl, { rejectUnauthorized: true });                       // the authorities Node trusts
  assert.equal(dbConfig(nhost, { DB_CA_CERT: 'X' }).ssl.ca, 'X');
  assert.equal(dbConfig(supa.replace('supabase.com', 'supabase.com.evil.example'), {}).ssl.ca, undefined);
});
test('the address cannot switch the certificate check off', () => {
  for (const q of ['?sslmode=disable', '?sslmode=no-verify', '?sslmode=require&connect_timeout=5', '?ssl=false', '?connect_timeout=5&sslrootcert=%2Fx']) {
    const c = dbConfig(nhost + q, {});
    assert.doesNotMatch(c.connectionString, /ssl/i, q); assert.equal(c.ssl.rejectUnauthorized, true);
    assert.equal(c.connectionString.includes('connect_timeout=5'), q.includes('connect_timeout'), q);
  }
});
test('no job connects without the check', () => {
  for (const f of fs.readdirSync(new URL('..', import.meta.url)).filter((n) => n.endsWith('.mjs'))) {
    const s = fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    assert.doesNotMatch(s, /rejectUnauthorized: false/, f);
    for (const m of s.match(/new pg\.Client\([^;]*;/g) || []) assert.match(m, /dbConfig\(/, f);
  }
});
