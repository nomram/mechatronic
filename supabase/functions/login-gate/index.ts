// login-gate - every login goes through here instead of straight to Supabase Auth, so that guessing is slow and visible.
//
//   POST { action: 'check' }                              -> { country, allowed }           (public pages: is this visitor's country allowed?)
//   POST { action: 'status', email }                      -> { needsSlider, locked, retryAfterSec, challenge }
//   POST { action: 'login', email, password, challenge?, trace? } -> { session } | 401 | 428 (slider needed) | 429 (locked) | 403 (country)
//   POST { action: 'reset', email }                       -> always { ok: true } (never reveals whether the address has an account)
//
// What it enforces (policy in _shared/lockout.js, geo.js, drag-verify.js - all unit-tested):
//   1. Country allow-list from the `allowed_countries` setting (default SE + NO); an unknown country is DENIED for logins.
//   2. Per-account AND per-address attempt counting; every failure makes the next answer slower (it sleeps first), after 3
//      failures the drag-to-verify slider is required, after 10 the account/address is locked for 15 minutes.
//   3. Failures, lockouts and successful logins are written to the tamper-evident log (hashed identifiers, never passwords).
//   4. A disabled user (profiles.active = false) is refused even with the right password.
//
// Secrets (supabase secrets set ...):  ALLOWED_ORIGINS, THROTTLE_SALT, CHALLENGE_SECRET, SITE_URL, plus the mail secrets (see _shared/mail.js).
// SUPABASE_URL and the project keys are provided by Supabase to every function automatically (_shared/keys.js picks them).

import { createClient } from 'npm:@supabase/supabase-js@2.117.3';
import { corsHeaders, json } from '../_shared/cors.js';
import { projectKeys } from '../_shared/keys.js';
import { decide, POLICY } from '../_shared/lockout.js';
import { looksHuman, makeChallenge, checkChallenge, zoneFor } from '../_shared/drag-verify.js';
import { countryFrom, clientIp, hashIp, isCountryAllowed, normalizeCountries, DEFAULT_ALLOWED } from '../_shared/geo.js';
import { sendMail, isPlainEmail } from '../_shared/mail.js';

