#!/usr/bin/env python3
"""Automated tests for M3.2a: userscript/x-archiver.user.js.

Executes the real userscript inside a Node vm sandbox (via the non-intrusive
__X_ARCHIVER_EXPOSE__ test hook) to verify:
1. JS syntax check & zh/en I18N key parity.
2. Route parsing (profiles, subtabs, bookmarks, bookmark folders, reserved paths).
3. Tweet parsing: photos (orig/large/medium), multi-bitrate MP4 video variants,
   note_tweet long text, t.co expansion & media link stripping, TweetWithVisibilityResults,
   tombstone skipping, reposts, replies, quotes.
4. X Articles Draft.js content_state parsing (cover, headings, paragraphs, quotes,
   code blocks, list items, inline image/video media_entities, atomic markdown) +
   passive hydration via TweetDetail.
5. GraphQL capture, strict bookmark folder isolation, profile repost/reply filtering,
   cursor URL pagination, rate-limit wait calculation, and compatibility with serve.py v3.0.
"""

import json
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
USERSCRIPT_PATH = REPO_ROOT / "userscript" / "x-archiver.user.js"
DOWNLOADER_DIR = REPO_ROOT / "downloader"
sys.path.insert(0, str(DOWNLOADER_DIR))
import serve  # noqa: E402


