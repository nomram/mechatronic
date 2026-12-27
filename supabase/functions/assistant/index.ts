// assistant - answers a signed-in staff member's question with the shared Groq key, so nobody has to paste their own.
//
//   POST { messages: [{role, content}], context: string, model?: string ('auto' or an id), effort?: 'none'|'low'|'medium'|'high', actions?: boolean }
//        ->   { reply, model, quota }          (quota = what is left of today's free Groq quota, see assistant-core.js quotaSummary)
//   POST { agent: true, messages, context, model, effort, actions, rounds: [{plan, results}] }     (staff; see assistant-agent.js)
//        ->   { reply, ... } or { plan: {tanke, steg}, ... }: lookups the browser does with the person's own rights before it asks again
//   POST { look: { images: [data:image/...], question, hint } }   ->   { reply }   (staff: a picture described in words; it is not stored)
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
import { takePlace, giveBack, within } from '../_shared/daily-limit.js';
import { countryFrom, isCountryAllowed, normalizeCountries, DEFAULT_ALLOWED, hashIp } from '../_shared/geo.js';
import { buildAgentBody, buildLookBody, cleanRounds, planFrom, VISION_MODEL } from '../_shared/assistant-agent.js';
import { CUSTOMER_PROMPT, FREE_PLAN, buildGroqBody, replyFrom, tokensFrom, planChain, classifyFailure, finalFailure, quotaSummary, quotaDay, GROQ_URL, MODEL_CATALOG } from '../_shared/assistant-core.js';

const env = (k: string) => Deno.env.get(k) ?? '';
const keys = projectKeys(env);
const service = createClient(env('SUPABASE_URL'), keys.secret, { auth: { persistSession: false } });
const HOURLY_LIMIT = 40;                       // questions per person per hour
const HOURLY_STEPS = 140;                      // the further requests those questions may need (lookups, pictures)

// a customer's day is the Stockholm calendar day
const stockholmDay = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });

