// What the assistant remembers of a conversation, and what it is told about "now". Pure (no DOM, no network) so it is unit-tested.
//
// The assistant can only be sent a few thousand characters of history (the free plan allows 8 000 tokens a minute in all), but people come
// back hours or days later and expect it to know what was said. So the history is split in two:
//   - the CURRENT SESSION (messages less than SESSION_GAP apart) goes in word for word, as many of the latest ones as fit;
//   - everything older - earlier days, and the start of a long session - is folded into a short DIGEST: one line per exchange (what was
//     asked, the gist of the answer), the machines and articles talked about, and what the person actually confirmed or refused.
// The digest is built from the stored messages every time (no extra model call, so no quota), is never shown as a message, and is handed
// over as "earlier conversations". Nothing here changes the stored chat: the screen still shows everything.
import { describeAction } from './assistant-actions.js';

export const SESSION_GAP_MS = 6 * 3600e3;                 // a pause longer than this starts a new session
export const DEFAULTS = { windowChars: 3800, perMessage: 1000, olderPerMessage: 380, summaryChars: 900 };

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };

/** the messages worth sending: what the person wrote and the model's real answers (not "could not reach", not search-only fallbacks) */
export function usable(history) {
  const out = [];
  for (const m of Array.isArray(history) ? history : []) {
    if (!m || typeof m.content !== 'string' || !m.content.trim()) continue;
    if (m.role === 'user') out.push(m);
    else if (m.role === 'assistant' && m.text === true) out.push(m);
  }
  return out;
}

/** the answer plus what the person did with its proposals, so the model knows a booking was really made (or refused) */
export function annotate(m) {
  if (m.role === 'user' && m.see) return `${m.om ? `[Gäller ${m.om}] ` : ''}${m.content}\n[Skickade en bild: ${clip(m.see, 600)}]`;          // the picture itself is not kept, what it showed is
  if (m.role === 'user' && m.om) return `[Gäller ${m.om}] ${m.content}`;
  if (m.role !== 'assistant' || !Array.isArray(m.acts) || !m.acts.length) return m.content;
  const bits = m.acts.map((x) => {
    const t = describeAction(x.a).title;
    return x.state === 'done' ? `utfört: ${t}` : x.state === 'no' ? `avvisat: ${t}` : x.state === 'failed' ? `misslyckades: ${t}` : `väntar på bekräftelse: ${t}`;
  });
  return `${m.content}\n[Förslag - ${bits.join('; ')}]`;
}

/** index where the current session starts (messages without a time all belong to the first session) */
export function currentSessionStart(list) {
  let start = 0;
  for (let i = 1; i < list.length; i++) {
    const a = Number(list[i - 1].t), b = Number(list[i].t);
    if (a && b && b - a > SESSION_GAP_MS) start = i;
  }
  return start;
}

