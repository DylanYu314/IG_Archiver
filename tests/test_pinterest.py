#!/usr/bin/env python3
"""Automated test suite for M3.3 Pinterest Archiver.

Covers:
1. userscript/pinterest-archiver.user.js (via Node --check + vm harness):
   - zh/en I18N key parity
   - Route parsing (profile, _saved, board, board section, reserved paths)
   - Image URL upgrade to /originals/
   - Pin parsing: standard image, video MP4, HLS-only video, multi-page Story/Idea Pin,
     and promoted/ad pin filtering (while preserving real Story Pins)
   - Resource capture (BoardsResource, BoardFeedResource, UserPinsResource) & bookmark replay
   - Strict multi-board isolation (current vs all_cached) & Schema v3 payload generation
2. downloader/pinterest_download.py (via local mock HTTP server):
   - Default output root downloader/Pinterest/<user>/
   - --split-folders per-board directories + unsorted/ fallback
   - Smart CDN fallback (originals .jpg 404 -> .png success; or thumbnail fallback)
   - Disk-truth deduplication, delete-and-recover, --force, --only-codes, --dry-run
   - --save-metadata writing pins.md with titles, boards, source URLs & local relative links
   - Error tagging (url_expired) + failed_codes in [HUB_SUMMARY]
3. serve.py E2E integration for Pinterest:
   - Regional Pinterest origin CORS (https://uk.pinterest.com) -> /api/manifest -> /api/download
   - Graceful 501 when a platform downloader script is missing
"""

import json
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
PIN_USERSCRIPT = REPO_ROOT / "userscript" / "pinterest-archiver.user.js"
PIN_FIXTURE = REPO_ROOT / "tests" / "fixtures" / "sample_pinterest_manifest_v3.json"

sys.path.insert(0, str(DOWNLOADER_DIR))
import pinterest_download  # noqa: E402
import serve  # noqa: E402

FAKE_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
FAKE_PNG = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
FAKE_MP4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"


class MockPinMediaHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        if self.path == "/originals/only_png.jpg":
            self.send_response(404)
            self.end_headers()
            return
        if self.path == "/originals/only_png.png" or self.path.endswith(".png"):
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(FAKE_PNG)))
            self.end_headers()
            self.wfile.write(FAKE_PNG)
            return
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


