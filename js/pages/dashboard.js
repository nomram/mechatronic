// Maskiner: the fleet at a glance - filter by state, search, add a machine (admin).
import { html, delegate, $, formField, downloadText } from '../util.js';
import { icon, openDialog, toast } from '../ui.js';
import { STATE_LABEL, daysRemainingLabel } from '../../modules/availability.js';
import { nextMachineNumber } from '../../modules/machine-number.js';
import { dueTasks } from '../../modules/service-due.js';
import { isLocked } from '../../modules/checklist.js';
import { toCsv, safeFileName } from '../../modules/csv.js';
import { todayStockholm } from '../../modules/calendar-range.js';

export async function render(ctx) {
  const { api } = ctx;
  const [machines, models, workshops] = await Promise.all([api.machines.list(), api.models.list(), api.workshops.list()]);
  // "Att göra": what needs a person today. Best effort - a failure here must never break the page itself.
  let todo = [];
  try {
    const [tasks, records, openInsp] = await Promise.all([api.service.tasksAll(), api.service.recordsAll(), api.inspections.openAll()]);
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
    for (const i of openInsp) {
      const m = machines.find((x) => x.id === i.machine_id);
      if (m && !isLocked(i.created_at)) todo.push({ n: m.number, kind: 'Besiktning pågår', text: i.name, href: '#/m/' + encodeURIComponent(m.number) + '/besiktning/' + i.id, rank: 1 });
    }
    todo.sort((a, b) => a.rank - b.rank || a.n.localeCompare(b.n));
  } catch { todo = []; }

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
      ${todo.length ? html`<div class="card flat"><h3>Att göra</h3><div class="list" style="margin-top:4px">${todo.slice(0, 8).map((x) => html`<a href="${x.href}" style="color:inherit;text-decoration:none"><b>${x.n}</b><span class="grow">${x.kind}: ${x.text}</span>${icon('next', 18)}</a>`)}</div>${todo.length > 8 ? html`<div class="muted">+ ${todo.length - 8} till</div>` : ''}</div>` : ''}
      <div class="row wrap" id="chips">${[['alla', 'Alla'], ['ledig', 'Lediga'], ['uthyrd', 'Uthyrda'], ['service', 'På service']].map(([k, l]) => html`<button class="chip" data-act="f" data-k="${k}" aria-pressed="${k === filter}">${l} <span class="muted">${counts[k]}</span></button>`)}
        <label class="field grow" style="min-width:200px;max-width:320px"><span class="sr">Filtrera</span><input type="search" id="q" placeholder="Filtrera maskiner"></label></div>
      <div id="list">${list()}</div>
      ${ctx.isAdmin ? html`<button class="fab" data-act="add">${icon('add')} Ny maskin</button>` : ''}
    </div>`,
    mount(root) {
      const redraw = () => { $('#list', root).innerHTML = list().__raw; $('#chips', root).querySelectorAll('[data-k]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === filter))); };
      $('#q', root).addEventListener('input', (e) => { q = e.target.value.trim(); redraw(); });
      delegate(root, {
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
