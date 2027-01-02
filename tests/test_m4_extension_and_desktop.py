#!/usr/bin/env python3
"""Automated test suite for M4 (Single-Source Build, MV3 Extension, Desktop Hub & Compliance).

Zero external test dependencies (Python stdlib unittest + Node harness):
1. Single-source build & drift check (`node scripts/build.mjs --check`) + deterministic packaging
   + reproducible Firefox AMO source rebuild verification.
2. MV3 store compliance & security audit (Chromium + Firefox manifests, neutral branding,
   zero YouTube redline, zero eval, popup DOM/I18N parity).
3. Three-layer MV3 bridge E2E (MAIN <-> ISOLATED <-> Background <-> live serve.py v3.5)
   including security rejection tests, extension-origin CORS, and panel visibility toggle.
4. Desktop mode & sidecar E2E (`serve.py` v3.5 `--data-dir`, `POST /api/settings`,
   managed `BIN_DIR` tool discovery, `/api/focus`, `/api/shutdown` guard, `hub_sidecar.py`
   downloader dispatch, and Tauri config/assets integrity).
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
from http.server import ThreadingHTTPServer
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DOWNLOADER_DIR = REPO_ROOT / "downloader"
DIST_DIR = REPO_ROOT / "dist"
SRC_EXT_DIR = REPO_ROOT / "src" / "extension"
FIXTURES_DIR = REPO_ROOT / "tests" / "fixtures"

sys.path.insert(0, str(DOWNLOADER_DIR))
import serve  # noqa: E402


def http_json(url: str, method: str = "GET", body: dict | None = None, headers: dict | None = None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = dict(headers or {})
    if data is not None:
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, method=method, headers=req_headers)
    try:
        with urllib.request.urlopen(req, timeout=6) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, dict(resp.headers), json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = raw
        return exc.code, dict(exc.headers), parsed


class TestM4BuildAndCompliance(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        node = shutil.which("node")
        if not node:
            raise unittest.SkipTest("node not installed")
        # Ensure fresh build + release packages exist
        res = subprocess.run([node, str(REPO_ROOT / "scripts" / "build.mjs")], cwd=str(REPO_ROOT), capture_output=True, text=True)
        assert res.returncode == 0, f"build.mjs failed:\n{res.stdout}\n{res.stderr}"
        pkg = subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "package_release.py")], cwd=str(REPO_ROOT), capture_output=True, text=True)
        assert pkg.returncode == 0, f"package_release.py failed:\n{pkg.stdout}\n{pkg.stderr}"

    def test_single_source_userscripts_have_zero_drift(self):
        node = shutil.which("node")
        chk = subprocess.run(
            [node, str(REPO_ROOT / "scripts" / "build.mjs"), "--check"],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
        )
        self.assertEqual(chk.returncode, 0, f"Userscript drift detected:\n{chk.stderr}")

    def test_mv3_manifests_store_compliance_and_neutral_branding(self):
        forbidden_brand_terms = ("instagram", "twitter", "pinterest", "pixiv", "youtube", "youtu.be")
        for browser in ("chromium", "firefox"):
            ext_dir = DIST_DIR / f"extension-{browser}"
            manifest_path = ext_dir / "manifest.json"
            self.assertTrue(manifest_path.is_file(), f"Missing {manifest_path}")
            m = json.loads(manifest_path.read_text(encoding="utf-8"))

            self.assertEqual(m["manifest_version"], 3)
            self.assertEqual(m["default_locale"], "en")
            self.assertEqual(m["name"], "__MSG_extName__")
            self.assertEqual(m.get("description"), "__MSG_extDesc__")

            locales_dir = ext_dir / "_locales"
            for required_loc in ("en", "zh_CN", "zh_TW", "ja"):
                msg_path = locales_dir / required_loc / "messages.json"
                self.assertTrue(msg_path.is_file(), f"Missing {browser} locale {required_loc}")
                msgs = json.loads(msg_path.read_text(encoding="utf-8"))
                loc_name = msgs["extName"]["message"]
                loc_desc = msgs["extDesc"]["message"]
                self.assertEqual(loc_name, "Media Manifest Hub")
                self.assertLessEqual(len(loc_name), 45)
                self.assertTrue(1 <= len(loc_desc) <= 132, f"{browser}/{required_loc} extDesc len={len(loc_desc)}")
                meta_blob = f"{loc_name} {msgs.get('extShortName', {}).get('message', '')} {loc_desc}".lower()
                for term in forbidden_brand_terms:
                    self.assertNotIn(term, meta_blob, f"{browser}/{required_loc} locale metadata leaked '{term}'")

            # Verify Ko-fi & Afdian support links exist in popup & picker
            popup_html = (ext_dir / "popup.html").read_text(encoding="utf-8")
            self.assertIn("https://ko-fi.com/dlany", popup_html)
            self.assertIn("https://afdian.com/a/dlany", popup_html)
            picker_html = (ext_dir / "picker.html").read_text(encoding="utf-8")
            self.assertIn("https://ko-fi.com/dlany", picker_html)
            self.assertIn("https://afdian.com/a/dlany", picker_html)

            # Strict minimal host permissions: no <all_urls>, no YouTube
            all_perms = list(m.get("host_permissions", [])) + list(m.get("optional_host_permissions", []))
            for perm in all_perms:
                low = perm.lower()
                self.assertNotIn("youtube", low)
                self.assertNotIn("youtu.be", low)
                self.assertNotIn("<all_urls>", low)
                self.assertNotEqual(low, "*://*/*")
            self.assertIn("http://127.0.0.1:18765/*", m["host_permissions"])
            self.assertIn("https://www.instagram.com/*", m["host_permissions"])
            self.assertIn("https://x.com/*", m["host_permissions"])
            self.assertIn("https://www.pinterest.com/*", m["host_permissions"])
            self.assertIn("https://www.pixiv.net/*", m["host_permissions"])
            # Required by MV3 DNR modifyHeaders (Pixiv Referer) & CORS-free folder/ZIP fetch()
            self.assertIn("https://i.pximg.net/*", m["host_permissions"])
            self.assertIn("https://s.pximg.net/*", m["host_permissions"])
            self.assertIn("https://*.cdninstagram.com/*", m["host_permissions"])
            self.assertIn("https://pbs.twimg.com/*", m["host_permissions"])
            self.assertIn("https://*.pinimg.com/*", m["host_permissions"])

            # Verify every referenced icon, popup, background & content script exists
            for icon_rel in m.get("icons", {}).values():
                self.assertTrue((ext_dir / icon_rel).is_file(), f"Missing icon {icon_rel}")
            self.assertTrue((ext_dir / m["action"]["default_popup"]).is_file())

            if browser == "firefox":
                self.assertIn("scripts", m["background"])
                for s in m["background"]["scripts"]:
                    self.assertTrue((ext_dir / s).is_file())
                self.assertTrue(m["browser_specific_settings"]["gecko"]["id"])
            else:
                self.assertTrue((ext_dir / m["background"]["service_worker"]).is_file())

            worlds = {cs.get("world") for cs in m.get("content_scripts", [])}
            self.assertIn("MAIN", worlds)
            self.assertIn("ISOLATED", worlds)
            for cs in m["content_scripts"]:
                for js_rel in cs["js"]:
                    js_file = ext_dir / js_rel
                    self.assertTrue(js_file.is_file(), f"Missing content script {js_rel}")

            for check_file in [
                SRC_EXT_DIR / "background.js",
                SRC_EXT_DIR / "content-bridge.js",
                SRC_EXT_DIR / "popup.js",
                SRC_EXT_DIR / "ext-store.js",
                SRC_EXT_DIR / "ext-zip.js",
                SRC_EXT_DIR / "ext-exporters.js",
                SRC_EXT_DIR / "ext-downloader.js",
                REPO_ROOT / "src" / "shared" / "transport.js",
            ]:
                txt = check_file.read_text(encoding="utf-8")
                self.assertNotIn("eval(", txt, f"Forbidden eval() in {check_file}")
                self.assertNotIn("new Function", txt, f"Forbidden new Function in {check_file}")

            # Verify Pure Extension Standalone MV3 permissions & Pixiv DNR ruleset
            self.assertIn("downloads", m["permissions"])
            self.assertIn("declarativeNetRequest", m["permissions"])
            dnr_rules = m.get("declarative_net_request", {}).get("rule_resources", [])
            self.assertTrue(any(r.get("path") == "rules/pixiv_referer.json" for r in dnr_rules))
            rule_file = ext_dir / "rules" / "pixiv_referer.json"
            self.assertTrue(rule_file.is_file())
            rules_json = json.loads(rule_file.read_text(encoding="utf-8"))
            self.assertEqual(len(rules_json), 1)
            self.assertEqual(rules_json[0]["condition"]["urlFilter"], "||pximg.net/")
            self.assertEqual(rules_json[0]["action"]["requestHeaders"][0]["header"], "Referer")
            self.assertEqual(rules_json[0]["action"]["requestHeaders"][0]["value"], "https://www.pixiv.net/")

            # Verify built-in Picker is MV3 CSP-compliant (zero inline script, zero inline event handlers)
            ext_picker_html = (ext_dir / "picker.html").read_text(encoding="utf-8")
            for sm in re.finditer(r"<script\b[^>]*>([\s\S]*?)</script>", ext_picker_html, re.IGNORECASE):
                self.assertEqual(
                    sm.group(1).strip(),
                    "",
                    f"{browser} picker.html must not contain inline script code",
                )
            self.assertIsNone(
                re.search(r"\son(?:click|change|input|error|load|submit)\s*=", ext_picker_html, re.IGNORECASE),
                f"{browser} picker.html must not contain inline event handlers",
            )
            for script_name in ("ext-store.js", "ext-zip.js", "ext-exporters.js", "ext-downloader.js", "picker.js"):
                sf = ext_dir / script_name
                self.assertTrue(sf.is_file(), f"Missing {script_name} in {browser} build")
                chk = subprocess.run([shutil.which("node"), "--check", str(sf)], capture_output=True, text=True)
                self.assertEqual(chk.returncode, 0, f"Syntax error in {browser}/{script_name}:\n{chk.stderr}")

    def test_popup_dom_ids_and_i18n_parity(self):
        html = (SRC_EXT_DIR / "popup.html").read_text(encoding="utf-8")
        js = (SRC_EXT_DIR / "popup.js").read_text(encoding="utf-8")
        html_ids = set(re.findall(r'\bid="([^"]+)"', html))
        ref_ids = set(re.findall(r"\$\('([^']+)'\)", js))
        missing = ref_ids - html_ids
        self.assertEqual(missing, set(), f"popup.js references missing HTML IDs: {missing}")

        node = shutil.which("node")
        chk = subprocess.run([node, "--check", str(SRC_EXT_DIR / "popup.js")], capture_output=True, text=True)
        self.assertEqual(chk.returncode, 0, chk.stderr)

    def test_all_four_mv3_main_scripts_boot_and_guard_double_injection(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")

        cases = [
            ("instagram.main.js", "__IG_ARCHIVER_EXPOSE__", "__MMH_LOADED_INSTAGRAM__", "https://www.instagram.com/alice/"),
            ("x.main.js", "__X_ARCHIVER_EXPOSE__", "__MMH_LOADED_X__", "https://x.com/alice"),
            ("pinterest.main.js", "__PIN_ARCHIVER_EXPOSE__", "__MMH_LOADED_PINTEREST__", "https://www.pinterest.com/alice/board/"),
            ("pixiv.main.js", "__PIXIV_ARCHIVER_EXPOSE__", "__MMH_LOADED_PIXIV__", "https://www.pixiv.net/users/12345/artworks"),
        ]
        for fname, expose_hook, guard_key, page_url in cases:
            script_path = DIST_DIR / "extension-chromium" / "platforms" / fname
            self.assertTrue(script_path.is_file(), f"Missing {script_path}")
            chk = subprocess.run([node, "--check", str(script_path)], capture_output=True, text=True)
            self.assertEqual(chk.returncode, 0, f"Syntax error in {fname}:\n{chk.stderr}")

            harness = f"""
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const src = fs.readFileSync({json.dumps(str(script_path))}, 'utf8');
const u = new URL({json.dumps(page_url)});

// 1. Boots cleanly in MV3 MAIN world (no GM_xmlhttpRequest, no unsafeWindow)
let exposed = null;
const posted = [];
const stubEl = () => ({{
  style: {{ setProperty() {{}} }},
  dataset: {{}},
  childElementCount: 0,
  appendChild() {{}},
  append() {{}},
  addEventListener() {{}},
  querySelectorAll() {{ return []; }},
  querySelector() {{ return null; }},
}});
const sb1 = {{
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
  location: {{ href: u.href, pathname: u.pathname, origin: u.origin, search: u.search }},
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
  addEventListener: () => {{}},
  postMessage: (d) => posted.push(d),
  {expose_hook}: (api) => {{ exposed = api; }},
}};
sb1.window = sb1;
sb1.globalThis = sb1;
vm.createContext(sb1);
vm.runInContext(src, sb1);
assert.ok(exposed, 'MV3 MAIN script did not expose API');
assert.ok(posted.some((m) => m?.__proto_id === 'mmh-mv3-bridge-v1' && m?.action === 'panel:get-visibility'));

