// What the Meddelanden page shows, as pure functions: which conversation a message belongs to, the conversation list (with unread counts),
// and the thread itself cut into day separators, an "unread from here" divider and bubbles grouped by sender.
// A conversation is 'all' (announcements to the whole team), the other person's id, or a group chat's id. An administrator who ticks "Visa alla chattar"
// also gets the conversations they are NOT in, read only: a private chat between two others is 'x_<id>_<id>' (the ids in order), and a group chat they are
// not in keeps its own id (its messages carry foreign: true). Read positions are one number per conversation (see message_cursors in schema.sql).
import { isoToStockholm } from './calendar-range.js';
import { addDays } from './holidays-se.js';
import { longDate } from './range-pick.js';

export const threadKey = (m, me) => {
  if (m.chat_id) return m.chat_id;
  if (m.recipient_id === null || m.recipient_id === undefined) return 'all';
  if (m.foreign) return 'x_' + [m.sender_id, m.recipient_id].sort().join('_');
  return m.sender_id === me ? m.recipient_id : m.sender_id;
};

/** the ids in a foreign private chat's key */
export const foreignPair = (key) => (/^x_[0-9a-f-]{36}_[0-9a-f-]{36}$/.test(key) ? [key.slice(2, 38), key.slice(39)] : null);

// ---- emojis: the few friendly ones people react with, and a slightly larger set for writing (the same few come first)
export const REACTIONS = ['👍', '❤️', '😂', '😊', '🎉', '🙏', '👏'];
export const PICKER = [...REACTIONS, '😍', '😅', '🙌', '👌', '💪', '✅', '🔥', '🤝'];
const strip = (e) => String(e || '').replace(/\uFE0F/g, '');
/** the form the database stores (no variation selector) */
export const emojiKey = (e) => strip(e);
export const isReaction = (e) => REACTIONS.some((r) => strip(r) === strip(e));
/** the reactions of one message, grouped per emoji in the usual order: [{emoji, count, mine, who:[user ids]}] */
export function groupReactions(reactions, messageId, me) {
  const out = [];
  for (const r of REACTIONS) {
    const who = reactions.filter((x) => Number(x.message_id) === Number(messageId) && strip(x.emoji) === strip(r)).map((x) => x.user_id);
    if (who.length) out.push({ emoji: r, count: who.length, mine: who.includes(me), who });
  }
  return out;
}

// ---- pictures: small on purpose (browser-side resize), removed from the server after 90 days
export const MSG_PHOTO_SIDE = 1024, MSG_THUMB_SIDE = 320, MSG_PHOTO_CHARS = 400000, MSG_THUMB_CHARS = 40000, IMAGE_KEEP_DAYS = 90;

/** the name of a group chat: its own name, or the other members' first names */
export function chatTitle(chat, members, people, me) {
  if (chat && chat.name) return chat.name;
  const ids = members.filter((x) => x.chat_id === (chat && chat.id)).map((x) => x.user_id);
  const names = ids.filter((id) => id !== me).map((id) => { const p = people.find((x) => x.id === id); return p ? p.name.split(' ')[0] : 'Okänd'; });
  return names.length ? names.join(', ') : 'Grupp';
}

/** my own read position in a conversation */
export const myCursor = (cursors, key, me) => { const c = cursors.find((x) => x.user_id === me && x.thread === key); return c ? Number(c.read_upto) : 0; };
/** how far the OTHER person has read in our private chat (the sender's "Läst") */
export const theirCursor = (cursors, key, me) => { const c = cursors.find((x) => x.user_id === key && x.thread === me); return c ? Number(c.read_upto) : 0; };

/**
 * @param {{chats?:object[], members?:object[]}} extra   the group chats I am in (and, for an administrator's overview, the ones they are not in) and who is in them
 * @returns {{key:string, name:string, kind:'all'|'person'|'group'|'foreign', msgs:object[], last:object|null, unread:number, readOnly?:boolean}[]}
 *   'Alla' first, then the most recently active, then A-Z; other people's chats (administrators' overview) last
 */
export function buildThreads(messages, people, me, cursors = [], { chats = [], members = [] } = {}) {
  const map = new Map();
  const nameOf = (id) => { const p = people.find((x) => x.id === id); return p ? p.name : 'Okänd'; };
  map.set('all', { key: 'all', name: 'Alla', kind: 'all', msgs: [], last: null, unread: 0 });
  for (const p of people) if (p.id !== me) map.set(p.id, { key: p.id, name: p.name, kind: 'person', msgs: [], last: null, unread: 0 });
  for (const c of chats) {
    const mine = members.some((x) => x.chat_id === c.id && x.user_id === me);
    map.set(c.id, { key: c.id, name: chatTitle(c, members, people, me), kind: mine ? 'group' : 'foreign', readOnly: !mine, msgs: [], last: null, unread: 0, chat: c, memberIds: members.filter((x) => x.chat_id === c.id).map((x) => x.user_id) });
  }
  for (const m of messages) {
    const k = threadKey(m, me);
    if (!map.has(k)) {
      const pair = foreignPair(k);
      if (pair) map.set(k, { key: k, name: pair.map((id) => nameOf(id)).join(' och '), kind: 'foreign', readOnly: true, msgs: [], last: null, unread: 0, memberIds: pair });
      else map.set(k, { key: k, name: m.chat_id ? 'Grupp' : 'Okänd', kind: 'person', msgs: [], last: null, unread: 0 });      // someone who is no longer on the team: the history stays readable
    }
    map.get(k).msgs.push(m);
  }
  for (const t of map.values()) {
    t.msgs.sort((a, b) => a.id - b.id);
    t.last = t.msgs[t.msgs.length - 1] || null;
    const seen = myCursor(cursors, t.key, me);
    t.unread = t.readOnly ? 0 : t.msgs.filter((m) => m.sender_id !== me && m.id > seen).length;
  }
  const rank = (t) => (t.last ? t.last.id : t.kind === 'group' ? 0.5 : 0);
  return [...map.values()].sort((a, b) => (a.key === 'all' ? -1 : b.key === 'all' ? 1 : (a.kind === 'foreign') - (b.kind === 'foreign') || rank(b) - rank(a) || a.name.localeCompare(b.name, 'sv')));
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
