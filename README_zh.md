<div align="center">

# 📦 Media Manifest Hub

**本地优先的四平台媒体可视化抓取、筛选与离线归档套件（Instagram · X / Twitter · Pinterest · Pixiv）**

[English](README.md) | **简体中文**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Extension: MV3](https://img.shields.io/badge/Extension-MV3%20v4.0.1-0ea5e9.svg)](docs/BUILD.md)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776ab.svg)](https://www.python.org/)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-支持作者-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/dlany)
[![Afdian](https://img.shields.io/badge/爱发电-Afdian-946ce6)](https://afdian.com/a/dlany)

</div>

---

## ✨ 核心功能一览

- **100% 本地运行、零隐私上传**：直接在你已登录的真实浏览器会话内抓取清单，不经过第三方服务器、不上传 Cookie 或密码（详见 [隐私政策](docs/PRIVACY.md)）。
- **可视化筛选面板**：下载前集中预览图片、多图轮播、视频、X 长文、Pinterest 嵌套画板与 Pixiv 漫画/动图/小说，支持单张勾选与中英文切换。
- **作者前置命名 & 原发布时间保留**：
  - 收藏夹内容按作者前置命名，方便按创作者归档：Pixiv 收藏（`<author_id>_<作者名>_YYYY-MM-DD_<wid>`，同篇漫画/小说自动建独立子文件夹）、X 书签/喜欢与 IG 收藏（`@作者_YYYY-MM-DD...`）。
  - 本地 Python 下载器会自动把作品原发布时间写入文件修改时间（`mtime`）；所有离线浏览页都内置排序（`最新发布 / 最早发布 / 按作者`）、作者下拉筛选、搜索与灯箱预览。
- **智能增量去重 & 账本互通**：
  - 同一目录多批下载自动合并 `.mmh_archive_index.json`，不会覆盖早期已生成的离线浏览页；
  - 支持开启 **已下载账本去重（Use Ledger）**，即使文件移走整理也能防重复抓下，并在下载目录自动保存按来源命名的账本 JSON（支持插件与本地 Hub 互相导入导出）。
- **开箱即用的离线浏览器**：
  - **X：** `timeline.html`、`timeline.md`，以及长文独立图文读者 `articles/<目录>/index.html` + `article.md`
  - **Pixiv：** 带标签云与多标签筛选的 `gallery.html`、`works.md`、`deleted_works.md`、`archive_meta.json` 与小说读者 `novels/<目录>/index.html`
  - **IG & Pinterest：** 离线画廊 `gallery.html` 与图文索引 `captions.md`（IG）/ `pins.md`（Pinterest）

---

## 🖼️ 界面预览

| 可视化控制面板（Picker / Local Hub） | 浏览器扩展弹窗 |
| :---: | :---: |
| ![Media Manifest Hub 中文控制面板](docs/images/hub-picker-zh.png) | ![浏览器扩展弹窗](docs/images/extension-popup.png) |

---

## 🌐 支持平台与特性

| 平台 | 支持抓取范围 | 核心归档能力 |
| :--- | :--- | :--- |
| **Instagram** | 主页（`Posts` / `Reels` / `Tagged`）、个人收藏 (`Saves`) | 默认按分类建子文件夹（`posts/`、`reels/`、`tagged/`、`saved/<收藏夹>/`）；Reels 自动解析真实 MP4；生成 `captions.md` 与 `gallery.html` |
| **X / Twitter** | 主页（推文 / 回复 / 转推 / 长文 `Articles`）、`Bookmarks` 书签夹、`Likes` 喜欢 | `:orig` 原图、1080p 视频（直链 + `yt-dlp`）、严格过滤他人无关推文、完整长文图文读者、跨文件夹重合副本提示 |
| **Pinterest** | 当前画板、**多层嵌套子画板/分区**、`Saved` 与 `Created` 作品 | 自动还原 `画板/分区/` 目录层级、原图分辨率回退匹配、视频与 Story 多页 Pin 抓取、`pins.md` 与 `gallery.html` |
| **Pixiv** | 画师主页、公开/私密收藏 (`Bookmarks`)、插画 / 漫画 / 动图 / 小说 | 完整保留作品标签与收藏标签、漫画按作品单独建夹、小说离线阅读、**Ugoira 动图转 MP4**（浏览器 WebCodecs 或本地 `ffmpeg`）、失效/隐藏作品追踪报告（`deleted_works.md`） |

---

## 🚀 两种使用方式

| 对比项 | 方式 A：纯 MV3 浏览器扩展（普通用户推荐） | 方式 B：本地总控台 (`start.bat`) + 油猴 / 扩展联动（进阶用户） |
| :--- | :---: | :---: |
| **环境要求** | ✅ 免安装 Python，装完插件即用 | 需本地 Python 3.10+（建议配 `ffmpeg` 与 `yt-dlp`） |
| **下载保存方式** | ✅ 授权选定目录直接写入（0 弹窗）/ 单文件 ZIP（Firefox） | ✅ 直接写入硬盘目录（默认 `downloader/<平台>/`） |
| **X 高码率 HLS / 直播回放** | 下载直链 MP4 | ✅ 调用 `yt-dlp` 合并最高画质 |
| **Pixiv 动图 → MP4** | ✅ 浏览器内置 WebCodecs 合成 MP4 / GIF *（失败降级 ZIP）* | ✅ 调用 `ffmpeg` 无损合成 MP4 / GIF |
| **增量去重与账本** | `.mmh_archive_index.json` + 浏览器账本 JSON | 全盘实时扫描 + `.mmh_archive_index.json` + 账本 JSON |

> **自动联动升级**：只要同时装了浏览器扩展并在后台运行了 `start.bat` / `start.sh`，点 **发送到总控台** 会自动探测 `127.0.0.1:18765`，在线时自动切换为本地总控台增强模式，不启动后台时则无缝使用内置纯扩展模式。

---

### 方式 A — 纯 MV3 浏览器扩展（零后端依赖）

1. 在本地从源码构建扩展（需要 **Node.js 18+**）：
   ```bash
   node scripts/build.mjs
   ```
   *（如需打包压缩包，可运行 `python scripts/package_release.py` 生成 Chrome/Firefox 发行包。）*
2. **加载扩展：**
   - **Chrome / Edge / Brave：** 打开 `chrome://extensions`（或 `edge://extensions`），开启右上角 **开发者模式** → 点击 **加载已解压的扩展程序** → 选择 **`dist/extension-chromium/`**。
   - **Firefox：** 打开 `about:debugging#/runtime/this-firefox` → **临时载入附加组件** → 选择 `dist/extension-firefox/manifest.json`（或安装签名 `.xpi`）。
3. **三步完成下载：**
   1. 打开 IG / X / Pinterest / Pixiv 页面，在悬浮控制面板点击 **1. 抓取**；
   2. 点击 **2. 发送到总控台** 打开内置可视化面板（`picker.html`）；
   3. 按需勾选作品与选项（如“账本去重”、“按分类建子文件夹”），选择保存文件夹（Chromium 可直接选目录无弹窗）即可开始下载。

---

### 方式 B — 本地总控台 (`start.bat` / `start.sh`) + 油猴脚本

1. **安装运行环境（仅需一次）：**
   - **Python 3.10+**：前往 [python.org](https://www.python.org/downloads/)（Windows 安装请勾选 *Add Python to PATH*）
   - **ffmpeg 与 yt-dlp** *(推荐，用于合成 X HLS 视频与 Pixiv 动图 MP4)*：
     - Windows: `winget install Gyan.FFmpeg yt-dlp.yt-dlp`
     - macOS: `brew install ffmpeg yt-dlp`
     - Linux (Debian/Ubuntu): `sudo apt install ffmpeg && python3 -m pip install -U yt-dlp`
2. **安装 Tampermonkey 油猴脚本** *(若已装方式 A 的 MV3 扩展则无需额外安装)*：
   先安装 [Tampermonkey](https://www.tampermonkey.net/)，点击一键安装对应平台脚本：
   - [IG Archiver](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/ig-archiver.user.js) · [X Archiver](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/x-archiver.user.js) · [Pinterest Archiver](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pinterest-archiver.user.js) · [Pixiv Archiver](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pixiv-archiver.user.js)
   *（也可在启动本地 Hub 后直接从 `http://127.0.0.1:18765/userscript/<脚本名>.user.js` 安装最新版。）*
3. **启动本地总控台：**
   - **Windows：** 双击 [`start.bat`](start.bat)（如需自定义存储路径，可执行 `python downloader/serve.py --data-dir D:\MediaArchive`）
   - **macOS / Linux：** 终端运行 [`./start.sh`](start.sh)
   - 浏览器会自动打开 **`http://127.0.0.1:18765/`**。
4. **抓取与归档：** 在网页面板点 **1. 抓取** → **2. 发送到总控台** → 筛选勾选后点击 **开始下载**，支持实时日志、失败一键重试与一键打开本地目录。

---

<details>
<summary><b>⚙️ 离线命令行模式（直接解析导出的 JSON 清单）</b></summary>

四个 Python 下载器均可脱离 Web 总控台独立运行：

```bash
python downloader/ig_download.py         ig_manifest.json         --split-folders --save-captions
python downloader/x_download.py          x_manifest.json          --export-mode html --image-size orig --split-folders
python downloader/pinterest_download.py  pinterest_manifest.json  --split-folders --save-metadata
python downloader/pixiv_download.py      pixiv_manifest.json      --split-folders --ugoira-format mp4 --save-metadata
```

常用通用参数：`--dry-run`（仅预览不写入）、`--force`（强制覆盖重下）、`--only-codes id1,id2`、`--out-dir <目录>`、`--use-ledger`、`--ledger-file <账本路径>`、`--lang zh|en`（IG/X 额外支持 `--cookies-from-browser chrome|edge|firefox`）。

</details>

---

## 📁 仓库目录结构与测试

```text
IG_Archiver/
├── src/
│   ├── extension/        # MV3 扩展后台、内容桥接、IndexedDB 账本、目录/ZIP 下载与纯 JS 导出器
│   ├── platforms/        # 四平台统一源码核心 (ig / x / pinterest / pixiv) 与 platforms.config.mjs
│   └── shared/           # 共用通信层（由 build.mjs 编译进扩展与油猴脚本）
├── userscript/           # 由 src/ 自动构建的四平台油猴脚本
├── picker/               # 可视化总控台前端（扩展内置 picker.html 亦由其生成）
├── downloader/           # 本地 Hub 服务 (serve.py v3.5)、账本与时间工具 (archive_helpers.py) 及四平台下载器
├── scripts/              # build.mjs、package_release.py、generate_icons.py
├── docs/                 # 构建指南、隐私政策与界面截图
├── tests/                # 55 项自动化单元测试与端到端回归测试
└── start.bat / start.sh  # 一键环境检查与本地总控台启动脚本
```

验证源码构建一致性并运行全部 **55 项** 自动化测试：

```bash
node scripts/build.mjs --check
python -m unittest discover -s tests -p "test_*.py" -v
```

---

## ☕ 支持作者与相关文档

- **项目路线图：** [ROADMAP.md](ROADMAP.md) · **构建说明：** [docs/BUILD.md](docs/BUILD.md) · **隐私政策：** [docs/PRIVACY.md](docs/PRIVACY.md)
- **爱发电 (Afdian)：** https://afdian.com/a/dlany · **Ko-fi：** https://ko-fi.com/dlany

---

## ⚠️ 免责声明

本项目仅用于个人合法备份公开可见内容及自己账户下的收藏/喜欢列表。使用者须遵守各平台服务条款，并尊重原作者版权与署名权。
