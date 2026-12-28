// fleet-mail - subscriptions to fleet / calendar updates, and sending updates.
//
//   POST { action: 'subscribe', email }            (public)  double opt-in: sends a confirmation link; nothing is sent to the address until it is used
//   GET  ?confirm=<token>  /  ?unsub=<token>       (the links in the mails) on to a page in the app with a button - opening the link does
//                                                      nothing by itself, since mail scanners open every link there is
//   POST { action: 'confirm' | 'unsubscribe', token }  (public) what that button sends
//   POST { action: 'broadcast', subject, text }    (staff)   mail every confirmed subscriber, each with its own unsubscribe link
//   POST { action: 'sms_me' }                     (staff)   a test text to the caller's own saved number (3 an hour, 10 a day)
//   POST { action: 'sms_staff', text }            (admin)   a text to every staff member who opted in (max 50)
//   POST { action: 'order_parts', items: [{qty, part_number, name, machine?, note?}], note? }  (staff)  mail the order to the warehouse (settings.stock_email)
//                                                      and text the mechanic a confirmation (their saved number, email-to-SMS gateway)
//   POST { action: 'sms', phone, text }            (staff)   text message through an admin-configured email-to-SMS gateway (settings.sms_gateways)
//
// Secrets: ALLOWED_ORIGINS, THROTTLE_SALT, FUNCTION_URL (this function's public URL), SITE_URL + the mail secrets (_shared/mail.js).

import { createClient } from 'npm:@supabase/supabase-js@2.117.3';
import { corsHeaders, json } from '../_shared/cors.js';
import { projectKeys } from '../_shared/keys.js';
import { countryFrom, clientIp, hashIp, isCountryAllowed, normalizeCountries, DEFAULT_ALLOWED } from '../_shared/geo.js';
import { sendMail, isPlainEmail } from '../_shared/mail.js';
import { gatewayAddress, smsText } from '../_shared/sms-gateway.js';
import { cleanOrderItems, orderRef, orderMail, orderSms } from '../_shared/order-parts.js';
import { subscriptionToken } from '../_shared/sub-token.js';
import { takePlace, within } from '../_shared/daily-limit.js';

const env = (k: string) => Deno.env.get(k) ?? '';
const keys = projectKeys(env);
const service = createClient(env('SUPABASE_URL'), keys.secret, { auth: { persistSession: false } });
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
// Supabase serves HTML from functions as plain text, so the mail links answer with a redirect to a small page inside the app
const back = (code: string) => new Response(null, { status: 302, headers: { Location: `${env('SITE_URL')}/#/msg/${code}`, 'Cache-Control': 'no-store' } });

