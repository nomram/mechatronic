// Encrypt / decrypt a text note with a passphrase (AES-256-GCM, key from PBKDF2-SHA-256). No dependencies, Node 18+.
//   encrypt:  NOTE_PASSPHRASE=... node scripts/crypt-note.mjs encrypt  plain.md  out.enc.json
//   decrypt:  NOTE_PASSPHRASE=... node scripts/crypt-note.mjs decrypt  out.enc.json   (prints the text)
// The passphrase is NEVER stored in the repo; whoever should read the note has to be told it separately.
import fs from 'node:fs';
import crypto from 'node:crypto';

const ITER = 600000;
const b64 = (b) => Buffer.from(b).toString('base64');
const key = (pass, salt, iter) => crypto.pbkdf2Sync(pass, salt, iter, 32, 'sha256');

const HOW_TO = [
  'This file is an encrypted note. To read it you need the passphrase (ask the owner; it is not stored anywhere in the repo).',
  'Decrypt with Node 18+:  NOTE_PASSPHRASE=<passphrase> node scripts/crypt-note.mjs decrypt <this file>',
  'No script at hand? The scheme: key = PBKDF2-HMAC-SHA256(passphrase UTF-8, salt = base64-decode(salt), iterations, 32 bytes);',
  'cipher = AES-256-GCM, iv = base64-decode(iv) (12 bytes), auth tag = base64-decode(tag) (16 bytes), ciphertext = base64-decode(data), no AAD. Plaintext is UTF-8 Markdown.',
  'Any WebCrypto / openssl / Python `cryptography` implementation of the same recipe works. A wrong passphrase makes the GCM tag check fail.',
];

const [mode, a, b] = process.argv.slice(2);
const pass = process.env.NOTE_PASSPHRASE;
if (!pass || !mode || !a) { console.error('usage: NOTE_PASSPHRASE=... node scripts/crypt-note.mjs encrypt|decrypt <in> [out]'); process.exit(2); }

if (mode === 'encrypt') {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(pass, salt, ITER), iv);
  const data = Buffer.concat([c.update(fs.readFileSync(a, 'utf8'), 'utf8'), c.final()]);
  const out = { about: 'Encrypted note (Maskinpark repo): an overview of the sibling project "Webware" for another Claude / developer. Read how_to_decrypt.', how_to_decrypt: HOW_TO,
    format: 'mp-note-v1', cipher: 'AES-256-GCM', kdf: 'PBKDF2-HMAC-SHA256', iterations: ITER, salt: b64(salt), iv: b64(iv), tag: b64(c.getAuthTag()), data: b64(data) };
  fs.writeFileSync(b, JSON.stringify(out, null, 2) + '\n');
  console.log(`encrypted ${a} -> ${b} (${data.length} bytes)`);
} else if (mode === 'decrypt') {
  const o = JSON.parse(fs.readFileSync(a, 'utf8'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(pass, Buffer.from(o.salt, 'base64'), o.iterations), Buffer.from(o.iv, 'base64'));
  d.setAuthTag(Buffer.from(o.tag, 'base64'));
  try { process.stdout.write(Buffer.concat([d.update(Buffer.from(o.data, 'base64')), d.final()]).toString('utf8')); }
  catch { console.error('Wrong passphrase (or the file was changed).'); process.exit(1); }
} else { console.error('mode must be encrypt or decrypt'); process.exit(2); }
