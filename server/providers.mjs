// Shared by server/server.mjs (Node) and worker/index.js (Cloudflare Worker).
// The app speaks the Anthropic Messages format; OpenAI and OpenAI-compatible APIs are translated.

export function pickProvider(env) {
  const provider = env.AGENT_PROVIDER || (env.ANTHROPIC_API_KEY ? 'anthropic' : env.OPENAI_API_KEY ? 'openai' : null);
  const key = provider === 'openai' ? env.OPENAI_API_KEY : provider === 'anthropic' ? env.ANTHROPIC_API_KEY : '';
  const model = provider === 'openai' ? (env.OPENAI_MODEL || 'gpt-4o') : (env.MODEL || 'claude-sonnet-5-5');
  return { provider: key ? provider : null, key: key || '', model, base: (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '') };
}

/** Validate the browser's request body; returns an error string or null. */
export function checkAgentBody(b) {
  if (!b || !Array.isArray(b.messages) || b.messages.length > 40 || typeof b.system !== 'string' || b.system.length > 8000) return 'Bad request';
  return null;
}

/** Call the model. Returns { status, body } where body is Anthropic-format JSON. */
export async function callModel(p, b) {
  const tools = (b.tools || []).slice(0, 10);
  if (p.provider === 'openai') {
    const r = await fetch(p.base + '/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + p.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: p.model, max_tokens: 1500, messages: toOpenAI(b.system, b.messages),
        tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { status: r.status, body: { error: j?.error?.message || 'OpenAI error' } };
    return { status: 200, body: fromOpenAI(j, p.model) };
  }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': p.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: p.model, max_tokens: 1500, system: b.system, messages: b.messages, tools }),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: r.ok ? j : { error: j?.error?.message || 'Anthropic error' } };
}

export function toOpenAI(system, messages) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (typeof m.content === 'string') { out.push({ role: m.role, content: m.content }); continue; }
    const blocks = Array.isArray(m.content) ? m.content : [];
    if (m.role === 'assistant') {
      const text = blocks.filter(c => c.type === 'text').map(c => c.text).join('\n');
      const calls = blocks.filter(c => c.type === 'tool_use').map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input || {}) } }));
      out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      for (const c of blocks) {
        if (c.type === 'tool_result') out.push({ role: 'tool', tool_call_id: c.tool_use_id, content: typeof c.content === 'string' ? c.content : JSON.stringify(c.content) });
        else if (c.type === 'text') out.push({ role: 'user', content: c.text });
      }
    }
  }
  return out;
}

export function fromOpenAI(j, model) {
  const msg = j.choices?.[0]?.message || {}, content = [];
  if (msg.content) content.push({ type: 'text', text: msg.content });
  for (const c of msg.tool_calls || []) {
    let input = {}; try { input = JSON.parse(c.function.arguments || '{}'); } catch { /* model sent bad JSON */ }
    content.push({ type: 'tool_use', id: c.id, name: c.function.name, input });
  }
  return { model: j.model || model, content, stop_reason: (msg.tool_calls || []).length ? 'tool_use' : 'end_turn' };
}

// ---- community submissions ----
export const GB = [72.4, 34.5, 77.9, 37.1];
const inGB = c => Array.isArray(c) && c[0] >= GB[0] && c[0] <= GB[2] && c[1] >= GB[1] && c[1] <= GB[3];

/** Validate and clean a submitted trail. Returns { feature } or { error }. */
export function cleanSubmission(f) {
  const g = f?.geometry, parts = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : null;
  if (f?.type !== 'Feature' || !parts?.length || !parts.every(p => Array.isArray(p) && p.length > 1 && p.every(c => Array.isArray(c) && c.length >= 2 && c.every(Number.isFinite))))
    return { error: 'Expected a GeoJSON line Feature' };
  if (!inGB(parts[0][0])) return { error: 'Trail must start inside Gilgit-Baltistan' };
  const p = f.properties || {};
  const wps = Array.isArray(p.waypoints) ? p.waypoints.filter(w => w?.geometry?.type === 'Point' && w.geometry.coordinates?.every?.(Number.isFinite)).slice(0, 200)
    .map(w => ({ type: 'Feature', geometry: { type: 'Point', coordinates: w.geometry.coordinates.slice(0, 2).map(v => +v.toFixed(6)) }, properties: { name: String(w.properties?.name || '').slice(0, 60), desc: String(w.properties?.desc || '').slice(0, 300) } })) : undefined;
  return { feature: { type: 'Feature', geometry: g, properties: {
    name: String(p.name || 'Unnamed').slice(0, 120), grade: Math.min(5, Math.max(1, +p.grade || 2)), notes: String(p.notes || '').slice(0, 2000),
    origin: String(p.origin || '').slice(0, 20), stats: p.stats && typeof p.stats === 'object' ? p.stats : undefined,
    waypoints: wps, submitted: new Date().toISOString(), status: 'pending' } } };
}

/** Thin a line so the GeoJSON fits in `maxChars` (GitHub issue bodies are limited to 65,536). */
export function fitSize(feature, maxChars) {
  const round = c => c.map((v, i) => +v.toFixed(i < 2 ? 5 : 0));
  const g = feature.geometry;
  let parts = (g.type === 'LineString' ? [g.coordinates] : g.coordinates).map(p => p.map(round));
  let step = 1, out;
  do {
    const thin = parts.map(p => p.filter((_, i) => i % step === 0 || i === p.length - 1));
    out = { ...feature, geometry: thin.length === 1 ? { type: 'LineString', coordinates: thin[0] } : { type: 'MultiLineString', coordinates: thin } };
    step++;
  } while (JSON.stringify(out).length > maxChars && step < 200);
  return out;
}
