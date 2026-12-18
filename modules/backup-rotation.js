// Which backups are kept. One is made every night and REPLACES yesterday's ("daily"). A second one, "keep", is held for two weeks and is then
// replaced by the newest: so there is always one from the last day and one that is up to a fortnight old, and nothing older than that.
// Pure logic (the job passes in what index.json says about the files it found and about the new backup).
export const DAY = 86400000;

/**
 * @param {{now:number, daily:{at:string,rows:number}|null, keep:{at:string,rows:number}|null, newRows:number, keepDays?:number, minRatio?:number, force?:boolean}} p
 * @returns {{ok:true, replaceKeep:boolean, reason:string} | {ok:false, reason:string}}
 */
export function planRotation({ now, daily, keep, newRows, keepDays = 14, minRatio = 0.5, force = false }) {
  if (!Number.isFinite(newRows) || newRows <= 0) return { ok: false, reason: 'Säkerhetskopian är tom: den gamla behålls.' };
  // a nightly copy that is far smaller than the last good one means something is wrong at the source (an empty or half-read database): never let it
  // replace a good copy
  if (!force && daily && daily.rows > 0 && newRows < daily.rows * minRatio) return { ok: false, reason: `Den nya kopian har ${newRows} rader mot ${daily.rows} i den förra: för lite, den gamla behålls. Kör med --force om det är avsiktligt.` };
  if (!keep) return { ok: true, replaceKeep: true, reason: 'ingen långtidskopia fanns än' };
  const age = now - new Date(keep.at).getTime();
  if (!Number.isFinite(age)) return { ok: true, replaceKeep: true, reason: 'långtidskopians datum gick inte att läsa' };
  if (age >= keepDays * DAY) return { ok: true, replaceKeep: true, reason: `långtidskopian är ${Math.floor(age / DAY)} dagar gammal` };
  return { ok: true, replaceKeep: false, reason: `långtidskopian är ${Math.floor(age / DAY)} av ${keepDays} dagar gammal` };
}
