// Maskiner: the fleet at a glance - filter by state, search, add a machine (admin).
import { html, delegate, $, formField, downloadText, fmtDateTime, modelPic } from '../util.js';
import { icon, openDialog, toast } from '../ui.js';
import { stateLabel, daysRemainingLabel } from '../../modules/availability.js';
import { nextMachineNumber, compactNumber } from '../../modules/machine-number.js';
import { dueTasks } from '../../modules/service-due.js';
import { boardOrder, isLive, STATUS_LABEL as INSP_STATUS } from '../../modules/checklist.js';
import { REQ_STATUS } from '../../modules/parts-order.js';
import { takeInMachine, finishInspection, openOrderDialog, openStartService } from '../inspection-actions.js';
import { toCsv, safeFileName } from '../../modules/csv.js';
import { todayStockholm } from '../../modules/calendar-range.js';
import { isoWeek } from '../../modules/holidays-se.js';
import { equipmentOn, hostOf } from '../../modules/equipment.js';
import { mountCards } from '../card-view.js';
import { activeChoice } from '../../modules/looks-core.js';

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
  const link = (i) => { const mm = mById.get(i.machine_id); return mm ? '#/m/' + encodeURIComponent(mm.number) + '/besiktning/' + (i.inspection_id || i.id) : '#/'; };
  const live = boardOrder(board.filter(isLive)); const doneToday = boardOrder(board.filter((i) => i.status === 'done'));

  const mem = ctx.mem || { get: (k, d) => d, set() {} };          // (an old main.js in a stale tab has none)
  let filter = mem.get('filter', 'alla'); let q = mem.get('q', '');      // kept when you open a machine and come back
  const stateOf = (m) => (m.availability || { state: 'ledig' }).state;
  const stateClass = (s) => (s === 'ledig' ? 'ok' : s === 'service' ? 'service' : 'rental');

  const card = (m) => {
    const a = m.availability || { state: 'ledig' };
    return html`<a class="card click fleet-card plain" href="#/m/${encodeURIComponent(m.number)}">
      <div class="row fleet-head${equipmentOn(machines, m.id).length ? ' geared' : ''}" style="align-items:flex-start"><span class="fleet-pics">${modelPic(m.model_code, { cls: 'fleet-photo', size: 64 })}${equipmentOn(machines, m.id).map((g) => html`<span class="fleet-plus" aria-hidden="true">+</span><span class="gear-hit" data-act="opengear" data-n="${g.number}" title="Öppna ${g.number}">${modelPic(g.model_code, { cls: 'fleet-gear', size: 40 })}</span>`)}</span><div class="grow"><div class="no">${m.number}</div><div class="muted">${m.name || m.model_name}</div>${m.model_manufacturer ? html`<div class="muted small mfr">${m.model_manufacturer}</div>` : ''}</div>
        <span class="badge ${stateClass(a.state)}"><span class="dot"></span>${stateLabel(a)}</span></div>
      ${a.state !== 'ledig' && a.days_remaining ? html`<div class="small">${daysRemainingLabel(a.days_remaining)}</div>` : ''}
      ${(() => { const on = equipmentOn(machines, m.id); const host = hostOf(machines, m); return on.length ? html`<div class="small equip-note">Utrustad med ${on.map((g) => g.model_name || g.model_code).join(' + ')}</div>` : host ? html`<div class="small equip-note">Sitter på ${host.number}</div>` : ''; })()}
      <div class="meta"><span class="grow">${m.model_name}${m.serial ? ` · ${m.serial}` : ''}</span>${(m.accessories || []).map((x) => html`<span class="badge">${x}</span>`)}</div>
    </a>`;
  };

  const shown = () => {
    const ql = q.toLowerCase();
    return machines.filter((m) => (filter === 'alla' || stateOf(m) === filter)
      && (!ql || `${m.number} ${m.name} ${m.serial} ${m.order_number} ${m.model_name}`.toLowerCase().includes(ql) || (compactNumber(ql) && compactNumber(m.number).includes(compactNumber(ql)))));
  };
  const asCards = () => activeChoice('list') === 'kort' && machines.length > 0;      // "Kort" is drawn by js/card-view.js into the same box
  const list = () => {
    if (asCards()) return '';
    const rows = shown();
    const gear = rows.filter((m) => m.model_category === 'utrustning'), mach = rows.filter((m) => m.model_category !== 'utrustning');     // machines and their equipment (tillbehör) apart
    return rows.length ? html`${mach.length ? html`<div class="grid">${mach.map(card)}</div>` : ''}${gear.length ? html`<h3 class="fleet-sub">Tillbehör och utrustning <span class="count">${gear.length}</span></h3><div class="grid">${gear.map(card)}</div>` : ''}` : html`<div class="empty">${machines.length ? 'Inga maskiner matchar.' : 'Inga maskiner än.'}${ctx.isAdmin && !machines.length ? html`<br>Lägg till den första med knappen <b>Ny maskin</b>.` : ''}</div>`;
  };

  const counts = { alla: machines.length, ledig: 0, uthyrd: 0, service: 0 };
  machines.forEach((m) => { counts[stateOf(m)]++; });

  // the four tiles are the fleet's state at a glance AND its filter
  const TILES = [['alla', 'Alla', 'all'], ['ledig', 'Lediga', 'ok'], ['uthyrd', 'Uthyrda', 'rental'], ['service', 'Service', 'service']];
  const HEADING = { alla: 'Maskinpark', ledig: 'Lediga maskiner', uthyrd: 'Uthyrda maskiner', service: 'På service' };
  const today = todayStockholm();
  const dateLine = `${new Intl.DateTimeFormat('sv-SE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Stockholm' }).format(new Date())} · vecka ${isoWeek(today)}`;
  const num = (id) => { const mm = mById.get(id); return mm ? mm.number : '?'; };

  const queueRow = (i) => {
    const mm = mById.get(i.machine_id); const pct = i.total ? Math.round((i.done / i.total) * 100) : 0;
    return html`<div class="item bd-row ${i.status}"><button class="circle" data-act="bd-done" data-id="${i.id}" aria-label="Bocka av ${mm ? mm.number : ''}" title="${i.total && i.done === i.total ? 'Bocka av: besiktningen klar' : 'Signera alla punkter först'}">${icon('check', 18)}</button>
      <a class="grow plain" href="${link(i)}"><div><b>${num(i.machine_id)}</b> ${mm ? mm.name || mm.model_name || '' : ''} <span class="badge ${i.status === 'paused' ? 'service' : ''}">${INSP_STATUS[i.status]}</span>${i.faults ? html` <span class="badge danger">${i.faults} fel</span>` : ''}</div>
        <div class="muted small">Mottagen ${fmtDateTime(i.created_at)}${i.started_by_name ? ' av ' + i.started_by_name : ''} · ${i.done}/${i.total} signerade${i.notes ? ' · ' + i.notes + ' anteckn.' : ''}</div>
        <div class="progress"><i style="width:${pct}%"></i></div></a>
      <div class="actions">${i.status === 'paused' ? html`<button class="btn text sm bd-act" data-act="bd-resume" data-id="${i.id}" aria-label="Återuppta" title="Återuppta">${icon('play', 18)}<span>Återuppta</span></button>` : html`<button class="btn text sm bd-act" data-act="bd-pause" data-id="${i.id}" aria-label="Pausa" title="Pausa">${icon('pause', 18)}<span>Pausa</span></button>`}
        <button class="btn text sm bd-act" data-act="bd-svc" data-id="${i.id}" aria-label="Starta service" title="Starta service">${icon('wrench', 18)}<span>Service</span></button></div></div>`;
  };

  const queue = html`<section class="panel">
    <div class="panel-head">${icon('inbox', 20)}<h2>Inkommande<span class="not-mobile"> maskiner</span></h2><span class="count">${live.length}</span><span class="grow"></span><button class="btn primary sm" data-act="takein">${icon('add', 16)} Ta in maskin</button></div>
    ${live.length ? live.map(queueRow) : html`<div class="panel-note">Inga maskiner väntar på besiktning. Tryck <b>Ta in maskin</b> när en kommer in - den senaste ligger överst.</div>`}
    ${doneToday.length ? html`<details class="panel-foot"><summary>Avklarade idag (${doneToday.length})</summary><div class="list">${doneToday.map((i) => html`<a class="plain" href="${link(i)}"><span class="tag">${num(i.machine_id)}</span><span class="grow">klar ${fmtDateTime(i.completed_at)}</span></a>`)}</div></details>` : ''}
  </section>`;

  const todoPanel = todo.length ? html`<section class="panel">
    <div class="panel-head">${icon('clock', 20)}<h2>Att göra</h2><span class="count">${todo.length}</span></div>
    ${todo.slice(0, 8).map((x) => html`<a class="item" href="${x.href}"><span class="dot" style="color:var(${x.rank === 0 ? '--danger' : x.rank === 1 ? '--primary' : '--service'})"></span><span class="tag">${x.n}</span><span class="grow">${x.kind}: ${x.text}</span>${icon('next', 16)}</a>`)}
    ${todo.length > 8 ? html`<div class="panel-foot">+ ${todo.length - 8} till</div>` : ''}</section>` : '';

  const toOrder = parts.filter((p) => p.status === 'requested').length;
  const partsPanel = parts.length ? html`<section class="panel">
    <div class="panel-head">${icon('basket', 20)}<h2>Reservdelar</h2><span class="count" title="Att beställa">${toOrder}</span><span class="grow"></span><button class="btn sm ${toOrder ? 'primary' : ''}" data-act="orders">${toOrder ? 'Beställ' : 'Beställningslistan'}</button></div>
    ${parts.slice(0, 6).map((p) => html`<div class="item"><div class="grow"><div class="title">${p.qty} × ${p.part_number ? p.part_number + ' ' : ''}${p.name}</div><div class="muted small">${p.machine_number}</div></div><span class="badge ${p.status === 'ordered' ? 'service' : ''}">${REQ_STATUS[p.status]}</span></div>`)}
    ${parts.length > 6 ? html`<div class="panel-foot">+ ${parts.length - 6} till</div>` : ''}</section>` : '';

  const notesPanel = notes.length ? html`<section class="panel">
    <div class="panel-head">${icon('note', 20)}<h2>Anteckningar</h2><span class="count">${notes.length}</span><span class="grow"></span><span class="muted small">Syns bara för mekaniker</span></div>
    ${notes.slice(0, 8).map((n) => html`<a class="item top" href="${link(n)}"><span class="tag">${num(n.machine_id)}</span><span class="grow"><div class="title">${n.fault ? html`<span class="badge danger">Fel</span> ` : ''}${n.note}</div><div class="muted small">${n.label}</div><div class="muted small">${n.by_name || ''} ${n.at ? fmtDateTime(n.at) : ''}</div></span>${icon('next', 16)}</a>`)}
    ${notes.length > 8 ? html`<div class="panel-foot">+ ${notes.length - 8} till</div>` : ''}</section>` : '';

  const hasSide = todo.length || parts.length || notes.length;

  return {
    title: 'Maskiner',
    html: html`<div class="stack" style="gap:18px">
      <div class="page-head"><div class="grow"><div class="sub">${dateLine}</div><h1>Maskiner</h1></div>
        <button class="btn" data-act="export" aria-label="Exportera CSV" title="Exportera CSV">${icon('download', 18)}<span class="not-mobile">Exportera CSV</span></button>
        ${ctx.isAdmin ? html`<button class="btn primary not-mobile" data-act="add">${icon('add', 18)} Ny maskin</button>` : ''}</div>
      <div class="stats" id="tiles">${TILES.map(([k, l, c]) => html`<button class="stat" data-act="tile" data-k="${k}" aria-pressed="${k === filter}"><span><span class="dot ${c}"></span>${l}</span><b>${counts[k]}</b></button>`)}</div>
      <div class="cols ${hasSide ? 'two' : ''}">${queue}${hasSide ? html`<div class="stack">${todoPanel}${partsPanel}${notesPanel}</div>` : ''}</div>
      <div class="section-head" id="fleet"><h2 id="fleettitle">${HEADING[filter]}</h2><button class="chip on hidden" id="showall" data-act="showall">Visa alla ${icon('close', 14)}</button>
        <label class="field filter"><span class="sr">Filtrera</span><input type="search" id="q" placeholder="Filtrera maskiner" value="${q}"></label></div>
      <div id="list">${list()}</div>
      ${ctx.isAdmin ? html`<button class="fab only-mobile" data-act="add">${icon('add', 20)} Ny maskin</button>` : ''}
    </div>`,
    mount(root) {
      const box = $('#list', root);
      const cards = mountCards(box, { ctx, machines, models, narrowed: () => filter !== 'alla' || !!q });
      const drawList = () => { if (asCards()) cards.draw(shown()); else box.innerHTML = list().__raw; };
      if (asCards()) drawList();
      // the choice under Utseende changed while this page is open
      const onLooks = () => { if (box.isConnected) drawList(); else removeEventListener('mp:looks', onLooks); };
      addEventListener('mp:looks', onLooks);
      const redraw = () => {
        drawList();
        $('#fleettitle', root).textContent = HEADING[filter];
        $('#showall', root).classList.toggle('hidden', filter === 'alla');
        $('#tiles', root).querySelectorAll('[data-k]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === filter)));
      };
      $('#q', root).addEventListener('input', (e) => { q = e.target.value.trim(); mem.set('q', q); redraw(); });
      const guard = async (fn) => { try { await fn(); } catch (e) { toast(e.message, { error: true }); } finally { ctx.refresh(); } };
      const insp = (id) => board.find((i) => i.id === id);
      delegate(root, {
        opengear: (el, e) => { e.preventDefault(); e.stopPropagation(); ctx.go(`#/m/${encodeURIComponent(el.dataset.n)}`); },
        takein: () => takeInMachine(ctx),
        orders: async () => { await openOrderDialog(ctx); ctx.refresh(); },
        'bd-pause': (el) => guard(() => api.inspections.setStatus(el.dataset.id, 'paused')),
        'bd-resume': (el) => guard(() => api.inspections.setStatus(el.dataset.id, 'open')),
        'bd-done': (el) => {
          const i = insp(el.dataset.id); if (!i) return;
          if (i.status === 'paused') return toast('Återuppta besiktningen först.', { error: true });
          if (!i.total || i.done < i.total) { toast('Signera alla punkter först - öppnar besiktningen.'); return ctx.go(link(i)); }
          guard(() => finishInspection(ctx, { machine: mById.get(i.machine_id), id: i.id }));
        },
        'bd-svc': async (el) => { const i = insp(el.dataset.id); const mm = i && mById.get(i.machine_id); if (mm && await openStartService(ctx, { machine: mm, inspection: i })) ctx.refresh(); },
        tile: (el) => { filter = el.dataset.k; mem.set('filter', filter); redraw(); $('#fleet', root).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); },
        showall: () => { filter = 'alla'; mem.set('filter', filter); redraw(); },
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
