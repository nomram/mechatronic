-- 1) Shelf locations can be hidden from mechanics (Admin > Inställningar). Hidden means: the search and article functions leave the location out,
--    and mechanics have no direct read of that column at all (administrators always see it).
-- 2) A booking can be moved to another machine (the update grant gains machine_id).
-- 3) The history of one booking: who changed what, from what to what, and when (read from the tamper-evident audit log).
-- Safe to run twice.

insert into public.settings (key, value) values ('mechanics_see_location', 'true') on conflict (key) do nothing;

revoke select on public.products from authenticated;
grant select (id, manufacturer, part_number, btk, name_sv, name_en, alt_numbers, comments, link, archived_at, created_at, updated_at, image_url, image_thumb_url, stock, source)
  on public.products to authenticated;

grant update (machine_id) on public.calendar_events to authenticated;

create or replace function public.event_history(p_id uuid)
returns table (id bigint, ts timestamptz, actor_name text, action text, details jsonb)
language sql stable security definer set search_path = public, pg_temp as $$
  select a.id, a.ts, coalesce(nullif(trim(p.display_name), ''), 'okänd användare'), a.action,
         case when (a.details -> 'changes') ? 'machine_id' then jsonb_set(a.details, '{changes,machine_id}', jsonb_build_object(
                'from', (select m.number from public.machines m where m.id::text = a.details #>> '{changes,machine_id,from}'),
                'to',   (select m.number from public.machines m where m.id::text = a.details #>> '{changes,machine_id,to}')))
              else a.details end
  from public.audit_log a left join public.profiles p on p.id = a.actor
  where public.is_staff() and a.entity = 'calendar_events' and a.entity_id = p_id::text
  order by a.id
$$;
revoke all on function public.event_history(uuid), public.can_see_item_location() from public, anon;
grant execute on function public.event_history(uuid), public.can_see_item_location() to authenticated;
