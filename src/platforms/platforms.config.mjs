// Canonical platform registry for single-source builds (Userscripts + MV3 Extensions)
export const EXTENSION_VERSION = '4.0.1';

export const HUB_HOST_PERMISSION = 'http://127.0.0.1:18765/*';

// Strict, minimal media CDN host permissions required for:
// 1. MV3 declarativeNetRequest Referer header injection on Pixiv (i.pximg.net / s.pximg.net)
// 2. CORS-free direct fetch() into File System Access API folder / single-ZIP archive (zero Save As popups)
export const MEDIA_CDN_HOST_PERMISSIONS = [
  'https://*.cdninstagram.com/*',
  'https://*.fbcdn.net/*',
  'https://pbs.twimg.com/*',
  'https://video.twimg.com/*',
  'https://*.pinimg.com/*',
  'https://i.pximg.net/*',
  'https://s.pximg.net/*',
];

export const PINTEREST_REGIONAL_ORIGINS = [
  'https://www.pinterest.co.uk/*',
  'https://www.pinterest.jp/*',
  'https://www.pinterest.ca/*',
  'https://www.pinterest.de/*',
  'https://www.pinterest.fr/*',
  'https://www.pinterest.com.au/*',
  'https://www.pinterest.es/*',
  'https://www.pinterest.it/*',
  'https://www.pinterest.kr/*',
  'https://www.pinterest.com.mx/*',
  'https://www.pinterest.at/*',
  'https://www.pinterest.ch/*',
  'https://www.pinterest.nl/*',
  'https://www.pinterest.se/*',
  'https://www.pinterest.dk/*',
  'https://www.pinterest.ie/*',
  'https://www.pinterest.nz/*',
  'https://www.pinterest.pt/*',
  'https://www.pinterest.ph/*',
  'https://www.pinterest.cl/*',
  'https://www.pinterest.co/*',
];

export const PLATFORMS = [
  {
    id: 'instagram',
    coreFile: 'ig-archiver.core.js',
    userscriptFile: 'ig-archiver.user.js',
    extensionMainFile: 'platforms/instagram.main.js',
    exposeHook: '__IG_ARCHIVER_EXPOSE__',
    guardKey: '__MMH_LOADED_INSTAGRAM__',
    mv3Matches: ['https://www.instagram.com/*'],
    optionalMatches: [],
    userscriptMeta: {
      name: 'Instagram Profile Manifest Archiver',
      namespace: 'local.ig.archiver',
      version: '2.13.1',
      description:
        'Two-card UI (Profile / Personal Saves) + direct Saved Collection API + IndexedDB + 429 protection + Local Control Hub bridge + bilingual EN/ZH (schema v2)',
      matches: ['https://www.instagram.com/*'],
      downloadURL:
        'https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/ig-archiver.user.js',
      updateURL:
        'https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/ig-archiver.user.js',
      runAt: 'document-start',
      grants: ['GM_xmlhttpRequest', 'unsafeWindow'],
      connects: ['127.0.0.1', 'localhost'],
    },
  },
  {
    id: 'x',
    coreFile: 'x-archiver.core.js',
    userscriptFile: 'x-archiver.user.js',
    extensionMainFile: 'platforms/x.main.js',
    exposeHook: '__X_ARCHIVER_EXPOSE__',
    guardKey: '__MMH_LOADED_X__',
    mv3Matches: ['https://x.com/*', 'https://twitter.com/*'],
    optionalMatches: ['https://abs.twimg.com/*'],
    userscriptMeta: {
      name: 'X / Twitter Manifest Archiver',
      namespace: 'local.x.archiver',
      version: '1.4.1',
      description:
        'Strict owner filtering + mutually-exclusive categories (Posts / Replies / Reposts / Articles) + X History Bookmarks & Likes + Photo/Video/Livestream filters + automatic full Article hydration + IndexedDB + 429 protection + Local Hub bridge (schema v3)',
      matches: ['https://x.com/*', 'https://twitter.com/*'],
      downloadURL:
        'https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/x-archiver.user.js',
      updateURL:
        'https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/x-archiver.user.js',
      runAt: 'document-start',
      grants: ['GM_xmlhttpRequest', 'unsafeWindow'],
      connects: ['127.0.0.1', 'localhost', 'abs.twimg.com'],
    },
  },
  {
    id: 'pinterest',
    coreFile: 'pinterest-archiver.core.js',
    userscriptFile: 'pinterest-archiver.user.js',
    extensionMainFile: 'platforms/pinterest.main.js',
    exposeHook: '__PIN_ARCHIVER_EXPOSE__',
    guardKey: '__MMH_LOADED_PINTEREST__',
    mv3Matches: ['https://www.pinterest.com/*', 'https://*.pinterest.com/*'],
    optionalMatches: PINTEREST_REGIONAL_ORIGINS,
    userscriptMeta: {
      name: 'Pinterest Manifest Archiver',
      namespace: 'local.pinterest.archiver',
      version: '1.2.1',
      description:
        'Two-card UI (Current Board / Profile: Unorganized + All Boards + Created) + GET/POST resource sniffing & bookmark replay + originals HD extraction + accurate ad filter + IndexedDB + 429 protection + Local Hub bridge (schema v3)',
      matches: [
        'https://www.pinterest.com/*',
        'https://*.pinterest.com/*',
        'https://www.pinterest.co.uk/*',
        'https://www.pinterest.jp/*',
        'https://www.pinterest.ca/*',
        'https://www.pinterest.de/*',
        'https://www.pinterest.fr/*',
        'https://www.pinterest.com.au/*',
      ],
      downloadURL:
        'https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pinterest-archiver.user.js',
      updateURL:
        'https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pinterest-archiver.user.js',
      runAt: 'document-start',
      grants: ['GM_xmlhttpRequest', 'unsafeWindow'],
      connects: ['127.0.0.1', 'localhost'],
    },
  },
  {
    id: 'pixiv',
    coreFile: 'pixiv-archiver.core.js',
    userscriptFile: 'pixiv-archiver.user.js',
    extensionMainFile: 'platforms/pixiv.main.js',
    exposeHook: '__PIXIV_ARCHIVER_EXPOSE__',
    guardKey: '__MMH_LOADED_PIXIV__',
    mv3Matches: ['https://www.pixiv.net/*'],
    optionalMatches: [],
    userscriptMeta: {
      name: 'Pixiv Manifest Archiver',
      namespace: 'local.pixiv.archiver',
      version: '1.0.1',
      description:
        'Two-card UI (Artist Works / Bookmarks) + Illust/Manga/Ugoira/Novel/Collections + Public/Private & Bookmark Tags + Deleted/Masked work tracking + Incremental mode + IndexedDB + 429 protection + Local Hub bridge (schema v3)',
      matches: ['https://www.pixiv.net/*'],
      downloadURL:
        'https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pixiv-archiver.user.js',
      updateURL:
        'https://raw.githubusercontent.com/DylanYu314/IG_Archiver/main/userscript/pixiv-archiver.user.js',
      runAt: 'document-start',
      grants: ['GM_xmlhttpRequest', 'unsafeWindow'],
      connects: ['127.0.0.1', 'localhost'],
    },
  },
];
