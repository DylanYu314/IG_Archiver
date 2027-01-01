# M4 架构与实施计划：三轨并行（纯插件 / 桌面端 / 开发者脚本）

> 本文档记录 Media Manifest Hub 在 M4 阶段的最终产品定位、技术方案与分步实施验收标准。

---

## 一、三类用户形态定位（互不破坏，共享单源）

| 目标用户 | 使用方式 | 依赖要求 | 核心体验与能力边界 |
| :--- | :--- | :--- | :--- |
| **普通用户（主力分发）** | **纯 MV3 浏览器插件**（Edge / Firefox / Chrome 商店一键安装） | **零外部依赖**（无需 `start.bat`、无需 Python、无需桌面端） | 抓清单 → 自动打开插件内置可视化 `picker.html` → 筛选/多图单选 → 浏览器原生 `downloads` 队列分目录直下 + 生成 Markdown / 离线 HTML 阅读页 + Pixiv `declarativeNetRequest` 免代理预览与原图直下 + 插件内置 `IndexedDB` 增量去重。仅在遇到浏览器沙箱限制项（IG 1080p `yt-dlp` Reels、X 直播/HLS、Pixiv `ffmpeg` Ugoira→MP4）时温和提示可选桌面端。 |
| **高级用户** | **Tauri v2 桌面软件**（`.msi`/`.exe`/`.dmg`/`.AppImage`）+ 同款 MV3 插件 | 双击安装（内置 Python Sidecar，应用内一键装 `yt-dlp`/`ffmpeg`） | 无黑色终端窗口、系统托盘后台常驻下载、自定义硬盘归档目录、磁盘真相扫描、完整解锁 1080p `yt-dlp` 与 `ffmpeg` Ugoira→MP4；与插件自动联动——桌面端开启时插件自动切入「桌面增强模式」并置顶窗口，关闭时自动无缝回退「纯插件模式」。 |
| **个人开发者（含仓库作者）** | **原 `start.bat` / `start.sh` + Tampermonkey 油猴脚本** | Python 3.10+ / Tampermonkey | **100% 保持原样不破坏**。四平台采集逻辑通过 `src/platforms/*.core.js` 单源构建同时产出 `userscript/*.user.js` 与 MV3 插件；`serve.py`、`picker/index.html`、`downloader/*.py` 与既有自动化测试全部原样保留。 |

---

## 二、当前状态 vs 待补齐的 M4.4（纯插件独立引擎）

- **已完成（M4.0–M4.3，44/44 自动化测试通过）**：
  - 单源共享构建 `src/platforms/*.core.js` + `src/shared/transport.js` + `scripts/build.mjs`
  - MV3 扩展基础壳（`MAIN` / `ISOLATED` / `Background` 三层桥 + 双语 Popup + 中性图标）
  - `serve.py v3.5`（`--data-dir`、受管 `BIN_DIR` 工具安装、`/api/settings`、`/api/focus`、扩展 Origin CORS）
  - Tauri v2 桌面壳（`desktop/` + `downloader/hub_sidecar.py` + `desktop/build_sidecar.py`）
  - 商店合规文档（`docs/PRIVACY.md`、`docs/BUILD.md`、`docs/STORE_SUBMISSION.md`）与 GitHub Actions CI/Release
- **关键缺口 → M4.4（接下来立即实施）**：
  - 目前 MV3 扩展仍假设 `127.0.0.1:18765` 在运行，普通用户只装插件点「发送到总控台」会报错。
  - **M4.4 目标**：让 MV3 扩展**开箱即用、100% 独立运行**，同时在检测到本地 Hub / 桌面端在线时自动切换为增强模式。

---

## 三、M4.4 纯插件独立运行模式详细技术方案

### Phase A：扩展 `IndexedDB` 仓库 + 双模式自动切换（`src/extension/background.js` & `popup.js`）
1. **解决大清单存储问题**：在扩展源（`chrome-extension://` / `moz-extension://`）建立共享 `IndexedDB`（`mmh_ext_db`，无 `chrome.storage.local` 的 10 MB 限额，且 `background.js` 与 `picker.html` 直接共享）：
   - `manifests` 表：保存最近 15 份推送清单（含 `id`、`platform`、`username`、`label`、`received_at`、`manifest`）。
   - `downloaded_ids` 表：记录纯插件模式下已成功下载的 `{ key: "<platform>:<username>", ids: [...], updated_at }`，支撑纯插件增量去重。
2. **智能路由（零报错体验）**：
   - 收到 `hub:post-manifest` 时，先快速探测 `http://127.0.0.1:18765/api/health`（350ms 超时）：
     - **在线（桌面端或 `start.bat` 运行中）**：走原有 `POST /api/manifest` → 返回 `mode: 'hub'`（若 `desktop_mode` 为真则置顶桌面窗口，否则聚焦/打开本地 Hub 标签页）。
     - **离线（纯插件普通用户）**：将清单写入扩展 `IndexedDB` → 返回 `{ ok: true, id, mode: 'extension', hub_url: extApi.runtime.getURL('picker.html?ext_id=' + id) }` → `hub:open` 自动复用或打开扩展内置 `picker.html` 标签页！
   - 收到 `hub:known-ids`（增量模式）时：本地 Hub 在线则查询磁盘真相接口；离线则自动回退读取扩展 `IndexedDB` 的 `downloaded_ids` 表并返回同构 JSON（纯插件用户同样享受「增量抓新增」自动停翻页！）。
