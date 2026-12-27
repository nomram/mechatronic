// A customer's questions to the assistant per day. The place is taken BEFORE the question is answered and given back when no
// answer came: counted afterwards, questions sent at the same moment would all slip past the limit.
// Rows in login_attempts, keyed by a hash of the user id; nothing about the question is stored.

/**
 * @param {object} db the service-role client
 * @param {(at: string) => boolean} isToday
 * @returns {Promise<{ok:boolean, used:number, id:number|null}>} used = today's questions including this one (the limit when refused)
 */
export async function takePlace(db, key, limit, isToday) {
  const no = { ok: false, used: limit, id: null };
  const { data: mine, error } = await db.from('login_attempts').insert({ key_hash: key, ok: true }).select('id').single();
  if (error || !mine) return no;                                   // cannot count: do not answer
  const { data: rows, error: readError } = await db.from('login_attempts').select('id, at').eq('key_hash', key).gte('at', new Date(Date.now() - 36 * 3600_000).toISOString());
  const ahead = (rows ?? []).filter((r) => r.id < mine.id && isToday(r.at)).length;
  if (readError || ahead >= limit) { await giveBack(db, mine.id); return no; }
  return { ok: true, used: ahead + 1, id: mine.id };
}

/** for takePlace: rows from the last `ms` milliseconds count (a limit per hour or per day rather than per calendar day) */
export const within = (ms) => (at) => Date.now() - Date.parse(at) < ms;

export const giveBack = (db, id) => db.from('login_attempts').delete().eq('id', id);