const guardPostedBefore = posted.length;
const sb2 = {{
  ...sb1,
  fetch: () => Promise.resolve({{ ok: true }}),
}};
delete sb2.{expose_hook};
sb2.window = sb2;
sb2.globalThis = sb2;
const origFetchRef = sb2.fetch;
vm.createContext(sb2);
vm.runInContext(src, sb2);
assert.equal(sb2.{guard_key}, 'extension');
const afterFirstCount = posted.length;
assert.ok(afterFirstCount > guardPostedBefore, 'First browser boot should send initial visibility RPC');
const wrappedOnce = sb2.fetch;
if ({json.dumps(fname)} !== 'pixiv.main.js') {{
  assert.notEqual(wrappedOnce, origFetchRef);
}}
vm.runInContext(src, sb2);
assert.equal(sb2.fetch, wrappedOnce, 'Double injection must not re-wrap fetch');
assert.equal(posted.length, afterFirstCount, 'Double injection must exit immediately without re-initializing');
console.log('MV3_MAIN_OK', {json.dumps(fname)});
"""
            with tempfile.TemporaryDirectory() as td:
                hp = Path(td) / "check_main.mjs"
                hp.write_text(harness, encoding="utf-8")
                run = subprocess.run([node, str(hp)], capture_output=True, text=True)
                self.assertEqual(run.returncode, 0, f"{fname} failed:\n{run.stdout}\n{run.stderr}")
                self.assertIn("MV3_MAIN_OK", run.stdout)

    def test_reproducible_amo_source_rebuild_matches_xpi(self):
        node = shutil.which("node")
        m = json.loads((DIST_DIR / "extension-firefox" / "manifest.json").read_text(encoding="utf-8"))
        ver = m["version"]
        xpi_path = DIST_DIR / f"media-manifest-hub-firefox-v{ver}.xpi"
        amo_src = DIST_DIR / f"media-manifest-hub-amo-source-v{ver}.zip"
        sums_path = DIST_DIR / "SHA256SUMS.txt"

        self.assertTrue(xpi_path.is_file())
        self.assertTrue(amo_src.is_file())
        self.assertTrue(sums_path.is_file())
        self.assertIn(xpi_path.name, sums_path.read_text(encoding="utf-8"))

        with tempfile.TemporaryDirectory() as td:
            extract_root = Path(td)
            with zipfile.ZipFile(amo_src, "r") as zf:
                zf.extractall(extract_root)
            rebuilt = subprocess.run(
                [node, str(extract_root / "scripts" / "build.mjs"), "--extension"],
                cwd=str(extract_root),
                capture_output=True,
                text=True,
            )
            self.assertEqual(rebuilt.returncode, 0, f"AMO rebuild failed:\n{rebuilt.stderr}")

            rebuilt_ff = extract_root / "dist" / "extension-firefox"
            with zipfile.ZipFile(xpi_path, "r") as zf:
                for name in zf.namelist():
                    orig_bytes = zf.read(name)
                    rebuilt_file = rebuilt_ff / name
                    self.assertTrue(rebuilt_file.is_file(), f"Missing rebuilt file: {name}")
                    self.assertEqual(
                        orig_bytes,
                        rebuilt_file.read_bytes(),
                        f"Non-reproducible mismatch in {name}",
                    )


class TestM4MV3BridgeAndServeV35(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.orig_data_dir = serve.DATA_DIR
        cls.orig_bin_dir = serve.BIN_DIR
        cls.orig_config_file = serve.CONFIG_FILE
        cls.orig_desktop = serve.DESKTOP_MODE

        cls.tmp_root = Path(tempfile.mkdtemp(prefix="mmh_m4_test_"))
        serve.DATA_DIR = cls.tmp_root / "archive_data"
        serve.DATA_DIR.mkdir(parents=True, exist_ok=True)
        serve.BIN_DIR = cls.tmp_root / "managed_bin"
        serve.BIN_DIR.mkdir(parents=True, exist_ok=True)
        serve.CONFIG_FILE = cls.tmp_root / "hub_config.json"
        serve.DESKTOP_MODE = False

        # Seed a local Pixiv file inside custom DATA_DIR to test known-ids scanning
        pix_dir = serve.DATA_DIR / "Pixiv" / "test_artist"
        pix_dir.mkdir(parents=True, exist_ok=True)
        (pix_dir / "2026-01-01_12345678_p0.jpg").write_bytes(b"fakeimg")

        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), serve.build_handler(0))
        cls.port = cls.httpd.server_address[1]
        cls.httpd.RequestHandlerClass = serve.build_handler(cls.port)
        cls.base = f"http://127.0.0.1:{cls.port}"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        serve.DATA_DIR = cls.orig_data_dir
        serve.BIN_DIR = cls.orig_bin_dir
        serve.CONFIG_FILE = cls.orig_config_file
        serve.DESKTOP_MODE = cls.orig_desktop
        shutil.rmtree(cls.tmp_root, ignore_errors=True)

    def test_extension_origins_allowed_and_evil_origin_blocked(self):
        chrome_ext = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        firefox_ext = "moz-extension://12345678-1234-1234-1234-123456789abc"

        for ext_origin in (chrome_ext, firefox_ext):
            code, hdrs, data = http_json(
                f"{self.base}/api/known-ids?platform=pixiv&username=test_artist",
                headers={"Origin": ext_origin},
            )
            self.assertEqual(code, 200)
            self.assertTrue(data["ok"])
            self.assertIn("12345678", data["ids"])
            self.assertEqual(hdrs.get("Access-Control-Allow-Origin"), ext_origin)

        # Evil web origin remains strictly blocked
        code, _, _ = http_json(
            f"{self.base}/api/known-ids?platform=pixiv&username=test_artist",
            headers={"Origin": "https://evil.example.com"},
        )
        self.assertEqual(code, 403)

        # Local-only settings endpoint rejects extension origins too
        code, _, _ = http_json(
            f"{self.base}/api/settings",
            method="POST",
            body={"data_dir": str(self.tmp_root / "new_dir")},
            headers={"Origin": chrome_ext},
        )
        self.assertEqual(code, 403)

    def test_custom_data_dir_settings_persistence_and_managed_bin_detection(self):
        # 1. Managed tool binary in BIN_DIR is detected by check_env()
        fake_ytdlp = serve.BIN_DIR / ("yt-dlp.exe" if sys.platform.startswith("win") else "yt-dlp")
        fake_ytdlp.write_bytes(b"#!/bin/sh\necho fake\n")
        code, _, health = http_json(f"{self.base}/api/health")
        self.assertEqual(code, 200)
        self.assertEqual(health["hub_version"], "3.5")
        self.assertTrue(health["extension_ready"])
        self.assertTrue(health["is_custom_data_dir"])
        self.assertTrue(health["env"]["ytdlp"])
        self.assertTrue(health["env"]["ytdlp_managed"])

        # 2. Switch data_dir via POST /api/settings (local origin)
        new_dir = self.tmp_root / "switched_archive"
        code, _, res = http_json(
            f"{self.base}/api/settings",
            method="POST",
            body={"data_dir": str(new_dir)},
            headers={"Origin": self.base},
        )
        self.assertEqual(code, 200)
        self.assertTrue(res["ok"])
        self.assertEqual(Path(res["data_dir"]).resolve(), new_dir.resolve())
        self.assertTrue(serve.CONFIG_FILE.is_file())
        saved_cfg = json.loads(serve.CONFIG_FILE.read_text(encoding="utf-8"))
        self.assertEqual(Path(saved_cfg["data_dir"]).resolve(), new_dir.resolve())

        # 3. Reject empty or root path
        code, _, _ = http_json(
            f"{self.base}/api/settings",
            method="POST",
            body={"data_dir": ""},
            headers={"Origin": self.base},
        )
        self.assertEqual(code, 400)

        # 4. Shutdown endpoint is blocked when DESKTOP_MODE is False
        code, _, _ = http_json(
            f"{self.base}/api/shutdown",
            method="POST",
            body={},
            headers={"Origin": self.base},
        )
        self.assertEqual(code, 403)

        # Restore original test DATA_DIR for sibling tests
        serve.DATA_DIR = self.tmp_root / "archive_data"

    def test_mv3_three_layer_bridge_security_and_live_hub_roundtrip(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")

        harness_code = f"""
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import assert from 'node:assert/strict';

function localHttpFetch(urlStr, opts = {{}}) {{
  return new Promise((resolve, reject) => {{
    const u = new URL(urlStr);
    const bodyBuf = opts.body ? Buffer.from(opts.body, 'utf8') : null;
    const req = http.request(
      {{
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: opts.method || 'GET',
        headers: {{
          Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          ...(bodyBuf ? {{ 'Content-Length': bodyBuf.length }} : {{}}),
          ...(opts.headers || {{}}),
        }},
      }},
      (res) => {{
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {{
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({{
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            text: async () => text,
          }});
        }});
      }}
    );
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  }});
}}

const storeSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / 'ext-store.js'))}, 'utf8');
const bgSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / 'background.js'))}, 'utf8')
  .replaceAll('http://127.0.0.1:18765', {json.dumps(self.base)});
const isoSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / 'content-bridge.js'))}, 'utf8');

// 1. Load ext-store.js + background.js in a clean MV3 mock environment
const storageMap = {{}};
let bgApi = null;
let bgMsgListener = null;
let createdTabs = [];
const mockChromeBg = {{
  storage: {{
    local: {{
      async get(k) {{ return {{ [k]: storageMap[k] }}; }},
      async set(obj) {{ Object.assign(storageMap, obj); }},
    }},
  }},
  tabs: {{
    async query() {{ return []; }},
    async create(opts) {{ createdTabs.push(opts); return {{ id: 99 }}; }},
    async update() {{}},
    async sendMessage() {{}},
  }},
  runtime: {{
    getURL(rel) {{ return `chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/${{rel}}`; }},
    onMessage: {{ addListener(fn) {{ bgMsgListener = fn; }} }},
    onInstalled: {{ addListener() {{}} }},
    onStartup: {{ addListener() {{}} }},
  }},
}};
const bgSandbox = {{
  console,
  URL,
  URLSearchParams,
  fetch: localHttpFetch,
  AbortController,
  setTimeout,
  clearTimeout,
  chrome: mockChromeBg,
  __MMH_BG_EXPOSE__: (api) => {{ bgApi = api; }},
}};
bgSandbox.globalThis = bgSandbox;
vm.createContext(bgSandbox);
vm.runInContext(storeSrc, bgSandbox);
vm.runInContext(bgSrc, bgSandbox);
assert.ok(bgApi, 'background.js did not expose test API');

// 2. Security invariants on background RPC
const badPlat = await bgApi.handleRpc('hub:known-ids', {{ platform: 'youtube', username: 'alice' }});
assert.equal(badPlat.ok, false);
assert.equal(badPlat.status, 400);

const badUser = await bgApi.handleRpc('hub:known-ids', {{ platform: 'x', username: '../etc/passwd' }});
assert.equal(badUser.ok, false);
assert.equal(badUser.status, 400);

const badBundle = await bgApi.handleRpc('x:fetch-bundle', {{ url: 'https://www.youtube.com/watch?v=1' }});
assert.equal(badBundle.ok, false);
assert.equal(badBundle.status, 403);

assert.equal(
  bgApi.X_BUNDLE_URL_RE.test('https://abs.twimg.com/responsive-web/client-web/main.abc123.js'),
  true
);
assert.equal(
  bgApi.X_BUNDLE_URL_RE.test('https://evil.com/responsive-web/client-web/main.js'),
  false
);

// 3. Wire ISOLATED world content-bridge.js to background listener
const messageListeners = [];
let isoOnMsg = null;
const pageWin = {{
  location: {{ origin: 'https://www.pixiv.net' }},
  addEventListener(ev, fn) {{ if (ev === 'message') messageListeners.push(fn); }},
  postMessage(data) {{
    for (const fn of [...messageListeners]) {{
      fn({{ source: pageWin, data }});
    }}
  }},
}};
const isoSandbox = {{
  console,
  window: pageWin,
  location: pageWin.location,
  chrome: {{
    runtime: {{
      lastError: null,
      sendMessage(msg, cb) {{
        bgMsgListener(msg, {{}}, (resp) => cb && cb(resp));
      }},
      onMessage: {{ addListener(fn) {{ isoOnMsg = fn; }} }},
    }},
  }},
}};
isoSandbox.globalThis = isoSandbox;
vm.createContext(isoSandbox);
vm.runInContext(isoSrc, isoSandbox);

// 4. Disallowed action from MAIN -> ISOLATED is rejected with 403
const blockedResp = await new Promise((resolve) => {{
  const handler = (ev) => {{
    if (ev.data?.dir === 'iso->main' && ev.data?.reqId === 'req_bad') resolve(ev.data.response);
  }};
  pageWin.addEventListener('message', handler);
  pageWin.postMessage({{ __proto_id: 'mmh-mv3-bridge-v1', dir: 'main->iso', reqId: 'req_bad', action: 'evil:steal', payload: {{}} }});
}});
assert.equal(blockedResp.ok, false);
assert.equal(blockedResp.status, 403);

// 5. Real round-trip: MAIN -> ISOLATED -> Background -> Live serve.py v3.5 (/api/known-ids & /api/manifest)
const knownResp = await new Promise((resolve) => {{
  pageWin.addEventListener('message', (ev) => {{
    if (ev.data?.dir === 'iso->main' && ev.data?.reqId === 'req_known') resolve(ev.data.response);
  }});
  pageWin.postMessage({{
    __proto_id: 'mmh-mv3-bridge-v1',
    dir: 'main->iso',
    reqId: 'req_known',
    action: 'hub:known-ids',
    payload: {{ platform: 'pixiv', username: 'test_artist' }},
  }});
}});
assert.equal(knownResp.ok, true, 'knownResp failed: ' + JSON.stringify(knownResp));
const knownJson = JSON.parse(knownResp.text);
assert.equal(knownJson.ok, true);
assert.ok(knownJson.ids.includes('12345678'));

const postResp = await new Promise((resolve) => {{
  pageWin.addEventListener('message', (ev) => {{
    if (ev.data?.dir === 'iso->main' && ev.data?.reqId === 'req_post') resolve(ev.data.response);
  }});
  pageWin.postMessage({{
    __proto_id: 'mmh-mv3-bridge-v1',
    dir: 'main->iso',
    reqId: 'req_post',
    action: 'hub:post-manifest',
    payload: {{
      payload: {{
        schema_version: 3,
        platform: 'pixiv',
        username: 'test_artist',
        posts: [{{ id: '99999', shortcode: '99999', media: [] }}],
      }},
    }},
  }});
}});
assert.equal(postResp.ok, true, 'postResp failed: ' + JSON.stringify(postResp));
const postJson = JSON.parse(postResp.text);
assert.equal(postJson.ok, true);
assert.ok(postJson.hub_url.startsWith({json.dumps(self.base)}));

