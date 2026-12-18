-- MASKINPARK - read-only security audit of the LIVE database. Paste into the SQL Editor (or `supabase db query --linked --read-only --file ...`).
-- Every row should say "ok". Anything else names what to fix. It changes nothing.

with checks as (
  select 1 as n, 'row level security is ON for every table in public' as what,
         case when not exists (select 1 from pg_tables t where t.schemaname = 'public' and not t.rowsecurity) then 'ok'
              else 'FIX - no RLS on: ' || (select string_agg(tablename, ', ') from pg_tables where schemaname = 'public' and not rowsecurity) end as status
  union all
  select 2, 'the anonymous role (not logged in) has NO privilege on any table',
         case when not exists (select 1 from information_schema.role_table_grants g where g.table_schema = 'public' and g.grantee = 'anon') then 'ok'
              else 'FIX - anon can touch: ' || (select string_agg(distinct table_name, ', ') from information_schema.role_table_grants where table_schema = 'public' and grantee = 'anon') end
  union all
  select 3, 'anon can execute ONLY the public functions (public_machine, public_contact, audit_head, keepalive_ping, get_manual_key, and the five customer-call functions help_available, request_help, attach_help_code, cancel_help_request, help_request_status)',
         case when not exists (select 1 from information_schema.routine_privileges r where r.routine_schema = 'public' and r.grantee = 'anon'
                                and r.routine_name not in ('public_machine', 'public_contact', 'audit_head', 'keepalive_ping', 'get_manual_key', 'help_available', 'request_help', 'attach_help_code', 'cancel_help_request', 'help_request_status')) then 'ok'
              else 'FIX - anon can run: ' || (select string_agg(distinct routine_name, ', ') from information_schema.routine_privileges where routine_schema = 'public' and grantee = 'anon' and routine_name not in ('public_machine', 'public_contact', 'audit_head', 'keepalive_ping', 'get_manual_key', 'help_available', 'request_help', 'attach_help_code', 'cancel_help_request', 'help_request_status')) end
  union all
  select 4, 'PUBLIC (everyone) has no execute right on the admin functions',
         case when not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
                                where s.nspname = 'public' and p.proname in ('create_machine', 'admin_set_role', 'import_products', 'verify_audit_chain', 'audit_append', 'bootstrap_first_admin', 'add_llm_key', 'remove_llm_key', 'llm_key_status', 'set_manual_key', 'apply_mirror_grants')
                                  and has_function_privilege('public', p.oid, 'execute')) then 'ok' else 'FIX - revoke execute from public' end
  union all
  select 5, 'nobody with an API role can UPDATE or DELETE audit_log',
         case when not exists (select 1 from information_schema.role_table_grants g where g.table_schema = 'public' and g.table_name = 'audit_log'
                                and g.grantee in ('anon', 'authenticated') and g.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')) then 'ok' else 'FIX - audit_log is writable' end
  union all
  select 6, 'audit_log has its append-only + hash-chain triggers',
         case when (select count(*) from pg_trigger where tgrelid = 'public.audit_log'::regclass and not tgisinternal) >= 3 then 'ok' else 'FIX - run schema.sql again' end
  union all
  select 7, 'users cannot UPDATE their own role / active flag (only display_name)',
         case when not exists (select 1 from information_schema.column_privileges c where c.table_schema = 'public' and c.table_name = 'profiles'
                                and c.grantee = 'authenticated' and c.privilege_type = 'UPDATE' and c.column_name <> 'display_name') then 'ok' else 'FIX - profiles has broader UPDATE grants' end
  union all
  select 8, 'SECURITY DEFINER functions pin their search_path',
         case when not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
                                where s.nspname = 'public' and p.prosecdef and not coalesce(p.proconfig::text, '') like '%search_path%') then 'ok'
              else 'FIX - unpinned: ' || (select string_agg(p.proname, ', ') from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.prosecdef and not coalesce(p.proconfig::text, '') like '%search_path%') end
  union all
  select 9, 'service records / templates / inspections are locked against edits (triggers present)',
         case when (select count(*) from pg_trigger where not tgisinternal and tgname in ('service_records_immutable', 'inspection_templates_lock', 'inspections_lock', 'inspection_items_lock')) = 4 then 'ok' else 'FIX - run schema.sql again' end
  union all
  select 10, 'at least one active administrator exists',
         case when exists (select 1 from public.profiles where role = 'admin' and active) then 'ok' else 'MISSING - run: select public.bootstrap_first_admin(''you@example.com'')' end
  union all
  select 11, 'no user is stuck without a role for more than a week (pending accounts)',
         case when not exists (select 1 from public.profiles where role = 'pending' and created_at < now() - interval '7 days') then 'ok' else 'CHECK - old pending accounts: assign a role or disable them' end
  union all
  select 12, 'the country allow-list is set (default SE, NO, DK, FI)',
         case when exists (select 1 from public.settings where key = 'allowed_countries' and jsonb_array_length(value) > 0) then 'ok' else 'CHECK - empty list means no country restriction' end
  union all
  select 13, 'the audit chain verifies end to end (run as admin in the app: Loggar > Granskningslogg > Verifiera kedjan)',
         case when (select count(*) from public.audit_log) > 0 then 'ok - ' || (select count(*) from public.audit_log) || ' rows; verify in the app' else 'CHECK - the log is empty' end
  union all
  select 15, 'the secret tables (Groq keys, manual and document keys) are unreadable through the API - no grant to anon or authenticated',
         case when not exists (select 1 from information_schema.role_table_grants g where g.table_schema = 'public' and g.table_name in ('llm_api_keys', 'manual_keys', 'document_keys') and g.grantee in ('anon', 'authenticated', 'public')) then 'ok' else 'FIX - a secret table is readable' end
  union all
  select 14, 'service tasks from the manual extract: how many are still unverified',
         case when not exists (select 1 from public.service_tasks where not verified and archived_at is null) then 'ok' else 'TODO - ' || (select count(*) from public.service_tasks where not verified and archived_at is null) || ' task(s) not yet checked against the manual' end
)
select n as "#", what, status from checks order by n;
