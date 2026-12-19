-- The flow meter (FM-H) has its document listed (FMH-FLODE -> manuals/IC-FLODESMATARE) but no key, so it cannot be opened. The files are the same
-- encrypted files the IC machines already use, so they are opened with the same key: copy it. Idempotent.
insert into public.document_keys (code, key_b64)
select 'FMH-FLODE', k.key_b64 from public.document_keys k where k.code = 'IC310-FLODE'
on conflict (code) do nothing;
