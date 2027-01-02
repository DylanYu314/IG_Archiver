#!/usr/bin/env python3
r"""Unified local downloader & rich archiver for Pixiv manifests (schema v3).

Zero external Python dependencies (Python 3.10+ stdlib only; uses optional ffmpeg
to encode Ugoira ZIP frames into smooth MP4 or GIF with exact per-frame delays).

Features:
- Default unified output folder: downloader/Pixiv/<username>/ (override via --out-dir)
- Category subfolder sorting (--split-folders):
  * illustrations/   (static illustrations)
  * manga/           (manga works, multi-page)
  * ugoira/          (animated Ugoira -> MP4 by default, or GIF / raw ZIP)
  * novels/          (per-novel YYYY-MM-DD_<id>_<title>/ with novel.md, index.html & assets/)
  * Optional --group-by-tag for bookmarks (organizes by user's Pixiv bookmark tags)
- Mandatory `Referer: https://www.pixiv.net/` for `i.pximg.net` originals
- Pixiv novel markup renderer ([newpage], [chapter:...], [rb:base > ruby], [uploadedimage:...])
- Automatic `deleted_works.md` trace report for `is_masked: true` deleted/private bookmarks
  with Danbooru / Gelbooru / Wayback Machine / Google lookup links
- Optional `works.md` index (--save-metadata) with tags, bookmark tags & local relative links
- Disk-truth deduplication, --dry-run, --force, --only-codes, EN/ZH CLI, [HUB_SUMMARY]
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
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone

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
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif")
UGOIRA_EXTS = (".mp4", ".gif", ".zip")
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/130.0.0.0 Safari/537.36"
    ),
    "Referer": "https://www.pixiv.net/",
}

I18N = {
    "zh": {
        "desc": "Pixiv 本地归档下载引擎（支持插画/漫画原图、动图 Ugoira 转 MP4/GIF、小说离线 HTML 阅读页与删图溯源报告）",
        "arg_manifest": "manifest.json 路径",
        "arg_ugoira": "动图 Ugoira 导出格式（默认 mp4；无 ffmpeg 时自动保留 zip）",
        "arg_split": "按 illustrations / manga / ugoira / novels 分建子目录",
        "arg_group_tag": "收藏模式下按 Pixiv 收藏标签分建子目录",
        "arg_save_meta": "生成 works.md 元数据索引（含作品标签、收藏标签与本地链接）",
        "arg_workers": "并发下载数（默认 4）",
        "arg_dry_run": "仅预览待下载与跳过统计，不写入文件",
        "arg_force": "忽略本地已有文件，强制重新下载",
        "arg_only_codes": "仅处理指定作品 ID（逗号分隔，用于重试失败项）",
        "arg_out_dir": "自定义输出目录（默认 downloader/Pixiv/<username>）",
        "arg_lang": "输出语言（zh / en）",
        "file_not_found": "找不到清单文件: {path}",
        "target_account": "目标归档: [Pixiv] {username} -> {out_root}",
        "overview": "选中作品: {works}（插画/漫画文件 {imgs} · 动图 {ug} · 小说 {nov} · 已删/私密 {masked}）| 动图格式: {ufmt}",
        "dry_run_summary": "\n[Dry Run] 图片待下 {ip} / 已有 {ie} | 动图待下 {up} / 已有 {ue} | 小说待写 {np}",
        "cdn_start": "\n[图片下载] 开始并发下载原图（并发 {w}）...",
        "cdn_ok": "[下载] {name}",
        "cdn_err": "[失败] {name} -> {msg}",
        "ugoira_start": "\n[动图 Ugoira] 处理 {n} 个动图（目标格式: {fmt}）...",
        "ugoira_ok": "[动图完成] {name}",
        "ugoira_fallback_zip": "[提示] 未检测到 ffmpeg，动图已保留原始 ZIP + 帧率表: {name}",
        "ugoira_err": "[动图失败] {code} -> {msg}",
        "novel_ok": "[小说归档] {folder} ({files})",
        "meta_saved": "[元数据索引] 已写入 {path}（共 {n} 件作品）",
        "gallery_saved": "[离线画廊] 已写入 archive_meta.json & gallery.html（共 {n} 件作品，支持点击标签筛选）",
        "deleted_saved": "[删图溯源报告] 已写入 {path}（共 {n} 件已删/未公开作品）",
        "failed_header": "\n失败清单：",
        "failed_more": "  ... 以及另外 {n} 条",
        "summary": "\n全部汇总 | 新下载 {ok} / 本地已有跳过 {skip} / 失败 {err} | 小说归档 {nov} 篇",
    },
    "en": {
        "desc": "Pixiv local downloader & archiver (HD illust/manga, Ugoira->MP4/GIF, offline novel reader & deleted-work trace report)",
        "arg_manifest": "Path to manifest.json",
        "arg_ugoira": "Ugoira animation output format (default: mp4; falls back to zip if ffmpeg missing)",
        "arg_split": "Sort into illustrations / manga / ugoira / novels subfolders",
        "arg_group_tag": "Group bookmarks by Pixiv bookmark tag subfolders",
        "arg_save_meta": "Write works.md metadata index (tags, bookmark tags & local links)",
        "arg_workers": "Concurrent download threads (default: 4)",
        "arg_dry_run": "Preview pending/skipped counts without writing files",
        "arg_force": "Re-download even if files already exist on disk",
        "arg_only_codes": "Only process specific work IDs (comma-separated, for retry)",
        "arg_out_dir": "Optional custom output directory (default: downloader/Pixiv/<username>)",
        "arg_lang": "Output language (zh / en)",
        "file_not_found": "Manifest file not found: {path}",
        "target_account": "Target archive: [Pixiv] {username} -> {out_root}",
        "overview": "Selected works: {works} (Images {imgs} · Ugoira {ug} · Novels {nov} · Deleted/Masked {masked}) | Ugoira: {ufmt}",
        "dry_run_summary": "\n[Dry Run] Images: pending {ip} / on disk {ie} | Ugoira: pending {up} / on disk {ue} | Novels: {np}",
        "cdn_start": "\n[Image Download] Downloading originals concurrently (workers={w})...",
        "cdn_ok": "[OK] {name}",
        "cdn_err": "[ERR] {name} -> {msg}",
        "ugoira_start": "\n[Ugoira] Processing {n} animations (format={fmt})...",
        "ugoira_ok": "[Ugoira OK] {name}",
        "ugoira_fallback_zip": "[Note] ffmpeg not found; saved raw Ugoira ZIP + frames.json: {name}",
        "ugoira_err": "[Ugoira ERR] {code} -> {msg}",
        "novel_ok": "[Novel] {folder} ({files})",
        "meta_saved": "[Metadata Index] Wrote {path} ({n} works)",
        "gallery_saved": "[Offline Gallery] Wrote archive_meta.json & gallery.html ({n} works, interactive tag filtering)",
        "deleted_saved": "[Deleted Works Report] Wrote {path} ({n} deleted/private works)",
        "failed_header": "\nFailed items:",
        "failed_more": "  ... and {n} more",
        "summary": "\nSummary | Downloaded {ok} / Skipped (on disk) {skip} / Failed {err} | Novels archived: {nov}",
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


def sanitize_username(name: str, fallback: str = "pixiv_user") -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", (name or "").strip())
    cleaned = re.sub(r"\s+", "_", cleaned).strip(" ._")
    return cleaned[:64] or fallback


def sanitize_folder_name(name: str, fallback: str = "untitled", max_len: int = 64) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", (name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._")
    return cleaned[:max_len].strip(" ._") or fallback


def format_date_prefix(ts) -> str:
    if isinstance(ts, (int, float)) and ts > 0:
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d")
    return "no_date"


def format_human_date(ts) -> str:
    if isinstance(ts, (int, float)) and ts > 0:
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    return "No date"


def get_work_id(post: dict) -> str:
    return str(post.get("shortcode") or post.get("id") or "").strip()


def get_work_category(post: dict) -> str:
    if post.get("is_masked") or post.get("category") == "masked" or post.get("product_type") == "masked":
        return "masked"
    cat = str(post.get("category") or post.get("product_type") or "illust").lower()
    if cat in ("illust", "manga", "ugoira", "novel"):
        return cat
    if post.get("work_kind") == "novel":
        return "novel"
    return "illust"


def guess_image_ext(url: str) -> str:
    path = urllib.parse.urlsplit(url).path.lower()
    for ext in IMAGE_EXTS:
        if path.endswith(ext):
            return ".jpg" if ext == ".jpeg" else ext
    return ".jpg"


def existing_file_for_stems(directory: Path, stems: list[str], exts: tuple[str, ...]) -> Path | None:
    if not directory.is_dir():
        return None
    for st in stems:
        if not st:
            continue
        for ext in exts:
            cand = directory / f"{st}{ext}"
            if cand.is_file() and cand.stat().st_size > 0:
                return cand
    return None


def existing_file_for_stem(directory: Path, stem: str, exts: tuple[str, ...]) -> Path | None:
    return existing_file_for_stems(directory, [stem], exts)


def is_bookmarks_manifest(data: dict, username: str) -> bool:
    return str(data.get("archive_mode") or "").lower() == "bookmarks" or str(username).lower().startswith("bookmarks_")


def build_pixiv_work_prefix(post: dict, date_part: str, wid: str, is_bookmarks: bool) -> tuple[str, str]:
    legacy_prefix = f"{date_part}_{wid}"
    if not is_bookmarks:
        return legacy_prefix, legacy_prefix
    author_id = re.sub(r"\D+", "", str(post.get("author_id") or "").strip())
    raw_author = str(post.get("original_author") or post.get("owner_username") or "").strip()
    author_slug = sanitize_folder_name(raw_author, "", 32)
    parts = []
    if author_id:
        parts.append(author_id)
    if author_slug:
        parts.append(author_slug)
    parts.append(date_part)
    parts.append(wid)
    return "_".join(parts), legacy_prefix


def resolve_work_dir(out_root: Path, post: dict, split_folders: bool, group_by_tag: bool) -> Path:
    cat = get_work_category(post)
    cat_folder = {
        "illust": "illustrations",
        "manga": "manga",
        "ugoira": "ugoira",
        "novel": "novels",
    }.get(cat, "illustrations")

    if not split_folders:
        return out_root

    base = out_root
    if post.get("bookmark_private"):
        base = base / "private"
    if group_by_tag:
        btags = post.get("bookmark_tags") or post.get("collections") or []
        first_tag = str(btags[0]).strip() if isinstance(btags, list) and btags else str(post.get("collection_name") or "").strip()
        if first_tag:
            base = base / "tagged" / sanitize_folder_name(first_tag, "untagged")
    return base / cat_folder


def resolve_manga_folder(
    out_root: Path, post: dict, split_folders: bool, group_by_tag: bool, work_prefix: str
) -> Path:
    parent = resolve_work_dir(out_root, post, split_folders, group_by_tag)
    tslug = sanitize_folder_name(str(post.get("title") or ""), "", 36)
    folder_name = f"{work_prefix}_{tslug}" if tslug else work_prefix
    return parent / folder_name


def resolve_novel_folder(
    out_root: Path,
    post: dict,
    split_folders: bool,
    group_by_tag: bool,
    is_bookmarks: bool = False,
) -> Path:
    parent = resolve_work_dir(out_root, post, split_folders, group_by_tag)
    if not split_folders:
        parent = out_root / "novels"
    nid = str(post.get("novel_id") or get_work_id(post).replace("novel_", ""))
    dpart = format_date_prefix(post.get("taken_at"))
    work_prefix, _ = build_pixiv_work_prefix(post, dpart, nid, is_bookmarks)
    tslug = sanitize_folder_name(str(post.get("title") or "novel"), "novel", 44)
    return parent / f"{work_prefix}_{tslug}"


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


def download_binary(url: str, dest: Path, retries: int = 3) -> tuple[bool, str, str | None]:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    last_err = "Unknown error"
    last_tag = "network"

    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=35) as resp:
                with open(tmp, "wb") as f:
                    shutil.copyfileobj(resp, f)
            if tmp.stat().st_size == 0:
                raise RuntimeError("Empty response body")
            os.replace(tmp, dest)
            return True, dest.name, None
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
            elif e.code in (403, 404, 410):
                last_tag = "url_expired"
                break
            elif e.code >= 500 and attempt < retries:
                time.sleep(1.5 * attempt)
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
    return False, last_err, last_tag


def download_image_task(task: dict, force: bool) -> dict:
    dest_dir: Path = task["dest_dir"]
    stem: str = task["stem"]
    alt_stems: list[str] = list(task.get("alt_stems") or [])
    if not force:
        existing = existing_file_for_stems(dest_dir, [stem, *alt_stems], IMAGE_EXTS)
        if existing is not None:
            apply_post_mtime(existing, task.get("taken_at"))
            return {"status": "skip", "name": existing.name, "code": task["code"], "error_tag": None}

    ext = guess_image_ext(task["url"])
    dest = dest_dir / f"{stem}{ext}"
    ok, msg, tag = download_binary(task["url"], dest)
    if ok:
        apply_post_mtime(dest, task.get("taken_at"))
        return {"status": "ok", "name": dest.name, "code": task["code"], "error_tag": None}
    return {"status": "err", "name": dest.name, "code": task["code"], "msg": msg, "error_tag": tag}


def process_ugoira_task(task: dict, ugoira_format: str, force: bool, tr: dict) -> dict:
    dest_dir: Path = task["dest_dir"]
    stem: str = task["stem"]
    alt_stems: list[str] = list(task.get("alt_stems") or [])
    code: str = task["code"]
    frames: list[dict] = task.get("frames") or []

    ffmpeg_bin = shutil.which("ffmpeg")
    eff_fmt = ugoira_format if (ugoira_format == "zip" or ffmpeg_bin) else "zip"
    target_ext = f".{eff_fmt}"
    target_file = dest_dir / f"{stem}{target_ext}"

    if not force:
        existing = existing_file_for_stems(dest_dir, [stem, *alt_stems], (target_ext,))
        if existing is not None:
            apply_post_mtime(existing, task.get("taken_at"))
            return {"status": "skip", "name": existing.name, "code": code, "error_tag": None}

    dest_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="pixiv_ugoira_") as td:
        td_path = Path(td)
        zip_path = td_path / "ugoira.zip"
        ok, msg, tag = download_binary(task["url"], zip_path)
        if not ok:
            return {"status": "err", "name": target_file.name, "code": code, "msg": msg, "error_tag": tag}

        if eff_fmt == "zip":
            shutil.copy2(zip_path, target_file)
            apply_post_mtime(target_file, task.get("taken_at"))
            if frames:
                (dest_dir / f"{stem}_frames.json").write_text(
                    json.dumps(frames, ensure_ascii=False, indent=2), encoding="utf-8"
                )
            if ugoira_format != "zip" and not ffmpeg_bin:
                print(tr["ugoira_fallback_zip"].format(name=target_file.name), flush=True)
            return {"status": "ok", "name": target_file.name, "code": code, "error_tag": None}

        # Extract frames and build ffconcat script with exact delays
        frames_dir = td_path / "frames"
        frames_dir.mkdir()
        try:
            with zipfile.ZipFile(zip_path, "r") as zf:
                zf.extractall(frames_dir)
        except Exception as exc:
            return {"status": "err", "name": target_file.name, "code": code, "msg": f"Bad ZIP: {exc}", "error_tag": "network"}

        if not frames:
            extracted = sorted(p.name for p in frames_dir.iterdir() if p.is_file())
            frames = [{"file": fn, "delay": 100} for fn in extracted]

        valid_frames = [
            f for f in frames
            if isinstance(f, dict) and f.get("file") and (frames_dir / str(f["file"])).is_file()
        ]
        if not valid_frames:
            return {"status": "err", "name": target_file.name, "code": code, "msg": "No valid frames in ZIP", "error_tag": "ffmpeg_error"}

        concat_lines = ["ffconcat version 1.0"]
        for fr in valid_frames:
            fname = str(fr["file"]).replace("'", "'\\''")
            dur = max(0.01, float(fr.get("delay") or 100) / 1000.0)
            concat_lines.append(f"file 'frames/{fname}'")
            concat_lines.append(f"duration {dur:.4f}")
        # Repeat last frame as required by ffmpeg concat demuxer
        last_name = str(valid_frames[-1]["file"]).replace("'", "'\\''")
        concat_lines.append(f"file 'frames/{last_name}'")
        concat_file = td_path / "concat.txt"
        concat_file.write_text("\n".join(concat_lines) + "\n", encoding="utf-8")

        tmp_out = td_path / f"out{target_ext}"
        if eff_fmt == "mp4":
            cmd = [
                ffmpeg_bin,
                "-y",
                "-f", "concat",
                "-safe", "0",
                "-i", str(concat_file),
                "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                "-c:v", "libx264",
                "-pix_fmt", "yuv420p",
                "-movflags", "+faststart",
                "-fps_mode", "vfr",
                str(tmp_out),
            ]
        else:
            cmd = [
                ffmpeg_bin,
                "-y",
                "-f", "concat",
                "-safe", "0",
                "-i", str(concat_file),
                "-vf", "split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse",
                str(tmp_out),
            ]

        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if proc.returncode != 0 and eff_fmt == "mp4" and "-fps_mode" in cmd and "Unrecognized option" in (proc.stderr or ""):
            legacy_cmd = ["-vsync" if x == "-fps_mode" else x for x in cmd]
            proc = subprocess.run(legacy_cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if proc.returncode != 0 or not tmp_out.is_file() or tmp_out.stat().st_size == 0:
            err_tail = (proc.stderr or proc.stdout or "").strip().splitlines()
            short_err = err_tail[-1] if err_tail else f"ffmpeg rc={proc.returncode}"
            return {"status": "err", "name": target_file.name, "code": code, "msg": short_err, "error_tag": "ffmpeg_error"}

        # Copy to same-drive .part first so atomic os.replace works across C:\ -> D:\ drives (WinError 17)
        part_dest = target_file.with_suffix(target_file.suffix + ".part")
        try:
            shutil.copy2(tmp_out, part_dest)
            os.replace(part_dest, target_file)
            apply_post_mtime(target_file, task.get("taken_at"))
        finally:
            if part_dest.exists():
                try:
                    part_dest.unlink()
                except OSError:
                    pass
        return {"status": "ok", "name": target_file.name, "code": code, "error_tag": None}


def render_novel_markup_md(content: str, inline_map: dict[str, str]) -> str:
    out_lines: list[str] = []
    for raw_line in content.replace("\r\n", "\n").split("\n"):
        line = raw_line
        if line.strip() == "[newpage]":
            out_lines.append("\n---\n")
            continue
        m_ch = re.match(r"^\[chapter:(.+)\]$", line.strip())
        if m_ch:
            out_lines.append(f"\n## {m_ch.group(1).strip()}\n")
            continue
        line = re.sub(r"\[rb:([^>\]]+?)\s*>\s*([^\]]+?)\]", r"\1(\2)", line)
        line = re.sub(r"\[\[jumpuri:([^>\]]+?)\s*>\s*([^\]]+?)\]\]", r"[\1](\2)", line)
        line = re.sub(r"\[pixivimage:(\d+)\]", r"[Pixiv #\1](https://www.pixiv.net/artworks/\1)", line)

        def _repl_up(m):
            eid = m.group(1)
            rel = inline_map.get(eid)
            return f"![inline {eid}]({rel})" if rel else f"[uploadedimage:{eid}]"

        line = re.sub(r"\[uploadedimage:(\d+)\]", _repl_up, line)
        out_lines.append(line)
    return "\n".join(out_lines)


def render_novel_markup_html(content: str, inline_map: dict[str, str]) -> str:
    blocks: list[str] = []
    for raw_line in content.replace("\r\n", "\n").split("\n"):
        s = raw_line.strip()
        if not s:
            continue
        if s == "[newpage]":
            blocks.append('<hr class="page-break" />')
            continue
        m_ch = re.match(r"^\[chapter:(.+)\]$", s)
        if m_ch:
            blocks.append(f"<h2>{html.escape(m_ch.group(1).strip())}</h2>")
            continue
        m_up = re.match(r"^\[uploadedimage:(\d+)\]$", s)
        if m_up:
            rel = inline_map.get(m_up.group(1))
            if rel:
                blocks.append(f'<figure><img src="{html.escape(rel)}" alt="inline {m_up.group(1)}" /></figure>')
                continue
        escaped = html.escape(raw_line)
        escaped = re.sub(
            r"\[rb:([^&\]>]+?)\s*&gt;\s*([^\]]+?)\]",
            r"<ruby>\1<rt>\2</rt></ruby>",
            escaped,
        )
        escaped = re.sub(
            r"\[\[jumpuri:([^&\]>]+?)\s*&gt;\s*(https?://[^\]]+?)\]\]",
            r'<a href="\2" target="_blank" rel="noreferrer">\1</a>',
            escaped,
        )
        escaped = re.sub(
            r"\[pixivimage:(\d+)\]",
            r'<a href="https://www.pixiv.net/artworks/\1" target="_blank" rel="noreferrer">Pixiv #\1</a>',
            escaped,
        )
        blocks.append(f"<p>{escaped}</p>")
    return "\n".join(blocks)


def write_novel_archive(
    novel_dir: Path,
    post: dict,
    cover_rel: str | None,
    inline_map: dict[str, str],
) -> list[str]:
    novel_dir.mkdir(parents=True, exist_ok=True)
    title = str(post.get("title") or f"Novel {get_work_id(post)}").strip()
    author = str(post.get("original_author") or post.get("owner_username") or "").strip()
    url = str(post.get("url") or "")
    date_str = format_human_date(post.get("taken_at"))
    tags = [str(t) for t in (post.get("tags") or []) if t]
    btags = [str(t) for t in (post.get("bookmark_tags") or []) if t]
    desc = str(post.get("caption") or post.get("text") or "").strip()
    content = str(post.get("novel_content") or "").strip()
    series_title = str(post.get("series_title") or "").strip()

    # 1. novel.md
    md_lines = [f"# {title}", ""]
    if series_title:
        md_lines.append(f"- **Series**: {series_title}")
    if author:
        md_lines.append(f"- **Author**: {author}")
    md_lines.append(f"- **Date**: {date_str}")
    if url:
        md_lines.append(f"- **Pixiv**: [{url}]({url})")
    if tags:
        md_lines.append(f"- **Tags**: {', '.join(f'#{t}' for t in tags)}")
    if btags:
        md_lines.append(f"- **Bookmark Tags**: {', '.join(btags)}")
    md_lines.append("")
    if cover_rel:
        md_lines.append(f"![Cover]({cover_rel})")
        md_lines.append("")
    if desc:
        md_lines.append(f"> {desc}")
        md_lines.append("")
    if content:
        md_lines.append(render_novel_markup_md(content, inline_map))
        md_lines.append("")
    (novel_dir / "novel.md").write_text("\n".join(md_lines), encoding="utf-8")

    # 2. Offline self-contained index.html
    cover_html = f'<img class="cover" src="{html.escape(cover_rel)}" alt="cover" />' if cover_rel else ""
    tags_html = "".join(f'<span class="tag">#{html.escape(t)}</span>' for t in tags)
    btags_html = "".join(f'<span class="btag">📌 {html.escape(t)}</span>' for t in btags)
    body_html = render_novel_markup_html(content, inline_map) if content else f"<p>{html.escape(desc)}</p>"
    series_html = f'<div class="series">📚 {html.escape(series_title)}</div>' if series_title else ""

    html_doc = f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>{html.escape(title)} — Pixiv Novel Archive</title>
  <style>
    :root {{ --bg:#0f131a; --card:#171d27; --text:#e2e8f0; --muted:#94a3b8; --border:#263042; --accent:#38bdf8; }}
    body.light {{ --bg:#f8fafc; --card:#ffffff; --text:#1e293b; --muted:#64748b; --border:#e2e8f0; --accent:#0284c7; }}
    * {{ box-sizing:border-box; }}
    body {{ margin:0; background:var(--bg); color:var(--text); font:16px/1.85 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans SC",sans-serif; padding:24px 16px 64px; }}
    article {{ max-width:760px; margin:0 auto; background:var(--card); border:1px solid var(--border); border-radius:14px; padding:28px 32px; }}
    .top {{ display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:10px; }}
    h1 {{ margin:0; font-size:24px; line-height:1.35; }}
    button {{ background:transparent; color:var(--muted); border:1px solid var(--border); border-radius:8px; padding:5px 10px; cursor:pointer; }}
    .meta {{ color:var(--muted); font-size:13px; margin-bottom:12px; }}
    .series {{ font-size:13px; color:var(--accent); font-weight:600; margin-bottom:8px; }}
    .tags {{ display:flex; flex-wrap:wrap; gap:6px; margin-bottom:16px; }}
    .tag, .btag {{ font-size:12px; padding:2px 8px; border-radius:999px; border:1px solid var(--border); color:var(--muted); }}
    .btag {{ border-color:rgba(56,189,248,0.45); color:var(--accent); }}
    img.cover {{ display:block; max-width:100%; max-height:460px; width:auto; height:auto; margin:0 auto 20px; border-radius:10px; }}
    figure {{ margin:18px 0; text-align:center; }}
    figure img {{ max-width:100%; height:auto; border-radius:8px; }}
    .desc {{ padding:12px 14px; border-left:3px solid var(--accent); background:rgba(56,189,248,0.08); border-radius:6px; font-size:14px; color:var(--muted); margin-bottom:20px; }}
    h2 {{ margin:26px 0 12px; font-size:19px; border-bottom:1px solid var(--border); padding-bottom:6px; }}
    p {{ margin:0 0 12px; white-space:pre-wrap; }}
    hr.page-break {{ border:none; border-top:1px dashed var(--border); margin:28px 0; }}
    a {{ color:var(--accent); }}
  </style>
</head>
<body>
  <article>
    <div class="top">
      <h1>{html.escape(title)}</h1>
      <button onclick="document.body.classList.toggle('light')">🌓 Theme</button>
    </div>
    {series_html}
    <div class="meta">{html.escape(author)} · {html.escape(date_str)} · <a href="{html.escape(url)}" target="_blank" rel="noreferrer">{html.escape(url)}</a></div>
    <div class="tags">{tags_html}{btags_html}</div>
    {cover_html}
    {f'<div class="desc">{html.escape(desc)}</div>' if desc else ''}
    <div class="content">{body_html}</div>
  </article>
</body>
</html>
"""
    (novel_dir / "index.html").write_text(html_doc, encoding="utf-8")
    return ["novel.md", "index.html"]


