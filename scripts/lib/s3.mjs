// A very small S3 client (AWS Signature V4, path-style URLs) for the backup bucket: PUT, GET and DELETE of single objects. It works with Backblaze
// B2, Cloudflare R2 and anything else that speaks the S3 protocol; it exists so that the project needs no cloud SDK. Nothing is ever logged.
import crypto from 'node:crypto';

const hex = (b) => Buffer.from(b).toString('hex');
const sha256 = (d) => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/** Signs a request. Pure (the date is passed in), so it can be checked against the examples in Amazon's documentation. */
export function sign({ method, host, path, query = '', headers = {}, payloadHash, region, keyId, secret, service = 's3', date }) {
  const amz = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');      // 20130524T000000Z
  const day = amz.slice(0, 8);
  const h = { ...headers, host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amz };
  const names = Object.keys(h).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const canonical = [method, path, query, names.map((n) => `${n}:${lower[n]}\n`).join(''), names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amz, scope, sha256(canonical)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac('AWS4' + secret, day), region), service), 'aws4_request');
  const signature = hex(hmac(kSigning, toSign));
  return { headers: { ...lower, authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` }, signature, canonical };
}

export function s3Client({ endpoint, region, bucket, keyId, secret, prefix = '', fetchImpl = fetch, now = () => new Date() }) {
  if (!endpoint || !bucket || !keyId || !secret) throw new Error('S3-inställningarna är ofullständiga (endpoint, bucket, nyckel-id och hemlighet behövs).');
  const base = new URL(endpoint); const pre = prefix ? prefix.replace(/^\/+|\/+$/g, '') + '/' : '';
  async function call(method, key, body) {
    const path = '/' + [bucket, ...(pre + key).split('/')].map(enc).join('/');
    const payload = body ? Buffer.from(body) : Buffer.alloc(0);
    const s = sign({ method, host: base.host, path, payloadHash: sha256(payload), region: region || 'auto', keyId, secret, date: now(), headers: body ? { 'content-type': 'application/octet-stream' } : {} });
    const { host, ...send } = s.headers;                                                // fetch sets Host itself
    return fetchImpl(`${base.origin}${path}`, { method, headers: send, body: body ? payload : undefined });
  }
  return {
    async put(key, body) { const r = await call('PUT', key, body); if (!r.ok) throw new Error(`Uppladdningen av ${key} misslyckades (HTTP ${r.status}).`); },
    /** the object's bytes, or null when it does not exist */
    async get(key) { const r = await call('GET', key); if (r.status === 404) return null; if (!r.ok) throw new Error(`Hämtningen av ${key} misslyckades (HTTP ${r.status}).`); return Buffer.from(await r.arrayBuffer()); },
    async del(key) { const r = await call('DELETE', key); if (!r.ok && r.status !== 404) throw new Error(`Borttagningen av ${key} misslyckades (HTTP ${r.status}).`); },
  };
}
