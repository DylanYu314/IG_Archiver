// ==UserScript==
// @name         Pinterest Manifest Archiver
// @namespace    local.pinterest.archiver
// @version      1.2.1
// @description  Two-card UI (Current Board / Profile: Unorganized + All Boards + Created) + GET/POST resource sniffing & bookmark replay + originals HD extraction + accurate ad filter + IndexedDB + 429 protection + Local Hub bridge (schema v3)
// @match        https://www.pinterest.com/*
// @match        https://*.pinterest.com/*
// @match        https://www.pinterest.co.uk/*
// @match        https://www.pinterest.jp/*
// @match        https://www.pinterest.ca/*
// @match        https://www.pinterest.de/*
// @match        https://www.pinterest.fr/*
// @match        https://www.pinterest.com.au/*
// @downloadURL  https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pinterest-archiver.user.js
// @updateURL    https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pinterest-archiver.user.js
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
  const __MMH_PLATFORM__ = 'pinterest';
  if (
    typeof document !== 'undefined' &&
    typeof globalThis.__PIN_ARCHIVER_EXPOSE__ !== 'function' &&
    pageWin.__MMH_LOADED_PINTEREST__
  ) {
    return;
  }
  if (typeof document !== 'undefined' && typeof globalThis.__PIN_ARCHIVER_EXPOSE__ !== 'function') {
    pageWin.__MMH_LOADED_PINTEREST__ = __MMH_RUNTIME__;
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
  const PAGE_DELAY_MIN = 650;
  const PAGE_DELAY_MAX = 1400;
  const MAX_LIST_RETRIES = 2;
  const MAX_CONSECUTIVE_STALE_PAGES = 3;

  const COOLDOWN_KEY = 'pin_archiver_cooldown_until_v1';
  const LANG_KEY = 'pin_archiver_lang_v1';
  const IDB_NAME = 'pin_archiver_db';
  const IDB_STORE = 'manifests';

  const RESERVED_PATHS = new Set([
    'pin', 'search', 'ideas', 'today', 'settings', 'business', 'home',
    'login', 'logout', 'signup', 'resource', 'categories', 'explore',
    'news_hub', 'notifications', 'messages', 'analytics', 'ads', 'about',
    '_', 'following', 'shop', 'videos', 'watch', 'create', 'pin-creation-tool',
  ]);

  const PROFILE_SUBTABS = new Set([
    '', '_saved', '_created', '_pins', '_boards', '_quick_saves',
    'pins', 'boards', '_profile', 'followers', 'following',
  ]);

  const CAPTURE_HEADER_ALLOW = new Set([
    'x-csrftoken',
    'x-pinterest-appstate',
    'x-pinterest-pws-handler',
    'x-pinterest-source-url',
    'x-requested-with',
    'x-app-version',
    'accept',
    'content-type',
  ]);

  const I18N = {
    zh: {
      toggleLangTitle: '切换为英文 (Switch to English)',
      collapseTitle: '折叠/展开',
      readyBoard: (name) => `当前图板「${name}」就绪 — 点「1. 抓取图板」拉取全部 Pin`,
      hintScrollBoard: (name) => `提示：在图板「${name}」内轻滑一下捕获模板，再点「1. 抓取图板」`,
      needBoardPage: '请先点进任意一个图板（Board），或切换到右侧「主页采集」卡片',
      readyProfile: '就绪：勾选下方范围后点「1. 抓取主页」再「2. 发送到总控台」',
      hintProfilePins: '当前在「全部 Pin 图」页：轻滑一下后点「1. 抓取主页」即可抓全量（含未整理）',
      hintProfileSaved: '当前在「收藏/图板」页：可一键抓取「未整理 Pin 图」及该用户「全部图板」',
      hintProfileCreated: '当前在「已创建」页：勾选「已创建」后点「1. 抓取主页」',
      needProfilePage: '请先打开任意 Pinterest 用户主页再抓取',
      needCheckOne: '请至少勾选一项要抓取的范围',
      missingProfileTpl: (what) => `未捕获到「${what}」模板：请刷新页面或在对应标签页轻滑一下再点抓取`,
      restored: (n) => `已从本地恢复 ${n} 条 Pin 记录`,
      imported: (n) => `已导入并合并 ${n} 条 Pin`,
      importFailed: (msg) => `导入失败: ${msg}`,
      importNoPosts: 'JSON 缺少 posts 数组',
      boardClearedOne: (name) => `已清空图板「${name}」缓存（不影响其他图板）`,
      boardClearedAll: '已清空全部图板缓存',
      profileCleared: '已清空当前用户主页缓存并重置进度',
      stopping: '正在停止...',
      stopped: '已手动停止（进度已保存）',
      nothingToSend: '当前勾选范围内还没有可发送/导出的 Pin，请先抓取',
      cooldownMsg: (s) => `限流冷却中，剩余 ${s}s（已抓内容可随时发送/导出）`,
      cooldownBtn: (s) => `冷却 ${s}s`,
      cooldownBeforeStart: (s) => `限流冷却中，剩余 ${s}s 后可继续`,
      cooldownShort: (s) => `全局冷却中（剩余 ${s}s）`,
      tripped: (code, s) => `触发限流熔断 (HTTP ${code})，暂停 ${s}s`,
      backoff: (label, code, s, a, max) => `${label} 限流 (${code})，退避 ${s}s (${a}/${max})`,
      fetchingPage: (label, p) => `正在拉取「${label}」第 ${p} 页...`,
      fetchingSections: (label) => `正在识别「${label}」子画板...`,
      fetchingBoardList: (p) => `正在获取图板列表第 ${p} 页...`,
      fetchingBoardOf: (idx, total, name, p) => `图板 ${idx}/${total}「${name}」第 ${p} 页...`,
      bucketDone: (label, n) => `「${label}」抓取完成（共 ${n} 条 Pin）`,
      bucketIncremental: (label, n) => `「${label}」增量完成：新增 ${n} 条（遇本地/缓存已有内容已自动停止）`,
      chkIncremental: '增量抓新增',
      chkIncrementalTitle: '只抓新增 Pin：比对本地下载目录与缓存 ID，遇到连续旧内容自动停止翻页（默认关闭）',
      bucketExact: (label, n) => `「${label}」全部完成：${n} / ${n} 条 Pin（数量完全一致）`,
      bucketGap: (label, got, exp, diff) =>
        `「${label}」已达末页：实抓 ${got} / 图板标称 ${exp}（差 ${diff} 条，通常为 Pinterest 原图已删除/受限或统计延迟）`,
      profileDone: (n, detail) => `主页抓取完成（共 ${n} 条 Pin · ${detail}）`,
      exported: (n) => `已导出 ${n} 条 Pin`,
      sendingHub: '正在发送到本地总控台...',
      sentHub: (n) => `已发送 ${n} 条 Pin 到总控台，请在弹出的网页中筛选下载`,
      hubOffline: '未检测到本地总控台：请先运行 start.bat / start.sh（或在下方导出 JSON）',
      summaryPill: (pins, media) => `待发 ${pins} Pin · ${media} 文件`,
      boardsCachedPill: (n) => `已缓存 ${n} 个图板`,
      boardBadgeOutside: '📌 请先点进具体图板（或切右侧「主页采集」）',
      scopeCurrent: (name, n) => `仅发当前: ${name} (${n})`,
      scopeAllCached: (n) => `发全部图板 (${n})`,
      tabCardBoard: '当前图板',
      tabCardProfile: '主页采集',
      slideToProfileTitle: '切换到「主页采集」卡片（未整理 / 全部收藏图板 / 已创建）',
      slideToBoardTitle: '切换到「当前图板」卡片',
      chkAllOrUnorg: '未整理 / 全部Pin',
      chkAllBoards: '全部图板',
      chkCreated: '已创建',
      statUnorg: '未整理',
      statAllPins: '全部Pin',
      statBoards: '图板',
      statCreated: '已创建',
      statAdsFiltered: (n) => `滤广告 ${n}`,
      btnFetchBoard: '1. 抓取图板',
      btnFetchProfile: '1. 抓取主页',
      btnSendHub: '2. 发送到总控台',
      btnStop: '停止',
      btnExport: '导出 JSON',
      btnImport: '导入 JSON',
      btnClear: '清空当前',
      moreClosed: '▸ 更多选项 / 离线导入导出 / 调试信息',
      moreOpen: '▾ 收起更多选项',
      tplLine: (tb, tu, ta, tc, bcnt, seen, ads) =>
        `模板: 图板[${tb}] 未整理[${tu}] 全Pin[${ta}] 创建[${tc}] 已知图板:${bcnt} | 拦截:${seen} 滤广告:${ads}`,
      tplDone: '完',
    },
    en: {
      toggleLangTitle: 'Switch to Chinese (切换中文)',
      collapseTitle: 'Collapse / Expand',
      readyBoard: (name) => `Board "${name}" ready — click "1. Fetch Board" to capture all pins`,
      hintScrollBoard: (name) => `Tip: scroll slightly inside board "${name}" to capture template, then click "1. Fetch Board"`,
      needBoardPage: 'Open a specific Board, or switch to the "Profile" card on the right',
      readyProfile: 'Ready: choose scopes below, then click "1. Fetch Profile" → "2. Send to Hub"',
      hintProfilePins: 'On "All Pins" (_pins): scroll slightly then click "1. Fetch Profile" to fetch everything (incl. unorganized)',
      hintProfileSaved: 'On Saved/Boards: fetch Unorganized pins and/or All Boards for this user in one sweep',
      hintProfileCreated: 'On Created (_created): check "Created" and click "1. Fetch Profile"',
      needProfilePage: 'Open any Pinterest profile page first to fetch',
      needCheckOne: 'Select at least one scope checkbox to fetch',
      missingProfileTpl: (what) => `Template for "${what}" not captured yet: refresh or scroll slightly on that tab first`,
      restored: (n) => `Restored ${n} cached pins from IndexedDB`,
      imported: (n) => `Imported & merged ${n} pins`,
      importFailed: (msg) => `Import failed: ${msg}`,
      importNoPosts: 'JSON is missing a posts array',
      boardClearedOne: (name) => `Cleared board "${name}" cache (other boards untouched)`,
      boardClearedAll: 'Cleared all cached boards',
      profileCleared: 'Cleared current profile cache & reset cursors',
      stopping: 'Stopping...',
      stopped: 'Stopped manually (progress saved)',
      nothingToSend: 'No pins ready in checked scopes yet — fetch first',
      cooldownMsg: (s) => `Rate-limit cooldown: ${s}s left (you can still Send/Export)`,
      cooldownBtn: (s) => `Wait ${s}s`,
      cooldownBeforeStart: (s) => `In cooldown, retry in ${s}s`,
      cooldownShort: (s) => `Global cooldown (${s}s left)`,
      tripped: (code, s) => `Circuit tripped (HTTP ${code}), pausing ${s}s`,
      backoff: (label, code, s, a, max) => `${label} rate-limited (${code}), backing off ${s}s (${a}/${max})`,
      fetchingPage: (label, p) => `Fetching "${label}" page ${p}...`,
      fetchingSections: (label) => `Checking sub-sections in "${label}"...`,
      fetchingBoardList: (p) => `Loading boards list page ${p}...`,
      fetchingBoardOf: (idx, total, name, p) => `Board ${idx}/${total} "${name}" page ${p}...`,
      bucketDone: (label, n) => `"${label}" done (${n} pins)`,
      bucketIncremental: (label, n) => `"${label}" incremental: +${n} new (stopped at known pins)`,
      chkIncremental: 'New only',
      chkIncrementalTitle: 'Incremental mode: compare against local folder & cache IDs and stop once already-archived pins are reached (default OFF)',
      bucketExact: (label, n) => `"${label}" complete: ${n} / ${n} pins (exact match)`,
      bucketGap: (label, got, exp, diff) =>
        `"${label}" reached last page: fetched ${got} / header ${exp} (gap of ${diff}: typically deleted/restricted pins or cached count on Pinterest)`,
      profileDone: (n, detail) => `Profile fetch complete (${n} pins · ${detail})`,
      exported: (n) => `Exported ${n} pins`,
      sendingHub: 'Sending to Local Control Hub...',
      sentHub: (n) => `Sent ${n} pins to Hub — pick & download in the Hub tab`,
      hubOffline: 'Local Hub not running — launch start.bat / start.sh first (or Export JSON below)',
      summaryPill: (pins, media) => `Ready ${pins} pins · ${media} files`,
      boardsCachedPill: (n) => `${n} cached boards`,
      boardBadgeOutside: '📌 Open a Board (or switch to "Profile" tab)',
      scopeCurrent: (name, n) => `Current: ${name} (${n})`,
      scopeAllCached: (n) => `All boards (${n})`,
      tabCardBoard: 'Current Board',
      tabCardProfile: 'Profile',
      slideToProfileTitle: 'Switch to Profile card (Unorganized / All Boards / Created)',
      slideToBoardTitle: 'Switch to Current Board card',
      chkAllOrUnorg: 'Unorganized / All Pins',
      chkAllBoards: 'All Boards',
      chkCreated: 'Created',
      statUnorg: 'Unorganized',
      statAllPins: 'All Pins',
      statBoards: 'Boards',
      statCreated: 'Created',
      statAdsFiltered: (n) => `Ads filtered: ${n}`,
      btnFetchBoard: '1. Fetch Board',
      btnFetchProfile: '1. Fetch Profile',
      btnSendHub: '2. Send to Hub',
      btnStop: 'Stop',
      btnExport: 'Export JSON',
      btnImport: 'Import JSON',
      btnClear: 'Clear',
      moreClosed: '▸ More options / Offline JSON / Debug info',
      moreOpen: '▾ Hide more options',
      tplLine: (tb, tu, ta, tc, bcnt, seen, ads) =>
        `Tpl: Board[${tb}] Unorg[${tu}] All[${ta}] Created[${tc}] KnownBoards:${bcnt} | Hooked:${seen} Ads:${ads}`,
      tplDone: 'done',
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
    idbLoadedFor: null,
    // Strictly isolated per-board buckets: key ('board:<owner>/<slug>') -> { key, id, name, owner, slug, url, expectedCount, sectionCount, items: Map }
    boardBuckets: new Map(),
    // Profile-level buckets (separate so user checkboxes filter cleanly):
    allPins: new Map(),         // POST /resource/ApiResource/get/ (/v3/users/me/filtered/pins/ on /_pins/)
    unorganizedPins: new Map(), // GET /resource/BoardlessPinsResource/get/ or UserPinsResource (/_boards/, /_saved/, /)
    createdPins: new Map(),     // GET /resource/UserActivityPinsResource/get/ (/_created/)
    // Legacy alias kept for test backwards-compat
    profilePins: new Map(),
    restoredKnownIds: new Set(), // ONLY IDs restored from previous-session IndexedDB (never today's passive sniffs)
    // Discovered boards for current user: normalized '/user/board/' -> { id, name, url, owner, slug, pinCount, sectionCount }
    boardMetaByUrl: new Map(),
    boardSectionsByBoardKey: new Map(), // 'board:<owner>/<slug>' -> [{ id, title, slug, url, pinCount }]
    boardSectionById: new Map(),        // sectionId -> { id, title, slug, url, pinCount, parentKey, parentName, parentOwner, parentSlug }
    sectionsCheckedForKey: new Set(),   // boardKeys already queried via BoardSectionsResource
    boardTemplates: new Map(), // bucketKey -> template
    boardsListTemplate: null,  // GET BoardsResource template (for paginating >25 boards)
    allPinsTemplate: null,     // POST ApiResource template (/_pins/)
    unorganizedTemplate: null, // GET BoardlessPinsResource / UserPinsResource template
    createdTemplate: null,     // GET UserActivityPinsResource template
    profileTemplate: null,     // Alias for last profile template captured
    seenCount: 0,
    adsFilteredCount: 0,
    recentResources: [],
    lastHeaders: {},           // Learned x-pinterest-pws-handler / x-app-version / x-csrftoken
    activeCard: 'board',       // 'board' | 'profile'
    boardSendScope: 'current', // 'current' | 'all_cached'
    // Profile fetch/send scope checkboxes
    optUnorganized: true,
    optAllBoards: true,
    optCreated: false,
    optIncremental: false,
    userTouchedOpts: false,
    running: false,
    stopFlag: false,
    collapsed: false,
    showMore: false,
    boardStatusText: '',
    boardStatusTone: 'info',
    profileStatusText: '',
    profileStatusTone: 'info',
  };

  function getT() {
    return I18N[state.lang] || I18N.en;
  }

  function setStatus(msg, tone = 'info', targetCard = null) {
    const card = targetCard || state.activeCard;
    if (card === 'profile') {
      state.profileStatusText = msg;
      state.profileStatusTone = tone;
    } else {
      state.boardStatusText = msg;
      state.boardStatusTone = tone;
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
    const base = 45 * 1000 * Math.pow(2, Math.max(0, attempt - 1));
    return Math.round(Math.min(15 * 60 * 1000, base) * (0.85 + Math.random() * 0.3));
  }

  // ---- Pure Route Parsing ----
  function safeDecode(s) {
    try {
      return decodeURIComponent(String(s || ''));
    } catch (_) {
      return String(s || '');
    }
  }

  function slugToDisplayName(slug) {
    return safeDecode(slug).replace(/-/g, ' ').trim();
  }

  function normalizeBoardPath(owner, slug) {
    return `/${safeDecode(owner).toLowerCase()}/${safeDecode(slug).toLowerCase()}/`;
  }

  function makeBoardBucketKey(owner, slug, sectionSlug = null) {
    const o = safeDecode(owner).toLowerCase();
    const s = safeDecode(slug).toLowerCase();
    return sectionSlug
      ? `board:${o}/${s}/${safeDecode(sectionSlug).toLowerCase()}`
      : `board:${o}/${s}`;
  }

  function parsePinterestRoute(pathname) {
    const segs = String(pathname || '').split('/').filter(Boolean);
    if (segs.length === 0) {
      return { pageType: 'other', username: null, boardSlug: null, sectionSlug: null, bucketKey: null, boardName: '', subTab: '' };
    }
    const first = safeDecode(segs[0]);
    const firstLow = first.toLowerCase();
    if (RESERVED_PATHS.has(firstLow) || !/^[A-Za-z0-9._-]{2,50}$/.test(first)) {
      return { pageType: 'other', username: null, boardSlug: null, sectionSlug: null, bucketKey: null, boardName: '', subTab: '' };
    }

    const second = segs[1] ? safeDecode(segs[1]) : '';
    const secondLow = second.toLowerCase();
    if (PROFILE_SUBTABS.has(secondLow)) {
      return {
        pageType: 'profile',
        username: first,
        boardSlug: null,
        sectionSlug: null,
        bucketKey: null,
        boardName: '',
        subTab: secondLow || 'overview',
      };
    }

    // Board page: /<username>/<board-slug>/ or /<username>/<board-slug>/<section-slug>/
    const normPath = normalizeBoardPath(first, second);
    const sectionSlug = segs[2] && !segs[2].startsWith('_') ? safeDecode(segs[2]) : null;
    const parentBucketKey = makeBoardBucketKey(first, second);
    const bucketKey = makeBoardBucketKey(first, second, sectionSlug);
    const existing = state.boardBuckets.get(bucketKey);
    const meta = state.boardMetaByUrl.get(normPath);
    const baseBoardName = meta?.name || existing?.boardName || existing?.name || slugToDisplayName(second) || second;
    let secDisplay = sectionSlug ? slugToDisplayName(sectionSlug) : '';
    if (sectionSlug) {
      const secs = state.boardSectionsByBoardKey.get(parentBucketKey) || [];
      const matchedSec = secs.find((s) => s.slug && s.slug.toLowerCase() === sectionSlug.toLowerCase());
      if (matchedSec?.title) secDisplay = matchedSec.title;
    }
    const boardName = secDisplay ? `${baseBoardName} / ${secDisplay}` : baseBoardName;

    return {
      pageType: 'board',
      username: first,
      boardSlug: second,
      sectionSlug,
      parentBucketKey,
      parentBoardName: baseBoardName,
      sectionName: secDisplay,
      bucketKey,
      boardName,
      subTab: sectionSlug ? 'section' : 'board',
    };
  }

  function getRouteInfo() {
    return parsePinterestRoute(typeof location !== 'undefined' ? location.pathname : '/');
  }

  // ---- Pure Pin Media & Metadata Parsers ----
  function upgradeImageUrlToOriginal(url) {
    if (!url || typeof url !== 'string') return '';
    return url.replace(/(https?:\/\/i\.pinimg\.com\/)(?:75x75_RS|136x136|170x|236x|474x|564x|736x|1200x)\//i, '$1originals/');
  }

  function pickPinImage(imagesObj) {
    if (!imagesObj || typeof imagesObj !== 'object') return null;
    const orig = imagesObj.orig;
    const keys = Object.keys(imagesObj);
    let best = orig && orig.url ? orig : null;
    if (!best) {
      let bestArea = -1;
      for (const k of keys) {
        const c = imagesObj[k];
        if (!c || !c.url) continue;
        const area = (c.width || 0) * (c.height || 0);
        if (area > bestArea) {
          bestArea = area;
          best = c;
        }
      }
    }
    if (!best || !best.url) return null;

    const thumbObj = imagesObj['474x'] || imagesObj['236x'] || imagesObj['564x'] || best;
    const origUrl = orig?.url || upgradeImageUrlToOriginal(best.url);
    const entry = {
      type: 'image',
      url: origUrl,
      thumbnail_url: thumbObj?.url || best.url,
      selected: true,
    };
    if (best.width) entry.width = best.width;
    if (best.height) entry.height = best.height;
    return entry;
  }

  function pickPinVideo(videosObj, fallbackThumb = null) {
    const vList = videosObj?.video_list;
    if (!vList || typeof vList !== 'object') return null;

    const mp4Candidates = [];
    let hlsUrl = null;
    let thumbUrl = fallbackThumb;

    for (const [key, v] of Object.entries(vList)) {
      if (!v || !v.url) continue;
      if (!thumbUrl && v.thumbnail) thumbUrl = v.thumbnail;
      const u = String(v.url);
      if (/\.mp4(\?|$)/i.test(u)) {
        const area = (v.width || 0) * (v.height || 0);
        mp4Candidates.push({
          url: u,
          width: v.width || null,
          height: v.height || null,
          area,
          quality_label: v.height ? `${Math.min(v.width || v.height, v.height)}p` : key,
        });
      } else if (/\.m3u8(\?|$)/i.test(u) && !hlsUrl) {
        hlsUrl = u;
      }
    }

    mp4Candidates.sort((a, b) => b.area - a.area);
    if (mp4Candidates.length > 0) {
      const best = mp4Candidates[0];
      return {
        type: 'video',
        url: best.url,
        thumbnail_url: thumbUrl || null,
        width: best.width,
        height: best.height,
        quality_tier: best.quality_label,
        variants: mp4Candidates.map((c) => ({
          url: c.url,
          width: c.width,
          height: c.height,
          quality_label: c.quality_label,
        })),
        selected: true,
      };
    }

    if (hlsUrl) {
      return {
        type: 'video',
        url: thumbUrl || hlsUrl,
        hls_url: hlsUrl,
        thumbnail_url: thumbUrl || null,
        missing_url: true,
        quality_tier: 'HLS',
        selected: true,
      };
    }
    return null;
  }

  function extractPinMedia(rawPin) {
    const items = [];
    const seen = new Set();

    // 1. Multi-page Story / Idea Pin
    const pages = rawPin?.story_pin_data?.pages;
    if (Array.isArray(pages) && pages.length > 0) {
      for (const pg of pages) {
        if (!pg || typeof pg !== 'object') continue;
        const blocks = Array.isArray(pg.blocks) ? pg.blocks : [];
        let pageAdded = false;
        for (const blk of blocks) {
          if (blk?.video?.video_list) {
            const v = pickPinVideo(blk.video, pg.image?.images?.['474x']?.url || null);
            if (v && !seen.has(v.url)) {
              seen.add(v.url);
              items.push(v);
              pageAdded = true;
            }
          }
          if (blk?.image?.images) {
            const im = pickPinImage(blk.image.images);
            if (im && !seen.has(im.url)) {
              seen.add(im.url);
              items.push(im);
              pageAdded = true;
            }
          }
        }
        if (!pageAdded && pg.image?.images) {
          const im = pickPinImage(pg.image.images);
          if (im && !seen.has(im.url)) {
            seen.add(im.url);
            items.push(im);
          }
        }
      }
      if (items.length > 0) return items;
    }

    // 2. Multi-slide Carousel Pin (carousel_data.carousel_slots)
    const slots = rawPin?.carousel_data?.carousel_slots;
    if (Array.isArray(slots) && slots.length > 0) {
      for (const slot of slots) {
        if (slot?.images) {
          const im = pickPinImage(slot.images);
          if (im && !seen.has(im.url)) {
            seen.add(im.url);
            items.push(im);
          }
        }
      }
      if (items.length > 0) return items;
    }

    // 3. Single Video Pin
    const coverImg = pickPinImage(rawPin.images);
    if (rawPin.videos?.video_list) {
      const vid = pickPinVideo(rawPin.videos, coverImg?.thumbnail_url || coverImg?.url || null);
      if (vid) {
        items.push(vid);
        return items;
      }
    }

    // 4. Standard Image Pin
    if (coverImg) items.push(coverImg);
    return items;
  }

  function parsePinTimestamp(createdAt) {
    if (typeof createdAt === 'number' && Number.isFinite(createdAt) && createdAt > 1000000000) {
      return createdAt > 1e12 ? Math.floor(createdAt / 1000) : Math.floor(createdAt);
    }
    if (typeof createdAt === 'string' && createdAt.trim()) {
      const trimmed = createdAt.trim();
      if (/^\d{10,13}$/.test(trimmed)) {
        const n = Number(trimmed);
        if (Number.isFinite(n) && n > 1000000000) {
          return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
        }
      }
      const ms = Date.parse(trimmed);
      if (Number.isFinite(ms) && ms > 1000000000000) return Math.floor(ms / 1000);
    }
    return null;
  }

  /**
   * CRITICAL: Strictly check `raw.is_promoted === true`!
   * When a user genuinely saves a Pin that originated from a merchant/promoted post
   * ("downstream promotion"), Pinterest keeps `promoter`, `pin_promotion_id`, and
   * `is_downstream_promotion: true` while setting `is_promoted: false`.
   * Never filter those out or real board pins will be missing (e.g. 61/63)!
   */
  function isPromotedPin(raw) {
    if (!raw || typeof raw !== 'object') return false;
    if (raw.is_promoted === true || raw.is_recommendation === true) return true;
    const t = String(raw.type || '').toLowerCase();
    if (t === 'board' || t === 'module' || t === 'header' || t === 'rich_pin_grid' || t === 'more_ideas' || t === 'recommendation') return true;
    if (t === 'story' && !raw.story_pin_data) return true;
    return false;
  }

  function parsePinObject(raw, extraMeta = {}) {
    if (!raw || typeof raw !== 'object') return null;
    if (isPromotedPin(raw)) {
      if (raw.is_promoted === true) state.adsFilteredCount++;
      return null;
    }
    const pinId = String(raw.id || '').trim();
    if (!pinId || !/^\d{6,}$/.test(pinId)) return null;

    // Filter out Pinterest "More ideas" / related pins from OTHER boards leaking into BoardFeedResource!
    if (extraMeta.targetBoardId && raw.board?.id && String(raw.board.id) !== String(extraMeta.targetBoardId)) {
      return null;
    }
    if (extraMeta.targetSectionId && raw.section?.id && String(raw.section.id) !== String(extraMeta.targetSectionId)) {
      return null;
    }

    const media = extractPinMedia(raw);
    if (media.length === 0) return null;

    const title = String(raw.title || raw.grid_title || '').trim();
    const desc = String(raw.description || raw.closeup_unified_description || '').trim();
    const owner = String(raw.pinner?.username || raw.native_creator?.username || extraMeta.fallbackOwner || '').trim();

    // Treat Pinterest's internal "Quick saves" virtual board nicely (keep as "Quick saves" or empty for unsorted)
    let rawBoardName = String(extraMeta.boardName || raw.board?.name || '').trim();
    if (!extraMeta.boardName && raw.board?.layout === 'quick_saves') {
      rawBoardName = rawBoardName || 'Quick saves';
    }
    const secName = String(extraMeta.sectionName || raw.board_section?.title || raw.section?.title || '').trim();
    const secId = String(extraMeta.sectionId || raw.board_section?.id || raw.section?.id || '').trim();
    const boardPath = secName && rawBoardName ? [rawBoardName, secName] : (rawBoardName ? [rawBoardName] : []);
    const colLabel = boardPath.join(' / ');
    const colsList = secName && rawBoardName ? [rawBoardName, colLabel] : (rawBoardName ? [rawBoardName] : []);

    const boardId = String(extraMeta.boardId || raw.board?.id || '').trim();
    const sourceLink = String(raw.link || '').trim();
    const takenAt = parsePinTimestamp(
      raw.created_at ??
        raw.story_pin_data?.metadata?.pin_created_at ??
        raw.pin_join?.created_at ??
        raw.saved_at ??
        raw.updated_at
    );

    const sources = Array.isArray(extraMeta.sources)
      ? [...extraMeta.sources]
      : rawBoardName
      ? ['pin', 'board']
      : ['pin'];

    return {
      shortcode: pinId,
      id: pinId,
      taken_at: takenAt,
      owner_username: owner,
      original_author: owner,
      url: `https://www.pinterest.com/pin/${pinId}/`,
      source_url: sourceLink,
      product_type: 'pin',
      title,
      text: desc || title,
      caption: desc || title,
      board_name: rawBoardName,
      section_name: secName,
      section_id: secId,
      board_path: boardPath,
      collection_name: colLabel,
      collections: colsList,
      board_id: boardId,
      sources,
      selected: true,
      media,
    };
  }

  // ---- Bucket Management (Strictly Isolated Per Board & Section + Profile Scopes) ----
  function getOrCreateBoardBucket(bKey, meta = {}) {
    let b = state.boardBuckets.get(bKey);
    const parentBoard = meta.boardName || meta.parentBoardName || 'board';
    const secName = meta.sectionName || '';
    const displayLabel = secName ? `${parentBoard} / ${secName}` : parentBoard;
    const bPath = secName ? [parentBoard, secName] : [parentBoard];
    if (!b) {
      b = {
        key: bKey,
        id: meta.boardId || null,
        boardName: parentBoard,
        sectionName: secName,
        sectionId: meta.sectionId || null,
        parentKey: meta.parentKey || null,
        boardPath: bPath,
        name: displayLabel,
        owner: meta.owner || state.username || '',
        slug: meta.slug || '',
        url: meta.url || '',
        expectedCount: typeof meta.pinCount === 'number' ? meta.pinCount : null,
        sectionCount: typeof meta.sectionCount === 'number' ? meta.sectionCount : 0,
        items: new Map(),
      };
      state.boardBuckets.set(bKey, b);
    } else {
      if (meta.boardId && !b.id) b.id = String(meta.boardId);
      if (meta.url && !b.url) b.url = String(meta.url);
      if (meta.sectionName && !b.sectionName) b.sectionName = String(meta.sectionName);
      if (meta.sectionId && !b.sectionId) b.sectionId = String(meta.sectionId);
      if (meta.parentKey && !b.parentKey) b.parentKey = String(meta.parentKey);
      if (meta.boardName && (!b.boardName || b.boardName === 'board' || b.boardName.includes('-'))) {
        b.boardName = String(meta.boardName);
      }
      b.boardPath = b.sectionName ? [b.boardName, b.sectionName] : [b.boardName];
      b.name = b.boardPath.join(' / ');
      if (typeof meta.pinCount === 'number' && meta.pinCount >= 0) b.expectedCount = meta.pinCount;
      if (typeof meta.sectionCount === 'number' && meta.sectionCount >= 0) b.sectionCount = meta.sectionCount;
    }
    return b;
  }

  function applyBucketMetaToPin(pin, b) {
    const bName = b.boardName || b.name || '';
    const sName = b.sectionName || '';
    const bPath = sName && bName ? [bName, sName] : (bName ? [bName] : []);
    const colLabel = bPath.join(' / ');
    const cols = sName && bName ? [bName, colLabel] : (bName ? [bName] : []);
    return {
      ...pin,
      board_name: bName,
      section_name: sName,
      section_id: b.sectionId || pin.section_id || '',
      board_path: bPath,
      collection_name: colLabel,
      collections: cols,
      sources: ['pin', 'board'],
    };
  }

  function upsertBoardPin(bKey, pin, meta = {}, persist = true) {
    if (!bKey || !pin) return;
    const b = getOrCreateBoardBucket(bKey, meta);
    const tagged = applyBucketMetaToPin(pin, b);
    const ex = b.items.get(pin.id);
    if (!ex || (tagged.media.length > ex.media.length) || (!ex.title && tagged.title)) {
      b.items.set(pin.id, ex ? { ...ex, ...tagged, selected: ex.selected !== false } : tagged);
      if (persist) scheduleSave();
    }
  }

  function upsertMapPin(mapObj, pin, persist = true) {
    if (!pin) return;
    const ex = mapObj.get(pin.id);
    if (!ex || (pin.media.length > ex.media.length) || (!ex.board_name && pin.board_name) || (!ex.title && pin.title)) {
      mapObj.set(pin.id, ex ? { ...ex, ...pin, selected: ex.selected !== false } : pin);
      if (persist) scheduleSave();
    }
  }

  function upsertProfilePin(pin, persist = true, bucket = 'unorganized') {
    if (!pin) return;
    if (bucket === 'all_pins') upsertMapPin(state.allPins, pin, persist);
    else if (bucket === 'created') upsertMapPin(state.createdPins, pin, persist);
    else upsertMapPin(state.unorganizedPins, pin, persist);
    upsertMapPin(state.profilePins, pin, false);
  }

  function getTotalCachedBoardPinsCount() {
    const ids = new Set();
    for (const b of state.boardBuckets.values()) {
      for (const id of b.items.keys()) ids.add(id);
    }
    return ids.size;
  }

  function getNonEmptyBoardCount() {
    let n = 0;
    for (const b of state.boardBuckets.values()) {
      if (b.items.size > 0) n++;
    }
    return n;
  }

  function getBoardBucketsForKey(bKey) {
    const matches = [];
    for (const b of state.boardBuckets.values()) {
      if (b.key === bKey || b.parentKey === bKey) {
        matches.push(b);
      }
    }
    // Root board first, then child sections so section metadata always takes priority on overlapping pins
    matches.sort((a, b) => (a.sectionName ? 1 : 0) - (b.sectionName ? 1 : 0));
    return matches;
  }

  function getBoardItemsForSend(scopeOverride = null) {
    const route = getRouteInfo();
    const onBoard = route.pageType === 'board' && !!route.bucketKey;
    const rawScope = scopeOverride || state.boardSendScope || 'current';
    const scope = !scopeOverride && rawScope === 'current' && !onBoard && getTotalCachedBoardPinsCount() > 0
      ? 'all_cached'
      : rawScope;
    const out = new Map();

    if (scope === 'current') {
      if (!onBoard) return out;
      for (const b of getBoardBucketsForKey(route.bucketKey)) {
        for (const [id, item] of b.items.entries()) {
          out.set(id, applyBucketMetaToPin(item, b));
        }
      }
      return out;
    }

    const ordered = Array.from(state.boardBuckets.values()).sort(
      (a, b) => (a.sectionName ? 1 : 0) - (b.sectionName ? 1 : 0)
    );
    for (const b of ordered) {
      for (const [id, item] of b.items.entries()) {
        out.set(id, applyBucketMetaToPin(item, b));
      }
    }
    return out;
  }

  function getProfileItemsForSend() {
    const out = new Map();
    const route = getRouteInfo();
    const onAllPinsPage = route.subTab === '_pins' || route.subTab === 'pins';

    // 1. All boards pins (root boards first, then child sections so pins always keep their exact section subfolder)
    if (state.optAllBoards) {
      const ordered = Array.from(state.boardBuckets.values()).sort(
        (a, b) => (a.sectionName ? 1 : 0) - (b.sectionName ? 1 : 0)
      );
      for (const b of ordered) {
        for (const [id, item] of b.items.entries()) {
          out.set(id, applyBucketMetaToPin(item, b));
        }
      }
    }

    // 2. Unorganized / All Pins (when checked)
    if (state.optUnorganized) {
      if (onAllPinsPage && state.allPins.size > 0) {
        for (const [id, item] of state.allPins.entries()) {
          if (!out.has(id)) out.set(id, item);
        }
      } else {
        for (const [id, item] of state.unorganizedPins.entries()) {
          if (!out.has(id)) out.set(id, item);
        }
        // If user fetched /_pins/ earlier and hasn't fetched unorganized separately, include them
        if (state.unorganizedPins.size === 0 && state.allPins.size > 0) {
          for (const [id, item] of state.allPins.entries()) {
            if (!out.has(id)) out.set(id, item);
          }
        }
      }
    }

    // 3. Created pins (when checked)
    if (state.optCreated) {
      for (const [id, item] of state.createdPins.entries()) {
        if (!out.has(id)) out.set(id, item);
      }
    }

    return out;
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
      console.warn('[Pinterest Archiver] IndexedDB save failed:', e);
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
    if (!state.username || state.idbLoadedFor !== state.username) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const u = state.username;
      if (!u || state.idbLoadedFor !== u) return;
      const boards = [];
      for (const [bKey, b] of state.boardBuckets.entries()) {
        if (b.items.size === 0) continue;
        boards.push({
          key: bKey,
          id: b.id,
          boardName: b.boardName,
          sectionName: b.sectionName || '',
          sectionId: b.sectionId || '',
          parentKey: b.parentKey || '',
          name: b.name,
          owner: b.owner,
          slug: b.slug,
          url: b.url,
          expectedCount: b.expectedCount,
          sectionCount: b.sectionCount,
          posts: Array.from(b.items.values()),
        });
      }
      idbPut({
        key: `user:${u.toLowerCase()}`,
        username: u,
        updated_at: Date.now(),
        boards,
        allPins: Array.from(state.allPins.values()),
        unorganizedPins: Array.from(state.unorganizedPins.values()),
        createdPins: Array.from(state.createdPins.values()),
      });
    }, 600);
  }

  async function loadFromIdb(username) {
    const rec = await idbGet(`user:${username.toLowerCase()}`);
    if (state.username !== username) return;
    if (rec) {
      let count = 0;
      for (const sb of rec.boards || []) {
        if (!sb?.key || !Array.isArray(sb.posts)) continue;
        for (const p of sb.posts) {
          if (p?.id) {
            state.restoredKnownIds.add(String(p.id));
            upsertBoardPin(
              sb.key,
              p,
              {
                boardId: sb.id,
                boardName: sb.boardName || sb.name,
                sectionName: sb.sectionName || '',
                sectionId: sb.sectionId || '',
                parentKey: sb.parentKey || '',
                owner: sb.owner,
                slug: sb.slug,
                url: sb.url,
                pinCount: sb.expectedCount,
                sectionCount: sb.sectionCount,
              },
              false
            );
            count++;
          }
        }
      }
      for (const p of rec.allPins || []) {
        if (p?.id) { state.restoredKnownIds.add(String(p.id)); upsertProfilePin(p, false, 'all_pins'); count++; }
      }
      for (const p of rec.unorganizedPins || rec.profilePins || []) {
        if (p?.id) { state.restoredKnownIds.add(String(p.id)); upsertProfilePin(p, false, 'unorganized'); count++; }
      }
      for (const p of rec.createdPins || []) {
        if (p?.id) { state.restoredKnownIds.add(String(p.id)); upsertProfilePin(p, false, 'created'); count++; }
      }
      if (count > 0 && !state.running) {
        setStatus(getT().restored(count), 'info');
      }
    }
    state.idbLoadedFor = username;
    updateUI();
  }

  // ---- Resource API Sniffing (GET + POST) ----
  function extractResourceName(url) {
    const m = String(url || '').match(/\/resource\/([A-Za-z0-9_]+)\/get/i);
    return m ? m[1] : '';
  }

  function isPinterestResourceUrl(url) {
    return typeof url === 'string' && /\/resource\/[A-Za-z0-9_]+\/get/i.test(url);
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

  function recordRecentResource(resName) {
    if (!resName) return;
    if (!state.recentResources.includes(resName)) {
      state.recentResources.unshift(resName);
      if (state.recentResources.length > 6) state.recentResources.pop();
    }
  }

  function parseResourceParams(reqUrl, reqBody = null) {
    let sourceUrl = '';
    let rawData = '';
    let isPostBody = false;

    if (typeof reqBody === 'string' && reqBody.includes('data=')) {
      try {
        const sp = new URLSearchParams(reqBody);
        rawData = sp.get('data') || '';
        sourceUrl = sp.get('source_url') || '';
        isPostBody = true;
      } catch (_) {}
    } else if (reqBody && typeof URLSearchParams !== 'undefined' && reqBody instanceof URLSearchParams) {
      rawData = reqBody.get('data') || '';
      sourceUrl = reqBody.get('source_url') || '';
      isPostBody = true;
    }

    if (!rawData) {
      try {
        const u = new URL(reqUrl, typeof location !== 'undefined' ? location.origin : 'https://www.pinterest.com');
        rawData = u.searchParams.get('data') || '';
        if (!sourceUrl) sourceUrl = u.searchParams.get('source_url') || '';
      } catch (_) {}
    }

    let dataObj = {};
    try {
      dataObj = rawData ? JSON.parse(rawData) : {};
    } catch (_) {}
    return { dataObj, options: dataObj.options || {}, sourceUrl, isPostBody };
  }

  function learnBoardsFromItems(items) {
    if (!Array.isArray(items)) return;
    for (const b of items) {
      if (!b || typeof b !== 'object') continue;
      if (b.type && b.type !== 'board') continue;
      const rawUrl = String(b.url || '').trim();
      const bName = String(b.name || '').trim();
      const bId = String(b.id || '').trim();
      const ownerName = String(b.owner?.username || '').trim();
      const ownerId = String(b.owner?.id || '').trim();
      if (ownerId && (!state.username || !ownerName || ownerName.toLowerCase() === state.username.toLowerCase())) {
        state.userId = ownerId;
      }
      if (!rawUrl || !bName || b.layout === 'quick_saves') continue;

      const parsedRoute = parsePinterestRoute(rawUrl);
      if (parsedRoute.pageType !== 'board' || !parsedRoute.username || !parsedRoute.boardSlug) continue;
      // Only track boards belonging to the current profile user (if known)
      if (state.username && parsedRoute.username.toLowerCase() !== state.username.toLowerCase()) continue;

      const norm = normalizeBoardPath(parsedRoute.username, parsedRoute.boardSlug);
      const pinCount = typeof b.pin_count === 'number' ? b.pin_count : null;
      const sectionCount = typeof b.section_count === 'number' ? b.section_count : null;
      state.boardMetaByUrl.set(norm, {
        id: bId,
        name: bName,
        url: rawUrl,
        owner: parsedRoute.username,
        slug: parsedRoute.boardSlug,
        pinCount,
        sectionCount,
      });

      const bKey = makeBoardBucketKey(parsedRoute.username, parsedRoute.boardSlug);
      const exBucket = state.boardBuckets.get(bKey);
      if (exBucket) {
        if (bName) {
          exBucket.boardName = bName;
          exBucket.boardPath = exBucket.sectionName ? [bName, exBucket.sectionName] : [bName];
          exBucket.name = exBucket.boardPath.join(' / ');
        }
        if (bId && !exBucket.id) exBucket.id = bId;
        if (pinCount !== null) exBucket.expectedCount = pinCount;
        if (sectionCount !== null) exBucket.sectionCount = sectionCount;
      }
      for (const sb of state.boardBuckets.values()) {
        if (sb.parentKey === bKey && bName) {
          sb.boardName = bName;
          sb.boardPath = sb.sectionName ? [bName, sb.sectionName] : [bName];
          sb.name = sb.boardPath.join(' / ');
        }
      }
    }
  }

  function learnSectionsFromItems(items, parentMeta = {}) {
    const parentOwner = String(parentMeta.owner || state.username || '').trim();
    const parentSlug = String(parentMeta.slug || '').trim();
    const parentName = String(parentMeta.name || parentSlug || 'board').trim();
    const parentId = String(parentMeta.id || '').trim();
    if (!parentOwner || !parentSlug) return [];

    const parentKey = makeBoardBucketKey(parentOwner, parentSlug);
    state.sectionsCheckedForKey.add(parentKey);
    if (!Array.isArray(items) || items.length === 0) {
      return state.boardSectionsByBoardKey.get(parentKey) || [];
    }

    const existingList = state.boardSectionsByBoardKey.get(parentKey) || [];
    const byIdOrSlug = new Map();
    for (const prev of existingList) {
      byIdOrSlug.set(prev.id || prev.slug, prev);
    }

    for (const s of items) {
      if (!s || typeof s !== 'object') continue;
      const secId = String(s.id || '').trim();
      const secTitle = String(s.title || s.name || '').trim();
      const rawUrl = String(s.url || '').trim();
      let secSlug = String(s.slug || '').trim();
      if (!secSlug && rawUrl) {
        const segs = rawUrl.split('/').filter(Boolean);
        secSlug = segs[2] ? safeDecode(segs[2]) : (segs[segs.length - 1] ? safeDecode(segs[segs.length - 1]) : '');
      }
      if (!secSlug && secTitle) {
        secSlug = secTitle.toLowerCase().replace(/\s+/g, '-');
      }
      if (!secId && !secSlug) continue;

      const pinCount = typeof s.pin_count === 'number' ? s.pin_count : null;
      const secUrl = rawUrl || `/${encodeURIComponent(parentOwner)}/${encodeURIComponent(parentSlug)}/${encodeURIComponent(secSlug)}/`;
      const secKey = makeBoardBucketKey(parentOwner, parentSlug, secSlug);
      const secInfo = {
        id: secId,
        key: secKey,
        title: secTitle || slugToDisplayName(secSlug) || secSlug,
        slug: secSlug,
        url: secUrl,
        pinCount,
        parentId,
        parentOwner,
        parentSlug,
        parentName,
        parentKey,
      };
      if (secId) state.boardSectionById.set(secId, secInfo);
      byIdOrSlug.set(secId || secSlug, secInfo);

      const exBucket = state.boardBuckets.get(secKey);
      if (exBucket) {
        exBucket.boardName = parentName;
        exBucket.sectionName = secInfo.title;
        if (secId) exBucket.sectionId = secId;
        exBucket.parentKey = parentKey;
        exBucket.boardPath = [parentName, secInfo.title];
        exBucket.name = `${parentName} / ${secInfo.title}`;
        if (!exBucket.url) exBucket.url = secUrl;
        if (pinCount !== null) exBucket.expectedCount = pinCount;
      }
    }

    const merged = Array.from(byIdOrSlug.values());
    state.boardSectionsByBoardKey.set(parentKey, merged);
    return merged;
  }

  function processCapturedResource(reqUrl, headersObj, respText, reqMeta = {}) {
    const resName = extractResourceName(reqUrl);
    if (!resName) return;

    let json;
    try {
      json = JSON.parse(respText);
    } catch (_) {
      return;
    }
    const rr = json?.resource_response;
    if (!rr || typeof rr !== 'object') return;

    state.seenCount++;
    if (headersObj && typeof headersObj === 'object') {
      if (headersObj['x-pinterest-pws-handler']) state.lastHeaders['x-pinterest-pws-handler'] = headersObj['x-pinterest-pws-handler'];
      if (headersObj['x-app-version']) state.lastHeaders['x-app-version'] = headersObj['x-app-version'];
      if (headersObj['x-csrftoken']) state.lastHeaders['x-csrftoken'] = headersObj['x-csrftoken'];
    }
    syncRouteState();

    const method = String(reqMeta.method || 'GET').toUpperCase();
    const bodyStr = typeof reqMeta.body === 'string'
      ? reqMeta.body
      : (reqMeta.body && typeof URLSearchParams !== 'undefined' && reqMeta.body instanceof URLSearchParams)
      ? reqMeta.body.toString()
      : null;

    const { options, sourceUrl } = parseResourceParams(reqUrl, bodyStr);
    const fullUrl = reqUrl.startsWith('http')
      ? reqUrl
      : new URL(reqUrl, typeof location !== 'undefined' ? location.origin : 'https://www.pinterest.com').href;
    const bookmark = typeof rr.bookmark === 'string' ? rr.bookmark : null;
    const hasNext = Boolean(bookmark && bookmark !== '-end-');
    const hadBookmark = Array.isArray(options.bookmarks) && options.bookmarks.length > 0 && options.bookmarks[0] !== '';

    // 1. Boards List & Single Board Metadata
    if (/^(BoardsResource|ProfileBoardsResource)$/i.test(resName)) {
      recordRecentResource(resName);
      const targetUser = String(options.username || '').trim();
      if (targetUser && state.username && targetUser.toLowerCase() !== state.username.toLowerCase()) return;
      learnBoardsFromItems(rr.data);
      const prev = state.boardsListTemplate;
      state.boardsListTemplate = {
        method: 'GET',
        url: fullUrl,
        body: null,
        headers: headersObj,
        resName,
        lastBookmark: hasNext ? bookmark : null,
        hasNextPage: hasNext,
        restartFromStart: !!prev?.restartFromStart || (!prev && hadBookmark),
        fullSweepDone: !hasNext,
      };
      updateUI();
      return;
    }

    if (resName === 'BoardResource' && rr.data && typeof rr.data === 'object') {
      learnBoardsFromItems([rr.data]);
      updateUI();
      return;
    }

    // 1b. Board Sections list (/resource/BoardSectionsResource/get/)
    if (/^BoardSectionsResource$/i.test(resName)) {
      recordRecentResource(resName);
      const boardId = String(options.board_id || '');
      const routeFromSource = sourceUrl ? parsePinterestRoute(sourceUrl) : getRouteInfo();
      let parentMeta = null;
      for (const bm of state.boardMetaByUrl.values()) {
        if (boardId && bm.id === boardId) { parentMeta = bm; break; }
      }
      if (!parentMeta && routeFromSource?.username && routeFromSource?.boardSlug) {
        parentMeta = state.boardMetaByUrl.get(normalizeBoardPath(routeFromSource.username, routeFromSource.boardSlug)) || {
          id: boardId,
          owner: routeFromSource.username,
          slug: routeFromSource.boardSlug,
          name: routeFromSource.parentBoardName || routeFromSource.boardName,
          url: `/${routeFromSource.username}/${routeFromSource.boardSlug}/`,
        };
      }
      if (parentMeta) {
        learnSectionsFromItems(rr.data, parentMeta);
      }
      updateUI();
      return;
    }

    const items = Array.isArray(rr.data) ? rr.data : [];

    // 2. Board Feed & Board Section Feed
    if (/^(BoardFeedResource|BoardSectionPinsResource)$/i.test(resName)) {
      recordRecentResource(resName);
      const isSectionFeed = /^BoardSectionPinsResource$/i.test(resName);
      const route = getRouteInfo();
      const routeFromSource = sourceUrl ? parsePinterestRoute(sourceUrl) : null;
      const routeFromOpt = options.board_url ? parsePinterestRoute(options.board_url) : null;
      const effRoute =
        routeFromOpt?.pageType === 'board'
          ? routeFromOpt
          : routeFromSource?.pageType === 'board'
          ? routeFromSource
          : route;

      const boardId = String(options.board_id || '');
      const sectionId = isSectionFeed ? String(options.section_id || '') : '';
      const learnedSec = sectionId ? state.boardSectionById.get(sectionId) : null;

      let parentOwner = effRoute.username || learnedSec?.parentOwner || state.username || '';
      let parentSlug = effRoute.boardSlug || learnedSec?.parentSlug || '';
      const normPath = parentOwner && parentSlug ? normalizeBoardPath(parentOwner, parentSlug) : '';
      const learned = normPath ? state.boardMetaByUrl.get(normPath) : null;
      const parentBoardName = learned?.name || learnedSec?.parentName || effRoute.parentBoardName || effRoute.boardName || parentSlug || 'board';
      const parentBucketKey = makeBoardBucketKey(parentOwner, parentSlug);
      const sectionTitle = learnedSec?.title || (isSectionFeed && effRoute.sectionSlug ? slugToDisplayName(effRoute.sectionSlug) : '');
      const sectionSlug = learnedSec?.slug || effRoute.sectionSlug || (sectionTitle ? sectionTitle.toLowerCase().replace(/\s+/g, '-') : '');
      const targetBucketKey = sectionSlug ? makeBoardBucketKey(parentOwner, parentSlug, sectionSlug) : (effRoute.bucketKey || parentBucketKey);
      if (!targetBucketKey) return;

      let added = 0;
      for (const rawPin of items) {
        const parsed = parsePinObject(rawPin, {
          boardName: parentBoardName,
          boardId: boardId || learned?.id || '',
          sectionName: sectionTitle,
          sectionId,
          targetBoardId: boardId || learned?.id || '',
          targetSectionId: sectionId,
          fallbackOwner: parentOwner || state.username || '',
        });
        if (parsed) {
          const pinSecName = parsed.section_name || sectionTitle;
          const pinSecId = parsed.section_id || sectionId;
          const pinBKey = pinSecName && !sectionSlug
            ? makeBoardBucketKey(parentOwner, parentSlug, pinSecName.toLowerCase().replace(/\s+/g, '-'))
            : targetBucketKey;
          upsertBoardPin(pinBKey, parsed, {
            boardId: boardId || learned?.id || '',
            boardName: parentBoardName,
            sectionName: pinSecName,
            sectionId: pinSecId,
            parentKey: pinSecName ? parentBucketKey : null,
            owner: parentOwner,
            slug: sectionSlug || parentSlug,
            url: learnedSec?.url || learned?.url || options.board_url || '',
            pinCount: learnedSec?.pinCount ?? learned?.pinCount,
            sectionCount: learned?.sectionCount,
          });
          added++;
        }
      }

      const prevTpl = state.boardTemplates.get(targetBucketKey);
      state.boardTemplates.set(targetBucketKey, {
        method: 'GET',
        url: fullUrl,
        body: null,
        headers: headersObj,
        resName,
        bucketKey: targetBucketKey,
        parentKey: sectionSlug ? parentBucketKey : null,
        boardId: boardId || learned?.id || '',
        boardName: parentBoardName,
        sectionId,
        sectionName: sectionTitle,
        expectedCount: learnedSec?.pinCount ?? learned?.pinCount ?? null,
        includeSectionPins: !isSectionFeed && !effRoute.sectionSlug,
        lastBookmark: hasNext ? bookmark : null,
        hasNextPage: hasNext,
        restartFromStart: !!prevTpl?.restartFromStart || (!prevTpl && hadBookmark),
        fullSweepDone: !hasNext,
      });
      console.log(`[Pinterest Archiver] Captured ${resName} board=${parentBoardName}${sectionTitle ? '/' + sectionTitle : ''} added=${added} hasNext=${hasNext}`);
      updateUI();
      return;
    }

    // 3. POST /resource/ApiResource/get/ (Own /_pins/ "All Pins" incl. unorganized!)
    if (resName === 'ApiResource') {
      const apiPath = String(options.url || '');
      const epName = String(rr.endpoint_name || '');
      if (!/\/pins\//i.test(apiPath) && !/filtered_pins|user_pins/i.test(epName)) return;

      recordRecentResource('ApiResource(pins)');
      let added = 0;
      for (const rawPin of items) {
        const parsed = parsePinObject(rawPin, { fallbackOwner: state.username || '' });
        if (parsed) {
          upsertProfilePin(parsed, true, 'all_pins');
          added++;
        }
      }

      const prevTpl = state.allPinsTemplate;
      state.allPinsTemplate = {
        method: bodyStr ? 'POST' : method,
        url: fullUrl,
        body: bodyStr,
        headers: headersObj,
        resName: 'ApiResource',
        lastBookmark: hasNext ? bookmark : null,
        hasNextPage: hasNext,
        restartFromStart: !!prevTpl?.restartFromStart || (!prevTpl && hadBookmark),
        fullSweepDone: !hasNext,
      };
      state.profileTemplate = state.allPinsTemplate;
      console.log(`[Pinterest Archiver] Captured ApiResource(pins) added=${added} hasNext=${hasNext}`);
      updateUI();
      return;
    }

    // 4. Unorganized / Boardless / Quick-save Pins (/_boards/, /_saved/, /)
    if (/^(BoardlessPinsResource|UserPinsResource)$/i.test(resName)) {
      recordRecentResource(resName);
      if (options.userId) state.userId = String(options.userId);
      const targetUser = String(options.username || '').trim();
      if (targetUser && state.username && targetUser.toLowerCase() !== state.username.toLowerCase()) return;

      let added = 0;
      for (const rawPin of items) {
        const parsed = parsePinObject(rawPin, {
          fallbackOwner: targetUser || state.username || '',
          sources: ['pin'],
        });
        if (parsed) {
          upsertProfilePin(parsed, true, 'unorganized');
          added++;
        }
      }

      const prevTpl = state.unorganizedTemplate;
      state.unorganizedTemplate = {
        method: 'GET',
        url: fullUrl,
        body: null,
        headers: headersObj,
        resName,
        lastBookmark: hasNext ? bookmark : null,
        hasNextPage: hasNext,
        restartFromStart: !!prevTpl?.restartFromStart || (!prevTpl && hadBookmark),
        fullSweepDone: !hasNext,
      };
      state.profileTemplate = state.unorganizedTemplate;
      console.log(`[Pinterest Archiver] Captured ${resName} added=${added} hasNext=${hasNext}`);
      updateUI();
      return;
    }

    // 5. Created / Uploaded Pins (/_created/)
    if (/^UserActivityPinsResource$/i.test(resName)) {
      recordRecentResource(resName);
      if (options.user_id) state.userId = String(options.user_id);
      const targetUser = String(options.username || '').trim();
      if (targetUser && state.username && targetUser.toLowerCase() !== state.username.toLowerCase()) return;

      let added = 0;
      for (const rawPin of items) {
        const parsed = parsePinObject(rawPin, {
          fallbackOwner: targetUser || state.username || '',
        });
        if (parsed) {
          upsertProfilePin(parsed, true, 'created');
          added++;
        }
      }

      const prevTpl = state.createdTemplate;
      state.createdTemplate = {
        method: 'GET',
        url: fullUrl,
        body: null,
        headers: headersObj,
        resName,
        lastBookmark: hasNext ? bookmark : null,
        hasNextPage: hasNext,
        restartFromStart: !!prevTpl?.restartFromStart || (!prevTpl && hadBookmark),
        fullSweepDone: !hasNext,
      };
      state.profileTemplate = state.createdTemplate;
      console.log(`[Pinterest Archiver] Captured ${resName} added=${added} hasNext=${hasNext}`);
      updateUI();
    }
  }

  // ---- Hook native fetch & XHR on unsafeWindow (capture GET + POST body!) ----
  const origFetch = pageWin.fetch;
  if (typeof origFetch === 'function') {
    pageWin.fetch = function (...args) {
      let url = '';
      let method = 'GET';
      let body = null;
      let headersObj = {};
      try {
        const req = args[0];
        const opts = args[1] || {};
        if (typeof req === 'string') url = req;
        else if (req instanceof URL) url = req.href;
        else if (req && typeof req === 'object') {
          url = req.url || '';
          if (req.method) method = String(req.method).toUpperCase();
          headersObj = { ...extractHeadersObj(req.headers) };
        }
        if (opts.method) method = String(opts.method).toUpperCase();
        if (opts.body !== undefined) body = opts.body;
        if (opts.headers) headersObj = { ...headersObj, ...extractHeadersObj(opts.headers) };
      } catch (_) {}

      const promise = origFetch.apply(this, args);
      if (isPinterestResourceUrl(url)) {
        promise
          .then(async (resp) => {
            try {
              const txt = await resp.clone().text();
              processCapturedResource(url, headersObj, txt, { method, body });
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
      this._paMethod = String(method || 'GET').toUpperCase();
      this._paUrl = typeof url === 'string' ? url : url?.href || '';
      this._paHeaders = {};
      return origOpen.call(this, method, url, ...rest);
    };
    pageWin.XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
      try {
        const kl = String(k).toLowerCase();
        if (CAPTURE_HEADER_ALLOW.has(kl)) this._paHeaders[kl] = String(v);
      } catch (_) {}
      return origSetHeader.call(this, k, v);
    };
    pageWin.XMLHttpRequest.prototype.send = function (body, ...rest) {
      const u = this._paUrl || '';
      const m = this._paMethod || 'GET';
      if (isPinterestResourceUrl(u)) {
        this.addEventListener('load', function () {
          try {
            let txt = '';
            if (this.responseType === '' || this.responseType === 'text') txt = this.responseText;
            else if (this.responseType === 'json' && this.response) txt = JSON.stringify(this.response);
            processCapturedResource(u, this._paHeaders || {}, txt, { method: m, body });
          } catch (_) {}
        });
      }
      return origSend.call(this, body, ...rest);
    };
  }

  // ---- Pagination Replay Engine (GET + POST) ----
  function buildBookmarkedResourceUrl(tplUrl, bookmark, extraOpts = null) {
    const u = new URL(tplUrl);
    const dataObj = JSON.parse(u.searchParams.get('data') || '{}');
    if (!dataObj.options || typeof dataObj.options !== 'object') dataObj.options = {};
    if (extraOpts && typeof extraOpts === 'object') {
      Object.assign(dataObj.options, extraOpts);
    }
    if (bookmark === null) {
      delete dataObj.options.bookmarks;
    } else {
      dataObj.options.bookmarks = [bookmark];
    }
    u.searchParams.set('data', JSON.stringify(dataObj));
    u.searchParams.set('_', String(Date.now()));
    return u.toString();
  }

  function buildBookmarkedRequest(tpl, bookmark, extraOpts = null) {
    if (tpl.method === 'POST' && typeof tpl.body === 'string') {
      const sp = new URLSearchParams(tpl.body);
      const dataObj = JSON.parse(sp.get('data') || '{}');
      if (!dataObj.options || typeof dataObj.options !== 'object') dataObj.options = {};
      if (extraOpts && typeof extraOpts === 'object') {
        Object.assign(dataObj.options, extraOpts);
      }
      if (bookmark === null) {
        delete dataObj.options.bookmarks;
      } else {
        dataObj.options.bookmarks = [bookmark];
      }
      sp.set('data', JSON.stringify(dataObj));
      return { method: 'POST', url: tpl.url, body: sp.toString() };
    }
    return {
      method: 'GET',
      url: buildBookmarkedResourceUrl(tpl.url, bookmark, extraOpts),
      body: null,
    };
  }

  function makeSyntheticBoardsUrl(username) {
    const origin = typeof location !== 'undefined' ? location.origin : 'https://www.pinterest.com';
    const src = `/${encodeURIComponent(username)}/_saved/`;
    const data = {
      options: {
        privacy_filter: 'all',
        sort: 'last_pinned_to',
        field_set_key: 'profile_grid_item',
        filter_stories: false,
        username,
        page_size: 25,
        group_by: 'visibility',
        include_archived: false,
        filter_all_pins: false,
      },
      context: {},
    };
    const u = new URL('/resource/BoardsResource/get/', origin);
    u.searchParams.set('source_url', src);
    u.searchParams.set('data', JSON.stringify(data));
    return u.toString();
  }

  function makeSyntheticBoardFeedTpl(boardMeta) {
    const origin = typeof location !== 'undefined' ? location.origin : 'https://www.pinterest.com';
    const bUrl = boardMeta.url || `/${encodeURIComponent(boardMeta.owner)}/${encodeURIComponent(boardMeta.slug)}/`;
    const data = {
      options: {
        board_id: String(boardMeta.id),
        board_url: bUrl,
        currentFilter: -1,
        field_set_key: 'react_grid_pin',
        filter_section_pins: false,
        sort: 'default',
        layout: 'default',
        page_size: 25,
        redux_normalize_feed: true,
      },
      context: {},
    };
    const u = new URL('/resource/BoardFeedResource/get/', origin);
    u.searchParams.set('source_url', bUrl);
    u.searchParams.set('data', JSON.stringify(data));
    const bKey = makeBoardBucketKey(boardMeta.owner, boardMeta.slug);
    return {
      method: 'GET',
      url: u.toString(),
      body: null,
      headers: {
        ...state.lastHeaders,
        'x-pinterest-pws-handler': 'www/[username]/[slug].js',
        'x-pinterest-source-url': bUrl,
      },
      resName: 'BoardFeedResource',
      bucketKey: bKey,
      boardId: String(boardMeta.id),
      boardName: boardMeta.name,
      expectedCount: typeof boardMeta.pinCount === 'number' ? boardMeta.pinCount : null,
      includeSectionPins: true,
      lastBookmark: null,
      hasNextPage: true,
      restartFromStart: true,
      fullSweepDone: false,
    };
  }

  function makeSyntheticBoardSectionsUrl(boardId, boardUrl) {
    const origin = typeof location !== 'undefined' ? location.origin : 'https://www.pinterest.com';
    const src = boardUrl || '/';
    const data = {
      options: {
        board_id: String(boardId),
        page_size: 25,
      },
      context: {},
    };
    const u = new URL('/resource/BoardSectionsResource/get/', origin);
    u.searchParams.set('source_url', src);
    u.searchParams.set('data', JSON.stringify(data));
    return u.toString();
  }

  function makeSyntheticBoardSectionPinsTpl(boardMeta, sectionMeta) {
    const origin = typeof location !== 'undefined' ? location.origin : 'https://www.pinterest.com';
    const secUrl = sectionMeta.url || `/${encodeURIComponent(boardMeta.owner)}/${encodeURIComponent(boardMeta.slug)}/${encodeURIComponent(sectionMeta.slug)}/`;
    const data = {
      options: {
        board_id: String(boardMeta.id),
        section_id: String(sectionMeta.id),
        field_set_key: 'react_grid_pin',
        layout: 'default',
        page_size: 25,
        redux_normalize_feed: true,
      },
      context: {},
    };
    const u = new URL('/resource/BoardSectionPinsResource/get/', origin);
    u.searchParams.set('source_url', secUrl);
    u.searchParams.set('data', JSON.stringify(data));
    const pKey = makeBoardBucketKey(boardMeta.owner, boardMeta.slug);
    const sKey = sectionMeta.key || makeBoardBucketKey(boardMeta.owner, boardMeta.slug, sectionMeta.slug);
    return {
      method: 'GET',
      url: u.toString(),
      body: null,
      headers: {
        ...state.lastHeaders,
        'x-pinterest-pws-handler': 'www/[username]/[slug]/[section_slug].js',
        'x-pinterest-source-url': secUrl,
      },
      resName: 'BoardSectionPinsResource',
      bucketKey: sKey,
      parentKey: pKey,
      boardId: String(boardMeta.id),
      boardName: boardMeta.name,
      sectionId: String(sectionMeta.id),
      sectionName: sectionMeta.title,
      expectedCount: typeof sectionMeta.pinCount === 'number' ? sectionMeta.pinCount : null,
      includeSectionPins: false,
      lastBookmark: null,
      hasNextPage: true,
      restartFromStart: true,
      fullSweepDone: false,
    };
  }

  async function ensureBoardSections(boardMeta, targetCard = 'board') {
    if (!boardMeta?.owner || !boardMeta?.slug) return [];
    const bKey = makeBoardBucketKey(boardMeta.owner, boardMeta.slug);
    const existing = state.boardSectionsByBoardKey.get(bKey) || [];
    if (state.sectionsCheckedForKey.has(bKey) || !boardMeta.id || boardMeta.sectionCount === 0) {
      return existing;
    }

    const t = getT();
    const bUrl = boardMeta.url || `/${encodeURIComponent(boardMeta.owner)}/${encodeURIComponent(boardMeta.slug)}/`;
    const listTpl = {
      method: 'GET',
      url: makeSyntheticBoardSectionsUrl(boardMeta.id, bUrl),
      body: null,
      headers: {
        ...state.lastHeaders,
        'x-pinterest-pws-handler': 'www/[username]/[slug].js',
        'x-pinterest-source-url': bUrl,
      },
      resName: 'BoardSectionsResource',
    };

    const seenBm = new Set();
    let cursor = null;
    let isFirst = true;
    let page = 0;

    while (!state.stopFlag && (isFirst || cursor)) {
      page++;
      setStatus(t.fetchingSections(boardMeta.name || boardMeta.slug, page), 'info', targetCard);
      updateUI();
      let reqSpec;
      try {
        reqSpec = buildBookmarkedRequest(listTpl, isFirst ? null : cursor);
      } catch (_) {
        break;
      }
      const res = await requestWithCircuitBreaker(reqSpec, listTpl.headers, boardMeta.name || 'Sections', targetCard);
      if (!res.ok) {
        if (res.tripped) return existing;
        break;
      }
      let json;
      try {
        json = JSON.parse(res.text);
      } catch (_) {
        break;
      }
      const rr = json?.resource_response;
      learnSectionsFromItems(rr?.data, {
        id: boardMeta.id,
        owner: boardMeta.owner,
        slug: boardMeta.slug,
        name: boardMeta.name,
        url: bUrl,
      });
      isFirst = false;
      const nextBm = typeof rr?.bookmark === 'string' && rr.bookmark !== '-end-' ? rr.bookmark : null;
      if (!nextBm || seenBm.has(nextBm)) break;
      seenBm.add(nextBm);
      cursor = nextBm;
      await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
    }
    state.sectionsCheckedForKey.add(bKey);
    return state.boardSectionsByBoardKey.get(bKey) || [];
  }

  function makeSyntheticBoardlessTpl(username, userId) {
    const origin = typeof location !== 'undefined' ? location.origin : 'https://www.pinterest.com';
    const src = `/${encodeURIComponent(username)}/_saved/`;
    const data = {
      options: {
        redux_normalize_feed: true,
        userId: String(userId),
      },
      context: {},
    };
    const u = new URL('/resource/BoardlessPinsResource/get/', origin);
    u.searchParams.set('source_url', src);
    u.searchParams.set('data', JSON.stringify(data));
    return {
      method: 'GET',
      url: u.toString(),
      body: null,
      headers: {
        ...state.lastHeaders,
        'x-pinterest-pws-handler': 'www/[username]/_saved.js',
        'x-pinterest-source-url': src,
      },
      resName: 'BoardlessPinsResource',
      lastBookmark: null,
      hasNextPage: true,
      restartFromStart: true,
      fullSweepDone: false,
    };
  }

  async function requestWithCircuitBreaker(reqSpec, headers, label, targetCard) {
    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      return { ok: false, tripped: true, reason: getT().cooldownShort(remSec) };
    }

    const reqHeaders = {
      ...state.lastHeaders,
      ...headers,
      'x-requested-with': 'XMLHttpRequest',
      'x-pinterest-appstate': 'active',
      'x-pinterest-pws-handler':
        headers?.['x-pinterest-pws-handler'] ||
        state.lastHeaders['x-pinterest-pws-handler'] ||
        'www/[username]/_saved.js',
      'x-csrftoken': getCookie('csrftoken') || headers?.['x-csrftoken'] || state.lastHeaders['x-csrftoken'] || '',
      accept: 'application/json, text/javascript, */*, q=0.01',
    };
    if (reqSpec.method === 'POST') {
      reqHeaders['content-type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
    }

    let attempt = 0;
    while (!state.stopFlag) {
      const fetchOpts = {
        method: reqSpec.method || 'GET',
        credentials: 'include',
        headers: reqHeaders,
      };
      if (reqSpec.method === 'POST' && reqSpec.body !== null) {
        fetchOpts.body = reqSpec.body;
      }

      const resp = await origFetch.call(pageWin, reqSpec.url, fetchOpts);
      if (resp.status === 429 || resp.status === 401) {
        attempt++;
        const waitMs = computeBackoffMs(attempt, resp);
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

  function shouldStopIncrementalPage(page, newCount, knownCount) {
    return knownCount > 0 && newCount === 0 && (page >= 2 || knownCount >= 6);
  }

  function fetchHubKnownIds(username) {
    if (!username) return Promise.resolve(new Set());
    return mmhTransport.fetchKnownIds('pinterest', username, HUB_KNOWN_IDS_URL).then((data) => {
      if (data?.ok && Array.isArray(data.ids)) {
        return new Set(data.ids.map((x) => String(x)));
      }
      return new Set();
    });
  }

  async function replayPinsTemplate(tpl, opts) {
    const {
      targetCard,
      label,
      onItem,
      isEmpty,
      extraOptions = null,
      statusFormatter = null,
      knownIds = null,
      expectedCount = null,
    } = opts;

    const incremental = !!state.optIncremental && knownIds instanceof Set && knownIds.size > 0;
    const shouldRestart = incremental || !!tpl.restartFromStart || (!tpl.fullSweepDone && isEmpty());
    if (!shouldRestart && (!tpl.hasNextPage || !tpl.lastBookmark)) {
      return { ok: true, skippedDone: true };
    }

    const expectedLimit = typeof expectedCount === 'number' && expectedCount > 0
      ? expectedCount
      : (typeof tpl.expectedCount === 'number' && tpl.expectedCount > 0 ? tpl.expectedCount : null);
    const seenBookmarks = new Set();
    const seenInSweep = new Set();
    let cursor = shouldRestart ? null : tpl.lastBookmark;
    if (cursor) seenBookmarks.add(cursor);
    let isFirst = shouldRestart;
    let page = 0;
    let totalNew = 0;
    let consecutiveStalePages = 0;

    while (!state.stopFlag && (isFirst || cursor)) {
      page++;
      let reqSpec;
      try {
        reqSpec = buildBookmarkedRequest(tpl, isFirst ? null : cursor, extraOptions);
      } catch (_) {
        return { ok: false, reason: 'Invalid resource data payload' };
      }

      const statusMsg = statusFormatter ? statusFormatter(page) : getT().fetchingPage(label, page);
      setStatus(statusMsg, 'info', targetCard);
      updateUI();

      const res = await requestWithCircuitBreaker(reqSpec, tpl.headers, label, targetCard);
      if (!res.ok) return res;

      let json;
      try {
        json = JSON.parse(res.text);
      } catch (_) {
        return { ok: false, reason: 'Invalid JSON response' };
      }

      const rr = json?.resource_response;
      const items = Array.isArray(rr?.data) ? rr.data : [];
      let uniqueOnPage = 0;
      let newOnPage = 0;
      let knownOnPage = 0;
      for (const rawPin of items) {
        const resId = onItem(rawPin);
        if (resId) {
          if (!seenInSweep.has(resId)) {
            seenInSweep.add(resId);
            uniqueOnPage++;
          }
          if (incremental) {
            if (knownIds.has(resId)) knownOnPage++;
            else { newOnPage++; totalNew++; }
          }
        }
      }
      updateUI();

      isFirst = false;
      tpl.restartFromStart = false;

      if (incremental && shouldStopIncrementalPage(page, newOnPage, knownOnPage)) {
        return { ok: true, incrementalStopped: true, addedNew: totalNew };
      }

      if (uniqueOnPage === 0) consecutiveStalePages++;
      else consecutiveStalePages = 0;

      const nextBm = typeof rr?.bookmark === 'string' && rr.bookmark !== '-end-' ? rr.bookmark : null;
      const hitExpectedStale = expectedLimit !== null && uniqueOnPage === 0 && seenInSweep.size >= expectedLimit;
      const hitStaleLimit = consecutiveStalePages >= MAX_CONSECUTIVE_STALE_PAGES;

      if (!nextBm || items.length === 0 || seenBookmarks.has(nextBm) || hitExpectedStale || hitStaleLimit) {
        tpl.lastBookmark = null;
        tpl.hasNextPage = false;
        tpl.fullSweepDone = true;
        break;
      }

      tpl.lastBookmark = nextBm;
      tpl.hasNextPage = true;
      seenBookmarks.add(nextBm);
      cursor = nextBm;
      await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
    }
    return { ok: true };
  }

  function detectBoardHeaderExpectedCount() {
    try {
      const txt = document.body?.innerText || '';
      const mZh = txt.match(/(\d[\d,]*)\s*张\s*Pin/i);
      if (mZh) return parseInt(mZh[1].replace(/,/g, ''), 10);
      const mEn = txt.match(/\b(\d[\d,]*)\s+Pins?\b/i);
      if (mEn) return parseInt(mEn[1].replace(/,/g, ''), 10);
    } catch (_) {}
    return null;
  }

  function formatBoardDoneStatus(boardName, fetchedCount, expectedCount) {
    const t = getT();
    if (typeof expectedCount === 'number' && expectedCount > 0) {
      if (fetchedCount === expectedCount) {
        return { msg: t.bucketExact(boardName, fetchedCount), tone: 'success' };
      }
      if (fetchedCount < expectedCount) {
        return { msg: t.bucketGap(boardName, fetchedCount, expectedCount, expectedCount - fetchedCount), tone: 'warn' };
      }
    }
    return { msg: t.bucketDone(boardName, fetchedCount), tone: 'success' };
  }

  async function fetchBoardHierarchy(bm, opts = {}) {
    const {
      targetCard = 'board',
      knownIds = null,
      boardIdx = null,
      boardTotal = null,
      existingRootTpl = null,
    } = opts;
    const t = getT();
    const bKey = makeBoardBucketKey(bm.owner, bm.slug);
    const sections = await ensureBoardSections(bm, targetCard);
    const hasSections = sections.length > 0;

    let rootTpl = existingRootTpl || state.boardTemplates.get(bKey);
    if (!rootTpl && bm.id) {
      rootTpl = makeSyntheticBoardFeedTpl(bm);
      state.boardTemplates.set(bKey, rootTpl);
    }

    let lastRes = { ok: true };
    let totalAddedNew = 0;
    let anyIncrementalStopped = false;

    if (rootTpl) {
      if (hasSections && rootTpl.includeSectionPins) {
        rootTpl.includeSectionPins = false;
        rootTpl.restartFromStart = true;
      }
      const extraOpts = hasSections
        ? { filter_section_pins: true }
        : (rootTpl.includeSectionPins ? { filter_section_pins: false } : null);
      const rootLabel = boardTotal !== null
        ? bm.name
        : (rootTpl.boardName || bm.name);
      const rootStatusFmt = boardTotal !== null
        ? (page) => t.fetchingBoardOf(boardIdx + 1, boardTotal, bm.name, page)
        : null;

      const rRoot = await replayPinsTemplate(rootTpl, {
        targetCard,
        label: rootLabel,
        extraOptions: extraOpts,
        knownIds,
        expectedCount: hasSections ? null : bm.pinCount,
        statusFormatter: rootStatusFmt,
        isEmpty: () => (state.boardBuckets.get(rootTpl.bucketKey)?.items.size || 0) === 0,
        onItem: (rawPin) => {
          const parsed = parsePinObject(rawPin, {
            boardName: bm.name,
            boardId: bm.id,
            targetBoardId: bm.id,
            fallbackOwner: bm.owner || state.username || '',
          });
          if (parsed) {
            const secName = parsed.section_name || '';
            const secId = parsed.section_id || '';
            const targetKey = secName
              ? makeBoardBucketKey(bm.owner, bm.slug, secName.toLowerCase().replace(/\s+/g, '-'))
              : bKey;
            upsertBoardPin(targetKey, parsed, {
              boardId: bm.id,
              boardName: bm.name,
              sectionName: secName,
              sectionId: secId,
              parentKey: secName ? bKey : null,
              owner: bm.owner,
              slug: bm.slug,
              url: bm.url,
              pinCount: hasSections ? null : bm.pinCount,
              sectionCount: hasSections ? sections.length : bm.sectionCount,
            });
            return parsed.id;
          }
          return null;
        },
      });
      if (!rRoot.ok) return rRoot;
      if (rRoot.incrementalStopped) {
        anyIncrementalStopped = true;
        totalAddedNew += rRoot.addedNew || 0;
      }
      lastRes = rRoot;
    }

    for (let sIdx = 0; sIdx < sections.length && !state.stopFlag; sIdx++) {
      const sec = sections[sIdx];
      let sTpl = state.boardTemplates.get(sec.key);
      if (!sTpl) {
        sTpl = makeSyntheticBoardSectionPinsTpl(bm, sec);
        state.boardTemplates.set(sec.key, sTpl);
      }
      const secLabel = `${bm.name} / ${sec.title}`;
      const secStatusFmt = (page) => boardTotal !== null
        ? t.fetchingBoardOf(boardIdx + 1, boardTotal, `${secLabel} (${sIdx + 1}/${sections.length})`, page)
        : t.fetchingBoardOf(sIdx + 1, sections.length, secLabel, page);

      const rSec = await replayPinsTemplate(sTpl, {
        targetCard,
        label: secLabel,
        knownIds,
        expectedCount: sec.pinCount,
        statusFormatter: secStatusFmt,
        isEmpty: () => (state.boardBuckets.get(sec.key)?.items.size || 0) === 0,
        onItem: (rawPin) => {
          const parsed = parsePinObject(rawPin, {
            boardName: bm.name,
            boardId: bm.id,
            sectionName: sec.title,
            sectionId: sec.id,
            targetBoardId: bm.id,
            targetSectionId: sec.id,
            fallbackOwner: bm.owner || state.username || '',
          });
          if (parsed) {
            upsertBoardPin(sec.key, parsed, {
              boardId: bm.id,
              boardName: bm.name,
              sectionName: sec.title,
              sectionId: sec.id,
              parentKey: bKey,
              owner: bm.owner,
              slug: sec.slug,
              url: sec.url,
              pinCount: sec.pinCount,
            });
            return parsed.id;
          }
          return null;
        },
      });
      if (!rSec.ok) return rSec;
      if (rSec.incrementalStopped) {
        anyIncrementalStopped = true;
        totalAddedNew += rSec.addedNew || 0;
      }
      lastRes = rSec;
      if (sIdx + 1 < sections.length && !rSec.skippedDone) {
        await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
      }
    }

    return {
      ok: true,
      skippedDone: !!lastRes.skippedDone && !hasSections,
      incrementalStopped: anyIncrementalStopped,
      addedNew: totalAddedNew,
    };
  }

  async function startBoardFetch() {
    if (state.running) return;
    syncRouteState();
    const t = getT();
    const route = getRouteInfo();
    if (route.pageType !== 'board' || !route.bucketKey) {
      setStatus(t.needBoardPage, 'warn', 'board');
      updateUI();
      return;
    }
    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      setStatus(t.cooldownBeforeStart(remSec), 'warn', 'board');
      updateUI();
      return;
    }

    const parentKey = route.parentBucketKey || route.bucketKey;
    const normPath = normalizeBoardPath(route.username, route.boardSlug);
    const learned = state.boardMetaByUrl.get(normPath);
    let tpl = state.boardTemplates.get(route.bucketKey);
    const rootTpl = state.boardTemplates.get(parentKey);

    if (!tpl && !learned?.id && !rootTpl) {
      setStatus(t.hintScrollBoard(route.boardName), 'warn', 'board');
      updateUI();
      return;
    }

    const boardMeta = learned || {
      id: tpl?.boardId || rootTpl?.boardId || '',
      name: tpl?.boardName || rootTpl?.boardName || route.parentBoardName || route.boardName,
      owner: route.username,
      slug: route.boardSlug,
      url: `/${encodeURIComponent(route.username)}/${encodeURIComponent(route.boardSlug)}/`,
      pinCount: rootTpl?.expectedCount ?? state.boardBuckets.get(parentKey)?.expectedCount ?? null,
      sectionCount: state.boardBuckets.get(parentKey)?.sectionCount ?? null,
    };

    state.boardSendScope = 'current';
    state.running = true;
    state.stopFlag = false;
    updateUI();

    let knownIds = null;
    if (state.optIncremental) {
      knownIds = await fetchHubKnownIds(route.username || state.username);
      for (const id of state.restoredKnownIds) knownIds.add(id);
    }

    let res;
    if (route.sectionSlug) {
      // User is specifically viewing one child section URL
      let secTpl = tpl;
      let secMeta = null;
      if (!secTpl) {
        const secs = await ensureBoardSections(boardMeta, 'board');
        secMeta = secs.find((s) => s.slug && s.slug.toLowerCase() === route.sectionSlug.toLowerCase()) || null;
        if (secMeta) {
          secTpl = makeSyntheticBoardSectionPinsTpl(boardMeta, secMeta);
          state.boardTemplates.set(route.bucketKey, secTpl);
        }
      }
      if (!secTpl) {
        res = { ok: false, reason: t.hintScrollBoard(route.boardName) };
      } else {
        const sTitle = secTpl.sectionName || secMeta?.title || route.sectionName || slugToDisplayName(route.sectionSlug);
        const sId = secTpl.sectionId || secMeta?.id || '';
        res = await replayPinsTemplate(secTpl, {
          targetCard: 'board',
          label: `${boardMeta.name} / ${sTitle}`,
          knownIds,
          expectedCount: secTpl.expectedCount ?? secMeta?.pinCount ?? null,
          isEmpty: () => (state.boardBuckets.get(route.bucketKey)?.items.size || 0) === 0,
          onItem: (rawPin) => {
            const parsed = parsePinObject(rawPin, {
              boardName: boardMeta.name,
              boardId: boardMeta.id,
              sectionName: sTitle,
              sectionId: sId,
              targetBoardId: boardMeta.id,
              targetSectionId: sId,
              fallbackOwner: route.username || state.username || '',
            });
            if (parsed) {
              upsertBoardPin(route.bucketKey, parsed, {
                boardId: boardMeta.id,
                boardName: boardMeta.name,
                sectionName: sTitle,
                sectionId: sId,
                parentKey,
                owner: route.username,
                slug: route.sectionSlug,
                pinCount: secTpl.expectedCount ?? secMeta?.pinCount ?? null,
              });
              return parsed.id;
            }
            return null;
          },
        });
      }
    } else {
      res = await fetchBoardHierarchy(boardMeta, {
        targetCard: 'board',
        knownIds,
        existingRootTpl: rootTpl || tpl,
      });
    }

    state.running = false;
    const allCurrentIds = new Set();
    for (const b of getBoardBucketsForKey(route.bucketKey)) {
      for (const id of b.items.keys()) allCurrentIds.add(id);
    }
    const count = allCurrentIds.size;
    const curBucket = state.boardBuckets.get(route.bucketKey);
    const parentBucket = state.boardBuckets.get(parentKey);
    const expected = route.sectionSlug
      ? (curBucket?.expectedCount ?? null)
      : (curBucket?.expectedCount ?? parentBucket?.expectedCount ?? boardMeta.pinCount ?? detectBoardHeaderExpectedCount());
    if (curBucket && expected !== null && curBucket.expectedCount === null) curBucket.expectedCount = expected;

    if (state.stopFlag) setStatus(t.stopped, 'warn', 'board');
    else if (!res.ok) setStatus(`Board: ${res.reason}`, res.tripped ? 'warn' : 'error', 'board');
    else if (res.incrementalStopped) setStatus(t.bucketIncremental(route.boardName, res.addedNew || 0), 'success', 'board');
    else {
      const st = formatBoardDoneStatus(route.boardName, count, expected);
      setStatus(st.msg, st.tone, 'board');
    }
    updateUI();
  }

  async function ensureAllBoardsDiscovered() {
    const t = getT();
    let listTpl = state.boardsListTemplate;
    if (!listTpl && state.username) {
      listTpl = {
        method: 'GET',
        url: makeSyntheticBoardsUrl(state.username),
        body: null,
        headers: {
          ...state.lastHeaders,
          'x-pinterest-pws-handler': 'www/[username]/_saved.js',
          'x-pinterest-source-url': `/${encodeURIComponent(state.username)}/_saved/`,
        },
        resName: 'BoardsResource',
        lastBookmark: null,
        hasNextPage: true,
        restartFromStart: true,
        fullSweepDone: false,
      };
      state.boardsListTemplate = listTpl;
    }
    if (!listTpl) return { ok: true };

    const shouldFetchList = !!listTpl.restartFromStart || (listTpl.hasNextPage && !!listTpl.lastBookmark) || state.boardMetaByUrl.size === 0;
    if (!shouldFetchList) return { ok: true };

    const seenBm = new Set();
    let cursor = listTpl.restartFromStart || state.boardMetaByUrl.size === 0 ? null : listTpl.lastBookmark;
    let isFirst = cursor === null;
    let page = 0;

    while (!state.stopFlag && (isFirst || cursor)) {
      page++;
      setStatus(t.fetchingBoardList(page), 'info', 'profile');
      updateUI();
      const reqSpec = buildBookmarkedRequest(listTpl, isFirst ? null : cursor);
      const res = await requestWithCircuitBreaker(reqSpec, listTpl.headers, 'Boards', 'profile');
      if (!res.ok) return res;
      let json;
      try { json = JSON.parse(res.text); } catch (_) { break; }
      const rr = json?.resource_response;
      learnBoardsFromItems(rr?.data);
      updateUI();

      isFirst = false;
      listTpl.restartFromStart = false;
      const nextBm = typeof rr?.bookmark === 'string' && rr.bookmark !== '-end-' ? rr.bookmark : null;
      listTpl.lastBookmark = nextBm;
      listTpl.hasNextPage = !!nextBm;
      if (!nextBm || seenBm.has(nextBm)) {
        listTpl.fullSweepDone = true;
        break;
      }
      seenBm.add(nextBm);
      cursor = nextBm;
      await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
    }
    return { ok: true };
  }

  async function startProfileFetch() {
    if (state.running) return;
    syncRouteState();
    const t = getT();
    const route = getRouteInfo();
    if (!state.username) {
      setStatus(t.needProfilePage, 'warn', 'profile');
      updateUI();
      return;
    }
    if (!state.optUnorganized && !state.optAllBoards && !state.optCreated) {
      setStatus(t.needCheckOne, 'warn', 'profile');
      updateUI();
      return;
    }
    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      setStatus(t.cooldownBeforeStart(remSec), 'warn', 'profile');
      updateUI();
      return;
    }

    state.running = true;
    state.stopFlag = false;
    updateUI();

    let knownIds = null;
    if (state.optIncremental) {
      knownIds = await fetchHubKnownIds(state.username);
      for (const id of state.restoredKnownIds) knownIds.add(id);
    }

    const onAllPinsPage = route.subTab === '_pins' || route.subTab === 'pins';
    const doneParts = [];
    let lastErr = null;

    // 1. Discover boards first if All Boards is checked (or if we need userId for BoardlessPinsResource)
    if ((state.optAllBoards || (state.optUnorganized && !onAllPinsPage && !state.unorganizedTemplate && !state.userId)) && !state.stopFlag) {
      const listRes = await ensureAllBoardsDiscovered();
      if (!listRes.ok) lastErr = listRes;
    }

    // 2. Fetch Unorganized / All Pins
    if (state.optUnorganized && !state.stopFlag && !lastErr) {
      if (onAllPinsPage) {
        if (!state.allPinsTemplate) {
          lastErr = { ok: false, reason: t.missingProfileTpl(t.statAllPins), tone: 'warn' };
        } else {
          const r = await replayPinsTemplate(state.allPinsTemplate, {
            targetCard: 'profile',
            label: t.statAllPins,
            knownIds,
            isEmpty: () => state.allPins.size === 0,
            onItem: (rawPin) => {
              const parsed = parsePinObject(rawPin, { fallbackOwner: state.username });
              if (parsed) { upsertProfilePin(parsed, true, 'all_pins'); return parsed.id; }
              return null;
            },
          });
          if (!r.ok) lastErr = r;
          else doneParts.push(r.incrementalStopped ? `${t.statAllPins} +${r.addedNew || 0}` : `${t.statAllPins} ${state.allPins.size}`);
        }
      } else {
        let unorgTpl = state.unorganizedTemplate;
        if (!unorgTpl && state.userId) {
          unorgTpl = makeSyntheticBoardlessTpl(state.username, state.userId);
          state.unorganizedTemplate = unorgTpl;
        }
        if (!unorgTpl) {
          if (!state.optAllBoards) {
            lastErr = { ok: false, reason: t.missingProfileTpl(t.statUnorg), tone: 'warn' };
          }
        } else {
          const r = await replayPinsTemplate(unorgTpl, {
            targetCard: 'profile',
            label: t.statUnorg,
            knownIds,
            isEmpty: () => state.unorganizedPins.size === 0,
            onItem: (rawPin) => {
              const parsed = parsePinObject(rawPin, { fallbackOwner: state.username, sources: ['pin'] });
              if (parsed) { upsertProfilePin(parsed, true, 'unorganized'); return parsed.id; }
              return null;
            },
          });
          if (!r.ok) lastErr = r;
          else doneParts.push(r.incrementalStopped ? `${t.statUnorg} +${r.addedNew || 0}` : `${t.statUnorg} ${state.unorganizedPins.size}`);
        }
      }
    }

    // 3. Fetch All Discovered Boards
    if (state.optAllBoards && !state.stopFlag && !lastErr) {
      const boards = Array.from(state.boardMetaByUrl.values()).filter(
        (b) => b.id && (!state.username || b.owner.toLowerCase() === state.username.toLowerCase())
      );
      if (boards.length === 0) {
        if (!doneParts.length) {
          lastErr = { ok: false, reason: t.missingProfileTpl(t.statBoards), tone: 'warn' };
        }
      } else {
        for (let idx = 0; idx < boards.length && !state.stopFlag; idx++) {
          const bm = boards[idx];
          const r = await fetchBoardHierarchy(bm, {
            targetCard: 'profile',
            knownIds,
            boardIdx: idx,
            boardTotal: boards.length,
          });
          if (!r.ok) {
            lastErr = r;
            break;
          }
          if (idx + 1 < boards.length && !r.skippedDone) {
            await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
          }
        }
        if (!lastErr) {
          doneParts.push(`${t.statBoards} ${getNonEmptyBoardCount()} (${getTotalCachedBoardPinsCount()})`);
        }
      }
    }

    // 4. Fetch Created / Uploaded Pins
    if (state.optCreated && !state.stopFlag && !lastErr) {
      if (!state.createdTemplate) {
        lastErr = { ok: false, reason: t.missingProfileTpl(t.statCreated), tone: 'warn' };
      } else {
        const r = await replayPinsTemplate(state.createdTemplate, {
          targetCard: 'profile',
          label: t.statCreated,
          knownIds,
          isEmpty: () => state.createdPins.size === 0,
          onItem: (rawPin) => {
            const parsed = parsePinObject(rawPin, { fallbackOwner: state.username });
            if (parsed) { upsertProfilePin(parsed, true, 'created'); return parsed.id; }
            return null;
          },
        });
        if (!r.ok) lastErr = r;
        else doneParts.push(r.incrementalStopped ? `${t.statCreated} +${r.addedNew || 0}` : `${t.statCreated} ${state.createdPins.size}`);
      }
    }

    state.running = false;
    const totalReady = getProfileItemsForSend().size;
    if (state.stopFlag) setStatus(t.stopped, 'warn', 'profile');
    else if (lastErr) setStatus(lastErr.reason, lastErr.tripped || lastErr.tone === 'warn' ? 'warn' : 'error', 'profile');
    else setStatus(t.profileDone(totalReady, doneParts.join(' · ') || 'OK'), 'success', 'profile');
    updateUI();
  }

  // ---- Schema v3 Manifest Builder & Hub Transport ----
  function buildManifestPayload(cardMode = null) {
    const mode = cardMode || state.activeCard;
    const isBoard = mode === 'board';
    const itemsMap = isBoard ? getBoardItemsForSend() : getProfileItemsForSend();
    const postsArr = Array.from(itemsMap.values()).sort((a, b) => (b.taken_at || 0) - (a.taken_at || 0));
    const username = state.username || getRouteInfo().username || 'pinterest_user';

    const payload = {
      schema_version: 3,
      platform: 'pinterest',
      username,
      archive_mode: isBoard ? 'board' : 'profile',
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
    a.download = `pinterest_${username}_${mode}_manifest.json`;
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
          const norm = { ...p, id, shortcode: id };
          if (p.board_name) {
            const bKey = makeBoardBucketKey(state.username || 'user', p.board_name.replace(/\s+/g, '-'));
            upsertBoardPin(bKey, norm, { boardName: p.board_name }, true);
          } else {
            upsertProfilePin(norm, true, 'unorganized');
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
  let lastRouteKey = '';
  function applyRouteDefaultOpts(subTab) {
    if (subTab === '_created') {
      state.optUnorganized = false;
      state.optAllBoards = false;
      state.optCreated = true;
    } else if (subTab === '_pins' || subTab === 'pins') {
      state.optUnorganized = true;
      state.optAllBoards = false;
      state.optCreated = false;
    } else {
      state.optUnorganized = true;
      state.optAllBoards = true;
      state.optCreated = false;
    }
  }

  function syncRouteState() {
    const route = getRouteInfo();
    if (route.username && route.username.toLowerCase() !== (state.username || '').toLowerCase()) {
      state.username = route.username;
      state.userId = null;
      state.idbLoadedFor = null;
      state.boardBuckets.clear();
      state.allPins.clear();
      state.unorganizedPins.clear();
      state.createdPins.clear();
      state.profilePins.clear();
      state.restoredKnownIds.clear();
      state.boardMetaByUrl.clear();
      state.boardSectionsByBoardKey.clear();
      state.boardSectionById.clear();
      state.sectionsCheckedForKey.clear();
      state.boardTemplates.clear();
      state.boardsListTemplate = null;
      state.allPinsTemplate = null;
      state.unorganizedTemplate = null;
      state.createdTemplate = null;
      state.profileTemplate = null;
      state.adsFilteredCount = 0;
      state.stopFlag = true;
      state.running = false;
      state.boardStatusText = '';
      state.profileStatusText = '';
      state.userTouchedOpts = false;
      loadFromIdb(route.username);
    }
    const rKey = `${route.pageType}:${route.bucketKey || route.subTab || ''}`;
    if (rKey !== lastRouteKey) {
      if (route.pageType === 'board') {
        state.activeCard = 'board';
        state.boardSendScope = 'current';
        if (!state.running) state.boardStatusText = '';
      } else if (route.pageType === 'profile') {
        state.activeCard = 'profile';
        if (!state.userTouchedOpts) applyRouteDefaultOpts(route.subTab);
        if (!state.running) state.profileStatusText = '';
      }
      lastRouteKey = rKey;
    }
  }

  // ---- Two-Card Sliding UI ----
  let uiBox = null;
  let bodyWrap = null;
  let titleEl = null;
  let summaryPillEl = null;
  let tabBoardBtn = null;
  let tabProfileBtn = null;
  let slideArrowBtn = null;
  let statusEl = null;
  let cardTrack = null;

  let boardMetaEl = null;
  let boardGapNoteEl = null;
  let scopeCurBtn = null;
  let scopeAllBtn = null;
  let boardRunBtn = null;
  let boardHubBtn = null;

  let profCountEl = null;
  let chkUnorgEl = null;
  let lblUnorgEl = null;
  let chkBoardsEl = null;
  let lblBoardsEl = null;
  let chkCreatedEl = null;
  let lblCreatedEl = null;
  let chkIncBoardEl = null;
  let lblIncBoardEl = null;
  let wrapIncBoardEl = null;
  let chkIncProfEl = null;
  let lblIncProfEl = null;
  let wrapIncProfEl = null;
  let profRunBtn = null;
  let profHubBtn = null;

  let moreToggleBtn = null;
  let moreDrawer = null;
  let exportBtn = null;
  let importBtn = null;
  let clearBtn = null;
  let tplEl = null;
  let langBtn = null;
  let minBtn = null;
  let fileInput = null;

  function applyStatusStyle(el, tone) {
    const styles = {
      info:    { bg: 'rgba(244,63,94,0.14)',  border: 'rgba(251,113,133,0.45)', color: '#fecdd3' },
      success: { bg: 'rgba(22,163,74,0.18)',  border: 'rgba(34,197,94,0.5)',    color: '#86efac' },
      warn:    { bg: 'rgba(245,158,11,0.18)', border: 'rgba(245,158,11,0.55)',  color: '#fcd34d' },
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
      state.boardStatusText = '';
      state.profileStatusText = '';
    }
    updateUI();
  }

  function setActiveCard(card) {
    state.activeCard = card === 'profile' ? 'profile' : 'board';
    updateUI();
  }

  function makeChkItem(onChange) {
    const lbl = document.createElement('label');
    lbl.style.cssText = 'display:inline-flex;align-items:center;gap:4px;font-size:11px;color:#e2e8f0;cursor:pointer;user-select:none;background:#231b26;border:1px solid #3c2d42;padding:3px 7px;border-radius:6px;';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.style.cssText = 'margin:0;accent-color:#e11d48;cursor:pointer;';
    cb.onchange = () => {
      state.userTouchedOpts = true;
      onChange(cb.checked);
      updateUI();
    };
    const span = document.createElement('span');
    lbl.append(cb, span);
    return { lbl, cb, span };
  }

  function ensureUI() {
    if (uiBox || typeof document === 'undefined' || !document.body) return;
    uiBox = document.createElement('div');
    uiBox.id = 'pin-archiver-panel';
    if (mmhTransport.isPanelHidden()) uiBox.style.display = 'none';
    mmhTransport.onPanelVisibility((hidden) => {
      if (uiBox) uiBox.style.display = hidden ? 'none' : '';
    });
    uiBox.style.cssText = [
      'position:fixed',
      'right:16px',
      'bottom:16px',
      'z-index:999999',
      'background:rgba(20,16,22,0.96)',
      'color:#f1f5f9',
      'padding:11px 13px',
      'border-radius:12px',
      'font:12px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif',
      'box-shadow:0 8px 28px rgba(0,0,0,0.55)',
      'display:flex',
      'flex-direction:column',
      'gap:8px',
      'width:356px',
      'max-width:calc(100vw - 24px)',
      'backdrop-filter:blur(8px)',
      'border:1px solid rgba(251,113,133,0.28)',
    ].join(';');

    const headRow = document.createElement('div');
    headRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';

    const titleWrap = document.createElement('div');
    titleWrap.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;flex:1;';

    titleEl = document.createElement('span');
    titleEl.style.cssText = 'font-weight:700;font-size:13px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:130px;';

    summaryPillEl = document.createElement('span');
    summaryPillEl.style.cssText = 'font-size:11px;font-weight:600;padding:2px 7px;border-radius:999px;background:rgba(244,63,94,0.2);border:1px solid rgba(251,113,133,0.45);color:#fecdd3;white-space:nowrap;';
    titleWrap.append(titleEl, summaryPillEl);

    const headBtns = document.createElement('div');
    headBtns.style.cssText = 'display:flex;align-items:center;gap:4px;flex-shrink:0;';

    langBtn = document.createElement('button');
    langBtn.style.cssText = 'border:1px solid rgba(255,255,255,0.22);background:#28212b;color:#e5e7eb;cursor:pointer;font-size:10px;padding:2px 6px;border-radius:5px;';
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
    segWrap.style.cssText = 'display:flex;flex:1;background:#120e15;border:1px solid #35283a;border-radius:8px;padding:2px;gap:2px;';

    tabBoardBtn = document.createElement('button');
    tabBoardBtn.style.cssText = 'flex:1;border:none;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;';
    tabBoardBtn.onclick = () => setActiveCard('board');

    tabProfileBtn = document.createElement('button');
    tabProfileBtn.style.cssText = 'flex:1;border:none;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;';
    tabProfileBtn.onclick = () => setActiveCard('profile');

    segWrap.append(tabBoardBtn, tabProfileBtn);

    slideArrowBtn = document.createElement('button');
    slideArrowBtn.style.cssText = 'width:26px;height:26px;border:1px solid #35283a;border-radius:8px;background:#241c28;color:#cbd5e1;cursor:pointer;font-size:13px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;';
    slideArrowBtn.onclick = () => setActiveCard(state.activeCard === 'board' ? 'profile' : 'board');
    switcherRow.append(segWrap, slideArrowBtn);

    statusEl = document.createElement('div');
    statusEl.style.cssText = 'font-size:12px;font-weight:500;padding:7px 9px;border-radius:8px;border:1px solid rgba(251,113,133,0.45);word-break:break-word;line-height:1.4;';

    const viewport = document.createElement('div');
    viewport.style.cssText = 'overflow:hidden;width:100%;';

    cardTrack = document.createElement('div');
    cardTrack.style.cssText = 'display:flex;width:200%;transition:transform 0.24s cubic-bezier(0.22,1,0.36,1);';

    // Card 1: Current Board
    const cardBoard = document.createElement('div');
    cardBoard.style.cssText = 'width:50%;flex-shrink:0;display:flex;flex-direction:column;gap:8px;padding-right:2px;';

    boardMetaEl = document.createElement('div');
    boardMetaEl.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;font-size:11px;color:#fecdd3;';

    const scopeRow = document.createElement('div');
    scopeRow.style.cssText = 'display:flex;gap:6px;align-items:center;';

    scopeCurBtn = document.createElement('button');
    scopeCurBtn.style.cssText = 'flex:1.3;padding:5px 7px;border-radius:7px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    scopeCurBtn.onclick = () => { state.boardSendScope = 'current'; updateUI(); };

    scopeAllBtn = document.createElement('button');
    scopeAllBtn.style.cssText = 'flex:0.85;padding:5px 7px;border-radius:7px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;';
    scopeAllBtn.onclick = () => { state.boardSendScope = 'all_cached'; updateUI(); };
    scopeRow.append(scopeCurBtn, scopeAllBtn);

    const btnRowBoard = document.createElement('div');
    btnRowBoard.style.cssText = 'display:flex;gap:7px;';

    boardRunBtn = document.createElement('button');
    boardRunBtn.style.cssText = 'flex:1;padding:7px 10px;border:none;border-radius:8px;background:#e11d48;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    boardRunBtn.onclick = () => {
      if (state.running) {
        state.stopFlag = true;
        setStatus(getT().stopping, 'warn', 'board');
        updateUI();
      } else {
        startBoardFetch();
      }
    };

    boardHubBtn = document.createElement('button');
    boardHubBtn.style.cssText = 'flex:1.15;padding:7px 10px;border:none;border-radius:8px;background:#7c3aed;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    boardHubBtn.onclick = () => sendToHub('board');
    const boardOptRow = document.createElement('div');
    boardOptRow.style.cssText = 'display:flex;align-items:center;gap:6px;';
    const cIncB = makeChkItem((v) => { state.optIncremental = v; });
    chkIncBoardEl = cIncB.cb; lblIncBoardEl = cIncB.span; wrapIncBoardEl = cIncB.lbl;
    boardOptRow.append(cIncB.lbl);

    boardGapNoteEl = document.createElement('div');
    boardGapNoteEl.style.cssText = 'display:none;font-size:10.5px;color:#cbd5e1;line-height:1.4;padding:5px 7px;border-radius:6px;background:rgba(148,163,184,0.12);border:1px solid rgba(148,163,184,0.28);';

    btnRowBoard.append(boardRunBtn, boardHubBtn);
    cardBoard.append(boardMetaEl, scopeRow, boardOptRow, btnRowBoard, boardGapNoteEl);

    // Card 2: Profile (Unorganized / All Pins + All Boards + Created)
    const cardProfile = document.createElement('div');
    cardProfile.style.cssText = 'width:50%;flex-shrink:0;display:flex;flex-direction:column;gap:7px;padding-left:2px;';

    profCountEl = document.createElement('div');
    profCountEl.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;font-size:11px;color:#cbd5e1;';

    const chkRow = document.createElement('div');
    chkRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;';
    const c1 = makeChkItem((v) => { state.optUnorganized = v; });
    const c2 = makeChkItem((v) => { state.optAllBoards = v; });
    const c3 = makeChkItem((v) => { state.optCreated = v; });
    const c4 = makeChkItem((v) => { state.optIncremental = v; });
    chkUnorgEl = c1.cb; lblUnorgEl = c1.span;
    chkBoardsEl = c2.cb; lblBoardsEl = c2.span;
    chkCreatedEl = c3.cb; lblCreatedEl = c3.span;
    chkIncProfEl = c4.cb; lblIncProfEl = c4.span; wrapIncProfEl = c4.lbl;
    chkRow.append(c1.lbl, c2.lbl, c3.lbl, c4.lbl);

    const btnRowProf = document.createElement('div');
    btnRowProf.style.cssText = 'display:flex;gap:7px;';

    profRunBtn = document.createElement('button');
    profRunBtn.style.cssText = 'flex:1;padding:7px 10px;border:none;border-radius:8px;background:#e11d48;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    profRunBtn.onclick = () => {
      if (state.running) {
        state.stopFlag = true;
        setStatus(getT().stopping, 'warn', 'profile');
        updateUI();
      } else {
        startProfileFetch();
      }
    };

    profHubBtn = document.createElement('button');
    profHubBtn.style.cssText = 'flex:1.15;padding:7px 10px;border:none;border-radius:8px;background:#7c3aed;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    profHubBtn.onclick = () => sendToHub('profile');
    btnRowProf.append(profRunBtn, profHubBtn);
    cardProfile.append(profCountEl, chkRow, btnRowProf);

    cardTrack.append(cardBoard, cardProfile);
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
      if (state.activeCard === 'board') {
        const route = getRouteInfo();
        if (route.pageType === 'board' && route.bucketKey) {
          const bName = state.boardBuckets.get(route.bucketKey)?.name || route.boardName;
          state.boardBuckets.delete(route.bucketKey);
          const tpl = state.boardTemplates.get(route.bucketKey);
          if (tpl) {
            tpl.lastBookmark = null;
            tpl.hasNextPage = true;
            tpl.restartFromStart = true;
            tpl.fullSweepDone = false;
          }
          scheduleSave();
          setStatus(getT().boardClearedOne(bName), 'info', 'board');
        } else {
          state.boardBuckets.clear();
          state.boardTemplates.clear();
          scheduleSave();
          setStatus(getT().boardClearedAll, 'info', 'board');
        }
      } else {
        state.allPins.clear();
        state.unorganizedPins.clear();
        state.createdPins.clear();
        state.profilePins.clear();
        if (state.optAllBoards) {
          state.boardBuckets.clear();
          state.boardTemplates.clear();
        }
        for (const tpl of [state.allPinsTemplate, state.unorganizedTemplate, state.createdTemplate, state.boardsListTemplate]) {
          if (tpl) {
            tpl.lastBookmark = null;
            tpl.hasNextPage = true;
            tpl.restartFromStart = true;
            tpl.fullSweepDone = false;
          }
        }
        if (getTotalCachedBoardPinsCount() === 0 && state.username) {
          await idbDelete(`user:${state.username.toLowerCase()}`);
        } else {
          scheduleSave();
        }
        setStatus(getT().profileCleared, 'info', 'profile');
      }
      updateUI();
    };
    btnRow2.append(exportBtn, importBtn, clearBtn);

    tplEl = document.createElement('div');
    tplEl.style.cssText = 'font-size:10px;color:#64748b;font-family:ui-monospace,SFMono-Regular,monospace;word-break:break-word;';

    moreDrawer.append(btnRow2, tplEl);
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

    const shouldShow = route.pageType === 'board' || route.pageType === 'profile' || state.running;
    uiBox.style.display = shouldShow ? 'flex' : 'none';
    if (!shouldShow) return;

    const isProfileCard = state.activeCard === 'profile';
    cardTrack.style.transform = isProfileCard ? 'translateX(-50%)' : 'translateX(0%)';

    const totalBoardsPins = getTotalCachedBoardPinsCount();
    const profileReadyMap = getProfileItemsForSend();
    tabBoardBtn.textContent = totalBoardsPins > 0 ? `${t.tabCardBoard} (${totalBoardsPins})` : t.tabCardBoard;
    tabProfileBtn.textContent = profileReadyMap.size > 0 ? `${t.tabCardProfile} (${profileReadyMap.size})` : t.tabCardProfile;
    tabBoardBtn.style.background = !isProfileCard ? '#e11d48' : 'transparent';
    tabBoardBtn.style.color = !isProfileCard ? '#fff' : '#94a3b8';
    tabProfileBtn.style.background = isProfileCard ? '#e11d48' : 'transparent';
    tabProfileBtn.style.color = isProfileCard ? '#fff' : '#94a3b8';

    slideArrowBtn.textContent = isProfileCard ? '‹' : '›';
    slideArrowBtn.title = isProfileCard ? t.slideToBoardTitle : t.slideToProfileTitle;

    titleEl.textContent = `📌 @${state.username || route.username || '—'}`;

    const boardItemsSend = getBoardItemsForSend();
    const activeMap = isProfileCard ? profileReadyMap : boardItemsSend;
    let mediaCount = 0;
    for (const p of activeMap.values()) mediaCount += (p.media || []).length;
    summaryPillEl.textContent = t.summaryPill(activeMap.size, mediaCount);

    // Card 1: Board metadata & scope
    const onBoard = route.pageType === 'board' && !!route.bucketKey;
    const curBoardItems = onBoard ? getBoardItemsForSend('current') : new Map();
    const curBucket = onBoard ? state.boardBuckets.get(route.bucketKey) : null;
    const nonEmptyBoards = getNonEmptyBoardCount();
    const bPills = [];
    if (onBoard) {
      const expStr = curBucket?.expectedCount ? `/${curBucket.expectedCount}` : '';
      bPills.push(`📁 ${route.boardName} (${curBoardItems.size}${expStr})`);
    } else {
      bPills.push(t.boardBadgeOutside);
    }
    if (totalBoardsPins > curBoardItems.size) {
      bPills.push(`${t.boardsCachedPill(nonEmptyBoards)} · ${totalBoardsPins}`);
    }
    boardMetaEl.innerHTML = '';
    for (const txt of bPills) {
      const sp = document.createElement('span');
      sp.style.cssText = 'background:#2a1922;border:1px solid #52293d;padding:2px 7px;border-radius:6px;';
      sp.textContent = txt;
      boardMetaEl.appendChild(sp);
    }

    const showScope = onBoard && nonEmptyBoards > 1 && totalBoardsPins > curBoardItems.size;
    if (showScope) {
      scopeCurBtn.style.display = 'block';
      scopeAllBtn.style.display = 'block';
      scopeCurBtn.textContent = t.scopeCurrent(route.boardName, curBoardItems.size);
      const curOn = state.boardSendScope === 'current';
      scopeCurBtn.style.background = curOn ? 'rgba(225,29,72,0.28)' : '#1e1922';
      scopeCurBtn.style.border = `1px solid ${curOn ? '#f43f5e' : '#35283a'}`;
      scopeCurBtn.style.color = curOn ? '#ffe4e6' : '#94a3b8';

      scopeAllBtn.textContent = t.scopeAllCached(totalBoardsPins);
      const allOn = state.boardSendScope === 'all_cached';
      scopeAllBtn.style.background = allOn ? 'rgba(225,29,72,0.28)' : '#1e1922';
      scopeAllBtn.style.border = `1px solid ${allOn ? '#f43f5e' : '#35283a'}`;
      scopeAllBtn.style.color = allOn ? '#ffe4e6' : '#94a3b8';
    } else {
      scopeCurBtn.style.display = 'none';
      scopeAllBtn.style.display = 'none';
    }

    // Card 2: Profile stats & checkboxes
    const knownBoardsCount = state.boardMetaByUrl.size;
    const pPills = [];
    if (state.allPins.size > 0) pPills.push(`${t.statAllPins} ${state.allPins.size}`);
    pPills.push(`${t.statUnorg} ${state.unorganizedPins.size}`);
    pPills.push(`${t.statBoards} ${totalBoardsPins}${knownBoardsCount > 0 ? ` (${knownBoardsCount})` : ''}`);
    if (state.createdPins.size > 0 || state.optCreated) pPills.push(`${t.statCreated} ${state.createdPins.size}`);
    if (state.adsFilteredCount > 0) pPills.push(t.statAdsFiltered(state.adsFilteredCount));

    profCountEl.innerHTML = '';
    for (const txt of pPills) {
      const sp = document.createElement('span');
      sp.style.cssText = 'background:#231b26;border:1px solid #3c2d42;padding:2px 7px;border-radius:6px;';
      sp.textContent = txt;
      profCountEl.appendChild(sp);
    }

    chkUnorgEl.checked = state.optUnorganized;
    chkBoardsEl.checked = state.optAllBoards;
    chkCreatedEl.checked = state.optCreated;
    chkIncBoardEl.checked = state.optIncremental;
    chkIncProfEl.checked = state.optIncremental;
    lblUnorgEl.textContent = t.chkAllOrUnorg;
    lblBoardsEl.textContent = knownBoardsCount > 0 ? `${t.chkAllBoards} (${knownBoardsCount})` : t.chkAllBoards;
    lblCreatedEl.textContent = t.chkCreated;
    lblIncBoardEl.textContent = t.chkIncremental;
    wrapIncBoardEl.title = t.chkIncrementalTitle;
    lblIncProfEl.textContent = t.chkIncremental;
    wrapIncProfEl.title = t.chkIncrementalTitle;

    const fmtTpl = (tpl) => (!tpl ? '-' : tpl.restartFromStart ? '⟳' : tpl.hasNextPage ? '✓' : t.tplDone);
    const curBoardTpl = route.bucketKey ? state.boardTemplates.get(route.bucketKey) : null;
    tplEl.textContent = t.tplLine(
      fmtTpl(curBoardTpl),
      fmtTpl(state.unorganizedTemplate),
      fmtTpl(state.allPinsTemplate),
      fmtTpl(state.createdTemplate),
      knownBoardsCount,
      state.seenCount,
      state.adsFilteredCount
    );

    if (boardGapNoteEl) {
      const matchedBuckets = route.bucketKey ? getBoardBucketsForKey(route.bucketKey) : [];
      const curBucket = route.bucketKey ? state.boardBuckets.get(route.bucketKey) : null;
      const parentBucket = route.parentBucketKey ? state.boardBuckets.get(route.parentBucketKey) : null;
      const normPath = route.username && route.boardSlug ? normalizeBoardPath(route.username, route.boardSlug) : '';
      const learnedMeta = normPath ? state.boardMetaByUrl.get(normPath) : null;
      const curExpected = route.sectionSlug
        ? (curBucket?.expectedCount ?? null)
        : (curBucket?.expectedCount ?? parentBucket?.expectedCount ?? learnedMeta?.pinCount ?? null);
      const curGot = curBoardItems.size;
      const boardDone = !!curBoardTpl && !curBoardTpl.hasNextPage && !state.running;
      if (onBoard && boardDone && typeof curExpected === 'number' && curExpected > 0 && curGot !== curExpected) {
        const diff = Math.abs(curExpected - curGot);
        boardGapNoteEl.textContent = `ℹ ${t.bucketGap(curBucket?.name || route.boardName, curGot, curExpected, diff)}`;
        boardGapNoteEl.style.display = 'block';
      } else {
        boardGapNoteEl.style.display = 'none';
      }
    }

    langBtn.textContent = state.lang === 'zh' ? 'EN' : '中文';
    langBtn.title = t.toggleLangTitle;
    minBtn.title = t.collapseTitle;
    boardHubBtn.textContent = t.btnSendHub;
    profHubBtn.textContent = t.btnSendHub;
    moreToggleBtn.textContent = state.showMore ? t.moreOpen : t.moreClosed;
    exportBtn.textContent = t.btnExport;
    importBtn.textContent = t.btnImport;
    clearBtn.textContent = t.btnClear;

    const remSec = getRemainingCooldownSec();
    if (!state.running && remSec > 0) {
      statusEl.textContent = t.cooldownMsg(remSec);
      applyStatusStyle(statusEl, 'warn');
    } else if (!isProfileCard) {
      if (state.boardStatusText) {
        statusEl.textContent = state.boardStatusText;
        applyStatusStyle(statusEl, state.boardStatusTone || 'info');
      } else if (onBoard) {
        statusEl.textContent = curBoardTpl ? t.readyBoard(route.boardName) : t.hintScrollBoard(route.boardName);
        applyStatusStyle(statusEl, 'info');
      } else {
        statusEl.textContent = t.needBoardPage;
        applyStatusStyle(statusEl, 'warn');
      }
    } else {
      if (state.profileStatusText) {
        statusEl.textContent = state.profileStatusText;
        applyStatusStyle(statusEl, state.profileStatusTone || 'info');
      } else if (route.subTab === '_pins' || route.subTab === 'pins') {
        statusEl.textContent = state.allPinsTemplate ? t.readyProfile : t.hintProfilePins;
        applyStatusStyle(statusEl, 'info');
      } else if (route.subTab === '_created') {
        statusEl.textContent = state.createdTemplate ? t.readyProfile : t.hintProfileCreated;
        applyStatusStyle(statusEl, 'info');
      } else {
        statusEl.textContent = (state.boardsListTemplate || state.unorganizedTemplate) ? t.hintProfileSaved : t.readyProfile;
        applyStatusStyle(statusEl, 'info');
      }
    }

    const styleFetchBtn = (btn, idleLabel) => {
      if (state.running) {
        btn.textContent = t.btnStop;
        btn.style.background = '#991b1b';
        btn.disabled = false;
      } else if (remSec > 0) {
        btn.textContent = t.cooldownBtn(remSec);
        btn.style.background = '#52525b';
        btn.disabled = true;
      } else {
        btn.textContent = idleLabel;
        btn.style.background = '#e11d48';
        btn.disabled = false;
      }
    };
    styleFetchBtn(boardRunBtn, t.btnFetchBoard);
    styleFetchBtn(profRunBtn, t.btnFetchProfile);
    if (!state.running && remSec === 0) {
      boardRunBtn.disabled = !onBoard;
      boardRunBtn.style.opacity = onBoard ? '1' : '0.45';
      boardRunBtn.style.cursor = onBoard ? 'pointer' : 'not-allowed';
    }
  }

  // Test hook (zero side effects in normal browsers)
  if (typeof globalThis !== 'undefined' && typeof globalThis.__PIN_ARCHIVER_EXPOSE__ === 'function') {
    globalThis.__PIN_ARCHIVER_EXPOSE__({
      I18N,
      state,
      parsePinterestRoute,
      upgradeImageUrlToOriginal,
      isPromotedPin,
      parsePinObject,
      processCapturedResource,
      learnBoardsFromItems,
      learnSectionsFromItems,
      getBoardBucketsForKey,
      replayPinsTemplate,
      startBoardFetch,
      startProfileFetch,
      buildBookmarkedResourceUrl,
      buildBookmarkedRequest,
      buildManifestPayload,
      getBoardItemsForSend,
      getProfileItemsForSend,
      formatBoardDoneStatus,
      computeBackoffMs,
      upsertBoardPin,
      upsertProfilePin,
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
