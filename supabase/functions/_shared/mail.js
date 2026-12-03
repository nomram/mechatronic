// Outgoing mail for the Edge Functions. Provider is chosen by the MAIL_PROVIDER secret (default "gmail"), so Sinch
// (or any other API) can be added later without touching the functions that call sendMail():
//
//   gmail  - a dedicated Google account with a 2-step-verification APP PASSWORD (Google Account > Security > App passwords),
//            secrets GMAIL_USER and GMAIL_APP_PASSWORD. About 500 mails/day: plenty for fleet and calendar updates.
//   sinch  - not implemented yet: add a branch below that POSTs to Sinch's API with SINCH_* secrets.
//
// Addresses and header text are validated here, once, so no caller can smuggle an extra recipient or a header in.

import { SMTPClient } from 'https://deno.land/x/denomailer@1.6.0/mod.ts';

const PLAIN_EMAIL_RE = /^[A-Za-z0-9._+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
export const isPlainEmail = (v) => typeof v === 'string' && v.length <= 254 && PLAIN_EMAIL_RE.test(v);
const oneLine = (s, max) => String(s ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

export async function sendMail({ to, subject, text, replyTo }) {
  if (!isPlainEmail(to)) throw new Error('bad recipient');
  const subj = oneLine(subject, 200);
  const body = String(text ?? '').slice(0, 20000);
  const provider = (Deno.env.get('MAIL_PROVIDER') || 'gmail').toLowerCase();

  if (provider === 'gmail') {
    const user = Deno.env.get('GMAIL_USER');
    const pass = Deno.env.get('GMAIL_APP_PASSWORD');
    if (!user || !pass) throw new Error('mail is not configured');
    const fromName = oneLine(Deno.env.get('MAIL_FROM_NAME') || 'Maskinpark', 60);
    const client = new SMTPClient({ connection: { hostname: 'smtp.gmail.com', port: 465, tls: true, auth: { username: user, password: pass } } });
    try {
      await client.send({ from: `${fromName} <${user}>`, to, subject: subj, content: body, ...(isPlainEmail(replyTo) ? { replyTo } : {}) });
    } finally {
      try { await client.close(); } catch { /* already closed */ }
    }
    return;
  }
  throw new Error(`unknown MAIL_PROVIDER "${provider}"`);
}
