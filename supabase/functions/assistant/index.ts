// assistant - answers a signed-in staff member's question with the shared Groq key, so nobody has to paste their own.
//
//   POST { messages: [{role, content}], context: string, model?: string ('auto' or an id), effort?: 'none'|'low'|'medium'|'high', actions?: boolean }
//        ->   { reply, model, quota }          (quota = what is left of today's free Groq quota, see assistant-core.js quotaSummary)
//   POST { quota: true }   ->   { quota }       (only the meter, costs nothing)
//
// The browser builds the CONTEXT (the fleet snapshot, the manual passages it found, catalogue matches) from data that person may
// already see; this function adds the system prompt, enforces limits, and talks to Groq. It cannot read the database for the question
// and it cannot change anything. The key lives in public.llm_api_keys (no client can read it; see schema.sql) and is tried in order -
// a 401 or 429 from Groq moves on to the next key. Prompts are never stored or logged here.
//
// Free-tier friendly: only allow-listed models, a hard cap on reply length and context size, and a per-person hourly limit. Every answer
// is counted per key and model per day (public.llm_usage); a model whose free quota is used up is skipped, and when a model or key fails
// the next one is tried, so one full bucket never leaves the person without an answer.

import { createClient } from 'npm:@supabase/supabase-js@2.117.3';
import { corsHeaders, json } from '../_shared/cors.js';
import { projectKeys } from '../_shared/keys.js';
import { countryFrom, isCountryAllowed, normalizeCountries, DEFAULT_ALLOWED, hashIp } from '../_shared/geo.js';
import { buildGroqBody, replyFrom, tokensFrom, planChain, classifyFailure, finalFailure, quotaSummary, quotaDay, GROQ_URL, MODEL_CATALOG } from '../_shared/assistant-core.js';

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

  let body: { messages?: unknown; context?: unknown; model?: unknown; effort?: unknown; actions?: unknown; quota?: unknown };
  try { body = await req.json(); } catch { return json(400, { error: 'bad request' }, cors); }

  const { data: keyRows } = await service.from('llm_api_keys').select('id, api_key').order('id');
  const apiKeys = keyRows ?? [];
  const today = quotaDay();
  // what has been counted today, per key and model
  const { data: usageRows } = await service.from('llm_usage').select('key_id, model, requests, tokens').eq('day', today);
  const usage = usageRows ?? [];
  const quotaNow = () => {
    const sum = new Map<string, { model: string; requests: number; tokens: number }>();
    for (const u of usage) { const e = sum.get(u.model) ?? { model: u.model, requests: 0, tokens: 0 }; e.requests += Number(u.requests); e.tokens += Number(u.tokens); sum.set(u.model, e); }
    return quotaSummary([...sum.values()], apiKeys.length);
  };
  const used = (keyId: number, model: string) => usage.find((u) => u.key_id === keyId && u.model === model);
  const fullFor = (keyId: number, model: string) => {                    // this key's bucket for this model is used up for today
    const info = MODEL_CATALOG.find((m) => m.id === model); const u = used(keyId, model);
    return !!info && !!u && (Number(u.requests) >= info.rpd || Number(u.tokens) >= info.tpd - 3000);
  };

  if (body.quota === true) return json(200, { quota: quotaNow(), keys: apiKeys.length }, cors);
  if (!apiKeys.length) return json(503, { error: 'Assistenten är inte inställd än. En administratör lägger in en Groq-nyckel under Admin.', code: 'nokey' }, cors);

  const wantActions = body.actions === true;
  let first;
  try { first = buildGroqBody({ messages: body.messages as never, context: String(body.context ?? ''), model: String(body.model ?? ''), effort: String(body.effort ?? ''), actions: wantActions }); }
  catch { return json(400, { error: 'tom eller ogiltig fråga' }, cors); }

  await service.from('login_attempts').insert({ key_hash: key, ok: false });
  const attempts: { kind: string }[] = [];
  const chain = planChain(String(body.model ?? ''));
  // models first (the chosen one, then the catalogue order), and for each model every key that still has room
  for (const model of chain) {
    const groqBody = model === first.model ? first : buildGroqBody({ messages: body.messages as never, context: String(body.context ?? ''), model, effort: String(body.effort ?? ''), actions: wantActions });
    for (const k of apiKeys) {
      if (fullFor(k.id, model)) { attempts.push({ kind: 'ratelimit' }); continue; }
      let res: Response;
      try {
        res = await fetch(GROQ_URL, { method: 'POST', headers: { Authorization: `Bearer ${k.api_key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(groqBody), signal: AbortSignal.timeout(45000) });
      } catch { attempts.push({ kind: 'upstream' }); continue; }
      if (!res.ok) {
        const f = classifyFailure(res.status, (await res.text().catch(() => '')).slice(0, 400));
        attempts.push({ kind: f.kind });
        if (f.kind === 'ratelimit') {                                    // Groq says it is full: remember that for today so nobody waits for the next 429
          const info = MODEL_CATALOG.find((m) => m.id === model); const u = used(k.id, model);
          if (info && res.headers.get('retry-after') && Number(res.headers.get('retry-after')) > 120) { if (u) u.requests = Math.max(Number(u.requests), info.rpd); else usage.push({ key_id: k.id, model, requests: info.rpd, tokens: 0 }); }
        }
        continue;
      }
      const data = await res.json().catch(() => null);
      const reply = replyFrom(data);
      if (!reply) { attempts.push({ kind: 'upstream' }); continue; }
      const tokens = tokensFrom(data);
      await service.rpc('llm_usage_add', { p_key: k.id, p_model: model, p_tokens: tokens });
      const u = used(k.id, model); if (u) { u.requests = Number(u.requests) + 1; u.tokens = Number(u.tokens) + tokens; } else usage.push({ key_id: k.id, model, requests: 1, tokens });
      return json(200, { reply, model, effort: groqBody.reasoning_effort, fellBack: model !== (first.model), quota: quotaNow() }, cors);
    }
  }
  const fail = finalFailure(attempts);
  return json(fail.code === 'ratelimit' ? 429 : fail.code === 'badkey' ? 502 : 502, { error: fail.error, code: fail.code, quota: quotaNow() }, cors);
});
