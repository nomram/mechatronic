// The token in a subscriber's confirm and unsubscribe links. It is the SAME every time it is worked out (from a server secret and
// the address), so the unsubscribe link in an old mail still works after later mails have been sent. The database keeps only its hash.
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** @returns {Promise<string>} 48 hex characters. Without a real secret it is random (a guessable one would let anyone unsubscribe anyone). */
export async function subscriptionToken(secret, email) {
  if (!secret || secret.length < 16) return hex(crypto.getRandomValues(new Uint8Array(24)).buffer);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('subscription:' + String(email).trim().toLowerCase()))).slice(0, 48);
}
