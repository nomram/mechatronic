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
