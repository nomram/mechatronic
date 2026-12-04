// Parts to order: the list, and the order e-mail built from it. Pure; the page opens the mail program (mailto:) or copies the text - nothing
// is sent from here, and nothing about the order leaves the device until a person presses send in their own mail program.
import { cleanText } from './sanitize.js';

export const REQ_STATUS = { requested: 'Att beställa', ordered: 'Beställd', received: 'Mottagen', cancelled: 'Avbruten' };
const MAX_MAILTO = 1900;                         // many mail programs and browsers refuse longer mailto: links

const one = (s) => cleanText(String(s ?? ''), { max: 300 });

/** one line per part: "2 st  714.842  Kolvtätning 80 mm  (IC325-1)" */
export function requestLine(r, machineNumber = '') {
  const parts = [`${r.qty} st`, r.part_number ? one(r.part_number) : '', one(r.name), machineNumber ? `(${machineNumber})` : ''].filter(Boolean);
  return `- ${parts.join('  ')}${r.note ? ` - ${one(r.note)}` : ''}`;
}

/** merges the same part asked for twice (same number or name) into one line with the summed quantity */
export function mergeRequests(reqs) {
  const out = new Map();
  for (const r of reqs) {
    const key = (r.part_number ? `n:${r.part_number}` : `t:${String(r.name).toLowerCase()}`);
    const cur = out.get(key);
    if (cur) { cur.qty += r.qty; cur.machines.add(r.machine_number || ''); cur.ids.push(r.id); } else out.set(key, { ...r, machines: new Set([r.machine_number || '']), ids: [r.id] });
  }
  return [...out.values()];
}

/** @returns {{subject:string, body:string, count:number, ids:string[]}} */
export function buildOrder({ company = '', requests = [], signer = '' }) {
  const merged = mergeRequests(requests);
  const lines = merged.map((r) => requestLine(r, [...r.machines].filter(Boolean).join(', ')));
  const body = ['Hej,', '', 'Vi vill beställa följande:', '', ...lines, '', 'Tack på förhand.', '', one(signer), one(company)].join('\n').trim();
  return { subject: `Beställning${company ? ' från ' + one(company) : ''}`, body, count: merged.length, ids: merged.flatMap((m) => m.ids) };
}

export const validEmail = (s) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(String(s || '').trim());

/** a mailto: link; `truncated` tells the page to offer "copy the text" as well, since the body was cut */
export function mailtoUrl(to, subject, body) {
  if (!validEmail(to)) return { url: '', truncated: false };
  const enc = (s) => encodeURIComponent(s).replace(/%0A/g, '%0D%0A');
  let b = body; let truncated = false;
  let url = `mailto:${encodeURIComponent(to.trim())}?subject=${encodeURIComponent(subject)}&body=${enc(b)}`;
  while (url.length > MAX_MAILTO && b.length > 40) { b = b.slice(0, Math.floor(b.length * 0.85)); truncated = true; url = `mailto:${encodeURIComponent(to.trim())}?subject=${encodeURIComponent(subject)}&body=${enc(b)}`; }
  return { url, truncated };
}
