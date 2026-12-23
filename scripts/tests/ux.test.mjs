// Usability checks that need no browser: the UI source is scanned for dead buttons, unknown icons and links to nowhere, and the demo
// backend (same interface as the real one) is driven through the flows a non-technical user relies on.
//   Run: node --test scripts/tests/ux.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const uiFiles = ['js/main.js', 'js/ui.js', 'js/tour.js', 'js/machine-gallery.js', 'js/manual-upload.js', ...fs.readdirSync(path.join(root, 'js/pages')).map((f) => `js/pages/${f}`)];

// --- static checks -------------------------------------------------------------------------------------------------------------
test('every button with data-act has a handler in the same file', () => {
  const missing = [];
  for (const f of uiFiles) {
    const src = read(f);
    const acts = new Set([...src.matchAll(/data-act="([a-z0-9-]+)"/gi)].map((m) => m[1]));
    for (const a of acts) {
      if (a === 'close') continue;                                                          // handled by every dialog
      const key = a.replace(/[-]/g, '\\-');
      const handler = new RegExp(`(^|[\\s,{(])(${key}|'${key}'|"${key}")\\s*[:(]`, 'm');
      const camel = a.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (!handler.test(src) && !new RegExp(`(^|[\\s,{(])${camel}\\s*[:(]`, 'm').test(src)) missing.push(`${f}: data-act="${a}"`);
    }
  }
  assert.deepEqual(missing, [], 'buttons without a handler:\n' + missing.join('\n'));
});

