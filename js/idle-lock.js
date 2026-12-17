// A device must not stay signed in as whoever used it last forever, or the signatures stop meaning anything: a login made WITHOUT
// "Kom ihåg mig" ends after one month without a touch (and when the tab is closed). A remembered login (your own phone) is left alone.
const KEY = 'mp_idle';                       // sessionStorage: time of the last touch; present only for a login that should time out
export const LIMIT_MS = 30 * 24 * 60 * 60 * 1000;          // one month

export const idleExpired = (last, now) => !!last && now - Number(last) >= LIMIT_MS;

const get = () => { try { return sessionStorage.getItem(KEY); } catch { return null; } };
const set = (v) => { try { if (v === null) sessionStorage.removeItem(KEY); else sessionStorage.setItem(KEY, String(v)); } catch { /* no storage: no timeout */ } };

/** call at login */
export function armIdleLock(shared) { set(shared ? Date.now() : null); }

/** onExpire runs once; clicks are swallowed from that moment, so the tap that wakes a sleeping tablet cannot sign anything */
export function watchIdle(onExpire) {
  let locked = false;
  const check = () => {
    if (locked || !idleExpired(get(), Date.now())) return locked;
    locked = true; set(null); onExpire();
    return true;
  };
  const touch = () => { if (!check() && get()) set(Date.now()); };
  for (const type of ['pointerdown', 'keydown', 'scroll']) window.addEventListener(type, touch, { capture: true, passive: true });
  window.addEventListener('click', (e) => { if (check()) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  setInterval(check, 15000);
  return check();
}
