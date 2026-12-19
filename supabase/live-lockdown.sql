-- Security audit 2026-12-19: take the catalogue search away from anon (it already checks is_staff() inside). Idempotent.
revoke execute on function public.search_products(text, int) from public, anon;
grant execute on function public.search_products(text, int) to authenticated;
