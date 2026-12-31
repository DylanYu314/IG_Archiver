#!/usr/bin/env python3
"""Local Control Hub server (M2) for IG Manifest Archiver.

Zero external dependencies (Python 3.10+ stdlib only).
Listens strictly on 127.0.0.1 to bridge the browser userscript, visual Picker, and ig_download.py.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

DOWNLOADER_DIR = Path(__file__).resolve().parent
REPO_ROOT = DOWNLOADER_DIR.parent
PICKER_HTML = REPO_ROOT / "picker" / "index.html"
DOWNLOADER_PY = DOWNLOADER_DIR / "ig_download.py"

MANIFESTS: dict[str, dict] = {}
LATEST_MANIFEST_ID: str | None = None
JOBS: dict[str, dict] = {}
STATE_LOCK = threading.Lock()


def sanitize_username(name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (name or "").strip())
    return cleaned.strip(".") or "instagram_user"


def check_env() -> dict:
    return {
        "python": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "ytdlp": shutil.which("yt-dlp") is not None,
        "ffmpeg": shutil.which("ffmpeg") is not None,
    }


def open_local_folder(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    if sys.platform.startswith("win"):
        os.startfile(str(path))  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(path)])
    else:
        subprocess.Popen(["xdg-open", str(path)])


def run_download_job(job_id: str, cmd: list[str]) -> None:
    job = JOBS[job_id]
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"

    try:
        proc = subprocess.Popen(
            cmd,
            cwd=str(DOWNLOADER_DIR),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env=env,
        )
        with STATE_LOCK:
            job["proc"] = proc

        assert proc.stdout is not None
        for line in proc.stdout:
            with STATE_LOCK:
                job["lines"].append(line.rstrip("\r\n"))

        rc = proc.wait()
        with STATE_LOCK:
            if job["status"] != "stopped":
                job["status"] = "done" if rc == 0 else "error"
            job["exit_code"] = rc
            job["proc"] = None
    except Exception as exc:
        with STATE_LOCK:
            job["lines"].append(f"[Hub Error] {exc}")
            job["status"] = "error"
            job["exit_code"] = -1
            job["proc"] = None


def build_handler(port: int):
    local_origins = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
    capture_origins = local_origins | {"https://www.instagram.com"}

    class HubHandler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            # Keep terminal output concise
            pass

        def _origin(self) -> str:
            return (self.headers.get("Origin") or "").strip()

        def _send_cors(self, allowed_origin: str):
            if allowed_origin:
                self.send_header("Access-Control-Allow-Origin", allowed_origin)
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")

        def _send_json(self, code: int, payload: dict, allow_capture: bool = False):
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            origin = self._origin()
            allowed = (
                origin
                if origin in (capture_origins if allow_capture else local_origins)
                else ""
            )
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self._send_cors(allowed)
            self.end_headers()
            self.wfile.write(raw)

        def _read_json_body(self) -> dict | None:
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                return None
            if length <= 0 or length > 50 * 1024 * 1024:
                return None
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
                return data if isinstance(data, dict) else None
            except Exception:
                return None

        def do_OPTIONS(self):
            origin = self._origin()
            if origin and origin not in capture_origins:
                self.send_response(403)
                self.end_headers()
                return
            self.send_response(204)
            self._send_cors(origin)
            self.end_headers()

        def do_GET(self):
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)

            if path in ("/", "/index.html"):
                if not PICKER_HTML.exists():
                    self._send_json(
                        404, {"ok": False, "error": "picker/index.html not found"}
                    )
                    return
                body = PICKER_HTML.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if path == "/api/health":
                with STATE_LOCK:
                    latest = LATEST_MANIFEST_ID
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "hub_version": "2.5",
                        "env": check_env(),
                        "latest_manifest_id": latest,
                    },
                    allow_capture=True,
                )
                return

            if path in ("/api/manifest", "/api/manifest/latest"):
                req_id = (qs.get("id") or [None])[0]
                with STATE_LOCK:
                    target_id = req_id if req_id else LATEST_MANIFEST_ID
                    manifest = MANIFESTS.get(target_id) if target_id else None
                if not manifest:
                    self._send_json(404, {"ok": False, "error": "No manifest found"})
                    return
                self._send_json(
                    200, {"ok": True, "id": target_id, "manifest": manifest}
                )
                return

            if path.startswith("/api/job/"):
                job_id = path.split("/api/job/", 1)[1].strip("/")
                try:
                    offset = max(0, int((qs.get("offset") or ["0"])[0]))
                except ValueError:
                    offset = 0
                with STATE_LOCK:
                    job = JOBS.get(job_id)
                    if not job:
                        self._send_json(404, {"ok": False, "error": "Job not found"})
                        return
                    new_lines = job["lines"][offset:]
                    resp = {
                        "ok": True,
                        "status": job["status"],
                        "exit_code": job["exit_code"],
                        "lines": new_lines,
                        "next_offset": offset + len(new_lines),
                    }
                self._send_json(200, resp)
                return

            self._send_json(404, {"ok": False, "error": "Not found"})

        def do_POST(self):
            global LATEST_MANIFEST_ID
            parsed = urlparse(self.path)
            path = parsed.path
            origin = self._origin()

            # 1. Userscript pushes manifest to local Hub
            if path == "/api/manifest":
                if origin and origin not in capture_origins:
                    self._send_json(403, {"ok": False, "error": "Forbidden origin"})
                    return
                data = self._read_json_body()
                if not data or not isinstance(data.get("posts"), list):
                    self._send_json(
                        400,
                        {
                            "ok": False,
                            "error": "Invalid manifest (missing posts array)",
                        },
                        allow_capture=True,
                    )
                    return
                mid = uuid.uuid4().hex[:12]
                with STATE_LOCK:
                    MANIFESTS[mid] = data
                    LATEST_MANIFEST_ID = mid
                    # Keep memory bounded to last 10 manifests
                    if len(MANIFESTS) > 10:
                        oldest = next(iter(MANIFESTS))
                        if oldest != mid:
                            MANIFESTS.pop(oldest, None)
                hub_url = f"http://127.0.0.1:{port}/?id={mid}"
                print(
                    f"[Hub] Received manifest @{data.get('username', '?')} ({len(data['posts'])} posts) -> {hub_url}"
                )
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "id": mid,
                        "username": data.get("username", ""),
                        "post_count": len(data["posts"]),
                        "hub_url": hub_url,
                    },
                    allow_capture=True,
                )
                return

            # All other POST routes are strictly same-origin local Hub UI only
            if origin and origin not in local_origins:
                self._send_json(
                    403, {"ok": False, "error": "Local Hub origin required"}
                )
                return

            if path == "/api/download":
                body = self._read_json_body()
                if not body or not isinstance(body.get("manifest"), dict):
                    self._send_json(
                        400, {"ok": False, "error": "Missing manifest payload"}
                    )
                    return
                manifest = body["manifest"]
                opts = body.get("options") or {}
                username = sanitize_username(
                    str(manifest.get("username") or "instagram_user")
                )

                # Save manifest in downloader/ so ytdlp_archive.txt aligns with CLI runs
                manifest_file = DOWNLOADER_DIR / f"{username}_hub_manifest.json"
                manifest_file.write_text(
                    json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
                )

                cmd = [sys.executable, str(DOWNLOADER_PY), str(manifest_file)]
                only = opts.get("only", "all")
                if only in ("all", "direct", "reels"):
                    cmd.extend(["--only", only])
                if opts.get("dry_run"):
                    cmd.append("--dry-run")
                if opts.get("split_folders"):
                    cmd.append("--split-folders")
                if opts.get("prefer_ytdlp_video"):
                    cmd.append("--prefer-ytdlp-video")
                if opts.get("compat_jpg"):
                    cmd.append("--compat-jpg")
                if opts.get("save_captions"):
                    cmd.append("--save-captions")

                try:
                    workers = max(1, min(16, int(opts.get("workers", 6))))
                    cmd.extend(["--workers", str(workers)])
                except (TypeError, ValueError):
                    pass

                try:
                    reel_batch = max(0, int(opts.get("reel_batch", 0)))
                    if reel_batch > 0:
                        cmd.extend(["--reel-batch", str(reel_batch)])
                except (TypeError, ValueError):
                    pass

                cookies = str(opts.get("cookies_from_browser") or "").strip().lower()
                if cookies in ("chrome", "edge", "firefox", "brave", "safari", "opera"):
                    cmd.extend(["--cookies-from-browser", cookies])

                lang = str(opts.get("lang") or "").strip().lower()
                if lang in ("zh", "en"):
                    cmd.extend(["--lang", lang])

                job_id = uuid.uuid4().hex[:12]
                with STATE_LOCK:
                    JOBS[job_id] = {
                        "status": "running",
                        "exit_code": None,
                        "lines": [
                            f"$ python ig_download.py {manifest_file.name} "
                            + " ".join(cmd[3:])
                        ],
                        "proc": None,
                        "username": username,
                    }

                t = threading.Thread(
                    target=run_download_job, args=(job_id, cmd), daemon=True
                )
                t.start()
                self._send_json(
                    200, {"ok": True, "job_id": job_id, "username": username}
                )
                return

            if path.startswith("/api/job/") and path.endswith("/stop"):
                job_id = path[len("/api/job/") : -len("/stop")].strip("/")
                with STATE_LOCK:
                    job = JOBS.get(job_id)
                    if not job:
                        self._send_json(404, {"ok": False, "error": "Job not found"})
                        return
                    proc = job.get("proc")
                    job["status"] = "stopped"
                    job["lines"].append("[Hub] Stopping process...")
                if proc is not None:
                    try:
                        proc.terminate()
                    except Exception:
                        pass
                self._send_json(200, {"ok": True})
                return

            if path == "/api/open-folder":
                body = self._read_json_body() or {}
                username = sanitize_username(str(body.get("username") or ""))
                target = (DOWNLOADER_DIR / username).resolve()
                if not target.is_relative_to(DOWNLOADER_DIR.resolve()):
                    self._send_json(403, {"ok": False, "error": "Invalid path"})
                    return
                try:
                    open_local_folder(target)
                    self._send_json(200, {"ok": True, "path": str(target)})
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            self._send_json(404, {"ok": False, "error": "Not found"})

    return HubHandler


def main():
    parser = argparse.ArgumentParser(
        description="Local Control Hub for IG Manifest Archiver"
    )
    parser.add_argument(
        "--port", type=int, default=18765, help="Local port (default: 18765)"
    )
    parser.add_argument(
        "--no-open", action="store_true", help="Do not auto-open browser on startup"
    )
    args = parser.parse_args()

    url = f"http://127.0.0.1:{args.port}/"
    server = ThreadingHTTPServer(("127.0.0.1", args.port), build_handler(args.port))
    print("=" * 54)
    print(f"  IG Manifest Archiver — Local Control Hub (M2)")
    print(f"  URL: {url}")
    print("  Press Ctrl+C to stop.")
    print("=" * 54)

    if not args.no_open:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[Hub] Shutting down...")
        server.server_close()


if __name__ == "__main__":
    main()
