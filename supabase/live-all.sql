-- ======================= live-calls.sql =======================
-- Customer calls: ONLY the new parts of schema.sql, to paste into the Supabase SQL editor (safe to run twice).
-- A mechanic turns "Ta emot samtal från kunder" on (call_duty). While at least one mechanic is on duty and has the app open (a heartbeat
-- every ~45 s), the public machine page offers a "Ring en mekaniker" button. A press makes a help request; the customer's call app
-- attaches a one-time six-digit code; on-duty mechanics see the request, and the first to answer gets the code (once) and the machine.
-- Nobody reads these tables directly: everything goes through the functions below, which check who is asking. The audit log records THAT
-- a mechanic went on or off duty and answered a call (and for which machine) - never a code, and never anything about the customer.
create table if not exists public.call_duty (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  on_duty boolean not null default false,
  seen_at timestamptz not null default now()
);

create table if not exists public.help_requests (
  id uuid primary key default gen_random_uuid(),                 -- unguessable: it is also the customer's handle on their own request
  machine_id uuid not null references public.machines (id),
  created_at timestamptz not null default now(),
  status text not null default 'waiting' check (status in ('waiting', 'ringing', 'answered', 'cancelled')),
  call_code text check (call_code ~ '^[0-9]{6}$'),               -- the call app's one-time code; handed to the answering mechanic once, then removed
  answered_by uuid references public.profiles (id),
  answered_at timestamptz
);
create index if not exists help_requests_open_idx on public.help_requests (status, created_at);

-- a request that nobody answered within three minutes is over
create or replace function public.help_ttl() returns interval language sql immutable as $$ select interval '3 minutes' $$;
-- a mechanic counts as "here" for two and a half minutes after the app last said so
create or replace function public.duty_ttl() returns interval language sql immutable as $$ select interval '150 seconds' $$;

