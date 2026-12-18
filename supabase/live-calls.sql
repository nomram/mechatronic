-- Customer calls: ONLY the new parts of schema.sql, to paste into the Supabase SQL editor (safe to run twice).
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
