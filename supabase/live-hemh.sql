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
