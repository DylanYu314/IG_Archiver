<div align="center">

# 📸 IG Manifest Archiver

**Local-first Instagram profile archiving: capture in browser → pick visually → download in full quality.**

![Bilingual](https://img.shields.io/badge/UI-EN%20%7C%20中文-blue?style=flat-square)
![Local First](https://img.shields.io/badge/Privacy-100%25%20Local-success?style=flat-square)
![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?style=flat-square&logo=python&logoColor=white)
![Zero Deps Picker](https://img.shields.io/badge/Picker-Zero%20Dependencies-orange?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-lightgrey?style=flat-square)

*No cookies uploaded. No server required. Full **English / 中文** support across all three tools.*

[How It Works](#-how-it-works) • [Setup Guide](#-one-time-setup) • [Step-by-Step Usage](#-step-by-step-workflow) • [CLI Reference](#-cli-reference) • [Troubleshooting & FAQ](#-troubleshooting--faq)

</div>

---

## ⚡ How It Works

Instead of sending links to a third-party website (which can't access private/followed accounts and often compresses media), this toolkit runs entirely on your own computer in three modular steps:

```text
  [1] Capture (Browser)              [2] Pick (Optional UI)          [3] Download (Local CLI)
  userscript/ig-archiver.user.js  →  picker/index.html            →  downloader/ig_download.py
  • Passive GraphQL capture          • Double-click to open          • Concurrent CDN downloads
  • IndexedDB + 429 protection       • Filter & preview media        • Auto deduplication
  • Optional 720p Embed MP4          • Export selected JSON          • yt-dlp + ffmpeg 1080p HD
```

| Tool | Required? | What you need |
| :--- | :---: | :--- |
| **`userscript/ig-archiver.user.js`** | **Yes** | Desktop browser + Tampermonkey extension |
| **`picker/index.html`** | Optional | Nothing — double-click to open in any browser |
| **`downloader/ig_download.py`** | **Yes** (for saving files) | Python 3.10+ (`yt-dlp` & `ffmpeg` needed for 1080p Reels) |

---

## 🛠️ One-Time Setup

### Step 1: Install Tampermonkey (Browser Extension)

1. Install **Tampermonkey** for your browser (Chrome, Brave, Edge, or Firefox).
2. **Important for Chrome / Brave / Edge:**
   * Go to `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
   * Find **Tampermonkey** → click **Details**.
   * Turn **ON** the toggle **Allow User Scripts** (or **Developer mode** on older Chromium versions).
   * *If you skip this step, the script will never run on Instagram.*

### Step 2: Add the Userscript
[![Install Userscript](https://img.shields.io/badge/Tampermonkey-One--Click%20Install-00485B?style=for-the-badge&logo=tampermonkey&logoColor=white)](https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/ig-archiver.user.js)
1. In this repo, open **`userscript/ig-archiver.user.js`**.
2. Click **Raw** (top-right of the file view), press `Ctrl+A` → `Ctrl+C` (`Cmd+A` → `Cmd+C` on macOS) to copy everything.
3. Click the **Tampermonkey** icon in your browser toolbar → **Create a new script...**
4. Delete the default template text, paste the copied code, and press **`Ctrl+S` / `Cmd+S`** to save.
5. Make sure the script is **Enabled** (toggle is green/on) in the Tampermonkey Dashboard.

### Step 3: Install Python, `yt-dlp`, and `ffmpeg`

> [!NOTE]
> If you **only** want photos and 720p Embed MP4s, **Python 3.10+** alone is enough. Install **`yt-dlp`** and **`ffmpeg`** if you want **1080p HD Reels** or Reels where Instagram blocks Embed links.

<details>
<summary><b>🪟 Windows (PowerShell)</b></summary>

1. Open **PowerShell** (press `Win`, type `PowerShell`, hit Enter).
2. Run these three commands one by one:
   ```powershell
   winget install Python.Python.3.12
   winget install Gyan.FFmpeg
   pip install -U yt-dlp
   ```
3. **Close and reopen PowerShell** so Windows detects the new `PATH`.
4. Confirm everything is installed:
   ```powershell
   python --version
   yt-dlp --version
   ffmpeg -version
   ```
</details>

<details>
<summary><b>🍎 macOS (Homebrew)</b></summary>

```bash
brew install python yt-dlp ffmpeg
python3 --version && yt-dlp --version && ffmpeg -version
```
*(If `python` isn't found on macOS, use `python3` in all commands below.)*
</details>

<details>
<summary><b>🐧 Linux (Debian / Ubuntu)</b></summary>

```bash
sudo apt update && sudo apt install -y python3 python3-pip ffmpeg
pip install -U yt-dlp
python3 --version && yt-dlp --version && ffmpeg -version
```
</details>

---

## 🚀 Step-by-Step Workflow

### Part 1: Capture a Profile Manifest (On Instagram)

1. Log in to Instagram in your browser and open a **profile page**, e.g. `https://www.instagram.com/<username>/`.
2. Look for the floating **IG Archiver** panel in the **bottom-right corner**.
   * Click **`EN` / `中`** in the top-right of the panel to switch language anytime.
   * Click **`—` / `+`** to collapse or expand it.
3. **Capture pagination templates** *(crucial!)*:
   * Click each tab you want to archive (**Posts**, **Reels**, **Tagged**).
   * If a tab doesn't immediately register, **scroll down slightly once** so Instagram fires its GraphQL request.
   * Check the `Tpl:` line in the panel—wait until the tabs you want show **`✓`** (ready/complete) instead of **`-`**.
   * *Stories (experimental):* Just view the target account's active Story or Highlight; matching items are captured passively into `S:`.
4. **Choose whether to enable `Embed MP4`**:

| Choice | When to pick it |
| :--- | :--- |
| **Leave `Embed MP4` unchecked** *(recommended for best quality)* | You want `ig_download.py` to fetch **1080p HD Reels** via `yt-dlp` + `ffmpeg`. |
| **Check `Embed MP4`** | You want **fast 720p single-file MP4s** playable right inside `picker/index.html` without needing `yt-dlp`/`ffmpeg`. Set **Batch:** to `0` to process all remaining items, or `10`/`20` to run in smaller batches. |

5. Click **Fetch All** (`一键直拉`) and wait until it finishes.
   * Need to pause? Click **Stop** (`停止`) — progress is automatically saved in **IndexedDB**.
6. Click **Export JSON** (`导出 JSON`). Your browser will save `<username>_manifest.json` to your Downloads folder.

<details>
<summary><b>📖 What do all the numbers & labels in the panel mean?</b></summary>

| Label | Meaning |
| :--- | :--- |
| `Unique: 113` (`去重`) | Total deduplicated posts across Posts + Reels + Tagged + Stories |
| `Media: 407` (`媒体`) | Total individual photos/videos (carousels count every slide) |
| `Pending: 9` (`待补`) | Videos that currently only have a cover image and haven't tried Embed extraction yet |
| `yt-dlp: 2` (`仅ytdlp`) | Videos where Instagram's `/embed/captioned/` page had no MP4 URL — automatically skipped in future Embed batches and left for `yt-dlp` |
| `P: 75/75 R: 38 T: 0 S: 0` | Counts per bucket: `Posts` (captured / profile total), `Reels`, `Tagged`, `Stories` |
| `Tpl: P[✓] R[-] T[-]` | Which GraphQL templates have been captured (`-` = click that tab / scroll once) |
| `UID: 123456` | Target account's numeric Instagram user ID (used to prevent Home Feed pollution) |
| `Batch: 0` (`批: 0`) | Embed batch limit: `0` = run all pending items automatically; `>0` = run N items per click (already-processed items are auto-skipped) |
| `Wait 60s` (`冷却 60s`) | Global HTTP 429 cooldown timer. You can still click **Export JSON** while cooling down! |

</details>

---

### Part 2: Preview & Filter (Optional — `picker/index.html`)

Skip this part if you want to download **everything** in `<username>_manifest.json`.

1. Open the repo folder and **double-click `picker/index.html`** (runs locally in your browser, no server needed).
2. Drag and drop `<username>_manifest.json` onto the dashed area (or click **Import Manifest JSON**).
3. Use the top toolbar to narrow down items:
   * **Tabs:** `All` / `Posts` / `Reels` / `Tagged` / `Stories`
   * **Media Filter:** `Single image only` / `Video only` / `Carousel only` / `Missing MP4 URL (yt-dlp)`
   * **Search:** filter by shortcode or owner username
   * **Bulk Actions:** `Select Visible`, `Invert Visible`, `Clear Visible`
4. Click any card's **thumbnail** to open the preview modal (full-size images, inline `<video>` playback for direct/Embed MP4s, or a notice for cover-only `yt-dlp` items).
5. Use the **checkbox** in the top-left corner of any card to include/exclude it.
6. Click **Export Selected JSON** (`导出已选 JSON`) to save `<username>_selected_manifest.json`.

> [!TIP]
> You can also open the original post on Instagram straight from the preview modal using the **Open on Instagram** link.

---

### Part 3: Download Locally (`ig_download.py`)

1. Move your `<username>_manifest.json` (or `<username>_selected_manifest.json`) into the same folder as `ig_download.py` (or keep its full path handy).
2. Open a terminal **in the folder containing `ig_download.py`**:
   * **Windows:** Open the folder in File Explorer → click the address bar → type `powershell` → press Enter.
   * **macOS / Linux:** Open Terminal and run `cd /path/to/ig-manifest-archiver/downloader`.
3. First run a **safe dry-run** (checks counts and expiring links without downloading anything):
   ```bash
   python ig_download.py "username_manifest.json" --dry-run
   ```
4. Then run the actual download:
   ```bash
   python ig_download.py "username_manifest.json"
   ```

**Where do downloaded files go?**
* Everything is saved next to `ig_download.py` inside `./<username>/` (e.g., `downloader/<username>/`).
* By default, files are named using UTC timestamps: `2026-12-08_00-01-24_UTC.jpg` (carousels add `_1`, `_2`, etc.; `yt-dlp` saves as `20261124_<shortcode>.mp4`).
* `yt-dlp` progress is tracked in `<username>_ytdlp_archive.txt` right next to your manifest file. **Re-running the exact same command is safe** — existing files are skipped automatically.

---

## 🎛️ CLI Reference

| Flag | Default | What it does |
| :--- | :---: | :--- |
| `--only {all,direct,reels}` | `all` | Run both stages (`all`), CDN direct URLs only (`direct`), or `yt-dlp` queue only (`reels`) |
| `--dry-run` | off | Preview pending, existing, skipped, and expiring (`oe=`) URLs without downloading |
| `--prefer-ytdlp-video` | off | Upgrade `720p` Embed MP4 URLs to **1080p HD** via `yt-dlp` + `ffmpeg` |
| `--split-folders` | off | Sort media into `reels/`, `tagged/`, and `stories/` subfolders |
| `--workers N` | `6` | Number of concurrent threads for CDN direct downloads |
| `--reel-batch N` | `0` (all) | Limit how many `yt-dlp` Reels run in one command (safer for large accounts) |
| `--reel-min-delay S` / `--reel-max-delay S` | `1.0` / `3.0` | Random pause (seconds) between `yt-dlp` downloads |
| `--sleep-requests S` | `1.0` | Value passed to `yt-dlp --sleep-requests` |
| `--cookies-from-browser NAME` | none | Pass cookies to `yt-dlp` (e.g. `chrome`, `edge`, `firefox`) for restricted/private Reels |
| `--compat-jpg` | off | Save all images with `.jpg` extension (legacy compatibility) |
| `--lang {en,zh}` | auto | Force CLI output language |

### Common Recipes

```bash
# Download photos & direct MP4s right away (skip yt-dlp for now)
python ig_download.py "username_manifest.json" --only direct

# Download Reels in cautious batches of 15
python ig_download.py "username_manifest.json" --only reels --reel-batch 15

# Keep everything organized into subfolders (reels/, tagged/, stories/)
python ig_download.py "username_manifest.json" --split-folders

# Upgrade previously fetched 720p Embed links to 1080p HD
python ig_download.py "username_manifest.json" --prefer-ytdlp-video

# Restricted / login-gated Reels (close browser if Windows locks Chrome cookies)
python ig_download.py "username_manifest.json" --cookies-from-browser firefox
```

---

## 🎞️ Quality Tiers & Rate Limits

| Source | Typical Quality | Needs `ffmpeg`? | Best For |
| :--- | :--- | :---: | :--- |
| **CDN Images** | Up to **1440px** (highest candidate) | No | Feed posts, carousels, covers |
| **Embed MP4** (`/embed/captioned/`) | Usually **720p** progressive MP4 | No | Fast browser preview & lightweight saves |
| **`yt-dlp` + `ffmpeg`** | Up to **1080p** DASH *(Instagram cap)* | Yes | Highest available quality & embed-blocked Reels |

> [!WARNING]
> **About HTTP 429 (Rate Limiting):** Instagram limits rapid sequential requests from the same account/IP. Both the userscript and `ig_download.py` automatically back off using `Retry-After` / exponential jitter and pause via a circuit breaker. **Never spam retries during a cooldown** — export what you have, wait for the timer, and resume cleanly later.

---

## ❓ Troubleshooting & FAQ

<details>
<summary><b>The floating panel does not appear on Instagram</b></summary>

1. Verify you are on a **profile URL** (`instagram.com/<username>/`), not `/explore/`, `/direct/`, `/p/...`, or `/reel/...`.
2. In Chrome/Brave/Edge, open `chrome://extensions` → Tampermonkey **Details** → enable **Allow User Scripts**.
3. Confirm the script is toggled **ON** in Tampermonkey Dashboard.
4. Hard-refresh the page (`Ctrl+Shift+R` / `Cmd+Shift+R`).
</details>

<details>
<summary><b>Counts stay at 0 or <code>Tpl:</code> shows <code>-</code></b></summary>

Click the **Posts**, **Reels**, or **Tagged** tab on the profile once (or scroll slightly down). The script captures Instagram's own GraphQL request passively—without that initial request, it has no pagination template to replay.
</details>

<details>
<summary><b>Some Reels show <code>yt-dlp: N</code> or have no MP4 link after running Embed</b></summary>

Certain Reels omit `video_url` on `/embed/captioned/` (typically due to music copyright, region limits, or embed settings) and only show "Watch on Instagram". The userscript marks them `embed_unavailable` so future Embed batches skip them automatically instead of wasting requests. Run `ig_download.py` to download them with `yt-dlp` + `ffmpeg`.
</details>

<details>
<summary><b>Downloads fail with HTTP 403 / 410</b></summary>

Instagram CDN URLs expire quickly (encoded in the URL's `oe=` parameter). Re-open the profile in your browser, export a fresh `<username>_manifest.json`, and run `ig_download.py` again—anything already saved locally is skipped.
</details>

<details>
<summary><b><code>'python' is not recognized</code> or <code>yt-dlp</code> / <code>ffmpeg</code> not found</b></summary>

* On Windows, **restart PowerShell** after installing via `winget` so `PATH` refreshes.
* On macOS/Linux, try `python3` instead of `python`.
* Double-check with `yt-dlp --version` and `ffmpeg -version`.
</details>

<details>
<summary><b>Will re-running <code>ig_download.py</code> download duplicates?</b></summary>

No—as long as you keep the same folder structure:
* Standard CDN files match by timestamped filename (`YYYY-MM-DD_HH-MM-SS_UTC.*`).
* Legacy `yt-dlp` single-video files match by `*_<shortcode>.mp4`.
* Note: if your old files are flat in `./<username>/` and you later add `--split-folders`, the script looks inside `./<username>/reels/` instead, so keep `--split-folders` consistent per account.
</details>

<details>
<summary><b>Why aren't my downloaded files, manifests, or cookies in Git?</b></summary>

The included `.gitignore` automatically ignores `*_manifest*.json`, `*_ytdlp_archive.txt`, `cookies.txt`, `*.session`, and download folders so you won't accidentally commit personal data.
</details>

---

## 📁 Repository Layout

```text
ig-manifest-archiver/
├── userscript/ig-archiver.user.js   # Browser capture, IndexedDB, Embed MP4, EN/中文 UI
├── picker/index.html                # Standalone visual preview & selector, EN/中文 UI
├── downloader/ig_download.py        # Concurrent CDN + yt-dlp downloader, EN/中文 CLI
├── .gitignore                       # Ignores manifests, archives, cookies & downloads
└── LICENSE                          # MIT
```

---

## ⚠️ Disclaimer

This project is intended for personal archiving of public or authorized content only. All processing runs locally on your machine—no cookies, credentials, or manifests are transmitted to third-party servers. Please respect Instagram's terms of service, copyright, and rate limits.