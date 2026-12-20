// Track file formats: GPX, TCX, KML, GeoJSON and Garmin FIT (decoded in the browser),
// plus GPX export that Garmin Connect and Garmin devices accept as courses.

import { fc } from './util.js';

/** Parse a File into { lines: [Feature], points: [Feature], meta }. Coordinates are [lon, lat, ele?]; times in props.times. */
export async function parseTrackFile(file) {
  const name = file.name.replace(/\.[^.]+$/, '');
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'fit') return decodeFIT(await file.arrayBuffer(), name);
  const text = await file.text();
  if (ext === 'geojson' || ext === 'json') return fromGeoJSON(JSON.parse(text), name);
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (xml.querySelector('parsererror')) throw Error('This file is not valid XML.');
  const root = xml.documentElement.localName;
  if (root === 'gpx') return fromGPX(xml, name);
  if (root === 'TrainingCenterDatabase') return fromTCX(xml, name);
  if (root === 'kml') return fromKML(xml, name);
  throw Error('Unsupported file. Use GPX, FIT, TCX, KML or GeoJSON.');
}

const okLL = (lon, lat) => Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90 && !(lon === 0 && lat === 0);
const kids = (el, tag) => [...el.getElementsByTagNameNS('*', tag)];
const txt = (el, tag) => kids(el, tag)[0]?.textContent?.trim();

function lineFeature(parts, times, props) {
  parts = parts.filter(p => p.length > 1);
  if (!parts.length) return null;
  const geometry = parts.length === 1 ? { type: 'LineString', coordinates: parts[0] } : { type: 'MultiLineString', coordinates: parts };
  return { type: 'Feature', geometry, properties: { ...props, times: times?.some(Boolean) ? times : undefined } };
}

function fromGPX(xml, fallback) {
  const lines = [], points = [];
  const docName = txt(xml.documentElement, 'name') || fallback;
  const creator = xml.documentElement.getAttribute('creator') || '';
  for (const [cont, seg, pt] of [['trk', 'trkseg', 'trkpt'], ['rte', null, 'rtept']]) {
    for (const t of kids(xml, cont)) {
      const segs = seg ? kids(t, seg) : [t], parts = [], times = [];
      for (const s of segs) {
        const c = [];
        for (const p of kids(s, pt)) {
          const lon = +p.getAttribute('lon'), lat = +p.getAttribute('lat');
          if (!okLL(lon, lat)) continue;
          const e = parseFloat(txt(p, 'ele')); c.push(Number.isFinite(e) ? [lon, lat, e] : [lon, lat]);
          const tm = txt(p, 'time'); times.push(tm ? Date.parse(tm) : null);
        }
        parts.push(c);
      }
      const f = lineFeature(parts, times, { name: txt(t, 'name') || docName, desc: txt(t, 'desc'), creator: creator || undefined, link: kids(xml, 'link')[0]?.getAttribute('href') || undefined });
      if (f) lines.push(f);
    }
  }
  for (const w of kids(xml, 'wpt')) {
    const lon = +w.getAttribute('lon'), lat = +w.getAttribute('lat');
    if (okLL(lon, lat)) points.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { name: txt(w, 'name') || 'Waypoint', desc: txt(w, 'desc') || txt(w, 'cmt') } });
  }
  return { lines, points, meta: { name: docName, format: 'GPX' } };
}

function fromTCX(xml, fallback) {
  const lines = [];
  for (const blk of [...kids(xml, 'Activity'), ...kids(xml, 'Course')]) {
    const c = [], times = [];
    for (const tp of kids(blk, 'Trackpoint')) {
      const lat = parseFloat(txt(tp, 'LatitudeDegrees')), lon = parseFloat(txt(tp, 'LongitudeDegrees'));
      if (!okLL(lon, lat)) continue;
      const e = parseFloat(txt(tp, 'AltitudeMeters')); c.push(Number.isFinite(e) ? [lon, lat, e] : [lon, lat]);
      const tm = txt(tp, 'Time'); times.push(tm ? Date.parse(tm) : null);
    }
    const f = lineFeature([c], times, { name: txt(blk, 'Name') || fallback });
    if (f) lines.push(f);
  }
  return { lines, points: [], meta: { name: fallback, format: 'TCX' } };
}

