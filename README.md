# Karakoram Trails

A trail app for **Gilgit-Baltistan**: a 3D satellite map, open trail data, phone and Garmin trail recording, and a trail guide that suggests routes based on your time, starting point, fitness and experience.

It is a Progressive Web App (PWA). Host it once and people install it from the browser on Android, iPhone or desktop. It has no build step and no framework.

## What it does

| Area | Features |
|---|---|
| **Map** | Esri World Imagery satellite (default) or open Sentinel-2 cloudless, OpenTopoMap or OSM · 3D terrain from open Terrarium DEM tiles with adjustable relief · hillshade, sky and fog · locked to the Gilgit-Baltistan area |
| **Tracks** | OpenStreetMap footpaths (yellow dashed) and jeep tracks (white) load automatically as you move the map, cached on the device · each catalogue trek gets a **track drawn along the OSM path network** from trailhead to destination, with profile and Garmin export (or a clear reason when OSM has no connected path yet) · **Wikiloc**: per-trail search links; download a GPX there and import it. Wikiloc data is proprietary, so the app never copies it and blocks sharing it publicly |
| **Trail data** | Bundled catalogue of 21 well-known walks and treks (`app/data/trails.json`) · **OpenStreetMap** paths, hiking routes, huts, camps, springs, peaks, passes and glaciers via Overpass, clipped to the OSM area `ISO3166-2=PK-GB` · **Wikidata** peaks, passes, lakes, glaciers and huts with heights · **Wikipedia** "trail wiki" panel for each trail (linked article or nearby articles) · reviewed community trails · any extra GeoJSON source you add |
| **Trail details** | Length, time, highest point, ascent, grade, season · elevation profile from the DEM that you can scrub to see the spot on the map · 5-day forecast at the trail's altitude (Open-Meteo) · safety notes |
| **Guide (agent)** | Set your time available, fitness, experience and start point (town, GPS or tap on the map), then ask in plain language. **Offline guide** (always available): matches trails using time, road travel, grade, altitude and season. **AI agent** (your own OpenAI key saved on the device under *Ask → AI connection*, or a server/Worker holding an Anthropic or OpenAI key): the model calls the app's own tools (recommend, search, details, forecast, show on map) and replies in conversation |
| **Record** | Phone GPS recording that keeps the screen awake, filters poor fixes and GPS jumps, supports pause/resume, adds waypoints (water, camp, hazard, viewpoint, junction, note) and autosaves, so a crash or reload loses nothing |
| **Garmin** | Import `.fit` directly from a watch or Edge (decoded in the browser and checked against Garmin's official FIT SDK), Garmin Connect "Export Original" `.zip`, inReach/Explore `.gpx`/`.kml`, and `.tcx` · export any trail as a GPX course for Garmin |
| **Plan** | Draw a route on the 3D map, check its profile, send it to Garmin |
| **Add data** | My trails library (on-device) · export/import GeoJSON · add GeoJSON sources by URL · submit trails to the community for review · links to edit OpenStreetMap |
| **Offline** | The app shell, viewed map/terrain tiles (up to 4,000), OSM areas, Wikidata and articles are cached on the device |

## Host on GitHub

See **[HOSTING-GITHUB.md](HOSTING-GITHUB.md)**: GitHub Pages for the app, a free Cloudflare Worker for the AI agent, and GitHub Issues for community submissions.

## Run it on your own computer or server

Requires Node 18 or newer. There are no dependencies to install.

```bash
# Offline guide only
node server/server.mjs
# → http://localhost:8080

# With the Claude agent
ANTHROPIC_API_KEY=sk-ant-... node server/server.mjs
# optional: PORT=3000  MODEL=claude-sonnet-5-5

# With OpenAI instead
OPENAI_API_KEY=sk-... node server/server.mjs
# optional: OPENAI_MODEL=gpt-4o (use any current OpenAI model that supports tool calling)

# Any OpenAI-compatible service (OpenRouter, Groq, local Ollama, …)
OPENAI_API_KEY=... OPENAI_BASE_URL=https://openrouter.ai/api/v1 OPENAI_MODEL=<model id> node server/server.mjs

# Both keys set? Choose with AGENT_PROVIDER=anthropic or AGENT_PROVIDER=openai (default: anthropic)
```

Keys stay on the server and never reach the phone. You can keep them in a `.env` file and start the server with `node --env-file=.env server/server.mjs` (Node 20.6+). `.env` is already listed in `.gitignore`.

Any static host (GitHub Pages, Netlify, your KBC web server) can serve `app/` on its own. In that case the offline guide answers and community submissions are hidden. The agent and submissions need `server/server.mjs` (or the same two endpoints) running behind your domain.

**Phones need HTTPS** for GPS, installing the app and the service worker (`localhost` is exempt). Put the server behind Caddy, nginx or Cloudflare with a certificate, for example `trails.karakorumbasecamp.com`.

## Garmin workflows

- **Watch or Edge to app:** connect by USB, then open `GARMIN/Activity/*.fit` from *Record → Import from Garmin*. Or in Garmin Connect, open the activity, choose ⚙ → *Export Original*, and import the `.zip` unchanged.
- **inReach / Garmin Explore:** export the track as GPX or KML and import it.
- **App to Garmin:** on a trail, tap *Send to Garmin (GPX)*. Then use Garmin Connect → *Training & Planning → Courses → Import*, then *Send to device*. Or copy the GPX to `GARMIN/NewFiles` over USB (most current devices convert it).
- Direct sync with Garmin Connect needs Garmin's partner-only Courses/Activity API. It is not included, but the GPX/FIT paths above work today.

**Phone recording limits:** browsers pause GPS when the screen locks, so keep the app open (it holds a wake lock). For long treks, record on the Garmin and import the file afterwards. A native wrapper (Capacitor) with background location would remove this limit if you want it later.

## Adding and curating data

1. **Catalogue** (`app/data/trails.json`): add an entry with `id`, `name`, `area`, `trailhead` `[lon, lat]`, `dest`, `hours` `[min, max]` or `days` `[min, max]`, `distance_km`, `max_alt_m`, `gain_m`, `grade` (1–5, defined in the file), `months`, `access`, `highlights`, `cautions`, `wiki` (an English Wikipedia title). Points are trailheads, not route lines. Lines come from OSM and recorded tracks.
2. **Community trails:** users press *Submit publicly* in My trails. On GitHub hosting, each submission becomes an issue, and you publish it by adding the `approved-trail` label. On your own server, submissions land in `contributions/pending/`, and `node server/approve.mjs contributions/pending/<file>.geojson` merges them into `app/data/community.geojson`, which every app loads.
3. **Extra sources:** *Data → Add a data source* takes any https GeoJSON URL that allows CORS (for example a guide company's routes). To ship one to everyone, add it to `SOURCES` in `app/js/config.js`.
4. **OpenStreetMap:** the best long-term home for paths, bridges, huts and passes. Use the *Improve this area* links. Trace only from imagery or your own tracks.

To change the region, edit `REGION` in `app/js/config.js` (bbox, ISO code, start view), plus `AREAS` and the catalogue.

## Data, licences and terms

- OpenStreetMap © contributors, ODbL. Keep the attribution. The public Overpass servers are for light interactive use, so for heavy traffic run your own Overpass instance or ship regional extracts.
- Wikidata CC0 · Wikipedia CC BY-SA 4.0 · Open-Meteo CC BY 4.0 (free tier is non-commercial; commercial use needs their API plan).
- Terrain: Mapzen Terrain Tiles on AWS Open Data (attribution required).
- **Esri World Imagery** may be displayed with attribution. Commercial or high-volume use needs an ArcGIS Location Platform account and key. **Sentinel-2 cloudless 2020 (EOX)** is CC BY-NC-SA 4.0, which means non-commercial only. If KBC sells services through the app, use a keyed imagery provider (Esri, MapTiler or Mapbox satellite) by editing `BASEMAPS`.
- Map labels use Protomaps' open font glyphs. MapLibre GL JS 5.24.1 is bundled in `app/vendor` (BSD-3).
- The catalogue figures (times, heights, seasons, trailhead points) are approximate planning summaries. Verify and correct them with local guides.

**Not a navigation or safety product.** Conditions on glaciers, rivers and passes change. Restricted zones such as the Baltoro need permits and licensed operators.

## Project layout

```
app/
  index.html, css/app.css, manifest.webmanifest, sw.js, icons/
  vendor/            MapLibre GL JS (bundled so the app works offline)
  data/trails.json   catalogue        data/community.geojson   reviewed submissions
  js/config.js       region, basemaps, endpoints, sources, agent endpoint
  js/app.js          map, UI, recording, import/export, drawing, data tab
  js/agent.js        AI tool-using agent + offline guide
  js/recommender.js  time / fitness / experience / season / distance matcher
  js/sources.js      Overpass, Wikidata, Wikipedia, Open-Meteo, GeoJSON sources, caching
  js/formats.js      GPX, TCX, KML, GeoJSON, Garmin FIT decoder, GPX export
  js/recorder.js     phone GPS recorder        js/dem.js  DEM elevation sampler
  js/store.js        IndexedDB library and cache
server/server.mjs    static server + /api/agent proxy (Claude or OpenAI) + /api/contributions
server/approve.mjs   merge reviewed submissions (own-server hosting)
server/providers.mjs Claude/OpenAI calls and submission checks, shared with the Worker
worker/              Cloudflare Worker: AI agent + submissions for GitHub Pages hosting
.github/workflows/   deploy to Pages · publish approved community trails
samples/             a synthetic Garmin FIT walk and a GPX route to try the importer
```

## Ideas for next steps

Offline area packs (downloaded vector tiles and DEM for chosen valleys) · Urdu, Burushaski and Wakhi interface text · a native build with Capacitor for background recording · live inReach MapShare feed for expeditions · a curated set of verified route lines for the catalogue treks.
