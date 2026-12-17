// Which country is this address registered in? Looked up in memory from public registry ranges (country-ranges.js).
// The address is only compared, never stored, logged or sent anywhere.
// Returns the country code, 'ZZ' when the address is valid but in none of the tables, '' when it is not a usable public address.
import { V4, V6 } from './country-ranges.js';

const table4 = [];                                  // [start, end, cc], sorted by start
for (const [cc, s] of Object.entries(V4)) {
  for (const part of s.split(' ').filter(Boolean)) {
    const [a, n] = part.split(':');
    const start = parseInt(a, 36);
    table4.push([start, start + parseInt(n, 36) - 1, cc]);
  }
}
table4.sort((a, b) => a[0] - b[0]);

const table6 = [];
for (const [cc, s] of Object.entries(V6)) {
  for (const part of s.split(' ').filter(Boolean)) {
    const [addr, len] = part.split('/');
    const start = parseV6(addr);
    if (start === null) continue;
    const size = 1n << BigInt(128 - Number(len));
    table6.push([start, start + size - 1n, cc]);
  }
}
table6.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

export function parseV4(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  if (p.some((x) => x > 255)) return null;
  return ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3];
}

export function parseV6(ip) {
  if (!/^[0-9a-f:.]+$/i.test(ip) || !ip.includes(':')) return null;
  let s = ip.toLowerCase();
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {                                       // ::ffff:1.2.3.4 style
    const v4 = parseV4(tail[1]);
    if (v4 === null) return null;
    s = s.slice(0, -tail[1].length) + ((v4 >>> 16).toString(16)) + ':' + ((v4 & 0xffff).toString(16));
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...rest];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.reduce((acc, g) => (acc << 16n) + BigInt(parseInt(g, 16)), 0n);
}

function find(table, x) {
  let lo = 0, hi = table.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [s, e, cc] = table[mid];
    if (x < s) hi = mid - 1; else if (x > e) lo = mid + 1; else return cc;
  }
  return 'ZZ';
}

export function countryOfIp(ip) {
  const text = String(ip || '').trim();
  const v4 = parseV4(text);
  if (v4 !== null) {
    if (v4 === 0 || (v4 >>> 24) === 127 || (v4 >>> 24) === 10 || (v4 >>> 20) === 0xac1 || (v4 >>> 16) === 0xc0a8 || (v4 >>> 16) === 0xa9fe) return '';
    return find(table4, v4);
  }
  const v6 = parseV6(text);
  if (v6 !== null) {
    if (v6 >> 32n === 0xffffn) return countryOfIp(`${Number((v6 >> 24n) & 255n)}.${Number((v6 >> 16n) & 255n)}.${Number((v6 >> 8n) & 255n)}.${Number(v6 & 255n)}`);
    if (v6 === 0n || v6 === 1n || (v6 >> 121n) === 0x7en) return '';   // unspecified, loopback, unique-local
    return find(table6, v6);
  }
  return '';
}
