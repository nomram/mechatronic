-- Assistant quota: counts every question per Groq key and model, per day, so the app can show how much of the free quota is left and
-- the Edge Function can skip a model whose free quota for today is already used instead of waiting for Groq to refuse.
-- Safe to run more than once. Run it in the Supabase SQL editor (it is also part of schema.sql).

create table if not exists public.llm_usage (
  day date not null,
  key_id bigint not null,
  model text not null check (char_length(model) <= 80),
  requests integer not null default 0 check (requests >= 0),
  tokens bigint not null default 0 check (tokens >= 0),
  primary key (day, key_id, model)
);
alter table public.llm_usage enable row level security;
revoke all on public.llm_usage from public, anon, authenticated;
grant select on public.llm_usage to service_role;

-- called by the assistant function (service role only) after each answer: +1 question and the tokens it used
create or replace function public.llm_usage_add(p_key bigint, p_model text, p_tokens bigint default 0) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.llm_usage (day, key_id, model, requests, tokens)
  values ((now() at time zone 'utc')::date, p_key, left(p_model, 80), 1, greatest(coalesce(p_tokens, 0), 0))
  on conflict (day, key_id, model) do update set requests = public.llm_usage.requests + 1, tokens = public.llm_usage.tokens + excluded.tokens;
  delete from public.llm_usage where day < (now() at time zone 'utc')::date - 7;        -- a week of history is plenty
end $$;
revoke all on function public.llm_usage_add(bigint, text, bigint) from public, anon, authenticated;
grant execute on function public.llm_usage_add(bigint, text, bigint) to service_role;

-- what staff see: today's counted usage per model (summed over the keys) and how many keys share the load; no key is revealed
create or replace function public.llm_quota() returns table (model text, requests bigint, tokens bigint, keys bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_staff() then raise exception 'staff only' using errcode = '42501'; end if;
  return query
    select u.model, sum(u.requests)::bigint, sum(u.tokens)::bigint, (select count(*) from public.llm_api_keys)::bigint
    from public.llm_usage u
    where u.day = (now() at time zone 'utc')::date and exists (select 1 from public.llm_api_keys k where k.id = u.key_id)
    group by u.model
    union all
    select null::text, 0::bigint, 0::bigint, (select count(*) from public.llm_api_keys)::bigint where not exists (select 1 from public.llm_usage where day = (now() at time zone 'utc')::date);
end $$;
revoke all on function public.llm_quota() from public, anon;
grant execute on function public.llm_quota() to authenticated;
