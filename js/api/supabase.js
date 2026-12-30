// SUPABASE backend: the same interface as local.js, talking to the real project. Selected when js/config.js has a URL
// and anon key. Everything that needs a decision (who may do what) is decided by the DATABASE (row level security,
// functions in supabase/schema.sql) - this file only asks. Hiding a button in the UI is courtesy, never protection.
//
// Login goes through the login-gate Edge Function (throttle, slider, country check), then the returned session is
// handed to supabase-js. "Remember me" picks where that session lives: localStorage (kept) or sessionStorage (until
// the tab closes). The password itself is never stored by the app.

import { followHost } from '../../modules/equipment.js';
import { publicKeyHeaders } from '../../modules/keys.js';
import { wipePrivateData } from '../private-data.js';
import { ApiError, fromSupabase } from './errors.js';
import { cleanText, hiddenList } from '../../modules/sanitize.js';
import { cleanOptions } from '../../modules/booking-extras.js';
import { cleanPoint } from '../../modules/geo.js';
import { verifyChain } from '../../modules/hash-chain.js';
import { availability, toApiShape } from '../../modules/availability.js';

const REMEMBER_KEY = 'mp_remember';

export function createSupabaseApi(cfg) {
  const remember = () => { try { return localStorage.getItem(REMEMBER_KEY) === '1'; } catch { return false; } };
  const store = {
    getItem: (k) => { try { return localStorage.getItem(k) ?? sessionStorage.getItem(k); } catch { return null; } },
    setItem: (k, v) => { try { (remember() ? localStorage : sessionStorage).setItem(k, v); } catch { /* not persisted */ } },
    removeItem: (k) => { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch { /* nothing */ } },
  };
  const keyHeaders = publicKeyHeaders(cfg.supabaseAnonKey);
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storage: store, storageKey: 'mp_auth' },
  });
  let nudgeTimer = null;
  const nudge = () => {
    clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(() => { try { fetch(fnUrl('status-notify'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"tick"}', keepalive: true }).catch(() => {}); } catch { /* the schedule catches up */ } }, 6000);
  };
  const fnUrl = (name) => `${cfg.supabaseUrl.replace(/\/$/, '')}/functions/v1/${name}`;
  // an expired / revoked login anywhere surfaces once as an event the shell turns into 'log in again'
  const expired = (error) => !!error && (error.code === 'PGRST301' || error.status === 401 || /JWT (expired|invalid)|invalid claim|not authenticated/i.test(String(error.message || '')));
  // who is who, for signatures: names of staff only (never e-mail), fetched once per minute
  let namesAt = 0; let namesMap = new Map();
  const staffNames = async () => {
    if (Date.now() - namesAt < 60000 && namesMap.size) return namesMap;
    try { const rows = unwrap(await sb.rpc('staff_directory')); namesMap = new Map((rows || []).map((r) => [r.id, r.name])); namesAt = Date.now(); } catch { /* names are a courtesy: the signature still exists */ }
    return namesMap;
  };
  const unwrap = ({ data, error }) => {
    if (error) { if (expired(error)) window.dispatchEvent(new Event('mp:session-expired')); throw fromSupabase(error); }
    return data;
  };

  let me = null;
  const keyMemo = new Map();                       // manual keys, 5 minutes (see manuals.get); cleared on sign-out and whenever a manual is changed
  const listeners = new Set();
  const emit = () => listeners.forEach((f) => f(me));

  async function loadProfile() {
    const { data: s } = await sb.auth.getSession();
    if (!s?.session) { me = null; return null; }
    let { data, error } = await sb.from('profiles').select('id, email, display_name, role, active, partner').eq('id', s.session.user.id).maybeSingle();
    if (error && /partner/i.test(String(error.message))) ({ data, error } = await sb.from('profiles').select('id, email, display_name, role, active').eq('id', s.session.user.id).maybeSingle());
    me = error || !data ? null : data;
    return me;
  }

  // Edge Function with the caller's login (for admin-users / fleet-mail staff actions)
  async function invoke(name, body) {
    const { data, error } = await sb.functions.invoke(name, { body });
    if (error) {
      let msg = ''; let code = 'unknown';
      try { const j = await error.context.json(); msg = j.error || ''; } catch { /* no body */ }
      if (/Failed to fetch/i.test(String(error.message))) code = 'network';
      if (error.context && error.context.status === 401) window.dispatchEvent(new Event('mp:session-expired'));
      throw new ApiError(code, msg || 'Något gick fel. Försök igen.');
    }
    return data;
  }

  // Edge Function without a login (the gate itself), with the public anon key
  async function gate(body) {
    let res;
    try {
      res = await fetch(fnUrl('login-gate'), { signal: AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined, method: 'POST', headers: { 'Content-Type': 'application/json', ...keyHeaders }, body: JSON.stringify(body) });
    } catch { throw new ApiError('network', 'Det går inte att nå servern just nu.'); }
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  const api = {
    mode: 'supabase',
    label: '',

    auth: {
      async init() { return loadProfile(); },
      // the profile as the database has it right now, WITHOUT touching what the app remembers (the assistant checks this before it acts)
      async verify() {
        const { data: s } = await sb.auth.getSession();
        if (!s?.session) return null;
        const { data, error } = await sb.from('profiles').select('id, role, active').eq('id', s.session.user.id).maybeSingle();
        if (error) { if (expired(error)) window.dispatchEvent(new Event('mp:session-expired')); throw fromSupabase(error); }
        return data || null;
      },
      user: () => me,
      onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
      async status(email) {
        const { status, data } = await gate({ action: 'status', email });
        if (status !== 200) return { needsSlider: false, locked: false, retryAfterSec: 0, challenge: null };
        return data;
      },
      async login({ email, password, remember: keep, challenge, trace }) {
        try { localStorage.setItem(REMEMBER_KEY, keep ? '1' : '0'); } catch { /* ignore */ }
        const { status, data } = await gate({ action: 'login', email, password, challenge, trace });
        if (status === 429) throw new ApiError('locked', data.error, { retryAfterSec: data.retryAfterSec });
        if (status === 428) throw new ApiError('slider', data.error, { challenge: data.challenge });
        if (status === 403) throw new ApiError(/inaktiverat/i.test(data.error || '') ? 'inactive' : 'blocked', data.error);
        if (status !== 200 || !data.session) throw new ApiError('invalid', data.error || 'Fel e-post eller lösenord.', { needsSlider: !!data.needsSlider, challenge: data.challenge });
        const { error } = await sb.auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
        if (error) throw new ApiError('unknown', 'Inloggningen kunde inte slutföras.');
        await loadProfile(); emit();
        return me;
      },
      async logout() { try { await sb.auth.signOut(); } finally { wipePrivateData(); me = null; emit(); } },
      async reset(email) { await gate({ action: 'reset', email }); return true; },
      // the server checks the current password too (Auth setting "Require current password when changing password"), so a stolen session is not enough
      async setPassword(pw, current) {
        const { error } = await sb.auth.updateUser({ password: pw, current_password: String(current || '') });
        if (!error) return;
        if (['current_password_invalid', 'current_password_required'].includes(error.code)) throw new ApiError('wrongpassword', 'Det nuvarande lösenordet stämmer inte.');
        if (error.code === 'same_password') throw new ApiError('invalid', 'Det nya lösenordet är samma som det nuvarande. Välj ett annat.');
        if (error.code === 'weak_password') throw new ApiError('invalid', 'Lösenordet är för svagt. Välj ett längre eller mer ovanligt lösenord.');
        throw new ApiError('unknown', 'Lösenordet kunde inte sparas. Försök igen om en stund.');
      },
    },

    async checkCountry() {
      try { const { status, data } = await gate({ action: 'check' }); return status === 200 ? data : { allowed: true, country: '' }; } catch { return { allowed: true, country: '' }; }
    },

    public: {
      // a customer's label holds a random token; there is no list of the fleet and no lookup by number
      async machine(token) { return unwrap(await sb.rpc('public_machine', { p_token: cleanText(token, { max: 40 }) })); },
      async contact() { return unwrap(await sb.rpc('public_contact')); },
      // asking for a call (only offered while a mechanic has taken calls on); the id of the request is the customer's handle on it
      async helpAvailable() { return unwrap(await sb.rpc('help_available')) === true; },
      async requestHelp(token) { return unwrap(await sb.rpc('request_help', { p_token: cleanText(token, { max: 40 }) })); },
      async attachHelpCode(id, code) { return unwrap(await sb.rpc('attach_help_code', { p_id: id, p_code: String(code || '') })) === true; },
      async cancelHelp(id) { unwrap(await sb.rpc('cancel_help_request', { p_id: id })); },
      async helpStatus(id) { return unwrap(await sb.rpc('help_request_status', { p_id: id })); },
    },

    machines: {
      async list({ includeArchived = false } = {}) {
        let q = sb.from('machines').select('*, machine_models(name, manufacturer, category, options), workshops(name)').order('model_code').order('seq');
        if (!includeArchived) q = q.is('archived_at', null);
        // the machines, their current and future bookings and the running incoming inspections are asked TOGETHER (one network wait, not three), then the same availability rule as everywhere else
        const [machinesR, evsR, checkR] = await Promise.all([q, sb.from('calendar_events').select('machine_id, kind, starts_at, ends_at').is('cancelled_at', null).gt('ends_at', new Date().toISOString()),
          sb.from('inspections').select('machine_id').eq('kind', 'incoming').in('status', ['open', 'paused'])]);
        const rows = unwrap(machinesR); const evs = unwrap(evsR);
        const by = new Map();
        for (const e of evs) { if (!by.has(e.machine_id)) by.set(e.machine_id, []); by.get(e.machine_id).push(e); }
        const checking = new Set(unwrap(checkR).map((i) => i.machine_id));
        return followHost(rows.map((m) => ({ ...m, availability: toApiShape(availability(by.get(m.id) || [], new Date(), { inspecting: checking.has(m.id) })), model_name: m.machine_models?.name || m.model_code, model_category: m.machine_models?.category || 'maskin', model_options: m.machine_models?.options || [], model_manufacturer: m.machine_models?.manufacturer || '', workshop_name: m.workshops?.name || '' })));
      },
      async get(number) {
        const m = unwrap(await sb.from('machines').select('*, machine_models(*), workshops(name), profiles!machines_assigned_to_fkey(display_name)').eq('number', String(number).toUpperCase()).maybeSingle());
        if (!m) return null;
        const pubm = unwrap(await sb.rpc('public_machine', { p_token: m.public_token }));
        return { ...m, model: m.machine_models, availability: pubm?.availability || null, workshop_name: m.workshops?.name || '', assigned_name: m.profiles?.display_name || '' };
      },
      async create(p) {
        const r = unwrap(await sb.rpc('create_machine', { p_workshop: p.workshop_id, p_model: p.model_code, p_serial: p.serial || '', p_name: p.name || '', p_order: p.order_number || '', p_notes: p.notes || '', p_accessories: p.accessories || [], p_seq: p.seq ?? null }));
        return r;
      },
      async update(id, patch) {
        const row = {};
        for (const [k, max] of Object.entries({ name: 80, serial: 80, order_number: 80, notes: 4000, location_text: 200 })) if (k in patch) row[k] = cleanText(patch[k], { max, multiline: k === 'notes' });
        if ('lat' in patch || 'lng' in patch) { const p = cleanPoint(patch.lat ?? null, patch.lng ?? null); row.lat = p.lat; row.lng = p.lng; }
        if ('accessories' in patch) row.accessories = patch.accessories.map((a) => cleanText(a, { max: 60 })).filter(Boolean).slice(0, 20);
        if ('assigned_to' in patch) row.assigned_to = patch.assigned_to || null;
        unwrap(await sb.from('machines').update(row).eq('id', id));
      },
      async archive(id, on = true) { unwrap(await sb.rpc('archive_machine', { p_id: id, p_archive: on })); },
      /** connect a piece of equipment to a machine: { ok } or { ok: false, conflict: 'elsewhere' | 'host_has', ... } (connect_equipment in the database) */
      async connectEquipment(equipmentId, hostId, { replace = false } = {}) { return unwrap(await sb.rpc('connect_equipment', { p_equipment: equipmentId, p_host: hostId, p_replace: !!replace })); },
      async disconnectEquipment(id) { unwrap(await sb.rpc('disconnect_equipment', { p_equipment: id })); },
      async byToken(token) {            // staff who scan a customer's label are sent on to the staff page
        return unwrap(await sb.from('machines').select('id, number').eq('public_token', String(token).slice(0, 40)).maybeSingle());
      },
      async rotateToken(id) { return unwrap(await sb.rpc('rotate_machine_token', { p_id: id })); },
      // pictures (1-5): the list holds small copies only; the full picture is fetched one at a time
      async images(machineId) { return unwrap(await sb.from('machine_images').select('id, machine_id, position, is_main, thumb').eq('machine_id', machineId).order('position')); },
      async image(id) { return unwrap(await sb.from('machine_images').select('id, photo').eq('id', id).maybeSingle()); },
      async addImage(machineId, { photo, thumb }) { return unwrap(await sb.rpc('add_machine_image', { p_machine: machineId, p_photo: photo, p_thumb: thumb })); },
      async setMainImage(id) { unwrap(await sb.rpc('set_main_machine_image', { p_id: id })); },
      async reorderImages(machineId, ids) { unwrap(await sb.rpc('reorder_machine_images', { p_machine: machineId, p_order: ids })); },
      async removeImage(id) { unwrap(await sb.rpc('remove_machine_image', { p_id: id })); },
    },

    models: {
      async list() { return unwrap(await sb.from('machine_models').select('*').order('code')); },
      async save(p) {
        const row = { code: p.code, name: cleanText(p.name, { max: 80 }) || p.code, manufacturer: cleanText(p.manufacturer, { max: 80 }), manual_url: p.manual_url ? String(p.manual_url).trim() : null, notes: cleanText(p.notes, { max: 2000, multiline: true }) };
        unwrap(await sb.from('machine_models').upsert(row, { onConflict: 'code' }));
      },
    },

    assistant: {
      async status() { try { return { shared: !!unwrap(await sb.rpc('has_llm_api_key')) }; } catch { return { shared: false }; } },
      // the shared key stays on the server: the function adds the system prompt, enforces the limits and calls Groq
      async chat({ messages, context, model, effort, actions, agent, rounds, look }) {
        const { data, error } = await sb.functions.invoke('assistant', { body: look ? { look } : { messages, context, model, effort, actions, agent, rounds } });
        if (error) {
          let j = {}; try { j = await error.context.json(); } catch { /* no body */ }
          if (error.context && error.context.status === 401) window.dispatchEvent(new Event('mp:session-expired'));
          const err = new ApiError(j.code || 'upstream', j.error || 'Assistenten kunde inte nås just nu.'); err.quota = j.quota || null; throw err;
        }
        return data;
      },
      // customers (användare / partner): the read-only assistant. The server builds the context itself; only the question and the manual passages come from here.
      async customerChat({ messages, passages }) {
        const { data, error } = await sb.functions.invoke('assistant', { body: { messages, passages: String(passages || '').slice(0, 5000), actions: false } });
        if (error) {
          let j = {}; try { j = await error.context.json(); } catch { /* no body */ }
          if (error.context && error.context.status === 401) window.dispatchEvent(new Event('mp:session-expired'));
          const err = new ApiError(j.code || 'upstream', j.error || 'Assistenten kunde inte nås just nu.'); err.customer = j.customer || null; throw err;
        }
        return data;
      },
      async customerQuota() { try { const { data } = await sb.functions.invoke('assistant', { body: { quota: true } }); return (data && data.customer) || null; } catch { return null; } },
      // today's free quota of the shared keys (the meter): counted on the server, shown to every signed-in staff member
      async quota() {
        try {
          const rows = unwrap(await sb.rpc('llm_quota')) || [];
          const keys = Number((rows[0] && rows[0].keys) || 0);
          return { keys, usage: rows.filter((r) => r.model).map((r) => ({ model: r.model, requests: Number(r.requests), tokens: Number(r.tokens) })) };
        } catch { return null; }
      },
      keys: {
        async list() { return unwrap(await sb.rpc('llm_key_status')) || []; },
        async add(label, key) { unwrap(await sb.rpc('add_llm_key', { p_label: label || '', p_key: key })); },
        async remove(id) { unwrap(await sb.rpc('remove_llm_key', { p_id: id })); },
      },
    },

    manuals: {
      // the key for a manual: staff for any, anyone only for a manual an admin made public (the database decides).
      // Remembered for 5 minutes (it is asked for when a machine page opens, to preload, and again when the manual opens).
      async get(model) {
        const k = String(model || '').slice(0, 40); const hit = keyMemo.get(k);
        if (hit && Date.now() - hit.at < 300000) return hit.v;
        const v = unwrap(await sb.rpc('get_manual_key', { p_model: k })); keyMemo.set(k, { v, at: Date.now() }); return v;
      },
      async set({ model, key, path, isPublic }) { unwrap(await sb.rpc('set_manual_key', { p_model: model, p_key: key || null, p_path: path, p_public: !!isPublic })); keyMemo.clear(); },
    },

    // extra documents of a model (spare parts list, circuits, remote control ...): same encrypted format as the manual, own code each
    documents: {
      async list(model) { return unwrap(await sb.from('model_documents').select('code,model_code,title,path,is_public,position').eq('model_code', model).is('archived_at', null).order('position').order('code')); },
      async set({ code, model, title, key, path, isPublic, position }) { keyMemo.clear(); unwrap(await sb.rpc('set_model_document', { p_code: code, p_model: model, p_title: title, p_key: key || null, p_path: path, p_public: !!isPublic, p_position: position || 1 })); },
      async archive(code) { keyMemo.clear(); unwrap(await sb.rpc('archive_model_document', { p_code: code, p_archive: true })); },
    },

    workshops: {
      async list() { return unwrap(await sb.from('workshops').select('*').is('archived_at', null).order('name')); },
      async save(p) { unwrap(await sb.from('workshops').insert({ name: cleanText(p.name, { max: 80 }) })); },
    },

    events: {
      async list({ from, to } = {}) {
        let q = sb.from('calendar_events').select('*, machines(number)');
        if (to) q = q.lt('starts_at', to);
        if (from) q = q.gt('ends_at', from);
        return unwrap(await q).map((e) => ({ ...e, machine_number: e.machines?.number || '?' }));
      },
      async create(p) {
        const { data: s } = await sb.auth.getSession();
        const made = unwrap(await sb.from('calendar_events').insert({ machine_id: p.machine_id, kind: p.kind, title: cleanText(p.title, { max: 120 }), note: cleanText(p.note, { max: 2000, multiline: true }), starts_at: p.starts_at, ends_at: p.ends_at, all_day: !!p.all_day, group_id: p.group_id || null, options: cleanOptions(p.options), created_by: s.session.user.id }).select().single());
        nudge(); return made;
      },
      async update(id, p) {
        const row = {};
        for (const k of ['kind', 'starts_at', 'ends_at', 'all_day', 'machine_id']) if (k in p) row[k] = p[k];
        if ('title' in p) row.title = cleanText(p.title, { max: 120 });
        if ('note' in p) row.note = cleanText(p.note, { max: 2000, multiline: true });
        if ('options' in p) row.options = cleanOptions(p.options);
        unwrap(await sb.from('calendar_events').update(row).eq('id', id)); nudge();
      },
      // who changed the booking, when, and from what to what (from the tamper-evident log)
      async history(id) { return unwrap(await sb.rpc('event_history', { p_id: id })) || []; },
      async cancel(id) { unwrap(await sb.from('calendar_events').update({ cancelled_at: new Date().toISOString() }).eq('id', id)); nudge(); },
    },

    service: {
      async tasksAll() { return unwrap(await sb.from('service_tasks').select('*').is('archived_at', null)); },
      async recordsAll() { return unwrap(await sb.from('service_records').select('id, machine_id, task_id, task, done_at, operating_hours, corrects_id').order('done_at', { ascending: false }).limit(5000)); },
      /** what solved earlier faults (modules/assistant-guide.js), newest first, and the corrections of them */
      async fixes() {
        const some = () => sb.from('service_records').select('id, machine_id, task, note, done_at, corrects_id').order('done_at', { ascending: false }).limit(600);
        const [fixes, corrections] = await Promise.all([some().like('task', 'Löst fel: %'), some().not('corrects_id', 'is', null)]);
        return [...new Map([...unwrap(fixes), ...unwrap(corrections)].map((r) => [r.id, r])).values()];
      },
      async tasks(modelCode) { return unwrap(await sb.from('service_tasks').select('*').eq('model_code', modelCode).is('archived_at', null).order('created_at')); },
      async records(machineId) {
        const names = await staffNames();                       // a mechanic cannot read other people's profile rows, but may see who signed
        return unwrap(await sb.from('service_records').select('*, profiles(display_name)').eq('machine_id', machineId).order('done_at', { ascending: false }))
          .map((r) => ({ ...r, done_by_name: names.get(r.done_by) || r.profiles?.display_name || '' }));
      },
      async addRecord(p) {
        const { data: s } = await sb.auth.getSession();
        return unwrap(await sb.from('service_records').insert({ machine_id: p.machine_id, task_id: p.task_id || null, task: cleanText(p.task, { max: 400 }), done_at: p.done_at || new Date().toISOString(), done_by: s.session.user.id, operating_hours: p.operating_hours ?? null, note: cleanText(p.note, { max: 2000, multiline: true }), corrects_id: p.corrects_id || null }).select().single());
      },
      async verify(id, on = true) { unwrap(await sb.rpc('verify_service_task', { p_id: id, p_verified: on })); },
    },

    inspections: {
      async openAll() { return unwrap(await sb.from('inspections').select('*').eq('status', 'open').order('created_at', { ascending: false }).limit(200)); },
      async templates() { return unwrap(await sb.from('inspection_templates').select('*').is('archived_at', null).order('created_at')); },
      async saveTemplate(p) {
        const items = (p.items || []).map((i) => cleanText(i, { max: 200 })).filter(Boolean).slice(0, 60);
        const name = cleanText(p.name, { max: 80 });
        if (!name || !items.length) throw new ApiError('invalid', 'Ange namn och minst en punkt.');
        if (p.id) { unwrap(await sb.from('inspection_templates').update({ name, items, kind: p.kind }).eq('id', p.id)); return { id: p.id }; }
        const { data: s } = await sb.auth.getSession();
        return unwrap(await sb.from('inspection_templates').insert({ name, items, kind: p.kind || 'other', created_by: s.session.user.id }).select().single());
      },
      async list(machineId) { return unwrap(await sb.from('inspections').select('*').eq('machine_id', machineId).order('created_at', { ascending: false })); },
      // the signed/fault state of many inspections in ONE question: { [inspectionId]: [{ done, result }] }
      async itemsFor(ids) {
        const list = [...new Set((ids || []).filter(Boolean))].slice(0, 200); if (!list.length) return {};
        const rows = unwrap(await sb.from('inspection_items').select('inspection_id, done, result').in('inspection_id', list).limit(10000));
        const out = Object.fromEntries(list.map((id) => [id, []]));
        for (const r of rows) out[r.inspection_id].push({ done: r.done, result: r.result });
        return out;
      },
      async get(id) {
        const i = unwrap(await sb.from('inspections').select('*').eq('id', id).maybeSingle());
        if (!i) return null;
        const items = unwrap(await sb.from('inspection_items').select('*').eq('inspection_id', id).order('position'));
        const names = await staffNames();
        return { ...i, started_by_name: names.get(i.started_by) || '', cancelled_by_name: names.get(i.cancelled_by) || '', items: items.map((x) => ({ ...x, done_by_name: names.get(x.done_by) || '', note_by_name: names.get(x.note_by) || '' })) };
      },
      async setStatus(id, status) { unwrap(await sb.from('inspections').update({ status }).eq('id', id)); nudge(); },
      async cancel(id, reason) {
        const why = cleanText(reason, { max: 300 });
        if (!why) throw new ApiError('invalid', 'Skriv varför besiktningen avbryts.');
        unwrap(await sb.from('inspections').update({ status: 'cancelled', cancel_reason: why }).eq('id', id)); nudge();
      },
      async board() {
        const day = new Date(); day.setHours(0, 0, 0, 0);
        const live = unwrap(await sb.from('inspections').select('*').in('status', ['open', 'paused']).order('created_at', { ascending: false }).limit(100));
        const done = unwrap(await sb.from('inspections').select('*').eq('status', 'done').gte('completed_at', day.toISOString()).order('completed_at', { ascending: false }).limit(50));
        const rows = [...live, ...done]; if (!rows.length) return [];
        const items = unwrap(await sb.from('inspection_items').select('inspection_id, done, note, result').in('inspection_id', rows.map((r) => r.id)).limit(5000));
        const names = await staffNames();
        return rows.map((i) => { const its = items.filter((x) => x.inspection_id === i.id); return { ...i, started_by_name: names.get(i.started_by) || '', total: its.length, done: its.filter((x) => x.done).length, notes: its.filter((x) => x.note).length, faults: its.filter((x) => x.done && x.result === 'fault').length }; });
      },
      async notes() {
        const live = unwrap(await sb.from('inspections').select('id, machine_id').in('status', ['open', 'paused']).limit(100));
        if (!live.length) return [];
        const by = new Map(live.map((i) => [i.id, i]));
        const items = unwrap(await sb.from('inspection_items').select('id, inspection_id, label, note, note_by, note_at, done, result').in('inspection_id', live.map((i) => i.id)).neq('note', '').limit(500));
        const names = await staffNames();
        return items.map((x) => ({ id: x.id, inspection_id: x.inspection_id, machine_id: by.get(x.inspection_id).machine_id, label: x.label, note: x.note, by_name: names.get(x.note_by) || '', at: x.note_at, fault: x.done && x.result === 'fault' }));
      },
      async start(machineId, templateId) { const r = unwrap(await sb.rpc('start_inspection', { p_machine: machineId, p_template: templateId })); nudge(); return r; },
      async setItem(id, patch) {
        const row = {};
        if ('done' in patch) row.done = !!patch.done;
        if (patch.result) row.result = patch.result;
        if ('note' in patch) row.note = cleanText(patch.note, { max: 1000, multiline: true });
        unwrap(await sb.from('inspection_items').update(row).eq('id', id));
      },
      async complete(id) { unwrap(await sb.from('inspections').update({ status: 'done' }).eq('id', id)); nudge(); },
    },

    parts: {
      async list({ status } = {}) {
        let q = sb.from('parts_requests').select('*, machines(number)').order('created_at', { ascending: false }).limit(300);
        if (status) q = q.in('status', [].concat(status));
        const names = await staffNames();
        return unwrap(await q).map((p) => ({ ...p, machine_number: p.machines?.number || '?', requested_by_name: names.get(p.requested_by) || '' }));
      },
      async request(p) {
        const name = cleanText(p.name, { max: 300 }); const qty = Math.round(Number(p.qty));
        if (!name) throw new ApiError('invalid', 'Ange vilken del.');
        if (!(qty >= 1 && qty <= 999)) throw new ApiError('invalid', 'Antalet måste vara 1-999.');
        return unwrap(await sb.from('parts_requests').insert({ machine_id: p.machine_id, inspection_id: p.inspection_id || null, product_id: p.product_id || null, part_number: cleanText(p.part_number, { max: 60 }), name, qty, note: cleanText(p.note, { max: 500 }) }).select().single());
      },
      async setStatus(id, status) { unwrap(await sb.from('parts_requests').update({ status }).eq('id', id)); },
    },

    products: {
      async search(q) {
        const rows = unwrap(await sb.rpc('search_products', { q, lim: 60 })) || [];
        const exact = rows.filter((r) => r.exact);
        const similar = rows.filter((r) => !r.exact);
        const didYouMean = exact.length ? '' : (unwrap(await sb.rpc('suggest_query', { q })) || '');
        return { exact, similar, didYouMean };
      },
      async detail(id) { return unwrap(await sb.rpc('product_detail', { p_id: id })); },
      // browse without a search word: manufacturers and shelf areas with counts, then a filtered, sorted page (every row also carries the total)
      async facets() { return unwrap(await sb.rpc('product_facets')); },
      async browse({ manufacturer = '', location = '', stock = '', image = false, text = '', sort = 'number', limit = 60, offset = 0 } = {}) {
        return unwrap(await sb.rpc('browse_products', { p_manufacturer: manufacturer, p_location: location, p_stock: stock, p_image: !!image, p_text: text, p_sort: sort, p_limit: limit, p_offset: offset })) || [];
      },
      async kit(id) { return unwrap(await sb.rpc('kit_contents', { p_kit: id })) || []; },
      // copy items, photos and kits from the warehouse app (admin; the function holds that app's login)
      // one step at a time: { stage: 'count' } | { stage: 'items', from } | { stage: 'kits' } (the page shows the progress between the steps)
      async syncWarehouse(body = { stage: 'count' }) {
        const { data, error } = await sb.functions.invoke('webware-sync', { body });
        if (error) {
          let j = {}; try { j = await error.context.json(); } catch { /* no body */ }
          throw new ApiError(j.code || 'upstream', j.error || (error.context && error.context.status ? `Funktionen svarade ${error.context.status}. Är den utlagd (webware-sync) och är du inloggad som administratör?` : 'Det gick inte att nå funktionen webware-sync.'));
        }
        return data;
      },
      async count() { const { count, error } = await sb.from('products').select('id', { count: 'exact', head: true }); if (error) throw fromSupabase(error); return count || 0; },
      async import(rows) {
        const total = { inserted: 0, updated: 0, skipped: 0 };
        for (let i = 0; i < rows.length; i += 2000) {              // chunks keep each request small; each chunk is one audit entry
          const r = unwrap(await sb.rpc('import_products', { p_rows: rows.slice(i, i + 2000) }));
          total.inserted += r.inserted; total.updated += r.updated; total.skipped += r.skipped;
        }
        return total;
      },
    },

    audit: {
      async list(limit = 500) { return unwrap(await sb.from('audit_log').select('*').order('id', { ascending: false }).limit(limit)); },
      async verify() {
        // two independent checks: the database's own, and a recomputation here in the browser from the stored text
        const server = unwrap(await sb.rpc('verify_audit_chain'))?.[0];
        const rows = unwrap(await sb.from('audit_log').select('id, prev_hash, canon, hash').order('id').limit(20000));
        const local = await verifyChain(rows);
        return { ok: !!server?.ok && local.ok, checked: Number(server?.checked ?? local.checked), broken_at: server?.broken_at ?? local.brokenAt, reason: local.reason, head: local.head };
      },
      async head() { return unwrap(await sb.rpc('audit_head')); },
      async clientEvent(action, details) { await sb.rpc('log_client_event', { p_action: action, p_details: details || {} }); },
    },

    users: {
      async list() { return (await invoke('admin-users', { action: 'list' })).users; },
      async invite(p) { return invoke('admin-users', { action: 'invite', ...p }); },
      async myPhone() { const { data } = await sb.from('staff_phones').select('phone,sms_optin').maybeSingle(); return data || null; },
      // mail about machine status: the stored choice, or null when none is stored (administrators then get mail by default)
      async myNotify() { const { data } = await sb.from('notify_prefs').select('email').maybeSingle(); return data || null; },
      async setMyNotify(email) { unwrap(await sb.rpc('set_my_notify', { p_email: !!email })); },
      async setMyPhone(phone, optin) { unwrap(await sb.rpc('set_my_phone', { p_phone: phone || '', p_optin: !!optin })); },
      async setRole(id, role, active = true) { await invoke('admin-users', { action: 'set_role', user_id: id, role, active }); },
      async setPartner(id, partner) { unwrap(await sb.rpc('admin_set_partner', { p_user: id, p_partner: !!partner })); },
      async setName(id, name) {
        const saved = unwrap(await sb.rpc('admin_set_name', { p_user: id, p_name: cleanText(name, { max: 60 }) }));
        namesAt = 0;                                                  // signatures show the new name at once, not in a minute
        if (me && me.id === id) { me = { ...me, display_name: saved }; emit(); }
        return saved;
      },
      async reset(id) { await invoke('admin-users', { action: 'reset', user_id: id }); return true; },
    },

    settings: {
      async orderInfo() { const r = unwrap(await sb.rpc('order_info')); const row = Array.isArray(r) ? r[0] : r; return { order_email: (row && row.order_email) || '', order_company: (row && row.order_company) || '' }; },
      async get() { const rows = unwrap(await sb.from('settings').select('key, value')); return Object.fromEntries(rows.map((r) => [r.key, r.value])); },
      async save(patch) {
        const map = { contact_name: (v) => cleanText(v, { max: 120 }), contact_phone: (v) => cleanText(v, { max: 40 }), contact_email: (v) => cleanText(v, { max: 254 }), order_email: (v) => cleanText(v, { max: 254 }), stock_email: (v) => cleanText(v, { max: 254 }), order_company: (v) => cleanText(v, { max: 120 }), mechanics_see_location: (v) => v === true || v === 'true' || v === 'on',
          hidden_manufacturers: hiddenList,
          allowed_countries: (v) => String(v).split(/[\s,;]+/).map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)),
          sms_gateways: (v) => String(v).split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 10),
          inspection_buffer_days: (v) => Math.min(30, Math.max(0, Math.floor(Number(v) || 0))),
          customer_assistant_limit: (v) => Math.min(200, Math.max(0, Math.floor(Number(v) || 0))), partner_assistant_limit: (v) => Math.min(200, Math.max(0, Math.floor(Number(v) || 0))),
          customer_full_removal: (v) => v === true || v === 'true' || v === 'on', request_sms: (v) => v === true || v === 'true' || v === 'on' };
        for (const [k, v] of Object.entries(patch)) if (map[k]) unwrap(await sb.from('settings').update({ value: map[k](v), updated_at: new Date().toISOString() }).eq('key', k));
      },
    },

    // användare / partner: everything goes through database functions (supabase/schema.sql, customers section); a customer can read no table
    customer: {
      async park() { return unwrap(await sb.rpc('customer_park')) || []; },
      async machine(number) { return unwrap(await sb.rpc('customer_machine', { p_number: cleanText(number, { max: 30 }) })); },
      async calendar(from, to) { return unwrap(await sb.rpc('customer_calendar', { p_from: new Date(from).toISOString(), p_to: new Date(to).toISOString() })) || []; },
      async request(p) {
        const id = unwrap(await sb.rpc('create_booking_request', {
          p_machine: p.machine_id, p_kind: p.kind, p_rent_type: p.rent_type, p_start: p.start_date, p_end: p.rent_type === 'tillsvidare' ? null : p.end_date,
          p_location: cleanText(p.location, { max: 200 }), p_details: cleanText(p.details, { max: 2000, multiline: true }), p_name: cleanText(p.name, { max: 80 }), p_company: cleanText(p.company, { max: 80 }),
          p_phone: cleanText(p.phone, { max: 30 }), p_email: cleanText(p.email, { max: 254 }), p_preferred: p.preferred === 'phone' ? 'phone' : 'email', p_consent: !!p.consent }));
        nudge(); return id;
      },
      async myRequests() { return unwrap(await sb.rpc('my_requests')) || []; },
      async cancelRequest(id) { unwrap(await sb.rpc('cancel_my_request', { p_id: id })); nudge(); },
      async notices() { return unwrap(await sb.rpc('my_notices')) || []; },
      async markNoticesRead() { unwrap(await sb.rpc('mark_notices_read')); },
      async dismissNotice(id) { unwrap(await sb.rpc('dismiss_notice', { p_id: id })); },
      async watch(machineId, anyOfModel = false) { unwrap(await sb.rpc('watch_machine', { p_machine: machineId, p_any_of_model: !!anyOfModel })); },
      async unwatch(machineId, anyOfModel = false) { unwrap(await sb.rpc('unwatch_machine', { p_machine: machineId, p_any_of_model: !!anyOfModel })); },
      async info() { return unwrap(await sb.rpc('my_customer_info')); },
      async saveInfo(p) { unwrap(await sb.rpc('save_my_customer_info', { p_name: cleanText(p.name, { max: 60 }), p_phone: cleanText(p.phone, { max: 30 }), p_company: cleanText(p.company, { max: 80 }), p_email_optin: p.email_optin !== false, p_sms_optin: !!p.sms_optin })); return true; },
      // removing the account asks for the password again (a fresh sign-in is what the database function checks), then signs out
      async deleteAccount(password) {
        if (!me) throw new ApiError('forbidden', 'Du är inte inloggad.');
        await api.auth.login({ email: me.email, password, remember: remember() });
        unwrap(await sb.rpc('delete_my_account'));
        try { await sb.auth.signOut(); } finally { wipePrivateData(); me = null; emit(); }
      },
    },
    requests: {
      async list(all = false) { return unwrap(await sb.rpc('staff_requests', { p_all: !!all })) || []; },
      async setStage(id, stage, machineId = null, note = '') { unwrap(await sb.rpc('set_booking_stage', { p_id: id, p_stage: stage, p_machine: machineId || null, p_note: cleanText(note, { max: 1000 }) || null })); nudge(); },
      async release(machineId) { unwrap(await sb.rpc('release_machine', { p_machine: machineId })); nudge(); },
      async setBuffer(machineId, days) { unwrap(await sb.rpc('set_machine_buffer', { p_machine: machineId, p_days: days === null || days === '' ? null : Math.floor(Number(days)) })); },
    },

    messages: {
      // staff only. Conversations: 'all' (announcements by administrators), one person, or a group chat; see schema.sql.
      // list({ all: true }) is the administrators' overview ("Visa alla chattar"): it adds the chats they are NOT in, read only, marked foreign: true.
      // That goes through admin_all_chats(), which writes every use to the tamper-evident audit log - there is no way to read those chats without it.
      async people() { return unwrap(await sb.rpc('message_directory')) || []; },
      async list({ all = false } = {}) {
        const [m, c, ch, mem, rx] = await Promise.all([
          sb.from('messages').select('id, sender_id, recipient_id, chat_id, machine_id, body, created_at, image, image_removed_at').order('id', { ascending: false }).limit(500),
          sb.from('message_cursors').select('user_id, thread, read_upto'),
          sb.from('chats').select('id, name, created_at'),
          sb.from('chat_members').select('chat_id, user_id'),
          sb.from('message_reactions').select('message_id, user_id, emoji').order('message_id', { ascending: false }).limit(4000),
        ]);
        let messages = unwrap(m).reverse(); let chats = unwrap(ch); let members = unwrap(mem);
        if (all) {
          const x = unwrap(await sb.rpc('admin_all_chats')) || {};
          messages = [...messages, ...(x.messages || []).map((y) => ({ ...y, foreign: true }))].sort((p, q) => p.id - q.id);
          chats = [...chats, ...(x.chats || [])]; members = [...members, ...(x.members || [])];
        }
        return { messages, cursors: unwrap(c), chats, members, reactions: unwrap(rx), all: !!all };
      },
      /** opts: { chat: group chat id, photo, thumb: small JPEG data addresses } */
      async send(to, body, machineId, opts = {}) {
        return unwrap(await sb.rpc('send_message', { p_to: to || null, p_body: String(body || ''), p_machine: machineId || null, p_chat: opts.chat || null, p_photo: opts.photo || null, p_thumb: opts.thumb || null }));
      },
      async markRead(thread, upto) { unwrap(await sb.rpc('mark_thread_read', { p_thread: thread, p_upto: upto })); },
      async unread() { return Number(unwrap(await sb.rpc('unread_messages'))) || 0; },
      async createChat(name, memberIds) { return unwrap(await sb.rpc('create_chat', { p_name: String(name || ''), p_members: memberIds })); },
      /** on/off; true = the reaction is now there */
      async react(messageId, emoji) { return unwrap(await sb.rpc('toggle_reaction', { p_message: messageId, p_emoji: emoji })) === true; },
      /** the small copies of the pictures of these messages: [{message_id, thumb, removed_at}] */
      async thumbs(ids) { if (!ids.length) return []; return unwrap(await sb.from('message_images').select('message_id, thumb, removed_at').in('message_id', ids)) || []; },
      async photo(id) { return unwrap(await sb.from('message_images').select('message_id, photo, removed_at').eq('message_id', id).maybeSingle()); },
      /** a picture from a chat the administrator is not in: every opening is written to the audit log */
      async adminPhoto(id) { return unwrap(await sb.rpc('admin_message_image', { p_message: id })); },
    },

    calls: {
      // staff only: take calls from customers on or off, and answer them (see supabase/live-calls.sql)
      async duty() { return unwrap(await sb.rpc('my_call_duty')) === true; },
      async setDuty(on) { unwrap(await sb.rpc('call_duty_set', { p_on: !!on })); },
      async ping() { return unwrap(await sb.rpc('call_duty_ping')) === true; },
      async pending() { return unwrap(await sb.rpc('pending_help_requests')) || []; },
      async answer(id) { return unwrap(await sb.rpc('answer_help_request', { p_id: id })); },
    },

    mail: {
      async answer(kind, token) {
        const res = await fetch(fnUrl('fleet-mail'), { method: 'POST', headers: { 'Content-Type': 'application/json', ...keyHeaders }, body: JSON.stringify({ action: kind, token }) }).catch(() => null);
        if (!res) throw new ApiError('network', 'Det går inte att nå servern just nu.');
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new ApiError('invalid', data.error || 'Det gick inte.');
        return true;
      },
      async subscribe(email) {
        const res = await fetch(fnUrl('fleet-mail'), { method: 'POST', headers: { 'Content-Type': 'application/json', ...keyHeaders }, body: JSON.stringify({ action: 'subscribe', email }) }).catch(() => null);
        if (!res) throw new ApiError('network', 'Det går inte att nå servern just nu.');
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new ApiError(res.status === 429 ? 'locked' : 'invalid', data.error || 'Det gick inte.');
        return true;
      },
      async broadcast(subject, text) { return invoke('fleet-mail', { action: 'broadcast', subject, text }); },
      async sms(phone, text) { return invoke('fleet-mail', { action: 'sms', phone, text }); },
      async smsMe() { return invoke('fleet-mail', { action: 'sms_me' }); },
      // mail the order to the warehouse and text the mechanic a confirmation -> { ok, ref, mailed, sms }
      async orderParts(items, note = '') { return invoke('fleet-mail', { action: 'order_parts', items, note }); },
      async testNotifyMail() { return invoke('status-notify', { action: 'test_me' }); },
      async smsStaff(text) { return invoke('fleet-mail', { action: 'sms_staff', text }); },
    },
  };

  sb.auth.onAuthStateChange((event) => { if (event === 'SIGNED_OUT') { me = null; keyMemo.clear(); emit(); } });
  return api;
}
