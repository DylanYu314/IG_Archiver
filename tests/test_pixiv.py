#!/usr/bin/env python3
"""Automated test suite for M3.5 Pixiv Archiver.

Covers:
1. userscript/pixiv-archiver.user.js (via Node --check + vm harness):
   - zh/en I18N parity
   - Route parsing (artist profile, /en/ locale prefix, bookmarks artworks/novels/collections, rest=show|hide)
   - PHP empty-array map handling (extractPhpMapKeys)
   - Artwork/Manga/Ugoira/Novel parsing + numeric-ID isMasked deleted/private work detection
   - Pages/Ugoira/Novel hydration helpers + incremental defaults OFF + bookmark order preservation
2. downloader/pixiv_download.py (via local mock HTTP server):
   - Mandatory Referer: https://www.pixiv.net/ header verification
   - Real ZIP Ugoira download + real ffmpeg MP4 encoding (with odd-dimension 15x15 PNG frames!)
   - Category subfolder sorting (illustrations/, manga/, ugoira/, novels/) + --group-by-tag
   - Novel archive generation (novel.md + offline index.html + assets/ + Pixiv markup conversion)
   - works.md metadata index & deleted_works.md trace report (Danbooru/Gelbooru/Wayback/Google)
   - Disk-truth deduplication, delete-and-recover, --force, --only-codes, --dry-run, [HUB_SUMMARY]
3. serve.py v3.4 & picker/index.html E2E:
   - Real pixiv_download.py output -> GET /api/known-ids & POST /api/local-status
   - GET /api/pixiv-img strict host allowlist (blocks non-pximg.net SSRF with 403)
   - POST /api/download dry-run routing for platform=pixiv
   - picker/index.html Node vm test with sample_pixiv_manifest_v3.json (tabs, filters, modal tags & trace links)
"""

import io
import json
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zipfile
import zlib
from http.server import BaseHTTPRequestHandler, HTTPServer, ThreadingHTTPServer
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DOWNLOADER_DIR = REPO_ROOT / "downloader"
PIXIV_USERSCRIPT = REPO_ROOT / "userscript" / "pixiv-archiver.user.js"
PIXIV_FIXTURE = REPO_ROOT / "tests" / "fixtures" / "sample_pixiv_manifest_v3.json"
PICKER_HTML = REPO_ROOT / "picker" / "index.html"

sys.path.insert(0, str(DOWNLOADER_DIR))
import pixiv_download  # noqa: E402
import serve  # noqa: E402


def make_solid_png(width: int, height: int, rgb: tuple[int, int, int]) -> bytes:
    """Create a valid minimal RGB PNG using Python stdlib only (supports odd sizes!)."""
    raw_row = b"\x00" + bytes(rgb) * width
    raw = raw_row * height

    def chunk(ctype: bytes, data: bytes) -> bytes:
        c = ctype + data
        return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


def make_ugoira_zip() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as zf:
        # Odd dimensions (15x15) intentionally test ffmpeg libx264 pad=ceil(iw/2)*2 filter!
        zf.writestr("000000.png", make_solid_png(15, 15, (220, 40, 80)))
        zf.writestr("000001.png", make_solid_png(15, 15, (40, 150, 240)))
    return buf.getvalue()


PNG_BYTES = make_solid_png(16, 16, (30, 144, 255))
UGOIRA_ZIP_BYTES = make_ugoira_zip()
SEEN_REFERERS: list[str] = []


class MockPixivCdnHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        ref = self.headers.get("Referer") or ""
        SEEN_REFERERS.append(ref)
        if "pixiv.net" not in ref:
            self.send_response(403)
            self.end_headers()
            return
        if self.path.endswith(".zip"):
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Length", str(len(UGOIRA_ZIP_BYTES)))
            self.end_headers()
            self.wfile.write(UGOIRA_ZIP_BYTES)
            return
        if self.path.endswith(".png") or self.path.endswith(".jpg"):
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(PNG_BYTES)))
            self.end_headers()
            self.wfile.write(PNG_BYTES)
            return
        self.send_response(404)
        self.end_headers()


def parse_hub_summary(stdout: str) -> dict | None:
    for line in stdout.splitlines():
        if line.startswith("[HUB_SUMMARY] "):
            return json.loads(line[len("[HUB_SUMMARY] ") :])
    return None


def http_json(url: str, method: str = "GET", payload: dict | None = None, headers: dict | None = None):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req_headers = dict(headers or {})
    if data is not None:
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            body = resp.read().decode("utf-8")
            return resp.status, dict(resp.headers), json.loads(body) if body else None
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(body) if body else None
        except Exception:
            parsed = body
        return e.code, dict(e.headers), parsed


