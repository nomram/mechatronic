// What a mechanic does from an inspection or from the overview, in as few taps as possible:
//   * take a machine in (start the incoming inspection),
//   * start service on it / end the service,
//   * ask for parts (search the catalogue, tap, done) and send the order to the supplier.
// Parts and orders: nothing is sent from the app itself - "Öppna e-post" opens the person's own mail program with the order filled in,
// or the text is copied. The list of what is wanted / ordered / received lives in the database (parts_requests).
import { html, debounce, fmtDate, fmtDateTime } from './util.js';
import { icon, openDialog, confirmDialog, toast } from './ui.js';
import { isLive, countResults, resultOf } from '../modules/checklist.js';
import { compactNumber } from '../modules/machine-number.js';
import { buildEventRange, todayStockholm, stockholmToIso } from '../modules/calendar-range.js';
import { addDays } from '../modules/holidays-se.js';
import { buildOrder, mergeRequests, mailtoUrl, validEmail, REQ_STATUS } from '../modules/parts-order.js';

const enc = encodeURIComponent;

// ---------------------------------------------------------------------------------------------------------------------
/** Pick a machine and start its incoming inspection. Resolves to the inspection id (and has already navigated), or null. */
export async function takeInMachine(ctx) {
  const { api } = ctx;
  const [machines, templates] = await Promise.all([api.machines.list(), api.inspections.templates()]);
  const template = templates.find((t) => t.kind === 'incoming') || templates[0];
  if (!template) { toast('Det finns ingen besiktningsmall.', { error: true }); return null; }
  const live = new Set((await api.inspections.board().catch(() => [])).filter(isLive).map((i) => i.machine_id));
  const picked = await openDialog({
    body: html`<div class="row"><h2 class="grow">Ta in maskin</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      <p class="muted" style="margin:0">Välj maskinen som kommit in. Besiktningen startas direkt och du står som den som tog in den.</p>
      <label class="field" style="margin-top:8px"><span class="sr">Sök maskin</span><input type="search" id="mq" placeholder="Sök nummer, namn eller serienummer" autocomplete="off"></label>
      <div class="list" id="ml" style="margin-top:8px;max-height:50vh;overflow:auto"></div>`,
    on: { pick: (el, e, c) => c.close(el.dataset.id) },
    onOpen: (dlg) => {
      const draw = () => {
        const q = dlg.querySelector('#mq').value.trim().toLowerCase();
        const qn = compactNumber(q);
        const rows = machines.filter((m) => !m.archived_at && (!q || `${m.number} ${m.name} ${m.serial} ${m.model_name}`.toLowerCase().includes(q) || (qn && compactNumber(m.number).includes(qn))));
        dlg.querySelector('#ml').innerHTML = rows.length ? rows.map((m) => `<button class="btn block" style="justify-content:flex-start;height:auto;min-height:48px;text-align:left" data-act="pick" data-id="${m.id}"><b>${esc(m.number)}</b>&nbsp;${esc(m.name || m.model_name || '')}${live.has(m.id) ? ' <span class="badge">besiktning pågår</span>' : ''}</button>`).join('') : '<div class="empty">Ingen maskin matchar.</div>';
      };
      dlg.querySelector('#mq').addEventListener('input', debounce(draw, 120)); draw();
    },
  });
  if (!picked) return null;
  return startInspection(ctx, machines.find((x) => x.id === picked), template);
}

/** Start an inspection (or open the one already running) and go to it. */
export async function startInspection(ctx, machine, template) {
  const { api } = ctx;
  const running = (await api.inspections.list(machine.id)).find((i) => i.kind === template.kind && isLive(i));
  const id = running ? running.id : await api.inspections.start(machine.id, template.id);
  toast(running ? `${machine.number}: besiktningen pågår redan, öppnar den` : `${machine.number}: besiktning startad`);
  if (!running && template.kind === 'incoming') {
    const rental = await activeEvent(api, machine.id, 'rental');
    if (rental && await confirmDialog({ title: `Är ${machine.number} återlämnad?`, text: `Den står som uthyrd till ${fmtDate(rental.ends_at)}. Avslutar du hyran visas den som under besiktning.`, ok: 'Ja, avsluta hyran', cancel: 'Nej, behåll' })) {
      await api.events.update(rental.id, { ends_at: new Date().toISOString(), all_day: false });
    }
  }
  ctx.go(`#/m/${enc(machine.number)}/besiktning/${id}`);
  return id;
}

