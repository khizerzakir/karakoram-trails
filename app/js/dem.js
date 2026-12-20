// Elevation sampling from open Terrarium DEM tiles (Mapzen / AWS Open Data).
// Gives every trail — OSM lines, drawn routes, phone recordings — a consistent profile,
// independent of noisy GPS altitude.

import { DEM } from './config.js';
import { densify, hav } from './util.js';

const cache = new Map();
const Z = DEM.sampleZoom;

function tileXY(lon, lat, z) {
  const n = 2 ** z, x = (lon + 180) / 360 * n;
  const y = (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * n;
  return [x, y];
}

function loadTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!cache.has(key)) {
    const url = DEM.tiles[0].replace('{z}', z).replace('{x}', x).replace('{y}', y);
    cache.set(key, fetch(url).then(r => { if (!r.ok) throw Error('DEM ' + r.status); return r.blob(); })
      .then(b => createImageBitmap(b))
      .then(img => {
        const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
        const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, 256, 256).data;
      })
      .catch(e => { cache.delete(key); throw e; }));
  }
  return cache.get(key);
}

/** Elevation in metres at [lon, lat], or NaN if the tile is unavailable. */
export async function elevation(c) {
  const [fx, fy] = tileXY(c[0], c[1], Z), x = Math.floor(fx), y = Math.floor(fy);
  try {
    const d = await loadTile(Z, x, y);
    const px = Math.min(255, Math.floor((fx - x) * 256)), py = Math.min(255, Math.floor((fy - y) * 256)), i = (py * 256 + px) * 4;
    return d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768;
  } catch { return NaN; }
}

/** Profile for one or more line parts: returns [[km, elev, lon, lat], ...]. */
export async function profileFor(parts, maxPoints = 600) {
  const pts = [];
  let km = 0;
  for (const part of parts) {
    if (part.length < 2) continue;
    const total = part.reduce((s, c, i) => i ? s + hav(part[i - 1], c) : 0, 0);
    const dense = densify(part, Math.max(0.03, total / maxPoints));
    dense.forEach((c, i) => { if (i) km += hav(dense[i - 1], c); pts.push([km, c]); });
  }
  const z = await Promise.all(pts.map(p => elevation(p[1])));
  return pts.map((p, i) => [p[0], z[i], p[1][0], p[1][1]]);
}
