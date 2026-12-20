// Service worker: app shell offline, and a capped cache of map/terrain tiles you have viewed,
// so areas you looked at before a trek still show without signal.
const SHELL = 'kt-shell-v3', TILES = 'kt-tiles-v1', MAX_TILES = 4000;
const FILES = ['./', 'index.html', 'css/app.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
  'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css', 'data/trails.json',
  'js/app.js', 'js/config.js', 'js/util.js', 'js/store.js', 'js/dem.js', 'js/formats.js', 'js/sources.js', 'js/recommender.js', 'js/agent.js', 'js/recorder.js', 'js/llm-format.js', 'js/route.js'];
const TILE_HOSTS = /arcgisonline\.com|maps\.eox\.at|opentopomap\.org|tile\.openstreetmap\.org|elevation-tiles-prod|basemaps-assets|fonts\.(googleapis|gstatic)\.com/;

self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('kt-shell') && k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.pathname.startsWith('/api/')) return;
  if (TILE_HOSTS.test(u.host)) { e.respondWith(tile(e.request)); return; }
  if (u.origin === location.origin) e.respondWith(
    fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(SHELL).then(x => x.put(e.request, c)); } return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});

async function tile(req) {
  const c = await caches.open(TILES), hit = await c.match(req);
  if (hit) return hit;
  try {
    const r = await fetch(req);
    if (r.ok || r.type === 'opaque') { c.put(req, r.clone()); trim(c); }
    return r;
  } catch { return hit || Response.error(); }
}
let trimming = false;
async function trim(c) {
  if (trimming) return; trimming = true;
  const keys = await c.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await c.delete(keys[i]);
  trimming = false;
}
