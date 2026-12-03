// The log console: everything the app does and every console message/error, kept in memory (last 1000 lines), viewable
// in the app and copyable with ONE click. Nothing here leaves the browser; passwords and tokens are never logged
// (callers log what happened, not the data) and anything that looks like a token is masked on the way in.

const MAX = 1000;
const lines = [];
const subs = new Set();
const t0 = Date.now();

const mask = (s) => String(s)
  .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '[token]')
  .replace(/(password|lösenord|apikey|authorization)(["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1$2[dold]');

function fmt(a) {
  if (a instanceof Error) return `${a.name}: ${a.message}`;
  if (typeof a === 'string') return a;
  try { return JSON.stringify(a); } catch { return String(a); }
}

export function log(level, ...args) {
  const entry = { t: new Date(), level, msg: mask(args.map(fmt).join(' ')) };
  lines.push(entry);
  if (lines.length > MAX) lines.shift();
  subs.forEach((f) => { try { f(entry); } catch { /* a broken listener must not break logging */ } });
}
export const info = (...a) => log('info', ...a);
export const warn = (...a) => log('warn', ...a);
export const error = (...a) => log('error', ...a);

export function installConsoleCapture() {
  for (const lvl of ['log', 'info', 'warn', 'error']) {
    const orig = console[lvl].bind(console);
    console[lvl] = (...a) => { orig(...a); log(lvl === 'log' ? 'info' : lvl, ...a); };
  }
  window.addEventListener('error', (e) => log('error', 'Fel:', e.message, e.filename ? `(${e.filename.split('/').pop()}:${e.lineno})` : ''));
  window.addEventListener('unhandledrejection', (e) => log('error', 'Ohanterat löftesfel:', e.reason));
  log('info', 'Loggen startad');
}

const stamp = (e) => `${e.t.toISOString().replace('T', ' ').slice(0, 23)} [${e.level.toUpperCase()}] ${e.msg}`;
export const getLines = () => [...lines];
export const asText = () => lines.map(stamp).join('\n');
export const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };
export const uptimeSec = () => Math.round((Date.now() - t0) / 1000);
export const clearLog = () => { lines.length = 0; };

/** Copies all lines to the clipboard; falls back to a hidden textarea where the async clipboard API is blocked. */
export async function copyAll(text = asText()) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}
