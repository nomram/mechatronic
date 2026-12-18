// The mechanic's side of "customers can call": a duty switch ("Ta emot samtal från kunder"), a quiet heartbeat while it is on, and a banner when
// a customer rings. Everything is asked of the server (api.calls) - the first mechanic to press "Svara" gets the call and the machine, the others
// see it disappear. Nothing about the customer is stored here; the audit log only records that someone went on duty or answered.
import { html, asHtml } from './util.js';
import { icon, toast } from './ui.js';
import * as logger from './logger.js';

let ctx = null;                          // { api, getUser, open(incoming) }
let on = false, loaded = false, loadedFor = null;
let lastPing = 0, polling = false, lastPoll = 0;
const declined = new Set();
let shownId = null;

const isStaff = (u) => !!u && u.active && ['mechanic', 'admin'].includes(u.role);
const emit = () => window.dispatchEvent(new CustomEvent('mp:duty-changed', { detail: { on } }));

export function getDuty() { return on; }

export async function setDuty(value) {
  if (!ctx) return on;
  await ctx.api.calls.setDuty(!!value);
  on = !!value; lastPing = Date.now(); if (!on) hideBanner();
  paintDuty(); emit();
  return on;
}

/** wires the watcher; `open(incoming)` opens the call window for an answered call */
export function initCallWatch(c) {
  if (ctx) { ctx = c; return; }
  ctx = c;
  setInterval(tick, 5000);
  window.addEventListener('mp:duty-changed', paintDuty);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick(); });
  setTimeout(tick, 300);
}

function paintDuty() {
  const b = document.querySelector('[data-act="call"]');
  if (b) { b.classList.toggle('on-duty', on); b.setAttribute('aria-label', on ? 'Samtal – du tar emot samtal från kunder' : 'Samtal'); b.title = on ? 'Samtal – du tar emot samtal från kunder' : 'Samtal'; }
}

async function tick() {
  if (!ctx || polling) return;
  // a hidden tab (phone locked, other app in front) asks only every 30 s: less battery, less load on the server when several people are on duty
  if (document.visibilityState === 'hidden' && Date.now() - lastPoll < 30000) return;
  lastPoll = Date.now();
  const u = ctx.getUser();
  if (!isStaff(u)) { if (loadedFor) { loadedFor = null; loaded = false; on = false; hideBanner(); } return; }
  polling = true;
  try {
    if (!loaded || loadedFor !== u.id) { on = await ctx.api.calls.duty(); loaded = true; loadedFor = u.id; lastPing = Date.now(); paintDuty(); emit(); }
    if (!on) { hideBanner(); return; }
    if (Date.now() - lastPing > 45000) { on = await ctx.api.calls.ping(); lastPing = Date.now(); if (!on) { paintDuty(); emit(); return; } }
    paintDuty();
    const list = (await ctx.api.calls.pending()).filter((r) => !declined.has(r.id));
    if (list.length) showBanner(list[0], list.length - 1); else hideBanner();
  } catch (e) { logger.warn('Samtalsbevakning:', e && e.message); }
  finally { polling = false; }
}

function chime() {
  try {
    const A = window.AudioContext || window.webkitAudioContext; if (!A) return;
    const a = new A(); const o = a.createOscillator(); const g = a.createGain();
    o.type = 'sine'; o.frequency.value = 880; g.gain.setValueAtTime(0.0001, a.currentTime); g.gain.exponentialRampToValueAtTime(0.15, a.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.5);
    o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + 0.55); o.onended = () => a.close().catch(() => {});
  } catch { /* no sound is fine */ }
}

function hideBanner() { const b = document.getElementById('incoming'); if (b) b.remove(); shownId = null; }

function showBanner(r, more) {
  // an open modal dialog covers everything outside it (and makes it unclickable), so the banner goes inside the topmost one
  const open = document.querySelectorAll('dialog[open]'); const host = open.length ? open[open.length - 1] : document.body;
  let b = document.getElementById('incoming');
  if (b && b.parentElement !== host) host.prepend(b);
  if (b && shownId === r.id) return;
  if (!b) { b = document.createElement('div'); b.id = 'incoming'; b.className = 'incoming'; b.setAttribute('role', 'alertdialog'); b.setAttribute('aria-label', 'Inkommande samtal'); host.prepend(b); }
  const fresh = shownId !== r.id; shownId = r.id;
  b.innerHTML = asHtml(html`<div class="incoming-text"><b>${icon('phone', 18)} Kund ringer</b>
      <span>Maskin <b>${r.number}</b>${r.machine_name ? ` · ${r.machine_name}` : ''}${r.model_name ? html` · <span class="muted">${r.model_name}</span>` : ''}${more > 0 ? html` · <span class="muted">+${more} till</span>` : ''}</span></div>
    <div class="incoming-actions"><button class="btn primary" data-in="answer">Svara</button><button class="btn" data-in="decline">Avvisa</button></div>`);
  b.querySelector('[data-in="answer"]').onclick = () => answer(r);
  b.querySelector('[data-in="decline"]').onclick = () => { declined.add(r.id); hideBanner(); };
  if (fresh) { chime(); b.querySelector('[data-in="answer"]').focus({ preventScroll: true }); }
}

async function answer(r) {
  hideBanner(); declined.add(r.id);
  try {
    const got = await ctx.api.calls.answer(r.id);
    if (!got || !got.code) throw new Error('Samtalet saknar kod');
    await ctx.open({ code: got.code, machineId: got.machine_id, number: got.number });
  } catch (e) {
    toast((e && e.message) || 'Samtalet kunde inte tas emot.', { error: true });
  }
}
