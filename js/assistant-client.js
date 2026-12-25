// Talking to the language model from the browser with a PERSON'S OWN Groq key (stored only in this browser, sent only to Groq). The
// shared key lives on the server instead (supabase/functions/assistant) and is never visible to anyone. Both use the same request
// builder and the same fallback order, so the prompt, the model list and the size limits are identical.
import { buildGroqBody, replyFrom, tokensFrom, planChain, classifyFailure, finalFailure, quotaSummary, quotaDay, GROQ_URL, looksLikeGroqKey, DEFAULT_MODEL, MODELS, MODEL_CATALOG, AUTO, EFFORTS, DEFAULT_EFFORT, normalizeEffort, modelInfo } from '../supabase/functions/_shared/assistant-core.js';
import { buildAgentBody, buildLookBody, planFrom, VISION_MODEL } from '../supabase/functions/_shared/assistant-agent.js';
import { ApiError } from './api/errors.js';

const KEY = 'mp_groq_key';
const MODEL_KEY = 'mp_ai_model';
const EFFORT_KEY = 'mp_ai_effort';
const USAGE_KEY = 'mp_ai_usage';
const safe = (fn, fallback = '') => { try { return fn(); } catch { return fallback; } };

export const getPersonalKey = () => safe(() => localStorage.getItem(KEY) || '');
export const setPersonalKey = (k) => safe(() => { const v = String(k || '').trim(); if (!looksLikeGroqKey(v)) throw new Error('bad'); localStorage.setItem(KEY, v); });
export const clearPersonalKey = () => safe(() => localStorage.removeItem(KEY));
const BACKEND_KEY = 'mp_ai_backend';
/** 'auto' (offline model first, Groq as backup) | 'local' | 'groq' */
export const getBackendPref = () => { const v = safe(() => localStorage.getItem(BACKEND_KEY) || ''); return v === 'local' || v === 'groq' ? v : 'auto'; };
export const setBackendPref = (v) => safe(() => localStorage.setItem(BACKEND_KEY, v === 'local' || v === 'groq' ? v : 'auto'));
/** a model id or 'auto' (the default: best first, the next one when it is full or fails) */
export const getModel = () => { const m = safe(() => localStorage.getItem(MODEL_KEY) || ''); return MODELS.includes(m) ? m : AUTO; };
export const setModel = (m) => safe(() => localStorage.setItem(MODEL_KEY, MODELS.includes(m) ? m : AUTO));
export const getEffort = () => normalizeEffort(safe(() => localStorage.getItem(EFFORT_KEY) || ''));
export const setEffort = (e) => safe(() => localStorage.setItem(EFFORT_KEY, normalizeEffort(e)));
export { MODELS, MODEL_CATALOG, DEFAULT_MODEL, AUTO, EFFORTS, DEFAULT_EFFORT, modelInfo, looksLikeGroqKey };

// ---- the free quota of a personal key, counted in this browser (the shared key's is counted on the server) -----------------------------
function readUsage() {
  const u = safe(() => JSON.parse(localStorage.getItem(USAGE_KEY) || 'null'), null);
  return u && u.day === quotaDay() && u.models ? u : { day: quotaDay(), models: {} };
}
function addUsage(model, tokens) {
  const u = readUsage(); const m = u.models[model] || { requests: 0, tokens: 0 };
  m.requests += 1; m.tokens += tokens || 0; u.models[model] = m;
  safe(() => localStorage.setItem(USAGE_KEY, JSON.stringify(u)));
}
function markFull(model) {                                      // Groq said the daily limit is reached: count the model as used up for today
  const u = readUsage(); const info = modelInfo(model); if (!info) return;
  const m = u.models[model] || { requests: 0, tokens: 0 }; m.requests = Math.max(m.requests, info.rpd); u.models[model] = m;
  safe(() => localStorage.setItem(USAGE_KEY, JSON.stringify(u)));
}
/** today's quota for the personal key, same shape as the server's */
export const personalQuota = () => quotaSummary(Object.entries(readUsage().models).map(([model, v]) => ({ model, ...v })), 1);

/**
 * One question with the person's own key. Tries the chosen model, then the others in the catalogue order, skipping any whose free quota
 * is already used today. With `agent` the answer may be a `plan` of lookups instead of a reply (see assistant-agent.js), and with `look` it is a
 * picture described in words. @returns {Promise<{reply, plan?, model, effort, fellBack, quota}>}  throws ApiError with a code badkey | ratelimit | model | upstream | network
 */
export async function askDirect({ key, messages, context, model, effort, actions, signal, agent = false, rounds = [], look = null }) {
  const chain = look ? [VISION_MODEL] : planChain(model, []);
  const attempts = []; let network = false;
  const full = new Set(personalQuota().models.filter((m) => m.full).map((m) => m.id));
  for (const id of chain) {
    if (full.has(id)) { attempts.push({ kind: 'ratelimit' }); continue; }
    const body = look ? buildLookBody(look) : agent ? buildAgentBody({ messages, context, model: id, effort, actions, rounds }) : buildGroqBody({ messages, context, model: id, effort, actions });
    let res;
    try { res = await fetch(GROQ_URL, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal }); }
    catch (e) { if (e && e.name === 'AbortError') throw e; network = true; attempts.push({ kind: 'upstream' }); continue; }
    if (!res.ok) {
      const f = classifyFailure(res.status, (await res.text().catch(() => '')).slice(0, 400));
      attempts.push({ kind: f.kind });
      if (f.kind === 'badkey') break;                           // another model will not help
      if (f.kind === 'ratelimit' && Number(res.headers.get('retry-after')) > 120) markFull(id);
      continue;
    }
    const data = await res.json().catch(() => null); const plan = agent ? planFrom(data) : null; const reply = plan ? '' : replyFrom(data);
    if (!reply && !plan) { attempts.push({ kind: 'upstream' }); continue; }
    addUsage(id, tokensFrom(data));
    return { reply, plan, model: id, effort: body.reasoning_effort, fellBack: id !== chain[0], quota: personalQuota() };
  }
  if (network && attempts.every((a) => a.kind === 'upstream')) throw new ApiError('network', 'Det går inte att nå Groq just nu.');
  if (look && !attempts.some((a) => a.kind === 'badkey')) throw new ApiError('look', 'Jag kunde inte titta på bilden just nu: modellen som ser bilder är full eller svarar inte. Försök igen om en minut.');
  const f = finalFailure(attempts);
  throw new ApiError(f.code, f.code === 'badkey' ? 'Groq godkände inte nyckeln. Kontrollera den under Inställningar.' : f.error);
}
