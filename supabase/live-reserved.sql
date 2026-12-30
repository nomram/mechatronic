-- A reservation that covers now is no longer "ledig" on the public page (2026-12-30). Also in schema.sql. Safe to run more than once; replaces one function, changes no data.
-- when is a machine free? Follows chained bookings (one starts before the previous ends) to the real end. A reservation that covers now is not free
-- either ("reserverad"), but a rental, service or running inspection goes first. The same rule as modules/availability.js.
create or replace function public.machine_availability(p_machine uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t timestamptz := now(); e timestamptz; e2 timestamptz; st text; nxt record; kinds text[] := array['rental', 'service'];
begin
  select max(ends_at) into e from public.calendar_events
   where machine_id = p_machine and cancelled_at is null and kind = any (kinds) and starts_at <= t and ends_at > t;
  select starts_at, kind into nxt from public.calendar_events
   where machine_id = p_machine and cancelled_at is null and kind in ('rental', 'service', 'reserved') and starts_at > t order by starts_at limit 1;
  if e is null then
    -- taken in but not checked yet: it is standing in the workshop, so it must not read as free
    if exists (select 1 from public.inspections where machine_id = p_machine and kind = 'incoming' and status in ('open', 'paused')) then
      return jsonb_build_object('state', 'service', 'until', null, 'days_remaining', null, 'next_start', nxt.starts_at, 'next_kind', nxt.kind, 'inspecting', true);
    end if;
    kinds := array['rental', 'service', 'reserved'];
    select max(ends_at) into e from public.calendar_events
     where machine_id = p_machine and cancelled_at is null and kind = any (kinds) and starts_at <= t and ends_at > t;
    if e is null then
      return jsonb_build_object('state', 'ledig', 'until', null, 'days_remaining', null, 'next_start', nxt.starts_at, 'next_kind', nxt.kind);
    end if;
  end if;
  loop
    select max(ends_at) into e2 from public.calendar_events
     where machine_id = p_machine and cancelled_at is null and kind = any (kinds) and starts_at <= e and ends_at > e;
    exit when e2 is null;
    e := e2;
  end loop;
  select case when bool_or(kind = 'service') then 'service' when bool_or(kind = 'rental') then 'uthyrd' else 'reserverad' end into st from public.calendar_events
   where machine_id = p_machine and cancelled_at is null and kind = any (kinds) and starts_at <= t and ends_at > t;
  return jsonb_build_object('state', st, 'until', e, 'days_remaining', greatest(1, ceil(extract(epoch from (e - t)) / 86400)::int),
                            'next_start', nxt.starts_at, 'next_kind', nxt.kind);
end $$;
revoke all on function public.machine_availability(uuid) from public, anon, authenticated;
