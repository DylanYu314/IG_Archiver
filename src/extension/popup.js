(function () {
  'use strict';

  const extApi = typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;
  if (!extApi) return;

  const REGIONAL_ORIGINS = [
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
  ];

  const I18N = {
    zh: {
      langBtn: 'EN',
      brandSub: '本地优先媒体归档插件',
      checking: '正在初始化...',
      onlineDesktop: (v) => `桌面增强模式在线 (v${v})`,
      onlineWeb: (v) => `本地总控台增强模式 (v${v})`,
      standaloneReady: '纯插件独立模式就绪',
      standaloneHint: (n) =>
        n > 0
          ? `无需后台服务：已缓存 ${n} 份抓取清单，点击下方直接筛选并下载到本地。`
          : '无需后台或命令行：在支持页面抓取后自动打开内置筛选下载页。',
      onlineHint: (jobs) => (jobs > 0 ? `当前有 ${jobs} 个后台下载任务运行中` : '已联动本地增强引擎（解锁 1080p yt-dlp 与 Ugoira MP4）'),
      openHubDesktop: '打开本地总控台',
      openPickerStandalone: '打开内置筛选下载页',
      tabSection: '当前标签页',
      unsupportedSite: '非采集站点（打开支持站点即可使用悬浮面板）',
      siteSupported: (label) => `已就绪 · ${label}`,
      hidePanel: '隐藏悬浮面板',
      showPanel: '显示悬浮面板',
      optSection: '区域域名扩展权限（可选）',
      regionalGranted: '已授权常用区域域名（co.uk / jp / de / ca / fr / au 等）。',
      regionalNeeded: '如浏览器自动跳转到区域域名（如 pinterest.jp / pinterest.co.uk），可点此按需授权。',
      grantRegional: '一键启用区域域名支持',
      regionalEnabledBtn: '✓ 已启用区域域名',
      privacyFoot: '100% 本地运行 · 零统计上报 · 零 Cookie 上传',
      pillStandalone: '浏览器直下 ✓',
      pillPixivDnr: 'Pixiv 原图 ✓',
      pillOptionalDesktop: '本地增强服务：未运行',
      supportLabel: '支持作者:',
      afdianText: '⚡ 爱发电',
    },
    en: {
      langBtn: '中文',
      brandSub: 'Local-First Media Archiver',
      checking: 'Initializing...',
      onlineDesktop: (v) => `Desktop Companion Active (v${v})`,
      onlineWeb: (v) => `Local Hub Companion Active (v${v})`,
      standaloneReady: 'Standalone Extension Ready',
      standaloneHint: (n) =>
        n > 0
          ? `Zero backend needed: ${n} captured manifest(s) ready to pick & download.`
          : 'Zero backend needed: capture on any supported page to pick & download directly in your browser.',
      onlineHint: (jobs) => (jobs > 0 ? `${jobs} background download job(s) running` : 'Connected to local companion (yt-dlp 1080p & ffmpeg Ugoira MP4 unlocked)'),
      openHubDesktop: 'Open Local Control Hub',
      openPickerStandalone: 'Open Built-in Picker',
      tabSection: 'Current Tab',
      unsupportedSite: 'Not a supported capture page',
      siteSupported: (label) => `Active · ${label}`,
      hidePanel: 'Hide Panel',
      showPanel: 'Show Panel',
      optSection: 'Regional Domains (Optional)',
      regionalGranted: 'Regional domains enabled (co.uk / jp / de / ca / fr / au, etc.).',
      regionalNeeded: 'If your browser redirects to a regional domain (e.g., .co.uk or .jp), grant optional access here.',
      grantRegional: 'Enable Regional Domains',
      regionalEnabledBtn: '✓ Regional Domains Enabled',
      privacyFoot: '100% local · Zero telemetry · Zero cookies uploaded',
      pillStandalone: 'Browser Downloads ✓',
      pillPixivDnr: 'Pixiv Originals ✓',
      pillOptionalDesktop: 'Local Companion: Optional',
      supportLabel: 'Support:',
      afdianText: '⚡ Afdian',
    },
  };

  let lang = (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  let currentTab = null;
  let currentPlatform = null;
  let statusData = null;

  const $ = (id) => document.getElementById(id);
  const t = () => I18N[lang] || I18N.en;

  function detectPlatformFromUrl(urlStr) {
    try {
      const h = new URL(urlStr).hostname.toLowerCase();
      if (h === 'www.instagram.com') return { id: 'instagram', label: 'Instagram' };
      if (h === 'x.com' || h === 'twitter.com') return { id: 'x', label: 'X / Twitter' };
      if (h === 'www.pixiv.net') return { id: 'pixiv', label: 'Pixiv' };
      if (/^(?:www|[a-z]{2})\.pinterest\./i.test(h)) return { id: 'pinterest', label: 'Pinterest' };
    } catch (_) {}
    return null;
  }

  function render() {
    const tr = t();
    $('langBtn').textContent = tr.langBtn;
    $('brandSub').textContent = tr.brandSub;
    $('tabSectionLabel').textContent = tr.tabSection;
    $('optSectionLabel').textContent = tr.optSection;
    $('privacyFoot').textContent = tr.privacyFoot;
    if ($('supportLabel')) $('supportLabel').textContent = tr.supportLabel;
    if ($('afdianLink')) $('afdianLink').textContent = tr.afdianText;

    const dot = $('hubDot');
    const envRow = $('envPills');
    envRow.innerHTML = '';

    if (!statusData) {
      dot.className = 'dot';
      $('hubStatusText').textContent = tr.checking;
      $('hubHint').textContent = '';
      $('openHubBtn').textContent = tr.openPickerStandalone;
    } else if (statusData.hubOnline && statusData.health) {
      const h = statusData.health;
      dot.className = 'dot online';
      $('hubStatusText').textContent = h.desktop_mode
        ? tr.onlineDesktop(h.hub_version || '3.5')
        : tr.onlineWeb(h.hub_version || '3.5');
      $('hubHint').textContent = tr.onlineHint(Number(h.running_jobs) || 0);
      $('openHubBtn').textContent = tr.openHubDesktop;
      const env = h.env || {};
      const pills = [
        [`Python ${env.python || '✓'}`, true],
        [`yt-dlp ${env.ytdlp ? '✓' : '✗'}`, !!env.ytdlp],
        [`ffmpeg ${env.ffmpeg ? '✓' : '✗'}`, !!env.ffmpeg],
      ];
      for (const [label, ok] of pills) {
        const sp = document.createElement('span');
        sp.className = `pill ${ok ? 'ok' : 'warn'}`;
        sp.textContent = label;
        envRow.appendChild(sp);
      }
    } else {
      dot.className = 'dot online';
      $('hubStatusText').textContent = tr.standaloneReady;
      $('hubHint').textContent = tr.standaloneHint(Number(statusData.extManifestCount) || 0);
      $('openHubBtn').textContent = tr.openPickerStandalone;
      for (const [label, cls] of [
        [tr.pillStandalone, 'ok'],
        [tr.pillPixivDnr, 'ok'],
        [tr.pillOptionalDesktop, ''],
      ]) {
        const sp = document.createElement('span');
        sp.className = `pill ${cls}`.trim();
        sp.textContent = label;
        envRow.appendChild(sp);
      }
    }

    const toggleBtn = $('togglePanelBtn');
    if (currentPlatform) {
      $('tabSiteName').textContent = tr.siteSupported(currentPlatform.label);
      const hidden = !!(statusData?.hiddenPlatforms && statusData.hiddenPlatforms[currentPlatform.id]);
      toggleBtn.style.display = 'inline-block';
      toggleBtn.textContent = hidden ? tr.showPanel : tr.hidePanel;
    } else {
      $('tabSiteName').textContent = tr.unsupportedSite;
      toggleBtn.style.display = 'none';
    }

    const granted = !!statusData?.regionalPinterestGranted;
    $('regionalHint').textContent = granted ? tr.regionalGranted : tr.regionalNeeded;
    const regBtn = $('grantRegionalBtn');
    regBtn.textContent = granted ? tr.regionalEnabledBtn : tr.grantRegional;
    regBtn.disabled = granted;
  }

  async function loadAll() {
    try {
      const saved = await extApi.storage?.local?.get('popupLang');
      if (saved?.popupLang === 'zh' || saved?.popupLang === 'en') lang = saved.popupLang;
    } catch (_) {}

    try {
      const tabs = await extApi.tabs.query({ active: true, currentWindow: true });
      currentTab = Array.isArray(tabs) && tabs[0] ? tabs[0] : null;
      currentPlatform = currentTab?.url ? detectPlatformFromUrl(currentTab.url) : null;
    } catch (_) {}

    render();

    try {
      statusData = await extApi.runtime.sendMessage({ type: 'popup:get-status' });
    } catch (_) {
      statusData = { ok: true, hubOnline: false, standaloneReady: true, extManifestCount: 0, hiddenPlatforms: {} };
    }
    render();
  }

  $('langBtn').addEventListener('click', async () => {
    lang = lang === 'zh' ? 'en' : 'zh';
    try {
      await extApi.storage?.local?.set({ popupLang: lang });
    } catch (_) {}
    render();
  });

  $('openHubBtn').addEventListener('click', async () => {
    try {
      await extApi.runtime.sendMessage({ type: 'popup:open-hub' });
      window.close();
    } catch (_) {}
  });

  $('togglePanelBtn').addEventListener('click', async () => {
    if (!currentPlatform || !currentTab) return;
    const res = await extApi.runtime.sendMessage({
      type: 'popup:toggle-panel',
      platform: currentPlatform.id,
      tabId: currentTab.id,
    });
    if (res && res.ok) {
      statusData = statusData || { hiddenPlatforms: {} };
      statusData.hiddenPlatforms = statusData.hiddenPlatforms || {};
      statusData.hiddenPlatforms[currentPlatform.id] = res.hidden;
      render();
    }
  });

  $('grantRegionalBtn').addEventListener('click', async () => {
    try {
      const ok = await extApi.permissions.request({ origins: REGIONAL_ORIGINS });
      if (ok) {
        await extApi.runtime.sendMessage({ type: 'popup:sync-optional-scripts' });
        if (statusData) statusData.regionalPinterestGranted = true;
        render();
      }
    } catch (_) {}
  });

  loadAll();
})();
