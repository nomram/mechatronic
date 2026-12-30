// Förfrågningar (staff): the quote and booking requests that customers send, and the steps of a booking
// (godkänd > kontroll klar > skickad > uthyrd > återlämnad > på kontroll > klar). Every step is a tick by a person; the customer is told at the right ones.
import { html, delegate, fmtDateTime } from '../util.js';
import { icon, confirmDialog, openDialog, toast } from '../ui.js';
import { STAGE_LABEL, NEXT_STAGES, RENT_TYPES } from '../../modules/customer-state.js';
import { shortDay, buildEventRange } from '../../modules/calendar-range.js';
import { addDays } from '../../modules/holidays-se.js';
import { takenBy } from '../../modules/booking-extras.js';

// the button text for moving a request to a step
const DO = {
  godkand: 'Godkänn', avvisad: 'Avvisa', kontroll_klar: 'Kontroll klar', skickad: 'Skickad (har lämnat verkstaden)', uthyrd: 'Uthyrd (hos kunden)',
  aterlamnad: 'Återlämnad', pa_kontroll: 'Kontroll pågår', avslutad: 'Kontrollerad - tillbaka i parken', avbruten: 'Avbryt',
};
const PRIMARY = new Set(['godkand', 'kontroll_klar', 'skickad', 'uthyrd', 'aterlamnad', 'avslutad']);
const WHY = { bokad: 'Bokad', transport: 'Transport', kontroll: 'Kontroll', service: 'Service' };
const d = (iso) => shortDay(iso);
let showAll = false;

