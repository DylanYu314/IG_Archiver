#!/usr/bin/env python3
"""Automated test suite for M3.2b: downloader/x_download.py + serve.py X E2E."""

import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer, ThreadingHTTPServer
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DOWNLOADER_DIR = REPO_ROOT / "downloader"
sys.path.insert(0, str(DOWNLOADER_DIR))
import serve  # noqa: E402
import x_download  # noqa: E402

FAKE_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
FAKE_PNG = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00"
FAKE_MP4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"


class MockXMediaHandler(BaseHTTPRequestHandler):
    requested_paths: list[str] = []

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        MockXMediaHandler.requested_paths.append(self.path)
        if "/expired" in self.path:
            self.send_response(403)
            self.end_headers()
            return
        if self.path.endswith(".png") or "format=png" in self.path:
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(FAKE_PNG)))
            self.end_headers()
            self.wfile.write(FAKE_PNG)
            return
        if self.path.endswith(".mp4"):
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(len(FAKE_MP4)))
            self.end_headers()
            self.wfile.write(FAKE_MP4)
            return
        if self.path.endswith(".jpg") or "format=jpg" in self.path:
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(FAKE_JPEG)))
            self.end_headers()
            self.wfile.write(FAKE_JPEG)
            return
        self.send_response(404)
        self.end_headers()


def parse_hub_summary(stdout: str) -> dict | None:
    for line in stdout.splitlines():
        if line.startswith("[HUB_SUMMARY] "):
            return json.loads(line[len("[HUB_SUMMARY] ") :])
    return None


class TestXDownloaderHelpers(unittest.TestCase):
    def test_image_size_selection(self):
        item_sizes = {
            "url": "https://pbs.twimg.com/media/Abc?format=jpg&name=orig",
            "sizes": {
                "orig": "https://pbs.twimg.com/media/Abc?format=jpg&name=orig",
                "large": "https://pbs.twimg.com/media/Abc?format=jpg&name=large",
                "medium": "https://pbs.twimg.com/media/Abc?format=jpg&name=medium",
            },
        }
        self.assertTrue(x_download.select_image_url(item_sizes, "large").endswith("name=large"))
        self.assertTrue(x_download.select_image_url(item_sizes, "medium").endswith("name=medium"))

        # Without explicit sizes map, rewrites pbs.twimg.com URL cleanly
        item_raw = {"url": "https://pbs.twimg.com/media/RawImg.png"}
        self.assertEqual(
            x_download.select_image_url(item_raw, "orig"),
            "https://pbs.twimg.com/media/RawImg?format=png&name=orig",
        )
        self.assertEqual(
            x_download.select_image_url(item_raw, "medium"),
            "https://pbs.twimg.com/media/RawImg?format=png&name=medium",
        )

    def test_video_quality_selection(self):
        item = {
            "type": "video",
            "url": "https://video.twimg.com/vid/1920x1080/fhd.mp4",
            "variants": [
                {"url": "https://video.twimg.com/vid/1920x1080/fhd.mp4", "width": 1920, "height": 1080, "bitrate": 8000000, "quality_label": "1080p"},
                {"url": "https://video.twimg.com/vid/1280x720/hd.mp4", "width": 1280, "height": 720, "bitrate": 2176000, "quality_label": "720p"},
                {"url": "https://video.twimg.com/vid/640x360/sd.mp4", "width": 640, "height": 360, "bitrate": 632000, "quality_label": "360p"},
            ],
        }
        self.assertIn("1920x1080", x_download.select_video_url(item, "best"))
        self.assertIn("1280x720", x_download.select_video_url(item, "720p"))
        self.assertIn("640x360", x_download.select_video_url(item, "480p"))


