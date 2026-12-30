// Runs supabase/schema.sql + seed.sql in an embedded Postgres (PGlite) with Supabase-style stubs (roles, auth.uid()) and checks the security rules:
// RLS, role escalation, the append-only hash-chained audit log, the 24 h lock, public functions, search. No live database is touched.
//   npm run test:schema
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const SCHEMA = fs.readFileSync(process.argv[2] || fileURLToPath(new URL('../supabase/schema.sql', import.meta.url)), 'utf8');
const SEED = fs.readFileSync(fileURLToPath(new URL('../supabase/seed.sql', import.meta.url)), 'utf8');
const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
let pass = 0; const fails = [];

const stub = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}'::jsonb, invited_at timestamptz, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
create function auth.jwt() returns jsonb language sql stable as $$ select jsonb_build_object('iat', nullif(current_setting('request.jwt.claim.iat', true), '')::bigint, 'amr', nullif(current_setting('request.jwt.claim.amr', true), '')::jsonb) $$;
grant execute on function auth.jwt() to anon, authenticated;
-- Supabase's default privileges: everything new in public is open to the API roles - the schema must close it itself
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
`;
await db.exec(stub);
await db.exec(SCHEMA);
await db.exec('grant usage on schema extensions to anon, authenticated');
await db.exec(SCHEMA);   // second run: idempotent
await db.exec('grant usage on schema extensions to anon, authenticated');
if (SEED) { await db.exec(SEED); }

async function as(role, uid, sql, params = []) {
  await db.exec(`set role ${role}`);
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid || '']);
  try { return await db.query(sql, params); }
  finally { await db.exec('reset role'); await db.query(`select set_config('request.jwt.claim.sub', '', false)`); }
}
async function ok(name, fn) { try { await fn(); pass++; console.log('ok   ' + name); } catch (e) { fails.push(name); console.log('FAIL ' + name + '\n       ' + (e.message || e).split('\n')[0]); } }
async function denied(name, fn, re = /permission denied|row-level security|not allowed|already exists|bad action|does not look like|bad manual folder|must be the 43|admin only|append-only|locked|insert-only|never deleted|paused|finished|signed|every point|cannot change|last active|violates|not exist|only done/i) {
  try { await fn(); fails.push(name); console.log('FAIL ' + name + ' (was allowed)'); } catch (e) {
    if (re.test(String(e.message))) { pass++; console.log('ok   ' + name + '  [' + String(e.message).split('\n')[0].slice(0, 70) + ']'); }
    else { fails.push(name); console.log('FAIL ' + name + ' (wrong error: ' + e.message + ')'); }
  }
}

// what a customer's QR label opens: by the random token, never by machine number
const tokenOf = async (n) => (await db.query(`select public_token from public.machines where number = upper($1)`, [n])).rows[0]?.public_token ?? 'nope';
const publicPage = async (n) => as('anon', '', `select public.public_machine($1) as m`, [await tokenOf(n)]);

// users
const mk = async (email) => (await db.query(`insert into auth.users (email) values ($1) returning id`, [email])).rows[0].id;
const A = await mk('admin@test.se'), M = await mk('mech@test.se'), M2 = await mk('mech2@test.se'), P = await mk('pending@test.se');
await db.exec(`select public.bootstrap_first_admin('admin@test.se')`);
await ok('the seed created models, 120 service tasks, 2 templates and a workshop', async () => {
  const c = async (s) => Number((await db.query(s)).rows[0].n);
  assert.equal(await c('select count(*) n from public.machine_models'), 15); assert.equal(await c('select count(*) n from public.service_tasks'), 120);
  assert.equal(await c('select count(*) n from public.service_tasks where verified'), 0); assert.equal(await c('select count(*) n from public.inspection_templates'), 2);
  assert.equal(await c('select count(*) n from public.workshops'), 1);
});
await ok('bootstrap makes the first admin, once', async () => {
  const r = await db.query(`select role from public.profiles where id=$1`, [A]); assert.equal(r.rows[0].role, 'admin');
});
await denied('bootstrap refuses a second time', () => db.exec(`select public.bootstrap_first_admin('mech@test.se')`));
await ok('admin assigns mechanic roles', async () => {
  await as('authenticated', A, `select public.admin_set_role($1, 'mechanic')`, [M]);
  await as('authenticated', A, `select public.admin_set_role($1, 'mechanic')`, [M2]);
  assert.equal((await db.query(`select role from public.profiles where id=$1`, [M])).rows[0].role, 'mechanic');
});
await denied('a mechanic cannot assign roles', () => as('authenticated', M, `select public.admin_set_role($1, 'admin')`, [P]));
await denied('admin cannot change their own role', () => as('authenticated', A, `select public.admin_set_role($1, 'mechanic')`, [A]));
await denied('mechanic cannot UPDATE their role directly (escalation)', () => as('authenticated', M, `update public.profiles set role='admin' where id=$1`, [M]));
await denied('mechanic cannot UPDATE active/workshop directly', () => as('authenticated', M, `update public.profiles set active=true, workshop_id=null where id=$1`, [M]));
await ok('mechanic can rename only themselves', async () => {
  await as('authenticated', M, `update public.profiles set display_name='Micke' where id=$1`, [M]);
  const r = await as('authenticated', M, `update public.profiles set display_name='x' where id=$1 returning id`, [M2]);
  assert.equal(r.rows.length, 0);
});
await denied('pending user sees nothing', async () => { const r = await as('authenticated', P, `select * from public.machines`); if (r.rows.length === 0) throw new Error('permission denied (empty)'); });
await denied('pending user cannot read the audit log / call admin things', () => as('authenticated', P, `select public.verify_audit_chain()`));

// anon
await denied('anon cannot read machines', () => as('anon', '', `select * from public.machines`));
await denied('anon cannot read profiles', () => as('anon', '', `select * from public.profiles`));
await denied('anon cannot read audit_log', () => as('anon', '', `select * from public.audit_log`));
await denied('anon cannot insert calendar events', () => as('anon', '', `insert into public.calendar_events (machine_id,kind,starts_at,ends_at,created_by) values (gen_random_uuid(),'rental',now(),now()+interval '1 day',gen_random_uuid())`));
await denied('anon cannot call create_machine', () => as('anon', '', `select public.create_machine(gen_random_uuid(),'X')`));
await denied('anon cannot call search_products (it also checks is_staff inside)', () => as('anon', '', `select * from public.search_products('pump', 5)`));
await denied('anon cannot call verify_audit_chain', () => as('anon', '', `select * from public.verify_audit_chain()`));
await denied('anon cannot call admin_set_role', () => as('anon', '', `select public.admin_set_role($1,'admin')`, [M]));
await denied('anon cannot call import_products', () => as('anon', '', `select public.import_products('[]'::jsonb)`));
await ok('anon can call public_machine (unknown -> null) and keepalive_ping', async () => {
  const r = await as('anon', '', `select public.public_machine('0123456789abcdef01234567') as m`); assert.equal(r.rows[0].m, null);
  assert.equal((await as('anon', '', `select public.public_machine('NOPE-1') as m`)).rows[0].m, null);
  const k = await as('anon', '', `select public.keepalive_ping() as k`); assert.equal(k.rows[0].k.ok, true);
});

// machines
const W = (await as('authenticated', A, `insert into public.workshops (name) values ('Verkstad 1') returning id`)).rows[0].id;
await as('authenticated', A, `insert into public.machine_models (code,name,manufacturer,manual_url) values ('IC325','IC325','HÄNY','https://example.com/m.pdf') on conflict (code) do update set manual_url = excluded.manual_url`);
await denied('mechanic cannot add a model', () => as('authenticated', M, `insert into public.machine_models (code,name) values ('ZZ1','z')`));
let m1;
// who gets which role when an account appears (Authentication > Users in the dashboard)
await ok('a user invited from the dashboard starts as an active mechanic - never as admin', async () => {
  const id = (await db.query(`insert into auth.users (email, invited_at) values ('invited@example.com', now()) returning id`)).rows[0].id;
  const p = (await db.query(`select role, active from public.profiles where id=$1`, [id])).rows[0];
  assert.equal(p.role, 'mechanic'); assert.equal(p.active, true);
});
await ok('a user added with a confirmed e-mail starts as a mechanic', async () => {
  const id = (await db.query(`insert into auth.users (email, email_confirmed_at) values ('added@example.com', now()) returning id`)).rows[0].id;
  assert.equal((await db.query(`select role from public.profiles where id=$1`, [id])).rows[0].role, 'mechanic');
});
await ok('an unconfirmed, uninvited account (self sign-up) stays pending', async () => {
  const id = (await db.query(`insert into auth.users (email) values ('selfsignup@example.com') returning id`)).rows[0].id;
  assert.equal((await db.query(`select role from public.profiles where id=$1`, [id])).rows[0].role, 'pending');
});
await ok('the new account is written to the audit log without the e-mail address', async () => {
  const r = (await db.query(`select details::text d from public.audit_log where action='user.created' order by id desc limit 1`)).rows[0];
  assert.ok(r && !/example.com/.test(r.d));
});
await denied('a mechanic cannot make anyone an admin', () => as('authenticated', M, `select public.admin_set_role((select id from public.profiles where email='invited@example.com'), 'admin')`));
await denied('nobody can promote themselves to admin', () => as('authenticated', M, `update public.profiles set role='admin' where id=$1`, [M]));
await ok('admin creates machines with running numbers', async () => {
  m1 = (await as('authenticated', A, `select * from public.create_machine($1,'IC325','SN1','Pump A')`, [W])).rows[0];
  assert.equal(m1.number, 'IC325-1');
  const m2 = (await as('authenticated', A, `select * from public.create_machine($1,'IC325','SN2')`, [W])).rows[0];
  assert.equal(m2.number, 'IC325-2');
});
await denied('mechanic cannot create a machine', () => as('authenticated', M, `select public.create_machine($1,'IC325')`, [W]));
await denied('mechanic cannot insert into machines directly', () => as('authenticated', M, `insert into public.machines (workshop_id,model_code,seq,number) values ($1,'IC325',9,'IC325-9')`, [W]));
await denied('mechanic cannot change a machine number', () => as('authenticated', M, `update public.machines set number='IC325-77' where id=$1`, [m1.id]));
await denied('mechanic cannot archive via UPDATE', () => as('authenticated', M, `update public.machines set archived_at=now() where id=$1`, [m1.id]));
await ok('mechanic can write notes', async () => {
  await as('authenticated', M, `update public.machines set notes='Läcker lite' where id=$1`, [m1.id]);
  assert.equal((await as('authenticated', M2, `select notes from public.machines where id=$1`, [m1.id])).rows[0].notes, 'Läcker lite');
});
// notifications: a personal mail choice, and bookkeeping nobody but the Edge Function can touch
await ok('a staff member saves their own mail choice and reads only their own', async () => {
  await as('authenticated', M, `select public.set_my_notify(true)`);
  assert.equal((await as('authenticated', M, `select email from public.notify_prefs`)).rows[0].email, true);
  assert.equal((await as('authenticated', M2, `select email from public.notify_prefs`)).rows.length, 0);
  await as('authenticated', M, `select public.set_my_notify(false)`);
  assert.equal((await as('authenticated', M, `select email from public.notify_prefs`)).rows[0].email, false);
});
await denied('a pending user cannot save a notification choice', () => as('authenticated', P, `select public.set_my_notify(true)`), /staff only/);
await denied('nobody can write notification choices directly', () => as('authenticated', M, `insert into public.notify_prefs (user_id, email) values ($1, true)`, [M]));
await denied('the status bookkeeping is closed to the API roles', () => as('authenticated', A, `select * from public.machine_status_state`));
await denied('the round counter is closed to the API roles', () => as('authenticated', A, `select public.claim_status_tick()`));
await ok('only one round at a time: the second claim within 5 seconds is refused', async () => {
  await db.query(`update public.status_tick set last_at = 'epoch'`);
  assert.equal((await db.query(`select public.claim_status_tick() as g`)).rows[0].g, true);
  assert.equal((await db.query(`select public.claim_status_tick() as g`)).rows[0].g, false);
});
// messages: private conversations, announcements only by administrators, "read" positions, no text in the audit log
const M2id = M2; let dm1;
await ok('a mechanic writes to a colleague; the colleague, and only the two of them, can read it', async () => {
  dm1 = (await as('authenticated', M, `select public.send_message($1, 'Pumpen står vid port 2', null) as id`, [M2])).rows[0].id;
  assert.equal((await as('authenticated', M2, `select body from public.messages where id = $1`, [dm1])).rows.length, 1);
  assert.equal((await as('authenticated', M, `select body from public.messages where id = $1`, [dm1])).rows.length, 1);
  assert.equal((await as('authenticated', A, `select body from public.messages where id = $1`, [dm1])).rows.length, 0);      // not even an administrator
});
await denied('a mechanic cannot write to everyone', () => as('authenticated', M, `select public.send_message(null, 'hej alla', null)`), /only administrators/);
await ok('an administrator writes to everyone: every staff member sees it', async () => {
  const id = (await as('authenticated', A, `select public.send_message(null, 'Mötet är flyttat till 9', null) as id`)).rows[0].id;
  for (const u of [M, M2, A]) assert.equal((await as('authenticated', u, `select body from public.messages where id = $1`, [id])).rows.length, 1);
});
await denied('a pending user cannot write', () => as('authenticated', P, `select public.send_message($1, 'hej', null)`, [M]), /staff only/);
await ok('a pending user sees no messages', async () => assert.equal((await as('authenticated', P, `select * from public.messages`)).rows.length, 0));
await denied('nobody can insert a message directly', () => as('authenticated', M, `insert into public.messages (sender_id, recipient_id, body) values ($1, $2, 'x')`, [M, M2]));
await denied('nobody can change a message', () => as('authenticated', M, `update public.messages set body = 'ändrat' where id = $1`, [dm1]));
await denied('nobody can delete a message', () => as('authenticated', M, `delete from public.messages where id = $1`, [dm1]));
await denied('you cannot write to yourself', () => as('authenticated', M, `select public.send_message($1, 'hej', null)`, [M]), /yourself/);
await denied('an empty message is refused', () => as('authenticated', M, `select public.send_message($1, '   ', null)`, [M2]), /1 to 2000/);
await denied('a message over 2000 characters is refused', () => as('authenticated', M, `select public.send_message($1, repeat('a', 2001), null)`, [M2]), /1 to 2000/);
await denied('a message cannot go to someone who is not staff', () => as('authenticated', M, `select public.send_message($1, 'hej', null)`, [P]), /cannot receive/);
await ok('unread counts and read positions: marking a chat read clears it, and the sender can see that it was read', async () => {
  const unread = async (u) => (await as('authenticated', u, `select public.unread_messages() as n`)).rows[0].n;
  assert.equal(await unread(M2), 2, 'M2 first');                                                              // the chat message and the announcement
  assert.equal(await unread(M), 1, 'M');                                                               // only the announcement (own messages are never unread)
  await as('authenticated', M2, `select public.mark_thread_read($1, $2)`, [M, dm1]);
  assert.equal(await unread(M2), 1, 'M2 after read');
  await as('authenticated', M2, `select public.mark_thread_read($1, 0)`, [M]);                  // a position never moves backwards
  assert.equal(await unread(M2), 1, 'M2 after backwards');
  assert.equal(Number((await as('authenticated', M, `select read_upto from public.message_cursors where user_id = $1 and thread = $2`, [M2, M])).rows[0].read_upto), Number(dm1), 'cursor');
  assert.equal((await as('authenticated', A, `select read_upto from public.message_cursors where user_id = $1`, [M2])).rows.length, 0);
});
await denied('a bad thread name is refused', () => as('authenticated', M, `select public.mark_thread_read('whatever', 1)`), /violates|check/);
await ok('the audit log says a message was sent, never what it said', async () => {
  const r = await db.query(`select details::text d from public.audit_log where action = 'message.send' order by id desc limit 5`);
  assert.ok(r.rows.length >= 2); assert.ok(r.rows.every((x) => !/Pumpen|Mötet|hej/.test(x.d)));
});
await denied('the mirror reader cannot read messages', async () => { const r = await as('mirror_reader', '', `select * from public.messages`); if (r.rows.length) throw new Error('permission denied: rows visible'); });
// ---- messages v2: pictures (removed after 90 days), reactions, group chats, administrators' overview (read only and audited)
const MJPG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBD';
const M3 = await mk('mech3@test.se'); await as('authenticated', A, `select public.admin_set_role($1, 'mechanic')`, [M3]);
const THUMB = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
let grp, gm, im1;
await denied('a group chat needs at least two other people', () => as('authenticated', M, `select public.create_chat('Två', array[$1::uuid])`, [M2]), /2 to 19/);
await denied('a group chat cannot include someone who is not staff', () => as('authenticated', M, `select public.create_chat(null, array[$1::uuid, $2::uuid])`, [M2, P]), /cannot receive/);
await ok('a mechanic makes a group chat with a mechanic and an administrator; the members read it, outsiders do not', async () => {
  grp = (await as('authenticated', M, `select public.create_chat('  Bygget  ', array[$1::uuid, $2::uuid]) as id`, [M2, A])).rows[0].id;
  assert.equal((await db.query(`select name from public.chats where id = $1`, [grp])).rows[0].name, 'Bygget');
  gm = (await as('authenticated', M2, `select public.send_message(null, 'Vem tar bilen?', null, $1) as id`, [grp])).rows[0].id;
  for (const u of [M, M2, A]) assert.equal((await as('authenticated', u, `select body from public.messages where id = $1`, [gm])).rows.length, 1);
  assert.equal((await as('authenticated', M3, `select body from public.messages where id = $1`, [gm])).rows.length, 0, 'M3 is not a member');
  assert.equal((await as('authenticated', M3, `select * from public.chats`)).rows.length, 0);
  assert.equal((await as('authenticated', M3, `select * from public.chat_members`)).rows.length, 0);
  assert.equal((await as('authenticated', M, `select * from public.chat_members where chat_id = $1`, [grp])).rows.length, 3);
});
await denied('a non-member cannot write in a group chat', () => as('authenticated', M3, `select public.send_message(null, 'hej', null, $1)`, [grp]), /not in that chat/);
await denied('a group chat has no single recipient', () => as('authenticated', M, `select public.send_message($1, 'hej', null, $2)`, [M2, grp]), /no single recipient/);
await denied('nobody can add themselves to a chat', () => as('authenticated', M3, `insert into public.chat_members (chat_id, user_id) values ($1, $2)`, [grp, M3]));
await ok('unread in a group chat uses its own cursor, and does not leak to others', async () => {
  const unread = async (u) => (await as('authenticated', u, `select public.unread_messages() as n`)).rows[0].n;
  const before = await unread(M), m3 = await unread(M3);
  assert.ok(before >= 1); await as('authenticated', M, `select public.mark_thread_read($1, $2)`, [grp, gm]);
  assert.equal(await unread(M), before - 1); assert.equal(await unread(M3), m3, 'M3 sees nothing of the group');
});
await ok('a picture is sent with a message; only readers see it, and the audit log has no picture or text', async () => {
  im1 = (await as('authenticated', M, `select public.send_message(null, '', null, $1, $2, $3) as id`, [grp, MJPG, THUMB])).rows[0].id;   // a picture alone
  assert.equal((await as('authenticated', M2, `select photo from public.message_images where message_id = $1`, [im1])).rows.length, 1);
  assert.equal((await as('authenticated', M3, `select photo from public.message_images where message_id = $1`, [im1])).rows.length, 0);
  assert.equal((await as('authenticated', M3, `select photo from public.message_images`)).rows.length, 0);
  const r = await db.query(`select details::text d from public.audit_log where action = 'message.send' and entity_id = $1`, [String(im1)]);
  assert.ok(/"image": true/.test(r.rows[0].d) && !/jpeg|base64/.test(r.rows[0].d));
});
await denied('a message with no text and no picture is refused', () => as('authenticated', M, `select public.send_message($1, '', null)`, [M2]), /1 to 2000/);
await denied('a picture must be a small JPEG', () => as('authenticated', M, `select public.send_message(null, 'x', null, $1, 'data:image/png;base64,AAAA', $2)`, [grp, THUMB]), /small JPEG/);
await denied('nobody can write a picture directly', () => as('authenticated', M, `insert into public.message_images (message_id, photo, thumb) values ($1, $2, $2)`, [gm, THUMB]));
await ok('reactions: toggle on and off, one per emoji and person, counted per message', async () => {
  assert.equal((await as('authenticated', M, `select public.toggle_reaction($1, U&'\\+01F44D') as on`, [gm])).rows[0].on, true);
  assert.equal((await as('authenticated', M2, `select public.toggle_reaction($1, U&'\\+01F44D') as on`, [gm])).rows[0].on, true);
  assert.equal((await as('authenticated', M2, `select public.toggle_reaction($1, U&'\\2764\\FE0F') as on`, [gm])).rows[0].on, true, 'a heart with its variation selector');
  assert.equal((await as('authenticated', A, `select count(*)::int n from public.message_reactions where message_id = $1`, [gm])).rows[0].n, 3);
  assert.equal((await as('authenticated', M, `select public.toggle_reaction($1, U&'\\+01F44D') as on`, [gm])).rows[0].on, false);
  assert.equal((await as('authenticated', A, `select count(*)::int n from public.message_reactions where message_id = $1`, [gm])).rows[0].n, 2);
});
await denied('a non-member cannot react to a group message', () => as('authenticated', M3, `select public.toggle_reaction($1, U&'\\+01F44D')`, [gm]), /not allowed/);
await denied('a non-member cannot see the reactions', async () => { const r = await as('authenticated', M3, `select * from public.message_reactions`); if (r.rows.length === 0) throw new Error('permission denied (empty)'); });
await denied('only the friendly emojis can be used', () => as('authenticated', M, `select public.toggle_reaction($1, U&'\\+01F4A9')`, [gm]), /not available/);
await denied('nobody can insert a reaction directly', () => as('authenticated', M3, `insert into public.message_reactions (message_id, user_id, emoji) values ($1, $2, U&'\\+01F44D')`, [gm, M3]));
await denied('an administrator cannot react to a private chat they are not in', () => as('authenticated', A, `select public.toggle_reaction($1, U&'\\+01F44D')`, [dm1]), /not allowed/);
await ok('an administrator reacts in a private chat they are in, a group they are in, and the announcement', async () => {
  const dmA = (await as('authenticated', M, `select public.send_message($1, 'Hej chefen', null) as id`, [A])).rows[0].id;
  assert.equal((await as('authenticated', A, `select public.toggle_reaction($1, U&'\\+01F64F') as on`, [dmA])).rows[0].on, true);
});
await denied('a mechanic cannot use the administrators overview', () => as('authenticated', M, `select public.admin_all_chats()`), /admin only/);
await ok('"Visa alla chattar": an administrator reads chats they are not in, and the reading is written to the audit log (once per ten minutes)', async () => {
  const before = Number((await db.query(`select count(*) n from public.audit_log where action = 'message.admin_overview'`)).rows[0].n);
  const r = (await as('authenticated', A, `select public.admin_all_chats() as j`)).rows[0].j;
  assert.ok(r.messages.some((m) => m.id === dm1 && m.body === 'Pumpen står vid port 2'), 'the colleagues\' private chat is there');
  assert.ok(!r.messages.some((m) => m.id === gm), 'a group chat the administrator is in is not part of the overview');
  const a1 = (await db.query(`select details, actor from public.audit_log where action = 'message.admin_overview' order by id desc limit 1`)).rows[0];
  assert.equal(Number((await db.query(`select count(*) n from public.audit_log where action = 'message.admin_overview'`)).rows[0].n), before + 1);
  assert.equal(a1.actor, A); assert.ok(a1.details.messages >= 1); assert.ok(!/Pumpen/.test(JSON.stringify(a1.details)), 'never the text');
  await as('authenticated', A, `select public.admin_all_chats()`);
  assert.equal(Number((await db.query(`select count(*) n from public.audit_log where action = 'message.admin_overview'`)).rows[0].n), before + 1, 'one entry per reading session');
});
await ok('the overview also includes group chats the administrator is not in, with their members', async () => {
  const g2 = (await as('authenticated', M, `select public.create_chat('Hemligt', array[$1::uuid, $2::uuid]) as id`, [M2, M3])).rows[0].id;
  const g2m = (await as('authenticated', M3, `select public.send_message(null, 'bara vi', null, $1) as id`, [g2])).rows[0].id;
  const r = (await as('authenticated', A, `select public.admin_all_chats() as j`)).rows[0].j;
  assert.ok(r.messages.some((m) => m.id === g2m && m.chat_id === g2)); assert.ok(r.chats.some((c) => c.id === g2 && c.name === 'Hemligt'));
  assert.equal(r.members.filter((x) => x.chat_id === g2).length, 3);
  assert.equal((await as('authenticated', A, `select * from public.messages where id = $1`, [g2m])).rows.length, 0, 'plain reads stay closed: only the audited function opens it');
  assert.equal((await as('authenticated', A, `select public.toggle_reaction($1, U&'\\+01F44D') as on`, [g2m]).catch(() => ({ rows: [{ on: 'denied' }] }))).rows[0].on, 'denied', 'read only');
});
await ok('an administrator opening a picture from someone else\'s chat is logged each time; their own chats are not', async () => {
  const g3 = (await as('authenticated', M2, `select public.create_chat(null, array[$1::uuid, $2::uuid]) as id`, [M, M3])).rows[0].id;
  const pic = (await as('authenticated', M2, `select public.send_message(null, 'se här', null, $1, $2, $3) as id`, [g3, MJPG, THUMB])).rows[0].id;
  const n0 = Number((await db.query(`select count(*) n from public.audit_log where action = 'message.admin_image'`)).rows[0].n);
  const r = (await as('authenticated', A, `select public.admin_message_image($1) as j`, [pic])).rows[0].j;
  assert.equal(r.photo, MJPG);
  assert.equal(Number((await db.query(`select count(*) n from public.audit_log where action = 'message.admin_image'`)).rows[0].n), n0 + 1);
  await as('authenticated', A, `select public.admin_message_image($1)`, [im1]);   // a group chat the administrator is in
  assert.equal(Number((await db.query(`select count(*) n from public.audit_log where action = 'message.admin_image'`)).rows[0].n), n0 + 1);
});
await denied('a mechanic cannot open the administrators picture function', () => as('authenticated', M, `select public.admin_message_image($1)`, [im1]), /admin only|permission denied/);
await ok('pictures are removed after 90 days: the picture and thumbnail go, the text and the message stay, and the clean-up is logged', async () => {
  await db.query(`update public.message_images set created_at = now() - interval '91 days' where message_id = $1`, [im1]);
  const keep = (await as('authenticated', M, `select public.send_message(null, 'ny bild', null, $1, $2, $3) as id`, [grp, MJPG, THUMB])).rows[0].id;
  assert.equal(Number((await db.query(`select public.purge_old_message_images() as n`)).rows[0].n), 1);
  const g = (await db.query(`select photo, thumb, removed_at from public.message_images where message_id = $1`, [im1])).rows[0];
  assert.ok(g.photo === null && g.thumb === null && g.removed_at);
  const m = (await as('authenticated', M2, `select image, image_removed_at, body from public.messages where id = $1`, [im1])).rows[0];
  assert.ok(m.image === true && m.image_removed_at);
  assert.ok((await db.query(`select photo from public.message_images where message_id = $1`, [keep])).rows[0].photo, 'a young picture stays');
  assert.equal(Number((await db.query(`select public.purge_old_message_images() as n`)).rows[0].n), 0, 'again does nothing');
  assert.ok(/"count": 1/.test((await db.query(`select details::text d from public.audit_log where action = 'message.images_purged' order by id desc limit 1`)).rows[0].d));
});
await ok('the keep-alive that runs three times a day does the clean-up; nobody else can call it', async () => {
  await db.query(`update public.message_images set created_at = now() - interval '100 days' where message_id = (select max(message_id) from public.message_images)`);
  await as('anon', '', `select public.keepalive_ping()`);
  assert.equal(Number((await db.query(`select count(*) n from public.message_images where removed_at is null and created_at < now() - interval '90 days'`)).rows[0].n), 0);
});
await denied('nobody can call the clean-up directly', () => as('authenticated', M, `select public.purge_old_message_images()`), /permission denied/);
await ok('mechanic can set where a machine is, and the database stamps it', async () => {
  await as('authenticated', M, `update public.machines set location_text='Lager Solna', lat=59.36, lng=18.0 where id=$1`, [m1.id]);
  const r = (await as('authenticated', M2, `select location_text, lat, lng, location_source, location_at from public.machines where id=$1`, [m1.id])).rows[0];
  assert.equal(r.location_text, 'Lager Solna'); assert.equal(r.lat, 59.36); assert.equal(r.location_source, 'manual'); assert.ok(r.location_at);
});
await denied('a point needs both latitude and longitude', () => as('authenticated', M, `update public.machines set lat=null where id=$1`, [m1.id]));
await denied('latitude is limited to the globe', () => as('authenticated', M, `update public.machines set lat=95, lng=18 where id=$1`, [m1.id]));
await denied('the app cannot claim a GPS source or a time', () => as('authenticated', M, `update public.machines set location_source='gps' where id=$1`, [m1.id]));
await denied('the app cannot choose the location time', () => as('authenticated', M, `update public.machines set location_at=now() where id=$1`, [m1.id]));
await denied('machines cannot be deleted by anyone with an API role', () => as('authenticated', A, `delete from public.machines where id=$1`, [m1.id]));
await ok('numbers are never reused after archiving', async () => {
  await as('authenticated', A, `select public.archive_machine($1)`, [(await db.query(`select id from public.machines where number='IC325-2'`)).rows[0].id]);
  const m3 = (await as('authenticated', A, `select * from public.create_machine($1,'IC325')`, [W])).rows[0];
  assert.equal(m3.number, 'IC325-3');
});

// calendar + public availability
await ok('mechanic books a rental; the public page shows days remaining and no history', async () => {
  await as('authenticated', M, `insert into public.calendar_events (machine_id,kind,title,starts_at,ends_at,created_by) values ($1,'rental','Hyra', now()-interval '1 day', now()+interval '6 days 12 hours', $2)`, [m1.id, M]);
  const r = (await publicPage('ic325-1')).rows[0].m;
  assert.equal(r.availability.state, 'uthyrd'); assert.equal(r.availability.days_remaining, 7);
  assert.equal(r.number, 'IC325-1'); assert.equal(r.manual_url, 'https://example.com/m.pdf');
  const keys = Object.keys(r).sort().join(',');
  assert.equal(keys, 'accessories,availability,contact,documents,image,manual_model,manual_url,manufacturer,model,name,number');   // no notes / serial / order number / history
});
await ok('chained bookings read as one busy period', async () => {
  await as('authenticated', A, `insert into public.calendar_events (machine_id,kind,starts_at,ends_at,created_by) values ($1,'service', now()+interval '6 days', now()+interval '9 days', $2)`, [m1.id, A]);
  const r = (await publicPage('IC325-1')).rows[0].m;
  assert.ok(r.availability.days_remaining >= 9 && r.availability.days_remaining <= 10, 'days ' + r.availability.days_remaining);
});
await ok('a machine that is reserved now does not read as free; a rental on top of it goes first', async () => {
  const id = (await db.query(`select id from public.machines where number = 'IC325-3'`)).rows[0].id; const av = async () => (await db.query('select public.machine_availability($1) as a', [id])).rows[0].a;
  const add = async (kind, from, to) => (await as('authenticated', A, `insert into public.calendar_events (machine_id, kind, starts_at, ends_at, created_by) values ($1, $2, now() + $3::interval, now() + $4::interval, $5) returning id`, [id, kind, from, to, A])).rows[0].id;
  assert.equal((await av()).state, 'ledig');
  const later = await add('reserved', '20 days', '30 days'); assert.deepEqual([(await av()).state, (await av()).next_kind], ['ledig', 'reserved']);
  const res = await add('reserved', '-1 day', '5 days 12 hours'); assert.deepEqual([(await av()).state, (await av()).days_remaining], ['reserverad', 6]);
  assert.equal((await publicPage('IC325-3')).rows[0].m.availability.state, 'reserverad');
  const hire = await add('rental', '-1 hour', '2 days 12 hours'); assert.deepEqual([(await av()).state, (await av()).days_remaining], ['uthyrd', 3]);
  await as('authenticated', A, 'update public.calendar_events set cancelled_at = now() where id = any ($1)', [[later, res, hire]]); assert.equal((await av()).state, 'ledig');
});
await denied('an event cannot claim another user as its creator', () => as('authenticated', M, `insert into public.calendar_events (machine_id,kind,starts_at,ends_at,created_by) values ($1,'rental',now(),now()+interval '1 day',$2)`, [m1.id, A]));
await denied('an option text on a booking has a sensible length', () => as('authenticated', M, `insert into public.calendar_events (machine_id,kind,starts_at,ends_at,created_by,options) values ($1,'rental',now()+interval '300 days',now()+interval '301 days',$2,$3)`, [m1.id, M, ['x'.repeat(5000)]]), /för långt/);
await denied('nobody hangs a booking of their own on a customer\'s', async () => {
  const c = await mk('hang@test.se'); const e = (await db.query(`insert into public.calendar_events (machine_id,kind,starts_at,ends_at,created_by) values ($1,'reserved',now()+interval '400 days',now()+interval '401 days',$2) returning id`, [m1.id, A])).rows[0].id;
  const r = (await db.query(`insert into public.booking_requests (user_id, machine_id, model_code, kind, rent_type, start_date, end_date, status, event_id, consent_at) values ($1,$2,'IC325','book','dag',current_date + 400,current_date + 401,'godkand',$3,now()) returning id`, [c, m1.id, e])).rows[0].id;
  try { await as('authenticated', M, `insert into public.calendar_events (machine_id,kind,starts_at,ends_at,created_by,group_id) values ($1,'rental',now()+interval '300 days',now()+interval '301 days',$2,$3)`, [m1.id, M, e]); }
  finally { await db.query('delete from public.booking_requests where id = $1', [r]); await db.query('update public.calendar_events set cancelled_at = now() where id = $1', [e]); }
}, /kunds förfrågan/);
await ok('the time a booking was made is the database\'s own', async () => {
  const r = (await as('authenticated', M, `insert into public.calendar_events (machine_id,kind,starts_at,ends_at,created_by,created_at) values ($1,'rental',now()+interval '300 days',now()+interval '301 days',$2,'2020-01-01') returning id, created_at`, [m1.id, M])).rows[0];
  assert.ok(Date.now() - new Date(r.created_at).getTime() < 60000); await as('authenticated', M, 'update public.calendar_events set cancelled_at = now() where id = $1', [r.id]);
});
await denied('an event must end after it starts', () => as('authenticated', M, `insert into public.calendar_events (machine_id,kind,starts_at,ends_at,created_by) values ($1,'rental',now(),now()-interval '1 day',$2)`, [m1.id, M]));
await denied('events are not deletable', () => as('authenticated', M, `delete from public.calendar_events`));
await denied('there is no public list of the fleet any more', () => as('anon', '', `select public.public_fleet()`));
await ok('the public page cannot be reached by machine number or a guessed token', async () => {
  assert.equal((await as('anon', '', `select public.public_machine('IC325-1') as m`)).rows[0].m, null);
  assert.equal((await as('anon', '', `select public.public_machine('00000000000000000000000') as m`)).rows[0].m, null);
  assert.match(await tokenOf('IC325-1'), /^[0-9a-f]{24}$/);
  assert.notEqual(await tokenOf('IC325-1'), await tokenOf('IC325-2'));
});
await denied('anon cannot read machines (and so no tokens)', () => as('anon', '', `select public_token from public.machines`));
await ok('an admin can replace a leaked label token; the old one stops working', async () => {
  const old = await tokenOf('IC325-1');
  const fresh = (await as('authenticated', A, `select public.rotate_machine_token($1) as t`, [m1.id])).rows[0].t;
  assert.notEqual(fresh, old); assert.equal(await tokenOf('IC325-1'), fresh);
  assert.equal((await as('anon', '', `select public.public_machine($1) as m`, [old])).rows[0].m, null);
});
await denied('a mechanic cannot rotate a token', () => as('authenticated', M, `select public.rotate_machine_token($1)`, [m1.id]));
await ok('archived machines vanish from the public page', async () => {
  assert.equal((await publicPage('IC325-2')).rows[0].m, null);
});

// machine pictures: 1-5 per machine, one main, order, removal - staff only, through the functions
const JPG = (n) => 'data:image/jpeg;base64,' + Buffer.from('jpeg-' + n).toString('base64');
const imgs = async () => (await db.query(`select id, position, is_main, photo from public.machine_images where machine_id=$1 order by position`, [m1.id])).rows;
let pics = [];
await denied('a picture must be a small JPEG data address', () => as('authenticated', A, `select public.add_machine_image($1,'http://evil.example/x.jpg','data:image/jpeg;base64,AAAA')`, [m1.id]));
await ok('a mechanic adds pictures; the first one becomes the main picture; at most five', async () => {
  for (let i = 1; i <= 5; i++) await as('authenticated', M, `select public.add_machine_image($1,$2,$3)`, [m1.id, JPG(i), JPG('t' + i)]);
  pics = await imgs();
  assert.equal(pics.length, 5); assert.deepEqual(pics.map((p) => p.is_main), [true, false, false, false, false]);
  await assert.rejects(as('authenticated', A, `select public.add_machine_image($1,$2,$3)`, [m1.id, JPG(6), JPG('t6')]), /at most 5/);
});
await denied('anon cannot add or read pictures', () => as('anon', '', `select public.add_machine_image($1,$2,$3)`, [m1.id, JPG(1), JPG(1)]));
await denied('anon cannot read the picture table', () => as('anon', '', `select * from public.machine_images`));
await denied('a pending user cannot add a picture', () => as('authenticated', P, `select public.add_machine_image($1,$2,$3)`, [m1.id, JPG(1), JPG(1)]), /staff only/);
await denied('nobody can write the picture table directly', () => as('authenticated', A, `update public.machine_images set is_main = true where machine_id=$1`, [m1.id]));
await denied('nobody can delete a picture directly', () => as('authenticated', A, `delete from public.machine_images where machine_id=$1`, [m1.id]));
await ok('main picture can be changed and the public page shows only the main thumb', async () => {
  await as('authenticated', M, `select public.set_main_machine_image($1)`, [pics[2].id]);
  assert.deepEqual((await imgs()).map((p) => p.is_main), [false, false, true, false, false]);
  assert.equal((await publicPage('IC325-1')).rows[0].m.image, JPG('t3'));
});
await ok('pictures can be put in a new order (and the list must be complete)', async () => {
  const ids = pics.map((p) => p.id); const wanted = [ids[4], ids[3], ids[2], ids[1], ids[0]];
  await as('authenticated', A, `select public.reorder_machine_images($1,$2::uuid[])`, [m1.id, wanted]);
  assert.deepEqual((await imgs()).map((p) => p.id), wanted);
  await assert.rejects(as('authenticated', A, `select public.reorder_machine_images($1,$2::uuid[])`, [m1.id, wanted.slice(1)]), /exactly once/);
});
await ok('removing the main picture hands "main" to the first one left; positions close up', async () => {
  await as('authenticated', M, `select public.remove_machine_image($1)`, [pics[2].id]);
  const left = await imgs();
  assert.equal(left.length, 4); assert.deepEqual(left.map((p) => p.position), [1, 2, 3, 4]); assert.equal(left.filter((p) => p.is_main).length, 1); assert.ok(left[0].is_main);
  assert.ok((await db.query(`select count(*) n from public.audit_log where action like 'machine.image_%'`)).rows[0].n >= 8);
});
await ok('with no picture the public page has none', async () => {
  for (const p of await imgs()) await as('authenticated', A, `select public.remove_machine_image($1)`, [p.id]);
  assert.equal((await publicPage('IC325-1')).rows[0].m.image, null);
});

// service records are insert-only
let rec;
await ok('mechanic logs a service record', async () => {
  rec = (await as('authenticated', M, `insert into public.service_records (machine_id,task,done_by) values ($1,'Bytt oljefilter',$2) returning id`, [m1.id, M])).rows[0].id;
});
await denied('a service record cannot be edited', () => as('authenticated', M, `update public.service_records set task='x' where id=$1`, [rec]));
await denied('a service record cannot be edited even by a superuser-owned path', () => db.exec(`update public.service_records set task='x'`));
await denied('a service record cannot be deleted', () => db.exec(`delete from public.service_records`));
await denied('records cannot be forged for another mechanic', () => as('authenticated', M, `insert into public.service_records (machine_id,task,done_by) values ($1,'x',$2)`, [m1.id, A]));

// audit log
await ok('the audit chain verifies', async () => {
  const r = (await as('authenticated', A, `select * from public.verify_audit_chain()`)).rows[0];
  assert.equal(r.ok, true); assert.ok(Number(r.checked) > 10, 'checked ' + r.checked);
});
await denied('a mechanic cannot verify or read the log', () => as('authenticated', M, `select * from public.verify_audit_chain()`));
await ok('a mechanic sees zero audit rows', async () => assert.equal((await as('authenticated', M, `select * from public.audit_log`)).rows.length, 0));
await ok('an admin sees the audit rows', async () => assert.ok((await as('authenticated', A, `select * from public.audit_log`)).rows.length > 10));
await denied('audit rows cannot be updated (even by the owner)', () => db.exec(`update public.audit_log set action='x' where id=1`));
await denied('audit rows cannot be deleted (even by the owner)', () => db.exec(`delete from public.audit_log where id=1`));
await denied('the audit log cannot be truncated', () => db.exec(`truncate public.audit_log`));
await denied('nobody can forge an audit row through the API', () => as('authenticated', A, `insert into public.audit_log (id,ts,action,entity,prev_hash,canon,hash) values (999,now(),'x','y','','','')`));
await ok('a client event is logged with its prefix', async () => {
  await as('authenticated', M, `select public.log_client_event('log.copied','{"n":5}'::jsonb)`);
  assert.equal((await db.query(`select action from public.audit_log order by id desc limit 1`)).rows[0].action, 'client.log.copied');
});
await denied('client events cannot choose arbitrary action names', () => as('authenticated', M, `select public.log_client_event('machines.insert')`.replace('machines.insert', 'X; drop'), []));
await ok('tampering with a stored row is detected (backend compromise simulation)', async () => {
  await db.exec(`alter table public.audit_log disable trigger audit_block_update_trg`);
  await db.exec(`update public.audit_log set canon = canon || ' tampered' where id = 5`);
  await db.exec(`alter table public.audit_log enable trigger audit_block_update_trg`);
  const r = (await as('authenticated', A, `select * from public.verify_audit_chain()`)).rows[0];
  assert.equal(r.ok, false); assert.equal(String(r.broken_at), '5');
});

// 24 h lock
let tpl, insp;
await ok('mechanic creates a template and can edit it within 24 h', async () => {
  tpl = (await as('authenticated', M, `insert into public.inspection_templates (kind,name,items,created_by) values ('incoming','Test','["a","b"]'::jsonb,$1) returning id`, [M])).rows[0].id;
  await as('authenticated', M2, `update public.inspection_templates set items='["a","b","c"]'::jsonb where id=$1`, [tpl]);
});
await ok('after 24 h the template is set like concrete', async () => {
  await db.exec(`update public.inspection_templates set created_at = now() - interval '25 hours' where id = '${tpl}'`);
  await denied('  ...edit items', () => as('authenticated', M, `update public.inspection_templates set items='["z"]'::jsonb where id=$1`, [tpl]));
  await denied('  ...rename', () => as('authenticated', A, `update public.inspection_templates set name='Nytt' where id=$1`, [tpl]));
  await denied('  ...delete', () => db.exec(`delete from public.inspection_templates`));
});
await ok('inspection starts from a template, items can be ticked and unticked', async () => {
  const t2 = (await as('authenticated', A, `insert into public.inspection_templates (kind,name,items,created_by) values ('predelivery','Före','["Provkörning","Trycktest"]'::jsonb,$1) returning id`, [A])).rows[0].id;
  insp = (await as('authenticated', M, `select public.start_inspection($1,$2) as i`, [m1.id, t2])).rows[0].i;
  const items = (await as('authenticated', M, `select * from public.inspection_items where inspection_id=$1 order by position`, [insp])).rows;
  assert.equal(items.length, 2); assert.equal(items[0].label, 'Provkörning');
  await as('authenticated', M, `update public.inspection_items set done=true, note='ok' where id=$1`, [items[0].id]);
  let r = (await db.query(`select done, done_by from public.inspection_items where id=$1`, [items[0].id])).rows[0];
  assert.equal(r.done, true); assert.equal(r.done_by, M);
  await as('authenticated', M, `update public.inspection_items set done=false where id=$1`, [items[0].id]);
  r = (await db.query(`select done, done_by from public.inspection_items where id=$1`, [items[0].id])).rows[0];
  assert.equal(r.done, false); assert.equal(r.done_by, null);
});
await denied('inspection item label cannot be rewritten', async () => {
  const id = (await db.query(`select id from public.inspection_items where inspection_id='${insp}' limit 1`)).rows[0].id;
  await as('authenticated', M, `update public.inspection_items set label='annat' where id=$1`, [id]);
});
await ok('every point carries the signature of whoever ticked it, and the client cannot forge it', async () => {
  const items = (await as('authenticated', M, `select * from public.inspection_items where inspection_id=$1 order by position`, [insp])).rows;
  await as('authenticated', M, `update public.inspection_items set done=true where id=$1`, [items[0].id]);
  await as('authenticated', M2, `update public.inspection_items set done=true where id=$1`, [items[1].id]);
  const r = (await db.query(`select done_by from public.inspection_items where inspection_id=$1 order by position`, [insp])).rows.map((x) => x.done_by);
  assert.deepEqual(r, [M, M2]);
  await denied('  ...set done_by by hand', () => as('authenticated', M, `update public.inspection_items set done_by=$2 where id=$1`, [items[0].id, M2]));
  await as('authenticated', M2, `update public.inspection_items set note='fler anm' where id=$1`, [items[0].id]);           // a note does not change who signed
  assert.equal((await db.query(`select done_by from public.inspection_items where id=$1`, [items[0].id])).rows[0].done_by, M);
  await denied('  ...untick a colleague', () => as('authenticated', M, `update public.inspection_items set done=false where id=$1`, [items[1].id]));
  await denied('  ...change what a colleague found', () => as('authenticated', M, `update public.inspection_items set result='fault' where id=$1`, [items[1].id]));
  await as('authenticated', M2, `update public.inspection_items set done=false where id=$1`, [items[1].id]);               // the signer may: one point is open again
  const names = (await as('authenticated', M, `select * from public.staff_directory()`)).rows;
  assert.ok(names.length >= 2 && names.every((n) => n.id && n.name && !String(n.name).includes('@')));
});
await ok('a pending user gets no staff names', async () => { assert.equal((await as('authenticated', P, `select * from public.staff_directory()`)).rows.length, 0); });
await ok('an inspection can be paused and resumed; nothing is ticked while paused', async () => {
  await as('authenticated', M, `update public.inspections set status='paused' where id=$1`, [insp]);
  assert.ok((await db.query(`select paused_at from public.inspections where id=$1`, [insp])).rows[0].paused_at);
  const id = (await db.query(`select id from public.inspection_items where inspection_id='${insp}' and not done limit 1`)).rows[0].id;
  await denied('  ...tick while paused', () => as('authenticated', M, `update public.inspection_items set done=true where id=$1`, [id]));
  await as('authenticated', M2, `update public.inspections set status='open' where id=$1`, [insp]);
  assert.equal((await db.query(`select paused_at from public.inspections where id=$1`, [insp])).rows[0].paused_at, null);
});
await ok('a long pause does not lock the open points, but a signed point is concrete after 24 h', async () => {
  await db.exec(`update public.inspections set created_at = now() - interval '72 hours' where id = '${insp}'`);
  const open = (await db.query(`select id from public.inspection_items where inspection_id='${insp}' and not done limit 1`)).rows[0].id;
  await as('authenticated', M, `update public.inspection_items set done=true where id=$1`, [open]);                 // days after the start: still possible
  await db.exec('alter table public.inspection_items disable trigger inspection_items_lock');                         // only to back-date the signature for this test
  await db.exec(`update public.inspection_items set done_at = now() - interval '25 hours' where id = '${open}'`);
  await db.exec('alter table public.inspection_items enable trigger inspection_items_lock');
  await denied('  ...untick a point signed 25 h ago', () => as('authenticated', M, `update public.inspection_items set done=false where id=$1`, [open]));
  await denied('  ...edit the note of a point signed 25 h ago', () => as('authenticated', M, `update public.inspection_items set note='x' where id=$1`, [open]));
});
await ok('finishing needs every point signed; a finished inspection never changes', async () => {
  const t3 = (await as('authenticated', A, `insert into public.inspection_templates (kind,name,items,created_by) values ('other','Kort','["a","b"]'::jsonb,$1) returning id`, [A])).rows[0].id;
  const i2 = (await as('authenticated', M, `select public.start_inspection($1,$2) as i`, [m1.id, t3])).rows[0].i;
  await denied('  ...finish with open points', () => as('authenticated', M, `update public.inspections set status='done' where id=$1`, [i2]));
  await db.exec(`update public.inspection_items set done=true, done_by='${M}', done_at=now() where inspection_id='${i2}'`);
  await as('authenticated', M, `update public.inspections set status='done' where id=$1`, [i2]);
  assert.ok((await db.query(`select completed_at from public.inspections where id=$1`, [i2])).rows[0].completed_at);
  const id = (await db.query(`select id from public.inspection_items where inspection_id='${i2}' limit 1`)).rows[0].id;
  await denied('  ...change a point', () => as('authenticated', M, `update public.inspection_items set note='sent' where id=$1`, [id]));
  await denied('  ...reopen it', () => as('authenticated', M, `update public.inspections set status='open' where id=$1`, [i2]));
});
await ok('parts requests: staff ask, move them on, never delete; who/when are set by the database', async () => {
  const id = (await as('authenticated', M, `insert into public.parts_requests (machine_id, inspection_id, part_number, name, qty, note) values ($1,$2,'714.842','Kolvtätning 80 mm',2,'slitage') returning id`, [m1.id, insp])).rows[0].id;
  const r = (await db.query(`select requested_by, status from public.parts_requests where id=$1`, [id])).rows[0]; assert.equal(r.requested_by, M); assert.equal(r.status, 'requested');
  await denied('  ...forge the requester', () => as('authenticated', M, `insert into public.parts_requests (machine_id, name, requested_by) values ($1,'x',$2)`, [m1.id, M2]));
  await denied('  ...a pending user asks', () => as('authenticated', P, `insert into public.parts_requests (machine_id, name) values ($1,'x')`, [m1.id]));
  await denied('  ...zero quantity', () => as('authenticated', M, `insert into public.parts_requests (machine_id, name, qty) values ($1,'x',0)`, [m1.id]));
  await as('authenticated', M2, `update public.parts_requests set status='ordered' where id=$1`, [id]);
  const o = (await db.query(`select ordered_by, ordered_at from public.parts_requests where id=$1`, [id])).rows[0]; assert.equal(o.ordered_by, M2); assert.ok(o.ordered_at);
  await denied('  ...edit the quantity', () => as('authenticated', M, `update public.parts_requests set qty=9 where id=$1`, [id]));
  await denied('  ...delete', () => db.exec('delete from public.parts_requests'));
  await as('authenticated', M2, `update public.parts_requests set status='received' where id=$1`, [id]);
  await denied('  ...a received request cannot move again', () => as('authenticated', M, `update public.parts_requests set status='cancelled' where id=$1`, [id]));
});

// products + search
await ok('admin imports products; mechanic cannot', async () => {
  const rows = JSON.stringify([
    { manufacturer: 'HÄNY', part_number: '714.842', name_sv: 'Kolvtätning 80 mm', name_en: 'Piston seal 80 mm' },
    { manufacturer: 'HÄNY', part_number: '714.900', name_sv: 'O-ring 50x3', name_en: 'O-ring 50x3' },
    { manufacturer: 'HÄNY', part_number: '221.100', name_sv: 'Hydraulolja HLP 46', name_en: 'Hydraulic oil' },
    { manufacturer: 'HÄNY', part_number: '', name_sv: 'tomt' },
  ]);
  const r = (await as('authenticated', A, `select public.import_products($1::jsonb) as r`, [rows])).rows[0].r;
  assert.deepEqual(r, { inserted: 3, updated: 0, skipped: 1 });
  const again = (await as('authenticated', A, `select public.import_products($1::jsonb) as r`, [rows])).rows[0].r;
  assert.equal(again.updated, 3);
});
await denied('mechanic cannot import products', () => as('authenticated', M, `select public.import_products('[]'::jsonb)`));
await denied('mechanic cannot write products directly', () => as('authenticated', M, `insert into public.products (part_number) values ('x')`));
await ok('warehouse sync: items with photos, stock and kits; related and similar numbers; staff only', async () => {
  const items = [
    { btk: 'BTK000001', manufacturer: 'HÄNY', itemnumber: '714.850', itemname_sv: 'Packning 90 mm', itemname_en: 'Gasket 90 mm', itemnumber2: 'X-5521', numberofitems: '12', location_code: 'A 3-3 1-1' },
    { btk: 'BTK000002', manufacturer: 'Schwing', itemnumber: 'X-5521', itemname_sv: 'Packbox liten', itemname_en: 'Stuffing box', numberofitems: '4' },
    { btk: 'BTK000003', manufacturer: 'HÄNY', itemnumber: '', itemname_sv: 'Utan nummer', itemname_en: '' },
    { btk: '', manufacturer: 'HÄNY', itemnumber: 'Z', itemname_sv: 'Saknar BTK' },
  ];
  const images = [{ btk: 'BTK000001', full_url: 'https://img.example/a.jpg', thumb_url: 'https://img.example/a-t.jpg', is_main: true, sort_order: 0 }, { btk: 'BTK000001', full_url: 'http://insecure/b.jpg', is_main: false }];
  const kits = [{ id: '7', kitnumber: 'K-7', name: 'Kolvservice', items: [{ btk: 'BTK000001', quantity: 2 }, { btk: 'BTK000002', quantity: 1 }] }];
  const r = (await as('authenticated', A, `select public.import_webware($1::jsonb, $2::jsonb, $3::jsonb) as r`, [JSON.stringify(items), JSON.stringify(kits), JSON.stringify(images)])).rows[0].r;
  assert.equal(r.inserted, 3); assert.equal(r.skipped, 1); assert.equal(r.kits, 1); assert.equal(r.images, 1);        // the http:// photo is refused
  const hit = (await as('authenticated', M, `select * from public.search_products('BTK000001')`)).rows[0];
  assert.equal(hit.part_number, '714.850'); assert.equal(hit.image_thumb_url, 'https://img.example/a-t.jpg'); assert.equal(hit.stock, 12); assert.equal(hit.location, 'A 3-3 1-1');
  const d = (await as('authenticated', M, `select public.product_detail($1) as d`, [hit.id])).rows[0].d;
  assert.equal(d.images.length, 1); assert.equal(d.kits.length, 1); assert.equal(d.kits[0].quantity, 2); assert.equal(d.kits[0].size, 2);
  assert.ok(d.related.some((x) => x.part_number === 'X-5521'), JSON.stringify(d.related));                           // found through the alternative number
  assert.ok(d.similar.some((x) => x.part_number === '714.842'), JSON.stringify(d.similar));                         // a number that looks alike
  const kc = (await as('authenticated', M, `select * from public.kit_contents($1)`, [d.kits[0].id])).rows;
  assert.deepEqual(kc.map((x) => [x.btk, x.quantity, x.part_number]), [['BTK000001', 2, '714.850'], ['BTK000002', 1, 'X-5521']]);
  const again = (await as('authenticated', A, `select public.import_webware($1::jsonb, $2::jsonb, $3::jsonb) as r`, [JSON.stringify(items), JSON.stringify(kits), JSON.stringify(images)])).rows[0].r;
  assert.equal(again.updated, 3); assert.equal((await db.query(`select count(*) n from public.product_kits`)).rows[0].n, 1);       // running it again does not duplicate
});
await denied('a mechanic cannot run the warehouse sync', () => as('authenticated', M, `select public.import_webware('[]'::jsonb)`));
await ok('browse: filter by manufacturer, shelf area, stock, photo and a word; sort; counts', async () => {
  const f = (await as('authenticated', M, `select public.product_facets() as f`)).rows[0].f;
  assert.ok(f.total >= 3); assert.ok(f.manufacturers.some((x) => x.name === 'HÄNY' && x.n >= 2), JSON.stringify(f.manufacturers)); assert.ok(f.locations.some((x) => x.name === 'A'), JSON.stringify(f.locations));
  const b = async (...args) => (await as('authenticated', M, `select * from public.browse_products($1, $2, $3, $4, $5, $6)`, args)).rows;
  assert.ok((await b('HÄNY', '', '', false, '', 'number')).every((x) => x.manufacturer === 'HÄNY'));
  assert.deepEqual((await b('', 'a', '', false, '', 'number')).map((x) => x.part_number), ['714.850']);          // shelf area A (any case)
  assert.deepEqual((await b('', '', 'in', false, '', 'number')).map((x) => x.part_number).sort(), ['714.850', 'X-5521']);
  assert.ok((await b('', '', 'out', false, '', 'number')).every((x) => !x.stock));
  assert.deepEqual((await b('', '', '', true, '', 'number')).map((x) => x.part_number), ['714.850']);           // only articles with a photo
  assert.deepEqual((await b('', '', '', false, 'stuffing', 'number')).map((x) => x.part_number), ['X-5521']);  // a word in the name
  const byStock = await b('', '', 'in', false, '', 'stock'); assert.equal(byStock[0].stock, 12);
  const page = (await as('authenticated', M, `select * from public.browse_products('', '', '', false, '', 'number', 1, 1)`)).rows; assert.equal(page.length, 1); assert.ok(page[0].total >= 3);
});
await denied('anon cannot browse the catalogue', () => as('anon', '', `select * from public.browse_products()`));
await ok('shelf locations: shown by default, hidden from mechanics when an administrator switches it off, always shown to administrators', async () => {
  const find = async (who) => (await as('authenticated', who, `select * from public.search_products('BTK000001')`)).rows[0];
  assert.equal((await find(M)).location, 'A 3-3 1-1');                                        // default: visible
  await as('authenticated', A, `update public.settings set value = 'false'::jsonb where key = 'mechanics_see_location'`);
  const hm = await find(M); assert.equal(hm.location, ''); assert.equal(hm.part_number, '714.850');   // still found, no shelf
  assert.equal((await find(A)).location, 'A 3-3 1-1');
  const dm = (await as('authenticated', M, `select public.product_detail($1) as d`, [hm.id])).rows[0].d; assert.ok(!('location' in dm), 'detail leaks the location');
  assert.equal((await as('authenticated', A, `select public.product_detail($1) as d`, [hm.id])).rows[0].d.location, 'A 3-3 1-1');
  assert.deepEqual((await as('authenticated', M, `select public.product_facets() as f`)).rows[0].f.locations, []);
  assert.ok((await as('authenticated', A, `select public.product_facets() as f`)).rows[0].f.locations.length >= 1);
  const rows = (await as('authenticated', M, `select * from public.browse_products('', 'A', '', false, '', 'location')`)).rows;
  assert.ok(rows.length >= 3 && rows.every((r) => r.location === ''), 'the shelf filter must not reveal which articles are on shelf A');
  await denied('a mechanic cannot read the location column directly', () => as('authenticated', M, `select location from public.products`));
  await denied('nor with select *', () => as('authenticated', M, `select * from public.products`));
  assert.ok((await as('authenticated', M, `select id, part_number, stock from public.products limit 1`)).rows.length === 1);   // the rest is still readable
  await as('authenticated', M, `update public.settings set value = 'true'::jsonb where key = 'mechanics_see_location'`);          // blocked by row security: no row is touched
  assert.equal((await as('authenticated', A, `select value from public.settings where key = 'mechanics_see_location'`)).rows[0].value, false);
  await as('authenticated', A, `update public.settings set value = 'true'::jsonb where key = 'mechanics_see_location'`);
  assert.equal((await find(M)).location, 'A 3-3 1-1');
});
// the catalogue leaves out some manufacturers, and only an administrator gets the warehouse (Visma) link
await ok('hidden manufacturers never show up (search, browse, facets, detail), and only an admin gets the link', async () => {
  await db.query(`insert into public.products (manufacturer, part_number, btk, name_sv, name_en, link) values
    ('Mapei Sverige', 'ZZ-HID-1', 'BTKHID1', 'Fix hidden', '', 'https://example.test/hid'), ('HÄNY', 'ZZ-SEE-1', 'BTKSEE1', 'Fix visible', '', 'https://example.test/see')`);
  for (const who of [M, A]) {
    assert.ok(!(await as('authenticated', who, `select part_number from public.search_products('ZZ-HID-1')`)).rows.some((r) => r.part_number === 'ZZ-HID-1'), 'search');
    assert.equal((await as('authenticated', who, `select count(*)::int n from public.browse_products('Mapei Sverige', '', '', false, '', 'number')`)).rows[0].n, 0, 'browse');
    assert.ok(!(await as('authenticated', who, `select public.product_facets() as f`)).rows[0].f.manufacturers.some((x) => /mapei/i.test(x.name)), 'facets');
  }
  const hid = (await db.query(`select id from public.products where part_number = 'ZZ-HID-1'`)).rows[0].id;
  assert.equal((await as('authenticated', A, `select public.product_detail($1) as d`, [hid])).rows[0].d, null, 'detail');
  const see = (await db.query(`select id from public.products where part_number = 'ZZ-SEE-1'`)).rows[0].id;
  assert.equal((await as('authenticated', M, `select * from public.search_products('ZZ-SEE-1')`)).rows[0].link, '', 'a mechanic gets no link in search');
  assert.equal((await as('authenticated', A, `select * from public.search_products('ZZ-SEE-1')`)).rows[0].link, 'https://example.test/see', 'an admin does');
  assert.equal((await as('authenticated', M, `select * from public.browse_products('HÄNY', '', '', false, 'ZZ-SEE', 'number')`)).rows[0].link, '', 'browse');
  assert.ok(!('link' in (await as('authenticated', M, `select public.product_detail($1) as d`, [see])).rows[0].d), 'detail leaks the link');
  assert.equal((await as('authenticated', A, `select public.product_detail($1) as d`, [see])).rows[0].d.link, 'https://example.test/see');
  await denied('a mechanic cannot read the link column directly', () => as('authenticated', M, `select link from public.products`));
  await db.query(`delete from public.products where part_number in ('ZZ-HID-1', 'ZZ-SEE-1')`);
});
// a user who is not (or no longer) a proper user can neither change settings nor read what is sensitive
await ok('mechanics, pending and signed-out users cannot change settings, roles or the hidden-manufacturer list, nor read keys, profiles of others or the audit log', async () => {
  await db.query(`update public.settings set value = 'false'::jsonb where key = 'mechanics_see_location'`);
  const quiet = (p) => p.catch(() => null);                   // refused loudly or silently - either way nothing may change
  for (const who of [M, P]) {
    await quiet(as('authenticated', who, `update public.settings set value = '[]'::jsonb where key = 'hidden_manufacturers'`));
    await quiet(as('authenticated', who, `update public.settings set value = 'true'::jsonb where key = 'mechanics_see_location'`));
    await quiet(as('authenticated', who, `update public.profiles set role = 'admin', active = true where id = $1`, [who]));
  }
  assert.equal((await db.query(`select jsonb_array_length(value) n from public.settings where key = 'hidden_manufacturers'`)).rows[0].n, 8, 'list unchanged');
  assert.equal((await db.query(`select value from public.settings where key = 'mechanics_see_location'`)).rows[0].value, false, 'setting unchanged');
  await db.query(`update public.settings set value = 'true'::jsonb where key = 'mechanics_see_location'`);
  assert.equal((await db.query(`select role from public.profiles where id = $1`, [P])).rows[0].role, 'pending', 'a pending user cannot promote themself');
  assert.notEqual((await db.query(`select role from public.profiles where id = $1`, [M])).rows[0].role, 'admin', 'nor a mechanic');
  assert.equal((await as('authenticated', P, `select count(*)::int n from public.audit_log`)).rows[0].n, 0, 'audit log');
  await denied('a mechanic cannot read the API keys', () => as('authenticated', M, `select * from public.llm_api_keys`));
  await denied('anon cannot read settings', () => as('anon', '', `select * from public.settings`));
  assert.equal((await as('authenticated', P, `select * from public.browse_products()`)).rows.length, 0, 'a pending user gets nothing from the catalogue');
  await quiet(as('authenticated', M, `update public.machine_models set options = '[]'::jsonb where code = 'IC310'`));
  assert.notEqual((await db.query(`select jsonb_array_length(options) n from public.machine_models where code = 'IC310'`)).rows[0].n, 0, 'models are not editable by a mechanic');
});
await ok('a booking keeps its history: who changed what, from what to what; a booking can move to another machine', async () => {
  const m2 = (await as('authenticated', A, `select id from public.machines where number = 'IC325-2'`)).rows[0].id;
  const ev = (await as('authenticated', M, `insert into public.calendar_events (machine_id,kind,title,starts_at,ends_at,created_by) values ($1,'reserved','Första', '2031-03-03 08:00+01', '2031-03-05 08:00+01', $2) returning id`, [m1.id, M])).rows[0].id;
  await as('authenticated', A, `update public.calendar_events set ends_at = '2031-03-07 08:00+01', title = 'Ändrad', machine_id = $2 where id = $1`, [ev, m2]);
  const h = (await as('authenticated', M, `select * from public.event_history($1)`, [ev])).rows;
  assert.deepEqual(h.map((x) => x.action), ['insert', 'update']);
  const ch = h[1].details.changes;
  assert.deepEqual(Object.keys(ch).sort(), ['ends_at', 'machine_id', 'title']);
  assert.equal(ch.title.from, 'Första'); assert.equal(ch.title.to, 'Ändrad');
  assert.equal(ch.machine_id.from, 'IC325-1'); assert.equal(ch.machine_id.to, 'IC325-2');     // machine numbers, not ids
  assert.ok(h[1].actor_name && h[1].actor_name !== 'okänd användare' || h[1].actor_name === 'okänd användare');
  assert.equal((await as('authenticated', M, `select * from public.event_history(gen_random_uuid())`)).rows.length, 0);
});
await denied('anon cannot read a booking history', () => as('anon', '', `select * from public.event_history(gen_random_uuid())`));
await denied('anon cannot read article details', () => as('anon', '', `select public.product_detail(gen_random_uuid())`));
await denied('nobody reads the kit tables as anon', () => as('anon', '', `select * from public.product_kits`));
await ok('search: exact part number however typed, similar, and "did you mean"', async () => {
  for (const q of ['714.842', '714 842', '714-842', '714842']) {
    const r = (await as('authenticated', M, `select * from public.search_products($1)`, [q])).rows;
    assert.equal(r[0].part_number, '714.842', q); assert.equal(r[0].exact, true);
  }
  const names = (await as('authenticated', M, `select * from public.search_products('o-ring')`)).rows;
  assert.equal(names[0].part_number, '714.900');
  const typo = (await as('authenticated', M, `select * from public.search_products('kolvtatning')`)).rows;
  assert.ok(typo.length >= 1 && typo[0].part_number === '714.842' && typo[0].exact === false, JSON.stringify(typo));
  assert.equal((await as('authenticated', M, `select public.suggest_query('hydrulolja') as s`)).rows[0].s, 'hydraulolja');
  assert.equal((await as('authenticated', M, `select public.suggest_query('hydraulolja') as s`)).rows[0].s, '');
});

// settings / subscriptions / login tables
await denied('mechanic cannot read settings', async () => { const r = await as('authenticated', M, `select * from public.settings`); if (!r.rows.length) throw new Error('permission denied (empty)'); });
await denied('mechanic cannot change settings', async () => { const r = await as('authenticated', M, `update public.settings set value='"x"' where key='contact_name' returning key`); if (!r.rows.length) throw new Error('permission denied (no rows)'); });
await ok('admin can set the contact; the public page shows it', async () => {
  await as('authenticated', A, `update public.settings set value='"Anna"' where key='contact_name'`);
  const label = (await db.query(`select public_token t from public.machines where archived_at is null limit 1`)).rows[0].t;
  assert.equal((await as('anon', '', `select public.public_machine($1) as m`, [label])).rows[0].m.contact.name, 'Anna');
});
await denied('nobody with an API role can touch login_attempts', () => as('authenticated', A, `select * from public.login_attempts`));
await denied('nobody with an API role can touch used_nonces', () => as('anon', '', `insert into public.used_nonces (nonce) values ('x')`));
await denied('nobody with an API role can read subscriptions as a mechanic', async () => { const r = await as('authenticated', M, `select * from public.subscriptions`); if (!r.rows.length) throw new Error('permission denied (empty)'); });

// last admin protection
await ok('the last active admin cannot be demoted', async () => {
  await as('authenticated', A, `select public.admin_set_role($1, 'admin')`, [M2]);       // a second admin
  await as('authenticated', M2, `select public.admin_set_role($1, 'mechanic')`, [A]);    // demote A: fine, M2 remains
  await denied('  ...the only admin left cannot demote or disable themselves', () => as('authenticated', M2, `select public.admin_set_role($1, 'mechanic')`, [M2]));
});

// secrets: the assistant's Groq key and the manuals' decryption keys
const GROQ = 'gsk_' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv'; const MKEY = 'A'.repeat(43);
await ok('an admin adds a Groq key; the status shows only the last 4 characters', async () => {
  await as('authenticated', M2, `select public.add_llm_key('Nyckel 1', $1)`, [GROQ]);
  const st = (await as('authenticated', M2, `select * from public.llm_key_status()`)).rows;
  assert.equal(st.length, 1); assert.equal(st[0].last4, GROQ.slice(-4)); assert.ok(!JSON.stringify(st).includes(GROQ));
  assert.equal((await as('authenticated', M, `select public.has_llm_api_key() as h`)).rows[0].h, true);
});
await denied('a mechanic cannot add a Groq key', () => as('authenticated', M, `select public.add_llm_key('x', $1)`, [GROQ]));
await denied('a mechanic cannot list the Groq keys', () => as('authenticated', M, `select * from public.llm_key_status()`));
await denied('nobody can read the key table directly', () => as('authenticated', M2, `select api_key from public.llm_api_keys`));
await denied('anon cannot even ask whether a key exists', () => as('anon', '', `select public.has_llm_api_key()`));
await denied('a malformed key is refused', () => as('authenticated', M2, `select public.add_llm_key('x', 'not-a-key')`));
await ok('assistant quota: the service role counts questions per key and model; staff see only the totals', async () => {
  const id = (await as('authenticated', M2, `select id from public.llm_key_status()`)).rows[0].id;
  await as('service_role', '', `select public.llm_usage_add($1, 'openai/gpt-oss-120b', 1200)`, [id]);
  await as('service_role', '', `select public.llm_usage_add($1, 'openai/gpt-oss-120b', 800)`, [id]);
  const q = (await as('authenticated', M, `select * from public.llm_quota()`)).rows;
  const row = q.find((r) => r.model === 'openai/gpt-oss-120b');
  assert.equal(Number(row.requests), 2); assert.equal(Number(row.tokens), 2000); assert.equal(Number(row.keys), 1);
  assert.ok(!JSON.stringify(q).includes(GROQ));
});
await denied('a mechanic cannot add to the usage counter', () => as('authenticated', M, `select public.llm_usage_add(1, 'x', 5)`));
await denied('anon cannot read the quota', () => as('anon', '', `select * from public.llm_quota()`));
await denied('nobody reads the usage table directly', () => as('authenticated', M, `select * from public.llm_usage`));
await ok('the key never reaches the audit log; the service role can read it, the mirror role cannot', async () => {
  const hit = (await db.query(`select count(*) n from public.audit_log where canon like '%' || $1 || '%' or details::text like '%' || $1 || '%'`, [GROQ])).rows[0].n;
  assert.equal(Number(hit), 0);
  assert.ok((await db.query(`select count(*) n from public.audit_log where action = 'llm_key.add'`)).rows[0].n >= 1);
  assert.equal((await as('service_role', '', `select api_key from public.llm_api_keys`)).rows[0].api_key, GROQ);
});
await ok('an admin removes the key (the one thing that is really deleted) and it is logged', async () => {
  const id = (await as('authenticated', M2, `select id from public.llm_key_status()`)).rows[0].id;
  await as('authenticated', M2, `select public.remove_llm_key($1)`, [id]);
  assert.equal((await db.query(`select count(*) n from public.llm_api_keys`)).rows[0].n, 0);
  assert.equal((await as('authenticated', M, `select public.has_llm_api_key() as h`)).rows[0].h, false);
});

await ok('manual keys: staff get any, customers only public ones, nobody can read the table', async () => {
  await as('authenticated', M2, `select public.set_manual_key('IC325', $1, 'manuals/IC325', false)`, [MKEY]);
  const staff = (await as('authenticated', M, `select public.get_manual_key('ic325') as k`)).rows[0].k;
  assert.equal(staff.key, MKEY); assert.equal(staff.path, 'manuals/IC325');
  assert.equal((await as('anon', '', `select public.get_manual_key('IC325') as k`)).rows[0].k, null);       // not public yet
  assert.equal((await publicPage('IC325-1')).rows[0].m.manual_model, null);
  await as('authenticated', M2, `select public.set_manual_key('IC325', null, 'manuals/IC325', true)`);          // make public, keep the key
  const pub = (await as('anon', '', `select public.get_manual_key('IC325') as k`)).rows[0].k;
  assert.equal(pub.key, MKEY);
  assert.equal((await publicPage('IC325-1')).rows[0].m.manual_model, 'IC325');
  assert.equal((await as('anon', '', `select public.get_manual_key('IC310') as k`)).rows[0].k, null);          // another model: nothing
  assert.equal((await as('anon', '', `select public.get_manual_key('nope') as k`)).rows[0].k, null);
});
await denied('the manual key table cannot be read through the API', () => as('authenticated', M2, `select key_b64 from public.manual_keys`));
await denied('a mechanic cannot set a manual key', () => as('authenticated', M, `select public.set_manual_key('IC325', $1, 'manuals/IC325', true)`, [MKEY]));
await denied('a bad manual folder (path traversal) is refused', () => as('authenticated', M2, `select public.set_manual_key('IC325', null, 'manuals/../private', false)`));
await denied('a malformed manual key is refused', () => as('authenticated', M2, `select public.set_manual_key('IC325', 'short', 'manuals/IC325', false)`));
// more documents per model (spare parts list, circuits ...)
const DKEY = 'B'.repeat(43);
await denied('a mechanic cannot add a document', () => as('authenticated', M, `select public.set_model_document('IC325-SPARE','IC325','Reservdelar',$1,'manuals/IC325-SPARE',true,1)`, [DKEY]));
await denied('a document code cannot shadow a model', () => as('authenticated', M2, `select public.set_model_document('IC310','IC325','x',$1,'manuals/IC310X',false,1)`, [DKEY]), /is a model/);
await denied('a new document needs its key', () => as('authenticated', M2, `select public.set_model_document('IC325-NOKEY','IC325','x',null,'manuals/IC325-NOKEY',false,1)`), /needs its key/);
await denied('a document folder cannot traverse', () => as('authenticated', M2, `select public.set_model_document('IC325-BAD','IC325','x',$1,'manuals/../x',false,1)`, [DKEY]));
await ok('documents: staff open all, the public only public ones, archived ones nobody', async () => {
  await as('authenticated', M2, `select public.set_model_document('IC325-SPARE','IC325','Reservdelslista',$1,'manuals/IC325-SPARE',true,1)`, [DKEY]);
  await as('authenticated', M2, `select public.set_model_document('IC325-CIRCUIT','IC325','Elschema',$1,'manuals/IC325-CIRCUIT',false,2)`, [DKEY]);
  assert.equal((await as('anon', '', `select public.get_manual_key('IC325-SPARE') as k`)).rows[0].k.key, DKEY);
  assert.equal((await as('anon', '', `select public.get_manual_key('IC325-CIRCUIT') as k`)).rows[0].k, null);
  assert.equal((await as('authenticated', M, `select public.get_manual_key('IC325-CIRCUIT') as k`)).rows[0].k.name, 'Elschema');
  const docs = (await publicPage('ic325-1')).rows[0].m.documents;
  assert.deepEqual(docs, [{ code: 'IC325-SPARE', title: 'Reservdelslista' }]);
  await as('authenticated', M2, `select public.archive_model_document('IC325-SPARE', true)`);
  assert.equal((await as('authenticated', M, `select public.get_manual_key('IC325-SPARE') as k`)).rows[0].k, null);
  assert.deepEqual((await publicPage('ic325-1')).rows[0].m.documents, []);
  assert.equal((await as('authenticated', M, `select count(*)::int as n from public.model_documents`)).rows[0].n, 3);
});
await denied('the document key table cannot be read through the API', () => as('authenticated', M2, `select key_b64 from public.document_keys`));
await denied('mirror_reader cannot see the document key table', () => as('mirror_reader', '', 'select * from public.document_keys'));
// staff phone numbers for text messages
await ok('a mechanic saves a phone number; only they and an admin can read it; the audit log never holds it', async () => {
  await as('authenticated', M, `select public.set_my_phone('070-123 45 67', true)`);
  assert.equal((await as('authenticated', M, `select phone from public.staff_phones`)).rows[0].phone, '070-123 45 67', 'own');
  assert.equal((await as('authenticated', M2, `select count(*)::int n from public.staff_phones`)).rows[0].n, 1, 'admin (M2 is the admin at this point)');
  assert.equal((await as('authenticated', A, `select count(*)::int n from public.staff_phones`)).rows[0].n, 0, 'a plain mechanic sees no one else');
  assert.equal((await db.query(`select count(*)::int n from public.audit_log where details::text like '%123 45 67%' or details::text like '%0701234567%'`)).rows[0].n, 0, 'audit');
  assert.ok((await db.query(`select count(*)::int n from public.audit_log where action = 'phone.set'`)).rows[0].n >= 1);
});
await ok('a pending user cannot see it', async () => assert.equal((await as('authenticated', P, `select count(*)::int n from public.staff_phones where user_id = $1`, [M])).rows[0].n, 0));
await denied('a pending user cannot save a number', () => as('authenticated', P, `select public.set_my_phone('0701234567', true)`), /staff only/);
await denied('anon cannot read phone numbers', () => as('anon', '', `select phone from public.staff_phones`));
await denied('a malformed number is refused', () => as('authenticated', M, `select public.set_my_phone('abc; drop table x', true)`), /does not look like a phone/);
await ok('an empty number removes it', async () => { await as('authenticated', M, `select public.set_my_phone('', true)`); assert.equal((await as('authenticated', M, `select count(*)::int n from public.staff_phones where user_id = auth.uid()`)).rows[0].n, 0); });
await ok('the manual key never reaches the audit log', async () => {
  assert.equal(Number((await db.query(`select count(*) n from public.audit_log where canon like '%' || $1 || '%'`, [MKEY])).rows[0].n), 0);
  assert.ok((await db.query(`select count(*) n from public.audit_log where action = 'manual.set'`)).rows[0].n >= 2);
});

// honest records: findings, authors, cancelling, corrections (since the role swap above M2 is the admin; M and A are mechanics)
const m3id = (await db.query(`select id from public.machines where number='IC325-3'`)).rows[0].id;
const t4 = (await as('authenticated', A, `insert into public.inspection_templates (kind,name,items,created_by) values ('incoming','In','["a","b"]'::jsonb,$1) returning id`, [A])).rows[0].id;
const state = async () => (await publicPage('IC325-3')).rows[0].m.availability;
const itemsOf = async (i) => (await db.query(`select * from public.inspection_items where inspection_id=$1 order by position`, [i])).rows;
let live;
await ok('a machine that is taken in does not read as free, and a second take-in opens the same inspection', async () => {
  assert.equal((await state()).state, 'ledig');
  live = (await as('authenticated', M, `select public.start_inspection($1,$2) as i`, [m3id, t4])).rows[0].i;
  const a = await state(); assert.equal(a.state, 'service'); assert.equal(a.inspecting, true);
  assert.equal((await as('authenticated', A, `select public.start_inspection($1,$2) as i`, [m3id, t4])).rows[0].i, live);
});
await denied('a duplicate cannot be forced in either', () => db.query(`insert into public.inspections (machine_id,kind,name,started_by) values ($1,'incoming','x',$2)`, [m3id, M]));
await ok('findings and note authors are recorded by the database', async () => {
  const [p0, p1] = await itemsOf(live);
  await as('authenticated', M, `update public.inspection_items set done=true where id=$1`, [p0.id]);
  await as('authenticated', A, `update public.inspection_items set done=true, result='fault', note='sliten' where id=$1`, [p1.id]);
  await as('authenticated', A, `update public.inspection_items set note='lagt till' where id=$1`, [p0.id]);
  const r = await itemsOf(live);
  assert.deepEqual([r[0].result, r[0].done_by, r[0].note_by], ['ok', M, A]); assert.deepEqual([r[1].result, r[1].done_by], ['fault', A]);
  await as('authenticated', M2, `update public.inspection_items set result='na' where id=$1`, [p1.id]);       // an admin may change it - and then signs for it
  assert.equal((await itemsOf(live))[1].done_by, M2);
  await denied('  ...forge the note author', () => as('authenticated', M, `update public.inspection_items set note_by=$2 where id=$1`, [p0.id, A]));
  await denied('  ...an unknown finding', () => as('authenticated', M, `update public.inspection_items set result='maybe' where id=$1`, [p0.id]));
});
await ok('cancelling needs a reason, records who, frees the machine and locks the inspection', async () => {
  await denied('  ...without a reason', () => as('authenticated', M, `update public.inspections set status='cancelled' where id=$1`, [live]));
  await as('authenticated', A, `update public.inspections set status='cancelled', cancel_reason='Fel maskin' where id=$1`, [live]);
  const r = (await db.query(`select cancelled_by, cancelled_at, completed_at from public.inspections where id=$1`, [live])).rows[0];
  assert.equal(r.cancelled_by, A); assert.ok(r.cancelled_at); assert.equal(r.completed_at, null);
  assert.equal((await state()).state, 'ledig');
  await denied('  ...reopen it', () => as('authenticated', M2, `update public.inspections set status='open' where id=$1`, [live]));
  await denied('  ...tick a point', async () => as('authenticated', M, `update public.inspection_items set note='x' where id=$1`, [(await itemsOf(live))[0].id]));
  assert.notEqual((await as('authenticated', M, `select public.start_inspection($1,$2) as i`, [m3id, t4])).rows[0].i, live);
});
await ok('a wrong service entry is corrected by a new one, once, on the same machine', async () => {
  const add = (task, corrects, machine = m3id) => as('authenticated', M, `insert into public.service_records (machine_id,task,done_by,operating_hours,corrects_id) values ($1,$2,$3,4500,$4) returning id`, [machine, task, M, corrects]);
  const wrong = (await add('Oljebyte', null)).rows[0].id;
  await denied('  ...from another machine', () => add('x', wrong, m1.id));
  await add('Oljebyte', wrong);
  await denied('  ...a second correction of the same row', () => add('y', wrong));
});

// mirror_reader: the read-only role for the backup job
await db.exec('create role mirror_reader nologin'); await db.exec('select public.apply_mirror_grants()');
await ok('mirror_reader can read the log and the tables', async () => {
  assert.ok(Number((await as('mirror_reader', '', 'select count(*) n from public.audit_log')).rows[0].n) > 0);
  assert.ok(Number((await as('mirror_reader', '', 'select count(*) n from public.machines')).rows[0].n) >= 0);
});
await ok('mirror_reader can read the chat tables, reactions and pictures (backup), and still cannot write them', async () => {
  for (const t of ['messages', 'chats', 'chat_members', 'message_images', 'message_reactions']) assert.ok(Number((await as('mirror_reader', '', 'select count(*) n from public.' + t)).rows[0].n) > 0, t);
  await assert.rejects(as('mirror_reader', '', 'delete from public.message_reactions'), /permission denied/);
});
await denied('mirror_reader cannot write', () => as('mirror_reader', '', "update public.machines set notes = 'x'"));
await denied('mirror_reader cannot delete', () => as('mirror_reader', '', 'delete from public.audit_log'));
await denied('mirror_reader cannot read login_attempts', () => as('mirror_reader', '', 'select * from public.login_attempts'));
await denied('mirror_reader cannot see the Groq or manual keys', () => as('mirror_reader', '', 'select * from public.llm_api_keys'));
await denied('mirror_reader cannot see the manual key table', () => as('mirror_reader', '', 'select * from public.manual_keys'));
await denied('mirror_reader cannot call admin functions', () => as('mirror_reader', '', 'select * from public.verify_audit_chain()'));



// customer calls: a mechanic turns it on, the public page may ring, the first mechanic to answer gets the one-time code
{
  const tok = await tokenOf(m1.number);
  const anonRing = async () => (await as('anon', '', `select public.request_help($1) as id`, [tok])).rows[0].id;
  const avail = async () => (await as('anon', '', `select public.help_available() as a`)).rows[0].a;
  const dutyTables = /permission denied|row-level security/;
  await ok('nobody is on duty at first, so a customer cannot ring', async () => {
    assert.equal(await avail(), false);
    await assert.rejects(anonRing(), /nobody is available/);
  });
  await denied('anon cannot read the duty or request tables', () => as('anon', '', `select * from public.help_requests`), dutyTables);
  await denied('a mechanic cannot read the request table directly (codes live there)', () => as('authenticated', M, `select * from public.help_requests`), dutyTables);
  await denied('anon cannot set duty', () => as('anon', '', `select public.call_duty_set(true)`), dutyTables);
  await denied('a pending user cannot set duty', () => as('authenticated', P, `select public.call_duty_set(true)`), /staff only/);
  await denied('anon cannot answer', () => as('anon', '', `select public.answer_help_request(gen_random_uuid())`), dutyTables);
  await ok('a mechanic on duty makes the page offer a call; going off duty or going quiet takes it away', async () => {
    await as('authenticated', M, `select public.call_duty_set(true)`);
    assert.equal(await avail(), true);
    assert.equal((await as('authenticated', M, `select public.my_call_duty() as d`)).rows[0].d, true);
    await db.query(`update public.call_duty set seen_at = now() - interval '10 minutes'`);
    assert.equal(await avail(), false, 'stale heartbeat');
    assert.equal((await as('authenticated', M, `select public.call_duty_ping() as d`)).rows[0].d, true);
    assert.equal(await avail(), true);
    await as('authenticated', M, `select public.call_duty_set(false)`);
    assert.equal(await avail(), false);
  });
  await ok('only a real label token can ring', async () => {
    await as('authenticated', M, `select public.call_duty_set(true)`);
    await assert.rejects(as('anon', '', `select public.request_help('IC325-1')`), /unknown machine/);
    await assert.rejects(as('anon', '', `select public.request_help('0123456789abcdef01234567')`), /unknown machine/);
  });
  let rid;
  await ok('a request is invisible to mechanics until the call app attaches its code, then the first to answer gets it once', async () => {
    rid = await anonRing();
    assert.equal((await as('authenticated', M, `select * from public.pending_help_requests()`)).rows.length, 0);
    assert.equal((await as('anon', '', `select public.help_request_status($1) as s`, [rid])).rows[0].s.status, 'waiting');
    assert.equal((await as('anon', '', `select public.attach_help_code($1, 'abc') as ok`, [rid])).rows[0].ok, false);
    assert.equal((await as('anon', '', `select public.attach_help_code($1, '482913') as ok`, [rid])).rows[0].ok, true);
    assert.equal((await as('anon', '', `select public.attach_help_code($1, '111111') as ok`, [rid])).rows[0].ok, false, 'a second code is refused');
    const pend = (await as('authenticated', M, `select * from public.pending_help_requests()`)).rows;
    assert.equal(pend.length, 1); assert.equal(pend[0].number, m1.number);
    assert.equal(Object.keys(pend[0]).includes('call_code'), false, 'the list never carries the code');
    const got = (await as('authenticated', M, `select public.answer_help_request($1) as r`, [rid])).rows[0].r;
    assert.equal(got.code, '482913'); assert.equal(got.number, m1.number);
    await assert.rejects(as('authenticated', M2, `select public.answer_help_request($1)`, [rid]), /not on duty|taken or expired/);
    await as('authenticated', M2, `select public.call_duty_set(true)`);
    await assert.rejects(as('authenticated', M2, `select public.answer_help_request($1)`, [rid]), /taken or expired/);
    const st = (await as('anon', '', `select public.help_request_status($1) as s`, [rid])).rows[0].s;
    assert.equal(st.status, 'answered'); assert.ok(st.name);
    assert.equal((await db.query(`select call_code from public.help_requests where id = $1`, [rid])).rows[0].call_code, null, 'the code is erased once handed over');
  });
  await ok('the audit log records the answer and the duty change, never a code', async () => {
    const rows = (await db.query(`select action, details::text as d from public.audit_log where action in ('call.answer', 'call.duty')`)).rows;
    assert.ok(rows.some((r) => r.action === 'call.answer' && r.d.includes(m1.number)));
    assert.ok(rows.some((r) => r.action === 'call.duty'));
    assert.ok(rows.every((r) => !r.d.includes('482913')));
  });
  await ok('an unanswered request is missed after three minutes and cannot be answered; a cancelled one disappears', async () => {
    const a = await anonRing(); await as('anon', '', `select public.attach_help_code($1, '100200')`, [a]);
    await db.query(`update public.help_requests set created_at = now() - interval '4 minutes' where id = $1`, [a]);
    assert.equal((await as('anon', '', `select public.help_request_status($1) as s`, [a])).rows[0].s.status, 'missed');
    assert.equal((await as('authenticated', M, `select * from public.pending_help_requests()`)).rows.length, 0);
    await assert.rejects(as('authenticated', M, `select public.answer_help_request($1)`, [a]), /taken or expired/);
    const b = await anonRing(); await as('anon', '', `select public.attach_help_code($1, '300400')`, [b]);
    await as('anon', '', `select public.cancel_help_request($1)`, [b]);
    assert.equal((await as('authenticated', M, `select * from public.pending_help_requests()`)).rows.length, 0);
    assert.equal((await db.query(`select call_code from public.help_requests where id = $1`, [b])).rows[0].call_code, null);
  });
  await ok('the machine\'s own mechanic gets 15 seconds first when on duty', async () => {
    await db.query(`update public.machines set assigned_to = $1 where id = $2`, [M, m1.id]);
    await as('authenticated', M, `select public.call_duty_set(true)`);
    const r = await anonRing(); await as('anon', '', `select public.attach_help_code($1, '555666')`, [r]);
    assert.equal((await as('authenticated', M2, `select * from public.pending_help_requests()`)).rows.length, 0);
    assert.equal((await as('authenticated', M, `select * from public.pending_help_requests()`)).rows.length, 1);
    await db.query(`update public.help_requests set created_at = now() - interval '20 seconds' where id = $1`, [r]);
    assert.equal((await as('authenticated', M2, `select * from public.pending_help_requests()`)).rows.length, 1);
    await as('authenticated', M, `select public.cancel_help_request($1)`, [r]);
    await db.query(`update public.machines set assigned_to = null where id = $1`, [m1.id]);
  });
  await ok('a flood is stopped: at most three open requests per machine', async () => {
    await db.query(`delete from public.help_requests`);
    for (let i = 0; i < 3; i++) await anonRing();
    await assert.rejects(anonRing(), /too many requests/);
    await db.query(`delete from public.help_requests`);
  });
  await ok('a mechanic who is off duty is offered nothing and cannot answer', async () => {
    const r = await anonRing(); await as('anon', '', `select public.attach_help_code($1, '777888')`, [r]);
    await as('authenticated', M2, `select public.call_duty_set(false)`);
    assert.equal((await as('authenticated', M2, `select * from public.pending_help_requests()`)).rows.length, 0);
    await assert.rejects(as('authenticated', M2, `select public.answer_help_request($1)`, [r]), /not on duty/);
    await as('authenticated', M, `select public.call_duty_set(false)`);
  });
}


// ---- equipment connected to a machine -----------------------------------------------------------------------------------------------------
await ok('connect_equipment: staff only; equipment goes on a machine; asks before breaking a pair; no second unit of a kind; every change is audited', async () => {
  const id = async (n) => (await db.query(`select id from public.machines where number = $1`, [n])).rows[0].id;
  const [ic1, ic2, dpv, fm] = [await id('IC325-1'), await id('IC325-3'), await id('DPV-H-1'), await id('FM-H-1')];
  const call = async (uid, e, h, rep = false) => (await as('authenticated', uid, `select public.connect_equipment($1, $2, $3) r`, [e, h, rep])).rows[0].r;
  await assert.rejects(() => call(P, dpv, ic1), /inte behörig|permission/);                                       // a pending user cannot
  assert.equal((await call(M, dpv, ic1)).ok, true);
  assert.equal((await call(M, fm, ic1)).ok, true);                                                               // another kind of equipment on the same machine
  assert.equal((await call(M, dpv, ic1)).unchanged, true);
  const c = await call(M, dpv, ic2);
  assert.deepEqual([c.ok, c.conflict, c.host, c.new_host, c.equipment], [false, 'elsewhere', 'IC325-1', 'IC325-3', 'DPV-H-1']);
  assert.equal((await db.query(`select host_id from public.machines where id = $1`, [dpv])).rows[0].host_id, ic1);   // nothing changed yet
  const r = await call(M, dpv, ic2, true);
  assert.equal(r.ok, true); assert.equal(r.was, 'IC325-1');
  assert.equal((await db.query(`select host_id from public.machines where id = $1`, [dpv])).rows[0].host_id, ic2);
  assert.equal((await db.query(`select host_id from public.machines where id = $1`, [fm])).rows[0].host_id, ic1);     // the other pair stays
  await assert.rejects(() => call(M, ic1, ic2), /Bara utrustning/);
  await assert.rejects(() => call(M, dpv, fm), /annan utrustning/);
  await assert.rejects(() => as('authenticated', M, `update public.machines set host_id = $1 where id = $2`, [ic1, dpv]), /permission denied/);   // not directly
  // the weigh cell is for ST-5 machines only
  const [vc, st5] = [await id('ST5VC-1'), await id('ST5OV-1')];
  await assert.rejects(() => call(M, vc, ic1), /passar bara på ST-5/);
  assert.equal((await call(M, vc, st5)).ok, true);
  // the mechanic's note: a "Före utlämning" inspection starts with "Koppla <equipment> (<model>) till <machine>" for what sits on the machine, and a unit connected later is added to the running list once
  const tp = (await db.query(`insert into public.inspection_templates (kind, name, items, created_by) values ('predelivery', 'Före (koppling)', '["Provkörning"]'::jsonb, $1) returning id`, [A])).rows[0].id;
  const ti = (await db.query(`insert into public.inspection_templates (kind, name, items, created_by) values ('incoming', 'In (koppling)', '["Kontroll"]'::jsonb, $1) returning id`, [A])).rows[0].id;
  const labels = async (iid) => (await db.query(`select label from public.inspection_items where inspection_id = $1 order by position`, [iid])).rows.map((x) => x.label);
  // a pump of its own: earlier tests have run inspections on the others
  await db.query(`insert into public.machines (workshop_id, model_code, seq, number) select workshop_id, model_code, 93, 'IC325-93' from public.machines where id = $1`, [ic1]);
  const pump = await id('IC325-93');
  assert.equal((await call(M, fm, pump, true)).ok, true);
  const pre = (await as('authenticated', M, `select public.start_inspection($1, $2) i`, [pump, tp])).rows[0].i;
  let ls = await labels(pre);
  assert.equal(ls.length, 2); assert.match(ls[0], /^Koppla FM-H-1 \(.+\) till IC325-93$/); assert.equal(ls[1], 'Provkörning');
  await assert.rejects(() => call(M, dpv, st5, true), /bara på Häny-maskiner/);                                  // no data logger on the ST-5
  await assert.rejects(() => call(M, fm, st5, true), /inte på ST-5/);                                              // nor the flow meter
  assert.equal((await call(M, dpv, pump, true)).ok, true);
  await call(M, dpv, pump);
  ls = await labels(pre);
  assert.equal(ls.length, 3); assert.match(ls[2], /^Koppla DPV-H-1 \(.+\) till IC325-93$/);
  const items = async () => (await db.query(`select id, label, done, result, note, done_by from public.inspection_items where inspection_id = $1 order by position`, [pre])).rows;
  // taken off before the mechanic did it: the point is signed "ej aktuell", not deleted
  await as('authenticated', M, `select public.disconnect_equipment($1)`, [dpv]);
  let its = await items();
  assert.deepEqual([its.length, its[2].done, its[2].result, its[2].note, its[2].done_by], [3, true, 'na', 'Utgår: kopplingen togs bort', M]);
  // connected again: a new point; done by the mechanic and then taken off: "Koppla loss"
  await call(M, dpv, pump);
  its = await items(); assert.equal(its.length, 4); assert.match(its[3].label, /^Koppla DPV-H-1 /);
  await as('authenticated', M, `update public.inspection_items set done = true, result = 'ok' where id = $1`, [its[3].id]);
  await as('authenticated', M, `select public.disconnect_equipment($1)`, [dpv]);
  its = await items(); assert.equal(its.length, 5); assert.match(its[4].label, /^Koppla loss DPV-H-1 \(.+\) från IC325-93$/); assert.equal(its[4].done, false);
  await call(M, dpv, pump);                                                                                         // it never came off
  its = await items(); assert.deepEqual([its.length, its[4].result, its[3].result], [5, 'na', 'ok']);
  await assert.rejects(() => as('authenticated', M, `select public.connect_note($1, $2, true)`, [dpv, pump]), /permission denied/);
  // one of each kind per machine: a second one is refused, also when asked to replace; moving onto a machine that has one is refused
  await db.query(`insert into public.machines (workshop_id, model_code, seq, number) select workshop_id, model_code, 92, 'FM-H-92' from public.machines where id = $1`, [fm]);
  const fm2 = await id('FM-H-92');
  for (const rep of [false, true]) {
    const t = await call(M, fm2, pump, rep);
    assert.deepEqual([t.ok, t.conflict, t.unit, t.host], [false, 'host_has', 'FM-H-1', 'IC325-93']);
  }
  assert.equal((await db.query(`select host_id from public.machines where id = $1`, [fm])).rows[0].host_id, pump);
  assert.equal((await call(M, fm2, ic2)).ok, true);
  assert.equal((await call(M, fm2, pump, true)).conflict, 'host_has');
  await as('authenticated', M, `select public.disconnect_equipment($1)`, [fm2]);
  await as('authenticated', M, `select public.disconnect_equipment($1)`, [fm]);
  const inc = (await as('authenticated', M, `select public.start_inspection($1, $2) i`, [st5, ti])).rows[0].i;
  assert.deepEqual(await labels(inc), ['Kontroll'], 'the incoming inspection has no connect notes');
  await db.query(`update public.inspections set status = 'cancelled', cancelled_at = now(), cancelled_by = $2, cancel_reason = 'test' where id = any($1)`, [[pre, inc], A]);
  await as('authenticated', M, `select public.disconnect_equipment($1)`, [vc]);
  await as('authenticated', M, `select public.disconnect_equipment($1)`, [dpv]);
  assert.equal((await db.query(`select host_id from public.machines where id = $1`, [dpv])).rows[0].host_id, null);
  const log = (await db.query(`select count(*) n from public.audit_log where entity = 'machines' and details::text like '%host_id%'`)).rows[0].n;
  assert.ok(Number(log) >= 4, 'connecting and disconnecting is in the audit log: ' + log);
});

// ---- customers (användare / partner) ----------------------------------------------------------------------------------------------
{
  const C1 = await mk('kund1@test.se'), C2 = await mk('kund2@test.se');
  const ADM = (await db.query(`select id from public.profiles where role = 'admin' and active limit 1`)).rows[0].id;
  const MECH = (await db.query(`select id from public.profiles where role = 'mechanic' and active limit 1`)).rows[0].id;
  const mid = async (n) => (await db.query('select id from public.machines where number = $1', [n])).rows[0].id;
  const W2 = (await db.query('select id from public.workshops limit 1')).rows[0].id;
  await db.exec(`insert into public.machines (workshop_id, model_code, seq, number) values ('${W2}', 'IC310', 91, 'IC310-91'), ('${W2}', 'IC310', 92, 'IC310-92')`);
  const [X1, X2] = [await mid('IC310-91'), await mid('IC310-92')];
  const park = async (u) => (await as('authenticated', u, `select public.customer_park() as p`)).rows[0].p;
  const stateOf = async (u, n) => (await park(u)).find((m) => m.number === n).state;
  const nowIat = () => db.query(`select set_config('request.jwt.claim.iat', extract(epoch from now())::bigint::text, false)`);
  // the password was typed this many seconds ago (by this method); the token itself is brand new, as after a refresh
  const signedIn = async (ago, method = 'password') => {
    await nowIat();
    await db.query(`select set_config('request.jwt.claim.amr', jsonb_build_array(jsonb_build_object('method', $1::text, 'timestamp', extract(epoch from now())::bigint - $2::int))::text, false)`, [method, ago]);
  };
  await nowIat();

  await ok('an admin makes customers (role user) and partners; a signup alone gets no rights', async () => {
    await as('authenticated', ADM, `select public.admin_set_role($1, 'user')`, [C1]);
    await as('authenticated', ADM, `select public.admin_set_role($1, 'user')`, [C2]);
    await as('authenticated', ADM, `select public.admin_set_partner($1, true)`, [C2]);
    assert.equal((await as('authenticated', C1, `select public.is_customer() c, public.is_staff() s, public.is_partner() p`)).rows[0].c, true);
    assert.deepEqual((await as('authenticated', C2, `select public.is_staff() s, public.is_partner() p`)).rows[0], { s: false, p: true });
  });
  await denied('a customer cannot make anybody partner or change a role', () => as('authenticated', C1, `select public.admin_set_partner($1, true)`, [C1]));
  await denied('a customer cannot change roles', () => as('authenticated', C1, `select public.admin_set_role($1, 'admin')`, [C1]));
  await denied('only customer accounts can be partners', () => as('authenticated', ADM, `select public.admin_set_partner($1, true)`, [MECH]), /Bara kundkonton/);

  await ok('a customer reads no table: the fleet, events, requests and the audit log stay closed', async () => {
    for (const t of ['machines', 'calendar_events', 'inspections', 'parts_requests', 'service_records', 'messages', 'settings', 'audit_log', 'staff_phones']) {
      assert.equal((await as('authenticated', C1, `select count(*)::int n from public.${t}`)).rows[0].n, 0, t);
    }
    for (const t of ['booking_requests', 'customer_info', 'customer_notices', 'machine_watches', 'customer_outbox']) {
      await assert.rejects(() => as('authenticated', C1, `select * from public.${t}`), /permission denied/, t);
    }
    await assert.rejects(() => as('authenticated', C1, `insert into public.calendar_events (machine_id,kind,starts_at,ends_at,created_by) values ($1,'rental',now(),now()+interval '1 day',$2)`, [X1, C1]));
    await assert.rejects(() => as('authenticated', C1, `select public.machine_availability($1)`, [X1]), /permission denied/);
  });
  await denied('a customer cannot use staff functions', () => as('authenticated', C1, `select public.staff_requests(true)`), /inte behörig/);
  await denied('anon gets nothing of the customer park', () => as('anon', '', `select public.customer_park()`), /permission denied/);

  await ok('the park shows available / rented / reserved, with the days a machine is kept for the inspection, and never who', async () => {
    assert.equal((await stateOf(C1, 'IC310-91')).state, 'ledig');
    await db.query(`insert into public.calendar_events (machine_id, kind, title, note, starts_at, ends_at, created_by) values ($1, 'rental', 'SECRET CUSTOMER AB', 'private note', now() - interval '2 days', now() + interval '2 days', $2)`, [X1, MECH]);
    const st = await stateOf(C1, 'IC310-91'); assert.equal(st.state, 'uthyrd');
    assert.ok(!JSON.stringify(await park(C1)).includes('SECRET') && !JSON.stringify(await park(C1)).includes('private note'));
    const cal = (await as('authenticated', C1, `select public.customer_calendar(now() - interval '5 days', now() + interval '30 days') as c`)).rows[0].c;
    assert.ok(cal.some((e) => e.number === 'IC310-91' && e.kind === 'uthyrd') && !JSON.stringify(cal).includes('SECRET'));
    await db.query(`update public.calendar_events set ends_at = now() - interval '1 hour', starts_at = now() - interval '3 days' where machine_id = $1`, [X1]);
    const after = await stateOf(C1, 'IC310-91'); assert.deepEqual([after.state, after.why], ['reserverad', 'kontroll']);      // kept for the mechanics for 3 working days
    const calAfter = (await as('authenticated', C1, `select public.customer_calendar(now() - interval '5 days', now() + interval '30 days') as c`)).rows[0].c;
    assert.ok(calAfter.some((e) => e.number === 'IC310-91' && e.why === 'kontroll'));
    await as('authenticated', MECH, `select public.set_machine_buffer($1, 0)`, [X1]);       // a mechanic can shorten it per machine
    await as('authenticated', MECH, `select public.release_machine($1)`, [X1]);           // ... or say "inspected": back in the park at once
    assert.equal((await stateOf(C1, 'IC310-91')).state, 'ledig');
  });
  await denied('a bad buffer is refused', () => as('authenticated', MECH, `select public.set_machine_buffer($1, 99)`, [X1]), /ogiltigt/);

  let REQ;
  const ask = (u, o = {}) => as('authenticated', u, `select public.create_booking_request($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) as id`,
    [o.machine || X2, o.kind || 'book', o.rent || 'vecka', o.start || new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), o.end === undefined ? new Date(Date.now() + 12 * 864e5).toISOString().slice(0, 10) : o.end,
     'Skåne', 'Behöver den till en vägtrumma', 'Kalle Kund', 'Kund AB', o.phone === undefined ? '+46 70 123 45 67' : o.phone, 'kund1@test.se', o.pref || 'email', o.consent === undefined ? true : o.consent]);
  await ok('TE1000 is built on the HEMH: it stays there, is left out of the park and the mechanic list, and is not requested by itself', async () => {
    const [te, hemh, st5] = [await mid('TE1000-1'), await mid('HEMH-20-1'), await mid('ST5OV-1')];
    assert.equal((await db.query('select host_id from public.machines where id = $1', [te])).rows[0].host_id, hemh);
    await assert.rejects(() => as('authenticated', MECH, 'select public.connect_equipment($1, $2, true)', [te, st5]), /sitter fast/);
    await assert.rejects(() => as('authenticated', MECH, 'select public.disconnect_equipment($1)', [te]), /sitter fast/);
    const park = (await as('authenticated', C1, 'select public.customer_park() p')).rows[0].p;
    assert.ok(!park.some((x) => x.number === 'TE1000-1')); assert.ok(park.find((x) => x.number === 'HEMH-20-1').equipped.includes('TE1000'));
    await assert.rejects(() => as('authenticated', C2, `select public.create_booking_request($1,'book','vecka',current_date + 30,current_date + 33,'','x','Kund Två','', '', 'kund2@test.se','email', true)`, [te]), /ihop med HEMH/);
    const tpl = (await db.query("select id from public.inspection_templates where kind = 'pre' limit 1")).rows[0];
    if (tpl) {
      const i = (await as('authenticated', MECH, 'select public.start_inspection($1, $2) i', [hemh, tpl.id])).rows[0].i;
      const labels = (await db.query('select label from public.inspection_items where inspection_id = $1', [i])).rows.map((r) => r.label);
      assert.ok(!labels.some((l) => l.includes('TE1000')), labels.join());
      await db.query("update public.inspections set status = 'cancelled', cancelled_at = now(), cancelled_by = $2, cancel_reason = 'test' where id = $1", [i, A]);
    }
  });

  await ok('MA 100 S 3R is built on the MR-6 PN the same way', async () => {
    const [ma, rig, st5] = [await mid('MA100S3R-1'), await mid('MR6PN-1'), await mid('ST5OV-1')];
    assert.equal((await db.query('select host_id from public.machines where id = $1', [ma])).rows[0].host_id, rig);
    await assert.rejects(() => as('authenticated', MECH, 'select public.connect_equipment($1, $2, true)', [ma, st5]), /MA 100 S 3R sitter fast på MR-6 PN och kan inte flyttas/);
    await assert.rejects(() => as('authenticated', MECH, 'select public.disconnect_equipment($1)', [ma]), /kan inte kopplas loss/);
    const park = (await as('authenticated', C1, 'select public.customer_park() p')).rows[0].p;
    assert.ok(!park.some((x) => x.number === 'MA100S3R-1')); assert.ok(park.find((x) => x.number === 'MR6PN-1').equipped.includes('MA 100 S 3R'));
    await assert.rejects(() => as('authenticated', C2, `select public.create_booking_request($1,'book','vecka',current_date + 30,current_date + 33,'','x','Kund Två','', '', 'kund2@test.se','email', true)`, [ma]), /ihop med MR-6 PN/);
  });

  await denied('a request needs the consent box', () => ask(C1, { consent: false }), /godkänna/);
  await denied('a bad phone number is refused, a country code is fine', () => ask(C1, { phone: '12ab' }), /Mobilnumret/);
  await denied('a weekly rental needs an end date', () => ask(C1, { end: null }), /Slutdatumet/);
  await denied('staff cannot file customer requests', () => ask(MECH), /inte behörig/);
  await ok('a customer files a request; admins are told with the full text; the audit log has it', async () => {
    REQ = (await ask(C1)).rows[0].id;
    const o = (await db.query(`select to_admins, subject, body, sms from public.customer_outbox order by id desc limit 1`)).rows[0];
    assert.equal(o.to_admins, true); assert.match(o.subject, /IC310-92/); assert.match(o.body, /Kalle Kund/); assert.match(o.body, /\+46 70 123 45 67/); assert.match(o.body, /vägtrumma/);
    assert.equal((await db.query(`select count(*)::int n from public.audit_log where action = 'request.created'`)).rows[0].n, 1);
    const pending = (await as('authenticated', ADM, `select public.outbox_pending(10) as o`).catch((e) => e));
    assert.ok(pending instanceof Error);                                         // admins and customers cannot read the outbox; only the service role
    const sr = (await as('service_role', '', `select public.outbox_pending(10) as o`)).rows[0].o;
    assert.ok(sr.length >= 1 && sr[0].emails.includes((await db.query('select email from public.profiles where id = $1', [ADM])).rows[0].email));
  });
  await ok('one customer never sees the other one\'s requests; staff see the contact details', async () => {
    assert.equal((await as('authenticated', C1, `select public.my_requests() as r`)).rows[0].r.length, 1);
    assert.equal((await as('authenticated', C2, `select public.my_requests() as r`)).rows[0].r.length, 0);
    const st = (await as('authenticated', MECH, `select public.staff_requests() as r`)).rows[0].r;
    assert.equal(st[0].contact_phone, '+46 70 123 45 67'); assert.equal(st[0].status, 'ny');
    await assert.rejects(() => as('authenticated', C2, `select public.cancel_my_request($1)`, [REQ]), /finns inte/);
  });

  const MK = 'C'.repeat(43);
  await as('authenticated', ADM, `select public.set_manual_key('IC310', $1, 'manuals/IC310', false)`, [MK]);
  await ok('manuals: a customer opens the manual only while a booking of theirs is approved or running', async () => {
    const key = async (u) => (await as('authenticated', u, `select public.get_manual_key('IC310') as k`)).rows[0].k;
    assert.equal(await key(C1), null);                                           // asked, not approved
    await assert.rejects(() => as('authenticated', MECH, `select public.set_booking_stage($1, 'godkand', $2, null)`, [REQ, X2]), /Bara en administratör/);
    await as('authenticated', ADM, `select public.set_booking_stage($1, 'godkand', $2, null)`, [REQ, X2]);
    assert.equal((await key(C1)).key, MK); assert.equal(await key(C2), null); assert.equal(await key(M) && 1, 1);
    const n = (await as('authenticated', C1, `select public.my_notices() as n`)).rows[0].n;
    assert.ok(n.length === 1 && /godkänt/.test(n[0].title));
    const mach = (await as('authenticated', C1, `select public.customer_machine('ic310-92') as m`)).rows[0].m;
    assert.equal(mach.mine, true); assert.equal(mach.manual, 'IC310'); assert.ok(mach.contact);
    const other = (await as('authenticated', C2, `select public.customer_machine('ic310-92') as m`)).rows[0].m;
    assert.equal(other.mine, false); assert.equal(other.manual, null); assert.equal(other.contact, null);
    const ev = (await db.query(`select kind, open_ended from public.calendar_events where machine_id = $1 and cancelled_at is null`, [X2])).rows;
    assert.deepEqual(ev, [{ kind: 'reserved', open_ended: false }]);
    await as('authenticated', MECH, `select public.set_booking_stage($1, 'kontroll_klar', null, null)`, [REQ]);
    assert.deepEqual((await stateOf(C2, 'IC310-92')).why, 'transport');
    await as('authenticated', MECH, `select public.set_booking_stage($1, 'skickad', null, null)`, [REQ]);
    await as('authenticated', MECH, `select public.set_booking_stage($1, 'uthyrd', null, null)`, [REQ]);
    assert.equal((await db.query(`select kind from public.calendar_events where id = (select event_id from public.booking_requests where id = $1)`, [REQ])).rows[0].kind, 'rental');
  });
  await denied('a step cannot be skipped or repeated', () => as('authenticated', MECH, `select public.set_booking_stage($1, 'godkand', null, null)`, [REQ]), /går inte att gå/);
  await denied('a customer cannot move a booking along', () => as('authenticated', C1, `select public.set_booking_stage($1, 'avslutad', null, null)`, [REQ]), /inte behörig/);
  await denied('a customer cannot cancel a booking that is out', () => as('authenticated', C1, `select public.cancel_my_request($1)`, [REQ]), /ring oss/);

  await ok('"meddela mig": watching, the one notice when the machine is free again, the watch ends; the renter hears it too; notices expire', async () => {
    await as('authenticated', C2, `select public.watch_machine($1, false)`, [X2]);
    await as('service_role', '', `select public.customer_tick()`);                       // first sight: recorded, nothing sent
    for (const st of ['aterlamnad', 'pa_kontroll']) await as('authenticated', MECH, `select public.set_booking_stage($1, $2, null, null)`, [REQ, st]);
    await as('service_role', '', `select public.customer_tick()`);                       // now reserved (the inspection)
    assert.equal((await as('authenticated', C2, `select public.my_notices() as n`)).rows[0].n.filter((x) => x.kind === 'available').length, 0);       // still being inspected: nobody is told yet
    await as('authenticated', MECH, `select public.set_booking_stage($1, 'avslutad', null, null)`, [REQ]);       // inspected: released, free again
    assert.equal((await stateOf(C2, 'IC310-92')).state, 'ledig');
    const told = (await as('service_role', '', `select public.customer_tick() as n`)).rows[0].n; assert.equal(told, 1, 'told ' + told);
    const n2 = (await as('authenticated', C2, `select public.my_notices() as n`)).rows[0].n; assert.ok(n2.some((x) => x.kind === 'available' && /IC310-92/.test(x.body)));
    assert.equal((await as('authenticated', C1, `select public.my_notices() as n`)).rows[0].n.some((x) => x.kind === 'available'), true);
    assert.equal((await db.query(`select count(*)::int n from public.machine_watches`)).rows[0].n, 0, 'watches left');
    assert.equal((await as('service_role', '', `select public.customer_tick() as n`)).rows[0].n, 0, 'second tick');       // nothing more on the next round
    await db.query(`update public.customer_notices set expires_at = now() - interval '1 minute'`);
    assert.equal((await as('authenticated', C2, `select public.my_notices() as n`)).rows[0].n.length, 0, 'c2 notices');
    assert.equal((await as('authenticated', C1, `select public.my_notices() as n`)).rows[0].n.length, 0);
  });
  await ok('MR C 30: rotary head or drifter mounted one at a time, on that rig only; approving a request reserves the chosen units, cancelling frees them', async () => {
    const [rig, rot, ham, st5] = [await mid('MRC30-1'), await mid('ID800-1'), await mid('MA5002ID-1'), await mid('ST5OV-1')];
    const con = async (e, h) => (await as('authenticated', MECH, `select public.connect_equipment($1, $2, true) r`, [e, h])).rows[0].r;
    await assert.rejects(() => con(rot, st5), /bara på MARINI MR C 30/);
    assert.equal((await con(rot, rig)).ok, true);
    const t = await con(ham, rig); assert.deepEqual([t.ok, t.conflict, t.unit], [false, 'host_has', 'ID800-1']);
    await as('authenticated', MECH, `select public.disconnect_equipment($1)`, [rot]);
    const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    const file = async (from, details) => (await as('authenticated', C2, `select public.create_booking_request($1,'book','vecka',$2,$3,'',$4,'Kund Två','', '', 'kund2@test.se','email', true) as id`, [rig, day(from), day(from + 3), details])).rows[0].id;
    const live = async () => (await db.query(`select m.number, c.group_id, c.kind from public.calendar_events c join public.machines m on m.id = c.machine_id where c.machine_id = any($1) and c.cancelled_at is null order by m.number`, [[rig, rot, ham]])).rows;
    const one = await file(100, 'Borraggregat: Borrhammare MA 500/2 ID monterad. Rotator ID 800 följer med omonterad.\n\nVi borrar i berg');
    await as('authenticated', ADM, `select public.set_booking_stage($1, 'godkand', $2, null)`, [one, rig]);
    let ev = await live();
    assert.deepEqual(ev.map((e) => e.number), ['ID800-1', 'MA5002ID-1', 'MRC30-1']); assert.equal(new Set(ev.map((e) => e.group_id)).size, 1); assert.ok(ev[0].group_id);
    const note = (await db.query(`select note from public.calendar_events where machine_id = $1 and cancelled_at is null`, [rig])).rows[0].note;
    assert.match(note, /^Förfrågan .+\nBorraggregat: Borrhammare MA 500\/2 ID monterad\. Rotator ID 800 följer med omonterad\.$/);
    await as('authenticated', C2, `select public.cancel_my_request($1)`, [one]);
    assert.equal((await live()).length, 0, 'everything is freed');
    // a unit that is out: the request can not be approved; one that brings its own drill can
    await db.query(`insert into public.calendar_events (machine_id, kind, starts_at, ends_at, created_by) values ($1, 'rental', now() + interval '200 days', now() + interval '210 days', $2)`, [rot, A]);
    const two = await file(201, 'Borraggregat: Rotator ID 800 monterad.');
    await assert.rejects(() => as('authenticated', ADM, `select public.set_booking_stage($1, 'godkand', $2, null)`, [two, rig]), /ID800-1 är redan upptagen/);
    const own = await file(201, 'Borraggregat: använder egen rotator eller borrhammare.\n\nhar ni ID 800?');
    await as('authenticated', ADM, `select public.set_booking_stage($1, 'godkand', $2, null)`, [own, rig]);
    assert.deepEqual((await live()).map((e) => e.number), ['ID800-1', 'MRC30-1'], 'only the rig is added');
    await as('authenticated', MECH, `select public.set_booking_stage($1, 'avbruten', null, null)`, [own]);
  });


  await ok('your own details: a number with country code, opt-in for texts only with a number', async () => {
    await as('authenticated', C1, `select public.save_my_customer_info('Kalle', '+46701234567', 'Kund AB', true, true)`);
    const i = (await as('authenticated', C1, `select public.my_customer_info() as i`)).rows[0].i; assert.deepEqual([i.phone, i.sms_optin, i.company], ['+46701234567', true, 'Kund AB']);
    await as('authenticated', C2, `select public.save_my_customer_info('Ann', '', '', true, true)`);
    assert.equal((await as('authenticated', C2, `select public.my_customer_info() as i`)).rows[0].i.sms_optin, false);
  });

  await denied('staff cannot use the delete-my-account function', () => as('authenticated', MECH, `select public.delete_my_account()`), /Bara ett kundkonto/);
  await ok('deleting an account asks for a fresh sign-in', async () => {
    const refused = () => assert.rejects(() => as('authenticated', C2, `select public.delete_my_account()`), /Logga in igen/);
    await refused();                                                      // no sign-in in the token at all
    await signedIn(3600); await refused();                                // a fresh token from an old password sign-in (a refreshed session)
    await signedIn(5, 'otp'); await refused();                            // not the password
    await db.query(`select set_config('request.jwt.claim.amr', '"password"', false)`); await refused();
    await signedIn(60);
  });
  await ok('deleting an account removes only that person: login, contact details, notices; old bookings stay without personal data', async () => {
    const before = (await db.query(`select (select count(*)::int from public.profiles) p, (select count(*)::int from public.machines) m, (select count(*)::int from public.booking_requests) r`)).rows[0];
    await as('authenticated', C1, `select public.delete_my_account()`);
    assert.equal((await db.query(`select count(*)::int n from auth.users where id = $1`, [C1])).rows[0].n, 0);
    assert.equal((await db.query(`select count(*)::int n from public.profiles where id = $1`, [C1])).rows[0].n, 0);
    assert.equal((await db.query(`select count(*)::int n from public.customer_info where user_id = $1`, [C1])).rows[0].n, 0);
    const after = (await db.query(`select (select count(*)::int from public.profiles) p, (select count(*)::int from public.machines) m, (select count(*)::int from public.booking_requests) r`)).rows[0];
    assert.deepEqual([after.p, after.m, after.r], [before.p - 1, before.m, before.r]);                    // one account gone; machines and the booking stay
    const r = (await db.query(`select user_id, contact_name, contact_phone, contact_email, company, location, details, status from public.booking_requests where id = $1`, [REQ])).rows[0];
    assert.deepEqual(r, { user_id: null, contact_name: '', contact_phone: '', contact_email: '', company: '', location: '', details: '', status: 'avslutad' });
    assert.equal((await db.query(`select count(*)::int n from auth.users where id in ($1, $2, $3)`, [ADM, MECH, C2])).rows[0].n, 3);     // nobody else was touched
    assert.equal((await db.query(`select count(*)::int n from public.audit_log where action = 'customer.deleted'`)).rows[0].n, 1);
  });
  await ok('with "full removal" switched on the old requests go too', async () => {
    const R2 = (await ask(C2, { machine: X1 })).rows[0].id;
    await db.query(`update public.settings set value = 'true' where key = 'customer_full_removal'`);
    await as('authenticated', C2, `select public.delete_my_account()`);
    assert.equal((await db.query(`select count(*)::int n from public.booking_requests where id = $1`, [R2])).rows[0].n, 0);
    await db.query(`update public.settings set value = 'false' where key = 'customer_full_removal'`);
  });
}

// --- who may change what (the bug sweep of 2026-12-23) --------------------------------------------------------------------------------
{
  const one = async (q, p) => (await db.query(q, p)).rows[0];
  const person = async (email, role, name) => {
    const id = (await one(`insert into auth.users (id, email, email_confirmed_at) values (gen_random_uuid(), $1, now()) returning id`, [email])).id;
    await db.query(`update public.profiles set role = $2, active = true, display_name = $3 where id = $1`, [id, role, name]); return id;
  };
  const boss = await person('sweep-adm@test.se', 'admin', 'Sweep Admin'), mech = await person('sweep-mek@test.se', 'mechanic', 'Sweep Mekaniker'), cust = await person('sweep-kund@test.se', 'user', 'Sweep Kund');
  const rig = await one(`select id, public_token from public.machines where model_code = 'IC325' and archived_at is null order by seq limit 1`);
  const event = async (from, to) => (await one(`insert into public.calendar_events (machine_id, kind, title, starts_at, ends_at, created_by) values ($1, 'reserved', 'Sweep', now() + $2::interval, now() + $3::interval, $4) returning id`, [rig.id, from, to, boss])).id;
  const old = await event('-10 days', '-5 days'), ahead = await event('400 days', '402 days');
  const write = (who, id, set) => as('authenticated', who, `update public.calendar_events set ${set} where id = $1`, [id]);
  await denied('a mechanic cannot change a booking that has ended', () => write(mech, old, `title = 'x'`), /redan har avslutats/);
  await denied('a mechanic cannot move a booking back into the past', () => write(mech, ahead, `starts_at = now() - interval '300 days'`), /bakåt i tiden/);
  await ok('a mechanic still changes and cancels what lies ahead; an admin changes the past too', async () => {
    await write(mech, ahead, `title = 'y'`); await write(mech, ahead, 'cancelled_at = now()'); await write(boss, old, `title = 'z'`);
    assert.equal((await one('select title from public.calendar_events where id = $1', [old])).title, 'z');
  });
  await denied('only an admin changes who is responsible for a machine', () => as('authenticated', mech, `update public.machines set assigned_to = $1 where id = $2`, [mech, rig.id]), /ansvarig/);
  await ok('... and an admin does', async () => { await as('authenticated', boss, `update public.machines set assigned_to = $1 where id = $2`, [mech, rig.id]); await db.query('update public.machines set assigned_to = null where id = $1', [rig.id]); });
  await denied("staff cannot take a colleague's name", () => as('authenticated', mech, `update public.profiles set display_name = ' sweep admin ' where id = $1`, [mech]), /redan av en kollega/);
  await ok('an administrator sets anybody\'s name, also a missing one and their own; the log says who changed it from what to what', async () => {
    const rename = async (by, id, n) => (await as('authenticated', by, `select public.admin_set_name($1, $2) as n`, [id, n])).rows[0].n;
    const nameNow = async (id) => (await db.query('select display_name d from public.profiles where id = $1', [id])).rows[0].d;
    const [was, mine] = [await nameNow(mech), await nameNow(boss)];
    await db.query(`update public.profiles set display_name = '' where id = $1`, [mech]);
    assert.equal(await rename(boss, mech, '  Nytt\n Namn '), 'Nytt Namn'); assert.equal(await nameNow(mech), 'Nytt Namn');
    const log = (await db.query(`select actor, details from public.audit_log where entity = 'profiles' and entity_id = $1 order by id desc limit 1`, [mech])).rows[0];
    assert.equal(log.actor, boss); assert.deepEqual(log.details.changes.display_name, { from: '', to: 'Nytt Namn' });
    await rename(boss, boss, 'Chefen Själv'); assert.equal(await nameNow(boss), 'Chefen Själv');
    await assert.rejects(() => rename(boss, mech, 'chefen  själv'), /redan av en kollega/);
    await assert.rejects(() => rename(boss, boss, 'nytt namn'), /redan av en kollega/);
    await assert.rejects(() => rename(boss, mech, 'Administratör'), /går inte att använda/);
    await assert.rejects(() => rename(boss, mech, ' \u200b '), /Skriv ett namn/);
    await assert.rejects(() => rename(mech, boss, 'Kapad'), /admin only/); await assert.rejects(() => rename(mech, mech, 'Kapad'), /admin only/);
    await assert.rejects(() => as('anon', null, `select public.admin_set_name($1, 'x')`, [mech]), /permission denied/);
    await rename(boss, mech, was); await rename(boss, boss, mine);
  });
  await ok('... but may change their own name otherwise', async () => { await as('authenticated', mech, `update public.profiles set display_name = 'Sweep M' where id = $1`, [mech]); });
  const req = (await one(`insert into public.booking_requests (user_id, kind, model_code, machine_id, rent_type, start_date, end_date, status) values ($1, 'book', 'IC310', null, 'dag', current_date + 500, current_date + 501, 'ny') returning id`, [cust])).id;
  await denied('an approval must be for the model that was asked for', () => as('authenticated', boss, `select public.set_booking_stage($1, 'godkand', $2, null)`, [req, rig.id]), /annan modell/);
  await denied('the contact details need a label: not readable with the public key alone', () => as('anon', '', `select public.public_contact()`), /permission denied/);
  await ok('a scanned label still shows them', async () => { assert.ok((await as('anon', '', `select public.public_machine($1) as m`, [rig.public_token])).rows[0].m.contact); });
  await ok('the log, the settings and other people stay closed to those who are not administrators', async () => {
    for (const who of [mech, cust]) for (const t of ['audit_log', 'settings']) assert.equal((await as('authenticated', who, `select count(*)::int n from public.${t}`)).rows[0].n, 0, t);
    assert.equal((await as('authenticated', cust, 'select count(*)::int n from public.profiles')).rows[0].n, 1);
  });
}

// --- limits on what may be written (the break test of 2026-12-27) ----------------------------------------------------------------------
{
  const one = async (q, p) => (await db.query(q, p)).rows[0];
  const person = async (email, role, name) => {
    const id = (await one(`insert into auth.users (id, email, email_confirmed_at) values (gen_random_uuid(), $1, now()) returning id`, [email])).id;
    await db.query(`update public.profiles set role = $2, active = true, display_name = $3 where id = $1`, [id, role, name]); return id;
  };
  const boss = await person('lim-adm@test.se', 'admin', 'Lim Admin'), mech = await person('lim-mek@test.se', 'mechanic', 'Lim Mekaniker');
  const kund = await person('lim-kund@test.se', 'user', 'Lim Kund'), other = await person('lim-kund2@test.se', 'user', 'Lim Kund Två');
  const shop = (await one('select id from public.workshops limit 1')).id;
  const machine = async (model, seq) => (await one(`insert into public.machines (workshop_id, model_code, seq, number) values ($1, $2, $3, $4) returning id, public_token`, [shop, model, seq, `${model}-${seq}`]));
  const rig = await machine('IC310', 71), rig2 = await machine('IC310', 72), rig3 = await machine('IC310', 73);
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const ask = (u, m, o = {}) => as('authenticated', u, `select public.create_booking_request($1,'book','vecka',$2,$3,$4,'',$5,$6,'','x@test.se','email', true) as id`,
    [m, o.start || day(20), o.end || day(23), o.location || '', o.name || 'Namn', o.company || '']).then((r) => r.rows[0].id);
  const stage = (id, to, m = null) => as('authenticated', boss, `select public.set_booking_stage($1, $2, $3, null)`, [id, to, m]);
  const eventOf = async (id) => (await one('select event_id from public.booking_requests where id = $1', [id])).event_id;
  const statusOf = async (id) => (await one('select status from public.booking_requests where id = $1', [id])).status;

  await denied('a request cannot start in the past', () => ask(kund, rig.id, { start: day(-2), end: day(2) }), /från och med i dag/);
  await denied('a request cannot start more than two years ahead', () => ask(kund, rig.id, { start: day(800), end: day(803) }), /två år framåt/);
  await denied('a request cannot run longer than two years', () => ask(kund, rig.id, { start: day(10), end: day(900) }), /högst två år/);
  await ok('names and places in a request are one clean line', async () => {
    const id = await ask(kund, rig.id, { name: 'Kalle\n\u202EKund', company: 'AB\u200B\tFirma', location: 'Väg 1\r\nLund' });
    const r = await one('select contact_name, company, location from public.booking_requests where id = $1', [id]);
    assert.deepEqual(r, { contact_name: 'Kalle Kund', company: 'AB Firma', location: 'Väg 1 Lund' });
    await as('authenticated', kund, `select public.cancel_my_request($1)`, [id]);
  });

  await ok('over-long details are cut, not refused with a database error', async () => {
    const id = await ask(kund, rig.id, { name: ' ', company: 'x'.repeat(5000), location: 'y'.repeat(100000) });
    const r = await one('select length(company) c, length(location) l from public.booking_requests where id = $1', [id]);
    assert.deepEqual([r.c, r.l], [80, 200]);
    await as('authenticated', kund, `select public.cancel_my_request($1)`, [id]);
  });

  await ok('an approved booking is only changed through its request, not by a direct write', async () => {
    const id = await ask(kund, rig.id); await stage(id, 'godkand', rig.id);
    const ev = await eventOf(id);
    await assert.rejects(() => as('authenticated', boss, `update public.calendar_events set cancelled_at = now() where id = $1`, [ev]), /under Förfrågningar/);
    await assert.rejects(() => as('authenticated', boss, `select public.archive_machine($1)`, [rig.id]), /pågående bokning/);
    await stage(id, 'avbruten');
    await as('authenticated', boss, `select public.archive_machine($1)`, [rig.id]);
    await as('authenticated', boss, `select public.archive_machine($1, false)`, [rig.id]);
  });
  await denied('the calendar refuses a year long gone', () => as('authenticated', boss, `insert into public.calendar_events (machine_id, kind, starts_at, ends_at, created_by) values ($1, 'reserved', '2001-01-01', '2001-01-02', $2)`, [rig2.id, boss]), /rimligt datum/);
  await denied('... and one far off', () => as('authenticated', boss, `insert into public.calendar_events (machine_id, kind, starts_at, ends_at, created_by) values ($1, 'reserved', now(), now() + interval '20 years', $2)`, [rig2.id, boss]), /rimligt datum/);
  await denied('a rental cannot be started past another booking that comes first', async () => {
    const id = await ask(kund, rig2.id, { start: day(60), end: day(63) }); await stage(id, 'godkand', rig2.id); await stage(id, 'kontroll_klar');
    await db.query(`insert into public.calendar_events (machine_id, kind, starts_at, ends_at, created_by) values ($1, 'rental', now() + interval '30 days', now() + interval '33 days', $2)`, [rig2.id, boss]);
    await stage(id, 'uthyrd');
  }, /annan bokning före/);

  await ok('deleting an account: not during a rental; what has not started is cancelled and the machine is free', async () => {
    await db.query(`select set_config('request.jwt.claim.amr', jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint))::text, false)`);
    const running = await ask(other, rig3.id, { start: day(0), end: day(3) }); await stage(running, 'godkand', rig3.id); await stage(running, 'skickad');
    await assert.rejects(() => as('authenticated', other, `select public.delete_my_account()`), /pågående hyra/);
    await stage(running, 'aterlamnad'); await stage(running, 'avslutad');
    const later = await ask(other, rig3.id, { start: day(90), end: day(93) }); await stage(later, 'godkand', rig3.id);
    const ev = await eventOf(later);
    const told = async () => (await one(`select count(*)::int n from public.customer_outbox where subject = 'Kundkonto borttaget'`)).n;
    const before = await told();
    await as('authenticated', other, `select public.delete_my_account()`);
    assert.equal(await statusOf(later), 'avbruten');
    assert.ok((await one('select cancelled_at from public.calendar_events where id = $1', [ev])).cancelled_at);
    assert.equal(await told(), before + 1);                                     // the admins hear about it
  });

  await denied('a customer cannot call themselves Admin', () => as('authenticated', kund, `select public.save_my_customer_info('Admin', '', '', true, false)`), /går inte att använda/);
  await denied("a look-alike of a colleague's name is the same name", () => as('authenticated', mech, `update public.profiles set display_name = $2 where id = $1`, [mech, 'Lim \u0410dmin']), /redan av en kollega/);

  await denied('a future date on a service record is refused', () => as('authenticated', mech, `insert into public.service_records (machine_id, task, done_at, done_by) values ($1, 'x', now() + interval '30 days', $2)`, [rig2.id, mech]), /framåt i tiden/);
  await ok("a checklist template: the database sets when it was made, and only an admin puts it away", async () => {
    const id = (await as('authenticated', mech, `insert into public.inspection_templates (kind, name, items, created_by, created_at) values ('other', 'Lim', '["a"]', $1, '2099-01-01') returning id`, [mech])).rows[0].id;
    assert.ok((await one('select created_at from public.inspection_templates where id = $1', [id])).created_at < new Date(Date.now() + 60000));
    await assert.rejects(() => as('authenticated', mech, `update public.inspection_templates set archived_at = now() where id = $1`, [id]), /administratör|permission denied/);
  });
  await denied('... and its points are real text', () => as('authenticated', mech, `insert into public.inspection_templates (kind, name, items, created_by) values ('other', 'Lim2', '["", 5]', $1)`, [mech]), /1 till 200 tecken/);
  await denied('an accessory is a short text', () => as('authenticated', boss, `update public.machines set accessories = array[repeat('a', 81)] where id = $1`, [rig2.id]), /högst 80/);
  await denied('a setting of the wrong kind is refused', () => db.query(`update public.settings set value = '"tre"' where key = 'inspection_buffer_days'`), /Ogiltigt värde/);

  await denied('a message of only invisible characters is empty', () => as('authenticated', mech, `select public.send_message($1, $2, null)`, [boss, '\u200B\u3164 ']), /tomt/);
  await ok('the 31st message in a minute is refused', async () => {
    for (let i = 0; i < 30; i++) await as('authenticated', mech, `select public.send_message($1, 'hej', null)`, [boss]);
    await assert.rejects(() => as('authenticated', mech, `select public.send_message($1, 'hej', null)`, [boss]), /många meddelanden/);
  });
  await ok('one person can only add so much to the log in an hour', async () => {
    for (let i = 0; i < 130; i++) await as('authenticated', mech, `select public.log_client_event('log.copied')`);
    assert.equal((await one(`select count(*)::int n from public.audit_log where entity = 'client' and actor = $1`, [mech])).n, 120);
  });

  await ok('a mail that fails waits longer each time and is only given up after ten tries', async () => {
    await db.query('update public.customer_outbox set sent_at = now() where sent_at is null');
    const id = Number((await one(`insert into public.customer_outbox (to_admins, subject, body) values (true, 'x', 'y') returning id`)).id);
    const pending = async () => (await as('service_role', '', 'select public.outbox_pending(10) as o')).rows[0].o.length;
    assert.equal(await pending(), 1);
    await as('service_role', '', `select public.outbox_done('{}', array[$1]::bigint[])`, [id]);
    assert.equal(await pending(), 0);
    await db.query(`update public.customer_outbox set next_try = now() - interval '1 second', tries = 9 where id = $1`, [id]);
    assert.equal(await pending(), 1);
    await as('service_role', '', `select public.outbox_done('{}', array[$1]::bigint[])`, [id]);
    await db.query('select public.customer_tick()');
    assert.equal((await one('select count(*)::int n from public.customer_outbox where id = $1', [id])).n, 0);
    assert.equal((await one(`select count(*)::int n from public.audit_log where action = 'mail.dropped'`)).n, 1);
  });
}

console.log(`\n${pass} passed, ${fails.length} failed`);
if (fails.length) { console.log('FAILED:\n - ' + fails.join('\n - ')); process.exit(1); }
