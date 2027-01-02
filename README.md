<div align="center">

# 📦 Media Manifest Hub

**Local-first visual capture, filtering & archival suite for Instagram, X (Twitter), Pinterest, and Pixiv.**

**English** | [简体中文](README_zh.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Extension: MV3](https://img.shields.io/badge/Extension-Chrome%20MV3-0ea5e9.svg)](docs/BUILD.md)
[![Python 3.9+](https://img.shields.io/badge/Python-3.9%2B-3776ab.svg)](https://www.python.org/)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-Support-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/dlany)
[![Afdian](https://img.shields.io/badge/Afdian-爱发电-946ce6)](https://afdian.com/a/dlany)

</div>

---

## ✨ Highlights

- **100% Local-First**: Captures media URLs directly from your active logged-in browser session — zero third-party cloud servers, zero credential uploads ([Privacy Policy](docs/PRIVACY.md)).
- **Visual Media Picker**: Preview photos, carousels, videos, long-form X Articles, and Pixiv Ugoira/Manga before downloading, with one-click slide picking and bilingual (`EN / 中文`) UI.
- **Author-First Naming & Incremental Archiving**:
  - Automatically skips files already archived on disk (`Only New` filter).
  - **Author-first file naming** for collections: Pixiv Bookmarks (`<author_id>_<author>_YYYY-MM-DD_<pid>` + dedicated Manga subfolders), X Bookmarks/Likes (`@author_...`), and IG Saves (`@author_...`).
- **Offline Readers Included**: Generates offline `timeline.html` / `timeline.md`, standalone `article.md` + `index.html` for X Articles, and `tags_gallery.html` for searchable Pixiv tags & authors.

---

## 🖼️ Screenshots

### Visual Control Hub & Picker
![Media Manifest Hub Visual Picker](docs/images/hub-picker-en.png)

### Browser Extension Popup (Standalone & Local Hub Companion)
![Browser Extension Popup](docs/images/extension-popup.png)

---

## 🌐 Supported Platforms

| Platform | Capturable Content | Archiving & Special Features |
| :--- | :--- | :--- |
| **Instagram** | Profile (`Posts` / `Reels` / `Tagged`), Saved collections | Auto-splits category subfolders; Author-first naming for Saved items; skips carousels/video clips cleanly via GraphQL metadata |
| **X / Twitter** | Timeline, Replies, Reposts, Bookmarks, Likes, Long Articles | `:orig` images, 1080p MP4 (via direct stream / `yt-dlp`), offline `timeline.html`/`timeline.md`, Article reader, cross-folder copy diagnostics |
| **Pinterest** | Saved Pins, Created Pins, Boards & **multi-level nested sections** | Preserves nested board directory hierarchy, original resolution lookup, clean metadata-backed naming |
| **Pixiv** | Artist Works, Bookmarks (`Public` / `Private`), Illust / Manga / Ugoira | Preserves full Pixiv tags & `tags_gallery.html`, groups Manga works into dedicated folders, auto-converts **Ugoira** to **MP4** (with `ffmpeg` in Local Hub) |

---

## 🚀 Two Ways to Use

| Capability | Mode A: MV3 Browser Extension (Standalone) | Mode B: Local Control Hub + Userscripts / Extension |
| :--- | :---: | :---: |
| **Zero backend / No Python install** | ✅ Yes | ❌ Requires Python 3.9+ |
| **Pick target download folder** | ✅ File System Access API / Browser Downloads | ✅ Saved directly to workspace disk |
| **X High-Bitrate Video (`yt-dlp`)** | Direct MP4 stream fallback | ✅ Full HLS/1080p merge |
| **Pixiv Ugoira → MP4** | ✅ Built-in WebCodecs MP4 / GIF *(ZIP only as fallback)* | ✅ Lossless-quality MP4 synthesis (`ffmpeg`) |
| **Incremental skip on disk** | ✅ Tracked per folder / IndexedDB | ✅ Full real-time disk scan (`mmh_archive_index.json`) |

> **Best of both worlds:** If you install the MV3 Extension **and** run `start.bat` / `start.sh`, the extension automatically switches to **Local Hub Companion Mode**, unlocking `yt-dlp` and `ffmpeg` transparently.

---

### Mode A — MV3 Browser Extension (Recommended for Most Users)

1. Build the extension bundle from source (Node.js 18+):
   ```bash
   node scripts/build.mjs --target chrome
   ```
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/chrome/`.
3. Browse to Instagram, X, Pinterest, or Pixiv → use the floating capture panel → click **Send to Hub** to open the built-in visual picker and download directly to a chosen folder.

> See [docs/BUILD.md](docs/BUILD.md) for Firefox / Edge MV3 build targets and release packaging commands.

---

### Mode B — Local Control Hub (`start.bat` / `start.sh`) + Userscripts

1. **Install Prerequisites** (one-time):
   - **Python 3.9+**: [python.org](https://www.python.org/downloads/) (check *Add Python to PATH* on Windows)
   - **ffmpeg** & **yt-dlp** *(recommended for X HLS video & Pixiv Ugoira MP4)*:
     - Windows: `winget install Gyan.FFmpeg yt-dlp.yt-dlp`
     - macOS: `brew install ffmpeg yt-dlp`
     - Linux (Debian/Ubuntu): `sudo apt install ffmpeg && python3 -m pip install -U yt-dlp`

2. **Install Tampermonkey Userscripts** (or use the MV3 extension in Companion mode):
   Click any link below with [Tampermonkey](https://www.tampermonkey.net/) installed:
   - [Install IG Archiver](https://raw.githubusercontent.com/dlany2111/IG_Archiver/main/userscript/ig-archiver.user.js)
   - [Install X Archiver](https://raw.githubusercontent.com/dlany2111/IG_Archiver/main/userscript/x-archiver.user.js)
   - [Install Pinterest Archiver](https://raw.githubusercontent.com/dlany2111/IG_Archiver/main/userscript/pinterest-archiver.user.js)
   - [Install Pixiv Archiver](https://raw.githubusercontent.com/dlany2111/IG_Archiver/main/userscript/pixiv-archiver.user.js)

3. **Start the Hub**:
   - Windows: Double-click [`start.bat`](start.bat) (optional `-DataDir D:\MediaArchive`)
   - macOS / Linux: Run `./start.sh` ([`start.sh`](start.sh))
   - Your browser opens **`http://127.0.0.1:8765/`** automatically.

4. **Capture & Archive**:
   - On any supported page, click **1. Fetch** in the floating panel → **2. Send to Hub**.
   - In the Control Hub (`picker/index.html`), filter/uncheck unwanted slides, choose folder options, and click **Archive**.

---

<details>
<summary><b>⚙️ Offline CLI Mode & Downloader Flags (Optional)</b></summary>

Each platform downloader can also run directly on an exported `.json` manifest without starting the web Hub:

```bash
python downloader/ig_download.py         ig_manifest.json         --split-folders
python downloader/x_download.py          x_manifest.json          --export-mode all --image-size orig
python downloader/pinterest_download.py  pinterest_manifest.json  --split-boards --size orig
python downloader/pixiv_download.py      pixiv_manifest.json      --split-folders --ugoira-format mp4 --export-meta
```

Common flags: `--dry-run`, `--force`, `--dir <output_path>`, `--cookies-from-browser chrome|edge|firefox`, `--delay <seconds>`.

</details>

---

## 📁 Project Structure

```text
IG_Archiver/
├── src/
│   ├── extension/          # MV3 background worker, popup UI, IndexedDB & file writer
│   ├── platforms/          # Shared platform adapters (ig, x, pinterest, pixiv)
│   └── shared/             # Shared runtime helpers compiled by build.mjs
├── userscript/             # Built Tampermonkey userscripts for all 4 platforms
├── downloader/             # Local Control Hub server (serve.py) & Python downloaders
├── picker/                 # Shared Visual Picker HTML/CSS/JS UI
├── scripts/                # Build & release scripts (build.mjs, package_release.py)
├── docs/                   # Build guide, Privacy Policy, and screenshots
├── tests/                  # Automated unit & end-to-end test suite
├── start.bat / start.sh    # One-click Local Control Hub launchers
├── ROADMAP.md              # Project milestones & release history
└── LICENSE                 # MIT License
```

---

## 🧪 Automated Verification

Verify shared source parity, extension builds, and Python downloader logic:

```bash
node scripts/build.mjs --check
python -m unittest discover -s tests -p "test_*.py" -v
```

---

## ☕ Support & Roadmap

- Project history & milestones: [ROADMAP.md](ROADMAP.md)
- Build & packaging guide: [docs/BUILD.md](docs/BUILD.md)
- Privacy guarantee: [docs/PRIVACY.md](docs/PRIVACY.md)

If **Media Manifest Hub** saves you time, feel free to support development:
- **Ko-fi**: https://ko-fi.com/dlany
- **Afdian (爱发电)**: https://afdian.com/a/dlany

---

## ⚠️ Disclaimer

This project is intended solely for personal archival of publicly accessible content and your own bookmarked/liked collections. Users are responsible for complying with each platform's Terms of Service and respecting creators' copyrights.