class TestPixivUserscript(unittest.TestCase):
    def test_pixiv_userscript_via_node_vm(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")

        chk = subprocess.run([node, "--check", str(PIXIV_USERSCRIPT)], capture_output=True, text=True)
        self.assertEqual(chk.returncode, 0, f"Syntax error in pixiv-archiver.user.js:\n{chk.stderr}")

        with tempfile.TemporaryDirectory() as td:
            harness = Path(td) / "test_pixiv_us.mjs"
            harness.write_text(
                f"""
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync({json.dumps(str(PIXIV_USERSCRIPT))}, 'utf8');
let exposed = null;
const stubEl = () => {{
  const el = {{
    style: {{ setProperty() {{}} }},
    dataset: {{}},
    childElementCount: 0,
    options: [],
    appendChild(c) {{ el.childElementCount++; el.options.push(c); }},
    append(...a) {{ el.childElementCount += a.length; }},
    addEventListener() {{}},
    textContent: '',
    innerHTML: '',
    value: '',
  }};
  return el;
}};

const sandbox = {{
  console,
  URL,
  URLSearchParams,
  Blob: class {{}},
  FileReader: class {{}},
  setTimeout: () => 0,
  clearTimeout: () => {{}},
  setInterval: () => 0,
  localStorage: {{ getItem: () => null, setItem: () => {{}} }},
  navigator: {{ language: 'zh-CN' }},
  location: {{
    href: 'https://www.pixiv.net/users/36017310/bookmarks/artworks?rest=show',
    pathname: '/users/36017310/bookmarks/artworks',
    search: '?rest=show',
    origin: 'https://www.pixiv.net',
  }},
  document: {{
    body: stubEl(),
    addEventListener: () => {{}},
    createElement: () => stubEl(),
  }},
  fetch: () => Promise.resolve({{ ok: true, json: () => Promise.resolve({{ error: false, body: {{}} }}) }}),
  __PIXIV_ARCHIVER_EXPOSE__: (api) => {{ exposed = api; }},
}};
sandbox.window = sandbox;
sandbox.unsafeWindow = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src, sandbox);

if (!exposed) throw new Error('__PIXIV_ARCHIVER_EXPOSE__ not called');
const {{
  I18N,
  state,
  parsePixivRoute,
  extractPhpMapKeys,
  parseArtworkSummary,
  applyArtworkPages,
  applyUgoiraMeta,
  parseNovelSummary,
  applyNovelDetail,
  shouldStopIncrementalPage,
  getFilteredBookmarkItems,
  buildManifestPayload,
}} = exposed;

// 1. I18N parity & incremental default OFF
const zhK = Object.keys(I18N.zh).sort();
const enK = Object.keys(I18N.en).sort();
if (JSON.stringify(zhK) !== JSON.stringify(enK)) throw new Error('Pixiv I18N mismatch');
if (state.opts.incremental !== false) throw new Error('incremental must default to false');

// 2. Route parsing (including /en/ prefix, bookmarks artworks/novels/collections, rest=hide)
const rA = parsePixivRoute('/users/58145530/illustrations');
if (rA.pageType !== 'artist' || rA.userId !== '58145530') throw new Error('Artist route failed');
const rB = parsePixivRoute('/en/users/36017310/bookmarks/artworks', '?rest=hide&tag=F');
if (rB.pageType !== 'bookmarks' || rB.rest !== 'hide' || rB.tag !== 'F') throw new Error('Bookmarks route failed: ' + JSON.stringify(rB));
const rC = parsePixivRoute('/users/36017310/bookmarks/collections', '?rest=show');
if (rC.pageType !== 'bookmarks' || rC.subTab !== 'collections') throw new Error('Collections route failed');

// 3. PHP empty-array quirk
if (extractPhpMapKeys([]).length !== 0) throw new Error('Empty PHP array should yield []');
if (extractPhpMapKeys({{ '116024336': null, '999': null }}).length !== 2) throw new Error('PHP map keys failed');

// 4. Normal artwork + pages + ugoira + novel + REAL numeric-ID isMasked work (94168952)
const masked = parseArtworkSummary({{
  id: 94168952,
  isMasked: true,
  maskReason: 'unknown',
  title: '-----',
  url: 'https://s.pximg.net/common/images/limit_unknown_360.png',
  bookmarkData: {{ id: '18389576907', private: false }},
}}, {{ isBookmark: true, rest: 'show', bookmarkOrder: 2 }});
if (!masked || !masked.is_masked || masked.id !== '94168952' || masked.media.length !== 0) {{
  throw new Error('Masked work parsing failed: ' + JSON.stringify(masked));
}}

const art = parseArtworkSummary({{
  id: '116024336',
  title: 'Winter',
  illustType: 0,
  pageCount: 2,
  tags: ['風景', '雪'],
  createDate: '2024-02-13T22:10:48+09:00',
  userId: '58145530',
  userName: '寒襟',
  url: 'https://i.pximg.net/c/250x250/thumb.jpg',
  bookmarkData: {{ id: '33405195149', private: false }},
}}, {{ isBookmark: true, rest: 'show', bookmarkOrder: 1, bookmarkTags: ['F'] }});
applyArtworkPages(art, [
  {{ urls: {{ original: 'https://i.pximg.net/img-original/p0.jpg', small: 'https://i.pximg.net/small/p0.jpg' }}, width: 2000, height: 1500 }},
  {{ urls: {{ original: 'https://i.pximg.net/img-original/p1.jpg', small: 'https://i.pximg.net/small/p1.jpg' }}, width: 2000, height: 1500 }},
]);
if (art.media.length !== 2 || art.needs_hydration !== false || art.bookmark_tags[0] !== 'F') {{
  throw new Error('Artwork pages hydration failed');
}}

const ug = parseArtworkSummary({{
  id: '88565879',
  title: 'Loop',
  illustType: 2,
  url: 'https://i.pximg.net/thumb.jpg',
  bookmarkData: {{ id: '33405195100', private: true }},
}}, {{ isBookmark: true, rest: 'hide', bookmarkOrder: 3 }});
applyUgoiraMeta(ug, {{
  originalSrc: 'https://i.pximg.net/img-zip-ugoira/88565879.zip',
  mime_type: 'image/jpeg',
  frames: [{{ file: '000000.jpg', delay: 90 }}],
}});
if (ug.category !== 'ugoira' || ug.media[0].type !== 'ugoira' || ug.media[0].frames.length !== 1) {{
  throw new Error('Ugoira hydration failed');
}}

const nov = parseNovelSummary({{
  id: '22334455',
  title: 'Story 1',
  tags: ['小説'],
  createDate: '2024-01-01T00:00:00+09:00',
}}, {{ isBookmark: true, rest: 'show', bookmarkOrder: 4 }});
applyNovelDetail(nov, {{
  content: '[chapter:One]\\nText [uploadedimage:777]',
  coverUrl: 'https://i.pximg.net/cover.jpg',
  textEmbeddedImages: {{ '777': {{ urls: {{ original: 'https://i.pximg.net/inline777.png' }} }} }},
}});
if (nov.media.length !== 2 || !nov.novel_content.includes('[chapter:One]')) {{
  throw new Error('Novel detail hydration failed');
}}

// 5. Filtering by public/private & manifest bookmark order preservation
state.bookmarkItems.set(art.id, art);
state.bookmarkItems.set(masked.id, masked);
state.bookmarkItems.set(ug.id, ug);
state.bookmarkItems.set(nov.id, nov);

state.opts.restPublic = true; state.opts.restPrivate = false;
if (getFilteredBookmarkItems().size !== 3) throw new Error('Public-only filter failed');
state.opts.restPrivate = true;
if (getFilteredBookmarkItems().size !== 4) throw new Error('Public+Private filter failed');

const {{ payload }} = buildManifestPayload('bookmarks');
if (payload.platform !== 'pixiv' || payload.posts[0].id !== '116024336' || payload.posts[1].id !== '94168952') {{
  throw new Error('Bookmark chronological order not preserved: ' + payload.posts.map(p => p.id));
}}

// 6. Incremental stop helper
if (shouldStopIncrementalPage(1, 3, 2) !== false || shouldStopIncrementalPage(2, 0, 2) !== true) {{
  throw new Error('shouldStopIncrementalPage failed');
}}

console.log('PIXIV_US_OK', JSON.stringify({{ i18nKeys: zhK.length }}));
""",
                encoding="utf-8",
            )
            run = subprocess.run([node, str(harness)], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, f"Pixiv userscript harness failed:\nSTDOUT: {run.stdout}\nSTDERR: {run.stderr}")
            self.assertIn("PIXIV_US_OK", run.stdout)


class TestPixivDownloaderAndServeE2E(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cdn = HTTPServer(("127.0.0.1", 0), MockPixivCdnHandler)
        cls.cdn_port = cls.cdn.server_address[1]
        cls.cdn_thread = threading.Thread(target=cls.cdn.serve_forever, daemon=True)
        cls.cdn_thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.cdn.shutdown()
        cls.cdn.server_close()

    def setUp(self):
        SEEN_REFERERS.clear()
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="pixiv_dl_test_"))
        self.orig_dl_dir = serve.DOWNLOADER_DIR
        serve.DOWNLOADER_DIR = self.tmp_dir

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), serve.build_handler(0))
        self.port = self.httpd.server_address[1]
        self.httpd.RequestHandlerClass = serve.build_handler(self.port)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.port}"

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        serve.DOWNLOADER_DIR = self.orig_dl_dir
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _write_manifest(self) -> Path:
        base = f"http://127.0.0.1:{self.cdn_port}"
        manifest = {
            "schema_version": 3,
            "platform": "pixiv",
            "username": "bookmarks_36017310",
            "archive_mode": "bookmarks",
            "posts": [
                {
                    "shortcode": "116024336",
                    "id": "116024336",
                    "category": "illust",
                    "taken_at": 1707830000,
                    "author_id": "778899",
                    "owner_username": "寒襟",
                    "original_author": "寒襟",
                    "title": "Snowy Shrine",
                    "tags": ["風景", "雪"],
                    "bookmark_tags": ["Wallpaper"],
                    "bookmark_private": False,
                    "sources": ["illust", "bookmark"],
                    "selected": True,
                    "media": [{"type": "image", "url": f"{base}/116024336_p0.png", "selected": True}],
                },
                {
                    "shortcode": "93980169",
                    "id": "93980169",
                    "category": "manga",
                    "taken_at": 1636275394,
                    "author_id": "112233",
                    "owner_username": "むかきん",
                    "original_author": "むかきん",
                    "title": "Comic 2p",
                    "tags": ["漫画"],
                    "bookmark_private": False,
                    "sources": ["manga", "bookmark"],
                    "selected": True,
                    "media": [
                        {"type": "image", "url": f"{base}/93980169_p0.png", "selected": True},
                        {"type": "image", "url": f"{base}/93980169_p1.png", "selected": True},
                    ],
                },
                {
                    "shortcode": "88565879",
                    "id": "88565879",
                    "category": "ugoira",
                    "taken_at": 1616208946,
                    "author_id": "445566",
                    "owner_username": "anim",
                    "original_author": "anim",
                    "title": "Odd-Dim Ugoira",
                    "tags": ["うごイラ"],
                    "bookmark_private": False,
                    "sources": ["ugoira", "bookmark"],
                    "selected": True,
                    "media": [
                        {
                            "type": "ugoira",
                            "url": f"{base}/88565879_ugoira.zip",
                            "frames": [
                                {"file": "000000.png", "delay": 100},
                                {"file": "000001.png", "delay": 120},
                            ],
                            "selected": True,
                        }
                    ],
                },
                {
                    "shortcode": "novel_22334455",
                    "id": "novel_22334455",
                    "novel_id": "22334455",
                    "work_kind": "novel",
                    "category": "novel",
                    "taken_at": 1700000000,
                    "author_id": "556677",
                    "owner_username": "storyteller",
                    "original_author": "storyteller",
                    "title": "Starlight",
                    "caption": "Intro",
                    "novel_content": "[chapter:Part 1]\nHello [rb:星 > ほし]\n[uploadedimage:777]\n[newpage]\nEnd.",
                    "tags": ["小説"],
                    "sources": ["novel", "bookmark"],
                    "selected": True,
                    "media": [
                        {"type": "image", "role": "cover", "url": f"{base}/cover.png", "selected": True},
                        {"type": "image", "role": "inline", "embedded_id": "777", "url": f"{base}/in777.png", "selected": True},
                    ],
                },
                {
                    "shortcode": "94168952",
                    "id": "94168952",
                    "category": "masked",
                    "is_masked": True,
                    "bookmark_id": "18389576907",
                    "bookmark_private": False,
                    "sources": ["masked", "bookmark"],
                    "selected": False,
                    "media": [],
                },
            ],
        }
        p = self.tmp_dir / "pixiv_manifest.json"
        p.write_text(json.dumps(manifest), encoding="utf-8")
        return p

    def test_full_pixiv_download_ugoira_mp4_novels_deleted_report_dedup_and_scanner(self):
        mf = self._write_manifest()
        out_dir = self.tmp_dir / "Pixiv" / "bookmarks_36017310"

        def run_cli(*extra):
            cmd = [
                sys.executable,
                str(DOWNLOADER_DIR / "pixiv_download.py"),
                str(mf),
                "--out-dir",
                str(out_dir),
                "--ugoira-format",
                "mp4",
                "--split-folders",
                "--save-metadata",
                "--lang",
                "en",
                *extra,
            ]
            return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")

        # 1. Dry run writes nothing
        r_dry = run_cli("--dry-run")
        self.assertEqual(r_dry.returncode, 0, r_dry.stderr)
        s_dry = parse_hub_summary(r_dry.stdout)
        self.assertTrue(s_dry["dry_run"])
        self.assertEqual(s_dry["pending"], 7)  # 1 illust + 2 manga + 2 novel imgs + 1 ugoira + 1 novel
        self.assertFalse((out_dir / "illustrations").exists())

        # 2. Real download: verifies Referer, illust/manga/ugoira(MP4!)/novels, works.md, deleted_works.md
        r1 = run_cli()
        self.assertEqual(r1.returncode, 0, f"STDERR:\n{r1.stderr}\nSTDOUT:\n{r1.stdout}")
        s1 = parse_hub_summary(r1.stdout)
        self.assertEqual(s1["failed"], 0, r1.stdout)
        self.assertEqual(s1["downloaded"], 6)  # 1 illust + 2 manga + 2 novel assets + 1 ugoira
        self.assertEqual(s1["novels_archived"], 1)
        self.assertEqual(s1["deleted_works"], 1)
        self.assertTrue(len(SEEN_REFERERS) >= 6 and all("pixiv.net" in r for r in SEEN_REFERERS))

        ill_files = list((out_dir / "illustrations").glob("*.png"))
        self.assertEqual(len(ill_files), 1)
        self.assertTrue(ill_files[0].name.startswith("778899_寒襟_2024-02-13_116024336"), ill_files[0].name)

        # Manga works must be grouped inside a dedicated per-work subfolder with author_id_author_date_pid
        manga_dirs = [p for p in (out_dir / "manga").iterdir() if p.is_dir()]
        self.assertEqual(len(manga_dirs), 1, list((out_dir / "manga").iterdir()))
        self.assertTrue(manga_dirs[0].name.startswith("112233_むかきん_2021-11-07_93980169"), manga_dirs[0].name)
        manga_pages = sorted(manga_dirs[0].glob("*.png"))
        self.assertEqual(len(manga_pages), 2)
        self.assertTrue(all(f.name.startswith("112233_むかきん_2021-11-07_93980169_p") for f in manga_pages))

        # Ugoira must be .mp4 if ffmpeg is installed, or .zip fallback (with author prefix in bookmarks)
        has_ffmpeg = shutil.which("ffmpeg") is not None
        if has_ffmpeg:
            mp4s = list((out_dir / "ugoira").glob("*_ugoira.mp4"))
            self.assertEqual(len(mp4s), 1, f"Expected MP4 ugoira, got: {list((out_dir / 'ugoira').iterdir())}")
            self.assertGreater(mp4s[0].stat().st_size, 0)
            self.assertTrue(mp4s[0].name.startswith("445566_anim_"), mp4s[0].name)
        else:
            self.assertEqual(len(list((out_dir / "ugoira").glob("*_ugoira.zip"))), 1)

        # Novel offline reader & markup rendering
        novel_dirs = list((out_dir / "novels").iterdir())
        self.assertEqual(len(novel_dirs), 1)
        self.assertTrue(novel_dirs[0].name.startswith("556677_storyteller_"), novel_dirs[0].name)
        nov_md = (novel_dirs[0] / "novel.md").read_text(encoding="utf-8")
        nov_html = (novel_dirs[0] / "index.html").read_text(encoding="utf-8")
        self.assertIn("## Part 1", nov_md)
        self.assertIn("星(ほし)", nov_md)
        self.assertIn("./assets/inline_777.png", nov_md)
        self.assertIn("<ruby>星<rt>ほし</rt></ruby>", nov_html)
        self.assertIn('<hr class="page-break" />', nov_html)

        # Metadata, archive_meta.json, gallery.html & deleted works trace report
        self.assertTrue((out_dir / "works.md").is_file())
        meta_path = out_dir / "archive_meta.json"
        gallery_path = out_dir / "gallery.html"
        self.assertTrue(meta_path.is_file())
        self.assertTrue(gallery_path.is_file())
        meta_json = json.loads(meta_path.read_text(encoding="utf-8"))
        self.assertEqual(meta_json["schema_version"], 1)
        self.assertEqual(meta_json["platform"], "pixiv")
        self.assertEqual(meta_json["total"], 4)
        by_id = {it["id"]: it for it in meta_json["items"]}
        self.assertEqual(by_id["116024336"]["tags"], ["風景", "雪"])
        self.assertEqual(by_id["116024336"]["bookmark_tags"], ["Wallpaper"])
        for it in meta_json["items"]:
            for rel in it["files"]:
                self.assertTrue((out_dir / rel).is_file(), f"Broken relative link in archive_meta.json: {rel}")

        # Verify gallery.html inline JS passes node --check
        node = shutil.which("node")
        if node:
            g_html = gallery_path.read_text(encoding="utf-8")
            m_js = re.search(r"<script>([\s\S]*?)</script>", g_html)
            self.assertIsNotNone(m_js)
            g_js = self.tmp_dir / "gallery_check.js"
            g_js.write_text(m_js.group(1), encoding="utf-8")
            chk = subprocess.run([node, "--check", str(g_js)], capture_output=True, text=True)
            self.assertEqual(chk.returncode, 0, f"gallery.html JS syntax error:\n{chk.stderr}")

        # Simulate future AI auto-tagger writing ai_tags -> re-run must preserve ai_tags!
        by_id["116024336"]["ai_tags"] = ["winter_shrine", "blue_sky"]
        meta_path.write_text(json.dumps(meta_json, ensure_ascii=False, indent=2), encoding="utf-8")

        del_txt = (out_dir / "deleted_works.md").read_text(encoding="utf-8")
        self.assertIn("94168952", del_txt)
        self.assertIn("danbooru.donmai.us/posts?tags=pixiv:94168952", del_txt)

        # 3. serve.py v3.4 disk-truth scanner recognizes ALL 4 archived work types!
        ck, _, rk = http_json(
            f"{self.base}/api/known-ids?platform=pixiv&username=bookmarks_36017310",
            headers={"Origin": "https://www.pixiv.net"},
        )
        self.assertEqual(ck, 200)
        found = set(rk["ids"])
        self.assertTrue({"116024336", "93980169", "88565879", "novel_22334455", "22334455"}.issubset(found), found)

        # 4. Second run skips all 6 files on disk AND preserves ai_tags in archive_meta.json!
        r2 = run_cli()
        s2 = parse_hub_summary(r2.stdout)
        self.assertEqual(s2["downloaded"], 0)
        self.assertEqual(s2["skipped"], 6)
        meta_after = json.loads(meta_path.read_text(encoding="utf-8"))
        by_id_after = {it["id"]: it for it in meta_after["items"]}
        self.assertEqual(by_id_after["116024336"]["ai_tags"], ["winter_shrine", "blue_sky"])

        # 5. Delete 1 illust -> immediately disappears from scanner & re-run restores ONLY that 1 file
        ill_file = next((out_dir / "illustrations").glob("*.png"))
        ill_file.unlink()
        self.assertNotIn("116024336", serve.scan_local_archive_ids("pixiv", "bookmarks_36017310"))
        r3 = run_cli()
        s3 = parse_hub_summary(r3.stdout)
        self.assertEqual(s3["downloaded"], 1)
        self.assertEqual(s3["skipped"], 5)

        # 6. --force & --only-codes
        r4 = run_cli("--force", "--only-codes", "116024336")
        s4 = parse_hub_summary(r4.stdout)
        self.assertEqual(s4["downloaded"], 1)

    def test_pixiv_img_proxy_blocks_non_pximg_ssrf_and_serve_routes_pixiv_dry_run(self):
        # 1. Proxy strictly rejects non-pximg hosts & http scheme
        for bad_url in (
            "https://evil.example.com/a.jpg",
            "http://i.pximg.net/img-original/a.jpg",
            "http://127.0.0.1:18765/api/health",
            "",
        ):
            q = urllib.parse.quote(bad_url, safe="")
            c, _, _ = http_json(f"{self.base}/api/pixiv-img?url={q}")
            self.assertEqual(c, 403, f"Expected 403 for {bad_url!r}, got {c}")

        # 2. Serve E2E dry-run download routing for Pixiv (using real DOWNLOADER_DIR)
        serve.DOWNLOADER_DIR = DOWNLOADER_DIR
        manifest = json.loads(PIXIV_FIXTURE.read_text(encoding="utf-8"))
        manifest["username"] = "smoke_pixiv_dryrun"
        c, _, r = http_json(
            f"{self.base}/api/download",
            method="POST",
            payload={
                "manifest": manifest,
                "options": {
                    "ugoira_format": "mp4",
                    "split_folders": True,
                    "save_metadata": True,
                    "dry_run": True,
                    "lang": "en",
                },
            },
            headers={"Origin": self.base},
        )
        self.assertEqual(c, 200)
        self.assertEqual(r["platform"], "pixiv")
        job_id = r["job_id"]
        final = None
        for _ in range(50):
            _, _, st = http_json(f"{self.base}/api/job/{job_id}?offset=0")
            if st["status"] != "running":
                final = st
                break
            time.sleep(0.1)
        self.assertIsNotNone(final)
        self.assertEqual(final["status"], "done")
        self.assertTrue(final["summary"]["dry_run"])
        self.assertEqual(list(DOWNLOADER_DIR.glob(f"*_hub_{job_id}_manifest.json")), [])


