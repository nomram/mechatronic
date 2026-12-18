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
