// The audit log in words. A row of the log holds ids and raw column names; this turns it into "who did what to which thing, and what changed".
// It only reads: nothing here writes to the log or changes what is recorded. Anything that looks like a secret is masked before it is shown or copied.
const SECRET = /token|secret|passw|api_?key|key_b64|nonce|endpoint|p256dh|hash|^auth$|^otp$/i;
export const MASK = '•••';

export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET.test(k) && v !== null && typeof v !== 'boolean' ? MASK : redact(v)]));
}

const THING = {
  machines: 'maskin', machine_models: 'modell', model_documents: 'dokument', calendar_events: 'kalenderpost', service_tasks: 'serviceuppgift',
  service_records: 'servicenotering', inspection_templates: 'checklistemall', inspections: 'besiktning', inspection_items: 'besiktningspunkt',
  parts_requests: 'delförfrågan', booking_requests: 'förfrågan', profiles: 'konto', settings: 'inställning', subscriptions: 'mejlprenumeration',
  workshops: 'verkstad', products: 'delar', messages: 'meddelande', chats: 'gruppchatt', help_requests: 'samtal',
};
const VERB = { insert: 'Skapade', update: 'Ändrade', delete: 'Tog bort' };
const ACTION = {
  'login.ok': 'Loggade in', 'login.failed': 'Misslyckad inloggning', 'user.created': 'Nytt konto', import: 'Importerade', bootstrap_admin: 'Första administratören',
  'machine.image_add': 'Lade till en bild', 'machine.image_main': 'Bytte huvudbild', 'machine.image_order': 'Ändrade bildordningen', 'machine.image_remove': 'Tog bort en bild',
  'machine.released': 'Släppte maskinen', 'machine.buffer': 'Ändrade kontrolltiden', 'phone.set': 'Sparade mobilnummer', 'phone.remove': 'Tog bort mobilnummer',
  'notify.set': 'Ändrade notisval', 'message.send': 'Skickade ett meddelande', 'chat.create': 'Skapade en gruppchatt', 'message.admin_overview': 'Öppnade alla chattar',
  'message.admin_image': 'Öppnade en bild i en annans chatt', 'message.images_purged': 'Rensade gamla bilder', 'manual.set': 'Lade in en manual',
  'document.set': 'Lade in ett dokument', 'document.archive': 'Arkiverade ett dokument', 'llm_key.add': 'Lade till en AI-nyckel', 'llm_key.remove': 'Tog bort en AI-nyckel',
  'call.duty': 'Ändrade samtalsjouren', 'call.answer': 'Svarade på ett samtal', 'request.created': 'Ny förfrågan från kund', 'request.cancelled': 'Kund avbokade',
  'request.stage': 'Flyttade en förfrågan', 'customer.deleted': 'Kundkonto borttaget', 'customer.partner': 'Ändrade partnerstatus',
  'client.log.copied': 'Kopierade konsolloggen', 'client.view.as': 'Bytte förhandsvisning', 'client.admin.password_reset': 'Återställde ett lösenord',
};

export function actionLabel(row) {
  if (VERB[row.action]) return `${VERB[row.action]} ${THING[row.entity] || row.entity}`;
  return ACTION[row.action] || row.action;
}

const FIELD = {
  number: 'Nummer', name: 'Namn', display_name: 'Namn', email: 'E-post', serial: 'Serienummer', order_number: 'Ordernummer', notes: 'Anteckningar', note: 'Anteckning',
  model_code: 'Modell', host_id: 'Sitter på', assigned_to: 'Ansvarig', machine_id: 'Maskin', workshop_id: 'Verkstad', starts_at: 'Start', ends_at: 'Slut',
  open_ended: 'Tillsvidare', kind: 'Typ', status: 'Status', stage: 'Steg', role: 'Roll', active: 'Aktivt', partner: 'Partner', title: 'Rubrik', done: 'Klar',
  result: 'Resultat', verified: 'Godkänd', cancelled_at: 'Avbokad', cancel_reason: 'Orsak', archived_at: 'Arkiverad', released_at: 'Släppt', completed_at: 'Klar',
  accessories: 'Tillbehör', location: 'Plats', customer: 'Kund', value: 'Värde', key: 'Inställning', items: 'Punkter', inserted: 'Nya', updated: 'Ändrade',
  skipped: 'Överhoppade', public_token: 'QR-länk', path: 'Fil', public: 'Öppen för kunder', image: 'Bild', position: 'Plats i ordningen', members: 'Medlemmar',
  everyone: 'Till alla', group: 'Grupp', machine: 'Maskin', on: 'På', as: 'Visade som', lines: 'Rader', days: 'Dagar', fails: 'Misslyckade försök', user: 'Konto',
};
export const fieldLabel = (k) => FIELD[k] || k;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export function stamp(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm' });
}