function fromKML(xml, fallback) {
  const lines = [], points = [];
  const parseCoords = s => s.trim().split(/\s+/).map(t => t.split(',').map(Number)).filter(([lon, lat]) => okLL(lon, lat)).map(([lon, lat, e]) => Number.isFinite(e) ? [lon, lat, e] : [lon, lat]);
  for (const pm of kids(xml, 'Placemark')) {
    const name = txt(pm, 'name') || fallback, desc = txt(pm, 'description');
    const ls = kids(pm, 'LineString').map(l => parseCoords(txt(l, 'coordinates') || ''));
    const gx = kids(pm, 'Track').map(t => kids(t, 'coord').map(c => c.textContent.trim().split(/\s+/).map(Number)).filter(([lon, lat]) => okLL(lon, lat)));
    const f = lineFeature([...ls, ...gx], null, { name, desc });
    if (f) lines.push(f);
    for (const p of kids(pm, 'Point')) { const c = parseCoords(txt(p, 'coordinates') || '')[0]; if (c) points.push({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: { name, desc } }); }
  }
  return { lines, points, meta: { name: txt(xml.documentElement, 'name') || fallback, format: 'KML' } };
}

function fromGeoJSON(gj, fallback) {
  const feats = gj.type === 'FeatureCollection' ? gj.features : gj.type === 'Feature' ? [gj] : [{ type: 'Feature', geometry: gj, properties: {} }];
  const lines = [], points = [];
  for (const f of feats) {
    const t = f?.geometry?.type, props = { name: fallback, ...(f.properties || {}) };
    if (t === 'LineString' || t === 'MultiLineString') lines.push({ type: 'Feature', geometry: f.geometry, properties: props });
    else if (t === 'Point') points.push({ type: 'Feature', geometry: f.geometry, properties: props });
  }
  return { lines, points, meta: { name: gj.name || fallback, format: 'GeoJSON' } };
}

// ---------- Garmin FIT ----------
// Minimal decoder for the messages trails need: file_id (0), session (18), record (20),
// course (31), course_point (32). Handles compressed timestamps, developer fields and both endians.

const FIT_EPOCH = Date.UTC(1989, 11, 31);
const SEMI = 180 / 2 ** 31;
const SPORTS = { 0: 'generic', 1: 'running', 2: 'cycling', 11: 'walking', 17: 'hiking', 31: 'rock climbing', 13: 'alpine skiing', 12: 'cross-country skiing', 16: 'mountaineering' };

