"""Shared filesystem timestamp & offline HTML gallery helpers for local downloaders."""

from __future__ import annotations

import html
import json
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

VALID_LEDGER_PLATFORMS = {"instagram", "x", "pinterest", "pixiv"}


def apply_post_mtime(path: Path | None, taken_at) -> None:
    """Set a file's access/modification timestamps to the post's original publish time."""
    if path is None or isinstance(taken_at, bool) or not isinstance(taken_at, (int, float)):
        return
    if taken_at <= 0:
        return
    try:
        if path.is_file():
            ts = float(taken_at)
            os.utime(path, (ts, ts))
    except (OSError, OverflowError, ValueError):
        pass


def _safe_ledger_user(name: str, fallback: str = "archive") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (name or "").strip()).strip(".")
    return cleaned or fallback


def resolve_ledger_file(
    ledger_file_arg: str,
    base_dir: Path,
    out_root: Path,
    platform: str,
    username: str,
) -> Path:
    """Resolve persistent per-account ledger path cleanly for Hub, default CLI, or --out-dir."""
    if str(ledger_file_arg or "").strip():
        return Path(ledger_file_arg).expanduser().resolve()
    safe_user = _safe_ledger_user(username, f"{platform}_user")
    try:
        if out_root.resolve().parent.parent == base_dir.resolve():
            return base_dir.resolve() / "_ledger" / f"{platform}_{safe_user}.json"
    except Exception:
        pass
    return out_root / ".mmh_archive_ledger.json"


def load_account_ledger(ledger_path: Path | None) -> tuple[set[str], set[int]]:
    """Load persisted archived post IDs and IG integer timestamps from a ledger JSON file."""
    ids: set[str] = set()
    timestamps: set[int] = set()
    if ledger_path is None or not ledger_path.is_file():
        return ids, timestamps
    try:
        data = json.loads(ledger_path.read_text(encoding="utf-8"))
    except Exception:
        return ids, timestamps
    if not isinstance(data, dict):
        return ids, timestamps
    for raw_id in data.get("ids") or []:
        s = str(raw_id or "").strip()
        if s:
            ids.add(s)
    for raw_ts in data.get("timestamps") or []:
        if isinstance(raw_ts, (int, float)) and not isinstance(raw_ts, bool) and raw_ts > 0:
            timestamps.add(int(raw_ts))
    return ids, timestamps


