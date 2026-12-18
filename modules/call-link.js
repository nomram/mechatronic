// Pure helpers for the call window (js/call.js): where the video-call app lives, how to build its links and how to read what a
// mechanic types in "Gå med". Nothing here touches the network or the page, so it is all covered by modules/tests/call-link.test.js.
//
// The call itself runs in Near (https://github.com/nomsams/letsdo), embedded in the window. The two addresses below are public;
// they are also named in index.html's content security policy (frame-src and connect-src), so change both together.

export const NEAR_URL = 'https://nomsams.github.io/letsdo/';
export const NEAR_CONNECT_URL = 'https://near-connect.near-connect-worker.workers.dev';

export const MODES = [
  { key: 'guided', label: 'Guidad kamera', hint: 'Personen visar sin kamera och du pekar ut vad de ska göra.' },
  { key: 'video', label: 'Video', hint: 'Ni ser varandras kameror.' },
  { key: 'voice', label: 'Bara röst', hint: 'Ett vanligt röstsamtal, utan bild.' },
];

const PEER = /^[a-zA-Z0-9_-]{1,100}$/;
const TOKEN = /^[a-f0-9]{64}$/;

/** a display name that is safe to put in a link: no control or bidi characters, one line, at most 40 characters */
export function callName(value, fallback = 'Mekaniker') {
  const name = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return name || fallback;
}

/** the call app's own address (https, or localhost while developing), without query or hash, ending in a slash; null if it is not one */
export function nearBase(value = NEAR_URL) {
  let url; try { url = new URL(String(value)); } catch { return null; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) return null;
  return url.origin + (url.pathname.endsWith('/') ? url.pathname : url.pathname + '/');
}

/** open the call app ready to start a call; the other person gets the link or code Near then shows */
export function startUrl(base, { mode = 'guided', role = 'guide', name = '' } = {}) {
  const b = nearBase(base); if (!b) throw new Error('Samtalsappens adress är ogiltig');
  if (!MODES.some((m) => m.key === mode)) throw new Error('Okänd samtalstyp');
  const p = new URLSearchParams({ start: mode, role: role === 'camera' ? 'camera' : 'guide' });
  const n = callName(name, ''); if (n) p.set('name', n);
  return `${b}#${p.toString()}`;
}

/** open the call app on an existing invitation */
export function joinUrl(base, { peer, token, name = '' }) {
  const b = nearBase(base); if (!b) throw new Error('Samtalsappens adress är ogiltig');
  if (!PEER.test(peer || '') || !TOKEN.test(token || '')) throw new Error('Ogiltig inbjudan');
  const p = new URLSearchParams({ call: peer, key: token });
  const n = callName(name, ''); if (n) p.set('name', n);
  return `${b}#${p.toString()}`;
}

/**
 * What was typed in "Gå med": a six-digit code (spaces and dashes allowed), or a full invitation link to the call app.
 * Returns { kind: 'code', code } | { kind: 'invite', peer, token } | { kind: 'bad' }.
 */
export function parseJoinInput(value, base = NEAR_URL) {
  const text = String(value ?? '').trim();
  if (/^\d{3}[\s-]?\d{3}$/.test(text)) return { kind: 'code', code: text.replace(/\D/g, '') };
  const b = nearBase(base);
  try {
    const url = new URL(text);
    if (b && url.origin + (url.pathname.endsWith('/') ? url.pathname : url.pathname + '/') === b) {
      const p = new URLSearchParams(url.hash.replace(/^#/, ''));
      const peer = p.get('call'), token = p.get('key');
      if (PEER.test(peer || '') && TOKEN.test(token || '')) return { kind: 'invite', peer, token };
    }
  } catch { /* not a link */ }
  return { kind: 'bad' };
}

/**
 * The customer's side of a call they ask for ("Ring en mekaniker"): the call app waits quietly, shows no sharing links, and reports its
 * six-digit code (and, later, that the call connected or ended) to the page that embeds it. `parent` is that page's origin.
 */
export function helpUrl(base, { parent, name = 'Kund' } = {}) {
  const b = nearBase(base); if (!b) throw new Error('Samtalsappens adress är ogiltig');
  let origin; try { origin = new URL(String(parent)).origin; } catch { throw new Error('Ogiltig avsändare'); }
  const p = new URLSearchParams({ start: 'guided', role: 'camera', embed: 'wait', parent: origin });
  const n = callName(name, ''); if (n) p.set('name', n);
  return `${b}#${p.toString()}`;
}

/** what the embedded call app may tell the page: its ready signal, its six-digit code, and whether the call is connected or over */
export function nearMessage(data) {
  if (!data || typeof data !== 'object' || data.source !== 'near') return null;
  if (data.type === 'ready') return { type: 'ready' };
  if (data.type === 'code' && /^[0-9]{6}$/.test(String(data.code))) return { type: 'code', code: String(data.code) };
  if (data.type === 'state' && (data.state === 'connected' || data.state === 'ended')) return { type: 'state', state: data.state };
  return null;
}
