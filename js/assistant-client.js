// Talking to the language model from the browser with a PERSON'S OWN Groq key (stored only in this browser, sent only to Groq). The
// shared key lives on the server instead (supabase/functions/assistant) and is never visible to anyone. Both use the same request
// builder, so the prompt, the model allow-list and the size limits are identical.
import { buildGroqBody, replyFrom, GROQ_URL, looksLikeGroqKey, DEFAULT_MODEL, MODELS } from '../supabase/functions/_shared/assistant-core.js';
import { ApiError } from './api/errors.js';

const KEY = 'mp_groq_key';
const MODEL_KEY = 'mp_ai_model';
const safe = (fn, fallback = '') => { try { return fn(); } catch { return fallback; } };

export const getPersonalKey = () => safe(() => localStorage.getItem(KEY) || '');
export const setPersonalKey = (k) => safe(() => { const v = String(k || '').trim(); if (!looksLikeGroqKey(v)) throw new Error('bad'); localStorage.setItem(KEY, v); });
export const clearPersonalKey = () => safe(() => localStorage.removeItem(KEY));
const BACKEND_KEY = 'mp_ai_backend';
/** 'auto' (offline model first, Groq as backup) | 'local' | 'groq' */
export const getBackendPref = () => { const v = safe(() => localStorage.getItem(BACKEND_KEY) || ''); return v === 'local' || v === 'groq' ? v : 'auto'; };
export const setBackendPref = (v) => safe(() => localStorage.setItem(BACKEND_KEY, v === 'local' || v === 'groq' ? v : 'auto'));
export const getModel = () => { const m = safe(() => localStorage.getItem(MODEL_KEY) || ''); return MODELS.includes(m) ? m : DEFAULT_MODEL; };
export const setModel = (m) => safe(() => localStorage.setItem(MODEL_KEY, MODELS.includes(m) ? m : DEFAULT_MODEL));
export { MODELS, DEFAULT_MODEL, looksLikeGroqKey };

/** @returns {Promise<{reply:string, model:string}>}  throws ApiError with code badkey | ratelimit | network | upstream */
export async function askDirect({ key, messages, context, model, signal }) {
  const body = buildGroqBody({ messages, context, model });
  let res;
  try { res = await fetch(GROQ_URL, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal }); }
  catch (e) { if (e && e.name === 'AbortError') throw e; throw new ApiError('network', 'Det går inte att nå Groq just nu.'); }
  if (res.status === 401 || res.status === 403) throw new ApiError('badkey', 'Groq godkände inte nyckeln. Kontrollera den under Inställningar.');
  if (res.status === 429) throw new ApiError('ratelimit', 'Groqs gratisgräns är nådd för stunden. Försök igen om en minut.');
  if (!res.ok) throw new ApiError('upstream', 'Groq svarade med ett fel. Försök igen.');
  const reply = replyFrom(await res.json().catch(() => null));
  if (!reply) throw new ApiError('upstream', 'Assistenten gav inget svar.');
  return { reply, model: body.model };
}
