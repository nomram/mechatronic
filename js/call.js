// "Samtal": the video-call window. A mechanic can start a call (and share the link or the six-digit code the call app shows) or join one
// with a code or link. The call itself runs in Near, embedded below; Maskinpark only builds its address and, for a code, asks the small
// connect service which call it belongs to. Nothing about the call (code, link, picture, sound) is stored or logged here - the audit log
// only records THAT a call was started or joined, and whether it was about a machine.
import { html, asHtml, fmtDate } from './util.js';
import { stateLabel, daysRemainingLabel } from '../modules/availability.js';
import { cleanUrl } from '../modules/sanitize.js';
import { getDuty, setDuty } from './call-watch.js';
import { icon, openDialog, toast } from './ui.js';
import { NEAR_URL, NEAR_CONNECT_URL, MODES, callName, startUrl, joinUrl, parseJoinInput } from '../modules/call-link.js';
import * as logger from './logger.js';

const PREFS_KEY = 'mp_call_prefs';
const loadPrefs = () => { try { const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); return p && typeof p === 'object' ? p : {}; } catch { return {}; } };
const savePrefs = (p) => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* no storage: the choice is just not remembered */ } };

const CODE_ERRORS = { 400: 'Skriv koden med sex siffror.', 404: 'Koden stämmer inte eller har gått ut. Be om en ny.', 429: 'För många försök. Vänta en minut och försök igen.' };

