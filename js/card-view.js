// "Kort": the machine list as cards (Utseende -> Maskinlistan). What is connected to a machine lies behind its card and shows as a round
// mark on the picture. Press a card for the machine's page, a card behind or a mark to pull that card out of the pile and lay it on top.
// The free accessories are cards of their own below the machines. Connect, move and take off by dragging or with the "Val" button under a card - NOTHING is sent until it is confirmed in the bar at the bottom.
import { html, asHtml, modelPic } from './util.js';
import { icon, openDialog, toast } from './ui.js';
import { fits, takesEquipment, equipmentOn, locked, lockText } from '../modules/equipment.js';
import { effective, check, stage, unstage, stale, describe, applyOrder, pileOrder, toFront } from '../modules/card-draft.js';
import { stateLabel, stateClass, daysRemainingLabel } from '../modules/availability.js';
import { specItems } from '../modules/spec-list.js';
import { DRILL_UNITS } from '../modules/drill-units.js';
import { openEventDialog } from './pages/event-dialog.js';

const MAKER = { 'HÄNY': '#e8b500', AHLM: '#a8a05a', MARINI: '#e0632c', 'JEAN LUTZ': '#2ba3b8', 'TEI ROCK DRILLS': '#b8433a' };
// the edge takes the maker's colour; the DPV-H is made by Jean Lutz but is Häny's data logger and goes with their things
const FAMILY = { 'DPV-H': 'HÄNY' };
const tone = (u) => MAKER[FAMILY[u.model_code] || String(u.model_manufacturer || '').toUpperCase()] || 'var(--primary)';
const KIND = { 'DPV-H': 'en DPV-H', 'FM-H': 'en flödesmätare', ST5VC: 'en vågcell', ID800: 'en rotator eller borrhammare', MA5002ID: 'en rotator eller borrhammare' };
const isGear = (u) => u.model_category === 'utrustning';

// the planned changes stay while you look around in the app (they are gone on a reload, and belong to the one who made them)
let draft = {}; let order = {}; let owner = null;
if (typeof addEventListener === 'function') addEventListener('beforeunload', (e) => { if (Object.keys(draft).length) e.preventDefault(); });

