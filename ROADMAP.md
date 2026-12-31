# 🗺️ Roadmap

> **Goal:** Turn a 9-step developer workflow into a **2-part, low-risk, multi-platform archiving experience**: a minimal browser extension for capture + a local desktop Control Hub for visual picking, rich archiving, and downloading.

Every milestone is **usable on its own**. Work done in earlier milestones carries directly forward into later ones.

---

## 🎯 Target Architecture (Final Vision)

Instead of embedding a brand-new browser inside a desktop app (which forces re-login and raises anti-bot friction), the project splits cleanly into two halves:

| Component | Replaces Old Steps | Responsibility |
| :--- | :--- | :--- |
| **Minimal Browser Extension** *(Userscripts during M0–M3 → MV3 Extension in M4)* | **Steps 2–5** *(Tampermonkey setup, script pasting, manual JSON export)* | Runs inside the user's real, logged-in browser (lowest risk of login walls/CAPTCHAs). Handles passive capture, paginated fetching, 429 cooldowns, and one-click **Send to Hub**. |
| **Local Control Hub / Desktop App** | **Steps 6–9** *(Picker import/re-export, CLI commands, reading README)* | Hosts the visual Picker (with per-slide carousel, category & repost filtering), exposes options as simple toggles, runs CDN / `yt-dlp` / `ffmpeg` / document exporters, persists background jobs across reloads, and provides live logs, diagnostics, and 1-click retry. |

**How they talk:** Clicking **Send to Hub** posts the manifest to a local-only endpoint (`127.0.0.1:18765`). **Offline JSON import/export remains as a permanent fallback.**

---

## 📍 Milestones

