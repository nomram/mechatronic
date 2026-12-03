-- MASKINPARK - the backup MIRROR, on a SECOND provider (Nhost or any Postgres). Idempotent; scripts/mirror.mjs also runs it for you.
-- It is deliberately schema-agnostic: every table is stored row by row as JSON in mirror.snapshot, so a later change to the app's
-- tables never breaks the backup. The audit log is mirrored in full and verbatim (mirror.audit_log), insert-only, so a wiped or
-- rewritten primary database can be detected (hashes no longer match) and rebuilt from here.
--
-- Restore (example, into a fresh copy of schema.sql):  insert into public.machines select (jsonb_populate_record(null::public.machines, data)).*
--                                                       from mirror.snapshot where table_name = 'machines';
-- Login accounts (Supabase Auth) are not copied: re-invite people from the app's Admin page after a restore.

create schema if not exists mirror;

create table if not exists mirror.snapshot (
  table_name text not null,
  row_id text not null,
  data jsonb not null,
  synced_at timestamptz not null default now(),
  primary key (table_name, row_id)
);

create table if not exists mirror.audit_log (
  id bigint primary key,
  ts timestamptz not null,
  actor uuid,
  actor_email text,
  action text not null,
  entity text not null,
  entity_id text,
  details jsonb,
  prev_hash text not null,
  canon text not null,
  hash text not null
);

create table if not exists mirror.sync_runs (
  id bigserial primary key,
  at timestamptz not null default now(),
  source_head_id bigint,
  source_head_hash text,
  audit_rows bigint,
  note text
);

-- the mirrored log is append-only here as well
create or replace function mirror.block_change() returns trigger language plpgsql as $$
begin raise exception 'mirror.audit_log is append-only'; end $$;
drop trigger if exists audit_mirror_block on mirror.audit_log;
create trigger audit_mirror_block before update or delete on mirror.audit_log for each row execute function mirror.block_change();
