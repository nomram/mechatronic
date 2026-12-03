// Maskiner: the fleet at a glance - filter by state, search, add a machine (admin).
import { html, delegate, $, formField } from '../util.js';
import { icon, openDialog, toast } from '../ui.js';
import { STATE_LABEL, daysRemainingLabel } from '../../modules/availability.js';
import { nextMachineNumber } from '../../modules/machine-number.js';

export async function render(ctx) {
  const { api } = ctx;
  const [machines, models, workshops] = await Promise.all([api.machines.list(), api.models.list(), api.workshops.list()]);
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
      <div class="row wrap"><h1 class="grow">Maskiner</h1></div>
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
