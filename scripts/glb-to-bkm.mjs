// Converts a .glb into the compact .bkm model format that js/viewer3d.js shows (no libraries).
//   node scripts/glb-to-bkm.mjs in.glb out.bkm [--max-error=0] [--gzip] [--keep-hidden]
// Format (little endian): "BKM2" | "BKM3", u32 headerLength, header JSON, then per draw:
//   x, y, z as 16-bit planes (low bytes, then high bytes), octahedral normal u and v (int8 planes), [BKM3, textured draws: u, v 16-bit planes],
//   triangle indices as 16-bit delta planes (low, then high).  BKM3 ends with the PNG textures, back to back (header.tex = [{l}] lengths).
// Header: { min, max, mats: [{c:[r,g,b] linear, m, r, a, cc, t?}], draws: [{n vertices, i indices, m material, uv?:[u0,u1,v0,v1]}], tex?: [{l}] }
// Positions are quantised over the model's bounding box. Meshes of one material are merged (at most 65535 vertices per draw).
// Textured materials are drawn "unlit" by the viewer (labels, screens, stickers). Everything is flattened with the node transforms.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export function readGlb(buf) {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB');
  let o = 12, json = null, bin = null;
  while (o < buf.length) {
    const len = buf.readUInt32LE(o), type = buf.readUInt32LE(o + 4);
    if (type === 0x4e4f534a) json = JSON.parse(buf.slice(o + 8, o + 8 + len).toString('utf8'));
    else if (type === 0x004e4942 && !bin) bin = buf.slice(o + 8, o + 8 + len);
    o += 8 + len;
  }
  return { json, bin };
}

const COMP = { 5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };
const NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

/** an accessor as a plain Float64Array (or ints for indices), with normalisation and strides handled */
function accessor(g, idx) {
  const a = g.json.accessors[idx]; const [T, sz] = COMP[a.componentType]; const nc = NCOMP[a.type];
  const out = new Float64Array(a.count * nc);
  if (a.bufferView === undefined) return out;                               // all zeros (sparse accessors are not used by exporters we care about)
  const bv = g.json.bufferViews[a.bufferView]; const base = (bv.byteOffset || 0) + (a.byteOffset || 0); const stride = bv.byteStride || nc * sz;
  const dv = new DataView(g.bin.buffer, g.bin.byteOffset, g.bin.byteLength);
  const get = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[a.componentType];
  const norm = a.normalized ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType] : 0;
  for (let i = 0; i < a.count; i++) for (let k = 0; k < nc; k++) {
    let v = dv[get](base + i * stride + k * sz, true);
    if (norm) v = Math.max(v / norm, -1);
    out[i * nc + k] = v;
  }
  return out;
}

const I4 = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mmul(a, b) { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; }
function trs(n) {
  if (n.matrix) return n.matrix.slice();
  const t = n.translation || [0, 0, 0], q = n.rotation || [0, 0, 0, 1], s = n.scale || [1, 1, 1];
  const [x, y, z, w] = q;
  const m = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0, 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0, 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0, 0, 0, 0, 1];
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] *= s[c];
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2];
  return m;
}
function det3(m) { return m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]); }
function normalMatrix(m) {                                                  // inverse transpose of the upper 3x3 (column-major in, row access out)
  const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, D = -(b * i - c * h), E = a * i - c * g, F = -(a * h - b * g), G = b * f - c * e, H = -(a * f - c * d), I = a * e - b * d;
  const det = a * A + b * B + c * C || 1;
  return [A / det, B / det, C / det, D / det, E / det, F / det, G / det, H / det, I / det];   // rows of cofactor / det = inverse transpose applied as n' = M * n
}

const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

