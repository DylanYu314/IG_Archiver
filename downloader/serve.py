#!/usr/bin/env python3
"""Local Control Hub server (M3.1 / v3.0) for Media Manifest Archiver.

Zero external dependencies (Python 3.10+ stdlib only).
Listens strictly on 127.0.0.1 to bridge browser userscripts, visual Picker, and platform downloaders.
Features:
- Multi-platform Schema v3 routing (Instagram, X/Twitter, Pinterest) with full v1/v2 backwards compatibility
- Unified per-platform output directories: downloader/IG/<user>, downloader/X/<user>, downloader/Pinterest/<user>
- Persistent background jobs with live log streaming AND terminal echo
- Structured [HUB_SUMMARY] parsing (downloaded / skipped / failed / diagnostics)
- One-click retry for failed or interrupted jobs (POST /api/job/<id>/retry)
- Recent manifest switcher (GET /api/manifests)
"""

import argparse
import io
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
import webbrowser
import zipfile
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

try:
    from archive_helpers import (
        clear_account_ledger,
        export_ledger_bundle,
        import_ledger_bundle,
        load_account_ledger,
    )
except ImportError:
    from downloader.archive_helpers import (
        clear_account_ledger,
        export_ledger_bundle,
        import_ledger_bundle,
        load_account_ledger,
    )

HUB_VERSION = "3.5"
MEDIA_EXTS = {
    ".jpg", ".jpeg", ".png", ".webp", ".gif",
    ".mp4", ".mov", ".webm", ".mkv",
}
PIXIV_EXTS = MEDIA_EXTS | {".zip"}
IG_EPOCH_MS = 1314220021721
IG_UTC_PREFIX_RE = re.compile(r"^(?:@[A-Za-z0-9._-]+_)?(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_UTC(?:$|_)")
IG_SAVED_CODE_RE = re.compile(
    r"^(?:@[A-Za-z0-9._-]+_)?(?:\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_UTC|no_date)_(?:@[A-Za-z0-9._-]+_)?(story_\d+|[A-Za-z0-9_-]{5,30})(?:_\d+)?$"
)
X_STEM_RE = re.compile(
    r"^(?:(?:@[A-Za-z0-9._-]+_)?(?:\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_UTC_|no_date_)(?:quote_)?(?:@[A-Za-z0-9._-]+_)?|\d{2}_(?:cover|asset)_)(\d{5,22})(?:_\d+)?$"
)
X_ARTICLE_DIR_RE = re.compile(r"^(?:\d{4}-\d{2}-\d{2}|no_date)_(\d{5,22})(?:_|$)")
X_STATUS_URL_RE = re.compile(r"/status/(\d{5,22})\b")
PIN_STEM_RE = re.compile(r"^(?:\d{4}-\d{2}-\d{2}_|pin_|no_date_)(\d{5,22})(?:_\d{2})?$")
PIXIV_STEM_RE = re.compile(r"^(?:.+_)?(?:\d{4}-\d{2}-\d{2}|no_date)_(\d{5,22})(?:_p\d+|_ugoira)?$")
PIXIV_NOVEL_DIR_RE = re.compile(r"^(?:.+_)?(?:\d{4}-\d{2}-\d{2}|no_date)_(\d{5,22})(?:_|$)")
PIXIV_NOVEL_URL_RE = re.compile(r"/novel/show\.php\?id=(\d+)")
PIXIV_PROXY_HOSTS = {"i.pximg.net", "s.pximg.net"}
DOWNLOADER_DIR = Path(__file__).resolve().parent
REPO_ROOT = DOWNLOADER_DIR.parent
_FROZEN_BASE = Path(getattr(sys, "_MEIPASS", REPO_ROOT)) if getattr(sys, "frozen", False) else REPO_ROOT
PICKER_HTML = _FROZEN_BASE / "picker" / "index.html"
USERSCRIPT_DIR = _FROZEN_BASE / "userscript"

# M4 Desktop / Custom Data Directory & Managed Tooling globals
# When DATA_DIR is None (default CLI / start.bat mode), get_archive_root() returns DOWNLOADER_DIR
# so existing repo workflows and test monkeypatches remain 100% backwards-compatible.
DATA_DIR: Path | None = None
BIN_DIR: Path | None = None
CONFIG_FILE: Path | None = None
DESKTOP_MODE: bool = False
USE_LEDGER: bool = False
ACTIVE_SERVER: ThreadingHTTPServer | None = None
TOOL_INSTALL_STATE: dict[str, dict] = {}

PLATFORM_CONFIG: dict[str, dict[str, str]] = {
    "instagram": {
        "folder": "IG",
        "tag": "IG",
        "script": "ig_download.py",
        "default_user": "instagram_user",
    },
    "x": {
        "folder": "X",
        "tag": "X",
        "script": "x_download.py",
        "default_user": "x_user",
    },
    "pinterest": {
        "folder": "Pinterest",
        "tag": "Pin",
        "script": "pinterest_download.py",
        "default_user": "pinterest_user",
    },
    "pixiv": {
        "folder": "Pixiv",
        "tag": "Pixiv",
        "script": "pixiv_download.py",
        "default_user": "pixiv_user",
    },
}

PLATFORM_ALIASES = {
    "instagram": "instagram",
    "ig": "instagram",
    "x": "x",
    "twitter": "x",
    "pinterest": "pinterest",
    "pin": "pinterest",
    "pixiv": "pixiv",
}

MANIFESTS: dict[str, dict] = {}
MANIFEST_META: dict[str, dict] = {}
LATEST_MANIFEST_ID: str | None = None
JOBS: dict[str, dict] = {}
STATE_LOCK = threading.Lock()


def normalize_platform(val: object) -> str:
    key = str(val or "").strip().lower()
    return PLATFORM_ALIASES.get(key, "instagram")


def sanitize_username(name: str, fallback: str = "instagram_user") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (name or "").strip())
    return cleaned.strip(".") or fallback


def _ig_estimate_ts_from_pk(pk_val) -> int | None:
    if pk_val is None:
        return None
    s = str(pk_val).split("_")[0].strip()
    if not s.isdigit() or not (15 <= len(s) <= 22):
        return None
    try:
        sec = ((int(s) >> 23) + IG_EPOCH_MS) // 1000
        return sec if sec > 1000000000 else None
    except Exception:
        return None


def get_archive_root() -> Path:
    return DATA_DIR.expanduser().resolve() if DATA_DIR is not None else DOWNLOADER_DIR.resolve()


def get_temp_manifest_dir() -> Path:
    if DATA_DIR is not None:
        tmp_dir = (DATA_DIR.expanduser().resolve() / ".tmp")
        tmp_dir.mkdir(parents=True, exist_ok=True)
        return tmp_dir
    return DOWNLOADER_DIR.resolve()


def get_managed_bin_dir() -> Path | None:
    if BIN_DIR is not None:
        return BIN_DIR.expanduser().resolve()
    if DESKTOP_MODE and DATA_DIR is not None:
        return (DATA_DIR.expanduser().resolve() / ".bin")
    return None


