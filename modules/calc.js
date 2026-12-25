// The assistant's calculator: plain arithmetic, dates, units and a few sums from the workshop (grout, bore holes, hydraulic power). A language
// model guesses at arithmetic; this does not. A small parser of its own - nothing is ever run as code. Pure and tested.
//
//   calculate('3 * 1 250,5')              -> { value: 3751.5, text: '3 751,5' }
//   calculate('35 bar -> psi')            -> { text: '507,632 psi' }
//   calculate('2027-01-03 - 2026-12-25')  -> { text: '9 dagar' }
//   calculate('bruk_cement(500; 0,8)')    -> { text: '447,443 kg', note: 'räknat med cementdensitet 3,15 kg/l' }

const DAY = 864e5;
const CEMENT = 3.15;                                             // kg per litre, ordinary cement
const fail = (m) => { throw new Error(m); };

// unit -> [what it measures, how many of the base unit]
const UNITS = new Map(Object.entries({
  mbar: ['tryck', 0.001], bar: ['tryck', 1], pa: ['tryck', 1e-5], kpa: ['tryck', 0.01], mpa: ['tryck', 10], psi: ['tryck', 0.0689475729], mvp: ['tryck', 0.0980665],
  'l/h': ['flöde', 1 / 60], 'l/min': ['flöde', 1], 'l/s': ['flöde', 60], 'm3/h': ['flöde', 1000 / 60], 'm3/min': ['flöde', 1000], gpm: ['flöde', 3.785411784],
  ml: ['volym', 0.001], cl: ['volym', 0.01], dl: ['volym', 0.1], l: ['volym', 1], liter: ['volym', 1], m3: ['volym', 1000], gal: ['volym', 3.785411784],
  mm: ['längd', 1], cm: ['längd', 10], dm: ['längd', 100], m: ['längd', 1000], km: ['längd', 1e6], tum: ['längd', 25.4], in: ['längd', 25.4], ft: ['längd', 304.8], fot: ['längd', 304.8],
  mm2: ['yta', 1], cm2: ['yta', 100], m2: ['yta', 1e6],
  g: ['vikt', 0.001], hg: ['vikt', 0.1], kg: ['vikt', 1], ton: ['vikt', 1000], lb: ['vikt', 0.45359237], lbs: ['vikt', 0.45359237],
  w: ['effekt', 0.001], kw: ['effekt', 1], hk: ['effekt', 0.73549875], hp: ['effekt', 0.7456998716],
  nm: ['moment', 1], kgm: ['moment', 9.80665], lbft: ['moment', 1.3558179483],
  n: ['kraft', 1], kn: ['kraft', 1000], kgf: ['kraft', 9.80665],
  s: ['tid', 1], sek: ['tid', 1], min: ['tid', 60], h: ['tid', 3600], tim: ['tid', 3600], timmar: ['tid', 3600], dygn: ['tid', 86400], dagar: ['tid', 86400], veckor: ['tid', 604800],
}));
const unitKey = (u) => u.toLowerCase().replace(/³/g, '3').replace(/²/g, '2').replace(/\s+/g, '').replace(/lb[-·*]?ft|ft[-·*]?lb/, 'lbft').replace(/^°/, '');
/** what a unit measures and how many of the base unit it is: ['tryck', 1] for bar; null when it is not known */
export const unitOf = (u) => UNITS.get(unitKey(String(u || ''))) || null;
const TEMP = { c: [(x) => x, (x) => x], f: [(x) => (x - 32) / 1.8, (x) => x * 1.8 + 32], k: [(x) => x - 273.15, (x) => x + 273.15] };

