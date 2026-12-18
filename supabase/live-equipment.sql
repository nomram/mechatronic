-- Equipment connected to a machine: a data logger (DPV-H), a flow meter or a weigh cell is "on" one machine at a time. Safe to run more than once.
alter table public.machines add column if not exists host_id uuid references public.machines (id) on delete set null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'machines_host_not_self_chk') then
    alter table public.machines add constraint machines_host_not_self_chk check (host_id is null or host_id <> id);
  end if;
end $$;
create index if not exists machines_host_idx on public.machines (host_id) where host_id is not null;

-- Connect a piece of equipment to a machine. Returns { ok: true, ... } or, when something is in the way and p_replace is false,
-- { ok: false, conflict: 'elsewhere' | 'host_has', ... } with the number of the machine / unit in the way so the app can ask.
-- With p_replace the old pair is broken first and the new one made. Every change is in the audit log (the row trigger on machines).
create or replace function public.connect_equipment(p_equipment uuid, p_host uuid, p_replace boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare e record; h record; cur record; other record;
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select m.id, m.number, m.model_code, m.host_id, mo.category into e from public.machines m join public.machine_models mo on mo.code = m.model_code where m.id = p_equipment and m.archived_at is null;
  select m.id, m.number, m.model_code, mo.category into h from public.machines m join public.machine_models mo on mo.code = m.model_code where m.id = p_host and m.archived_at is null;
  if e.id is null or h.id is null then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  if e.category <> 'utrustning' then raise exception 'Bara utrustning kan kopplas till en maskin.' using errcode = '22023'; end if;
  if h.category = 'utrustning' then raise exception 'Utrustning kan inte kopplas till annan utrustning.' using errcode = '22023'; end if;
  if e.model_code = 'ST5VC' and h.model_code <> 'ST5OV' then raise exception 'ST-5 VC vågcell passar bara på ST-5-maskiner.' using errcode = '22023'; end if;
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
  return jsonb_build_object('ok', true, 'equipment', e.number, 'host', h.number, 'was', cur.number);
end $$;
revoke all on function public.connect_equipment(uuid, uuid, boolean) from public, anon;
grant execute on function public.connect_equipment(uuid, uuid, boolean) to authenticated;

create or replace function public.disconnect_equipment(p_equipment uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  update public.machines set host_id = null where id = p_equipment and host_id is not null;
end $$;
revoke all on function public.disconnect_equipment(uuid) from public, anon;
grant execute on function public.disconnect_equipment(uuid) to authenticated;
