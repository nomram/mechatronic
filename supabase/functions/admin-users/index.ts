// admin-users - what an administrator does with people, from inside the app.
//
//   POST { action: 'list' }
//   POST { action: 'invite',   email, display_name?, role }   create the account and mail the person a link to choose a password
//   POST { action: 'set_role', user_id, role, active? }       change the role / enable / disable (a disabled user is also banned in Auth)
//   POST { action: 'reset',    user_id }                      mail a password-reset link to that person
//
// The caller must be signed in as an ACTIVE ADMIN - checked here with the caller's own token (never trusted from the request body).
// Roles are changed through the admin_set_role() database function with the CALLER's token, so the audit log records who did it
// and the database's own rules (no self-change, never the last admin) still apply. Public sign-up must stay switched OFF in
// Supabase Auth: accounts only come from here.

import { createClient } from 'npm:@supabase/supabase-js@2.117.3';
import { corsHeaders, json } from '../_shared/cors.js';
import { projectKeys } from '../_shared/keys.js';
import { countryFrom, isCountryAllowed, normalizeCountries, DEFAULT_ALLOWED } from '../_shared/geo.js';
import { sendMail, isPlainEmail } from '../_shared/mail.js';

const env = (k: string) => Deno.env.get(k) ?? '';
const keys = projectKeys(env);
const service = createClient(env('SUPABASE_URL'), keys.secret, { auth: { persistSession: false } });
const ROLES = ['pending', 'mechanic', 'admin', 'user'];       // 'user' = a customer (användare); the partner flag is set with admin_set_partner
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin') ?? '', env('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POST only' }, cors);

  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return json(401, { error: 'sign in first' }, cors);
  const asUser = createClient(env('SUPABASE_URL'), keys.publishable, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: who } = await asUser.auth.getUser(token);
  if (!who?.user) return json(401, { error: 'sign in first' }, cors);
  const { data: me } = await service.from('profiles').select('role, active').eq('id', who.user.id).maybeSingle();
  if (!me || !me.active || me.role !== 'admin') return json(403, { error: 'admin only' }, cors);

  const { data: cs } = await service.from('settings').select('value').eq('key', 'allowed_countries').maybeSingle();
  const allowed = normalizeCountries(cs?.value).length ? normalizeCountries(cs?.value) : (cs?.value?.length === 0 ? [] : DEFAULT_ALLOWED);
  if (!isCountryAllowed(countryFrom(req.headers), allowed, { onUnknown: 'deny' })) return json(403, { error: 'Åtkomst nekad från den här platsen.' }, cors);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { error: 'bad request' }, cors); }
  if (!body || typeof body !== 'object') return json(400, { error: 'bad request' }, cors);
  const action = String(body.action ?? '');

  const mailReset = async (email: string, why: string) => {
    const { data, error } = await service.auth.admin.generateLink({ type: 'recovery', email, options: { redirectTo: `${env('SITE_URL')}/reset.html` } });
    if (error || !data?.properties?.action_link) throw new Error('could not create the link');
    await sendMail({ to: email, subject: why, text: `Hej!\n\n${why}. Klicka på länken för att välja ditt lösenord:\n${data.properties.action_link}\n\nLänken fungerar en gång och löper ut efter en stund.\nVi ber dig aldrig att skicka ditt lösenord till någon.\n` });
  };

  try {
    if (action === 'list') {
      const { data, error } = await asUser.from('profiles').select('id, email, display_name, role, active, partner, created_at').order('created_at');
      if (error) throw error;
      return json(200, { users: data }, cors);
    }

    if (action === 'invite') {
      const email = String(body.email ?? '').trim().toLowerCase();
      const role = String(body.role ?? 'mechanic');
      const name = String(body.display_name ?? '').slice(0, 60);
      if (!isPlainEmail(email) || !ROLES.includes(role)) return json(400, { error: 'ogiltig e-postadress eller roll' }, cors);
      const { data: created, error } = await service.auth.admin.createUser({
        email, email_confirm: true, password: crypto.randomUUID() + crypto.randomUUID(), user_metadata: { display_name: name },
      });
      if (error || !created?.user) return json(409, { error: 'kunde inte skapa kontot (finns det redan?)' }, cors);
      const { error: roleErr } = await asUser.rpc('admin_set_role', { p_user: created.user.id, p_role: role, p_active: true, p_workshop: null });
      if (roleErr) return json(500, { error: 'kontot skapades men rollen kunde inte sättas' }, cors);
      if (role === 'user' && body.partner === true) {
        const { error: pErr } = await asUser.rpc('admin_set_partner', { p_user: created.user.id, p_partner: true });
        if (pErr) return json(500, { error: 'kontot skapades men partnerstatus kunde inte sättas' }, cors);
      }
      await asUser.rpc('log_client_event', { p_action: 'admin.invite', p_details: { user: created.user.id, role } });
      try { await mailReset(email, 'Ditt konto i Maskinpark är skapat'); }
      catch { return json(502, { error: 'Kontot är skapat, men mejlet gick inte att skicka. Tryck på Återställ lösenord vid personen i listan om en stund.' }, cors); }
      return json(200, { ok: true, user_id: created.user.id }, cors);
    }

    if (action === 'set_role') {
      const id = String(body.user_id ?? '');
      const role = String(body.role ?? '');
      const active = body.active === undefined ? true : !!body.active;
      if (!UUID.test(id) || !ROLES.includes(role)) return json(400, { error: 'ogiltig begäran' }, cors);
      const { error } = await asUser.rpc('admin_set_role', { p_user: id, p_role: role, p_active: active, p_workshop: null });
      if (error) return json(400, { error: error.message }, cors);
      const { error: banErr } = await service.auth.admin.updateUserById(id, { ban_duration: active ? 'none' : '876000h' });
      if (banErr) return json(500, { error: 'Rollen är ändrad, men inloggningen kunde inte spärras eller öppnas. Försök igen.' }, cors);
      return json(200, { ok: true }, cors);
    }

    if (action === 'reset') {
      const id = String(body.user_id ?? '');
      if (!UUID.test(id)) return json(400, { error: 'ogiltig begäran' }, cors);
      const { data: p } = await service.from('profiles').select('email, active').eq('id', id).maybeSingle();
      if (!p || !p.active) return json(404, { error: 'okänd eller inaktiv användare' }, cors);
      await mailReset(p.email, 'Återställ ditt lösenord i Maskinpark');
      await asUser.rpc('log_client_event', { p_action: 'admin.password_reset', p_details: { user: id } });
      return json(200, { ok: true }, cors);
    }
    return json(400, { error: 'unknown action' }, cors);
  } catch (_e) {
    return json(500, { error: 'något gick fel' }, cors);      // details stay in the function log, never in the response
  }
});
