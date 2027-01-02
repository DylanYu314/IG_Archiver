// ==UserScript==
// @name         Pixiv Manifest Archiver
// @namespace    local.pixiv.archiver
// @version      1.0.1
// @description  Two-card UI (Artist Works / Bookmarks) + Illust/Manga/Ugoira/Novel/Collections + Public/Private & Bookmark Tags + Deleted/Masked work tracking + Incremental mode + IndexedDB + 429 protection + Local Hub bridge (schema v3)
// @match        https://www.pixiv.net/*
// @downloadURL  https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pixiv-archiver.user.js
// @updateURL    https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pixiv-archiver.user.js
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// ==/UserScript==

(function () {
  'use strict';

  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const __MMH_RUNTIME__ = 'userscript';
  const __MMH_PLATFORM__ = 'pixiv';
  if (
    typeof document !== 'undefined' &&
    typeof globalThis.__PIXIV_ARCHIVER_EXPOSE__ !== 'function' &&
    pageWin.__MMH_LOADED_PIXIV__
  ) {
    return;
  }
  if (typeof document !== 'undefined' && typeof globalThis.__PIXIV_ARCHIVER_EXPOSE__ !== 'function') {
    pageWin.__MMH_LOADED_PIXIV__ = __MMH_RUNTIME__;
  }
  // ---- Unified Transport Bridge (Userscript GM_* / MV3 Extension / Fallback) ----
  const mmhTransport = (() => {
    const BRIDGE_PROTO = 'mmh-mv3-bridge-v1';
    const isExtRuntime = typeof __MMH_RUNTIME__ !== 'undefined' && __MMH_RUNTIME__ === 'extension';
    const pendingRpc = new Map();
    const visibilityHandlers = new Set();
    let panelHidden = false;
    let rpcSeq = 0;
    let bridgeListenerAttached = false;

    function targetOrigin() {
      try {
        if (typeof location !== 'undefined' && location.origin && location.origin !== 'null') {
          return location.origin;
        }
      } catch (_) {}
      return '*';
    }

    function nextReqId() {
      rpcSeq += 1;
      return `mmh_${Date.now().toString(36)}_${rpcSeq}_${Math.random().toString(36).slice(2, 8)}`;
    }

    function ensureBridgeListener() {
      if (bridgeListenerAttached || !isExtRuntime) return;
      if (typeof pageWin === 'undefined' || typeof pageWin.addEventListener !== 'function') return;
      bridgeListenerAttached = true;
      pageWin.addEventListener('message', (event) => {
        if (!event || event.source !== pageWin) return;
        const msg = event.data;
        if (!msg || typeof msg !== 'object' || msg.__proto_id !== BRIDGE_PROTO) return;
        if (msg.dir === 'iso->main' && msg.reqId && pendingRpc.has(msg.reqId)) {
          const entry = pendingRpc.get(msg.reqId);
          pendingRpc.delete(msg.reqId);
          if (entry.timer && typeof clearTimeout === 'function') clearTimeout(entry.timer);
          entry.resolve(msg.response || { ok: false, status: 0, text: '' });
          return;
        }
        if (msg.dir === 'iso->main' && msg.event === 'panel:visibility') {
          panelHidden = !!msg.hidden;
          for (const fn of visibilityHandlers) {
            try { fn(panelHidden); } catch (_) {}
          }
        }
      });
    }

    function sendBridgeRpc(action, payload, timeoutMs = 4500) {
      ensureBridgeListener();
      return new Promise((resolve) => {
        if (typeof pageWin === 'undefined' || typeof pageWin.postMessage !== 'function') {
          resolve({ ok: false, status: 0, text: '' });
          return;
        }
        const reqId = nextReqId();
        const timer = typeof setTimeout === 'function'
          ? setTimeout(() => {
              if (pendingRpc.has(reqId)) {
                pendingRpc.delete(reqId);
                resolve({ ok: false, status: 0, text: '', timeout: true });
              }
            }, timeoutMs)
          : null;
        pendingRpc.set(reqId, { resolve, timer });
        try {
          pageWin.postMessage(
            { __proto_id: BRIDGE_PROTO, dir: 'main->iso', reqId, action, payload },
            targetOrigin()
          );
        } catch (_) {
          pendingRpc.delete(reqId);
          if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
          resolve({ ok: false, status: 0, text: '' });
        }
      });
    }

    if (isExtRuntime) {
      ensureBridgeListener();
      sendBridgeRpc(
        'panel:get-visibility',
        { platform: typeof __MMH_PLATFORM__ !== 'undefined' ? __MMH_PLATFORM__ : '' },
        1500
      )
        .then((res) => {
          if (res && res.ok && typeof res.hidden === 'boolean') {
            panelHidden = res.hidden;
            for (const fn of visibilityHandlers) {
              try { fn(panelHidden); } catch (_) {}
            }
          }
        })
        .catch(() => {});
    }

    function gmRequest(opts) {
      return new Promise((resolve) => {
        if (typeof GM_xmlhttpRequest !== 'function') {
          resolve(null);
          return;
        }
        GM_xmlhttpRequest({
          method: opts.method || 'GET',
          url: opts.url,
          headers: opts.headers,
          data: opts.data,
          timeout: opts.timeout || 4000,
          onload: (r) =>
            resolve({
              ok: r.status >= 200 && r.status < 300,
              status: r.status,
              text: r.responseText || '',
            }),
          onerror: () => resolve({ ok: false, status: 0, text: '' }),
          ontimeout: () => resolve({ ok: false, status: 0, text: '', timeout: true }),
        });
      });
    }

    return {
      runtime: isExtRuntime ? 'extension' : 'userscript',

      isPanelHidden() {
        return panelHidden;
      },

      onPanelVisibility(fn) {
        if (typeof fn === 'function') {
          visibilityHandlers.add(fn);
          if (panelHidden) {
            try { fn(true); } catch (_) {}
          }
        }
      },

      async fetchKnownIds(platform, username, hubKnownIdsUrl) {
        if (!username) return null;
        if (isExtRuntime) {
          const res = await sendBridgeRpc('hub:known-ids', { platform, username }, 2000);
          if (res && res.ok && res.text) {
            try { return JSON.parse(res.text); } catch (_) {}
          }
          return null;
        }
        if (typeof GM_xmlhttpRequest === 'function') {
          const url = `${hubKnownIdsUrl}?platform=${encodeURIComponent(platform)}&username=${encodeURIComponent(username)}`;
          const res = await gmRequest({ method: 'GET', url, timeout: 1500 });
          if (res && res.ok && res.text) {
            try { return JSON.parse(res.text); } catch (_) {}
          }
        }
        return null;
      },

      async postManifest(payload, hubApiUrl, fallbackFetch) {
        if (isExtRuntime) {
          const res = await sendBridgeRpc('hub:post-manifest', { payload }, 12000);
          return res || { ok: false, status: 0, text: '' };
        }
        if (typeof GM_xmlhttpRequest === 'function') {
          const res = await gmRequest({
            method: 'POST',
            url: hubApiUrl,
            headers: { 'Content-Type': 'application/json' },
            data: JSON.stringify(payload),
            timeout: 4000,
          });
          return res || { ok: false, status: 0, text: '' };
        }
        if (typeof fallbackFetch === 'function') {
          try {
            const r = await fallbackFetch.call(pageWin, hubApiUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            });
            const text = r.ok ? await r.text() : '';
            return { ok: !!r.ok, status: r.status || 0, text };
          } catch (_) {}
        }
        return { ok: false, status: 0, text: '' };
      },

      async fetchCrossOriginText(url, fallbackFetch) {
        if (isExtRuntime) {
          const res = await sendBridgeRpc('x:fetch-bundle', { url }, 8500);
          return res && res.ok ? res.text || '' : '';
        }
        if (typeof GM_xmlhttpRequest === 'function') {
          const res = await gmRequest({ method: 'GET', url, timeout: 8000 });
          return res && res.ok ? res.text || '' : '';
        }
        if (typeof fallbackFetch === 'function') {
          try {
            const r = await fallbackFetch.call(pageWin, url);
            return r && r.ok ? await r.text() : '';
          } catch (_) {}
        }
        return '';
      },

      openHub(hubUrl, windowName) {
        if (isExtRuntime) {
          sendBridgeRpc('hub:open', { url: hubUrl }, 2500).catch(() => {});
          return;
        }
        if (typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(hubUrl, windowName || 'media_archiver_hub');
        }
      },

      formatSendError(resp, lang, hubOfflineMsg) {
        if (!isExtRuntime) return hubOfflineMsg;
        const isZh = String(lang || '').toLowerCase().startsWith('zh');
        const rawErr = String((resp && resp.error) || '').trim();
        if (/invalidated/i.test(rawErr)) {
          return isZh
            ? '扩展刚刷新或更新，请按 F5 刷新当前网页后再点发送（无需 start.bat；可先点下方导出 JSON）'
            : 'Extension was reloaded — press F5 to refresh this page and retry (or Export JSON below)';
        }
        return isZh
          ? `扩展发送失败（${rawErr || (resp && resp.timeout ? '连接超时' : '通信中断')}），请按 F5 刷新页面重试`
          : `Extension send failed (${rawErr || (resp && resp.timeout ? 'timeout' : 'bridge error')}) — press F5 and retry`;
      },
    };
  })();
  const HUB_API_URL = 'http://127.0.0.1:18765/api/manifest';
  const HUB_KNOWN_IDS_URL = 'http://127.0.0.1:18765/api/known-ids';
  const PAGE_DELAY_MIN = 450;
  const PAGE_DELAY_MAX = 950;
  const DETAIL_DELAY_MIN = 350;
  const DETAIL_DELAY_MAX = 750;
  const MAX_RETRIES = 2;

  const COOLDOWN_KEY = 'pixiv_archiver_cooldown_until_v1';
  const LANG_KEY = 'pixiv_archiver_lang_v1';
  const IDB_NAME = 'pixiv_archiver_db';
  const IDB_STORE = 'manifests';

  const I18N = {
    zh: {
      toggleLangTitle: '切换为英文 (Switch to English)',
      collapseTitle: '折叠/展开',
      tabCardArtist: '画师作品',
      tabCardBookmarks: '个人收藏',
      slideToBmTitle: '切换到「个人收藏」卡片',
      slideToArtistTitle: '切换到「画师作品」卡片',
      readyArtist: '就绪：勾选要抓的作品分类 → 点「1. 抓取作品」→ 点「2. 发送到总控台」',
      readyBookmarks: '就绪：选择公开/非公开、收藏标签与类型 → 点「1. 抓取收藏」→ 点「2. 发送到总控台」',
      needUserPage: '请先打开任意 Pixiv 用户主页或收藏页（/users/<UID>/...）',
      needOneType: '请至少勾选一种作品类型（插画 / 漫画 / 动图 / 小说）',
      needOneRest: '请至少勾选「公开」或「非公开」收藏',
      restored: (n) => `已从本地恢复 ${n} 条历史作品记录`,
      imported: (n) => `已导入并合并 ${n} 条记录`,
      importFailed: (msg) => `导入失败: ${msg}`,
      importNoPosts: 'JSON 缺少 posts 数组',
      artistCleared: '已清空当前画师作品缓存',
      bmCleared: '已清空当前收藏缓存',
      stopping: '正在停止...',
      stopped: '已手动停止（已抓取进度已保存）',
      nothingToSend: '当前勾选范围内还没有可发送的作品，请先抓取',
      cooldownMsg: (s) => `限流冷却中，剩余 ${s}s（已抓内容可随时发送/导出）`,
      cooldownBtn: (s) => `冷却 ${s}s`,
      cooldownBeforeStart: (s) => `限流冷却中，剩余 ${s}s 后可继续`,
      cooldownShort: (s) => `全局冷却中（剩余 ${s}s）`,
      tripped: (code, s) => `触发限流熔断 (HTTP ${code})，暂停 ${s}s`,
      backoff: (label, code, s, a, max) => `${label} 限流 (${code})，退避 ${s}s (${a}/${max})`,
      loadingProfileIndex: '正在读取画师全量作品目录...',
      loadingBatch: (label, cur, tot) => `正在获取${label}元信息 ${cur}/${tot}...`,
      loadingBookmarkPage: (label, page, got, tot) => `正在拉取${label}第 ${page} 页（${got}${tot ? `/${tot}` : ''}）...`,
      hydratingMedia: (cur, tot, kind) => `正在获取原图/详情 ${cur}/${tot}（${kind}）...`,
      doneArtist: (n, detail) => `画师作品抓取完成（共 ${n} 件 · ${detail}）`,
      doneBookmarks: (n, masked, detail) =>
        `收藏抓取完成（共 ${n} 件${masked > 0 ? `，含 ${masked} 件已删/未公开` : ''} · ${detail}）`,
      doneIncremental: (n, label) => `${label}增量完成：新增 ${n} 件（遇本地/缓存已有内容已自动停止）`,
      exported: (n) => `已导出 ${n} 件作品`,
      sendingHub: '正在发送到本地总控台...',
      sentHub: (n) => `已发送 ${n} 件作品到总控台，请在弹出的网页中筛选下载`,
      hubOffline: '未检测到本地总控台：请先运行 start.bat / start.sh（或在下方导出 JSON）',
      summaryPill: (works, media) => `待发 ${works} 作品 · ${media} 文件`,
      statIllust: '插画',
      statManga: '漫画',
      statUgoira: '动图',
      statNovel: '小说',
      statMasked: '已删/私密',
      chkIllust: '插画',
      chkManga: '漫画',
      chkUgoira: '动图(Ugoira)',
      chkNovel: '小说',
      chkCollections: 'Collections',
      chkPublic: '公开收藏',
      chkPrivate: '非公开(匿名)',
      chkIncremental: '增量抓新增',
      chkIncrementalTitle: '比对本地下载目录与历史缓存，遇到连续已归档旧内容自动停止（默认关闭）',
      tagFilterAll: '全部收藏标签',
      tagFilterUntagged: '未分类 (未打标签)',
      btnFetchArtist: '1. 抓取作品',
      btnFetchBookmarks: '1. 抓取收藏',
      btnSendHub: '2. 发送到总控台',
      btnStop: '停止',
      btnExport: '导出 JSON',
      btnImport: '导入 JSON',
      btnClear: '清空当前',
      moreClosed: '▸ 更多选项 / 离线导入导出 / 调试信息',
      moreOpen: '▾ 收起更多选项',
      debugLine: (uid, name, tagsCnt, maskedCnt) =>
        `UID:${uid || '-'} | 画师:${name || '-'} | 收藏标签:${tagsCnt} | 已删/未公开:${maskedCnt}`,
      maskedGapNote: (n) =>
        `ℹ 含 ${n} 件已删或作者设为非公开的作品：Pixiv 已屏蔽原图，已自动归入总控台「已删/未公开」并生成外部寻迹链接（其余公开作品均已完整获取）。`,
    },
    en: {
      toggleLangTitle: 'Switch to Chinese (切换中文)',
      collapseTitle: 'Collapse / Expand',
      tabCardArtist: 'Artist Works',
      tabCardBookmarks: 'Bookmarks',
      slideToBmTitle: 'Switch to Bookmarks card',
      slideToArtistTitle: 'Switch to Artist Works card',
      readyArtist: 'Ready: choose categories → click "1. Fetch Works" → "2. Send to Hub"',
      readyBookmarks: 'Ready: choose public/private, tag & types → click "1. Fetch Bookmarks" → "2. Send to Hub"',
      needUserPage: 'Open any Pixiv user profile or bookmarks page (/users/<UID>/...) first',
      needOneType: 'Select at least one work type (Illust / Manga / Ugoira / Novel)',
      needOneRest: 'Select at least one visibility (Public or Private bookmarks)',
      restored: (n) => `Restored ${n} cached works from IndexedDB`,
      imported: (n) => `Imported & merged ${n} works`,
      importFailed: (msg) => `Import failed: ${msg}`,
      importNoPosts: 'JSON is missing a posts array',
      artistCleared: 'Cleared current artist works cache',
      bmCleared: 'Cleared current bookmarks cache',
      stopping: 'Stopping...',
      stopped: 'Stopped manually (progress saved)',
      nothingToSend: 'No works ready in checked scopes yet — fetch first',
      cooldownMsg: (s) => `Rate-limit cooldown: ${s}s left (you can still Send/Export)`,
      cooldownBtn: (s) => `Wait ${s}s`,
      cooldownBeforeStart: (s) => `In cooldown, retry in ${s}s`,
      cooldownShort: (s) => `Global cooldown (${s}s left)`,
      tripped: (code, s) => `Circuit tripped (HTTP ${code}), pausing ${s}s`,
      backoff: (label, code, s, a, max) => `${label} rate-limited (${code}), backing off ${s}s (${a}/${max})`,
      loadingProfileIndex: 'Loading artist full works index...',
      loadingBatch: (label, cur, tot) => `Fetching ${label} metadata ${cur}/${tot}...`,
      loadingBookmarkPage: (label, page, got, tot) => `Fetching ${label} page ${page} (${got}${tot ? `/${tot}` : ''})...`,
      hydratingMedia: (cur, tot, kind) => `Hydrating HD originals/details ${cur}/${tot} (${kind})...`,
      doneArtist: (n, detail) => `Artist works complete (${n} works · ${detail})`,
      doneBookmarks: (n, masked, detail) =>
        `Bookmarks complete (${n} works${masked > 0 ? `, incl. ${masked} deleted/private` : ''} · ${detail})`,
      doneIncremental: (n, label) => `${label} incremental: +${n} new (stopped at known items)`,
      exported: (n) => `Exported ${n} works`,
      sendingHub: 'Sending to Local Control Hub...',
      sentHub: (n) => `Sent ${n} works to Hub — pick & download in the Hub tab`,
      hubOffline: 'Local Hub not running — launch start.bat / start.sh first (or Export JSON below)',
      summaryPill: (works, media) => `Ready ${works} works · ${media} files`,
      statIllust: 'Illust',
      statManga: 'Manga',
      statUgoira: 'Ugoira',
      statNovel: 'Novel',
      statMasked: 'Deleted/Priv',
      chkIllust: 'Illusts',
      chkManga: 'Manga',
      chkUgoira: 'Ugoira',
      chkNovel: 'Novels',
      chkCollections: 'Collections',
      chkPublic: 'Public',
      chkPrivate: 'Private',
      chkIncremental: 'New only',
      chkIncrementalTitle: 'Compare against local folder & cached IDs and stop once already-archived items are reached (default OFF)',
      tagFilterAll: 'All bookmark tags',
      tagFilterUntagged: 'Untagged bookmarks',
      btnFetchArtist: '1. Fetch Works',
      btnFetchBookmarks: '1. Fetch Bookmarks',
      btnSendHub: '2. Send to Hub',
      btnStop: 'Stop',
      btnExport: 'Export JSON',
      btnImport: 'Import JSON',
      btnClear: 'Clear',
      moreClosed: '▸ More options / Offline JSON / Debug info',
      moreOpen: '▾ Hide more options',
      debugLine: (uid, name, tagsCnt, maskedCnt) =>
        `UID:${uid || '-'} | User:${name || '-'} | BmTags:${tagsCnt} | Masked:${maskedCnt}`,
      maskedGapNote: (n) =>
        `ℹ Includes ${n} deleted or private work(s): Pixiv hides their original media; they are isolated under "Deleted/Private" in the Hub with external trace links.`,
    },
  };

  function detectLang() {
    try {
      const saved = localStorage.getItem(LANG_KEY);
      if (saved === 'zh' || saved === 'en') return saved;
    } catch (_) {}
    return (typeof navigator !== 'undefined' && (navigator.language || '').toLowerCase().startsWith('zh')) ? 'zh' : 'en';
  }

  const state = {
    lang: detectLang(),
    userId: null,
    userName: '',
    idbLoadedFor: null,
    artistItems: new Map(),      // key: 'illust:<id>' | 'novel:<id>' -> Schema v3 post
    bookmarkItems: new Map(),    // key: 'illust:<id>' | 'novel:<id>' | 'collection:<id>' -> Schema v3 post
    restoredKnownIds: new Set(), // ONLY IDs restored from previous-session IndexedDB
    bookmarkTagsPublic: [],      // [{ tag, cnt }]
    bookmarkTagsPrivate: [],     // [{ tag, cnt }]
    bookmarkTagsLoadedFor: null,
    activeCard: 'artist',        // 'artist' | 'bookmarks'
    opts: {
      illust: true,
      manga: true,
      ugoira: true,
      novel: true,
      collections: true,
      restPublic: true,
      restPrivate: false,
      bookmarkTag: '',
      incremental: false,
    },
    running: false,
    stopFlag: false,
    collapsed: false,
    showMore: false,
    artistStatusText: '',
    artistStatusTone: 'info',
    bmStatusText: '',
    bmStatusTone: 'info',
  };

  function getT() {
    return I18N[state.lang] || I18N.en;
  }

  function setStatus(msg, tone = 'info', targetCard = null) {
    const card = targetCard || state.activeCard;
    if (card === 'bookmarks') {
      state.bmStatusText = msg;
      state.bmStatusTone = tone;
    } else {
      state.artistStatusText = msg;
      state.artistStatusTone = tone;
    }
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function jitter(min, max) {
    return min + Math.random() * (max - min);
  }

  // ---- Global 429 Cooldown ----
  function getCooldownUntil() {
    try {
      const v = parseInt(localStorage.getItem(COOLDOWN_KEY) || '0', 10);
      return Number.isFinite(v) ? v : 0;
    } catch (_) {
      return 0;
    }
  }

  function setCooldownMs(waitMs) {
    const until = Date.now() + Math.max(5000, waitMs);
    try { localStorage.setItem(COOLDOWN_KEY, String(until)); } catch (_) {}
    return until;
  }

  function getRemainingCooldownSec() {
    const rem = getCooldownUntil() - Date.now();
    return rem > 0 ? Math.ceil(rem / 1000) : 0;
  }

  function computeBackoffMs(attempt, resp) {
    try {
      const ra = resp?.headers?.get?.('retry-after');
      if (ra) {
        const s = ra.trim();
        if (/^\d+$/.test(s)) return Math.min(15 * 60 * 1000, Math.max(1000, parseInt(s, 10) * 1000));
        const ts = Date.parse(s);
        if (Number.isFinite(ts)) return Math.min(15 * 60 * 1000, Math.max(1000, ts - Date.now()));
      }
    } catch (_) {}
    const base = 30 * 1000 * Math.pow(2, Math.max(0, attempt - 1));
    return Math.round(Math.min(15 * 60 * 1000, base) * (0.85 + Math.random() * 0.3));
  }

  // ---- Pure Route Parsing ----
  function parsePixivRoute(pathname, search = '') {
    const clean = String(pathname || '').replace(/^\/(?:en|ja|ko|zh-tw|zh)(?=\/|$)/i, '');
    const segs = clean.split('/').filter(Boolean);
    const qs = new URLSearchParams(String(search || '').replace(/^\?/, ''));
    const restParam = (qs.get('rest') || '').toLowerCase();
    const tagParam = qs.get('tag') || '';

    if (segs[0] === 'users' && /^\d+$/.test(segs[1] || '')) {
      const uid = segs[1];
      const sec = (segs[2] || '').toLowerCase();
      if (sec === 'bookmarks') {
        const sub = (segs[3] || 'artworks').toLowerCase();
        const urlTag = segs[4] ? decodeURIComponent(segs[4]) : tagParam;
        return {
          pageType: 'bookmarks',
          userId: uid,
          subTab: sub, // 'artworks' | 'novels' | 'collections'
          rest: restParam === 'hide' ? 'hide' : 'show',
          tag: urlTag,
        };
      }
      return {
        pageType: 'artist',
        userId: uid,
        subTab: sec || 'artworks', // 'artworks' | 'illustrations' | 'manga' | 'novels' | ''
        rest: 'show',
        tag: '',
      };
    }
    return { pageType: 'other', userId: null, subTab: '', rest: 'show', tag: '' };
  }

  function getRouteInfo() {
    if (typeof location === 'undefined') return parsePixivRoute('/');
    return parsePixivRoute(location.pathname, location.search);
  }

  // ---- Pure Pixiv Parsers ----
  function extractPhpMapKeys(val) {
    // Pixiv PHP backend serializes empty maps as [] and non-empty maps as { "<id>": null }
    if (!val || typeof val !== 'object' || Array.isArray(val)) return [];
    return Object.keys(val).filter((k) => /^\d+$/.test(k));
  }

  function parseIsoTs(iso) {
    if (!iso || typeof iso !== 'string') return null;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    return Math.floor(ms / 1000);
  }

  function classifyArtworkCategory(illustType) {
    const t = Number(illustType);
    if (t === 2) return 'ugoira';
    if (t === 1) return 'manga';
    return 'illust';
  }

  function buildMaskedWorkEntry(raw, meta = {}) {
    const id = String(raw?.id || '').trim();
    if (!id) return null;
    const bmData = raw?.bookmarkData && typeof raw.bookmarkData === 'object' ? raw.bookmarkData : null;
    const bmId = bmData?.id ? String(bmData.id) : '';
    const isPriv = Boolean(bmData?.private || meta.rest === 'hide');
    const bmTags = Array.isArray(meta.bookmarkTags) ? meta.bookmarkTags.filter(Boolean) : [];
    const kind = meta.kind === 'novel' ? 'novel' : 'illust';
    return {
      shortcode: id,
      id,
      work_kind: kind,
      category: 'masked',
      product_type: 'masked',
      is_masked: true,
      mask_reason: String(raw?.maskReason || 'deleted_or_private'),
      taken_at: null,
      owner_username: '',
      original_author: '',
      author_id: '',
      url: kind === 'novel' ? `https://www.pixiv.net/novel/show.php?id=${id}` : `https://www.pixiv.net/artworks/${id}`,
      title: `Deleted / Private (#${id})`,
      text: `Original Pixiv work #${id} has been deleted or set to private by the author.`,
      caption: `Original Pixiv work #${id} has been deleted or set to private by the author.`,
      tags: [],
      bookmark_id: bmId,
      bookmark_private: isPriv,
      bookmark_order: typeof meta.bookmarkOrder === 'number' ? meta.bookmarkOrder : null,
      bookmark_tags: bmTags,
      collection_name: bmTags[0] || '',
      collections: bmTags,
      x_restrict: Number(raw?.xRestrict || 0),
      ai_type: 0,
      sources: ['masked', ...(meta.isBookmark ? ['bookmark'] : [])],
      selected: false,
      media: [],
    };
  }

  function parseArtworkSummary(raw, meta = {}) {
    if (!raw || typeof raw !== 'object') return null;
    // CRITICAL: Masked/deleted works can have numeric `id` (e.g., 94168952) and `isMasked: true`!
    if (raw.isMasked === true || raw.title === '-----' || String(raw.url || '').includes('limit_unknown')) {
      return buildMaskedWorkEntry(raw, { ...meta, kind: 'illust' });
    }
    const id = String(raw.id || '').trim();
    if (!/^\d+$/.test(id)) return null;

    const category = classifyArtworkCategory(raw.illustType);
    const bmData = raw.bookmarkData && typeof raw.bookmarkData === 'object' ? raw.bookmarkData : null;
    const bmId = bmData?.id ? String(bmData.id) : '';
    const isPriv = Boolean(bmData?.private || meta.rest === 'hide');
    const bmTags = Array.isArray(meta.bookmarkTags) ? meta.bookmarkTags.filter(Boolean) : [];
    const workTags = Array.isArray(raw.tags)
      ? raw.tags.map((x) => (typeof x === 'string' ? x : String(x?.tag || x?.name || ''))).filter(Boolean)
      : [];
    const thumbUrl = String(raw.url || '').trim();
    const pageCount = Math.max(1, parseInt(raw.pageCount || 1, 10) || 1);
    const createdTs = parseIsoTs(raw.createDate);
    const authorName = String(raw.userName || meta.fallbackAuthor || '').trim();
    const authorId = String(raw.userId || meta.fallbackAuthorId || '').trim();

    const sources = [category];
    if (meta.isBookmark) sources.push('bookmark');

    return {
      shortcode: id,
      id,
      work_kind: 'illust',
      category, // 'illust' | 'manga' | 'ugoira'
      product_type: category,
      is_masked: false,
      taken_at: createdTs,
      create_date: String(raw.createDate || ''),
      owner_username: authorName || authorId,
      original_author: authorName || authorId,
      author_id: authorId,
      url: `https://www.pixiv.net/artworks/${id}`,
      title: String(raw.title || '').trim(),
      text: String(raw.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      caption: String(raw.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      tags: workTags,
      page_count: pageCount,
      width: Number(raw.width || 0) || null,
      height: Number(raw.height || 0) || null,
      x_restrict: Number(raw.xRestrict || 0), // 0=All, 1=R-18, 2=R-18G
      ai_type: Number(raw.aiType || 0),       // 1=non-AI, 2=AI-generated, 0=unset
      bookmark_id: bmId,
      bookmark_private: isPriv,
      bookmark_order: typeof meta.bookmarkOrder === 'number' ? meta.bookmarkOrder : null,
      bookmark_tags: bmTags,
      collection_name: bmTags[0] || '',
      collections: bmTags,
      sources,
      needs_hydration: true,
      selected: true,
      media: thumbUrl
        ? [{
            type: category === 'ugoira' ? 'ugoira' : 'image',
            url: thumbUrl,
            thumbnail_url: thumbUrl,
            width: Number(raw.width || 0) || null,
            height: Number(raw.height || 0) || null,
            selected: true,
          }]
        : [],
    };
  }

  function applyArtworkPages(entry, pagesBody) {
    if (!entry || !Array.isArray(pagesBody) || pagesBody.length === 0) return entry;
    const media = [];
    for (let i = 0; i < pagesBody.length; i++) {
      const pg = pagesBody[i];
      const orig = String(pg?.urls?.original || pg?.urls?.regular || '').trim();
      const thumb = String(pg?.urls?.small || pg?.urls?.regular || pg?.urls?.thumb_mini || orig).trim();
      if (!orig) continue;
      media.push({
        type: 'image',
        url: orig,
        thumbnail_url: thumb,
        width: Number(pg.width || 0) || null,
        height: Number(pg.height || 0) || null,
        page_index: i,
        selected: true,
      });
    }
    if (media.length > 0) {
      entry.media = media;
      entry.page_count = media.length;
      entry.needs_hydration = false;
    }
    return entry;
  }

  function applyUgoiraMeta(entry, ugoiraBody) {
    if (!entry || !ugoiraBody || typeof ugoiraBody !== 'object') return entry;
    const zipUrl = String(ugoiraBody.originalSrc || ugoiraBody.src || '').trim();
    const frames = Array.isArray(ugoiraBody.frames)
      ? ugoiraBody.frames.map((f) => ({ file: String(f.file || ''), delay: Number(f.delay || 100) }))
      : [];
    if (!zipUrl) return entry;
    const prevThumb = entry.media?.[0]?.thumbnail_url || entry.media?.[0]?.url || '';
    entry.media = [{
      type: 'ugoira',
      url: zipUrl,
      thumbnail_url: prevThumb,
      mime_type: String(ugoiraBody.mime_type || 'image/jpeg'),
      frames,
      frame_count: frames.length,
      quality_tier: 'Ugoira',
      width: entry.width || null,
      height: entry.height || null,
      selected: true,
    }];
    entry.needs_hydration = false;
    return entry;
  }

  function parseNovelSummary(raw, meta = {}) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.isMasked === true || raw.title === '-----') {
      return buildMaskedWorkEntry(raw, { ...meta, kind: 'novel' });
    }
    const id = String(raw.id || '').trim();
    if (!/^\d+$/.test(id)) return null;

    const bmData = raw.bookmarkData && typeof raw.bookmarkData === 'object' ? raw.bookmarkData : null;
    const bmId = bmData?.id ? String(bmData.id) : '';
    const isPriv = Boolean(bmData?.private || meta.rest === 'hide');
    const bmTags = Array.isArray(meta.bookmarkTags) ? meta.bookmarkTags.filter(Boolean) : [];
    const workTags = Array.isArray(raw.tags)
      ? raw.tags.map((x) => (typeof x === 'string' ? x : String(x?.tag || ''))).filter(Boolean)
      : [];
    const coverUrl = String(raw.url || raw.coverUrl || '').trim();
    const authorName = String(raw.userName || meta.fallbackAuthor || '').trim();
    const authorId = String(raw.userId || meta.fallbackAuthorId || '').trim();

    return {
      shortcode: `novel_${id}`,
      id: `novel_${id}`,
      novel_id: id,
      work_kind: 'novel',
      category: 'novel',
      product_type: 'novel',
      is_masked: false,
      taken_at: parseIsoTs(raw.createDate),
      create_date: String(raw.createDate || ''),
      owner_username: authorName || authorId,
      original_author: authorName || authorId,
      author_id: authorId,
      url: `https://www.pixiv.net/novel/show.php?id=${id}`,
      title: String(raw.title || '').trim(),
      text: String(raw.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      caption: String(raw.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      novel_content: '',
      series_id: raw.seriesId ? String(raw.seriesId) : '',
      series_title: String(raw.seriesTitle || ''),
      text_count: Number(raw.textCount || 0) || null,
      tags: workTags,
      x_restrict: Number(raw.xRestrict || 0),
      ai_type: Number(raw.aiType || 0),
      bookmark_id: bmId,
      bookmark_private: isPriv,
      bookmark_order: typeof meta.bookmarkOrder === 'number' ? meta.bookmarkOrder : null,
      bookmark_tags: bmTags,
      collection_name: bmTags[0] || '',
      collections: bmTags,
      sources: meta.isBookmark ? ['novel', 'bookmark'] : ['novel'],
      needs_hydration: true,
      selected: true,
      media: coverUrl
        ? [{ type: 'image', role: 'cover', url: coverUrl, thumbnail_url: coverUrl, selected: true }]
        : [],
    };
  }

  function applyNovelDetail(entry, novelBody) {
    if (!entry || !novelBody || typeof novelBody !== 'object') return entry;
    entry.novel_content = String(novelBody.content || '');
    if (novelBody.description) {
      entry.caption = String(novelBody.description).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }
    if (novelBody.seriesNavData?.seriesId) {
      entry.series_id = String(novelBody.seriesNavData.seriesId);
      entry.series_title = String(novelBody.seriesNavData.title || entry.series_title || '');
    }
    if (novelBody.tags?.tags && Array.isArray(novelBody.tags.tags)) {
      const tags = novelBody.tags.tags.map((t) => String(t?.tag || '')).filter(Boolean);
      if (tags.length > 0) entry.tags = tags;
    }

    const media = [];
    const cover = String(novelBody.coverUrl || entry.media?.[0]?.url || '').trim();
    if (cover) {
      media.push({ type: 'image', role: 'cover', url: cover, thumbnail_url: cover, selected: true });
    }

    const embedded = novelBody.textEmbeddedImages;
    if (embedded && typeof embedded === 'object') {
      for (const [embId, embObj] of Object.entries(embedded)) {
        const orig = String(embObj?.urls?.original || embObj?.urls?.['1200x1200'] || '').trim();
        const thumb = String(embObj?.urls?.['480mw'] || orig).trim();
        if (!orig) continue;
        media.push({
          type: 'image',
          role: 'inline',
          embedded_id: String(embId),
          url: orig,
          thumbnail_url: thumb,
          selected: true,
        });
      }
    }
    entry.media = media;
    entry.needs_hydration = false;
    return entry;
  }

  function shouldStopIncrementalPage(page, newCount, knownCount) {
    return knownCount > 0 && newCount === 0 && (page >= 2 || knownCount >= 6);
  }

  // ---- IndexedDB Persistence ----
  let dbPromise = null;
  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (e) {
        reject(e);
      }
    });
    return dbPromise;
  }

  async function idbGet(key) {
    try {
      const db = await openDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch (_) {
      return null;
    }
  }

  async function idbPut(record) {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) {
      console.warn('[Pixiv Archiver] IndexedDB save failed:', e);
    }
  }

  async function idbDelete(key) {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {}
  }

  let saveTimer = null;
  function scheduleSave() {
    if (!state.userId || state.idbLoadedFor !== state.userId) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const uid = state.userId;
      if (!uid || state.idbLoadedFor !== uid) return;
      idbPut({
        key: `user:${uid}`,
        userId: uid,
        userName: state.userName,
        updated_at: Date.now(),
        artistItems: Array.from(state.artistItems.values()),
        bookmarkItems: Array.from(state.bookmarkItems.values()),
      });
    }, 600);
  }

  async function loadFromIdb(uid) {
    const rec = await idbGet(`user:${uid}`);
    if (state.userId !== uid) return;
    if (rec) {
      if (rec.userName && !state.userName) state.userName = rec.userName;
      let count = 0;
      for (const it of rec.artistItems || []) {
        if (it?.id) {
          state.restoredKnownIds.add(String(it.id));
          state.artistItems.set(String(it.id), it);
          count++;
        }
      }
      for (const it of rec.bookmarkItems || []) {
        if (it?.id) {
          state.restoredKnownIds.add(String(it.id));
          state.bookmarkItems.set(String(it.id), it);
          count++;
        }
      }
      if (count > 0 && !state.running) {
        setStatus(getT().restored(count), 'info');
      }
    }
    state.idbLoadedFor = uid;
    updateUI();
  }

  // ---- Pixiv AJAX Request Layer with 429 Circuit Breaker ----
  const origFetch = pageWin.fetch;

  async function pixivAjaxGet(pathWithQuery, label, targetCard) {
    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      return { ok: false, tripped: true, reason: getT().cooldownShort(remSec) };
    }
    const url = pathWithQuery.startsWith('http')
      ? pathWithQuery
      : new URL(pathWithQuery, typeof location !== 'undefined' ? location.origin : 'https://www.pixiv.net').href;

    let attempt = 0;
    while (!state.stopFlag) {
      const resp = await origFetch.call(pageWin, url, {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      if (resp.status === 429) {
        attempt++;
        const waitMs = computeBackoffMs(attempt, resp);
        if (attempt > MAX_RETRIES) {
          setCooldownMs(waitMs);
          return {
            ok: false,
            tripped: true,
            reason: getT().tripped(resp.status, Math.ceil(waitMs / 1000)),
          };
        }
        const waitSec = Math.ceil(waitMs / 1000);
        for (let s = waitSec; s > 0 && !state.stopFlag; s--) {
          setStatus(getT().backoff(label, resp.status, s, attempt, MAX_RETRIES), 'warn', targetCard);
          updateUI();
          await sleep(1000);
        }
        continue;
      }
      if (!resp.ok) return { ok: false, tripped: false, reason: `HTTP ${resp.status}` };
      try {
        const data = await resp.json();
        if (data?.error) return { ok: false, tripped: false, reason: String(data.message || 'Pixiv API error') };
        return { ok: true, body: data.body };
      } catch (_) {
        return { ok: false, tripped: false, reason: 'Invalid JSON' };
      }
    }
    return { ok: false, tripped: false, reason: getT().stopped };
  }

  function fetchHubKnownIds(username) {
    if (!username) return Promise.resolve(new Set());
    return mmhTransport.fetchKnownIds('pixiv', username, HUB_KNOWN_IDS_URL).then((data) => {
      if (data?.ok && Array.isArray(data.ids)) {
        return new Set(data.ids.map((x) => String(x)));
      }
      return new Set();
    });
  }

  async function loadBookmarkTagsForUser(uid) {
    if (!uid || state.bookmarkTagsLoadedFor === uid) return;
    state.bookmarkTagsLoadedFor = uid;
    try {
      const lang = state.lang === 'zh' ? 'zh' : 'en';
      const [rIll, rNov, rUser] = await Promise.all([
        origFetch.call(pageWin, `/ajax/user/${uid}/illusts/bookmark/tags?lang=${lang}`, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        origFetch.call(pageWin, `/ajax/user/${uid}/novels/bookmark/tags?lang=${lang}`, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        origFetch.call(pageWin, `/ajax/user/${uid}?full=0&lang=${lang}`, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      if (state.userId !== uid) return;
      if (rUser?.body?.name) state.userName = String(rUser.body.name);

      const mergeTags = (a, b) => {
        const m = new Map();
        for (const list of [a, b]) {
          for (const it of Array.isArray(list) ? list : []) {
            if (!it?.tag) continue;
            const k = String(it.tag);
            m.set(k, (m.get(k) || 0) + (Number(it.cnt) || 0));
          }
        }
        return Array.from(m.entries()).map(([tag, cnt]) => ({ tag, cnt }));
      };
      state.bookmarkTagsPublic = mergeTags(rIll?.body?.public, rNov?.body?.public);
      state.bookmarkTagsPrivate = mergeTags(rIll?.body?.private, rNov?.body?.private);
      updateUI();
    } catch (_) {}
  }

  // ---- Hydration Helpers (Originals / Ugoira Meta / Novel Full Text) ----
  async function hydrateWorksList(entries, targetCard) {
    const todo = entries.filter((e) => !e.is_masked && e.needs_hydration);
    if (todo.length === 0) return { ok: true };
    const t = getT();
    const lang = state.lang === 'zh' ? 'zh' : 'en';

    for (let i = 0; i < todo.length && !state.stopFlag; i++) {
      const entry = todo[i];
      const kindLabel =
        entry.category === 'ugoira'
          ? t.statUgoira
          : entry.category === 'novel'
          ? t.statNovel
          : entry.category === 'manga'
          ? t.statManga
          : t.statIllust;
      setStatus(t.hydratingMedia(i + 1, todo.length, kindLabel), 'info', targetCard);
      updateUI();

      if (entry.work_kind === 'novel') {
        const nid = entry.novel_id || String(entry.id).replace(/^novel_/, '');
        const r = await pixivAjaxGet(`/ajax/novel/${nid}?lang=${lang}`, 'Novel', targetCard);
        if (!r.ok) {
          if (r.tripped) return r;
          continue;
        }
        applyNovelDetail(entry, r.body);
      } else if (entry.category === 'ugoira') {
        const r = await pixivAjaxGet(`/ajax/illust/${entry.id}/ugoira_meta?lang=${lang}`, 'Ugoira', targetCard);
        if (!r.ok) {
          if (r.tripped) return r;
          continue;
        }
        applyUgoiraMeta(entry, r.body);
      } else {
        const r = await pixivAjaxGet(`/ajax/illust/${entry.id}/pages?lang=${lang}`, 'Pages', targetCard);
        if (!r.ok) {
          if (r.tripped) return r;
          continue;
        }
        applyArtworkPages(entry, r.body);
      }
      scheduleSave();
      if (i + 1 < todo.length) await sleep(jitter(DETAIL_DELAY_MIN, DETAIL_DELAY_MAX));
    }
    return { ok: true };
  }

  // ---- Card 1: Fetch Artist Works ----
  async function startArtistFetch() {
    if (state.running) return;
    syncRouteState();
    const t = getT();
    if (!state.userId) {
      setStatus(t.needUserPage, 'warn', 'artist');
      updateUI();
      return;
    }
    if (!state.opts.illust && !state.opts.manga && !state.opts.ugoira && !state.opts.novel) {
      setStatus(t.needOneType, 'warn', 'artist');
      updateUI();
      return;
    }
    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      setStatus(t.cooldownBeforeStart(remSec), 'warn', 'artist');
      updateUI();
      return;
    }

    state.running = true;
    state.stopFlag = false;
    setStatus(t.loadingProfileIndex, 'info', 'artist');
    updateUI();

    const lang = state.lang === 'zh' ? 'zh' : 'en';
    const uid = state.userId;
    let knownIds = null;
    if (state.opts.incremental) {
      const hubKey = state.userName ? `${state.userName}_${uid}` : `user_${uid}`;
      knownIds = await fetchHubKnownIds(hubKey);
      const byUid = await fetchHubKnownIds(`user_${uid}`);
      for (const x of byUid) knownIds.add(x);
      for (const x of state.restoredKnownIds) knownIds.add(x);
    }
    const incremental = !!state.opts.incremental && knownIds instanceof Set && knownIds.size > 0;

    const allRes = await pixivAjaxGet(`/ajax/user/${uid}/profile/all?sensitiveFilterMode=userSetting&lang=${lang}`, 'Profile', 'artist');
    if (!allRes.ok) {
      state.running = false;
      setStatus(allRes.reason, allRes.tripped ? 'warn' : 'error', 'artist');
      updateUI();
      return;
    }

    const body = allRes.body || {};
    const illustIds = extractPhpMapKeys(body.illusts);
    const mangaIds = extractPhpMapKeys(body.manga);
    const novelIds = extractPhpMapKeys(body.novels);

    // Combine illust + manga IDs sorted newest-first (descending numeric ID)
    const wantArtworkIds = [];
    if (state.opts.illust || state.opts.ugoira) wantArtworkIds.push(...illustIds);
    if (state.opts.manga) wantArtworkIds.push(...mangaIds);
    const uniqArtIds = Array.from(new Set(wantArtworkIds)).sort((a, b) => Number(b) - Number(a));
    const sortedNovelIds = state.opts.novel
      ? Array.from(new Set(novelIds)).sort((a, b) => Number(b) - Number(a))
      : [];

    let lastErr = null;
    let addedNew = 0;
    let incStopped = false;
    const fetchedEntries = [];

    // 1. Batch-fetch artwork summaries (48 per batch)
    const BATCH = 48;
    for (let off = 0, page = 1; off < uniqArtIds.length && !state.stopFlag; off += BATCH, page++) {
      const slice = uniqArtIds.slice(off, off + BATCH);
      setStatus(t.loadingBatch(t.statIllust, Math.min(off + slice.length, uniqArtIds.length), uniqArtIds.length), 'info', 'artist');
      updateUI();

      const q = slice.map((id) => `ids[]=${encodeURIComponent(id)}`).join('&');
      const r = await pixivAjaxGet(
        `/ajax/user/${uid}/profile/illusts?${q}&work_category=illustManga&is_first_page=${page === 1 ? 1 : 0}&lang=${lang}`,
        'Illusts',
        'artist'
      );
      if (!r.ok) { lastErr = r; break; }
      const worksMap = r.body?.works || {};
      let newOnPage = 0;
      let knownOnPage = 0;

      for (const id of slice) {
        const raw = worksMap[id];
        if (!raw) continue;
        if (raw.userName && !state.userName) state.userName = String(raw.userName);
        const entry = parseArtworkSummary(raw, { isBookmark: false, fallbackAuthor: state.userName, fallbackAuthorId: uid });
        if (!entry) continue;
        if (entry.category === 'illust' && !state.opts.illust) continue;
        if (entry.category === 'manga' && !state.opts.manga) continue;
        if (entry.category === 'ugoira' && !state.opts.ugoira) continue;

        if (incremental) {
          if (knownIds.has(entry.id)) knownOnPage++;
          else { newOnPage++; addedNew++; }
        }
        const ex = state.artistItems.get(entry.id);
        const merged = ex && !ex.needs_hydration ? { ...entry, media: ex.media, needs_hydration: false } : entry;
        state.artistItems.set(entry.id, merged);
        fetchedEntries.push(merged);
      }
      scheduleSave();
      updateUI();

      if (incremental && shouldStopIncrementalPage(page, newOnPage, knownOnPage)) {
        incStopped = true;
        break;
      }
      if (off + BATCH < uniqArtIds.length) await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
    }

    // 2. Batch-fetch novel summaries (24 per batch)
    if (!lastErr && !state.stopFlag && sortedNovelIds.length > 0) {
      const NB = 24;
      for (let off = 0, page = 1; off < sortedNovelIds.length && !state.stopFlag; off += NB, page++) {
        const slice = sortedNovelIds.slice(off, off + NB);
        setStatus(t.loadingBatch(t.statNovel, Math.min(off + slice.length, sortedNovelIds.length), sortedNovelIds.length), 'info', 'artist');
        updateUI();

        const q = slice.map((id) => `ids[]=${encodeURIComponent(id)}`).join('&');
        const r = await pixivAjaxGet(`/ajax/user/${uid}/profile/novels?${q}&lang=${lang}`, 'Novels', 'artist');
        if (!r.ok) { lastErr = r; break; }
        const worksMap = r.body?.works || {};
        let newOnPage = 0;
        let knownOnPage = 0;

        for (const id of slice) {
          const raw = worksMap[id];
          if (!raw) continue;
          if (raw.userName && !state.userName) state.userName = String(raw.userName);
          const entry = parseNovelSummary(raw, { isBookmark: false, fallbackAuthor: state.userName, fallbackAuthorId: uid });
          if (!entry) continue;
          if (incremental) {
            if (knownIds.has(entry.id) || knownIds.has(entry.novel_id)) knownOnPage++;
            else { newOnPage++; addedNew++; }
          }
          const ex = state.artistItems.get(entry.id);
          const merged = ex && !ex.needs_hydration ? { ...entry, media: ex.media, novel_content: ex.novel_content, needs_hydration: false } : entry;
          state.artistItems.set(entry.id, merged);
          fetchedEntries.push(merged);
        }
        scheduleSave();
        updateUI();

        if (incremental && shouldStopIncrementalPage(page, newOnPage, knownOnPage)) {
          incStopped = true;
          break;
        }
        if (off + NB < sortedNovelIds.length) await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
      }
    }

    // 3. Hydrate HD original pages / ugoira_meta / novel full text
    if (!lastErr && !state.stopFlag) {
      const hr = await hydrateWorksList(fetchedEntries, 'artist');
      if (!hr.ok) lastErr = hr;
    }

    state.running = false;
    const filtered = getFilteredArtistItems();
    const counts = countByCategory(filtered);
    if (state.stopFlag) setStatus(t.stopped, 'warn', 'artist');
    else if (lastErr) setStatus(lastErr.reason, lastErr.tripped ? 'warn' : 'error', 'artist');
    else if (incStopped) setStatus(t.doneIncremental(addedNew, t.tabCardArtist), 'success', 'artist');
    else setStatus(t.doneArtist(filtered.size, `${t.statIllust} ${counts.illust} · ${t.statManga} ${counts.manga} · ${t.statUgoira} ${counts.ugoira} · ${t.statNovel} ${counts.novel}`), 'success', 'artist');
    updateUI();
  }

  // ---- Card 2: Fetch Bookmarks (Illusts / Manga / Ugoira / Novels / Collections, Public & Private) ----
  async function startBookmarksFetch() {
    if (state.running) return;
    syncRouteState();
    const t = getT();
    if (!state.userId) {
      setStatus(t.needUserPage, 'warn', 'bookmarks');
      updateUI();
      return;
    }
    if (!state.opts.illust && !state.opts.manga && !state.opts.ugoira && !state.opts.novel && !state.opts.collections) {
      setStatus(t.needOneType, 'warn', 'bookmarks');
      updateUI();
      return;
    }
    if (!state.opts.restPublic && !state.opts.restPrivate) {
      setStatus(t.needOneRest, 'warn', 'bookmarks');
      updateUI();
      return;
    }
    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      setStatus(t.cooldownBeforeStart(remSec), 'warn', 'bookmarks');
      updateUI();
      return;
    }

    state.running = true;
    state.stopFlag = false;
    updateUI();

    const lang = state.lang === 'zh' ? 'zh' : 'en';
    const uid = state.userId;
    const restModes = [];
    if (state.opts.restPublic) restModes.push('show');
    if (state.opts.restPrivate) restModes.push('hide');

    let knownIds = null;
    if (state.opts.incremental) {
      knownIds = await fetchHubKnownIds(`bookmarks_${uid}`);
      for (const x of state.restoredKnownIds) knownIds.add(x);
    }
    const incremental = !!state.opts.incremental && knownIds instanceof Set && knownIds.size > 0;

    const tagParam = state.opts.bookmarkTag || '';
    const fetchedEntries = [];
    let lastErr = null;
    let addedNew = 0;
    let incStopped = false;
    let orderCursor = 0;

    const wantAnyArtwork = state.opts.illust || state.opts.manga || state.opts.ugoira;

    for (const rest of restModes) {
      if (state.stopFlag || lastErr) break;
      const restLabel = rest === 'hide' ? t.chkPrivate : t.chkPublic;

      // 1. Artworks Bookmarks (Illust + Manga + Ugoira)
      if (wantAnyArtwork) {
        const LIMIT = 48;
        let offset = 0;
        let page = 0;
        while (!state.stopFlag) {
          page++;
          setStatus(t.loadingBookmarkPage(`${restLabel}·${t.statIllust}`, page, offset, 0), 'info', 'bookmarks');
          updateUI();

          const url = `/ajax/user/${uid}/illusts/bookmarks?tag=${encodeURIComponent(tagParam)}&offset=${offset}&limit=${LIMIT}&rest=${rest}&order=desc&mode=all&lang=${lang}`;
          const r = await pixivAjaxGet(url, 'Bookmarks', 'bookmarks');
          if (!r.ok) { lastErr = r; break; }

          const works = Array.isArray(r.body?.works) ? r.body.works : [];
          const total = Number(r.body?.total || 0);
          const bmTagsMap = r.body?.bookmarkTags && typeof r.body.bookmarkTags === 'object' ? r.body.bookmarkTags : {};
          setStatus(t.loadingBookmarkPage(`${restLabel}·${t.statIllust}`, page, Math.min(offset + works.length, total), total), 'info', 'bookmarks');

          let newOnPage = 0;
          let knownOnPage = 0;
          for (const raw of works) {
            orderCursor++;
            const bmId = raw?.bookmarkData?.id ? String(raw.bookmarkData.id) : '';
            const rawTags = bmId && Array.isArray(bmTagsMap[bmId]) ? bmTagsMap[bmId] : (tagParam && tagParam !== '未分類' ? [tagParam] : []);
            const entry = parseArtworkSummary(raw, {
              isBookmark: true,
              rest,
              bookmarkOrder: orderCursor,
              bookmarkTags: rawTags,
            });
            if (!entry) continue;
            if (!entry.is_masked) {
              if (entry.category === 'illust' && !state.opts.illust) continue;
              if (entry.category === 'manga' && !state.opts.manga) continue;
              if (entry.category === 'ugoira' && !state.opts.ugoira) continue;
            }
            if (incremental) {
              if (knownIds.has(entry.id)) knownOnPage++;
              else { newOnPage++; addedNew++; }
            }
            const ex = state.bookmarkItems.get(entry.id);
            const merged = ex && !ex.needs_hydration && !entry.is_masked
              ? { ...entry, media: ex.media, needs_hydration: false }
              : entry;
            state.bookmarkItems.set(entry.id, merged);
            fetchedEntries.push(merged);
          }
          scheduleSave();
          updateUI();

          if (incremental && shouldStopIncrementalPage(page, newOnPage, knownOnPage)) {
            incStopped = true;
            break;
          }
          offset += works.length;
          if (works.length === 0 || offset >= total) break;
          await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
        }
      }

      // 2. Novels Bookmarks
      if (!lastErr && !state.stopFlag && state.opts.novel) {
        const LIMIT = 30;
        let offset = 0;
        let page = 0;
        while (!state.stopFlag) {
          page++;
          setStatus(t.loadingBookmarkPage(`${restLabel}·${t.statNovel}`, page, offset, 0), 'info', 'bookmarks');
          updateUI();

          const url = `/ajax/user/${uid}/novels/bookmarks?tag=${encodeURIComponent(tagParam)}&offset=${offset}&limit=${LIMIT}&rest=${rest}&order=desc&mode=all&lang=${lang}`;
          const r = await pixivAjaxGet(url, 'NovelBookmarks', 'bookmarks');
          if (!r.ok) { lastErr = r; break; }

          const works = Array.isArray(r.body?.works) ? r.body.works : [];
          const total = Number(r.body?.total || 0);
          const bmTagsMap = r.body?.bookmarkTags && typeof r.body.bookmarkTags === 'object' ? r.body.bookmarkTags : {};

          let newOnPage = 0;
          let knownOnPage = 0;
          for (const raw of works) {
            orderCursor++;
            const bmId = raw?.bookmarkData?.id ? String(raw.bookmarkData.id) : '';
            const rawTags = bmId && Array.isArray(bmTagsMap[bmId]) ? bmTagsMap[bmId] : (tagParam && tagParam !== '未分類' ? [tagParam] : []);
            const entry = parseNovelSummary(raw, {
              isBookmark: true,
              rest,
              bookmarkOrder: orderCursor,
              bookmarkTags: rawTags,
            });
            if (!entry) continue;
            if (incremental) {
              if (knownIds.has(entry.id) || (entry.novel_id && knownIds.has(entry.novel_id))) knownOnPage++;
              else { newOnPage++; addedNew++; }
            }
            const ex = state.bookmarkItems.get(entry.id);
            const merged = ex && !ex.needs_hydration && !entry.is_masked
              ? { ...entry, media: ex.media, novel_content: ex.novel_content, needs_hydration: false }
              : entry;
            state.bookmarkItems.set(entry.id, merged);
            fetchedEntries.push(merged);
          }
          scheduleSave();
          updateUI();

          if (incremental && shouldStopIncrementalPage(page, newOnPage, knownOnPage)) {
            incStopped = true;
            break;
          }
          offset += works.length;
          if (works.length === 0 || offset >= total) break;
          await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
        }
      }

      // 3. Collections Bookmarks (2025/2026 Pixiv Collections)
      if (!lastErr && !state.stopFlag && state.opts.collections && !tagParam) {
        const LIMIT = 24;
        let offset = 0;
        let page = 0;
        while (!state.stopFlag) {
          page++;
          const url = `/ajax/user/${uid}/collections/bookmarks?offset=${offset}&limit=${LIMIT}&rest=${rest}&lang=${lang}`;
          const r = await pixivAjaxGet(url, 'Collections', 'bookmarks');
          if (!r.ok) break; // Collections is optional; do not fail whole run
          const cols = Array.isArray(r.body?.thumbnails?.collection) ? r.body.thumbnails.collection : [];
          const works = Array.isArray(r.body?.thumbnails?.illust) ? r.body.thumbnails.illust : [];
          const total = Number(r.body?.total || 0);
          for (const raw of works) {
            orderCursor++;
            const entry = parseArtworkSummary(raw, {
              isBookmark: true,
              rest,
              bookmarkOrder: orderCursor,
              bookmarkTags: ['Collections'],
            });
            if (!entry) continue;
            if (!state.bookmarkItems.has(entry.id)) {
              state.bookmarkItems.set(entry.id, entry);
              fetchedEntries.push(entry);
            }
          }
          offset += Math.max(cols.length, works.length);
          if ((cols.length === 0 && works.length === 0) || offset >= total) break;
          await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
        }
      }
    }

    // 4. Hydrate HD original pages / ugoira_meta / novel full text
    if (!lastErr && !state.stopFlag) {
      const hr = await hydrateWorksList(fetchedEntries, 'bookmarks');
      if (!hr.ok) lastErr = hr;
    }

    state.running = false;
    const filtered = getFilteredBookmarkItems();
    const counts = countByCategory(filtered);
    if (state.stopFlag) setStatus(t.stopped, 'warn', 'bookmarks');
    else if (lastErr) setStatus(lastErr.reason, lastErr.tripped ? 'warn' : 'error', 'bookmarks');
    else if (incStopped) setStatus(t.doneIncremental(addedNew, t.tabCardBookmarks), 'success', 'bookmarks');
    else {
      setStatus(
        t.doneBookmarks(
          filtered.size,
          counts.masked,
          `${t.statIllust} ${counts.illust} · ${t.statManga} ${counts.manga} · ${t.statUgoira} ${counts.ugoira} · ${t.statNovel} ${counts.novel}`
        ),
        'success',
        'bookmarks'
      );
    }
    updateUI();
  }

  // ---- Filtering & Manifest Generation ----
  function countByCategory(itemsMap) {
    const c = { illust: 0, manga: 0, ugoira: 0, novel: 0, masked: 0, media: 0 };
    for (const it of itemsMap.values()) {
      if (it.is_masked || it.category === 'masked') c.masked++;
      else if (it.category === 'manga') c.manga++;
      else if (it.category === 'ugoira') c.ugoira++;
      else if (it.category === 'novel') c.novel++;
      else c.illust++;
      c.media += (it.media || []).length;
    }
    return c;
  }

  function itemAllowedByTypeOpts(it) {
    if (it.is_masked || it.category === 'masked') return true;
    if (it.category === 'illust') return !!state.opts.illust;
    if (it.category === 'manga') return !!state.opts.manga;
    if (it.category === 'ugoira') return !!state.opts.ugoira;
    if (it.category === 'novel') return !!state.opts.novel;
    return true;
  }

  function getFilteredArtistItems() {
    const out = new Map();
    for (const [k, it] of state.artistItems.entries()) {
      if (itemAllowedByTypeOpts(it)) out.set(k, it);
    }
    return out;
  }

  function getFilteredBookmarkItems() {
    const out = new Map();
    const tagSel = state.opts.bookmarkTag || '';
    for (const [k, it] of state.bookmarkItems.entries()) {
      if (!itemAllowedByTypeOpts(it)) continue;
      if (it.bookmark_private && !state.opts.restPrivate) continue;
      if (!it.bookmark_private && !state.opts.restPublic) continue;
      if (tagSel) {
        const bTags = it.bookmark_tags || [];
        if (tagSel === '未分類') {
          if (bTags.length > 0) continue;
        } else if (!bTags.includes(tagSel)) {
          continue;
        }
      }
      out.set(k, it);
    }
    return out;
  }

  function buildManifestPayload(cardMode = null) {
    const mode = cardMode || state.activeCard;
    const isBm = mode === 'bookmarks';
    const itemsMap = isBm ? getFilteredBookmarkItems() : getFilteredArtistItems();
    const postsArr = Array.from(itemsMap.values()).sort((a, b) => {
      if (isBm) {
        // Preserve exact Pixiv bookmark order (newest bookmarked first!)
        const oa = typeof a.bookmark_order === 'number' ? a.bookmark_order : 999999999;
        const ob = typeof b.bookmark_order === 'number' ? b.bookmark_order : 999999999;
        if (oa !== ob) return oa - ob;
      }
      return (b.taken_at || 0) - (a.taken_at || 0);
    });

    const uid = state.userId || getRouteInfo().userId || 'pixiv_user';
    const safeName = state.userName ? state.userName.replace(/[<>:"/\\|?*]/g, '_').trim() : '';
    const username = isBm ? `bookmarks_${uid}` : (safeName ? `${safeName}_${uid}` : `user_${uid}`);

    const payload = {
      schema_version: 3,
      platform: 'pixiv',
      username,
      user_id: uid,
      archive_mode: isBm ? 'bookmarks' : 'profile',
      exported_at: new Date().toISOString(),
      post_count: postsArr.length,
      media_count: postsArr.reduce((s, p) => s + (p.media || []).length, 0),
      posts: postsArr,
    };
    return { username, mode, payload, postsArr };
  }

  function exportManifest() {
    const { username, mode, payload, postsArr } = buildManifestPayload();
    const t = getT();
    if (postsArr.length === 0) {
      setStatus(t.nothingToSend, 'warn', mode);
      updateUI();
      return;
    }
    setStatus(t.exported(postsArr.length), 'success', mode);
    updateUI();

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pixiv_${username}_${mode}_manifest.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  function sendToHub(cardMode = null) {
    const { mode, payload, postsArr } = buildManifestPayload(cardMode);
    const t = getT();
    if (postsArr.length === 0) {
      setStatus(t.nothingToSend, 'warn', mode);
      updateUI();
      return;
    }
    setStatus(t.sendingHub, 'info', mode);
    updateUI();

    const onSuccess = (respText) => {
      try {
        const res = JSON.parse(respText);
        if (res.ok && res.hub_url) {
          setStatus(t.sentHub(postsArr.length), 'success', mode);
          updateUI();
          mmhTransport.openHub(res.hub_url, 'media_archiver_hub');
          return;
        }
      } catch (_) {}
      setStatus(mmhTransport.formatSendError(null, t === I18N.zh ? 'zh' : 'en', t.hubOffline), 'error', mode);
      updateUI();
    };
    const onError = (r) => {
      setStatus(mmhTransport.formatSendError(r, t === I18N.zh ? 'zh' : 'en', t.hubOffline), 'error', mode);
      updateUI();
    };

    mmhTransport.postManifest(payload, HUB_API_URL, origFetch).then((r) => {
      if (r && r.ok) onSuccess(r.text);
      else onError(r);
    });
  }

  function importManifestFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const t = getT();
      try {
        const data = JSON.parse(String(reader.result || ''));
        if (!Array.isArray(data.posts)) throw new Error(t.importNoPosts);
        const isBm = data.archive_mode === 'bookmarks' || state.activeCard === 'bookmarks';
        let count = 0;
        for (const p of data.posts) {
          const id = String(p?.id || p?.shortcode || '');
          if (!id) continue;
          if (isBm) state.bookmarkItems.set(id, p);
          else state.artistItems.set(id, p);
          count++;
        }
        scheduleSave();
        setStatus(t.imported(count), 'success');
        updateUI();
      } catch (err) {
        setStatus(t.importFailed(err.message), 'error');
        updateUI();
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  // ---- Route Sync ----
  let lastRouteKey = '';
  function syncRouteState() {
    const route = getRouteInfo();
    if (route.userId && route.userId !== state.userId) {
      state.userId = route.userId;
      state.userName = '';
      state.idbLoadedFor = null;
      state.artistItems.clear();
      state.bookmarkItems.clear();
      state.restoredKnownIds.clear();
      state.bookmarkTagsPublic = [];
      state.bookmarkTagsPrivate = [];
      state.bookmarkTagsLoadedFor = null;
      state.stopFlag = true;
      state.running = false;
      state.artistStatusText = '';
      state.bmStatusText = '';
      loadFromIdb(route.userId);
      loadBookmarkTagsForUser(route.userId);
    }
    const rKey = `${route.pageType}:${route.userId || ''}:${route.subTab}:${route.rest}:${route.tag}`;
    if (rKey !== lastRouteKey) {
      if (route.pageType === 'bookmarks') {
        state.activeCard = 'bookmarks';
        if (route.rest === 'hide') {
          state.opts.restPrivate = true;
        }
        if (route.tag) state.opts.bookmarkTag = route.tag;
        if (!state.running) state.bmStatusText = '';
      } else if (route.pageType === 'artist') {
        state.activeCard = 'artist';
        if (!state.running) state.artistStatusText = '';
      }
      lastRouteKey = rKey;
    }
  }

  // ---- Two-Card Sliding UI ----
  let uiBox = null;
  let bodyWrap = null;
  let titleEl = null;
  let summaryPillEl = null;
  let tabArtistBtn = null;
  let tabBmBtn = null;
  let slideArrowBtn = null;
  let statusEl = null;
  let cardTrack = null;

  let artistStatsEl = null;
  let bmStatsEl = null;
  let bmGapNoteEl = null;
  let tagSelectEl = null;
  let artistRunBtn = null;
  let artistHubBtn = null;
  let bmRunBtn = null;
  let bmHubBtn = null;

  let chkRefs = [];
  let moreToggleBtn = null;
  let moreDrawer = null;
  let exportBtn = null;
  let importBtn = null;
  let clearBtn = null;
  let debugEl = null;
  let langBtn = null;
  let minBtn = null;
  let fileInput = null;

  function applyStatusStyle(el, tone) {
    const styles = {
      info:    { bg: 'rgba(0,150,250,0.14)',  border: 'rgba(56,189,248,0.45)',  color: '#bae6fd' },
      success: { bg: 'rgba(22,163,74,0.18)',  border: 'rgba(34,197,94,0.5)',    color: '#86efac' },
      warn:    { bg: 'rgba(245,158,11,0.18)', border: 'rgba(245,158,11,0.55)',  color: '#fcd34d' },
      error:   { bg: 'rgba(220,38,38,0.2)',   border: 'rgba(248,113,113,0.55)', color: '#fca5a5' },
    };
    const s = styles[tone] || styles.info;
    el.style.background = s.bg;
    el.style.borderColor = s.border;
    el.style.color = s.color;
  }

  function makeChk(optKey, i18nKey, titleKey = null) {
    const lbl = document.createElement('label');
    lbl.style.cssText = 'display:inline-flex;align-items:center;gap:4px;font-size:11px;color:#e2e8f0;cursor:pointer;user-select:none;background:#1a2232;border:1px solid #2b3952;padding:3px 7px;border-radius:6px;';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!state.opts[optKey];
    cb.style.cssText = 'margin:0;accent-color:#0096fa;cursor:pointer;';
    cb.onchange = () => {
      state.opts[optKey] = cb.checked;
      updateUI();
    };
    const span = document.createElement('span');
    lbl.append(cb, span);
    chkRefs.push({ optKey, i18nKey, titleKey, lbl, cb, span });
    return lbl;
  }

  function toggleLang() {
    state.lang = state.lang === 'zh' ? 'en' : 'zh';
    try { localStorage.setItem(LANG_KEY, state.lang); } catch (_) {}
    if (!state.running && getRemainingCooldownSec() === 0) {
      state.artistStatusText = '';
      state.bmStatusText = '';
    }
    updateUI();
  }

  function setActiveCard(card) {
    state.activeCard = card === 'bookmarks' ? 'bookmarks' : 'artist';
    updateUI();
  }

  function ensureUI() {
    if (uiBox || typeof document === 'undefined' || !document.body) return;
    chkRefs = [];
    uiBox = document.createElement('div');
    if (mmhTransport.isPanelHidden()) uiBox.style.display = 'none';
    mmhTransport.onPanelVisibility((hidden) => {
      if (uiBox) uiBox.style.display = hidden ? 'none' : '';
    });
    uiBox.id = 'pixiv-archiver-panel';
    uiBox.style.cssText = [
      'position:fixed',
      'right:16px',
      'bottom:16px',
      'z-index:999999',
      'background:rgba(14,20,30,0.96)',
      'color:#f1f5f9',
      'padding:11px 13px',
      'border-radius:12px',
      'font:12px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif',
      'box-shadow:0 8px 28px rgba(0,0,0,0.55)',
      'display:flex',
      'flex-direction:column',
      'gap:8px',
      'width:366px',
      'max-width:calc(100vw - 24px)',
      'backdrop-filter:blur(8px)',
      'border:1px solid rgba(0,150,250,0.32)',
    ].join(';');

    const headRow = document.createElement('div');
    headRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';

    const titleWrap = document.createElement('div');
    titleWrap.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;flex:1;';

    titleEl = document.createElement('span');
    titleEl.style.cssText = 'font-weight:700;font-size:13px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:135px;';

    summaryPillEl = document.createElement('span');
    summaryPillEl.style.cssText = 'font-size:11px;font-weight:600;padding:2px 7px;border-radius:999px;background:rgba(0,150,250,0.2);border:1px solid rgba(56,189,248,0.45);color:#bae6fd;white-space:nowrap;';
    titleWrap.append(titleEl, summaryPillEl);

    const headBtns = document.createElement('div');
    headBtns.style.cssText = 'display:flex;align-items:center;gap:4px;flex-shrink:0;';

    langBtn = document.createElement('button');
    langBtn.style.cssText = 'border:1px solid rgba(255,255,255,0.22);background:#1e293b;color:#e5e7eb;cursor:pointer;font-size:10px;padding:2px 6px;border-radius:5px;';
    langBtn.onclick = toggleLang;

    minBtn = document.createElement('button');
    minBtn.textContent = '—';
    minBtn.style.cssText = 'border:none;background:transparent;color:#cbd5e1;cursor:pointer;font-size:14px;padding:0 5px;';
    minBtn.onclick = () => {
      state.collapsed = !state.collapsed;
      bodyWrap.style.display = state.collapsed ? 'none' : 'flex';
      minBtn.textContent = state.collapsed ? '+' : '—';
    };
    headBtns.append(langBtn, minBtn);
    headRow.append(titleWrap, headBtns);

    bodyWrap = document.createElement('div');
    bodyWrap.style.cssText = 'display:flex;flex-direction:column;gap:8px;';

    const switcherRow = document.createElement('div');
    switcherRow.style.cssText = 'display:flex;align-items:center;gap:5px;';

    const segWrap = document.createElement('div');
    segWrap.style.cssText = 'display:flex;flex:1;background:#0b1019;border:1px solid #223047;border-radius:8px;padding:2px;gap:2px;';

    tabArtistBtn = document.createElement('button');
    tabArtistBtn.style.cssText = 'flex:1;border:none;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;';
    tabArtistBtn.onclick = () => setActiveCard('artist');

    tabBmBtn = document.createElement('button');
    tabBmBtn.style.cssText = 'flex:1;border:none;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;';
    tabBmBtn.onclick = () => setActiveCard('bookmarks');

    segWrap.append(tabArtistBtn, tabBmBtn);

    slideArrowBtn = document.createElement('button');
    slideArrowBtn.style.cssText = 'width:26px;height:26px;border:1px solid #223047;border-radius:8px;background:#162032;color:#cbd5e1;cursor:pointer;font-size:13px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;';
    slideArrowBtn.onclick = () => setActiveCard(state.activeCard === 'artist' ? 'bookmarks' : 'artist');
    switcherRow.append(segWrap, slideArrowBtn);

    statusEl = document.createElement('div');
    statusEl.style.cssText = 'font-size:12px;font-weight:500;padding:7px 9px;border-radius:8px;border:1px solid rgba(56,189,248,0.45);word-break:break-word;line-height:1.4;';

    const viewport = document.createElement('div');
    viewport.style.cssText = 'overflow:hidden;width:100%;';

    cardTrack = document.createElement('div');
    cardTrack.style.cssText = 'display:flex;width:200%;transition:transform 0.24s cubic-bezier(0.22,1,0.36,1);';

    // Card 1: Artist Works
    const cardArtist = document.createElement('div');
    cardArtist.style.cssText = 'width:50%;flex-shrink:0;display:flex;flex-direction:column;gap:7px;padding-right:2px;';

    artistStatsEl = document.createElement('div');
    artistStatsEl.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;font-size:11px;color:#cbd5e1;';

    const artistChks = document.createElement('div');
    artistChks.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;';
    artistChks.append(
      makeChk('illust', 'chkIllust'),
      makeChk('manga', 'chkManga'),
      makeChk('ugoira', 'chkUgoira'),
      makeChk('novel', 'chkNovel'),
      makeChk('incremental', 'chkIncremental', 'chkIncrementalTitle')
    );

    const btnRowA = document.createElement('div');
    btnRowA.style.cssText = 'display:flex;gap:7px;';

    artistRunBtn = document.createElement('button');
    artistRunBtn.style.cssText = 'flex:1;padding:7px 10px;border:none;border-radius:8px;background:#0096fa;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    artistRunBtn.onclick = () => {
      if (state.running) { state.stopFlag = true; setStatus(getT().stopping, 'warn', 'artist'); updateUI(); }
      else startArtistFetch();
    };

    artistHubBtn = document.createElement('button');
    artistHubBtn.style.cssText = 'flex:1.15;padding:7px 10px;border:none;border-radius:8px;background:#7c3aed;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    artistHubBtn.onclick = () => sendToHub('artist');
    btnRowA.append(artistRunBtn, artistHubBtn);
    cardArtist.append(artistStatsEl, artistChks, btnRowA);

    // Card 2: Bookmarks
    const cardBm = document.createElement('div');
    cardBm.style.cssText = 'width:50%;flex-shrink:0;display:flex;flex-direction:column;gap:7px;padding-left:2px;';

    bmStatsEl = document.createElement('div');
    bmStatsEl.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;font-size:11px;color:#cbd5e1;';

    const bmRow1 = document.createElement('div');
    bmRow1.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;align-items:center;';
    bmRow1.append(
      makeChk('restPublic', 'chkPublic'),
      makeChk('restPrivate', 'chkPrivate')
    );

    tagSelectEl = document.createElement('select');
    tagSelectEl.style.cssText = 'flex:1;min-width:110px;background:#1a2232;color:#e2e8f0;border:1px solid #2b3952;border-radius:6px;padding:3px 6px;font-size:11px;';
    tagSelectEl.onchange = () => {
      state.opts.bookmarkTag = tagSelectEl.value;
      updateUI();
    };
    bmRow1.appendChild(tagSelectEl);

    const bmRow2 = document.createElement('div');
    bmRow2.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;';
    bmRow2.append(
      makeChk('illust', 'chkIllust'),
      makeChk('manga', 'chkManga'),
      makeChk('ugoira', 'chkUgoira'),
      makeChk('novel', 'chkNovel'),
      makeChk('collections', 'chkCollections'),
      makeChk('incremental', 'chkIncremental', 'chkIncrementalTitle')
    );

    const btnRowB = document.createElement('div');
    btnRowB.style.cssText = 'display:flex;gap:7px;';

    bmRunBtn = document.createElement('button');
    bmRunBtn.style.cssText = 'flex:1;padding:7px 10px;border:none;border-radius:8px;background:#0096fa;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    bmRunBtn.onclick = () => {
      if (state.running) { state.stopFlag = true; setStatus(getT().stopping, 'warn', 'bookmarks'); updateUI(); }
      else startBookmarksFetch();
    };

    bmHubBtn = document.createElement('button');
    bmHubBtn.style.cssText = 'flex:1.15;padding:7px 10px;border:none;border-radius:8px;background:#7c3aed;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    bmHubBtn.onclick = () => sendToHub('bookmarks');
    bmGapNoteEl = document.createElement('div');
    bmGapNoteEl.style.cssText = 'display:none;font-size:10.5px;color:#cbd5e1;line-height:1.4;padding:5px 7px;border-radius:6px;background:rgba(148,163,184,0.12);border:1px solid rgba(148,163,184,0.28);';

    btnRowB.append(bmRunBtn, bmHubBtn);
    cardBm.append(bmStatsEl, bmRow1, bmRow2, btnRowB, bmGapNoteEl);

    cardTrack.append(cardArtist, cardBm);
    viewport.appendChild(cardTrack);

    // More drawer
    moreToggleBtn = document.createElement('button');
    moreToggleBtn.style.cssText = 'background:transparent;border:none;color:#94a3b8;cursor:pointer;font-size:11px;text-align:left;padding:2px 0;';
    moreToggleBtn.onclick = () => {
      state.showMore = !state.showMore;
      moreDrawer.style.display = state.showMore ? 'flex' : 'none';
      updateUI();
    };

    moreDrawer = document.createElement('div');
    moreDrawer.style.cssText = 'display:none;flex-direction:column;gap:7px;padding-top:7px;border-top:1px solid rgba(255,255,255,0.1);';

    const btnRow2 = document.createElement('div');
    btnRow2.style.cssText = 'display:flex;gap:6px;';

    exportBtn = document.createElement('button');
    exportBtn.style.cssText = 'flex:1;padding:5px 6px;border:none;border-radius:6px;background:#15803d;color:#fff;cursor:pointer;font-size:11px;font-weight:600;';
    exportBtn.onclick = exportManifest;

    fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.style.display = 'none';
    fileInput.onchange = () => { importManifestFile(fileInput.files?.[0]); fileInput.value = ''; };

    importBtn = document.createElement('button');
    importBtn.style.cssText = 'flex:1;padding:5px 6px;border:none;border-radius:6px;background:#334155;color:#e2e8f0;cursor:pointer;font-size:11px;';
    importBtn.onclick = () => fileInput.click();

    clearBtn = document.createElement('button');
    clearBtn.style.cssText = 'flex:0.85;padding:5px 6px;border:none;border-radius:6px;background:#3f3f46;color:#e4e4e7;cursor:pointer;font-size:11px;';
    clearBtn.onclick = async () => {
      state.stopFlag = true;
      if (state.activeCard === 'bookmarks') {
        state.bookmarkItems.clear();
        setStatus(getT().bmCleared, 'info', 'bookmarks');
      } else {
        state.artistItems.clear();
        setStatus(getT().artistCleared, 'info', 'artist');
      }
      if (state.artistItems.size === 0 && state.bookmarkItems.size === 0 && state.userId) {
        state.restoredKnownIds.clear();
        await idbDelete(`user:${state.userId}`);
      } else {
        scheduleSave();
      }
      updateUI();
    };
    btnRow2.append(exportBtn, importBtn, clearBtn);

    debugEl = document.createElement('div');
    debugEl.style.cssText = 'font-size:10px;color:#64748b;font-family:ui-monospace,SFMono-Regular,monospace;word-break:break-word;';

    moreDrawer.append(btnRow2, debugEl);
    bodyWrap.append(switcherRow, statusEl, viewport, moreToggleBtn, moreDrawer, fileInput);
    uiBox.append(headRow, bodyWrap);
    document.body.appendChild(uiBox);
    updateUI();
  }

  function renderStatPills(container, counts) {
    const t = getT();
    const parts = [
      `${t.statIllust} ${counts.illust}`,
      `${t.statManga} ${counts.manga}`,
      `${t.statUgoira} ${counts.ugoira}`,
      `${t.statNovel} ${counts.novel}`,
    ];
    if (counts.masked > 0) parts.push(`${t.statMasked} ${counts.masked}`);
    container.innerHTML = '';
    for (const txt of parts) {
      const sp = document.createElement('span');
      sp.style.cssText = 'background:#162032;border:1px solid #26354d;padding:2px 7px;border-radius:6px;';
      sp.textContent = txt;
      container.appendChild(sp);
    }
  }

  function updateUI() {
    ensureUI();
    if (!uiBox || !titleEl) return;
    const t = getT();
    const route = getRouteInfo();

    const shouldShow = route.pageType === 'artist' || route.pageType === 'bookmarks' || state.running;
    uiBox.style.display = shouldShow ? 'flex' : 'none';
    if (!shouldShow) return;

    const isBmCard = state.activeCard === 'bookmarks';
    cardTrack.style.transform = isBmCard ? 'translateX(-50%)' : 'translateX(0%)';

    const artistFiltered = getFilteredArtistItems();
    const bmFiltered = getFilteredBookmarkItems();
    const aCounts = countByCategory(artistFiltered);
    const bCounts = countByCategory(bmFiltered);

    tabArtistBtn.textContent = artistFiltered.size > 0 ? `${t.tabCardArtist} (${artistFiltered.size})` : t.tabCardArtist;
    tabBmBtn.textContent = bmFiltered.size > 0 ? `${t.tabCardBookmarks} (${bmFiltered.size})` : t.tabCardBookmarks;
    tabArtistBtn.style.background = !isBmCard ? '#0096fa' : 'transparent';
    tabArtistBtn.style.color = !isBmCard ? '#fff' : '#94a3b8';
    tabBmBtn.style.background = isBmCard ? '#0096fa' : 'transparent';
    tabBmBtn.style.color = isBmCard ? '#fff' : '#94a3b8';

    slideArrowBtn.textContent = isBmCard ? '‹' : '›';
    slideArrowBtn.title = isBmCard ? t.slideToArtistTitle : t.slideToBmTitle;

    titleEl.textContent = `🎨 ${state.userName || `UID:${state.userId || '—'}`}`;
    const activeMap = isBmCard ? bmFiltered : artistFiltered;
    const activeCounts = isBmCard ? bCounts : aCounts;
    summaryPillEl.textContent = t.summaryPill(activeMap.size, activeCounts.media);

    renderStatPills(artistStatsEl, aCounts);
    renderStatPills(bmStatsEl, bCounts);

    // Sync checkboxes
    for (const ref of chkRefs) {
      ref.cb.checked = !!state.opts[ref.optKey];
      ref.span.textContent = t[ref.i18nKey] || ref.optKey;
      if (ref.titleKey && t[ref.titleKey]) ref.lbl.title = t[ref.titleKey];
    }

    // Sync bookmark tags dropdown
    const allTags = new Map();
    if (state.opts.restPublic) {
      for (const x of state.bookmarkTagsPublic) allTags.set(x.tag, (allTags.get(x.tag) || 0) + x.cnt);
    }
    if (state.opts.restPrivate) {
      for (const x of state.bookmarkTagsPrivate) allTags.set(x.tag, (allTags.get(x.tag) || 0) + x.cnt);
    }
    const prevSel = state.opts.bookmarkTag || '';
    tagSelectEl.innerHTML = '';
    const optAll = document.createElement('option');
    optAll.value = '';
    optAll.textContent = `${t.tagFilterAll}${allTags.size > 0 ? ` (${allTags.size})` : ''}`;
    tagSelectEl.appendChild(optAll);

    const optUntag = document.createElement('option');
    optUntag.value = '未分類';
    optUntag.textContent = t.tagFilterUntagged;
    tagSelectEl.appendChild(optUntag);

    for (const [tag, cnt] of Array.from(allTags.entries()).sort((a, b) => b[1] - a[1])) {
      if (tag === '未分類') continue;
      const o = document.createElement('option');
      o.value = tag;
      o.textContent = `#${tag} (${cnt})`;
      tagSelectEl.appendChild(o);
    }
    if (prevSel && !Array.from(tagSelectEl.options).some((o) => o.value === prevSel)) {
      const o = document.createElement('option');
      o.value = prevSel;
      o.textContent = `#${prevSel}`;
      tagSelectEl.appendChild(o);
    }
    tagSelectEl.value = prevSel;

    langBtn.textContent = state.lang === 'zh' ? 'EN' : '中文';
    langBtn.title = t.toggleLangTitle;
    minBtn.title = t.collapseTitle;
    artistHubBtn.textContent = t.btnSendHub;
    bmHubBtn.textContent = t.btnSendHub;
    moreToggleBtn.textContent = state.showMore ? t.moreOpen : t.moreClosed;
    exportBtn.textContent = t.btnExport;
    importBtn.textContent = t.btnImport;
    clearBtn.textContent = t.btnClear;
    debugEl.textContent = t.debugLine(state.userId, state.userName, allTags.size, bCounts.masked);
    if (bmGapNoteEl) {
      if (bCounts.masked > 0) {
        bmGapNoteEl.textContent = t.maskedGapNote(bCounts.masked);
        bmGapNoteEl.style.display = 'block';
      } else {
        bmGapNoteEl.style.display = 'none';
      }
    }

    const remSec = getRemainingCooldownSec();
    if (!state.running && remSec > 0) {
      statusEl.textContent = t.cooldownMsg(remSec);
      applyStatusStyle(statusEl, 'warn');
    } else if (isBmCard) {
      statusEl.textContent = state.bmStatusText || t.readyBookmarks;
      applyStatusStyle(statusEl, state.bmStatusText ? (state.bmStatusTone || 'info') : 'info');
    } else {
      statusEl.textContent = state.artistStatusText || t.readyArtist;
      applyStatusStyle(statusEl, state.artistStatusText ? (state.artistStatusTone || 'info') : 'info');
    }

    const styleFetchBtn = (btn, idleLabel) => {
      if (state.running) {
        btn.textContent = t.btnStop;
        btn.style.background = '#dc2626';
        btn.disabled = false;
      } else if (remSec > 0) {
        btn.textContent = t.cooldownBtn(remSec);
        btn.style.background = '#52525b';
        btn.disabled = true;
      } else {
        btn.textContent = idleLabel;
        btn.style.background = '#0096fa';
        btn.disabled = false;
      }
    };
    styleFetchBtn(artistRunBtn, t.btnFetchArtist);
    styleFetchBtn(bmRunBtn, t.btnFetchBookmarks);
  }

  // Test hook (zero side effects in normal browsers)
  if (typeof globalThis !== 'undefined' && typeof globalThis.__PIXIV_ARCHIVER_EXPOSE__ === 'function') {
    globalThis.__PIXIV_ARCHIVER_EXPOSE__({
      I18N,
      state,
      parsePixivRoute,
      extractPhpMapKeys,
      parseArtworkSummary,
      applyArtworkPages,
      applyUgoiraMeta,
      parseNovelSummary,
      applyNovelDetail,
      shouldStopIncrementalPage,
      getFilteredArtistItems,
      getFilteredBookmarkItems,
      buildManifestPayload,
    });
  }

  if (typeof document !== 'undefined') {
    syncRouteState();
    document.addEventListener('DOMContentLoaded', () => {
      syncRouteState();
      ensureUI();
      updateUI();
    });

    let lastUrl = typeof location !== 'undefined' ? location.href : '';
    setInterval(() => {
      if (typeof location !== 'undefined' && location.href !== lastUrl) {
        lastUrl = location.href;
        syncRouteState();
        updateUI();
      } else if (!uiBox && document.body) {
        ensureUI();
      } else if (!state.running && getRemainingCooldownSec() > 0) {
        updateUI();
      }
    }, 1000);
  }
})();
