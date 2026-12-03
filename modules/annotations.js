// Personal PDF annotations - pure data and geometry (the drawing and storage live in js/annotate.js and js/annot-store.js).
//
// COORDINATES: every point is stored in the page's own unrotated space, in PDF points (the natural size of the page: W x H). That way an
// annotation stays exactly on the same spot when you zoom, resize the window, or ROTATE the page - only the on-screen transform changes.
// toView / fromView convert between that stored space and what is on screen for a clockwise rotation of 0, 90, 180 or 270 degrees.
//
// WHERE THEY LIVE: in the browser's own IndexedDB, under the signed-in person's id - never in the cloud. A person can export their
// library to a file and import it on another device. Everything read back or imported is validated here, because a file is input.

import { cleanText } from './sanitize.js';

export const COLORS = ['#fdd835', '#ef5350', '#42a5f5', '#66bb6a', '#202124'];     // yellow, red, blue, green, black
export const TOOLS = { pen: { width: 2.2, opacity: 1 }, highlight: { width: 14, opacity: 0.38 } };
export const LIMITS = { points: 4000, perPage: 400, perDoc: 3000, noteChars: 1000 };

// ---- rotation maths ------------------------------------------------------------------------------------------------------------
/** the on-screen size of a W x H page rotated clockwise by `rot` degrees */
export const viewSize = (rot, W, H) => (rot % 180 === 0 ? { w: W, h: H } : { w: H, h: W });

export function toView(rot, W, H, x, y) {
  switch (((rot % 360) + 360) % 360) {
    case 90: return [H - y, x];
    case 180: return [W - x, H - y];
    case 270: return [y, W - x];
    default: return [x, y];
  }
}
export function fromView(rot, W, H, vx, vy) {
  switch (((rot % 360) + 360) % 360) {
    case 90: return [vy, H - vx];
    case 180: return [W - vx, H - vy];
    case 270: return [W - vy, vx];
    default: return [vx, vy];
  }
}

// ---- strokes -----------------------------------------------------------------------------------------------------------------------
/** Ramer-Douglas-Peucker: fewer points, same shape (a long scribble stays light to store and draw) */
export function simplify(points, eps = 0.6) {
  if (points.length < 3) return points.slice();
  const keep = new Uint8Array(points.length); keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let max = 0; let idx = -1;
    const [ax, ay] = points[a]; const [bx, by] = points[b]; const dx = bx - ax; const dy = by - ay; const len = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * points[i][0] - dx * points[i][1] + bx * ay - by * ax) / len;
      if (d > max) { max = d; idx = i; }
    }
    if (max > eps && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

/** SVG path data for a stroke as shown at rotation `rot` (smooth: quadratic curves through the midpoints) */
export function pathD(points, rot, W, H) {
  const p = points.map(([x, y]) => toView(rot, W, H, x, y));
  const f = (n) => Math.round(n * 100) / 100;
  if (p.length === 1) return `M${f(p[0][0])} ${f(p[0][1])}l0.01 0`;               // a tap is a dot
  let d = `M${f(p[0][0])} ${f(p[0][1])}`;
  for (let i = 1; i < p.length - 1; i++) { const mx = (p[i][0] + p[i + 1][0]) / 2; const my = (p[i][1] + p[i + 1][1]) / 2; d += `Q${f(p[i][0])} ${f(p[i][1])} ${f(mx)} ${f(my)}`; }
  d += `L${f(p[p.length - 1][0])} ${f(p[p.length - 1][1])}`;
  return d;
}

/** distance from (x,y) to the stroke's polyline, in page points */
export function distanceTo(points, x, y) {
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i]; const [bx, by] = points[Math.min(i + 1, points.length - 1)];
    const dx = bx - ax; const dy = by - ay; const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
  }
  return best;
}
export function hit(ann, x, y, tol = 8) {
  if (ann.type === 'note') return Math.hypot(ann.x - x, ann.y - y) <= tol * 2;
  return distanceTo(ann.points, x, y) <= tol + ann.width / 2;
}