// 6. Popup status check + visibility relay from background -> ISOLATED -> MAIN
const popupStatus = await bgApi.handlePopupMessage({{ type: 'popup:get-status' }});
assert.equal(popupStatus.hubOnline, true);
assert.equal(popupStatus.health.hub_version, '3.5');

let gotVisibility = null;
pageWin.addEventListener('message', (ev) => {{
  if (ev.data?.dir === 'iso->main' && ev.data?.event === 'panel:visibility') {{
    gotVisibility = ev.data.hidden;
  }}
}});
isoOnMsg({{ type: 'panel:set-visibility', hidden: true }});
assert.equal(gotVisibility, true);
isoOnMsg({{ type: 'panel:set-visibility', hidden: false }});
assert.equal(gotVisibility, false);

console.log('M4_BRIDGE_E2E_OK');
"""
        with tempfile.TemporaryDirectory() as td:
            hpath = Path(td) / "test_bridge.mjs"
            hpath.write_text(harness_code, encoding="utf-8")
            run = subprocess.run([node, str(hpath)], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, f"Bridge E2E failed:\nSTDOUT:\n{run.stdout}\nSTDERR:\n{run.stderr}")
            self.assertIn("M4_BRIDGE_E2E_OK", run.stdout)

    def test_pure_extension_standalone_fallback_downloader_and_exporters(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")

        with tempfile.TemporaryDirectory() as td:
            zip_out_path = Path(td) / "test_pixiv_out.zip"
            harness = f"""
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const storeSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / 'ext-store.js'))}, 'utf8');
const zipSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / 'ext-zip.js'))}, 'utf8');
const ugoiraSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / 'ext-ugoira.js'))}, 'utf8');
const expSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / 'ext-exporters.js'))}, 'utf8');
const dlSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / 'ext-downloader.js'))}, 'utf8');
const bgSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / 'background.js'))}, 'utf8');

// Simulate offline local Hub (normal user with ONLY the browser extension!)
let bgApi = null;
const openedTabs = [];
const storageMap = {{}};
const sb = {{
  console,
  URL,
  URLSearchParams,
  Blob: globalThis.Blob,
  Response: globalThis.Response,
  ReadableStream: globalThis.ReadableStream,
  DecompressionStream: globalThis.DecompressionStream,
  TextEncoder,
  TextDecoder,
  Uint8Array,
  Uint32Array,
  ArrayBuffer,
  DataView,
  AbortController,
  setTimeout,
  clearTimeout,
  fetch: async () => {{ throw new Error('ECONNREFUSED'); }},
  chrome: {{
    storage: {{
      local: {{
        async get(k) {{ return {{ [k]: storageMap[k] }}; }},
        async set(obj) {{ Object.assign(storageMap, obj); }},
      }},
    }},
    tabs: {{
      async query() {{ return []; }},
      async create(opts) {{ openedTabs.push(opts.url); return {{ id: 101 }}; }},
      async update() {{}},
    }},
    runtime: {{
      getURL(rel) {{ return `chrome-extension://extstandaloneid/${{rel}}`; }},
      onMessage: {{ addListener() {{}} }},
      onInstalled: {{ addListener() {{}} }},
      onStartup: {{ addListener() {{}} }},
    }},
  }},
  __MMH_BG_EXPOSE__: (api) => {{ bgApi = api; }},
}};
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(storeSrc, sb);
vm.runInContext(zipSrc, sb);
vm.runInContext(ugoiraSrc, sb);
vm.runInContext(expSrc, sb);
vm.runInContext(dlSrc, sb);
vm.runInContext(bgSrc, sb);

const store = sb.MMHExtStore;
const zipMod = sb.MMHExtZip;
const ugoiraMod = sb.MMHExtUgoira;
const downloader = sb.MMHExtDownloader;
const exporters = sb.MMHExtExporters;

// 1. Offline post-manifest automatically falls back to Extension IndexedDB + built-in picker.html
const xManifest = JSON.parse(fs.readFileSync({json.dumps(str(FIXTURES_DIR / 'sample_x_manifest_v3.json'))}, 'utf8'));
const postRes = await bgApi.handleRpc('hub:post-manifest', {{ payload: xManifest }});
assert.equal(postRes.ok, true);
const postData = JSON.parse(postRes.text);
assert.equal(postData.mode, 'extension');
assert.ok(postData.hub_url.startsWith('chrome-extension://extstandaloneid/picker.html?ext_id='));

const openRes = await bgApi.handleRpc('hub:open', {{ url: postData.hub_url }});
assert.equal(openRes.ok, true);
assert.equal(openedTabs[0], postData.hub_url);

const popupStatus = await bgApi.handlePopupMessage({{ type: 'popup:get-status' }});
assert.equal(popupStatus.hubOnline, false);
assert.equal(popupStatus.standaloneReady, true);
assert.equal(popupStatus.extManifestCount, 1);

// 2. Mock FileSystemDirectoryHandle (Direct Folder Mode — 0 Save As popups + true disk-truth dedup!)
function makeMockDirHandle(name = 'ArchiveRoot') {{
  const dirs = new Map();
  const files = new Map();
  const handle = {{
    name,
    async *values() {{
      for (const [fname, raw] of files.entries()) {{
        yield {{
          kind: 'file',
          name: fname,
          async getFile() {{ return {{ size: raw.byteLength }}; }},
        }};
      }}
    }},
    async getDirectoryHandle(sub, opts = {{}}) {{
      if (!dirs.has(sub)) {{
        if (!opts.create) throw new Error('ENOENT');
        dirs.set(sub, makeMockDirHandle(sub));
      }}
      return dirs.get(sub);
    }},
    async getFileHandle(fname, opts = {{}}) {{
      if (!files.has(fname)) {{
        if (!opts.create) throw new Error('ENOENT');
        files.set(fname, new Uint8Array(0));
      }}
      return {{
        async getFile() {{
          const raw = files.get(fname);
          return {{
            size: raw.byteLength,
            async text() {{ return new TextDecoder().decode(raw); }},
          }};
        }},
        async createWritable() {{
          const chunks = [];
          return {{
            async write(data) {{
              chunks.push(data instanceof Uint8Array ? data : new TextEncoder().encode(String(data)));
            }},
            async close() {{
              const total = chunks.reduce((a, c) => a + c.byteLength, 0);
              const merged = new Uint8Array(total);
              let off = 0;
              for (const c of chunks) {{ merged.set(c, off); off += c.byteLength; }}
              files.set(fname, merged);
            }},
          }};
        }},
      }};
    }},
    listPaths(prefix = '') {{
      const out = [];
      for (const [k, v] of files.entries()) out.push({{ path: prefix ? `${{prefix}}/${{k}}` : k, size: v.byteLength }});
      for (const [d, sub] of dirs.entries()) out.push(...sub.listPaths(prefix ? `${{prefix}}/${{d}}` : d));
      return out;
    }},
    readUtf8(relPath) {{
      const parts = String(relPath).split('/').filter(Boolean);
      const fname = parts.pop();
      for (const seg of parts) {{
        const sub = dirs.get(seg);
        if (!sub) return null;
        return sub.readUtf8([...parts.slice(parts.indexOf(seg) + 1), fname].join('/'));
      }}
      const raw = files.get(fname);
      return raw ? new TextDecoder().decode(raw) : null;
    }},
  }};
  return handle;
}}

function makeMockFetch(failUrls = new Set()) {{
  const called = [];
  const fn = async (url) => {{
    called.push(url);
    if (failUrls.has(url)) return {{ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }};
    const bytes = new TextEncoder().encode('FAKE_MEDIA_BYTES_' + url);
    return {{ ok: true, status: 200, arrayBuffer: async () => bytes.buffer }};
  }};
  return {{ fn, called }};
}}

// 2a. X Direct Folder Mode (ZERO chrome.downloads calls!) + true disk-truth dedup on re-run
const xDir = makeMockDirHandle('MyArchives');
const xFetch = makeMockFetch();
let unexpectedDownloadCalls = 0;
const forbidDownloadsApi = {{ download() {{ unexpectedDownloadCalls += 1; }} }};
const xRun = await downloader.runDownloadJob(
  xManifest,
  {{ export_mode: 'html', image_size: 'orig', video_quality: '720p', split_folders: true }},
  {{ dirHandle: xDir, fetchFn: xFetch.fn, downloadsApi: forbidDownloadsApi, store, exporters, zipMod }}
);
assert.equal(xRun.status, 'done');
assert.equal(xRun.saveMode, 'folder');
assert.equal(unexpectedDownloadCalls, 0, 'Folder mode must NEVER trigger chrome.downloads popups');
assert.ok(xRun.summary.downloaded >= 1);
const xPaths = xDir.listPaths().map((x) => x.path);
assert.ok(xPaths.some((p) => p.endsWith('/timeline.md')));
assert.ok(xPaths.some((p) => p.endsWith('/timeline.html')));

// Re-running on same folder skips all already-written files via disk-truth check!
const xRerun = await downloader.runDownloadJob(
  xManifest,
  {{ export_mode: 'media', split_folders: true, force: false }},
  {{ dirHandle: xDir, fetchFn: xFetch.fn, downloadsApi: forbidDownloadsApi, store, exporters, zipMod }}
);
assert.equal(xRerun.status, 'done');
assert.equal(xRerun.summary.downloaded, 0);
assert.ok(xRerun.summary.skipped >= 1);

// Verify offline known-ids returns downloaded X post IDs
const knownRes = await bgApi.handleRpc('hub:known-ids', {{ platform: 'x', username: xManifest.username }});
assert.equal(knownRes.ok, true);
assert.ok(JSON.parse(knownRes.text).ids.length >= 1);

// 2b. Pinterest Direct Folder Mode with automatic .png/.jpg/.webp fallback
const pinDir = makeMockDirHandle('PinOut');
const pinManifest = {{
  schema_version: 3,
  platform: 'pinterest',
  username: 'pin_demo',
  posts: [
    {{
      id: '100001',
      shortcode: '100001',
      board_name: 'Art Board',
      title: 'Test Pin',
      media: [
        {{
          type: 'image',
          url: 'https://i.pinimg.com/originals/aa/bb/cc/test.jpg',
          thumbnail_url: 'https://i.pinimg.com/736x/aa/bb/cc/test.jpg',
        }},
      ],
    }},
  ],
}};
const pinFetch = makeMockFetch(new Set(['https://i.pinimg.com/originals/aa/bb/cc/test.jpg']));
const pinRun = await downloader.runDownloadJob(
  pinManifest,
  {{ split_folders: true, save_metadata: true }},
  {{ dirHandle: pinDir, fetchFn: pinFetch.fn, store, exporters, zipMod }}
);
assert.equal(pinRun.status, 'done');
assert.equal(pinRun.summary.downloaded, 1);
assert.ok(pinFetch.called.some((u) => u.endsWith('/test.png')));
assert.ok(pinDir.listPaths().some((p) => p.path.endsWith('/pins.md')));

// 2c. Pixiv Single-ZIP Mode (writes real PKZIP to disk -> Python zipfile verifies CRC32 & UTF-8 entries!)
const pixManifest = JSON.parse(fs.readFileSync({json.dumps(str(FIXTURES_DIR / 'sample_pixiv_manifest_v3.json'))}, 'utf8'));
const pixFetch = makeMockFetch();
let builtZipCount = 0;
const pixRun = await downloader.runDownloadJob(
  pixManifest,
  {{ ugoira_format: 'mp4', split_folders: true, save_metadata: true }},
  {{
    dirHandle: null,
    fetchFn: pixFetch.fn,
    store,
    exporters,
    zipMod,
    async onZipReady(zb) {{
      builtZipCount += 1;
      fs.writeFileSync({json.dumps(str(zip_out_path))}, zb.buildUint8Array());
    }},
  }}
);
assert.equal(pixRun.status, 'done');
assert.equal(pixRun.saveMode, 'zip');
assert.equal(builtZipCount, 1, 'ZIP mode must emit AT MOST ONE zip archive');
assert.ok(pixRun.summary.companion_needed >= 1);
assert.ok(pixRun.summary.error_tags.includes('desktop_companion_optional'));

