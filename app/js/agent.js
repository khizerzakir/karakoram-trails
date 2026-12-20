// Trail agent. With the server proxy (server/server.mjs + an Anthropic or OpenAI API key) the AI answers
// using tools that run here in the browser. Without it, the offline guide answers from the
// same matcher, so the app is always useful on the trail.

import { AGENT } from './config.js';
import { recommend, parseQuestion, MONTHS } from './recommender.js';
import { fmtH, hav } from './util.js';
import { weather, WMO } from './sources.js';

let online = null;
export async function agentStatus() {
  if (online !== null) return online;
  try {
    const r = await fetch(AGENT.endpoint, { method: 'GET', cache: 'no-store' });
    const j = r.ok ? await r.json() : null;
    online = j?.ok ? { model: j.model, provider: j.provider || 'anthropic', label: j.provider === 'openai' ? 'OpenAI' : 'Claude' } : false;
  } catch { online = false; }
  return online;
}

const SYSTEM = ctx => `You are the Karakoram Trails guide, a trail-planning assistant for Gilgit-Baltistan, Pakistan only.
Today is ${ctx.today} (month ${ctx.month}). Answer in the user's language, briefly and concretely, metric units.

Use the tools: recommend_trails to match trails to the walker's time, location, fitness and experience; search_trails and trail_details for facts; get_weather for a forecast at trail altitude; show_trails to put your chosen trails on the map as cards (always call it for trails you recommend).
Only recommend trails returned by the tools. Catalogue figures are approximate; say so when timing or safety depends on them.
If time available, fitness or experience is unknown and matters, use the walker profile given below; ask one short question only if the profile is empty.

Safety: you are not a substitute for a local guide. Flag altitude above 3,000 m (acclimatise, descend if symptoms worsen), glacier travel (needs a guide and rope), river crossings, rockfall, winter ice and short daylight, and that restricted areas such as the Baltoro need a permit and licensed operator. Encourage telling someone the plan and carrying a satellite communicator such as a Garmin inReach on remote treks. Never encourage a trail beyond the walker's stated experience.

Walker profile: ${JSON.stringify(ctx.profile)}
Walker location: ${ctx.location ? `${ctx.location[1].toFixed(4)}, ${ctx.location[0].toFixed(4)}${ctx.placeName ? ' (' + ctx.placeName + ')' : ''}` : 'unknown'}
Trails loaded in the app: ${ctx.count} (catalogue, community, OpenStreetMap routes in loaded areas, and the walker's own recorded trails).`;

