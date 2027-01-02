/**
 * Media Manifest Hub — Extension Shared IndexedDB Store
 *
 * Shared between `background.js` (Service Worker / background script) and
 * built-in `picker.html` (same extension origin). Handles large manifests
 * (>10 MB) cleanly without hitting `chrome.storage.local` quotas, and keeps
 * a per-account ledger of downloaded IDs for Pure Extension incremental mode.
 */
(function (root) {
  'use strict';

  const DB_NAME = 'mmh_ext_db_v1';
  const DB_VERSION = 1;
  const STORE_MANIFESTS = 'manifests';
  const STORE_DOWNLOADED = 'downloaded';
  const MAX_MANIFESTS = 15;

  const PLATFORM_ALIASES = {
    instagram: 'instagram',
    ig: 'instagram',
    x: 'x',
    twitter: 'x',
    pinterest: 'pinterest',
    pin: 'pinterest',
    pixiv: 'pixiv',
  };

  const PLATFORM_TAGS = {
    instagram: { tag: 'IG', defaultUser: 'instagram_user' },
    x: { tag: 'X', defaultUser: 'x_user' },
    pinterest: { tag: 'Pin', defaultUser: 'pinterest_user' },
    pixiv: { tag: 'Pixiv', defaultUser: 'pixiv_user' },
  };

  // In-memory fallback when IndexedDB is absent (e.g. minimal Node tests)
  const memManifests = new Map();
  const memDownloaded = new Map();
  let dbPromise = null;

  function normalizePlatform(val) {
    const k = String(val || '').trim().toLowerCase();
    return PLATFORM_ALIASES[k] || 'instagram';
  }

  function sanitizeUsername(name, fallback = 'archive') {
    const cleaned = String(name || '')
      .trim()
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .replace(/^\.+|\.+$/g, '');
    return cleaned || fallback;
  }

  function makeDownloadKey(platform, username) {
    const plat = normalizePlatform(platform);
    const def = (PLATFORM_TAGS[plat] || PLATFORM_TAGS.instagram).defaultUser;
    return `${plat}:${sanitizeUsername(username, def).toLowerCase()}`;
  }

  function summarizeManifestLabel(data) {
    const plat = normalizePlatform(data?.platform);
    const cfg = PLATFORM_TAGS[plat] || PLATFORM_TAGS.instagram;
    const tag = cfg.tag;
    const user = String(data?.username || cfg.defaultUser);
    const mode = String(data?.archive_mode || 'profile').toLowerCase();
    const posts = Array.isArray(data?.posts) ? data.posts : [];

    if (plat === 'instagram' && mode === 'saved') {
      const cols = Array.from(new Set(posts.map((p) => String(p?.collection_name || '').trim()).filter(Boolean)));
      if (cols.length === 1) return `[${tag}] @${user} · Saved (${cols[0]})`;
      if (cols.length > 1) return `[${tag}] @${user} · Saved (${cols.length} cols)`;
      return `[${tag}] @${user} · Saved`;
    }
    if (plat === 'x' && mode === 'likes') return `[${tag}] Likes`;
    if (plat === 'x' && (mode === 'bookmarks' || mode === 'bookmark' || mode === 'saved')) {
      const cols = Array.from(
        new Set(posts.map((p) => String(p?.collection_name || p?.folder_name || '').trim()).filter(Boolean))
      );
      if (cols.length === 1) return `[${tag}] @${user} · Bookmarks (${cols[0]})`;
      if (cols.length > 1) return `[${tag}] @${user} · Bookmarks (${cols.length} folders)`;
      return `[${tag}] @${user} · Bookmarks`;
    }
    if (plat === 'pinterest') {
      const boards = Array.from(
        new Set(posts.map((p) => String(p?.board_name || p?.collection_name || '').trim()).filter(Boolean))
      );
      if (boards.length === 1) return `[${tag}] @${user} · ${boards[0]}`;
      if (boards.length > 1) return `[${tag}] @${user} · ${boards.length} boards`;
    }
    if (plat === 'pixiv') {
      if (mode === 'bookmarks') return `[${tag}] Bookmarks (${user})`;
      return `[${tag}] ${user}`;
    }
    return `[${tag}] @${user}`;
  }

  function hasIDB() {
    return typeof indexedDB !== 'undefined' && indexedDB && typeof indexedDB.open === 'function';
  }

  function openDb() {
    if (!hasIDB()) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_MANIFESTS)) {
            db.createObjectStore(STORE_MANIFESTS, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_DOWNLOADED)) {
            db.createObjectStore(STORE_DOWNLOADED, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          dbPromise = null;
          resolve(null);
        };
      } catch (_) {
        dbPromise = null;
        resolve(null);
      }
    });
    return dbPromise;
  }

  function idbTx(db, storeName, mode, work) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let out;
      try {
        out = work(store, tx);
      } catch (err) {
        reject(err);
        return;
      }
      if (out && typeof out.onsuccess !== 'undefined') {
        out.onsuccess = () => resolve(out.result);
        out.onerror = () => reject(out.error);
      } else {
        tx.oncomplete = () => resolve(out);
        tx.onerror = () => reject(tx.error);
      }
    });
  }

  function makeId() {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }

  async function saveManifest(rawManifest) {
    const plat = normalizePlatform(rawManifest?.platform);
    const manifest = { ...rawManifest, platform: plat };
    const id = makeId();
    const label = summarizeManifestLabel(manifest);
    const posts = Array.isArray(manifest.posts) ? manifest.posts : [];
    const record = {
      id,
      platform: plat,
      username: String(manifest.username || ''),
      label,
      archive_mode: String(manifest.archive_mode || 'profile'),
      post_count: posts.length,
      media_count: posts.reduce((acc, p) => acc + (Array.isArray(p?.media) ? p.media.length : 0), 0),
      received_at: Date.now() / 1000,
      manifest,
    };

    const db = await openDb();
    if (!db) {
      memManifests.set(id, record);
      if (memManifests.size > MAX_MANIFESTS) {
        const sorted = Array.from(memManifests.values()).sort((a, b) => a.received_at - b.received_at);
        while (sorted.length > MAX_MANIFESTS) {
          const old = sorted.shift();
          if (old && old.id !== id) memManifests.delete(old.id);
        }
      }
      return record;
    }

    await idbTx(db, STORE_MANIFESTS, 'readwrite', (store) => store.put(record));
    const all = await idbTx(db, STORE_MANIFESTS, 'readonly', (store) => store.getAll());
    if (Array.isArray(all) && all.length > MAX_MANIFESTS) {
      all.sort((a, b) => (a.received_at || 0) - (b.received_at || 0));
      const toDelete = all.slice(0, all.length - MAX_MANIFESTS).filter((x) => x.id !== id);
      if (toDelete.length > 0) {
        await idbTx(db, STORE_MANIFESTS, 'readwrite', (store) => {
          for (const item of toDelete) store.delete(item.id);
        });
      }
    }
    return record;
  }

  async function listManifests() {
    const db = await openDb();
    const rows = db
      ? await idbTx(db, STORE_MANIFESTS, 'readonly', (store) => store.getAll())
      : Array.from(memManifests.values());
    const list = (Array.isArray(rows) ? rows : [])
      .map((r) => ({
        id: r.id,
        platform: r.platform,
        username: r.username,
        label: r.label,
        archive_mode: r.archive_mode,
        post_count: r.post_count,
        media_count: r.media_count,
        received_at: r.received_at,
      }))
      .sort((a, b) => (b.received_at || 0) - (a.received_at || 0));
    return list;
  }

  async function getManifest(id) {
    const db = await openDb();
    if (!id) {
      const meta = await listManifests();
      if (meta.length === 0) return null;
      id = meta[0].id;
    }
    const rec = db
      ? await idbTx(db, STORE_MANIFESTS, 'readonly', (store) => store.get(id))
      : memManifests.get(id) || null;
    if (!rec || !rec.manifest) return null;
    return { id: rec.id, manifest: rec.manifest };
  }

  async function getDownloadedIds(platform, username) {
    const key = makeDownloadKey(platform, username);
    const db = await openDb();
    const rec = db
      ? await idbTx(db, STORE_DOWNLOADED, 'readonly', (store) => store.get(key))
      : memDownloaded.get(key) || null;
    return {
      ids: Array.isArray(rec?.ids) ? rec.ids.map(String) : [],
      timestamps: Array.isArray(rec?.timestamps)
        ? rec.timestamps.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0)
        : [],
      updated_at: rec?.updated_at || 0,
    };
  }

  async function addDownloadedIds(platform, username, newIds, newTimestamps = []) {
    const plat = normalizePlatform(platform);
    const def = (PLATFORM_TAGS[plat] || PLATFORM_TAGS.instagram).defaultUser;
    const cleanUser = sanitizeUsername(username, def);
    const clean = Array.from(new Set((Array.isArray(newIds) ? newIds : []).map((x) => String(x || '').trim()).filter(Boolean)));
    const cleanTs = Array.from(
      new Set((Array.isArray(newTimestamps) ? newTimestamps : []).map((x) => Math.floor(Number(x))).filter((n) => Number.isFinite(n) && n > 0))
    );
    if (clean.length === 0 && cleanTs.length === 0) return;
    const key = makeDownloadKey(plat, cleanUser);
    const existing = await getDownloadedIds(plat, cleanUser);
    const merged = Array.from(new Set([...existing.ids, ...clean]));
    const mergedTs = Array.from(new Set([...existing.timestamps, ...cleanTs]));
    const rec = { key, platform: plat, username: cleanUser, ids: merged, timestamps: mergedTs, updated_at: Date.now() / 1000 };
    const db = await openDb();
    if (!db) {
      memDownloaded.set(key, rec);
      return;
    }
    await idbTx(db, STORE_DOWNLOADED, 'readwrite', (store) => store.put(rec));
  }

  async function exportLedgerBundle(filterPlatform = '', filterUsername = '') {
    const db = await openDb();
    const rows = db
      ? await idbTx(db, STORE_DOWNLOADED, 'readonly', (store) => store.getAll())
      : Array.from(memDownloaded.values());
    const wantKey = filterPlatform && filterUsername ? makeDownloadKey(filterPlatform, filterUsername) : '';
    const accounts = {};
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!r || !r.key) continue;
      if (wantKey && r.key !== wantKey) continue;
      const parts = String(r.key).split(':');
      const plat = normalizePlatform(r.platform || parts[0] || 'instagram');
      const user = String(r.username || parts.slice(1).join(':') || 'archive');
      const ids = Array.isArray(r.ids) ? Array.from(new Set(r.ids.map(String))).sort() : [];
      const timestamps = Array.isArray(r.timestamps)
        ? Array.from(new Set(r.timestamps.map((x) => Math.floor(Number(x))).filter((n) => Number.isFinite(n) && n > 0))).sort((a, b) => a - b)
        : [];
      if (ids.length === 0 && timestamps.length === 0) continue;
      accounts[r.key] = {
        platform: plat,
        username: user,
        ids,
        timestamps,
        updated_at: r.updated_at ? new Date(r.updated_at * 1000).toISOString() : '',
      };
    }
    return {
      schema_version: 1,
      tool: 'MediaManifestHub',
      exported_at: new Date().toISOString(),
      accounts,
    };
  }

  async function importLedgerBundle(payload) {
    if (!payload || typeof payload !== 'object') {
      return { accounts_imported: 0, ids_added: 0, timestamps_added: 0 };
    }
    const candidates = [];
    if (payload.accounts && typeof payload.accounts === 'object') {
      for (const val of Object.values(payload.accounts)) {
        if (val && typeof val === 'object') candidates.push(val);
      }
    } else if (payload.platform && payload.username) {
      candidates.push(payload);
    }
    let accountsImported = 0;
    let idsAdded = 0;
    let tsAdded = 0;
    for (const ent of candidates) {
      const plat = normalizePlatform(ent.platform);
      const user = String(ent.username || '').trim();
      if (!user) continue;
      const prev = await getDownloadedIds(plat, user);
      const prevIds = new Set(prev.ids);
      const prevTs = new Set(prev.timestamps);
      const inIds = Array.isArray(ent.ids) ? ent.ids.map((x) => String(x || '').trim()).filter(Boolean) : [];
      const inTs = Array.isArray(ent.timestamps)
        ? ent.timestamps.map((x) => Math.floor(Number(x))).filter((n) => Number.isFinite(n) && n > 0)
        : [];
      await addDownloadedIds(plat, user, inIds, inTs);
      accountsImported += 1;
      for (const x of inIds) if (!prevIds.has(x)) idsAdded += 1;
      for (const t of inTs) if (!prevTs.has(t)) tsAdded += 1;
    }
    return { accounts_imported: accountsImported, ids_added: idsAdded, timestamps_added: tsAdded };
  }

  async function clearDownloadedIds(platform, username) {
    const key = makeDownloadKey(platform, username);
    const db = await openDb();
    if (!db) {
      memDownloaded.delete(key);
      return;
    }
    await idbTx(db, STORE_DOWNLOADED, 'readwrite', (store) => store.delete(key));
  }

  function resetMemoryForTests() {
    memManifests.clear();
    memDownloaded.clear();
  }

  root.MMHExtStore = {
    normalizePlatform,
    sanitizeUsername,
    summarizeManifestLabel,
    saveManifest,
    listManifests,
    getManifest,
    getDownloadedIds,
    addDownloadedIds,
    clearDownloadedIds,
    exportLedgerBundle,
    importLedgerBundle,
    resetMemoryForTests,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
