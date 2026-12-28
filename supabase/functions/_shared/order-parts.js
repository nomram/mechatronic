// A parts order sent from the app to the warehouse: what the mail to the warehouse says, and the text message that confirms it to the
// mechanic. Pure (no I/O), so it is tested in shared.test.js; fleet-mail does the sending.
//
// Everything that ends up in a mail or an SMS is cleaned here: control and direction-override characters are removed and the lengths
// capped, so an order can never carry a header, a second recipient or a text longer than a message can hold.

const BAD = new RegExp('[' + [[0, 31], [127, 159], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x2064], [0x2066, 0x2069], [0xfeff, 0xfeff]]
  .map(([a, b]) => String.fromCharCode(a) + (b > a ? '-' + String.fromCharCode(b) : '')).join('') + ']', 'g');
const one = (s, max) => String(s ?? '').normalize('NFC').replace(BAD, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export const ORDER_LIMITS = { lines: 60, name: 200, number: 60, note: 300 };

/** the lines of an order as the client sent them, cleaned; [] if nothing usable */
export function cleanOrderItems(items) {
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== 'object') continue;
    const qty = Math.round(Number(it.qty));
    const part = one(it.part_number, ORDER_LIMITS.number); const name = one(it.name, ORDER_LIMITS.name);
    if (!(qty >= 1 && qty <= 999) || (!part && !name)) continue;
    out.push({ qty, part_number: part, name, machine: one(it.machine, 40), note: one(it.note, ORDER_LIMITS.note) });
    if (out.length >= ORDER_LIMITS.lines) break;
  }
  return out;
}

/** a short reference both the mail and the text carry, e.g. "B241218-4F2A" */
export function orderRef(now = new Date(), rnd = () => Math.floor(Math.random() * 0xffff)) {
  const d = now.toISOString().slice(2, 10).replace(/-/g, '');
  return `B${d}-${rnd().toString(16).toUpperCase().padStart(4, '0')}`;
}

const line = (it, extra) => `- ${it.qty} st  ${[it.part_number, it.name].filter(Boolean).join('  ')}${it.machine ? `  (${it.machine})` : ''}${it.note ? ` - ${it.note}` : ''}${extra ? `   [${extra}]` : ''}`;

/**
 * The mail to the warehouse.
 * @param stock optional lookup part_number -> { btk, location, stock } from the catalogue, so the picker sees where the part is
 */
export function orderMail({ ref, from, phone = '', items, note = '', stock = {} }) {
  const lines = items.map((it) => { const s = stock[it.part_number]; return line(it, s ? [s.btk, s.location && `hylla ${s.location}`, s.stock != null && `saldo ${s.stock}`].filter(Boolean).join(', ') : ''); });
  const text = [
    `Beställning ${ref} från ${one(from, 80) || 'en mekaniker'}${phone ? ` (${one(phone, 30)})` : ''}`, '',
    ...lines, '',
    note ? `Meddelande: ${one(note, 300)}` : '',
    'Svara på det här mejlet för att nå beställaren. Beställaren har fått ett SMS med bekräftelse om numret är sparat i appen.',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
  return { subject: `Reservdelsbeställning ${ref} - ${items.length} ${items.length === 1 ? 'rad' : 'rader'}`, text };
}

const SMS_TAIL = ' Lagerpersonal kommer bearbeta ordern så fort de kan.';
/**
 * The confirmation SMS (160 characters): the order in short, then the promise. The list is cut, never the promise.
 * It goes to a number the account holder typed in themselves, so it names only part numbers the catalogue knows: everything
 * else is counted, never quoted. Otherwise an order would be a way to text your own words to anybody.
 * @param known the part numbers found in the catalogue
 */
export function orderSms(items, known = new Set(), max = 160) {
  const head = 'Din beställning av ';
  const mid = ' är mottagen.';
  const room = max - head.length - mid.length - SMS_TAIL.length;
  const parts = items.filter((it) => known.has(it.part_number)).map((it) => `${it.qty} st ${it.part_number}`);
  let acc = ''; let n = 0;
  for (const p of parts) {
    const after = acc ? `${acc}, ${p}` : p;
    if ((n + 1 < items.length ? `${after} m.fl.` : after).length > room) break;
    acc = after; n++;
  }
  const list = !n ? `${items.length} ${items.length === 1 ? 'artikel' : 'artiklar'}` : n < items.length ? `${acc} m.fl.` : acc;
  return head + list + mid + SMS_TAIL;
}
