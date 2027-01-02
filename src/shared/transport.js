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