create or replace function public.call_duty_set(p_on boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  insert into public.call_duty (user_id, on_duty, seen_at) values (auth.uid(), coalesce(p_on, false), now())
  on conflict (user_id) do update set on_duty = excluded.on_duty, seen_at = now();
  perform public.audit_append('call.duty', 'call_duty', auth.uid()::text, jsonb_build_object('on', coalesce(p_on, false)));
end $$;

create or replace function public.call_duty_ping() returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare d boolean;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  update public.call_duty set seen_at = now() where user_id = auth.uid() returning on_duty into d;
  return coalesce(d, false);
end $$;

create or replace function public.my_call_duty() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_staff() and coalesce((select d.on_duty from public.call_duty d where d.user_id = auth.uid()), false);
$$;

-- is anybody there to answer? (the customer's page asks this; it reveals no names)
create or replace function public.help_available() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.call_duty d join public.profiles p on p.id = d.user_id
                 where d.on_duty and d.seen_at > now() - public.duty_ttl() and p.active and p.role in ('mechanic', 'admin'));
$$;

-- a customer asks for a call about the machine whose label they hold (the random token, never the number)
create or replace function public.request_help(p_token text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare m uuid; new_id uuid;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{24}$' then raise exception 'unknown machine' using errcode = 'P0002'; end if;
  select id into m from public.machines where public_token = p_token and archived_at is null;
  if m is null then raise exception 'unknown machine' using errcode = 'P0002'; end if;
  if not public.help_available() then raise exception 'nobody is available' using errcode = 'P0001'; end if;
  -- a flood brake: a few open requests per machine, and a cap per hour overall
  if (select count(*) from public.help_requests r where r.machine_id = m and r.status in ('waiting', 'ringing') and r.created_at > now() - public.help_ttl()) >= 3
     or (select count(*) from public.help_requests r where r.created_at > now() - interval '1 hour') >= 60
  then raise exception 'too many requests' using errcode = 'P0001'; end if;
  insert into public.help_requests (machine_id) values (m) returning id into new_id;
  return new_id;
end $$;

-- the customer's call app has made its one-time code
create or replace function public.attach_help_code(p_id uuid, p_code text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  if p_code is null or p_code !~ '^[0-9]{6}$' then return false; end if;
  update public.help_requests set call_code = p_code, status = 'ringing'
   where id = p_id and status = 'waiting' and created_at > now() - public.help_ttl();
  get diagnostics n = row_count;
  return n = 1;
end $$;

create or replace function public.cancel_help_request(p_id uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.help_requests set status = 'cancelled', call_code = null where id = p_id and status in ('waiting', 'ringing');
$$;

-- what the customer sees about their own request: waiting | ringing | answered | cancelled | missed (+ the mechanic's name once answered)
create or replace function public.help_request_status(p_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'status', case when r.status in ('waiting', 'ringing') and r.created_at <= now() - public.help_ttl() then 'missed' else r.status end,
    'name', case when r.status = 'answered' then coalesce(nullif(trim(p.display_name), ''), 'Mekaniker') else null end)
  from public.help_requests r left join public.profiles p on p.id = r.answered_by where r.id = p_id;
$$;

-- what a mechanic on duty is offered: ringing requests. The machine's own mechanic (if on duty) gets 15 s to answer first.
create or replace function public.pending_help_requests()
returns table (id uuid, machine_id uuid, number text, machine_name text, model_name text, created_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select r.id, m.id, m.number, m.name, coalesce(mo.name, m.model_code), r.created_at
  from public.help_requests r
  join public.machines m on m.id = r.machine_id
  left join public.machine_models mo on mo.code = m.model_code
  where public.is_staff()
    and coalesce((select d.on_duty from public.call_duty d where d.user_id = auth.uid()), false)
    and r.status = 'ringing' and r.created_at > now() - public.help_ttl()
    and (m.assigned_to is null or m.assigned_to = auth.uid() or r.created_at < now() - interval '15 seconds'
         or not exists (select 1 from public.call_duty d where d.user_id = m.assigned_to and d.on_duty and d.seen_at > now() - public.duty_ttl()))
  order by r.created_at;
$$;

-- the first mechanic to answer gets the one-time code and the machine; everybody else is told it is taken
create or replace function public.answer_help_request(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c text; mid uuid; num text;
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  if not coalesce((select d.on_duty from public.call_duty d where d.user_id = auth.uid()), false) then raise exception 'not on duty' using errcode = 'P0001'; end if;
  update public.help_requests set status = 'answered', answered_by = auth.uid(), answered_at = now(), call_code = null
   where id = p_id and status = 'ringing' and created_at > now() - public.help_ttl()
   returning (select call_code from public.help_requests x where x.id = p_id), machine_id into c, mid;
  if mid is null then raise exception 'taken or expired' using errcode = 'P0001'; end if;
  select number into num from public.machines where id = mid;
  perform public.audit_append('call.answer', 'help_requests', p_id::text, jsonb_build_object('machine', num));
  return jsonb_build_object('code', c, 'machine_id', mid, 'number', num);
end $$;

alter table public.call_duty enable row level security;
alter table public.help_requests enable row level security;
revoke all on public.call_duty, public.help_requests from public, anon, authenticated;
revoke all on function public.help_ttl(), public.duty_ttl(), public.call_duty_set(boolean), public.call_duty_ping(), public.my_call_duty(), public.help_available(),
  public.request_help(text), public.attach_help_code(uuid, text), public.cancel_help_request(uuid), public.help_request_status(uuid),
  public.pending_help_requests(), public.answer_help_request(uuid) from public, anon, authenticated;
grant execute on function public.call_duty_set(boolean), public.call_duty_ping(), public.my_call_duty(), public.pending_help_requests(), public.answer_help_request(uuid) to authenticated;
grant execute on function public.help_available(), public.request_help(text), public.attach_help_code(uuid, text), public.cancel_help_request(uuid), public.help_request_status(uuid) to anon, authenticated;

-- ======================= live-assistant.sql =======================
-- Assistant quota: counts every question per Groq key and model, per day, so the app can show how much of the free quota is left and
-- the Edge Function can skip a model whose free quota for today is already used instead of waiting for Groq to refuse.
-- Safe to run more than once. Run it in the Supabase SQL editor (it is also part of schema.sql).

create table if not exists public.llm_usage (
  day date not null,
  key_id bigint not null,
  model text not null check (char_length(model) <= 80),
  requests integer not null default 0 check (requests >= 0),
  tokens bigint not null default 0 check (tokens >= 0),
  primary key (day, key_id, model)
);
alter table public.llm_usage enable row level security;
revoke all on public.llm_usage from public, anon, authenticated;
grant select on public.llm_usage to service_role;

-- called by the assistant function (service role only) after each answer: +1 question and the tokens it used
create or replace function public.llm_usage_add(p_key bigint, p_model text, p_tokens bigint default 0) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.llm_usage (day, key_id, model, requests, tokens)
  values ((now() at time zone 'utc')::date, p_key, left(p_model, 80), 1, greatest(coalesce(p_tokens, 0), 0))
  on conflict (day, key_id, model) do update set requests = public.llm_usage.requests + 1, tokens = public.llm_usage.tokens + excluded.tokens;
  delete from public.llm_usage where day < (now() at time zone 'utc')::date - 7;        -- a week of history is plenty
end $$;
revoke all on function public.llm_usage_add(bigint, text, bigint) from public, anon, authenticated;
grant execute on function public.llm_usage_add(bigint, text, bigint) to service_role;

-- what staff see: today's counted usage per model (summed over the keys) and how many keys share the load; no key is revealed
create or replace function public.llm_quota() returns table (model text, requests bigint, tokens bigint, keys bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  return query
    select u.model, sum(u.requests)::bigint, sum(u.tokens)::bigint, (select count(*) from public.llm_api_keys)::bigint
    from public.llm_usage u
    where u.day = (now() at time zone 'utc')::date and exists (select 1 from public.llm_api_keys k where k.id = u.key_id)
    group by u.model
    union all
    select null::text, 0::bigint, 0::bigint, (select count(*) from public.llm_api_keys)::bigint where not exists (select 1 from public.llm_usage where day = (now() at time zone 'utc')::date);
end $$;
revoke all on function public.llm_quota() from public, anon;
grant execute on function public.llm_quota() to authenticated;

-- ======================= live-catalog.sql =======================
-- Catalogue upgrade: the warehouse app's items (names, numbers, photos, stock, kits) in the product catalogue.
-- Adds: photo + stock + shelf on products, product_images, product_kits / product_kit_items, product_detail(), kit_contents(),
-- import_webware() (run by the webware-sync function with the service role, or by an admin) and a search that returns the photo.
-- Safe to run more than once. Run in the Supabase SQL editor (it is also part of schema.sql).

alter table public.products add column if not exists image_url text not null default '' check (char_length(image_url) <= 500 and (image_url = '' or image_url ~* '^https://'));
alter table public.products add column if not exists image_thumb_url text not null default '' check (char_length(image_thumb_url) <= 500 and (image_thumb_url = '' or image_thumb_url ~* '^https://'));
alter table public.products add column if not exists stock integer check (stock is null or stock between 0 and 100000000);
alter table public.products add column if not exists location text not null default '' check (char_length(location) <= 60);
alter table public.products add column if not exists source text not null default '' check (source in ('', 'csv', 'webware'));
create index if not exists products_btk_idx on public.products (btk) where btk <> '';

create table if not exists public.product_images (
  id bigint generated always as identity primary key,
  btk text not null check (char_length(btk) between 1 and 40),
  full_url text not null check (char_length(full_url) <= 500 and full_url ~* '^https://'),
  thumb_url text not null default '' check (char_length(thumb_url) <= 500 and (thumb_url = '' or thumb_url ~* '^https://')),
  is_main boolean not null default false,
  sort_order integer not null default 0,
  unique (btk, full_url)
);
create index if not exists product_images_btk_idx on public.product_images (btk);

create table if not exists public.product_kits (
  id bigint generated always as identity primary key,
  source_id text not null unique check (char_length(source_id) <= 60),
  kitnumber text not null default '' check (char_length(kitnumber) <= 60),
  name text not null check (char_length(name) between 1 and 200)
);
create table if not exists public.product_kit_items (
  kit_id bigint not null references public.product_kits (id) on delete cascade,
  btk text not null check (char_length(btk) between 1 and 40),
  quantity integer not null default 1 check (quantity between 1 and 100000),
  primary key (kit_id, btk)
);
create index if not exists product_kit_items_btk_idx on public.product_kit_items (btk);

alter table public.product_images enable row level security;
alter table public.product_kits enable row level security;
alter table public.product_kit_items enable row level security;
revoke all on public.product_images, public.product_kits, public.product_kit_items from public, anon, authenticated;
grant select on public.product_images, public.product_kits, public.product_kit_items to authenticated;
drop policy if exists staff_read on public.product_images; create policy staff_read on public.product_images for select to authenticated using (public.is_staff());
drop policy if exists staff_read on public.product_kits; create policy staff_read on public.product_kits for select to authenticated using (public.is_staff());
drop policy if exists staff_read on public.product_kit_items; create policy staff_read on public.product_kit_items for select to authenticated using (public.is_staff());

-- search: the same ranking as before, now with the photo, the stock and the shelf
-- may this person see where an article is shelved? (administrators always; mechanics unless an administrator switched it off)
create or replace function public.can_see_item_location() returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  if public.is_admin() then return true; end if;
  select value into v from public.settings where key = 'mechanics_see_location';
  return coalesce(v, 'true'::jsonb) <> 'false'::jsonb;
end $$;

drop function if exists public.search_products(text, int);
create function public.search_products(q text, lim int default 40)
returns table (id uuid, manufacturer text, part_number text, name_sv text, name_en text, alt_numbers text, link text, score real, exact boolean, btk text, image_thumb_url text, stock integer, location text)
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  with s as (select lower(trim(q)) as q, regexp_replace(lower(trim(q)), '[^a-z0-9åäö]', '', 'g') as c),
  hits as (
    select p.*,
      (length(s.c) >= 3 and (regexp_replace(lower(p.part_number), '[^a-z0-9]', '', 'g') = s.c
         or regexp_replace(lower(p.part_number || p.alt_numbers || p.btk), '[^a-z0-9]', '', 'g') like '%' || s.c || '%')) as part_hit,
      (s.q <> '' and not exists (select 1 from regexp_split_to_table(s.q, '[^a-z0-9åäö]+') w
           where w <> '' and lower(p.part_number || ' ' || p.name_sv || ' ' || p.name_en || ' ' || p.alt_numbers || ' ' || p.manufacturer || ' ' || p.btk) not like '%' || w || '%')) as word_hit,
      greatest(similarity(lower(p.part_number), s.q), similarity(lower(p.name_sv), s.q), similarity(lower(p.name_en), s.q)) as sim
    from public.products p, s where public.is_staff() and p.archived_at is null and s.q <> ''
  )
  select h.id, h.manufacturer, h.part_number, h.name_sv, h.name_en, h.alt_numbers, h.link,
         case when h.part_hit then 2 else h.sim + case when h.word_hit then 1 else 0 end end::real as score,
         (h.part_hit or h.word_hit) as exact, h.btk, h.image_thumb_url, h.stock, case when public.can_see_item_location() then h.location else '' end
  from hits h
  where h.part_hit or h.word_hit or h.sim >= 0.25
  order by (h.part_hit or h.word_hit) desc, 8 desc
  limit least(greatest(lim, 1), 200)
$$;

-- everything about one article: photos, the kits it is in, the same article under other numbers, and numbers that look alike
create or replace function public.product_detail(p_id uuid) returns jsonb
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  with p as (select * from public.products where public.is_staff() and id = p_id and archived_at is null),
  n as (select regexp_replace(lower(p.part_number), '[^a-z0-9]', '', 'g') as c from p),
  imgs as (select coalesce(jsonb_agg(jsonb_build_object('full', i.full_url, 'thumb', i.thumb_url, 'main', i.is_main) order by i.is_main desc, i.sort_order, i.id), '[]'::jsonb) j
           from p join public.product_images i on i.btk = p.btk and p.btk <> ''),
  kits as (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'kitnumber', k.kitnumber, 'name', k.name, 'quantity', ki.quantity,
                    'size', (select count(*) from public.product_kit_items x where x.kit_id = k.id)) order by k.name), '[]'::jsonb) j
           from p join public.product_kit_items ki on ki.btk = p.btk and p.btk <> '' join public.product_kits k on k.id = ki.kit_id),
  related as (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'part_number', r.part_number, 'manufacturer', r.manufacturer, 'name', coalesce(nullif(r.name_sv, ''), r.name_en),
                    'btk', r.btk, 'thumb', r.image_thumb_url, 'stock', r.stock,
                    'why', case when regexp_replace(lower(r.part_number), '[^a-z0-9]', '', 'g') = n.c then 'samma nummer' else 'alternativt nummer' end)), '[]'::jsonb) j
           from (select x.* from public.products x, p, n where x.archived_at is null and x.id <> p.id and length(n.c) >= 3
                   and (regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g') = n.c
                        or regexp_replace(lower(x.alt_numbers), '[^a-z0-9]', '', 'g') like '%' || n.c || '%'
                        or (p.alt_numbers <> '' and regexp_replace(lower(p.alt_numbers), '[^a-z0-9]', '', 'g') like '%' || regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g') || '%'
                            and length(x.part_number) >= 4))
                 limit 12) r, n),
  alike as (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'part_number', r.part_number, 'manufacturer', r.manufacturer, 'name', coalesce(nullif(r.name_sv, ''), r.name_en),
                    'thumb', r.image_thumb_url, 'stock', r.stock) order by r.sim desc), '[]'::jsonb) j
           from (select x.*, similarity(regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g'), n.c) as sim
                 from public.products x, p, n
                 where x.archived_at is null and x.id <> p.id and length(n.c) >= 4
                   and (left(regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g'), greatest(length(n.c) - 2, 3)) = left(n.c, greatest(length(n.c) - 2, 3))
                        or similarity(regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g'), n.c) >= 0.5)
                 order by sim desc limit 12) r)
  select case when exists (select 1 from p) then
    (select (case when public.can_see_item_location() then to_jsonb(p) else to_jsonb(p) - 'location' end) - 'archived_at' from p) || jsonb_build_object('images', (select j from imgs), 'kits', (select j from kits), 'related', (select j from related), 'similar', (select j from alike))
    else null end
$$;

create or replace function public.kit_contents(p_kit bigint) returns table (btk text, quantity integer, id uuid, part_number text, manufacturer text, name_sv text, name_en text, image_thumb_url text, stock integer)
language sql stable security invoker set search_path = public, pg_temp as $$
  select ki.btk, ki.quantity, p.id, coalesce(p.part_number, ''), coalesce(p.manufacturer, ''), coalesce(p.name_sv, ''), coalesce(p.name_en, ''), coalesce(p.image_thumb_url, ''), p.stock
  from public.product_kit_items ki left join public.products p on p.btk = ki.btk and p.archived_at is null
  where ki.kit_id = p_kit order by ki.btk limit 300
$$;

-- the writer for the warehouse sync: items, kits and photos in one call. service role (the sync function) or an admin.
create or replace function public.import_webware(p_items jsonb, p_kits jsonb default '[]', p_images jsonb default '[]')
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare r jsonb; k jsonb; it jsonb; kid bigint; pn text; mf text; was boolean; w text; ins int := 0; upd int := 0; skipped int := 0; nk int := 0; ni int := 0;
        main_full text; main_thumb text; loc text;
begin
  if not (auth.uid() is null or public.is_admin()) then raise exception 'admin only' using errcode = '42501'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 5000 then raise exception 'send at most 5000 items per call'; end if;
  if jsonb_typeof(p_kits) <> 'array' or jsonb_array_length(p_kits) > 2000 then raise exception 'send at most 2000 kits per call'; end if;
  if jsonb_typeof(p_images) <> 'array' or jsonb_array_length(p_images) > 20000 then raise exception 'send at most 20000 images per call'; end if;
  for r in select * from jsonb_array_elements(p_items) loop
    mf := left(trim(coalesce(r ->> 'manufacturer', '')), 80);
    pn := left(trim(coalesce(nullif(r ->> 'itemnumber', ''), r ->> 'btk', '')), 60);
    if pn = '' or coalesce(r ->> 'btk', '') = '' then skipped := skipped + 1; continue; end if;
    select i ->> 'full_url', i ->> 'thumb_url' into main_full, main_thumb
      from jsonb_array_elements(p_images) i where i ->> 'btk' = r ->> 'btk' order by (i ->> 'is_main')::boolean desc nulls last, (i ->> 'sort_order')::int nulls last limit 1;
    loc := left(coalesce(nullif(r ->> 'location_code', ''), r ->> 'inventorylocation', ''), 60);
    insert into public.products as p (manufacturer, part_number, btk, name_sv, name_en, alt_numbers, comments, link, image_url, image_thumb_url, stock, location, source)
    values (mf, pn, left(r ->> 'btk', 40), left(coalesce(r ->> 'itemname_sv', ''), 300), left(coalesce(r ->> 'itemname_en', ''), 300),
            left(trim(concat_ws(' ', nullif(r ->> 'itemnumber2', ''), nullif(r ->> 'itemnumber3', ''))), 300), left(coalesce(r ->> 'comments', ''), 1000),
            case when coalesce(r ->> 'link', '') ~* '^https?://' then left(r ->> 'link', 2000) else '' end,
            case when coalesce(main_full, '') ~* '^https://' then left(main_full, 500) else coalesce(nullif(r ->> 'image_full_url', ''), '') end,
            case when coalesce(main_thumb, '') ~* '^https://' then left(main_thumb, 500) else coalesce(nullif(r ->> 'image_thumb_url', ''), '') end,
            case when coalesce(r ->> 'numberofitems', '') ~ '^[0-9]{1,9}$' then (r ->> 'numberofitems')::int end, loc, 'webware')
    on conflict (manufacturer, part_number) do update set
      btk = excluded.btk, name_sv = excluded.name_sv, name_en = excluded.name_en, alt_numbers = excluded.alt_numbers, comments = excluded.comments,
      link = excluded.link, image_url = excluded.image_url, image_thumb_url = excluded.image_thumb_url, stock = excluded.stock, location = excluded.location,
      source = 'webware', archived_at = null, updated_at = now()
    returning (xmax = 0) into was;
    if was then ins := ins + 1; else upd := upd + 1; end if;
    for w in select x from regexp_split_to_table(lower(coalesce(r ->> 'itemname_sv', '') || ' ' || coalesce(r ->> 'itemname_en', '')), '[^a-z0-9åäö]+') x where length(x) between 3 and 40 loop
      insert into public.product_words (word) values (w) on conflict do nothing;
    end loop;
  end loop;
  -- photos: replace the set of every article that came with photos
  delete from public.product_images where btk in (select distinct i ->> 'btk' from jsonb_array_elements(p_images) i);
  insert into public.product_images (btk, full_url, thumb_url, is_main, sort_order)
    select left(i ->> 'btk', 40), left(i ->> 'full_url', 500), case when coalesce(i ->> 'thumb_url', '') ~* '^https://' then left(i ->> 'thumb_url', 500) else '' end,
           coalesce((i ->> 'is_main')::boolean, false), coalesce((i ->> 'sort_order')::int, 0)
    from jsonb_array_elements(p_images) i where coalesce(i ->> 'full_url', '') ~* '^https://' and coalesce(i ->> 'btk', '') <> ''
    on conflict (btk, full_url) do nothing;
  get diagnostics ni = row_count;
  for k in select * from jsonb_array_elements(p_kits) loop
    if coalesce(k ->> 'id', '') = '' or coalesce(k ->> 'name', '') = '' then continue; end if;
    insert into public.product_kits (source_id, kitnumber, name) values (left(k ->> 'id', 60), left(coalesce(k ->> 'kitnumber', ''), 60), left(k ->> 'name', 200))
      on conflict (source_id) do update set kitnumber = excluded.kitnumber, name = excluded.name returning id into kid;
    delete from public.product_kit_items where kit_id = kid;
    for it in select * from jsonb_array_elements(coalesce(k -> 'items', '[]'::jsonb)) loop
      insert into public.product_kit_items (kit_id, btk, quantity) values (kid, left(it ->> 'btk', 40), least(greatest(coalesce((it ->> 'quantity')::int, 1), 1), 100000))
        on conflict (kit_id, btk) do update set quantity = excluded.quantity;
    end loop;
    nk := nk + 1;
  end loop;
  perform public.audit_append('import', 'products', null, jsonb_build_object('source', 'webware', 'inserted', ins, 'updated', upd, 'skipped', skipped, 'kits', nk, 'images', ni));
  return jsonb_build_object('inserted', ins, 'updated', upd, 'skipped', skipped, 'kits', nk, 'images', ni);
end $$;
revoke all on function public.import_webware(jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.import_webware(jsonb, jsonb, jsonb) to authenticated, service_role;
revoke all on function public.product_detail(uuid), public.kit_contents(bigint) from public, anon;
grant execute on function public.product_detail(uuid), public.kit_contents(bigint), public.search_products(text, int) to authenticated;
grant select on public.products to service_role;

-- where "Skicka till lagret" sends parts orders (set by an administrator in the app: Admin > Inställningar)
insert into public.settings (key, value) values ('stock_email', '""') on conflict (key) do nothing;


-- browse the catalogue without a search word: filter by manufacturer, shelf area, stock, photo and a word (a machine's name/number, say), and sort
create or replace function public.product_facets() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when not public.is_staff() then null else jsonb_build_object(
    'total', (select count(*) from public.products where archived_at is null),
    'manufacturers', coalesce((select jsonb_agg(jsonb_build_object('name', m, 'n', c) order by c desc, m)
                                 from (select manufacturer m, count(*) c from public.products where archived_at is null and manufacturer <> '' group by 1) x), '[]'::jsonb),
    'locations', case when public.can_see_item_location() then coalesce((select jsonb_agg(jsonb_build_object('name', l, 'n', c) order by l)
                             from (select upper(substring(location from '^[A-Za-z]+')) l, count(*) c from public.products
                                    where archived_at is null and substring(coalesce(location, '') from '^[A-Za-z]+') is not null group by 1) y), '[]'::jsonb) else '[]'::jsonb end) end
$$;

create or replace function public.browse_products(p_manufacturer text default '', p_location text default '', p_stock text default '', p_image boolean default false,
                                                  p_text text default '', p_sort text default 'number', p_limit int default 60, p_offset int default 0)
returns table (id uuid, manufacturer text, part_number text, name_sv text, name_en text, alt_numbers text, link text, btk text, image_thumb_url text, stock integer, location text, total bigint)
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select p.id, p.manufacturer, p.part_number, p.name_sv, p.name_en, p.alt_numbers, p.link, p.btk, p.image_thumb_url, p.stock, case when public.can_see_item_location() then p.location else '' end, count(*) over ()
  from public.products p
  where public.is_staff() and p.archived_at is null
    and (coalesce(p_manufacturer, '') = '' or p.manufacturer = p_manufacturer)
    and (coalesce(p_location, '') = '' or not public.can_see_item_location() or upper(coalesce(p.location, '')) like upper(left(p_location, 10)) || '%')
    and (coalesce(p_stock, '') = '' or (p_stock = 'in' and coalesce(p.stock, 0) > 0) or (p_stock = 'out' and coalesce(p.stock, 0) <= 0))
    and (not coalesce(p_image, false) or coalesce(p.image_thumb_url, '') <> '')
    and (coalesce(trim(p_text), '') = '' or position(lower(trim(p_text)) in lower(p.part_number || ' ' || p.name_sv || ' ' || p.name_en || ' ' || p.alt_numbers || ' ' || p.comments || ' ' || p.btk)) > 0)
  order by case when p_sort = 'name' then lower(coalesce(nullif(p.name_sv, ''), p.name_en)) end,
           case when p_sort = 'manufacturer' then lower(p.manufacturer) end,
           case when p_sort = 'location' and public.can_see_item_location() then upper(coalesce(p.location, '')) end,
           case when p_sort = 'stock' then p.stock end desc nulls last,
           lower(p.part_number), p.id
  limit least(greatest(coalesce(p_limit, 60), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
$$;
revoke all on function public.product_facets(), public.browse_products(text, text, text, boolean, text, text, int, int) from public, anon;
grant execute on function public.product_facets(), public.browse_products(text, text, text, boolean, text, text, int, int) to authenticated;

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


-- Performance for a handful of people using the app at the same time. Safe to run more than once.
-- The history of one booking (and any other "what happened to this row") looked through the whole audit log; now it is an index lookup.
create index if not exists audit_log_entity_idx on public.audit_log (entity, entity_id, id desc);
-- the calendar and machine pages ask for "not cancelled, ends later than now": a partial index keeps that small as old bookings pile up
create index if not exists calendar_events_live_idx on public.calendar_events (ends_at) where cancelled_at is null;
-- messages: the unread counter and the thread list
create index if not exists messages_recipient_unread_idx on public.messages (recipient_id, id desc);
analyze public.audit_log; analyze public.calendar_events;

-- ======================= live-items.sql =======================
-- Equipment you can rent on its own (DPV-H, flow meter), models with options (a weigh cell or not, "add a DPV-H"), bookings that cover several
-- machines at once, and manufacturers that are not shown in the catalogue. Safe to run more than once. Run AFTER live-catalog.sql and live-privacy.sql.

-- ---- manufacturers the catalogue does not show (an administrator edits the list under Admin > Inställningar) ----------------------------------
insert into public.settings (key, value) values
  ('hidden_manufacturers', '["nycander","mapei","brutus","weber","cementa","heidelberg","kraft tool","ecobeton"]'::jsonb)
on conflict (key) do nothing;

-- a name starts with one of the listed words (case does not matter): "Heidelberg" hides "Heidelberg Materials", "kraft tool" hides "KRAFT TOOLS"
create or replace function public.manufacturer_hidden(m text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return exists (
    select 1 from public.settings s, jsonb_array_elements_text(case when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end) h
    where s.key = 'hidden_manufacturers' and btrim(h) <> '' and lower(coalesce(m, '')) like lower(btrim(h)) || '%');
end $$;
revoke all on function public.manufacturer_hidden(text) from public, anon;
grant execute on function public.manufacturer_hidden(text) to authenticated;

-- ---- models: a category (machine or equipment) and options ------------------------------------------------------------------------------
alter table public.machine_models add column if not exists category text not null default 'maskin';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'machine_models_category_chk') then
    alter table public.machine_models add constraint machine_models_category_chk check (category in ('maskin', 'utrustning'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'machine_models_notes_len_chk') then null; end if;
end $$;
-- options: [{"kind":"item","label":"DPV-H dataloggare","model":"DPV-H"}]  = can be booked together with another model's unit
--          [{"kind":"choice","label":"Vågcell","choices":["Med vågcell","Utan vågcell"],"default":"Med vågcell"}]  = one of several, kept on the booking
alter table public.machine_models add column if not exists options jsonb not null default '[]'::jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'machine_models_options_chk') then
    alter table public.machine_models add constraint machine_models_options_chk check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) <= 10 and length(options::text) <= 2000);
  end if;
end $$;

-- ---- bookings: several machines in one booking, and the chosen options ---------------------------------------------------------------------
alter table public.calendar_events add column if not exists group_id uuid;
alter table public.calendar_events add column if not exists options text[] not null default '{}';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'calendar_events_options_chk') then
    alter table public.calendar_events add constraint calendar_events_options_chk check (cardinality(options) <= 10);
  end if;
end $$;
create index if not exists calendar_events_group_idx on public.calendar_events (group_id) where group_id is not null;
grant update (options) on public.calendar_events to authenticated;

-- ---- catalogue functions: hidden manufacturers are left out, and only an administrator gets the warehouse link ----------------------------------
create or replace function public.search_products(q text, lim int default 40)
returns table (id uuid, manufacturer text, part_number text, name_sv text, name_en text, alt_numbers text, link text, score real, exact boolean, btk text, image_thumb_url text, stock integer, location text)
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  with s as (select lower(trim(q)) as q, regexp_replace(lower(trim(q)), '[^a-z0-9åäö]', '', 'g') as c),
  hits as (
    select p.*,
      (length(s.c) >= 3 and (regexp_replace(lower(p.part_number), '[^a-z0-9]', '', 'g') = s.c
         or regexp_replace(lower(p.part_number || p.alt_numbers || p.btk), '[^a-z0-9]', '', 'g') like '%' || s.c || '%')) as part_hit,
      (s.q <> '' and not exists (select 1 from regexp_split_to_table(s.q, '[^a-z0-9åäö]+') w
           where w <> '' and lower(p.part_number || ' ' || p.name_sv || ' ' || p.name_en || ' ' || p.alt_numbers || ' ' || p.manufacturer || ' ' || p.btk) not like '%' || w || '%')) as word_hit,
      greatest(similarity(lower(p.part_number), s.q), similarity(lower(p.name_sv), s.q), similarity(lower(p.name_en), s.q)) as sim
    from public.products p, s where public.is_staff() and p.archived_at is null and not public.manufacturer_hidden(p.manufacturer) and s.q <> ''
  )
  select h.id, h.manufacturer, h.part_number, h.name_sv, h.name_en, h.alt_numbers, case when public.is_admin() then h.link else '' end,
         case when h.part_hit then 2 else h.sim + case when h.word_hit then 1 else 0 end end::real as score,
         (h.part_hit or h.word_hit) as exact, h.btk, h.image_thumb_url, h.stock, case when public.can_see_item_location() then h.location else '' end
  from hits h
  where h.part_hit or h.word_hit or h.sim >= 0.25
  order by (h.part_hit or h.word_hit) desc, 8 desc
  limit least(greatest(lim, 1), 200)
$$;

create or replace function public.product_detail(p_id uuid) returns jsonb
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  with p as (select * from public.products where public.is_staff() and id = p_id and archived_at is null and not public.manufacturer_hidden(manufacturer)),
  n as (select regexp_replace(lower(p.part_number), '[^a-z0-9]', '', 'g') as c from p),
  imgs as (select coalesce(jsonb_agg(jsonb_build_object('full', i.full_url, 'thumb', i.thumb_url, 'main', i.is_main) order by i.is_main desc, i.sort_order, i.id), '[]'::jsonb) j
           from p join public.product_images i on i.btk = p.btk and p.btk <> ''),
  kits as (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'kitnumber', k.kitnumber, 'name', k.name, 'quantity', ki.quantity,
                    'size', (select count(*) from public.product_kit_items x where x.kit_id = k.id)) order by k.name), '[]'::jsonb) j
           from p join public.product_kit_items ki on ki.btk = p.btk and p.btk <> '' join public.product_kits k on k.id = ki.kit_id),
  related as (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'part_number', r.part_number, 'manufacturer', r.manufacturer, 'name', coalesce(nullif(r.name_sv, ''), r.name_en),
                    'btk', r.btk, 'thumb', r.image_thumb_url, 'stock', r.stock,
                    'why', case when regexp_replace(lower(r.part_number), '[^a-z0-9]', '', 'g') = n.c then 'samma nummer' else 'alternativt nummer' end)), '[]'::jsonb) j
           from (select x.* from public.products x, p, n where x.archived_at is null and not public.manufacturer_hidden(x.manufacturer) and x.id <> p.id and length(n.c) >= 3
                   and (regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g') = n.c
                        or regexp_replace(lower(x.alt_numbers), '[^a-z0-9]', '', 'g') like '%' || n.c || '%'
                        or (p.alt_numbers <> '' and regexp_replace(lower(p.alt_numbers), '[^a-z0-9]', '', 'g') like '%' || regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g') || '%'
                            and length(x.part_number) >= 4))
                 limit 12) r, n),
  alike as (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'part_number', r.part_number, 'manufacturer', r.manufacturer, 'name', coalesce(nullif(r.name_sv, ''), r.name_en),
                    'thumb', r.image_thumb_url, 'stock', r.stock) order by r.sim desc), '[]'::jsonb) j
           from (select x.*, similarity(regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g'), n.c) as sim
                 from public.products x, p, n
                 where x.archived_at is null and not public.manufacturer_hidden(x.manufacturer) and x.id <> p.id and length(n.c) >= 4
                   and (left(regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g'), greatest(length(n.c) - 2, 3)) = left(n.c, greatest(length(n.c) - 2, 3))
                        or similarity(regexp_replace(lower(x.part_number), '[^a-z0-9]', '', 'g'), n.c) >= 0.5)
                 order by sim desc limit 12) r)
  select case when exists (select 1 from p) then
    (select (case when public.can_see_item_location() then to_jsonb(p) else to_jsonb(p) - 'location' end) - 'archived_at' - (case when public.is_admin() then '' else 'link' end) from p) || jsonb_build_object('images', (select j from imgs), 'kits', (select j from kits), 'related', (select j from related), 'similar', (select j from alike))
    else null end
$$;

create or replace function public.kit_contents(p_kit bigint) returns table (btk text, quantity integer, id uuid, part_number text, manufacturer text, name_sv text, name_en text, image_thumb_url text, stock integer)
language sql stable security invoker set search_path = public, pg_temp as $$
  select ki.btk, ki.quantity, p.id, coalesce(p.part_number, ''), coalesce(p.manufacturer, ''), coalesce(p.name_sv, ''), coalesce(p.name_en, ''), coalesce(p.image_thumb_url, ''), p.stock
  from public.product_kit_items ki left join public.products p on p.btk = ki.btk and p.archived_at is null and not public.manufacturer_hidden(p.manufacturer)
  where ki.kit_id = p_kit order by ki.btk limit 300
$$;

create or replace function public.product_facets() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when not public.is_staff() then null else jsonb_build_object(
    'total', (select count(*) from public.products where archived_at is null and not public.manufacturer_hidden(manufacturer)),
    'manufacturers', coalesce((select jsonb_agg(jsonb_build_object('name', m, 'n', c) order by c desc, m)
                                 from (select manufacturer m, count(*) c from public.products where archived_at is null and not public.manufacturer_hidden(manufacturer) and manufacturer <> '' group by 1) x), '[]'::jsonb),
    'locations', case when public.can_see_item_location() then coalesce((select jsonb_agg(jsonb_build_object('name', l, 'n', c) order by l)
                             from (select upper(substring(location from '^[A-Za-z]+')) l, count(*) c from public.products
                                    where archived_at is null and not public.manufacturer_hidden(manufacturer) and substring(coalesce(location, '') from '^[A-Za-z]+') is not null group by 1) y), '[]'::jsonb) else '[]'::jsonb end) end
$$;

create or replace function public.browse_products(p_manufacturer text default '', p_location text default '', p_stock text default '', p_image boolean default false,
                                                  p_text text default '', p_sort text default 'number', p_limit int default 60, p_offset int default 0)
returns table (id uuid, manufacturer text, part_number text, name_sv text, name_en text, alt_numbers text, link text, btk text, image_thumb_url text, stock integer, location text, total bigint)
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select p.id, p.manufacturer, p.part_number, p.name_sv, p.name_en, p.alt_numbers, case when public.is_admin() then p.link else '' end, p.btk, p.image_thumb_url, p.stock, case when public.can_see_item_location() then p.location else '' end, count(*) over ()
  from public.products p
  where public.is_staff() and p.archived_at is null and not public.manufacturer_hidden(p.manufacturer)
    and (coalesce(p_manufacturer, '') = '' or p.manufacturer = p_manufacturer)
    and (coalesce(p_location, '') = '' or not public.can_see_item_location() or upper(coalesce(p.location, '')) like upper(left(p_location, 10)) || '%')
    and (coalesce(p_stock, '') = '' or (p_stock = 'in' and coalesce(p.stock, 0) > 0) or (p_stock = 'out' and coalesce(p.stock, 0) <= 0))
    and (not coalesce(p_image, false) or coalesce(p.image_thumb_url, '') <> '')
    and (coalesce(trim(p_text), '') = '' or position(lower(trim(p_text)) in lower(p.part_number || ' ' || p.name_sv || ' ' || p.name_en || ' ' || p.alt_numbers || ' ' || p.comments || ' ' || p.btk)) > 0)
  order by case when p_sort = 'name' then lower(coalesce(nullif(p.name_sv, ''), p.name_en)) end,
           case when p_sort = 'manufacturer' then lower(p.manufacturer) end,
           case when p_sort = 'location' and public.can_see_item_location() then upper(coalesce(p.location, '')) end,
           case when p_sort = 'stock' then p.stock end desc nulls last,
           lower(p.part_number), p.id
  limit least(greatest(coalesce(p_limit, 60), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
$$;

-- ---- the new equipment and models ------------------------------------------------------------------------------------------------------------
insert into public.machine_models (code, name, manufacturer, category, notes, options) values
  ('DPV-H', 'DPV-H dataloggare', 'JEAN LUTZ', 'utrustning',
   'Display och enkel styrning av flöde, tryck och volym. Dataregistrering/loggning via USB, trådlös koppling (Bluetooth) möjlig med en Dialog. Tillverkas av Jean Lutz, säljs av Häny.', '[]'::jsonb),
  ('FM-H', 'Flödesmätare Häny', 'HÄNY', 'utrustning',
   'Flödesmätare till Häny-pumparna (IC), modell FLOW 38 (DN25 / PN100, Rp 1-anslutningar, display). Manualen finns under dokument. 3D-modell finns på maskinsidan.', '[]'::jsonb),
  ('ST5OV', 'ST-5 OV', 'AHLM', 'maskin',
   'Säcktömmare med transportskruv för dammfri hantering av torrbruk och pulver (AHLM), med omrörare (OV). Kapacitet 200-400 kg/min, behållare ca 2,5 ton torrpulver, skruvmotor 2,2 kW, vikt 450 kg, mått 1 980 x 3 050 x 1 450 mm. Tillval: vibrator (0,16 kW), flödesmätare för vatten. Kan hyras med eller utan vågcell.',
   '[{"kind":"choice","label":"Vågcell","choices":["Med vågcell","Utan vågcell"],"default":"Med vågcell"}]'::jsonb)
on conflict (code) do update set name = excluded.name, manufacturer = excluded.manufacturer, category = excluded.category,
  notes = case when public.machine_models.notes = '' then excluded.notes else public.machine_models.notes end,
  options = case when public.machine_models.options = '[]'::jsonb then excluded.options else public.machine_models.options end;

-- the Häny pumps can be booked together with the data logger and the flow meter (specifications: Häny's own table of the manual pumps)
update public.machine_models set options = '[{"kind":"item","label":"DPV-H dataloggare","model":"DPV-H"},{"kind":"item","label":"Flödesmätare Häny","model":"FM-H"}]'::jsonb
 where code in ('IC310', 'IC311', 'IC325', 'IC650712') and options = '[]'::jsonb;
update public.machine_models set notes = case code
  when 'IC310' then 'Injekteringspump ZMP 610. Max flöde 1,5 m³/h, max tryck 100 bar, 9,1 kW. Blandare/omrörare 100/150 l.'
  when 'IC311' then 'Injekteringspump ZMP 611. Max flöde 2,0 m³/h, max tryck 75 bar, 9,1 kW. Blandare/omrörare 100/150 l. Ser ut som IC310 men har en annan kolv och texten 311 (enligt Hänys tabell: mer flöde, lägre maxtryck än IC310).'
  when 'IC325' then 'Injekteringspump ZMP 625, två kolvpumpar (jämnare flöde). Max flöde 2,0 m³/h, max tryck 100 bar, 9,1 kW. Blandare/omrörare 100/150 l. Kan kombineras med en modul för PU-injektering.'
  when 'IC650712' then 'IC 650/712, injekteringspump ZMP 712. Max flöde 4,9 m³/h, max tryck 88 bar, 17,5 kW. Blandare/omrörare 300/350 l.'
  else notes end
 where code in ('IC310', 'IC311', 'IC325', 'IC650712') and notes = '';

-- one unit each of the equipment and the ST-5 (DPV-H and the flow meter: one in stock), in the first workshop
insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, x.code, 1, x.code || '-1', ''
from (select id from public.workshops order by created_at limit 1) w, (values ('DPV-H'), ('FM-H'), ('ST5OV')) x(code)
on conflict (number) do nothing;

-- the flow meter's manual is the one that is already in the site (shared with the IC models)
insert into public.model_documents (code, model_code, path, title, position)
select 'FMH-FLODE', 'FM-H', 'manuals/IC-FLODESMATARE', 'Flödesmätare', 1
where exists (select 1 from public.machine_models where code = 'FM-H')
on conflict (code) do nothing;

-- ---- nobody but an administrator gets the link to the warehouse app (Visma) ------------------------------------------------------------------------
revoke select (link) on public.products from authenticated;

-- the flow meter is the Häny FLOW 38: say so in the notes (only where they still have the old text)
update public.machine_models set notes = 'Flödesmätare till Häny-pumparna (IC), modell FLOW 38 (DN25 / PN100, Rp 1-anslutningar, display). Manualen finns under dokument. 3D-modell finns på maskinsidan.' where code = 'FM-H' and notes = 'Flödesmätare till Häny-pumparna (IC). Manualen finns under dokument.';

-- the Marini MR C 30 (we are dealers): a unit type with one unit, so that its page can show the 3D model
insert into public.machine_models (code, name, manufacturer, category, notes, options) values
  ('MRC30', 'MR C 30', 'MARINI', 'maskin',
   'Borrigg på larvband från Marini (vi är återförsäljare). 3D-modell finns på maskinsidan: vrid, flytta och gå runt i den, med hög kvalitet på begäran.', '[]'::jsonb)
on conflict (code) do nothing;
insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, 'MRC30', 1, 'MRC30-1', ''
from (select id from public.workshops order by created_at limit 1) w
on conflict (number) do nothing;

-- MASKINPARK - the daily backup (scripts/backup.mjs) reads a few more tables than the mirror did: messages, phone numbers, notification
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

-- ======================= live-messages.sql =======================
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

-- ST-5 VC Vågcell: a piece of equipment that can be rented on its own or booked together with an ST-5 OV. Safe to run more than once.
insert into public.machine_models (code, name, manufacturer, category, notes, options)
values ('ST5VC', 'ST-5 VC Vågcell', 'AHLM', 'utrustning',
  'Vågcell till ST-5 (AHLM): väger behållaren så att uttaget av torrbruk kan följas. Hyrs tillsammans med ST-5 OV (välj "Med ST-5 VC vågcell" när ST-5 bokas) eller på egen hand.', '[]'::jsonb)
on conflict (code) do nothing;

insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, 'ST5VC', 1, 'ST5VC-1', ''
from (select id from public.workshops order by created_at limit 1) w
where not exists (select 1 from public.machines where model_code = 'ST5VC');

-- the ST-5 OV can be booked together with it
update public.machine_models
   set options = options || '[{"kind":"item","label":"ST-5 VC vågcell","model":"ST5VC"}]'::jsonb
 where code = 'ST5OV' and not (options::text like '%ST5VC%');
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

-- ---- live-lockdown.sql ----
-- Security audit 2026-12-19: take the catalogue search away from anon (it already checks is_staff() inside). Idempotent.
revoke execute on function public.search_products(text, int) from public, anon;
grant execute on function public.search_products(text, int) to authenticated;

-- ---- live-docs-flowmeter.sql ----
-- The flow meter (FM-H) has its document listed (FMH-FLODE -> manuals/IC-FLODESMATARE) but no key, so it cannot be opened. The files are the same
-- encrypted files the IC machines already use, so they are opened with the same key: copy it. Idempotent.
insert into public.document_keys (code, key_b64)
select 'FMH-FLODE', k.key_b64 from public.document_keys k where k.code = 'IC310-FLODE'
on conflict (code) do nothing;

-- ---- live-hemh.sql ----
-- TEI HEMH1000-20 (excavator drill mast, 20 ft) as a model one can pick and book, with one unit; the HEMH product sheet (the standard model) as a document.
-- Safe to run more than once. The document's key is added separately (it is not in the repository).
insert into public.machine_models (code, name, manufacturer, category, notes, options)
values ('HEMH-20', 'TEI HEMH1000-20', 'TEI ROCK DRILLS', 'maskin',
  'TEI HEMH1000-20: borrmast för grävmaskin (över 25 ton), komplett utrustad för stagborrning. Slaglängd 6 m (längd 7,2 m). Topphammare TE1000 med T76-nacke för stag T52, T73 och T103 (till exempel Ischebeck TITAN). Vinsch, centraliserare samt klämma och brytare (265 mm). Fäste S60 med bultplatta, lätt att byta mot grävmaskinens eget. Hydraulkraft från grävmaskinens hammarkrets, ingen extra hydraulik. TE1000: flöde 269 l/min, tryck 207 bar, vikt 3 134 kg, dragkraft 53 kN. Stänger och kronor ingår inte.', '[]'::jsonb)
on conflict (code) do nothing;

insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, 'HEMH-20', 1, 'HEMH-20-1', ''
from (select id from public.workshops order by created_at limit 1) w
where not exists (select 1 from public.machines where model_code = 'HEMH-20');

insert into public.model_documents (code, model_code, path, title, position)
select 'HEMH20-PRODUKTBLAD', 'HEMH-20', 'manuals/HEMH-PRODUKTBLAD', 'Produktblad HEMH (standardmodell)', 1
where exists (select 1 from public.machine_models where code = 'HEMH-20')
on conflict (code) do nothing;

-- ---- live-equipment-rules.sql ----
-- What fits what: the Häny data logger (DPV-H) and flow meter (FM-H) only on Häny pumps (manufacturer HÄNY), the ST-5 VC weigh cell only on the ST-5 OV.
-- A Marini rig or the TEI HEMH drill takes no connected equipment. Existing pairs are not touched. Safe to run more than once.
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
  return jsonb_build_object('ok', true, 'equipment', e.number, 'host', h.number, 'was', cur.number);
end $$;
-- HEMH1000-20: the owner's manual as the model's own manual ("Manual"), and the G2B remote control guide as a second document.
-- The decryption keys are NOT in the repository: they are added separately (manual_keys / document_keys). Safe to run more than once.
update public.machine_models set manual_path = 'manuals/HEMH-20', manual_public = false where code = 'HEMH-20';

insert into public.model_documents (code, model_code, path, title, position)
select 'HEMH20-REMOTE', 'HEMH-20', 'manuals/HEMH-REMOTE', 'Fjärrkontroll G2B (snabbguide)', 2
where exists (select 1 from public.machine_models where code = 'HEMH-20')
on conflict (code) do update set path = excluded.path, title = excluded.title, position = excluded.position, archived_at = null;

-- ---- customers (användare / partner) ----
-- ---------------------------------------------------------------------------------------------------------------------
-- CUSTOMERS: användare (role 'user') and partners. The least anyone can have: they see whether machines are available / rented / reserved,
-- ask for a quote or a booking, follow their own bookings, and open the manuals of the machine they have booked.
--
-- HOW THEY ARE KEPT OUT: every policy on every table asks for is_staff() (or the person's own row), so a customer reads NO table at all.
-- Everything they can do goes through the functions below (security definer, each one asks is_customer() and only touches auth.uid()'s rows).
-- Accounts are made by an administrator only (public sign-up stays off); an admin sets role 'user' and, for a partner, the partner flag.
-- A customer never sees who rented or reserved a machine, never a name, a note or a price they were not given.
-- ---------------------------------------------------------------------------------------------------------------------
do $$ begin
  if not exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'app_role' and e.enumlabel = 'user') then
    alter type public.app_role add value 'user';
  end if;
end $$;

alter table public.profiles add column if not exists partner boolean not null default false;
alter table public.machines add column if not exists released_at timestamptz;                 -- the mechanic said: inspected, back in the park
alter table public.machines add column if not exists buffer_days integer check (buffer_days is null or buffer_days between 0 and 30);   -- null = the setting
alter table public.calendar_events add column if not exists open_ended boolean not null default false;      -- "tillsvidare": rented until further notice

insert into public.settings (key, value) values
  ('inspection_buffer_days', '3'),            -- working days a machine stays "reserved" after a rental, while the mechanics look at it
  ('customer_full_removal', 'false'),         -- true: deleting an account also deletes the person's old requests (default: they stay, anonymised, for the books)
  ('customer_assistant_limit', '5'),          -- assistant questions per day: användare
  ('partner_assistant_limit', '10'),          -- ... and partner
  ('request_sms', 'false')                    -- text message to administrators when a request comes in (they must also have saved a number)
on conflict (key) do nothing;

create or replace function public.is_customer() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select p.active and p.role::text = 'user' from public.profiles p where p.id = auth.uid()), false)
$$;
create or replace function public.is_partner() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select p.active and p.role::text = 'user' and p.partner from public.profiles p where p.id = auth.uid()), false)
$$;
revoke all on function public.is_customer(), public.is_partner() from public, anon;
grant execute on function public.is_customer(), public.is_partner() to authenticated, service_role;

create or replace function public.add_working_days(p_from date, p_days integer) returns date
language plpgsql immutable set search_path = public, pg_temp as $$
declare d date := p_from; n integer := 0;
begin
  while n < greatest(coalesce(p_days, 0), 0) loop
    d := d + 1;
    if extract(isodow from d) < 6 then n := n + 1; end if;          -- Saturday and Sunday do not count (public holidays are not known)
  end loop;
  return d;
end $$;
revoke all on function public.add_working_days(date, integer) from public, anon, authenticated;          -- only the functions below use it (they run as their owner)

-- ---- tables (no grants to anyone: only the functions below read and write them) ------------------------------------------
create table if not exists public.booking_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete set null,
  machine_id uuid references public.machines (id),
  model_code text references public.machine_models (code),
  kind text not null check (kind in ('quote', 'book')),
  rent_type text not null check (rent_type in ('dag', 'vecka', 'tillsvidare')),
  start_date date not null,
  end_date date,
  location text not null default '' check (char_length(location) <= 200),
  details text not null default '' check (char_length(details) <= 2000),
  contact_name text not null default '' check (char_length(contact_name) <= 80),
  contact_phone text not null default '' check (contact_phone = '' or contact_phone ~ '^\+?[0-9][0-9 ()-]{6,18}$'),
  contact_email text not null default '' check (char_length(contact_email) <= 254),
  company text not null default '' check (char_length(company) <= 80),
  preferred text not null default 'email' check (preferred in ('email', 'phone')),
  consent_at timestamptz,
  status text not null default 'ny' check (status in ('ny', 'godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll', 'avslutad', 'avvisad', 'avbruten')),
  event_id uuid references public.calendar_events (id),
  staff_note text not null default '' check (char_length(staff_note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (machine_id is not null or model_code is not null),
  check (rent_type = 'tillsvidare' or end_date is not null),
  check (end_date is null or end_date >= start_date)
);
create index if not exists booking_requests_user_idx on public.booking_requests (user_id, created_at desc);
create index if not exists booking_requests_machine_idx on public.booking_requests (machine_id, status);
create index if not exists booking_requests_open_idx on public.booking_requests (status) where status in ('ny', 'godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll');

create table if not exists public.customer_info (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  phone text not null default '' check (phone = '' or phone ~ '^\+?[0-9][0-9 ()-]{6,18}$'),
  company text not null default '' check (char_length(company) <= 80),
  email_optin boolean not null default true,
  sms_optin boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.customer_notices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (char_length(kind) <= 30),
  title text not null check (char_length(title) <= 120),
  body text not null default '' check (char_length(body) <= 600),
  link text not null default '' check (char_length(link) <= 120),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  expires_at timestamptz not null default now() + interval '14 days',           -- they do not linger: gone after two weeks, or when dismissed
  dedupe text
);
create unique index if not exists customer_notices_dedupe_idx on public.customer_notices (user_id, dedupe) where dedupe is not null;
create index if not exists customer_notices_user_idx on public.customer_notices (user_id, created_at desc);

create table if not exists public.machine_watches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  machine_id uuid not null references public.machines (id),
  any_of_model boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, machine_id, any_of_model)
);