class TestPinterestUserscript(unittest.TestCase):
    def test_pinterest_userscript_via_node_vm(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")

        chk = subprocess.run([node, "--check", str(PIN_USERSCRIPT)], capture_output=True, text=True)
        self.assertEqual(chk.returncode, 0, f"Syntax error in pinterest-archiver.user.js:\n{chk.stderr}")

        with tempfile.TemporaryDirectory() as td:
            harness = Path(td) / "test_pin_us.mjs"
            harness.write_text(
                f"""
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync({json.dumps(str(PIN_USERSCRIPT))}, 'utf8');
let exposed = null;

const stubEl = () => {{
  const el = {{
    style: {{ setProperty() {{}} }},
    dataset: {{}},
    className: '',
    childElementCount: 0,
    appendChild() {{ el.childElementCount++; }},
    append(...args) {{ el.childElementCount += args.length; }},
    addEventListener() {{}},
    setAttribute() {{}},
    textContent: '',
    innerHTML: '',
    value: '',
    disabled: false,
  }};
  return el;
}};

const loc = {{
  href: 'https://www.pinterest.com/alice_design/ui-boards/',
  pathname: '/alice_design/ui-boards/',
  origin: 'https://www.pinterest.com',
}};

const sandbox = {{
  console,
  URL,
  URLSearchParams,
  Headers: class {{ constructor() {{}} entries() {{ return []; }} }},
  Blob: class {{}},
  FileReader: class {{}},
  setTimeout: () => 0,
  clearTimeout: () => {{}},
  setInterval: () => 0,
  localStorage: {{ getItem: () => null, setItem: () => {{}} }},
  navigator: {{ language: 'en-US' }},
  location: loc,
  document: {{
    cookie: 'csrftoken=abc123',
    body: stubEl(),
    addEventListener: () => {{}},
    createElement: () => stubEl(),
  }},
  window: {{}},
  XMLHttpRequest: {{ prototype: {{ open() {{}}, setRequestHeader() {{}}, send() {{}} }} }},
  fetch: () => Promise.resolve({{ ok: true, clone: () => ({{ text: () => Promise.resolve('{{}}') }}) }}),
  __PIN_ARCHIVER_EXPOSE__: (api) => {{ exposed = api; }},
}};
sandbox.window = sandbox;
sandbox.unsafeWindow = sandbox;
sandbox.globalThis = sandbox;

vm.createContext(sandbox);
vm.runInContext(src, sandbox);

if (!exposed) throw new Error('__PIN_ARCHIVER_EXPOSE__ was not called');
const {{
  I18N,
  state,
  parsePinterestRoute,
  upgradeImageUrlToOriginal,
  isPromotedPin,
  parsePinObject,
  processCapturedResource,
  buildBookmarkedResourceUrl,
  buildBookmarkedRequest,
  buildManifestPayload,
  getBoardItemsForSend,
  getProfileItemsForSend,
  formatBoardDoneStatus,
}} = exposed;

// 1. I18N parity
const zhK = Object.keys(I18N.zh).sort();
const enK = Object.keys(I18N.en).sort();
if (JSON.stringify(zhK) !== JSON.stringify(enK)) {{
  throw new Error('Pinterest userscript I18N mismatch');
}}

// 2. Route parsing (including 2026 underscore tabs _pins, _boards, _saved, _created)
for (const tab of ['_saved', '_created', '_pins', '_boards']) {{
  const rProf = parsePinterestRoute(`/alice_design/${{tab}}/`);
  if (rProf.pageType !== 'profile' || rProf.username !== 'alice_design' || rProf.subTab !== tab) {{
    throw new Error('Profile route failed for ' + tab + ': ' + JSON.stringify(rProf));
  }}
}}
const rBoard = parsePinterestRoute('/alice_design/ui-boards/');
if (rBoard.pageType !== 'board' || rBoard.boardSlug !== 'ui-boards' || rBoard.bucketKey !== 'board:alice_design/ui-boards') {{
  throw new Error('Board route failed: ' + JSON.stringify(rBoard));
}}
const rSec = parsePinterestRoute('/alice_design/ui-boards/buttons-kit/');
if (rSec.pageType !== 'board' || rSec.sectionSlug !== 'buttons-kit') {{
  throw new Error('Board section route failed: ' + JSON.stringify(rSec));
}}
for (const resPath of ['/pin/12345678/', '/search/pins/', '/ideas/', '/settings/']) {{
  const r = parsePinterestRoute(resPath);
  if (r.pageType !== 'other') throw new Error('Reserved path should be other: ' + resPath);
}}

// 3. URL original upgrade
const upgraded = upgradeImageUrlToOriginal('https://i.pinimg.com/736x/aa/bb/cc/pic.jpg');
if (upgraded !== 'https://i.pinimg.com/originals/aa/bb/cc/pic.jpg') {{
  throw new Error('Image upgrade failed: ' + upgraded);
}}

// 4. Pin parsing: true ad filtering vs downstream-promoted user-saved pin!
const adPin = parsePinObject({{ id: '99999911', is_promoted: true, images: {{ orig: {{ url: 'https://i.pinimg.com/originals/a.jpg' }} }} }});
if (adPin !== null || state.adsFilteredCount !== 1) {{
  throw new Error('True promoted ad pin should be filtered');
}}
// Real user-saved pin from a merchant post (is_promoted: false, promoter present -> MUST KEEP!)
const downstreamPin = parsePinObject({{
  id: '99999912',
  is_promoted: false,
  is_downstream_promotion: true,
  promoter: {{ username: 'etsy_UK' }},
  pin_promotion_id: 4260608232228,
  pinner: {{ username: 'SkyTide123' }},
  title: 'Past Lives Print',
  images: {{ orig: {{ url: 'https://i.pinimg.com/originals/pl.jpg' }} }},
}});
if (!downstreamPin || downstreamPin.id !== '99999912' || state.adsFilteredCount !== 1) {{
  throw new Error('Downstream-promoted user-saved pin was falsely dropped!');
}}
// Carousel pin (carousel_data.carousel_slots)
const carouselPin = parsePinObject({{
  id: '99999913',
  title: 'Carousel Study',
  carousel_data: {{
    carousel_slots: [
      {{ images: {{ orig: {{ url: 'https://i.pinimg.com/originals/c1.jpg' }} }} }},
      {{ images: {{ orig: {{ url: 'https://i.pinimg.com/originals/c2.jpg' }} }} }},
    ],
  }},
}});
if (!carouselPin || carouselPin.media.length !== 2) {{
  throw new Error('Carousel pin extraction failed');
}}

const imgPin = parsePinObject({{
  id: '111222333',
  title: 'Poster 1',
  description: 'Nice grid',
  created_at: 'Mon, 01 Jan 2026 12:00:00 +0000',
  link: 'https://example.com/poster',
  pinner: {{ username: 'creator_a' }},
  images: {{
    '474x': {{ url: 'https://i.pinimg.com/474x/11/22/p1.jpg', width: 474, height: 700 }},
    orig: {{ url: 'https://i.pinimg.com/originals/11/22/p1.png', width: 1400, height: 2100 }},
  }},
}}, {{ boardName: 'UI Boards' }});
if (!imgPin || imgPin.media[0].url !== 'https://i.pinimg.com/originals/11/22/p1.png' || imgPin.source_url !== 'https://example.com/poster') {{
  throw new Error('Image pin parsing failed: ' + JSON.stringify(imgPin));
}}

const vidPin = parsePinObject({{
  id: '222333444',
  title: 'Motion Pin',
  images: {{ '474x': {{ url: 'https://i.pinimg.com/474x/v.jpg' }} }},
  videos: {{
    video_list: {{
      V_HLSV4: {{ url: 'https://v1.pinimg.com/videos/hls/v.m3u8' }},
      V_720P: {{ url: 'https://v1.pinimg.com/videos/mc/720p/v.mp4', width: 720, height: 1280 }},
    }},
  }},
}});
if (!vidPin || vidPin.media[0].type !== 'video' || !vidPin.media[0].url.endsWith('.mp4') || vidPin.media[0].missing_url) {{
  throw new Error('MP4 video pin parsing failed: ' + JSON.stringify(vidPin));
}}

const hlsPin = parsePinObject({{
  id: '333444555',
  images: {{ '474x': {{ url: 'https://i.pinimg.com/474x/h.jpg' }} }},
  videos: {{ video_list: {{ V_HLSV4: {{ url: 'https://v1.pinimg.com/videos/hls/only.m3u8' }} }} }},
}});
if (!hlsPin || !hlsPin.media[0].missing_url || !hlsPin.media[0].hls_url.endsWith('.m3u8')) {{
  throw new Error('HLS video pin parsing failed: ' + JSON.stringify(hlsPin));
}}

const storyPin = parsePinObject({{
  id: '444555666',
  type: 'story',
  title: 'Multi-page Idea',
  story_pin_data: {{
    pages: [
      {{ blocks: [{{ image: {{ images: {{ orig: {{ url: 'https://i.pinimg.com/originals/s1.jpg' }} }} }} }}] }},
      {{ blocks: [{{ image: {{ images: {{ orig: {{ url: 'https://i.pinimg.com/originals/s2.jpg' }} }} }} }}] }},
    ],
  }},
}});
if (!storyPin || storyPin.media.length !== 2) {{
  throw new Error('Story pin parsing failed: ' + JSON.stringify(storyPin));
}}

// 5. Resource capture + multi-board strict isolation + bookmark replay URL
processCapturedResource(
  'https://www.pinterest.com/resource/BoardsResource/get/?source_url=%2Falice_design%2F&data=%7B%7D',
  {{}},
  JSON.stringify({{
    resource_response: {{
      data: [
        {{ id: 'b1', name: 'UI & UX Boards', url: '/alice_design/ui-boards/' }},
        {{ id: 'b2', name: 'Interior Inspo', url: '/alice_design/interior/' }},
      ],
    }},
  }})
);

const b1Url = 'https://www.pinterest.com/resource/BoardFeedResource/get/?source_url=%2Falice_design%2Fui-boards%2F&data=' +
  encodeURIComponent(JSON.stringify({{ options: {{ board_id: 'b1', bookmarks: [] }} }}));
processCapturedResource(
  b1Url,
  {{ 'x-csrftoken': 'tok' }},
  JSON.stringify({{
    resource_response: {{
      bookmark: 'NEXT_CURSOR_1',
      data: [
        {{ id: '555000111', title: 'B1 Pin', images: {{ orig: {{ url: 'https://i.pinimg.com/originals/b1.jpg' }} }} }},
        {{ id: '555000112', is_promoted: true, images: {{ orig: {{ url: 'https://i.pinimg.com/originals/ad.jpg' }} }} }},
      ],
    }},
  }})
);

// Navigate to second board and capture -end-
loc.pathname = '/alice_design/interior/';
loc.href = 'https://www.pinterest.com/alice_design/interior/';
const b2Url = 'https://www.pinterest.com/resource/BoardFeedResource/get/?source_url=%2Falice_design%2Finterior%2F&data=' +
  encodeURIComponent(JSON.stringify({{ options: {{ board_id: 'b2' }} }}));
processCapturedResource(
  b2Url,
  {{}},
  JSON.stringify({{
    resource_response: {{
      bookmark: '-end-',
      data: [
        {{ id: '666000222', title: 'B2 Pin', images: {{ orig: {{ url: 'https://i.pinimg.com/originals/b2.jpg' }} }} }},
      ],
    }},
  }})
);

// Verify strict isolation: current board ('interior') only has 1 pin; all_cached has 2
const curOnly = getBoardItemsForSend('current');
const allCached = getBoardItemsForSend('all_cached');
if (curOnly.size !== 1 || !curOnly.has('666000222')) {{
  throw new Error('Current board isolation failed: size=' + curOnly.size);
}}
if (allCached.size !== 2) {{
  throw new Error('All cached boards count wrong: size=' + allCached.size);
}}
if (curOnly.get('666000222').board_name !== 'Interior Inspo') {{
  throw new Error('Board display name not learned from BoardsResource: ' + curOnly.get('666000222').board_name);
}}
if (state.boardTemplates.get('board:alice_design/interior').fullSweepDone !== true) {{
  throw new Error('-end- bookmark should set fullSweepDone=true');
}}

// Verify BoardlessPinsResource (unorganized / Quick saves) & POST ApiResource (/_pins/) & UserActivityPinsResource (/_created/)
processCapturedResource(
  'https://www.pinterest.com/resource/BoardlessPinsResource/get/?source_url=%2Falice_design%2F_saved%2F&data=' +
    encodeURIComponent(JSON.stringify({{ options: {{ userId: '1091560165842796473' }} }})),
  {{}},
  JSON.stringify({{
    resource_response: {{
      bookmark: '-end-',
      data: [
        {{ id: '777000333', title: 'Quick Save Pin', board: {{ name: 'Quick saves', layout: 'quick_saves' }}, images: {{ orig: {{ url: 'https://i.pinimg.com/originals/qs.jpg' }} }} }},
      ],
    }},
  }})
);
if (state.unorganizedPins.size !== 1 || state.userId !== '1091560165842796473') {{
  throw new Error('BoardlessPinsResource capture failed');
}}

const apiPostBody = new URLSearchParams({{
  source_url: '/alice_design/_pins/',
  data: JSON.stringify({{ options: {{ url: '/v3/users/me/filtered/pins/', data: {{}}, bookmarks: [] }} }}),
}}).toString();
processCapturedResource(
  'https://www.pinterest.com/resource/ApiResource/get/',
  {{ 'x-csrftoken': 'tok' }},
  JSON.stringify({{
    resource_response: {{
      endpoint_name: 'v3_get_user_filtered_pins_handler',
      bookmark: 'BM_PINS_2',
      data: [
        {{ id: '888000444', title: 'All Pins Item', images: {{ orig: {{ url: 'https://i.pinimg.com/originals/ap.jpg' }} }} }},
      ],
    }},
  }}),
  {{ method: 'POST', body: apiPostBody }}
);
if (state.allPins.size !== 1 || !state.allPinsTemplate || state.allPinsTemplate.method !== 'POST') {{
  throw new Error('POST ApiResource capture failed');
}}
const postReplayed = buildBookmarkedRequest(state.allPinsTemplate, 'BM_PINS_2');
if (postReplayed.method !== 'POST') throw new Error('POST replay method wrong');
const postDataObj = JSON.parse(new URLSearchParams(postReplayed.body).get('data'));
if (postDataObj.options.bookmarks[0] !== 'BM_PINS_2') throw new Error('POST bookmark injection failed');

processCapturedResource(
  'https://www.pinterest.com/resource/UserActivityPinsResource/get/?source_url=%2Falice_design%2F_created%2F&data=' +
    encodeURIComponent(JSON.stringify({{ options: {{ username: 'alice_design' }} }})),
  {{}},
  JSON.stringify({{
    resource_response: {{
      bookmark: '-end-',
      data: [
        {{ id: '999000555', title: 'Created Upload', images: {{ orig: {{ url: 'https://i.pinimg.com/originals/cr.jpg' }} }} }},
      ],
    }},
  }})
);
if (state.createdPins.size !== 1) throw new Error('UserActivityPinsResource capture failed');

// Verify Profile checkboxes filter getProfileItemsForSend accurately
state.optUnorganized = true; state.optAllBoards = false; state.optCreated = false;
if (getProfileItemsForSend().size !== 1 || !getProfileItemsForSend().has('777000333')) {{
  throw new Error('Unorganized-only profile filter failed');
}}
state.optUnorganized = true; state.optAllBoards = true; state.optCreated = true;
if (getProfileItemsForSend().size !== 4) {{
  throw new Error('Combined profile filter should have 2 board + 1 unorg + 1 created = 4, got ' + getProfileItemsForSend().size);
}}

// Verify board count exact vs gap messaging
const stExact = formatBoardDoneStatus('唯美壁纸', 63, 63);
if (stExact.tone !== 'success') throw new Error('Exact board status tone should be success');
const stGap = formatBoardDoneStatus('唯美壁纸', 61, 63);
if (stGap.tone !== 'warn' || !stGap.msg.includes('61') || !stGap.msg.includes('63')) {{
  throw new Error('Gap board status should warn with both counts: ' + JSON.stringify(stGap));
}}

// Verify buildBookmarkedResourceUrl
const replayed = buildBookmarkedResourceUrl(b1Url, 'CURSOR_XYZ');
const parsedReplayed = JSON.parse(new URL(replayed).searchParams.get('data'));
if (parsedReplayed.options.bookmarks[0] !== 'CURSOR_XYZ') throw new Error('Bookmark injection failed');
const resetUrl = buildBookmarkedResourceUrl(replayed, null);
const parsedReset = JSON.parse(new URL(resetUrl).searchParams.get('data'));
if ('bookmarks' in parsedReset.options) throw new Error('Bookmark reset should delete bookmarks key');

// Verify Schema v3 manifest output
const {{ payload }} = buildManifestPayload('board');
if (payload.schema_version !== 3 || payload.platform !== 'pinterest' || payload.posts.length !== 1) {{
  throw new Error('Schema v3 manifest mismatch: ' + JSON.stringify(payload));
}}

console.log('PINTEREST_US_OK', JSON.stringify({{ i18nKeys: zhK.length, adsFiltered: state.adsFilteredCount }}));
""",
                encoding="utf-8",
            )
            run = subprocess.run([node, str(harness)], capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, f"Node harness failed:\nSTDOUT: {run.stdout}\nSTDERR: {run.stderr}")
            self.assertIn("PINTEREST_US_OK", run.stdout)


class TestPinterestDownloadEngine(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.media_server = HTTPServer(("127.0.0.1", 0), MockPinMediaHandler)
        cls.media_port = cls.media_server.server_address[1]
        cls.media_thread = threading.Thread(target=cls.media_server.serve_forever, daemon=True)
        cls.media_thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.media_server.shutdown()
        cls.media_server.server_close()

    def setUp(self):
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="pin_dl_test_"))

    def tearDown(self):
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _write_manifest(self, include_expired: bool = False) -> Path:
        base = f"http://127.0.0.1:{self.media_port}"
        posts = [
            {
                "shortcode": "100001",
                "id": "100001",
                "taken_at": 1735600000,
                "owner_username": "pin_creator",
                "title": "Minimalist Poster",
                "text": "Warm paper poster",
                "board_name": "Poster Design",
                "source_url": "https://example.design/poster",
                "selected": True,
                "media": [
                    {"type": "image", "url": f"{base}/originals/poster1.jpg", "selected": True},
                ],
            },
            {
                "shortcode": "100002",
                "id": "100002",
                "taken_at": 1735513600,
                "owner_username": "pin_creator",
                "title": "PNG Fallback Test",
                "board_name": "UI / UX Kits",
                "selected": True,
                "media": [
                    # Primary .jpg 404s; thumbnail_url fallback to .png succeeds
                    {
                        "type": "image",
                        "url": f"{base}/originals/only_png.jpg",
                        "thumbnail_url": f"{base}/originals/only_png.png",
                        "selected": True,
                    },
                    {"type": "video", "url": f"{base}/videos/loop.mp4", "selected": True},
                ],
            },
            {
                "shortcode": "100003",
                "id": "100003",
                "taken_at": None,
                "owner_username": "pin_creator",
                "title": "Unsorted Pin",
                "board_name": "",
                "selected": True,
                "media": [
                    {"type": "image", "url": f"{base}/originals/unsorted.jpg", "selected": True},
                ],
            },
        ]
        if include_expired:
            posts.append(
                {
                    "shortcode": "100004",
                    "id": "100004",
                    "taken_at": 1735400000,
                    "board_name": "Poster Design",
                    "selected": True,
                    "media": [{"type": "image", "url": f"{base}/expired", "selected": True}],
                }
            )
        manifest = {
            "schema_version": 3,
            "platform": "pinterest",
            "username": "pin_creator",
            "posts": posts,
        }
        p = self.tmp_dir / "pin_manifest.json"
        p.write_text(json.dumps(manifest), encoding="utf-8")
        return p

    def test_default_output_root_under_Pinterest_subfolder(self):
        manifest_path = self._write_manifest()
        orig_base = pinterest_download.BASE_DIR
        try:
            pinterest_download.BASE_DIR = self.tmp_dir
            user, out_root, direct, hls, posts = pinterest_download.build_tasks(
                manifest_path, split_folders=True
            )
            self.assertEqual(user, "pin_creator")
            self.assertEqual(out_root, self.tmp_dir / "Pinterest" / "pin_creator")
            self.assertEqual(len(direct), 4)
            self.assertEqual(len(hls), 0)
            self.assertEqual(len(posts), 3)
        finally:
            pinterest_download.BASE_DIR = orig_base

    def test_download_board_folders_fallback_dedup_recovery_force_and_pins_md(self):
        manifest_path = self._write_manifest()
        out_dir = self.tmp_dir / "Pinterest" / "pin_creator"

        def run_cli(*extra_args):
            cmd = [
                sys.executable,
                str(DOWNLOADER_DIR / "pinterest_download.py"),
                str(manifest_path),
                "--out-dir",
                str(out_dir),
                "--split-folders",
                "--save-metadata",
                "--lang",
                "en",
                *extra_args,
            ]
            return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")

        # 1. Dry run
        r_dry = run_cli("--dry-run")
        self.assertEqual(r_dry.returncode, 0, r_dry.stderr)
        s_dry = parse_hub_summary(r_dry.stdout)
        self.assertTrue(s_dry["dry_run"])
        self.assertEqual(s_dry["pending"], 4)
        self.assertFalse((out_dir / "Poster Design").exists())

        # 2. Full download: 4 files across 3 folders + pins.md
        r1 = run_cli()
        self.assertEqual(r1.returncode, 0, r1.stderr)
        s1 = parse_hub_summary(r1.stdout)
        self.assertEqual(s1["downloaded"], 4)
        self.assertEqual(s1["skipped"], 0)
        self.assertEqual(s1["failed"], 0)

        self.assertEqual(len(list((out_dir / "Poster Design").glob("*.jpg"))), 1)
        self.assertEqual(len(list((out_dir / "UI _ UX Kits").glob("*.png"))), 1)
        self.assertEqual(len(list((out_dir / "UI _ UX Kits").glob("*.mp4"))), 1)
        self.assertEqual(len(list((out_dir / "unsorted").glob("*.jpg"))), 1)

        pins_md = out_dir / "pins.md"
        self.assertTrue(pins_md.is_file())
        md_txt = pins_md.read_text(encoding="utf-8")
        self.assertIn("Minimalist Poster", md_txt)
        self.assertIn("https://example.design/poster", md_txt)
        self.assertIn("./Poster%20Design/", md_txt)
        self.assertIn("./unsorted/", md_txt)

        # 3. Second run skips all 4 on disk
        r2 = run_cli()
        s2 = parse_hub_summary(r2.stdout)
        self.assertEqual(s2["downloaded"], 0)
        self.assertEqual(s2["skipped"], 4)

        # 4. Delete one file -> restores only that 1 file
        target = next((out_dir / "unsorted").glob("*.jpg"))
        target.unlink()
        r3 = run_cli()
        s3 = parse_hub_summary(r3.stdout)
        self.assertEqual(s3["downloaded"], 1)
        self.assertEqual(s3["skipped"], 3)
        self.assertTrue(target.is_file())

        # 5. --force re-downloads all 4
        r4 = run_cli("--force")
        s4 = parse_hub_summary(r4.stdout)
        self.assertEqual(s4["downloaded"], 4)

        # 6. --only-codes targets single pin
        r5 = run_cli("--force", "--only-codes", "100001")
        s5 = parse_hub_summary(r5.stdout)
        self.assertEqual(s5["downloaded"], 1)

    def test_expired_pin_reports_error_tag_and_failed_code(self):
        manifest_path = self._write_manifest(include_expired=True)
        out_dir = self.tmp_dir / "Pinterest" / "pin_creator"
        cmd = [
            sys.executable,
            str(DOWNLOADER_DIR / "pinterest_download.py"),
            str(manifest_path),
            "--out-dir",
            str(out_dir),
            "--lang",
            "en",
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(res.returncode, 0)
        s = parse_hub_summary(res.stdout)
        self.assertEqual(s["downloaded"], 4)
        self.assertEqual(s["failed"], 1)
        self.assertIn("100004", s["failed_codes"])
        self.assertIn("url_expired", s["error_tags"])


class TestPinterestServeE2E(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with serve.STATE_LOCK:
            serve.MANIFESTS.clear()
            serve.MANIFEST_META.clear()
            serve.LATEST_MANIFEST_ID = None
            serve.JOBS.clear()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), serve.build_handler(0))
        cls.port = cls.httpd.server_address[1]
        cls.httpd.RequestHandlerClass = serve.build_handler(cls.port)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.port}"

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def test_regional_pinterest_origin_and_hub_dry_run_download(self):
        manifest = json.loads(PIN_FIXTURE.read_text(encoding="utf-8"))
        manifest["username"] = "smoke_pin_hub"

        # 1. Push from UK regional Pinterest origin
        c1, h1, r1 = http_json(
            f"{self.base}/api/manifest",
            method="POST",
            payload=manifest,
            headers={"Origin": "https://uk.pinterest.com"},
        )
        self.assertEqual(c1, 200)
        self.assertEqual(r1["platform"], "pinterest")
        self.assertEqual(h1.get("Access-Control-Allow-Origin"), "https://uk.pinterest.com")

        # 2. Launch Hub dry-run download
        c2, _, r2 = http_json(
            f"{self.base}/api/download",
            method="POST",
            payload={
                "manifest": manifest,
                "options": {
                    "dry_run": True,
                    "split_folders": True,
                    "save_metadata": True,
                    "lang": "en",
                },
            },
            headers={"Origin": self.base},
        )
        self.assertEqual(c2, 200)
        self.assertEqual(r2["platform"], "pinterest")
        job_id = r2["job_id"]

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
        self.assertEqual(final["summary"]["pending"], 5)

        # Verify temp hub manifest cleanup
        self.assertEqual(list(DOWNLOADER_DIR.glob(f"*_hub_{job_id}_manifest.json")), [])

    def test_uninstalled_downloader_returns_501(self):
        empty_dir = Path(tempfile.mkdtemp(prefix="empty_dl_dir_"))
        orig_dir = serve.DOWNLOADER_DIR
        try:
            serve.DOWNLOADER_DIR = empty_dir
            manifest = {
                "schema_version": 3,
                "platform": "pinterest",
                "username": "missing_dl_test",
                "posts": [{"shortcode": "1", "media": [{"type": "image", "url": "https://example.com/1.jpg"}]}],
            }
            c, _, r = http_json(
                f"{self.base}/api/download",
                method="POST",
                payload={"manifest": manifest, "options": {}},
                headers={"Origin": self.base},
            )
            self.assertEqual(c, 501)
            self.assertFalse(r["ok"])
            self.assertIn("pinterest_download.py", r["error"])
        finally:
            serve.DOWNLOADER_DIR = orig_dir
            shutil.rmtree(empty_dir, ignore_errors=True)


