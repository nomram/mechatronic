// A small OpenStreetMap view (no map library): tiles from tile.openstreetmap.org, drag to move, wheel / buttons / double-click to zoom,
// click to place the pin (when editable), arrow keys and + / - from the keyboard. Nothing is requested until createMap() is called, which the
// page does only when the user asks for the map. Attribution is shown as OpenStreetMap's licence asks.
import { project, unproject, visibleTiles, clamp, MIN_ZOOM, MAX_ZOOM } from '../modules/geo.js';

const SE = { lat: 62.0, lng: 15.0, zoom: 4 };                     // Sweden, when nothing is known

export function createMap(el, { lat = null, lng = null, zoom = null, editable = false, onPick = () => {} } = {}) {
  let c = lat !== null && lng !== null ? { lat, lng } : { lat: SE.lat, lng: SE.lng };
  let z = zoom ?? (lat !== null ? 15 : SE.zoom);
  let pin = lat !== null && lng !== null ? { lat, lng } : null;
  el.classList.add('osm'); el.tabIndex = 0; el.setAttribute('role', 'application'); el.setAttribute('aria-label', 'Karta. Dra för att flytta, plus och minus för att zooma.' + (editable ? ' Klicka för att sätta nålen.' : ''));
  el.innerHTML = '<div class="osm-tiles"></div><div class="osm-pin hidden" aria-hidden="true"><svg viewBox="0 0 24 34" width="28" height="40"><path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 22 12 22s12-13 12-22C24 5.4 18.6 0 12 0z" fill="#d93025" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="12" r="4.5" fill="#fff"/></svg></div>'
    + '<div class="osm-ctl"><button type="button" data-z="1" aria-label="Zooma in">+</button><button type="button" data-z="-1" aria-label="Zooma ut">&minus;</button></div>'
    + '<div class="osm-attr"><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap-bidragsgivare</a></div>';
  const tiles = el.querySelector('.osm-tiles'); const pinEl = el.querySelector('.osm-pin');
  const size = () => ({ w: el.clientWidth || 300, h: el.clientHeight || 300 });
  const cache = new Map();                                        // url -> <img>, reused while panning

  function draw() {
    const { w, h } = size(); const want = visibleTiles(c.lat, c.lng, z, w, h); const keep = new Set();
    for (const t of want) {
      const key = `${t.url}@${Math.round(t.left)},${Math.round(t.top)}`; keep.add(key);
      let im = cache.get(key);
      if (!im) {
        im = new Image(); im.alt = ''; im.width = 256; im.height = 256; im.decoding = 'async'; im.draggable = false;
        im.referrerPolicy = 'origin';                                // OSM asks to know the site; only the origin is sent, never the page or the hash
        im.src = t.url; im.className = 'osm-tile'; tiles.appendChild(im); cache.set(key, im);
      }
      im.style.transform = `translate(${t.left}px, ${t.top}px)`;
    }
    for (const [k, im] of cache) if (!keep.has(k)) { im.remove(); cache.delete(k); }
    if (pin) {
      const p = project(pin.lat, pin.lng, z); const mid = project(c.lat, c.lng, z);
      pinEl.style.transform = `translate(${p.x - mid.x + w / 2 - 14}px, ${p.y - mid.y + h / 2 - 40}px)`; pinEl.classList.remove('hidden');
    } else pinEl.classList.add('hidden');
  }
  const move = (dx, dy) => { const m = project(c.lat, c.lng, z); c = unproject(m.x - dx, m.y - dy, z); c.lat = clamp(c.lat, -85, 85); draw(); };
  const zoomBy = (d, at) => {
    const nz = clamp(z + d, MIN_ZOOM, MAX_ZOOM); if (nz === z) return;
    if (at) { const { w, h } = size(); const m = project(c.lat, c.lng, z); const target = unproject(m.x + (at.x - w / 2), m.y + (at.y - h / 2), z); c = { lat: target.lat, lng: target.lng }; z = nz; const m2 = project(c.lat, c.lng, z); c = unproject(m2.x - (at.x - w / 2), m2.y - (at.y - h / 2), z); }
    else z = nz;
    draw();
  };
  const local = (e) => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  let drag = null;
  el.addEventListener('pointerdown', (e) => { if (e.target.closest('.osm-ctl, .osm-attr')) return; drag = { x: e.clientX, y: e.clientY, moved: false }; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', (e) => { if (!drag) return; const dx = e.clientX - drag.x; const dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; if (drag.moved) { move(dx, dy); drag.x = e.clientX; drag.y = e.clientY; } });
  el.addEventListener('pointerup', (e) => {
    const d = drag; drag = null; if (!d || d.moved || !editable) return;
    const { w, h } = size(); const m = project(c.lat, c.lng, z); const p = local(e); const at = unproject(m.x + (p.x - w / 2), m.y + (p.y - h / 2), z);
    pin = { lat: Math.round(at.lat * 1e6) / 1e6, lng: Math.round(at.lng * 1e6) / 1e6 }; draw(); onPick({ ...pin });
  });
  el.addEventListener('pointercancel', () => { drag = null; });
  el.addEventListener('wheel', (e) => { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1 : -1, local(e)); }, { passive: false });
  el.addEventListener('dblclick', (e) => { if (e.target.closest('.osm-ctl')) return; zoomBy(1, local(e)); });
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-z]'); if (b) zoomBy(Number(b.dataset.z)); });
  el.addEventListener('keydown', (e) => {
    const k = e.key; const step = 80;
    if (k === '+' || k === '=') zoomBy(1); else if (k === '-' || k === '_') zoomBy(-1);
    else if (k === 'ArrowLeft') move(step, 0); else if (k === 'ArrowRight') move(-step, 0); else if (k === 'ArrowUp') move(0, step); else if (k === 'ArrowDown') move(0, -step);
    else return;
    e.preventDefault();
  });
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => draw()) : null; if (ro) ro.observe(el);
  draw();

  return {
    setPin(la, lo, { center = true, zoomTo = null } = {}) { pin = la === null || lo === null ? null : { lat: la, lng: lo }; if (pin && center) { c = { ...pin }; if (zoomTo) z = clamp(zoomTo, MIN_ZOOM, MAX_ZOOM); } draw(); },
    getPin: () => (pin ? { ...pin } : null),
    destroy() { if (ro) ro.disconnect(); el.innerHTML = ''; cache.clear(); },
  };
}

/** One place name -> a point, through OpenStreetMap's Nominatim. Only called when the user presses the search button (1 request per press). */
export async function findPlace(query) {
  const q = String(query || '').trim().slice(0, 200); if (!q) return null;
  const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=sv&q=${encodeURIComponent(q)}`, { referrerPolicy: 'origin', headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('Kartsökningen misslyckades. Försök igen om en stund.');
  const rows = await res.json(); const r = Array.isArray(rows) ? rows[0] : null;
  if (!r) return null;
  const lat = Number(r.lat); const lng = Number(r.lon);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng, label: String(r.display_name || '').slice(0, 200) } : null;
}
