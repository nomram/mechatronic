// The machine page for logged-in staff: overview, availability, history, service due, inspections. Reached by scanning
// the QR label (#/m/IC325-1) or from the list. Tabs are routes: #/m/<number>/<tab>[/<id>].
import { html, raw, delegate, $, formField, labelUrl, modelPic, fmtDate, fmtDateTime } from '../util.js';
import { icon, openDialog, confirmDialog, toast } from '../ui.js';
import { stateLabel, daysRemainingLabel } from '../../modules/availability.js';
import { formatRange, isoToStockholm, stockholmToIso, todayStockholm } from '../../modules/calendar-range.js';
import { rentalDays } from '../../modules/range-pick.js';
import { dueTasks, sortDue, latestHours, oddHours, STATUS_LABEL } from '../../modules/service-due.js';
import { describeInterval } from '../../modules/seed-service.js';
import { progress, isLocked, lockLabel, nextOpenIndex, itemLocked, itemEditable, canFinish, isLive, resultOf, countResults, maySign, RESULT_LABEL, STATUS_LABEL as INSP_STATUS } from '../../modules/checklist.js';
import { REQ_STATUS as PARTS_STATUS } from '../../modules/parts-order.js';
import { activeService, endService, openStartService, openPartRequest, openOrderDialog, startInspection, finishInspection, cancelInspection } from '../inspection-actions.js';
import { shareLinks } from '../../modules/contact-links.js';
import { openEventDialog } from './event-dialog.js';
import { optionsOf } from '../../modules/booking-extras.js';
import { equipmentOn, hostOf, takesEquipment, gearManuals, connectNotes, locked, lockText } from '../../modules/equipment.js';
import { openConnectDialog, disconnect } from '../equipment-ui.js';
import { changedFields, clashing, sameSerial } from '../../modules/machine-edit.js';
import { galleryPanel } from '../machine-gallery.js';
import { modelStrip } from '../model-strip.js';
import { specCard } from '../spec-card.js';
import { model3dPanel } from '../model3d.js';
import { warmManual } from '../prefetch.js';
import * as logger from '../logger.js';
import { osmLink, cleanPoint } from '../../modules/geo.js';

const TABS = [['', 'Översikt'], ['tillganglighet', 'Tillgänglighet'], ['historik', 'Historik'], ['service', 'Service'], ['besiktning', 'Besiktning']];
const addDaysIso = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const KIND_LABEL = { rental: 'Uthyrning', service: 'Service', reserved: 'Reserverad' };

