// Light / dark theme. Default: follow the system. The choice ('system' | 'light' | 'dark') is remembered in this browser.
const KEY = 'mp_theme';

export function getTheme() {
  try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; }
}

/** is the page dark right now (the choice, or the system when the choice is 'system') */
export const isDark = (mode = getTheme()) => mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

export function applyTheme(mode = getTheme()) {
  const root = document.documentElement;
  if (mode === 'light' || mode === 'dark') root.setAttribute('data-theme', mode); else root.removeAttribute('data-theme');
  const dark = isDark(mode);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#171a20' : '#ffffff');
  window.dispatchEvent(new Event('mp:theme'));
}

export function setTheme(mode) {
  try { if (mode === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, mode); } catch { /* private mode: the choice just isn't remembered */ }
  applyTheme(mode);
}

/** system -> light -> dark -> system */
export function cycleTheme() {
  const next = { system: 'light', light: 'dark', dark: 'system' }[getTheme()];
  setTheme(next);
  return next;
}

export function watchSystemTheme() {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const on = () => { if (getTheme() === 'system') applyTheme('system'); };
  if (mq.addEventListener) mq.addEventListener('change', on);
}

// "Stor text": a whole-page zoom for people who find the normal size small (phones, gloves, older eyes). Remembered in this browser.
const SIZE_KEY = 'mp_size';
export const getSize = () => { try { return localStorage.getItem(SIZE_KEY) === 'large' ? 'large' : 'normal'; } catch { return 'normal'; } };
export function applySize(size = getSize()) { if (size === 'large') document.documentElement.setAttribute('data-size', 'large'); else document.documentElement.removeAttribute('data-size'); }
export function toggleSize() {
  const next = getSize() === 'large' ? 'normal' : 'large';
  try { if (next === 'large') localStorage.setItem(SIZE_KEY, 'large'); else localStorage.removeItem(SIZE_KEY); } catch { /* not remembered */ }
  applySize(next); return next;
}
