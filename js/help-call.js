// The customer's side of "Ring en mekaniker": opened from the public machine page. It makes a help request for the machine on the label,
// shows the call app waiting (embedded, quiet), hands the app's one-time six-digit code to the server so the mechanic who answers can join,
// and tells the customer in plain words what is happening. Nothing is kept here; closing the window cancels the request and ends the call.
import { html, asHtml } from './util.js';
import { icon, openDialog } from './ui.js';
import { NEAR_URL, helpUrl, nearMessage, nearBase } from '../modules/call-link.js';
import * as logger from './logger.js';

const ALLOW = 'camera; microphone; display-capture; fullscreen; clipboard-write; web-share; autoplay';
const REQUEST_ERRORS = {
  unavailable: 'Ingen mekaniker kan svara just nu.',
  locked: 'Det är många samtal just nu. Försök igen om en stund.',
};

/** `contact` ({ name, phone }) is shown if nobody can answer; `machine` ({ number }) only labels the window */
export function openHelpCall({ api, token, machine, contact = {} }) {
  const s = { phase: 'asking', id: null, url: null, name: '', error: '', code: false };    // phase: asking | waiting | answered | connected | over | failed
  let timer = null, dlgRef = null, frameWin = null, done = false;
  const nearOrigin = (() => { try { return new URL(nearBase(NEAR_URL)).origin; } catch { return ''; } })();

  const text = () => ({
    asking: ['Ringer upp …', 'Vi söker en mekaniker. Behåll den här sidan öppen.'],
    waiting: ['Väntar på en mekaniker …', 'Behåll den här sidan öppen. Du hör av dig i samma ögonblick någon svarar.'],
    answered: [`${s.name || 'En mekaniker'} har svarat`, 'Följ stegen i rutan nedan för att ansluta med kamera och ljud.'],
    connected: ['Du är kopplad', 'Visa med kameran det du behöver hjälp med. Avsluta samtalet när ni är klara.'],
    over: ['Samtalet är avslutat', 'Tack! Du kan stänga fönstret.'],
    failed: [s.error || 'Det gick inte att ringa', 'Ring eller skriv till oss istället.'],
  })[s.phase];

  const view = () => {
    const [title, detail] = text();
    const phone = contact && contact.phone;
    return html`<div class="row"><div class="grow"><h2>${title}</h2><div class="muted">Gäller maskin ${machine.number}</div></div>
        <button class="icon-btn" data-act="hangup" aria-label="Avbryt och stäng">${icon('close')}</button></div>
      <p role="status" aria-live="polite">${detail}</p>
      ${s.url && s.phase !== 'failed' && s.phase !== 'over' ? html`<div class="callstage helpstage"><iframe src="${s.url}" title="Samtal med mekaniker" allow="${ALLOW}" referrerpolicy="no-referrer"></iframe></div>` : ''}
      ${s.phase === 'failed' || s.phase === 'over' ? html`<div class="row wrap">${phone ? html`<a class="btn primary" href="tel:${String(phone).replace(/[^\d+]/g, '')}" data-native="1">${icon('phone', 18)} Ring ${contact.name || ''} ${phone}</a>` : ''}<button class="btn" data-act="hangup">Stäng</button></div>` : html`<div class="actions"><button class="btn danger" data-act="hangup">${s.phase === 'connected' ? 'Avsluta samtalet' : 'Avbryt'}</button></div>`}`;
  };
  const paint = () => {
    const box = dlgRef && dlgRef.querySelector('#helpbody'); if (!box) return;
    const keep = box.querySelector('iframe');
    if (keep && s.url && s.phase !== 'failed' && s.phase !== 'over') {          // keep the running frame: re-rendering it would hang up
      const [title, detail] = text();
      box.querySelector('h2').textContent = title; const p = box.querySelector('p[role="status"]'); if (p) p.textContent = detail;
      const stop = box.querySelector('.actions .btn'); if (stop) stop.textContent = s.phase === 'connected' ? 'Avsluta samtalet' : 'Avbryt';
      return;
    }
    box.innerHTML = asHtml(view());
  };

  const onMessage = (e) => {
    if (e.origin !== nearOrigin || !frameWin || e.source !== frameWin) return;
    const m = nearMessage(e.data); if (!m) return;
    if (m.type === 'code' && !s.code) {
      s.code = true;
      api.public.attachHelpCode(s.id, m.code).then((ok) => { if (!ok) fail('Samtalet gick inte att förbereda. Försök igen.'); else if (s.phase === 'asking') { s.phase = 'waiting'; paint(); } })
        .catch((err) => fail((err && err.message) || 'Samtalet gick inte att förbereda.'));
    } else if (m.type === 'state' && m.state === 'connected') { s.phase = 'connected'; stopPolling(); paint(); }
    else if (m.type === 'state' && m.state === 'ended' && (s.phase === 'connected' || s.phase === 'answered')) { s.phase = 'over'; paint(); }
  };
  function fail(msg) { if (done) return; s.phase = 'failed'; s.error = msg; stopPolling(); paint(); }
  function stopPolling() { if (timer) { clearInterval(timer); timer = null; } }
  async function poll() {
    if (!s.id || done) return;
    try {
      const st = await api.public.helpStatus(s.id); if (!st || done) return;
      if (st.status === 'answered') { s.name = st.name || ''; if (s.phase !== 'connected') { s.phase = 'answered'; paint(); } }
      else if (st.status === 'missed') fail('Ingen mekaniker hann svara');
      else if (st.status === 'cancelled') { s.phase = 'over'; stopPolling(); paint(); }
    } catch (e) { logger.warn('Samtal: kunde inte läsa status:', e && e.message); }
  }

  const closed = openDialog({
    wide: true,
    body: html`<div id="helpbody" class="stack" style="gap:16px">${view()}</div>`,
    on: { hangup: (el, e, c) => c.close() },
    onOpen: async (dlg) => {
      dlgRef = dlg;
      window.addEventListener('message', onMessage);
      try {
        s.id = await api.public.requestHelp(token);
        s.url = helpUrl(NEAR_URL, { parent: location.origin, name: 'Kund' });
        paint();
        frameWin = dlg.querySelector('iframe') && dlg.querySelector('iframe').contentWindow;
        timer = setInterval(poll, 3000);
      } catch (err) { fail(REQUEST_ERRORS[err && err.code] || (err && err.message) || 'Det gick inte att ringa just nu.'); }
    },
  });
  return Promise.resolve(closed).finally(() => {
    done = true; stopPolling(); window.removeEventListener('message', onMessage);
    if (s.id && s.phase !== 'answered' && s.phase !== 'connected' && s.phase !== 'over') api.public.cancelHelp(s.id).catch(() => {});
  });
}