export function convert(glbBuf, { keepHidden = false } = {}) {
  const g = readGlb(glbBuf); const j = g.json;
  const scene = j.scenes[j.scene || 0]; const flat = [];                    // { mesh, world }
  const walk = (ni, parent) => {
    const n = j.nodes[ni]; const w = mmul(parent, trs(n));
    if (n.mesh !== undefined) flat.push({ mesh: j.meshes[n.mesh], world: w, name: n.name || '' });
    for (const c of n.children || []) walk(c, w);
  };
  for (const r of scene.nodes) walk(r, I4());

  // materials -> {c, m, r, a, cc, t}
  const images = []; const imageOfTexture = (ti) => { const tex = j.textures[ti]; const src = tex.source; let k = images.indexOf(src); if (k < 0) { images.push(src); k = images.length - 1; } return k; };
  const mats = []; const matIndex = new Map();
  const materialFor = (mi) => {
    const key = mi === undefined ? -1 : mi; if (matIndex.has(key)) return matIndex.get(key);
    const m = mi === undefined ? {} : j.materials[mi]; const pbr = m.pbrMetallicRoughness || {}; const f = pbr.baseColorFactor || [1, 1, 1, 1];
    const out = { c: [f[0], f[1], f[2]].map((v) => +v.toFixed(4)), m: +(pbr.metallicFactor ?? 1).toFixed(3), r: +(pbr.roughnessFactor ?? 1).toFixed(3), a: m.alphaMode === 'BLEND' ? +f[3].toFixed(3) : 1, cc: m.extensions?.KHR_materials_clearcoat?.clearcoatFactor > 0.3 ? 1 : 0 };
    if (pbr.baseColorTexture && (pbr.baseColorTexture.texCoord || 0) === 0) { out.t = imageOfTexture(pbr.baseColorTexture.index); out.m = 0; out.r = 1; if (m.alphaMode !== 'BLEND' && m.alphaMode !== 'MASK') out.a = 0.999; else out.a = 0.999; }
    if (m.extensions?.KHR_materials_emissive_strength || (m.emissiveFactor && m.emissiveFactor.some((v) => v > 0.5) && !pbr.baseColorTexture)) out.e = 1;
    matIndex.set(key, mats.length); mats.push(out); return mats.length - 1;
  };

  // collect world-space geometry per material; vertices stay shared inside a primitive (the file is already indexed)
  const groups = new Map();                                                  // material -> { list: [draw] }
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  const MAXV = 65535;
  const newDraw = (grp, textured) => { const d = { P: [], N: [], U: [], I: [], nv: 0, uv: textured }; grp.list.push(d); return d; };
  const lastDraw = (grp, textured, need) => { const d = grp.list[grp.list.length - 1]; return d && d.uv === textured && d.nv + need <= MAXV ? d : newDraw(grp, textured); };
  for (const { mesh, world } of flat) {
    const nm = normalMatrix(world); const flip = det3(world) < 0;
    for (const p of mesh.primitives) {
      if ((p.mode ?? 4) !== 4) continue;
      const pos = accessor(g, p.attributes.POSITION); const cnt = pos.length / 3;
      const nor = p.attributes.NORMAL !== undefined ? accessor(g, p.attributes.NORMAL) : null;
      const uvs = p.attributes.TEXCOORD_0 !== undefined ? accessor(g, p.attributes.TEXCOORD_0) : null;
      const idx = p.indices !== undefined ? accessor(g, p.indices) : Array.from({ length: cnt }, (_, i) => i);
      const mi = materialFor(p.material);
      const textured = mats[mi].t !== undefined && !!uvs;
      let grp = groups.get(mi); if (!grp) groups.set(mi, grp = { list: [] });
      const wp = new Float64Array(cnt * 3), wn = new Float64Array(cnt * 3);
      for (let i = 0; i < cnt; i++) {
        const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
        const X = world[0] * x + world[4] * y + world[8] * z + world[12], Y = world[1] * x + world[5] * y + world[9] * z + world[13], Z = world[2] * x + world[6] * y + world[10] * z + world[14];
        wp[i * 3] = X; wp[i * 3 + 1] = Y; wp[i * 3 + 2] = Z;
        mn[0] = Math.min(mn[0], X); mn[1] = Math.min(mn[1], Y); mn[2] = Math.min(mn[2], Z); mx[0] = Math.max(mx[0], X); mx[1] = Math.max(mx[1], Y); mx[2] = Math.max(mx[2], Z);
        if (nor) {
          const nx = nor[i * 3], ny = nor[i * 3 + 1], nz = nor[i * 3 + 2];
          const a = nm[0] * nx + nm[3] * ny + nm[6] * nz, b = nm[1] * nx + nm[4] * ny + nm[7] * nz, c = nm[2] * nx + nm[5] * ny + nm[8] * nz;
          const l = Math.hypot(a, b, c) || 1; wn[i * 3] = a / l; wn[i * 3 + 1] = b / l; wn[i * 3 + 2] = c / l;
        }
      }
      const tri = [];                                                        // triangle list with winding fixed for mirrored nodes
      for (let t = 0; t + 2 < idx.length; t += 3) tri.push(idx[t], flip ? idx[t + 2] : idx[t + 1], flip ? idx[t + 1] : idx[t + 2]);
      const faceNormal = (i0, i1, i2) => { const ax = wp[i1 * 3] - wp[i0 * 3], ay = wp[i1 * 3 + 1] - wp[i0 * 3 + 1], az = wp[i1 * 3 + 2] - wp[i0 * 3 + 2], bx = wp[i2 * 3] - wp[i0 * 3], by = wp[i2 * 3 + 1] - wp[i0 * 3 + 1], bz = wp[i2 * 3 + 2] - wp[i0 * 3 + 2]; const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
      const pushVertex = (d, v, fn) => {
        d.P.push(wp[v * 3], wp[v * 3 + 1], wp[v * 3 + 2]);
        if (fn) d.N.push(fn[0], fn[1], fn[2]); else d.N.push(wn[v * 3], wn[v * 3 + 1], wn[v * 3 + 2]);
        if (textured) d.U.push(uvs[v * 2], uvs[v * 2 + 1]);
        return d.nv++;
      };
      if (nor && cnt <= MAXV) {                                              // common case: the whole primitive moves over as it is
        const d = lastDraw(grp, textured, cnt); const base = d.nv;
        for (let v = 0; v < cnt; v++) pushVertex(d, v, null);
        for (const v of tri) d.I.push(base + v);
      } else {                                                               // big or normal-less primitive: per triangle, vertices shared inside a chunk
        let d = null, remap = new Map();
        for (let t = 0; t + 2 < tri.length; t += 3) {
          if (!d || d.nv + 3 > MAXV) { d = newDraw(grp, textured); remap = new Map(); }
          const fn = nor ? null : faceNormal(tri[t], tri[t + 1], tri[t + 2]);
          for (let k = 0; k < 3; k++) {
            const v = tri[t + k]; let id = fn ? undefined : remap.get(v);
            if (id === undefined) { id = pushVertex(d, v, fn); if (!fn) remap.set(v, id); }
            d.I.push(id);
          }
        }
      }
    }
  }
  if (!isFinite(mn[0])) throw new Error('no triangles');
  return { groups, mats, mn, mx, images, glb: g };
}

export function pack(model, { gzip = true } = {}) {
  const { groups, mats, mn, mx, images, glb } = model;
  const span = [0, 1, 2].map((k) => (mx[k] - mn[k]) || 1e-9);
  const heads = []; const bodies = [];
  let textured = false;
  // re-chunk welded draws so none passes 65535 vertices (welding only ever lowers the count)
  for (const [mi, grp] of groups) {
    for (const raw of grp.list) {
      const w = raw;
      const n = w.P.length / 3; const ni = w.I.length;
      const q = (v, k) => Math.max(0, Math.min(65535, Math.round((v - mn[k]) / span[k] * 65535)));
      const body = Buffer.alloc(n * 6 + n * 2 + (raw.uv ? n * 4 : 0) + ni * 2);
      let o = 0;
      for (let k = 0; k < 3; k++) { for (let v = 0; v < n; v++) body[o + v] = q(w.P[v * 3 + k], k) & 255; for (let v = 0; v < n; v++) body[o + n + v] = q(w.P[v * 3 + k], k) >> 8; o += 2 * n; }
      for (let v = 0; v < n; v++) {                                          // octahedral normals
        let x = w.N[v * 3], y = w.N[v * 3 + 1], z = w.N[v * 3 + 2]; const l = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1; x /= l; y /= l;
        let u = x, vv = y;
        if (z < 0) { u = (1 - Math.abs(y)) * (x < 0 ? -1 : 1); vv = (1 - Math.abs(x)) * (y < 0 ? -1 : 1); }
        body.writeInt8(Math.round(Math.max(-1, Math.min(1, u)) * 127), o + v); body.writeInt8(Math.round(Math.max(-1, Math.min(1, vv)) * 127), o + n + v);
      }
      o += 2 * n;
      let uvRange;
      if (raw.uv) {
        textured = true;
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (let v = 0; v < n; v++) { u0 = Math.min(u0, w.U[v * 2]); u1 = Math.max(u1, w.U[v * 2]); v0 = Math.min(v0, w.U[v * 2 + 1]); v1 = Math.max(v1, w.U[v * 2 + 1]); }
        if (u1 - u0 < 1e-9) u1 = u0 + 1e-9; if (v1 - v0 < 1e-9) v1 = v0 + 1e-9;
        uvRange = [u0, u1, v0, v1].map((v) => +v.toFixed(6));
        for (const [k, lo, hi] of [[0, u0, u1], [1, v0, v1]]) {
          for (let v = 0; v < n; v++) { const qv = Math.max(0, Math.min(65535, Math.round((w.U[v * 2 + k] - lo) / (hi - lo) * 65535))); body[o + v] = qv & 255; body[o + n + v] = qv >> 8; }
          o += 2 * n;
        }
      }
      let acc = 0; for (let k = 0; k < ni; k++) { const dlt = (w.I[k] - acc) & 0xffff; body[o + k] = dlt & 255; body[o + ni + k] = dlt >> 8; acc = w.I[k]; }
      heads.push({ n, i: ni, m: mi, ...(uvRange ? { uv: uvRange } : {}) }); bodies.push(body);
    }
  }
  // textures: only those that are used by a draw
  const used = [...new Set(mats.filter((m) => m.t !== undefined).map((m) => m.t))];
  const blobs = used.map((imgIdx) => { const im = glb.json.images[imgIdx]; if (im.bufferView === undefined) throw new Error('external textures are not supported'); const bv = glb.json.bufferViews[im.bufferView]; return glb.bin.slice(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength); });
  const outMats = mats.map((m) => { const o = { c: m.c.map((v) => v), m: m.m, r: m.r, a: m.a, cc: m.cc }; if (m.t !== undefined && used.includes(m.t)) o.t = used.indexOf(m.t); return o; });
  const header = { min: mn.map((v) => +v.toFixed(5)), max: mx.map((v) => +v.toFixed(5)), mats: outMats, draws: heads, ...(textured || blobs.length ? { tex: blobs.map((b) => ({ l: b.length })) } : {}) };
  let hj = Buffer.from(JSON.stringify(header)); while (hj.length % 4) hj = Buffer.concat([hj, Buffer.from(' ')]);
  const pre = Buffer.alloc(8); pre.write(blobs.length ? 'BKM3' : 'BKM2', 0, 'latin1'); pre.writeUInt32LE(hj.length, 4);
  const all = Buffer.concat([pre, hj, ...bodies, ...(blobs.length ? blobs : [])]);
  return gzip ? zlib.gzipSync(all, { level: 9 }) : all;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , inp, out, ...flags] = process.argv;
  if (!inp || !out) { console.error('usage: node scripts/glb-to-bkm.mjs in.glb out.bkm [--no-gzip]'); process.exit(1); }
  const m = convert(fs.readFileSync(inp));
  const buf = pack(m, { gzip: !flags.includes('--no-gzip') });
  fs.writeFileSync(out, buf);
  let tri = 0; for (const g of m.groups.values()) for (const d of g.list) tri += d.I.length / 3;
  console.log(`${out}: ${buf.length} bytes, ${tri} triangles, ${m.mats.length} materials, box ${m.mn.map((v) => v.toFixed(2))} .. ${m.mx.map((v) => v.toFixed(2))}`);
}
