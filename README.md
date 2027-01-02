<div align="center">

# 📦 Media Manifest Hub

**Local-first visual capture, filtering & offline archiving suite for Instagram, X (Twitter), Pinterest, and Pixiv.**

**English** | [简体中文](README_zh.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Extension: MV3](https://img.shields.io/badge/Extension-MV3%20v4.0.1-0ea5e9.svg)](docs/BUILD.md)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776ab.svg)](https://www.python.org/)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-Support-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/dlany)
[![Afdian](https://img.shields.io/badge/Afdian-爱发电-946ce6)](https://afdian.com/a/dlany)

</div>

---

## ✨ What It Does

- **100% Local & Private:** Captures directly inside your logged-in browser session — zero third-party servers, zero uploaded cookies or passwords ([Privacy Policy](docs/PRIVACY.md)).
- **Visual Picker & Filter:** Inspect photos, multi-slide carousels, videos, X long-form Articles, Pinterest sub-boards, and Pixiv Manga/Ugoira/Novels before downloading (`EN / 中文`).
- **Smart Naming, Timestamps & Dedup:**
  - **Author-first collection naming:** `@author_YYYY-MM-DD...` for IG Saved & X Bookmarks/Likes; `<author_id>_<author>_YYYY-MM-DD_<wid>` for Pixiv Bookmarks (with per-work folders for Manga & Novels).
  - **Original timestamps & incremental runs:** Python downloaders write post publish dates to file `mtime`; all modes merge `.mmh_archive_index.json` across batches and support portable **Archive Ledger JSON** (`*_ledger.json`) + **New Only** incremental stop.
- **Self-Contained Offline Viewers:** Generates searchable offline readers with sort (`Newest / Oldest / By Author`), author filters, and lightbox:
  - **X:** `timeline.html`, `timeline.md`, and per-article `articles/<dir>/index.html` + `article.md`
  - **Pixiv:** `gallery.html` (tag cloud + multi-tag filter), `works.md`, `deleted_works.md`, `archive_meta.json`, and `novels/<dir>/index.html`
  - **IG & Pinterest:** `gallery.html` + `captions.md` (IG) / `pins.md` (Pinterest)

---

## 🖼️ Screenshots

| Visual Control Hub & Picker | Browser Extension Popup |
| :---: | :---: |
| ![Media Manifest Hub Visual Picker](docs/images/hub-picker-en.png) | ![Browser Extension Popup](docs/images/extension-popup.png) |

---

## 🌐 Supported Platforms

| Platform | What You Can Capture | Key Archiving Features |
| :--- | :--- | :--- |
| **Instagram** | Profile (`Posts` / `Reels` / `Tagged`), Personal `Saved` collections | Auto-split subfolders (`posts/`, `reels/`, `tagged/`, `saved/<col>/`), per-slide carousel picking, real MP4 resolution for Reels, `captions.md` + `gallery.html` |
| **X / Twitter** | Timeline (`Posts` / `Replies` / `Reposts` / `Articles`), `Bookmarks` folders, `Likes` | `:orig` images, 1080p MP4 (direct + `yt-dlp`), strict own-tweet filtering, full Draft.js **X Article** capture (`index.html` + `article.md` + `assets/`), offline `timeline.html` & cross-folder diagnostics |
| **Pinterest** | Current Board, **Nested Sub-Boards / Sections**, Saved & Created (`_saved` / `_created`) | Preserves nested `Board/Section/` folder trees, `originals` lookup with PNG/JPG/WebP CDN fallback, MP4 & HLS video pins, ad filtering, `pins.md` + `gallery.html` |
| **Pixiv** | Artist Works & Bookmarks (`Public` / `Private`), Illust / Manga / Ugoira / Novel | Full tag preservation & `gallery.html` tag cloud, Manga subfolders, offline Novel reader, **Ugoira → MP4** (`WebCodecs` in browser or `ffmpeg` in Local Hub), deleted/masked tracking (`deleted_works.md`) |

---

## 🚀 Choose Your Mode

| Feature | Mode A: MV3 Browser Extension *(Standalone)* | Mode B: Local Hub (`start.bat`) + Userscripts / Extension |
| :--- | :---: | :---: |
| **Zero setup (no Python needed)** | ✅ Ready in browser | ❌ Requires Python 3.10+ |
| **Direct folder download (0 popups)** | ✅ Folder Picker (Chromium) / Single ZIP (Firefox) | ✅ Saves straight to disk (`downloader/<Platform>/`) |
| **X HLS streams & live replays** | Direct MP4 streams | ✅ Full `yt-dlp` merge |
| **Pixiv Ugoira → MP4** | ✅ Browser WebCodecs MP4 / GIF *(ZIP fallback)* | ✅ `ffmpeg` lossless-quality MP4 |
| **Incremental dedup** | `.mmh_archive_index.json` + IndexedDB Ledger JSON | Full disk scan + `.mmh_archive_index.json` + Ledger JSON |

> **Automatic Companion Upgrade:** If you install the MV3 Extension **and** run `start.bat` / `start.sh`, clicking **Send to Hub** auto-detects `http://127.0.0.1:18765/` and upgrades to Local Hub mode automatically.

---

### Mode A — MV3 Browser Extension (Recommended)

1. Build the extension bundles from source (**Node.js 18+**):
   ```bash
   node scripts/build.mjs
   ```
   *(Pre-built zip packages can also be produced via `python scripts/package_release.py`.)*
2. **Load in Browser:**
   - **Chrome / Edge / Brave:** Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select `dist/extension-chromium/`.
   - **Firefox:** Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select `dist/extension-firefox/manifest.json` (or install the signed `.xpi`).
3. **Archive in 3 Steps:**
   1. Open Instagram, X, Pinterest, or Pixiv and use the floating capture panel (**1. Fetch**).
   2. Click **2. Send to Hub** to open the built-in visual Picker (`picker.html`).
   3. Uncheck any slides you don't want, optionally enable **Use Ledger** or **Split folders**, pick a save folder (or ZIP), and click **Start Download**.

> See [docs/BUILD.md](docs/BUILD.md) for Firefox AMO reproducible build & packaging details.

---

### Mode B — Local Control Hub (`start.bat` / `start.sh`) + Userscripts

1. **Install Prerequisites (one-time):**
   - **Python 3.10+**: [python.org](https://www.python.org/downloads/) *(check "Add Python to PATH" on Windows)*
   - **ffmpeg** & **yt-dlp** *(recommended for X HLS videos & Pixiv Ugoira MP4)*:
     - Windows: `winget install Gyan.FFmpeg yt-dlp.yt-dlp`
     - macOS: `brew install ffmpeg yt-dlp`
     - Linux (Debian/Ubuntu): `sudo apt install ffmpeg && python3 -m pip install -U yt-dlp`
2. **Install Userscripts** *(skip if using the MV3 Extension in Companion mode)*:
   With [Tampermonkey](https://www.tampermonkey.net/) installed, click to install:
   - [IG Archiver](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/ig-archiver.user.js) · [X Archiver](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/x-archiver.user.js) · [Pinterest Archiver](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pinterest-archiver.user.js) · [Pixiv Archiver](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pixiv-archiver.user.js)
   *(Or install directly from the running Hub at `http://127.0.0.1:18765/userscript/<name>.user.js`.)*
3. **Start Local Hub:**
   - **Windows:** Double-click [`start.bat`](start.bat) (or run `python downloader/serve.py --data-dir D:\MediaArchive`)
   - **macOS / Linux:** Run [`./start.sh`](start.sh)
   - Your browser opens **`http://127.0.0.1:18765/`** automatically.
4. **Fetch & Archive:** Click **1. Fetch** in the site panel → **2. Send to Hub** → pick slides & click **Start Download**. Live terminal logs, 1-click **Retry Failed**, and **Open Folder** are built in.

---

<details>
<summary><b>⚙️ Offline CLI Downloaders (Optional)</b></summary>

Each Python downloader can run standalone on any exported manifest `.json`:

```bash
python downloader/ig_download.py         ig_manifest.json         --split-folders --save-captions
python downloader/x_download.py          x_manifest.json          --export-mode html --image-size orig --split-folders
python downloader/pinterest_download.py  pinterest_manifest.json  --split-folders --save-metadata
python downloader/pixiv_download.py      pixiv_manifest.json      --split-folders --ugoira-format mp4 --save-metadata
```

Shared flags: `--dry-run`, `--force`, `--only-codes id1,id2`, `--out-dir <path>`, `--use-ledger`, `--ledger-file <path>`, `--lang en|zh` (plus `--cookies-from-browser chrome|edge|firefox` on IG/X).

</details>

---

## 📁 Project Structure & Tests

```text
IG_Archiver/
├── src/
│   ├── extension/        # MV3 worker, content bridge, IndexedDB store, folder/ZIP downloader & exporters
│   ├── platforms/        # Single-source capture cores (ig, x, pinterest, pixiv) & platforms.config.mjs
│   └── shared/           # Shared transport layer compiled into both extension & userscripts
├── userscript/           # Generated Tampermonkey scripts (built from src/)
├── picker/               # Visual Control Hub UI (shared with extension picker.html/picker.js)
├── downloader/           # serve.py (v3.5) + archive_helpers.py + 4 platform Python downloaders
├── scripts/              # build.mjs, package_release.py, generate_icons.py
├── docs/                 # BUILD.md, PRIVACY.md, screenshots
├── tests/                # 55 automated unit & E2E tests
└── start.bat / start.sh  # Local Hub launchers
```

Verify single-source parity and run all **55** automated tests:

```bash
node scripts/build.mjs --check
python -m unittest discover -s tests -p "test_*.py" -v
```

---

## ☕ Support & Links

- **Roadmap:** [ROADMAP.md](ROADMAP.md) · **Build Guide:** [docs/BUILD.md](docs/BUILD.md) · **Privacy:** [docs/PRIVACY.md](docs/PRIVACY.md)
- **Ko-fi:** https://ko-fi.com/dlany · **Afdian (爱发电):** https://afdian.com/a/dlany

---

## ⚠️ Disclaimer

Intended strictly for personal backup of publicly accessible content and your own saved/bookmarked items. Users are responsible for complying with platform Terms of Service and respecting creators' copyrights.
