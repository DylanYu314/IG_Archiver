#!/usr/bin/env python3
r"""Unified local downloader & rich archiver for X / Twitter manifests (schema v3).

Zero external Python dependencies (Python 3.10+ stdlib only; optional yt-dlp fallback for
rare videos missing direct MP4 variants).

Features:
- Multi-resolution image download (--image-size orig|large|medium)
- Multi-tier MP4 video selection from captured variants (--video-quality best|720p|480p)
- Three export modes (--export-mode media|markdown|html):
  * media: concurrent media downloads only
  * markdown: media + timeline.md + per-article articles/<date>_<id>_<title>/article.md
  * html: everything in markdown + self-contained offline timeline.html & article index.html
- Disk-truth deduplication (delete any local file/folder and re-run to restore cleanly)
- --force, --dry-run, --only-codes, --split-folders, --out-dir, EN/ZH CLI, [HUB_SUMMARY]
"""

import argparse
import email.utils
import html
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
        resolve_ledger_file,
        sync_smart_ledger_copy,
    )
except ImportError:
    from downloader.archive_helpers import (
        apply_post_mtime,
        load_account_ledger,
        record_account_ledger,
        resolve_ledger_file,
        sync_smart_ledger_copy,
    )

BASE_DIR = Path(__file__).resolve().parent
IMAGE_EXTS = (".jpg", ".jpeg", ".webp", ".png", ".gif")
VIDEO_EXTS = (".mp4", ".mov", ".webm", ".mkv")
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/130.0.0.0 Safari/537.36"
    ),
    "Referer": "https://x.com/",
}

I18N = {
    "zh": {
        "desc": "X / Twitter 本地下载与富文本归档引擎（支持原图/视频画质选择、Markdown 与离线 HTML 阅读页）",
        "arg_manifest": "manifest.json 路径",
        "arg_export_mode": "导出模式：media(仅媒体) / markdown(图文MD) / html(图文MD+离线HTML)",
        "arg_image_size": "图片画质档位（orig / large / medium）",
        "arg_video_quality": "视频画质上限（best / 720p / 480p）",
        "arg_split": "按 posts / bookmarks/<文件夹> / articles 分建子目录",
        "arg_workers": "并发下载数（默认 6）",
        "arg_dry_run": "仅预览待下载与跳过统计，不写入文件",
        "arg_force": "忽略本地已有文件，强制重新下载",
        "arg_only_codes": "仅处理指定推文 ID（逗号分隔，用于重试失败项）",
        "arg_cookies": "仅在缺失直链需回退 yt-dlp 时使用浏览器 Cookies",
        "arg_out_dir": "自定义输出目录（默认 downloader/X/<username>）",
        "arg_lang": "输出语言（zh / en）",
        "file_not_found": "找不到清单文件: {path}",
        "target_account": "目标账号: [X] @{username} -> {out_root}",
        "overview": "选中帖子: {posts}（含长文 {arts}）| 直链媒体: {direct} | yt-dlp 回退: {yt} | 模式: {mode} | 图:{img} 视:{vid}",
        "dry_run_summary": "\n[Dry Run] 媒体待下载 {dp} / 本地已有 {de} | yt-dlp待下 {yp} / 已有 {ys}",
        "cdn_start": "\n[媒体下载] 开始并发下载（并发 {w}）...",
        "cdn_ok": "[下载] {name}",
        "cdn_err": "[失败] {name} -> {msg}",
        "ytdlp_header": "\n[yt-dlp 回退队列] 候选 {total} 条 | 本地已有 {skip} | 待下 {pend}",
        "err_no_ytdlp": "[错误] 未检测到 yt-dlp，请先执行: pip install -U yt-dlp",
        "ytdlp_item": "\n[{i}/{total}] yt-dlp: {code}",
        "ytdlp_ok": "[视频完成] {code} ({files})",
        "ytdlp_429": "\n[熔断] 检测到 429 限流（{code}），已停止队列。",
        "ytdlp_fail": "[失败] yt-dlp {code}（退出码 {rc}）",
        "article_saved": "[长文归档] {folder} ({files})",
        "timeline_saved": "[时间线归档] 已写入 {files}（共 {n} 帖）",
        "failed_header": "\n失败清单：",
        "failed_more": "  ... 以及另外 {n} 条",
        "cross_folder_header": "\n[跨夹重合标记] 以下 {n} 个文件已按当前目录保留并下载（同时保留了其他子目录中的原有副本，未做删除）：",
        "cross_folder_more": "  ... 以及另外 {n} 个重合文件",
        "cross_folder_hint": "（含跨夹重下 {n}）",
        "err_403_hint": "（可能是原帖/媒体已被删除、版权下架或账号受限）",
        "summary": "\n全部汇总 | 新下载 {ok} / 本地已有跳过 {skip} / 失败 {err} | 长文归档 {arts} 篇{cf}",
    },
    "en": {
        "desc": "X / Twitter local downloader & rich archiver (multi-res media, Markdown & offline HTML reader)",
        "arg_manifest": "Path to manifest.json",
        "arg_export_mode": "Export mode: media | markdown | html",
        "arg_image_size": "Image resolution tier (orig / large / medium)",
        "arg_video_quality": "Max video quality (best / 720p / 480p)",
        "arg_split": "Sort media into posts / bookmarks/<folder> / articles subfolders",
        "arg_workers": "Concurrent download threads (default: 6)",
        "arg_dry_run": "Preview pending/skipped counts without writing files",
        "arg_force": "Re-download even if files already exist on disk",
        "arg_only_codes": "Only process specific tweet IDs (comma-separated, for retry)",
        "arg_cookies": "Browser cookies for rare yt-dlp fallback",
        "arg_out_dir": "Optional custom output directory (default: downloader/X/<username>)",
        "arg_lang": "Output language (zh / en)",
        "file_not_found": "Manifest file not found: {path}",
        "target_account": "Target account: [X] @{username} -> {out_root}",
        "overview": "Selected posts: {posts} (Articles: {arts}) | Direct media: {direct} | yt-dlp fallback: {yt} | Mode: {mode} | Img:{img} Vid:{vid}",
        "dry_run_summary": "\n[Dry Run] Direct media: pending {dp} / on disk {de} | yt-dlp: pending {yp} / on disk {ys}",
        "cdn_start": "\n[Media Download] Downloading concurrently (workers={w})...",
        "cdn_ok": "[OK] {name}",
        "cdn_err": "[ERR] {name} -> {msg}",
        "ytdlp_header": "\n[yt-dlp Fallback] Candidates: {total} | On disk: {skip} | Pending: {pend}",
        "err_no_ytdlp": "[Error] yt-dlp not found. Install with: pip install -U yt-dlp",
        "ytdlp_item": "\n[{i}/{total}] yt-dlp: {code}",
        "ytdlp_ok": "[Video OK] {code} ({files})",
        "ytdlp_429": "\n[Circuit Breaker] HTTP 429 rate-limit detected ({code}). Queue stopped.",
        "ytdlp_fail": "[Failed] yt-dlp {code} (exit code {rc})",
        "article_saved": "[Article] {folder} ({files})",
        "timeline_saved": "[Timeline] Wrote {files} ({n} posts)",
        "failed_header": "\nFailed items:",
        "failed_more": "  ... and {n} more",
        "cross_folder_header": "\n[Cross-Folder Overlap] Downloaded {n} file(s) into current target folder (existing copies in other subfolders preserved):",
        "cross_folder_more": "  ... and {n} more overlapping file(s)",
        "cross_folder_hint": " (cross-folder copies: {n})",
        "err_403_hint": " (post/media may have been deleted or restricted)",
        "summary": "\nSummary | Downloaded {ok} / Skipped (on disk) {skip} / Failed {err} | Articles archived: {arts}{cf}",
    },
}


def detect_default_lang() -> str:
    for k in ("LC_ALL", "LC_MESSAGES", "LANG"):
        if (os.environ.get(k) or "").lower().startswith("zh"):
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


def sanitize_username(name: str, fallback: str = "x_user") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (name or "").strip())
    return cleaned.strip(".") or fallback


def sanitize_folder_name(name: str, fallback: str = "untitled", max_len: int = 72) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", (name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._")
    return cleaned[:max_len].strip(" ._") or fallback


def format_date_prefix(ts, fallback_id: str) -> str:
    if isinstance(ts, (int, float)) and ts > 0:
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d_%H-%M-%S_UTC")
    return f"no_date_{fallback_id}"


