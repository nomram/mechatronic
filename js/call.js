// "Samtal": the video-call window. A mechanic can start a call (and share the link or the six-digit code the call app shows) or join one
// with a code or link. The call itself runs in Near, embedded below; Maskinpark only builds its address and, for a code, asks the small
// connect service which call it belongs to. Nothing about the call (code, link, picture, sound) is stored or logged here - the audit log
// only records THAT a call was started or joined, and whether it was about a machine.
import { html, asHtml } from './util.js';
import { icon, openDialog } from './ui.js';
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
export function openCallWindow({ api, user, machine = null } = {}) {
  const prefs = loadPrefs();
  const s = {
    tab: prefs.tab === 'join' ? 'join' : 'start',
    mode: MODES.some((m) => m.key === prefs.mode) ? prefs.mode : 'guided',
    name: callName(prefs.name || (user && (user.display_name || (user.email || '').split('@')[0])) || ''),
    error: '', typed: '', busy: false, running: null,           // running: { url, title }
  };
  const remember = () => savePrefs({ tab: s.tab, mode: s.mode, name: s.name });
  const audit = (action, details) => { try { if (api && api.audit && user) Promise.resolve(api.audit.clientEvent(action, details)).catch(() => {}); } catch { /* the call must not depend on the log */ } };

  const view = () => {
    if (s.running) {
      return html`<div class="row"><div class="grow"><h2>${s.running.title}</h2>${machine ? html`<div class="muted">Gäller ${machine.number}</div>` : ''}</div>
          <button class="icon-btn" data-act="end" aria-label="Avsluta samtalet och stäng">${icon('close')}</button></div>
        <div class="callstage"><iframe src="${s.running.url}" title="Samtal" allow="${ALLOW}" referrerpolicy="no-referrer"></iframe></div>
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
    onOpen: (dlg) => { paint(dlg); },
  });

  function readName(dlg) { const el = dlg.querySelector('#callname'); if (el) s.name = callName(el.value); }
  function launch(dlg, url, title) { s.running = { url, title }; paint(dlg); }
  function paint(dlg, keepFocus = false) {
    const box = dlg.querySelector('#callbody'); if (!box) return;
    box.innerHTML = asHtml(view());
    dlg.classList.toggle('call-running', !!s.running);
    if (keepFocus) { const i = box.querySelector('input[name="what"]'); if (i) i.focus(); }
  }
}
