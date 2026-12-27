// The customer side of the DEMO backend (användare / partner): the same rules as the database functions in supabase/schema.sql (customers section),
// kept apart from local.js so that file does not grow without end. The real backend never uses this file.
import { locked, lockText } from '../../modules/equipment.js';
import { DRILL_HOST, DRILL_PREFIX, unitsInRequest } from '../../modules/drill-units.js';
import { isoToStockholm, stockholmToIso, todayStockholm } from '../../modules/calendar-range.js';
import { customerState, customerPeriods, addWorkingDays, DEFAULT_BUFFER_DAYS, NEXT_STAGES, ACCESS_STAGES, OUT_STAGES, RESERVED_NAMES, PHONE_RE } from '../../modules/customer-state.js';
import { cleanText } from '../../modules/sanitize.js';

const OPEN = ['ny', 'godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'pa_kontroll'];
const DAY = 86400000;

/** Two demo customers next to the demo staff (password "demo" like the others). */
export function ensureDemoCustomers(d, uid) {
  d.users = d.users || [];
  const add = (email, name, partner) => { if (!d.users.some((u) => u.email === email)) d.users.push({ id: uid(), email, password: 'demo', display_name: name, role: 'user', partner, active: true, created_at: new Date().toISOString() }); };
  add('kund@demo.local', 'Kalle Kund', false);
  add('partner@demo.local', 'Petra Partner', true);
  d.requests = d.requests || []; d.customerInfo = d.customerInfo || {}; d.notices = d.notices || []; d.watches = d.watches || []; d.stateMemo = d.stateMemo || {}; d.outbox = d.outbox || [];
  for (const k of ['inspection_buffer_days', 'customer_full_removal', 'customer_assistant_limit', 'partner_assistant_limit', 'request_sms']) {
    if (!(k in d.settings)) d.settings[k] = { inspection_buffer_days: 3, customer_full_removal: false, customer_assistant_limit: 5, partner_assistant_limit: 10, request_sms: false }[k];
  }
}

export function createCustomerApi({ db, me, save, audit, uid, ApiError, eventsOf, inspecting, clone, isStaff }) {
  const D = () => db();
  const needCustomer = () => { const u = me(); if (!u || !u.active || u.role !== 'user') throw new ApiError('forbidden', 'Du har inte behörighet till det här.'); return u; };
  const needSeer = () => { const u = me(); if (!u || !u.active || !(u.role === 'user' || isStaff())) throw new ApiError('forbidden', 'Du har inte behörighet till det här.'); return u; };
  const needStaff = () => { if (!isStaff()) throw new ApiError('forbidden', 'Du har inte behörighet till det här.'); };
  const buffer = () => Number(D().settings.inspection_buffer_days ?? DEFAULT_BUFFER_DAYS);
  const model = (code) => D().models.find((m) => m.code === code) || {};
  const live = () => D().machines.filter((m) => !m.archived_at && !m.host_id);

  function stateOf(m) {
    return customerState({
      events: eventsOf(m.id), requests: D().requests.filter((r) => r.machine_id === m.id && OPEN.includes(r.status)),
      inspecting: inspecting(m.id), releasedAt: m.released_at || null, bufferDays: m.buffer_days ?? null, defaultBuffer: buffer(),
    });
  }
  const equipped = (m) => D().machines.filter((e) => e.host_id === m.id && !e.archived_at);
  const mayOpen = (code) => {
    const u = me(); const c = String(code || '').toUpperCase();
    if (!u || u.role !== 'user' || !u.active) return false;
    return D().requests.some((r) => {
      if (r.user_id !== u.id || !ACCESS_STAGES.includes(r.status)) return false;
      const m = D().machines.find((x) => x.id === r.machine_id); if (!m) return false;
      const codes = [m.model_code, ...equipped(m).map((e) => e.model_code)];
      return codes.includes(c) || (D().documents || []).some((d) => d.code === c && !d.archived_at && codes.includes(d.model_code));
    });
  };

  // a notice (and a mail in the outbox) for one person; "dedupe" makes sure the same news is told once
  function notice(userId, kind, title, body, link, dedupe, mail = true) {
    if (!userId) return;
    const d = D();
    if (dedupe && d.notices.some((n) => n.user_id === userId && n.dedupe === dedupe)) return;
    d.notices.push({ id: uid(), user_id: userId, kind, title, body: body || '', link: link || '', created_at: new Date().toISOString(), read_at: null, expires_at: new Date(Date.now() + 14 * DAY).toISOString(), dedupe: dedupe || null });
    if (mail) d.outbox.push({ id: uid(), to_user: userId, subject: title, body: body || title, created_at: new Date().toISOString() });
  }

  // like customer_tick() in the database: who hears that a machine became available (the person who had it, and everyone watching it)
  function tick() {
    const d = D(); const now = Date.now();
    d.notices = d.notices.filter((n) => Date.parse(n.expires_at) > now);
    for (const m of live()) {
      const st = stateOf(m).state; const old = d.stateMemo[m.id];
      if (!old) { d.stateMemo[m.id] = st; continue; }
      if (old === st) continue;
      d.stateMemo[m.id] = st;
      if (st !== 'ledig') continue;
      const day = new Date().toISOString().slice(0, 10);
      const closed = d.requests.filter((r) => r.machine_id === m.id && r.status === 'avslutad' && now - Date.parse(r.updated_at) < 3 * DAY).sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
      if (closed) notice(closed.user_id, 'available', `${m.number} är tillbaka i maskinparken`, 'Maskinen är kontrollerad och ledig igen.', `#/m/${m.number}`, `back:${m.id}:${day}`, false);
      const hits = d.watches.filter((w) => w.machine_id === m.id || (w.any_of_model && d.machines.find((x) => x.id === w.machine_id)?.model_code === m.model_code));
      const told = new Set();
      for (const w of hits) { if (!told.has(w.user_id)) { told.add(w.user_id); notice(w.user_id, 'available', `${model(m.model_code).name || m.model_code} är ledig`, `${m.number} är ledig att boka.`, `#/m/${m.number}`, `avail:${m.id}:${day}`); } }
      d.watches = d.watches.filter((w) => !hits.includes(w));
    }
    save();
  }

  const customer = {
    async park() {
      needSeer(); tick();
      return live().map((m) => { const mo = model(m.model_code); return { id: m.id, number: m.number, model_code: m.model_code, model_name: mo.name, manufacturer: mo.manufacturer, category: mo.category || '', state: stateOf(m), image: (D().images.find((i) => i.machine_id === m.id && i.is_main) || {}).thumb || null, equipped: equipped(m).map((e) => model(e.model_code).name).sort() }; })
        .sort((a, b) => a.number.localeCompare(b.number, 'sv', { numeric: true }));
    },
    async machine(number) {
      const u = needSeer(); tick();
      const m = live().find((x) => x.number === String(number || '').trim().toUpperCase()); if (!m) return null;
      const mo = model(m.model_code);
      const mine = D().requests.filter((r) => r.machine_id === m.id && r.user_id === u.id && ACCESS_STAGES.includes(r.status)).sort((a, b) => b.created_at.localeCompare(a.created_at))[0] || null;
      const eq = equipped(m);
      const codes = [m.model_code, ...eq.map((e) => e.model_code)];
      return {
        id: m.id, number: m.number, model_code: m.model_code, model_name: mo.name, manufacturer: mo.manufacturer, category: mo.category || '', notes: mo.notes || '', accessories: clone(m.accessories || []),
        state: stateOf(m), image: (D().images.find((i) => i.machine_id === m.id && i.is_main) || {}).thumb || null,
        equipped: eq.map((e) => ({ model_code: e.model_code, name: model(e.model_code).name })),
        mine: !!mine, my_status: mine ? mine.status : null,
        manual: mine && mo.manual_path ? m.model_code : null,
        documents: mine ? (D().documents || []).filter((x) => !x.archived_at && codes.includes(x.model_code)).sort((a, b) => a.position - b.position).map((x) => ({ code: x.code, title: x.title })) : [],
        equipment_manuals: mine ? eq.filter((e) => model(e.model_code).manual_path).map((e) => ({ model_code: e.model_code, name: model(e.model_code).name })) : [],
        contact: mine ? { name: D().settings.contact_name, phone: D().settings.contact_phone, email: D().settings.contact_email } : null,
        watching: { machine: D().watches.some((w) => w.user_id === u.id && w.machine_id === m.id && !w.any_of_model), model: D().watches.some((w) => w.user_id === u.id && w.machine_id === m.id && w.any_of_model) },
        same_model_count: live().filter((x) => x.model_code === m.model_code).length,
      };
    },
    async calendar(from, to) {
      needSeer();
      return live().flatMap((m) => customerPeriods({ machine: m, events: eventsOf(m.id), from, to, releasedAt: m.released_at || null, bufferDays: m.buffer_days ?? null, defaultBuffer: buffer() })
        .map((p) => ({ ...p, model_name: model(m.model_code).name })));
    },
    async request(p) {
      const u = needCustomer(); const d = D();
      if (!p.consent) throw new ApiError('invalid', 'Du måste godkänna att vi sparar uppgifterna för att kunna behandla förfrågan.');
      if (!['quote', 'book'].includes(p.kind) || !['dag', 'vecka', 'tillsvidare'].includes(p.rent_type)) throw new ApiError('invalid', 'Ogiltig förfrågan.');
      const today = todayStockholm(); const later = (day, n) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
      if (!p.start_date || p.start_date < today) throw new ApiError('invalid', 'Startdatumet måste vara från och med i dag.');
      if (p.start_date > later(today, 730)) throw new ApiError('invalid', 'Startdatumet kan vara högst två år framåt.');
      if (p.rent_type !== 'tillsvidare' && (!p.end_date || p.end_date < p.start_date)) throw new ApiError('invalid', 'Slutdatumet måste vara efter startdatumet.');
      if (p.rent_type !== 'tillsvidare' && p.end_date > later(p.start_date, 730)) throw new ApiError('invalid', 'En bokning kan vara högst två år.');
      const phone = String(p.phone || '').trim(); const email = String(p.email || u.email || '').trim().toLowerCase();
      if (phone && !PHONE_RE.test(phone)) throw new ApiError('invalid', 'Mobilnumret ser inte rätt ut (ange gärna landskod, t.ex. +46).');
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ApiError('invalid', 'E-postadressen ser inte rätt ut.');
      if (!phone && p.preferred === 'phone') throw new ApiError('invalid', 'Ange ett nummer om vi ska ringa dig.');
      if (d.requests.filter((r) => r.user_id === u.id && Date.now() - Date.parse(r.created_at) < 3600000).length >= 8) throw new ApiError('invalid', 'Du har skickat många förfrågningar nyligen. Vänta en stund.');
      if (d.machines.some((x) => x.id === p.machine_id && x.host_id && !x.archived_at)) throw new ApiError('invalid', 'Utrustningen sitter på en maskin - fråga efter maskinen.');
      const m = live().find((x) => x.id === p.machine_id); if (!m) throw new ApiError('notfound', 'Maskinen finns inte.');
      if (locked(m)) throw new ApiError('invalid', lockText(m));
      const now = new Date().toISOString();
      const r = { id: uid(), user_id: u.id, machine_id: m.id, model_code: m.model_code, kind: p.kind, rent_type: p.rent_type, start_date: p.start_date, end_date: p.rent_type === 'tillsvidare' ? null : p.end_date,
        location: cleanText(p.location, { max: 200 }), details: String(p.details || '').slice(0, 2000), contact_name: cleanText(p.name, { max: 80 }), contact_phone: phone, contact_email: email.slice(0, 254), company: cleanText(p.company, { max: 80 }),
        preferred: p.preferred === 'phone' ? 'phone' : 'email', consent_at: now, status: 'ny', event_id: null, staff_note: '', created_at: now, updated_at: now };
      d.requests.push(r);
      const ci = d.customerInfo[u.id] || (d.customerInfo[u.id] = { phone: '', company: '', email_optin: true, sms_optin: false });
      if (!ci.phone) ci.phone = phone; if (!ci.company) ci.company = r.company;
      d.outbox.push({ id: uid(), to_admins: true, subject: `${p.kind === 'book' ? 'Ny bokningsförfrågan' : 'Ny offertförfrågan'}: ${m.number} (${r.contact_name || email})`, body: `${r.details}\n${r.location}\n${phone} ${email}`, created_at: now });
      await audit('request.created', 'booking_requests', r.id, { machine: m.number, kind: p.kind, rent_type: p.rent_type });
      save(); return r.id;
    },
    async myRequests() {
      const u = needCustomer();
      return D().requests.filter((r) => r.user_id === u.id).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((r) => {
        const m = D().machines.find((x) => x.id === r.machine_id);
        return { id: r.id, kind: r.kind, rent_type: r.rent_type, start_date: r.start_date, end_date: r.end_date, status: r.status, machine_number: m ? m.number : '', model_name: model(r.model_code).name, created_at: r.created_at, updated_at: r.updated_at };
      });
    },
    async cancelRequest(id) {
      const u = needCustomer(); const r = D().requests.find((x) => x.id === id && x.user_id === u.id);
      if (!r) throw new ApiError('notfound', 'Förfrågan finns inte.');
      if (!['ny', 'godkand'].includes(r.status)) throw new ApiError('forbidden', 'Den här bokningen går inte att avboka själv - ring oss.');
      r.status = 'avbruten'; r.updated_at = new Date().toISOString();
      if (r.event_id) for (const ev of D().events.filter((e) => (e.id === r.event_id || e.group_id === r.event_id) && !e.cancelled_at)) ev.cancelled_at = new Date().toISOString();
      await audit('request.cancelled', 'booking_requests', id, {}); save();
    },
    async notices() {
      const u = needCustomer(); tick();
      return D().notices.filter((n) => n.user_id === u.id).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 50).map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, link: n.link, created_at: n.created_at, read: !!n.read_at }));
    },
    async markNoticesRead() {
      const u = needCustomer();
      for (const n of D().notices) if (n.user_id === u.id && !n.read_at) { n.read_at = new Date().toISOString(); n.expires_at = new Date(Math.min(Date.parse(n.expires_at), Date.now() + 3 * DAY)).toISOString(); }
      save();
    },
    async dismissNotice(id) { const u = needCustomer(); D().notices = D().notices.filter((n) => !(n.id === id && n.user_id === u.id)); save(); },
    async watch(machineId, anyOfModel = false) {
      const u = needCustomer(); const d = D();
      if (!live().some((m) => m.id === machineId)) throw new ApiError('notfound', 'Maskinen finns inte.');
      if (d.watches.filter((w) => w.user_id === u.id).length >= 20) throw new ApiError('invalid', 'Du bevakar redan många maskiner.');
      if (!d.watches.some((w) => w.user_id === u.id && w.machine_id === machineId && w.any_of_model === !!anyOfModel)) d.watches.push({ id: uid(), user_id: u.id, machine_id: machineId, any_of_model: !!anyOfModel });
      save();
    },
    async unwatch(machineId, anyOfModel = false) { const u = needCustomer(); D().watches = D().watches.filter((w) => !(w.user_id === u.id && w.machine_id === machineId && w.any_of_model === !!anyOfModel)); save(); },
    async info() {
      const u = needCustomer(); const ci = D().customerInfo[u.id] || {};
      return { email: u.email, name: u.display_name || '', partner: !!u.partner, phone: ci.phone || '', company: ci.company || '', email_optin: ci.email_optin !== false, sms_optin: !!ci.sms_optin };
    },
    async saveInfo({ name, phone, company, email_optin, sms_optin }) {
      const u = needCustomer(); const ph = String(phone || '').trim();
      if (ph && !PHONE_RE.test(ph)) throw new ApiError('invalid', 'Mobilnumret ser inte rätt ut (ange gärna landskod, t.ex. +46).');
      const nm = cleanText(name, { max: 60 });
      const row = D().users.find((x) => x.id === u.id);
      if (row && nm !== row.display_name && RESERVED_NAMES.includes(nm.toLowerCase())) throw new ApiError('forbidden', 'Det namnet går inte att använda.');
      if (row) row.display_name = nm;
      D().customerInfo[u.id] = { phone: ph, company: cleanText(company, { max: 80 }), email_optin: email_optin !== false, sms_optin: !!sms_optin && !!ph };
      save(); return true;
    },
    // removes the login and the personal details; old bookings stay (without name, number, e-mail, company, place and message) unless "full removal" is on
    async deleteAccount() {
      const u = needCustomer(); const d = D();
      const wipe = d.settings.customer_full_removal === true;
      if (d.requests.some((r) => r.user_id === u.id && OUT_STAGES.includes(r.status))) throw new ApiError('invalid', 'Du har en pågående hyra. Kontakta oss innan kontot tas bort.');
      // what has not started yet is cancelled with the account, and the machine is free again
      const gone = d.requests.filter((r) => r.user_id === u.id && ['ny', 'godkand'].includes(r.status));
      for (const r of gone) {
        r.status = 'avbruten'; r.updated_at = new Date().toISOString();
        if (r.event_id) for (const ev of d.events.filter((e) => (e.id === r.event_id || e.group_id === r.event_id) && !e.cancelled_at)) ev.cancelled_at = r.updated_at;
      }
      if (gone.length) d.outbox.push({ id: uid(), to_admins: true, subject: 'Kundkonto borttaget', body: 'En kund har tagit bort sitt konto. Förfrågningar som inte hade börjat är avbrutna.', created_at: new Date().toISOString() });
      if (wipe) d.requests = d.requests.filter((r) => r.user_id !== u.id);
      else for (const r of d.requests) if (r.user_id === u.id) Object.assign(r, { user_id: null, contact_name: '', contact_phone: '', contact_email: '', company: '', location: '', details: '', staff_note: '', updated_at: new Date().toISOString() });
      await audit('customer.deleted', 'profiles', u.id, { full_removal: wipe });
      d.notices = d.notices.filter((n) => n.user_id !== u.id); d.watches = d.watches.filter((w) => w.user_id !== u.id); delete d.customerInfo[u.id];
      d.users = d.users.filter((x) => x.id !== u.id); save();
    },
  };

  const requests = {
    async list(all = false) {
      needStaff(); tick();
      return D().requests.filter((r) => all || OPEN.includes(r.status)).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((r) => {
        const m = D().machines.find((x) => x.id === r.machine_id); const u = D().users.find((x) => x.id === r.user_id);
        return { ...clone(r), machine_number: m ? m.number : '', model_name: model(r.model_code).name, partner: !!(u && u.partner) };
      });
    },
    async setStage(id, stage, machineId = null, note = '') {
      needStaff(); const d = D(); const r = d.requests.find((x) => x.id === id); if (!r) throw new ApiError('notfound', 'Förfrågan finns inte.');
      if (stage === r.status) { r.staff_note = String(note || '').trim().slice(0, 1000); r.updated_at = new Date().toISOString(); save(); return; }       // the same step again: only the note
      const ok = (NEXT_STAGES[r.status] || []).includes(stage);
      if (!ok) throw new ApiError('forbidden', `Det går inte att gå från ${r.status} till ${stage}.`);
      if (stage === 'godkand' && me().role !== 'admin') throw new ApiError('forbidden', 'Bara en administratör kan godkänna en bokning.');
      const m = d.machines.find((x) => x.id === (machineId || r.machine_id) && !x.archived_at);
      // the booking itself and the drill units reserved with it
      const booked = () => d.events.filter((e) => r.event_id && (e.id === r.event_id || e.group_id === r.event_id) && !e.cancelled_at);
      if (stage === 'godkand') {
        if (!m) throw new ApiError('invalid', 'Välj vilken maskin bokningen gäller.');
        if (m.model_code !== r.model_code) throw new ApiError('invalid', 'Den valda maskinen är av en annan modell än den som efterfrågades.');
        const open = r.rent_type === 'tillsvidare'; const s = Date.parse(stockholmToIso(r.start_date, '00:00'));
        const e = open ? s + 799 * DAY : Date.parse(stockholmToIso(new Date(Date.parse(r.end_date) + DAY).toISOString().slice(0, 10), '00:00'));
        if (d.events.some((c) => c.machine_id === m.id && !c.cancelled_at && ['rental', 'service', 'reserved'].includes(c.kind) && Date.parse(c.starts_at) < e && Date.parse(c.ends_at) > s)) throw new ApiError('conflict', 'Maskinen är redan upptagen under den tiden.');
        const ev = { id: uid(), machine_id: m.id, kind: 'reserved', title: 'Bokning', note: `Förfrågan ${r.id}` + (m.model_code === DRILL_HOST && String(r.details || '').startsWith(DRILL_PREFIX) ? '\n' + String(r.details).split('\n')[0].slice(0, 200) : ''), starts_at: new Date(s).toISOString(), ends_at: new Date(e).toISOString(), all_day: true, open_ended: open, created_by: me().id, created_at: new Date().toISOString(), cancelled_at: null };
        const extra = [];
        if (m.model_code === DRILL_HOST) for (const code of unitsInRequest(r.details)) {
          const units = d.machines.filter((x) => x.model_code === code && !x.archived_at);
          if (!units.length) continue;
          const free = units.find((u) => !d.events.some((c) => c.machine_id === u.id && !c.cancelled_at && Date.parse(c.starts_at) < e && Date.parse(c.ends_at) > s));
          if (!free) throw new ApiError('conflict', `${units[0].number} är redan upptagen under den tiden.`);
          extra.push(free);
        }
        d.events.push(ev); r.event_id = ev.id; r.machine_id = m.id; r.model_code = m.model_code;
        if (extra.length) { ev.group_id = ev.id; for (const u of extra) d.events.push({ ...ev, id: uid(), machine_id: u.id, note: `Förfrågan ${r.id} (till ${m.number})` }); }
        notice(r.user_id, 'approved', 'Vi har godkänt din bokning', `${m.number} är bokad åt dig från ${r.start_date}. En mekaniker kontrollerar utrustningen innan den skickas ut. Du får en notis när den har skickats. Manualer finns nu på maskinens sida.`, `#/m/${m.number}`, `approved:${r.id}`);
      } else if (stage === 'avvisad') notice(r.user_id, 'declined', 'Vi kan tyvärr inte erbjuda den här bokningen', 'Kontakta oss gärna så hittar vi en annan lösning.', '', `declined:${r.id}`);
      else if (stage === 'skickad') notice(r.user_id, 'sent', 'Din maskin är skickad', `${m ? m.number : 'Maskinen'} har lämnat verkstaden.`, m ? `#/m/${m.number}` : '', `sent:${r.id}`);
      else if (stage === 'uthyrd') {
        const now = Date.now();
        const between = booked().some((mine) => Date.parse(mine.starts_at) > now && d.events.some((c) => c.machine_id === mine.machine_id && c.id !== mine.id && !c.cancelled_at && ['rental', 'service', 'reserved'].includes(c.kind) && (c.group_id || c.id) !== r.event_id && Date.parse(c.starts_at) < Date.parse(mine.starts_at) && Date.parse(c.ends_at) > now));
        if (between) throw new ApiError('conflict', 'Maskinen har en annan bokning före den här. Ändra eller ta bort den först.');
        for (const ev of booked()) { ev.kind = 'rental'; ev.starts_at = new Date(Math.min(Date.parse(ev.starts_at), Date.now() - 60000)).toISOString(); ev.all_day = false; } }
      else if (stage === 'aterlamnad') { for (const ev of booked()) { ev.starts_at = new Date(Math.min(Date.parse(ev.starts_at), Date.now() - 60000)).toISOString(); ev.ends_at = new Date().toISOString(); ev.open_ended = false; ev.all_day = false; } }
      else if (stage === 'avslutad') { if (m) m.released_at = new Date().toISOString(); for (const ev of booked()) { const u = d.machines.find((x) => x.id === ev.machine_id); if (u) u.released_at = new Date().toISOString(); } notice(r.user_id, 'closed', 'Tack för hyran', 'Maskinen har kontrollerats. Din tillgång till manualer och position har avslutats.', '', `closed:${r.id}`, false); }
      else if (stage === 'avbruten') { for (const ev of booked()) ev.cancelled_at = new Date().toISOString(); }
      r.status = stage; r.updated_at = new Date().toISOString(); if (String(note || '').trim()) r.staff_note = String(note).trim().slice(0, 1000);
      await audit('request.stage', 'booking_requests', id, { to: stage }); tick(); save();
    },
    async release(machineId) { needStaff(); const m = D().machines.find((x) => x.id === machineId && !x.archived_at); if (!m) throw new ApiError('notfound', 'Maskinen finns inte.'); m.released_at = new Date().toISOString(); await audit('machine.released', 'machines', machineId, {}); tick(); save(); },
    async setBuffer(machineId, days) {
      needStaff(); const m = D().machines.find((x) => x.id === machineId && !x.archived_at); if (!m) throw new ApiError('notfound', 'Maskinen finns inte.');
      if (days !== null && days !== '' && !(Number(days) >= 0 && Number(days) <= 30)) throw new ApiError('invalid', 'Ogiltigt antal dagar.');
      m.buffer_days = days === null || days === '' ? null : Math.floor(Number(days)); await audit('machine.buffer', 'machines', machineId, { days: m.buffer_days }); tick(); save();
    },
  };
  return { customer, requests, mayOpen, tick, addWorkingDays };
}
