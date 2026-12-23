// Equipment (data logger, flow meter, weigh cell ...) connected to a machine. The database does the real work (connect_equipment in
// supabase/schema.sql); this is the same rule for the demo backend and the helpers the screens use. No DOM.
//
// A machine row carries `host_id`: for a piece of equipment, the machine it is on (null = free). A machine can have several pieces of
// equipment, but never two of the same kind: the one that is there has to be taken off first (nothing is swapped by itself). A piece of equipment is on one machine at a time.

// What fits what (the same rule is in connect_equipment): the data logger goes on Häny machines only, the flow meter on Häny and AHLM machines but
// not on the ST-5, the ST-5 VC weigh cell on the ST-5 OV only, the ID 800 rotary head and the MA 500/2 ID drifter on the MARINI MR C 30 only.
const RULES = { 'DPV-H': { makers: ['HÄNY'] }, 'FM-H': { makers: ['HÄNY', 'AHLM'], not: ['ST5OV'] }, ST5VC: { models: ['ST5OV'] }, ID800: { models: ['MRC30'] }, MA5002ID: { models: ['MRC30'] }, TE1000: { models: ['HEMH-20'] }, MA100S3R: { models: ['MR6PN'] } };
// equipment that is built on one machine: it never moves, and it is rented together with that machine
const LOCKED = { TE1000: 'HEMH', MA100S3R: 'MR-6 PN' };        // the same list as built_on() in the database
export const locked = (gear) => !!(gear && LOCKED[gear.model_code]);
export const lockText = (gear) => { const on = gear && LOCKED[gear.model_code]; return on ? `Kopplad till ${on} - hyrs ut ihop med ${on}. Kontakta oss om du vill använda egen utrustning.` : ''; };
/** locked equipment is free or out exactly when its machine is */
export const followHost = (rows) => rows.map((m) => { const h = locked(m) && m.host_id && rows.find((x) => x.id === m.host_id); return h ? { ...m, availability: h.availability } : m; });
// the rotary head and the drifter sit in the same place on the mast: only one of them can be mounted at a time
const SLOT = { ID800: 'drill', MA5002ID: 'drill' };
/** two pieces of equipment with the same slot can not be on one machine together */
export const slot = (code) => SLOT[code] || code;
const WHY = { 'DPV-H': 'DPV-H dataloggern passar bara på Häny-maskiner.', 'FM-H': 'Flödesmätaren passar bara på Häny- och AHLM-maskiner, inte på ST-5.', ST5VC: 'ST-5 VC vågcell passar bara på ST-5-maskiner.', ID800: 'Rotatorn ID 800 passar bara på MARINI MR C 30.', MA5002ID: 'Borrhammaren MA 500/2 ID passar bara på MARINI MR C 30.', TE1000: 'TE1000 sitter fast på HEMH och kan inte flyttas.', MA100S3R: 'MA 100 S 3R sitter fast på MR-6 PN och kan inte flyttas.' };
/** does this piece of equipment fit that machine? (equipment without a rule fits anywhere) */
export const fits = (equipment, host) => {
  const rule = RULES[equipment && equipment.model_code]; if (!rule) return true;
  if (rule.models) return rule.models.includes(host && host.model_code);
  if (rule.not && rule.not.includes(host && host.model_code)) return false;
  return rule.makers.includes(String((host && (host.model_manufacturer || (host.model && host.model.manufacturer))) || '').toUpperCase());
};
/** why it does not fit (a sentence) */
export const whyNot = (equipment) => WHY[equipment && equipment.model_code] || 'Utrustningen passar inte på den maskinen.';
/** can ANY piece of equipment be connected to this machine? (a Marini rig or the HEMH drill: no - the plus button is not shown) */
export const takesEquipment = (machines, host) => (machines || []).some((x) => live(x) && isGear(x) && !locked(x) && fits(x, host));

const isGear = (m) => m && m.model_category === 'utrustning';
const live = (m) => m && !m.archived_at;

/** the equipment that is on this machine (not archived) */
export const equipmentOn = (machines, hostId) => (machines || []).filter((x) => live(x) && x.host_id === hostId && isGear(x));