const WD = ['sön', 'mån', 'tis', 'ons', 'tors', 'fre', 'lör'];
const WDL = ['söndag', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag'];
const MON = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const sameDay = (a, b) => a.toDateString() === b.toDateString();
/** "idag", "igår", "tis 15 dec" - the label on the divider between sessions */
export function dayLabel(t, now = Date.now()) {
  const d = new Date(t), n = new Date(now);
  if (sameDay(d, n)) return 'idag';
  if (sameDay(d, new Date(n.getTime() - 864e5))) return 'igår';
  return `${WD[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}${d.getFullYear() !== n.getFullYear() ? ' ' + d.getFullYear() : ''}`;
}

const MACHINE = /\b[A-Z]{1,4}\d{2,4}(?:-\d{1,4})?\b/g;
/**
 * The digest of `older` (usable messages, oldest first). One line per exchange; when it grows past `cap` the oldest lines go first, but
 * the list of machines and the actions that were really carried out stay.
 */
export function digest(older, { cap = DEFAULTS.summaryChars, now = Date.now() } = {}) {
  if (!older.length) return '';
  const lines = []; const machines = new Set(); const done = [];
  let day = ''; let pendingQ = null;
  const flush = () => { if (pendingQ) { lines.push(`${pendingQ.day ? pendingQ.day + ': ' : ''}F: ${clip(pendingQ.q, 100)}`); pendingQ = null; } };
  for (const m of older) {
    const label = m.t ? dayLabel(m.t, now) : '';
    const text = String(m.content);
    for (const x of text.toUpperCase().match(MACHINE) || []) if (machines.size < 14) machines.add(x);
    if (m.role === 'user') { flush(); pendingQ = { q: text, day: label && label !== day ? label : '' }; if (label) day = label; }
    else {
      const tag = pendingQ ? `${pendingQ.day ? pendingQ.day + ': ' : ''}F: ${clip(pendingQ.q, 100)} → S: ${clip(text, 130)}` : `S: ${clip(text, 160)}`;
      pendingQ = null; lines.push(tag);
      for (const x of m.acts || []) if (x.state === 'done') done.push(describeAction(x.a).title);
    }
  }
  flush();
  const tail = [machines.size ? `Maskiner som nämnts: ${[...machines].join(', ')}.` : '', done.length ? `Utfört på användarens inrådan: ${[...new Set(done)].slice(-8).join('; ')}.` : ''].filter(Boolean).join('\n');
  let body = lines;
  const size = (l) => l.join('\n').length + tail.length + 1;
  let dropped = 0;
  while (body.length > 1 && size(body) > cap) { body = body.slice(1); dropped++; }
  return [dropped ? `(${dropped} äldre ${dropped === 1 ? 'utbyte' : 'utbyten'} utelämnade)` : '', ...body, tail].filter(Boolean).join('\n').slice(0, cap + 400);
}

/**
 * The conversation to send: { messages, summary }.  `history` is the stored chat (oldest first, the newest user message LAST).
 * The latest messages of the current session go in whole until `windowChars` is used; the rest becomes the digest.
 */
export function planConversation(history, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const list = usable(history);
  if (!list.length) return { messages: [], summary: '' };
  const sessionStart = currentSessionStart(list);
  const inSession = list.slice(sessionStart);
  const picked = []; let used = 0;
  for (let i = inSession.length - 1; i >= 0; i--) {
    const fromEnd = inSession.length - 1 - i;
    const text = clip(annotate(inSession[i]), fromEnd < 2 ? o.perMessage : o.olderPerMessage);
    if (picked.length >= 4 && used + text.length > o.windowChars) break;
    if (picked.length < 4 && used > o.windowChars * 1.4) break;
    picked.push({ role: inSession[i].role, content: text }); used += text.length;
  }
  picked.reverse();
  while (picked.length > 1 && picked[0].role !== 'user') picked.shift();      // the conversation must begin with the person
  const first = inSession.length - picked.length;                               // how many of the session's messages are not sent whole
  const older = [...list.slice(0, sessionStart), ...inSession.slice(0, Math.max(0, first))];
  return { messages: picked, summary: digest(older, { cap: o.summaryChars, now: opts.now || Date.now() }) };
}

// ---- what is "now" ----------------------------------------------------------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day); const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - y0) / 864e5 + 1) / 7);
}
/** the dates a person means by "imorgon", "på måndag", "nästa vecka": worked out here so the model does not have to count */
export function calendarHint(today, time = '') {
  const d0 = new Date(today + 'T00:00:00Z'); if (Number.isNaN(d0.getTime())) return '';
  const add = (n) => new Date(d0.getTime() + n * 864e5);
  const wd = d0.getUTCDay();
  const toMon = ((8 - wd) % 7) || 7;                               // days until the NEXT Monday
  const nextMon = add(toMon);
  const nextWeekDays = Array.from({ length: 7 }, (_, i) => { const d = add(toMon + i); return `${WD[d.getUTCDay()]} ${iso(d)}`; }).join(', ');
  const upcoming = Array.from({ length: 6 }, (_, i) => { const d = add(i + 1); return `${i === 0 ? 'imorgon' : WD[d.getUTCDay()]} ${iso(d)}`; }).join(', ');
  return [`IDAG är ${WDL[wd]} ${today}${time ? ' kl ' + time : ''}, vecka ${isoWeek(d0)}.`, `De närmaste dagarna: ${upcoming}.`,
    `Nästa vecka (v.${isoWeek(nextMon)}): ${nextWeekDays}.`].join(' ');
}

/** the block that tells the model who is asking, when, and what they were just looking at */
export function nowHint({ today, time = '', name = '', role = '', page = '', machine = '' } = {}) {
  const roleSv = role === 'admin' ? 'administratör' : role === 'mechanic' ? 'mekaniker' : role;
  return ['NU:', calendarHint(today, time), name || roleSv ? `Du pratar med ${name || 'användaren'}${roleSv ? ' (' + roleSv + ')' : ''}.` : '',
    page ? `Användaren kom just från sidan: ${page}.` : '', machine ? `Senast öppnade maskin: ${machine} (om frågan säger "den" eller "maskinen" är det troligen den).` : ''].filter(Boolean).join('\n');
}

// ---- searching the manuals with the conversation in mind ------------------------------------------------------------------------------
const WORDS = (s) => String(s || '').toLowerCase().split(/[^a-zåäöé0-9]+/).filter((w) => w.length > 2);
/** a short follow-up ("och den andra?", "hur byter man den") is searched together with the question before it, so it still finds the right page */
export function followUpQuery(text, history) {
  const own = WORDS(text);
  if (own.length >= 4) return text;
  const before = usable(history).filter((m) => m.role === 'user' && m.content !== text);
  const prev = before.length ? before[before.length - 1].content : '';
  return prev ? `${clip(prev, 160)} ${text}` : text;
}

/** the model asked to look again: a line [[SÖK term term]] and nothing else. @returns the terms, or '' */
export function searchRequest(reply) {
  const m = /^\s*\[\[\s*SÖK\s+([^\]\n]{2,140})\]\]\s*$/i.exec(String(reply || ''));
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

/** does this look like a request to DO something? The long list of actions is only sent to the model then - it would cost tokens on every question. */
export function wantsActions(text, history = []) {
  if (/(^|[^a-zåäö])(boka|bokning|avboka|reservera|hyr|beställ|beställning|lägg in|lägg till|lägg upp|flytta|ta bort|radera|ändra|byt datum|byt maskin|skicka|meddela|skriv till|registrera|logga|starta|besikta|ring|öppna|gå till|visa mig|sätt|ordna|fixa|korg|korgen|ta emot|tagit emot|mottagen|mottaget|levererad|levererat|inlevererad|kommit|anlänt|markera|avbeställ|löste|löst|fixat|åtgärdat|spara)([^a-zåäö]|$)/i.test(String(text || ''))) return true;
  const recent = usable(history).slice(-3);
  return recent.some((m) => Array.isArray(m.acts) && m.acts.length);                 // a follow-up to a proposal ("ja", "ändra till fredag")
}