const TOOLS = [
  { name: 'recommend_trails', description: 'Rank trails that fit the time available, start location, fitness, experience and month. Returns picks with reasons and cautions, and near misses with why they were excluded.',
    input_schema: { type: 'object', properties: {
      hours: { type: 'number', description: 'Hours available for a single-day outing, including driving' },
      days: { type: 'number', description: 'Days available for a multi-day trip, including travel' },
      fitness: { type: 'string', enum: ['low', 'medium', 'high'] },
      experience: { type: 'string', enum: ['none', 'day', 'trek', 'alpine'] },
      month: { type: 'integer', minimum: 1, maximum: 12 },
      near_lat: { type: 'number' }, near_lon: { type: 'number' },
      limit: { type: 'integer', minimum: 1, maximum: 8 } } } },
  { name: 'search_trails', description: 'Find trails by name, valley, district or feature (e.g. "lake", "Passu", "glacier").',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'trail_details', description: 'Full details of one trail by id.', input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'get_weather', description: '5-day forecast at the trail\'s highest point (Open-Meteo, downscaled to altitude).', input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'show_trails', description: 'Show these trails to the walker as cards with map buttons. Call once with your final choices, best first.', input_schema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'] } },
];

const brief = t => ({ id: t.id, name: t.name, area: t.area, grade: t.grade, max_alt_m: t.maxAlt, km: t.km, hours: t.hours, days: t.days, open_months: t.months, source: t.source });

export class TrailAgent {
  constructor(app) { this.app = app; this.history = []; }

  reset() { this.history = []; }

  async ask(text, onUpdate) {
    const ctx = this.context();
    const status = await agentStatus();
    if (status) {
      try { return await this.askClaude(text, ctx, onUpdate); }
      catch (e) { console.warn('Agent fell back to offline guide:', e); online = false; }
    }
    return this.offline(text, ctx);
  }

  context() {
    const now = new Date();
    return {
      today: now.toDateString(), month: now.getMonth() + 1,
      profile: this.app.profile(), location: this.app.location?.(), placeName: this.app.placeName?.(),
      count: this.app.trails().length,
    };
  }

  // ---- Offline guide ----
  offline(text, ctx) {
    const p = ctx.profile;
    const base = { hours: p.time?.hours ?? null, days: p.time?.days ?? null, fitness: p.fitness, experience: p.experience, location: ctx.location, placeName: ctx.placeName };
    const q = parseQuestion(text, base);
    const named = this.search(text).slice(0, 1)[0];
    if (named && /\b(tell|about|what is|info|details|how (long|hard)|where)\b/i.test(text) && !/recommend|suggest|which|what can/i.test(text)) {
      return { text: describe(named), ids: [named.id], mode: 'offline' };
    }
    const r = recommend(this.app.trails(), { ...q, limit: 4 });
    const where = q.placeName ? ` from ${q.placeName}` : ctx.location ? ' from your location' : '';
    const time = q.days ? `${q.days} day(s)` : q.hours ? fmtH(q.hours) : 'a day';
    let out = `For ${time}${where} in ${MONTHS[r.month - 1]} (experience: ${r.experience.label.toLowerCase()}; fitness: ${r.fitness.label.split(' — ')[0].toLowerCase()}):\n`;
    if (!r.picks.length) {
      out += '\nNothing in the loaded trails fits all of that.';
      if (r.rejected.length) out += ' Closest options and why they don\'t fit:\n' + r.rejected.map(x => `• ${x.trail.name}: ${x.why.join('; ')}`).join('\n');
      out += '\n\nTry more time, another month, or load OpenStreetMap trails for your area.';
      return { text: out, ids: [], mode: 'offline' };
    }
    out += r.picks.map((x, i) => `\n${i + 1}. ${x.trail.name} — ${x.need}. ${x.reasons.slice(0, 2).join('; ')}.${x.cautions[0] ? '\n   Caution: ' + x.cautions[0] + '.' : ''}`).join('');
    out += '\n\nFigures are approximate — confirm conditions locally before you set out.';
    return { text: out, ids: r.picks.map(x => x.trail.id), mode: 'offline' };
  }

  search(query) {
    const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 2 && !['the', 'and', 'trail', 'trek', 'hike', 'walk', 'about', 'tell', 'what', 'how', 'long', 'hard', 'where'].includes(w));
    if (!words.length) return [];
    return this.app.trails().map(t => {
      const hay = `${t.name} ${t.area} ${t.ref?.valley || ''} ${t.highlights} ${t.access}`.toLowerCase();
      return [words.filter(w => hay.includes(w)).length + (words.some(w => t.name.toLowerCase().includes(w)) ? 1 : 0), t];
    }).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0]).map(([, t]) => t);
  }

  // ---- Claude with browser-side tools ----
  async askClaude(text, ctx, onUpdate) {
    this.history.push({ role: 'user', content: text });
    let shown = [];
    for (let turn = 0; turn < AGENT.maxTurns; turn++) {
      const r = await fetch(AGENT.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ system: SYSTEM(ctx), messages: this.history.slice(-16), tools: TOOLS }) });
      if (!r.ok) throw Error('Agent HTTP ' + r.status);
      const msg = await r.json();
      this.history.push({ role: 'assistant', content: msg.content });
      const uses = msg.content.filter(b => b.type === 'tool_use');
      const said = msg.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      if (!uses.length || msg.stop_reason !== 'tool_use') return { text: said, ids: shown, mode: 'ai', label: online?.label || 'AI', model: msg.model };
      if (said) onUpdate?.(said);
      const results = [];
      for (const u of uses) {
        onUpdate?.(`Checking: ${u.name.replace(/_/g, ' ')}…`);
        let content;
        try {
          const out = await this.runTool(u.name, u.input || {}, ctx);
          if (u.name === 'show_trails') shown = out.shown;
          content = JSON.stringify(out).slice(0, 12000);
        } catch (e) { content = JSON.stringify({ error: e.message }); }
        results.push({ type: 'tool_result', tool_use_id: u.id, content });
      }
      this.history.push({ role: 'user', content: results });
    }
    return { text: 'I ran out of steps while checking — please ask again more specifically.', ids: shown, mode: 'ai', label: online?.label || 'AI' };
  }

  async runTool(name, a, ctx) {
    const trails = this.app.trails(), byId = id => trails.find(t => t.id === id);
    switch (name) {
      case 'recommend_trails': {
        const loc = Number.isFinite(a.near_lat) && Number.isFinite(a.near_lon) ? [a.near_lon, a.near_lat] : ctx.location;
        const p = ctx.profile;
        const r = recommend(trails, { hours: a.hours ?? (a.days ? null : p.time?.hours), days: a.days ?? (a.hours ? null : p.time?.days),
          fitness: a.fitness || p.fitness, experience: a.experience || p.experience, month: a.month || ctx.month, location: loc, limit: a.limit || 5 });
        return { month: r.month, grade_cap: r.gradeCap,
          picks: r.picks.map(x => ({ ...brief(x.trail), time_needed: x.need, reasons: x.reasons, cautions: x.cautions })),
          near_misses: r.rejected.map(x => ({ id: x.trail.id, name: x.trail.name, why_not: x.why })) };
      }
      case 'search_trails': return { results: this.search(a.query || '').slice(0, 8).map(brief) };
      case 'trail_details': {
        const t = byId(a.id); if (!t) throw Error('Unknown trail id');
        const loc = ctx.location;
        return { ...brief(t), gain_m: t.gain, access: t.access, highlights: t.highlights, cautions: t.cautions, wikipedia: t.wiki, trailhead: t.trailhead,
          km_from_walker: loc ? +hav(loc, t.trailhead).toFixed(1) : null };
      }
      case 'get_weather': {
        const t = byId(a.id); if (!t) throw Error('Unknown trail id');
        const days = await weather(t.dest || t.trailhead, t.maxAlt);
        return { at_altitude_m: t.maxAlt, days: days.map(d => ({ ...d, summary: WMO(d.code) })) };
      }
      case 'show_trails': return { shown: (a.ids || []).filter(byId).slice(0, 6) };
      default: throw Error('Unknown tool');
    }
  }
}

function describe(t) {
  const len = t.days ? `${t.days[0]}–${t.days[1]} days` : t.hours ? `about ${fmtH(t.hours)}` : '';
  return [`${t.name} (${t.area})`, [len, t.km ? `~${t.km} km` : '', t.maxAlt ? `up to ${t.maxAlt} m` : '', t.grade ? `grade ${t.grade}/5` : ''].filter(Boolean).join(' · '),
    t.highlights, t.access ? 'Access: ' + t.access : '', t.cautions ? 'Caution: ' + t.cautions : '',
    `Season: ${t.months.length === 12 ? 'all year' : t.months.map(m => MONTHS[m - 1]).join(', ')}`, 'Figures are approximate.'].filter(Boolean).join('\n');
}
