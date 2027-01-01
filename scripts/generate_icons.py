#!/usr/bin/env python3
"""Zero-dependency neutral icon generator for Media Manifest Hub.

Generates crisp anti-aliased RGBA PNG icons (16, 32, 48, 128, 256) plus
Windows .ico and vector .svg without external packages (Python stdlib only).
Brand-neutral geometric archive-manifest motif (zero platform trademarks).
"""

import math
import struct
import zlib
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
EXT_ICONS_DIR = REPO_ROOT / "src" / "extension" / "icons"
TAURI_ICONS_DIR = REPO_ROOT / "desktop" / "src-tauri" / "icons"


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def encode_png(width: int, height: int, rgba_rows: list[bytes]) -> bytes:
    raw = b"".join(b"\x00" + row for row in rgba_rows)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(raw, level=9))
        + _png_chunk(b"IEND", b"")
    )


def _clamp01(v: float) -> float:
    return 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _blend(bg: tuple[float, float, float, float], fg: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    fa = fg[3]
    ba = bg[3]
    out_a = fa + ba * (1.0 - fa)
    if out_a <= 1e-6:
        return (0.0, 0.0, 0.0, 0.0)
    r = (fg[0] * fa + bg[0] * ba * (1.0 - fa)) / out_a
    g = (fg[1] * fa + bg[1] * ba * (1.0 - fa)) / out_a
    b = (fg[2] * fa + bg[2] * ba * (1.0 - fa)) / out_a
    return (r, g, b, out_a)


def _sdf_rounded_box(px: float, py: float, cx: float, cy: float, hx: float, hy: float, r: float) -> float:
    qx = abs(px - cx) - (hx - r)
    qy = abs(py - cy) - (hy - r)
    outside = math.hypot(max(qx, 0.0), max(qy, 0.0))
    inside = min(max(qx, qy), 0.0)
    return outside + inside - r


def _sample_pixel(nx: float, ny: float, aa: float) -> tuple[float, float, float, float]:
    # Rounded square badge background
    d_bg = _sdf_rounded_box(nx, ny, 0.5, 0.5, 0.46, 0.46, 0.14)
    a_bg = _clamp01(0.5 - d_bg / aa)
    if a_bg <= 0.0:
        return (0.0, 0.0, 0.0, 0.0)

    # Smooth indigo-slate gradient
    grad_t = _clamp01(0.35 * nx + 0.65 * ny)
    col = (
        _lerp(18.0, 32.0, grad_t),
        _lerp(28.0, 48.0, grad_t),
        _lerp(56.0, 92.0, grad_t),
        a_bg,
    )

    # Subtle outer rim highlight
    d_rim = abs(d_bg + 0.015) - 0.012
    a_rim = _clamp01(0.5 - d_rim / aa) * a_bg * 0.35
    if a_rim > 0.0:
        col = _blend(col, (125.0, 211.0, 252.0, a_rim))

    # Back manifest card (indigo-violet)
    d_back = _sdf_rounded_box(nx, ny, 0.54, 0.42, 0.25, 0.21, 0.05)
    a_back = _clamp01(0.5 - d_back / aa) * a_bg
    if a_back > 0.0:
        col = _blend(col, (99.0, 102.0, 241.0, a_back * 0.85))

    # Front manifest card (cyan-blue)
    d_front = _sdf_rounded_box(nx, ny, 0.46, 0.50, 0.25, 0.22, 0.05)
    a_front = _clamp01(0.5 - d_front / aa) * a_bg
    if a_front > 0.0:
        ft = _clamp01((ny - 0.28) / 0.44)
        fc = (_lerp(56.0, 14.0, ft), _lerp(189.0, 165.0, ft), _lerp(248.0, 233.0, ft), a_front)
        col = _blend(col, fc)

    # Three clean manifest lines inside front card (white)
    for idx, (ly, hw) in enumerate(((0.40, 0.14), (0.49, 0.14), (0.58, 0.09))):
        cx = 0.46 if idx < 2 else 0.41
        d_line = _sdf_rounded_box(nx, ny, cx, ly, hw, 0.024, 0.02)
        a_line = _clamp01(0.5 - d_line / aa) * a_front
        if a_line > 0.0:
            col = _blend(col, (248.0, 250.0, 252.0, a_line * 0.95))

    # Bottom-right archive badge circle + down arrow (emerald-mint)
    dist_c = math.hypot(nx - 0.67, ny - 0.67) - 0.155
    a_c = _clamp01(0.5 - dist_c / aa) * a_bg
    if a_c > 0.0:
        col = _blend(col, (16.0, 185.0, 129.0, a_c))
        # Down arrow stem
        d_stem = _sdf_rounded_box(nx, ny, 0.67, 0.645, 0.024, 0.065, 0.015)
        a_stem = _clamp01(0.5 - d_stem / aa) * a_c
        # Down arrow head (chevron)
        ax = abs(nx - 0.67)
        ay = ny - 0.675
        d_head = max(ax + ay - 0.075, -ay - 0.01)
        a_head = _clamp01(0.5 - d_head / aa) * a_c
        a_arr = max(a_stem, a_head)
        if a_arr > 0.0:
            col = _blend(col, (255.0, 255.0, 255.0, a_arr))

    return col


def render_icon(size: int) -> bytes:
    aa = 1.35 / size
    rows: list[bytes] = []
    for y in range(size):
        row = bytearray(size * 4)
        ny = (y + 0.5) / size
        for x in range(size):
            nx = (x + 0.5) / size
            r, g, b, a = _sample_pixel(nx, ny, aa)
            off = x * 4
            row[off] = int(_clamp01(r / 255.0) * 255 + 0.5)
            row[off + 1] = int(_clamp01(g / 255.0) * 255 + 0.5)
            row[off + 2] = int(_clamp01(b / 255.0) * 255 + 0.5)
            row[off + 3] = int(_clamp01(a) * 255 + 0.5)
        rows.append(bytes(row))
    return encode_png(size, size, rows)


def encode_ico(png_entries: list[tuple[int, bytes]]) -> bytes:
    header = struct.pack("<HHH", 0, 1, len(png_entries))
    offset = 6 + 16 * len(png_entries)
    dirs = bytearray()
    body = bytearray()
    for sz, png_bytes in png_entries:
        dim = 0 if sz >= 256 else sz
        dirs.extend(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png_bytes), offset))
        body.extend(png_bytes)
        offset += len(png_bytes)
    return header + bytes(dirs) + bytes(body)