export async function render(ctx) {
  const { api } = ctx;
  const number = ctx.parts[1];
  const tab = ctx.parts[2] || '';
  const m = await api.machines.get(number);
  if (!m) return { title: 'Hittades inte', html: html`<div class="empty stack"><h1>Maskinen finns inte</h1><p>Numret ${number} hittades inte.</p><div><a class="btn" href="#/maskiner">Till maskinerna</a></div></div>` };

  const fleet = await api.machines.list().catch(() => []);
  const self = fleet.find((x) => x.id === m.id) || { ...m, model_category: m.model && m.model.category };
  const isGear = self.model_category === 'utrustning';
  const onIt = isGear ? [] : equipmentOn(fleet, m.id);                 // what sits on this machine
  const sitsOn = isGear ? hostOf(fleet, self) : null;                   // the machine this equipment sits on
  const fixed = locked(self);                                           // built on that machine
  const header = html`<div class="stack" style="gap:14px">
    <div class="page-head machine-head">
      <div class="head-pics">${modelPic(m.model_code, { alt: m.model_code, size: 72 })}${sitsOn ? html`<a class="head-host" href="#/m/${encodeURIComponent(sitsOn.number)}" title="Sitter på ${sitsOn.number}: öppna" aria-label="Öppna ${sitsOn.number}">${modelPic(sitsOn.model_code, { alt: sitsOn.model_code, size: 44 })}</a>` : ''}${onIt.map((g) => html`<span class="head-gear"><a class="gear-link" href="#/m/${encodeURIComponent(g.number)}" title="Öppna ${g.number}" aria-label="Öppna ${g.number}">${modelPic(g.model_code, { alt: g.model_code, size: 44 })}</a>${locked(g) ? html`<span class="gear-lock" title="${lockText(g)}">${icon('lock', 11)}</span>` : html`<button type="button" class="gear-x" data-act="unequip" data-id="${g.id}" aria-label="Koppla loss ${g.number}" title="Koppla loss ${g.number}">${icon('close', 12)}</button>`}</span>`)}</div>
      <div class="grow"><div class="sub">${m.model ? m.model.name : m.model_code}${m.model && m.model.manufacturer ? ' · ' + m.model.manufacturer : ''}</div><h1>${m.number}</h1>${m.name ? html`<div class="muted">${m.name}</div>` : ''}
        ${onIt.length ? html`<div class="muted small">Utrustad med ${onIt.map((g) => g.model_name || g.model_code).join(' + ')}</div>` : ''}
        ${onIt.filter(locked).map((g) => html`<div class="lock-note">${icon('lock', 15)}<span><b>${g.model_name || g.model_code}</b>: ${lockText(g)}</span></div>`)}
        ${isGear || !takesEquipment(fleet, self) ? '' : html`<div><button type="button" class="btn sm equip-plus" data-act="equip" title="Koppla utrustning till ${m.number}">${icon('add', 16)} Koppla utrustning</button></div>`}
        ${isGear && fixed ? html`<div class="lock-note">${icon('lock', 15)}<span>${sitsOn ? html`Sitter fast på <a href="#/m/${encodeURIComponent(sitsOn.number)}">${sitsOn.number}</a>. ` : ''}${lockText(self)}</span></div>` : isGear ? html`<div class="equip-line">${sitsOn ? html`Sitter på <a href="#/m/${encodeURIComponent(sitsOn.number)}">${sitsOn.number}</a> <button type="button" class="btn text sm" data-act="unequip" data-id="${m.id}">Koppla loss</button><button type="button" class="btn text sm" data-act="equip">Flytta</button>` : html`Ledig, sitter inte på någon maskin. <button type="button" class="btn sm" data-act="equip">${icon('add', 16)} Koppla till maskin</button>`}</div>` : ''}</div>
      ${m.archived_at ? html`<span class="badge danger">Arkiverad</span>` : ''}
      <button class="btn" data-act="callmachine">${icon('phone', 18)} Samtal</button>
      <a class="btn" href="#/assistent?maskin=${encodeURIComponent(m.number)}">${icon('spark', 18)} Fråga om den</a>
      <span class="badge ${m.availability.state === 'ledig' ? 'ok' : m.availability.state === 'service' ? 'service' : 'rental'}"><span class="dot"></span>${stateLabel(m.availability)}${m.availability.days_remaining ? ' · ' + daysRemainingLabel(m.availability.days_remaining) : ''}</span></div>
    <nav class="tabs" aria-label="Maskinflikar">${TABS.map(([k, l]) => html`<a href="#/m/${encodeURIComponent(m.number)}${k ? '/' + k : ''}" aria-current="${(tab || '') === k || (k === 'besiktning' && tab === 'besiktning') ? 'page' : 'false'}">${l}</a>`)}</nav></div>`;

  const views = { '': overview, tillganglighet: availabilityTab, historik: historyTab, service: serviceTab, besiktning: inspectionTab, etikett: labelTab };
  const view = (views[tab] || overview)(ctx, m, fleet);
  const done = await view;
  return {
    title: m.number,
    html: tab === 'etikett' ? done.html : html`<div class="stack"><a class="back sticky" href="#/maskiner" title="Tillbaka till maskinerna (Esc)">${icon('back', 16)} Maskiner</a>${header}${done.html}</div>`,
    mount: (root, c) => {
      delegate(root, {
        equip: async () => { if (await openConnectDialog({ api, machines: fleet, machine: self })) ctx.refresh(); },
        unequip: async (el) => { const g = fleet.find((x) => x.id === el.dataset.id); if (g && await disconnect(api, g)) ctx.refresh(); },
        callmachine: async () => { const { openCallWindow } = await import('../call.js'); openCallWindow({ api, user: ctx.user, machine: { id: m.id, number: m.number } }); } });
      // what is most likely tapped next is loaded now, in idle time: the model's manual (key, block list, reader) and its extra documents
      if (m.model && m.model.manual_path) warmManual(api, m.model_code);
      return done.mount && done.mount(root, c);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
async function overview(ctx, m, fleet = []) {
  const { api } = ctx;
  const url = labelUrl(m.public_token);          // what customers get: the random token, never the number
  const onIt = m.model && m.model.category === 'utrustning' ? [] : equipmentOn(fleet, m.id);   // what sits on this machine: its manuals are shown next to this one's
  const f = (k) => m[k] || '';
  // everything this page shows is asked at the same time (it used to be six waits in a row); the model's spare parts list, circuits ... are `docs`.
  // For mechanics only (the public QR page never loads these): notes from the running inspection and parts waiting to be ordered for this machine
  const [users, gallery, docs, gearDocs, notes, wanted, running] = await Promise.all([
    ctx.isAdmin ? api.users.list().catch(() => []) : [],
    galleryPanel(ctx, m),
    api.documents.list(m.model_code).catch(() => []),
    // the manuals of what is connected (they follow the pairs: disconnect and they are gone from here)
    onIt.length ? Promise.all([api.models.list().catch(() => []), ...onIt.map((g) => api.documents.list(g.model_code).catch(() => []))]).then(([models, ...lists]) => gearManuals(onIt, models, lists)) : [],
    api.inspections.notes().then((l) => l.filter((n) => n.machine_id === m.id)).catch(() => []),
    api.parts.list({ status: ['requested', 'ordered'] }).then((l) => l.filter((p) => p.machine_id === m.id)).catch(() => []),
    api.inspections.board().then((l) => l.filter((i) => i.machine_id === m.id && isLive(i))).catch(() => [])]);
  // a piece of equipment (tillbehör) lists the machines it goes with - the ones whose model can be booked together with it - and can start a booking of such a machine with it ticked
  const self = fleet.find((x) => x.id === m.id);
  const partners = self && self.model_category === 'utrustning' ? fleet.filter((x) => x.model_category !== 'utrustning' && !x.archived_at && optionsOf({ options: x.model_options }).items.some((i) => i.model === m.model_code)) : [];
  const inspUrl = (id) => `#/m/${encodeURIComponent(m.number)}/besiktning/${id}`;
  const strip = modelStrip(m.model_code, m.number);           // extra product pictures of the model (scroll sideways), for models that have them
  const model3d = model3dPanel(m.model_code);                // a picture with a 3D button for models that have a 3D model; nothing is fetched until it is pressed
  return {
    html: html`<div class="stack">
      <div class="act-panel">
        <button class="btn primary big act-main" data-act="incoming">${icon('checklist', 20)} Maskin inkommen - starta besiktning</button>
        <div class="act-grid">
        ${m.model && (m.model.manual_path || m.model.manual_url) ? html`<a class="btn big" href="${m.model.manual_path ? '#/manual/' + encodeURIComponent(m.model_code) : m.model.manual_url}" ${m.model.manual_path ? '' : html`target="_blank" rel="noopener noreferrer"`}>${icon('book', 20)} Manual</a>` : ''}
        ${docs.map((d) => html`<a class="btn big" href="#/manual/${encodeURIComponent(d.code)}">${icon('book', 20)} ${d.title}</a>`)}
        ${gearDocs.map((d) => html`<a class="btn big" href="${d.href}" ${d.external ? html`target="_blank" rel="noopener noreferrer"` : ''}>${icon('book', 20)} ${d.label}</a>`)}
        ${locked(self) ? '' : html`<button class="btn big" data-act="rent">${icon('basket', 20)} Hyr ut</button>`}
        <button class="btn big" data-act="svc">${icon('wrench', 20)} Service</button>
        ${locked(self) ? '' : html`<button class="btn big" data-act="book">${icon('calendar', 20)} Boka</button>`}
        <button class="btn big" data-act="share">${icon('share', 20)} Dela</button>
        <a class="btn big" href="#/m/${encodeURIComponent(m.number)}/etikett">${icon('qr', 20)} QR-etikett</a>
        </div>
      </div>
      ${partners.length ? html`<section class="panel" id="fits"><div class="panel-head">${icon('machine', 20)}<h2>Passar bra med</h2><span class="count">${partners.length}</span><span class="grow"></span><span class="muted small">Hyr maskinen tillsammans med ${m.number}</span></div>
        ${partners.map((p) => html`<div class="item"><a class="grow plain" href="#/m/${encodeURIComponent(p.number)}"><span class="title">${p.number}</span> <span class="muted">${p.name || p.model_name}</span> <span class="badge ${(p.availability || {}).state === 'ledig' ? 'ok' : (p.availability || {}).state === 'service' ? 'service' : 'rental'}"><span class="dot"></span>${stateLabel(p.availability || { state: 'ledig' })}</span></a>
          <button class="btn sm primary" data-act="rentwith" data-id="${p.id}">${icon('basket', 16)} Hyr ut med ${m.number}</button></div>`)}</section>` : ''}
      ${running.length || notes.length || wanted.length ? html`<section class="panel"><div class="panel-head">${icon('wrench', 20)}<h2>Pågående arbete</h2><span class="grow"></span><span class="muted small">Syns bara för mekaniker</span></div>
        ${running.map((i) => html`<a class="item" href="${inspUrl(i.id)}">${icon('checklist', 20)}<span class="grow"><span class="title">${i.name}</span> <span class="badge ${i.status === 'paused' ? 'service' : ''}">${INSP_STATUS[i.status]}</span>${i.faults ? html` <span class="badge danger">${i.faults} fel</span>` : ''}<br><span class="muted small">Mottagen ${fmtDateTime(i.created_at)}${i.started_by_name ? ' av ' + i.started_by_name : ''} · ${i.done}/${i.total} signerade</span></span>${icon('next', 16)}</a>`)}
        ${notes.map((n) => html`<a class="item top" href="${inspUrl(n.inspection_id)}">${icon(n.fault ? 'warn' : 'note', 20)}<span class="grow"><div class="title">${n.fault ? html`<span class="badge danger">Fel</span> ` : ''}${n.note}</div><div class="muted small">${n.label}</div><div class="muted small">${n.by_name || ''} ${n.at ? fmtDateTime(n.at) : ''}</div></span></a>`)}
        ${wanted.length ? html`<div class="item">${icon('basket', 20)}<div class="grow row wrap" style="gap:6px">${wanted.map((p) => html`<span class="badge ${p.status === 'ordered' ? 'service' : ''}">${p.qty} × ${p.part_number ? p.part_number : p.name} · ${PARTS_STATUS[p.status]}</span>`)}</div></div>` : ''}</section>` : ''}
      ${gallery.html}
      ${strip ? strip.html : ''}
      ${model3d ? model3d.html : ''}
      ${specCard(m.model ? { ...m.model, code: m.model_code } : null)}
      <div class="row wrap" style="align-items:flex-start;gap:16px">
        <div class="card grow" style="min-width:280px">
          <h2 style="margin-bottom:12px">Uppgifter</h2>
          <form id="mf" class="stack" style="gap:12px" data-warn>
            <label class="field"><span>Namn</span><input type="text" name="name" value="${f('name')}" maxlength="80"><span class="muted small">Syns på QR-sidan. Skriv inte kundnamn här.</span></label>
            <div class="row wrap"><label class="field grow"><span>Serienummer</span><input type="text" name="serial" value="${f('serial')}" maxlength="80"></label>
              <label class="field grow"><span>Ordernummer</span><input type="text" name="order_number" value="${f('order_number')}" maxlength="80"></label></div>
            <label class="field"><span>Ansvarig mekaniker</span><select name="assigned_to" ${ctx.isAdmin ? '' : 'disabled'}><option value="">Alla mekaniker (standard)</option>
              ${users.filter((u) => u.role !== 'pending' && u.active).map((u) => html`<option value="${u.id}" ${u.id === m.assigned_to ? 'selected' : ''}>${u.display_name || u.email}</option>`)}</select></label>
            <label class="field"><span>Anteckningar</span><textarea name="notes" maxlength="4000">${f('notes')}</textarea></label>
            <div class="row"><button class="btn primary" type="submit">Spara</button>
              ${ctx.isAdmin ? html`<button type="button" class="btn danger" data-act="archive" style="margin-left:auto">${m.archived_at ? 'Återställ' : 'Arkivera'}</button>` : ''}</div>
          </form>
        </div>
        <div class="card" style="text-align:center;min-width:220px"><div id="qr" style="display:inline-block;padding:8px;background:#fff;border-radius:8px"></div>
          <div class="muted" style="margin-top:8px;word-break:break-all;max-width:200px">${url}</div>
          <dl class="kv" style="margin-top:12px;text-align:left;grid-template-columns:80px 1fr"><dt>Modell</dt><dd>${m.model ? m.model.name : m.model_code}</dd><dt>Verkstad</dt><dd>${m.workshop_name || '-'}</dd>
            <dt>Tillbehör</dt><dd>${m.accessories && m.accessories.length ? m.accessories.join(', ') : '-'}</dd></dl></div>
      </div>
      <section class="card" id="place" aria-label="Plats">
        <div class="row wrap"><h2 class="grow">Plats</h2><button class="btn" type="button" data-act="map" id="mapbtn">${icon('pin', 18)} ${m.lat !== null && m.lat !== undefined ? 'Visa på kartan' : 'Välj på kartan'}</button></div>
        <div class="muted" id="placeinfo">${m.location_text ? html`<b>${m.location_text}</b>` : 'Ingen plats angiven.'}${m.location_at ? ` · uppdaterad ${new Date(m.location_at).toLocaleDateString('sv-SE')}` : ''}${m.location_source === 'gps' ? ' · från GPS' : ''}</div>
        <div id="mapwrap" class="stack hidden" style="margin-top:12px">
          <div class="row wrap"><label class="field grow" style="min-width:200px"><span>Var står maskinen?</span><input type="text" id="loc" maxlength="200" value="${m.location_text || ''}" placeholder="t.ex. Lager Solna, Storgatan 1 eller byggplats Kista"></label>
            <button class="btn" type="button" data-act="findplace">${icon('search', 18)} Sök på kartan</button></div>
          <div id="osm" class="osm-box" style="height:320px"></div>
          <div class="row wrap"><span class="muted grow" id="maphint">Klicka på kartan för att sätta nålen. Kartan hämtas från OpenStreetMap först nu.</span>
            <a class="btn hidden" id="osmlink" href="#" target="_blank" rel="noopener noreferrer">Öppna i OpenStreetMap</a>
            <button class="btn" type="button" data-act="clearpin">Ta bort nål</button><button class="btn primary" type="button" data-act="saveplace">Spara plats</button></div>
        </div>
      </section>
    </div>`,
    mount(root) {
      gallery.mount(root);
      if (model3d) model3d.mount(root);
      if (strip) strip.mount(root);
      try { if (window.QRCode) new window.QRCode($('#qr', root), { text: url, width: 168, height: 168, correctLevel: window.QRCode.CorrectLevel.M }); } catch { /* the label page works without it */ }
      // the map: nothing is fetched from OpenStreetMap until the button is pressed
      let osm = null; let pt = m.lat !== null && m.lat !== undefined ? { lat: m.lat, lng: m.lng } : null;
      const syncLink = () => { const l = $('#osmlink', root); if (pt) { l.href = osmLink(pt.lat, pt.lng); l.classList.remove('hidden'); } else l.classList.add('hidden'); };
      const hint = (t) => { $('#maphint', root).textContent = t; };
      const stopMap = () => { if (osm) osm.destroy(); osm = null; };
      delegate(root, {
        map: async () => {
          const wrap = $('#mapwrap', root);
          if (!wrap.classList.contains('hidden')) { wrap.classList.add('hidden'); stopMap(); return; }
          wrap.classList.remove('hidden');
          try { const { createMap } = await import('../osm-map.js'); osm = createMap($('#osm', root), { lat: pt && pt.lat, lng: pt && pt.lng, editable: true, onPick: (p) => { pt = p; syncLink(); hint('Nålen är flyttad. Tryck på Spara plats för att behålla den.'); } }); syncLink(); }
          catch (e) { logger.warn('Kartan kunde inte öppnas:', e && e.message); hint('Kartan kunde inte laddas.'); }
        },
        findplace: async () => {
          const q = $('#loc', root).value.trim(); if (!q) return toast('Skriv en adress eller plats först.', { error: true });
          hint('Söker…');
          try {
            const { findPlace } = await import('../osm-map.js'); const r = await findPlace(q);
            if (!r) return hint('Hittade ingenting. Klicka på kartan i stället, eller skriv en tydligare adress.');
            pt = { lat: Math.round(r.lat * 1e6) / 1e6, lng: Math.round(r.lng * 1e6) / 1e6 }; if (osm) osm.setPin(pt.lat, pt.lng, { zoomTo: 16 }); syncLink();
            hint('Hittade: ' + r.label.slice(0, 120) + ' - kontrollera nålen och tryck på Spara plats.');
          } catch (e) { hint(e.message || 'Sökningen misslyckades.'); }
        },
        clearpin: () => { pt = null; if (osm) osm.setPin(null, null); syncLink(); hint('Nålen är borttagen. Tryck på Spara plats för att spara.'); },
        saveplace: async () => {
          try {
            const p = pt ? cleanPoint(pt.lat, pt.lng) : { lat: null, lng: null };
            await api.machines.update(m.id, { location_text: $('#loc', root).value, lat: p.lat, lng: p.lng });
            toast('Platsen är sparad'); ctx.refresh();
          } catch (e) {
            // a database that has not had the location update yet answers with a column error: say what to do instead of showing it
            toast(/location_text|lat|lng|schema cache|column/i.test(String(e && e.message)) ? 'Databasen har inte platsfunktionen än. En administratör behöver köra den uppdaterade supabase/schema.sql.' : e.message, { error: true });
          }
        },
      });
      // only what was changed here is sent: a colleague may have written something else in the meantime
      const FIELDS = { name: 'Namn', serial: 'Serienummer', order_number: 'Ordernummer', notes: 'Anteckningar', ...(ctx.isAdmin ? { assigned_to: 'Ansvarig mekaniker' } : {}) };
      const opened = Object.fromEntries(Object.keys(FIELDS).map((k) => [k, m[k] ?? '']));
      $('#mf', root).addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.target;
        const v = formField(form);
        const after = Object.fromEntries(Object.keys(FIELDS).map((k) => [k, v[k] ?? '']));
        const changed = changedFields(opened, after);
        if (!changed.length) return toast('Inget är ändrat.');
        try {
          api.cache?.clear();
          const now = await api.machines.get(m.number);
          const clash = now ? clashing(opened, now, after) : [];
          if (clash.length && !(await confirmDialog({ title: 'Någon annan har ändrat under tiden', text: `${clash.map((k) => FIELDS[k]).join(', ')} har ändrats av någon annan sedan du öppnade sidan. Vill du skriva över det?`, ok: 'Skriv över', cancel: 'Avbryt', danger: true }))) { form.dataset.dirty = '1'; return; }
          const twins = changed.includes('serial') ? sameSerial(await api.machines.list(), after.serial, m.id) : [];
          if (twins.length && !(await confirmDialog({ title: 'Serienumret finns redan', text: `${twins.map((x) => x.number).join(', ')} har samma serienummer. Spara ändå?`, ok: 'Spara ändå', cancel: 'Avbryt' }))) { form.dataset.dirty = '1'; return; }
          await api.machines.update(m.id, Object.fromEntries(changed.map((k) => [k, k === 'assigned_to' ? after[k] || null : after[k]])));
          for (const k of changed) opened[k] = after[k];
          toast('Sparat');
        } catch (err) { form.dataset.dirty = '1'; toast(err.message, { error: true }); }
      });
      delegate(root, {
        incoming: async () => {
          const templates = await api.inspections.templates();
          const t = templates.find((x) => x.kind === 'incoming') || templates[0];
          if (!t) return toast('Det finns ingen besiktningsmall.', { error: true });
          await startInspection(ctx, m, t);
        },
        book: async () => { const ms = await api.machines.list(); if (await openEventDialog({ api, machines: ms, machineId: m.id })) ctx.refresh(); },
        rent: async () => { const ms = await api.machines.list(); if (await openEventDialog({ api, machines: ms, machineId: m.id, kind: 'rental' })) ctx.refresh(); },
        rentwith: async (el) => { const ms = await api.machines.list(); const p = ms.find((x) => x.id === el.dataset.id); if (p && await openEventDialog({ api, machines: ms, machineId: p.id, kind: 'rental', withItems: [m.model_code] })) ctx.refresh(); },
        svc: async () => { const ms = await api.machines.list(); if (await openEventDialog({ api, machines: ms, machineId: m.id, kind: 'service' })) ctx.refresh(); },
        share: async () => {
          const s = shareLinks({ number: m.number, url });
          if (navigator.share) { try { await navigator.share({ title: `Maskin ${m.number}`, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
          try { await navigator.clipboard.writeText(url); toast('Länken är kopierad'); } catch { toast(url); }
        },
        archive: async () => {
          if (await confirmDialog({ title: m.archived_at ? 'Återställa maskinen?' : 'Arkivera maskinen?', text: 'Maskinen raderas inte. Numret används aldrig igen och historiken finns kvar.', ok: m.archived_at ? 'Återställ' : 'Arkivera', danger: !m.archived_at })) {
            await api.machines.archive(m.id, !m.archived_at); ctx.refresh();
          }
        },
      });
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
async function availabilityTab(ctx, m) {
  const { api } = ctx;
  const from = new Date(Date.now() - 60 * 864e5).toISOString(); const to = new Date(Date.now() + 400 * 864e5).toISOString();
  const events = (await api.events.list({ from, to })).filter((e) => e.machine_id === m.id).sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  const a = m.availability;
  const rentInfo = (e) => {                      // a rental also says how many days it is: every day, minus weekends and public holidays
    if (e.kind !== 'rental' || e.cancelled_at) return '';
    const a = isoToStockholm(e.starts_at).date; let b = isoToStockholm(e.ends_at); b = b.time === '00:00' && b.date > a ? addDaysIso(b.date, -1) : b.date;
    const r = rentalDays(a, b);
    return r.freeDays ? ` · ${r.rentDays} hyresdagar (${r.days} dagar − ${r.freeDays} helg- och röda dagar)` : ` · ${r.days} ${r.days === 1 ? 'hyresdag' : 'hyresdagar'}`;
  };
  const row = (e) => html`<div class="${e.cancelled_at ? 'muted' : ''}" data-act="ev" data-id="${e.id}" style="cursor:pointer">
      <span class="badge ${e.kind === 'rental' ? 'rental' : e.kind === 'service' ? 'service' : ''}">${KIND_LABEL[e.kind]}</span>
      <div class="grow"><div style="${e.cancelled_at ? 'text-decoration:line-through' : ''}">${formatRange(e)}</div><div class="muted">${e.title || ''}${rentInfo(e)}</div></div>
      ${e.cancelled_at ? html`<span class="badge">Avbokad</span>` : html`<span class="row-actions"><button type="button" class="icon-btn" data-act="ev" data-id="${e.id}" aria-label="Ändra bokningen" title="Ändra">${icon('edit', 18)}</button><button type="button" class="icon-btn" data-act="evdel" data-id="${e.id}" aria-label="Ta bort bokningen" title="Ta bort">${icon('trash', 18)}</button></span>`}</div>`;
  return {
    html: html`<div class="stack">
      <div class="card flat"><div class="row wrap"><div class="grow"><div style="font-size:22px;font-weight:500">${stateLabel(a)}${a.days_remaining ? ' · ' + daysRemainingLabel(a.days_remaining) : ''}</div>
        <div class="muted">${a.inspecting ? 'Ledig när besiktningen är klar' : a.until ? 'Ledig igen ' + fmtDate(a.until) : a.next_start ? 'Nästa bokning ' + fmtDate(a.next_start) : 'Inga kommande bokningar'}</div></div>
        <button class="btn primary" data-act="book">${icon('add', 18)} Ny bokning</button></div></div>
      ${events.length ? html`<div class="card"><div class="list">${events.map(row)}</div></div>` : html`<div class="empty">Inga bokningar de senaste 60 dagarna eller kommande året.</div>`}
    </div>`,
    mount(root) {
      delegate(root, {
        book: async () => { const ms = await api.machines.list(); if (await openEventDialog({ api, machines: ms, machineId: m.id })) ctx.refresh(); },
        ev: async (el, e0) => { e0.stopPropagation(); const e = events.find((x) => x.id === el.dataset.id); const ms = await api.machines.list(); if (await openEventDialog({ api, machines: ms, event: e })) ctx.refresh(); },
        evdel: async (el, e0) => {
          e0.stopPropagation(); const e = events.find((x) => x.id === el.dataset.id); if (!e) return;
          if (!(await confirmDialog({ title: 'Ta bort bokningen?', text: `${formatRange(e)}${e.title ? ' · ' + e.title : ''}. Den försvinner från kalendern; raden finns kvar i loggen som avbokad.`, ok: 'Ta bort', danger: true }))) return;
          try { await api.events.cancel(e.id); toast('Bokningen är borttagen'); ctx.refresh(); } catch (err) { toast(err.message || 'Det gick inte att ta bort bokningen.', { error: true }); }
        },
      });
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
async function historyTab(ctx, m) {
  const { api } = ctx;
  const [records, inspections] = await Promise.all([api.service.records(m.id), api.inspections.list(m.id)]);
  const items = [
    ...records.map((r) => ({ at: r.done_at, kind: 'service', r })),
    ...inspections.map((i) => ({ at: i.created_at, kind: 'insp', i })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at));
  const replaced = new Set(records.map((r) => r.corrects_id).filter(Boolean));
  const recordRow = (r) => { const old = replaced.has(r.id); return html`<div class="${old ? 'replaced' : ''}">${icon('wrench', 22)}<div class="grow"><div class="what">${r.task}</div>
      <div class="muted">${fmtDateTime(r.done_at)}${r.done_by_name ? ' · ' + r.done_by_name : ''}${r.operating_hours != null ? ' · ' + r.operating_hours + ' h' : ''}</div>${r.note ? html`<div>${r.note}</div>` : ''}</div>
      ${old ? html`<span class="badge">Rättad</span>` : html`${r.corrects_id ? html`<span class="badge">Rättelse</span>` : ''}<button class="btn text sm" data-act="fix" data-id="${r.id}">Rätta</button>`}</div>`; };
  return {
    html: html`<div class="stack">
      <div class="row wrap"><div class="grow muted">Allt som gjorts på maskinen. Poster raderas aldrig: tryck <b>Rätta</b> om något blev fel.</div><button class="btn primary" data-act="add">${icon('add', 18)} Ny serviceanteckning</button></div>
      ${items.length ? html`<div class="card"><div class="list">${items.map((x) => x.kind === 'service' ? recordRow(x.r)
        : html`<a class="${x.i.status === 'cancelled' ? 'replaced' : ''}" href="#/m/${encodeURIComponent(m.number)}/besiktning/${x.i.id}" style="color:inherit;text-decoration:none">${icon('checklist', 22)}<div class="grow"><div class="what">${x.i.name}</div><div class="muted">${fmtDateTime(x.i.created_at)} · ${INSP_STATUS[x.i.status] || x.i.status}${x.i.cancel_reason ? ': ' + x.i.cancel_reason : ''}</div></div></a>`)}</div></div>` : html`<div class="empty">Ingen historik än.</div>`}
    </div>`,
    mount(root) {
      delegate(root, {
        add: async () => { if (await serviceRecordDialog(ctx, m, null, { records })) ctx.refresh(); },
        fix: async (el) => { if (await serviceRecordDialog(ctx, m, null, { records, correct: records.find((r) => r.id === el.dataset.id) })) ctx.refresh(); },
      });
    },
  };
}

async function serviceRecordDialog(ctx, m, task, { records = [], correct = null } = {}) {
  let saved = false;
  const stamp = isoToStockholm(correct ? correct.done_at : new Date().toISOString());
  await openDialog({
    body: html`<h2>${correct ? 'Rätta posten' : task ? 'Markera som utförd' : 'Ny serviceanteckning'}</h2>
      ${correct ? html`<p class="muted" style="margin:0">Den gamla posten finns kvar, markerad som rättad.</p>` : ''}
      <form id="rf" class="stack" style="gap:14px">
        <label class="field"><span>Vad gjordes?</span><input type="text" name="task" maxlength="400" value="${correct ? correct.task : task ? task.task : ''}" required ${task ? 'readonly' : ''}></label>
        <div class="row wrap"><label class="field grow"><span>Datum och tid</span><input type="datetime-local" name="when" value="${stamp.date + 'T' + stamp.time}" min="2000-01-01T00:00" max="${todayStockholm()}T23:59"></label>
          <label class="field grow"><span>Driftstimmar (valfritt)</span><input type="number" name="hours" min="0" max="1000000" inputmode="numeric" value="${correct && correct.operating_hours != null ? correct.operating_hours : ''}"></label></div>
        <label class="field"><span>Anteckning</span><textarea name="note" maxlength="2000">${correct ? correct.note : ''}</textarea></label>
        <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Spara</button></div>
      </form>`,
    onSubmit: async (form, c) => {
      const v = formField(form);
      const hours = v.hours === '' ? null : Number(v.hours);
      // something done cannot have been done later than now: a mistyped year would put off the next service by decades
      if (v.when && Date.parse(stockholmToIso(v.when.slice(0, 10), v.when.slice(11, 16))) > Date.now() + 5 * 60000) return toast('Datumet ligger framåt i tiden. Ange när det gjordes.', { error: true });
      const prev = oddHours(hours, correct ? records.filter((r) => r.id !== correct.id) : records);
      if (prev !== null && !await confirmDialog({ title: 'Stämmer timmarna?', text: `Du skrev ${hours} h. Senast registrerat är ${prev} h.`, ok: 'Ja, spara', cancel: 'Ändra' })) return;
      await ctx.api.service.addRecord({ machine_id: m.id, task_id: correct ? correct.task_id : task ? task.id : null, corrects_id: correct ? correct.id : null,
        task: v.task, done_at: v.when ? stockholmToIso(v.when.slice(0, 10), v.when.slice(11, 16)) : undefined, operating_hours: hours, note: v.note });
      saved = true; toast(correct ? 'Posten är rättad' : 'Sparat i historiken'); c.close();
    },
  });
  return saved;
}

// ---------------------------------------------------------------------------------------------------------------------
async function serviceTab(ctx, m) {
  const { api } = ctx;
  const [tasks, records] = await Promise.all([api.service.tasks(m.model_code), api.service.records(m.id)]);
  const hoursNow = latestHours(records);
  const due = sortDue(dueTasks(tasks, records, { hoursNow }));
  const unverified = tasks.filter((t) => !t.verified).length;
  const cls = { overdue: 'danger', soon: 'service', ok: 'ok', never: '', first: '', hours: '', asneeded: '' };
  return {
    html: html`<div class="stack">
      ${unverified ? html`<div class="banner">${unverified} av ${tasks.length} servicepunkter är utdrag ur tillverkarens manual som <b>inte är kontrollerade än</b>. Kontrollera mot manualen (sidan visas vid varje punkt) och tryck Verifiera.</div>` : ''}
      ${hoursNow !== null ? html`<div class="muted">Senast registrerade driftstimmar: ${hoursNow} h</div>` : ''}
      ${due.length ? html`<div class="card"><div class="list">${due.map((d) => html`<div>
        <div class="grow"><div>${d.task.task}</div>
          <div class="muted">${describeInterval({ kind: d.task.kind, days: d.task.every_days, months: d.task.every_months, hours: d.task.every_hours })}${d.task.manual ? ` · ${d.task.manual}${d.task.page ? ' s. ' + d.task.page : ''}` : ''}${d.lastDone ? ` · senast ${fmtDate(d.lastDone)}` : ''}${d.nextDue ? ` · nästa ${d.nextDue}` : ''}${d.hoursLeft != null ? ` · ${d.hoursLeft} h kvar` : ''}</div></div>
        <span class="badge ${cls[d.status]}">${STATUS_LABEL[d.status]}</span>
        ${d.task.verified ? '' : html`<button class="btn text" data-act="verify" data-id="${d.task.id}" title="Kontrollerad mot manualen">Verifiera</button>`}
        <button class="btn" data-act="done" data-id="${d.task.id}">Utförd</button></div>`)}</div></div>` : html`<div class="empty">Det finns inga servicepunkter för modellen än.</div>`}
    </div>`,
    mount(root) {
      delegate(root, {
        done: async (el) => { const t = tasks.find((x) => x.id === el.dataset.id); if (await serviceRecordDialog(ctx, m, t, { records })) ctx.refresh(); },
        verify: async (el) => { await api.service.verify(el.dataset.id, true); toast('Markerad som kontrollerad'); ctx.refresh(); },
      });
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
async function inspectionTab(ctx, m) {
  const id = ctx.parts[3];
  return id ? inspectionView(ctx, m, id) : inspectionList(ctx, m);
}

async function inspectionList(ctx, m) {
  const { api } = ctx;
  const [list, templates] = await Promise.all([api.inspections.list(m.id), api.inspections.templates()]);
  const itemsBy = await api.inspections.itemsFor(list.map((i) => i.id));                // ONE question for all of them (it used to be two per inspection)
  const withProg = list.map((i) => { const items = itemsBy[i.id] || []; return { i, p: progress(items), f: countResults(items).fault }; });
  return {
    html: html`<div class="stack">
      <div class="row wrap"><div class="grow muted">Checklistor för maskinen. Varje punkt signeras med ditt namn och är låst 24 timmar efter signeringen. Besiktningen kan pausas och återupptas.</div>
        <button class="btn" data-act="tpl">${icon('edit', 18)} Mallar</button><button class="btn primary" data-act="start">${icon('add', 18)} Starta besiktning</button></div>
      ${withProg.length ? html`<div class="card"><div class="list">${withProg.map(({ i, p, f }) => html`<a href="#/m/${encodeURIComponent(m.number)}/besiktning/${i.id}" style="color:inherit;text-decoration:none">${icon('checklist', 22)}
        <div class="grow"><div>${i.name}</div><div class="muted">${fmtDateTime(i.created_at)} · ${p.done}/${p.total} signerade${f ? ` · ${f} fel` : ''}</div></div>
        <span class="badge ${i.status === 'done' ? 'ok' : i.status === 'paused' ? 'service' : ''}">${INSP_STATUS[i.status] || i.status}</span></a>`)}</div></div>` : html`<div class="empty">Ingen besiktning än. Starta en när maskinen kommit in.</div>`}
    </div>`,
    mount(root) {
      delegate(root, {
        start: async () => {
          const pick = await openDialog({
            body: html`<div class="row"><h2 class="grow">Starta besiktning</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
              <div class="stack" style="gap:8px">${templates.map((t) => html`<button class="btn big block" data-act="pick" data-id="${t.id}">${t.name} <span class="muted">(${t.items.length} punkter)</span></button>`)}</div>`,
            on: { pick: (el, e, c) => c.close(el.dataset.id) },
          });
          if (!pick) return;
          await startInspection(ctx, m, templates.find((t) => t.id === pick));
        },
        tpl: async () => { await templateManager(ctx, templates); ctx.refresh(); },
      });
    },
  };
}

async function templateManager(ctx, templates) {
  await openDialog({
    wide: true,
    body: html`<div class="row"><h2 class="grow">Besiktningsmallar</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      <p class="muted">En mall kan ändras i 24 timmar efter att den skapades. Sedan är den låst som betong - skapa då en ny mall.</p>
      <div class="list">${templates.map((t) => html`<div><div class="grow"><b>${t.name}</b><div class="muted">${t.items.length} punkter · ${lockLabel(t.created_at)}</div></div>
        <button class="btn" data-act="edit" data-id="${t.id}">${isLocked(t.created_at) ? 'Visa' : 'Ändra'}</button></div>`)}</div>
      <div class="actions"><button class="btn primary" data-act="new">${icon('add', 18)} Ny mall</button></div>`,
    on: {
      edit: async (el, e, c) => { c.close(); await templateEditor(ctx, templates.find((t) => t.id === el.dataset.id)); },
      new: async (el, e, c) => { c.close(); await templateEditor(ctx, null); },
    },
  });
}

async function templateEditor(ctx, t) {
  const locked = t ? isLocked(t.created_at) : false;
  await openDialog({
    body: html`<h2>${t ? t.name : 'Ny mall'}</h2>${t ? html`<p class="${locked ? 'banner' : 'muted'}">${locked ? 'Den här mallen är låst och kan inte ändras.' : lockLabel(t.created_at)}</p>` : ''}
      <form id="tf" class="stack" style="gap:14px">
        <label class="field"><span>Namn</span><input type="text" name="name" maxlength="80" value="${t ? t.name : ''}" required ${locked ? 'disabled' : ''}></label>
        <label class="field"><span>Typ</span><select name="kind" ${locked ? 'disabled' : ''}>${[['incoming', 'Inkommande'], ['predelivery', 'Före utlämning'], ['other', 'Annan']].map(([k, l]) => html`<option value="${k}" ${t && t.kind === k ? 'selected' : ''}>${l}</option>`)}</select></label>
        <label class="field"><span>Punkter (en per rad)</span><textarea name="items" rows="9" ${locked ? 'disabled' : ''}>${t ? t.items.join('\n') : ''}</textarea></label>
        <div class="actions"><button type="button" class="btn text" data-act="close">${locked ? 'Stäng' : 'Avbryt'}</button>${locked ? '' : html`<button class="btn primary" type="submit">Spara</button>`}</div>
      </form>`,
    onSubmit: async (form, c) => {
      const v = formField(form);
      await ctx.api.inspections.saveTemplate({ id: t ? t.id : undefined, name: v.name, kind: v.kind, items: v.items.split('\n') });
      toast('Mallen är sparad'); c.close();
    },
  });
}

// A note that has been typed but not saved (no signal, closed page) is kept in this browser until it is: per person, per point.
const DRAFTS = 'mp_drafts';
const allDrafts = () => { try { return JSON.parse(localStorage.getItem(DRAFTS)) || {}; } catch { return {}; } };
function setDraft(key, text) {
  const d = allDrafts(); if (text === null) delete d[key]; else d[key] = text;
  try { localStorage.setItem(DRAFTS, JSON.stringify(d)); } catch { /* storage blocked: the field still holds the text */ }
}

let lastNext = 0;       // the big button / Enter signs one point per press, however fast it is hammered
let selState = { insp: null, id: null };   // the selected point of the running inspection: survives the redraw that follows a signature

async function inspectionView(ctx, m, id) {
  const { api } = ctx;
  const insp = await api.inspections.get(id);
  if (!insp) return { html: html`<div class="empty">Besiktningen finns inte. <a href="#/m/${encodeURIComponent(m.number)}/besiktning">Tillbaka</a></div>` };
  const [parts, service, fleetNow] = await Promise.all([api.parts.list().then((l) => l.filter((x) => x.inspection_id === id)).catch(() => []), activeService(api, m.id), api.machines.list().catch(() => [])]);
  // equipment connected to this machine that has no point in a "Före utlämning" list yet (it was connected while the list was paused, or the list is older): told here instead
  const wanted = isLive(insp) && insp.kind === 'predelivery' ? connectNotes(fleetNow, m.id) : [];
  const toConnect = wanted.filter((l) => !insp.items.some((x) => x.label === l));
  // and the other way round: a point left for something that is no longer on the machine (it was taken off while the list was paused)
  const gone = isLive(insp) && insp.kind === 'predelivery' ? insp.items.filter((x) => !resultOf(x) && x.label.startsWith('Koppla ') && !x.label.startsWith('Koppla loss ') && x.label.endsWith(` till ${m.number}`) && !wanted.includes(x.label)).map((x) => x.label) : [];
  const p = progress(insp.items);
  const n = countResults(insp.items);
  const running = insp.status === 'open'; const paused = insp.status === 'paused'; const finished = insp.status === 'done'; const cancelled = insp.status === 'cancelled';
  const live = isLive(insp);
  const cur = running ? nextOpenIndex(insp.items) : null;
  // the selected point (arrow keys move it; it starts at the first unsigned one)
  const selIdx = running ? (() => { const i = selState.insp === insp.id ? insp.items.findIndex((x) => x.id === selState.id) : -1; return i >= 0 ? i : cur; })() : null;
  const unsigned = insp.items.filter((x) => !resultOf(x)).length;
  const lastStep = (i) => i !== null && i !== undefined && !resultOf(insp.items[i]) && unsigned === 1;      // signing this one completes the whole checklist
  const nextText = (i) => (i === null ? ['', ''] : [resultOf(insp.items[i]) ? 'Gå till nästa punkt' : lastStep(i) ? 'OK på sista punkten' : i === cur ? 'OK på nästa punkt' : 'OK på vald punkt', insp.items[i].label]);
  const drafts = allDrafts();
  const key = (itemId) => `${ctx.user.id}:${itemId}`;
  const me = ctx.user.display_name || ctx.user.email;

  const itemRow = (it, idx) => {
    const ed = itemEditable(insp, it); const mine = maySign(it, ctx.user); const r = resultOf(it);
    const draft = drafts[key(it.id)]; const unsaved = draft !== undefined && draft !== it.note;
    const otherAuthor = it.note && it.note_by_name && it.note_by !== it.done_by;
    return html`<div class="cl-item ${r ? 'done r-' + r : ''} ${idx === selIdx ? 'current' : ''}">
      <button class="circle" data-act="tog" data-id="${it.id}" aria-label="${it.done ? 'Ångra' : 'OK'}: ${it.label}" aria-pressed="${it.done}" ${ed && mine ? '' : 'disabled'}>${icon(r === 'fault' ? 'warn' : r === 'na' ? 'minus' : 'check', 22)}</button>
      <div class="grow"><div class="label">${it.label}</div>
        ${r ? html`<div class="sig">${RESULT_LABEL[r]} · ${it.done_by_name || 'Okänd'} · ${fmtDateTime(it.done_at)}${itemLocked(it) ? html` <span class="muted">${icon('lock', 12)} låst</span>` : ''}</div>` : ''}
        <div class="row note-row"><input type="text" class="note grow" data-id="${it.id}" placeholder="Anteckning" maxlength="1000" value="${unsaved ? draft : it.note}" ${ed ? '' : 'disabled'}>
          <button class="icon-btn" data-act="itemorder" data-id="${it.id}" aria-label="Beställ del till: ${it.label}" title="Beställ del">${icon('basket', 20)}</button></div>
        <div class="unsaved ${unsaved ? '' : 'hidden'}">${icon('warn', 16)} <span class="grow">Anteckningen är inte sparad.</span>${ed ? html`<button class="btn sm" data-act="savenote" data-id="${it.id}">Spara</button>` : ''}</div>
        ${otherAuthor ? html`<div class="muted small">Anteckning av ${it.note_by_name} ${fmtDateTime(it.note_at)}</div>` : ''}
        ${ed && mine ? html`<div class="finds">${['fault', 'na'].map((k) => html`<button class="chip find-${k}" data-act="find" data-id="${it.id}" data-r="${k}" aria-pressed="${r === k}">${icon(k === 'fault' ? 'warn' : 'minus', 16)} ${RESULT_LABEL[k]}</button>`)}</div>` : ''}
      </div></div>`;
  };

  return {
    html: html`<div class="stack">
      <div class="row"><a class="icon-btn" href="#/m/${encodeURIComponent(m.number)}/besiktning" aria-label="Tillbaka">${icon('back')}</a><div class="grow"><h2>${insp.name}</h2>
        <div class="muted">Maskinen togs in ${fmtDateTime(insp.created_at)}${insp.started_by_name ? ' av ' + insp.started_by_name : ''}${finished && insp.completed_at ? ' · klar ' + fmtDateTime(insp.completed_at) : ''}</div></div>
        <span class="badge ${finished && !n.fault ? 'ok' : finished ? 'danger' : paused ? 'service' : ''}">${INSP_STATUS[insp.status] || insp.status}${finished && n.fault ? ` · ${n.fault} fel` : ''}</span></div>
      ${toConnect.length ? html`<div class="banner service">${icon('link', 16)} <span class="grow">Ska kopplas ihop före utlämning: ${toConnect.map((l, i) => html`${i ? ' · ' : ''}<b>${l}</b>`)}</span></div>` : ''}
      ${gone.length ? html`<div class="banner service">${icon('link', 16)} <span class="grow">Kopplingen är borttagen, så punkten gäller inte längre (svara "Ej aktuell"): ${gone.map((l, i) => html`${i ? ' · ' : ''}<b>${l}</b>`)}</span></div>` : ''}
      ${paused ? html`<div class="banner">${icon('pause', 16)} Besiktningen är pausad${insp.paused_at ? ' sedan ' + fmtDateTime(insp.paused_at) : ''}. Återuppta den för att fortsätta signera punkter.</div>` : ''}
      ${finished ? html`<div class="banner ok">${icon('lock', 16)} Besiktningen är avslutad och kan inte längre ändras.</div>` : ''}
      ${cancelled ? html`<div class="banner">${icon('close', 16)} Avbruten ${fmtDateTime(insp.cancelled_at)}${insp.cancelled_by_name ? ' av ' + insp.cancelled_by_name : ''}: ${insp.cancel_reason}</div>` : ''}
      ${service ? html`<div class="banner service">${icon('wrench', 16)} Service pågår sedan ${fmtDateTime(service.starts_at)}${service.title ? ' (' + service.title + ')' : ''}. <button class="btn text" data-act="svcend" style="height:28px;min-height:28px">Avsluta service</button></div>` : ''}
      ${live ? html`<div class="row wrap" style="gap:8px">
        ${running ? html`<button class="btn" data-act="pause">${icon('pause', 18)} Pausa</button>` : html`<button class="btn primary" data-act="resume">${icon('play', 18)} Återuppta</button>`}
        ${service ? '' : html`<button class="btn" data-act="svc">${icon('wrench', 18)} Starta service</button>`}
        <button class="btn" data-act="order">${icon('basket', 18)} Beställ del</button></div>` : ''}
      <div><div class="progress"><i style="width:${p.percent}%"></i></div><div class="muted" style="margin-top:6px">${p.done} av ${p.total} signerade${n.fault ? ` · ${n.fault} fel` : ''}${running ? ' · signera de punkter du hunnit med, resten kan vänta' : ''}</div></div>
      ${running ? html`<div class="signer">${icon('user', 18)}<span class="grow">Du signerar som <b>${me}</b></span><button class="btn sm" data-act="switch">Byt användare</button></div>` : ''}
      <div class="card">${insp.items.map(itemRow)}</div>
      ${parts.length ? html`<div class="card flat"><div class="row"><h3 class="grow">Delar för den här besiktningen</h3><button class="btn text" data-act="orders">Beställningslistan</button></div>
        <div class="list">${parts.map((r) => html`<div><div class="grow"><b>${r.qty} ×</b> ${r.part_number ? r.part_number + ' ' : ''}${r.name}<div class="muted" style="font-size:12px">${r.requested_by_name || ''} ${fmtDateTime(r.created_at)}</div></div><span class="badge ${r.status === 'received' ? 'ok' : ''}">${PARTS_STATUS[r.status]}</span></div>`)}</div></div>` : ''}
      ${running ? html`<div class="cl-bar"><div class="row wrap">${selIdx === null ? '' : html`<button class="btn ${lastStep(selIdx) ? 'ok' : 'primary'} big next-btn" data-act="next"><span><span class="nb-t">${nextText(selIdx)[0]}</span><small class="nb-s">${nextText(selIdx)[1]}</small></span></button>`}
        <button class="btn big ${cur === null ? 'ok' : ''}" data-act="finish" ${canFinish(insp.items) ? '' : 'disabled'}>Avsluta besiktningen</button></div>
        <div class="muted small kbd-hint">Tangentbord: Enter = OK och nästa punkt · pil ned/höger = nästa · pil upp/vänster = föregående</div></div>` : ''}
      ${live ? html`<div><button class="btn text danger-text" data-act="cancel">Startad av misstag? Avbryt besiktningen</button></div>` : ''}
    </div>`,
    mount(root) {
      const guard = async (fn) => { try { await fn(); } catch (e) { toast(e.message, { error: true }); } finally { ctx.refresh(); } };
      const field = (itemId) => document.querySelector(`.note[data-id="${itemId}"]`);
      // signing is one tap, so taking it back is one tap too
      const sign = (it, result) => guard(async () => {
        await api.inspections.setItem(it.id, { done: true, result });
        toast(`${RESULT_LABEL[result]}: ${it.label.length > 40 ? it.label.slice(0, 39) + '…' : it.label}`, { ms: 6000, action: 'Ångra', onAction: () => guard(() => api.inspections.setItem(it.id, { done: false })) });
      });
      const mark = (itemId, on) => { const f = field(itemId); if (f) f.closest('.cl-item').querySelector('.unsaved').classList.toggle('hidden', !on); };
      const saveNote = async (itemId, text) => {
        setDraft(key(itemId), text);
        try { await api.inspections.setItem(itemId, { note: text }); setDraft(key(itemId), null); mark(itemId, false); toast('Anteckning sparad', { ms: 1200 }); }
        catch (err) { mark(itemId, true); toast(`Anteckningen sparades inte: ${err.message}`, { error: true }); }
      };
      const item = (el) => insp.items.find((x) => x.id === el.dataset.id);

      const reportFault = async (it) => {
        const before = field(it.id)?.value || it.note;
        let saved = false;
        await openDialog({
          body: html`<h2>Vad är felet?</h2><p class="muted" style="margin:0">${it.label}</p>
            <form id="ff2" class="stack" style="gap:12px;margin-top:8px"><label class="field"><span>Beskriv kort</span><textarea name="note" maxlength="1000" rows="3" required>${before}</textarea></label>
              <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Spara som fel</button></div></form>`,
          onSubmit: async (form, c) => {
            const note = form.elements.note.value.trim();
            if (!note) throw new Error('Skriv vad som är fel.');
            setDraft(key(it.id), note);
            await api.inspections.setItem(it.id, { done: true, result: 'fault', note });
            setDraft(key(it.id), null); saved = true; c.close();
          },
        });
        return saved;
      };

      // the cursor: which point Enter / the big button acts on. Arrow keys move it without signing anything.
      let cursor = selIdx;
      const canSign = (it) => itemEditable(insp, it) && maySign(it, ctx.user) && !resultOf(it);
      const after = (i) => { const n = nextOpenIndex(insp.items, i); return n === null || n === i ? Math.min(i + 1, insp.items.length - 1) : n; };
      const setSel = (i, { focus = false } = {}) => {
        if (i === null || i < 0 || i >= insp.items.length) return;
        cursor = i; selState = { insp: insp.id, id: insp.items[i].id };
        const rows = root.querySelectorAll('.cl-item'); rows.forEach((r, k) => r.classList.toggle('current', k === i));
        const [t, l] = nextText(i); const bt = root.querySelector('.nb-t'); const bs = root.querySelector('.nb-s'); if (bt) bt.textContent = t; if (bs) bs.textContent = l;
        const nb = root.querySelector('.next-btn'); if (nb) { const last = lastStep(i); nb.classList.toggle('ok', last); nb.classList.toggle('primary', !last); }
        const row = rows[i]; if (row) row.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        if (focus) { const f = field(insp.items[i].id); if (f && !f.disabled) f.focus({ preventScroll: true }); }
      };
      // sign the point under the cursor as OK (unless it already has a result) and move on to the next one
      const advance = async () => {
        if (cursor === null || Date.now() - lastNext < 600) return;
        lastNext = Date.now();
        const it = insp.items[cursor]; const to = after(cursor);
        if (canSign(it)) { selState = { insp: insp.id, id: insp.items[to].id }; await sign(it, 'ok'); } else setSel(to);
      };
      const onKey = (e) => {
        if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || cursor === null || document.querySelector('dialog[open], .ctx-menu')) return;
        const t = e.target; const inNote = t && t.matches && t.matches('input.note');
        if (t && t.closest && t.closest('button, a, select, textarea, [contenteditable], input:not(.note)')) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          if (inNote) {                                            // Enter in a note: keep the note, sign the point, go on
            const i = insp.items.findIndex((x) => x.id === t.dataset.id); if (i < 0) return; cursor = i;
            const note = t.value.trim();
            if (note !== (insp.items[i].note || '')) saveNote(t.dataset.id, note).then(() => advance()); else advance();
          } else advance();
        } else if (e.key === 'ArrowDown' || (!inNote && e.key === 'ArrowRight')) { e.preventDefault(); setSel(Math.min(cursor + 1, insp.items.length - 1), { focus: inNote }); }
        else if (e.key === 'ArrowUp' || (!inNote && e.key === 'ArrowLeft')) { e.preventDefault(); setSel(Math.max(cursor - 1, 0), { focus: inNote }); }
      };
      if (running) document.addEventListener('keydown', onKey);
      // clicking a point's text selects it too (so a tap and the keyboard agree)
      root.addEventListener('click', (e) => { const row = e.target.closest('.cl-item'); if (!row || !running || e.target.closest('button, a, input')) return; setSel([...root.querySelectorAll('.cl-item')].indexOf(row)); });

      delegate(root, {
        tog: (el) => (el.getAttribute('aria-pressed') === 'true' ? guard(() => api.inspections.setItem(el.dataset.id, { done: false })) : sign(item(el), 'ok')),
        find: async (el) => {
          const it = item(el); const k = el.dataset.r;
          if (resultOf(it) === k) return guard(() => api.inspections.setItem(it.id, { done: false }));
          if (k === 'na') return sign(it, 'na');
          if (await reportFault(it)) ctx.refresh();
        },
        next: () => advance(),
        savenote: async (el) => saveNote(el.dataset.id, field(el.dataset.id).value),
        finish: () => guard(() => finishInspection(ctx, { machine: m, id: insp.id })),
        cancel: async () => { if (await cancelInspection(ctx, { machine: m, inspection: insp })) ctx.refresh(); },
        switch: async () => {
          if (!await confirmDialog({ title: 'Byta användare?', text: `${me} loggas ut och nästa person loggar in.`, ok: 'Logga ut', cancel: 'Stanna kvar' })) return;
          sessionStorage.setItem('mp_return', location.hash);
          await api.auth.logout(); ctx.go('#/login');
        },
        pause: () => guard(() => api.inspections.setStatus(insp.id, 'paused')),
        resume: () => guard(() => api.inspections.setStatus(insp.id, 'open')),
        svc: async () => { if (await openStartService(ctx, { machine: m, inspection: insp })) ctx.refresh(); },
        svcend: () => guard(() => endService(ctx, service)),
        order: async () => { await openPartRequest(ctx, { machine: m, inspectionId: insp.id }); ctx.refresh(); },
        itemorder: async (el) => { const it = item(el); await openPartRequest(ctx, { machine: m, inspectionId: insp.id, hint: it ? (it.note ? `${it.label} - ${it.note}` : it.label) : '' }); ctx.refresh(); },
        orders: async () => { await openOrderDialog(ctx); ctx.refresh(); },
      });
      root.addEventListener('input', (e) => { const f = e.target.closest('.note'); if (f) setDraft(key(f.dataset.id), f.value); });
      root.addEventListener('change', (e) => { const f = e.target.closest('.note'); if (f) saveNote(f.dataset.id, f.value); });
      if (running && selState.insp === insp.id && selIdx !== null) { const row = root.querySelectorAll('.cl-item')[selIdx]; if (row) row.scrollIntoView({ block: 'nearest' }); }   // after a signature the redraw keeps the next point in view
      return () => document.removeEventListener('keydown', onKey);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
async function labelTab(ctx, m) {
  const url = labelUrl(m.public_token);
  return {
    html: html`<div class="stack"><div class="row no-print"><a class="icon-btn" href="#/m/${encodeURIComponent(m.number)}" aria-label="Tillbaka">${icon('back')}</a><h2 class="grow">QR-etikett</h2>${ctx.isAdmin ? html`<button class="btn" data-act="rotate">${icon('rotate', 18)} Byt kod</button>` : ''}<button class="btn primary" data-act="print">${icon('print', 18)} Skriv ut</button></div>
      <div class="label-sheet"><div id="qr" style="padding:12px;background:#fff;border-radius:12px"></div><div class="num">${m.number}</div><div class="muted" style="font-size:18px">${m.model ? m.model.name : m.model_code}</div>
      <div class="label-url">${url}</div></div></div>`,
    mount(root) {
      try { if (window.QRCode) new window.QRCode($('#qr', root), { text: url, width: 280, height: 280, correctLevel: window.QRCode.CorrectLevel.M }); } catch { /* shows the number and link anyway */ }
      delegate(root, {
        print: () => window.print(),
        rotate: async () => {
          if (!(await confirmDialog({ title: 'Byta QR-kod?', text: 'Den nuvarande etiketten slutar fungera för kunder. Använd det bara om den har hamnat hos fel person. Du måste skriva ut och sätta upp en ny.', ok: 'Byt kod', danger: true }))) return;
          try { await ctx.api.machines.rotateToken(m.id); toast('Ny kod skapad. Skriv ut etiketten på nytt.'); ctx.refresh(); } catch (e) { toast(e.message, { error: true }); }
        },
      });
    },
  };
}
