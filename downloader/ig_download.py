#!/usr/bin/env python3
r"""Unified local downloader for Instagram Profile Manifest Archiver (schema v1/v2).

Features:
- Concurrent CDN downloads with Content-Type extension detection & Retry-After backoff
- Disk-truth deduplication: if you delete a local file/folder, re-downloading restores it cleanly
  (per-folder .ytdlp_index.json + auto-pruned .ytdlp_archive.txt; no stale global archive lockouts)
- Optional --prefer-ytdlp-video to upgrade 720p Embed video URLs to 1080p DASH via yt-dlp + ffmpeg
- Optional --save-captions to export captions.md with local relative media links
- Optional --force to re-download even if files already exist locally
- Optional --only-codes CODE1,CODE2 for targeted retry of failed items
- Structured [HUB_SUMMARY] output for Local Control Hub progress bars, retry, and diagnostics
- Bilingual CLI output: --lang zh / --lang en (auto-detected by default)
"""

import argparse
import email.utils
import json
import os
import random
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

try:
    from archive_helpers import (
        apply_post_mtime,
        load_account_ledger,
        record_account_ledger,
        render_media_gallery_html,
        resolve_ledger_file,
        sync_smart_ledger_copy,
    )
except ImportError:
    from downloader.archive_helpers import (
        apply_post_mtime,
        load_account_ledger,
        record_account_ledger,
        render_media_gallery_html,
        resolve_ledger_file,
        sync_smart_ledger_copy,
    )

BASE_DIR = Path(__file__).resolve().parent
IMAGE_EXTS = (".jpg", ".jpeg", ".webp", ".png", ".heic")
VIDEO_EXTS = (".mp4", ".mov", ".webm", ".mkv")
ALL_MEDIA_EXTS = IMAGE_EXTS + VIDEO_EXTS
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/130.0.0.0 Safari/537.36"
    ),
    "Referer": "https://www.instagram.com/",
}
IG_EPOCH_MS = 1314220021721

