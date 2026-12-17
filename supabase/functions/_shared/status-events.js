// What happened to a machine, and who is told. Pure: no network, no database - the Edge Function status-notify feeds it rows and sends what it returns.
//
// A machine has three yes/no facts that matter to the workshop:
//   inspecting  an incoming inspection is running or paused (the machine stands in the workshop)
//   rented      a rental event covers "now"
//   service     a service event covers "now"
// A change in one of them is an event the people who follow the machine hear about:
//   incoming         the machine came in to the mechanic (the incoming inspection started)
//   inspection_done  the inspection ended: passed (no faults), with faults, or cancelled
//   rented_out       it left for rent out (the rental period started)
//   rental_ended     the rental period ended
//   service_started / service_ended
import { smsText } from './sms-gateway.js';

export const KINDS = ['incoming', 'inspection_done', 'rented_out', 'rental_ended', 'service_started', 'service_ended'];

/** @param {{events?:{kind:string,starts_at:string,ends_at:string,cancelled_at?:string|null}[], inspecting?:boolean}} m  @param {Date} now */
export function flagsOf({ events = [], inspecting = false } = {}, now = new Date()) {
  const t = now.getTime(); let rented = false; let service = false;
  for (const e of events) {
    if (e.cancelled_at) continue;
    const s = new Date(e.starts_at).getTime(); const en = new Date(e.ends_at).getTime();
    if (!(s <= t && en > t)) continue;
    if (e.kind === 'rental') rented = true; else if (e.kind === 'service') service = true;
  }
  return { inspecting: !!inspecting, rented, service };
}

/** the events between two states, in the order a person would tell them */
export function diffFlags(before, after) {
  const out = [];
  if (!before.inspecting && after.inspecting) out.push('incoming');
  if (before.inspecting && !after.inspecting) out.push('inspection_done');
  if (!before.service && after.service) out.push('service_started');
  if (before.service && !after.service) out.push('service_ended');
  if (!before.rented && after.rented) out.push('rented_out');
  if (before.rented && !after.rented) out.push('rental_ended');
  return out;
}

/** @param {string} kind  @param {{result?:'passed'|'faults'|'cancelled', faults?:number}} [o] */
export function wording(kind, o = {}) {
  switch (kind) {
    case 'incoming': return 'har kommit in till mekaniker - besiktning pågår';
    case 'inspection_done':
      if (o.result === 'cancelled') return 'besiktningen avbröts';
      if (o.result === 'faults') return `besiktningen är klar med ${o.faults} fel`;
      return 'besiktningen är godkänd - inga fel';
    case 'rented_out': return 'har lämnat för uthyrning';
    case 'rental_ended': return 'hyresperioden är slut';
    case 'service_started': return 'service har startat';
    case 'service_ended': return 'service är klar';
    default: return 'har ändrat status';
  }
}

/** an administrator hears about every machine; a mechanic about the machines nobody in particular is responsible for, and their own */
export const relevantFor = (user, machine) => user.role === 'admin' || !machine.assigned_to || machine.assigned_to === user.id;

/** mail: on by default for administrators, off for others until they choose it (a stored choice always wins) */
export const wantsEmail = (user, pref) => (pref && typeof pref.email === 'boolean' ? pref.email : user.role === 'admin');

const stockholm = (d) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);

/**
 * One message per person per round, however many machines changed.
 * @param {{machine:{number:string,name?:string}, kind:string, outcome?:object}[]} items
 * @returns {{subject:string, text:string, sms:string}}
 */
export function compose(items, { siteUrl = '', now = new Date() } = {}) {
  const lines = items.map((i) => ({ n: i.machine.number, name: i.machine.name || '', w: wording(i.kind, i.outcome) }));
  const subject = lines.length === 1 ? `${lines[0].n}: ${lines[0].w}` : `Maskinpark: ${lines.length} statusändringar`;
  const link = (n) => (siteUrl ? `${siteUrl.replace(/\/$/, '')}/#/m/${encodeURIComponent(n)}` : '');
  const text = `Hej!\n\n${lines.map((l) => `- ${l.n}${l.name ? ` (${l.name})` : ''} ${l.w}${link(l.n) ? `\n  ${link(l.n)}` : ''}`).join('\n')}\n\nKlockan var ${stockholm(now)}.\n\n`
    + 'Du får det här för att du har valt notiser om maskinernas status (administratörer får dem som standard). Ändra det i kontomenyn under Notiser.\n';
  const sms = smsText('', lines.map((l) => `${l.n} ${l.w}`).join('; '));
  return { subject, text, sms };
}
