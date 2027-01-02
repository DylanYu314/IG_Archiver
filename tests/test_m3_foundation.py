#!/usr/bin/env python3
"""Automated test suite for M3.1 Multi-Platform Foundation.

Covers:
1. ig_download.py: default downloader/IG/<user>/ output path, concurrent CDN downloads,
   disk-truth deduplication, delete-and-redownload recovery, --force, --only-codes,
   --split-folders, --save-captions, --dry-run, and [HUB_SUMMARY] JSON protocol.
2. serve.py v3.0: /api/health, CORS enforcement for IG/X/Pinterest + rejecting evil origins,
   multi-platform /api/manifest & /api/manifests, /api/download IG dry-run execution +
   temp file cleanup, graceful 501 for uninstalled platform downloaders, /api/open-folder
   path-traversal guard, and CLI builder for instagram/x/pinterest.
3. picker/index.html: JS syntax verification via Node, DOM element ID completeness,
   zh/en I18N key parity, and core multi-platform helper behavior.
"""

import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer, ThreadingHTTPServer
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DOWNLOADER_DIR = REPO_ROOT / "downloader"
PICKER_HTML = REPO_ROOT / "picker" / "index.html"
SAMPLE_X_FIXTURE = REPO_ROOT / "tests" / "fixtures" / "sample_x_manifest_v3.json"
SAMPLE_PIN_FIXTURE = REPO_ROOT / "tests" / "fixtures" / "sample_pinterest_manifest_v3.json"

sys.path.insert(0, str(DOWNLOADER_DIR))
import ig_download  # noqa: E402
import serve  # noqa: E402


FAKE_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
FAKE_MP4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"


class MockMediaHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        if self.path.endswith(".jpg"):
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(FAKE_JPEG)))
            self.end_headers()
            self.wfile.write(FAKE_JPEG)
            return
        if self.path.endswith(".mp4"):
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(len(FAKE_MP4)))
            self.end_headers()
            self.wfile.write(FAKE_MP4)
            return
        if self.path.endswith("/expired"):
            self.send_response(403)
            self.end_headers()
            return
        self.send_response(404)
        self.end_headers()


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


def parse_hub_summary(stdout: str) -> dict | None:
    for line in stdout.splitlines():
        if line.startswith("[HUB_SUMMARY] "):
            return json.loads(line[len("[HUB_SUMMARY] ") :])
    return None


