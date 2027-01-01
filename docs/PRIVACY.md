# Privacy Policy — Media Manifest Hub

*Last updated: M4.0*

## English

**Media Manifest Hub** is a **100% local-first, open-source** browser extension and local companion application.

### 1. Data Collection & Transmission
- **Zero telemetry or analytics:** We do not collect usage metrics, crash reports, IP addresses, or personal identifiers.
- **Zero remote servers:** The extension communicates **exclusively** with your own local machine at `http://127.0.0.1:18765` (the local Media Manifest Hub server you explicitly start on your computer).
- **Zero credentials or cookies uploaded:** Your browser login sessions and cookies never leave your browser and are never transmitted to any third-party server or to the developer.

### 2. Local Storage
- Captured manifest summaries and user preferences (such as UI language and panel visibility) are stored locally in your browser (`IndexedDB`, `localStorage`, and `chrome.storage.local` / `browser.storage.local`).
- You can clear local browser cache at any time via the floating panel's **Clear** button or by removing the extension.

### 3. Permissions Justification
- **Supported site permissions (`host_permissions`)**: Used solely to passively read structured JSON responses in your active tab when you explicitly open a supported page and click **Fetch**, so you can export a local manifest.
- **`http://127.0.0.1:18765/*`**: Used solely to send user-triggered manifests to your own local Control Hub and check which item IDs already exist in your local download folder (for incremental updates).
- **Optional regional domain permissions (`optional_host_permissions`)**: Never requested on install; only granted if you manually click **Enable Regional Domains** in the extension popup.
- **`storage` / `tabs` / `scripting` / `downloads` / `declarativeNetRequest`**:
  - `storage`: Saves language and per-site panel visibility preferences locally.
  - `tabs`: Opens or focuses the built-in Picker tab (or local Hub tab if running) without spawning duplicates, and detects whether the current tab is a supported site for the popup UI.
  - `scripting`: Dynamically registers content scripts ONLY if you grant optional regional domain permissions.
  - `downloads`: Saves user-selected media and offline Markdown/HTML archives directly to your browser Downloads folder in Pure Extension Standalone Mode (no external app required).
  - `declarativeNetRequest`: Applies a single static rule (`rules/pixiv_referer.json`) that sets the required `Referer` header exclusively on `pximg.net` image requests so thumbnails and original downloads load cleanly inside the built-in Picker without a local proxy.

### 4. Contact
Media Manifest Hub is open-source (MIT License). Questions or security reports can be opened on the official GitHub repository.

---

## 中文隐私声明

**Media Manifest Hub** 是一款 **100% 本地优先、完全开源** 的浏览器扩展与本地总控台工具。

1. **零遥测、零远程上传**：扩展不含任何统计分析或第三方服务器通信，所有清单数据仅发送至您本机显式启动的 `http://127.0.0.1:18765` 本地服务。
2. **零 Cookie / 密码外传**：您的账号登录态始终留在本地浏览器内，从不上传至任何外部服务器或开发者。
3. **本地缓存完全可控**：抓取缓存仅存于本地浏览器（`IndexedDB` / `storage.local`），您可随时在悬浮面板一键清空或卸载扩展彻底移除。
4. **最小权限原则**：仅申请支持站点的最小域名权限及本机回环地址 `127.0.0.1:18765`；区域域名采用按需可选权限，默认不申请。
