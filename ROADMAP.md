# 🗺️ Roadmap

> **Goal:** Turn a 9-step developer workflow into a **2-part, low-risk, multi-platform archiving experience**: a minimal browser extension for capture + a local desktop Control Hub for visual picking, rich archiving, and downloading.

Every milestone is **usable on its own**. Work done in earlier milestones carries directly forward into later ones.

---

## 🎯 Target Architecture (Final Vision)

Instead of embedding a brand-new browser inside a desktop app (which forces re-login and raises anti-bot friction), the project splits cleanly into two halves:

| Component | Replaces Old Steps | Responsibility |
| :--- | :--- | :--- |
| **Minimal Browser Extension** *(Userscripts during M0–M3 → MV3 Extension in M4)* | **Steps 2–5** *(Tampermonkey setup, script pasting, manual JSON export)* | Runs inside the user's real, logged-in browser (lowest risk of login walls/CAPTCHAs). Handles passive capture, paginated fetching, 429 cooldowns, and one-click **Send to Hub**. |
| **Local Control Hub / Desktop App** | **Steps 6–9** *(Picker import/re-export, CLI commands, reading README)* | Hosts the visual Picker (with per-slide carousel & repost filtering), exposes options as simple toggles, runs CDN / `yt-dlp` / `ffmpeg` / document exporters, streams live logs, and guides the user inline. |

**How they talk:** Clicking **Send to Hub** posts the manifest to a local-only endpoint (`127.0.0.1:18765`). **Offline JSON import/export remains as a permanent fallback.**

---

## 📍 Milestones

| Milestone | Status | What Ships | User Experience |
| :--- | :---: | :--- | :--- |
| **M0 — Baseline** | ✅ Done | Userscript (`v2.7`) + standalone `picker/index.html` + `ig_download.py` (EN/中文) | 9-step developer workflow (fully working) |
| **M1 — Easier Setup** | ✅ Done | `@updateURL`/`@downloadURL` one-click install + `start.bat`/`start.sh` env checker | No code copy-pasting; instant check for Python, `yt-dlp`, and `ffmpeg` |
| **M2 — Local Control Hub** | ✅ Done | `serve.py` (`127.0.0.1`) + redesigned Hub UI (`v2.9.1` userscript) + expanded carousel per-slide selection + live logs + `posts/reels/tagged/stories` subfolder sorting + mixed-carousel `yt-dlp` fix | Eliminates manual JSON juggling, terminal commands, and README switching |
| **M2.5 — Instagram Saves & Text** | 🚧 Next | Capture personal Instagram **Saved** items & Collections (`/saved/`), optional caption/metadata export alongside media | Archive your own bookmarks/collections by folder |
| **M3 — Multi-Platform (X & Pinterest)** | 📋 Planned | Multi-platform manifest schema (`platform`, `blocks`, `variants`, `is_repost`), Hub platform switcher, **X/Twitter** (Posts, Media, **Articles**, **Bookmarks/Saves**, repost/reply filters, Markdown + HTML layout archive, resolution selector), **Pinterest** (profiles & boards) | One unified Hub for Instagram, X, and Pinterest; isolated capture scripts per site |
| **M4 — Desktop App + Store Extension** | 📋 Planned | Package the Hub into a lightweight desktop app (**Tauri**) + wrap capture modules into a minimal **MV3 browser extension** published on official extension stores (**Edge Add-ons**, **Firefox AMO**, **Chrome Web Store**) while keeping **GitHub open-source** | **Zero Tampermonkey, zero terminal, store auto-updates, real browser login state** |

---

## 🧩 Planned Feature Matrix (M2.5 → M3)

