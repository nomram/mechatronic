-- Customer requests (who asked for what, the steps, the staff's notes) join the nightly backup and the mirror: the same read-only role, SELECT only.
-- Safe to run more than once; does nothing if the role has not been created (supabase/mirror_reader.sql).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'mirror_reader') then return; end if;
  if to_regclass('public.booking_requests') is null then return; end if;
  execute 'grant select on public.booking_requests to mirror_reader';
  execute 'drop policy if exists mirror_read on public.booking_requests';
  execute 'create policy mirror_read on public.booking_requests for select to mirror_reader using (true)';
end $$;
