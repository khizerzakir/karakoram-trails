// Live open-data loaders: the bundled catalogue, OpenStreetMap (Overpass), Wikidata,
// Wikipedia and Open-Meteo. Every result is limited to Gilgit-Baltistan and cached on the
// device so previously loaded areas keep working offline.

import { REGION, ENDPOINTS, SOURCES } from './config.js';
import { kv, prefs } from './store.js';
import { fc } from './util.js';

const DAY = 864e5;

async function cached(key, maxAge, fn) {
  try { const hit = await kv.get(key); if (hit && Date.now() - hit.t < maxAge) return { ...hit.v, fromCache: true }; } catch { /* no IDB */ }
  try {
    const v = await fn();
    kv.set(key, { t: Date.now(), v }).catch(() => {});
    return v;
  } catch (e) {
    const stale = await kv.get(key).catch(() => null);
    if (stale) return { ...stale.v, fromCache: true, stale: true };
    throw e;
  }
}

// ---------- Catalogue and GeoJSON sources ----------
export async function loadCatalogue() {
  const r = await fetch('data/trails.json');
  if (!r.ok) throw Error('Catalogue missing');
  return r.json();
}

export function allSources() {
  const custom = prefs.get('customSources', []);
  const state = prefs.get('sourceState', {});
  return [...SOURCES, ...custom.map(s => ({ ...s, kind: 'geojson', custom: true }))].map(s => ({ ...s, on: state[s.id] ?? s.on }));
}
export function setSourceOn(id, on) { const s = prefs.get('sourceState', {}); s[id] = on; prefs.set('sourceState', s); }
export function addCustomSource(src) { const list = prefs.get('customSources', []); list.push(src); prefs.set('customSources', list); }
export function removeCustomSource(id) { prefs.set('customSources', prefs.get('customSources', []).filter(s => s.id !== id)); }

export async function loadGeoJSONSource(src) {
  return cached('src:' + src.id, src.custom ? DAY : 6 * 3600e3, async () => {
    const r = await fetch(src.url, { cache: 'no-cache' });
    if (!r.ok) throw Error(`${src.name}: HTTP ${r.status}`);
    const gj = await r.json();
    const feats = (gj.type === 'FeatureCollection' ? gj.features : [gj]).filter(f => f?.geometry && withinRegion(f.geometry));
    return fc(feats.map(f => ({ ...f, properties: { ...f.properties, source: src.name, sourceId: src.id } })));
  });
}

function withinRegion(g) {
  const [W, S, E, N] = REGION.bbox;
  const first = g.type === 'Point' ? g.coordinates : g.type === 'LineString' ? g.coordinates[0] : g.type === 'MultiLineString' || g.type === 'Polygon' ? g.coordinates[0][0] : null;
  return first && first[0] >= W && first[0] <= E && first[1] >= S && first[1] <= N;
}

// ---------- OpenStreetMap via Overpass ----------
// The map is split into fixed 0.1° cells. Each cell is fetched once, cached on the device for a
// week, and reused, so panning around only downloads new ground.

export const CELL = 0.1;
const inflight = new Map();

async function overpass(query) {
  let lastErr;
  for (const url of ENDPOINTS.overpass) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }) });
        if (r.status === 429 || r.status === 504) { lastErr = Error('OpenStreetMap server is busy'); await new Promise(res => setTimeout(res, 1500 * (attempt + 1))); continue; }
        if (!r.ok) throw Error('OpenStreetMap HTTP ' + r.status);
        const j = await r.json();
        if (j.remark && /runtime error|timed out|out of memory/i.test(j.remark)) throw Error('OpenStreetMap query timed out');
        return j;
      } catch (e) { lastErr = e; break; }
    }
  }
  throw lastErr;
}

/** Intersect a [W,S,E,N] view with the region box; null if outside. */
export function clipToRegion(b) {
  const [W, S, E, N] = REGION.bbox;
  const c = [Math.max(b[0], W), Math.max(b[1], S), Math.min(b[2], E), Math.min(b[3], N)];
  return c[0] < c[2] && c[1] < c[3] ? c : null;
}

/**
 * Cells covering what the walker is looking at, nearest to the centre first.
 * Uses the un-tilted footprint, because a tilted 3D view reaches to the horizon.
 */
export function cellsAround([lon, lat], zoom, widthPx, heightPx, max = 9) {
  const degPerPx = 360 / (512 * 2 ** zoom);
  const hw = Math.min(0.35, widthPx / 2 * degPerPx), hh = Math.min(0.3, heightPx / 2 * degPerPx * Math.cos(lat * Math.PI / 180));
  const box = clipToRegion([lon - hw, lat - hh, lon + hw, lat + hh]);
  if (!box) return [];
  const out = [];
  for (let x = Math.floor(box[0] / CELL); x * CELL < box[2]; x++)
    for (let y = Math.floor(box[1] / CELL); y * CELL < box[3]; y++)
      out.push({ key: `${x}:${y}`, bbox: [x * CELL, y * CELL, (x + 1) * CELL, (y + 1) * CELL], d: Math.hypot((x + 0.5) * CELL - lon, (y + 0.5) * CELL - lat) });
  return out.sort((a, b) => a.d - b.d).slice(0, max);
}

