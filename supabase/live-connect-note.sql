-- "Före utlämning" gets a note for the mechanic for each piece of equipment on the machine: "Koppla DPV-H-1 (DPV-H dataloggare) till IC311-1".
-- start_inspection adds the notes first in the list; connect_equipment adds one to a running "Före utlämning" list when a unit is connected later.
-- Safe to run twice (create or replace); the grants stay as they were.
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
        where e.host_id = p_machine and e.archived_at is null and mo.category = 'utrustning' order by e.number loop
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
create or replace function public.connect_equipment(p_equipment uuid, p_host uuid, p_replace boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare e record; h record; cur record; other record; ip uuid; en text; lbl text;
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select m.id, m.number, m.model_code, m.host_id, mo.category into e from public.machines m join public.machine_models mo on mo.code = m.model_code where m.id = p_equipment and m.archived_at is null;
  select m.id, m.number, m.model_code, mo.category, mo.manufacturer into h from public.machines m join public.machine_models mo on mo.code = m.model_code where m.id = p_host and m.archived_at is null;
  if e.id is null or h.id is null then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  if e.category <> 'utrustning' then raise exception 'Bara utrustning kan kopplas till en maskin.' using errcode = '22023'; end if;
  if h.category = 'utrustning' then raise exception 'Utrustning kan inte kopplas till annan utrustning.' using errcode = '22023'; end if;
  if e.model_code = 'ST5VC' and h.model_code <> 'ST5OV' then raise exception 'ST-5 VC vågcell passar bara på ST-5-maskiner.' using errcode = '22023'; end if;
  if e.model_code = 'DPV-H' and upper(h.manufacturer) not in ('HÄNY', 'AHLM') then raise exception 'DPV-H dataloggern passar bara på Häny- och AHLM-maskiner.' using errcode = '22023'; end if;
  if e.model_code = 'FM-H' and upper(h.manufacturer) not in ('HÄNY', 'AHLM') then raise exception 'Flödesmätaren passar bara på Häny- och AHLM-maskiner.' using errcode = '22023'; end if;
  if e.host_id = h.id then return jsonb_build_object('ok', true, 'unchanged', true, 'equipment', e.number, 'host', h.number); end if;
  -- already on another (active) machine?
  select id, number into cur from public.machines where id = e.host_id and archived_at is null;          -- no row (null) when it is on none, or on one that is archived
  if cur.id is not null and not p_replace then
    return jsonb_build_object('ok', false, 'conflict', 'elsewhere', 'equipment', e.number, 'host_id', cur.id, 'host', cur.number, 'new_host', h.number);
  end if;
  -- the machine already has a unit of the same kind (a second DPV-H on one machine makes no sense)
  select id, number into other from public.machines where host_id = h.id and model_code = e.model_code and id <> e.id and archived_at is null limit 1;
  if other.id is not null then
    if not p_replace then
      return jsonb_build_object('ok', false, 'conflict', 'host_has', 'equipment', e.number, 'host', h.number, 'unit_id', other.id, 'unit', other.number);
    end if;
    update public.machines set host_id = null where id = other.id;
  end if;
  update public.machines set host_id = h.id where id = e.id;
  -- a "Före utlämning" inspection that is running on the machine gets the note at once
  select id into ip from public.inspections where machine_id = h.id and kind = 'predelivery' and status = 'open' limit 1;
  if ip is not null then
    select name into en from public.machine_models where code = e.model_code;
    lbl := left('Koppla ' || e.number || ' (' || en || ') till ' || h.number, 200);
    if not exists (select 1 from public.inspection_items where inspection_id = ip and label = lbl) then
      insert into public.inspection_items (inspection_id, position, label) select ip, coalesce(max(position) + 1, 0), lbl from public.inspection_items where inspection_id = ip;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'equipment', e.number, 'host', h.number, 'was', cur.number);
end $$;
