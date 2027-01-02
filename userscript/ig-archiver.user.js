// ==UserScript==
// @name         Instagram Profile Manifest Archiver
// @namespace    local.ig.archiver
// @version      2.13.1
// @description  Two-card UI (Profile / Personal Saves) + direct Saved Collection API + IndexedDB + 429 protection + Local Control Hub bridge + bilingual EN/ZH (schema v2)
// @match        https://www.instagram.com/*
// @downloadURL  https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/ig-archiver.user.js
// @updateURL    https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/ig-archiver.user.js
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
  const __MMH_PLATFORM__ = 'instagram';
  if (
    typeof document !== 'undefined' &&
    typeof globalThis.__IG_ARCHIVER_EXPOSE__ !== 'function' &&
    pageWin.__MMH_LOADED_INSTAGRAM__
  ) {
    return;
  }
  if (typeof document !== 'undefined' && typeof globalThis.__IG_ARCHIVER_EXPOSE__ !== 'function') {
    pageWin.__MMH_LOADED_INSTAGRAM__ = __MMH_RUNTIME__;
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
  const PAGE_DELAY_MIN = 550;
  const PAGE_DELAY_MAX = 1200;
  const DETAIL_DELAY_MIN = 2500;
  const DETAIL_DELAY_MAX = 4500;
  const MAX_LIST_RETRIES = 2;

  const IG_EPOCH_MS = 1314220021721n;
  const COOLDOWN_KEY = 'ig_archiver_cooldown_until_v24';
  const LANG_KEY = 'ig_archiver_lang_v1';
  const IDB_NAME = 'ig_archiver_db';
  const IDB_STORE = 'manifests';
  const BUCKETS = ['posts', 'reels', 'tagged', 'stories'];

  const I18N = {
    zh: {
      toggleLangTitle: '切换为英文 (Switch to English)',
      collapseTitle: '折叠/展开',
      ready: '就绪：先点「1. 抓取主页」，再点「2. 发送到总控台」',
      restored: (n) => `已从本地恢复 ${n} 条历史记录`,
      restoredWithTs: (n, b) => `已恢复 ${n} 条（顺手推算补齐 ${b} 个时间戳）`,
      imported: (n) => `已导入并合并 ${n} 条记录`,
      importedWithTs: (n, b) => `已导入 ${n} 条（推算补齐 ${b} 个时间戳）`,
      importFailed: (msg) => `导入失败: ${msg}`,
      importConfirmUser: (from, cur) => `导入文件的账号是 @${from}，当前页面是 @${cur}，确认继续合并？`,
      importNoPosts: 'JSON 缺少 posts 数组',
      cleared: '已清空当前账号记录并重置抓取进度（可直接重新点「1. 抓取内容」）',
      stopping: '正在停止...',
      stopped: '已手动停止（进度已保存）',
      needOne: '请至少勾选一项',
      nothingToFetch: '无可拉取项',
      noEmbedTodo: '无可补Embed条目',
      cooldownMsg: (s) => `全局限流冷却中，剩余 ${s}s（可随时导出已抓数据）`,
      cooldownBtn: (s) => `冷却 ${s}s`,
      cooldownBeforeStart: (s) => `限流冷却中，剩余 ${s}s 后可继续`,
      cooldownShort: (s) => `全局冷却中，剩余 ${s}s`,
      tripped: (code, s) => `触发熔断(HTTP ${code})，暂停 ${s}s`,
      backoff: (label, code, s, a, max) => `${label} 限流(${code})，退避 ${s}s (${a}/${max})`,
      fetchingPage: (b, p) => `拉取 ${b} 第 ${p} 页...`,
      embedProgress: (i, t, c) => `Embed提取 ${i}/${t} (${c})...`,
      missingTpl: (b) => `未捕获 ${b} 模板`,
      varsErr: 'variables 解析失败',
      gqlErr: (msg) => `GQL报错: ${msg}`,
      gqlTripped: (msg) => `触发熔断: ${msg}`,
      noConn: (b) => `${b} 响应未找到列表连接`,
      bucketDone: (b) => `${b}完成`,
      bucketAll: (b) => `${b}已全`,
      bucketIncremental: (b, n) => `${b}增量+${n}(遇旧已停)`,
      optIncremental: '增量抓新增',
      optIncrementalTitle: '只抓新增内容：向本地总控台/缓存比对已有 ID，遇到连续旧内容自动停止翻页（默认关闭）',
      waitingTab: (list) => `待切页:${list}`,
      embedSummary: (f, t, m, r) => `Embed:${f}/${t}${m > 0 ? `,无直链:${m}` : ''}(剩${r})`,
      exported: (n) => `已导出 ${n} 条记录`,
      exportedMissing: (miss, unavail) => `已导出（缺MP4:${miss}，含仅yt-dlp:${unavail}）`,
      titleMeta: (user, uniq, media, extra) => `@${user} | 去重:${uniq} 媒体:${media}${extra}`,
      pendingEmbed: (n) => `待补:${n}`,
      onlyYtdlp: (n) => `仅ytdlp:${n}`,
      tplLine: (tp, tr, tt, tsv, seen, uid) => `模板: P[${tp}] R[${tr}] T[${tt}] Sv[${tsv}] | 拦截:${seen} UID:${uid}`,
      tplDone: '完',
      uidPending: '待解析',
      embedLabel: 'Embed补MP4',
      batchLabel: '批:',
      batchTitle: '0 = 全部跑完；>0 = 每次只跑 N 条（自动跳过已处理）',
      btnRun: '一键直拉',
      btnStop: '停止',
      btnExport: '导出 JSON',
      btnImport: '导入 JSON',
      btnClear: '清空当前',
      btnSendHub: '2. 发送到总控台',
      btnRunStep: '1. 抓取内容',
      sendingHub: '正在发送到本地总控台...',
      sentHub: (n) => `已发送 ${n} 帖到总控台，请在弹出的网页中勾选下载`,
      hubOffline: '未检测到本地总控台：请先双击运行 start.bat（或在下方导出 JSON）',
      summaryPill: (posts, media) => `已抓 ${posts} 帖 · ${media} 文件`,
      statPosts: '帖子',
      statReels: '视频',
      statTagged: '被标记',
      statSaved: '收藏',
      statStories: '快拍',
      moreClosed: '▸ 更多选项 / 离线导入导出 / 调试信息',
      moreOpen: '▾ 收起更多选项',
      hintScroll: '提示：在主页轻滑一下（或切到 Reels 标签）后点「1. 抓取主页」',
      nothingToSend: '当前卡片没有可发送/导出的内容，请先抓取',
      tabCardProfile: '主页内容',
      tabCardSaved: '个人收藏',
      slideToSavedTitle: '切换到「个人收藏」卡片',
      slideToProfileTitle: '切换到「主页内容」卡片',
      btnFetchProfile: '1. 抓取主页',
      btnFetchSaved: '1. 抓取收藏',
      savedReadyCol: (name) => `已进入收藏夹「${name}」，点「1. 抓取收藏」开始抓取`,
      savedReadyAllPosts: '当前为「所有已保存帖子」（混合列表，不按收藏夹分目录）；点「1. 抓取收藏」即可',
      savedNeedOpenFolder: '请先在页面点进一个具体收藏夹（或「所有帖子」），再点抓取',
      savedScopeCurrent: (name, n) => `仅发当前: ${name} (${n})`,
      savedScopeAllCached: (n) => `发全部已抓 (${n})`,
      savedBadgeOverview: '📂 收藏夹总览页（请点进单个文件夹）',
      savedBadgeAllPosts: '📋 所有已保存帖子（无文件夹分组）',
      savedSummaryPill: (posts, media) => `待发 ${posts} 帖 · ${media} 文件`,
      savedColsPill: (n) => `已缓存 ${n} 个收藏夹`,
      savedCleared: '已清空本地所有收藏缓存（不影响主页缓存）',
      savedClearedCol: (name) => `已清空收藏夹「${name}」缓存（不影响其他文件夹和主页）`,
      profileCleared: '已清空主页记录并重置进度（收藏记录不受影响）',
      savedDone: (name, n) => `收藏夹「${name}」抓取完成（本夹 ${n} 帖）`,
      savedEmpty: '未获取到收藏帖子（请确认已进入具体收藏夹并保持登录）',
      savedNoCol: '请先点进一个具体收藏夹或「所有帖子」页面再抓取',
      gapTitle: (got, exp, diff) => `ℹ 已翻到最后一页：共 ${got} / 主页标示 ${exp}（差 ${diff} 帖，点此看说明）`,
      gapTitleOpen: (got, exp, diff) => `▾ 为什么抓到 ${got} 帖，比主页标示的 ${exp} 帖少 ${diff} 帖？`,
      gapTitleMismatch: (got, postsCnt, exp, reelsCnt) =>
        `ℹ 数量说明：合并 ${got} 帖（主网格 ${postsCnt}/${exp}，视频 ${reelsCnt}，点此看原因）`,
      gapTitleMismatchOpen: (got, postsCnt, exp, reelsCnt) =>
        `▾ 为什么主网格 ${postsCnt}/${exp}、但合并共 ${got} 帖（含视频 ${reelsCnt}）？`,
      gapReasonReelsOverlap:
        '• Reels 独立展示：创作者常把部分 Reel 移出主页 Posts 网格（仅在 Reels 页显示），因此「Posts 网格数」与「主页标示总数」以及「Posts + Reels 去重总数」常常不完全一致。',
      gapReasonReels: '• 尚未抓取 Reels：部分创作者会把 Reel 移出主页网格（只在 Reels 页展示），但主页总数仍会计入。建议勾选「视频」并切到 Reels 页补抓。',
      gapReasonIg: '• Instagram 官方计数偏差：主页数字常包含订阅者专属贴、试播 Reel、地区/音乐版权受限内容，或删帖/归档后未扣减的官方缓存计数。',
      gapReasonFooter: '• 已完整获取：当前已是 Instagram 返回的最后一页（在网页中手动滑到底也只能看到这么多）。',
    },
    en: {
      toggleLangTitle: 'Switch to Chinese (切换中文)',
      collapseTitle: 'Collapse / Expand',
      ready: 'Ready: click "1. Fetch Profile", then "2. Send to Hub"',
      restored: (n) => `Restored ${n} cached items from IndexedDB`,
      restoredWithTs: (n, b) => `Restored ${n} items (estimated ${b} timestamps)`,
      imported: (n) => `Imported & merged ${n} items`,
      importedWithTs: (n, b) => `Imported ${n} items (estimated ${b} timestamps)`,
      importFailed: (msg) => `Import failed: ${msg}`,
      importConfirmUser: (from, cur) => `Manifest belongs to @${from}, current page is @${cur}. Merge anyway?`,
      importNoPosts: 'JSON is missing a posts array',
      cleared: 'Cleared profile data & reset cursors (ready to fetch from page 1)',
      stopping: 'Stopping...',
      stopped: 'Stopped manually (progress saved)',
      needOne: 'Select at least one option',
      nothingToFetch: 'Nothing to fetch',
      noEmbedTodo: 'No pending Embed items',
      cooldownMsg: (s) => `Global 429 cooldown: ${s}s left (you can still export)`,
      cooldownBtn: (s) => `Wait ${s}s`,
      cooldownBeforeStart: (s) => `In cooldown, retry in ${s}s`,
      cooldownShort: (s) => `Global cooldown (${s}s left)`,
      tripped: (code, s) => `Circuit tripped (HTTP ${code}), pausing ${s}s`,
      backoff: (label, code, s, a, max) => `${label} rate-limited (${code}), backing off ${s}s (${a}/${max})`,
      fetchingPage: (b, p) => `Fetching ${b} page ${p}...`,
      embedProgress: (i, t, c) => `Embed ${i}/${t} (${c})...`,
      missingTpl: (b) => `No ${b} template captured`,
      varsErr: 'Failed to parse variables',
      gqlErr: (msg) => `GQL error: ${msg}`,
      gqlTripped: (msg) => `Circuit tripped: ${msg}`,
      noConn: (b) => `No feed connection found for ${b}`,
      bucketDone: (b) => `${b} done`,
      bucketAll: (b) => `${b} complete`,
      bucketIncremental: (b, n) => `${b} +${n} new (stopped at known)`,
      optIncremental: 'New only',
      optIncrementalTitle: 'Incremental mode: compare against local folder & cache IDs and stop once already-archived items are reached (default OFF)',
      waitingTab: (list) => `Open tab: ${list}`,
      embedSummary: (f, t, m, r) => `Embed:${f}/${t}${m > 0 ? `,no-url:${m}` : ''}(left ${r})`,
      exported: (n) => `Exported ${n} items`,
      exportedMissing: (miss, unavail) => `Exported (missing MP4:${miss}, yt-dlp only:${unavail})`,
      titleMeta: (user, uniq, media, extra) => `@${user} | Unique:${uniq} Media:${media}${extra}`,
      pendingEmbed: (n) => `Pending:${n}`,
      onlyYtdlp: (n) => `yt-dlp:${n}`,
      tplLine: (tp, tr, tt, tsv, seen, uid) => `Tpl: P[${tp}] R[${tr}] T[${tt}] Sv[${tsv}] | Hooked:${seen} UID:${uid}`,
      tplDone: 'done',
      uidPending: 'pending',
      embedLabel: 'Embed MP4',
      batchLabel: 'Batch:',
      batchTitle: '0 = run all; >0 = fetch N items per click (auto-skips done items)',
      btnRun: 'Fetch All',
      btnStop: 'Stop',
      btnExport: 'Export JSON',
      btnImport: 'Import JSON',
      btnClear: 'Clear',
      btnSendHub: '2. Send to Hub',
      btnRunStep: '1. Fetch Posts',
      sendingHub: 'Sending to Local Control Hub...',
      sentHub: (n) => `Sent ${n} posts to Hub — pick & download in the Hub tab`,
      hubOffline: 'Local Hub not running — run start.bat / start.sh first (or Export JSON below)',
      summaryPill: (posts, media) => `${posts} posts · ${media} files`,
      statPosts: 'Posts',
      statReels: 'Reels',
      statTagged: 'Tagged',
      statSaved: 'Saved',
      statStories: 'Stories',
      moreClosed: '▸ More options / Offline JSON / Debug info',
      moreOpen: '▾ Hide more options',
      hintScroll: 'Tip: scroll slightly on profile (or open Reels tab), then click "1. Fetch Profile"',
      nothingToSend: 'No items in this card yet — fetch content first',
      tabCardProfile: 'Profile',
      tabCardSaved: 'Saves',
      slideToSavedTitle: 'Switch to Personal Saves card',
      slideToProfileTitle: 'Switch to Profile card',
      btnFetchProfile: '1. Fetch Profile',
      btnFetchSaved: '1. Fetch Saves',
      savedReadyCol: (name) => `Inside collection "${name}" — click "1. Fetch Saves"`,
      savedReadyAllPosts: 'Inside "All Posts" (flat feed without folder names) — click "1. Fetch Saves"',
      savedNeedOpenFolder: 'Open a specific collection (or "All Posts") on Instagram first to fetch',
      savedScopeCurrent: (name, n) => `Current only: ${name} (${n})`,
      savedScopeAllCached: (n) => `All cached (${n})`,
      savedBadgeOverview: '📂 Collections overview — open a folder first',
      savedBadgeAllPosts: '📋 All Posts (flat timeline, no folder split)',
      savedSummaryPill: (posts, media) => `${posts} ready · ${media} files`,
      savedColsPill: (n) => `${n} cached folders`,
      savedCleared: 'Cleared all Saved caches (Profile untouched)',
      savedClearedCol: (name) => `Cleared collection "${name}" cache (other folders & Profile untouched)`,
      profileCleared: 'Cleared Profile items & cursors (Saves untouched)',
      savedDone: (name, n) => `Collection "${name}" done (${n} posts in folder)`,
      savedEmpty: 'No saved posts returned (open a collection while logged in)',
      savedNoCol: 'Please open a specific collection or "All Posts" first',
      gapTitle: (got, exp, diff) => `ℹ Reached the last page: ${got} / ${exp} shown (${diff} gap — why?)`,
      gapTitleOpen: (got, exp, diff) => `▾ Why ${got} fetched vs. ${exp} on profile (${diff} gap)?`,
      gapTitleMismatch: (got, postsCnt, exp, reelsCnt) =>
        `ℹ Count note: ${got} total (Posts ${postsCnt}/${exp}, Reels ${reelsCnt} — why?)`,
      gapTitleMismatchOpen: (got, postsCnt, exp, reelsCnt) =>
        `▾ Why Posts ${postsCnt}/${exp} while total is ${got} (with ${reelsCnt} Reels)?`,
      gapReasonReelsOverlap:
        '• Reels outside main grid: creators often remove Reels from the main Posts grid (Reels tab only), so Posts grid count, profile header count, and merged Posts+Reels total frequently differ.',
      gapReasonReels: '• Reels not fetched yet: creators often hide Reels from the main grid (Reels tab only), while Instagram still counts them in the header total. Check "Reels", open the Reels tab, and fetch again.',
      gapReasonIg: '• Instagram counter drift & hidden items: header totals often include subscriber-only posts, Trial Reels, region/music-restricted items, or stale counts after deletions/archives.',
      gapReasonFooter: '• Complete capture: this is the final page Instagram serves (scrolling manually to the bottom shows the exact same posts).',
    },
  };

  function detectLang() {
    try {
      const saved = localStorage.getItem(LANG_KEY);
      if (saved === 'zh' || saved === 'en') return saved;
    } catch (_) {}
    return (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  }

  function getT() {
    return I18N[state.lang] || I18N.en;
  }

  const state = {
    lang: detectLang(),
    username: null,
    userId: null,
    expectedPostCount: null,
    idbLoadedFor: null,
    posts: new Map(),
    reels: new Map(),
    tagged: new Map(),
    savedBuckets: new Map(), // key ('col:<id>' | 'all_posts') -> { id, name, items: Map }
    stories: new Map(),
    restoredKnownIds: new Set(), // ONLY IDs restored from previous-session IndexedDB (never today's passive sniffs)
    collectionNames: new Map(),
    savedTemplates: new Map(),
    gqlTemplates: {
      posts: null,
      reels: null,
      tagged: null,
      saved: null,
    },
    gqlSeenCount: 0,
    activeCard: 'profile',
    savedSendScope: 'current',
    running: false,
    stopFlag: false,
    collapsed: false,
    showMore: false,
    gapNoticeOpen: false,
    filteredCount: 0,
    statusText: '',
    statusTone: 'info',
    savedStatusText: '',
    savedStatusTone: 'info',
    opts: {
      posts: true,
      reels: true,
      tagged: false,
      incremental: false,
      hydrate: false,
      embedBatch: 0,
    },
  };
  state.statusText = getT().ready;

  function setStatus(msg, tone = 'info', targetCard = null) {
    const card = targetCard || state.activeCard;
    if (card === 'saved') {
      state.savedStatusText = msg;
      state.savedStatusTone = tone;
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
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }

  // ---- Zero-request pk Snowflake timestamp estimation & efg decoding ----
  function estimateTsFromPk(pkVal) {
    if (pkVal === null || pkVal === undefined) return null;
    const s = String(pkVal).split('_')[0].trim();
    if (!/^\d{15,22}$/.test(s)) return null;
    try {
      const ms = (BigInt(s) >> 23n) + IG_EPOCH_MS;
      const sec = Number(ms / 1000n);
      return Number.isFinite(sec) && sec > 1000000000 ? sec : null;
    } catch (_) {
      return null;
    }
  }

  function parseEfgMeta(url) {
    if (!url || !url.includes('efg=')) return {};
    try {
      const raw = new URL(url).searchParams.get('efg');
      if (!raw) return {};
      const norm = raw.replace(/-/g, '+').replace(/_/g, '/');
      const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
      const obj = JSON.parse(atob(padded));
      const tag = String(obj.vencode_tag || '');
      const m = tag.match(/\.C\d+\.(\d{3,4})\./);
      const out = {};
      if (m) out.quality_tier = `${m[1]}p`;
      if (typeof obj.duration_s === 'number' && obj.duration_s > 0) out.duration_s = obj.duration_s;
      return out;
    } catch (_) {
      return {};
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

  function parseRetryAfterMs(resp) {
    const val = resp?.headers?.get?.('retry-after');
    if (!val) return null;
    const s = val.trim();
    if (/^\d+$/.test(s)) return Math.max(1000, parseInt(s, 10) * 1000);
    const ts = Date.parse(s);
    if (Number.isFinite(ts)) return Math.max(1000, ts - Date.now());
    return null;
  }

  function computeBackoffMs(attempt, resp) {
    const ra = parseRetryAfterMs(resp);
    if (ra !== null) return Math.min(30 * 60 * 1000, ra);
    const base = 60 * 1000 * Math.pow(2, Math.max(0, attempt - 1));
    const capped = Math.min(15 * 60 * 1000, base);
    return Math.round(capped * (0.85 + Math.random() * 0.3));
  }

  // ---- IndexedDB persistence ----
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

  async function idbGet(username) {
    try {
      const db = await openDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(username.toLowerCase());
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
      console.warn('[IG Archiver] IndexedDB save failed:', e);
    }
  }

  async function idbDelete(username) {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(username.toLowerCase());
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
      const merged = Array.from(mergeBuckets('all_profile').values());
      const savedBucketsSerialized = [];
      for (const [bKey, bObj] of state.savedBuckets.entries()) {
        if (bObj.items.size === 0) continue;
        savedBucketsSerialized.push({
          key: bKey,
          id: bObj.id || null,
          name: bObj.name || 'all_saved',
          posts: Array.from(bObj.items.values()).map((p) => ({ ...p, sources: ['saved'] })),
        });
      }
      idbPut({
        key: u.toLowerCase(),
        username: u,
        user_id: state.userId,
        expected_post_count: state.expectedPostCount,
        updated_at: Date.now(),
        posts: merged,
        saved_buckets_version: 2,
        saved_buckets: savedBucketsSerialized,
      });
    }, 600);
  }

  function restorePostsIntoBuckets(postsArr) {
    if (!Array.isArray(postsArr)) return { total: 0, backfilledTs: 0 };
    let total = 0;
    let backfilledTs = 0;
    const srcToBucket = {
      post: 'posts',
      reel: 'reels',
      tagged: 'tagged',
      story: 'stories',
    };
    for (const raw of postsArr) {
      if (!raw || typeof raw.shortcode !== 'string' || !Array.isArray(raw.media)) continue;
      const sources = Array.isArray(raw.sources) && raw.sources.length > 0 ? raw.sources : ['post'];
      let takenAt = typeof raw.taken_at === 'number' && raw.taken_at > 1000000000 ? raw.taken_at : null;
      let takenAtSource = raw.taken_at_source || (takenAt !== null ? 'api' : null);

      if (takenAt === null) {
        const est = estimateTsFromPk(raw.pk);
        if (est !== null) {
          takenAt = est;
          takenAtSource = 'pk_estimated';
          backfilledTs++;
        }
      }

      const normalized = {
        shortcode: raw.shortcode,
        pk: String(raw.pk || ''),
        taken_at: takenAt,
        taken_at_source: takenAtSource,
        owner_username: raw.owner_username || '',
        is_owner: !!raw.is_owner,
        product_type: raw.product_type || 'feed',
        caption: typeof raw.caption === 'string' ? raw.caption : '',
        collection_name: typeof raw.collection_name === 'string' ? raw.collection_name : '',
        collections: Array.isArray(raw.collections) ? raw.collections : (raw.collection_name ? [raw.collection_name] : []),
        collection_ids: Array.isArray(raw.collection_ids) ? raw.collection_ids : [],
        selected: raw.selected !== false,
        media: raw.media,
      };
      for (const s of sources) {
        const b = srcToBucket[s];
        if (b) upsertIntoBucket(b, normalized, false);
      }
      total++;
    }
    return { total, backfilledTs };
  }

  async function loadProfileFromIdb(username) {
    const rec = await idbGet(username);
    if (state.username !== username) return;
    let backfilled = 0;
    if (rec) {
      if (!state.userId && rec.user_id) state.userId = String(rec.user_id);
      if (state.expectedPostCount === null && typeof rec.expected_post_count === 'number') {
        state.expectedPostCount = rec.expected_post_count;
      }
      const res = restorePostsIntoBuckets(rec.posts);
      for (const raw of rec.posts || []) {
        if (raw && typeof raw.shortcode === 'string') state.restoredKnownIds.add(raw.shortcode);
      }
      backfilled = res.backfilledTs;
      if (rec.saved_buckets_version === 2 && Array.isArray(rec.saved_buckets)) {
        for (const sb of rec.saved_buckets) {
          if (!sb || !sb.key || !Array.isArray(sb.posts)) continue;
          const bObj = getOrCreateSavedBucket(sb.key, sb.id || null, sb.name || 'all_saved');
          for (const raw of sb.posts) {
            if (!raw || typeof raw.shortcode !== 'string' || !Array.isArray(raw.media)) continue;
            state.restoredKnownIds.add(raw.shortcode);
            let takenAt = typeof raw.taken_at === 'number' && raw.taken_at > 1000000000 ? raw.taken_at : null;
            let takenAtSource = raw.taken_at_source || (takenAt !== null ? 'api' : null);
            if (takenAt === null) {
              const est = estimateTsFromPk(raw.pk);
              if (est !== null) {
                takenAt = est;
                takenAtSource = 'pk_estimated';
                backfilled++;
              }
            }
            upsertIntoSavedBucket(
              sb.key,
              {
                shortcode: raw.shortcode,
                pk: String(raw.pk || ''),
                taken_at: takenAt,
                taken_at_source: takenAtSource,
                owner_username: raw.owner_username || '',
                is_owner: !!raw.is_owner,
                product_type: raw.product_type || 'feed',
                caption: typeof raw.caption === 'string' ? raw.caption : '',
                collection_name: bObj.name,
                collections: [bObj.name],
                collection_ids: bObj.id ? [String(bObj.id)] : [],
                selected: raw.selected !== false,
                media: raw.media,
              },
              bObj.id,
              bObj.name,
              false
            );
          }
        }
      }
      if (res.total > 0 && !state.running) {
        const t = getT();
        setStatus(backfilled > 0 ? t.restoredWithTs(res.total, backfilled) : t.restored(res.total));
      }
    }
    state.idbLoadedFor = username;
    if (backfilled > 0) scheduleSave();
    updateUI();
  }

  // ---- Routing & profile state ----
  function getUsernameFromPath() {
    const seg = location.pathname.split('/').filter(Boolean)[0] || '';
    const reserved = new Set([
      'p', 'reel', 'reels', 'stories', 'explore', 'direct',
      'accounts', 'about', 'developer', 'legal', 'api', 'graphql', 'saved',
    ]);
    if (!seg || reserved.has(seg.toLowerCase())) return null;
    return seg;
  }

  function readDomCollectionHeading() {
    try {
      const candidates = document.querySelectorAll('main h1, main h2, main span[dir="auto"]');
      for (const el of candidates) {
        const txt = (el.textContent || '').trim();
        if (!txt || txt.length > 60) continue;
        if (/^(saved|all posts|back|已收藏|所有帖子|返回)$/i.test(txt)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top > 0 && rect.top < 260 && rect.height >= 18) return txt;
      }
    } catch (_) {}
    return '';
  }

  function makeSavedBucketKey(colId) {
    return colId ? `col:${String(colId)}` : 'all_posts';
  }

  function getOrCreateSavedBucket(bKey, colId = null, colName = 'all_saved') {
    let b = state.savedBuckets.get(bKey);
    if (!b) {
      b = { id: colId ? String(colId) : null, name: colName || 'all_saved', items: new Map() };
      state.savedBuckets.set(bKey, b);
    } else {
      if (colId && !b.id) b.id = String(colId);
      if (colName && colName !== 'all_saved' && (!b.name || b.name === 'all_saved' || b.name.startsWith('collection_'))) {
        b.name = colName;
      }
    }
    return b;
  }

  function getTotalCachedSavedCount() {
    const codes = new Set();
    for (const b of state.savedBuckets.values()) {
      for (const code of b.items.keys()) codes.add(code);
    }
    return codes.size;
  }

  function getNonEmptySavedBucketCount() {
    let n = 0;
    for (const b of state.savedBuckets.values()) {
      if (b.items.size > 0) n++;
    }
    return n;
  }

  function getSavedRouteInfo() {
    const segs = location.pathname.split('/').filter(Boolean);
    let savedIdx = -1;
    if (segs.length >= 2 && segs[1].toLowerCase() === 'saved') savedIdx = 1;
    else if (segs.length >= 1 && segs[0].toLowerCase() === 'saved') savedIdx = 0;

    if (savedIdx >= 0) {
      const tailSegs = segs.slice(savedIdx + 1);
      const slug = tailSegs[0] || '';
      let colId = null;
      for (let i = tailSegs.length - 1; i >= 0; i--) {
        if (/^\d{6,}$/.test(tailSegs[i])) {
          colId = tailSegs[i];
          break;
        }
      }
      if (!slug) {
        return { isSaved: true, routeType: 'overview', bucketKey: null, slug: '', colId: null, fallbackName: '' };
      }
      if (slug === 'all-posts' && !colId) {
        return { isSaved: true, routeType: 'all_posts', bucketKey: 'all_posts', slug, colId: null, fallbackName: 'all_saved' };
      }
      const bucketKey = colId ? makeSavedBucketKey(colId) : 'all_posts';
      const existingBucket = state.savedBuckets.get(bucketKey);
      let fallbackName = 'all_saved';
      if (colId && state.collectionNames.has(colId)) {
        fallbackName = state.collectionNames.get(colId);
      } else if (existingBucket && existingBucket.name && !existingBucket.name.startsWith('collection_')) {
        fallbackName = existingBucket.name;
      } else if (colId) {
        // Prefer URL slug (always synchronous with navigation) over DOM heading (which lags during React transitions)
        if (slug && slug !== 'all-posts' && !/^\d+$/.test(slug)) {
          try {
            fallbackName = decodeURIComponent(slug).replace(/-/g, ' ').trim() || `collection_${colId}`;
          } catch (_) {
            fallbackName = slug.replace(/-/g, ' ').trim() || `collection_${colId}`;
          }
        } else {
          const domTitle = readDomCollectionHeading();
          fallbackName = domTitle || `collection_${colId}`;
        }
      }
      return { isSaved: true, routeType: colId ? 'collection' : 'all_posts', bucketKey, slug, colId, fallbackName };
    }
    return { isSaved: false, routeType: 'none', bucketKey: null, slug: '', colId: null, fallbackName: '' };
  }

  function getSavedItemsForSend(scopeOverride = null) {
    const routeInfo = getSavedRouteInfo();
    const canFilterCurrent = (routeInfo.routeType === 'collection' || routeInfo.routeType === 'all_posts') && !!routeInfo.bucketKey;
    const scope = scopeOverride || state.savedSendScope || 'current';
    const out = new Map();

    if (scope === 'current') {
      if (!canFilterCurrent) return out;
      const b = state.savedBuckets.get(routeInfo.bucketKey);
      if (!b) return out;
      const colLabel = routeInfo.routeType === 'collection' ? (b.name || routeInfo.fallbackName) : 'all_saved';
      for (const [code, item] of b.items.entries()) {
        out.set(code, { ...item, collection_name: colLabel, collections: [colLabel] });
      }
      return out;
    }

    if (scope === 'all_cached') {
      for (const b of state.savedBuckets.values()) {
        for (const [code, item] of b.items.entries()) {
          const colLabel = b.name || 'all_saved';
          if (!out.has(code)) {
            out.set(code, { ...item, collection_name: colLabel, collections: [colLabel] });
          } else {
            const ex = out.get(code);
            if (!ex.collections.includes(colLabel)) ex.collections.push(colLabel);
            if (ex.collection_name === 'all_saved' && colLabel !== 'all_saved') ex.collection_name = colLabel;
          }
        }
      }
    }
    return out;
  }

  let lastRouteWasSaved = null;
  let lastSavedRouteKey = '';
  function syncSavedRouteAutoEnable() {
    const info = getSavedRouteInfo();
    const routeKey = `${info.routeType}:${info.colId || info.slug}`;
    if (info.isSaved) {
      if (lastRouteWasSaved !== true) {
        state.activeCard = 'saved';
      }
      if (routeKey !== lastSavedRouteKey) {
        state.savedSendScope = 'current';
        if (!state.running) state.savedStatusText = '';
        lastSavedRouteKey = routeKey;
      }
      lastRouteWasSaved = true;
    } else {
      if (lastRouteWasSaved === true) {
        state.activeCard = 'profile';
      }
      lastRouteWasSaved = false;
      lastSavedRouteKey = '';
    }
  }

  function resetIfUserChanged() {
    const current = getUsernameFromPath();
    if (current && current !== state.username) {
      state.username = current;
      state.userId = null;
      state.expectedPostCount = null;
      state.idbLoadedFor = null;
      for (const b of BUCKETS) state[b].clear();
      state.savedBuckets.clear();
      state.restoredKnownIds.clear();
      state.savedTemplates.clear();
      state.gqlTemplates = { posts: null, reels: null, tagged: null, saved: null };
      state.gqlSeenCount = 0;
      state.filteredCount = 0;
      state.gapNoticeOpen = false;
      state.stopFlag = true;
      state.running = false;
      setStatus(getT().ready);
      if (document.readyState !== 'loading') {
        scanDocForProfileAndInitialPosts(document, current);
      }
      loadProfileFromIdb(current);
      updateUI();
    }
  }

  // ---- Media extraction ----
  function pickBestImageObj(node) {
    const candidates = node?.image_versions2?.candidates;
    if (Array.isArray(candidates) && candidates.length > 0) {
      let best = candidates[0];
      for (const c of candidates) {
        if ((c.width || 0) * (c.height || 0) > (best.width || 0) * (best.height || 0)) best = c;
      }
      return best?.url ? { url: best.url, width: best.width || null, height: best.height || null } : null;
    }
    const url = node?.display_url || node?.thumbnail_url || null;
    return url ? { url, width: node?.dimensions?.width || null, height: node?.dimensions?.height || null } : null;
  }

  function pickThumbnail(node) {
    const candidates = node?.image_versions2?.candidates;
    if (Array.isArray(candidates) && candidates.length > 0) {
      const sorted = [...candidates].sort((a, b) => (a.width || 0) * (a.height || 0) - (b.width || 0) * (b.height || 0));
      const suitable = sorted.find((c) => (c.width || 0) >= 320) || sorted[0];
      return suitable?.url || null;
    }
    return node?.thumbnail_url || node?.display_url || null;
  }

  function pickBestVideoObj(node) {
    const versions = node?.video_versions;
    if (Array.isArray(versions) && versions.length > 0) {
      let best = versions[0];
      for (const v of versions) {
        if ((v.width || 0) * (v.height || 0) > (best.width || 0) * (best.height || 0)) best = v;
      }
      return best?.url ? { url: best.url, width: best.width || null, height: best.height || null } : null;
    }
    return node?.video_url ? { url: node.video_url, width: node?.dimensions?.width || null, height: node?.dimensions?.height || null } : null;
  }

  function buildMediaEntry(node, isVideo) {
    const thumb = pickThumbnail(node);
    if (isVideo) {
      const v = pickBestVideoObj(node);
      if (v) {
        const entry = { type: 'video', url: v.url };
        if (thumb) entry.thumbnail_url = thumb;
        if (v.width) entry.width = v.width;
        if (v.height) entry.height = v.height;
        Object.assign(entry, parseEfgMeta(v.url));
        return entry;
      }
      const cover = pickBestImageObj(node);
      if (cover) {
        const entry = { type: 'video', url: cover.url, missing_url: true };
        if (thumb) entry.thumbnail_url = thumb;
        if (cover.width) entry.cover_width = cover.width;
        if (cover.height) entry.cover_height = cover.height;
        return entry;
      }
      return null;
    }
    const img = pickBestImageObj(node);
    if (!img) return null;
    const entry = { type: 'image', url: img.url };
    if (thumb && thumb !== img.url) entry.thumbnail_url = thumb;
    if (img.width) entry.width = img.width;
    if (img.height) entry.height = img.height;
    return entry;
  }

  function extractMediaList(obj, forceVideo = false) {
    const items = [];
    if (Array.isArray(obj.carousel_media) && obj.carousel_media.length > 0) {
      for (const child of obj.carousel_media) {
        const isVideo = child.media_type === 2 || !!child.video_versions || !!child.is_video || !!child.video_url;
        const entry = buildMediaEntry(child, isVideo);
        if (entry) items.push(entry);
      }
      return items;
    }
    const edges = obj?.edge_sidecar_to_children?.edges;
    if (Array.isArray(edges) && edges.length > 0) {
      for (const edge of edges) {
        const child = edge?.node;
        if (!child) continue;
        const isVideo = !!child.is_video || !!child.video_url || child.media_type === 2;
        const entry = buildMediaEntry(child, isVideo);
        if (entry) items.push(entry);
      }
      return items;
    }
    const isVideo =
      forceVideo ||
      obj.media_type === 2 ||
      obj.product_type === 'clips' ||
      !!obj.video_versions ||
      !!obj.is_video ||
      !!obj.video_url;
    const single = buildMediaEntry(obj, isVideo);
    if (single) items.push(single);
    return items;
  }

  function isOwnedOrCollab(raw, targetUserId, targetUserLower) {
    const owner = raw?.user || raw?.owner || {};
    const ownerPk = String(owner.pk || owner.id || '');
    const ownerName = (owner.username || '').toLowerCase();

    if (!ownerPk && !ownerName) return true;
    if (targetUserId && ownerPk && ownerPk === String(targetUserId)) return true;
    if (targetUserLower && ownerName && ownerName === targetUserLower) return true;

    const coauthors = [
      ...(Array.isArray(raw?.coauthor_producers) ? raw.coauthor_producers : []),
      ...(Array.isArray(raw?.invited_coauthor_producers) ? raw.invited_coauthor_producers : []),
    ];
    for (const c of coauthors) {
      const cName = (c?.username || '').toLowerCase();
      const cPk = String(c?.pk || c?.id || '');
      if ((targetUserLower && cName === targetUserLower) || (targetUserId && cPk === String(targetUserId))) {
        return true;
      }
    }
    return false;
  }

  function extractCaption(raw) {
    if (!raw || typeof raw !== 'object') return '';
    if (typeof raw.caption === 'string') return raw.caption.trim();
    if (typeof raw.caption?.text === 'string') return raw.caption.text.trim();
    const edges = raw.edge_media_to_caption?.edges;
    if (Array.isArray(edges) && edges.length > 0 && typeof edges[0]?.node?.text === 'string') {
      return edges[0].node.text.trim();
    }
    return '';
  }

  function mergeCollections(existingCols, existingName, newCols, newName) {
    const set = new Set();
    for (const c of existingCols || []) if (c) set.add(c);
    if (existingName) set.add(existingName);
    for (const c of newCols || []) if (c) set.add(c);
    if (newName) set.add(newName);
    const named = Array.from(set).filter((c) => c !== 'all_saved');
    if (named.length > 0) {
      return { collection_name: named[0], collections: named };
    }
    return set.size > 0
      ? { collection_name: 'all_saved', collections: ['all_saved'] }
      : { collection_name: '', collections: [] };
  }

  function parsePostItem(raw, bucketName, extraMeta = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const code = raw.code || raw.shortcode || (bucketName === 'stories' && raw.pk ? `story_${raw.pk}` : null);
    if (typeof code !== 'string' || code.length < 5) return null;

    const targetLower = (state.username || '').toLowerCase();
    if (
      !extraMeta.trustedTarget &&
      bucketName !== 'tagged' &&
      bucketName !== 'saved' &&
      !isOwnedOrCollab(raw, state.userId, targetLower)
    ) {
      state.filteredCount++;
      return null;
    }

    const owner = raw.user || raw.owner || {};
    const ownerPk = String(owner.pk || owner.id || '');
    const ownerName = owner.username || '';
    if (!state.userId && targetLower && ownerName.toLowerCase() === targetLower && /^\d+$/.test(ownerPk)) {
      state.userId = ownerPk;
    }

    const pkStr = String(raw.pk || raw.id || '');
    const tsRaw = raw.taken_at ?? raw.taken_at_timestamp ?? null;
    let takenAt = typeof tsRaw === 'number' && tsRaw > 1000000000 ? tsRaw : null;
    let takenAtSource = takenAt !== null ? 'api' : null;
    if (takenAt === null) {
      const est = estimateTsFromPk(pkStr);
      if (est !== null) {
        takenAt = est;
        takenAtSource = 'pk_estimated';
      }
    }

    const media = extractMediaList(raw, bucketName === 'reels');
    if (media.length === 0) return null;

    const isOwner =
      (!!state.userId && ownerPk === String(state.userId)) ||
      (!!targetLower && ownerName.toLowerCase() === targetLower);

    return {
      shortcode: code,
      pk: pkStr,
      taken_at: takenAt,
      taken_at_source: takenAtSource,
      owner_username: ownerName,
      is_owner: isOwner,
      product_type:
        bucketName === 'stories'
          ? 'story'
          : raw.product_type || (bucketName === 'reels' ? 'clips' : (raw.is_video || raw.media_type === 2 ? 'video' : 'feed')),
      caption: extractCaption(raw),
      collection_name: bucketName === 'saved' ? (extraMeta.collectionName || 'all_saved') : '',
      collections: bucketName === 'saved' ? [extraMeta.collectionName || 'all_saved'] : [],
      collection_ids: bucketName === 'saved' && extraMeta.collectionId ? [String(extraMeta.collectionId)] : [],
      selected: true,
      media,
    };
  }

  function itemQualityScore(item) {
    let score = (item.media || []).reduce((s, m) => s + (m.missing_url ? 1 : 100), 0);
    if (typeof item.taken_at === 'number') {
      score += item.taken_at_source === 'pk_estimated' ? 10 : 50;
    }
    return score;
  }

  function isExactTs(item) {
    return typeof item?.taken_at === 'number' && item.taken_at_source !== 'pk_estimated';
  }

  function upsertIntoBucket(bucketName, parsed, persist = true) {
    const map = state[bucketName];
    if (!map || !parsed) return;
    const existing = map.get(parsed.shortcode);
    if (!existing) {
      map.set(parsed.shortcode, parsed);
      if (persist) scheduleSave();
      return;
    }
    const colMerged = mergeCollections(
      existing.collections,
      existing.collection_name,
      parsed.collections,
      parsed.collection_name
    );
    const mergedColIds = Array.from(new Set([...(existing.collection_ids || []), ...(parsed.collection_ids || [])].filter(Boolean)));
    const mergedCaption = parsed.caption || existing.caption || '';
    const colsChanged =
      colMerged.collection_name !== (existing.collection_name || '') ||
      colMerged.collections.length !== (existing.collections || []).length ||
      mergedColIds.length !== (existing.collection_ids || []).length;
    const capChanged = mergedCaption !== (existing.caption || '');

    const newBetter = itemQualityScore(parsed) > itemQualityScore(existing);
    if (newBetter) {
      const keepSelected = existing.selected === false ? false : parsed.selected !== false;
      const keepExactTs = isExactTs(existing) && !isExactTs(parsed);
      map.set(parsed.shortcode, {
        ...parsed,
        caption: mergedCaption,
        collection_name: colMerged.collection_name,
        collections: colMerged.collections,
        collection_ids: mergedColIds,
        taken_at: keepExactTs ? existing.taken_at : (parsed.taken_at ?? existing.taken_at),
        taken_at_source: keepExactTs ? existing.taken_at_source : (parsed.taken_at_source ?? existing.taken_at_source),
        selected: keepSelected,
      });
      if (persist) scheduleSave();
    } else {
      let dirty = false;
      if (isExactTs(parsed) && !isExactTs(existing)) {
        existing.taken_at = parsed.taken_at;
        existing.taken_at_source = parsed.taken_at_source;
        dirty = true;
      } else if (existing.taken_at === null && parsed.taken_at !== null) {
        existing.taken_at = parsed.taken_at;
        existing.taken_at_source = parsed.taken_at_source;
        dirty = true;
      }
      if (colsChanged) {
        existing.collection_name = colMerged.collection_name;
        existing.collections = colMerged.collections;
        dirty = true;
      }
      if (capChanged) {
        existing.caption = mergedCaption;
        dirty = true;
      }
      if (dirty && persist) scheduleSave();
    }
  }

  function upsertIntoSavedBucket(bKey, parsed, colId = null, colName = 'all_saved', persist = true) {
    if (!bKey || !parsed) return;
    const bObj = getOrCreateSavedBucket(bKey, colId, colName);
    const map = bObj.items;
    const existing = map.get(parsed.shortcode);
    const itemWithCol = {
      ...parsed,
      collection_name: bObj.name,
      collections: [bObj.name],
      collection_ids: bObj.id ? [bObj.id] : [],
    };
    if (!existing) {
      map.set(parsed.shortcode, itemWithCol);
      if (persist) scheduleSave();
      return;
    }
    const mergedCaption = parsed.caption || existing.caption || '';
    const newBetter = itemQualityScore(itemWithCol) > itemQualityScore(existing);
    if (newBetter) {
      const keepSelected = existing.selected === false ? false : itemWithCol.selected !== false;
      const keepExactTs = isExactTs(existing) && !isExactTs(itemWithCol);
      map.set(parsed.shortcode, {
        ...itemWithCol,
        caption: mergedCaption,
        taken_at: keepExactTs ? existing.taken_at : (itemWithCol.taken_at ?? existing.taken_at),
        taken_at_source: keepExactTs ? existing.taken_at_source : (itemWithCol.taken_at_source ?? existing.taken_at_source),
        selected: keepSelected,
      });
      if (persist) scheduleSave();
    } else {
      let dirty = false;
      if (isExactTs(itemWithCol) && !isExactTs(existing)) {
        existing.taken_at = itemWithCol.taken_at;
        existing.taken_at_source = itemWithCol.taken_at_source;
        dirty = true;
      } else if (existing.taken_at === null && itemWithCol.taken_at !== null) {
        existing.taken_at = itemWithCol.taken_at;
        existing.taken_at_source = itemWithCol.taken_at_source;
        dirty = true;
      }
      if (mergedCaption !== (existing.caption || '')) {
        existing.caption = mergedCaption;
        dirty = true;
      }
      if (existing.collection_name !== bObj.name) {
        existing.collection_name = bObj.name;
        existing.collections = [bObj.name];
        dirty = true;
      }
      if (dirty && persist) scheduleSave();
    }
  }

  // ---- SSR parsing ----
  function findProfileInJson(root, targetLower, seen = new WeakSet()) {
    if (!root || typeof root !== 'object' || seen.has(root)) return null;
    seen.add(root);
    if (Array.isArray(root)) {
      for (const el of root) {
        const res = findProfileInJson(el, targetLower, seen);
        if (res) return res;
      }
      return null;
    }

    const xig = root.xig_user_by_username;
    if (xig && typeof xig === 'object') {
      const uname = typeof xig.username === 'string' ? xig.username.toLowerCase() : '';
      const pk = String(xig.pk || xig.id || '');
      if (uname === targetLower && /^\d+$/.test(pk)) {
        const count =
          xig.edge_owner_to_timeline_media?.count ??
          (typeof xig.media_count === 'number' ? xig.media_count : null);
        return { id: pk, count };
      }
    }

    const uname = typeof root.username === 'string' ? root.username.toLowerCase() : '';
    const id = String(root.pk || root.id || '');
    if (
      uname === targetLower &&
      /^\d+$/.test(id) &&
      (root.edge_owner_to_timeline_media ||
        typeof root.follower_count === 'number' ||
        typeof root.media_count === 'number' ||
        typeof root.biography === 'string')
    ) {
      const count =
        root.edge_owner_to_timeline_media?.count ??
        (typeof root.media_count === 'number' ? root.media_count : null);
      return { id, count };
    }

    for (const k in root) {
      if (Object.prototype.hasOwnProperty.call(root, k)) {
        const v = root[k];
        if (v && typeof v === 'object') {
          const res = findProfileInJson(v, targetLower, seen);
          if (res) return res;
        }
      }
    }
    return null;
  }

  function parsePostCountFromMeta(doc) {
    const meta =
      doc.querySelector('meta[property="og:description"]')?.content ||
      doc.querySelector('meta[name="description"]')?.content ||
      '';
    const m = meta.match(/([\d,]+)\s*(?:Posts|帖子|篇帖子)/i);
    if (m) {
      const n = parseInt(m[1].replace(/,/g, ''), 10);
      if (Number.isFinite(n)) return n;
    }
    return null;
  }

  function parsePostCountFromHeader(doc) {
    try {
      const header = doc.querySelector('main header') || doc.querySelector('header');
      if (!header) return null;
      const txt = (header.innerText || header.textContent || '').replace(/\u00a0/g, ' ');
      const m =
        txt.match(/([\d,]+)\s*(?:posts?|帖子|篇帖子)/i) ||
        txt.match(/(?:帖子|篇帖子)\s*([\d,]+)/i);
      if (m) {
        const n = parseInt(m[1].replace(/,/g, ''), 10);
        if (Number.isFinite(n) && n >= 0) return n;
      }
    } catch (_) {}
    return null;
  }

  function scanKnownSsrConnections(root, seen = new WeakSet()) {
    if (!root || typeof root !== 'object' || seen.has(root)) return;
    seen.add(root);
    if (Array.isArray(root)) {
      for (const el of root) scanKnownSsrConnections(el, seen);
      return;
    }

    const keyMap = [
      ['xdt_api__v1__feed__user_timeline_graphql_connection', 'posts'],
      ['xdt_api__v1__clips__user__connection_v2', 'reels'],
      ['xdt_api__v1__usertags__user_id__feed_connection', 'tagged'],
      ['xdt_api__v1__usertags__user__connection', 'tagged'],
    ];
    for (const [k, bucket] of keyMap) {
      const conn = root[k];
      if (conn && Array.isArray(conn.edges)) {
        for (const edge of conn.edges) {
          const raw = edge?.node?.media || edge?.node;
          const parsed = parsePostItem(raw, bucket);
          if (parsed) upsertIntoBucket(bucket, parsed);
        }
      }
    }

    for (const k in root) {
      if (Object.prototype.hasOwnProperty.call(root, k)) {
        const v = root[k];
        if (v && typeof v === 'object') scanKnownSsrConnections(v, seen);
      }
    }
  }

  function scanDocForProfileAndInitialPosts(doc, username) {
    const targetLower = username.toLowerCase();
    const scripts = doc.querySelectorAll('script[type="application/json"]');
    for (const s of scripts) {
      const txt = s.textContent || '';
      if (txt.length < 30) continue;
      const lower = txt.toLowerCase();
      if (
        !lower.includes(targetLower) &&
        !txt.includes('user_timeline_graphql_connection') &&
        !txt.includes('clips__user__connection') &&
        !txt.includes('saved') &&
        !txt.includes('collection')
      ) continue;
      try {
        const json = JSON.parse(txt);
        if (!state.userId) {
          const found = findProfileInJson(json, targetLower);
          if (found) {
            state.userId = found.id;
            if (found.count !== null) state.expectedPostCount = found.count;
          }
        }
        if (
          txt.includes('user_timeline_graphql_connection') ||
          txt.includes('clips__user__connection') ||
          txt.includes('usertags__user') ||
          txt.includes('saved') ||
          txt.includes('collection')
        ) {
          scanKnownSsrConnections(json);
        }
      } catch (_) {}
    }
    const hc = parsePostCountFromHeader(doc);
    if (hc !== null && (state.expectedPostCount === null || hc > state.expectedPostCount)) {
      state.expectedPostCount = hc;
    } else if (state.expectedPostCount === null) {
      const mc = parsePostCountFromMeta(doc);
      if (mc !== null) state.expectedPostCount = mc;
    }
  }

  // ---- Safe GraphQL parsing ----
  function parseMetaJsonChunks(text) {
    if (!text) return [];
    let cleaned = text.trim();
    if (cleaned.startsWith('for (;;);')) cleaned = cleaned.slice(9).trim();
    try {
      return [JSON.parse(cleaned)];
    } catch (_) {
      const out = [];
      for (const line of cleaned.split('\n')) {
        const t = line.trim();
        if (!t || !t.startsWith('{')) continue;
        try {
          out.push(JSON.parse(t));
        } catch (_) {}
      }
      return out;
    }
  }

  function findFeedConnection(dataObj, friendlyName = '', maxDepth = 5) {
    if (!dataObj || typeof dataObj !== 'object') return null;
    const fn = (friendlyName || '').toLowerCase();
    if (
      fn.includes('feedtimeline') ||
      fn.includes('explore') ||
      fn.includes('notification') ||
      fn.includes('chaining') ||
      fn.includes('followers') ||
      fn.includes('following')
    ) {
      return null;
    }

    let best = null;
    function classifyStrict(keyLower) {
      if (
        keyLower === 'xdt_api__v1__feed__timeline__connection' ||
        keyLower.includes('comment') ||
        keyLower.includes('follower') ||
        keyLower.includes('following') ||
        keyLower.includes('chaining') ||
        keyLower.includes('explore') ||
        keyLower.includes('suggested')
      ) {
        return null;
      }
      if (
        keyLower.includes('user_timeline') ||
        keyLower.includes('edge_owner_to_timeline_media') ||
        keyLower.includes('timeline_media')
      ) {
        return 'posts';
      }
      if (
        keyLower.includes('clips__user') ||
        keyLower.includes('clips_user') ||
        (keyLower.includes('clips') && (fn.includes('profilereels') || fn.includes('clipsuser')))
      ) {
        return 'reels';
      }
      if (keyLower.includes('usertags')) {
        return 'tagged';
      }
      // Saved collections are handled strictly via authoritative REST endpoints (/api/v1/feed/collection/<id>/posts/)
      // so background all-saved or overview GraphQL queries can never contaminate a specific folder.
      return null;
    }

    function walk(obj, keyName, depth, seen) {
      if (!obj || typeof obj !== 'object' || depth > maxDepth || seen.has(obj)) return;
      seen.add(obj);

      if (Array.isArray(obj.edges) && obj.page_info && typeof obj.page_info === 'object' && 'has_next_page' in obj.page_info) {
        const bucket = classifyStrict((keyName || '').toLowerCase());
        if (bucket) {
          const candidate = { bucket, key: keyName, conn: obj, score: obj.edges.length + 1 };
          if (!best || candidate.score > best.score) best = candidate;
          return;
        }
      }

      for (const k of Object.keys(obj)) {
        const v = obj[k];
        if (v && typeof v === 'object') walk(v, k, depth + 1, seen);
      }
    }

    walk(dataObj, '', 0, new WeakSet());
    return best;
  }

  function captureStoriesFromData(dataObj, seen = new WeakSet()) {
    if (!dataObj || typeof dataObj !== 'object' || !state.username || seen.has(dataObj)) return 0;
    seen.add(dataObj);
    let added = 0;

    if (Array.isArray(dataObj.reels_media)) {
      const targetLower = state.username.toLowerCase();
      for (const reel of dataObj.reels_media) {
        if (!reel || !Array.isArray(reel.items)) continue;
        const ownerName = (reel.user?.username || '').toLowerCase();
        const ownerId = String(reel.user?.pk || reel.user?.id || '');
        const matchUser =
          (ownerName && ownerName === targetLower) ||
          (state.userId && ownerId && ownerId === state.userId);
        if (!matchUser) continue;

        for (const it of reel.items) {
          const enriched = it.user ? it : { ...it, user: reel.user };
          const parsed = parsePostItem(enriched, 'stories');
          if (parsed) {
            upsertIntoBucket('stories', parsed);
            added++;
          }
        }
      }
    }

    for (const k of Object.keys(dataObj)) {
      const v = dataObj[k];
      if (v && typeof v === 'object' && k !== 'reels_media') {
        added += captureStoriesFromData(v, seen);
      }
    }
    return added;
  }

  function bodyToQueryString(body) {
    if (!body) return '';
    if (typeof body === 'string') return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      const p = new URLSearchParams();
      for (const [k, v] of body.entries()) {
        if (typeof v === 'string') p.append(k, v);
      }
      return p.toString();
    }
    return '';
  }

  const CAPTURE_HEADER_ALLOW = new Set([
    'x-csrftoken',
    'x-ig-app-id',
    'x-fb-lsd',
    'x-fb-friendly-name',
    'x-bloks-version-id',
    'x-asbd-id',
    'x-ig-www-claim',
    'x-root-field-name',
    'content-type',
  ]);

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

  function isGraphqlUrl(url) {
    return typeof url === 'string' && url.includes('graphql');
  }

  function isSavedRestUrl(url) {
    if (typeof url !== 'string') return false;
    return (
      /\/api\/v1\/feed\/saved\/posts/.test(url) ||
      /\/api\/v1\/feed\/collection\/\d+\/posts/.test(url) ||
      url.includes('/api/v1/collections/list')
    );
  }

  function processCapturedSavedRest(reqUrl, headersObj, respText) {
    let data;
    try {
      data = JSON.parse(respText);
    } catch (_) {
      return;
    }
    if (!data || typeof data !== 'object') return;

    // 1. Learn collection ID -> display name mapping
    if (reqUrl.includes('/api/v1/collections/list')) {
      for (const c of data.items || []) {
        const cid = String(c?.collection_id || '');
        const cname = String(c?.collection_name || '').trim();
        if (cid && cname) state.collectionNames.set(cid, cname);
      }
      return;
    }

    state.gqlSeenCount++;
    resetIfUserChanged();
    syncSavedRouteAutoEnable();

    const mCol = reqUrl.match(/\/api\/v1\/feed\/collection\/(\d+)\/posts/);
    const isAllSavedUrl = /\/api\/v1\/feed\/saved\/posts/.test(reqUrl);
    if (!mCol && !isAllSavedUrl) return;
    const colId = mCol ? mCol[1] : null;
    const routeInfo = getSavedRouteInfo();
    if (colId && typeof data.collection_name === 'string' && data.collection_name.trim()) {
      state.collectionNames.set(colId, data.collection_name.trim());
    }
    const collectionName = colId
      ? (state.collectionNames.get(colId) ||
          (routeInfo.colId === colId ? routeInfo.fallbackName : '') ||
          `collection_${colId}`)
      : 'all_saved';

    const bKey = makeSavedBucketKey(colId);
    let added = 0;
    for (const entry of data.items || []) {
      const raw = entry?.media || entry;
      const parsed = parsePostItem(raw, 'saved', { collectionName, collectionId: colId });
      if (parsed) {
        upsertIntoSavedBucket(bKey, parsed, colId, collectionName);
        added++;
      }
    }

    const fullUrl = reqUrl.startsWith('http') ? reqUrl : new URL(reqUrl, location.origin).href;
    const tplKey = bKey;
    const prevTpl = state.savedTemplates.get(tplKey);
    const tplObj = {
      kind: 'rest',
      url: fullUrl,
      headers: headersObj,
      lastCursor: data.next_max_id ? String(data.next_max_id) : null,
      hasNextPage: !!(data.more_available && data.next_max_id),
      collectionId: colId,
      collectionName,
      restartFromStart: prevTpl ? !!prevTpl.restartFromStart : false,
      fullSweepDone: false,
    };
    state.savedTemplates.set(tplKey, tplObj);
    state.gqlTemplates.saved = tplObj;
    console.log(
      `[IG Archiver] Captured saved REST template | col=${collectionName} id=${colId || 'all'} added=${added} hasNext=${!!(data.more_available && data.next_max_id)}`
    );
    updateUI();
  }

  function processCapturedGraphQL(reqUrl, bodyStr, headersObj, respText) {
    state.gqlSeenCount++;
    const params = bodyStr ? new URLSearchParams(bodyStr) : null;
    const friendlyName =
      params?.get('fb_api_req_friendly_name') ||
      headersObj['x-fb-friendly-name'] ||
      '';
    const docId = params?.get('doc_id') || '';

    const chunks = parseMetaJsonChunks(respText);
    if (chunks.length === 0) {
      updateUI();
      return;
    }

    let matchedAny = false;
    for (const chunk of chunks) {
      if (!chunk?.data) continue;

      resetIfUserChanged();
      const targetUser = state.username;
      if (targetUser && (!state.userId || state.expectedPostCount === null)) {
        const prof = findProfileInJson(chunk.data, targetUser.toLowerCase());
        if (prof) {
          if (!state.userId && prof.id) state.userId = prof.id;
          if (state.expectedPostCount === null && prof.count !== null) state.expectedPostCount = prof.count;
        }
      }

      if (respText.includes('reels_media')) {
        const stAdded = captureStoriesFromData(chunk.data);
        if (stAdded > 0) {
          console.log(`[IG Archiver] Passive stories captured: ${stAdded}`);
          matchedAny = true;
        }
      }

      const found = findFeedConnection(chunk.data, friendlyName);
      if (!found) continue;

      let varsVerified = false;
      let hadCursor = false;
      let varColId = null;
      if (params?.get('variables')) {
        try {
          const vars = JSON.parse(params.get('variables'));
          if (vars.username && targetUser) {
            if (vars.username.toLowerCase() !== targetUser.toLowerCase()) continue;
            varsVerified = true;
          }
          const rawColId = vars.collection_id || vars.data?.collection_id || vars.input?.collection_id || (found.bucket === 'saved' ? vars.id : null);
          if (rawColId && /^\d+$/.test(String(rawColId))) {
            varColId = String(rawColId);
          }
          const qid = vars.id || vars.user_id || vars.data?.target_user_id || vars.target_user_id;
          if (qid && /^\d+$/.test(String(qid))) {
            if (state.userId && String(qid) !== state.userId && found.bucket !== 'tagged' && found.bucket !== 'saved') {
              continue;
            }
            if (!state.userId && found.bucket !== 'saved') state.userId = String(qid);
            varsVerified = true;
          }
          hadCursor = !!(vars.after || vars.data?.after);
        } catch (_) {}
      }

      matchedAny = true;
      const { bucket, conn, key } = found;
      let savedBucketKey = null;
      let savedMeta = {};
      if (bucket === 'saved') {
        syncSavedRouteAutoEnable();
        const savedRoute = getSavedRouteInfo();
        const resolvedColId = varColId || (savedRoute.routeType === 'collection' ? savedRoute.colId : null);
        if (resolvedColId) {
          savedBucketKey = makeSavedBucketKey(resolvedColId);
          const colName =
            state.collectionNames.get(resolvedColId) ||
            (savedRoute.colId === resolvedColId ? savedRoute.fallbackName : '') ||
            `collection_${resolvedColId}`;
          savedMeta = { collectionId: resolvedColId, collectionName: colName, bucketKey: savedBucketKey };
        } else if (savedRoute.routeType === 'all_posts' || /all_?posts|saved_?posts/i.test(friendlyName)) {
          savedBucketKey = 'all_posts';
          savedMeta = { collectionId: null, collectionName: 'all_saved', bucketKey: 'all_posts' };
        } else {
          // On /saved/ overview page with no collection_id (e.g. cover thumbnails): do NOT pollute any folder!
          continue;
        }
      }

      const itemMeta = { ...savedMeta, trustedTarget: varsVerified || bucket === 'saved' || bucket === 'tagged' };
      let added = 0;
      let skipped = 0;
      for (const edge of conn.edges) {
        const raw = edge?.node?.media || edge?.node;
        const parsed = parsePostItem(raw, bucket, itemMeta);
        if (parsed) {
          if (bucket === 'saved') {
            upsertIntoSavedBucket(savedBucketKey, parsed, savedMeta.collectionId, savedMeta.collectionName);
          } else {
            upsertIntoBucket(bucket, parsed);
          }
          added++;
        } else {
          skipped++;
        }
      }

      if (params && docId && params.get('variables')) {
        const fullUrl = reqUrl.startsWith('http') ? reqUrl : new URL(reqUrl, location.origin).href;
        const prevTpl = bucket === 'saved' ? state.savedTemplates.get(savedBucketKey) : state.gqlTemplates[bucket];
        const tplObj = {
          kind: 'graphql',
          url: fullUrl,
          paramsStr: params.toString(),
          headers: headersObj,
          lastCursor: conn.page_info.end_cursor || null,
          hasNextPage: !!conn.page_info.has_next_page,
          friendlyName,
          docId,
          connectionKey: key,
          bucketKey: savedBucketKey,
          collectionId: savedMeta.collectionId || null,
          collectionName: savedMeta.collectionName || '',
          sawFirstPage: !hadCursor || !!prevTpl?.sawFirstPage,
          restartFromStart: !!prevTpl?.restartFromStart || (!prevTpl && hadCursor),
          fullSweepDone: false,
        };
        state.gqlTemplates[bucket] = tplObj;
        if (bucket === 'saved') {
          state.savedTemplates.set(savedBucketKey, tplObj);
        }
        console.log(
          `[IG Archiver] Captured ${bucket} template | name=${friendlyName} doc_id=${docId} key=${key} added=${added} filtered=${skipped} hasNext=${conn.page_info.has_next_page}`
        );
      }
    }

    if (!matchedAny && /profile|clips|reel|tag|stor/i.test(friendlyName)) {
      const topKeys = chunks[0]?.data ? Object.keys(chunks[0].data).join(',') : 'no-data';
      console.log(`[IG Archiver] Unmatched profile GQL: name=${friendlyName} doc_id=${docId} keys=[${topKeys}]`);
    }
    updateUI();
  }

  // ---- Hook native fetch / XHR ----
  const origFetch = pageWin.fetch;
  pageWin.fetch = function (...args) {
    let url = '';
    let headersObj = {};
    let bodyStr = '';
    let reqClone = null;
    try {
      const req = args[0];
      const opts = args[1] || {};
      if (typeof req === 'string') url = req;
      else if (req instanceof URL) url = req.href;
      else if (req && typeof req === 'object') {
        url = req.url || '';
        headersObj = { ...extractHeadersObj(req.headers) };
      }
      if (opts.headers) headersObj = { ...headersObj, ...extractHeadersObj(opts.headers) };
      if (opts.body !== undefined) bodyStr = bodyToQueryString(opts.body);
      else if (req instanceof Request && isGraphqlUrl(url) && req.method === 'POST') reqClone = req.clone();
    } catch (_) {}

    const promise = origFetch.apply(this, args);
    if (isGraphqlUrl(url)) {
      promise
        .then(async (resp) => {
          try {
            const respText = await resp.clone().text();
            if (reqClone && !bodyStr) bodyStr = await reqClone.text().catch(() => '');
            processCapturedGraphQL(url, bodyStr, headersObj, respText);
          } catch (_) {}
        })
        .catch(() => {});
    } else if (isSavedRestUrl(url)) {
      promise
        .then(async (resp) => {
          try {
            const respText = await resp.clone().text();
            processCapturedSavedRest(url, headersObj, respText);
          } catch (_) {}
        })
        .catch(() => {});
    }
    return promise;
  };

  const origOpen = pageWin.XMLHttpRequest.prototype.open;
  const origSetHeader = pageWin.XMLHttpRequest.prototype.setRequestHeader;
  const origSend = pageWin.XMLHttpRequest.prototype.send;
  pageWin.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this._igaUrl = typeof url === 'string' ? url : url?.href || '';
    this._igaHeaders = {};
    return origOpen.call(this, method, url, ...rest);
  };
  pageWin.XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    try {
      const kl = String(k).toLowerCase();
      if (CAPTURE_HEADER_ALLOW.has(kl)) this._igaHeaders[kl] = String(v);
    } catch (_) {}
    return origSetHeader.call(this, k, v);
  };
  pageWin.XMLHttpRequest.prototype.send = function (body, ...rest) {
    const u = this._igaUrl || '';
    if (isGraphqlUrl(u)) {
      const bodyStr = bodyToQueryString(body);
      this.addEventListener('load', function () {
        try {
          let respText = '';
          if (this.responseType === '' || this.responseType === 'text') respText = this.responseText;
          else if (this.responseType === 'json' && this.response) respText = JSON.stringify(this.response);
          processCapturedGraphQL(u, bodyStr, this._igaHeaders || {}, respText);
        } catch (_) {}
      });
    } else if (isSavedRestUrl(u)) {
      this.addEventListener('load', function () {
        try {
          let respText = '';
          if (this.responseType === '' || this.responseType === 'text') respText = this.responseText;
          else if (this.responseType === 'json' && this.response) respText = JSON.stringify(this.response);
          processCapturedSavedRest(u, this._igaHeaders || {}, respText);
        } catch (_) {}
      });
    }
    return origSend.call(this, body, ...rest);
  };

  // ---- Request wrapper with Retry-After backoff & circuit breaker ----
  async function requestWithCircuitBreaker(url, options, label, maxRetries = MAX_LIST_RETRIES) {
    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      return { ok: false, tripped: true, reason: getT().cooldownShort(remSec) };
    }

    let attempt = 0;
    while (!state.stopFlag) {
      const resp = await origFetch.call(pageWin, url, { credentials: 'include', ...options });
      if (resp.status === 429 || resp.status === 401) {
        attempt++;
        const waitMs = computeBackoffMs(attempt, resp);
        if (attempt > maxRetries) {
          setCooldownMs(waitMs);
          return {
            ok: false,
            tripped: true,
            reason: getT().tripped(resp.status, Math.ceil(waitMs / 1000)),
          };
        }
        const waitSec = Math.ceil(waitMs / 1000);
        for (let s = waitSec; s > 0 && !state.stopFlag; s--) {
          setStatus(getT().backoff(label, resp.status, s, attempt, maxRetries));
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

  function setCursorOnVariables(vars, cursor) {
    if (cursor === null) {
      if (vars.data && typeof vars.data === 'object') {
        if ('after' in vars.data) vars.data.after = null;
        if ('before' in vars.data) vars.data.before = null;
        if ('last' in vars.data) vars.data.last = null;
        if ('max_id' in vars.data) vars.data.max_id = null;
      }
      if ('after' in vars) vars.after = null;
      if ('before' in vars) vars.before = null;
      if ('last' in vars) vars.last = null;
      if ('max_id' in vars) vars.max_id = null;
      return;
    }
    if (vars.data && typeof vars.data === 'object') {
      if ('after' in vars.data) {
        vars.data.after = cursor;
        return;
      }
      if ('max_id' in vars.data) {
        vars.data.max_id = cursor;
        return;
      }
    }
    if ('max_id' in vars && !('after' in vars)) {
      vars.max_id = cursor;
    } else {
      vars.after = cursor;
    }
  }

  function createPageLoopGuard() {
    const seenPageSigs = new Set();
    let emptyPages = 0;
    let dupPages = 0;
    return function checkStall(shortcodes) {
      const clean = (Array.isArray(shortcodes) ? shortcodes : []).filter(Boolean);
      if (clean.length === 0) {
        emptyPages += 1;
        dupPages = 0;
        return emptyPages >= 2;
      }
      emptyPages = 0;
      const sig = `${clean.length}:${clean.slice(0, 8).join(',')}:${clean[clean.length - 1]}`;
      if (seenPageSigs.has(sig)) {
        dupPages += 1;
        return dupPages >= 2;
      }
      seenPageSigs.add(sig);
      dupPages = 0;
      return false;
    };
  }

  function shouldStopIncrementalPage(page, newCount, knownCount) {
    return knownCount > 0 && newCount === 0 && (page >= 2 || knownCount >= 6);
  }

  function fetchHubKnownState(username) {
    if (!username) {
      return Promise.resolve({ ids: new Set(), timestamps: new Set() });
    }
    return mmhTransport.fetchKnownIds('instagram', username, HUB_KNOWN_IDS_URL).then((data) => {
      if (data?.ok) {
        return {
          ids: new Set(Array.isArray(data.ids) ? data.ids.map((x) => String(x)) : []),
          timestamps: new Set(Array.isArray(data.timestamps) ? data.timestamps.map((x) => Number(x)) : []),
        };
      }
      return { ids: new Set(), timestamps: new Set() };
    });
  }

  function isKnownIgItem(knownState, parsed) {
    if (!knownState || !parsed) return false;
    if (knownState.ids && knownState.ids.has(parsed.shortcode)) return true;
    if (knownState.timestamps && typeof parsed.taken_at === 'number' && knownState.timestamps.has(Math.floor(parsed.taken_at))) {
      return true;
    }
    return false;
  }

  async function replaySavedRestBucket(tpl, knownState = null) {
    const bucketName = 'saved';
    const bKey = makeSavedBucketKey(tpl.collectionId);
    const hasKnown = !!knownState && ((knownState.ids?.size || 0) > 0 || (knownState.timestamps?.size || 0) > 0);
    const incremental = !!state.opts.incremental && hasKnown;
    const existingSize = state.savedBuckets.get(bKey)?.items.size || 0;
    const shouldRestart = incremental || !!tpl.restartFromStart || !tpl.lastCursor || (!tpl.fullSweepDone && existingSize === 0);
    if (!shouldRestart && (!tpl.hasNextPage || !tpl.lastCursor)) {
      return { ok: true, skippedDone: true };
    }

    const seenCursors = new Set();
    const checkPageStall = createPageLoopGuard();
    let cursor = shouldRestart ? null : tpl.lastCursor;
    if (cursor) seenCursors.add(cursor);
    let isRestartFirstPage = shouldRestart;
    let page = 0;
    let totalNew = 0;

    while (!state.stopFlag && (isRestartFirstPage || cursor)) {
      page++;
      let reqUrl;
      try {
        const u = new URL(tpl.url);
        if (isRestartFirstPage) u.searchParams.delete('max_id');
        else u.searchParams.set('max_id', cursor);
        reqUrl = u.toString();
      } catch (_) {
        return { ok: false, reason: 'Invalid saved URL' };
      }

      const headers = {
        ...tpl.headers,
        'x-ig-app-id': tpl.headers['x-ig-app-id'] || '936619743392459',
        'x-csrftoken': getCookie('csrftoken') || tpl.headers['x-csrftoken'] || '',
        'x-requested-with': 'XMLHttpRequest',
        accept: '*/*',
      };

      setStatus(getT().fetchingPage(tpl.collectionName || bucketName, page), 'info', 'saved');
      updateUI();

      const res = await requestWithCircuitBreaker(reqUrl, { method: 'GET', headers }, bucketName, MAX_LIST_RETRIES);
      if (!res.ok) return res;

      let json;
      try {
        json = JSON.parse(res.text);
      } catch (_) {
        return { ok: false, reason: getT().noConn(bucketName) };
      }

      if (tpl.collectionId && typeof json.collection_name === 'string' && json.collection_name.trim()) {
        tpl.collectionName = json.collection_name.trim();
        state.collectionNames.set(tpl.collectionId, tpl.collectionName);
      }

      const colMeta = { collectionName: tpl.collectionName || 'all_saved', collectionId: tpl.collectionId || null };
      let newOnPage = 0;
      let knownOnPage = 0;
      const pageCodes = [];
      for (const entry of json.items || []) {
        const raw = entry?.media || entry;
        const parsed = parsePostItem(raw, 'saved', colMeta);
        if (parsed) {
          pageCodes.push(parsed.shortcode);
          if (incremental) {
            if (isKnownIgItem(knownState, parsed)) knownOnPage++;
            else { newOnPage++; totalNew++; }
          }
          upsertIntoSavedBucket(bKey, parsed, tpl.collectionId || null, tpl.collectionName || 'all_saved');
        }
      }
      updateUI();

      isRestartFirstPage = false;
      tpl.restartFromStart = false;

      if (incremental && shouldStopIncrementalPage(page, newOnPage, knownOnPage)) {
        return { ok: true, incrementalStopped: true, addedNew: totalNew };
      }

      if (checkPageStall(pageCodes)) {
        tpl.hasNextPage = false;
        tpl.lastCursor = null;
        tpl.fullSweepDone = true;
        break;
      }

      const next = json.next_max_id ? String(json.next_max_id) : '';
      tpl.lastCursor = next || null;
      tpl.hasNextPage = !!(json.more_available && next);

      if (!tpl.hasNextPage || !next || seenCursors.has(next)) {
        if (shouldRestart || !tpl.hasNextPage) tpl.fullSweepDone = true;
        break;
      }
      seenCursors.add(next);
      cursor = next;
      await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
    }
    return { ok: true };
  }

  function buildDirectSavedRestTemplate(colId, colName) {
    const baseUrl = colId
      ? `https://www.instagram.com/api/v1/feed/collection/${encodeURIComponent(colId)}/posts/`
      : 'https://www.instagram.com/api/v1/feed/saved/posts/';
    return {
      kind: 'rest',
      url: baseUrl,
      headers: {
        'x-ig-app-id': '936619743392459',
        'x-requested-with': 'XMLHttpRequest',
      },
      lastCursor: null,
      hasNextPage: true,
      collectionId: colId || null,
      collectionName: colName || 'all_saved',
      restartFromStart: true,
      fullSweepDone: false,
    };
  }

  async function replayGraphQLBucket(bucketName, knownState = null) {
    const t = getT();
    const tpl = state.gqlTemplates[bucketName];
    if (!tpl) return { ok: false, reason: t.missingTpl(bucketName) };
    if (tpl.kind === 'rest') return replaySavedRestBucket(tpl, knownState);

    const hasKnown = !!knownState && ((knownState.ids?.size || 0) > 0 || (knownState.timestamps?.size || 0) > 0);
    const incremental = !!state.opts.incremental && hasKnown;
    const savedBKey = bucketName === 'saved' ? (tpl.bucketKey || makeSavedBucketKey(tpl.collectionId)) : null;
    const bucketEmpty = bucketName === 'saved'
      ? (state.savedBuckets.get(savedBKey)?.items.size || 0) === 0
      : state[bucketName].size === 0;
    const postsIncomplete =
      bucketName === 'posts' &&
      typeof state.expectedPostCount === 'number' &&
      state.expectedPostCount > 0 &&
      state.posts.size < state.expectedPostCount;

    const shouldRestart =
      incremental ||
      !!tpl.restartFromStart ||
      (!tpl.fullSweepDone && (bucketEmpty || (postsIncomplete && !tpl.hasNextPage)));

    if (!shouldRestart && (!tpl.hasNextPage || !tpl.lastCursor)) {
      return { ok: true, skippedDone: true };
    }

    const seenCursors = new Set();
    const checkPageStall = createPageLoopGuard();
    let cursor = shouldRestart ? null : tpl.lastCursor;
    if (cursor) seenCursors.add(cursor);
    let isRestartFirstPage = shouldRestart;
    let page = 0;
    let totalNew = 0;

    while (!state.stopFlag && (isRestartFirstPage || cursor)) {
      page++;
      const params = new URLSearchParams(tpl.paramsStr);
      let vars;
      try {
        vars = JSON.parse(params.get('variables') || '{}');
      } catch (_) {
        return { ok: false, reason: t.varsErr };
      }
      setCursorOnVariables(vars, isRestartFirstPage ? null : cursor);
      params.set('variables', JSON.stringify(vars));

      const headers = {
        ...tpl.headers,
        'content-type': 'application/x-www-form-urlencoded',
        'x-ig-app-id': tpl.headers['x-ig-app-id'] || '936619743392459',
        'x-csrftoken': getCookie('csrftoken') || tpl.headers['x-csrftoken'] || '',
      };

      setStatus(getT().fetchingPage(bucketName, page));
      updateUI();

      const res = await requestWithCircuitBreaker(
        tpl.url,
        { method: 'POST', headers, body: params.toString() },
        bucketName,
        MAX_LIST_RETRIES
      );
      if (!res.ok) return res;

      const chunks = parseMetaJsonChunks(res.text);
      const firstErr = chunks[0]?.errors?.[0]?.message || '';
      if (!chunks.some((c) => c?.data) && firstErr) {
        if (/wait a few minutes|rate limit/i.test(firstErr)) {
          setCooldownMs(5 * 60 * 1000);
          return { ok: false, tripped: true, reason: getT().gqlTripped(firstErr) };
        }
        return { ok: false, reason: getT().gqlErr(firstErr) };
      }

      let connFound = null;
      for (const ch of chunks) {
        if (!ch?.data) continue;
        const f = findFeedConnection(ch.data, tpl.friendlyName);
        if (f) {
          connFound = f;
          break;
        }
      }
      if (!connFound) return { ok: false, reason: getT().noConn(bucketName) };

      const replayMeta =
        bucketName === 'saved'
          ? { collectionName: tpl.collectionName || 'all_saved', collectionId: tpl.collectionId || null, trustedTarget: true }
          : { trustedTarget: true };
      let newOnPage = 0;
      let knownOnPage = 0;
      const pageCodes = [];
      for (const edge of connFound.conn.edges) {
        const raw = edge?.node?.media || edge?.node;
        const parsed = parsePostItem(raw, bucketName, replayMeta);
        if (parsed) {
          pageCodes.push(parsed.shortcode);
          if (incremental) {
            const isPinned = Array.isArray(raw?.timeline_pinned_user_ids) && raw.timeline_pinned_user_ids.length > 0;
            if (!isPinned) {
              if (isKnownIgItem(knownState, parsed)) knownOnPage++;
              else { newOnPage++; totalNew++; }
            }
          }
          if (bucketName === 'saved') {
            upsertIntoSavedBucket(savedBKey, parsed, tpl.collectionId || null, tpl.collectionName || 'all_saved');
          } else {
            upsertIntoBucket(bucketName, parsed);
          }
        }
      }
      updateUI();

      isRestartFirstPage = false;
      tpl.restartFromStart = false;

      if (incremental && shouldStopIncrementalPage(page, newOnPage, knownOnPage)) {
        return { ok: true, incrementalStopped: true, addedNew: totalNew };
      }

      if (checkPageStall(pageCodes)) {
        tpl.hasNextPage = false;
        tpl.lastCursor = null;
        tpl.fullSweepDone = true;
        break;
      }

      const next = connFound.conn.page_info.end_cursor ? String(connFound.conn.page_info.end_cursor) : '';
      tpl.lastCursor = next || null;
      tpl.hasNextPage = !!connFound.conn.page_info.has_next_page;

      if (!tpl.hasNextPage || !next || seenCursors.has(next)) {
        if (shouldRestart || !tpl.hasNextPage) tpl.fullSweepDone = true;
        break;
      }
      seenCursors.add(next);
      cursor = next;
      await sleep(jitter(PAGE_DELAY_MIN, PAGE_DELAY_MAX));
    }
    return { ok: true };
  }

  // ---- /embed/captioned/ single-file Reel MP4 extraction ----
  function decodeEmbedUrl(raw) {
    return String(raw || '')
      .replace(/\\+\//g, '/')
      .replace(/\\+u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&amp;/g, '&');
  }

  function parseEmbedPayload(html, expectedCode) {
    if (!html || typeof html !== 'string') return null;

    const mCtx = html.match(/"contextJSON"\s*:\s*("(?:\\.|[^"\\])*")/);
    if (mCtx) {
      try {
        const inner = JSON.parse(JSON.parse(mCtx[1]));
        const media = inner?.gql_data?.shortcode_media || inner?.media || null;
        if (media && (!media.shortcode || !expectedCode || media.shortcode === expectedCode)) {
          const videoUrl = media.video_url || null;
          const tsRaw = media.taken_at_timestamp ?? media.taken_at ?? null;
          const takenAt = typeof tsRaw === 'number' && tsRaw > 1000000000 ? tsRaw : null;
          if (videoUrl) {
            return {
              videoUrl,
              takenAt,
              width: media.dimensions?.width || null,
              height: media.dimensions?.height || null,
              thumb: media.display_url || null,
            };
          }
        }
      } catch (_) {}
    }

    let mVid = html.match(/\\"video_url\\"\s*:\s*\\"((?:[^\\]|\\(?!"))*?)\\"/);
    if (!mVid) mVid = html.match(/"video_url"\s*:\s*"((?:\\.|[^"\\])+)"/);
    if (!mVid) return null;

    const videoUrl = decodeEmbedUrl(mVid[1]);
    if (!/^https?:\/\//.test(videoUrl)) return null;

    const mTs = html.match(/\\?"taken_at(?:_timestamp)?\\?"\s*:\s*(\d{10,12})/);
    const takenAt = mTs ? parseInt(mTs[1], 10) : null;
    return {
      videoUrl,
      takenAt: Number.isFinite(takenAt) && takenAt > 1000000000 ? takenAt : null,
      width: null,
      height: null,
      thumb: null,
    };
  }

  async function hydrateViaEmbed(selectedBuckets) {
    const todo = [];
    const seenCodes = new Set();
    for (const b of selectedBuckets) {
      const iterMap = b === 'saved' ? getSavedItemsForSend('current') : state[b];
      if (!iterMap) continue;
      for (const [code, item] of iterMap.entries()) {
        if (seenCodes.has(code)) continue;
        const needsVideo = item.media.some((m) => m.missing_url && !m.embed_unavailable);
        if (needsVideo) {
          seenCodes.add(code);
          todo.push({ item });
        }
      }
    }
    if (todo.length === 0) return { ok: true, fixed: 0, missed: 0, total: 0, remaining: 0 };

    const limit = parseInt(state.opts.embedBatch, 10);
    const batch = limit > 0 ? todo.slice(0, limit) : todo;
    let fixed = 0;
    let missed = 0;

    for (let i = 0; i < batch.length && !state.stopFlag; i++) {
      const { item } = batch[i];
      setStatus(getT().embedProgress(i + 1, batch.length, item.shortcode));
      updateUI();

      const isReel = item.product_type === 'clips' || state.reels.has(item.shortcode);
      const embedUrl = isReel
        ? `https://www.instagram.com/reel/${encodeURIComponent(item.shortcode)}/embed/captioned/`
        : `https://www.instagram.com/p/${encodeURIComponent(item.shortcode)}/embed/captioned/`;

      const res = await requestWithCircuitBreaker(
        embedUrl,
        { method: 'GET', credentials: 'same-origin', headers: { Accept: 'text/html,application/xhtml+xml' } },
        `Embed:${item.shortcode}`,
        0
      );
      if (!res.ok) {
        return {
          ok: false,
          tripped: res.tripped,
          reason: res.reason,
          fixed,
          missed,
          total: batch.length,
          remaining: todo.length - (fixed + missed),
        };
      }

      const parsed = parseEmbedPayload(res.text, item.shortcode);
      const missIdx = item.media.findIndex((m) => m.missing_url && !m.embed_unavailable);
      if (parsed?.videoUrl) {
        const prev = missIdx >= 0 ? item.media[missIdx] : item.media[0];
        const prevThumb = prev?.thumbnail_url || prev?.url || parsed.thumb || null;
        const efgMeta = parseEfgMeta(parsed.videoUrl);

        const entry = { type: 'video', url: parsed.videoUrl, source: 'embed' };
        if (prevThumb) entry.thumbnail_url = prevThumb;
        if (parsed.width) entry.width = parsed.width;
        if (parsed.height) entry.height = parsed.height;
        if (prev?.cover_width || prev?.width) entry.cover_width = prev.cover_width || prev.width;
        if (prev?.cover_height || prev?.height) entry.cover_height = prev.cover_height || prev.height;
        Object.assign(entry, efgMeta);

        if (item.media.length === 1) item.media = [entry];
        else if (missIdx >= 0) item.media[missIdx] = entry;

        if (parsed.takenAt !== null) {
          item.taken_at = parsed.takenAt;
          item.taken_at_source = 'embed';
        }
        fixed++;
        scheduleSave();
      } else {
        if (missIdx >= 0) {
          item.media[missIdx].embed_unavailable = true;
        }
        missed++;
        scheduleSave();
        console.warn(`[IG Archiver] No video_url in embed, marked embed_unavailable for yt-dlp: ${item.shortcode}`);
      }

      if (i < batch.length - 1) await sleep(jitter(DETAIL_DELAY_MIN, DETAIL_DELAY_MAX));
    }

    return {
      ok: true,
      fixed,
      missed,
      total: batch.length,
      remaining: Math.max(0, todo.length - batch.length),
    };
  }

  async function startProfileFetch() {
    if (state.running) return;
    resetIfUserChanged();

    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      setStatus(getT().cooldownBeforeStart(remSec), 'warn', 'profile');
      updateUI();
      return;
    }

    const selected = ['posts', 'reels', 'tagged'].filter((k) => state.opts[k]);
    if (selected.length === 0 && !state.opts.hydrate) {
      setStatus(getT().needOne, 'warn', 'profile');
      updateUI();
      return;
    }

    const missing = selected.filter((k) => !state.gqlTemplates[k]);
    const ready = selected.filter((k) => !!state.gqlTemplates[k]);

    state.running = true;
    state.stopFlag = false;
    updateUI();

    let knownState = null;
    if (state.opts.incremental) {
      knownState = await fetchHubKnownState(state.username || getUsernameFromPath());
      for (const code of state.restoredKnownIds) knownState.ids.add(code);
    }

    const msgs = [];
    let tripped = false;
    for (const bucket of ready) {
      if (state.stopFlag) break;
      const r = await replayGraphQLBucket(bucket, knownState);
      if (!r.ok) {
        msgs.push(`${bucket}:${r.reason}`);
        if (r.tripped) {
          tripped = true;
          break;
        }
      } else if (r.incrementalStopped) {
        msgs.push(getT().bucketIncremental(bucket, r.addedNew || 0));
      } else if (r.skippedDone) {
        msgs.push(getT().bucketAll(bucket));
      } else {
        msgs.push(getT().bucketDone(bucket));
      }
    }
    if (!tripped && missing.length > 0) msgs.push(getT().waitingTab(missing.join('/')));

    if (!tripped && state.opts.hydrate && !state.stopFlag) {
      const hr = await hydrateViaEmbed(selected.length > 0 ? selected : ['posts', 'reels', 'tagged']);
      if (hr.total > 0) {
        msgs.push(getT().embedSummary(hr.fixed, hr.total, hr.missed, hr.remaining));
      } else {
        msgs.push(getT().noEmbedTodo);
      }
      if (!hr.ok && hr.reason) msgs.push(hr.reason);
    }

    state.running = false;
    const tone = tripped ? 'warn' : (missing.length > 0 && ready.length === 0 ? 'warn' : 'success');
    setStatus(state.stopFlag ? getT().stopped : (msgs.join(' | ') || getT().nothingToFetch), state.stopFlag ? 'warn' : tone, 'profile');
    updateUI();
  }

  async function startSavedFetch() {
    if (state.running) return;
    resetIfUserChanged();

    const remSec = getRemainingCooldownSec();
    if (remSec > 0) {
      setStatus(getT().cooldownBeforeStart(remSec), 'warn', 'saved');
      updateUI();
      return;
    }

    const routeInfo = getSavedRouteInfo();
    if (routeInfo.routeType !== 'collection' && routeInfo.routeType !== 'all_posts') {
      setStatus(getT().savedNoCol, 'warn', 'saved');
      updateUI();
      return;
    }

    const targetColId = routeInfo.routeType === 'collection' ? routeInfo.colId : null;
    const targetColName = targetColId ? (routeInfo.fallbackName || `collection_${targetColId}`) : 'all_saved';
    const tplKey = routeInfo.bucketKey || makeSavedBucketKey(targetColId);
    state.savedSendScope = 'current';

    let knownState = null;
    if (state.opts.incremental) {
      knownState = await fetchHubKnownState(state.username || getUsernameFromPath());
      for (const code of state.restoredKnownIds) knownState.ids.add(code);
    } else {
      // Full fetch: start clean for this exact folder so stale/removed items can never linger
      state.savedBuckets.delete(tplKey);
    }
    const tpl = buildDirectSavedRestTemplate(targetColId, targetColName);
    state.savedTemplates.set(tplKey, tpl);
    state.gqlTemplates.saved = tpl;

    state.running = true;
    state.stopFlag = false;
    updateUI();

    const res = await replaySavedRestBucket(tpl, knownState);

    let extraMsg = '';
    if (res.ok && !res.tripped && state.opts.hydrate && !state.stopFlag) {
      const hr = await hydrateViaEmbed(['saved']);
      if (hr.total > 0) {
        extraMsg = ' | ' + getT().embedSummary(hr.fixed, hr.total, hr.missed, hr.remaining);
      }
    }

    state.running = false;
    const t = getT();
    const curItems = getSavedItemsForSend('current');
    if (state.stopFlag) {
      setStatus(t.stopped, 'warn', 'saved');
    } else if (!res.ok) {
      setStatus(`saved: ${res.reason}`, res.tripped ? 'warn' : 'error', 'saved');
    } else if (curItems.size === 0) {
      setStatus(t.savedEmpty, 'warn', 'saved');
    } else {
      const label = tpl.collectionName || targetColName;
      const msg = res.incrementalStopped
        ? t.bucketIncremental(label, res.addedNew || 0)
        : t.savedDone(label, curItems.size);
      setStatus(msg + extraMsg, 'success', 'saved');
    }
    updateUI();
  }

  function mergeBuckets(mode = 'all') {
    const merged = new Map();
    const mapPairs = [];
    if (mode === 'saved') {
      mapPairs.push(['saved', getSavedItemsForSend()]);
    } else if (mode === 'profile') {
      if (state.opts.posts) mapPairs.push(['post', state.posts]);
      if (state.opts.reels) mapPairs.push(['reel', state.reels]);
      if (state.opts.tagged) mapPairs.push(['tagged', state.tagged]);
      mapPairs.push(['story', state.stories]);
    } else {
      mapPairs.push(['post', state.posts], ['reel', state.reels], ['tagged', state.tagged], ['story', state.stories]);
    }

    for (const [src, bucket] of mapPairs) {
      for (const [code, item] of bucket.entries()) {
        const existing = merged.get(code);
        if (!existing) {
          merged.set(code, { ...item, selected: item.selected !== false, sources: [src] });
        } else {
          if (!existing.sources.includes(src)) existing.sources.push(src);
          if (item.selected === false) existing.selected = false;
          if (!existing.caption && item.caption) existing.caption = item.caption;
          const cm = mergeCollections(existing.collections, existing.collection_name, item.collections, item.collection_name);
          existing.collection_name = cm.collection_name;
          existing.collections = cm.collections;
          if (itemQualityScore(item) > itemQualityScore(existing)) {
            const keepExactTs = isExactTs(existing) && !isExactTs(item);
            existing.media = item.media;
            if (!keepExactTs) {
              existing.taken_at = item.taken_at ?? existing.taken_at;
              existing.taken_at_source = item.taken_at_source ?? existing.taken_at_source;
            }
          } else if (isExactTs(item) && !isExactTs(existing)) {
            existing.taken_at = item.taken_at;
            existing.taken_at_source = item.taken_at_source;
          }
        }
      }
    }
    return merged;
  }

  function buildManifestPayload(cardMode = null) {
    syncSavedRouteAutoEnable();
    const mode = cardMode || state.activeCard;
    const username = state.username || getUsernameFromPath() || 'instagram_user';
    const merged = mergeBuckets(mode === 'saved' ? 'saved' : 'profile');
    const postsArr = Array.from(merged.values()).sort((a, b) => (b.taken_at || 0) - (a.taken_at || 0));
    const missingVideos = postsArr.reduce((s, p) => s + p.media.filter((m) => m.missing_url).length, 0);
    const embedUnavailable = postsArr.reduce((s, p) => s + p.media.filter((m) => m.embed_unavailable).length, 0);
    const missingDates = postsArr.filter((p) => p.taken_at === null).length;
    const estimatedDates = postsArr.filter((p) => p.taken_at_source === 'pk_estimated').length;

    const payload = {
      schema_version: 2,
      username,
      user_id: state.userId,
      expected_post_count: mode === 'saved' ? null : state.expectedPostCount,
      archive_mode: mode,
      included_buckets: mode === 'saved' ? ['saved'] : ['posts', 'reels', 'tagged'].filter((k) => state.opts[k]),
      counts: {
        posts: mode === 'profile' && state.opts.posts ? state.posts.size : 0,
        reels: mode === 'profile' && state.opts.reels ? state.reels.size : 0,
        tagged: mode === 'profile' && state.opts.tagged ? state.tagged.size : 0,
        saved: mode === 'saved' ? postsArr.length : 0,
        stories: mode === 'profile' ? state.stories.size : 0,
        unique_total: postsArr.length,
        missing_video_urls: missingVideos,
        embed_unavailable: embedUnavailable,
        missing_dates: missingDates,
        estimated_dates: estimatedDates,
      },
      exported_at: new Date().toISOString(),
      post_count: postsArr.length,
      media_count: postsArr.reduce((s, p) => s + p.media.length, 0),
      posts: postsArr,
    };
    return { username, mode, payload, postsArr, missingVideos, embedUnavailable };
  }

  function exportManifest() {
    const { username, mode, payload, postsArr, missingVideos, embedUnavailable } = buildManifestPayload();
    const t = getT();
    if (postsArr.length === 0) {
      setStatus(t.nothingToSend, 'warn', mode);
      updateUI();
      return;
    }
    setStatus(missingVideos > 0 ? t.exportedMissing(missingVideos, embedUnavailable) : t.exported(postsArr.length), 'success', mode);
    updateUI();

    const suffix = mode === 'saved' ? '_saved_manifest.json' : '_manifest.json';
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${username}${suffix}`;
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
    if (mode === 'saved') {
      const rInfo = getSavedRouteInfo();
      const cols = Array.from(new Set(postsArr.map((p) => p.collection_name).filter(Boolean)));
      console.log(`[IG Archiver] Sending saved manifest | route=${rInfo.bucketKey || 'overview'} scope=${state.savedSendScope} posts=${postsArr.length} cols=[${cols.join(', ')}]`);
    }
    setStatus(t.sendingHub, 'info', mode);
    updateUI();

    const onSuccess = (respText) => {
      try {
        const res = JSON.parse(respText);
        if (res.ok && res.hub_url) {
          setStatus(t.sentHub(postsArr.length), 'success');
          updateUI();
          mmhTransport.openHub(res.hub_url, 'ig_archiver_hub');
          return;
        }
      } catch (_) {}
      setStatus(mmhTransport.formatSendError(null, t === I18N.zh ? 'zh' : 'en', t.hubOffline), 'error');
      updateUI();
    };

    const onError = (r) => {
      setStatus(mmhTransport.formatSendError(r, t === I18N.zh ? 'zh' : 'en', t.hubOffline), 'error');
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
        const currentUser = state.username || getUsernameFromPath();
        if (data.username && currentUser && data.username.toLowerCase() !== currentUser.toLowerCase()) {
          if (!confirm(t.importConfirmUser(data.username, currentUser))) {
            return;
          }
        }
        if (!state.userId && data.user_id) state.userId = String(data.user_id);
        if (state.expectedPostCount === null && typeof data.expected_post_count === 'number') {
          state.expectedPostCount = data.expected_post_count;
        }
        const res = restorePostsIntoBuckets(data.posts);
        scheduleSave();
        setStatus(res.backfilledTs > 0 ? t.importedWithTs(res.total, res.backfilledTs) : t.imported(res.total));
        updateUI();
      } catch (err) {
        setStatus(t.importFailed(err.message));
        updateUI();
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  // ---- UI (v2.11.0 Two-Card Sliding Deck: Card 1 Profile <-> Card 2 Personal Saves) ----
  let uiBox = null;
  let bodyWrap = null;
  let titleEl = null;
  let summaryPillEl = null;
  let tabProfileBtn = null;
  let tabSavedBtn = null;
  let slideArrowBtn = null;
  let statusEl = null;
  let cardTrack = null;

  let countEl = null;
  let runBtn = null;
  let hubBtn = null;
  let optPostsSpan = null;
  let optReelsSpan = null;
  let optTaggedSpan = null;
  let optIncSpan = null;
  let optIncLbl = null;
  let optIncCb = null;
  let optIncSavedSpan = null;
  let optIncSavedLbl = null;
  let optIncSavedCb = null;
  let gapNoticeWrap = null;
  let gapNoticeBtn = null;
  let gapNoticeBody = null;

  let savedMetaEl = null;
  let scopeCurBtn = null;
  let scopeAllBtn = null;
  let savedRunBtn = null;
  let savedHubBtn = null;

  let moreToggleBtn = null;
  let moreDrawer = null;
  let exportBtn = null;
  let importBtn = null;
  let clearBtn = null;
  let tplEl = null;
  let langBtn = null;
  let minBtn = null;
  let embedLabelNode = null;
  let batchLabelNode = null;
  let batchInput = null;
  let fileInput = null;

  function makeCheckbox(labelText, key) {
    const lbl = document.createElement('label');
    lbl.style.cssText = 'display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-size:12px;user-select:none;white-space:nowrap;color:#e5e7eb;';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = state.opts[key];
    cb.style.cssText = 'accent-color:#3b82f6;cursor:pointer;margin:0;';
    cb.onchange = () => { state.opts[key] = cb.checked; updateUI(); };
    const span = document.createElement('span');
    span.textContent = labelText;
    lbl.append(cb, span);
    return { lbl, span, cb };
  }

  function toggleLang() {
    state.lang = state.lang === 'zh' ? 'en' : 'zh';
    try {
      localStorage.setItem(LANG_KEY, state.lang);
    } catch (_) {}
    if (!state.running && getRemainingCooldownSec() === 0) {
      setStatus(getT().ready, 'info', 'profile');
      state.savedStatusText = '';
    }
    updateUI();
  }

  function setActiveCard(card) {
    state.activeCard = card === 'saved' ? 'saved' : 'profile';
    updateUI();
  }

  function applyStatusStyle(el, tone) {
    const styles = {
      info:    { bg: 'rgba(59,130,246,0.16)',  border: 'rgba(59,130,246,0.45)',  color: '#93c5fd' },
      success: { bg: 'rgba(22,163,74,0.18)',   border: 'rgba(34,197,94,0.5)',    color: '#86efac' },
      warn:    { bg: 'rgba(245,158,11,0.18)',  border: 'rgba(245,158,11,0.55)',  color: '#fcd34d' },
      error:   { bg: 'rgba(220,38,38,0.2)',    border: 'rgba(248,113,113,0.55)', color: '#fca5a5' },
    };
    const s = styles[tone] || styles.info;
    el.style.background = s.bg;
    el.style.borderColor = s.border;
    el.style.color = s.color;
  }

  function ensureUI() {
    if (uiBox || !document.body) return;
    uiBox = document.createElement('div');
    uiBox.id = 'ig-archiver-panel';
    if (mmhTransport.isPanelHidden()) uiBox.style.display = 'none';
    mmhTransport.onPanelVisibility((hidden) => {
      if (uiBox) uiBox.style.display = hidden ? 'none' : '';
    });
    uiBox.style.cssText = [
      'position:fixed',
      'right:16px',
      'bottom:16px',
      'z-index:999999',
      'background:rgba(18,20,26,0.96)',
      'color:#f1f5f9',
      'padding:11px 13px',
      'border-radius:12px',
      'font:12px/1.45 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif',
      'box-shadow:0 8px 28px rgba(0,0,0,0.55)',
      'display:flex',
      'flex-direction:column',
      'gap:8px',
      'width:335px',
      'max-width:calc(100vw - 24px)',
      'backdrop-filter:blur(8px)',
      'border:1px solid rgba(255,255,255,0.14)',
    ].join(';');

    const headRow = document.createElement('div');
    headRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';

    const titleWrap = document.createElement('div');
    titleWrap.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;flex:1;';

    titleEl = document.createElement('span');
    titleEl.style.cssText = 'font-weight:700;font-size:13px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:120px;';

    summaryPillEl = document.createElement('span');
    summaryPillEl.style.cssText = 'font-size:11px;font-weight:600;padding:2px 7px;border-radius:999px;background:rgba(59,130,246,0.2);border:1px solid rgba(59,130,246,0.45);color:#bfdbfe;white-space:nowrap;';

    titleWrap.append(titleEl, summaryPillEl);

    const headBtns = document.createElement('div');
    headBtns.style.cssText = 'display:flex;align-items:center;gap:4px;flex-shrink:0;';

    langBtn = document.createElement('button');
    langBtn.style.cssText = 'border:1px solid rgba(255,255,255,0.22);background:#262b36;color:#e5e7eb;cursor:pointer;font-size:10px;padding:2px 6px;border-radius:5px;';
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

    // Card Switcher Bar (Segmented Tabs + Slide Arrow)
    const switcherRow = document.createElement('div');
    switcherRow.style.cssText = 'display:flex;align-items:center;gap:5px;';

    const segWrap = document.createElement('div');
    segWrap.style.cssText = 'display:flex;flex:1;background:#11141c;border:1px solid #2b3242;border-radius:8px;padding:2px;gap:2px;';

    tabProfileBtn = document.createElement('button');
    tabProfileBtn.style.cssText = 'flex:1;border:none;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;transition:background 0.15s,color 0.15s;';
    tabProfileBtn.onclick = () => setActiveCard('profile');

    tabSavedBtn = document.createElement('button');
    tabSavedBtn.style.cssText = 'flex:1;border:none;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;transition:background 0.15s,color 0.15s;';
    tabSavedBtn.onclick = () => setActiveCard('saved');

    segWrap.append(tabProfileBtn, tabSavedBtn);

    slideArrowBtn = document.createElement('button');
    slideArrowBtn.style.cssText = 'width:26px;height:26px;border:1px solid #2b3242;border-radius:8px;background:#1c212d;color:#cbd5e1;cursor:pointer;font-size:13px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;';
    slideArrowBtn.onclick = () => setActiveCard(state.activeCard === 'profile' ? 'saved' : 'profile');

    switcherRow.append(segWrap, slideArrowBtn);

    // Prominent Top Status Banner
    statusEl = document.createElement('div');
    statusEl.style.cssText = 'font-size:12px;font-weight:500;padding:7px 9px;border-radius:8px;border:1px solid rgba(59,130,246,0.45);word-break:break-word;line-height:1.4;';

    // Sliding Viewport
    const viewport = document.createElement('div');
    viewport.style.cssText = 'overflow:hidden;width:100%;';

    cardTrack = document.createElement('div');
    cardTrack.style.cssText = 'display:flex;width:200%;transition:transform 0.24s cubic-bezier(0.22,1,0.36,1);';

    // Card 1: Profile
    const cardProfile = document.createElement('div');
    cardProfile.style.cssText = 'width:50%;flex-shrink:0;display:flex;flex-direction:column;gap:8px;padding-right:2px;';

    countEl = document.createElement('div');
    countEl.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;font-size:11px;color:#cbd5e1;';

    const optRow = document.createElement('div');
    optRow.style.cssText = 'display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:2px 0;';
    const cbPosts = makeCheckbox('Posts', 'posts');
    const cbReels = makeCheckbox('Reels', 'reels');
    const cbTagged = makeCheckbox('Tagged', 'tagged');
    const cbInc = makeCheckbox('New only', 'incremental');
    optPostsSpan = cbPosts.span;
    optReelsSpan = cbReels.span;
    optTaggedSpan = cbTagged.span;
    optIncSpan = cbInc.span;
    optIncLbl = cbInc.lbl;
    optIncCb = cbInc.cb;
    optRow.append(cbPosts.lbl, cbReels.lbl, cbTagged.lbl, cbInc.lbl);

    const btnRowProfile = document.createElement('div');
    btnRowProfile.style.cssText = 'display:flex;gap:7px;';

    runBtn = document.createElement('button');
    runBtn.style.cssText = 'flex:1;padding:7px 10px;border:none;border-radius:8px;background:#2563eb;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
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

    // Transparent Count-Gap Explanation Banner (shown when IG feed ends below header count)
    gapNoticeWrap = document.createElement('div');
    gapNoticeWrap.style.cssText = 'display:none;flex-direction:column;gap:4px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.38);border-radius:8px;padding:6px 8px;';

    gapNoticeBtn = document.createElement('button');
    gapNoticeBtn.style.cssText = 'background:transparent;border:none;color:#fcd34d;font-size:11px;font-weight:600;text-align:left;cursor:pointer;padding:0;line-height:1.35;';
    gapNoticeBtn.onclick = () => {
      state.gapNoticeOpen = !state.gapNoticeOpen;
      updateUI();
    };

    gapNoticeBody = document.createElement('div');
    gapNoticeBody.style.cssText = 'display:none;font-size:11px;color:#e2e8f0;line-height:1.45;padding-top:4px;border-top:1px solid rgba(245,158,11,0.22);';

    gapNoticeWrap.append(gapNoticeBtn, gapNoticeBody);
    cardProfile.append(countEl, optRow, btnRowProfile, gapNoticeWrap);

    // Card 2: Personal Saves
    const cardSaved = document.createElement('div');
    cardSaved.style.cssText = 'width:50%;flex-shrink:0;display:flex;flex-direction:column;gap:8px;padding-left:2px;';

    savedMetaEl = document.createElement('div');
    savedMetaEl.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;font-size:11px;color:#ddd6fe;';

    const scopeRow = document.createElement('div');
    scopeRow.style.cssText = 'display:flex;gap:6px;align-items:center;';

    scopeCurBtn = document.createElement('button');
    scopeCurBtn.style.cssText = 'flex:1.3;padding:5px 7px;border-radius:7px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    scopeCurBtn.onclick = () => {
      state.savedSendScope = 'current';
      updateUI();
    };

    scopeAllBtn = document.createElement('button');
    scopeAllBtn.style.cssText = 'flex:0.85;padding:5px 7px;border-radius:7px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;';
    scopeAllBtn.onclick = () => {
      state.savedSendScope = 'all_cached';
      updateUI();
    };
    scopeRow.append(scopeCurBtn, scopeAllBtn);

    const btnRowSaved = document.createElement('div');
    btnRowSaved.style.cssText = 'display:flex;gap:7px;';

    savedRunBtn = document.createElement('button');
    savedRunBtn.style.cssText = 'flex:1;padding:7px 10px;border:none;border-radius:8px;background:#2563eb;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    savedRunBtn.onclick = () => {
      if (state.running) {
        state.stopFlag = true;
        setStatus(getT().stopping, 'warn', 'saved');
        updateUI();
      } else {
        startSavedFetch();
      }
    };

    savedHubBtn = document.createElement('button');
    savedHubBtn.style.cssText = 'flex:1.15;padding:7px 10px;border:none;border-radius:8px;background:#7c3aed;color:#fff;cursor:pointer;font-weight:600;font-size:12px;';
    savedHubBtn.onclick = () => sendToHub('saved');

    const savedOptRow = document.createElement('div');
    savedOptRow.style.cssText = 'display:flex;align-items:center;gap:8px;';
    const cbIncSaved = makeCheckbox('New only', 'incremental');
    optIncSavedSpan = cbIncSaved.span;
    optIncSavedLbl = cbIncSaved.lbl;
    optIncSavedCb = cbIncSaved.cb;
    savedOptRow.append(cbIncSaved.lbl);

    btnRowSaved.append(savedRunBtn, savedHubBtn);
    cardSaved.append(savedMetaEl, scopeRow, savedOptRow, btnRowSaved);

    cardTrack.append(cardProfile, cardSaved);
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

    batchInput = document.createElement('input');
    batchInput.type = 'number';
    batchInput.min = '0';
    batchInput.step = '5';
    batchInput.value = String(state.opts.embedBatch);
    batchInput.style.cssText = 'width:46px;padding:2px 4px;font-size:11px;border:1px solid #475569;border-radius:5px;background:#1e2430;color:#eee;text-align:center;';
    batchInput.onchange = () => {
      const v = parseInt(batchInput.value, 10);
      state.opts.embedBatch = Number.isFinite(v) && v >= 0 ? v : 0;
      batchInput.value = String(state.opts.embedBatch);
    };

    const embedCb = makeCheckbox('', 'hydrate');
    embedLabelNode = embedCb.span;
    batchLabelNode = document.createElement('span');
    batchLabelNode.style.cssText = 'font-size:11px;color:#94a3b8;';

    const embedWrap = document.createElement('div');
    embedWrap.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;';
    embedWrap.append(embedCb.lbl, batchLabelNode, batchInput);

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
      if (state.activeCard === 'saved') {
        const rInfo = getSavedRouteInfo();
        if ((rInfo.routeType === 'collection' || rInfo.routeType === 'all_posts') && rInfo.bucketKey) {
          const bName = state.savedBuckets.get(rInfo.bucketKey)?.name || rInfo.fallbackName || 'all_saved';
          state.savedBuckets.delete(rInfo.bucketKey);
          const tpl = state.savedTemplates.get(rInfo.bucketKey);
          if (tpl) {
            tpl.lastCursor = null;
            tpl.hasNextPage = true;
            tpl.restartFromStart = true;
            tpl.fullSweepDone = false;
          }
          scheduleSave();
          setStatus(getT().savedClearedCol(bName), 'info', 'saved');
        } else {
          state.savedBuckets.clear();
          for (const tpl of state.savedTemplates.values()) {
            tpl.lastCursor = null;
            tpl.hasNextPage = true;
            tpl.restartFromStart = true;
            tpl.fullSweepDone = false;
          }
          if (state.gqlTemplates.saved) {
            state.gqlTemplates.saved.lastCursor = null;
            state.gqlTemplates.saved.hasNextPage = true;
            state.gqlTemplates.saved.restartFromStart = true;
            state.gqlTemplates.saved.fullSweepDone = false;
          }
          scheduleSave();
          setStatus(getT().savedCleared, 'info', 'saved');
        }
      } else {
        for (const b of ['posts', 'reels', 'tagged', 'stories']) state[b].clear();
        for (const k of ['posts', 'reels', 'tagged']) {
          const tpl = state.gqlTemplates[k];
          if (tpl) {
            tpl.lastCursor = null;
            tpl.hasNextPage = true;
            tpl.restartFromStart = true;
            tpl.fullSweepDone = false;
          }
        }
        if (getTotalCachedSavedCount() === 0 && state.username) {
          await idbDelete(state.username);
        } else {
          scheduleSave();
        }
        setStatus(getT().profileCleared, 'info', 'profile');
      }
      updateUI();
    };
    btnRow2.append(exportBtn, importBtn, clearBtn);

    tplEl = document.createElement('div');
    tplEl.style.cssText = 'font-size:10px;color:#64748b;font-family:ui-monospace,SFMono-Regular,monospace;';

    moreDrawer.append(embedWrap, btnRow2, tplEl);
    bodyWrap.append(switcherRow, statusEl, viewport, moreToggleBtn, moreDrawer, fileInput);
    uiBox.append(headRow, bodyWrap);
    document.body.appendChild(uiBox);
    updateUI();
  }

  function updateUI() {
    ensureUI();
    if (!titleEl) return;
    const t = getT();
    const user = state.username || getUsernameFromPath() || '—';
    const isSavedCard = state.activeCard === 'saved';

    if (cardTrack) {
      cardTrack.style.transform = isSavedCard ? 'translateX(-50%)' : 'translateX(0%)';
    }
    if (tabProfileBtn && tabSavedBtn) {
      tabProfileBtn.textContent = t.tabCardProfile;
      const totalSavedCnt = getTotalCachedSavedCount();
      tabSavedBtn.textContent = totalSavedCnt > 0 ? `${t.tabCardSaved} (${totalSavedCnt})` : t.tabCardSaved;
      tabProfileBtn.style.background = !isSavedCard ? '#2563eb' : 'transparent';
      tabProfileBtn.style.color = !isSavedCard ? '#fff' : '#94a3b8';
      tabSavedBtn.style.background = isSavedCard ? '#7c3aed' : 'transparent';
      tabSavedBtn.style.color = isSavedCard ? '#fff' : '#94a3b8';
    }
    if (slideArrowBtn) {
      slideArrowBtn.textContent = isSavedCard ? '‹' : '›';
      slideArrowBtn.title = isSavedCard ? t.slideToProfileTitle : t.slideToSavedTitle;
    }

    titleEl.textContent = `@${user}`;
    if (isSavedCard) {
      const routeInfo = getSavedRouteInfo();
      const inFolder = routeInfo.routeType === 'collection';
      const inAllPosts = routeInfo.routeType === 'all_posts';
      const canFetchHere = inFolder || inAllPosts;

      const curFolderItems = canFetchHere ? getSavedItemsForSend('current') : new Map();
      const mergedSaved = mergeBuckets('saved');
      let savedMedia = 0;
      for (const p of mergedSaved.values()) savedMedia += p.media.length;

      const totalSavedAll = getTotalCachedSavedCount();
      const nonEmptyColCount = getNonEmptySavedBucketCount();

      summaryPillEl.textContent = t.savedSummaryPill(mergedSaved.size, savedMedia);
      summaryPillEl.style.background = 'rgba(124,58,237,0.22)';
      summaryPillEl.style.borderColor = 'rgba(139,92,246,0.5)';
      summaryPillEl.style.color = '#ddd6fe';

      const savedPills = [];
      if (inFolder) {
        savedPills.push(`📁 ${routeInfo.fallbackName} (${curFolderItems.size})`);
      } else if (inAllPosts) {
        savedPills.push(t.savedBadgeAllPosts + (curFolderItems.size > 0 ? ` (${curFolderItems.size})` : ''));
      } else {
        savedPills.push(t.savedBadgeOverview);
      }
      if (totalSavedAll > curFolderItems.size) {
        savedPills.push(t.savedColsPill(nonEmptyColCount || 1) + ` · ${totalSavedAll}`);
      }
      savedMetaEl.innerHTML = savedPills
        .map((txt) => `<span style="background:#1f1c2e;border:1px solid #3c3258;padding:2px 7px;border-radius:6px;">${txt}</span>`)
        .join('');

      const showScopeToggle = canFetchHere && nonEmptyColCount > 1 && totalSavedAll > curFolderItems.size;
      if (scopeCurBtn && scopeAllBtn) {
        if (showScopeToggle) {
          const curName = inFolder ? routeInfo.fallbackName : 'All Posts';
          scopeCurBtn.style.display = 'block';
          scopeAllBtn.style.display = 'block';
          scopeCurBtn.textContent = t.savedScopeCurrent(curName, curFolderItems.size);
          scopeCurBtn.title = curName;
          const curOn = state.savedSendScope === 'current';
          scopeCurBtn.style.background = curOn ? 'rgba(124,58,237,0.28)' : '#1a1e28';
          scopeCurBtn.style.border = `1px solid ${curOn ? '#8b5cf6' : '#2e3545'}`;
          scopeCurBtn.style.color = curOn ? '#f3e8ff' : '#94a3b8';

          scopeAllBtn.textContent = t.savedScopeAllCached(totalSavedAll);
          const allOn = state.savedSendScope === 'all_cached';
          scopeAllBtn.style.background = allOn ? 'rgba(124,58,237,0.28)' : '#1a1e28';
          scopeAllBtn.style.border = `1px solid ${allOn ? '#8b5cf6' : '#2e3545'}`;
          scopeAllBtn.style.color = allOn ? '#f3e8ff' : '#94a3b8';
        } else {
          scopeCurBtn.style.display = 'none';
          scopeAllBtn.style.display = 'none';
        }
      }
    } else {
      const mergedProfile = mergeBuckets('profile');
      let mediaCount = 0;
      for (const p of mergedProfile.values()) mediaCount += p.media.length;
      summaryPillEl.textContent = t.summaryPill(mergedProfile.size, mediaCount);
      summaryPillEl.style.background = 'rgba(59,130,246,0.2)';
      summaryPillEl.style.borderColor = 'rgba(59,130,246,0.45)';
      summaryPillEl.style.color = '#bfdbfe';
    }

    if (!isSavedCard && state.username) {
      const pathUser = (typeof location !== 'undefined' && location.pathname ? location.pathname.split('/').filter(Boolean)[0] : '') || '';
      if (!pathUser || pathUser.toLowerCase() === state.username.toLowerCase()) {
        const hc = parsePostCountFromHeader(document);
        if (hc !== null && (state.expectedPostCount === null || hc > state.expectedPostCount)) {
          state.expectedPostCount = hc;
        }
      }
    }
    const pTotal = state.expectedPostCount !== null ? `/${state.expectedPostCount}` : '';
    const pillItems = [
      { txt: `${t.statPosts} ${state.posts.size}${pTotal}`, on: !!state.opts.posts },
      { txt: `${t.statReels} ${state.reels.size}`, on: !!state.opts.reels },
      { txt: `${t.statTagged} ${state.tagged.size}`, on: !!state.opts.tagged },
    ];
    if (state.stories.size > 0) pillItems.push({ txt: `${t.statStories} ${state.stories.size}`, on: true });
    countEl.innerHTML = pillItems
      .map(({ txt, on }) =>
        `<span style="background:#1e232e;border:1px ${on ? 'solid #2e3545' : 'dashed #334155'};padding:2px 7px;border-radius:6px;opacity:${on ? '1' : '0.45'};">${txt}</span>`
      )
      .join('');

    const fmtTpl = (tpl) => (!tpl ? '-' : tpl.restartFromStart ? '⟳' : tpl.hasNextPage ? '✓' : t.tplDone);
    const tp = fmtTpl(state.gqlTemplates.posts);
    const tr = fmtTpl(state.gqlTemplates.reels);
    const tt = fmtTpl(state.gqlTemplates.tagged);
    const tsv = fmtTpl(state.gqlTemplates.saved);
    const filtSuffix = state.filteredCount > 0 ? ` | Filtered:${state.filteredCount}` : '';
    tplEl.textContent = t.tplLine(tp, tr, tt, tsv, state.gqlSeenCount, state.userId || t.uidPending) + filtSuffix;

    if (langBtn) {
      langBtn.textContent = state.lang === 'zh' ? 'EN' : '中文';
      langBtn.title = t.toggleLangTitle;
    }
    if (minBtn) minBtn.title = t.collapseTitle;
    if (optPostsSpan) optPostsSpan.textContent = t.statPosts;
    if (optReelsSpan) optReelsSpan.textContent = t.statReels;
    if (optTaggedSpan) optTaggedSpan.textContent = t.statTagged;
    if (optIncSpan) optIncSpan.textContent = t.optIncremental;
    if (optIncLbl) optIncLbl.title = t.optIncrementalTitle;
    if (optIncCb) optIncCb.checked = !!state.opts.incremental;
    if (optIncSavedSpan) optIncSavedSpan.textContent = t.optIncremental;
    if (optIncSavedLbl) optIncSavedLbl.title = t.optIncrementalTitle;
    if (optIncSavedCb) optIncSavedCb.checked = !!state.opts.incremental;
    if (embedLabelNode) embedLabelNode.textContent = t.embedLabel;
    if (batchLabelNode) batchLabelNode.textContent = t.batchLabel;
    if (batchInput) batchInput.title = t.batchTitle;
    if (hubBtn) hubBtn.textContent = t.btnSendHub;
    if (savedHubBtn) savedHubBtn.textContent = t.btnSendHub;
    if (moreToggleBtn) moreToggleBtn.textContent = state.showMore ? t.moreOpen : t.moreClosed;
    if (exportBtn) exportBtn.textContent = t.btnExport;
    if (importBtn) importBtn.textContent = t.btnImport;
    if (clearBtn) clearBtn.textContent = t.btnClear;

    const remSec = getRemainingCooldownSec();
    if (!state.running && remSec > 0) {
      statusEl.textContent = t.cooldownMsg(remSec);
      applyStatusStyle(statusEl, 'warn');
    } else if (isSavedCard) {
      if (state.savedStatusText) {
        statusEl.textContent = state.savedStatusText;
        applyStatusStyle(statusEl, state.savedStatusTone || 'info');
      } else {
        const routeInfo = getSavedRouteInfo();
        if (routeInfo.routeType === 'collection') {
          statusEl.textContent = t.savedReadyCol(routeInfo.fallbackName);
          applyStatusStyle(statusEl, 'info');
        } else if (routeInfo.routeType === 'all_posts') {
          statusEl.textContent = t.savedReadyAllPosts;
          applyStatusStyle(statusEl, 'info');
        } else {
          statusEl.textContent = t.savedNeedOpenFolder;
          applyStatusStyle(statusEl, 'warn');
        }
      }
    } else {
      const hasProfileTpl = !!(state.gqlTemplates.posts || state.gqlTemplates.reels || state.gqlTemplates.tagged);
      if (!state.running && !hasProfileTpl && state.statusText === t.ready) {
        statusEl.textContent = t.hintScroll;
        applyStatusStyle(statusEl, 'info');
      } else {
        statusEl.textContent = state.statusText;
        applyStatusStyle(statusEl, state.statusTone || 'info');
      }
    }

    const styleFetchBtn = (btn, idleLabel) => {
      if (!btn) return;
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
        btn.style.background = '#2563eb';
        btn.disabled = false;
      }
    };
    styleFetchBtn(runBtn, t.btnFetchProfile);
    styleFetchBtn(savedRunBtn, t.btnFetchSaved);
    if (savedRunBtn && !state.running && remSec === 0) {
      const rInfo = getSavedRouteInfo();
      const canFetchSaved = rInfo.routeType === 'collection' || rInfo.routeType === 'all_posts';
      savedRunBtn.disabled = !canFetchSaved;
      savedRunBtn.style.opacity = canFetchSaved ? '1' : '0.45';
      savedRunBtn.style.cursor = canFetchSaved ? 'pointer' : 'not-allowed';
    }

    // Show transparent count-gap / mismatch explanation if Posts finished (hasNextPage=false)
    if (gapNoticeWrap && gapNoticeBtn && gapNoticeBody) {
      const pTpl = state.gqlTemplates.posts;
      const postsFinished = !!pTpl && !pTpl.hasNextPage && !state.running;
      // Count unique own posts + reels (excluding tagged)
      const ownCodes = new Set([...state.posts.keys(), ...state.reels.keys()]);
      const gotOwn = ownCodes.size;
      const exp = state.expectedPostCount;
      const hasExp = typeof exp === 'number' && exp > 0;
      const diff = hasExp ? exp - gotOwn : 0;
      const hasAnyMismatch = hasExp && (diff !== 0 || state.posts.size !== exp);

      if (postsFinished && hasAnyMismatch) {
        const rTpl = state.gqlTemplates.reels;
        const reelsUnfetched = !rTpl || (rTpl.hasNextPage && !rTpl.fullSweepDone);
        gapNoticeWrap.style.display = 'flex';
        if (diff > 0 && reelsUnfetched) {
          gapNoticeWrap.style.background = 'rgba(245,158,11,0.12)';
          gapNoticeWrap.style.borderColor = 'rgba(245,158,11,0.38)';
          gapNoticeBtn.style.color = '#fcd34d';
          gapNoticeBody.style.borderTopColor = 'rgba(245,158,11,0.22)';
        } else {
          gapNoticeWrap.style.background = 'rgba(148,163,184,0.12)';
          gapNoticeWrap.style.borderColor = 'rgba(148,163,184,0.32)';
          gapNoticeBtn.style.color = '#cbd5e1';
          gapNoticeBody.style.borderTopColor = 'rgba(148,163,184,0.2)';
        }
        if (diff > 0) {
          gapNoticeBtn.textContent = state.gapNoticeOpen
            ? t.gapTitleOpen(gotOwn, exp, diff)
            : t.gapTitle(gotOwn, exp, diff);
        } else {
          gapNoticeBtn.textContent = state.gapNoticeOpen
            ? t.gapTitleMismatchOpen(gotOwn, state.posts.size, exp, state.reels.size)
            : t.gapTitleMismatch(gotOwn, state.posts.size, exp, state.reels.size);
        }
        gapNoticeBody.style.display = state.gapNoticeOpen ? 'block' : 'none';
        if (state.gapNoticeOpen) {
          const lines = [];
          if (diff > 0 && reelsUnfetched) lines.push(t.gapReasonReels);
          else if (state.reels.size > 0 || state.posts.size !== exp) lines.push(t.gapReasonReelsOverlap);
          lines.push(t.gapReasonIg);
          lines.push(t.gapReasonFooter);
          gapNoticeBody.innerHTML = lines.map((l) => `<div style="margin-bottom:3px;">${l}</div>`).join('');
        }
      } else {
        gapNoticeWrap.style.display = 'none';
      }
    }
  }

  if (typeof globalThis !== 'undefined' && typeof globalThis.__IG_ARCHIVER_EXPOSE__ === 'function') {
    globalThis.__IG_ARCHIVER_EXPOSE__({
      I18N,
      state,
      shouldStopIncrementalPage,
      isKnownIgItem,
      parsePostItem,
      buildManifestPayload,
      setCursorOnVariables,
      createPageLoopGuard,
      scanDocForProfileAndInitialPosts,
    });
  }

  if (typeof document !== 'undefined') {
    resetIfUserChanged();
    syncSavedRouteAutoEnable();
    document.addEventListener('DOMContentLoaded', () => {
      resetIfUserChanged();
      syncSavedRouteAutoEnable();
      ensureUI();
      const u = getUsernameFromPath();
      if (u) {
        scanDocForProfileAndInitialPosts(document, u);
        updateUI();
        setTimeout(() => {
          if (state.username === u) {
            scanDocForProfileAndInitialPosts(document, u);
            updateUI();
          }
        }, 1500);
      }
    });

    let lastUrl = location.href;
    setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        resetIfUserChanged();
        syncSavedRouteAutoEnable();
        updateUI();
      } else if (!uiBox && document.body) {
        ensureUI();
      } else if (!state.running && getRemainingCooldownSec() > 0) {
        updateUI();
      }
    }, 1000);
  }
})();
