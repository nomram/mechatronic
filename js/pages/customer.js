// The customer app (användare / partner): the park with what is available, one machine, the calendar, my bookings, my notices and my account.
// A customer sees dates and states only - never who has a machine, never a name. What they may do (ask for a quote or a booking, follow it, open the
// manual of a machine they have booked, watch a machine, delete their account) is decided by the database functions, not by the buttons here.
import { locked, lockText } from '../../modules/equipment.js';
import { html, raw, asHtml, delegate, formField, modelPic, fmtDateTime } from '../util.js';
import { modelStrip } from '../model-strip.js';
import { specCard } from '../spec-card.js';
import { sharedRagStore } from '../rag-store.js';
import { itemsIn, family } from '../../modules/manual-relations.js';
import { renderChat } from '../../modules/assistant.js';
import { buildPassages } from '../../modules/rag.js';
import { icon, openDialog, confirmDialog, toast } from '../ui.js';
import { TERMS, STAGES, STAGE_LABEL, STAGE_TEXT, ACCESS_STAGES, RENT_TYPES } from '../../modules/customer-state.js';
import { monthGrid, monthName, eventOnDay, todayStockholm, shortDay, lastShortDay } from '../../modules/calendar-range.js';
import { prettyDate } from '../../modules/calendar-range.js';
import { addDays, dayInfo } from '../../modules/holidays-se.js';
import { LENGTHS, firstFree, nextWorkday, rentTypeOf } from '../../modules/booking-defaults.js';
import { conflicts, describeRange } from '../../modules/range-pick.js';
import { createRangePicker } from '../range-picker.js';
import { DRILL_HOST, DRILL_PREFIX, drillChoice } from '../../modules/drill-units.js';
import { drillFields, wireDrill } from '../drill-fields.js';

const WHY = { bokad: 'Bokad', transport: 'Transport', kontroll: 'Kontroll', service: 'Service' };
const ORDER = { ledig: 0, reserverad: 1, uthyrd: 2 };
const dShort = (iso) => shortDay(iso);
const cal = { anchor: null, machine: '' };
let want = null; let wantOf = '';                                        // the days chosen in the park, { start, end }: they follow along to the request
const span = (r) => (r.start === r.end ? prettyDate(r.start) : `${prettyDate(r.start)} – ${prettyDate(r.end)}`);
/** the customer's periods as the picker knows bookings */
const asBookings = (periods) => periods.map((p, i) => ({ id: 'p' + i, kind: p.kind === 'uthyrd' ? 'rental' : p.why === 'service' ? 'service' : 'reserved', title: '', starts_at: p.starts_at, ends_at: p.ends_at }));
const lengthChips = (n) => html`${LENGTHS.map(([d, l]) => html`<button type="button" class="chip" data-act="len" data-n="${d}" aria-pressed="${d === n}">${l}</button>`)}`;

/** One badge: "Ledig", "Uthyrd till 12 jan", "Uthyrd tillsvidare", "Reserverad · Kontroll". */
function stateBadge(s) {
  if (s.state === 'ledig') return html`<span class="badge ok"><span class="dot"></span>Ledig</span>`;
  if (s.state === 'uthyrd') return html`<span class="badge rental"><span class="dot"></span>Uthyrd${s.open ? ' tillsvidare' : s.until ? ` till ${lastShortDay(s.until)}` : ''}</span>`;
  return html`<span class="badge service"><span class="dot"></span>Reserverad${s.why ? ` · ${WHY[s.why] || ''}` : ''}${s.until ? ` till ${lastShortDay(s.until)}` : ''}</span>`;
}
function explain(s) {
  const key = s.state === 'reserverad' ? (s.why || 'reserverad') : s.state === 'uthyrd' ? 'uthyrd' : 'ledig';
  const t = TERMS[key] || TERMS[s.state];
  return html`<span class="muted small">${t ? t[1] : ''}${s.open ? ' ' + TERMS.tillsvidare[1] : ''}</span>`;
}
const termsHelp = () => html`<details class="terms-help"><summary>Vad betyder orden?</summary><dl>${['ledig', 'uthyrd', 'reserverad', 'bokad', 'transport', 'kontroll', 'service', 'tillsvidare'].map((k) => html`<dt>${TERMS[k][0]}</dt><dd>${TERMS[k][1]}</dd>`)}</dl></details>`;

export async function render(ctx) {
  const me = ctx.api.auth.user()?.id || ''; if (me !== wantOf) { want = null; wantOf = me; }      // another person on the same phone starts afresh
  const view = { park, machine, calendar, bookings, notices, account, assistant }[ctx.view] || park;
  return view(ctx);
}

