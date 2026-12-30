#!/usr/bin/env bash
set -u

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OS_NAME="$(uname -s)"
MISSING_PY=0
MISSING_YTDLP=0
MISSING_FFMPEG=0

echo "=================================================="
echo "  IG Manifest Archiver - Environment Check (M1)"
echo "=================================================="
echo

# 1. Check Python
if command -v python3 >/dev/null 2>&1; then
  echo "[OK]       $(python3 --version 2>&1)"
elif command -v python >/dev/null 2>&1; then
  echo "[OK]       $(python --version 2>&1)"
else
  echo "[MISSING]  Python 3.10+ not found."
  MISSING_PY=1
fi

# 2. Check yt-dlp
if command -v yt-dlp >/dev/null 2>&1; then
  echo "[OK]       yt-dlp $(yt-dlp --version 2>&1)"
else
  echo "[OPTIONAL] yt-dlp not found (needed for 1080p Reels / embed-blocked videos)."
  MISSING_YTDLP=1
fi

# 3. Check ffmpeg
if command -v ffmpeg >/dev/null 2>&1; then
  echo "[OK]       ffmpeg found"
else
  echo "[OPTIONAL] ffmpeg not found (needed to merge 1080p DASH audio/video)."
  MISSING_FFMPEG=1
fi

echo
if [ "$MISSING_PY" -eq 1 ] || [ "$MISSING_YTDLP" -eq 1 ] || [ "$MISSING_FFMPEG" -eq 1 ]; then
  echo "--- Quick Install ---"
  if [ "$OS_NAME" = "Darwin" ]; then
    echo "  brew install python yt-dlp ffmpeg"
  else
    echo "  sudo apt update && sudo apt install -y python3 python3-pip ffmpeg"
    echo "  pip install -U yt-dlp"
  fi
  echo
fi

read -r -p "Open Visual Picker (picker/index.html) now? [Y/n] " REPLY
REPLY="${REPLY:-Y}"
if [[ "$REPLY" =~ ^[Yy]$ ]]; then
  if [ "$OS_NAME" = "Darwin" ]; then
    open "$ROOT_DIR/picker/index.html"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$ROOT_DIR/picker/index.html" >/dev/null 2>&1 &
  else
    echo "Open manually: $ROOT_DIR/picker/index.html"
  fi
fi

echo
echo "To download a manifest:"
echo "  cd \"$ROOT_DIR/downloader\" && python3 ig_download.py \"<path_to_manifest.json>\""