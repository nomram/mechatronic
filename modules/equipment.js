// Equipment (data logger, flow meter, weigh cell ...) connected to a machine. The database does the real work (connect_equipment in
// supabase/schema.sql); this is the same rule for the demo backend and the helpers the screens use. No DOM.
//
// A machine row carries `host_id`: for a piece of equipment, the machine it is on (null = free). A machine can have several pieces of
// equipment, but not two of the same model. A piece of equipment is on one machine at a time.

// Some equipment only fits some machines: the ST-5 VC weigh cell is for ST-5 machines only (same rule in connect_equipment).
const ONLY_ON = { ST5VC: ['ST5OV'] };
/** does this piece of equipment fit that machine? */
export const fits = (equipment, host) => { const only = ONLY_ON[equipment && equipment.model_code]; return !only || only.includes(host && host.model_code); };

const isGear = (m) => m && m.model_category === 'utrustning';
const live = (m) => m && !m.archived_at;

/** the equipment that is on this machine (not archived) */
export const equipmentOn = (machines, hostId) => (machines || []).filter((x) => live(x) && x.host_id === hostId && isGear(x));

/** the machine a piece of equipment is on, or null (also null when that machine is archived or gone) */
export const hostOf = (machines, equipment) => (equipment && equipment.host_id ? (machines || []).find((x) => x.id === equipment.host_id && live(x)) || null : null);

/** every piece of equipment, with where it is: for the picker ("DPV-H-1 · free" / "FM-H-1 · on IC310-1") */
export function gearList(machines) {
  return (machines || []).filter((x) => live(x) && isGear(x)).map((g) => ({ gear: g, host: hostOf(machines, g) }));
}

/**
 * What connecting would do. Same answer as the SQL function.
 * @returns {{ ok: true, unchanged?: boolean, set: {id, host_id}[], equipment, host, was? } | { ok: false, conflict: 'elsewhere'|'host_has'|'invalid', ... }}
 */
export function planConnect(machines, equipmentId, hostId, replace = false) {
  const find = (id) => (machines || []).find((x) => x.id === id && live(x));
  const e = find(equipmentId); const h = find(hostId);
  if (!e || !h) return { ok: false, conflict: 'invalid', message: 'Maskinen finns inte.' };
  if (!isGear(e)) return { ok: false, conflict: 'invalid', message: 'Bara utrustning kan kopplas till en maskin.' };
  if (isGear(h)) return { ok: false, conflict: 'invalid', message: 'Utrustning kan inte kopplas till annan utrustning.' };
  if (!fits(e, h)) return { ok: false, conflict: 'invalid', message: 'ST-5 VC vågcell passar bara på ST-5-maskiner.' };
  if (e.host_id === h.id) return { ok: true, unchanged: true, set: [], equipment: e.number, host: h.number };
  const cur = hostOf(machines, e);
  if (cur && !replace) return { ok: false, conflict: 'elsewhere', equipment: e.number, host_id: cur.id, host: cur.number, new_host: h.number };
  const set = [];
  const twin = equipmentOn(machines, h.id).find((x) => x.model_code === e.model_code && x.id !== e.id);
  if (twin) {
    if (!replace) return { ok: false, conflict: 'host_has', equipment: e.number, host: h.number, unit_id: twin.id, unit: twin.number };
    set.push({ id: twin.id, host_id: null });
  }
  set.push({ id: e.id, host_id: h.id });
  return { ok: true, set, equipment: e.number, host: h.number, was: cur ? cur.number : undefined };
}
