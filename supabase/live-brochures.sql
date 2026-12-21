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
