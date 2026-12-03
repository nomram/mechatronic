// Links that open the visitor's OWN apps - mail, SMS, phone - prefilled. No backend, no secrets: this is what the
// public QR page uses for "Förläng", "Ring" and "Dela". The contact's number and address come from the database
// (settings), never from the source code.
//
//   normalizePhone('070-123 45 67')  -> '+46701234567'
//   prolongMessage({ number: 'IC325-1', until: '2026-12-20', name: 'Anna' }) -> { subject, body }
//   mailtoLink({ to, subject, body }) / smsLink({ to, body }) / telLink(to)

import { cleanText } from './sanitize.js';

const PLAIN_EMAIL_RE = /^[A-Za-z0-9._+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
export const isPlainEmail = (v) => typeof v === 'string' && v.length <= 254 && PLAIN_EMAIL_RE.test(v);

/** A phone number as +<digits> (E.164-ish). Swedish national numbers (07x..., 08...) get +46. '' when it is not a phone number. */
export function normalizePhone(value) {
  let s = cleanText(value, { max: 40 });
  if (!s) return '';
  if (!/^[+0-9][0-9 ()./-]*$/.test(s)) return '';
  const plus = s.startsWith('+');
  s = s.replace(/\D/g, '');
  if (!plus) {
    if (s.startsWith('00')) s = s.slice(2);
    else if (s.startsWith('0')) s = '46' + s.slice(1);
    else return '';
  }
  if (s.length < 8 || s.length > 15) return '';
  return '+' + s;
}

export function telLink(phone) {
  const p = normalizePhone(phone);
  return p ? `tel:${p}` : '';
}

/** sms: works on both Android and iOS with "?&body=" - the leading "&" is what iOS wants, Android ignores it. */
export function smsLink({ to, body = '' }) {
  const p = normalizePhone(to);
  if (!p) return '';
  return `sms:${p}${body ? `?&body=${encodeURIComponent(cleanText(body, { max: 600, multiline: true }))}` : ''}`;
}

export function mailtoLink({ to, subject = '', body = '' }) {
  const recipients = String(to ?? '').split(',').map((r) => r.trim()).filter(Boolean);
  if (!recipients.length || !recipients.every(isPlainEmail)) return '';
  const q = [];
  if (subject) q.push(`subject=${encodeURIComponent(cleanText(subject, { max: 200 }))}`);
  if (body) q.push(`body=${encodeURIComponent(cleanText(body, { max: 1500, multiline: true }))}`);
  return `mailto:${recipients.join(',')}${q.length ? `?${q.join('&')}` : ''}`;
}

const fmtDate = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || '') ? iso.slice(0, 10) : '');

/** The prefilled text for "Förläng uthyrningen". Plain text only, short enough for an SMS. */
export function prolongMessage({ number, until = '', name = '' } = {}) {
  const num = cleanText(number, { max: 40 });
  const end = fmtDate(until);
  const who = cleanText(name, { max: 80 });
  const subject = `Förlängning av hyra: ${num}`;
  const lines = [
    'Hej!',
    `Jag vill förlänga hyran av maskin ${num}${end ? ` (hyran slutar ${end})` : ''}.`,
    'Önskat nytt slutdatum: ',
    who ? `Hälsningar, ${who}` : 'Hälsningar,',
  ];
  return { subject, body: lines.join('\n') };
}

/** Text for sharing a machine page by SMS / mail / any app. */
export function shareMessage({ number, url }) {
  const num = cleanText(number, { max: 40 });
  return { subject: `Maskin ${num}`, body: `Maskin ${num}: ${url}` };
}

export function shareLinks({ number, url }) {
  const m = shareMessage({ number, url });
  return {
    mail: `mailto:?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`,
    sms: `sms:?&body=${encodeURIComponent(m.body)}`,
    text: m.body,
  };
}
