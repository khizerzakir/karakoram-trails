// Karakoram Trails — main app: 3D map, trail list and details, agent chat, recording,
// Garmin import/export, drawing, the user's library and data sources.

import { REGION, AREAS, BASEMAPS, DEM, GLYPHS, LABEL_FONT, CONTRIBUTE_ENDPOINT } from './config.js';
import { $, esc, fc, uid, safeUrl, hav, lineKm, lineParts, bboxOf, profileStats, walkHours, fmtH, fmtKm, fmtDur, SAC, toast, saveFile } from './util.js';
import { trails as trailStore, kv, prefs } from './store.js';
import { profileFor, elevation } from './dem.js';
import { parseTrackFile, toGPX, toGeoJSON, fileSlug } from './formats.js';
import { loadCatalogue, loadGeoJSONSource, loadOSMCell, cellsAround, cellsInBox, loadWikidata, wikiSummary, wikiNearby, weather, WMO, allSources, setSourceOn, addCustomSource, removeCustomSource } from './sources.js';
import { normalise, FITNESS, EXPERIENCE, TIME, PLACES, MONTHS } from './recommender.js';
import { TrailAgent, agentStatus, testOpenAI, DEFAULT_OPENAI_MODEL } from './agent.js';
import { Recorder } from './recorder.js';
import { routeTrail, routeBox } from './route.js';

const GRADE_COL = ['#9db3bf', '#7fd38b', '#a8dbe6', '#f2a541', '#ff8a5b', '#ff5d7a'];
const GRADE_TXT = ['Unknown', 'Easy', 'Moderate', 'Strenuous', 'Demanding', 'Expedition'];
const ALL_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

const S = {
  catalogue: [], extra: {}, osm: { paths: fc(), routes: fc(), points: fc(), glaciers: fc() }, wd: fc(), mine: [],
  tracks: new Map(), trackTried: new Map(), filters: new Set(), selected: null, me: null, profiles: new Map(), trailsCache: null, draw: null, pickMode: false,
};

// ---------------------------------------------------------------- map
const map = new maplibregl.Map({
  container: 'map', ...REGION.start, maxPitch: 85, maxBounds: REGION.maxBounds, attributionControl: { compact: true },
  style: {
    version: 8, glyphs: GLYPHS,
    sources: {
      ...Object.fromEntries(Object.entries(BASEMAPS).map(([k, b]) => [k, { type: 'raster', tiles: b.tiles, tileSize: 256, maxzoom: b.maxzoom, attribution: b.attribution }])),
      dem: { type: 'raster-dem', tiles: DEM.tiles, encoding: DEM.encoding, tileSize: 256, maxzoom: DEM.maxzoom, attribution: DEM.attribution },
      demHs: { type: 'raster-dem', tiles: DEM.tiles, encoding: DEM.encoding, tileSize: 256, maxzoom: DEM.maxzoom },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#0f1d26' } },
      ...Object.keys(BASEMAPS).map(k => ({ id: 'base-' + k, type: 'raster', source: k, layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 150 } })),
      { id: 'hillshade', type: 'hillshade', source: 'demHs', paint: { 'hillshade-exaggeration': 0.25, 'hillshade-shadow-color': '#0b1720' } },
    ],
    sky: { 'sky-color': '#7fb2d6', 'horizon-color': '#dbe9f0', 'fog-color': '#c9dbe5', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.85, 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 12, 0.4] },
  },
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

const empty = () => fc();
const DATA_SOURCES = ['glaciers', 'osmPaths', 'osmRoutes', 'catTracks', 'extra', 'mine', 'osmPoints', 'wd', 'catalogue', 'sel', 'rec', 'draw', 'meAcc'];