Deno.serve(async (req) => {
  const url = new URL(req.url);

  // --- links from the mails ---
  if (req.method === 'GET') {
    const confirm = url.searchParams.get('confirm');
    const unsub = url.searchParams.get('unsub');
    const token = confirm ?? unsub ?? '';
    if (!/^[0-9a-f]{48}$/.test(token)) return back('invalid');
    return back(`${confirm ? 'confirm' : 'unsubscribe'}/${token}`);
  }

  const cors = corsHeaders(req.headers.get('origin') ?? '', env('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POST only' }, cors);
  const okOrigins = env('ALLOWED_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean);
  if (okOrigins.length && !okOrigins.includes(req.headers.get('origin') ?? '')) return json(403, { error: 'origin not allowed' }, cors);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { error: 'bad request' }, cors); }
  if (!body || typeof body !== 'object') return json(400, { error: 'bad request' }, cors);
  const action = String(body.action ?? '');

  // the button on the page the mail links lead to. Holding the token is the proof; this also works from abroad.
  if (action === 'confirm' || action === 'unsubscribe') {
    const token = String(body.token ?? '');
    if (!/^[0-9a-f]{48}$/.test(token)) return json(400, { error: 'Länken är ogiltig.' }, cors);
    const change = action === 'confirm' ? { confirmed_at: new Date().toISOString(), unsubscribed_at: null } : { unsubscribed_at: new Date().toISOString() };
    const { data } = await service.from('subscriptions').update(change).eq('token_hash', await sha256(token)).select('id');
    return data?.length ? json(200, { ok: true }, cors) : json(400, { error: 'Länken är ogiltig eller har redan använts.' }, cors);
  }

  const { data: cs } = await service.from('settings').select('value').eq('key', 'allowed_countries').maybeSingle();
  const allowed = normalizeCountries(cs?.value).length ? normalizeCountries(cs?.value) : (cs?.value?.length === 0 ? [] : DEFAULT_ALLOWED);
  if (!isCountryAllowed(countryFrom(req.headers), allowed, { onUnknown: action === 'subscribe' ? 'allow' : 'deny' })) {
    return json(403, { error: 'Åtkomst nekad från den här platsen.' }, cors);
  }

  if (action === 'subscribe') {
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!isPlainEmail(email)) return json(400, { error: 'Ogiltig e-postadress.' }, cors);
    // 5 requests an hour per visitor, so the form cannot be used to spam strangers
    const key = 's:' + await hashIp(clientIp(req.headers), env('THROTTLE_SALT') || 'change-me');
    if (!(await takePlace(service, key, 5, within(3600_000))).ok) return json(429, { error: 'För många förfrågningar. Försök igen senare.' }, cors);

    const raw = await subscriptionToken(env('THROTTLE_SALT'), email);
    const { data: existing } = await service.from('subscriptions').select('id, confirmed_at, unsubscribed_at').eq('email', email).maybeSingle();
    if (existing && existing.confirmed_at && !existing.unsubscribed_at) return json(200, { ok: true }, cors);   // already subscribed: same answer, no mail
    // and at most 3 confirmation mails a day to one address, whoever asks
    const addressKey = 'sa:' + await hashIp(email, env('THROTTLE_SALT') || 'change-me');
    if (!(await takePlace(service, addressKey, 3, within(86400_000))).ok) return json(200, { ok: true }, cors);
    if (existing) await service.from('subscriptions').update({ token_hash: await sha256(raw), unsubscribed_at: null, confirmed_at: null }).eq('id', existing.id);
    else await service.from('subscriptions').insert({ email, token_hash: await sha256(raw) });
    try {
      await sendMail({ to: email, subject: 'Bekräfta din prenumeration',
        text: `Hej!\n\nBekräfta att du vill få uppdateringar om maskinparken:\n${env('FUNCTION_URL')}?confirm=${raw}\n\nOm du inte har bett om detta kan du ignorera mejlet - då händer ingenting.\n` });
    } catch { /* same answer either way */ }
    return json(200, { ok: true }, cors);
  }

  // --- staff only from here ---
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const asUser = createClient(env('SUPABASE_URL'), keys.publishable, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: who } = token ? await asUser.auth.getUser(token) : { data: null };
  const { data: me } = who?.user ? await service.from('profiles').select('role, active').eq('id', who.user.id).maybeSingle() : { data: null };
  if (!me || !me.active || !['mechanic', 'admin'].includes(me.role)) return json(403, { error: 'inte behörig' }, cors);

  try {
    if (action === 'broadcast') {
      if (me.role !== 'admin') return json(403, { error: 'bara administratörer' }, cors);      // mail to everybody who subscribed: not for every account
      const subject = String(body.subject ?? '').slice(0, 150);
      const text = String(body.text ?? '').slice(0, 5000);
      if (!subject || !text) return json(400, { error: 'ämne och text krävs' }, cors);
      const { data: subs } = await service.from('subscriptions').select('email, token_hash').not('confirmed_at', 'is', null).is('unsubscribed_at', null).limit(200);
      // each mail carries the person's unsubscribe link - the same one every time, so the link in an older mail still works
      let sent = 0;
      for (const s of subs ?? []) {
        const raw = await subscriptionToken(env('THROTTLE_SALT'), s.email);
        await service.from('subscriptions').update({ token_hash: await sha256(raw) }).eq('email', s.email);
        try { await sendMail({ to: s.email, subject, text: `${text}\n\n--\nAvsluta prenumerationen: ${env('FUNCTION_URL')}?unsub=${raw}\n` }); sent++; } catch { /* keep going */ }
      }
      await asUser.rpc('log_client_event', { p_action: 'mail.broadcast', p_details: { recipients: sent } });
      return json(200, { ok: true, sent }, cors);
    }

    // text message through the configured email-to-SMS gateways (Tele2: <number>@sms.tele2.se). Returns how many gateway mails went out;
    // that is NOT proof of delivery - the operator decides (portability, no reply possible).
    const { data: g } = await service.from('settings').select('value').eq('key', 'sms_gateways').maybeSingle();
    const templates: string[] = Array.isArray(g?.value) ? g.value.map(String) : [];
    const sendSms = async (phone: string, text: string) => {
      const addresses = templates.map((t) => gatewayAddress(t, phone)).filter(Boolean);
      let sent = 0;
      for (const a of addresses) { try { await sendMail({ to: a, subject: '', text }); sent++; } catch { /* try the next gateway */ } }
      return { addresses: addresses.length, sent };
    };

    // a parts order: one mail to the warehouse (from the app's own mail account, Reply-To the mechanic) and a confirmation text to the mechanic
    if (action === 'order_parts') {
      // a brake so that one account cannot flood the warehouse (or the phone gateways) with orders: 12 an hour per person
      const okey = 'o:' + await hashIp(who!.user!.id, env('THROTTLE_SALT') || 'change-me');
      if (!(await takePlace(service, okey, 12, within(3600_000))).ok) return json(429, { error: 'Många beställningar den senaste timmen. Vänta en stund.', code: 'ratelimit' }, cors);
      const items = cleanOrderItems(body.items);
      if (!items.length) return json(400, { error: 'Beställningen är tom.' }, cors);
      const { data: se } = await service.from('settings').select('value').eq('key', 'stock_email').maybeSingle();
      const to = typeof se?.value === 'string' ? se.value.trim() : '';
      if (!isPlainEmail(to)) return json(400, { error: 'Lagrets e-postadress är inte inställd. En administratör lägger in den under Admin > Inställningar.', code: 'nostock' }, cors);
      const { data: prof } = await service.from('profiles').select('email, display_name').eq('id', who!.user!.id).maybeSingle();
      const { data: ph } = await service.from('staff_phones').select('phone').eq('user_id', who!.user!.id).maybeSingle();
      // where each part sits in the warehouse, when the catalogue knows it
      const numbers = [...new Set(items.map((i) => i.part_number).filter(Boolean))];
      const stock: Record<string, { btk: string; location: string; stock: number | null }> = {};
      if (numbers.length) {
        const { data: found } = await service.from('products').select('part_number, btk, location, stock').in('part_number', numbers).is('archived_at', null).limit(200);
        for (const f of found ?? []) stock[f.part_number] = { btk: f.btk, location: f.location, stock: f.stock };
      }
      const ref = orderRef();
      const mail = orderMail({ ref, from: prof?.display_name || prof?.email || '', phone: ph?.phone || '', items, note: String(body.note ?? ''), stock });
      try { await sendMail({ to, subject: mail.subject, text: mail.text, replyTo: prof?.email }); }
      catch { return json(502, { error: 'Det gick inte att skicka e-posten till lagret. Försök igen om en stund.', code: 'upstream' }, cors); }
      let sms = false;
      if (ph?.phone) { const r = await sendSms(ph.phone, orderSms(items, new Set(Object.keys(stock)))); sms = r.sent > 0; }
      await asUser.rpc('log_client_event', { p_action: 'parts.order', p_details: { ref, lines: items.length, sms } });
      return json(200, { ok: true, ref, mailed: true, sms }, cors);
    }

    if (action === 'sms') {
      if (me.role !== 'admin') return json(403, { error: 'bara administratörer' }, cors);      // a text to any number: never from an ordinary account
      const r = await sendSms(String(body.phone ?? ''), smsText('', String(body.text ?? '')));
      if (!r.addresses) return json(400, { error: 'ingen SMS-gateway är inställd för det här numret' }, cors);
      await asUser.rpc('log_client_event', { p_action: 'sms.sent', p_details: { gateways: r.addresses, delivered_to_gateway: r.sent } });
      return json(200, { ok: r.sent > 0, sent: r.sent }, cors);
    }

    // a test text to the caller's own saved number
    if (action === 'sms_me') {
      const { data: ph } = await service.from('staff_phones').select('phone').eq('user_id', who!.user!.id).maybeSingle();
      if (!ph) return json(400, { error: 'Spara ditt mobilnummer först.' }, cors);
      // a brake: the number is whatever the person typed in, and every text is a mail from the app's own account, which has a
      // daily quota that all its other mail shares. 3 an hour and 10 a day per person, whatever the number.
      const tkey = await hashIp(who!.user!.id, env('THROTTLE_SALT') || 'change-me');
      if (!(await takePlace(service, 't:' + tkey, 3, within(3600_000))).ok || !(await takePlace(service, 'td:' + tkey, 10, within(86_400_000))).ok) {
        return json(429, { error: 'Många test-SMS på kort tid. Vänta en stund.', code: 'ratelimit' }, cors);
      }
      const r = await sendSms(ph.phone, smsText('', 'Maskinpark: testmeddelande. SMS fungerar.'));
      if (!r.addresses) return json(400, { error: 'ingen SMS-gateway är inställd för det här numret' }, cors);
      await asUser.rpc('log_client_event', { p_action: 'sms.test', p_details: { delivered_to_gateway: r.sent } });
      return json(200, { ok: r.sent > 0, sent: r.sent }, cors);
    }

    // admin: a text to every staff member who opted in
    if (action === 'sms_staff') {
      if (me.role !== 'admin') return json(403, { error: 'bara administratörer' }, cors);
      const text = smsText('', String(body.text ?? ''));
      if (!text) return json(400, { error: 'skriv ett meddelande' }, cors);
      const { data: rows } = await service.from('staff_phones').select('phone').eq('sms_optin', true).limit(50);
      let sent = 0;
      for (const row of rows ?? []) { const r = await sendSms(row.phone, text); if (r.sent) sent++; }
      await asUser.rpc('log_client_event', { p_action: 'sms.staff', p_details: { recipients: sent } });
      return json(200, { ok: true, sent }, cors);
    }
    return json(400, { error: 'unknown action' }, cors);
  } catch (_e) {
    return json(500, { error: 'något gick fel' }, cors);
  }
});
