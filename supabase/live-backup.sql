-- MASKINPARK - the daily backup (scripts/backup.mjs) reads a few more tables than the mirror did: messages (and group chats, pictures, reactions), phone numbers, notification
-- settings and the product kits and pictures. Same read-only role (mirror_reader), SELECT only. Safe to run more than once; does nothing if the role
-- has not been created (supabase/mirror_reader.sql). Run in the SQL Editor, or: npx supabase db query --remote=<ref> -f supabase/live-backup.sql
do $$
declare t text;
begin
  if not exists (select 1 from pg_roles where rolname = 'mirror_reader') then return; end if;
  foreach t in array array['messages', 'chats', 'chat_members', 'message_images', 'message_reactions', 'staff_phones', 'notify_prefs', 'product_kits', 'product_kit_items', 'product_images'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('grant select on public.%I to mirror_reader', t);
    execute format('drop policy if exists mirror_read on public.%I', t);
    execute format('create policy mirror_read on public.%I for select to mirror_reader using (true)', t);
  end loop;
end $$;
select public.apply_mirror_grants();
