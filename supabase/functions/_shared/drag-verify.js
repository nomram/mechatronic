// "Dra för att verifiera att du är människa" - the server side of the slider.
//
// HONEST LIMITS: a slider is friction, not proof. A determined script can fake a plausible drag. What actually stops
// guessing is the per-attempt delay and the lockout (lockout.js); the slider only makes cheap, naive automation
// stop working and gives a human a way through once failures have piled up. It is required only after a few
// failures, so a normal login never meets it.
//
// How it works:
//   1. The server hands out a challenge = timestamp + random + HMAC(secret). It expires after 2 minutes and is
//      single-use (the function remembers used nonces for the window), so a recorded trace cannot be replayed.
//   2. The person drags the button into a green box. Where the box is and how roomy it is follow from the challenge
//      (zoneFor), so they are new every time and the page and the server agree without sending them.
//   3. The browser sends back the challenge and the drag trace: { w, pts: [[ms, x], ...] }.
//   4. The trace must look like a hand: enough samples, a plausible duration, starting at the left, let go inside the
//      box, with uneven speed (a perfectly constant speed is a script). The page runs the same check before it says yes.

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}

export const CHALLENGE_TTL_MS = 2 * 60 * 1000;
const SLACK = 0.02;                                     // a hair outside the box still counts

/** The green box of a challenge: the left edge of the button must end between lo and hi (fractions of the way it can travel). */
export function zoneFor(challenge) {
  let h = 0x811c9dc5;
  for (const c of String(challenge || '')) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  const half = 0.07 + ((h & 0xffff) / 0x10000) * 0.07;             // 14 to 28 percent of the way is right
  const mid = 0.45 + ((h >>> 16) / 0x10000) * (0.55 - half);       // never close to the start, never past the end
  return { lo: mid - half, hi: mid + half };
}

/** @returns {'short'|'long'|'ok'} where letting go at this fraction of the way ends up */
export const placed = (p, zone) => (p < zone.lo - SLACK ? 'short' : p > zone.hi + SLACK ? 'long' : 'ok');

export async function makeChallenge(secret, now = Date.now()) {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(12)));
  const body = `${now}.${nonce}`;
  return `${body}.${await hmac(secret, body)}`;
}

/** @returns {Promise<{ok:boolean, nonce?:string, reason?:string}>}  the caller must also reject a nonce it has already seen */
export async function checkChallenge(secret, challenge, now = Date.now()) {
  const parts = String(challenge || '').split('.');
  if (parts.length !== 3) return { ok: false, reason: 'bad challenge' };
  const [ts, nonce, sig] = parts;
  if (!/^\d{10,16}$/.test(ts) || !/^[0-9a-f]{24}$/.test(nonce)) return { ok: false, reason: 'bad challenge' };
  const expected = await hmac(secret, `${ts}.${nonce}`);
  if (expected.length !== sig.length || !timingSafeEqual(expected, sig)) return { ok: false, reason: 'bad challenge' };
  const age = now - Number(ts);
  if (age < 0 || age > CHALLENGE_TTL_MS) return { ok: false, reason: 'challenge expired' };
  return { ok: true, nonce };
}

function timingSafeEqual(a, b) {
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/**
 * Does this drag trace look like a person dragging the button into the green box?
 * @param {{w:number, pts:[number, number][]}} trace  pts = [milliseconds since the drag began, x in px]
 * @param {{lo:number, hi:number}} zone  from zoneFor(challenge)
 */
export function looksHuman(trace, zone) {
  const w = Number(trace?.w);
  const pts = trace?.pts;
  if (!Number.isFinite(w) || w < 100 || w > 2000) return { ok: false, reason: 'bad width' };
  if (!Array.isArray(pts) || pts.length < 8 || pts.length > 600) return { ok: false, reason: 'too few or too many samples' };
  for (const p of pts) if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return { ok: false, reason: 'bad sample' };

  const duration = pts[pts.length - 1][0] - pts[0][0];
  if (duration < 350) return { ok: false, reason: 'too fast' };
  if (duration > 40000) return { ok: false, reason: 'too slow' };

  let prevT = -Infinity;
  let maxJump = 0;
  const speeds = [];
  for (let i = 0; i < pts.length; i++) {
    if (pts[i][0] < prevT) return { ok: false, reason: 'time goes backwards' };
    if (pts[i][1] < -5 || pts[i][1] > w + 5) return { ok: false, reason: 'outside the track' };
    if (i > 0) {
      const dt = Math.max(1, pts[i][0] - pts[i - 1][0]);
      const dx = pts[i][1] - pts[i - 1][1];
      maxJump = Math.max(maxJump, Math.abs(dx));
      speeds.push(dx / dt);
    }
    prevT = pts[i][0];
  }
  if (maxJump > w * 0.6) return { ok: false, reason: 'teleport' };
  if (pts[0][1] > w * 0.15) return { ok: false, reason: 'did not start at the left' };
  const where = zone ? placed(pts[pts.length - 1][1] / w, zone) : 'no box';
  if (where !== 'ok') return { ok: false, reason: where };

  // uneven speed: standard deviation relative to the mean - a script that interpolates linearly has ~0
  const fast = speeds.map(Math.abs);                      // going back to correct an overshoot is as human as it gets
  const mean = fast.reduce((a, b) => a + b, 0) / fast.length;
  const variance = fast.reduce((a, b) => a + (b - mean) ** 2, 0) / fast.length;
  if (mean <= 0) return { ok: false, reason: 'did not move' };
  if (Math.sqrt(variance) / mean < 0.08) return { ok: false, reason: 'too regular' };
  return { ok: true };
}