/** Finish an inspection: say what was found, ask once, and offer service when something is broken. */
export async function finishInspection(ctx, { machine, id }) {
  const { api } = ctx;
  const insp = await api.inspections.get(id);
  const n = countResults(insp.items);
  const found = [`${n.ok} OK`, n.fault ? `${n.fault} med fel` : '', n.na ? `${n.na} ej aktuella` : ''].filter(Boolean).join(', ');
  if (!await confirmDialog({ title: `Avsluta besiktningen av ${machine.number}?`, text: `${found}. En avslutad besiktning kan inte ändras.`, ok: 'Avsluta', cancel: 'Inte än' })) return false;
  await api.inspections.complete(id);
  toast('Besiktningen är klar');
  if (n.fault && !await activeEvent(api, machine.id, 'service')) {
    await openStartService(ctx, { machine, title: 'Reparation', intro: 'Besiktningen hittade fel. Starta service så att maskinen inte visas som ledig.',
      note: insp.items.filter((x) => resultOf(x) === 'fault').map((x) => (x.note ? `${x.label}: ${x.note}` : x.label)).join('\n') });
  }
  return true;
}

/** Cancel an inspection that should never have been started. @returns {Promise<boolean>} */
export async function cancelInspection(ctx, { machine, inspection }) {
  let cancelled = false;
  await openDialog({
    body: html`<h2>Avbryt besiktningen av ${machine.number}?</h2><p class="muted" style="margin:0">Den finns kvar i historiken med ditt namn och skälet, men räknas inte.</p>
      <form id="cf" class="stack" style="gap:12px;margin-top:8px">
        <div class="row wrap">${['Fel maskin', 'Startad av misstag', 'Startad två gånger'].map((t) => html`<button type="button" class="chip" data-act="why" data-t="${t}">${t}</button>`)}</div>
        <label class="field"><span>Varför?</span><input type="text" name="reason" maxlength="300" required></label>
        <div class="actions"><button type="button" class="btn text" data-act="close">Behåll den</button><button class="btn danger" type="submit">Avbryt besiktningen</button></div></form>`,
    on: { why: (el, e, c) => { c.dlg.querySelector('[name=reason]').value = el.dataset.t; } },
    onSubmit: async (form, c) => { await ctx.api.inspections.cancel(inspection.id, form.elements.reason.value); cancelled = true; toast('Besiktningen är avbruten'); c.close(); },
  });
  return cancelled;
}
const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));

// ---------------------------------------------------------------------------------------------------------------------
/** the booking of one kind that covers this moment on a machine, or null */
export async function activeEvent(api, machineId, kind, now = new Date()) {
  const list = await api.events.list({ from: new Date(now.getTime() - 2 * 86400000).toISOString(), to: new Date(now.getTime() + 2 * 86400000).toISOString() }).catch(() => []);
  return list.find((e) => e.machine_id === machineId && e.kind === kind && !e.cancelled_at && new Date(e.starts_at) <= now && new Date(e.ends_at) > now) || null;
}
export const activeService = (api, machineId) => activeEvent(api, machineId, 'service');

/** @returns {Promise<boolean>} true when the service was started */
export async function openStartService(ctx, { machine, inspection = null, title = 'Service', note = '', intro = '' }) {
  const { api } = ctx; let started = false; const today = todayStockholm();
  const canPause = !!inspection && inspection.status === 'open';
  await openDialog({
    body: html`<div class="row"><h2 class="grow">Starta service - ${machine.number}</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      ${intro ? html`<div class="banner">${intro}</div>` : ''}
      <p class="muted" style="margin:0">Maskinen står som <b>På service</b> i kalendern och på översikten tills servicen avslutas.</p>
      <form id="sv" class="stack" style="gap:12px;margin-top:8px">
        <label class="field"><span>Rubrik</span><input type="text" name="title" maxlength="120" value="${title}"></label>
        <div class="row wrap">${[['Idag', 0], ['I morgon', 1], ['2 dagar', 2], ['1 vecka', 6]].map(([l, d]) => html`<button type="button" class="chip" data-act="q" data-d="${d}">${l}</button>`)}</div>
        <label class="field"><span>Beräknat klart (sista dagen)</span><input type="date" name="end" value="${today}" min="${today}" required></label>
        <label class="field"><span>Anteckning</span><textarea name="note" maxlength="2000" rows="2">${note}</textarea></label>
        ${canPause ? html`<label class="check"><input type="checkbox" name="pause" checked> Pausa besiktningen medan servicen pågår</label>` : ''}
        <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">${icon('wrench', 18)} Starta service</button></div></form>`,
    on: { q: (el, e, c) => { c.dlg.querySelector('[name=end]').value = addDays(today, Number(el.dataset.d)); } },
    onSubmit: async (form, c) => {
      const el = form.elements;
      const r = buildEventRange({ startDate: today, endDate: el.end.value < today ? today : el.end.value, allDay: true });
      await api.events.create({ machine_id: machine.id, kind: 'service', title: el.title.value || 'Service', note: el.note.value, ...r });
      if (canPause && el.pause && el.pause.checked) await api.inspections.setStatus(inspection.id, 'paused');
      started = true; toast(`${machine.number} står nu på service`); c.close();
    },
  });
  return started;
}

