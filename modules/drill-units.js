// The MARINI MR C 30 is rented with a rotary head, a drifter, both, or the customer's own. Only one of ours can be mounted at a time (they sit in the
// same place on the mast); the other one is delivered with the rig. The choice is written on the request or the booking in words. No DOM.
// Facts and what each one is for: Marini's own pages (accessories ID 800 and MA 500/2 ID).

export const DRILL_HOST = 'MRC30';
export const DRILL_UNITS = [
  { model: 'ID800', name: 'rotator ID 800', label: 'Rotator ID 800', advice: 'Roterande borrning med högt vridmoment, till exempel djupgrundläggning.' },
  { model: 'MA5002ID', name: 'borrhammare MA 500/2 ID', label: 'Borrhammare MA 500/2 ID', advice: 'Slående borrning: självborrande stag och bergspik, även med injektering.' },
];
const HOW = 'Osäker? Skriv vad du ska göra i meddelandet, så hjälper vi dig att välja.';
export const DRILL_HELP = HOW;

/** the words the database looks for on the first line of a request when it reserves the units (set_booking_stage) */
export const DRILL_PREFIX = 'Borraggregat: ';
const unit = (code) => DRILL_UNITS.find((u) => u.model === code);
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** what to say about how the rig stands today (`mounted` = the model code that is on it, or '') */
export const mountedText = (mounted) => (unit(mounted)
  ? `Just nu sitter ${unit(mounted).name} monterad.`
  : 'Maskinen har just nu ingen rotator eller borrhammare monterad.');

/**
 * Is the choice complete, and what does it say?
 * @param {{chosen?: string[], mount?: string, own?: boolean}} p  own = the customer brings their own (then none of ours)
 * @returns {{ok: false, error: string} | {ok: true, own: boolean, units: string[], mounted: string, text: string}}
 */
export function drillChoice({ chosen = [], mount = '', own = false } = {}) {
  if (own) return { ok: true, own: true, units: [], mounted: '', text: 'använder egen rotator eller borrhammare.' };
  const units = DRILL_UNITS.map((u) => u.model).filter((m) => chosen.includes(m));
  if (!units.length) return { ok: false, error: 'Välj rotator eller borrhammare, eller klicka i "Använd egen".' };
  const mounted = units.length === 1 ? units[0] : units.includes(mount) ? mount : '';
  if (!mounted) return { ok: false, error: 'Välj vilken som ska sitta monterad på maskinen.' };
  const loose = units.filter((m) => m !== mounted);
  return { ok: true, own: false, units, mounted, text: `${upper(unit(mounted).name)} monterad.${loose.length ? ` ${upper(unit(loose[0]).name)} följer med omonterad.` : ''}` };
}

/** the models a request asks for, read from its first line (the same test as the database does) */
export function unitsInRequest(details) {
  const first = String(details || '').split('\n')[0];
  if (!first.startsWith(DRILL_PREFIX)) return [];
  return [['ID800', 'ID 800'], ['MA5002ID', 'MA 500/2 ID']].filter(([, words]) => first.toLowerCase().includes(words.toLowerCase())).map(([m]) => m);
}