create table if not exists public.customer_outbox (
  id bigserial primary key,
  to_user uuid references public.profiles (id) on delete cascade,
  to_admins boolean not null default false,
  subject text not null check (char_length(subject) <= 200),
  body text not null check (char_length(body) <= 4000),
  sms text not null default '' check (char_length(sms) <= 320),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  tries integer not null default 0,
  check (to_user is not null or to_admins)
);
create index if not exists customer_outbox_pending_idx on public.customer_outbox (id) where sent_at is null;

create table if not exists public.customer_state_memo (
  machine_id uuid primary key references public.machines (id) on delete cascade,
  state text not null,
  updated_at timestamptz not null default now()
);

alter table public.booking_requests enable row level security;
alter table public.customer_info enable row level security;
alter table public.customer_notices enable row level security;
alter table public.machine_watches enable row level security;
alter table public.customer_outbox enable row level security;
alter table public.customer_state_memo enable row level security;
revoke all on public.booking_requests, public.customer_info, public.customer_notices, public.machine_watches, public.customer_outbox, public.customer_state_memo from public, anon, authenticated;
grant select, insert, update, delete on public.customer_outbox, public.customer_state_memo, public.customer_notices to service_role;
grant select on public.booking_requests, public.customer_info, public.machine_watches to service_role;
grant usage, select on sequence public.customer_outbox_id_seq to service_role;