/** ends the running service now (the machine is free in the calendar from this minute) */
export async function endService(ctx, ev) {
  await ctx.api.events.update(ev.id, { ends_at: new Date().toISOString(), all_day: false });
  toast('Servicen är avslutad');
}

// ---------------------------------------------------------------------------------------------------------------------
/** Ask for parts for a machine: search the catalogue, set a number, tap. The dialog stays open so several parts can be added in a row. */
export async function openPartRequest(ctx, { machine, inspectionId = null, hint = '' }) {
  const { api } = ctx; const added = []; let results = [];
  const addedHtml = () => (added.length ? `<div class="banner ok" style="margin-top:8px"><b>Tillagt:</b> ${added.map((a) => `${a.qty} × ${esc(a.name)}`).join(' · ')}</div>` : '');
  await openDialog({
    wide: true,
    body: html`<div class="row"><h2 class="grow">${icon('basket', 22)} Beställ del - ${machine.number}</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      ${hint ? html`<p class="muted" style="margin:0">Gäller: ${hint}</p>` : ''}
      <label class="field" style="margin-top:8px"><span class="sr">Sök del</span><input type="search" id="pq" placeholder="Sök artikelnummer eller benämning, t.ex. kolvtätning" autocomplete="off" autofocus></label>
      <div class="list" id="pr" style="margin-top:6px;max-height:34vh;overflow:auto"></div>
      <details style="margin-top:10px" id="free"><summary class="muted" style="cursor:pointer">Delen finns inte bland delarna? Skriv in den</summary>
        <form id="ff" class="row wrap" style="margin-top:8px;align-items:flex-end"><label class="field grow" style="min-width:180px"><span>Del</span><input type="text" name="name" maxlength="300" required></label>
          <label class="field" style="width:84px"><span>Antal</span><input type="number" name="qty" min="1" max="999" value="1" inputmode="numeric"></label><button class="btn" type="submit">Lägg till</button></form></details>
      <label class="field" style="margin-top:10px"><span>Anteckning till beställningen (valfritt)</span><input type="text" id="pn" maxlength="500" placeholder="t.ex. slitage, brådskande"></label>
      <div id="added">${addedHtml()}</div>
      <div class="actions"><button type="button" class="btn text" data-act="close">Klar</button><button type="button" class="btn" data-act="orders">Visa beställningslistan</button></div>`,
    on: {
      orders: async (el, e, c) => { c.close(); await openOrderDialog(ctx); },
      add: async (el, e, c) => {
        const p = results[Number(el.dataset.i)]; if (!p) return;
        const qty = Number(c.dlg.querySelector(`[data-q="${el.dataset.i}"]`).value) || 1;
        await save(c.dlg, { name: p.name_sv || p.name_en || p.part_number, part_number: p.part_number, product_id: p.id, qty });
      },
    },
    onOpen: (dlg) => {
      const q = dlg.querySelector('#pq'); const out = dlg.querySelector('#pr');
      const save2 = async (p) => save(dlg, p);
      const draw = async () => {
        const text = q.value.trim(); if (text.length < 2) { out.innerHTML = '<div class="muted" style="padding:8px">Skriv minst två tecken.</div>'; results = []; return; }
        try {
          const r = await api.products.search(text); results = [...(r.exact || []), ...(r.similar || [])].slice(0, 12);
          out.innerHTML = results.length ? results.map((p, i) => `<div style="display:flex;gap:8px;align-items:center;padding:8px 4px"><div style="flex:1;min-width:0"><div><b>${esc(p.part_number)}</b> ${esc(p.name_sv || p.name_en)}</div><div class="muted" style="font-size:12px">${esc(p.manufacturer || '')}${p.name_en && p.name_sv ? ' · ' + esc(p.name_en) : ''}</div></div>
            <input type="number" data-q="${i}" min="1" max="999" value="1" inputmode="numeric" aria-label="Antal" style="width:64px;min-height:40px"><button class="btn primary" data-act="add" data-i="${i}">Lägg till</button></div>`).join('') : '<div class="empty">Inget i katalogen. Skriv in delen nedan.</div>';
        } catch (err) { out.innerHTML = `<div class="banner err">${esc(err.message || 'Sökningen misslyckades')}</div>`; }
      };
      q.addEventListener('input', debounce(draw, 180)); draw();
      dlg.querySelector('#ff').addEventListener('submit', async (e) => { e.preventDefault(); const f = e.target.elements; await save2({ name: f.name.value, qty: Number(f.qty.value) || 1 }); f.name.value = ''; f.qty.value = 1; });
    },
  });
  async function save(dlg, p) {
    try {
      const note = dlg.querySelector('#pn').value || hint.slice(0, 200);
      const r = await api.parts.request({ machine_id: machine.id, inspection_id: inspectionId, part_number: p.part_number || '', product_id: p.product_id || null, name: p.name, qty: p.qty, note });
      added.push({ name: r.name, qty: r.qty }); dlg.querySelector('#added').innerHTML = addedHtml(); toast(`Tillagd: ${r.qty} × ${r.name}`, { ms: 1600 });
    } catch (err) { toast(err.message || 'Det gick inte att lägga till.', { error: true }); }
  }
  return added.length;
}

