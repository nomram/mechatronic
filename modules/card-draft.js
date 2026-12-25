// The card view's "not sent yet" changes: connections are only planned here until somebody confirms them. No DOM, no backend.
// A draft is { [equipmentId]: { base: hostId | null, host: hostId | null } } - where it sat when the change was made, and where it should go.
import { planConnect, hostOf, slot } from './equipment.js';

const unit = (machines, id) => (machines || []).find((m) => m.id === id) || null;
/** where a piece of equipment sits today (null when it is free, or its machine is archived) */
export const savedHost = (machines, gearId) => { const h = hostOf(machines, unit(machines, gearId)); return h ? h.id : null; };
/** the machines as they would be after the draft */
export const effective = (machines, draft) => (machines || []).map((m) => (draft[m.id] ? { ...m, host_id: draft[m.id].host } : m));

/** may this go there, counting the changes already planned? The same answer as planConnect (moving is always asked for on screen) */
export const check = (machines, draft, gearId, hostId) => planConnect(effective(machines, draft), gearId, hostId, true);

/** a new draft with the equipment planned onto hostId (null = taken off); a change that ends where it started disappears */
export function stage(machines, draft, gearId, hostId) {
  const next = { ...draft };
  const base = next[gearId] ? next[gearId].base : savedHost(machines, gearId);
  if (hostId === base) delete next[gearId]; else next[gearId] = { base, host: hostId };
  return next;
}

/** take one planned change back - and with it whatever was planned into the place it goes back to (one of each kind per machine) */
export function unstage(machines, draft, gearId) {
  const entry = draft[gearId]; if (!entry) return draft;
  let next = { ...draft }; delete next[gearId];
  const g = unit(machines, gearId);
  if (entry.base && g) {
    for (const [id, d] of Object.entries(next)) {
      const other = unit(machines, id);
      if (next[id] && d.host === entry.base && other && slot(other.model_code) === slot(g.model_code)) next = unstage(machines, next, id);
    }
  }
  return next;
}

/** planned changes that no longer match reality (somebody else changed that equipment): nothing may be sent for them */
export const stale = (machines, draft) => Object.keys(draft).filter((id) => !unit(machines, id) || unit(machines, id).archived_at || savedHost(machines, id) !== draft[id].base);

/** one line per planned change, in the words the screen uses */
export function describe(machines, draft) {
  const no = (id) => (unit(machines, id) || {}).number || '?';
  return Object.entries(draft).map(([id, d]) => ({ id, from: d.base, to: d.host,
    text: d.base && d.host ? `Flytta ${no(id)} från ${no(d.base)} till ${no(d.host)}` : d.host ? `Koppla ${no(id)} till ${no(d.host)}` : `Koppla loss ${no(id)} från ${no(d.base)}` }));
}

/**
 * The calls to make, in an order that never puts two of a kind on one machine on the way: take-offs first, then every connection whose place
 * is free; two units that change places need one of them taken off in between.
 * @returns {{ op: 'connect' | 'disconnect', gear: string, host?: string }[]}
 */
export function applyOrder(machines, draft) {
  const at = new Map((machines || []).map((m) => [m.id, savedHost(machines, m.id)]));
  const kind = (id) => slot((unit(machines, id) || {}).model_code);
  const taken = (hostId, gearId) => [...at].some(([id, host]) => id !== gearId && host === hostId && kind(id) === kind(gearId));
  const ops = []; let todo = [];
  for (const [id, d] of Object.entries(draft)) {
    if (d.host) todo.push([id, d.host]);
    else { ops.push({ op: 'disconnect', gear: id }); at.set(id, null); }
  }
  while (todo.length) {
    const i = todo.findIndex(([id, host]) => !taken(host, id));
    if (i < 0) {
      const [id] = todo.find(([x]) => at.get(x)) || [];
      if (!id) { for (const [gear, host] of todo) ops.push({ op: 'connect', gear, host }); break; }      // the database will say what is in the way
      ops.push({ op: 'disconnect', gear: id }); at.set(id, null);
      continue;
    }
    const [[gear, host]] = todo.splice(i, 1);
    ops.push({ op: 'connect', gear, host }); at.set(gear, host);
  }
  return ops;
}

// ---- the order of a pile, front first. The card that is picked goes to the front, the ones that were in front of it each move one
// place back, and the ones behind it stay where they are.
export const toFront = (list, id) => [id, ...list.filter((x) => x !== id)];

/**
 * @param {string[]|undefined} saved the order as last left
 * @param {string[]} ids what is in the pile now, the machine first
 */
export function pileOrder(saved, ids) {
  const kept = (saved || []).filter((x) => ids.includes(x));
  const all = [...kept, ...ids.filter((x) => !kept.includes(x))];          // newly connected: at the back
  return saved && saved.length && !ids.includes(saved[0]) ? toFront(all, ids[0]) : all;   // the top card was taken off: the machine shows
}
