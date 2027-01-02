<div align="center">

# 📦 Media Manifest Hub

**Local-first social media archiving for Instagram, X / Twitter, Pinterest & Pixiv: capture in your real browser (MV3 Extension or Tampermonkey) → pick visually in the built-in Picker or Local Control Hub → archive in full quality.**

![Bilingual](https://img.shields.io/badge/UI-EN%20%7C%20中文-blue?style=flat-square)
![Local First](https://img.shields.io/badge/Privacy-100%25%20Local-success?style=flat-square)
![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?style=flat-square&logo=python&logoColor=white)
![Zero Deps](https://img.shields.io/badge/Hub%20Server-Zero%20Dependencies-orange?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-lightgrey?style=flat-square)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-Support%20Author-FF5E5B?style=flat-square&logo=ko-fi&logoColor=white)](https://ko-fi.com/dlany)
[![Afdian](https://img.shields.io/badge/%E7%88%B1%E5%8F%91%E7%94%B5-Support%20(Afdian)-946ce6?style=flat-square)](https://afdian.com/a/dlany)

*No cookies uploaded. No third-party servers. Full **English / 中文** support across the entire workflow.*

[Roadmap](ROADMAP.md) • [How It Works](#-how-it-works) • [One-Time Setup](#-one-time-setup) • [Quick Start (Control Hub)](#-quick-start-local-control-hub) • [Offline CLI Mode](#-offline-cli-mode) • [Support Author](#-support-the-author) • [Troubleshooting](#-troubleshooting--faq)

</div>

---

## ⚡ How It Works

Instead of sending links or cookies to a third-party website (or logging into an embedded browser), this toolkit keeps capture inside your everyday browser and runs everything else locally on `127.0.0.1:18765`:

```text
  [1] Capture (Real Browser)                     [2] Pick & Configure (Local Hub)         [3] Archive (Local Engines)
  userscript/ig-archiver.user.js        (IG)  →  http://127.0.0.1:18765 (serve.py)   →   downloader/ig_download.py        (IG/)
  userscript/x-archiver.user.js         (X)      • Multi-platform visual Hub UI           downloader/x_download.py         (X/)
  userscript/pinterest-archiver.user.js (Pin)    • Per-slide & per-board filters          downloader/pinterest_download.py (Pinterest/)
  userscript/pixiv-archiver.user.js     (Pixiv)  • On-Disk badge & New-Only filter        downloader/pixiv_download.py     (Pixiv/)
  • Passive GraphQL/Resource/AJAX capture        • Persistent background jobs & retry     • Concurrent CDN + yt-dlp/ffmpeg
  • IndexedDB + 429 circuit breaker              • Local userscript 1-click installer     • Disk-truth dedup & resume
  • One-click "Send to Hub" + Incremental mode   • Pixiv local Referer preview proxy      • Markdown + offline HTML + Ugoira MP4
```

| Component | Purpose | Requirements |
| :--- | :--- | :--- |
| **`start.bat` / `start.sh`** | Environment checker & one-click Local Control Hub launcher | Windows / macOS / Linux |
| **`userscript/ig-archiver.user.js`** | Instagram Profile (`Posts/Reels/Tagged/Stories`) & isolated `Saves` capture + opt-in incremental mode (`v2.13.0`) | Desktop browser + Tampermonkey |
| **`userscript/x-archiver.user.js`** | X / Twitter Profile (`Posts/Replies/Reposts/Articles/Media`) & `History` (`Bookmarks`/`Likes`) + opt-in incremental mode (`v1.4.0`) | Desktop browser + Tampermonkey |
| **`userscript/pinterest-archiver.user.js`** | Pinterest `Current Board` (strictly isolated per board) & `Profile` (`Unorganized/All Pins`, `All Boards`, `Created`) + opt-in incremental mode (`v1.2.0`) | Desktop browser + Tampermonkey |
| **`userscript/pixiv-archiver.user.js`** | Pixiv `Artist Works` & `Bookmarks` (`Illust / Manga / Ugoira / Novel / Collections`, Public & Private, Bookmark Tags, Deleted/Masked tracking, Incremental mode) (`v1.0.0`) | Desktop browser + Tampermonkey |
| **`downloader/serve.py`** | Local-only (`127.0.0.1:18765`) multi-platform Hub server (`v3.5`, stdlib only, `--data-dir`, managed `yt-dlp`/`ffmpeg` installer, disk-ID scanner & Pixiv Referer proxy) | Python 3.10+ |
| **`src/extension/` + `scripts/build.mjs`** | Single-source MV3 browser extension builder (Chrome / Chromium & Firefox, with `_locales/` i18n pack) + standalone userscript generator (`dist/extension-{chromium,firefox}/`) | Node.js 20+ (build only, 0 npm deps) |
| **`picker/index.html`** | Multi-platform Control Hub UI (also bundled into the extension & usable offline via file drag-and-drop) | Any modern browser |
| **`downloader/ig_download.py`** | Instagram concurrent CDN + `yt-dlp`/`ffmpeg` engine + `captions.md` (`downloader/IG/<user>/`) | Python 3.10+ (`yt-dlp` & `ffmpeg` for 1080p HD) |
| **`downloader/x_download.py`** | X / Twitter multi-res media + `timeline.md` + Grid/Timeline offline `timeline.html` + X Articles reader (`downloader/X/<user>/`) | Python 3.10+ (optional `yt-dlp` for livestreams) |
| **`downloader/pinterest_download.py`** | Pinterest `originals` HD images + video pins + per-board sorting + `pins.md` index (`downloader/Pinterest/<user>/`) | Python 3.10+ (optional `yt-dlp` for HLS video pins) |
| **`downloader/pixiv_download.py`** | Pixiv HD originals + Ugoira→MP4/GIF (`ffmpeg`) + offline Novel reader + `gallery.html` + `archive_meta.json` + `deleted_works.md` (`downloader/Pixiv/<user>/`) | Python 3.10+ (optional `ffmpeg` for Ugoira MP4/GIF) |

---

## 🛠️ One-Time Setup

### Two Ways to Use Media Manifest Hub

| Mode | Best For | Requirements | Highlights |
| :--- | :--- | :--- | :--- |
| **1. Pure MV3 Browser Extension** *(Standalone Ready — see [docs/M4_PLAN.md](docs/M4_PLAN.md))* | **Everyday users** *(zero setup)* | Browser extension only (zero `start.bat`, zero Python) | Built-in Picker, zero-popup local folder downloads (including multi-level folders), Pixiv zero-proxy preview/originals + WebCodecs Ugoira→MP4, pure-JS Markdown/HTML exports; auto-upgrades when local `start.bat` is running |
| **2. `start.bat` / `start.sh` + Tampermonkey *(or Extension + `start.bat`)*** | **Power users & Developers** | Python 3.10+ (+ optional `yt-dlp` & `ffmpeg`) | Full local workflow with `yt-dlp` (1080p Reels/live) & `ffmpeg` (Pixiv Ugoira→MP4/GIF), custom `--data-dir`, disk-truth incremental scanning, and live terminal logs |

### Option A (Recommended for Everyday Users): MV3 Browser Extension (Zero Tampermonkey)

Build locally with zero npm dependencies (or download the pre-built `.zip` / `.xpi` from GitHub Releases):

```bash
node scripts/build.mjs
python scripts/package_release.py
```

- **Chrome / Edge / Brave:** Open `chrome://extensions` (or `edge://extensions`) → enable **Developer mode** → **Load unpacked** → select `dist/extension-chromium/`.
- **Firefox (128+):** Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select `dist/extension-firefox/manifest.json` (or install the signed `.xpi` from AMO).
- See [docs/BUILD.md](docs/BUILD.md), [docs/PRIVACY.md](docs/PRIVACY.md), and [docs/STORE_SUBMISSION.md](docs/STORE_SUBMISSION.md) for reproducible builds & store compliance.

### Option B: Tampermonkey Userscripts (Always Supported)

#### Step 1: Install Tampermonkey

1. Install **Tampermonkey** for Chrome, Brave, Edge, or Firefox.
2. **Important for Chrome / Brave / Edge:**
   * Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
   * Find **Tampermonkey** → click **Details**.
   * Turn **ON** **Allow User Scripts** (or **Developer mode** on older Chromium builds).

### Step 2: One-Click Install the Userscripts

[![Install IG Userscript](https://img.shields.io/badge/Tampermonkey-Install%20IG%20Script-00485B?style=for-the-badge&logo=tampermonkey&logoColor=white)](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/ig-archiver.user.js)
[![Install X Userscript](https://img.shields.io/badge/Tampermonkey-Install%20X%20Script-0284c7?style=for-the-badge&logo=tampermonkey&logoColor=white)](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/x-archiver.user.js)
[![Install Pinterest Userscript](https://img.shields.io/badge/Tampermonkey-Install%20Pinterest%20Script-e11d48?style=for-the-badge&logo=tampermonkey&logoColor=white)](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pinterest-archiver.user.js)
[![Install Pixiv Userscript](https://img.shields.io/badge/Tampermonkey-Install%20Pixiv%20Script-0096fa?style=for-the-badge&logo=tampermonkey&logoColor=white)](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pixiv-archiver.user.js)

> [!TIP]
> **Local instant install/update (no GitHub push needed):** When the Local Control Hub (`start.bat` / `start.sh`) is running, click **`🧩 Install/Update Script...`** in the Hub header (or on the welcome screen) to install/update directly from your local `userscript/*.user.js` files.

### Step 3: Install Python, `yt-dlp`, and `ffmpeg`

> [!NOTE]
> **Python 3.10+** alone is enough to run the Local Control Hub and download Instagram photos, X images/videos, Markdown, and offline HTML archives. Install **`yt-dlp`** and **`ffmpeg`** to unlock **1080p HD Instagram Reels** and X livestreams.

<details>
<summary><b>🪟 Windows (PowerShell)</b></summary>

```powershell
winget install Python.Python.3.12
winget install Gyan.FFmpeg
pip install -U yt-dlp
```
Restart PowerShell (or double-click `start.bat`) to verify all three tools show `[OK]`.
</details>

<details>
<summary><b>🍎 macOS (Homebrew)</b></summary>

```bash
brew install python yt-dlp ffmpeg
```
</details>

<details>
<summary><b>🐧 Linux (Debian / Ubuntu)</b></summary>

```bash
sudo apt update && sudo apt install -y python3 python3-pip ffmpeg
pip install -U yt-dlp
```
</details>

---

## 🚀 Quick Start (Local Control Hub)

### 1. Launch the Local Control Hub
* **Windows:** Double-click **`start.bat`** and press Enter (`[1] Start Local Control Hub`).
* **macOS / Linux:** Run **`./start.sh`** and press Enter.

Your browser opens **`http://127.0.0.1:18765/`** showing `Python`, `yt-dlp`, and `ffmpeg` status pills plus one-click local userscript installers. Keep the terminal window open while downloading.

### 2. Capture in Your Browser

#### 📸 Instagram (`instagram.com/<username>/` or `/saved/`)
1. Open any profile page (Card 1: **Profile**) or open a specific saved collection / All Posts (Card 2: **Saves**).
2. Click the tabs you want (**Posts**, **Reels**, **Tagged**) and scroll slightly if prompted.
3. Click **`1. Fetch Profile`** / **`1. Fetch Saves`** → wait for completion → click **`2. Send to Hub`**.

#### 𝕏 X / Twitter (`x.com/<username>` or `x.com/i/history`)
1. **Profile (Card 1):** Choose mutually-exclusive categories (**Posts**, **Replies**, **Reposts**, **Articles**) and optional media filters (**Photos**, **Videos**, **Live**, **Media-only**). Open any checked tab once if prompted so its pagination template is captured.
   * **X Articles full text:** Clicking **`1. Fetch Profile`** automatically enables X's rich content state toggle to capture full Draft.js headings, paragraphs, quotes, code blocks, covers, and inline media in one sweep.
   * **Quoted media:** Media inside quoted posts is captured cleanly with a `Quoted Media` tag and never pollutes your own-media count.
2. **Bookmarks & Likes (Card 2):** Open **`History`** in X's left sidebar (`x.com/i/history` for **Bookmarks**, `x.com/i/history/likes` for **Likes**; legacy `/i/bookmarks` is also supported) → click **`1. Fetch Bookmarks`** / **`1. Fetch Likes`** → **`2. Send to Hub`**.

#### 📌 Pinterest (`pinterest.com/<username>/<board>/` or `/<username>/_saved/`)
1. **Current Board (Card 1):** Open any specific board (or board section) → scroll slightly if prompted to capture its resource template → click **`1. Fetch Board`** → **`2. Send to Hub`**.
   * Multiple boards stay strictly isolated in separate buckets; choose **Current Board** or **All Cached Boards** before sending.
   * Promoted/ad pins are automatically filtered out; multi-page Story/Idea Pins and direct MP4 Video Pins are extracted alongside `originals` full-resolution images.
2. **Profile Pins (Card 2):** Open any user profile (`/<username>/_saved/` or `/<username>/_created/`) → scroll slightly → click **`1. Fetch Profile`** → **`2. Send to Hub`**.

#### 🎨 Pixiv (`pixiv.net/users/<uid>/artworks` or `/users/<uid>/bookmarks/...`)
1. **Artist Works (Card 1):** Open any artist page → choose **Illusts / Manga / Ugoira / Novels** → click **`1. Fetch Works`** → **`2. Send to Hub`**.
2. **Bookmarks (Card 2):** Open your bookmarks (`/artworks`, `/novels`, `/collections`) → choose **Public (`rest=show`) / Private (`rest=hide`)**, optional **Bookmark Tag**, and categories (**Illusts / Manga / Ugoira / Novels / Collections**) → click **`1. Fetch Bookmarks`** → **`2. Send to Hub`**.
   * Deleted/private (`isMasked: true`) bookmarks are isolated cleanly into the **Deleted/Private** tab with one-click external trace links (Danbooru, Gelbooru, Wayback Machine, Google) and exported to `deleted_works.md`.

### 3. Pick & Archive in the Hub
* **Instagram** (`downloader/IG/<username>/`): expanded per-slide carousel picking, `Prefer 1080p HD Video`, `Sort into Subfolders` (`posts/`, `reels/`, `tagged/`, `saved/<collection>/`, `stories/`), and `Export Captions (captions.md)`.
* **X / Twitter** (`downloader/X/<username>/`):
  * Separate tabs with exact counts: **All**, **Original Posts**, **Replies**, **Reposts**, **Quotes**, **Own Media** *(excludes reposts)*, **Articles**, **Saves/Likes**.
  * Choose **Export Mode** (`Posts + Offline HTML Reader` / `Posts + Markdown` / `Media Only`), **Image Size** (`orig` / `large` / `medium`), **Video Quality** (`Best` / `≤720p` / `≤480p`), and **Sort into Subfolders** (`posts/`, `replies/`, `reposts/`, `quotes/`, `livestreams/`, `articles/`, `bookmarks/`, `likes/`).
  * **Offline `timeline.html` reader:** Dual **Grid View** (with fullscreen lightbox & keyboard navigation) ↔ **Timeline View** (preserving natural aspect ratios), category filters, month jump dropdown, and instant search.
  * **Offline X Articles:** Each article is saved in `articles/YYYY-MM-DD_<id>_<title>/` with `article.md`, `index.html`, and `./assets/`.
* **Pinterest** (`downloader/Pinterest/<username>/`): filter by board dropdown or image/video type, preview original source links in the modal, `Sort by Board` (`<Board Name>/` or `unsorted/`), and `Export Pin Index (pins.md)`.
* **Pixiv** (`downloader/Pixiv/<user>/`): tabs for **Illusts / Manga / Ugoira / Novels / Deleted·Private**, filters for **Public / Private / R-18 / SFW / Hide AI** and **Bookmark Tags**, local Referer preview proxy (zero broken `pximg.net` thumbnails), Ugoira default export to **MP4** (or GIF/ZIP), offline Novel HTML+Markdown reader, interactive offline **`gallery.html`** (tag cloud, multi-tag filtering, MP4 hover playback, lightbox), incremental **`archive_meta.json`** (preserving custom `ai_tags` for future local asset managers), `works.md` & `deleted_works.md`.
* **Incremental Updates (All 3 Platforms — Zero Saved JSON Needed):**
  * When you return months later, the Hub automatically scans `downloader/<IG|X|Pinterest>/<username>/` (read-only) and marks existing items with **`✓ On Disk`**, unlocking **`New Only (N)`** filter and **`Uncheck On-Disk`** one-click button.
  * Check **`New only`** (`增量抓新增`, default OFF) in any userscript before fetching to query your local folder + cache IDs and automatically stop paging once already-archived items are reached.

---

## 💻 Offline CLI Mode

Open **`▸ More options`** in either userscript to export JSON manually, optionally filter via **`picker/index.html`**, and run:

```bash
cd downloader
# Instagram
python ig_download.py "username_manifest.json" --split-folders --save-captions

# X / Twitter
python x_download.py "x_username_manifest.json" --export-mode html --image-size orig --video-quality best --split-folders

# Pinterest
python pinterest_download.py "pinterest_username_board_manifest.json" --split-folders --save-metadata

# Pixiv
python pixiv_download.py "pixiv_bookmarks_manifest.json" --ugoira-format mp4 --split-folders --save-metadata
```

<details>
<summary><b>🎛️ CLI Flags Reference (ig_download.py, x_download.py & pinterest_download.py)</b></summary>

**Instagram (`ig_download.py`):**
| Flag | Default | Description |
| :--- | :---: | :--- |
| `--only {all,direct,reels}` | `all` | Run both stages (`all`), CDN direct URLs only (`direct`), or `yt-dlp` queue only (`reels`) |
| `--prefer-ytdlp-video` | off | Upgrade `720p` Embed MP4 URLs to **1080p HD** via `yt-dlp` + `ffmpeg` |
| `--split-folders` | off | Sort into `posts/`, `reels/`, `tagged/`, `saved/<collection>/`, `stories/` |
| `--save-captions` | off | Write `captions.md` with relative local media links |
| `--dry-run` / `--force` / `--only-codes` | off | Preview, force overwrite, or target specific shortcodes |
| `--workers N` / `--reel-batch N` | `6` / `0` | Concurrency and `yt-dlp` batch limit |
| `--cookies-from-browser NAME` | none | Pass browser cookies (`chrome`, `edge`, `firefox`, `brave`) for login-gated Reels |

**X / Twitter (`x_download.py`):**
| Flag | Default | Description |
| :--- | :---: | :--- |
| `--export-mode {media,markdown,html}` | `html` | Media only, Markdown (`timeline.md` + `article.md`), or full offline HTML readers |
| `--image-size {orig,large,medium}` | `orig` | Select X image resolution tier |
| `--video-quality {best,720p,480p}` | `best` | Select max MP4 variant quality directly from captured variants |
| `--split-folders` | off | Sort into `posts/`, `replies/`, `reposts/`, `quotes/`, `livestreams/`, `articles/`, `bookmarks/`, `likes/` |
| `--dry-run` / `--force` / `--only-codes` | off | Preview, force overwrite, or retry specific tweet IDs |
| `--workers N` / `--out-dir PATH` | `6` / default | Concurrency and optional custom output directory |

**Pinterest (`pinterest_download.py`):**
| Flag | Default | Description |
| :--- | :---: | :--- |
| `--split-folders` | off | Sort downloads into `<Board Name>/` subfolders (`unsorted/` fallback) |
| `--save-metadata` | off | Write `pins.md` index with titles, descriptions, board names, source links & local links |
| `--dry-run` / `--force` / `--only-codes` | off | Preview, force overwrite, or retry specific Pin IDs |
| `--workers N` / `--out-dir PATH` | `6` / default | Concurrency and optional custom output directory (`downloader/Pinterest/<user>/`) |

**Pixiv (`pixiv_download.py`):**
| Flag | Default | Description |
| :--- | :---: | :--- |
| `--ugoira-format {mp4,gif,zip}` | `mp4` | Ugoira animation output format (`mp4` / `gif` via `ffmpeg`, or raw `zip` + `frames.json`) |
| `--split-folders` | off | Sort into `illustrations/`, `manga/`, `ugoira/`, `novels/` (and `private/` for private bookmarks) |
| `--group-by-tag` | off | Also group bookmarks under `tagged/<Bookmark Tag>/` subfolders |
| `--save-metadata` | off | Write `works.md`, incremental `archive_meta.json` (preserves `ai_tags`), and interactive offline `gallery.html` |
| `--dry-run` / `--force` / `--only-codes` | off | Preview, force overwrite, or retry specific work IDs |
| `--workers N` / `--out-dir PATH` | `4` / default | Concurrency and optional custom output directory (`downloader/Pixiv/<user>/`) |

</details>

---

## 🧪 Automated Tests

Zero external test dependencies—run the full suite (Python downloaders, `serve.py` HTTP/CORS/routing, Hub UI DOM/I18N/Node checks, and X userscript parser/isolation tests) with:

```bash
python -m unittest discover -s tests -p "test_*.py" -v
```

---

## ❓ Troubleshooting & FAQ

<details>
<summary><b>The floating panel does not appear</b></summary>

1. Verify you are on a supported page (Instagram profile/saved, X profile or `x.com/i/history` Bookmarks/Likes).
2. In Chrome/Brave/Edge, open `chrome://extensions` → Tampermonkey **Details** → enable **Allow User Scripts**.
3. Hard-refresh the page (`Ctrl+Shift+R` / `Cmd+Shift+R`).
</details>

<details>
<summary><b>"Local Hub not running" or outdated server warning</b></summary>

1. Close any older Hub terminal window and relaunch `start.bat` / `start.sh` (option `[1]`).
2. If you previously denied Tampermonkey's `@connect 127.0.0.1` prompt, re-enable `127.0.0.1` under Tampermonkey Dashboard → Script → Settings → XHR Security.
</details>

<details>
<summary><b>Why does the profile header count exceed captured posts?</b></summary>

Both Instagram and X keep cached header counters that include deleted, suspended, private, or restricted targets (especially reposted tweets whose original author deleted or locked their account). When pagination reaches the platform's final page, the panel transparently displays this gap—you have captured 100% of all accessible items.
</details>

<details>
<summary><b>Deleting local files and re-downloading</b></summary>

Both `ig_download.py` and `x_download.py` use **disk-truth deduplication**: existing non-empty files are skipped automatically, and if you delete any file or folder locally, re-running immediately restores only what is missing.
</details>

---

## 📁 Repository Layout

```text
IG_Archiver/
├── start.bat                        # Windows env check & Local Control Hub launcher
├── start.sh                         # macOS/Linux env check & Hub launcher
├── userscript/
│   ├── ig-archiver.user.js          # Instagram capture (v2.13.0)
│   ├── x-archiver.user.js           # X / Twitter capture (v1.4.0)
│   ├── pinterest-archiver.user.js   # Pinterest capture (v1.2.0)
│   └── pixiv-archiver.user.js       # Pixiv capture (v1.0.0)
├── picker/
│   └── index.html                   # Multi-platform Local Control Hub & offline picker
├── downloader/
│   ├── serve.py                     # Local-only (127.0.0.1) Hub server (v3.4, stdlib only)
│   ├── ig_download.py               # Instagram CDN + yt-dlp engine -> downloader/IG/<user>/
│   ├── x_download.py                # X / Twitter media + MD/HTML archiver -> downloader/X/<user>/
│   ├── pinterest_download.py        # Pinterest originals + video + pins.md -> downloader/Pinterest/<user>/
│   └── pixiv_download.py            # Pixiv originals + Ugoira MP4 + Novels + gallery.html -> downloader/Pixiv/<user>/
├── tests/                           # Automated unit & integration test suite + fixtures
├── ROADMAP.md                       # Milestone plan (M0 → M4)
└── LICENSE                          # MIT
```

---

## ☕ Support the Author

Media Manifest Hub is 100% free, local-first, and open-source (MIT License). If it saves you time or preserves archives you care about, consider buying me a coffee!

- **Ko-fi (International):** [https://ko-fi.com/dlany](https://ko-fi.com/dlany)
- **爱发电 Afdian (国内支持):** [https://afdian.com/a/dlany](https://afdian.com/a/dlany)

---

## ⚠️ Disclaimer

This project is intended for personal archiving of public or authorized content only. All processing runs locally on your machine—no cookies, credentials, or manifests are ever sent to third-party servers. Please respect platform terms of service, copyright, and rate limits.