def resolve_tool_path(tool_name: str) -> tuple[str | None, bool]:
    """Return (executable_path, is_managed) checking managed BIN_DIR first, then system PATH."""
    managed_dir = get_managed_bin_dir()
    exe_names = [f"{tool_name}.exe", tool_name] if sys.platform.startswith("win") else [tool_name]
    if managed_dir is not None and managed_dir.is_dir():
        for exe in exe_names:
            cand = managed_dir / exe
            if cand.is_file() and cand.stat().st_size > 0:
                return str(cand), True
    found = shutil.which(tool_name)
    return (found, False) if found else (None, False)


def load_hub_config(cfg_path: Path) -> dict:
    try:
        if cfg_path.is_file():
            raw = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                return raw
    except Exception:
        pass
    return {}


def save_hub_config() -> None:
    if CONFIG_FILE is None:
        return
    try:
        CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "data_dir": str(DATA_DIR.expanduser().resolve()) if DATA_DIR is not None else "",
            "use_ledger": bool(USE_LEDGER),
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        CONFIG_FILE.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception as exc:
        print(f"[Hub] Warning: failed to persist config: {exc}", flush=True)


def validate_custom_data_dir(raw_path: str) -> tuple[Path | None, str | None]:
    txt = str(raw_path or "").strip()
    if not txt:
        return None, "Path cannot be empty"
    try:
        cand = Path(txt).expanduser().resolve()
    except Exception as exc:
        return None, f"Invalid path: {exc}"
    if not cand.is_absolute():
        return None, "Archive folder must be an absolute path"
    if cand == cand.parent:
        return None, "Refusing to use filesystem root as archive folder"
    try:
        cand.mkdir(parents=True, exist_ok=True)
        probe = cand / f".mmh_write_test_{uuid.uuid4().hex[:8]}"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
    except Exception as exc:
        return None, f"Folder is not writable: {exc}"
    return cand, None


def scan_local_archive(platform: str, username: str) -> dict[str, set]:
    """Read-only disk-truth scan returning local post/pin IDs (and IG UTC timestamps).

    Never mutates disk and requires zero external JSON state: deleting a file
    immediately removes its ID/timestamp so recovery/re-download invariants stay intact.
    """
    plat = normalize_platform(platform)
    cfg = PLATFORM_CONFIG[plat]
    safe_user = sanitize_username(username, fallback=cfg["default_user"])
    platform_root = (get_archive_root() / cfg["folder"]).resolve()
    user_root = (platform_root / safe_user).resolve()
    found_ids: set[str] = set()
    found_ts: set[int] = set()
    if not user_root.is_relative_to(platform_root) or not user_root.is_dir():
        return {"ids": found_ids, "timestamps": found_ts}

    try:
        for dirpath, dirnames, filenames in os.walk(user_root):
            cur_dir = Path(dirpath)
            if plat == "x" and cur_dir.name == "articles":
                for dname in dirnames:
                    m = X_ARTICLE_DIR_RE.match(dname)
                    if m:
                        art_dir = cur_dir / dname
                        if (art_dir / "index.html").is_file() or (art_dir / "article.md").is_file():
                            found_ids.add(m.group(1))

            if plat == "pixiv" and cur_dir.name == "novels":
                for dname in dirnames:
                    nov_dir = cur_dir / dname
                    md_file = nov_dir / "novel.md"
                    html_file = nov_dir / "index.html"
                    if not (html_file.is_file() or md_file.is_file()):
                        continue
                    matched_nid = None
                    if md_file.is_file():
                        try:
                            m_url = PIXIV_NOVEL_URL_RE.search(md_file.read_text(encoding="utf-8", errors="ignore"))
                            if m_url:
                                matched_nid = m_url.group(1)
                        except Exception:
                            pass
                    if not matched_nid:
                        m = PIXIV_NOVEL_DIR_RE.match(dname)
                        if m:
                            matched_nid = m.group(1)
                    if matched_nid:
                        found_ids.add(matched_nid)
                        found_ids.add(f"novel_{matched_nid}")

            for fname in filenames:
                fpath = cur_dir / fname
                if plat == "instagram" and fname == ".ytdlp_index.json":
                    try:
                        idx = json.loads(fpath.read_text(encoding="utf-8"))
                        if isinstance(idx, dict):
                            for code, rels in idx.items():
                                if isinstance(rels, list) and any(
                                    (cur_dir / str(r)).is_file() and (cur_dir / str(r)).stat().st_size > 0
                                    for r in rels
                                ):
                                    found_ids.add(str(code))
                    except Exception:
                        pass
                    continue

                if plat == "x" and fname == "timeline.md":
                    try:
                        if fpath.stat().st_size > 0:
                            txt = fpath.read_text(encoding="utf-8", errors="ignore")
                            for m in X_STATUS_URL_RE.finditer(txt):
                                found_ids.add(m.group(1))
                    except Exception:
                        pass
                    continue

                ext = fpath.suffix.lower()
                valid_exts = PIXIV_EXTS if plat == "pixiv" else MEDIA_EXTS
                if ext not in valid_exts:
                    continue
                try:
                    if fpath.stat().st_size <= 0:
                        continue
                except OSError:
                    continue

                stem = fpath.stem
                if plat == "instagram":
                    m_ts = IG_UTC_PREFIX_RE.match(stem)
                    if m_ts:
                        try:
                            dt = datetime.strptime(m_ts.group(1), "%Y-%m-%d_%H-%M-%S").replace(tzinfo=timezone.utc)
                            found_ts.add(int(dt.timestamp()))
                        except ValueError:
                            pass
                    m_code = IG_SAVED_CODE_RE.match(stem)
                    if m_code:
                        cand = m_code.group(1)
                        # Pure numeric suffix like "_1" or "_2" is a carousel index, not a shortcode
                        if not cand.isdigit():
                            found_ids.add(cand)
                elif plat == "x":
                    m = X_STEM_RE.match(stem)
                    if m:
                        found_ids.add(m.group(1))
                elif plat == "pinterest":
                    m = PIN_STEM_RE.match(stem)
                    if m:
                        found_ids.add(m.group(1))
                elif plat == "pixiv":
                    m = PIXIV_STEM_RE.match(stem)
                    if m:
                        found_ids.add(m.group(1))
    except Exception:
        pass
    if USE_LEDGER:
        lpath = get_archive_root() / "_ledger" / f"{plat}_{safe_user}.json"
        l_ids, l_ts = load_account_ledger(lpath)
        found_ids |= l_ids
        if plat == "instagram":
            found_ts |= l_ts
    return {"ids": found_ids, "timestamps": found_ts}


def scan_local_archive_ids(platform: str, username: str) -> set[str]:
    return scan_local_archive(platform, username)["ids"]


def get_supported_platforms() -> dict[str, bool]:
    if getattr(sys, "frozen", False):
        return {plat: True for plat in PLATFORM_CONFIG}
    return {
        plat: (DOWNLOADER_DIR / cfg["script"]).is_file()
        for plat, cfg in PLATFORM_CONFIG.items()
    }


