// Karakoram Trails API on Cloudflare Workers (free plan is enough).
// Use it when the app is hosted on GitHub Pages, which only serves static files.
//   GET/POST /api/agent          trail agent via Claude or OpenAI (keys are Worker secrets)
//   GET/POST /api/contributions  community trail submission -> GitHub Issue for review
//
// Secrets (wrangler secret put NAME): ANTHROPIC_API_KEY or OPENAI_API_KEY, GITHUB_TOKEN (optional)
// Variables (wrangler.toml [vars]): ALLOWED_ORIGINS, GITHUB_REPO, MODEL / OPENAI_MODEL / OPENAI_BASE_URL / AGENT_PROVIDER

import { pickProvider, checkAgentBody, callModel, cleanSubmission, fitSize } from '../server/providers.mjs';

const hits = new Map(); // best effort, per Worker instance; add a Cloudflare rate-limiting rule for stronger limits
function limited(ip, bucket, max, windowMs) {
  const k = bucket + ip, now = Date.now(), h = (hits.get(k) || []).filter(t => now - t < windowMs);
  h.push(now); hits.set(k, h); return h.length > max;
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const okOrigin = !origin || allowed.includes(origin) || allowed.includes('*');
    const cors = { 'Access-Control-Allow-Origin': okOrigin && origin ? origin : allowed[0] || '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
    const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!okOrigin) return json(403, { error: 'Origin not allowed' });

    const path = new URL(req.url).pathname.replace(/\/+$/, '');
    const ip = req.headers.get('CF-Connecting-IP') || 'x';
    try {
      if (path.endsWith('/api/agent')) {
        const ai = pickProvider(env);
        if (req.method === 'GET') return json(200, { ok: !!ai.provider, model: ai.provider ? ai.model : null, provider: ai.provider });
        if (!ai.provider) return json(503, { error: 'Agent not configured' });
        if (limited(ip, 'a', 40, 10 * 60e3)) return json(429, { error: 'Too many requests, try again in a few minutes' });
        const text = await req.text(); if (text.length > 400e3) return json(413, { error: 'Too large' });
        const b = JSON.parse(text), bad = checkAgentBody(b); if (bad) return json(400, { error: bad });
        const r = await callModel(ai, b);
        return json(r.status, r.body);
      }
      if (path.endsWith('/api/contributions')) {
        const can = !!(env.GITHUB_TOKEN && env.GITHUB_REPO);
        if (req.method === 'GET') return json(can ? 200 : 503, { ok: can });
        if (!can) return json(503, { error: 'Submissions not configured' });
        if (limited(ip, 'c', 10, 60 * 60e3)) return json(429, { error: 'Too many submissions' });
        const text = await req.text(); if (text.length > 3e6) return json(413, { error: 'Too large' });
        const c = cleanSubmission(JSON.parse(text)); if (c.error) return json(400, { error: c.error });
        const f = fitSize(c.feature, 55000), p = f.properties, st = p.stats || {};
        const body = `A trail was submitted from the Karakoram Trails app. Review it, then add the label **approved-trail** to publish it to the community layer (or close this issue to reject).\n\n` +
          `| | |\n|---|---|\n| Name | ${md(p.name)} |\n| Grade | ${p.grade}/5 |\n| Length | ${st.km ?? '?'} km |\n| Ascent | ${st.gain ?? '?'} m |\n| Highest | ${st.max ?? '?'} m |\n| Recorded with | ${md(p.origin || '?')} |\n\n` +
          `**Notes:** ${md(p.notes || '—')}\n\nPreview: paste the block below into https://geojson.io\n\n\`\`\`geojson\n${JSON.stringify(f)}\n\`\`\`\n`;
        const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/issues`, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + env.GITHUB_TOKEN, accept: 'application/vnd.github+json', 'user-agent': 'karakoram-trails-worker', 'content-type': 'application/json' },
          body: JSON.stringify({ title: `Trail submission: ${p.name}`.slice(0, 200), body, labels: ['trail-submission'] }),
        });
        if (!r.ok) return json(502, { error: 'Could not file submission (GitHub ' + r.status + ')' });
        return json(201, { ok: true });
      }
      return json(404, { error: 'Not found' });
    } catch (e) { return json(500, { error: 'Server error' }); }
  },
};

const md = s => String(s).replace(/[|<>`@\r\n]/g, ' ');