// ---- the park -------------------------------------------------------------------------------------------------------------------------------
async function park(ctx) {
  const { api } = ctx; const mem = ctx.mem;
  const machines = (await api.customer.park()).sort((a, b) => ORDER[a.state.state] - ORDER[b.state.state] || a.number.localeCompare(b.number, 'sv', { numeric: true }));
  let filter = mem.get('cfilter', 'alla'); const today = todayStockholm();
  if (want && want.start < today) want = null;
  // with days chosen, "ledig" means free all those days
  const periods = want ? await api.customer.calendar(new Date(`${want.start}T00:00:00`), new Date(`${addDays(want.end, 1)}T00:00:00`)).catch(() => null) : null;
  if (periods) {
    for (const m of machines) m.then = conflicts(want.start, want.end, asBookings(periods.filter((p) => p.machine_id === m.id))).length || (want.start === today && m.state.state !== 'ledig') ? 'upptagen' : 'ledig';
    machines.sort((a, b) => (a.then === 'upptagen') - (b.then === 'upptagen') || a.number.localeCompare(b.number, 'sv', { numeric: true }));
  }
  const FILTERS = periods ? [['alla', 'Alla'], ['ledig', 'Lediga'], ['upptagen', 'Upptagna']] : [['alla', 'Alla'], ['ledig', 'Lediga'], ['reserverad', 'Reserverade'], ['uthyrd', 'Uthyrda']];
  if (!FILTERS.some(([k]) => k === filter)) filter = 'alla';
  const is = (m, k) => k === 'alla' || (periods ? m.then : m.state.state) === k;
  const count = (k) => machines.filter((m) => is(m, k)).length;
  const card = (m) => html`<a class="card click fleet-card plain" href="#/m/${encodeURIComponent(m.number)}">
    <div class="row fleet-head" style="align-items:flex-start"><span class="fleet-pics">${modelPic(m.model_code, { cls: 'fleet-photo', size: 64 })}</span>
      <div class="grow"><div class="no">${m.number}</div></div>${!periods ? stateBadge(m.state) : m.then === 'ledig' ? html`<span class="badge ok"><span class="dot"></span>Ledig då</span>` : html`<span class="badge service"><span class="dot"></span>Upptagen då</span>`}</div>
    ${m.equipped.length ? html`<div class="small equip-note">Utrustad med ${m.equipped.join(' + ')}</div>` : ''}
    <div class="meta"><span class="grow">${m.model_name}${m.manufacturer ? ` · ${m.manufacturer}` : ''}</span></div></a>`;
  const body = () => { const rows = machines.filter((m) => is(m, filter)); return rows.length ? html`<div class="grid">${rows.map(card)}</div>` : html`<div class="empty">Inga maskiner här just nu.</div>`; };
  return {
    title: 'Maskinpark',
    html: html`<div class="stack"><div class="page-head"><h1 class="grow">Maskinpark</h1></div>
      <p class="muted">Välj dagar så ser du vad som är ledigt då. Tryck på en maskin för att boka eller begära offert.</p>
      <div class="row wrap" style="gap:8px"><button class="btn ${want ? '' : 'primary'}" type="button" data-act="days">${icon('calendar', 18)} ${want ? span(want) : 'När behöver du maskinen?'}</button>${want ? html`<button class="btn text" type="button" data-act="nodays">Rensa dagar</button>` : ''}</div>
      <div class="row wrap" style="gap:8px" role="group" aria-label="Visa">${FILTERS.map(([k, l]) => html`<button class="chip" type="button" data-act="filter" data-k="${k}" aria-pressed="${filter === k}">${l} <span class="count">${count(k)}</span></button>`)}</div>
      <div id="fleet">${body()}</div>${termsHelp()}</div>`,
    mount(root) {
      delegate(root, { days: async () => { if (await pickDays()) ctx.refresh(); }, nodays: () => { want = null; ctx.refresh(); }, filter: (el) => { filter = el.dataset.k; mem.set('cfilter', filter); root.querySelectorAll('[data-act="filter"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === filter))); root.querySelector('#fleet').innerHTML = asHtml(body()); } });
    },
  };
}

/** the days the customer needs a machine; true when they were chosen */
async function pickDays() {
  const today = todayStockholm(); const first = firstFree([], { from: nextWorkday(today), days: 7 }); let r = want || first; let picker;
  return !!(await openDialog({
    body: html`<h2>När behöver du maskinen?</h2><div class="stack" style="gap:12px"><div class="row wrap lens" role="group" aria-label="Hur länge?">${lengthChips(describeRange(r.start, r.end).days)}</div><div id="rp"></div>
      <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button type="button" class="btn primary" data-act="show">Visa lediga</button></div></div>`,
    on: { show: (el, e, c) => { want = { start: r.start, end: r.end }; c.close(true); },
      len: (el, e, c) => { r = { start: r.start, end: addDays(r.start, Number(el.dataset.n) - 1) }; picker.setRange(r.start, r.end); c.dlg.__len(); } },
    onOpen: (dlg) => {
      dlg.__len = () => dlg.querySelectorAll('[data-act="len"]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.n) === describeRange(r.start, r.end).days)));
      picker = createRangePicker({ start: r.start, end: r.end, min: today, onChange: (x) => { r = { start: x.start, end: x.end }; dlg.__len(); } });
      dlg.querySelector('#rp').appendChild(picker.el);
    },
  }));
}

// ---- one machine ------------------------------------------------------------------------------------------------------------------------------
async function machine(ctx) {
  const { api, user } = ctx;
  const m = await api.customer.machine(ctx.parts[1]);
  if (!m) return html`<div class="stack"><a class="back" href="#/">${icon('back', 18)} Maskinpark</a><div class="empty">Maskinen finns inte.</div></div>`;
  const from = new Date(); const to = new Date(Date.now() + 365 * 86400000);
  const periods = (await api.customer.calendar(from, to).catch(() => [])).filter((p) => p.machine_id === m.id);
  const info = await api.customer.info().catch(() => ({ phone: '', company: '', name: '', email: user.email }));
  const free = m.state.state === 'ledig';
  const tel = m.contact && m.contact.phone ? String(m.contact.phone).replace(/[^+\d]/g, '') : '';
  const mine = m.mine ? html`<div class="card stack" style="gap:10px"><h2>Din bokning</h2>
    <div>${STAGE_TEXT[m.my_status] || ''}</div>
    <div class="act-grid">
      ${m.manual ? html`<a class="btn primary" href="#/manual/${encodeURIComponent(m.manual)}">${icon('book', 18)} Manual - ${m.model_name}</a>` : ''}
      ${m.documents.filter((d) => d.code !== m.manual).map((d) => html`<a class="btn" href="#/manual/${encodeURIComponent(d.code)}">${icon('book', 18)} ${d.title}</a>`)}
      ${m.equipment_manuals.filter((e) => !m.documents.some((d) => d.code === e.model_code)).map((e) => html`<a class="btn" href="#/manual/${encodeURIComponent(e.model_code)}">${icon('book', 18)} Manual - ${e.name}</a>`)}
    </div>
    <div class="act-grid">${tel ? html`<a class="btn" href="tel:${tel}">${icon('phone', 18)} Ring oss</a>` : ''}${m.contact && m.contact.email ? html`<a class="btn" href="mailto:${m.contact.email}">${icon('mail', 18)} Maila oss</a>` : ''}</div>
    <div class="muted small">Manualer och kontaktuppgifter finns här så länge bokningen pågår.</div></div>` : '';
  const strip = modelStrip(m.model_code, m.number);
  return {
    title: m.number,
    html: html`<div class="stack"><a class="back" href="#/">${icon('back', 18)} Maskinpark</a>
      <div class="card stack" style="gap:12px"><div class="row cust-head" style="align-items:flex-start;gap:14px"><span class="fleet-pics">${modelPic(m.model_code, { cls: 'fleet-photo', size: 88 })}</span>
        <div class="grow"><h1>${m.number}</h1><div class="muted">${m.model_name}${m.manufacturer ? ` · ${m.manufacturer}` : ''}</div></div>${stateBadge(m.state)}</div>
        <div>${explain(m.state)}</div>
        ${m.equipped.length ? html`<div class="small equip-note">Utrustad med ${m.equipped.map((e) => e.name).join(' + ')}</div>` : ''}
        ${m.equipped.filter(locked).map((e) => html`<div class="lock-note">${icon('lock', 15)}<span><b>${e.name}</b>: ${lockText(e)}</span></div>`)}
        <div class="cta-row"><button class="btn primary big" data-act="ask" data-kind="quote">${icon('mail', 18)} Begär offert</button>
          <button class="btn big" data-act="ask" data-kind="book">${icon('calendar', 18)} Boka</button></div>
        <div class="cta-more">
          ${free ? '' : html`<button class="btn text" data-act="watch" data-any="0" aria-pressed="${m.watching.machine}">${icon('clock', 18)} ${m.watching.machine ? 'Du får besked när den blir ledig (ångra)' : 'Meddela mig när den blir ledig'}</button>`}
          ${!free && m.same_model_count > 1 ? html`<button class="btn text" data-act="watch" data-any="1" aria-pressed="${m.watching.model}">${icon('clock', 18)} ${m.watching.model ? 'Du bevakar alla av modellen (ångra)' : 'Meddela mig om någon av modellen blir ledig'}</button>` : ''}</div>
        <div class="muted small">Priset anges i offerten. En administratör godkänner varje bokning.</div></div>
      ${strip ? strip.html : ''}
      ${mine}
      ${specCard({ code: m.model_code, name: m.model_name, notes: m.notes }, { title: 'Teknisk information', empty: 'Ingen teknisk beskrivning är inlagd ännu. Fråga oss gärna om du undrar något.' })}
      ${m.accessories.length ? html`<div class="row wrap" style="gap:6px"><span class="muted">Tillbehör:</span>${m.accessories.map((x) => html`<span class="badge">${x}</span>`)}</div>` : ''}
      <div class="card stack" style="gap:8px"><div class="row"><h2 class="grow">Kalender</h2><button class="btn text" data-act="togglecal" aria-expanded="false">Visa</button></div>
        <div id="machcal" class="hidden">${periods.length ? html`<ul class="plain-list">${periods.map((p) => html`<li><b>${dShort(p.starts_at)}${p.open ? ' och tills vidare' : ` - ${lastShortDay(p.ends_at)}`}</b> <span class="badge ${p.kind === 'uthyrd' ? 'rental' : 'service'}">${p.kind === 'uthyrd' ? 'Uthyrd' : 'Reserverad' + (p.why ? ' · ' + (WHY[p.why] || '') : '')}</span></li>`)}</ul>` : html`<p class="muted">Inga kommande uthyrningar eller reservationer. Maskinen är ledig att boka.</p>`}
          <p class="muted small">Efter en uthyrning kontrollerar en mekaniker maskinen, och den är reserverad några arbetsdagar innan den är ledig igen.</p></div></div>
      ${termsHelp()}</div>`,
    mount(root) {
      if (strip) strip.mount(root);
      delegate(root, {
        togglecal: (el) => { const box = root.querySelector('#machcal'); const open = box.classList.toggle('hidden') === false; el.textContent = open ? 'Dölj' : 'Visa'; el.setAttribute('aria-expanded', String(open)); },
        watch: async (el) => {
          const any = el.dataset.any === '1'; const on = el.getAttribute('aria-pressed') === 'true';
          try { if (on) await api.customer.unwatch(m.id, any); else await api.customer.watch(m.id, any); toast(on ? 'Bevakningen är avslutad' : 'Du får besked en gång när den blir ledig'); ctx.refresh(); } catch (e) { toast(e.message, { error: true }); }
        },
        ask: (el) => openRequest(ctx, m, el.dataset.kind, info, periods),
      });
    },
  };
}

// the form for a quote or a booking
async function openRequest(ctx, m, kind, info, periods) {
  const { api, user } = ctx; const today = todayStockholm(); const needPhone = !info.phone;
  // the MR C 30: which rotary head or drifter (what is on it today is ticked from the start)
  const rig = m.model_code === DRILL_HOST; const on = rig ? ((m.equipped || []).find((e) => e.model_code === 'ID800' || e.model_code === 'MA5002ID') || {}).model_code || '' : '';
  const drill = { chosen: on ? [on] : [], mount: on, own: false };
  const busy = asBookings(periods); const earliest = nextWorkday(today);
  let len = want ? describeRange(want.start, want.end).days : 7; let open = false; let touched = !!want;
  const first = want || firstFree(busy, { from: earliest, days: len }) || { start: earliest, end: addDays(earliest, len - 1) };
  let r = { start: first.start, end: first.end }; let picker;
  const known = !!String(info.name || '').trim() && !!user.email;           // then the contact details are one line that can be opened
  const phoneField = html`<label class="field grow"><span>Mobilnummer ${needPhone ? '(valfritt)' : '(sparat)'}</span><input type="tel" name="phone" maxlength="20" value="${info.phone || ''}" placeholder="+46 70 123 45 67" autocomplete="tel"></label>`;
  await openDialog({
    body: html`<h2>${kind === 'book' ? 'Boka' : 'Begär offert'}: ${m.number}</h2>
      <p class="muted">${kind === 'book' ? 'Din bokning är preliminär tills vi har godkänt den.' : 'Vi återkommer med pris och villkor.'}</p>
      <form class="stack" style="gap:12px" data-warn>
        <h3 class="form-h">När?</h3>
        <div class="row wrap lens" role="group" aria-label="Hur länge?">${lengthChips(len)}<button type="button" class="chip" data-act="open" aria-pressed="false">Tills vidare</button></div>
        <div id="rp"></div><label class="field hidden" id="startf"><span>Från och med</span><input type="date" name="start_date" value="${r.start}" min="${today}" max="${addDays(today, 730)}"></label>
        <div id="fix" class="muted small" aria-live="polite"></div>
        ${rig ? html`<h3 class="form-h">Rotator eller borrhammare</h3><div id="drillbox">${drillFields(drill, on)}</div>` : ''}
        <h3 class="form-h">Var och till vad?</h3>
        <label class="field"><span>Plats (adress eller ort, valfritt)</span><input type="text" name="location" maxlength="200" autocomplete="street-address"></label>
        <label class="field"><span>Vad ska maskinen användas till? (valfritt)</span><textarea name="details" rows="2" maxlength="${rig ? 1800 : 2000}"></textarea></label>
        <h3 class="form-h">Dina uppgifter</h3>
        ${needPhone ? phoneField : ''}
        <details class="more-opts" id="who" ${known ? '' : 'open'}><summary>${known ? html`Vi svarar till ${info.name}, ${user.email}. Ändra` : 'Vem ska vi svara?'}</summary><div class="stack" style="gap:12px">
        <div class="row wrap" style="gap:12px"><label class="field grow"><span>Namn</span><input type="text" name="name" maxlength="80" value="${info.name || ''}" autocomplete="name" required></label>
          <label class="field grow"><span>Företag (valfritt)</span><input type="text" name="company" maxlength="80" value="${info.company || ''}" autocomplete="organization"></label></div>
        <div class="row wrap" style="gap:12px"><label class="field grow"><span>E-post</span><input type="email" name="email" maxlength="254" value="${user.email || ''}" autocomplete="email" required></label>
          ${needPhone ? '' : phoneField}</div>
        <fieldset class="field" style="border:0;padding:0;margin:0"><span class="muted small">Hur vill du bli kontaktad?</span>
          <div class="row wrap" style="gap:16px"><label class="check"><input type="radio" name="preferred" value="email" checked> E-post</label><label class="check"><input type="radio" name="preferred" value="phone"> Telefon</label></div></fieldset></div></details>
        <label class="check"><input type="checkbox" name="consent" required><span>Jag godkänner att uppgifterna jag lämnat sparas för att behandla förfrågan. Läs mer i <a href="#/villkor" target="_blank" rel="noopener">integritetspolicyn</a>.</span></label>
        <div class="actions"><div id="sumline" class="sumline" aria-live="polite"></div><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">${kind === 'book' ? 'Skicka bokning' : 'Skicka förfrågan'}</button></div></form>`,
    onOpen: (dlg) => {
      const start = dlg.querySelector('[name="start_date"]');
      const sync = () => {
        const days = describeRange(r.start, r.end).days; if (start.value !== r.start) start.value = r.start;
        dlg.querySelectorAll('[data-act="len"]').forEach((b) => b.setAttribute('aria-pressed', String(!open && Number(b.dataset.n) === days)));
        dlg.querySelector('[data-act="open"]').setAttribute('aria-pressed', String(open));
        dlg.querySelector('#rp').classList.toggle('hidden', open); dlg.querySelector('#startf').classList.toggle('hidden', !open);
        // taken those days: say so, and offer the next time it is free
        const last = open ? addDays(r.start, 798) : r.end; const fix = dlg.querySelector('#fix'); const hit = !(picker && picker.picking) && conflicts(r.start, last, busy).length;
        const p = hit ? firstFree(busy, { from: r.start, days: open ? 799 : days }) : null;
        fix.innerHTML = asHtml(hit ? html`Maskinen är upptagen då. ${p ? html`<button type="button" class="chip" data-act="moveto" data-s="${p.start}">${icon('calendar', 16)} Ta ${open ? 'från ' + prettyDate(p.start) : span(p)} i stället</button>` : ''}` : !touched && busy.length ? html`Första lediga tiden är ifylld. Ändra om du vill.` : '');
        dlg.querySelector('#sumline').textContent = `${m.number}, ${open ? `från ${prettyDate(r.start)}, tills vidare` : span(r)}`;
      };
      const place = (s) => { r = { start: s, end: addDays(s, len - 1) }; picker.setRange(r.start, r.end); sync(); };
      picker = createRangePicker({ start: r.start, end: r.end, min: today, events: () => busy, onChange: (x) => { touched = true; r = { start: x.start, end: x.end }; len = describeRange(r.start, r.end).days; sync(); } });
      dlg.querySelector('#rp').appendChild(picker.el);
      start.addEventListener('change', () => { if (start.value >= today && start.value <= start.max) { touched = true; place(start.value); } });      // not while the year is half typed
      const free = (days) => (touched ? null : firstFree(busy, { from: earliest, days }));
      dlg.__len = (n) => { open = false; len = n; place((free(n) || r).start); };
      dlg.__open = () => { open = true; const p = free(799); if (p) r = { ...r, start: p.start }; sync(); };
      dlg.__move = (s) => { touched = true; place(s); };
      // a field that is wrong inside the folded part: unfold it, or the browser could not point at it
      dlg.querySelector('form').addEventListener('invalid', (e) => { const d = e.target.closest('details'); if (d) d.open = true; }, true);
      sync();
      if (rig) wireDrill(dlg.querySelector('#drillbox'), drill);
    },
    on: { len: (el, e, c) => c.dlg.__len(Number(el.dataset.n)), open: (el, e, c) => c.dlg.__open(), moveto: (el, e, c) => c.dlg.__move(el.dataset.s) },
    onSubmit: async (form, c) => {
      const f = { ...formField(form), preferred: form.elements.preferred.value };           // formField would give the last radio button, not the chosen one
      if (open && form.elements.start_date.value !== r.start) { toast('Ange ett startdatum från och med i dag.', { error: true }); return; }
      f.start_date = r.start; f.end_date = open ? '' : r.end; f.rent_type = rentTypeOf(r.start, r.end, open);
      if (f.preferred === 'phone' && !String(f.phone).trim()) { toast('Ange ett mobilnummer om vi ska ringa dig.', { error: true }); return; }
      let details = f.details;
      if (rig) {
        const d = drillChoice(drill);
        if (!d.ok) { toast(d.error, { error: true }); form.querySelector('#drillbox').scrollIntoView({ block: 'center' }); return; }
        details = `${DRILL_PREFIX}${d.text}${details.trim() ? `\n\n${details}` : ''}`;       // the first line is what we read
      }
      // a start on a Sunday, a public holiday or a Saturday: say so and ask - a warning, not a block
      const di = dayInfo(f.start_date);
      if (di.red || di.weekend) {
        const what = di.name ? `${di.name} (helgdag)` : `en ${di.weekdayName}${di.red ? ' (röd dag)' : ''}`;
        if (!(await confirmDialog({ title: 'Röd dag eller helg', text: `${f.start_date} är ${what}. Är du säker på att du vill fortsätta?`, ok: 'Ja, fortsätt', cancel: 'Ändra datum' }))) return;
      }
      try {
        await api.customer.request({ machine_id: m.id, kind, rent_type: f.rent_type, start_date: f.start_date, end_date: f.end_date, location: f.location, details, name: f.name, company: f.company, phone: f.phone, email: f.email, preferred: f.preferred, consent: f.consent });
        c.close(); toast(kind === 'book' ? 'Tack! Vi har tagit emot din bokning och återkommer.' : 'Tack! Vi har tagit emot din förfrågan och återkommer.'); ctx.go('#/bokningar');
      } catch (e) { toast(e.message, { error: true }); }
    },
  });
}

// ---- the calendar: rented and reserved, nothing else -----------------------------------------------------------------------------------------------
async function calendar(ctx) {
  const { api } = ctx;
  if (!cal.anchor) cal.anchor = todayStockholm();
  const today = todayStockholm(); const [y, mo] = cal.anchor.split('-').map(Number); const weeks = monthGrid(y, mo);
  const first = weeks[0][0]; const last = addDays(weeks[weeks.length - 1][6], 1);
  const [machines, periods] = await Promise.all([api.customer.park(), api.customer.calendar(new Date(`${first}T00:00:00`), new Date(`${last}T00:00:00`))]);
  const evs = periods.filter((p) => !cal.machine || p.machine_id === cal.machine);
  const chips = (d) => { const on = evs.filter((p) => eventOnDay(p, d)); return html`${on.slice(0, 3).map((p) => html`<a class="cc-chip ${p.kind}" href="#/m/${encodeURIComponent(p.number)}" title="${p.number}: ${p.kind === 'uthyrd' ? 'Uthyrd' : 'Reserverad' + (p.why ? ' · ' + WHY[p.why] : '')}">${p.number}</a>`)}${on.length > 3 ? html`<span class="muted small">+${on.length - 3}</span>` : ''}`; };
  return {
    title: 'Kalender',
    html: html`<div class="stack"><div class="page-head"><h1 class="grow">Kalender</h1></div>
      <div class="cal-head"><button class="icon-btn" data-act="prev" aria-label="Föregående månad">${icon('prev')}</button><h2 class="grow">${monthName(mo)} ${y}</h2><button class="btn" data-act="today">Idag</button><button class="icon-btn" data-act="next" aria-label="Nästa månad">${icon('next')}</button></div>
      <label class="field" style="max-width:320px"><span>Maskin</span><select data-act-change="machine"><option value="">Alla maskiner</option>${machines.map((m) => html`<option value="${m.id}" ${cal.machine === m.id ? 'selected' : ''}>${m.number} - ${m.model_name}</option>`)}</select></label>
      <div class="cc-month"><div class="cc-dow">${['mån', 'tis', 'ons', 'tor', 'fre', 'lör', 'sön'].map((d) => html`<span>${d}</span>`)}</div>
        ${weeks.map((w) => html`<div class="cc-week">${w.map((d) => html`<div class="cc-day${d === today ? ' today' : ''}${d.slice(5, 7) !== String(mo).padStart(2, '0') ? ' other' : ''}"><span class="n">${Number(d.slice(8))}</span>${chips(d)}</div>`)}</div>`)}</div>
      <div class="row wrap small" style="gap:14px"><span><span class="cc-chip uthyrd">IC325-1</span> Uthyrd</span><span><span class="cc-chip reserverad">IC325-1</span> Reserverad</span><span class="muted">Tomt = ledigt</span></div>
      ${termsHelp()}</div>`,
    mount(root) {
      const move = (n) => { const d = new Date(Date.UTC(y, mo - 1 + n, 1)); cal.anchor = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`; ctx.refresh(); };
      delegate(root, { prev: () => move(-1), next: () => move(1), today: () => { cal.anchor = todayStockholm(); ctx.refresh(); } });
      root.addEventListener('change', (e) => { const el = e.target.closest('[data-act-change="machine"]'); if (el) { cal.machine = el.value; ctx.refresh(); } });
    },
  };
}

// ---- my bookings --------------------------------------------------------------------------------------------------------------------------------
async function bookings(ctx) {
  const { api } = ctx;
  const rows = await api.customer.myRequests();
  const dates = (r) => (r.rent_type === 'tillsvidare' ? `från ${dShort(r.start_date)}, tills vidare` : `${dShort(r.start_date)} - ${dShort(r.end_date)}`);
  const step = (r) => { const i = STAGES.indexOf(r.status); return i < 0 ? '' : html`<div class="steps" aria-label="Steg">${STAGES.slice(0, 7).map((s, n) => html`<span class="${n < i ? 'done' : n === i ? 'now' : ''}">${STAGE_LABEL[s]}</span>`)}</div>`; };
  const card = (r) => html`<div class="card stack" style="gap:8px"><div class="row" style="align-items:flex-start"><div class="grow"><b>${r.machine_number || r.model_name}</b> <span class="muted">${r.model_name}</span><div class="muted small">${r.kind === 'book' ? 'Bokning' : 'Offertförfrågan'} · ${RENT_TYPES[r.rent_type]} · ${dates(r)}</div></div>
      <span class="badge ${['avvisad', 'avbruten'].includes(r.status) ? 'danger' : r.status === 'avslutad' ? '' : 'rental'}">${STAGE_LABEL[r.status]}</span></div>
    ${step(r)}<div>${STAGE_TEXT[r.status] || ''}</div>
    <div class="row wrap" style="gap:8px">${r.machine_number ? html`<a class="btn" href="#/m/${encodeURIComponent(r.machine_number)}">${ACCESS_STAGES.includes(r.status) ? 'Öppna maskinen och manualer' : 'Visa maskinen'}</a>` : ''}
      ${['ny', 'godkand'].includes(r.status) ? html`<button class="btn text danger" data-act="cancel" data-id="${r.id}">Avboka</button>` : ''}</div>
    <div class="muted small">Skickad ${fmtDateTime(r.created_at)}</div></div>`;
  return {
    title: 'Mina bokningar',
    html: html`<div class="stack"><div class="page-head"><h1 class="grow">Mina bokningar</h1>${rows.length ? html`<a class="btn" href="#/">${icon('machine', 18)} Maskinpark</a>` : ''}</div>
      ${rows.length ? html`<div class="stack">${rows.map(card)}</div>` : html`<div class="empty stack" style="align-items:center"><div>Du har inga bokningar eller förfrågningar ännu. Välj en maskin i maskinparken för att begära offert eller boka.</div><a class="btn primary big" href="#/">${icon('machine', 20)} Se maskinparken</a></div>`}</div>`,
    mount(root) {
      delegate(root, { cancel: async (el) => { if (!(await confirmDialog({ title: 'Avboka?', text: 'Förfrågan avbryts. Du kan skicka en ny när som helst.', ok: 'Avboka', cancel: 'Behåll', danger: true }))) return; try { await api.customer.cancelRequest(el.dataset.id); toast('Avbokad'); ctx.refresh(); } catch (e) { toast(e.message, { error: true }); } } });
    },
  };
}

// ---- notices (they fade away: two weeks, or three days after you have seen them) ----------------------------------------------------------------------
async function notices(ctx) {
  const { api } = ctx;
  const rows = await api.customer.notices();
  return {
    title: 'Meddelanden',
    html: html`<div class="stack"><div class="page-head"><h1 class="grow">Meddelanden</h1></div>
      <p class="muted">Besked om dina bokningar och om maskiner du bevakar. De tas bort av sig själva efter en tid.</p>
      ${rows.length ? html`<div class="stack">${rows.map((n) => html`<div class="card row" style="align-items:flex-start;gap:10px${n.read ? '' : ';border-color:var(--primary)'}"><div class="grow"><b>${n.title}</b>${n.body ? html`<div>${n.body}</div>` : ''}<div class="muted small">${fmtDateTime(n.created_at)}</div>
          ${n.link ? html`<a href="${n.link}">Öppna</a>` : ''}</div><button class="icon-btn" data-act="dismiss" data-id="${n.id}" aria-label="Ta bort">${icon('close')}</button></div>`)}</div>` : html`<div class="empty">Inga meddelanden.</div>`}</div>`,
    mount(root) {
      if (rows.some((n) => !n.read)) setTimeout(() => { api.customer.markNoticesRead().then(() => window.dispatchEvent(new Event('mp:notices-changed'))).catch(() => {}); }, 1200);
      delegate(root, { dismiss: async (el) => { try { await api.customer.dismissNotice(el.dataset.id); window.dispatchEvent(new Event('mp:notices-changed')); ctx.refresh(); } catch (e) { toast(e.message, { error: true }); } } });
    },
  };
}

// ---- my account ---------------------------------------------------------------------------------------------------------------------------------
async function account(ctx) {
  const { api } = ctx;
  const i = await api.customer.info();
  return {
    title: 'Konto',
    html: html`<div class="stack" style="max-width:640px"><div class="page-head"><h1 class="grow">Konto</h1>${i.partner ? html`<span class="badge ok">Partner</span>` : ''}</div>
      <form class="card stack" style="gap:12px" id="accform">
        <div class="muted">Inloggad som <b>${i.email}</b></div>
        <h3 class="form-h">Dina uppgifter</h3>
        <label class="field"><span>Namn</span><input type="text" name="name" maxlength="60" value="${i.name}" autocomplete="name"></label>
        <label class="field"><span>Företag</span><input type="text" name="company" maxlength="80" value="${i.company}" autocomplete="organization"></label>
        <label class="field"><span>Mobilnummer (med landskod, t.ex. +46 70 123 45 67)</span><input type="tel" name="phone" maxlength="20" value="${i.phone}" autocomplete="tel"></label>
        <h3 class="form-h">Så vill jag bli kontaktad</h3>
        <label class="check"><input type="checkbox" name="email_optin" ${i.email_optin ? 'checked' : ''}> Skicka besked om mina bokningar och bevakningar till min e-post</label>
        <label class="check"><input type="checkbox" name="sms_optin" ${i.sms_optin ? 'checked' : ''}> Skicka även SMS (kräver mobilnummer)</label>
        <div class="actions"><button class="btn primary" type="submit">Spara</button></div></form>
      <div class="card stack" style="gap:10px"><h2>Ta bort mitt konto</h2>
        <p class="muted">Din information tas bort, men uppgifter om tidigare bokningar finns kvar i systemet av bokföringsskäl, utan ditt namn och dina kontaktuppgifter. Det går inte att ångra.</p>
        <div><button class="btn danger" data-act="delete">Ta bort mitt konto</button></div></div></div>`,
    mount(root) {
      root.querySelector('#accform').addEventListener('submit', async (e) => {
        e.preventDefault(); const f = formField(e.target);
        try { await api.customer.saveInfo({ name: f.name, phone: f.phone, company: f.company, email_optin: f.email_optin, sms_optin: f.sms_optin }); toast('Sparat'); } catch (err) { toast(err.message, { error: true }); }
      });
      delegate(root, {
        delete: async () => {
          const ok = await confirmDialog({ title: 'Ta bort ditt konto?', text: 'Din information tas bort, men uppgifter om tidigare bokningar finns kvar i systemet av bokföringsskäl. Det går inte att ångra.', ok: 'Fortsätt', cancel: 'Avbryt', danger: true });
          if (!ok) return;
          await openDialog({
            body: html`<h2>Bekräfta med lösenord</h2><p class="muted">Skriv ditt lösenord för att ta bort kontot ${i.email} för gott.</p>
              <form class="stack" style="gap:12px"><label class="field"><span>Lösenord</span><input type="password" name="pw" autocomplete="current-password" required autofocus></label>
              <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn danger" type="submit">Ta bort kontot</button></div></form>`,
            onSubmit: async (form, c) => {
              try { await api.customer.deleteAccount(form.elements.pw.value); c.close(); try { sessionStorage.setItem('mp_bye', 'Ditt konto är borttaget'); } catch { /* the app restarts without a word */ } ctx.go('#/'); }
              catch (err) { form.elements.pw.value = ''; toast(err.message || 'Kontot kunde inte tas bort.', { error: true }); }
            },
          });
        },
      });
    },
  };
}

// ---- the assistant: read-only, a few questions a day (användare 5, partner 10). It knows the park's availability, how renting works, and the manuals of the machines you have booked. ----
const chat = [];                                                        // the conversation of this visit (kept while you move around the app)
async function assistant(ctx) {
  const { api } = ctx;
  const [quota, mine] = await Promise.all([api.assistant.customerQuota(), api.customer.myRequests().catch(() => [])]);
  const booked = [...new Set(mine.filter((r) => ACCESS_STAGES.includes(r.status) && r.machine_number).map((r) => r.machine_number))];
  const left = (q) => (q ? Math.max(0, q.limit - q.used) : null);
  const draw = (root, q) => {
    root.querySelector('#cmsgs').innerHTML = asHtml(chat.length ? html`${chat.map((m) => m.role === 'user' ? html`<div class="msg me"><div class="bub">${m.content}</div></div>` : html`<div class="msg"><div class="bub ai">${raw(renderChat(m.content, { machines: [], manuals: m.manuals || [] }))}</div></div>`)}` : html`<div class="empty">Fråga om vilka maskiner som är lediga, hur en bokning går till${booked.length ? ' eller hur dina bokade maskiner används' : ''}.</div>`);
    root.querySelector('#cquota').textContent = q ? `Kvar i dag: ${left(q)} av ${q.limit} frågor` : '';
    const box = root.querySelector('#cmsgs'); box.scrollTop = box.scrollHeight;
  };
  return {
    title: 'Assistent',
    html: html`<div class="stack"><div class="page-head"><h1 class="grow">Assistent</h1><span class="muted small" id="cquota"></span></div>
      <p class="muted">Assistenten svarar på frågor om maskinparken och hur du hyr, och om manualerna för maskiner du har bokat. Den kan inte boka eller ändra något åt dig.</p>
      <div class="card stack" style="gap:10px"><div id="cmsgs" class="chat-scroll" style="max-height:52vh;min-height:140px"></div>
        <form id="cform" class="row" style="gap:8px"><input type="text" name="q" maxlength="500" placeholder="Din fråga" autocomplete="off" required class="grow" aria-label="Din fråga"><button class="btn primary" type="submit">Fråga</button></form></div></div>`,
    mount(root) {
      let q = quota;
      root.querySelector('#cform').addEventListener('submit', async (e) => {
        e.preventDefault(); const form = e.target; const text = form.elements.q.value.trim(); if (!text) return;
        const btn = form.querySelector('button'); btn.disabled = true; form.elements.q.value = '';
        chat.push({ role: 'user', content: text }); draw(root, q);
        try {
          // passages from the manuals of the machines this person has booked (the database only gives their keys to them)
          let passages = ''; let manuals = [];
          if (booked.length) {
            // each booked machine with its own manuals (machine, equipment, documents)
            const groups = [];
            for (const n of booked) { const m = await api.customer.machine(n); if (m) groups.push({ model: m.model_code, gear: (m.equipped || []).map((x) => x.model_code), codes: [m.manual, ...(m.documents || []).map((d) => d.code), ...(m.equipment_manuals || []).map((x) => x.model_code)].filter(Boolean) }); }
            // a question about one of them (or what is on it) reads that one's manuals only; one that names nothing reads all booked
            const items = itemsIn(text, groups.flatMap((g) => [g.model, ...g.gear]).map((code) => ({ code })));
            const about = items.length ? groups.filter((g) => family(items).some((c) => c === g.model || g.codes.includes(c) || g.gear.includes(c))) : groups;
            const codes = new Set(about.flatMap((g) => g.codes));
            const rag = sharedRagStore(api); await rag.load([...codes]);
            const hits = rag.search(text, { model: [...codes], k: 8 }); manuals = [...new Set(hits.map((h) => h.doc.model))];
            passages = buildPassages(hits, { budget: 4200, perPage: 1 }).map((p) => `[${p.model} s.${p.page}] ${p.text}`).join('\n\n');
          }
          const history = chat.slice(-8).map((m) => ({ role: m.role, content: m.content }));
          const out = await api.assistant.customerChat({ messages: history, passages });
          chat.push({ role: 'assistant', content: out.reply, manuals }); if (out.customer) q = out.customer;
        } catch (err) {
          chat.push({ role: 'assistant', content: err.message || 'Assistenten kunde inte svara just nu.' }); if (err.customer) q = err.customer;
        }
        btn.disabled = false; draw(root, q);
      });
      draw(root, q);                        // after the listener: a form without one submits the plain way, which reloads the app
    },
  };
}