-- ---- what state a machine is in, as a customer may see it --------------------------------------------------------------------
-- state: ledig | uthyrd | reserverad. why (for reserverad): bokad | transport | kontroll | service. Never who, never a note.
create or replace function public.customer_state(p_machine uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t timestamptz := now(); av jsonb; m public.machines; last_end timestamptz; buf integer; ev record; nxt timestamptz;
begin
  select * into m from public.machines where id = p_machine and archived_at is null;
  if not found then return null; end if;
  av := public.machine_availability(p_machine);
  select min(starts_at) into nxt from public.calendar_events
   where machine_id = p_machine and cancelled_at is null and kind in ('rental', 'service', 'reserved') and starts_at > t;
  if av ->> 'state' = 'uthyrd' then
    select bool_or(open_ended) as is_open into ev from public.calendar_events
     where machine_id = p_machine and cancelled_at is null and kind = 'rental' and starts_at <= t and ends_at > t;
    return jsonb_build_object('state', 'uthyrd', 'why', null, 'until', case when coalesce(ev.is_open, false) then null else av ->> 'until' end, 'open', coalesce(ev.is_open, false), 'next_start', nxt);
  end if;
  if av ->> 'state' = 'service' then
    return jsonb_build_object('state', 'reserverad', 'why', case when (av ->> 'inspecting') = 'true' then 'kontroll' else 'service' end, 'until', av ->> 'until', 'open', false, 'next_start', nxt);
  end if;
  if exists (select 1 from public.booking_requests where machine_id = p_machine and status in ('kontroll_klar', 'skickad')) then
    return jsonb_build_object('state', 'reserverad', 'why', 'transport', 'until', null, 'open', false, 'next_start', nxt);
  end if;
  select min(ends_at) as e into ev from public.calendar_events
   where machine_id = p_machine and cancelled_at is null and kind = 'reserved' and starts_at <= t and ends_at > t;
  if ev.e is not null then
    return jsonb_build_object('state', 'reserverad', 'why', 'bokad', 'until', ev.e, 'open', false, 'next_start', nxt);
  end if;
  select max(ends_at) into last_end from public.calendar_events where machine_id = p_machine and cancelled_at is null and kind = 'rental' and ends_at <= t;
  if last_end is not null and (m.released_at is null or m.released_at < last_end) then
    buf := coalesce(m.buffer_days, (select nullif(value #>> '{}', '')::integer from public.settings where key = 'inspection_buffer_days'), 3);
    if t < (public.add_working_days(last_end::date, buf) + 1)::timestamptz then
      return jsonb_build_object('state', 'reserverad', 'why', 'kontroll', 'until', public.add_working_days(last_end::date, buf), 'open', false, 'next_start', nxt);
    end if;
  end if;
  return jsonb_build_object('state', 'ledig', 'why', null, 'until', null, 'open', false, 'next_start', nxt);
end $$;
revoke all on function public.customer_state(uuid) from public, anon, authenticated;

-- the whole park, as a customer sees it
create or replace function public.customer_park() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (public.is_customer() or public.is_staff()) then raise exception 'inte behörig' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id, 'number', m.number, 'model_code', m.model_code, 'model_name', mo.name, 'manufacturer', mo.manufacturer, 'category', mo.category,
      'state', public.customer_state(m.id),
      'image', (select i.thumb from public.machine_images i where i.machine_id = m.id and i.is_main limit 1),
      'equipped', coalesce((select jsonb_agg(eo.name order by eo.name) from public.machines e join public.machine_models eo on eo.code = e.model_code where e.host_id = m.id and e.archived_at is null), '[]'::jsonb)
    ) order by m.number)
    from public.machines m join public.machine_models mo on mo.code = m.model_code
   where m.archived_at is null and m.host_id is null), '[]'::jsonb);
end $$;

-- may this customer open that manual / document (a model code or a document code)? Only while a booking of theirs is approved or running
create or replace function public.customer_may_open(p_code text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c text := upper(trim(coalesce(p_code, '')));
begin
  if c = '' or not public.is_customer() then return false; end if;
  return exists (
    select 1 from public.booking_requests r join public.machines m on m.id = r.machine_id
     where r.user_id = auth.uid() and r.status in ('godkand', 'kontroll_klar', 'skickad', 'uthyrd')
       and (m.model_code = c
            or exists (select 1 from public.model_documents d where d.code = c and d.archived_at is null and d.model_code = m.model_code)
            or exists (select 1 from public.machines e where e.host_id = m.id and e.archived_at is null
                        and (e.model_code = c or exists (select 1 from public.model_documents d2 where d2.code = c and d2.archived_at is null and d2.model_code = e.model_code)))));
end $$;
revoke all on function public.customer_may_open(text) from public, anon;
grant execute on function public.customer_may_open(text) to authenticated;

-- one machine: the technical page. Documents, the call details and the like only while a booking of theirs is on.
create or replace function public.customer_machine(p_number text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m record; mine boolean; mystat text;
begin
  if not (public.is_customer() or public.is_staff()) then raise exception 'inte behörig' using errcode = '42501'; end if;
  select ma.id, ma.number, ma.model_code, ma.accessories, mo.name as model_name, mo.manufacturer, mo.notes, mo.category, mo.manual_path
    into m from public.machines ma join public.machine_models mo on mo.code = ma.model_code
   where ma.number = upper(trim(coalesce(p_number, ''))) and ma.archived_at is null;
  if not found then return null; end if;
  select status into mystat from public.booking_requests where machine_id = m.id and user_id = auth.uid() and status in ('godkand', 'kontroll_klar', 'skickad', 'uthyrd') order by created_at desc limit 1;
  mine := mystat is not null;
  return jsonb_build_object(
    'id', m.id, 'number', m.number, 'model_code', m.model_code, 'model_name', m.model_name, 'manufacturer', m.manufacturer, 'category', m.category,
    'notes', m.notes, 'accessories', to_jsonb(m.accessories),
    'state', public.customer_state(m.id),
    'image', (select i.thumb from public.machine_images i where i.machine_id = m.id and i.is_main limit 1),
    'equipped', coalesce((select jsonb_agg(jsonb_build_object('model_code', eo.code, 'name', eo.name) order by eo.name) from public.machines e join public.machine_models eo on eo.code = e.model_code where e.host_id = m.id and e.archived_at is null), '[]'::jsonb),
    'mine', mine, 'my_status', mystat,
    'manual', case when mine and m.manual_path is not null then m.model_code end,
    'documents', case when mine then coalesce((select jsonb_agg(jsonb_build_object('code', d.code, 'title', d.title) order by d.position, d.code) from public.model_documents d
                                                  where d.archived_at is null and (d.model_code = m.model_code or d.model_code in (select e.model_code from public.machines e where e.host_id = m.id and e.archived_at is null))), '[]'::jsonb) else '[]'::jsonb end,
    'equipment_manuals', case when mine then coalesce((select jsonb_agg(jsonb_build_object('model_code', eo.code, 'name', eo.name) order by eo.name) from public.machines e join public.machine_models eo on eo.code = e.model_code
                                                  where e.host_id = m.id and e.archived_at is null and eo.manual_path is not null), '[]'::jsonb) else '[]'::jsonb end,
    'contact', case when mine then public.public_contact() end,
    'watching', (select jsonb_build_object('machine', exists (select 1 from public.machine_watches w where w.user_id = auth.uid() and w.machine_id = m.id and not w.any_of_model),
                                            'model', exists (select 1 from public.machine_watches w where w.user_id = auth.uid() and w.machine_id = m.id and w.any_of_model))),
    'same_model_count', (select count(*) from public.machines x where x.model_code = m.model_code and x.archived_at is null and x.host_id is null));
end $$;

-- the calendar a customer sees: rented / reserved periods, nothing else. After a rental the machine stays reserved for the inspection.
create or replace function public.customer_calendar(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare buf_default integer := coalesce((select nullif(value #>> '{}', '')::integer from public.settings where key = 'inspection_buffer_days'), 3);
begin
  if not (public.is_customer() or public.is_staff()) then raise exception 'inte behörig' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then raise exception 'bad range' using errcode = '22023'; end if;
  return coalesce((select jsonb_agg(x order by x ->> 'starts_at') from (
    select jsonb_build_object('machine_id', m.id, 'number', m.number, 'model_name', mo.name,
             'kind', case when e.kind = 'rental' then 'uthyrd' else 'reserverad' end,
             'why', case e.kind when 'rental' then 'hyrd' when 'service' then 'service' else 'bokad' end,
             'starts_at', e.starts_at, 'ends_at', e.ends_at, 'open', e.open_ended) as x
      from public.calendar_events e join public.machines m on m.id = e.machine_id join public.machine_models mo on mo.code = m.model_code
     where e.cancelled_at is null and m.archived_at is null and m.host_id is null and e.starts_at < p_to and e.ends_at > p_from
    union all
    select jsonb_build_object('machine_id', m.id, 'number', m.number, 'model_name', mo.name, 'kind', 'reserverad', 'why', 'kontroll',
             'starts_at', e.ends_at, 'ends_at', (public.add_working_days(e.ends_at::date, coalesce(m.buffer_days, buf_default)) + 1)::timestamptz, 'open', false)
      from public.calendar_events e join public.machines m on m.id = e.machine_id join public.machine_models mo on mo.code = m.model_code
     where e.kind = 'rental' and e.cancelled_at is null and not e.open_ended and m.archived_at is null and m.host_id is null
       and (m.released_at is null or m.released_at < e.ends_at)
       and e.ends_at < p_to and (public.add_working_days(e.ends_at::date, coalesce(m.buffer_days, buf_default)) + 1)::timestamptz > p_from
  ) s), '[]'::jsonb);
end $$;

-- ---- a request for a quote or a booking -------------------------------------------------------------------------------------
create or replace function public.create_booking_request(
  p_machine uuid, p_kind text, p_rent_type text, p_start date, p_end date, p_location text, p_details text,
  p_name text, p_company text, p_phone text, p_email text, p_preferred text, p_consent boolean)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); rid uuid; m record; ph text := trim(coalesce(p_phone, '')); em text := lower(trim(coalesce(p_email, ''))); nm text := left(trim(coalesce(p_name, '')), 80);
        who text; txt text;
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  if not coalesce(p_consent, false) then raise exception 'Du måste godkänna att vi sparar uppgifterna för att kunna behandla förfrågan.' using errcode = '22023'; end if;
  if p_kind not in ('quote', 'book') or p_rent_type not in ('dag', 'vecka', 'tillsvidare') then raise exception 'ogiltig förfrågan' using errcode = '22023'; end if;
  if p_start is null or p_start < current_date - 1 or p_start > current_date + 730 then raise exception 'Startdatumet måste vara från och med i dag.' using errcode = '22023'; end if;
  if p_rent_type <> 'tillsvidare' and (p_end is null or p_end < p_start or p_end > p_start + 800) then raise exception 'Slutdatumet måste vara efter startdatumet.' using errcode = '22023'; end if;
  if ph <> '' and ph !~ '^\+?[0-9][0-9 ()-]{6,18}$' then raise exception 'Mobilnumret ser inte rätt ut (ange gärna landskod, t.ex. +46).' using errcode = '22023'; end if;
  if em <> '' and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-postadressen ser inte rätt ut.' using errcode = '22023'; end if;
  if em = '' then select lower(email) into em from public.profiles where id = uid; end if;
  if ph = '' and coalesce(p_preferred, 'email') = 'phone' then raise exception 'Ange ett nummer om vi ska ringa dig.' using errcode = '22023'; end if;
  if (select count(*) from public.booking_requests where user_id = uid and created_at > now() - interval '1 hour') >= 8 then raise exception 'Du har skickat många förfrågningar nyligen. Vänta en stund.' using errcode = 'P0001'; end if;
  select ma.id, ma.number, ma.model_code, mo.name as model_name, mo.category into m from public.machines ma join public.machine_models mo on mo.code = ma.model_code where ma.id = p_machine and ma.archived_at is null;
  if not found then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  insert into public.booking_requests (user_id, machine_id, model_code, kind, rent_type, start_date, end_date, location, details, contact_name, contact_phone, contact_email, company, preferred, consent_at)
  values (uid, m.id, m.model_code, p_kind, p_rent_type, p_start, case when p_rent_type = 'tillsvidare' then null else p_end end, left(trim(coalesce(p_location, '')), 200), left(trim(coalesce(p_details, '')), 2000),
          nm, ph, left(em, 254), left(trim(coalesce(p_company, '')), 80), case when p_preferred = 'phone' then 'phone' else 'email' end, now())
  returning booking_requests.id into rid;
  insert into public.customer_info (user_id, phone, company) values (uid, ph, left(trim(coalesce(p_company, '')), 80))
  on conflict (user_id) do update set phone = case when public.customer_info.phone = '' then excluded.phone else public.customer_info.phone end,
                                      company = case when public.customer_info.company = '' then excluded.company else public.customer_info.company end, updated_at = now();
  who := coalesce(nullif(nm, ''), em);
  txt := format(E'%s från %s%s\n\nMaskin: %s (%s)\nTyp: %s\nFrån: %s%s\nPlats: %s\nKontakt: %s%s\nFöredragen kontakt: %s\n\n%s\n\nÖppna appen: Maskinpark > Förfrågningar.',
         case when p_kind = 'book' then 'Bokningsförfrågan' else 'Begäran om offert' end, who, case when coalesce(p_company, '') <> '' then ' (' || trim(p_company) || ')' else '' end,
         m.number, m.model_name, p_rent_type, p_start, case when p_rent_type = 'tillsvidare' then ' tillsvidare' else ' till ' || p_end end,
         coalesce(nullif(trim(p_location), ''), '-'), coalesce(nullif(em, ''), '-'), case when ph <> '' then ', ' || ph else '' end,
         case when p_preferred = 'phone' then 'telefon' else 'e-post' end, coalesce(nullif(trim(p_details), ''), '(inget meddelande)'));
  insert into public.customer_outbox (to_admins, subject, body, sms)
  values (true, case when p_kind = 'book' then 'Ny bokningsförfrågan: ' else 'Ny offertförfrågan: ' end || m.number || ' (' || who || ')', txt,
          left(case when p_kind = 'book' then 'Bokningsförfrågan ' else 'Offertförfrågan ' end || m.number || ' från ' || who || case when ph <> '' then ', ' || ph else '' end, 300));
  perform public.audit_append('request.created', 'booking_requests', rid::text, jsonb_build_object('machine', m.number, 'kind', p_kind, 'rent_type', p_rent_type));
  return rid;
end $$;

create or replace function public.my_requests() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'rent_type', r.rent_type, 'start_date', r.start_date, 'end_date', r.end_date, 'status', r.status,
            'machine_number', m.number, 'model_name', mo.name, 'created_at', r.created_at, 'updated_at', r.updated_at) order by r.created_at desc)
     from public.booking_requests r left join public.machines m on m.id = r.machine_id left join public.machine_models mo on mo.code = r.model_code where r.user_id = auth.uid()), '[]'::jsonb);
end $$;

create or replace function public.cancel_my_request(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.booking_requests;
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select * into r from public.booking_requests where id = p_id and user_id = auth.uid() for update;
  if not found then raise exception 'Förfrågan finns inte.' using errcode = 'P0002'; end if;
  if r.status not in ('ny', 'godkand') then raise exception 'Den här bokningen går inte att avboka själv - ring oss.' using errcode = 'P0001'; end if;
  update public.booking_requests set status = 'avbruten', updated_at = now() where id = p_id;
  if r.event_id is not null then update public.calendar_events set cancelled_at = now() where id = r.event_id and cancelled_at is null; end if;
  insert into public.customer_outbox (to_admins, subject, body, sms)
  values (true, 'Förfrågan avbruten av kunden', 'En kund har avbrutit sin förfrågan (' || p_id || '). Se Förfrågningar i appen.', 'Kund avbröt en förfrågan');
  perform public.audit_append('request.cancelled', 'booking_requests', p_id::text, '{}'::jsonb);
end $$;

-- ---- notices (they expire), watching a machine, own contact details ---------------------------------------------------------
create or replace function public.my_notices() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  delete from public.customer_notices where user_id = auth.uid() and expires_at <= now();
  return coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'title', n.title, 'body', n.body, 'link', n.link, 'created_at', n.created_at, 'read', n.read_at is not null) order by n.created_at desc)
                     from (select * from public.customer_notices where user_id = auth.uid() order by created_at desc limit 50) n), '[]'::jsonb);
