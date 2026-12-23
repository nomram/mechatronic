// One search for the fleet, used by the box in the top bar and the filter over the machine list, so both find the same things. No DOM.
const low = (s) => String(s || '').toLowerCase();
const tight = (s) => low(s).replace(/[^a-z0-9åäö]/g, '');                            // "mrc30", "MR C 30" and "mr-c-30" are the same
const KIND = { utrustning: 'tillbehör utrustning', maskin: 'maskin' };

/** does this unit answer to what was typed? every word has to be found in number, names, maker, serial or order number */
export function matches(m, q) {
  const words = low(q).split(/\s+/).filter(Boolean); if (!words.length) return true;
  const text = low([m.number, m.name, m.model_code, m.model_name, m.model_manufacturer, m.serial, m.order_number, ...(m.accessories || []), KIND[m.model_category]].filter(Boolean).join(' '));
  if (words.every((w) => text.includes(w))) return true;
  const t = tight(q);
  return t.length > 2 && [m.number, m.model_code, m.model_name, m.model_manufacturer].some((f) => tight(f).includes(t));
}

/** the hits for the top bar: the number that starts with what was typed first, then machines before accessories, then by number */
export function searchFleet(machines, q) {
  if (!String(q || '').trim()) return [];
  const t = tight(q);
  const rank = (m) => (tight(m.number) === t ? 0 : tight(m.number).startsWith(t) ? 1 : m.model_category === 'utrustning' ? 3 : 2);
  return (machines || []).filter((m) => !m.archived_at && matches(m, q))
    .sort((a, b) => rank(a) - rank(b) || String(a.number).localeCompare(String(b.number), 'sv', { numeric: true }));
}
