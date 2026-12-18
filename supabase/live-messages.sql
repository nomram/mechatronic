-- Messages between staff (and, further down, messages v2: names, pictures, reactions, group chats, the administrators' overview): ONLY the parts of schema.sql, to paste into the Supabase SQL editor (safe to run twice).
-- Messages between staff: a chat between two people, or an announcement to everyone (administrators only). A message is plain text; it may point at
-- a machine. Read position is one cursor per conversation (message_cursors), so "unread" is cheap and the other person can see "read" on their message.
-- Nobody edits or deletes a message, and nobody - administrators included - reads a conversation they are not part of. The audit log records THAT a
-- message was sent (to everyone or one person, about a machine or not), never what it says.
create table if not exists public.messages (
  id bigint generated always as identity primary key,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  recipient_id uuid references public.profiles (id) on delete cascade,        -- null = everyone on the team
  machine_id uuid references public.machines (id),
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  check (recipient_id is distinct from sender_id)
);
create index if not exists messages_to_idx on public.messages (recipient_id, id);
create index if not exists messages_from_idx on public.messages (sender_id, id);

create table if not exists public.message_cursors (
  user_id uuid not null references public.profiles (id) on delete cascade,
  thread text not null check (thread = 'all' or thread ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),   -- 'all' or the other person's id
  read_upto bigint not null check (read_upto >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, thread)
);

create or replace function public.mark_thread_read(p_thread text, p_upto bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  insert into public.message_cursors (user_id, thread, read_upto) values (auth.uid(), p_thread, greatest(coalesce(p_upto, 0), 0))
  on conflict (user_id, thread) do update set read_upto = greatest(public.message_cursors.read_upto, excluded.read_upto), updated_at = now();
end $$;

-- who can be written to: active staff, by name (never an e-mail)
create or replace function public.message_directory() returns table (id uuid, name text, role text)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.id, coalesce(nullif(trim(p.display_name), ''), case when p.role = 'admin' then 'Administratör' else 'Mekaniker' end), p.role::text
  from public.profiles p where public.is_staff() and p.active and p.role in ('mechanic', 'admin') order by 2;
$$;

-- ======== messages v2: pictures, emoji reactions, group chats, administrators' overview (also in live-messages.sql) ========
-- A group chat is a row in chats with its members in chat_members; its messages carry chat_id (and no recipient). The read position of a group chat is a
-- message_cursors row whose thread is the chat's id. A picture is a small JPEG (made smaller in the browser first) kept as text in message_images and
-- REMOVED after 90 days by purge_old_message_images() (called by the keep-alive that runs three times a day); the message text stays.
-- Administrators read only their own chats by default. The "all chats" overview is admin_all_chats(): read only, and every use is written to the
-- tamper-evident audit log (once per 10 minutes of reading).
create table if not exists public.chats (
  id uuid primary key default gen_random_uuid(),
  name text check (name is null or char_length(name) between 1 and 40),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create table if not exists public.chat_members (
  chat_id uuid not null references public.chats (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (chat_id, user_id)
);
create index if not exists chat_members_user_idx on public.chat_members (user_id);

alter table public.messages add column if not exists chat_id uuid references public.chats (id) on delete cascade;
alter table public.messages add column if not exists image boolean not null default false;
alter table public.messages add column if not exists image_removed_at timestamptz;
alter table public.messages drop constraint if exists messages_body_check;                    -- 1..2000 characters: a picture alone may have no text
alter table public.messages drop constraint if exists messages_body_len;
alter table public.messages add constraint messages_body_len check (char_length(body) between 0 and 2000 and (char_length(body) > 0 or image));
alter table public.messages drop constraint if exists messages_chat_or_person;
alter table public.messages add constraint messages_chat_or_person check (chat_id is null or recipient_id is null);
create index if not exists messages_chat_idx on public.messages (chat_id, id) where chat_id is not null;

create table if not exists public.message_images (
  message_id bigint primary key references public.messages (id) on delete cascade,
  photo text check (photo ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' and char_length(photo) <= 400000),
  thumb text check (thumb ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' and char_length(thumb) <= 40000),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  check ((removed_at is null and photo is not null and thumb is not null) or (removed_at is not null and photo is null and thumb is null))
);
create index if not exists message_images_old_idx on public.message_images (created_at) where removed_at is null;

-- the reactions: the same few friendly emojis everywhere (the browser shows U+2764 as a red heart); one row per person, message and emoji
create table if not exists public.message_reactions (
  message_id bigint not null references public.messages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  emoji text not null check (emoji in (U&'\+01F44D', U&'\2764', U&'\+01F602', U&'\+01F60A', U&'\+01F389', U&'\+01F64F', U&'\+01F44F')),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id, emoji)
);

-- who may see what (security definer, so the policies below do not read each other's tables in circles)
create or replace function public.is_chat_member(p_chat uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_staff() and exists (select 1 from public.chat_members c where c.chat_id = p_chat and c.user_id = auth.uid());
$$;
create or replace function public.can_read_message(p_id bigint) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_staff() and exists (
    select 1 from public.messages m where m.id = p_id and (
      case when m.chat_id is not null then exists (select 1 from public.chat_members c where c.chat_id = m.chat_id and c.user_id = auth.uid())
           else (m.sender_id = auth.uid() or m.recipient_id = auth.uid() or m.recipient_id is null) end));
$$;

drop function if exists public.send_message(uuid, text, uuid);
create or replace function public.send_message(p_to uuid, p_body text, p_machine uuid default null, p_chat uuid default null, p_photo text default null, p_thumb text default null) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare b text := trim(coalesce(p_body, '')); new_id bigint; pic boolean := p_photo is not null;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  if char_length(b) > 2000 or (char_length(b) < 1 and not pic) then raise exception 'a message is 1 to 2000 characters'; end if;
  if pic and (p_thumb is null or p_photo !~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' or p_thumb !~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$'
              or char_length(p_photo) > 400000 or char_length(p_thumb) > 40000) then raise exception 'the picture is not a small JPEG'; end if;
  if p_chat is not null then
    if p_to is not null then raise exception 'a group chat has no single recipient'; end if;
    if not public.is_chat_member(p_chat) then raise exception 'you are not in that chat' using errcode = '42501'; end if;
  elsif p_to is null then
    if not public.is_admin() then raise exception 'only administrators can write to everyone' using errcode = '42501'; end if;
  else
    if p_to = auth.uid() then raise exception 'you cannot write to yourself'; end if;
    if not exists (select 1 from public.profiles where id = p_to and active and role in ('mechanic', 'admin')) then raise exception 'that person cannot receive messages'; end if;
  end if;
  if p_machine is not null and not exists (select 1 from public.machines where id = p_machine) then raise exception 'unknown machine'; end if;
  insert into public.messages (sender_id, recipient_id, chat_id, machine_id, body, image) values (auth.uid(), p_to, p_chat, p_machine, b, pic) returning id into new_id;
  if pic then insert into public.message_images (message_id, photo, thumb) values (new_id, p_photo, p_thumb); end if;
  perform public.audit_append('message.send', 'messages', new_id::text,
    jsonb_build_object('everyone', p_to is null and p_chat is null, 'group', p_chat is not null, 'machine', p_machine is not null, 'image', pic));   -- never the text or the picture
  return new_id;
end $$;

create or replace function public.create_chat(p_name text, p_members uuid[]) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare nm text := nullif(trim(coalesce(p_name, '')), ''); ids uuid[]; cid uuid;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  if nm is not null and char_length(nm) > 40 then raise exception 'a chat name is at most 40 characters'; end if;
  select coalesce(array_agg(distinct x), '{}') into ids from unnest(coalesce(p_members, '{}')) x where x is not null and x <> auth.uid();
  if cardinality(ids) < 2 or cardinality(ids) > 19 then raise exception 'a group chat has you and 2 to 19 others'; end if;
  if (select count(*) from public.profiles where id = any (ids) and active and role in ('mechanic', 'admin')) <> cardinality(ids) then raise exception 'that person cannot receive messages'; end if;
  insert into public.chats (name, created_by) values (nm, auth.uid()) returning id into cid;
  insert into public.chat_members (chat_id, user_id) select cid, x from unnest(ids || auth.uid()) x;
  perform public.audit_append('chat.create', 'chats', cid::text, jsonb_build_object('members', cardinality(ids) + 1, 'named', nm is not null));
  return cid;
end $$;

-- on / off: true = the reaction is now there. Only for a message you can read yourself (an administrator's overview of other people's chats is read only).
create or replace function public.toggle_reaction(p_message bigint, p_emoji text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare e text := replace(coalesce(p_emoji, ''), U&'\FE0F', ''); gone int;
begin
  if not public.can_read_message(p_message) then raise exception 'not allowed' using errcode = '42501'; end if;
  if e not in (U&'\+01F44D', U&'\2764', U&'\+01F602', U&'\+01F60A', U&'\+01F389', U&'\+01F64F', U&'\+01F44F') then raise exception 'that reaction is not available'; end if;
  delete from public.message_reactions where message_id = p_message and user_id = auth.uid() and emoji = e;
  get diagnostics gone = row_count;
  if gone > 0 then return false; end if;
  insert into public.message_reactions (message_id, user_id, emoji) values (p_message, auth.uid(), e);
  return true;
end $$;

-- the "Visa alla chattar" overview for administrators: every private chat and group chat they are NOT in, text only, read only.
-- Using it is itself written to the audit log (once per 10 minutes, with how many messages were handed out), so reading other people's chats leaves a trace.
create or replace function public.admin_all_chats() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare msgs jsonb; chs jsonb; mems jsonb; n int; k int; hi bigint;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  with other as (
    select m.* from public.messages m
    where (m.chat_id is null and m.recipient_id is not null and m.sender_id <> auth.uid() and m.recipient_id <> auth.uid())
       or (m.chat_id is not null and not exists (select 1 from public.chat_members c where c.chat_id = m.chat_id and c.user_id = auth.uid()))
    order by m.id desc limit 500)
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'sender_id', o.sender_id, 'recipient_id', o.recipient_id, 'chat_id', o.chat_id, 'machine_id', o.machine_id,
           'body', o.body, 'created_at', o.created_at, 'image', o.image, 'image_removed_at', o.image_removed_at) order by o.id), '[]'::jsonb), count(*), max(o.id)
    into msgs, n, hi from other o;
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'created_at', c.created_at)), '[]'::jsonb), count(*) into chs, k
    from public.chats c where not exists (select 1 from public.chat_members x where x.chat_id = c.id and x.user_id = auth.uid());
  select coalesce(jsonb_agg(jsonb_build_object('chat_id', x.chat_id, 'user_id', x.user_id)), '[]'::jsonb) into mems
    from public.chat_members x where not exists (select 1 from public.chat_members y where y.chat_id = x.chat_id and y.user_id = auth.uid());
  if not exists (select 1 from public.audit_log a where a.actor = auth.uid() and a.action = 'message.admin_overview' and a.ts > now() - interval '10 minutes') then
    perform public.audit_append('message.admin_overview', 'messages', null, jsonb_build_object('messages', n, 'group_chats', k, 'up_to_message', hi));
  end if;
  return jsonb_build_object('messages', msgs, 'chats', chs, 'members', mems);
end $$;

-- one picture from someone else's chat, for the same overview: every opening is logged
create or replace function public.admin_message_image(p_message bigint) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  select i.photo, i.thumb, i.removed_at into r from public.message_images i where i.message_id = p_message;
  if not found then return null; end if;
  if not public.can_read_message(p_message) then perform public.audit_append('message.admin_image', 'messages', p_message::text, '{}'::jsonb); end if;
  return jsonb_build_object('photo', r.photo, 'thumb', r.thumb, 'removed_at', r.removed_at);
end $$;

-- pictures are kept for 90 days ("about 3 months"): then the picture is gone and the text stays. Called by keepalive_ping(), three times a day.
create or replace function public.purge_old_message_images() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  with gone as (update public.message_images set photo = null, thumb = null, removed_at = now()
                where removed_at is null and created_at < now() - interval '90 days' returning message_id)
  update public.messages m set image_removed_at = now() from gone where m.id = gone.message_id;
  get diagnostics n = row_count;
  if n > 0 then perform public.audit_append('message.images_purged', 'messages', null, jsonb_build_object('count', n)); end if;
  return n;
end $$;

create or replace function public.keepalive_ping() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform 1 from public.machines limit 1;
  perform 1 from public.products limit 1;
  insert into public.keepalive_heartbeat as h (id, pinged_at, pings) values (1, now(), 1)
  on conflict (id) do update set pinged_at = now(), pings = h.pings + 1 where h.pinged_at < now() - interval '1 minute';
  begin perform public.purge_old_message_images(); exception when others then null; end;      -- a failed clean-up must never stop the keep-alive
  return jsonb_build_object('ok', true, 'at', now());
end $$;

create or replace function public.unread_messages() returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from public.messages m
  where public.is_staff() and m.sender_id <> auth.uid()
    and (case when m.chat_id is not null then exists (select 1 from public.chat_members cm where cm.chat_id = m.chat_id and cm.user_id = auth.uid())
              else (m.recipient_id is null or m.recipient_id = auth.uid()) end)
    and m.id > coalesce((select c.read_upto from public.message_cursors c where c.user_id = auth.uid()
                         and c.thread = case when m.chat_id is not null then m.chat_id::text when m.recipient_id is null then 'all' else m.sender_id::text end), 0);
$$;

alter table public.messages enable row level security;
alter table public.message_cursors enable row level security;
revoke all on public.messages, public.message_cursors from public, anon, authenticated;
grant select on public.messages, public.message_cursors to authenticated;
drop policy if exists own_or_about_me on public.message_cursors;
create policy own_or_about_me on public.message_cursors for select to authenticated using (public.is_staff() and (user_id = auth.uid() or thread = auth.uid()::text));
revoke all on function public.mark_thread_read(text, bigint), public.message_directory() from public, anon, authenticated;
grant execute on function public.mark_thread_read(text, bigint), public.message_directory() to authenticated;
alter table public.chats enable row level security;
alter table public.chat_members enable row level security;
alter table public.message_images enable row level security;
alter table public.message_reactions enable row level security;
revoke all on public.chats, public.chat_members, public.message_images, public.message_reactions from public, anon, authenticated;
grant select on public.chats, public.chat_members, public.message_images, public.message_reactions to authenticated;
drop policy if exists in_conversation on public.messages;
create policy in_conversation on public.messages for select to authenticated using (public.is_staff() and
  (case when chat_id is not null then public.is_chat_member(chat_id) else (sender_id = auth.uid() or recipient_id = auth.uid() or recipient_id is null) end));
drop policy if exists member_read on public.chats;
create policy member_read on public.chats for select to authenticated using (public.is_chat_member(id));
drop policy if exists member_read on public.chat_members;
create policy member_read on public.chat_members for select to authenticated using (public.is_chat_member(chat_id));
drop policy if exists reader_read on public.message_images;
create policy reader_read on public.message_images for select to authenticated using (public.can_read_message(message_id));
drop policy if exists reader_read on public.message_reactions;
create policy reader_read on public.message_reactions for select to authenticated using (public.can_read_message(message_id));
revoke all on function public.is_chat_member(uuid), public.can_read_message(bigint), public.send_message(uuid, text, uuid, uuid, text, text), public.create_chat(text, uuid[]),
  public.toggle_reaction(bigint, text), public.admin_all_chats(), public.admin_message_image(bigint), public.purge_old_message_images(), public.unread_messages() from public, anon, authenticated;
grant execute on function public.is_chat_member(uuid), public.can_read_message(bigint), public.send_message(uuid, text, uuid, uuid, text, text), public.create_chat(text, uuid[]),
  public.toggle_reaction(bigint, text), public.admin_all_chats(), public.admin_message_image(bigint), public.unread_messages() to authenticated;

-- the read-only backup role (mirror_reader) may read the new tables too (does nothing if that role has not been created; see live-backup.sql)
do $$
declare t text;
begin
  if not exists (select 1 from pg_roles where rolname = 'mirror_reader') then return; end if;
  foreach t in array array['messages', 'chats', 'chat_members', 'message_images', 'message_reactions'] loop
    execute format('grant select on public.%I to mirror_reader', t);
    execute format('drop policy if exists mirror_read on public.%I', t);
    execute format('create policy mirror_read on public.%I for select to mirror_reader using (true)', t);
  end loop;
end $$;
