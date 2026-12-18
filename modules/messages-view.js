// What the Meddelanden page shows, as pure functions: which conversation a message belongs to, the conversation list (with unread counts),
// and the thread itself cut into day separators, an "unread from here" divider and bubbles grouped by sender.
// A conversation is either 'all' (announcements to the whole team) or the other person's id. Read positions are one number per
// conversation (see message_cursors in schema.sql): everything up to it has been read.
import { isoToStockholm } from './calendar-range.js';
import { addDays } from './holidays-se.js';
import { longDate } from './range-pick.js';

export const threadKey = (m, me) => (m.recipient_id === null || m.recipient_id === undefined ? 'all' : (m.sender_id === me ? m.recipient_id : m.sender_id));

/** my own read position in a conversation */
export const myCursor = (cursors, key, me) => { const c = cursors.find((x) => x.user_id === me && x.thread === key); return c ? Number(c.read_upto) : 0; };
/** how far the OTHER person has read in our private chat (the sender's "Läst") */
export const theirCursor = (cursors, key, me) => { const c = cursors.find((x) => x.user_id === key && x.thread === me); return c ? Number(c.read_upto) : 0; };

/** @returns {{key:string, name:string, msgs:object[], last:object|null, unread:number}[]} 'Alla' first, then the most recently active, then A-Z */
export function buildThreads(messages, people, me, cursors = []) {
  const map = new Map();
  map.set('all', { key: 'all', name: 'Alla', msgs: [], last: null, unread: 0 });
  for (const p of people) if (p.id !== me) map.set(p.id, { key: p.id, name: p.name, msgs: [], last: null, unread: 0 });
  for (const m of messages) {
    const k = threadKey(m, me);
    if (!map.has(k)) map.set(k, { key: k, name: 'Okänd', msgs: [], last: null, unread: 0 });      // someone who is no longer on the team: the history stays readable
    map.get(k).msgs.push(m);
  }
  for (const t of map.values()) {
    t.msgs.sort((a, b) => a.id - b.id);
    t.last = t.msgs[t.msgs.length - 1] || null;
    const seen = myCursor(cursors, t.key, me);
    t.unread = t.msgs.filter((m) => m.sender_id !== me && m.id > seen).length;
  }
  return [...map.values()].sort((a, b) => (a.key === 'all' ? -1 : b.key === 'all' ? 1 : (b.last ? b.last.id : 0) - (a.last ? a.last.id : 0) || a.name.localeCompare(b.name, 'sv')));
}

export const dayLabel = (day, today) => (day === today ? 'Idag' : day === addDays(today, -1) ? 'Igår' : longDate(day));

const GAP_MS = 5 * 60 * 1000;

/**
 * @param {object[]} msgs   one conversation, oldest first
 * @param {{me:string, seenUpto?:number, today:string}} o   seenUpto = my read position when the conversation was opened (messages after it are "new")
 * @returns {({type:'day', label:string}|{type:'unread'}|{type:'msg', m:object, mine:boolean, first:boolean, last:boolean})[]}
 */
export function layoutThread(msgs, { me, seenUpto = Infinity, today }) {
  const out = []; let day = ''; let prev = null; let unreadShown = false;
  for (const m of msgs) {
    const d = isoToStockholm(m.created_at).date;
    let breakGroup = false;
    if (d !== day) { out.push({ type: 'day', label: dayLabel(d, today) }); day = d; breakGroup = true; }
    if (!unreadShown && m.sender_id !== me && m.id > seenUpto) { out.push({ type: 'unread' }); unreadShown = true; breakGroup = true; }
    const joins = prev && !breakGroup && prev.sender_id === m.sender_id && new Date(m.created_at) - new Date(prev.created_at) < GAP_MS;
    out.push({ type: 'msg', m, mine: m.sender_id === me, first: !joins, last: true });
    if (joins) { for (let i = out.length - 2; i >= 0; i--) if (out[i].type === 'msg') { out[i].last = false; break; } }
    prev = m;
  }
  return out;
}

export const initials = (name) => {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? w[0][0] + w[w.length - 1][0] : (w[0] || '?').slice(0, 2)).toUpperCase();
};
/** a steady colour per person (hue 0-359), so the same name always gets the same avatar */
export const hueOf = (name) => { let h = 7; for (const c of String(name || '')) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
