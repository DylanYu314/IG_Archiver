#!/usr/bin/env node
/**
 * Media Manifest Hub — Single-Source Build Script (Zero External Dependencies)
 *
 * Reads canonical capture cores from `src/platforms/*.core.js` + `src/shared/transport.js`
 * and produces:
 *   1. Standalone Tampermonkey userscripts: `userscript/*.user.js`
 *   2. MV3 Extension for Chromium (Edge / Chrome / Brave): `dist/extension-chromium/`
 *   3. MV3 Extension for Firefox (AMO): `dist/extension-firefox/`
 *
 * Usage:
 *   node scripts/build.mjs               # Build userscripts + both MV3 extension folders
 *   node scripts/build.mjs --userscripts # Build userscripts only
 *   node scripts/build.mjs --extension   # Build MV3 extension folders only
 *   node scripts/build.mjs --check       # Verify generated userscripts match repo (CI drift check)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXTENSION_VERSION,
  HUB_HOST_PERMISSION,
  MEDIA_CDN_HOST_PERMISSIONS,
  PLATFORMS,
} from '../src/platforms/platforms.config.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const SRC_PLATFORMS_DIR = path.join(REPO_ROOT, 'src', 'platforms');
const SRC_SHARED_TRANSPORT = path.join(REPO_ROOT, 'src', 'shared', 'transport.js');
const SRC_EXTENSION_DIR = path.join(REPO_ROOT, 'src', 'extension');
const PICKER_HTML_PATH = path.join(REPO_ROOT, 'picker', 'index.html');
const USERSCRIPT_DIR = path.join(REPO_ROOT, 'userscript');
const DIST_DIR = path.join(REPO_ROOT, 'dist');

const INJECT_MARKER = '  // __MMH_TRANSPORT_INJECT__';

function renderUserscriptHeader(meta) {
  const lines = [
    '// ==UserScript==',
    `// @name         ${meta.name}`,
    `// @namespace    ${meta.namespace}`,
    `// @version      ${meta.version}`,
    `// @description  ${meta.description}`,
  ];
  for (const m of meta.matches) {
    lines.push(`// @match        ${m}`);
  }
  lines.push(`// @downloadURL  ${meta.downloadURL}`);
  lines.push(`// @updateURL    ${meta.updateURL}`);
  lines.push(`// @run-at       ${meta.runAt}`);
  for (const g of meta.grants) {
    lines.push(`// @grant        ${g}`);
  }
  for (const c of meta.connects) {
    lines.push(`// @connect      ${c}`);
  }
  lines.push('// ==/UserScript==');
  return lines.join('\n') + '\n\n';
}

function buildPlatformScript(platformCfg, runtime, transportSrc) {
  const corePath = path.join(SRC_PLATFORMS_DIR, platformCfg.coreFile);
  const coreSrc = fs.readFileSync(corePath, 'utf8');
  if (!coreSrc.includes(INJECT_MARKER)) {
    throw new Error(`Missing injection marker '${INJECT_MARKER}' in ${corePath}`);
  }

  const guardSnippet = [
    `  const __MMH_RUNTIME__ = '${runtime}';`,
    `  const __MMH_PLATFORM__ = '${platformCfg.id}';`,
    `  if (`,
    `    typeof document !== 'undefined' &&`,
    `    typeof globalThis.${platformCfg.exposeHook} !== 'function' &&`,
    `    pageWin.${platformCfg.guardKey}`,
    `  ) {`,
    `    return;`,
    `  }`,
    `  if (typeof document !== 'undefined' && typeof globalThis.${platformCfg.exposeHook} !== 'function') {`,
    `    pageWin.${platformCfg.guardKey} = __MMH_RUNTIME__;`,
    `  }`,
    transportSrc.trimEnd(),
  ].join('\n');

  const body = coreSrc.replace(INJECT_MARKER, guardSnippet);

  if (runtime === 'userscript') {
    return renderUserscriptHeader(platformCfg.userscriptMeta) + body;
  }

  const banner = [
    `// Media Manifest Hub v${EXTENSION_VERSION} — ${platformCfg.id} capture module (MV3 MAIN world)`,
    `// Auto-generated from src/platforms/${platformCfg.coreFile} via scripts/build.mjs`,
    '',
  ].join('\n');
  return banner + body;
}

function buildManifestJson(browser) {
  const coreHostPermissions = new Set([HUB_HOST_PERMISSION, ...MEDIA_CDN_HOST_PERMISSIONS]);
  const optionalHostPermissions = new Set();

  for (const p of PLATFORMS) {
    for (const m of p.mv3Matches) coreHostPermissions.add(m);
    for (const om of p.optionalMatches || []) optionalHostPermissions.add(om);
  }

  const allCoreMatches = PLATFORMS.flatMap((p) => p.mv3Matches);

  const contentScripts = [
    {
      matches: allCoreMatches,
      js: ['content-bridge.js'],
      run_at: 'document_start',
      world: 'ISOLATED',
    },
    ...PLATFORMS.map((p) => ({
      matches: p.mv3Matches,
      js: [p.extensionMainFile],
      run_at: 'document_start',
      world: 'MAIN',
    })),
  ];

  const manifest = {
    manifest_version: 3,
    name: 'Media Manifest Hub',
    short_name: 'Manifest Hub',
    version: EXTENSION_VERSION,
    description:
      'Local-first media manifest capture bridge for your local Media Manifest Hub desktop/web workspace. 100% local, zero external servers.',
    icons: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    },
    action: {
      default_title: 'Media Manifest Hub',
      default_popup: 'popup.html',
      default_icon: {
        16: 'icons/icon-16.png',
        32: 'icons/icon-32.png',
        48: 'icons/icon-48.png',
      },
    },
    permissions: ['storage', 'scripting', 'tabs', 'downloads', 'declarativeNetRequest'],
    host_permissions: Array.from(coreHostPermissions),
    optional_host_permissions: Array.from(optionalHostPermissions),
    declarative_net_request: {
      rule_resources: [
        {
          id: 'pixiv_referer',
          enabled: true,
          path: 'rules/pixiv_referer.json',
        },
      ],
    },
    content_scripts: contentScripts,
  };

  if (browser === 'firefox') {
    manifest.background = {
      scripts: ['ext-store.js', 'background.js'],
    };
    manifest.browser_specific_settings = {
      gecko: {
        id: 'media-manifest-hub@local.open',
        strict_min_version: '128.0',
      },
    };
  } else {
    manifest.minimum_chrome_version = '111';
    manifest.background = {
      service_worker: 'background.js',
    };
  }

  return JSON.stringify(manifest, null, 2) + '\n';
}

function copyDirRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function buildUserscripts(transportSrc, checkOnly) {
  fs.mkdirSync(USERSCRIPT_DIR, { recursive: true });
  let drift = false;
  for (const p of PLATFORMS) {
    const outPath = path.join(USERSCRIPT_DIR, p.userscriptFile);
    const generated = buildPlatformScript(p, 'userscript', transportSrc);
    if (checkOnly) {
      const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
      if (current.replace(/\r\n/g, '\n') !== generated.replace(/\r\n/g, '\n')) {
        console.error(`[build --check] Drift detected in userscript/${p.userscriptFile}`);
        drift = true;
      }
    } else {
      fs.writeFileSync(outPath, generated, 'utf8');
      console.log(`[build] userscript/${p.userscriptFile} (${generated.length} bytes)`);
    }
  }
  if (checkOnly && drift) {
    process.exit(1);
  }
}

function buildExtensionPicker(outDir) {
  if (!fs.existsSync(PICKER_HTML_PATH)) {
    throw new Error(`Missing picker/index.html at ${PICKER_HTML_PATH}`);
  }
  const rawHtml = fs.readFileSync(PICKER_HTML_PATH, 'utf8');
  const scriptRe = /<script>([\s\S]*?)<\/script>/;
  const match = rawHtml.match(scriptRe);
  if (!match) {
    throw new Error('Could not locate inline <script> block in picker/index.html');
  }
  const pickerJs =
    `// Media Manifest Hub v${EXTENSION_VERSION} — Built-in Extension Picker (MV3 CSP-compliant)\n` +
    `// Auto-extracted from picker/index.html via scripts/build.mjs\n` +
    match[1].replace(/^\r?\n/, '');

  const extScriptsTag = [
    '  <script src="ext-store.js"></script>',
    '  <script src="ext-zip.js"></script>',
    '  <script src="ext-ugoira.js"></script>',
    '  <script src="ext-exporters.js"></script>',
    '  <script src="ext-downloader.js"></script>',
    '  <script src="picker.js"></script>',
  ].join('\n');

  const cspHtml = rawHtml.replace(scriptRe, extScriptsTag);
  for (const m of cspHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (m[1].trim().length > 0) {
      throw new Error('MV3 CSP violation: inline script remained in built extension picker.html');
    }
  }
  if (/\son(?:click|change|input|error|load|submit)\s*=/i.test(cspHtml)) {
    throw new Error('MV3 CSP violation: inline event handler found in built extension picker.html');
  }

  fs.writeFileSync(path.join(outDir, 'picker.js'), pickerJs, 'utf8');
  fs.writeFileSync(path.join(outDir, 'picker.html'), cspHtml, 'utf8');
}

function buildExtensions(transportSrc) {
  if (!fs.existsSync(SRC_EXTENSION_DIR)) {
    console.warn('[build] src/extension not found yet; skipping MV3 extension build.');
    return;
  }

  for (const browser of ['chromium', 'firefox']) {
    const outDir = path.join(DIST_DIR, `extension-${browser}`);
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(outDir, 'platforms'), { recursive: true });

    copyDirRecursive(SRC_EXTENSION_DIR, outDir);
    buildExtensionPicker(outDir);

    for (const p of PLATFORMS) {
      const generated = buildPlatformScript(p, 'extension', transportSrc);
      const targetFile = path.join(outDir, p.extensionMainFile);
      fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      fs.writeFileSync(targetFile, generated, 'utf8');
    }

    const manifestText = buildManifestJson(browser);
    fs.writeFileSync(path.join(outDir, 'manifest.json'), manifestText, 'utf8');
    console.log(`[build] dist/extension-${browser}/ ready (v${EXTENSION_VERSION})`);
  }
}

function main() {
  const args = new Set(process.argv.slice(2));
  const checkOnly = args.has('--check');
  const onlyUserscripts = args.has('--userscripts');
  const onlyExtension = args.has('--extension');

  const transportSrc = fs.readFileSync(SRC_SHARED_TRANSPORT, 'utf8');

  if (!onlyExtension) {
    buildUserscripts(transportSrc, checkOnly);
  }
  if (!onlyUserscripts && !checkOnly) {
    buildExtensions(transportSrc);
  }
}

main();
