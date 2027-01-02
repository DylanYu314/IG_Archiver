/**
 * Media Manifest Hub — MV3 Background Service Worker (Chromium & Firefox)
 *
 * Dual-mode local-first router:
 * - Pure Extension Mode (default for everyday users, zero backend required):
 *   Stores captured manifests & downloaded IDs in Extension IndexedDB and opens
 *   the built-in CSP-safe `picker.html` directly inside the browser.
 * - Desktop / Local Hub Mode (auto-detected when 127.0.0.1:18765 is online):
 *   Forwards manifests and disk-truth incremental queries to the local Hub /
 *   Tauri desktop app for yt-dlp 1080p Reels & ffmpeg Ugoira->MP4 power-ups.
 *
 * Security & privacy invariants:
 * - Zero remote telemetry or analytics.
 * - Local companion traffic is strictly pinned to http://127.0.0.1:18765.
 * - No arbitrary URL proxy: every RPC constructs or strictly whitelists its target URL.
 * - Never includes or supports YouTube domains.
 */

if (typeof globalThis.MMHExtStore === 'undefined' && typeof importScripts === 'function') {
  try {
    importScripts('ext-store.js');
  } catch (_) {}
}

const extApi = typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;

const HUB_BASE = 'http://127.0.0.1:18765';
const ALLOWED_PLATFORMS = new Set(['instagram', 'x', 'pinterest', 'pixiv']);
const X_BUNDLE_URL_RE =
  /^https:\/\/abs\.twimg\.com\/responsive-web\/client-web\/[A-Za-z0-9._/-]+\.js(?:\?[^#\s]*)?$/;

const PINTEREST_REGIONAL_ORIGINS = [
  'https://www.pinterest.co.uk/*',
  'https://www.pinterest.jp/*',
  'https://www.pinterest.ca/*',
  'https://www.pinterest.de/*',
  'https://www.pinterest.fr/*',
  'https://www.pinterest.com.au/*',
  'https://www.pinterest.es/*',
  'https://www.pinterest.it/*',
  'https://www.pinterest.kr/*',
  'https://www.pinterest.com.mx/*',
  'https://www.pinterest.at/*',
  'https://www.pinterest.ch/*',
  'https://www.pinterest.nl/*',
  'https://www.pinterest.se/*',
  'https://www.pinterest.dk/*',
  'https://www.pinterest.ie/*',
  'https://www.pinterest.nz/*',
  'https://www.pinterest.pt/*',
  'https://www.pinterest.ph/*',
  'https://www.pinterest.cl/*',
  'https://www.pinterest.co/*',
];

const REGIONAL_BRIDGE_SCRIPT_ID = 'mmh-pinterest-regional-bridge';
const REGIONAL_MAIN_SCRIPT_ID = 'mmh-pinterest-regional-main';

let lastKnownDesktopMode = false;

function getStore() {
  return typeof globalThis !== 'undefined' ? globalThis.MMHExtStore : null;
}

function getExtPickerBase() {
  if (extApi?.runtime?.getURL) {
    return extApi.runtime.getURL('picker.html');
  }
  return 'chrome-extension://local/picker.html';
}

function getExtPickerUrl(manifestId) {
  const base = getExtPickerBase();
  return manifestId ? `${base}?ext_id=${encodeURIComponent(manifestId)}` : base;
}

function isSafeUsername(u) {
  const s = String(u || '').trim();
  return s.length > 0 && s.length <= 160 && !s.includes('..') && !s.includes('/') && !s.includes('\\');
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 4000) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const resp = await fetch(url, {
      ...options,
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const text = await resp.text();
    return { ok: resp.ok, status: resp.status, text };
  } catch (err) {
    return { ok: false, status: 0, text: '', error: String(err) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function probeLocalHub(timeoutMs = 350) {
  const res = await fetchWithTimeout(`${HUB_BASE}/api/health`, { method: 'GET' }, timeoutMs);
  if (res.ok && res.text) {
    try {
      const parsed = JSON.parse(res.text);
      if (parsed && parsed.ok) {
        lastKnownDesktopMode = !!parsed.desktop_mode;
        return parsed;
      }
    } catch (_) {}
  }
  lastKnownDesktopMode = false;
  return null;
}

async function getStorageValue(key, fallback) {
  if (!extApi?.storage?.local) return fallback;
  try {
    const data = await extApi.storage.local.get(key);
    return data && key in data ? data[key] : fallback;
  } catch (_) {
    return fallback;
  }
}

async function setStorageValue(obj) {
  if (!extApi?.storage?.local) return;
  try {
    await extApi.storage.local.set(obj);
  } catch (_) {}
}

async function openOrFocusTabByPrefix(prefixUrl, targetUrl) {
  if (!extApi?.tabs) return { ok: false, error: 'tabs API unavailable' };
  try {
    const existing = await extApi.tabs.query({ url: `${prefixUrl}*` });
    if (Array.isArray(existing) && existing.length > 0) {
      const tab = existing[0];
      await extApi.tabs.update(tab.id, { url: targetUrl, active: true });
      if (tab.windowId != null && extApi.windows?.update) {
        await extApi.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
      return { ok: true, reusedTabId: tab.id };
    }
    const created = await extApi.tabs.create({ url: targetUrl, active: true });
    return { ok: true, createdTabId: created?.id };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

async function openOrFocusHub(rawUrl) {
  const extBase = getExtPickerBase();

  // Case 1: Built-in Extension Picker URL (Pure Extension Standalone Mode)
  if (typeof rawUrl === 'string' && rawUrl.startsWith(extBase)) {
    return await openOrFocusTabByPrefix(extBase, rawUrl);
  }

  // Case 2: Local Hub / Desktop App URL (strictly pinned to 127.0.0.1:18765)
  const targetUrl =
    typeof rawUrl === 'string' && rawUrl.startsWith(`${HUB_BASE}/`) ? rawUrl : `${HUB_BASE}/`;

  if (lastKnownDesktopMode) {
    const focusRes = await fetchWithTimeout(
      `${HUB_BASE}/api/focus`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: targetUrl }),
      },
      1200
    );
    if (focusRes.ok) {
      try {
        const parsed = JSON.parse(focusRes.text);
        if (parsed && parsed.desktop_mode) {
          return { ok: true, focusedDesktop: true };
        }
      } catch (_) {}
    }
    lastKnownDesktopMode = false;
  }

  return await openOrFocusTabByPrefix(`${HUB_BASE}/`, targetUrl);
}

async function syncRegionalPinterestScripts() {
  if (!extApi?.permissions?.getAll || !extApi?.scripting?.registerContentScripts) return;
  try {
    const perms = await extApi.permissions.getAll();
    const granted = new Set(Array.isArray(perms?.origins) ? perms.origins : []);
    const activeRegional = PINTEREST_REGIONAL_ORIGINS.filter((o) => granted.has(o));

    try {
      await extApi.scripting.unregisterContentScripts({
        ids: [REGIONAL_BRIDGE_SCRIPT_ID, REGIONAL_MAIN_SCRIPT_ID],
      });
    } catch (_) {}

    if (activeRegional.length > 0) {
      await extApi.scripting.registerContentScripts([
        {
          id: REGIONAL_BRIDGE_SCRIPT_ID,
          matches: activeRegional,
          js: ['content-bridge.js'],
          runAt: 'document_start',
          world: 'ISOLATED',
        },
        {
          id: REGIONAL_MAIN_SCRIPT_ID,
          matches: activeRegional,
          js: ['platforms/pinterest.main.js'],
          runAt: 'document_start',
          world: 'MAIN',
        },
      ]);
    }
  } catch (_) {}
}

async function handleRpc(action, payload = {}) {
  if (action === 'hub:known-ids') {
    const platform = String(payload.platform || '').toLowerCase();
    const username = String(payload.username || '').trim();
    if (!ALLOWED_PLATFORMS.has(platform) || !isSafeUsername(username)) {
      return { ok: false, status: 400, text: '', error: 'Invalid platform or username' };
    }
    // 1. Prefer Local Hub / Desktop disk-truth scan if online
    const url = `${HUB_BASE}/api/known-ids?platform=${encodeURIComponent(platform)}&username=${encodeURIComponent(username)}`;
    const hubRes = await fetchWithTimeout(url, { method: 'GET' }, 500);
    if (hubRes.ok && hubRes.text) {
      return hubRes;
    }
    // 2. Fallback to Pure Extension IndexedDB downloaded ledger
    const store = getStore();
    if (store) {
      try {
        const rec = await store.getDownloadedIds(platform, username);
        const body = {
          ok: true,
          source: 'extension',
          platform,
          username,
          count: rec.ids.length,
          ids: rec.ids,
          timestamps: Array.isArray(rec.timestamps) ? rec.timestamps : [],
        };
        return { ok: true, status: 200, text: JSON.stringify(body) };
      } catch (_) {}
    }
    return { ok: true, status: 200, text: JSON.stringify({ ok: true, source: 'extension', platform, username, count: 0, ids: [], timestamps: [] }) };
  }

  if (action === 'hub:post-manifest') {
    const manifest = payload.payload;
    if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.posts)) {
      return { ok: false, status: 400, text: '', error: 'Invalid manifest payload' };
    }

    // 1. Fast probe: if Local Hub or Tauri Desktop App is running, route there for full power
    const health = await probeLocalHub(350);
    if (health) {
      const res = await fetchWithTimeout(
        `${HUB_BASE}/api/manifest`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(manifest),
        },
        5000
      );
      if (res.ok && res.text) {
        try {
          const parsed = JSON.parse(res.text);
          lastKnownDesktopMode = !!parsed?.desktop_mode;
        } catch (_) {}
        return res;
      }
    }

    // 2. Pure Extension Standalone Mode: persist in Extension IndexedDB & open built-in picker.html
    const store = getStore();
    if (!store) {
      return { ok: false, status: 500, text: '', error: 'Extension store unavailable' };
    }
    try {
      const saved = await store.saveManifest(manifest);
      const extUrl = getExtPickerUrl(saved.id);
      const respObj = {
        ok: true,
        mode: 'extension',
        id: saved.id,
        platform: saved.platform,
        username: saved.username,
        post_count: saved.post_count,
        hub_url: extUrl,
        desktop_mode: false,
      };
      return { ok: true, status: 200, text: JSON.stringify(respObj) };
    } catch (err) {
      return { ok: false, status: 500, text: '', error: String(err) };
    }
  }

  if (action === 'x:fetch-bundle') {
    const url = String(payload.url || '');
    if (!X_BUNDLE_URL_RE.test(url)) {
      return { ok: false, status: 403, text: '', error: 'Disallowed bundle URL' };
    }
    return await fetchWithTimeout(url, { method: 'GET' }, 8000);
  }

  if (action === 'hub:open') {
    return await openOrFocusHub(payload.url);
  }

  if (action === 'panel:get-visibility') {
    const platform = String(payload.platform || '').toLowerCase();
    const hiddenMap = (await getStorageValue('hiddenPlatforms', {})) || {};
    return { ok: true, hidden: !!hiddenMap[platform] };
  }

  return { ok: false, status: 403, text: '', error: `Unknown RPC action: ${action}` };
}

async function handlePopupMessage(msg) {
  if (msg.type === 'popup:get-status') {
    const health = await probeLocalHub(500);
    const hiddenPlatforms = (await getStorageValue('hiddenPlatforms', {})) || {};
    let regionalPinterestGranted = false;
    try {
      if (extApi?.permissions?.contains) {
        regionalPinterestGranted = await extApi.permissions.contains({
          origins: PINTEREST_REGIONAL_ORIGINS.slice(0, 6),
        });
      }
    } catch (_) {}
    let extManifestCount = 0;
    try {
      const store = getStore();
      if (store) {
        const list = await store.listManifests();
        extManifestCount = list.length;
      }
    } catch (_) {}
    return {
      ok: true,
      hubOnline: !!(health && health.ok),
      standaloneReady: true,
      extManifestCount,
      health,
      hiddenPlatforms,
      regionalPinterestGranted,
    };
  }

  if (msg.type === 'popup:open-hub') {
    const health = await probeLocalHub(350);
    if (health) {
      return await openOrFocusHub(`${HUB_BASE}/`);
    }
    return await openOrFocusHub(getExtPickerUrl(''));
  }

  if (msg.type === 'popup:open-ext-picker') {
    return await openOrFocusHub(getExtPickerUrl(''));
  }

  if (msg.type === 'popup:toggle-panel') {
    const platform = String(msg.platform || '').toLowerCase();
    if (!ALLOWED_PLATFORMS.has(platform)) return { ok: false, error: 'Unsupported platform' };
    const hiddenPlatforms = (await getStorageValue('hiddenPlatforms', {})) || {};
    const nextHidden = typeof msg.hidden === 'boolean' ? msg.hidden : !hiddenPlatforms[platform];
    hiddenPlatforms[platform] = nextHidden;
    await setStorageValue({ hiddenPlatforms });
    if (typeof msg.tabId === 'number' && extApi?.tabs?.sendMessage) {
      extApi.tabs.sendMessage(msg.tabId, { type: 'panel:set-visibility', hidden: nextHidden }).catch(() => {});
    }
    return { ok: true, hidden: nextHidden };
  }

  if (msg.type === 'popup:sync-optional-scripts') {
    await syncRegionalPinterestScripts();
    return { ok: true };
  }

  if (msg.type === 'picker:push-to-hub') {
    const manifest = msg.manifest;
    if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.posts)) {
      return { ok: false, error: 'Invalid manifest' };
    }
    const res = await fetchWithTimeout(
      `${HUB_BASE}/api/manifest`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(manifest),
      },
      4000
    );
    if (res.ok && res.text) {
      try {
        const parsed = JSON.parse(res.text);
        if (parsed?.ok && parsed.hub_url) {
          lastKnownDesktopMode = !!parsed.desktop_mode;
          await openOrFocusHub(parsed.hub_url);
          return { ok: true, hub_url: parsed.hub_url, desktop_mode: !!parsed.desktop_mode };
        }
      } catch (_) {}
    }
    return { ok: false, error: 'Local Hub / Desktop App not running on 127.0.0.1:18765' };
  }

  return { ok: false, error: 'Unknown popup message' };
}

if (extApi?.runtime?.onMessage) {
  extApi.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.__mmhRpc) {
      handleRpc(msg.action, msg.payload)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, status: 0, text: '', error: String(err) }));
      return true;
    }
    if (typeof msg.type === 'string' && (msg.type.startsWith('popup:') || msg.type.startsWith('picker:'))) {
      handlePopupMessage(msg)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
    return false;
  });
}

if (extApi?.runtime?.onInstalled) {
  extApi.runtime.onInstalled.addListener(() => {
    syncRegionalPinterestScripts();
  });
}
if (extApi?.runtime?.onStartup) {
  extApi.runtime.onStartup.addListener(() => {
    syncRegionalPinterestScripts();
  });
}

// Test hook (zero side effects in normal browser runtime)
if (typeof globalThis !== 'undefined' && typeof globalThis.__MMH_BG_EXPOSE__ === 'function') {
  globalThis.__MMH_BG_EXPOSE__({
    handleRpc,
    handlePopupMessage,
    isSafeUsername,
    getExtPickerUrl,
    X_BUNDLE_URL_RE,
    HUB_BASE,
    ALLOWED_PLATFORMS,
    PINTEREST_REGIONAL_ORIGINS,
  });
}
