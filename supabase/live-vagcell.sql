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