def write_deleted_works_report(out_root: Path, masked_posts: list[dict]) -> Path:
    out_root.mkdir(parents=True, exist_ok=True)
    report_path = out_root / "deleted_works.md"
    idx_path = out_root / ".mmh_archive_index.json"

    old_idx: dict = {}
    if idx_path.is_file():
        try:
            old_idx = json.loads(idx_path.read_text(encoding="utf-8"))
        except Exception:
            old_idx = {}

    merged_masked: dict[str, dict] = {}
    for mp in old_idx.get("masked_posts") or []:
        if isinstance(mp, dict):
            wid = get_work_id(mp)
            if wid:
                merged_masked[wid] = mp
    for ent in old_idx.get("entries") or []:
        ep = ent.get("post") if isinstance(ent, dict) else None
        if isinstance(ep, dict) and ep.get("is_masked"):
            wid = get_work_id(ep)
            if wid:
                merged_masked.setdefault(wid, ep)
    for mp in masked_posts:
        wid = get_work_id(mp)
        if wid:
            merged_masked[wid] = mp

    all_masked = list(merged_masked.values())
    try:
        old_idx["schema_version"] = 1
        old_idx["platform"] = "pixiv"
        old_idx["masked_posts"] = all_masked
        idx_path.write_text(json.dumps(old_idx, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass

    lines = [
        "# Pixiv Deleted / Private Works Trace Report",
        "",
        f"Generated: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')} · Total: {len(all_masked)}",
        "",
        "> These works were deleted or set to private on Pixiv (`isMasked: true`). Direct download from Pixiv is no longer possible, but public works are often mirrored on archive/booru sites using the original Pixiv ID below:",
        "",
        "| # | Pixiv ID | Visibility | Bookmark ID | Bookmark Tags | Trace Links |",
        "| :---: | :--- | :---: | :--- | :--- | :--- |",
    ]
    for i, p in enumerate(all_masked, 1):
        wid = get_work_id(p)
        num_id = re.sub(r"^novel_", "", wid)
        vis = "Private" if p.get("bookmark_private") else "Public"
        bm_id = str(p.get("bookmark_id") or "-")
        btags = ", ".join(str(t) for t in (p.get("bookmark_tags") or [])) or "-"
        danbooru = f"https://danbooru.donmai.us/posts?tags=pixiv:{num_id}"
        gelbooru = f"https://gelbooru.com/index.php?page=post&s=list&tags=pixiv_id:{num_id}"
        wayback = f"https://web.archive.org/web/*/https://www.pixiv.net/artworks/{num_id}"
        google = f"https://www.google.com/search?q=%22{num_id}%22+pixiv"
        links = f"[Danbooru]({danbooru}) · [Gelbooru]({gelbooru}) · [Wayback]({wayback}) · [Google]({google})"
        lines.append(f"| {i} | `{wid}` | {vis} | `{bm_id}` | {btags} | {links} |")
    lines.append("")
    report_path.write_text("\n".join(lines), encoding="utf-8")
    return report_path


def write_works_metadata_md(out_root: Path, username: str, work_records: list[dict]) -> Path:
    out_root.mkdir(parents=True, exist_ok=True)
    md_path = out_root / "works.md"
    idx_path = out_root / ".mmh_archive_index.json"

    old_idx: dict = {}
    if idx_path.is_file():
        try:
            old_idx = json.loads(idx_path.read_text(encoding="utf-8"))
        except Exception:
            old_idx = {}

    merged_works: dict[str, dict] = {}
    for w in old_idx.get("works") or []:
        if isinstance(w, dict) and w.get("id") and isinstance(w.get("post"), dict):
            merged_works[str(w["id"])] = w
    for ent in old_idx.get("entries") or []:
        if isinstance(ent, dict) and ent.get("id") and isinstance(ent.get("post"), dict) and not ent["post"].get("is_masked"):
            wid = str(ent["id"])
            if wid not in merged_works:
                frels = [
                    str(f["relPath"])
                    for f in (ent.get("files") or [])
                    if isinstance(f, dict) and f.get("relPath") and (out_root / str(f["relPath"])).is_file()
                ]
                merged_works[wid] = {"id": wid, "post": ent["post"], "file_rels": frels}

    for rec in work_records:
        p = rec["post"]
        wid = get_work_id(p)
        if not wid:
            continue
        rels = [
            fpath.relative_to(out_root).as_posix()
            for fpath in (rec.get("files") or [])
            if isinstance(fpath, Path) and fpath.is_file()
        ]
        prev_rels = merged_works.get(wid, {}).get("file_rels") or []
        merged_rels = list(dict.fromkeys([r for r in prev_rels if (out_root / r).is_file()] + rels))
        merged_works[wid] = {"id": wid, "post": p, "file_rels": merged_rels}

    all_works = list(merged_works.values())
    try:
        old_idx["schema_version"] = 1
        old_idx["platform"] = "pixiv"
        old_idx["username"] = username
        old_idx["works"] = all_works
        idx_path.write_text(json.dumps(old_idx, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass

    lines = [
        f"# Pixiv Archive — {username}",
        "",
        f"Exported: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')} · Works: {len(all_works)}",
        "",
    ]
    for rec in all_works:
        p = rec["post"]
        wid = get_work_id(p)
        title = str(p.get("title") or wid).strip()
        author = str(p.get("original_author") or p.get("owner_username") or "").strip()
        cat = get_work_category(p)
        url = str(p.get("url") or f"https://www.pixiv.net/artworks/{wid}")
        date_str = format_human_date(p.get("taken_at"))
        tags = [str(t) for t in (p.get("tags") or []) if t]
        btags = [str(t) for t in (p.get("bookmark_tags") or []) if t]
        vis = "Private Bookmark" if p.get("bookmark_private") else ("Public Bookmark" if "bookmark" in (p.get("sources") or []) else "Artist Work")

        lines.append(f"## {title} (`{wid}`)")
        lines.append(f"- **Category**: `{cat}` · **Source**: {vis} · **Date**: {date_str}" + (f" · **Author**: {author}" if author else ""))
        lines.append(f"- **Pixiv**: [{url}]({url})")
        if tags:
            lines.append(f"- **Tags**: {', '.join(f'#{t}' for t in tags)}")
        if btags:
            lines.append(f"- **Bookmark Tags**: {', '.join(btags)}")

        local_links: list[str] = []
        for rel in rec.get("file_rels") or []:
            fpath = out_root / rel
            if fpath.is_file():
                local_links.append(f"[{fpath.name}](./{urllib.parse.quote(rel, safe='/')})")
        if local_links:
            lines.append(f"- **Files**: {', '.join(local_links)}")
        lines.append("")

    md_path.write_text("\n".join(lines), encoding="utf-8")
    return md_path


def write_archive_meta_and_gallery(
    out_root: Path,
    username: str,
    work_records: list[dict],
    lang: str = "zh",
) -> tuple[Path, Path, int]:
    """Incrementally merge work metadata into archive_meta.json (preserving ai_tags)
    and generate a self-contained offline gallery.html with interactive tag filtering.
    """
    out_root.mkdir(parents=True, exist_ok=True)
    meta_path = out_root / "archive_meta.json"
    gallery_path = out_root / "gallery.html"

    # 1. Load existing archive_meta.json to preserve previous runs + any future ai_tags
    merged_by_id: dict[str, dict] = {}
    if meta_path.is_file():
        try:
            old_data = json.loads(meta_path.read_text(encoding="utf-8"))
            for old_it in old_data.get("items") or []:
                if not isinstance(old_it, dict) or not old_it.get("id"):
                    continue
                # Keep only entries whose local files still exist on disk
                valid_files = [
                    rel for rel in (old_it.get("files") or [])
                    if isinstance(rel, str) and (out_root / rel).is_file()
                ]
                if valid_files:
                    old_it["files"] = valid_files
                    merged_by_id[str(old_it["id"])] = old_it
        except Exception:
            pass

    # 2. Upsert current run's archived records
    for rec in work_records:
        p = rec["post"]
        wid = get_work_id(p)
        if not wid:
            continue
        rel_files: list[str] = []
        for fpath in rec.get("files") or []:
            if isinstance(fpath, Path) and fpath.is_file():
                rel_files.append(fpath.relative_to(out_root).as_posix())
        if not rel_files:
            continue

        cover_rel = ""
        if rec["type"] == "novel":
            assets_dir = rec["novel_dir"] / "assets"
            cf = existing_file_for_stem(assets_dir, "00_cover", IMAGE_EXTS)
            if cf is not None:
                cover_rel = cf.relative_to(out_root).as_posix()

        prev = merged_by_id.get(wid) or {}
        prev_ai_tags = prev.get("ai_tags") if isinstance(prev.get("ai_tags"), list) else []

        item_obj = {
            "id": wid,
            "platform": "pixiv",
            "category": get_work_category(p),
            "title": str(p.get("title") or wid).strip(),
            "author": str(p.get("original_author") or p.get("owner_username") or "").strip(),
            "author_id": str(p.get("author_id") or "").strip(),
            "url": str(p.get("url") or f"https://www.pixiv.net/artworks/{wid}"),
            "created_at": p.get("taken_at"),
            "caption": str(p.get("caption") or p.get("text") or "").strip()[:500],
            "x_restrict": int(p.get("x_restrict") or 0),
            "ai_type": int(p.get("ai_type") or 0),
            "bookmark_id": str(p.get("bookmark_id") or ""),
            "bookmark_private": bool(p.get("bookmark_private")),
            "bookmark_order": p.get("bookmark_order"),
            "tags": [str(t) for t in (p.get("tags") or []) if t],
            "bookmark_tags": [str(t) for t in (p.get("bookmark_tags") or []) if t],
            "ai_tags": prev_ai_tags,
            "cover": cover_rel,
            "files": rel_files,
        }
        merged_by_id[wid] = item_obj

    items_list = sorted(
        merged_by_id.values(),
        key=lambda x: (
            x.get("bookmark_order") if isinstance(x.get("bookmark_order"), (int, float)) else 999999999,
            -(x.get("created_at") or 0),
        ),
    )

    meta_payload = {
        "schema_version": 1,
        "platform": "pixiv",
        "account": username,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "total": len(items_list),
        "items": items_list,
    }
    meta_path.write_text(json.dumps(meta_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    safe_json = json.dumps(meta_payload, ensure_ascii=False).replace("</", "<\\/")
    init_lang = "zh" if lang == "zh" else "en"

    gallery_html = f"""<!doctype html>
<html lang="{init_lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Pixiv Gallery — {html.escape(username)}</title>
  <style>
    :root {{ --bg:#0d1118; --panel:#151b26; --card:#1b2332; --text:#f1f5f9; --muted:#94a3b8; --border:#2a3548; --accent:#0096fa; }}
    body.light {{ --bg:#f1f5f9; --panel:#ffffff; --card:#ffffff; --text:#0f172a; --muted:#64748b; --border:#cbd5e1; --accent:#0284c7; }}
    * {{ box-sizing:border-box; }}
    body {{ margin:0; background:var(--bg); color:var(--text); font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans SC",sans-serif; }}
    header {{ position:sticky; top:0; z-index:20; background:var(--panel); border-bottom:1px solid var(--border); padding:10px 16px; display:flex; flex-direction:column; gap:8px; }}
    .row {{ display:flex; flex-wrap:wrap; align-items:center; gap:7px; }}
    .title {{ font-weight:800; font-size:16px; margin-right:6px; }}
    .stats {{ margin-left:auto; font-size:12px; color:var(--muted); }}
    button, select, input[type="search"] {{ background:var(--card); color:var(--text); border:1px solid var(--border); border-radius:8px; padding:5px 10px; font-size:12px; cursor:pointer; }}
    input[type="search"] {{ cursor:text; min-width:190px; }}
    button.active {{ background:var(--accent); border-color:var(--accent); color:#fff; font-weight:600; }}
    .tag-cloud {{ display:flex; flex-wrap:wrap; gap:5px; max-height:66px; overflow:auto; padding:4px 0 2px; }}
    .tchip {{ font-size:11px; padding:2px 8px; border-radius:999px; border:1px solid var(--border); background:var(--card); color:var(--muted); cursor:pointer; user-select:none; }}
    .tchip:hover {{ border-color:var(--accent); color:var(--text); }}
    .tchip.on {{ background:var(--accent); border-color:var(--accent); color:#fff; font-weight:600; }}
    .tchip.bm {{ border-color:rgba(0,150,250,0.45); color:#38bdf8; }}
    .tchip.bm.on {{ color:#fff; }}
    .tchip.ai {{ border-color:rgba(168,85,247,0.5); color:#c084fc; }}
    #grid {{ padding:14px 16px 40px; display:grid; grid-template-columns:repeat(auto-fill, minmax(220px, 1fr)); gap:13px; }}
    .card {{ background:var(--card); border:1px solid var(--border); border-radius:11px; overflow:hidden; display:flex; flex-direction:column; transition:transform 0.1s, border-color 0.1s; }}
    .card:hover {{ border-color:var(--accent); }}
    .thumb {{ position:relative; aspect-ratio:1/1; background:#0b0f16; cursor:pointer; overflow:hidden; display:flex; align-items:center; justify-content:center; }}
    .thumb img, .thumb video {{ width:100%; height:100%; object-fit:cover; display:block; }}
    .novel-placeholder {{ padding:16px; text-align:center; color:#cbd5e1; font-weight:700; font-size:14px; }}
    .badges {{ position:absolute; top:7px; right:7px; display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end; }}
    .badge {{ background:rgba(0,0,0,0.78); color:#fff; font-size:10px; font-weight:700; padding:2px 6px; border-radius:5px; }}
    .badge.ug {{ background:rgba(22,163,74,0.9); }}
    .badge.r18 {{ background:rgba(225,29,72,0.92); }}
    .badge.priv {{ background:rgba(100,116,139,0.92); }}
    .meta {{ padding:8px 10px; display:flex; flex-direction:column; gap:5px; }}
    .ctitle {{ font-weight:700; font-size:12.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }}
    .csub {{ font-size:11px; color:var(--muted); display:flex; justify-content:space-between; gap:6px; }}
    .ctags {{ display:flex; flex-wrap:wrap; gap:4px; max-height:46px; overflow:hidden; }}
    #lb {{ position:fixed; inset:0; z-index:100; background:rgba(0,0,0,0.9); display:none; align-items:center; justify-content:center; padding:18px; }}
    #lb.open {{ display:flex; }}
    .lb-box {{ background:var(--panel); border:1px solid var(--border); border-radius:14px; max-width:980px; width:100%; max-height:94vh; display:flex; flex-direction:column; overflow:hidden; }}
    .lb-head {{ padding:10px 14px; border-bottom:1px solid var(--border); display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }}
    .lb-body {{ padding:14px; overflow:auto; display:flex; flex-direction:column; align-items:center; gap:12px; }}
    .lb-media {{ display:flex; flex-direction:column; align-items:center; gap:8px; width:100%; }}
    .lb-media img, .lb-media video {{ width:auto; height:auto; max-width:100%; max-height:70vh; object-fit:contain; border-radius:8px; background:#000; }}
    .lb-tags {{ width:100%; display:flex; flex-wrap:wrap; gap:5px; }}
    .lb-cap {{ width:100%; font-size:12.5px; color:var(--muted); white-space:pre-wrap; word-break:break-word; }}
  </style>
</head>
<body>
  <header>
    <div class="row">
      <span class="title">🎨 Pixiv — {html.escape(username)}</span>
      <div id="tabs" class="row"></div>
      <select id="authorSel"></select>
      <select id="bmTagSel"></select>
      <select id="fltSel"></select>
      <select id="sortSel"></select>
      <input id="searchBox" type="search" />
      <button id="clearTagsBtn" style="display:none"></button>
      <span class="stats" id="statsEl"></span>
      <button id="themeBtn" type="button">🌓</button>
      <button id="langBtn" type="button"></button>
    </div>
    <div id="tagCloud" class="tag-cloud"></div>
  </header>

  <main id="grid"></main>

  <div id="lb">
    <div class="lb-box">
      <div class="lb-head">
        <span id="lbTitle" style="font-weight:700"></span>
        <div class="row">
          <button id="lbPrevWork" type="button">‹</button>
          <button id="lbNextWork" type="button">›</button>
          <a id="lbPixivLink" target="_blank" rel="noreferrer" style="color:#38bdf8;font-size:12px">Pixiv ↗</a>
          <button id="lbClose" type="button">✕</button>
        </div>
      </div>
      <div id="lbBody" class="lb-body"></div>
    </div>
  </div>

  <script>
    const ARCHIVE = {safe_json};
    const I18N = {{
      zh: {{
        all: '全部', illust: '插画', manga: '漫画', ugoira: '动图', novel: '小说',
        bmAll: '全部收藏标签', authorAll: '全部作者', fAll: '所有状态', fPub: '仅公开', fPriv: '仅非公开', fR18: '仅 R-18', fSfw: '仅全年龄', fNoAi: '排除 AI',
        sOrder: '按收藏/默认序', sNew: '最新发布优先', sOld: '最早发布优先', sAuthor: '按作者归类（作者内新→旧）',
        searchPh: '搜索标题 / 作者 / ID / 标签...',
        clearTags: (n) => `清除已选标签 (${{n}})`,
        stats: (v, t) => `显示 ${{v}} / 共 ${{t}} 件`,
        openNovel: '📖 打开离线小说阅读页',
        langBtn: 'EN',
      }},
      en: {{
        all: 'All', illust: 'Illusts', manga: 'Manga', ugoira: 'Ugoira', novel: 'Novels',
        bmAll: 'All bookmark tags', authorAll: 'All authors', fAll: 'All items', fPub: 'Public only', fPriv: 'Private only', fR18: 'R-18 only', fSfw: 'SFW only', fNoAi: 'Hide AI',
        sOrder: 'Bookmark / Default order', sNew: 'Newest created', sOld: 'Oldest created', sAuthor: 'By Author (newest first)',
        searchPh: 'Search title / author / ID / #tag...',
        clearTags: (n) => `Clear tags (${{n}})`,
        stats: (v, t) => `Showing ${{v}} / ${{t}} works`,
        openNovel: '📖 Open Offline Novel Reader',
        langBtn: '中文',
      }},
    }};

    const state = {{
      lang: {json.dumps(init_lang)},
      tab: 'all',
      author: '',
      bmTag: '',
      flt: 'all',
      sort: 'order',
      search: '',
      activeTags: new Set(),
      visible: [],
      lbIdx: -1,
    }};

    const $ = (s) => document.querySelector(s);
    const getT = () => I18N[state.lang] || I18N.en;
    const encPath = (p) => './' + String(p || '').split('/').map(encodeURIComponent).join('/');
    const fmtDate = (ts) => (typeof ts === 'number' && ts > 0) ? new Date(ts * 1000).toISOString().slice(0, 10) : '';

    function toggleTag(tag) {{
      if (state.activeTags.has(tag)) state.activeTags.delete(tag);
      else state.activeTags.add(tag);
      render();
    }}

    function buildControls() {{
      const t = getT();
      $('#langBtn').textContent = t.langBtn;
      $('#searchBox').placeholder = t.searchPh;

      const tabsEl = $('#tabs');
      tabsEl.innerHTML = '';
      for (const k of ['all', 'illust', 'manga', 'ugoira', 'novel']) {{
        const cnt = k === 'all' ? ARCHIVE.items.length : ARCHIVE.items.filter((x) => x.category === k).length;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = state.tab === k ? 'active' : '';
        b.textContent = `${{t[k]}} (${{cnt}})`;
        b.onclick = () => {{ state.tab = k; render(); }};
        tabsEl.appendChild(b);
      }}

      const bmTags = new Set();
      for (const it of ARCHIVE.items) for (const bt of it.bookmark_tags || []) bmTags.add(bt);
      const bmSel = $('#bmTagSel');
      bmSel.innerHTML = '';
      const o0 = document.createElement('option');
      o0.value = ''; o0.textContent = `${{t.bmAll}} (${{bmTags.size}})`;
      bmSel.appendChild(o0);
      for (const bt of Array.from(bmTags).sort()) {{
        const o = document.createElement('option');
        o.value = bt; o.textContent = `📌 ${{bt}}`;
        bmSel.appendChild(o);
      }}
      bmSel.value = state.bmTag;
      bmSel.style.display = bmTags.size > 0 ? 'inline-block' : 'none';

      const fltSel = $('#fltSel');
      fltSel.innerHTML = '';
      for (const [v, k] of [['all', 'fAll'], ['pub', 'fPub'], ['priv', 'fPriv'], ['r18', 'fR18'], ['sfw', 'fSfw'], ['no_ai', 'fNoAi']]) {{
        const o = document.createElement('option');
        o.value = v; o.textContent = t[k];
        fltSel.appendChild(o);
      }}
      fltSel.value = state.flt;

      const authors = new Map();
      for (const it of ARCHIVE.items) if (it.author) authors.set(it.author, (authors.get(it.author) || 0) + 1);
      const aSel = $('#authorSel');
      aSel.innerHTML = '';
      const ao0 = document.createElement('option');
      ao0.value = ''; ao0.textContent = `${{t.authorAll}} (${{authors.size}})`;
      aSel.appendChild(ao0);
      for (const a of Array.from(authors.keys()).sort((x, y) => x.localeCompare(y))) {{
        const o = document.createElement('option');
        o.value = a; o.textContent = `${{a}} (${{authors.get(a)}})`;
        aSel.appendChild(o);
      }}
      aSel.value = state.author;
      aSel.style.display = authors.size > 0 ? 'inline-block' : 'none';

      const sortSel = $('#sortSel');
      sortSel.innerHTML = '';
      for (const [v, k] of [['order', 'sOrder'], ['new', 'sNew'], ['old', 'sOld'], ['author', 'sAuthor']]) {{
        const o = document.createElement('option');
        o.value = v; o.textContent = t[k];
        sortSel.appendChild(o);
      }}
      sortSel.value = state.sort;
    }}

    function renderTagCloud() {{
      const counts = new Map();
      for (const it of ARCHIVE.items) {{
        for (const tg of [...(it.tags || []), ...(it.ai_tags || [])]) {{
          counts.set(tg, (counts.get(tg) || 0) + 1);
        }}
      }}
      const top = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 60);
      const box = $('#tagCloud');
      box.innerHTML = '';
      for (const [tg, cnt] of top) {{
        const sp = document.createElement('span');
        sp.className = `tchip${{state.activeTags.has(tg) ? ' on' : ''}}`;
        sp.textContent = `#${{tg}} (${{cnt}})`;
        sp.onclick = () => toggleTag(tg);
        box.appendChild(sp);
      }}
      const clr = $('#clearTagsBtn');
      if (state.activeTags.size > 0) {{
        clr.style.display = 'inline-block';
        clr.textContent = getT().clearTags(state.activeTags.size);
      }} else {{
        clr.style.display = 'none';
      }}
    }}

    function getFiltered() {{
      const q = state.search.trim().toLowerCase();
      const out = ARCHIVE.items.filter((it) => {{
        if (state.tab !== 'all' && it.category !== state.tab) return false;
        if (state.author && it.author !== state.author) return false;
        if (state.bmTag && !(it.bookmark_tags || []).includes(state.bmTag)) return false;
        if (state.flt === 'pub' && it.bookmark_private) return false;
        if (state.flt === 'priv' && !it.bookmark_private) return false;
        if (state.flt === 'r18' && !(it.x_restrict > 0)) return false;
        if (state.flt === 'sfw' && it.x_restrict > 0) return false;
        if (state.flt === 'no_ai' && it.ai_type === 2) return false;
        if (state.activeTags.size > 0) {{
          const allT = new Set([...(it.tags || []), ...(it.bookmark_tags || []), ...(it.ai_tags || [])]);
          for (const req of state.activeTags) if (!allT.has(req)) return false;
        }}
        if (q) {{
          const hay = [it.id, it.title, it.author, it.caption, ...(it.tags || []), ...(it.bookmark_tags || []), ...(it.ai_tags || [])].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }}
        return true;
      }});
      if (state.sort === 'new') out.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
      else if (state.sort === 'old') out.sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
      else if (state.sort === 'author') out.sort((a, b) => String(a.author || '').localeCompare(String(b.author || '')) || (b.created_at || 0) - (a.created_at || 0));
      return out;
    }}

    function openLightbox(idx) {{
      if (idx < 0 || idx >= state.visible.length) return;
      state.lbIdx = idx;
      const it = state.visible[idx];
      $('#lbTitle').textContent = `${{it.title}} · ${{it.author || it.id}}`;
      $('#lbPixivLink').href = it.url || '#';
      const body = $('#lbBody');
      body.innerHTML = '';

      if (it.category === 'novel') {{
        if (it.cover) {{
          const img = document.createElement('img');
          img.src = encPath(it.cover);
          img.style.cssText = 'max-width:100%;max-height:50vh;border-radius:8px;';
          body.appendChild(img);
        }}
        const a = document.createElement('a');
        a.href = encPath(it.files[0]);
        a.target = '_blank';
        a.textContent = getT().openNovel;
        a.style.cssText = 'padding:8px 16px;border-radius:8px;background:#0096fa;color:#fff;font-weight:700;text-decoration:none;';
        body.appendChild(a);
      }} else {{
        const mediaWrap = document.createElement('div');
        mediaWrap.className = 'lb-media';
        for (const f of it.files || []) {{
          if (/\\.mp4$/i.test(f)) {{
            const v = document.createElement('video');
            v.src = encPath(f); v.controls = true; v.loop = true; v.autoplay = true;
            mediaWrap.appendChild(v);
          }} else if (/\\.zip$/i.test(f)) {{
            const a = document.createElement('a');
            a.href = encPath(f); a.textContent = `📦 ${{f}}`; a.style.color = '#38bdf8';
            mediaWrap.appendChild(a);
          }} else {{
            const img = document.createElement('img');
            img.src = encPath(f); img.loading = 'lazy';
            mediaWrap.appendChild(img);
          }}
        }}
        body.appendChild(mediaWrap);
      }}

      const tbar = document.createElement('div');
      tbar.className = 'lb-tags';
      for (const bt of it.bookmark_tags || []) {{
        const sp = document.createElement('span');
        sp.className = `tchip bm${{state.activeTags.has(bt) ? ' on' : ''}}`;
        sp.textContent = `📌 ${{bt}}`;
        sp.onclick = () => {{ $('#lb').classList.remove('open'); toggleTag(bt); }};
        tbar.appendChild(sp);
      }}
      for (const tg of it.tags || []) {{
        const sp = document.createElement('span');
        sp.className = `tchip${{state.activeTags.has(tg) ? ' on' : ''}}`;
        sp.textContent = `#${{tg}}`;
        sp.onclick = () => {{ $('#lb').classList.remove('open'); toggleTag(tg); }};
        tbar.appendChild(sp);
      }}
      for (const at of it.ai_tags || []) {{
        const sp = document.createElement('span');
        sp.className = `tchip ai${{state.activeTags.has(at) ? ' on' : ''}}`;
        sp.textContent = `🤖 ${{at}}`;
        sp.onclick = () => {{ $('#lb').classList.remove('open'); toggleTag(at); }};
        tbar.appendChild(sp);
      }}
      body.appendChild(tbar);

      if (it.caption) {{
        const cap = document.createElement('div');
        cap.className = 'lb-cap';
        cap.textContent = it.caption;
        body.appendChild(cap);
      }}
      $('#lb').classList.add('open');
    }}

    function render() {{
      buildControls();
      renderTagCloud();
      state.visible = getFiltered();
      $('#statsEl').textContent = getT().stats(state.visible.length, ARCHIVE.items.length);

      const grid = $('#grid');
      grid.innerHTML = '';
      const frag = document.createDocumentFragment();
      state.visible.forEach((it, idx) => {{
        const card = document.createElement('div');
        card.className = 'card';

        const thumb = document.createElement('div');
        thumb.className = 'thumb';
        thumb.onclick = () => openLightbox(idx);
        const f0 = (it.files || [])[0] || '';
        if (it.category === 'novel') {{
          if (it.cover) {{
            const img = document.createElement('img'); img.src = encPath(it.cover); img.loading = 'lazy'; thumb.appendChild(img);
          }} else {{
            const d = document.createElement('div'); d.className = 'novel-placeholder'; d.textContent = `📖 ${{it.title}}`; thumb.appendChild(d);
          }}
        }} else if (/\\.mp4$/i.test(f0)) {{
          const v = document.createElement('video'); v.src = encPath(f0); v.muted = true; v.loop = true; v.preload = 'metadata';
          thumb.onmouseenter = () => v.play().catch(() => {{}});
          thumb.onmouseleave = () => v.pause();
          thumb.appendChild(v);
        }} else if (f0 && !/\\.zip$/i.test(f0)) {{
          const img = document.createElement('img'); img.src = encPath(f0); img.loading = 'lazy'; thumb.appendChild(img);
        }} else {{
          const d = document.createElement('div'); d.className = 'novel-placeholder'; d.textContent = `🎞 ${{it.title}}`; thumb.appendChild(d);
        }}

        const badges = document.createElement('div');
        badges.className = 'badges';
        if (it.category === 'ugoira') {{ const b = document.createElement('span'); b.className = 'badge ug'; b.textContent = 'MP4'; badges.appendChild(b); }}
        if ((it.files || []).length > 1) {{ const b = document.createElement('span'); b.className = 'badge'; b.textContent = `${{it.files.length}}p`; badges.appendChild(b); }}
        if (it.bookmark_private) {{ const b = document.createElement('span'); b.className = 'badge priv'; b.textContent = '🔒'; badges.appendChild(b); }}
        if (it.x_restrict > 0) {{ const b = document.createElement('span'); b.className = 'badge r18'; b.textContent = 'R-18'; badges.appendChild(b); }}
        thumb.appendChild(badges);

        const meta = document.createElement('div');
        meta.className = 'meta';
        const ct = document.createElement('div'); ct.className = 'ctitle'; ct.textContent = it.title;
        const cs = document.createElement('div'); cs.className = 'csub';
        const csA = document.createElement('span'); csA.textContent = it.author || it.id;
        const csD = document.createElement('span'); csD.textContent = fmtDate(it.created_at);
        cs.append(csA, csD);
        const ctags = document.createElement('div'); ctags.className = 'ctags';
        for (const tg of (it.tags || []).slice(0, 5)) {{
          const sp = document.createElement('span');
          sp.className = `tchip${{state.activeTags.has(tg) ? ' on' : ''}}`;
          sp.textContent = `#${{tg}}`;
          sp.onclick = (e) => {{ e.stopPropagation(); toggleTag(tg); }};
          ctags.appendChild(sp);
        }}
        meta.append(ct, cs, ctags);
        card.append(thumb, meta);
        frag.appendChild(card);
      }});
      grid.appendChild(frag);
    }}

    $('#authorSel').onchange = (e) => {{ state.author = e.target.value; render(); }};
    $('#bmTagSel').onchange = (e) => {{ state.bmTag = e.target.value; render(); }};
    $('#fltSel').onchange = (e) => {{ state.flt = e.target.value; render(); }};
    $('#sortSel').onchange = (e) => {{ state.sort = e.target.value; render(); }};
    $('#searchBox').oninput = (e) => {{ state.search = e.target.value; render(); }};
    $('#clearTagsBtn').onclick = () => {{ state.activeTags.clear(); render(); }};
    $('#themeBtn').onclick = () => document.body.classList.toggle('light');
    $('#langBtn').onclick = () => {{ state.lang = state.lang === 'zh' ? 'en' : 'zh'; render(); }};
    $('#lbClose').onclick = () => $('#lb').classList.remove('open');
    $('#lb').onclick = (e) => {{ if (e.target.id === 'lb') $('#lb').classList.remove('open'); }};
    $('#lbPrevWork').onclick = () => openLightbox((state.lbIdx - 1 + state.visible.length) % state.visible.length);
    $('#lbNextWork').onclick = () => openLightbox((state.lbIdx + 1) % state.visible.length);
    document.addEventListener('keydown', (e) => {{
      if (!$('#lb').classList.contains('open')) return;
      if (e.key === 'Escape') $('#lb').classList.remove('open');
      else if (e.key === 'ArrowLeft') openLightbox((state.lbIdx - 1 + state.visible.length) % state.visible.length);
      else if (e.key === 'ArrowRight') openLightbox((state.lbIdx + 1) % state.visible.length);
    }});

    render();
  </script>
</body>
</html>
"""
    gallery_path.write_text(gallery_html, encoding="utf-8")
    return meta_path, gallery_path, len(items_list)


def build_tasks(
    manifest_path: Path,
    split_folders: bool,
    group_by_tag: bool = False,
    only_codes: set[str] | None = None,
    out_dir: Path | None = None,
):
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    username = sanitize_username(str(data.get("username") or "pixiv_user"))
    is_bookmarks = is_bookmarks_manifest(data, username)
    out_root = out_dir if out_dir is not None else (BASE_DIR / "Pixiv" / username)

    image_tasks: list[dict] = []
    ugoira_tasks: list[dict] = []
    novel_jobs: list[dict] = []
    masked_posts: list[dict] = []
    work_records: list[dict] = []

    for post in data.get("posts", []):
        wid = get_work_id(post)
        if not wid:
            continue
        if only_codes and wid not in only_codes:
            continue

        cat = get_work_category(post)
        if cat == "masked":
            masked_posts.append(post)
            continue

        if post.get("selected") is False:
            continue

        date_part = format_date_prefix(post.get("taken_at"))
        media = post.get("media") or []

        if cat == "novel":
            novel_dir = resolve_novel_folder(out_root, post, split_folders, group_by_tag, is_bookmarks=is_bookmarks)
            assets_dir = novel_dir / "assets"
            asset_tasks = []
            cover_stem = None
            inline_stems: list[tuple[str, str]] = []
            for idx, m in enumerate(media):
                if not isinstance(m, dict) or m.get("selected") is False or not m.get("url"):
                    continue
                role = str(m.get("role") or "")
                if role == "cover" and cover_stem is None:
                    stem = "00_cover"
                    cover_stem = stem
                else:
                    eid = str(m.get("embedded_id") or idx)
                    stem = f"inline_{sanitize_folder_name(eid, str(idx), 24)}"
                    if m.get("embedded_id"):
                        inline_stems.append((str(m["embedded_id"]), stem))
                t = {"code": wid, "url": str(m["url"]), "dest_dir": assets_dir, "stem": stem}
                asset_tasks.append(t)
                image_tasks.append(t)
            novel_jobs.append({
                "code": wid,
                "post": post,
                "novel_dir": novel_dir,
                "assets_dir": assets_dir,
                "cover_stem": cover_stem,
                "inline_stems": inline_stems,
            })
            work_records.append({"post": post, "type": "novel", "novel_dir": novel_dir, "files": []})
            continue

        prefix, legacy_prefix = build_pixiv_work_prefix(post, date_part, wid, is_bookmarks)
        if cat == "manga":
            dest_dir = resolve_manga_folder(out_root, post, split_folders, group_by_tag, prefix)
        else:
            dest_dir = resolve_work_dir(out_root, post, split_folders, group_by_tag)
        picked = [(i, m) for i, m in enumerate(media) if isinstance(m, dict) and m.get("selected") is not False and m.get("url")]
        if not picked:
            continue

        if cat == "ugoira":
            _, m0 = picked[0]
            stem = f"{prefix}_ugoira"
            alt_stems = [f"{legacy_prefix}_ugoira"] if prefix != legacy_prefix else []
            ugoira_tasks.append({
                "code": wid,
                "url": str(m0["url"]),
                "frames": m0.get("frames") or [],
                "dest_dir": dest_dir,
                "stem": stem,
                "alt_stems": alt_stems,
                "taken_at": post.get("taken_at"),
            })
            work_records.append({
                "post": post,
                "type": "ugoira",
                "dest_dir": dest_dir,
                "stems": [stem],
                "stem_alts": [[stem, *alt_stems]],
                "files": [],
            })
            continue

        # Illust / Manga (manga pages grouped inside per-work subfolder)
        total_m = len(media)
        stems = []
        stem_alts = []
        for idx, m in picked:
            suffix = f"_p{idx:02d}" if (cat == "manga" or total_m > 1) else ""
            stem = f"{prefix}{suffix}"
            alts = [f"{legacy_prefix}{suffix}"] if prefix != legacy_prefix else []
            stems.append(stem)
            stem_alts.append([stem, *alts])
            image_tasks.append({
                "code": wid,
                "url": str(m["url"]),
                "dest_dir": dest_dir,
                "stem": stem,
                "alt_stems": alts,
                "taken_at": post.get("taken_at"),
            })
        work_records.append({
            "post": post,
            "type": cat,
            "dest_dir": dest_dir,
            "stems": stems,
            "stem_alts": stem_alts,
            "files": [],
        })

    return username, out_root, image_tasks, ugoira_tasks, novel_jobs, masked_posts, work_records


def emit_hub_summary(payload: dict) -> None:
    print("[HUB_SUMMARY] " + json.dumps(payload, ensure_ascii=False), flush=True)


def main(argv=None) -> int:
    raw_argv = sys.argv[1:] if argv is None else list(argv)
    lang = peek_lang(raw_argv)
    tr = I18N[lang]

    ap = argparse.ArgumentParser(description=tr["desc"])
    ap.add_argument("manifest", help=tr["arg_manifest"])
    ap.add_argument("--ugoira-format", choices=("mp4", "gif", "zip"), default="mp4", help=tr["arg_ugoira"])
    ap.add_argument("--split-folders", action="store_true", help=tr["arg_split"])
    ap.add_argument("--group-by-tag", action="store_true", help=tr["arg_group_tag"])
    ap.add_argument("--save-metadata", action="store_true", help=tr["arg_save_meta"])
    ap.add_argument("--workers", type=int, default=4, help=tr["arg_workers"])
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

    username, out_root, image_tasks, ugoira_tasks, novel_jobs, masked_posts, work_records = build_tasks(
        manifest_path,
        split_folders=args.split_folders,
        group_by_tag=args.group_by_tag,
        only_codes=only_codes,
        out_dir=custom_out,
    )

    print(tr["target_account"].format(username=username, out_root=out_root), flush=True)
    print(
        tr["overview"].format(
            works=len(work_records),
            imgs=len(image_tasks),
            ug=len(ugoira_tasks),
            nov=len(novel_jobs),
            masked=len(masked_posts),
            ufmt=args.ugoira_format.upper(),
        ),
        flush=True,
    )

    ledger_path = resolve_ledger_file(args.ledger_file, BASE_DIR, out_root, "pixiv", username)
    ledger_ids, _ = load_account_ledger(ledger_path) if (args.use_ledger and not args.force) else (set(), set())
    ledger_i_skip = 0
    ledger_u_skip = 0
    if args.use_ledger and not args.force and ledger_ids:
        kept_i = []
        for t in image_tasks:
            if t["code"] in ledger_ids and existing_file_for_stems(t["dest_dir"], [t["stem"], *(t.get("alt_stems") or [])], IMAGE_EXTS) is None:
                ledger_i_skip += 1
            else:
                kept_i.append(t)
        image_tasks = kept_i

        eff_ext_chk = f".{args.ugoira_format}" if (args.ugoira_format == "zip" or shutil.which("ffmpeg")) else ".zip"
        kept_u = []
        for t in ugoira_tasks:
            if t["code"] in ledger_ids and existing_file_for_stems(t["dest_dir"], [t["stem"], *(t.get("alt_stems") or [])], (eff_ext_chk,)) is None:
                ledger_u_skip += 1
            else:
                kept_u.append(t)
        ugoira_tasks = kept_u

    if args.dry_run:
        ip = sum(
            1
            for t in image_tasks
            if args.force or existing_file_for_stems(t["dest_dir"], [t["stem"], *(t.get("alt_stems") or [])], IMAGE_EXTS) is None
        )
        ie = len(image_tasks) - ip + ledger_i_skip
        eff_ext = f".{args.ugoira_format}" if (args.ugoira_format == "zip" or shutil.which("ffmpeg")) else ".zip"
        up = sum(
            1
            for t in ugoira_tasks
            if args.force or existing_file_for_stems(t["dest_dir"], [t["stem"], *(t.get("alt_stems") or [])], (eff_ext,)) is None
        )
        ue = len(ugoira_tasks) - up + ledger_u_skip
        print(tr["dry_run_summary"].format(ip=ip, ie=ie, up=up, ue=ue, np=len(novel_jobs)), flush=True)
        emit_hub_summary(
            {
                "dry_run": True,
                "downloaded": 0,
                "skipped": ie + ue,
                "failed": 0,
                "remaining": 0,
                "pending": ip + up + len(novel_jobs),
                "total": len(image_tasks) + len(ugoira_tasks) + len(novel_jobs) + ledger_i_skip + ledger_u_skip,
                "failed_codes": [],
                "error_tags": [],
            }
        )
        return 0

    ok_cnt = 0
    skip_cnt = ledger_i_skip + ledger_u_skip
    err_cnt = 0
    failed_items: list[tuple[str, str]] = []
    error_tags: set[str] = set()
    succeeded_codes: set[str] = set()

    # 1. Download images (illusts, manga pages, novel covers & inline assets)
    if image_tasks:
        workers = max(1, min(12, args.workers))
        print(tr["cdn_start"].format(w=workers), flush=True)
        with ThreadPoolExecutor(max_workers=workers) as ex:
            futs = [ex.submit(download_image_task, t, args.force) for t in image_tasks]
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

    # 2. Download & convert Ugoira animations
    if ugoira_tasks:
        print(tr["ugoira_start"].format(n=len(ugoira_tasks), fmt=args.ugoira_format.upper()), flush=True)
        for t in ugoira_tasks:
            res = process_ugoira_task(t, args.ugoira_format, args.force, tr)
            if res["status"] == "ok":
                ok_cnt += 1
                succeeded_codes.add(res["code"])
                print(tr["ugoira_ok"].format(name=res["name"]), flush=True)
            elif res["status"] == "skip":
                skip_cnt += 1
                succeeded_codes.add(res["code"])
            else:
                err_cnt += 1
                failed_items.append((res["code"], res.get("msg") or "error"))
                if res.get("error_tag"):
                    error_tags.add(res["error_tag"])
                print(tr["ugoira_err"].format(code=res["code"], msg=res.get("msg", "")), flush=True)

    # 3. Write Novel offline archives (novel.md + index.html)
    novels_written = 0
    for nj in novel_jobs:
        cover_rel = None
        if nj["cover_stem"]:
            cf = existing_file_for_stem(nj["assets_dir"], nj["cover_stem"], IMAGE_EXTS)
            if cf is not None:
                cover_rel = f"./assets/{urllib.parse.quote(cf.name)}"
        inline_map: dict[str, str] = {}
        for eid, stem in nj["inline_stems"]:
            inf = existing_file_for_stem(nj["assets_dir"], stem, IMAGE_EXTS)
            if inf is not None:
                inline_map[eid] = f"./assets/{urllib.parse.quote(inf.name)}"
        files = write_novel_archive(nj["novel_dir"], nj["post"], cover_rel, inline_map)
        novels_written += 1
        succeeded_codes.add(nj["code"])
        print(tr["novel_ok"].format(folder=nj["novel_dir"].name, files=", ".join(files)), flush=True)

    if succeeded_codes:
        record_account_ledger(ledger_path, "pixiv", username, succeeded_codes)
        sync_smart_ledger_copy(ledger_path, out_root, "pixiv", username, manifest_path)

    # 4. Write works.md index, archive_meta.json, gallery.html & deleted_works.md report
    if args.save_metadata and work_records:
        for rec in work_records:
            if rec["type"] == "novel":
                idx_html = rec["novel_dir"] / "index.html"
                if idx_html.is_file():
                    rec["files"] = [idx_html]
            else:
                exts = UGOIRA_EXTS if rec["type"] == "ugoira" else IMAGE_EXTS
                files = []
                cand_lists = rec.get("stem_alts") or [[st] for st in (rec.get("stems") or [])]
                for cands in cand_lists:
                    f = existing_file_for_stems(rec["dest_dir"], cands, exts)
                    if f is not None:
                        files.append(f)
                rec["files"] = files
        md_path = write_works_metadata_md(out_root, username, work_records)
        print(tr["meta_saved"].format(path=md_path, n=len(work_records)), flush=True)
        _, _, merged_n = write_archive_meta_and_gallery(out_root, username, work_records, lang=args.lang)
        print(tr["gallery_saved"].format(n=merged_n), flush=True)

    if masked_posts:
        del_path = write_deleted_works_report(out_root, masked_posts)
        print(tr["deleted_saved"].format(path=del_path, n=len(masked_posts)), flush=True)

    if failed_items:
        print(tr["failed_header"], flush=True)
        for code, msg in failed_items[:15]:
            print(f"  - {code}: {msg}", flush=True)
        if len(failed_items) > 15:
            print(tr["failed_more"].format(n=len(failed_items) - 15), flush=True)

    print(tr["summary"].format(ok=ok_cnt, skip=skip_cnt, err=err_cnt, nov=novels_written), flush=True)
    failed_codes = sorted({code for code, _ in failed_items if code})
    emit_hub_summary(
        {
            "dry_run": False,
            "downloaded": ok_cnt,
            "skipped": skip_cnt,
            "failed": err_cnt,
            "remaining": 0,
            "pending": 0,
            "total": len(image_tasks) + len(ugoira_tasks) + len(novel_jobs),
            "novels_archived": novels_written,
            "deleted_works": len(masked_posts),
            "failed_codes": failed_codes,
            "error_tags": sorted(error_tags),
        }
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
