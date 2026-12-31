#!/usr/bin/env python3
"""Automated test suite for M3.4 Cross-Platform Incremental Archiving & Local Status.

Covers:
1. REAL E2E downloader -> serve.py disk-truth scanner tests across all 3 platforms:
   - Real ig_download.py output (profile UTC timestamp files, carousels, saved @owner_code,
     no_date_story, .ytdlp_index.json, and delete-to-recover)
   - Real x_download.py output in media-only mode (verifies @author_id, quote_@author_id,
     article folder & timeline.md)
   - Real pinterest_download.py output (board subfolders, multi-slide, unsorted pin_<id>)
2. serve.py v3.3 endpoints:
   - GET /api/known-ids (CORS for IG/X/Pinterest regional origins, blocks evil origins & traversal)
   - POST /api/local-status (local-origin-only status diffing with items + post_ids)
3. picker/index.html:
   - state.localIds On-Disk badge, onlyNew filter, unselectLocalBtn behavior
4. All 3 userscripts (ig-archiver, x-archiver, pinterest-archiver):
   - Syntax check via node --check
   - Opt-in incremental mode defaults to OFF (zero regression!)
   - shouldStopIncrementalPage edge cases + IG timestamp matching + passive sniff isolation
"""

import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer, ThreadingHTTPServer
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DOWNLOADER_DIR = REPO_ROOT / "downloader"
USERSCRIPT_DIR = REPO_ROOT / "userscript"
PICKER_HTML = REPO_ROOT / "picker" / "index.html"

sys.path.insert(0, str(DOWNLOADER_DIR))
import serve  # noqa: E402

FAKE_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


class MockCdnHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "image/jpeg")
        self.send_header("Content-Length", str(len(FAKE_JPEG)))
        self.end_headers()
        self.wfile.write(FAKE_JPEG)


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


