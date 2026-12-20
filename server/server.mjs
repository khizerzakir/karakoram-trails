// Karakoram Trails server — no dependencies, Node 18+.
//   * serves the app (../app)
//   * /api/agent          proxies the trail agent to Claude or OpenAI; API keys never reach the browser
//   * /api/contributions  accepts community trail submissions into contributions/pending for review
//
// Run with Claude:  ANTHROPIC_API_KEY=sk-ant-... node server/server.mjs          (MODEL optional)
// Run with OpenAI:  OPENAI_API_KEY=sk-...       node server/server.mjs          (OPENAI_MODEL optional)
// OpenAI-compatible services (OpenRouter, Groq, a local Ollama…): also set OPENAI_BASE_URL.
// If both keys are set, AGENT_PROVIDER=anthropic|openai chooses (default: anthropic).

import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { join, normalize, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { pickProvider, checkAgentBody, callModel, cleanSubmission } from './providers.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = join(ROOT, 'app');
const PENDING = join(ROOT, 'contributions', 'pending');
const PORT = +process.env.PORT || 8080;
const AI = pickProvider(process.env);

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
  if (req.method === 'GET') return json(res, 200, { ok: !!AI.provider, model: AI.provider ? AI.model : null, provider: AI.provider });
  if (!AI.provider) return json(res, 503, { error: 'Agent not configured' });
  if (limited(ip, 'a', 40, 10 * 60e3)) return json(res, 429, { error: 'Too many requests, try again in a few minutes' });
  const b = await body(req, 400e3);
  const bad = checkAgentBody(b); if (bad) return json(res, 400, { error: bad });
  const r = await callModel(AI, b);
  if (r.status !== 200) console.error('Model error', r.status, r.body.error);
  json(res, r.status, r.body);
}

async function contributions(req, res, ip) {
  if (req.method === 'GET') return json(res, 200, { ok: true });
  if (limited(ip, 'c', 20, 60 * 60e3)) return json(res, 429, { error: 'Too many submissions' });
  const c = cleanSubmission(await body(req, 3e6));
  if (c.error) return json(res, 400, { error: c.error });
  await mkdir(PENDING, { recursive: true });
  await writeFile(join(PENDING, `${Date.now()}-${randomBytes(4).toString('hex')}.geojson`), JSON.stringify(c.feature));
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
}).listen(PORT, () => console.log(`Karakoram Trails on http://localhost:${PORT}  (agent: ${AI.provider ? AI.provider + ' / ' + AI.model : 'offline guide only — set ANTHROPIC_API_KEY or OPENAI_API_KEY'})`));