def list_local_userscripts() -> list[dict[str, str]]:
    if not USERSCRIPT_DIR.is_dir():
        return []
    scripts: list[dict[str, str]] = []
    for p in sorted(USERSCRIPT_DIR.glob("*.user.js")):
        if not p.is_file():
            continue
        name = p.stem
        version = ""
        try:
            head = p.read_text(encoding="utf-8", errors="ignore")[:1200]
            m_name = re.search(r"//\s*@name\s+(.+)", head)
            m_ver = re.search(r"//\s*@version\s+([^\s]+)", head)
            if m_name:
                name = m_name.group(1).strip()
            if m_ver:
                version = m_ver.group(1).strip()
        except Exception:
            pass
        scripts.append(
            {
                "filename": p.name,
                "name": name,
                "version": version,
                "url": f"/userscript/{p.name}",
            }
        )
    return scripts


def check_env() -> dict:
    yt_path, yt_managed = resolve_tool_path("yt-dlp")
    ff_path, ff_managed = resolve_tool_path("ffmpeg")
    bdir = get_managed_bin_dir()
    return {
        "python": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "ytdlp": yt_path is not None,
        "ffmpeg": ff_path is not None,
        "ytdlp_managed": yt_managed,
        "ffmpeg_managed": ff_managed,
        "can_install_tools": bdir is not None or DESKTOP_MODE or True,
    }


