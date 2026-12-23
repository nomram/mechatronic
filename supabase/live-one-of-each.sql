-- One of each kind per machine; DPV-H not on the ST-5; a removed connection takes the mechanic's point with it. No rows are changed by running this.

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
  if e.model_code = 'ST5VC' and h.model_code <> 'ST5OV' then raise exception 'ST-5 VC vågcell passar bara på ST-5-maskiner.' using errcode = '22023'; end if;
  if e.model_code = 'DPV-H' and upper(h.manufacturer) <> 'HÄNY' then raise exception 'DPV-H dataloggern passar bara på Häny-maskiner.' using errcode = '22023'; end if;
  if e.model_code = 'FM-H' and upper(h.manufacturer) not in ('HÄNY', 'AHLM') then raise exception 'Flödesmätaren passar bara på Häny- och AHLM-maskiner.' using errcode = '22023'; end if;
  if e.host_id = h.id then return jsonb_build_object('ok', true, 'unchanged', true, 'equipment', e.number, 'host', h.number); end if;
  -- one of each kind per machine: the one that is there has to be taken off first, nothing is swapped by itself
  select id, number into other from public.machines where host_id = h.id and model_code = e.model_code and id <> e.id and archived_at is null limit 1;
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
  update public.machines set host_id = null where id = p_equipment;
  perform public.connect_note(p_equipment, old, false);
end $$;
revoke all on function public.disconnect_equipment(uuid) from public, anon;
grant execute on function public.disconnect_equipment(uuid) to authenticated;
