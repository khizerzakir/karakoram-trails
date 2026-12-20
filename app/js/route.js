// Computes a track for a catalogue trail by routing between its trailhead and destination over the
// OpenStreetMap footpath / jeep-track network (Dijkstra). OSM ways that share a node share exact
// coordinates in Overpass output, which is what joins the network together.

import { hav, lineKm } from './util.js';

const COST = { path: 1, footway: 1, bridleway: 1, track: 1.05, steps: 1.3 };

export function buildGraph(features, box) {
  const ids = new Map(), coords = [], adj = [];
  const node = c => {
    const k = c[0].toFixed(7) + ',' + c[1].toFixed(7);
    let i = ids.get(k);
    if (i === undefined) { i = coords.length; ids.set(k, i); coords.push([c[0], c[1]]); adj.push([]); }
    return i;
  };
  for (const f of features) {
    if (f.geometry?.type !== 'LineString') continue;
    const c = f.geometry.coordinates;
    if (box && !c.some(p => p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3])) continue;
    const w = COST[f.properties?.highway] || 1.1;
    let prev = node(c[0]);
    for (let i = 1; i < c.length; i++) {
      const cur = node(c[i]);
      if (cur !== prev) { const d = hav(coords[prev], coords[cur]) * w; adj[prev].push([cur, d]); adj[cur].push([prev, d]); }
      prev = cur;
    }
  }
  return { coords, adj };
}

export function nearestNode(g, p) {
  let best = -1, bd = Infinity;
  for (let i = 0; i < g.coords.length; i++) {
    const c = g.coords[i], dx = (c[0] - p[0]) * Math.cos(p[1] * Math.PI / 180), dy = c[1] - p[1], d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = i; }
  }
  return best < 0 ? null : { i: best, km: hav(g.coords[best], p) };
}

/** Shortest path between node indexes; returns coordinates or null. */
export function shortest(g, s, t) {
  const n = g.coords.length, dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
  const heap = [[0, s]]; dist[s] = 0;
  const push = x => { heap.push(x); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  while (heap.length) {
    const [d, u] = pop();
    if (u === t) break;
    if (d > dist[u]) continue;
    for (const [v, w] of g.adj[u]) if (d + w < dist[v]) { dist[v] = d + w; prev[v] = u; push([dist[v], v]); }
  }
  if (!Number.isFinite(dist[t])) return null;
  const out = []; for (let u = t; u !== -1; u = prev[u]) out.push(g.coords[u]);
  return out.reverse();
}

/**
 * Route a trail from trailhead to destination over OSM paths.
 * Returns { feature } on success or { reason } explaining why no track could be drawn.
 */
export function routeTrail(trail, pathFeatures, { snapStartKm = 2, snapEndKm = 3 } = {}) {
  const a = trail.trailhead, b = trail.dest;
  if (!b || hav(a, b) < 0.15) return { reason: 'short walk with no separate destination' };
  const m = 0.04;
  const box = [Math.min(a[0], b[0]) - m, Math.min(a[1], b[1]) - m, Math.max(a[0], b[0]) + m, Math.max(a[1], b[1]) + m];
  const g = buildGraph(pathFeatures, box);
  if (g.coords.length < 2) return { reason: 'no OpenStreetMap paths mapped here yet' };
  const s = nearestNode(g, a), t = nearestNode(g, b);
  if (s.km > snapStartKm) return { reason: `the nearest mapped path is ${s.km.toFixed(1)} km from the trailhead` };
  if (t.km > snapEndKm) return { reason: `the nearest mapped path is ${t.km.toFixed(1)} km from the destination` };
  const line = shortest(g, s.i, t.i);
  if (!line || line.length < 2) return { reason: 'the mapped paths here are not connected between start and destination' };
  const km = lineKm(line);
  if (km > Math.max(3 * hav(a, b) + 2, (trail.km || 0) * 1.6 + 3)) return { reason: 'the only connected path is a long detour, probably not the trekking route' };
  return { feature: { type: 'Feature', geometry: { type: 'LineString', coordinates: line },
    properties: { name: trail.name, computed: true, source: 'Computed along OpenStreetMap paths', snapStartKm: +s.km.toFixed(2), snapEndKm: +t.km.toFixed(2) } } };
}

/** Bounding box (W,S,E,N) that routing needs data for. */
export function routeBox(trail, m = 0.04) {
  const a = trail.trailhead, b = trail.dest || a;
  return [Math.min(a[0], b[0]) - m, Math.min(a[1], b[1]) - m, Math.max(a[0], b[0]) + m, Math.max(a[1], b[1]) + m];
}
