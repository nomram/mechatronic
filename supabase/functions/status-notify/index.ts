// status-notify - tells people when a machine changes status: came in to the mechanic, inspection passed (or not), left for rent out, rental
// period ended, service started / done. What counts as a change and who hears about it is in _shared/status-events.js (tested).
//
//   POST { action: 'tick' }      anyone (the app after a change, the GitHub schedule every few minutes). It takes no input that decides WHAT is
//                                sent or TO WHOM: it compares the database with the last state it told people about, so calling it often only
//                                does the work once (the database lets one round through every 5 seconds). The first time a machine is seen it
//                                is only recorded - nothing is sent for the state it is already in.
//   POST { action: 'test_me' }   staff: a test mail to the caller's own address
//
// Mail goes to administrators (unless they opted out) and to mechanics who opted in, for the machines they are responsible for; texts go to
// everyone who saved a number and said yes (email-to-SMS through settings.sms_gateways, e.g. <number>@sms.tele2.se, sent from the same mailbox).
// Secrets: ALLOWED_ORIGINS, SITE_URL + the mail secrets (_shared/mail.js).

import { createClient } from 'npm:@supabase/supabase-js@2.117.3';
import { corsHeaders, json } from '../_shared/cors.js';
import { projectKeys } from '../_shared/keys.js';
import { sendMail, isPlainEmail } from '../_shared/mail.js';
import { gatewayAddress } from '../_shared/sms-gateway.js';
import { flagsOf, diffFlags, relevantFor, wantsEmail, compose } from '../_shared/status-events.js';

const env = (k: string) => Deno.env.get(k) ?? '';
const keys = projectKeys(env);
const service = createClient(env('SUPABASE_URL'), keys.secret, { auth: { persistSession: false } });
const MAX_RECIPIENTS = 60;

