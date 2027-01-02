#!/usr/bin/env python3
r"""Unified local downloader for Pinterest manifests (schema v3).

Zero external Python dependencies (Python 3.10+ stdlib only; optional yt-dlp fallback
for rare HLS-only video pins).

Features:
- Default unified output folder: downloader/Pinterest/<username>/ (override via --out-dir)
- Board subfolder organization (--split-folders -> <out_root>/<Board Name>/ or unsorted/)
- Original high-resolution image downloads with smart CDN fallback (originals -> ext swap -> thumbnail)
- Direct MP4 video pins + optional yt-dlp fallback for HLS (.m3u8) video pins
- Optional pins.md metadata index (--save-metadata) with titles, descriptions, board names,
  Pinterest URLs, original source links, and clickable local file links
- Disk-truth deduplication (delete any local file & re-run to restore cleanly)
- --dry-run, --force, --only-codes, --workers, EN/ZH bilingual CLI, [HUB_SUMMARY] JSON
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
IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif")
VIDEO_EXTS = (".mp4", ".mov", ".webm", ".mkv")
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/130.0.0.0 Safari/537.36"
    ),
    "Referer": "https://www.pinterest.com/",
}

I18N = {
    "zh": {
        "desc": "Pinterest 本地下载引擎（支持画板分目录、originals 原图下载、视频 Pin 与 pins.md 元数据索引）",
        "arg_manifest": "manifest.json 路径",
        "arg_split": "按画板名称自动分建子文件夹（无画板信息归入 unsorted/）",
        "arg_save_meta": "生成 pins.md 元数据索引（含标题、描述、画板、来源外链与本地文件链接）",
        "arg_workers": "并发下载数（默认 6）",
        "arg_dry_run": "仅预览待下载与跳过统计，不写入文件",
        "arg_force": "忽略本地已有文件，强制重新下载",
        "arg_only_codes": "仅处理指定 Pin ID（逗号分隔，用于重试失败项）",
        "arg_out_dir": "自定义输出目录（默认 downloader/Pinterest/<username>）",
        "arg_lang": "输出语言（zh / en）",
        "file_not_found": "找不到清单文件: {path}",
        "target_account": "目标账号: [Pin] @{username} -> {out_root}",
        "overview": "选中 Pin: {pins} | 直链文件: {direct} | HLS 回退: {hls} | 按画板分目录: {split}",
        "dry_run_summary": "\n[Dry Run] 直链待下 {dp} / 本地已有 {de} | HLS待下 {hp} / 已有 {hs}",
        "cdn_start": "\n[媒体下载] 开始并发下载（并发 {w}）...",
        "cdn_ok": "[下载] {name}",
        "cdn_err": "[失败] {name} -> {msg}",
        "hls_header": "\n[HLS 视频队列] 候选 {total} 条 | 本地已有 {skip} | 待下 {pend}",
        "err_no_ytdlp": "[错误] 未检测到 yt-dlp，无法下载 HLS 视频。请先执行: pip install -U yt-dlp",
        "hls_item": "\n[{i}/{total}] yt-dlp: {code}",
        "hls_ok": "[视频完成] {code} ({files})",
        "hls_429": "\n[熔断] 检测到 429 限流（{code}），已停止队列。",
        "hls_fail": "[失败] yt-dlp {code}（退出码 {rc}）",
        "meta_saved": "[元数据索引] 已写入 {path}（共 {n} 条 Pin）",
        "failed_header": "\n失败清单：",
        "failed_more": "  ... 以及另外 {n} 条",
        "summary": "\n全部汇总 | 新下载 {ok} / 本地已有跳过 {skip} / 失败 {err}",
    },
    "en": {
        "desc": "Pinterest local downloader (board subfolders, originals HD images, video pins & pins.md index)",
        "arg_manifest": "Path to manifest.json",
        "arg_split": "Sort downloads into subfolders by board name (fallback: unsorted/)",
        "arg_save_meta": "Write pins.md metadata index (titles, descriptions, boards, source links & local links)",
        "arg_workers": "Concurrent download threads (default: 6)",
        "arg_dry_run": "Preview pending/skipped counts without writing files",
        "arg_force": "Re-download even if files already exist on disk",
        "arg_only_codes": "Only process specific Pin IDs (comma-separated, for retry)",
        "arg_out_dir": "Optional custom output directory (default: downloader/Pinterest/<username>)",
        "arg_lang": "Output language (zh / en)",
        "file_not_found": "Manifest file not found: {path}",
        "target_account": "Target account: [Pin] @{username} -> {out_root}",
        "overview": "Selected pins: {pins} | Direct media: {direct} | HLS fallback: {hls} | Split by board: {split}",
        "dry_run_summary": "\n[Dry Run] Direct media: pending {dp} / on disk {de} | HLS: pending {hp} / on disk {hs}",
        "cdn_start": "\n[Media Download] Downloading concurrently (workers={w})...",
        "cdn_ok": "[OK] {name}",
        "cdn_err": "[ERR] {name} -> {msg}",
        "hls_header": "\n[HLS Video Queue] Candidates: {total} | On disk: {skip} | Pending: {pend}",
        "err_no_ytdlp": "[Error] yt-dlp not found (required for HLS video pins). Install with: pip install -U yt-dlp",
        "hls_item": "\n[{i}/{total}] yt-dlp: {code}",
        "hls_ok": "[Video OK] {code} ({files})",
        "hls_429": "\n[Circuit Breaker] HTTP 429 rate-limit detected ({code}). Queue stopped.",
        "hls_fail": "[Failed] yt-dlp {code} (exit code {rc})",
        "meta_saved": "[Metadata Index] Wrote {path} ({n} pins)",
        "failed_header": "\nFailed items:",
        "failed_more": "  ... and {n} more",
        "summary": "\nSummary | Downloaded {ok} / Skipped (on disk) {skip} / Failed {err}",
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


def sanitize_username(name: str, fallback: str = "pinterest_user") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (name or "").strip())
    return cleaned.strip(".") or fallback


def sanitize_folder_name(name: str, fallback: str = "unsorted", max_len: int = 72) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", (name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._")
    return cleaned[:max_len].strip(" ._") or fallback


def format_date_prefix(ts, fallback_id: str) -> str:
    if isinstance(ts, (int, float)) and ts > 0:
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d")
    return "pin"


def format_human_date(ts) -> str:
    if isinstance(ts, (int, float)) and ts > 0:
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    return "No date"


def get_pin_id(post: dict) -> str:
    return str(post.get("shortcode") or post.get("id") or "").strip()


def get_pin_board_path(post: dict) -> list[str]:
    """Return nested folder hierarchy segments (e.g. [Board, Section]) for a Pin."""
    bp = post.get("board_path")
    if isinstance(bp, list):
        segs = [str(s or "").strip() for s in bp if str(s or "").strip()]
        if segs:
            return segs
    bname = str(
        post.get("board_name")
        or post.get("collection_name")
        or (post.get("collections")[0] if isinstance(post.get("collections"), list) and post.get("collections") else "")
        or ""
    ).strip()
    sname = str(post.get("section_name") or "").strip()
    if bname and sname:
        return [bname, sname]
    return [bname] if bname else []


def get_pin_board(post: dict) -> str:
    segs = get_pin_board_path(post)
    return " / ".join(segs)


def get_pin_url(post: dict) -> str:
    if post.get("url") and str(post["url"]).startswith(("http://", "https://")):
        return str(post["url"])
    pid = get_pin_id(post)
    return f"https://www.pinterest.com/pin/{pid}/"


def guess_ext(url: str, media_type: str) -> str:
    path = urllib.parse.urlsplit(url).path.lower()
    for ext in (*IMAGE_EXTS, *VIDEO_EXTS):
        if path.endswith(ext):
            return ".jpg" if ext == ".jpeg" else ext
    return ".mp4" if media_type == "video" else ".jpg"


def existing_file_for_stem(directory: Path, stem: str, media_type: str) -> Path | None:
    if not directory.is_dir():
        return None
    exts = VIDEO_EXTS if media_type == "video" else IMAGE_EXTS
    for ext in exts:
        cand = directory / f"{stem}{ext}"
        if cand.is_file() and cand.stat().st_size > 0:
            return cand
    return None


def build_candidate_urls(item: dict) -> list[str]:
    """Build ordered fallback URLs for a Pinterest media item.

    If a regex-upgraded `i.pinimg.com/originals/...jpg` 403/404s because the true original
    was `.png` or `.webp`, try swapping the extension before falling back to `thumbnail_url`.
    """
    urls: list[str] = []
    primary = str(item.get("url") or "").strip()
    if primary:
        urls.append(primary)
        m = re.match(r"^(https?://i\.pinimg\.com/originals/.+)\.(jpg|jpeg|png|webp)$", primary, re.I)
        if m:
            base, ext = m.group(1), m.group(2).lower()
            for alt_ext in ("png", "jpg", "webp"):
                if alt_ext != ext and not (ext == "jpeg" and alt_ext == "jpg"):
                    urls.append(f"{base}.{alt_ext}")

    variants = item.get("variants")
    if isinstance(variants, list):
        for v in variants:
            u = str(v.get("url") or "").strip() if isinstance(v, dict) else ""
            if u and u not in urls:
                urls.append(u)

    thumb = str(item.get("thumbnail_url") or "").strip()
    if thumb and thumb not in urls and item.get("type") != "video":
        urls.append(thumb)
    return urls


def build_tasks(
    manifest_path: Path,
    split_folders: bool,
    only_codes: set[str] | None = None,
    out_dir: Path | None = None,
):
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    username = sanitize_username(str(data.get("username") or "pinterest_user"))
    out_root = out_dir if out_dir is not None else (BASE_DIR / "Pinterest" / username)

    direct_tasks: list[dict] = []
    hls_tasks: list[dict] = []
    selected_posts: list[dict] = []

    for post in data.get("posts", []):
        if post.get("selected") is False:
            continue
        pid = get_pin_id(post)
        if not pid:
            continue
        if only_codes and pid not in only_codes:
            continue

        board_path_segs = get_pin_board_path(post)
        board_name = " / ".join(board_path_segs)
        if split_folders:
            if board_path_segs:
                dest_dir = out_root.joinpath(*(sanitize_folder_name(seg, fallback="unsorted") for seg in board_path_segs))
            else:
                dest_dir = out_root / "unsorted"
        else:
            dest_dir = out_root
        prefix = format_date_prefix(post.get("taken_at"), pid)
        media = post.get("media") or []
        picked_media = [
            (idx, item)
            for idx, item in enumerate(media, 1)
            if isinstance(item, dict) and item.get("selected") is not False
        ]
        if not picked_media:
            continue

        post_file_stems: list[tuple[Path, str, str]] = []
        total_m = len(media)

        for idx, item in picked_media:
            mtype = str(item.get("type") or "image").lower()
            stem = f"{prefix}_{pid}_{idx:02d}" if total_m > 1 else f"{prefix}_{pid}"
            post_file_stems.append((dest_dir, stem, mtype))

            if item.get("missing_url") or item.get("hls_url"):
                hls_url = str(item.get("hls_url") or "").strip()
                hls_tasks.append(
                    {
                        "code": pid,
                        "url": hls_url or get_pin_url(post),
                        "dest_dir": dest_dir,
                        "stem": stem,
                        "taken_at": post.get("taken_at"),
                    }
                )
                continue

            cand_urls = build_candidate_urls(item)
            if not cand_urls:
                continue
            ext = guess_ext(cand_urls[0], mtype)
            direct_tasks.append(
                {
                    "code": pid,
                    "urls": cand_urls,
                    "type": mtype,
                    "dest_dir": dest_dir,
                    "stem": stem,
                    "ext": ext,
                    "taken_at": post.get("taken_at"),
                }
            )

        selected_posts.append(
            {
                "post": post,
                "id": pid,
                "board": board_name,
                "file_stems": post_file_stems,
            }
        )

    return username, out_root, direct_tasks, hls_tasks, selected_posts


def _parse_retry_after(hdr_val: str | None) -> float | None:
    if not hdr_val:
        return None
    s = hdr_val.strip()
    if s.isdigit():
        return max(1.0, min(60.0, float(int(s))))
    try:
        dt = email.utils.parsedate_to_datetime(s)
        delta = (dt - datetime.now(timezone.utc)).total_seconds()
        return max(1.0, min(60.0, delta))
    except Exception:
        return None


def download_direct_task(task: dict, force: bool, retries: int = 3) -> dict:
    dest_dir: Path = task["dest_dir"]
    stem: str = task["stem"]
    mtype: str = task["type"]

    if not force:
        existing = existing_file_for_stem(dest_dir, stem, mtype)
        if existing is not None:
            apply_post_mtime(existing, task.get("taken_at"))
            return {"status": "skip", "name": existing.name, "code": task["code"], "error_tag": None}

    dest_dir.mkdir(parents=True, exist_ok=True)
    last_err = "Unknown error"
    last_tag = "network"

    for url in task["urls"]:
        ext = guess_ext(url, mtype)
        dest = dest_dir / f"{stem}{ext}"
        tmp = dest.with_suffix(dest.suffix + ".part")

        for attempt in range(1, retries + 1):
            try:
                req = urllib.request.Request(url, headers=HEADERS)
                with urllib.request.urlopen(req, timeout=30) as resp:
                    ctype = (resp.headers.get("Content-Type") or "").lower()
                    if mtype == "image" and "png" in ctype:
                        ext = ".png"
                    elif mtype == "image" and "webp" in ctype:
                        ext = ".webp"
                    elif mtype == "image" and "gif" in ctype:
                        ext = ".gif"
                    elif mtype == "video" and "mp4" in ctype:
                        ext = ".mp4"
                    final_dest = dest_dir / f"{stem}{ext}"
                    tmp = final_dest.with_suffix(final_dest.suffix + ".part")
                    with open(tmp, "wb") as f:
                        shutil.copyfileobj(resp, f)
                if tmp.stat().st_size == 0:
                    raise RuntimeError("Empty response body")
                os.replace(tmp, final_dest)
                apply_post_mtime(final_dest, task.get("taken_at"))
                return {
                    "status": "ok",
                    "name": final_dest.name,
                    "code": task["code"],
                    "error_tag": None,
                }
            except urllib.error.HTTPError as e:
                if tmp.exists():
                    try:
                        tmp.unlink()
                    except OSError:
                        pass
                last_err = f"HTTP {e.code}"
                if e.code == 429:
                    last_tag = "rate_limit_429"
                    if attempt < retries:
                        wait = _parse_retry_after(e.headers.get("Retry-After")) or (2.0 * attempt + random.uniform(0.3, 1.0))
                        time.sleep(wait)
                        continue
                    break
                if e.code in (403, 404, 410):
                    last_tag = "url_expired"
                    # Try next candidate URL (e.g. .png/.webp swap or thumbnail fallback)
                    break
                if e.code >= 500 and attempt < retries:
                    time.sleep(1.2 * attempt)
                    continue
                break
            except Exception as e:
                if tmp.exists():
                    try:
                        tmp.unlink()
                    except OSError:
                        pass
                last_err = str(e)
                last_tag = "network"
                if attempt < retries:
                    time.sleep(1.2 * attempt)
                    continue
                break

    return {
        "status": "err",
        "name": f"{stem}{task['ext']}",
        "code": task["code"],
        "msg": last_err,
        "error_tag": last_tag,
    }


def run_hls_queue(hls_tasks: list[dict], force: bool, tr: dict) -> tuple[int, int, int, list[tuple[str, str]], set[str]]:
    if not hls_tasks:
        return 0, 0, 0, [], set()

    pending = []
    skipped = 0
    for t in hls_tasks:
        existing_hls = None if force else existing_file_for_stem(t["dest_dir"], t["stem"], "video")
        if existing_hls is not None:
            apply_post_mtime(existing_hls, t.get("taken_at"))
            skipped += 1
        else:
            pending.append(t)

    print(tr["hls_header"].format(total=len(hls_tasks), skip=skipped, pend=len(pending)), flush=True)
    if not pending:
        return 0, skipped, 0, [], set()

    ytdlp_bin = shutil.which("yt-dlp")
    if not ytdlp_bin:
        print(tr["err_no_ytdlp"], flush=True)
        errs = [(t["code"], "yt-dlp not installed") for t in pending]
        return 0, skipped, len(pending), errs, {"no_ytdlp"}

    ok = 0
    failed = 0
    errors: list[tuple[str, str]] = []
    tags: set[str] = set()

    for idx, t in enumerate(pending, 1):
        print(tr["hls_item"].format(i=idx, total=len(pending), code=t["code"]), flush=True)
        t["dest_dir"].mkdir(parents=True, exist_ok=True)
        out_tpl = str(t["dest_dir"] / f"{t['stem']}.%(ext)s")
        cmd = [
            ytdlp_bin,
            "--no-playlist",
            "--no-overwrites" if not force else "--force-overwrites",
            "-o",
            out_tpl,
            t["url"],
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        combined = (res.stdout or "") + "\n" + (res.stderr or "")
        if res.returncode == 0:
            found = existing_file_for_stem(t["dest_dir"], t["stem"], "video")
            apply_post_mtime(found, t.get("taken_at"))
            ok += 1
            print(tr["hls_ok"].format(code=t["code"], files=found.name if found else t["stem"]), flush=True)
        else:
            failed += 1
            if "429" in combined or "Too Many Requests" in combined:
                tags.add("rate_limit_429")
                errors.append((t["code"], "HTTP 429"))
                print(tr["hls_429"].format(code=t["code"]), flush=True)
                for rem in pending[idx:]:
                    errors.append((rem["code"], "skipped after 429"))
                    failed += 1
                break
            if "ffmpeg" in combined.lower():
                tags.add("ffmpeg_error")
            errors.append((t["code"], f"yt-dlp rc={res.returncode}"))
            print(tr["hls_fail"].format(code=t["code"], rc=res.returncode), flush=True)
        if idx < len(pending):
            time.sleep(random.uniform(1.0, 2.2))

    return ok, skipped, failed, errors, tags


def write_pins_markdown(out_root: Path, username: str, selected_posts: list[dict], lang: str = "zh") -> Path:
    out_root.mkdir(parents=True, exist_ok=True)
    md_path = out_root / "pins.md"
    idx_path = out_root / ".mmh_archive_index.json"

    # Incrementally merge previous runs in the same folder so pins.md never loses earlier batches.
    merged_by_id: dict[str, dict] = {}
    if idx_path.is_file():
        try:
            old_idx = json.loads(idx_path.read_text(encoding="utf-8"))
            for old_ent in old_idx.get("entries") or []:
                if isinstance(old_ent, dict) and old_ent.get("id") and isinstance(old_ent.get("post"), dict):
                    merged_by_id[str(old_ent["id"])] = old_ent
        except Exception:
            pass

    for entry in selected_posts:
        pid = str(entry["id"])
        rels: list[str] = []
        for dest_dir, stem, mtype in entry["file_stems"]:
            found = existing_file_for_stem(dest_dir, stem, mtype)
            if found is not None:
                rels.append(found.relative_to(out_root).as_posix())
        prev_rels = merged_by_id.get(pid, {}).get("file_rels") or []
        merged_rels = list(dict.fromkeys([r for r in prev_rels if (out_root / r).is_file()] + rels))
        merged_by_id[pid] = {
            "id": pid,
            "board": entry["board"],
            "post": entry["post"],
            "file_rels": merged_rels,
        }

    all_entries = list(merged_by_id.values())
    try:
        idx_path.write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "platform": "pinterest",
                    "username": username,
                    "entries": all_entries,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
    except Exception:
        pass

    lines = [
        f"# Pinterest Archive — @{username}",
        "",
        f"Exported: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')} · Total Pins: {len(all_entries)}",
        "",
    ]
    gallery_items: list[dict] = []

    for entry in all_entries:
        post = entry["post"]
        pid = entry["id"]
        title = str(post.get("title") or "").strip()
        desc = str(post.get("text") or post.get("caption") or "").strip()
        board = entry.get("board") or ""
        pin_url = get_pin_url(post)
        src_url = str(post.get("source_url") or "").strip()
        owner = str(post.get("original_author") or post.get("owner_username") or "").strip()
        date_str = format_human_date(post.get("taken_at"))

        heading = f"## {title} (`{pid}`)" if title else f"## Pin `{pid}`"
        lines.append(heading)
        meta_parts = [f"- **Date**: {date_str}"]
        if board:
            meta_parts.append(f"**Board**: {board}")
        if owner:
            meta_parts.append(f"**Pinner**: @{owner}")
        lines.append(" · ".join(meta_parts))
        lines.append(f"- **Pinterest**: [{pin_url}]({pin_url})")
        if src_url:
            lines.append(f"- **Source**: [{src_url}]({src_url})")

        local_links: list[str] = []
        gal_files: list[dict] = []
        for rel in entry.get("file_rels") or []:
            fpath = out_root / rel
            if fpath.is_file():
                encoded = urllib.parse.quote(rel, safe="/")
                local_links.append(f"[{fpath.name}](./{encoded})")
                is_vid = fpath.suffix.lower() in VIDEO_EXTS
                gal_files.append({"rel": rel, "type": "video" if is_vid else "image"})
        if local_links:
            lines.append(f"- **Files**: {', '.join(local_links)}")
        if gal_files:
            raw_ts = post.get("taken_at")
            gallery_items.append({
                "id": pid,
                "author": f"@{owner}" if owner else "",
                "group": board or "unsorted",
                "taken_at": raw_ts if isinstance(raw_ts, (int, float)) else 0,
                "title": title or (desc.splitlines()[0][:80] if desc else f"Pin {pid}"),
                "text": desc,
                "url": pin_url,
                "files": gal_files,
            })

        if desc and desc != title:
            lines.append("")
            lines.append(desc)
        lines.append("")

    md_path.write_text("\n".join(lines), encoding="utf-8")
    (out_root / "gallery.html").write_text(
        render_media_gallery_html(platform="pinterest", account=username, items=gallery_items, lang=lang),
        encoding="utf-8",
    )
    return md_path


def emit_hub_summary(payload: dict) -> None:
    print("[HUB_SUMMARY] " + json.dumps(payload, ensure_ascii=False), flush=True)


def main(argv=None) -> int:
    raw_argv = sys.argv[1:] if argv is None else list(argv)
    lang = peek_lang(raw_argv)
    tr = I18N[lang]

    ap = argparse.ArgumentParser(description=tr["desc"])
    ap.add_argument("manifest", help=tr["arg_manifest"])
    ap.add_argument("--split-folders", action="store_true", help=tr["arg_split"])
    ap.add_argument("--save-metadata", action="store_true", help=tr["arg_save_meta"])
    ap.add_argument("--workers", type=int, default=6, help=tr["arg_workers"])
    ap.add_argument("--dry-run", action="store_true", help=tr["arg_dry_run"])
    ap.add_argument("--force", action="store_true", help=tr["arg_force"])
    ap.add_argument("--only-codes", default="", help=tr["arg_only_codes"])
    ap.add_argument("--out-dir", default="", help=tr["arg_out_dir"])
    ap.add_argument("--use-ledger", action="store_true", help="Skip IDs already in archive ledger JSON")
    ap.add_argument("--ledger-file", default="", help="Optional custom archive ledger JSON file")
    ap.add_argument("--lang", choices=("zh", "en"), default=lang, help=tr["arg_lang"])
    args = ap.parse_args(raw_argv)

    tr = I18N[args.lang]
    manifest_path = Path(args.manifest).expanduser().resolve()
    if not manifest_path.is_file():
        print(tr["file_not_found"].format(path=manifest_path), file=sys.stderr)
        return 1

    only_codes = {c.strip() for c in args.only_codes.split(",") if c.strip()} or None
    custom_out = Path(args.out_dir).expanduser().resolve() if args.out_dir else None

    username, out_root, direct_tasks, hls_tasks, selected_posts = build_tasks(
        manifest_path,
        split_folders=args.split_folders,
        only_codes=only_codes,
        out_dir=custom_out,
    )

    print(tr["target_account"].format(username=username, out_root=out_root), flush=True)
    print(
        tr["overview"].format(
            pins=len(selected_posts),
            direct=len(direct_tasks),
            hls=len(hls_tasks),
            split="ON" if args.split_folders else "OFF",
        ),
        flush=True,
    )

    ledger_path = resolve_ledger_file(args.ledger_file, BASE_DIR, out_root, "pinterest", username)
    ledger_ids, _ = load_account_ledger(ledger_path) if (args.use_ledger and not args.force) else (set(), set())
    ledger_d_skip = 0
    ledger_h_skip = 0
    if args.use_ledger and not args.force and ledger_ids:
        kept_d = []
        for t in direct_tasks:
            if t["code"] in ledger_ids and existing_file_for_stem(t["dest_dir"], t["stem"], t["type"]) is None:
                ledger_d_skip += 1
            else:
                kept_d.append(t)
        direct_tasks = kept_d

        kept_h = []
        for t in hls_tasks:
            if t["code"] in ledger_ids and existing_file_for_stem(t["dest_dir"], t["stem"], "video") is None:
                ledger_h_skip += 1
            else:
                kept_h.append(t)
        hls_tasks = kept_h

    if args.dry_run:
        dp = sum(
            1
            for t in direct_tasks
            if args.force or existing_file_for_stem(t["dest_dir"], t["stem"], t["type"]) is None
        )
        de = len(direct_tasks) - dp + ledger_d_skip
        hp = sum(
            1
            for t in hls_tasks
            if args.force or existing_file_for_stem(t["dest_dir"], t["stem"], "video") is None
        )
        hs = len(hls_tasks) - hp + ledger_h_skip
        print(tr["dry_run_summary"].format(dp=dp, de=de, hp=hp, hs=hs), flush=True)
        emit_hub_summary(
            {
                "dry_run": True,
                "downloaded": 0,
                "skipped": de + hs,
                "failed": 0,
                "remaining": 0,
                "pending": dp + hp,
                "total": len(direct_tasks) + len(hls_tasks) + ledger_d_skip + ledger_h_skip,
                "failed_codes": [],
                "error_tags": [],
            }
        )
        return 0

    ok_cnt = 0
    skip_cnt = ledger_d_skip + ledger_h_skip
    err_cnt = 0
    failed_items: list[tuple[str, str]] = []
    error_tags: set[str] = set()
    succeeded_codes: set[str] = set()

    if direct_tasks:
        workers = max(1, min(16, args.workers))
        print(tr["cdn_start"].format(w=workers), flush=True)
        with ThreadPoolExecutor(max_workers=workers) as ex:
            futs = [ex.submit(download_direct_task, t, args.force) for t in direct_tasks]
            for fut in as_completed(futs):
                res = fut.result()
                if res["status"] == "ok":
                    ok_cnt += 1
                    succeeded_codes.add(res["code"])
                    print(tr["cdn_ok"].format(name=res["name"]), flush=True)
                elif res["status"] == "skip":
                    skip_cnt += 1
                    succeeded_codes.add(res["code"])
                else:
                    err_cnt += 1
                    failed_items.append((res["code"], res.get("msg") or "error"))
                    if res.get("error_tag"):
                        error_tags.add(res["error_tag"])
                    print(tr["cdn_err"].format(name=res["name"], msg=res.get("msg", "")), flush=True)

    if hls_tasks:
        h_ok, h_skip, h_err, h_errors, h_tags = run_hls_queue(hls_tasks, args.force, tr)
        ok_cnt += h_ok
        skip_cnt += h_skip
        err_cnt += h_err
        h_fail_set = {c for c, _ in h_errors}
        for t in hls_tasks:
            if t["code"] not in h_fail_set:
                succeeded_codes.add(t["code"])
        failed_items.extend(h_errors)
        error_tags.update(h_tags)

    if succeeded_codes:
        record_account_ledger(ledger_path, "pinterest", username, succeeded_codes)
        sync_smart_ledger_copy(ledger_path, out_root, "pinterest", username, manifest_path)

    if args.save_metadata and selected_posts:
        md_path = write_pins_markdown(out_root, username, selected_posts, lang=args.lang)
        print(tr["meta_saved"].format(path=md_path, n=len(selected_posts)), flush=True)

    if failed_items:
        print(tr["failed_header"], flush=True)
        for code, msg in failed_items[:15]:
            print(f"  - {code}: {msg}", flush=True)
        if len(failed_items) > 15:
            print(tr["failed_more"].format(n=len(failed_items) - 15), flush=True)

    print(tr["summary"].format(ok=ok_cnt, skip=skip_cnt, err=err_cnt), flush=True)

    failed_codes = sorted({code for code, _ in failed_items if code})
    emit_hub_summary(
        {
            "dry_run": False,
            "downloaded": ok_cnt,
            "skipped": skip_cnt,
            "failed": err_cnt,
            "remaining": 0,
            "pending": 0,
            "total": len(direct_tasks) + len(hls_tasks),
            "failed_codes": failed_codes,
            "error_tags": sorted(error_tags),
        }
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
