// How the jobs connect to a database: encrypted AND with the server's certificate checked. Without the check, anybody between
// the job and the database can pose as the database and be handed the password.
//   Supabase signs its database certificates with its own authority (supabase-ca.crt, next to this file).
//   Everything else (Nhost uses ordinary public certificates) is checked against the authorities Node already trusts.
//   DB_CA_CERT (PEM text) replaces them for a host of your own that signs its own certificates.
import fs from 'node:fs';
import pg from 'pg';

const SUPABASE_CA = fs.readFileSync(new URL('./supabase-ca.crt', import.meta.url), 'utf8');
const SUPABASE_HOST = /(^|\.)supabase\.(com|co)$/i;

/** the settings for new pg.Client(): the connection string plus a TLS setting the string cannot switch off */
export function dbConfig(connectionString, env = process.env) {
  // pg lets sslmode & co. in the address overrule the ssl setting, so they are taken out (only after the last "@": the password may hold anything)
  const text = String(connectionString);
  const at = text.lastIndexOf('@') + 1;
  const tail = text.slice(at).replace(/\?.*$/, (query) => {
    const kept = query.slice(1).split('&').filter((p) => p && !/^(ssl|sslmode|sslrootcert|sslcert|sslkey|sslnegotiation|uselibpqcompat)=/i.test(p));
    return kept.length ? `?${kept.join('&')}` : '';
  });
  const clean = text.slice(0, at) + tail;
  const host = new pg.Client({ connectionString: clean }).host;
  const ca = SUPABASE_HOST.test(host) ? SUPABASE_CA : env.DB_CA_CERT;
  return { connectionString: clean, ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } };
}