// 2d. IG Direct Folder Mode: resolves real MP4 via /api/v1/media/<pk>/info/ & /embed/captioned/,
//     NEVER saves a cover .jpg as a fake video!
const igDir = makeMockDirHandle('IgOut');
const igManifest = {{
  schema_version: 2,
  platform: 'instagram',
  username: 'ig_demo',
  posts: [
    {{
      shortcode: 'POST_IMG_1',
      pk: '111111',
      taken_at: 1700000000,
      sources: ['post'],
      caption: 'Hello IG',
      media: [{{ type: 'image', url: 'https://cdn.example/img1.jpg' }}],
    }},
    {{
      shortcode: 'REEL_INFO_OK',
      pk: '222222',
      taken_at: 1700000050,
      sources: ['reel'],
      media: [{{ type: 'video', url: 'https://cdn.example/cover_only.jpg', missing_url: true }}],
    }},
    {{
      shortcode: 'REEL_EMBED_OK',
      pk: '',
      taken_at: 1700000080,
      sources: ['reel'],
      media: [{{ type: 'video', url: 'https://cdn.example/cover_only2.jpg', missing_url: true }}],
    }},
    {{
      shortcode: 'REEL_HD_ONLY',
      pk: '333333',
      taken_at: 1700000100,
      sources: ['reel'],
      media: [{{ type: 'video', url: 'https://cdn.example/cover_only3.jpg', missing_url: true }}],
    }},
  ],
}};
const igFetchCalled = [];
const igFetchFn = async (url) => {{
  igFetchCalled.push(url);
  if (url.includes('/api/v1/media/222222/info/')) {{
    return {{
      ok: true,
      status: 200,
      json: async () => ({{
        items: [{{ video_versions: [{{ width: 1080, height: 1920, url: 'https://cdn.example/real_reel_222222.mp4' }}] }}],
      }}),
    }};
  }}
  if (url.includes('/p/REEL_EMBED_OK/embed/captioned/')) {{
    return {{
      ok: true,
      status: 200,
      text: async () => '<html>"video_url":"https:\\/\\/cdn.example\\/real_embed.mp4"</html>',
    }};
  }}
  if (url.includes('/api/v1/media/333333/info/') || url.includes('/p/REEL_HD_ONLY/embed/captioned/')) {{
    return {{ ok: false, status: 404, json: async () => ({{}}), text: async () => '' }};
  }}
  const isMp4 = url.endsWith('.mp4');
  const bytes = new TextEncoder().encode(isMp4 ? 'FAKE_MP4_VIDEO' : 'FAKE_JPG_IMAGE');
  return {{
    ok: true,
    status: 200,
    headers: {{ get: (k) => (k.toLowerCase() === 'content-type' ? (isMp4 ? 'video/mp4' : 'image/jpeg') : '') }},
    arrayBuffer: async () => bytes.buffer,
  }};
}};
const igRun = await downloader.runDownloadJob(
  igManifest,
  {{ split_folders: true, save_captions: true }},
  {{ dirHandle: igDir, fetchFn: igFetchFn, downloadsApi: forbidDownloadsApi, store, exporters, zipMod }}
);
assert.equal(igRun.status, 'done');
assert.equal(igRun.summary.downloaded, 3, 'Should download 1 photo + 2 resolved MP4 Reels');
assert.equal(igRun.summary.companion_needed, 1, 'Only unresolvable REEL_HD_ONLY needs Desktop yt-dlp');
assert.equal(unexpectedDownloadCalls, 0);
assert.equal(igFetchCalled.some((u) => u.includes('cover_only')), false, 'Must NEVER download cover JPG as video!');
const igPaths = igDir.listPaths().map((p) => p.path);
assert.ok(igPaths.some((p) => p.endsWith('/posts/2023-11-14_22-13-20_UTC_POST_IMG_1.jpg')));
assert.ok(igPaths.some((p) => p.endsWith('/reels/2023-11-14_22-14-10_UTC_REEL_INFO_OK.mp4')));
assert.ok(igPaths.some((p) => p.endsWith('/reels/2023-11-14_22-14-40_UTC_REEL_EMBED_OK.mp4')));
assert.equal(igPaths.some((p) => p.includes('REEL_HD_ONLY')), false, 'Must NOT save fake JPG for unresolvable Reel');
assert.ok(igPaths.some((p) => p.endsWith('/captions.md')));

// 2e. Multi-batch incremental merge into the SAME folder (X, IG, Pinterest, Pixiv)
const batchDir = makeMockDirHandle('SharedArchive');
const batchFetch = makeMockFetch();
const xBatch1 = {{
  schema_version: 3, platform: 'x', username: 'bookmarks_user', archive_mode: 'bookmarks',
  posts: [{{ id: '1001', shortcode: '1001', taken_at: 1700000100, category: 'post', text: 'FIRST_BOOKMARK_TEXT', media: [{{ type: 'image', url: 'https://pbs.twimg.com/media/b1.jpg' }}] }}],
}};
const xBatch2 = {{
  schema_version: 3, platform: 'x', username: 'bookmarks_user', archive_mode: 'bookmarks',
  posts: [{{ id: '1002', shortcode: '1002', taken_at: 1700000200, category: 'post', text: 'SECOND_BOOKMARK_TEXT', media: [{{ type: 'image', url: 'https://pbs.twimg.com/media/b2.jpg' }}] }}],
}};
await downloader.runDownloadJob(xBatch1, {{ export_mode: 'html', split_folders: true }}, {{ dirHandle: batchDir, fetchFn: batchFetch.fn, store, exporters, zipMod }});
await downloader.runDownloadJob(xBatch2, {{ export_mode: 'html', split_folders: true }}, {{ dirHandle: batchDir, fetchFn: batchFetch.fn, store, exporters, zipMod }});
const mergedXMd = batchDir.readUtf8('X/bookmarks_user/timeline.md') || '';
const mergedXHtml = batchDir.readUtf8('X/bookmarks_user/timeline.html') || '';
assert.ok(mergedXMd.includes('FIRST_BOOKMARK_TEXT') && mergedXMd.includes('SECOND_BOOKMARK_TEXT'), 'X timeline.md must merge Batch 1 + Batch 2');
assert.ok(mergedXHtml.includes('FIRST_BOOKMARK_TEXT') && mergedXHtml.includes('SECOND_BOOKMARK_TEXT'), 'X timeline.html must merge Batch 1 + Batch 2');

// 2f. X Article full fidelity: cover + inline image + inline video inside articles/<dir>/assets/,
//     proper <h2>/<blockquote>/<img src="./assets/...">/<video src="./assets/..."> + timeline reader link!
const artDir = makeMockDirHandle('ArtOut');
const artManifest = {{
  schema_version: 3,
  platform: 'x',
  username: 'art_author',
  posts: [
    {{
      id: '2137091061499699310',
      shortcode: '2137091061499699310',
      taken_at: 1798357188,
      category: 'article',
      product_type: 'article',
      title: 'Deep Dive Article',
      text: 'Preview text',
      media: [
        {{ type: 'image', role: 'cover', url: 'https://pbs.twimg.com/media/cov.jpg' }},
        {{ type: 'image', role: 'inline', url: 'https://pbs.twimg.com/media/inl1.jpg' }},
        {{ type: 'video', role: 'inline', url: 'https://video.twimg.com/vid2.mp4' }},
      ],
      blocks: [
        {{ type: 'heading', level: 2, text: 'Section One' }},
        {{ type: 'quote', text: 'Important callout' }},
        {{ type: 'media', media_index: 1 }},
        {{ type: 'paragraph', text: 'Middle paragraph' }},
        {{ type: 'media', media_index: 2 }},
      ],
    }},
  ],
}};
await downloader.runDownloadJob(artManifest, {{ export_mode: 'html', split_folders: true }}, {{ dirHandle: artDir, fetchFn: batchFetch.fn, store, exporters, zipMod }});
const artPaths = artDir.listPaths().map((p) => p.path);
const artSub = 'X/art_author/articles/2026-12-27_2137091061499699310_Deep Dive Article';
assert.ok(artPaths.includes(`${{artSub}}/assets/00_cover_2137091061499699310.jpg`), 'Cover must be inside article assets/');
assert.ok(artPaths.includes(`${{artSub}}/assets/02_asset_2137091061499699310.jpg`), 'Inline image must be inside article assets/');
assert.ok(artPaths.includes(`${{artSub}}/assets/03_asset_2137091061499699310.mp4`), 'Inline video must be inside article assets/');
const artHtml = artDir.readUtf8(`${{artSub}}/index.html`) || '';
const artMd = artDir.readUtf8(`${{artSub}}/article.md`) || '';
assert.ok(artHtml.includes('<h2>Section One</h2>'), 'Article heading must render as <h2>');
assert.ok(artHtml.includes('<blockquote>Important callout</blockquote>'), 'Article quote must render as <blockquote>');
assert.ok(artHtml.includes('./assets/00_cover_2137091061499699310.jpg'), 'Article HTML must embed local cover');
assert.ok(artHtml.includes('./assets/02_asset_2137091061499699310.jpg'), 'Article HTML must embed inline image');
assert.ok(artHtml.includes('<video class="natural" src="./assets/03_asset_2137091061499699310.mp4"'), 'Article HTML must embed inline video');
assert.ok(artMd.includes('## Section One') && artMd.includes('![Cover](./assets/00_cover_2137091061499699310.jpg)') && artMd.includes('./assets/02_asset_2137091061499699310.jpg'));
const artTlHtml = artDir.readUtf8('X/art_author/timeline.html') || '';
assert.ok(artTlHtml.includes('Open Offline Article Reader') && artTlHtml.includes('index.html'), 'timeline.html must link to offline article reader');

// Regression: Re-running with use_ledger=true (and even without prevIndex.entries[].files) must STILL link all on-disk Article assets!
await store.addDownloadedIds('x', 'art_author', ['2137091061499699310']);
const artUserDir = await (await artDir.getDirectoryHandle('X')).getDirectoryHandle('art_author');
const artIdxFh = await artUserDir.getFileHandle('.mmh_archive_index.json', {{ create: true }});
const artIdxWr = await artIdxFh.createWritable();
await artIdxWr.write(JSON.stringify({{ schema_version: 1, platform: 'x', username: 'art_author', posts: artManifest.posts }}));
await artIdxWr.close();
await downloader.runDownloadJob(
  artManifest,
  {{ export_mode: 'html', split_folders: true, use_ledger: true }},
  {{ dirHandle: artDir, fetchFn: async () => {{ throw new Error('Should not re-fetch disk-present article media'); }}, store, exporters, zipMod }}
);
const artHtmlLedger = artDir.readUtf8(`${{artSub}}/index.html`) || '';
const artMdLedger = artDir.readUtf8(`${{artSub}}/article.md`) || '';
assert.ok(artHtmlLedger.includes('./assets/00_cover_2137091061499699310.jpg'), 'Ledger rerun must keep cover image in index.html');
assert.ok(artHtmlLedger.includes('./assets/02_asset_2137091061499699310.jpg'), 'Ledger rerun must keep inline image in index.html');
assert.ok(artHtmlLedger.includes('<video class="natural" src="./assets/03_asset_2137091061499699310.mp4"'), 'Ledger rerun must keep inline video in index.html');
assert.ok(artMdLedger.includes('./assets/02_asset_2137091061499699310.jpg') && artMdLedger.includes('./assets/03_asset_2137091061499699310.mp4'), 'Ledger rerun must keep inline media in article.md');

const igB1 = {{ schema_version: 2, platform: 'instagram', username: 'ig_merge', posts: [{{ shortcode: 'IG_B1', taken_at: 1700000100, caption: 'IG_CAP_ONE', media: [{{ type: 'image', url: 'https://cdn.example/ig1.jpg' }}] }}] }};
const igB2 = {{ schema_version: 2, platform: 'instagram', username: 'ig_merge', posts: [{{ shortcode: 'IG_B2', taken_at: 1700000200, caption: 'IG_CAP_TWO', media: [{{ type: 'image', url: 'https://cdn.example/ig2.jpg' }}] }}] }};
await downloader.runDownloadJob(igB1, {{ save_captions: true }}, {{ dirHandle: batchDir, fetchFn: batchFetch.fn, store, exporters, zipMod }});
await downloader.runDownloadJob(igB2, {{ save_captions: true }}, {{ dirHandle: batchDir, fetchFn: batchFetch.fn, store, exporters, zipMod }});
const mergedIgMd = batchDir.readUtf8('IG/ig_merge/captions.md') || '';
assert.ok(mergedIgMd.includes('IG_CAP_ONE') && mergedIgMd.includes('IG_CAP_TWO'), 'IG captions.md must merge Batch 1 + Batch 2');

const pinB1 = {{ schema_version: 3, platform: 'pinterest', username: 'pin_merge', posts: [{{ id: '5001', shortcode: '5001', title: 'PIN_ONE', board_name: 'B1', media: [{{ type: 'image', url: 'https://i.pinimg.com/736x/p1.jpg' }}] }}] }};
const pinB2 = {{ schema_version: 3, platform: 'pinterest', username: 'pin_merge', posts: [{{ id: '5002', shortcode: '5002', title: 'PIN_TWO', board_name: 'B2', media: [{{ type: 'image', url: 'https://i.pinimg.com/736x/p2.jpg' }}] }}] }};
await downloader.runDownloadJob(pinB1, {{ save_metadata: true, split_folders: true }}, {{ dirHandle: batchDir, fetchFn: batchFetch.fn, store, exporters, zipMod }});
await downloader.runDownloadJob(pinB2, {{ save_metadata: true, split_folders: true }}, {{ dirHandle: batchDir, fetchFn: batchFetch.fn, store, exporters, zipMod }});
const mergedPinMd = batchDir.readUtf8('Pinterest/pin_merge/pins.md') || '';
assert.ok(mergedPinMd.includes('PIN_ONE') && mergedPinMd.includes('PIN_TWO'), 'Pinterest pins.md must merge Batch 1 + Batch 2');

// Chromium File System Access API forbids '~', zero-width chars, trailing dots, & Windows reserved names in getDirectoryHandle
assert.equal(exporters.sanitizeSegment('Sunny Side Live ~A Day Station-side~', 'unsorted', 56), 'Sunny Side Live _A Day Station-side_');
assert.equal(exporters.sanitizeSegment('CON', 'unsorted', 56), '_CON');
assert.equal(exporters.sanitizeSegment('abc\u200Bdef.', 'unsorted', 56), 'abcdef');
assert.equal(exporters.sanitizeSegment('12345.678', 'unsorted', 6), '12345');

const pixB1 = {{ schema_version: 3, platform: 'pixiv', username: 'pix_merge', posts: [
  {{ id: '7001', shortcode: '7001', title: 'PIX_WORK_ONE', work_kind: 'illust', category: 'illust', taken_at: 1700000100, tags: ['sky'], media: [{{ type: 'image', url: 'https://i.pximg.net/p1.jpg' }}] }},
  {{ id: '7901', shortcode: '7901', is_masked: true, selected: false, media: [] }},
] }};
const pixB2 = {{ schema_version: 3, platform: 'pixiv', username: 'pix_merge', posts: [
  {{ id: '7002', shortcode: '7002', title: 'PIX_WORK_TWO', work_kind: 'illust', category: 'illust', taken_at: 1700000200, tags: ['sea'], media: [{{ type: 'image', url: 'https://i.pximg.net/p2.jpg' }}] }},
  {{ id: '7902', shortcode: '7902', is_masked: true, selected: false, media: [] }},
] }};
await downloader.runDownloadJob(pixB1, {{ save_metadata: true, split_folders: true }}, {{ dirHandle: batchDir, fetchFn: batchFetch.fn, store, exporters, zipMod }});
await downloader.runDownloadJob(pixB2, {{ save_metadata: true, split_folders: true }}, {{ dirHandle: batchDir, fetchFn: batchFetch.fn, store, exporters, zipMod }});
const mergedPixMd = batchDir.readUtf8('Pixiv/pix_merge/works.md') || '';
const mergedPixGal = batchDir.readUtf8('Pixiv/pix_merge/gallery.html') || '';
const mergedPixDel = batchDir.readUtf8('Pixiv/pix_merge/deleted_works.md') || '';
assert.ok(mergedPixMd.includes('PIX_WORK_ONE') && mergedPixMd.includes('PIX_WORK_TWO'), 'Pixiv works.md must merge Batch 1 + Batch 2');
assert.ok(mergedPixGal.includes('PIX_WORK_ONE') && mergedPixGal.includes('PIX_WORK_TWO'), 'Pixiv gallery.html must merge Batch 1 + Batch 2');
assert.ok(mergedPixDel.includes('7901') && mergedPixDel.includes('7902'), 'Pixiv deleted_works.md must merge Batch 1 + Batch 2');
assert.ok(mergedPixGal.includes('tagCloud') && mergedPixGal.includes('.ctags') && mergedPixGal.includes('"sky"') && mergedPixGal.includes('"sea"'), 'Pixiv gallery.html must render tag cloud and card tags');
const mergedPixMeta = JSON.parse(batchDir.readUtf8('Pixiv/pix_merge/archive_meta.json') || '{{}}');
assert.ok(Array.isArray(mergedPixMeta.items) && mergedPixMeta.items.length === 2, 'Pixiv archive_meta.json must match items[] schema');