const env = (k: string) => Deno.env.get(k) ?? '';
const keys = projectKeys(env);
const admin = createClient(env('SUPABASE_URL'), keys.secret, { auth: { persistSession: false } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function allowedCountries(): Promise<string[]> {
  const { data } = await admin.from('settings').select('value').eq('key', 'allowed_countries').maybeSingle();
  const list = normalizeCountries(data?.value);
  return list.length || data?.value?.length === 0 ? list : DEFAULT_ALLOWED;
}

async function attemptsFor(keyHash: string) {
  const since = new Date(Date.now() - POLICY.windowMs).toISOString();
  const { data } = await admin.from('login_attempts').select('ok, at').eq('key_hash', keyHash).gte('at', since).order('at');
  return (data ?? []).map((r: { ok: boolean; at: string }) => ({ ok: r.ok, at: new Date(r.at).getTime() }));
}
const record = (keyHash: string, ok: boolean) => admin.from('login_attempts').insert({ key_hash: keyHash, ok });
const audit = (action: string, details: Record<string, unknown>) =>
  admin.rpc('audit_append', { p_action: action, p_entity: 'login', p_entity_id: null, p_details: details });

// the worst of the account's and the address's state decides
function worst(a: ReturnType<typeof decide>, b: ReturnType<typeof decide>) {
  return {
    fails: Math.max(a.fails, b.fails), locked: a.locked || b.locked, retryAfterMs: Math.max(a.retryAfterMs, b.retryAfterMs),
    needsSlider: a.needsSlider || b.needsSlider, delayMs: Math.max(a.delayMs, b.delayMs),
  };
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin') ?? '', env('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POST only' }, cors);
  const origin = req.headers.get('origin') ?? '';
  const okOrigins = env('ALLOWED_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean);
  if (okOrigins.length && !okOrigins.includes(origin)) return json(403, { error: 'origin not allowed' }, cors);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { error: 'bad request' }, cors); }
  const action = String(body.action ?? '');
  const salt = env('THROTTLE_SALT');
  const challengeSecret = env('CHALLENGE_SECRET');
  if (salt.length < 16 || challengeSecret.length < 16) return json(500, { error: 'inloggningen är inte konfigurerad' }, cors);      // never fall back to a published default
  const country = countryFrom(req.headers);
  const ipKey = 'i:' + await hashIp(clientIp(req.headers), salt);
  const allowed = await allowedCountries();

  if (action === 'check') {
    return json(200, { country, allowed: isCountryAllowed(country, allowed, { onUnknown: 'allow' }) }, cors);
  }

  // everything below handles credentials: an unknown or disallowed country is refused
  if (!isCountryAllowed(country, allowed, { onUnknown: 'deny' })) {
    await audit('login.blocked_country', { country: country || 'unknown' });
    return json(403, { error: 'Åtkomst nekad från den här platsen.' }, cors);
  }

  const email = String(body.email ?? '').trim().toLowerCase();
  if (!isPlainEmail(email)) return json(action === 'reset' ? 200 : 401, action === 'reset' ? { ok: true } : { error: 'Fel e-post eller lösenord.' }, cors);
  const emailKey = 'e:' + await hashIp(email, salt);

  if (action === 'status') {
    const d = worst(decide(await attemptsFor(emailKey)), decide(await attemptsFor(ipKey)));
    const challenge = d.needsSlider ? await makeChallenge(challengeSecret) : null;
    return json(200, { needsSlider: d.needsSlider, locked: d.locked, retryAfterSec: Math.ceil(d.retryAfterMs / 1000), challenge }, cors);
  }

  if (action === 'reset') {
    // at most 3 reset requests an hour per address and per visitor; always the same answer
    const resetKey = 'r:' + await hashIp(email, salt);
    const since = Date.now() - 3600_000;
    const mine = (await attemptsFor(resetKey)).filter((a: { at: number }) => a.at > since).length + (await attemptsFor('r' + ipKey)).filter((a: { at: number }) => a.at > since).length;
    if (mine < 6) {
      await record(resetKey, false); await record('r' + ipKey, false);
      const { data } = await admin.auth.admin.generateLink({ type: 'recovery', email, options: { redirectTo: `${env('SITE_URL')}/reset.html` } });
      const link = data?.properties?.action_link;
      if (link) {
        try {
          await sendMail({ to: email, subject: 'Återställ ditt lösenord', text: `Hej!\n\nKlicka på länken för att välja ett nytt lösenord:\n${link}\n\nOm du inte har begärt detta kan du bortse från mejlet.\nVi ber dig aldrig att skicka ditt lösenord till någon.\n` });
        } catch { /* mail trouble must not reveal anything to the caller */ }
      }
      await audit('password_reset.requested', { email_hash: emailKey.slice(2) });
    }
    return json(200, { ok: true }, cors);
  }

  if (action !== 'login') return json(400, { error: 'unknown action' }, cors);
  const password = String(body.password ?? '');
  if (!password || password.length > 200) return json(401, { error: 'Fel e-post eller lösenord.' }, cors);

  const d = worst(decide(await attemptsFor(emailKey)), decide(await attemptsFor(ipKey)));
  if (d.locked) {
    await audit('login.locked', { email_hash: emailKey.slice(2), country });
    return json(429, { error: 'För många försök. Vänta en stund och försök igen.', retryAfterSec: Math.ceil(d.retryAfterMs / 1000) }, cors);
  }
  if (d.needsSlider) {
    const c = await checkChallenge(challengeSecret, String(body.challenge ?? ''));
    const human = looksHuman(body.trace as { w: number; pts: [number, number][] }, zoneFor(String(body.challenge ?? '')));
    let fresh = false;
    if (c.ok && human.ok) {                                  // single use: a recorded trace cannot be replayed
      const { error } = await admin.from('used_nonces').insert({ nonce: c.nonce });
      fresh = !error;
    }
    if (!(c.ok && human.ok && fresh)) {
      const challenge = await makeChallenge(challengeSecret);
      return json(428, { error: 'Dra reglaget för att visa att du är människa.', needsSlider: true, challenge }, cors);
    }
  }
  await sleep(d.delayMs);                                     // the slowdown: before the password is even looked at

  const res = await fetch(`${env('SUPABASE_URL')}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: keys.publishable, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  const session = await res.json().catch(() => ({}));
  if (!res.ok || !session.access_token) {
    await record(emailKey, false); await record(ipKey, false);
    await audit('login.failed', { email_hash: emailKey.slice(2), country, fails: d.fails + 1 });
    const next = worst(decide(await attemptsFor(emailKey)), decide(await attemptsFor(ipKey)));
    return json(401, { error: 'Fel e-post eller lösenord.', needsSlider: next.needsSlider, challenge: next.needsSlider ? await makeChallenge(challengeSecret) : null }, cors);
  }

  const { data: profile } = await admin.from('profiles').select('active, role').eq('id', session.user.id).maybeSingle();
  if (!profile || !profile.active) {
    await audit('login.refused_inactive', { user: session.user.id });
    return json(403, { error: 'Kontot är inaktiverat. Kontakta en administratör.' }, cors);
  }
  await record(emailKey, true); await record(ipKey, true);
  await audit('login.ok', { user: session.user.id, country });
  return json(200, { session: { access_token: session.access_token, refresh_token: session.refresh_token, expires_in: session.expires_in }, role: profile.role }, cors);
});
