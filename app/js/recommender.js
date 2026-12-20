// Offline trail matcher: ranks trails by the walker's time, location, fitness, experience
// and the season. The AI agent calls this as a tool; without the agent it answers directly.

import { hav, fmtH } from './util.js';

export const FITNESS = [
  { id: 'low', label: 'Gentle — rarely hike', factor: 1.35, gradeCap: 2 },
  { id: 'medium', label: 'Fit — regular walks or sport', factor: 1, gradeCap: 4 },
  { id: 'high', label: 'Very fit — run, climb, carry loads', factor: 0.85, gradeCap: 5 },
];
export const EXPERIENCE = [
  { id: 'none', label: 'New to mountain trails', gradeCap: 2, altCap: 3500 },
  { id: 'day', label: 'Day hikes on rough trails', gradeCap: 3, altCap: 4200 },
  { id: 'trek', label: 'Multi-day treks at altitude', gradeCap: 4, altCap: 5000 },
  { id: 'alpine', label: 'Glacier travel, roped / alpine', gradeCap: 5, altCap: 7000 },
];
export const TIME = [
  { id: 'h3', label: '2–3 hours', hours: 3 },
  { id: 'h6', label: 'Half day', hours: 6 },
  { id: 'd1', label: 'Full day', hours: 11 },
  { id: 'd2', label: 'Weekend (2 days)', days: 2 },
  { id: 'd4', label: '3–5 days', days: 5 },
  { id: 'd8', label: 'About a week', days: 8 },
  { id: 'd16', label: 'Two weeks or more', days: 16 },
];

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthsText = m => m.length === 12 ? 'all year' : `${MONTHS[m[0] - 1]}–${MONTHS[m.at(-1) - 1]}`;

// Towns and villages the matcher understands as "where I am".
export const PLACES = {
  karimabad: [74.66, 36.32], hunza: [74.66, 36.32], aliabad: [74.63, 36.31], altit: [74.68, 36.317], gulmit: [74.86, 36.39],
  passu: [74.889, 36.483], sost: [74.81, 36.69], shimshal: [75.33, 36.43], nagar: [74.73, 36.22], minapin: [74.585, 36.183],
  hopar: [74.765, 36.205], gilgit: [74.31, 35.92], naltar: [74.185, 36.165], jaglot: [74.6, 35.68], chilas: [74.1, 35.42],
  'raikot': [74.597, 35.488], astore: [74.857, 35.366], skardu: [75.63, 35.3], shigar: [75.74, 35.42], askole: [75.815, 35.682],
  khaplu: [76.33, 35.16], hushe: [76.37, 35.43], gupis: [73.4, 36.23], phander: [72.945, 36.165], ghizer: [73.4, 36.23], deosai: [75.4, 35.0],
};

/** Normalise any trail source into the shape the matcher uses. */
export function normalise(t) {
  const hours = t.hours ? (t.hours[0] + t.hours[1]) / 2 : null;
  const days = t.days ? t.days : null;
  return {
    id: t.id, name: t.name, area: t.area || '', trailhead: t.trailhead, dest: t.dest, grade: t.grade ?? null,
    hours, days, maxAlt: t.max_alt_m ?? null, gain: t.gain_m ?? null, km: t.distance_km ?? null,
    months: t.months || [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], type: t.type, source: t.source || 'Catalogue',
    cautions: t.cautions || '', highlights: t.highlights || '', access: t.access || '', wiki: t.wiki || null, ref: t,
  };
}

const roadHours = (a, b) => (a && b ? hav(a, b) * 1.45 / 32 : 0);