def format_short_date(ts) -> str:
    if isinstance(ts, (int, float)) and ts > 0:
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d")
    return "no_date"


def format_human_date(ts) -> str:
    if isinstance(ts, (int, float)) and ts > 0:
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    return "No date"


def is_article_post(post: dict) -> bool:
    return (
        post.get("product_type") == "article"
        or "article" in (post.get("sources") or [])
        or (isinstance(post.get("blocks"), list) and len(post["blocks"]) > 0)
    )


def get_post_id(post: dict) -> str:
    return str(post.get("shortcode") or post.get("id") or "")


def get_post_text(post: dict) -> str:
    return str(post.get("text") or post.get("caption") or "").strip()


def get_post_url(post: dict, default_user: str) -> str:
    if post.get("url") and str(post["url"]).startswith(("http://", "https://")):
        return str(post["url"])
    pid = get_post_id(post)
    author = post.get("original_author") or post.get("owner_username") or default_user or "i"
    return f"https://x.com/{author}/status/{pid}"


def select_image_url(item: dict, image_size: str) -> str:
    sizes = item.get("sizes")
    if isinstance(sizes, dict) and sizes.get(image_size):
        return str(sizes[image_size])

    raw = str(item.get("url") or item.get("base_url") or "")
    if not raw:
        return ""
    try:
        parsed = urllib.parse.urlsplit(raw)
        if "pbs.twimg.com" in parsed.netloc.lower():
            qs = urllib.parse.parse_qs(parsed.query)
            if "name" in qs or "format" in qs:
                qs["name"] = [image_size]
                new_query = urllib.parse.urlencode(qs, doseq=True)
                return urllib.parse.urlunsplit(
                    (parsed.scheme, parsed.netloc, parsed.path, new_query, "")
                )
            m = re.search(r"\.([A-Za-z0-9]+)$", parsed.path)
            if m:
                fmt = m.group(1).lower()
                if fmt == "jpeg":
                    fmt = "jpg"
                stem_path = parsed.path[: -len(m.group(0))]
                return urllib.parse.urlunsplit(
                    (parsed.scheme, parsed.netloc, stem_path, f"format={fmt}&name={image_size}", "")
                )
    except Exception:
        pass
    return raw


def _variant_short_side(v: dict) -> int:
    w = v.get("width")
    h = v.get("height")
    if isinstance(w, int) and isinstance(h, int) and w > 0 and h > 0:
        return min(w, h)
    lbl = str(v.get("quality_label") or "")
    m = re.search(r"(\d{3,4})p", lbl)
    if m:
        return int(m.group(1))
    u = str(v.get("url") or "")
    m2 = re.search(r"/(\d{2,4})x(\d{2,4})/", u)
    if m2:
        return min(int(m2.group(1)), int(m2.group(2)))
    return 0


def select_video_url(item: dict, video_quality: str) -> str:
    variants = item.get("variants")
    if isinstance(variants, list) and variants:
        valid = [v for v in variants if isinstance(v, dict) and v.get("url")]
        if valid:
            cap = {"720p": 720, "480p": 480}.get(video_quality, 0)
            scored = [
                (_variant_short_side(v), int(v.get("bitrate") or 0), str(v["url"]))
                for v in valid
            ]
            if cap > 0:
                within = [s for s in scored if 0 < s[0] <= cap]
                if within:
                    within.sort(key=lambda x: (x[0], x[1]), reverse=True)
                    return within[0][2]
                # All variants exceed cap (or unknown resolution): pick smallest available
                scored.sort(key=lambda x: (x[0] if x[0] > 0 else 99999, x[1]))
                return scored[0][2]
            scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
            return scored[0][2]
    if item.get("missing_url"):
        return ""
    return str(item.get("url") or "")


def ext_from_content_type(ctype: str, media_type: str, url: str = "") -> str:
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
        "image/png": ".png",
        "image/webp": ".webp",
        "image/gif": ".gif",
    }
    if ct in mapping:
        return mapping[ct]
    qs = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
    fmt = (qs.get("format") or [""])[0].lower()
    if fmt in ("jpg", "jpeg"):
        return ".jpg"
    if fmt in ("png", "webp", "gif"):
        return f".{fmt}"
    return ".jpg"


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
        return max(1.0, (dt - datetime.now(timezone.utc)).total_seconds())
    except Exception:
        return None


def _x_legacy_alt_names(base_name: str) -> list[str]:
    m = re.match(
        r"^(@[A-Za-z0-9._-]+)_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_UTC|no_date)_(quote_)?(.+)$",
        base_name,
    )
    if not m:
        return []
    at_author, dt_part, quote_part, rest = m.group(1), m.group(2), m.group(3) or "", m.group(4)
    return [f"{dt_part}_{quote_part}{at_author}_{rest}"]


def find_existing_media(out_dir: Path, base_name: str | list[str], media_type: str) -> Path | None:
    if not out_dir.exists():
        return None
    exts = VIDEO_EXTS if media_type == "video" else IMAGE_EXTS
    names = [base_name] if isinstance(base_name, str) else list(base_name)
    candidates: list[str] = []
    for n in names:
        if n and n not in candidates:
            candidates.append(n)
        for alt in _x_legacy_alt_names(n):
            if alt not in candidates:
                candidates.append(alt)
    for cand_name in candidates:
        for ext in exts:
            p = out_dir / f"{cand_name}{ext}"
            if p.is_file() and p.stat().st_size > 0:
                return p
    return None


def resolve_article_dir(out_root: Path, post: dict) -> Path:
    date_part = format_short_date(post.get("taken_at"))
    art_id = sanitize_folder_name(str(post.get("article_id") or get_post_id(post)), "article", 32)
    title_slug = sanitize_folder_name(str(post.get("title") or "article"), "article", 48)
    return out_root / "articles" / f"{date_part}_{art_id}_{title_slug}"


def resolve_post_media_dir(out_root: Path, post: dict, split_folders: bool) -> Path:
    if is_article_post(post):
        return resolve_article_dir(out_root, post) / "assets"
    if not split_folders:
        return out_root / "media"
    sources = post.get("sources") or ["post"]
    if "like" in sources and "bookmark" not in sources:
        return out_root / "likes"
    if "bookmark" in sources or "saved" in sources:
        col = sanitize_folder_name(
            str(post.get("collection_name") or post.get("folder_name") or "all_bookmarks"),
            "all_bookmarks",
        )
        return out_root / "bookmarks" / col
    if post.get("is_livestream") or "livestream" in (post.get("media_kinds") or []):
        return out_root / "livestreams"
    if post.get("category") == "repost" or post.get("is_repost"):
        return out_root / "reposts"
    if post.get("category") == "reply" or post.get("is_reply"):
        return out_root / "replies"
    return out_root / "posts"


def resolve_item_media_dir(out_root: Path, post: dict, item: dict, split_folders: bool) -> Path:
    if is_article_post(post):
        return resolve_article_dir(out_root, post) / "assets"
    if not split_folders:
        return out_root / "media"
    if item.get("from_quote"):
        return out_root / "quotes"
    return resolve_post_media_dir(out_root, post, split_folders)


def build_media_base_name(post: dict, idx: int, total: int, is_article: bool, item: dict | None = None) -> str:
    pid = get_post_id(post)
    if is_article:
        role = (post.get("media") or [])[idx - 1].get("role")
        if role == "cover" and idx == 1:
            return f"00_cover_{pid}"
        return f"{idx:02d}_asset_{pid}"
    stem = format_date_prefix(post.get("taken_at"), pid)
    sources = post.get("sources") or ["post"]
    is_collection = any(s in sources for s in ("bookmark", "like", "saved"))
    suffix = f"_{idx}" if total > 1 else ""
    if item and item.get("from_quote"):
        q_author = sanitize_username(str(item.get("quoted_author") or ""), "")
        if is_collection and q_author:
            return f"@{q_author}_{stem}_quote_{pid}{suffix}"
        q_tag = f"quote_@{q_author}_" if q_author else "quote_"
        return f"{stem}_{q_tag}{pid}{suffix}"
    author = sanitize_username(str(post.get("original_author") or post.get("owner_username") or ""), "")
    if is_collection and author:
        return f"@{author}_{stem}_{pid}{suffix}"
    tag = f"@{author}_" if author else ""
    return f"{stem}_{tag}{pid}{suffix}"


