// Small isometric pictures of the machines and equipment, drawn from a few boxes, for the fleet cards. No pictures to upload and no
// libraries: every picture is built from boxes (a top, a left and a right face) in an isometric projection and returned as an SVG string.
// Only numbers and fixed colours go into the markup, so it is safe to put in the page as it is.

const C30 = Math.sqrt(3) / 2;

/** one box: x, y = footprint corner, z = height above the ground, w (along x), d (along y), h (up); colour = [top, left, right] */
function box(x, y, z, w, d, h, col) {
  const P = (px, py, pz) => `${((px - py) * C30).toFixed(2)},${(((px + py) / 2) - pz).toFixed(2)}`;
  const top = [P(x, y, z + h), P(x + w, y, z + h), P(x + w, y + d, z + h), P(x, y + d, z + h)].join(' ');
  const left = [P(x, y + d, z + h), P(x + w, y + d, z + h), P(x + w, y + d, z), P(x, y + d, z)].join(' ');
  const right = [P(x + w, y, z + h), P(x + w, y + d, z + h), P(x + w, y + d, z), P(x + w, y, z)].join(' ');
  return { order: x + y + z, svg: `<polygon points="${left}" fill="${col[1]}"/><polygon points="${right}" fill="${col[2]}"/><polygon points="${top}" fill="${col[0]}"/>` };
}

const COLORS = {
  blue: ['#6ea8ff', '#3f74d6', '#2d57a8'],
  orange: ['#ffb066', '#e8832b', '#bd6416'],
  grey: ['#c9cfd9', '#9aa3b2', '#79839a'],
  dark: ['#5a6272', '#3f4654', '#2d3340'],
  green: ['#7fd6a1', '#3fae72', '#2e8656'],
  glass: ['#bfe6ff', '#7cc3ee', '#5aa5d3'],
};

// the pictures, as lists of boxes [x, y, z, w, d, h, colour]
const SHAPES = {
  // a drilling rig: tracks, a body and a tall mast
  rig: [[0, 0, 0, 5, 1.4, 1, 'dark'], [0, 3.2, 0, 5, 1.4, 1, 'dark'], [0.4, 0.4, 1, 4.2, 3.8, 1.5, 'orange'], [3.2, 1, 2.5, 1.2, 2, 1.2, 'grey'], [3.6, 1.6, 3.7, 0.5, 0.8, 4.2, 'dark']],
  // a grout / mortar pump: a body on a frame, a hopper on top and a motor at the end
  pump: [[0, 0, 0, 5.2, 3.2, 0.7, 'dark'], [0.2, 0.2, 0.7, 3.2, 2.8, 1.5, 'blue'], [3.6, 0.5, 0.7, 1.4, 2.2, 1.1, 'grey'], [0.5, 0.5, 2.2, 2.6, 2.2, 0.9, 'grey'], [0.9, 0.9, 3.1, 1.8, 1.4, 0.6, 'blue']],
  // a mortar silo on a frame with a screw conveyor climbing to the side (ST-5)
  silo: [[0, 0, 0, 4.6, 3.4, 0.4, 'dark'], [0.3, 0.3, 0.4, 0.5, 0.5, 1.5, 'grey'], [3.2, 2.5, 0.4, 0.5, 0.5, 1.5, 'grey'], [0.3, 2.5, 0.4, 0.5, 0.5, 1.5, 'grey'], [1.1, 0.9, 1.0, 2.0, 1.6, 0.9, 'orange'], [0.6, 0.5, 1.9, 3.0, 2.4, 1.5, 'orange'], [1.2, 0.9, 3.4, 1.8, 1.6, 0.5, 'grey'], [3.7, 1.2, 1.5, 1.0, 0.6, 0.5, 'grey'], [4.5, 1.2, 2.0, 1.0, 0.6, 0.5, 'grey'], [5.3, 1.2, 2.5, 0.9, 0.6, 0.5, 'grey'], [6.0, 1.1, 3.0, 0.8, 0.8, 0.8, 'blue']],
  // a weigh cell: a steel block with a cable lead
  cell: [[0, 0, 0, 3.4, 2.4, 0.5, 'dark'], [0.4, 0.5, 0.5, 2.6, 1.4, 1.1, 'grey'], [1.2, 0.8, 1.6, 1.0, 0.8, 0.3, 'orange'], [3.0, 1.0, 0.5, 1.4, 0.3, 0.3, 'dark']],
  // a flow meter: a pipe with the display box on top
  meter: [[0, 1.3, 0, 5.2, 1.2, 1.2, 'grey'], [-0.5, 1.0, 0.2, 0.6, 1.8, 0.8, 'dark'], [5.1, 1.0, 0.2, 0.6, 1.8, 0.8, 'dark'], [2.0, 0.9, 1.2, 1.6, 2.0, 1.4, 'green'], [2.2, 0.8, 1.9, 1.2, 0.2, 0.6, 'glass']],
  // a data logger: a small case with a screen
  logger: [[0, 0, 0, 3.2, 2.2, 1.6, 'dark'], [0.25, 0.25, 1.6, 2.7, 1.7, 0.25, 'grey'], [0.4, 2.2, 0.5, 2.4, 0.1, 0.9, 'glass'], [2.4, 0.3, 1.85, 0.5, 0.5, 0.7, 'orange']],
  // anything else: a case on a pallet
  box: [[0, 0, 0, 4.2, 3.2, 0.5, 'dark'], [0.2, 0.2, 0.5, 3.8, 2.8, 2.2, 'blue'], [0.2, 0.2, 2.7, 3.8, 2.8, 0.3, 'grey']],
};

