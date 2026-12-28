-- From the security audit of 2026-12-28: deleting your own account asks when the PASSWORD was typed, not how old the token is.
-- Everything here is also in schema.sql. Safe to run more than once; it changes this one function and no data.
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