// Customers (användare / partner): who hears that a machine is available again, and the mail / text queue that requests and bookings fill (customer_outbox).
// customer_tick() and outbox_pending() are open to the service role only; the addresses and numbers are worked out in the database, never taken from a request.
async function customerRound() {
  try {
    await service.rpc('customer_tick');
    const { data: pending } = await service.rpc('outbox_pending', { p_limit: 40 });
    if (!Array.isArray(pending) || !pending.length) return { sent: 0, failed: 0 };
    const { data: gw } = await service.from('settings').select('value').eq('key', 'sms_gateways').maybeSingle();
    const templates: string[] = Array.isArray(gw?.value) ? gw.value.map(String) : [];
    const done: number[] = []; const failed: number[] = [];
    for (const o of pending) {
      let ok = false; const emails: string[] = Array.isArray(o.emails) ? o.emails : []; const phones: string[] = Array.isArray(o.phones) ? o.phones : [];
      for (const to of emails) if (isPlainEmail(to)) { try { await sendMail({ to, subject: String(o.subject).slice(0, 200), text: `${String(o.body)}\n\n${env('SITE_URL')}\n` }); ok = true; } catch { /* tried again on the next round */ } }
      for (const phone of phones) for (const t of templates) { const a = gatewayAddress(t, phone); if (!a) continue; try { await sendMail({ to: a, subject: '', text: String(o.sms || o.subject).slice(0, 160) }); ok = true; } catch { /* the same */ } }
      (ok || (!emails.length && !phones.length) ? done : failed).push(Number(o.id));          // nobody to tell (opted out): done
    }
    await service.rpc('outbox_done', { p_ids: done, p_failed: failed });
    return { sent: done.length, failed: failed.length };
  } catch { return { error: true }; }
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin') ?? '', env('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POST only' }, cors);
  // a browser must come from the app's own address; the schedule (no Origin header) is fine
  const origin = req.headers.get('origin') ?? '';
  const okOrigins = env('ALLOWED_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean);
  if (origin && okOrigins.length && !okOrigins.includes(origin)) return json(403, { error: 'origin not allowed' }, cors);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { error: 'bad request' }, cors); }
  if (!body || typeof body !== 'object') return json(400, { error: 'bad request' }, cors);
  const action = String(body.action ?? '');

  try {
    if (action === 'test_me') {
      const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
      const asUser = createClient(env('SUPABASE_URL'), keys.publishable, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
      const { data: who } = token ? await asUser.auth.getUser(token) : { data: null };
      const { data: me } = who?.user ? await service.from('profiles').select('email, role, active').eq('id', who.user.id).maybeSingle() : { data: null };
      if (!me || !me.active || !['mechanic', 'admin'].includes(me.role) || !isPlainEmail(me.email)) return json(403, { error: 'inte behörig' }, cors);
      await sendMail({ to: me.email, subject: 'Testmejl från Maskinpark', text: 'Hej!\n\nDet här är ett testmejl. Notiser om maskinernas status kommer till den här adressen.\n' });
      return json(200, { ok: true }, cors);
    }
    if (action !== 'tick') return json(400, { error: 'unknown action' }, cors);

    const { data: slot } = await service.rpc('claim_status_tick');
    if (!slot) return json(200, { ok: true, skipped: true }, cors);

    const customer = await customerRound();
    const now = new Date(); const iso = now.toISOString();
    const [machines, events, live, states] = await Promise.all([
      service.from('machines').select('id, number, name, assigned_to').is('archived_at', null),
      service.from('calendar_events').select('machine_id, kind, starts_at, ends_at, cancelled_at').is('cancelled_at', null).in('kind', ['rental', 'service']).lte('starts_at', iso).gt('ends_at', iso),
      service.from('inspections').select('machine_id').eq('kind', 'incoming').in('status', ['open', 'paused']),
      service.from('machine_status_state').select('machine_id, inspecting, rented, service'),
    ]);
    if (machines.error || events.error || live.error || states.error) throw new Error('read failed');
    const stateOf = new Map((states.data ?? []).map((r) => [r.machine_id, r]));
    const evOf = new Map<string, typeof events.data>(); for (const e of events.data ?? []) evOf.set(e.machine_id, [...(evOf.get(e.machine_id) ?? []), e]);
    const inspecting = new Set((live.data ?? []).map((r) => r.machine_id));

    type Item = { machine: { number: string; name: string; assigned_to: string | null }; kind: string; outcome?: Record<string, unknown> };
    const items: Item[] = [];
    const reverts: { id: string; flags: { inspecting: boolean; rented: boolean; service: boolean } }[] = [];
    for (const m of machines.data ?? []) {
      const cur = flagsOf({ events: evOf.get(m.id) ?? [], inspecting: inspecting.has(m.id) }, now);
      const old = stateOf.get(m.id);
      if (!old) { await service.from('machine_status_state').upsert({ machine_id: m.id, ...cur, updated_at: iso }); continue; }   // first sight: record, say nothing
      const kinds = diffFlags(old, cur);
      if (!kinds.length && old.inspecting === cur.inspecting && old.rented === cur.rented && old.service === cur.service) continue;
      await service.from('machine_status_state').update({ ...cur, updated_at: iso }).eq('machine_id', m.id);
      if (kinds.length) reverts.push({ id: m.id, flags: { inspecting: old.inspecting, rented: old.rented, service: old.service } });
      for (const kind of kinds) {
        let outcome: Record<string, unknown> | undefined;
        if (kind === 'inspection_done') {
          const { data: i } = await service.from('inspections').select('id, status').eq('machine_id', m.id).eq('kind', 'incoming').in('status', ['done', 'cancelled']).order('created_at', { ascending: false }).limit(1).maybeSingle();
          if (i?.status === 'cancelled') outcome = { result: 'cancelled' };
          else if (i) { const { count } = await service.from('inspection_items').select('id', { count: 'exact', head: true }).eq('inspection_id', i.id).eq('result', 'fault'); outcome = (count ?? 0) > 0 ? { result: 'faults', faults: count } : { result: 'passed' }; }
          else outcome = { result: 'passed' };
        }
        items.push({ machine: { number: m.number, name: m.name, assigned_to: m.assigned_to }, kind, outcome });
      }
    }
    if (!items.length) return json(200, { ok: true, changes: 0, customer }, cors);

    const { data: people } = await service.from('profiles').select('id, email, role').eq('active', true).in('role', ['mechanic', 'admin']).limit(MAX_RECIPIENTS);
    const [prefs, phones, gw] = await Promise.all([
      service.from('notify_prefs').select('user_id, email'),
      service.from('staff_phones').select('user_id, phone').eq('sms_optin', true),
      service.from('settings').select('value').eq('key', 'sms_gateways').maybeSingle(),
    ]);
    const prefOf = new Map((prefs.data ?? []).map((p) => [p.user_id, p])); const phoneOf = new Map((phones.data ?? []).map((p) => [p.user_id, p.phone]));
    const templates: string[] = Array.isArray(gw.data?.value) ? gw.data.value.map(String) : [];
    let mails = 0; let texts = 0; let failed = 0;
    for (const p of people ?? []) {
      const mine = items.filter((i) => relevantFor({ id: p.id, role: p.role }, i.machine));
      if (!mine.length) continue;
      const msg = compose(mine, { siteUrl: env('SITE_URL'), now });
      if (wantsEmail({ role: p.role }, prefOf.get(p.id)) && isPlainEmail(p.email)) { try { await sendMail({ to: p.email, subject: msg.subject, text: msg.text }); mails++; } catch { failed++; } }
      const phone = phoneOf.get(p.id);
      if (phone) for (const t of templates) { const a = gatewayAddress(t, phone); if (!a) continue; try { await sendMail({ to: a, subject: '', text: msg.sms }); texts++; } catch { failed++; } }
    }
    // nothing at all got out (the mail service is down): forget that these changes were seen, so a later round tells about them
    if (failed && !mails && !texts) for (const r of reverts) await service.from('machine_status_state').update({ ...r.flags, updated_at: iso }).eq('machine_id', r.id);
    await service.rpc('audit_append', { p_action: 'notify.sent', p_entity: 'machines', p_entity_id: null, p_details: { changes: items.length, mails, texts, failed } });
    return json(200, { ok: true, changes: items.length, mails, texts, failed, customer }, cors);
  } catch (_e) {
    return json(500, { error: 'något gick fel' }, cors);
  }
});
