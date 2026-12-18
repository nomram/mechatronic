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
