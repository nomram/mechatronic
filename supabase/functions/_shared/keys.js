// Which API keys a function uses. Supabase has two generations: the new publishable / secret keys (given to functions as JSON objects
// keyed by name) and the older anon / service_role keys (deprecated, to be removed). The new ones win; the old ones still work.

function named(raw) {
  try {
    const all = JSON.parse(raw);
    const v = all.default || Object.values(all)[0];
    return typeof v === 'string' ? v : '';
  } catch { return ''; }
}

/** get = (name) => the environment value or ''. Returns { secret, publishable }. */
export function projectKeys(get) {
  return {
    secret: named(get('SUPABASE_SECRET_KEYS')) || get('SUPABASE_SERVICE_ROLE_KEY') || '',
    publishable: named(get('SUPABASE_PUBLISHABLE_KEYS')) || get('SUPABASE_ANON_KEY') || '',
  };
}
