-- MASKINPARK - creates the READ-ONLY database role used by the nightly backup mirror. Run once in the SQL Editor, AFTER schema.sql.
-- 1. Replace CHANGE-ME with a long random password (keep it - it goes into the GitHub secret SOURCE_DATABASE_URL, nowhere else).
-- 2. The connection string for the GitHub job is the *pooler* one (Project settings > Database > Connection pooling), with the user
--    "mirror_reader.<project-ref>" and this password. The job runs on IPv4, which the pooler supports and the direct host may not.
-- The role can only SELECT the tables listed in public.apply_mirror_grants(); it cannot write, and it cannot see login_attempts,
-- used_nonces or the Auth schema.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'mirror_reader') then
    create role mirror_reader login password 'CHANGE-ME' nosuperuser nocreatedb nocreaterole noinherit;
  end if;
end $$;
select public.apply_mirror_grants();