SVG_SOURCE = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#121c38"/>
      <stop offset="100%" stop-color="#20305c"/>
    </linearGradient>
    <linearGradient id="card" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#0ea5e9"/>
    </linearGradient>
  </defs>
  <rect x="5" y="5" width="118" height="118" rx="18" fill="url(#bg)" stroke="#7dd3fc" stroke-opacity="0.35" stroke-width="2"/>
  <rect x="37" y="27" width="64" height="54" rx="7" fill="#6366f1" fill-opacity="0.85"/>
  <rect x="27" y="36" width="64" height="56" rx="7" fill="url(#card)"/>
  <rect x="41" y="48" width="36" height="6" rx="3" fill="#f8fafc" fill-opacity="0.95"/>
  <rect x="41" y="60" width="36" height="6" rx="3" fill="#f8fafc" fill-opacity="0.95"/>
  <rect x="41" y="72" width="23" height="6" rx="3" fill="#f8fafc" fill-opacity="0.95"/>
  <circle cx="86" cy="86" r="20" fill="#10b981"/>
  <rect x="83" y="75" width="6" height="14" rx="3" fill="#ffffff"/>
  <path d="M76 86 L86 96 L96 86 Z" fill="#ffffff"/>
</svg>
"""


def main() -> None:
    EXT_ICONS_DIR.mkdir(parents=True, exist_ok=True)
    TAURI_ICONS_DIR.mkdir(parents=True, exist_ok=True)

    (EXT_ICONS_DIR / "icon.svg").write_text(SVG_SOURCE, encoding="utf-8")

    rendered: dict[int, bytes] = {}
    for sz in (16, 32, 48, 128, 256):
        rendered[sz] = render_icon(sz)

    for sz in (16, 32, 48, 128):
        (EXT_ICONS_DIR / f"icon-{sz}.png").write_bytes(rendered[sz])

    # Tauri standard icon filenames
    (TAURI_ICONS_DIR / "32x32.png").write_bytes(rendered[32])
    (TAURI_ICONS_DIR / "128x128.png").write_bytes(rendered[128])
    (TAURI_ICONS_DIR / "128x128@2x.png").write_bytes(rendered[256])
    (TAURI_ICONS_DIR / "icon.png").write_bytes(rendered[256])
    (TAURI_ICONS_DIR / "icon.ico").write_bytes(
        encode_ico([(16, rendered[16]), (32, rendered[32]), (48, rendered[48]), (256, rendered[256])])
    )
    print(f"[icons] Generated extension icons -> {EXT_ICONS_DIR}")
    print(f"[icons] Generated Tauri icons -> {TAURI_ICONS_DIR}")


if __name__ == "__main__":
    main()