const num = (f) => (...a) => { if (a.some((x) => x.date)) fail('Datum kan inte användas där.'); return f(...a.map((x) => x.v)); };
const plain = (f, min, max = min) => ({ min, max, run: (...a) => ({ v: num(f)(...a) }) });
const NOTE = `räknat med cementdensitet ${String(CEMENT).replace('.', ',')} kg/l, utan tillsatser`;
const measured = (f, min, unit, note = '') => ({ min, max: min, run: (...a) => ({ v: num(f)(...a), unit, note }) });
const cementFor = (litres, wc) => litres / (1 / CEMENT + wc);
const positive = (...a) => { if (a.some((x) => !(x > 0))) fail('Värdena måste vara större än noll.'); };
const FUNCS = {
  rot: plain((x) => (x < 0 ? fail('Roten ur ett negativt tal finns inte.') : Math.sqrt(x)), 1), abs: plain(Math.abs, 1),
  min: plain(Math.min, 1, 20), max: plain(Math.max, 1, 20), summa: plain((...a) => a.reduce((s, x) => s + x, 0), 1, 20), medel: plain((...a) => a.reduce((s, x) => s + x, 0) / a.length, 1, 20),
  upp: plain(Math.ceil, 1), ner: plain(Math.floor, 1), avrunda: plain((x, n = 0) => { const p = 10 ** Math.max(0, Math.min(8, Math.round(n))); return Math.round((x + Number.EPSILON) * p) / p; }, 1, 2),
  dagar: { min: 2, max: 2, run: (a, b) => (a.date && b.date ? { v: Math.round((b.v - a.v)), unit: 'dagar' } : fail('dagar() vill ha två datum.')) },
  bruk_liter: measured((kg, wc) => { positive(kg, wc); return kg / CEMENT + kg * wc; }, 2, 'liter', NOTE),
  bruk_cement: measured((l, wc) => { positive(l, wc); return cementFor(l, wc); }, 2, 'kg', NOTE),
  bruk_vatten: measured((l, wc) => { positive(l, wc); return cementFor(l, wc) * wc; }, 2, 'liter', NOTE),
  hal_liter: measured((mm, m) => { positive(mm, m); return (Math.PI / 4) * (mm / 1000) ** 2 * m * 1000; }, 2, 'liter'),
  effekt_kw: measured((bar, lmin) => (bar * lmin) / 600, 2, 'kW', 'hydraulisk effekt utan förluster'),
};
Object.assign(FUNCS, { sqrt: FUNCS.rot, sum: FUNCS.summa, round: FUNCS.avrunda, ceil: FUNCS.upp, floor: FUNCS.ner });

