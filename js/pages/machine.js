// The machine page for logged-in staff: overview, availability, history, service due, inspections. Reached by scanning
// the QR label (#/m/IC325-1) or from the list. Tabs are routes: #/m/<number>/<tab>[/<id>].
import { html, raw, delegate, $, formField, machineUrl, fmtDate, fmtDateTime } from '../util.js';
import { icon, openDialog, confirmDialog, toast } from '../ui.js';
import { STATE_LABEL, daysRemainingLabel } from '../../modules/availability.js';
import { formatRange, isoToStockholm, stockholmToIso } from '../../modules/calendar-range.js';
import { dueTasks, sortDue, STATUS_LABEL } from '../../modules/service-due.js';
import { describeInterval } from '../../modules/seed-service.js';
import { progress, isLocked, lockLabel, nextOpenIndex, itemLocked, itemEditable, canFinish, STATUS_LABEL as INSP_STATUS } from '../../modules/checklist.js';
import { REQ_STATUS as PARTS_STATUS } from '../../modules/parts-order.js';
import { activeService, endService, openStartService, openPartRequest, openOrderDialog } from '../inspection-actions.js';
import { shareLinks } from '../../modules/contact-links.js';
import { openEventDialog } from './event-dialog.js';

const TABS = [['', 'Översikt'], ['tillganglighet', 'Tillgänglighet'], ['historik', 'Historik'], ['service', 'Service'], ['besiktning', 'Besiktning']];
const KIND_LABEL = { rental: 'Uthyrning', service: 'Service', reserved: 'Reserverad' };