let layersReady = false;
const pendingData = {};
function setupLayers() {
  if (layersReady) return; layersReady = true;
  setBasemap(prefs.get('basemap', 'satellite'));
  set3D(prefs.get('terrain', true));
  for (const id of DATA_SOURCES) map.addSource(id, { type: 'geojson', data: pendingData[id] || empty() });
  const L = (o) => map.addLayer(o);
  L({ id: 'glaciers', type: 'fill', source: 'glaciers', paint: { 'fill-color': '#bfe8f2', 'fill-opacity': 0.18 } });
  L({ id: 'glaciers-line', type: 'line', source: 'glaciers', paint: { 'line-color': '#bfe8f2', 'line-width': 1, 'line-opacity': 0.6 } });
  L({ id: 'osmTracks', type: 'line', source: 'osmPaths', filter: ['has', 'track'], paint: { 'line-color': '#f4f1e8', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 15, 3], 'line-opacity': 0.75 } });
  L({ id: 'osmPaths', type: 'line', source: 'osmPaths', filter: ['!', ['has', 'track']], layout: { 'line-cap': 'round' }, paint: { 'line-color': '#ffd166', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.2, 15, 3], 'line-dasharray': [2, 1.2], 'line-opacity': 0.95 } });
  L({ id: 'osmRoutes', type: 'line', source: 'osmRoutes', paint: { 'line-color': '#a8dbe6', 'line-width': 3.5, 'line-opacity': 0.95 } });
  L({ id: 'catTracks', type: 'line', source: 'catTracks', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'col'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 2.5, 14, 5], 'line-opacity': 0.95 } });
  L({ id: 'extra', type: 'line', source: 'extra', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': '#7fd38b', 'line-width': 3.5 } });
  L({ id: 'extra-pts', type: 'circle', source: 'extra', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': '#7fd38b', 'circle-radius': 5, 'circle-stroke-color': '#0f1d26', 'circle-stroke-width': 1.5 } });
  L({ id: 'mine', type: 'line', source: 'mine', paint: { 'line-color': '#f2a541', 'line-width': 4 } });
  L({ id: 'sel-glow', type: 'line', source: 'sel', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': '#ffffff', 'line-width': 9, 'line-opacity': 0.35, 'line-blur': 2 } });
  L({ id: 'sel-line', type: 'line', source: 'sel', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': '#ffffff', 'line-width': 3 } });
  L({ id: 'rec', type: 'line', source: 'rec', paint: { 'line-color': '#ff6a55', 'line-width': 5 } });
  L({ id: 'draw', type: 'line', source: 'draw', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': '#ffffff', 'line-width': 3, 'line-dasharray': [1, 1] } });
  L({ id: 'draw-pts', type: 'circle', source: 'draw', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': '#ffffff', 'circle-radius': 5, 'circle-stroke-color': '#f2a541', 'circle-stroke-width': 2 } });
  L({ id: 'meAcc', type: 'circle', source: 'meAcc', paint: { 'circle-color': '#3aa0ff', 'circle-opacity': 0.12, 'circle-radius': ['get', 'px'] } });
  L({ id: 'osmPoints', type: 'circle', source: 'osmPoints', paint: { 'circle-radius': 4.5, 'circle-stroke-width': 1.2, 'circle-stroke-color': '#0f1d26',
    'circle-color': ['match', ['get', 'kind'], 'peak', '#ffffff', 'saddle', '#e0c7ff', 'pass', '#e0c7ff', 'spring', '#3aa0ff', 'drinking_water', '#3aa0ff', 'alpine_hut', '#f2a541', 'wilderness_hut', '#f2a541', 'camp_site', '#7fd38b', 'climbing', '#ff5d7a', '#cccccc'] } });
  L({ id: 'wd', type: 'circle', source: 'wd', minzoom: 8, paint: { 'circle-radius': 4, 'circle-color': ['match', ['get', 'kind'], 'lake', '#3aa0ff', 'glacier', '#bfe8f2', 'mountain pass', '#e0c7ff', '#ffffff'], 'circle-stroke-color': '#0f1d26', 'circle-stroke-width': 1 } });
  L({ id: 'wd-label', type: 'symbol', source: 'wd', minzoom: 10, layout: { 'text-field': ['case', ['has', 'ele'], ['concat', ['get', 'name'], '\n', ['to-string', ['get', 'ele']], ' m'], ['get', 'name']], 'text-font': LABEL_FONT, 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-optional': true },
    paint: { 'text-color': '#ffffff', 'text-halo-color': '#0f1d26', 'text-halo-width': 1.4 } });
  L({ id: 'catalogue', type: 'circle', source: 'catalogue', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 5, 13, 9], 'circle-color': ['get', 'col'], 'circle-stroke-color': '#0f1d26', 'circle-stroke-width': 2.5 } });
  L({ id: 'catalogue-label', type: 'symbol', source: 'catalogue', minzoom: 8.5, layout: { 'text-field': ['get', 'name'], 'text-font': LABEL_FONT, 'text-size': 13, 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-max-width': 10, 'text-optional': true },
    paint: { 'text-color': '#ffffff', 'text-halo-color': '#0f1d26', 'text-halo-width': 1.6 } });
  L({ id: 'sel-pts', type: 'circle', source: 'sel', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 8, 'circle-color': ['match', ['get', 'role'], 'start', '#7fd38b', '#ff5d7a'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5 } });

  for (const id of ['catalogue', 'catTracks', 'osmRoutes', 'osmPaths', 'osmTracks', 'extra', 'extra-pts', 'mine', 'osmPoints', 'wd']) {
    map.on('mouseenter', id, () => { if (!S.draw && !S.pickMode) map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
  }
  map.on('click', onMapClick);
  map.on('moveend', updateEditLink);
  map.on('moveend', autoOSM);
  updateEditLink(); autoOSM();
}
map.on('style.load', setupLayers);
map.on('load', setupLayers);
map.on('error', e => { if (!/glyph|font|pbf/i.test(e?.error?.message || '')) console.warn('map:', e?.error?.message || e); });

function setBasemap(k) {
  if (!BASEMAPS[k]) k = 'satellite';
  for (const b of Object.keys(BASEMAPS)) map.setLayoutProperty('base-' + b, 'visibility', b === k ? 'visible' : 'none');
  map.setPaintProperty('hillshade', 'hillshade-exaggeration', k === 'osm' || k === 'topo' ? 0.15 : 0.25);
  $('basemap').value = k; prefs.set('basemap', k);
}
function set3D(on) {
  map.setTerrain(on ? { source: 'dem', exaggeration: +$('exag').value } : null);
  $('toggle3d').setAttribute('aria-pressed', on); prefs.set('terrain', on);
  if (!on) map.easeTo({ pitch: 0 }); else if (map.getPitch() < 30) map.easeTo({ pitch: 60 });
}
$('basemap').innerHTML = Object.entries(BASEMAPS).map(([k, b]) => `<option value="${k}">${esc(b.label)}</option>`).join('');
$('basemap').onchange = e => setBasemap(e.target.value);
$('toggle3d').onclick = () => set3D($('toggle3d').getAttribute('aria-pressed') !== 'true');
$('exag').value = prefs.get('exag', 1.3);
$('exag').oninput = e => { prefs.set('exag', +e.target.value); if (map.getTerrain()) map.setTerrain({ source: 'dem', exaggeration: +e.target.value }); };

function updateEditLink() {
  const c = map.getCenter();
  $('osmEdit').href = `https://www.openstreetmap.org/edit#map=${Math.max(13, Math.round(map.getZoom()))}/${c.lat.toFixed(5)}/${c.lng.toFixed(5)}`;
}
const setData = (id, data) => { pendingData[id] = data; if (layersReady) map.getSource(id)?.setData(data); };

// ---------------------------------------------------------------- boot & data
async function boot() {
  renderSources();
  try {
    const cat = await loadCatalogue();
    S.catalogue = cat.trails.map(t => ({ ...normalise({ ...t, source: 'Catalogue' }), grades: cat.grades }));
  } catch (e) { console.error('catalogue', e); toast('Trail catalogue failed to load'); }
  S.mine = await trailStore.all().catch(() => []);
  try { for (const [id, f] of Object.entries((await kv.get('catTracks')) || {})) S.tracks.set(id, f); } catch { /* none */ }
  applyTracks();
  invalidate(); drawCatalogue(); drawMine(); renderList(); renderMine();
  await loadEnabledSources();
  if (await rec.restore()) { switchTab('record'); toast('Unfinished recording found — resume or finish it.'); }
  showAgentStatus();
  fetch(CONTRIBUTE_ENDPOINT, { cache: 'no-store' }).then(r => r.ok && r.json()).then(j => { S.canContribute = !!j?.ok; renderMine(); }).catch(() => {});
}

async function loadEnabledSources() {
  const srcs = allSources();
  for (const s of srcs.filter(s => s.kind === 'geojson')) {
    if (!s.on) { delete S.extra[s.id]; continue; }
    try { S.extra[s.id] = await loadGeoJSONSource(s); s.count = S.extra[s.id].features.length; }
    catch (e) { s.err = e.message; delete S.extra[s.id]; }
  }
  setData('extra', fc(Object.values(S.extra).flatMap(c => c.features)));
  const wdOn = srcs.find(s => s.id === 'wikidata')?.on;
  if (wdOn && !S.wd.features.length) loadWikidata().then(d => { S.wd = d; setData('wd', d); renderSources(); }).catch(e => { $('dataStatus').textContent = 'Wikidata: ' + e.message; });
  else if (!wdOn) { S.wd = fc(); setData('wd', S.wd); }
  invalidate(); renderList(); renderSources(srcs);
}

// OpenStreetMap trails load automatically, a cell at a time, around wherever the map rests.
const OSM_KINDS = ['paths', 'routes', 'points', 'glaciers'];
const osmIds = Object.fromEntries(OSM_KINDS.map(k => [k, new Set()]));
const loadedCells = new Set();
let osmGen = 0, osmTimer = null, pillTimer = null;
const osmOn = () => allSources().find(s => s.id === 'osm')?.on;

function pill(text, keepMs) {
  $('loadView').textContent = text; clearTimeout(pillTimer);
  if (keepMs) pillTimer = setTimeout(() => { $('loadView').textContent = 'Reload trails here'; }, keepMs);
}

function mergeOSM(d) {
  let added = 0;
  for (const k of OSM_KINDS) {
    const fresh = d[k].features.filter(f => !osmIds[k].has(f.properties.osm_id));
    fresh.forEach(f => osmIds[k].add(f.properties.osm_id)); added += fresh.length;
    if (fresh.length) S.osm[k] = fc([...S.osm[k].features, ...fresh]);
  }
  if (!added) return;
  setData('osmPaths', S.osm.paths); setData('osmRoutes', S.osm.routes); setData('osmPoints', S.osm.points); setData('glaciers', S.osm.glaciers);
  invalidate(); clearTimeout(mergeOSM.t); mergeOSM.t = setTimeout(renderList, 400);
}

function autoOSM() { clearTimeout(osmTimer); osmTimer = setTimeout(() => loadAround(false), 700); }

async function loadAround(manual) {
  if (!osmOn()) { if (manual) toast('OpenStreetMap is switched off in the Data tab.'); return; }
  if (!manual && map.getZoom() < 10.3) { pill('Zoom in to see trails'); return; }
  const c = map.getCenter(), cv = map.getCanvas();
  const cells = cellsAround([c.lng, c.lat], Math.max(map.getZoom(), 10.3), cv.clientWidth, cv.clientHeight).filter(x => !loadedCells.has(x.key));
  if (!cells.length) { if (manual) pill(`${S.osm.paths.features.length + S.osm.routes.features.length} trails loaded`, 2500); return; }
  const gen = ++osmGen; let done = 0, lastErr = null;
  pill(`Loading trails… 0/${cells.length}`);
  for (const cell of cells) {
    if (gen !== osmGen) return; // the map moved on; a newer load has taken over
    try { mergeOSM(await loadOSMCell(cell)); loadedCells.add(cell.key); }
    catch (e) { lastErr = e; }
    done++; if (gen === osmGen) pill(`Loading trails… ${done}/${cells.length}`);
  }
  if (gen !== osmGen) return;
  const n = S.osm.paths.features.length + S.osm.routes.features.length;
  if (lastErr) { pill('Some trails failed — tap to retry'); $('dataStatus').textContent = 'OpenStreetMap: ' + lastErr.message + '. Check your connection or try again in a minute.'; }
  else { pill(`${n} trail segments loaded`, 3000); $('dataStatus').textContent = `OpenStreetMap: ${S.osm.paths.features.length} paths and tracks, ${S.osm.routes.features.length} named routes, ${S.osm.points.features.length} peaks/huts/passes/springs, ${S.osm.glaciers.features.length} glaciers loaded.`; }
}
const loadView = () => loadAround(true);
$('loadView').onclick = loadView; $('loadView2').onclick = loadView;

// ---------------------------------------------------------------- trail model
function lineTrail(f, source) {
  const p = f.properties || {}, parts = lineParts(f.geometry);
  if (!parts.length) return null;
  const km = parts.reduce((s, c) => s + lineKm(c), 0), st = p.stats || {};
  let hours = walkHours(km, st.gain || 0, st.loss || 0, st.max || 0), days = null;
  if (hours > 10) { days = [Math.ceil(hours / 7), Math.ceil(hours / 5.5)]; }
  const id = p.osm_id ? 'osm:' + p.osm_id : f.id ? String(f.id) : p.id ? String(p.id) : 'x:' + uid();
  return {
    id, name: p.name || (p.highway ? 'Unnamed ' + p.highway : 'Unnamed trail'), area: p.area || source, trailhead: parts[0][0], dest: parts.at(-1).at(-1),
    grade: +p.grade || SAC[p.sac_scale] || null, hours: days ? null : hours, days, maxAlt: st.max ?? (p.ele ? +p.ele : null), gain: st.gain ?? null, km: +km.toFixed(2),
    months: p.months || ALL_MONTHS, type: days ? 'multi' : 'day', source, cautions: p.notes || p.cautions || p.description || '', highlights: p.highlights || '', access: p.access_note || '',
    wiki: p.wikipedia ? String(p.wikipedia).replace(/^en:/, '') : null, feature: f, osm: p.osm_id,
  };
}

function trailsAll() {
  if (S.trailsCache) return S.trailsCache;
  const extra = Object.entries(S.extra).flatMap(([sid, c]) => c.features.filter(f => f.geometry.type !== 'Point').map(f => lineTrail(f, f.properties.source || sid)));
  const routes = S.osm.routes.features.filter(f => f.properties.name).map(f => lineTrail(f, 'OpenStreetMap route'));
  const mine = S.mine.map(f => lineTrail(f, 'My trails'));
  S.trailsCache = [...S.catalogue, ...extra, ...routes, ...mine].filter(Boolean);
  return S.trailsCache;
}
const invalidate = () => { S.trailsCache = null; };
const findTrail = id => trailsAll().find(t => t.id === id) || S.adhoc?.get(id);

function drawCatalogue() {
  setData('catalogue', fc(S.catalogue.map(t => ({ type: 'Feature', geometry: { type: 'Point', coordinates: t.trailhead }, properties: { id: t.id, name: t.name, col: GRADE_COL[t.grade || 0] } }))));
}
function drawMine() { setData('mine', fc(S.mine.filter(f => !f.properties.hidden))); }

// ---------------------------------------------------------------- tabs & panel
function switchTab(name) {
  document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach(s => { s.hidden = s.id !== 'tab-' + name; });
  if ($('panel').dataset.size === 'min') $('panel').dataset.size = 'mid';
}
document.querySelectorAll('.tabs button').forEach(b => { b.onclick = () => switchTab(b.dataset.tab); });
$('handle').onclick = () => { const p = $('panel'); p.dataset.size = { min: 'mid', mid: 'max', max: 'min' }[p.dataset.size]; setTimeout(() => map.resize(), 300); };
const isPhone = () => innerWidth < 900;
const panelPad = () => isPhone() ? { top: 60, bottom: innerHeight * 0.55, left: 30, right: 30 } : { top: 60, bottom: 60, left: 60, right: 60 };

// ---------------------------------------------------------------- explore list
$('area').innerHTML += AREAS.map((a, i) => `<option value="${i}">${esc(a[0])}</option>`).join('');
$('area').onchange = e => { const a = AREAS[e.target.value]; if (a) map.flyTo({ center: [a[1], a[2]], zoom: a[3], pitch: 60, essential: true }); e.target.value = ''; };
$('search').oninput = () => renderList();
$('filters').onclick = e => {
  const f = e.target.dataset?.f; if (!f) return;
  S.filters.has(f) ? S.filters.delete(f) : S.filters.add(f);
  e.target.setAttribute('aria-pressed', S.filters.has(f)); renderList();
};

function matchesFilters(t) {
  const gf = ['g1', 'g2', 'g3', 'g4'].filter(g => S.filters.has(g));
  if (gf.length && !gf.some(g => g === 'g4' ? t.grade >= 4 : t.grade === +g[1])) return false;
  if (S.filters.has('season') && !t.months.includes(new Date().getMonth() + 1)) return false;
  const q = $('search').value.trim().toLowerCase();
  if (q && !`${t.name} ${t.area} ${t.ref?.valley || ''} ${t.highlights}`.toLowerCase().includes(q)) return false;
  return true;
}

function renderList() {
  const all = trailsAll().filter(matchesFilters);
  const c = S.me || [map.getCenter().lng, map.getCenter().lat];
  all.sort((a, b) => (a.source === 'Catalogue' ? 0 : 1) - (b.source === 'Catalogue' ? 0 : 1) || hav(c, a.trailhead) - hav(c, b.trailhead));
  $('listInfo').textContent = `${all.length} trail${all.length === 1 ? '' : 's'} · sorted by distance from ${S.me ? 'you' : 'the map centre'}. OpenStreetMap paths load on the map as you move; named routes also appear here.`;
  const ol = $('trailList'); ol.replaceChildren(...all.slice(0, 120).map(t => trailCard(t, { from: c })));
}

function trailCard(t, { from, compact } = {}) {
  const li = document.createElement('li');
  const len = t.days ? `${t.days[0]}–${t.days[1]} days` : t.hours ? fmtH(t.hours) : '';
  const dist = from ? `${Math.round(hav(from, t.trailhead))} km away` : '';
  li.innerHTML = `<span class="bar" style="background:${GRADE_COL[t.grade || 0]}"></span><b>${esc(t.name)}</b>
    <span class="meta">${esc([t.area, len, t.maxAlt ? t.maxAlt + ' m' : '', t.grade ? GRADE_TXT[t.grade] : '', dist].filter(Boolean).join(' · '))}${t.source !== 'Catalogue' ? `<span class="tag">${esc(t.source)}</span>` : ''}</span>`;
  if (!compact && t.highlights) li.insertAdjacentHTML('beforeend', `<span class="meta">${esc(t.highlights)}</span>`);
  li.tabIndex = 0; li.onclick = () => openTrail(t.id); li.onkeydown = e => { if (e.key === 'Enter') openTrail(t.id); };
  return li;
}

// ---------------------------------------------------------------- trail detail
async function openTrail(id) {
  const t = findTrail(id); if (!t) return;
  if (t.source === 'Catalogue' && !t.feature && S.tracks.has(t.id)) attachTrack(t, S.tracks.get(t.id));
  S.selected = t; switchTab('explore');
  $('exploreList').hidden = true; const d = $('detail'); d.hidden = false;
  const line = t.feature || null;
  const sel = [];
  if (line) sel.push(line);
  sel.push({ type: 'Feature', geometry: { type: 'Point', coordinates: t.trailhead }, properties: { role: 'start' } });
  if (t.dest && hav(t.dest, t.trailhead) > 0.05) sel.push({ type: 'Feature', geometry: { type: 'Point', coordinates: t.dest }, properties: { role: 'end' } });
  setData('sel', fc(sel));
  const pts = line ? lineParts(line.geometry).flat() : [t.trailhead, t.dest || t.trailhead];
  const bb = bboxOf(pts);
  if (bb[2] - bb[0] < 0.01 && bb[3] - bb[1] < 0.01) map.flyTo({ center: t.trailhead, zoom: 14, pitch: 62, padding: panelPad(), essential: true });
  else map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: panelPad(), pitch: 60, maxZoom: 15, duration: 1600 });

  const len = t.days ? `${t.days[0]}–${t.days[1]}<span> days</span>` : t.hours ? esc(fmtH(t.hours)) : '–';
  const season = t.months.length === 12 ? 'All year' : `${MONTHS[t.months[0] - 1]}–${MONTHS[t.months.at(-1) - 1]}`;
  const inSeason = t.months.includes(new Date().getMonth() + 1);
  const isMine = t.source === 'My trails';
  d.innerHTML = `<button class="back">← All trails</button>
    <h2>${esc(t.name)}</h2><p class="muted small">${esc([t.area, t.ref?.valley, t.source].filter(Boolean).join(' · '))}</p>
    <div class="stats">
      <div><b>${t.km ? esc(fmtKm(t.km)) : '–'}</b><span>${t.feature ? 'mapped length' : 'typical length'}</span></div>
      <div><b>${len}</b><span>typical time</span></div>
      <div><b id="dMax">${t.maxAlt ?? '–'}</b><span>highest m</span></div>
      <div><b id="dGain">${t.gain ?? '–'}</b><span>ascent m</span></div>
      <div><b style="color:${GRADE_COL[t.grade || 0]}">${t.grade ? t.grade + '/5' : '–'}</b><span>${GRADE_TXT[t.grade || 0]}</span></div>
      <div><b>${esc(season)}</b><span>${inSeason ? 'in season now' : 'out of season now'}</span></div>
    </div>
    ${line ? '<svg id="prof" class="profile" role="img" aria-label="Elevation profile"></svg><small class="muted" id="profNote">Elevation from open DEM tiles. Move along the profile to see the spot on the map.</small>' : ''}
    ${line?.properties?.computed ? '<p class="small muted">Track drawn along OpenStreetMap paths from the trailhead (green) to the destination (red). Check it against the satellite image: paths can be incomplete or out of date.</p>' : ''}
    ${!line ? `<p class="small" id="trackStatus">${t.source === 'Catalogue' ? 'Finding the track on OpenStreetMap…' : 'Trailhead (green) and destination (red).'}</p><button id="dFindOSM">Show OpenStreetMap paths here</button>` : ''}
    ${t.highlights ? `<p>${esc(t.highlights)}</p>` : ''}
    ${t.access ? `<p class="small"><b>Access:</b> ${esc(t.access)}</p>` : ''}
    ${t.cautions ? `<p class="warn">${esc(t.cautions)}</p>` : ''}
    ${t.maxAlt > 3000 ? '<p class="warn">Above 3,000 m: climb gradually, drink well, and turn back if headache, nausea or confusion get worse.</p>' : ''}
    <div class="row">
      ${line ? '<button id="dGarmin" class="primary">Send to Garmin (GPX)</button>' : ''}
      <button id="dAsk">Ask the guide about this</button>
      <button id="dWx">Forecast at altitude</button>
      ${isMine ? '<button id="dEdit">Edit details</button>' : ''}
    </div>
    <div id="wx"></div>
    <h3 style="margin-top:18px">Tracks from other walkers</h3>
    <p class="small">Search <a href="${esc(wikilocSearch(t))}" target="_blank" rel="noopener">Wikiloc for “${esc(shortName(t.name))}”</a>. Download a track's GPX there (free Wikiloc account), then add it under Record → Import. Wikiloc tracks belong to their authors, so keep them for personal use.</p>
    <h3 style="margin-top:18px">Trail wiki</h3><div id="wiki" class="small muted">Loading Wikipedia…</div>
    <p class="small">${t.osm ? `<a href="https://www.openstreetmap.org/${esc(t.osm)}" target="_blank" rel="noopener">View on OpenStreetMap</a> · ` : ''}<a href="https://www.openstreetmap.org/edit#map=15/${t.trailhead[1]}/${t.trailhead[0]}" target="_blank" rel="noopener">Improve this area on OpenStreetMap</a></p>`;
  d.querySelector('.back').onclick = closeDetail;
  d.querySelector('#dAsk').onclick = () => { switchTab('ask'); $('askInput').value = `Is ${t.name} right for me? What should I know?`; $('askInput').focus(); };
  d.querySelector('#dWx').onclick = () => showWeather(t);
  if (line) d.querySelector('#dGarmin').onclick = () => sendToGarmin(t.feature);
  d.querySelector('#dFindOSM')?.addEventListener('click', () => { map.once('moveend', loadView); map.fitBounds([[bb[0] - 0.05, bb[1] - 0.05], [bb[2] + 0.05, bb[3] + 0.05]], { padding: panelPad(), duration: 800 }); });
  d.querySelector('#dEdit')?.addEventListener('click', () => editMine(t.feature));
  d.scrollIntoView?.({ block: 'start' });
  if (line) drawProfile(t);
  showWiki(t);
  if (!line && t.source === 'Catalogue') findTrack(t);
}

// ---------------------------------------------------------------- computed tracks for catalogue trails
const shortName = n => n.replace(/\s*\(.*?\)\s*/g, ' ').split(/[–—:]/)[0].trim();
const wikilocSearch = t => 'https://www.google.com/search?q=' + encodeURIComponent(`site:wikiloc.com ${shortName(t.name)} ${t.area || ''} Pakistan`);

function attachTrack(t, f) {
  t.feature = f; t.km = +lineKm(f.geometry.coordinates).toFixed(2);
}
function applyTracks() {
  setData('catTracks', fc([...S.tracks].map(([id, f]) => {
    const t = S.catalogue.find(x => x.id === id);
    return { type: 'Feature', geometry: f.geometry, properties: { id, name: t?.name || '', col: GRADE_COL[t?.grade || 0] } };
  })));
}
async function findTrack(t) {
  const status = () => S.selected?.id === t.id ? $('trackStatus') : null;
  const tried = S.trackTried.get(t.id);
  if (tried && Date.now() - tried.at < 10 * 60e3) { if (status()) status().textContent = 'No track drawn: ' + tried.reason + '.'; return; }
  if (!osmOn()) { if (status()) status().textContent = 'Turn on OpenStreetMap in the Data tab to draw this track.'; return; }
  const cells = cellsInBox(routeBox(t), 40);
  if (!cells.length) return;
  let failed = 0;
  for (let i = 0; i < cells.length; i++) {
    if (status()) status().textContent = `Finding the track on OpenStreetMap… ${i + 1}/${cells.length}`;
    if (loadedCells.has(cells[i].key)) continue;
    try { mergeOSM(await loadOSMCell(cells[i])); loadedCells.add(cells[i].key); } catch { failed++; }
  }
  const r = routeTrail(t, S.osm.paths.features);
  if (r.feature) {
    S.tracks.set(t.id, r.feature); attachTrack(t, r.feature); applyTracks();
    kv.set('catTracks', Object.fromEntries(S.tracks)).catch(() => {});
    S.profiles.delete(t.id); invalidate();
    if (S.selected?.id === t.id) openTrail(t.id);
  } else {
    const reason = failed ? 'OpenStreetMap could not be reached for part of this area' : r.reason;
    if (!failed) S.trackTried.set(t.id, { at: Date.now(), reason });
    if (status()) status().textContent = `No track drawn: ${reason}. The yellow paths nearby are what OpenStreetMap has; you can record the walk or import a GPX.`;
  }
}
function closeDetail() { $('detail').hidden = true; $('exploreList').hidden = false; S.selected = null; setData('sel', fc()); hoverMarker.remove(); }

const hoverMarker = new maplibregl.Marker({ element: Object.assign(document.createElement('div'), { className: 'hover-dot' }) });

async function drawProfile(t) {
  const svg = $('prof'); if (!svg) return;
  let prof = S.profiles.get(t.id);
  if (!prof) { prof = await profileFor(lineParts(t.feature.geometry)); S.profiles.set(t.id, prof); }
  if (S.selected?.id !== t.id) return;
  const st = profileStats(prof);
  if (st.max == null) { $('profNote').textContent = 'Elevation tiles unavailable offline for this area.'; return; }
  $('dMax').textContent = st.max; $('dGain').textContent = st.gain;
  if (!t.maxAlt || !t.gain) { t.maxAlt = st.max; t.gain = st.gain; }
  const W = svg.clientWidth || 360, H = 150, km = prof.at(-1)[0] || 1, lo = st.min, hi = Math.max(st.max, lo + 50);
  const X = k => 34 + (W - 44) * k / km, Y = z => H - 22 - (H - 40) * (z - lo) / (hi - lo);
  const pts = prof.filter(p => Number.isFinite(p[1])).map(p => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<polygon points="34,${H - 22} ${pts} ${W - 10},${H - 22}" fill="#f2a54133"/><polyline points="${pts}" fill="none" stroke="#f2a541" stroke-width="2"/>
    <text x="4" y="${Y(hi) + 4}" fill="#9db3bf" font-size="11">${hi}</text><text x="4" y="${H - 22}" fill="#9db3bf" font-size="11">${lo}</text>
    <text x="34" y="${H - 6}" fill="#9db3bf" font-size="11">0</text><text x="${W - 10}" y="${H - 6}" fill="#9db3bf" font-size="11" text-anchor="end">${fmtKm(km)}</text>
    <line id="profCursor" x1="0" x2="0" y1="10" y2="${H - 22}" stroke="#fff" stroke-width="1" visibility="hidden"/>`;
  const move = e => {
    const r = svg.getBoundingClientRect(), k = Math.max(0, Math.min(km, (e.clientX - r.left - 34 * r.width / W) / ((W - 44) * r.width / W) * km));
    const p = prof.reduce((a, b) => Math.abs(b[0] - k) < Math.abs(a[0] - k) ? b : a);
    const cur = svg.querySelector('#profCursor'); cur.setAttribute('x1', X(p[0])); cur.setAttribute('x2', X(p[0])); cur.setAttribute('visibility', 'visible');
    hoverMarker.setLngLat([p[2], p[3]]).addTo(map);
    $('profNote').textContent = `${fmtKm(p[0])} · ${Math.round(p[1])} m`;
  };
  svg.onpointermove = move; svg.onpointerdown = move;
}

async function showWiki(t) {
  const box = $('wiki');
  const titles = t.wiki ? [t.wiki] : [];
  try {
    for (const title of titles) {
      try { const s = await wikiSummary(title); return renderWiki(box, s); } catch { /* try nearby */ }
    }
    const near = (await wikiNearby(t.trailhead)).slice(0, 4);
    if (!near.length) { box.textContent = 'No Wikipedia articles near this trail yet — a good one to write.'; return; }
    const first = await wikiSummary(near[0].title).catch(() => null);
    if (first) renderWiki(box, first);
    box.insertAdjacentHTML('beforeend', `<p class="small">Nearby: ${near.map(n => `<a href="https://en.wikipedia.org/wiki/${encodeURIComponent(n.title.replace(/ /g, '_'))}" target="_blank" rel="noopener">${esc(n.title)}</a> (${n.km.toFixed(1)} km)`).join(' · ')}</p>`);
  } catch { box.textContent = 'Wikipedia is unavailable offline.'; }
}
function renderWiki(box, s) {
  const url = safeUrl(s.url), img = safeUrl(s.thumb);
  box.className = 'small';
  box.innerHTML = `<div class="wiki"><div><b>${esc(s.title)}</b><p>${esc(s.extract)}</p>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">Read on Wikipedia (CC BY-SA)</a>` : ''}</div>${img ? `<img src="${esc(img)}" alt="">` : ''}</div>`;
}

async function showWeather(t) {
  const box = $('wx'); box.innerHTML = '<p class="muted small">Loading forecast…</p>';
  try {
    const days = await weather(t.dest || t.trailhead, t.maxAlt);
    box.innerHTML = `<p class="small muted">Forecast near ${t.maxAlt ? t.maxAlt + ' m' : 'the trail'} (Open-Meteo, model estimate):</p><div class="wx">${days.map(d => `<div><b>${esc(new Date(d.date + 'T12:00').toLocaleDateString(undefined, { weekday: 'short' }))}</b>${esc(WMO(d.code))}<br>${Math.round(d.tmin)}° / ${Math.round(d.tmax)}°${d.snow > 0 ? `<br>${d.snow} cm snow` : d.precip > 0 ? `<br>${d.precip} mm` : ''}<br>${Math.round(d.wind)} km/h</div>`).join('')}</div>`;
  } catch { box.innerHTML = '<p class="muted small">Forecast unavailable (offline?).</p>'; }
}

// ---------------------------------------------------------------- map clicks
function onMapClick(e) {
  if (S.draw) { addDrawPoint([e.lngLat.lng, e.lngLat.lat]); return; }
  if (S.pickMode) { S.pickMode = false; map.getCanvas().style.cursor = ''; setStart([e.lngLat.lng, e.lngLat.lat], 'picked point'); switchTab('ask'); return; }
  const layers = ['catalogue', 'catTracks', 'mine', 'extra', 'extra-pts', 'osmRoutes', 'osmPoints', 'wd', 'osmPaths', 'osmTracks'].filter(l => map.getLayer(l));
  const f = map.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers })[0];
  if (!f) return;
  const p = f.properties, src = f.layer.id;
  if (src === 'catalogue' || src === 'catTracks') return openTrail(p.id);
  if (src === 'mine') return openTrail(String(S.mine.find(m => m.id === p.id || m.properties.id === p.id)?.id ?? p.id));
  if (f.geometry.type === 'Point') {
    const wp = p.wikipedia ? `<br><a href="https://en.wikipedia.org/wiki/${encodeURIComponent(String(p.wikipedia).replace(/^en:/, '').replace(/ /g, '_'))}" target="_blank" rel="noopener">Wikipedia</a>` : '';
    new maplibregl.Popup({ maxWidth: '260px' }).setLngLat(f.geometry.coordinates).setHTML(`<b>${esc(p.name || 'Unnamed')}</b><br>${esc([p.kind, p.ele ? p.ele + ' m' : ''].filter(Boolean).join(' · '))}<br><small>${esc(p.source || '')}</small>${wp}`).addTo(map);
    return;
  }
  // Lines from OSM / extra sources: find the full feature (rendered ones are tiled)
  const pool = src === 'osmRoutes' ? S.osm.routes.features : src === 'osmPaths' || src === 'osmTracks' ? S.osm.paths.features : Object.values(S.extra).flatMap(c => c.features);
  const full = pool.find(x => (p.osm_id && x.properties.osm_id === p.osm_id) || (p.id && x.properties.id === p.id)) || { type: 'Feature', geometry: f.geometry, properties: { ...p } };
  const t = lineTrail(full, src === 'osmTracks' ? 'OpenStreetMap track' : src === 'osmPaths' ? 'OpenStreetMap path' : src === 'osmRoutes' ? 'OpenStreetMap route' : (p.source || 'Data source'));
  S.adhoc = S.adhoc || new Map(); S.adhoc.set(t.id, t);
  openTrail(t.id);
}

// ---------------------------------------------------------------- my location
const meMarker = new maplibregl.Marker({ element: Object.assign(document.createElement('div'), { className: 'me-dot' }) });
let meWatch = null, firstFix = true;
$('locate').onclick = () => {
  if (meWatch != null) { navigator.geolocation.clearWatch(meWatch); meWatch = null; meMarker.remove(); setData('meAcc', fc()); $('locate').setAttribute('aria-pressed', false); return; }
  if (!navigator.geolocation) return toast('Location is not available in this browser.');
  firstFix = true; $('locate').setAttribute('aria-pressed', true);
  meWatch = navigator.geolocation.watchPosition(p => {
    S.me = [p.coords.longitude, p.coords.latitude];
    meMarker.setLngLat(S.me).addTo(map);
    const mpp = 156543 * Math.cos(S.me[1] * Math.PI / 180) / 2 ** map.getZoom();
    setData('meAcc', fc([{ type: 'Feature', geometry: { type: 'Point', coordinates: S.me }, properties: { px: Math.min(200, p.coords.accuracy / mpp) } }]));
    if (firstFix) { firstFix = false; map.flyTo({ center: S.me, zoom: Math.max(map.getZoom(), 13) }); renderList(); }
  }, e => { toast(e.code === 1 ? 'Location permission denied.' : 'No GPS fix yet.'); }, { enableHighAccuracy: true });
};

// ---------------------------------------------------------------- Ask tab
const agent = new TrailAgent({
  trails: trailsAll,
  profile: () => { const p = prefs.get('profile', {}); const time = TIME.find(x => x.id === p.time); return { time: time ? { label: time.label, hours: time.hours ?? null, days: time.days ?? null } : null, fitness: p.fitness || null, experience: p.experience || null }; },
  location: () => prefs.get('profile', {}).location || S.me,
  placeName: () => prefs.get('profile', {}).placeName,
});

function chipGroup(el, items, key) {
  const p = prefs.get('profile', {});
  el.innerHTML = items.map(i => `<button type="button" data-v="${i.id}" aria-pressed="${p[key] === i.id}">${esc(i.label)}</button>`).join('');
  el.onclick = e => {
    const v = e.target.dataset?.v; if (!v) return;
    const q = prefs.get('profile', {}); q[key] = q[key] === v ? null : v; prefs.set('profile', q);
    el.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === q[key])); profileSummary();
  };
}
chipGroup($('pTime'), TIME, 'time'); chipGroup($('pFit'), FITNESS, 'fitness'); chipGroup($('pExp'), EXPERIENCE, 'experience');
$('pPlace').innerHTML += Object.keys(PLACES).map(k => `<option value="${k}">${k[0].toUpperCase() + k.slice(1)}</option>`).join('');
$('pPlace').onchange = e => { const k = e.target.value; if (k) setStart(PLACES[k], k[0].toUpperCase() + k.slice(1)); };
$('pGps').onclick = () => navigator.geolocation?.getCurrentPosition(p => setStart([p.coords.longitude, p.coords.latitude], 'your GPS position'), () => toast('Could not get your location.'), { enableHighAccuracy: true, timeout: 20000 });
$('pPick').onclick = () => { S.pickMode = true; map.getCanvas().style.cursor = 'crosshair'; if (isPhone()) $('panel').dataset.size = 'min'; toast('Tap the map where you will start'); };
function setStart(loc, name) { const p = prefs.get('profile', {}); p.location = loc; p.placeName = name; prefs.set('profile', p); profileSummary(); }
function profileSummary() {
  const p = prefs.get('profile', {});
  const parts = [TIME.find(x => x.id === p.time)?.label, FITNESS.find(x => x.id === p.fitness)?.label.split(' — ')[0], EXPERIENCE.find(x => x.id === p.experience)?.label, p.placeName ? 'from ' + p.placeName : null].filter(Boolean);
  $('profileSummary').textContent = parts.length ? '· ' + parts.join(' · ') : '· tell the guide about you';
  $('pLoc').textContent = p.location ? `Start: ${p.placeName || ''} (${p.location[1].toFixed(3)}, ${p.location[0].toFixed(3)})` : 'No start set — the guide will use your live location if available.';
}
profileSummary();

const SUGGEST = ['What can I do this afternoon?', 'Best weekend trek for a fit beginner', 'Which treks are open in July with 5 days?', 'Tell me about Rush Lake', 'Easy walks near Skardu', 'Is Patundas too hard for me?'];
$('suggest').innerHTML = SUGGEST.map(s => `<button type="button">${esc(s)}</button>`).join('');
$('suggest').onclick = e => { if (e.target.tagName === 'BUTTON') { $('askInput').value = e.target.textContent; $('askForm').requestSubmit(); } };

function addMsg(who, text, ids = [], note) {
  const div = document.createElement('div'); div.className = 'msg ' + who; div.textContent = text;
  if (ids?.length) { const ol = document.createElement('ol'); ol.className = 'cards'; ids.map(findTrail).filter(Boolean).forEach(t => ol.append(trailCard(t, { compact: true }))); div.append(ol); }
  if (note) { const s = document.createElement('small'); s.textContent = note; div.append(s); }
  $('chat').append(div); div.scrollIntoView({ block: 'end', behavior: 'smooth' }); return div;
}
$('askForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('askInput').value.trim(); if (!q) return;
  $('askInput').value = ''; addMsg('me', q); $('profileBox').open = false;
  const wait = addMsg('bot', 'Thinking…');
  try {
    const r = await agent.ask(q, s => { wait.textContent = s; });
    wait.remove();
    addMsg('bot', r.text || '(no answer)', r.ids, r.note || (r.mode === 'ai' ? `${r.label} · check conditions locally` : 'Offline guide · figures approximate'));
    if (r.ids?.length) {
      const pts = r.ids.map(findTrail).filter(Boolean).map(t => t.trailhead), bb = bboxOf(pts);
      if (pts.length > 1) map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: panelPad(), maxZoom: 12, pitch: 50 });
      else if (pts.length) map.flyTo({ center: pts[0], zoom: 12, padding: panelPad() });
    }
  } catch (err) { wait.textContent = 'Sorry — ' + err.message; }
};

async function showAgentStatus(force) {
  const s = await agentStatus(force);
  $('agentStatus').textContent = s ? `Guide: ${s.label} (${s.model})${s.via === 'device' ? ' with your key' : ''} · uses live trail tools.` : 'Guide: offline trail matcher (works without signal). Add an OpenAI key under "AI connection" to chat with OpenAI.';
}
$('aiModel').value = prefs.get('openaiModel', ''); $('aiModel').placeholder = DEFAULT_OPENAI_MODEL;
if (prefs.get('openaiKey', '')) $('aiKey').placeholder = 'Saved — enter a new key to replace it';
$('aiForm').onsubmit = async e => {
  e.preventDefault();
  const key = $('aiKey').value.trim();
  if (key && !/^sk-[\w-]{20,}$/.test(key)) { $('aiMsg').textContent = 'That does not look like an OpenAI key (it starts with sk-).'; return; }
  if (key) prefs.set('openaiKey', key);
  prefs.set('openaiModel', $('aiModel').value.trim());
  $('aiKey').value = ''; if (prefs.get('openaiKey', '')) $('aiKey').placeholder = 'Saved — enter a new key to replace it';
  $('aiMsg').textContent = 'Testing…';
  try { $('aiMsg').textContent = await testOpenAI(); } catch (err) { $('aiMsg').textContent = err.message; }
  agent.reset(); showAgentStatus();
};
$('aiRemove').onclick = async () => { prefs.set('openaiKey', ''); $('aiKey').value = ''; $('aiKey').placeholder = 'sk-…'; $('aiMsg').textContent = 'Key removed from this device.'; agent.reset(); showAgentStatus(true); };

// ---------------------------------------------------------------- recording
const rec = new Recorder((s, r) => {
  $('rDist').textContent = s.km.toFixed(2);
  $('rAcc').textContent = s.accuracy != null ? Math.round(s.accuracy) : '–';
  $('rAlt').textContent = s.lastFix?.[2] != null ? Math.round(s.lastFix[2]) : '–';
  const on = s.status === 'recording', paused = s.status === 'paused';
  $('recStart').hidden = on; $('recStart').textContent = paused ? 'Resume' : 'Start recording';
  $('recPause').hidden = !on; $('recStop').hidden = !(on || paused); $('wpts').hidden = !(on || paused);
  if (s.gpsError) $('recMsg').textContent = s.gpsError;
  else if (on && s.accuracy > 35) $('recMsg').textContent = `Waiting for a better GPS fix (±${Math.round(s.accuracy)} m)…`;
  else if (on) $('recMsg').textContent = `Recording · ${s.points.length} points · ${s.waypoints.length} waypoints. Keep this screen open.`;
  const parts = []; const b = [...s.segments, s.points.length];
  for (let i = 0; i < b.length - 1; i++) { const seg = s.points.slice(b[i], b[i + 1]); if (seg.length > 1) parts.push(seg.map(p => [p[0], p[1]])); }
  setData('rec', fc(parts.length ? [{ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: parts }, properties: {} }] : []));
  if (on && s.lastFix) meMarker.setLngLat([s.lastFix[0], s.lastFix[1]]).addTo(map);
});
setInterval(() => { if (rec.state.status !== 'idle') $('rTime').textContent = fmtDur(rec.elapsed()); }, 1000);
$('recStart').onclick = () => {
  try {
    rec.start(); $('saveForm').hidden = true;
    if (rec.state.points.length === 0) navigator.geolocation.getCurrentPosition(p => map.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 15, pitch: 55 }), () => {}, { enableHighAccuracy: true });
  } catch (e) { toast(e.message); }
};
$('recPause').onclick = () => rec.pause();
$('recStop').onclick = async () => {
  const out = await rec.stop();
  if (!out) { toast('Too short to save.'); return; }
  pendingSave = out; $('saveForm').hidden = false;
  $('sName').value = `Walk ${new Date().toLocaleDateString()}`; $('sNotes').value = ''; $('sName').focus();
};
let pendingSave = null;
$('wpts').onclick = e => {
  const k = e.target.dataset?.w; if (!k) return;
  const note = $('recNote').value.trim(); $('recNote').value = '';
  try { rec.addWaypoint(k, note); toast(`${k} marked`); } catch (err) { toast(err.message); }
};
$('saveForm').onsubmit = async e => {
  e.preventDefault(); if (!pendingSave) return;
  const f = pendingSave.feature;
  f.properties = { ...f.properties, name: $('sName').value.trim() || 'My walk', grade: +$('sGrade').value, notes: $('sNotes').value.trim(), waypoints: pendingSave.waypoints };
  await addToLibrary([f], 'phone'); pendingSave = null; $('saveForm').hidden = true; setData('rec', fc());
};
$('sDiscard').onclick = () => { pendingSave = null; $('saveForm').hidden = true; setData('rec', fc()); toast('Recording discarded'); };

// ---------------------------------------------------------------- library
async function computeStats(f) {
  const prof = await profileFor(lineParts(f.geometry));
  const st = profileStats(prof);
  const km = lineParts(f.geometry).reduce((s, c) => s + lineKm(c), 0);
  f.properties.stats = { ...st, km: +km.toFixed(2), hours: +walkHours(km, st.gain || 0, st.loss || 0, st.max || 0).toFixed(2) };
  return f;
}

async function addToLibrary(features, origin, points = []) {
  let first = null;
  for (const raw of features) {
    const f = { type: 'Feature', id: raw.id || uid(), geometry: raw.geometry, properties: { ...raw.properties } };
    f.properties.id = f.id; f.properties.origin = origin; f.properties.created = Date.now(); f.properties.source = 'My trails';
    if (points.length && !f.properties.waypoints) f.properties.waypoints = points;
    try { await computeStats(f); } catch { /* offline DEM */ }
    await trailStore.put(f); S.mine.unshift(f); first = first || f;
  }
  invalidate(); drawMine(); renderMine(); renderList();
  if (first) { toast(`Saved ${features.length} trail${features.length > 1 ? 's' : ''} to My trails`); openTrail(String(first.id)); }
}

async function unzip(buf) {
  const dv = new DataView(buf); let e = buf.byteLength - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw Error('Not a zip file');
  const n = dv.getUint16(e + 10, true), out = []; let p = dv.getUint32(e + 16, true);
  for (let i = 0; i < n; i++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, p + 46, nl)); p += 46 + nl + xl + cl;
    const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true), raw = buf.slice(start, start + csize);
    if (!/\.(fit|gpx|kml|tcx)$/i.test(name)) continue;
    const data = method === 0 ? raw : method === 8 ? await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer() : null;
    if (data) out.push(new File([data], name.split('/').pop()));
  }
  return out;
}

