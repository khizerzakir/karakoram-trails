// Karakoram Trails server — no dependencies, Node 18+.
//   * serves the app (../app)
//   * /api/agent          proxies the trail agent to Claude; the API key never reaches the browser
//   * /api/contributions  accepts community trail submissions into contributions/pending for review
//
// Run:  ANTHROPIC_API_KEY=sk-ant-... node server/server.mjs      (PORT, MODEL optional)

import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { join, normalize, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = join(ROOT, 'app');
const PENDING = join(ROOT, 'contributions', 'pending');
const PORT = +process.env.PORT || 8080;
const KEY = process.env.ANTHROPIC_API_KEY || '';
const MODEL = process.env.MODEL || 'claude-sonnet-5-5';
const GB = [72.4, 34.5, 77.9, 37.1];

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.geojson': 'application/geo+json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain' };

// Simple per-IP limits
const hits = new Map();
function limited(ip, bucket, max, windowMs) {
  const k = bucket + ip, now = Date.now(), h = (hits.get(k) || []).filter(t => now - t < windowMs);
  h.push(now); hits.set(k, h); return h.length > max;
}

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

async function body(req, max) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) throw Object.assign(Error('Too large'), { code: 413 }); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function agent(req, res, ip) {
  if (req.method === 'GET') return json(res, 200, { ok: !!KEY, model: KEY ? MODEL : null });
  if (!KEY) return json(res, 503, { error: 'Agent not configured' });
  if (limited(ip, 'a', 40, 10 * 60e3)) return json(res, 429, { error: 'Too many requests, try again in a few minutes' });
  const b = await body(req, 400e3);
  if (!Array.isArray(b.messages) || b.messages.length > 40 || typeof b.system !== 'string' || b.system.length > 8000) return json(res, 400, { error: 'Bad request' });
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 1500, system: b.system, messages: b.messages, tools: (b.tools || []).slice(0, 10) }),
  });
  const out = await r.text();
  res.writeHead(r.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(out);
}

const inGB = c => Array.isArray(c) && c[0] >= GB[0] && c[0] <= GB[2] && c[1] >= GB[1] && c[1] <= GB[3];
async function contributions(req, res, ip) {
  if (req.method === 'GET') return json(res, 200, { ok: true });
  if (limited(ip, 'c', 20, 60 * 60e3)) return json(res, 429, { error: 'Too many submissions' });
  const f = await body(req, 3e6);
  const g = f?.geometry, parts = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : null;
  if (f?.type !== 'Feature' || !parts?.length || !parts.every(p => Array.isArray(p) && p.length > 1 && p.every(c => Array.isArray(c) && c.every(Number.isFinite))))
    return json(res, 400, { error: 'Expected a GeoJSON line Feature' });
  if (!inGB(parts[0][0])) return json(res, 400, { error: 'Trail must start inside Gilgit-Baltistan' });
  const p = f.properties || {};
  const clean = { type: 'Feature', geometry: g, properties: {
    name: String(p.name || 'Unnamed').slice(0, 120), grade: Math.min(5, Math.max(1, +p.grade || 2)), notes: String(p.notes || '').slice(0, 2000),
    origin: String(p.origin || '').slice(0, 20), stats: p.stats && typeof p.stats === 'object' ? p.stats : undefined,
    waypoints: Array.isArray(p.waypoints) ? p.waypoints.slice(0, 200) : undefined, submitted: new Date().toISOString(), status: 'pending' } };
  await mkdir(PENDING, { recursive: true });
  await writeFile(join(PENDING, `${Date.now()}-${randomBytes(4).toString('hex')}.geojson`), JSON.stringify(clean));
  json(res, 201, { ok: true });
}

async function serveStatic(req, res) {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(APP, path));
  if (!file.startsWith(APP)) { res.writeHead(403); return res.end(); }
  try {
    if ((await stat(file)).isDirectory()) throw Error();
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': /\/(vendor|icons)\//.test(path) ? 'public, max-age=86400' : 'no-cache' });
    res.end(data);
  } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); }
}

createServer(async (req, res) => {
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  try {
    if (req.url.startsWith('/api/agent')) return await agent(req, res, ip);
    if (req.url.startsWith('/api/contributions')) return await contributions(req, res, ip);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    await serveStatic(req, res);
  } catch (e) { json(res, e.code === 413 ? 413 : 500, { error: e.code === 413 ? 'Too large' : 'Server error' }); if (e.code !== 413) console.error(e); }
}).listen(PORT, () => console.log(`Karakoram Trails on http://localhost:${PORT}  (agent: ${KEY ? MODEL : 'offline guide only — set ANTHROPIC_API_KEY'})`));
