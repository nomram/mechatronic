// Login throttling policy - pure, so the rules are tested and the Edge Function only does I/O.
// Input: this account's (or this address's) recent attempts, newest last: [{ at: ms, ok: boolean }].
// A success resets the count. Failures slow the next attempt down (the function SLEEPS for delayMs before it even
// looks at the password - so guessing is slow for a script too), demand the drag-to-verify slider after a few,
// and lock the account for a while after many.

export const POLICY = {
  sliderAfter: 3,        // this many failures in a row -> the slider is required
  lockAfter: 10,         // this many -> locked
  windowMs: 15 * 60 * 1000,  // only attempts this recent count
  lockMs: 15 * 60 * 1000,    // how long a lock lasts after the LAST failure
  baseDelayMs: 400,
  maxDelayMs: 6000,
};

export const delayFor = (fails, p = POLICY) => (fails <= 0 ? 0 : Math.min(p.maxDelayMs, p.baseDelayMs * 2 ** (fails - 1)));

/** @returns {{fails:number, locked:boolean, retryAfterMs:number, needsSlider:boolean, delayMs:number}} */
export function decide(attempts, now = Date.now(), p = POLICY) {
  const recent = attempts.filter((a) => now - a.at <= p.windowMs).sort((a, b) => a.at - b.at);
  let fails = 0;
  let lastFail = 0;
  for (const a of recent) {
    if (a.ok) { fails = 0; lastFail = 0; } else { fails++; lastFail = a.at; }
  }
  const locked = fails >= p.lockAfter && now - lastFail < p.lockMs;
  return {
    fails,
    locked,
    retryAfterMs: locked ? p.lockMs - (now - lastFail) : 0,
    needsSlider: fails >= p.sliderAfter,
    delayMs: locked ? 0 : delayFor(fails, p),
  };
}
