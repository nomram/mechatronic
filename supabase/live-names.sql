-- Administrators can change names (2026-12-30). Everything here is also in schema.sql. Safe to run more than once; adds one function, changes no data.
-- an administrator gives anybody (also themselves) a name, or fills in one that is missing. The change itself, from what to what and by whom,
-- is written to the audit log by the trigger on profiles. The same rules as for your own name: colleagues are told apart by name only.
create or replace function public.admin_set_name(p_user uuid, p_name text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare nm text := left(public.one_line(p_name), 60); who public.profiles;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  if nm = '' then raise exception 'Skriv ett namn.' using errcode = '22023'; end if;
  select * into who from public.profiles where id = p_user for update;
  if not found then raise exception 'Användaren finns inte.' using errcode = 'P0002'; end if;
  if who.role <> 'admin' and public.name_key(nm) in ('admin', 'administratör', 'administrator', 'system') then
    raise exception 'Det namnet går inte att använda.' using errcode = '22023';
  end if;
  if who.role in ('mechanic', 'admin') and exists (select 1 from public.profiles p where p.id <> p_user and p.role in ('mechanic', 'admin') and public.name_key(p.display_name) = public.name_key(nm)) then
    raise exception 'Det namnet används redan av en kollega.' using errcode = '22023';
  end if;
  update public.profiles set display_name = nm where id = p_user and display_name is distinct from nm;
  return nm;
end $$;
revoke all on function public.admin_set_name(uuid, text) from public, anon;
grant execute on function public.admin_set_name(uuid, text) to authenticated;
