// Tamper-evident log: every row's hash covers the previous row's hash plus the row's own canonical text, so changing,
// removing or re-ordering ANY earlier row changes every hash after it. The database builds the chain with a trigger
// (schema.sql); this module recomputes it from the outside - in the browser's log console, in the mirror job, and in tests -
// so the chain can be verified by someone who does not trust the database that holds it.
//
// Row shape (same names as the audit_log table):  { id, prev_hash, canon, hash }
//   hash = sha256_hex( prev_hash + "\n" + canon )           the first row's prev_hash is 64 zeros ("genesis")
// `canon` is the exact text that was hashed (the database stores it next to the hash), so no JSON re-serialisation
// can ever disagree between the database and a verifier.
//
//   const r = await verifyChain(rows);   // rows sorted by id ascending
//   r.ok ? 'hela kedjan stämmer' : `fel vid rad ${r.brokenAt}: ${r.reason}`

export const GENESIS = '0'.repeat(64);

const enc = new TextEncoder();

export async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const chainInput = (prevHash, canon) => `${prevHash}\n${canon}`;

/** Compute the next link (used by tests and by anything that appends outside the database, e.g. the mirror's own checks). */
export async function nextLink(prevHash, canon) {
  return sha256Hex(chainInput(prevHash || GENESIS, canon));
}

/**
 * @param {{id:number|string, prev_hash:string, canon:string, hash:string}[]} rows  ascending by id
 * @param {{expectedPrev?:string, startId?:number}} [opts]  verify a slice: the hash that must precede the first row
 * @returns {Promise<{ok:boolean, checked:number, brokenAt:(number|string|null), reason:string, head:string}>}
 */
export async function verifyChain(rows, opts = {}) {
  let prev = opts.expectedPrev ?? GENESIS;
  let lastId = null;
  let checked = 0;
  for (const row of rows) {
    if (lastId !== null && !(Number(row.id) > Number(lastId))) {
      return { ok: false, checked, brokenAt: row.id, reason: 'id out of order or duplicated', head: prev };
    }
    // a gap in ids means rows were removed (ids come from an identity column, which never reuses numbers)
    if (lastId !== null && Number(row.id) !== Number(lastId) + 1) {
      return { ok: false, checked, brokenAt: Number(lastId) + 1, reason: 'row missing (gap in the id sequence)', head: prev };
    }
    if (row.prev_hash !== prev) {
      return { ok: false, checked, brokenAt: row.id, reason: 'prev_hash does not match the previous row', head: prev };
    }
    const expected = await sha256Hex(chainInput(row.prev_hash, row.canon));
    if (expected !== row.hash) {
      return { ok: false, checked, brokenAt: row.id, reason: 'hash does not match the row content (row was changed)', head: prev };
    }
    prev = row.hash;
    lastId = row.id;
    checked++;
  }
  return { ok: true, checked, brokenAt: null, reason: '', head: prev };
}
