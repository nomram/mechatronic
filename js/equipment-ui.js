// Connecting equipment (a data logger, a flow meter, a weigh cell) to a machine, from either side:
//   - on a machine: the big plus next to its picture -> pick a piece of equipment
//   - on a piece of equipment: "Koppla till maskin" -> pick a machine
// A piece of equipment is on one machine at a time. When the one you pick is already on another machine you are told which (with a link)
// and asked whether to break that pair and make the new one. A machine takes one of each kind: if it already has one, you are told so. All the rules are in the database (connect_equipment) and modules/equipment.js.
import { DRILL_UNITS } from '../modules/drill-units.js';
import { html, modelPic } from './util.js';
import { icon, openDialog, toast } from './ui.js';
import { gearList, hostOf, fits } from '../modules/equipment.js';

const stateText = (a) => ({ ledig: 'Ledig', uthyrd: 'Uthyrd', service: 'På service' }[(a || {}).state] || '');

/** @returns {Promise<boolean>} true when something was connected */
export async function openConnectDialog({ api, machines, machine }) {
  const asHost = machine.model_category !== 'utrustning';
  const gear = machine.model_category === 'utrustning';
  const rows = asHost
    ? gearList(machines).filter(({ gear: g }) => fits(g, machine)).map(({ gear: g, host }) => ({ m: g, note: host ? `sitter på ${host.number}` : 'ledig att koppla', busy: !!host && host.id !== machine.id, here: !!host && host.id === machine.id }))
    : machines.filter((x) => !x.archived_at && x.model_category !== 'utrustning' && fits(machine, x)).map((h) => ({ m: h, note: stateText(h.availability), busy: false, here: machine.host_id === h.id }));
  let done = false; const picked = new Set();

  const connect = async (equipment, host, replace) => {
    const r = await api.machines.connectEquipment(equipment.id, host.id, { replace });
    if (r.ok) { toast(r.unchanged ? `${equipment.number} sitter redan på ${host.number}.` : `${equipment.number} är kopplad till ${host.number}.`); return true; }
    return r;
  };

  async function ask(equipment, host) {
    let r;
    try { r = await connect(equipment, host, false); } catch (e) { toast(e.message || 'Det gick inte att koppla.', { error: true }); return false; }
    if (r === true) return true;
    // the machine already has one of that kind: say so (nothing is swapped)
    if (r.conflict === 'host_has') {
      await openDialog({
        body: html`<div class="stack"><h2>Det sitter redan ${DRILL_UNITS.some((d) => d.model === equipment.model_code) ? 'en rotator eller borrhammare' : 'en sådan'} där</h2>
          <p><a href="#/m/${encodeURIComponent(r.unit)}" target="_blank" rel="noopener">${r.unit}</a> är redan kopplad till <b>${r.host}</b>. ${DRILL_UNITS.some((d) => d.model === equipment.model_code) ? 'Bara en kan sitta monterad åt gången.' : 'En maskin kan bara ha en av varje sort.'}</p>
          <p>Koppla loss ${r.unit} först om du vill sätta dit ${r.equipment}.</p>
          <div class="row" style="justify-content:flex-end"><button class="btn primary" data-act="no">Okej</button></div></div>`,
        on: { no: (el, e, c) => c.close() },
      });
      return false;
    }
    // it sits on another machine: say where, and ask
    let yes = false;
    const text = html`Vi har redan <b>${r.equipment}</b> kopplad till <a href="#/m/${encodeURIComponent(r.host)}" target="_blank" rel="noopener">${r.host}</a>. Vill du koppla loss den från den maskinen och koppla den till <b>${r.new_host}</b>? Paret ${r.equipment} + ${r.host} bryts och ett nytt par skapas.`;
    await openDialog({
      body: html`<div class="stack"><h2>Redan kopplad</h2><p>${text}</p>
        <div class="row" style="justify-content:flex-end;gap:8px"><button class="btn" data-act="no">Avbryt</button><button class="btn primary" data-act="yes">Ja, koppla om</button></div></div>`,
      on: { no: (el, e, c) => c.close(), yes: (el, e, c) => { yes = true; c.close(); } },
    });
    if (!yes) return false;
    try { await connect(equipment, host, true); return true; } catch (e) { toast(e.message || 'Det gick inte att koppla.', { error: true }); return false; }
  }

  await openDialog({
    wide: true,
    body: html`<div class="stack">
      <div class="row"><h2 class="grow">${icon('add', 22)} ${asHost ? `Koppla utrustning till ${machine.number}` : `Koppla ${machine.number} till en maskin`}</h2><button class="icon-btn" data-act="close" aria-label="Stäng">${icon('close')}</button></div>
      <p class="muted">${asHost ? 'Välj en eller flera saker som ska sitta på maskinen. Varje sak kan sitta på en maskin i taget.' : 'Välj maskinen den ska sitta på.'}</p>
      <div class="list pick-list">${rows.length ? rows.map((r, i) => html`<button type="button" class="item pick ${r.here ? 'on' : ''}" data-act="pick" data-i="${i}" aria-pressed="false">
          ${modelPic(r.m.model_code, { size: 44 })}<span class="grow"><b>${r.m.number}</b> <span class="muted">${r.m.name || r.m.model_name}${r.m.model_manufacturer ? ' · ' + r.m.model_manufacturer : ''}</span><br><span class="muted small">${r.here ? 'sitter redan här' : r.note}</span></span>
          ${r.busy ? html`<span class="badge service">sitter på annan maskin</span>` : ''}${r.here ? html`<span class="badge ok">kopplad</span>` : ''}</button>`) : html`<div class="empty">${asHost ? 'Det finns ingen utrustning som passar den här maskinen.' : 'Det finns inga maskiner.'}</div>`}</div>
      ${asHost && rows.length ? html`<div class="row" style="justify-content:flex-end;gap:8px"><button type="button" class="btn" data-act="close">Avbryt</button><button type="button" class="btn primary" data-act="go" disabled>Koppla valda</button></div>` : ''}</div>`,
    on: {
      close: (el, e, c) => c.close(),
      // on a machine: tick one or more, then connect them all; on a piece of equipment: the machine you pick is the one
      pick: async (el, e, c) => {
        const i = Number(el.dataset.i); const r = rows[i]; if (!r || r.here) return;
        if (!asHost) { if (await ask(machine, r.m)) { done = true; c.close(); } return; }
        const on = !picked.has(i); if (on) picked.add(i); else picked.delete(i);
        el.classList.toggle('sel', on); el.setAttribute('aria-pressed', String(on));
        const go = c.dlg.querySelector('[data-act=go]'); go.disabled = !picked.size; go.textContent = picked.size ? `Koppla ${picked.size} valda` : 'Koppla valda';
      },
      go: async (el, e, c) => {
        el.disabled = true;
        for (const i of [...picked].sort((a, b) => a - b)) { if (await ask(rows[i].m, machine)) done = true; }
        if (done) c.close(); else el.disabled = !picked.size;
      },
    },
  });
  return done;
}

/** break the pair (asks first is the caller's business) */
export async function disconnect(api, equipment) {
  try { await api.machines.disconnectEquipment(equipment.id); toast(`${equipment.number} är inte längre kopplad.`); return true; }
  catch (e) { toast(e.message || 'Det gick inte att koppla loss.', { error: true }); return false; }
}

/** where a piece of equipment sits, for a line of text */
export const whereIs = (machines, equipment) => { const h = hostOf(machines, equipment); return h ? h.number : ''; };
