// Boot, shell (top bar, navigation) and hash router. Pages are loaded on demand and each exports
//   render(ctx) -> html`` | { html, mount(root) }      (async allowed)
// ctx = { api, user, parts (route segments), query, go(hash), refresh(), toast }.
import { searchFleet } from '../modules/fleet-search.js';
import { watchIdle } from './idle-lock.js';
import { claimDevice } from './private-data.js';
import { html, raw, asHtml, delegate, esc, $ } from './util.js';
import { icon, logoMark, toast, openDialog, confirmDialog, closeAllDialogs, dialogsSettled } from './ui.js';
import { looseMachineNumber } from '../modules/machine-number.js';
import { applyLooks, openLookPicker } from './looks.js';
import { applyTheme, watchSystemTheme, setTheme, getTheme, applySize, toggleSize, getSize } from './theme.js';
import { openTour, tourDone } from './tour.js';
import { openWhatsNew, maybeShowWhatsNew } from './whats-new.js';
import { themeToggleHtml, flipTheme } from './theme-toggle.js';
import * as logger from './logger.js';
import { VIEWS, canPreview, validView, viewedUser, viewedApi } from '../modules/view-as.js';
import { createApi } from './api/index.js';
import { config } from './config.js';
import * as navHistory from './nav-history.js';
import { warmApp, warmOnIntent } from './prefetch.js';

logger.installConsoleCapture();
applyTheme();
applySize();
applyLooks();
watchSystemTheme();

const api = await createApi();
window.__mp = { api };          // handy in the browser console while developing; carries no secrets
const app = document.getElementById('app');

// route name -> page module (a fixed table: a URL can never choose which file gets imported)
const PAGE_FILE = { maskiner: 'dashboard', kalender: 'calendar', katalog: 'catalog', skanna: 'scan', loggar: 'logs', assistent: 'assistant', forfragningar: 'requests', meddelanden: 'messages', anteckningar: 'notes', admin: 'admin' };
const STAFF_ROUTES = new Set(Object.keys(PAGE_FILE));
let user = null;
let navToken = 0;
let currentCleanup = null;      // a page's mount() may return a function that stops its timers/listeners/workers
let shownHash = null;           // the address on screen: a redraw of the same page keeps the scroll position and does not fade in again

export const go = (hash) => { dialogsSettled().then(() => { if (location.hash === hash) refresh(); else location.hash = hash; }); };
export const refresh = () => route();

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs = ''] = h.split('?');
  return { parts: path.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } }), query: Object.fromEntries(new URLSearchParams(qs)) };
}

// "Visa sidan som" (modules/view-as.js): an administrator's choice for this tab. It only changes what is drawn, and only ever lowers.
const VIEW_KEY = 'mp_view_as';
const viewAs = () => { try { const v = JSON.parse(sessionStorage.getItem(VIEW_KEY) || 'null'); return v && user && v.id === user.id ? validView(user, v.as) : ''; } catch { return ''; } };
const seen = () => viewedUser(user, viewAs());
const seenApi = () => viewedApi(api, user, viewAs());
const forgetView = () => { try { sessionStorage.removeItem(VIEW_KEY); } catch { /* no storage */ } };
function setViewAs(as) {
  if (!canPreview(user)) return;
  const next = validView(user, as);
  if (next === viewAs()) return;
  try { if (next) sessionStorage.setItem(VIEW_KEY, JSON.stringify({ id: user.id, as: next })); else sessionStorage.removeItem(VIEW_KEY); } catch { toast('Webbläsaren tillåter inte förhandsvisning.', { error: true }); return; }
  api.audit.clientEvent('view.as', { as: next || 'admin' }).catch(() => {});
  go('#/');
}
const isStaff = () => { const u = seen(); return !!u && u.active && ['mechanic', 'admin'].includes(u.role); };
const isAdmin = () => { const u = seen(); return !!u && u.active && u.role === 'admin'; };
// användare / partner: they see the park, a calendar of what is rented or reserved, their own bookings - and nothing of the staff app (the database says no as well)
const isCustomer = () => { const u = seen(); return !!u && u.active && u.role === 'user'; };

