-- Messages between staff: ONLY the new parts of schema.sql, to paste into the Supabase SQL editor (safe to run twice).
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

create or replace function public.send_message(p_to uuid, p_body text, p_machine uuid default null) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare b text := trim(coalesce(p_body, '')); new_id bigint;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  if char_length(b) < 1 or char_length(b) > 2000 then raise exception 'a message is 1 to 2000 characters'; end if;
  if p_to is null then
    if not public.is_admin() then raise exception 'only administrators can write to everyone' using errcode = '42501'; end if;
  else
    if p_to = auth.uid() then raise exception 'you cannot write to yourself'; end if;
    if not exists (select 1 from public.profiles where id = p_to and active and role in ('mechanic', 'admin')) then raise exception 'that person cannot receive messages'; end if;
  end if;
  if p_machine is not null and not exists (select 1 from public.machines where id = p_machine) then raise exception 'unknown machine'; end if;
  insert into public.messages (sender_id, recipient_id, machine_id, body) values (auth.uid(), p_to, p_machine, b) returning id into new_id;
  perform public.audit_append('message.send', 'messages', new_id::text, jsonb_build_object('everyone', p_to is null, 'machine', p_machine is not null));   -- never the text
  return new_id;
end $$;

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

create or replace function public.unread_messages() returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from public.messages m
  where public.is_staff() and m.sender_id <> auth.uid() and (m.recipient_id is null or m.recipient_id = auth.uid())
    and m.id > coalesce((select c.read_upto from public.message_cursors c where c.user_id = auth.uid()
                         and c.thread = case when m.recipient_id is null then 'all' else m.sender_id::text end), 0);
$$;


alter table public.messages enable row level security;
alter table public.message_cursors enable row level security;
revoke all on public.messages, public.message_cursors from public, anon, authenticated;
grant select on public.messages, public.message_cursors to authenticated;
drop policy if exists in_conversation on public.messages;
create policy in_conversation on public.messages for select to authenticated using (public.is_staff() and (sender_id = auth.uid() or recipient_id = auth.uid() or recipient_id is null));
drop policy if exists own_or_about_me on public.message_cursors;
create policy own_or_about_me on public.message_cursors for select to authenticated using (public.is_staff() and (user_id = auth.uid() or thread = auth.uid()::text));
revoke all on function public.send_message(uuid, text, uuid), public.mark_thread_read(text, bigint), public.unread_messages(), public.message_directory() from public, anon, authenticated;
grant execute on function public.send_message(uuid, text, uuid), public.mark_thread_read(text, bigint), public.unread_messages(), public.message_directory() to authenticated;
