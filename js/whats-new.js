// "Maskinpark är uppdaterad": shown once per person and device when the app they open is newer than the one they last saw, with what is new.
// The text is the same for everybody (modules/changelog.js). Reopen it from the account menu ("Vad är nytt").
import { html } from './util.js';
import { openDialog, icon } from './ui.js';
import { CHANGELOG, APP_VERSION, unseen } from '../modules/changelog.js';

const KEY = 'mp_seen_version';
const seen = () => { try { return localStorage.getItem(KEY) || ''; } catch { return APP_VERSION; } };       // no storage: never nag
const mark = () => { try { localStorage.setItem(KEY, APP_VERSION); } catch { /* private mode: it may show again */ } };
export const hasNews = () => seen() !== APP_VERSION;

const dayText = (id) => { const d = new Date(`${id.slice(0, 10)}T12:00:00`); return Number.isNaN(d.getTime()) ? id : d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'long', year: 'numeric' }); };

/** the dialog; `all` = the whole list (from the menu), else only what this person has not seen */
export async function openWhatsNew({ all = false } = {}) {
  const entries = all ? CHANGELOG.slice(0, 8) : unseen(seen());
  if (!entries.length) return;
  await openDialog({
    wide: true,
    body: html`<div class="stack whatsnew">
      <div class="row"><h2 class="grow">${icon('spark', 22)} ${all ? 'Vad är nytt' : 'Maskinpark är uppdaterad'}</h2><button class="icon-btn" data-act="ok" aria-label="Stäng">${icon('close')}</button></div>
      ${all ? '' : html`<p class="muted">Du använder nu den senaste versionen. Det här är nytt:</p>`}
      ${entries.map((e) => html`<section><h3>${e.title} <span class="muted small">${dayText(e.id)}</span></h3><ul>${e.items.map((i) => html`<li>${i}</li>`)}</ul></section>`)}
      <div class="row" style="justify-content:flex-end"><button class="btn primary" data-act="ok">Okej</button></div></div>`,
    on: { ok: (el, e, c) => c.close() },
  });
  mark();
}

/** after login: a person who has seen the guide and not this version gets the notice; a brand new person (guide not shown yet) just starts on the newest */
export function maybeShowWhatsNew({ tourDone }) {
  if (!hasNews()) return;
  if (!tourDone) { mark(); return; }
  if (document.querySelector('dialog[open]')) return;                  // not on top of something they are doing: next time
  openWhatsNew();
}
