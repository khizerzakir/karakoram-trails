// Translate between the Anthropic Messages format (used by the app) and OpenAI Chat Completions.
// Shared by the browser (direct OpenAI mode), server/server.mjs and the Cloudflare Worker.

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
