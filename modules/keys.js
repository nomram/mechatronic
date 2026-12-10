// The public Supabase key, as sent with a plain fetch. The new "publishable" keys (sb_publishable_...) are not tokens, so they travel in
// the apikey header only; the older anon key is also a valid bearer token and is sent as both.
export function publicKeyHeaders(key) {
  return String(key).startsWith('sb_') ? { apikey: key } : { apikey: key, Authorization: `Bearer ${key}` };
}
