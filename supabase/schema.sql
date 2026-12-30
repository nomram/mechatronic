-- MASKINPARK - database schema (Supabase / Postgres). One file, idempotent: safe to re-run.
-- Run it in the Supabase SQL Editor of the NEW project (never against another app's database).
-- After it: supabase/seed.sql (models, service tasks, inspection templates), then `select bootstrap_first_admin('you@example.com');`
-- once you have created your own user. Verify with supabase/schema_audit.sql.
--
-- WHO CAN DO WHAT
--   anon (not logged in)  : only the public_* functions below - the QR page. Never a table, never a repair history.
--   pending               : a profile with no rights (a new account until an admin assigns a role).
--   mechanic              : reads everything, writes service records, inspections, calendar, notes; cannot add/archive machines,
--                           change roles, import products, or read the audit log.
--   admin                 : everything a mechanic can + machines, models, products, users/roles, settings, reads the audit log.
--                           NOBODY can edit or delete an audit_log row - not even an admin.
--
-- NOTHING IS EVER DELETED: machines, products, events and templates are archived/cancelled (archived_at / cancelled_at);
-- service records and the audit log are insert-only (enforced by triggers AND by having no UPDATE/DELETE grant).

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_trgm with schema extensions;

-- ---------------------------------------------------------------------------------------------------------------------
-- roles and helpers (NULL-proof: no profile -> false, never NULL)
-- ---------------------------------------------------------------------------------------------------------------------
do $$ begin
  if not exists (select 1 from pg_type where typname = 'app_role') then
    create type public.app_role as enum ('pending', 'mechanic', 'admin', 'user');
  end if;
end $$;

create table if not exists public.workshops (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null check (char_length(email) <= 254),
  display_name text not null default '' check (char_length(display_name) <= 60),
  role public.app_role not null default 'pending',
  workshop_id uuid references public.workshops (id),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select p.active and p.role in ('mechanic', 'admin') from public.profiles p where p.id = auth.uid()), false)
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select p.active and p.role = 'admin' from public.profiles p where p.id = auth.uid()), false)
$$;

-- A new auth user gets a profile. Accounts are only made by an administrator (public sign-up is switched off in Supabase Auth), so a user who
-- was INVITED (Authentication > Users > Invite) or added with the e-mail marked confirmed is trusted and starts as a mechanic. Never as an
-- administrator: only another admin can promote someone (admin_set_role, which also refuses a change of your own role). An account that is
-- neither invited nor confirmed - which sign-up would produce if it were ever switched on - stays 'pending' until an admin approves it.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.app_role := 'pending';
begin
  if new.invited_at is not null or new.email_confirmed_at is not null then r := 'mechanic'; end if;
  insert into public.profiles (id, email, display_name, role)
  values (new.id, left(coalesce(new.email, ''), 254), left(coalesce(new.raw_user_meta_data ->> 'display_name', ''), 60), r)
  on conflict (id) do nothing;
  perform public.audit_append('user.created', 'profiles', new.id::text, jsonb_build_object('role', r, 'invited', new.invited_at is not null));
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------------------------------------------------
-- the tamper-evident log: append-only, hash-chained
-- ---------------------------------------------------------------------------------------------------------------------
-- hash = sha256( prev_hash || E'\n' || canon ); canon is the exact text hashed (stored next to it), so any verifier -
-- in SQL (verify_audit_chain), in the browser (modules/hash-chain.js) or in the mirror job - can recompute it.
-- ids are assigned in the trigger (head id + 1, under a lock) so the sequence has NO gaps: a missing id means a missing row.
create table if not exists public.audit_log (
  id bigint primary key,
  ts timestamptz not null,
  actor uuid,
  actor_email text,
  action text not null check (char_length(action) <= 60),
  entity text not null check (char_length(entity) <= 40),
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  prev_hash text not null,
  canon text not null,
  hash text not null
);

create or replace function public.audit_chain_insert() returns trigger
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare head record;
begin
  perform pg_advisory_xact_lock(7241001);
  select a.id, a.hash into head from public.audit_log a order by a.id desc limit 1;
  new.id := coalesce(head.id, 0) + 1;
  new.prev_hash := coalesce(head.hash, repeat('0', 64));
  new.ts := clock_timestamp();
  new.canon := concat_ws(E'\n',
    new.id::text,
    to_char(new.ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    coalesce(new.actor::text, ''),
    coalesce(new.actor_email, ''),
    new.action, new.entity, coalesce(new.entity_id, ''),
    new.details::text);
  new.hash := encode(extensions.digest(new.prev_hash || E'\n' || new.canon, 'sha256'), 'hex');
  return new;
end $$;

create or replace function public.audit_block_change() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'audit_log is append-only: % is not allowed', tg_op using errcode = '42501';
end $$;

drop trigger if exists audit_chain_insert_trg on public.audit_log;
create trigger audit_chain_insert_trg before insert on public.audit_log for each row execute function public.audit_chain_insert();
drop trigger if exists audit_block_update_trg on public.audit_log;
create trigger audit_block_update_trg before update or delete on public.audit_log for each row execute function public.audit_block_change();
drop trigger if exists audit_block_truncate_trg on public.audit_log;
create trigger audit_block_truncate_trg before truncate on public.audit_log for each statement execute function public.audit_block_change();

-- the ONE way to add to the log (internal; the triggers and RPCs below call it)
create or replace function public.audit_append(p_action text, p_entity text, p_entity_id text, p_details jsonb)
returns void language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare who uuid := auth.uid(); mail text;
begin
  if who is not null then select email into mail from public.profiles where id = who; end if;
  insert into public.audit_log (actor, actor_email, action, entity, entity_id, details, prev_hash, canon, hash, ts, id)
  values (who, coalesce(mail, case when who is null then 'system' else '' end), left(p_action, 60), left(p_entity, 40),
          left(p_entity_id, 120), coalesce(p_details, '{}'::jsonb), '', '', '', now(), 0);
end $$;
revoke all on function public.audit_append(text, text, text, jsonb) from public, anon, authenticated;

-- row-change trigger: records what changed (only the changed columns for an update)
create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb; rid text;
begin
  rid := coalesce(to_jsonb(coalesce(new, old)) ->> 'id', to_jsonb(coalesce(new, old)) ->> 'key', to_jsonb(coalesce(new, old)) ->> 'code');
  if tg_op = 'INSERT' then
    d := jsonb_build_object('new', to_jsonb(new));
  elsif tg_op = 'UPDATE' then
    select coalesce(jsonb_object_agg(n.key, jsonb_build_object('from', to_jsonb(old) -> n.key, 'to', n.value)), '{}'::jsonb)
      into d from jsonb_each(to_jsonb(new)) n where to_jsonb(old) -> n.key is distinct from n.value;
    if d = '{}'::jsonb then return new; end if;           -- nothing changed, nothing to log
    d := jsonb_build_object('changes', d);
  else
    d := jsonb_build_object('old', to_jsonb(old));
  end if;
  perform public.audit_append(lower(tg_op), tg_table_name, rid, d);
  return coalesce(new, old);
end $$;

create or replace function public.verify_audit_chain()
returns table (ok boolean, checked bigint, broken_at bigint)
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare r record; prev text := repeat('0', 64); n bigint := 0; expect_id bigint := 1;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  for r in select * from public.audit_log order by id loop
    if r.id <> expect_id or r.prev_hash <> prev
       or r.hash <> encode(extensions.digest(r.prev_hash || E'\n' || r.canon, 'sha256'), 'hex') then
      return query select false, n, r.id; return;
    end if;
    prev := r.hash; n := n + 1; expect_id := expect_id + 1;
  end loop;
  return query select true, n, null::bigint;
end $$;

-- the newest link: harmless to publish (a hash and a number) and exactly what the daily anchoring job stamps
create or replace function public.audit_head() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select jsonb_build_object('id', a.id, 'hash', a.hash, 'at', a.ts) from public.audit_log a order by a.id desc limit 1),
                  jsonb_build_object('id', 0, 'hash', repeat('0', 64), 'at', null))
$$;

-- a staff member's own client-side event (copied the log, exported, ...) - fixed prefix, no free-form action names
create or replace function public.log_client_event(p_action text, p_details jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_action is null or p_action !~ '^[a-z][a-z_.]{0,39}$' then raise exception 'bad action'; end if;
  if pg_column_size(coalesce(p_details, '{}'::jsonb)) > 4000 then raise exception 'details too large'; end if;
  -- the log is never emptied: more than this in an hour from one person is dropped, without an error the app would have to handle
  if (select count(*) from public.audit_log where entity = 'client' and actor = auth.uid() and ts > now() - interval '1 hour') >= 120 then return; end if;
  perform public.audit_append('client.' || p_action, 'client', null, p_details);
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- machines
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.machine_models (
  code text primary key check (code ~ '^[A-Z0-9][A-Z0-9._-]{0,29}$'),
  name text not null check (char_length(name) between 1 and 80),
  manufacturer text not null default '' check (char_length(manufacturer) <= 80),
  manual_url text check (manual_url is null or (char_length(manual_url) <= 2000 and manual_url ~* '^https?://')),
  manual_path text check (manual_path is null or manual_path ~ '^manuals/[A-Za-z0-9._-]{1,40}$'),   -- folder of the encrypted manual in the site
  manual_public boolean not null default false,                                                       -- true = customers on the QR page may open it too
  notes text not null default '' check (char_length(notes) <= 2000),
  created_at timestamptz not null default now()
);

alter table public.machine_models add column if not exists manual_path text check (manual_path is null or manual_path ~ '^manuals/[A-Za-z0-9._-]{1,40}$');
alter table public.machine_models add column if not exists manual_public boolean not null default false;

create table if not exists public.machines (
  id uuid primary key default gen_random_uuid(),
  workshop_id uuid not null references public.workshops (id),
  model_code text not null references public.machine_models (code),
  seq int not null check (seq between 1 and 9999),
  number text not null unique check (number ~ '^[A-Z0-9][A-Z0-9._-]{0,29}-[0-9]{1,4}$'),
  name text not null default '' check (char_length(name) <= 80),
  serial text not null default '' check (char_length(serial) <= 80),
  order_number text not null default '' check (char_length(order_number) <= 80),
  notes text not null default '' check (char_length(notes) <= 4000),
  accessories text[] not null default '{}' check (cardinality(accessories) <= 20),
  assigned_to uuid references public.profiles (id),         -- null = every mechanic is responsible
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (model_code, seq),
  check (number = model_code || '-' || seq::text)
);
create index if not exists machines_workshop_idx on public.machines (workshop_id);

-- Where the machine is: a free-text place and an optional point on the map (OpenStreetMap in the app). Written by hand today
-- (location_source 'manual'); a GPS tracker integration later writes the same columns with source 'gps' through its own function.
-- Equipment (a data logger, a flow meter, a weigh cell) that is connected to a machine: the id of that machine. See connect_equipment() at the end.
alter table public.machines add column if not exists host_id uuid references public.machines (id) on delete set null;
do $$ begin if not exists (select 1 from pg_constraint where conname = 'machines_host_not_self_chk') then alter table public.machines add constraint machines_host_not_self_chk check (host_id is null or host_id <> id); end if; end $$;
create index if not exists machines_host_idx on public.machines (host_id) where host_id is not null;
alter table public.machines add column if not exists location_text text not null default '' check (char_length(location_text) <= 200);
alter table public.machines add column if not exists lat double precision check (lat between -90 and 90);
alter table public.machines add column if not exists lng double precision check (lng between -180 and 180);
alter table public.machines add column if not exists location_source text not null default 'manual' check (location_source in ('manual', 'gps'));
alter table public.machines add column if not exists location_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'machines_lat_lng_pair') then
    alter table public.machines add constraint machines_lat_lng_pair check ((lat is null) = (lng is null));
  end if;
end $$;
-- a change of place by hand is stamped by the database (the app cannot claim another time or a GPS source)
create or replace function public.machines_location_stamp() returns trigger language plpgsql as $$
begin
  if new.location_text is distinct from old.location_text or new.lat is distinct from old.lat or new.lng is distinct from old.lng then
    new.location_source := 'manual'; new.location_at := now();
  end if;
  return new;
end $$;
drop trigger if exists machines_location_stamp_trg on public.machines;
create trigger machines_location_stamp_trg before update on public.machines for each row execute function public.machines_location_stamp();

-- The address in the QR label holds a long random token, not the machine number: a customer can only open the machine whose
-- label they hold and cannot walk through the fleet by editing the address. 24 hex characters = 96 random bits. An admin can
-- replace a token (rotate_machine_token) if a label leaks; the old label then stops working.
alter table public.machines add column if not exists public_token text;
update public.machines set public_token = left(replace(gen_random_uuid()::text, '-', ''), 24) where public_token is null;
alter table public.machines alter column public_token set default left(replace(gen_random_uuid()::text, '-', ''), 24);
alter table public.machines alter column public_token set not null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'machines_public_token_key') then
    alter table public.machines add constraint machines_public_token_key unique (public_token);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'machines_public_token_format') then
    alter table public.machines add constraint machines_public_token_format check (public_token ~ '^[0-9a-f]{24}$');
  end if;
end $$;