| Milestone | Status | What Ships | User Experience |
| :--- | :---: | :--- | :--- |
| **M0 — Baseline** | ✅ Done | Userscript (`v2.7`) + standalone `picker/index.html` + `ig_download.py` (EN/中文) | 9-step developer workflow (fully working) |
| **M1 — Easier Setup** | ✅ Done | `@updateURL`/`@downloadURL` one-click install + `start.bat`/`start.sh` env checker | No code copy-pasting; instant check for Python, `yt-dlp`, and `ffmpeg` |
| **M2 — Local Control Hub** | ✅ Done | `serve.py` (`127.0.0.1`) + redesigned Hub UI + expanded carousel per-slide selection + live logs + `posts/reels/tagged/stories` subfolder sorting + mixed-carousel `yt-dlp` fix | Eliminates manual JSON juggling, terminal commands, and README switching |
| **M2.5 — IG Saves, Captions & Hub Reliability** | ✅ Done | Two-card sliding UI (`Profile` ↔ `Saves`, `v2.12.1`) + physically isolated `savedBuckets` + `saved/<collection>/` sorting + `@author` naming + `captions.md` export + persistent background jobs (`serve.py v2.7`) + terminal log echo + 1-click Retry Failed + actionable error diagnostics + disk-truth `.ytdlp_index.json` deduplication + transparent IG count-gap notice | Archive personal collections cleanly without folder contamination; delete & re-download reliably; monitor/retry concurrent background jobs |
| **M3.1 — Multi-Platform Foundation** | ✅ Done | Schema v3 (`platform`, `blocks`, `variants`, `from_quote`, `media_kind`) + `serve.py v3.1` multi-platform routing, CORS, port-conflict guard & `/userscript/*.user.js` local 1-click installer + unified `downloader/IG/`, `downloader/X/`, `downloader/Pinterest/` folders + adaptive Hub UI + automated `unittest` + Node test suite | One unified Hub ready for multiple platforms; instant local userscript updates without pushing to GitHub; zero IG regression |
| **M3.2 — X / Twitter Full Archiver** | ✅ Done | `x-archiver.user.js v1.3.0` (strict owner filtering, mutually-exclusive `Posts / Replies / Reposts / Articles`, `Photos / Videos / Live` filters, quoted-post media extraction, automatic full X Article hydration via `withArticleRichContentState`, 2026 `History` `Bookmarks` & `Likes` support) + `x_download.py` (multi-res media, `timeline.md`, dual **Grid + Timeline** offline `timeline.html` with lightbox & natural aspect ratios, per-article `article.md` + `index.html` + `./assets/`) | Clean, accurate X archiving with zero foreign-tweet pollution, full offline Article reading, and Grid+Timeline browsing for large accounts |
| **M3.3 — Pinterest Archiver** | ✅ Done | `pinterest-archiver.user.js` + `pinterest_download.py` (two-card `Current Board` ↔ `Profile` UI, GET/POST `/resource/*` sniffing & bookmark replay, `originals` HD extraction, MP4/HLS Video Pins & Story/Carousel Pins, accurate ad filtering, transparent count audit, per-board folders & `pins.md`) + `serve.py` regional Pinterest CORS | Complete 3-platform M3 suite (Instagram + X + Pinterest) inside one unified Local Control Hub |
| **M3.4 — Incremental Archiving (All Platforms)** | ✅ Done | `serve.py` read-only disk-truth ID scanner (`GET /api/known-ids`, `POST /api/local-status`) + Hub **`✓ On Disk`** badge, **`New Only`** filter & **`Uncheck On-Disk`** button + opt-in **`New only` (incremental stop)** toggle across all platforms | Return months later with zero saved JSON: scan local folders automatically, stop paging once old items are reached, and pick only newly added content |
| **M3.5 — Pixiv Archiver** | ✅ Done | `pixiv-archiver.user.js v1.0.0` (two-card `Artist Works` ↔ `Bookmarks` UI: Illust/Manga/Ugoira/Novel/Collections, Public `rest=show` & Private `rest=hide`, Bookmark Tags, Deleted/Masked tracking, Incremental mode) + `pixiv_download.py` (HD originals with Referer, Ugoira→MP4/GIF via `ffmpeg`, offline Novel HTML+MD reader, interactive tag-filtering `gallery.html`, incremental `archive_meta.json` preserving `ai_tags`, `works.md` & `deleted_works.md`) + `serve.py v3.4` `/api/pixiv-img` strict local preview proxy | Full 4-platform M3 archiving suite (Instagram + X + Pinterest + Pixiv) inside one local Control Hub |
| **M4 — Desktop App + Store Extension** | 🚧 **Next** | Package the Hub into a lightweight desktop app (**Tauri**) + wrap capture modules into a minimal **MV3 browser extension** published on official extension stores (**Edge Add-ons**, **Firefox AMO**, **Chrome Web Store**) while keeping **GitHub open-source** | **Zero Tampermonkey, zero terminal, store auto-updates, real browser login state** |

---

## 🧩 Platform Feature Matrix (M3 Complete ✅)

| Platform | Status | Target Content | Export Modes & Filters |
| :--- | :---: | :--- | :--- |
| **Instagram** | ✅ Shipped (M2.5 / M3.1) | Profiles (`Posts`, `Reels`, `Tagged`, `Stories`) + **Personal Saved Collections** | Media-only or media + `captions.md`; expanded per-slide carousel picking; `downloader/IG/<user>/` subfolder sorting; disk-truth dedup & 1-click retry |
| **X / Twitter** | ✅ Shipped (M3.2) | Profiles (`Posts`, `Replies`, `Reposts`, **Articles**, `Photos / Videos / Livestreams`) + **History (`Bookmarks` & `Likes`)** | • **Export mode:** Media-only, Markdown (`timeline.md` + `article.md`), or offline **Grid + Timeline `timeline.html`** & per-article `index.html` reader<br>• **Filters:** Mutually-exclusive category tabs, strict owner filter, quoted-media extraction (`quotes/`), photo/video/live filters<br>• **Resolution:** Image size (`orig` / `large` / `medium`) and MP4 video tier (Best / `≤720p` / `≤480p`) |
| **Pinterest** | ✅ Shipped (M3.3) | **Boards / Board Sections** & **Profile Pins (`_saved` / `_created`)** | Highest-resolution `originals` images (with `.png`/`.webp` CDN fallback), direct MP4 & HLS Video Pins, multi-page Story/Idea Pins, automatic ad filtering, per-board sorting into `downloader/Pinterest/<user>/<board>/`, and `pins.md` metadata index |
| **Pixiv** | ✅ Shipped (M3.5) | **Artist Works** & **Bookmarks** (`Illust`, `Manga`, `Ugoira`, `Novel`, `Collections`; Public & Private) | Highest-resolution originals (with `Referer`), **Ugoira → MP4** (default) / GIF / ZIP via `ffmpeg`, offline Novel HTML+Markdown reader, interactive offline **`gallery.html`** (tag cloud + multi-tag filter + lightbox), incremental **`archive_meta.json`** (`ai_tags`-ready), R-18/AI filters, Deleted/Masked work trace report (`deleted_works.md`), local `pximg.net` preview proxy, and incremental updates |