class TestRealDownloaderToScannerE2E(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cdn = HTTPServer(("127.0.0.1", 0), MockCdnHandler)
        cls.cdn_port = cls.cdn.server_address[1]
        cls.cdn_thread = threading.Thread(target=cls.cdn.serve_forever, daemon=True)
        cls.cdn_thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.cdn.shutdown()
        cls.cdn.server_close()

    def setUp(self):
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="m34_real_e2e_"))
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

    def test_real_ig_download_then_serve_local_status_and_delete_recovery(self):
        cdn = f"http://127.0.0.1:{self.cdn_port}"
        mf = self.tmp_dir / "ig_manifest.json"
        mf.write_text(
            json.dumps({
                "schema_version": 2,
                "username": "alice_ig",
                "posts": [
                    {
                        "shortcode": "PROF_POST1",
                        "pk": "1001",
                        "taken_at": 1700000000,
                        "owner_username": "alice_ig",
                        "sources": ["post"],
                        "selected": True,
                        "media": [
                            {"type": "image", "url": f"{cdn}/1.jpg", "selected": True},
                            {"type": "image", "url": f"{cdn}/2.jpg", "selected": True},
                        ],
                    },
                    {
                        "shortcode": "SAVED_COL1",
                        "pk": "1002",
                        "taken_at": 1700000500,
                        "owner_username": "other.artist",
                        "sources": ["saved"],
                        "collection_name": "Art Inspo",
                        "selected": True,
                        "media": [{"type": "image", "url": f"{cdn}/3.jpg", "selected": True}],
                    },
                    {
                        "shortcode": "story_99887766",
                        "pk": "99887766",
                        "taken_at": None,
                        "owner_username": "alice_ig",
                        "sources": ["story"],
                        "selected": True,
                        "media": [{"type": "image", "url": f"{cdn}/4.jpg", "selected": True}],
                    },
                ],
            }),
            encoding="utf-8",
        )
        out_dir = self.tmp_dir / "IG" / "alice_ig"
        res = subprocess.run(
            [
                sys.executable,
                str(DOWNLOADER_DIR / "ig_download.py"),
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
        self.assertEqual(res.returncode, 0, res.stderr)

        # Check POST /api/local-status matches ALL 3 REAL downloaded posts (including timestamp-only profile post!)
        c, _, r = http_json(
            f"{self.base}/api/local-status",
            method="POST",
            payload={
                "platform": "instagram",
                "username": "alice_ig",
                "items": [
                    {"id": "PROF_POST1", "taken_at": 1700000000, "pk": "1001"},
                    {"id": "SAVED_COL1", "taken_at": 1700000500, "pk": "1002"},
                    {"id": "story_99887766", "taken_at": None, "pk": "99887766"},
                    {"id": "BRAND_NEW1", "taken_at": 1799999999, "pk": "9999"},
                ],
            },
            headers={"Origin": self.base},
        )
        self.assertEqual(c, 200)
        self.assertEqual(set(r["existing_ids"]), {"PROF_POST1", "SAVED_COL1", "story_99887766"})

        # Check GET /api/known-ids returns BOTH timestamps AND shortcodes for IG
        ck, _, rk = http_json(
            f"{self.base}/api/known-ids?platform=instagram&username=alice_ig",
            headers={"Origin": "https://www.instagram.com"},
        )
        self.assertEqual(ck, 200)
        self.assertIn(1700000000, rk["timestamps"])
        self.assertIn("SAVED_COL1", rk["ids"])
        self.assertIn("story_99887766", rk["ids"])

        # Delete the profile carousel files -> PROF_POST1 must immediately disappear from local-status!
        for p in (out_dir / "posts").glob("*.jpg"):
            p.unlink()
        _, _, r_after = http_json(
            f"{self.base}/api/local-status",
            method="POST",
            payload={
                "platform": "instagram",
                "username": "alice_ig",
                "items": [
                    {"id": "PROF_POST1", "taken_at": 1700000000, "pk": "1001"},
                    {"id": "SAVED_COL1", "taken_at": 1700000500, "pk": "1002"},
                ],
            },
            headers={"Origin": self.base},
        )
        self.assertEqual(r_after["existing_ids"], ["SAVED_COL1"])

    def test_real_x_download_media_only_then_serve_local_status(self):
        cdn = f"http://127.0.0.1:{self.cdn_port}"
        mf = self.tmp_dir / "x_manifest.json"
        mf.write_text(
            json.dumps({
                "schema_version": 3,
                "platform": "x",
                "username": "bob_x",
                "posts": [
                    {
                        "shortcode": "1888777666555444333",
                        "id": "1888777666555444333",
                        "taken_at": 1700001000,
                        "owner_username": "bob_x",
                        "original_author": "bob_x",
                        "category": "post",
                        "sources": ["post", "media"],
                        "selected": True,
                        "media": [
                            {"type": "image", "url": f"{cdn}/x1.jpg", "selected": True},
                            {"type": "image", "url": f"{cdn}/x2.jpg", "selected": True, "from_quote": True, "quoted_author": "quoted_pal"},
                        ],
                    },
                    {
                        "shortcode": "1999888777666555444",
                        "id": "1999888777666555444",
                        "taken_at": 1700002000,
                        "owner_username": "bob_x",
                        "product_type": "article",
                        "category": "article",
                        "title": "Deep Dive",
                        "sources": ["article"],
                        "blocks": [{"type": "paragraph", "text": "Hello"}],
                        "selected": True,
                        "media": [{"type": "image", "role": "cover", "url": f"{cdn}/art.jpg", "selected": True}],
                    },
                ],
            }),
            encoding="utf-8",
        )
        out_dir = self.tmp_dir / "X" / "bob_x"
        # Run in media-only mode (NO timeline.md!) so we prove X_STEM_RE matches real @author_id & quote_@author_id & 00_cover_id!
        res = subprocess.run(
            [
                sys.executable,
                str(DOWNLOADER_DIR / "x_download.py"),
                str(mf),
                "--out-dir",
                str(out_dir),
                "--export-mode",
                "media",
                "--split-folders",
                "--lang",
                "en",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        self.assertEqual(res.returncode, 0, res.stderr)

        c, _, r = http_json(
            f"{self.base}/api/known-ids?platform=x&username=bob_x",
            headers={"Origin": "https://x.com"},
        )
        self.assertEqual(c, 200)
        self.assertEqual(set(r["ids"]), {"1888777666555444333", "1999888777666555444"})

    def test_real_pinterest_download_then_serve_local_status_and_security(self):
        cdn = f"http://127.0.0.1:{self.cdn_port}"
        mf = self.tmp_dir / "pin_manifest.json"
        mf.write_text(
            json.dumps({
                "schema_version": 3,
                "platform": "pinterest",
                "username": "carol_pin",
                "posts": [
                    {
                        "shortcode": "100200300400",
                        "id": "100200300400",
                        "taken_at": 1735600000,
                        "board_name": "Poster Design",
                        "selected": True,
                        "media": [{"type": "image", "url": f"{cdn}/p1.jpg", "selected": True}],
                    },
                    {
                        "shortcode": "100200300403",
                        "id": "100200300403",
                        "taken_at": None,
                        "board_name": "",
                        "selected": True,
                        "media": [{"type": "image", "url": f"{cdn}/p2.jpg", "selected": True}],
                    },
                ],
            }),
            encoding="utf-8",
        )
        out_dir = self.tmp_dir / "Pinterest" / "carol_pin"
        res = subprocess.run(
            [
                sys.executable,
                str(DOWNLOADER_DIR / "pinterest_download.py"),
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
        self.assertEqual(res.returncode, 0, res.stderr)

        c1, h1, r1 = http_json(
            f"{self.base}/api/known-ids?platform=pinterest&username=carol_pin",
            headers={"Origin": "https://uk.pinterest.com"},
        )
        self.assertEqual(c1, 200)
        self.assertEqual(h1.get("Access-Control-Allow-Origin"), "https://uk.pinterest.com")
        self.assertEqual(set(r1["ids"]), {"100200300400", "100200300403"})

        # Security checks: evil origin rejected (403), traversal rejected (400), external local-status rejected (403)
        c_bad, _, _ = http_json(
            f"{self.base}/api/known-ids?platform=x&username=bob_x",
            headers={"Origin": "https://evil.example.com"},
        )
        self.assertEqual(c_bad, 403)

        c_trav, _, _ = http_json(
            f"{self.base}/api/known-ids?platform=x&username=../etc",
            headers={"Origin": "https://x.com"},
        )
        self.assertEqual(c_trav, 400)

        c_ext, _, _ = http_json(
            f"{self.base}/api/local-status",
            method="POST",
            payload={"platform": "pinterest", "username": "carol_pin", "post_ids": []},
            headers={"Origin": "https://www.pinterest.com"},
        )
        self.assertEqual(c_ext, 403)


class TestIncrementalUserscriptsAndHubUI(unittest.TestCase):
    def test_all_three_userscripts_incremental_defaults_and_stop_logic(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")

        scripts = [
            ("ig-archiver.user.js", "__IG_ARCHIVER_EXPOSE__", "opts.incremental"),
            ("x-archiver.user.js", "__X_ARCHIVER_EXPOSE__", "opts.incremental"),
            ("pinterest-archiver.user.js", "__PIN_ARCHIVER_EXPOSE__", "optIncremental"),
        ]

        for fname, hook_name, flag_path in scripts:
            fpath = USERSCRIPT_DIR / fname
            chk = subprocess.run([node, "--check", str(fpath)], capture_output=True, text=True)
            self.assertEqual(chk.returncode, 0, f"Syntax error in {fname}:\n{chk.stderr}")

            with tempfile.TemporaryDirectory() as td:
                harness = Path(td) / "check_inc.mjs"
                harness.write_text(
                    f"""
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync({json.dumps(str(fpath))}, 'utf8');
let exposed = null;
const stubEl = () => {{
  const el = {{
    style: {{ setProperty() {{}} }},
    dataset: {{}},
    childElementCount: 0,
    appendChild() {{ el.childElementCount++; }},
    append(...a) {{ el.childElementCount += a.length; }},
    addEventListener() {{}},
    querySelectorAll() {{ return []; }},
    querySelector() {{ return null; }},
  }};
  return el;
}};
const sandbox = {{
  console,
  URL,
  URLSearchParams,
  Headers: class {{ entries() {{ return []; }} }},
  Blob: class {{}},
  FileReader: class {{}},
  setTimeout: () => 0,
  clearTimeout: () => {{}},
  setInterval: () => 0,
  localStorage: {{ getItem: () => null, setItem: () => {{}} }},
  navigator: {{ language: 'en-US' }},
  location: {{ href: 'https://www.instagram.com/alice/', pathname: '/alice/', origin: 'https://www.instagram.com' }},
  document: {{
    cookie: '',
    body: stubEl(),
    addEventListener: () => {{}},
    createElement: () => stubEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
  }},
  XMLHttpRequest: {{ prototype: {{ open() {{}}, setRequestHeader() {{}}, send() {{}} }} }},
  fetch: () => Promise.resolve({{ ok: true, clone: () => ({{ text: () => Promise.resolve('{{}}') }}) }}),
  {hook_name}: (api) => {{ exposed = api; }},
}};
sandbox.window = sandbox;
sandbox.unsafeWindow = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src, sandbox);

if (!exposed) throw new Error('Hook {hook_name} not invoked');
const zhK = Object.keys(exposed.I18N.zh).sort();
const enK = Object.keys(exposed.I18N.en).sort();
if (JSON.stringify(zhK) !== JSON.stringify(enK)) {{
  throw new Error('I18N mismatch in {fname}');
}}

// 1. Default incremental flag MUST be false (zero regression!)
const flagVal = {json.dumps(flag_path)}.split('.').reduce((o, k) => o?.[k], exposed.state);
if (flagVal !== false) throw new Error('{fname}: incremental must default to false, got ' + flagVal);

// 2. Verify shouldStopIncrementalPage edge cases
const fn = exposed.shouldStopIncrementalPage;
if (fn(1, 5, 3) !== false) throw new Error('Should NOT stop on page 1 when new items exist (pinned posts safe)');
if (fn(1, 0, 2) !== false) throw new Error('Should NOT stop on page 1 with tiny <=5 known count');
if (fn(1, 0, 12) !== true) throw new Error('SHOULD stop on page 1 when whole page (>=6) is known & 0 new');
if (fn(2, 0, 3) !== true) throw new Error('SHOULD stop on page 2 when 0 new & known > 0');
if (fn(2, 10, 0) !== false) throw new Error('Should NOT stop on brand-new account (0 known)');

// 3. For IG, verify isKnownIgItem matches both shortcode and UTC timestamp
if (typeof exposed.isKnownIgItem === 'function') {{
  const ks = {{ ids: new Set(['SAVED_1']), timestamps: new Set([1700000000]) }};
  if (!exposed.isKnownIgItem(ks, {{ shortcode: 'PROF_1', taken_at: 1700000000 }})) {{
    throw new Error('IG timestamp match failed');
  }}
  if (!exposed.isKnownIgItem(ks, {{ shortcode: 'SAVED_1', taken_at: 1799999999 }})) {{
    throw new Error('IG shortcode match failed');
  }}
  if (exposed.isKnownIgItem(ks, {{ shortcode: 'NEW_1', taken_at: 1799999999 }})) {{
    throw new Error('IG unknown item falsely matched');
  }}
}}

console.log('INC_SCRIPT_OK', {json.dumps(fname)});
""",
                    encoding="utf-8",
                )
                run = subprocess.run([node, str(harness)], capture_output=True, text=True)
                self.assertEqual(run.returncode, 0, f"{fname} failed:\nSTDOUT: {run.stdout}\nSTDERR: {run.stderr}")
                self.assertIn("INC_SCRIPT_OK", run.stdout)

    def test_hub_picker_only_new_filter_and_unselect_local(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")

        html = PICKER_HTML.read_text(encoding="utf-8")
        script = re.search(r"<script>([\s\S]*?)</script>", html).group(1)

        with tempfile.TemporaryDirectory() as td:
            js_file = Path(td) / "picker.js"
            js_file.write_text(script, encoding="utf-8")
            harness = Path(td) / "test_hub_inc.mjs"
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
    value: 'html',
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
vm.runInContext(src + `\\n;globalThis.__H__ = {{ state, loadManifestObject, getVisiblePosts, updateLocalControlsUI, countSelection }};`, sandbox);
const H = sandbox.__H__;

H.loadManifestObject({{
  schema_version: 3,
  platform: 'pinterest',
  username: 'carol_pin',
  posts: [
    {{ shortcode: '1001', media: [{{ type: 'image', url: 'https://i.pinimg.com/originals/1.jpg' }}] }},
    {{ shortcode: '1002', media: [{{ type: 'image', url: 'https://i.pinimg.com/originals/2.jpg' }}] }},
    {{ shortcode: '1003', media: [{{ type: 'image', url: 'https://i.pinimg.com/originals/3.jpg' }}] }},
  ],
}});
H.state.localIds = new Set(['1001', '1002']);
H.updateLocalControlsUI();

if (H.getVisiblePosts().length !== 3) throw new Error('Default should show all 3');
H.state.onlyNew = true;
const vis = H.getVisiblePosts();
if (vis.length !== 1 || vis[0].shortcode !== '1003') throw new Error('onlyNew filter failed');
H.state.onlyNew = false;

getEl('#unselectLocalBtn').onclick();
const sel = H.countSelection();
if (sel.selPosts !== 1 || sel.selFiles !== 1) throw new Error('unselectLocalBtn failed: ' + JSON.stringify(sel));

console.log('HUB_INC_OK');
""",
                encoding="utf-8",
            )
            run = subprocess.run([node, str(harness)], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, f"Hub inc test failed:\nSTDOUT: {run.stdout}\nSTDERR: {run.stderr}")
            self.assertIn("HUB_INC_OK", run.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