// 2h. Pixiv Ugoira browser-native MP4 conversion + gallery tag/bookmark_tag/ugoira/novel full parity
const ugDir = makeMockDirHandle('PixUgoira');
const ugManifest = {{
  schema_version: 3,
  platform: 'pixiv',
  username: 'ug_artist',
  posts: [
    {{
      id: '88801', shortcode: '88801', title: 'Anim Ugoira', work_kind: 'illust', category: 'ugoira',
      taken_at: 1700000300, tags: ['ugoira_tag', 'anime'], bookmark_tags: ['fav_anim'], x_restrict: 1,
      media: [{{ type: 'ugoira', url: 'https://i.pximg.net/ugoira_88801.zip', frames: [{{ file: '000000.jpg', delay: 80 }}, {{ file: '000001.jpg', delay: 120 }}] }}],
    }},
    {{
      id: 'novel_99901', shortcode: 'novel_99901', title: 'Story With Tags', work_kind: 'novel', category: 'novel',
      taken_at: 1700000200, tags: ['fantasy'], bookmark_tags: ['fav_anim'], novel_content: '[chapter:Ch1]\\n[rb:漢字 > かんじ]\\nHello world',
      media: [{{ type: 'image', role: 'cover', url: 'https://i.pximg.net/novel_cov.jpg' }}],
    }},
  ],
}};
const muxSampleMp4 = ugoiraMod.muxAvcToMp4({{
  width: 320,
  height: 240,
  timescale: 10000,
  avcC: new Uint8Array([1, 0x42, 0xc0, 0x1e, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0xc0, 0x1e, 1, 0, 2, 0x68, 0xce]),
  samples: [
    {{ data: new Uint8Array([0, 0, 0, 4, 0x65, 1, 2, 3]), durationTicks: 800, isKey: true }},
    {{ data: new Uint8Array([0, 0, 0, 4, 0x41, 4, 5, 6]), durationTicks: 1200, isKey: false }},
  ],
}});
assert.equal(new TextDecoder().decode(muxSampleMp4.subarray(4, 8)), 'ftyp', 'Muxed MP4 must start with ftyp');
assert.ok(new TextDecoder().decode(muxSampleMp4).includes('moov') && new TextDecoder().decode(muxSampleMp4).includes('mdat'));

const ugRun = await downloader.runDownloadJob(
  ugManifest,
  {{ ugoira_format: 'mp4', split_folders: true, save_metadata: true, prefer_browser_ugoira_mp4: true }},
  {{
    dirHandle: ugDir,
    fetchFn: batchFetch.fn,
    store,
    exporters,
    zipMod,
    async convertUgoiraToMp4(_zipBytes, frames) {{
      assert.equal(frames.length, 2);
      return muxSampleMp4;
    }},
  }}
);
assert.equal(ugRun.status, 'done');
assert.equal(ugRun.summary.companion_needed, 0, 'Converted Ugoira MP4 must not require Desktop companion');
const ugPaths = ugDir.listPaths().map((x) => x.path);
assert.ok(ugPaths.some((p) => p.endsWith('/ugoira/2023-11-14_88801_ugoira.mp4')), 'Ugoira must be saved as .mp4');
assert.equal(ugPaths.some((p) => p.endsWith('_ugoira.zip')), false, 'Converted Ugoira must not save raw .zip');
const ugGal = ugDir.readUtf8('Pixiv/ug_artist/gallery.html') || '';
assert.ok(ugGal.includes('"ugoira_tag"') && ugGal.includes('"fav_anim"') && ugGal.includes('"fantasy"'), 'gallery.html must include all tags and bookmark_tags');
assert.ok(ugGal.includes('88801_ugoira.mp4') && ugGal.includes('novel_99901') && ugGal.includes('R-18'), 'gallery.html must include Ugoira MP4, Novel, and R-18 badge');

