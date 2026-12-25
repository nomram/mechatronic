// Actions the assistant may PROPOSE. The model writes them as lines  [[HANDLING {"action":"book", ...}]]  at the end of its answer
// (the format is described to it in supabase/functions/_shared/assistant-core.js ACTIONS_PROMPT). Nothing here runs anything: this file
// finds those lines, throws away everything that is not exactly an allowed action with sane values, and describes each one in Swedish for
// the confirmation card. js/assistant-run.js runs a card only after the person presses "Bekräfta", through the same api methods and with
// the same rights as the person's own clicks - so the database still decides what is allowed, and every write is audit-logged there.
//
// The model's text is untrusted (it may have been steered by something in the data it read), which is why nothing is trusted: unknown
// actions, unknown fields, over-long text, impossible dates and too many actions are dropped, never repaired.

const ONE = /[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
const str = (v, max) => (typeof v === 'string' ? v.normalize('NFC').replace(ONE, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const number = (v) => str(v, 40).toUpperCase();
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (d) => DAY.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;

export const PAGES = { kalender: '#/kalender', katalog: '#/katalog', meddelanden: '#/meddelanden', loggar: '#/loggar', assistent: '#/assistent', skanna: '#/skanna' };
export const MAX_ACTIONS = 5;
const PARTS_STATUS = { ordered: ['Markera som beställd', 'Beställd'], received: ['Ta emot del', 'Ta emot'], cancelled: ['Avbeställ del', 'Avbeställ'] };
const KIND_LABEL = { rental: 'Uthyrning', service: 'Service / besiktning', reserved: 'Reserverad' };

/** @returns {object|null} a normalised action, or null when it is not a valid one */
export function validateAction(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  switch (raw.action) {
    case 'open_machine': { const n = number(raw.number); return n ? { action: 'open_machine', number: n } : null; }
    case 'open_page': return Object.hasOwn(PAGES, raw.page) ? { action: 'open_page', page: raw.page } : null;
    case 'search_products': { const q = str(raw.query, 80); return q ? { action: 'search_products', query: q } : null; }
    case 'call': { const n = number(raw.number); return n ? { action: 'call', number: n } : null; }
    case 'start_inspection': { const n = number(raw.number); return n ? { action: 'start_inspection', number: n } : null; }
    case 'set_location': { const n = number(raw.number); const place = str(raw.place, 200); return n && place ? { action: 'set_location', number: n, place } : null; }
    case 'book': {
      const n = number(raw.number); const from = str(raw.from, 10); const to = str(raw.to || raw.from, 10);
      if (!n || !Object.hasOwn(KIND_LABEL, raw.kind) || !validDay(from) || !validDay(to) || to < from) return null;
      if ((Date.parse(to) - Date.parse(from)) / 864e5 > 366) return null;
      return { action: 'book', number: n, kind: raw.kind, from, to, title: str(raw.title, 120) };
    }
    case 'change_booking': {
      // the booking is found by machine + a day inside it; at least one thing must change
      const n = number(raw.number); const on = str(raw.on, 10); if (!n || !validDay(on)) return null;
      const out = { action: 'change_booking', number: n, on };
      if (raw.from !== undefined) { const f = str(raw.from, 10); if (!validDay(f)) return null; out.from = f; }
      if (raw.to !== undefined) { const t = str(raw.to, 10); if (!validDay(t)) return null; out.to = t; }
      if (out.from && out.to && out.to < out.from) return null;
      if (raw.new_number !== undefined) { const nn = number(raw.new_number); if (!nn) return null; out.new_number = nn; }
      if (raw.kind !== undefined) { if (!Object.hasOwn(KIND_LABEL, raw.kind)) return null; out.kind = raw.kind; }
      if (raw.title !== undefined) out.title = str(raw.title, 120);
      return Object.keys(out).length > 3 ? out : null;
    }
    case 'cancel_booking': { const n = number(raw.number); const on = str(raw.on, 10); return n && validDay(on) ? { action: 'cancel_booking', number: n, on } : null; }
    case 'send_order': {
      // an order to the warehouse (the same mail and SMS confirmation as the basket in the catalogue)
      if (!Array.isArray(raw.items)) return null;
      const items = raw.items.slice(0, 30).map((i) => ({ part: str(i && i.part, 60), qty: Math.round(Number(i && i.qty)) })).filter((i) => i.part && i.qty >= 1 && i.qty <= 999);
      return items.length ? { action: 'send_order', items, note: str(raw.note, 300) } : null;
    }
    case 'add_to_basket': {
      if (!Array.isArray(raw.items)) return null;
      const items = raw.items.slice(0, 30).map((i) => ({ part: str(i && i.part, 60), qty: Math.round(Number(i && i.qty)) })).filter((i) => i.part && i.qty >= 1 && i.qty <= 999);
      return items.length ? { action: 'add_to_basket', items } : null;
    }
    case 'parts_status': {
      const part = str(raw.part, 60); const n = number(raw.number);
      return part && Object.hasOwn(PARTS_STATUS, raw.status) ? { action: 'parts_status', part, status: raw.status, ...(n ? { number: n } : {}) } : null;
    }
    case 'record_fix': { const n = number(raw.number); const problem = str(raw.problem, 300); const solution = str(raw.solution, 1500); return n && problem && solution ? { action: 'record_fix', number: n, problem, solution } : null; }
    case 'record_service': { const n = number(raw.number); const task = str(raw.task, 400); return n && task ? { action: 'record_service', number: n, task, note: str(raw.note, 2000) } : null; }
    case 'send_message': { const to = str(raw.to, 60); const body = str(raw.body, 1000); return to && body ? { action: 'send_message', to, body } : null; }
    case 'order_parts': {
      const n = number(raw.number); if (!n || !Array.isArray(raw.items)) return null;
      const items = raw.items.slice(0, 20).map((i) => ({ part: str(i && i.part, 60), qty: Math.round(Number(i && i.qty)) })).filter((i) => i.part && i.qty >= 1 && i.qty <= 999);
      return items.length ? { action: 'order_parts', number: n, items, note: str(raw.note, 300) } : null;
    }
    default: return null;
  }
}

const BLOCK = /\[\[\s*HANDLING\s+(\{[\s\S]*?\})\s*\]\]/g;
/**
 * Splits an answer into the text to show and the valid proposed actions. At most MAX_ACTIONS are kept; `dropped` counts the rest.
 * @returns {{ text: string, actions: object[], dropped: number }}
 */
export function extractActions(reply) {
  const actions = []; let dropped = 0;
  const text = String(reply ?? '').replace(BLOCK, (_, json) => {
    let v = null; try { v = validateAction(JSON.parse(json)); } catch { v = null; }
    if (v && actions.length < MAX_ACTIONS && !actions.some((a) => JSON.stringify(a) === JSON.stringify(v))) actions.push(v); else dropped++;
    return '';
  }).replace(/\[\[\s*HANDLING[^\]]*\]\]/g, () => { dropped++; return ''; }).replace(/\n{3,}/g, '\n\n').trim();   // a block that is not even JSON is dropped too
  return { text, actions, dropped };
}

const fmtDay = (d) => d.slice(8) + '/' + d.slice(5, 7);
/** the card: a title, the facts the person must check, whether it changes anything, and the button's wording */
export function describeAction(a) {
  switch (a.action) {
    case 'open_machine': return { title: `Öppna ${a.number}`, lines: [], writes: false, button: 'Öppna' };
    case 'open_page': return { title: `Öppna ${a.page}`, lines: [], writes: false, button: 'Öppna' };
    case 'search_products': return { title: `Sök bland delar: ${a.query}`, lines: [], writes: false, button: 'Sök' };
    case 'call': return { title: `Ring om ${a.number}`, lines: ['Öppnar samtalsfönstret.'], writes: false, button: 'Öppna samtal' };
    case 'start_inspection': return { title: `Starta besiktning på ${a.number}`, lines: ['Startar den mall som passar maskinen (eller öppnar en pågående besiktning).'], writes: true, button: 'Starta' };
    case 'set_location': return { title: `Flytta ${a.number}`, lines: [`Plats: ${a.place}`], writes: true, button: 'Spara plats' };
    case 'book': return { title: `Boka ${a.number}`, lines: [`${KIND_LABEL[a.kind]}${a.title ? ': ' + a.title : ''}`, a.from === a.to ? fmtDay(a.from) : `${fmtDay(a.from)} - ${fmtDay(a.to)}`], writes: true, button: 'Boka' };
    case 'change_booking': return { title: `Ändra bokning på ${a.number}`, lines: [`Bokningen ${fmtDay(a.on)}`, ...[a.from || a.to ? `Nya datum: ${a.from ? fmtDay(a.from) : '(oförändrad start)'} - ${a.to ? fmtDay(a.to) : '(oförändrat slut)'}` : '', a.new_number ? `Flyttas till maskin ${a.new_number}` : '', a.kind ? `Typ: ${KIND_LABEL[a.kind]}` : '', a.title !== undefined ? `Rubrik: ${a.title || '(ingen)'}` : ''].filter(Boolean)], writes: true, button: 'Ändra bokningen' };
    case 'cancel_booking': return { title: `Ta bort bokning på ${a.number}`, lines: [`Bokningen som gäller ${fmtDay(a.on)}`, 'Borttagningen sparas i ändringshistoriken.'], writes: true, button: 'Ta bort bokningen' };
    case 'send_order': return { title: 'Skicka beställning till lagret', lines: a.items.map((i) => `${i.qty} × ${i.part}`).concat(a.note ? [a.note] : []), writes: true, button: 'Skicka till lagret' };
    case 'add_to_basket': return { title: 'Lägg i korgen', lines: a.items.map((i) => `${i.qty} × ${i.part}`), writes: false, button: 'Lägg i korgen' };
    case 'parts_status': return { title: PARTS_STATUS[a.status][0], lines: [`${a.part}${a.number ? ' till ' + a.number : ''}`], writes: true, button: PARTS_STATUS[a.status][1] };
    case 'record_fix': return { title: `Spara lösningen på ${a.number}`, lines: [`Fel: ${a.problem}`, `Löstes av: ${a.solution}`], writes: true, button: 'Spara lösningen' };
    case 'record_service': return { title: `Registrera service på ${a.number}`, lines: [a.task, a.note].filter(Boolean), writes: true, button: 'Registrera' };
    case 'send_message': return { title: `Skriv till ${a.to}`, lines: [a.body], writes: true, button: 'Skicka' };
    case 'order_parts': return { title: `Lägg delar i beställningslistan (${a.number})`, lines: a.items.map((i) => `${i.qty} × ${i.part}`).concat(a.note ? [a.note] : []), writes: true, button: 'Lägg till' };
    default: return { title: 'Okänd handling', lines: [], writes: false, button: 'OK' };
  }
}

/** Actions only an administrator may run, whatever the model proposes (none of the current ones: the database decides the rest). */
export const ADMIN_ONLY = new Set([]);

/**
 * The hard check before ANY action runs - an afterthought that does not trust the model, the card or the page's memory of who is signed in.
 * `user` is the profile fetched from the database just now ({ id, role, active }), not the one the page remembers.
 * @returns {string} '' when the action may run, otherwise the reason in Swedish
 */
export function actionGate(action, user, expectedId) {
  if (!user || typeof user !== 'object') return 'Du är inte inloggad. Logga in igen.';
  if (expectedId && user.id !== expectedId) return 'Inloggningen har ändrats. Ladda om sidan och logga in igen.';
  if (user.active === false) return 'Ditt konto är avstängt.';
  if (user.role !== 'mechanic' && user.role !== 'admin') return 'Ditt konto är inte godkänt än - en administratör måste ge dig behörighet.';
  const name = action && typeof action === 'object' ? action.action : action;
  if (ADMIN_ONLY.has(name) && user.role !== 'admin') return 'Det här kan bara en administratör göra.';
  return '';
}