| Platform | Target Content | Planned Export Modes & Filters |
| :--- | :--- | :--- |
| **Instagram** | Profiles (`Posts`, `Reels`, `Tagged`, `Stories`) + **Personal Saved / Collections** | Media-only or media + caption metadata; per-slide carousel picking; subfolder sorting by category or collection |
| **X / Twitter** | Profiles (`Posts`, `Media`, **Articles**) + **Personal Bookmarks (Saves)** | • **Export mode:** Media-only vs. Full Post/Article (`Markdown + local assets` + optional self-contained offline `HTML` reader preserving layout & playable video)<br>• **Filters:** Toggle Reposts (Retweets), Replies, and Quotes at both capture and Hub stages<br>• **Resolution:** Choose image size (`orig` / `large` / `medium`) and video quality tier (highest bitrate / 720p / compact) |
| **Pinterest** | Profiles & Public/Personal Boards | Highest-resolution `originals` images/videos; sort into folders by board name |

---

## 🛠️ Required Tools by Milestone

* **M1–M2 (Shipped):** GitHub Raw URLs, `start.bat`/`start.sh`, Python 3.10+ stdlib (`http.server`, `threading`, `subprocess`), HTML/CSS/JS Hub UI, `yt-dlp` + `ffmpeg`.
* **M2.5–M3 (Multi-Platform & Rich Archiving):** Per-platform capture scripts (written as pure JS modules ready to wrap into MV3), Markdown + static HTML archive generator (Python stdlib, zero extra deps), optional `gallery-dl` backend for edge-case platforms.
* **M4 (Desktop App + Extension):**
  * **Browser Extension (MV3):** Same real browser session, clean `MAIN`-world injection, no Tampermonkey CSP prompts. Neutral store branding (no platform trademarks) + strict minimal permissions (`127.0.0.1` + supported domains only).
  * **Desktop Shell:** **Tauri** (small binary using OS WebView) or **Electron**.
  * **Distribution:** Dual release — **Open-source GitHub repo + Releases** (with build scripts for both userscript & extension) alongside **official store listings** (Edge, Firefox, Chrome).

---

## ⚠️ Key Risks & Mitigations

| Risk | Why It Happens | Mitigation |
| :--- | :--- | :--- |
| **HTTP 429 Rate Limiting** *(top risk)* | Rapid API/Embed/`yt-dlp` requests from the same account or IP | `Retry-After` backoff, random jitter, global circuit breaker, batch limits (`Batch: N`, `--reel-batch`), and resumable state (`IndexedDB` + archive files). |
| **Login Walls & New-Device Checks** | Scraping outside the user's everyday browser triggers CAPTCHAs/locks | Capture stays inside the user's real browser via userscript/extension—no credentials ever enter the local app. |
| **Rich Layout Fidelity (X Articles & Threads)** | Articles mix headings, text, quotes, inline images, and videos; PDFs break video playback and page layout | Dual archive format: clean **Markdown + `./assets/`** for longevity/notes + optional **offline HTML reader** for exact visual layout and native `<video>` playback. |
| **Expiring CDN Links (`oe=` / signed URLs)** | Platform media URLs expire after hours | Expiry checks in `--dry-run` / Hub UI; re-sending a fresh manifest skips already-saved files. |
| **Platform API Changes** | Instagram, X, and Pinterest periodically rotate `doc_id`s and GraphQL schemas | Passive request sniffing + isolated capture module per platform so fixes never break other sites. |
| **Extension Store Review & OS Warnings** | Stores reject trademark misuse, YouTube downloading, or unclear host permissions | Neutral project branding, no YouTube support, minimal permissions with clear local-first explanation, reproducible open-source builds on GitHub, and offline JSON fallback. |

---

## 🧭 Core Principles

1. **Local-first & private:** No third-party servers, no uploaded cookies, no credentials stored in the local app.
2. **Real browser for capture:** Lowest possible friction and account-security risk.
3. **One Hub for everything after capture:** Preview, filter, pick individual slides, configure options, and download in one place.
4. **Resumable & open-source by default:** Crashes, stops, or 429 cooldowns never lose progress; full source remains open on GitHub.
