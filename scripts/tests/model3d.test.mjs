// Run: node --test "scripts/tests/*.test.mjs"   - the 3D models: the GLB -> BKM converter, the files the app points at, and the viewer's own parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { convert, pack } from '../glb-to-bkm.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => fs.readFileSync(root + p, 'utf8');

/** a tiny GLB: one red quad (indexed, with normals) on a node that is moved 1 m along x and scaled 2, plus a mirrored triangle */
function glb() {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  const nor = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const parts = [Buffer.from(pos.buffer), Buffer.from(nor.buffer), Buffer.from(idx.buffer)];
  const bin = Buffer.concat(parts.map((p) => Buffer.concat([p, Buffer.alloc((4 - (p.length % 4)) % 4)])));
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [{ mesh: 0, translation: [1, 0, 0], scale: [2, 2, 2] }, { mesh: 0, scale: [-1, 1, 1] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.8, 0.1, 0.1, 1], metallicFactor: 0.2, roughnessFactor: 0.6 } }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }, { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' }, { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 48 }, { buffer: 0, byteOffset: 48, byteLength: 48 }, { buffer: 0, byteOffset: 96, byteLength: 12 }],
    buffers: [{ byteLength: bin.length }],
  };
  let js = Buffer.from(JSON.stringify(json)); while (js.length % 4) js = Buffer.concat([js, Buffer.from(' ')]);
  const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const c1 = Buffer.alloc(8); c1.writeUInt32LE(js.length, 0); c1.writeUInt32LE(0x4e4f534a, 4);
  const c2 = Buffer.alloc(8); c2.writeUInt32LE(bin.length, 0); c2.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, c1, js, c2, bin]);
}

/** reads a BKM2 the way the viewer does (byte planes), returns header + draws */
function parseBkm(buf) {
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  assert.match(buf.toString('latin1', 0, 4), /^BKM[23]$/);
  const hl = buf.readUInt32LE(4); const head = JSON.parse(buf.toString('utf8', 8, 8 + hl)); let o = 8 + hl;
  const plane16 = (n) => { const out = new Uint16Array(n); for (let k = 0; k < n; k++) out[k] = buf[o + k] | (buf[o + n + k] << 8); o += 2 * n; return out; };
  const draws = head.draws.map((d) => {
    const X = plane16(d.n), Y = plane16(d.n), Z = plane16(d.n); o += 2 * d.n;                 // normals are skipped here
    if (d.uv) o += 4 * d.n;                                                                      // BKM3: texture coordinates, two 16-bit planes
    const D = plane16(d.i); const ix = []; let acc = 0; for (const x of D) { acc = (acc + x) & 0xffff; ix.push(acc); }
    return { X, Y, Z, ix };
  });
  const tex = (head.tex || []).map((t) => { const png = buf.subarray(o, o + t.l); o += t.l; return png; });
  for (const p of tex) assert.equal(p.toString('latin1', 1, 4), 'PNG', 'textures are PNG');
  assert.equal(o, buf.length, 'the file has exactly the planes and textures the header describes');
  return { head, draws };
}

test('GLB -> BKM2: node transforms are baked in, the box is exact, indices survive the delta coding', () => {
  const m = convert(glb());
  const out = parseBkm(pack(m, { gzip: true }));
  assert.deepEqual(out.head.min, [-1, 0, 0]);               // the mirrored triangle reaches x = -1
  assert.deepEqual(out.head.max, [3, 2, 0]);                // the scaled quad reaches x = 1 + 2
  assert.equal(out.head.mats.length, 1);
  assert.deepEqual(out.head.mats[0].c, [0.8, 0.1, 0.1]);
  assert.equal(out.head.mats[0].a, 1);
  const tri = out.head.draws.reduce((s, d) => s + d.i / 3, 0); assert.equal(tri, 4);   // two quads' worth of triangles, one per node
  const d = out.draws[0];
  const x = (q) => out.head.min[0] + q / 65535 * (out.head.max[0] - out.head.min[0]);
  const verts = [...d.X].map((q) => +x(q).toFixed(3));
  assert.ok(verts.includes(1) && verts.includes(3), 'the quad of the first node sits at x 1..3');
  assert.ok(verts.includes(-1), 'the mirrored node sits at x -1..0');
  assert.ok(d.ix.every((i) => i < d.X.length));
});

test('a mirrored node keeps its faces facing outwards (the winding is flipped)', () => {
  const m = convert(glb()); const draws = [...m.groups.values()].flatMap((g) => g.list);
  // the signed area of every triangle in the xy-plane must be positive for normals that point to +z
  for (const d of draws) for (let t = 0; t < d.I.length; t += 3) {
    const [a, b, c] = [d.I[t], d.I[t + 1], d.I[t + 2]].map((i) => [d.P[i * 3], d.P[i * 3 + 1]]);
    assert.ok((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0);
  }
});

test('the models the app points at exist, are valid and small enough to be fetched on request', () => {
  const src = read('js/model3d.js');
  const files = [...src.matchAll(/'(models\/[a-z0-9-]+\.bkm)'/g)].map((x) => x[1]);
  assert.ok(files.length >= 5);
  for (const f of files) {
    assert.ok(fs.existsSync(root + f), f + ' missing');
    const out = parseBkm(fs.readFileSync(root + f));
    assert.ok(out.head.draws.length > 0 && out.head.draws.every((d) => d.n <= 65535), f);
    assert.ok(fs.statSync(root + f).size < 12 * 1024 * 1024, f + ' is too big for a phone');
  }
  const posters = [...src.matchAll(/still\('([A-Za-z0-9-]+)'\)/g)].map((x) => x[1]);
  for (const p of posters) for (const t of ['l', 'd']) assert.ok(fs.existsSync(`${root}img/models/3d/${p}-${t}.webp`), `${p}-${t}.webp`);
});

test('every model has its light and dark still, and the pages that show them are cached for offline use', () => {
  const sw = read('sw.js');
  for (const f of ['js/model3d.js', 'js/viewer3d.js']) assert.ok(sw.includes(`'${f}'`), f + ' is not in the service worker list');
  assert.match(sw, /includes\('\/models\/'\)\) return/);       // big models are never put in the service worker cache
  const css = read('css/app.css');
  assert.match(css, /\.m3d-dk \{ display: none; \}/);
  assert.match(css, /:root\[data-theme="dark"\] \.m3d-lt \{ display: none; \}/);
});

test('the 3D viewer: only the page and the models it needs are allowed by the policy, the background follows the theme', () => {
  const csp = read('index.html').match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /connect-src [^;]*https:\/\/nomram\.github\.io/);
  assert.doesNotMatch(csp, /script-src [^;]*nomram/);          // no script from the other site, only the model file
  const v = read('js/viewer3d.js');
  assert.match(v, /bgFn/); assert.match(v, /MutationObserver/); assert.match(v, /prefers-color-scheme/);
  assert.match(v, /BKM3/); assert.doesNotMatch(v, /document\.querySelectorAll\("\.m3d"\)/);      // nothing is picked up by itself: the page mounts it
  assert.doesNotMatch(v, /https?:\/\//);                        // the viewer itself talks to nobody
});

test('the models folder is part of the published site (the deploy only ships listed folders)', () => {
  assert.match(read('scripts/build-site.mjs'), /export const INCLUDE = \[[^\]]*'models'/);
});
