// Makes a lighter copy of a PDF: the big pictures are scaled down and re-compressed as JPEG, everything else is kept as it is.
// Build-time tool (needs `npm i --no-save pdf-lib sharp`); the viewer offers the original ("HQ") next to the light copy.
// Only pictures we understand are touched (8 bit gray / RGB / CMYK / ICC, flate or JPEG, no colour-key mask, no Decode array, not
// bilevel, not Indexed); anything else is left alone, so a document never comes out broken - it just stays a little heavier.
import zlib from 'node:zlib';

export async function makeLite(bytes, { maxSide = 1500, quality = 62, minPixels = 30_000, log = () => {} } = {}) {
  const { PDFDocument, PDFName, PDFRawStream, PDFNumber, PDFArray, PDFRef } = await import('pdf-lib');
  const sharp = (await import('sharp')).default;
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: false });
  const ctx = doc.context;
  const n = (name) => PDFName.of(name);
  const get = (d, k) => { const v = d.get(n(k)); return v instanceof PDFRef ? ctx.lookup(v) : v; };
  const num = (v) => (v instanceof PDFNumber ? v.asNumber() : undefined);
  const filters = (d) => { const f = get(d, 'Filter'); if (!f) return []; if (f instanceof PDFArray) return f.asArray().map((x) => String(ctx.lookup(x))); return [String(f)]; };

  // channels of the colour space, or 0 when we do not handle it
  function channels(d) {
    const cs = get(d, 'ColorSpace'); if (!cs) return 0;
    const s = String(cs);
    if (s === '/DeviceGray') return 1; if (s === '/DeviceRGB') return 3; if (s === '/DeviceCMYK') return 4;
    if (cs instanceof PDFArray) {
      const a = cs.asArray(); const kind = String(ctx.lookup(a[0]));
      if (kind === '/ICCBased') { const prof = ctx.lookup(a[1]); const N = prof && prof.dict ? num(prof.dict.get(n('N'))) : 0; return [1, 3, 4].includes(N) ? N : 0; }
      if (kind === '/CalRGB') return 3; if (kind === '/CalGray') return 1;
    }
    return 0;
  }

  function unpredict(raw, d) {
    const parms = get(d, 'DecodeParms'); const p = parms && (parms instanceof PDFArray ? ctx.lookup(parms.asArray()[0]) : parms);
    const pred = p && p.get ? num(p.get(n('Predictor'))) || 1 : 1;
    if (pred < 10) return raw;
    const colors = num(p.get(n('Colors'))) || 1; const bpc = num(p.get(n('BitsPerComponent'))) || 8; const cols = num(p.get(n('Columns'))) || 1;
    const bpp = Math.max(1, Math.ceil((colors * bpc) / 8)); const rowLen = Math.ceil((colors * bpc * cols) / 8);
    const rows = Math.floor(raw.length / (rowLen + 1)); const out = Buffer.alloc(rows * rowLen);
    for (let r = 0; r < rows; r++) {
      const ft = raw[r * (rowLen + 1)]; const src = r * (rowLen + 1) + 1; const dst = r * rowLen;
      for (let i = 0; i < rowLen; i++) {
        const x = raw[src + i]; const a = i >= bpp ? out[dst + i - bpp] : 0; const b = r ? out[dst - rowLen + i] : 0; const c = r && i >= bpp ? out[dst - rowLen + i - bpp] : 0;
        let v;
        if (ft === 0) v = x; else if (ft === 1) v = x + a; else if (ft === 2) v = x + b; else if (ft === 3) v = x + ((a + b) >> 1);
        else { const pa = Math.abs(b - c); const pb = Math.abs(a - c); const pc = Math.abs(a + b - 2 * c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
        out[dst + i] = v & 255;
      }
    }
    return out;
  }

  let seen = 0; let changed = 0; let before = 0; let after = 0; const skipped = {};
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict; if (String(d.get(n('Subtype'))) !== '/Image') continue;
    seen++;
    const w = num(get(d, 'Width')); const h = num(get(d, 'Height')); const len = obj.contents.length;
    if (!w || !h || w * h < minPixels) { skip('small'); continue; }
    if (get(d, 'ImageMask') && String(get(d, 'ImageMask')) === 'true') { skip('mask'); continue; }
    if (d.get(n('Mask')) || d.get(n('Decode'))) { skip('mask/decode'); continue; }
    if ((num(get(d, 'BitsPerComponent')) || 8) !== 8) { skip('bits'); continue; }
    const ch = channels(d); if (!ch) { skip('colour space'); continue; }
    const f = filters(d); let pipeline = null;
    try {
      let img;
      if (f.length === 1 && f[0] === '/DCTDecode') img = sharp(Buffer.from(obj.contents), { failOn: 'none' });
      else if (f.length === 1 && f[0] === '/FlateDecode') {
        const px = unpredict(zlib.inflateSync(Buffer.from(obj.contents)), d);
        if (px.length < w * h * ch) { skip('short data'); continue; }
        img = sharp(px.subarray(0, w * h * ch), { raw: { width: w, height: h, channels: ch } });
        if (ch === 4) img = img.toColourspace('srgb');
      } else { skip('filter ' + f.join('+')); continue; }
      const scale = Math.min(1, maxSide / Math.max(w, h));
      const tw = Math.max(1, Math.round(w * scale)); const th = Math.max(1, Math.round(h * scale));
      pipeline = img.resize(tw, th, { fit: 'fill', kernel: 'lanczos3' }).toColourspace(ch === 1 ? 'b-w' : 'srgb').jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:2:0' });
      const buf = await pipeline.toBuffer();
      if (buf.length > len * 0.85) { skip('not smaller'); continue; }
      const out = ch === 1 ? 1 : 3;
      const nd = ctx.obj({ Type: 'XObject', Subtype: 'Image', Width: tw, Height: th, ColorSpace: out === 1 ? 'DeviceGray' : 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' });
      const sm = d.get(n('SMask')); if (sm) nd.set(n('SMask'), sm);
      ctx.assign(ref, PDFRawStream.of(nd, new Uint8Array(buf)));
      changed++; before += len; after += buf.length;
    } catch (e) { skip('error ' + String(e.message).slice(0, 40)); }
  }
  // metadata streams (XMP) are not shown to anyone; plain Flate streams (page contents, forms) are packed again at the highest level
  let xmp = 0; let packed = 0; let packedSaved = 0;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict; const sub = String(d.get(n('Subtype')));
    if (sub === '/XML' && String(d.get(n('Type'))) === '/Metadata') { ctx.assign(ref, PDFRawStream.of(ctx.obj({}), new Uint8Array(0))); xmp++; continue; }
    if (sub === '/Image' || obj.contents.length < 4096) continue;
    const f = filters(d); if (f.length !== 1 || f[0] !== '/FlateDecode' || d.get(n('DecodeParms'))) continue;
    try { const re = zlib.deflateSync(zlib.inflateSync(Buffer.from(obj.contents)), { level: 9 }); if (re.length < obj.contents.length * 0.97) { packedSaved += obj.contents.length - re.length; d.set(n('Length'), ctx.obj(re.length)); ctx.assign(ref, PDFRawStream.of(d, new Uint8Array(re))); packed++; } } catch { /* leave it */ }
  }
  log(`metadata streams emptied: ${xmp}; streams packed again: ${packed} (-${Math.round(packedSaved / 1024)} KB)`);
  log(`pictures: ${seen}, re-compressed: ${changed} (${Math.round(before / 1024)} KB -> ${Math.round(after / 1024)} KB), left alone: ${JSON.stringify(skipped)}`);
  const out = await doc.save({ useObjectStreams: true, addDefaultPage: false });
  return { bytes: out, pictures: seen, changed, skipped };
}