export function recommend(trails, q) {
  const fit = FITNESS.find(f => f.id === q.fitness) || FITNESS[1];
  const exp = EXPERIENCE.find(e => e.id === q.experience) || EXPERIENCE[1];
  const month = q.month || new Date().getMonth() + 1;
  const budgetH = q.hours ?? null, budgetD = q.days ?? (budgetH ? null : 1);
  const gradeCap = Math.min(fit.gradeCap, exp.gradeCap);
  const picks = [], rejected = [];

  for (const t of trails) {
    const why = [], reasons = [], cautions = [];
    const travel = roadHours(q.location, t.trailhead);
    if (t.grade != null && t.grade > gradeCap) why.push(`grade ${t.grade} is above what fits your ${exp.gradeCap < fit.gradeCap ? 'experience' : 'fitness'} (max ${gradeCap})`);
    if (t.maxAlt != null && t.maxAlt > exp.altCap) why.push(`reaches ${t.maxAlt} m — needs more altitude experience`);
    if (!t.months.includes(month)) why.push(`out of season in ${MONTHS[month - 1]} (open ${monthsText(t.months)})`);

    let needH = null, needD = null;
    if (t.days) {
      needD = Math.ceil(t.days[0] * fit.factor + (travel * 2) / 9);
      if (budgetH && !budgetD) why.push(`needs ${t.days[0]}–${t.days[1]} days`);
      else if (needD > budgetD) why.push(`needs about ${needD} days including travel; you have ${budgetD}`);
    } else {
      needH = (t.hours ?? 4) * fit.factor + travel * 2;
      const limit = budgetH ?? budgetD * 11;
      if (needH > limit) why.push(`needs about ${fmtH(needH)} including ${fmtH(travel * 2)} of driving; you have ${budgetH ? fmtH(budgetH) : budgetD + ' day(s)'}`);
    }
    if (why.length) { rejected.push({ trail: t, why }); continue; }

    if (q.location) reasons.push(travel < 0.4 ? 'starts close to you' : `about ${fmtH(travel)} by road from you`);
    reasons.push(needD ? `${t.days[0]}–${t.days[1]} days on trail` : `about ${fmtH((t.hours ?? 4) * fit.factor)} walking at your pace`);
    if (t.highlights) reasons.push(t.highlights);
    if (t.maxAlt > 3000) cautions.push(`altitude ${t.maxAlt} m — ascend gradually; descend if headache, nausea or confusion`);
    if (t.cautions) cautions.push(t.cautions);
    if ([11, 12, 1, 2, 3].includes(month)) cautions.push('winter: short daylight, ice and sub-zero nights');

    const used = needD ? needD / budgetD : needH / (budgetH ?? budgetD * 11);
    const score = 100 - travel * 4 - Math.abs((t.grade ?? 2) - gradeCap) * 5 + used * 20 + (t.source === 'Catalogue' ? 3 : 0);
    picks.push({ trail: t, score, reasons, cautions, need: needD ? `${needD} day(s) incl. travel` : `${fmtH(needH)} incl. travel` });
  }
  picks.sort((a, b) => b.score - a.score);
  rejected.sort((a, b) => a.why.length - b.why.length);
  return { picks: picks.slice(0, q.limit || 5), rejected: rejected.slice(0, 4), month, gradeCap, fitness: fit, experience: exp };
}

/** Pull time, fitness, experience and place out of a free-text question (offline mode). */
export function parseQuestion(text, base = {}) {
  const s = text.toLowerCase(), q = { ...base };
  let m;
  if ((m = /(\d+(?:\.\d+)?)\s*(?:-|to)?\s*(\d+)?\s*(hours?|hrs?|h\b)/.exec(s))) { q.hours = +(m[2] || m[1]); q.days = null; }
  else if ((m = /(\d+)\s*(?:-|to)?\s*(\d+)?\s*(days?|nights?)/.exec(s))) { q.days = +(m[2] || m[1]) + (/night/.test(m[3]) ? 1 : 0); q.hours = null; }
  else if (/half[- ]day|morning|afternoon|evening/.test(s)) { q.hours = 6; q.days = null; }
  else if (/full day|one day|a day|day hike|day trip/.test(s)) { q.hours = 11; q.days = null; }
  else if (/weekend/.test(s)) { q.days = 2; q.hours = null; }
  else if (/two weeks|fortnight/.test(s)) { q.days = 16; q.hours = null; }
  else if (/a week|one week/.test(s)) { q.days = 8; q.hours = null; }
  if (/beginner|first time|never|unfit|not fit|easy|kids|children|family|elderly|gentle/.test(s)) { q.fitness = q.fitness === 'high' ? 'medium' : 'low'; q.experience = 'none'; }
  if (/very fit|athlete|runner|ultra|marathon|strong/.test(s)) q.fitness = 'high';
  if (/glacier|crevasse|rope|alpine|mountaineer|climber/.test(s)) q.experience = 'alpine';
  else if (/trek(ked|king)? before|multi-?day|altitude experience|acclimati/.test(s)) q.experience = 'trek';
  for (const [k, v] of Object.entries(PLACES)) if (new RegExp('\\b' + k + '\\b').test(s)) { q.location = v; q.placeName = k[0].toUpperCase() + k.slice(1); break; }
  const mm = /\b(?:in|during|for|next|early|late|mid)[- ](jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.exec(s);
  if (mm) q.month = MONTHS.findIndex(x => x.toLowerCase() === mm[1]) + 1;
  return q;
}