def record_account_ledger(
    ledger_path: Path | None,
    platform: str,
    username: str,
    new_ids: Iterable[str],
    new_timestamps: Iterable[int | float] = (),
) -> tuple[int, int]:
    """Merge newly archived IDs/timestamps into the persistent JSON ledger atomically."""
    if ledger_path is None:
        return 0, 0
    clean_ids = {str(x).strip() for x in (new_ids or ()) if str(x or "").strip()}
    clean_ts = {
        int(t)
        for t in (new_timestamps or ())
        if isinstance(t, (int, float)) and not isinstance(t, bool) and t > 0
    }
    if not clean_ids and not clean_ts:
        return 0, 0

    old_ids, old_ts = load_account_ledger(ledger_path)
    added_ids = len(clean_ids - old_ids)
    added_ts = len(clean_ts - old_ts)
    if added_ids == 0 and added_ts == 0 and ledger_path.is_file():
        return 0, 0

    merged_ids = sorted(old_ids | clean_ids)
    merged_ts = sorted(old_ts | clean_ts)
    payload = {
        "schema_version": 1,
        "tool": "MediaManifestHub",
        "platform": platform,
        "username": username,
        "ids": merged_ids,
        "timestamps": merged_ts,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    ledger_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = ledger_path.with_name(f"{ledger_path.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, ledger_path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
    return added_ids, added_ts


def _sanitize_ledger_slug(raw: str, max_len: int = 36) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f\s]+', "_", (raw or "").strip())
    cleaned = re.sub(r"_+", "_", cleaned).strip(" ._")
    return cleaned[:max_len].strip(" ._")


def build_smart_ledger_filename(platform: str, username: str, manifest: dict | None = None) -> str:
    """Build a human-friendly ledger filename based on platform, author, collection, or board."""
    plat = str(platform or "instagram").strip().lower()
    if plat == "ig":
        plat = "instagram"
    elif plat == "twitter":
        plat = "x"
    elif plat == "pin":
        plat = "pinterest"

    short_plat = "ig" if plat == "instagram" else plat
    safe_user = _sanitize_ledger_slug(username, 32) or f"{short_plat}_user"
    data = manifest if isinstance(manifest, dict) else {}
    mode = str(data.get("archive_mode") or "").strip().lower()
    posts = [p for p in (data.get("posts") or []) if isinstance(p, dict)]

    if plat == "instagram":
        is_saved = mode == "saved" or (
            posts and all("saved" in (p.get("sources") or []) and "post" not in (p.get("sources") or []) and "reel" not in (p.get("sources") or []) for p in posts)
        )
        if is_saved:
            cols = sorted({str(p.get("collection_name") or "").strip() for p in posts if str(p.get("collection_name") or "").strip()})
            if len(cols) == 1:
                col_slug = _sanitize_ledger_slug(cols[0], 32)
                if col_slug:
                    return f"ig_{safe_user}_saved_{col_slug}_ledger.json"
            return f"ig_{safe_user}_saved_ledger.json"
        return f"ig_{safe_user}_ledger.json"

    if plat == "x":
        if mode == "likes":
            return "x_likes_ledger.json" if safe_user.lower() in ("likes", "x_likes") else f"x_{safe_user}_likes_ledger.json"
        if mode in ("bookmarks", "bookmark", "saved"):
            cols = sorted({
                str(p.get("collection_name") or p.get("folder_name") or "").strip()
                for p in posts
                if str(p.get("collection_name") or p.get("folder_name") or "").strip()
                and str(p.get("collection_name") or p.get("folder_name") or "").strip().lower() != "all_bookmarks"
            })
            if len(cols) == 1:
                col_slug = _sanitize_ledger_slug(cols[0], 32)
                if col_slug:
                    return f"x_bookmarks_{col_slug}_ledger.json"
            return "x_bookmarks_ledger.json" if safe_user.lower() in ("bookmarks", "all_bookmarks") else f"x_{safe_user}_bookmarks_ledger.json"
        return f"x_{safe_user}_ledger.json"

    if plat == "pinterest":
        boards = set()
        for p in posts:
            bp = p.get("board_path")
            if isinstance(bp, list) and bp:
                bstr = "_".join(str(x).strip() for x in bp if str(x).strip())
            else:
                bstr = str(p.get("board_name") or p.get("collection_name") or "").strip()
            if bstr:
                boards.add(bstr)
        if len(boards) == 1:
            b_slug = _sanitize_ledger_slug(next(iter(boards)), 36)
            if b_slug:
                return f"pinterest_{safe_user}_{b_slug}_ledger.json"
        return f"pinterest_{safe_user}_ledger.json"

    if plat == "pixiv":
        if mode == "bookmarks" or safe_user.lower() == "bookmarks":
            return "pixiv_bookmarks_ledger.json" if safe_user.lower() == "bookmarks" else f"pixiv_{safe_user}_bookmarks_ledger.json"
        return f"pixiv_{safe_user}_ledger.json"

    return f"{short_plat}_{safe_user}_ledger.json"


def sync_smart_ledger_copy(
    ledger_path: Path | None,
    out_root: Path,
    platform: str,
    username: str,
    manifest_path: Path | None = None,
) -> Path | None:
    """Auto-write a smart-named portable ledger JSON inside the download folder alongside media."""
    if ledger_path is None or not ledger_path.is_file():
        return None
    manifest_obj = None
    if manifest_path is not None and manifest_path.is_file():
        try:
            manifest_obj = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception:
            manifest_obj = None
    fname = build_smart_ledger_filename(platform, username, manifest_obj)
    dest = out_root / fname
    if dest.resolve() == ledger_path.resolve():
        return dest
    try:
        l_ids, l_ts = load_account_ledger(ledger_path)
        if not l_ids and not l_ts:
            return None
        record_account_ledger(dest, platform, username, l_ids, l_ts)
        return dest
    except Exception:
        return None


def clear_account_ledger(ledger_path: Path | None) -> bool:
    """Remove a per-account ledger file so future runs re-check against current disk files."""
    if ledger_path is None or not ledger_path.is_file():
        return False
    try:
        ledger_path.unlink()
        return True
    except OSError:
        return False


def export_ledger_bundle(
    ledger_dir: Path,
    filter_platform: str = "",
    filter_username: str = "",
) -> dict:
    """Export all (or one account's) per-account ledgers in _ledger/ into a portable JSON bundle."""
    accounts: dict[str, dict] = {}
    want_key = ""
    if filter_platform and filter_username:
        want_key = f"{filter_platform.strip().lower()}:{_safe_ledger_user(filter_username).lower()}"
    if ledger_dir.is_dir():
        for fp in sorted(ledger_dir.glob("*.json")):
            try:
                raw = json.loads(fp.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(raw, dict):
                continue
            plat = str(raw.get("platform") or "").strip().lower()
            user = str(raw.get("username") or "").strip()
            if plat not in VALID_LEDGER_PLATFORMS or not user:
                continue
            key = f"{plat}:{_safe_ledger_user(user).lower()}"
            if want_key and key != want_key:
                continue
            ids = sorted({str(x).strip() for x in (raw.get("ids") or []) if str(x or "").strip()})
            tss = sorted({
                int(t) for t in (raw.get("timestamps") or [])
                if isinstance(t, (int, float)) and not isinstance(t, bool) and t > 0
            })
            if not ids and not tss:
                continue
            accounts[key] = {
                "platform": plat,
                "username": user,
                "ids": ids,
                "timestamps": tss,
                "updated_at": raw.get("updated_at") or "",
            }
    return {
        "schema_version": 1,
        "tool": "MediaManifestHub",
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "accounts": accounts,
    }


def import_ledger_bundle(ledger_dir: Path, payload: dict) -> dict:
    """Merge an exported multi-account or single-account ledger JSON into _ledger/."""
    if not isinstance(payload, dict):
        return {"accounts_imported": 0, "ids_added": 0, "timestamps_added": 0}

    candidates: list[dict] = []
    if isinstance(payload.get("accounts"), dict):
        for val in payload["accounts"].values():
            if isinstance(val, dict):
                candidates.append(val)
    elif payload.get("platform") and payload.get("username"):
        candidates.append(payload)

    accounts_imported = 0
    total_ids_added = 0
    total_ts_added = 0
    ledger_dir.mkdir(parents=True, exist_ok=True)
    for ent in candidates:
        plat = str(ent.get("platform") or "").strip().lower()
        if plat == "ig":
            plat = "instagram"
        elif plat == "twitter":
            plat = "x"
        elif plat == "pin":
            plat = "pinterest"
        user = str(ent.get("username") or "").strip()
        if plat not in VALID_LEDGER_PLATFORMS or not user or ".." in user or "/" in user or "\\" in user:
            continue
        safe_u = _safe_ledger_user(user, f"{plat}_user")
        lpath = ledger_dir / f"{plat}_{safe_u}.json"
        add_i, add_t = record_account_ledger(
            lpath,
            plat,
            safe_u,
            ent.get("ids") or [],
            ent.get("timestamps") or [],
        )
        accounts_imported += 1
        total_ids_added += add_i
        total_ts_added += add_t

    return {
        "accounts_imported": accounts_imported,
        "ids_added": total_ids_added,
        "timestamps_added": total_ts_added,
    }


def render_media_gallery_html(
    *,
    platform: str,
    account: str,
    items: list[dict],
    lang: str = "zh",
) -> str:
    """Render a self-contained offline gallery.html with time/author sort and filters.

    Used by Instagram (--save-captions) and Pinterest (--save-metadata) so users can browse
    archived media chronologically, by author, or by collection/board even without disk mtime.
    """
    init_lang = "zh" if lang == "zh" else "en"
    payload = {
        "platform": platform,
        "account": account,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "items": items,
    }
    safe_json = json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")
    title_prefix = "📷 Instagram" if platform == "instagram" else "📌 Pinterest"

    return f"""<!doctype html>
<html lang="{init_lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>{html.escape(title_prefix)} — {html.escape(account)}</title>
  <style>
    :root {{ --bg:#0b1120; --panel:#0f172a; --card:#111827; --text:#e2e8f0; --muted:#94a3b8; --border:#1e293b; --accent:#0284c7; }}
    body.light {{ --bg:#f1f5f9; --panel:#ffffff; --card:#ffffff; --text:#0f172a; --muted:#64748b; --border:#cbd5e1; --accent:#0284c7; }}
    * {{ box-sizing:border-box; }}
    body {{ margin:0; background:var(--bg); color:var(--text); font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans SC",sans-serif; }}
    header {{ position:sticky; top:0; z-index:20; background:var(--panel); border-bottom:1px solid var(--border); padding:10px 16px; display:flex; flex-wrap:wrap; align-items:center; gap:8px; }}
    header h1 {{ margin:0; font-size:15.5px; margin-right:auto; }}
    button, select, input[type="search"] {{ background:var(--card); color:var(--text); border:1px solid var(--border); border-radius:8px; padding:5px 10px; font-size:12.5px; cursor:pointer; }}
    input[type="search"] {{ cursor:text; min-width:170px; }}
    button.active {{ background:var(--accent); border-color:var(--accent); color:#fff; font-weight:600; }}
    .stats {{ font-size:12px; color:var(--muted); }}
    main.grid {{ max-width:1360px; margin:16px auto; padding:0 16px 40px; display:grid; grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); gap:13px; }}
    main.list {{ max-width:820px; margin:16px auto; padding:0 16px 40px; display:flex; flex-direction:column; gap:14px; }}
    .tile {{ background:var(--card); border:1px solid var(--border); border-radius:11px; overflow:hidden; display:flex; flex-direction:column; transition:border-color .14s; }}
    .tile:hover {{ border-color:var(--accent); }}
    .thumb {{ position:relative; aspect-ratio:1/1; background:#020617; cursor:pointer; overflow:hidden; }}
    main.list .thumb {{ aspect-ratio:auto; max-height:70vh; display:flex; justify-content:center; }}
    .thumb img, .thumb video {{ width:100%; height:100%; object-fit:cover; display:block; }}
    main.list .thumb img, main.list .thumb video {{ width:auto; max-width:100%; max-height:68vh; object-fit:contain; }}
    .badges {{ position:absolute; top:7px; right:7px; display:flex; gap:4px; }}
    .badge {{ background:rgba(0,0,0,.78); color:#fff; font-size:10.5px; font-weight:600; padding:2px 6px; border-radius:5px; }}
    .meta {{ padding:9px 11px; display:flex; flex-direction:column; gap:4px; }}
    .title {{ font-size:12.5px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }}
    main.list .title {{ white-space:pre-wrap; font-weight:400; font-size:13.5px; }}
    .sub {{ font-size:11.5px; color:var(--muted); display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap; }}
    .sub a {{ color:#38bdf8; text-decoration:none; }}
    #lb {{ position:fixed; inset:0; z-index:100; background:rgba(2,6,23,.92); display:none; align-items:center; justify-content:center; flex-direction:column; gap:10px; padding:20px; }}
    #lb.open {{ display:flex; }}
    #lbBody {{ display:flex; flex-direction:column; align-items:center; gap:10px; max-width:92vw; max-height:80vh; overflow:auto; }}
    #lbBody img, #lbBody video {{ width:auto; height:auto; max-width:90vw; max-height:76vh; object-fit:contain; border-radius:8px; background:#000; }}
    .lb-bar {{ display:flex; gap:10px; align-items:center; color:#cbd5e1; font-size:12.5px; }}
  </style>
</head>
<body>
  <header>
    <h1>{html.escape(title_prefix)} · {html.escape(account)}</h1>
    <button id="btnGrid" class="active" type="button"></button>
    <button id="btnList" type="button"></button>
    <select id="sortSel"></select>
    <select id="authorSel"></select>
    <select id="groupSel"></select>
    <select id="monthSel"></select>
    <input id="qBox" type="search" />
    <span id="statsEl" class="stats"></span>
    <button id="themeBtn" type="button">🌓</button>
    <button id="langBtn" type="button"></button>
  </header>
  <main id="root" class="grid"></main>
  <div id="lb">
    <div id="lbBody"></div>
    <div class="lb-bar">
      <button id="lbPrev" type="button">←</button>
      <span id="lbMeta"></span>
      <button id="lbNext" type="button">→</button>
      <button id="lbClose" type="button">✕</button>
    </div>
  </div>
  <script>
    const ARCHIVE = {safe_json};
    const I18N = {{
      zh: {{
        grid: '⊞ 网格', list: '☰ 列表',
        sNew: '最新发布优先', sOld: '最早发布优先', sAuthor: '按作者归类排序', sGroup: '按分组/画板排序',
        allAuthors: '全部作者', allGroups: '全部分组', allMonths: '全部日期',
        searchPh: '搜索文案 / 作者 / 分组 / ID...', stats: (v, t) => `${{v}} / ${{t}} 项`,
        orig: '原帖 ↗', langBtn: 'EN',
      }},
      en: {{
        grid: '⊞ Grid', list: '☰ List',
        sNew: 'Newest first', sOld: 'Oldest first', sAuthor: 'By Author (A→Z)', sGroup: 'By Folder/Board (A→Z)',
        allAuthors: 'All Authors', allGroups: 'All Groups', allMonths: 'All Dates',
        searchPh: 'Search text / author / board / ID...', stats: (v, t) => `${{v}} / ${{t}} items`,
        orig: 'Source ↗', langBtn: '中文',
      }},
    }};
    const state = {{ lang: {json.dumps(init_lang)}, view: 'grid', sort: 'new', author: '', group: '', month: '', q: '', vis: [], lbIdx: -1 }};
    const $ = (s) => document.querySelector(s);
    const t = () => I18N[state.lang] || I18N.en;
    const enc = (p) => './' + String(p || '').split('/').map(encodeURIComponent).join('/');
    const fmtDate = (ts) => (typeof ts === 'number' && ts > 0) ? new Date(ts * 1000).toISOString().slice(0, 10) : '';

    function buildSelects() {{
      const tr = t();
      $('#btnGrid').textContent = tr.grid;
      $('#btnList').textContent = tr.list;
      $('#qBox').placeholder = tr.searchPh;
      $('#langBtn').textContent = tr.langBtn;

      const sortSel = $('#sortSel');
      sortSel.innerHTML = '';
      for (const [v, k] of [['new', 'sNew'], ['old', 'sOld'], ['author', 'sAuthor'], ['group', 'sGroup']]) {{
        const o = document.createElement('option'); o.value = v; o.textContent = tr[k]; sortSel.appendChild(o);
      }}
      sortSel.value = state.sort;

      const authors = new Map();
      const groups = new Map();
      const months = new Map();
      for (const it of ARCHIVE.items || []) {{
        if (it.author) authors.set(it.author, (authors.get(it.author) || 0) + 1);
        if (it.group) groups.set(it.group, (groups.get(it.group) || 0) + 1);
        const ym = fmtDate(it.taken_at).slice(0, 7);
        if (ym) months.set(ym, (months.get(ym) || 0) + 1);
      }}

      const aSel = $('#authorSel'); aSel.innerHTML = '';
      const ao0 = document.createElement('option'); ao0.value = ''; ao0.textContent = `${{tr.allAuthors}} (${{authors.size}})`; aSel.appendChild(ao0);
      for (const a of Array.from(authors.keys()).sort((x, y) => x.localeCompare(y))) {{
        const o = document.createElement('option'); o.value = a; o.textContent = `${{a}} (${{authors.get(a)}})`; aSel.appendChild(o);
      }}
      aSel.value = state.author;
      aSel.style.display = authors.size > 0 ? '' : 'none';

      const gSel = $('#groupSel'); gSel.innerHTML = '';
      const go0 = document.createElement('option'); go0.value = ''; go0.textContent = `${{tr.allGroups}} (${{groups.size}})`; gSel.appendChild(go0);
      for (const g of Array.from(groups.keys()).sort((x, y) => x.localeCompare(y))) {{
        const o = document.createElement('option'); o.value = g; o.textContent = `${{g}} (${{groups.get(g)}})`; gSel.appendChild(o);
      }}
      gSel.value = state.group;
      gSel.style.display = groups.size > 0 ? '' : 'none';

      const mSel = $('#monthSel'); mSel.innerHTML = '';
      const mo0 = document.createElement('option'); mo0.value = ''; mo0.textContent = tr.allMonths; mSel.appendChild(mo0);
      for (const m of Array.from(months.keys()).sort().reverse()) {{
        const o = document.createElement('option'); o.value = m; o.textContent = `${{m}} (${{months.get(m)}})`; mSel.appendChild(o);
      }}
      mSel.value = state.month;
    }}

    function render() {{
      buildSelects();
      const q = state.q.trim().toLowerCase();
      const vis = (ARCHIVE.items || []).filter((it) => {{
        if (state.author && it.author !== state.author) return false;
        if (state.group && it.group !== state.group) return false;
        if (state.month && fmtDate(it.taken_at).slice(0, 7) !== state.month) return false;
        if (q) {{
          const hay = [it.id, it.author, it.group, it.title, it.text].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }}
        return true;
      }});
      if (state.sort === 'new') vis.sort((a, b) => (b.taken_at || 0) - (a.taken_at || 0));
      else if (state.sort === 'old') vis.sort((a, b) => (a.taken_at || 0) - (b.taken_at || 0));
      else if (state.sort === 'author') vis.sort((a, b) => String(a.author || '').localeCompare(String(b.author || '')) || (b.taken_at || 0) - (a.taken_at || 0));
      else if (state.sort === 'group') vis.sort((a, b) => String(a.group || '').localeCompare(String(b.group || '')) || (b.taken_at || 0) - (a.taken_at || 0));

      state.vis = vis;
      $('#statsEl').textContent = t().stats(vis.length, (ARCHIVE.items || []).length);
      const root = $('#root');
      root.className = state.view;
      root.innerHTML = '';
      const frag = document.createDocumentFragment();
      vis.forEach((it, idx) => {{
        const card = document.createElement('div'); card.className = 'tile';
        const files = it.files || [];
        if (files.length > 0) {{
          const th = document.createElement('div'); th.className = 'thumb';
          th.onclick = () => openLb(idx);
          const f0 = files[0];
          const isVid = f0.type === 'video' || /\\.(?:mp4|mov|webm)$/i.test(f0.rel || '');
          const el = document.createElement(isVid ? 'video' : 'img');
          el.src = enc(f0.rel);
          if (isVid) {{ el.muted = true; el.preload = 'metadata'; if (state.view === 'list') el.controls = true; }}
          else el.loading = 'lazy';
          th.appendChild(el);
          const bd = document.createElement('div'); bd.className = 'badges';
          if (files.length > 1) {{ const s = document.createElement('span'); s.className = 'badge'; s.textContent = `${{files.length}}p`; bd.appendChild(s); }}
          if (isVid) {{ const s = document.createElement('span'); s.className = 'badge'; s.textContent = '▶ Video'; bd.appendChild(s); }}
          th.appendChild(bd);
          card.appendChild(th);
        }}
        const meta = document.createElement('div'); meta.className = 'meta';
        const tl = document.createElement('div'); tl.className = 'title'; tl.textContent = it.title || it.text || it.id;
        const sub = document.createElement('div'); sub.className = 'sub';
        const s1 = document.createElement('span'); s1.textContent = [it.author, it.group, fmtDate(it.taken_at)].filter(Boolean).join(' · ');
        sub.appendChild(s1);
        if (it.url) {{
          const a = document.createElement('a'); a.href = it.url; a.target = '_blank'; a.rel = 'noreferrer'; a.textContent = t().orig;
          sub.appendChild(a);
        }}
        meta.append(tl, sub);
        card.appendChild(meta);
        frag.appendChild(card);
      }});
      root.appendChild(frag);
    }}

    function openLb(idx) {{
      if (idx < 0 || idx >= state.vis.length) return;
      state.lbIdx = idx;
      const it = state.vis[idx];
      const body = $('#lbBody'); body.innerHTML = '';
      for (const f of it.files || []) {{
        const isVid = f.type === 'video' || /\\.(?:mp4|mov|webm)$/i.test(f.rel || '');
        const el = document.createElement(isVid ? 'video' : 'img');
        el.src = enc(f.rel);
        if (isVid) {{ el.controls = true; el.autoplay = true; }}
        body.appendChild(el);
      }}
      $('#lbMeta').textContent = `${{idx + 1}} / ${{state.vis.length}} · ${{it.author || it.id}} · ${{fmtDate(it.taken_at)}}`;
      $('#lb').classList.add('open');
    }}

    $('#btnGrid').onclick = () => {{ state.view = 'grid'; $('#btnGrid').classList.add('active'); $('#btnList').classList.remove('active'); render(); }};
    $('#btnList').onclick = () => {{ state.view = 'list'; $('#btnList').classList.add('active'); $('#btnGrid').classList.remove('active'); render(); }};
    $('#sortSel').onchange = (e) => {{ state.sort = e.target.value; render(); }};
    $('#authorSel').onchange = (e) => {{ state.author = e.target.value; render(); }};
    $('#groupSel').onchange = (e) => {{ state.group = e.target.value; render(); }};
    $('#monthSel').onchange = (e) => {{ state.month = e.target.value; render(); }};
    $('#qBox').oninput = (e) => {{ state.q = e.target.value; render(); }};
    $('#themeBtn').onclick = () => document.body.classList.toggle('light');
    $('#langBtn').onclick = () => {{ state.lang = state.lang === 'zh' ? 'en' : 'zh'; render(); }};
    $('#lbClose').onclick = () => $('#lb').classList.remove('open');
    $('#lb').onclick = (e) => {{ if (e.target.id === 'lb') $('#lb').classList.remove('open'); }};
    $('#lbPrev').onclick = () => openLb((state.lbIdx - 1 + state.vis.length) % state.vis.length);
    $('#lbNext').onclick = () => openLb((state.lbIdx + 1) % state.vis.length);
    document.addEventListener('keydown', (e) => {{
      if (!$('#lb').classList.contains('open')) return;
      if (e.key === 'Escape') $('#lb').classList.remove('open');
      else if (e.key === 'ArrowLeft') openLb((state.lbIdx - 1 + state.vis.length) % state.vis.length);
      else if (e.key === 'ArrowRight') openLb((state.lbIdx + 1) % state.vis.length);
    }});
    render();
  </script>
</body>
</html>"""