---

## 🛠️ Required Tools by Milestone

* **M1–M3.3 (Shipped):** GitHub Raw URLs + local `/userscript/` installer, `start.bat`/`start.sh`, Python 3.10+ stdlib (`http.server`, `threading`, `subprocess`), HTML/CSS/JS Hub UI & offline readers, `yt-dlp` + `ffmpeg`, Python `unittest` + Node verification harness.
* **M4 (Next — Desktop App + Extension):**
  * **Browser Extension (MV3):** Same real browser session, clean `MAIN`-world injection, no Tampermonkey CSP prompts. Neutral store branding (no platform trademarks) + strict minimal permissions (`127.0.0.1` + supported domains only).
  * **Desktop Shell:** **Tauri** (small binary using OS WebView) or **Electron**.
  * **Distribution:** Dual release — **Open-source GitHub repo + Releases** (with build scripts for both userscript & extension) alongside **official store listings** (Edge, Firefox, Chrome).

---

## ⚠️ Key Risks & Mitigations

| Risk | Why It Happens | Mitigation |
| :--- | :--- | :--- |
| **HTTP 429 Rate Limiting** *(top risk)* | Rapid API/Embed/`yt-dlp` requests from the same account or IP | `x-rate-limit-reset` / `Retry-After` backoff, random jitter, global circuit breaker, batch limits, resumable `IndexedDB`, and Hub **1-click Retry Failed**. |
| **Login Walls & New-Device Checks** | Scraping outside the user's everyday browser triggers CAPTCHAs/locks | Capture stays inside the user's real browser via userscript/extension—no credentials ever enter the local app. |
| **Stale Archive Lockouts** | Global `yt-dlp` archive text files skip videos even after local files are deleted | Solved in M2.5+: disk-truth per-folder checks + `.ytdlp_index.json` + optional `--force`. |
| **Rich Layout Fidelity (X Articles & Threads)** | Articles mix headings, text, quotes, inline images, and videos; PDFs break video playback and layout | Solved in M3.2: single-request `withArticleRichContentState` capture + clean `article.md` + self-contained offline `index.html` & Grid+Timeline `timeline.html` with natural aspect ratios. |
| **Expiring CDN Links (`oe=` / signed URLs)** | Platform media URLs expire after hours | Expiry checks in `--dry-run` / Hub diagnostics; re-sending a fresh manifest skips already-saved files. |
| **Platform API Changes** | Instagram, X, and Pinterest periodically rotate `doc_id`s, operation names, and routes | Structure-first GraphQL/REST sniffing + isolated capture module per platform so fixes never break other sites. |
| **Extension Store Review & OS Warnings** | Stores reject trademark misuse, YouTube downloading, or unclear host permissions | Neutral project branding, no YouTube support, minimal permissions with clear local-first explanation, reproducible open-source builds on GitHub, and offline JSON fallback. |

---

## 🧭 Core Principles

1. **Local-first & private:** No third-party servers, no uploaded cookies, no credentials stored in the local app.
2. **Real browser for capture:** Lowest possible friction and account-security risk.
3. **One Hub for everything after capture:** Preview, filter, pick individual slides, track concurrent background jobs, retry failures, and download in one place.
4. **Resumable & open-source by default:** Crashes, stops, reloads, or 429 cooldowns never lose progress; full source remains open on GitHub.