class TestXDownloaderEndToEnd(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.media_server = HTTPServer(("127.0.0.1", 0), MockXMediaHandler)
        cls.media_port = cls.media_server.server_address[1]
        cls.media_thread = threading.Thread(target=cls.media_server.serve_forever, daemon=True)
        cls.media_thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.media_server.shutdown()
        cls.media_server.server_close()

    def setUp(self):
        MockXMediaHandler.requested_paths.clear()
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="x_archiver_dl_test_"))

    def tearDown(self):
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _build_manifest(self, include_expired: bool = False) -> Path:
        base = f"http://127.0.0.1:{self.media_port}"
        posts = [
            {
                "shortcode": "2001",
                "id": "2001",
                "taken_at": 1767100000,
                "owner_username": "alice_x",
                "original_author": "alice_x",
                "sources": ["post", "media"],
                "product_type": "post",
                "text": "Post with <script>alert(1)</script> & photo + video!",
                "is_quote": True,
                "quoted_post": {"id": "1999", "author": "bob", "text": "Quoted wisdom"},
                "selected": True,
                "media": [
                    {
                        "type": "image",
                        "url": f"{base}/img1_orig.jpg",
                        "sizes": {
                            "orig": f"{base}/img1_orig.jpg",
                            "large": f"{base}/img1_large.jpg",
                            "medium": f"{base}/img1_medium.jpg",
                        },
                        "selected": True,
                    },
                    {
                        "type": "video",
                        "url": f"{base}/vid_1080.mp4",
                        "variants": [
                            {"url": f"{base}/vid_1080.mp4", "width": 1920, "height": 1080, "bitrate": 8000000, "quality_label": "1080p"},
                            {"url": f"{base}/vid_720.mp4", "width": 1280, "height": 720, "bitrate": 2000000, "quality_label": "720p"},
                        ],
                        "selected": True,
                    },
                    {
                        "type": "image",
                        "url": f"{base}/quoted_pic.jpg",
                        "from_quote": True,
                        "quoted_author": "bob",
                        "selected": True,
                    },
                ],
            },
            {
                "shortcode": "2002",
                "id": "2002",
                "taken_at": 1767105000,
                "owner_username": "carol",
                "original_author": "carol",
                "sources": ["bookmark"],
                "collection_name": "AI Papers",
                "product_type": "post",
                "text": "Bookmarked insight with single image.",
                "selected": True,
                "media": [{"type": "image", "url": f"{base}/bm1.png", "selected": True}],
            },
            {
                "shortcode": "2003",
                "id": "2003",
                "taken_at": 1767110000,
                "owner_username": "alice_x",
                "original_author": "alice_x",
                "sources": ["post", "article"],
                "product_type": "article",
                "article_id": "art_42",
                "title": "Deep Dive: Offline HTML Archiving",
                "text": "Summary of offline HTML archiving.",
                "blocks": [
                    {"type": "heading", "level": 2, "text": "Section One"},
                    {"type": "paragraph", "text": "First paragraph explaining layout preservation."},
                    {"type": "quote", "text": "Own your local archive."},
                    {"type": "code", "text": "python downloader/x_download.py manifest.json"},
                    {"type": "list_item", "text": "Point A"},
                    {"type": "list_item", "text": "Point B"},
                    {"type": "media", "media_index": 1},
                    {"type": "media", "media_index": 2},
                ],
                "selected": True,
                "media": [
                    {"type": "image", "url": f"{base}/art_cover.png", "role": "cover", "selected": True},
                    {"type": "image", "url": f"{base}/art_diagram.jpg", "role": "inline", "selected": True},
                    {"type": "video", "url": f"{base}/art_demo.mp4", "variants": [{"url": f"{base}/art_demo.mp4", "width": 1280, "height": 720, "bitrate": 1500000}], "role": "inline", "selected": True},
                ],
            },
            {
                "shortcode": "2004",
                "id": "2004",
                "taken_at": 1767120000,
                "owner_username": "alice_x",
                "original_author": "alice_x",
                "sources": ["post"],
                "product_type": "post",
                "text": "Pure text-only post with zero media.",
                "selected": True,
                "media": [],
            },
        ]
        if include_expired:
            posts.append(
                {
                    "shortcode": "2099",
                    "id": "2099",
                    "taken_at": 1767125000,
                    "owner_username": "alice_x",
                    "sources": ["post"],
                    "selected": True,
                    "media": [{"type": "image", "url": f"{base}/expired.jpg", "selected": True}],
                }
            )
        p = self.tmp_dir / "x_test_manifest.json"
        p.write_text(
            json.dumps({"schema_version": 3, "platform": "x", "username": "alice_x", "posts": posts}),
            encoding="utf-8",
        )
        return p

    def test_default_output_root_is_under_X_subfolder(self):
        mf = self._build_manifest()
        orig_base = x_download.BASE_DIR
        try:
            x_download.BASE_DIR = self.tmp_dir
            user, out_root, posts, arts, tasks, yt = x_download.build_plan(
                mf, "html", "orig", "best", split_folders=True
            )
            self.assertEqual(user, "alice_x")
            self.assertEqual(out_root, self.tmp_dir / "X" / "alice_x")
            self.assertEqual(len(posts), 4)
            self.assertEqual(len(arts), 1)
            self.assertEqual(len(tasks), 7)
            self.assertEqual(len(yt), 0)
        finally:
            x_download.BASE_DIR = orig_base

    def test_html_mode_quality_tiers_dedup_recovery_and_broken_link_check(self):
        mf = self._build_manifest()
        out_dir = self.tmp_dir / "X" / "alice_x"

        def run_cli(*extra):
            cmd = [
                sys.executable,
                str(DOWNLOADER_DIR / "x_download.py"),
                str(mf),
                "--out-dir",
                str(out_dir),
                "--split-folders",
                "--lang",
                "en",
                *extra,
            ]
            return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")

        # 1. Dry run
        r_dry = run_cli("--dry-run", "--export-mode", "html")
        self.assertEqual(r_dry.returncode, 0, r_dry.stderr)
        s_dry = parse_hub_summary(r_dry.stdout)
        self.assertTrue(s_dry["dry_run"])
        self.assertEqual(s_dry["pending"], 7)
        self.assertFalse((out_dir / "timeline.html").exists())

        # 2. Full HTML run with --image-size large & --video-quality 720p
        MockXMediaHandler.requested_paths.clear()
        r1 = run_cli("--export-mode", "html", "--image-size", "large", "--video-quality", "720p")
        self.assertEqual(r1.returncode, 0, r1.stderr)
        s1 = parse_hub_summary(r1.stdout)
        self.assertEqual(s1["downloaded"], 7)
        self.assertEqual(s1["skipped"], 0)
        self.assertEqual(s1["failed"], 0)
        self.assertEqual(s1["articles_archived"], 1)

        # Quoted media must be stored cleanly in quotes/ subfolder
        self.assertEqual(len(list((out_dir / "quotes").glob("*.jpg"))), 1)

        # Verify quality tier selection actually hit large image and 720p video!
        self.assertIn("/img1_large.jpg", MockXMediaHandler.requested_paths)
        self.assertNotIn("/img1_orig.jpg", MockXMediaHandler.requested_paths)
        self.assertIn("/vid_720.mp4", MockXMediaHandler.requested_paths)
        self.assertNotIn("/vid_1080.mp4", MockXMediaHandler.requested_paths)

        # Verify timeline.md & timeline.html & XSS escaping & Grid+Timeline dual viewer & natural aspect CSS
        tl_md = (out_dir / "timeline.md").read_text(encoding="utf-8")
        tl_html = (out_dir / "timeline.html").read_text(encoding="utf-8")
        self.assertIn("Pure text-only post with zero media.", tl_md)
        self.assertIn("Quoted @bob", tl_md)
        self.assertIn("./quotes/", tl_md)
        self.assertNotIn("<script>alert(1)</script>", tl_html)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", tl_html)
        self.assertIn("Open Offline Article Reader", tl_html)
        self.assertIn("view-grid", tl_html)
        self.assertIn("view-timeline", tl_html)
        self.assertIn("object-fit: contain", tl_html)
        self.assertIn("id='lightbox'", tl_html)

        # Syntax-check inline JS of timeline.html via Node
        node = shutil.which("node")
        if node:
            m_js = re.search(r"<script>([\s\S]*?)</script>", tl_html)
            self.assertIsNotNone(m_js)
            js_tmp = self.tmp_dir / "tl_viewer.js"
            js_tmp.write_text(m_js.group(1), encoding="utf-8")
            chk = subprocess.run([node, "--check", str(js_tmp)], capture_output=True, text=True)
            self.assertEqual(chk.returncode, 0, f"timeline.html JS syntax error:\n{chk.stderr}")

        # Verify Article directory structure & EVERY relative asset link resolves on disk!
        art_dirs = list((out_dir / "articles").iterdir())
        self.assertEqual(len(art_dirs), 1)
        art_dir = art_dirs[0]
        art_md = (art_dir / "article.md").read_text(encoding="utf-8")
        art_html = (art_dir / "index.html").read_text(encoding="utf-8")
        self.assertIn("## Section One", art_md)
        self.assertIn("> Own your local archive.", art_md)
        self.assertIn("<h2>Section One</h2>", art_html)
        self.assertIn("<blockquote>Own your local archive.</blockquote>", art_html)
        self.assertIn("<pre><code>python downloader/x_download.py manifest.json</code></pre>", art_html)
        self.assertIn("<ul>", art_html)
        self.assertIn("<video src='./assets/", art_html)

        # Validate every ./assets/... href inside article index.html exists on disk
        asset_hrefs = re.findall(r"src='(\./assets/[^']+)'", art_html)
        self.assertEqual(len(asset_hrefs), 3)  # cover + inline jpg + inline mp4
        for href in asset_hrefs:
            rel_path = urllib.parse.unquote(href[2:])
            target = art_dir / rel_path
            self.assertTrue(target.is_file() and target.stat().st_size > 0, f"Broken asset link: {href}")

        # Validate every local href inside timeline.html exists on disk
        tl_hrefs = re.findall(r"(?:src|href)='(\./[^']+)'", tl_html)
        self.assertGreaterEqual(len(tl_hrefs), 4)
        for href in tl_hrefs:
            rel_path = urllib.parse.unquote(href[2:])
            target = out_dir / rel_path
            self.assertTrue(target.is_file() and target.stat().st_size > 0, f"Broken timeline link: {href}")

        # 3. Disk-truth deduplication: second run skips all 7
        r2 = run_cli("--export-mode", "html")
        s2 = parse_hub_summary(r2.stdout)
        self.assertEqual(s2["downloaded"], 0)
        self.assertEqual(s2["skipped"], 7)

        # 4. Delete one article video -> re-run restores ONLY that 1 file
        art_vids = list((art_dir / "assets").glob("*.mp4"))
        self.assertEqual(len(art_vids), 1)
        art_vids[0].unlink()
        r3 = run_cli("--export-mode", "html")
        s3 = parse_hub_summary(r3.stdout)
        self.assertEqual(s3["downloaded"], 1)
        self.assertEqual(s3["skipped"], 6)
        self.assertTrue(art_vids[0].is_file())

        # 5. --only-codes targets a single tweet ID
        r4 = run_cli("--export-mode", "media", "--force", "--only-codes", "2002")
        s4 = parse_hub_summary(r4.stdout)
        self.assertEqual(s4["downloaded"], 1)

    def test_markdown_and_media_only_modes_and_expired_errors(self):
        mf = self._build_manifest(include_expired=True)

        # Media-only mode writes no md/html and records failed_codes + error_tags
        out_media = self.tmp_dir / "mode_media"
        res_m = subprocess.run(
            [
                sys.executable,
                str(DOWNLOADER_DIR / "x_download.py"),
                str(mf),
                "--out-dir",
                str(out_media),
                "--export-mode",
                "media",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        self.assertEqual(res_m.returncode, 0, res_m.stderr)
        sm = parse_hub_summary(res_m.stdout)
        self.assertEqual(sm["downloaded"], 7)
        self.assertEqual(sm["failed"], 1)
        self.assertIn("2099", sm["failed_codes"])
        self.assertIn("url_expired", sm["error_tags"])
        self.assertFalse((out_media / "timeline.md").exists())
        self.assertFalse((out_media / "timeline.html").exists())

        # Markdown-only mode writes .md but NOT .html
        out_md = self.tmp_dir / "mode_md"
        res_md = subprocess.run(
            [
                sys.executable,
                str(DOWNLOADER_DIR / "x_download.py"),
                str(mf),
                "--out-dir",
                str(out_md),
                "--export-mode",
                "markdown",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        self.assertEqual(res_md.returncode, 0, res_md.stderr)
        self.assertTrue((out_md / "timeline.md").is_file())
        self.assertFalse((out_md / "timeline.html").exists())
        art_dir = next((out_md / "articles").iterdir())
        self.assertTrue((art_dir / "article.md").is_file())
        self.assertFalse((art_dir / "index.html").exists())

    def test_cross_folder_overlap_keeps_both_copies_and_marks_summary(self):
        base = f"http://127.0.0.1:{self.media_port}"
        out_dir = self.tmp_dir / "cross_overlap"

        def make_mf(fname: str, sources: list[str], folder: str | None = None):
            post = {
                "shortcode": "777001",
                "id": "777001",
                "taken_at": 1735513600,
                "owner_username": "alice",
                "original_author": "alice",
                "category": "post",
                "sources": sources,
                "selected": True,
                "media": [
                    {
                        "type": "image",
                        "url": f"{base}/media/orig.jpg",
                        "sizes": {"orig": f"{base}/media/orig.jpg"},
                        "selected": True,
                    }
                ],
            }
            if folder:
                post["collection_name"] = folder
                post["folder_name"] = folder
            p = self.tmp_dir / fname
            p.write_text(json.dumps({"schema_version": 3, "platform": "x", "username": "bookmarks", "posts": [post]}), encoding="utf-8")
            return p

        m_likes = make_mf("mf_likes.json", ["post", "like", "media"])
        r1 = subprocess.run(
            [sys.executable, str(DOWNLOADER_DIR / "x_download.py"), str(m_likes), "--out-dir", str(out_dir), "--split-folders", "--lang", "en"],
            capture_output=True, text=True, encoding="utf-8",
        )
        self.assertEqual(r1.returncode, 0, r1.stderr)
        s1 = parse_hub_summary(r1.stdout)
        self.assertEqual(s1["downloaded"], 1)
        self.assertEqual(s1["cross_folder_copies"], 0)

        m_bm = make_mf("mf_bm.json", ["post", "bookmark", "media"], "all_bookmarks")
        r2 = subprocess.run(
            [sys.executable, str(DOWNLOADER_DIR / "x_download.py"), str(m_bm), "--out-dir", str(out_dir), "--split-folders", "--lang", "en"],
            capture_output=True, text=True, encoding="utf-8",
        )
        self.assertEqual(r2.returncode, 0, r2.stderr)
        s2 = parse_hub_summary(r2.stdout)
        # Keep both copies (does NOT prevent or delete likes/), AND mark cross_folder_copies cleanly
        self.assertEqual(s2["downloaded"], 1)
        self.assertEqual(s2["cross_folder_copies"], 1)
        self.assertIn("[Cross-Folder Overlap]", r2.stdout)
        self.assertEqual(len(list((out_dir / "likes").glob("*777001*.jpg"))), 1)
        self.assertEqual(len(list((out_dir / "bookmarks" / "all_bookmarks").glob("*777001*.jpg"))), 1)

    def test_bookmarks_likes_author_first_naming_and_legacy_compat(self):
        base = f"http://127.0.0.1:{self.media_port}"
        out_dir = self.tmp_dir / "author_first_x"
        bm_dir = out_dir / "bookmarks" / "all_bookmarks"
        bm_dir.mkdir(parents=True)
        # Pre-existing legacy file (date_UTC_@author_pid.jpg)
        (bm_dir / "2024-12-29_23-06-40_UTC_@legacy_user_888001.jpg").write_bytes(FAKE_JPEG)

        mf = self.tmp_dir / "mf_af.json"
        mf.write_text(
            json.dumps(
                {
                    "schema_version": 3,
                    "platform": "x",
                    "username": "bookmarks",
                    "posts": [
                        {
                            "shortcode": "888001",
                            "id": "888001",
                            "taken_at": 1735513600,
                            "owner_username": "legacy_user",
                            "original_author": "legacy_user",
                            "sources": ["post", "bookmark", "media"],
                            "collection_name": "all_bookmarks",
                            "selected": True,
                            "media": [{"type": "image", "url": f"{base}/media/orig.jpg", "sizes": {"orig": f"{base}/media/orig.jpg"}, "selected": True}],
                        },
                        {
                            "shortcode": "888002",
                            "id": "888002",
                            "taken_at": 1735513601,
                            "owner_username": "alice_art",
                            "original_author": "alice_art",
                            "sources": ["post", "bookmark", "media"],
                            "collection_name": "all_bookmarks",
                            "selected": True,
                            "media": [{"type": "image", "url": f"{base}/media/orig.jpg", "sizes": {"orig": f"{base}/media/orig.jpg"}, "selected": True}],
                        },
                        {
                            "shortcode": "888003",
                            "id": "888003",
                            "taken_at": 1735513602,
                            "owner_username": "bob_draw",
                            "original_author": "bob_draw",
                            "sources": ["post", "like", "media"],
                            "selected": True,
                            "media": [{"type": "image", "url": f"{base}/media/orig.jpg", "sizes": {"orig": f"{base}/media/orig.jpg"}, "selected": True}],
                        },
                    ],
                }
            ),
            encoding="utf-8",
        )
        r = subprocess.run(
            [sys.executable, str(DOWNLOADER_DIR / "x_download.py"), str(mf), "--out-dir", str(out_dir), "--split-folders", "--lang", "en"],
            capture_output=True, text=True, encoding="utf-8",
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        s = parse_hub_summary(r.stdout)
        self.assertEqual(s["skipped"], 1)  # legacy 888001 skipped cleanly
        self.assertEqual(s["downloaded"], 2)  # 888002 & 888003 downloaded with @author first
        self.assertEqual(len(list(bm_dir.glob("@alice_art_2024-12-29_*_UTC_888002.jpg"))), 1)
        self.assertEqual(len(list((out_dir / "likes").glob("@bob_draw_2024-12-29_*_UTC_888003.jpg"))), 1)

        orig_root = serve.DOWNLOADER_DIR
        try:
            serve.DOWNLOADER_DIR = self.tmp_dir / "serve_x_chk"
            (serve.DOWNLOADER_DIR / "X").mkdir(parents=True)
            shutil.copytree(out_dir, serve.DOWNLOADER_DIR / "X" / "bookmarks")
            found = serve.scan_local_archive_ids("x", "bookmarks")
            self.assertTrue({"888001", "888002", "888003"}.issubset(found), found)
        finally:
            serve.DOWNLOADER_DIR = orig_root

    def test_serve_v3_routes_x_download_end_to_end(self):
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), serve.build_handler(0))
        port = httpd.server_address[1]
        httpd.RequestHandlerClass = serve.build_handler(port)
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        base = f"http://127.0.0.1:{port}"
        try:
            with urllib.request.urlopen(f"{base}/api/health", timeout=5) as resp:
                h = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(h["supported_platforms"]["x"])

            x_manifest = {
                "schema_version": 3,
                "platform": "x",
                "username": "smoke_x_dryrun",
                "posts": [
                    {
                        "shortcode": "9001",
                        "id": "9001",
                        "taken_at": 1767100000,
                        "sources": ["post"],
                        "text": "Hello via serve.py",
                        "selected": True,
                        "media": [{"type": "image", "url": f"http://127.0.0.1:{self.media_port}/a.jpg", "selected": True}],
                    }
                ],
            }
            req = urllib.request.Request(
                f"{base}/api/download",
                data=json.dumps(
                    {
                        "manifest": x_manifest,
                        "options": {
                            "export_mode": "html",
                            "image_size": "orig",
                            "video_quality": "720p",
                            "dry_run": True,
                            "lang": "en",
                        },
                    }
                ).encode("utf-8"),
                headers={"Content-Type": "application/json", "Origin": base},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                r = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(r["ok"])
                self.assertEqual(r["platform"], "x")
                job_id = r["job_id"]

            final = None
            for _ in range(50):
                with urllib.request.urlopen(f"{base}/api/job/{job_id}?offset=0", timeout=5) as resp:
                    st = json.loads(resp.read().decode("utf-8"))
                if st["status"] != "running":
                    final = st
                    break
                time.sleep(0.1)

            self.assertIsNotNone(final)
            self.assertEqual(final["status"], "done")
            self.assertEqual(final["platform"], "x")
            self.assertTrue(final["summary"]["dry_run"])
            self.assertEqual(final["summary"]["pending"], 1)
        finally:
            httpd.shutdown()
            httpd.server_close()
            smoke_dir = DOWNLOADER_DIR / "X" / "smoke_x_dryrun"
            if smoke_dir.exists():
                shutil.rmtree(smoke_dir, ignore_errors=True)
            x_root = DOWNLOADER_DIR / "X"
            if x_root.exists() and not any(x_root.iterdir()):
                x_root.rmdir()


if __name__ == "__main__":
    unittest.main(verbosity=2)
