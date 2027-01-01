# Reproducible Build Guide (AMO & Open-Source Verification)

Media Manifest Hub uses **zero JavaScript bundlers, zero minifiers, and zero npm dependencies** to build its MV3 browser extensions and standalone userscripts. Every output file is plain, human-readable JavaScript assembled directly from `src/`.

## Environment Requirements

- **Node.js** 20+ (built-in `node:fs`, `node:path`, `node:url` only — no `npm install` required)
- **Python** 3.10+ (standard library only — used for icon generation & deterministic ZIP/XPI packaging)

## Step-by-Step Build Commands

From the repository root (or extracted `media-manifest-hub-amo-source-v*.zip`):

```bash
# 1. (Optional) Regenerate neutral PNG icons from scripts/generate_icons.py
python scripts/generate_icons.py

# 2. Build standalone userscripts AND both MV3 extension directories:
#    - userscript/*.user.js
#    - dist/extension-chromium/
#    - dist/extension-firefox/
node scripts/build.mjs

# 3. Package Chromium .zip, Firefox .xpi, AMO source .zip, and SHA256SUMS.txt
python scripts/package_release.py
```

## Verification

- Compare `dist/extension-firefox/` with the uploaded `.xpi` archive — all JavaScript files are unminified and correspond 1-to-1 with `src/platforms/*.core.js`, `src/shared/transport.js`, `src/extension/*`, and `picker/index.html` (split into CSP-compliant `picker.html` + `picker.js` without minification).
- Run the automated test suite (from full repo):

```bash
python -m unittest discover -s tests -p "test_*.py" -v
```
