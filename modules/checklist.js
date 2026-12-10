// Inspection checklists: the two seeded templates, progress, and the "set like concrete" rule - a template or an
// inspection can be edited for 24 hours after it was created and then never again. The UI hides the edit controls
// when isLocked() is true, and the database refuses the change too (triggers in schema.sql), so a hand-made API call
// cannot get around it.

export const LOCK_AFTER_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_TEMPLATES = [
  {
    kind: 'incoming',
    name: 'Inkommande besiktning',
    items: [
      'Byt packningar (kolvtätningar, packningsringar, O-ringar)',
      'Kontrollera ventilkulor och ventilsäten',
      'Kontrollera hydrauloljenivå och oljefilter',
      'Kontrollera skador och sprickor, bedöm behov av touch-up-färg',
      'Kontrollera fettpatron / fettsmörjning',
    ],
  },
  {
    kind: 'predelivery',
    name: 'Före utlämning',
    items: [
      'Provkörning',
      'Trycktest',
      'Flödestest',
      'Kontrollera kablage och hur det ser ut',
      'Kontrollera skador, sprickor och lack',
    ],
  },
];

/** When does editing end? createdAt + 24 h. */
export const lockTime = (createdAt) => new Date(new Date(createdAt).getTime() + LOCK_AFTER_MS);

/** True once 24 hours have passed since creation (or when the date is unusable - fail closed, so nothing stays editable by accident). */
export function isLocked(createdAt, now = new Date()) {
  const t = new Date(createdAt).getTime();
  if (!Number.isFinite(t)) return true;
  return now.getTime() >= t + LOCK_AFTER_MS;
}

/** "Redigerbar i 3 h 20 min till" / "Låst". */
export function lockLabel(createdAt, now = new Date()) {
  if (isLocked(createdAt, now)) return 'Låst';
  const left = lockTime(createdAt).getTime() - now.getTime();
  const h = Math.floor(left / 3600000);
  const m = Math.ceil((left % 3600000) / 60000);
  return h > 0 ? `Redigerbar i ${h} h ${m % 60} min till` : `Redigerbar i ${Math.max(1, m)} min till`;
}

export function progress(items = []) {
  const total = items.length;
  const done = items.filter((i) => i.done).length;
  return { done, total, percent: total ? Math.round((done / total) * 100) : 0, complete: total > 0 && done === total };
}

/** The first item that is not done (what "Klar / nästa punkt" moves to), or null. */
export function nextOpenIndex(items = [], from = -1) {
  for (let i = from + 1; i < items.length; i++) if (!items[i].done) return i;
  for (let i = 0; i <= from && i < items.length; i++) if (!items[i].done) return i;
  return null;
}

// ---- the running inspection: signatures, pause, and the "incoming machines" board --------------------------------------------------
// Each point is signed by whoever ticks it (the database records who and when) and is set like concrete 24 hours after ITS signature; an
// unsigned point stays open for as long as the inspection runs, so a pause of days is fine. A finished inspection never changes.

export const STATUS_LABEL = { open: 'Pågår', paused: 'Pausad', done: 'Klar', cancelled: 'Avbruten' };

/** running or paused: the machine is still being checked */
export const isLive = (insp) => !!insp && (insp.status === 'open' || insp.status === 'paused');

export const RESULT_LABEL = { ok: 'OK', fault: 'Fel', na: 'Ej aktuell' };
/** what the signer found: 'ok' | 'fault' | 'na', or null while unsigned (rows signed before findings existed count as ok) */
export const resultOf = (item) => (item && item.done ? item.result || 'ok' : null);
export const countResults = (items = []) => items.reduce((n, i) => { const r = resultOf(i); n[r || 'open']++; return n; }, { ok: 0, fault: 0, na: 0, open: 0 });

/** a signature belongs to its signer: only that person, or an admin, may take it away or change the finding (the database says the same) */
export const maySign = (item, user) => !item.done || !item.done_by || (!!user && (item.done_by === user.id || user.role === 'admin'));

/** a signed point is locked 24 h after its signature (fail closed when the time is unusable) */
export function itemLocked(item, now = new Date()) {
  if (!item || !item.done) return false;
  const t = new Date(item.done_at).getTime();
  return !Number.isFinite(t) || now.getTime() >= t + LOCK_AFTER_MS;
}

/** may this point be ticked / unticked / noted right now? (the database decides the same; this only hides the controls) */
export const itemEditable = (insp, item, now = new Date()) => !!insp && insp.status === 'open' && !itemLocked(item, now);

/** "Anna 14:05" - who signed and when; '' when unsigned */
export function signatureText(item, fmt = (iso) => iso) {
  if (!item || !item.done) return '';
  return `${item.done_by_name || 'Okänd'} ${fmt(item.done_at)}`.trim();
}

/** the incoming-machines board: running and paused inspections, the latest on top (like an order queue) */
export const boardOrder = (list) => list.slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
export const canFinish = (items) => items.length > 0 && items.every((i) => i.done);
