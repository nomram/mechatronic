-- TE1000 as equipment that is built on HEMH-20 (locked to it), and the technical facts of the MR C 30 and the ST-5. Safe to run more than once.
-- Nothing is deleted. A model text that somebody has written themselves is kept: the ST-5 facts are only added when they are not there.
begin;

insert into public.machine_models (code, name, manufacturer, category, notes, options)
values ('TE1000', 'TE1000', 'TEI ROCK DRILLS', 'utrustning', 'Borrhammare (topphammare) som sitter fast på borrmasten TEI HEMH1000-20. Flöde 269 l/min. Arbetstryck 207 bar. Nacke T76 för stag T52, T73 och T103. Hyrs ut ihop med HEMH.', '[]'::jsonb) on conflict (code) do nothing;
insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, 'TE1000', 1, 'TE1000-1', '' from (select id from public.workshops order by created_at limit 1) w
 where not exists (select 1 from public.machines where model_code = 'TE1000');
update public.machines set host_id = (select id from public.machines where model_code = 'HEMH-20' and archived_at is null order by seq limit 1)
 where number = 'TE1000-1' and host_id is null;

update public.machine_models set notes = 'Borrigg på larvband med separat kraftaggregat från Marini (vi är återförsäljare), för mikropålar och borrning i befintliga byggnader och trånga utrymmen. Motoreffekt 33-55 kW. Dragkraft 3 500 daN. Klämöppning max 310 mm. Vikt rigg 2 700-3 200 kg. Vikt aggregat 1 700-2 400 kg. Aggregatet kan stå upp till 70 m från riggen. 3D-modell finns på maskinsidan.'
 where code = 'MRC30' and (notes = '' or notes = 'Borrigg på larvband från Marini (vi är återförsäljare). 3D-modell finns på maskinsidan: vrid, flytta och gå runt i den, med hög kvalitet på begäran.');
update public.machine_models set notes = 'Säcktömmare med transportskruv för dammfri hantering av torrbruk och pulver (AHLM), med omrörare (OV). Kapacitet 200-400 kg/min. Behållare 2,5 ton torrpulver. Skruvmotor 2,2 kW. Vikt 450 kg. Mått 1 980 x 3 050 x 1 450 mm. Tillval: vibrator (0,16 kW), flödesmätare för vatten. Kan hyras med eller utan vågcell.'
 where code = 'ST5OV' and (notes = '' or notes = 'Säcktömmare med transportskruv för dammfri hantering av torrbruk och pulver (AHLM), med omrörare (OV). Kapacitet 200-400 kg/min, behållare ca 2,5 ton torrpulver, skruvmotor 2,2 kW, vikt 450 kg, mått 1 980 x 3 050 x 1 450 mm. Tillval: vibrator (0,16 kW), flödesmätare för vatten. Kan hyras med eller utan vågcell.');
update public.machine_models set notes = notes || E'\n' || 'Kapacitet 200-400 kg/min. Behållare 2,5 ton torrpulver. Skruvmotor 2,2 kW. Vikt 450 kg. Mått 1 980 x 3 050 x 1 450 mm.'
 where code = 'ST5OV' and position('kruvmotor' in notes) = 0;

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
  if e.model_code = 'TE1000' and (h.model_code <> 'HEMH-20' or (e.host_id is not null and e.host_id <> h.id)) then raise exception 'TE1000 sitter fast på HEMH och kan inte flyttas.' using errcode = '22023'; end if;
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
  if exists (select 1 from public.machines where id = p_equipment and model_code = 'TE1000') then raise exception 'TE1000 sitter fast på HEMH och kan inte kopplas loss.' using errcode = '22023'; end if;
  update public.machines set host_id = null where id = p_equipment;
  perform public.connect_note(p_equipment, old, false);
end $$;
revoke all on function public.disconnect_equipment(uuid) from public, anon;
grant execute on function public.disconnect_equipment(uuid) to authenticated;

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
  if m.model_code = 'TE1000' then raise exception 'TE1000 hyrs ut ihop med HEMH - fråga efter HEMH.' using errcode = '22023'; end if;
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
        where e.host_id = p_machine and e.archived_at is null and mo.category = 'utrustning' and e.model_code <> 'TE1000' order by e.number loop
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


commit;

-- what is in place now
select (select h.number from public.machines e join public.machines h on h.id = e.host_id where e.number = 'TE1000-1') as te1000_on,
       (select left(notes, 80) from public.machine_models where code = 'MRC30') as mrc30, (select left(notes, 80) from public.machine_models where code = 'ST5OV') as st5;
