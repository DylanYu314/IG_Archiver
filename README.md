<div align="center">

# 📸 IG Manifest Archiver

**Local-first social media archiving: capture in your real browser → pick visually in a local Control Hub → download in full quality.**

![Bilingual](https://img.shields.io/badge/UI-EN%20%7C%20中文-blue?style=flat-square)
![Local First](https://img.shields.io/badge/Privacy-100%25%20Local-success?style=flat-square)
![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?style=flat-square&logo=python&logoColor=white)
![Zero Deps](https://img.shields.io/badge/Hub%20Server-Zero%20Dependencies-orange?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-lightgrey?style=flat-square)

*No cookies uploaded. No third-party servers. Full **English / 中文** support across the entire workflow.*

[Roadmap](ROADMAP.md) • [How It Works](#-how-it-works) • [One-Time Setup](#-one-time-setup) • [Quick Start (Control Hub)](#-quick-start-local-control-hub) • [Offline CLI Mode](#-offline-cli-mode) • [Troubleshooting](#-troubleshooting--faq)

</div>

---

## ⚡ How It Works

Instead of sending links or cookies to a third-party website (or logging into a suspicious embedded browser), this toolkit keeps capture inside your everyday browser and runs everything else locally on `127.0.0.1`:

```text
  [1] Capture (Real Browser)            [2] Pick & Configure (Local Hub)       [3] Download (Local Engine)
  userscript/ig-archiver.user.js    →   http://127.0.0.1:18765 (serve.py)  →   downloader/ig_download.py
  • Passive GraphQL capture             • Visual grid + expanded carousels     • Concurrent CDN downloads
  • IndexedDB + 429 protection          • Per-slide photo/video selection      • Smart deduplication & resume
  • One-click "Send to Hub"             • Toggles for all options + live log   • yt-dlp + ffmpeg 1080p HD
```

| Component | Purpose | Requirements |
| :--- | :--- | :--- |
| **`start.bat` / `start.sh`** | Environment checker & one-click Local Control Hub launcher | Windows / macOS / Linux |
| **`userscript/ig-archiver.user.js`** | Captures profile manifests in your logged-in browser (`v2.9.1`) | Desktop browser + Tampermonkey |
| **`downloader/serve.py`** | Local-only (`127.0.0.1:18765`) bridge server (zero external Python deps) | Python 3.10+ |
| **`picker/index.html`** | Control Hub UI (also works standalone offline via file drag-and-drop) | Any modern browser |
| **`downloader/ig_download.py`** | Concurrent CDN + `yt-dlp` / `ffmpeg` download engine | Python 3.10+ (`yt-dlp` & `ffmpeg` for 1080p HD) |

---

## 🛠️ One-Time Setup

### Step 1: Install Tampermonkey

1. Install **Tampermonkey** for Chrome, Brave, Edge, or Firefox.
2. **Important for Chrome / Brave / Edge:**
   * Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
   * Find **Tampermonkey** → click **Details**.
   * Turn **ON** **Allow User Scripts** (or **Developer mode** on older Chromium builds).
   * *Without this toggle, the script cannot run on Instagram.*

### Step 2: One-Click Install the Userscript

[![Install Userscript](https://img.shields.io/badge/Tampermonkey-One--Click%20Install-00485B?style=for-the-badge&logo=tampermonkey&logoColor=white)](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/ig-archiver.user.js)

Click the button above and confirm **Install / Update** in Tampermonkey. Auto-updates are configured via `@updateURL` / `@downloadURL`.

<details>
<summary>Manual install fallback</summary>

1. Open `userscript/ig-archiver.user.js` → click **Raw** → copy all.
2. Tampermonkey toolbar icon → **Create a new script...** → paste → `Ctrl+S` / `Cmd+S`.
</details>

### Step 3: Install Python, `yt-dlp`, and `ffmpeg`

> [!NOTE]
> **Python 3.10+** alone is enough to run the Local Control Hub and download photos / 720p Embed MP4s. Install **`yt-dlp`** and **`ffmpeg`** to unlock **1080p HD Reels** and embed-blocked videos.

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

Your browser opens **`http://127.0.0.1:18765/`** with live status pills showing `Python`, `yt-dlp`, and `ffmpeg`. Keep the terminal window open while downloading.

### 2. Capture on Instagram
1. Open any Instagram profile page (`https://www.instagram.com/<username>/`).
2. A compact panel appears in the bottom-right corner with a top status banner:
   * Click the tabs you want (**Posts**, **Reels**, **Tagged**) and scroll slightly once if prompted so the script captures each tab's pagination template.
   * Check only the categories you want to include (**unchecked categories are excluded when sending/exporting**).
3. Click **`1. Fetch Posts`** (`1. 抓取内容`) and wait for it to finish. Progress is saved automatically in IndexedDB.
4. Click **`2. Send to Hub`** (`2. 发送到总控台`).
   * *First time only:* Tampermonkey will ask permission to connect to `127.0.0.1` — click **Always allow domain**.

### 3. Pick & Download in the Hub
1. The Hub tab opens automatically with your captured media loaded.
2. **Carousel picking:** Multi-item posts are expanded side-by-side with color-coded **`Same Post 1/N`** strips so you can uncheck individual slides or toggle an entire post at once. Switch to **Grouped by Post** anytime if you prefer a compact grid.
3. Click any thumbnail to preview full-size media or select/unselect individual slides inside the modal.
4. Choose your download options:
   * **Prefer 1080p HD Video:** Uses `yt-dlp` + `ffmpeg` for 1080p DASH streams instead of 720p Embed MP4s.
   * **Sort into Subfolders:** Organizes files into `posts/`, `reels/`, `tagged/`, and `stories/` subfolders inside `downloader/<username>/`.
   * **⚙ Advanced:** `Dry Run`, stage filter (`Everything` / `Direct` / `HD Video`), video batch cap, and optional browser cookies.
5. Click **`Download (N files)`** to watch live progress, then click **`Open Folder`** when finished.

---

## 💻 Offline CLI Mode

Prefer running manually without the Hub server? Open the **`▸ More options`** drawer in the Instagram panel and click **Export JSON**, optionally filter it by double-clicking **`picker/index.html`**, and run:

```bash
cd downloader
python ig_download.py "username_manifest.json" --dry-run
python ig_download.py "username_manifest.json" --split-folders
```

<details>
<summary><b>🎛️ Full CLI Reference</b></summary>

| Flag | Default | Description |
| :--- | :---: | :--- |
| `--only {all,direct,reels}` | `all` | Run both stages (`all`), CDN direct URLs only (`direct`), or `yt-dlp` queue only (`reels`) |
| `--dry-run` | off | Preview pending, existing, skipped, and expiring (`oe=`) URLs without downloading |
| `--prefer-ytdlp-video` | off | Upgrade `720p` Embed MP4 URLs to **1080p HD** via `yt-dlp` + `ffmpeg` |
| `--split-folders` | off | Sort media into `posts/`, `reels/`, `tagged/`, and `stories/` subfolders |
| `--workers N` | `6` | Concurrent worker threads for CDN direct downloads |
| `--reel-batch N` | `0` (all) | Cap `yt-dlp` items per run (safer for large accounts) |
| `--reel-min-delay S` / `--reel-max-delay S` | `1.0` / `3.0` | Random pause (seconds) between `yt-dlp` downloads |
| `--sleep-requests S` | `1.0` | Value passed to `yt-dlp --sleep-requests` |
| `--cookies-from-browser NAME` | none | Pass browser cookies to `yt-dlp` (`chrome`, `edge`, `firefox`, `brave`) for login-gated Reels |
| `--compat-jpg` | off | Save all images with `.jpg` extension |
| `--lang {en,zh}` | auto | Force CLI output language |

</details>

---

## 🎞️ Quality Tiers & Rate Limits

| Source | Typical Quality | Needs `ffmpeg`? | Best For |
| :--- | :--- | :---: | :--- |
| **CDN Images** | Up to **1440px** (highest candidate) | No | Feed posts, carousels, covers |
| **Embed MP4** (`/embed/captioned/`) | Usually **720p** progressive MP4 | No | Fast inline preview & lightweight saves |
| **`yt-dlp` + `ffmpeg`** | Up to **1080p** DASH *(Instagram cap)* | Yes | Highest quality & embed-blocked Reels |

> [!WARNING]
> **HTTP 429 Rate Limiting:** Both the userscript and `ig_download.py` automatically respect `Retry-After`, apply random jitter, and trip a circuit breaker on `429` / login walls. Existing files and `*_ytdlp_archive.txt` entries are skipped automatically when you resume later.

---

## ❓ Troubleshooting & FAQ

<details>
<summary><b>The floating panel does not appear on Instagram</b></summary>

1. Verify you are on a profile URL (`instagram.com/<username>/`).
2. In Chrome/Brave/Edge, open `chrome://extensions` → Tampermonkey **Details** → enable **Allow User Scripts**.
3. Hard-refresh the page (`Ctrl+Shift+R` / `Cmd+Shift+R`).
</details>

<details>
<summary><b>"Local Hub not running" when clicking Send to Hub</b></summary>

1. Make sure `start.bat` / `start.sh` (option `[1]`) is still running in its terminal window.
2. If you previously denied Tampermonkey's `@connect 127.0.0.1` prompt, re-enable `127.0.0.1` under Tampermonkey Dashboard → Script → Settings → XHR Security.
</details>

<details>
<summary><b>Downloads fail with HTTP 403 / 410</b></summary>

Signed Instagram CDN links expire quickly (`oe=` query parameter). Click **Send to Hub** again from the open Instagram tab to push fresh URLs—already downloaded files are skipped automatically.
</details>

<details>
<summary><b>Mixed photo + video carousels in yt-dlp</b></summary>

Handled automatically: `ig_download.py` downloads image slides directly via CDN and recognizes `yt-dlp`'s harmless `"No video formats found"` messages on image slides inside mixed carousels without aborting the rest of the queue.
</details>

---

## 📁 Repository Layout

```text
IG_Archiver/
├── start.bat                        # Windows env check & Local Control Hub launcher
├── start.sh                         # macOS/Linux env check & Hub launcher
├── userscript/ig-archiver.user.js   # Browser capture, IndexedDB, Send to Hub, EN/中文 UI
├── picker/index.html                # Local Control Hub & offline visual picker, EN/中文 UI
├── downloader/serve.py              # Local-only (127.0.0.1) bridge server (stdlib only)
├── downloader/ig_download.py        # Concurrent CDN + yt-dlp engine, EN/中文 CLI
├── ROADMAP.md                       # Milestone plan (M0 → M4)
└── LICENSE                          # MIT
```

---

## ⚠️ Disclaimer

This project is intended for personal archiving of public or authorized content only. All processing runs locally on your machine—no cookies, credentials, or manifests are ever sent to third-party servers. Please respect platform terms of service, copyright, and rate limits.
