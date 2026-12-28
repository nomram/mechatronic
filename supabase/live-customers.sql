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
    if t < (public.add_working_days(last_end::date, buf) + 1)::timestamptz then
      return jsonb_build_object('state', 'reserverad', 'why', 'kontroll', 'until', public.add_working_days(last_end::date, buf), 'open', false, 'next_start', nxt);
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
             'starts_at', e.ends_at, 'ends_at', (public.add_working_days(e.ends_at::date, coalesce(m.buffer_days, buf_default)) + 1)::timestamptz, 'open', false)
      from public.calendar_events e join public.machines m on m.id = e.machine_id join public.machine_models mo on mo.code = m.model_code
     where e.kind = 'rental' and e.cancelled_at is null and not e.open_ended and m.archived_at is null and m.host_id is null
       and (m.released_at is null or m.released_at < e.ends_at)
       and e.ends_at < p_to and (public.add_working_days(e.ends_at::date, coalesce(m.buffer_days, buf_default)) + 1)::timestamptz > p_from
  ) s), '[]'::jsonb);
end $$;

-- ---- a request for a quote or a booking -------------------------------------------------------------------------------------
create or replace function public.create_booking_request(
  p_machine uuid, p_kind text, p_rent_type text, p_start date, p_end date, p_location text, p_details text,
  p_name text, p_company text, p_phone text, p_email text, p_preferred text, p_consent boolean)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); rid uuid; m record; ph text := trim(coalesce(p_phone, '')); em text := lower(trim(coalesce(p_email, ''))); nm text := left(trim(coalesce(p_name, '')), 80);
        who text; txt text;
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  if not coalesce(p_consent, false) then raise exception 'Du måste godkänna att vi sparar uppgifterna för att kunna behandla förfrågan.' using errcode = '22023'; end if;
  if p_kind not in ('quote', 'book') or p_rent_type not in ('dag', 'vecka', 'tillsvidare') then raise exception 'ogiltig förfrågan' using errcode = '22023'; end if;
  if p_start is null or p_start < current_date - 1 or p_start > current_date + 730 then raise exception 'Startdatumet måste vara från och med i dag.' using errcode = '22023'; end if;
  if p_rent_type <> 'tillsvidare' and (p_end is null or p_end < p_start or p_end > p_start + 800) then raise exception 'Slutdatumet måste vara efter startdatumet.' using errcode = '22023'; end if;
  if ph <> '' and ph !~ '^\+?[0-9][0-9 ()-]{6,18}$' then raise exception 'Mobilnumret ser inte rätt ut (ange gärna landskod, t.ex. +46).' using errcode = '22023'; end if;
  if em <> '' and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-postadressen ser inte rätt ut.' using errcode = '22023'; end if;
  if em = '' then select lower(email) into em from public.profiles where id = uid; end if;
  if ph = '' and coalesce(p_preferred, 'email') = 'phone' then raise exception 'Ange ett nummer om vi ska ringa dig.' using errcode = '22023'; end if;
  if (select count(*) from public.booking_requests where user_id = uid and created_at > now() - interval '1 hour') >= 8 then raise exception 'Du har skickat många förfrågningar nyligen. Vänta en stund.' using errcode = 'P0001'; end if;
  select ma.id, ma.number, ma.model_code, mo.name as model_name, mo.category into m from public.machines ma join public.machine_models mo on mo.code = ma.model_code where ma.id = p_machine and ma.archived_at is null;
  if not found then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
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
  values (true, case when p_kind = 'book' then 'Ny bokningsförfrågan: ' else 'Ny offertförfrågan: ' end || m.number || ' (' || who || ')', txt,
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
  if r.event_id is not null then update public.calendar_events set cancelled_at = now() where id = r.event_id and cancelled_at is null; end if;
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
  update public.profiles set display_name = left(trim(coalesce(p_name, '')), 60) where id = auth.uid();
  insert into public.customer_info (user_id, phone, company, email_optin, sms_optin) values (auth.uid(), ph, left(trim(coalesce(p_company, '')), 80), coalesce(p_email_optin, true), coalesce(p_sms_optin, false) and ph <> '')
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
  select * into m from public.machines where id = coalesce(p_machine, r.machine_id) and archived_at is null;
  if p_stage = 'godkand' then
    if not found then raise exception 'Välj vilken maskin bokningen gäller.' using errcode = '22023'; end if;
    is_open := r.rent_type = 'tillsvidare'; s := r.start_date::timestamptz; e := case when is_open then s + interval '799 days' else (r.end_date + 1)::timestamptz end;
    if exists (select 1 from public.calendar_events c where c.machine_id = m.id and c.cancelled_at is null and c.kind in ('rental', 'service', 'reserved') and c.starts_at < e and c.ends_at > s) then
      raise exception 'Maskinen är redan upptagen under den tiden.' using errcode = 'P0001';
    end if;
    insert into public.calendar_events (machine_id, kind, title, note, starts_at, ends_at, all_day, open_ended)
    values (m.id, 'reserved', 'Bokning', 'Förfrågan ' || p_id, s, e, true, is_open) returning id into ev;
    update public.booking_requests set machine_id = m.id, model_code = m.model_code, event_id = ev where id = p_id;
    perform public.notice_for(r.user_id, 'approved', 'Vi har godkänt din bokning', format('%s är bokad åt dig från %s. En mekaniker kontrollerar utrustningen innan den skickas ut. Du får en notis när den har skickats. Manualer finns nu på maskinens sida.', m.number, r.start_date), '#/m/' || m.number, 'approved:' || p_id);
  elsif p_stage = 'avvisad' then
    perform public.notice_for(r.user_id, 'declined', 'Vi kan tyvärr inte erbjuda den här bokningen', 'Kontakta oss gärna så hittar vi en annan lösning.', '', 'declined:' || p_id);
  elsif p_stage = 'skickad' then
    perform public.notice_for(r.user_id, 'sent', 'Din maskin är skickad', format('%s har lämnat verkstaden.', coalesce(m.number, 'Maskinen')), case when m.number is not null then '#/m/' || m.number else '' end, 'sent:' || p_id);
  elsif p_stage = 'uthyrd' then
    if r.event_id is not null then update public.calendar_events set kind = 'rental', starts_at = least(starts_at, now() - interval '1 minute'), all_day = false where id = r.event_id and cancelled_at is null; end if;       -- the machine is out now, whatever day was booked
  elsif p_stage = 'aterlamnad' then
    if r.event_id is not null then update public.calendar_events set starts_at = least(starts_at, now() - interval '1 minute'), ends_at = now(), open_ended = false, all_day = false where id = r.event_id and cancelled_at is null; end if;
  elsif p_stage = 'avslutad' then
    if r.machine_id is not null then update public.machines set released_at = now() where id = r.machine_id; end if;
    perform public.notice_for(r.user_id, 'closed', 'Tack för hyran', 'Maskinen har kontrollerats. Din tillgång till manualer och position har avslutats.', '', 'closed:' || p_id, false);
  elsif p_stage = 'avbruten' then
    if r.event_id is not null then update public.calendar_events set cancelled_at = now() where id = r.event_id and cancelled_at is null; end if;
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
  delete from public.customer_outbox where (sent_at is not null and sent_at < now() - interval '30 days') or tries >= 5;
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
    from public.customer_outbox o where o.sent_at is null and o.tries < 5 order by o.id limit least(greatest(coalesce(p_limit, 40), 1), 100)) x), '[]'::jsonb);
end $$;
revoke all on function public.outbox_pending(integer) from public, anon, authenticated;
grant execute on function public.outbox_pending(integer) to service_role;
create or replace function public.outbox_done(p_ids bigint[], p_failed bigint[] default '{}') returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.customer_outbox set sent_at = now() where id = any (coalesce(p_ids, '{}')) and sent_at is null;
  update public.customer_outbox set tries = tries + 1 where id = any (coalesce(p_failed, '{}')) and sent_at is null;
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
