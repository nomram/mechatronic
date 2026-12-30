// The assistant's client-side helpers - pure and tested: the fleet snapshot handed to the model, which machines / manuals a question is
// about, and a SAFE renderer for the answer (escaped text with a few formats; links only to things we know exist).
import { cleanText } from './sanitize.js';
import { eventDays, todayStockholm } from './calendar-range.js';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ESC[c]);
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const QUICK_PROMPTS = [
  { label: 'Vad är försenat?', text: 'Vilken service är försenad eller snart aktuell, och på vilka maskiner?' },
  { label: 'Lediga maskiner', text: 'Vilka maskiner är lediga just nu, och när blir de andra lediga?' },
  { label: 'Hyror som slutar', text: 'Vilka hyror eller servicetillfällen slutar de närmaste dagarna?' },
  { label: 'Checklista från manual', text: 'Skapa en checklista med 6-8 punkter för inkommande besiktning av en IC325 utifrån manualen.' },
  { label: 'Förlängning till kund', text: 'Skriv ett kort, vänligt SMS till en kund om att hyran av IC325-1 kan förlängas, och be om önskat slutdatum.' },
  { label: 'Servicefråga', text: 'Hur ofta ska hydrauloljan och oljefiltret bytas på en IC325?' },
];

/**
 * A compact text snapshot of what the signed-in person can see. Kept short (the model has a small free-tier budget) - the most
 * relevant lines first, everything capped.
 * @param {{today:string, machines:object[], due?:Record<string,{overdue:number, soon:number, tasks?:string[]}>, events?:object[], inspections?:object[]}} d
 */
export function buildContext(d, { maxChars = 6500 } = {}) {
  const lines = [`IDAG: ${d.today} (Europe/Stockholm)`, 'MASKINER (nummer | namn | modell | status | service | anteckning):'];
  const one = (v, n) => cleanText(v, { max: n });
  for (const m of d.machines || []) {
    const a = m.availability || {}; const du = (d.due || {})[m.number] || {};
    const status = a.state === 'ledig' || !a.state ? `ledig${a.next_start ? `, nästa bokning ${todayStockholm(new Date(a.next_start))}` : ''}`
      : `${{ service: 'på service', reserverad: 'reserverad' }[a.state] || 'uthyrd'} till ${String(a.until || '').slice(0, 10)} (${a.days_remaining} dagar kvar)`;
    const svc = du.overdue || du.soon ? `försenat ${du.overdue || 0}, snart ${du.soon || 0}${du.tasks && du.tasks.length ? ` [${du.tasks.slice(0, 2).map((x) => one(x, 50)).join('; ')}]` : ''}` : 'inget försenat';
    lines.push(`${m.number} | ${one(m.name, 40) || '-'} | ${m.model_code || m.model || '-'} | ${status} | ${svc}${m.notes ? ' | ' + one(m.notes, 90) : ''}${m.accessories && m.accessories.length ? ' | tillbehör: ' + m.accessories.join(', ') : ''}`);
  }
  if (d.events && d.events.length) {
    lines.push('KOMMANDE BOKNINGAR (30 dagar):');
    for (const e of d.events.slice(0, 25)) lines.push(`${e.machine_number} ${e.kind === 'rental' ? 'uthyrning' : e.kind === 'service' ? 'service' : 'reserverad'} ${eventDays(e).from} - ${eventDays(e).to}${e.title ? ' (' + one(e.title, 40) + ')' : ''}`);
  }
  if (d.inspections && d.inspections.length) {
    lines.push('PÅGÅENDE BESIKTNINGAR:');
    for (const i of d.inspections.slice(0, 10)) lines.push(`${i.machine_number} ${one(i.name, 40)} ${i.done}/${i.total} klara`);
  }
  let out = lines.join('\n');
  if (out.length > maxChars) out = out.slice(0, maxChars - 12).replace(/\n[^\n]*$/, '') + '\n(utdraget kortat)';
  return out;
}

/** machine numbers from `known` that a text mentions (case-insensitive, whole token) */
export function mentionedMachines(text, known) {
  const t = String(text || '').toUpperCase(); const out = [];
  for (const n of [...known].sort((a, b) => b.length - a.length)) {
    if (new RegExp(`(^|[^A-Z0-9-])${reEsc(n.toUpperCase())}(?![A-Z0-9-])`).test(t)) out.push(n);
  }
  return out;
}

