// CORS for the Edge Functions: only the app's own origin(s) may call them from a browser. ALLOWED_ORIGINS is a
// comma-separated secret (e.g. "https://name.github.io"). A request with another Origin gets no CORS headers, so the
// browser refuses to hand the answer to that page. (CORS protects people, not the server: a script outside a browser
// ignores it - the real protections are auth, the throttle and the checks inside each function.)

export function corsHeaders(origin, allowedList) {
  const allowed = String(allowedList || '').split(',').map((s) => s.trim()).filter(Boolean);
  const base = {
    'Vary': 'Origin',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '600',
  };
  if (origin && allowed.includes(origin)) return { ...base, 'Access-Control-Allow-Origin': origin };
  return base;
}

export const json = (status, body, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });
