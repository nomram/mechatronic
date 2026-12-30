// LOCAL (demo) backend: the same interface as the Supabase backend, stored in this browser's localStorage. It lets the
// whole app be used - and tested - with no database and no accounts anywhere. It is selected automatically when
// js/config.js has no Supabase URL, and the app says so on every screen ("Demoläge").
//
// It is NOT secure storage (anything in localStorage is readable by whoever uses this browser) and its demo accounts
// have a published password: never put real data in it. It exists so the app can be built, shown and tried before the
// real backend is connected. It deliberately reuses the real rules: the same lockout / drag-verify code as the Edge
// Function, the same 24 h lock, the same hash-chained log (verifiable with modules/hash-chain.js).

import { ApiError } from './errors.js';
import { uid, clone, sleep, newToken } from '../util.js';
import { cleanText, hiddenList } from '../../modules/sanitize.js';
import { cleanOptions } from '../../modules/booking-extras.js';
import { EXTRA_MODELS, PUMP_OPTIONS, PUMP_NOTES } from '../../modules/seed-equipment.js';
import { cleanPoint } from '../../modules/geo.js';
import { parseMachineNumber, nextMachineNumber, normalizeModelCode, isValidModelCode } from '../../modules/machine-number.js';
import { availability, toApiShape } from '../../modules/availability.js';
import { isLocked, itemLocked, isLive, maySign, resultOf, DEFAULT_TEMPLATES } from '../../modules/checklist.js';
import { nextLink, verifyChain, GENESIS } from '../../modules/hash-chain.js';
import { searchProducts } from '../../modules/search.js';
import { SERVICE_TEMPLATES, SEED_MODELS } from '../../modules/seed-service.js';
import { DEMO_MANUAL_KEY, DEMO_MANUAL_PATH } from '../../modules/demo-manual.js';
import * as pics from '../../modules/machine-images.js';
import { planConnect, connectNotes, noteChange, locked, lockText, followHost } from '../../modules/equipment.js';
import { decide } from '../../supabase/functions/_shared/lockout.js';
import { createCustomerApi, ensureDemoCustomers } from './local-customer.js';
import { HELD_STAGES } from '../../modules/customer-state.js';
import { looksHuman, zoneFor } from '../../supabase/functions/_shared/drag-verify.js';

const KEY = 'mp_local_v1';
const SESSION_KEY = 'mp_local_session';
const day = 86400000;
const iso = (ms) => new Date(ms).toISOString();

function seed() {
  const t = Date.now();
  const W = uid();
  const users = [
    { id: uid(), email: 'admin@demo.local', password: 'demo', display_name: 'Demo Admin', role: 'admin', active: true, created_at: iso(t) },
    { id: uid(), email: 'mekaniker@demo.local', password: 'demo', display_name: 'Demo Mekaniker', role: 'mechanic', active: true, created_at: iso(t) },
    { id: uid(), email: 'mekaniker2@demo.local', password: 'demo', display_name: 'Kim Mekaniker', role: 'mechanic', active: true, created_at: iso(t) },
  ];
  const chatId = uid();
  const models = SEED_MODELS.map((m) => ({ code: m.code, name: m.name, manufacturer: m.manufacturer, manual_url: '', manual_path: m.code === 'IC325' ? DEMO_MANUAL_PATH : null, manual_public: m.code === 'IC325', notes: '', created_at: iso(t) }));
  const tasks = SERVICE_TEMPLATES.flatMap((tpl) => tpl.tasks.map((x) => ({
    id: uid(), model_code: tpl.model, task: x.task, kind: x.kind, every_days: x.days, every_months: x.months,
    every_hours: x.hours, manual: x.manual || '', page: x.page ?? null, verified: false, archived_at: null, created_at: iso(t),
  })));
  const templates = DEFAULT_TEMPLATES.map((d) => ({ id: uid(), kind: d.kind, name: d.name, items: [...d.items], created_by: users[0].id, created_at: iso(t), archived_at: null }));
  const mk = (model, seq, name, serial, extra = {}) => ({
    id: uid(), workshop_id: W, model_code: model, seq, number: `${model}-${seq}`, name, serial, order_number: '', notes: '', location_text: '', lat: null, lng: null, location_source: 'manual', location_at: null, accessories: [],
    assigned_to: null, archived_at: null, created_at: iso(t), public_token: newToken(), ...extra,
  });
  // equipment and models with options (modules/seed-equipment.js), the same as in the database
  for (const m of models) { if (m.manufacturer === 'HÄNY') { m.options = clone(PUMP_OPTIONS); m.notes = PUMP_NOTES[m.code] || m.notes; } m.category = m.category || 'maskin'; m.options = m.options || []; }
  for (const x of EXTRA_MODELS) models.push({ code: x.code, name: x.name, manufacturer: x.manufacturer, manual_url: '', manual_path: null, manual_public: false, notes: x.notes, category: x.category, options: clone(x.options), created_at: iso(t) });
  const machines = [
    mk('IC325', 1, 'Demo-pump A', 'DEMO-0001', { accessories: ['Datalogger DPV-H'] }),
    mk('IC325', 2, 'Demo-pump B', 'DEMO-0002'),
    mk('IC310', 1, 'Demo-pump C', 'DEMO-0003', { notes: 'Demodata - ersätt med riktiga maskiner.' }),
    mk('IC650712', 1, 'Demo-pump D', 'DEMO-0004'),
    ...EXTRA_MODELS.flatMap((x) => Array.from({ length: x.units }, (_, i) => mk(x.code, i + 1, '', ''))),
  ];
  for (const x of EXTRA_MODELS.filter((y) => y.host)) machines.find((m) => m.model_code === x.code).host_id = machines.find((m) => m.model_code === x.host).id;
  const ev = (m, kind, fromD, toD, title) => ({ id: uid(), machine_id: m.id, kind, title, note: '', starts_at: iso(t + fromD * day), ends_at: iso(t + toD * day), all_day: false, created_by: users[1].id, created_at: iso(t), cancelled_at: null });
  const msgs = [
    { id: 1, sender_id: users[0].id, recipient_id: null, machine_id: null, body: 'Välkommen till Maskinpark! Skriv här när något gäller en maskin, så ser alla det.', created_at: iso(t - 2 * day) },
    { id: 2, sender_id: users[1].id, recipient_id: users[0].id, machine_id: machines[0].id, body: 'Hej! IC325-1 är genomgången nu, hydrauloljan är fylld på.', created_at: iso(t - 3 * 3600000) },
    { id: 3, sender_id: users[0].id, recipient_id: users[1].id, machine_id: null, body: 'Tack! Då kan den hyras ut i morgon.', created_at: iso(t - 2 * 3600000) },
    { id: 4, sender_id: users[1].id, recipient_id: users[2].id, machine_id: null, body: 'Kan du ta pumpen vid port 2 i morgon? 👍', created_at: iso(t - 90 * 60000) },
    { id: 5, sender_id: users[2].id, recipient_id: null, chat_id: chatId, machine_id: null, body: 'Vem tar bilen till bygget på fredag?', created_at: iso(t - 60 * 60000) },
  ];
  const events = [ev(machines[0], 'rental', -3, 6.5, 'Hyra'), ev(machines[1], 'service', -1, 2, 'Service'), ev(machines[2], 'reserved', 10, 14, 'Bokad')];
  const products = [
    ['714.842', 'Kolvtätning 80 mm', 'Piston seal 80 mm'], ['714.900', 'O-ring 50x3', 'O-ring 50x3'], ['221.100', 'Hydraulolja HLP 46 (20 l)', 'Hydraulic oil HLP 46'],
    ['221.250', 'Oljefilterpatron', 'Oil filter cartridge'], ['330.015', 'Fettpatron 400 g', 'Grease cartridge 400 g'], ['330.020', 'Luftfilterpatron', 'Air filter cartridge'],
    ['415.007', 'Ventilkula 38 mm', 'Valve ball 38 mm'], ['415.010', 'Ventilsäte', 'Valve seat'],
  ].map(([p, sv, en]) => ({ id: uid(), manufacturer: 'DEMO', part_number: p, btk: '', name_sv: sv, name_en: en, alt_numbers: '', comments: 'Demodata', link: '', archived_at: null }));
  return {
    v: 2, manualKeys: { IC325: DEMO_MANUAL_KEY }, messages: msgs, cursors: [], chats: [{ id: chatId, name: 'Bygget', created_by: users[2].id, created_at: iso(t - 3600000) }],
    members: users.map((u) => ({ chat_id: chatId, user_id: u.id })), reactions: [], msgImages: {}, users, workshops: [{ id: W, name: 'Verkstad 1', created_at: iso(t), archived_at: null }], models, machines, events, tasks, records: [], templates,
    inspections: [], items: [], parts: [], images: [], products, audit: [], attempts: [], subs: [],
    settings: { contact_name: 'Demokontakt', contact_phone: '070-000 00 00', contact_email: 'kontakt@example.com', allowed_countries: ['SE', 'NO', 'DK', 'FI'], hidden_manufacturers: ['nycander', 'mapei', 'brutus', 'weber', 'cementa', 'heidelberg', 'kraft tool', 'ecobeton'], sms_gateways: [], order_email: '', order_company: '', mechanics_see_location: true },
  };
}

let db;
const load = () => {
  try { const raw = localStorage.getItem(KEY); if (raw) { const d = JSON.parse(raw); if (d && d.v === 2) { d.parts = d.parts || []; d.images = d.images || []; d.chats = d.chats || []; d.members = d.members || []; d.reactions = d.reactions || []; d.msgImages = d.msgImages || {};
      if (!d.users.some((u) => u.email === 'mekaniker2@demo.local') && d.users.some((u) => u.email === 'mekaniker@demo.local')) d.users.push({ id: uid(), email: 'mekaniker2@demo.local', password: 'demo', display_name: 'Kim Mekaniker', role: 'mechanic', active: true, created_at: iso(Date.now()) }); for (const m of d.machines) if (!m.public_token) m.public_token = newToken(); d.settings = { order_email: '', order_company: '', ...d.settings }; ensureDemoCustomers(d, uid); return d; } } } catch { /* corrupt or blocked: start fresh */ }
  { const s = seed(); ensureDemoCustomers(s, uid); return s; }
};
let emergency = false;                                                  // opened from a backup file: nothing is ever stored
const save = () => { if (emergency) return; try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* storage full or blocked: keep working in memory */ } };

let me = null;
const listeners = new Set();
const emit = () => listeners.forEach((f) => f(me));

async function audit(action, entity, entityId, details = {}) {
  const prev = db.audit.length ? db.audit[db.audit.length - 1] : null;
  const id = (prev ? prev.id : 0) + 1;
  const ts = new Date().toISOString().replace('Z', '000Z');
  const canon = [String(id), ts, me?.id || '', me?.email || 'system', action, entity, entityId || '', JSON.stringify(details)].join('\n');
  const prev_hash = prev ? prev.hash : GENESIS;
  db.audit.push({ id, ts, actor: me?.id || null, actor_email: me?.email || 'system', action, entity, entity_id: entityId || null, details, prev_hash, canon, hash: await nextLink(prev_hash, canon) });
  save();
}

/** the mechanic's point for a connection, in a running "Före utlämning" list (like connect_note in the database) */
function connectNote(gearId, hostId, on) {
  const insp = db.inspections.find((x) => x.machine_id === hostId && x.kind === 'predelivery' && x.status === 'open'); if (!insp) return;
  const named = (id) => { const m = db.machines.find((x) => x.id === id); const mo = db.models.find((x) => x.code === m.model_code) || {}; return { ...m, model_name: mo.name || m.model_code }; };
  const items = db.items.filter((x) => x.inspection_id === insp.id);
  const c = noteChange(items, named(gearId), named(hostId), on); if (!c) return;
  const now = new Date().toISOString();
  if (c.skip) {
    Object.assign(c.skip, { done: true, result: 'na', done_by: me.id, done_at: now });
    if (!c.skip.note) Object.assign(c.skip, { note: 'Utgår: kopplingen togs bort', note_by: me.id, note_at: now });
    return;
  }
  const position = items.reduce((n, x) => Math.max(n, x.position + 1), 0);
  db.items.push({ id: uid(), inspection_id: insp.id, position, label: c.add, done: false, note: '', done_by: null, done_at: null, result: null, note_by: null, note_at: null });
}
const needStaff = () => { if (!me || !me.active || !['mechanic', 'admin'].includes(me.role)) throw new ApiError('forbidden', 'Du har inte behörighet till det här.'); };
const HIDDEN_DEFAULT = ['nycander', 'mapei', 'brutus', 'weber', 'cementa', 'heidelberg', 'kraft tool', 'ecobeton'];
// manufacturers the catalogue leaves out (an administrator edits the list; a name STARTS with a listed word, case ignored)
const mfHidden = (m) => (Array.isArray(db.settings.hidden_manufacturers) ? db.settings.hidden_manufacturers : HIDDEN_DEFAULT).some((h) => String(h).trim() && String(m || '').toLowerCase().startsWith(String(h).trim().toLowerCase()));
const liveProducts = () => db.products.filter((p) => !p.archived_at && !mfHidden(p.manufacturer));
const noLink = (p) => (me && me.role === 'admin' ? p : { ...p, link: '' });
const seeLoc = () => !!me && (me.role === 'admin' || db.settings.mechanics_see_location !== false);   // shelf locations: administrators always, mechanics unless switched off
// an entry that ended over a day ago, or a move back into the past, is the administrator's (calendar_events_past_guard)
const pastGuard = (e, next = {}) => {
  if (me && me.role === 'admin') return;
  const edge = Date.now() - 864e5; const starts = 'starts_at' in next ? next.starts_at : e.starts_at; const ends = 'ends_at' in next ? next.ends_at : e.ends_at;
  if (Date.parse(e.ends_at) < edge) throw new ApiError('forbidden', 'Bara en administratör kan ändra en bokning som redan har avslutats.');
  if ((Date.parse(starts) < edge && Math.abs(Date.parse(starts) - Date.parse(e.starts_at)) > 864e5) || (Date.parse(ends) < edge && ends !== e.ends_at)) throw new ApiError('forbidden', 'Bara en administratör kan flytta en bokning bakåt i tiden.');
};
// the same limits as the calendar's guard in the database
const sensibleTime = (e) => { if (Date.parse(e.starts_at) < Date.parse('2020-01-01') || Date.parse(e.ends_at) > Date.now() + 6 * 365.25 * 864e5) throw new ApiError('invalid', 'Ange ett rimligt datum för bokningen.'); };
const heldByRequest = (test) => (db.requests || []).some((r) => HELD_STAGES.includes(r.status) && test(r));
const needAdmin = () => { if (!me || !me.active || me.role !== 'admin') throw new ApiError('forbidden', 'Det här kräver administratörsrättigheter.'); };
const REACTIONS = ['👍', '❤️', '😂', '😊', '🎉', '🙏', '👏'];
// can the signed-in person read this message (their own chats, the announcements, the groups they are in)? Never true for other people's chats.
const canRead = (id) => { const m = (db.messages || []).find((x) => x.id === id); return !!m && !!me && (m.chat_id ? db.members.some((x) => x.chat_id === m.chat_id && x.user_id === me.id) : (m.sender_id === me.id || m.recipient_id === me.id || m.recipient_id === null)); };
// pictures are kept for 90 days (the database does the same with purge_old_message_images()): the picture goes, the message and its text stay
async function purgeMessageImages() {
  let n = 0; const limit = Date.now() - 90 * day;
  for (const [id, i] of Object.entries(db.msgImages || {})) {
    if (i.removed_at || Date.parse(i.created_at) >= limit) continue;
    i.photo = null; i.thumb = null; i.removed_at = new Date().toISOString(); n++;
    const m = db.messages.find((x) => x.id === Number(id)); if (m) m.image_removed_at = i.removed_at;
  }
  if (n) { await audit('message.images_purged', 'messages', null, { count: n }); save(); }
}
const nameOf = (id) => { const u = db.users.find((x) => x.id === id); return id ? (u && u.display_name) || 'Mekaniker' : ''; };
const pub = (u) => (u ? { id: u.id, email: u.email, display_name: u.display_name, role: u.role, active: u.active, partner: !!u.partner } : null);
const eventsOf = (machineId) => db.events.filter((e) => e.machine_id === machineId && !e.cancelled_at);
function avail(machineId) {
  const inspecting = db.inspections.some((i) => i.machine_id === machineId && i.kind === 'incoming' && isLive(i));
  return toApiShape(availability(eventsOf(machineId), new Date(), { inspecting }));
}
const contact = () => ({ name: db.settings.contact_name, phone: db.settings.contact_phone, email: db.settings.contact_email });

const HELP_TTL = 3 * 60 * 1000, DUTY_TTL = 150 * 1000;
// the customer and the mechanic are two tabs of this browser, each with its own copy of the data: take the other tab's calls and duty from storage first
let helpSyncAt = 0;
function helpSync() {
  if (Date.now() - helpSyncAt < 250) return; helpSyncAt = Date.now();
  try { const raw = localStorage.getItem(KEY); if (!raw) return; const d = JSON.parse(raw); db.help_requests = Array.isArray(d.help_requests) ? d.help_requests : []; db.call_duty = d.call_duty && typeof d.call_duty === 'object' ? d.call_duty : {}; } catch { /* keep what this tab has */ }
}
const helpList = () => { helpSync(); return (db.help_requests = db.help_requests || []); };
const dutyMap = () => { helpSync(); return (db.call_duty = db.call_duty || {}); };
const anyoneOnDuty = () => Object.entries(dutyMap()).some(([uid, d]) => d.on && Date.now() - d.seen < DUTY_TTL && db.users.some((u) => u.id === uid && u.active && ['mechanic', 'admin'].includes(u.role)));

// Reads only. Every method that could change something is refused in emergency mode (the data is a copy; changes would be lost or mislead).
const READ_ONLY = /^(list|get|search|detail|browse|facets|count|kit|byToken|history|status|quota|init|verify|user|onChange|machine|contact|helpAvailable|helpStatus|images|image|tasksAll|recordsAll|fixes|tasks|records|openAll|templates|itemsFor|board|notes|head|people|unread|orderInfo|myPhone|myNotify|duty|logout)$/;
function readOnly(api) {
  const refuse = () => { throw new ApiError('readonly', 'Nödläge: det går bara att läsa. Inget kan sparas förrän Supabase fungerar igen.'); };
  const out = {};
  for (const [k, v] of Object.entries(api)) {
    if (v && typeof v === 'object') { out[k] = {}; for (const [n, f] of Object.entries(v)) out[k][n] = typeof f === 'function' && !READ_ONLY.test(n) ? async () => refuse() : f; } else out[k] = v;
  }
  // things the app asks in the background: answer quietly instead of showing an error every few seconds
  if (out.audit) out.audit.clientEvent = async () => {};
  if (out.calls) Object.assign(out.calls, { ping: async () => false, pending: async () => [], duty: async () => false });
  if (out.public) out.public.helpAvailable = async () => false;
  return out;
}

export function createLocalApi(opts = {}) {
  emergency = !!opts.emergency;
  db = emergency ? opts.data : load();
  if (emergency) { me = pub(db.users.find((u) => u.id === opts.as && u.active)) || null; }
  // restore a remembered session
  else try {
    const id = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
    me = pub(db.users.find((u) => u.id === id && u.active)) || null;
  } catch { me = null; }

  const cust = createCustomerApi({ db: () => db, me: () => me, save, audit, uid, ApiError, eventsOf, inspecting: (id) => db.inspections.some((i) => i.machine_id === id && i.kind === 'incoming' && isLive(i)), clone, isStaff: () => !!me && me.active && ['mechanic', 'admin'].includes(me.role) });
  const api = {
    mode: emergency ? 'emergency' : 'local',
    // användare / partner (js/api/local-customer.js): what customers may see and do, and the staff side of their requests
    customer: { ...cust.customer, async deleteAccount(password) {
      const u = me; if (!u || u.role !== 'user') throw new ApiError('forbidden', 'Du har inte behörighet till det här.');
      const row = db.users.find((x) => x.id === u.id); if (!row || row.password !== password) throw new ApiError('invalid', 'Fel lösenord.');
      await cust.customer.deleteAccount(); me = null; try { localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ } emit();
    } },
    requests: cust.requests,
    label: emergency ? 'NÖDLÄGE: du ser en säkerhetskopia' + (opts.at ? ' från ' + String(opts.at).slice(0, 16).replace('T', ' ') : '') + '. Det går bara att läsa.' : 'Demoläge: data sparas bara i den här webbläsaren och är inte säker.',

    auth: {
      async init() { return me; },
      async verify() { const u = me && db.users.find((x) => x.id === me.id); return u ? { id: u.id, role: u.role, active: u.active !== false } : null; },
      user: () => me,
      onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
      async status(email) {
        const key = 'e:' + String(email || '').trim().toLowerCase();
        const d = decide(db.attempts.filter((a) => a.key === key).map((a) => ({ at: a.at, ok: a.ok })));
        return { needsSlider: d.needsSlider, locked: d.locked, retryAfterSec: Math.ceil(d.retryAfterMs / 1000), challenge: d.needsSlider ? uid() : null };
      },
      async login({ email, password, remember, challenge, trace }) {
        const key = 'e:' + String(email || '').trim().toLowerCase();
        const d = decide(db.attempts.filter((a) => a.key === key).map((a) => ({ at: a.at, ok: a.ok })));
        if (d.locked) throw new ApiError('locked', 'För många försök. Vänta en stund och försök igen.', { retryAfterSec: Math.ceil(d.retryAfterMs / 1000) });
        if (d.needsSlider && !looksHuman(trace, zoneFor(challenge)).ok) throw new ApiError('slider', 'Dra reglaget för att visa att du är människa.', { challenge: uid() });
        await sleep(d.delayMs);
        const u = db.users.find((x) => x.email.toLowerCase() === String(email || '').trim().toLowerCase());
        if (!u || u.password !== password) {
          db.attempts.push({ key, ok: false, at: Date.now() }); save();
          me = null; await audit('login.failed', 'login', null, { fails: d.fails + 1 });
          const next = decide(db.attempts.filter((a) => a.key === key).map((a) => ({ at: a.at, ok: a.ok })));
          throw new ApiError('invalid', 'Fel e-post eller lösenord.', { needsSlider: next.needsSlider, challenge: next.needsSlider ? uid() : null });
        }
        if (!u.active) throw new ApiError('inactive', 'Kontot är inaktiverat. Kontakta en administratör.');
        db.attempts.push({ key, ok: true, at: Date.now() }); save();
        me = pub(u);
        try { localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY); (remember ? localStorage : sessionStorage).setItem(SESSION_KEY, u.id); } catch { /* not remembered */ }
        await audit('login.ok', 'login', u.id, {});
        emit();
        return me;
      },
      async logout() { me = null; if (emergency) { try { sessionStorage.removeItem('mp_emergency'); } catch { /* ignore */ } } try { localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY); } catch { /* nothing to clear */ } emit(); },
      async reset() { return true; },                                   // demo mode sends no mail
      async setPassword(pw, current) {
        const u = me && db.users.find((x) => x.id === me.id); if (!u) throw new ApiError('forbidden', 'Du är inte inloggad.');
        if (u.password !== current) throw new ApiError('wrongpassword', 'Det nuvarande lösenordet stämmer inte.');
        if (pw === current) throw new ApiError('invalid', 'Det nya lösenordet är samma som det nuvarande. Välj ett annat.');
        if (String(pw).length < 8) throw new ApiError('invalid', 'Minst 8 tecken.');
        u.password = pw; save();
      },
    },

    async checkCountry() { return { allowed: true, country: 'SE' }; },

    public: {
      // a customer's QR label holds a random token; the machine number alone opens nothing
      async machine(token) {
        const t = cleanText(token, { max: 40 });
        const m = /^[0-9a-f]{24}$/.test(t) ? db.machines.find((x) => x.public_token === t && !x.archived_at) : null;
        if (!m) return null;
        const mo = db.models.find((x) => x.code === m.model_code);
        const main = db.images.find((i) => i.machine_id === m.id && i.is_main);
        return { number: m.number, name: m.name, model: mo ? mo.name : m.model_code, manufacturer: mo ? mo.manufacturer : '', manual_url: mo ? mo.manual_url || null : null, manual_model: mo && mo.manual_public && mo.manual_path ? mo.code : null,
          accessories: m.accessories, image: main ? main.thumb : null,
          documents: (db.documents || []).filter((d) => d.model_code === m.model_code && d.is_public && !d.archived_at).sort((a, b) => a.position - b.position || a.code.localeCompare(b.code)).map((d) => ({ code: d.code, title: d.title })), availability: avail(m.id), contact: contact() };
      },
      async contact() { return contact(); },
      // asking for a call: the demo keeps requests in this browser, so you can try both sides in two tabs
      async helpAvailable() { return anyoneOnDuty(); },
      async requestHelp(token) {
        const t = cleanText(token, { max: 40 });
        const m = /^[0-9a-f]{24}$/.test(t) ? db.machines.find((x) => x.public_token === t && !x.archived_at) : null;
        if (!m) throw new ApiError('notfound', 'Maskinen hittades inte.');
        if (!anyoneOnDuty()) throw new ApiError('unavailable', 'Ingen mekaniker kan svara just nu.');
        const open = helpList().filter((r) => r.machine_id === m.id && ['waiting', 'ringing'].includes(r.status) && Date.now() - r.t < HELP_TTL);
        if (open.length >= 3) throw new ApiError('locked', 'Det är många samtal just nu. Försök igen om en stund.');
        const id = newToken();
        helpList().push({ id, machine_id: m.id, t: Date.now(), status: 'waiting', code: null, answered_by: null });
        save(); return id;
      },
      async attachHelpCode(id, code) {
        const r = helpList().find((x) => x.id === id);
        if (!r || r.status !== 'waiting' || Date.now() - r.t > HELP_TTL || !/^[0-9]{6}$/.test(String(code || ''))) return false;
        r.code = String(code); r.status = 'ringing'; save(); return true;
      },
      async cancelHelp(id) { const r = helpList().find((x) => x.id === id); if (r && ['waiting', 'ringing'].includes(r.status)) { r.status = 'cancelled'; r.code = null; save(); } },
      async helpStatus(id) {
        const r = helpList().find((x) => x.id === id); if (!r) return null;
        const u = r.answered_by && db.users.find((x) => x.id === r.answered_by);
        return { status: ['waiting', 'ringing'].includes(r.status) && Date.now() - r.t > HELP_TTL ? 'missed' : r.status, name: u ? u.display_name || 'Mekaniker' : null };
      },
    },

    machines: {
      async list({ includeArchived = false } = {}) {
        needStaff();
        return followHost(db.machines.filter((m) => includeArchived || !m.archived_at).map((m) => ({ ...clone(m), availability: avail(m.id), model_manufacturer: (db.models.find((x) => x.code === m.model_code) || {}).manufacturer || '', model_name: (db.models.find((x) => x.code === m.model_code) || {}).name || m.model_code,
          model_category: (db.models.find((x) => x.code === m.model_code) || {}).category || 'maskin', model_options: clone((db.models.find((x) => x.code === m.model_code) || {}).options || []),
          workshop_name: (db.workshops.find((w) => w.id === m.workshop_id) || {}).name || '' })));
      },
      async get(number) {
        needStaff();
        const m = db.machines.find((x) => x.number === String(number).toUpperCase());
        if (!m) return null;
        const mo = db.models.find((x) => x.code === m.model_code);
        return { ...clone(m), model: mo ? clone(mo) : null, availability: avail(m.id), workshop_name: (db.workshops.find((w) => w.id === m.workshop_id) || {}).name || '',
          assigned_name: (db.users.find((u) => u.id === m.assigned_to) || {}).display_name || '' };
      },
      async byToken(token) {            // staff who scan a customer's label are sent on to the staff page
        needStaff();
        const m = db.machines.find((x) => x.public_token === String(token));
        return m ? { id: m.id, number: m.number } : null;
      },
      async rotateToken(id) {
        needAdmin();
        const m = db.machines.find((x) => x.id === id); if (!m) throw new ApiError('notfound', 'Maskinen finns inte.');
        m.public_token = newToken(); await audit('update', 'machines', id, { changes: { public_token: { to: 'new' } } }); save(); return m.public_token;
      },
      // pictures (1-5): the list holds small copies only; the full picture is fetched one at a time
      async images(machineId) {
        needStaff();
        return pics.sorted(db.images.filter((i) => i.machine_id === machineId)).map(({ photo, ...rest }) => clone(rest));
      },
      async image(id) { needStaff(); const i = db.images.find((x) => x.id === id); return i ? { id: i.id, photo: i.photo } : null; },
      async addImage(machineId, { photo, thumb }) {
        needStaff();
        if (!pics.isJpegDataUrl(photo) || !pics.isJpegDataUrl(thumb) || photo.length > pics.MAX_PHOTO_CHARS || thumb.length > pics.MAX_THUMB_CHARS) throw new ApiError('invalid', 'Bilden är för stor eller har fel format.');
        const mine = db.images.filter((i) => i.machine_id === machineId);
        const id = uid();
        const next = pics.addImage(mine, { id, machine_id: machineId, photo, thumb, created_at: new Date().toISOString() });
        db.images = db.images.filter((i) => i.machine_id !== machineId).concat(next);
        await audit('machine.image_add', 'machines', machineId, { image: id }); save(); return id;
      },
      async setMainImage(id) {
        needStaff();
        const one = db.images.find((i) => i.id === id); if (!one) throw new ApiError('notfound', 'Bilden finns inte.');
        const next = pics.setMain(db.images.filter((i) => i.machine_id === one.machine_id), id);
        db.images = db.images.filter((i) => i.machine_id !== one.machine_id).concat(next);
        await audit('machine.image_main', 'machines', one.machine_id, { image: id }); save();
      },
      async reorderImages(machineId, ids) {
        needStaff();
        const next = pics.reorder(db.images.filter((i) => i.machine_id === machineId), ids);
        db.images = db.images.filter((i) => i.machine_id !== machineId).concat(next);
        await audit('machine.image_order', 'machines', machineId, { order: ids }); save();
      },
      async removeImage(id) {
        needStaff();
        const one = db.images.find((i) => i.id === id); if (!one) throw new ApiError('notfound', 'Bilden finns inte.');
        const next = pics.removeImage(db.images.filter((i) => i.machine_id === one.machine_id), id);
        db.images = db.images.filter((i) => i.machine_id !== one.machine_id).concat(next);
        await audit('machine.image_remove', 'machines', one.machine_id, { image: id }); save();
      },
      async create(p) {
        needAdmin();
        const model = normalizeModelCode(p.model_code);
        if (!isValidModelCode(model) || !db.models.find((m) => m.code === model)) throw new ApiError('invalid', 'Välj en giltig modell.');
        const number = p.number ? String(p.number).toUpperCase() : nextMachineNumber(model, db.machines.map((m) => m.number));
        const parsed = parseMachineNumber(number);
        if (!parsed || parsed.model !== model) throw new ApiError('invalid', 'Ogiltigt maskinnummer.');
        if (db.machines.some((m) => m.number === number)) throw new ApiError('conflict', 'Det numret finns redan.');
        const m = { id: uid(), workshop_id: p.workshop_id || db.workshops[0].id, model_code: model, seq: parsed.seq, number, name: cleanText(p.name, { max: 80 }), serial: cleanText(p.serial, { max: 80 }),
          order_number: cleanText(p.order_number, { max: 80 }), notes: cleanText(p.notes, { max: 4000, multiline: true }), accessories: (p.accessories || []).map((a) => cleanText(a, { max: 60 })).filter(Boolean).slice(0, 20),
          assigned_to: null, archived_at: null, created_at: new Date().toISOString(), public_token: newToken() };
        db.machines.push(m); await audit('insert', 'machines', m.id, { new: m }); return clone(m);
      },
      async update(id, patch) {
        needStaff();
        const m = db.machines.find((x) => x.id === id); if (!m) throw new ApiError('notfound', 'Maskinen finns inte.');
        if ('assigned_to' in patch && (patch.assigned_to || null) !== (m.assigned_to || null)) needAdmin();
        const allowed = { name: 80, serial: 80, order_number: 80, notes: 4000, location_text: 200 };
        const changes = {};
        for (const [k, max] of Object.entries(allowed)) if (k in patch) { const v = cleanText(patch[k], { max, multiline: k === 'notes' }); if (v !== m[k]) { changes[k] = { from: m[k], to: v }; m[k] = v; } }
        if ('lat' in patch || 'lng' in patch) { const p = cleanPoint(patch.lat ?? null, patch.lng ?? null); if (p.lat !== (m.lat ?? null) || p.lng !== (m.lng ?? null)) { changes.point = { to: p }; m.lat = p.lat; m.lng = p.lng; } }
        if (changes.location_text || changes.point) { m.location_source = 'manual'; m.location_at = new Date().toISOString(); }
        if ('accessories' in patch) { m.accessories = patch.accessories.map((a) => cleanText(a, { max: 60 })).filter(Boolean).slice(0, 20); changes.accessories = { to: m.accessories }; }
        if ('assigned_to' in patch) { m.assigned_to = patch.assigned_to || null; changes.assigned_to = { to: m.assigned_to }; }
        if (Object.keys(changes).length) await audit('update', 'machines', id, { changes });
        save();
      },
      /** connect a piece of equipment to a machine (same rule and answer as connect_equipment in the database): { ok } or { ok: false, conflict, ... } */
      async connectEquipment(equipmentId, hostId, { replace = false } = {}) {
        needStaff();
        const rows = db.machines.map((m) => ({ ...m, model_category: (db.models.find((x) => x.code === m.model_code) || {}).category || 'maskin', model_manufacturer: (db.models.find((x) => x.code === m.model_code) || {}).manufacturer || '' }));
        const r = planConnect(rows, equipmentId, hostId, replace);
        if (!r.ok) { if (r.conflict === 'invalid') throw new ApiError('invalid', r.message); return r; }
        for (const c of r.set) {
          const m = db.machines.find((x) => x.id === c.id); const from = m.host_id || null;
          await audit('update', 'machines', c.id, { changes: { host_id: { from, to: c.host_id } } }); m.host_id = c.host_id;
          if (from) connectNote(c.id, from, false);                    // it left that machine
          connectNote(c.id, c.host_id, true);                          // and a running "Före utlämning" list here gets the note at once
        }
        save(); return r;
      },
      async disconnectEquipment(id) {
        needStaff();
        const m = db.machines.find((x) => x.id === id); if (!m || !m.host_id) return;
        if (locked(m)) throw new ApiError('invalid', lockText(m));
        const from = m.host_id;
        await audit('update', 'machines', id, { changes: { host_id: { from, to: null } } }); m.host_id = null; connectNote(id, from, false); save();
      },
      async archive(id, on = true) {
        needAdmin();
        const m = db.machines.find((x) => x.id === id); if (!m) return;
        if (on && heldByRequest((r) => r.machine_id === id)) throw new ApiError('invalid', 'Maskinen har en pågående bokning från en kund. Avsluta eller avbryt den under Förfrågningar först.');
        m.archived_at = on ? (m.archived_at || new Date().toISOString()) : null;
        await audit('update', 'machines', id, { changes: { archived_at: { to: m.archived_at } } });
      },
    },

    models: {
      async list() { needStaff(); return clone(db.models); },
      async save(p) {
        needAdmin();
        const code = normalizeModelCode(p.code);
        if (!isValidModelCode(code)) throw new ApiError('invalid', 'Ogiltig modellkod.');
        const url = p.manual_url ? String(p.manual_url).trim() : '';
        if (url && !/^https?:\/\//i.test(url)) throw new ApiError('invalid', 'Manuallänken måste börja med http:// eller https://');
        let m = db.models.find((x) => x.code === code);
        const row = { code, name: cleanText(p.name, { max: 80 }) || code, manufacturer: cleanText(p.manufacturer, { max: 80 }), manual_url: url, notes: cleanText(p.notes, { max: 2000, multiline: true }) };
        if (m) Object.assign(m, row); else { m = { ...row, created_at: new Date().toISOString() }; db.models.push(m); }
        await audit(m ? 'update' : 'insert', 'machine_models', code, { new: row });
      },
    },

    assistant: {
      // demo mode has no server to hold a shared key: use a personal key (Assistent > Inställningar) - the manuals are searchable without any
      async status() { return { shared: false }; },
      async quota() { return null; },
      // demo: no server and no key; the question is counted like the real one (5 a day, partner 10) and the answer is just the manual passages
      async customerQuota() { const u = me; if (!u || u.role !== 'user') return null; const day = new Date().toISOString().slice(0, 10); const c = (db.assistantUse || {})[u.id]; return { limit: u.partner ? 10 : 5, used: c && c.day === day ? c.n : 0 }; },
      async customerChat({ passages }) {
        const u = me; if (!u || u.role !== 'user') throw new ApiError('forbidden', 'Du har inte behörighet till det här.');
        const q = await this.customerQuota(); if (q.used >= q.limit) { const e = new ApiError('dailylimit', `Du har ställt dina ${q.limit} frågor för i dag. Försök igen i morgon, eller kontakta oss.`); e.customer = q; throw e; }
        db.assistantUse = db.assistantUse || {}; db.assistantUse[u.id] = { day: new Date().toISOString().slice(0, 10), n: q.used + 1 }; save();
        return { reply: passages ? 'I demoläge finns ingen AI kopplad. Det här är de bästa träffarna i dina manualer:\n\n' + String(passages).slice(0, 900) : 'I demoläge finns ingen AI kopplad.', model: 'demo', customer: { limit: q.limit, used: q.used + 1 } };
      },
      async chat() { throw new ApiError('nokey', 'I demoläge finns ingen delad nyckel. Lägg in din egen Groq-nyckel under Inställningar.'); },
      keys: {
        async list() { needAdmin(); return []; },
        async add() { needAdmin(); throw new ApiError('invalid', 'Delade nycklar sparas i databasen och finns inte i demoläge.'); },
        async remove() { needAdmin(); },
      },
    },

    manuals: {
      async get(model) {
        const code = String(model || '').toUpperCase();
        const staffNow = !!me && me.active && ['mechanic', 'admin'].includes(me.role);
        const doc = (db.documents || []).find((d) => d.code === code && !d.archived_at);
        if (doc) { const dk = db.manualKeys && db.manualKeys[doc.code]; return dk && (staffNow || doc.is_public || cust.mayOpen(doc.code)) ? { model: doc.code, name: doc.title, path: doc.path, key: dk, public: !!doc.is_public } : null; }
        const mo = db.models.find((x) => x.code === code);
        if (!mo || !mo.manual_path) return null;
        const staff = !!me && me.active && ['mechanic', 'admin'].includes(me.role);
        if (!staff && !mo.manual_public && !cust.mayOpen(mo.code)) return null;
        const key = db.manualKeys && db.manualKeys[mo.code];
        return key ? { model: mo.code, name: mo.name, path: mo.manual_path, key, public: !!mo.manual_public } : null;
      },
      async set({ model, key, path, isPublic }) {
        needAdmin();
        const mo = db.models.find((x) => x.code === model); if (!mo) throw new ApiError('notfound', 'Modellen finns inte.');
        if (!/^manuals\/[A-Za-z0-9._-]{1,40}$/.test(String(path || ''))) throw new ApiError('invalid', 'Ogiltig mapp (ska vara manuals/NAMN).');
        if (key) { if (!/^[A-Za-z0-9_-]{43}=?$/.test(String(key).trim())) throw new ApiError('invalid', 'Nyckeln ska vara de 43 tecken som skriptet skrev ut.'); db.manualKeys = db.manualKeys || {}; db.manualKeys[model] = String(key).trim(); }
        mo.manual_path = path; mo.manual_public = !!isPublic;
        await audit('manual.set', 'machine_models', model, { path, public: !!isPublic, key_changed: !!key });
      },
    },

    documents: {
      async list(model) { needStaff(); return clone((db.documents || []).filter((d) => d.model_code === model && !d.archived_at).sort((a, b) => a.position - b.position || a.code.localeCompare(b.code))); },
      async set({ code, model, title, key, path, isPublic, position }) {
        needAdmin(); db.documents = db.documents || []; db.manualKeys = db.manualKeys || {};
        const c = String(code || '').toUpperCase().trim();
        if (!/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(c)) throw new ApiError('invalid', 'Ogiltig dokumentkod.');
        if (db.models.some((x) => x.code === c)) throw new ApiError('invalid', 'Koden är en modell - välj en annan.');
        if (!db.models.some((x) => x.code === model)) throw new ApiError('notfound', 'Modellen finns inte.');
        if (!/^manuals\/[A-Za-z0-9._-]{1,40}$/.test(String(path || ''))) throw new ApiError('invalid', 'Ogiltig mapp (ska vara manuals/NAMN).');
        const old = db.documents.find((d) => d.code === c);
        if (key) { if (!/^[A-Za-z0-9_-]{43}=?$/.test(String(key).trim())) throw new ApiError('invalid', 'Nyckeln ska vara de 43 tecken som skriptet skrev ut.'); db.manualKeys[c] = String(key).trim(); }
        else if (!old) throw new ApiError('invalid', 'Ett nytt dokument behöver sin nyckel.');
        const row = { code: c, model_code: model, title: cleanText(title, { max: 80 }) || c, path, is_public: !!isPublic, position: Math.min(99, Math.max(1, Number(position) || 1)), archived_at: null };
        if (old) Object.assign(old, row); else db.documents.push({ ...row, created_at: new Date().toISOString() });
        await audit('document.set', 'model_documents', c, { model, path, public: !!isPublic, key_changed: !!key });
      },
      async archive(code) {
        needAdmin(); const d = (db.documents || []).find((x) => x.code === code); if (!d) throw new ApiError('notfound', 'Dokumentet finns inte.');
        d.archived_at = new Date().toISOString(); await audit('document.archive', 'model_documents', code, { archived: true });
      },
    },

    workshops: {
      async list() { needStaff(); return clone(db.workshops.filter((w) => !w.archived_at)); },
      async save(p) { needAdmin(); const name = cleanText(p.name, { max: 80 }); if (!name) throw new ApiError('invalid', 'Ange ett namn.'); const w = { id: uid(), name, created_at: new Date().toISOString(), archived_at: null }; db.workshops.push(w); await audit('insert', 'workshops', w.id, { new: w }); },
    },

    events: {
      async list({ from, to } = {}) {
        needStaff();
        const f = from ? new Date(from).getTime() : -Infinity; const t = to ? new Date(to).getTime() : Infinity;
        return db.events.filter((e) => new Date(e.starts_at).getTime() < t && new Date(e.ends_at).getTime() > f)
          .map((e) => ({ ...clone(e), machine_number: (db.machines.find((m) => m.id === e.machine_id) || {}).number || '?' }));
      },
      async create(p) {
        needStaff();
        if (!db.machines.some((m) => m.id === p.machine_id)) throw new ApiError('notfound', 'Välj en maskin.');
        if (!['rental', 'service', 'reserved'].includes(p.kind)) throw new ApiError('invalid', 'Välj typ.');
        if (!(new Date(p.ends_at) > new Date(p.starts_at))) throw new ApiError('invalid', 'Slutet måste vara efter starten.');
        sensibleTime(p);
        const e = { id: uid(), machine_id: p.machine_id, kind: p.kind, title: cleanText(p.title, { max: 120 }), note: cleanText(p.note, { max: 2000, multiline: true }), starts_at: p.starts_at, ends_at: p.ends_at, all_day: !!p.all_day, group_id: p.group_id || null, options: cleanOptions(p.options), created_by: me.id, created_at: new Date().toISOString(), cancelled_at: null };
        db.events.push(e); await audit('insert', 'calendar_events', e.id, { new: e }); return clone(e);
      },
      async update(id, p) {
        needStaff();
        const e = db.events.find((x) => x.id === id); if (!e) throw new ApiError('notfound', 'Händelsen finns inte.');
        pastGuard(e, p);
        if (('starts_at' in p && p.starts_at !== e.starts_at) || ('ends_at' in p && p.ends_at !== e.ends_at)) sensibleTime({ starts_at: p.starts_at ?? e.starts_at, ends_at: p.ends_at ?? e.ends_at });
        const changes = {};
        if ('machine_id' in p && p.machine_id !== e.machine_id) { if (!db.machines.some((m) => m.id === p.machine_id)) throw new ApiError('notfound', 'Välj en maskin.'); changes.machine_id = { from: e.machine_id, to: p.machine_id }; e.machine_id = p.machine_id; }
        for (const k of ['kind', 'title', 'note', 'starts_at', 'ends_at', 'all_day']) if (k in p && p[k] !== e[k]) { changes[k] = { from: e[k], to: p[k] }; e[k] = k === 'title' ? cleanText(p[k], { max: 120 }) : k === 'note' ? cleanText(p[k], { max: 2000, multiline: true }) : p[k]; }
        if ('options' in p) { const o = cleanOptions(p.options); if (JSON.stringify(o) !== JSON.stringify(e.options || [])) { changes.options = { from: e.options || [], to: o }; e.options = o; } }
        if (!(new Date(e.ends_at) > new Date(e.starts_at))) throw new ApiError('invalid', 'Slutet måste vara efter starten.');
        if (Object.keys(changes).length) await audit('update', 'calendar_events', id, { changes });
        save();
      },
      async history(id) {
        needStaff(); const num = (mid) => (db.machines.find((m) => m.id === mid) || {}).number || null;
        return clone(db.audit.filter((a) => a.entity === 'calendar_events' && a.entity_id === id).map((a) => {
          const d = clone(a.details || {}); if (d.changes && d.changes.machine_id) d.changes.machine_id = { from: num(d.changes.machine_id.from), to: num(d.changes.machine_id.to) };
          return { id: a.id, ts: a.ts, actor_name: nameOf(a.actor) || 'okänd användare', action: a.action, details: d };
        }));
      },
      async cancel(id) { needStaff(); const e = db.events.find((x) => x.id === id); if (!e) return; pastGuard(e);
        if (!e.cancelled_at && heldByRequest((r) => r.event_id === (e.group_id || e.id))) throw new ApiError('invalid', 'Den här bokningen hör till en kunds förfrågan. Avbryt eller avsluta den under Förfrågningar.');
        e.cancelled_at = new Date().toISOString(); await audit('update', 'calendar_events', id, { changes: { cancelled_at: { to: e.cancelled_at } } }); },
    },

    service: {
      async tasksAll() { needStaff(); return clone(db.tasks.filter((t) => !t.archived_at)); },
      async recordsAll() { needStaff(); return clone(db.records); },
      async fixes() { needStaff(); return clone(db.records.filter((r) => String(r.task).startsWith('Löst fel: ') || r.corrects_id).sort((a, b) => new Date(b.done_at) - new Date(a.done_at))); },
      async tasks(modelCode) { needStaff(); return clone(db.tasks.filter((t) => t.model_code === modelCode && !t.archived_at)); },
      async records(machineId) {
        needStaff();
        return clone(db.records.filter((r) => r.machine_id === machineId).sort((a, b) => new Date(b.done_at) - new Date(a.done_at)))
          .map((r) => ({ ...r, done_by_name: (db.users.find((u) => u.id === r.done_by) || {}).display_name || '' }));
      },
      async addRecord(p) {
        needStaff();
        const task = cleanText(p.task, { max: 400 }); if (!task) throw new ApiError('invalid', 'Beskriv vad som gjordes.');
        if (p.corrects_id) {
          if (!db.records.some((x) => x.id === p.corrects_id && x.machine_id === p.machine_id)) throw new ApiError('invalid', 'En rättelse måste gälla en post på samma maskin.');
          if (db.records.some((x) => x.corrects_id === p.corrects_id)) throw new ApiError('conflict', 'Posten är redan rättad.');
        }
        if (p.done_at && Date.parse(p.done_at) > Date.now() + 86400000) throw new ApiError('invalid', 'Datumet ligger framåt i tiden. Ange när det gjordes.');
        const r = { id: uid(), machine_id: p.machine_id, task_id: p.task_id || null, task, done_at: p.done_at || new Date().toISOString(), done_by: me.id, operating_hours: p.operating_hours ?? null, note: cleanText(p.note, { max: 2000, multiline: true }), corrects_id: p.corrects_id || null, created_at: new Date().toISOString() };
        db.records.push(r); await audit('insert', 'service_records', r.id, { new: r }); return clone(r);
      },
      async verify(id, on = true) { needStaff(); const t = db.tasks.find((x) => x.id === id); if (t) { t.verified = !!on; await audit('update', 'service_tasks', id, { changes: { verified: { to: !!on } } }); } },
    },

    inspections: {
      async openAll() { needStaff(); return clone(db.inspections.filter((i) => i.status === 'open')); },
      async templates() { needStaff(); return clone(db.templates.filter((t) => !t.archived_at)); },
      async itemsFor(ids) { needStaff(); return Object.fromEntries([...new Set(ids || [])].map((id) => [id, db.items.filter((x) => x.inspection_id === id).map((x) => ({ done: x.done, result: x.result }))])); },
      async saveTemplate(p) {
        needStaff();
        const items = (p.items || []).map((i) => cleanText(i, { max: 200 })).filter(Boolean).slice(0, 60);
        const name = cleanText(p.name, { max: 80 });
        if (!name || !items.length) throw new ApiError('invalid', 'Ange namn och minst en punkt.');
        if (p.id) {
          const t = db.templates.find((x) => x.id === p.id); if (!t) throw new ApiError('notfound', 'Mallen finns inte.');
          if (isLocked(t.created_at)) throw new ApiError('locked_edit', 'Mallen är låst: den kunde bara ändras under 24 timmar efter att den skapades.');
          Object.assign(t, { name, items, kind: p.kind || t.kind }); await audit('update', 'inspection_templates', t.id, { changes: { name: { to: name }, items: { to: items } } }); return clone(t);
        }
        const t = { id: uid(), kind: p.kind || 'other', name, items, created_by: me.id, created_at: new Date().toISOString(), archived_at: null };
        db.templates.push(t); await audit('insert', 'inspection_templates', t.id, { new: t }); return clone(t);
      },
      async list(machineId) { needStaff(); return clone(db.inspections.filter((i) => i.machine_id === machineId).sort((a, b) => new Date(b.created_at) - new Date(a.created_at))); },
      async get(id) {
        needStaff();
        const i = db.inspections.find((x) => x.id === id); if (!i) return null;
        return { ...clone(i), started_by_name: nameOf(i.started_by), cancelled_by_name: nameOf(i.cancelled_by), items: clone(db.items.filter((x) => x.inspection_id === id).sort((a, b) => a.position - b.position)).map((x) => ({ ...x, done_by_name: nameOf(x.done_by), note_by_name: nameOf(x.note_by) })) };
      },
      async start(machineId, templateId) {
        needStaff();
        const t = db.templates.find((x) => x.id === templateId && !x.archived_at); if (!t) throw new ApiError('notfound', 'Mallen finns inte.');
        const running = db.inspections.find((x) => x.machine_id === machineId && x.kind === t.kind && isLive(x));
        if (running) return running.id;                        // already running: open that one instead of a duplicate
        const rowsNow = db.machines.map((m) => { const mo = db.models.find((x) => x.code === m.model_code) || {}; return { ...m, model_category: mo.category || 'maskin', model_name: mo.name || m.model_code }; });
        const connect = t.kind === 'predelivery' ? connectNotes(rowsNow, machineId) : [];       // "Koppla DPV-H-1 (...) till IC311-1": the equipment on the machine comes first
        const i = { id: uid(), machine_id: machineId, template_id: t.id, kind: t.kind, name: t.name, status: 'open', started_by: me.id, notes: '', created_at: new Date().toISOString(), completed_at: null, paused_at: null };
        db.inspections.push(i);
        [...connect, ...t.items].forEach((label, position) => db.items.push({ id: uid(), inspection_id: i.id, position, label, done: false, note: '', done_by: null, done_at: null, result: null, note_by: null, note_at: null }));
        await audit('insert', 'inspections', i.id, { new: i }); return i.id;
      },
      // the same rules as the database triggers in supabase/schema.sql: work only while the inspection runs; a signed point is concrete after 24 h
      async setItem(id, patch) {
        needStaff();
        const it = db.items.find((x) => x.id === id); if (!it) throw new ApiError('notfound', 'Punkten finns inte.');
        const insp = db.inspections.find((x) => x.id === it.inspection_id);
        if (insp.status === 'done') throw new ApiError('locked_edit', 'Besiktningen är avslutad och kan inte ändras.');
        if (insp.status === 'cancelled') throw new ApiError('locked_edit', 'Besiktningen är avbruten.');
        if (insp.status === 'paused') throw new ApiError('locked_edit', 'Besiktningen är pausad: återuppta den först.');
        if (itemLocked(it)) throw new ApiError('locked_edit', 'Punkten signerades för mer än 24 timmar sedan och är låst.');
        const done = 'done' in patch ? !!patch.done : it.done;
        const result = done ? patch.result || resultOf(it) || 'ok' : null;
        if (done && !['ok', 'fault', 'na'].includes(result)) throw new ApiError('invalid', 'Okänt resultat.');
        const resign = done !== it.done || result !== resultOf(it);
        if (resign && !maySign(it, me)) throw new ApiError('locked_edit', 'Punkten är signerad av någon annan. Bara den personen eller en administratör kan ändra den.');
        if (resign) { it.done = done; it.result = result; it.done_by = done ? me.id : null; it.done_at = done ? new Date().toISOString() : null; }
        if ('note' in patch) {
          const note = cleanText(patch.note, { max: 1000, multiline: true });
          if (note !== it.note) { it.note = note; it.note_by = note ? me.id : null; it.note_at = note ? new Date().toISOString() : null; }
        }
        await audit('update', 'inspection_items', id, { changes: { done: { to: it.done }, result: { to: it.result }, note: { to: it.note } } });
      },
      async setStatus(id, status) {
        needStaff();
        const i = db.inspections.find((x) => x.id === id); if (!i) throw new ApiError('notfound', 'Besiktningen finns inte.');
        if (!isLive(i)) throw new ApiError('locked_edit', i.status === 'done' ? 'Besiktningen är avslutad.' : 'Besiktningen är avbruten.');
        if (!['open', 'paused'].includes(status)) throw new ApiError('invalid', 'Okänd status.');
        i.status = status; i.paused_at = status === 'paused' ? (i.paused_at || new Date().toISOString()) : null;
        await audit('update', 'inspections', id, { changes: { status: { to: status } } });
      },
      /** started by mistake: stays in the history with who and why, and no longer counts */
      async cancel(id, reason) {
        needStaff();
        const i = db.inspections.find((x) => x.id === id); if (!i) throw new ApiError('notfound', 'Besiktningen finns inte.');
        if (!isLive(i)) throw new ApiError('locked_edit', 'Bara en pågående besiktning kan avbrytas.');
        const why = cleanText(reason, { max: 300 });
        if (!why) throw new ApiError('invalid', 'Skriv varför besiktningen avbryts.');
        Object.assign(i, { status: 'cancelled', cancel_reason: why, cancelled_by: me.id, cancelled_at: new Date().toISOString(), paused_at: null });
        await audit('update', 'inspections', id, { changes: { status: { to: 'cancelled' }, cancel_reason: { to: why } } });
      },
      async complete(id) {
        needStaff();
        const i = db.inspections.find((x) => x.id === id); if (!i) return;
        if (!isLive(i)) throw new ApiError('locked_edit', i.status === 'done' ? 'Besiktningen är redan avslutad.' : 'Besiktningen är avbruten.');
        if (db.items.some((x) => x.inspection_id === id && !x.done)) throw new ApiError('locked_edit', 'Alla punkter måste vara signerade innan besiktningen avslutas.');
        i.status = 'done'; i.completed_at = new Date().toISOString(); i.paused_at = null; await audit('update', 'inspections', id, { changes: { status: { to: 'done' } } });
      },
      /** the incoming-machines board: running and paused inspections (the page puts the latest on top) and what was finished today */
      async board() {
        needStaff();
        const day = new Date(); day.setHours(0, 0, 0, 0);
        const rows = db.inspections.filter((i) => isLive(i) || (i.status === 'done' && new Date(i.completed_at) >= day));
        return clone(rows).map((i) => { const items = db.items.filter((x) => x.inspection_id === i.id); return { ...i, started_by_name: nameOf(i.started_by), total: items.length, done: items.filter((x) => x.done).length, notes: items.filter((x) => x.note).length, faults: items.filter((x) => resultOf(x) === 'fault').length }; });
      },
      /** notes written on points of running / paused inspections - they show on the overview, for staff only */
      async notes() {
        needStaff();
        const live = new Map(db.inspections.filter(isLive).map((i) => [i.id, i]));
        return clone(db.items.filter((x) => x.note && live.has(x.inspection_id))).map((x) => ({ id: x.id, inspection_id: x.inspection_id, machine_id: live.get(x.inspection_id).machine_id, label: x.label, note: x.note, by_name: nameOf(x.note_by), at: x.note_at, fault: resultOf(x) === 'fault' }));
      },
    },

    parts: {
      async list({ status } = {}) {
        needStaff();
        const want = status ? [].concat(status) : null;
        return clone(db.parts.filter((p) => !want || want.includes(p.status)).sort((a, b) => new Date(b.created_at) - new Date(a.created_at)))
          .map((p) => ({ ...p, machine_number: (db.machines.find((m) => m.id === p.machine_id) || {}).number || '?', requested_by_name: nameOf(p.requested_by) }));
      },
      async request(p) {
        needStaff();
        const name = cleanText(p.name, { max: 300 }); const qty = Math.round(Number(p.qty));
        if (!name) throw new ApiError('invalid', 'Ange vilken del.');
        if (!(qty >= 1 && qty <= 999)) throw new ApiError('invalid', 'Antalet måste vara 1-999.');
        if (!db.machines.some((m) => m.id === p.machine_id)) throw new ApiError('notfound', 'Välj en maskin.');
        const r = { id: uid(), machine_id: p.machine_id, inspection_id: p.inspection_id || null, product_id: p.product_id || null, part_number: cleanText(p.part_number, { max: 60 }), name, qty, note: cleanText(p.note, { max: 500 }),
          status: 'requested', requested_by: me.id, created_at: new Date().toISOString(), ordered_by: null, ordered_at: null };
        db.parts.push(r); await audit('insert', 'parts_requests', r.id, { new: r }); return clone(r);
      },
      async setStatus(id, status) {
        needStaff();
        const r = db.parts.find((x) => x.id === id); if (!r) throw new ApiError('notfound', 'Beställningen finns inte.');
        if (['received', 'cancelled'].includes(r.status)) throw new ApiError('locked_edit', 'Den här beställningen är avslutad.');
        if (!['requested', 'ordered', 'received', 'cancelled'].includes(status)) throw new ApiError('invalid', 'Okänd status.');
        r.status = status; if (status === 'ordered') { r.ordered_by = me.id; r.ordered_at = new Date().toISOString(); }
        await audit('update', 'parts_requests', id, { changes: { status: { to: status } } });
      },
    },

    products: {
      async search(q) {
        needStaff();
        const r = searchProducts(liveProducts(), q); const hide = (rows) => rows.map((p) => noLink(seeLoc() ? p : { ...p, location: '' }));
        return { exact: hide(r.exact), similar: hide(r.similar), didYouMean: r.didYouMean };
      },
      async detail(id) {
        needStaff(); const p = liveProducts().find((x) => x.id === id); if (!p) return null;
        const c = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const same = liveProducts().filter((x) => x.id !== id && c(p.part_number).length >= 3 && (c(x.part_number) === c(p.part_number) || c(x.alt_numbers).includes(c(p.part_number))));
        const alike = liveProducts().filter((x) => x.id !== id && c(p.part_number).length >= 4 && c(x.part_number).slice(0, Math.max(c(p.part_number).length - 2, 3)) === c(p.part_number).slice(0, Math.max(c(p.part_number).length - 2, 3)));
        const brief = (x, why) => ({ id: x.id, part_number: x.part_number, manufacturer: x.manufacturer, name: x.name_sv || x.name_en, thumb: x.image_thumb_url || '', stock: x.stock ?? null, ...(why ? { why } : {}) });
        return { ...noLink(p), ...(seeLoc() ? {} : { location: '' }), images: [], kits: [], related: same.slice(0, 12).map((x) => brief(x, 'samma nummer')), similar: alike.slice(0, 12).map((x) => brief(x)) };
      },
      async kit() { needStaff(); return []; },
      async facets() {
        needStaff(); const live = liveProducts(); const tally = (f) => { const m = new Map(); for (const p of live) { const k = f(p); if (k) m.set(k, (m.get(k) || 0) + 1); } return [...m].map(([name, n]) => ({ name, n })); };
        return { total: live.length, manufacturers: tally((p) => p.manufacturer).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)), locations: seeLoc() ? tally((p) => (String(p.location || '').match(/^[A-Za-z]+/) || [''])[0].toUpperCase()).sort((a, b) => a.name.localeCompare(b.name)) : [] };
      },
      async browse({ manufacturer = '', location = '', stock = '', image = false, text = '', sort = 'number', limit = 60, offset = 0 } = {}) {
        needStaff(); const t = String(text || '').trim().toLowerCase();
        let rows = liveProducts().filter((p) => (!manufacturer || p.manufacturer === manufacturer) && (!location || !seeLoc() || String(p.location || '').toUpperCase().startsWith(String(location).toUpperCase()))
          && (!stock || (stock === 'in' ? (p.stock || 0) > 0 : (p.stock || 0) <= 0)) && (!image || p.image_thumb_url) && (!t || [p.part_number, p.name_sv, p.name_en, p.alt_numbers, p.comments, p.btk].join(' ').toLowerCase().includes(t)));
        const nm = (p) => String(p.name_sv || p.name_en || '').toLowerCase();
        const cmp = { name: (a, b) => nm(a).localeCompare(nm(b)), manufacturer: (a, b) => String(a.manufacturer).localeCompare(b.manufacturer), location: (a, b) => String(a.location || '').localeCompare(b.location || ''), stock: (a, b) => (b.stock ?? -1) - (a.stock ?? -1) }[sort];
        rows = rows.slice().sort((a, b) => (cmp ? cmp(a, b) : 0) || String(a.part_number).toLowerCase().localeCompare(String(b.part_number).toLowerCase()));
        return rows.slice(offset, offset + Math.min(Math.max(limit, 1), 200)).map((p) => ({ ...noLink(p), ...(seeLoc() ? {} : { location: '' }), total: rows.length }));
      },
      async syncWarehouse() { needAdmin(); throw new ApiError('invalid', 'Lagerappen kan bara hämtas från den riktiga databasen, inte i demoläge.'); },
      async count() { needStaff(); return db.products.length; },
      async import(rows) {
        needAdmin();
        let inserted = 0, updated = 0, skipped = 0;
        for (const r of rows) {
          const part = cleanText(r.part_number, { max: 60 }); const mf = cleanText(r.manufacturer, { max: 80 });
          if (!part) { skipped++; continue; }
          const row = { manufacturer: mf, part_number: part, btk: cleanText(r.btk, { max: 40 }), name_sv: cleanText(r.name_sv, { max: 300 }), name_en: cleanText(r.name_en, { max: 300 }),
            alt_numbers: cleanText(r.alt_numbers, { max: 300 }), comments: cleanText(r.comments, { max: 1000 }), link: /^https?:\/\//i.test(r.link || '') ? String(r.link).slice(0, 2000) : '', archived_at: null };
          const ex = db.products.find((p) => p.manufacturer === mf && p.part_number === part);
          if (ex) { Object.assign(ex, row); updated++; } else { db.products.push({ id: uid(), ...row }); inserted++; }
        }
        await audit('import', 'products', null, { inserted, updated, skipped });
        return { inserted, updated, skipped };
      },
    },

    audit: {
      async list(limit = 500) { needAdmin(); return clone(db.audit.slice(-limit).reverse()); },
      async verify() { needAdmin(); const r = await verifyChain(db.audit); return { ok: r.ok, checked: r.checked, broken_at: r.brokenAt, reason: r.reason, head: r.head }; },
      async head() { const h = db.audit[db.audit.length - 1]; return h ? { id: h.id, hash: h.hash, at: h.ts } : { id: 0, hash: GENESIS, at: null }; },
      async clientEvent(action, details) { needStaff(); await audit('client.' + action, 'client', null, details || {}); },
    },

    users: {
      async list() { needAdmin(); return db.users.map(pub); },
      async myPhone() { needStaff(); return clone((db.phones || {})[me.id] || null); },
      async myNotify() { needStaff(); return clone((db.notify || {})[me.id] || null); },
      async setMyNotify(email) { needStaff(); db.notify = db.notify || {}; db.notify[me.id] = { email: !!email }; save(); },
      async setMyPhone(phone, optin) {
        needStaff(); const ph = String(phone || '').trim(); db.phones = db.phones || {};
        if (!ph) { delete db.phones[me.id]; return; }
        if (!/^\+?[0-9][0-9 ()-]{6,18}$/.test(ph)) throw new ApiError('invalid', 'Det ser inte ut som ett telefonnummer.');
        db.phones[me.id] = { phone: ph, sms_optin: !!optin };
      },
      async invite(p) {
        const { email, display_name, role } = p;
        needAdmin();
        const e = String(email || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new ApiError('invalid', 'Ogiltig e-postadress.');
        if (db.users.some((u) => u.email.toLowerCase() === e)) throw new ApiError('conflict', 'Användaren finns redan.');
        const u = { id: uid(), email: e, password: 'demo', display_name: cleanText(display_name, { max: 60 }), role: ['pending', 'mechanic', 'admin', 'user'].includes(role) ? role : 'mechanic', partner: role === 'user' && !!p.partner, active: true, created_at: new Date().toISOString() };
        db.users.push(u); await audit('insert', 'profiles', u.id, { new: pub(u) }); return pub(u);
      },
      async setRole(id, role, active = true) {
        needAdmin();
        const u = db.users.find((x) => x.id === id); if (!u) throw new ApiError('notfound', 'Användaren finns inte.');
        if (id === me.id) throw new ApiError('forbidden', 'Du kan inte ändra din egen roll (be en annan administratör).');
        if (u.role === 'admin' && u.active && (role !== 'admin' || !active) && db.users.filter((x) => x.role === 'admin' && x.active).length <= 1) throw new ApiError('forbidden', 'Den sista administratören kan inte tas bort.');
        u.role = role; u.active = !!active; await audit('update', 'profiles', id, { changes: { role: { to: role }, active: { to: !!active } } });
      },
      async setPartner(id, partner) {
        needAdmin(); const u = db.users.find((x) => x.id === id);
        if (!u || u.role !== 'user') throw new ApiError('invalid', 'Bara kundkonton kan vara partner.');
        u.partner = !!partner; await audit('customer.partner', 'profiles', id, { partner: !!partner }); save();
      },
      async setName(id, name) {
        needAdmin(); const u = db.users.find((x) => x.id === id); if (!u) throw new ApiError('notfound', 'Användaren finns inte.');
        const nm = cleanText(name, { max: 60 }); if (!nm) throw new ApiError('invalid', 'Skriv ett namn.');
        const staff = (x) => ['mechanic', 'admin'].includes(x.role); const key = (s) => String(s || '').normalize('NFKC').toLowerCase();
        if (u.role !== 'admin' && ['admin', 'administratör', 'administrator', 'system'].includes(key(nm))) throw new ApiError('invalid', 'Det namnet går inte att använda.');
        if (staff(u) && db.users.some((x) => x.id !== id && staff(x) && key(x.display_name) === key(nm))) throw new ApiError('invalid', 'Det namnet används redan av en kollega.');
        if (u.display_name !== nm) { const from = u.display_name; u.display_name = nm; await audit('update', 'profiles', id, { changes: { display_name: { from, to: nm } } }); save(); }
        if (me.id === id) { me = pub(u); emit(); }
        return nm;
      },
      async reset(id) { needAdmin(); await audit('client.admin.password_reset', 'client', null, { user: id }); return true; },
    },

    settings: {
      async get() { needAdmin(); return clone(db.settings); },
      /** where parts are ordered (the e-mail address and company for the order mail) - readable by staff */
      async orderInfo() { needStaff(); return { order_email: db.settings.order_email || '', order_company: db.settings.order_company || '' }; },
      async save(patch) {
        needAdmin();
        for (const k of ['contact_name', 'contact_phone', 'contact_email', 'order_email', 'order_company']) if (k in patch) db.settings[k] = cleanText(patch[k], { max: 120 });
        if ('mechanics_see_location' in patch) db.settings.mechanics_see_location = patch.mechanics_see_location === true || patch.mechanics_see_location === 'true' || patch.mechanics_see_location === 'on';
        if ('hidden_manufacturers' in patch) db.settings.hidden_manufacturers = hiddenList(patch.hidden_manufacturers);
        if ('allowed_countries' in patch) db.settings.allowed_countries = String(patch.allowed_countries).split(/[\s,;]+/).map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c));
        if ('inspection_buffer_days' in patch) db.settings.inspection_buffer_days = Math.min(30, Math.max(0, Math.floor(Number(patch.inspection_buffer_days) || 0)));
        for (const k of ['customer_assistant_limit', 'partner_assistant_limit']) if (k in patch) db.settings[k] = Math.min(200, Math.max(0, Math.floor(Number(patch[k]) || 0)));
        for (const k of ['customer_full_removal', 'request_sms']) if (k in patch) db.settings[k] = patch[k] === true || patch[k] === 'true' || patch[k] === 'on';
        if ('sms_gateways' in patch) db.settings.sms_gateways = String(patch.sms_gateways).split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 10);
        await audit('update', 'settings', null, { changes: Object.fromEntries(Object.keys(patch).map((k) => [k, { to: db.settings[k] }])) });
      },
    },

    messages: {
      // the demo version of the same thing: kept in this browser, one demo account at a time. The rules are the database's (schema.sql): see there.
      async people() { needStaff(); return clone(db.users.filter((u) => u.active && ['mechanic', 'admin'].includes(u.role)).map((u) => ({ id: u.id, name: u.display_name || (u.role === 'admin' ? 'Administratör' : 'Mekaniker'), role: u.role }))); },
      async list({ all = false } = {}) {
        needStaff(); await purgeMessageImages();
        const chatIds = new Set(db.members.filter((x) => x.user_id === me.id).map((x) => x.chat_id));
        const mine = (m) => (m.chat_id ? chatIds.has(m.chat_id) : (m.sender_id === me.id || m.recipient_id === me.id || m.recipient_id === null));
        const view = (m) => ({ id: m.id, sender_id: m.sender_id, recipient_id: m.recipient_id || null, chat_id: m.chat_id || null, machine_id: m.machine_id, body: m.body, created_at: m.created_at, image: !!m.image, image_removed_at: m.image_removed_at || null });
        let messages = (db.messages || []).filter(mine).map(view);
        let chats = db.chats.filter((c) => chatIds.has(c.id)); let members = db.members.filter((x) => chatIds.has(x.chat_id));
        if (all) {
          needAdmin();
          const other = db.messages.filter((m) => !mine(m) && (m.chat_id || m.recipient_id)).slice(-500);
          const foreignChats = db.chats.filter((c) => !chatIds.has(c.id));
          messages = [...messages, ...other.map((m) => ({ ...view(m), foreign: true }))].sort((x, y) => x.id - y.id);
          chats = [...chats, ...foreignChats]; members = [...members, ...db.members.filter((x) => !chatIds.has(x.chat_id))];
          // reading other people's chats leaves a trace: one audit entry per ten minutes of reading
          const recent = db.audit.some((a) => a.action === 'message.admin_overview' && a.actor === me.id && Date.now() - Date.parse(a.ts) < 600000);
          if (!recent) await audit('message.admin_overview', 'messages', null, { messages: other.length, group_chats: foreignChats.length, up_to_message: other.reduce((n, m) => Math.max(n, m.id), 0) || null });
        }
        const visible = new Set(messages.filter((m) => !m.foreign).map((m) => m.id));
        return clone({ messages, cursors: (db.cursors || []).filter((c) => c.user_id === me.id || c.thread === me.id), chats, members, reactions: db.reactions.filter((r) => visible.has(r.message_id)), all: !!all });
      },
      async send(to, body, machineId, opts = {}) {
        needStaff(); const b = String(body || '').trim(); const pic = !!opts.photo;
        if (b.length > 2000 || (b.length < 1 && !pic)) throw new ApiError('invalid', 'Ett meddelande är 1 till 2000 tecken.');
        if (pic && (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(opts.photo) || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(opts.thumb || '') || opts.photo.length > 400000 || opts.thumb.length > 40000)) throw new ApiError('invalid', 'Bilden måste vara en liten JPEG.');
        if (opts.chat) {
          if (to) throw new ApiError('invalid', 'En gruppchatt har ingen enskild mottagare.');
          if (!db.members.some((x) => x.chat_id === opts.chat && x.user_id === me.id)) throw new ApiError('forbidden', 'Du är inte med i den chatten.');
        } else {
          if (!to && me.role !== 'admin') throw new ApiError('forbidden', 'Bara administratörer kan skriva till alla.');
          if (to) { if (to === me.id) throw new ApiError('invalid', 'Du kan inte skriva till dig själv.'); if (!db.users.some((u) => u.id === to && u.active && ['mechanic', 'admin'].includes(u.role))) throw new ApiError('invalid', 'Den personen kan inte ta emot meddelanden.'); }
        }
        db.messages = db.messages || [];
        if (!pic && !b.replace(/[\s\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]+/g, '')) throw new ApiError('invalid', 'Meddelandet är tomt.');
        if (db.messages.filter((m) => m.sender_id === me.id && Date.now() - Date.parse(m.created_at) < 60000).length >= 30) throw new ApiError('invalid', 'Du skickar många meddelanden just nu. Vänta en stund.');
        const id = db.messages.reduce((n, m) => Math.max(n, m.id), 0) + 1;
        db.messages.push({ id, sender_id: me.id, recipient_id: to || null, chat_id: opts.chat || null, machine_id: machineId || null, body: b, image: pic, image_removed_at: null, created_at: new Date().toISOString() });
        if (pic) db.msgImages[id] = { photo: opts.photo, thumb: opts.thumb, created_at: new Date().toISOString(), removed_at: null };
        await audit('message.send', 'messages', String(id), { everyone: !to && !opts.chat, group: !!opts.chat, machine: !!machineId, image: pic });
        save(); return id;
      },
      async markRead(thread, upto) {
        needStaff(); db.cursors = db.cursors || [];
        const c = db.cursors.find((x) => x.user_id === me.id && x.thread === thread);
        if (c) c.read_upto = Math.max(c.read_upto, upto); else db.cursors.push({ user_id: me.id, thread, read_upto: Math.max(0, upto) });
        save();
      },
      async unread() {
        needStaff();
        const chatIds = new Set(db.members.filter((x) => x.user_id === me.id).map((x) => x.chat_id));
        return (db.messages || []).filter((m) => m.sender_id !== me.id && (m.chat_id ? chatIds.has(m.chat_id) : (m.recipient_id === null || m.recipient_id === me.id))
          && m.id > ((db.cursors || []).find((c) => c.user_id === me.id && c.thread === (m.chat_id || (m.recipient_id === null ? 'all' : m.sender_id))) || { read_upto: 0 }).read_upto).length;
      },
      async createChat(name, memberIds) {
        needStaff(); const nm = String(name || '').trim();
        if (nm.length > 40) throw new ApiError('invalid', 'Gruppens namn får vara högst 40 tecken.');
        const ids = [...new Set((memberIds || []).filter((x) => x && x !== me.id))];
        if (ids.length < 2 || ids.length > 19) throw new ApiError('invalid', 'En grupp är du och 2 till 19 andra.');
        if (ids.some((id) => !db.users.some((u) => u.id === id && u.active && ['mechanic', 'admin'].includes(u.role)))) throw new ApiError('invalid', 'Den personen kan inte ta emot meddelanden.');
        const chat = { id: uid(), name: nm || null, created_by: me.id, created_at: new Date().toISOString() };
        db.chats.push(chat); for (const u of [...ids, me.id]) db.members.push({ chat_id: chat.id, user_id: u });
        await audit('chat.create', 'chats', chat.id, { members: ids.length + 1, named: !!nm }); save(); return chat.id;
      },
      async react(messageId, emoji) {
        needStaff(); const e = String(emoji || '').replace(/\uFE0F/g, '');
        const m = db.messages.find((x) => x.id === messageId);
        const may = m && (m.chat_id ? db.members.some((x) => x.chat_id === m.chat_id && x.user_id === me.id) : (m.sender_id === me.id || m.recipient_id === me.id || m.recipient_id === null));
        if (!may) throw new ApiError('forbidden', 'Du har inte behörighet till det här.');
        if (!REACTIONS.some((r) => r.replace(/\uFE0F/g, '') === e)) throw new ApiError('invalid', 'Den reaktionen finns inte.');
        const i = db.reactions.findIndex((r) => r.message_id === messageId && r.user_id === me.id && r.emoji === e);
        if (i >= 0) { db.reactions.splice(i, 1); save(); return false; }
        db.reactions.push({ message_id: messageId, user_id: me.id, emoji: e, created_at: new Date().toISOString() }); save(); return true;
      },
      async thumbs(ids) { needStaff(); return clone(ids.filter((id) => db.msgImages[id] && canRead(id)).map((id) => ({ message_id: id, thumb: db.msgImages[id].thumb, removed_at: db.msgImages[id].removed_at }))); },
      async photo(id) { needStaff(); const i = db.msgImages[id]; return i && canRead(id) ? clone({ message_id: id, photo: i.photo, removed_at: i.removed_at }) : null; },
      async adminPhoto(id) {
        needAdmin(); const i = db.msgImages[id]; if (!i) return null;
        if (!canRead(id)) await audit('message.admin_image', 'messages', String(id), {});
        return clone({ photo: i.photo, thumb: i.thumb, removed_at: i.removed_at });
      },
    },

    calls: {
      // the demo version of taking customer calls: duty and requests live in this browser (see supabase/live-calls.sql for the real rules)
      async duty() { needStaff(); return !!dutyMap()[me.id]?.on; },
      async setDuty(on) { needStaff(); dutyMap()[me.id] = { on: !!on, seen: Date.now() }; await audit('call.duty', 'call_duty', me.id, { on: !!on }); save(); },
      async ping() { needStaff(); const d = dutyMap()[me.id]; if (d) { d.seen = Date.now(); save(); } return !!d?.on; },
      async pending() {
        needStaff(); if (!dutyMap()[me.id]?.on) return [];
        return clone(helpList().filter((r) => r.status === 'ringing' && Date.now() - r.t < HELP_TTL).map((r) => ({ r, m: db.machines.find((x) => x.id === r.machine_id) })).filter(({ r, m }) => m
          && (!m.assigned_to || m.assigned_to === me.id || Date.now() - r.t > 15000 || !(dutyMap()[m.assigned_to]?.on && Date.now() - dutyMap()[m.assigned_to].seen < DUTY_TTL)))
          .map(({ r, m }) => { const mo = db.models.find((x) => x.code === m.model_code); return { id: r.id, machine_id: m.id, number: m.number, machine_name: m.name, model_name: mo ? mo.name : m.model_code, created_at: new Date(r.t).toISOString() }; }));
      },
      async answer(id) {
        needStaff(); if (!dutyMap()[me.id]?.on) throw new ApiError('forbidden', 'Slå på "Ta emot samtal" först.');
        const r = helpList().find((x) => x.id === id);
        if (!r || r.status !== 'ringing' || Date.now() - r.t > HELP_TTL) throw new ApiError('conflict', 'Samtalet är redan taget eller har gått ut.');
        const m = db.machines.find((x) => x.id === r.machine_id); const code = r.code;
        r.status = 'answered'; r.answered_by = me.id; r.code = null;
        await audit('call.answer', 'help_requests', r.id, { machine: m.number }); save();
        return { code, machine_id: m.id, number: m.number };
      },
    },

    mail: {
      async answer() { throw new ApiError('invalid', 'Länken är ogiltig eller har redan använts.'); },
      async subscribe(email) { if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ''))) throw new ApiError('invalid', 'Ogiltig e-postadress.'); return true; },
      async broadcast() { needStaff(); throw new ApiError('unknown', 'Mejl skickas inte i demoläge.'); },
      async sms() { needStaff(); throw new ApiError('unknown', 'SMS skickas inte i demoläge.'); },
      async smsMe() { needStaff(); throw new ApiError('unknown', 'SMS skickas inte i demoläge.'); },
      async orderParts() { throw new ApiError('invalid', 'Att skicka beställningar till lagret kräver den riktiga databasen, inte demoläget. Använd Öppna i e-post.'); },
      async testNotifyMail() { needStaff(); throw new ApiError('unknown', 'Mejl skickas inte i demoläge.'); },
      async smsStaff() { needAdmin(); throw new ApiError('unknown', 'SMS skickas inte i demoläge.'); },
    },

    /** Demo only: wipes this browser's demo data and starts over. */
    async resetDemo() { db = seed(); ensureDemoCustomers(db, uid); save(); me = null; try { localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY); } catch { /* ignore */ } emit(); },
  };
  return emergency ? readOnly(api) : api;
}