end $$;
create or replace function public.mark_notices_read() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  update public.customer_notices set read_at = now(), expires_at = least(expires_at, now() + interval '3 days') where user_id = auth.uid() and read_at is null;     -- seen: gone in three days
end $$;
create or replace function public.dismiss_notice(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  delete from public.customer_notices where id = p_id and user_id = auth.uid();
end $$;

create or replace function public.watch_machine(p_machine uuid, p_any_of_model boolean default false) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  if not exists (select 1 from public.machines where id = p_machine and archived_at is null) then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  if (select count(*) from public.machine_watches where user_id = auth.uid()) >= 20 then raise exception 'Du bevakar redan många maskiner.' using errcode = 'P0001'; end if;
  insert into public.machine_watches (user_id, machine_id, any_of_model) values (auth.uid(), p_machine, coalesce(p_any_of_model, false)) on conflict do nothing;
end $$;
create or replace function public.unwatch_machine(p_machine uuid, p_any_of_model boolean default false) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  delete from public.machine_watches where user_id = auth.uid() and machine_id = p_machine and any_of_model = coalesce(p_any_of_model, false);
end $$;

create or replace function public.my_customer_info() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare ci public.customer_info; p public.profiles;
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select * into p from public.profiles where id = auth.uid();
  select * into ci from public.customer_info where user_id = auth.uid();
  return jsonb_build_object('email', p.email, 'name', p.display_name, 'partner', p.partner, 'phone', coalesce(ci.phone, ''), 'company', coalesce(ci.company, ''),
                            'email_optin', coalesce(ci.email_optin, true), 'sms_optin', coalesce(ci.sms_optin, false));
end $$;
create or replace function public.save_my_customer_info(p_name text, p_phone text, p_company text, p_email_optin boolean, p_sms_optin boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare ph text := trim(coalesce(p_phone, ''));
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  if ph <> '' and ph !~ '^\+?[0-9][0-9 ()-]{6,18}$' then raise exception 'Mobilnumret ser inte rätt ut (ange gärna landskod, t.ex. +46).' using errcode = '22023'; end if;
  update public.profiles set display_name = left(trim(coalesce(p_name, '')), 60) where id = auth.uid();
  insert into public.customer_info (user_id, phone, company, email_optin, sms_optin) values (auth.uid(), ph, left(trim(coalesce(p_company, '')), 80), coalesce(p_email_optin, true), coalesce(p_sms_optin, false) and ph <> '')
  on conflict (user_id) do update set phone = excluded.phone, company = excluded.company, email_optin = excluded.email_optin, sms_optin = excluded.sms_optin, updated_at = now();
end $$;

-- ---- deleting your own account ---------------------------------------------------------------------------------------------------
-- Removes ONLY the caller's own login and personal details. It asks for a sign-in from the last ten minutes (the app asks for the password
-- again), refuses staff, and takes no argument, so there is no way to point it at anybody else. Old requests stay for the accounts, without
-- name, number, e-mail, company, place or message - unless an administrator has switched on customer_full_removal.
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); wipe boolean := coalesce((select (value #>> '{}') = 'true' from public.settings where key = 'customer_full_removal'), false); signed_in bigint; waiting int;
begin
  if uid is null or not public.is_customer() then raise exception 'Bara ett kundkonto kan tas bort här.' using errcode = '42501'; end if;
  -- when the PASSWORD was last typed (the token's "amr" list keeps that time). Not the token's own age ("iat"): every automatic
  -- refresh makes a new token, so whoever got hold of a session would always look newly signed in.
  begin
    select max((a ->> 'timestamp')::numeric)::bigint into signed_in from jsonb_array_elements(auth.jwt() -> 'amr') a where a ->> 'method' = 'password';
  exception when others then signed_in := null; end;
  if signed_in is null or signed_in < extract(epoch from now())::bigint - 600 then raise exception 'Logga in igen för att ta bort kontot.' using errcode = 'P0001'; end if;
  if exists (select 1 from public.booking_requests where user_id = uid and status in ('kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll')) then
    raise exception 'Du har en pågående hyra. Kontakta oss innan kontot tas bort.' using errcode = 'P0001';
  end if;
  -- what has not started yet is cancelled with the account, and the machine is free again
  with gone as (update public.booking_requests set status = 'avbruten', updated_at = now() where user_id = uid and status in ('ny', 'godkand') returning event_id),
       freed as (update public.calendar_events c set cancelled_at = now() from gone where (c.id = gone.event_id or c.group_id = gone.event_id) and c.cancelled_at is null returning c.id)
  select count(*) into waiting from gone;
  if waiting > 0 then
    insert into public.customer_outbox (to_admins, subject, body, sms) values (true, 'Kundkonto borttaget', 'En kund har tagit bort sitt konto. Förfrågningar som inte hade börjat är avbrutna. Se Förfrågningar i appen.', 'Kundkonto borttaget, förfrågan avbruten');
  end if;
  if wipe then
    delete from public.booking_requests where user_id = uid;
  else
    update public.booking_requests set user_id = null, contact_name = '', contact_phone = '', contact_email = '', company = '', location = '', details = '', staff_note = '', updated_at = now() where user_id = uid;
  end if;
  perform public.audit_append('customer.deleted', 'profiles', uid::text, jsonb_build_object('full_removal', wipe));
  delete from auth.users where id = uid;               -- the profile, the contact details, notices and watches go with it (on delete cascade)
end $$;

-- ---- the staff side: requests and their steps ---------------------------------------------------------------------------------------
create or replace function public.staff_requests(p_all boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'rent_type', r.rent_type, 'start_date', r.start_date, 'end_date', r.end_date, 'status', r.status,
            'machine_id', r.machine_id, 'machine_number', m.number, 'model_code', r.model_code, 'model_name', mo.name, 'location', r.location, 'details', r.details,
            'contact_name', r.contact_name, 'contact_phone', r.contact_phone, 'contact_email', r.contact_email, 'company', r.company, 'preferred', r.preferred,
            'partner', coalesce(p.partner, false), 'staff_note', r.staff_note, 'created_at', r.created_at, 'updated_at', r.updated_at) order by r.created_at desc)
     from public.booking_requests r left join public.machines m on m.id = r.machine_id left join public.machine_models mo on mo.code = r.model_code left join public.profiles p on p.id = r.user_id
    where p_all or r.status in ('ny', 'godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll')), '[]'::jsonb);
end $$;

create or replace function public.notice_for(p_user uuid, p_kind text, p_title text, p_body text, p_link text, p_dedupe text, p_mail boolean default true) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_user is null then return; end if;
  insert into public.customer_notices (user_id, kind, title, body, link, dedupe) values (p_user, left(p_kind, 30), left(p_title, 120), left(coalesce(p_body, ''), 600), left(coalesce(p_link, ''), 120), p_dedupe)
  on conflict (user_id, dedupe) where dedupe is not null do nothing;
  if p_mail and found then
    insert into public.customer_outbox (to_user, subject, body, sms) values (p_user, left(p_title, 200), left(coalesce(p_body, p_title), 4000), left(p_title, 300));
  end if;
end $$;
revoke all on function public.notice_for(uuid, text, text, text, text, text, boolean) from public, anon, authenticated;

-- move a request one step on. Steps: ny > godkand > kontroll_klar > skickad > uthyrd > aterlamnad > pa_kontroll > avslutad. ny can be avvisad, anything before uthyrd avbruten.
create or replace function public.set_booking_stage(p_id uuid, p_stage text, p_machine uuid default null, p_note text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.booking_requests; m public.machines; ev uuid; s timestamptz; e timestamptz; ok boolean; is_open boolean;
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select * into r from public.booking_requests where id = p_id for update;
  if not found then raise exception 'Förfrågan finns inte.' using errcode = 'P0002'; end if;
  if p_stage = r.status then                                -- same step again: only the note
    update public.booking_requests set staff_note = left(coalesce(nullif(trim(p_note), ''), staff_note), 1000), updated_at = now() where id = p_id;
    return;
  end if;
  ok := (r.status, p_stage) in (('ny', 'godkand'), ('ny', 'avvisad'), ('godkand', 'kontroll_klar'), ('kontroll_klar', 'skickad'), ('godkand', 'skickad'), ('skickad', 'uthyrd'), ('kontroll_klar', 'uthyrd'),
                                ('uthyrd', 'aterlamnad'), ('skickad', 'aterlamnad'), ('aterlamnad', 'pa_kontroll'), ('aterlamnad', 'avslutad'), ('pa_kontroll', 'avslutad'))
        or (p_stage = 'avbruten' and r.status in ('ny', 'godkand', 'kontroll_klar', 'skickad'));
  if not ok then raise exception 'Det går inte att gå från % till %.', r.status, p_stage using errcode = 'P0001'; end if;
  select * into m from public.machines where id = coalesce(p_machine, r.machine_id) and archived_at is null;
  if p_stage = 'godkand' then
    if not found then raise exception 'Välj vilken maskin bokningen gäller.' using errcode = '22023'; end if;
    is_open := r.rent_type = 'tillsvidare'; s := r.start_date::timestamptz; e := case when is_open then s + interval '799 days' else (r.end_date + 1)::timestamptz end;
    if exists (select 1 from public.calendar_events c where c.machine_id = m.id and c.cancelled_at is null and c.kind in ('rental', 'service', 'reserved') and c.starts_at < e and c.ends_at > s) then
      raise exception 'Maskinen är redan upptagen under den tiden.' using errcode = 'P0001';
    end if;
    insert into public.calendar_events (machine_id, kind, title, note, starts_at, ends_at, all_day, open_ended)
    values (m.id, 'reserved', 'Bokning', 'Förfrågan ' || p_id || case when m.model_code = 'MRC30' and line like 'Borraggregat: %' then E'\n' || left(line, 200) else '' end, s, e, true, is_open) returning id into ev;
    update public.booking_requests set machine_id = m.id, model_code = m.model_code, event_id = ev where id = p_id;
    perform public.notice_for(r.user_id, 'approved', 'Vi har godkänt din bokning', format('%s är bokad åt dig från %s. En mekaniker kontrollerar utrustningen innan den skickas ut. Du får en notis när den har skickats. Manualer finns nu på maskinens sida.', m.number, r.start_date), '#/m/' || m.number, 'approved:' || p_id);
  elsif p_stage = 'avvisad' then
    perform public.notice_for(r.user_id, 'declined', 'Vi kan tyvärr inte erbjuda den här bokningen', 'Kontakta oss gärna så hittar vi en annan lösning.', '', 'declined:' || p_id);
  elsif p_stage = 'skickad' then
    perform public.notice_for(r.user_id, 'sent', 'Din maskin är skickad', format('%s har lämnat verkstaden.', coalesce(m.number, 'Maskinen')), case when m.number is not null then '#/m/' || m.number else '' end, 'sent:' || p_id);
  elsif p_stage = 'uthyrd' then
    if r.event_id is not null then update public.calendar_events set kind = 'rental', starts_at = least(starts_at, now() - interval '1 minute'), all_day = false where id = r.event_id and cancelled_at is null; end if;       -- the machine is out now, whatever day was booked
  elsif p_stage = 'aterlamnad' then
    if r.event_id is not null then update public.calendar_events set starts_at = least(starts_at, now() - interval '1 minute'), ends_at = now(), open_ended = false, all_day = false where id = r.event_id and cancelled_at is null; end if;
  elsif p_stage = 'avslutad' then
    if r.machine_id is not null then update public.machines set released_at = now() where id = r.machine_id; end if;
    perform public.notice_for(r.user_id, 'closed', 'Tack för hyran', 'Maskinen har kontrollerats. Din tillgång till manualer och position har avslutats.', '', 'closed:' || p_id, false);
  elsif p_stage = 'avbruten' then
    if r.event_id is not null then update public.calendar_events set cancelled_at = now() where id = r.event_id and cancelled_at is null; end if;
  end if;
  update public.booking_requests set status = p_stage, staff_note = left(coalesce(nullif(trim(p_note), ''), staff_note), 1000), updated_at = now() where id = p_id;
  perform public.audit_append('request.stage', 'booking_requests', p_id::text, jsonb_build_object('from', r.status, 'to', p_stage));
end $$;

-- a mechanic says "inspected": the machine is back in the park at once (the customers' reserved period is cut short)
create or replace function public.release_machine(p_machine uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  update public.machines set released_at = now() where id = p_machine and archived_at is null;
  if not found then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  perform public.audit_append('machine.released', 'machines', p_machine::text, '{}'::jsonb);
end $$;

create or replace function public.set_machine_buffer(p_machine uuid, p_days integer) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  if p_days is not null and (p_days < 0 or p_days > 30) then raise exception 'ogiltigt antal dagar' using errcode = '22023'; end if;
  update public.machines set buffer_days = p_days where id = p_machine and archived_at is null;
  perform public.audit_append('machine.buffer', 'machines', p_machine::text, jsonb_build_object('days', p_days));
end $$;

create or replace function public.admin_set_partner(p_user uuid, p_partner boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  update public.profiles set partner = coalesce(p_partner, false) where id = p_user and role::text = 'user';
  if not found then raise exception 'Bara kundkonton kan vara partner.' using errcode = '22023'; end if;
  perform public.audit_append('customer.partner', 'profiles', p_user::text, jsonb_build_object('partner', coalesce(p_partner, false)));
end $$;

-- ---- called by the scheduled job (service role): who hears that a machine is available again, and the mail / text to send -----------
create or replace function public.customer_tick() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare m record; st text; old text; n integer := 0; w record;
begin
  delete from public.customer_notices where expires_at <= now();
  delete from public.customer_outbox where (sent_at is not null and sent_at < now() - interval '30 days') or tries >= 5;
  for m in select ma.id, ma.number, mo.name as model_name, ma.model_code from public.machines ma join public.machine_models mo on mo.code = ma.model_code where ma.archived_at is null and ma.host_id is null loop
    st := public.customer_state(m.id) ->> 'state';
    select state into old from public.customer_state_memo where machine_id = m.id;
    if old is null then insert into public.customer_state_memo (machine_id, state) values (m.id, st); continue; end if;
    if old = st then continue; end if;
    update public.customer_state_memo set state = st, updated_at = now() where machine_id = m.id;
    if st = 'ledig' then
      n := n + 1;
      -- the person who had it
      perform public.notice_for((select r.user_id from public.booking_requests r where r.machine_id = m.id and r.status = 'avslutad' and r.updated_at > now() - interval '3 days' order by r.updated_at desc limit 1),
                                'available', m.number || ' är tillbaka i maskinparken', 'Maskinen är kontrollerad och ledig igen.', '#/m/' || m.number, 'back:' || m.id || ':' || current_date, false);
      -- everyone who asked to be told (once, then the watch ends)
      for w in select distinct w2.user_id, w2.id from public.machine_watches w2
                where w2.machine_id = m.id or (w2.any_of_model and w2.machine_id in (select x.id from public.machines x where x.model_code = m.model_code)) loop
        perform public.notice_for(w.user_id, 'available', m.model_name || ' är ledig', m.number || ' är ledig att boka.', '#/m/' || m.number, 'avail:' || m.id || ':' || current_date);
        delete from public.machine_watches where id = w.id;
      end loop;
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.customer_tick() from public, anon, authenticated;
grant execute on function public.customer_tick() to service_role;

-- what the mail job should send now: addresses and numbers worked out here, so the function never guesses
create or replace function public.outbox_pending(p_limit integer default 40) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare sms_admin boolean := coalesce((select (value #>> '{}') = 'true' from public.settings where key = 'request_sms'), false);
begin
  return coalesce((select jsonb_agg(row_to_json(x)) from (
    select o.id, o.subject, o.body, o.sms,
      case when o.to_admins then coalesce((select jsonb_agg(p.email) from public.profiles p left join public.notify_prefs np on np.user_id = p.id where p.active and p.role::text = 'admin' and coalesce(np.email, true)), '[]'::jsonb)
           else coalesce((select jsonb_build_array(p.email) from public.profiles p left join public.customer_info ci on ci.user_id = p.id where p.id = o.to_user and p.active and coalesce(ci.email_optin, true)), '[]'::jsonb) end as emails,
      case when o.to_admins then case when sms_admin then coalesce((select jsonb_agg(sp.phone) from public.staff_phones sp join public.profiles p on p.id = sp.user_id where p.active and p.role::text = 'admin' and sp.sms_optin), '[]'::jsonb) else '[]'::jsonb end
           else coalesce((select jsonb_build_array(ci.phone) from public.customer_info ci where ci.user_id = o.to_user and ci.sms_optin and ci.phone <> ''), '[]'::jsonb) end as phones
    from public.customer_outbox o where o.sent_at is null and o.tries < 5 order by o.id limit least(greatest(coalesce(p_limit, 40), 1), 100)) x), '[]'::jsonb);
end $$;
revoke all on function public.outbox_pending(integer) from public, anon, authenticated;
grant execute on function public.outbox_pending(integer) to service_role;
create or replace function public.outbox_done(p_ids bigint[], p_failed bigint[] default '{}') returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.customer_outbox set sent_at = now() where id = any (coalesce(p_ids, '{}')) and sent_at is null;
  update public.customer_outbox set tries = tries + 1 where id = any (coalesce(p_failed, '{}')) and sent_at is null;
end $$;
revoke all on function public.outbox_done(bigint[], bigint[]) from public, anon, authenticated;
grant execute on function public.outbox_done(bigint[], bigint[]) to service_role;

-- the manuals: a customer with an approved booking may open the manual of that machine (see get_manual_key)
create or replace function public.get_manual_key(p_model text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare mo public.machine_models; d public.model_documents; k text; c text := upper(trim(coalesce(p_model, '')));
begin
  if c = '' or char_length(c) > 40 then return null; end if;
  select * into mo from public.machine_models where code = c;
  if found then
    if mo.manual_path is null then return null; end if;
    if not (public.is_staff() or mo.manual_public or public.customer_may_open(mo.code)) then return null; end if;
    select key_b64 into k from public.manual_keys where model_code = mo.code;
    if k is null then return null; end if;
    return jsonb_build_object('model', mo.code, 'name', mo.name, 'path', mo.manual_path, 'key', k, 'public', mo.manual_public);
  end if;
  select * into d from public.model_documents where code = c and archived_at is null;
  if not found then return null; end if;
  if not (public.is_staff() or d.is_public or public.customer_may_open(d.code)) then return null; end if;
  select key_b64 into k from public.document_keys where code = d.code;
  if k is null then return null; end if;
  return jsonb_build_object('model', d.code, 'name', d.title, 'path', d.path, 'key', k, 'public', d.is_public);
end $$;

-- who may call what
revoke all on function public.customer_park(), public.customer_machine(text), public.customer_calendar(timestamptz, timestamptz),
  public.create_booking_request(uuid, text, text, date, date, text, text, text, text, text, text, text, boolean), public.my_requests(), public.cancel_my_request(uuid),
  public.my_notices(), public.mark_notices_read(), public.dismiss_notice(uuid), public.watch_machine(uuid, boolean), public.unwatch_machine(uuid, boolean),
  public.my_customer_info(), public.save_my_customer_info(text, text, text, boolean, boolean), public.delete_my_account(),
  public.staff_requests(boolean), public.set_booking_stage(uuid, text, uuid, text), public.release_machine(uuid), public.set_machine_buffer(uuid, integer), public.admin_set_partner(uuid, boolean)
  from public, anon;
grant execute on function public.customer_park(), public.customer_machine(text), public.customer_calendar(timestamptz, timestamptz),
  public.create_booking_request(uuid, text, text, date, date, text, text, text, text, text, text, text, boolean), public.my_requests(), public.cancel_my_request(uuid),
  public.my_notices(), public.mark_notices_read(), public.dismiss_notice(uuid), public.watch_machine(uuid, boolean), public.unwatch_machine(uuid, boolean),
  public.my_customer_info(), public.save_my_customer_info(text, text, text, boolean, boolean), public.delete_my_account(),
  public.staff_requests(boolean), public.set_booking_stage(uuid, text, uuid, text), public.release_machine(uuid), public.set_machine_buffer(uuid, integer), public.admin_set_partner(uuid, boolean)
  to authenticated;
revoke all on function public.get_manual_key(text) from public;
grant execute on function public.get_manual_key(text) to anon, authenticated;

-- ---- Groq: requests per minute ----

-- Groq's free plan limits the requests a MINUTE for a key (10), so every attempt is noted for ten minutes; the day is counted in llm_usage.
create table if not exists public.llm_calls (
  id bigserial primary key,
  key_id bigint not null,
  at timestamptz not null default now()
);
create index if not exists llm_calls_at_idx on public.llm_calls (at);
alter table public.llm_calls enable row level security;
revoke all on public.llm_calls from public, anon, authenticated;
grant select on public.llm_calls to service_role;
create or replace function public.llm_call_note(p_key bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.llm_calls (key_id) values (p_key);
  delete from public.llm_calls where at < now() - interval '10 minutes';
end $$;
revoke all on function public.llm_call_note(bigint) from public, anon, authenticated;
grant execute on function public.llm_call_note(bigint) to service_role;

-- ---- MARINI MR-6 PN ----
-- MARINI MR-6 PN (pneumatic wagon drill) as a model one can pick and book, with one unit; the brochure is the model's manual and the
-- technical drawings (stroke 730 mm) a document. Safe to run more than once. The decryption keys are NOT in the repository: they are added separately.
insert into public.machine_models (code, name, manufacturer, category, notes, options)
values ('MR6PN', 'MR-6 PN', 'MARINI', 'maskin',
  'MARINI MR-6 PN: portabel pneumatisk borrvagn för mikropålar inne i byggnader och trånga utrymmen. Modulärt mast (MCDP) vars längd anpassas efter utrymmet, med svängbart manöverdon som styr alla funktioner. Matning 700-1 200 mm. Total längd 1 897-2 397 mm. Tryckkraft 950 daN. Dragkraft 950 daN. Rotationshuvud EP 95: 80 daNm, 40 rpm. Rotationshuvud EP 120: 120 daNm, 45 rpm. Genomgång i huvudet 1". Bergborrmaskin MA 100 S3R: 32 daNm, 160 rpm. Slagenergi 180 Nm. Slagfrekvens 2 800 slag/min. Stänger R32 / R38 / R51 och Ischebeck TITAN 30/40/52. Vikt 300 kg (kort slag) eller 330 kg (långt slag). Tillval: pneumatisk klämma och säkerhetsbur. Måtten kan ändras på begäran. Broschyr och ritningar (slaglängd 730 mm) finns under dokument.',
  '[]'::jsonb)
on conflict (code) do nothing;

insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, 'MR6PN', 1, 'MR6PN-1', ''
from (select id from public.workshops order by created_at limit 1) w
where not exists (select 1 from public.machines where model_code = 'MR6PN');

-- the text was reworded into one fact per sentence (it is shown as a bullet list); only a text nobody has edited is replaced
update public.machine_models set notes = 'MARINI MR-6 PN: portabel pneumatisk borrvagn för mikropålar inne i byggnader och trånga utrymmen. Modulärt mast (MCDP) vars längd anpassas efter utrymmet, med svängbart manöverdon som styr alla funktioner. Matning 700-1 200 mm. Total längd 1 897-2 397 mm. Tryckkraft 950 daN. Dragkraft 950 daN. Rotationshuvud EP 95: 80 daNm, 40 rpm. Rotationshuvud EP 120: 120 daNm, 45 rpm. Genomgång i huvudet 1". Bergborrmaskin MA 100 S3R: 32 daNm, 160 rpm. Slagenergi 180 Nm. Slagfrekvens 2 800 slag/min. Stänger R32 / R38 / R51 och Ischebeck TITAN 30/40/52. Vikt 300 kg (kort slag) eller 330 kg (långt slag). Tillval: pneumatisk klämma och säkerhetsbur. Måtten kan ändras på begäran. Broschyr och ritningar (slaglängd 730 mm) finns under dokument.' where code = 'MR6PN' and notes like 'MARINI MR-6 PN: portabel pneumatisk borrvagn%Tryck- och dragkraft 950 daN.%';
update public.machine_models set manual_path = 'manuals/MR6PN', manual_public = false where code = 'MR6PN';

insert into public.model_documents (code, model_code, path, title, position)
select 'MR6PN-DRAWINGS', 'MR6PN', 'manuals/MR6PN-DRAWINGS', 'Ritningar, slaglängd 730 mm', 1
where exists (select 1 from public.machine_models where code = 'MR6PN')
on conflict (code) do update set path = excluded.path, title = excluded.title, position = excluded.position, archived_at = null;

-- ---- Häny brochures ----
-- Häny brochures (from the Betongakuten website) as documents of the pump models. The decryption keys are added separately (document_keys).
-- Safe to run more than once. One file may serve two models (IC 310 / IC 311 share a brochure): the same folder is registered for both.
insert into public.model_documents (code, model_code, path, title, position)
select v.code, v.model, v.path, v.title, v.pos
from (values
  ('IC310-BROSCHYR',        'IC310',    'manuals/IC310-311-BROSCHYR',   'Broschyr IC 310 / IC 311', 5),
  ('IC311-BROSCHYR',        'IC311',    'manuals/IC311-BROSCHYR',       'Broschyr IC 311', 5),
  ('IC311-BROSCHYR-310',    'IC311',    'manuals/IC310-311-BROSCHYR',   'Broschyr IC 310 / IC 311', 6),
  ('IC325-BROSCHYR',        'IC325',    'manuals/IC325-BROSCHYR',       'Broschyr IC 325', 5),
  ('IC650712-BROSCHYR',     'IC650712', 'manuals/IC650712-BROSCHYR',    'Broschyr IC 650-712V', 5),
  ('IC650712-BROSCHYR-710', 'IC650712', 'manuals/IC650710-BROSCHYR',    'Broschyr IC 650-710V (liknande modell)', 6)
) as v(code, model, path, title, pos)
where exists (select 1 from public.machine_models m where m.code = v.model)
on conflict (code) do update set path = excluded.path, title = excluded.title, position = excluded.position, archived_at = null;

-- ---- customer requests in backup + mirror ----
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

-- ======== live-connect-note.sql ========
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

-- ======== live-one-of-each.sql ========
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

-- ID 800 rotary head and MA 500/2 ID drifter for the MARINI MR C 30, the flow meter off the ST-5, and approval of a request reserving the
-- chosen drill units too. Safe to run more than once. Nothing is deleted.
begin;

insert into public.machine_models (code, name, manufacturer, category, notes, options)
values ('ID800', 'ID 800', 'MARINI', 'utrustning',
  'Rotator (rotationshuvud) till MARINI MR C 30, för roterande borrning, till exempel djupgrundläggning. Två motorer och två växlar. Motor 400 / 630 cm³. Max vridmoment 330/660 eller 500/1000 daNm. Max varvtal 140/70 eller 90/45 varv/min. Arbetstryck 200 bar. Oljeflöde 150 l/min. Utgående axel API 3 1/2". Genomgång 1 1/2". Vikt 300 kg.',
  '[]'::jsonb) on conflict (code) do nothing;
insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, 'ID800', 1, 'ID800-1', '' from (select id from public.workshops order by created_at limit 1) w
where not exists (select 1 from public.machines where model_code = 'ID800');

insert into public.machine_models (code, name, manufacturer, category, notes, options)
values ('MA5002ID', 'MA 500/2 ID', 'MARINI', 'utrustning',
  'Borrhammare (topphammare) till MARINI MR C 30, för självborrande stag, bergspik och förstärkningsarbeten. Spolning med luft och vatten samt injektering genom svivel. Slagenergi 320 Nm. Slagfrekvens 2 100-2 300 slag/min. Slageffekt 15 kW. Oljeflöde slag 40-50 l/min. Oljeflöde rotation 70 l/min. Arbetstryck 150-180 bar. Gänga C90 - R51. Kan byggas om för sänkhammare upp till 6" och roterande verktyg.',
  '[]'::jsonb) on conflict (code) do nothing;
insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, 'MA5002ID', 1, 'MA5002ID-1', '' from (select id from public.workshops order by created_at limit 1) w
where not exists (select 1 from public.machines where model_code = 'MA5002ID');

update public.machine_models set options = '[{"kind":"item","label":"Rotator ID 800","model":"ID800"},{"kind":"item","label":"Borrhammare MA 500/2 ID","model":"MA5002ID"}]'::jsonb where code = 'MRC30' and options = '[]'::jsonb;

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
  if e.model_code in ('ID800', 'MA5002ID') and h.model_code <> 'MRC30' then raise exception 'Rotatorn och borrhammaren passar bara på MARINI MR C 30.' using errcode = '22023'; end if;
  if e.model_code = 'FM-H' and h.model_code = 'ST5OV' then raise exception 'Flödesmätaren passar inte på ST-5.' using errcode = '22023'; end if;
  if e.model_code = 'FM-H' and upper(h.manufacturer) not in ('HÄNY', 'AHLM') then raise exception 'Flödesmätaren passar bara på Häny- och AHLM-maskiner.' using errcode = '22023'; end if;
  if e.host_id = h.id then return jsonb_build_object('ok', true, 'unchanged', true, 'equipment', e.number, 'host', h.number); end if;
  -- one of each kind per machine: the one that is there has to be taken off first, nothing is swapped by itself
  -- (the rotary head ID800 and the drifter MA5002ID share one place on the mast, so they count as the same kind)
  select id, number into other from public.machines where host_id = h.id and id <> e.id and archived_at is null
     and (model_code = e.model_code or (model_code in ('ID800', 'MA5002ID') and e.model_code in ('ID800', 'MA5002ID'))) limit 1;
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

create or replace function public.cancel_my_request(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.booking_requests;
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select * into r from public.booking_requests where id = p_id and user_id = auth.uid() for update;
  if not found then raise exception 'Förfrågan finns inte.' using errcode = 'P0002'; end if;
  if r.status not in ('ny', 'godkand') then raise exception 'Den här bokningen går inte att avboka själv - ring oss.' using errcode = 'P0001'; end if;
  update public.booking_requests set status = 'avbruten', updated_at = now() where id = p_id;
  if r.event_id is not null then update public.calendar_events set cancelled_at = now() where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;
  insert into public.customer_outbox (to_admins, subject, body, sms)
  values (true, 'Förfrågan avbruten av kunden', 'En kund har avbrutit sin förfrågan (' || p_id || '). Se Förfrågningar i appen.', 'Kund avbröt en förfrågan');
  perform public.audit_append('request.cancelled', 'booking_requests', p_id::text, '{}'::jsonb);
end $$;

create or replace function public.set_booking_stage(p_id uuid, p_stage text, p_machine uuid default null, p_note text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.booking_requests; m public.machines; ev uuid; s timestamptz; e timestamptz; ok boolean; is_open boolean;
        u record; unit uuid; code text; words text; line text; extra uuid[] := '{}';
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select * into r from public.booking_requests where id = p_id for update;
  if not found then raise exception 'Förfrågan finns inte.' using errcode = 'P0002'; end if;
  if p_stage = r.status then                                -- same step again: only the note
    update public.booking_requests set staff_note = left(coalesce(nullif(trim(p_note), ''), staff_note), 1000), updated_at = now() where id = p_id;
    return;
  end if;
  ok := (r.status, p_stage) in (('ny', 'godkand'), ('ny', 'avvisad'), ('godkand', 'kontroll_klar'), ('kontroll_klar', 'skickad'), ('godkand', 'skickad'), ('skickad', 'uthyrd'), ('kontroll_klar', 'uthyrd'),
                                ('uthyrd', 'aterlamnad'), ('skickad', 'aterlamnad'), ('aterlamnad', 'pa_kontroll'), ('aterlamnad', 'avslutad'), ('pa_kontroll', 'avslutad'))
        or (p_stage = 'avbruten' and r.status in ('ny', 'godkand', 'kontroll_klar', 'skickad'));
  if not ok then raise exception 'Det går inte att gå från % till %.', r.status, p_stage using errcode = 'P0001'; end if;
  select * into m from public.machines where id = coalesce(p_machine, r.machine_id) and archived_at is null;
  if p_stage = 'godkand' then
    if not found then raise exception 'Välj vilken maskin bokningen gäller.' using errcode = '22023'; end if;
    is_open := r.rent_type = 'tillsvidare'; s := r.start_date::timestamptz; e := case when is_open then s + interval '799 days' else (r.end_date + 1)::timestamptz end;
    if exists (select 1 from public.calendar_events c where c.machine_id = m.id and c.cancelled_at is null and c.kind in ('rental', 'service', 'reserved') and c.starts_at < e and c.ends_at > s) then
      raise exception 'Maskinen är redan upptagen under den tiden.' using errcode = 'P0001';
    end if;
    -- the MR C 30: the rotary head / drifter named on the first line of the request (modules/drill-units.js) is reserved for the same days
    line := split_part(r.details, E'\n', 1);
    if m.model_code = 'MRC30' and line like 'Borraggregat: %' then
      for code, words in select * from (values ('ID800', 'id 800'), ('MA5002ID', 'ma 500/2 id')) as v(c, w) loop
        continue when position(words in lower(line)) = 0;
        continue when not exists (select 1 from public.machines where model_code = code and archived_at is null);
        select x.id into unit from public.machines x where x.model_code = code and x.archived_at is null
           and not exists (select 1 from public.calendar_events c where c.machine_id = x.id and c.cancelled_at is null and c.kind in ('rental', 'service', 'reserved') and c.starts_at < e and c.ends_at > s)
         order by x.seq limit 1;
        if unit is null then
          select number into u from public.machines where model_code = code and archived_at is null order by seq limit 1;
          raise exception '% är redan upptagen under den tiden.', u.number using errcode = 'P0001';
        end if;
        extra := extra || unit;
      end loop;
    end if;
    insert into public.calendar_events (machine_id, kind, title, note, starts_at, ends_at, all_day, open_ended)
    values (m.id, 'reserved', 'Bokning', 'Förfrågan ' || p_id || case when m.model_code = 'MRC30' and line like 'Borraggregat: %' then E'\n' || left(line, 200) else '' end, s, e, true, is_open) returning id into ev;
    if cardinality(extra) > 0 then
      update public.calendar_events set group_id = ev where id = ev;
      insert into public.calendar_events (machine_id, kind, title, note, starts_at, ends_at, all_day, open_ended, group_id)
      select x, 'reserved', 'Bokning', 'Förfrågan ' || p_id || ' (till ' || m.number || ')', s, e, true, is_open, ev from unnest(extra) as x;
    end if;
    update public.booking_requests set machine_id = m.id, model_code = m.model_code, event_id = ev where id = p_id;
    perform public.notice_for(r.user_id, 'approved', 'Vi har godkänt din bokning', format('%s är bokad åt dig från %s. En mekaniker kontrollerar utrustningen innan den skickas ut. Du får en notis när den har skickats. Manualer finns nu på maskinens sida.', m.number, r.start_date), '#/m/' || m.number, 'approved:' || p_id);
  elsif p_stage = 'avvisad' then
    perform public.notice_for(r.user_id, 'declined', 'Vi kan tyvärr inte erbjuda den här bokningen', 'Kontakta oss gärna så hittar vi en annan lösning.', '', 'declined:' || p_id);
  elsif p_stage = 'skickad' then
    perform public.notice_for(r.user_id, 'sent', 'Din maskin är skickad', format('%s har lämnat verkstaden.', coalesce(m.number, 'Maskinen')), case when m.number is not null then '#/m/' || m.number else '' end, 'sent:' || p_id);
  elsif p_stage = 'uthyrd' then
    if r.event_id is not null then update public.calendar_events set kind = 'rental', starts_at = least(starts_at, now() - interval '1 minute'), all_day = false where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;       -- the machine is out now, whatever day was booked
  elsif p_stage = 'aterlamnad' then
    if r.event_id is not null then update public.calendar_events set starts_at = least(starts_at, now() - interval '1 minute'), ends_at = now(), open_ended = false, all_day = false where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;
  elsif p_stage = 'avslutad' then
    if r.machine_id is not null then update public.machines set released_at = now() where id = r.machine_id; end if;
    update public.machines set released_at = now() where id in (select machine_id from public.calendar_events where group_id = r.event_id and cancelled_at is null);
    perform public.notice_for(r.user_id, 'closed', 'Tack för hyran', 'Maskinen har kontrollerats. Din tillgång till manualer och position har avslutats.', '', 'closed:' || p_id, false);
  elsif p_stage = 'avbruten' then
    if r.event_id is not null then update public.calendar_events set cancelled_at = now() where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;
  end if;
  update public.booking_requests set status = p_stage, staff_note = left(coalesce(nullif(trim(p_note), ''), staff_note), 1000), updated_at = now() where id = p_id;
  perform public.audit_append('request.stage', 'booking_requests', p_id::text, jsonb_build_object('from', r.status, 'to', p_stage));
end $$;

commit;

-- anything that no longer fits, for a person to look at (nothing is changed by this)
select e.number as equipment, h.number as on_machine from public.machines e join public.machines h on h.id = e.host_id
 where (e.model_code = 'FM-H' and h.model_code = 'ST5OV') or (e.model_code in ('ID800', 'MA5002ID') and h.model_code <> 'MRC30');

-- TE1000 as equipment that is built on HEMH-20 (locked to it), and the technical facts of the MR C 30 and the ST-5. Safe to run more than once.
-- Nothing is deleted. A model text that somebody has written themselves is kept: the ST-5 facts are only added when they are not there.
begin;

insert into public.machine_models (code, name, manufacturer, category, notes, options)
values ('TE1000', 'TE1000', 'TEI ROCK DRILLS', 'utrustning', 'Borrhammare (topphammare) som sitter fast på borrmasten TEI HEMH1000-20. Flöde 269 l/min. Arbetstryck 207 bar. Nacke T76 för stag T52, T73 och T103. Hyrs ut ihop med HEMH.', '[]'::jsonb) on conflict (code) do nothing;
insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, 'TE1000', 1, 'TE1000-1', '' from (select id from public.workshops order by created_at limit 1) w
 where not exists (select 1 from public.machines where model_code = 'TE1000');
update public.machines set host_id = (select id from public.machines where model_code = 'HEMH-20' and archived_at is null order by seq limit 1)
 where number = 'TE1000-1' and host_id is null;

update public.machine_models set notes = 'Borrigg på larvband med separat kraftaggregat från Marini (vi är återförsäljare), för mikropålar och borrning i befintliga byggnader och trånga utrymmen. Motoreffekt 33-55 kW. Dragkraft 3 500 daN. Klämöppning max 310 mm. Vikt rigg 2 700-3 200 kg. Vikt aggregat 1 700-2 400 kg. Aggregatet kan stå upp till 70 m från riggen. 3D-modell finns på maskinsidan.'
 where code = 'MRC30' and (notes = '' or notes = 'Borrigg på larvband från Marini (vi är återförsäljare). 3D-modell finns på maskinsidan: vrid, flytta och gå runt i den, med hög kvalitet på begäran.');
update public.machine_models set notes = 'Säcktömmare med transportskruv för dammfri hantering av torrbruk och pulver (AHLM), med omrörare (OV). Kapacitet 200-400 kg/min. Behållare 2,5 ton torrpulver. Skruvmotor 2,2 kW. Vikt 450 kg. Mått 1 980 x 3 050 x 1 450 mm. Tillval: vibrator (0,16 kW), flödesmätare för vatten. Kan hyras med eller utan vågcell.'
 where code = 'ST5OV' and (notes = '' or notes = 'Säcktömmare med transportskruv för dammfri hantering av torrbruk och pulver (AHLM), med omrörare (OV). Kapacitet 200-400 kg/min, behållare ca 2,5 ton torrpulver, skruvmotor 2,2 kW, vikt 450 kg, mått 1 980 x 3 050 x 1 450 mm. Tillval: vibrator (0,16 kW), flödesmätare för vatten. Kan hyras med eller utan vågcell.');
update public.machine_models set notes = notes || E'\n' || 'Kapacitet 200-400 kg/min. Behållare 2,5 ton torrpulver. Skruvmotor 2,2 kW. Vikt 450 kg. Mått 1 980 x 3 050 x 1 450 mm.'
 where code = 'ST5OV' and position('kruvmotor' in notes) = 0;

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
  if e.model_code = 'TE1000' and (h.model_code <> 'HEMH-20' or (e.host_id is not null and e.host_id <> h.id)) then raise exception 'TE1000 sitter fast på HEMH och kan inte flyttas.' using errcode = '22023'; end if;
  if e.model_code = 'ST5VC' and h.model_code <> 'ST5OV' then raise exception 'ST-5 VC vågcell passar bara på ST-5-maskiner.' using errcode = '22023'; end if;
  if e.model_code = 'DPV-H' and upper(h.manufacturer) <> 'HÄNY' then raise exception 'DPV-H dataloggern passar bara på Häny-maskiner.' using errcode = '22023'; end if;
  if e.model_code in ('ID800', 'MA5002ID') and h.model_code <> 'MRC30' then raise exception 'Rotatorn och borrhammaren passar bara på MARINI MR C 30.' using errcode = '22023'; end if;
  if e.model_code = 'FM-H' and h.model_code = 'ST5OV' then raise exception 'Flödesmätaren passar inte på ST-5.' using errcode = '22023'; end if;
  if e.model_code = 'FM-H' and upper(h.manufacturer) not in ('HÄNY', 'AHLM') then raise exception 'Flödesmätaren passar bara på Häny- och AHLM-maskiner.' using errcode = '22023'; end if;
  if e.host_id = h.id then return jsonb_build_object('ok', true, 'unchanged', true, 'equipment', e.number, 'host', h.number); end if;
  -- one of each kind per machine: the one that is there has to be taken off first, nothing is swapped by itself
  -- (the rotary head ID800 and the drifter MA5002ID share one place on the mast, so they count as the same kind)
  select id, number into other from public.machines where host_id = h.id and id <> e.id and archived_at is null
     and (model_code = e.model_code or (model_code in ('ID800', 'MA5002ID') and e.model_code in ('ID800', 'MA5002ID'))) limit 1;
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
  if exists (select 1 from public.machines where id = p_equipment and model_code = 'TE1000') then raise exception 'TE1000 sitter fast på HEMH och kan inte kopplas loss.' using errcode = '22023'; end if;
  update public.machines set host_id = null where id = p_equipment;
  perform public.connect_note(p_equipment, old, false);
end $$;
revoke all on function public.disconnect_equipment(uuid) from public, anon;
grant execute on function public.disconnect_equipment(uuid) to authenticated;

create or replace function public.create_booking_request(
  p_machine uuid, p_kind text, p_rent_type text, p_start date, p_end date, p_location text, p_details text,
  p_name text, p_company text, p_phone text, p_email text, p_preferred text, p_consent boolean)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); rid uuid; m record; ph text := trim(coalesce(p_phone, '')); em text := lower(trim(coalesce(p_email, ''))); nm text := left(trim(coalesce(p_name, '')), 80);
        who text; txt text;
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  if not coalesce(p_consent, false) then raise exception 'Du måste godkänna att vi sparar uppgifterna för att kunna behandla förfrågan.' using errcode = '22023'; end if;
  if p_kind not in ('quote', 'book') or p_rent_type not in ('dag', 'vecka', 'tillsvidare') then raise exception 'ogiltig förfrågan' using errcode = '22023'; end if;
  if p_start is null or p_start < current_date - 1 or p_start > current_date + 730 then raise exception 'Startdatumet måste vara från och med i dag.' using errcode = '22023'; end if;
  if p_rent_type <> 'tillsvidare' and (p_end is null or p_end < p_start or p_end > p_start + 800) then raise exception 'Slutdatumet måste vara efter startdatumet.' using errcode = '22023'; end if;
  if ph <> '' and ph !~ '^\+?[0-9][0-9 ()-]{6,18}$' then raise exception 'Mobilnumret ser inte rätt ut (ange gärna landskod, t.ex. +46).' using errcode = '22023'; end if;
  if em <> '' and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-postadressen ser inte rätt ut.' using errcode = '22023'; end if;
  if em = '' then select lower(email) into em from public.profiles where id = uid; end if;
  if ph = '' and coalesce(p_preferred, 'email') = 'phone' then raise exception 'Ange ett nummer om vi ska ringa dig.' using errcode = '22023'; end if;
  if (select count(*) from public.booking_requests where user_id = uid and created_at > now() - interval '1 hour') >= 8 then raise exception 'Du har skickat många förfrågningar nyligen. Vänta en stund.' using errcode = 'P0001'; end if;
  select ma.id, ma.number, ma.model_code, mo.name as model_name, mo.category into m from public.machines ma join public.machine_models mo on mo.code = ma.model_code where ma.id = p_machine and ma.archived_at is null;
  if not found then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  if m.model_code = 'TE1000' then raise exception 'TE1000 hyrs ut ihop med HEMH - fråga efter HEMH.' using errcode = '22023'; end if;
  insert into public.booking_requests (user_id, machine_id, model_code, kind, rent_type, start_date, end_date, location, details, contact_name, contact_phone, contact_email, company, preferred, consent_at)
  values (uid, m.id, m.model_code, p_kind, p_rent_type, p_start, case when p_rent_type = 'tillsvidare' then null else p_end end, left(trim(coalesce(p_location, '')), 200), left(trim(coalesce(p_details, '')), 2000),
          nm, ph, left(em, 254), left(trim(coalesce(p_company, '')), 80), case when p_preferred = 'phone' then 'phone' else 'email' end, now())
  returning booking_requests.id into rid;
  insert into public.customer_info (user_id, phone, company) values (uid, ph, left(trim(coalesce(p_company, '')), 80))
  on conflict (user_id) do update set phone = case when public.customer_info.phone = '' then excluded.phone else public.customer_info.phone end,
                                      company = case when public.customer_info.company = '' then excluded.company else public.customer_info.company end, updated_at = now();
  who := coalesce(nullif(nm, ''), em);
  txt := format(E'%s från %s%s\n\nMaskin: %s (%s)\nTyp: %s\nFrån: %s%s\nPlats: %s\nKontakt: %s%s\nFöredragen kontakt: %s\n\n%s\n\nÖppna appen: Maskinpark > Förfrågningar.',
         case when p_kind = 'book' then 'Bokningsförfrågan' else 'Begäran om offert' end, who, case when coalesce(p_company, '') <> '' then ' (' || trim(p_company) || ')' else '' end,
         m.number, m.model_name, p_rent_type, p_start, case when p_rent_type = 'tillsvidare' then ' tillsvidare' else ' till ' || p_end end,
         coalesce(nullif(trim(p_location), ''), '-'), coalesce(nullif(em, ''), '-'), case when ph <> '' then ', ' || ph else '' end,
         case when p_preferred = 'phone' then 'telefon' else 'e-post' end, coalesce(nullif(trim(p_details), ''), '(inget meddelande)'));
  insert into public.customer_outbox (to_admins, subject, body, sms)
  values (true, case when p_kind = 'book' then 'Ny bokningsförfrågan: ' else 'Ny offertförfrågan: ' end || m.number || ' (' || who || ')', txt,
          left(case when p_kind = 'book' then 'Bokningsförfrågan ' else 'Offertförfrågan ' end || m.number || ' från ' || who || case when ph <> '' then ', ' || ph else '' end, 300));
  perform public.audit_append('request.created', 'booking_requests', rid::text, jsonb_build_object('machine', m.number, 'kind', p_kind, 'rent_type', p_rent_type));
  return rid;
end $$;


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
        where e.host_id = p_machine and e.archived_at is null and mo.category = 'utrustning' and e.model_code <> 'TE1000' order by e.number loop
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


commit;

-- what is in place now
select (select h.number from public.machines e join public.machines h on h.id = e.host_id where e.number = 'TE1000-1') as te1000_on,
       (select left(notes, 80) from public.machine_models where code = 'MRC30') as mrc30, (select left(notes, 80) from public.machine_models where code = 'ST5OV') as st5;

-- ======== live-approve-admin.sql ========
-- Only an administrator approves a customer booking (the other steps stay with all staff). Replaces the one function; safe to run more
-- than once; no data is touched and the grants stay as they are.
begin;

create or replace function public.set_booking_stage(p_id uuid, p_stage text, p_machine uuid default null, p_note text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.booking_requests; m public.machines; ev uuid; s timestamptz; e timestamptz; ok boolean; is_open boolean;
        u record; unit uuid; code text; words text; line text; extra uuid[] := '{}';
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select * into r from public.booking_requests where id = p_id for update;
  if not found then raise exception 'Förfrågan finns inte.' using errcode = 'P0002'; end if;
  if p_stage = r.status then                                -- same step again: only the note
    update public.booking_requests set staff_note = left(coalesce(nullif(trim(p_note), ''), staff_note), 1000), updated_at = now() where id = p_id;
    return;
  end if;
  ok := (r.status, p_stage) in (('ny', 'godkand'), ('ny', 'avvisad'), ('godkand', 'kontroll_klar'), ('kontroll_klar', 'skickad'), ('godkand', 'skickad'), ('skickad', 'uthyrd'), ('kontroll_klar', 'uthyrd'),
                                ('uthyrd', 'aterlamnad'), ('skickad', 'aterlamnad'), ('aterlamnad', 'pa_kontroll'), ('aterlamnad', 'avslutad'), ('pa_kontroll', 'avslutad'))
        or (p_stage = 'avbruten' and r.status in ('ny', 'godkand', 'kontroll_klar', 'skickad'));
  if not ok then raise exception 'Det går inte att gå från % till %.', r.status, p_stage using errcode = 'P0001'; end if;
  if p_stage = 'godkand' and not public.is_admin() then raise exception 'Bara en administratör kan godkänna en bokning.' using errcode = '42501'; end if;
  select * into m from public.machines where id = coalesce(p_machine, r.machine_id) and archived_at is null;
  if p_stage = 'godkand' then
    if not found then raise exception 'Välj vilken maskin bokningen gäller.' using errcode = '22023'; end if;
    is_open := r.rent_type = 'tillsvidare'; s := r.start_date::timestamptz; e := case when is_open then s + interval '799 days' else (r.end_date + 1)::timestamptz end;
    if exists (select 1 from public.calendar_events c where c.machine_id = m.id and c.cancelled_at is null and c.kind in ('rental', 'service', 'reserved') and c.starts_at < e and c.ends_at > s) then
      raise exception 'Maskinen är redan upptagen under den tiden.' using errcode = 'P0001';
    end if;
    -- the MR C 30: the rotary head / drifter named on the first line of the request (modules/drill-units.js) is reserved for the same days
    line := split_part(r.details, E'\n', 1);
    if m.model_code = 'MRC30' and line like 'Borraggregat: %' then
      for code, words in select * from (values ('ID800', 'id 800'), ('MA5002ID', 'ma 500/2 id')) as v(c, w) loop
        continue when position(words in lower(line)) = 0;
        continue when not exists (select 1 from public.machines where model_code = code and archived_at is null);
        select x.id into unit from public.machines x where x.model_code = code and x.archived_at is null
           and not exists (select 1 from public.calendar_events c where c.machine_id = x.id and c.cancelled_at is null and c.kind in ('rental', 'service', 'reserved') and c.starts_at < e and c.ends_at > s)
         order by x.seq limit 1;
        if unit is null then
          select number into u from public.machines where model_code = code and archived_at is null order by seq limit 1;
          raise exception '% är redan upptagen under den tiden.', u.number using errcode = 'P0001';
        end if;
        extra := extra || unit;
      end loop;
    end if;
    insert into public.calendar_events (machine_id, kind, title, note, starts_at, ends_at, all_day, open_ended)
    values (m.id, 'reserved', 'Bokning', 'Förfrågan ' || p_id || case when m.model_code = 'MRC30' and line like 'Borraggregat: %' then E'\n' || left(line, 200) else '' end, s, e, true, is_open) returning id into ev;
    if cardinality(extra) > 0 then
      update public.calendar_events set group_id = ev where id = ev;
      insert into public.calendar_events (machine_id, kind, title, note, starts_at, ends_at, all_day, open_ended, group_id)
      select x, 'reserved', 'Bokning', 'Förfrågan ' || p_id || ' (till ' || m.number || ')', s, e, true, is_open, ev from unnest(extra) as x;
    end if;
    update public.booking_requests set machine_id = m.id, model_code = m.model_code, event_id = ev where id = p_id;
    perform public.notice_for(r.user_id, 'approved', 'Vi har godkänt din bokning', format('%s är bokad åt dig från %s. En mekaniker kontrollerar utrustningen innan den skickas ut. Du får en notis när den har skickats. Manualer finns nu på maskinens sida.', m.number, r.start_date), '#/m/' || m.number, 'approved:' || p_id);
  elsif p_stage = 'avvisad' then
    perform public.notice_for(r.user_id, 'declined', 'Vi kan tyvärr inte erbjuda den här bokningen', 'Kontakta oss gärna så hittar vi en annan lösning.', '', 'declined:' || p_id);
  elsif p_stage = 'skickad' then
    perform public.notice_for(r.user_id, 'sent', 'Din maskin är skickad', format('%s har lämnat verkstaden.', coalesce(m.number, 'Maskinen')), case when m.number is not null then '#/m/' || m.number else '' end, 'sent:' || p_id);
  elsif p_stage = 'uthyrd' then
    if r.event_id is not null then update public.calendar_events set kind = 'rental', starts_at = least(starts_at, now() - interval '1 minute'), all_day = false where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;       -- the machine is out now, whatever day was booked
  elsif p_stage = 'aterlamnad' then
    if r.event_id is not null then update public.calendar_events set starts_at = least(starts_at, now() - interval '1 minute'), ends_at = now(), open_ended = false, all_day = false where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;
  elsif p_stage = 'avslutad' then
    if r.machine_id is not null then update public.machines set released_at = now() where id = r.machine_id; end if;
    update public.machines set released_at = now() where id in (select machine_id from public.calendar_events where group_id = r.event_id and cancelled_at is null);
    perform public.notice_for(r.user_id, 'closed', 'Tack för hyran', 'Maskinen har kontrollerats. Din tillgång till manualer och position har avslutats.', '', 'closed:' || p_id, false);
  elsif p_stage = 'avbruten' then
    if r.event_id is not null then update public.calendar_events set cancelled_at = now() where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;
  end if;
  update public.booking_requests set status = p_stage, staff_note = left(coalesce(nullif(trim(p_note), ''), staff_note), 1000), updated_at = now() where id = p_id;
  perform public.audit_append('request.stage', 'booking_requests', p_id::text, jsonb_build_object('from', r.status, 'to', p_stage));
end $$;

commit;

-- ======== live-sweep.sql ========
-- The rest of the bug sweep (2026-12-23): past bookings and the responsible mechanic are the administrator's to change, staff cannot take a
-- colleague's name, an approval must be for the model that was asked for, and the contact details are no longer readable without a label.
-- Safe to run more than once. No data is touched.
begin;

create or replace function public.set_booking_stage(p_id uuid, p_stage text, p_machine uuid default null, p_note text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.booking_requests; m public.machines; ev uuid; s timestamptz; e timestamptz; ok boolean; is_open boolean;
        u record; unit uuid; code text; words text; line text; extra uuid[] := '{}';
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select * into r from public.booking_requests where id = p_id for update;
  if not found then raise exception 'Förfrågan finns inte.' using errcode = 'P0002'; end if;
  if p_stage = r.status then                                -- same step again: only the note
    update public.booking_requests set staff_note = left(coalesce(nullif(trim(p_note), ''), staff_note), 1000), updated_at = now() where id = p_id;
    return;
  end if;
  ok := (r.status, p_stage) in (('ny', 'godkand'), ('ny', 'avvisad'), ('godkand', 'kontroll_klar'), ('kontroll_klar', 'skickad'), ('godkand', 'skickad'), ('skickad', 'uthyrd'), ('kontroll_klar', 'uthyrd'),
                                ('uthyrd', 'aterlamnad'), ('skickad', 'aterlamnad'), ('aterlamnad', 'pa_kontroll'), ('aterlamnad', 'avslutad'), ('pa_kontroll', 'avslutad'))
        or (p_stage = 'avbruten' and r.status in ('ny', 'godkand', 'kontroll_klar', 'skickad'));
  if not ok then raise exception 'Det går inte att gå från % till %.', r.status, p_stage using errcode = 'P0001'; end if;
  if p_stage = 'godkand' and not public.is_admin() then raise exception 'Bara en administratör kan godkänna en bokning.' using errcode = '42501'; end if;
  select * into m from public.machines where id = coalesce(p_machine, r.machine_id) and archived_at is null;
  if p_stage = 'godkand' then
    if not found then raise exception 'Välj vilken maskin bokningen gäller.' using errcode = '22023'; end if;
    if m.model_code <> r.model_code then raise exception 'Den valda maskinen är av en annan modell än den som efterfrågades.' using errcode = '22023'; end if;
    is_open := r.rent_type = 'tillsvidare'; s := r.start_date::timestamptz; e := case when is_open then s + interval '799 days' else (r.end_date + 1)::timestamptz end;
    if exists (select 1 from public.calendar_events c where c.machine_id = m.id and c.cancelled_at is null and c.kind in ('rental', 'service', 'reserved') and c.starts_at < e and c.ends_at > s) then
      raise exception 'Maskinen är redan upptagen under den tiden.' using errcode = 'P0001';
    end if;
    -- the MR C 30: the rotary head / drifter named on the first line of the request (modules/drill-units.js) is reserved for the same days
    line := split_part(r.details, E'\n', 1);
    if m.model_code = 'MRC30' and line like 'Borraggregat: %' then
      for code, words in select * from (values ('ID800', 'id 800'), ('MA5002ID', 'ma 500/2 id')) as v(c, w) loop
        continue when position(words in lower(line)) = 0;
        continue when not exists (select 1 from public.machines where model_code = code and archived_at is null);
        select x.id into unit from public.machines x where x.model_code = code and x.archived_at is null
           and not exists (select 1 from public.calendar_events c where c.machine_id = x.id and c.cancelled_at is null and c.kind in ('rental', 'service', 'reserved') and c.starts_at < e and c.ends_at > s)
         order by x.seq limit 1;
        if unit is null then
          select number into u from public.machines where model_code = code and archived_at is null order by seq limit 1;
          raise exception '% är redan upptagen under den tiden.', u.number using errcode = 'P0001';
        end if;
        extra := extra || unit;
      end loop;
    end if;
    insert into public.calendar_events (machine_id, kind, title, note, starts_at, ends_at, all_day, open_ended)
    values (m.id, 'reserved', 'Bokning', 'Förfrågan ' || p_id || case when m.model_code = 'MRC30' and line like 'Borraggregat: %' then E'\n' || left(line, 200) else '' end, s, e, true, is_open) returning id into ev;
    if cardinality(extra) > 0 then
      update public.calendar_events set group_id = ev where id = ev;
      insert into public.calendar_events (machine_id, kind, title, note, starts_at, ends_at, all_day, open_ended, group_id)
      select x, 'reserved', 'Bokning', 'Förfrågan ' || p_id || ' (till ' || m.number || ')', s, e, true, is_open, ev from unnest(extra) as x;
    end if;
    update public.booking_requests set machine_id = m.id, model_code = m.model_code, event_id = ev where id = p_id;
    perform public.notice_for(r.user_id, 'approved', 'Vi har godkänt din bokning', format('%s är bokad åt dig från %s. En mekaniker kontrollerar utrustningen innan den skickas ut. Du får en notis när den har skickats. Manualer finns nu på maskinens sida.', m.number, r.start_date), '#/m/' || m.number, 'approved:' || p_id);
  elsif p_stage = 'avvisad' then
    perform public.notice_for(r.user_id, 'declined', 'Vi kan tyvärr inte erbjuda den här bokningen', 'Kontakta oss gärna så hittar vi en annan lösning.', '', 'declined:' || p_id);
  elsif p_stage = 'skickad' then
    perform public.notice_for(r.user_id, 'sent', 'Din maskin är skickad', format('%s har lämnat verkstaden.', coalesce(m.number, 'Maskinen')), case when m.number is not null then '#/m/' || m.number else '' end, 'sent:' || p_id);
  elsif p_stage = 'uthyrd' then
    if r.event_id is not null then update public.calendar_events set kind = 'rental', starts_at = least(starts_at, now() - interval '1 minute'), all_day = false where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;       -- the machine is out now, whatever day was booked
  elsif p_stage = 'aterlamnad' then
    if r.event_id is not null then update public.calendar_events set starts_at = least(starts_at, now() - interval '1 minute'), ends_at = now(), open_ended = false, all_day = false where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;
  elsif p_stage = 'avslutad' then
    if r.machine_id is not null then update public.machines set released_at = now() where id = r.machine_id; end if;
    update public.machines set released_at = now() where id in (select machine_id from public.calendar_events where group_id = r.event_id and cancelled_at is null);
    perform public.notice_for(r.user_id, 'closed', 'Tack för hyran', 'Maskinen har kontrollerats. Din tillgång till manualer och position har avslutats.', '', 'closed:' || p_id, false);
  elsif p_stage = 'avbruten' then
    if r.event_id is not null then update public.calendar_events set cancelled_at = now() where (id = r.event_id or group_id = r.event_id) and cancelled_at is null; end if;
  end if;
  update public.booking_requests set status = p_stage, staff_note = left(coalesce(nullif(trim(p_note), ''), staff_note), 1000), updated_at = now() where id = p_id;
  perform public.audit_append('request.stage', 'booking_requests', p_id::text, jsonb_build_object('from', r.status, 'to', p_stage));
end $$;

-- WHO MAY CHANGE WHAT, beyond what the column grants can say. current_user is 'authenticated' only for what a signed-in person writes directly;
-- the database's own functions (the booking stages among them) run as their owner and are not stopped.
create or replace function public.calendar_events_past_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare edge timestamptz := now() - interval '1 day';
begin
  if current_user <> 'authenticated' or public.is_admin() then return new; end if;
  if old.ends_at < edge then raise exception 'Bara en administratör kan ändra en bokning som redan har avslutats.' using errcode = '42501'; end if;
  if (new.starts_at < edge and abs(extract(epoch from new.starts_at - old.starts_at)) > 86400) or (new.ends_at < edge and new.ends_at is distinct from old.ends_at) then
    raise exception 'Bara en administratör kan flytta en bokning bakåt i tiden.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists calendar_events_past_guard_trg on public.calendar_events;
create trigger calendar_events_past_guard_trg before update on public.calendar_events for each row execute function public.calendar_events_past_guard();

create or replace function public.machines_assign_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user = 'authenticated' and new.assigned_to is distinct from old.assigned_to and not public.is_admin() then
    raise exception 'Bara en administratör kan byta ansvarig mekaniker.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists machines_assign_guard_trg on public.machines;
create trigger machines_assign_guard_trg before update on public.machines for each row execute function public.machines_assign_guard();

-- staff cannot take a colleague's name: signatures and messages show the name only
create or replace function public.profiles_name_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.id = auth.uid() and public.is_staff() and trim(new.display_name) <> '' and lower(trim(new.display_name)) <> lower(trim(old.display_name))
     and exists (select 1 from public.profiles p where p.id <> new.id and p.role in ('mechanic', 'admin') and lower(trim(p.display_name)) = lower(trim(new.display_name))) then
    raise exception 'Det namnet används redan av en kollega.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists profiles_name_guard_trg on public.profiles;
create trigger profiles_name_guard_trg before update of display_name on public.profiles for each row execute function public.profiles_name_guard();

revoke execute on function public.calendar_events_past_guard(), public.machines_assign_guard(), public.profiles_name_guard() from public, anon, authenticated;
-- the contact details are handed out with a scanned label (public_machine) or to a customer's own booking, not to whoever holds the public key
revoke execute on function public.public_contact() from public, anon;

commit;

-- ======== live-ma100.sql ========
-- MARINI MA 100 S 3R, the pneumatic drifter that is built on the MR-6 PN (rented together with it, like TE1000 on HEMH). Safe to run more than
-- once. Nothing is deleted.
begin;

-- equipment that is built on one machine model: it never moves, and it is rented together with that machine (the same list is in modules/equipment.js)
create or replace function public.built_on(p_model text) returns text language sql immutable set search_path = public, pg_temp as $$
  select case p_model when 'TE1000' then 'HEMH-20' when 'MA100S3R' then 'MR6PN' end
$$;
create or replace function public.built_on_name(p_model text) returns text language sql immutable set search_path = public, pg_temp as $$
  select case p_model when 'TE1000' then 'HEMH' when 'MA100S3R' then 'MR-6 PN' end
$$;
revoke execute on function public.built_on(text), public.built_on_name(text) from public, anon, authenticated;

insert into public.machine_models (code, name, manufacturer, category, notes, options)
values ('MA100S3R', 'MA 100 S 3R', 'MARINI', 'utrustning', 'Tryckluftsdriven borrhammare (topphammare) som sitter fast på borrvagnen MARINI MR-6 PN, för konsolidering med självborrande stag och bergbultning. Spolning med luft och vatten samt injektering genom svivel. Luftflöde slag 4 500 l/min. Luftflöde rotation 2 500 l/min. Slagfrekvens 2 800 slag/min. Slagenergi 180 Nm. Slageffekt 8 kW. Hyrs ut ihop med MR-6 PN.', '[]'::jsonb) on conflict (code) do nothing;
insert into public.machines (workshop_id, model_code, seq, number, name)
select w.id, 'MA100S3R', 1, 'MA100S3R-1', '' from (select id from public.workshops order by created_at limit 1) w
 where not exists (select 1 from public.machines where model_code = 'MA100S3R');
update public.machines set host_id = (select id from public.machines where model_code = 'MR6PN' and archived_at is null order by seq limit 1)
 where number = 'MA100S3R-1' and host_id is null;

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
        where e.host_id = p_machine and e.archived_at is null and mo.category = 'utrustning' and public.built_on(e.model_code) is null order by e.number loop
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
declare e record; h record; cur record; other record;
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select m.id, m.number, m.model_code, m.host_id, mo.category into e from public.machines m join public.machine_models mo on mo.code = m.model_code where m.id = p_equipment and m.archived_at is null;
  select m.id, m.number, m.model_code, mo.category, mo.manufacturer into h from public.machines m join public.machine_models mo on mo.code = m.model_code where m.id = p_host and m.archived_at is null;
  if e.id is null or h.id is null then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  if e.category <> 'utrustning' then raise exception 'Bara utrustning kan kopplas till en maskin.' using errcode = '22023'; end if;
  if h.category = 'utrustning' then raise exception 'Utrustning kan inte kopplas till annan utrustning.' using errcode = '22023'; end if;
  if public.built_on(e.model_code) is not null and (h.model_code <> public.built_on(e.model_code) or (e.host_id is not null and e.host_id <> h.id)) then
    raise exception '% sitter fast på % och kan inte flyttas.', (select name from public.machine_models where code = e.model_code), public.built_on_name(e.model_code) using errcode = '22023';
  end if;
  if e.model_code = 'ST5VC' and h.model_code <> 'ST5OV' then raise exception 'ST-5 VC vågcell passar bara på ST-5-maskiner.' using errcode = '22023'; end if;
  if e.model_code = 'DPV-H' and upper(h.manufacturer) <> 'HÄNY' then raise exception 'DPV-H dataloggern passar bara på Häny-maskiner.' using errcode = '22023'; end if;
  if e.model_code in ('ID800', 'MA5002ID') and h.model_code <> 'MRC30' then raise exception 'Rotatorn och borrhammaren passar bara på MARINI MR C 30.' using errcode = '22023'; end if;
  if e.model_code = 'FM-H' and h.model_code = 'ST5OV' then raise exception 'Flödesmätaren passar inte på ST-5.' using errcode = '22023'; end if;
  if e.model_code = 'FM-H' and upper(h.manufacturer) not in ('HÄNY', 'AHLM') then raise exception 'Flödesmätaren passar bara på Häny- och AHLM-maskiner.' using errcode = '22023'; end if;
  if e.host_id = h.id then return jsonb_build_object('ok', true, 'unchanged', true, 'equipment', e.number, 'host', h.number); end if;
  -- one of each kind per machine: the one that is there has to be taken off first, nothing is swapped by itself
  -- (the rotary head ID800 and the drifter MA5002ID share one place on the mast, so they count as the same kind)
  select id, number into other from public.machines where host_id = h.id and id <> e.id and archived_at is null
     and (model_code = e.model_code or (model_code in ('ID800', 'MA5002ID') and e.model_code in ('ID800', 'MA5002ID'))) limit 1;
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

create or replace function public.disconnect_equipment(p_equipment uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare old uuid;
begin
  if not public.is_staff() then raise exception 'inte behörig' using errcode = '42501'; end if;
  select host_id into old from public.machines where id = p_equipment;
  if old is null then return; end if;
  if exists (select 1 from public.machines where id = p_equipment and public.built_on(model_code) is not null) then
    raise exception '%', (select format('%s sitter fast på %s och kan inte kopplas loss.', mo.name, public.built_on_name(mo.code)) from public.machines x join public.machine_models mo on mo.code = x.model_code where x.id = p_equipment) using errcode = '22023';
  end if;
  update public.machines set host_id = null where id = p_equipment;
  perform public.connect_note(p_equipment, old, false);
end $$;

create or replace function public.create_booking_request(
  p_machine uuid, p_kind text, p_rent_type text, p_start date, p_end date, p_location text, p_details text,
  p_name text, p_company text, p_phone text, p_email text, p_preferred text, p_consent boolean)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); rid uuid; m record; ph text := trim(coalesce(p_phone, '')); em text := lower(trim(coalesce(p_email, ''))); nm text := left(trim(coalesce(p_name, '')), 80);
        who text; txt text;
begin
  if not public.is_customer() then raise exception 'inte behörig' using errcode = '42501'; end if;
  if not coalesce(p_consent, false) then raise exception 'Du måste godkänna att vi sparar uppgifterna för att kunna behandla förfrågan.' using errcode = '22023'; end if;
  if p_kind not in ('quote', 'book') or p_rent_type not in ('dag', 'vecka', 'tillsvidare') then raise exception 'ogiltig förfrågan' using errcode = '22023'; end if;
  if p_start is null or p_start < current_date - 1 or p_start > current_date + 730 then raise exception 'Startdatumet måste vara från och med i dag.' using errcode = '22023'; end if;
  if p_rent_type <> 'tillsvidare' and (p_end is null or p_end < p_start or p_end > p_start + 800) then raise exception 'Slutdatumet måste vara efter startdatumet.' using errcode = '22023'; end if;
  if ph <> '' and ph !~ '^\+?[0-9][0-9 ()-]{6,18}$' then raise exception 'Mobilnumret ser inte rätt ut (ange gärna landskod, t.ex. +46).' using errcode = '22023'; end if;
  if em <> '' and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-postadressen ser inte rätt ut.' using errcode = '22023'; end if;
  if em = '' then select lower(email) into em from public.profiles where id = uid; end if;
  if ph = '' and coalesce(p_preferred, 'email') = 'phone' then raise exception 'Ange ett nummer om vi ska ringa dig.' using errcode = '22023'; end if;
  if (select count(*) from public.booking_requests where user_id = uid and created_at > now() - interval '1 hour') >= 8 then raise exception 'Du har skickat många förfrågningar nyligen. Vänta en stund.' using errcode = 'P0001'; end if;
  select ma.id, ma.number, ma.model_code, mo.name as model_name, mo.category into m from public.machines ma join public.machine_models mo on mo.code = ma.model_code where ma.id = p_machine and ma.archived_at is null;
  if not found then raise exception 'Maskinen finns inte.' using errcode = 'P0002'; end if;
  if public.built_on(m.model_code) is not null then raise exception '% hyrs ut ihop med % - fråga efter %.', m.model_name, public.built_on_name(m.model_code), public.built_on_name(m.model_code) using errcode = '22023'; end if;
  insert into public.booking_requests (user_id, machine_id, model_code, kind, rent_type, start_date, end_date, location, details, contact_name, contact_phone, contact_email, company, preferred, consent_at)
  values (uid, m.id, m.model_code, p_kind, p_rent_type, p_start, case when p_rent_type = 'tillsvidare' then null else p_end end, left(trim(coalesce(p_location, '')), 200), left(trim(coalesce(p_details, '')), 2000),
          nm, ph, left(em, 254), left(trim(coalesce(p_company, '')), 80), case when p_preferred = 'phone' then 'phone' else 'email' end, now())
  returning booking_requests.id into rid;
  insert into public.customer_info (user_id, phone, company) values (uid, ph, left(trim(coalesce(p_company, '')), 80))
  on conflict (user_id) do update set phone = case when public.customer_info.phone = '' then excluded.phone else public.customer_info.phone end,
                                      company = case when public.customer_info.company = '' then excluded.company else public.customer_info.company end, updated_at = now();
  who := coalesce(nullif(nm, ''), em);
  txt := format(E'%s från %s%s\n\nMaskin: %s (%s)\nTyp: %s\nFrån: %s%s\nPlats: %s\nKontakt: %s%s\nFöredragen kontakt: %s\n\n%s\n\nÖppna appen: Maskinpark > Förfrågningar.',
         case when p_kind = 'book' then 'Bokningsförfrågan' else 'Begäran om offert' end, who, case when coalesce(p_company, '') <> '' then ' (' || trim(p_company) || ')' else '' end,
         m.number, m.model_name, p_rent_type, p_start, case when p_rent_type = 'tillsvidare' then ' tillsvidare' else ' till ' || p_end end,
         coalesce(nullif(trim(p_location), ''), '-'), coalesce(nullif(em, ''), '-'), case when ph <> '' then ', ' || ph else '' end,
         case when p_preferred = 'phone' then 'telefon' else 'e-post' end, coalesce(nullif(trim(p_details), ''), '(inget meddelande)'));
  insert into public.customer_outbox (to_admins, subject, body, sms)
  values (true, case when p_kind = 'book' then 'Ny bokningsförfrågan: ' else 'Ny offertförfrågan: ' end || m.number || ' (' || who || ')', txt,
          left(case when p_kind = 'book' then 'Bokningsförfrågan ' else 'Offertförfrågan ' end || m.number || ' från ' || who || case when ph <> '' then ', ' || ph else '' end, 300));
  perform public.audit_append('request.created', 'booking_requests', rid::text, jsonb_build_object('machine', m.number, 'kind', p_kind, 'rent_type', p_rent_type));
  return rid;
end $$;

commit;