/** wire the card view to the list box of the first page; draw(rows) shows the machines that pass the filter */
export function mountCards(box, { ctx, machines, models, narrowed }) {
  const { api } = ctx;
  if (owner !== (ctx.user && ctx.user.id)) { draft = {}; order = {}; owner = ctx.user && ctx.user.id; }
  let rows = machines; let busy = false; let drag = null; let swallow = false;
  const by = (id) => machines.find((m) => m.id === id);
  const now = () => effective(machines, draft);
  const hostNow = (id) => { const u = now().find((m) => m.id === id); const h = u && u.host_id && by(u.host_id); return h && !h.archived_at ? h.id : null; };
  const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  // what a machine's pile holds: what is on it, and what is planned to leave it (shown struck out, so it can be taken back)
  const onPile = (m) => [...equipmentOn(now(), m.id).map((g) => g.id), ...Object.entries(draft).filter(([, d]) => d.base === m.id && d.host !== m.id).map(([id]) => id)]
    .sort((a, b) => by(a).number.localeCompare(by(b).number));
  const pile = (m) => pileOrder(order[m.id], [m.id, ...onPile(m)]);      // front first
  const frontOf = (m) => pile(m)[0];
  const putFront = (m, id) => { order[m.id] = toFront(pile(m), id); };
  const mode = (g, m) => (hostNow(g) !== m ? 'drop' : draft[g] ? 'add' : 'ok');
  const word = (g, m) => ({ ok: 'Kopplad', add: draft[g] && draft[g].base ? 'Flyttas hit' : 'Läggs till', drop: hostNow(g) ? `Flyttas till ${by(hostNow(g)).number}` : 'Tas bort' }[mode(g, m)]);

  const picture = (u, size) => modelPic(u.model_code, { cls: 'mk-pic', size }) || html`<span class="mk-nopic">${icon('machine', 40)}</span>`;
  // the colour of a card's state. What is connected and has no booking of its own takes its machine's: nothing green on a machine that is rented out
  const colour = (u) => { const own = stateClass(u.availability); const h = own === 'ok' && isGear(u) && hostNow(u.id); return h ? stateClass(by(h).availability) : own; };
  const badge = (u) => {
    const a = u.availability || { state: 'ledig' };
    if (isGear(u) && hostNow(u.id) && a.state === 'ledig') return html`<span class="badge ${colour(u)}"><span class="dot"></span>Kopplad</span>`;
    return html`<span class="badge ${stateClass(a)}"><span class="dot"></span>${stateLabel(a)}</span>`;
  };
  // a round mark on the picture: what is connected (or, on a piece of equipment, the machine it is on) with its own small ×
  const tile = (u, m, cls) => {
    const gear = cls === 'home' ? by(m.front) : u;
    const back = cls === 'add' || cls === 'drop';
    if (locked(gear)) return html`<span class="mk-tile ${cls} locked" style="--c:${tone(u)}">
      <button type="button" class="mk-badge" data-act="bring" data-unit="${u.id}" data-drag="" aria-label="Lägg ${u.number} överst">${picture(u, 40)}</button>
      <button type="button" class="mk-lock" data-act="lock" data-unit="${gear.id}" data-tip="${lockText(gear)}" aria-label="${lockText(gear)}">${icon('lock', 12)}</button></span>`;
    const label = back ? `Ångra ändringen för ${gear.number}` : `Koppla loss ${gear.number} från ${by(m.id).number}`;
    return html`<span class="mk-tile ${cls}" style="--c:${tone(u)}">
      <button type="button" class="mk-badge" data-act="bring" data-unit="${u.id}" data-drag="${cls === 'home' ? '' : u.id}" aria-label="Lägg ${u.number} överst">${picture(u, 40)}</button>
      <button type="button" class="mk-x ${cls === 'drop' ? 'mk-undo' : ''}" data-act="${back ? 'undo' : 'off'}" data-unit="${gear.id}" aria-label="${label}" title="${label}">${cls === 'drop' ? icon('undo', 12) : ''}</button>
      <em>${u.number}</em></span>`;
  };
  // how long it is away, the serial number and what else is fitted - the same things the other lists show
  const line = (u) => {
    const a = u.availability || { state: 'ledig' };
    const parts = [a.state !== 'ledig' && a.days_remaining ? daysRemainingLabel(a.days_remaining) : '', u.serial ? `Serienr ${u.serial}` : '', ...(u.accessories || [])].filter(Boolean);
    return parts.length ? html`<div class="mk-line">${parts.map((x) => html`<span>${x}</span>`)}</div>` : '';
  };
  const face = (m, f) => {
    const u = by(f); const model = models.find((x) => x.code === u.model_code) || {};
    const { intro, items } = specItems(model.notes);
    const facts = items.filter((x) => x.label).slice(0, 4);
    const tiles = f === m.id ? onPile(m).map((g) => tile(by(g), { id: m.id }, mode(g, m.id))) : [tile(by(m.id), { id: m.id, front: f }, 'home')];
    return html`<div class="mk-top"><div><a class="mk-no" href="#/m/${encodeURIComponent(u.number)}" data-native="1">${u.number}</a>
        <small>${[u.model_manufacturer, u.name || u.model_name].filter(Boolean).join(' · ')}</small></div>${badge(u)}</div>
      ${line(u)}
      ${draft[u.id] && !hostNow(u.id) ? html`<div class="mk-line mk-warn">Tas bort, inte skickat</div>` : ''}
      <div class="mk-art ${tiles.length ? 'has' : ''}">${picture(u, 120)}${tiles.length ? html`<div class="mk-tiles">${tiles}</div>` : ''}</div>
      <p class="mk-text">${intro}</p>
      ${facts.length ? html`<div class="mk-facts">${facts.map((x) => html`<div><small>${x.label}</small><b title="${x.value}">${x.value}</b></div>`)}</div>` : ''}`;
  };
  const choices = (m, f) => {
    const u = by(f); const href = `#/m/${encodeURIComponent(u.number)}`;
    // the app's own buttons: filled blue for the main thing, orange for the inspection, soft blue and red for attach and remove
    const button = (cls, act, word, title) => html`<button type="button" class="btn sm ${cls}" data-act="${act}" data-unit="${f}" title="${title}" aria-label="${title}">${word}</button>`;
    const link = (cls, path, word, title) => html`<a class="btn sm ${cls}" href="${href}/${path}" data-native="1" title="${title}">${word}</a>`;
    const book = button('primary', 'book', 'Boka', `Boka ${u.number}`);
    if (isGear(u) && locked(u)) return button('', 'lock', html`${icon('lock', 14)} Sitter fast`, lockText(u));
    if (isGear(u)) return hostNow(f)
      ? html`${button('tonal', 'move', 'Flytta', `Flytta ${u.number} till en annan maskin`)}${button('danger', 'off', 'Ta loss', `Koppla loss ${u.number}`)}`
      : html`${book}${button('tonal', 'move', 'Montera', `Koppla ${u.number} till en maskin`)}`;
    return html`${book}${takesEquipment(machines, u) ? button('tonal', 'pick', html`+<span class="mk-w"> Tillbehör</span>`, `Lägg till ett tillbehör på ${u.number}`) : ''}
      ${equipmentOn(now(), m.id).some((g) => !locked(g)) ? button('danger', 'offany', html`−<span class="mk-w"> Tillbehör</span>`, `Koppla loss ett tillbehör från ${u.number}`) : ''}
      ${link('orange', 'besiktning', 'Besikta', `Besiktning av ${u.number}`)}`;
  };
  const stack = (m) => {
    const [f, ...behind] = pile(m);
    return html`<div class="mk-stack st-${colour(by(f))}" data-stack="${m.id}" style="--n:${Math.min(behind.length, 3)}"><div class="mk-holder">
      ${behind.map((x, i) => html`<button type="button" class="mk-under ${x === m.id ? 'ok' : mode(x, m.id)}" data-i="${Math.min(i + 1, 3)}" data-act="bring" data-unit="${x}" data-drag="${x === m.id || locked(by(x)) ? '' : x}" style="--c:${tone(by(x))}" aria-label="Lägg ${by(x).number} överst"><b>${by(x).number}</b><small>${x === m.id ? 'Maskinen' : locked(by(x)) ? 'Sitter fast' : word(x, m.id)}</small></button>`)}
      <div class="mk-card" data-card="${f}" data-drag="${isGear(by(f)) && !locked(by(f)) ? f : ''}" style="--c:${tone(by(f))}">${face(m, f)}</div>
      </div><div class="mk-menu"><div class="mk-choices">${choices(m, f)}</div></div>
    </div>`;
  };

  // what lies behind is a whole card, not only its heading: the picture is there already when it slides out to the side, and nothing turns
  // up on the way to the front. It is only to look at - the button around it does the work
  const headingOf = (under) => {
    const t = document.createElement('div'); t.className = under.className.replace('mk-under', 'mk-tab');
    t.innerHTML = [...under.children].filter((c) => !c.classList.contains('mk-peek')).map((c) => c.outerHTML).join(''); return t;
  };
  const peek = (under) => {
    const el = document.createElement('div'); el.className = 'mk-peek'; el.setAttribute('aria-hidden', 'true'); el.setAttribute('inert', '');
    el.innerHTML = asHtml(face(by(under.closest('.mk-stack').dataset.stack), under.dataset.unit));
    el.querySelectorAll('.mk-x').forEach((x) => x.remove());
    el.querySelectorAll('*').forEach((x) => ['data-act', 'data-drag', 'data-unit', 'href'].forEach((a) => x.removeAttribute(a)));
    el.querySelectorAll('img').forEach((i) => { i.loading = 'eager'; });
    el.appendChild(headingOf(under)); under.appendChild(el);
  };

  function draw(next) {
    if (next) rows = next;
    const wanted = new Set(rows.map((m) => m.id));
    const piles = machines.filter((m) => !isGear(m) && !m.archived_at && (wanted.has(m.id) || onPile(m).some((g) => wanted.has(g))));
    const free = machines.filter((g) => isGear(g) && !g.archived_at && !hostNow(g.id) && (!narrowed() || wanted.has(g.id)));
    const changes = describe(machines, draft);
    box.innerHTML = asHtml(html`<div class="mk ${changes.length ? 'pending' : ''}">
      <div class="mk-grid mk-machines">${piles.length ? piles.map(stack) : html`<div class="empty">Inga maskiner matchar.</div>`}</div>
      ${narrowed() && !free.length ? '' : html`<section class="mk-zone" data-drop="tray"><h3>Tillbehör <span class="count">${free.length}</span></h3>
        <p class="muted small">De här sitter inte på någon maskin. Dra ett till en maskin för att koppla det, eller dra hit för att koppla loss. Inget skickas förrän du bekräftar.</p>
        ${free.length ? html`<div class="mk-grid mk-gears">${free.map(stack)}</div>` : html`<p class="muted small">Alla tillbehör sitter på en maskin.</p>`}</section>`}
      ${changes.length ? html`<div class="mk-bar" role="status"><div class="grow"><b>Inte skickat än: ${changes.length} ${changes.length === 1 ? 'ändring' : 'ändringar'}</b>
        <ul>${changes.map((c) => html`<li>${c.text} <button type="button" class="btn text sm" data-act="undo" data-unit="${c.id}">Ångra</button></li>`)}</ul></div>
        <button type="button" class="btn" data-act="undoall">Ångra allt</button><button type="button" class="btn primary" data-act="review">Granska och bekräfta</button></div>` : ''}
    </div>`);
    box.querySelectorAll('.mk-under').forEach(peek);
  }
  // one pile drawn again and nothing else, so a card on its way in another pile is left alone
  const redraw = (m) => {
    const old = box.querySelector(`[data-stack="${m.id}"]`); if (!old) return null;
    const t = document.createElement('div'); t.innerHTML = asHtml(stack(m)); const st = t.firstElementChild;
    old.replaceWith(st); st.querySelectorAll('.mk-under').forEach(peek);
    return st;
  };

  // ---- planning changes -----------------------------------------------------------------------------------------------------------
  const plan = (gearId, hostId) => { draft = stage(machines, draft, gearId, hostId); if (hostId) putFront(by(hostId), hostId); draw(); };
  async function connect(gearId, hostId) {
    const g = by(gearId); if (hostNow(gearId) === hostId) return;
    if (locked(g)) return toast(lockText(g), { ms: 6000 });
    const v = check(machines, draft, gearId, hostId);
    if (v.ok) return plan(gearId, hostId);
    if (v.conflict !== 'host_has') return toast(v.message, { error: true });
    let off = false;
    await openDialog({
      body: html`<div class="stack"><h2>Det sitter redan ${KIND[g.model_code] || 'en sådan'} där</h2><p><b>${v.unit}</b> är kopplad till <b>${v.host}</b>. ${DRILL_UNITS.some((d) => d.model === g.model_code) ? 'Bara en kan sitta monterad åt gången.' : 'En maskin kan bara ha en av varje sort.'}</p>
        <p>Koppla loss ${v.unit} först om du vill sätta dit ${g.number}.</p><div class="actions"><button type="button" class="btn" data-act="off">Koppla loss ${v.unit}</button><button type="button" class="btn primary" data-act="close">Okej</button></div></div>`,
      on: { off: (el, e, c) => { off = true; c.close(); } },
    });
    if (off) plan(v.unit_id, null);
  }
  async function disconnect(gearId) {
    const host = hostNow(gearId); if (!host) return;
    if (locked(by(gearId))) return toast(lockText(by(gearId)), { ms: 6000 });
    let yes = false;
    await openDialog({
      body: html`<div class="stack"><h2>Koppla loss?</h2><p>Vill du koppla loss <b>${by(gearId).number}</b> från <b>${by(host).number}</b>?</p>
        <p class="muted small">Inget skickas förrän du bekräftar längst ner.</p><div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button type="button" class="btn primary" data-act="yes">Ja, koppla loss</button></div></div>`,
      on: { yes: (el, e, c) => { yes = true; c.close(); } },
    });
    if (yes) plan(gearId, null);
  }
  // choosing from a list, for those who would rather press than drag
  async function choose(title, list, note, self) {
    let picked = null; let see = false;
    await openDialog({
      body: html`<div class="stack"><h2>${title}</h2><div class="list pick-list">${list.length ? list.map((u) => html`<button type="button" class="item pick" data-act="take" data-unit="${u.id}">${picture(u, 40)}<span class="grow"><b>${u.number}</b> <span class="muted">${u.name || u.model_name}</span><br><span class="muted small">${note(u)}</span></span></button>`) : html`<div class="empty">Det finns inget som passar.</div>`}</div>
        <div class="actions">${self ? html`<button type="button" class="btn" data-act="see">Öppna ${self.number}</button>` : ''}<button type="button" class="btn text" data-act="close">Avbryt</button></div></div>`,
      on: { take: (el, e, c) => { picked = el.dataset.unit; c.close(); }, see: (el, e, c) => { see = true; c.close(); } },
    });
    if (see) ctx.go(`#/m/${encodeURIComponent(self.number)}`);
    return picked;
  }
  async function review() {
    let go = false;
    const changes = describe(machines, draft);
    const out = [...new Set(changes.flatMap((c) => [c.from, c.to]).filter(Boolean))].map(by).filter((m) => (m.availability || {}).state && m.availability.state !== 'ledig');
    const gearOut = changes.map((c) => by(c.id)).filter((g) => (g.availability || {}).state && g.availability.state !== 'ledig');
    await openDialog({
      body: html`<div class="stack"><h2>Stämmer det här?</h2><ul class="mk-sum">${changes.map((c) => html`<li>${c.text}</li>`)}</ul>
        ${[...out, ...gearOut].map((u) => html`<div class="banner service">${u.number}: ${stateLabel(u.availability)}</div>`)}
        <p class="muted small">Har maskinen en påbörjad lista Före utlämning uppdateras den. Annars kommer "Koppla ... till ..." med när listan startas.</p>
        <div class="actions"><button type="button" class="btn text" data-act="close">Inte än</button><button type="button" class="btn primary" data-act="yes">Ja, skicka</button></div></div>`,
      on: { yes: (el, e, c) => { go = true; c.close(); } },
    });
    if (go) await send();
  }
  async function send() {
    if (busy) return; busy = true;
    try {
      const fresh = await api.machines.list();
      const changed = stale(fresh, draft);
      if (changed.length) {
        const names = changed.map((id) => (by(id) || {}).number || '?').join(', ');
        for (const id of changed) delete draft[id];
        toast(`Någon annan har ändrat ${names} under tiden. Inget skickades - titta igen och bekräfta på nytt.`, { error: true, ms: 8000 });
        return ctx.refresh();
      }
      for (const step of applyOrder(fresh, draft)) {
        if (step.op === 'disconnect') { await api.machines.disconnectEquipment(step.gear); continue; }
        const r = await api.machines.connectEquipment(step.gear, step.host, { replace: true });
        if (!r.ok) throw new Error(`Det sitter redan ${r.unit || 'en sådan'} på ${r.host || 'maskinen'}.`);
      }
      draft = {}; toast('Skickat.'); ctx.refresh();
    } catch (e) {
      draft = {}; toast(`${e.message || 'Det gick inte att skicka.'} Titta på korten: en del kan vara ändrat.`, { error: true, ms: 8000 }); ctx.refresh();
    } finally { busy = false; }
  }

  // ---- pulling a card out of the pile ----------------------------------------------------------------------------------------------
  const inert = (el) => { el.querySelectorAll('.mk-x').forEach((x) => x.remove()); [el, ...el.querySelectorAll('*')].forEach((x) => ['data-act', 'data-drag', 'data-card', 'data-unit', 'href'].forEach((a) => x.removeAttribute(a))); el.classList.add('mk-flyer'); el.setAttribute('aria-hidden', 'true'); el.setAttribute('inert', ''); return el; };
  // the swap, in milliseconds: out until clear of the pile, the whole flight, how long the pile takes to close, and how much of that
  // happens while the flying card is still landing
  const CLEAR = 330; const COVERED = 500; const FLIGHT = 760; const SLIP = 320; const OVERLAP = 150;
  //
  // Nobody has to wait for a card to land. Every pile has its own swap; a press in a pile that is moving starts the next one as soon as the
  // card on its way has changed place in the pile, and the rest of its landing is hurried so that it is home before the next card is
  // laid on top. (A card still slipping back must arrive first: it is the one that is asked for.) Of several presses the last one counts.
  const runs = new Map(); const asked = new Map();
  const HURRY = 4; const LANDING = 2;
  function newRun(id, was) {
    const run = { id, was, rate: 1, moves: new Set() };
    run.pace = (rate) => { run.rate = rate; run.moves.forEach((a) => { a.playbackRate = rate; }); };
    run.track = (a) => { a.playbackRate = run.rate; run.moves.add(a); a.finished.catch(() => {}).then(() => run.moves.delete(a)); return a; };
    run.play = async (el, frames, opts) => {
      const a = run.track(el.animate(frames, { fill: 'both', easing: 'ease-in-out', ...opts }));
      await Promise.race([a.finished.catch(() => {}), new Promise((r) => setTimeout(r, opts.duration + 150))]);
      return a;
    };
    run.swapped = new Promise((r) => { run.hasSwapped = r; }); run.done = new Promise((r) => { run.isDone = r; });
    return run;
  }
  const moving = (el) => { const st = el.closest('.mk-stack'); return !!st && runs.has(st.dataset.stack); };
  async function bring(el) {
    if (busy) return;
    const m = by(el.closest('.mk-stack').dataset.stack); const id = el.dataset.unit;
    const prev = runs.get(m.id);
    if (prev) {
      if (prev.id === id) { asked.delete(m.id); return; }                    // it is already on its way
      const mine = {}; asked.set(m.id, mine);
      const back = prev.was === id;
      prev.landing = back ? HURRY : LANDING; prev.pace(prev.over ? prev.landing : HURRY);
      await (back ? prev.done : prev.swapped);
      if (asked.get(m.id) !== mine) return;
      asked.delete(m.id);
    }
    const old = box.querySelector(`[data-stack="${m.id}"]`); const was = frontOf(m);
    if (!old || was === id) return;
    const swap = () => { putFront(m, id); return redraw(m); };
    const under = old.querySelector(`.mk-under[data-unit="${id}"]`);
    if (!under || still() || !under.animate) return void swap();
    const run = newRun(id, was); const { play } = run; runs.set(m.id, run); quiet = true;
    let st = old;
    try {
      // 1. a full copy of the card stands in for it, still behind the others, and is pulled out to the left - the side it peeks out on
      // when pointed at, and at the size it has there
      const holder = old.querySelector('.mk-holder'); const dx = -(holder.offsetWidth + 24);
      const at = getComputedStyle(under); const t0 = at.transform; const size = parseFloat(at.getPropertyValue('--s')) || 1; const y = parseFloat(at.getPropertyValue('--y')) || 0;
      const tmp = document.createElement('div');
      tmp.innerHTML = asHtml(html`<div class="mk-card" style="--c:${tone(by(id))}">${face(m, id)}</div>`);
      const fly = inert(tmp.firstElementChild); fly.style.zIndex = at.zIndex;
      holder.appendChild(fly); under.style.visibility = 'hidden'; old.classList.add('moving'); unlight();
      const out = `translate(${dx}px, ${y}px) rotate(-3deg) scale(${size})`;
      // it leaves the pile still wearing the tab's name. The name fades away first and only then does the card's own heading show,
      // so there is never a jump from one to the other, and never both at once
      const worn = headingOf(under); fly.appendChild(worn);
      [...worn.children].forEach((c) => play(c, [{ opacity: 1 }, { opacity: 0, offset: 0.45 }, { opacity: 0 }], { duration: 360 }));
      play(worn, [{ opacity: 1 }, { opacity: 1, offset: 0.45 }, { opacity: 0 }], { duration: 360 });
      // 1. out and 2. back on top are ONE flight, so it never stands still in between. It is scaled from the top edge like the tabs behind,
      // and grows to full size only on its way down onto the pile
      const rest = getComputedStyle(old.querySelector('.mk-card:not(.mk-flyer)')).boxShadow;
      const peak = `translate(-70px, -30px) rotate(1deg) scale(${(size + 1) / 2})`;
      fly.style.transformOrigin = '50% 0';
      const flight = run.track(fly.animate([
        { transform: t0, boxShadow: at.boxShadow, easing: 'cubic-bezier(.4, 0, .7, .9)' },
        { transform: out, boxShadow: getComputedStyle(fly).boxShadow, offset: CLEAR / FLIGHT, easing: 'cubic-bezier(.3, .1, .7, .8)' },
        { transform: peak, offset: 0.72, easing: 'cubic-bezier(.3, .2, .4, 1)' },
        { transform: 'none', boxShadow: rest },
      ], { duration: FLIGHT, fill: 'both' }));
      const until = (ms) => play(fly, [{ opacity: 1 }, { opacity: 1 }], { duration: ms });      // a moment in the flight, on the animation's own clock
      await until(CLEAR);
      if (prev) await prev.done;
      if (!old.isConnected) throw new Error('the page was drawn again');
      worn.remove();
      // clear of the pile: now it goes on top. Until it has all but landed, the card that was in front stays where it is with its
      // picture and words, and the rest of the pile does not move either
      const front0 = old.querySelector('.mk-card:not(.mk-flyer)');
      const were = new Map([...old.querySelectorAll('.mk-under')].map((u) => [u.dataset.unit, getComputedStyle(u).transform]));
      // what is seen is what is pressed: its marks still work until the new card covers them, and nothing unseen can be hit
      const before = front0; before.classList.add('mk-flyer', 'live'); delete before.dataset.card; delete before.dataset.drag;
      before.querySelectorAll('.mk-x').forEach((x) => x.remove()); before.style.boxShadow = rest; before.style.zIndex = 5;
      st = swap(); st.classList.add('moving'); run.over = true; if (run.landing) run.pace(run.landing);
      const next = st.querySelector('.mk-holder'); const real = next.querySelector('.mk-card'); const slot = next.querySelector(`.mk-under[data-unit="${was}"]`);
      // held where they were by an animation alone. Their own style must never change: Firefox then runs the CSS transition when the move
      // is over, which showed as the card jumping back and sliding into place a second time
      const held = [...next.querySelectorAll('.mk-under')].filter((u) => u !== slot && were.has(u.dataset.unit)).map((u) => {
        const from = were.get(u.dataset.unit); const to = getComputedStyle(u).transform;
        return [u, from, to, u.animate([{ transform: from }, { transform: from }], { duration: 1, fill: 'both' })];
      });
      real.style.opacity = 0; real.style.pointerEvents = 'none'; next.querySelectorAll('img').forEach((i) => { i.loading = 'eager'; }); fly.style.zIndex = 20;
      if (slot) { slot.style.opacity = 0; slot.style.pointerEvents = 'none'; next.appendChild(before); }
      next.appendChild(fly); run.hasSwapped();
      const reach = (at) => until(Math.max(0, at - (Number(flight.currentTime) || 0)));
      await reach(COVERED);
      inert(before); before.classList.remove('live'); real.style.pointerEvents = '';
      await reach(FLIGHT - OVERLAP);      // counted on the flight: redrawing the pile does not delay it
      // 3. the old one starts slipping back behind while the new one is touching down, so one movement runs into the next
      const slip = { duration: SLIP, easing: 'cubic-bezier(.35, .1, .3, 1)' };
      const settle = held.map(([u, from, to, hold]) => play(u, [{ transform: from }, { transform: to }], slip).then((a) => { a.cancel(); hold.cancel(); }));
      if (slot) {
        const to = getComputedStyle(slot); before.style.zIndex = to.zIndex; before.style.transformOrigin = 'top center';
        before.appendChild(headingOf(slot));
        // it wears the tab's heading from here, at once: the new card covers it, so it rises already looking like the tab. Fading one name into the other showed both, as a blink
        settle.push(play(before, [{ transform: 'none', boxShadow: rest }, { transform: to.transform, boxShadow: to.boxShadow }], slip).then(() => { before.remove(); slot.style.opacity = ''; slot.style.pointerEvents = ''; }));
      }
      await Promise.race([flight.finished.catch(() => {}), until(OVERLAP + 150)]);
      // landed: the real card takes over, with a faint light passing over it
      real.style.opacity = ''; fly.remove();
      if (runs.get(m.id) === run) {                                             // nobody waits for the light
        const shine = document.createElement('i'); shine.className = 'mk-shine'; real.appendChild(shine);
        play(shine, [{ transform: 'translateX(-160%) skewX(-18deg)' }, { transform: 'translateX(360%) skewX(-18deg)' }], { duration: 650, easing: 'ease-out' }).then(() => shine.remove());
      }
      await Promise.all(settle);
    } catch { if (runs.get(m.id) === run) st = swap() || st; }
    if (runs.get(m.id) === run) { runs.delete(m.id); st.classList.remove('moving'); }
    run.hasSwapped(); run.isDone();
  }

  // ---- pointing: the card that belongs to a mark slides out to the side like an index tab --------------------------------------------
  const unlight = () => box.querySelectorAll('.lit, .near').forEach((x) => x.classList.remove('lit', 'near'));
  function light(el, held) {
    const st = el.closest('.mk-stack'); if (!st || busy || moving(el)) return;
    unlight();
    st.querySelectorAll(`.mk-under[data-unit="${el.dataset.unit}"]`).forEach((x) => x.classList.add('lit'));
    st.querySelectorAll(`.mk-badge[data-unit="${el.dataset.unit}"]`).forEach((x) => { x.parentElement.classList.add('lit'); if (held) x.parentElement.classList.add('near'); });
  }
  let quiet = false;
  const pointed = (e) => { const t = e.target.closest('.mk-tile, .mk-under'); return t && (t.classList.contains('mk-under') ? t : t.querySelector('.mk-badge')); };
  box.addEventListener('pointerover', (e) => { if (e.pointerType !== 'mouse' || (drag && drag.ghost) || e.target.closest('.mk-tile.lit')) return; const t = pointed(e); if (quiet) { if (t) return; quiet = false; } if (t) light(t); else unlight(); });
  box.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') unlight(); });
  box.addEventListener('focusin', (e) => { const t = pointed(e); if (t && t.matches(':focus-visible')) light(t); });

  // ---- dragging (mouse: just drag; finger: hold a moment, then drag) ----------------------------------------------------------------
  const lift = () => {
    if (!drag || drag.ghost) return;
    const u = by(drag.id); if (!u) return;
    if (drag.touch && navigator.vibrate) navigator.vibrate(12);
    const g = document.createElement('div'); g.className = 'mk-ghost'; g.style.setProperty('--c', tone(u));
    g.innerHTML = asHtml(html`${picture(u, 40)}<b>${u.number}</b>`);
    g.style.left = `${drag.x}px`; g.style.top = `${drag.y}px`; document.body.appendChild(g); drag.ghost = g; unlight();
    for (const st of box.querySelectorAll('.mk-machines .mk-stack')) { const h = by(st.dataset.stack); st.classList.add(fits(u, h) ? 'can' : 'cannot'); }
    drag.scroll = setInterval(edgeScroll, 30);        // held still near an edge the page keeps scrolling, not only while the pointer moves
  };
  const mark = () => {
    box.querySelectorAll('.over').forEach((x) => x.classList.remove('over'));
    const t = under({ clientX: drag.x, clientY: drag.y }); if (t) t.classList.add('over');
  };
  const edgeScroll = () => {
    if (!drag || !drag.ghost || !drag.moved) return;
    const step = drag.y < 90 ? -14 : drag.y > innerHeight - 110 ? 14 : 0;
    if (step) { scrollBy(0, step); mark(); }
  };
  const under = (e) => { const el = document.elementFromPoint(e.clientX, e.clientY); return el && (el.closest('.mk-machines .mk-stack') || el.closest('[data-drop="tray"]')); };
  const move = (e) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const far = Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 8;
    drag.x = e.clientX; drag.y = e.clientY;
    if (!drag.ghost) { if (far && !drag.touch) lift(); else if (far) end(); return; }        // a finger that moves before the hold is scrolling
    drag.moved = drag.moved || far;
    drag.ghost.style.left = `${drag.x}px`; drag.ghost.style.top = `${drag.y}px`;
    mark();
  };
  const hold = (e) => { if (drag && drag.ghost) e.preventDefault(); };                       // a lifted card must not scroll the page
  function end() {
    if (!drag) return;
    clearTimeout(drag.timer); clearInterval(drag.scroll); if (drag.ghost) drag.ghost.remove(); drag = null;
    box.querySelectorAll('.over, .can, .cannot').forEach((x) => x.classList.remove('over', 'can', 'cannot'));
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', end); removeEventListener('touchmove', hold);
  }
  function up(e) {
    if (!drag || e.pointerId !== drag.pointer) return;
    const d = drag; const t = d.ghost ? under(e) : null; end();
    if (!d.ghost) return;
    swallow = true; setTimeout(() => { swallow = false; }, 60);
    if (d.touch && !d.moved) { if (d.el.matches('.mk-badge, .mk-under')) light(d.el, true); return; }      // held and let go: show its ×
    if (!t) return;
    if (t.dataset.drop === 'tray') disconnect(d.id); else connect(d.id, t.dataset.stack);
  }
  box.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('[data-drag]'); if (!el || !el.dataset.drag || busy || moving(el) || e.button > 0 || e.target.closest('.mk-x, a')) return;
    end();
    drag = { id: el.dataset.drag, el, pointer: e.pointerId, touch: e.pointerType !== 'mouse', x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, ghost: null, moved: false };
    if (drag.touch) drag.timer = setTimeout(lift, 350);
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', end); addEventListener('touchmove', hold, { passive: false });
  });
  box.addEventListener('dragstart', (e) => { if (e.target.closest('.mk')) e.preventDefault(); });
  box.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-drag]:not([data-drag=""])')) e.preventDefault(); });

  // ---- pressing ----------------------------------------------------------------------------------------------------------------------
  // a piece of equipment: pick the machine it goes on (from the free ones above, its own page is offered too)
  const place = async (g, self) => {
    const list = machines.filter((h) => !isGear(h) && !h.archived_at && hostNow(g.id) !== h.id && fits(g, h));
    const id = await choose(`${hostNow(g.id) ? 'Flytta' : 'Koppla'} ${g.number} till`, list, (h) => stateLabel(h.availability || { state: 'ledig' }), self);
    if (id) await connect(g.id, id);
  };
  const acts = {
    bring: (el) => bring(el),
    // straight to the booking form, without a stop on the machine's page
    book: async (el) => { if (await openEventDialog({ api, machines: await api.machines.list(), machineId: el.dataset.unit, kind: 'rental' })) ctx.refresh(); },
    off: (el) => disconnect(el.dataset.unit),
    undo: (el) => { draft = unstage(machines, draft, el.dataset.unit); draw(); },
    undoall: () => { draft = {}; draw(); },
    review: () => review(),
    offany: async (el) => {                                   // one fitted unit: that one; several: ask which
      const host = by(el.dataset.unit);
      const list = equipmentOn(now(), host.id).filter((g) => !locked(g));
      const id = list.length === 1 ? list[0].id : await choose(`Koppla loss från ${host.number}`, list, (g) => g.model_name || g.model_code);
      if (id) await disconnect(id);
    },
    lock: (el) => toast(lockText(by(el.dataset.unit)), { ms: 7000 }),
    pick: async (el) => {
      const host = by(el.dataset.unit);
      const list = machines.filter((g) => isGear(g) && !g.archived_at && !locked(g) && hostNow(g.id) !== host.id && fits(g, host));
      const id = await choose(`Koppla till ${host.number}`, list, (g) => (hostNow(g.id) ? `sitter på ${by(hostNow(g.id)).number}` : 'ledig att koppla'));
      if (id) await connect(id, host.id);
    },
    move: (el) => place(by(el.dataset.unit)),
    info: (el) => place(by(el.dataset.unit), by(el.dataset.unit)),
  };
  box.addEventListener('click', (e) => {
    if (swallow) { e.preventDefault(); e.stopPropagation(); return; }
    if (!box.querySelector('.mk')) return;
    const el = e.target.closest('[data-act]');
    if (el && acts[el.dataset.act]) { e.preventDefault(); e.stopPropagation(); return void acts[el.dataset.act](el); }
    if (e.target.closest('a, button, .mk-tile')) return;                                    // a near miss on a mark is not a press on the card
    const card = e.target.closest('[data-card]'); if (card) ctx.go(`#/m/${encodeURIComponent(by(card.dataset.card).number)}`);
  });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { end(); unlight(); document.activeElement?.blur?.(); } });

  return { draw };
}