// What a customer's question is answered from, built HERE from what that person may see (never taken from the browser): the park's availability and their own bookings.
async function customerContext(asUser: ReturnType<typeof createClient>): Promise<string> {
  const [park, reqs] = await Promise.all([asUser.rpc('customer_park'), asUser.rpc('my_requests')]);
  const parkLines = (Array.isArray(park.data) ? park.data : []).slice(0, 80).map((m: Record<string, any>) => `- ${m.number} ${m.model_name}: ${m.state?.state}${m.state?.why ? ' (' + m.state.why + ')' : ''}${m.state?.until ? ' till ' + String(m.state.until).slice(0, 10) : ''}${m.state?.open ? ' tillsvidare' : ''}`);
  const reqLines = (Array.isArray(reqs.data) ? reqs.data : []).slice(0, 20).map((r: Record<string, any>) => `- ${r.machine_number || r.model_name}: ${r.kind === 'book' ? 'bokning' : 'offertförfrågan'}, ${r.rent_type}, ${r.start_date}${r.end_date ? ' - ' + r.end_date : ' tillsvidare'}, steg: ${r.status}`);
  return `NU: ${stockholmDay(new Date())}\nMASKINPARK (tillgänglighet):\n${parkLines.join('\n') || '(tom)'}\nKUNDENS BOKNINGAR:\n${reqLines.join('\n') || '(inga)'}`;
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin') ?? '', env('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POST only' }, cors);
  const okOrigins = env('ALLOWED_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean);
  if (okOrigins.length && !okOrigins.includes(req.headers.get('origin') ?? '')) return json(403, { error: 'origin not allowed' }, cors);

  // who is asking: an active mechanic or admin - or a customer (användare / partner), who gets the read-only customer assistant and a daily limit
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const asUser = createClient(env('SUPABASE_URL'), keys.publishable, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: who } = token ? await asUser.auth.getUser(token) : { data: null };
  const { data: me } = who?.user ? await service.from('profiles').select('role, active, partner').eq('id', who.user.id).maybeSingle() : { data: null };
  const isCustomer = !!me && me.active && me.role === 'user';
  if (!me || !me.active || !(['mechanic', 'admin'].includes(me.role) || isCustomer)) return json(403, { error: 'inte behörig' }, cors);

  const { data: cs } = await service.from('settings').select('value').eq('key', 'allowed_countries').maybeSingle();
  const allowed = normalizeCountries(cs?.value).length ? normalizeCountries(cs?.value) : (cs?.value?.length === 0 ? [] : DEFAULT_ALLOWED);
  if (!isCountryAllowed(countryFrom(req.headers), allowed, { onUnknown: 'deny' })) return json(403, { error: 'Åtkomst nekad från den här platsen.' }, cors);

  if (Number(req.headers.get('content-length') ?? 0) > 3_300_000) return json(413, { error: 'Bilden är för stor.' }, cors);
  let body: { messages?: unknown; context?: unknown; model?: unknown; effort?: unknown; actions?: unknown; quota?: unknown; passages?: unknown; agent?: unknown; rounds?: unknown; look?: { images?: unknown; question?: unknown; hint?: unknown } };
  try { body = await req.json(); } catch { return json(400, { error: 'bad request' }, cors); }
  if (!body || typeof body !== 'object') return json(400, { error: 'bad request' }, cors);
  const look = !isCustomer && !!body.look && typeof body.look === 'object';
  const agent = !isCustomer && !look && body.agent === true;
  const rounds = agent ? cleanRounds(body.rounds as never) : [];

  // hourly limit per person (rows in login_attempts keyed by a hash of the user id; nothing about the question is stored). A question's own
  // follow-up requests are counted apart, so that one that needs three lookups does not cost three questions.
  const step = look || rounds.length > 0;
  const key = (step ? 's:' : 'a:') + await hashIp(who!.user!.id, env('THROTTLE_SALT') || 'change-me');
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await service.from('login_attempts').select('id', { count: 'exact', head: true }).eq('key_hash', key).gte('at', since);
  if ((count ?? 0) >= (step ? HOURLY_STEPS : HOURLY_LIMIT)) return json(429, { error: 'Du har ställt många frågor den senaste timmen. Vänta en stund.', code: 'ratelimit' }, cors);

  // customers: questions per day (användare 5, partner 10 - editable in Admin). Counted per person; nothing about the question is stored.
  const dayKey = 'q:' + await hashIp(who!.user!.id, env('THROTTLE_SALT') || 'change-me');
  let customerLeft = { limit: 0, used: 0 };
  if (isCustomer) {
    const { data: lim } = await service.from('settings').select('key, value').in('key', ['customer_assistant_limit', 'partner_assistant_limit']);
    const pick = (k: string, d: number) => { const v = Number((lim ?? []).find((r) => r.key === k)?.value); return Number.isFinite(v) && v >= 0 ? Math.floor(v) : d; };
    const limit = me.partner ? pick('partner_assistant_limit', 10) : pick('customer_assistant_limit', 5);
    const { data: rows } = await service.from('login_attempts').select('at').eq('key_hash', dayKey).gte('at', new Date(Date.now() - 36 * 3600_000).toISOString());
    const today = stockholmDay(new Date());
    customerLeft = { limit, used: (rows ?? []).filter((r) => stockholmDay(new Date(r.at)) === today).length };
    if (body.quota === true) return json(200, { customer: customerLeft }, cors);
    if (customerLeft.used >= limit) return json(429, { error: `Du har ställt dina ${limit} frågor för i dag. Försök igen i morgon, eller kontakta oss.`, code: 'dailylimit', customer: customerLeft }, cors);
  }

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
  // the free plan's limits are for the whole key: 1 000 requests a day over all models, 10 a minute (every attempt counts, for every person in the app)
  const keyToday = (keyId: number) => usage.filter((u) => u.key_id === keyId).reduce((s, u) => s + Number(u.requests), 0);
  const { data: callRows } = await service.from('llm_calls').select('key_id').gte('at', new Date(Date.now() - 60_000).toISOString());
  const lastMinute = new Map<number, number>(); for (const c of callRows ?? []) lastMinute.set(c.key_id, (lastMinute.get(c.key_id) ?? 0) + 1);
  const fullFor = (keyId: number, model: string) => {                    // this key's bucket for this model is used up for today
    const info = MODEL_CATALOG.find((m) => m.id === model); const u = used(keyId, model);
    return !!info && !!u && (Number(u.requests) >= info.rpd || Number(u.tokens) >= info.tpd - 3000);
  };

  if (body.quota === true) return json(200, { quota: quotaNow(), keys: apiKeys.length }, cors);
  if (!apiKeys.length) return json(503, { error: 'Assistenten är inte inställd än. En administratör lägger in en Groq-nyckel under Admin.', code: 'nokey' }, cors);

  const wantActions = body.actions === true && !isCustomer;               // a customer's assistant never proposes actions
  const system = isCustomer ? CUSTOMER_PROMPT : null;
  const ctxText = isCustomer ? `${await customerContext(asUser)}\nMANUALUTDRAG (bara maskiner kunden har bokat):\n${String(body.passages ?? '').slice(0, 5000)}` : String(body.context ?? '');
  const build = (model: string) => look ? buildLookBody({ images: body.look!.images as never, question: String(body.look!.question ?? ''), hint: String(body.look!.hint ?? '') })
    : agent ? buildAgentBody({ messages: body.messages as never, context: ctxText, model, effort: String(body.effort ?? ''), actions: wantActions, rounds: rounds as never })
    : buildGroqBody({ messages: body.messages as never, context: ctxText, model, effort: String(body.effort ?? ''), actions: wantActions, system });
  let first;
  try { first = build(String(body.model ?? '')); }
  catch { return json(400, { error: look ? 'Bilden kunde inte användas. Prova en annan bild.' : 'tom eller ogiltig fråga' }, cors); }

  // taken before the question is asked: questions sent at the same moment count each other
  if (!(await takePlace(service, key, step ? HOURLY_STEPS : HOURLY_LIMIT, within(3600_000))).ok) return json(429, { error: 'Du har ställt många frågor den senaste timmen. Vänta en stund.', code: 'ratelimit' }, cors);
  // a customer's place for today is taken now, not after the answer: two questions at once must not both be "the last one"
  let placeId: number | null = null;
  if (isCustomer) {
    const place = await takePlace(service, dayKey, customerLeft.limit, (at: string) => stockholmDay(new Date(at)) === stockholmDay(new Date()));
    if (!place.ok) return json(429, { error: `Du har ställt dina ${customerLeft.limit} frågor för i dag. Försök igen i morgon, eller kontakta oss.`, code: 'dailylimit', customer: { ...customerLeft, used: customerLeft.limit } }, cors);
    placeId = place.id; customerLeft.used = place.used;
  }
  const attempts: { kind: string }[] = [];
  const chain = look ? [VISION_MODEL] : planChain(String(body.model ?? ''));      // only one model can see
  // models first (the chosen one, then the catalogue order), and for each model every key that still has room
  for (const model of chain) {
    const groqBody = model === first.model ? first : build(model);
    for (const k of apiKeys) {
      if (fullFor(k.id, model) || keyToday(k.id) >= FREE_PLAN.rpd) { attempts.push({ kind: 'ratelimit' }); continue; }
      if ((lastMinute.get(k.id) ?? 0) >= FREE_PLAN.rpm) { attempts.push({ kind: 'busy' }); continue; }
      lastMinute.set(k.id, (lastMinute.get(k.id) ?? 0) + 1);
      await service.rpc('llm_call_note', { p_key: k.id });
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
      const plan = agent ? planFrom(data) : null;
      const reply = plan ? '' : replyFrom(data);
      if (!reply && !plan) { attempts.push({ kind: 'upstream' }); continue; }
      const tokens = tokensFrom(data);
      await service.rpc('llm_usage_add', { p_key: k.id, p_model: model, p_tokens: tokens });
      const u = used(k.id, model); if (u) { u.requests = Number(u.requests) + 1; u.tokens = Number(u.tokens) + tokens; } else usage.push({ key_id: k.id, model, requests: 1, tokens });
      return json(200, { reply, plan: plan ?? undefined, model, effort: groqBody.reasoning_effort, fellBack: model !== (first.model), quota: isCustomer ? null : quotaNow(), customer: isCustomer ? customerLeft : undefined }, cors);
    }
  }
  if (placeId !== null) await giveBack(service, placeId);          // no answer came: it does not count
  const fail = look && !attempts.every((a) => a.kind === 'badkey') ? { code: 'look', error: 'Jag kunde inte titta på bilden just nu: modellen som ser bilder är full eller svarar inte. Försök igen om en minut.' } : finalFailure(attempts);
  return json(fail.code === 'ratelimit' ? 429 : fail.code === 'badkey' ? 502 : 502, { error: fail.error, code: fail.code, quota: quotaNow() }, cors);
});
