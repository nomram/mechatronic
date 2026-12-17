import test from 'node:test';
import assert from 'node:assert/strict';
import { project, unproject, tileUrl, visibleTiles, cleanPoint, osmLink, worldSize } from '../geo.js';

test('project and unproject are each other\'s inverse', () => {
  for (const [lat, lng, z] of [[59.3293, 18.0686, 12], [0, 0, 3], [-33.86, 151.2, 16], [67.85, 20.2, 8]]) {
    const p = project(lat, lng, z); const q = unproject(p.x, p.y, z);
    assert.ok(Math.abs(q.lat - lat) < 1e-6 && Math.abs(q.lng - lng) < 1e-6, `${lat},${lng}`);
  }
});
test('the equator and the meridian are the middle of the world', () => {
  const p = project(0, 0, 4); assert.equal(Math.round(p.x), worldSize(4) / 2); assert.equal(Math.round(p.y), worldSize(4) / 2);
});
test('tile addresses wrap east-west and stop at the poles', () => {
  assert.equal(tileUrl(3, 8, 2), 'https://tile.openstreetmap.org/3/0/2.png');
  assert.equal(tileUrl(3, -1, 2), 'https://tile.openstreetmap.org/3/7/2.png');
  assert.equal(tileUrl(3, 2, -1), null); assert.equal(tileUrl(3, 2, 8), null);
});
test('a view is covered by tiles that overlap it, only from the OSM tile server', () => {
  const t = visibleTiles(59.33, 18.07, 12, 600, 400);
  assert.ok(t.length >= 4 && t.length <= 12);
  for (const x of t) assert.match(x.url, /^https:\/\/tile\.openstreetmap\.org\/12\/\d+\/\d+\.png$/);
  assert.ok(t.some((x) => x.left <= 0) && t.some((x) => x.left + 256 >= 600));
});
test('cleanPoint accepts a point or nothing and refuses the rest', () => {
  assert.deepEqual(cleanPoint('', ''), { lat: null, lng: null });
  assert.deepEqual(cleanPoint(null, undefined), { lat: null, lng: null });
  assert.deepEqual(cleanPoint('59,3293', '18.0686'), { lat: 59.3293, lng: 18.0686 });
  assert.throws(() => cleanPoint(95, 10), /utanför/); assert.throws(() => cleanPoint(10, 181), /utanför/);
  assert.throws(() => cleanPoint('abc', 1), /giltig/); assert.throws(() => cleanPoint(59, ''), /giltig/);
});
test('the OpenStreetMap link carries the point', () => { assert.match(osmLink(59.3, 18.1), /mlat=59\.3&mlon=18\.1#map=16\/59\.3\/18\.1/); });