export async function render(ctx) {
  const { api } = ctx;
  const number = ctx.parts[1];
  const tab = ctx.parts[2] || '';
  const m = await api.machines.get(number);
  if (!m) return { title: 'Hittades inte', html: html`<div class="empty stack"><h1>Maskinen finns inte</h1><p>Numret ${number} hittades inte.</p><div><a class="btn" href="#/maskiner">Till maskinerna</a></div></div>` };

  const header = html`<div class="stack" style="gap:8px">
    <div class="row hdr"><a class="icon-btn" href="#/maskiner" aria-label="Tillbaka">${icon('back')}</a>
      <div class="grow"><div class="muted">${m.model ? m.model.name : m.model_code}${m.model && m.model.manufacturer ? ' · ' + m.model.manufacturer : ''}</div><h1>${m.number}</h1>${m.name ? html`<div class="muted">${m.name}</div>` : ''}</div>
      ${m.archived_at ? html`<span class="badge danger">Arkiverad</span>` : ''}
      <span class="badge ${m.availability.state === 'ledig' ? 'ok' : m.availability.state === 'service' ? 'service' : 'rental'}"><span class="dot"></span>${STATE_LABEL[m.availability.state]}${m.availability.days_remaining ? ' · ' + daysRemainingLabel(m.availability.days_remaining) : ''}</span></div>
    <nav class="tabs" aria-label="Maskinflikar">${TABS.map(([k, l]) => html`<a href="#/m/${encodeURIComponent(m.number)}${k ? '/' + k : ''}" aria-current="${(tab || '') === k || (k === 'besiktning' && tab === 'besiktning') ? 'page' : 'false'}">${l}</a>`)}</nav></div>`;

  const views = { '': overview, tillganglighet: availabilityTab, historik: historyTab, service: serviceTab, besiktning: inspectionTab, etikett: labelTab };
  const view = (views[tab] || overview)(ctx, m);
  const done = await view;
  return {
    title: m.number,
    html: tab === 'etikett' ? done.html : html`<div class="stack">${header}${done.html}</div>`,
    mount: (root, c) => done.mount && done.mount(root, c),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
async function overview(ctx, m) {
  const { api } = ctx;
  const users = ctx.isAdmin ? await api.users.list().catch(() => []) : [];
  const url = machineUrl(m.number);
  const f = (k) => m[k] || '';
  // for mechanics only (the public QR page never loads these): notes from the running inspection and parts waiting to be ordered for this machine
  const [notes, wanted, running] = await Promise.all([api.inspections.notes().then((l) => l.filter((n) => n.machine_id === m.id)).catch(() => []),
    api.parts.list({ status: ['requested', 'ordered'] }).then((l) => l.filter((p) => p.machine_id === m.id)).catch(() => []),
    api.inspections.board().then((l) => l.filter((i) => i.machine_id === m.id && i.status !== 'done')).catch(() => [])]);
  const inspUrl = (id) => `#/m/${encodeURIComponent(m.number)}/besiktning/${id}`;
  return {
    html: html`<div class="stack">
      <div class="row wrap" style="align-items:stretch">
        <button class="btn primary big" data-act="incoming">${icon('checklist', 20)} Maskin inkommen - starta besiktning</button>
        ${m.model && (m.model.manual_path || m.model.manual_url) ? html`<a class="btn big" href="${m.model.manual_path ? '#/manual/' + encodeURIComponent(m.model_code) : m.model.manual_url}" ${m.model.manual_path ? '' : html`target="_blank" rel="noopener noreferrer"`}>${icon('book', 20)} Manual</a>` : ''}
        <button class="btn big" data-act="book">${icon('calendar', 20)} Boka</button>
        <button class="btn big" data-act="share">${icon('share', 20)} Dela</button>
        <a class="btn big" href="#/m/${encodeURIComponent(m.number)}/etikett">${icon('qr', 20)} QR-etikett</a>
      </div>
      ${running.length || notes.length || wanted.length ? html`<div class="card flat"><h3>Pågående arbete <span class="muted" style="font-size:12px">(syns bara för mekaniker)</span></h3>
        ${running.map((i) => html`<a class="row" href="${inspUrl(i.id)}" style="color:inherit;text-decoration:none">${icon('checklist', 20)}<span class="grow">${i.name} <span class="badge ${i.status === 'paused' ? 'service' : ''}">${INSP_STATUS[i.status]}</span><br><span class="muted" style="font-size:12px">Mottagen ${fmtDateTime(i.created_at)}${i.started_by_name ? ' av ' + i.started_by_name : ''} · ${i.done}/${i.total} signerade</span></span>${icon('next', 18)}</a>`)}
        ${notes.length ? html`<div class="list" style="margin-top:6px">${notes.map((n) => html`<a href="${inspUrl(n.inspection_id)}" style="color:inherit;text-decoration:none;align-items:flex-start">${icon('note', 18)}<span class="grow"><span class="muted">${n.label}</span><br>${n.note}<div class="muted" style="font-size:12px">${n.by_name || ''} ${fmtDateTime(n.at)}</div></span></a>`)}</div>` : ''}
        ${wanted.length ? html`<div style="margin-top:8px"><b>Delar:</b> ${wanted.map((p) => html`<span class="badge ${p.status === 'ordered' ? 'service' : ''}">${p.qty} × ${p.part_number ? p.part_number : p.name} · ${PARTS_STATUS[p.status]}</span> `)}</div>` : ''}</div>` : ''}
      <div class="row wrap" style="align-items:flex-start;gap:16px">
        <div class="card grow" style="min-width:280px">
          <h2 style="margin-bottom:12px">Uppgifter</h2>
          <form id="mf" class="stack" style="gap:12px">
            <label class="field"><span>Namn</span><input type="text" name="name" value="${f('name')}" maxlength="80"></label>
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
    </div>`,
    mount(root) {
      try { if (window.QRCode) new window.QRCode($('#qr', root), { text: url, width: 168, height: 168, correctLevel: window.QRCode.CorrectLevel.M }); } catch { /* the label page works without it */ }
      $('#mf', root).addEventListener('submit', async (e) => {
        e.preventDefault();
        const v = formField(e.target);
        try { await api.machines.update(m.id, { name: v.name, serial: v.serial, order_number: v.order_number, notes: v.notes, ...(ctx.isAdmin ? { assigned_to: v.assigned_to || null } : {}) }); toast('Sparat'); }
        catch (err) { toast(err.message, { error: true }); }
      });
      delegate(root, {
        incoming: async () => {
          const templates = await api.inspections.templates();
          const t = templates.find((x) => x.kind === 'incoming') || templates[0];
          if (!t) return toast('Det finns ingen besiktningsmall.', { error: true });
          const id = await api.inspections.start(m.id, t.id);
          toast('Besiktning startad'); ctx.go(`#/m/${encodeURIComponent(m.number)}/besiktning/${id}`);
        },
        book: async () => { const ms = await api.machines.list(); if (await openEventDialog({ api, machines: ms, machineId: m.id })) ctx.refresh(); },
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
  const row = (e) => html`<div class="${e.cancelled_at ? 'muted' : ''}" data-act="ev" data-id="${e.id}" style="cursor:pointer">
      <span class="badge ${e.kind === 'rental' ? 'rental' : e.kind === 'service' ? 'service' : ''}">${KIND_LABEL[e.kind]}</span>
      <div class="grow"><div style="${e.cancelled_at ? 'text-decoration:line-through' : ''}">${formatRange(e)}</div>${e.title ? html`<div class="muted">${e.title}</div>` : ''}</div>
      ${e.cancelled_at ? html`<span class="badge">Avbokad</span>` : ''}</div>`;
  return {
    html: html`<div class="stack">
      <div class="card flat"><div class="row wrap"><div class="grow"><div style="font-size:22px;font-weight:500">${STATE_LABEL[a.state]}${a.days_remaining ? ' · ' + daysRemainingLabel(a.days_remaining) : ''}</div>
        <div class="muted">${a.until ? 'Ledig igen ' + fmtDate(a.until) : a.next_start ? 'Nästa bokning ' + fmtDate(a.next_start) : 'Inga kommande bokningar'}</div></div>
        <button class="btn primary" data-act="book">${icon('add', 18)} Ny bokning</button></div></div>
      ${events.length ? html`<div class="card"><div class="list">${events.map(row)}</div></div>` : html`<div class="empty">Inga bokningar de senaste 60 dagarna eller kommande året.</div>`}
    </div>`,
    mount(root) {
      delegate(root, {
        book: async () => { const ms = await api.machines.list(); if (await openEventDialog({ api, machines: ms, machineId: m.id })) ctx.refresh(); },
        ev: async (el) => { const e = events.find((x) => x.id === el.dataset.id); const ms = await api.machines.list(); if (await openEventDialog({ api, machines: ms, event: e })) ctx.refresh(); },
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
  return {
    html: html`<div class="stack">
      <div class="row"><div class="grow muted">Allt som gjorts på maskinen. Poster raderas aldrig - ett misstag rättas med en ny post.</div><button class="btn primary" data-act="add">${icon('add', 18)} Ny serviceanteckning</button></div>
      ${items.length ? html`<div class="card"><div class="list">${items.map((x) => x.kind === 'service' ? html`<div>${icon('machine', 22)}<div class="grow"><div>${x.r.task}</div>
          <div class="muted">${fmtDateTime(x.r.done_at)}${x.r.done_by_name ? ' · ' + x.r.done_by_name : ''}${x.r.operating_hours != null ? ' · ' + x.r.operating_hours + ' h' : ''}</div>${x.r.note ? html`<div>${x.r.note}</div>` : ''}</div></div>`
        : html`<a href="#/m/${encodeURIComponent(m.number)}/besiktning/${x.i.id}" style="color:inherit;text-decoration:none">${icon('checklist', 22)}<div class="grow"><div>${x.i.name}</div><div class="muted">${fmtDateTime(x.i.created_at)} · ${INSP_STATUS[x.i.status] || x.i.status}</div></div></a>`)}</div></div>` : html`<div class="empty">Ingen historik än.</div>`}
    </div>`,
    mount(root) {
      delegate(root, { add: async () => { if (await serviceRecordDialog(ctx, m, null)) ctx.refresh(); } });
    },
  };
}

async function serviceRecordDialog(ctx, m, task) {
  let saved = false;
  await openDialog({
    body: html`<h2>${task ? 'Markera som utförd' : 'Ny serviceanteckning'}</h2>
      <form id="rf" class="stack" style="gap:14px">
        <label class="field"><span>Vad gjordes?</span><input type="text" name="task" maxlength="400" value="${task ? task.task : ''}" required ${task ? 'readonly' : ''}></label>
        <div class="row wrap"><label class="field grow"><span>Datum och tid</span><input type="datetime-local" name="when" value="${(() => { const s = isoToStockholm(new Date().toISOString()); return s.date + 'T' + s.time; })()}"></label>
          <label class="field grow"><span>Driftstimmar (valfritt)</span><input type="number" name="hours" min="0" max="1000000" inputmode="numeric"></label></div>
        <label class="field"><span>Anteckning</span><textarea name="note" maxlength="2000"></textarea></label>
        <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Spara</button></div>
      </form>`,
    onSubmit: async (form, c) => {
      const v = formField(form);
      await ctx.api.service.addRecord({ machine_id: m.id, task_id: task ? task.id : null, task: v.task, done_at: v.when ? stockholmToIso(v.when.slice(0, 10), v.when.slice(11, 16)) : undefined, operating_hours: v.hours === '' ? null : Number(v.hours), note: v.note });
      saved = true; toast('Sparat i historiken'); c.close();
    },
  });
  return saved;
}

// ---------------------------------------------------------------------------------------------------------------------
async function serviceTab(ctx, m) {
  const { api } = ctx;
  const [tasks, records] = await Promise.all([api.service.tasks(m.model_code), api.service.records(m.id)]);
  const hoursNow = records.reduce((mx, r) => (r.operating_hours != null && r.operating_hours > mx ? r.operating_hours : mx), -1);
  const due = sortDue(dueTasks(tasks, records, { hoursNow: hoursNow >= 0 ? hoursNow : null }));
  const unverified = tasks.filter((t) => !t.verified).length;
  const cls = { overdue: 'danger', soon: 'service', ok: 'ok', never: '', first: '', hours: '', asneeded: '' };
  return {
    html: html`<div class="stack">
      ${unverified ? html`<div class="banner">${unverified} av ${tasks.length} servicepunkter är utdrag ur tillverkarens manual som <b>inte är kontrollerade än</b>. Kontrollera mot manualen (sidan visas vid varje punkt) och tryck Verifiera.</div>` : ''}
      ${hoursNow >= 0 ? html`<div class="muted">Senast registrerade driftstimmar: ${hoursNow} h</div>` : ''}
      ${due.length ? html`<div class="card"><div class="list">${due.map((d) => html`<div>
        <div class="grow"><div>${d.task.task}</div>
          <div class="muted">${describeInterval({ kind: d.task.kind, days: d.task.every_days, months: d.task.every_months, hours: d.task.every_hours })}${d.task.manual ? ` · ${d.task.manual}${d.task.page ? ' s. ' + d.task.page : ''}` : ''}${d.lastDone ? ` · senast ${fmtDate(d.lastDone)}` : ''}${d.nextDue ? ` · nästa ${d.nextDue}` : ''}${d.hoursLeft != null ? ` · ${d.hoursLeft} h kvar` : ''}</div></div>
        <span class="badge ${cls[d.status]}">${STATUS_LABEL[d.status]}</span>
        ${d.task.verified ? '' : html`<button class="btn text" data-act="verify" data-id="${d.task.id}" title="Kontrollerad mot manualen">Verifiera</button>`}
        <button class="btn" data-act="done" data-id="${d.task.id}">Utförd</button></div>`)}</div></div>` : html`<div class="empty">Det finns inga servicepunkter för modellen än.</div>`}
    </div>`,
    mount(root) {
      delegate(root, {
        done: async (el) => { const t = tasks.find((x) => x.id === el.dataset.id); if (await serviceRecordDialog(ctx, m, t)) ctx.refresh(); },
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
  const withProg = await Promise.all(list.map(async (i) => ({ i, p: progress((await api.inspections.get(i.id)).items) })));
  return {
    html: html`<div class="stack">
      <div class="row wrap"><div class="grow muted">Checklistor för maskinen. Varje punkt signeras med ditt namn och är låst 24 timmar efter signeringen. Besiktningen kan pausas och återupptas.</div>
        <button class="btn" data-act="tpl">${icon('edit', 18)} Mallar</button><button class="btn primary" data-act="start">${icon('add', 18)} Starta besiktning</button></div>
      ${withProg.length ? html`<div class="card"><div class="list">${withProg.map(({ i, p }) => html`<a href="#/m/${encodeURIComponent(m.number)}/besiktning/${i.id}" style="color:inherit;text-decoration:none">${icon('checklist', 22)}
        <div class="grow"><div>${i.name}</div><div class="muted">${fmtDateTime(i.created_at)} · ${p.done}/${p.total} signerade</div></div>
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
          const iid = await api.inspections.start(m.id, pick); ctx.go(`#/m/${encodeURIComponent(m.number)}/besiktning/${iid}`);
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

async function inspectionView(ctx, m, id) {
  const { api } = ctx;
  const insp = await api.inspections.get(id);
  if (!insp) return { html: html`<div class="empty">Besiktningen finns inte. <a href="#/m/${encodeURIComponent(m.number)}/besiktning">Tillbaka</a></div>` };
  const [parts, service] = await Promise.all([api.parts.list().then((l) => l.filter((x) => x.inspection_id === id)).catch(() => []), activeService(api, m.id)]);
  const p = progress(insp.items);
  const running = insp.status === 'open'; const paused = insp.status === 'paused'; const finished = insp.status === 'done';
  const cur = running ? nextOpenIndex(insp.items) : null;
  const hhmm = (iso) => fmtDateTime(iso);
  const sigLine = (it) => (it.done ? html`<div class="sig">${icon('check', 14)} ${it.done_by_name || 'Okänd'} · ${hhmm(it.done_at)}${itemLocked(it) ? html` <span class="muted">${icon('lock', 12)} låst</span>` : ''}</div>` : '');
  return {
    html: html`<div class="stack">
      <div class="row"><a class="icon-btn" href="#/m/${encodeURIComponent(m.number)}/besiktning" aria-label="Tillbaka">${icon('back')}</a><div class="grow"><h2>${insp.name}</h2>
        <div class="muted">Maskinen togs in ${fmtDateTime(insp.created_at)}${insp.started_by_name ? ' av ' + insp.started_by_name : ''}${finished && insp.completed_at ? ' · klar ' + fmtDateTime(insp.completed_at) : ''}</div></div>
        <span class="badge ${finished ? 'ok' : paused ? 'service' : ''}">${INSP_STATUS[insp.status] || insp.status}</span></div>
      ${paused ? html`<div class="banner">${icon('pause', 16)} Besiktningen är pausad${insp.paused_at ? ' sedan ' + fmtDateTime(insp.paused_at) : ''}. Återuppta den för att fortsätta signera punkter.</div>` : ''}
      ${finished ? html`<div class="banner ok">${icon('lock', 16)} Besiktningen är avslutad och kan inte längre ändras.</div>` : ''}
      ${service ? html`<div class="banner service">${icon('wrench', 16)} Service pågår sedan ${fmtDateTime(service.starts_at)}${service.title ? ' (' + service.title + ')' : ''}. <button class="btn text" data-act="svcend" style="height:28px;min-height:28px">Avsluta service</button></div>` : ''}
      ${finished ? '' : html`<div class="row wrap" style="gap:8px">
        ${running ? html`<button class="btn" data-act="pause">${icon('pause', 18)} Pausa</button>` : html`<button class="btn primary" data-act="resume">${icon('play', 18)} Återuppta</button>`}
        ${service ? '' : html`<button class="btn" data-act="svc">${icon('wrench', 18)} Starta service</button>`}
        <button class="btn" data-act="order">${icon('cart', 18)} Beställ del</button></div>`}
      <div><div class="progress"><i style="width:${p.percent}%"></i></div><div class="muted" style="margin-top:6px">${p.done} av ${p.total} signerade${running ? ' · signera de punkter du hunnit med, resten kan vänta' : ''}</div></div>
      <div class="card">${insp.items.map((it, idx) => { const ed = itemEditable(insp, it); return html`<div class="cl-item ${it.done ? 'done' : ''} ${idx === cur ? 'current' : ''}">
          <button class="circle" data-act="tog" data-id="${it.id}" aria-label="${it.done ? 'Ångra' : 'Signera'}: ${it.label}" aria-pressed="${it.done}" ${ed ? '' : 'disabled'}>${icon('check', 18)}</button>
          <div class="grow"><div class="label">${it.label}</div>${sigLine(it)}
            <div class="row" style="gap:6px;margin-top:6px"><input type="text" class="note grow" data-id="${it.id}" placeholder="Anteckning" maxlength="1000" value="${it.note}" ${ed ? '' : 'disabled'} style="min-height:36px;padding:6px 10px">
              <button class="icon-btn" data-act="itemorder" data-id="${it.id}" aria-label="Beställ del till: ${it.label}" title="Beställ del">${icon('cart', 20)}</button></div></div></div>`; })}</div>
      ${parts.length ? html`<div class="card flat"><div class="row"><h3 class="grow">Delar för den här besiktningen</h3><button class="btn text" data-act="orders">Beställningslistan</button></div>
        <div class="list">${parts.map((r) => html`<div><div class="grow"><b>${r.qty} ×</b> ${r.part_number ? r.part_number + ' ' : ''}${r.name}<div class="muted" style="font-size:12px">${r.requested_by_name || ''} ${fmtDateTime(r.created_at)}</div></div><span class="badge ${r.status === 'received' ? 'ok' : ''}">${PARTS_STATUS[r.status]}</span></div>`)}</div></div>` : ''}
      ${running ? html`<div class="row wrap"><button class="btn primary big" data-act="next" ${cur === null ? 'disabled' : ''}>${cur === null ? 'Alla punkter signerade' : 'Signera nästa punkt'}</button>
        <button class="btn big" data-act="finish" ${canFinish(insp.items) ? '' : 'disabled'}>Avsluta besiktningen</button></div>` : ''}
    </div>`,
    mount(root) {
      const guard = async (fn) => { try { await fn(); } catch (e) { toast(e.message, { error: true }); } finally { ctx.refresh(); } };
      delegate(root, {
        tog: (el) => guard(() => api.inspections.setItem(el.dataset.id, { done: el.getAttribute('aria-pressed') !== 'true' })),
        next: () => guard(async () => { if (cur !== null) await api.inspections.setItem(insp.items[cur].id, { done: true }); }),
        finish: () => guard(() => api.inspections.complete(insp.id)),
        pause: () => guard(() => api.inspections.setStatus(insp.id, 'paused')),
        resume: () => guard(() => api.inspections.setStatus(insp.id, 'open')),
        svc: async () => { if (await openStartService(ctx, { machine: m, inspection: insp })) ctx.refresh(); },
        svcend: () => guard(() => endService(ctx, service)),
        order: async () => { await openPartRequest(ctx, { machine: m, inspectionId: insp.id }); ctx.refresh(); },
        itemorder: async (el) => { const it = insp.items.find((x) => x.id === el.dataset.id); await openPartRequest(ctx, { machine: m, inspectionId: insp.id, hint: it ? (it.note ? `${it.label} - ${it.note}` : it.label) : '' }); ctx.refresh(); },
        orders: async () => { await openOrderDialog(ctx); ctx.refresh(); },
      });
      root.addEventListener('change', async (e) => {
        const n = e.target.closest('.note'); if (!n) return;
        try { await api.inspections.setItem(n.dataset.id, { note: n.value }); toast('Anteckning sparad', { ms: 1200 }); } catch (err) { toast(err.message, { error: true }); }
      });
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
async function labelTab(ctx, m) {
  const url = machineUrl(m.number);
  return {
    html: html`<div class="stack"><div class="row no-print"><a class="icon-btn" href="#/m/${encodeURIComponent(m.number)}" aria-label="Tillbaka">${icon('back')}</a><h2 class="grow">QR-etikett</h2><button class="btn primary" data-act="print">${icon('print', 18)} Skriv ut</button></div>
      <div class="label-sheet"><div id="qr" style="padding:12px;background:#fff;border-radius:12px"></div><div class="num">${m.number}</div><div class="muted" style="font-size:18px">${m.model ? m.model.name : m.model_code}${m.serial ? ' · ' + m.serial : ''}</div>
      <div class="muted no-print" style="word-break:break-all;max-width:420px;margin-top:8px">${url}</div></div></div>`,
    mount(root) {
      try { if (window.QRCode) new window.QRCode($('#qr', root), { text: url, width: 280, height: 280, correctLevel: window.QRCode.CorrectLevel.M }); } catch { /* shows the number and link anyway */ }
      delegate(root, { print: () => window.print() });
    },
  };
}