create or replace function public.rotate_machine_token(p_id uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare t text;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  t := left(replace(gen_random_uuid()::text, '-', ''), 24);
  update public.machines set public_token = t where id = p_id;
  if not found then raise exception 'unknown machine'; end if;
  return t;
end $$;

-- 1-5 pictures per machine (staff: admins and mechanics). The picture and a small copy are stored as text in the database, so the
-- nightly backup mirror carries them too. Changes go through the functions below only (limit of five, one main picture, order).
create table if not exists public.machine_images (
  id uuid primary key default gen_random_uuid(),
  machine_id uuid not null references public.machines (id),
  position int not null check (position between 1 and 5),
  is_main boolean not null default false,
  photo text not null check (photo ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' and char_length(photo) <= 450000),
  thumb text not null check (thumb ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' and char_length(thumb) <= 70000),
  added_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  constraint machine_images_pos unique (machine_id, position) deferrable initially deferred
);
create unique index if not exists machine_images_one_main on public.machine_images (machine_id) where is_main;

create or replace function public.add_machine_image(p_machine uuid, p_photo text, p_thumb text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int; new_id uuid;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  perform 1 from public.machines where id = p_machine for update;      -- one change at a time per machine
  if not found then raise exception 'unknown machine'; end if;
  select count(*) into n from public.machine_images where machine_id = p_machine;
  if n >= 5 then raise exception 'a machine can have at most 5 pictures'; end if;
  insert into public.machine_images (machine_id, position, is_main, photo, thumb, added_by)
  values (p_machine, n + 1, n = 0, p_photo, p_thumb, auth.uid()) returning id into new_id;
  perform public.audit_append('machine.image_add', 'machines', p_machine::text, jsonb_build_object('image', new_id, 'position', n + 1));
  return new_id;
end $$;

create or replace function public.set_main_machine_image(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare mid uuid;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  select machine_id into mid from public.machine_images where id = p_id;
  if mid is null then raise exception 'unknown picture'; end if;
  perform 1 from public.machines where id = mid for update;
  update public.machine_images set is_main = false where machine_id = mid and is_main;
  update public.machine_images set is_main = true where id = p_id;
  perform public.audit_append('machine.image_main', 'machines', mid::text, jsonb_build_object('image', p_id));
end $$;

-- p_order: ALL the machine's picture ids in the wanted order
create or replace function public.reorder_machine_images(p_machine uuid, p_order uuid[]) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare have uuid[];
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  perform 1 from public.machines where id = p_machine for update;
  select coalesce(array_agg(id order by id), '{}') into have from public.machine_images where machine_id = p_machine;
  if have is distinct from (select coalesce(array_agg(x order by x), '{}') from unnest(p_order) x) then
    raise exception 'the list must hold every picture of the machine exactly once';
  end if;
  update public.machine_images i set position = o.ord from unnest(p_order) with ordinality as o(id, ord) where i.id = o.id;
  perform public.audit_append('machine.image_order', 'machines', p_machine::text, jsonb_build_object('order', p_order));
end $$;

create or replace function public.remove_machine_image(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare mid uuid; was_main boolean;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  select machine_id, is_main into mid, was_main from public.machine_images where id = p_id;
  if mid is null then raise exception 'unknown picture'; end if;
  perform 1 from public.machines where id = mid for update;
  delete from public.machine_images where id = p_id;
  update public.machine_images i set position = r.rn from (select id, row_number() over (order by position) rn from public.machine_images where machine_id = mid) r where i.id = r.id;
  if was_main then update public.machine_images set is_main = true where machine_id = mid and position = 1; end if;
  perform public.audit_append('machine.image_remove', 'machines', mid::text, jsonb_build_object('image', p_id));
end $$;

-- creating a machine: admin only; the number is model code + (highest number EVER issued for the model) + 1, so a retired
-- machine's number is never reused and an old QR label can never point at a different machine
create or replace function public.create_machine(
  p_workshop uuid, p_model text, p_serial text default '', p_name text default '', p_order text default '',
  p_notes text default '', p_accessories text[] default '{}', p_seq int default null)
returns public.machines language plpgsql security definer set search_path = public, pg_temp as $$
declare n int; m public.machines;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(7241002);
  if p_seq is null then
    select coalesce(max(seq), 0) + 1 into n from public.machines where model_code = p_model;
  else
    n := p_seq;
  end if;
  insert into public.machines (workshop_id, model_code, seq, number, name, serial, order_number, notes, accessories)
  values (p_workshop, p_model, n, p_model || '-' || n::text, left(coalesce(p_name, ''), 80), left(coalesce(p_serial, ''), 80),
          left(coalesce(p_order, ''), 80), left(coalesce(p_notes, ''), 4000), coalesce(p_accessories, '{}'))
  returning * into m;
  return m;
end $$;

create or replace function public.archive_machine(p_id uuid, p_archive boolean default true)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  if p_archive and public.machine_has_open_request(p_id) then raise exception 'Maskinen har en pågående bokning från en kund. Avsluta eller avbryt den under Förfrågningar först.' using errcode = 'P0001'; end if;
  update public.machines set archived_at = case when p_archive then coalesce(archived_at, now()) else null end where id = p_id;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- calendar: rentals, services, reservations
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  machine_id uuid not null references public.machines (id),
  kind text not null check (kind in ('rental', 'service', 'reserved')),
  title text not null default '' check (char_length(title) <= 120),
  note text not null default '' check (char_length(note) <= 2000),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  all_day boolean not null default false,
  created_by uuid not null default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  check (ends_at > starts_at),
  check (ends_at - starts_at <= interval '800 days')
);
create index if not exists calendar_events_machine_idx on public.calendar_events (machine_id, starts_at);
create index if not exists calendar_events_time_idx on public.calendar_events (starts_at, ends_at);

-- when is a machine free? Follows chained bookings (one starts before the previous ends) to the real end. A reservation that covers now is not free
-- either ("reserverad"), but a rental, service or running inspection goes first. The same rule as modules/availability.js.
create or replace function public.machine_availability(p_machine uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t timestamptz := now(); e timestamptz; e2 timestamptz; st text; nxt record; kinds text[] := array['rental', 'service'];
begin
  select max(ends_at) into e from public.calendar_events
   where machine_id = p_machine and cancelled_at is null and kind = any (kinds) and starts_at <= t and ends_at > t;
  select starts_at, kind into nxt from public.calendar_events
   where machine_id = p_machine and cancelled_at is null and kind in ('rental', 'service', 'reserved') and starts_at > t order by starts_at limit 1;
  if e is null then
    -- taken in but not checked yet: it is standing in the workshop, so it must not read as free
    if exists (select 1 from public.inspections where machine_id = p_machine and kind = 'incoming' and status in ('open', 'paused')) then
      return jsonb_build_object('state', 'service', 'until', null, 'days_remaining', null, 'next_start', nxt.starts_at, 'next_kind', nxt.kind, 'inspecting', true);
    end if;
    kinds := array['rental', 'service', 'reserved'];
    select max(ends_at) into e from public.calendar_events
     where machine_id = p_machine and cancelled_at is null and kind = any (kinds) and starts_at <= t and ends_at > t;
    if e is null then
      return jsonb_build_object('state', 'ledig', 'until', null, 'days_remaining', null, 'next_start', nxt.starts_at, 'next_kind', nxt.kind);
    end if;
  end if;
  loop
    select max(ends_at) into e2 from public.calendar_events
     where machine_id = p_machine and cancelled_at is null and kind = any (kinds) and starts_at <= e and ends_at > e;
    exit when e2 is null;
    e := e2;
  end loop;
  select case when bool_or(kind = 'service') then 'service' when bool_or(kind = 'rental') then 'uthyrd' else 'reserverad' end into st from public.calendar_events
   where machine_id = p_machine and cancelled_at is null and kind = any (kinds) and starts_at <= t and ends_at > t;
  return jsonb_build_object('state', st, 'until', e, 'days_remaining', greatest(1, ceil(extract(epoch from (e - t)) / 86400)::int),
                            'next_start', nxt.starts_at, 'next_kind', nxt.kind);
end $$;
revoke all on function public.machine_availability(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- service tasks (templates per model) and the append-only record of what was done
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.service_tasks (
  id uuid primary key default gen_random_uuid(),
  model_code text not null references public.machine_models (code),
  task text not null check (char_length(task) between 1 and 400),
  kind text not null default 'recurring' check (kind in ('recurring', 'first', 'asneeded')),
  every_days int check (every_days is null or every_days between 1 and 3650),
  every_months int check (every_months is null or every_months between 1 and 120),
  every_hours int check (every_hours is null or every_hours between 1 and 100000),
  manual text not null default '' check (char_length(manual) <= 200),
  page int check (page is null or page between 1 and 5000),
  verified boolean not null default false,          -- the first batch is an AI extract of the manuals: a person must check it
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists service_tasks_model_idx on public.service_tasks (model_code);

create table if not exists public.service_records (
  id uuid primary key default gen_random_uuid(),
  machine_id uuid not null references public.machines (id),
  task_id uuid references public.service_tasks (id),
  task text not null check (char_length(task) between 1 and 400),
  done_at timestamptz not null default now(),
  done_by uuid not null default auth.uid() references public.profiles (id),
  operating_hours int check (operating_hours is null or operating_hours between 0 and 1000000),
  note text not null default '' check (char_length(note) <= 2000),
  corrects_id uuid references public.service_records (id),   -- a mistake is corrected by a NEW record pointing at the old one
  created_at timestamptz not null default now()
);
create index if not exists service_records_machine_idx on public.service_records (machine_id, done_at desc);

create or replace function public.block_row_change() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception '% on % is not allowed: rows here are insert-only (add a correcting record instead)', tg_op, tg_table_name using errcode = '42501';
end $$;
drop trigger if exists service_records_immutable on public.service_records;
create trigger service_records_immutable before update or delete on public.service_records for each row execute function public.block_row_change();

-- a correction replaces exactly one earlier record of the SAME machine; the old row stays and is shown struck through
create unique index if not exists service_records_corrects_idx on public.service_records (corrects_id) where corrects_id is not null;
create or replace function public.check_service_correction() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.corrects_id is not null and not exists (select 1 from public.service_records where id = new.corrects_id and machine_id = new.machine_id) then
    raise exception 'not allowed: a correction must point at a record of the same machine' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists service_records_correction on public.service_records;
create trigger service_records_correction before insert on public.service_records for each row execute function public.check_service_correction();

-- ---------------------------------------------------------------------------------------------------------------------
-- inspections and their templates - editable for 24 hours, then "set like concrete" (enforced here, not only in the UI)
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.inspection_templates (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('incoming', 'predelivery', 'other')),
  name text not null check (char_length(name) between 1 and 80),
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 60),
  created_by uuid default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

create table if not exists public.inspections (
  id uuid primary key default gen_random_uuid(),
  machine_id uuid not null references public.machines (id),
  template_id uuid references public.inspection_templates (id),
  kind text not null check (kind in ('incoming', 'predelivery', 'other')),
  name text not null check (char_length(name) between 1 and 80),
  status text not null default 'open' check (status in ('open', 'paused', 'done', 'cancelled')),
  paused_at timestamptz,
  started_by uuid not null default auth.uid() references public.profiles (id),
  notes text not null default '' check (char_length(notes) <= 4000),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  cancel_reason text not null default '' check (char_length(cancel_reason) <= 300),
  cancelled_by uuid references public.profiles (id),
  cancelled_at timestamptz
);
create index if not exists inspections_machine_idx on public.inspections (machine_id, created_at desc);
-- one running (or paused) inspection of each type per machine: a second "take in" opens the first one instead
create unique index if not exists inspections_one_live_idx on public.inspections (machine_id, kind) where status in ('open', 'paused');

create table if not exists public.inspection_items (
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null references public.inspections (id),
  position int not null check (position between 0 and 200),
  label text not null check (char_length(label) between 1 and 200),
  done boolean not null default false,
  note text not null default '' check (char_length(note) <= 1000),
  done_by uuid references public.profiles (id),
  done_at timestamptz,
  result text check (result is null or result in ('ok', 'fault', 'na')),     -- what the signer found; null while unsigned
  note_by uuid references public.profiles (id),                              -- who wrote the note (not necessarily who signed)
  note_at timestamptz,
  unique (inspection_id, position)
);

create or replace function public.lock_templates() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then raise exception 'templates are never deleted (archive instead)' using errcode = '42501'; end if;
  if now() >= old.created_at + interval '24 hours'
     and (new.items is distinct from old.items or new.name is distinct from old.name or new.kind is distinct from old.kind) then
    raise exception 'this template is locked: it could only be edited for 24 hours after it was created' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists inspection_templates_lock on public.inspection_templates;
create trigger inspection_templates_lock before update or delete on public.inspection_templates for each row execute function public.lock_templates();

-- The rules for a running inspection (see js/pages/machine.js): it can be PAUSED and resumed (work waits for parts, or for tomorrow) and is only
-- finished when every point is signed. Each point is signed by whoever ticks it (done_by / done_at are set HERE, never by the client) and
-- is "set like concrete" 24 hours after ITS signature - an unsigned point stays open for as long as the inspection runs. A finished
-- inspection can never change again.
create or replace function public.lock_inspections() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then raise exception 'inspections are never deleted' using errcode = '42501'; end if;
  if old.status = 'done' then raise exception 'this inspection is finished and locked' using errcode = '42501'; end if;
  if old.status = 'cancelled' then raise exception 'this inspection is cancelled and locked' using errcode = '42501'; end if;
  -- cancelled = started by mistake: it stays in the history with who and why, and no longer counts
  if new.status = 'cancelled' then
    if trim(new.cancel_reason) = '' then raise exception 'not allowed: say why the inspection is cancelled' using errcode = '42501'; end if;
    new.cancelled_by := auth.uid(); new.cancelled_at := now(); new.completed_at := null; new.paused_at := null;
    return new;
  end if;
  new.cancel_reason := ''; new.cancelled_by := null; new.cancelled_at := null;
  if new.status = 'done' then
    if exists (select 1 from public.inspection_items where inspection_id = old.id and not done) then
      raise exception 'every point must be signed before the inspection is finished' using errcode = '42501';
    end if;
    new.completed_at := now(); new.paused_at := null;
  else
    new.completed_at := null;
    new.paused_at := case when new.status = 'paused' then coalesce(old.paused_at, now()) else null end;
  end if;
  return new;
end $$;
drop trigger if exists inspections_lock on public.inspections;
create trigger inspections_lock before update or delete on public.inspections for each row execute function public.lock_inspections();

create or replace function public.lock_inspection_items() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare insp public.inspections;
begin
  if tg_op = 'DELETE' then raise exception 'inspection items are never deleted' using errcode = '42501'; end if;
  select * into insp from public.inspections where id = coalesce(new.inspection_id, old.inspection_id);
  if not found then raise exception 'this inspection is locked' using errcode = '42501'; end if;
  if tg_op = 'INSERT' then
    if insp.status <> 'open' then raise exception 'this inspection is locked' using errcode = '42501'; end if;
    return new;
  end if;
  if insp.status = 'done' then raise exception 'this inspection is finished and locked' using errcode = '42501'; end if;
  if insp.status = 'cancelled' then raise exception 'this inspection is cancelled and locked' using errcode = '42501'; end if;
  if insp.status = 'paused' then raise exception 'this inspection is paused: resume it first' using errcode = '42501'; end if;
  if new.inspection_id <> old.inspection_id or new.position <> old.position or new.label <> old.label then
    raise exception 'only done / note may change on an inspection item' using errcode = '42501';
  end if;
  if old.done and now() >= old.done_at + interval '24 hours' then
    raise exception 'this point was signed more than 24 hours ago and is locked' using errcode = '42501';
  end if;
  -- a signature belongs to its signer: only that person (or an admin) may take it away or change what was found
  if old.done and (new.done is distinct from old.done or new.result is distinct from old.result)
     and auth.uid() is not null and old.done_by is distinct from auth.uid() and not public.is_admin() then
    raise exception 'not allowed: this point was signed by someone else' using errcode = '42501';
  end if;
  if not new.done then new.done_by := null; new.done_at := null; new.result := null;
  elsif not old.done or new.result is distinct from old.result then          -- signing, or signing again with another finding
    new.result := coalesce(new.result, old.result, 'ok'); new.done_by := auth.uid(); new.done_at := now();
  else new.done_by := old.done_by; new.done_at := old.done_at; end if;
  if new.note is distinct from old.note then
    if new.note = '' then new.note_by := null; new.note_at := null; else new.note_by := auth.uid(); new.note_at := now(); end if;
  else new.note_by := old.note_by; new.note_at := old.note_at; end if;
  return new;
end $$;
drop trigger if exists inspection_items_lock on public.inspection_items;
create trigger inspection_items_lock before insert or update or delete on public.inspection_items for each row execute function public.lock_inspection_items();

-- starts an inspection from a template: copies the checklist, so later template edits never change a running inspection
create or replace function public.start_inspection(p_machine uuid, p_template uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.inspection_templates; i uuid; x jsonb; n int := 0; g record;
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into t from public.inspection_templates where id = p_template and archived_at is null;
  if not found then raise exception 'unknown template'; end if;
  select id into i from public.inspections where machine_id = p_machine and kind = t.kind and status in ('open', 'paused') limit 1;
  if found then return i; end if;            -- already running: open that one instead of a duplicate
  insert into public.inspections (machine_id, template_id, kind, name, started_by) values (p_machine, t.id, t.kind, t.name, auth.uid()) returning id into i;
  -- "Före utlämning": the equipment on the machine comes first as a note to the mechanic: "Koppla DPV-H-1 (DPV-H dataloggare) till IC311-1" (same text as connectLabel in modules/equipment.js)
  if t.kind = 'predelivery' then
    for g in select 'Koppla ' || e.number || ' (' || mo.name || ') till ' || h.number as label from public.machines e
        join public.machine_models mo on mo.code = e.model_code join public.machines h on h.id = e.host_id
        where e.host_id = p_machine and e.archived_at is null and mo.category = 'utrustning' and public.built_on(e.model_code) is null order by e.number loop
      insert into public.inspection_items (inspection_id, position, label) values (i, n, left(g.label, 200));
      n := n + 1;
    end loop;
  end if;
  for x in select * from jsonb_array_elements(t.items) loop
    insert into public.inspection_items (inspection_id, position, label) values (i, n, left(x #>> '{}', 200));
    n := n + 1;
  end loop;
  return i;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- product catalogue (imported from the stock app) with fuzzy search
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  manufacturer text not null default '' check (char_length(manufacturer) <= 80),
  part_number text not null check (char_length(part_number) between 1 and 60),
  btk text not null default '' check (char_length(btk) <= 40),
  name_sv text not null default '' check (char_length(name_sv) <= 300),
  name_en text not null default '' check (char_length(name_en) <= 300),
  alt_numbers text not null default '' check (char_length(alt_numbers) <= 300),
  comments text not null default '' check (char_length(comments) <= 1000),
  link text not null default '' check (char_length(link) <= 2000 and (link = '' or link ~* '^https?://')),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (manufacturer, part_number)
);
create index if not exists products_search_idx on public.products using gin
  ((lower(part_number || ' ' || name_sv || ' ' || name_en || ' ' || alt_numbers)) extensions.gin_trgm_ops);
create index if not exists products_part_idx on public.products (regexp_replace(lower(part_number), '[^a-z0-9]', '', 'g'));

create table if not exists public.product_words (word text primary key check (char_length(word) between 3 and 40));

-- (search_products is defined below, in the catalogue upgrade: exact first - part number however it is typed, or every word of the name - then similar, with a score)

-- "Menade du ...?": replace each word that is not in the catalogue's vocabulary by the closest word that is
create or replace function public.suggest_query(q text)
returns text language plpgsql stable security invoker set search_path = public, extensions, pg_temp as $$
declare w text; best text; out text[] := '{}'; changed boolean := false;
begin
  for w in select x from regexp_split_to_table(lower(trim(q)), '[^a-z0-9åäö]+') x where x <> '' loop
    if length(w) < 3 or exists (select 1 from public.product_words where word = w) then out := out || w;
    else
      select pw.word into best from public.product_words pw where similarity(pw.word, w) >= 0.3 order by similarity(pw.word, w) desc, pw.word limit 1;
      if best is not null and best <> w then out := out || best; changed := true; else out := out || w; end if;
    end if;
  end loop;
  return case when changed then array_to_string(out, ' ') else '' end;
end $$;

-- bulk import (from the stock app's CSV, parsed in the browser): admin only, ONE audit entry for the whole batch
create or replace function public.import_products(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare r jsonb; ins int := 0; upd int := 0; skipped int := 0; pn text; mf text; was boolean; w text;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 20000 then raise exception 'send an array of at most 20000 rows'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    pn := left(trim(coalesce(r ->> 'part_number', '')), 60);
    mf := left(trim(coalesce(r ->> 'manufacturer', '')), 80);
    if pn = '' then skipped := skipped + 1; continue; end if;
    insert into public.products as p (manufacturer, part_number, btk, name_sv, name_en, alt_numbers, comments, link)
    values (mf, pn, left(coalesce(r ->> 'btk', ''), 40), left(coalesce(r ->> 'name_sv', ''), 300), left(coalesce(r ->> 'name_en', ''), 300),
            left(coalesce(r ->> 'alt_numbers', ''), 300), left(coalesce(r ->> 'comments', ''), 1000),
            case when coalesce(r ->> 'link', '') ~* '^https?://' then left(r ->> 'link', 2000) else '' end)
    on conflict (manufacturer, part_number) do update set
      btk = excluded.btk, name_sv = excluded.name_sv, name_en = excluded.name_en, alt_numbers = excluded.alt_numbers,
      comments = excluded.comments, link = excluded.link, archived_at = null, updated_at = now()
    returning (xmax = 0) into was;
    if was then ins := ins + 1; else upd := upd + 1; end if;
    for w in select x from regexp_split_to_table(lower(coalesce(r ->> 'name_sv', '') || ' ' || coalesce(r ->> 'name_en', '')), '[^a-z0-9åäö]+') x
             where length(x) between 3 and 40 loop
      insert into public.product_words (word) values (w) on conflict do nothing;
    end loop;
  end loop;
  perform public.audit_append('import', 'products', null, jsonb_build_object('inserted', ins, 'updated', upd, 'skipped', skipped,
          'payload_sha256', encode(extensions.digest(p_rows::text, 'sha256'), 'hex')));
  return jsonb_build_object('inserted', ins, 'updated', upd, 'skipped', skipped);
end $$;

-- catalogue upgrade: photos, stock, kits, related and similar numbers (also in live-catalog.sql)
alter table public.products add column if not exists image_url text not null default '' check (char_length(image_url) <= 500 and (image_url = '' or image_url ~* '^https://'));
alter table public.products add column if not exists image_thumb_url text not null default '' check (char_length(image_thumb_url) <= 500 and (image_thumb_url = '' or image_thumb_url ~* '^https://'));
alter table public.products add column if not exists stock integer check (stock is null or stock between 0 and 100000000);
alter table public.products add column if not exists location text not null default '' check (char_length(location) <= 60);
alter table public.products add column if not exists source text not null default '' check (source in ('', 'csv', 'webware'));
create index if not exists products_btk_idx on public.products (btk) where btk <> '';

create table if not exists public.product_images (
  id bigint generated always as identity primary key,
  btk text not null check (char_length(btk) between 1 and 40),
  full_url text not null check (char_length(full_url) <= 500 and full_url ~* '^https://'),
  thumb_url text not null default '' check (char_length(thumb_url) <= 500 and (thumb_url = '' or thumb_url ~* '^https://')),
  is_main boolean not null default false,
  sort_order integer not null default 0,
  unique (btk, full_url)
);
create index if not exists product_images_btk_idx on public.product_images (btk);

create table if not exists public.product_kits (
  id bigint generated always as identity primary key,
  source_id text not null unique check (char_length(source_id) <= 60),
  kitnumber text not null default '' check (char_length(kitnumber) <= 60),
  name text not null check (char_length(name) between 1 and 200)
);
create table if not exists public.product_kit_items (
  kit_id bigint not null references public.product_kits (id) on delete cascade,
  btk text not null check (char_length(btk) between 1 and 40),
  quantity integer not null default 1 check (quantity between 1 and 100000),
  primary key (kit_id, btk)
);
create index if not exists product_kit_items_btk_idx on public.product_kit_items (btk);

alter table public.product_images enable row level security;
alter table public.product_kits enable row level security;
alter table public.product_kit_items enable row level security;
revoke all on public.product_images, public.product_kits, public.product_kit_items from public, anon, authenticated;
grant select on public.product_images, public.product_kits, public.product_kit_items to authenticated;
drop policy if exists staff_read on public.product_images; create policy staff_read on public.product_images for select to authenticated using (public.is_staff());
drop policy if exists staff_read on public.product_kits; create policy staff_read on public.product_kits for select to authenticated using (public.is_staff());
drop policy if exists staff_read on public.product_kit_items; create policy staff_read on public.product_kit_items for select to authenticated using (public.is_staff());

-- ---- manufacturers the catalogue does not show (an administrator edits the list under Admin > Inställningar) ----------------------------------

-- a name starts with one of the listed words (case does not matter): "Heidelberg" hides "Heidelberg Materials", "kraft tool" hides "KRAFT TOOLS"
create or replace function public.manufacturer_hidden(m text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return exists (
    select 1 from public.settings s, jsonb_array_elements_text(case when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end) h
    where s.key = 'hidden_manufacturers' and btrim(h) <> '' and lower(coalesce(m, '')) like lower(btrim(h)) || '%');
end $$;
revoke all on function public.manufacturer_hidden(text) from public, anon;
grant execute on function public.manufacturer_hidden(text) to authenticated;

-- search: the same ranking as before, now with the photo, the stock and the shelf
-- may this person see where an article is shelved? (administrators always; mechanics unless an administrator switched it off)
create or replace function public.can_see_item_location() returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  if public.is_admin() then return true; end if;
  select value into v from public.settings where key = 'mechanics_see_location';
  return coalesce(v, 'true'::jsonb) <> 'false'::jsonb;
end $$;

drop function if exists public.search_products(text, int);
create function public.search_products(q text, lim int default 40)
returns table (id uuid, manufacturer text, part_number text, name_sv text, name_en text, alt_numbers text, link text, score real, exact boolean, btk text, image_thumb_url text, stock integer, location text)
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  with s as (select lower(trim(q)) as q, regexp_replace(lower(trim(q)), '[^a-z0-9åäö]', '', 'g') as c),
  hits as (
    select p.*,
      (length(s.c) >= 3 and (regexp_replace(lower(p.part_number), '[^a-z0-9]', '', 'g') = s.c
         or regexp_replace(lower(p.part_number || p.alt_numbers || p.btk), '[^a-z0-9]', '', 'g') like '%' || s.c || '%')) as part_hit,
      (s.q <> '' and not exists (select 1 from regexp_split_to_table(s.q, '[^a-z0-9åäö]+') w
           where w <> '' and lower(p.part_number || ' ' || p.name_sv || ' ' || p.name_en || ' ' || p.alt_numbers || ' ' || p.manufacturer || ' ' || p.btk) not like '%' || w || '%')) as word_hit,
      greatest(similarity(lower(p.part_number), s.q), similarity(lower(p.name_sv), s.q), similarity(lower(p.name_en), s.q)) as sim
    from public.products p, s where public.is_staff() and p.archived_at is null and not public.manufacturer_hidden(p.manufacturer) and s.q <> ''
  )
  select h.id, h.manufacturer, h.part_number, h.name_sv, h.name_en, h.alt_numbers, case when public.is_admin() then h.link else '' end,
         case when h.part_hit then 2 else h.sim + case when h.word_hit then 1 else 0 end end::real as score,
         (h.part_hit or h.word_hit) as exact, h.btk, h.image_thumb_url, h.stock, case when public.can_see_item_location() then h.location else '' end
  from hits h
  where h.part_hit or h.word_hit or h.sim >= 0.25
  order by (h.part_hit or h.word_hit) desc, 8 desc
  limit least(greatest(lim, 1), 200)
$$;

-- everything about one article: photos, the kits it is in, the same article under other numbers, and numbers that look alike
create or replace function public.product_detail(p_id uuid) returns jsonb
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  with p as (select * from public.products where public.is_staff() and id = p_id and archived_at is null and not public.manufacturer_hidden(manufacturer)),
  n as (select regexp_replace(lower(p.part_number), '[^a-z0-9]', '', 'g') as c from p),
  imgs as (select coalesce(jsonb_agg(jsonb_build_object('full', i.full_url, 'thumb', i.thumb_url, 'main', i.is_main) order by i.is_main desc, i.sort_order, i.id), '[]'::jsonb) j
           from p join public.product_images i on i.btk = p.btk and p.btk <> ''),
  kits as (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'kitnumber', k.kitnumber, 'name', k.name, 'quantity', ki.quantity,
                    'size', (select count(*) from public.product_kit_items x where x.kit_id = k.id)) order by k.name), '[]'::jsonb) j
           from p join public.product_kit_items ki on ki.btk = p.btk and p.btk <> '' join public.product_kits k on k.id = ki.kit_id),
  related as (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'part_number', r.part_number, 'manufacturer', r.manufacturer, 'name', coalesce(nullif(r.name_sv, ''), r.name_en),
                    'btk', r.btk, 'thumb', r.image_thumb_url, 'stock', r.stock,
                    'why', case when regexp_replace(lower(r.part_number), '[^a-z0-9]', '', 'g') = n.c then 'samma nummer' else 'alternativt nummer' end)), '[]'::jsonb) j
           from (select x.* from public.products x, p, n where x.archived_at is null and not public.manufacturer_hidden(x.manufacturer) and x.id <> p.id and length(n.c) >= 3
                   and (regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g') = n.c
                        or regexp_replace(lower(x.alt_numbers), '[^a-z0-9]', '', 'g') like '%' || n.c || '%'
                        or (p.alt_numbers <> '' and regexp_replace(lower(p.alt_numbers), '[^a-z0-9]', '', 'g') like '%' || regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g') || '%'
                            and length(x.part_number) >= 4))
                 limit 12) r, n),
  alike as (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'part_number', r.part_number, 'manufacturer', r.manufacturer, 'name', coalesce(nullif(r.name_sv, ''), r.name_en),
                    'thumb', r.image_thumb_url, 'stock', r.stock) order by r.sim desc), '[]'::jsonb) j
           from (select x.*, similarity(regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g'), n.c) as sim
                 from public.products x, p, n
                 where x.archived_at is null and not public.manufacturer_hidden(x.manufacturer) and x.id <> p.id and length(n.c) >= 4
                   and (left(regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g'), greatest(length(n.c) - 2, 3)) = left(n.c, greatest(length(n.c) - 2, 3))
                        or similarity(regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g'), n.c) >= 0.5)
                 order by sim desc limit 12) r)
  select case when exists (select 1 from p) then
    (select (case when public.can_see_item_location() then to_jsonb(p) else to_jsonb(p) - 'location' end) - 'archived_at' - (case when public.is_admin() then '' else 'link' end) from p) || jsonb_build_object('images', (select j from imgs), 'kits', (select j from kits), 'related', (select j from related), 'similar', (select j from alike))
    else null end
$$;

create or replace function public.kit_contents(p_kit bigint) returns table (btk text, quantity integer, id uuid, part_number text, manufacturer text, name_sv text, name_en text, image_thumb_url text, stock integer)
language sql stable security invoker set search_path = public, pg_temp as $$
  select ki.btk, ki.quantity, p.id, coalesce(p.part_number, ''), coalesce(p.manufacturer, ''), coalesce(p.name_sv, ''), coalesce(p.name_en, ''), coalesce(p.image_thumb_url, ''), p.stock
  from public.product_kit_items ki left join public.products p on p.btk = ki.btk and p.archived_at is null and not public.manufacturer_hidden(p.manufacturer)
  where ki.kit_id = p_kit order by ki.btk limit 300
$$;

-- the writer for the warehouse sync: items, kits and photos in one call. service role (the sync function) or an admin.
create or replace function public.import_webware(p_items jsonb, p_kits jsonb default '[]', p_images jsonb default '[]')
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare r jsonb; k jsonb; it jsonb; kid bigint; pn text; mf text; was boolean; w text; ins int := 0; upd int := 0; skipped int := 0; nk int := 0; ni int := 0;
        main_full text; main_thumb text; loc text;
begin
  if not (auth.uid() is null or public.is_admin()) then raise exception 'admin only' using errcode = '42501'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 5000 then raise exception 'send at most 5000 items per call'; end if;
  if jsonb_typeof(p_kits) <> 'array' or jsonb_array_length(p_kits) > 2000 then raise exception 'send at most 2000 kits per call'; end if;
  if jsonb_typeof(p_images) <> 'array' or jsonb_array_length(p_images) > 20000 then raise exception 'send at most 20000 images per call'; end if;
  for r in select * from jsonb_array_elements(p_items) loop
    mf := left(trim(coalesce(r ->> 'manufacturer', '')), 80);
    pn := left(trim(coalesce(nullif(r ->> 'itemnumber', ''), r ->> 'btk', '')), 60);
    if pn = '' or coalesce(r ->> 'btk', '') = '' then skipped := skipped + 1; continue; end if;
    select i ->> 'full_url', i ->> 'thumb_url' into main_full, main_thumb
      from jsonb_array_elements(p_images) i where i ->> 'btk' = r ->> 'btk' order by (i ->> 'is_main')::boolean desc nulls last, (i ->> 'sort_order')::int nulls last limit 1;
    loc := left(coalesce(nullif(r ->> 'location_code', ''), r ->> 'inventorylocation', ''), 60);
    insert into public.products as p (manufacturer, part_number, btk, name_sv, name_en, alt_numbers, comments, link, image_url, image_thumb_url, stock, location, source)
    values (mf, pn, left(r ->> 'btk', 40), left(coalesce(r ->> 'itemname_sv', ''), 300), left(coalesce(r ->> 'itemname_en', ''), 300),
            left(trim(concat_ws(' ', nullif(r ->> 'itemnumber2', ''), nullif(r ->> 'itemnumber3', ''))), 300), left(coalesce(r ->> 'comments', ''), 1000),
            case when coalesce(r ->> 'link', '') ~* '^https?://' then left(r ->> 'link', 2000) else '' end,
            case when coalesce(main_full, '') ~* '^https://' then left(main_full, 500) else coalesce(nullif(r ->> 'image_full_url', ''), '') end,
            case when coalesce(main_thumb, '') ~* '^https://' then left(main_thumb, 500) else coalesce(nullif(r ->> 'image_thumb_url', ''), '') end,
            case when coalesce(r ->> 'numberofitems', '') ~ '^[0-9]{1,9}$' then (r ->> 'numberofitems')::int end, loc, 'webware')
    on conflict (manufacturer, part_number) do update set
      btk = excluded.btk, name_sv = excluded.name_sv, name_en = excluded.name_en, alt_numbers = excluded.alt_numbers, comments = excluded.comments,
      link = excluded.link, image_url = excluded.image_url, image_thumb_url = excluded.image_thumb_url, stock = excluded.stock, location = excluded.location,
      source = 'webware', archived_at = null, updated_at = now()
    returning (xmax = 0) into was;
    if was then ins := ins + 1; else upd := upd + 1; end if;
    for w in select x from regexp_split_to_table(lower(coalesce(r ->> 'itemname_sv', '') || ' ' || coalesce(r ->> 'itemname_en', '')), '[^a-z0-9åäö]+') x where length(x) between 3 and 40 loop
      insert into public.product_words (word) values (w) on conflict do nothing;
    end loop;
  end loop;
  -- photos: replace the set of every article that came with photos
  delete from public.product_images where btk in (select distinct i ->> 'btk' from jsonb_array_elements(p_images) i);
  insert into public.product_images (btk, full_url, thumb_url, is_main, sort_order)
    select left(i ->> 'btk', 40), left(i ->> 'full_url', 500), case when coalesce(i ->> 'thumb_url', '') ~* '^https://' then left(i ->> 'thumb_url', 500) else '' end,
           coalesce((i ->> 'is_main')::boolean, false), coalesce((i ->> 'sort_order')::int, 0)
    from jsonb_array_elements(p_images) i where coalesce(i ->> 'full_url', '') ~* '^https://' and coalesce(i ->> 'btk', '') <> ''
    on conflict (btk, full_url) do nothing;
  get diagnostics ni = row_count;
  for k in select * from jsonb_array_elements(p_kits) loop
    if coalesce(k ->> 'id', '') = '' or coalesce(k ->> 'name', '') = '' then continue; end if;
    insert into public.product_kits (source_id, kitnumber, name) values (left(k ->> 'id', 60), left(coalesce(k ->> 'kitnumber', ''), 60), left(k ->> 'name', 200))
      on conflict (source_id) do update set kitnumber = excluded.kitnumber, name = excluded.name returning id into kid;
    delete from public.product_kit_items where kit_id = kid;
    for it in select * from jsonb_array_elements(coalesce(k -> 'items', '[]'::jsonb)) loop
      insert into public.product_kit_items (kit_id, btk, quantity) values (kid, left(it ->> 'btk', 40), least(greatest(coalesce((it ->> 'quantity')::int, 1), 1), 100000))
        on conflict (kit_id, btk) do update set quantity = excluded.quantity;
    end loop;
    nk := nk + 1;
  end loop;
  perform public.audit_append('import', 'products', null, jsonb_build_object('source', 'webware', 'inserted', ins, 'updated', upd, 'skipped', skipped, 'kits', nk, 'images', ni));
  return jsonb_build_object('inserted', ins, 'updated', upd, 'skipped', skipped, 'kits', nk, 'images', ni);
end $$;
revoke all on function public.import_webware(jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.import_webware(jsonb, jsonb, jsonb) to authenticated, service_role;
revoke all on function public.product_detail(uuid), public.kit_contents(bigint) from public, anon;
grant execute on function public.product_detail(uuid), public.kit_contents(bigint), public.search_products(text, int) to authenticated;

-- browse the catalogue without a search word: filter by manufacturer, shelf area, stock, photo and a word (a machine's name/number, say), and sort
create or replace function public.product_facets() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when not public.is_staff() then null else jsonb_build_object(
    'total', (select count(*) from public.products where archived_at is null and not public.manufacturer_hidden(manufacturer)),
    'manufacturers', coalesce((select jsonb_agg(jsonb_build_object('name', m, 'n', c) order by c desc, m)
                                 from (select manufacturer m, count(*) c from public.products where archived_at is null and not public.manufacturer_hidden(manufacturer) and manufacturer <> '' group by 1) x), '[]'::jsonb),
    'locations', case when public.can_see_item_location() then coalesce((select jsonb_agg(jsonb_build_object('name', l, 'n', c) order by l)
                             from (select upper(substring(location from '^[A-Za-z]+')) l, count(*) c from public.products
                                    where archived_at is null and not public.manufacturer_hidden(manufacturer) and substring(coalesce(location, '') from '^[A-Za-z]+') is not null group by 1) y), '[]'::jsonb) else '[]'::jsonb end) end
$$;

create or replace function public.browse_products(p_manufacturer text default '', p_location text default '', p_stock text default '', p_image boolean default false,
                                                  p_text text default '', p_sort text default 'number', p_limit int default 60, p_offset int default 0)
returns table (id uuid, manufacturer text, part_number text, name_sv text, name_en text, alt_numbers text, link text, btk text, image_thumb_url text, stock integer, location text, total bigint)
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select p.id, p.manufacturer, p.part_number, p.name_sv, p.name_en, p.alt_numbers, case when public.is_admin() then p.link else '' end, p.btk, p.image_thumb_url, p.stock, case when public.can_see_item_location() then p.location else '' end, count(*) over ()
  from public.products p
  where public.is_staff() and p.archived_at is null and not public.manufacturer_hidden(p.manufacturer)
    and (coalesce(p_manufacturer, '') = '' or p.manufacturer = p_manufacturer)
    and (coalesce(p_location, '') = '' or not public.can_see_item_location() or upper(coalesce(p.location, '')) like upper(left(p_location, 10)) || '%')
    and (coalesce(p_stock, '') = '' or (p_stock = 'in' and coalesce(p.stock, 0) > 0) or (p_stock = 'out' and coalesce(p.stock, 0) <= 0))
    and (not coalesce(p_image, false) or coalesce(p.image_thumb_url, '') <> '')
    and (coalesce(trim(p_text), '') = '' or position(lower(trim(p_text)) in lower(p.part_number || ' ' || p.name_sv || ' ' || p.name_en || ' ' || p.alt_numbers || ' ' || p.comments || ' ' || p.btk)) > 0)
  order by case when p_sort = 'name' then lower(coalesce(nullif(p.name_sv, ''), p.name_en)) end,
           case when p_sort = 'manufacturer' then lower(p.manufacturer) end,
           case when p_sort = 'location' and public.can_see_item_location() then upper(coalesce(p.location, '')) end,
           case when p_sort = 'stock' then p.stock end desc nulls last,
           lower(p.part_number), p.id
  limit least(greatest(coalesce(p_limit, 60), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
$$;
revoke all on function public.product_facets(), public.browse_products(text, text, text, boolean, text, text, int, int) from public, anon;
grant execute on function public.product_facets(), public.browse_products(text, text, text, boolean, text, text, int, int) to authenticated;
grant select on public.products to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- settings, subscriptions, login throttling
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.settings (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  value jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.settings (key, value) values
  ('contact_name', '""'), ('contact_phone', '""'), ('contact_email', '""'), ('order_email', '""'), ('stock_email', '""'), ('order_company', '""'),
  ('allowed_countries', '["SE","NO","DK","FI"]'), ('sms_gateways', '["{national}@sms.tele2.se"]')
on conflict (key) do nothing;

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email ~ '^[A-Za-z0-9._+''-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$' and char_length(email) <= 254),
  topics text[] not null default '{fleet,calendar}',
  token_hash text not null,                      -- sha256 of the confirm/unsubscribe token; the token itself only ever goes by mail
  confirmed_at timestamptz,
  unsubscribed_at timestamptz,
  created_at timestamptz not null default now()
);

-- A staff member's own mobile number for text messages (email-to-SMS). Kept out of profiles on purpose: profile changes are written into
-- the append-only audit log, and a phone number must never end up there. Not mirrored, not in the audit details.
create table if not exists public.staff_phones (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  phone text not null check (phone ~ '^\+?[0-9][0-9 ()-]{6,18}$'),
  sms_optin boolean not null default true,
  updated_at timestamptz not null default now()
);

create or replace function public.set_my_phone(p_phone text, p_optin boolean default true) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare ph text := trim(coalesce(p_phone, ''));
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  if ph = '' then
    delete from public.staff_phones where user_id = auth.uid();
    perform public.audit_append('phone.remove', 'staff_phones', auth.uid()::text, '{}'::jsonb);
    return;
  end if;
  if ph !~ '^\+?[0-9][0-9 ()-]{6,18}$' then raise exception 'that does not look like a phone number'; end if;
  insert into public.staff_phones (user_id, phone, sms_optin) values (auth.uid(), ph, coalesce(p_optin, true))
  on conflict (user_id) do update set phone = excluded.phone, sms_optin = excluded.sms_optin, updated_at = now();
  perform public.audit_append('phone.set', 'staff_phones', auth.uid()::text, jsonb_build_object('sms_optin', coalesce(p_optin, true)));   -- never the number itself
end $$;

-- Notifications about machine status (mail and text). WHO wants mail is a personal choice (notify_prefs; administrators get mail unless they
-- turned it off); WHO wants texts is staff_phones.sms_optin. The Edge Function status-notify compares each machine's state with the last one it
-- told people about (machine_status_state) and mails / texts the difference. Nothing here holds an address or a number except staff_phones.
create table if not exists public.notify_prefs (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  email boolean not null,
  updated_at timestamptz not null default now()
);
create or replace function public.set_my_notify(p_email boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  insert into public.notify_prefs (user_id, email) values (auth.uid(), coalesce(p_email, false))
  on conflict (user_id) do update set email = excluded.email, updated_at = now();
  perform public.audit_append('notify.set', 'notify_prefs', auth.uid()::text, jsonb_build_object('email', coalesce(p_email, false)));
end $$;

create table if not exists public.machine_status_state (
  machine_id uuid primary key references public.machines (id) on delete cascade,
  inspecting boolean not null default false,
  rented boolean not null default false,
  service boolean not null default false,
  updated_at timestamptz not null default now()
);
create table if not exists public.status_tick (id int primary key check (id = 1), last_at timestamptz not null default 'epoch');
insert into public.status_tick (id) values (1) on conflict do nothing;
-- one round at a time: true for the caller that got the slot (at most one every 5 seconds), so a burst of calls does the work once
create or replace function public.claim_status_tick() returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare got boolean;
begin
  update public.status_tick set last_at = now() where id = 1 and last_at < now() - interval '5 seconds' returning true into got;
  return coalesce(got, false);
end $$;
revoke all on function public.claim_status_tick() from public, anon, authenticated;

-- Messages between staff: a chat between two people, or an announcement to everyone (administrators only). A message is plain text; it may point at
-- a machine. Read position is one cursor per conversation (message_cursors), so "unread" is cheap and the other person can see "read" on their message.
-- Nobody edits or deletes a message, and nobody - administrators included - reads a conversation they are not part of. The audit log records THAT a
-- message was sent (to everyone or one person, about a machine or not), never what it says.
create table if not exists public.messages (
  id bigint generated always as identity primary key,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  recipient_id uuid references public.profiles (id) on delete cascade,        -- null = everyone on the team
  machine_id uuid references public.machines (id),
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  check (recipient_id is distinct from sender_id)
);
create index if not exists messages_to_idx on public.messages (recipient_id, id);
create index if not exists messages_from_idx on public.messages (sender_id, id);

create table if not exists public.message_cursors (
  user_id uuid not null references public.profiles (id) on delete cascade,
  thread text not null check (thread = 'all' or thread ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),   -- 'all' or the other person's id
  read_upto bigint not null check (read_upto >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, thread)
);

create or replace function public.mark_thread_read(p_thread text, p_upto bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  insert into public.message_cursors (user_id, thread, read_upto) values (auth.uid(), p_thread, greatest(coalesce(p_upto, 0), 0))
  on conflict (user_id, thread) do update set read_upto = greatest(public.message_cursors.read_upto, excluded.read_upto), updated_at = now();
end $$;

-- who can be written to: active staff, by name (never an e-mail)
create or replace function public.message_directory() returns table (id uuid, name text, role text)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.id, coalesce(nullif(trim(p.display_name), ''), case when p.role = 'admin' then 'Administratör' else 'Mekaniker' end), p.role::text
  from public.profiles p where public.is_staff() and p.active and p.role in ('mechanic', 'admin') order by 2;
$$;

-- ======== messages v2: pictures, emoji reactions, group chats, administrators' overview (also in live-messages.sql) ========
-- A group chat is a row in chats with its members in chat_members; its messages carry chat_id (and no recipient). The read position of a group chat is a
-- message_cursors row whose thread is the chat's id. A picture is a small JPEG (made smaller in the browser first) kept as text in message_images and
-- REMOVED after 90 days by purge_old_message_images() (called by the keep-alive that runs three times a day); the message text stays.
-- Administrators read only their own chats by default. The "all chats" overview is admin_all_chats(): read only, and every use is written to the
-- tamper-evident audit log (once per 10 minutes of reading).
create table if not exists public.chats (
  id uuid primary key default gen_random_uuid(),
  name text check (name is null or char_length(name) between 1 and 40),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create table if not exists public.chat_members (
  chat_id uuid not null references public.chats (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (chat_id, user_id)
);
create index if not exists chat_members_user_idx on public.chat_members (user_id);

alter table public.messages add column if not exists chat_id uuid references public.chats (id) on delete cascade;
alter table public.messages add column if not exists image boolean not null default false;
alter table public.messages add column if not exists image_removed_at timestamptz;
alter table public.messages drop constraint if exists messages_body_check;                    -- 1..2000 characters: a picture alone may have no text
alter table public.messages drop constraint if exists messages_body_len;
alter table public.messages add constraint messages_body_len check (char_length(body) between 0 and 2000 and (char_length(body) > 0 or image));
alter table public.messages drop constraint if exists messages_chat_or_person;
alter table public.messages add constraint messages_chat_or_person check (chat_id is null or recipient_id is null);
create index if not exists messages_chat_idx on public.messages (chat_id, id) where chat_id is not null;

create table if not exists public.message_images (
  message_id bigint primary key references public.messages (id) on delete cascade,
  photo text check (photo ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' and char_length(photo) <= 400000),
  thumb text check (thumb ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' and char_length(thumb) <= 40000),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  check ((removed_at is null and photo is not null and thumb is not null) or (removed_at is not null and photo is null and thumb is null))
);
create index if not exists message_images_old_idx on public.message_images (created_at) where removed_at is null;

-- the reactions: the same few friendly emojis everywhere (the browser shows U+2764 as a red heart); one row per person, message and emoji
create table if not exists public.message_reactions (
  message_id bigint not null references public.messages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  emoji text not null check (emoji in (U&'\+01F44D', U&'\2764', U&'\+01F602', U&'\+01F60A', U&'\+01F389', U&'\+01F64F', U&'\+01F44F')),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id, emoji)
);

-- who may see what (security definer, so the policies below do not read each other's tables in circles)
create or replace function public.is_chat_member(p_chat uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_staff() and exists (select 1 from public.chat_members c where c.chat_id = p_chat and c.user_id = auth.uid());
$$;
create or replace function public.can_read_message(p_id bigint) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_staff() and exists (
    select 1 from public.messages m where m.id = p_id and (
      case when m.chat_id is not null then exists (select 1 from public.chat_members c where c.chat_id = m.chat_id and c.user_id = auth.uid())
           else (m.sender_id = auth.uid() or m.recipient_id = auth.uid() or m.recipient_id is null) end));
$$;

drop function if exists public.send_message(uuid, text, uuid);
create or replace function public.send_message(p_to uuid, p_body text, p_machine uuid default null, p_chat uuid default null, p_photo text default null, p_thumb text default null) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare b text := trim(coalesce(p_body, '')); new_id bigint; pic boolean := p_photo is not null;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  if char_length(b) > 2000 or (char_length(b) < 1 and not pic) then raise exception 'a message is 1 to 2000 characters'; end if;
  if not pic and regexp_replace(b, '[[:space:]\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]+', '', 'g') = '' then raise exception 'Meddelandet är tomt.' using errcode = '22023'; end if;
  if (select count(*) from public.messages where sender_id = auth.uid() and created_at > now() - interval '1 minute') >= 30 then raise exception 'Du skickar många meddelanden just nu. Vänta en stund.' using errcode = 'P0001'; end if;
  if pic and (p_thumb is null or p_photo !~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' or p_thumb !~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$'
              or char_length(p_photo) > 400000 or char_length(p_thumb) > 40000) then raise exception 'the picture is not a small JPEG'; end if;
  if p_chat is not null then
    if p_to is not null then raise exception 'a group chat has no single recipient'; end if;
    if not public.is_chat_member(p_chat) then raise exception 'you are not in that chat' using errcode = '42501'; end if;
  elsif p_to is null then
    if not public.is_admin() then raise exception 'only administrators can write to everyone' using errcode = '42501'; end if;
  else
    if p_to = auth.uid() then raise exception 'you cannot write to yourself'; end if;
    if not exists (select 1 from public.profiles where id = p_to and active and role in ('mechanic', 'admin')) then raise exception 'that person cannot receive messages'; end if;
  end if;
  if p_machine is not null and not exists (select 1 from public.machines where id = p_machine) then raise exception 'unknown machine'; end if;
  insert into public.messages (sender_id, recipient_id, chat_id, machine_id, body, image) values (auth.uid(), p_to, p_chat, p_machine, b, pic) returning id into new_id;
  if pic then insert into public.message_images (message_id, photo, thumb) values (new_id, p_photo, p_thumb); end if;
  perform public.audit_append('message.send', 'messages', new_id::text,
    jsonb_build_object('everyone', p_to is null and p_chat is null, 'group', p_chat is not null, 'machine', p_machine is not null, 'image', pic));   -- never the text or the picture
  return new_id;
end $$;

create or replace function public.create_chat(p_name text, p_members uuid[]) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare nm text := nullif(trim(coalesce(p_name, '')), ''); ids uuid[]; cid uuid;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  if nm is not null and char_length(nm) > 40 then raise exception 'a chat name is at most 40 characters'; end if;
  select coalesce(array_agg(distinct x), '{}') into ids from unnest(coalesce(p_members, '{}')) x where x is not null and x <> auth.uid();
  if cardinality(ids) < 2 or cardinality(ids) > 19 then raise exception 'a group chat has you and 2 to 19 others'; end if;
  if (select count(*) from public.profiles where id = any (ids) and active and role in ('mechanic', 'admin')) <> cardinality(ids) then raise exception 'that person cannot receive messages'; end if;
  insert into public.chats (name, created_by) values (nm, auth.uid()) returning id into cid;
  insert into public.chat_members (chat_id, user_id) select cid, x from unnest(ids || auth.uid()) x;
  perform public.audit_append('chat.create', 'chats', cid::text, jsonb_build_object('members', cardinality(ids) + 1, 'named', nm is not null));
  return cid;
end $$;

-- on / off: true = the reaction is now there. Only for a message you can read yourself (an administrator's overview of other people's chats is read only).
create or replace function public.toggle_reaction(p_message bigint, p_emoji text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare e text := replace(coalesce(p_emoji, ''), U&'\FE0F', ''); gone int;
begin
  if not public.can_read_message(p_message) then raise exception 'not allowed' using errcode = '42501'; end if;
  if e not in (U&'\+01F44D', U&'\2764', U&'\+01F602', U&'\+01F60A', U&'\+01F389', U&'\+01F64F', U&'\+01F44F') then raise exception 'that reaction is not available'; end if;
  delete from public.message_reactions where message_id = p_message and user_id = auth.uid() and emoji = e;
  get diagnostics gone = row_count;
  if gone > 0 then return false; end if;
  insert into public.message_reactions (message_id, user_id, emoji) values (p_message, auth.uid(), e);
  return true;
end $$;

-- the "Visa alla chattar" overview for administrators: every private chat and group chat they are NOT in, text only, read only.
-- Using it is itself written to the audit log (once per 10 minutes, with how many messages were handed out), so reading other people's chats leaves a trace.
create or replace function public.admin_all_chats() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare msgs jsonb; chs jsonb; mems jsonb; n int; k int; hi bigint;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  with other as (
    select m.* from public.messages m
    where (m.chat_id is null and m.recipient_id is not null and m.sender_id <> auth.uid() and m.recipient_id <> auth.uid())
       or (m.chat_id is not null and not exists (select 1 from public.chat_members c where c.chat_id = m.chat_id and c.user_id = auth.uid()))
    order by m.id desc limit 500)
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'sender_id', o.sender_id, 'recipient_id', o.recipient_id, 'chat_id', o.chat_id, 'machine_id', o.machine_id,
           'body', o.body, 'created_at', o.created_at, 'image', o.image, 'image_removed_at', o.image_removed_at) order by o.id), '[]'::jsonb), count(*), max(o.id)
    into msgs, n, hi from other o;
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'created_at', c.created_at)), '[]'::jsonb), count(*) into chs, k
    from public.chats c where not exists (select 1 from public.chat_members x where x.chat_id = c.id and x.user_id = auth.uid());
  select coalesce(jsonb_agg(jsonb_build_object('chat_id', x.chat_id, 'user_id', x.user_id)), '[]'::jsonb) into mems
    from public.chat_members x where not exists (select 1 from public.chat_members y where y.chat_id = x.chat_id and y.user_id = auth.uid());
  if not exists (select 1 from public.audit_log a where a.actor = auth.uid() and a.action = 'message.admin_overview' and a.ts > now() - interval '10 minutes') then
    perform public.audit_append('message.admin_overview', 'messages', null, jsonb_build_object('messages', n, 'group_chats', k, 'up_to_message', hi));
  end if;
  return jsonb_build_object('messages', msgs, 'chats', chs, 'members', mems);
end $$;

-- one picture from someone else's chat, for the same overview: every opening is logged
create or replace function public.admin_message_image(p_message bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  select i.photo, i.thumb, i.removed_at into r from public.message_images i where i.message_id = p_message;
  if not found then return null; end if;
  if not public.can_read_message(p_message) then perform public.audit_append('message.admin_image', 'messages', p_message::text, '{}'::jsonb); end if;
  return jsonb_build_object('photo', r.photo, 'thumb', r.thumb, 'removed_at', r.removed_at);
end $$;

-- pictures are kept for 90 days ("about 3 months"): then the picture is gone and the text stays. Called by keepalive_ping(), three times a day.
create or replace function public.purge_old_message_images() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  with gone as (update public.message_images set photo = null, thumb = null, removed_at = now()
                where removed_at is null and created_at < now() - interval '90 days' returning message_id)
  update public.messages m set image_removed_at = now() from gone where m.id = gone.message_id;
  get diagnostics n = row_count;
  if n > 0 then perform public.audit_append('message.images_purged', 'messages', null, jsonb_build_object('count', n)); end if;
  return n;
end $$;

create or replace function public.unread_messages() returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from public.messages m
  where public.is_staff() and m.sender_id <> auth.uid()
    and (case when m.chat_id is not null then exists (select 1 from public.chat_members cm where cm.chat_id = m.chat_id and cm.user_id = auth.uid())
              else (m.recipient_id is null or m.recipient_id = auth.uid()) end)
    and m.id > coalesce((select c.read_upto from public.message_cursors c where c.user_id = auth.uid()
                         and c.thread = case when m.chat_id is not null then m.chat_id::text when m.recipient_id is null then 'all' else m.sender_id::text end), 0);
$$;

-- written and read ONLY by the Edge Functions (service role): RLS on, no policy, no grant
create table if not exists public.login_attempts (
  id bigint generated always as identity primary key,
  key_hash text not null,
  ok boolean not null,
  at timestamptz not null default now()
);
create index if not exists login_attempts_key_idx on public.login_attempts (key_hash, at desc);
create table if not exists public.used_nonces (nonce text primary key, at timestamptz not null default now());

-- ---------------------------------------------------------------------------------------------------------------------
-- admin operations (roles can only be changed here - never by a direct UPDATE)
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.admin_set_role(p_user uuid, p_role public.app_role, p_active boolean default true, p_workshop uuid default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare cur public.profiles;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  select * into cur from public.profiles where id = p_user for update;
  if not found then raise exception 'unknown user'; end if;
  if p_user = auth.uid() then raise exception 'you cannot change your own role (ask another admin)' using errcode = '42501'; end if;
  if cur.role = 'admin' and cur.active and (p_role <> 'admin' or not p_active)
     and (select count(*) from public.profiles where role = 'admin' and active) <= 1 then
    raise exception 'the last active admin cannot be demoted or disabled';
  end if;
  update public.profiles set role = p_role, active = p_active, workshop_id = coalesce(p_workshop, workshop_id) where id = p_user;
end $$;

-- the very first admin: works exactly once - only while NO admin exists
create or replace function public.bootstrap_first_admin(p_email text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.profiles where role = 'admin') then raise exception 'an admin already exists'; end if;
  update public.profiles set role = 'admin', active = true where lower(email) = lower(p_email);
  if not found then raise exception 'no such user - create the user first (Authentication > Users)'; end if;
  perform public.audit_append('bootstrap_admin', 'profiles', null, jsonb_build_object('email', p_email));
end $$;
revoke execute on function public.bootstrap_first_admin(text) from public, anon, authenticated;   -- run from the SQL editor only

-- ---------------------------------------------------------------------------------------------------------------------
-- the PUBLIC surface (the QR page). Small, fixed shapes: no repair history, no notes, no serial/order numbers.
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.public_contact() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'name', coalesce((select value #>> '{}' from public.settings where key = 'contact_name'), ''),
    'phone', coalesce((select value #>> '{}' from public.settings where key = 'contact_phone'), ''),
    'email', coalesce((select value #>> '{}' from public.settings where key = 'contact_email'), ''))
$$;

-- What a customer sees after scanning a label. Looked up by the label's random token; there is deliberately NO list of the fleet
-- and no lookup by machine number for anonymous visitors.
drop function if exists public.public_fleet();
drop function if exists public.public_machine(text);
create or replace function public.public_machine(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m record;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{24}$' then return null; end if;
  select ma.id, ma.number, ma.name, ma.model_code, mo.name as model_name, mo.manufacturer, mo.manual_url, mo.manual_path, mo.manual_public, ma.accessories
    into m from public.machines ma join public.machine_models mo on mo.code = ma.model_code
   where ma.public_token = p_token and ma.archived_at is null;
  if not found then return null; end if;
  return jsonb_build_object('number', m.number, 'name', m.name, 'model', m.model_name, 'manufacturer', m.manufacturer,
                            'manual_url', m.manual_url, 'manual_model', case when m.manual_public and m.manual_path is not null then m.model_code end, 'accessories', to_jsonb(m.accessories),
                            'image', (select i.thumb from public.machine_images i where i.machine_id = m.id and i.is_main),
                            'documents', coalesce((select jsonb_agg(jsonb_build_object('code', d.code, 'title', d.title) order by d.position, d.code) from public.model_documents d where d.model_code = m.model_code and d.is_public and d.archived_at is null), '[]'::jsonb),
                            'availability', public.machine_availability(m.id), 'contact', public.public_contact());
end $$;

-- keep-alive for the free plan (real reads + one real write, at most once a minute)
create table if not exists public.keepalive_heartbeat (
  id int primary key default 1 check (id = 1), pinged_at timestamptz not null default now(), pings bigint not null default 0);
create or replace function public.keepalive_ping() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform 1 from public.machines limit 1;
  perform 1 from public.products limit 1;
  insert into public.keepalive_heartbeat as h (id, pinged_at, pings) values (1, now(), 1)
  on conflict (id) do update set pinged_at = now(), pings = h.pings + 1 where h.pinged_at < now() - interval '1 minute';
  begin perform public.purge_old_message_images(); exception when others then null; end;      -- picture clean-up (messages v2); it must never stop the keep-alive
  return jsonb_build_object('ok', true, 'at', now());
end $$;


-- ---------------------------------------------------------------------------------------------------------------------
-- secrets: the AI assistant's Groq key(s) and the decryption keys of the manuals
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.llm_api_keys (
  id bigint generated always as identity primary key,
  provider text not null default 'groq' check (provider = 'groq'),
  label text not null default '' check (char_length(label) <= 40),
  api_key text not null check (api_key ~ '^gsk_[A-Za-z0-9_-]{16,180}$'),
  added_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create table if not exists public.manual_keys (
  model_code text primary key references public.machine_models (code),
  key_b64 text not null check (key_b64 ~ '^[A-Za-z0-9_-]{43}=?$'),     -- 32 bytes, base64url
  updated_at timestamptz not null default now()
);

create or replace function public.add_llm_key(p_label text, p_key text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare k text := trim(p_key);
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  if k !~ '^gsk_[A-Za-z0-9_-]{16,180}$' then raise exception 'that does not look like a Groq key (gsk_...)'; end if;
  insert into public.llm_api_keys (label, api_key) values (left(coalesce(p_label, ''), 40), k);
  perform public.audit_append('llm_key.add', 'llm_api_keys', null, jsonb_build_object('label', left(coalesce(p_label, ''), 40), 'last4', right(k, 4)));
end $$;

create or replace function public.remove_llm_key(p_id bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  delete from public.llm_api_keys where id = p_id returning label, api_key into r;       -- a secret is the one thing that IS deleted
  if found then perform public.audit_append('llm_key.remove', 'llm_api_keys', p_id::text, jsonb_build_object('label', r.label, 'last4', right(r.api_key, 4))); end if;
end $$;

create or replace function public.llm_key_status() returns table (id bigint, label text, last4 text, created_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  return query select k.id, k.label, right(k.api_key, 4), k.created_at from public.llm_api_keys k order by k.id;
end $$;

-- a plain yes/no for the app ("is the shared assistant set up?") - never the key
create or replace function public.has_llm_api_key() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_staff() and exists (select 1 from public.llm_api_keys)
$$;

-- assistant quota (also in live-assistant.sql)
create table if not exists public.llm_usage (
  day date not null,
  key_id bigint not null,
  model text not null check (char_length(model) <= 80),
  requests integer not null default 0 check (requests >= 0),
  tokens bigint not null default 0 check (tokens >= 0),
  primary key (day, key_id, model)
);
alter table public.llm_usage enable row level security;
revoke all on public.llm_usage from public, anon, authenticated;
grant select on public.llm_usage to service_role;

-- called by the assistant function (service role only) after each answer: +1 question and the tokens it used
create or replace function public.llm_usage_add(p_key bigint, p_model text, p_tokens bigint default 0) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.llm_usage (day, key_id, model, requests, tokens)
  values ((now() at time zone 'utc')::date, p_key, left(p_model, 80), 1, greatest(coalesce(p_tokens, 0), 0))
  on conflict (day, key_id, model) do update set requests = public.llm_usage.requests + 1, tokens = public.llm_usage.tokens + excluded.tokens;
  delete from public.llm_usage where day < (now() at time zone 'utc')::date - 7;        -- a week of history is plenty
end $$;
revoke all on function public.llm_usage_add(bigint, text, bigint) from public, anon, authenticated;
grant execute on function public.llm_usage_add(bigint, text, bigint) to service_role;

-- Groq's free plan limits the requests a MINUTE for a key (10), so every attempt is noted for ten minutes; the day is counted in llm_usage.
create table if not exists public.llm_calls (
  id bigserial primary key,
  key_id bigint not null,
  at timestamptz not null default now()
);
create index if not exists llm_calls_at_idx on public.llm_calls (at);
alter table public.llm_calls enable row level security;
revoke all on public.llm_calls from public, anon, authenticated;
grant select on public.llm_calls to service_role;
create or replace function public.llm_call_note(p_key bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.llm_calls (key_id) values (p_key);
  delete from public.llm_calls where at < now() - interval '10 minutes';
end $$;
revoke all on function public.llm_call_note(bigint) from public, anon, authenticated;
grant execute on function public.llm_call_note(bigint) to service_role;

-- what staff see: today's counted usage per model (summed over the keys) and how many keys share the load; no key is revealed
create or replace function public.llm_quota() returns table (model text, requests bigint, tokens bigint, keys bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  return query
    select u.model, sum(u.requests)::bigint, sum(u.tokens)::bigint, (select count(*) from public.llm_api_keys)::bigint
    from public.llm_usage u
    where u.day = (now() at time zone 'utc')::date and exists (select 1 from public.llm_api_keys k where k.id = u.key_id)
    group by u.model
    union all
    select null::text, 0::bigint, 0::bigint, (select count(*) from public.llm_api_keys)::bigint where not exists (select 1 from public.llm_usage where day = (now() at time zone 'utc')::date);
end $$;
revoke all on function public.llm_quota() from public, anon;
grant execute on function public.llm_quota() to authenticated;

-- admin registers the key printed by scripts/encrypt-manual.mjs, the folder, and whether customers may open the manual
create or replace function public.set_manual_key(p_model text, p_key text, p_path text, p_public boolean default false) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  if not exists (select 1 from public.machine_models where code = p_model) then raise exception 'unknown model'; end if;
  if p_path !~ '^manuals/[A-Za-z0-9._-]{1,40}$' then raise exception 'bad manual folder'; end if;
  if p_key is not null and trim(p_key) <> '' then
    if trim(p_key) !~ '^[A-Za-z0-9_-]{43}=?$' then raise exception 'the key must be the 43 characters printed by the encrypt script'; end if;
    insert into public.manual_keys (model_code, key_b64) values (p_model, trim(p_key))
    on conflict (model_code) do update set key_b64 = excluded.key_b64, updated_at = now();
  end if;
  update public.machine_models set manual_path = p_path, manual_public = coalesce(p_public, false) where code = p_model;
  perform public.audit_append('manual.set', 'machine_models', p_model, jsonb_build_object('path', p_path, 'public', coalesce(p_public, false), 'key_changed', p_key is not null and trim(p_key) <> ''));
end $$;

-- More than one document per model (spare parts list, electric and hydraulic circuit, remote control ...). Each document has its own
-- code (e.g. MRC30-SPARE) that is also its name in the reader (#/manual/MRC30-SPARE) and its folder; the model's main manual stays on
-- machine_models. Keys live in document_keys: no grant to anyone, read only by get_manual_key().
create table if not exists public.model_documents (
  code text primary key check (code ~ '^[A-Z0-9][A-Z0-9._-]{0,39}$'),
  model_code text not null references public.machine_models (code),
  title text not null check (char_length(title) between 1 and 80),
  path text not null check (path ~ '^manuals/[A-Za-z0-9._-]{1,40}$'),
  is_public boolean not null default false,          -- true = customers on the QR page may open it too
  position int not null default 1 check (position between 1 and 99),
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
-- one file may serve several models (a general operating manual for all IC pumps): the same folder and key are registered per model
alter table public.model_documents drop constraint if exists model_documents_path_key;
create table if not exists public.document_keys (
  code text primary key references public.model_documents (code),
  key_b64 text not null check (key_b64 ~ '^[A-Za-z0-9_-]{43}=?$'),
  updated_at timestamptz not null default now()
);

create or replace function public.set_model_document(p_code text, p_model text, p_title text, p_key text, p_path text, p_public boolean default false, p_position int default 1)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare c text := upper(trim(p_code));
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  if c !~ '^[A-Z0-9][A-Z0-9._-]{0,39}$' then raise exception 'bad document code'; end if;
  if exists (select 1 from public.machine_models where code = c) then raise exception 'that code is a model - choose another'; end if;
  if not exists (select 1 from public.machine_models where code = p_model) then raise exception 'unknown model'; end if;
  if p_path !~ '^manuals/[A-Za-z0-9._-]{1,40}$' then raise exception 'bad manual folder'; end if;
  if p_key is not null and trim(p_key) <> '' and trim(p_key) !~ '^[A-Za-z0-9_-]{43}=?$' then raise exception 'the key must be the 43 characters printed by the encrypt script'; end if;
  if not exists (select 1 from public.model_documents where code = c) and (p_key is null or trim(p_key) = '') then raise exception 'a new document needs its key'; end if;
  insert into public.model_documents (code, model_code, title, path, is_public, position)
  values (c, p_model, left(trim(p_title), 80), p_path, coalesce(p_public, false), coalesce(p_position, 1))
  on conflict (code) do update set title = excluded.title, path = excluded.path, is_public = excluded.is_public, position = excluded.position, archived_at = null;
  if p_key is not null and trim(p_key) <> '' then
    insert into public.document_keys (code, key_b64) values (c, trim(p_key))
    on conflict (code) do update set key_b64 = excluded.key_b64, updated_at = now();
  end if;
  perform public.audit_append('document.set', 'model_documents', c, jsonb_build_object('model', p_model, 'path', p_path, 'public', coalesce(p_public, false), 'key_changed', p_key is not null and trim(p_key) <> ''));
end $$;

create or replace function public.archive_model_document(p_code text, p_archive boolean default true) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  update public.model_documents set archived_at = case when p_archive then coalesce(archived_at, now()) else null end where code = upper(trim(p_code));
  if not found then raise exception 'unknown document'; end if;
  perform public.audit_append('document.archive', 'model_documents', upper(trim(p_code)), jsonb_build_object('archived', p_archive));
end $$;

-- the key to open a manual or a document: staff for any, anyone (not logged in) only for ones an admin marked public
create or replace function public.get_manual_key(p_model text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare mo public.machine_models; d public.model_documents; k text; c text := upper(trim(coalesce(p_model, '')));
begin
  if c = '' or char_length(c) > 40 then return null; end if;
  select * into mo from public.machine_models where code = c;
  if found then
    if mo.manual_path is null then return null; end if;
    if not (public.is_staff() or mo.manual_public) then return null; end if;
    select key_b64 into k from public.manual_keys where model_code = mo.code;
    if k is null then return null; end if;
    return jsonb_build_object('model', mo.code, 'name', mo.name, 'path', mo.manual_path, 'key', k, 'public', mo.manual_public);
  end if;
  select * into d from public.model_documents where code = c and archived_at is null;
  if not found then return null; end if;
  if not (public.is_staff() or d.is_public) then return null; end if;
  select key_b64 into k from public.document_keys where code = d.code;
  if k is null then return null; end if;
  return jsonb_build_object('model', d.code, 'name', d.title, 'path', d.path, 'key', k, 'public', d.is_public);
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- parts to order: asked for from an inspection (or the overview), then marked ordered / received. Never deleted - cancel instead.
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.parts_requests (
  id uuid primary key default gen_random_uuid(),
  machine_id uuid not null references public.machines (id),
  inspection_id uuid references public.inspections (id),
  product_id uuid references public.products (id),
  part_number text not null default '' check (char_length(part_number) <= 60),
  name text not null check (char_length(name) between 1 and 300),
  qty int not null default 1 check (qty between 1 and 999),
  note text not null default '' check (char_length(note) <= 500),
  status text not null default 'requested' check (status in ('requested', 'ordered', 'received', 'cancelled')),
  requested_by uuid not null default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now(),
  ordered_by uuid references public.profiles (id),
  ordered_at timestamptz
);
create index if not exists parts_requests_status_idx on public.parts_requests (status, created_at desc);

create or replace function public.parts_requests_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then raise exception 'parts requests are never deleted (cancel instead)' using errcode = '42501'; end if;
  if new.status is distinct from old.status then
    if old.status in ('received', 'cancelled') then raise exception 'this request is finished' using errcode = '42501'; end if;
    if new.status = 'ordered' then new.ordered_by := auth.uid(); new.ordered_at := now(); end if;
  end if;
  return new;
end $$;
drop trigger if exists parts_requests_guard_trg on public.parts_requests;
create trigger parts_requests_guard_trg before update or delete on public.parts_requests for each row execute function public.parts_requests_guard();

-- where parts are ordered: the supplier's address and the company name for the order e-mail (settings themselves are admin-only)
create or replace function public.order_info() returns table (order_email text, order_company text)
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select value #>> '{}' from public.settings where key = 'order_email'), ''), coalesce((select value #>> '{}' from public.settings where key = 'order_company'), '')
  where public.is_staff();
$$;

-- who signed what: the names of staff, for staff (profiles themselves are readable by the person and admins only). Name only - never an e-mail.
create or replace function public.staff_directory() returns table (id uuid, name text)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.id, coalesce(nullif(trim(p.display_name), ''), 'Mekaniker') from public.profiles p where public.is_staff();
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- audit triggers on the tables that matter
-- ---------------------------------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['workshops', 'machine_models', 'model_documents', 'machines', 'calendar_events', 'service_tasks', 'service_records',
                           'inspection_templates', 'inspections', 'inspection_items', 'parts_requests', 'profiles', 'settings', 'subscriptions'] loop
    execute format('drop trigger if exists audit_row_trg on public.%I', t);
    execute format('create trigger audit_row_trg after insert or update on public.%I for each row execute function public.audit_row()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- row level security + grants (default deny: every table is locked, then opened one verb at a time)
-- ---------------------------------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['workshops', 'profiles', 'audit_log', 'machine_models', 'machines', 'calendar_events', 'service_tasks', 'service_records',
                           'inspection_templates', 'inspections', 'inspection_items', 'parts_requests', 'products', 'product_words', 'product_images', 'product_kits', 'product_kit_items', 'settings', 'subscriptions',
                           'machine_images', 'model_documents', 'document_keys', 'staff_phones', 'notify_prefs', 'machine_status_state', 'status_tick', 'messages', 'message_cursors', 'chats', 'chat_members', 'message_images', 'message_reactions', 'login_attempts', 'used_nonces', 'keepalive_heartbeat', 'llm_api_keys', 'llm_usage', 'manual_keys'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- policies are dropped and recreated so this file can be re-run
do $$
declare r record;
begin
  for r in select schemaname, tablename, policyname from pg_policies where schemaname = 'public' loop
    execute format('drop policy %I on %I.%I', r.policyname, r.schemaname, r.tablename);
  end loop;
end $$;

-- reads (staff see the whole fleet; admins also see users and the log)
grant select on public.workshops, public.machine_models, public.machines, public.calendar_events, public.service_tasks, public.service_records,
  public.inspection_templates, public.inspections, public.inspection_items, public.parts_requests, public.products, public.product_words, public.product_images, public.product_kits, public.product_kit_items, public.machine_images, public.model_documents to authenticated;
create policy staff_read on public.parts_requests for select to authenticated using (public.is_staff());
create policy staff_read on public.workshops for select to authenticated using (public.is_staff());
create policy staff_read on public.machine_models for select to authenticated using (public.is_staff());
create policy staff_read on public.machines for select to authenticated using (public.is_staff());
create policy staff_read on public.machine_images for select to authenticated using (public.is_staff());
create policy staff_read on public.model_documents for select to authenticated using (public.is_staff());
create policy staff_read on public.calendar_events for select to authenticated using (public.is_staff());
create policy staff_read on public.service_tasks for select to authenticated using (public.is_staff());
create policy staff_read on public.service_records for select to authenticated using (public.is_staff());
create policy staff_read on public.inspection_templates for select to authenticated using (public.is_staff());
create policy staff_read on public.inspections for select to authenticated using (public.is_staff());
create policy staff_read on public.inspection_items for select to authenticated using (public.is_staff());
create policy staff_read on public.products for select to authenticated using (public.is_staff());
create policy staff_read on public.product_words for select to authenticated using (public.is_staff());
create policy staff_read on public.product_images for select to authenticated using (public.is_staff());
create policy staff_read on public.product_kits for select to authenticated using (public.is_staff());
create policy staff_read on public.product_kit_items for select to authenticated using (public.is_staff());

grant select on public.profiles to authenticated;
create policy self_or_admin_read on public.profiles for select to authenticated using (id = auth.uid() or public.is_admin());
grant select on public.staff_phones, public.notify_prefs, public.messages, public.message_cursors, public.chats, public.chat_members, public.message_images, public.message_reactions to authenticated;
create policy self_or_admin_read on public.staff_phones for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy self_read on public.notify_prefs for select to authenticated using (user_id = auth.uid());
create policy in_conversation on public.messages for select to authenticated using (public.is_staff() and
  (case when chat_id is not null then public.is_chat_member(chat_id) else (sender_id = auth.uid() or recipient_id = auth.uid() or recipient_id is null) end));
create policy member_read on public.chats for select to authenticated using (public.is_chat_member(id));
create policy member_read on public.chat_members for select to authenticated using (public.is_chat_member(chat_id));
create policy reader_read on public.message_images for select to authenticated using (public.can_read_message(message_id));
create policy reader_read on public.message_reactions for select to authenticated using (public.can_read_message(message_id));
create policy own_or_about_me on public.message_cursors for select to authenticated using (public.is_staff() and (user_id = auth.uid() or thread = auth.uid()::text));   -- the other person's position in a chat with me = "read"
-- a user may rename THEMSELVES and nothing else (role / active / workshop only through admin_set_role)
grant update (display_name) on public.profiles to authenticated;
create policy self_rename on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

grant select on public.audit_log to authenticated;
create policy admin_read on public.audit_log for select to authenticated using (public.is_admin());

grant select, update on public.settings to authenticated;
create policy admin_read on public.settings for select to authenticated using (public.is_admin());
create policy admin_write on public.settings for update to authenticated using (public.is_admin()) with check (public.is_admin());

grant select on public.subscriptions to authenticated;
create policy admin_read on public.subscriptions for select to authenticated using (public.is_admin());

-- machines: staff may change the everyday fields; structure (model, number, workshop, archiving) only through the admin functions
grant update (name, serial, order_number, notes, accessories, assigned_to, location_text, lat, lng) on public.machines to authenticated;
create policy staff_update on public.machines for update to authenticated using (public.is_staff()) with check (public.is_staff());

-- machine models, service tasks, products, workshops: admin writes
grant insert, update on public.machine_models, public.workshops, public.service_tasks to authenticated;
create policy admin_insert on public.machine_models for insert to authenticated with check (public.is_admin());
create policy admin_update on public.machine_models for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_insert on public.workshops for insert to authenticated with check (public.is_admin());
create policy admin_update on public.workshops for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_insert on public.service_tasks for insert to authenticated with check (public.is_admin());
create policy admin_update on public.service_tasks for update to authenticated using (public.is_admin()) with check (public.is_admin());
-- anyone on staff may tick a task "verified against the manual" - and only that - through this function
create or replace function public.verify_service_task(p_id uuid, p_verified boolean default true)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.service_tasks set verified = coalesce(p_verified, true) where id = p_id;
end $$;

-- calendar: mechanics and admins both book; nothing is deleted, an event is cancelled
grant insert, update (kind, title, note, starts_at, ends_at, all_day, cancelled_at) on public.calendar_events to authenticated;
create policy staff_insert on public.calendar_events for insert to authenticated with check (public.is_staff() and created_by = auth.uid());
create policy staff_update on public.calendar_events for update to authenticated using (public.is_staff()) with check (public.is_staff());

-- service records: insert-only
grant insert on public.service_records to authenticated;
create policy staff_insert on public.service_records for insert to authenticated with check (public.is_staff() and done_by = auth.uid());

-- inspections (24 h lock enforced by triggers above)
grant insert, update on public.inspection_templates to authenticated;
create policy staff_insert on public.inspection_templates for insert to authenticated with check (public.is_staff() and created_by = auth.uid());
create policy staff_update on public.inspection_templates for update to authenticated using (public.is_staff()) with check (public.is_staff());
grant update (status, notes, completed_at, cancel_reason) on public.inspections to authenticated;
create policy staff_update on public.inspections for update to authenticated using (public.is_staff()) with check (public.is_staff());
grant update (done, note, result) on public.inspection_items to authenticated;
-- parts requests: staff ask (the columns below only: who/when are set by the database), and move them on: requested -> ordered -> received
grant insert (machine_id, inspection_id, product_id, part_number, name, qty, note) on public.parts_requests to authenticated;
create policy staff_insert on public.parts_requests for insert to authenticated with check (public.is_staff() and requested_by = auth.uid());
grant update (status) on public.parts_requests to authenticated;
create policy staff_update on public.parts_requests for update to authenticated using (public.is_staff()) with check (public.is_staff());
create policy staff_update on public.inspection_items for update to authenticated using (public.is_staff()) with check (public.is_staff());
-- (inspections and their items are created through start_inspection())

-- functions: nothing is callable by default, then exactly what each audience needs
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.is_staff(), public.is_admin() to authenticated;
grant execute on function public.search_products(text, int), public.suggest_query(text), public.log_client_event(text, jsonb),
  public.verify_audit_chain(), public.create_machine(uuid, text, text, text, text, text, text[], int), public.archive_machine(uuid, boolean), public.rotate_machine_token(uuid),
  public.add_machine_image(uuid, text, text), public.set_main_machine_image(uuid), public.reorder_machine_images(uuid, uuid[]), public.remove_machine_image(uuid),
  public.start_inspection(uuid, uuid), public.staff_directory(), public.order_info(), public.verify_service_task(uuid, boolean), public.add_llm_key(text, text), public.remove_llm_key(bigint),
  public.llm_key_status(), public.has_llm_api_key(), public.llm_quota(), public.product_detail(uuid), public.kit_contents(bigint), public.product_facets(), public.browse_products(text, text, text, boolean, text, text, int, int), public.import_webware(jsonb, jsonb, jsonb), public.set_manual_key(text, text, text, boolean), public.set_model_document(text, text, text, text, text, boolean, int), public.set_my_phone(text, boolean), public.set_my_notify(boolean), public.send_message(uuid, text, uuid, uuid, text, text), public.create_chat(text, uuid[]), public.toggle_reaction(bigint, text), public.admin_all_chats(), public.admin_message_image(bigint), public.is_chat_member(uuid), public.can_read_message(bigint), public.mark_thread_read(text, bigint), public.unread_messages(), public.message_directory(), public.archive_model_document(text, boolean), public.import_products(jsonb), public.admin_set_role(uuid, public.app_role, boolean, uuid) to authenticated;
grant execute on function public.public_machine(text), public.audit_head(),
  public.keepalive_ping(), public.get_manual_key(text) to anon, authenticated;
grant execute on function public.public_contact() to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- the Edge Functions' own role (service_role): only what they need - nothing else is granted to it either
-- ---------------------------------------------------------------------------------------------------------------------
grant usage on schema public to service_role;
grant select, insert, update on public.login_attempts, public.used_nonces, public.subscriptions to service_role;
grant delete on public.login_attempts, public.used_nonces to service_role;          -- housekeeping of throttle rows only
grant select on public.settings, public.profiles, public.llm_api_keys, public.staff_phones to service_role;
-- status-notify: reads what it needs to compare machine states and to find recipients, and keeps its own bookkeeping
grant select on public.machines, public.calendar_events, public.inspections, public.inspection_items, public.notify_prefs to service_role;
grant select, insert, update on public.machine_status_state to service_role;
grant execute on function public.claim_status_tick() to service_role;
grant execute on function public.audit_append(text, text, text, jsonb) to service_role;

-- Customer calls (also kept on its own in live-calls.sql, to paste into the SQL editor).
-- A mechanic turns "Ta emot samtal från kunder" on (call_duty). While at least one mechanic is on duty and has the app open (a heartbeat
-- every ~45 s), the public machine page offers a "Ring en mekaniker" button. A press makes a help request; the customer's call app
-- attaches a one-time six-digit code; on-duty mechanics see the request, and the first to answer gets the code (once) and the machine.
-- Nobody reads these tables directly: everything goes through the functions below, which check who is asking. The audit log records THAT
-- a mechanic went on or off duty and answered a call (and for which machine) - never a code, and never anything about the customer.
create table if not exists public.call_duty (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  on_duty boolean not null default false,
  seen_at timestamptz not null default now()
);

create table if not exists public.help_requests (
  id uuid primary key default gen_random_uuid(),                 -- unguessable: it is also the customer's handle on their own request
  machine_id uuid not null references public.machines (id),
  created_at timestamptz not null default now(),
  status text not null default 'waiting' check (status in ('waiting', 'ringing', 'answered', 'cancelled')),
  call_code text check (call_code ~ '^[0-9]{6}$'),               -- the call app's one-time code; handed to the answering mechanic once, then removed
  answered_by uuid references public.profiles (id),
  answered_at timestamptz
);
create index if not exists help_requests_open_idx on public.help_requests (status, created_at);

-- a request that nobody answered within three minutes is over
create or replace function public.help_ttl() returns interval language sql immutable as $$ select interval '3 minutes' $$;
-- a mechanic counts as "here" for two and a half minutes after the app last said so
create or replace function public.duty_ttl() returns interval language sql immutable as $$ select interval '150 seconds' $$;

create or replace function public.call_duty_set(p_on boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  insert into public.call_duty (user_id, on_duty, seen_at) values (auth.uid(), coalesce(p_on, false), now())
  on conflict (user_id) do update set on_duty = excluded.on_duty, seen_at = now();
  perform public.audit_append('call.duty', 'call_duty', auth.uid()::text, jsonb_build_object('on', coalesce(p_on, false)));
end $$;

create or replace function public.call_duty_ping() returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare d boolean;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  update public.call_duty set seen_at = now() where user_id = auth.uid() returning on_duty into d;
  return coalesce(d, false);
end $$;

create or replace function public.my_call_duty() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_staff() and coalesce((select d.on_duty from public.call_duty d where d.user_id = auth.uid()), false);
$$;

-- is anybody there to answer? (the customer's page asks this; it reveals no names)
create or replace function public.help_available() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.call_duty d join public.profiles p on p.id = d.user_id
                 where d.on_duty and d.seen_at > now() - public.duty_ttl() and p.active and p.role in ('mechanic', 'admin'));
$$;

-- a customer asks for a call about the machine whose label they hold (the random token, never the number)
create or replace function public.request_help(p_token text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare m uuid; new_id uuid;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{24}$' then raise exception 'unknown machine' using errcode = 'P0002'; end if;
  select id into m from public.machines where public_token = p_token and archived_at is null;
  if m is null then raise exception 'unknown machine' using errcode = 'P0002'; end if;
  if not public.help_available() then raise exception 'nobody is available' using errcode = 'P0001'; end if;
  -- a flood brake: a few open requests per machine, and a cap per hour overall
  if (select count(*) from public.help_requests r where r.machine_id = m and r.status in ('waiting', 'ringing') and r.created_at > now() - public.help_ttl()) >= 3
     or (select count(*) from public.help_requests r where r.machine_id = m and r.created_at > now() - interval '1 hour') >= 12
     or (select count(*) from public.help_requests r where r.created_at > now() - interval '1 hour') >= 60
  then raise exception 'too many requests' using errcode = 'P0001'; end if;
  insert into public.help_requests (machine_id) values (m) returning id into new_id;
  return new_id;
end $$;

-- the customer's call app has made its one-time code
create or replace function public.attach_help_code(p_id uuid, p_code text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  if p_code is null or p_code !~ '^[0-9]{6}$' then return false; end if;
  update public.help_requests set call_code = p_code, status = 'ringing'
   where id = p_id and status = 'waiting' and created_at > now() - public.help_ttl();
  get diagnostics n = row_count;
  return n = 1;
end $$;

create or replace function public.cancel_help_request(p_id uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.help_requests set status = 'cancelled', call_code = null where id = p_id and status in ('waiting', 'ringing');
$$;

-- what the customer sees about their own request: waiting | ringing | answered | cancelled | missed (+ the mechanic's name once answered)
create or replace function public.help_request_status(p_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'status', case when r.status in ('waiting', 'ringing') and r.created_at <= now() - public.help_ttl() then 'missed' else r.status end,
    'name', case when r.status = 'answered' then coalesce(nullif(trim(p.display_name), ''), 'Mekaniker') else null end)
  from public.help_requests r left join public.profiles p on p.id = r.answered_by where r.id = p_id;
$$;

-- what a mechanic on duty is offered: ringing requests. The machine's own mechanic (if on duty) gets 15 s to answer first.
create or replace function public.pending_help_requests()
returns table (id uuid, machine_id uuid, number text, machine_name text, model_name text, created_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select r.id, m.id, m.number, m.name, coalesce(mo.name, m.model_code), r.created_at
  from public.help_requests r
  join public.machines m on m.id = r.machine_id
  left join public.machine_models mo on mo.code = m.model_code
  where public.is_staff()
    and coalesce((select d.on_duty from public.call_duty d where d.user_id = auth.uid()), false)
    and r.status = 'ringing' and r.created_at > now() - public.help_ttl()
    and (m.assigned_to is null or m.assigned_to = auth.uid() or r.created_at < now() - interval '15 seconds'
         or not exists (select 1 from public.call_duty d where d.user_id = m.assigned_to and d.on_duty and d.seen_at > now() - public.duty_ttl()))
  order by r.created_at;
$$;

-- the first mechanic to answer gets the one-time code and the machine; everybody else is told it is taken
create or replace function public.answer_help_request(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c text; mid uuid; num text;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  if not coalesce((select d.on_duty from public.call_duty d where d.user_id = auth.uid()), false) then raise exception 'not on duty' using errcode = 'P0001'; end if;
  update public.help_requests set status = 'answered', answered_by = auth.uid(), answered_at = now(), call_code = null
   where id = p_id and status = 'ringing' and created_at > now() - public.help_ttl()
   returning (select call_code from public.help_requests x where x.id = p_id), machine_id into c, mid;
  if mid is null then raise exception 'taken or expired' using errcode = 'P0001'; end if;
  select number into num from public.machines where id = mid;
  perform public.audit_append('call.answer', 'help_requests', p_id::text, jsonb_build_object('machine', num));
  return jsonb_build_object('code', c, 'machine_id', mid, 'number', num);
end $$;

alter table public.call_duty enable row level security;
alter table public.help_requests enable row level security;
revoke all on public.call_duty, public.help_requests from public, anon, authenticated;
revoke all on function public.help_ttl(), public.duty_ttl(), public.call_duty_set(boolean), public.call_duty_ping(), public.my_call_duty(), public.help_available(),
  public.request_help(text), public.attach_help_code(uuid, text), public.cancel_help_request(uuid), public.help_request_status(uuid),
  public.pending_help_requests(), public.answer_help_request(uuid) from public, anon, authenticated;
grant execute on function public.call_duty_set(boolean), public.call_duty_ping(), public.my_call_duty(), public.pending_help_requests(), public.answer_help_request(uuid) to authenticated;
grant execute on function public.help_available(), public.request_help(text), public.attach_help_code(uuid, text), public.cancel_help_request(uuid), public.help_request_status(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- the read-only role for the nightly backup mirror (scripts/mirror.mjs). The ROLE is created by supabase/mirror_reader.sql (it
-- needs a password you choose); this function gives it SELECT on the tables worth mirroring - and nothing else. Re-running
-- schema.sql re-applies it, because the policy clean-up above would otherwise remove its read policies.
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.apply_mirror_grants() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare t text;
begin
  if not exists (select 1 from pg_roles where rolname = 'mirror_reader') then return; end if;
  execute 'grant usage on schema public to mirror_reader';
  foreach t in array array['audit_log', 'workshops', 'profiles', 'machine_models', 'machines', 'calendar_events', 'service_tasks', 'service_records',
                           'inspection_templates', 'inspections', 'inspection_items', 'parts_requests', 'products', 'settings', 'subscriptions', 'machine_images', 'model_documents',
                           'messages', 'chats', 'chat_members', 'message_images', 'message_reactions', 'staff_phones', 'notify_prefs', 'product_kits', 'product_kit_items', 'product_images', 'booking_requests'] loop
    execute format('grant select on public.%I to mirror_reader', t);
    execute format('drop policy if exists mirror_read on public.%I', t);
    execute format('create policy mirror_read on public.%I for select to mirror_reader using (true)', t);
  end loop;
end $$;
revoke execute on function public.apply_mirror_grants() from public, anon, authenticated;
select public.apply_mirror_grants();

-- 1) Shelf locations can be hidden from mechanics (Admin > Inställningar). Hidden means: the search and article functions leave the location out,
--    and mechanics have no direct read of that column at all (administrators always see it).
-- 2) A booking can be moved to another machine (the update grant gains machine_id).
-- 3) The history of one booking: who changed what, from what to what, and when (read from the tamper-evident audit log).
-- Safe to run twice.

insert into public.settings (key, value) values ('mechanics_see_location', 'true') on conflict (key) do nothing;

revoke select on public.products from authenticated;
grant select (id, manufacturer, part_number, btk, name_sv, name_en, alt_numbers, comments, archived_at, created_at, updated_at, image_url, image_thumb_url, stock, source)
  on public.products to authenticated;

grant update (machine_id) on public.calendar_events to authenticated;

create or replace function public.event_history(p_id uuid)
returns table (id bigint, ts timestamptz, actor_name text, action text, details jsonb)
language sql stable security definer set search_path = public, pg_temp as $$
  select a.id, a.ts, coalesce(nullif(trim(p.display_name), ''), 'okänd användare'), a.action,
         case when (a.details -> 'changes') ? 'machine_id' then jsonb_set(a.details, '{changes,machine_id}', jsonb_build_object(
                'from', (select m.number from public.machines m where m.id::text = a.details #>> '{changes,machine_id,from}'),
                'to',   (select m.number from public.machines m where m.id::text = a.details #>> '{changes,machine_id,to}')))
              else a.details end
  from public.audit_log a left join public.profiles p on p.id = a.actor
  where public.is_staff() and a.entity = 'calendar_events' and a.entity_id = p_id::text
  order by a.id
$$;
revoke all on function public.event_history(uuid), public.can_see_item_location() from public, anon;
grant execute on function public.event_history(uuid), public.can_see_item_location() to authenticated;


-- Performance for a handful of people using the app at the same time. Safe to run more than once.
-- The history of one booking (and any other "what happened to this row") looked through the whole audit log; now it is an index lookup.
create index if not exists audit_log_entity_idx on public.audit_log (entity, entity_id, id desc);
create index if not exists audit_log_client_idx on public.audit_log (actor, ts) where entity = 'client';
-- the calendar and machine pages ask for "not cancelled, ends later than now": a partial index keeps that small as old bookings pile up
create index if not exists calendar_events_live_idx on public.calendar_events (ends_at) where cancelled_at is null;
-- messages: the unread counter and the thread list
create index if not exists messages_recipient_unread_idx on public.messages (recipient_id, id desc);
analyze public.audit_log; analyze public.calendar_events;

-- ======== equipment, options, group bookings (also in live-items.sql) ========
-- ---- models: a category (machine or equipment) and options ------------------------------------------------------------------------------
alter table public.machine_models add column if not exists category text not null default 'maskin';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'machine_models_category_chk') then
    alter table public.machine_models add constraint machine_models_category_chk check (category in ('maskin', 'utrustning'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'machine_models_notes_len_chk') then null; end if;
end $$;
-- options: [{"kind":"item","label":"DPV-H dataloggare","model":"DPV-H"}]  = can be booked together with another model's unit
--          [{"kind":"choice","label":"Vågcell","choices":["Med vågcell","Utan vågcell"],"default":"Med vågcell"}]  = one of several, kept on the booking
alter table public.machine_models add column if not exists options jsonb not null default '[]'::jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'machine_models_options_chk') then
    alter table public.machine_models add constraint machine_models_options_chk check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) <= 10 and length(options::text) <= 2000);
  end if;
end $$;

-- ---- bookings: several machines in one booking, and the chosen options ---------------------------------------------------------------------
alter table public.calendar_events add column if not exists group_id uuid;
alter table public.calendar_events add column if not exists options text[] not null default '{}';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'calendar_events_options_chk') then
    alter table public.calendar_events add constraint calendar_events_options_chk check (cardinality(options) <= 10);
  end if;
end $$;
create index if not exists calendar_events_group_idx on public.calendar_events (group_id) where group_id is not null;
grant update (options) on public.calendar_events to authenticated;

-- which manufacturers the catalogue leaves out (see manufacturer_hidden above)
insert into public.settings (key, value) values
  ('hidden_manufacturers', '["nycander","mapei","brutus","weber","cementa","heidelberg","kraft tool","ecobeton"]'::jsonb)
on conflict (key) do nothing;

grant execute on function public.manufacturer_hidden(text) to authenticated;

-- ---- equipment connected to a machine ------------------------------------------------------------------------------------------------
-- Connect a piece of equipment to a machine. Returns { ok: true, ... } or, when something is in the way and p_replace is false,
-- { ok: false, conflict: 'elsewhere' | 'host_has', ... } with the number of the machine / unit in the way so the app can ask.
-- With p_replace the old pair is broken first and the new one made. Every change is in the audit log (the row trigger on machines).
-- The mechanic's point for a connection, in a running "Före utlämning" list (same rule as noteChange in modules/equipment.js). Points are never
-- deleted: one that no longer applies is signed "ej aktuell" by the person who changed the connection; one a mechanic already did gets a
-- "Koppla loss" point after it. Only called from the two functions below.
create or replace function public.connect_note(p_equipment uuid, p_host uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare ip uuid; en text; mn text; hn text; yes text; no text; last record; add text;
begin
  select id into ip from public.inspections where machine_id = p_host and kind = 'predelivery' and status = 'open' limit 1;
  if ip is null then return; end if;
  select m.number, mo.name into en, mn from public.machines m join public.machine_models mo on mo.code = m.model_code where m.id = p_equipment;
  select number into hn from public.machines where id = p_host;
  yes := left('Koppla ' || en || ' (' || mn || ') till ' || hn, 200);
  no := left('Koppla loss ' || en || ' (' || mn || ') från ' || hn, 200);
  select id, label, done into last from public.inspection_items
    where inspection_id = ip and label in (yes, no) and not (done and coalesce(result, '') = 'na') order by position desc limit 1;
  if p_on then
    if last.id is null or (last.label = no and last.done) then add := yes;
    elsif last.label = yes then return; end if;
  else
    if last.id is null or last.label = no then return; end if;
    if last.done then add := no; end if;
  end if;
  if add is not null then
    insert into public.inspection_items (inspection_id, position, label) select ip, coalesce(max(position) + 1, 0), add from public.inspection_items where inspection_id = ip;
  else
    update public.inspection_items set done = true, result = 'na', note = case when note = '' then 'Utgår: kopplingen togs bort' else note end where id = last.id;
  end if;
end $$;
revoke all on function public.connect_note(uuid, uuid, boolean) from public, anon, authenticated;

create or replace function public.connect_equipment(p_equipment uuid, p_host uuid, p_replace boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare e record; h record; cur record; other record;
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select m.id, m.number, m.model_code, m.host_id, mo.category into e from public.machines m join public.machine_models mo on mo.code = m.model_code where m.id = p_equipment and m.archived_at is null;
  select m.id, m.number, m.model_code, mo.category, mo.manufacturer into h from public.machines m join public.machine_models mo on mo.code = m.model_code where m.id = p_host and m.archived_at is null;
  if e.id is null or h.id is null then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  if e.category <> 'utrustning' then raise exception 'Bara utrustning kan kopplas till en maskin.' using errcode = '22023'; end if;
  if h.category = 'utrustning' then raise exception 'Utrustning kan inte kopplas till annan utrustning.' using errcode = '22023'; end if;
  if public.built_on(e.model_code) is not null and (h.model_code <> public.built_on(e.model_code) or (e.host_id is not null and e.host_id <> h.id)) then
    raise exception '% sitter fast på % och kan inte flyttas.', (select name from public.machine_models where code = e.model_code), public.built_on_name(e.model_code) using errcode = '22023';
  end if;
  if e.model_code = 'ST5VC' and h.model_code <> 'ST5OV' then raise exception 'ST-5 VC vågcell passar bara på ST-5-maskiner.' using errcode = '22023'; end if;
  if e.model_code = 'DPV-H' and upper(h.manufacturer) <> 'HÄNY' then raise exception 'DPV-H dataloggern passar bara på Häny-maskiner.' using errcode = '22023'; end if;
  if e.model_code in ('ID800', 'MA5002ID') and h.model_code <> 'MRC30' then raise exception 'Rotatorn och borrhammaren passar bara på MARINI MR C 30.' using errcode = '22023'; end if;
  if e.model_code = 'FM-H' and h.model_code = 'ST5OV' then raise exception 'Flödesmätaren passar inte på ST-5.' using errcode = '22023'; end if;
  if e.model_code = 'FM-H' and upper(h.manufacturer) not in ('HÄNY', 'AHLM') then raise exception 'Flödesmätaren passar bara på Häny- och AHLM-maskiner.' using errcode = '22023'; end if;
  if e.host_id = h.id then return jsonb_build_object('ok', true, 'unchanged', true, 'equipment', e.number, 'host', h.number); end if;
  -- one of each kind per machine: the one that is there has to be taken off first, nothing is swapped by itself
  -- (the rotary head ID800 and the drifter MA5002ID share one place on the mast, so they count as the same kind)
  select id, number into other from public.machines where host_id = h.id and id <> e.id and archived_at is null
     and (model_code = e.model_code or (model_code in ('ID800', 'MA5002ID') and e.model_code in ('ID800', 'MA5002ID'))) limit 1;
  if other.id is not null then
    return jsonb_build_object('ok', false, 'conflict', 'host_has', 'equipment', e.number, 'host', h.number, 'unit_id', other.id, 'unit', other.number);
  end if;
  -- already on another (active) machine?
  select id, number into cur from public.machines where id = e.host_id and archived_at is null;          -- no row (null) when it is on none, or on one that is archived
  if cur.id is not null and not p_replace then
    return jsonb_build_object('ok', false, 'conflict', 'elsewhere', 'equipment', e.number, 'host_id', cur.id, 'host', cur.number, 'new_host', h.number);
  end if;
  update public.machines set host_id = h.id where id = e.id;
  if cur.id is not null then perform public.connect_note(e.id, cur.id, false); end if;       -- it left that machine
  perform public.connect_note(e.id, h.id, true);                                             -- a running "Före utlämning" list here gets the note at once
  return jsonb_build_object('ok', true, 'equipment', e.number, 'host', h.number, 'was', cur.number);
end $$;
revoke all on function public.connect_equipment(uuid, uuid, boolean) from public, anon;
grant execute on function public.connect_equipment(uuid, uuid, boolean) to authenticated;

create or replace function public.disconnect_equipment(p_equipment uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare old uuid;
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select host_id into old from public.machines where id = p_equipment;
  if old is null then return; end if;
  if exists (select 1 from public.machines where id = p_equipment and public.built_on(model_code) is not null) then
    raise exception '%', (select format('%s sitter fast på %s och kan inte kopplas loss.', mo.name, public.built_on_name(mo.code)) from public.machines x join public.machine_models mo on mo.code = x.model_code where x.id = p_equipment) using errcode = '22023';
  end if;
  update public.machines set host_id = null where id = p_equipment;
  perform public.connect_note(p_equipment, old, false);
end $$;
revoke all on function public.disconnect_equipment(uuid) from public, anon;
grant execute on function public.disconnect_equipment(uuid) to authenticated;

-- the catalogue search is for signed-in staff: a function created again gets the default grant to everybody, so take it away from anon explicitly
revoke execute on function public.search_products(text, int) from public, anon;
grant execute on function public.search_products(text, int) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- CUSTOMERS: användare (role 'user') and partners. The least anyone can have: they see whether machines are available / rented / reserved,
-- ask for a quote or a booking, follow their own bookings, and open the manuals of the machine they have booked.
--
-- HOW THEY ARE KEPT OUT: every policy on every table asks for is_staff() (or the person's own row), so a customer reads NO table at all.
-- Everything they can do goes through the functions below (security definer, each one asks is_customer() and only touches auth.uid()'s rows).
-- Accounts are made by an administrator only (public sign-up stays off); an admin sets role 'user' and, for a partner, the partner flag.
-- A customer never sees who rented or reserved a machine, never a name, a note or a price they were not given.
-- ---------------------------------------------------------------------------------------------------------------------
do $$ begin
  if not exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'app_role' and e.enumlabel = 'user') then
    alter type public.app_role add value 'user';
  end if;
end $$;

alter table public.profiles add column if not exists partner boolean not null default false;
alter table public.machines add column if not exists released_at timestamptz;                 -- the mechanic said: inspected, back in the park
alter table public.machines add column if not exists buffer_days integer check (buffer_days is null or buffer_days between 0 and 30);   -- null = the setting
alter table public.calendar_events add column if not exists open_ended boolean not null default false;      -- "tillsvidare": rented until further notice

insert into public.settings (key, value) values
  ('inspection_buffer_days', '3'),            -- working days a machine stays "reserved" after a rental, while the mechanics look at it
  ('customer_full_removal', 'false'),         -- true: deleting an account also deletes the person's old requests (default: they stay, anonymised, for the books)
  ('customer_assistant_limit', '5'),          -- assistant questions per day: användare
  ('partner_assistant_limit', '10'),          -- ... and partner
  ('request_sms', 'false')                    -- text message to administrators when a request comes in (they must also have saved a number)
on conflict (key) do nothing;

create or replace function public.is_customer() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select p.active and p.role::text = 'user' from public.profiles p where p.id = auth.uid()), false)
$$;
create or replace function public.is_partner() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select p.active and p.role::text = 'user' and p.partner from public.profiles p where p.id = auth.uid()), false)
$$;
revoke all on function public.is_customer(), public.is_partner() from public, anon;
grant execute on function public.is_customer(), public.is_partner() to authenticated, service_role;

create or replace function public.add_working_days(p_from date, p_days integer) returns date
language plpgsql immutable set search_path = public, pg_temp as $$
declare d date := p_from; n integer := 0;
begin
  while n < greatest(coalesce(p_days, 0), 0) loop
    d := d + 1;
    if extract(isodow from d) < 6 then n := n + 1; end if;          -- Saturday and Sunday do not count (public holidays are not known)
  end loop;
  return d;
end $$;
revoke all on function public.add_working_days(date, integer) from public, anon, authenticated;          -- only the functions below use it (they run as their owner)

-- a booking day is a day in Sweden: where it starts, which day an end belongs to (an end at midnight belongs to the day before), and today
create or replace function public.day_start(p_day date) returns timestamptz language sql stable set search_path = public, pg_temp as $$
  select p_day::timestamp at time zone 'Europe/Stockholm'
$$;
create or replace function public.end_day(p_end timestamptz) returns date language sql stable set search_path = public, pg_temp as $$
  select ((p_end - interval '1 second') at time zone 'Europe/Stockholm')::date
$$;
create or replace function public.local_today() returns date language sql stable set search_path = public, pg_temp as $$
  select (now() at time zone 'Europe/Stockholm')::date
$$;
revoke all on function public.day_start(date), public.end_day(timestamptz), public.local_today() from public, anon, authenticated;

-- ---- tables (no grants to anyone: only the functions below read and write them) ------------------------------------------
create table if not exists public.booking_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete set null,
  machine_id uuid references public.machines (id),
  model_code text references public.machine_models (code),
  kind text not null check (kind in ('quote', 'book')),
  rent_type text not null check (rent_type in ('dag', 'vecka', 'tillsvidare')),
  start_date date not null,
  end_date date,
  location text not null default '' check (char_length(location) <= 200),
  details text not null default '' check (char_length(details) <= 2000),
  contact_name text not null default '' check (char_length(contact_name) <= 80),
  contact_phone text not null default '' check (contact_phone = '' or contact_phone ~ '^\+?[0-9][0-9 ()-]{6,18}$'),
  contact_email text not null default '' check (char_length(contact_email) <= 254),
  company text not null default '' check (char_length(company) <= 80),
  preferred text not null default 'email' check (preferred in ('email', 'phone')),
  consent_at timestamptz,
  status text not null default 'ny' check (status in ('ny', 'godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll', 'avslutad', 'avvisad', 'avbruten')),
  event_id uuid references public.calendar_events (id),
  staff_note text not null default '' check (char_length(staff_note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (machine_id is not null or model_code is not null),
  check (rent_type = 'tillsvidare' or end_date is not null),
  check (end_date is null or end_date >= start_date)
);
create index if not exists booking_requests_user_idx on public.booking_requests (user_id, created_at desc);
create index if not exists booking_requests_machine_idx on public.booking_requests (machine_id, status);
create index if not exists booking_requests_open_idx on public.booking_requests (status) where status in ('ny', 'godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll');

create table if not exists public.customer_info (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  phone text not null default '' check (phone = '' or phone ~ '^\+?[0-9][0-9 ()-]{6,18}$'),
  company text not null default '' check (char_length(company) <= 80),
  email_optin boolean not null default true,
  sms_optin boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.customer_notices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (char_length(kind) <= 30),
  title text not null check (char_length(title) <= 120),
  body text not null default '' check (char_length(body) <= 600),
  link text not null default '' check (char_length(link) <= 120),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  expires_at timestamptz not null default now() + interval '14 days',           -- they do not linger: gone after two weeks, or when dismissed
  dedupe text
);
create unique index if not exists customer_notices_dedupe_idx on public.customer_notices (user_id, dedupe) where dedupe is not null;
create index if not exists customer_notices_user_idx on public.customer_notices (user_id, created_at desc);

create table if not exists public.machine_watches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  machine_id uuid not null references public.machines (id),
  any_of_model boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, machine_id, any_of_model)
);

create table if not exists public.customer_outbox (
  id bigserial primary key,
  to_user uuid references public.profiles (id) on delete cascade,
  to_admins boolean not null default false,
  subject text not null check (char_length(subject) <= 200),
  body text not null check (char_length(body) <= 4000),
  sms text not null default '' check (char_length(sms) <= 320),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  tries integer not null default 0,
  check (to_user is not null or to_admins)
);
create index if not exists customer_outbox_pending_idx on public.customer_outbox (id) where sent_at is null;
alter table public.customer_outbox add column if not exists next_try timestamptz not null default now();   -- a failed mail waits longer each time

create table if not exists public.customer_state_memo (
  machine_id uuid primary key references public.machines (id) on delete cascade,
  state text not null,
  updated_at timestamptz not null default now()
);

alter table public.booking_requests enable row level security;
alter table public.customer_info enable row level security;
alter table public.customer_notices enable row level security;
alter table public.machine_watches enable row level security;
alter table public.customer_outbox enable row level security;
alter table public.customer_state_memo enable row level security;
revoke all on public.booking_requests, public.customer_info, public.customer_notices, public.machine_watches, public.customer_outbox, public.customer_state_memo from public, anon, authenticated;
grant select, insert, update, delete on public.customer_outbox, public.customer_state_memo, public.customer_notices to service_role;
grant select on public.booking_requests, public.customer_info, public.machine_watches to service_role;
grant usage, select on sequence public.customer_outbox_id_seq to service_role;

-- ---- what state a machine is in, as a customer may see it --------------------------------------------------------------------
-- state: ledig | uthyrd | reserverad. why (for reserverad): bokad | transport | kontroll | service. Never who, never a note.
create or replace function public.customer_state(p_machine uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t timestamptz := now(); av jsonb; m public.machines; last_end timestamptz; buf integer; ev record; nxt timestamptz;
begin
  select * into m from public.machines where id = p_machine and archived_at is null;
  if not found then return null; end if;
  av := public.machine_availability(p_machine);
  select min(starts_at) into nxt from public.calendar_events
   where machine_id = p_machine and cancelled_at is null and kind in ('rental', 'service', 'reserved') and starts_at > t;
  if av ->> 'state' = 'uthyrd' then
    select bool_or(open_ended) as is_open into ev from public.calendar_events
     where machine_id = p_machine and cancelled_at is null and kind = 'rental' and starts_at <= t and ends_at > t;
    return jsonb_build_object('state', 'uthyrd', 'why', null, 'until', case when coalesce(ev.is_open, false) then null else av ->> 'until' end, 'open', coalesce(ev.is_open, false), 'next_start', nxt);
  end if;
  if av ->> 'state' = 'service' then
    return jsonb_build_object('state', 'reserverad', 'why', case when (av ->> 'inspecting') = 'true' then 'kontroll' else 'service' end, 'until', av ->> 'until', 'open', false, 'next_start', nxt);
  end if;
  if exists (select 1 from public.booking_requests where machine_id = p_machine and status in ('kontroll_klar', 'skickad')) then
    return jsonb_build_object('state', 'reserverad', 'why', 'transport', 'until', null, 'open', false, 'next_start', nxt);
  end if;
  select min(ends_at) as e into ev from public.calendar_events
   where machine_id = p_machine and cancelled_at is null and kind = 'reserved' and starts_at <= t and ends_at > t;
  if ev.e is not null then
    return jsonb_build_object('state', 'reserverad', 'why', 'bokad', 'until', ev.e, 'open', false, 'next_start', nxt);
  end if;
  select max(ends_at) into last_end from public.calendar_events where machine_id = p_machine and cancelled_at is null and kind = 'rental' and ends_at <= t;
  if last_end is not null and (m.released_at is null or m.released_at < last_end) then
    buf := coalesce(m.buffer_days, (select nullif(value #>> '{}', '')::integer from public.settings where key = 'inspection_buffer_days'), 3);
    if t < public.day_start(public.add_working_days(public.end_day(last_end), buf) + 1) then
      return jsonb_build_object('state', 'reserverad', 'why', 'kontroll', 'until', public.add_working_days(public.end_day(last_end), buf), 'open', false, 'next_start', nxt);
    end if;
  end if;
  return jsonb_build_object('state', 'ledig', 'why', null, 'until', null, 'open', false, 'next_start', nxt);
end $$;
revoke all on function public.customer_state(uuid) from public, anon, authenticated;

-- the whole park, as a customer sees it
create or replace function public.customer_park() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (public.is_customer() or public.is_staff()) then raise exception 'inte behörig' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id, 'number', m.number, 'model_code', m.model_code, 'model_name', mo.name, 'manufacturer', mo.manufacturer, 'category', mo.category,
      'state', public.customer_state(m.id),
      'image', (select i.thumb from public.machine_images i where i.machine_id = m.id and i.is_main limit 1),
      'equipped', coalesce((select jsonb_agg(eo.name order by eo.name) from public.machines e join public.machine_models eo on eo.code = e.model_code where e.host_id = m.id and e.archived_at is null), '[]'::jsonb)
    ) order by m.number)
    from public.machines m join public.machine_models mo on mo.code = m.model_code
   where m.archived_at is null and m.host_id is null), '[]'::jsonb);
end $$;

-- may this customer open that manual / document (a model code or a document code)? Only while a booking of theirs is approved or running
create or replace function public.customer_may_open(p_code text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c text := upper(trim(coalesce(p_code, '')));
begin
  if c = '' or not public.is_customer() then return false; end if;
  return exists (
    select 1 from public.booking_requests r join public.machines m on m.id = r.machine_id
     where r.user_id = auth.uid() and r.status in ('godkand', 'kontroll_klar', 'skickad', 'uthyrd')
       and (m.model_code = c
            or exists (select 1 from public.model_documents d where d.code = c and d.archived_at is null and d.model_code = m.model_code)
            or exists (select 1 from public.machines e where e.host_id = m.id and e.archived_at is null
                        and (e.model_code = c or exists (select 1 from public.model_documents d2 where d2.code = c and d2.archived_at is null and d2.model_code = e.model_code)))));
end $$;
revoke all on function public.customer_may_open(text) from public, anon;
grant execute on function public.customer_may_open(text) to authenticated;

-- one machine: the technical page. Documents, the call details and the like only while a booking of theirs is on.
create or replace function public.customer_machine(p_number text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m record; mine boolean; mystat text;
begin
  if not (public.is_customer() or public.is_staff()) then raise exception 'inte behörig' using errcode = '42501'; end if;
  select ma.id, ma.number, ma.model_code, ma.accessories, mo.name as model_name, mo.manufacturer, mo.notes, mo.category, mo.manual_path
    into m from public.machines ma join public.machine_models mo on mo.code = ma.model_code
   where ma.number = upper(trim(coalesce(p_number, ''))) and ma.archived_at is null;
  if not found then return null; end if;
  select status into mystat from public.booking_requests where machine_id = m.id and user_id = auth.uid() and status in ('godkand', 'kontroll_klar', 'skickad', 'uthyrd') order by created_at desc limit 1;
  mine := mystat is not null;
  return jsonb_build_object(
    'id', m.id, 'number', m.number, 'model_code', m.model_code, 'model_name', m.model_name, 'manufacturer', m.manufacturer, 'category', m.category,
    'notes', m.notes, 'accessories', to_jsonb(m.accessories),
    'state', public.customer_state(m.id),
    'image', (select i.thumb from public.machine_images i where i.machine_id = m.id and i.is_main limit 1),
    'equipped', coalesce((select jsonb_agg(jsonb_build_object('model_code', eo.code, 'name', eo.name) order by eo.name) from public.machines e join public.machine_models eo on eo.code = e.model_code where e.host_id = m.id and e.archived_at is null), '[]'::jsonb),
    'mine', mine, 'my_status', mystat,
    'manual', case when mine and m.manual_path is not null then m.model_code end,
    'documents', case when mine then coalesce((select jsonb_agg(jsonb_build_object('code', d.code, 'title', d.title) order by d.position, d.code) from public.model_documents d
                                                  where d.archived_at is null and (d.model_code = m.model_code or d.model_code in (select e.model_code from public.machines e where e.host_id = m.id and e.archived_at is null))), '[]'::jsonb) else '[]'::jsonb end,
    'equipment_manuals', case when mine then coalesce((select jsonb_agg(jsonb_build_object('model_code', eo.code, 'name', eo.name) order by eo.name) from public.machines e join public.machine_models eo on eo.code = e.model_code
                                                  where e.host_id = m.id and e.archived_at is null and eo.manual_path is not null), '[]'::jsonb) else '[]'::jsonb end,
    'contact', case when mine then public.public_contact() end,
    'watching', (select jsonb_build_object('machine', exists (select 1 from public.machine_watches w where w.user_id = auth.uid() and w.machine_id = m.id and not w.any_of_model),
                                            'model', exists (select 1 from public.machine_watches w where w.user_id = auth.uid() and w.machine_id = m.id and w.any_of_model))),
    'same_model_count', (select count(*) from public.machines x where x.model_code = m.model_code and x.archived_at is null and x.host_id is null));
end $$;

-- the calendar a customer sees: rented / reserved periods, nothing else. After a rental the machine stays reserved for the inspection.
create or replace function public.customer_calendar(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare buf_default integer := coalesce((select nullif(value #>> '{}', '')::integer from public.settings where key = 'inspection_buffer_days'), 3);
begin
  if not (public.is_customer() or public.is_staff()) then raise exception 'inte behörig' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then raise exception 'bad range' using errcode = '22023'; end if;
  return coalesce((select jsonb_agg(x order by x ->> 'starts_at') from (
    select jsonb_build_object('machine_id', m.id, 'number', m.number, 'model_name', mo.name,
             'kind', case when e.kind = 'rental' then 'uthyrd' else 'reserverad' end,
             'why', case e.kind when 'rental' then 'hyrd' when 'service' then 'service' else 'bokad' end,
             'starts_at', e.starts_at, 'ends_at', e.ends_at, 'open', e.open_ended) as x
      from public.calendar_events e join public.machines m on m.id = e.machine_id join public.machine_models mo on mo.code = m.model_code
     where e.cancelled_at is null and m.archived_at is null and m.host_id is null and e.starts_at < p_to and e.ends_at > p_from
    union all
    select jsonb_build_object('machine_id', m.id, 'number', m.number, 'model_name', mo.name, 'kind', 'reserverad', 'why', 'kontroll',
             'starts_at', e.ends_at, 'ends_at', public.day_start(public.add_working_days(public.end_day(e.ends_at), coalesce(m.buffer_days, buf_default)) + 1), 'open', false)
      from public.calendar_events e join public.machines m on m.id = e.machine_id join public.machine_models mo on mo.code = m.model_code
     where e.kind = 'rental' and e.cancelled_at is null and not e.open_ended and m.archived_at is null and m.host_id is null
       and (m.released_at is null or m.released_at < e.ends_at)
       and e.ends_at < p_to and public.day_start(public.add_working_days(public.end_day(e.ends_at), coalesce(m.buffer_days, buf_default)) + 1) > p_from
  ) s), '[]'::jsonb);
end $$;

-- ---- a request for a quote or a booking -------------------------------------------------------------------------------------
create or replace function public.create_booking_request(
  p_machine uuid, p_kind text, p_rent_type text, p_start date, p_end date, p_location text, p_details text,
  p_name text, p_company text, p_phone text, p_email text, p_preferred text, p_consent boolean)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); rid uuid; m record; ph text := trim(coalesce(p_phone, '')); em text := lower(trim(coalesce(p_email, ''))); nm text := left(public.one_line(p_name), 80);
        who text; txt text;
begin
  -- cut to length before anything is built from them: the mail to the admins has its own limits
  p_company := left(public.one_line(p_company), 80); p_location := left(public.one_line(p_location), 200); p_details := left(trim(coalesce(p_details, '')), 2000); em := left(em, 254);
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  if not coalesce(p_consent, false) then raise exception 'Du måste godkänna att vi sparar uppgifterna för att kunna behandla förfrågan.' using errcode = '22023'; end if;
  if p_kind not in ('quote', 'book') or p_rent_type not in ('dag', 'vecka', 'tillsvidare') then raise exception 'ogiltig förfrågan' using errcode = '22023'; end if;
  if p_start is null or p_start < public.local_today() then raise exception 'Startdatumet måste vara från och med i dag.' using errcode = '22023'; end if;
  if p_start > public.local_today() + 730 then raise exception 'Startdatumet kan vara högst två år framåt.' using errcode = '22023'; end if;
  if p_rent_type <> 'tillsvidare' and (p_end is null or p_end < p_start) then raise exception 'Slutdatumet måste vara efter startdatumet.' using errcode = '22023'; end if;
  if p_rent_type <> 'tillsvidare' and p_end > p_start + 730 then raise exception 'En bokning kan vara högst två år.' using errcode = '22023'; end if;
  if ph <> '' and ph !~ '^\+?[0-9][0-9 ()-]{6,18}$' then raise exception 'Mobilnumret ser inte rätt ut (ange gärna landskod, t.ex. +46).' using errcode = '22023'; end if;
  if em <> '' and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-postadressen ser inte rätt ut.' using errcode = '22023'; end if;
  if em = '' then select lower(email) into em from public.profiles where id = uid; end if;
  if ph = '' and coalesce(p_preferred, 'email') = 'phone' then raise exception 'Ange ett nummer om vi ska ringa dig.' using errcode = '22023'; end if;
  if (select count(*) from public.booking_requests where user_id = uid and created_at > now() - interval '1 hour') >= 8 then raise exception 'Du har skickat många förfrågningar nyligen. Vänta en stund.' using errcode = 'P0001'; end if;
  select ma.id, ma.number, ma.model_code, ma.host_id, mo.name as model_name, mo.category into m from public.machines ma join public.machine_models mo on mo.code = ma.model_code where ma.id = p_machine and ma.archived_at is null;
  if not found then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  if public.built_on(m.model_code) is not null then raise exception '% hyrs ut ihop med % - fråga efter %.', m.model_name, public.built_on_name(m.model_code), public.built_on_name(m.model_code) using errcode = '22023'; end if;
  if m.host_id is not null then raise exception 'Utrustningen sitter på en maskin - fråga efter maskinen.' using errcode = '22023'; end if;
  insert into public.booking_requests (user_id, machine_id, model_code, kind, rent_type, start_date, end_date, location, details, contact_name, contact_phone, contact_email, company, preferred, consent_at)
  values (uid, m.id, m.model_code, p_kind, p_rent_type, p_start, case when p_rent_type = 'tillsvidare' then null else p_end end, left(trim(coalesce(p_location, '')), 200), left(trim(coalesce(p_details, '')), 2000),
          nm, ph, left(em, 254), left(trim(coalesce(p_company, '')), 80), case when p_preferred = 'phone' then 'phone' else 'email' end, now())
  returning booking_requests.id into rid;
  insert into public.customer_info (user_id, phone, company) values (uid, ph, left(trim(coalesce(p_company, '')), 80))
  on conflict (user_id) do update set phone = case when public.customer_info.phone = '' then excluded.phone else public.customer_info.phone end,
                                      company = case when public.customer_info.company = '' then excluded.company else public.customer_info.company end, updated_at = now();
  who := coalesce(nullif(nm, ''), em);
  txt := format(E'%s från %s%s\n\nMaskin: %s (%s)\nTyp: %s\nFrån: %s%s\nPlats: %s\nKontakt: %s%s\nFöredragen kontakt: %s\n\n%s\n\nÖppna appen: Maskinpark > Förfrågningar.',
         case when p_kind = 'book' then 'Bokningsförfrågan' else 'Begäran om offert' end, who, case when coalesce(p_company, '') <> '' then ' (' || trim(p_company) || ')' else '' end,
         m.number, m.model_name, p_rent_type, p_start, case when p_rent_type = 'tillsvidare' then ' tillsvidare' else ' till ' || p_end end,
         coalesce(nullif(trim(p_location), ''), '-'), coalesce(nullif(em, ''), '-'), case when ph <> '' then ', ' || ph else '' end,
         case when p_preferred = 'phone' then 'telefon' else 'e-post' end, coalesce(nullif(trim(p_details), ''), '(inget meddelande)'));
  insert into public.customer_outbox (to_admins, subject, body, sms)
  values (true, left(case when p_kind = 'book' then 'Ny bokningsförfrågan: ' else 'Ny offertförfrågan: ' end || m.number || ' (' || who || ')', 200), txt,
          left(case when p_kind = 'book' then 'Bokningsförfrågan ' else 'Offertförfrågan ' end || m.number || ' från ' || who || case when ph <> '' then ', ' || ph else '' end, 300));
  perform public.audit_append('request.created', 'booking_requests', rid::text, jsonb_build_object('machine', m.number, 'kind', p_kind, 'rent_type', p_rent_type));
  return rid;
end $$;

create or replace function public.my_requests() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'rent_type', r.rent_type, 'start_date', r.start_date, 'end_date', r.end_date, 'status', r.status,
            'machine_number', m.number, 'model_name', mo.name, 'created_at', r.created_at, 'updated_at', r.updated_at) order by r.created_at desc)
     from public.booking_requests r left join public.machines m on m.id = r.machine_id left join public.machine_models mo on mo.code = r.model_code where r.user_id = auth.uid()), '[]'::jsonb);
end $$;

create or replace function public.cancel_my_request(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.booking_requests;
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select * into r from public.booking_requests where id = p_id and user_id = auth.uid() for update;
  if not found then raise exception 'Förfrågan finns inte.' using errcode = 'P0002'; end if;
  if r.status not in ('ny', 'godkand') then raise exception 'Den här bokningen går inte att avboka själv - ring oss.' using errcode = 'P0001'; end if;
  update public.booking_requests set status = 'avbruten', updated_at = now() where id = p_id;
  if r.event_id is not null then update public.calendar_events set cancelled_at = now() where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;
  insert into public.customer_outbox (to_admins, subject, body, sms)
  values (true, 'Förfrågan avbruten av kunden', 'En kund har avbrutit sin förfrågan (' || p_id || '). Se Förfrågningar i appen.', 'Kund avbröt en förfrågan');
  perform public.audit_append('request.cancelled', 'booking_requests', p_id::text, '{}'::jsonb);
end $$;

-- ---- notices (they expire), watching a machine, own contact details ---------------------------------------------------------
create or replace function public.my_notices() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  delete from public.customer_notices where user_id = auth.uid() and expires_at <= now();
  return coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'title', n.title, 'body', n.body, 'link', n.link, 'created_at', n.created_at, 'read', n.read_at is not null) order by n.created_at desc)
                     from (select * from public.customer_notices where user_id = auth.uid() order by created_at desc limit 50) n), '[]'::jsonb);
end $$;
create or replace function public.mark_notices_read() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  update public.customer_notices set read_at = now(), expires_at = least(expires_at, now() + interval '3 days') where user_id = auth.uid() and read_at is null;     -- seen: gone in three days
end $$;
create or replace function public.dismiss_notice(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  delete from public.customer_notices where id = p_id and user_id = auth.uid();
end $$;

create or replace function public.watch_machine(p_machine uuid, p_any_of_model boolean default false) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  if not exists (select 1 from public.machines where id = p_machine and archived_at is null) then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  if (select count(*) from public.machine_watches where user_id = auth.uid()) >= 20 then raise exception 'Du bevakar redan många maskiner.' using errcode = 'P0001'; end if;
  insert into public.machine_watches (user_id, machine_id, any_of_model) values (auth.uid(), p_machine, coalesce(p_any_of_model, false)) on conflict do nothing;
end $$;
create or replace function public.unwatch_machine(p_machine uuid, p_any_of_model boolean default false) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  delete from public.machine_watches where user_id = auth.uid() and machine_id = p_machine and any_of_model = coalesce(p_any_of_model, false);
end $$;

create or replace function public.my_customer_info() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare ci public.customer_info; p public.profiles;
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select * into p from public.profiles where id = auth.uid();
  select * into ci from public.customer_info where user_id = auth.uid();
  return jsonb_build_object('email', p.email, 'name', p.display_name, 'partner', p.partner, 'phone', coalesce(ci.phone, ''), 'company', coalesce(ci.company, ''),
                            'email_optin', coalesce(ci.email_optin, true), 'sms_optin', coalesce(ci.sms_optin, false));
end $$;
create or replace function public.save_my_customer_info(p_name text, p_phone text, p_company text, p_email_optin boolean, p_sms_optin boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare ph text := trim(coalesce(p_phone, ''));
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  if ph <> '' and ph !~ '^\+?[0-9][0-9 ()-]{6,18}$' then raise exception 'Mobilnumret ser inte rätt ut (ange gärna landskod, t.ex. +46).' using errcode = '22023'; end if;
  update public.profiles set display_name = left(public.one_line(p_name), 60) where id = auth.uid();
  insert into public.customer_info (user_id, phone, company, email_optin, sms_optin) values (auth.uid(), ph, left(public.one_line(p_company), 80), coalesce(p_email_optin, true), coalesce(p_sms_optin, false) and ph <> '')
  on conflict (user_id) do update set phone = excluded.phone, company = excluded.company, email_optin = excluded.email_optin, sms_optin = excluded.sms_optin, updated_at = now();
end $$;

-- ---- deleting your own account ---------------------------------------------------------------------------------------------------
-- Removes ONLY the caller's own login and personal details. It asks for a sign-in from the last ten minutes (the app asks for the password
-- again), refuses staff, and takes no argument, so there is no way to point it at anybody else. Old requests stay for the accounts, without
-- name, number, e-mail, company, place or message - unless an administrator has switched on customer_full_removal.
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); wipe boolean := coalesce((select (value #>> '{}') = 'true' from public.settings where key = 'customer_full_removal'), false); signed_in bigint; waiting int;
begin
  if uid is null or not public.is_customer() then raise exception 'Bara ett kundkonto kan tas bort här.' using errcode = '42501'; end if;
  -- when the PASSWORD was last typed (the token's "amr" list keeps that time). Not the token's own age ("iat"): every automatic
  -- refresh makes a new token, so whoever got hold of a session would always look newly signed in.
  begin
    select max((a ->> 'timestamp')::numeric)::bigint into signed_in from jsonb_array_elements(auth.jwt() -> 'amr') a where a ->> 'method' = 'password';
  exception when others then signed_in := null; end;
  if signed_in is null or signed_in < extract(epoch from now())::bigint - 600 then raise exception 'Logga in igen för att ta bort kontot.' using errcode = 'P0001'; end if;
  if exists (select 1 from public.booking_requests where user_id = uid and status in ('kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll')) then
    raise exception 'Du har en pågående hyra. Kontakta oss innan kontot tas bort.' using errcode = 'P0001';
  end if;
  -- what has not started yet is cancelled with the account, and the machine is free again
  with gone as (update public.booking_requests set status = 'avbruten', updated_at = now() where user_id = uid and status in ('ny', 'godkand') returning event_id),
       freed as (update public.calendar_events c set cancelled_at = now() from gone where (c.id = gone.event_id or c.group_id = gone.event_id) and c.cancelled_at is null returning c.id)
  select count(*) into waiting from gone;
  if waiting > 0 then
    insert into public.customer_outbox (to_admins, subject, body, sms) values (true, 'Kundkonto borttaget', 'En kund har tagit bort sitt konto. Förfrågningar som inte hade börjat är avbrutna. Se Förfrågningar i appen.', 'Kundkonto borttaget, förfrågan avbruten');
  end if;
  if wipe then
    delete from public.booking_requests where user_id = uid;
  else
    update public.booking_requests set user_id = null, contact_name = '', contact_phone = '', contact_email = '', company = '', location = '', details = '', staff_note = '', updated_at = now() where user_id = uid;
  end if;
  perform public.audit_append('customer.deleted', 'profiles', uid::text, jsonb_build_object('full_removal', wipe));
  delete from auth.users where id = uid;               -- the profile, the contact details, notices and watches go with it (on delete cascade)
end $$;

-- ---- the staff side: requests and their steps ---------------------------------------------------------------------------------------
create or replace function public.staff_requests(p_all boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'rent_type', r.rent_type, 'start_date', r.start_date, 'end_date', r.end_date, 'status', r.status,
            'machine_id', r.machine_id, 'machine_number', m.number, 'model_code', r.model_code, 'model_name', mo.name, 'location', r.location, 'details', r.details,
            'contact_name', r.contact_name, 'contact_phone', r.contact_phone, 'contact_email', r.contact_email, 'company', r.company, 'preferred', r.preferred,
            'partner', coalesce(p.partner, false), 'staff_note', r.staff_note, 'created_at', r.created_at, 'updated_at', r.updated_at) order by r.created_at desc)
     from public.booking_requests r left join public.machines m on m.id = r.machine_id left join public.machine_models mo on mo.code = r.model_code left join public.profiles p on p.id = r.user_id
    where p_all or r.status in ('ny', 'godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll')), '[]'::jsonb);
end $$;

create or replace function public.notice_for(p_user uuid, p_kind text, p_title text, p_body text, p_link text, p_dedupe text, p_mail boolean default true) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_user is null then return; end if;
  insert into public.customer_notices (user_id, kind, title, body, link, dedupe) values (p_user, left(p_kind, 30), left(p_title, 120), left(coalesce(p_body, ''), 600), left(coalesce(p_link, ''), 120), p_dedupe)
  on conflict (user_id, dedupe) where dedupe is not null do nothing;
  if p_mail and found then
    insert into public.customer_outbox (to_user, subject, body, sms) values (p_user, left(p_title, 200), left(coalesce(p_body, p_title), 4000), left(p_title, 300));
  end if;
end $$;
revoke all on function public.notice_for(uuid, text, text, text, text, text, boolean) from public, anon, authenticated;

-- move a request one step on. Steps: ny > godkand > kontroll_klar > skickad > uthyrd > aterlamnad > pa_kontroll > avslutad. ny can be avvisad, anything before uthyrd avbruten.
create or replace function public.set_booking_stage(p_id uuid, p_stage text, p_machine uuid default null, p_note text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.booking_requests; m public.machines; ev uuid; s timestamptz; e timestamptz; ok boolean; is_open boolean;
        u record; unit uuid; code text; words text; line text; extra uuid[] := '{}';
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select * into r from public.booking_requests where id = p_id for update;
  if not found then raise exception 'Förfrågan finns inte.' using errcode = 'P0002'; end if;
  if p_stage = r.status then                                -- same step again: only the note
    update public.booking_requests set staff_note = left(coalesce(nullif(trim(p_note), ''), staff_note), 1000), updated_at = now() where id = p_id;
    return;
  end if;
  ok := (r.status, p_stage) in (('ny', 'godkand'), ('ny', 'avvisad'), ('godkand', 'kontroll_klar'), ('kontroll_klar', 'skickad'), ('godkand', 'skickad'), ('skickad', 'uthyrd'), ('kontroll_klar', 'uthyrd'),
                                ('uthyrd', 'aterlamnad'), ('skickad', 'aterlamnad'), ('aterlamnad', 'pa_kontroll'), ('aterlamnad', 'avslutad'), ('pa_kontroll', 'avslutad'))
        or (p_stage = 'avbruten' and r.status in ('ny', 'godkand', 'kontroll_klar', 'skickad'));
  if not ok then raise exception 'Det går inte att gå från % till %.', r.status, p_stage using errcode = 'P0001'; end if;
  if p_stage = 'godkand' and not public.is_admin() then raise exception 'Bara en administratör kan godkänna en bokning.' using errcode = '42501'; end if;
  if p_stage = 'godkand' then perform pg_advisory_xact_lock(hashtext('maskinpark.approve')); end if;      -- two approvals at the same moment: the second one waits, and then sees what the first one booked
  select * into m from public.machines where id = coalesce(p_machine, r.machine_id) and archived_at is null;
  if p_stage = 'godkand' then
    if not found then raise exception 'Välj vilken maskin bokningen gäller.' using errcode = '22023'; end if;
    if m.model_code <> r.model_code then raise exception 'Den valda maskinen är av en annan modell än den som efterfrågades.' using errcode = '22023'; end if;
    is_open := r.rent_type = 'tillsvidare'; s := public.day_start(r.start_date); e := case when is_open then s + interval '799 days' else public.day_start(r.end_date + 1) end;
    if exists (select 1 from public.calendar_events c where c.machine_id = m.id and c.cancelled_at is null and c.kind in ('rental', 'service', 'reserved') and c.starts_at < e and c.ends_at > s) then
      raise exception 'Maskinen är redan upptagen under den tiden.' using errcode = 'P0001';
    end if;
    -- the MR C 30: the rotary head / drifter named on the first line of the request (modules/drill-units.js) is reserved for the same days
    line := split_part(r.details, E'\n', 1);
    if m.model_code = 'MRC30' and line like 'Borraggregat: %' then
      for code, words in select * from (values ('ID800', 'id 800'), ('MA5002ID', 'ma 500/2 id')) as v(c, w) loop
        continue when position(words in lower(line)) = 0;
        continue when not exists (select 1 from public.machines where model_code = code and archived_at is null);
        select x.id into unit from public.machines x where x.model_code = code and x.archived_at is null
           and not exists (select 1 from public.calendar_events c where c.machine_id = x.id and c.cancelled_at is null and c.kind in ('rental', 'service', 'reserved') and c.starts_at < e and c.ends_at > s)
         order by x.seq limit 1;
        if unit is null then
          select number into u from public.machines where model_code = code and archived_at is null order by seq limit 1;
          raise exception '% är redan upptagen under den tiden.', u.number using errcode = 'P0001';
        end if;
        extra := extra || unit;
      end loop;
    end if;
    insert into public.calendar_events (machine_id, kind, title, note, starts_at, ends_at, all_day, open_ended)
    values (m.id, 'reserved', 'Bokning', 'Förfrågan ' || p_id || case when m.model_code = 'MRC30' and line like 'Borraggregat: %' then E'\n' || left(line, 200) else '' end, s, e, true, is_open) returning id into ev;
    if cardinality(extra) > 0 then
      update public.calendar_events set group_id = ev where id = ev;
      insert into public.calendar_events (machine_id, kind, title, note, starts_at, ends_at, all_day, open_ended, group_id)
      select x, 'reserved', 'Bokning', 'Förfrågan ' || p_id || ' (till ' || m.number || ')', s, e, true, is_open, ev from unnest(extra) as x;
    end if;
    update public.booking_requests set machine_id = m.id, model_code = m.model_code, event_id = ev where id = p_id;
    perform public.notice_for(r.user_id, 'approved', 'Vi har godkänt din bokning', format('%s är bokad åt dig från %s. En mekaniker kontrollerar utrustningen innan den skickas ut. Du får en notis när den har skickats. Manualer finns nu på maskinens sida.', m.number, r.start_date), '#/m/' || m.number, 'approved:' || p_id);
  elsif p_stage = 'avvisad' then
    perform public.notice_for(r.user_id, 'declined', 'Vi kan tyvärr inte erbjuda den här bokningen', 'Kontakta oss gärna så hittar vi en annan lösning.', '', 'declined:' || p_id);
  elsif p_stage = 'skickad' then
    perform public.notice_for(r.user_id, 'sent', 'Din maskin är skickad', format('%s har lämnat verkstaden.', coalesce(m.number, 'Maskinen')), case when m.number is not null then '#/m/' || m.number else '' end, 'sent:' || p_id);
  elsif p_stage = 'uthyrd' then
    -- handed out before the booked day: the period then starts now, which must not run over a booking that lies in between
    if r.event_id is not null and exists (select 1 from public.calendar_events mine join public.calendar_events c on c.machine_id = mine.machine_id and c.id <> mine.id
         where (mine.id = r.event_id or mine.group_id = r.event_id) and mine.cancelled_at is null and mine.starts_at > now()
           and c.cancelled_at is null and c.kind in ('rental', 'service', 'reserved') and coalesce(c.group_id, c.id) <> r.event_id and c.starts_at < mine.starts_at and c.ends_at > now()) then
      raise exception 'Maskinen har en annan bokning före den här. Ändra eller ta bort den först.' using errcode = 'P0001';
    end if;
    if r.event_id is not null then update public.calendar_events set kind = 'rental', starts_at = least(starts_at, now() - interval '1 minute'), all_day = false where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;       -- the machine is out now, whatever day was booked
  elsif p_stage = 'aterlamnad' then
    if r.event_id is not null then update public.calendar_events set starts_at = least(starts_at, now() - interval '1 minute'), ends_at = now(), open_ended = false, all_day = false where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;
  elsif p_stage = 'avslutad' then
    if r.machine_id is not null then update public.machines set released_at = now() where id = r.machine_id; end if;
    update public.machines set released_at = now() where id in (select machine_id from public.calendar_events where group_id = r.event_id and cancelled_at is null);
    perform public.notice_for(r.user_id, 'closed', 'Tack för hyran', 'Maskinen har kontrollerats. Din tillgång till manualer och position har avslutats.', '', 'closed:' || p_id, false);
  elsif p_stage = 'avbruten' then
    if r.event_id is not null then update public.calendar_events set cancelled_at = now() where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;
  end if;
  update public.booking_requests set status = p_stage, staff_note = left(coalesce(nullif(trim(p_note), ''), staff_note), 1000), updated_at = now() where id = p_id;
  perform public.audit_append('request.stage', 'booking_requests', p_id::text, jsonb_build_object('from', r.status, 'to', p_stage));
end $$;

-- a mechanic says "inspected": the machine is back in the park at once (the customers' reserved period is cut short)
create or replace function public.release_machine(p_machine uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  update public.machines set released_at = now() where id = p_machine and archived_at is null;
  if not found then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  perform public.audit_append('machine.released', 'machines', p_machine::text, '{}'::jsonb);
end $$;

create or replace function public.set_machine_buffer(p_machine uuid, p_days integer) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  if p_days is not null and (p_days < 0 or p_days > 30) then raise exception 'ogiltigt antal dagar' using errcode = '22023'; end if;
  update public.machines set buffer_days = p_days where id = p_machine and archived_at is null;
  perform public.audit_append('machine.buffer', 'machines', p_machine::text, jsonb_build_object('days', p_days));
end $$;

create or replace function public.admin_set_partner(p_user uuid, p_partner boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  update public.profiles set partner = coalesce(p_partner, false) where id = p_user and role::text = 'user';
  if not found then raise exception 'Bara kundkonton kan vara partner.' using errcode = '22023'; end if;
  perform public.audit_append('customer.partner', 'profiles', p_user::text, jsonb_build_object('partner', coalesce(p_partner, false)));
end $$;

-- ---- called by the scheduled job (service role): who hears that a machine is available again, and the mail / text to send -----------
create or replace function public.customer_tick() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare m record; st text; old text; n integer := 0; w record;
begin
  delete from public.customer_notices where expires_at <= now();
  delete from public.customer_outbox where sent_at is not null and sent_at < now() - interval '30 days';
  -- ten tries over about seventeen hours: then it is given up, and the log says so
  with lost as (delete from public.customer_outbox where sent_at is null and tries >= 10 returning 1) select count(*) into n from lost;
  if n > 0 then perform public.audit_append('mail.dropped', 'customer_outbox', null, jsonb_build_object('count', n)); end if;
  n := 0;
  for m in select ma.id, ma.number, mo.name as model_name, ma.model_code from public.machines ma join public.machine_models mo on mo.code = ma.model_code where ma.archived_at is null and ma.host_id is null loop
    st := public.customer_state(m.id) ->> 'state';
    select state into old from public.customer_state_memo where machine_id = m.id;
    if old is null then insert into public.customer_state_memo (machine_id, state) values (m.id, st); continue; end if;
    if old = st then continue; end if;
    update public.customer_state_memo set state = st, updated_at = now() where machine_id = m.id;
    if st = 'ledig' then
      n := n + 1;
      -- the person who had it
      perform public.notice_for((select r.user_id from public.booking_requests r where r.machine_id = m.id and r.status = 'avslutad' and r.updated_at > now() - interval '3 days' order by r.updated_at desc limit 1),
                                'available', m.number || ' är tillbaka i maskinparken', 'Maskinen är kontrollerad och ledig igen.', '#/m/' || m.number, 'back:' || m.id || ':' || current_date, false);
      -- everyone who asked to be told (once, then the watch ends)
      for w in select distinct w2.user_id, w2.id from public.machine_watches w2
                where w2.machine_id = m.id or (w2.any_of_model and w2.machine_id in (select x.id from public.machines x where x.model_code = m.model_code)) loop
        perform public.notice_for(w.user_id, 'available', m.model_name || ' är ledig', m.number || ' är ledig att boka.', '#/m/' || m.number, 'avail:' || m.id || ':' || current_date);
        delete from public.machine_watches where id = w.id;
      end loop;
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.customer_tick() from public, anon, authenticated;
grant execute on function public.customer_tick() to service_role;

-- what the mail job should send now: addresses and numbers worked out here, so the function never guesses
create or replace function public.outbox_pending(p_limit integer default 40) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare sms_admin boolean := coalesce((select (value #>> '{}') = 'true' from public.settings where key = 'request_sms'), false);
begin
  return coalesce((select jsonb_agg(row_to_json(x)) from (
    select o.id, o.subject, o.body, o.sms,
      case when o.to_admins then coalesce((select jsonb_agg(p.email) from public.profiles p left join public.notify_prefs np on np.user_id = p.id where p.active and p.role::text = 'admin' and coalesce(np.email, true)), '[]'::jsonb)
           else coalesce((select jsonb_build_array(p.email) from public.profiles p left join public.customer_info ci on ci.user_id = p.id where p.id = o.to_user and p.active and coalesce(ci.email_optin, true)), '[]'::jsonb) end as emails,
      case when o.to_admins then case when sms_admin then coalesce((select jsonb_agg(sp.phone) from public.staff_phones sp join public.profiles p on p.id = sp.user_id where p.active and p.role::text = 'admin' and sp.sms_optin), '[]'::jsonb) else '[]'::jsonb end
           else coalesce((select jsonb_build_array(ci.phone) from public.customer_info ci where ci.user_id = o.to_user and ci.sms_optin and ci.phone <> ''), '[]'::jsonb) end as phones
    from public.customer_outbox o where o.sent_at is null and o.tries < 10 and o.next_try <= now() order by o.id limit least(greatest(coalesce(p_limit, 40), 1), 100)) x), '[]'::jsonb);
end $$;
revoke all on function public.outbox_pending(integer) from public, anon, authenticated;
grant execute on function public.outbox_pending(integer) to service_role;
create or replace function public.outbox_done(p_ids bigint[], p_failed bigint[] default '{}') returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.customer_outbox set sent_at = now() where id = any (coalesce(p_ids, '{}')) and sent_at is null;
  -- 1, 2, 4, 8 ... 512 minutes: a mail service that is down for a while loses nothing
  update public.customer_outbox set tries = tries + 1, next_try = now() + make_interval(mins => (2 ^ least(tries, 9))::int) where id = any (coalesce(p_failed, '{}')) and sent_at is null;
end $$;
revoke all on function public.outbox_done(bigint[], bigint[]) from public, anon, authenticated;
grant execute on function public.outbox_done(bigint[], bigint[]) to service_role;

-- the manuals: a customer with an approved booking may open the manual of that machine (see get_manual_key)
create or replace function public.get_manual_key(p_model text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare mo public.machine_models; d public.model_documents; k text; c text := upper(trim(coalesce(p_model, '')));
begin
  if c = '' or char_length(c) > 40 then return null; end if;
  select * into mo from public.machine_models where code = c;
  if found then
    if mo.manual_path is null then return null; end if;
    if not (public.is_staff() or mo.manual_public or public.customer_may_open(mo.code)) then return null; end if;
    select key_b64 into k from public.manual_keys where model_code = mo.code;
    if k is null then return null; end if;
    return jsonb_build_object('model', mo.code, 'name', mo.name, 'path', mo.manual_path, 'key', k, 'public', mo.manual_public);
  end if;
  select * into d from public.model_documents where code = c and archived_at is null;
  if not found then return null; end if;
  if not (public.is_staff() or d.is_public or public.customer_may_open(d.code)) then return null; end if;
  select key_b64 into k from public.document_keys where code = d.code;
  if k is null then return null; end if;
  return jsonb_build_object('model', d.code, 'name', d.title, 'path', d.path, 'key', k, 'public', d.is_public);
end $$;

-- who may call what
revoke all on function public.customer_park(), public.customer_machine(text), public.customer_calendar(timestamptz, timestamptz),
  public.create_booking_request(uuid, text, text, date, date, text, text, text, text, text, text, text, boolean), public.my_requests(), public.cancel_my_request(uuid),
  public.my_notices(), public.mark_notices_read(), public.dismiss_notice(uuid), public.watch_machine(uuid, boolean), public.unwatch_machine(uuid, boolean),
  public.my_customer_info(), public.save_my_customer_info(text, text, text, boolean, boolean), public.delete_my_account(),
  public.staff_requests(boolean), public.set_booking_stage(uuid, text, uuid, text), public.release_machine(uuid), public.set_machine_buffer(uuid, integer), public.admin_set_partner(uuid, boolean)
  from public, anon;
grant execute on function public.customer_park(), public.customer_machine(text), public.customer_calendar(timestamptz, timestamptz),
  public.create_booking_request(uuid, text, text, date, date, text, text, text, text, text, text, text, boolean), public.my_requests(), public.cancel_my_request(uuid),
  public.my_notices(), public.mark_notices_read(), public.dismiss_notice(uuid), public.watch_machine(uuid, boolean), public.unwatch_machine(uuid, boolean),
  public.my_customer_info(), public.save_my_customer_info(text, text, text, boolean, boolean), public.delete_my_account(),
  public.staff_requests(boolean), public.set_booking_stage(uuid, text, uuid, text), public.release_machine(uuid), public.set_machine_buffer(uuid, integer), public.admin_set_partner(uuid, boolean)
  to authenticated;
revoke all on function public.get_manual_key(text) from public;
grant execute on function public.get_manual_key(text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- WHO MAY CHANGE WHAT, beyond what the column grants can say. current_user is 'authenticated' only for what a signed-in person writes directly;
-- the database's own functions (the booking stages among them) run as their owner and are not stopped.
create or replace function public.calendar_events_past_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare edge timestamptz := now() - interval '1 day';
begin
  if current_user <> 'authenticated' or public.is_admin() then return new; end if;
  if old.ends_at < edge then raise exception 'Bara en administratör kan ändra en bokning som redan har avslutats.' using errcode = '42501'; end if;
  if (new.starts_at < edge and abs(extract(epoch from new.starts_at - old.starts_at)) > 86400) or (new.ends_at < edge and new.ends_at is distinct from old.ends_at) then
    raise exception 'Bara en administratör kan flytta en bokning bakåt i tiden.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists calendar_events_past_guard_trg on public.calendar_events;
create trigger calendar_events_past_guard_trg before update on public.calendar_events for each row execute function public.calendar_events_past_guard();

create or replace function public.machines_assign_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user = 'authenticated' and new.assigned_to is distinct from old.assigned_to and not public.is_admin() then
    raise exception 'Bara en administratör kan byta ansvarig mekaniker.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists machines_assign_guard_trg on public.machines;
create trigger machines_assign_guard_trg before update on public.machines for each row execute function public.machines_assign_guard();

-- staff cannot take a colleague's name: signatures and messages show the name only
create or replace function public.profiles_name_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.id = auth.uid() and not old.active then raise exception 'Kontot är inaktiverat.' using errcode = '42501'; end if;
  new.display_name := left(public.one_line(new.display_name), 60);
  if new.id = auth.uid() and new.display_name <> '' and public.name_key(new.display_name) <> public.name_key(old.display_name) then
    if not public.is_admin() and public.name_key(new.display_name) in ('admin', 'administratör', 'administrator', 'system') then
      raise exception 'Det namnet går inte att använda.' using errcode = '42501';
    end if;
    if public.is_staff() and exists (select 1 from public.profiles p where p.id <> new.id and p.role in ('mechanic', 'admin') and public.name_key(p.display_name) = public.name_key(new.display_name)) then
      raise exception 'Det namnet används redan av en kollega.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_name_guard_trg on public.profiles;
create trigger profiles_name_guard_trg before update of display_name on public.profiles for each row execute function public.profiles_name_guard();
revoke execute on function public.calendar_events_past_guard(), public.machines_assign_guard(), public.profiles_name_guard() from public, anon, authenticated;
-- the contact details are handed out with a scanned label (public_machine) or to a customer's own booking, not to whoever holds the public key
revoke execute on function public.public_contact() from public, anon;

-- ---------------------------------------------------------------------------------------------------------------------
-- LIMITS on what may be written (also in live-hardening.sql). The column grants say which columns; these say what may go in them.
-- They are triggers, not constraints, so that an old row that breaks a rule does not stop anything else from being saved.
-- ---------------------------------------------------------------------------------------------------------------------
-- one line of plain text: no line breaks, no invisible characters
create or replace function public.one_line(p text) returns text language sql immutable set search_path = public, pg_temp as $$
  select trim(regexp_replace(regexp_replace(coalesce(p, ''), '[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]+', '', 'g'), '[[:space:][:cntrl:]\u00A0]+', ' ', 'g'))
$$;
-- two names that read the same: capitals, spacing, invisible characters and Cyrillic or Greek letters that look like ours
create or replace function public.name_key(p text) returns text language sql immutable set search_path = public, pg_temp as $$
  select translate(lower(public.one_line(normalize(coalesce(p, ''), NFKC))),
                   U&'\0430\0435\043E\0440\0441\0445\0443\0456\043A\043C\0442\043D\0432\0455\0458\03BF\03B1\03B5\03B9\03BA\03C1\03C5\03BD', 'aeopcxyikmthbsjoaeikpuv')
$$;
revoke all on function public.one_line(text), public.name_key(text) from public, anon, authenticated;

-- an administrator gives anybody (also themselves) a name, or fills in one that is missing. The change itself, from what to what and by whom,
-- is written to the audit log by the trigger on profiles. The same rules as for your own name: colleagues are told apart by name only.
create or replace function public.admin_set_name(p_user uuid, p_name text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare nm text := left(public.one_line(p_name), 60); who public.profiles;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  if nm = '' then raise exception 'Skriv ett namn.' using errcode = '22023'; end if;
  select * into who from public.profiles where id = p_user for update;
  if not found then raise exception 'Användaren finns inte.' using errcode = 'P0002'; end if;
  if who.role <> 'admin' and public.name_key(nm) in ('admin', 'administratör', 'administrator', 'system') then
    raise exception 'Det namnet går inte att använda.' using errcode = '22023';
  end if;
  if who.role in ('mechanic', 'admin') and exists (select 1 from public.profiles p where p.id <> p_user and p.role in ('mechanic', 'admin') and public.name_key(p.display_name) = public.name_key(nm)) then
    raise exception 'Det namnet används redan av en kollega.' using errcode = '22023';
  end if;
  update public.profiles set display_name = nm where id = p_user and display_name is distinct from nm;
  return nm;
end $$;
revoke all on function public.admin_set_name(uuid, text) from public, anon;
grant execute on function public.admin_set_name(uuid, text) to authenticated;

-- is a customer's booking of this calendar entry (or of this machine) approved and not yet finished?
create or replace function public.event_has_open_request(p_event uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.booking_requests where event_id = p_event and status in ('godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll'))
$$;
create or replace function public.machine_has_open_request(p_machine uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.booking_requests where machine_id = p_machine and status in ('godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll'))
$$;
revoke all on function public.event_has_open_request(uuid), public.machine_has_open_request(uuid) from public, anon, authenticated;
grant execute on function public.event_has_open_request(uuid) to authenticated;          -- the calendar's guard runs as the person writing

create or replace function public.calendar_events_write_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user <> 'authenticated' then return new; end if;
  -- the calendar is read by every signed-in member of staff at once: nothing in it may be huge
  if exists (select 1 from unnest(new.options) as o where o is null or char_length(o) > 200) then raise exception 'Ett val på bokningen är för långt.' using errcode = '22023'; end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    if new.group_id is not null and public.event_has_open_request(new.group_id) then raise exception 'Den bokningen hör till en kunds förfrågan. Boka för sig.' using errcode = 'P0001'; end if;
  end if;
  if tg_op = 'UPDATE' then
    if new.cancelled_at is not null and old.cancelled_at is null and public.event_has_open_request(coalesce(old.group_id, old.id)) then
      raise exception 'Den här bokningen hör till en kunds förfrågan. Avbryt eller avsluta den under Förfrågningar.' using errcode = 'P0001';
    end if;
    if new.starts_at is not distinct from old.starts_at and new.ends_at is not distinct from old.ends_at then return new; end if;
  end if;
  if new.starts_at < '2020-01-01' or new.ends_at > now() + interval '6 years' then raise exception 'Ange ett rimligt datum för bokningen.' using errcode = '22023'; end if;
  return new;
end $$;
drop trigger if exists calendar_events_write_guard_trg on public.calendar_events;
create trigger calendar_events_write_guard_trg before insert or update on public.calendar_events for each row execute function public.calendar_events_write_guard();

-- a service record says what HAS been done: a date in the future would put off the next service
create or replace function public.service_records_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user <> 'authenticated' then return new; end if;
  if new.done_at > now() + interval '1 day' then raise exception 'Datumet ligger framåt i tiden. Ange när det gjordes.' using errcode = '22023'; end if;
  new.created_at := now();
  return new;
end $$;
drop trigger if exists service_records_guard_trg on public.service_records;
create trigger service_records_guard_trg before insert on public.service_records for each row execute function public.service_records_guard();

-- checklist templates: real points, the time of creation is the database's (the 24 hour lock counts from it), and only an administrator puts one away
create or replace function public.inspection_templates_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user <> 'authenticated' then return new; end if;
  if tg_op = 'INSERT' then
    new.created_at := now(); new.created_by := auth.uid(); new.archived_at := null;
  else
    new.created_at := old.created_at; new.created_by := old.created_by;
    if new.archived_at is distinct from old.archived_at and not public.is_admin() then raise exception 'Bara en administratör kan ta bort en mall.' using errcode = '42501'; end if;
    if new.items is not distinct from old.items then return new; end if;
  end if;
  if jsonb_typeof(new.items) = 'array' and exists (select 1 from jsonb_array_elements(new.items) i where jsonb_typeof(i) <> 'string' or char_length(trim(i #>> '{}')) not between 1 and 200) then
    raise exception 'Varje punkt i mallen ska vara en text på 1 till 200 tecken.' using errcode = '22023';
  end if;
  return new;
end $$;
drop trigger if exists inspection_templates_guard_trg on public.inspection_templates;
create trigger inspection_templates_guard_trg before insert or update on public.inspection_templates for each row execute function public.inspection_templates_guard();

create or replace function public.machines_text_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if (tg_op = 'INSERT' or new.accessories is distinct from old.accessories) and exists (select 1 from unnest(new.accessories) a where char_length(a) > 80) then
    raise exception 'Ett tillbehör får vara högst 80 tecken.' using errcode = '22023';
  end if;
  return new;
end $$;
drop trigger if exists machines_text_guard_trg on public.machines;
create trigger machines_text_guard_trg before insert or update on public.machines for each row execute function public.machines_text_guard();

-- settings are read by the database itself: a value of the wrong kind would break the customers' pages
create or replace function public.settings_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare kind text := jsonb_typeof(new.value); ok boolean := true;
begin
  if new.key in ('inspection_buffer_days', 'customer_assistant_limit', 'partner_assistant_limit') then
    ok := kind = 'number' and (new.value #>> '{}') ~ '^[0-9]{1,3}$' and (new.value #>> '{}')::int <= case when new.key = 'inspection_buffer_days' then 30 else 200 end;
  elsif new.key in ('customer_full_removal', 'request_sms', 'mechanics_see_location') then ok := kind = 'boolean';
  elsif new.key in ('allowed_countries', 'sms_gateways', 'hidden_manufacturers') then ok := kind = 'array';
  end if;
  if not coalesce(ok, false) then raise exception 'Ogiltigt värde för inställningen.' using errcode = '22023'; end if;
  return new;
end $$;
drop trigger if exists settings_guard_trg on public.settings;
create trigger settings_guard_trg before insert or update on public.settings for each row execute function public.settings_guard();

revoke execute on function public.calendar_events_write_guard(), public.service_records_guard(), public.inspection_templates_guard(), public.machines_text_guard(), public.settings_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- equipment that is built on one machine model: it never moves, and it is rented together with that machine (the same list is in modules/equipment.js)
create or replace function public.built_on(p_model text) returns text language sql immutable set search_path = public, pg_temp as $$
  select case p_model when 'TE1000' then 'HEMH-20' when 'MA100S3R' then 'MR6PN' end
$$;
create or replace function public.built_on_name(p_model text) returns text language sql immutable set search_path = public, pg_temp as $$
  select case p_model when 'TE1000' then 'HEMH' when 'MA100S3R' then 'MR-6 PN' end
$$;
revoke execute on function public.built_on(text), public.built_on_name(text) from public, anon, authenticated;