function tokenize(s) {
  const out = []; let i = 0;
  while (i < s.length) {
    const rest = s.slice(i); let m;
    if ((m = /^\s+/.exec(rest))) { i += m[0].length; continue; }
    if ((m = /^["']?(\d{4}-\d{2}-\d{2})["']?(?!\d)/.exec(rest))) {
      const t = Date.parse(m[1] + 'T00:00:00Z'); if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== m[1]) fail(`Datumet ${m[1]} finns inte.`);
      out.push({ t: 'num', v: { v: t / DAY, date: true } }); i += m[0].length; continue;
    }
    if ((m = /^(\d{1,3}(?:[ \u00a0]\d{3})+(?!\d)|\d+)(?:[.,](\d+))?/.exec(rest)) || (m = /^()[.,](\d+)/.exec(rest))) { out.push({ t: 'num', v: { v: Number((m[1].replace(/[ \u00a0]/g, '') || '0') + (m[2] ? '.' + m[2] : '')) } }); i += m[0].length; continue; }
    if ((m = /^[a-zåäö_][a-zåäö_0-9]*/i.exec(rest))) { out.push({ t: 'id', v: m[0].toLowerCase() }); i += m[0].length; continue; }
    if (rest.startsWith('**')) { out.push({ t: '^' }); i += 2; continue; }
    const c = { '×': '*', '·': '*', '÷': '/', ':': '/', '−': '-', '–': '-', ',': ';' }[s[i]] || s[i];
    if (!'+-*/^%();'.includes(c)) fail(`Jag förstår inte "${s[i]}".`);
    out.push({ t: c }); i++;
  }
  return out;
}

function evaluate(tokens) {
  let p = 0; const peek = () => tokens[p] && tokens[p].t; const eat = (t) => { if (peek() !== t) fail('Uträkningen är inte komplett.'); return tokens[p++]; };
  const math = (f) => (a, b) => ({ v: num(f)(a, b) });
  function add() {
    let a = mul();
    while (peek() === '+' || peek() === '-') {
      const op = tokens[p++].t; const b = mul(); const sign = op === '+' ? 1 : -1;
      if (a.date && b.date) a = op === '-' ? { v: a.v - b.v, unit: 'dagar' } : fail('Två datum kan inte läggas ihop.');
      else if (a.date || b.date) a = b.date && op === '-' ? fail('Ett datum kan inte dras från ett tal.') : { v: Math.round(a.v + sign * b.v), date: true };
      else a = { v: a.v + sign * b.v };
    }
    return a;
  }
  function mul() {
    let a = unary();
    while (peek() === '*' || peek() === '/') { const op = tokens[p++].t; const b = unary(); if (op === '/' && b.v === 0) fail('Det går inte att dela med noll.'); a = math(op === '*' ? (x, y) => x * y : (x, y) => x / y)(a, b); }
    return a;
  }
  function unary() { if (peek() === '-') { p++; return { v: num((x) => -x)(unary()) }; } if (peek() === '+') { p++; return unary(); } return pow(); }
  function pow() { const a = post(); if (peek() === '^') { p++; return math((x, y) => x ** y)(a, unary()); } return a; }
  function post() { let a = atom(); while (peek() === '%') { p++; a = { v: num((x) => x / 100)(a) }; } return a; }
  function atom() {
    if (peek() === 'num') return tokens[p++].v;
    if (peek() === '(') { p++; const a = add(); eat(')'); return a; }
    if (peek() === 'id') {
      const name = tokens[p++].v;
      if (name === 'pi') return { v: Math.PI };
      const f = Object.hasOwn(FUNCS, name) ? FUNCS[name] : fail(`Jag kan inte räkna med "${name}".`);
      eat('('); const args = [];
      if (peek() !== ')') { args.push(add()); while (peek() === ';') { p++; args.push(add()); } }
      eat(')');
      if (args.length < f.min || args.length > f.max) fail(`${name}() har fel antal värden.`);
      return f.run(...args);
    }
    return fail('Uträkningen är inte komplett.');
  }
  const r = add(); if (p < tokens.length) fail('Uträkningen är inte komplett.');
  return r;
}

/** 1234.5 -> "1 234,5", at most six significant digits after the point is reached */
export function formatNumber(v) {
  if (v === 0) return '0';
  const a = Math.abs(v); if (a >= 1e15 || a < 1e-6) return v.toExponential(4).replace('.', ',');
  const digits = Math.max(0, Math.min(8, 5 - Math.floor(Math.log10(a))));
  const [whole, dec] = a.toFixed(a >= 1e6 ? 2 : digits).split('.');
  const d = (dec || '').replace(/0+$/, '');
  return (v < 0 ? '-' : '') + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (d ? ',' + d : '');
}

function convert(expr, to) {
  const target = unitKey(to);
  const m = /^(.*?[\d)%])\s*([a-zåäö°][a-zåäö0-9²³/·*-]*)$/i.exec(expr.trim()) || fail('Skriv till exempel "35 bar -> psi".');
  const from = unitKey(m[2]); const x = evaluate(tokenize(m[1])); if (x.date) fail('Ett datum har ingen enhet.');
  if (TEMP[from] && TEMP[target]) return { v: TEMP[target][1](TEMP[from][0](x.v)), unit: '°' + target.toUpperCase() };
  const a = UNITS.get(from) || fail(`Jag känner inte till enheten "${m[2]}".`); const b = UNITS.get(target) || fail(`Jag känner inte till enheten "${to.trim()}".`);
  if (a[0] !== b[0]) fail(`${m[2]} (${a[0]}) kan inte bli ${to.trim()} (${b[0]}).`);
  return { v: (x.v * a[1]) / b[1], unit: to.trim() };
}

/** @returns {{ value:number, text:string, note:string }}  throws an Error with a Swedish message when it cannot be worked out */
export function calculate(input) {
  const s = String(input ?? '').trim().replace(/=\s*\??\s*$/, '').trim();
  if (!s) fail('Det finns inget att räkna ut.'); if (s.length > 200) fail('Uträkningen är för lång.');
  const parts = s.split(/\s*(?:->|→|⇒)\s*/);
  if (parts.length > 2) fail('Räkna om till en enhet i taget.');
  const r = parts.length === 2 ? convert(parts[0], parts[1]) : evaluate(tokenize(s));
  if (!Number.isFinite(r.v)) fail('Talet blir för stort.');
  const text = r.date ? new Date(r.v * DAY).toISOString().slice(0, 10) : formatNumber(r.v) + (r.unit ? ' ' + r.unit : '');
  return { value: r.v, text, note: r.note || '' };
}