/** which picture belongs to a model: by its code first, then by its category */
export function shapeFor(modelCode = '', category = 'maskin') {
  const c = String(modelCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^MRC|^MR|^MARINI/.test(c)) return 'rig';
  if (/^FM|FLOW/.test(c)) return 'meter';
  if (/^DPV|LOGG/.test(c)) return 'logger';
  if (/^ST5VC|VAGCELL/.test(c)) return 'cell';
  if (/^ST5/.test(c)) return 'silo';
  if (/^IC\d/.test(c)) return 'pump';
  return category === 'utrustning' ? 'logger' : 'box';
}

/** @returns {string} an <svg> element (decorative: aria-hidden), about 3:2 */
export function isoArt(modelCode, category, size = 64) {
  const shape = SHAPES[shapeFor(modelCode, category)];
  const boxes = shape.map(([x, y, z, w, d, h, c]) => box(x, y, z, w, d, h, COLORS[c])).sort((a, b) => a.order - b.order);
  // fit the drawing into the frame: measure it from the points, then centre it
  const pts = boxes.flatMap((b) => [...b.svg.matchAll(/(-?\d+\.\d+),(-?\d+\.\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]));
  const x0 = Math.min(...pts.map((p) => p[0])), x1 = Math.max(...pts.map((p) => p[0])), y0 = Math.min(...pts.map((p) => p[1])), y1 = Math.max(...pts.map((p) => p[1]));
  const pad = 0.6, w = x1 - x0 + pad * 2, h = y1 - y0 + pad * 2;
  const n = Math.max(24, Math.min(160, Math.round(Number(size) || 64)));
  return `<svg class="iso" xmlns="http://www.w3.org/2000/svg" viewBox="${(x0 - pad).toFixed(2)} ${(y0 - pad).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)}" width="${n}" height="${Math.round(n * h / w)}" aria-hidden="true" focusable="false">`
    + `<ellipse cx="${((x0 + x1) / 2).toFixed(2)}" cy="${(y1 - 0.2).toFixed(2)}" rx="${((x1 - x0) * 0.46).toFixed(2)}" ry="0.7" fill="#000" opacity=".16"/>${boxes.map((b) => b.svg).join('')}</svg>`;
}
