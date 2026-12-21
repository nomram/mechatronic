-- Groq's free plan limits the requests a MINUTE for a key (10), so every attempt is noted for ten minutes; the day is counted in llm_usage.
create table if not exists public.llm_calls (
  id bigserial primary key,
  key_id bigint not null,
  at timestamptz not null default now()
);
create index if not exists llm_calls_at_idx on public.llm_calls (at);
alter table public.llm_calls enable row level security;
revoke all on public.llm_calls from public, anon, authenticated;
grant select on public.llm_calls to service_role;
create or replace function public.llm_call_note(p_key bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.llm_calls (key_id) values (p_key);
  delete from public.llm_calls where at < now() - interval '10 minutes';
end $$;
revoke all on function public.llm_call_note(bigint) from public, anon, authenticated;
grant execute on function public.llm_call_note(bigint) to service_role;
