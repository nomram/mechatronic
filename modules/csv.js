// CSV for export (Swedish Excel: semicolon separated, UTF-8 with a BOM so å ä ö survive). Pure.
//
// CSV INJECTION: a cell that starts with = + - @ (or a tab / carriage return) is read as a FORMULA by Excel, Sheets and LibreOffice,
// so a machine called  =HYPERLINK("http://evil",...)  would run when someone opens the export. Every TEXT cell starting with
// one of those gets a leading apostrophe, which spreadsheets show as plain text. Real numbers are left alone.
//
//   toCsv([{ number: 'IC325-1', hours: 12 }], [{ key: 'number', label: 'Nummer' }, { key: 'hours', label: 'Timmar' }])

const NEEDS_GUARD = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[";\r\n]/;

export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s;
  if (typeof value === 'number') { if (!Number.isFinite(value)) return ''; s = String(value); return s; }   // a number is data, not a formula
  if (typeof value === 'boolean') return value ? 'ja' : 'nej';
  s = value instanceof Date ? value.toISOString() : String(value);
  if (NEEDS_GUARD.test(s)) s = `'${s}`;
  return NEEDS_QUOTES.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** @param {object[]} rows  @param {{key:string,label:string}[]} columns */
export function toCsv(rows, columns, { bom = true } = {}) {
  const head = columns.map((c) => csvCell(c.label)).join(';');
  const body = rows.map((r) => columns.map((c) => csvCell(typeof c.get === 'function' ? c.get(r) : r[c.key])).join(';'));
  return (bom ? '﻿' : '') + [head, ...body].join('\r\n') + '\r\n';
}

/** A safe file name for a download: letters, digits, dash, dot, underscore. */
export const safeFileName = (name) => String(name || 'export').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/\.{2,}/g, '.').replace(/^[._]+/, '').slice(0, 80) || 'export';