// ---- validation (anything from storage or an imported file) ------------------------------------------------------------------------------
const isNum = (n, lo = -1e5, hi = 1e5) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
const idOk = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(s);
const colorOk = (c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c);

/** @returns a clean copy, or null if it is not a valid annotation */
export function sanitizeAnn(a) {
  if (!a || typeof a !== 'object' || !idOk(a.id) || !colorOk(a.color)) return null;
  const at = Number(a.at); const base = { id: a.id, color: a.color.toLowerCase(), at: Number.isFinite(at) ? at : 0 };
  if (a.type === 'stroke') {
    if (!(a.tool in TOOLS) || !isNum(a.width, 0.3, 80) || !Array.isArray(a.points) || !a.points.length || a.points.length > LIMITS.points) return null;
    const points = [];
    for (const p of a.points) { if (!Array.isArray(p) || p.length !== 2 || !isNum(p[0]) || !isNum(p[1])) return null; points.push([Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]); }
    return { ...base, type: 'stroke', tool: a.tool, width: a.width, points };
  }
  if (a.type === 'note') {
    if (!isNum(a.x) || !isNum(a.y)) return null;
    return { ...base, type: 'note', x: Math.round(a.x * 100) / 100, y: Math.round(a.y * 100) / 100, text: cleanText(a.text, { max: LIMITS.noteChars, multiline: true }) };
  }
  return null;
}

/** a library document for one manual: { v, model, sha, name, updated, pages: { "12": [annotations] } } -> cleaned, or null */
export function normalizeDoc(d) {
  if (!d || typeof d !== 'object' || d.v !== 1 || typeof d.model !== 'string' || !/^[A-Za-z0-9._-]{1,30}$/.test(d.model) || typeof d.sha !== 'string' || !/^[0-9a-f]{16,64}$/.test(d.sha)) return null;
  const pages = {}; let total = 0;
  for (const [k, list] of Object.entries(d.pages && typeof d.pages === 'object' ? d.pages : {})) {
    const n = Number(k); if (!Number.isInteger(n) || n < 1 || n > 10000 || !Array.isArray(list)) continue;
    const clean = list.slice(0, LIMITS.perPage).map(sanitizeAnn).filter(Boolean);
    if (clean.length && total + clean.length <= LIMITS.perDoc) { pages[n] = clean; total += clean.length; }
  }
  return { v: 1, model: d.model, sha: d.sha.toLowerCase(), name: cleanText(d.name, { max: 120 }), updated: Number.isFinite(Number(d.updated)) ? Number(d.updated) : 0, pages };
}

/** union by annotation id (an import never removes anything you already have) */
export function mergeDocs(a, b) {
  const out = { ...a, pages: {} };
  const pages = new Set([...Object.keys(a.pages), ...Object.keys(b.pages)]);
  let total = 0;
  for (const k of pages) {
    const seen = new Set(); const list = [];
    for (const x of [...(a.pages[k] || []), ...(b.pages[k] || [])]) if (!seen.has(x.id) && total + list.length < LIMITS.perDoc) { seen.add(x.id); list.push(x); }
    if (list.length) { out.pages[k] = list; total += list.length; }
  }
  out.updated = Math.max(a.updated || 0, b.updated || 0);
  return out;
}

export const docKey = (userId, model, sha) => `${String(userId)}|${String(model).toUpperCase()}|${String(sha).slice(0, 16)}`;
export const countAnns = (doc) => Object.values(doc.pages).reduce((n, l) => n + l.length, 0);
/** [{page, strokes, notes}] sorted by page, for the library list */
export function summarize(doc) {
  return Object.entries(doc.pages).map(([k, l]) => ({ page: Number(k), strokes: l.filter((x) => x.type === 'stroke').length, notes: l.filter((x) => x.type === 'note') }))
    .filter((s) => s.strokes || s.notes.length).sort((a, b) => a.page - b.page);
}
export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