class TestPixivHubFrontend(unittest.TestCase):
    def test_picker_pixiv_tabs_filters_modal_and_options_via_node(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")

        html = PICKER_HTML.read_text(encoding="utf-8")
        script = re.search(r"<script>([\s\S]*?)</script>", html).group(1)

        with tempfile.TemporaryDirectory() as td:
            js_file = Path(td) / "picker.js"
            js_file.write_text(script, encoding="utf-8")
            harness = Path(td) / "test_pixiv_hub.mjs"
            harness.write_text(
                f"""
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync({json.dumps(str(js_file))}, 'utf8');
const stubEl = () => {{
  const el = {{
    style: {{ setProperty() {{}} }},
    dataset: {{}},
    className: '',
    childElementCount: 0,
    classList: {{ add() {{}}, remove() {{}}, toggle() {{}}, contains() {{ return false; }} }},
    options: [{{}}, {{}}, {{}}, {{}}, {{}}],
    appendChild() {{ el.childElementCount++; }},
    append(...a) {{ el.childElementCount += a.length; }},
    addEventListener() {{}},
    setAttribute() {{}},
    scrollIntoView() {{}},
    checked: false,
    value: 'mp4',
    innerHTML: '',
    textContent: '',
  }};
  return el;
}};
const elCache = new Map();
const getEl = (id) => {{ if (!elCache.has(id)) elCache.set(id, stubEl()); return elCache.get(id); }};
const sandbox = {{
  console,
  URL,
  URLSearchParams,
  Blob: class {{}},
  FileReader: class {{}},
  setTimeout: () => 0,
  clearTimeout: () => {{}},
  localStorage: {{ getItem: () => null, setItem: () => {{}} }},
  navigator: {{ language: 'zh-CN' }},
  location: {{ protocol: 'http:', search: '' }},
  history: {{ replaceState: () => {{}} }},
  document: {{
    documentElement: {{ lang: 'zh-CN' }},
    title: '',
    body: stubEl(),
    querySelector: (s) => getEl(s),
    querySelectorAll: () => [],
    createElement: () => stubEl(),
    createDocumentFragment: () => stubEl(),
  }},
}};
vm.createContext(sandbox);
vm.runInContext(src + `\\n;globalThis.__P__ = {{ state, loadManifestObject, getVisiblePosts, openModal, collectDownloadOptions, resolvePreviewUrl }};`, sandbox);
const P = sandbox.__P__;

const fix = JSON.parse(fs.readFileSync({json.dumps(str(PIXIV_FIXTURE))}, 'utf8'));
P.state.hubMode = true;
P.loadManifestObject(fix);
if (P.state.platform !== 'pixiv') throw new Error('Pixiv platform not detected');

// Proxy rewrite check
const proxied = P.resolvePreviewUrl('https://i.pximg.net/img-original/a.jpg');
if (!proxied.startsWith('/api/pixiv-img?url=')) throw new Error('Pixiv proxy rewrite failed: ' + proxied);

// Tabs check (illust=1, manga=1, ugoira=1, novel=1, masked=1)
for (const [tab, expected] of [['all', 5], ['illust', 1], ['manga', 1], ['ugoira', 1], ['novel', 1], ['masked', 1]]) {{
  P.state.tab = tab;
  if (P.getVisiblePosts().length !== expected) throw new Error('Pixiv tab ' + tab + ' expected ' + expected);
}}
P.state.tab = 'all';

// Filters check: private (1), r18 (1), no_ai (4)
P.state.typeFilter = 'private';
if (P.getVisiblePosts().length !== 1) throw new Error('private filter failed');
P.state.typeFilter = 'r18';
if (P.getVisiblePosts().length !== 1) throw new Error('r18 filter failed');
P.state.typeFilter = 'no_ai';
if (P.getVisiblePosts().length !== 4) throw new Error('no_ai filter failed');
P.state.typeFilter = 'all';

// Bookmark tag dropdown filter
P.state.collectionFilter = 'Wallpaper';
if (P.getVisiblePosts().length !== 2) throw new Error('bookmark tag filter failed');
P.state.collectionFilter = 'all';

// Tag search check
P.state.search = 'ファンタジー';
if (P.getVisiblePosts().length !== 1) throw new Error('Work tag search failed');
P.state.search = '';

// Modal rendering on normal illust, novel, and masked deleted work
P.openModal(fix.posts[0]);
P.openModal(fix.posts[3]);
P.openModal(fix.posts[4]);

const opts = P.collectDownloadOptions();
if (opts.ugoira_format !== 'mp4' || !('group_by_tag' in opts) || !('save_metadata' in opts)) {{
  throw new Error('Pixiv collectDownloadOptions wrong: ' + JSON.stringify(opts));
}}

console.log('PIXIV_HUB_OK');
""",
                encoding="utf-8",
            )
            run = subprocess.run([node, str(harness)], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, f"Pixiv Hub test failed:\nSTDOUT: {run.stdout}\nSTDERR: {run.stderr}")
            self.assertIn("PIXIV_HUB_OK", run.stdout)


class TestPixivAuthorFirstAndMangaSubfolder(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="pixiv_naming_"))

    def tearDown(self):
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def test_legacy_file_dedup_and_extension_manga_subfolder_plan(self):
        # 1. Legacy bookmark file (date_pid.png without author) is still recognized by pixiv_download & serve.py
        out_dir = self.tmp_dir / "bookmarks_legacy_mix"
        ill_dir = out_dir / "illustrations"
        ill_dir.mkdir(parents=True)
        (ill_dir / "2024-02-13_116024336.png").write_bytes(make_solid_png(1, 1, (255, 0, 0)))
        mf = self.tmp_dir / "mf_mix.json"
        mf.write_text(
            json.dumps(
                {
                    "schema_version": 3,
                    "platform": "pixiv",
                    "username": "bookmarks_legacy_mix",
                    "archive_mode": "bookmarks",
                    "posts": [
                        {
                            "shortcode": "116024336",
                            "id": "116024336",
                            "category": "illust",
                            "taken_at": 1707830000,
                            "author_id": "778899",
                            "original_author": "寒襟",
                            "selected": True,
                            "media": [{"type": "image", "url": "https://i.pximg.net/legacy_skip.png", "selected": True}],
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )
        r = subprocess.run(
            [
                sys.executable,
                str(DOWNLOADER_DIR / "pixiv_download.py"),
                str(mf),
                "--out-dir",
                str(out_dir),
                "--split-folders",
                "--lang",
                "en",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        s = parse_hub_summary(r.stdout)
        self.assertEqual(s["downloaded"], 0)
        self.assertEqual(s["skipped"], 1)

        # 2. serve.py recognizes both legacy and <author_id>_<author>_<date>_<pid> stems
        manga_sub = out_dir / "manga" / "112233_むかきん_2021-11-07_93980169_Comic"
        manga_sub.mkdir(parents=True)
        (manga_sub / "112233_むかきん_2021-11-07_93980169_p00.png").write_bytes(make_solid_png(1, 1, (0, 255, 0)))
        nov_sub = out_dir / "novels" / "556677_storyteller_2023-11-14_22334455_My_123456_Story"
        nov_sub.mkdir(parents=True)
        (nov_sub / "novel.md").write_text("- **Pixiv**: https://www.pixiv.net/novel/show.php?id=22334455\n", encoding="utf-8")

        orig_root = serve.DOWNLOADER_DIR
        try:
            serve.DOWNLOADER_DIR = self.tmp_dir
            (self.tmp_dir / "Pixiv").mkdir(exist_ok=True)
            target_root = self.tmp_dir / "Pixiv" / "bookmarks_legacy_mix"
            shutil.copytree(out_dir, target_root)
            found = serve.scan_local_archive_ids("pixiv", "bookmarks_legacy_mix")
            self.assertIn("116024336", found)
            self.assertIn("93980169", found)
            self.assertIn("22334455", found)
        finally:
            serve.DOWNLOADER_DIR = orig_root

        # 3. Extension ext-downloader.js + ext-exporters.js matches exact bookmark naming & Manga subfolder
        node = shutil.which("node")
        if node:
            js = f"""
const fs = require('fs');
const vm = require('vm');
const ctx = {{ console, URL }};
ctx.globalThis = ctx;
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync({json.dumps(str(REPO_ROOT / "src" / "extension" / "ext-exporters.js"))}, 'utf8'), ctx);
vm.runInContext(fs.readFileSync({json.dumps(str(REPO_ROOT / "src" / "extension" / "ext-downloader.js"))}, 'utf8'), ctx);

const bmManifest = {{
  schema_version: 3,
  platform: 'pixiv',
  username: 'bookmarks_36017310',
  archive_mode: 'bookmarks',
  posts: [
    {{
      id: '93980169',
      shortcode: '93980169',
      category: 'manga',
      title: 'Comic Vol 1',
      taken_at: 1636275394,
      author_id: '112233',
      original_author: 'むかきん',
      selected: true,
      media: [
        {{ type: 'image', url: 'https://i.pximg.net/p0.png', selected: true }},
        {{ type: 'image', url: 'https://i.pximg.net/p1.png', selected: true }},
      ],
    }},
    {{
      id: '116024336',
      shortcode: '116024336',
      category: 'illust',
      taken_at: 1707830000,
      author_id: '778899',
      original_author: '寒襟',
      selected: true,
      media: [{{ type: 'image', url: 'https://i.pximg.net/ill.png', selected: true }}],
    }},
  ],
}};
const plan = ctx.MMHExtDownloader.planDownloadTasks(bmManifest, {{ split_folders: true }});
const rels = plan.mediaTasks.map((t) => t.relPath);
if (rels[0] !== 'manga/112233_むかきん_2021-11-07_93980169_Comic Vol 1/112233_むかきん_2021-11-07_93980169_p0.png') {{
  throw new Error('Unexpected manga relPath: ' + rels[0]);
}}
if (rels[2] !== 'illustrations/778899_寒襟_2024-02-13_116024336_p0.png') {{
  throw new Error('Unexpected illust relPath: ' + rels[2]);
}}
console.log('EXT_PIXIV_NAMING_OK');
"""
            res = subprocess.run([node, "-e", js], capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertIn("EXT_PIXIV_NAMING_OK", res.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