class TestIgDownloadInvariants(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.media_server = HTTPServer(("127.0.0.1", 0), MockMediaHandler)
        cls.media_port = cls.media_server.server_address[1]
        cls.media_thread = threading.Thread(target=cls.media_server.serve_forever, daemon=True)
        cls.media_thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.media_server.shutdown()
        cls.media_server.server_close()

    def setUp(self):
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="ig_archiver_test_"))

    def tearDown(self):
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _write_manifest(self, include_expired: bool = False) -> Path:
        base = f"http://127.0.0.1:{self.media_port}"
        posts = [
            {
                "shortcode": "AAA111",
                "pk": "1001",
                "taken_at": 1700000000,
                "owner_username": "test_ig_user",
                "sources": ["post"],
                "product_type": "feed",
                "caption": "Hello IG caption",
                "selected": True,
                "media": [
                    {"type": "image", "url": f"{base}/p1.jpg", "selected": True},
                    {"type": "video", "url": f"{base}/p2.mp4", "selected": True},
                ],
            },
            {
                "shortcode": "BBB222",
                "pk": "1002",
                "taken_at": 1700000100,
                "owner_username": "other_author",
                "sources": ["saved"],
                "collection_name": "Design Inspo",
                "product_type": "feed",
                "caption": "Saved inspiration",
                "selected": True,
                "media": [
                    {"type": "image", "url": f"{base}/s1.jpg", "selected": True},
                ],
            },
        ]
        if include_expired:
            posts.append(
                {
                    "shortcode": "CCC333",
                    "pk": "1003",
                    "taken_at": 1700000200,
                    "owner_username": "test_ig_user",
                    "sources": ["post"],
                    "selected": True,
                    "media": [{"type": "image", "url": f"{base}/expired", "selected": True}],
                }
            )
        manifest = {
            "schema_version": 2,
            "username": "test_ig_user",
            "posts": posts,
        }
        p = self.tmp_dir / "test_ig_manifest.json"
        p.write_text(json.dumps(manifest), encoding="utf-8")
        return p

    def test_default_output_root_is_under_IG_subfolder(self):
        manifest_path = self._write_manifest()
        orig_base = ig_download.BASE_DIR
        try:
            ig_download.BASE_DIR = self.tmp_dir
            username, out_root, direct_tasks, _, _ = ig_download.build_tasks(
                manifest_path,
                split_folders=True,
                compat_jpg=False,
                prefer_ytdlp_video=False,
            )
            self.assertEqual(username, "test_ig_user")
            self.assertEqual(out_root, self.tmp_dir / "IG" / "test_ig_user")
            self.assertEqual(len(direct_tasks), 3)
        finally:
            ig_download.BASE_DIR = orig_base

    def test_download_dedup_delete_recovery_force_retry_and_captions(self):
        manifest_path = self._write_manifest()
        out_dir = self.tmp_dir / "IG" / "test_ig_user"

        def run_cli(*extra_args):
            cmd = [
                sys.executable,
                str(DOWNLOADER_DIR / "ig_download.py"),
                str(manifest_path),
                "--out-dir",
                str(out_dir),
                "--split-folders",
                "--save-captions",
                "--lang",
                "en",
                *extra_args,
            ]
            return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")

        # 1. Dry run should not write media files
        r_dry = run_cli("--dry-run")
        self.assertEqual(r_dry.returncode, 0, r_dry.stderr)
        s_dry = parse_hub_summary(r_dry.stdout)
        self.assertIsNotNone(s_dry)
        self.assertTrue(s_dry["dry_run"])
        self.assertEqual(s_dry["pending"], 3)
        self.assertFalse((out_dir / "posts").exists())

        # 2. First full run downloads all 3 files + writes captions.md
        r1 = run_cli()
        self.assertEqual(r1.returncode, 0, r1.stderr)
        s1 = parse_hub_summary(r1.stdout)
        self.assertEqual(s1["downloaded"], 3)
        self.assertEqual(s1["skipped"], 0)
        self.assertEqual(s1["failed"], 0)
        self.assertTrue((out_dir / "captions.md").is_file())
        captions_txt = (out_dir / "captions.md").read_text(encoding="utf-8")
        self.assertIn("Hello IG caption", captions_txt)
        self.assertIn("./posts/", captions_txt)
        self.assertIn("./saved/Design%20Inspo/", captions_txt)

        # 3. Second run skips all 3 via disk-truth check
        r2 = run_cli()
        self.assertEqual(r2.returncode, 0)
        s2 = parse_hub_summary(r2.stdout)
        self.assertEqual(s2["downloaded"], 0)
        self.assertEqual(s2["skipped"], 3)

        # 4. Delete one file -> re-run restores ONLY that 1 file
        saved_files = list((out_dir / "saved" / "Design Inspo").glob("*.jpg"))
        self.assertEqual(len(saved_files), 1)
        saved_files[0].unlink()
        r3 = run_cli()
        self.assertEqual(r3.returncode, 0)
        s3 = parse_hub_summary(r3.stdout)
        self.assertEqual(s3["downloaded"], 1)
        self.assertEqual(s3["skipped"], 2)
        self.assertTrue(saved_files[0].is_file())

        # 5. --force re-downloads all 3
        r4 = run_cli("--force")
        self.assertEqual(r4.returncode, 0)
        s4 = parse_hub_summary(r4.stdout)
        self.assertEqual(s4["downloaded"], 3)
        self.assertEqual(s4["skipped"], 0)

        # 6. --only-codes targets a single shortcode
        r5 = run_cli("--force", "--only-codes", "BBB222")
        self.assertEqual(r5.returncode, 0)
        s5 = parse_hub_summary(r5.stdout)
        self.assertEqual(s5["downloaded"], 1)

    def test_expired_url_reports_error_tag_and_failed_code(self):
        manifest_path = self._write_manifest(include_expired=True)
        out_dir = self.tmp_dir / "IG" / "test_ig_user"
        cmd = [
            sys.executable,
            str(DOWNLOADER_DIR / "ig_download.py"),
            str(manifest_path),
            "--out-dir",
            str(out_dir),
            "--lang",
            "en",
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(res.returncode, 0)
        s = parse_hub_summary(res.stdout)
        self.assertEqual(s["downloaded"], 3)
        self.assertEqual(s["failed"], 1)
        self.assertIn("CCC333", s["failed_codes"])
        self.assertIn("url_expired", s["error_tags"])

    def test_ig_saves_author_first_naming_and_legacy_compat(self):
        base = f"http://127.0.0.1:{self.media_port}"
        out_dir = self.tmp_dir / "IG" / "test_saved_af"
        saved_dir = out_dir / "saved" / "Art"
        saved_dir.mkdir(parents=True)
        # Pre-existing legacy saved file (UTC_@olduser_OLD111.jpg)
        (saved_dir / "2024-12-29_23-06-40_UTC_@olduser_OLD111.jpg").write_bytes(b"\xff\xd8\xff\xe0" + b"\x00" * 16)

        mf = self.tmp_dir / "ig_saved_af.json"
        mf.write_text(
            json.dumps(
                {
                    "schema_version": 2,
                    "platform": "instagram",
                    "username": "test_saved_af",
                    "posts": [
                        {
                            "shortcode": "OLD111",
                            "taken_at": 1735513600,
                            "owner_username": "olduser",
                            "collection_name": "Art",
                            "sources": ["saved"],
                            "selected": True,
                            "media": [{"type": "image", "url": f"{base}/ok1.jpg", "selected": True}],
                        },
                        {
                            "shortcode": "NEW222",
                            "taken_at": 1735513601,
                            "owner_username": "carol_ig",
                            "collection_name": "Art",
                            "sources": ["saved"],
                            "selected": True,
                            "media": [{"type": "image", "url": f"{base}/ok2.jpg", "selected": True}],
                        },
                    ],
                }
            ),
            encoding="utf-8",
        )
        res = subprocess.run(
            [sys.executable, str(DOWNLOADER_DIR / "ig_download.py"), str(mf), "--out-dir", str(out_dir), "--split-folders", "--lang", "en"],
            capture_output=True, text=True, encoding="utf-8",
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        s = parse_hub_summary(res.stdout)
        self.assertEqual(s["skipped"], 1)  # legacy OLD111 skipped
        self.assertEqual(s["downloaded"], 1)  # NEW222 written with @carol_ig_ first
        self.assertEqual(len(list(saved_dir.glob("@carol_ig_2024-12-29_*_UTC_NEW222.jpg"))), 1)

        orig_root = serve.DOWNLOADER_DIR
        try:
            serve.DOWNLOADER_DIR = self.tmp_dir
            scan = serve.scan_local_archive("instagram", "test_saved_af")
            self.assertIn("OLD111", scan["ids"])
            self.assertIn("NEW222", scan["ids"])
            self.assertIn(1735513600, scan["timestamps"])
            self.assertIn(1735513601, scan["timestamps"])
        finally:
            serve.DOWNLOADER_DIR = orig_root


class TestServeV3MultiPlatform(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Reset server in-memory state cleanly
        with serve.STATE_LOCK:
            serve.MANIFESTS.clear()
            serve.MANIFEST_META.clear()
            serve.LATEST_MANIFEST_ID = None
            serve.JOBS.clear()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), serve.build_handler(0))
        cls.port = cls.httpd.server_address[1]
        # Re-bind handler with actual port so local_origins matches
        cls.httpd.RequestHandlerClass = serve.build_handler(cls.port)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.port}"

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def test_root_html_and_health_v3(self):
        with urllib.request.urlopen(f"{self.base}/", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            html = resp.read().decode("utf-8")
            self.assertIn("Media Manifest Hub", html)
            self.assertIn("EXPECTED_HUB_VERSION = '3.5'", html)

        code, _, data = http_json(f"{self.base}/api/health")
        self.assertEqual(code, 200)
        self.assertTrue(data["ok"])
        self.assertEqual(data["hub_version"], "3.5")
        self.assertTrue(data["supported_platforms"]["instagram"])
        self.assertTrue(data["supported_platforms"]["x"])
        self.assertTrue(data["supported_platforms"]["pinterest"])
        self.assertTrue(data["supported_platforms"]["pixiv"])
        script_names = {s["filename"] for s in data.get("userscripts", [])}
        self.assertIn("ig-archiver.user.js", script_names)
        self.assertIn("x-archiver.user.js", script_names)
        self.assertIn("pinterest-archiver.user.js", script_names)
        self.assertIn("pixiv-archiver.user.js", script_names)

    def test_local_userscript_install_endpoint_and_security(self):
        with urllib.request.urlopen(f"{self.base}/userscript/x-archiver.user.js", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            self.assertIn("javascript", resp.headers.get("Content-Type", ""))
            self.assertEqual(resp.headers.get("Cache-Control"), "no-store")
            body = resp.read().decode("utf-8")
            self.assertIn("// ==UserScript==", body)

        for bad_path in ("/userscript/../downloader/serve.py", "/userscript/not_a_userscript.js"):
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(f"{self.base}{bad_path}", timeout=5)
            self.assertIn(ctx.exception.code, (403, 404))

    def test_cors_allows_supported_platforms_and_blocks_unknown_origins(self):
        for origin in (
            "https://www.instagram.com",
            "https://x.com",
            "https://twitter.com",
            "https://www.pinterest.com",
            "https://uk.pinterest.com",
            "https://www.pinterest.co.uk",
            "https://www.pinterest.jp",
            "https://www.pixiv.net",
        ):
            req = urllib.request.Request(
                f"{self.base}/api/manifest",
                method="OPTIONS",
                headers={"Origin": origin},
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                self.assertEqual(resp.status, 204)
                self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), origin)

        for bad_origin in (
            "https://evil.example.com",
            "https://pinterest.com.evil.com",
            "http://www.pinterest.com",
        ):
            req_bad = urllib.request.Request(
                f"{self.base}/api/manifest",
                method="OPTIONS",
                headers={"Origin": bad_origin},
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req_bad, timeout=5)
            self.assertEqual(ctx.exception.code, 403)

    def test_multi_platform_manifests_and_labels(self):
        # 1. Legacy IG v2 manifest (no platform key -> defaults to instagram)
        ig_manifest = {
            "schema_version": 2,
            "username": "ig_legacy",
            "posts": [{"shortcode": "IG1", "media": [{"type": "image", "url": "https://example.com/1.jpg"}]}],
        }
        c1, _, r1 = http_json(
            f"{self.base}/api/manifest",
            method="POST",
            payload=ig_manifest,
            headers={"Origin": "https://www.instagram.com"},
        )
        self.assertEqual(c1, 200)
        self.assertEqual(r1["platform"], "instagram")

        # 2. X v3 manifest
        x_manifest = json.loads(SAMPLE_X_FIXTURE.read_text(encoding="utf-8"))
        c2, _, r2 = http_json(
            f"{self.base}/api/manifest",
            method="POST",
            payload=x_manifest,
            headers={"Origin": "https://x.com"},
        )
        self.assertEqual(c2, 200)
        self.assertEqual(r2["platform"], "x")

        # 3. Pinterest v3 manifest
        pin_manifest = {
            "schema_version": 3,
            "platform": "pinterest",
            "username": "pin_artist",
            "posts": [
                {
                    "shortcode": "99887766",
                    "board_name": "UI Inspiration",
                    "media": [{"type": "image", "url": "https://i.pinimg.com/originals/a/b/c.jpg"}],
                }
            ],
        }
        c3, _, r3 = http_json(
            f"{self.base}/api/manifest",
            method="POST",
            payload=pin_manifest,
            headers={"Origin": "https://www.pinterest.com"},
        )
        self.assertEqual(c3, 200)
        self.assertEqual(r3["platform"], "pinterest")

        # Verify /api/manifests exposes platform & labels
        cm, _, rm = http_json(f"{self.base}/api/manifests")
        self.assertEqual(cm, 200)
        by_id = {m["id"]: m for m in rm["manifests"]}
        self.assertEqual(by_id[r1["id"]]["label"], "[IG] @ig_legacy")
        self.assertEqual(by_id[r2["id"]]["label"], "[X] @demo_x_creator")
        self.assertEqual(by_id[r3["id"]]["label"], "[Pin] @pin_artist · UI Inspiration")

    def test_download_routing_ig_dry_run_and_uninstalled_platform_graceful_501(self):
        # Pinterest download when pinterest_download.py does not yet exist returns clean 501
        if not (DOWNLOADER_DIR / "pinterest_download.py").is_file():
            pin_manifest = {
                "schema_version": 3,
                "platform": "pinterest",
                "username": "pin_test",
                "posts": [{"shortcode": "1", "media": [{"type": "image", "url": "https://example.com/1.jpg"}]}],
            }
            cp, _, rp = http_json(
                f"{self.base}/api/download",
                method="POST",
                payload={"manifest": pin_manifest, "options": {}},
                headers={"Origin": self.base},
            )
            self.assertEqual(cp, 501)
            self.assertFalse(rp["ok"])
            self.assertIn("pinterest_download.py", rp["error"])

        # IG dry-run download executes end-to-end and cleans temp manifest
        ig_manifest = {
            "schema_version": 2,
            "username": "smoke_ig_dryrun",
            "posts": [
                {
                    "shortcode": "DRY1",
                    "taken_at": 1700000000,
                    "sources": ["post"],
                    "selected": True,
                    "media": [{"type": "image", "url": "https://example.com/a.jpg", "selected": True}],
                }
            ],
        }
        cd, _, rd = http_json(
            f"{self.base}/api/download",
            method="POST",
            payload={"manifest": ig_manifest, "options": {"dry_run": True, "lang": "en"}},
            headers={"Origin": self.base},
        )
        self.assertEqual(cd, 200)
        self.assertEqual(rd["platform"], "instagram")
        job_id = rd["job_id"]

        # Poll until finished
        final = None
        for _ in range(50):
            _, _, st = http_json(f"{self.base}/api/job/{job_id}?offset=0")
            if st["status"] != "running":
                final = st
                break
            time.sleep(0.1)

        self.assertIsNotNone(final)
        self.assertEqual(final["status"], "done")
        self.assertEqual(final["platform"], "instagram")
        self.assertTrue(final["summary"]["dry_run"])
        self.assertEqual(final["summary"]["pending"], 1)

        # Clean up empty dry-run directory created under downloader/IG/smoke_ig_dryrun
        smoke_dir = DOWNLOADER_DIR / "IG" / "smoke_ig_dryrun"
        if smoke_dir.exists():
            shutil.rmtree(smoke_dir, ignore_errors=True)
        ig_root = DOWNLOADER_DIR / "IG"
        if ig_root.exists() and not any(ig_root.iterdir()):
            ig_root.rmdir()
        # Ensure temp hub manifest was deleted
        temp_manifests = list(DOWNLOADER_DIR.glob(f"*_hub_{job_id}_manifest.json"))
        self.assertEqual(temp_manifests, [])

    def test_open_folder_blocks_path_traversal(self):
        for bad in ("../outside", "..", "foo/bar", "foo\\bar", ""):
            c, _, r = http_json(
                f"{self.base}/api/open-folder",
                method="POST",
                payload={"username": bad, "platform": "instagram"},
                headers={"Origin": self.base},
            )
            self.assertEqual(c, 403, f"Expected 403 for {bad!r}, got {c}: {r}")

    def test_build_downloader_cmd_for_x_and_pinterest(self):
        tmp_dir = Path(tempfile.mkdtemp(prefix="serve_cmd_test_"))
        orig_dir = serve.DOWNLOADER_DIR
        try:
            (tmp_dir / "x_download.py").write_text("# stub\n", encoding="utf-8")
            (tmp_dir / "pinterest_download.py").write_text("# stub\n", encoding="utf-8")
            serve.DOWNLOADER_DIR = tmp_dir
            mf = tmp_dir / "m.json"

            cmd_x, err_x = serve.build_downloader_cmd(
                "x",
                mf,
                {
                    "export_mode": "markdown",
                    "image_size": "large",
                    "video_quality": "720p",
                    "split_folders": True,
                    "dry_run": True,
                    "force": True,
                    "workers": 8,
                    "lang": "zh",
                },
                only_codes=["111", "222"],
            )
            self.assertIsNone(err_x)
            self.assertIn("--export-mode", cmd_x)
            self.assertIn("markdown", cmd_x)
            self.assertIn("--image-size", cmd_x)
            self.assertIn("large", cmd_x)
            self.assertIn("--video-quality", cmd_x)
            self.assertIn("720p", cmd_x)
            self.assertIn("--only-codes", cmd_x)
            self.assertIn("111,222", cmd_x)

            cmd_p, err_p = serve.build_downloader_cmd(
                "pinterest",
                mf,
                {"split_folders": True, "workers": 4, "lang": "en"},
            )
            self.assertIsNone(err_p)
            self.assertIn("--split-folders", cmd_p)
            self.assertIn("--workers", cmd_p)
            self.assertIn("4", cmd_p)
        finally:
            serve.DOWNLOADER_DIR = orig_dir
            shutil.rmtree(tmp_dir, ignore_errors=True)


class TestPickerFrontendIntegrity(unittest.TestCase):
    def setUp(self):
        self.html = PICKER_HTML.read_text(encoding="utf-8")
        m = re.search(r"<script>([\s\S]*?)</script>", self.html)
        self.assertIsNotNone(m, "Inline <script> not found in picker/index.html")
        self.script = m.group(1)

    def test_all_referenced_dom_ids_exist_in_html(self):
        html_ids = set(re.findall(r'\bid="([^"]+)"', self.html))
        js_ids = set(re.findall(r"\$\('#([^']+)'\)", self.script))
        missing = sorted(js_ids - html_ids)
        self.assertEqual(missing, [], f"JS references missing DOM IDs: {missing}")

    def test_inline_js_syntax_i18n_parity_and_helpers_via_node(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")

        with tempfile.TemporaryDirectory() as td:
            js_file = Path(td) / "picker_inline.js"
            js_file.write_text(self.script, encoding="utf-8")

            # 1. Syntax check
            chk = subprocess.run([node, "--check", str(js_file)], capture_output=True, text=True)
            self.assertEqual(chk.returncode, 0, f"JS syntax error:\n{chk.stderr}")

            # 2. Extract I18N + pure helpers and verify zh/en parity and multi-platform behavior
            harness = Path(td) / "harness.mjs"
            harness.write_text(
                f"""
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync({json.dumps(str(js_file))}, 'utf8');
// Slice up to DOM event bindings by exposing I18N & pure helpers inside a mock DOM context
const stubEl = () => {{
  const el = {{
    style: {{ setProperty() {{}} }},
    dataset: {{}},
    className: '',
    childElementCount: 0,
    classList: {{ add() {{}}, remove() {{}}, toggle() {{}}, contains() {{ return false; }} }},
    options: [{{}}, {{}}, {{}}, {{}}, {{}}],
    appendChild() {{ el.childElementCount++; }},
    append(...args) {{ el.childElementCount += args.length; }},
    addEventListener() {{}},
    setAttribute() {{}},
    scrollIntoView() {{}},
    checked: false,
    value: 'html',
    innerHTML: '',
    textContent: '',
  }};
  return el;
}};
const elCache = new Map();
const getEl = (id) => {{
  if (!elCache.has(id)) elCache.set(id, stubEl());
  return elCache.get(id);
}};
const sandbox = {{
  console,
  URL,
  URLSearchParams,
  Blob: class {{}},
  FileReader: class {{}},
  setTimeout: () => 0,
  clearTimeout: () => {{}},
  localStorage: {{ getItem: () => null, setItem: () => {{}} }},
  navigator: {{ language: 'en-US' }},
  location: {{ protocol: 'file:', search: '' }},
  history: {{ replaceState: () => {{}} }},
  document: {{
    documentElement: {{ lang: 'en' }},
    title: '',
    body: stubEl(),
    querySelector: (s) => getEl(s),
    querySelectorAll: () => [],
    createElement: () => stubEl(),
    createDocumentFragment: () => stubEl(),
  }},
}};
vm.createContext(sandbox);
vm.runInContext(src + `\\n;globalThis.__EXPORTS__ = {{ I18N, normalizePlatform, getPostUrl, getPostCollections, postMatchesTab, countSelection, getVisiblePosts, openModal, collectDownloadOptions, applyStaticLang, state, loadManifestObject }};`, sandbox);
const exp = sandbox.__EXPORTS__;

// Check I18N parity between zh and en
const zhKeys = Object.keys(exp.I18N.zh).sort();
const enKeys = Object.keys(exp.I18N.en).sort();
if (JSON.stringify(zhKeys) !== JSON.stringify(enKeys)) {{
  const onlyZh = zhKeys.filter(k => !enKeys.includes(k));
  const onlyEn = enKeys.filter(k => !zhKeys.includes(k));
  throw new Error('I18N key mismatch! onlyZh=' + JSON.stringify(onlyZh) + ' onlyEn=' + JSON.stringify(onlyEn));
}}

// Verify normalizePlatform
if (exp.normalizePlatform(undefined) !== 'instagram') throw new Error('default platform not instagram');
if (exp.normalizePlatform('twitter') !== 'x') throw new Error('twitter alias failed');
if (exp.normalizePlatform('Pinterest') !== 'pinterest') throw new Error('pinterest normalize failed');

// Verify getPostUrl per platform
if (!exp.getPostUrl({{ shortcode: 'ABC', sources: ['reel'] }}, 'instagram').includes('/reel/ABC/')) {{
  throw new Error('IG reel url wrong');
}}
if (exp.getPostUrl({{ shortcode: '123', original_author: 'alice' }}, 'x') !== 'https://x.com/alice/status/123') {{
  throw new Error('X post url wrong');
}}
if (exp.getPostUrl({{ shortcode: '999' }}, 'pinterest') !== 'https://www.pinterest.com/pin/999/') {{
  throw new Error('Pinterest pin url wrong');
}}

// Verify X fixture loads cleanly and counts text-only posts accurately
const xFixture = JSON.parse(fs.readFileSync({json.dumps(str(SAMPLE_X_FIXTURE))}, 'utf8'));
exp.loadManifestObject(xFixture);
if (exp.state.platform !== 'x') throw new Error('Loaded X manifest platform mismatch');
const sel = exp.countSelection();
if (sel.totPosts !== 4 || sel.selPosts !== 4 || sel.totFiles !== 3 || sel.selFiles !== 3) {{
  throw new Error('Unexpected X selection count: ' + JSON.stringify(sel));
}}

// Verify X filters (hideReposts, onlyQuotes, collectionFilter, article tab)
exp.state.hideReposts = true;
if (exp.getVisiblePosts().length !== 3) throw new Error('hideReposts filter failed');
exp.state.hideReposts = false;
exp.state.onlyQuotes = true;
if (exp.getVisiblePosts().length !== 1) throw new Error('onlyQuotes filter failed');
exp.state.onlyQuotes = false;

// Verify modal rendering on text-quote post & structured Article blocks
exp.openModal(xFixture.posts[1]);
exp.openModal(xFixture.posts[3]);

// Verify collectDownloadOptions for X
const xOpts = exp.collectDownloadOptions();
if (!('export_mode' in xOpts) || !('image_size' in xOpts) || !('video_quality' in xOpts)) {{
  throw new Error('collectDownloadOptions missing X fields: ' + JSON.stringify(xOpts));
}}

// Verify switching back to legacy IG manifest + zh/en switching
exp.loadManifestObject({{
  schema_version: 2,
  username: 'ig_user',
  posts: [{{ shortcode: 'IG99', taken_at: 1700000000, sources: ['post'], media: [{{ type: 'image', url: 'https://example.com/1.jpg' }}, {{ type: 'video', url: 'https://example.com/2.mp4', missing_url: true }}] }}],
}});
if (exp.state.platform !== 'instagram') throw new Error('Legacy IG fallback failed');
exp.state.lang = 'zh';
exp.applyStaticLang();
exp.state.lang = 'en';
exp.applyStaticLang();
const igOpts = exp.collectDownloadOptions();
if (!('prefer_ytdlp_video' in igOpts) || !('save_captions' in igOpts)) {{
  throw new Error('collectDownloadOptions missing IG fields');
}}

// Verify postMatchesTab for X (strict category separation: repost excluded from own media!)
if (!exp.postMatchesTab(xFixture.posts[3], 'article', 'x')) throw new Error('Article tab match failed');
if (!exp.postMatchesTab(xFixture.posts[3], 'bookmark', 'x')) throw new Error('Bookmark tab match failed');
if (exp.postMatchesTab(xFixture.posts[1], 'media', 'x')) throw new Error('Text-only post should not match media tab');
if (!exp.postMatchesTab(xFixture.posts[2], 'repost', 'x')) throw new Error('Repost tab match failed');
if (exp.postMatchesTab(xFixture.posts[2], 'post', 'x')) throw new Error('Repost must not appear in Original Posts tab');
if (exp.postMatchesTab({{ is_repost: true, media: [{{ type: 'image', url: 'x' }}] }}, 'media', 'x')) {{
  throw new Error('Repost with media must NOT appear in Own Media tab');
}}

// Verify Pinterest fixture loads cleanly, filters by board, renders modal source_url, and collects options
const pinFixture = JSON.parse(fs.readFileSync({json.dumps(str(SAMPLE_PIN_FIXTURE))}, 'utf8'));
exp.loadManifestObject(pinFixture);
if (exp.state.platform !== 'pinterest') throw new Error('Loaded Pinterest manifest platform mismatch');
const pinSel = exp.countSelection();
if (pinSel.totPosts !== 4 || pinSel.totFiles !== 5) {{
  throw new Error('Unexpected Pinterest selection count: ' + JSON.stringify(pinSel));
}}
exp.state.tab = 'board';
if (exp.getVisiblePosts().length !== 3) throw new Error('Pinterest board tab filter failed');
exp.state.tab = 'all';
exp.state.collectionFilter = 'Poster Design';
if (exp.getVisiblePosts().length !== 2) throw new Error('Pinterest board dropdown filter failed');
exp.state.collectionFilter = 'all';
exp.openModal(pinFixture.posts[0]);
const pinOpts = exp.collectDownloadOptions();
if (!('split_folders' in pinOpts) || !('save_metadata' in pinOpts)) {{
  throw new Error('collectDownloadOptions missing Pinterest fields: ' + JSON.stringify(pinOpts));
}}

console.log('NODE_HARNESS_OK', JSON.stringify({{ i18nKeys: zhKeys.length, xSelection: sel, pinSelection: pinSel }}));
""",
                encoding="utf-8",
            )
            run = subprocess.run([node, str(harness)], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, f"Node harness failed:\nSTDOUT: {run.stdout}\nSTDERR: {run.stderr}")
            self.assertIn("NODE_HARNESS_OK", run.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