def _download_binary_atomic(url: str, dest: Path, status_obj: dict) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(
        url,
        headers={"User-Agent": f"MediaManifestHub/{HUB_VERSION}"},
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        total = int(resp.headers.get("Content-Length") or "0")
        got = 0
        with tmp.open("wb") as fp:
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                fp.write(chunk)
                got += len(chunk)
                if total > 0:
                    status_obj["progress"] = min(99, int(got * 100 / total))
    os.replace(tmp, dest)
    if not sys.platform.startswith("win"):
        dest.chmod(dest.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def _install_tool_worker(tool_name: str, target_dir: Path) -> None:
    with STATE_LOCK:
        st = TOOL_INSTALL_STATE.setdefault(tool_name, {})
        st.update({"status": "installing", "progress": 5, "message": f"Downloading {tool_name}...", "error": ""})

    try:
        target_dir.mkdir(parents=True, exist_ok=True)
        if tool_name == "yt-dlp":
            if sys.platform.startswith("win"):
                url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
                dest = target_dir / "yt-dlp.exe"
            elif sys.platform == "darwin":
                url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos"
                dest = target_dir / "yt-dlp"
            else:
                url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"
                dest = target_dir / "yt-dlp"
            _download_binary_atomic(url, dest, st)
            with STATE_LOCK:
                st.update({"status": "done", "progress": 100, "message": f"Installed {dest.name}"})
            return

        if tool_name == "ffmpeg":
            if sys.platform.startswith("win"):
                url = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"
                zip_tmp = target_dir / "ffmpeg_download.zip.part"
                _download_binary_atomic(url, zip_tmp, st)
                st["message"] = "Extracting ffmpeg.exe..."
                extracted = False
                with zipfile.ZipFile(zip_tmp, "r") as zf:
                    for info in zf.infolist():
                        if info.filename.endswith("/bin/ffmpeg.exe") or info.filename.endswith("/bin/ffprobe.exe"):
                            out_name = Path(info.filename).name
                            out_dest = target_dir / out_name
                            tmp_bin = out_dest.with_suffix(".exe.part")
                            with zf.open(info, "r") as src_f, tmp_bin.open("wb") as dst_f:
                                shutil.copyfileobj(src_f, dst_f)
                            os.replace(tmp_bin, out_dest)
                            if out_name == "ffmpeg.exe":
                                extracted = True
                zip_tmp.unlink(missing_ok=True)
                if not extracted:
                    raise RuntimeError("ffmpeg.exe not found inside archive")
                with STATE_LOCK:
                    st.update({"status": "done", "progress": 100, "message": "Installed ffmpeg.exe"})
                return
            raise RuntimeError(
                "Automatic ffmpeg download is currently available on Windows. "
                "On macOS run 'brew install ffmpeg'; on Linux run 'sudo apt install ffmpeg'."
            )

        raise RuntimeError(f"Unsupported tool: {tool_name}")
    except Exception as exc:
        with STATE_LOCK:
            st.update({"status": "error", "error": str(exc), "message": f"Failed: {exc}"})


def start_tool_install(tool_name: str) -> tuple[bool, str]:
    global BIN_DIR
    if tool_name not in ("yt-dlp", "ffmpeg"):
        return False, "Unsupported tool (allowed: yt-dlp, ffmpeg)"
    with STATE_LOCK:
        cur = TOOL_INSTALL_STATE.get(tool_name)
        if cur and cur.get("status") == "installing":
            return True, "Already installing"
    target_dir = get_managed_bin_dir()
    if target_dir is None:
        target_dir = (get_archive_root() / ".bin").resolve()
        BIN_DIR = target_dir
    t = threading.Thread(target=_install_tool_worker, args=(tool_name, target_dir), daemon=True)
    t.start()
    return True, f"Started installing {tool_name} into {target_dir}"


def open_local_folder(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    if sys.platform.startswith("win"):
        os.startfile(str(path))  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(path)])
    else:
        subprocess.Popen(["xdg-open", str(path)])


def summarize_manifest_label(data: dict) -> str:
    platform = normalize_platform(data.get("platform"))
    cfg = PLATFORM_CONFIG[platform]
    tag = cfg["tag"]
    user = str(data.get("username") or cfg["default_user"])
    mode = str(data.get("archive_mode") or "profile").lower()
    posts = data.get("posts") or []

    if platform == "instagram" and mode == "saved":
        cols = sorted(
            {
                str(p.get("collection_name")).strip()
                for p in posts
                if p.get("collection_name")
            }
        )
        if len(cols) == 1:
            return f"[{tag}] @{user} · Saved ({cols[0]})"
        if len(cols) > 1:
            return f"[{tag}] @{user} · Saved ({len(cols)} cols)"
        return f"[{tag}] @{user} · Saved"

    if platform == "x" and mode == "likes":
        return f"[{tag}] Likes"

    if platform == "x" and mode in ("bookmarks", "bookmark", "saved"):
        cols = sorted(
            {
                str(p.get("collection_name") or p.get("folder_name") or "").strip()
                for p in posts
                if p.get("collection_name") or p.get("folder_name")
            }
        )
        if len(cols) == 1:
            return f"[{tag}] @{user} · Bookmarks ({cols[0]})"
        if len(cols) > 1:
            return f"[{tag}] @{user} · Bookmarks ({len(cols)} folders)"
        return f"[{tag}] @{user} · Bookmarks"

    if platform == "pinterest":
        boards = sorted(
            {
                str(p.get("board_name") or p.get("collection_name") or "").strip()
                for p in posts
                if p.get("board_name") or p.get("collection_name")
            }
        )
        if len(boards) == 1:
            return f"[{tag}] @{user} · {boards[0]}"
        if len(boards) > 1:
            return f"[{tag}] @{user} · {len(boards)} boards"

    if platform == "pixiv":
        if mode == "bookmarks":
            return f"[{tag}] Bookmarks ({user})"
        return f"[{tag}] {user}"

    return f"[{tag}] @{user}"


def build_downloader_cmd(
    platform: str,
    manifest_file: Path,
    opts: dict,
    only_codes: list[str] | None = None,
    out_dir: Path | None = None,
) -> tuple[list[str], str | None]:
    plat = normalize_platform(platform)
    cfg = PLATFORM_CONFIG[plat]
    if getattr(sys, "frozen", False):
        cmd = [sys.executable, "--run-downloader", plat, str(manifest_file)]
    else:
        script_path = DOWNLOADER_DIR / cfg["script"]
        if not script_path.is_file():
            return (
                [],
                f"Downloader for '{plat}' ({cfg['script']}) is not installed yet.",
            )
        cmd = [sys.executable, str(script_path), str(manifest_file)]

    if plat == "instagram":
        only = opts.get("only", "all")
        if only in ("all", "direct", "reels"):
            cmd.extend(["--only", only])
        if opts.get("dry_run"):
            cmd.append("--dry-run")
        if opts.get("split_folders"):
            cmd.append("--split-folders")
        if opts.get("prefer_ytdlp_video"):
            cmd.append("--prefer-ytdlp-video")
        if opts.get("compat_jpg"):
            cmd.append("--compat-jpg")
        if opts.get("save_captions"):
            cmd.append("--save-captions")
        if opts.get("force"):
            cmd.append("--force")
        if only_codes:
            cmd.extend(["--only-codes", ",".join(only_codes)])

        try:
            workers = max(1, min(16, int(opts.get("workers", 6))))
            cmd.extend(["--workers", str(workers)])
        except (TypeError, ValueError):
            pass

        try:
            reel_batch = max(0, int(opts.get("reel_batch", 0)))
            if reel_batch > 0:
                cmd.extend(["--reel-batch", str(reel_batch)])
        except (TypeError, ValueError):
            pass

        cookies = str(opts.get("cookies_from_browser") or "").strip().lower()
        if cookies in ("chrome", "edge", "firefox", "brave", "safari", "opera"):
            cmd.extend(["--cookies-from-browser", cookies])

    elif plat == "x":
        export_mode = str(opts.get("export_mode") or "html").strip().lower()
        if export_mode in ("media", "markdown", "html"):
            cmd.extend(["--export-mode", export_mode])
        image_size = str(opts.get("image_size") or "orig").strip().lower()
        if image_size in ("orig", "large", "medium"):
            cmd.extend(["--image-size", image_size])
        video_quality = str(opts.get("video_quality") or "best").strip().lower()
        if video_quality in ("best", "720p", "480p"):
            cmd.extend(["--video-quality", video_quality])
        if opts.get("split_folders", True):
            cmd.append("--split-folders")
        if opts.get("dry_run"):
            cmd.append("--dry-run")
        if opts.get("force"):
            cmd.append("--force")
        if only_codes:
            cmd.extend(["--only-codes", ",".join(only_codes)])
        try:
            workers = max(1, min(16, int(opts.get("workers", 6))))
            cmd.extend(["--workers", str(workers)])
        except (TypeError, ValueError):
            pass
        cookies = str(opts.get("cookies_from_browser") or "").strip().lower()
        if cookies in ("chrome", "edge", "firefox", "brave", "safari", "opera"):
            cmd.extend(["--cookies-from-browser", cookies])

    elif plat == "pinterest":
        if opts.get("split_folders", True):
            cmd.append("--split-folders")
        if opts.get("save_metadata"):
            cmd.append("--save-metadata")
        if opts.get("dry_run"):
            cmd.append("--dry-run")
        if opts.get("force"):
            cmd.append("--force")
        if only_codes:
            cmd.extend(["--only-codes", ",".join(only_codes)])
        try:
            workers = max(1, min(16, int(opts.get("workers", 6))))
            cmd.extend(["--workers", str(workers)])
        except (TypeError, ValueError):
            pass

    elif plat == "pixiv":
        ufmt = str(opts.get("ugoira_format") or "mp4").strip().lower()
        if ufmt in ("mp4", "gif", "zip"):
            cmd.extend(["--ugoira-format", ufmt])
        if opts.get("split_folders", True):
            cmd.append("--split-folders")
        if opts.get("group_by_tag"):
            cmd.append("--group-by-tag")
        if opts.get("save_metadata", True):
            cmd.append("--save-metadata")
        if opts.get("dry_run"):
            cmd.append("--dry-run")
        if opts.get("force"):
            cmd.append("--force")
        if only_codes:
            cmd.extend(["--only-codes", ",".join(only_codes)])
        try:
            workers = max(1, min(12, int(opts.get("workers", 4))))
            cmd.extend(["--workers", str(workers)])
        except (TypeError, ValueError):
            pass

    if out_dir is not None:
        cmd.extend(["--out-dir", str(out_dir)])

    ledger_file = str(opts.get("ledger_file") or "").strip()
    if ledger_file:
        cmd.extend(["--ledger-file", ledger_file])
    if bool(opts.get("use_ledger", USE_LEDGER)):
        cmd.append("--use-ledger")

    lang = str(opts.get("lang") or "").strip().lower()
    if lang in ("zh", "en"):
        cmd.extend(["--lang", lang])
    return cmd, None


def launch_job(
    manifest: dict,
    opts: dict,
    only_codes: list[str] | None = None,
    label_suffix: str = "",
) -> tuple[str, str, str, str]:
    platform = normalize_platform(manifest.get("platform"))
    cfg = PLATFORM_CONFIG[platform]
    username = sanitize_username(
        str(manifest.get("username") or cfg["default_user"]),
        fallback=cfg["default_user"],
    )
    job_id = uuid.uuid4().hex[:12]
    manifest_file = get_temp_manifest_dir() / f"{platform}_{username}_hub_{job_id}_manifest.json"
    custom_out = (get_archive_root() / cfg["folder"] / username) if DATA_DIR is not None else None
    job_opts = dict(opts)
    if not job_opts.get("ledger_file"):
        job_opts["ledger_file"] = str(get_archive_root() / "_ledger" / f"{platform}_{username}.json")
    if "use_ledger" not in job_opts:
        job_opts["use_ledger"] = USE_LEDGER

    cmd, err_msg = build_downloader_cmd(
        platform, manifest_file, job_opts, only_codes=only_codes, out_dir=custom_out
    )
    if err_msg:
        raise FileNotFoundError(err_msg)

    manifest_file.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    label = summarize_manifest_label(manifest)
    if opts.get("dry_run"):
        label = f"{label} [Dry Run]"
    if label_suffix:
        label = f"{label} {label_suffix}"

    script_name = Path(cmd[1]).name
    with STATE_LOCK:
        JOBS[job_id] = {
            "status": "running",
            "exit_code": None,
            "lines": [
                f"$ python {script_name} {manifest_file.name} " + " ".join(cmd[3:])
            ],
            "proc": None,
            "platform": platform,
            "username": username,
            "label": label,
            "created_at": time.time(),
            "finished_at": None,
            "dry_run": bool(opts.get("dry_run")),
            "summary": None,
            "manifest": manifest,
            "options": dict(opts),
        }
        if len(JOBS) > 20:
            for old_id in list(JOBS.keys()):
                if len(JOBS) <= 20:
                    break
                if old_id != job_id and JOBS[old_id]["status"] != "running":
                    JOBS.pop(old_id, None)

    print(f"\n[Hub] Starting job {job_id}: {label}", flush=True)
    t = threading.Thread(
        target=run_download_job,
        args=(job_id, cmd, manifest_file),
        daemon=True,
    )
    t.start()
    return job_id, platform, username, label


def run_download_job(
    job_id: str, cmd: list[str], temp_manifest: Path | None = None
) -> None:
    job = JOBS[job_id]
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    managed_bin = get_managed_bin_dir()
    if managed_bin is not None and managed_bin.is_dir():
        env["PATH"] = str(managed_bin) + os.pathsep + env.get("PATH", "")

    try:
        proc = subprocess.Popen(
            cmd,
            cwd=str(DOWNLOADER_DIR),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env=env,
        )
        with STATE_LOCK:
            job["proc"] = proc

        assert proc.stdout is not None
        try:
            for raw_line in proc.stdout:
                line = raw_line.rstrip("\r\n")
                if line.startswith("[HUB_SUMMARY] "):
                    try:
                        parsed = json.loads(line[len("[HUB_SUMMARY] ") :])
                        with STATE_LOCK:
                            job["summary"] = parsed
                    except Exception:
                        pass
                    continue
                print(f"[{job['label']}] {line}", flush=True)
                with STATE_LOCK:
                    job["lines"].append(line)
        finally:
            try:
                proc.stdout.close()
            except Exception:
                pass

        rc = proc.wait()
        with STATE_LOCK:
            if job["status"] != "stopped":
                summary = job.get("summary") or {}
                failed_cnt = int(summary.get("failed") or 0)
                if rc != 0:
                    job["status"] = "error"
                elif failed_cnt > 0:
                    job["status"] = "partial"
                else:
                    job["status"] = "done"
            job["exit_code"] = rc
            job["proc"] = None
            job["finished_at"] = time.time()
        print(
            f"[Hub] Job {job_id} ({job['label']}) finished -> status={job['status']} rc={rc}",
            flush=True,
        )
    except Exception as exc:
        print(f"[Hub Error] Job {job_id}: {exc}", flush=True)
        with STATE_LOCK:
            job["lines"].append(f"[Hub Error] {exc}")
            job["status"] = "error"
            job["exit_code"] = -1
            job["proc"] = None
            job["finished_at"] = time.time()
    finally:
        if temp_manifest is not None:
            try:
                temp_manifest.unlink(missing_ok=True)
            except Exception:
                pass


def serialize_job_meta(jid: str, j: dict) -> dict:
    summary = j.get("summary")
    failed_codes = (summary or {}).get("failed_codes") or []
    can_retry = j["status"] in ("partial", "error", "stopped") or bool(failed_codes)
    return {
        "job_id": jid,
        "platform": j.get("platform", "instagram"),
        "username": j["username"],
        "label": j["label"],
        "status": j["status"],
        "exit_code": j["exit_code"],
        "line_count": len(j["lines"]),
        "created_at": j["created_at"],
        "finished_at": j.get("finished_at"),
        "dry_run": j.get("dry_run", False),
        "summary": summary,
        "can_retry": can_retry,
    }


PINTEREST_ORIGIN_RE = re.compile(
    r"^https://(?:www|[a-z]{2})\.pinterest\.(?:com|co\.uk|jp|ca|de|fr|com\.au|es|it|kr|com\.mx|at|ch|nl|se|dk|ie|nz|pt|ph|cl|co)$",
    re.IGNORECASE,
)
EXT_ORIGIN_RE = re.compile(
    r"^(?:chrome-extension://[a-p]{32}|moz-extension://[0-9a-f-]{36})$",
    re.IGNORECASE,
)


def build_handler(port: int):
    local_origins = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
    if DESKTOP_MODE:
        local_origins |= {"tauri://localhost", "http://tauri.localhost"}
    capture_origins = local_origins | {
        "https://www.instagram.com",
        "https://x.com",
        "https://twitter.com",
        "https://www.pinterest.com",
        "https://www.pixiv.net",
    }

    def is_allowed_capture_origin(origin: str) -> bool:
        return (
            origin in capture_origins
            or bool(PINTEREST_ORIGIN_RE.match(origin))
            or bool(EXT_ORIGIN_RE.match(origin))
        )

    class HubHandler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def _origin(self) -> str:
            return (self.headers.get("Origin") or "").strip()

        def _send_cors(self, allowed_origin: str):
            if allowed_origin:
                self.send_header("Access-Control-Allow-Origin", allowed_origin)
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")

        def _send_json(self, code: int, payload: dict, allow_capture: bool = False):
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            origin = self._origin()
            is_ok = (
                is_allowed_capture_origin(origin)
                if allow_capture
                else (origin in local_origins)
            )
            allowed = origin if is_ok else ""
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self._send_cors(allowed)
            self.end_headers()
            self.wfile.write(raw)

        def _read_json_body(self) -> dict | None:
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                return None
            if length <= 0 or length > 50 * 1024 * 1024:
                return None
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
                return data if isinstance(data, dict) else None
            except Exception:
                return None

        def do_OPTIONS(self):
            origin = self._origin()
            if origin and not is_allowed_capture_origin(origin):
                self.send_response(403)
                self.end_headers()
                return
            self.send_response(204)
            self._send_cors(origin)
            self.end_headers()

        def do_GET(self):
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)

            if path in ("/", "/index.html"):
                if not PICKER_HTML.exists():
                    self._send_json(
                        404, {"ok": False, "error": "picker/index.html not found"}
                    )
                    return
                body = PICKER_HTML.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if path.startswith("/userscript/"):
                fname = path[len("/userscript/") :]
                if not re.fullmatch(r"[A-Za-z0-9._-]+\.user\.js", fname):
                    self._send_json(403, {"ok": False, "error": "Invalid userscript name"})
                    return
                target = (USERSCRIPT_DIR / fname).resolve()
                if not target.is_relative_to(USERSCRIPT_DIR.resolve()) or not target.is_file():
                    self._send_json(404, {"ok": False, "error": "Userscript not found"})
                    return
                body = target.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/javascript; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
                return

            if path == "/api/health":
                with STATE_LOCK:
                    latest = LATEST_MANIFEST_ID
                    running_jobs = sum(
                        1 for j in JOBS.values() if j["status"] == "running"
                    )
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "hub_version": HUB_VERSION,
                        "desktop_mode": DESKTOP_MODE,
                        "use_ledger": bool(USE_LEDGER),
                        "extension_ready": True,
                        "data_dir": str(get_archive_root()),
                        "is_custom_data_dir": DATA_DIR is not None,
                        "env": check_env(),
                        "supported_platforms": get_supported_platforms(),
                        "userscripts": list_local_userscripts(),
                        "latest_manifest_id": latest,
                        "running_jobs": running_jobs,
                    },
                    allow_capture=True,
                )
                return

            if path == "/api/settings":
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "data_dir": str(get_archive_root()),
                        "default_data_dir": str(DOWNLOADER_DIR.resolve()),
                        "is_custom_data_dir": DATA_DIR is not None,
                        "desktop_mode": DESKTOP_MODE,
                        "use_ledger": bool(USE_LEDGER),
                        "bin_dir": str(get_managed_bin_dir()) if get_managed_bin_dir() else "",
                    },
                )
                return

            if path == "/api/ledger/export":
                f_plat = str((qs.get("platform") or [""])[0]).strip().lower()
                f_user = str((qs.get("username") or [""])[0]).strip()
                if f_plat:
                    f_plat = normalize_platform(f_plat)
                bundle = export_ledger_bundle(get_archive_root() / "_ledger", f_plat, f_user)
                raw = json.dumps(bundle, ensure_ascii=False, indent=2).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Disposition", 'attachment; filename="mmh_archive_ledger.json"')
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return

            if path == "/api/tools/status":
                with STATE_LOCK:
                    tools_copy = {k: dict(v) for k, v in TOOL_INSTALL_STATE.items()}
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "env": check_env(),
                        "tasks": tools_copy,
                    },
                )
                return

            if path == "/api/pixiv-img":
                raw_url = str((qs.get("url") or [""])[0]).strip()
                u = urlparse(raw_url)
                if u.scheme != "https" or (u.hostname or "").lower() not in PIXIV_PROXY_HOSTS:
                    self._send_json(403, {"ok": False, "error": "Only official pximg.net HTTPS image URLs allowed"})
                    return
                try:
                    req = urllib.request.Request(
                        raw_url,
                        headers={
                            "User-Agent": (
                                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
                            ),
                            "Referer": "https://www.pixiv.net/",
                        },
                    )
                    with urllib.request.urlopen(req, timeout=15) as resp:
                        data = resp.read()
                        ctype = resp.headers.get("Content-Type") or "image/jpeg"
                    self.send_response(200)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Length", str(len(data)))
                    self.send_header("Cache-Control", "private, max-age=3600")
                    self.end_headers()
                    self.wfile.write(data)
                except urllib.error.HTTPError as exc:
                    self.send_response(exc.code)
                    self.end_headers()
                except Exception:
                    self.send_response(502)
                    self.end_headers()
                return

            if path == "/api/known-ids":
                origin = self._origin()
                if origin and not is_allowed_capture_origin(origin):
                    self._send_json(403, {"ok": False, "error": "Forbidden origin"})
                    return
                plat = normalize_platform((qs.get("platform") or ["instagram"])[0])
                raw_user = str((qs.get("username") or [""])[0]).strip()
                if not raw_user or ".." in raw_user or "/" in raw_user or "\\" in raw_user:
                    self._send_json(
                        400, {"ok": False, "error": "Missing or invalid username"}, allow_capture=True
                    )
                    return
                scan = scan_local_archive(plat, raw_user)
                ids = sorted(scan["ids"])
                timestamps = sorted(scan["timestamps"])
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "platform": plat,
                        "username": sanitize_username(raw_user, fallback=PLATFORM_CONFIG[plat]["default_user"]),
                        "count": len(ids) + (len(timestamps) if plat == "instagram" else 0),
                        "ids": ids,
                        "timestamps": timestamps,
                    },
                    allow_capture=True,
                )
                return

            if path == "/api/manifests":
                with STATE_LOCK:
                    items = sorted(
                        MANIFEST_META.values(),
                        key=lambda m: m["received_at"],
                        reverse=True,
                    )
                self._send_json(200, {"ok": True, "manifests": items})
                return

            if path in ("/api/manifest", "/api/manifest/latest"):
                req_id = (qs.get("id") or [None])[0]
                with STATE_LOCK:
                    target_id = req_id if req_id else LATEST_MANIFEST_ID
                    manifest = MANIFESTS.get(target_id) if target_id else None
                if not manifest:
                    self._send_json(404, {"ok": False, "error": "No manifest found"})
                    return
                self._send_json(
                    200, {"ok": True, "id": target_id, "manifest": manifest}
                )
                return

            if path == "/api/jobs":
                with STATE_LOCK:
                    items = [serialize_job_meta(jid, j) for jid, j in JOBS.items()]
                items.sort(key=lambda x: x["created_at"], reverse=True)
                self._send_json(200, {"ok": True, "jobs": items})
                return

            if path.startswith("/api/job/"):
                job_id = path.split("/api/job/", 1)[1].strip("/")
                try:
                    offset = max(0, int((qs.get("offset") or ["0"])[0]))
                except ValueError:
                    offset = 0
                with STATE_LOCK:
                    job = JOBS.get(job_id)
                    if not job:
                        self._send_json(404, {"ok": False, "error": "Job not found"})
                        return
                    new_lines = job["lines"][offset:]
                    meta = serialize_job_meta(job_id, job)
                    resp = {
                        "ok": True,
                        **meta,
                        "lines": new_lines,
                        "next_offset": offset + len(new_lines),
                    }
                self._send_json(200, resp)
                return

            self._send_json(404, {"ok": False, "error": "Not found"})

        def do_POST(self):
            global LATEST_MANIFEST_ID
            parsed = urlparse(self.path)
            path = parsed.path
            origin = self._origin()

            if path == "/api/manifest":
                if origin and not is_allowed_capture_origin(origin):
                    self._send_json(403, {"ok": False, "error": "Forbidden origin"})
                    return
                data = self._read_json_body()
                if not data or not isinstance(data.get("posts"), list):
                    self._send_json(
                        400,
                        {
                            "ok": False,
                            "error": "Invalid manifest (missing posts array)",
                        },
                        allow_capture=True,
                    )
                    return
                platform = normalize_platform(data.get("platform"))
                data.setdefault("platform", platform)
                mid = uuid.uuid4().hex[:12]
                label = summarize_manifest_label(data)
                with STATE_LOCK:
                    MANIFESTS[mid] = data
                    MANIFEST_META[mid] = {
                        "id": mid,
                        "platform": platform,
                        "username": str(data.get("username") or ""),
                        "label": label,
                        "archive_mode": str(data.get("archive_mode") or "profile"),
                        "post_count": len(data["posts"]),
                        "media_count": sum(
                            len(p.get("media") or []) for p in data["posts"]
                        ),
                        "received_at": time.time(),
                    }
                    LATEST_MANIFEST_ID = mid
                    if len(MANIFESTS) > 15:
                        oldest = next(iter(MANIFESTS))
                        if oldest != mid:
                            MANIFESTS.pop(oldest, None)
                            MANIFEST_META.pop(oldest, None)
                hub_url = f"http://127.0.0.1:{port}/?id={mid}"
                print(
                    f"[Hub] Received manifest {label} ({len(data['posts'])} posts) -> {hub_url}",
                    flush=True,
                )
                if DESKTOP_MODE:
                    print(f"[HUB_FOCUS] {hub_url}", flush=True)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "id": mid,
                        "platform": platform,
                        "username": data.get("username", ""),
                        "post_count": len(data["posts"]),
                        "hub_url": hub_url,
                        "desktop_mode": DESKTOP_MODE,
                    },
                    allow_capture=True,
                )
                return

            if path == "/api/focus":
                if origin and not is_allowed_capture_origin(origin):
                    self._send_json(403, {"ok": False, "error": "Forbidden origin"})
                    return
                body = self._read_json_body() or {}
                raw_url = str(body.get("url") or f"http://127.0.0.1:{port}/").strip()
                if not raw_url.startswith(f"http://127.0.0.1:{port}/"):
                    raw_url = f"http://127.0.0.1:{port}/"
                if DESKTOP_MODE:
                    print(f"[HUB_FOCUS] {raw_url}", flush=True)
                self._send_json(
                    200,
                    {"ok": True, "desktop_mode": DESKTOP_MODE, "url": raw_url},
                    allow_capture=True,
                )
                return

            if origin and origin not in local_origins:
                self._send_json(
                    403, {"ok": False, "error": "Local Hub origin required"}
                )
                return

            if path == "/api/download":
                body = self._read_json_body()
                if not body or not isinstance(body.get("manifest"), dict):
                    self._send_json(
                        400, {"ok": False, "error": "Missing manifest payload"}
                    )
                    return
                manifest = body["manifest"]
                opts = body.get("options") or {}
                try:
                    job_id, platform, username, label = launch_job(manifest, opts)
                except FileNotFoundError as exc:
                    self._send_json(501, {"ok": False, "error": str(exc)})
                    return
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "job_id": job_id,
                        "platform": platform,
                        "username": username,
                        "label": label,
                    },
                )
                return

            if path.startswith("/api/job/") and path.endswith("/retry"):
                job_id = path[len("/api/job/") : -len("/retry")].strip("/")
                with STATE_LOCK:
                    old_job = JOBS.get(job_id)
                    if not old_job:
                        self._send_json(404, {"ok": False, "error": "Job not found"})
                        return
                    manifest = old_job.get("manifest")
                    opts = dict(old_job.get("options") or {})
                    summary = old_job.get("summary") or {}
                    failed_codes = list(summary.get("failed_codes") or [])
                if not isinstance(manifest, dict):
                    self._send_json(
                        400, {"ok": False, "error": "Original manifest unavailable"}
                    )
                    return
                req_body = self._read_json_body() or {}
                if isinstance(req_body.get("options"), dict):
                    opts.update(req_body["options"])
                opts["dry_run"] = False
                use_codes = (
                    failed_codes
                    if (failed_codes and not req_body.get("retry_all"))
                    else None
                )
                suffix = f"[Retry {len(use_codes)}]" if use_codes else "[Retry]"
                try:
                    new_id, platform, username, label = launch_job(
                        manifest, opts, only_codes=use_codes, label_suffix=suffix
                    )
                except FileNotFoundError as exc:
                    self._send_json(501, {"ok": False, "error": str(exc)})
                    return
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "job_id": new_id,
                        "platform": platform,
                        "username": username,
                        "label": label,
                    },
                )
                return

            if path.startswith("/api/job/") and path.endswith("/stop"):
                job_id = path[len("/api/job/") : -len("/stop")].strip("/")
                with STATE_LOCK:
                    job = JOBS.get(job_id)
                    if not job:
                        self._send_json(404, {"ok": False, "error": "Job not found"})
                        return
                    proc = job.get("proc")
                    job["status"] = "stopped"
                    job["lines"].append("[Hub] Stopping process...")
                if proc is not None:
                    try:
                        proc.terminate()
                    except Exception:
                        pass
                self._send_json(200, {"ok": True})
                return

            if path == "/api/local-status":
                body = self._read_json_body() or {}
                raw_user = str(body.get("username") or "").strip()
                if not raw_user or ".." in raw_user or "/" in raw_user or "\\" in raw_user:
                    self._send_json(400, {"ok": False, "error": "Invalid username"})
                    return
                plat = normalize_platform(body.get("platform"))
                scan = scan_local_archive(plat, raw_user)
                local_ids = scan["ids"]
                local_ts = scan["timestamps"]
                req_items = body.get("items")
                req_ids = body.get("post_ids")
                if isinstance(req_items, list):
                    existing = []
                    for it in req_items:
                        if not isinstance(it, dict):
                            continue
                        pid = str(it.get("id") or "").strip()
                        if not pid:
                            continue
                        if pid in local_ids:
                            existing.append(pid)
                            continue
                        if plat == "instagram" and local_ts:
                            ts = it.get("taken_at")
                            if not (isinstance(ts, (int, float)) and ts > 0):
                                ts = _ig_estimate_ts_from_pk(it.get("pk"))
                            if isinstance(ts, (int, float)) and int(ts) in local_ts:
                                existing.append(pid)
                elif isinstance(req_ids, list):
                    existing = [str(x) for x in req_ids if str(x) in local_ids]
                else:
                    existing = sorted(local_ids)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "platform": plat,
                        "username": sanitize_username(raw_user, fallback=PLATFORM_CONFIG[plat]["default_user"]),
                        "total_local_ids": len(local_ids) if plat != "instagram" else max(len(local_ids), len(local_ts)),
                        "existing_ids": existing,
                    },
                )
                return

            if path == "/api/settings":
                global DATA_DIR, USE_LEDGER, CONFIG_FILE
                body = self._read_json_body() or {}
                if "use_ledger" in body and len(body) == 1:
                    USE_LEDGER = bool(body["use_ledger"])
                    if CONFIG_FILE is None:
                        CONFIG_FILE = get_archive_root() / ".mmh_hub_config.json"
                    save_hub_config()
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "data_dir": str(get_archive_root()),
                            "is_custom_data_dir": DATA_DIR is not None,
                            "use_ledger": bool(USE_LEDGER),
                        },
                    )
                    return
                if "use_ledger" in body:
                    USE_LEDGER = bool(body["use_ledger"])
                if body.get("reset_default"):
                    DATA_DIR = None
                    save_hub_config()
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "data_dir": str(get_archive_root()),
                            "is_custom_data_dir": False,
                            "use_ledger": bool(USE_LEDGER),
                        },
                    )
                    return
                cand, err = validate_custom_data_dir(str(body.get("data_dir") or ""))
                if err or cand is None:
                    self._send_json(400, {"ok": False, "error": err or "Invalid folder"})
                    return
                DATA_DIR = cand
                save_hub_config()
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "data_dir": str(get_archive_root()),
                        "is_custom_data_dir": True,
                        "use_ledger": bool(USE_LEDGER),
                    },
                )
                return

            if path == "/api/ledger/import":
                body = self._read_json_body()
                if not isinstance(body, dict):
                    self._send_json(400, {"ok": False, "error": "Invalid JSON ledger payload"})
                    return
                res_imp = import_ledger_bundle(get_archive_root() / "_ledger", body)
                self._send_json(200, {"ok": True, **res_imp})
                return

            if path == "/api/ledger/clear":
                body = self._read_json_body() or {}
                raw_user = str(body.get("username") or "").strip()
                if not raw_user or ".." in raw_user or "/" in raw_user or "\\" in raw_user:
                    self._send_json(400, {"ok": False, "error": "Invalid username"})
                    return
                plat = normalize_platform(body.get("platform"))
                cfg = PLATFORM_CONFIG[plat]
                safe_u = sanitize_username(raw_user, fallback=cfg["default_user"])
                cleared = clear_account_ledger(get_archive_root() / "_ledger" / f"{plat}_{safe_u}.json")
                self._send_json(200, {"ok": True, "cleared": cleared, "platform": plat, "username": safe_u})
                return

            if path == "/api/tools/install":
                body = self._read_json_body() or {}
                tool = str(body.get("tool") or "").strip().lower()
                ok, msg = start_tool_install(tool)
                self._send_json(200 if ok else 400, {"ok": ok, "tool": tool, "message": msg})
                return

            if path == "/api/open-reader":
                body = self._read_json_body() or {}
                raw_user = str(body.get("username") or "").strip()
                if not raw_user or ".." in raw_user or "/" in raw_user or "\\" in raw_user:
                    self._send_json(403, {"ok": False, "error": "Invalid path"})
                    return
                platform = normalize_platform(body.get("platform"))
                cfg = PLATFORM_CONFIG[platform]
                username = sanitize_username(raw_user, fallback=cfg["default_user"])
                platform_root = (get_archive_root() / cfg["folder"]).resolve()
                user_root = (platform_root / username).resolve()
                if not user_root.is_relative_to(platform_root):
                    self._send_json(403, {"ok": False, "error": "Invalid path"})
                    return
                reader_name = "timeline.html" if platform == "x" else "gallery.html"
                reader_file = (user_root / reader_name).resolve()
                if not reader_file.is_file() and platform != "x":
                    alt = (user_root / "timeline.html").resolve()
                    if alt.is_relative_to(user_root) and alt.is_file():
                        reader_file = alt
                        reader_name = "timeline.html"
                if not reader_file.is_relative_to(user_root) or not reader_file.is_file():
                    self._send_json(404, {"ok": False, "error": f"{reader_name} not found yet"})
                    return
                try:
                    webbrowser.open(reader_file.as_uri())
                    self._send_json(200, {"ok": True, "path": str(reader_file)})
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            if path == "/api/shutdown":
                if not DESKTOP_MODE:
                    self._send_json(403, {"ok": False, "error": "Shutdown endpoint requires desktop mode"})
                    return
                with STATE_LOCK:
                    procs = [j.get("proc") for j in JOBS.values() if j.get("proc") is not None and j.get("status") == "running"]
                for p in procs:
                    try:
                        p.terminate()
                    except Exception:
                        pass
                self._send_json(200, {"ok": True})
                if ACTIVE_SERVER is not None:
                    threading.Thread(target=ACTIVE_SERVER.shutdown, daemon=True).start()
                return

            if path == "/api/open-folder":
                body = self._read_json_body() or {}
                raw_user = str(body.get("username") or "").strip()
                if not raw_user or ".." in raw_user or "/" in raw_user or "\\" in raw_user:
                    self._send_json(403, {"ok": False, "error": "Invalid path"})
                    return
                platform = normalize_platform(body.get("platform"))
                cfg = PLATFORM_CONFIG[platform]
                username = sanitize_username(raw_user, fallback=cfg["default_user"])
                platform_root = (get_archive_root() / cfg["folder"]).resolve()
                target = (platform_root / username).resolve()
                if not target.is_relative_to(platform_root):
                    self._send_json(403, {"ok": False, "error": "Invalid path"})
                    return
                try:
                    open_local_folder(target)
                    self._send_json(200, {"ok": True, "path": str(target)})
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            self._send_json(404, {"ok": False, "error": "Not found"})

    return HubHandler


