#!/usr/bin/env python3
"""Build the standalone Python Hub sidecar binary for Tauri desktop packaging.

Packages `downloader/hub_sidecar.py` (which bundles `serve.py` + all 4 downloaders
+ `picker/index.html` + `userscript/*.user.js`) into a single executable placed at:
  `desktop/src-tauri/binaries/media-manifest-hub-sidecar-<target-triple>[.exe]`

Requires: Python 3.10+ and PyInstaller (`pip install pyinstaller`).
"""

import argparse
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DOWNLOADER_DIR = REPO_ROOT / "downloader"
DESKTOP_DIR = REPO_ROOT / "desktop"
BINARIES_DIR = DESKTOP_DIR / "src-tauri" / "binaries"
BUILD_WORK_DIR = DESKTOP_DIR / "sidecar-build"


def detect_target_triple() -> str:
    """Detect Rust/Tauri target triple for current host (or via `rustc -vV`)."""
    rustc = shutil.which("rustc")
    if rustc:
        try:
            out = subprocess.check_output([rustc, "-vV"], text=True)
            for line in out.splitlines():
                if line.startswith("host:"):
                    return line.split(":", 1)[1].strip()
        except Exception:
            pass

    sys_name = platform.system().lower()
    machine = platform.machine().lower()
    arch = "aarch64" if machine in ("arm64", "aarch64") else "x86_64"
    if sys_name.startswith("win"):
        return f"{arch}-pc-windows-msvc"
    if sys_name == "darwin":
        return f"{arch}-apple-darwin"
    return f"{arch}-unknown-linux-gnu"


def build_sidecar(target_triple: str) -> Path:
    if shutil.which("pyinstaller") is None:
        try:
            subprocess.check_call([sys.executable, "-m", "PyInstaller", "--version"], stdout=subprocess.DEVNULL)
            pyi_cmd = [sys.executable, "-m", "PyInstaller"]
        except Exception:
            raise RuntimeError(
                "PyInstaller is not installed. Run `pip install pyinstaller` first."
            )
    else:
        pyi_cmd = ["pyinstaller"]

    sep = ";" if os.name == "nt" else ":"
    exe_ext = ".exe" if "windows" in target_triple else ""
    out_name = f"media-manifest-hub-sidecar-{target_triple}"

    BINARIES_DIR.mkdir(parents=True, exist_ok=True)
    BUILD_WORK_DIR.mkdir(parents=True, exist_ok=True)

    cmd = [
        *pyi_cmd,
        "--noconfirm",
        "--clean",
        "--onefile",
        "--name",
        out_name,
        "--distpath",
        str(BINARIES_DIR),
        "--workpath",
        str(BUILD_WORK_DIR / "work"),
        "--specpath",
        str(BUILD_WORK_DIR / "spec"),
        "--paths",
        str(DOWNLOADER_DIR),
        "--add-data",
        f"{REPO_ROOT / 'picker' / 'index.html'}{sep}picker",
        "--add-data",
        f"{REPO_ROOT / 'userscript'}{sep}userscript",
        str(DOWNLOADER_DIR / "hub_sidecar.py"),
    ]
    print("[sidecar] Running:", " ".join(cmd), flush=True)
    subprocess.check_call(cmd, cwd=str(REPO_ROOT))

    artifact = BINARIES_DIR / f"{out_name}{exe_ext}"
    if not artifact.is_file():
        raise FileNotFoundError(f"Expected sidecar binary not found: {artifact}")
    size_mb = artifact.stat().st_size / (1024 * 1024)
    print(f"[sidecar] Built {artifact} ({size_mb:.1f} MB)", flush=True)
    return artifact


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Tauri Python Hub sidecar")
    parser.add_argument("--target", default="", help="Override Rust target triple")
    args = parser.parse_args()
    triple = args.target.strip() or detect_target_triple()
    build_sidecar(triple)


if __name__ == "__main__":
    main()