I18N = {
    "zh": {
        "desc": "统一本地下载器：CDN直链并发 + 缺失/HD Reels 交由 yt-dlp 续传",
        "arg_manifest": "油猴导出的 manifest.json 路径",
        "arg_only": "只跑哪一部分",
        "arg_workers": "CDN 直链并发数（默认 6）",
        "arg_split": "按 posts/reels/tagged/saved/<合集>/stories 分建子目录",
        "arg_save_captions": "导出帖子文案与元数据到 captions.md",
        "arg_compat_jpg": "图片统一保存为 .jpg（兼容旧版命名）",
        "arg_prefer_ytdlp": "将 720p Embed 视频改走 yt-dlp+ffmpeg 获取 1080p HD",
        "arg_dry_run": "仅预览待下载/跳过/即将过期统计，不执行下载",
        "arg_force": "忽略本地已存在文件，强制重新下载",
        "arg_only_codes": "仅下载指定 shortcode（逗号分隔，用于失败重试）",
        "arg_reel_batch": "本次 yt-dlp 最多处理几条（0 = 全部）",
        "arg_min_delay": "yt-dlp 条目间最小等待秒数",
        "arg_max_delay": "yt-dlp 条目间最大等待秒数",
        "arg_sleep_req": "yt-dlp 内部请求间隔秒数",
        "arg_cookies": "按需传 chrome / firefox / edge 给 yt-dlp",
        "arg_lang": "输出语言（zh / en，默认自动识别）",
        "file_not_found": "找不到文件: {path}",
        "target_account": "目标账号: @{username} -> {out_root}",
        "overview": "直链媒体: {direct} | HD/缺失 yt-dlp 候选: {reels} | 跳过已存在视频: {old} | 未选中跳过帖: {unsel}",
        "hd_upgraded": "  [HD模式] 已将 {n} 条 720p Embed 视频转入 yt-dlp 1080p 队列",
        "expiry_warn": "  [链接时效提醒] 待下载直链中已过期: {exp} | 24h内过期: {soon}",
        "dry_run_summary": "\n[Dry Run] CDN直链: 待下 {dp} / 本地已存在 {de} | yt-dlp队列: 待下 {yp} / 本地已存在 {ys}",
        "cdn_start": "\n[CDN 直链] 开始检查并下载（并发 {w}）...",
        "cdn_ok": "[下载] {name}",
        "cdn_err": "[失败] {name} -> {msg}",
        "reels_header": "\n[Reels/HD队列] 候选 {total} 条 | 本地已存在跳过: {skip} | 待下载: {pend}",
        "err_no_ytdlp": "[错误] 未检测到 yt-dlp，请先执行: pip install -U yt-dlp",
        "warn_no_ffmpeg": "[警告] 未检测到 ffmpeg！多轨视频无法自动合并，建议先安装 ffmpeg 并重启终端。",
        "ytdlp_item": "\n[{i}/{total}] yt-dlp: {code} -> {dir}",
        "ytdlp_ok": "[视频完成] {code} ({files})",
        "ytdlp_429": "\n[熔断] 检测到 429 限流（{code}），已停止队列；等待几分钟后点「重试失败项」即可续传。",
        "ytdlp_login": "\n[熔断] 被登录墙拦截（{code}），已停止队列；请在高级设置中选择浏览器 Cookies 后重试。",
        "ytdlp_mixed_ok": "[图文混排] {code}：视频已下载完成（其中的图片已由直链处理）。",
        "ytdlp_fail": "\n[失败] {code}（退出码 {rc}），继续下一条。",
        "waiting": "等待 {s:.1f}s...",
        "failed_header": "\n失败清单：",
        "failed_more": "  ... 以及另外 {n} 条",
        "captions_saved": "[文案导出] 已写入 {path}（共 {n} 帖，含文案 {with_cap} 帖）",
        "summary": "\n全部汇总 | 直链: 新下 {dok} / 本地已有跳过 {dskip} / 失败 {derr} | 视频(yt-dlp): 新下 {rok} / 本地已有跳过 {rskip} / 失败 {rerr} / 未跑剩余 {rrem}",
    },
    "en": {
        "desc": "Unified local downloader: concurrent CDN downloads + yt-dlp fallback/HD upgrades for Reels",
        "arg_manifest": "Path to manifest.json exported by the userscript or picker",
        "arg_only": "Run only one stage",
        "arg_workers": "CDN download worker threads (default: 6)",
        "arg_split": "Sort media into posts/reels/tagged/saved/<collection>/stories subfolders",
        "arg_save_captions": "Export post captions & metadata to captions.md",
        "arg_compat_jpg": "Save all images with .jpg extension (legacy compatibility)",
        "arg_prefer_ytdlp": "Route 720p Embed videos through yt-dlp+ffmpeg for 1080p HD",
        "arg_dry_run": "Preview pending/skipped/expiring counts without downloading",
        "arg_force": "Re-download even if files already exist on disk",
        "arg_only_codes": "Only download specific shortcodes (comma-separated, for retry)",
        "arg_reel_batch": "Max yt-dlp items in this run (0 = all)",
        "arg_min_delay": "Minimum delay (seconds) between yt-dlp items",
        "arg_max_delay": "Maximum delay (seconds) between yt-dlp items",
        "arg_sleep_req": "Internal yt-dlp --sleep-requests value (seconds)",
        "arg_cookies": "Browser name for yt-dlp --cookies-from-browser (e.g. chrome, firefox, edge)",
        "arg_lang": "Output language (zh / en, auto-detected by default)",
        "file_not_found": "File not found: {path}",
        "target_account": "Target account: @{username} -> {out_root}",
        "overview": "Direct media: {direct} | HD/missing yt-dlp candidates: {reels} | Existing videos skipped: {old} | Unselected posts skipped: {unsel}",
        "hd_upgraded": "  [HD mode] Moved {n} 720p Embed video(s) into the yt-dlp 1080p queue",
        "expiry_warn": "  [URL expiry] Pending direct URLs expired: {exp} | Expiring within 24h: {soon}",
        "dry_run_summary": "\n[Dry Run] CDN direct: pending {dp} / on disk {de} | yt-dlp queue: pending {yp} / on disk {ys}",
        "cdn_start": "\n[CDN Direct] Checking and downloading (workers={w})...",
        "cdn_ok": "[OK] {name}",
        "cdn_err": "[ERR] {name} -> {msg}",
        "reels_header": "\n[Reels/HD Queue] Candidates: {total} | Already on disk: {skip} | Pending: {pend}",
        "err_no_ytdlp": "[Error] yt-dlp not found. Install with: pip install -U yt-dlp",
        "warn_no_ffmpeg": "[Warning] ffmpeg not found! Separated DASH streams cannot be merged automatically.",
        "ytdlp_item": "\n[{i}/{total}] yt-dlp: {code} -> {dir}",
        "ytdlp_ok": "[Video OK] {code} ({files})",
        "ytdlp_429": "\n[Circuit Breaker] HTTP 429 rate-limit detected ({code}). Queue stopped; wait a few minutes and click Retry Failed.",
        "ytdlp_login": "\n[Circuit Breaker] Login wall detected ({code}). Select Browser Cookies in Advanced settings and retry.",
        "ytdlp_mixed_ok": "[Mixed Carousel] {code}: videos downloaded (image slides already handled by CDN).",
        "ytdlp_fail": "\n[Failed] {code} (exit code {rc}), continuing to next item.",
        "waiting": "Waiting {s:.1f}s...",
        "failed_header": "\nFailed items:",
        "failed_more": "  ... and {n} more",
        "captions_saved": "[Captions] Wrote {path} ({n} posts, {with_cap} with captions)",
        "summary": "\nSummary | Direct: downloaded {dok} / skipped on disk {dskip} / failed {derr} | Video (yt-dlp): downloaded {rok} / skipped on disk {rskip} / failed {rerr} / remaining {rrem}",
    },
}


def detect_default_lang() -> str:
    for env_key in ("LC_ALL", "LC_MESSAGES", "LANG"):
        val = (os.environ.get(env_key) or "").lower()
        if val.startswith("zh"):
            return "zh"
    return "en"


def peek_lang(argv) -> str:
    for i, a in enumerate(argv):
        if a == "--lang" and i + 1 < len(argv) and argv[i + 1] in ("zh", "en"):
            return argv[i + 1]
        if a.startswith("--lang="):
            v = a.split("=", 1)[1]
            if v in ("zh", "en"):
                return v
    return detect_default_lang()


def estimate_ts_from_pk(pk_val):
    if pk_val is None:
        return None
    s = str(pk_val).split("_")[0].strip()
    if not s.isdigit() or not (15 <= len(s) <= 22):
        return None
    try:
        ms = (int(s) >> 23) + IG_EPOCH_MS
        sec = ms // 1000
        if sec > 1000000000:
            return sec
    except Exception:
        pass
    return None


def format_stem(ts, shortcode: str, pk_val=None) -> str:
    if not (isinstance(ts, (int, float)) and ts > 0):
        ts = estimate_ts_from_pk(pk_val)
    if isinstance(ts, (int, float)) and ts > 0:
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime(
            "%Y-%m-%d_%H-%M-%S_UTC"
        )
    return f"no_date_{shortcode}"