def main():
    global DATA_DIR, BIN_DIR, CONFIG_FILE, DESKTOP_MODE, ACTIVE_SERVER
    parser = argparse.ArgumentParser(
        description="Local Control Hub for Media Manifest Hub"
    )
    parser.add_argument(
        "--port", type=int, default=18765, help="Local port (default: 18765)"
    )
    parser.add_argument(
        "--no-open", action="store_true", help="Do not auto-open browser on startup"
    )
    parser.add_argument(
        "--data-dir", default="", help="Custom archive root folder (default: downloader/)"
    )
    parser.add_argument(
        "--bin-dir", default="", help="Managed binaries folder for yt-dlp & ffmpeg"
    )
    parser.add_argument(
        "--config", default="", help="JSON config file path to persist Hub settings"
    )
    parser.add_argument(
        "--desktop", action="store_true", help="Enable desktop shell integration mode"
    )
    args = parser.parse_args()

    DESKTOP_MODE = bool(args.desktop)
    global USE_LEDGER
    if args.config:
        CONFIG_FILE = Path(args.config).expanduser().resolve()
    else:
        default_cfg = (Path(args.data_dir).expanduser().resolve() if args.data_dir else DOWNLOADER_DIR) / ".mmh_hub_config.json"
        if default_cfg.is_file():
            CONFIG_FILE = default_cfg
    if CONFIG_FILE is not None:
        saved = load_hub_config(CONFIG_FILE)
        if "use_ledger" in saved:
            USE_LEDGER = bool(saved["use_ledger"])
        saved_dir = str(saved.get("data_dir") or "").strip()
        if saved_dir and not args.data_dir:
            cand, err = validate_custom_data_dir(saved_dir)
            if cand is not None and not err:
                DATA_DIR = cand
    if args.data_dir:
        cand, err = validate_custom_data_dir(args.data_dir)
        if err or cand is None:
            print(f"[ERROR] Invalid --data-dir: {err}", flush=True)
            sys.exit(1)
        DATA_DIR = cand
    if args.bin_dir:
        BIN_DIR = Path(args.bin_dir).expanduser().resolve()
        BIN_DIR.mkdir(parents=True, exist_ok=True)

    url = f"http://127.0.0.1:{args.port}/"
    try:
        server = ThreadingHTTPServer(("127.0.0.1", args.port), build_handler(args.port))
    except OSError as exc:
        print("=" * 56)
        print(f"[ERROR] Port {args.port} is already in use ({exc}).")
        print("An older serve.py terminal window is likely still running.")
        print("Please close the old Hub terminal window first, then relaunch start.bat.")
        print("（检测到端口被占用：请先关闭之前打开的旧总控台黑色终端窗口，再重新双击 start.bat！）")
        print("=" * 56, flush=True)
        sys.exit(1)
    ACTIVE_SERVER = server
    print("=" * 56)
    print(f"  Media Manifest Hub — Local Control Server (v{HUB_VERSION})")
    print(f"  URL: {url}")
    print(f"  Archive root: {get_archive_root()}")
    print("  Live download logs will appear both here and in Hub UI.")
    print("  Press Ctrl+C to stop.")
    print("=" * 56, flush=True)

    if not args.no_open and not DESKTOP_MODE:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[Hub] Shutting down...")
        server.server_close()


if __name__ == "__main__":
    main()