NODE_TEST_SCRIPT = r"""
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const scriptPath = process.argv[2];
const outJsonPath = process.argv[3];
const src = fs.readFileSync(scriptPath, 'utf8');

let exposed = null;
const mockLocation = { pathname: '/alice', origin: 'https://x.com', href: 'https://x.com/alice' };
const sandbox = {
  console,
  URL,
  URLSearchParams,
  Headers: globalThis.Headers,
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 0,
  localStorage: { getItem: () => null, setItem: () => {} },
  navigator: { language: 'en-US' },
  location: mockLocation,
  window: {},
  __X_ARCHIVER_EXPOSE__: (api) => { exposed = api; },
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src, sandbox);

assert.ok(exposed, 'Userscript did not expose test API');
const {
  I18N,
  state,
  parseXRoute,
  parseTweetResult,
  parseArticleContent,
  extractTimelineEntries,
  classifyProfileGraphQL,
  parseQueryIdFromBundle,
  buildDetailHydrationUrl,
  processCapturedGraphQL,
  buildManifestPayload,
  buildPagedUrl,
  getProfileCategoryCounts,
  getBookmarkItemsForSend,
  computeRateLimitWaitMs,
} = exposed;

// 1. I18N parity
const zhKeys = Object.keys(I18N.zh).sort();
const enKeys = Object.keys(I18N.en).sort();
assert.deepEqual(zhKeys, enKeys, 'I18N zh/en keys must match');

// 1b. Promoted & who-to-follow entries must be skipped so tail pages don't trigger infinite pagination
const promoResp = {
  data: {
    user: {
      result: {
        timeline_v2: {
          timeline: {
            instructions: [
              {
                entries: [
                  {
                    entryId: 'promoted-tweet-99999',
                    content: { itemContent: { promotedMetadata: { impressionId: 'ad1' }, tweet_results: { result: { rest_id: '99999' } } } },
                  },
                  {
                    entryId: 'who-to-follow-123',
                    content: { items: [{ item: { itemContent: { tweet_results: { result: { rest_id: '88888' } } } } }] },
                  },
                  {
                    entryId: 'cursor-bottom-1',
                    content: { cursorType: 'Bottom', value: 'CURSOR_TAIL_1' },
                  },
                ],
              },
            ],
          },
        },
      },
    },
  },
};
const promoExtracted = extractTimelineEntries(promoResp);
assert.equal(promoExtracted.tweets.length, 0, 'Promoted and who-to-follow entries must be ignored');
assert.equal(promoExtracted.bottomCursor, 'CURSOR_TAIL_1');

// 2. Route parsing
assert.equal(parseXRoute('/alice').pageType, 'profile');
assert.equal(parseXRoute('/alice').username, 'alice');
assert.equal(parseXRoute('/alice/media').subTab, 'media');
assert.equal(parseXRoute('/alice/media/photos').subTab, 'photos');
assert.equal(parseXRoute('/alice/media/videos').subTab, 'videos');
assert.equal(parseXRoute('/alice/media/livestreams').subTab, 'livestreams');
assert.equal(parseXRoute('/alice/reposts').subTab, 'reposts');
assert.equal(parseXRoute('/alice/articles').subTab, 'articles');
assert.equal(parseXRoute('/alice/with_replies').subTab, 'replies');
assert.equal(parseXRoute('/i/bookmarks').routeType, 'all_bookmarks');
assert.equal(parseXRoute('/i/bookmarks/987654321').bucketKey, 'folder:987654321');
assert.equal(parseXRoute('/i/history').routeType, 'all_bookmarks');
assert.equal(parseXRoute('/i/history').bucketKey, 'all_bookmarks');
assert.equal(parseXRoute('/i/history/likes').routeType, 'likes');
assert.equal(parseXRoute('/i/history/likes').bucketKey, 'likes');
assert.equal(parseXRoute('/alice/likes').routeType, 'likes');
assert.equal(parseXRoute('/home').pageType, 'other');
assert.equal(parseXRoute('/explore').pageType, 'other');
assert.equal(parseXRoute('/notifications').pageType, 'other');

// 2b. Structure-first 2026 GraphQL operation classification
const userTimelineStub = { data: { user: { result: { timeline: { timeline: { instructions: [] } } } } } };
assert.equal(classifyProfileGraphQL('UserProfileTweetsV2', userTimelineStub, { subTab: 'posts' }).tplKey, 'posts');
assert.equal(classifyProfileGraphQL('UserMediaPhotos', userTimelineStub, { subTab: 'photos' }).tplKey, 'media_photos');
assert.equal(classifyProfileGraphQL('UserMediaVideos', userTimelineStub, { subTab: 'videos' }).tplKey, 'media_videos');
assert.equal(classifyProfileGraphQL('UserMediaLivestreams', userTimelineStub, { subTab: 'livestreams' }).tplKey, 'media_livestreams');
assert.equal(classifyProfileGraphQL('UserReposts', userTimelineStub, { subTab: 'reposts' }).tplKey, 'reposts');
assert.equal(classifyProfileGraphQL('HomeTimeline', userTimelineStub, { subTab: 'posts' }), null);
assert.equal(classifyProfileGraphQL('SearchTimeline', userTimelineStub, { subTab: 'posts' }), null);

// 2c. Bundle queryId discovery & Article fieldToggles + plain_text fallback
const fakeBundle = 'e.exports={queryId:"AbC123_xyz",operationName:"TweetResultByRestId",operationType:"query"}';
const disc = parseQueryIdFromBundle(fakeBundle);
assert.equal(disc.queryId, 'AbC123_xyz');
assert.equal(disc.opName, 'TweetResultByRestId');
state.discoveredDetailOp = disc;
state.lastFeaturesStr = '{"articles_preview_enabled":true}';
const hyd = buildDetailHydrationUrl('2136647009725714560');
assert.ok(hyd && hyd.url.includes('TweetResultByRestId') && hyd.url.includes('withArticleRichContentState'));
state.discoveredDetailOp = null;

const ptArt = parseArticleContent({ rest_id: 'a1', title: 'Plain Title', plain_text: 'Para one.\n\nPara two.' }, []);
assert.equal(ptArt.articleIncomplete, false);
assert.equal(ptArt.blocks.length, 2);
assert.equal(ptArt.blocks[0].text, 'Para one.');

// plain_text + media_entities without content_state must stay incomplete (so hydration fetches placement) AND preserve media_entities!
const ptWithMediaMedia = [];
const ptWithMedia = parseArticleContent({
  rest_id: 'a2',
  title: 'Partial Article With Media',
  plain_text: 'Para one.',
  media_entities: [
    { media_id: 'm1', media_info: { __typename: 'ApiImage', original_img_url: 'https://pbs.twimg.com/media/pt_img.jpg' } },
    { media_id: 'm2', media_info: { __typename: 'ApiVideo', video_info: { variants: [{ content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/pt_vid.mp4' }] } } },
  ],
}, ptWithMediaMedia);
assert.equal(ptWithMedia.articleIncomplete, true);
assert.equal(ptWithMediaMedia.length, 2);
assert.equal(ptWithMediaMedia[1].type, 'video');

// 2d. Livestream broadcast card detection
const liveTweetRaw = {
  rest_id: '1900000000000000555',
  core: { user_results: { result: { legacy: { screen_name: 'alice' } } } },
  legacy: {
    created_at: 'Thu Oct 11 14:00:00 +0000 2025',
    full_text: 'Live coding stream!',
    entities: { urls: [{ url: 'https://t.co/live1', expanded_url: 'https://x.com/i/broadcasts/1abcXYZ' }] },
  },
  card: {
    legacy: {
      name: '745291183405076480:broadcast',
      binding_values: [
        { key: 'broadcast_thumbnail_original', value: { image_value: { url: 'https://pbs.twimg.com/media/LiveThumb.jpg' } } },
      ],
    },
  },
};
const parsedLive = parseTweetResult(liveTweetRaw, 'media', { forcedMediaKind: 'livestream' });
assert.equal(parsedLive.is_livestream, true);
assert.equal(parsedLive.media.length, 1);
assert.equal(parsedLive.media[0].media_kind, 'livestream');
assert.equal(parsedLive.media[0].broadcast_url, 'https://x.com/i/broadcasts/1abcXYZ');

// 3. Parse rich tweet (photo + multi-variant video + note_tweet + t.co expansion + quote)
const richTweetRaw = {
  __typename: 'TweetWithVisibilityResults',
  tweet: {
    rest_id: '1900000000000000101',
    core: { user_results: { result: { legacy: { screen_name: 'alice' } } } },
    note_tweet: {
      note_tweet_results: {
        result: {
          text: 'Full long note text linking to https://t.co/abc123 https://t.co/med999',
          entity_set: {
            urls: [{ url: 'https://t.co/abc123', expanded_url: 'https://example.org/doc' }],
          },
        },
      },
    },
    quoted_status_result: {
      result: {
        rest_id: '1899999999999999000',
        core: { user_results: { result: { legacy: { screen_name: 'carol' } } } },
        legacy: {
          full_text: 'Original quoted thought',
          created_at: 'Wed Oct 10 20:19:24 +0000 2025',
          extended_entities: {
            media: [
              {
                type: 'photo',
                media_url_https: 'https://pbs.twimg.com/media/QuotedPhoto.jpg',
                original_info: { width: 1200, height: 900 },
              },
            ],
          },
        },
      },
    },
    legacy: {
      created_at: 'Thu Oct 11 10:00:00 +0000 2025',
      full_text: 'Truncated... https://t.co/med999',
      is_quote_status: true,
      extended_entities: {
        media: [
          {
            type: 'photo',
            url: 'https://t.co/med999',
            media_url_https: 'https://pbs.twimg.com/media/PhotoOne.jpg',
            original_info: { width: 2048, height: 1536 },
          },
          {
            type: 'video',
            url: 'https://t.co/med999',
            media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/1/thumb.jpg',
            video_info: {
              duration_millis: 12500,
              variants: [
                { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/pl.m3u8' },
                { content_type: 'video/mp4', bitrate: 632000, url: 'https://video.twimg.com/vid/640x360/low.mp4' },
                { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/vid/1280x720/hd.mp4' },
                { content_type: 'video/mp4', bitrate: 8320000, url: 'https://video.twimg.com/vid/1920x1080/fhd.mp4' },
              ],
            },
          },
        ],
      },
    },
  },
};

const parsedRich = parseTweetResult(richTweetRaw, 'posts');
assert.ok(parsedRich);
assert.equal(parsedRich.id, '1900000000000000101');
assert.equal(parsedRich.text, 'Full long note text linking to https://example.org/doc');
assert.equal(parsedRich.is_quote, true);
assert.equal(parsedRich.quoted_post.author, 'carol');
assert.equal(parsedRich.media.length, 3); // 2 own media + 1 quoted photo
assert.equal(parsedRich.media[0].sizes.orig, 'https://pbs.twimg.com/media/PhotoOne?format=jpg&name=orig');
assert.equal(parsedRich.media[0].sizes.large, 'https://pbs.twimg.com/media/PhotoOne?format=jpg&name=large');
assert.equal(parsedRich.media[1].quality_tier, '1080p');
assert.equal(parsedRich.media[1].variants.length, 3);
assert.equal(parsedRich.media[1].variants[0].url, 'https://video.twimg.com/vid/1920x1080/fhd.mp4');
assert.equal(parsedRich.media[1].duration_s, 12.5);
assert.equal(parsedRich.media[2].from_quote, true);
assert.equal(parsedRich.media[2].quoted_author, 'carol');
assert.equal(parsedRich.quoted_post.media_count, 1);

// Tombstone returns null
assert.equal(parseTweetResult({ __typename: 'TweetTombstone' }, 'posts'), null);

// 4. Repost & Reply parsing
const repostRaw = {
  rest_id: '1900000000000000102',
  core: { user_results: { result: { legacy: { screen_name: 'alice' } } } },
  legacy: {
    created_at: 'Thu Oct 11 11:00:00 +0000 2025',
    retweeted_status_result: {
      result: {
        rest_id: '1888888888888888200',
        core: { user_results: { result: { legacy: { screen_name: 'bob' } } } },
        legacy: { created_at: 'Thu Oct 11 09:00:00 +0000 2025', full_text: 'Bob original insight' },
      },
    },
  },
};
const parsedRt = parseTweetResult(repostRaw, 'posts');
assert.equal(parsedRt.is_repost, true);
assert.equal(parsedRt.reposted_by, 'alice');
assert.equal(parsedRt.original_author, 'bob');
assert.equal(parsedRt.id, '1888888888888888200');
assert.equal(parsedRt.url, 'https://x.com/bob/status/1888888888888888200');

const replyRaw = {
  rest_id: '1900000000000000103',
  core: { user_results: { result: { legacy: { screen_name: 'alice' } } } },
  legacy: {
    created_at: 'Thu Oct 11 12:00:00 +0000 2025',
    full_text: '@bob Totally agree!',
    in_reply_to_status_id_str: '1888888888888888200',
  },
};
const parsedReply = parseTweetResult(replyRaw, 'posts');
assert.equal(parsedReply.is_reply, true);

// 5. X Article (incomplete preview first -> hydrated via TweetDetail Draft.js content_state)
const incompleteArticleRaw = {
  rest_id: '1900000000000000104',
  core: { user_results: { result: { legacy: { screen_name: 'alice' } } } },
  legacy: { created_at: 'Thu Oct 11 13:00:00 +0000 2025', full_text: '' },
  article: {
    article_results: {
      result: {
        rest_id: 'art_777',
        title: 'Local-First Archiving Guide',
        preview_text: 'Short preview only...',
        cover_media: { media_info: { original_img_url: 'https://pbs.twimg.com/media/CoverArt.png', original_img_width: 1600, original_img_height: 900 } },
      },
    },
  },
};

const fullArticleDetailRaw = {
  rest_id: '1900000000000000104',
  core: { user_results: { result: { legacy: { screen_name: 'alice' } } } },
  legacy: { created_at: 'Thu Oct 11 13:00:00 +0000 2025', full_text: '' },
  article: {
    article_results: {
      result: {
        rest_id: 'art_777',
        title: 'Local-First Archiving Guide',
        preview_text: 'Short preview only...',
        cover_media: { media_info: { original_img_url: 'https://pbs.twimg.com/media/CoverArt.png' } },
        media_entities: [
          {
            media_id: 'm_img_1',
            media_info: { original_img_url: 'https://pbs.twimg.com/media/InlineChart.jpg', original_img_width: 1200, original_img_height: 800 },
          },
          {
            media_id: 'm_vid_2',
            media_info: {
              __typename: 'ApiVideo',
              preview_image: { original_img_url: 'https://pbs.twimg.com/media/VidPoster.jpg' },
              variants: [
                { content_type: 'video/mp4', bitrate: 1500000, url: 'https://video.twimg.com/vid/1280x720/inline.mp4' },
              ],
            },
          },
        ],
        content_state: {
          blocks: [
            { type: 'header-two', text: '1. Architecture' },
            { type: 'unstyled', text: 'Everything runs on 127.0.0.1.' },
            { type: 'blockquote', text: 'Never upload cookies.' },
            { type: 'atomic', text: ' ', entityRanges: [{ key: 0, offset: 0, length: 1 }] },
            { type: 'atomic', text: ' ', entityRanges: [{ key: 1, offset: 0, length: 1 }] },
            { type: 'atomic', text: ' ', entityRanges: [{ key: 2, offset: 0, length: 1 }] },
            { type: 'unordered-list-item', text: 'Zero dependencies' },
          ],
          entityMap: [
            { key: '0', value: { type: 'MEDIA', data: { mediaItems: [{ mediaId: 'm_img_1' }] } } },
            { key: '1', value: { type: 'MEDIA', data: { mediaItems: [{ mediaId: 'm_vid_2' }] } } },
            { key: '2', value: { type: 'MARKDOWN', data: { markdown: 'python serve.py' } } },
          ],
        },
      },
    },
  },
};

// 6. Simulate full GraphQL sniffing flow for Profile
state.username = 'alice';
processCapturedGraphQL(
  'https://x.com/i/api/graphql/abc/UserByScreenName?variables=%7B%22screen_name%22%3A%22alice%22%7D',
  'GET',
  { authorization: 'Bearer test' },
  JSON.stringify({ data: { user: { result: { rest_id: '42', legacy: { screen_name: 'alice', statuses_count: 150 } } } } })
);
assert.equal(state.userId, '42');
assert.equal(state.expectedPostCount, 150);

const timelineResp = {
  data: {
    user: {
      result: {
        timeline_v2: {
          timeline: {
            instructions: [
              {
                entries: [
                  { content: { itemContent: { tweet_results: { result: richTweetRaw } } } },
                  { content: { itemContent: { tweet_results: { result: repostRaw } } } },
                  // Conversation module containing a FOREIGN parent tweet with an image + Alice's reply!
                  // Foreign parent tweet MUST be filtered out so it never pollutes counts or own media!
                  {
                    content: {
                      items: [
                        {
                          item: {
                            itemContent: {
                              tweet_results: {
                                result: {
                                  rest_id: '1777777777777777999',
                                  core: { user_results: { result: { rest_id: '99999', legacy: { screen_name: 'stranger_dev' } } } },
                                  legacy: {
                                    created_at: 'Thu Oct 11 11:30:00 +0000 2025',
                                    full_text: 'Stranger parent tweet that must be ignored',
                                    extended_entities: { media: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/StrangerPhoto.jpg' }] },
                                  },
                                },
                              },
                            },
                          },
                        },
                        { item: { itemContent: { tweet_results: { result: replyRaw } } } },
                      ],
                    },
                  },
                  { content: { itemContent: { tweet_results: { result: incompleteArticleRaw } } } },
                  { content: { cursorType: 'Bottom', value: 'CURSOR_PAGE_2' } },
                ],
              },
            ],
          },
        },
      },
    },
  },
};

processCapturedGraphQL(
  'https://x.com/i/api/graphql/xyz/UserTweets?variables=%7B%22userId%22%3A%2242%22%2C%22count%22%3A20%7D',
  'GET',
  { authorization: 'Bearer test', 'x-csrf-token': 'tok' },
  JSON.stringify(timelineResp)
);

// Verify strict owner filter rejected the stranger's parent tweet!
assert.equal(state.profileItems.size, 4);
assert.equal(state.profileItems.has('1777777777777777999'), false);
assert.equal(state.filteredOthersCount, 1);

// Verify exact mutually-exclusive category counts: 1 post + 1 reply + 1 repost + 1 article = 4
const catCounts = getProfileCategoryCounts();
assert.equal(catCounts.post, 1);
assert.equal(catCounts.reply, 1);
assert.equal(catCounts.repost, 1);
assert.equal(catCounts.article, 1);
assert.equal(catCounts.total, 4);
assert.equal(catCounts.ownPhotos, 2); // richTweet photo + article cover (NO stranger photo, NO repost media, NO quoted photo!)
assert.equal(catCounts.ownVideos, 1); // richTweet video
assert.equal(catCounts.quotedMedia, 1); // carol's quoted photo tracked separately!

assert.equal(state.profileItems.get('1900000000000000104').article_incomplete, true);
assert.equal(state.gqlTemplates.posts.lastCursor, 'CURSOR_PAGE_2');
assert.equal(state.gqlTemplates.posts.hasNextPage, true);

// Test cursor pagination URL builder
const nextUrl = buildPagedUrl(state.gqlTemplates.posts.url, 'CURSOR_PAGE_2');
assert.ok(nextUrl.includes('CURSOR_PAGE_2'));
const resetUrl = buildPagedUrl(nextUrl, null);
assert.ok(!resetUrl.includes('CURSOR_PAGE_2'));

// Passive hydration via TweetDetail upgrades the incomplete article
processCapturedGraphQL(
  'https://x.com/i/api/graphql/det/TweetDetail?variables=%7B%22focalTweetId%22%3A%221900000000000000104%22%7D',
  'GET',
  { authorization: 'Bearer test' },
  JSON.stringify({
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [
          { entries: [{ content: { itemContent: { tweet_results: { result: fullArticleDetailRaw } } } }] },
        ],
      },
    },
  })
);
const hydratedArt = state.profileItems.get('1900000000000000104');
assert.equal(hydratedArt.article_incomplete, undefined);
assert.equal(hydratedArt.blocks.length, 7);
assert.equal(hydratedArt.media.length, 3); // cover + inline img + inline video
assert.equal(hydratedArt.blocks[3].type, 'media');
assert.equal(hydratedArt.media[hydratedArt.blocks[3].media_index].sizes.orig, 'https://pbs.twimg.com/media/InlineChart?format=jpg&name=orig');
assert.equal(hydratedArt.blocks[4].type, 'media');
assert.equal(hydratedArt.media[hydratedArt.blocks[4].media_index].type, 'video');
assert.equal(hydratedArt.blocks[5].type, 'code');
assert.equal(hydratedArt.blocks[5].text, 'python serve.py');

// Profile filtering: default (posts=true, articles=true, replies=false, reposts=false) -> exact 2 items
state.opts.posts = true;
state.opts.articles = true;
state.opts.reposts = false;
state.opts.replies = false;
const pPayloadDefault = buildManifestPayload('profile').payload;
assert.equal(pPayloadDefault.platform, 'x');
assert.equal(pPayloadDefault.schema_version, 3);
assert.equal(pPayloadDefault.posts.length, 2); // richTweet + article

// Enable reposts & replies -> all 4 included
state.opts.reposts = true;
state.opts.replies = true;
const pPayloadAll = buildManifestPayload('profile').payload;
assert.equal(pPayloadAll.posts.length, 4);

// 7. Strict Bookmark Folder Isolation
processCapturedGraphQL(
  'https://x.com/i/api/graphql/bmf/BookmarkFoldersSlice?variables=%7B%7D',
  'GET',
  {},
  JSON.stringify({ data: { viewer: { user_results: { result: { bookmark_collections_slice: { items: [{ id: '111', name: 'AI Papers' }, { id: '222', name: 'Design' }] } } } } } })
);

mockLocation.pathname = '/i/bookmarks/111';
processCapturedGraphQL(
  'https://x.com/i/api/graphql/bmt/BookmarkFolderTimeline?variables=%7B%22bookmark_collection_id%22%3A%22111%22%7D',
  'GET',
  {},
  JSON.stringify({ data: { bookmark_collection_timeline: { timeline: { instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: richTweetRaw } } } }] }] } } } })
);

mockLocation.pathname = '/i/bookmarks/222';
processCapturedGraphQL(
  'https://x.com/i/api/graphql/bmt/BookmarkFolderTimeline?variables=%7B%22bookmark_collection_id%22%3A%22222%22%7D',
  'GET',
  {},
  JSON.stringify({ data: { bookmark_collection_timeline: { timeline: { instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: fullArticleDetailRaw } } } }] }] } } } })
);

// Inside folder 111 -> current scope MUST contain ONLY folder 111's tweet
mockLocation.pathname = '/i/bookmarks/111';
const cur111 = getBookmarkItemsForSend('current');
assert.equal(cur111.size, 1);
assert.ok(cur111.has('1900000000000000101'));
assert.equal(cur111.get('1900000000000000101').collection_name, 'AI Papers');

// All cached scope contains both folders cleanly tagged
const allBm = getBookmarkItemsForSend('all_cached');
assert.equal(allBm.size, 2);
assert.equal(allBm.get('1900000000000000104').collection_name, 'Design');

// 7b. New 2026 History -> Likes (/i/history/likes) strict isolation
mockLocation.pathname = '/i/history/likes';
processCapturedGraphQL(
  'https://x.com/i/api/graphql/T3d9d/Likes?variables=%7B%22userId%22%3A%221325252419408818177%22%2C%22count%22%3A20%7D',
  'GET',
  {},
  JSON.stringify({ data: { user: { result: { timeline: { timeline: { instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: replyRaw } } } }] }] } } } } } })
);
const curLikes = getBookmarkItemsForSend('current');
assert.equal(curLikes.size, 1);
assert.ok(curLikes.has('1900000000000000103'));
assert.equal(curLikes.get('1900000000000000103').collection_name, 'likes');
state.activeCard = 'bookmarks';
state.bookmarkSendScope = 'current';
const likesPayload = buildManifestPayload('bookmarks').payload;
assert.equal(likesPayload.archive_mode, 'likes');
assert.equal(likesPayload.username, 'likes');
assert.ok(likesPayload.posts[0].sources.includes('like'));
state.activeCard = 'profile';

// 8. Rate-limit header wait computation
const futureEpochSec = Math.floor(Date.now() / 1000) + 45;
const waitMs = computeRateLimitWaitMs(1, { headers: new Headers({ 'x-rate-limit-reset': String(futureEpochSec) }) });
assert.ok(waitMs >= 40000 && waitMs <= 55000, `Unexpected waitMs=${waitMs}`);

// 9. Verify UI creation & updateUI on both Profile and Bookmarks cards (with mock DOM)
const makeMockEl = () => {
  const el = {
    style: {},
    dataset: {},
    textContent: '',
    innerHTML: '',
    title: '',
    value: '',
    checked: false,
    disabled: false,
    appendChild() {},
    append() {},
    addEventListener() {},
    click() {},
  };
  return el;
};
const domSandbox = {
  console,
  URL,
  URLSearchParams,
  Headers: globalThis.Headers,
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 0,
  localStorage: { getItem: () => null, setItem: () => {} },
  navigator: { language: 'zh-CN' },
  location: { pathname: '/alice', origin: 'https://x.com', href: 'https://x.com/alice' },
  document: {
    cookie: 'ct0=abc123',
    body: makeMockEl(),
    createElement: () => makeMockEl(),
    addEventListener: () => {},
  },
  fetch: async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    text: async () => JSON.stringify({ data: {} }),
    clone() { return this; },
  }),
  XMLHttpRequest: function () {},
  __X_ARCHIVER_EXPOSE__: (api) => { domSandbox.__api = api; },
};
domSandbox.XMLHttpRequest.prototype = { open() {}, setRequestHeader() {}, send() {}, addEventListener() {} };
domSandbox.window = domSandbox;
domSandbox.globalThis = domSandbox;
vm.createContext(domSandbox);
vm.runInContext(src, domSandbox);
assert.ok(domSandbox.__api, 'DOM sandbox did not expose API');
// Trigger profile UI + switch to bookmarks UI
domSandbox.__api.state.activeCard = 'bookmarks';
domSandbox.location.pathname = '/i/bookmarks';
domSandbox.__api.processCapturedGraphQL(
  'https://x.com/i/api/graphql/bm/Bookmarks?variables=%7B%7D',
  'GET',
  {},
  JSON.stringify({ data: { bookmark_timeline_v2: { timeline: { instructions: [{ entries: [{ content: { itemContent: { tweet_results: { result: richTweetRaw } } } }] }] } } } })
);
assert.equal(domSandbox.__api.state.bookmarkBuckets.get('all_bookmarks').items.size, 1);

// Dump generated Schema v3 profile manifest so Python test can push it to real serve.py!
fs.writeFileSync(outJsonPath, JSON.stringify(pPayloadAll, null, 2), 'utf8');
console.log('X_USERSCRIPT_TEST_OK');
"""