async function importFiles(fileList, origin) {
  let files = [];
  for (const f of fileList) {
    if (/\.(zip|kmz)$/i.test(f.name)) { try { files.push(...await unzip(await f.arrayBuffer())); } catch (e) { toast(f.name + ': ' + e.message); } }
    else files.push(f);
  }
  let n = 0;
  for (const file of files) {
    try {
      const r = await parseTrackFile(file);
      const kind = r.meta.format === 'FIT' || origin === 'garmin' ? 'garmin' : 'import';
      if (r.lines.length) { await addToLibrary(r.lines, kind, r.points); n += r.lines.length; }
      else if (r.points.length) toast(`${file.name}: only waypoints found (no track).`);
    } catch (e) { toast(`${file.name}: ${e.message}`); }
  }
}
$('garminFile').onchange = e => { importFiles([...e.target.files], 'garmin'); e.target.value = ''; };
$('importFile').onchange = e => { importFiles([...e.target.files], 'import'); e.target.value = ''; };

function renderMine() {
  const ol = $('mineList');
  if (!S.mine.length) { ol.innerHTML = '<li style="display:block;cursor:default">No trails yet. Record one, draw a route, or import a Garmin / GPX file.</li>'; return; }
  ol.replaceChildren(...S.mine.map(f => {
    const p = f.properties, st = p.stats || {};
    const li = document.createElement('li');
    li.innerHTML = `<span class="bar" style="background:${GRADE_COL[p.grade || 0]}"></span><b>${esc(p.name)}</b>
      <span class="meta">${esc([fmtKm(st.km ?? lineParts(f.geometry).reduce((s, c) => s + lineKm(c), 0)), st.gain != null ? `↑${st.gain} m` : '', st.max ? `max ${st.max} m` : '', { phone: 'Phone GPS', garmin: 'Garmin', import: 'Imported', drawn: 'Planned route' }[p.origin] || '', new Date(p.created).toLocaleDateString()].filter(Boolean).join(' · '))}</span>
      <span class="acts"><button data-a="garmin">To Garmin</button><button data-a="share">Share GPX</button><button data-a="geojson">GeoJSON</button>${S.canContribute && !thirdParty(p) ? '<button data-a="submit" title="Shares this track publicly for review">Submit publicly</button>' : ''}<button data-a="hide">${p.hidden ? 'Show' : 'Hide'}</button><button data-a="del">Delete</button></span>`;
    li.onclick = async e => {
      const a = e.target.dataset?.a;
      if (!a) return openTrail(String(f.id));
      e.stopPropagation();
      if (a === 'garmin') sendToGarmin(f);
      if (a === 'share') saveFile(fileSlug(p.name) + '.gpx', toGPX(f, p.waypoints || []), 'application/gpx+xml', true);
      if (a === 'geojson') saveFile(fileSlug(p.name) + '.geojson', toGeoJSON([f]), 'application/geo+json');
      if (a === 'submit') submitCommunity(f);
      if (a === 'hide') { p.hidden = !p.hidden; await trailStore.put(f); drawMine(); renderMine(); }
      if (a === 'del') {
        if (li.dataset.confirm !== '1') { li.dataset.confirm = '1'; e.target.textContent = 'Tap again to delete'; setTimeout(() => { li.dataset.confirm = ''; e.target.textContent = 'Delete'; }, 4000); return; }
        await trailStore.del(f.id); S.mine = S.mine.filter(m => m !== f); invalidate(); drawMine(); renderMine(); renderList(); toast('Deleted');
      }
    };
    return li;
  }));
}
$('exportAll').onclick = () => S.mine.length ? saveFile('karakoram-trails-library.geojson', toGeoJSON(S.mine), 'application/geo+json') : toast('Nothing to export yet.');