/** Cells covering a [W,S,E,N] box, up to `max`. */
export function cellsInBox(b, max = 40) {
  const box = clipToRegion(b); if (!box) return [];
  const out = [];
  for (let x = Math.floor(box[0] / CELL); x * CELL < box[2]; x++)
    for (let y = Math.floor(box[1] / CELL); y * CELL < box[3]; y++)
      out.push({ key: `${x}:${y}`, bbox: [x * CELL, y * CELL, (x + 1) * CELL, (y + 1) * CELL] });
  return out.slice(0, max);
}

/** OSM trail data for one cell: { paths, routes, points, glaciers } FeatureCollections. */
export function loadOSMCell(cell) {
  if (inflight.has(cell.key)) return inflight.get(cell.key);
  const [W, S, E, N] = cell.bbox.map(v => +v.toFixed(4));
  const box = `${S},${W},${N},${E}`;
  const q = `[out:json][timeout:60];
(
 way[highway~"^(path|footway|bridleway|track|steps)$"](${box});
 relation[route~"^(hiking|foot|mtb)$"](${box});
 nwr[tourism~"^(alpine_hut|wilderness_hut|camp_site)$"](${box});
 node[natural~"^(peak|saddle|spring)$"](${box});
 node[mountain_pass=yes](${box});
 node[amenity=drinking_water](${box});
 way[natural=glacier](${box});
 relation[natural=glacier](${box});
 nwr[sport=climbing](${box});
);
out geom;`;
  const p = cached('osmcell:' + cell.key, 7 * DAY, async () => toLayers(await overpass(q))).finally(() => inflight.delete(cell.key));
  inflight.set(cell.key, p);
  return p;
}

function toLayers(data) {
  const out = { paths: [], routes: [], points: [], glaciers: [] };
  for (const e of data.elements) {
    const t = e.tags || {}, props = { ...t, name: t.name || t['name:en'] || '', source: 'OpenStreetMap', osm_id: `${e.type}/${e.id}` };
    const kind = t.route ? 'routes' : t.natural === 'glacier' ? 'glaciers' : t.highway ? 'paths' : 'points';
    if (t.highway === 'track') props.track = 1;
    props.kind = t.natural || t.tourism || (t.mountain_pass ? 'pass' : null) || t.amenity || (t.sport === 'climbing' ? 'climbing' : null) || kind;
    if (e.type === 'node') { out.points.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [e.lon, e.lat] }, properties: props }); continue; }
    if (e.type === 'way' && e.geometry) {
      const c = e.geometry.map(v => [v.lon, v.lat]); if (c.length < 2) continue;
      const closed = c.length > 3 && c[0][0] === c.at(-1)[0] && c[0][1] === c.at(-1)[1];
      if (kind === 'glaciers' && closed) out.glaciers.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [c] }, properties: props });
      else if (kind === 'points') out.points.push({ type: 'Feature', geometry: { type: 'Point', coordinates: c[0] }, properties: props });
      else out[kind].push({ type: 'Feature', geometry: { type: 'LineString', coordinates: c }, properties: props });
      continue;
    }
    if (e.type === 'relation' && e.members) {
      const ways = e.members.filter(m => m.geometry?.length > 1);
      if (kind === 'glaciers') {
        const rings = stitch(ways.filter(m => m.role !== 'inner').map(m => m.geometry.map(v => [v.lon, v.lat])));
        if (rings.length) out.glaciers.push({ type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: rings.map(r => [r]) }, properties: props });
      } else if (ways.length) {
        out[kind === 'points' ? 'routes' : kind].push({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: stitch(ways.map(m => m.geometry.map(v => [v.lon, v.lat])), false) }, properties: props });
      }
    }
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, fc(v)]));
}

/** Join way pieces that share end nodes. With rings=true only closed rings are returned. */
function stitch(pieces, rings = true) {
  const eq = (a, b) => a[0] === b[0] && a[1] === b[1];
  const pool = pieces.map(p => p.slice()), done = [];
  while (pool.length) {
    let cur = pool.shift(), grew = true;
    while (grew && !(rings && cur.length > 3 && eq(cur[0], cur.at(-1)))) {
      grew = false;
      for (let i = 0; i < pool.length; i++) {
        const p = pool[i];
        if (eq(cur.at(-1), p[0])) cur = cur.concat(p.slice(1));
        else if (eq(cur.at(-1), p.at(-1))) cur = cur.concat(p.slice(0, -1).reverse());
        else if (eq(cur[0], p.at(-1))) cur = p.concat(cur.slice(1));
        else if (eq(cur[0], p[0])) cur = p.slice().reverse().concat(cur.slice(1));
        else continue;
        pool.splice(i, 1); grew = true; break;
      }
    }
    if (!rings || (cur.length > 3 && eq(cur[0], cur.at(-1)))) done.push(cur);
  }
  return done;
}