class TestXUserscript(unittest.TestCase):
    def test_syntax_and_full_logic_and_hub_integration(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")

        # 1. Syntax check
        chk = subprocess.run([node, "--check", str(USERSCRIPT_PATH)], capture_output=True, text=True)
        self.assertEqual(chk.returncode, 0, f"x-archiver.user.js syntax error:\n{chk.stderr}")

        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            harness = td_path / "run_x_tests.mjs"
            out_manifest = td_path / "generated_x_manifest.json"
            harness.write_text(NODE_TEST_SCRIPT, encoding="utf-8")

            run = subprocess.run(
                [node, str(harness), str(USERSCRIPT_PATH), str(out_manifest)],
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            self.assertEqual(
                run.returncode,
                0,
                f"Node x-archiver tests failed:\nSTDOUT:\n{run.stdout}\nSTDERR:\n{run.stderr}",
            )
            self.assertIn("X_USERSCRIPT_TEST_OK", run.stdout)
            self.assertTrue(out_manifest.is_file())

            # 2. Push the real userscript-generated Schema v3 payload into serve.py v3.0
            payload = json.loads(out_manifest.read_text(encoding="utf-8"))
            self.assertEqual(payload["platform"], "x")
            self.assertEqual(payload["schema_version"], 3)
            self.assertEqual(payload["post_count"], 4)

            httpd = ThreadingHTTPServer(("127.0.0.1", 0), serve.build_handler(0))
            port = httpd.server_address[1]
            httpd.RequestHandlerClass = serve.build_handler(port)
            th = threading.Thread(target=httpd.serve_forever, daemon=True)
            th.start()
            try:
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/manifest",
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json", "Origin": "https://x.com"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    res = json.loads(resp.read().decode("utf-8"))
                    self.assertTrue(res["ok"])
                    self.assertEqual(res["platform"], "x")
                    self.assertEqual(res["post_count"], 4)
            finally:
                httpd.shutdown()
                httpd.server_close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
