#!/usr/bin/env python3
r"""Unified local downloader for Instagram Profile Manifest Archiver (schema v1/v2).

Features:
- Concurrent CDN downloads with Content-Type extension detection & Retry-After backoff
- Automatic skip for existing instaloader / dl.py / yt-dlp (*_{shortcode}.mp4) files
- Optional --prefer-ytdlp-video to upgrade 720p Embed video URLs to 1080p DASH via yt-dlp + ffmpeg
- Optional --dry-run to inspect counts, skipped items, and expiring CDN URLs (oe param)
- Circuit-breaker stop on HTTP 429 / login walls during yt-dlp runs (resumable via archive file)
- Bilingual CLI output: --lang zh / --lang en (auto-detected by default)

Examples:
    python ig_download.py "<username>_manifest.json"
    python ig_download.py "<username>_manifest.json" --only direct
    python ig_download.py "<username>_manifest.json" --only reels --reel-batch 15
    python ig_download.py "<username>_manifest.json" --split-folders
    python ig_download.py "<username>_manifest.json" --dry-run
    python ig_download.py "<username>_manifest.json" --prefer-ytdlp-video --dry-run
    python ig_download.py "<username>_manifest.json" --lang en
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

BASE_DIR = Path(__file__).resolve().parent
IMAGE_EXTS = (".jpg", ".jpeg", ".webp", ".png", ".heic")
VIDEO_EXTS = (".mp4", ".mov", ".webm", ".mkv")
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
        "arg_reel_batch": "本次 yt-dlp 最多处理几条（0 = 全部）",
        "arg_min_delay": "yt-dlp 条目间最小等待秒数",
        "arg_max_delay": "yt-dlp 条目间最大等待秒数",
        "arg_sleep_req": "yt-dlp 内部请求间隔秒数",
        "arg_cookies": "按需传 chrome / firefox / edge 给 yt-dlp",
        "arg_lang": "输出语言（zh / en，默认自动识别）",
        "file_not_found": "找不到文件: {path}",
        "target_account": "目标账号: @{username} -> {out_root}",
        "overview": "直链媒体: {direct} | HD/缺失 yt-dlp 候选: {reels} | 跳过旧yt-dlp视频: {old} | 未选中跳过帖: {unsel}",
        "hd_upgraded": "  [HD模式] 已将 {n} 条 720p Embed 视频转入 yt-dlp 1080p 队列",
        "expiry_warn": "  [链接时效提醒] 待下载直链中已过期: {exp} | 24h内过期: {soon}",
        "dry_run_summary": "\n[Dry Run] CDN直链: 待下 {dp} / 已存在 {de} | yt-dlp队列: 待下 {yp} / 已归档 {ys}",
        "cdn_start": "\n[CDN 直链] 开始检查并下载（并发 {w}）...",
        "cdn_ok": "[下载] {name}",
        "cdn_err": "[失败] {name} -> {msg}",
        "reels_header": "\n[Reels/HD队列] 候选 {total} 条 | 跳过已归档: {skip} | 待处理: {pend}",
        "err_no_ytdlp": "[错误] 未检测到 yt-dlp，请先执行: pip install -U yt-dlp",
        "warn_no_ffmpeg": "[警告] 未检测到 ffmpeg！多轨视频无法自动合并，建议先安装 ffmpeg 并重启终端。",
        "ytdlp_item": "\n[{i}/{total}] yt-dlp: {code}",
        "ytdlp_429": "\n[熔断] 检测到 429 限流（{code}），已停止队列；冷却后重跑同一命令即可续传。",
        "ytdlp_login": "\n[熔断] 被登录墙拦截（{code}），已停止队列；可稍后加 --cookies-from-browser 重试。",
        "ytdlp_mixed_ok": "[图文混排] {code}：视频已下载完成（其中的图片已由直链处理）。",
        "ytdlp_fail": "\n[跳过失败项] {code}（退出码 {rc}），继续下一条。",
        "waiting": "等待 {s:.1f}s...",
        "failed_header": "\n失败直链清单（如提示 HTTP 403/410 通常是链接过期，回油猴重导 JSON 即可）：",
        "failed_more": "  ... 以及另外 {n} 条",
        "captions_saved": "[文案导出] 已写入 {path}（共 {n} 帖，含文案 {with_cap} 帖）",
        "summary": "\n全部汇总 | 直链: 新下 {dok} / 跳过 {dskip} / 失败 {derr} | Reels(yt-dlp): 新下 {rok} / 跳过 {rskip} / 剩余 {rrem}",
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
        "arg_reel_batch": "Max yt-dlp items in this run (0 = all)",
        "arg_min_delay": "Minimum delay (seconds) between yt-dlp items",
        "arg_max_delay": "Maximum delay (seconds) between yt-dlp items",
        "arg_sleep_req": "Internal yt-dlp --sleep-requests value (seconds)",
        "arg_cookies": "Browser name for yt-dlp --cookies-from-browser (e.g. chrome, firefox, edge)",
        "arg_lang": "Output language (zh / en, auto-detected by default)",
        "file_not_found": "File not found: {path}",
        "target_account": "Target account: @{username} -> {out_root}",
        "overview": "Direct media: {direct} | HD/missing yt-dlp candidates: {reels} | Skipped legacy yt-dlp videos: {old} | Unselected posts skipped: {unsel}",
        "hd_upgraded": "  [HD mode] Moved {n} 720p Embed video(s) into the yt-dlp 1080p queue",
        "expiry_warn": "  [URL expiry] Pending direct URLs expired: {exp} | Expiring within 24h: {soon}",
        "dry_run_summary": "\n[Dry Run] CDN direct: pending {dp} / existing {de} | yt-dlp queue: pending {yp} / archived {ys}",
        "cdn_start": "\n[CDN Direct] Checking and downloading (workers={w})...",
        "cdn_ok": "[OK] {name}",
        "cdn_err": "[ERR] {name} -> {msg}",
        "reels_header": "\n[Reels/HD Queue] Candidates: {total} | Skipped archived: {skip} | Pending: {pend}",
        "err_no_ytdlp": "[Error] yt-dlp not found. Install with: pip install -U yt-dlp",
        "warn_no_ffmpeg": "[Warning] ffmpeg not found! Separated DASH streams cannot be merged automatically.",
        "ytdlp_item": "\n[{i}/{total}] yt-dlp: {code}",
        "ytdlp_429": "\n[Circuit Breaker] HTTP 429 rate-limit detected ({code}). Queue stopped; re-run later to resume.",
        "ytdlp_login": "\n[Circuit Breaker] Login wall detected ({code}). Queue stopped; retry later with --cookies-from-browser.",
        "ytdlp_mixed_ok": "[Mixed Carousel] {code}: videos downloaded (image slides already handled by CDN).",
        "ytdlp_fail": "\n[Skipped failed item] {code} (exit code {rc}), continuing to next item.",
        "waiting": "Waiting {s:.1f}s...",
        "failed_header": "\nFailed direct URLs (HTTP 403/410 usually means expired links; re-export manifest from the userscript):",
        "failed_more": "  ... and {n} more",
        "captions_saved": "[Captions] Wrote {path} ({n} posts, {with_cap} with captions)",
        "summary": "\nSummary | Direct: downloaded {dok} / skipped {dskip} / failed {derr} | Reels (yt-dlp): downloaded {rok} / skipped {rskip} / remaining {rrem}",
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


def find_existing_media(out_dir: Path, base_name: str, media_type: str):
    if not out_dir.exists():
        return None
    exts = VIDEO_EXTS if media_type == "video" else IMAGE_EXTS
    for ext in exts:
        p = out_dir / f"{base_name}{ext}"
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


def build_tasks(
    manifest_path: Path, split_folders: bool, compat_jpg: bool, prefer_ytdlp_video: bool
):
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    username = data["username"]
    out_root = BASE_DIR / username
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
    }
    now_utc = datetime.now(timezone.utc)

    for post in data.get("posts", []):
        if post.get("selected") is False:
            stats["skipped_unselected"] += 1
            continue

        code = post["shortcode"]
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
            stem = f"{base_stem}_@{owner_tag}_{code}"
        elif is_saved_only:
            stem = f"{base_stem}_{code}"
        else:
            stem = base_stem
        media_list = post.get("media") or []
        multi = len(media_list) > 1
        post_needs_ytdlp = False

        if not multi and media_list and media_list[0].get("type") == "video":
            if find_existing_ytdlp_video(out_dir, code) is not None:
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

            if find_existing_media(out_dir, base_name, mtype) is None:
                exp = parse_oe_expiry(url)
                if exp is not None:
                    delta_h = (exp - now_utc).total_seconds() / 3600.0
                    if delta_h <= 0:
                        stats["expired_urls"] += 1
                    elif delta_h <= 24:
                        stats["expiring_soon_urls"] += 1

            direct_tasks.append((url, out_dir, base_name, mtype, compat_jpg))

        if post_needs_ytdlp and code not in seen_ytdlp:
            seen_ytdlp.add(code)
            reel_items.append(
                (code, out_dir, sources, owner_tag if is_saved_only else "")
            )

    return username, out_root, direct_tasks, reel_items, stats


def download_one_cdn(task, max_retries: int = 3):
    url, out_dir, base_name, mtype, compat_jpg = task
    out_dir.mkdir(parents=True, exist_ok=True)

    existing = find_existing_media(out_dir, base_name, mtype)
    if existing is not None:
        return "skip", existing.name, None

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
            return "ok", dest.name, None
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
            return "err", f"{base_name} ({mtype})", last_err
        except Exception as e:
            last_err = str(e)
            if tmp and tmp.exists():
                tmp.unlink(missing_ok=True)
            if attempt < max_retries:
                time.sleep(1.5 * (attempt + 1))
                continue
    return "err", f"{base_name} ({mtype})", last_err


def load_archive_ids(archive_file: Path) -> set:
    if not archive_file.exists():
        return set()
    ids = set()
    for line in archive_file.read_text(encoding="utf-8", errors="ignore").splitlines():
        parts = line.strip().split()
        if len(parts) >= 2:
            ids.add(parts[1])
        elif parts:
            ids.add(parts[0])
    return ids


def filter_pending_ytdlp(archive_file: Path, reel_items):
    archived_ids = load_archive_ids(archive_file)
    pending = []
    skipped = 0
    for item in reel_items:
        code, out_dir = item[0], item[1]
        if code in archived_ids or find_existing_ytdlp_video(out_dir, code) is not None:
            skipped += 1
            continue
        pending.append(item)
    return pending, skipped


def run_ytdlp_reels(manifest_path: Path, username: str, reel_items, args, msg):
    archive_file = manifest_path.parent / f"{username}_ytdlp_archive.txt"
    pending, skipped = filter_pending_ytdlp(archive_file, reel_items)

    print(
        msg["reels_header"].format(
            total=len(reel_items), skip=skipped, pend=len(pending)
        )
    )
    if not pending:
        return 0, skipped, 0

    if not shutil.which("yt-dlp"):
        print(msg["err_no_ytdlp"])
        return 0, skipped, len(pending)
    if not shutil.which("ffmpeg"):
        print(msg["warn_no_ffmpeg"])

    target = pending if args.reel_batch <= 0 else pending[: args.reel_batch]
    ok = 0

    for idx, item in enumerate(target, start=1):
        code, out_dir, sources = item[0], item[1], item[2]
        owner_tag = item[3] if len(item) > 3 else ""
        out_dir.mkdir(parents=True, exist_ok=True)
        kind = "reel" if "reel" in sources else "p"
        url = f"https://www.instagram.com/{kind}/{code}/"
        print(msg["ytdlp_item"].format(i=idx, total=len(target), code=code))

        out_tpl = (
            f"%(upload_date)s_@{owner_tag}_%(id)s.%(ext)s"
            if owner_tag
            else "%(upload_date)s_%(id)s.%(ext)s"
        )
        cmd = [
            "yt-dlp",
            "--no-playlist",
            "--no-progress",
            "--retries",
            "2",
            "--sleep-requests",
            str(args.sleep_requests),
            "--download-archive",
            str(archive_file),
            "-f",
            "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]",
            "--merge-output-format",
            "mp4",
            "-o",
            str(out_dir / out_tpl),
        ]
        if args.cookies_from_browser:
            cmd.extend(["--cookies-from-browser", args.cookies_from_browser])
        cmd.append(url)

        res = subprocess.run(
            cmd, text=True, capture_output=True, encoding="utf-8", errors="replace"
        )
        if res.stdout:
            print(res.stdout, end="")
        if res.stderr:
            print(res.stderr, end="", file=sys.stderr)

        combined = f"{res.stdout}\n{res.stderr}".lower()
        if res.returncode != 0:
            if (
                "429" in combined
                or "too many requests" in combined
                or "rate-limit" in combined
            ):
                print(msg["ytdlp_429"].format(code=code))
                return ok, skipped, len(pending) - ok
            if (
                "login" in combined
                or "cookies" in combined
                or "empty media response" in combined
            ):
                print(msg["ytdlp_login"].format(code=code))
                return ok, skipped, len(pending) - ok

            error_lines = [
                ln.strip()
                for ln in combined.splitlines()
                if ln.strip().startswith("error:")
            ]
            only_no_video = bool(error_lines) and all(
                "no video formats found" in ln for ln in error_lines
            )
            if only_no_video:
                print(msg["ytdlp_mixed_ok"].format(code=code))
                try:
                    existing_ids = load_archive_ids(archive_file)
                    if code not in existing_ids:
                        with open(archive_file, "a", encoding="utf-8") as af:
                            af.write(f"instagram {code}\n")
                except Exception:
                    pass
                ok += 1
            else:
                print(msg["ytdlp_fail"].format(code=code, rc=res.returncode))
                continue

        if res.returncode == 0:
            ok += 1
        already = (
            "has already been recorded in the archive" in combined
            or "has already been downloaded" in combined
        )
        if not already and idx < len(target) and args.reel_max_delay > 0:
            wait = random.uniform(args.reel_min_delay, args.reel_max_delay)
            print(msg["waiting"].format(s=wait))
            time.sleep(wait)

    return ok, skipped, max(0, len(pending) - ok)


def export_captions_markdown(
    manifest_path: Path, out_root: Path, split_folders: bool
) -> tuple[Path, int, int]:
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    username = data.get("username") or "instagram_user"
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

    for post in data.get("posts", []):
        if post.get("selected") is False:
            continue
        media_list = post.get("media") or []
        if media_list and all(m.get("selected") is False for m in media_list):
            continue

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
            stem = f"{base_stem}_@{owner_tag}_{code}"
        elif is_saved_only:
            stem = f"{base_stem}_{code}"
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
            for f_path, mtype in found_files:
                try:
                    rel = f_path.relative_to(out_root).as_posix()
                except ValueError:
                    rel = f_path.name
                encoded_rel = urllib.parse.quote(rel, safe="/")
                if mtype == "image":
                    lines.append(f"![{f_path.name}](./{encoded_rel})")
                else:
                    lines.append(f"- 🎬 [{f_path.name}](./{encoded_rel})")
            lines.append("")

        lines.append("---")
        lines.append("")

    md_path = out_root / "captions.md"
    md_path.write_text("\n".join(lines), encoding="utf-8")
    return md_path, total_posts, with_caption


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
        "--lang", choices=["zh", "en"], default=lang, help=msg["arg_lang"]
    )
    args = parser.parse_args()
    msg = I18N[args.lang]

    manifest_path = Path(args.manifest).expanduser().resolve()
    if not manifest_path.exists():
        print(msg["file_not_found"].format(path=manifest_path))
        sys.exit(1)

    username, out_root, direct_tasks, reel_items, stats = build_tasks(
        manifest_path, args.split_folders, args.compat_jpg, args.prefer_ytdlp_video
    )
    print(msg["target_account"].format(username=username, out_root=out_root))
    print(
        msg["overview"].format(
            direct=len(direct_tasks),
            reels=len(reel_items),
            old=stats["skipped_existing_ytdlp"],
            unsel=stats["skipped_unselected"],
        )
    )
    if args.prefer_ytdlp_video and stats["upgraded_embed_to_ytdlp"] > 0:
        print(msg["hd_upgraded"].format(n=stats["upgraded_embed_to_ytdlp"]))
    if stats["expired_urls"] > 0 or stats["expiring_soon_urls"] > 0:
        print(
            msg["expiry_warn"].format(
                exp=stats["expired_urls"], soon=stats["expiring_soon_urls"]
            )
        )

    if args.dry_run:
        direct_existing = sum(
            1
            for _, d, b, t, _ in direct_tasks
            if find_existing_media(d, b, t) is not None
        )
        direct_pending = len(direct_tasks) - direct_existing
        archive_file = manifest_path.parent / f"{username}_ytdlp_archive.txt"
        ytdlp_pending, ytdlp_skipped = filter_pending_ytdlp(archive_file, reel_items)
        print(
            msg["dry_run_summary"].format(
                dp=direct_pending,
                de=direct_existing,
                yp=len(ytdlp_pending),
                ys=ytdlp_skipped,
            )
        )
        return

    d_ok = d_skip = d_err = 0
    failed_items = []
    if args.only in ("all", "direct") and direct_tasks:
        print(msg["cdn_start"].format(w=args.workers))
        with ThreadPoolExecutor(max_workers=args.workers) as ex:
            futures = [ex.submit(download_one_cdn, t) for t in direct_tasks]
            for fut in as_completed(futures):
                status, name, err_msg = fut.result()
                if status == "ok":
                    d_ok += 1
                    print(msg["cdn_ok"].format(name=name))
                elif status == "skip":
                    d_skip += 1
                else:
                    d_err += 1
                    failed_items.append(f"{name} -> {err_msg}")
                    print(msg["cdn_err"].format(name=name, msg=err_msg))

    r_ok = r_skip = r_rem = 0
    if args.only in ("all", "reels") and reel_items:
        r_ok, r_skip, r_rem = run_ytdlp_reels(
            manifest_path, username, reel_items, args, msg
        )

    if args.save_captions:
        md_path, cap_total, cap_nonempty = export_captions_markdown(
            manifest_path, out_root, args.split_folders
        )
        print(
            msg["captions_saved"].format(
                path=md_path.name, n=cap_total, with_cap=cap_nonempty
            )
        )

    if failed_items:
        print(msg["failed_header"])
        for fitem in failed_items[:20]:
            print(f"  - {fitem}")
        if len(failed_items) > 20:
            print(msg["failed_more"].format(n=len(failed_items) - 20))

    print(
        msg["summary"].format(
            dok=d_ok, dskip=d_skip, derr=d_err, rok=r_ok, rskip=r_skip, rrem=r_rem
        )
    )


if __name__ == "__main__":
    main()
