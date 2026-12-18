// The parts basket ("korg"): what a mechanic has picked in the catalogue before sending it to the warehouse. Pure functions on a plain list.
// Each line: { id, part_number, name, manufacturer, btk, qty }. At most MAX_LINES lines and MAX_QTY of each (the same limits the order mail accepts).

export const MAX_LINES = 40;
export const MAX_QTY = 999;

export const clampQty = (n) => { const q = Math.round(Number(n)); return Number.isFinite(q) ? Math.min(MAX_QTY, Math.max(1, q)) : 1; };
const s = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

/** only well-formed lines, de-duplicated by id, quantities clamped - whatever was in storage */
export function normalize(list) {
  const seen = new Set(); const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || typeof x !== 'object') continue;
    const id = s(x.id, 80); const part = s(x.part_number, 60); const name = s(x.name, 160);
    if (!id || (!part && !name) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, part_number: part, name, manufacturer: s(x.manufacturer, 80), btk: s(x.btk, 40), qty: clampQty(x.qty) });
    if (out.length >= MAX_LINES) break;
  }
  return out;
}

/** put an article in (adds to the quantity when it is already there) -> { list, full } ; full = the basket has no room for a new line */
export function add(list, item, qty = 1) {
  const cur = normalize(list);
  const one = normalize([{ ...item, qty }])[0];
  if (!one) return { list: cur, full: false };
  const at = cur.findIndex((x) => x.id === one.id);
  if (at >= 0) { cur[at] = { ...cur[at], qty: clampQty(cur[at].qty + one.qty) }; return { list: cur, full: false }; }
  if (cur.length >= MAX_LINES) return { list: cur, full: true };
  return { list: [...cur, one], full: false };
}

export const setQty = (list, id, qty) => normalize(list).map((x) => (x.id === id ? { ...x, qty: clampQty(qty) } : x));
export const remove = (list, id) => normalize(list).filter((x) => x.id !== id);
export const lines = (list) => normalize(list).length;
export const units = (list) => normalize(list).reduce((n, x) => n + x.qty, 0);

/** what the warehouse mail takes (see supabase/functions/_shared/order-parts.js) */
export const toOrderLines = (list) => normalize(list).map((x) => ({ qty: x.qty, part_number: x.part_number, name: x.name, machine: '', note: '' }));
