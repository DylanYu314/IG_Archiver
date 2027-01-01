/**
 * Media Manifest Hub — MV3 Isolated World Bridge
 *
 * Relays strictly whitelisted RPC actions between the MAIN-world platform capture
 * module and the extension background service worker via window.postMessage.
 * Uses plain JSON payloads (compatible with Chrome, Edge, Brave, and Firefox Xray wrappers).
 */
(function () {
  'use strict';

  const extApi = typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;
  if (!extApi || !extApi.runtime) return;

  const BRIDGE_PROTO = 'mmh-mv3-bridge-v1';
  const ALLOWED_ACTIONS = new Set([
    'hub:known-ids',
    'hub:post-manifest',
    'x:fetch-bundle',
    'hub:open',
    'panel:get-visibility',
  ]);

  if (typeof window !== 'undefined' && window.__MMH_ISO_BRIDGE_READY__) return;
  if (typeof window !== 'undefined') window.__MMH_ISO_BRIDGE_READY__ = true;

  function targetOrigin() {
    try {
      if (typeof location !== 'undefined' && location.origin && location.origin !== 'null') {
        return location.origin;
      }
    } catch (_) {}
    return '*';
  }

  function sendRuntimeMessage(msg) {
    return new Promise((resolve) => {
      try {
        const ret = extApi.runtime.sendMessage(msg, (resp) => {
          if (extApi.runtime.lastError) {
            resolve({ ok: false, status: 0, text: '', error: extApi.runtime.lastError.message });
            return;
          }
          resolve(resp || { ok: false, status: 0, text: '' });
        });
        if (ret && typeof ret.then === 'function') {
          ret
            .then((resp) => resolve(resp || { ok: false, status: 0, text: '' }))
            .catch((err) => resolve({ ok: false, status: 0, text: '', error: String(err) }));
        }
      } catch (err) {
        resolve({ ok: false, status: 0, text: '', error: String(err) });
      }
    });
  }

  window.addEventListener('message', (event) => {
    if (!event || event.source !== window) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.__proto_id !== BRIDGE_PROTO) return;
    if (msg.dir !== 'main->iso') return;
    if (typeof msg.reqId !== 'string' || !msg.reqId) return;

    if (!ALLOWED_ACTIONS.has(msg.action)) {
      window.postMessage(
        {
          __proto_id: BRIDGE_PROTO,
          dir: 'iso->main',
          reqId: msg.reqId,
          response: { ok: false, status: 403, text: '', error: 'Disallowed bridge action' },
        },
        targetOrigin()
      );
      return;
    }

    sendRuntimeMessage({
      __mmhRpc: true,
      action: msg.action,
      payload: msg.payload || {},
    }).then((response) => {
      try {
        window.postMessage(
          {
            __proto_id: BRIDGE_PROTO,
            dir: 'iso->main',
            reqId: msg.reqId,
            response: response || { ok: false, status: 0, text: '' },
          },
          targetOrigin()
        );
      } catch (_) {}
    });
  });

  // Relay Popup visibility toggles down to MAIN world
  if (extApi.runtime.onMessage && typeof extApi.runtime.onMessage.addListener === 'function') {
    extApi.runtime.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'panel:set-visibility') {
        try {
          window.postMessage(
            {
              __proto_id: BRIDGE_PROTO,
              dir: 'iso->main',
              event: 'panel:visibility',
              hidden: !!msg.hidden,
            },
            targetOrigin()
          );
        } catch (_) {}
      }
    });
  }
})();