function editMine(f) {
  const p = f.properties;
  switchTab('record'); $('saveForm').hidden = false; pendingSave = null;
  $('sName').value = p.name; $('sGrade').value = p.grade || 2; $('sNotes').value = p.notes || '';
  $('saveForm').onsubmit = async e => {
    e.preventDefault(); p.name = $('sName').value.trim() || p.name; p.grade = +$('sGrade').value; p.notes = $('sNotes').value.trim();
    await trailStore.put(f); invalidate(); renderMine(); renderList(); $('saveForm').hidden = true; toast('Updated'); openTrail(String(f.id));
    $('saveForm').onsubmit = saveHandler;
  };
}
const saveHandler = $('saveForm').onsubmit;

function sendToGarmin(f) {
  const p = f.properties || {};
  saveFile(fileSlug(p.name || 'trail') + '.gpx', toGPX(f, p.waypoints || []), 'application/gpx+xml');
  toast('GPX saved. Garmin Connect → Training & Planning → Courses → Import, then “Send to device”. Or copy it to GARMIN/NewFiles over USB.', 9000);
}

const thirdParty = p => /wikiloc|alltrails|komoot|strava|outdooractive/i.test(`${p.creator || ''} ${p.link || ''}`);
async function submitCommunity(f) {
  if (thirdParty(f.properties)) { toast('This track came from another service and belongs to its author, so it can\'t be shared publicly.'); return; }
  try {
    const p = f.properties;
    const body = { type: 'Feature', geometry: f.geometry, properties: { name: p.name, grade: p.grade, notes: p.notes, waypoints: p.waypoints, stats: p.stats, origin: p.origin } };
    const r = await fetch(CONTRIBUTE_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw Error('HTTP ' + r.status);
    toast('Submitted for public review. It appears on the map once approved. Thank you!', 6000);
  } catch (e) { toast('Submission failed: ' + e.message); }
}

// ---------------------------------------------------------------- draw a route
$('drawStart').onclick = () => { S.draw = []; $('drawbar').hidden = false; if (isPhone()) $('panel').dataset.size = 'min'; map.getCanvas().style.cursor = 'crosshair'; renderDraw(); };
function addDrawPoint(c) { S.draw.push(c); renderDraw(); }
function renderDraw() {
  const d = S.draw || [];
  setData('draw', fc([...(d.length > 1 ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: d }, properties: {} }] : []), ...d.map(c => ({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: {} }))]));
  $('drawInfo').textContent = d.length ? `${d.length} points · ${fmtKm(lineKm(d))}` : 'Tap the map to add points';
}
const endDraw = () => { S.draw = null; $('drawbar').hidden = true; map.getCanvas().style.cursor = ''; setData('draw', fc()); if (isPhone()) $('panel').dataset.size = 'mid'; };
$('drawUndo').onclick = () => { S.draw?.pop(); renderDraw(); };
$('drawCancel').onclick = endDraw;
$('drawDone').onclick = async () => {
  if (!S.draw || S.draw.length < 2) return toast('Add at least two points.');
  const coords = S.draw.slice(); endDraw();
  const z = await Promise.all(coords.map(elevation));
  const f = { type: 'Feature', geometry: { type: 'LineString', coordinates: coords.map((c, i) => Number.isFinite(z[i]) ? [c[0], c[1], Math.round(z[i])] : c) }, properties: { name: `Planned route ${new Date().toLocaleDateString()}`, grade: 2, notes: 'Planned on the map — not yet walked.' } };
  await addToLibrary([f], 'drawn');
};

