// Phone GPS trail recorder. Keeps the screen awake, filters poor fixes, autosaves to the
// device every few points so a crash or reload never loses a track, and supports waypoints
// (water, camp, hazard, viewpoint) with notes.

import { kv } from './store.js';
import { hav, uid } from './util.js';

const MAX_ACC = 35;      // metres; worse fixes are ignored
const MIN_STEP = 0.004;  // km between stored points (4 m) unless 30 s pass

export class Recorder {
  constructor(onUpdate) { this.onUpdate = onUpdate; this.reset(); }

  reset() {
    this.state = { id: uid(), status: 'idle', points: [], waypoints: [], km: 0, startedAt: null, elapsed: 0, resumedAt: null, lastFix: null, segments: [0] };
  }

  get supported() { return 'geolocation' in navigator; }

  async restore() {
    const s = await kv.get('recording').catch(() => null);
    if (s && s.points?.length && s.status !== 'idle') { this.state = { ...s, status: 'paused', resumedAt: null }; this.emit(); return true; }
    return false;
  }

  start() {
    if (!this.supported) throw Error('This device has no GPS access in the browser.');
    if (this.state.status === 'idle') { this.reset(); this.state.startedAt = Date.now(); }
    this.state.status = 'recording'; this.state.resumedAt = Date.now();
    if (this.state.points.length) this.state.segments.push(this.state.points.length);
    this.watch = navigator.geolocation.watchPosition(p => this.fix(p), e => this.error(e), { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
    this.lock();
    this.emit(); this.save();
  }

  pause() {
    if (this.state.status !== 'recording') return;
    navigator.geolocation.clearWatch(this.watch);
    this.state.elapsed += Date.now() - this.state.resumedAt; this.state.status = 'paused'; this.state.resumedAt = null;
    this.release(); this.emit(); this.save();
  }

  /** Ends the recording and returns a GeoJSON Feature (or null if too short). */
  async stop() {
    if (this.state.status === 'recording') this.pause();
    const s = this.state;
    await kv.del('recording').catch(() => {});
    const bounds = [...s.segments, s.points.length];
    const parts = []; const times = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      const seg = s.points.slice(bounds[i], bounds[i + 1]);
      if (seg.length > 1) { parts.push(seg.map(p => p[2] != null ? [p[0], p[1], Math.round(p[2] * 10) / 10] : [p[0], p[1]])); seg.forEach(p => times.push(p[3])); }
    }
    this.reset(); this.emit();
    if (!parts.length) return null;
    return {
      feature: { type: 'Feature', id: s.id, geometry: parts.length === 1 ? { type: 'LineString', coordinates: parts[0] } : { type: 'MultiLineString', coordinates: parts },
        properties: { times, source: 'phone', movingMs: s.elapsed, startedAt: s.startedAt } },
      waypoints: s.waypoints,
    };
  }

  discard() { if (this.watch != null) navigator.geolocation.clearWatch(this.watch); this.release(); kv.del('recording').catch(() => {}); this.reset(); this.emit(); }

  addWaypoint(kind, note) {
    const f = this.state.lastFix; if (!f) throw Error('Waiting for a GPS fix…');
    this.state.waypoints.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [f[0], f[1]] }, properties: { name: kind, desc: note || '', time: Date.now() } });
    this.emit(); this.save();
  }

  fix(pos) {
    const { longitude, latitude, altitude, accuracy } = pos.coords;
    const pt = [longitude, latitude, altitude ?? null, pos.timestamp || Date.now(), accuracy];
    this.state.lastFix = pt; this.state.accuracy = accuracy;
    if (accuracy > MAX_ACC) { this.emit(); return; }
    const pts = this.state.points, prev = pts.at(-1);
    const newSeg = this.state.segments.at(-1) === pts.length;
    if (prev && !newSeg) {
      const d = hav(prev, pt);
      if (d < MIN_STEP && pt[3] - prev[3] < 30000) { this.emit(); return; }
      if (d / Math.max(1, (pt[3] - prev[3]) / 3.6e6) > 40) { this.emit(); return; } // >40 km/h jump: GPS glitch on foot
      this.state.km += d;
    }
    pts.push(pt);
    this.emit();
    if (pts.length % 5 === 0) this.save();
  }

  error(e) { this.state.gpsError = e.code === 1 ? 'Location permission denied — allow location for this site in your browser settings.' : e.message; this.emit(); }

  elapsed() { return this.state.elapsed + (this.state.resumedAt ? Date.now() - this.state.resumedAt : 0); }

  async lock() {
    try { this.wake = await navigator.wakeLock?.request('screen'); } catch { this.wake = null; }
    if (!this._vis) { this._vis = () => { if (document.visibilityState === 'visible' && this.state.status === 'recording') this.lock(); }; document.addEventListener('visibilitychange', this._vis); }
  }
  release() { this.wake?.release?.().catch(() => {}); this.wake = null; }

  save() { const { lastFix, ...s } = this.state; kv.set('recording', s).catch(() => {}); }
  emit() { this.onUpdate?.(this.state, this); }
}