// Verify unzipArchive roundtrip on zipMod STORE ZIP
const testStoreZip = zipMod.createZipBuilder();
testStoreZip.addFile('000000.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
const unpackedStore = await ugoiraMod.unzipArchive(testStoreZip.buildUint8Array());
assert.equal(unpackedStore.get('000000.jpg').byteLength, 4);

// 2g. Pinterest filename prefix matches pinterest_download.py ('pin_<id>' when taken_at is absent, NEVER 'no_date_<id>')
const pinNamePlan = downloader.planDownloadTasks({{
  schema_version: 3,
  platform: 'pinterest',
  username: 'pin_user',
  posts: [
    {{ id: '656892295647132648', shortcode: '656892295647132648', taken_at: null, board_name: 'My Board', media: [{{ type: 'image', url: 'https://i.pinimg.com/originals/aa/bb/cc/a.png' }}] }},
    {{ id: '656892295647132656', shortcode: '656892295647132656', taken_at: 1700000000, board_name: 'My Board', media: [{{ type: 'image', url: 'https://i.pinimg.com/originals/aa/bb/cc/b.jpg' }}] }},
  ],
}}, {{ split_folders: true }});
assert.equal(pinNamePlan.mediaTasks[0].relPath, 'My Board/pin_656892295647132648.png', 'Dateless Pinterest pin must use pin_<id> prefix, never no_date_');
assert.equal(pinNamePlan.mediaTasks[1].relPath, 'My Board/2023-11-14_656892295647132656.jpg', 'Dated Pinterest pin must use YYYY-MM-DD_<id> prefix');

// 2i. Five Extension-parity upgrades:
// (1) X timeline.html month/quote/media filters, grid badges & quote media embedding
const xParityDir = makeMockDirHandle('XParity');
const xParityManifest = {{
  schema_version: 3, platform: 'x', username: 'par_user',
  posts: [
    {{
      id: '3001', shortcode: '3001', taken_at: 1700000100, category: 'post', is_quote: true,
      text: 'Main tweet with quoted media',
      quoted_post: {{ author: 'quoted_op', text: 'Original quoted text' }},
      media: [
        {{ type: 'image', url: 'https://pbs.twimg.com/media/main.jpg' }},
        {{ type: 'image', from_quote: true, url: 'https://pbs.twimg.com/media/qimg.jpg' }},
      ],
    }},
  ],
}};
await downloader.runDownloadJob(xParityManifest, {{ export_mode: 'html', split_folders: true }}, {{ dirHandle: xParityDir, fetchFn: batchFetch.fn, store, exporters, zipMod }});
const xpTlHtml = xParityDir.readUtf8('X/par_user/timeline.html') || '';
const xpTlMd = xParityDir.readUtf8('X/par_user/timeline.md') || '';
assert.ok(xpTlHtml.includes('id="monthFlt"') && xpTlHtml.includes('2023-11') && xpTlHtml.includes('id="chkQuote"') && xpTlHtml.includes('id="chkMedia"'), 'X timeline.html must support month, quote, and has-media filters');
assert.ok(xpTlHtml.includes('quoteFiles') && xpTlHtml.includes('quote_3001_2.jpg') && xpTlHtml.includes('grid-badges'), 'X timeline.html must embed quote media & grid badges');
assert.ok(xpTlMd.includes('> ![') && xpTlMd.includes('quote_3001_2.jpg'), 'X timeline.md must render quote media inside blockquote');

// (2) Pixiv Ugoira -> GIF conversion (pure-JS Median-Cut + LZW GIF89a)
const gifSample = ugoiraMod.muxRgbaFramesToGif({{
  width: 8, height: 8,
  frames: [
    {{ rgba: new Uint8Array(8 * 8 * 4).fill(255), delayMs: 80 }},
    {{ rgba: new Uint8Array(8 * 8 * 4).fill(40), delayMs: 120 }},
  ],
}});
assert.equal(new TextDecoder().decode(gifSample.subarray(0, 6)), 'GIF89a');
assert.equal(gifSample[gifSample.length - 1], 0x3b);
const gifDir = makeMockDirHandle('PixGif');
const gifRun = await downloader.runDownloadJob(
  {{
    schema_version: 3, platform: 'pixiv', username: 'gif_artist',
    posts: [{{
      id: '77701', shortcode: '77701', title: 'Anim GIF', work_kind: 'illust', category: 'ugoira',
      taken_at: 1700000300, tags: ['gif_tag'],
      media: [{{ type: 'ugoira', url: 'https://i.pximg.net/ugoira_77701.zip', frames: [{{ file: '000000.jpg', delay: 80 }}] }}],
    }}],
  }},
  {{ ugoira_format: 'gif', split_folders: true, save_metadata: true, prefer_browser_ugoira_gif: true }},
  {{
    dirHandle: gifDir, fetchFn: batchFetch.fn, store, exporters, zipMod,
    async convertUgoiraToGif() {{ return gifSample; }},
  }}
);
assert.equal(gifRun.status, 'done');
assert.ok(gifDir.listPaths().some((p) => p.path.endsWith('/ugoira/2023-11-14_77701_ugoira.gif')), 'Ugoira GIF format must save .gif');
assert.ok((gifDir.readUtf8('Pixiv/gif_artist/gallery.html') || '').includes("'GIF'"), 'gallery.html must display GIF badge');

// (3) Pinterest variants[] fallback retry + (4 & 5) IG compat_jpg, fuzzy *_<shortcode>.mp4 dedup & reel_batch
const pinVarDir = makeMockDirHandle('PinVar');
const pinVarFetch = makeMockFetch(new Set(['https://i.pinimg.com/originals/xx/yy/v.jpg', 'https://i.pinimg.com/originals/xx/yy/v.png', 'https://i.pinimg.com/originals/xx/yy/v.webp']));
const pinVarRun = await downloader.runDownloadJob(
  {{
    schema_version: 3, platform: 'pinterest', username: 'var_user',
    posts: [{{
      id: '91001', shortcode: '91001', board_name: 'VarBoard',
      media: [{{ type: 'image', url: 'https://i.pinimg.com/originals/xx/yy/v.jpg', variants: [{{ url: 'https://i.pinimg.com/736x/xx/yy/variant_hit.jpg' }}] }}],
    }}],
  }},
  {{ split_folders: true }},
  {{ dirHandle: pinVarDir, fetchFn: pinVarFetch.fn, store, exporters, zipMod }}
);
assert.equal(pinVarRun.summary.downloaded, 1);
assert.ok(pinVarFetch.called.includes('https://i.pinimg.com/736x/xx/yy/variant_hit.jpg'), 'Pinterest fallback must try variants[] URLs');

const igParDir = makeMockDirHandle('IgParity');
const reelsDir = await (await (await igParDir.getDirectoryHandle('IG', {{ create: true }})).getDirectoryHandle('ig_par', {{ create: true }})).getDirectoryHandle('reels', {{ create: true }});
const legacyFh = await reelsDir.getFileHandle('20231114_REEL_LEGACY_DISK.mp4', {{ create: true }});
const legacyW = await legacyFh.createWritable();
await legacyW.write(new Uint8Array([1, 2, 3, 4]));
await legacyW.close();

let igResolvedCount = 0;
const igParRun = await downloader.runDownloadJob(
  {{
    schema_version: 2, platform: 'instagram', username: 'ig_par',
    posts: [
      {{ shortcode: 'IMG_WEBP', taken_at: 1700000000, sources: ['post'], media: [{{ type: 'image', url: 'https://cdn.example/photo.webp' }}] }},
      {{ shortcode: 'REEL_LEGACY_DISK', pk: '501', taken_at: 1700000010, sources: ['reel'], media: [{{ type: 'video', url: 'https://cdn.example/c1.jpg', missing_url: true }}] }},
      {{ shortcode: 'REEL_BATCH_1', pk: '502', taken_at: 1700000020, sources: ['reel'], media: [{{ type: 'video', url: 'https://cdn.example/c2.jpg', missing_url: true }}] }},
      {{ shortcode: 'REEL_BATCH_2', pk: '503', taken_at: 1700000030, sources: ['reel'], media: [{{ type: 'video', url: 'https://cdn.example/c3.jpg', missing_url: true }}] }},
    ],
  }},
  {{ split_folders: true, compat_jpg: true, reel_batch: 1 }},
  {{
    dirHandle: igParDir, store, exporters, zipMod,
    async fetchFn(url) {{
      if (url.includes('/api/v1/media/')) {{
        igResolvedCount += 1;
        return {{ ok: true, status: 200, json: async () => ({{ items: [{{ video_versions: [{{ width: 720, height: 1280, url: 'https://cdn.example/r_ok.mp4' }}] }}] }}) }};
      }}
      const isMp4 = url.endsWith('.mp4');
      return {{
        ok: true, status: 200,
        headers: {{ get: (k) => (k.toLowerCase() === 'content-type' ? (isMp4 ? 'video/mp4' : 'image/webp') : '') }},
        arrayBuffer: async () => new TextEncoder().encode(isMp4 ? 'MP4DATA' : 'WEBPDATA').buffer,
      }};
    }},
  }}
);
assert.equal(igParRun.status, 'done');
assert.equal(igParRun.summary.skipped, 1, 'Fuzzy *_<shortcode>.mp4 check must skip REEL_LEGACY_DISK');
assert.equal(igResolvedCount, 1, 'reel_batch: 1 must resolve at most 1 unarchived Reel');
assert.ok(igParRun.summary.remaining >= 1, 'Deferred reel_batch item must be counted in remaining');
assert.ok(igParDir.listPaths().some((p) => p.path.endsWith('/posts/2023-11-14_22-13-20_UTC_IMG_WEBP.jpg')), 'compat_jpg must save .webp URL with .jpg extension');

// (6) Zero broken links: failed/deferred files must NOT appear as file links in captions.md
const igBrokenDir = makeMockDirHandle('IgNoBroken');
await downloader.runDownloadJob(
  {{
    schema_version: 2, platform: 'instagram', username: 'no_broken',
    posts: [
      {{ shortcode: 'OK1', taken_at: 1700000000, sources: ['post'], caption: 'Ok post', media: [{{ type: 'image', url: 'https://cdn.example/ok.jpg' }}] }},
      {{ shortcode: 'FAIL1', taken_at: 1700000010, sources: ['post'], caption: 'Failed post', media: [{{ type: 'image', url: 'https://cdn.example/fail_404.jpg' }}] }},
    ],
  }},
  {{ split_folders: true, save_captions: true }},
  {{
    dirHandle: igBrokenDir, store, exporters, zipMod,
    async fetchFn(url) {{
      if (url.includes('fail_404')) return {{ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }};
      return {{ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('IMGOK').buffer }};
    }},
  }}
);
const noBrokenMd = igBrokenDir.readUtf8('IG/no_broken/captions.md') || '';
assert.ok(noBrokenMd.includes('OK1.jpg'), 'Succeeded download must appear in captions.md');
assert.equal(noBrokenMd.includes('FAIL1.jpg'), false, 'Failed download must NOT produce broken local link in captions.md');

// (7) Extension mergeArchiveIndex accepts Python-written posts[] and works[] index schemas
const crossMerged = exporters.mergeArchiveIndex(
  {{ schema_version: 1, platform: 'x', posts: [{{ id: 'py_1', shortcode: 'py_1', taken_at: 1700000000, text: 'FROM_PYTHON_INDEX' }}] }},
  {{ platform: 'x', username: 'u', posts: [{{ id: 'ext_2', shortcode: 'ext_2', taken_at: 1700000100, text: 'FROM_EXT_BATCH' }}] }},
  new Map([['ext_2', [{{ relPath: 'posts/ext_2.jpg', name: 'ext_2.jpg', mediaType: 'image' }}]]])
);
assert.equal(crossMerged.mergedManifest.posts.length, 2, 'Extension merge must preserve Python-indexed posts');

console.log('M44_PURE_EXTENSION_E2E_OK');
"""
            hp = Path(td) / "test_pure_ext.mjs"
            hp.write_text(harness, encoding="utf-8")
            run = subprocess.run([node, str(hp)], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, f"Pure extension E2E failed:\nSTDOUT:\n{run.stdout}\nSTDERR:\n{run.stderr}")
            self.assertIn("M44_PURE_EXTENSION_E2E_OK", run.stdout)

            # Verify the JS-generated PKZIP archive passes Python stdlib CRC-32 integrity check!
            self.assertTrue(zip_out_path.is_file())
            with zipfile.ZipFile(zip_out_path, "r") as zf:
                self.assertIsNone(zf.testzip(), "Generated ZIP failed CRC-32 integrity check")
                names = zf.namelist()
                self.assertTrue(any(n.endswith("/deleted_works.md") for n in names))
                self.assertTrue(any(n.endswith("/works.md") for n in names))
                self.assertTrue(any(n.endswith("/archive_meta.json") for n in names))
                self.assertTrue(any(n.endswith("/gallery.html") for n in names))
                self.assertTrue(any(n.endswith("/novel.md") for n in names))
                self.assertTrue(any("_ugoira.zip" in n for n in names))


class TestM4SidecarAndDesktopConfig(unittest.TestCase):
    def test_python_downloaders_incremental_merge_same_folder(self):
        import ig_download
        import pinterest_download
        import pixiv_download
        import x_download

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)

            # 1. X Python export_timeline_bundle merges Batch 1 + Batch 2
            x_out = root / "x_same"
            x_download.export_timeline_bundle(
                "bm_user",
                [{"id": "111", "shortcode": "111", "taken_at": 1700000100, "text": "PY_X_ONE", "media": []}],
                x_out,
                True,
                True,
                {},
            )
            x_download.export_timeline_bundle(
                "bm_user",
                [{"id": "222", "shortcode": "222", "taken_at": 1700000200, "text": "PY_X_TWO", "media": []}],
                x_out,
                True,
                True,
                {},
            )
            self.assertIn("PY_X_ONE", (x_out / "timeline.md").read_text(encoding="utf-8"))
            self.assertIn("PY_X_TWO", (x_out / "timeline.md").read_text(encoding="utf-8"))
            self.assertIn("PY_X_ONE", (x_out / "timeline.html").read_text(encoding="utf-8"))
            self.assertIn("PY_X_TWO", (x_out / "timeline.html").read_text(encoding="utf-8"))

            # 2. IG Python export_captions_markdown merges Batch 1 + Batch 2
            ig_out = root / "ig_same"
            m1 = root / "ig1.json"
            m2 = root / "ig2.json"
            m1.write_text(json.dumps({"username": "u", "posts": [{"shortcode": "C1", "taken_at": 1700000100, "caption": "PY_IG_ONE", "media": []}]}), encoding="utf-8")
            m2.write_text(json.dumps({"username": "u", "posts": [{"shortcode": "C2", "taken_at": 1700000200, "caption": "PY_IG_TWO", "media": []}]}), encoding="utf-8")
            ig_download.export_captions_markdown(m1, ig_out, True)
            ig_download.export_captions_markdown(m2, ig_out, True)
            ig_md = (ig_out / "captions.md").read_text(encoding="utf-8")
            self.assertIn("PY_IG_ONE", ig_md)
            self.assertIn("PY_IG_TWO", ig_md)

            # 3. Pinterest Python write_pins_markdown merges Batch 1 + Batch 2
            pin_out = root / "pin_same"
            pinterest_download.write_pins_markdown(
                pin_out,
                "p_u",
                [{"id": "P1", "board": "B1", "post": {"id": "P1", "title": "PY_PIN_ONE"}, "file_stems": []}],
            )
            pinterest_download.write_pins_markdown(
                pin_out,
                "p_u",
                [{"id": "P2", "board": "B2", "post": {"id": "P2", "title": "PY_PIN_TWO"}, "file_stems": []}],
            )
            pin_md = (pin_out / "pins.md").read_text(encoding="utf-8")
            self.assertIn("PY_PIN_ONE", pin_md)
            self.assertIn("PY_PIN_TWO", pin_md)

            # 4. Pixiv Python works.md & deleted_works.md merge Batch 1 + Batch 2
            pix_out = root / "pix_same"
            pixiv_download.write_works_metadata_md(
                pix_out,
                "pix_u",
                [{"post": {"id": "8001", "shortcode": "8001", "title": "PY_PIX_ONE"}, "files": []}],
            )
            pixiv_download.write_works_metadata_md(
                pix_out,
                "pix_u",
                [{"post": {"id": "8002", "shortcode": "8002", "title": "PY_PIX_TWO"}, "files": []}],
            )
            pix_md = (pix_out / "works.md").read_text(encoding="utf-8")
            self.assertIn("PY_PIX_ONE", pix_md)
            self.assertIn("PY_PIX_TWO", pix_md)

            pixiv_download.write_deleted_works_report(pix_out, [{"id": "9001", "shortcode": "9001"}])
            pixiv_download.write_deleted_works_report(pix_out, [{"id": "9002", "shortcode": "9002"}])
            pix_del = (pix_out / "deleted_works.md").read_text(encoding="utf-8")
            self.assertIn("9001", pix_del)
            self.assertIn("9002", pix_del)

            # 5. Cross-compat: Python readers also preserve Extension-written entries[] format in .mmh_archive_index.json
            ext_x = root / "ext_to_py_x"
            ext_x.mkdir()
            (ext_x / ".mmh_archive_index.json").write_text(
                json.dumps({"schema_version": 1, "platform": "x", "entries": [{"id": "EXT_1", "post": {"id": "EXT_1", "shortcode": "EXT_1", "taken_at": 1700000050, "text": "FROM_EXT_TO_PY"}}]}),
                encoding="utf-8",
            )
            x_download.export_timeline_bundle(
                "bm_user",
                [{"id": "PY_2", "shortcode": "PY_2", "taken_at": 1700000200, "text": "PY_FOLLOWUP", "media": []}],
                ext_x,
                True,
                True,
                {},
            )
            ext_to_py_tl = (ext_x / "timeline.html").read_text(encoding="utf-8")
            self.assertIn("FROM_EXT_TO_PY", ext_to_py_tl)
            self.assertIn("PY_FOLLOWUP", ext_to_py_tl)

    def test_docs_and_ci_workflows_exist(self):
        self.assertTrue((REPO_ROOT / "README.md").is_file())
        self.assertTrue((REPO_ROOT / "README_zh.md").is_file())
        self.assertTrue((REPO_ROOT / "docs" / "PRIVACY.md").is_file())
        self.assertTrue((REPO_ROOT / "docs" / "BUILD.md").is_file())
        self.assertTrue((REPO_ROOT / ".github" / "workflows" / "ci.yml").is_file())
        self.assertTrue((REPO_ROOT / ".github" / "workflows" / "release.yml").is_file())

    def test_ig_split_default_checked_and_pinterest_nested_sections_extension(self):
        for picker_path in (REPO_ROOT / "picker" / "index.html", DIST_DIR / "extension-chromium" / "picker.html"):
            html = picker_path.read_text(encoding="utf-8")
            self.assertRegex(
                html,
                r'<input[^>]*id="optSplit"[^>]*checked',
                f"Expected #optSplit checked by default in {picker_path}",
            )
            self.assertRegex(
                html,
                r'<input[^>]*id="optSaveCaptions"[^>]*checked',
                f"Expected #optSaveCaptions checked by default in {picker_path}",
            )

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("Node.js runtime required")

        js = f"""
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function makeDirHandle(name, store, prefix = '') {{
  const curPath = prefix ? prefix + '/' + name : name;
  return {{
    name,
    kind: 'directory',
    async getDirectoryHandle(childName, opts) {{
      return makeDirHandle(childName, store, curPath);
    }},
    async getFileHandle(fileName, opts) {{
      const full = curPath + '/' + fileName;
      if (opts && opts.create) {{
        return {{
          name: fileName,
          async createWritable() {{
            const chunks = [];
            return {{
              async write(chunk) {{ chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); }},
              async close() {{ store.set(full, Buffer.concat(chunks)); }},
            }};
          }},
        }};
      }}
      if (!store.has(full)) throw new Error('NotFound');
      return {{ async getFile() {{ return {{ size: store.get(full).length }}; }} }};
    }},
  }};
}}

const ctx = {{
  console, URL, Blob, TextEncoder, Buffer,
  setTimeout, clearTimeout,
  globalThis: null,
  window: null,
  fetch: async () => ({{
    ok: true,
    status: 200,
    headers: new Map(),
    arrayBuffer: async () => Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0]).buffer,
  }}),
}};
ctx.globalThis = ctx;
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync({json.dumps(str(REPO_ROOT / "src" / "extension" / "ext-exporters.js"))}, 'utf8'), ctx);
vm.runInContext(fs.readFileSync({json.dumps(str(REPO_ROOT / "src" / "extension" / "ext-downloader.js"))}, 'utf8'), ctx);