// ---------------------------------------------------------------- data tab
function renderSources(srcs = allSources()) {
  $('sourceList').innerHTML = srcs.map(s => `<li><input type="checkbox" data-id="${esc(s.id)}" ${s.on ? 'checked' : ''} aria-label="Use ${esc(s.name)}"><div><b>${esc(s.name)}</b><small>${esc(s.license || '')}${s.count != null ? ` · ${s.count} features` : ''}${s.id === 'wikidata' && S.wd.features.length ? ` · ${S.wd.features.length} places` : ''}${s.err ? ' · ' + esc(s.err) : ''}</small></div>${s.custom ? `<button data-rm="${esc(s.id)}">Remove</button>` : '<span></span>'}</li>`).join('');
}
$('sourceList').onchange = e => { const id = e.target.dataset.id; if (!id) return; setSourceOn(id, e.target.checked); loadEnabledSources(); if (id === 'osm' && !e.target.checked) { S.osm = { paths: fc(), routes: fc(), points: fc(), glaciers: fc() }; OSM_KINDS.forEach(k => osmIds[k].clear()); loadedCells.clear(); ['osmPaths', 'osmRoutes', 'osmPoints', 'glaciers'].forEach(x => setData(x, fc())); invalidate(); renderList(); } if (id === 'osm' && e.target.checked) loadView(); };
$('sourceList').onclick = e => { const id = e.target.dataset?.rm; if (id) { removeCustomSource(id); loadEnabledSources(); } };
$('srcForm').onsubmit = e => {
  e.preventDefault();
  const url = $('srcUrl').value.trim(); if (!safeUrl(url)) return toast('Use an https:// URL.');
  addCustomSource({ id: 'custom-' + uid(), name: $('srcName').value.trim(), url, license: $('srcLic').value.trim() || 'Licence not stated', on: true });
  e.target.reset(); loadEnabledSources(); toast('Source added');
};
$('clearCache').onclick = async () => {
  const db = await new Promise(r => { const q = indexedDB.open('karakoram-trails'); q.onsuccess = () => r(q.result); });
  await new Promise(r => { const t = db.transaction('kv', 'readwrite'); const s = t.objectStore('kv'); s.getAllKeys().onsuccess = ev => { ev.target.result.filter(k => k !== 'recording').forEach(k => s.delete(k)); }; t.oncomplete = r; });
  if ('caches' in self) for (const k of await caches.keys()) if (k.startsWith('kt-tiles')) await caches.delete(k);
  toast('Cached data cleared');
};
$('attrib').innerHTML = 'Data: © OpenStreetMap contributors (ODbL) · Wikidata (CC0) · Wikipedia (CC BY-SA) · Open-Meteo (CC BY 4.0) · Terrain: Mapzen/AWS · Imagery: Esri and partners; Sentinel-2 cloudless by EOX (CC BY-NC-SA). Map engine: MapLibre GL JS (BSD).';

// ---------------------------------------------------------------- PWA
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});

boot().catch(e => { console.error(e); toast(e.message); });

// Test hook (used by automated checks; harmless in production)
window.__kt = { S, trailsAll, openTrail, importFiles, agent, rec, map };
