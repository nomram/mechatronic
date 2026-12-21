-- HEMH1000-20: the owner's manual as the model's own manual ("Manual"), and the G2B remote control guide as a second document.
-- The decryption keys are NOT in the repository: they are added separately (manual_keys / document_keys). Safe to run more than once.
update public.machine_models set manual_path = 'manuals/HEMH-20', manual_public = false where code = 'HEMH-20';

insert into public.model_documents (code, model_code, path, title, position)
select 'HEMH20-REMOTE', 'HEMH-20', 'manuals/HEMH-REMOTE', 'Fjärrkontroll G2B (snabbguide)', 2
where exists (select 1 from public.machine_models where code = 'HEMH-20')
on conflict (code) do update set path = excluded.path, title = excluded.title, position = excluded.position, archived_at = null;
