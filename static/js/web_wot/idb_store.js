/**
 * IndexedDB storage for GitHub Pages pure-browser mode:
 * persists uploaded decal PNGs, saved skin projects, and last-used WoT FileSystemDirectoryHandle.
 */

const DB_NAME = 'wot-skin-studio-db';
const DB_VERSION = 1;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('decals')) {
        db.createObjectStore('decals', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('projects')) {
        db.createObjectStore('projects', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txRun(storeName, mode, fn) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

export const idbStore = {
  // Meta (directory handle, etc.)
  async getMeta(key) {
    const row = await txRun('meta', 'readonly', (s) => s.get(key));
    return row ? row.value : null;
  },
  async setMeta(key, value) {
    await txRun('meta', 'readwrite', (s) => s.put({ key, value }));
  },

  // Decals: { id, name, width, height, blob, createdAt }
  async listDecals() {
    const rows = await txRun('decals', 'readonly', (s) => s.getAll());
    rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return rows;
  },
  async putDecal(record) {
    await txRun('decals', 'readwrite', (s) => s.put(record));
  },
  async deleteDecal(id) {
    await txRun('decals', 'readwrite', (s) => s.delete(id));
  },

  // Projects: { id, name, tankKey, tankName, assembly, basePaint, decals, manualExclusions, updatedAt }
  async listProjects() {
    const rows = await txRun('projects', 'readonly', (s) => s.getAll());
    rows.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return rows;
  },
  async getProject(id) {
    return txRun('projects', 'readonly', (s) => s.get(id));
  },
  async putProject(record) {
    await txRun('projects', 'readwrite', (s) => s.put(record));
  },
  async deleteProject(id) {
    await txRun('projects', 'readwrite', (s) => s.delete(id));
  },
};