class TestPinterestBoardSections(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="pin_sec_test_"))
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), MockPinMediaHandler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def test_board_sections_hierarchy_and_stale_runaway_stop(self):
        node_bin = shutil.which("node")
        if not node_bin:
            self.skipTest("Node.js not installed")

        js_path = (REPO_ROOT / "userscript" / "pinterest-archiver.user.js").as_posix()
        harness = f"""
const fs = require('fs');
const vm = require('vm');
let exposed = null;
const fetchCalls = [];
let b20Page = 0;

function makeJsonResp(obj) {{
  return {{
    ok: true,
    status: 200,
    headers: {{ get: () => null }},
    text: async () => JSON.stringify({{ resource_response: obj }}),
  }};
}}

const loc = {{ href: 'https://uk.pinterest.com/nguyetminh0310/_saved/', pathname: '/nguyetminh0310/_saved/', origin: 'https://uk.pinterest.com' }};
const noopEl = () => ({{
  style: {{}},
  classList: {{ add: () => {{}}, remove: () => {{}}, contains: () => false }},
  addEventListener: () => {{}},
  append: () => {{}},
  appendChild: () => {{}},
  insertBefore: () => {{}},
  remove: () => {{}},
  setAttribute: () => {{}},
  querySelector: () => null,
  querySelectorAll: () => [],
  textContent: '',
  innerText: '',
  checked: false,
}});
const ctx = {{
  console, URL, URLSearchParams, setTimeout, clearTimeout, setInterval: () => 0,
  location: loc,
  document: {{ body: noopEl(), head: noopEl(), createElement: noopEl, createTextNode: () => ({{}}), getElementById: () => null, addEventListener: () => {{}}, documentElement: noopEl() }},
  localStorage: {{ getItem: () => null, setItem: () => {{}}, removeItem: () => {{}} }},
  GM_xmlhttpRequest: () => {{}},
  __PIN_ARCHIVER_EXPOSE__: (api) => {{ exposed = api; }},
  fetch: async (url) => {{
    const u = String(url);
    fetchCalls.push(u);
    if (u.includes('/resource/BoardsResource/')) {{
      return makeJsonResp({{
        bookmark: '-end-',
        data: [
          {{ id: 'b10', name: 'Chibi', url: '/nguyetminh0310/chibi/', owner: {{ username: 'nguyetminh0310', id: 'u1' }}, pin_count: 4, section_count: 2 }},
          {{ id: 'b20', name: 'Misc', url: '/nguyetminh0310/misc/', owner: {{ username: 'nguyetminh0310', id: 'u1' }}, pin_count: 1, section_count: 0 }},
        ],
      }});
    }}
    if (u.includes('/resource/BoardSectionsResource/')) {{
      return makeJsonResp({{
        bookmark: '-end-',
        data: [
          {{ id: 's1', title: 'Warm Up', slug: 'warm-up', url: '/nguyetminh0310/chibi/warm-up/', pin_count: 2 }},
          {{ id: 's2', title: 'Dynamic Poses', slug: 'dynamic-poses', url: '/nguyetminh0310/chibi/dynamic-poses/', pin_count: 1 }},
        ],
      }});
    }}
    if (u.includes('/resource/BoardSectionPinsResource/')) {{
      const parsedU = new URL(u);
      const dataObj = JSON.parse(parsedU.searchParams.get('data') || '{{}}');
      const secId = dataObj.options?.section_id;
      if (secId === 's1') {{
        return makeJsonResp({{
          bookmark: '-end-',
          data: [
            {{ id: '900001', title: 'S1 Pin 1', board: {{ id: 'b10', name: 'Chibi' }}, images: {{ orig: {{ url: 'https://i.pinimg.com/originals/s1_1.jpg' }} }} }},
            {{ id: '900002', title: 'S1 Pin 2', board: {{ id: 'b10', name: 'Chibi' }}, images: {{ orig: {{ url: 'https://i.pinimg.com/originals/s1_2.jpg' }} }} }},
            {{ id: '999999', title: 'More Ideas Foreign', is_recommendation: true, board: {{ id: 'other_board', name: 'Other' }}, images: {{ orig: {{ url: 'https://i.pinimg.com/originals/ad9.jpg' }} }} }},
          ],
        }});
      }}
      if (secId === 's2') {{
        return makeJsonResp({{
          bookmark: '-end-',
          data: [
            {{ id: '900003', title: 'S2 Pin 1', board: {{ id: 'b10', name: 'Chibi' }}, images: {{ orig: {{ url: 'https://i.pinimg.com/originals/s2_1.jpg' }} }} }},
          ],
        }});
      }}
    }}
    if (u.includes('/resource/BoardFeedResource/')) {{
      const parsedU = new URL(u);
      const dataObj = JSON.parse(parsedU.searchParams.get('data') || '{{}}');
      const bid = dataObj.options?.board_id;
      if (bid === 'b10') {{
        if (dataObj.options?.filter_section_pins !== true) {{
          throw new Error('Expected filter_section_pins=true when board has sections');
        }}
        return makeJsonResp({{
          bookmark: '-end-',
          data: [
            {{ id: '900000', title: 'Root Chibi Pin', board: {{ id: 'b10', name: 'Chibi' }}, images: {{ orig: {{ url: 'https://i.pinimg.com/originals/root.jpg' }} }} }},
            // Overlapping pin also in section s1 — section bucket must win in getProfileItemsForSend()
            {{ id: '900001', title: 'S1 Pin 1 Dup In Root', board: {{ id: 'b10', name: 'Chibi' }}, images: {{ orig: {{ url: 'https://i.pinimg.com/originals/s1_1.jpg' }} }} }},
          ],
        }});
      }}
      if (bid === 'b20') {{
        b20Page++;
        if (b20Page === 1) {{
          return makeJsonResp({{
            bookmark: 'ENDLESS_1',
            data: [{{ id: '910000', title: 'Misc Pin 1', board: {{ id: 'b20', name: 'Misc' }}, images: {{ orig: {{ url: 'https://i.pinimg.com/originals/m1.jpg' }} }} }}],
          }});
        }}
        // Endless loop of foreign pins with unique bookmarks: stale guard must terminate!
        return makeJsonResp({{
          bookmark: 'ENDLESS_' + b20Page,
          data: [{{ id: '888000' + b20Page, title: 'Foreign Rec', board: {{ id: '99999', name: 'Suggested' }}, images: {{ orig: {{ url: 'https://i.pinimg.com/originals/f.jpg' }} }} }}],
        }});
      }}
    }}
    return makeJsonResp({{ bookmark: '-end-', data: [] }});
  }},
}};
ctx.globalThis = ctx;
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync({json.dumps(js_path)}, 'utf8'), ctx);

(async () => {{
  exposed.state.optUnorganized = false;
  exposed.state.optCreated = false;
  exposed.state.optAllBoards = true;
  await exposed.startProfileFetch();

  const items = exposed.getProfileItemsForSend();
  const ids = Array.from(items.keys()).sort();
  if (JSON.stringify(ids) !== JSON.stringify(['900000', '900001', '900002', '900003', '910000'])) {{
    throw new Error('Unexpected fetched ids (foreign/dups leaked or missing): ' + JSON.stringify(ids));
  }}
  const s1Pin = items.get('900001');
  if (JSON.stringify(s1Pin.board_path) !== JSON.stringify(['Chibi', 'Warm Up']) || s1Pin.section_name !== 'Warm Up') {{
    throw new Error('Section hierarchy should win on overlapping pin: ' + JSON.stringify(s1Pin));
  }}
  if (items.get('900003').board_path.join('/') !== 'Chibi/Dynamic Poses') {{
    throw new Error('Wrong board_path for s2 pin: ' + JSON.stringify(items.get('900003').board_path));
  }}
  // Expected: page 1 has 1 valid pin (hit expectedCount=1 & uniqueOnPage===0 on page 2 stops right away, or max 4 pages)
  if (b20Page > 5) {{
    throw new Error('Runaway pagination did not stop early! b20Page=' + b20Page);
  }}
  console.log('SECTION_OK:' + ids.length + ':b20Pages=' + b20Page);
}})().catch((e) => {{ console.error(e); process.exit(1); }});
"""
        res = subprocess.run([node_bin, "-e", harness], capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(res.returncode, 0, f"stderr:\n{res.stderr}\nstdout:\n{res.stdout}")
        self.assertIn("SECTION_OK:5:", res.stdout)

    def test_python_downloader_creates_nested_board_section_folders(self):
        base = f"http://127.0.0.1:{self.port}"
        manifest = {
            "schema_version": 3,
            "platform": "pinterest",
            "username": "nested_user",
            "posts": [
                {
                    "shortcode": "5001",
                    "id": "5001",
                    "taken_at": 1735513600,
                    "board_name": "Chibi",
                    "section_name": "Warm Up",
                    "board_path": ["Chibi", "Warm Up"],
                    "selected": True,
                    "media": [{"type": "image", "url": f"{base}/originals/poster1.jpg", "selected": True}],
                },
                {
                    "shortcode": "5002",
                    "id": "5002",
                    "taken_at": 1735513601,
                    "board_name": "UI / UX Kits",
                    "selected": True,
                    "media": [{"type": "image", "url": f"{base}/originals/unsorted.jpg", "selected": True}],
                },
            ],
        }
        mp = self.tmp_dir / "nested_manifest.json"
        mp.write_text(json.dumps(manifest), encoding="utf-8")
        out_dir = self.tmp_dir / "Pinterest" / "nested_user"

        r = subprocess.run(
            [
                sys.executable,
                str(DOWNLOADER_DIR / "pinterest_download.py"),
                str(mp),
                "--out-dir",
                str(out_dir),
                "--split-folders",
                "--save-metadata",
                "--lang",
                "en",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        self.assertEqual(r.returncode, 0, r.stderr)
        s = parse_hub_summary(r.stdout)
        self.assertEqual(s["downloaded"], 2)
        self.assertEqual(len(list((out_dir / "Chibi" / "Warm Up").glob("*.jpg"))), 1)
        self.assertEqual(len(list((out_dir / "UI _ UX Kits").glob("*.jpg"))), 1)
        md_txt = (out_dir / "pins.md").read_text(encoding="utf-8")
        self.assertIn("Chibi / Warm Up", md_txt)
        self.assertIn("./Chibi/Warm%20Up/", md_txt)


if __name__ == "__main__":
    unittest.main(verbosity=2)