test('every icon used exists', () => {
  const ui = read('js/ui.js');
  const block = ui.slice(ui.indexOf('const P = {'), ui.indexOf('export const icon'));
  const known = new Set([...block.matchAll(/^\s+([a-z0-9]+):/gm)].map((m) => m[1]));
  const bad = [];
  for (const f of uiFiles) for (const m of read(f).matchAll(/icon\('([a-z0-9]+)'/g)) if (!known.has(m[1])) bad.push(`${f}: ${m[1]}`);
  assert.deepEqual(bad, []);
});

test('icon-only buttons have an accessible name', () => {
  const bad = [];
  for (const f of uiFiles) for (const m of read(f).matchAll(/<button[^>]*class="[^"]*icon-btn[^"]*"[^>]*>/g)) if (!/aria-label=|title=/.test(m[0])) bad.push(`${f}: ${m[0].slice(0, 80)}`);
  assert.deepEqual(bad, []);
});

test('links point at routes that exist', () => {
  const main = read('js/main.js');
  const routes = new Set([...main.matchAll(/'([a-z]+)':\s*['"`]/g)].map((m) => m[1]));
  const firstSegments = new Set(['', 'login', 'nodlage', 'm', 'q', 'maskiner', 'kalender', 'katalog', 'skanna', 'assistent', 'loggar', 'admin', 'manual', 'anteckningar', 'meddelanden', 'villkor', 'forfragningar', 'bokningar', 'notiser', 'konto']);
  const bad = [];
  for (const f of uiFiles) for (const m of read(f).matchAll(/href="#\/([a-z]*)/g)) if (!firstSegments.has(m[1]) && !routes.has(m[1])) bad.push(`${f}: #/${m[1]}`);
  assert.deepEqual(bad, []);
});

test('the offline shell lists every script the app imports', () => {
  const sw = read('sw.js');
  const missing = [];
  for (const f of fs.readdirSync(path.join(root, 'js'))) if (f.endsWith('.js') && !sw.includes(`'js/${f}'`)) missing.push(`js/${f}`);
  assert.deepEqual(missing, []);
});

test('forms that can lose work are guarded, and dialogs offer a way out', () => {
  assert.match(read('js/pages/machine.js'), /id="mf"[^>]*data-warn/);
  const ui = read('js/ui.js');
  assert.match(ui, /Escape/);                                                                 // Esc closes dialogs and menus
  assert.match(read('js/main.js'), /Escape[\s\S]{0,300}main a\.back/);                        // Esc = back
});

// --- the demo backend, as a user would use it ----------------------------------------------------------------------------------
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.sessionStorage = { ...globalThis.localStorage, getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = globalThis.window || globalThis;
const { createLocalApi } = await import('../../js/api/local.js');
const jpeg = (n = 1) => `data:image/jpeg;base64,/9j/${'A'.repeat(40 + n)}`;

async function loggedIn(role = 'admin') {
  store.clear();
  const api = createLocalApi();
  await api.auth.init();
  await api.auth.login({ email: role === 'admin' ? 'admin@demo.local' : 'mekaniker@demo.local', password: 'demo', remember: false });
  return api;
}

test('a picture that was removed by mistake can be put back (undo)', async () => {
  const api = await loggedIn();
  const m = (await api.machines.list({}))[0];
  const before = (await api.machines.images(m.id)).length;
  await api.machines.addImage(m.id, { photo: jpeg(1), thumb: jpeg(1) });
  await api.machines.addImage(m.id, { photo: jpeg(2), thumb: jpeg(2) });
  const list = await api.machines.images(m.id);
  const gone = list[list.length - 1];
  const full = await api.machines.image(gone.id);
  await api.machines.removeImage(gone.id);
  assert.equal((await api.machines.images(m.id)).length, before + 1);
  await api.machines.addImage(m.id, { photo: full.photo, thumb: gone.thumb });               // what the Ångra button does
  assert.equal((await api.machines.images(m.id)).length, before + 2);
});

test('at most five pictures, and a sixth is refused with a readable message', async () => {
  const api = await loggedIn();
  const m = (await api.machines.list({}))[0];
  for (let i = (await api.machines.images(m.id)).length; i < 5; i++) await api.machines.addImage(m.id, { photo: jpeg(i), thumb: jpeg(i) });
  await assert.rejects(() => api.machines.addImage(m.id, { photo: jpeg(9), thumb: jpeg(9) }), (e) => /\S/.test(e.message) && !/undefined|\[object/.test(e.message));
});

test('a mobile number: wrong ones are refused in Swedish, good ones saved and removable', async () => {
  const api = await loggedIn('mechanic');
  await assert.rejects(() => api.users.setMyPhone('abc', true), /telefonnummer/);
  await api.users.setMyPhone('070-123 45 67', true);
  assert.equal((await api.users.myPhone()).phone, '070-123 45 67');
  await api.users.setMyPhone('', false);
  assert.equal(await api.users.myPhone(), null);
});

test('extra documents: only admins add them, staff see them, removing hides them', async () => {
  const admin = await loggedIn('admin');
  await admin.documents.set({ code: 'IC325-SPARE', model: 'IC325', title: 'Reservdelslista', key: 'A'.repeat(43), path: 'manuals/IC325-SPARE', isPublic: false, position: 1 });
  assert.equal((await admin.documents.list('IC325')).length, 1);
  await assert.rejects(() => admin.documents.set({ code: 'IC325', model: 'IC325', title: 'x', key: 'A'.repeat(43), path: 'manuals/X' }), /modell/);
  await assert.rejects(() => admin.documents.set({ code: 'IC325-NEW', model: 'IC325', title: 'x', path: 'manuals/IC325-NEW' }), /nyckel/i);
  await admin.documents.archive('IC325-SPARE');
  assert.equal((await admin.documents.list('IC325')).length, 0);
  const mech = await loggedIn('mechanic');
  await assert.rejects(() => mech.documents.set({ code: 'IC325-X', model: 'IC325', title: 'x', key: 'A'.repeat(43), path: 'manuals/IC325-X' }));
});

test('the public page never shows a private document', async () => {
  const api = await loggedIn('admin');
  await api.documents.set({ code: 'IC325-PRIV', model: 'IC325', title: 'Intern', key: 'A'.repeat(43), path: 'manuals/IC325-PRIV', isPublic: false, position: 1 });
  await api.documents.set({ code: 'IC325-PUB', model: 'IC325', title: 'Öppen', key: 'A'.repeat(43), path: 'manuals/IC325-PUB', isPublic: true, position: 2 });
  const m = (await api.machines.list({})).find((x) => x.model_code === 'IC325');
  const detail = await api.machines.get(m.number);
  const page = await api.public.machine(detail.public_token);
  assert.deepEqual(page.documents, [{ code: 'IC325-PUB', title: 'Öppen' }]);
});

test('a booking can be made with the kind already chosen (Hyr ut / Service buttons)', async () => {
  const api = await loggedIn('mechanic');
  const m = (await api.machines.list({}))[0];
  const start = new Date(Date.now() + 40 * 86400000); const end = new Date(start.getTime() + 2 * 86400000);
  const ev = await api.events.create({ machine_id: m.id, kind: 'rental', title: 'Test', starts_at: start.toISOString(), ends_at: end.toISOString(), all_day: false });
  assert.equal(ev.kind, 'rental');
});

// --- regressions found by clicking through the app on a phone ------------------------------------------------------------------
test('every model that claims a photo has the file, and the site build ships the folder', () => {
  const util = read('js/util.js');
  const codes = [...util.match(/PHOTO_CODES = new Map\(\[([^\]]*)\]/)[1].matchAll(/'([A-Z0-9-]+)'/g)].map((m) => m[1]);
  assert.ok(codes.length >= 4);
  for (const c of codes) assert.ok(fs.existsSync(path.join(root, 'img/models', `${c}.webp`)), `img/models/${c}.webp`);
  assert.match(read('scripts/build-site.mjs'), /INCLUDE = \[[^\]]*'img'/);
});

test('phone layout: long buttons wrap, role dropdown and picture cross are big enough to use', () => {
  const css = read('css/app.css');
  assert.match(css, /\.btn\.big \{[^}]*white-space: normal/);                                   // "Maskin inkommen - starta besiktning" ran off the screen in large text
  assert.match(css, /\.t select \{[^}]*min-width: 1\d\dpx/);                                    // the role dropdown was 27px wide
  assert.match(css, /\.gal-x \{ width: 36px/);                                                  // touch size
});

test('large text is a whole-page zoom that is switched on at start-up', () => {
  assert.match(read('css/app.css'), /html\[data-size="large"\] body \{ zoom/);
  assert.match(read('js/main.js'), /applySize\(\);/);
});

test('on a phone the user table becomes cards and the admin tabs show they scroll', () => {
  const css = read('css/app.css');
  assert.match(css, /\.t-cards thead \{ display: none/);
  assert.match(css, /\.tabs \{[^}]*mask-image/);
  const admin = read('js/pages/admin.js');
  assert.match(admin, /class="t t-cards"/);
  assert.match(admin, /data-l="Roll"/);
});

test('a page that cannot load after an app update reloads itself once and otherwise offers a button', () => {
  const main = read('js/main.js');
  assert.match(main, /does not provide an export/);
  assert.match(main, /mp_stale_reload/);
  assert.match(main, /id="reload-btn"/);
});

test('the Betongåkuten logo is the page icon and the files exist', () => {
  const idx = read('index.html');
  for (const f of ['img/brand/favicon.svg', 'img/brand/favicon.ico', 'img/brand/apple-touch-icon.png']) { assert.ok(idx.includes(f), f); assert.ok(fs.existsSync(path.join(root, f)), f + ' missing'); }
  assert.doesNotMatch(idx, /rel="icon" href="data:image/);
});

test('the map only talks to OpenStreetMap, and the policy allows exactly that', () => {
  const idx = read('index.html'); const csp = idx.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /img-src [^;]*https:\/\/tile\.openstreetmap\.org/);
  assert.match(csp, /connect-src [^;]*https:\/\/nominatim\.openstreetmap\.org/);
  const map = read('js/osm-map.js');
  assert.match(map, /referrerPolicy = 'origin'/);                        // OSM asks for the site, never the page or hash
  assert.match(map, /openstreetmap\.org\/copyright/);                    // attribution
  assert.doesNotMatch(read('js/pages/machine.js').split('mount(root)')[0], /createMap\(/);   // nothing is fetched until the button is pressed
});

test('where a machine is: text and point are saved through the machine update in both backends', () => {
  for (const f of ['js/api/supabase.js', 'js/api/local.js']) { const s = read(f); assert.match(s, /location_text: 200/); assert.match(s, /cleanPoint/); }
  assert.match(read('supabase/schema.sql'), /grant update \([^)]*location_text, lat, lng\) on public\.machines/);
});

test('back goes back: history numbers, scroll, view state, tabs replace the entry', () => {
  const nav = read('js/nav-history.js'); const main = read('js/main.js');
  assert.match(nav, /scrollRestoration = 'manual'/); assert.match(nav, /history\.back\(\)/); assert.match(nav, /location\.replace/);
  assert.match(main, /navHistory\.arrive\(\)/); assert.match(main, /navHistory\.restoreScroll\(\)/); assert.match(main, /navHistory\.retargetBack/);
  assert.match(read('js/pages/dashboard.js'), /ctx\.mem \|\|/); assert.match(read('js/pages/catalog.js'), /ctx\.mem \|\|/);   // pages cope with an old main.js that gives no memory
  assert.match(main, /reloadOnceIfStale\(e, e instanceof TypeError/);
});

test('preloading is idle-time, skipped on data saver and warms the manual from the machine page', () => {
  const p = read('js/prefetch.js');
  assert.match(p, /requestIdleCallback/); assert.match(p, /saveData/);
  assert.match(read('js/pages/machine.js'), /warmManual\(api, m\.model_code\)/);
  assert.match(read('js/pages/login.js'), /warmApp\(\)/);
  assert.match(p, /warmOnIntent/); assert.match(read('js/main.js'), /warmOnIntent\(api\)/);
});

test('the first page loads small pictures (a thumb for every photo and still), the big ones only where a picture is shown large; only the chosen backend is downloaded', () => {
  const util = read('js/util.js');
  const codes = [...util.match(/PHOTO_CODES = new Map\(\[([^\]]*)\]/)[1].matchAll(/'([A-Z0-9-]+)'/g)].map((m) => m[1]);
  for (const c of codes) { assert.ok(fs.existsSync(path.join(root, 'img/models/thumb', `${c}.webp`)), `thumb/${c}.webp`); assert.ok(fs.statSync(path.join(root, 'img/models/thumb', `${c}.webp`)).size < 15000, `thumb ${c} is small`); }
  for (const f of fs.readdirSync(path.join(root, 'img/models/3d'))) assert.ok(fs.existsSync(path.join(root, 'img/models/thumb', '3d-' + f)), 'thumb of still ' + f);
  assert.match(util, /cardPhoto\(v, !wide && Number\(size\) <= 120\)/);
  const idx = read('js/api/index.js'); assert.doesNotMatch(idx, /^import .*(local|supabase)\.js/m); assert.match(idx, /await import\('\.\/local\.js'\)/); assert.match(idx, /import\('\.\/supabase\.js'\)/);
  assert.match(read('index.html'), /rel="modulepreload" href="js\/api\/supabase\.js"/);
});

test('the login wait animation respects reduced motion and the week view defaults to 07-19', () => {
  const css = read('css/app.css');
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.lw-arc/);
  assert.match(css, /\.login-wait\.ok \.lw-check/); assert.match(css, /body\.welcome \.topbar/);        // approved check mark, and the arrival after it
  const cal = read('js/pages/calendar.js');
  assert.match(cal, /H0 = fullDay \? 0 : 7/); assert.match(cal, /H1 = fullDay \? 24 : 19/);
});

test('the checklist: sticky next button, Enter signs and moves on, arrows move without signing', () => {
  const m = read('js/pages/machine.js'); const css = read('css/app.css');
  assert.match(css, /\.cl-bar \{ position: sticky; bottom: 12px/);
  assert.match(css, /@media \(max-width: 860px\) \{ \.cl-bar \{ bottom: calc\(72px/);               // above the phone's bottom menu
  assert.match(m, /e\.key === 'Enter'/); assert.match(m, /ArrowDown/); assert.match(m, /ArrowUp/); assert.match(m, /ArrowLeft/); assert.match(m, /ArrowRight/);
  assert.match(m, /document\.removeEventListener\('keydown', onKey\)/);                           // no leaked listener when the page is left
  assert.match(m, /input:not\(\.note\)/);                                                          // typing in other fields is never hijacked
});

test('a link from Supabase\'s own mail (invitation) is sent on to the password page, normal routes are left alone', async () => {
  const vm = await import('node:vm');
  const src = read('js/auth-landing.js');
  const run = (hash) => { const calls = []; vm.runInNewContext(src, { location: { hash, replace: (u) => calls.push(u) } }); return calls; };
  assert.deepEqual(run('#access_token=abc&refresh_token=def&type=invite'), ['reset.html#access_token=abc&refresh_token=def&type=invite']);
  assert.deepEqual(run('#error=access_denied&error_code=otp_expired&error_description=x'), ['reset.html#error=access_denied&error_code=otp_expired&error_description=x']);
  for (const h of ['', '#', '#/', '#/m/IC325-1', '#/katalog?q=access_token=1']) assert.deepEqual(run(h), [], h);
  assert.match(read('index.html'), /<script src="js\/auth-landing\.js"><\/script>/);
  assert.match(read('sw.js'), /'js\/auth-landing\.js'/);
  assert.match(read('js/reset.js'), /Välkommen! Välj ditt lösenord/);
});

test('new accounts: invited or confirmed users start as mechanics, never admins (schema)', () => {
  const sql = read('supabase/schema.sql');
  const fn = sql.slice(sql.indexOf('create or replace function public.handle_new_user'), sql.indexOf('create trigger on_auth_user_created'));
  assert.match(fn, /new\.invited_at is not null or new\.email_confirmed_at is not null then r := 'mechanic'/);
  assert.doesNotMatch(fn, /'admin'/);
});

test('notifications: preferences dialog, nudge after changes, function, schedule', () => {
  const main = read('js/main.js'); const sup = read('js/api/supabase.js'); const fn = read('supabase/functions/status-notify/index.ts');
  assert.match(main, /name="mail"/); assert.match(main, /setMyNotify/); assert.match(main, /data-act="mailtest"/); assert.match(main, /Notiser och mobilnummer/);
  assert.equal((sup.match(/nudge\(\);/g) || []).length, 11);       // inspection: start, pause/resume, cancel, complete; calendar: create, update, cancel; customers: request, cancel request, booking step, release
  assert.match(sup, /status-notify/);
  for (const imp of fn.matchAll(/from '(\.\.\/_shared\/[^']+)'/g)) assert.ok(fs.existsSync(path.join(root, 'supabase/functions/status-notify', imp[1])), imp[1]);
  assert.match(read('supabase/config.toml'), /\[functions\.status-notify\]\s+verify_jwt = false/);
  assert.match(read('.github/workflows/status-tick.yml'), /cron: '\*\/10 \* \* \* \*'/);
  assert.doesNotMatch(read('.github/workflows/status-tick.yml'), /secrets\./);                       // the schedule needs no secret
  assert.match(fn, /claim_status_tick/); assert.match(fn, /First sight|first sight/i);                // one round at a time; the first look sends nothing
});

test('login: the check mark, the welcome by first name and the arrival animation', () => {
  const l = read('js/pages/login.js'); const m = read('js/main.js');
  assert.match(l, /lw-check/); assert.match(l, /Välkommen, \$\{name\}!/); assert.match(l, /mp_welcome/); assert.match(l, /classList\.add\('leaving'\)/);
  assert.match(m, /function arriveAnimation/); assert.match(m, /classList\.add\('welcome'\)/); assert.match(m, /logoMark\(32\)/);
  assert.match(read('js/ui.js'), /export const logoMark/);
});

test('bookings: visible edit and remove, drag in the picker, holiday switches that can be switched off, green last step', () => {
  const mp = read('js/pages/machine.js'); const rp = read('js/range-picker.js'); const ed = read('js/pages/event-dialog.js'); const css = read('css/app.css');
  assert.match(mp, /data-act="evdel"/); assert.match(mp, /aria-label="Ändra bokningen"/); assert.match(mp, /rentalDays\(/);
  assert.match(ed, /Ta bort bokningen/);
  assert.match(rp, /pointerdown/); assert.match(rp, /pointerup/); assert.match(rp, /justDragged/);
  assert.match(rp, /weekendFrom/); assert.match(rp, /rp-count/); assert.match(rp, /mp_count_holidays/);
  assert.match(mp, /lastStep\(selIdx\) \? 'ok' : 'primary'/); assert.match(css, /\.btn\.ok \{ background: var\(--ok\)/);
});

test('messages: page, badge in the header, API in both backends, offline shell, live SQL file', () => {
  const m = read('js/main.js'); const p = read('js/pages/messages.js'); const sw = read('sw.js');
  assert.match(m, /meddelanden: 'messages'/); assert.match(m, /id="msgbadge"/); assert.match(m, /mp:messages-changed/);
  for (const f of ['js/api/supabase.js', 'js/api/local.js']) { const a = read(f); for (const fn of ['people', 'list', 'send', 'markRead', 'unread', 'createChat', 'react', 'thumbs', 'photo', 'adminPhoto']) assert.match(a, new RegExp(`async ${fn}[(]`), `${f} ${fn}`); }
  assert.match(sw, /js\/pages\/messages\.js/); assert.match(sw, /modules\/messages-view\.js/);
  assert.match(p, /clearInterval\(timer\)/); assert.match(p, /visibilitychange/);                    // the polling stops when the page is left, and pauses while hidden
  assert.ok(fs.existsSync(path.join(root, 'supabase/live-messages.sql')));
  assert.match(read('supabase/live-messages.sql'), /create policy in_conversation/);
});

test('no empty screen while the app loads: a "Laddar Maskinpark" splash from the first byte and after the login box has lifted away', () => {
  assert.match(read('index.html'), /<div id="app"><div class="boot-splash"[^>]*>[\s\S]*Laddar Maskinpark/);
  const login = read('js/pages/login.js');
  assert.match(login, /box\.classList\.add\('leaving'\); showSplash\(\)/);          // the splash is up as the box leaves, before the next page is fetched
  assert.match(login, /if \(splash\) splash\.remove\(\)/);                          // and goes away if the app never arrives
  assert.match(read('css/app.css'), /\.boot-splash \{[^}]*position: fixed/);
});

test('the loading screen moves: its background is drawn by a script that runs before the app and stops with the screen', () => {
  assert.match(read('index.html'), /class="boot-mark">[\s\S]*<script src="js\/splash\.js"><\/script>/);
  assert.match(read('js/pages/login.js'), /window\.__mpSplash\(splash\)/);
  const splash = read('js/splash.js');
  assert.match(splash, /if \(!canvas\.isConnected\) return;/);
  assert.match(splash, /prefers-reduced-motion/);
  assert.match(read('sw.js'), /'js\/splash\.js'/);
});

// --- messages v2 in the demo backend: names, group chats, pictures (removed after 90 days), reactions, the administrators' overview ------------------
const loginAs = async (api, email) => { await api.auth.logout(); await api.auth.login({ email, password: 'demo', remember: false }); };
const MJPG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD';

test('demo messages: a group chat, a picture, reactions - only members can read, write or react', async () => {
  const api = await loggedIn('admin');
  const people = await api.messages.people();
  const idOf = (n) => people.find((p) => p.name === n).id;
  const [mech, kim] = [idOf('Demo Mekaniker'), idOf('Kim Mekaniker')];
  await assert.rejects(() => api.messages.createChat('Två', [mech]), /2 till 19/);
  const chat = await api.messages.createChat('  Bygget 2  ', [mech, kim]);
  const mid = await api.messages.send(null, '', null, { chat, photo: MJPG, thumb: MJPG });                   // a picture alone is fine
  await assert.rejects(() => api.messages.send(null, '', null, { chat }), /1 till 2000/);                      // no text and no picture is not
  await assert.rejects(() => api.messages.send(null, 'x', null, { chat, photo: 'data:image/png;base64,AAAA', thumb: MJPG }), /JPEG/);
  const l = await api.messages.list();
  assert.ok(l.chats.some((c) => c.id === chat && c.name === 'Bygget 2')); assert.equal(l.members.filter((m) => m.chat_id === chat).length, 3);
  assert.ok(l.messages.find((m) => m.id === mid).image);
  assert.equal(await api.messages.react(mid, '👍'), true); assert.equal(await api.messages.react(mid, '❤️'), true);
  assert.equal((await api.messages.list()).reactions.length, 2);
  assert.equal(await api.messages.react(mid, '👍'), false, 'a second tap takes it away');
  await assert.rejects(() => api.messages.react(mid, '💩'), /reaktionen/);
  await loginAs(api, 'mekaniker@demo.local');
  assert.equal((await api.messages.list()).messages.some((m) => m.id === mid), true);
  assert.equal((await api.messages.thumbs([mid]))[0].thumb, MJPG);
  await assert.rejects(() => api.messages.list({ all: true }), /administratör/);                                 // not for mechanics
  await assert.rejects(() => api.messages.adminPhoto(mid), /administratör/);
  // somebody who is not in the chat reads nothing of it
  await loginAs(api, 'admin@demo.local');
  await api.users.invite({ email: 'ny@demo.local', display_name: 'Ny Person', role: 'mechanic' });
  const outsider = (await api.users.list()).find((u) => u.email === 'ny@demo.local');
  assert.ok(outsider);
  await loginAs(api, 'ny@demo.local');
  const seen = await api.messages.list();
  assert.ok(!seen.messages.some((m) => m.id === mid || m.chat_id === chat), 'a non-member sees nothing of the group'); assert.ok(!seen.chats.some((c) => c.id === chat));
  await assert.rejects(() => api.messages.send(null, 'hej', null, { chat }), /inte med/);
  await assert.rejects(() => api.messages.react(mid, '👍'), /behörighet/);
  assert.deepEqual(await api.messages.thumbs([mid]), [], 'nor of its pictures'); assert.equal(await api.messages.photo(mid), null);
});

test('demo messages: the administrators\' overview is read only and leaves a trace in the audit log; nobody else gets it', async () => {
  const api = await loggedIn('admin');
  const plain = await api.messages.list();
  assert.ok(!plain.messages.some((m) => m.body.includes('port 2')), 'by default an administrator sees only their own chats');
  const all = await api.messages.list({ all: true });
  const foreign = all.messages.filter((m) => m.foreign);
  assert.ok(foreign.some((m) => m.body.includes('port 2')), 'the colleagues\' private chat shows up in the overview');
  const entries = (await api.audit.list(50)).filter((a) => a.action === 'message.admin_overview');
  assert.equal(entries.length, 1); assert.ok(entries[0].details.messages >= 1); assert.ok(!JSON.stringify(entries[0].details).includes('port 2'), 'never the text');
  await api.messages.list({ all: true });
  assert.equal((await api.audit.list(50)).filter((a) => a.action === 'message.admin_overview').length, 1, 'once per ten minutes of reading');
  await assert.rejects(() => api.messages.react(foreign[0].id, '👍'), /behörighet/);                              // read only
  await assert.rejects(() => api.messages.thumbs([foreign[0].id]).then((r) => { if (r.length) throw new Error('visible'); throw new Error('nothing to see'); }), /nothing to see/);
});

test('demo messages: pictures are removed after 90 days, the message text stays and says the picture is gone', async () => {
  const api = await loggedIn('admin');
  const people = await api.messages.people(); const mech = people.find((p) => p.name === 'Demo Mekaniker').id;
  const id = await api.messages.send(mech, 'Se här', null, { photo: MJPG, thumb: MJPG });
  const fresh = await api.messages.send(mech, 'Ny bild', null, { photo: MJPG, thumb: MJPG });
  const raw = JSON.parse(store.get('mp_local_v1')); raw.msgImages[id].created_at = new Date(Date.now() - 91 * 86400000).toISOString(); store.set('mp_local_v1', JSON.stringify(raw));
  const api2 = createLocalApi(); await api2.auth.init(); await loginAs(api2, 'admin@demo.local');
  const l = await api2.messages.list();
  const old = l.messages.find((m) => m.id === id);
  assert.equal(old.body, 'Se här'); assert.equal(old.image, true); assert.ok(old.image_removed_at, 'marked as removed');
  assert.equal(await api2.messages.photo(id).then((r) => r.photo), null);
  assert.ok((await api2.messages.photo(fresh)).photo, 'a young picture stays');
  assert.equal((await api2.audit.list(100)).filter((a) => a.action === 'message.images_purged').length, 1);
});

test('messages v2: the terms page, the contact address that is not in the source, the basket icon, new tables in the backup', () => {
  const terms = read('js/pages/terms.js'); const main = read('js/main.js');
  assert.match(main, /first === 'villkor'/); assert.match(read('js/pages/login.js'), /href="#\/villkor"/); assert.match(read('js/pages/messages.js'), /href="#\/villkor"/);
  assert.match(terms, /johnny \[snabel-a\] betongakuten/); assert.match(terms, /String\.fromCharCode\(64\)/); assert.match(terms, /mailto:/);
  for (const f of ['js/pages/terms.js', 'js/main.js', 'index.html', 'js/pages/messages.js', 'js/pages/public.js', 'README.md', 'js/config.js']) if (fs.existsSync(path.join(root, f))) assert.doesNotMatch(read(f), /johnny@betongakuten|johnny\s*@\s*betongakuten/i, `${f} must not hold the address in one piece`);
  assert.match(terms, /GDPR/); assert.match(terms, /granskningslogg/i); assert.match(terms, /Administratörer kan läsa alla chattar/);
  for (const f of uiFiles) assert.doesNotMatch(read(f), /icon\('cart'/, `${f}: ordering uses the basket icon`);
  assert.match(read('js/ui.js'), /^\s+basket:/m); assert.match(read('js/pages/catalog.js'), /icon\('basket', 18\)\} Lägg i korg/);
  const bt = read('modules/backup-tables.js');
  for (const t of ['chats', 'chat_members', 'message_images', 'message_reactions']) { assert.match(bt, new RegExp(`name: '${t}'`)); assert.match(read('supabase/live-backup.sql'), new RegExp(`'${t}'`)); assert.match(read('supabase/schema.sql'), new RegExp(`'${t}', `)); }
  const live = read('supabase/live-messages.sql'); const all = read('supabase/live-all.sql');
  for (const needle of ['create table if not exists public.chats', 'create or replace function public.admin_all_chats', 'purge_old_message_images', 'message.admin_overview']) { assert.ok(live.includes(needle), needle); assert.ok(all.includes(needle), 'live-all ' + needle); }
  assert.match(read('supabase/schema.sql'), /begin perform public\.purge_old_message_images\(\)/);                // the keep-alive does the clean-up
});

test('the messages screen fills exactly the space under the top bar, also with a banner above it (composer never below the screen)', () => {
  const css = read('css/app.css');
  assert.match(css, /\.main:has\(#page > \.msgs\)\s*\{[^}]*height: calc\(100dvh - 64px\)/);
  assert.match(css, /\.main:has\(#page > \.msgs\) \.msgs\s*\{[^}]*height: 100%/);
  assert.match(css, /\.main:has\(#page > \.msgs\)\s*\{[^}]*height: calc\(100dvh - 64px - 64px/);          // phones: and above the bottom bar
  assert.doesNotMatch(read('js/pages/messages.js'), /placeholder="[^"]*Skriv ett meddelande/);                  // too long for a phone: it wrapped and was cut
});

test('demo equipment: connect to a machine, one machine at a time, ask before breaking a pair, no second unit of a kind on one machine', async () => {
  const api = await loggedIn('admin');
  const by = async (n) => (await api.machines.list()).find((m) => m.number === n);
  const [ic1, ic2, dpv, fm] = [await by('IC310-1'), await by('IC325-1'), await by('DPV-H-1'), await by('FM-H-1')];
  assert.equal(dpv.host_id ?? null, null);
  assert.deepEqual((await api.machines.connectEquipment(dpv.id, ic1.id)).ok, true);
  assert.equal((await api.machines.connectEquipment(fm.id, ic1.id)).ok, true);                         // a flow meter as well: several pieces on one machine
  assert.equal((await by('DPV-H-1')).host_id, ic1.id);
  // already on IC310-1: told which machine, nothing changes until it is confirmed
  const c = await api.machines.connectEquipment(dpv.id, ic2.id);
  assert.deepEqual([c.ok, c.conflict, c.host, c.new_host, c.equipment], [false, 'elsewhere', 'IC310-1', 'IC325-1', 'DPV-H-1']);
  assert.equal((await by('DPV-H-1')).host_id, ic1.id);
  const r = await api.machines.connectEquipment(dpv.id, ic2.id, { replace: true });
  assert.equal(r.ok, true); assert.equal(r.was, 'IC310-1');
  assert.equal((await by('DPV-H-1')).host_id, ic2.id); assert.equal((await by('FM-H-1')).host_id, ic1.id);   // the old pair is broken, the other pair stays
  // the weigh cell fits ST-5 machines only; several things can sit on one machine
  const [st5, vc] = [await by('ST5OV-1'), await by('ST5VC-1')];
  await assert.rejects(() => api.machines.connectEquipment(vc.id, ic1.id), /passar bara på ST-5/);
  assert.equal((await api.machines.connectEquipment(vc.id, st5.id)).ok, true);
  // only equipment goes on a machine, never the other way round
  await assert.rejects(() => api.machines.connectEquipment(ic1.id, ic2.id), /Bara utrustning/);
  await assert.rejects(() => api.machines.connectEquipment(dpv.id, fm.id), /annan utrustning/);
  await api.machines.disconnectEquipment(dpv.id); assert.equal((await by('DPV-H-1')).host_id, null);
  assert.ok((await api.audit.list(50)).some((a) => a.entity === 'machines' && JSON.stringify(a.details).includes('host_id')));
});

test('manuals: the light copy opens by default and the original (HQ) sits next to it; the reader can show one document twice and go full screen', () => {
  const list = JSON.parse(read('manuals/hq.json')); assert.ok(list.length >= 5);
  for (const f of list) {
    const lite = JSON.parse(read(`manuals/${f}/manifest.json`)); const hq = JSON.parse(read(`manuals/${f}-HQ/manifest.json`));
    assert.ok(lite.bytes < hq.bytes * 0.8, `${f}: the light copy is clearly smaller`);
    assert.ok(fs.existsSync(path.join(root, `manuals/${f}/text.manifest.json`)), `${f}: the search text follows the light copy`);
  }
  const m = read('js/pages/manual.js');
  assert.match(m, /manuals\/hq\.json/); assert.match(m, /m-hq/); assert.match(m, /readerFor\(`\$\{info\.path\}-HQ`\)/);        // HQ toggle, and the download is always the original
  assert.match(m, /setSplit/); assert.match(m, /scroll2/); assert.match(m, /'spread'/); assert.match(m, /requestFullscreen/); assert.match(m, /data-act="split"/);
  const css = read('css/app.css'); assert.match(css, /\.pdf-panes\.split/); assert.match(css, /\.equip-note \{ color: var\(--muted\)/);
});

test('every model with machines shows its manufacturer: on the fleet card, in the equipment list, on the machine page', () => {
  for (const f of ['js/api/supabase.js', 'js/api/local.js']) assert.match(read(f), /model_manufacturer/);
  assert.match(read('js/pages/dashboard.js'), /model_manufacturer/); assert.match(read('js/equipment-ui.js'), /model_manufacturer/); assert.match(read('js/pages/machine.js'), /m\.model\.manufacturer/);
  const seed = read('modules/seed-equipment.js'); for (const mf of ['TEI ROCK DRILLS', 'AHLM']) assert.ok(seed.includes(`manufacturer: '${mf}'`), mf);
});

test('the miniatures of connected machines and equipment are links to each other, and a picture keeps the size it is asked for', () => {
  const m = read('js/pages/machine.js'); assert.match(m, /class="gear-link" href="#\/m\//); assert.match(m, /class="head-host" href="#\/m\//);
  assert.match(read('js/pages/dashboard.js'), /data-act="opengear"/);
  assert.match(read('js/util.js'), /style="width:\$\{Number\(size\)\}px;height:\$\{Number\(size\)\}px" loading="lazy"/);
});

test('a machine page shows the manuals of what is connected, and no plus button on a machine that takes no equipment', () => {
  const m = read('js/pages/machine.js'); assert.match(m, /gearManuals\(onIt/); assert.match(m, /gearDocs\.map/); assert.match(m, /takesEquipment\(fleet, self\)/);
});