def build_plan(
    manifest_path: Path,
    export_mode: str,
    image_size: str,
    video_quality: str,
    split_folders: bool,
    force: bool = False,
    only_codes: set[str] | None = None,
    out_dir_override: Path | None = None,
):
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    raw_user = str(data.get("username") or "x_user")
    username = sanitize_username(raw_user, fallback="x_user")
    out_root = (
        out_dir_override.expanduser().resolve()
        if out_dir_override is not None
        else (BASE_DIR / "X" / username)
    )

    selected_posts: list[dict] = []
    article_posts: list[dict] = []
    direct_tasks: list[dict] = []
    ytdlp_items: list[dict] = []
    seen_ytdlp: set[str] = set()

    for post in data.get("posts", []):
        if post.get("selected") is False:
            continue
        pid = get_post_id(post)
        if not pid:
            continue
        if only_codes is not None and pid not in only_codes:
            continue

        media_list = post.get("media") or []
        if media_list and all(m.get("selected") is False for m in media_list) and export_mode == "media":
            continue

        selected_posts.append(post)
        art = is_article_post(post)
        if art:
            article_posts.append(post)

        media_dir = resolve_post_media_dir(out_root, post, split_folders)
        total_m = len(media_list)
        post_needs_ytdlp = False
        ytdlp_target_url = get_post_url(post, username)

        for idx, item in enumerate(media_list, start=1):
            if item.get("selected") is False:
                continue
            mtype = item.get("type", "image")
            item_dir = resolve_item_media_dir(out_root, post, item, split_folders)
            base_name = build_media_base_name(post, idx, total_m, art, item)
            if mtype == "video":
                url = select_video_url(item, video_quality)
                if not url:
                    if item.get("broadcast_url"):
                        ytdlp_target_url = str(item["broadcast_url"])
                    post_needs_ytdlp = True
                    continue
            else:
                url = select_image_url(item, image_size)
                if not url:
                    continue

            direct_tasks.append(
                {
                    "url": url,
                    "out_dir": item_dir,
                    "base_name": base_name,
                    "mtype": mtype,
                    "code": pid,
                    "media_index": idx - 1,
                    "force": force,
                    "taken_at": post.get("taken_at"),
                }
            )

        if post_needs_ytdlp and pid not in seen_ytdlp:
            seen_ytdlp.add(pid)
            ytdlp_items.append(
                {
                    "code": pid,
                    "url": ytdlp_target_url,
                    "out_dir": media_dir,
                    "taken_at": post.get("taken_at"),
                }
            )

    return username, out_root, selected_posts, article_posts, direct_tasks, ytdlp_items