/** A tab opened before an update holds old code in memory; one automatic reload (at most one a minute) brings it up to date. */
function reloadOnceIfStale(e, looksStale) {
  if (!looksStale) return false;
  let last = 0; try { last = Number(sessionStorage.getItem('mp_stale_reload') || 0); } catch { /* no storage */ }
  if (Date.now() - last < 60000) return false;
  try { sessionStorage.setItem('mp_stale_reload', String(Date.now())); } catch { /* no storage */ }
  logger.warn('Gammal version i fliken - laddar om en gång:', e && e.message);
  location.reload(); return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// While a page loads (its code, then its data) a thin bar runs at the top, but only if it takes longer than a moment - fast pages never flash it.
let loadingCount = 0, loadingTimer = null;
function loadingStart() { if (++loadingCount === 1) { clearTimeout(loadingTimer); loadingTimer = setTimeout(() => document.body.classList.add('navigating'), 150); } }
function loadingEnd() { if (--loadingCount <= 0) { loadingCount = 0; clearTimeout(loadingTimer); document.body.classList.remove('navigating'); } }
async function route() { loadingStart(); try { await routeInner(); } finally { loadingEnd(); } }

async function routeInner() {
  const token = ++navToken;
  // a dialog never outlives the page it was opened from
  closeAllDialogs();
  if (currentCleanup) { try { currentCleanup(); } catch { /* ignore */ } currentCleanup = null; }
  const arrival = navHistory.arrive();
  const { parts, query } = parseHash();
  const first = parts[0] || '';
  const ctx = { api: seenApi(), user: seen(), parts, query, go, refresh, toast, isStaff: isStaff(), isAdmin: isAdmin(), isCustomer: isCustomer(), isPartner: isCustomer() && !!seen().partner, config, mem: navHistory.memory(), cameBack: arrival.back };

  let page; let shell = 'staff';
  try {
    if (first === 'login') { page = await import('./pages/login.js'); shell = 'bare'; }
    else if (first === 'nodlage') { page = await import('./pages/emergency.js'); shell = 'bare'; }
    else if (isCustomer() && first !== 'q' && first !== 'msg') {
      const CUSTOMER_VIEW = { '': 'park', m: 'machine', kalender: 'calendar', bokningar: 'bookings', notiser: 'notices', konto: 'account', assistent: 'assistant' };
      if (first === 'manual' && parts[1]) page = await import('./pages/manual.js');
      else if (first === 'villkor') page = await import('./pages/terms.js');
      else if (first in CUSTOMER_VIEW && (first !== 'm' || parts[1])) { page = await import('./pages/customer.js'); ctx.view = CUSTOMER_VIEW[first]; }
      else return go('#/');
    }
    else if (first === 'm' && parts[1]) {
      // by machine number: staff only. Customers never get here - their label holds a random token (#/q/<token>)
      if (!isStaff()) { sessionStorage.setItem('mp_return', location.hash); return go('#/login'); }
      page = await import('./pages/machine.js');
    } else if (first === 'q' && parts[1]) {
      // a customer's label. Staff who scan it are taken on to the staff page of that machine.
      if (isStaff()) { const hit = await api.machines.byToken(parts[1]).catch(() => null); if (hit) return go(`#/m/${encodeURIComponent(hit.number)}`); }
      sessionStorage.setItem('mp_return', location.hash); page = await import('./pages/public.js'); ctx.view = 'machine'; shell = 'public';
    } else if (first === '' && !isStaff()) { sessionStorage.removeItem('mp_return'); page = await import('./pages/public.js'); ctx.view = 'landing'; shell = 'public'; }
    else if (first === '' && isStaff()) { page = await import('./pages/dashboard.js'); }
    else if (first === 'manual' && parts[1]) { page = await import('./pages/manual.js'); shell = isStaff() ? 'staff' : 'public'; }
    else if (first === 'villkor') { page = await import('./pages/terms.js'); shell = isStaff() ? 'staff' : 'public'; }
    else if (first === 'msg') { page = await import('./pages/public.js'); ctx.view = 'msg'; shell = 'public'; }
    else if (STAFF_ROUTES.has(first)) {
      if (!isStaff()) { sessionStorage.setItem('mp_return', location.hash); return go('#/login'); }
      if (first === 'admin' && !isAdmin()) { toast('Det här kräver administratörsrättigheter.', { error: true }); return go('#/'); }
      page = await import(`./pages/${PAGE_FILE[first]}.js`);
    } else { page = await import('./pages/public.js'); ctx.view = 'notfound'; shell = 'public'; }
  } catch (e) {
    logger.error('Sidan kunde inte laddas:', e);
    // A tab that was open while a new version was published still holds OLD modules in memory, and the page it now asks for is new: the two do
    // not fit ("does not provide an export named ..."). One automatic reload fixes it; if it happens again a button offers the same.
    if (reloadOnceIfStale(e, e instanceof SyntaxError || /does not provide an export|dynamically imported module|Importing a module script failed|error loading dynamically/i.test(String(e && e.message)))) return;
    app.innerHTML = '<div class="main"><div class="empty stack" style="align-items:center"><div>Sidan kunde inte laddas. Det kan bero på att appen just har uppdaterats.</div><button class="btn primary" id="reload-btn" type="button">Ladda om sidan</button></div></div>';
    const rb = document.getElementById('reload-btn'); if (rb) rb.addEventListener('click', () => location.reload());
    return;
  }

  // what the assistant is told about where the person just was ("den här maskinen")
  try { if (first === 'm' && parts[1]) sessionStorage.setItem('mp_last_machine', parts[1]); if (first !== 'assistent' && first !== 'login') sessionStorage.setItem('mp_prev_page', first || 'maskinerna'); } catch { /* a hint only */ }
  let out;
  try { out = await page.render(ctx); } catch (e) {
    logger.error('Fel när sidan skulle visas:', e);
    // a TypeError / ReferenceError here is typically a tab that still runs the OLD main.js while the page file is the NEW one (it expects something the old one does not give it)
    if (reloadOnceIfStale(e, e instanceof TypeError || e instanceof ReferenceError)) return;
    out = html`<div class="empty">${e && e.code === 'forbidden' ? 'Du har inte behörighet till den här sidan.' : 'Något gick fel när sidan skulle visas.'}</div>`;
  }
  if (token !== navToken) return;           // a newer navigation started while this one was loading

  const moved = location.hash !== shownHash;
  shownHash = location.hash;
  const body = out && out.html !== undefined ? out.html : out;
  // Between two pages of the staff app only the page itself is replaced: the top bar, the menu, the search box and their listeners stay (the
  // phone no longer rebuilds and re-wires the whole screen on every tap). Anything else (login, the public pages, another user) builds it all.
  const shellKey = shell === 'staff' ? `${user && user.id}|${user && seen().role}|${viewAs()}|${api.mode}` : '';
  const keep = shell === 'staff' && shownShell === shellKey && !!app.querySelector('.topbar') && !!app.querySelector('.nav') && !!document.getElementById('page') && !sessionStorage.getItem('mp_welcome');
  let root;
  if (keep) {
    // a NEW #page element (one node, cheap): the pages hang their click handlers on it, and the old element takes all of those with it
    const old = document.getElementById('page'); root = document.createElement('div'); root.id = 'page';
    root.innerHTML = asHtml(body); old.replaceWith(root);
    const links = [...app.querySelectorAll('.nav > a')]; const navNow = navItems();
    links.forEach((a, i) => { const on = i < navNow.length ? navNow[i][3](first) : (a.getAttribute('href') === '#/admin' && first === 'admin'); a.setAttribute('aria-current', on ? 'page' : 'false'); });
  } else {
    if (shell === 'bare') app.innerHTML = asHtml(body);
    else app.innerHTML = shellHtml(shell, asHtml(body), first, !!ctx.wide);
    root = shell === 'bare' ? app : $('#page', app);
    if (shell !== 'bare') wireShell();
  }
  shownShell = shell === 'staff' ? shellKey : '';
  if (shell !== 'bare') arriveAnimation();
  if (shell !== 'bare') refreshMsgBadge();
  if (moved && shell !== 'bare' && root) root.classList.add('enter');
  if (out && typeof out.mount === 'function') { try { const c = out.mount(root, ctx); if (typeof c === 'function') currentCleanup = c; } catch (e) { logger.error('Fel i sidans funktioner:', e); } }
  if (shell !== 'bare') navHistory.retargetBack(root);
  if (moved && !(arrival.back && navHistory.restoreScroll())) window.scrollTo({ top: 0 });
  if (isStaff()) { warmApp(); warmOnIntent(api); }     // the other pages load in idle time, so the next tap is instant; a finger on a machine starts fetching it
  document.title = (out && out.title ? out.title + ' · ' : '') + config.appName;
}

// ---------------------------------------------------------------------------------------------------------------------
const NAV = [
  ['', 'Maskiner', 'machine', (f) => f === '' || f === 'maskiner' || f === 'm'],
  ['#/kalender', 'Kalender', 'calendar', (f) => f === 'kalender'],
  ['#/katalog', 'Delar', 'box', (f) => f === 'katalog'],
  ['#/skanna', 'Skanna', 'camera', (f) => f === 'skanna'],
  ['#/forfragningar', 'Förfrågan', 'inbox', (f) => f === 'forfragningar'],
  ['#/assistent', 'Assistent', 'spark', (f) => f === 'assistent'],
  ['#/loggar', 'Loggar', 'log', (f) => f === 'loggar', 'desk-only'],
];

const CUSTOMER_NAV = [
  ['', 'Maskinpark', 'machine', (f) => f === '' || f === 'm'],
  ['#/kalender', 'Kalender', 'calendar', (f) => f === 'kalender'],
  ['#/bokningar', 'Bokningar', 'checklist', (f) => f === 'bokningar'],
  ['#/notiser', 'Meddelanden', 'inbox', (f) => f === 'notiser'],
  ['#/assistent', 'Assistent', 'spark', (f) => f === 'assistent'],
];
const navItems = () => (isCustomer() ? CUSTOMER_NAV : NAV);

function demoBanner() {
  if (api.mode === 'emergency') return html`<div class="banner err" role="status"><span>${api.label}</span> <button class="btn text" data-act="leave-emergency">Lämna nödläget</button></div>`;
  return api.mode === 'local'
    ? html`<div class="banner demo"><span>${api.label}</span> <button class="btn text" data-act="reset-demo">Återställ demodata</button></div>` : '';
}

function viewBanner() {
  const as = viewAs();
  return as ? html`<div class="banner demo" role="status"><span>Förhandsvisning: så här ser sidan ut för <b>${VIEWS[as].label}</b>. ${as === 'mechanic' ? 'Det du sparar här sparas på riktigt, i ditt namn.' : 'Inget skickas eller sparas.'}</span> <button class="btn text" data-act="view-exit">Tillbaka till min vy</button></div>` : '';
}

// only drawn for an administrator, also while looking at the app as somebody else
function viewRow() {
  return canPreview(user) ? html`<div class="row wrap" style="gap:10px"><span class="muted">${icon('search', 18)} Visa sidan som</span><div class="seg" role="group" aria-label="Visa sidan som">${[['', 'Jag själv'], ...Object.entries(VIEWS).map(([k, v]) => [k, v.label])].map(([k, l]) => html`<button type="button" data-act="viewas" data-k="${k}" aria-pressed="${viewAs() === k}">${l}</button>`)}</div></div>` : '';
}

function topbar() {
  return html`<header class="topbar" role="banner">
    <a class="brand" href="#/">${logoMark(32)}<span class="name">${config.appName}</span></a>
    ${isStaff() ? html`<div class="search"><span class="ico">${icon('search')}</span>
      <input id="gsearch" type="search" placeholder="${matchMedia('(max-width: 520px)').matches ? 'Sök' : 'Sök i maskinparken eller bland delar'}" autocomplete="off" aria-label="Sök"><div id="gsuggest" class="suggest hidden"></div></div>` : html`<div class="grow"></div>`}
    ${isStaff() ? html`<button class="icon-btn call-btn" data-act="call" aria-label="Samtal" title="Samtal">${icon('headset', 22)}</button>` : ''}
    ${isCustomer() ? html`<a class="icon-btn msg-btn" href="#/notiser" aria-label="Meddelanden" title="Meddelanden">${icon('inbox', 22)}<span class="msg-badge hidden" id="msgbadge" aria-hidden="true"></span></a>` : ''}
    ${isStaff() ? html`<a class="icon-btn msg-btn" href="#/meddelanden" aria-label="Meddelanden" title="Meddelanden">${icon('chat', 22)}<span class="msg-badge hidden" id="msgbadge" aria-hidden="true"></span></a>` : ''}
    ${raw(themeToggleHtml())}
    ${user ? html`<button class="icon-btn" data-act="usermenu" aria-label="Konto" title="${user.display_name || user.email}">${icon('user')}</button>`
      : html`<a class="btn" href="#/login">Logga in</a>`}
  </header>`;
}

function shellHtml(shell, body, first, wide) {
  if (shell === 'public') {
    return `${asHtml(topbar())}<div id="offline" class="offline hidden" role="status">Du är offline - det går inte att spara just nu.</div>${asHtml(demoBanner())}${asHtml(viewBanner())}<main class="public-main${wide ? ' wide' : ''}" id="page">${body}<footer class="site-foot"><a href="#/villkor">Villkor och personuppgifter</a></footer></main>`;
  }
  const items = navItems().map(([href, label, ic, on, cls]) => html`<a class="${cls || ''}" href="${href || '#/'}" aria-current="${on(first) ? 'page' : 'false'}">${icon(ic)}<span>${label}</span></a>`);
  const adminLink = isAdmin() ? html`<div class="sep"></div><a href="#/admin" aria-current="${first === 'admin' ? 'page' : 'false'}">${icon('people')}<span>Admin</span></a>` : '';
  return `${asHtml(topbar())}<div id="offline" class="offline hidden" role="status">Du är offline - det går inte att spara just nu.</div><div class="layout"><nav class="nav" aria-label="Huvudmeny">${asHtml(items)}${asHtml(adminLink)}</nav><main class="main" id="page-wrap">${asHtml(demoBanner())}${asHtml(viewBanner())}<div id="page">${body}</div></main></div>`;
}

// ---------------------------------------------------------------------------------------------------------------------
async function showLog() {
  const render = () => `<div class="console" id="logbox" tabindex="0">${logger.getLines().map((l) => `<div class="l-${esc(l.level)}">${esc(l.t.toISOString().slice(11, 23))} ${esc(l.level.toUpperCase().padEnd(5))} ${esc(l.msg)}</div>`).join('') || '<span class="muted">Tomt</span>'}</div>`;
  await openDialog({
    wide: true,
    body: html`<div class="row"><h2 class="grow">Loggkonsol</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      <p class="muted">Allt som händer i appen i den här fliken. Inget lösenord eller token loggas.</p>
      ${raw(render())}
      <div class="actions"><button class="btn text" data-act="clear">Rensa</button><button class="btn primary" data-act="copy">${icon('copy', 18)} Kopiera alla</button></div>`,
    on: {
      copy: async () => { const ok = await logger.copyAll(); toast(ok ? `Kopierade ${logger.getLines().length} rader` : 'Kunde inte kopiera. Markera texten och kopiera manuellt.', { error: !ok }); try { if (ok && isStaff()) await api.audit.clientEvent('log.copied', { lines: logger.getLines().length }); } catch { /* the log is a convenience */ } },
      clear: () => { logger.clearLog(); const b = document.getElementById('logbox'); if (b) b.innerHTML = '<span class="muted">Tomt</span>'; },
    },
    onOpen: (dlg) => { const b = dlg.querySelector('#logbox'); if (b) b.scrollTop = b.scrollHeight; },
  });
}

async function showUserMenu() {
  if (isCustomer()) return showCustomerMenu();
  await openDialog({
    body: html`<div class="row"><div class="grow"><h2>${user.display_name || user.email}</h2><div class="muted">${user.email} · ${seen().role === 'admin' ? 'Administratör' : seen().role === 'mechanic' ? 'Mekaniker' : 'Väntar på godkännande'}</div></div>
      <button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      <div class="stack" style="gap:8px">
        <div class="row wrap" style="gap:10px"><span class="muted">${icon('theme', 18)} Tema</span><div class="seg" role="group" aria-label="Tema">${[['system', 'Systemet'], ['light', 'Ljust'], ['dark', 'Mörkt']].map(([k, l]) => html`<button type="button" data-act="themeset" data-k="${k}" aria-pressed="${getTheme() === k}">${l}</button>`)}</div></div>
        ${viewRow()}
        <a class="btn block" href="#/anteckningar" data-act="notes">${icon('note', 18)} Mina anteckningar</a>
        <a class="btn block" href="#/villkor" data-act="terms">${icon('shield', 18)} Villkor och personuppgifter</a>
        <button class="btn block" data-act="looks">${icon('theme', 18)} Utseende</button>
        <button class="btn block" data-act="size">${icon('edit', 18)} Stor text: ${getSize() === 'large' ? 'på' : 'av'}</button>
        <button class="btn block" data-act="tour">${icon('book', 18)} Visa guiden</button>
        <button class="btn block" data-act="whatsnew">${icon('spark', 18)} Vad är nytt</button>
        ${isAdmin() ? html`<button class="btn block" data-act="exportcsv">${icon('download', 18)} Exportera maskinlistan (CSV)</button>` : ''}
        <button class="btn block" data-act="myphone">${icon('phone', 18)} Notiser och mobilnummer</button>
        <button class="btn block" data-act="changepw">${icon('user', 18)} Byt lösenord</button>
        <button class="btn block" data-act="logpage">${icon('log', 18)} Loggar och granskning</button>
        <button class="btn block" data-act="log">${icon('log', 18)} Loggkonsol</button>
        <button class="btn block danger" data-act="logout">${icon('logout', 18)} Logga ut</button>
      </div>`,
    on: {
      themeset: (el, e, c) => { document.documentElement.classList.add('theme-fade'); setTimeout(() => document.documentElement.classList.remove('theme-fade'), 500); setTheme(el.dataset.k); c.dlg.querySelectorAll('[data-act="themeset"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === getTheme()))); },
      viewas: (el, e, c) => { c.close(); setViewAs(el.dataset.k); },
      log: (el, e, c) => { c.close(); showLog(); },
      logpage: (el, e, c) => { c.close(); go('#/loggar'); },
      notes: (el, e, c) => { c.close(); go('#/anteckningar'); },
      terms: (el, e, c) => { c.close(); go('#/villkor'); },
      looks: (el, e, c) => { c.close(); openLookPicker(); },
      size: (el) => { const v = toggleSize(); el.innerHTML = asHtml(html`${icon('edit', 18)} Stor text: ${v === 'large' ? 'på' : 'av'}`); },
      tour: (el, e, c) => { c.close(); openTour(); },
      whatsnew: (el, e, c) => { c.close(); openWhatsNew({ all: true }); },
      exportcsv: async (el, e, c) => { c.close(); try { await (await import('./fleet-export.js')).exportFleet(api); } catch (err) { toast(err.message || 'Det gick inte att exportera.', { error: true }); } },
      myphone: (el, e, c) => { c.close(); myPhone(); },
      changepw: (el, e, c) => { c.close(); changePassword(); },
      logout: async (el, e, c) => { c.close(); forgetView(); await api.auth.logout(); user = null; go('#/'); },
    },
  });
}

// the customer's menu: account, theme, terms, password, sign out (no staff tools)
async function showCustomerMenu() {
  await openDialog({
    body: html`<div class="row"><div class="grow"><h2>${user.display_name || user.email}</h2><div class="muted">${user.email} · ${seen().partner ? 'Partner' : 'Kund'}</div></div>
      <button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      <div class="stack" style="gap:8px">
        <div class="row wrap" style="gap:10px"><span class="muted">${icon('theme', 18)} Tema</span><div class="seg" role="group" aria-label="Tema">${[['system', 'Systemet'], ['light', 'Ljust'], ['dark', 'Mörkt']].map(([k, l]) => html`<button type="button" data-act="themeset" data-k="${k}" aria-pressed="${getTheme() === k}">${l}</button>`)}</div></div>
        ${viewRow()}
        <a class="btn block" href="#/konto" data-act="account">${icon('user', 18)} Konto och kontaktuppgifter</a>
        <a class="btn block" href="#/villkor" data-act="terms">${icon('shield', 18)} Villkor och personuppgifter</a>
        <button class="btn block" data-act="looks">${icon('theme', 18)} Utseende</button>
        <button class="btn block" data-act="size">${icon('edit', 18)} Stor text: ${getSize() === 'large' ? 'på' : 'av'}</button>
        ${viewAs() ? '' : html`<button class="btn block" data-act="changepw">${icon('user', 18)} Byt lösenord</button>`}
        <button class="btn block danger" data-act="logout">${icon('logout', 18)} Logga ut</button>
      </div>`,
    on: {
      themeset: (el, e, c) => { document.documentElement.classList.add('theme-fade'); setTimeout(() => document.documentElement.classList.remove('theme-fade'), 500); setTheme(el.dataset.k); c.dlg.querySelectorAll('[data-act="themeset"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === getTheme()))); },
      viewas: (el, e, c) => { c.close(); setViewAs(el.dataset.k); },
      account: (el, e, c) => { c.close(); go('#/konto'); },
      terms: (el, e, c) => { c.close(); go('#/villkor'); },
      looks: (el, e, c) => { c.close(); openLookPicker(); },
      size: (el) => { const v = toggleSize(); el.innerHTML = asHtml(html`${icon('edit', 18)} Stor text: ${v === 'large' ? 'på' : 'av'}`); },
      changepw: (el, e, c) => { c.close(); changePassword(); },
      logout: async (el, e, c) => { c.close(); forgetView(); await api.auth.logout(); user = null; go('#/'); },
    },
  });
}

// "Notiser": mail and text messages when a machine changes status (came in, inspection done, rented out, rental over, service), plus the mobile number
// the texts go to (email-to-SMS gateway; the number is only readable by you and admins)
async function myPhone() {
  if (!user || user.role === 'pending') return;
  const [cur, pref] = await Promise.all([api.users.myPhone().catch(() => null), api.users.myNotify().catch(() => null)]);
  const mailOn = pref ? pref.email : user.role === 'admin';        // administrators get mail unless they turned it off
  openDialog({
    body: html`<h2>Notiser</h2><p class="muted">Få besked när en maskin kommit in till mekaniker, är besiktigad, har lämnat för uthyrning eller när hyran är slut. ${user.role === 'admin' ? 'Som administratör får du mejl om alla maskiner om du inte stänger av det. ' : 'Du får besked om maskiner som du ansvarar för eller som saknar ansvarig. '}</p>
      <label class="check"><input type="checkbox" form="nf" name="mail" ${mailOn ? 'checked' : ''}> Mejl till mig vid statusändringar (${user.email || 'din adress'})</label>
      <h3 style="margin-top:8px">Mobilnummer</h3><p class="muted">Används bara för SMS från Maskinpark (t.ex. meddelanden från en administratör). Numret syns bara för dig och administratörer och skrivs aldrig in i granskningsloggen. SMS går via e-post till operatörens gateway: det går inte att svara, och mottagaren ser avsändarens e-postadress.</p>
      <form id="nf" class="stack" style="gap:14px">
        <label class="field"><span>Mobilnummer (t.ex. 070-123 45 67 eller +46 70 123 45 67)</span><input type="tel" name="phone" maxlength="20" autocomplete="tel" value="${cur ? cur.phone : ''}"></label>
        <label class="check"><input type="checkbox" name="optin" ${!cur || cur.sms_optin ? 'checked' : ''}> Skicka SMS till mig (statusändringar och meddelanden från en administratör)</label>
        <div class="actions"><button type="button" class="btn text" data-act="close">Stäng</button><button type="button" class="btn" data-act="mailtest">Testmejl</button><button type="button" class="btn" data-act="smstest">Testa SMS</button><button class="btn primary" type="submit">Spara</button></div></form>`,
    on: { mailtest: async () => { try { await api.mail.testNotifyMail(); toast('Testmejlet är skickat. Kolla inkorgen (och skräppost).'); } catch (e) { toast(e.message || 'Det gick inte att skicka.', { error: true }); } }, smstest: async (el) => { try { const r = await api.mail.smsMe(); toast(r.ok ? 'Testmeddelandet är skickat till operatörens gateway. Det kan ta en minut.' : 'Det gick inte att skicka.', { error: !r.ok }); } catch (err) { toast(err.message, { error: true }); } } },
    onSubmit: async (form, c) => {
      try {
        await api.users.setMyNotify(form.elements.mail.checked);
        await api.users.setMyPhone(form.elements.phone.value, form.elements.optin.checked);
        c.close(); toast('Notiser sparade');
      }
      catch (err) { toast(err.message, { error: true }); }
    },
  });
}

// "Byt lösenord": being logged in is not proof enough (a borrowed or stolen session is logged in too), so the current password is asked for
function changePassword() {
  openDialog({
    body: html`<h2>Byt lösenord</h2><form class="stack" style="gap:14px">
      <label class="field"><span>Nuvarande lösenord</span><input type="password" name="cur" autocomplete="current-password" required autofocus></label>
      <label class="field"><span>Nytt lösenord (minst 12 tecken)</span><input type="password" name="a" autocomplete="new-password" minlength="12" required></label>
      <label class="field"><span>Upprepa lösenordet</span><input type="password" name="b" autocomplete="new-password" minlength="12" required></label>
      <p class="muted" style="margin:0">Glömt det nuvarande? Logga ut och välj "Glömt lösenordet" på inloggningssidan.</p>
      <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Spara</button></div></form>`,
    onSubmit: async (form, c) => {
      const a = form.elements.a.value; const b = form.elements.b.value;
      if (a.length < 12) { toast('Lösenordet måste vara minst 12 tecken.', { error: true }); return; }
      if (a !== b) { toast('Lösenorden är inte lika.', { error: true }); return; }
      try { await api.auth.setPassword(a, form.elements.cur.value); form.reset(); c.close(); toast('Lösenordet är ändrat'); }
      catch (err) { toast(err.message || 'Lösenordet kunde inte sparas.', { error: true }); if (err.code === 'wrongpassword') { form.elements.cur.value = ''; form.elements.cur.focus(); } }
    },
  });
}

// The unread count on the message icon: shown from the last known number at once, asked for again at most every 30 s (and right away when
// something changes: a chat was read or new mail arrived, the tab got focus again).
let unreadMsgs = 0; let unreadAt = 0;
function showUnread() {
  const b = document.getElementById('msgbadge'); if (!b) return;
  b.textContent = unreadMsgs > 9 ? '9+' : String(unreadMsgs); b.classList.toggle('hidden', !unreadMsgs);
  const a = b.closest('a'); if (a) a.setAttribute('aria-label', unreadMsgs ? `Meddelanden, ${unreadMsgs} olästa` : 'Meddelanden');
}
async function refreshMsgBadge(force = false) {
  if (!isStaff() && !isCustomer()) return;
  showUnread();
  if (!force && Date.now() - unreadAt < 30000) return;
  unreadAt = Date.now();
  try { unreadMsgs = isCustomer() ? (await seenApi().customer.notices()).filter((n) => !n.read).length : await api.messages.unread(); showUnread(); } catch { /* the number stays as it was */ }
}
window.addEventListener('mp:refresh', () => { if (!document.querySelector('dialog[open]')) refresh(); });      // something was undone from a toast
window.addEventListener('mp:messages-changed', () => refreshMsgBadge(true));
window.addEventListener('mp:notices-changed', () => refreshMsgBadge(true));

// Customers can ring a mechanic who has switched on "Ta emot samtal från kunder": the watcher (js/call-watch.js) runs for signed-in staff only
async function startCallWatch() {
  const { initCallWatch } = await import('./call-watch.js');
  initCallWatch({ api, getUser: () => user, open: async ({ code, machineId, number }) => { const { openCallWindow } = await import('./call.js'); await openCallWindow({ api, user, machine: { id: machineId, number }, incoming: { code, machineId, number } }); } });
}
window.addEventListener('focus', () => refreshMsgBadge(true));
setInterval(() => { if (document.visibilityState === 'visible') refreshMsgBadge(true); }, 60000);

// Right after a login the app does not just appear: bar, menu and the first cards slide in one after another (css: body.welcome)
function arriveAnimation() {
  let flag = null; try { flag = sessionStorage.getItem('mp_welcome'); sessionStorage.removeItem('mp_welcome'); } catch { /* none */ }
  if (!flag) return;
  document.body.classList.add('welcome');
  setTimeout(() => document.body.classList.remove('welcome'), 1500);
}

let globalsWired = false;
let shownShell = '';          // which kind of screen is on show (see route): '' = none / not reusable
function wireGlobals() {
  if (globalsWired) return;
  globalsWired = true;
  delegate(app, {
    theme: () => flipTheme(),
    usermenu: () => showUserMenu(),
    call: async () => { if (!isStaff()) return; const { openCallWindow } = await import('./call.js'); openCallWindow({ api, user }); },
    'leave-emergency': () => { sessionStorage.removeItem('mp_emergency'); location.hash = '#/login'; location.reload(); },
    'view-exit': () => setViewAs(''),
    'reset-demo': async () => { forgetView(); await api.resetDemo(); sayAfterRestart('Demodata återställd'); toast('Demodata återställd'); user = null; go('#/'); },
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) { const b = document.getElementById('gsuggest'); if (b) b.classList.add('hidden'); } });
}

function wireShell() {
  wireGlobals();
  const input = document.getElementById('gsearch');
  const box = document.getElementById('gsuggest');
  if (!input || !box) return;
  let machines = null;
  const close = () => box.classList.add('hidden');
  input.addEventListener('input', async () => {
    const q = input.value.trim();
    if (!q) return close();
    if (!machines) { try { machines = await api.machines.list(); } catch { machines = []; } }
    const hits = searchFleet(machines, q); const more = hits.length - 8;
    box.innerHTML = asHtml(html`${hits.length ? html`<div class="gs-head">Maskinparken</div>` : html`<div class="gs-head">Ingen maskin heter så</div>`}
      ${hits.slice(0, 8).map((m) => html`<a href="#/m/${encodeURIComponent(m.number)}" data-close>${icon('machine', 20)}<span><b>${m.number}</b> <span class="muted">${[m.model_manufacturer, m.name || m.model_name].filter(Boolean).join(' · ')}</span></span></a>`)}
      ${more > 0 ? html`<div class="gs-head">+ ${more} till - skriv mer</div>` : ''}
      <div class="gs-head">Delar</div>
      <a href="#/katalog?q=${encodeURIComponent(q)}" data-close>${icon('search', 20)}<span>Sök artikel: <b>${q}</b></span></a>`);
    box.classList.remove('hidden');
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && input.value.trim()) {
      close();
      const n = looseMachineNumber(input.value); const found = searchFleet(machines, input.value);
      const hit = (n && (machines || []).find((x) => x.number === n)) || found[0];          // a machine first; the parts catalog when none matches
      go(hit ? `#/m/${encodeURIComponent(hit.number)}` : `#/katalog?q=${encodeURIComponent(input.value.trim())}`);
    }
    if (e.key === 'Escape') close();
  });
  box.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) { close(); input.value = ''; } });
}