/** model codes from `codes` that a text mentions ("IC325", "ic650-710"), longest first so IC650-710 wins over IC650 */
export function mentionedModels(text, codes) {
  const t = String(text || '').toUpperCase(); const out = [];
  for (const c of [...codes].sort((a, b) => b.length - a.length)) {
    if (new RegExp(`(^|[^A-Z0-9-])${reEsc(c.toUpperCase())}(?![A-Z0-9]|-\\d)`).test(t) && !out.some((o) => o.includes(c))) out.push(c);
  }
  return out;
}

/** citations like [IC325 s.161] in an answer -> [{model, page}] (unique, in order) */
export function citationsIn(text) {
  const seen = new Set(); const out = [];
  for (const m of String(text || '').matchAll(/\[([A-Za-z0-9][A-Za-z0-9._-]*) s\.(\d{1,4})\]/g)) {
    const k = `${m[1].toUpperCase()}:${m[2]}`; if (!seen.has(k)) { seen.add(k); out.push({ model: m[1].toUpperCase(), page: Number(m[2]) }); }
  }
  return out;
}

/**
 * An answer as HTML - safe by construction: everything is escaped FIRST; only then are a few formats applied, and the only links
 * that can appear are to manual pages of models that exist and to machines that exist.
 * Supports: **bold**, "- " / "* " / "1. " lists, ### headings, blank-line paragraphs, [IC325 s.161] citations, machine numbers.
 */
export function renderChat(text, { machines = [], manuals = [], unsure = [] } = {}) {
  const mset = new Set(manuals.filter(Boolean).map((c) => String(c).toUpperCase()));
  const nums = [...machines].sort((a, b) => b.length - a.length);
  // what the check found no support for (modules/assistant-check.js): marked in the text, never inside a tag
  const doubt = unsure.length ? new RegExp(`(?<![\\p{L}\\d.,-])(${[...unsure].sort((a, b) => b.length - a.length).map((u) => reEsc(esc(u))).join('|')})(?![\\p{L}\\d])`, 'gu') : null;
  const mark = (s) => (doubt ? s.split(/(<[^>]*>)/).map((x) => (x.startsWith('<') ? x : x.replace(doubt, '<mark class="unsure" title="Hittades inte i underlaget">$1</mark>'))).join('') : s);
  const inline = (raw) => {
    let s = esc(raw);
    s = s.replace(/\*\*([^*\n]{1,200})\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\[([A-Za-z0-9][A-Za-z0-9._-]*) s\.(\d{1,4})\]/g, (all, code, page) => (mset.has(code.toUpperCase()) ? `<a class="cite" href="#/manual/${encodeURIComponent(code.toUpperCase())}?p=${Number(page)}">${esc(code.toUpperCase())} s.${Number(page)}</a>` : all));
    for (const n of nums) s = s.replace(new RegExp(`(^|[^A-Za-z0-9-/>"])(${reEsc(esc(n))})(?![A-Za-z0-9-])`, 'g'), (all, pre, num) => `${pre}<a href="#/m/${encodeURIComponent(n)}">${num}</a>`);
    return mark(s);
  };
  const out = []; let list = null;
  const flush = () => { if (list) { out.push(`<${list.tag}>${list.items.join('')}</${list.tag}>`); list = null; } };
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // | a | b |  followed by  |---|---|  is a table; it scrolls sideways on a phone
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] || '')) {
      flush(); const head = cells(line).slice(0, 8); const rows = []; i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
      i--;
      out.push(`<div class="tbl"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, 60).map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line); const num = /^\s*\d{1,2}[.)]\s+(.*)$/.exec(line); const head = /^\s*#{1,4}\s+(.*)$/.exec(line);
    if (bullet || num) { const tag = bullet ? 'ul' : 'ol'; if (!list || list.tag !== tag) { flush(); list = { tag, items: [] }; } list.items.push(`<li>${inline((bullet || num)[1])}</li>`); continue; }
    flush();
    if (head) out.push(`<p><strong>${inline(head[1])}</strong></p>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  flush();
  return out.join('');
}

/** the bullet / numbered items of an answer (for "Spara som besiktningsmall") */
export function listItems(text) {
  return String(text || '').split('\n').map((l) => /^\s*(?:[-*•]|\d{1,2}[.)])\s+(.*)$/.exec(l)).filter(Boolean).map((m) => cleanText(m[1].replace(/\*\*/g, '').replace(/\s*\[[^\]]*s\.\d+\]/g, ''), { max: 200 })).filter(Boolean);
}

/** does the question ask for a draft message (mail / SMS)? */
export const wantsMessage = (q) => /\b(sms|mejl|mail|e-?post|meddelande|brev)\b/i.test(String(q || ''));
export const wantsChecklist = (q) => /\b(checklista|kontrollista|besiktningsmall|checklist)\b/i.test(String(q || ''));