(async () => {{
  const files = new Map();
  const rootDir = makeDirHandle('ArchiveRoot', files);
  const manifest = {{
    schema_version: 3,
    platform: 'pinterest',
    username: 'nguyetminh0310',
    posts: [
      {{
        shortcode: '111',
        id: '111',
        taken_at: 1735513600,
        title: 'Nested Chibi Pin',
        board_name: 'Chibi',
        section_name: 'Warm Up',
        board_path: ['Chibi', 'Warm Up'],
        collections: ['Chibi', 'Chibi / Warm Up'],
        selected: true,
        media: [{{ type: 'image', url: 'https://i.pinimg.com/originals/a.jpg', selected: true }}],
      }},
      {{
        shortcode: '222',
        id: '222',
        taken_at: 1735513601,
        title: 'Flat Slash Board',
        board_name: 'UI / UX Kits',
        selected: true,
        media: [{{ type: 'image', url: 'https://i.pinimg.com/originals/b.png', selected: true }}],
      }},
    ],
  }};

  const res = await ctx.MMHExtDownloader.runDownloadJob(
    manifest,
    {{
      split_folders: true,
      save_metadata: true,
      lang: 'en',
    }},
    {{
      dirHandle: rootDir,
    }}
  );
  const summary = res.summary || {{}};
  if (res.status !== 'done' || summary.downloaded !== 2 || summary.failed !== 0) {{
    throw new Error('Unexpected extension download summary: ' + JSON.stringify(res));
  }}
  const keys = Array.from(files.keys());
  const hasNested = keys.some((k) => k.startsWith('ArchiveRoot/Pinterest/nguyetminh0310/Chibi/Warm Up/') && k.endsWith('.jpg'));
  const hasFlat = keys.some((k) => k.startsWith('ArchiveRoot/Pinterest/nguyetminh0310/UI _ UX Kits/') && k.endsWith('.png'));
  if (!hasNested || !hasFlat) {{
    throw new Error('Unexpected written folder structure: ' + JSON.stringify(keys));
  }}
  const pinsMd = files.get('ArchiveRoot/Pinterest/nguyetminh0310/pins.md').toString('utf8');
  if (!pinsMd.includes('Chibi / Warm Up') || !pinsMd.includes('./Chibi/Warm%20Up/')) {{
    throw new Error('pins.md missing nested section path: ' + pinsMd);
  }}

  // Also verify Author-First naming on X Bookmarks/Likes and IG Saves in ext-downloader.js
  const xPlan = ctx.MMHExtDownloader.planDownloadTasks({{
    platform: 'x',
    username: 'bookmarks',
    posts: [
      {{ id: '9001', shortcode: '9001', taken_at: 1735513600, owner_username: 'alice_x', original_author: 'alice_x', sources: ['post', 'bookmark', 'media'], collection_name: 'all_bookmarks', media: [{{ type: 'image', url: 'https://pbs.twimg.com/media/a?format=jpg&name=orig', selected: true }}] }},
      {{ id: '9002', shortcode: '9002', taken_at: 1735513601, owner_username: 'bob_x', original_author: 'bob_x', sources: ['post', 'like', 'media'], media: [{{ type: 'image', url: 'https://pbs.twimg.com/media/b?format=jpg&name=orig', selected: true }}] }},
    ],
  }}, {{ split_folders: true }});
  if (!xPlan.mediaTasks[0].relPath.startsWith('bookmarks/@alice_x_2024-12-29_')) {{
    throw new Error('Expected X bookmark author-first path, got: ' + xPlan.mediaTasks[0].relPath);
  }}
  if (!xPlan.mediaTasks[1].relPath.startsWith('likes/@bob_x_2024-12-29_')) {{
    throw new Error('Expected X like author-first path, got: ' + xPlan.mediaTasks[1].relPath);
  }}
  const igPlan = ctx.MMHExtDownloader.planDownloadTasks({{
    platform: 'instagram',
    username: 'my_ig',
    posts: [
      {{ shortcode: 'SAVED1', taken_at: 1735513600, owner_username: 'carol_ig', collection_name: 'Art', sources: ['saved'], media: [{{ type: 'image', url: 'https://scontent.cdninstagram.com/a.jpg', selected: true }}] }},
    ],
  }}, {{ split_folders: true }});
  if (!igPlan.mediaTasks[0].relPath.startsWith('saved/Art/@carol_ig_2024-12-29_')) {{
    throw new Error('Expected IG saved author-first path, got: ' + igPlan.mediaTasks[0].relPath);
  }}
  console.log('EXT_NESTED_OK');
}})().catch((e) => {{ console.error(e); process.exit(1); }});
"""
        r = subprocess.run([node_bin, "-e", js], capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, f"stderr:\n{r.stderr}\nstdout:\n{r.stdout}")
        self.assertIn("EXT_NESTED_OK", r.stdout)

    def test_scheme1_mtime_sync_across_downloaders(self):
        """Verify Python downloaders sync file mtime to post taken_at on download & skip."""
        from archive_helpers import apply_post_mtime
        import x_download
        import pixiv_download
        import pinterest_download

        target_ts = 1710000000.0  # 2024-03-09 16:00:00 UTC

        class _FakeResp:
            def __init__(self, body: bytes, ctype: str = "image/jpeg"):
                self._buf = body
                self._pos = 0
                self.headers = {"Content-Type": ctype}

            def read(self, n: int = -1):
                if n is None or n < 0:
                    chunk = self._buf[self._pos :]
                    self._pos = len(self._buf)
                    return chunk
                chunk = self._buf[self._pos : self._pos + n]
                self._pos += len(chunk)
                return chunk

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)

            # Helper edge-case guard checks
            apply_post_mtime(None, target_ts)
            apply_post_mtime(root / "missing.jpg", target_ts)
            sample = root / "guard.jpg"
            sample.write_bytes(b"123")
            before_m = sample.stat().st_mtime
            apply_post_mtime(sample, True)
            apply_post_mtime(sample, 0)
            self.assertEqual(sample.stat().st_mtime, before_m)

            # X download + skip mtime repair
            x_dir = root / "x"
            x_task = {
                "url": "https://pbs.twimg.com/media/abc.jpg",
                "out_dir": x_dir,
                "base_name": "@alice_2024-03-09_16-00-00_UTC_111",
                "mtype": "image",
                "code": "111",
                "media_index": 0,
                "force": False,
                "taken_at": target_ts,
            }
            orig_x_open = x_download.urllib.request.urlopen
            x_download.urllib.request.urlopen = lambda *a, **kw: _FakeResp(b"IMG_X")
            try:
                st, x_dest, *_ = x_download.download_one_media(x_task)
            finally:
                x_download.urllib.request.urlopen = orig_x_open
            self.assertEqual(st, "ok")
            self.assertAlmostEqual(x_dest.stat().st_mtime, target_ts, delta=2.0)

            os.utime(x_dest, (1700000000.0, 1700000000.0))
            st2, x_skip, *_ = x_download.download_one_media(x_task)
            self.assertEqual(st2, "skip")
            self.assertAlmostEqual(x_skip.stat().st_mtime, target_ts, delta=2.0)

            # Pixiv image download + skip mtime repair
            pix_dir = root / "pixiv"
            pix_task = {
                "code": "222",
                "url": "https://i.pximg.net/img-original/img/222_p0.png",
                "dest_dir": pix_dir,
                "stem": "99_Artist_2024-03-09_222",
                "alt_stems": [],
                "taken_at": target_ts,
            }
            orig_pix_dl = pixiv_download.download_binary
            def _fake_pix_dl(url, dest):
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(b"PNG_PIX")
                return True, "", None
            pixiv_download.download_binary = _fake_pix_dl
            try:
                res_pix = pixiv_download.download_image_task(pix_task, force=False)
            finally:
                pixiv_download.download_binary = orig_pix_dl
            self.assertEqual(res_pix["status"], "ok")
            pix_dest = pix_dir / res_pix["name"]
            self.assertAlmostEqual(pix_dest.stat().st_mtime, target_ts, delta=2.0)
            os.utime(pix_dest, (1700000000.0, 1700000000.0))
            res_pix_skip = pixiv_download.download_image_task(pix_task, force=False)
            self.assertEqual(res_pix_skip["status"], "skip")
            self.assertAlmostEqual(pix_dest.stat().st_mtime, target_ts, delta=2.0)

            # Pinterest direct download + skip mtime repair
            pin_dir = root / "pin"
            pin_task = {
                "code": "333",
                "urls": ["https://i.pinimg.com/originals/33/3.jpg"],
                "type": "image",
                "dest_dir": pin_dir,
                "stem": "2024-03-09_333",
                "ext": ".jpg",
                "taken_at": target_ts,
            }
            orig_pin_open = pinterest_download.urllib.request.urlopen
            pinterest_download.urllib.request.urlopen = lambda *a, **kw: _FakeResp(b"JPG_PIN")
            try:
                res_pin = pinterest_download.download_direct_task(pin_task, force=False)
            finally:
                pinterest_download.urllib.request.urlopen = orig_pin_open
            self.assertEqual(res_pin["status"], "ok")
            pin_dest = pin_dir / res_pin["name"]
            self.assertAlmostEqual(pin_dest.stat().st_mtime, target_ts, delta=2.0)
            os.utime(pin_dest, (1700000000.0, 1700000000.0))
            res_pin_skip = pinterest_download.download_direct_task(pin_task, force=False)
            self.assertEqual(res_pin_skip["status"], "skip")
            self.assertAlmostEqual(pin_dest.stat().st_mtime, target_ts, delta=2.0)

    def test_scheme3_offline_html_sort_and_author_filters_python_and_extension(self):
        """Verify timeline.html & gallery.html support time+author sorting across Python and Extension."""
        import ig_download
        import pinterest_download
        import x_download
        import pixiv_download

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("Node.js runtime required")

        def _assert_html_js_valid(html_text: str, label: str):
            m = re.search(r"<script>([\s\S]*)</script>", html_text)
            self.assertIsNotNone(m, f"Missing <script> in {label}")
            with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
                tf.write(m.group(1))
                tf_path = tf.name
            try:
                chk = subprocess.run([node_bin, "--check", tf_path], capture_output=True, text=True, encoding="utf-8")
                self.assertEqual(chk.returncode, 0, f"{label} JS syntax error:\n{chk.stderr}")
            finally:
                Path(tf_path).unlink(missing_ok=True)

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)

            # 1. Python IG captions.md + gallery.html
            ig_dir = root / "ig"
            (ig_dir / "saved" / "Art").mkdir(parents=True)
            (ig_dir / "saved" / "Art" / "@alice_2024-03-09_16-00-00_UTC_IG1.jpg").write_bytes(b"1")
            ig_manifest = root / "ig.json"
            ig_manifest.write_text(json.dumps({
                "platform": "instagram",
                "username": "saved_user",
                "posts": [{
                    "shortcode": "IG1",
                    "taken_at": 1710000000,
                    "owner_username": "alice",
                    "sources": ["saved"],
                    "collection_name": "Art",
                    "caption": "hello",
                    "media": [{"type": "image", "url": "https://scontent/a.jpg", "selected": True}],
                }],
            }), encoding="utf-8")
            ig_download.export_captions_markdown(ig_manifest, ig_dir, True, lang="zh")
            ig_html = (ig_dir / "gallery.html").read_text(encoding="utf-8")
            self.assertIn("id=\"sortSel\"", ig_html)
            self.assertIn("id=\"authorSel\"", ig_html)
            self.assertIn("@alice", ig_html)
            _assert_html_js_valid(ig_html, "python-ig-gallery")

            # 2. Python Pinterest pins.md + gallery.html
            pin_dir = root / "pin"
            (pin_dir / "BoardA").mkdir(parents=True)
            img_p = pin_dir / "BoardA" / "2024-03-09_PIN1.jpg"
            img_p.write_bytes(b"1")
            pinterest_download.write_pins_markdown(pin_dir, "pin_u", [{
                "id": "PIN1",
                "board": "BoardA",
                "file_stems": [(pin_dir / "BoardA", "2024-03-09_PIN1", "image")],
                "post": {
                    "id": "PIN1",
                    "taken_at": 1710000000,
                    "title": "Pin One",
                    "original_author": "bob",
                },
            }], lang="en")
            pin_html = (pin_dir / "gallery.html").read_text(encoding="utf-8")
            self.assertIn("id=\"sortSel\"", pin_html)
            self.assertIn("id=\"authorSel\"", pin_html)
            self.assertIn("BoardA", pin_html)
            _assert_html_js_valid(pin_html, "python-pin-gallery")

            # 3. Python X timeline.html sort & author controls
            x_dir = root / "x"
            x_dir.mkdir(parents=True)
            (x_dir / "@alice_2024-03-09_16-00-00_UTC_111.jpg").write_bytes(b"1")
            x_posts = [{
                "id": "111",
                "shortcode": "111",
                "taken_at": 1710000000,
                "original_author": "alice",
                "sources": ["post", "bookmark"],
                "collection_name": "bookmarks",
                "text": "hi",
                "media": [{"type": "image", "url": "https://pbs.twimg.com/media/a.jpg", "selected": True}],
            }]
            x_download.export_timeline_bundle(
                "bookmarks", x_posts, x_dir, split_folders=False, write_html=True, article_dirs={}
            )
            x_html = (x_dir / "timeline.html").read_text(encoding="utf-8")
            self.assertIn("id='sortSel'", x_html)
            self.assertIn("id='authorFlt'", x_html)
            self.assertIn("data-ts='1710000000'", x_html)
            _assert_html_js_valid(x_html, "python-x-timeline")

            # 4. Python Pixiv gallery.html author sort + author filter
            pix_dir = root / "pix"
            pix_dir.mkdir(parents=True)
            pix_img = pix_dir / "99_Aoi_2024-03-09_555.png"
            pix_img.write_bytes(b"1")
            pixiv_download.write_archive_meta_and_gallery(
                pix_dir,
                "bookmarks",
                [{"post": {"id": "555", "title": "Art", "original_author": "Aoi", "author_id": "99", "taken_at": 1710000000, "category": "illust", "tags": ["scenery"]}, "type": "illust", "files": [pix_img]}],
                lang="zh",
            )
            pix_html = (pix_dir / "gallery.html").read_text(encoding="utf-8")
            self.assertIn("id=\"authorSel\"", pix_html)
            self.assertIn("sAuthor", pix_html)
            _assert_html_js_valid(pix_html, "python-pixiv-gallery")

        # 5. Extension ext-exporters.js emits all 4 HTML readers with valid JS syntax
        js = f"""
const fs = require('fs');
const vm = require('vm');
const expSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / "ext-exporters.js"))}, 'utf8');
const ctx = {{ globalThis: {{}}, URL, JSON, Set, Map, Array, Object, Math, Date, String, Number, encodeURIComponent, decodeURIComponent }};
ctx.globalThis = ctx;
vm.runInNewContext(expSrc, ctx);
const E = ctx.MMHExtExporters;

const igOut = E.buildExports('instagram', {{ username: 'u', posts: [{{ shortcode: 'IG1', taken_at: 1710000000, owner_username: 'alice', sources: ['saved'], media: [{{ type: 'image', selected: true }}] }}] }}, new Map([['IG1', [{{ relPath: 'saved/@alice_IG1.jpg', name: '@alice_IG1.jpg', mediaType: 'image' }}]]]), {{ save_captions: true, lang: 'zh' }});
const pinOut = E.buildExports('pinterest', {{ username: 'u', posts: [{{ id: 'P1', taken_at: 1710000000, original_author: 'bob', board_path: ['B1'], media: [{{ type: 'image', selected: true }}] }}] }}, new Map([['P1', [{{ relPath: 'B1/P1.jpg', name: 'P1.jpg', mediaType: 'image' }}]]]), {{ save_metadata: true, lang: 'en' }});
const xOut = E.buildExports('x', {{ username: 'bookmarks', posts: [{{ id: 'X1', taken_at: 1710000000, original_author: 'alice', text: 'hi', sources: ['bookmark'], media: [] }}] }}, new Map(), {{ export_mode: 'html' }});
const pixOut = E.buildExports('pixiv', {{ username: 'bookmarks', posts: [{{ id: 'PX1', taken_at: 1710000000, original_author: 'Aoi', author_id: '99', category: 'illust', media: [] }}] }}, new Map([['PX1', [{{ relPath: 'PX1.png', name: 'PX1.png', mediaType: 'image' }}]]]), {{ save_metadata: true }});