// Signing out starts the app afresh. What the last person had in this tab's memory (the assistant conversation, manual texts, lists read a moment
// ago, the log console) goes with the page, so the next one on a shared phone or tablet finds nothing of theirs. The note is said after the restart.
const BYE_KEY = 'mp_bye';
const sayAfterRestart = (text) => { try { sessionStorage.setItem(BYE_KEY, text); } catch { /* then it starts without a word */ } };
function startOver() { setTimeout(() => location.reload(), 200); }      // a moment, so that whoever signed out can first go where it goes

// ---------------------------------------------------------------------------------------------------------------------
async function boot() {
  logger.info(`Startar (${api.mode === 'local' ? 'demoläge' : 'Supabase'})`);
  try { user = await api.auth.init(); } catch (e) { logger.error('Kunde inte läsa inloggningen:', e); user = null; }
  let whose = user ? user.id : '';
  claimDevice(whose);
  api.auth.onChange((u) => {
    user = u;
    claimDevice(u && u.id);
    const left = !!whose && whose !== (u ? u.id : '');
    whose = u ? u.id : '';
    if (left) { sayAfterRestart('Utloggad'); startOver(); }
    const menu = document.querySelector('[data-act="usermenu"]'); if (menu && u) menu.title = u.display_name || u.email;      // a new name shows at once
  });
  const geo = await api.checkCountry();
  if (!geo.allowed) {
    app.innerHTML = '<div class="landing"><div class="box"><h1 style="font-size:28px">Ej tillgänglig</h1><p class="muted">Tjänsten är inte tillgänglig från den här platsen.</p></div></div>';
    logger.warn('Land inte tillåtet:', geo.country);
    return;
  }
  // a shared tablet: signed out after one idle month (js/idle-lock.js); a reload also closes anything left open
  const expired = watchIdle(async () => {
    sessionStorage.setItem('mp_return', location.hash); sessionStorage.setItem('mp_idled', '1');
    try { await api.auth.logout(); } catch (e) { logger.warn('Utloggningen misslyckades:', e && e.message); }
    history.replaceState(null, '', '#/login'); location.reload();
  });
  if (expired) return;
  navHistory.installClicks();
  window.addEventListener('hashchange', route);
  // installable + offline-capable (https or localhost only); a failed registration just means no offline copy
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch((e) => logger.warn('Service worker kunde inte registreras:', e && e.message));
  }
  // connection state: a visible hint instead of mysterious failures (the app keeps working for anything already loaded)
  const syncOnline = () => { const b = document.getElementById('offline'); if (b) b.classList.toggle('hidden', navigator.onLine !== false); };
  window.addEventListener('online', () => { syncOnline(); toast('Du är online igen', { ms: 1800 }); });
  window.addEventListener('offline', () => { syncOnline(); logger.warn('Offline'); });
  new MutationObserver(syncOnline).observe(app, { childList: true });
  // an expired login: say so and go to the login page instead of leaving a half-working screen
  window.addEventListener('mp:session-expired', () => { if (!user) return; user = null; sayAfterRestart('Din inloggning har gått ut. Logga in igen.'); sessionStorage.setItem('mp_return', location.hash); go('#/login'); startOver(); });
  // anything unexpected: one friendly toast (rate limited), the details go to the log console
  let lastErrToast = 0;
  const oops = (ev) => {
    const why = ev && ev.reason;                  // something the server refused, from a button with no handling of its own: say why
    if (why && why.name === 'ApiError' && why.message) { toast(why.message, { error: true, ms: 7000 }); return; }
    if (Date.now() - lastErrToast > 8000) { lastErrToast = Date.now(); toast('Något gick fel. Försök igen - detaljer finns i loggen.', { error: true }); } };
  window.addEventListener('unhandledrejection', oops);
  window.addEventListener('error', oops);
  // unsaved changes: a form marked data-warn that was edited asks before a link takes you away (and the browser asks before closing the tab)
  const dirtyForm = () => document.querySelector('form[data-warn][data-dirty]');
  document.addEventListener('input', (e) => { const f = e.target.closest && e.target.closest('form[data-warn]'); if (f) f.dataset.dirty = '1'; });
  document.addEventListener('submit', (e) => { const f = e.target.closest && e.target.closest('form[data-warn]'); if (f) delete f.dataset.dirty; }, true);
  document.addEventListener('click', async (e) => {
    const a = e.target.closest && e.target.closest('a[href^="#/"]'); if (!a || !dirtyForm()) return;
    e.preventDefault(); e.stopPropagation();
    if (await confirmDialog({ title: 'Lämna utan att spara?', text: 'Du har ändringar som inte är sparade.', ok: 'Lämna sidan', cancel: 'Stanna kvar', danger: true })) { document.querySelectorAll('form[data-warn]').forEach((f) => delete f.dataset.dirty); location.hash = a.getAttribute('href'); }
  }, true);
  window.addEventListener('beforeunload', (e) => { if (dirtyForm()) { e.preventDefault(); e.returnValue = ''; } });
  // Esc = back, on pages that show a back link (so nobody has to scroll up for it); never while typing or with a dialog open
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open], .ctx-menu')) return;
    const t = e.target; if (t && t.matches && t.matches('input, textarea, select, [contenteditable]')) return;
    const b = document.querySelector('main a.back'); if (b) b.click();
  });
  document.addEventListener('keydown', (e) => { if (e.ctrlKey && e.altKey && e.key.toLowerCase() === 'l') showLog(); });
  await route();
  try { const bye = sessionStorage.getItem(BYE_KEY); if (bye) { sessionStorage.removeItem(BYE_KEY); toast(bye); } } catch { /* nothing to say */ }
  startCallWatch().catch((e) => logger.warn('Samtalsbevakningen startade inte:', e && e.message));
  if (isStaff() && !tourDone()) setTimeout(() => { if (!document.querySelector('dialog[open]')) openTour(); }, 800);
  if (isStaff()) setTimeout(() => maybeShowWhatsNew({ tourDone: tourDone() }), 1600);          // an updated version: say so, and what is new
}
window.__mp.showLog = showLog;
boot();
