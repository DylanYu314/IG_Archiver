#!/usr/bin/env python3
"""Unified entry point for Media Manifest Hub Desktop Sidecar (PyInstaller or Python).

Allows a single frozen binary (or Python script) to act as:
  1. The Local Control Hub HTTP server (`serve.py`) by default, OR
  2. Any of the 4 platform downloader engines when invoked as:
       hub_sidecar --run-downloader <instagram|x|pinterest|pixiv> <manifest> [flags...]

This guarantees zero duplication and keeps the Tauri desktop bundle small (~20-25 MB)
while preserving exact subprocess isolation, live stdout streaming, and clean stop/retry.
"""

import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

# Explicit imports ensure PyInstaller bundles all 4 downloaders + serve.py cleanly.
import ig_download  # noqa: E402
import pinterest_download  # noqa: E402
import pixiv_download  # noqa: E402
import serve  # noqa: E402
import x_download  # noqa: E402

DOWNLOADER_MODULES = {
    "instagram": ("ig_download.py", ig_download),
    "ig": ("ig_download.py", ig_download),
    "x": ("x_download.py", x_download),
    "twitter": ("x_download.py", x_download),
    "pinterest": ("pinterest_download.py", pinterest_download),
    "pin": ("pinterest_download.py", pinterest_download),
    "pixiv": ("pixiv_download.py", pixiv_download),
}


def main() -> None:
    if len(sys.argv) >= 3 and sys.argv[1] == "--run-downloader":
        plat = str(sys.argv[2]).strip().lower()
        entry = DOWNLOADER_MODULES.get(plat)
        if not entry:
            print(f"[Sidecar] Unknown downloader platform: {plat}", file=sys.stderr, flush=True)
            sys.exit(2)
        script_name, mod = entry
        sys.argv = [script_name, *sys.argv[3:]]
        mod.main()
        return

    serve.main()


if __name__ == "__main__":
    main()