export function valueText(v, names = new Map()) {
  if (v === undefined || v === null || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'ja' : 'nej';
  if (Array.isArray(v)) return v.length ? v.map((x) => valueText(x, names)).join(', ') : '—';
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v);
  if (UUID.test(s)) return names.get(s) || s.slice(0, 8);
  if (ISO.test(s)) return stamp(s).slice(0, 16);
  return s;
}

const VIEW_NAME = { admin: 'sig själv', mechanic: 'Mekaniker', user: 'Kund', partner: 'Partner' };
const NOISE = new Set(['id', 'created_at', 'updated_at', 'created_by']);

/** [{ field, label, from, to, was }] - `was` says there is a "before" to show. */
export function changesOf(row, names = new Map()) {
  const d = redact(row.details || {});
  const line = (field, from, to, was) => ({ field, label: fieldLabel(field), from: was ? valueText(from, names) : '', to: valueText(to, names), was });
  if (d.changes) return Object.entries(d.changes).filter(([k]) => k !== 'updated_at').map(([k, c]) => (c === MASK ? line(k, undefined, MASK, false) : line(k, c && c.from, c && c.to, !!c && 'from' in c)));
  const flat = d.new || d.old || d;
  if (row.action === 'client.view.as') return [line('as', undefined, VIEW_NAME[flat.as] || flat.as, false)];
  return Object.entries(flat).filter(([k, v]) => !NOISE.has(k) && v !== null && v !== '' && !(Array.isArray(v) && !v.length)).map(([k, v]) => line(k, undefined, v, false));
}

/** What the row is about, by name where one is known. */
export function objectName(row, names = new Map()) {
  const id = row.entity_id ? String(row.entity_id) : '';
  const known = names.get(id);
  if (known) return known;
  const d = row.details || {}; const n = d.new || d.old || d;
  return String(n.number || n.display_name || n.name || n.title || n.email || n.key || n.machine || (UUID.test(id) ? id.slice(0, 8) : id) || '');
}

/** The names the ids in the log stand for. */
export function nameMap({ machines = [], users = [], events = [] } = {}) {
  const m = new Map();
  for (const x of machines) m.set(x.id, x.number);
  for (const u of users) m.set(u.id, u.display_name || u.email);
  for (const e of events) m.set(e.id, [(e.machines && e.machines.number) || m.get(e.machine_id), e.title].filter(Boolean).join(' · ') || e.kind);
  return m;
}

export function matches(row, { q = '', who = '', what = '' } = {}, names = new Map()) {
  if (who && (row.actor_email || 'system') !== who) return false;
  if (what && actionLabel(row) !== what) return false;
  if (!q.trim()) return true;
  const hay = [row.id, stamp(row.ts), row.actor_email, names.get(row.actor), actionLabel(row), row.action, THING[row.entity], row.entity, row.entity_id, objectName(row, names),
    ...changesOf(row, names).flatMap((c) => [c.label, c.from, c.to])].join(' ').toLowerCase();
  return q.trim().toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

/** One row as text, with everything in it (secrets masked). */
export function rowText(row, names = new Map()) {
  const changes = changesOf(row, names).map((c) => `${c.label}: ${c.was ? `${c.from} → ` : ''}${c.to}`).join('; ');
  return [row.id, stamp(row.ts), names.get(row.actor) || '', row.actor_email || 'system', actionLabel(row), row.action, row.entity, row.entity_id || '', objectName(row, names),
    changes, JSON.stringify(redact(row.details || {}))].join('\t').replace(/[\r\n]+/g, ' ');
}
