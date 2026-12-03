// Email-to-SMS: some operators deliver an email sent to <number>@<their gateway> as a text message (no reply possible).
// Whether a gateway exists, and what its address looks like, depends on the OPERATOR, and with number portability the
// operator is not reliably the one the number was first issued by - so nothing is hard-coded here. An admin adds one
// template per operator in the app's settings, e.g.  "{national}@gateway.example.se", and tests it before relying on it.
//
// Template placeholders:  {e164} +46701234567   {msisdn} 46701234567   {national} 0701234567
// A text message is short: subject and body are combined and cut to 160 characters.

const PLAIN_EMAIL_RE = /^[A-Za-z0-9._+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

export function toParts(phone) {
  const digits = String(phone || '').replace(/[^\d+]/g, '');
  const plus = digits.startsWith('+');
  let d = digits.replace(/\D/g, '');
  if (!plus) {
    if (d.startsWith('00')) d = d.slice(2);
    else if (d.startsWith('0')) d = '46' + d.slice(1);
  }
  if (d.length < 8 || d.length > 15) return null;
  const national = d.startsWith('46') ? '0' + d.slice(2) : d;
  return { e164: '+' + d, msisdn: d, national };
}

/** @returns {string} the gateway address for this phone, or '' if the template or the number is not usable */
export function gatewayAddress(template, phone) {
  const t = String(template || '').trim();
  if (!/\{(e164|msisdn|national)\}/.test(t)) return '';
  const parts = toParts(phone);
  if (!parts) return '';
  const addr = t.replace(/\{(e164|msisdn|national)\}/g, (_, k) => parts[k]);
  return PLAIN_EMAIL_RE.test(addr) && addr.length <= 254 ? addr : '';
}

export function smsText(subject, body, max = 160) {
  const s = [subject, body].filter(Boolean).join(': ').replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : s.slice(0, max - 1) + '…';
}
