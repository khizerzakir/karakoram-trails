// Karakoram Trails — central configuration.
// Edit this file to change the region, basemaps, data sources or the agent endpoint.

// Where the API lives (AI agent + community submissions).
//   ''  → the same server as the app (node server/server.mjs)
//   GitHub Pages → your Cloudflare Worker, e.g. 'https://karakoram-trails-api.YOUR-NAME.workers.dev'
export const API_BASE = '';

export const REGION = {
  name: 'Gilgit-Baltistan',
  // Search/bounding box used for live queries (W, S, E, N). Overpass queries are also
  // clipped to the OSM admin area tagged ISO3166-2=PK-GB when it is available.
  bbox: [72.4, 34.5, 77.9, 37.1],
  // The map may not pan far beyond this.
  maxBounds: [[71.6, 33.9], [78.8, 37.7]],
  iso: 'PK-GB',
  start: { center: [74.66, 36.33], zoom: 11.6, pitch: 62, bearing: -20 },
};

// Quick-jump areas (lon, lat, zoom)
export const AREAS = [
  ['Central Hunza · Karimabad', 74.66, 36.33, 12],
  ['Gojal · Passu', 74.88, 36.46, 12],
  ['Shimshal', 75.33, 36.43, 11.5],
  ['Nagar · Minapin & Hopar', 74.65, 36.19, 11.5],
  ['Gilgit · Naltar', 74.2, 36.15, 11.5],
  ['Astore · Rama', 74.83, 35.35, 12],
  ['Diamer · Fairy Meadows', 74.58, 35.39, 12],
  ['Skardu · Deosai', 75.4, 35.1, 10.5],
  ['Shigar · Askole & Baltoro', 76.1, 35.72, 10],
  ['Ghanche · Hushe', 76.37, 35.45, 11.5],
  ['Ghizer · Phander', 72.94, 36.16, 12],
];

const ESRI_ATTR = 'Imagery © Esri, Maxar, Earthstar Geographics and the GIS User Community';

export const BASEMAPS = {
  satellite: {
    label: 'Satellite (Esri)',
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    maxzoom: 18, attribution: ESRI_ATTR,
  },
  sentinel: {
    label: 'Sentinel-2 cloudless (open)',
    tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg'],
    maxzoom: 15,
    attribution: '<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020), CC BY-NC-SA 4.0',
  },
  topo: {
    label: 'OpenTopoMap',
    tiles: ['a', 'b', 'c'].map(s => `https://${s}.tile.opentopomap.org/{z}/{x}/{y}.png`),
    maxzoom: 17,
    attribution: 'Map © <a href="https://opentopomap.org">OpenTopoMap</a> (CC BY-SA), data © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
  },
  osm: {
    label: 'OpenStreetMap',
    tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
    maxzoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
  },
};

export const DEM = {
  tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
  encoding: 'terrarium', maxzoom: 15, sampleZoom: 12,
  attribution: 'Terrain: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen Terrain Tiles / AWS Open Data</a>',
};

// Fonts for map labels (open, CORS-enabled). If they fail, labels are simply hidden.
export const GLYPHS = 'https://protomaps.github.io/basemaps-assets/fonts/{fontstack}/{range}.pbf';
export const LABEL_FONT = ['Noto Sans Regular'];

// Open data endpoints
export const ENDPOINTS = {
  overpass: ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'],
  wikidata: 'https://query.wikidata.org/sparql',
  wikipediaSummary: 'https://en.wikipedia.org/api/rest_v1/page/summary/',
  wikipediaGeo: 'https://en.wikipedia.org/w/api.php',
  weather: 'https://api.open-meteo.com/v1/forecast',
};

// Built-in data sources. Users can add more GeoJSON sources in the app (Data tab).
export const SOURCES = [
  { id: 'catalogue', name: 'Karakoram Trails catalogue', kind: 'bundled', url: 'data/trails.json',
    license: 'Summaries by Karakoram Trails contributors; verify locally', on: true },
  { id: 'community', name: 'Community trails (reviewed)', kind: 'geojson', url: 'data/community.geojson',
    license: 'Contributor-submitted, reviewed; CC BY-SA 4.0', on: true },
  { id: 'osm', name: 'OpenStreetMap paths, routes, huts, glaciers', kind: 'overpass',
    license: 'ODbL — © OpenStreetMap contributors', on: true },
  { id: 'wikidata', name: 'Wikidata peaks, passes, lakes, glaciers', kind: 'wikidata',
    license: 'CC0', on: true },
  { id: 'wikipedia', name: 'Wikipedia articles (trail wiki panel)', kind: 'wikipedia',
    license: 'CC BY-SA 4.0', on: true },
];

// Agent: the app first tries this endpoint (served by server/server.mjs, which holds the
// API key). If it is unreachable the built-in offline trail guide answers instead.
export const AGENT = {
  endpoint: API_BASE + '/api/agent',
  maxTurns: 6,
};

// Community submissions endpoint (server/server.mjs). Hidden if unreachable.
export const CONTRIBUTE_ENDPOINT = API_BASE + '/api/contributions';