3. **Popup 体验升级**：
   - 未检测到桌面端时，**不再标红报错催用户开 `start.bat`**，而是显示温和的 **「🟢 纯插件模式就绪（无需后台）」**，主按钮 **「打开筛选下载页」** 直接打开内置 `picker.html`；仅在检测到本地桌面端/服务在线时升级显示 **「⚡ 桌面增强模式在线 (v3.5)」**。

### Phase B：MV3 CSP 合规的单源内置 Picker（`picker/index.html` + `scripts/build.mjs`）
1. **规避 MV3 CSP 内联脚本禁止红线**：
   - 经检查 [picker/index.html](file:///D:/Collection/IG_Archiver/picker/index.html) 零内联 `onclick=` 事件，仅含一段 `<script>...</script>`。
   - `picker/index.html` 仓库本体保持单文件不变（开发者离线双击与 `start.bat` 零回归）。
   - `scripts/build.mjs` 构建扩展时，自动抽离 `<script>...</script>` 输出为 `dist/extension-{chromium,firefox}/picker.js`，并将内置 `picker.html` 改写为 `<script src="ext-exporters.js"></script><script src="ext-downloader.js"></script><script src="picker.js"></script>` —— **零双份 UI 维护，100% 满足 Chrome/Edge/Firefox MV3 严格 CSP**！
2. **双模式自适应 UI（`picker/index.html` 内置 `extMode` 检测）**：
   - 当 `location.protocol` 为 `chrome-extension:` 或 `moz-extension:` 时自动激活 `state.extMode = true`：
     - 从扩展 `IndexedDB` 加载清单与最近推送列表（`#hubManifestSelect` 原样可用）。
     - 顶部状态胶囊显示 `🧩 插件独立模式`（不显示 Tampermonkey 脚本安装下拉框，也不提示 `start.bat`）。
     - 若检测到本地 Hub 在线，提供一键「切换到桌面增强模式」按钮（或按需推送）。
     - 下载按钮直接驱动 `ext-downloader.js`，实时复用现有 `#jobsSection` 任务栏、进度/日志输出、停止按钮与「一键重试失败项」！
     - 已下载标记：`✓ 已下载` 徽章、`仅看新增 (N)` 过滤、`跳过已下载 (N)` 按钮均在纯插件模式工作（并提供「清除本账号下载记录」以便删文件后重下）。

### Phase C：Pixiv 免代理预览与原图直下（`declarativeNetRequest`）
- 新增静态规则文件 `src/extension/rules/pixiv_referer.json`：
  - 仅匹配 `||pximg.net/`（`i.pximg.net` / `s.pximg.net`）的 `image`、`xmlhttprequest`、`media`、`other` 请求。
  - 自动注入请求头 `Referer: https://www.pixiv.net/`。
- 在 Chromium & Firefox MV3 清单中声明 `"declarativeNetRequest"` 与 `declarative_net_request.rule_resources`（同时保持零 YouTube、零 `<all_urls>`）。
- 效果：纯插件内置 `picker.html` 预览 Pixiv 缩略图与 `downloads.download` 下载 Pixiv HD 原图全部 0 代理、零 403！

### Phase D：纯浏览器并发下载引擎（`src/extension/ext-downloader.js`）
- 运行在扩展 `picker.html` 页面上下文中（拥有完整 `chrome.downloads`、`Blob`、`URL.createObjectURL`、`IndexedDB` 能力，且**不受 Chromium Service Worker 30 秒休眠中断影响**！）。
- **目录结构与命名规范（与 Python 下载引擎保持高度一致）**：
  - 所有文件统一落入浏览器下载目录下的相对路径：`MediaManifestHub/<IG|X|Pinterest|Pixiv>/<username>/...`
  - 完整支持各平台现有子文件夹开关：
    - IG：`posts/`、`reels/`、`tagged/`、`saved/<collection>/`、`stories/`
    - X：`posts/`、`replies/`、`reposts/`、`quotes/`、`articles/<date>_<id>_<title>/assets/`、`bookmarks/`、`likes/`
    - Pinterest：`<Board Name>/` 或 `unsorted/`
    - Pixiv：`illustrations/`、`manga/`、`ugoira/`、`novels/<date>_<id>_<title>/`（及 `private/`、`tagged/<tag>/`）
- **下载健壮性**：
  - 4 并发有界队列（Pixiv 默认 2 并发防限流），监听 `downloads.onChanged` 精确跟踪每个任务 `complete` / `interrupted`。
  - Pinterest `originals` 原图若返回失败，自动按 `.png` → `.jpg` → `.webp` → `thumbnail_url` 顺序回退重试。
  - 完整支持「试跑预览 (Dry Run)」、「强制重下 (Force)」、「中途停止 (cancel)」、「一键重试失败项」。
  - 浏览器沙箱限制项透明汇总：遇到 IG 缺直链 Reels（需 `yt-dlp`）、X 直播/HLS、或 Pixiv Ugoira 选择 MP4/GIF 时（纯插件自动先下载原始 Ugoira ZIP + `frames.json`，不丢数据！），在结果诊断栏温和提示“其余 N 项需本地桌面伴侣（`yt-dlp`/`ffmpeg`）支持”。
  - 下载完成后自动打开/定位下载目录（`chrome.downloads.showDefaultFolder()` / `chrome.downloads.show(lastDownloadId)`），直接对应原来的「打开文件夹」按钮！

### Phase E：纯前端离线文档与阅读页导出器（`src/extension/ext-exporters.js`）
- 零第三方依赖纯 JS，在下载任务收尾阶段通过 `Blob` + `downloads.download({ conflictAction: 'overwrite' })` 写入同目录：
  - **Instagram**：`captions.md`（保留文案、原作者、合集与相对本地媒体链接）
  - **X / Twitter**：`timeline.md`、`timeline.html`（双视图 Grid + Timeline + 灯箱，保持自然宽高比防竖图压扁）、单篇长文 `articles/<date>_<id>_<title>/article.md` 与 `index.html`
  - **Pinterest**：`pins.md`（图板分组、标题描述、来源链接与本地链接）
  - **Pixiv**：`works.md`、`deleted_works.md`（含 Danbooru/Gelbooru/Wayback/Google 寻迹链接）、`archive_meta.json`（保留 `ai_tags` 字段结构）、离线小说 `novel.md` + `index.html`、交互式离线 `gallery.html`

### Phase F：扩展权限审计与自动化测试验收标准
1. **新增 MV3 权限（严格最小化）**：
   - `downloads`（浏览器原生保存文件与分文件夹）
   - `declarativeNetRequest`（静态规则仅给 `pximg.net` 注入 Pixiv Referer）
   - 同步更新 [docs/PRIVACY.md](file:///D:/Collection/IG_Archiver/docs/PRIVACY.md) 与 [docs/STORE_SUBMISSION.md](file:///D:/Collection/IG_Archiver/docs/STORE_SUBMISSION.md) 逐条说明用途。
2. **自动化测试（扩展 `tests/test_m4_extension_and_desktop.py`，零回归保证）**：
   - 既有 44 项测试 100% 继续通过（零破坏 `start.bat` / 油猴 / 4 平台下载器 / Tauri 配置）。
   - 新增纯插件专项测试：
     1. MV3 CSP 合规检查：内置 `dist/extension-{chromium,firefox}/picker.html` 零内联 `<script>`、零内联 `on*=`、`picker.js`/`ext-downloader.js`/`ext-exporters.js` 全部通过 `node --check`。
     2. Pixiv DNR 静态规则校验：`rules/pixiv_referer.json` 结构合规、仅匹配 `pximg.net`、严禁通配或 YouTube。
     3. 双模式路由测试：`background.js` 在本地 Hub 离线时自动写入 Mock IndexedDB 并返回内置 `picker.html` URL；离线 `hub:known-ids` 正确读取已下载 ID；在线时优先路由至 `127.0.0.1:18765`。
     4. 纯浏览器下载队列 E2E 测试（Node Mock `chrome.downloads`）：验证 IG/X/Pinterest/Pixiv 路径与子文件夹命名、并发控制、Pinterest 扩展名回退、失败重试、Dry Run、下载完成写入增量去重台账、以及 `yt-dlp`/`ffmpeg` 限制项准确归类诊断。
     5. 纯前端文档导出器测试：验证生成的 `captions.md`、`timeline.md`、`timeline.html`、`pins.md`、`works.md`、`deleted_works.md`、`archive_meta.json`、`gallery.html` 内容完整且相对路径无断链。
     6. AMO 源码包字节级可复现重建校验继续通过。

---

## 四、后续桌面端打包与发布规划（M4.5）

- 保持现有 [desktop/](file:///D:/Collection/IG_Archiver/desktop/README.md) Tauri v2 工程与 [.github/workflows/release.yml](file:///D:/Collection/IG_Archiver/.github/workflows/release.yml) 三端自动化构建流程：
  - 普通用户 → 直接在 Edge / Firefox / Chrome 商店装纯插件即可开箱即用。
  - 高级用户 → 在 GitHub Releases 下载对应系统的 Tauri 安装包（Windows `.msi`/`.exe`、macOS `.dmg`、Linux `.AppImage`/`.deb`），启动后插件自动升级为桌面增强模式。
  - 个人开发者 → 继续直接用仓库里的 `start.bat` + Tampermonkey 油猴脚本。
