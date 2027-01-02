<div align="center">

# 📦 Media Manifest Hub

**本地优先的四平台媒体可视化抓取、筛选与归档套件（Instagram · X / Twitter · Pinterest · Pixiv）**

[English](README.md) | **简体中文**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Extension: MV3](https://img.shields.io/badge/Extension-Chrome%20MV3-0ea5e9.svg)](docs/BUILD.md)
[![Python 3.9+](https://img.shields.io/badge/Python-3.9%2B-3776ab.svg)](https://www.python.org/)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-支持作者-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/dlany)
[![Afdian](https://img.shields.io/badge/爱发电-Afdian-946ce6)](https://afdian.com/a/dlany)

</div>

---

## ✨ 核心特性

- **100% 本地运行**：直接复用你当前浏览器已登录会话抓取清单——无云端中转、不上传任何 Cookie 或账号凭证（详见 [隐私说明](docs/PRIVACY.md)）。
- **可视化筛选下载器**：下载前可在同一界面预览图片、多图轮播、视频、X 长文与 Pixiv 动图/漫画，支持单图精细勾选、中英文实时切换。
- **作者优先命名 & 增量防重**：
  - 自动比对本地已归档作品，一键开启「仅显示未下载 (`Only New`)」过滤重复内容。
  - **收藏夹按作者前置命名**：Pixiv 收藏（`<author_id>_<作者名>_YYYY-MM-DD_<pid>` 且同一漫画自动归入独立子文件夹）、X 书签/喜欢（`@作者_...`）、IG 收藏（`@作者_...`）。
- **完整离线阅读体验**：自动导出本地可检索的 `timeline.html` / `timeline.md`、X 长文图文混排 `article.md` + `index.html`，以及带完整标签检索的 Pixiv `tags_gallery.html`。

---

## 🖼️ 界面预览

### 本地总控台 & 可视化筛选下载器
![Media Manifest Hub 中文控制面板与任务日志](docs/images/hub-picker-zh.png)

### 浏览器扩展弹窗（纯插件直下模式 / 本地总控台增强模式）
![浏览器扩展弹窗预览](docs/images/extension-popup.png)

---

## 🌐 支持平台与能力

| 平台 | 支持抓取范围 | 核心归档特性 |
| :--- | :--- | :--- |
| **Instagram** | 主页（`Posts` / `Reels` / `Tagged`）、个人收藏 (`Saves`) | 默认按分类自动建立子文件夹；Saves 收藏作者前置命名；精准提取真视频 MP4 与多图 |
| **X / Twitter** | 主页推文、回复、转推、书签 (`Bookmarks`)、喜欢 (`Likes`)、长文 (`Articles`) | 原图 `:orig` 导出、1080p MP4 视频、离线时间线与长文读者、跨文件夹重合副本提示与日志诊断 |
| **Pinterest** | Saved 收藏、Created 作品、画板及 **多层嵌套子画板** | 完整还原多层子画板目录结构、自动匹配原图分辨率 |
| **Pixiv** | 画师主页、公开/私密收藏 (`Bookmarks`)、插画 / 漫画 / 动图 (`Ugoira`) | 完整保留 Pixiv 标签并生成 `tags_gallery.html`；漫画按作品归入独立子目录；本地模式自动调用 `ffmpeg` 合成 **动图 MP4** |

---

## 🚀 两种使用方式（按需选择）

| 功能对比 | 方式 A：Chrome MV3 纯插件模式（开箱即用） | 方式 B：本地总控台 (`start.bat`) + 油猴 / 插件联动 |
| :--- | :---: | :---: |
| **免配 Python 环境** | ✅ 浏览器安装即用 | ❌ 需本地 Python 3.9+ |
| **自选保存目录** | ✅ 支持浏览器目录授权 / 默认下载目录 | ✅ 直接写入硬盘目录 |
| **X 高码率 HLS 视频 (`yt-dlp`)** | 使用网页直链 MP4 | ✅ 调用 `yt-dlp` 合并最高画质 |
| **Pixiv 动图 Ugoira → MP4** | ✅ 浏览器内置 WebCodecs 直转 MP4 / GIF *（异常才降级帧包）* | ✅ 调用 `ffmpeg` 无损封装 MP4 |
| **本地增量去重** | ✅ 基于目录扫描与 IndexedDB 记录 | ✅ 全盘实时索引比对 (`mmh_archive_index.json`) |

> **无缝双模联动**：如果同时安装了浏览器扩展并在后台启动了 `start.bat` / `start.sh`，扩展会自动切换为 **「本地总控台增强模式」**，透明解锁 `yt-dlp` 与 `ffmpeg` 全功能！

---

### 方式 A — Chrome MV3 浏览器扩展（推荐普通用户）

1. 在本地从源码构建扩展产物（需要 Node.js 18+）：
   ```bash
   node scripts/build.mjs --target chrome
   ```
2. 打开 Chrome 地址栏 `chrome://extensions`，开启右上角 **开发者模式**，点击 **加载已解压的扩展程序**，选择 `dist/chrome/` 目录。
3. 打开 Instagram / X / Pinterest / Pixiv 页面，点击页面悬浮面板抓取后点 **发送到总控台 (Send to Hub)**，即可在内置界面筛选并批量下载到本地目录。

> 更多构建参数（Firefox / Edge 包、商店 ZIP 打包）请参考 [docs/BUILD.md](docs/BUILD.md)。

---

### 方式 B — 本地总控台 (`start.bat` / `start.sh`) + 油猴脚本（推荐进阶用户）

1. **安装基础依赖**（只需配置一次）：
   - **Python 3.9+**：[python.org](https://www.python.org/downloads/)（Windows 安装时请勾选 *Add Python to PATH*）
   - **ffmpeg** 与 **yt-dlp** *(强烈推荐，用于合成 X 高清视频与 Pixiv 动图 MP4)*：
     - Windows: `winget install Gyan.FFmpeg yt-dlp.yt-dlp`
     - macOS: `brew install ffmpeg yt-dlp`
     - Linux (Debian/Ubuntu): `sudo apt install ffmpeg && python3 -m pip install -U yt-dlp`

2. **安装 Tampermonkey 油猴脚本**（若使用上方 MV3 插件联动则无需单独装脚本）：
   先安装 [Tampermonkey](https://www.tampermonkey.net/) 浏览器扩展，然后点击安装对应平台脚本：
   - [安装 IG Archiver](https://raw.githubusercontent.com/dlany2111/IG_Archiver/main/userscript/ig-archiver.user.js)
   - [安装 X Archiver](https://raw.githubusercontent.com/dlany2111/IG_Archiver/main/userscript/x-archiver.user.js)
   - [安装 Pinterest Archiver](https://raw.githubusercontent.com/dlany2111/IG_Archiver/main/userscript/pinterest-archiver.user.js)
   - [安装 Pixiv Archiver](https://raw.githubusercontent.com/dlany2111/IG_Archiver/main/userscript/pixiv-archiver.user.js)

3. **启动本地总控台**：
   - Windows：直接双击 [`start.bat`](start.bat)（支持可选参数 `-DataDir D:\MediaArchive` 自定义存放路径）
   - macOS / Linux：终端执行 `./start.sh`（[`start.sh`](start.sh)）
   - 启动后会自动弹出本地页面 **`http://127.0.0.1:8765/`**。

4. **开始抓取与下载**：
   - 在目标网页右下角/侧边悬浮面板点击 **1. 抓取** → **2. 发送到总控台**。
   - 回到总控台即可按标签/分类筛选内容，点击 **开始下载** 即可自动完成本地分类保存。

---

<details>
<summary><b>⚙️ 离线命令行模式与常用参数（进阶）</b></summary>

所有平台下载器均支持脱离 Web 界面，直接读取网页端导出的 `.json` 清单文件进行离线下载：

```bash
python downloader/ig_download.py         ig_manifest.json         --split-folders
python downloader/x_download.py          x_manifest.json          --export-mode all --image-size orig
python downloader/pinterest_download.py  pinterest_manifest.json  --split-boards --size orig
python downloader/pixiv_download.py      pixiv_manifest.json      --split-folders --ugoira-format mp4 --export-meta
```

通用常用参数：`--dry-run`（仅预览不写入）、`--force`（强制覆盖重下）、`--dir <保存目录>`、`--cookies-from-browser chrome|edge|firefox`、`--delay <秒数>`。

</details>

---

## 📁 仓库结构

```text
IG_Archiver/
├── src/
│   ├── extension/          # Chrome MV3 扩展后台、弹窗、IndexedDB 与文件系统写入器
│   ├── platforms/          # 四平台统一采集适配器源码 (ig, x, pinterest, pixiv)
│   └── shared/             # 共用运行时与工具模块（由 build.mjs 编译共享）
├── userscript/             # 构建输出的多平台 Tampermonkey 油猴脚本
├── downloader/             # 本地总控台服务 (serve.py) 与四平台 Python 下载器
├── picker/                 # 总控台与扩展共用的可视化筛选 UI (index.html)
├── scripts/                # 构建与打包工具 (build.mjs, package_release.py)
├── docs/                   # 构建说明、隐私政策与界面截图
├── tests/                  # 自动化单元测试与回归测试套件
├── start.bat / start.sh    # Windows / macOS / Linux 一键启动入口
├── ROADMAP.md              # 里程碑与版本演进记录
└── LICENSE                 # MIT 开源协议
```

---

## 🧪 构建检查与自动化测试

```bash
node scripts/build.mjs --check
python -m unittest discover -s tests -p "test_*.py" -v
```

---

## ☕ 支持作者与相关文档

- 项目路线图：[ROADMAP.md](ROADMAP.md)
- 构建与打包指南：[docs/BUILD.md](docs/BUILD.md)
- 隐私与权限说明：[docs/PRIVACY.md](docs/PRIVACY.md)

如果 **Media Manifest Hub** 对你的收藏与归档有所帮助，欢迎请作者喝杯咖啡：
- **爱发电 (Afdian)**: https://afdian.com/a/dlany
- **Ko-fi**: https://ko-fi.com/dlany

---

## ⚠️ 免责声明

本项目仅用于个人合法保存公开可见内容及本人账户下的收藏/喜欢备份。使用时请遵守对应平台的服务条款，并尊重原作者版权与署名权。