for (const [label, arr, fileName, needle] of [
  ['ext-ig', igOut, 'gallery.html', 'id="authorSel"'],
  ['ext-pin', pinOut, 'gallery.html', 'id="authorSel"'],
  ['ext-x', xOut, 'timeline.html', 'id="authorFlt"'],
  ['ext-pix', pixOut, 'gallery.html', 'id="authorSel"'],
]) {{
  const hit = arr.find((f) => f.relPath === fileName);
  if (!hit || !hit.content.includes(needle) || !hit.content.includes('sortSel')) {{
    throw new Error('Missing expected controls in ' + label);
  }}
  const m = hit.content.match(/<script>([\\s\\S]*)<\\/script>/);
  if (!m) throw new Error('Missing <script> in ' + label);
  new vm.Script(m[1]);
}}
console.log('EXT_HTML_EXPORT_OK');
"""
        r = subprocess.run([node_bin, "-e", js], capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, f"stderr:\n{r.stderr}\nstdout:\n{r.stdout}")
        self.assertIn("EXT_HTML_EXPORT_OK", r.stdout)

    def test_archive_ledger_python_hub_and_extension_interchange(self):
        """Verify persistent JSON ledger skips moved files & interchanges between Python Hub and Extension."""
        from archive_helpers import (
            build_smart_ledger_filename,
            clear_account_ledger,
            export_ledger_bundle,
            import_ledger_bundle,
            load_account_ledger,
            record_account_ledger,
        )
        import serve as hub_serve

        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("Node.js runtime required")

        orig_data_dir = hub_serve.DATA_DIR
        orig_cfg = hub_serve.CONFIG_FILE
        orig_ledger = hub_serve.USE_LEDGER

        class _MediaHandler(urllib.request.BaseHTTPRequestHandler if False else __import__("http.server").server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass
            def do_GET(self):
                body = b"\xff\xd8\xff\xe0" + b"MEDIA_BYTES"
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        media_srv = ThreadingHTTPServer(("127.0.0.1", 0), _MediaHandler)
        media_port = media_srv.server_address[1]
        threading.Thread(target=media_srv.serve_forever, daemon=True).start()

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            hub_serve.DATA_DIR = root
            hub_serve.CONFIG_FILE = root / "hub_cfg.json"
            hub_serve.USE_LEDGER = False
            hub_srv_http = ThreadingHTTPServer(("127.0.0.1", 0), hub_serve.build_handler(0))
            hub_port = hub_srv_http.server_address[1]
            threading.Thread(target=hub_srv_http.serve_forever, daemon=True).start()
            base = f"http://127.0.0.1:{hub_port}"

            try:
                # Verify smart naming rules across all 4 platforms
                self.assertEqual(build_smart_ledger_filename("instagram", "dd_cx_uy", {"archive_mode": "profile", "posts": []}), "ig_dd_cx_uy_ledger.json")
                self.assertEqual(build_smart_ledger_filename("instagram", "dd_cx_uy", {"archive_mode": "saved", "posts": [{"collection_name": "guitar", "sources": ["saved"]}]}), "ig_dd_cx_uy_saved_guitar_ledger.json")
                self.assertEqual(build_smart_ledger_filename("x", "bookmarks", {"archive_mode": "bookmarks", "posts": [{"collection_name": "UI"}]}), "x_bookmarks_UI_ledger.json")
                self.assertEqual(build_smart_ledger_filename("x", "likes", {"archive_mode": "likes", "posts": []}), "x_likes_ledger.json")
                self.assertEqual(build_smart_ledger_filename("pinterest", "pin_u", {"posts": [{"board_path": ["Chibi", "Warm Up"]}]}), "pinterest_pin_u_Chibi_Warm_Up_ledger.json")
                self.assertEqual(build_smart_ledger_filename("pixiv", "bookmarks", {"archive_mode": "bookmarks", "posts": []}), "pixiv_bookmarks_ledger.json")

                # 1. Run ig_download.py writing to root/IG/mover with explicit ledger file + collection name
                ig_mf = root / "ig_mf.json"
                ig_mf.write_text(json.dumps({
                    "platform": "instagram",
                    "username": "mover",
                    "archive_mode": "saved",
                    "posts": [{
                        "shortcode": "MOV1",
                        "taken_at": 1711111111,
                        "owner_username": "alice",
                        "sources": ["saved"],
                        "collection_name": "guitar",
                        "media": [{"type": "image", "url": f"http://127.0.0.1:{media_port}/m.jpg", "selected": True}],
                    }],
                }), encoding="utf-8")
                ledger_fp = root / "_ledger" / "instagram_mover.json"
                ig_out = root / "IG" / "mover"

                r1 = subprocess.run([
                    sys.executable, str(DOWNLOADER_DIR / "ig_download.py"), str(ig_mf),
                    "--out-dir", str(ig_out), "--ledger-file", str(ledger_fp), "--lang", "en",
                ], capture_output=True, text=True, encoding="utf-8")
                self.assertEqual(r1.returncode, 0, r1.stderr)
                self.assertTrue(ledger_fp.is_file())
                self.assertTrue((ig_out / "ig_mover_saved_guitar_ledger.json").is_file())
                l_ids, l_ts = load_account_ledger(ledger_fp)
                self.assertIn("MOV1", l_ids)
                self.assertIn(1711111111, l_ts)

                # Simulate user moving all files out of ig_out!
                shutil.rmtree(ig_out)
                ig_out.mkdir(parents=True)

                # With --use-ledger: MOV1 is STILL skipped even though ig_out is empty
                r_skip = subprocess.run([
                    sys.executable, str(DOWNLOADER_DIR / "ig_download.py"), str(ig_mf),
                    "--out-dir", str(ig_out), "--ledger-file", str(ledger_fp), "--use-ledger", "--lang", "en",
                ], capture_output=True, text=True, encoding="utf-8")
                self.assertEqual(r_skip.returncode, 0, r_skip.stderr)
                self.assertEqual(len(list(ig_out.rglob("*.jpg"))), 0)
                self.assertIn('"skipped": 1', r_skip.stdout)

                # 2. Hub HTTP: toggle use_ledger -> /api/known-ids & /api/local-status recognize MOV1 despite empty folder
                req_set = urllib.request.Request(
                    f"{base}/api/settings",
                    data=json.dumps({"use_ledger": True}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req_set) as resp:
                    self.assertTrue(json.loads(resp.read().decode("utf-8"))["use_ledger"])

                with urllib.request.urlopen(f"{base}/api/known-ids?platform=instagram&username=mover") as resp:
                    known = json.loads(resp.read().decode("utf-8"))
                    self.assertIn("MOV1", known["ids"])
                    self.assertIn(1711111111, known["timestamps"])

                # Export ledger bundle from Hub -> clear -> verify cleared -> import back!
                with urllib.request.urlopen(f"{base}/api/ledger/export") as resp:
                    bundle = json.loads(resp.read().decode("utf-8"))
                self.assertIn("instagram:mover", bundle["accounts"])

                req_clr = urllib.request.Request(
                    f"{base}/api/ledger/clear",
                    data=json.dumps({"platform": "instagram", "username": "mover"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req_clr) as resp:
                    self.assertTrue(json.loads(resp.read().decode("utf-8"))["cleared"])
                self.assertFalse(ledger_fp.is_file())

                # 3. Verify Extension exportLedgerBundle / importLedgerBundle + Folder Mode use_ledger round-trip!
                bundle_json = json.dumps(bundle)
                js = f"""
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const storeSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / "ext-store.js"))}, 'utf8');
const expSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / "ext-exporters.js"))}, 'utf8');
const dlSrc = fs.readFileSync({json.dumps(str(SRC_EXT_DIR / "ext-downloader.js"))}, 'utf8');
const ctx = {{
  globalThis: {{}}, URL, Blob, TextDecoder, TextEncoder, Uint8Array, Array, Object, Set, Map, Math, Date, String, Number, Promise, JSON,
  setTimeout, clearTimeout, AbortController,
}};
ctx.globalThis = ctx;
ctx.self = ctx;
vm.runInNewContext(storeSrc, ctx);
vm.runInNewContext(expSrc, ctx);
vm.runInNewContext(dlSrc, ctx);

(async () => {{
  const imported = await ctx.MMHExtStore.importLedgerBundle({bundle_json});
  assert.equal(imported.accounts_imported, 1);
  assert.equal(imported.ids_added, 1);
  const rec = await ctx.MMHExtStore.getDownloadedIds('instagram', 'mover');
  assert.ok(rec.ids.includes('MOV1'));
  assert.ok(rec.timestamps.includes(1711111111));

  // Folder mode with use_ledger=true skips MOV1 even when folder is empty AND auto-saves smart ledger JSON!
  const writtenPaths = [];
  function makeDir(name, prefix = '') {{
    const subs = new Map();
    const full = prefix ? prefix + '/' + name : name;
    return {{
      name,
      async getDirectoryHandle(n, o) {{ if (!subs.has(n)) subs.set(n, makeDir(n, full)); return subs.get(n); }},
      async getFileHandle(n, o) {{
        if (!o || !o.create) throw new Error('missing');
        return {{
          async createWritable() {{
            return {{
              async write() {{ writtenPaths.push(full + '/' + n); }},
              async close() {{}},
            }};
          }},
        }};
      }},
      async *values() {{}},
    }};
  }}
  const res = await ctx.MMHExtDownloader.runDownloadJob(
    {{ platform: 'instagram', username: 'mover', archive_mode: 'saved', posts: [{{ shortcode: 'MOV1', taken_at: 1711111111, sources: ['saved'], collection_name: 'guitar', media: [{{ type: 'image', url: 'https://scontent/a.jpg', selected: true }}] }}] }},
    {{ use_ledger: true, split_folders: true, save_captions: true }},
    {{ dirHandle: makeDir('Root'), fetchFn: async () => {{ throw new Error('Unexpected fetch'); }}, store: ctx.MMHExtStore, exporters: ctx.MMHExtExporters }}
  );
  assert.equal(res.summary.downloaded, 0);
  assert.equal(res.summary.skipped, 1);
  assert.ok(writtenPaths.some((p) => p.endsWith('/ig_mover_saved_guitar_ledger.json')), 'Expected auto-saved smart ledger in folder: ' + JSON.stringify(writtenPaths));

  const reExport = await ctx.MMHExtStore.exportLedgerBundle();
  console.log(JSON.stringify(reExport));
}})().catch((e) => {{ console.error(e); process.exit(1); }});
"""
                r_node = subprocess.run([node_bin, "-e", js], capture_output=True, text=True, encoding="utf-8")
                self.assertEqual(r_node.returncode, 0, r_node.stderr)
                ext_bundle = json.loads(r_node.stdout.strip().splitlines()[-1])

                imp_res = import_ledger_bundle(root / "_ledger", ext_bundle)
                self.assertEqual(imp_res["accounts_imported"], 1)
                self.assertEqual(imp_res["ids_added"], 1)
                self.assertTrue(clear_account_ledger(ledger_fp))
                self.assertEqual(record_account_ledger(ledger_fp, "x", "u", []), (0, 0))

                # 4. Verify IG live header count override & Reels cursor/loop guard
                ig_js = f"""
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const igSrc = fs.readFileSync({json.dumps(str(REPO_ROOT / "userscript" / "ig-archiver.user.js"))}, 'utf8');
let exposed = null;
const ctx = {{
  globalThis: {{}}, URL, URLSearchParams, Set, Map, WeakSet, Array, Object, Math, Date, String, Number, Promise, JSON,
  navigator: {{ language: 'en-US' }},
  location: {{ origin: 'https://www.instagram.com', pathname: '/cafeina_yuichan_82/', href: 'https://www.instagram.com/cafeina_yuichan_82/' }},
  XMLHttpRequest: Object.assign(function() {{}}, {{ prototype: {{ open() {{}}, send() {{}}, setRequestHeader() {{}}, addEventListener() {{}} }} }}),
  fetch: async () => ({{ ok: true, text: async () => '{{}}' }}),
  __IG_ARCHIVER_EXPOSE__: (o) => {{ exposed = o; }},
}};
ctx.globalThis = ctx;
ctx.window = ctx;
ctx.pageWin = ctx;
ctx.unsafeWindow = ctx;
vm.runInNewContext(igSrc, ctx);

const varsMax = {{ data: {{ max_id: 'old', include_feed_video: true }} }};
exposed.setCursorOnVariables(varsMax, null);
assert.equal(varsMax.data.max_id, null);
exposed.setCursorOnVariables(varsMax, 'next_123');
assert.equal(varsMax.data.max_id, 'next_123');

const guard = exposed.createPageLoopGuard();
assert.equal(guard(['A', 'B']), false);
assert.equal(guard(['C', 'D']), false);
assert.equal(guard(['C', 'D']), false);
assert.equal(guard(['C', 'D']), true, '2nd duplicate page must stall');
const emptyGuard = exposed.createPageLoopGuard();
assert.equal(emptyGuard([]), false);
assert.equal(emptyGuard([]), true, '2nd empty page must stall');

exposed.state.expectedPostCount = 1080;
exposed.scanDocForProfileAndInitialPosts({{
  querySelectorAll: () => [],
  querySelector: (sel) => sel.includes('header') ? {{ innerText: '1,084 posts\\n15.2k followers' }} : null,
}}, 'cafeina_yuichan_82');
assert.equal(exposed.state.expectedPostCount, 1084);
console.log('IG_GUARD_OK');
"""
                r_ig = subprocess.run([node_bin, "-e", ig_js], capture_output=True, text=True, encoding="utf-8")
                self.assertEqual(r_ig.returncode, 0, r_ig.stderr)
                self.assertIn("IG_GUARD_OK", r_ig.stdout)
            finally:
                hub_srv_http.shutdown()
                hub_srv_http.server_close()
                media_srv.shutdown()
                media_srv.server_close()
                hub_serve.DATA_DIR = orig_data_dir
                hub_serve.CONFIG_FILE = orig_cfg
                hub_serve.USE_LEDGER = orig_ledger


if __name__ == "__main__":
    unittest.main()