export function decodeFIT(buf, fallback = 'Garmin activity') {
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  const hs = u8[0];
  if (buf.byteLength < 12 || String.fromCharCode(...u8.slice(8, 12)) !== '.FIT') throw Error('Not a FIT file.');
  const end = Math.min(buf.byteLength, hs + dv.getUint32(4, true));
  const defs = {};
  let p = hs, lastTs = 0, fileType = null, sport = null, courseName = null;
  const pts = [], times = [], hr = [], points = [];

  const readVal = (off, size, base, le) => {
    switch (base & 0x1f) {
      case 0: case 2: case 10: case 13: return size === 1 ? u8[off] : null;
      case 1: return size === 1 ? dv.getInt8(off) : null;
      case 3: return size === 2 ? dv.getInt16(off, le) : null;
      case 4: case 11: return size === 2 ? dv.getUint16(off, le) : null;
      case 5: return size === 4 ? dv.getInt32(off, le) : null;
      case 6: case 12: return size === 4 ? dv.getUint32(off, le) : null;
      case 7: { let s = ''; for (let i = 0; i < size && u8[off + i]; i++) s += String.fromCharCode(u8[off + i]); try { return decodeURIComponent(escape(s)); } catch { return s; } }
      case 8: return size === 4 ? dv.getFloat32(off, le) : null;
      case 9: return size === 8 ? dv.getFloat64(off, le) : null;
      default: return null;
    }
  };
  const invalid = (v, base) => v == null || (base === 0x85 && v === 0x7fffffff) || (base === 0x86 && v === 0xffffffff) || (base === 0x84 && v === 0xffff) || ((base === 0x02 || base === 0x00) && v === 0xff);

  while (p < end) {
    const h = u8[p++];
    if (h & 0x80) { // compressed timestamp data message
      const local = (h >> 5) & 3, off = h & 0x1f;
      lastTs = (lastTs & ~0x1f) + off + (off >= (lastTs & 0x1f) ? 0 : 0x20);
      p = readData(local, lastTs);
      continue;
    }
    const local = h & 0x0f;
    if (h & 0x40) { // definition message
      const le = u8[p + 1] === 0, gnum = dv.getUint16(p + 2, le), n = u8[p + 4];
      let q = p + 5; const fields = []; let size = 0;
      for (let i = 0; i < n; i++, q += 3) { fields.push([u8[q], u8[q + 1], u8[q + 2]]); size += u8[q + 1]; }
      if (h & 0x20) { const nd = u8[q++]; for (let i = 0; i < nd; i++, q += 3) size += u8[q + 1]; }
      defs[local] = { le, gnum, fields, size };
      p = q;
    } else p = readData(local, null);
  }

  function readData(local, ts) {
    const d = defs[local];
    if (!d) throw Error('Corrupt FIT file (data before definition).');
    let q = p; const m = {};
    for (const [num, size, base] of d.fields) { const v = readVal(q, size, base, d.le); if (!invalid(v, base)) m[num] = v; q += size; }
    const endPos = p + d.size;
    if (m[253] != null) lastTs = m[253];
    const t = m[253] ?? ts;
    if (d.gnum === 0) fileType = m[0];
    else if (d.gnum === 18 && m[5] != null) sport = SPORTS[m[5]] || 'sport ' + m[5];
    else if (d.gnum === 31 && m[5]) courseName = m[5];
    else if (d.gnum === 20 && m[0] != null && m[1] != null) {
      const lat = m[0] * SEMI, lon = m[1] * SEMI;
      const alt = m[78] != null ? m[78] / 5 - 500 : m[2] != null ? m[2] / 5 - 500 : null;
      if (okLL(lon, lat)) { pts.push(alt != null ? [lon, lat, +alt.toFixed(1)] : [lon, lat]); times.push(t != null ? FIT_EPOCH + t * 1000 : null); hr.push(m[3] ?? null); }
    } else if (d.gnum === 32 && m[2] != null && m[3] != null) {
      const lat = m[2] * SEMI, lon = m[3] * SEMI;
      if (okLL(lon, lat)) points.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { name: m[6] || 'Course point' } });
    }
    return endPos;
  }

  const name = courseName || (sport ? `${fallback} (${sport})` : fallback);
  const f = lineFeature([pts], times, { name, sport, garminFile: fileType === 6 ? 'course' : fileType === 4 ? 'activity' : 'fit', hr: hr.some(v => v != null) ? hr : undefined });
  if (!f) throw Error('No GPS positions in this FIT file (indoor activity?).');
  return { lines: [f], points, meta: { name, format: 'FIT', sport } };
}

// ---------- Export ----------
const x = s => String(s ?? '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

/** GPX 1.1 with a track (Garmin Connect "Import course" and device NewFiles both accept it). */
export function toGPX(feature, waypoints = []) {
  const p = feature.properties || {}, g = feature.geometry;
  const parts = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
  let ti = 0;
  const segs = parts.map(part => '<trkseg>' + part.map(c => {
    const t = p.times?.[ti++];
    return `<trkpt lat="${c[1].toFixed(6)}" lon="${c[0].toFixed(6)}">${c[2] != null ? `<ele>${(+c[2]).toFixed(1)}</ele>` : ''}${t ? `<time>${new Date(t).toISOString()}</time>` : ''}</trkpt>`;
  }).join('') + '</trkseg>').join('\n');
  const wpts = waypoints.map(w => `<wpt lat="${w.geometry.coordinates[1].toFixed(6)}" lon="${w.geometry.coordinates[0].toFixed(6)}"><name>${x(w.properties.name)}</name>${w.properties.desc ? `<desc>${x(w.properties.desc)}</desc>` : ''}</wpt>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Karakoram Trails" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${x(p.name)}</name><desc>${x(p.notes || p.desc || '')}</desc></metadata>
${wpts}
<trk><name>${x(p.name)}</name><type>hiking</type>
${segs}
</trk>
</gpx>`;
}

export function toGeoJSON(features) {
  return JSON.stringify(fc(features.map(f => ({ type: 'Feature', geometry: f.geometry, properties: { ...f.properties, times: undefined, hr: undefined } }))));
}

export const fileSlug = s => (String(s || 'trail').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'trail');