def parse_oe_expiry(url: str):
    if not url or "oe=" not in url:
        return None
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
        vals = qs.get("oe")
        if not vals:
            return None
        ts = int(vals[0], 16)
        return datetime.fromtimestamp(ts, tz=timezone.utc)
    except Exception:
        return None


def ext_from_content_type(ctype: str, media_type: str) -> str:
    ct = (ctype or "").split(";")[0].strip().lower()
    if media_type == "video":
        if ct == "video/quicktime":
            return ".mov"
        if ct == "video/webm":
            return ".webm"
        return ".mp4"
    mapping = {
        "image/jpeg": ".jpg",
        "image/jpg": ".jpg",
        "image/webp": ".webp",
        "image/png": ".png",
        "image/heic": ".heic",
    }
    return mapping.get(ct, ".jpg")


def parse_retry_after(header_val):
    if not header_val:
        return None
    s = header_val.strip()
    if s.isdigit():
        return max(1.0, float(int(s)))
    try:
        dt = email.utils.parsedate_to_datetime(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        delta = (dt - datetime.now(timezone.utc)).total_seconds()
        return max(1.0, delta)
    except Exception:
        return None


def _ig_legacy_alt_names(base_name: str) -> list[str]:
    m_dated = re.match(
        r"^(@[A-Za-z0-9._-]+)_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_UTC)_(.+)$",
        base_name,
    )
    if m_dated:
        return [f"{m_dated.group(2)}_{m_dated.group(1)}_{m_dated.group(3)}"]
    m_nodate = re.match(r"^(@[A-Za-z0-9._-]+)_no_date_(.+)$", base_name)
    if m_nodate:
        author, rest = m_nodate.group(1), m_nodate.group(2)
        return [f"no_date_{rest}_{author}_{rest}", f"no_date_{author}_{rest}"]
    return []


def find_existing_media(out_dir: Path, base_name: str, media_type: str):
    if not out_dir.exists():
        return None
    exts = VIDEO_EXTS if media_type == "video" else IMAGE_EXTS
    candidates = [base_name, *_ig_legacy_alt_names(base_name)]
    for cand_name in candidates:
        for ext in exts:
            p = out_dir / f"{cand_name}{ext}"
            if p.is_file() and p.stat().st_size > 0:
                return p
    return None


def find_existing_ytdlp_video(out_dir: Path, shortcode: str):
    if not out_dir.exists():
        return None
    for ext in VIDEO_EXTS:
        for p in out_dir.glob(f"*_{shortcode}{ext}"):
            if p.is_file() and p.stat().st_size > 0:
                return p
    return None


# ---- Disk-truth per-folder yt-dlp index (eliminates ghost archive skips!) ----
def load_folder_ytdlp_index(out_dir: Path) -> dict[str, list[str]]:
    idx_file = out_dir / ".ytdlp_index.json"
    if not idx_file.exists():
        return {}
    try:
        data = json.loads(idx_file.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_folder_ytdlp_index(out_dir: Path, idx_data: dict[str, list[str]]) -> None:
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
        idx_file = out_dir / ".ytdlp_index.json"
        idx_file.write_text(
            json.dumps(idx_data, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    except Exception:
        pass


def has_existing_ytdlp_on_disk(out_dir: Path, shortcode: str) -> bool:
    """True ONLY if actual non-empty video file(s) exist on disk in out_dir."""
    if not out_dir.exists():
        return False
    if find_existing_ytdlp_video(out_dir, shortcode) is not None:
        return True
    idx = load_folder_ytdlp_index(out_dir)
    recorded_files = idx.get(shortcode)
    if isinstance(recorded_files, list) and recorded_files:
        existing = [
            fn
            for fn in recorded_files
            if (out_dir / fn).is_file() and (out_dir / fn).stat().st_size > 0
        ]
        if existing:
            return True
    return False


def record_ytdlp_downloaded_files(
    out_dir: Path, shortcode: str, new_files: list[str]
) -> None:
    if not new_files:
        return
    idx = load_folder_ytdlp_index(out_dir)
    prev = idx.get(shortcode) if isinstance(idx.get(shortcode), list) else []
    merged = sorted(set(prev) | set(new_files))
    idx[shortcode] = merged
    save_folder_ytdlp_index(out_dir, idx)


def snapshot_video_files(out_dir: Path) -> set[str]:
    if not out_dir.exists():
        return set()
    return {
        p.name
        for p in out_dir.iterdir()
        if p.is_file() and p.suffix.lower() in VIDEO_EXTS and p.stat().st_size > 0
    }


def sanitize_folder_name(name: str, fallback: str = "all_saved") -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", (name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    return cleaned[:80] if cleaned else fallback


def sanitize_owner_tag(owner: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (owner or "").strip())
    return cleaned.strip(".")


def resolve_subdir(
    out_root: Path,
    sources,
    split_folders: bool,
    product_type: str = "",
    collection_name: str = "",
) -> Path:
    if not split_folders:
        return out_root
    ptype = (product_type or "").lower()
    if "story" in sources or ptype == "story":
        return out_root / "stories"
    if "saved" in sources and "post" not in sources and "reel" not in sources:
        col = sanitize_folder_name(collection_name, "all_saved")
        return out_root / "saved" / col
    if "tagged" in sources and "post" not in sources and "reel" not in sources:
        return out_root / "tagged"
    if "reel" in sources or ptype == "clips":
        return out_root / "reels"
    return out_root / "posts"


def sanitize_username(name: str, fallback: str = "instagram_user") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (name or "").strip())
    return cleaned.strip(".") or fallback


def build_tasks(
    manifest_path: Path,
    split_folders: bool,
    compat_jpg: bool,
    prefer_ytdlp_video: bool,
    force: bool = False,
    only_codes: set[str] | None = None,
    out_dir_override: Path | None = None,
):
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    raw_username = str(data.get("username") or "instagram_user")
    username = sanitize_username(raw_username)
    out_root = (
        out_dir_override.expanduser().resolve()
        if out_dir_override is not None
        else (BASE_DIR / "IG" / username)
    )
    out_root.mkdir(parents=True, exist_ok=True)

    direct_tasks = []
    reel_items = []
    seen_ytdlp = set()
    stats = {
        "skipped_unselected": 0,
        "skipped_existing_ytdlp": 0,
        "upgraded_embed_to_ytdlp": 0,
        "expired_urls": 0,
        "expiring_soon_urls": 0,
        "code_timestamps": {},
    }
    now_utc = datetime.now(timezone.utc)

    for post in data.get("posts", []):
        if post.get("selected") is False:
            stats["skipped_unselected"] += 1
            continue

        code = post["shortcode"]
        if only_codes is not None and code not in only_codes:
            continue

        raw_ts = post.get("taken_at")
        eff_ts = (
            raw_ts
            if isinstance(raw_ts, (int, float)) and not isinstance(raw_ts, bool) and raw_ts > 0
            else estimate_ts_from_pk(post.get("pk"))
        )
        if eff_ts:
            stats["code_timestamps"][code] = eff_ts

        sources = post.get("sources") or ["post"]
        product_type = post.get("product_type") or ""
        collection_name = post.get("collection_name") or ""
        owner_username = post.get("owner_username") or ""
        out_dir = resolve_subdir(
            out_root, sources, split_folders, product_type, collection_name
        )
        base_stem = format_stem(post.get("taken_at"), code, post.get("pk"))
        is_saved_only = (
            "saved" in sources and "post" not in sources and "reel" not in sources
        )
        owner_tag = sanitize_owner_tag(owner_username)
        if is_saved_only and owner_tag:
            stem = f"@{owner_tag}_{base_stem}" if base_stem == f"no_date_{code}" else f"@{owner_tag}_{base_stem}_{code}"
        elif is_saved_only:
            stem = base_stem if base_stem == f"no_date_{code}" else f"{base_stem}_{code}"
        else:
            stem = base_stem
        media_list = post.get("media") or []
        multi = len(media_list) > 1
        post_needs_ytdlp = False

        if (
            not force
            and not multi
            and media_list
            and media_list[0].get("type") == "video"
        ):
            if has_existing_ytdlp_on_disk(out_dir, code):
                apply_post_mtime(find_existing_ytdlp_video(out_dir, code), eff_ts)
                stats["skipped_existing_ytdlp"] += 1
                continue

        for idx, item in enumerate(media_list, start=1):
            if item.get("selected") is False:
                continue
            mtype = item.get("type", "image")
            base_name = f"{stem}_{idx}" if multi else stem
            is_embed_vid = mtype == "video" and item.get("source") == "embed"

            if item.get("missing_url") or (prefer_ytdlp_video and is_embed_vid):
                if prefer_ytdlp_video and is_embed_vid and not item.get("missing_url"):
                    stats["upgraded_embed_to_ytdlp"] += 1
                post_needs_ytdlp = True
                continue

            url = item.get("url")
            if not url:
                continue

            if force or find_existing_media(out_dir, base_name, mtype) is None:
                exp = parse_oe_expiry(url)
                if exp is not None:
                    delta_h = (exp - now_utc).total_seconds() / 3600.0
                    if delta_h <= 0:
                        stats["expired_urls"] += 1
                    elif delta_h <= 24:
                        stats["expiring_soon_urls"] += 1

            direct_tasks.append(
                (url, out_dir, base_name, mtype, compat_jpg, code, force)
            )

        if post_needs_ytdlp and code not in seen_ytdlp:
            seen_ytdlp.add(code)
            reel_items.append(
                (code, out_dir, sources, owner_tag if is_saved_only else "")
            )

    return username, out_root, direct_tasks, reel_items, stats


def download_one_cdn(task, max_retries: int = 3):
    url, out_dir, base_name, mtype, compat_jpg, code, force = task
    out_dir.mkdir(parents=True, exist_ok=True)

    if not force:
        existing = find_existing_media(out_dir, base_name, mtype)
        if existing is not None:
            return "skip", existing.name, None, code

    req = urllib.request.Request(url, headers=HEADERS)
    last_err = None
    tmp = None
    for attempt in range(max_retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                ctype = resp.headers.get("Content-Type", "")
                ext = (
                    ".jpg"
                    if (compat_jpg and mtype == "image")
                    else ext_from_content_type(ctype, mtype)
                )
                dest = out_dir / f"{base_name}{ext}"
                tmp = out_dir / f"{base_name}{ext}.part"
                with open(tmp, "wb") as f:
                    while True:
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        f.write(chunk)
            os.replace(tmp, dest)
            return "ok", dest.name, None, code
        except urllib.error.HTTPError as e:
            last_err = f"HTTP {e.code}"
            if tmp and tmp.exists():
                tmp.unlink(missing_ok=True)
            if e.code in (429, 500, 502, 503, 504) and attempt < max_retries:
                ra = (
                    parse_retry_after(e.headers.get("Retry-After"))
                    if e.headers
                    else None
                )
                wait = (
                    ra
                    if ra is not None
                    else min(60.0, (2.0**attempt) * random.uniform(1.0, 2.0))
                )
                time.sleep(wait)
                continue
            return "err", f"{base_name} ({mtype})", last_err, code
        except Exception as e:
            last_err = str(e)
            if tmp and tmp.exists():
                tmp.unlink(missing_ok=True)
            if attempt < max_retries:
                time.sleep(1.5 * (attempt + 1))
                continue
    return "err", f"{base_name} ({mtype})", last_err, code


def filter_pending_ytdlp(reel_items, force: bool = False):
    pending = []
    skipped = 0
    for item in reel_items:
        code, out_dir = item[0], item[1]
        if not force and has_existing_ytdlp_on_disk(out_dir, code):
            skipped += 1
            continue
        pending.append(item)
    return pending, skipped


def run_ytdlp_reels(reel_items, args, msg, code_timestamps=None):
    pending, skipped = filter_pending_ytdlp(reel_items, force=args.force)
    ts_map = code_timestamps if isinstance(code_timestamps, dict) else {}
    pending_codes = {it[0] for it in pending}
    for item in reel_items:
        c_id, c_dir = item[0], item[1]
        if c_id not in pending_codes and c_id in ts_map:
            apply_post_mtime(find_existing_ytdlp_video(c_dir, c_id), ts_map[c_id])

    print(
        msg["reels_header"].format(
            total=len(reel_items), skip=skipped, pend=len(pending)
        ),
        flush=True,
    )
    if not pending:
        return 0, skipped, 0, 0, [], []

    if not shutil.which("yt-dlp"):
        print(msg["err_no_ytdlp"], flush=True)
        return 0, skipped, len(pending), 0, [it[0] for it in pending], ["no_ytdlp"]
    if not shutil.which("ffmpeg"):
        print(msg["warn_no_ffmpeg"], flush=True)

    target = pending if args.reel_batch <= 0 else pending[: args.reel_batch]
    ok = 0
    err_count = 0
    failed_codes: list[str] = []
    error_tags: set[str] = set()

    for idx, item in enumerate(target, start=1):
        code, out_dir, sources = item[0], item[1], item[2]
        owner_tag = item[3] if len(item) > 3 else ""
        out_dir.mkdir(parents=True, exist_ok=True)
        kind = "reel" if "reel" in sources else "p"
        url = f"https://www.instagram.com/{kind}/{code}/"
        rel_dir = out_dir.name
        print(
            msg["ytdlp_item"].format(i=idx, total=len(target), code=code, dir=rel_dir),
            flush=True,
        )

        before_files = snapshot_video_files(out_dir)
        out_tpl = (
            f"@{owner_tag}_%(upload_date)s_%(id)s.%(ext)s"
            if owner_tag
            else "%(upload_date)s_%(id)s.%(ext)s"
        )
        # Note: No --download-archive passed to yt-dlp because disk-truth check already handles
        # skip/resume cleanly and deleting a local file must allow immediate re-download.
        cmd = [
            "yt-dlp",
            "--no-playlist",
            "--no-progress",
            "--retries",
            "2",
            "--sleep-requests",
            str(args.sleep_requests),
            "-f",
            "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
            "--merge-output-format",
            "mp4",
            "-o",
            str(out_dir / out_tpl),
        ]
        if args.force:
            cmd.append("--force-overwrites")
        if args.cookies_from_browser:
            cmd.extend(["--cookies-from-browser", args.cookies_from_browser])
        cmd.append(url)

        res = subprocess.run(
            cmd, text=True, capture_output=True, encoding="utf-8", errors="replace"
        )
        if res.stdout:
            print(res.stdout, end="", flush=True)
        if res.stderr:
            print(res.stderr, end="", file=sys.stderr, flush=True)

        after_files = snapshot_video_files(out_dir)
        new_files = sorted(after_files - before_files)
        if new_files:
            record_ytdlp_downloaded_files(out_dir, code, new_files)
            post_ts = ts_map.get(code)
            for fn in new_files:
                apply_post_mtime(out_dir / fn, post_ts)

        combined = f"{res.stdout}\n{res.stderr}".lower()
        if res.returncode != 0:
            if (
                "429" in combined
                or "too many requests" in combined
                or "rate-limit" in combined
            ):
                print(msg["ytdlp_429"].format(code=code), flush=True)
                error_tags.add("rate_limit_429")
                rest_codes = [it[0] for it in target[idx - 1 :]]
                failed_codes.extend(rest_codes)
                return (
                    ok,
                    skipped,
                    err_count + 1,
                    len(pending) - ok - err_count - 1,
                    failed_codes,
                    sorted(error_tags),
                )
            if (
                "login" in combined
                or "cookies" in combined
                or "empty media response" in combined
                or "not available" in combined
                and "logged-in" in combined
            ):
                print(msg["ytdlp_login"].format(code=code), flush=True)
                error_tags.add("login_wall")
                rest_codes = [it[0] for it in target[idx - 1 :]]
                failed_codes.extend(rest_codes)
                return (
                    ok,
                    skipped,
                    err_count + 1,
                    len(pending) - ok - err_count - 1,
                    failed_codes,
                    sorted(error_tags),
                )

            error_lines = [
                ln.strip()
                for ln in combined.splitlines()
                if ln.strip().startswith("error:")
            ]
            only_no_video = bool(error_lines) and all(
                "no video formats found" in ln for ln in error_lines
            )
            if only_no_video:
                print(msg["ytdlp_mixed_ok"].format(code=code), flush=True)
                ok += 1
            else:
                print(
                    msg["ytdlp_fail"].format(code=code, rc=res.returncode), flush=True
                )
                err_count += 1
                failed_codes.append(code)
                if "ffmpeg" in combined or "merger" in combined:
                    error_tags.add("ffmpeg_error")
                elif "403" in combined or "410" in combined or "expired" in combined:
                    error_tags.add("url_expired")
                else:
                    error_tags.add("ytdlp_error")
                continue
        else:
            ok += 1
            if new_files:
                print(
                    msg["ytdlp_ok"].format(code=code, files=", ".join(new_files)),
                    flush=True,
                )

        already = "has already been downloaded" in combined
        if not already and idx < len(target) and args.reel_max_delay > 0:
            wait = random.uniform(args.reel_min_delay, args.reel_max_delay)
            print(msg["waiting"].format(s=wait), flush=True)
            time.sleep(wait)

    remaining = max(0, len(pending) - len(target))
    return ok, skipped, err_count, remaining, failed_codes, sorted(error_tags)


def export_captions_markdown(
    manifest_path: Path, out_root: Path, split_folders: bool, lang: str = "zh"
) -> tuple[Path, int, int]:
    out_root.mkdir(parents=True, exist_ok=True)
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    username = data.get("username") or "instagram_user"

    # Incrementally merge with previous runs in the same folder so multi-batch downloads
    # never overwrite earlier captions in captions.md.
    idx_path = out_root / ".mmh_archive_index.json"
    merged_by_code: dict[str, dict] = {}
    if idx_path.is_file():
        try:
            old_idx = json.loads(idx_path.read_text(encoding="utf-8"))
            for old_p in old_idx.get("posts") or []:
                if isinstance(old_p, dict) and old_p.get("shortcode"):
                    merged_by_code[str(old_p["shortcode"])] = old_p
            for ent in old_idx.get("entries") or []:
                old_p = ent.get("post") if isinstance(ent, dict) else None
                if isinstance(old_p, dict) and old_p.get("shortcode"):
                    merged_by_code.setdefault(str(old_p["shortcode"]), old_p)
        except Exception:
            pass

    for post in data.get("posts", []):
        if post.get("selected") is False:
            continue
        media_list = post.get("media") or []
        if media_list and all(m.get("selected") is False for m in media_list):
            continue
        code = str(post.get("shortcode") or "")
        if code:
            merged_by_code[code] = post

    merged_posts = sorted(
        merged_by_code.values(),
        key=lambda p: (
            int(p.get("taken_at") or 0) if isinstance(p.get("taken_at"), (int, float)) else 0,
            str(p.get("shortcode") or ""),
        ),
        reverse=True,
    )
    try:
        idx_path.write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "platform": "instagram",
                    "username": username,
                    "posts": merged_posts,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
    except Exception:
        pass

    lines = [
        f"# @{username} — Instagram Archive",
        "",
        f"- Exported: `{datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}`",
        "",
        "---",
        "",
    ]
    total_posts = 0
    with_caption = 0
    gallery_items: list[dict] = []

    for post in merged_posts:
        media_list = post.get("media") or []
        total_posts += 1
        code = post.get("shortcode") or ""
        sources = post.get("sources") or ["post"]
        product_type = post.get("product_type") or ""
        collection_name = post.get("collection_name") or ""
        owner_username = post.get("owner_username") or username
        caption = (post.get("caption") or "").strip()
        if caption:
            with_caption += 1

        ts = post.get("taken_at")
        if not (isinstance(ts, (int, float)) and ts > 0):
            ts = estimate_ts_from_pk(post.get("pk"))
        date_str = (
            datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
            if isinstance(ts, (int, float)) and ts > 0
            else "No date"
        )
        kind = "reel" if ("reel" in sources or product_type == "clips") else "p"
        ig_url = f"https://www.instagram.com/{kind}/{code}/"

        out_dir = resolve_subdir(
            out_root, sources, split_folders, product_type, collection_name
        )
        base_stem = format_stem(post.get("taken_at"), code, post.get("pk"))
        is_saved_only = (
            "saved" in sources and "post" not in sources and "reel" not in sources
        )
        owner_tag = sanitize_owner_tag(owner_username)
        if is_saved_only and owner_tag:
            stem = f"@{owner_tag}_{base_stem}" if base_stem == f"no_date_{code}" else f"@{owner_tag}_{base_stem}_{code}"
        elif is_saved_only:
            stem = base_stem if base_stem == f"no_date_{code}" else f"{base_stem}_{code}"
        else:
            stem = base_stem

        meta_parts = [f"**@{owner_username}**", date_str, f"[{code}]({ig_url})"]
        if collection_name:
            meta_parts.append(f"📁 `{collection_name}`")
        lines.append(f"## {' · '.join(meta_parts)}")
        lines.append("")

        if caption:
            for cl in caption.splitlines():
                lines.append(f"> {cl}" if cl.strip() else ">")
            lines.append("")

        multi = len(media_list) > 1
        found_files = []
        for idx, item in enumerate(media_list, start=1):
            if item.get("selected") is False:
                continue
            mtype = item.get("type", "image")
            bname = f"{stem}_{idx}" if multi else stem
            f_path = find_existing_media(out_dir, bname, mtype)
            if f_path is not None:
                found_files.append((f_path, mtype))
        yt_vid = find_existing_ytdlp_video(out_dir, code)
        if yt_vid is not None and all(fp != yt_vid for fp, _ in found_files):
            found_files.append((yt_vid, "video"))

        if found_files:
            gal_files = []
            for f_path, mtype in found_files:
                try:
                    rel = f_path.relative_to(out_root).as_posix()
                except ValueError:
                    rel = f_path.name
                gal_files.append({"rel": rel, "type": mtype})
                encoded_rel = urllib.parse.quote(rel, safe="/")
                if mtype == "image":
                    lines.append(f"![{f_path.name}](./{encoded_rel})")
                else:
                    lines.append(f"- 🎬 [{f_path.name}](./{encoded_rel})")
            lines.append("")
            gallery_items.append({
                "id": code,
                "author": f"@{owner_username}" if owner_username else "",
                "group": collection_name or ("Reels" if "reel" in sources else ("Saved" if is_saved_only else "Posts")),
                "taken_at": ts if isinstance(ts, (int, float)) else 0,
                "title": caption.splitlines()[0][:80] if caption else f"@{owner_username or username} · {code}",
                "text": caption,
                "url": ig_url,
                "files": gal_files,
            })

        lines.append("---")
        lines.append("")

    md_path = out_root / "captions.md"
    md_path.write_text("\n".join(lines), encoding="utf-8")
    (out_root / "gallery.html").write_text(
        render_media_gallery_html(platform="instagram", account=username, items=gallery_items, lang=lang),
        encoding="utf-8",
    )
    return md_path, total_posts, with_caption


def emit_hub_summary(payload: dict) -> None:
    print("[HUB_SUMMARY] " + json.dumps(payload, ensure_ascii=False), flush=True)


def main():
    lang = peek_lang(sys.argv[1:])
    msg = I18N[lang]

    parser = argparse.ArgumentParser(description=msg["desc"])
    parser.add_argument("manifest", help=msg["arg_manifest"])
    parser.add_argument(
        "--only",
        choices=["all", "direct", "reels"],
        default="all",
        help=msg["arg_only"],
    )
    parser.add_argument("--workers", type=int, default=6, help=msg["arg_workers"])
    parser.add_argument("--split-folders", action="store_true", help=msg["arg_split"])
    parser.add_argument("--compat-jpg", action="store_true", help=msg["arg_compat_jpg"])
    parser.add_argument(
        "--save-captions", action="store_true", help=msg["arg_save_captions"]
    )
    parser.add_argument("--force", action="store_true", help=msg["arg_force"])
    parser.add_argument("--only-codes", default="", help=msg["arg_only_codes"])
    parser.add_argument(
        "--prefer-ytdlp-video", action="store_true", help=msg["arg_prefer_ytdlp"]
    )
    parser.add_argument("--dry-run", action="store_true", help=msg["arg_dry_run"])
    parser.add_argument("--reel-batch", type=int, default=0, help=msg["arg_reel_batch"])
    parser.add_argument(
        "--reel-min-delay", type=float, default=1.0, help=msg["arg_min_delay"]
    )
    parser.add_argument(
        "--reel-max-delay", type=float, default=3.0, help=msg["arg_max_delay"]
    )
    parser.add_argument(
        "--sleep-requests", type=float, default=1.0, help=msg["arg_sleep_req"]
    )
    parser.add_argument("--cookies-from-browser", help=msg["arg_cookies"])
    parser.add_argument(
        "--out-dir",
        default="",
        help="Optional custom output directory (default: downloader/IG/<username>)",
    )
    parser.add_argument("--use-ledger", action="store_true", help="Skip IDs already in archive ledger JSON")
    parser.add_argument("--ledger-file", default="", help="Optional custom archive ledger JSON file")
    parser.add_argument(
        "--lang", choices=["zh", "en"], default=lang, help=msg["arg_lang"]
    )
    args = parser.parse_args()
    msg = I18N[args.lang]

    manifest_path = Path(args.manifest).expanduser().resolve()
    if not manifest_path.exists():
        print(msg["file_not_found"].format(path=manifest_path), flush=True)
        sys.exit(1)

    only_codes = (
        {c.strip() for c in args.only_codes.split(",") if c.strip()}
        if args.only_codes
        else None
    )
    out_dir_override = Path(args.out_dir) if args.out_dir else None

    username, out_root, direct_tasks, reel_items, stats = build_tasks(
        manifest_path,
        args.split_folders,
        args.compat_jpg,
        args.prefer_ytdlp_video,
        force=args.force,
        only_codes=only_codes,
        out_dir_override=out_dir_override,
    )
    print(
        msg["target_account"].format(username=username, out_root=out_root), flush=True
    )
    print(
        msg["overview"].format(
            direct=len(direct_tasks),
            reels=len(reel_items),
            old=stats["skipped_existing_ytdlp"],
            unsel=stats["skipped_unselected"],
        ),
        flush=True,
    )
    if args.prefer_ytdlp_video and stats["upgraded_embed_to_ytdlp"] > 0:
        print(msg["hd_upgraded"].format(n=stats["upgraded_embed_to_ytdlp"]), flush=True)
    if stats["expired_urls"] > 0 or stats["expiring_soon_urls"] > 0:
        print(
            msg["expiry_warn"].format(
                exp=stats["expired_urls"], soon=stats["expiring_soon_urls"]
            ),
            flush=True,
        )

    code_ts = stats.get("code_timestamps") or {}
    ledger_path = resolve_ledger_file(args.ledger_file, BASE_DIR, out_root, "instagram", username)
    ledger_ids, ledger_ts = load_account_ledger(ledger_path) if (args.use_ledger and not args.force) else (set(), set())

    def _in_ig_ledger(c: str) -> bool:
        if c in ledger_ids:
            return True
        ts_val = code_ts.get(c)
        return isinstance(ts_val, (int, float)) and int(ts_val) in ledger_ts

    ledger_d_skip = 0
    ledger_r_skip = 0
    if args.use_ledger and not args.force:
        kept_direct = []
        for t in direct_tasks:
            if _in_ig_ledger(t[5]) and find_existing_media(t[1], t[2], t[3]) is None:
                ledger_d_skip += 1
            else:
                kept_direct.append(t)
        direct_tasks = kept_direct

        kept_reels = []
        for it in reel_items:
            if _in_ig_ledger(it[0]) and not has_existing_ytdlp_on_disk(it[1], it[0]):
                ledger_r_skip += 1
            else:
                kept_reels.append(it)
        reel_items = kept_reels

    if args.dry_run:
        direct_existing = (
            0
            if args.force
            else sum(
                1
                for _, d, b, t, _, _, _ in direct_tasks
                if find_existing_media(d, b, t) is not None
            )
        )
        direct_pending = len(direct_tasks) - direct_existing
        direct_existing += ledger_d_skip
        ytdlp_pending, ytdlp_skipped = filter_pending_ytdlp(
            reel_items, force=args.force
        )
        ytdlp_skipped += stats["skipped_existing_ytdlp"] + ledger_r_skip
        print(
            msg["dry_run_summary"].format(
                dp=direct_pending,
                de=direct_existing,
                yp=len(ytdlp_pending),
                ys=ytdlp_skipped,
            ),
            flush=True,
        )
        emit_hub_summary(
            {
                "dry_run": True,
                "downloaded": 0,
                "skipped": direct_existing + ytdlp_skipped,
                "failed": 0,
                "pending": direct_pending + len(ytdlp_pending),
                "total": len(direct_tasks)
                + len(reel_items)
                + stats["skipped_existing_ytdlp"]
                + ledger_d_skip
                + ledger_r_skip,
                "failed_codes": [],
                "error_tags": ["url_expired"] if stats["expired_urls"] > 0 else [],
            }
        )
        return

    d_ok = d_skip = d_err = 0
    d_skip += ledger_d_skip
    failed_items: list[str] = []
    failed_codes: list[str] = []
    error_tags: set[str] = set()
    succeeded_codes: set[str] = set()

    if args.only in ("all", "direct") and direct_tasks:
        print(msg["cdn_start"].format(w=args.workers), flush=True)
        with ThreadPoolExecutor(max_workers=args.workers) as ex:
            futures = {ex.submit(download_one_cdn, t): (t[1], code_ts.get(t[5])) for t in direct_tasks}
            for fut in as_completed(futures):
                task_dir, task_ts = futures[fut]
                status, name, err_msg, code = fut.result()
                if status == "ok":
                    apply_post_mtime(task_dir / name, task_ts)
                    d_ok += 1
                    succeeded_codes.add(code)
                    print(msg["cdn_ok"].format(name=name), flush=True)
                elif status == "skip":
                    apply_post_mtime(task_dir / name, task_ts)
                    d_skip += 1
                    succeeded_codes.add(code)
                else:
                    d_err += 1
                    failed_items.append(f"{name} -> {err_msg}")
                    if code not in failed_codes:
                        failed_codes.append(code)
                    em = (err_msg or "").lower()
                    if "403" in em or "410" in em:
                        error_tags.add("url_expired")
                    elif "429" in em:
                        error_tags.add("rate_limit_429")
                    else:
                        error_tags.add("network_error")
                    print(msg["cdn_err"].format(name=name, msg=err_msg), flush=True)

    r_ok = r_skip = r_err = r_rem = 0
    if args.only in ("all", "reels") and reel_items:
        r_ok, r_skip, r_err, r_rem, r_fail_codes, r_tags = run_ytdlp_reels(
            reel_items, args, msg, code_timestamps=code_ts
        )
        r_fail_set = set(r_fail_codes)
        for it in reel_items:
            if it[0] not in r_fail_set:
                succeeded_codes.add(it[0])
        for c in r_fail_codes:
            if c not in failed_codes:
                failed_codes.append(c)
        error_tags.update(r_tags)

    r_skip += stats["skipped_existing_ytdlp"] + ledger_r_skip
    succeeded_ts = [code_ts[c] for c in succeeded_codes if c in code_ts and isinstance(code_ts[c], (int, float))]
    if args.only == "all" or succeeded_codes:
        record_account_ledger(ledger_path, "instagram", username, succeeded_codes, succeeded_ts)
        sync_smart_ledger_copy(ledger_path, out_root, "instagram", username, manifest_path)

    if args.save_captions:
        md_path, cap_total, cap_nonempty = export_captions_markdown(
            manifest_path, out_root, args.split_folders, lang=args.lang
        )
        print(
            msg["captions_saved"].format(
                path=md_path.name, n=cap_total, with_cap=cap_nonempty
            ),
            flush=True,
        )

    if failed_items:
        print(msg["failed_header"], flush=True)
        for fitem in failed_items[:20]:
            print(f"  - {fitem}", flush=True)
        if len(failed_items) > 20:
            print(msg["failed_more"].format(n=len(failed_items) - 20), flush=True)

    print(
        msg["summary"].format(
            dok=d_ok,
            dskip=d_skip,
            derr=d_err,
            rok=r_ok,
            rskip=r_skip,
            rerr=r_err,
            rrem=r_rem,
        ),
        flush=True,
    )

    total_items = d_ok + d_skip + d_err + r_ok + r_skip + r_err + r_rem
    emit_hub_summary(
        {
            "dry_run": False,
            "downloaded": d_ok + r_ok,
            "skipped": d_skip + r_skip,
            "failed": d_err + r_err,
            "remaining": r_rem,
            "total": total_items,
            "failed_codes": failed_codes,
            "error_tags": sorted(error_tags),
        }
    )


if __name__ == "__main__":
    main()