/** the machine a piece of equipment is on, or null (also null when that machine is archived or gone) */
export const hostOf = (machines, equipment) => (equipment && equipment.host_id ? (machines || []).find((x) => x.id === equipment.host_id && live(x)) || null : null);

/**
 * The manual buttons of the equipment on a machine, in the order the equipment is shown: "Manual - DPV-H", and for a model with documents of its
 * own (the flow meter's) "Manual - FM-H" when that is its only one, else "<document> - FM-H".
 * @returns {{label: string, href: string, external?: boolean}[]}
 */
export function gearManuals(gear, models, docLists) {
  const out = [];
  (gear || []).forEach((g, i) => {
    const code = g.model_code; const model = (models || []).find((x) => x.code === code) || {};
    const docs = (docLists && docLists[i]) || [];
    const main = model.manual_path ? { href: '#/manual/' + encodeURIComponent(code) } : model.manual_url ? { href: model.manual_url, external: true } : null;
    if (main) out.push({ label: 'Manual - ' + code, ...main });
    for (const d of docs) out.push({ label: (!main && docs.length === 1 ? 'Manual' : d.title) + ' - ' + code, href: '#/manual/' + encodeURIComponent(d.code) });
  });
  return out;
}

/**
 * The note the mechanic gets for each piece of equipment that sits on a machine, written as a checklist point in the "Före utlämning" inspection:
 * "Koppla DPV-H-1 (DPV-H dataloggare) till IC311-1". The same text is made by start_inspection / connect_equipment in the database.
 */
export const connectLabel = (gear, host) => `Koppla ${gear.number} (${gear.model_name || gear.model_code}) till ${host.number}`;
export function connectNotes(machines, hostId) {
  const host = (machines || []).find((x) => x.id === hostId && live(x)); if (!host || isGear(host)) return [];
  return equipmentOn(machines, hostId).filter((g) => !locked(g)).sort((a, b) => String(a.number).localeCompare(String(b.number))).map((g) => connectLabel(g, host));
}

export const disconnectLabel = (gear, host) => `Koppla loss ${gear.number} (${gear.model_name || gear.model_code}) från ${host.number}`;
/**
 * What a running "Före utlämning" list needs when a connection is made (on) or removed. { skip: item } marks a point "ej aktuell" (nothing is
 * ever deleted), { add: label } appends a point, null does nothing. Same rule as connect_note in the database.
 */
export function noteChange(items, gear, host, on) {
  const yes = connectLabel(gear, host), no = disconnectLabel(gear, host);
  const last = (items || []).filter((x) => (x.label === yes || x.label === no) && !(x.done && x.result === 'na')).sort((a, b) => a.position - b.position).pop();
  if (on) {
    if (!last) return { add: yes };
    if (last.label === yes) return null;
    return last.done ? { add: yes } : { skip: last };          // taken off for real: connect again; never came off: that point no longer applies
  }
  if (!last || last.label === no) return null;
  return last.done ? { add: no } : { skip: last };             // already done by a mechanic: it has to be taken off; not done: drop it
}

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
  if (!fits(e, h)) return { ok: false, conflict: 'invalid', message: whyNot(e) };
  if (e.host_id === h.id) return { ok: true, unchanged: true, set: [], equipment: e.number, host: h.number };
  // one of each kind per machine: asked first, so nobody is asked to move something that cannot go there anyway
  const twin = equipmentOn(machines, h.id).find((x) => slot(x.model_code) === slot(e.model_code) && x.id !== e.id);
  if (twin) return { ok: false, conflict: 'host_has', equipment: e.number, host: h.number, unit_id: twin.id, unit: twin.number };
  const cur = hostOf(machines, e);
  if (cur && !replace) return { ok: false, conflict: 'elsewhere', equipment: e.number, host_id: cur.id, host: cur.number, new_host: h.number };
  return { ok: true, set: [{ id: e.id, host_id: h.id }], equipment: e.number, host: h.number, was: cur ? cur.number : undefined };
}
