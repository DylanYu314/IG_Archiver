#!/usr/bin/env bash
set -u

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OS_NAME="$(uname -s)"
MISSING_PY=0
MISSING_YTDLP=0
MISSING_FFMPEG=0

echo "=================================================="
echo "  Media Manifest Archiver - Environment Check (v3.1)"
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

echo "=================================================="
echo "  [1] Start Local Control Hub (Recommended - v3.1)"
echo "  [2] Open Offline Picker (picker/index.html)"
echo "  [0] Exit"
echo "=================================================="
read -r -p "Choose an option [1]: " CHOICE
CHOICE="${CHOICE:-1}"

if [ "$CHOICE" = "1" ]; then
  if [ "$MISSING_PY" -eq 1 ]; then
    echo "[ERROR] Python 3 is required to run Local Control Hub."
    exit 1
  fi
  PY_BIN="$(command -v python3 || command -v python)"
  exec "$PY_BIN" "$ROOT_DIR/downloader/serve.py"
elif [ "$CHOICE" = "2" ]; then
  if [ "$OS_NAME" = "Darwin" ]; then
    open "$ROOT_DIR/picker/index.html"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$ROOT_DIR/picker/index.html" >/dev/null 2>&1 &
  else
    echo "Open manually: $ROOT_DIR/picker/index.html"
  fi
fi