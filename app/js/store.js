// IndexedDB storage for the user's trail library, the in-progress recording and a data cache.
// Everything stays on the device unless the user exports or submits it.

const DB_NAME = 'karakoram-trails', VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('trails')) db.createObjectStore('trails', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode), s = t.objectStore(store);
    const req = fn(s);
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
  });
}

export const trails = {
  all: () => tx('trails', 'readonly', s => s.getAll()).then(r => (r || []).sort((a, b) => (b.properties.created || 0) - (a.properties.created || 0))),
  put: f => tx('trails', 'readwrite', s => s.put(f)),
  del: id => tx('trails', 'readwrite', s => s.delete(id)),
};

export const kv = {
  get: k => tx('kv', 'readonly', s => s.get(k)),
  set: (k, v) => tx('kv', 'readwrite', s => s.put(v, k)),
  del: k => tx('kv', 'readwrite', s => s.delete(k)),
};

// Small synchronous settings in localStorage (profile, custom sources, UI choices).
export const prefs = {
  get(k, d) { try { const v = localStorage.getItem('kt.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('kt.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
