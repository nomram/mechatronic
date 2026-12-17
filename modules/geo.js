// Map maths for the OpenStreetMap view (Web Mercator, 256 px tiles) and the validation of a typed place. No DOM, no network.
export const TILE = 256;
export const MIN_ZOOM = 2;
export const MAX_ZOOM = 18;
const MAX_LAT = 85.0511287798;                                    // the edge of the Mercator map

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const worldSize = (z) => TILE * 2 ** z;

/** lat/lng -> pixel in the whole world at zoom z */
export function project(lat, lng, z) {
  const s = worldSize(z); const la = clamp(lat, -MAX_LAT, MAX_LAT) * Math.PI / 180;
  return { x: ((lng + 180) / 360) * s, y: ((1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2) * s };
}
/** pixel in the whole world at zoom z -> lat/lng */
export function unproject(x, y, z) {
  const s = worldSize(z); const n = Math.PI - (2 * Math.PI * y) / s;
  return { lat: (180 / Math.PI) * Math.atan(Math.sinh(n)), lng: (x / s) * 360 - 180 };
}
/** the address of one tile; x wraps around the world, y outside the map has no tile (null) */
export function tileUrl(z, x, y) {
  const n = 2 ** z; if (y < 0 || y >= n) return null;
  return `https://tile.openstreetmap.org/${z}/${((x % n) + n) % n}/${y}.png`;
}
/** which tiles cover a view of w x h pixels centred on (lat,lng) at zoom z, with the pixel offset of each inside the view */
export function visibleTiles(lat, lng, z, w, h) {
  const c = project(lat, lng, z); const left = c.x - w / 2; const top = c.y - h / 2;
  const x0 = Math.floor(left / TILE); const x1 = Math.floor((left + w) / TILE); const y0 = Math.floor(top / TILE); const y1 = Math.floor((top + h) / TILE);
  const out = [];
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) { const url = tileUrl(z, tx, ty); if (url) out.push({ url, left: tx * TILE - left, top: ty * TILE - top }); }
  return out;
}

/** Latitude and longitude typed or picked: numbers inside the globe, or both empty. Returns { lat, lng } (null, null for "no point") or throws a Swedish message. */
export function cleanPoint(lat, lng) {
  const empty = (v) => v === null || v === undefined || v === '';
  if (empty(lat) && empty(lng)) return { lat: null, lng: null };
  if (empty(lat) || empty(lng)) throw new Error('Platsen på kartan är inte giltig.');
  const la = Number(String(lat).replace(',', '.')); const lo = Number(String(lng).replace(',', '.'));
  if (!Number.isFinite(la) || !Number.isFinite(lo)) throw new Error('Platsen på kartan är inte giltig.');
  if (la < -90 || la > 90 || lo < -180 || lo > 180) throw new Error('Platsen på kartan ligger utanför jorden.');
  return { lat: Math.round(la * 1e6) / 1e6, lng: Math.round(lo * 1e6) / 1e6 };
}

/** A link that opens the point in OpenStreetMap itself (for a bigger map or directions). */
export const osmLink = (lat, lng, z = 16) => `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=${z}/${lat}/${lng}`;
