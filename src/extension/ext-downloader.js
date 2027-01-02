/**
 * Media Manifest Hub — Popup-Free Pure Browser Download Engine (MV3 Extension)
 *
 * NEVER loops `chrome.downloads.download()` per file (which causes endless "Save As"
 * popup storms whenever a user has Chrome's "Ask where to save each file" enabled!).
 *
 * Instead uses two clean, zero-popup-storm strategies:
 *   1. Direct Folder Mode (default on Chrome/Edge/Brave via File System Access API):
 *      - User picks ONE folder once -> writes all media, subfolders & offline MD/HTML
 *        directly to disk with TRUE disk-truth deduplication and instant AbortController stop.
 *   2. Single-ZIP Archive Mode (default on Firefox, also available on Chromium):
 *      - Fetches selected media & builds offline MD/HTML docs into ONE `.zip` archive
 *        preserving exact subfolder hierarchy -> triggers AT MOST ONE browser download.
 */
(function (root) {
  'use strict';

  const extApi = typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;

  const PLATFORM_FOLDERS = {
    instagram: 'IG',
    x: 'X',
    pinterest: 'Pinterest',
    pixiv: 'Pixiv',
  };

  function getExporters() {
    return root.MMHExtExporters || null;
  }

  function getStore() {
    return root.MMHExtStore || null;
  }

  function getZip() {
    return root.MMHExtZip || null;
  }

  function getUgoira() {
    return root.MMHExtUgoira || null;
  }

  function supportsDirectoryPicker() {
    return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
  }

  function sanitizeSeg(raw, fallback = 'archive', maxLen = 72) {
    const exp = getExporters();
    if (exp) return exp.sanitizeSegment(raw, fallback, maxLen);
    let s = String(raw || '')
      .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
      .replace(/[<>:"/\\|?*\x00-\x1f\x7f~]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '')
      .slice(0, maxLen)
      .trim()
      .replace(/^\.+|\.+$/g, '')
      .trim();
    if (!s || s === '.' || s === '..') return fallback;
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(s)) s = `_${s}`;
    return s;
  }

  function formatStamp(ts) {
    const exp = getExporters();
    return exp ? exp.formatUtcStamp(ts) : 'no_date';
  }

  function formatDate(ts) {
    const exp = getExporters();
    return exp ? exp.formatUtcDate(ts) : 'no_date';
  }

  function guessExtFromUrl(urlStr, fallback = '.jpg') {
    try {
      const p = new URL(urlStr).pathname;
      const m = p.match(/\.([A-Za-z0-9]{2,5})$/);
      if (m) {
        const ext = '.' + m[1].toLowerCase();
        if (['.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.mov', '.webm', '.zip'].includes(ext)) {
          return ext === '.jpeg' ? '.jpg' : ext;
        }
      }
      const fmt = new URL(urlStr).searchParams.get('format');
      if (fmt && /^[a-z0-9]{2,5}$/i.test(fmt)) return '.' + fmt.toLowerCase();
    } catch (_) {}
    return fallback;
  }

  function applyXImageSize(urlStr, size) {
    try {
      const u = new URL(urlStr);
      if (u.hostname.endsWith('twimg.com') && (u.searchParams.has('name') || u.pathname.includes('/media/'))) {
        u.searchParams.set('name', size || 'orig');
        return u.toString();
      }
    } catch (_) {}
    return urlStr;
  }

  function pickXVideoUrl(m, quality) {
    const variants = Array.isArray(m?.variants) ? m.variants : [];
    const mp4s = variants
      .filter((v) => v && v.url && (!v.content_type || String(v.content_type).includes('mp4')))
      .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    if (mp4s.length === 0) return m?.url || '';
    if (quality === '480p') {
      return (mp4s.find((v) => (Number(v.bitrate) || 0) <= 950000) || mp4s[mp4s.length - 1]).url;
    }
    if (quality === '720p') {
      return (mp4s.find((v) => (Number(v.bitrate) || 0) <= 2500000) || mp4s[mp4s.length - 1]).url;
    }
    return mp4s[0].url;
  }

  function buildPinterestFallbacks(urlStr, thumbUrl, variants) {
    const out = [];
    const pushUniq = (u) => {
      const s = String(u || '').trim();
      if (s && s !== urlStr && !out.includes(s)) out.push(s);
    };
    if (typeof urlStr === 'string' && /\/originals\//i.test(urlStr)) {
      const m = urlStr.match(/^(.*)\.(jpg|jpeg|png|webp)(\?.*)?$/i);
      if (m) {
        for (const ext of ['png', 'jpg', 'webp']) {
          pushUniq(`${m[1]}.${ext}${m[3] || ''}`);
        }
      }
    }
    if (Array.isArray(variants)) {
      for (const v of variants) {
        if (v && typeof v === 'object' && v.url) pushUniq(v.url);
      }
    }
    if (thumbUrl) pushUniq(thumbUrl);
    return out;
  }

  function resolveSubdir(platform, post, media, opts, manifest = null) {
    if (platform === 'instagram') {
      if (!opts.split_folders) return '';
      const srcs = Array.isArray(post.sources) ? post.sources : [];
      if (srcs.includes('saved')) {
        const col = sanitizeSeg(post.collection_name || 'all_posts', 'all_posts', 48);
        return `saved/${col}`;
      }
      if (srcs.includes('story')) return 'stories';
      if (srcs.includes('reel')) return 'reels';
      if (srcs.includes('tagged')) return 'tagged';
      return 'posts';
    }
    if (platform === 'x') {
      const exp = getExporters();
      const isArt = exp && typeof exp.isXArticlePost === 'function'
        ? exp.isXArticlePost(post)
        : String(post.category || post.product_type || '').toLowerCase() === 'article';
      if (isArt) {
        const dirName = exp && typeof exp.resolveXArticleDirName === 'function'
          ? exp.resolveXArticleDirName(post)
          : `${formatDate(post.taken_at)}_${String(post.shortcode || post.id || '')}`;
        return `articles/${dirName}/assets`;
      }
      if (!opts.split_folders) return '';
      if (media && media.from_quote) return 'quotes';
      const srcs = Array.isArray(post.sources) ? post.sources : [];
      if ((srcs.includes('like') || srcs.includes('likes')) && !srcs.includes('bookmark')) return 'likes';
      if (srcs.includes('bookmark')) {
        const col = post.collection_name || post.folder_name || '';
        return col && col !== 'all_bookmarks' ? `bookmarks/${sanitizeSeg(col, 'all_bookmarks', 48)}` : 'bookmarks';
      }
      const cat = String(post.category || 'post');
      if (cat === 'reply') return 'replies';
      if (cat === 'repost') return 'reposts';
      return 'posts';
    }
    if (platform === 'pinterest') {
      if (!opts.split_folders) return '';
      if (Array.isArray(post.board_path) && post.board_path.length > 0) {
        const segs = post.board_path.map((s) => sanitizeSeg(s, 'unsorted', 56)).filter(Boolean);
        if (segs.length > 0) return segs.join('/');
      }
      const bName = post.board_name || post.collection_name || '';
      const sName = post.section_name || '';
      if (bName && sName) {
        return `${sanitizeSeg(bName, 'unsorted', 56)}/${sanitizeSeg(sName, 'section', 56)}`;
      }
      return sanitizeSeg(bName || 'unsorted', 'unsorted', 56);
    }
    if (platform === 'pixiv') {
      const cat = String(post.category || post.product_type || post.work_kind || 'illust').toLowerCase();
      const exp = getExporters();
      if (cat === 'novel') {
        const dirName = exp && typeof exp.resolvePixivNovelDirName === 'function'
          ? exp.resolvePixivNovelDirName(post, manifest)
          : `${formatDate(post.taken_at)}_${String(post.shortcode || post.id || '').replace(/^novel_/, '')}`;
        return opts.split_folders ? `novels/${dirName}/assets` : `${dirName}/assets`;
      }
      const mangaSub =
        cat === 'manga'
          ? (exp && typeof exp.resolvePixivMangaDirName === 'function'
              ? exp.resolvePixivMangaDirName(post, manifest)
              : `${formatDate(post.taken_at)}_${String(post.shortcode || post.id || '')}`)
          : '';
      if (!opts.split_folders) return mangaSub;
      const kindDir =
        cat === 'manga' ? `manga/${mangaSub}` : cat === 'ugoira' || (media && media.type === 'ugoira') ? 'ugoira' : 'illustrations';
      const prefix = post.bookmark_private || post.is_private ? 'private/' : '';
      if (opts.group_by_tag && Array.isArray(post.bookmark_tags) && post.bookmark_tags.length > 0) {
        const baseTagged = `${prefix}tagged/${sanitizeSeg(post.bookmark_tags[0], 'untagged', 40)}`;
        return cat === 'manga' ? `${baseTagged}/${mangaSub}` : baseTagged;
      }
      return `${prefix}${kindDir}`;
    }
    return '';
  }

  /**
   * Pure planner: computes exact download tasks, relative file paths, skips,
   * and companion-only items (yt-dlp / ffmpeg).
   */
  function planDownloadTasks(manifest, opts = {}, downloadedIds = new Set(), onlyCodes = null, deferLedgerToDiskCheck = false) {
    const store = getStore();
    const platform = store ? store.normalizePlatform(manifest?.platform) : String(manifest?.platform || 'instagram');
    const platFolder = PLATFORM_FOLDERS[platform] || 'IG';
    const username = sanitizeSeg(manifest?.username || `${platform}_user`, `${platform}_user`, 60);
    const rootPrefix = `${platFolder}/${username}`;
    const force = !!opts.force;
    const onlySet = Array.isArray(onlyCodes) && onlyCodes.length > 0 ? new Set(onlyCodes.map(String)) : null;

    const mediaTasks = [];
    const companionOnly = [];
    const fileMap = new Map();
    let skipped = 0;

    for (const post of Array.isArray(manifest?.posts) ? manifest.posts : []) {
      if (post.selected === false) continue;
      const postId = String(post.shortcode || post.id || '');
      if (!postId) continue;
      if (onlySet && !onlySet.has(postId)) continue;
      if (platform === 'pixiv' && post.is_masked) continue;

      const isLedgerPost = !force && downloadedIds instanceof Set && downloadedIds.has(postId);
      if (isLedgerPost && !deferLedgerToDiskCheck) {
        skipped += 1;
        continue;
      }

      const mediaList = Array.isArray(post.media) ? post.media : [];
      const multi = mediaList.length > 1;
      const stamp = formatStamp(post.taken_at);
      const dateStr = formatDate(post.taken_at);

      for (let i = 0; i < mediaList.length; i++) {
        const m = mediaList[i];
        if (!m || m.selected === false) continue;
        const mtype = String(m.type || 'image').toLowerCase();
        const mkind = String(m.media_kind || '').toLowerCase();

        const isIgMissingVideo =
          platform === 'instagram' &&
          mtype === 'video' &&
          (!!m.missing_url || !!m.needs_ytdlp || !m.url || /\.(?:jpg|jpeg|png|webp)(?:\?|$)/i.test(String(m.url)));

        if (platform === 'x' && (mkind === 'livestream' || (m.url && /\.m3u8(\?|$)/i.test(m.url)))) {
          companionOnly.push({ postId, reason: 'ytdlp_x_live' });
          continue;
        }
        if (platform === 'x' && mtype === 'video' && m.missing_url) {
          companionOnly.push({ postId, reason: 'ytdlp_x_video' });
          continue;
        }
        if (platform === 'pinterest' && m.url && /\.m3u8(\?|$)/i.test(m.url)) {
          companionOnly.push({ postId, reason: 'ytdlp_pin_hls' });
          continue;
        }

        let targetUrl = isIgMissingVideo ? '' : String(m.url || m.base_url || '');
        const isPixivUgoira =
          platform === 'pixiv' &&
          (mtype === 'ugoira' ||
            String(post.category || post.product_type || post.work_kind || '').toLowerCase() === 'ugoira');
        const reqUgoiraFmt = String(opts.ugoira_format || 'mp4').toLowerCase();
        const ugoiraMod = getUgoira();
        const canBrowserUgoiraMp4 =
          isPixivUgoira &&
          reqUgoiraFmt === 'mp4' &&
          (!!opts.prefer_browser_ugoira_mp4 || Boolean(ugoiraMod && typeof ugoiraMod.supportsWebCodecsMp4 === 'function' && ugoiraMod.supportsWebCodecsMp4()));
        const canBrowserUgoiraGif =
          isPixivUgoira &&
          reqUgoiraFmt === 'gif' &&
          (!!opts.prefer_browser_ugoira_gif || Boolean(ugoiraMod && typeof ugoiraMod.supportsGifEncode === 'function' && ugoiraMod.supportsGifEncode()));
        const ugoiraPlannedExt = canBrowserUgoiraMp4 ? '.mp4' : canBrowserUgoiraGif ? '.gif' : '.zip';

        if (platform === 'x' && mtype === 'image' && targetUrl) {
          targetUrl = applyXImageSize(targetUrl, opts.image_size || 'orig');
        } else if (platform === 'x' && mtype === 'video') {
          targetUrl = pickXVideoUrl(m, opts.video_quality || 'best');
        } else if (isPixivUgoira) {
          if (post.ugoira_zip_url) targetUrl = String(post.ugoira_zip_url);
          if (reqUgoiraFmt !== 'zip' && ugoiraPlannedExt === '.zip') {
            companionOnly.push({ postId, reason: 'ffmpeg_pixiv_ugoira' });
          }
        }

        if (!isIgMissingVideo && (!targetUrl || !/^https?:\/\//i.test(targetUrl))) continue;

        const subdir = resolveSubdir(platform, post, m, opts, manifest);
        const isCompatJpg = platform === 'instagram' && mtype === 'image' && !!opts.compat_jpg;
        const defExt = mtype === 'video' ? '.mp4' : isPixivUgoira ? ugoiraPlannedExt : '.jpg';
        const ext = isIgMissingVideo
          ? '.mp4'
          : isPixivUgoira
            ? ugoiraPlannedExt
            : isCompatJpg
              ? '.jpg'
              : guessExtFromUrl(targetUrl, defExt);
        const effectiveMediaType = isPixivUgoira
          ? (ext === '.mp4' ? 'video' : ext === '.gif' ? 'image' : 'ugoira')
          : mtype;

        let baseName;
        const expMod = getExporters();
        const isXArt = platform === 'x' && expMod && typeof expMod.isXArticlePost === 'function' && expMod.isXArticlePost(post);
        const isPixNovel = platform === 'pixiv' && String(post.category || post.work_kind || '').toLowerCase() === 'novel';
        if (isXArt) {
          baseName = m.role === 'cover' && i === 0 ? `00_cover_${postId}` : `${String(i + 1).padStart(2, '0')}_asset_${postId}`;
        } else if (isPixNovel) {
          baseName = m.role === 'cover' && i === 0 ? `00_cover_${postId.replace(/^novel_/, '')}` : `${String(i + 1).padStart(2, '0')}_asset_${postId.replace(/^novel_/, '')}`;
        } else if (platform === 'pixiv') {
          const pixPrefix =
            expMod && typeof expMod.buildPixivWorkPrefix === 'function'
              ? expMod.buildPixivWorkPrefix(post, manifest)
              : `${dateStr}_${postId}`;
          baseName = isPixivUgoira ? `${pixPrefix}_ugoira` : `${pixPrefix}_p${i}`;
        } else if (platform === 'pinterest') {
          const pinPrefix = typeof post.taken_at === 'number' && post.taken_at > 0 ? dateStr : 'pin';
          baseName = multi ? `${pinPrefix}_${postId}_${String(i + 1).padStart(2, '0')}` : `${pinPrefix}_${postId}`;
        } else if (platform === 'x') {
          const quoteTag = m.from_quote ? 'quote_' : '';
          const srcs = Array.isArray(post.sources) ? post.sources : [];
          const isCollection = srcs.includes('bookmark') || srcs.includes('like') || srcs.includes('saved');
          const rawAuthor = m.from_quote ? (m.quoted_author || '') : (post.original_author || post.owner_username || '');
          const cleanAuthor = rawAuthor ? sanitizeSeg(rawAuthor, '', 32) : '';
          if (isCollection && cleanAuthor) {
            baseName = `@${cleanAuthor}_${stamp}_${quoteTag}${postId}${multi ? `_${i + 1}` : ''}`;
          } else {
            const authorTag = cleanAuthor ? `@${cleanAuthor}_` : '';
            baseName = `${stamp}_${quoteTag}${authorTag}${postId}${multi ? `_${i + 1}` : ''}`;
          }
        } else {
          const quoteTag = m.from_quote ? 'quote_' : '';
          const isSaved = (post.sources || []).includes('saved');
          const cleanAuthor = post.owner_username && isSaved ? sanitizeSeg(post.owner_username, '', 32) : '';
          baseName = cleanAuthor
            ? `@${cleanAuthor}_${stamp}_${quoteTag}${postId}${multi ? `_${i + 1}` : ''}`
            : `${stamp}_${quoteTag}${postId}${multi ? `_${i + 1}` : ''}`;
        }

        const fileNameOnly = `${baseName}${ext}`;
        const relPath = subdir ? `${subdir}/${fileNameOnly}` : fileNameOnly;
        const fullRelPath = `${rootPrefix}/${relPath}`;
        const fallbacks = platform === 'pinterest' ? buildPinterestFallbacks(targetUrl, m.thumbnail_url, m.variants) : [];

        if (!fileMap.has(postId)) fileMap.set(postId, []);
        const fileMapEntry = {
          relPath,
          name: fileNameOnly,
          mediaType: effectiveMediaType,
          mediaIndex: i,
          role: m.role || '',
          fromQuote: !!m.from_quote,
          _present: false,
        };
        fileMap.get(postId).push(fileMapEntry);

        mediaTasks.push({
          postId,
          pk: post.pk ? String(post.pk).split('_')[0] : '',
          slideIndex: i,
          isCarousel: multi,
          ledgerSkip: isLedgerPost,
          needsIgResolve: isIgMissingVideo,
          compatJpg: isCompatJpg,
          isPixivUgoira,
          ugoiraTargetExt: isPixivUgoira ? ext : '',
          ugoiraFrames: isPixivUgoira && Array.isArray(m.frames) ? m.frames : [],
          fileMapEntry,
          url: targetUrl,
          fallbackUrls: fallbacks,
          relPath,
          name: fileNameOnly,
          filename: fullRelPath,
          mediaType: effectiveMediaType,
        });
      }
    }

    return {
      platform,
      username,
      rootPrefix,
      mediaTasks,
      companionOnly,
      fileMap,
      skipped,
    };
  }

  // ---- File System Access API helpers (1 single folder pick -> zero Save As popups!) ----
  async function getNestedDir(baseDirHandle, segments, create) {
    let cur = baseDirHandle;
    for (const seg of segments) {
      if (!seg) continue;
      cur = await cur.getDirectoryHandle(seg, { create: !!create });
    }
    return cur;
  }

  async function fileExistsNonEmptyInDir(baseDirHandle, relPath) {
    try {
      const parts = String(relPath).split('/').filter(Boolean);
      const fname = parts.pop();
      if (!fname) return false;
      const dir = await getNestedDir(baseDirHandle, parts, false);
      const fh = await dir.getFileHandle(fname, { create: false });
      const file = await fh.getFile();
      return file.size > 0;
    } catch (_) {
      return false;
    }
  }

  async function readTextFromDir(baseDirHandle, relPath) {
    try {
      const parts = String(relPath).split('/').filter(Boolean);
      const fname = parts.pop();
      if (!fname) return null;
      const dir = await getNestedDir(baseDirHandle, parts, false);
      const fh = await dir.getFileHandle(fname, { create: false });
      const file = await fh.getFile();
      if (typeof file.text === 'function') return await file.text();
      return null;
    } catch (_) {
      return null;
    }
  }

  async function writeBytesToDir(baseDirHandle, relPath, bytes) {
    const parts = String(relPath).split('/').filter(Boolean);
    const fname = parts.pop();
    if (!fname) throw new Error('Empty filename');
    const dir = await getNestedDir(baseDirHandle, parts, true);
    const fh = await dir.getFileHandle(fname, { create: true });
    const writable = await fh.createWritable();
    try {
      await writable.write(bytes);
    } finally {
      await writable.close();
    }
  }

  function decodeIgEmbedUrl(raw) {
    return String(raw || '')
      .replace(/\\+\//g, '/')
      .replace(/\\+u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&amp;/g, '&');
  }

  function extractVideoFromIgEmbedHtml(html) {
    if (!html || typeof html !== 'string') return '';
    const mCtx = html.match(/"contextJSON"\s*:\s*("(?:\\.|[^"\\])*")/);
    if (mCtx) {
      try {
        const inner = JSON.parse(JSON.parse(mCtx[1]));
        const media = inner?.gql_data?.shortcode_media || inner?.media || null;
        if (media?.video_url && /^https?:\/\//.test(media.video_url)) {
          return media.video_url;
        }
      } catch (_) {}
    }
    let mVid = html.match(/\\"video_url\\"\s*:\s*\\"((?:[^\\]|\\(?!"))*?)\\"/);
    if (!mVid) mVid = html.match(/"video_url"\s*:\s*"((?:\\.|[^"\\])+)"/);
    if (mVid) {
      const u = decodeIgEmbedUrl(mVid[1]);
      if (/^https?:\/\//.test(u)) return u;
    }
    return '';
  }

  function pickBestIgVideoVersion(node) {
    const versions = node?.video_versions;
    if (Array.isArray(versions) && versions.length > 0) {
      const sorted = versions
        .filter((v) => v && v.url && /^https?:\/\//.test(v.url))
        .sort((a, b) => (Number(b.width) || 0) * (Number(b.height) || 0) - (Number(a.width) || 0) * (Number(a.height) || 0));
      if (sorted[0]) return sorted[0].url;
    }
    return node?.video_url && /^https?:\/\//.test(node.video_url) ? node.video_url : '';
  }

  async function resolveIgVideoUrl(task, fetchFn, signal) {
    // 1. Best quality: Instagram logged-in web media info API (works for Reels & carousel videos!)
    if (task.pk) {
      try {
        const infoUrl = `https://www.instagram.com/api/v1/media/${encodeURIComponent(task.pk)}/info/`;
        const resp = await fetchFn(infoUrl, {
          signal,
          credentials: 'include',
          headers: {
            'X-IG-App-ID': '936619743392459',
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        if (resp && resp.ok && typeof resp.json === 'function') {
          const data = await resp.json();
          const item = Array.isArray(data?.items) ? data.items[0] : null;
          if (item) {
            const targetNode =
              Array.isArray(item.carousel_media) && item.carousel_media[task.slideIndex]
                ? item.carousel_media[task.slideIndex]
                : item;
            const best = pickBestIgVideoVersion(targetNode);
            if (best) return best;
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
      }
    }

    // 2. Fallback: public embed captioned page (works for single-video posts & Reels)
    if (!task.isCarousel && task.postId) {
      try {
        const embedUrl = `https://www.instagram.com/p/${encodeURIComponent(task.postId)}/embed/captioned/`;
        const resp = await fetchFn(embedUrl, { signal, credentials: 'omit' });
        if (resp && resp.ok && typeof resp.text === 'function') {
          const html = await resp.text();
          const vidUrl = extractVideoFromIgEmbedHtml(html);
          if (vidUrl) return vidUrl;
        }
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
      }
    }

    return '';
  }

  async function fetchBinaryWithSignal(fetchFn, url, signal, expectedMediaType) {
    const resp = await fetchFn(url, { signal, credentials: 'omit' });
    if (!resp || !resp.ok) {
      const status = resp ? resp.status : 0;
      throw new Error(`HTTP_${status || 'ERR'}`);
    }
    const ctype = String(resp.headers?.get?.('content-type') || '').toLowerCase();
    if (expectedMediaType === 'video' && ctype.startsWith('image/')) {
      throw new Error('UNEXPECTED_IMAGE_FOR_VIDEO');
    }
    const buf = await resp.arrayBuffer();
    if (!buf || buf.byteLength === 0) throw new Error('EMPTY_BODY');
    return new Uint8Array(buf);
  }

  async function triggerSingleZipDownload(zipBlob, zipName, dlApi) {
    const blobUrl =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(zipBlob)
        : '';
    if (!blobUrl) throw new Error('ObjectURL unavailable');

    try {
      if (dlApi && typeof dlApi.download === 'function') {
        await new Promise((resolve, reject) => {
          try {
            const ret = dlApi.download({ url: blobUrl, filename: zipName, saveAs: false }, (id) => {
              if (typeof chrome !== 'undefined' && chrome?.runtime?.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
                return;
              }
              resolve(id);
            });
            if (ret && typeof ret.then === 'function') ret.then(resolve, reject);
          } catch (err) {
            reject(err);
          }
        });
      } else if (typeof document !== 'undefined') {
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = zipName;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    } finally {
      setTimeout(() => {
        try {
          if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(blobUrl);
          }
        } catch (_) {}
      }, 30000);
    }
  }

  /**
   * Executes a Pure Extension download job cleanly with ZERO Save As popup storms:
   * - `save_mode: 'folder'` (when `dirHandle` is supplied): writes files directly to
   *   the chosen folder + true disk-truth dedup.
   * - `save_mode: 'zip'` (fallback or explicit): packs everything into ONE `.zip` file.
   */
  async function runDownloadJob(manifest, opts = {}, hooks = {}) {
    const fetchFn = hooks.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    const dlApi = hooks.downloadsApi || extApi?.downloads || null;
    const onLog = typeof hooks.onLog === 'function' ? hooks.onLog : () => {};
    const onProgress = typeof hooks.onProgress === 'function' ? hooks.onProgress : () => {};
    const store = hooks.store || getStore();
    const exporters = hooks.exporters || getExporters();
    const zipMod = hooks.zipMod || getZip();
    const dirHandle = hooks.dirHandle || null;

    const saveMode = dirHandle ? 'folder' : 'zip';
    const platform = store ? store.normalizePlatform(manifest?.platform) : String(manifest?.platform || 'instagram');
    const username = String(manifest?.username || `${platform}_user`);

    // In ZIP mode (or when use_ledger is enabled in folder mode), check Extension IndexedDB ledger.
    let ledgerIds = new Set();
    if ((saveMode === 'zip' || opts.use_ledger) && store && !opts.force) {
      try {
        const rec = await store.getDownloadedIds(platform, username);
        ledgerIds = new Set(rec.ids);
      } catch (_) {}
    }

    const plan = planDownloadTasks(manifest, opts, ledgerIds, hooks.onlyCodes || null, saveMode === 'folder');
    onLog(
      saveMode === 'folder'
        ? `[Extension · Folder Mode] Writing directly to ${dirHandle.name || 'Selected Folder'}/${plan.rootPrefix}/ (0 Save As popups)`
        : `[Extension · Single ZIP Mode] Packing into ONE archive: ${plan.platform}_${plan.username}_archive.zip (1 download only)`
    );
    onLog(
      `[Extension] Planned media: ${plan.mediaTasks.length} | Skipped${plan.skipped > 0 && ledgerIds.size > 0 ? ' (ledger)' : ''}: ${plan.skipped}${
        plan.companionOnly.length > 0 ? ` | Desktop-companion items: ${plan.companionOnly.length}` : ''
      }`
    );

    if (opts.dry_run) {
      let diskSkipped = plan.skipped;
      let pending = plan.mediaTasks.length;
      if (saveMode === 'folder' && !opts.force) {
        pending = 0;
        for (const task of plan.mediaTasks) {
          if (await fileExistsNonEmptyInDir(dirHandle, task.filename)) diskSkipped += 1;
          else pending += 1;
        }
      }
      const summary = {
        downloaded: 0,
        skipped: diskSkipped,
        failed: 0,
        remaining: pending,
        failed_codes: [],
        error_tags: [],
        companion_needed: plan.companionOnly.length,
        dry_run: true,
      };
      onLog(`[Dry Run] Pending: ${pending} | Already saved: ${diskSkipped}`);
      return { status: 'done', summary, saveMode };
    }

    if (!fetchFn) {
      onLog('[Error] fetch() API is unavailable.');
      return {
        status: 'error',
        summary: { downloaded: 0, skipped: plan.skipped, failed: plan.mediaTasks.length, remaining: 0, failed_codes: [], error_tags: ['no_fetch'], companion_needed: plan.companionOnly.length },
        saveMode,
      };
    }

    let stopped = false;
    const activeControllers = new Set();
    const controller = {
      stop() {
        stopped = true;
        for (const ac of activeControllers) {
          try {
            ac.abort();
          } catch (_) {}
        }
      },
    };
    if (typeof hooks.onController === 'function') hooks.onController(controller);

    const dirVideoCache = new Map();
    async function findFuzzyIgVideoInDir(fullRelPath, postId) {
      if (!dirHandle || !postId) return '';
      const parts = String(fullRelPath).split('/').filter(Boolean);
      parts.pop();
      const dirKey = parts.join('/');
      if (!dirVideoCache.has(dirKey)) {
        const names = [];
        try {
          const dir = await getNestedDir(dirHandle, parts, false);
          if (dir && typeof dir.values === 'function') {
            for await (const entry of dir.values()) {
              if (entry && entry.kind === 'file' && /\.(?:mp4|mov|webm)$/i.test(entry.name || '')) {
                if (typeof entry.getFile === 'function') {
                  const f = await entry.getFile().catch(() => null);
                  if (f && f.size > 0) names.push(entry.name);
                } else {
                  names.push(entry.name);
                }
              }
            }
          }
        } catch (_) {}
        dirVideoCache.set(dirKey, names);
      }
      const suffixList = ['.mp4', '.mov', '.webm'].map((ext) => `_${postId}${ext}`.toLowerCase());
      return dirVideoCache.get(dirKey).find((fn) => suffixList.some((suf) => fn.toLowerCase().endsWith(suf))) || '';
    }

    async function convertImageBytesToJpegIfNeeded(bytes) {
      if (!bytes || bytes.byteLength < 4) return bytes;
      if (bytes[0] === 0xff && bytes[1] === 0xd8) return bytes; // already JPEG
      if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return bytes;
      try {
        const mime =
          bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
            ? 'image/webp'
            : bytes[0] === 0x89 && bytes[1] === 0x50
              ? 'image/png'
              : 'image/webp';
        const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
        try {
          const canvas = new OffscreenCanvas(bmp.width, bmp.height);
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, bmp.width, bmp.height);
          ctx.drawImage(bmp, 0, 0);
          const jpegBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
          return new Uint8Array(await jpegBlob.arrayBuffer());
        } finally {
          bmp.close();
        }
      } catch (_) {
        return bytes;
      }
    }

    const reelBatchLimit = platform === 'instagram' ? Math.max(0, parseInt(opts.reel_batch, 10) || 0) : 0;
    let reelBatchUsed = 0;
    let reelBatchDeferred = 0;

    const zipBuilder = saveMode === 'zip' && zipMod ? zipMod.createZipBuilder() : null;
    const workers = platform === 'pixiv' ? 2 : 4;
    let cursor = 0;
    let downloaded = 0;
    let skipped = plan.skipped;
    let failed = 0;
    const failedPostIds = new Set();
    const succeededPostIds = new Set();
    const errorTags = new Set();
    let runtimeCompanionCount = plan.companionOnly.length;

    async function workerLoop() {
      while (!stopped) {
        const idx = cursor++;
        if (idx >= plan.mediaTasks.length) break;
        const task = plan.mediaTasks[idx];

        // True disk-truth dedup (plus IG fuzzy *_<shortcode>.mp4 dedup) in Direct Folder Mode!
        if (saveMode === 'folder' && !opts.force) {
          const exactHit = await fileExistsNonEmptyInDir(dirHandle, task.filename);
          const fuzzyName = !exactHit && platform === 'instagram' && task.mediaType === 'video' && !task.isCarousel
            ? await findFuzzyIgVideoInDir(task.filename, task.postId)
            : '';
          if (exactHit || fuzzyName) {
            if (fuzzyName && task.fileMapEntry) {
              const slash = task.fileMapEntry.relPath.lastIndexOf('/');
              task.fileMapEntry.name = fuzzyName;
              task.fileMapEntry.relPath = slash >= 0 ? `${task.fileMapEntry.relPath.slice(0, slash + 1)}${fuzzyName}` : fuzzyName;
            }
            if (task.fileMapEntry) task.fileMapEntry._present = true;
            skipped += 1;
            succeededPostIds.add(task.postId);
            onLog(`[SKIP on disk] ${fuzzyName || task.relPath}`);
            onProgress({ downloaded, skipped, failed, total: plan.mediaTasks.length });
            continue;
          }
        }

        // If absent from disk but recorded in Archive Ledger, skip network download without linking missing file
        if (task.ledgerSkip) {
          skipped += 1;
          onLog(`[SKIP ledger] ${task.relPath}`);
          onProgress({ downloaded, skipped, failed, total: plan.mediaTasks.length });
          continue;
        }

        // Enforce optional IG reel_batch limit on unarchived video resolution
        if (task.needsIgResolve && reelBatchLimit > 0) {
          if (reelBatchUsed >= reelBatchLimit) {
            reelBatchDeferred += 1;
            onLog(`[Reel Batch] Limit ${reelBatchLimit} reached; deferred ${task.postId}`);
            onProgress({ downloaded, skipped, failed, total: plan.mediaTasks.length });
            continue;
          }
          reelBatchUsed += 1;
        }

        // Resolve real MP4 URL for Instagram Reels/videos that only had a .jpg cover in GraphQL grid
        let resolvedPrimary = task.url;
        if (task.needsIgResolve) {
          const acRes = typeof AbortController !== 'undefined' ? new AbortController() : null;
          if (acRes) activeControllers.add(acRes);
          try {
            onLog(`[IG Video] Resolving real MP4 for ${task.postId}...`);
            resolvedPrimary = await resolveIgVideoUrl(task, fetchFn, acRes ? acRes.signal : undefined);
          } catch (err) {
            if (stopped || err?.name === 'AbortError') {
              stopped = true;
              break;
            }
            resolvedPrimary = '';
          } finally {
            if (acRes) activeControllers.delete(acRes);
          }
          if (stopped) break;
          if (!resolvedPrimary) {
            runtimeCompanionCount += 1;
            errorTags.add('desktop_companion_optional');
            onLog(`[SKIP · Needs Desktop yt-dlp] ${task.relPath} (Instagram did not expose a direct MP4 URL; cover JPG NOT saved as fake video)`);
            onProgress({ downloaded, skipped, failed, total: plan.mediaTasks.length });
            continue;
          }
        }

        const urlsToTry = [resolvedPrimary, ...(task.fallbackUrls || [])].filter(Boolean);
        let bytes = null;
        let lastErr = '';

        for (let attempt = 0; attempt < urlsToTry.length && !stopped; attempt++) {
          const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
          if (ac) activeControllers.add(ac);
          try {
            const expectedType = task.isPixivUgoira ? 'ugoira' : task.mediaType;
            bytes = await fetchBinaryWithSignal(fetchFn, urlsToTry[attempt], ac ? ac.signal : undefined, expectedType);
            break;
          } catch (err) {
            if (stopped || err?.name === 'AbortError') {
              stopped = true;
              break;
            }
            lastErr = String(err?.message || err || 'FETCH_FAILED');
          } finally {
            if (ac) activeControllers.delete(ac);
          }
        }

        if (stopped) break;

        if (bytes && task.compatJpg) {
          bytes = await convertImageBytesToJpegIfNeeded(bytes);
        }

        // Convert Pixiv Ugoira ZIP -> playable H.264 MP4 or Animated GIF directly in browser
        let extraSidecarFiles = [];
        if (bytes && task.isPixivUgoira) {
          if (task.ugoiraTargetExt === '.mp4' || task.ugoiraTargetExt === '.gif') {
            const wantGif = task.ugoiraTargetExt === '.gif';
            const converter = wantGif
              ? (typeof hooks.convertUgoiraToGif === 'function' ? hooks.convertUgoiraToGif : getUgoira()?.convertUgoiraZipToGif)
              : (typeof hooks.convertUgoiraToMp4 === 'function' ? hooks.convertUgoiraToMp4 : getUgoira()?.convertUgoiraZipToMp4);
            let converted = null;
            if (typeof converter === 'function') {
              const acConv = typeof AbortController !== 'undefined' ? new AbortController() : null;
              if (acConv) activeControllers.add(acConv);
              try {
                onLog(`[Ugoira -> ${wantGif ? 'GIF' : 'MP4'}] Encoding ${task.postId} (${(task.ugoiraFrames || []).length} frames)...`);
                converted = await converter(bytes, task.ugoiraFrames, { signal: acConv ? acConv.signal : undefined });
              } catch (convErr) {
                if (stopped || convErr?.name === 'AbortError') {
                  stopped = true;
                  break;
                }
                onLog(`[Ugoira WARN] Browser ${wantGif ? 'GIF' : 'MP4'} encoding fell back to ZIP for ${task.postId}: ${convErr?.message || convErr}`);
              } finally {
                if (acConv) activeControllers.delete(acConv);
              }
            }
            if (stopped) break;
            if (converted && converted.byteLength > 0) {
              bytes = converted;
            } else {
              // Fallback to .zip + _frames.json and sync task/fileMap so exports match disk
              task.ugoiraTargetExt = '.zip';
              task.relPath = task.relPath.replace(/\.(?:mp4|gif)$/i, '.zip');
              task.name = task.name.replace(/\.(?:mp4|gif)$/i, '.zip');
              task.filename = task.filename.replace(/\.(?:mp4|gif)$/i, '.zip');
              task.mediaType = 'ugoira';
              if (task.fileMapEntry) {
                task.fileMapEntry.relPath = task.relPath;
                task.fileMapEntry.name = task.name;
                task.fileMapEntry.mediaType = 'ugoira';
              }
              runtimeCompanionCount += 1;
            }
          }
          if (task.ugoiraTargetExt === '.zip' && Array.isArray(task.ugoiraFrames) && task.ugoiraFrames.length > 0) {
            const framesJsonStr = JSON.stringify(task.ugoiraFrames, null, 2);
            const framesBytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(framesJsonStr) : framesJsonStr;
            extraSidecarFiles.push({
              filename: task.filename.replace(/\.zip$/i, '_frames.json'),
              bytes: framesBytes,
            });
          }
        }

        if (bytes) {
          try {
            if (saveMode === 'folder') {
              await writeBytesToDir(dirHandle, task.filename, bytes);
              for (const sc of extraSidecarFiles) {
                await writeBytesToDir(dirHandle, sc.filename, sc.bytes);
              }
            } else if (zipBuilder) {
              zipBuilder.addFile(task.filename, bytes);
              for (const sc of extraSidecarFiles) {
                zipBuilder.addFile(sc.filename, sc.bytes);
              }
            }
            if (task.fileMapEntry) task.fileMapEntry._present = true;
            downloaded += 1;
            succeededPostIds.add(task.postId);
            onLog(`[OK ${downloaded + failed}/${plan.mediaTasks.length}] ${task.relPath}`);
          } catch (writeErr) {
            failed += 1;
            failedPostIds.add(task.postId);
            errorTags.add('write_failed');
            onLog(`[WRITE FAIL] ${task.relPath} (${writeErr?.message || writeErr})`);
          }
        } else {
          failed += 1;
          failedPostIds.add(task.postId);
          if (/403|410/i.test(lastErr)) errorTags.add('url_expired');
          else if (/429/i.test(lastErr)) errorTags.add('rate_limit_429');
          else errorTags.add('download_failed');
          onLog(`[FAIL] ${task.relPath} (${lastErr})`);
        }
        onProgress({ downloaded, skipped, failed, total: plan.mediaTasks.length });
      }
    }

    await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, plan.mediaTasks.length)) }, workerLoop));

    // Persist successfully archived post IDs (and timestamps for IG)
    const cleanSucceeded = Array.from(succeededPostIds).filter((id) => !failedPostIds.has(id));
    if (store && cleanSucceeded.length > 0) {
      const okSet = new Set(cleanSucceeded);
      const cleanTs = [];
      for (const p of manifest?.posts || []) {
        const pid = String(p?.id || p?.shortcode || '').trim();
        if (pid && okSet.has(pid) && typeof p?.taken_at === 'number' && p.taken_at > 0) {
          cleanTs.push(Math.floor(p.taken_at));
        }
      }
      await store.addDownloadedIds(platform, username, cleanSucceeded, cleanTs).catch(() => {});
    }

    // Export offline Markdown / HTML / JSON documents (only linking actually present/written files!)
    if (!stopped && exporters) {
      const confirmedFileMap = new Map();
      for (const [pid, arr] of plan.fileMap.entries()) {
        const clean = [];
        for (const f of arr) {
          if (f && f._present) {
            const { _present, ...pub } = f;
            clean.push(pub);
          }
        }
        if (clean.length > 0) confirmedFileMap.set(pid, clean);
      }

      let exportManifest = manifest;
      let exportFileMap = confirmedFileMap;
      let exportOpts = { ...opts };

      if (saveMode === 'folder' && typeof exporters.mergeArchiveIndex === 'function') {
        const indexRel = `${plan.rootPrefix}/.mmh_archive_index.json`;
        let prevIndex = null;
        const prevText = await readTextFromDir(dirHandle, indexRel);
        if (prevText) {
          try {
            prevIndex = JSON.parse(prevText);
          } catch (_) {}
        }
        if (platform === 'pixiv') {
          const prevMetaTxt = await readTextFromDir(dirHandle, `${plan.rootPrefix}/archive_meta.json`);
          if (prevMetaTxt) {
            try {
              const pm = JSON.parse(prevMetaTxt);
              if (Array.isArray(pm?.items)) {
                const map = {};
                for (const it of pm.items) {
                  if (it && it.id) map[String(it.id)] = it;
                }
                exportOpts.prevArchiveMeta = map;
              } else if (pm && typeof pm.works === 'object') {
                exportOpts.prevArchiveMeta = pm.works;
              }
            } catch (_) {}
          }
        }
        const merged = exporters.mergeArchiveIndex(prevIndex, manifest, confirmedFileMap);
        exportManifest = merged.mergedManifest;
        exportFileMap = merged.mergedFileMap;
        try {
          const idxStr = JSON.stringify(merged.nextIndex, null, 2);
          const idxBytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(idxStr) : idxStr;
          await writeBytesToDir(dirHandle, indexRel, idxBytes);
        } catch (_) {}
      }

      const docs = exporters.buildExports(platform, exportManifest, exportFileMap, exportOpts);
      for (const doc of docs) {
        if (stopped) break;
        const fullPath = `${plan.rootPrefix}/${doc.relPath}`;
        try {
          if (saveMode === 'folder') {
            const enc = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(doc.content) : doc.content;
            await writeBytesToDir(dirHandle, fullPath, enc);
          } else if (zipBuilder) {
            zipBuilder.addFile(fullPath, doc.content);
          }
          onLog(`[DOC] Saved ${doc.relPath}`);
        } catch (err) {
          onLog(`[DOC WARN] Could not save ${doc.relPath}: ${err?.message || err}`);
        }
      }

      // Auto-export portable smart-named archive ledger JSON alongside downloads
      if (!stopped && store && typeof store.exportLedgerBundle === 'function') {
        try {
          const acctBundle = await store.exportLedgerBundle(platform, username);
          if (acctBundle && acctBundle.accounts && Object.keys(acctBundle.accounts).length > 0) {
            const smartName =
              typeof exporters.buildSmartLedgerFilename === 'function'
                ? exporters.buildSmartLedgerFilename(platform, manifest)
                : `${platform}_${plan.username}_ledger.json`;
            const ledgerStr = JSON.stringify(acctBundle, null, 2);
            const fullPath = `${plan.rootPrefix}/${smartName}`;
            if (saveMode === 'folder') {
              const enc = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(ledgerStr) : ledgerStr;
              await writeBytesToDir(dirHandle, fullPath, enc);
            } else if (zipBuilder) {
              zipBuilder.addFile(fullPath, ledgerStr);
            }
            onLog(`[LEDGER] Auto-saved ${smartName}`);
          }
        } catch (_) {}
      }
    }

    // Finalize single ZIP file download (at most ONE download dialog ever!)
    let zipFilename = '';
    if (!stopped && saveMode === 'zip' && zipBuilder && zipBuilder.count > 0) {
      zipFilename = `${plan.platform}_${plan.username}_archive.zip`;
      onLog(`[ZIP] Building ${zipFilename} (${zipBuilder.count} files)...`);
      if (typeof hooks.onZipReady === 'function') {
        await hooks.onZipReady(zipBuilder, zipFilename);
      } else {
        const blob = zipBuilder.buildBlob();
        await triggerSingleZipDownload(blob, zipFilename, dlApi);
      }
      onLog(`[ZIP] Ready: ${zipFilename}`);
    }

    if (runtimeCompanionCount > 0) {
      errorTags.add('desktop_companion_optional');
      onLog(
        `[Info] ${runtimeCompanionCount} item(s) require yt-dlp/ffmpeg (e.g., 1080p DASH Reels, livestreams, or Ugoira->MP4). Optional Desktop App unlocks them.`
      );
    }

    const remaining = Math.max(
      reelBatchDeferred,
      plan.mediaTasks.length - downloaded - failed - Math.max(0, skipped - plan.skipped) - Math.max(0, runtimeCompanionCount - plan.companionOnly.length)
    );
    const status = stopped ? 'stopped' : failed > 0 ? (downloaded > 0 ? 'partial' : 'error') : 'done';
    const summary = {
      downloaded,
      skipped,
      failed,
      remaining,
      failed_codes: Array.from(failedPostIds),
      error_tags: Array.from(errorTags),
      companion_needed: runtimeCompanionCount,
      zip_filename: zipFilename,
    };

    return { status, summary, saveMode };
  }

  root.MMHExtDownloader = {
    supportsDirectoryPicker,
    planDownloadTasks,
    runDownloadJob,
    applyXImageSize,
    pickXVideoUrl,
    buildPinterestFallbacks,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
