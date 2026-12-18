// The backup file format, shared by the nightly job (Node), the restore script (Node) and the emergency mode in the app (browser).
//   file = "MPB1" | 12 random bytes (IV) | AES-256-GCM( gzip( JSON ) )      (the 4 magic bytes are bound to the ciphertext as authenticated data)
//   JSON = { format: 'maskinpark-backup-1', created_at, source: { audit_head: { id, hash } | null }, skipped: [table], tables: { <table>: [row, ...] } }
// The key is 32 random bytes written as base64url (a GitHub secret BACKUP_KEY; the administrators keep a copy). Nothing else can read the file,
// which matters because the file is stored in a public repository: the key is random, so it cannot be guessed.
const MAGIC = 'MPB1';
const enc = new TextEncoder(); const dec = new TextDecoder();
export const BACKUP_FORMAT = 'maskinpark-backup-1';

const b64u = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64 = (s) => { const t = String(s || '').trim().replace(/-/g, '+').replace(/_/g, '/'); const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4)); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };

export const newKey = () => b64u(crypto.getRandomValues(new Uint8Array(32)));
export function parseKey(text) {
  let raw; try { raw = unb64(String(text || '').replace(/\s+/g, '')); } catch { throw new Error('Nyckeln är inte giltig (den ska vara 43 tecken, bokstäver och siffror).'); }
  if (raw.length !== 32) throw new Error('Nyckeln är inte giltig (den ska vara 43 tecken, bokstäver och siffror).');
  return raw;
}
const keyOf = (text) => crypto.subtle.importKey('raw', parseKey(text), 'AES-GCM', false, ['encrypt', 'decrypt']);

async function pipe(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }
const gzip = (bytes) => pipe(bytes, new CompressionStream('gzip'));
const gunzip = (bytes) => pipe(bytes, new DecompressionStream('gzip'));

/** object -> encrypted bytes */
export async function encryptBackup(obj, keyText) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await gzip(enc.encode(JSON.stringify(obj)));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(MAGIC) }, await keyOf(keyText), body));
  const out = new Uint8Array(4 + 12 + ct.length); out.set(enc.encode(MAGIC), 0); out.set(iv, 4); out.set(ct, 16);
  return out;
}

/** encrypted bytes -> object. A wrong key or a changed file both fail the same way (AES-GCM checks the whole file). */
export async function decryptBackup(bytes, keyText) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u.length < 40 || dec.decode(u.subarray(0, 4)) !== MAGIC) throw new Error('Filen är inte en Maskinpark-säkerhetskopia.');
  let plain;
  try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(4, 16), additionalData: enc.encode(MAGIC) }, await keyOf(keyText), u.subarray(16)); }
  catch (e) { if (e && /Nyckeln/.test(e.message)) throw e; throw new Error('Nyckeln stämmer inte, eller så är filen skadad.'); }
  const obj = JSON.parse(dec.decode(await gunzip(new Uint8Array(plain))));
  if (!obj || obj.format !== BACKUP_FORMAT || typeof obj.tables !== 'object') throw new Error('Säkerhetskopian har ett format som den här versionen inte känner igen.');
  return obj;
}

export const rowCount = (obj) => Object.values(obj.tables || {}).reduce((n, rows) => n + rows.length, 0);
