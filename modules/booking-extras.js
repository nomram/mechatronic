// Options and extra equipment on a booking. A model can say what it can be booked together with (machine_models.options):
//   { kind: 'item',   label: 'DPV-H dataloggare', model: 'DPV-H' }          another unit that is booked at the same time ("Med DPV-H")
//   { kind: 'choice', label: 'Vågcell', choices: ['Med vågcell', 'Utan vågcell'], default: 'Med vågcell' }   one of several, kept on the booking
// The database stores whatever an administrator wrote, so everything is read defensively here. No DOM in this file.

const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** @returns {{items:{label:string,model:string}[], choices:{label:string,choices:string[],default:string}[]}} */
export function optionsOf(model) {
  const out = { items: [], choices: [] };
  const raw = model && Array.isArray(model.options) ? model.options.slice(0, 10) : [];
  for (const o of raw) {
    if (!o || typeof o !== 'object') continue;
    if (o.kind === 'item') {
      const label = clean(o.label, 80); const code = clean(o.model, 30).toUpperCase();
      if (label && code && !out.items.some((x) => x.model === code)) out.items.push({ label, model: code });
    } else if (o.kind === 'choice') {
      const label = clean(o.label, 60); const choices = (Array.isArray(o.choices) ? o.choices : []).map((c) => clean(c, 60)).filter(Boolean).slice(0, 6);
      if (label && choices.length >= 2) out.choices.push({ label, choices, default: choices.includes(o.default) ? o.default : choices[0] });
    }
  }
  return out;
}

/** is this machine taken (not cancelled) at any time inside [startIso, endIso)? `ignore` = event ids that do not count (the booking being edited) */
export function takenBy(events, machineId, startIso, endIso, ignore = []) {
  const s = new Date(startIso).getTime(); const e = new Date(endIso).getTime();
  return (events || []).filter((x) => x.machine_id === machineId && !x.cancelled_at && !ignore.includes(x.id)
    && new Date(x.starts_at).getTime() < e && new Date(x.ends_at).getTime() > s);
}

/** the first unit of a model that is free in the period, else null. `machines` rows carry model_code and number. */
export function freeUnit(machines, events, modelCode, startIso, endIso, exclude = []) {
  const units = (machines || []).filter((m) => m.model_code === modelCode && !m.archived_at && !exclude.includes(m.id));
  return units.find((m) => !takenBy(events, m.id, startIso, endIso).length) || null;
}

/** every unit of the model, with whether it is free: for a line like "DPV-H-1: ledig" */
export function unitsOf(machines, events, modelCode, startIso, endIso) {
  return (machines || []).filter((m) => m.model_code === modelCode && !m.archived_at).map((m) => ({ machine: m, taken: takenBy(events, m.id, startIso, endIso) }));
}

/**
 * What one save creates: the main booking plus a booking for each wanted piece of equipment and each extra machine, all with the same period.
 * @param {{main:object, choices:string[], itemUnits:object[], extraIds:string[], machines:object[]}} p  main = the machine row; itemUnits = machines picked for the "Med ..." options
 * @returns {{machine:object, options:string[], role:'main'|'item'|'extra'}[]} the machine rows are distinct; a machine is never booked twice in one save
 */
export function bookingPlan({ main, choices = [], itemLabels = [], itemUnits = [], extraIds = [], machines = [] }) {
  const seen = new Set([main.id]); const out = [{ machine: main, options: [...choices, ...itemLabels], role: 'main' }];
  for (const u of itemUnits) if (u && !seen.has(u.id)) { seen.add(u.id); out.push({ machine: u, options: [`Till ${main.number}`], role: 'item' }); }
  for (const id of extraIds) { const m = machines.find((x) => x.id === id); if (m && !seen.has(m.id)) { seen.add(m.id); out.push({ machine: m, options: [`Med ${main.number}`], role: 'extra' }); } }
  return out;
}

/** the other bookings in the same group (same period, booked together) */
export function groupMates(events, event) {
  if (!event || !event.group_id) return [];
  return (events || []).filter((x) => x.group_id === event.group_id && x.id !== event.id && !x.cancelled_at);
}

/** at most 10 short option texts, as the database stores them */
export function cleanOptions(list) {
  return (Array.isArray(list) ? list : []).map((x) => clean(x, 80)).filter(Boolean).slice(0, 10);
}

/** the machines (units) with no booking at all inside [startIso, endIso) - for the calendar's "Visa lediga" */
export function freeMachines(machines, events, startIso, endIso, exclude = []) {
  const s = new Date(startIso).getTime(); const e = new Date(endIso).getTime();
  const busy = new Set();
  for (const x of events || []) if (!x.cancelled_at && new Date(x.starts_at).getTime() < e && new Date(x.ends_at).getTime() > s) busy.add(x.machine_id);
  return (machines || []).filter((m) => !m.archived_at && !busy.has(m.id) && !exclude.includes(m.id));
}
