-- Bookings (2026-12-30): short option texts, an honest created_at, nothing added to a customer's booking from outside, and one approval at a time.
-- Also in schema.sql. Safe to run more than once; replaces two functions, changes no data.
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
revoke execute on function public.calendar_events_write_guard() from public, anon, authenticated;
