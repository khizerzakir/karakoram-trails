// Shared helpers: DOM, escaping, geometry and trail statistics.

export const $ = id => document.getElementById(id);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fc = (features = []) => ({ type: 'FeatureCollection', features });
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const safeUrl = u => /^https:\/\//i.test(String(u || '')) ? String(u) : null;

const R = 6371.0088;
const rad = Math.PI / 180;

/** Great-circle distance in km between two [lon, lat] points. */
export function hav(a, b) {
  const dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function lineKm(coords) {
  let d = 0;
  for (let i = 1; i < coords.length; i++) d += hav(coords[i - 1], coords[i]);
  return d;
}

/** All line parts of a Feature geometry as arrays of coordinates. */
export function lineParts(g) {
  if (!g) return [];
  if (g.type === 'LineString') return [g.coordinates];
  if (g.type === 'MultiLineString') return g.coordinates;
  if (g.type === 'Polygon') return [g.coordinates[0]];
  if (g.type === 'GeometryCollection') return g.geometries.flatMap(lineParts);
  return [];
}

export function bboxOf(coords) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const c of coords) { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); }
  return b;
}

export const inBox = (c, b) => c[0] >= b[0] && c[0] <= b[2] && c[1] >= b[1] && c[1] <= b[3];

/** Resample a line so points are at most `stepKm` apart (for DEM profiles). */
export function densify(coords, stepKm = 0.05) {
  const out = [coords[0]];
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i], d = hav(a, b), n = Math.floor(d / stepKm);
    for (let k = 1; k <= n; k++) {
      const t = k / (n + 1);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    out.push(b);
  }
  return out;
}

/** Ramer–Douglas–Peucker simplification in degrees (approximate). */
export function simplify(coords, tol = 0.00002) {
  if (coords.length < 3) return coords;
  const keep = new Uint8Array(coords.length); keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop(); let max = 0, idx = -1;
    const [x1, y1] = coords[s], [x2, y2] = coords[e], dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy || 1e-18;
    for (let i = s + 1; i < e; i++) {
      const [x, y] = coords[i];
      const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / L));
      const d = (x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2;
      if (d > max) { max = d; idx = i; }
    }
    if (max > tol * tol && idx > 0) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
  }
  return coords.filter((_, i) => keep[i]);
}

/**
 * Statistics for a profile: array of [km, elevation_m].
 * Ascent/descent use a 5 m hysteresis to suppress GPS/DEM noise.
 */
export function profileStats(profile) {
  const z = profile.map(p => p[1]).filter(Number.isFinite);
  if (z.length < 2) return { gain: null, loss: null, min: null, max: null };
  let gain = 0, loss = 0, ref = z[0];
  for (const v of z) {
    if (v - ref >= 5) { gain += v - ref; ref = v; } else if (ref - v >= 5) { loss += ref - v; ref = v; }
  }
  return { gain: Math.round(gain), loss: Math.round(loss), min: Math.round(Math.min(...z)), max: Math.round(Math.max(...z)) };
}

/**
 * Walking-time estimate in hours (Naismith with Langmuir descent corrections),
 * plus an altitude penalty above 3,000 m. Returned as a typical moving time.
 */
export function walkHours(km, gain = 0, loss = 0, maxAlt = 0) {
  let h = km / 4.5 + gain / 550 + Math.max(0, loss) / 1800;
  if (maxAlt > 3000) h *= 1 + Math.min(0.5, (maxAlt - 3000) / 4000);
  return h;
}

export const fmtH = h => {
  if (!Number.isFinite(h)) return '–';
  if (h >= 20) return `${Math.round(h / 7)} days`;
  const m = Math.round(h * 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
};
export const fmtKm = k => !Number.isFinite(k) ? '–' : k < 1 ? `${Math.round(k * 1000)} m` : `${k.toFixed(k < 10 ? 2 : 1)} km`;
export const fmtDur = ms => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

export const SAC = { hiking: 1, mountain_hiking: 2, demanding_mountain_hiking: 3, alpine_hiking: 4, demanding_alpine_hiking: 5, difficult_alpine_hiking: 5 };

export function toast(msg, ms = 3500) {
  const t = $('toast'); if (!t) return;
  t.textContent = msg; t.hidden = false; clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

/** Save a text/Blob file. Uses the Web Share sheet on phones when asked (e.g. to send to Garmin Connect). */
export async function saveFile(name, data, type = 'application/octet-stream', share = false) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  if (share && navigator.canShare) {
    const file = new File([blob], name, { type });
    if (navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
