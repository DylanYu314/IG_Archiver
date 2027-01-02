// ==UserScript==
// @name         X / Twitter Manifest Archiver
// @namespace    local.x.archiver
// @version      1.4.1
// @description  Strict owner filtering + mutually-exclusive categories (Posts / Replies / Reposts / Articles) + X History Bookmarks & Likes + Photo/Video/Livestream filters + automatic full Article hydration + IndexedDB + 429 protection + Local Hub bridge (schema v3)
// @match        https://x.com/*
// @match        https://twitter.com/*
// @downloadURL  https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/x-archiver.user.js
// @updateURL    https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/x-archiver.user.js
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// @connect      abs.twimg.com
// ==/UserScript==

(function () {
  'use strict';

  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const __MMH_RUNTIME__ = 'userscript';
  const __MMH_PLATFORM__ = 'x';
  if (
    typeof document !== 'undefined' &&
    typeof globalThis.__X_ARCHIVER_EXPOSE__ !== 'function' &&
    pageWin.__MMH_LOADED_X__
  ) {
    return;
  }
  if (typeof document !== 'undefined' && typeof globalThis.__X_ARCHIVER_EXPOSE__ !== 'function') {
    pageWin.__MMH_LOADED_X__ = __MMH_RUNTIME__;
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
  const PAGE_DELAY_MIN = 800;
  const PAGE_DELAY_MAX = 1700;
  const DETAIL_DELAY_MIN = 1200;
  const DETAIL_DELAY_MAX = 2400;
  const MAX_LIST_RETRIES = 2;

  const COOLDOWN_KEY = 'x_archiver_cooldown_until_v1';
  const LANG_KEY = 'x_archiver_lang_v1';
  const IDB_NAME = 'x_archiver_db';
  const IDB_STORE = 'manifests';

  const RESERVED_PATHS = new Set([
    'home', 'explore', 'notifications', 'messages', 'i', 'settings',
    'search', 'compose', 'login', 'logout', 'signup', 'tos', 'privacy',
    'intent', 'hashtag', 'jobs', 'communities', 'lists', 'bookmarks',
  ]);

  const NON_PROFILE_OPS = [
    'hometimeline', 'homelatesttimeline', 'searchtimeline', 'explore',
    'notification', 'followers', 'following', 'verifiedfollowers',
    'likes', 'bookmarks', 'bookmarkfolder', 'tweetdetail', 'tweetresultbyrestid',
    'userbyscreenname', 'userbyrestid', 'listlatesttweets', 'communitytweets',
    'recommendations', 'whotofollow', 'sidebar', 'viewer', 'createbookmark',
    'favoritetweet', 'createretweet', 'audio', 'grok',
  ];

  const CAPTURE_HEADER_ALLOW = new Set([
    'authorization',
    'x-csrf-token',
    'x-twitter-auth-type',
    'x-twitter-active-user',
    'x-twitter-client-language',
    'content-type',
  ]);

  const I18N = {
    zh: {
      toggleLangTitle: '切换为英文 (Switch to English)',
      collapseTitle: '折叠/展开',
      readyProfile: '就绪：勾选要抓的分类 → 点「1. 抓取主页」→ 点「2. 发送到总控台」',
      hintScrollProfile: '提示：刷新当前主页或轻滑一下（如需回复/转推/长文请先点开对应标签），再点「1. 抓取主页」',
      hintScrollBookmarks: '提示：在书签页刷新或轻滑一下捕获模板后，点「1. 抓取书签」',
      readyBookmarksAll: '当前：全部书签 — 点「1. 抓取书签」开始拉取',
      readyBookmarksFolder: (name) => `当前书签夹「${name}」— 点「1. 抓取书签」开始拉取`,
      readyLikes: '当前：个人点赞 (Likes) — 点「1. 抓取点赞」开始拉取',
      hintScrollLikes: '提示：在点赞页刷新或轻滑一下捕获模板后，点「1. 抓取点赞」',
      needBookmarksPage: '请先打开 History（x.com/i/history 书签或 x.com/i/history/likes 点赞）再抓取',
      needProfilePage: '请先打开任意 X 用户主页再抓取',
      restored: (n) => `已从本地恢复 ${n} 条本人记录`,
      imported: (n) => `已导入并合并 ${n} 条记录`,
      importFailed: (msg) => `导入失败: ${msg}`,
      importNoPosts: 'JSON 缺少 posts 数组',
      profileCleared: '已清空当前主页缓存并重置进度（不影响个人书签）',
      bmClearedAll: '已清空全部本地书签缓存（不影响主页缓存）',
      bmClearedFolder: (name) => `已清空书签夹「${name}」缓存（不影响其他文件夹）`,
      stopping: '正在停止...',
      stopped: '已手动停止（进度已保存）',
      needOneBucket: '请至少勾选一个分类（原创推文 / 回复 / 转推 / 长文）',
      nothingToFetch: '无可拉取项',
      nothingToSend: '当前勾选条件下没有可发送的内容，请先抓取或勾选对应分类',
      cooldownMsg: (s) => `限流冷却中，剩余 ${s}s（已抓内容可随时发送/导出）`,
      cooldownBtn: (s) => `冷却 ${s}s`,
      cooldownBeforeStart: (s) => `限流冷却中，剩余 ${s}s 后可继续`,
      cooldownShort: (s) => `全局冷却中（剩余 ${s}s）`,
      tripped: (code, s) => `触发限流熔断 (HTTP ${code})，暂停 ${s}s`,
      backoff: (label, code, s, a, max) => `${label} 限流 (${code})，退避 ${s}s (${a}/${max})`,
      fetchingPage: (label, p) => `正在拉取 ${label} 第 ${p} 页...`,
      discoveringDetail: '正在自动识别长文详情接口...',
      hydratingArticle: (i, t) => `正在拉取长文全文 ${i}/${t}...`,
      bucketDone: (b) => `${b}完成`,
      bucketAll: (b) => `${b}已全`,
      bucketIncremental: (b, n) => `${b}增量+${n}(遇旧已停)`,
      optIncremental: '增量抓新增',
      optIncrementalTitle: '只抓新增内容：向本地总控台/缓存比对已有 ID，遇到连续旧内容自动停止翻页（默认关闭）',
      waitingTab: (list) => `未捕获(${list})：请刷新或点开对应标签`,
      articlesHydrated: (ok, tot) => `长文正文:${ok}/${tot}`,
      articlesNeedDetailHint: (n) => `有 ${n} 篇长文未拿到正文：请点进任意 1 篇长文后再点「1. 抓取主页」补全`,
      exported: (n) => `已导出 ${n} 条内容`,
      sendingHub: '正在发送到本地总控台...',
      sentHub: (n) => `已发送 ${n} 条内容到总控台，请在弹出的网页中筛选归档`,
      hubOffline: '未检测到本地总控台：请先运行 start.bat / start.sh（或在下方导出 JSON）',
      summaryPill: (posts, media) => `待发 ${posts} 帖 · ${media} 媒体`,
      bmSummaryPill: (posts, media) => `待发 ${posts} 帖 · ${media} 媒体`,
      bmFoldersPill: (n) => `已缓存 ${n} 个书签夹`,
      bmBadgeAll: '📑 全部书签',
      bmBadgeLikes: '❤️ 个人点赞 (Likes)',
      bmBadgeOutside: '📑 未在书签/点赞页（点左侧 History）',
      bmScopeCurrent: (name, n) => `仅发当前: ${name} (${n})`,
      bmScopeAllCached: (n) => `发全部已抓 (${n})`,
      tabCardProfile: '主页内容',
      tabCardBookmarks: '书签 / 点赞',
      slideToBmTitle: '切换到「书签 / 点赞」卡片',
      slideToProfileTitle: '切换到「主页内容」卡片',
      statPosts: '原创',
      statReplies: '回复',
      statReposts: '转推',
      statArticles: '长文',
      ownMediaLine: (tot, p, v, l) => `本人媒体(不含转推): ${tot}（图 ${p} · 视 ${v}${l > 0 ? ` · 播 ${l}` : ''}）`,
      optPosts: '原创推文',
      optReplies: '回复',
      optReposts: '转推',
      optArticles: '长文',
      mediaFilterPrefix: '媒体:',
      optPhotos: '图片',
      optVideos: '视频',
      optLivestreams: '直播',
      optMediaOnly: '仅含媒体帖',
      optHydrateArticles: '自动拉取长文完整正文',
      btnFetchProfile: '1. 抓取主页',
      btnFetchBookmarks: '1. 抓取书签',
      btnFetchLikes: '1. 抓取点赞',
      btnSendHub: '2. 发送到总控台',
      btnStop: '停止',
      btnExport: '导出 JSON',
      btnImport: '导入 JSON',
      btnClear: '清空当前',
      moreClosed: '▸ 更多选项 / 离线导入导出 / 调试信息',
      moreOpen: '▾ 收起更多选项',
      gapNote: (got, exp) => `ℹ 已抓本人全部可访问内容 ${got} / 主页标示 ${exp}（差额来自被删/封号/设私密的转推目标或 X 官方计数缓存差）`,
      tplLine: (tp, trp, trt, tm, ta, tb, td, seen, filt, uid, ops) =>
        `模板: 原[${tp}] 回[${trp}] 转[${trt}] 媒[${tm}] 文[${ta}] 书[${tb}] 详[${td}] | 拦截:${seen} 过滤他人:${filt} UID:${uid}${ops ? ` | Ops:${ops}` : ''}`,
      tplDone: '完',
      uidPending: '待解析',
    },
    en: {
      toggleLangTitle: 'Switch to Chinese (切换中文)',
      collapseTitle: 'Collapse / Expand',
      readyProfile: 'Ready: choose categories → click "1. Fetch Profile" → "2. Send to Hub"',
      hintScrollProfile: 'Tip: refresh this profile or scroll slightly (open Replies/Reposts/Articles tab if checked), then click "1. Fetch Profile"',
      hintScrollBookmarks: 'Tip: refresh or scroll slightly on Bookmarks, then click "1. Fetch Bookmarks"',
      readyBookmarksAll: 'Inside "All Bookmarks" — click "1. Fetch Bookmarks"',
      readyBookmarksFolder: (name) => `Inside folder "${name}" — click "1. Fetch Bookmarks"`,
      readyLikes: 'Inside "Likes" — click "1. Fetch Likes"',
      hintScrollLikes: 'Tip: refresh or scroll slightly on Likes, then click "1. Fetch Likes"',
      needBookmarksPage: 'Open History (x.com/i/history for Bookmarks or /i/history/likes for Likes) first',
      needProfilePage: 'Open any X profile page first to fetch',
      restored: (n) => `Restored ${n} cached items from IndexedDB`,
      imported: (n) => `Imported & merged ${n} items`,
      importFailed: (msg) => `Import failed: ${msg}`,
      importNoPosts: 'JSON is missing a posts array',
      profileCleared: 'Cleared current Profile cache & cursors (Bookmarks untouched)',
      bmClearedAll: 'Cleared all local Bookmark caches (Profile untouched)',
      bmClearedFolder: (name) => `Cleared bookmark folder "${name}" cache (other folders untouched)`,
      stopping: 'Stopping...',
      stopped: 'Stopped manually (progress saved)',
      needOneBucket: 'Select at least one category (Posts / Replies / Reposts / Articles)',
      nothingToFetch: 'Nothing to fetch',
      nothingToSend: 'No matching items to send — fetch first or check categories',
      cooldownMsg: (s) => `Rate-limit cooldown: ${s}s left (you can still Send/Export)`,
      cooldownBtn: (s) => `Wait ${s}s`,
      cooldownBeforeStart: (s) => `In cooldown, retry in ${s}s`,
      cooldownShort: (s) => `Global cooldown (${s}s left)`,
      tripped: (code, s) => `Circuit tripped (HTTP ${code}), pausing ${s}s`,
      backoff: (label, code, s, a, max) => `${label} rate-limited (${code}), backing off ${s}s (${a}/${max})`,
      fetchingPage: (label, p) => `Fetching ${label} page ${p}...`,
      discoveringDetail: 'Auto-discovering Article detail endpoint...',
      hydratingArticle: (i, t) => `Fetching full Article ${i}/${t}...`,
      bucketDone: (b) => `${b} done`,
      bucketAll: (b) => `${b} complete`,
      bucketIncremental: (b, n) => `${b} +${n} new (stopped at known)`,
      optIncremental: 'New only',
      optIncrementalTitle: 'Incremental mode: compare against local folder & cache IDs and stop once already-archived items are reached (default OFF)',
      waitingTab: (list) => `Missing(${list}): refresh or open tab`,
      articlesHydrated: (ok, tot) => `Articles full-text:${ok}/${tot}`,
      articlesNeedDetailHint: (n) => `${n} article(s) missing body: open any 1 article then click "1. Fetch Profile" to hydrate all`,
      exported: (n) => `Exported ${n} items`,
      sendingHub: 'Sending to Local Control Hub...',
      sentHub: (n) => `Sent ${n} items to Hub — pick & archive in the Hub tab`,
      hubOffline: 'Local Hub not running — launch start.bat / start.sh first (or Export JSON below)',
      summaryPill: (posts, media) => `Ready ${posts} posts · ${media} media`,
      bmSummaryPill: (posts, media) => `Ready ${posts} posts · ${media} media`,
      bmFoldersPill: (n) => `${n} cached folders`,
      bmBadgeAll: '📑 All Bookmarks',
      bmBadgeLikes: '❤️ Personal Likes',
      bmBadgeOutside: '📑 Open History (Bookmarks / Likes) to fetch',
      bmScopeCurrent: (name, n) => `Current: ${name} (${n})`,
      bmScopeAllCached: (n) => `All cached (${n})`,
      tabCardProfile: 'Profile',
      tabCardBookmarks: 'Saves / Likes',
      slideToBmTitle: 'Switch to Saves / Likes card',
      slideToProfileTitle: 'Switch to Profile card',
      statPosts: 'Posts',
      statReplies: 'Replies',
      statReposts: 'Reposts',
      statArticles: 'Articles',
      ownMediaLine: (tot, p, v, l) => `Own media (excl. reposts): ${tot} (${p} img · ${v} vid${l > 0 ? ` · ${l} live` : ''})`,
      optPosts: 'Posts',
      optReplies: 'Replies',
      optReposts: 'Reposts',
      optArticles: 'Articles',
      mediaFilterPrefix: 'Media:',
      optPhotos: 'Photos',
      optVideos: 'Videos',
      optLivestreams: 'Live',
      optMediaOnly: 'Media-only',
      optHydrateArticles: 'Auto-fetch full Article content',
      btnFetchProfile: '1. Fetch Profile',
      btnFetchBookmarks: '1. Fetch Bookmarks',
      btnFetchLikes: '1. Fetch Likes',
      btnSendHub: '2. Send to Hub',
      btnStop: 'Stop',
      btnExport: 'Export JSON',
      btnImport: 'Import JSON',
      btnClear: 'Clear',
      moreClosed: '▸ More options / Offline JSON / Debug info',
      moreOpen: '▾ Hide more options',
      gapNote: (got, exp) => `ℹ Captured ${got} accessible / ${exp} shown on X (gap is from deleted/suspended repost targets or X counter drift)`,
      tplLine: (tp, trp, trt, tm, ta, tb, td, seen, filt, uid, ops) =>
        `Tpl: P[${tp}] Re[${trp}] Rt[${trt}] M[${tm}] A[${ta}] Bm[${tb}] D[${td}] | Hooked:${seen} FiltOthers:${filt} UID:${uid}${ops ? ` | Ops:${ops}` : ''}`,
      tplDone: 'done',
      uidPending: 'pending',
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
    username: null,
    userId: null,
    expectedPostCount: null,
    idbLoadedForProfile: null,
    idbLoadedBookmarks: false,
    // Single canonical Map for the current profile's OWN posts (strictly owner-verified!)
    // Each item has a mutually-exclusive primary `category`: 'post' | 'reply' | 'repost' | 'article'
    profileItems: new Map(),
    restoredProfileIds: new Set(),  // ONLY IDs restored from previous-session IndexedDB
    restoredBookmarkIds: new Set(), // ONLY IDs restored from previous-session IndexedDB
    filteredOthersCount: 0,
    bookmarkBuckets: new Map(),
    folderNames: new Map(),
    gqlTemplates: {
      posts: null,
      replies: null,
      reposts: null,
      media: null,
      media_photos: null,
      media_videos: null,
      media_livestreams: null,
      articles: null,
      detail: null,
    },
    lastAuthHeaders: {},
    lastFeaturesStr: '',
    discoveredDetailOp: null,
    recentOps: [],
    bookmarkTemplates: new Map(),
    gqlSeenCount: 0,
    activeCard: 'profile',
    bookmarkSendScope: 'current',
    running: false,
    stopFlag: false,
    collapsed: false,
    showMore: false,
    statusText: '',
    statusTone: 'info',
    bmStatusText: '',
    bmStatusTone: 'info',
    opts: {
      posts: true,
      replies: false,
      reposts: false,
      articles: true,
      mediaPhotos: true,
      mediaVideos: true,
      mediaLivestreams: true,
      mediaOnly: false,
      incremental: false,
      hydrateArticles: true,
    },
  };

  function getT() {
    return I18N[state.lang] || I18N.en;
  }
  state.statusText = getT().readyProfile;

  function setStatus(msg, tone = 'info', targetCard = null) {
    const card = targetCard || state.activeCard;
    if (card === 'bookmarks') {
      state.bmStatusText = msg;
      state.bmStatusTone = tone;
    } else {
      state.statusText = msg;
      state.statusTone = tone;
    }
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function jitter(min, max) {
    return min + Math.random() * (max - min);
  }

  function getCookie(name) {
    try {
      const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
      return m ? decodeURIComponent(m[1]) : '';
    } catch (_) {
      return '';
    }
  }

  // ---- Global 429 cooldown ----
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
    try {
      localStorage.setItem(COOLDOWN_KEY, String(until));
    } catch (_) {}
    return until;
  }

  function getRemainingCooldownSec() {
    const rem = getCooldownUntil() - Date.now();
    return rem > 0 ? Math.ceil(rem / 1000) : 0;
  }

  function computeRateLimitWaitMs(attempt, resp) {
    try {
      const resetHdr = resp?.headers?.get?.('x-rate-limit-reset');
      if (resetHdr && /^\d+$/.test(resetHdr.trim())) {
        const delta = parseInt(resetHdr.trim(), 10) * 1000 - Date.now() + 2000;
        if (delta > 1000) return Math.min(15 * 60 * 1000, delta);
      }
      const ra = resp?.headers?.get?.('retry-after');
      if (ra) {
        const s = ra.trim();
        if (/^\d+$/.test(s)) return Math.min(15 * 60 * 1000, Math.max(1000, parseInt(s, 10) * 1000));
        const ts = Date.parse(s);
        if (Number.isFinite(ts)) return Math.min(15 * 60 * 1000, Math.max(1000, ts - Date.now()));
      }
    } catch (_) {}
    const base = 60 * 1000 * Math.pow(2, Math.max(0, attempt - 1));
    return Math.round(Math.min(15 * 60 * 1000, base) * (0.85 + Math.random() * 0.3));
  }

  // ---- Pure Route Parsing (Supports 2026 X /i/history & /i/history/likes + legacy /i/bookmarks) ----
  function parseXRoute(pathname) {
    const segs = String(pathname || '').split('/').filter(Boolean);
    const s0 = (segs[0] || '').toLowerCase();
    const s1 = (segs[1] || '').toLowerCase();
    const s2 = (segs[2] || '').toLowerCase();

    // New 2026 X History -> Bookmarks (/i/history, /i/history/bookmarks) & Likes (/i/history/likes)
    if (s0 === 'i' && s1 === 'history') {
      if (s2 === 'likes') {
        return {
          pageType: 'bookmarks',
          routeType: 'likes',
          bucketKey: 'likes',
          folderId: null,
          folderName: 'likes',
          username: null,
          subTab: 'likes',
        };
      }
      const folderId =
        (s2 === 'bookmarks' && segs[3] && /^\d+$/.test(segs[3]) ? segs[3] : null) ||
        (segs[2] && /^\d+$/.test(segs[2]) ? segs[2] : null);
      if (folderId) {
        const bucketKey = `folder:${folderId}`;
        const existing = state.bookmarkBuckets.get(bucketKey);
        const folderName =
          state.folderNames.get(folderId) ||
          (existing && existing.name && !existing.name.startsWith('folder_') ? existing.name : '') ||
          `folder_${folderId}`;
        return {
          pageType: 'bookmarks',
          routeType: 'folder',
          bucketKey,
          folderId,
          folderName,
          username: null,
          subTab: 'bookmarks',
        };
      }
      return {
        pageType: 'bookmarks',
        routeType: 'all_bookmarks',
        bucketKey: 'all_bookmarks',
        folderId: null,
        folderName: 'all_bookmarks',
        username: null,
        subTab: 'bookmarks',
      };
    }

    // Legacy /i/bookmarks & /i/bookmarks/<folderId>
    if (s0 === 'i' && s1 === 'bookmarks') {
      const folderId = segs[2] && /^\d+$/.test(segs[2]) ? segs[2] : null;
      if (folderId) {
        const bucketKey = `folder:${folderId}`;
        const existing = state.bookmarkBuckets.get(bucketKey);
        const folderName =
          state.folderNames.get(folderId) ||
          (existing && existing.name && !existing.name.startsWith('folder_') ? existing.name : '') ||
          `folder_${folderId}`;
        return {
          pageType: 'bookmarks',
          routeType: 'folder',
          bucketKey,
          folderId,
          folderName,
          username: null,
          subTab: 'bookmarks',
        };
      }
      return {
        pageType: 'bookmarks',
        routeType: 'all_bookmarks',
        bucketKey: 'all_bookmarks',
        folderId: null,
        folderName: 'all_bookmarks',
        username: null,
        subTab: 'bookmarks',
      };
    }

    if (segs.length >= 1) {
      const first = segs[0];
      const lower = first.toLowerCase();
      if (!RESERVED_PATHS.has(lower) && /^[A-Za-z0-9_]{1,30}$/.test(first)) {
        const second = (segs[1] || '').toLowerCase();
        const third = (segs[2] || '').toLowerCase();
        if (second === 'likes') {
          return {
            pageType: 'bookmarks',
            routeType: 'likes',
            bucketKey: 'likes',
            folderId: null,
            folderName: 'likes',
            username: first,
            subTab: 'likes',
          };
        }
        let subTab = 'posts';
        if (second === 'media') {
          if (third === 'photos') subTab = 'photos';
          else if (third === 'videos') subTab = 'videos';
          else if (third === 'livestreams' || third === 'broadcasts') subTab = 'livestreams';
          else subTab = 'media';
        } else if (second === 'photos') subTab = 'photos';
        else if (second === 'videos') subTab = 'videos';
        else if (second === 'livestreams' || second === 'broadcasts') subTab = 'livestreams';
        else if (second === 'articles') subTab = 'articles';
        else if (second === 'with_replies' || second === 'replies') subTab = 'replies';
        else if (second === 'reposts' || second === 'retweets') subTab = 'reposts';
        else if (second === 'status') subTab = 'status';

        return {
          pageType: 'profile',
          routeType: 'profile',
          bucketKey: null,
          folderId: null,
          folderName: '',
          username: first,
          subTab,
        };
      }
    }

    return {
      pageType: 'other',
      routeType: 'none',
      bucketKey: null,
      folderId: null,
      folderName: '',
      username: null,
      subTab: '',
    };
  }

  function getRouteInfo() {
    return parseXRoute(typeof location !== 'undefined' ? location.pathname : '/');
  }

  // ---- Bookmark Bucket Management (Strictly Isolated) ----
  function makeBookmarkBucketKey(folderId) {
    return folderId ? `folder:${String(folderId)}` : 'all_bookmarks';
  }

  function getOrCreateBookmarkBucket(bKey, folderId = null, folderName = 'all_bookmarks') {
    let b = state.bookmarkBuckets.get(bKey);
    if (!b) {
      b = {
        id: folderId ? String(folderId) : null,
        name: folderName || 'all_bookmarks',
        items: new Map(),
      };
      state.bookmarkBuckets.set(bKey, b);
    } else {
      if (folderId && !b.id) b.id = String(folderId);
      if (folderName && folderName !== 'all_bookmarks' && (!b.name || b.name === 'all_bookmarks' || b.name.startsWith('folder_'))) {
        b.name = folderName;
      }
    }
    return b;
  }

  function getTotalCachedBookmarksCount() {
    const ids = new Set();
    for (const b of state.bookmarkBuckets.values()) {
      for (const id of b.items.keys()) ids.add(id);
    }
    return ids.size;
  }

  function getNonEmptyBookmarkBucketCount() {
    let n = 0;
    for (const b of state.bookmarkBuckets.values()) {
      if (b.items.size > 0) n++;
    }
    return n;
  }

  function getBookmarkItemsForSend(scopeOverride = null) {
    const route = getRouteInfo();
    const onBm = route.pageType === 'bookmarks' && !!route.bucketKey;
    const scope = scopeOverride || state.bookmarkSendScope || 'current';
    const out = new Map();

    if (scope === 'current') {
      if (!onBm) return out;
      const b = state.bookmarkBuckets.get(route.bucketKey);
      if (!b) return out;
      const colLabel = route.routeType === 'likes'
        ? 'likes'
        : route.routeType === 'folder'
        ? (b.name || route.folderName)
        : 'all_bookmarks';
      for (const [id, item] of b.items.entries()) {
        out.set(id, {
          ...item,
          collection_name: colLabel,
          folder_name: colLabel,
          collections: [colLabel],
        });
      }
      return out;
    }

    for (const b of state.bookmarkBuckets.values()) {
      for (const [id, item] of b.items.entries()) {
        const colLabel = b.name || 'all_bookmarks';
        if (!out.has(id)) {
          out.set(id, {
            ...item,
            collection_name: colLabel,
            folder_name: colLabel,
            collections: [colLabel],
          });
        } else {
          const ex = out.get(id);
          if (!ex.collections.includes(colLabel)) ex.collections.push(colLabel);
          if (ex.collection_name === 'all_bookmarks' && colLabel !== 'all_bookmarks') {
            ex.collection_name = colLabel;
            ex.folder_name = colLabel;
          }
        }
      }
    }
    return out;
  }

  // ---- Pure Tweet / Media / Livestream / Article Parsers ----
  function parseTwitterTimestamp(createdAt) {
    if (typeof createdAt === 'number' && createdAt > 1000000000) {
      return createdAt > 1e12 ? Math.floor(createdAt / 1000) : Math.floor(createdAt);
    }
    if (typeof createdAt === 'string' && createdAt.trim()) {
      const ms = Date.parse(createdAt);
      if (Number.isFinite(ms) && ms > 1000000000000) return Math.floor(ms / 1000);
    }
    return null;
  }

  function unwrapTweetResult(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.__typename === 'TweetWithVisibilityResults' && raw.tweet) return raw.tweet;
    if (raw.__typename === 'TweetTombstone' || raw.__typename === 'TweetUnavailable') return null;
    if (raw.rest_id || raw.legacy) return raw;
    return null;
  }

  function extractUserScreenName(tweetObj) {
    const core = tweetObj?.core?.user_results?.result;
    return (
      core?.core?.screen_name ||
      core?.legacy?.screen_name ||
      tweetObj?.author?.screen_name ||
      ''
    );
  }

  function extractUserRestId(tweetObj) {
    const core = tweetObj?.core?.user_results?.result;
    return String(core?.rest_id || tweetObj?.legacy?.user_id_str || '');
  }

  function isAuthoredByTarget(outerTweet, targetUsername, targetUserId) {
    if (!targetUsername && !targetUserId) return true;
    const outerName = extractUserScreenName(outerTweet).toLowerCase();
    const outerUid = extractUserRestId(outerTweet);
    if (targetUserId && outerUid && outerUid === String(targetUserId)) return true;
    if (targetUsername && outerName && outerName === targetUsername.toLowerCase()) return true;
    // If both author name and uid are completely missing from a weird stub, allow; otherwise reject foreign tweets!
    if (!outerName && !outerUid) return true;
    return false;
  }

  function buildImageMediaEntry(rawUrl, width = null, height = null, role = null) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    let baseNoQuery = rawUrl;
    let fmt = 'jpg';
    try {
      const u = new URL(rawUrl);
      const qFmt = u.searchParams.get('format');
      const mExt = u.pathname.match(/\.([a-zA-Z0-9]+)$/);
      if (qFmt) {
        fmt = qFmt.toLowerCase();
        baseNoQuery = `${u.origin}${u.pathname}`;
      } else if (mExt) {
        fmt = mExt[1].toLowerCase();
        baseNoQuery = `${u.origin}${u.pathname.slice(0, -mExt[0].length)}`;
      } else {
        baseNoQuery = `${u.origin}${u.pathname}`;
      }
      if (fmt === 'jpeg') fmt = 'jpg';
    } catch (_) {}

    const sizes = {
      orig: `${baseNoQuery}?format=${fmt}&name=orig`,
      large: `${baseNoQuery}?format=${fmt}&name=large`,
      medium: `${baseNoQuery}?format=${fmt}&name=medium`,
      small: `${baseNoQuery}?format=${fmt}&name=small`,
    };
    const entry = {
      type: 'image',
      media_kind: 'photo',
      url: sizes.orig,
      base_url: rawUrl,
      thumbnail_url: sizes.small,
      sizes,
      selected: true,
    };
    if (width) entry.width = width;
    if (height) entry.height = height;
    if (role) entry.role = role;
    return entry;
  }

  function parseResolutionFromVideoUrl(url) {
    const m = String(url || '').match(/\/(\d{2,4})x(\d{2,4})\//);
    if (!m) return { width: null, height: null, quality_label: null };
    const w = parseInt(m[1], 10);
    const h = parseInt(m[2], 10);
    const shortSide = Math.min(w, h);
    let label = `${shortSide}p`;
    if (shortSide >= 1080) label = '1080p';
    else if (shortSide >= 720) label = '720p';
    else if (shortSide >= 480) label = '480p';
    else if (shortSide >= 360) label = '360p';
    return { width: w, height: h, quality_label: label };
  }

  function buildVideoMediaEntry(videoInfo, thumbUrl = null, isGif = false, mediaKind = 'video') {
    const rawVariants = Array.isArray(videoInfo?.variants) ? videoInfo.variants : [];
    const mp4s = rawVariants
      .filter((v) => v && v.url && String(v.content_type || '').toLowerCase().includes('mp4'))
      .map((v) => {
        const res = parseResolutionFromVideoUrl(v.url);
        return {
          url: v.url,
          bitrate: typeof v.bitrate === 'number' ? v.bitrate : 0,
          width: res.width,
          height: res.height,
          quality_label: res.quality_label || (isGif ? 'GIF' : 'mp4'),
        };
      })
      .sort((a, b) => b.bitrate - a.bitrate);

    if (mp4s.length > 0) {
      const best = mp4s[0];
      const entry = {
        type: 'video',
        media_kind: mediaKind,
        url: best.url,
        thumbnail_url: thumbUrl || null,
        width: best.width || null,
        height: best.height || null,
        quality_tier: best.quality_label,
        is_gif: !!isGif,
        variants: mp4s,
        selected: true,
      };
      if (typeof videoInfo?.duration_millis === 'number') {
        entry.duration_s = Math.round(videoInfo.duration_millis / 100) / 10;
      }
      return entry;
    }

    if (thumbUrl) {
      return {
        type: 'video',
        media_kind: mediaKind,
        url: thumbUrl,
        thumbnail_url: thumbUrl,
        missing_url: true,
        selected: true,
      };
    }
    return null;
  }

  function extractLivestreamFromCard(tweet) {
    const cardLegacy = tweet?.card?.legacy;
    const cardName = String(cardLegacy?.name || '').toLowerCase();
    const urls = tweet?.legacy?.entities?.urls || [];
    const broadcastUrlObj = urls.find((u) =>
      /\/i\/broadcasts\/|pscp\.tv|periscope\.tv/i.test(String(u?.expanded_url || ''))
    );

    const isBroadcastCard = /broadcast|live_event|periscope/i.test(cardName);
    if (!isBroadcastCard && !broadcastUrlObj) return null;

    let thumbUrl = null;
    let bUrl = broadcastUrlObj?.expanded_url || '';
    const bindings = Array.isArray(cardLegacy?.binding_values) ? cardLegacy.binding_values : [];
    for (const bv of bindings) {
      const k = String(bv?.key || '').toLowerCase();
      const val = bv?.value;
      if (!val) continue;
      if (!thumbUrl && val.image_value?.url && /thumb|image|cover|poster/.test(k)) {
        thumbUrl = val.image_value.url;
      }
      if (!bUrl && val.string_value && /broadcast_url|card_url/.test(k) && /^https?:\/\//i.test(val.string_value)) {
        bUrl = val.string_value;
      }
    }
    return {
      type: 'video',
      media_kind: 'livestream',
      url: thumbUrl || bUrl || '',
      thumbnail_url: thumbUrl || null,
      broadcast_url: bUrl || '',
      missing_url: true,
      quality_tier: 'Live',
      selected: true,
    };
  }

  function extractMediaFromTweet(tweet, forcedMediaKind = null) {
    const legacy = tweet?.legacy || {};
    const rawMedia =
      legacy?.extended_entities?.media ||
      legacy?.entities?.media ||
      [];
    const items = [];
    const seenUrls = new Set();
    let hasLivestream = forcedMediaKind === 'livestream';

    for (const m of rawMedia) {
      if (!m || typeof m !== 'object') continue;
      const mtype = String(m.type || '').toLowerCase();
      if (mtype === 'photo') {
        const img = buildImageMediaEntry(
          m.media_url_https || m.media_url,
          m.original_info?.width || null,
          m.original_info?.height || null
        );
        if (img && !seenUrls.has(img.url)) {
          seenUrls.add(img.url);
          items.push(img);
        }
      } else if (mtype === 'video' || mtype === 'animated_gif') {
        const isLive = forcedMediaKind === 'livestream' || Boolean(m.additional_media_info?.monetizable === false && /broadcast|live/i.test(String(m.expanded_url || '')));
        if (isLive) hasLivestream = true;
        const vid = buildVideoMediaEntry(
          m.video_info,
          m.media_url_https || m.media_url || null,
          mtype === 'animated_gif',
          isLive ? 'livestream' : 'video'
        );
        if (vid && !seenUrls.has(vid.url)) {
          seenUrls.add(vid.url);
          items.push(vid);
        }
      }
    }

    const liveCard = extractLivestreamFromCard(tweet);
    if (liveCard) {
      hasLivestream = true;
      if (items.length === 0) {
        items.push(liveCard);
      } else {
        for (const it of items) {
          if (it.type === 'video') it.media_kind = 'livestream';
        }
      }
    }

    return { items, hasLivestream };
  }

  function expandTweetText(tweet) {
    const noteResult = tweet?.note_tweet?.note_tweet_results?.result;
    let text = noteResult?.text || tweet?.legacy?.full_text || tweet?.legacy?.text || '';
    const urlEntities = [
      ...(noteResult?.entity_set?.urls || []),
      ...(tweet?.legacy?.entities?.urls || []),
    ];
    for (const u of urlEntities) {
      if (u?.url && u?.expanded_url) {
        text = text.split(u.url).join(u.expanded_url);
      }
    }
    const mediaEntities = tweet?.legacy?.extended_entities?.media || tweet?.legacy?.entities?.media || [];
    for (const m of mediaEntities) {
      if (m?.url) {
        text = text.split(m.url).join('');
      }
    }
    return text.replace(/[ \t]+\n/g, '\n').trim();
  }

  function findArticleResultInTweet(tweet) {
    return (
      tweet?.article?.article_results?.result ||
      tweet?.article_results?.result ||
      (tweet?.__typename === 'Article' ? tweet : null)
    );
  }

  function parseArticleContent(articleResult, mediaList) {
    if (!articleResult || typeof articleResult !== 'object') return null;
    const title = String(articleResult.title || '').trim();
    const previewText = String(articleResult.preview_text || '').trim();
    const plainText = String(articleResult.plain_text || '').trim();
    const articleId = String(articleResult.rest_id || articleResult.id || '');

    const coverInfo = articleResult.cover_media?.media_info;
    if (coverInfo) {
      let cover = null;
      if (coverInfo.original_img_url) {
        cover = buildImageMediaEntry(
          coverInfo.original_img_url,
          coverInfo.original_img_width || null,
          coverInfo.original_img_height || null,
          'cover'
        );
      } else if (coverInfo.preview_image?.original_img_url) {
        cover = buildImageMediaEntry(
          coverInfo.preview_image.original_img_url,
          coverInfo.preview_image.original_img_width || null,
          coverInfo.preview_image.original_img_height || null,
          'cover'
        );
      }
      if (cover && !mediaList.some((m) => m.url === cover.url)) {
        mediaList.push(cover);
      }
    }

    const entityMediaMap = new Map();
    const rawEntities = Array.isArray(articleResult.media_entities)
      ? articleResult.media_entities
      : [];
    for (const me of rawEntities) {
      const mid = String(me?.media_id || me?.id || '');
      const info = me?.media_info;
      if (!mid || !info) continue;
      let built = null;
      const vidVariants = Array.isArray(info.variants)
        ? info.variants
        : Array.isArray(info.video_info?.variants)
          ? info.video_info.variants
          : null;
      if (info.__typename === 'ApiVideo' || info.__typename === 'ApiGif' || vidVariants) {
        built = buildVideoMediaEntry(
          { variants: vidVariants || [], duration_millis: info.duration_millis },
          info.preview_image?.original_img_url || info.original_img_url || null,
          info.__typename === 'ApiGif',
          'video'
        );
      } else if (info.original_img_url || info.preview_image?.original_img_url) {
        const imgUrl = info.original_img_url || info.preview_image?.original_img_url;
        built = buildImageMediaEntry(
          imgUrl,
          info.original_img_width || info.preview_image?.original_img_width || null,
          info.original_img_height || info.preview_image?.original_img_height || null,
          'inline'
        );
      }
      if (built) entityMediaMap.set(mid, built);
    }

    const cs = articleResult.content_state;
    const blocks = [];
    const hasRichBlocks = Boolean(cs && Array.isArray(cs.blocks) && cs.blocks.length > 0);
    const addMediaAndGetIndex = (entry) => {
      const existingIdx = mediaList.findIndex((m) => m.url === entry.url);
      if (existingIdx >= 0) return existingIdx;
      mediaList.push(entry);
      return mediaList.length - 1;
    };

    if (hasRichBlocks) {
      const eMap = new Map();
      if (Array.isArray(cs.entityMap)) {
        for (const item of cs.entityMap) {
          if (item && item.key !== undefined) eMap.set(String(item.key), item.value);
        }
      } else if (cs.entityMap && typeof cs.entityMap === 'object') {
        for (const [k, v] of Object.entries(cs.entityMap)) {
          eMap.set(String(k), v);
        }
      }

      for (const blk of cs.blocks) {
        if (!blk || typeof blk !== 'object') continue;
        const btype = String(blk.type || 'unstyled');
        const txt = String(blk.text || '');

        if (btype === 'atomic') {
          const ranges = Array.isArray(blk.entityRanges) ? blk.entityRanges : [];
          for (const er of ranges) {
            const ent = eMap.get(String(er.key));
            if (!ent) continue;
            const etype = String(ent.type || '').toUpperCase();
            if (etype === 'MEDIA' || etype === 'IMAGE' || etype === 'VIDEO') {
              const mItems = Array.isArray(ent.data?.mediaItems)
                ? ent.data.mediaItems
                : (ent.data?.mediaId || ent.data?.media_id)
                  ? [{ mediaId: ent.data.mediaId || ent.data.media_id }]
                  : [];
              for (const mi of mItems) {
                const mid = String(mi?.mediaId || mi?.media_id || '');
                const found = entityMediaMap.get(mid);
                if (found) {
                  const idx = addMediaAndGetIndex(found);
                  blocks.push({ type: 'media', media_index: idx });
                }
              }
            } else if (etype === 'MARKDOWN' || etype === 'CODE') {
              const codeTxt = String(ent.data?.markdown || ent.data?.code || '').trim();
              if (codeTxt) blocks.push({ type: 'code', text: codeTxt });
            } else if (etype === 'TWEET' && ent.data?.tweetId) {
              blocks.push({
                type: 'quote',
                text: `https://x.com/i/status/${ent.data.tweetId}`,
              });
            }
          }
          continue;
        }

        if (!txt.trim()) continue;
        if (btype === 'header-one') blocks.push({ type: 'heading', level: 1, text: txt });
        else if (btype === 'header-two') blocks.push({ type: 'heading', level: 2, text: txt });
        else if (btype === 'header-three') blocks.push({ type: 'heading', level: 3, text: txt });
        else if (btype === 'blockquote') blocks.push({ type: 'quote', text: txt });
        else if (btype === 'code-block') blocks.push({ type: 'code', text: txt });
        else if (btype === 'unordered-list-item' || btype === 'ordered-list-item') {
          blocks.push({ type: 'list_item', text: txt });
        } else {
          blocks.push({ type: 'paragraph', text: txt });
        }
      }
    } else if (plainText) {
      for (const para of plainText.split(/\n{2,}/)) {
        const cleaned = para.trim();
        if (cleaned) blocks.push({ type: 'paragraph', text: cleaned });
      }
    }

    // Preserve any inline media_entities even when content_state omits or fails to match an entity
    for (const found of entityMediaMap.values()) {
      addMediaAndGetIndex(found);
    }

    return {
      articleId,
      title,
      previewText: previewText || plainText.slice(0, 300),
      blocks,
      articleIncomplete: !hasRichBlocks && (blocks.length === 0 || entityMediaMap.size > 0),
    };
  }

  function resolvePrimaryCategory(item) {
    if (item.product_type === 'article') return 'article';
    if (item.is_repost) return 'repost';
    if (item.is_reply) return 'reply';
    return 'post';
  }

  function parseTweetResult(rawResult, bucketName, extraMeta = {}) {
    const outer = unwrapTweetResult(rawResult);
    if (!outer) return null;

    // CRITICAL INVARIANT: On Profile pages, NEVER ingest foreign parent tweets from Replies conversation modules!
    if (bucketName !== 'bookmarks' && extraMeta.enforceOwner !== false) {
      const targetUser = extraMeta.targetUsername ?? state.username;
      const targetUid = extraMeta.targetUserId ?? state.userId;
      if ((targetUser || targetUid) && !isAuthoredByTarget(outer, targetUser, targetUid)) {
        state.filteredOthersCount++;
        return null;
      }
    }

    const outerLegacy = outer.legacy || {};
    const outerAuthor = extractUserScreenName(outer);
    const rtRaw = outerLegacy.retweeted_status_result?.result;
    const inner = rtRaw ? unwrapTweetResult(rtRaw) : null;

    const isRepost = !!inner;
    const tweet = inner || outer;
    const legacy = tweet.legacy || {};
    const tweetId = String(tweet.rest_id || legacy.id_str || '');
    if (!tweetId || !/^\d+$/.test(tweetId)) return null;

    const originalAuthor = extractUserScreenName(tweet) || outerAuthor || '';
    const isReply = !isRepost && Boolean(legacy.in_reply_to_status_id_str || legacy.in_reply_to_user_id_str);
    const replyToScreen = String(legacy.in_reply_to_screen_name || '');
    const isSelfReply =
      isReply &&
      Boolean(replyToScreen && outerAuthor && replyToScreen.toLowerCase() === outerAuthor.toLowerCase());
    const takenAt = parseTwitterTimestamp(legacy.created_at) ?? parseTwitterTimestamp(outerLegacy.created_at);

    let quotedPost = null;
    let quotedMedia = [];
    const qRaw = tweet.quoted_status_result?.result;
    const qTweet = qRaw ? unwrapTweetResult(qRaw) : null;
    if (qTweet) {
      const qId = String(qTweet.rest_id || qTweet.legacy?.id_str || '');
      const qAuthor = extractUserScreenName(qTweet);
      const qText = expandTweetText(qTweet);
      const qExtracted = extractMediaFromTweet(qTweet, null);
      quotedMedia = qExtracted.items.map((m) => ({
        ...m,
        from_quote: true,
        quoted_author: qAuthor,
        quoted_id: qId,
      }));
      if (qId || qText || quotedMedia.length > 0) {
        quotedPost = {
          id: qId,
          author: qAuthor,
          text: qText,
          taken_at: parseTwitterTimestamp(qTweet.legacy?.created_at),
          url: qAuthor && qId ? `https://x.com/${qAuthor}/status/${qId}` : (qId ? `https://x.com/i/status/${qId}` : ''),
          media_count: quotedMedia.length,
        };
      }
    }
    const isQuote = Boolean(quotedPost || legacy.is_quote_status);

    const { items: ownMedia, hasLivestream } = extractMediaFromTweet(tweet, extraMeta.forcedMediaKind || null);
    const media = [...ownMedia];
    for (const qm of quotedMedia) {
      if (!media.some((x) => x.url === qm.url)) media.push(qm);
    }
    let text = expandTweetText(tweet);
    let title = '';
    let blocks = null;
    let articleId = '';
    let articleIncomplete = false;
    let productType = 'post';

    const artRes = findArticleResultInTweet(tweet);
    if (artRes) {
      const parsedArt = parseArticleContent(artRes, media);
      if (parsedArt) {
        productType = 'article';
        title = parsedArt.title;
        articleId = parsedArt.articleId;
        articleIncomplete = parsedArt.articleIncomplete;
        if (parsedArt.blocks.length > 0) {
          blocks = parsedArt.blocks;
          if (!text || /^https:\/\/x\.com\/i\/article\/\d+$/i.test(text)) {
            text = parsedArt.previewText || parsedArt.blocks.map((b) => b.text || '').filter(Boolean).join('\n\n');
          }
        } else if ((!text || /^https:\/\/x\.com\/i\/article\/\d+$/i.test(text)) && parsedArt.previewText) {
          text = parsedArt.previewText;
        }
      }
    }

    const postUrl = originalAuthor
      ? `https://x.com/${originalAuthor}/status/${tweetId}`
      : `https://x.com/i/status/${tweetId}`;

    const mediaKinds = Array.from(new Set(media.map((m) => m.media_kind || (m.type === 'video' ? 'video' : 'photo'))));
    const category = resolvePrimaryCategory({ product_type: productType, is_repost: isRepost, is_reply: isReply });

    const entry = {
      shortcode: tweetId,
      id: tweetId,
      taken_at: takenAt,
      owner_username: originalAuthor,
      original_author: originalAuthor,
      reposted_by: isRepost ? outerAuthor : '',
      url: postUrl,
      category,
      product_type: productType,
      text,
      caption: text,
      is_repost: isRepost,
      is_reply: isReply,
      is_self_reply: isSelfReply,
      is_quote: isQuote,
      is_livestream: hasLivestream || mediaKinds.includes('livestream'),
      media_kinds: mediaKinds,
      selected: true,
      media,
    };

    if (title) entry.title = title;
    if (articleId) entry.article_id = articleId;
    if (blocks && blocks.length > 0) entry.blocks = blocks;
    if (articleIncomplete) entry.article_incomplete = true;
    if (quotedPost) entry.quoted_post = quotedPost;

    if (bucketName === 'bookmarks') {
      const colName = extraMeta.folderName || 'all_bookmarks';
      entry.collection_name = colName;
      entry.folder_name = colName;
      entry.collections = [colName];
      if (extraMeta.folderId) entry.collection_ids = [String(extraMeta.folderId)];
    }

    return entry;
  }

  function isIgnoredTimelineEntryId(entryId) {
    const id = String(entryId || '').toLowerCase();
    return (
      id.startsWith('promoted-') ||
      id.startsWith('who-to-follow-') ||
      id.startsWith('who-to-subscribe-') ||
      id.startsWith('profile-conversation-promoted-') ||
      id.startsWith('toptabscomponent-')
    );
  }

  function extractTimelineEntries(json) {
    const tweets = [];
    let bottomCursor = null;

    function collectFromContent(content, entryId = '') {
      if (!content || typeof content !== 'object') return;
      if (isIgnoredTimelineEntryId(entryId)) return;
      if (content.cursorType === 'Bottom' && typeof content.value === 'string' && content.value) {
        bottomCursor = content.value;
        return;
      }
      if (content.itemContent?.promotedMetadata) return;
      const itemTweet = content.itemContent?.tweet_results?.result;
      if (itemTweet) tweets.push(itemTweet);
      if (Array.isArray(content.items)) {
        for (const sub of content.items) {
          if (isIgnoredTimelineEntryId(sub?.entryId) || sub?.item?.itemContent?.promotedMetadata) continue;
          const subTweet = sub?.item?.itemContent?.tweet_results?.result;
          if (subTweet) tweets.push(subTweet);
        }
      }
    }

    function walk(obj, depth, seen) {
      if (!obj || typeof obj !== 'object' || depth > 9 || seen.has(obj)) return;
      seen.add(obj);

      if (Array.isArray(obj.instructions)) {
        for (const inst of obj.instructions) {
          if (!inst || typeof inst !== 'object') continue;
          if (Array.isArray(inst.entries)) {
            for (const entry of inst.entries) collectFromContent(entry?.content, entry?.entryId);
          }
          if (inst.entry?.content) {
            collectFromContent(inst.entry.content, inst.entry?.entryId);
          }
          if (Array.isArray(inst.moduleItems)) {
            for (const mi of inst.moduleItems) {
              if (isIgnoredTimelineEntryId(mi?.entryId) || mi?.item?.itemContent?.promotedMetadata) continue;
              const t = mi?.item?.itemContent?.tweet_results?.result;
              if (t) tweets.push(t);
            }
          }
        }
        return;
      }

      if (obj.tweetResult?.result) {
        tweets.push(obj.tweetResult.result);
      }

      for (const k of Object.keys(obj)) {
        const v = obj[k];
        if (v && typeof v === 'object') walk(v, depth + 1, seen);
      }
    }

    walk(json, 0, new WeakSet());
    return { tweets, bottomCursor };
  }

  function extractBookmarkFoldersFromJson(json) {
    const folders = [];
    function walk(obj, depth, seen) {
      if (!obj || typeof obj !== 'object' || depth > 7 || seen.has(obj)) return;
      seen.add(obj);
      if (Array.isArray(obj)) {
        for (const el of obj) walk(el, depth + 1, seen);
        return;
      }
      if (typeof obj.id === 'string' && /^\d+$/.test(obj.id) && typeof obj.name === 'string' && obj.name.trim()) {
        folders.push({ id: obj.id, name: obj.name.trim() });
      }
      for (const k of Object.keys(obj)) {
        const v = obj[k];
        if (v && typeof v === 'object') walk(v, depth + 1, seen);
      }
    }
    walk(json, 0, new WeakSet());
    return folders;
  }

  // ---- Deduplication & Upsert Quality Scoring ----
  function itemQualityScore(item) {
    let score = (item.media || []).reduce((s, m) => s + (m.missing_url ? 1 : 100), 0);
    if (Array.isArray(item.blocks) && item.blocks.length > 0) score += 1000 + item.blocks.length * 10;
    if (item.text) score += Math.min(200, item.text.length);
    if (item.quoted_post) score += 50;
    if (typeof item.taken_at === 'number') score += 30;
    return score;
  }

  function mergeItemFields(existing, incoming) {
    const incomingBetter = itemQualityScore(incoming) > itemQualityScore(existing);
    const base = incomingBetter ? { ...existing, ...incoming } : { ...incoming, ...existing };
    const incHasBlocks = Array.isArray(incoming.blocks) && incoming.blocks.length > 0;
    const exHasBlocks = Array.isArray(existing.blocks) && existing.blocks.length > 0;
    const incHasMediaBlk = incHasBlocks && incoming.blocks.some((b) => typeof b?.media_index === 'number');
    const exHasMediaBlk = exHasBlocks && existing.blocks.some((b) => typeof b?.media_index === 'number');
    const chooseIncomingBlocks =
      incHasBlocks &&
      (!exHasBlocks ||
        (incHasMediaBlk && !exHasMediaBlk) ||
        (incHasMediaBlk === exHasMediaBlk && incoming.blocks.length >= existing.blocks.length));
    if (chooseIncomingBlocks) {
      base.blocks = incoming.blocks;
      if (incHasMediaBlk && Array.isArray(incoming.media) && incoming.media.length > 0) {
        base.media = incoming.media;
      }
      if (!incoming.article_incomplete) delete base.article_incomplete;
    } else if (exHasBlocks) {
      base.blocks = existing.blocks;
      if (exHasMediaBlk && Array.isArray(existing.media) && existing.media.length > 0) {
        base.media = existing.media;
      }
      if (!existing.article_incomplete) delete base.article_incomplete;
    }
    if ((incoming.text || '').length > (existing.text || '').length) {
      base.text = incoming.text;
      base.caption = incoming.text;
    }
    if (existing.is_livestream || incoming.is_livestream) base.is_livestream = true;
    const kinds = Array.from(new Set([...(existing.media_kinds || []), ...(incoming.media_kinds || [])]));
    if (kinds.length > 0) base.media_kinds = kinds;
    // Preserve accurate category (article > repost > reply > post, except never overwrite own post with repost)
    if (!existing.is_repost && incoming.is_repost) {
      base.is_repost = false;
      base.reposted_by = '';
    }
    base.category = resolvePrimaryCategory(base);
    if (existing.selected === false) base.selected = false;
    return base;
  }

  function upsertProfileItem(item, persist = true) {
    if (!item || !item.id) return;
    if (!item.category) item.category = resolvePrimaryCategory(item);
    const existing = state.profileItems.get(item.id);
    state.profileItems.set(item.id, existing ? mergeItemFields(existing, item) : item);
    if (persist) scheduleSaveProfile();
  }

  function upsertBookmarkBucket(bKey, item, folderId = null, folderName = 'all_bookmarks', persist = true) {
    if (!bKey || !item) return;
    const b = getOrCreateBookmarkBucket(bKey, folderId, folderName);
    const tagged = {
      ...item,
      collection_name: b.name,
      folder_name: b.name,
      collections: [b.name],
      collection_ids: b.id ? [b.id] : [],
    };
    const existing = b.items.get(item.id);
    b.items.set(item.id, existing ? mergeItemFields(existing, tagged) : tagged);
    if (persist) scheduleSaveBookmarks();
  }

  function getProfileCategoryCounts() {
    const c = { post: 0, reply: 0, repost: 0, article: 0, ownPhotos: 0, ownVideos: 0, ownLivestreams: 0, quotedMedia: 0 };
    for (const item of state.profileItems.values()) {
      const cat = item.category || resolvePrimaryCategory(item);
      if (cat in c) c[cat]++;
      if (cat !== 'repost') {
        for (const m of item.media || []) {
          if (m.from_quote) {
            c.quotedMedia++;
            continue;
          }
          const mk = m.media_kind || (m.type === 'video' ? 'video' : 'photo');
          if (mk === 'photo') c.ownPhotos++;
          else if (mk === 'livestream') c.ownLivestreams++;
          else c.ownVideos++;
        }
      }
    }
    c.total = c.post + c.reply + c.repost + c.article;
    c.ownMediaTotal = c.ownPhotos + c.ownVideos + c.ownLivestreams;
    return c;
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
      console.warn('[X Archiver] IndexedDB save failed:', e);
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

  let saveProfileTimer = null;
  function scheduleSaveProfile() {
    if (!state.username || state.idbLoadedForProfile !== state.username) return;
    if (saveProfileTimer) clearTimeout(saveProfileTimer);
    saveProfileTimer = setTimeout(() => {
      const u = state.username;
      if (!u || state.idbLoadedForProfile !== u) return;
      idbPut({
        key: `profile:${u.toLowerCase()}`,
        schema_v: 2,
        username: u,
        user_id: state.userId,
        expected_post_count: state.expectedPostCount,
        updated_at: Date.now(),
        items: Array.from(state.profileItems.values()),
      });
    }, 600);
  }

  let saveBmTimer = null;
  function scheduleSaveBookmarks() {
    if (!state.idbLoadedBookmarks) return;
    if (saveBmTimer) clearTimeout(saveBmTimer);
    saveBmTimer = setTimeout(() => {
      const buckets = [];
      for (const [bKey, b] of state.bookmarkBuckets.entries()) {
        if (b.items.size === 0) continue;
        buckets.push({
          key: bKey,
          id: b.id || null,
          name: b.name || 'all_bookmarks',
          posts: Array.from(b.items.values()),
        });
      }
      idbPut({
        key: 'bookmarks:self',
        updated_at: Date.now(),
        buckets_version: 1,
        buckets,
      });
    }, 600);
  }

  async function loadProfileFromIdb(username) {
    const rec = await idbGet(`profile:${username.toLowerCase()}`);
    if (state.username !== username) return;
    // Only restore v2 owner-verified caches so old v1 foreign-polluted caches never contaminate!
    if (rec && rec.schema_v === 2 && Array.isArray(rec.items)) {
      if (!state.userId && rec.user_id) state.userId = String(rec.user_id);
      if (state.expectedPostCount === null && typeof rec.expected_post_count === 'number') {
        state.expectedPostCount = rec.expected_post_count;
      }
      for (const it of rec.items) {
        if (it?.id) {
          state.restoredProfileIds.add(String(it.id));
          upsertProfileItem(it, false);
        }
      }
      if (state.profileItems.size > 0 && !state.running) {
        setStatus(getT().restored(state.profileItems.size), 'info', 'profile');
      }
    }
    state.idbLoadedForProfile = username;
    updateUI();
  }

  async function loadBookmarksFromIdb() {
    if (state.idbLoadedBookmarks) return;
    const rec = await idbGet('bookmarks:self');
    if (rec && Array.isArray(rec.buckets)) {
      for (const sb of rec.buckets) {
        if (!sb?.key || !Array.isArray(sb.posts)) continue;
        for (const it of sb.posts) {
          if (it?.id) {
            state.restoredBookmarkIds.add(String(it.id));
            upsertBookmarkBucket(sb.key, it, sb.id || null, sb.name || 'all_bookmarks', false);
          }
        }
      }
    }
    state.idbLoadedBookmarks = true;
    updateUI();
  }

  // ---- Structure-First GraphQL Classification ----
  function extractOperationName(url) {
    const m = String(url || '').match(/\/graphql\/[^/]+\/([A-Za-z0-9_]+)/);
    return m ? m[1] : '';
  }

  function extractHeadersObj(rawHeaders) {
    const out = {};
    if (!rawHeaders) return out;
    try {
      const entries =
        rawHeaders instanceof Headers
          ? rawHeaders.entries()
          : Array.isArray(rawHeaders)
          ? rawHeaders
          : Object.entries(rawHeaders);
      for (const [k, v] of entries) {
        const kl = String(k).toLowerCase();
        if (CAPTURE_HEADER_ALLOW.has(kl)) out[kl] = String(v);
      }
    } catch (_) {}
    return out;
  }

  function isXGraphqlUrl(url) {
    return typeof url === 'string' && /\/(?:i\/api\/)?graphql\/[^/]+\/[A-Za-z0-9_]+/.test(url);
  }

  function classifyProfileGraphQL(opName, json, route) {
    const opLow = String(opName || '').toLowerCase();
    if (!opLow) return null;
    for (const bad of NON_PROFILE_OPS) {
      if (opLow.includes(bad)) return null;
    }

    const hasUserResult = Boolean(
      json?.data?.user?.result ||
      json?.data?.user_result_by_screen_name?.result ||
      json?.data?.user_result?.result
    );

    if (!hasUserResult && !/user|profile|tweet|media|article|repost|photo|video|live|broadcast/i.test(opLow)) {
      return null;
    }

    if (opLow.includes('article') || route.subTab === 'articles') {
      return { tplKey: 'articles', forcedMediaKind: null };
    }
    if (opLow.includes('livestream') || opLow.includes('broadcast') || route.subTab === 'livestreams') {
      return { tplKey: 'media_livestreams', forcedMediaKind: 'livestream' };
    }
    if (opLow.includes('video') || route.subTab === 'videos') {
      return { tplKey: 'media_videos', forcedMediaKind: 'video' };
    }
    if (opLow.includes('photo') || route.subTab === 'photos') {
      return { tplKey: 'media_photos', forcedMediaKind: 'photo' };
    }
    if (opLow.includes('media') || route.subTab === 'media') {
      return { tplKey: 'media', forcedMediaKind: null };
    }
    if (opLow.includes('repost') || opLow.includes('retweet') || route.subTab === 'reposts') {
      return { tplKey: 'reposts', forcedMediaKind: null };
    }
    if (opLow.includes('repl') || route.subTab === 'replies') {
      return { tplKey: 'replies', forcedMediaKind: null };
    }
    if (hasUserResult || opLow.includes('tweet') || opLow.includes('post') || opLow.includes('timeline')) {
      return { tplKey: 'posts', forcedMediaKind: null };
    }
    return null;
  }

  function recordRecentOp(opName) {
    if (!opName) return;
    if (!state.recentOps.includes(opName)) {
      state.recentOps.unshift(opName);
      if (state.recentOps.length > 6) state.recentOps.pop();
    }
  }

  function parseRequestVarsAndFeatures(reqUrl, bodyStr = '') {
    let vars = {};
    let featuresStr = '';
    try {
      const uObj = new URL(reqUrl, typeof location !== 'undefined' ? location.origin : 'https://x.com');
      const vStr = uObj.searchParams.get('variables');
      if (vStr) vars = JSON.parse(vStr);
      const fStr = uObj.searchParams.get('features');
      if (fStr) featuresStr = fStr;
    } catch (_) {}

    if (Object.keys(vars).length === 0 && bodyStr) {
      try {
        const bodyObj = JSON.parse(bodyStr);
        if (bodyObj && typeof bodyObj.variables === 'object') vars = bodyObj.variables;
        if (bodyObj && typeof bodyObj.features === 'object') featuresStr = JSON.stringify(bodyObj.features);
      } catch (_) {}
    }
    return { vars, featuresStr };
  }

  function processCapturedGraphQL(reqUrl, method, headersObj, respText, bodyStr = '') {
    const opName = extractOperationName(reqUrl);
    if (!opName) return;

    if (headersObj && headersObj.authorization) {
      state.lastAuthHeaders = { ...state.lastAuthHeaders, ...headersObj };
    }

    let json;
    try {
      json = JSON.parse(respText);
    } catch (_) {
      return;
    }
    if (!json || typeof json !== 'object') return;

    state.gqlSeenCount++;
    syncRouteState();

    const { vars, featuresStr } = parseRequestVarsAndFeatures(reqUrl, bodyStr);
    if (featuresStr && featuresStr.length > state.lastFeaturesStr.length) {
      state.lastFeaturesStr = featuresStr;
    }

    const fullUrl = reqUrl.startsWith('http')
      ? reqUrl
      : new URL(reqUrl, typeof location !== 'undefined' ? location.origin : 'https://x.com').href;
    const hadCursor = !!vars.cursor;

    // 1. User profile metadata
    if (opName === 'UserByScreenName' || opName === 'UserByRestId') {
      const u = json?.data?.user?.result;
      const screen = u?.core?.screen_name || u?.legacy?.screen_name || '';
      const uid = String(u?.rest_id || '');
      if (state.username && screen.toLowerCase() === state.username.toLowerCase()) {
        if (/^\d+$/.test(uid)) state.userId = uid;
        if (typeof u?.legacy?.statuses_count === 'number') {
          state.expectedPostCount = u.legacy.statuses_count;
        }
        updateUI();
      }
      return;
    }

    // 2. Bookmark folder names
    if (opName.toLowerCase().includes('bookmarkfolder') && !opName.toLowerCase().includes('timeline')) {
      const folders = extractBookmarkFoldersFromJson(json);
      for (const f of folders) state.folderNames.set(f.id, f.name);
      updateUI();
      return;
    }

    // 3. TweetDetail / TweetResultByRestId (captures detail template + passively hydrates articles!)
    if (opName === 'TweetDetail' || opName === 'TweetResultByRestId') {
      recordRecentOp(opName);
      state.gqlTemplates.detail = {
        url: fullUrl,
        method: method || 'GET',
        headers: headersObj,
        opName,
      };
      const { tweets } = extractTimelineEntries(json);
      for (const raw of tweets) {
        const parsed = parseTweetResult(raw, 'detail', { enforceOwner: false });
        if (!parsed) continue;
        if (state.profileItems.has(parsed.id)) upsertProfileItem(parsed);
        for (const [bKey, b] of state.bookmarkBuckets.entries()) {
          if (b.items.has(parsed.id)) upsertBookmarkBucket(bKey, parsed, b.id, b.name);
        }
      }
      updateUI();
      return;
    }

    // 4. Bookmarks, BookmarkFolderTimeline & Likes (/i/history & /i/history/likes)
    if (opName === 'Bookmarks' || opName === 'BookmarkFolderTimeline' || opName === 'Likes' || opName === 'UserLikes') {
      recordRecentOp(opName);
      const route = getRouteInfo();
      const isLikesOp = opName === 'Likes' || opName === 'UserLikes';
      const folderId =
        opName === 'BookmarkFolderTimeline'
          ? String(vars.bookmark_collection_id || vars.folder_id || route.folderId || '')
          : null;
      const bKey = isLikesOp ? 'likes' : makeBookmarkBucketKey(folderId);
      const folderName = isLikesOp
        ? 'likes'
        : folderId
        ? (state.folderNames.get(folderId) || (route.folderId === folderId ? route.folderName : '') || `folder_${folderId}`)
        : 'all_bookmarks';

      const { tweets, bottomCursor } = extractTimelineEntries(json);
      let added = 0;
      for (const raw of tweets) {
        const parsed = parseTweetResult(raw, 'bookmarks', { folderId, folderName, enforceOwner: false });
        if (parsed) {
          if (isLikesOp) parsed.is_like = true;
          upsertBookmarkBucket(bKey, parsed, folderId, folderName);
          added++;
        }
      }

      const prevTpl = state.bookmarkTemplates.get(bKey);
      state.bookmarkTemplates.set(bKey, {
        url: fullUrl,
        method: method || 'GET',
        headers: headersObj,
        opName,
        isLikes: isLikesOp,
        bucketKey: bKey,
        folderId,
        folderName,
        lastCursor: bottomCursor || null,
        hasNextPage: !!bottomCursor && added > 0,
        restartFromStart: !!prevTpl?.restartFromStart || (!prevTpl && hadCursor),
        fullSweepDone: false,
      });
      console.log(`[X Archiver] Captured ${isLikesOp ? 'likes' : 'bookmarks'} (${opName}) added=${added} hasNext=${!!bottomCursor && added > 0}`);
      updateUI();
      return;
    }

    // 5. Structure-first Profile timeline detection
    const route = getRouteInfo();
    const matched = classifyProfileGraphQL(opName, json, route);
    if (!matched) return;

    const { tweets, bottomCursor } = extractTimelineEntries(json);
    if (tweets.length === 0 && !bottomCursor) return;

    const reqUid = vars.userId ? String(vars.userId) : '';
    if (reqUid && state.userId && reqUid !== state.userId) return;
    if (reqUid && !state.userId && state.username) state.userId = reqUid;

    recordRecentOp(opName);

    let added = 0;
    for (const raw of tweets) {
      const parsed = parseTweetResult(raw, 'profile', {
        forcedMediaKind: matched.forcedMediaKind,
        enforceOwner: true,
      });
      if (parsed) {
        upsertProfileItem(parsed);
        added++;
      }
    }

    const prevTpl = state.gqlTemplates[matched.tplKey];
    state.gqlTemplates[matched.tplKey] = {
      url: fullUrl,
      method: method || 'GET',
      headers: headersObj,
      bodyStr: method === 'POST' ? bodyStr : '',
      opName,
      tplKey: matched.tplKey,
      forcedMediaKind: matched.forcedMediaKind,
      lastCursor: bottomCursor || null,
      hasNextPage: !!bottomCursor && tweets.length > 0,
      restartFromStart: !!prevTpl?.restartFromStart || (!prevTpl && hadCursor),
      fullSweepDone: false,
    };
    console.log(`[X Archiver] Captured ${matched.tplKey} (${opName}) ownAdded=${added} rawTweets=${tweets.length} hasNext=${!!bottomCursor && tweets.length > 0}`);
    updateUI();
  }

  // ---- Hook native fetch & XHR on unsafeWindow ----
  const origFetch = pageWin.fetch;
  if (typeof origFetch === 'function') {
    pageWin.fetch = function (...args) {
      let url = '';
      let method = 'GET';
      let headersObj = {};
      let bodyStr = '';
      try {
        const req = args[0];
        const opts = args[1] || {};
        if (typeof req === 'string') url = req;
        else if (req instanceof URL) url = req.href;
        else if (req && typeof req === 'object') {
          url = req.url || '';
          method = req.method || 'GET';
          headersObj = { ...extractHeadersObj(req.headers) };
        }
        if (opts.method) method = opts.method;
        if (opts.headers) headersObj = { ...headersObj, ...extractHeadersObj(opts.headers) };
        if (typeof opts.body === 'string') bodyStr = opts.body;
      } catch (_) {}

      const promise = origFetch.apply(this, args);
      if (isXGraphqlUrl(url)) {
        promise
          .then(async (resp) => {
            try {
              const txt = await resp.clone().text();
              processCapturedGraphQL(url, method, headersObj, txt, bodyStr);
            } catch (_) {}
          })
          .catch(() => {});
      }
      return promise;
    };
  }

  if (pageWin.XMLHttpRequest && pageWin.XMLHttpRequest.prototype) {
    const origOpen = pageWin.XMLHttpRequest.prototype.open;
    const origSetHeader = pageWin.XMLHttpRequest.prototype.setRequestHeader;
    const origSend = pageWin.XMLHttpRequest.prototype.send;
    pageWin.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this._xaMethod = method || 'GET';
      this._xaUrl = typeof url === 'string' ? url : url?.href || '';
      this._xaHeaders = {};
      return origOpen.call(this, method, url, ...rest);
    };
    pageWin.XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
      try {
        const kl = String(k).toLowerCase();
        if (CAPTURE_HEADER_ALLOW.has(kl)) this._xaHeaders[kl] = String(v);
      } catch (_) {}
      return origSetHeader.call(this, k, v);
    };
    pageWin.XMLHttpRequest.prototype.send = function (body, ...rest) {
      const u = this._xaUrl || '';
      if (isXGraphqlUrl(u)) {
        const m = this._xaMethod || 'GET';
        const bStr = typeof body === 'string' ? body : '';
        this.addEventListener('load', function () {
          try {
            let txt = '';
            if (this.responseType === '' || this.responseType === 'text') txt = this.responseText;
            else if (this.responseType === 'json' && this.response) txt = JSON.stringify(this.response);
            processCapturedGraphQL(u, m, this._xaHeaders || {}, txt, bStr);
          } catch (_) {}
        });
      }
      return origSend.call(this, body, ...rest);
    };
  }

  // ---- Replay Engine & Auto Article Detail Discovery ----
  async function requestWithCircuitBreaker(url, headers, label, targetCard) {
    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      return { ok: false, tripped: true, reason: getT().cooldownShort(remSec) };
    }

    const mergedHeaders = {
      ...state.lastAuthHeaders,
      ...(headers || {}),
      'x-csrf-token': getCookie('ct0') || headers?.['x-csrf-token'] || state.lastAuthHeaders['x-csrf-token'] || '',
      'x-twitter-auth-type': headers?.['x-twitter-auth-type'] || 'OAuth2Session',
      'x-twitter-active-user': 'yes',
    };

    let attempt = 0;
    while (!state.stopFlag) {
      const resp = await origFetch.call(pageWin, url, {
        method: 'GET',
        credentials: 'include',
        headers: mergedHeaders,
      });
      if (resp.status === 429 || resp.status === 401) {
        attempt++;
        const waitMs = computeRateLimitWaitMs(attempt, resp);
        if (attempt > MAX_LIST_RETRIES) {
          setCooldownMs(waitMs);
          return {
            ok: false,
            tripped: true,
            reason: getT().tripped(resp.status, Math.ceil(waitMs / 1000)),
          };
        }
        const waitSec = Math.ceil(waitMs / 1000);
        for (let s = waitSec; s > 0 && !state.stopFlag; s--) {
          setStatus(getT().backoff(label, resp.status, s, attempt, MAX_LIST_RETRIES), 'warn', targetCard);
          updateUI();
          await sleep(1000);
        }
        continue;
      }
      if (!resp.ok) return { ok: false, tripped: false, reason: `HTTP ${resp.status}` };
      return { ok: true, text: await resp.text() };
    }
    return { ok: false, tripped: false, reason: getT().stopped };
  }

  function injectArticleFieldToggles(urlObj) {
    try {
      const raw = urlObj.searchParams.get('fieldToggles');
      const toggles = raw ? JSON.parse(raw) : {};
      toggles.withArticleRichContentState = true;
      toggles.withArticlePlainText = true;
      urlObj.searchParams.set('fieldToggles', JSON.stringify(toggles));
    } catch (_) {}
    try {
      const fRaw = urlObj.searchParams.get('features');
      if (fRaw) {
        const feats = JSON.parse(fRaw);
        feats.articles_preview_enabled = true;
        feats.longform_notetweets_rich_text_read_enabled = true;
        urlObj.searchParams.set('features', JSON.stringify(feats));
      }
    } catch (_) {}
  }

  function buildPagedUrl(tplUrl, cursor, enableArticleRich = false) {
    const u = new URL(tplUrl);
    const vars = JSON.parse(u.searchParams.get('variables') || '{}');
    if (cursor === null) delete vars.cursor;
    else vars.cursor = cursor;
    u.searchParams.set('variables', JSON.stringify(vars));
    if (enableArticleRich) injectArticleFieldToggles(u);
    return u.toString();
  }

  function fetchTextCrossOrigin(url) {
    return mmhTransport.fetchCrossOriginText(url, origFetch);
  }

  function parseQueryIdFromBundle(bundleText) {
    if (!bundleText) return null;
    for (const opName of ['TweetResultByRestId', 'TweetDetail']) {
      const re = new RegExp(`queryId\\s*:\\s*"([A-Za-z0-9_-]+)"\\s*,\\s*operationName\\s*:\\s*"${opName}"`);
      const m = bundleText.match(re);
      if (m) return { queryId: m[1], opName };
    }
    return null;
  }

  async function discoverDetailOperationFromBundles() {
    if (state.discoveredDetailOp) return state.discoveredDetailOp;
    const urls = new Set();
    try {
      for (const s of document.querySelectorAll('script[src]')) {
        if (/client-web\/main\.|responsive-web\/client-web/.test(s.src)) urls.add(s.src);
      }
      if (typeof performance !== 'undefined' && performance.getEntriesByType) {
        for (const e of performance.getEntriesByType('resource')) {
          if (typeof e.name === 'string' && /\.js(\?|$)/.test(e.name) && /client-web/.test(e.name)) {
            urls.add(e.name);
          }
        }
      }
    } catch (_) {}

    const sorted = Array.from(urls).sort((a, b) => (/\/main\./.test(b) ? 1 : 0) - (/\/main\./.test(a) ? 1 : 0));
    for (const u of sorted.slice(0, 8)) {
      const txt = await fetchTextCrossOrigin(u);
      const found = parseQueryIdFromBundle(txt);
      if (found) {
        state.discoveredDetailOp = found;
        return found;
      }
    }
    return null;
  }

  function buildDetailHydrationUrl(tweetId) {
    const detailTpl = state.gqlTemplates.detail;
    if (detailTpl) {
      const u = new URL(detailTpl.url);
      const vars = JSON.parse(u.searchParams.get('variables') || '{}');
      if ('focalTweetId' in vars) vars.focalTweetId = tweetId;
      else vars.tweetId = tweetId;
      u.searchParams.set('variables', JSON.stringify(vars));
      injectArticleFieldToggles(u);
      return { url: u.toString(), headers: detailTpl.headers };
    }

    if (state.discoveredDetailOp) {
      const { queryId, opName } = state.discoveredDetailOp;
      const origin = typeof location !== 'undefined' ? location.origin : 'https://x.com';
      const u = new URL(`${origin}/i/api/graphql/${queryId}/${opName}`);
      const vars =
        opName === 'TweetDetail'
          ? {
              focalTweetId: tweetId,
              with_rux_injections: false,
              rankingMode: 'Relevance',
              includePromotedContent: false,
              withCommunity: true,
              withQuickPromoteEligibilityTweetFields: true,
              withBirdwatchNotes: true,
              withVoice: true,
            }
          : {
              tweetId,
              withCommunity: false,
              includePromotedContent: false,
              withVoice: false,
            };
      u.searchParams.set('variables', JSON.stringify(vars));
      if (state.lastFeaturesStr) {
        u.searchParams.set('features', state.lastFeaturesStr);
      }
      injectArticleFieldToggles(u);
      return { url: u.toString(), headers: state.lastAuthHeaders };
    }
    return null;
  }

  function shouldStopIncrementalPage(page, newCount, knownCount) {
    return knownCount > 0 && newCount === 0 && (page >= 2 || knownCount >= 6);
  }

  function fetchHubKnownIds(username) {
    if (!username) return Promise.resolve(new Set());
    return mmhTransport.fetchKnownIds('x', username, HUB_KNOWN_IDS_URL).then((data) => {
      if (data?.ok && Array.isArray(data.ids)) {
        return new Set(data.ids.map((x) => String(x)));
      }
      return new Set();
    });
  }

  async function replayTimelineTemplate(tpl, opts) {
    const { isBookmark, targetCard, label, forceRestartIfIncompleteArticles = false, knownIds = null } = opts;
    const incremental = !!state.opts.incremental && knownIds instanceof Set && knownIds.size > 0;
    const bucketEmpty = isBookmark
      ? (state.bookmarkBuckets.get(tpl.bucketKey)?.items.size || 0) === 0
      : state.profileItems.size === 0;
    const shouldRestart = incremental || !!tpl.restartFromStart || (!tpl.fullSweepDone && bucketEmpty) || forceRestartIfIncompleteArticles;
    if (!shouldRestart && (!tpl.hasNextPage || !tpl.lastCursor)) {
      return { ok: true, skippedDone: true };
    }

    const MAX_CONSECUTIVE_STALE_PAGES = 3;
    const seenCursors = new Set();
    const seenTweetIdsInSweep = new Set();
    let cursor = shouldRestart ? null : tpl.lastCursor;
    if (cursor) seenCursors.add(cursor);
    let isFirst = shouldRestart;
    let page = 0;
    let totalNew = 0;
    let staleSweepPages = 0;

    while (!state.stopFlag && (isFirst || cursor)) {
      page++;
      let reqUrl;
      try {
        reqUrl = buildPagedUrl(tpl.url, isFirst ? null : cursor, tpl.tplKey === 'articles' || isBookmark);
      } catch (_) {
        return { ok: false, reason: 'Invalid variables URL' };
      }

      setStatus(getT().fetchingPage(label, page), 'info', targetCard);
      updateUI();

      const res = await requestWithCircuitBreaker(reqUrl, tpl.headers, label, targetCard);
      if (!res.ok) return res;

      let json;
      try {
        json = JSON.parse(res.text);
      } catch (_) {
        return { ok: false, reason: 'Invalid JSON response' };
      }

      const { tweets, bottomCursor } = extractTimelineEntries(json);
      let newUnique = 0;
      let newInThisSweep = 0;
      let newOnPage = 0;
      let knownOnPage = 0;
      for (const raw of tweets) {
        const parsed = parseTweetResult(
          raw,
          isBookmark ? 'bookmarks' : 'profile',
          isBookmark
            ? { folderId: tpl.folderId, folderName: tpl.folderName, enforceOwner: false }
            : { forcedMediaKind: tpl.forcedMediaKind || null, enforceOwner: true }
        );
        if (!parsed) continue;
        if (!seenTweetIdsInSweep.has(parsed.id)) {
          seenTweetIdsInSweep.add(parsed.id);
          newInThisSweep++;
        }
        if (incremental) {
          if (knownIds.has(parsed.id)) knownOnPage++;
          else { newOnPage++; totalNew++; }
        }
        if (isBookmark) {
          if (tpl.isLikes) parsed.is_like = true;
          const b = getOrCreateBookmarkBucket(tpl.bucketKey, tpl.folderId, tpl.folderName);
          if (!b.items.has(parsed.id)) newUnique++;
          upsertBookmarkBucket(tpl.bucketKey, parsed, tpl.folderId, tpl.folderName);
        } else {
          if (!state.profileItems.has(parsed.id)) newUnique++;
          upsertProfileItem(parsed);
        }
      }
      updateUI();

      isFirst = false;
      tpl.restartFromStart = false;

      if (incremental && shouldStopIncrementalPage(page, newOnPage, knownOnPage)) {
        return { ok: true, incrementalStopped: true, addedNew: totalNew };
      }

      if (newInThisSweep > 0) staleSweepPages = 0;
      else staleSweepPages++;

      tpl.lastCursor = bottomCursor || null;
      tpl.hasNextPage = !!bottomCursor && tweets.length > 0 && staleSweepPages < MAX_CONSECUTIVE_STALE_PAGES;

      if (
        !tpl.hasNextPage ||
        !bottomCursor ||
        seenCursors.has(bottomCursor) ||
        (tweets.length === 0 && newUnique === 0) ||
        staleSweepPages >= MAX_CONSECUTIVE_STALE_PAGES
      ) {
        tpl.hasNextPage = false;
        tpl.fullSweepDone = true;
        break;
      }
      seenCursors.add(bottomCursor);
      cursor = bottomCursor;
      await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
    }
    return { ok: true };
  }

  async function hydrateIncompleteArticles(itemsMap, targetCard) {
    const todo = Array.from(itemsMap.values()).filter((p) => p.product_type === 'article' && p.article_incomplete);
    if (todo.length === 0) return { ok: true, hydrated: 0, total: 0, remaining: 0 };

    if (!state.gqlTemplates.detail && !state.discoveredDetailOp) {
      setStatus(getT().discoveringDetail, 'info', targetCard);
      updateUI();
      await discoverDetailOperationFromBundles();
    }

    if (!state.gqlTemplates.detail && !state.discoveredDetailOp) {
      return { ok: true, hydrated: 0, total: todo.length, remaining: todo.length };
    }

    let hydrated = 0;
    for (let i = 0; i < todo.length && !state.stopFlag; i++) {
      const item = todo[i];
      setStatus(getT().hydratingArticle(i + 1, todo.length), 'info', targetCard);
      updateUI();

      const built = buildDetailHydrationUrl(item.id);
      if (!built) break;

      const res = await requestWithCircuitBreaker(built.url, built.headers, 'Article', targetCard);
      if (!res.ok) {
        return { ...res, hydrated, total: todo.length, remaining: todo.length - hydrated };
      }

      try {
        const json = JSON.parse(res.text);
        const { tweets } = extractTimelineEntries(json);
        for (const raw of tweets) {
          const parsed = parseTweetResult(raw, 'detail', { enforceOwner: false });
          if (parsed && parsed.id === item.id && Array.isArray(parsed.blocks) && parsed.blocks.length > 0) {
            if (targetCard === 'bookmarks') {
              for (const [bKey, b] of state.bookmarkBuckets.entries()) {
                if (b.items.has(parsed.id)) upsertBookmarkBucket(bKey, parsed, b.id, b.name);
              }
            } else {
              upsertProfileItem(parsed);
            }
            hydrated++;
          }
        }
      } catch (_) {}

      if (i < todo.length - 1) await sleep(jitter(DETAIL_DELAY_MIN, DETAIL_DELAY_MAX));
    }
    return { ok: true, hydrated, total: todo.length, remaining: Math.max(0, todo.length - hydrated) };
  }

  async function startProfileFetch() {
    if (state.running) return;
    syncRouteState();
    const t = getT();

    if (!state.username) {
      setStatus(t.needProfilePage, 'warn', 'profile');
      updateUI();
      return;
    }

    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      setStatus(t.cooldownBeforeStart(remSec), 'warn', 'profile');
      updateUI();
      return;
    }

    if (!state.opts.posts && !state.opts.replies && !state.opts.reposts && !state.opts.articles) {
      setStatus(t.needOneBucket, 'warn', 'profile');
      updateUI();
      return;
    }

    const ready = [];
    const missing = [];

    if (state.opts.posts) {
      if (state.gqlTemplates.posts) ready.push({ key: 'posts', label: t.statPosts });
      else if (state.gqlTemplates.media || state.gqlTemplates.media_photos || state.gqlTemplates.media_videos || state.gqlTemplates.media_livestreams) {
        // User is on Media tab without Posts tab -> still allow media templates below
      } else {
        missing.push(t.statPosts);
      }
      // Also replay any captured Media sub-templates so Photos/Videos/Livestreams are complete!
      if (state.gqlTemplates.media) ready.push({ key: 'media', label: 'Media' });
      if (state.opts.mediaPhotos && state.gqlTemplates.media_photos) ready.push({ key: 'media_photos', label: t.optPhotos });
      if (state.opts.mediaVideos && state.gqlTemplates.media_videos) ready.push({ key: 'media_videos', label: t.optVideos });
      if (state.opts.mediaLivestreams && state.gqlTemplates.media_livestreams) ready.push({ key: 'media_livestreams', label: t.optLivestreams });
    }
    if (state.opts.replies) {
      if (state.gqlTemplates.replies) ready.push({ key: 'replies', label: t.statReplies });
      else missing.push(t.statReplies);
    }
    if (state.opts.reposts) {
      if (state.gqlTemplates.reposts) ready.push({ key: 'reposts', label: t.statReposts });
      else missing.push(t.statReposts);
    }
    if (state.opts.articles) {
      if (state.gqlTemplates.articles) ready.push({ key: 'articles', label: t.statArticles });
      else if (getProfileCategoryCounts().article === 0) missing.push(t.statArticles);
    }

    state.running = true;
    state.stopFlag = false;
    updateUI();

    let knownIds = null;
    if (state.opts.incremental) {
      knownIds = await fetchHubKnownIds(state.username);
      for (const id of state.restoredProfileIds) knownIds.add(id);
    }

    const msgs = [];
    let tripped = false;
    for (const item of ready) {
      if (state.stopFlag) break;
      const hasIncompleteArts =
        item.key === 'articles' &&
        Array.from(state.profileItems.values()).some((a) => a.product_type === 'article' && a.article_incomplete);
      const r = await replayTimelineTemplate(state.gqlTemplates[item.key], {
        isBookmark: false,
        targetCard: 'profile',
        label: item.label,
        forceRestartIfIncompleteArticles: hasIncompleteArts,
        knownIds,
      });
      if (!r.ok) {
        msgs.push(`${item.label}:${r.reason}`);
        if (r.tripped) { tripped = true; break; }
      } else if (r.incrementalStopped) {
        msgs.push(t.bucketIncremental(item.label, r.addedNew || 0));
      } else if (r.skippedDone) {
        msgs.push(t.bucketAll(item.label));
      } else {
        msgs.push(t.bucketDone(item.label));
      }
    }
    if (!tripped && missing.length > 0) msgs.push(t.waitingTab(missing.join('/')));

    let artStillMissing = 0;
    if (!tripped && state.opts.hydrateArticles && !state.stopFlag) {
      const hr = await hydrateIncompleteArticles(state.profileItems, 'profile');
      if (hr.total > 0) {
        msgs.push(t.articlesHydrated(hr.hydrated, hr.total));
        artStillMissing = hr.remaining || 0;
      }
    }

    state.running = false;
    if (state.stopFlag) {
      setStatus(t.stopped, 'warn', 'profile');
    } else if (artStillMissing > 0) {
      setStatus(t.articlesNeedDetailHint(artStillMissing), 'warn', 'profile');
    } else {
      const tone = tripped ? 'warn' : (ready.length === 0 && state.profileItems.size === 0 ? 'warn' : 'success');
      setStatus(msgs.join(' | ') || t.nothingToFetch, tone, 'profile');
    }
    updateUI();
  }

  async function startBookmarksFetch() {
    if (state.running) return;
    syncRouteState();
    const t = getT();

    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      setStatus(t.cooldownBeforeStart(remSec), 'warn', 'bookmarks');
      updateUI();
      return;
    }

    const route = getRouteInfo();
    if (route.pageType !== 'bookmarks' || !route.bucketKey) {
      setStatus(t.needBookmarksPage, 'warn', 'bookmarks');
      updateUI();
      return;
    }

    const tpl = state.bookmarkTemplates.get(route.bucketKey);
    if (!tpl) {
      setStatus(route.routeType === 'likes' ? t.hintScrollLikes : t.hintScrollBookmarks, 'warn', 'bookmarks');
      updateUI();
      return;
    }

    state.bookmarkSendScope = 'current';
    state.running = true;
    state.stopFlag = false;
    updateUI();

    let knownIds = null;
    if (state.opts.incremental) {
      const bmUser = route.routeType === 'likes' ? 'likes' : 'bookmarks';
      knownIds = await fetchHubKnownIds(bmUser);
      for (const id of state.restoredBookmarkIds) knownIds.add(id);
    }

    const res = await replayTimelineTemplate(tpl, {
      isBookmark: true,
      targetCard: 'bookmarks',
      label: tpl.folderName || 'Bookmarks',
      knownIds,
    });

    let extra = '';
    let artRemaining = 0;
    if (res.ok && !res.tripped && state.opts.hydrateArticles && !state.stopFlag) {
      const curItems = getBookmarkItemsForSend('current');
      const hr = await hydrateIncompleteArticles(curItems, 'bookmarks');
      if (hr.total > 0) {
        extra = ' | ' + t.articlesHydrated(hr.hydrated, hr.total);
        artRemaining = hr.remaining || 0;
      }
    }

    state.running = false;
    if (state.stopFlag) {
      setStatus(t.stopped, 'warn', 'bookmarks');
    } else if (!res.ok) {
      setStatus(`Bookmarks: ${res.reason}`, res.tripped ? 'warn' : 'error', 'bookmarks');
    } else if (artRemaining > 0) {
      setStatus(t.articlesNeedDetailHint(artRemaining), 'warn', 'bookmarks');
    } else {
      const label = tpl.folderName || 'Bookmarks';
      const baseMsg = res.incrementalStopped
        ? t.bucketIncremental(label, res.addedNew || 0)
        : (res.skippedDone ? t.bucketAll(label) : t.bucketDone(label));
      setStatus(baseMsg + extra, 'success', 'bookmarks');
    }
    updateUI();
  }

  // ---- Filtered Profile Selection (100% Consistent With Counts) ----
  function isMediaKindAllowed(m) {
    const k = m.media_kind || (m.type === 'video' ? 'video' : 'photo');
    if (k === 'photo') return !!state.opts.mediaPhotos;
    if (k === 'livestream') return !!state.opts.mediaLivestreams;
    return !!state.opts.mediaVideos;
  }

  function getFilteredProfileItems() {
    const out = new Map();
    const allKindsOn = state.opts.mediaPhotos && state.opts.mediaVideos && state.opts.mediaLivestreams;

    for (const [id, rawItem] of state.profileItems.entries()) {
      const cat = rawItem.category || resolvePrimaryCategory(rawItem);
      if (cat === 'post' && !state.opts.posts) continue;
      if (cat === 'reply' && !state.opts.replies) continue;
      if (cat === 'repost' && !state.opts.reposts) continue;
      if (cat === 'article' && !state.opts.articles) continue;

      let media = rawItem.media || [];
      if (!allKindsOn && cat !== 'article') {
        media = media.filter(isMediaKindAllowed);
      }

      if (state.opts.mediaOnly && media.length === 0) continue;

      const srcs = [cat];
      if (media.length > 0 && cat !== 'repost') srcs.push('media');

      out.set(id, {
        ...rawItem,
        category: cat,
        media,
        sources: srcs,
      });
    }
    return out;
  }

  function buildManifestPayload(cardMode = null) {
    const mode = cardMode || state.activeCard;
    const isBm = mode === 'bookmarks';
    const route = getRouteInfo();
    const isLikesOnly = isBm && route.routeType === 'likes' && state.bookmarkSendScope === 'current';
    const merged = isBm ? getBookmarkItemsForSend() : getFilteredProfileItems();
    const postsArr = Array.from(merged.values())
      .map((p) => {
        if (!isBm) return p;
        const cat = p.category || resolvePrimaryCategory(p);
        const tagSrc = (p.is_like || p.collection_name === 'likes') ? 'like' : 'bookmark';
        const srcs = Array.from(new Set([cat, tagSrc]));
        if ((p.media || []).length > 0 && cat !== 'repost') srcs.push('media');
        return { ...p, category: cat, sources: srcs };
      })
      .sort((a, b) => (b.taken_at || 0) - (a.taken_at || 0));

    const username = isBm ? (isLikesOnly ? 'likes' : 'bookmarks') : (state.username || route.username || 'x_user');
    const payload = {
      schema_version: 3,
      platform: 'x',
      username,
      user_id: isBm ? null : state.userId,
      archive_mode: isBm ? (isLikesOnly ? 'likes' : 'bookmarks') : 'profile',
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

    const suffix = mode === 'bookmarks' ? '_bookmarks_manifest.json' : '_manifest.json';
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `x_${username}${suffix}`;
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
        let count = 0;
        for (const p of data.posts) {
          const id = String(p?.id || p?.shortcode || '');
          if (!id) continue;
          const norm = { ...p, id, shortcode: id, category: p.category || resolvePrimaryCategory(p) };
          const srcs = p.sources || [];
          if (srcs.includes('bookmark') || data.archive_mode === 'bookmarks') {
            const cname = p.collection_name || p.folder_name || 'all_bookmarks';
            const bKey = cname === 'all_bookmarks' ? 'all_bookmarks' : `folder:${cname}`;
            upsertBookmarkBucket(bKey, norm, null, cname, true);
          } else {
            upsertProfileItem(norm, true);
          }
          count++;
        }
        setStatus(t.imported(count), 'success');
        updateUI();
      } catch (err) {
        setStatus(t.importFailed(err.message), 'error');
        updateUI();
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  // ---- Route Synchronization ----
  let lastPageType = null;
  let lastBmRouteKey = '';
  function syncRouteState() {
    const route = getRouteInfo();
    if (route.pageType === 'profile' && route.username && route.username !== state.username) {
      state.username = route.username;
      state.userId = null;
      state.expectedPostCount = null;
      state.idbLoadedForProfile = null;
      state.profileItems.clear();
      state.restoredProfileIds.clear();
      state.filteredOthersCount = 0;
      for (const k of ['posts', 'replies', 'reposts', 'media', 'media_photos', 'media_videos', 'media_livestreams', 'articles']) {
        state.gqlTemplates[k] = null;
      }
      state.stopFlag = true;
      state.running = false;
      setStatus(getT().readyProfile, 'info', 'profile');
      loadProfileFromIdb(route.username);
    }

    if (route.pageType === 'bookmarks') {
      if (lastPageType !== 'bookmarks') state.activeCard = 'bookmarks';
      const rKey = `${route.routeType}:${route.folderId || ''}`;
      if (rKey !== lastBmRouteKey) {
        state.bookmarkSendScope = 'current';
        if (!state.running) state.bmStatusText = '';
        lastBmRouteKey = rKey;
      }
      loadBookmarksFromIdb();
    } else if (route.pageType === 'profile' && lastPageType === 'bookmarks') {
      state.activeCard = 'profile';
    }
    lastPageType = route.pageType;
  }

  // ---- Two-Card Sliding UI ----
  let uiBox = null;
  let bodyWrap = null;
  let titleEl = null;
  let summaryPillEl = null;
  let tabProfileBtn = null;
  let tabBmBtn = null;
  let slideArrowBtn = null;
  let statusEl = null;
  let cardTrack = null;

  let countEl = null;
  let ownMediaEl = null;
  let gapNoteEl = null;
  let runBtn = null;
  let hubBtn = null;
  let optPostsSpan = null;
  let optRepliesSpan = null;
  let optRepostsSpan = null;
  let optArticlesSpan = null;
  let mediaPrefixSpan = null;
  let optPhotosSpan = null;
  let optVideosSpan = null;
  let optLiveSpan = null;
  let optMediaOnlySpan = null;
  let optIncSpan = null;
  let optIncLbl = null;
  let optIncCb = null;
  let optIncBmSpan = null;
  let optIncBmLbl = null;
  let optIncBmCb = null;

  let bmMetaEl = null;
  let scopeCurBtn = null;
  let scopeAllBtn = null;
  let bmRunBtn = null;
  let bmHubBtn = null;

  let moreToggleBtn = null;
  let moreDrawer = null;
  let hydrateSpan = null;
  let exportBtn = null;
  let importBtn = null;
  let clearBtn = null;
  let tplEl = null;
  let langBtn = null;
  let minBtn = null;
  let fileInput = null;

  function makeCheckbox(labelText, key) {
    const lbl = document.createElement('label');
    lbl.style.cssText = 'display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-size:12px;user-select:none;white-space:nowrap;color:#e5e7eb;';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!state.opts[key];
    cb.style.cssText = 'accent-color:#38bdf8;cursor:pointer;margin:0;';
    cb.onchange = () => { state.opts[key] = cb.checked; updateUI(); };
    const span = document.createElement('span');
    span.textContent = labelText;
    lbl.append(cb, span);
    return { lbl, span, cb };
  }

  function applyStatusStyle(el, tone) {
    const styles = {
      info:    { bg: 'rgba(56,189,248,0.14)', border: 'rgba(56,189,248,0.42)', color: '#bae6fd' },
      success: { bg: 'rgba(22,163,74,0.18)',  border: 'rgba(34,197,94,0.5)',   color: '#86efac' },
      warn:    { bg: 'rgba(245,158,11,0.18)', border: 'rgba(245,158,11,0.55)', color: '#fcd34d' },
      error:   { bg: 'rgba(220,38,38,0.2)',   border: 'rgba(248,113,113,0.55)', color: '#fca5a5' },
    };
    const s = styles[tone] || styles.info;
    el.style.background = s.bg;
    el.style.borderColor = s.border;
    el.style.color = s.color;
  }

  function toggleLang() {
    state.lang = state.lang === 'zh' ? 'en' : 'zh';
    try { localStorage.setItem(LANG_KEY, state.lang); } catch (_) {}
    if (!state.running && getRemainingCooldownSec() === 0) {
      setStatus(getT().readyProfile, 'info', 'profile');
      state.bmStatusText = '';
    }
    updateUI();
  }

  function setActiveCard(card) {
    state.activeCard = card === 'bookmarks' ? 'bookmarks' : 'profile';
    if (state.activeCard === 'bookmarks') loadBookmarksFromIdb();
    updateUI();
  }

  function ensureUI() {
    if (uiBox || typeof document === 'undefined' || !document.body) return;
    uiBox = document.createElement('div');
    uiBox.id = 'x-archiver-panel';
    if (mmhTransport.isPanelHidden()) uiBox.style.display = 'none';
    mmhTransport.onPanelVisibility((hidden) => {
      if (uiBox) uiBox.style.display = hidden ? 'none' : '';
    });
    uiBox.style.cssText = [
      'position:fixed',
      'right:16px',
      'bottom:16px',
      'z-index:999999',
      'background:rgba(15,20,28,0.96)',
      'color:#f1f5f9',
      'padding:11px 13px',
      'border-radius:12px',
      'font:12px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif',
      'box-shadow:0 8px 28px rgba(0,0,0,0.55)',
      'display:flex',
      'flex-direction:column',
      'gap:8px',
      'width:360px',
      'max-width:calc(100vw - 24px)',
      'backdrop-filter:blur(8px)',
      'border:1px solid rgba(56,189,248,0.22)',
    ].join(';');

    const headRow = document.createElement('div');
    headRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';

    const titleWrap = document.createElement('div');
    titleWrap.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;flex:1;';

    titleEl = document.createElement('span');
    titleEl.style.cssText = 'font-weight:700;font-size:13px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:125px;';

    summaryPillEl = document.createElement('span');
    summaryPillEl.style.cssText = 'font-size:11px;font-weight:600;padding:2px 7px;border-radius:999px;background:rgba(56,189,248,0.18);border:1px solid rgba(56,189,248,0.45);color:#bae6fd;white-space:nowrap;';

    titleWrap.append(titleEl, summaryPillEl);

    const headBtns = document.createElement('div');
    headBtns.style.cssText = 'display:flex;align-items:center;gap:4px;flex-shrink:0;';

    langBtn = document.createElement('button');
    langBtn.style.cssText = 'border:1px solid rgba(255,255,255,0.22);background:#222938;color:#e5e7eb;cursor:pointer;font-size:10px;padding:2px 6px;border-radius:5px;';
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
    segWrap.style.cssText = 'display:flex;flex:1;background:#0d1118;border:1px solid #283244;border-radius:8px;padding:2px;gap:2px;';

    tabProfileBtn = document.createElement('button');
    tabProfileBtn.style.cssText = 'flex:1;border:none;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;';
    tabProfileBtn.onclick = () => setActiveCard('profile');

    tabBmBtn = document.createElement('button');
    tabBmBtn.style.cssText = 'flex:1;border:none;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;';
    tabBmBtn.onclick = () => setActiveCard('bookmarks');

    segWrap.append(tabProfileBtn, tabBmBtn);

    slideArrowBtn = document.createElement('button');
    slideArrowBtn.style.cssText = 'width:26px;height:26px;border:1px solid #283244;border-radius:8px;background:#1a2230;color:#cbd5e1;cursor:pointer;font-size:13px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;';
    slideArrowBtn.onclick = () => setActiveCard(state.activeCard === 'profile' ? 'bookmarks' : 'profile');
    switcherRow.append(segWrap, slideArrowBtn);

    statusEl = document.createElement('div');
    statusEl.style.cssText = 'font-size:12px;font-weight:500;padding:7px 9px;border-radius:8px;border:1px solid rgba(56,189,248,0.42);word-break:break-word;line-height:1.4;';

    const viewport = document.createElement('div');
    viewport.style.cssText = 'overflow:hidden;width:100%;';

    cardTrack = document.createElement('div');
    cardTrack.style.cssText = 'display:flex;width:200%;transition:transform 0.24s cubic-bezier(0.22,1,0.36,1);';

    // Card 1: Profile
    const cardProfile = document.createElement('div');
    cardProfile.style.cssText = 'width:50%;flex-shrink:0;display:flex;flex-direction:column;gap:7px;padding-right:2px;';

    countEl = document.createElement('div');
    countEl.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;font-size:11px;color:#cbd5e1;';

    ownMediaEl = document.createElement('div');
    ownMediaEl.style.cssText = 'font-size:11px;color:#94a3b8;';

    const catRow = document.createElement('div');
    catRow.style.cssText = 'display:flex;gap:10px;align-items:center;flex-wrap:wrap;';
    const cbPosts = makeCheckbox('Posts', 'posts');
    const cbReplies = makeCheckbox('Replies', 'replies');
    const cbReposts = makeCheckbox('Reposts', 'reposts');
    const cbArticles = makeCheckbox('Articles', 'articles');
    optPostsSpan = cbPosts.span;
    optRepliesSpan = cbReplies.span;
    optRepostsSpan = cbReposts.span;
    optArticlesSpan = cbArticles.span;
    catRow.append(cbPosts.lbl, cbReplies.lbl, cbReposts.lbl, cbArticles.lbl);

    const mediaRow = document.createElement('div');
    mediaRow.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:4px 7px;border-radius:7px;background:rgba(56,189,248,0.07);border:1px solid rgba(56,189,248,0.18);';
    mediaPrefixSpan = document.createElement('span');
    mediaPrefixSpan.style.cssText = 'font-size:11px;color:#93c5fd;font-weight:600;';
    const cbPhotos = makeCheckbox('Photos', 'mediaPhotos');
    const cbVideos = makeCheckbox('Videos', 'mediaVideos');
    const cbLive = makeCheckbox('Live', 'mediaLivestreams');
    const cbMediaOnly = makeCheckbox('Media-only', 'mediaOnly');
    const cbInc = makeCheckbox('New only', 'incremental');
    optPhotosSpan = cbPhotos.span;
    optVideosSpan = cbVideos.span;
    optLiveSpan = cbLive.span;
    optMediaOnlySpan = cbMediaOnly.span;
    optIncSpan = cbInc.span;
    optIncLbl = cbInc.lbl;
    optIncCb = cbInc.cb;
    mediaRow.append(mediaPrefixSpan, cbPhotos.lbl, cbVideos.lbl, cbLive.lbl, cbMediaOnly.lbl, cbInc.lbl);

    const btnRowProfile = document.createElement('div');
    btnRowProfile.style.cssText = 'display:flex;gap:7px;';

    runBtn = document.createElement('button');
    runBtn.style.cssText = 'flex:1;padding:7px 10px;border:none;border-radius:8px;background:#0284c7;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    runBtn.onclick = () => {
      if (state.running) {
        state.stopFlag = true;
        setStatus(getT().stopping, 'warn', 'profile');
        updateUI();
      } else {
        startProfileFetch();
      }
    };

    hubBtn = document.createElement('button');
    hubBtn.style.cssText = 'flex:1.15;padding:7px 10px;border:none;border-radius:8px;background:#7c3aed;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    hubBtn.onclick = () => sendToHub('profile');
    btnRowProfile.append(runBtn, hubBtn);

    gapNoteEl = document.createElement('div');
    gapNoteEl.style.cssText = 'display:none;font-size:10.5px;color:#94a3b8;line-height:1.4;padding:4px 7px;border-radius:6px;background:rgba(148,163,184,0.08);border:1px solid rgba(148,163,184,0.2);';

    cardProfile.append(countEl, ownMediaEl, catRow, mediaRow, btnRowProfile, gapNoteEl);

    // Card 2: Personal Bookmarks
    const cardBm = document.createElement('div');
    cardBm.style.cssText = 'width:50%;flex-shrink:0;display:flex;flex-direction:column;gap:8px;padding-left:2px;';

    bmMetaEl = document.createElement('div');
    bmMetaEl.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;font-size:11px;color:#ddd6fe;';

    const scopeRow = document.createElement('div');
    scopeRow.style.cssText = 'display:flex;gap:6px;align-items:center;';

    scopeCurBtn = document.createElement('button');
    scopeCurBtn.style.cssText = 'flex:1.3;padding:5px 7px;border-radius:7px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    scopeCurBtn.onclick = () => { state.bookmarkSendScope = 'current'; updateUI(); };

    scopeAllBtn = document.createElement('button');
    scopeAllBtn.style.cssText = 'flex:0.85;padding:5px 7px;border-radius:7px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;';
    scopeAllBtn.onclick = () => { state.bookmarkSendScope = 'all_cached'; updateUI(); };
    scopeRow.append(scopeCurBtn, scopeAllBtn);

    const btnRowBm = document.createElement('div');
    btnRowBm.style.cssText = 'display:flex;gap:7px;';

    bmRunBtn = document.createElement('button');
    bmRunBtn.style.cssText = 'flex:1;padding:7px 10px;border:none;border-radius:8px;background:#0284c7;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    bmRunBtn.onclick = () => {
      if (state.running) {
        state.stopFlag = true;
        setStatus(getT().stopping, 'warn', 'bookmarks');
        updateUI();
      } else {
        startBookmarksFetch();
      }
    };

    bmHubBtn = document.createElement('button');
    bmHubBtn.style.cssText = 'flex:1.15;padding:7px 10px;border:none;border-radius:8px;background:#7c3aed;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    bmHubBtn.onclick = () => sendToHub('bookmarks');
    const bmOptRow = document.createElement('div');
    bmOptRow.style.cssText = 'display:flex;align-items:center;gap:8px;';
    const cbIncBm = makeCheckbox('New only', 'incremental');
    optIncBmSpan = cbIncBm.span;
    optIncBmLbl = cbIncBm.lbl;
    optIncBmCb = cbIncBm.cb;
    bmOptRow.append(cbIncBm.lbl);

    btnRowBm.append(bmRunBtn, bmHubBtn);

    cardBm.append(bmMetaEl, scopeRow, bmOptRow, btnRowBm);

    cardTrack.append(cardProfile, cardBm);
    viewport.appendChild(cardTrack);

    // Collapsible More Drawer
    moreToggleBtn = document.createElement('button');
    moreToggleBtn.style.cssText = 'background:transparent;border:none;color:#94a3b8;cursor:pointer;font-size:11px;text-align:left;padding:2px 0;';
    moreToggleBtn.onclick = () => {
      state.showMore = !state.showMore;
      moreDrawer.style.display = state.showMore ? 'flex' : 'none';
      updateUI();
    };

    moreDrawer = document.createElement('div');
    moreDrawer.style.cssText = 'display:none;flex-direction:column;gap:7px;padding-top:7px;border-top:1px solid rgba(255,255,255,0.1);';

    const cbHydrate = makeCheckbox('', 'hydrateArticles');
    hydrateSpan = cbHydrate.span;

    const btnRow2 = document.createElement('div');
    btnRow2.style.cssText = 'display:flex;gap:6px;';

    exportBtn = document.createElement('button');
    exportBtn.style.cssText = 'flex:1;padding:5px 6px;border:none;border-radius:6px;background:#15803d;color:#fff;cursor:pointer;font-size:11px;font-weight:600;';
    exportBtn.onclick = exportManifest;

    fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.style.display = 'none';
    fileInput.onchange = () => {
      importManifestFile(fileInput.files?.[0]);
      fileInput.value = '';
    };

    importBtn = document.createElement('button');
    importBtn.style.cssText = 'flex:1;padding:5px 6px;border:none;border-radius:6px;background:#334155;color:#e2e8f0;cursor:pointer;font-size:11px;';
    importBtn.onclick = () => fileInput.click();

    clearBtn = document.createElement('button');
    clearBtn.style.cssText = 'flex:0.85;padding:5px 6px;border:none;border-radius:6px;background:#3f3f46;color:#e4e4e7;cursor:pointer;font-size:11px;';
    clearBtn.onclick = async () => {
      state.stopFlag = true;
      if (state.activeCard === 'bookmarks') {
        const route = getRouteInfo();
        if (route.pageType === 'bookmarks' && route.bucketKey) {
          const bName = state.bookmarkBuckets.get(route.bucketKey)?.name || route.folderName;
          state.bookmarkBuckets.delete(route.bucketKey);
          const tpl = state.bookmarkTemplates.get(route.bucketKey);
          if (tpl) {
            tpl.lastCursor = null;
            tpl.hasNextPage = true;
            tpl.restartFromStart = true;
            tpl.fullSweepDone = false;
          }
          scheduleSaveBookmarks();
          setStatus(getT().bmClearedFolder(bName), 'info', 'bookmarks');
        } else {
          state.bookmarkBuckets.clear();
          for (const tpl of state.bookmarkTemplates.values()) {
            tpl.lastCursor = null;
            tpl.hasNextPage = true;
            tpl.restartFromStart = true;
            tpl.fullSweepDone = false;
          }
          await idbDelete('bookmarks:self');
          setStatus(getT().bmClearedAll, 'info', 'bookmarks');
        }
      } else {
        state.profileItems.clear();
        state.filteredOthersCount = 0;
        for (const k of ['posts', 'replies', 'reposts', 'media', 'media_photos', 'media_videos', 'media_livestreams', 'articles']) {
          const tpl = state.gqlTemplates[k];
          if (tpl) {
            tpl.lastCursor = null;
            tpl.hasNextPage = true;
            tpl.restartFromStart = true;
            tpl.fullSweepDone = false;
          }
        }
        if (state.username) await idbDelete(`profile:${state.username.toLowerCase()}`);
        setStatus(getT().profileCleared, 'info', 'profile');
      }
      updateUI();
    };
    btnRow2.append(exportBtn, importBtn, clearBtn);

    tplEl = document.createElement('div');
    tplEl.style.cssText = 'font-size:10px;color:#64748b;font-family:ui-monospace,SFMono-Regular,monospace;word-break:break-word;';

    moreDrawer.append(cbHydrate.lbl, btnRow2, tplEl);
    bodyWrap.append(switcherRow, statusEl, viewport, moreToggleBtn, moreDrawer, fileInput);
    uiBox.append(headRow, bodyWrap);
    document.body.appendChild(uiBox);
    updateUI();
  }

  function updateUI() {
    ensureUI();
    if (!uiBox || !titleEl) return;
    const t = getT();
    const route = getRouteInfo();

    const shouldShow =
      route.pageType === 'profile' ||
      route.pageType === 'bookmarks' ||
      state.running;
    uiBox.style.display = shouldShow ? 'flex' : 'none';
    if (!shouldShow) return;

    const isBmCard = state.activeCard === 'bookmarks';
    cardTrack.style.transform = isBmCard ? 'translateX(-50%)' : 'translateX(0%)';

    const totalBmCnt = getTotalCachedBookmarksCount();
    tabProfileBtn.textContent = t.tabCardProfile;
    tabBmBtn.textContent = totalBmCnt > 0 ? `${t.tabCardBookmarks} (${totalBmCnt})` : t.tabCardBookmarks;
    tabProfileBtn.style.background = !isBmCard ? '#0284c7' : 'transparent';
    tabProfileBtn.style.color = !isBmCard ? '#fff' : '#94a3b8';
    tabBmBtn.style.background = isBmCard ? '#7c3aed' : 'transparent';
    tabBmBtn.style.color = isBmCard ? '#fff' : '#94a3b8';

    slideArrowBtn.textContent = isBmCard ? '‹' : '›';
    slideArrowBtn.title = isBmCard ? t.slideToProfileTitle : t.slideToBmTitle;

    titleEl.textContent = isBmCard
      ? (route.routeType === 'likes' ? '𝕏 Likes' : '𝕏 Bookmarks')
      : `𝕏 @${state.username || route.username || '—'}`;

    const cats = getProfileCategoryCounts();

    if (isBmCard) {
      const onBm = route.pageType === 'bookmarks';
      const curItems = onBm ? getBookmarkItemsForSend('current') : new Map();
      const sendItems = getBookmarkItemsForSend();
      let bmMedia = 0;
      for (const p of sendItems.values()) bmMedia += (p.media || []).length;

      summaryPillEl.textContent = t.bmSummaryPill(sendItems.size, bmMedia);
      summaryPillEl.style.background = 'rgba(124,58,237,0.22)';
      summaryPillEl.style.borderColor = 'rgba(139,92,246,0.5)';
      summaryPillEl.style.color = '#ddd6fe';

      const pills = [];
      if (route.routeType === 'likes') {
        pills.push(`${t.bmBadgeLikes}${curItems.size > 0 ? ` (${curItems.size})` : ''}`);
      } else if (route.routeType === 'folder') {
        pills.push(`📁 ${route.folderName} (${curItems.size})`);
      } else if (route.routeType === 'all_bookmarks') {
        pills.push(`${t.bmBadgeAll}${curItems.size > 0 ? ` (${curItems.size})` : ''}`);
      } else {
        pills.push(t.bmBadgeOutside);
      }
      const nonEmptyCols = getNonEmptyBookmarkBucketCount();
      if (totalBmCnt > curItems.size) {
        pills.push(`${t.bmFoldersPill(nonEmptyCols || 1)} · ${totalBmCnt}`);
      }
      bmMetaEl.innerHTML = pills
        .map((txt) => `<span style="background:#1f1c2e;border:1px solid #3c3258;padding:2px 7px;border-radius:6px;">${txt}</span>`)
        .join('');

      const showScope = onBm && nonEmptyCols > 1 && totalBmCnt > curItems.size;
      if (showScope) {
        const curName = route.routeType === 'folder' ? route.folderName : 'All';
        scopeCurBtn.style.display = 'block';
        scopeAllBtn.style.display = 'block';
        scopeCurBtn.textContent = t.bmScopeCurrent(curName, curItems.size);
        const curOn = state.bookmarkSendScope === 'current';
        scopeCurBtn.style.background = curOn ? 'rgba(124,58,237,0.28)' : '#1a1e28';
        scopeCurBtn.style.border = `1px solid ${curOn ? '#8b5cf6' : '#2e3545'}`;
        scopeCurBtn.style.color = curOn ? '#f3e8ff' : '#94a3b8';

        scopeAllBtn.textContent = t.bmScopeAllCached(totalBmCnt);
        const allOn = state.bookmarkSendScope === 'all_cached';
        scopeAllBtn.style.background = allOn ? 'rgba(124,58,237,0.28)' : '#1a1e28';
        scopeAllBtn.style.border = `1px solid ${allOn ? '#8b5cf6' : '#2e3545'}`;
        scopeAllBtn.style.color = allOn ? '#f3e8ff' : '#94a3b8';
      } else {
        scopeCurBtn.style.display = 'none';
        scopeAllBtn.style.display = 'none';
      }
    } else {
      const readyMap = getFilteredProfileItems();
      let mediaCnt = 0;
      for (const p of readyMap.values()) mediaCnt += (p.media || []).length;
      summaryPillEl.textContent = t.summaryPill(readyMap.size, mediaCnt);
      summaryPillEl.style.background = 'rgba(56,189,248,0.18)';
      summaryPillEl.style.borderColor = 'rgba(56,189,248,0.45)';
      summaryPillEl.style.color = '#bae6fd';
    }

    // Mutually-exclusive category pills (Posts + Replies + Reposts + Articles = Total, zero overlap!)
    const pills = [
      { txt: `${t.statPosts} ${cats.post}`, on: !!state.opts.posts },
      { txt: `${t.statReplies} ${cats.reply}`, on: !!state.opts.replies },
      { txt: `${t.statReposts} ${cats.repost}`, on: !!state.opts.reposts },
      { txt: `${t.statArticles} ${cats.article}`, on: !!state.opts.articles },
    ];
    countEl.innerHTML = pills
      .map(({ txt, on }) =>
        `<span style="background:#192130;border:1px ${on ? 'solid #2c3a50' : 'dashed #334155'};padding:2px 7px;border-radius:6px;opacity:${on ? '1' : '0.45'};">${txt}</span>`
      )
      .join('');

    ownMediaEl.textContent = t.ownMediaLine(cats.ownMediaTotal, cats.ownPhotos, cats.ownVideos, cats.ownLivestreams);

    if (typeof state.expectedPostCount === 'number' && state.expectedPostCount > 0 && cats.total > 0 && cats.total !== state.expectedPostCount) {
      gapNoteEl.textContent = t.gapNote(cats.total, state.expectedPostCount);
      gapNoteEl.style.display = 'block';
    } else {
      gapNoteEl.style.display = 'none';
    }

    const fmtTpl = (tpl) => (!tpl ? '-' : tpl.restartFromStart ? '⟳' : tpl.hasNextPage ? '✓' : t.tplDone);
    const anyMediaTpl = state.gqlTemplates.media || state.gqlTemplates.media_photos || state.gqlTemplates.media_videos || state.gqlTemplates.media_livestreams;
    const curBmTpl = route.bucketKey ? state.bookmarkTemplates.get(route.bucketKey) : null;
    tplEl.textContent = t.tplLine(
      fmtTpl(state.gqlTemplates.posts),
      fmtTpl(state.gqlTemplates.replies),
      fmtTpl(state.gqlTemplates.reposts),
      fmtTpl(anyMediaTpl),
      fmtTpl(state.gqlTemplates.articles),
      fmtTpl(curBmTpl),
      state.gqlTemplates.detail || state.discoveredDetailOp ? '✓' : '-',
      state.gqlSeenCount,
      state.filteredOthersCount,
      state.userId || t.uidPending,
      state.recentOps.slice(0, 4).join(',')
    );

    langBtn.textContent = state.lang === 'zh' ? 'EN' : '中文';
    langBtn.title = t.toggleLangTitle;
    minBtn.title = t.collapseTitle;
    optPostsSpan.textContent = t.optPosts;
    optRepliesSpan.textContent = t.optReplies;
    optRepostsSpan.textContent = t.optReposts;
    optArticlesSpan.textContent = t.optArticles;
    mediaPrefixSpan.textContent = t.mediaFilterPrefix;
    optPhotosSpan.textContent = t.optPhotos;
    optVideosSpan.textContent = t.optVideos;
    optLiveSpan.textContent = t.optLivestreams;
    optMediaOnlySpan.textContent = t.optMediaOnly;
    optIncSpan.textContent = t.optIncremental;
    optIncLbl.title = t.optIncrementalTitle;
    optIncCb.checked = !!state.opts.incremental;
    optIncBmSpan.textContent = t.optIncremental;
    optIncBmLbl.title = t.optIncrementalTitle;
    optIncBmCb.checked = !!state.opts.incremental;
    hydrateSpan.textContent = t.optHydrateArticles;
    hubBtn.textContent = t.btnSendHub;
    bmHubBtn.textContent = t.btnSendHub;
    moreToggleBtn.textContent = state.showMore ? t.moreOpen : t.moreClosed;
    exportBtn.textContent = t.btnExport;
    importBtn.textContent = t.btnImport;
    clearBtn.textContent = t.btnClear;

    const remSec = getRemainingCooldownSec();
    if (!state.running && remSec > 0) {
      statusEl.textContent = t.cooldownMsg(remSec);
      applyStatusStyle(statusEl, 'warn');
    } else if (isBmCard) {
      if (state.bmStatusText) {
        statusEl.textContent = state.bmStatusText;
        applyStatusStyle(statusEl, state.bmStatusTone || 'info');
      } else if (route.routeType === 'likes') {
        statusEl.textContent = curBmTpl ? t.readyLikes : t.hintScrollLikes;
        applyStatusStyle(statusEl, 'info');
      } else if (route.routeType === 'folder') {
        statusEl.textContent = curBmTpl ? t.readyBookmarksFolder(route.folderName) : t.hintScrollBookmarks;
        applyStatusStyle(statusEl, 'info');
      } else if (route.routeType === 'all_bookmarks') {
        statusEl.textContent = curBmTpl ? t.readyBookmarksAll : t.hintScrollBookmarks;
        applyStatusStyle(statusEl, 'info');
      } else {
        statusEl.textContent = t.needBookmarksPage;
        applyStatusStyle(statusEl, 'warn');
      }
    } else {
      const hasTpl = !!(state.gqlTemplates.posts || state.gqlTemplates.replies || state.gqlTemplates.reposts || anyMediaTpl || state.gqlTemplates.articles);
      if (!state.running && !hasTpl && state.statusText === t.readyProfile) {
        statusEl.textContent = t.hintScrollProfile;
        applyStatusStyle(statusEl, 'info');
      } else {
        statusEl.textContent = state.statusText;
        applyStatusStyle(statusEl, state.statusTone || 'info');
      }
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
        btn.style.background = '#0284c7';
        btn.disabled = false;
      }
    };
    styleFetchBtn(runBtn, t.btnFetchProfile);
    styleFetchBtn(bmRunBtn, route.routeType === 'likes' ? t.btnFetchLikes : t.btnFetchBookmarks);
    if (!state.running && remSec === 0) {
      const canBm = route.pageType === 'bookmarks';
      bmRunBtn.disabled = !canBm;
      bmRunBtn.style.opacity = canBm ? '1' : '0.45';
      bmRunBtn.style.cursor = canBm ? 'pointer' : 'not-allowed';
    }
  }

  // Test hook (zero side effects in normal browsers)
  if (typeof globalThis !== 'undefined' && typeof globalThis.__X_ARCHIVER_EXPOSE__ === 'function') {
    globalThis.__X_ARCHIVER_EXPOSE__({
      I18N,
      state,
      parseXRoute,
      parseTweetResult,
      parseArticleContent,
      extractTimelineEntries,
      extractBookmarkFoldersFromJson,
      classifyProfileGraphQL,
      parseQueryIdFromBundle,
      buildDetailHydrationUrl,
      processCapturedGraphQL,
      buildManifestPayload,
      buildPagedUrl,
      getFilteredProfileItems,
      getProfileCategoryCounts,
      getBookmarkItemsForSend,
      computeRateLimitWaitMs,
      upsertProfileItem,
      upsertBookmarkBucket,
      shouldStopIncrementalPage,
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
