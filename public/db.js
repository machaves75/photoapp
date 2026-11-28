/* =========================================================
   db.js — IndexedDB v3
   - Store "photos": { id, blob, thumb, timestamp, order }
   - Migração de v2 (sem thumb): gera thumbnails no upgrade
   - Persistência: pede navigator.storage.persist() na 1ª escrita
   ========================================================= */
(function (global) {
  'use strict';

  const DB_NAME = 'photoapp';
  const DB_VERSION = 3;
  const STORE = 'photos';
  const LEGACY_LS_KEY = 'photoapp.photos.v1';
  const THUMB_SIZE = 320;
  const THUMB_QUALITY = 0.7;

  let dbPromise = null;
  let persistRequested = false;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (evt) => {
        const db = evt.target.result;
        const oldVersion = evt.oldVersion;

        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'id' });
          store.createIndex('order', 'order');
          store.createIndex('timestamp', 'timestamp');
        } else if (oldVersion < 3) {
          // v2 → v3: gera thumbnails para registros existentes
          const tx = evt.target.transaction;
          const store = tx.objectStore(STORE);
          const cursorReq = store.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor) return;
            const rec = cursor.value;
            if (!rec.thumb && rec.blob) {
              makeThumbBlob(rec.blob).then((thumb) => {
                if (thumb) {
                  rec.thumb = thumb;
                  cursor.update(rec);
                }
              });
            }
            cursor.continue();
          };
        }
      };

      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  // ---------- Thumbnail ----------
  function makeThumbBlob(blob) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, THUMB_SIZE / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          c.toBlob((tb) => {
            URL.revokeObjectURL(url);
            resolve(tb);
          }, 'image/jpeg', THUMB_QUALITY);
        } catch (err) {
          URL.revokeObjectURL(url);
          resolve(null);
        }
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  }

  // ---------- Persistência de cota ----------
  async function ensurePersist() {
    if (persistRequested) return;
    persistRequested = true;
    if (navigator.storage && navigator.storage.persist) {
      try {
        const already = await navigator.storage.persisted();
        if (!already) {
          const granted = await navigator.storage.persist();
          console.log('Persistência de armazenamento:', granted ? 'concedida ✅' : 'negada ⚠️');
        }
      } catch (e) { console.warn('persist() falhou', e); }
    }
  }

  // ---------- Helpers de transação ----------
  async function tx(mode, fn) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const s = t.objectStore(STORE);
      let result;
      try { result = fn(s); } catch (e) { reject(e); return; }
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Transação abortada'));
    });
  }

  // ---------- API ----------
  const DB = {
    async addPhoto({ blob, timestamp }) {
      await ensurePersist();
      const thumb = await makeThumbBlob(blob);
      const id = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now() + Math.random());
      await tx('readwrite', (store) => {
        const orderReq = store.index('order').openCursor(null, 'prev');
        orderReq.onsuccess = () => {
          const cursor = orderReq.result;
          const nextOrder = cursor ? (cursor.value.order ?? 0) + 1 : 0;
          store.add({
            id, blob, thumb,
            timestamp: timestamp || new Date().toISOString(),
            order: nextOrder,
          });
        };
      });
      return id;
    },

    async getAll() {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const r = db.transaction(STORE, 'readonly')
                   .objectStore(STORE).index('order').getAll();
        r.onsuccess = () => resolve(r.result || []);
        r.onerror = () => reject(r.error);
      });
    },

    async getById(id) {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const r = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => reject(r.error);
      });
    },

    async getByDateRange(from, to) {
      const all = await this.getAll();
      return all.filter(p => {
        const t = new Date(p.timestamp);
        if (from && t < from) return false;
        if (to && t > to) return false;
        return true;
      });
    },

    async reorderByIds(orderedIds) {
      if (!orderedIds.length) return;
      await tx('readwrite', (store) => {
        orderedIds.forEach((id, i) => {
          const g = store.get(id);
          g.onsuccess = () => {
            const obj = g.result;
            if (obj) { obj.order = i; store.put(obj); }
          };
        });
      });
    },

    async deletePhoto(id) { await tx('readwrite', s => s.delete(id)); },
    async clearAll()      { await tx('readwrite', s => s.clear()); },

    async replaceAll(photos) {
      await ensurePersist();
      await tx('readwrite', (store) => {
        store.clear();
        photos.forEach((p, i) => store.add({ ...p, order: i }));
      });
    },

    async mergePhotos(photos) {
      const existing = await this.getAll();
      const ids = new Set(existing.map(p => p.id));
      const add = photos.filter(p => !ids.has(p.id));
      if (!add.length) return 0;
      await ensurePersist();
      const base = existing.length;
      await tx('readwrite', (store) => {
        add.forEach((p, i) => store.add({ ...p, order: base + i }));
      });
      return add.length;
    },

    async count() {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const r = db.transaction(STORE, 'readonly').objectStore(STORE).count();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    },

    async migrateFromLocalStorage() {
      const raw = localStorage.getItem(LEGACY_LS_KEY);
      if (!raw) return { migrated: 0 };
      let arr = [];
      try { arr = JSON.parse(raw); } catch { arr = []; }
      if (!Array.isArray(arr) || !arr.length) {
        localStorage.removeItem(LEGACY_LS_KEY);
        return { migrated: 0 };
      }
      const photos = [];
      for (const p of arr) {
        if (!p || typeof p.dataUrl !== 'string') continue;
        const blob = dataUrlToBlob(p.dataUrl);
        if (!blob) continue;
        photos.push({
          id: p.id || ((crypto.randomUUID && crypto.randomUUID()) || String(Date.now() + Math.random())),
          blob,
          thumb: await makeThumbBlob(blob),
          timestamp: p.timestamp || new Date().toISOString(),
        });
      }
      if (photos.length) await this.replaceAll(photos);
      localStorage.removeItem(LEGACY_LS_KEY);
      return { migrated: photos.length };
    },

    async exportToJSON() {
      const all = await this.getAll();
      const out = [];
      for (const p of all) {
        out.push({
          id: p.id, timestamp: p.timestamp, order: p.order,
          dataUrl: await blobToDataUrl(p.blob),
        });
      }
      return {
        app: 'PhotoApp', version: 3, storage: 'indexeddb',
        exportedAt: new Date().toISOString(), photos: out,
      };
    },

    async importFromPayload(payload) {
      const raw = Array.isArray(payload) ? payload : payload.photos;
      if (!Array.isArray(raw)) throw new Error('Backup inválido.');
      const photos = [];
      for (const p of raw) {
        if (!p) continue;
        let blob = null;
        if (typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/')) {
          blob = dataUrlToBlob(p.dataUrl);
        }
        if (!blob) continue;
        photos.push({
          id: p.id || ((crypto.randomUUID && crypto.randomUUID()) || String(Date.now() + Math.random())),
          blob,
          thumb: await makeThumbBlob(blob),
          timestamp: p.timestamp || new Date().toISOString(),
        });
      }
      return photos;
    },
  };

  // ---------- Utils ----------
  function dataUrlToBlob(dataUrl) {
    try {
      const [header, b64] = dataUrl.split(',');
      const mime = /data:([^;]+);/.exec(header)?.[1] || 'image/jpeg';
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    } catch { return null; }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }

  DB.estimateUsage = async function () {
    if (!navigator.storage || !navigator.storage.estimate) return null;
    try { return await navigator.storage.estimate(); } catch { return null; }
  };
  DB.requestPersist = ensurePersist;

  global.PhotoDB = DB;
})(window);