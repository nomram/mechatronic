// Individual machine numbers: model code + running number, e.g. IC325-1, IC325-2, IC650-710-3.
// The model code may itself contain hyphens (IC650-710), so the running number is whatever follows the LAST hyphen.
// Numbers are never reused: a retired (archived) machine keeps its number, so the next one is max + 1 over
// ALL numbers ever issued, which also keeps old QR labels from ever pointing at a different machine.
//
//   parseMachineNumber('IC650-710-3') -> { model: 'IC650-710', seq: 3 }
//   nextMachineNumber('ic325', ['IC325-1', 'IC325-2', 'IC310-1']) -> 'IC325-3'

const NUMBER_RE = /^([A-Z0-9][A-Z0-9._-]{0,29})-(\d{1,4})$/;
const MODEL_RE = /^[A-Z0-9][A-Z0-9._-]{0,29}$/;

/** Upper-case, spaces to nothing, drop anything that is not allowed in a model code (it ends up in QR codes and URLs). */
export function normalizeModelCode(value) {
  return String(value ?? '').toUpperCase().replace(/\s+/g, '').replace(/[^A-Z0-9._-]/g, '').replace(/^-+|-+$/g, '').slice(0, 30);
}

export function isValidModelCode(value) {
  return MODEL_RE.test(String(value ?? '')) && !String(value).endsWith('-');
}

export function parseMachineNumber(value) {
  const m = NUMBER_RE.exec(String(value ?? '').trim().toUpperCase());
  if (!m) return null;
  const seq = Number(m[2]);
  if (!Number.isInteger(seq) || seq < 1) return null;
  return { model: m[1], seq };
}

/**
 * What a person types when the sticker is damaged: "ic325 1", "IC 325-1", "IC325–1", "IC325_1", "IC325-01" -> "IC325-1".
 * Returns '' when no machine number can be made of it.
 */
export function looseMachineNumber(value) {
  let s = String(value ?? '').trim().toUpperCase().replace(/[\u2010-\u2015\u2212_]/g, '-').replace(/\s*-\s*/g, '-');
  if (!/-\d{1,4}$/.test(s)) s = s.replace(/\s+(\d{1,4})$/, '-$1');
  const p = parseMachineNumber(s.replace(/\s+/g, ''));
  return p ? `${p.model}-${p.seq}` : '';
}

/** letters and digits only, for "does what I typed match this number?" in search fields */
export const compactNumber = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function isValidMachineNumber(value) {
  return parseMachineNumber(value) !== null;
}

export function formatMachineNumber(model, seq) {
  const code = normalizeModelCode(model);
  if (!isValidModelCode(code)) throw new Error('Ogiltig modellkod');
  const n = Number(seq);
  if (!Number.isInteger(n) || n < 1 || n > 9999) throw new Error('Ogiltigt löpnummer');
  return `${code}-${n}`;
}

/** The next free number for a model: highest issued running number + 1 (starts at 1). */
export function nextMachineNumber(model, existingNumbers = []) {
  const code = normalizeModelCode(model);
  let max = 0;
  for (const n of existingNumbers) {
    const p = parseMachineNumber(n);
    if (p && p.model === code && p.seq > max) max = p.seq;
  }
  return formatMachineNumber(code, max + 1);
}