export async function render(ctx) {
  const { api } = ctx;
  const [rows, park] = await Promise.all([api.requests.list(showAll), api.customer.park()]);
  const inCheck = park.filter((m) => m.state.state === 'reserverad' && m.state.why === 'kontroll');
  const same = (r) => park.filter((m) => m.model_code === r.model_code);
  // what is booked in the days of the new requests, so the machine that is suggested is free then
  const periodOf = (r) => { try { return buildEventRange({ startDate: r.start_date, endDate: r.rent_type === 'tillsvidare' ? addDays(r.start_date, 798) : r.end_date, allDay: true }); } catch { return null; } };
  const wanted = ctx.isAdmin ? rows.filter((r) => r.status === 'ny').map(periodOf).filter(Boolean) : [];
  const booked = wanted.length ? await api.events.list({ from: wanted.map((p) => p.starts_at).sort()[0], to: wanted.map((p) => p.ends_at).sort().pop() }).catch(() => null) : null;
  const choose = (r) => {
    const p = periodOf(r); const list = same(r).map((m) => ({ m, free: p && booked ? !takenBy(booked, m.id, p.starts_at, p.ends_at).length : null }));
    const asked = list.find((x) => x.m.id === r.machine_id); const pick = asked && asked.free !== false ? asked : list.find((x) => x.free) || asked || list[0];
    const note = !pick ? '' : pick.free === false ? 'Ingen maskin av modellen är ledig de dagarna.' : asked && pick !== asked ? `${asked.m.number} är upptagen de dagarna. ${pick.m.number} är ledig och därför vald.` : '';
    return html`<label class="field" style="max-width:360px"><span>Maskin</span><select data-machine>${list.map((x) => html`<option value="${x.m.id}" ${x === pick ? 'selected' : ''}>${x.m.number}${x.free === null ? '' : x.free ? ' (ledig de dagarna)' : ' (upptagen de dagarna)'}</option>`)}</select></label>${note ? html`<div class="muted small">${note}</div>` : ''}`;
  };
  const nextFor = (r) => (NEXT_STAGES[r.status] || []).filter((s) => s !== 'godkand' || ctx.isAdmin);      // approving is the administrator's (set_booking_stage)
  const dates = (r) => (r.rent_type === 'tillsvidare' ? `från ${d(r.start_date)}, tills vidare` : `${d(r.start_date)} - ${d(r.end_date)}`);
  const card = (r) => html`<div class="card stack" style="gap:8px" data-id="${r.id}">
    <div class="row" style="align-items:flex-start"><div class="grow"><b>${r.kind === 'book' ? 'Bokning' : 'Offertförfrågan'}</b> · ${r.model_name} ${r.partner ? html`<span class="badge ok">Partner</span>` : ''}
      <div class="muted small">${RENT_TYPES[r.rent_type]} · ${dates(r)} · inkom ${fmtDateTime(r.created_at)}</div></div>
      <span class="badge ${['avvisad', 'avbruten'].includes(r.status) ? 'danger' : r.status === 'ny' ? 'service' : r.status === 'avslutad' ? '' : 'rental'}">${STAGE_LABEL[r.status]}</span></div>
    <div class="row wrap req-contact"><span>${icon('user', 16)} ${r.contact_name || '(inget namn)'}${r.company ? ` · ${r.company}` : ''}</span>
      ${r.contact_phone ? html`<a class="chip-link" href="tel:${r.contact_phone.replace(/[^+\d]/g, '')}">${icon('phone', 16)} ${r.contact_phone}</a>` : ''}
      ${r.contact_email ? html`<a class="chip-link" href="mailto:${r.contact_email}">${icon('mail', 16)} ${r.contact_email}</a>` : ''}
      <span class="muted">Vill bli kontaktad via ${r.preferred === 'phone' ? 'telefon' : 'e-post'}</span></div>
    ${r.location ? html`<div>${icon('pin', 16)} ${r.location}</div>` : ''}
    ${r.details ? html`<div style="white-space:pre-wrap">${r.details}</div>` : ''}
    ${r.status === 'ny' && ctx.isAdmin ? choose(r)
      : r.machine_number ? html`<div class="muted">Maskin: <a href="#/m/${encodeURIComponent(r.machine_number)}"><b>${r.machine_number}</b></a></div>` : ''}
    ${r.staff_note ? html`<div class="muted small">Anteckning: ${r.staff_note}</div>` : ''}
    ${r.status === 'ny' && !ctx.isAdmin ? html`<div class="muted small">Väntar på att en administratör godkänner.</div>` : ''}
    <div class="row wrap req-actions">${nextFor(r).map((s) => html`<button class="btn ${PRIMARY.has(s) ? 'primary' : 'text'}${s === 'avvisad' || s === 'avbruten' ? ' danger' : ''}" data-act="stage" data-id="${r.id}" data-stage="${s}">${DO[s]}</button>`)}
      <button class="btn text" data-act="note" data-id="${r.id}">Anteckning</button></div></div>`;
  return {
    title: 'Förfrågningar',
    html: html`<div class="stack"><div class="page-head"><h1 class="grow">Förfrågningar</h1>
        <label class="check"><input type="checkbox" data-act-change="all" ${showAll ? 'checked' : ''}> Visa avslutade</label></div>
      <p class="muted">Kunder (och partners) skickar förfrågningar härifrån. ${ctx.isAdmin ? 'Godkänn en bokning så blir maskinen reserverad' : 'När en administratör godkänt en bokning blir maskinen reserverad'} och kunden får besked. Bocka sedan av stegen i tur och ordning - kunden får besked vid <b>godkänd</b>, <b>skickad</b> och när maskinen är <b>tillbaka i parken</b>.</p>
      ${rows.length ? html`<div class="stack">${rows.map(card)}</div>` : html`<div class="empty">Inga öppna förfrågningar.</div>`}
      <h2>Maskiner som kontrolleras efter uthyrning</h2>
      ${inCheck.length ? html`<div class="stack">${inCheck.map((m) => html`<div class="card row wrap" style="gap:10px;align-items:center"><div class="grow"><b>${m.number}</b> <span class="muted">${m.model_name}</span>
          <div class="muted small">Reserverad för kontroll${m.state.until ? ` till ${d(m.state.until)}` : ''}. Kunderna ser "Reserverad · ${WHY.kontroll}".</div></div>
          <button class="btn primary" data-act="release" data-id="${m.id}">Kontrollerad - tillbaka i parken</button>
          <button class="btn" data-act="buffer" data-id="${m.id}" data-n="${m.number}">Ändra dagar</button></div>`)}</div>` : html`<p class="muted">Ingen maskin väntar på kontroll just nu.</p>`}</div>`,
    mount(root) {
      const run = async (fn, ok) => { try { await fn(); if (ok) toast(ok); ctx.refresh(); } catch (e) { toast(e.message, { error: true }); } };
      root.addEventListener('change', (e) => { const el = e.target.closest('[data-act-change="all"]'); if (el) { showAll = el.checked; ctx.refresh(); } });
      delegate(root, {
        stage: async (el) => {
          const r = rows.find((x) => x.id === el.dataset.id); const stage = el.dataset.stage;
          const machine = stage === 'godkand' ? el.closest('.card').querySelector('[data-machine]').value : null;
          const text = {
            godkand: 'Maskinen reserveras åt kunden och kunden får besked om att bokningen är godkänd. Kunden får då också se manualerna.',
            skickad: 'Kunden får besked om att maskinen är skickad.', avvisad: 'Kunden får besked om att vi inte kan erbjuda bokningen.', avbruten: 'Bokningen avbryts och kalenderposten tas bort.',
            aterlamnad: 'Kundens tillgång till manualer upphör och maskinen visas som reserverad för kontroll.',
            avslutad: 'Maskinen visas som ledig igen, och kunden och de som bevakar maskinen får besked.',
          }[stage];
          if (text && !(await confirmDialog({ title: `${DO[stage]}?`, text, ok: 'Ja', cancel: 'Avbryt', danger: stage === 'avvisad' || stage === 'avbruten' }))) return;
          run(() => api.requests.setStage(r.id, stage, machine, ''), `${STAGE_LABEL[stage]}`);
        },
        note: async (el) => {
          const r = rows.find((x) => x.id === el.dataset.id);
          await openDialog({ body: html`<h2>Anteckning</h2><p class="muted">Syns bara för personalen.</p><form class="stack" style="gap:12px"><textarea name="n" rows="4" maxlength="1000">${r.staff_note || ''}</textarea><div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Spara</button></div></form>`,
            onSubmit: async (form, c) => { try { await api.requests.setStage(r.id, r.status, null, form.elements.n.value); c.close(); ctx.refresh(); } catch (e) { toast(e.message, { error: true }); } } });
        },
        release: async (el) => { if (!(await confirmDialog({ title: 'Kontrollerad?', text: 'Maskinen visas som ledig för kunderna direkt, och de som bevakar den får besked.', ok: 'Ja, tillbaka i parken' }))) return; run(() => api.requests.release(el.dataset.id), 'Maskinen är tillbaka i parken'); },
        buffer: async (el) => {
          await openDialog({ body: html`<h2>Kontrolldagar för ${el.dataset.n}</h2><p class="muted">Antal arbetsdagar maskinen är reserverad efter en uthyrning. Tomt = den vanliga inställningen (under Admin, Inställningar).</p><form class="stack" style="gap:12px"><label class="field"><span>Arbetsdagar</span><input type="number" name="d" min="0" max="30"></label><div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Spara</button></div></form>`,
            onSubmit: async (form, c) => { try { await api.requests.setBuffer(el.dataset.id, form.elements.d.value === '' ? null : Number(form.elements.d.value)); c.close(); toast('Sparat'); ctx.refresh(); } catch (e) { toast(e.message, { error: true }); } } });
        },
      });
    },
  };
}