/** asks the connect service which call a six-digit code belongs to (the code works once) */
async function redeemCode(code) {
  let r;
  try { r = await fetch(`${NEAR_CONNECT_URL}/codes/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) }); }
  catch { throw new Error('Kunde inte nå kodtjänsten. Kontrollera uppkopplingen.'); }
  const j = await r.json().catch(() => ({}));
  if (r.ok && j.peer && j.token) return { peer: j.peer, token: j.token };
  throw new Error(CODE_ERRORS[r.status] || 'Kunde inte kontrollera koden. Försök igen.');
}

const ALLOW = 'camera; microphone; display-capture; fullscreen; clipboard-write; web-share; autoplay';

/**
 * Opens the call window. `machine` ({ id, number }) is optional: opened from a machine page, the call is marked as being about it.
 * Resolves when the window is closed; closing it removes the embedded call and so ends it.
 */
export function openCallWindow({ api, user, machine = null, incoming = null } = {}) {
  const prefs = loadPrefs();
  const s = {
    tab: prefs.tab === 'join' ? 'join' : 'start',
    mode: MODES.some((m) => m.key === prefs.mode) ? prefs.mode : 'guided',
    name: callName(prefs.name || (user && (user.display_name || (user.email || '').split('@')[0])) || ''),
    error: '', typed: '', busy: false, running: null,           // running: { url, title }
    info: null, duty: getDuty(),                                // info: what the answering mechanic is shown about the machine that rings
  };
  const remember = () => savePrefs({ tab: s.tab, mode: s.mode, name: s.name });
  const audit = (action, details) => { try { if (api && api.audit && user) Promise.resolve(api.audit.clientEvent(action, details)).catch(() => {}); } catch { /* the call must not depend on the log */ } };

  const view = () => {
    if (s.running) {
      return html`<div class="row"><div class="grow"><h2>${s.running.title}</h2>${machine ? html`<div class="muted">Gäller ${machine.number}</div>` : ''}</div>
          <button class="icon-btn" data-act="end" aria-label="Avsluta samtalet och stäng">${icon('close')}</button></div>
        <div class="callwrap"><div class="callstage"><iframe src="${s.running.url}" title="Samtal" allow="${ALLOW}" referrerpolicy="no-referrer"></iframe></div>${s.info ? infoPanel(s.info) : ''}</div>
        <p class="muted small">Kameran och mikrofonen används bara medan det här fönstret är öppet. Fungerar de inte här kan du prova ett eget fönster.</p>
        <div class="actions"><button class="btn text" data-act="popout">Öppna i eget fönster</button><button class="btn danger" data-act="end">${icon('close', 18)} Avsluta samtalet</button></div>`;
    }
    const mode = MODES.find((m) => m.key === s.mode);
    return html`<div class="row"><div class="grow"><h2>Samtal</h2>${machine ? html`<div class="muted">Gäller maskin ${machine.number}</div>` : ''}</div>
        <button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      <div class="seg" role="group" aria-label="Vad vill du göra?">
        <button type="button" data-act="tab" data-k="start" aria-pressed="${s.tab === 'start'}">Starta samtal</button>
        <button type="button" data-act="tab" data-k="join" aria-pressed="${s.tab === 'join'}">Gå med</button></div>
      ${s.tab === 'start' ? html`
        <div class="stack" style="gap:12px">
          <div class="seg" role="group" aria-label="Samtalstyp">${MODES.map((m) => html`<button type="button" data-act="mode" data-k="${m.key}" aria-pressed="${s.mode === m.key}">${m.label}</button>`)}</div>
          <p class="muted">${mode.hint} När samtalet är klart får du en länk, en QR-kod och en kod på sex siffror att dela med den andra personen.</p>
          <div class="actions"><button class="btn primary" data-act="start" ${s.busy ? 'disabled' : ''}>${icon('phone', 18)} Skapa samtal</button></div>
        </div>` : html`
        <form id="joinform" class="stack" style="gap:12px" autocomplete="off">
          <label class="field"><span>Kod på sex siffror, eller länk</span>
            <input type="text" name="what" inputmode="text" autocapitalize="off" spellcheck="false" maxlength="400" placeholder="482 913" value="${s.typed}" required aria-describedby="joinerr"></label>
          <div class="banner err${s.error ? '' : ' hidden'}" id="joinerr" role="alert">${s.error}</div>
          <div class="actions"><button class="btn primary" type="submit" ${s.busy ? 'disabled' : ''}>${icon('phone', 18)} Gå med</button></div>
        </form>`}
      <details class="callsettings"><summary>Inställningar</summary>
        <div class="stack" style="gap:12px;margin-top:10px">
          <label class="field"><span>Mitt namn i samtalet</span><input type="text" id="callname" maxlength="40" value="${s.name}"></label>
          ${user ? html`<label class="check"><input type="checkbox" id="dutyswitch" ${s.duty ? 'checked' : ''}> <span><b>Ta emot samtal från kunder</b><br><span class="muted small">När du är på visas knappen "Ring en mekaniker" på maskinernas sidor, och du får en signal här i appen när någon ringer. Appen måste vara öppen. Är du ensam på är det du som svarar.</span></span></label>` : ''}
          <p class="muted small">Namnet visas för den andra personen. Kamera och mikrofon väljer du när samtalet börjar. Samtalet är krypterat mellan er. Blockerar ert nät direkta anslutningar går det via en reläserver, som inte kan se innehållet.</p>
        </div></details>`;
  };

  return openDialog({
    wide: true,
    body: html`<div id="callbody" class="stack" style="gap:16px">${view()}</div>`,
    on: {
      tab: (el, e, c) => { s.tab = el.dataset.k === 'join' ? 'join' : 'start'; s.error = ''; remember(); paint(c.dlg, s.tab === 'join'); },
      mode: (el, e, c) => { if (MODES.some((m) => m.key === el.dataset.k)) { s.mode = el.dataset.k; remember(); paint(c.dlg); } },
      start: (el, e, c) => {
        readName(c.dlg); remember();
        launch(c.dlg, startUrl(NEAR_URL, { mode: s.mode, role: 'guide', name: s.name }), 'Samtal – väntar på den andra');
        audit('call.start', { mode: s.mode, machine: !!machine });
      },
      end: (el, e, c) => { s.running = null; c.close(); },        // closing removes the frame, which hangs up
      popout: (el, e, c) => { const url = s.running && s.running.url; s.running = null; c.close(); if (url) window.open(url, '_blank', 'noopener'); },
    },
    onSubmit: async (form, c) => {
      if (form.id !== 'joinform') return;
      readName(c.dlg); remember(); s.error = '';
      s.typed = String(new FormData(form).get('what') || '').slice(0, 400);
      const input = parseJoinInput(s.typed, NEAR_URL);
      if (input.kind === 'bad') { s.error = 'Skriv de sex siffrorna, eller klistra in hela länken.'; paint(c.dlg, true); return; }
      s.busy = true;
      try {
        const invite = input.kind === 'code' ? await redeemCode(input.code) : input;
        launch(c.dlg, joinUrl(NEAR_URL, { peer: invite.peer, token: invite.token, name: s.name }), 'Samtal');
        audit('call.join', { code: input.kind === 'code', machine: !!machine });
      } catch (err) { s.error = (err && err.message) || 'Något gick fel'; logger.warn('Samtal: kunde inte gå med:', s.error); }
      finally { s.busy = false; }
      if (!s.running) paint(c.dlg, true);
    },
    onOpen: (dlg) => {
      paint(dlg);
      const sw = dlg.querySelector('#dutyswitch');
      dlg.addEventListener('change', async (e) => {
        if (!e.target || e.target.id !== 'dutyswitch') return;
        e.target.disabled = true;
        try { s.duty = await setDuty(e.target.checked); } catch (err) { s.duty = getDuty(); toast((err && err.message) || 'Kunde inte ändra.', { error: true }); }
        const box = dlg.querySelector('#dutyswitch'); if (box) { box.checked = s.duty; box.disabled = false; }
      });
      if (incoming) answerIncoming(dlg);
    },
  });

  // a customer rang and this mechanic pressed Svara: the machine is shown beside the call, and the customer's one-time code is used to join it
  async function answerIncoming(dlg) {
    s.tab = 'join'; s.busy = true;
    loadInfo(incoming).then((i) => { s.info = i; if (s.running) paint(dlg); });
    try {
      const invite = await redeemCode(incoming.code);
      launch(dlg, joinUrl(NEAR_URL, { peer: invite.peer, token: invite.token, name: s.name }), 'Samtal från kund');
    } catch (err) { s.error = (err && err.message) || 'Något gick fel'; logger.warn('Samtal: kunde inte svara:', s.error); }
    finally { s.busy = false; }
    if (!s.running) paint(dlg);
  }
  async function loadInfo(inc) {
    const m = await api.machines.get(inc.number).catch(() => null);
    const rec = m ? await api.service.records(m.id).catch(() => []) : [];
    return { number: inc.number, m, records: (rec || []).slice(0, 3) };
  }
  function readName(dlg) { const el = dlg.querySelector('#callname'); if (el) s.name = callName(el.value); }
  function launch(dlg, url, title) { s.running = { url, title }; paint(dlg); }
  function paint(dlg, keepFocus = false) {
    const box = dlg.querySelector('#callbody'); if (!box) return;
    box.innerHTML = asHtml(view());
    dlg.classList.toggle('call-running', !!s.running);
    if (keepFocus) { const i = box.querySelector('input[name="what"]'); if (i) i.focus(); }
  }
}

// What the mechanic who answers sees about the machine that is calling: enough to start helping, never the customer.
function infoPanel(i) {
  const m = i.m;
  if (!m) return html`<aside class="callinfo" aria-label="Om maskinen"><h3>${i.number}</h3><p class="muted">Maskinens uppgifter kunde inte hämtas.</p></aside>`;
  const a = m.availability; const manual = cleanUrl(m.model && m.model.manual_url);
  const row = (k, v) => (v ? html`<div class="ci"><span>${k}</span><b>${v}</b></div>` : '');
  return html`<aside class="callinfo" aria-label="Om maskinen">
    <h3>${m.number}</h3>
    <div class="muted">${m.model ? `${m.model.manufacturer ? m.model.manufacturer + ' · ' : ''}${m.model.name}` : m.model_code}</div>
    ${m.name ? html`<div>${m.name}</div>` : ''}
    ${a ? html`<div class="state ${a.state}" style="margin:8px 0"><span class="dot"></span>${stateLabel(a)}${a.state !== 'ledig' && a.days_remaining ? html` · ${daysRemainingLabel(a.days_remaining)}` : ''}</div>` : ''}
    ${row('Serienummer', m.serial)}${row('Ordernummer', m.order_number)}${row('Plats', m.location_text)}${row('Ansvarig', m.assigned_name)}
    ${m.notes ? html`<div class="ci"><span>Anteckningar</span><b class="pre">${m.notes}</b></div>` : ''}
    ${i.records.length ? html`<h4>Senaste service</h4><ul class="plain">${i.records.map((r) => html`<li><b>${r.task}</b><br><span class="muted small">${fmtDate(r.done_at)}${r.done_by_name ? ' · ' + r.done_by_name : ''}</span></li>`)}</ul>` : html`<p class="muted small">Ingen service är registrerad än.</p>`}
    <div class="row wrap" style="margin-top:10px"><a class="btn small" href="#/m/${encodeURIComponent(m.number)}" target="_blank" rel="noopener">Öppna maskinen</a>${manual ? html`<a class="btn small" href="${manual}" target="_blank" rel="noopener noreferrer">Manual</a>` : ''}</div>
  </aside>`;
}
