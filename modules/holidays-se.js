// Swedish public holidays ("röda dagar"), computed offline - no network, no data file, valid for any year.
// Pure module: dates are plain 'YYYY-MM-DD' strings so no time zone can shift a holiday by a day.
//
//   holidaysSE(2026)            -> Map { '2026-01-01' => { name: 'Nyårsdagen', kind: 'holiday' }, ... }
//   dayInfo('2026-06-06')       -> { iso, weekday, red, name, kind }   red = Sunday or public holiday
//   isRedDay('2026-12-24')      -> false (Christmas Eve is an eve, not a red day - flagged separately)

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${String(y).padStart(4, '0')}-${pad(m)}-${pad(d)}`;

// Pure calendar arithmetic through UTC so daylight-saving changes never matter. A year being typed passes through 0002, 0020 and 0202: those are dates
// too (Date.UTC would read 2 as 1902), so nothing here may loop or slip on them.
const utc = (y, m, d) => { const t = new Date(0); t.setUTCFullYear(y, m - 1, d); return t; };
export function addDays(isoDate, n) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const t = utc(y, m, d + n);
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
// 0 = Sunday ... 6 = Saturday
export function weekdayOf(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return utc(y, m, d).getUTCDay();
}

// Anonymous Gregorian algorithm (Meeus/Jones/Butcher): Easter Sunday as 'YYYY-MM-DD'.
export function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(year, month, day);
}

// The first Saturday on or after the given day (Midsummer Day / All Saints' Day are "the Saturday between ...").
function saturdayFrom(year, month, day) {
  let d = iso(year, month, day);
  for (let n = 0; n < 7 && weekdayOf(d) !== 6; n++) d = addDays(d, 1);
  return d;
}

const cache = new Map();

export function holidaysSE(year) {
  if (cache.has(year)) return cache.get(year);
  const easter = easterSunday(year);
  const midsummerDay = saturdayFrom(year, 6, 20);   // Saturday 20-26 June
  const allSaints = saturdayFrom(year, 10, 31);      // Saturday 31 Oct - 6 Nov
  const map = new Map();
  const red = (date, name) => map.set(date, { name, kind: 'holiday' });
  const eve = (date, name) => { if (!map.has(date)) map.set(date, { name, kind: 'eve' }); };

  red(iso(year, 1, 1), 'Nyårsdagen');
  red(iso(year, 1, 6), 'Trettondedag jul');
  red(addDays(easter, -2), 'Långfredagen');
  red(easter, 'Påskdagen');
  red(addDays(easter, 1), 'Annandag påsk');
  red(iso(year, 5, 1), 'Första maj');
  red(addDays(easter, 39), 'Kristi himmelsfärds dag');
  red(addDays(easter, 49), 'Pingstdagen');
  red(iso(year, 6, 6), 'Sveriges nationaldag');
  red(midsummerDay, 'Midsommardagen');
  red(allSaints, 'Alla helgons dag');
  red(iso(year, 12, 25), 'Juldagen');
  red(iso(year, 12, 26), 'Annandag jul');

  // Not red days by law, but practically days off - shown in a softer way.
  eve(addDays(easter, -1), 'Påskafton');
  eve(addDays(midsummerDay, -1), 'Midsommarafton');
  eve(iso(year, 12, 24), 'Julafton');
  eve(iso(year, 12, 31), 'Nyårsafton');
  eve(addDays(allSaints, -1), 'Allhelgonaafton');
  eve(iso(year, 4, 30), 'Valborgsmässoafton');
  eve(iso(year, 1, 5), 'Trettondagsafton');
  eve(addDays(easter, 38), 'Dagen före Kristi himmelsfärd');

  cache.set(year, map);
  return map;
}

const WEEKDAYS = ['söndag', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag'];

export function dayInfo(isoDate) {
  const year = Number(isoDate.slice(0, 4));
  const wd = weekdayOf(isoDate);
  const h = holidaysSE(year).get(isoDate);
  const isHoliday = !!h && h.kind === 'holiday';
  return {
    iso: isoDate,
    weekday: wd,
    weekdayName: WEEKDAYS[wd],
    red: wd === 0 || isHoliday,
    weekend: wd === 0 || wd === 6,
    name: h ? h.name : '',
    kind: h ? h.kind : (wd === 0 ? 'sunday' : ''),
  };
}

export const isRedDay = (isoDate) => dayInfo(isoDate).red;

// ISO 8601 week number (Swedish calendars show it).
export function isoWeek(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const t = utc(y, m, d);
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum);
  const yearStart = utc(t.getUTCFullYear(), 1, 1);
  return Math.ceil(((t - yearStart) / 86400000 + 1) / 7);
}