// ---------- Wikidata ----------
const WD_TYPES = { Q8502: 'mountain', Q207326: 'summit', Q133056: 'mountain pass', Q35666: 'glacier', Q23397: 'lake', Q182676: 'mountain hut' };

export async function loadWikidata() {
  const [W, S, E, N] = REGION.bbox;
  const q = `SELECT ?item ?itemLabel ?type ?coord ?elev ?article WHERE {
 SERVICE wikibase:box { ?item wdt:P625 ?coord . bd:serviceParam wikibase:cornerSouthWest "Point(${W} ${S})"^^geo:wktLiteral . bd:serviceParam wikibase:cornerNorthEast "Point(${E} ${N})"^^geo:wktLiteral . }
 VALUES ?type { ${Object.keys(WD_TYPES).map(k => 'wd:' + k).join(' ')} }
 ?item wdt:P31 ?type .
 OPTIONAL { ?item wdt:P2044 ?elev }
 OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }
 SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} LIMIT 3000`;
  return cached('wikidata:gb', 14 * DAY, async () => {
    const r = await fetch(ENDPOINTS.wikidata + '?format=json&query=' + encodeURIComponent(q), { headers: { Accept: 'application/sparql-results+json' } });
    if (!r.ok) throw Error('Wikidata HTTP ' + r.status);
    const j = await r.json(), seen = new Map();
    for (const b of j.results.bindings) {
      const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(b.coord.value); if (!m) continue;
      const id = b.item.value.split('/').pop();
      if (seen.has(id)) continue;
      const kind = WD_TYPES[b.type.value.split('/').pop()];
      seen.set(id, { type: 'Feature', geometry: { type: 'Point', coordinates: [+m[1], +m[2]] },
        properties: { name: b.itemLabel?.value, kind, ele: b.elev ? Math.round(+b.elev.value) : null, wikidata: id,
          wikipedia: b.article ? decodeURIComponent(b.article.value.split('/wiki/')[1]).replace(/_/g, ' ') : null, source: 'Wikidata' } });
    }
    return fc([...seen.values()].filter(f => f.properties.name && !/^Q\d+$/.test(f.properties.name)));
  });
}

// ---------- Wikipedia (trail wiki panel) ----------
export async function wikiSummary(title) {
  return cached('wp:' + title, 30 * DAY, async () => {
    const r = await fetch(ENDPOINTS.wikipediaSummary + encodeURIComponent(title.replace(/ /g, '_')));
    if (!r.ok) throw Error('No article');
    const j = await r.json();
    if (j.type === 'disambiguation') throw Error('Ambiguous');
    return { title: j.title, extract: j.extract, url: j.content_urls?.desktop?.page, thumb: j.thumbnail?.source };
  });
}

export async function wikiNearby([lon, lat], radius = 10000) {
  const u = `${ENDPOINTS.wikipediaGeo}?action=query&list=geosearch&gscoord=${lat}|${lon}&gsradius=${radius}&gslimit=6&format=json&origin=*`;
  return cached(`wpgeo:${lat.toFixed(2)},${lon.toFixed(2)}`, 30 * DAY, async () => {
    const r = await fetch(u); if (!r.ok) throw Error('Wikipedia HTTP ' + r.status);
    return { items: (await r.json()).query.geosearch.map(g => ({ title: g.title, km: g.dist / 1000 })) };
  }).then(v => v.items);
}

// ---------- Weather (Open-Meteo, downscaled to the trail's altitude) ----------
export async function weather([lon, lat], elevation) {
  const u = `${ENDPOINTS.weather}?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}${elevation ? `&elevation=${Math.round(elevation)}` : ''}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum,wind_speed_10m_max&timezone=auto&forecast_days=5`;
  const r = await fetch(u); if (!r.ok) throw Error('Weather HTTP ' + r.status);
  const d = (await r.json()).daily;
  return d.time.map((t, i) => ({ date: t, code: d.weather_code[i], tmax: d.temperature_2m_max[i], tmin: d.temperature_2m_min[i], precip: d.precipitation_sum[i], snow: d.snowfall_sum[i], wind: d.wind_speed_10m_max[i] }));
}

export const WMO = c => c === 0 ? 'Clear' : c <= 2 ? 'Partly cloudy' : c === 3 ? 'Overcast' : c <= 48 ? 'Fog' : c <= 57 ? 'Drizzle' : c <= 67 ? 'Rain' : c <= 77 ? 'Snow' : c <= 82 ? 'Showers' : c <= 86 ? 'Snow showers' : 'Thunderstorm';
