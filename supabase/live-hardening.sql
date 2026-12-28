-- Tighter limits and fixes to booking days, names, messages, deleting accounts and mail retries (2026-12-27).
-- Everything here is also in schema.sql. Safe to run more than once. The one data change is at the end.
begin;

-- ---- helpers --------------------------------------------------------------------------------------------------------------------------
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

create index if not exists audit_log_client_idx on public.audit_log (actor, ts) where entity = 'client';
alter table public.customer_outbox add column if not exists next_try timestamptz not null default now();   -- a failed mail waits longer each time

-- ---------------------------------------------------------------------------------------------------------------------
-- LIMITS on what may be written. The column grants say which columns; these say what may go in them.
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

-- ---- changed functions ----------------------------------------------------------------------------------------------------------------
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

create or replace function public.archive_machine(p_id uuid, p_archive boolean default true)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  if p_archive and public.machine_has_open_request(p_id) then raise exception 'Maskinen har en pågående bokning från en kund. Avsluta eller avbryt den under Förfrågningar först.' using errcode = 'P0001'; end if;
  update public.machines set archived_at = case when p_archive then coalesce(archived_at, now()) else null end where id = p_id;
end $$;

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

create or replace function public.outbox_done(p_ids bigint[], p_failed bigint[] default '{}') returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.customer_outbox set sent_at = now() where id = any (coalesce(p_ids, '{}')) and sent_at is null;
  -- 1, 2, 4, 8 ... 512 minutes: a mail service that is down for a while loses nothing
  update public.customer_outbox set tries = tries + 1, next_try = now() + make_interval(mins => (2 ^ least(tries, 9))::int) where id = any (coalesce(p_failed, '{}')) and sent_at is null;
end $$;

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

-- ---- one time: approved bookings were stored from midnight UTC (02:00 Swedish summer time) and showed a day too long ----------------------
update public.calendar_events c set
  starts_at = case when (c.starts_at at time zone 'UTC')::time = '00:00' then public.day_start((c.starts_at at time zone 'UTC')::date) else c.starts_at end,
  ends_at = case when (c.ends_at at time zone 'UTC')::time = '00:00' then public.day_start((c.ends_at at time zone 'UTC')::date) else c.ends_at end
where ((c.starts_at at time zone 'UTC')::time = '00:00' or (c.ends_at at time zone 'UTC')::time = '00:00')
  and exists (select 1 from public.booking_requests r where r.event_id = c.id or r.event_id = c.group_id);

commit;
