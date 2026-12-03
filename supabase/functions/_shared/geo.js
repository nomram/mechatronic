// Country allow-list helpers (default Sweden + Norway, changeable by an admin in the app's settings).
//
// HONEST LIMITS: this runs in the Edge Functions (login, password reset, subscriptions, mail) and in the app. The
// database's own REST API is reachable from anywhere, so this is a layer, not a wall - the real access control is the
// login and row level security. The country comes from a header the platform's proxy adds; which header Supabase's
// edge adds in production must be verified once after deploy (the `login-gate` function exposes /check for that), and
// an unknown country is handled by the `onUnknown` policy below rather than guessed.

export const DEFAULT_ALLOWED = ['SE', 'NO'];

const COUNTRY_HEADERS = ['cf-ipcountry', 'x-vercel-ip-country', 'x-country-code', 'x-appengine-country', 'cloudfront-viewer-country'];

export function countryFrom(headers) {
  const get = (n) => (typeof headers.get === 'function' ? headers.get(n) : headers[n]);
  for (const name of COUNTRY_HEADERS) {
    const v = String(get(name) || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(v) && v !== 'XX' && v !== 'T1') return v;   // XX = unknown, T1 = Tor (Cloudflare codes)
  }
  return '';
}

export function clientIp(headers) {
  const get = (n) => (typeof headers.get === 'function' ? headers.get(n) : headers[n]);
  const direct = String(get('cf-connecting-ip') || get('x-real-ip') || '').trim();
  if (direct) return direct.slice(0, 64);
  return String(get('x-forwarded-for') || '').split(',')[0].trim().slice(0, 64) || 'unknown';
}

export function normalizeCountries(list) {
  const out = [...new Set((Array.isArray(list) ? list : String(list || '').split(/[\s,;]+/))
    .map((c) => String(c).trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)))];
  return out;
}

/**
 * @param {string} country  '' when unknown
 * @param {string[]} allowed
 * @param {{onUnknown?: 'allow'|'deny'}} [opts]  logins use 'deny' (a missing header must not open the door), the public page uses 'allow'
 */
export function isCountryAllowed(country, allowed, { onUnknown = 'deny' } = {}) {
  const list = normalizeCountries(allowed);
  if (!list.length) return true;           // an empty list means "no restriction" - the admin turned the filter off
  if (!country) return onUnknown === 'allow';
  return list.includes(country);
}

/** A stable, non-reversible id for an IP address, so attempts can be counted without keeping the address itself. */
export async function hashIp(ip, salt) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}|${ip}`));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}