// ---------------------------------------------------------------------------------------------------------------------
/** The parts list: what is wanted, what is ordered. "Skicka beställning" prepares the e-mail to the supplier from everything wanted. */
export async function openOrderDialog(ctx) {
  const { api } = ctx; let changed = false;
  let list = []; let info = { order_email: '', order_company: '' }; let preview = null;
  const leaving = new Map();   // removed a moment ago: id -> timer. Nothing is sent until the "Ångra" time is over.
  let box = null; let sending = false;
  const load = async () => { [list, info] = await Promise.all([api.parts.list({ status: ['requested', 'ordered'] }), api.settings.orderInfo().catch(() => info)]); };
  await load();
  const row = (r) => leaving.has(r.id) ? html`<div><div class="grow muted">Tar bort ${r.qty} × ${r.name}</div><button class="btn" data-act="undo" data-id="${r.id}">Ångra</button></div>` : html`<div><div class="grow"><b>${r.qty} ×</b> ${r.part_number ? html`<b>${r.part_number}</b> ` : ''}${r.name} <span class="muted">· ${r.machine_number}</span>
      <div class="muted" style="font-size:12px">${r.requested_by_name || ''} ${fmtDateTime(r.created_at)}${r.note ? ' · ' + r.note : ''}</div></div>
    ${r.status === 'requested' ? html`<button class="btn" data-act="st" data-id="${r.id}" data-s="ordered">Beställd</button>` : html`<button class="btn" data-act="st" data-id="${r.id}" data-s="received">Mottagen</button>`}
    <button class="icon-btn" data-act="st" data-id="${r.id}" data-s="cancelled" aria-label="Ta bort ${r.name}" title="Ta bort">${icon('close', 18)}</button></div>`;
  const view = () => {
    const want = list.filter((r) => r.status === 'requested'); const ord = list.filter((r) => r.status === 'ordered');
    if (preview) {
      const mt = mailtoUrl(info.order_email, preview.subject, preview.body);
      return html`<h3>Beställning till ${info.order_email || 'leverantören'}</h3>
        ${info.order_email ? '' : html`<div class="banner">Ingen leverantörsadress är inställd (Admin > Inställningar). Kopiera texten och skicka den själv.</div>`}
        ${mt.truncated ? html`<div class="banner">Beställningen är lång: e-postlänken klipptes. Använd <b>Kopiera text</b> och klistra in i mejlet.</div>` : ''}
        <textarea readonly rows="10" style="width:100%;font:13px/1.5 ui-monospace,Consolas,monospace" id="ptext">${preview.body}</textarea>
        <div class="row wrap" style="margin-top:8px">${mt.url ? html`<a class="btn primary" href="${mt.url}" data-act="opened" data-native="1">${icon('share', 18)} Öppna i e-post</a>` : ''}<button class="btn" data-act="copy">${icon('copy', 18)} Kopiera text</button><span class="grow"></span>
          <button class="btn" data-act="back">Tillbaka</button><button class="btn primary" data-act="mark">Markera som beställda (${preview.count})</button></div>
        <div class="row wrap" style="margin-top:12px"><button class="btn primary big" data-act="tostock" ${sending ? 'disabled' : ''}>${icon('basket', 20)} ${sending ? 'Skickar…' : 'Skicka till lagret'}</button></div>
        <p class="muted" style="margin:6px 0 0">Skickar beställningen som e-post till lagret och ett SMS med bekräftelse till dig (om ditt mobilnummer är sparat). Delarna markeras som beställda.</p>
        <p class="muted" style="margin:6px 0 0">Appen skickar inget själv: e-posten öppnas i ditt eget program. Tryck <b>Markera som beställda</b> när den är skickad.</p>`;
    }
    return html`<div class="stack" style="gap:12px">
      <div><h3>Att beställa <span class="muted">${want.length}</span></h3>${want.length ? html`<div class="list">${want.map(row)}</div>` : html`<div class="empty" style="padding:10px">Inget väntar. Lägg till delar från en besiktning eller med <b>Beställ del</b>.</div>`}
        ${want.length ? html`<div class="row" style="margin-top:8px"><button class="btn primary big" data-act="order">${icon('basket', 20)} Skicka beställning (${want.length})</button></div>` : ''}</div>
      ${ord.length ? html`<div><h3>Beställda - väntar på leverans <span class="muted">${ord.length}</span></h3><div class="list">${ord.map(row)}</div></div>` : ''}</div>`;
  };
  const draw = (dlg) => { box = dlg; dlg.querySelector('#ol').innerHTML = view().__raw; };
  const remove = async (id) => {
    if (!leaving.has(id)) return;
    clearTimeout(leaving.get(id));
    try { await api.parts.setStatus(id, 'cancelled'); changed = true; await load(); } catch (err) { toast(err.message, { error: true }); }
    leaving.delete(id);
    if (box && box.isConnected) draw(box);
  };
  const removeAll = async () => { for (const id of [...leaving.keys()]) await remove(id); };
  await openDialog({
    wide: true,
    body: html`<div class="row"><h2 class="grow">${icon('basket', 22)} Beställningar</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div><div id="ol"></div>`,
    on: {
      st: async (el, e, c) => {
        const { id, s } = el.dataset;
        if (s === 'cancelled') { leaving.set(id, setTimeout(() => remove(id), 8000)); return draw(c.dlg); }
        try { await api.parts.setStatus(id, s); changed = true; await load(); draw(c.dlg); } catch (err) { toast(err.message, { error: true }); }
      },
      undo: (el, e, c) => { clearTimeout(leaving.get(el.dataset.id)); leaving.delete(el.dataset.id); draw(c.dlg); },
      order: async (el, e, c) => {
        await removeAll();
        const want = list.filter((r) => r.status === 'requested');
        preview = buildOrder({ company: info.order_company, requests: want, signer: (ctx.user && ctx.user.display_name) || '' }); draw(c.dlg);
      },
      back: (el, e, c) => { preview = null; draw(c.dlg); },
      copy: async (el, e, c) => { try { await navigator.clipboard.writeText(preview.body); toast('Texten är kopierad'); } catch { const t = c.dlg.querySelector('#ptext'); t.focus(); t.select(); toast('Markera och kopiera texten.'); } },
      opened: () => toast('E-posten öppnas i ditt program. Markera som beställda när den är skickad.', { ms: 4500 }),
      tostock: async (el, e, c) => {
        if (sending || !preview) return; sending = true; draw(c.dlg);
        try {
          const want = list.filter((r) => r.status === 'requested');
          const lines = mergeRequests(want).map((r) => ({ qty: r.qty, part_number: r.part_number || '', name: r.name, machine: [...r.machines].filter(Boolean).join(', '), note: r.note || '' }));
          const r = await api.mail.orderParts(lines);
          for (const id of preview.ids) await api.parts.setStatus(id, 'ordered');
          changed = true; preview = null; await load();
          toast(`Beställningen ${r.ref} är skickad till lagret${r.sms ? ' och en SMS-bekräftelse är på väg till dig' : ' (inget SMS: spara ditt mobilnummer för att få bekräftelse)'}.`, { ms: 6000 });
        } catch (err) { toast(err.message, { error: true }); }
        sending = false; draw(c.dlg);
      },
      mark: async (el, e, c) => {
        try { for (const id of preview.ids) await api.parts.setStatus(id, 'ordered'); changed = true; preview = null; await load(); draw(c.dlg); toast('Markerade som beställda'); }
        catch (err) { toast(err.message, { error: true }); }
      },
    },
    onOpen: (dlg) => draw(dlg),
  });
  await removeAll();               // closing the list does not bring a removed part back
  return changed;
}
export { REQ_STATUS, validEmail };
