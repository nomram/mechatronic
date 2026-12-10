// assistant - answers a signed-in staff member's question with the shared Groq key, so nobody has to paste their own.
//
//   POST { messages: [{role, content}], context: string, model?: string }   ->   { reply, model }
//
// The browser builds the CONTEXT (the fleet snapshot, the manual passages it found, catalogue matches) from data that person may
// already see; this function adds the system prompt, enforces limits, and talks to Groq. It cannot read the database for the question
// and it cannot change anything. The key lives in public.llm_api_keys (no client can read it; see schema.sql) and is tried in order -
// a 401 or 429 from Groq moves on to the next key. Prompts are never stored or logged here.
//
// Free-tier friendly: only allow-listed models, a hard cap on reply length and context size, and a per-person hourly limit.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { corsHeaders, json } from '../_shared/cors.js';
import { projectKeys } from '../_shared/keys.js';
import { countryFrom, isCountryAllowed, normalizeCountries, DEFAULT_ALLOWED, hashIp } from '../_shared/geo.js';
import { buildGroqBody, replyFrom, GROQ_URL } from '../_shared/assistant-core.js';

const env = (k: string) => Deno.env.get(k) ?? '';
const keys = projectKeys(env);
const service = createClient(env('SUPABASE_URL'), keys.secret, { auth: { persistSession: false } });
const HOURLY_LIMIT = 40;                       // questions per person per hour

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin') ?? '', env('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POST only' }, cors);
  const okOrigins = env('ALLOWED_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean);
  if (okOrigins.length && !okOrigins.includes(req.headers.get('origin') ?? '')) return json(403, { error: 'origin not allowed' }, cors);

  // who is asking: an active mechanic or admin
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const asUser = createClient(env('SUPABASE_URL'), keys.publishable, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: who } = token ? await asUser.auth.getUser(token) : { data: null };
  const { data: me } = who?.user ? await service.from('profiles').select('role, active').eq('id', who.user.id).maybeSingle() : { data: null };
  if (!me || !me.active || !['mechanic', 'admin'].includes(me.role)) return json(403, { error: 'inte behörig' }, cors);

  const { data: cs } = await service.from('settings').select('value').eq('key', 'allowed_countries').maybeSingle();
  const allowed = normalizeCountries(cs?.value).length ? normalizeCountries(cs?.value) : (cs?.value?.length === 0 ? [] : DEFAULT_ALLOWED);
  if (!isCountryAllowed(countryFrom(req.headers), allowed, { onUnknown: 'deny' })) return json(403, { error: 'Åtkomst nekad från den här platsen.' }, cors);

  // hourly limit per person (rows in login_attempts keyed by a hash of the user id; nothing about the question is stored)
  const key = 'a:' + await hashIp(who!.user!.id, env('THROTTLE_SALT') || 'change-me');
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await service.from('login_attempts').select('id', { count: 'exact', head: true }).eq('key_hash', key).gte('at', since);
  if ((count ?? 0) >= HOURLY_LIMIT) return json(429, { error: 'Du har ställt många frågor den senaste timmen. Vänta en stund.', code: 'ratelimit' }, cors);

  let body: { messages?: unknown; context?: unknown; model?: unknown };
  try { body = await req.json(); } catch { return json(400, { error: 'bad request' }, cors); }
  let groqBody;
  try { groqBody = buildGroqBody({ messages: body.messages as never, context: String(body.context ?? ''), model: String(body.model ?? '') }); }
  catch { return json(400, { error: 'tom eller ogiltig fråga' }, cors); }

  const { data: keys } = await service.from('llm_api_keys').select('api_key').order('id');
  if (!keys || !keys.length) return json(503, { error: 'Assistenten är inte inställd än. En administratör lägger in en Groq-nyckel under Admin.', code: 'nokey' }, cors);

  await service.from('login_attempts').insert({ key_hash: key, ok: false });
  let lastStatus = 0;
  for (const k of keys) {
    let res: Response;
    try {
      res = await fetch(GROQ_URL, { method: 'POST', headers: { Authorization: `Bearer ${k.api_key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(groqBody), signal: AbortSignal.timeout(45000) });
    } catch { lastStatus = 0; continue; }
    lastStatus = res.status;
    if (res.status === 401 || res.status === 429 || res.status >= 500) continue;          // try the next key
    const data = await res.json().catch(() => null);
    const reply = res.ok ? replyFrom(data) : '';
    if (!reply) return json(502, { error: 'Assistenten gav inget svar. Försök igen.' }, cors);
    return json(200, { reply, model: groqBody.model }, cors);
  }
  return json(lastStatus === 429 ? 429 : 502, { error: lastStatus === 429 ? 'Gratisgränsen för assistenten är nådd för stunden. Försök igen om en minut.' : 'Assistenten kunde inte nås just nu.', code: lastStatus === 429 ? 'ratelimit' : 'upstream' }, cors);
});
