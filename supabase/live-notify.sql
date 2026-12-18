-- Notifications about machine status: only the NEW parts of schema.sql, to paste into the Supabase SQL editor (safe to run twice).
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
create or replace function public.claim_status_tick() returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare got boolean;
begin
  update public.status_tick set last_at = now() where id = 1 and last_at < now() - interval '5 seconds' returning true into got;
  return coalesce(got, false);
end $$;

alter table public.notify_prefs enable row level security;
alter table public.machine_status_state enable row level security;
alter table public.status_tick enable row level security;
revoke all on public.notify_prefs, public.machine_status_state, public.status_tick from public, anon, authenticated;
grant select on public.notify_prefs to authenticated;
drop policy if exists self_read on public.notify_prefs;
create policy self_read on public.notify_prefs for select to authenticated using (user_id = auth.uid());

revoke all on function public.set_my_notify(boolean), public.claim_status_tick() from public, anon, authenticated;
grant execute on function public.set_my_notify(boolean) to authenticated;
grant execute on function public.claim_status_tick() to service_role;
grant select on public.machines, public.calendar_events, public.inspections, public.inspection_items, public.notify_prefs to service_role;
grant select, insert, update on public.machine_status_state to service_role;