def download_one_media(task: dict, max_retries: int = 3):
    url = task["url"]
    out_dir: Path = task["out_dir"]
    base_name = task["base_name"]
    mtype = task["mtype"]
    code = task["code"]
    force = task["force"]

    out_dir.mkdir(parents=True, exist_ok=True)
    if not force:
        existing = find_existing_media(out_dir, base_name, mtype)
        if existing is not None:
            apply_post_mtime(existing, task.get("taken_at"))
            return "skip", existing, None, code, task["media_index"]

    req = urllib.request.Request(url, headers=HEADERS)
    last_err = None
    tmp = None
    for attempt in range(max_retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                ctype = resp.headers.get("Content-Type", "")
                ext = ext_from_content_type(ctype, mtype, url)
                dest = out_dir / f"{base_name}{ext}"
                tmp = out_dir / f"{base_name}{ext}.part"
                with open(tmp, "wb") as f:
                    while True:
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        f.write(chunk)
            os.replace(tmp, dest)
            apply_post_mtime(dest, task.get("taken_at"))
            return "ok", dest, None, code, task["media_index"]
        except urllib.error.HTTPError as e:
            last_err = f"HTTP {e.code}"
            if tmp and tmp.exists():
                tmp.unlink(missing_ok=True)
            if e.code in (429, 500, 502, 503, 504) and attempt < max_retries:
                ra = parse_retry_after(e.headers.get("Retry-After")) if e.headers else None
                wait = ra if ra is not None else min(45.0, (2.0**attempt) * random.uniform(1.0, 2.0))
                time.sleep(wait)
                continue
            return "err", f"{base_name} ({mtype})", last_err, code, task["media_index"]
        except Exception as e:
            last_err = str(e)
            if tmp and tmp.exists():
                tmp.unlink(missing_ok=True)
            if attempt < max_retries:
                time.sleep(1.5 * (attempt + 1))
                continue
    return "err", f"{base_name} ({mtype})", last_err, code, task["media_index"]


def find_existing_ytdlp_video(out_dir: Path, code: str) -> Path | None:
    if not out_dir.exists():
        return None
    for ext in VIDEO_EXTS:
        for p in out_dir.glob(f"*{code}*{ext}"):
            if p.is_file() and p.stat().st_size > 0:
                return p
    return None


def run_ytdlp_fallback(ytdlp_items: list[dict], args, msg):
    pending = []
    skipped = 0
    for it in ytdlp_items:
        existing_yt = None if args.force else find_existing_ytdlp_video(it["out_dir"], it["code"])
        if existing_yt is not None:
            apply_post_mtime(existing_yt, it.get("taken_at"))
            skipped += 1
        else:
            pending.append(it)

    print(
        msg["ytdlp_header"].format(total=len(ytdlp_items), skip=skipped, pend=len(pending)),
        flush=True,
    )
    if not pending:
        return 0, skipped, 0, [], []

    if not shutil.which("yt-dlp"):
        print(msg["err_no_ytdlp"], flush=True)
        return 0, skipped, len(pending), [x["code"] for x in pending], ["no_ytdlp"]

    ok = 0
    err = 0
    failed_codes: list[str] = []
    tags: set[str] = set()
    for i, it in enumerate(pending, start=1):
        code = it["code"]
        out_dir: Path = it["out_dir"]
        out_dir.mkdir(parents=True, exist_ok=True)
        print(msg["ytdlp_item"].format(i=i, total=len(pending), code=code), flush=True)

        before = {p.name for p in out_dir.iterdir() if p.is_file()}
        cmd = [
            "yt-dlp",
            "--no-playlist",
            "--no-progress",
            "-f",
            "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
            "--merge-output-format",
            "mp4",
            "-o",
            str(out_dir / "%(upload_date)s_%(id)s.%(ext)s"),
        ]
        if args.force:
            cmd.append("--force-overwrites")
        if args.cookies_from_browser:
            cmd.extend(["--cookies-from-browser", args.cookies_from_browser])
        cmd.append(it["url"])

        res = subprocess.run(cmd, text=True, capture_output=True, encoding="utf-8", errors="replace")
        combined = f"{res.stdout}\n{res.stderr}".lower()
        if res.returncode != 0:
            if "429" in combined or "rate-limit" in combined:
                print(msg["ytdlp_429"].format(code=code), flush=True)
                tags.add("rate_limit_429")
                failed_codes.extend(x["code"] for x in pending[i - 1 :])
                return ok, skipped, err + len(pending) - i + 1, failed_codes, sorted(tags)
            print(msg["ytdlp_fail"].format(code=code, rc=res.returncode), flush=True)
            err += 1
            failed_codes.append(code)
            if "login" in combined or "cookies" in combined:
                tags.add("login_wall")
            else:
                tags.add("ytdlp_error")
        else:
            ok += 1
            after = {p.name for p in out_dir.iterdir() if p.is_file()}
            new_files = sorted(after - before)
            if new_files:
                for fn in new_files:
                    apply_post_mtime(out_dir / fn, it.get("taken_at"))
                print(msg["ytdlp_ok"].format(code=code, files=", ".join(new_files)), flush=True)
    return ok, skipped, err, failed_codes, sorted(tags)


# ---- Offline Markdown & HTML Archive Generators ----

COMMON_HTML_CSS = """
:root {
  --bg: #0d1117;
  --surface: #161b22;
  --card: #1c222d;
  --border: #2b3445;
  --text: #e6edf3;
  --muted: #8b949e;
  --accent: #38bdf8;
  --quote-bg: rgba(56, 189, 248, 0.08);
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 20px 16px 64px;
  background: var(--bg);
  color: var(--text);
  font: 15px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
}
.container { max-width: 1120px; margin: 0 auto; }
.article-container { max-width: 820px; margin: 0 auto; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.header {
  border-bottom: 1px solid var(--border);
  padding-bottom: 14px;
  margin-bottom: 16px;
}
.header h1 { margin: 0 0 6px; font-size: 24px; line-height: 1.3; }
.meta-line { color: var(--muted); font-size: 13px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.toolbar {
  position: sticky;
  top: 0;
  z-index: 20;
  background: rgba(13, 17, 23, 0.96);
  backdrop-filter: blur(8px);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 10px 12px;
  margin-bottom: 18px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.tb-btn, .tb-select, .search-bar {
  background: #1c222d;
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 13px;
}
.tb-btn { cursor: pointer; font-weight: 600; }
.tb-btn:hover { border-color: #475569; }
.tb-btn.active { background: #0284c7; border-color: #0284c7; color: #fff; }
.search-bar { flex: 1; min-width: 180px; }
.badge {
  display: inline-block;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.16);
  color: #bae6fd;
  border: 1px solid rgba(56, 189, 248, 0.35);
}
.badge.repost { background: rgba(16, 185, 129, 0.16); color: #a7f3d0; border-color: rgba(16, 185, 129, 0.4); }
.badge.reply { background: rgba(99, 102, 241, 0.2); color: #c7d2fe; border-color: rgba(129, 140, 248, 0.45); }
.badge.quote { background: rgba(236, 72, 153, 0.2); color: #fbcfe8; border-color: rgba(244, 114, 182, 0.45); }
.badge.article { background: rgba(139, 92, 246, 0.2); color: #ddd6fe; border-color: rgba(139, 92, 246, 0.45); }

/* Timeline View (preserve natural aspect ratio - NEVER stretch!) */
.posts-wrap.view-timeline { max-width: 780px; margin: 0 auto; }
.posts-wrap.view-timeline .post-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 18px 20px;
  margin-bottom: 18px;
}
.posts-wrap.view-timeline .grid-thumb-box { display: none; }
.post-text { white-space: pre-wrap; word-break: break-word; margin: 10px 0 12px; }
.quote-card {
  margin: 12px 0;
  padding: 12px 14px;
  border-left: 3px solid var(--accent);
  background: var(--quote-bg);
  border-radius: 8px;
  font-size: 14px;
}
.quote-author { font-weight: 700; color: #7dd3fc; margin-bottom: 6px; font-size: 13px; }
.media-list {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  margin: 12px 0;
}
.media-list.multi {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  align-items: start;
}
figure { margin: 16px 0; display: flex; justify-content: center; }
img.natural, video.natural, article img, article video {
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: 76vh;
  object-fit: contain;
  border-radius: 10px;
  background: #000;
  border: 1px solid var(--border);
  display: block;
}
img.natural { cursor: zoom-in; }

/* Grid View (compact multi-column browsing for thousands of items) */
.posts-wrap.view-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(225px, 1fr));
  gap: 14px;
}
.posts-wrap.view-grid .post-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  cursor: pointer;
  transition: border-color 0.14s, transform 0.14s;
}
.posts-wrap.view-grid .post-card:hover {
  border-color: var(--accent);
  transform: translateY(-1px);
}
.posts-wrap.view-grid .timeline-body { display: none; }
.grid-thumb-box {
  position: relative;
  aspect-ratio: 1 / 1;
  background: #0b0e14;
  overflow: hidden;
}
.grid-thumb-box img, .grid-thumb-box video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  border: none;
  border-radius: 0;
}
.grid-text-thumb {
  width: 100%;
  height: 100%;
  padding: 34px 12px 12px;
  background: linear-gradient(155deg, #171d29 0%, #10141d 100%);
  color: #cbd5e1;
  font-size: 12.5px;
  line-height: 1.45;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 7;
  -webkit-box-orient: vertical;
  white-space: pre-wrap;
}
.grid-badges {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.grid-badge {
  background: rgba(0, 0, 0, 0.78);
  color: #fff;
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 6px;
  font-weight: 600;
}
.grid-meta {
  padding: 8px 10px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.grid-meta-snippet {
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.grid-meta-sub { color: var(--muted); font-size: 11px; display: flex; justify-content: space-between; gap: 6px; }
.posts-wrap.view-timeline .grid-meta { display: none; }

/* Fullscreen Lightbox */
#lightbox {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(0, 0, 0, 0.88);
  display: none;
  align-items: center;
  justify-content: center;
  padding: 18px;
}
#lightbox.open { display: flex; }
.lb-box {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  max-width: 960px;
  width: 100%;
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.lb-head {
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.lb-body {
  padding: 16px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.lb-body img, .lb-body video {
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: 76vh;
  object-fit: contain;
  margin: 0 auto;
  border-radius: 10px;
  background: #000;
  border: 1px solid var(--border);
  display: block;
}

blockquote {
  margin: 14px 0;
  padding: 10px 16px;
  border-left: 3px solid var(--accent);
  background: var(--quote-bg);
  border-radius: 6px;
  color: #cbd5e1;
}
pre {
  margin: 14px 0;
  padding: 14px 16px;
  background: #090c10;
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: auto;
  font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
article h2 { margin: 26px 0 10px; font-size: 22px; }
article h3 { margin: 20px 0 8px; font-size: 18px; }
article p { margin: 12px 0; }
article ul { padding-left: 22px; margin: 10px 0; }
.article-link-btn {
  display: inline-block;
  margin-top: 8px;
  padding: 6px 12px;
  border-radius: 8px;
  background: rgba(139, 92, 246, 0.22);
  border: 1px solid rgba(139, 92, 246, 0.5);
  color: #e9d5ff;
  font-size: 13px;
  font-weight: 600;
}
"""


def rel_href(file_path: Path, base_dir: Path) -> str:
    try:
        rel = file_path.relative_to(base_dir).as_posix()
    except ValueError:
        rel = file_path.name
    return "./" + urllib.parse.quote(rel, safe="/")


def find_post_local_media_map(
    post: dict, out_root: Path, split_folders: bool
) -> dict[int, tuple[Path, str]]:
    """Map media_index -> (local_file_path, media_type) using disk truth."""
    art = is_article_post(post)
    media_list = post.get("media") or []
    total_m = len(media_list)
    found: dict[int, tuple[Path, str]] = {}
    for idx, item in enumerate(media_list, start=1):
        if item.get("selected") is False:
            continue
        mtype = item.get("type", "image")
        item_dir = resolve_item_media_dir(out_root, post, item, split_folders)
        bname = build_media_base_name(post, idx, total_m, art, item)
        fp = find_existing_media(item_dir, bname, mtype)
        if fp is not None:
            found[idx - 1] = (fp, mtype)
    return found


def export_article_bundle(
    post: dict,
    out_root: Path,
    default_user: str,
    write_html: bool,
) -> tuple[Path, list[str]]:
    art_dir = resolve_article_dir(out_root, post)
    art_dir.mkdir(parents=True, exist_ok=True)
    media_map = find_post_local_media_map(post, out_root, split_folders=True)
    media_list = post.get("media") or []

    title = str(post.get("title") or f"Article {get_post_id(post)}")
    author = str(post.get("original_author") or post.get("owner_username") or default_user)
    date_str = format_human_date(post.get("taken_at"))
    orig_url = get_post_url(post, default_user)
    blocks = post.get("blocks") if isinstance(post.get("blocks"), list) else []

    md_lines = [
        f"# {title}",
        "",
        f"- **Author:** @{author}",
        f"- **Date:** {date_str}",
        f"- **Original:** {orig_url}",
        "",
    ]

    html_parts = [
        "<!doctype html><html lang='en'><head><meta charset='utf-8'>",
        "<meta name='viewport' content='width=device-width,initial-scale=1'>",
        f"<title>{html.escape(title)}</title>",
        f"<style>{COMMON_HTML_CSS}</style></head><body><div class='article-container'><article>",
        "<div class='header'>",
        f"<h1>{html.escape(title)}</h1>",
        "<div class='meta-line'>",
        f"<span><strong>@{html.escape(author)}</strong></span>",
        f"<span>{html.escape(date_str)}</span>",
        f"<a href='{html.escape(orig_url)}' target='_blank' rel='noreferrer'>Open on X ↗</a>",
        "</div></div>",
    ]

    rendered_media_indices: set[int] = set()

    # Render cover image at top if role == 'cover'
    for idx, m in enumerate(media_list):
        if m.get("role") == "cover" and idx in media_map:
            fp, mtype = media_map[idx]
            href = rel_href(fp, art_dir)
            rendered_media_indices.add(idx)
            if mtype == "image":
                md_lines.extend([f"![Cover]({href})", ""])
                html_parts.append(f"<figure><img src='{href}' alt='Cover' loading='lazy'></figure>")

    def append_media_block(m_idx: int):
        if m_idx not in media_map:
            return
        fp, mtype = media_map[m_idx]
        href = rel_href(fp, art_dir)
        rendered_media_indices.add(m_idx)
        if mtype == "image":
            md_lines.extend([f"![{fp.name}]({href})", ""])
            html_parts.append(f"<figure><img src='{href}' alt='{html.escape(fp.name)}' loading='lazy'></figure>")
        else:
            md_lines.extend([f"- 🎬 [{fp.name}]({href})", ""])
            html_parts.append(f"<figure><video src='{href}' controls preload='metadata'></video></figure>")

    if blocks:
        in_list = False
        for blk in blocks:
            btype = str(blk.get("type") or "paragraph")
            btxt = str(blk.get("text") or "")
            if in_list and btype not in ("list_item", "unordered-list-item", "ordered-list-item"):
                html_parts.append("</ul>")
                md_lines.append("")
                in_list = False

            if btype in ("media", "image") and isinstance(blk.get("media_index"), int):
                append_media_block(blk["media_index"])
            elif btype in ("heading", "heading1", "heading2", "heading3", "header-one", "header-two", "header-three"):
                lvl = blk.get("level")
                lvl_int = lvl if isinstance(lvl, int) and 1 <= lvl <= 4 else (1 if btype in ("heading1", "header-one") else (3 if btype in ("heading3", "header-three") else 2))
                md_lines.extend([f"{'#' * lvl_int} {btxt}", ""])
                htag = f"h{min(3, max(2, lvl_int))}"
                html_parts.append(f"<{htag}>{html.escape(btxt)}</{htag}>")
            elif btype in ("quote", "blockquote"):
                for ln in btxt.splitlines():
                    md_lines.append(f"> {ln}" if ln.strip() else ">")
                md_lines.append("")
                html_parts.append(f"<blockquote>{html.escape(btxt)}</blockquote>")
            elif btype == "code":
                md_lines.extend(["```", btxt, "```", ""])
                html_parts.append(f"<pre><code>{html.escape(btxt)}</code></pre>")
            elif btype in ("list_item", "unordered-list-item", "ordered-list-item"):
                if not in_list:
                    html_parts.append("<ul>")
                    in_list = True
                md_lines.append(f"- {btxt}")
                html_parts.append(f"<li>{html.escape(btxt)}</li>")
            else:
                md_lines.extend([btxt, ""])
                html_parts.append(f"<p>{html.escape(btxt)}</p>")
        if in_list:
            html_parts.append("</ul>")
            md_lines.append("")
    else:
        body_txt = get_post_text(post)
        if body_txt and not re.fullmatch(r"https?://x\.com/i/article/\d+", body_txt):
            md_lines.extend([body_txt, ""])
            html_parts.append(f"<div class='post-text'>{html.escape(body_txt)}</div>")
        else:
            note = (
                "Full article body was not returned in the list API response. "
                "Open the article on X (or re-fetch with auto-hydration in the userscript) to archive the full text."
            )
            md_lines.extend([f"> *{note}*", ""])
            html_parts.append(f"<blockquote>{html.escape(note)}</blockquote>")

    # Append any remaining downloaded media not placed inline
    for idx in sorted(media_map.keys()):
        if idx not in rendered_media_indices:
            append_media_block(idx)

    written: list[str] = []
    md_path = art_dir / "article.md"
    md_path.write_text("\n".join(md_lines), encoding="utf-8")
    written.append("article.md")

    if write_html:
        html_parts.append("</article></div></body></html>")
        html_path = art_dir / "index.html"
        html_path.write_text("\n".join(html_parts), encoding="utf-8")
        written.append("index.html")

    return art_dir, written


def export_timeline_bundle(
    username: str,
    posts: list[dict],
    out_root: Path,
    split_folders: bool,
    write_html: bool,
    article_dirs: dict[str, Path],
) -> list[str]:
    out_root.mkdir(parents=True, exist_ok=True)
    exported_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    # Incrementally merge with previous runs in the same folder so multi-batch downloads
    # into one directory never wipe earlier posts from timeline.md / timeline.html.
    idx_path = out_root / ".mmh_archive_index.json"
    merged_posts_by_id: dict[str, dict] = {}
    merged_article_dirs: dict[str, Path] = dict(article_dirs)
    if idx_path.is_file():
        try:
            old_idx = json.loads(idx_path.read_text(encoding="utf-8"))
            for old_p in old_idx.get("posts") or []:
                if isinstance(old_p, dict):
                    opid = get_post_id(old_p)
                    if opid:
                        merged_posts_by_id[opid] = old_p
            for ent in old_idx.get("entries") or []:
                old_p = ent.get("post") if isinstance(ent, dict) else None
                if isinstance(old_p, dict):
                    opid = get_post_id(old_p)
                    if opid:
                        merged_posts_by_id.setdefault(opid, old_p)
            for apid, rel_dir in (old_idx.get("article_dirs") or {}).items():
                if apid not in merged_article_dirs and isinstance(rel_dir, str):
                    cand = (out_root / rel_dir).resolve()
                    if cand.is_dir():
                        merged_article_dirs[apid] = cand
        except Exception:
            pass

    for p in posts:
        pid = get_post_id(p)
        if pid:
            merged_posts_by_id[pid] = p

    all_posts = sorted(
        merged_posts_by_id.values(),
        key=lambda x: (
            int(x.get("taken_at") or 0) if isinstance(x.get("taken_at"), (int, float)) else 0,
            get_post_id(x),
        ),
        reverse=True,
    )
    try:
        rel_art_map: dict[str, str] = {}
        for apid, adir in merged_article_dirs.items():
            try:
                rel_art_map[apid] = adir.resolve().relative_to(out_root.resolve()).as_posix()
            except ValueError:
                pass
        idx_path.write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "platform": "x",
                    "username": username,
                    "updated_at": exported_at,
                    "posts": all_posts,
                    "article_dirs": rel_art_map,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
    except Exception:
        pass

    posts = all_posts
    article_dirs = merged_article_dirs

    md_lines = [
        f"# @{username} — X / Twitter Archive",
        "",
        f"- Exported: `{exported_at}`",
        f"- Posts: `{len(posts)}`",
        "",
        "---",
        "",
    ]

    html_cards: list[str] = []
    months_count: dict[str, int] = {}
    authors_count: dict[str, int] = {}

    for post_idx, post in enumerate(posts):
        pid = get_post_id(post)
        author = str(post.get("original_author") or post.get("owner_username") or username)
        date_str = format_human_date(post.get("taken_at"))
        short_date = format_short_date(post.get("taken_at"))
        ym = short_date[:7] if re.match(r"^\d{4}-\d{2}", short_date) else "unknown"
        months_count[ym] = months_count.get(ym, 0) + 1
        authors_count[author] = authors_count.get(author, 0) + 1
        orig_url = get_post_url(post, username)
        text = get_post_text(post)
        col_name = str(post.get("collection_name") or post.get("folder_name") or "")
        art = is_article_post(post)
        is_rt = post.get("category") == "repost" or bool(post.get("is_repost"))
        is_rep = post.get("category") == "reply" or (not is_rt and bool(post.get("is_reply")))
        q = post.get("quoted_post")
        is_quote = bool(post.get("is_quote") or (isinstance(q, dict) and (q.get("text") or q.get("author"))))
        cat_key = "article" if art else ("repost" if is_rt else ("reply" if is_rep else "post"))

        media_list = post.get("media") or []
        media_map = find_post_local_media_map(post, out_root, split_folders)
        own_media = [
            (idx, media_map[idx][0], media_map[idx][1])
            for idx in sorted(media_map.keys())
            if not (idx < len(media_list) and media_list[idx].get("from_quote"))
        ]
        quote_media = [
            (idx, media_map[idx][0], media_map[idx][1])
            for idx in sorted(media_map.keys())
            if idx < len(media_list) and media_list[idx].get("from_quote")
        ]

        # Markdown header
        meta_bits = [f"**@{author}**", date_str, f"[{pid}]({orig_url})"]
        if is_rt:
            meta_bits.append(f"🔁 Repost by @{post.get('reposted_by') or username}")
        if is_rep:
            meta_bits.append("💬 Reply")
        if is_quote:
            meta_bits.append("❝ Quote")
        if art:
            meta_bits.append("📰 Article")
        if col_name:
            meta_bits.append(f"📁 `{col_name}`")
        md_lines.append(f"## {' · '.join(meta_bits)}")
        md_lines.append("")

        if post.get("title"):
            md_lines.extend([f"### {post['title']}", ""])
        if text:
            for ln in text.splitlines():
                md_lines.append(f"> {ln}" if ln.strip() else ">")
            md_lines.append("")

        art_dir = article_dirs.get(pid)
        if art_dir is not None:
            md_href = rel_href(art_dir / "article.md", out_root)
            md_lines.append(f"📖 [Read full Article (Markdown)]({md_href})")
            if write_html and (art_dir / "index.html").is_file():
                html_href = rel_href(art_dir / "index.html", out_root)
                md_lines.append(f" · 🌐 [Offline HTML Reader]({html_href})")
            md_lines.append("")
        elif own_media:
            for _, fp, mtype in own_media:
                href = rel_href(fp, out_root)
                if mtype == "image":
                    md_lines.append(f"![{fp.name}]({href})")
                else:
                    md_lines.append(f"- 🎬 [{fp.name}]({href})")
            md_lines.append("")

        if isinstance(q, dict) and (q.get("text") or q.get("author") or quote_media):
            q_author = q.get("author") or "unknown"
            q_text = str(q.get("text") or "")
            md_lines.append(f"**Quoted @{q_author}:** {q_text}")
            for _, fp, mtype in quote_media:
                href = rel_href(fp, out_root)
                if mtype == "image":
                    md_lines.append(f"![{fp.name}]({href})")
                else:
                    md_lines.append(f"- 🎬 [{fp.name}]({href})")
            md_lines.append("")

        md_lines.extend(["---", ""])

        # HTML Card (supports BOTH Grid View and Timeline View + Lightbox)
        if write_html:
            badges_html = []
            if art:
                badges_html.append("<span class='badge article'>Article</span>")
            if is_rt:
                badges_html.append("<span class='badge repost'>Repost</span>")
            if is_rep:
                badges_html.append("<span class='badge reply'>Reply</span>")
            if is_quote:
                badges_html.append("<span class='badge quote'>Quote</span>")
            if col_name:
                badges_html.append(f"<span class='badge'>📁 {html.escape(col_name)}</span>")

            all_media_ordered = own_media + quote_media
            has_any_media = "1" if all_media_ordered else "0"
            thumb_html = ""
            grid_badges = []
            if art:
                grid_badges.append("<span class='grid-badge'>Article</span>")
            if is_rt:
                grid_badges.append("<span class='grid-badge'>Repost</span>")
            if is_rep:
                grid_badges.append("<span class='grid-badge'>Reply</span>")
            if is_quote:
                grid_badges.append("<span class='grid-badge'>Quote</span>")
            if len(all_media_ordered) > 1:
                grid_badges.append(f"<span class='grid-badge'>{len(all_media_ordered)} items</span>")

            if all_media_ordered:
                _, first_fp, first_type = all_media_ordered[0]
                first_href = rel_href(first_fp, out_root)
                if first_type == "video":
                    grid_badges.append("<span class='grid-badge'>▶ Video</span>")
                    thumb_html = f"<video src='{first_href}' muted preload='metadata'></video>"
                else:
                    thumb_html = f"<img src='{first_href}' alt='{html.escape(first_fp.name)}' loading='lazy'>"
            else:
                snippet = str(post.get("title") or text or pid)
                thumb_html = f"<div class='grid-text-thumb'>{html.escape(snippet)}</div>"

            tl_parts = [
                "<div class='meta-line'>",
                f"<strong>@{html.escape(author)}</strong>",
                f"<span>{html.escape(date_str)}</span>",
                f"<a href='{html.escape(orig_url)}' target='_blank' rel='noreferrer'>#{html.escape(pid)} ↗</a>",
                "".join(badges_html),
                "</div>",
            ]
            if post.get("title"):
                tl_parts.append(f"<h3 style='margin:10px 0 6px'>{html.escape(str(post['title']))}</h3>")
            if text:
                tl_parts.append(f"<div class='post-text'>{html.escape(text)}</div>")
            if art_dir is not None and (art_dir / "index.html").is_file():
                ahref = rel_href(art_dir / "index.html", out_root)
                tl_parts.append(
                    f"<a class='article-link-btn' href='{ahref}'>📖 Open Offline Article Reader →</a>"
                )
            if own_media:
                cls = "media-list multi" if len(own_media) > 1 else "media-list"
                tl_parts.append(f"<div class='{cls}'>")
                for _, fp, mtype in own_media:
                    href = rel_href(fp, out_root)
                    if mtype == "image":
                        tl_parts.append(f"<img class='natural' src='{href}' alt='{html.escape(fp.name)}' loading='lazy'>")
                    else:
                        tl_parts.append(f"<video class='natural' src='{href}' controls preload='metadata'></video>")
                tl_parts.append("</div>")
            if isinstance(q, dict) and (q.get("text") or q.get("author") or quote_media):
                q_parts = [
                    "<div class='quote-card'>",
                    f"<div class='quote-author'>Quoted @{html.escape(str(q.get('author') or 'unknown'))}</div>",
                ]
                if q.get("text"):
                    q_parts.append(f"<div style='white-space:pre-wrap'>{html.escape(str(q.get('text') or ''))}</div>")
                if quote_media:
                    cls = "media-list multi" if len(quote_media) > 1 else "media-list"
                    q_parts.append(f"<div class='{cls}'>")
                    for _, fp, mtype in quote_media:
                        href = rel_href(fp, out_root)
                        if mtype == "image":
                            q_parts.append(f"<img class='natural' src='{href}' alt='{html.escape(fp.name)}' loading='lazy'>")
                        else:
                            q_parts.append(f"<video class='natural' src='{href}' controls preload='metadata'></video>")
                    q_parts.append("</div>")
                q_parts.append("</div>")
                tl_parts.append("".join(q_parts))

            search_blob = (
                f"{author} {post.get('title') or ''} {text} {col_name} "
                f"{(q.get('text') if isinstance(q, dict) else '')} {short_date}"
            ).lower()
            grid_snip = str(post.get("title") or text or f"@{author}")[:80] if all_media_ordered else f"@{author}"

            post_ts_val = int(post.get("taken_at") or 0) if isinstance(post.get("taken_at"), (int, float)) else 0
            card_html = (
                f"<section class='post-card' data-idx='{post_idx}' data-cat='{cat_key}' "
                f"data-quote='{'1' if is_quote else '0'}' data-media='{has_any_media}' "
                f"data-ts='{post_ts_val}' data-author='{html.escape(author.lower())}' "
                f"data-month='{html.escape(ym)}' data-search='{html.escape(search_blob)}'>"
                f"<div class='grid-thumb-box'>{thumb_html}<div class='grid-badges'>{''.join(grid_badges)}</div></div>"
                f"<div class='grid-meta'>{(f'<div class=\"grid-meta-snippet\">{html.escape(grid_snip)}</div>' if all_media_ordered else '')}"
                f"<div class='grid-meta-sub'><span>@{html.escape(author)}</span><span>{html.escape(short_date)}</span></div></div>"
                f"<div class='timeline-body'>{''.join(tl_parts)}</div>"
                "</section>"
            )
            html_cards.append(card_html)

    written: list[str] = []
    md_path = out_root / "timeline.md"
    md_path.write_text("\n".join(md_lines), encoding="utf-8")
    written.append("timeline.md")

    if write_html:
        month_opts = ["<option value='all'>All Dates / 全部日期</option>"]
        for ym_key in sorted(months_count.keys(), reverse=True):
            month_opts.append(f"<option value='{html.escape(ym_key)}'>{html.escape(ym_key)} ({months_count[ym_key]})</option>")
        author_opts = [f"<option value='all'>All Authors ({len(authors_count)}) / 全部作者</option>"]
        for a_name in sorted(authors_count.keys(), key=str.lower):
            author_opts.append(f"<option value='{html.escape(a_name.lower())}'>@{html.escape(a_name)} ({authors_count[a_name]})</option>")

        viewer_js = """
<script>
const wrap = document.getElementById('postsWrap');
const cards = Array.from(document.querySelectorAll('.post-card'));
const qInput = document.getElementById('q');
const monthSel = document.getElementById('monthSel');
const authorSel = document.getElementById('authorFlt');
const sortSel = document.getElementById('sortSel');
const countSpan = document.getElementById('visCount');
const lb = document.getElementById('lightbox');
const lbTitle = document.getElementById('lbTitle');
const lbBody = document.getElementById('lbBody');
let activeCat = 'all';
let visibleCards = cards.slice();
let activeLbPos = -1;

function applyFilters() {
  const q = qInput.value.trim().toLowerCase();
  const m = monthSel.value;
  const auth = authorSel ? authorSel.value : 'all';
  const sortMode = sortSel ? sortSel.value : 'new';

  const ordered = cards.slice().sort((a, b) => {
    const ta = Number(a.dataset.ts || 0);
    const tb = Number(b.dataset.ts || 0);
    if (sortMode === 'old') return ta - tb || Number(b.dataset.idx) - Number(a.dataset.idx);
    if (sortMode === 'author') {
      const cmp = String(a.dataset.author || '').localeCompare(String(b.dataset.author || ''));
      return cmp !== 0 ? cmp : (tb - ta || Number(a.dataset.idx) - Number(b.dataset.idx));
    }
    return tb - ta || Number(a.dataset.idx) - Number(b.dataset.idx);
  });

  const frag = document.createDocumentFragment();
  visibleCards = [];
  for (const c of ordered) {
    let ok = true;
    if (activeCat === 'quote') ok = c.dataset.quote === '1';
    else if (activeCat === 'media') ok = c.dataset.media === '1' && c.dataset.cat !== 'repost';
    else if (activeCat !== 'all') ok = c.dataset.cat === activeCat;
    if (ok && auth !== 'all' && c.dataset.author !== auth) ok = false;
    if (ok && m !== 'all' && c.dataset.month !== m) ok = false;
    if (ok && q && !(c.dataset.search || '').includes(q)) ok = false;
    c.style.display = ok ? '' : 'none';
    if (ok) visibleCards.push(c);
    frag.appendChild(c);
  }
  wrap.appendChild(frag);
  countSpan.textContent = visibleCards.length + ' / ' + cards.length;
}

document.querySelectorAll('[data-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    wrap.className = 'posts-wrap ' + (btn.dataset.view === 'grid' ? 'view-grid' : 'view-timeline');
  });
});

document.querySelectorAll('[data-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-filter]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    activeCat = btn.dataset.filter;
    applyFilters();
  });
});

qInput.addEventListener('input', applyFilters);
monthSel.addEventListener('change', applyFilters);
if (authorSel) authorSel.addEventListener('change', applyFilters);
if (sortSel) sortSel.addEventListener('change', applyFilters);

function openLightboxAt(pos) {
  if (pos < 0 || pos >= visibleCards.length) return;
  activeLbPos = pos;
  const c = visibleCards[pos];
  const bodySrc = c.querySelector('.timeline-body');
  lbTitle.textContent = (pos + 1) + ' / ' + visibleCards.length;
  lbBody.innerHTML = bodySrc ? bodySrc.innerHTML : '';
  lb.classList.add('open');
}

cards.forEach((c) => {
  c.addEventListener('click', (e) => {
    if (e.target.closest('a, video, button')) return;
    if (wrap.classList.contains('view-grid') || e.target.tagName === 'IMG') {
      const pos = visibleCards.indexOf(c);
      if (pos >= 0) openLightboxAt(pos);
    }
  });
});

document.getElementById('lbPrev').onclick = () => openLightboxAt(activeLbPos - 1);
document.getElementById('lbNext').onclick = () => openLightboxAt(activeLbPos + 1);
document.getElementById('lbClose').onclick = () => lb.classList.remove('open');
lb.addEventListener('click', (e) => { if (e.target === lb) lb.classList.remove('open'); });
document.addEventListener('keydown', (e) => {
  if (!lb.classList.contains('open')) return;
  if (e.key === 'Escape') lb.classList.remove('open');
  if (e.key === 'ArrowLeft') openLightboxAt(activeLbPos - 1);
  if (e.key === 'ArrowRight') openLightboxAt(activeLbPos + 1);
});

applyFilters();
</script>
"""
        html_doc = (
            "<!doctype html><html lang='en'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            f"<title>@{html.escape(username)} — X Archive</title>"
            f"<style>{COMMON_HTML_CSS}</style></head><body><div class='container'>"
            f"<div class='header'><h1>𝕏 @{html.escape(username)}</h1>"
            f"<div class='meta-line'><span>Exported {html.escape(exported_at)}</span>"
            f"<span>Showing <strong id='visCount'>{len(posts)} / {len(posts)}</strong></span></div></div>"
            "<div class='toolbar'>"
            "<button class='tb-btn active' data-view='grid' type='button'>⊞ Grid / 网格</button>"
            "<button class='tb-btn' data-view='timeline' type='button'>☰ Timeline / 时间线</button>"
            "<button class='tb-btn active' data-filter='all' type='button'>All</button>"
            "<button class='tb-btn' data-filter='post' type='button'>Posts</button>"
            "<button class='tb-btn' data-filter='reply' type='button'>Replies</button>"
            "<button class='tb-btn' data-filter='repost' type='button'>Reposts</button>"
            "<button class='tb-btn' data-filter='quote' type='button'>Quotes</button>"
            "<button class='tb-btn' data-filter='media' type='button'>Own Media</button>"
            "<button class='tb-btn' data-filter='article' type='button'>Articles</button>"
            "<select id='sortSel' class='tb-select'>"
            "<option value='new'>Newest First / 最新发布</option>"
            "<option value='old'>Oldest First / 最早发布</option>"
            "<option value='author'>By Author / 按作者排序</option>"
            "</select>"
            f"<select id='authorFlt' class='tb-select'>{''.join(author_opts)}</select>"
            f"<select id='monthSel' class='tb-select'>{''.join(month_opts)}</select>"
            "<input id='q' class='search-bar' type='search' placeholder='Search text, author, date...' />"
            "</div>"
            "<div id='postsWrap' class='posts-wrap view-grid'>"
            + "\n".join(html_cards)
            + "</div>"
            "<div id='lightbox'><div class='lb-box'>"
            "<div class='lb-head'><span id='lbTitle' style='font-weight:700'></span>"
            "<div style='display:flex;gap:8px'>"
            "<button id='lbPrev' class='tb-btn' type='button'>← Prev</button>"
            "<button id='lbNext' class='tb-btn' type='button'>Next →</button>"
            "<button id='lbClose' class='tb-btn' type='button'>Close</button>"
            "</div></div><div id='lbBody' class='lb-body'></div></div></div>"
            + viewer_js
            + "</div></body></html>"
        )
        html_path = out_root / "timeline.html"
        html_path.write_text(html_doc, encoding="utf-8")
        written.append("timeline.html")

    return written


def emit_hub_summary(payload: dict) -> None:
    print("[HUB_SUMMARY] " + json.dumps(payload, ensure_ascii=False), flush=True)


def main():
    lang = peek_lang(sys.argv[1:])
    msg = I18N[lang]

    parser = argparse.ArgumentParser(description=msg["desc"])
    parser.add_argument("manifest", help=msg["arg_manifest"])
    parser.add_argument(
        "--export-mode",
        choices=["media", "markdown", "html"],
        default="html",
        help=msg["arg_export_mode"],
    )
    parser.add_argument(
        "--image-size",
        choices=["orig", "large", "medium"],
        default="orig",
        help=msg["arg_image_size"],
    )
    parser.add_argument(
        "--video-quality",
        choices=["best", "720p", "480p"],
        default="best",
        help=msg["arg_video_quality"],
    )
    parser.add_argument("--split-folders", action="store_true", help=msg["arg_split"])
    parser.add_argument("--workers", type=int, default=6, help=msg["arg_workers"])
    parser.add_argument("--dry-run", action="store_true", help=msg["arg_dry_run"])
    parser.add_argument("--force", action="store_true", help=msg["arg_force"])
    parser.add_argument("--only-codes", default="", help=msg["arg_only_codes"])
    parser.add_argument("--cookies-from-browser", help=msg["arg_cookies"])
    parser.add_argument("--out-dir", default="", help=msg["arg_out_dir"])
    parser.add_argument("--use-ledger", action="store_true", help="Skip IDs already in archive ledger JSON")
    parser.add_argument("--ledger-file", default="", help="Optional custom archive ledger JSON file")
    parser.add_argument("--lang", choices=["zh", "en"], default=lang, help=msg["arg_lang"])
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
    out_override = Path(args.out_dir) if args.out_dir else None

    username, out_root, selected_posts, article_posts, direct_tasks, ytdlp_items = build_plan(
        manifest_path,
        export_mode=args.export_mode,
        image_size=args.image_size,
        video_quality=args.video_quality,
        split_folders=args.split_folders,
        force=args.force,
        only_codes=only_codes,
        out_dir_override=out_override,
    )

    print(msg["target_account"].format(username=username, out_root=out_root), flush=True)
    print(
        msg["overview"].format(
            posts=len(selected_posts),
            arts=len(article_posts),
            direct=len(direct_tasks),
            yt=len(ytdlp_items),
            mode=args.export_mode,
            img=args.image_size,
            vid=args.video_quality,
        ),
        flush=True,
    )

    ledger_path = resolve_ledger_file(args.ledger_file, BASE_DIR, out_root, "x", username)
    ledger_ids, _ = load_account_ledger(ledger_path) if (args.use_ledger and not args.force) else (set(), set())
    ledger_d_skip = 0
    ledger_y_skip = 0
    if args.use_ledger and not args.force and ledger_ids:
        kept_d = []
        for t in direct_tasks:
            if t["code"] in ledger_ids and find_existing_media(t["out_dir"], t["base_name"], t["mtype"]) is None:
                ledger_d_skip += 1
            else:
                kept_d.append(t)
        direct_tasks = kept_d

        kept_y = []
        for it in ytdlp_items:
            if it["code"] in ledger_ids and find_existing_ytdlp_video(it["out_dir"], it["code"]) is None:
                ledger_y_skip += 1
            else:
                kept_y.append(it)
        ytdlp_items = kept_y

    if args.dry_run:
        d_exist = (
            0
            if args.force
            else sum(
                1
                for t in direct_tasks
                if find_existing_media(t["out_dir"], t["base_name"], t["mtype"]) is not None
            )
        )
        d_pend = len(direct_tasks) - d_exist
        d_exist += ledger_d_skip
        y_exist = (
            0
            if args.force
            else sum(
                1
                for it in ytdlp_items
                if find_existing_ytdlp_video(it["out_dir"], it["code"]) is not None
            )
        )
        y_pend = len(ytdlp_items) - y_exist
        y_exist += ledger_y_skip
        print(
            msg["dry_run_summary"].format(dp=d_pend, de=d_exist, yp=y_pend, ys=y_exist),
            flush=True,
        )
        emit_hub_summary(
            {
                "dry_run": True,
                "downloaded": 0,
                "skipped": d_exist + y_exist,
                "failed": 0,
                "pending": d_pend + y_pend,
                "total": len(direct_tasks) + len(ytdlp_items) + ledger_d_skip + ledger_y_skip,
                "failed_codes": [],
                "error_tags": [],
            }
        )
        return

    out_root.mkdir(parents=True, exist_ok=True)
    existing_by_code: dict[str, set[str]] = {}
    media_exts = set(IMAGE_EXTS) | set(VIDEO_EXTS)
    code_re = re.compile(r"_(\d{6,})(?:_\d+)?$")
    for fpath in out_root.rglob("*"):
        if not fpath.is_file() or fpath.suffix.lower() not in media_exts:
            continue
        m_id = code_re.search(fpath.stem)
        if not m_id:
            continue
        rel_dir = fpath.parent.relative_to(out_root).as_posix()
        existing_by_code.setdefault(m_id.group(1), set()).add(rel_dir)

    d_ok = d_skip = d_err = 0
    d_skip += ledger_d_skip
    failed_items: list[str] = []
    failed_codes: list[str] = []
    error_tags: set[str] = set()
    cross_folder_notes: list[str] = []
    succeeded_codes: set[str] = set()

    if direct_tasks:
        print(msg["cdn_start"].format(w=args.workers), flush=True)
        with ThreadPoolExecutor(max_workers=max(1, min(16, args.workers))) as ex:
            futures = [ex.submit(download_one_media, t) for t in direct_tasks]
            for fut in as_completed(futures):
                status, res_obj, err_msg, code, _ = fut.result()
                if status == "ok":
                    d_ok += 1
                    succeeded_codes.add(code)
                    print(msg["cdn_ok"].format(name=res_obj.name), flush=True)
                    cur_rel_dir = res_obj.parent.relative_to(out_root).as_posix()
                    other_dirs = sorted(d for d in existing_by_code.get(code, set()) if d != cur_rel_dir)
                    if other_dirs:
                        rel_file = res_obj.relative_to(out_root).as_posix()
                        cross_folder_notes.append(f"{rel_file}  <--  {', '.join(other_dirs)}")
                elif status == "skip":
                    d_skip += 1
                    succeeded_codes.add(code)
                else:
                    d_err += 1
                    em = (err_msg or "").lower()
                    hint_suffix = msg["err_403_hint"] if ("403" in em or "410" in em) else ""
                    failed_items.append(f"{res_obj} -> {err_msg}{hint_suffix}")
                    if code not in failed_codes:
                        failed_codes.append(code)
                    if "403" in em or "410" in em:
                        error_tags.add("url_expired")
                    elif "429" in em:
                        error_tags.add("rate_limit_429")
                    else:
                        error_tags.add("network_error")
                    print(msg["cdn_err"].format(name=res_obj, msg=err_msg), flush=True)

    y_ok = y_skip = y_err = 0
    y_skip += ledger_y_skip
    if ytdlp_items:
        y_ok, y_skip_sub, y_err, y_fail_codes, y_tags = run_ytdlp_fallback(ytdlp_items, args, msg)
        y_skip += y_skip_sub
        y_fail_set = set(y_fail_codes)
        for it in ytdlp_items:
            if it["code"] not in y_fail_set:
                succeeded_codes.add(it["code"])
        for c in y_fail_codes:
            if c not in failed_codes:
                failed_codes.append(c)
        error_tags.update(y_tags)

    if succeeded_codes:
        record_account_ledger(ledger_path, "x", username, succeeded_codes)
        sync_smart_ledger_copy(ledger_path, out_root, "x", username, manifest_path)

    # Rich text archiving (Articles + Timeline)
    article_dirs: dict[str, Path] = {}
    if args.export_mode in ("markdown", "html") and selected_posts:
        write_html = args.export_mode == "html"
        for ap in article_posts:
            art_dir, written = export_article_bundle(ap, out_root, username, write_html)
            article_dirs[get_post_id(ap)] = art_dir
            print(
                msg["article_saved"].format(folder=art_dir.name, files=", ".join(written)),
                flush=True,
            )

        tl_written = export_timeline_bundle(
            username=username,
            posts=selected_posts,
            out_root=out_root,
            split_folders=args.split_folders,
            write_html=write_html,
            article_dirs=article_dirs,
        )
        print(
            msg["timeline_saved"].format(files=", ".join(tl_written), n=len(selected_posts)),
            flush=True,
        )

    if cross_folder_notes:
        print(msg["cross_folder_header"].format(n=len(cross_folder_notes)), flush=True)
        for note in cross_folder_notes[:20]:
            print(f"  - {note}", flush=True)
        if len(cross_folder_notes) > 20:
            print(msg["cross_folder_more"].format(n=len(cross_folder_notes) - 20), flush=True)

    if failed_items:
        print(msg["failed_header"], flush=True)
        for fi in failed_items[:20]:
            print(f"  - {fi}", flush=True)
        if len(failed_items) > 20:
            print(msg["failed_more"].format(n=len(failed_items) - 20), flush=True)

    tot_ok = d_ok + y_ok
    tot_skip = d_skip + y_skip
    tot_err = d_err + y_err
    cf_text = msg["cross_folder_hint"].format(n=len(cross_folder_notes)) if cross_folder_notes else ""
    print(
        msg["summary"].format(ok=tot_ok, skip=tot_skip, err=tot_err, arts=len(article_dirs), cf=cf_text),
        flush=True,
    )

    emit_hub_summary(
        {
            "dry_run": False,
            "downloaded": tot_ok,
            "skipped": tot_skip,
            "failed": tot_err,
            "remaining": 0,
            "total": tot_ok + tot_skip + tot_err,
            "articles_archived": len(article_dirs),
            "cross_folder_copies": len(cross_folder_notes),
            "failed_codes": failed_codes,
            "error_tags": sorted(error_tags),
        }
    )


if __name__ == "__main__":
    main()
