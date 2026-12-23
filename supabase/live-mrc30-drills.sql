-- ID 800 rotary head and MA 500/2 ID drifter for the MARINI MR C 30, the flow meter off the ST-5, and approval of a request reserving the
-- chosen drill units too. Safe to run more than once. Nothing is deleted.
begin;

insert into public.machine_models (code, name, manufacturer, category, notes, options)
values ('ID800', 'ID 800', 'MARINI', 'utrustning',
  'Rotator (rotationshuvud) till MARINI MR C 30, för roterande borrning, till exempel djupgrundläggning. Två motorer och två växlar. Motor 400 / 630 cm³. Max vridmoment 330/660 eller 500/1000 daNm. Max varvtal 140/70 eller 90/45 varv/min. Arbetstryck 200 bar. Oljeflöde 150 l/min. Utgående axel API 3 1/2". Genomgång 1 1/2". Vikt 300 kg.',
  '[]'::jsonb) on conflict (code) do nothing;
insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, 'ID800', 1, 'ID800-1', '' from (select id from public.workshops order by created_at limit 1) w
where not exists (select 1 from public.machines where model_code = 'ID800');

insert into public.machine_models (code, name, manufacturer, category, notes, options)
values ('MA5002ID', 'MA 500/2 ID', 'MARINI', 'utrustning',
  'Borrhammare (topphammare) till MARINI MR C 30, för självborrande stag, bergspik och förstärkningsarbeten. Spolning med luft och vatten samt injektering genom svivel. Slagenergi 320 Nm. Slagfrekvens 2 100-2 300 slag/min. Slageffekt 15 kW. Oljeflöde slag 40-50 l/min. Oljeflöde rotation 70 l/min. Arbetstryck 150-180 bar. Gänga C90 - R51. Kan byggas om för sänkhammare upp till 6" och roterande verktyg.',
  '[]'::jsonb) on conflict (code) do nothing;
insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, 'MA5002ID', 1, 'MA5002ID-1', '' from (select id from public.workshops order by created_at limit 1) w
where not exists (select 1 from public.machines where model_code = 'MA5002ID');

update public.machine_models set options = '[{"kind":"item","label":"Rotator ID 800","model":"ID800"},{"kind":"item","label":"Borrhammare MA 500/2 ID","model":"MA5002ID"}]'::jsonb where code = 'MRC30' and options = '[]'::jsonb;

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
  select * into m from public.machines where id = coalesce(p_machine, r.machine_id) and archived_at is null;
  if p_stage = 'godkand' then
    if not found then raise exception 'Välj vilken maskin bokningen gäller.' using errcode = '22023'; end if;
    is_open := r.rent_type = 'tillsvidare'; s := r.start_date::timestamptz; e := case when is_open then s + interval '799 days' else (r.end_date + 1)::timestamptz end;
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

commit;

-- anything that no longer fits, for a person to look at (nothing is changed by this)
select e.number as equipment, h.number as on_machine from public.machines e join public.machines h on h.id = e.host_id
 where (e.model_code = 'FM-H' and h.model_code = 'ST5OV') or (e.model_code in ('ID800', 'MA5002ID') and h.model_code <> 'MRC30');
