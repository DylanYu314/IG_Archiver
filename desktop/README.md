# Media Manifest Hub — Desktop App (Tauri v2)

Lightweight native desktop shell wrapping the local Media Manifest Hub (`127.0.0.1:18765`) and Python download engines — **zero terminal window, system-tray background downloads, instant focus from the browser extension, and in-app `yt-dlp` / `ffmpeg` setup**.

## Architecture (Lightweight Hybrid Runtime)

1. **Tauri v2 Shell (`desktop/src-tauri/`)**: Uses the OS native WebView (~5 MB shell), single-instance lock, system tray, and native folder picker.
2. **Bundled Python Hub Sidecar (`downloader/hub_sidecar.py`)**: Packaged via `desktop/build_sidecar.py` (PyInstaller one-file binary ~15–20 MB) containing `serve.py` + all 4 zero-dependency downloaders (`ig_download.py`, `x_download.py`, `pinterest_download.py`, `pixiv_download.py`) + `picker/index.html`.
3. **On-Demand `yt-dlp` & `ffmpeg`**: Reuses system binaries if already installed, or downloads the latest official release directly into `<app_data>/bin/` via the clickable status pill inside the Hub UI (keeping the installer around ~20–30 MB and preventing stale `yt-dlp` builds).
4. **Writable User Archive Directory**: Defaults to `~/Downloads/MediaManifestHub/<IG|X|Pinterest|Pixiv>/<user>/` (configurable in-app to any folder, including an existing `downloader/` folder).

## Prerequisites for Local Build

- Python 3.10+ (`pip install pyinstaller`)
- Node.js 20+ (only for `node scripts/build.mjs`)
- Rust toolchain (`rustup` + `cargo`) & Tauri CLI (`cargo install tauri-cli --version "^2"`)
- Platform WebView build deps (Windows: Visual Studio C++ Build Tools + WebView2; macOS: Xcode CLT; Linux: `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`)

## Build Steps

```bash
# 1. Regenerate userscripts, MV3 extension, and neutral icons
node scripts/build.mjs
python scripts/generate_icons.py

# 2. Build the standalone Python Hub sidecar for the current OS/arch
python desktop/build_sidecar.py

# 3. Build the Tauri v2 desktop installer
cd desktop/src-tauri
cargo tauri build
```

> **Note:** GitHub Actions (`.github/workflows/release.yml`) automates all 3 steps across Windows, macOS, and Linux on every tagged release.
