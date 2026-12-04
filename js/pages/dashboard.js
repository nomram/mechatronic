// Maskiner: the fleet at a glance - filter by state, search, add a machine (admin).
import { html, delegate, $, formField, downloadText, fmtDateTime } from '../util.js';
import { icon, openDialog, toast } from '../ui.js';
import { STATE_LABEL, daysRemainingLabel } from '../../modules/availability.js';
import { nextMachineNumber } from '../../modules/machine-number.js';
import { dueTasks } from '../../modules/service-due.js';
import { boardOrder, canFinish, STATUS_LABEL as INSP_STATUS } from '../../modules/checklist.js';
import { REQ_STATUS } from '../../modules/parts-order.js';
import { takeInMachine, openOrderDialog, openStartService, openPartRequest } from '../inspection-actions.js';
import { toCsv, safeFileName } from '../../modules/csv.js';
import { todayStockholm } from '../../modules/calendar-range.js';

export async function render(ctx) {
  const { api } = ctx;
  const [machines, models, workshops] = await Promise.all([api.machines.list(), api.models.list(), api.workshops.list()]);
  // "Att göra": what needs a person today. Best effort - a failure here must never break the page itself.
  let todo = [];
  try {
    const [tasks, records] = await Promise.all([api.service.tasksAll(), api.service.recordsAll()]);
    const byModel = new Map(); tasks.forEach((t) => { if (!byModel.has(t.model_code)) byModel.set(t.model_code, []); byModel.get(t.model_code).push(t); });
    const byMachine = new Map(); records.forEach((r) => { if (!byMachine.has(r.machine_id)) byMachine.set(r.machine_id, []); byMachine.get(r.machine_id).push(r); });
    for (const m of machines) {
      const a = m.availability || {};
      if ((a.state === 'uthyrd' || a.state === 'service') && a.days_remaining && a.days_remaining <= 3) {
        todo.push({ n: m.number, kind: a.state === 'uthyrd' ? 'Hyran slutar' : 'Servicen slutar', text: daysRemainingLabel(a.days_remaining), href: '#/m/' + encodeURIComponent(m.number) + '/tillganglighet', rank: 1 });
      }
      const due = dueTasks(byModel.get(m.model_code) || [], byMachine.get(m.id) || []);
      const over = due.filter((d) => d.status === 'overdue').length; const soon = due.filter((d) => d.status === 'soon').length;
      if (over || soon) todo.push({ n: m.number, kind: 'Service', text: [over ? over + ' försenade' : '', soon ? soon + ' snart' : ''].filter(Boolean).join(', '), href: '#/m/' + encodeURIComponent(m.number) + '/service', rank: over ? 0 : 2 });
    }
    todo.sort((a, b) => a.rank - b.rank || a.n.localeCompare(b.n));
  } catch { todo = []; }

  // the incoming-machines board, the notes from running inspections and the parts to order: for staff only (this page is staff-only too)
  let board = []; let notes = []; let parts = [];
  try { [board, notes, parts] = await Promise.all([api.inspections.board(), api.inspections.notes(), api.parts.list({ status: ['requested', 'ordered'] })]); } catch { /* the rest of the page works without them */ }
  const mById = new Map(machines.map((x) => [x.id, x]));
  const link = (i) => { const mm = mById.get(i.machine_id); return mm ? '#/m/' + encodeURIComponent(mm.number) + '/besiktning/' + (i.id || i.inspection_id) : '#/'; };
  const live = boardOrder(board.filter((i) => i.status !== 'done')); const doneToday = boardOrder(board.filter((i) => i.status === 'done'));

  let filter = 'alla'; let q = '';

  const card = (m) => {
    const a = m.availability || { state: 'ledig' };
    return html`<a class="card click" href="#/m/${encodeURIComponent(m.number)}" style="color:inherit;text-decoration:none">
      <div class="row"><div class="grow"><div style="font-size:20px;font-weight:500">${m.number}</div><div class="muted">${m.name || m.model_name}</div></div>
        <span class="badge ${a.state === 'ledig' ? 'ok' : a.state === 'service' ? 'service' : 'rental'}"><span class="dot"></span>${STATE_LABEL[a.state]}</span></div>
      <div class="muted" style="margin-top:10px">${m.model_name}${m.serial ? ` · ${m.serial}` : ''}</div>
      ${a.state !== 'ledig' && a.days_remaining ? html`<div style="margin-top:4px">${daysRemainingLabel(a.days_remaining)}</div>` : ''}
      ${m.accessories && m.accessories.length ? html`<div class="row wrap" style="margin-top:8px">${m.accessories.map((x) => html`<span class="badge">${x}</span>`)}</div>` : ''}
    </a>`;
  };

  const list = () => {
    const ql = q.toLowerCase();
    const rows = machines.filter((m) => (filter === 'alla' || (m.availability || { state: 'ledig' }).state === filter)
      && (!ql || `${m.number} ${m.name} ${m.serial} ${m.order_number} ${m.model_name}`.toLowerCase().includes(ql)));
    return rows.length ? html`<div class="grid">${rows.map(card)}</div>` : html`<div class="empty">${machines.length ? 'Inga maskiner matchar.' : 'Inga maskiner än.'}${ctx.isAdmin && !machines.length ? html`<br>Lägg till den första med knappen nere till höger.` : ''}</div>`;
  };

  const counts = { alla: machines.length, ledig: 0, uthyrd: 0, service: 0 };
  machines.forEach((m) => { counts[(m.availability || { state: 'ledig' }).state]++; });

  return {
    title: 'Maskiner',
    html: html`<div class="stack">
      <div class="row wrap"><h1 class="grow">Maskiner</h1><button class="btn" data-act="export">Exportera CSV</button></div>
      <div class="card bd"><div class="row"><h3 class="grow">Inkommande maskiner <span class="muted">${live.length}</span></h3><button class="btn primary" data-act="takein">${icon('add', 18)} Ta in maskin</button></div>
        ${live.length ? html`<div class="list" style="margin-top:4px">${live.map((i) => { const mm = mById.get(i.machine_id); const pct = i.total ? Math.round((i.done / i.total) * 100) : 0;
          return html`<div class="bd-row ${i.status}"><button class="circle" data-act="bd-done" data-id="${i.id}" aria-label="Bocka av ${mm ? mm.number : ''}" title="${i.total && i.done === i.total ? 'Bocka av: besiktningen klar' : 'Signera alla punkter först'}">${icon('check', 18)}</button>
            <a class="grow" href="${link(i)}" style="color:inherit;text-decoration:none;min-width:0"><div><b>${mm ? mm.number : '?'}</b> ${mm ? mm.name || mm.model_name || '' : ''} <span class="badge ${i.status === 'paused' ? 'service' : ''}">${INSP_STATUS[i.status]}</span></div>
              <div class="muted" style="font-size:12px">Mottagen ${fmtDateTime(i.created_at)}${i.started_by_name ? ' av ' + i.started_by_name : ''} · ${i.done}/${i.total} signerade${i.notes ? ' · ' + i.notes + ' anteckn.' : ''}</div>
              <div class="progress" style="margin-top:4px;height:4px"><i style="width:${pct}%"></i></div></a>
            ${i.status === 'paused' ? html`<button class="icon-btn" data-act="bd-resume" data-id="${i.id}" aria-label="Återuppta" title="Återuppta">${icon('play', 20)}</button>` : html`<button class="icon-btn" data-act="bd-pause" data-id="${i.id}" aria-label="Pausa" title="Pausa">${icon('pause', 20)}</button>`}
            <button class="icon-btn" data-act="bd-svc" data-id="${i.id}" aria-label="Starta service" title="Starta service">${icon('wrench', 20)}</button></div>`; })}</div>` : html`<div class="muted" style="padding:8px 0">Inga maskiner väntar på besiktning. Tryck <b>Ta in maskin</b> när en kommer in - den senaste ligger överst.</div>`}
        ${doneToday.length ? html`<details style="margin-top:8px"><summary class="muted" style="cursor:pointer">Avklarade idag (${doneToday.length})</summary><div class="list">${doneToday.map((i) => { const mm = mById.get(i.machine_id); return html`<a href="${link(i)}" style="color:inherit;text-decoration:none"><b>${mm ? mm.number : '?'}</b><span class="grow muted">klar ${fmtDateTime(i.completed_at)}</span></a>`; })}</div></details>` : ''}</div>
      ${notes.length ? html`<div class="card flat"><h3>Anteckningar från besiktningar <span class="muted">${notes.length}</span></h3><p class="muted" style="margin:0;font-size:12px">Syns bara för mekaniker.</p><div class="list" style="margin-top:4px">${notes.slice(0, 8).map((n) => { const mm = mById.get(n.machine_id); return html`<a href="${link(n)}" style="color:inherit;text-decoration:none;align-items:flex-start"><b>${mm ? mm.number : '?'}</b><span class="grow"><span class="muted">${n.label}</span><br>${n.note}<div class="muted" style="font-size:12px">${n.by_name || ''} ${fmtDateTime(n.at)}</div></span>${icon('next', 18)}</a>`; })}</div>${notes.length > 8 ? html`<div class="muted">+ ${notes.length - 8} till</div>` : ''}</div>` : ''}
      ${parts.length ? html`<div class="card flat"><div class="row"><h3 class="grow">${icon('cart', 20)} Delar att beställa <span class="muted">${parts.filter((p) => p.status === 'requested').length}</span></h3><button class="btn primary" data-act="orders">Beställ</button></div>
        <div class="list" style="margin-top:4px">${parts.slice(0, 6).map((p) => html`<div><span class="grow"><b>${p.qty} ×</b> ${p.part_number ? p.part_number + ' ' : ''}${p.name} <span class="muted">· ${p.machine_number}</span></span><span class="badge ${p.status === 'ordered' ? 'service' : ''}">${REQ_STATUS[p.status]}</span></div>`)}</div>${parts.length > 6 ? html`<div class="muted">+ ${parts.length - 6} till</div>` : ''}</div>` : ''}
      ${todo.length ? html`<div class="card flat"><h3>Att göra</h3><div class="list" style="margin-top:4px">${todo.slice(0, 8).map((x) => html`<a href="${x.href}" style="color:inherit;text-decoration:none"><b>${x.n}</b><span class="grow">${x.kind}: ${x.text}</span>${icon('next', 18)}</a>`)}</div>${todo.length > 8 ? html`<div class="muted">+ ${todo.length - 8} till</div>` : ''}</div>` : ''}
      <div class="row wrap" id="chips">${[['alla', 'Alla'], ['ledig', 'Lediga'], ['uthyrd', 'Uthyrda'], ['service', 'På service']].map(([k, l]) => html`<button class="chip" data-act="f" data-k="${k}" aria-pressed="${k === filter}">${l} <span class="muted">${counts[k]}</span></button>`)}
        <label class="field grow" style="min-width:200px;max-width:320px"><span class="sr">Filtrera</span><input type="search" id="q" placeholder="Filtrera maskiner"></label></div>
      <div id="list">${list()}</div>
      ${ctx.isAdmin ? html`<button class="fab" data-act="add">${icon('add')} Ny maskin</button>` : ''}
    </div>`,
    mount(root) {
      const redraw = () => { $('#list', root).innerHTML = list().__raw; $('#chips', root).querySelectorAll('[data-k]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === filter))); };
      $('#q', root).addEventListener('input', (e) => { q = e.target.value.trim(); redraw(); });
      const guard = async (fn) => { try { await fn(); } catch (e) { toast(e.message, { error: true }); } finally { ctx.refresh(); } };
      const insp = (id) => board.find((i) => i.id === id);
      delegate(root, {
        takein: () => takeInMachine(ctx),
        orders: async () => { await openOrderDialog(ctx); ctx.refresh(); },
        'bd-pause': (el) => guard(() => api.inspections.setStatus(el.dataset.id, 'paused')),
        'bd-resume': (el) => guard(() => api.inspections.setStatus(el.dataset.id, 'open')),
        'bd-done': (el) => {
          const i = insp(el.dataset.id); if (!i) return;
          if (i.status === 'paused') return toast('Återuppta besiktningen först.', { error: true });
          if (!i.total || i.done < i.total) { toast('Signera alla punkter först - öppnar besiktningen.'); return ctx.go(link(i)); }
          guard(async () => { await api.inspections.complete(i.id); toast('Avbockad - besiktningen är klar'); });
        },
        'bd-svc': async (el) => { const i = insp(el.dataset.id); const mm = i && mById.get(i.machine_id); if (mm && await openStartService(ctx, { machine: mm, inspection: i })) ctx.refresh(); },
        f: (el) => { filter = el.dataset.k; redraw(); },
        export: () => {
          const cols = [{ label: 'Nummer', key: 'number' }, { label: 'Namn', key: 'name' }, { label: 'Modell', key: 'model_name' }, { label: 'Serienummer', key: 'serial' },
            { label: 'Ordernummer', key: 'order_number' }, { label: 'Status', get: (m) => (m.availability ? m.availability.state : '') }, { label: 'Dagar kvar', get: (m) => (m.availability ? m.availability.days_remaining : '') },
            { label: 'Tillbehör', get: (m) => (m.accessories || []).join(', ') }, { label: 'Verkstad', key: 'workshop_name' }, { label: 'Anteckningar', key: 'notes' }];
          downloadText(safeFileName('flotta-' + todayStockholm() + '.csv'), toCsv(machines, cols));
          toast('Exporterade ' + machines.length + ' maskiner');
        },
        add: async () => {
          if (!models.length) { toast('Lägg först till en maskinmodell under Admin.', { error: true }); return ctx.go('#/admin/modeller'); }
          await openDialog({
            body: html`<h2>Ny maskin</h2>
              <form class="stack" style="gap:14px" id="nf">
                <label class="field"><span>Modell</span><select name="model_code" id="mc">${models.map((m) => html`<option value="${m.code}">${m.name}${m.manufacturer ? ` (${m.manufacturer})` : ''}</option>`)}</select></label>
                <div class="banner ok" id="nn"></div>
                <label class="field"><span>Namn (valfritt)</span><input type="text" name="name" maxlength="80"></label>
                <div class="row"><label class="field grow"><span>Serienummer</span><input type="text" name="serial" maxlength="80"></label>
                  <label class="field grow"><span>Ordernummer</span><input type="text" name="order_number" maxlength="80"></label></div>
                <label class="field"><span>Verkstad</span><select name="workshop_id">${workshops.map((w) => html`<option value="${w.id}">${w.name}</option>`)}</select></label>
                <label class="check"><input type="checkbox" name="dl"> Datalogger DPV-H monterad</label>
                <label class="field"><span>Anteckningar</span><textarea name="notes" maxlength="4000"></textarea></label>
                <div class="actions"><button type="button" class="btn text" data-act="close">Avbryt</button><button class="btn primary" type="submit">Skapa maskin</button></div>
              </form>`,
            onOpen: (dlg) => {
              const sel = dlg.querySelector('#mc'); const out = dlg.querySelector('#nn');
              const upd = () => { out.textContent = `Får nummer ${nextMachineNumber(sel.value, machines.map((m) => m.number))}`; };
              sel.addEventListener('change', upd); upd();
            },
            onSubmit: async (form, c) => {
              const f = formField(form);
              const m = await api.machines.create({ model_code: f.model_code, name: f.name, serial: f.serial, order_number: f.order_number, workshop_id: f.workshop_id, notes: f.notes, accessories: f.dl ? ['Datalogger DPV-H'] : [] });
              toast(`${m.number} skapad`); c.close(); ctx.go(`#/m/${encodeURIComponent(m.number)}`);
            },
          });
        },
      });
    },
  };
}
