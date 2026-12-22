# 🗺️ Roadmap

> **Goal:** Turn a 9-step developer workflow into a **2-part, low-risk archiving experience**: a minimal browser extension for capture + a local desktop app for picking, downloading, and guided setup.

Every milestone is **usable on its own**. You can stop at any milestone, and work done in earlier milestones is reused directly in later ones.

---

## 🎯 Target Architecture (Final Vision)

User: 
1. Download repo
2. Install + Configure Tampermonkey
3. Add script 
4. Open a IG page
5. Fetch and export JSON
6. Configure JSON in picker page
7. Export configured JSON from picker 
8. Run commands with this JSON
9. Follow guide from README.me all along

Instead of packing a brand-new embedded browser into a desktop app (which forces users to re-login and raises anti-bot friction), the project splits cleanly into two halves:

| Component | Replaces Old Steps | Responsibility |
| :--- | :--- | :--- |
| **Minimal Browser Extension** | **Steps 2–5** *(Tampermonkey setup, pasting scripts, manual JSON export)* | Runs inside the user's real, logged-in browser (lowest risk of login walls/CAPTCHAs). Handles template capture, paginated fetching, 429 cooldowns, and sends results straight to the local app in one click. |
| **Local Desktop App** | **Steps 6–9** *(Picker import/re-export, terminal commands, reading README)* | Hosts the visual Picker, turns all CLI flags into toggles/inputs, runs concurrent CDN downloads + `yt-dlp`/`ffmpeg`, shows live progress, and embeds step-by-step guidance inside the UI. |

**How they talk:** When the user clicks **Send to App** in the extension, it posts the manifest directly to a local-only endpoint (`127.0.0.1`) hosted by the desktop app. **Offline JSON import/export remains as a fallback.**

---

## 📍 Milestones

| Milestone | What Ships | User Experience |
| :--- | :--- | :--- |
| **M0 — Current** | Userscript (`v2.7`) + standalone `picker/index.html` + `ig_download.py` (EN/中文) | 9 steps (baseline, fully working) |
| **M1 — Easier Setup** | `@updateURL`/`@downloadURL` one-click userscript install + `start.bat`/`start.sh` environment checker | No code copy-pasting; instant check for Python, `yt-dlp`, and `ffmpeg` |
| **M2 — Local Control Hub** | Lightweight local bridge (`127.0.0.1`) + upgraded Picker with built-in downloader, CLI flag toggles, live logs, and in-app `1 → 2 → 3` guide | Eliminates manual JSON juggling, terminal commands, and README switching |
| **M3 — Multi-Platform** | Platform switcher in the Control Hub (`Instagram` / `Pinterest` / `X`) with one independent capture script per platform | Adding or fixing one site never breaks the others |
| **M4 — Desktop App + Extension** | Package the Hub into a desktop app (`.exe`/`.dmg`) + replace Tampermonkey with a minimal dedicated browser extension | **Zero Tampermonkey, zero terminal, real browser login state** |

---

## 🛠️ Required Tools by Milestone

* **M1 (Easier Setup):** GitHub Raw URLs, Windows Batch (`start.bat`), POSIX Shell (`start.sh`).
* **M2 (Local Control Hub):** Python standard library (`http.server`, `threading`, `subprocess`) or **FastAPI**, HTML/CSS/JS frontend (evolved from `picker/index.html`), optional local token header so random websites can't trigger downloads.
* **M3 (Multi-Platform):** Per-platform capture modules (starting with **Pinterest** public boards, then **X/Twitter**), optional **`gallery-dl`** backend for platforms with strict anti-scraping.
* **M4 (Desktop App + Extension):**
  * **Browser Extension (MV3):** Replaces Tampermonkey cleanly—same real Chrome session, one-click install, built-in **Send to App** button.
  * **Desktop Shell:** **Tauri** *(recommended here: tiny binary using the OS WebView since we no longer need a bundled Chromium to browse IG)* or **Electron** if preferred.
  * **Media Engine:** `yt-dlp` + `ffmpeg` (auto-detected locally or fetched on demand—never committed to Git).

---

## ⚠️ Key Risks & Planned Mitigations

| Risk | Why It Happens | Mitigation |
| :--- | :--- | :--- |
| **HTTP 429 Rate Limiting** *(top risk)* | Rapid API/Embed/`yt-dlp` requests from the same account or IP | Keep `Retry-After` backoff, random jitter delays (`2.5–4.5s` for Embed), global cooldown circuit breaker, batch limits (`Batch: N`, `--reel-batch`), and resumable state (`IndexedDB` + `*_ytdlp_archive.txt`). |
| **Login Walls & New-Device Checks** | Scraping outside the user's real browser triggers re-login or CAPTCHAs | Solved by architecture: capture stays inside the user's everyday browser via the extension (no password entry in a third-party app). |
| **720p vs. 1080p Reels & Blocked Embeds** | GraphQL omits `video_versions`; `/embed/captioned/` caps at 720p or omits `video_url` | Dual-engine download: **Embed 720p** for fast previews/light saves + **`yt-dlp` + `ffmpeg`** for **1080p DASH** and `embed_unavailable` items. |
| **Expiring CDN Links (`oe=`)** | Signed Instagram URLs expire quickly (HTTP 403/410) | Show expiry warnings in `--dry-run` / Hub UI; re-sending a fresh manifest safely skips already-downloaded files. |
| **Platform Changes** | Instagram, Pinterest, and X periodically update APIs and `doc_id`s | Passive request sniffing + separate capture module per platform so fixes stay isolated. |
| **Browser Store & OS Warnings** | Unsigned desktop installers trigger SmartScreen/Gatekeeper warnings; store reviews take time | Publish source openly with reproducible build steps; support unpacked developer install alongside optional store submission; keep offline JSON workflow intact. |

---

## 🧭 Core Principles

1. **Local-first & private:** No third-party servers, no uploaded cookies, no credentials stored in the desktop app.
2. **Real browser for capture:** Lowest possible friction and account-security risk.
3. **One UI for everything after capture:** Preview, filter, configure flags, download, and read instructions inside a single window.
4. **Resumable by default:** Crashes, manual stops, or 429 cooldowns never lose progress.