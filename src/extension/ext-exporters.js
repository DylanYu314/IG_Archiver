/**
 * Media Manifest Hub — Pure-JS Offline Document & Reader Exporters (MV3 Extension)
 *
 * Zero external dependencies. Produces Markdown, JSON, and self-contained offline
 * HTML readers aligned with the Python download engines, ready to save directly
 * via `chrome.downloads.download()` in Pure Extension Standalone Mode.
 */
(function (root) {
  'use strict';

  function sanitizeSegment(raw, fallback = 'untitled', maxLen = 72) {
    let cleaned = String(raw || '')
      .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
      .replace(/[<>:"/\\|?*\x00-\x1f\x7f~]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '')
      .slice(0, maxLen)
      .trim()
      .replace(/^\.+|\.+$/g, '')
      .trim();
    if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(cleaned)) {
      cleaned = `_${cleaned}`;
    }
    return cleaned;
  }

  function sanitizeLedgerSlug(raw, maxLen = 36) {
    return String(raw || '')
      .trim()
      .replace(/[<>:"/\\|?*\x00-\x1f\s]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[ ._]+|[ ._]+$/g, '')
      .slice(0, maxLen)
      .replace(/^[ ._]+|[ ._]+$/g, '');
  }

  function buildSmartLedgerFilename(platform, manifest) {
    const rawPlat = String(platform || manifest?.platform || 'instagram').trim().toLowerCase();
    const plat = rawPlat === 'ig' ? 'instagram' : rawPlat === 'twitter' ? 'x' : rawPlat === 'pin' ? 'pinterest' : rawPlat;
    const shortPlat = plat === 'instagram' ? 'ig' : plat;
    const user = String(manifest?.username || `${shortPlat}_user`);
    const safeUser = sanitizeLedgerSlug(user, 32) || `${shortPlat}_user`;
    const mode = String(manifest?.archive_mode || '').trim().toLowerCase();
    const posts = Array.isArray(manifest?.posts) ? manifest.posts : [];

    if (plat === 'instagram') {
      const isSaved =
        mode === 'saved' ||
        (posts.length > 0 &&
          posts.every((p) => {
            const s = Array.isArray(p?.sources) ? p.sources : [];
            return s.includes('saved') && !s.includes('post') && !s.includes('reel');
          }));
      if (isSaved) {
        const cols = Array.from(new Set(posts.map((p) => String(p?.collection_name || '').trim()).filter(Boolean)));
        if (cols.length === 1) {
          const cs = sanitizeLedgerSlug(cols[0], 32);
          if (cs) return `ig_${safeUser}_saved_${cs}_ledger.json`;
        }
        return `ig_${safeUser}_saved_ledger.json`;
      }
      return `ig_${safeUser}_ledger.json`;
    }

    if (plat === 'x') {
      if (mode === 'likes') {
        return ['likes', 'x_likes'].includes(safeUser.toLowerCase()) ? 'x_likes_ledger.json' : `x_${safeUser}_likes_ledger.json`;
      }
      if (mode === 'bookmarks' || mode === 'bookmark' || mode === 'saved') {
        const cols = Array.from(
          new Set(
            posts
              .map((p) => String(p?.collection_name || p?.folder_name || '').trim())
              .filter((c) => c && c.toLowerCase() !== 'all_bookmarks')
          )
        );
        if (cols.length === 1) {
          const cs = sanitizeLedgerSlug(cols[0], 32);
          if (cs) return `x_bookmarks_${cs}_ledger.json`;
        }
        return ['bookmarks', 'all_bookmarks'].includes(safeUser.toLowerCase())
          ? 'x_bookmarks_ledger.json'
          : `x_${safeUser}_bookmarks_ledger.json`;
      }
      return `x_${safeUser}_ledger.json`;
    }

    if (plat === 'pinterest') {
      const boards = new Set();
      for (const p of posts) {
        const bp = Array.isArray(p?.board_path) && p.board_path.length > 0
          ? p.board_path.join('_')
          : String(p?.board_name || p?.collection_name || '');
        if (bp.trim()) boards.add(bp.trim());
      }
      if (boards.size === 1) {
        const bs = sanitizeLedgerSlug(Array.from(boards)[0], 36);
        if (bs) return `pinterest_${safeUser}_${bs}_ledger.json`;
      }
      return `pinterest_${safeUser}_ledger.json`;
    }

    if (plat === 'pixiv') {
      if (mode === 'bookmarks' || safeUser.toLowerCase() === 'bookmarks') {
        return safeUser.toLowerCase() === 'bookmarks' ? 'pixiv_bookmarks_ledger.json' : `pixiv_${safeUser}_bookmarks_ledger.json`;
      }
      return `pixiv_${safeUser}_ledger.json`;
    }

    return `${shortPlat}_${safeUser}_ledger.json`;
  }

  function formatUtcDate(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return 'no_date';
    const d = new Date(ts * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }

  function formatUtcStamp(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return 'no_date';
    const d = new Date(ts * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}_${pad(d.getUTCHours())}-${pad(d.getUTCMinutes())}-${pad(d.getUTCSeconds())}_UTC`;
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function encodeRelPath(rel) {
    return String(rel || '')
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
  }

  function getPostId(p) {
    return String(p?.shortcode || p?.id || '');
  }

  function isXArticlePost(p) {
    if (!p) return false;
    return (
      String(p.category || '').toLowerCase() === 'article' ||
      String(p.product_type || '').toLowerCase() === 'article' ||
      (Array.isArray(p.blocks) && p.blocks.length > 0) ||
      (Array.isArray(p.article_blocks) && p.article_blocks.length > 0)
    );
  }

  function resolveXArticleDirName(p) {
    const code = getPostId(p);
    const dateStr = formatUtcDate(p?.taken_at);
    const text = String(p?.text || p?.caption || '').trim();
    const title = String(p?.title || p?.article_title || text.split('\n')[0] || `Article ${code}`).trim();
    return `${dateStr}_${code}_${sanitizeSegment(title, 'article', 48)}`;
  }

  function isPixivBookmarksManifest(manifest) {
    const mode = String(manifest?.archive_mode || '').toLowerCase();
    const user = String(manifest?.username || '').toLowerCase();
    return mode === 'bookmarks' || user.startsWith('bookmarks_');
  }

  function buildPixivWorkPrefix(p, manifest) {
    const wid = getPostId(p);
    const dateStr = formatUtcDate(p?.taken_at);
    if (!isPixivBookmarksManifest(manifest)) {
      return `${dateStr}_${wid}`;
    }
    const authorId = String(p?.author_id || '').replace(/\D+/g, '').trim();
    const rawAuthor = String(p?.original_author || p?.owner_username || '').trim();
    const authorSlug = rawAuthor ? sanitizeSegment(rawAuthor, '', 32) : '';
    const parts = [];
    if (authorId) parts.push(authorId);
    if (authorSlug) parts.push(authorSlug);
    parts.push(dateStr, wid);
    return parts.join('_');
  }

  function resolvePixivMangaDirName(p, manifest) {
    const prefix = buildPixivWorkPrefix(p, manifest);
    const rawTitle = String(p?.title || '').trim();
    const titleSlug = rawTitle ? sanitizeSegment(rawTitle, '', 36) : '';
    return titleSlug ? `${prefix}_${titleSlug}` : prefix;
  }

  function resolvePixivNovelDirName(p, manifest) {
    const rawId = getPostId(p).replace(/^novel_/, '');
    const dateStr = formatUtcDate(p?.taken_at);
    const title = String(p?.title || `Novel ${rawId}`).trim();
    let prefix = `${dateStr}_${rawId}`;
    if (isPixivBookmarksManifest(manifest)) {
      const authorId = String(p?.author_id || '').replace(/\D+/g, '').trim();
      const rawAuthor = String(p?.original_author || p?.owner_username || '').trim();
      const authorSlug = rawAuthor ? sanitizeSegment(rawAuthor, '', 32) : '';
      const parts = [];
      if (authorId) parts.push(authorId);
      if (authorSlug) parts.push(authorSlug);
      parts.push(dateStr, rawId);
      prefix = parts.join('_');
    }
    return `${prefix}_${sanitizeSegment(title, 'novel', 48)}`;
  }

  function relPathBetween(fromDir, targetRelPath) {
    const fromParts = String(fromDir || '').split('/').filter(Boolean);
    const toParts = String(targetRelPath || '').split('/').filter(Boolean);
    let common = 0;
    while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) {
      common += 1;
    }
    const ups = Array(fromParts.length - common).fill('..');
    const rest = toParts.slice(common);
    const joined = [...ups, ...rest].join('/');
    return joined.startsWith('..') ? encodeRelPath(joined) : `./${encodeRelPath(joined)}`;
  }

  function renderSimpleGalleryHtml(platform, account, items, lang = 'en') {
    const initLang = lang === 'zh' ? 'zh' : 'en';
    const titlePrefix = platform === 'instagram' ? '📷 Instagram' : '📌 Pinterest';
    const safeJson = JSON.stringify({ platform, account, items }).replace(/</g, '\\u003c');
    return `<!doctype html>
<html lang="${initLang}"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escHtml(titlePrefix)} — ${escHtml(account)}</title>
<style>
  :root{--bg:#0b1120;--panel:#0f172a;--card:#111827;--text:#e2e8f0;--muted:#94a3b8;--border:#1e293b;--accent:#0284c7}
  body.light{--bg:#f1f5f9;--panel:#ffffff;--card:#ffffff;--text:#0f172a;--muted:#64748b;--border:#cbd5e1;--accent:#0284c7}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans SC",sans-serif}
  header{position:sticky;top:0;z-index:20;background:var(--panel);border-bottom:1px solid var(--border);padding:10px 16px;display:flex;flex-wrap:wrap;align-items:center;gap:8px}
  header h1{margin:0;font-size:15.5px;margin-right:auto}
  button,select,input[type="search"]{background:var(--card);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:5px 10px;font-size:12.5px;cursor:pointer}
  input[type="search"]{cursor:text;min-width:165px}button.active{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
  .stats{font-size:12px;color:var(--muted)}
  main.grid{max-width:1360px;margin:16px auto;padding:0 16px 40px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:13px}
  main.list{max-width:820px;margin:16px auto;padding:0 16px 40px;display:flex;flex-direction:column;gap:14px}
  .tile{background:var(--card);border:1px solid var(--border);border-radius:11px;overflow:hidden;display:flex;flex-direction:column;transition:border-color .14s}.tile:hover{border-color:var(--accent)}
  .thumb{position:relative;aspect-ratio:1/1;background:#020617;cursor:pointer;overflow:hidden}
  main.list .thumb{aspect-ratio:auto;max-height:70vh;display:flex;justify-content:center}
  .thumb img,.thumb video{width:100%;height:100%;object-fit:cover;display:block}
  main.list .thumb img,main.list .thumb video{width:auto;max-width:100%;max-height:68vh;object-fit:contain}
  .badges{position:absolute;top:7px;right:7px;display:flex;gap:4px}.badge{background:rgba(0,0,0,.78);color:#fff;font-size:10.5px;font-weight:600;padding:2px 6px;border-radius:5px}
  .meta{padding:9px 11px;display:flex;flex-direction:column;gap:4px}.title{font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  main.list .title{white-space:pre-wrap;font-weight:400;font-size:13.5px}
  .sub{font-size:11.5px;color:var(--muted);display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}.sub a{color:#38bdf8;text-decoration:none}
  #lb{position:fixed;inset:0;z-index:100;background:rgba(2,6,23,.92);display:none;align-items:center;justify-content:center;flex-direction:column;gap:10px;padding:20px}
  #lb.open{display:flex}#lbBody{display:flex;flex-direction:column;align-items:center;gap:10px;max-width:92vw;max-height:80vh;overflow:auto}
  #lbBody img,#lbBody video{width:auto;height:auto;max-width:90vw;max-height:76vh;object-fit:contain;border-radius:8px;background:#000}
  .lb-bar{display:flex;gap:10px;align-items:center;color:#cbd5e1;font-size:12.5px}
</style></head><body>
<header>
  <h1>${escHtml(titlePrefix)} · ${escHtml(account)}</h1>
  <button id="btnGrid" class="active" type="button"></button><button id="btnList" type="button"></button>
  <select id="sortSel"></select><select id="authorSel"></select><select id="groupSel"></select><select id="monthSel"></select>
  <input id="qBox" type="search"/><span id="statsEl" class="stats"></span>
  <button id="themeBtn" type="button">🌓</button><button id="langBtn" type="button"></button>
</header>
<main id="root" class="grid"></main>
<div id="lb"><div id="lbBody"></div><div class="lb-bar"><button id="lbPrev" type="button">←</button><span id="lbMeta"></span><button id="lbNext" type="button">→</button><button id="lbClose" type="button">✕</button></div></div>
<script>
const ARCHIVE=${safeJson};
const I18N={
  zh:{grid:'⊞ 网格',list:'☰ 列表',sNew:'最新发布优先',sOld:'最早发布优先',sAuthor:'按作者归类排序',sGroup:'按分组/画板排序',allAuthors:'全部作者',allGroups:'全部分组',allMonths:'全部日期',searchPh:'搜索文案 / 作者 / 分组 / ID...',stats:(v,t)=>v+' / '+t+' 项',orig:'原帖 ↗',langBtn:'EN'},
  en:{grid:'⊞ Grid',list:'☰ List',sNew:'Newest first',sOld:'Oldest first',sAuthor:'By Author (A→Z)',sGroup:'By Folder/Board (A→Z)',allAuthors:'All Authors',allGroups:'All Groups',allMonths:'All Dates',searchPh:'Search text / author / board / ID...',stats:(v,t)=>v+' / '+t+' items',orig:'Source ↗',langBtn:'中文'}
};
const state={lang:${JSON.stringify(initLang)},view:'grid',sort:'new',author:'',group:'',month:'',q:'',vis:[],lbIdx:-1};
const $=(s)=>document.querySelector(s),t=()=>I18N[state.lang]||I18N.en;
const enc=(p)=>'./'+String(p||'').split('/').map(encodeURIComponent).join('/');
const fmtDate=(ts)=>(typeof ts==='number'&&ts>0)?new Date(ts*1000).toISOString().slice(0,10):'';
function buildSelects(){
  const tr=t();$('#btnGrid').textContent=tr.grid;$('#btnList').textContent=tr.list;$('#qBox').placeholder=tr.searchPh;$('#langBtn').textContent=tr.langBtn;
  const sortSel=$('#sortSel');sortSel.innerHTML='';
  for(const [v,k] of [['new','sNew'],['old','sOld'],['author','sAuthor'],['group','sGroup']]){const o=document.createElement('option');o.value=v;o.textContent=tr[k];sortSel.appendChild(o);}
  sortSel.value=state.sort;
  const authors=new Map(),groups=new Map(),months=new Map();
  for(const it of ARCHIVE.items||[]){
    if(it.author)authors.set(it.author,(authors.get(it.author)||0)+1);
    if(it.group)groups.set(it.group,(groups.get(it.group)||0)+1);
    const ym=fmtDate(it.taken_at).slice(0,7);if(ym)months.set(ym,(months.get(ym)||0)+1);
  }
  const aSel=$('#authorSel');aSel.innerHTML='';const ao0=document.createElement('option');ao0.value='';ao0.textContent=tr.allAuthors+' ('+authors.size+')';aSel.appendChild(ao0);
  for(const a of Array.from(authors.keys()).sort((x,y)=>x.localeCompare(y))){const o=document.createElement('option');o.value=a;o.textContent=a+' ('+authors.get(a)+')';aSel.appendChild(o);}
  aSel.value=state.author;aSel.style.display=authors.size>0?'':'none';
  const gSel=$('#groupSel');gSel.innerHTML='';const go0=document.createElement('option');go0.value='';go0.textContent=tr.allGroups+' ('+groups.size+')';gSel.appendChild(go0);
  for(const g of Array.from(groups.keys()).sort((x,y)=>x.localeCompare(y))){const o=document.createElement('option');o.value=g;o.textContent=g+' ('+groups.get(g)+')';gSel.appendChild(o);}
  gSel.value=state.group;gSel.style.display=groups.size>0?'':'none';
  const mSel=$('#monthSel');mSel.innerHTML='';const mo0=document.createElement('option');mo0.value='';mo0.textContent=tr.allMonths;mSel.appendChild(mo0);
  for(const m of Array.from(months.keys()).sort().reverse()){const o=document.createElement('option');o.value=m;o.textContent=m+' ('+months.get(m)+')';mSel.appendChild(o);}
  mSel.value=state.month;
}
function render(){
  buildSelects();const q=state.q.trim().toLowerCase();
  const vis=(ARCHIVE.items||[]).filter(it=>{
    if(state.author&&it.author!==state.author)return false;
    if(state.group&&it.group!==state.group)return false;
    if(state.month&&fmtDate(it.taken_at).slice(0,7)!==state.month)return false;
    if(q){const hay=[it.id,it.author,it.group,it.title,it.text].join(' ').toLowerCase();if(!hay.includes(q))return false;}
    return true;
  });
  if(state.sort==='new')vis.sort((a,b)=>(b.taken_at||0)-(a.taken_at||0));
  else if(state.sort==='old')vis.sort((a,b)=>(a.taken_at||0)-(b.taken_at||0));
  else if(state.sort==='author')vis.sort((a,b)=>String(a.author||'').localeCompare(String(b.author||''))||(b.taken_at||0)-(a.taken_at||0));
  else if(state.sort==='group')vis.sort((a,b)=>String(a.group||'').localeCompare(String(b.group||''))||(b.taken_at||0)-(a.taken_at||0));
  state.vis=vis;$('#statsEl').textContent=t().stats(vis.length,(ARCHIVE.items||[]).length);
  const root=$('#root');root.className=state.view;root.innerHTML='';const frag=document.createDocumentFragment();
  vis.forEach((it,idx)=>{
    const card=document.createElement('div');card.className='tile';const files=it.files||[];
    if(files.length>0){
      const th=document.createElement('div');th.className='thumb';th.onclick=()=>openLb(idx);
      const f0=files[0],isVid=f0.type==='video'||/\\.(?:mp4|mov|webm)$/i.test(f0.rel||'');
      const el=document.createElement(isVid?'video':'img');el.src=enc(f0.rel);
      if(isVid){el.muted=true;el.preload='metadata';if(state.view==='list')el.controls=true;}else el.loading='lazy';
      th.appendChild(el);
      const bd=document.createElement('div');bd.className='badges';
      if(files.length>1){const s=document.createElement('span');s.className='badge';s.textContent=files.length+'p';bd.appendChild(s);}
      if(isVid){const s=document.createElement('span');s.className='badge';s.textContent='▶ Video';bd.appendChild(s);}
      th.appendChild(bd);card.appendChild(th);
    }
    const meta=document.createElement('div');meta.className='meta';
    const tl=document.createElement('div');tl.className='title';tl.textContent=it.title||it.text||it.id;
    const sub=document.createElement('div');sub.className='sub';
    const s1=document.createElement('span');s1.textContent=[it.author,it.group,fmtDate(it.taken_at)].filter(Boolean).join(' · ');sub.appendChild(s1);
    if(it.url){const a=document.createElement('a');a.href=it.url;a.target='_blank';a.rel='noreferrer';a.textContent=t().orig;sub.appendChild(a);}
    meta.append(tl,sub);card.appendChild(meta);frag.appendChild(card);
  });
  root.appendChild(frag);
}
function openLb(idx){
  if(idx<0||idx>=state.vis.length)return;state.lbIdx=idx;const it=state.vis[idx],body=$('#lbBody');body.innerHTML='';
  for(const f of it.files||[]){const isVid=f.type==='video'||/\\.(?:mp4|mov|webm)$/i.test(f.rel||'');const el=document.createElement(isVid?'video':'img');el.src=enc(f.rel);if(isVid){el.controls=true;el.autoplay=true;}body.appendChild(el);}
  $('#lbMeta').textContent=(idx+1)+' / '+state.vis.length+' · '+(it.author||it.id)+' · '+fmtDate(it.taken_at);$('#lb').classList.add('open');
}
$('#btnGrid').onclick=()=>{state.view='grid';$('#btnGrid').classList.add('active');$('#btnList').classList.remove('active');render();};
$('#btnList').onclick=()=>{state.view='list';$('#btnList').classList.add('active');$('#btnGrid').classList.remove('active');render();};
$('#sortSel').onchange=(e)=>{state.sort=e.target.value;render();};$('#authorSel').onchange=(e)=>{state.author=e.target.value;render();};
$('#groupSel').onchange=(e)=>{state.group=e.target.value;render();};$('#monthSel').onchange=(e)=>{state.month=e.target.value;render();};
$('#qBox').oninput=(e)=>{state.q=e.target.value;render();};$('#themeBtn').onclick=()=>document.body.classList.toggle('light');
$('#langBtn').onclick=()=>{state.lang=state.lang==='zh'?'en':'zh';render();};$('#lbClose').onclick=()=>$('#lb').classList.remove('open');
$('#lb').onclick=(e)=>{if(e.target.id==='lb')$('#lb').classList.remove('open');};
$('#lbPrev').onclick=()=>openLb((state.lbIdx-1+state.vis.length)%state.vis.length);$('#lbNext').onclick=()=>openLb((state.lbIdx+1)%state.vis.length);
document.addEventListener('keydown',(e)=>{if(!$('#lb').classList.contains('open'))return;if(e.key==='Escape')$('#lb').classList.remove('open');else if(e.key==='ArrowLeft')openLb((state.lbIdx-1+state.vis.length)%state.vis.length);else if(e.key==='ArrowRight')openLb((state.lbIdx+1)%state.vis.length);});
render();
</script></body></html>`;
  }

  function buildIgExports(manifest, fileMap, opts = {}) {
    if (!opts.save_captions) return [];
    const user = String(manifest.username || 'instagram_user');
    const posts = (manifest.posts || []).filter((p) => p.selected !== false);
    const lines = [
      `# @${user} — Instagram Captions Archive`,
      '',
      `> Exported by Media Manifest Hub (Browser Standalone Mode) · ${posts.length} posts`,
      '',
      '---',
      '',
    ];
    const galleryItems = [];
    for (const p of posts) {
      const code = getPostId(p);
      const dateStr = formatUtcDate(p.taken_at);
      const owner = String(p.owner_username || '').trim();
      const author = owner ? ` · @${owner}` : '';
      const col = p.collection_name ? ` · Collection: ${p.collection_name}` : '';
      const kind = (p.sources || []).includes('reel') ? 'reel' : 'p';
      const igUrl = `https://www.instagram.com/${kind}/${encodeURIComponent(code)}/`;
      lines.push(`## ${dateStr} · [${code}](${igUrl})${author}${col}`);
      lines.push('');
      const caption = String(p.caption || p.text || '').trim();
      if (caption) {
        lines.push(caption);
        lines.push('');
      }
      const files = fileMap.get(code) || [];
      for (const f of files) {
        const enc = encodeRelPath(f.relPath);
        if (f.mediaType === 'image') lines.push(`![${f.name}](./${enc})`);
        else lines.push(`- 🎬 [${f.name}](./${enc})`);
      }
      if (files.length > 0) {
        lines.push('');
        const srcs = Array.isArray(p.sources) ? p.sources : [];
        galleryItems.push({
          id: code,
          author: owner ? `@${owner}` : '',
          group: p.collection_name || (srcs.includes('reel') ? 'Reels' : srcs.includes('saved') ? 'Saved' : 'Posts'),
          taken_at: typeof p.taken_at === 'number' ? p.taken_at : 0,
          title: caption ? caption.split('\n')[0].slice(0, 80) : `@${owner || user} · ${code}`,
          text: caption,
          url: igUrl,
          files: files.map((f) => ({ rel: f.relPath, type: f.mediaType })),
        });
      }
      lines.push('---', '');
    }
    const lang = String(opts.lang || 'en').toLowerCase() === 'zh' ? 'zh' : 'en';
    return [
      { relPath: 'captions.md', mimeType: 'text/markdown;charset=utf-8', content: lines.join('\n') },
      { relPath: 'gallery.html', mimeType: 'text/html;charset=utf-8', content: renderSimpleGalleryHtml('instagram', user, galleryItems, lang) },
    ];
  }

  function buildXArticleBundle(post, files, defaultUser, mode) {
    const code = getPostId(post);
    const dateStr = formatUtcDate(post.taken_at);
    const author = String(post.original_author || post.owner_username || defaultUser);
    const postUrl = post.url || `https://x.com/${encodeURIComponent(author)}/status/${encodeURIComponent(code)}`;
    const text = String(post.text || post.caption || '').trim();
    const title = String(post.title || post.article_title || text.split('\n')[0] || `Article ${code}`).trim();
    const dirName = resolveXArticleDirName(post);
    const artDirRel = `articles/${dirName}`;
    const blocks = Array.isArray(post.blocks)
      ? post.blocks
      : Array.isArray(post.article_blocks)
        ? post.article_blocks
        : [];
    const mediaList = Array.isArray(post.media) ? post.media : [];

    // Build mediaIndex -> file entry map (supports explicit index, article/novel naming prefix, & legacy fallback)
    const mediaMap = new Map();
    files.forEach((f, fallbackIdx) => {
      let idx = typeof f.mediaIndex === 'number' ? f.mediaIndex : null;
      if (idx === null) {
        const fname = String(f?.name || String(f?.relPath || '').split('/').pop() || '');
        if (/^00_cover_/i.test(fname)) {
          idx = 0;
        } else {
          const mAsset = fname.match(/^(\d{2,})_asset_/i);
          if (mAsset) idx = Math.max(0, parseInt(mAsset[1], 10) - 1);
        }
      }
      if (idx === null) idx = fallbackIdx;
      mediaMap.set(idx, f);
    });

    const renderedIndices = new Set();
    const mdLines = [
      `# ${title}`,
      '',
      `- **Author:** @${author}`,
      `- **Date:** ${dateStr}`,
      `- **Original:** ${postUrl}`,
      '',
    ];
    const htmlParts = [
      `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>`,
      `<title>${escHtml(title)}</title>`,
      `<style>`,
      `body{margin:0;background:#0f172a;color:#e2e8f0;font:16px/1.8 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}`,
      `main{max-width:780px;margin:32px auto;padding:0 20px 60px}`,
      `h1{color:#f8fafc;font-size:28px;line-height:1.3;margin:0 0 12px}`,
      `h2{color:#f8fafc;font-size:21px;margin:28px 0 10px}`,
      `h3{color:#f1f5f9;font-size:18px;margin:22px 0 8px}`,
      `p{margin:0 0 14px;white-space:pre-wrap;word-break:break-word}`,
      `ul{margin:0 0 16px;padding-left:24px}li{margin:4px 0}`,
      `blockquote{border-left:3px solid #38bdf8;margin:16px 0;padding:8px 14px;color:#cbd5e1;background:#1e293b;border-radius:6px;white-space:pre-wrap}`,
      `pre{background:#020617;border:1px solid #1e293b;padding:14px;border-radius:8px;overflow:auto;font:13px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace}`,
      `figure{margin:18px 0;padding:0;display:flex;flex-direction:column;align-items:center}`,
      `img.natural,video.natural{width:auto;height:auto;max-width:100%;max-height:78vh;object-fit:contain;border-radius:8px;background:#020617}`,
      `.meta{color:#94a3b8;font-size:13px;margin-bottom:22px;padding-bottom:14px;border-bottom:1px solid #1e293b}`,
      `a{color:#38bdf8;text-decoration:none}a:hover{text-decoration:underline}`,
      `</style></head><body><main>`,
      `<h1>${escHtml(title)}</h1>`,
      `<div class="meta"><strong>@${escHtml(author)}</strong> · ${escHtml(dateStr)} · <a href="${escHtml(postUrl)}" target="_blank" rel="noreferrer">Open on X ↗</a></div>`,
    ];

    function appendMediaByIndex(mIdx, altOverride) {
      const f = mediaMap.get(mIdx);
      if (!f || !f.relPath) return;
      renderedIndices.add(mIdx);
      const href = relPathBetween(artDirRel, f.relPath);
      const alt = altOverride || f.name || 'media';
      if (f.mediaType === 'video') {
        mdLines.push(`- 🎬 [${f.name}](${href})`, '');
        htmlParts.push(`<figure><video class="natural" src="${escHtml(href)}" controls preload="metadata"></video></figure>`);
      } else {
        mdLines.push(`![${alt}](${href})`, '');
        htmlParts.push(`<figure><img class="natural" src="${escHtml(href)}" alt="${escHtml(alt)}" loading="lazy"/></figure>`);
      }
    }

    // 1. Render cover image at top if role === 'cover'
    mediaList.forEach((m, idx) => {
      if (m && m.role === 'cover' && mediaMap.has(idx)) {
        appendMediaByIndex(idx, 'Cover');
      }
    });

    // 2. Render structured blocks matching x-archiver.core.js schema
    if (blocks.length > 0) {
      let inList = false;
      for (const b of blocks) {
        const btype = String(b?.type || 'paragraph');
        const btxt = String(b?.text || '');
        if (inList && btype !== 'list_item' && btype !== 'unordered-list-item') {
          htmlParts.push('</ul>');
          mdLines.push('');
          inList = false;
        }

        if (btype === 'media' && typeof b.media_index === 'number') {
          appendMediaByIndex(b.media_index);
        } else if (btype === 'image' && (typeof b.media_index === 'number' || b.localName || b.url)) {
          if (typeof b.media_index === 'number') {
            appendMediaByIndex(b.media_index, b.caption);
          } else {
            const src = b.localName ? `./assets/${encodeURIComponent(b.localName)}` : b.url;
            mdLines.push(`![${b.caption || 'image'}](${src})`, '');
            htmlParts.push(`<figure><img class="natural" src="${escHtml(src)}" alt="${escHtml(b.caption || '')}" loading="lazy"/></figure>`);
          }
        } else if (btype === 'heading' || btype === 'heading1' || btype === 'heading2' || btype === 'heading3' || btype === 'header-one' || btype === 'header-two' || btype === 'header-three') {
          let lvl = typeof b.level === 'number' && b.level >= 1 && b.level <= 4 ? b.level : 2;
          if (btype === 'heading1' || btype === 'header-one') lvl = 1;
          else if (btype === 'heading3' || btype === 'header-three') lvl = 3;
          mdLines.push(`${'#'.repeat(lvl)} ${btxt.trim()}`, '');
          const htag = `h${Math.min(3, Math.max(2, lvl))}`;
          htmlParts.push(`<${htag}>${escHtml(btxt)}</${htag}>`);
        } else if (btype === 'quote' || btype === 'blockquote') {
          for (const ln of btxt.split('\n')) mdLines.push(ln.trim() ? `> ${ln}` : '>');
          mdLines.push('');
          htmlParts.push(`<blockquote>${escHtml(btxt)}</blockquote>`);
        } else if (btype === 'code') {
          mdLines.push('```', btxt, '```', '');
          htmlParts.push(`<pre><code>${escHtml(btxt)}</code></pre>`);
        } else if (btype === 'list_item' || btype === 'unordered-list-item') {
          if (!inList) {
            htmlParts.push('<ul>');
            inList = true;
          }
          mdLines.push(`- ${btxt}`);
          htmlParts.push(`<li>${escHtml(btxt)}</li>`);
        } else if (btxt.trim()) {
          mdLines.push(btxt, '');
          htmlParts.push(`<p>${escHtml(btxt)}</p>`);
        }
      }
      if (inList) {
        htmlParts.push('</ul>');
        mdLines.push('');
      }
    } else if (text && !/^https?:\/\/x\.com\/i\/article\/\d+$/i.test(text)) {
      mdLines.push(text, '');
      htmlParts.push(`<p>${escHtml(text)}</p>`);
    }

    // 3. Append any remaining downloaded media not placed inline
    const sortedRemaining = Array.from(mediaMap.keys()).sort((a, b) => a - b);
    for (const idx of sortedRemaining) {
      if (!renderedIndices.has(idx)) {
        appendMediaByIndex(idx);
      }
    }

    htmlParts.push('</main></body></html>');

    const docs = [
      {
        relPath: `${artDirRel}/article.md`,
        mimeType: 'text/markdown;charset=utf-8',
        content: mdLines.join('\n'),
      },
    ];
    if (mode === 'html') {
      docs.push({
        relPath: `${artDirRel}/index.html`,
        mimeType: 'text/html;charset=utf-8',
        content: htmlParts.join('\n'),
      });
    }
    return { artDirRel, docs };
  }

  function buildXExports(manifest, fileMap, opts = {}) {
    const mode = String(opts.export_mode || 'html').toLowerCase();
    if (mode === 'media') return [];
    const user = String(manifest.username || 'x_user');
    const posts = (manifest.posts || []).filter((p) => p.selected !== false);
    const outFiles = [];

    // 1. timeline.md
    const mdLines = [
      `# @${user} — X / Twitter Timeline Archive`,
      '',
      `> Exported by Media Manifest Hub · ${posts.length} posts`,
      '',
      '---',
      '',
    ];

    const htmlCards = [];
    const monthCounts = new Map();
    const authorCounts = new Map();
    for (const p of posts) {
      const code = getPostId(p);
      const dateStr = formatUtcDate(p.taken_at);
      const ym = /^\d{4}-\d{2}/.test(dateStr) ? dateStr.slice(0, 7) : 'unknown';
      monthCounts.set(ym, (monthCounts.get(ym) || 0) + 1);

      const art = isXArticlePost(p);
      const isRt = p.category === 'repost' || !!p.is_repost;
      const isRep = p.category === 'reply' || (!isRt && !!p.is_reply);
      const qObj = p.quoted_post && typeof p.quoted_post === 'object' ? p.quoted_post : null;
      const cat = art ? 'article' : isRt ? 'repost' : isRep ? 'reply' : 'post';

      const author = String(p.original_author || p.owner_username || user);
      authorCounts.set(author, (authorCounts.get(author) || 0) + 1);
      const postUrl = p.url || `https://x.com/${encodeURIComponent(author)}/status/${encodeURIComponent(code)}`;
      const text = String(p.text || p.caption || '').trim();
      const colName = String(p.collection_name || p.folder_name || '').trim();
      const files = fileMap.get(code) || [];
      const ownFiles = files.filter((f) => !f.fromQuote);
      const quoteFiles = files.filter((f) => !!f.fromQuote);
      const isQuote = Boolean(p.is_quote || (qObj && (qObj.text || qObj.author || quoteFiles.length > 0)));
      let articleReaderRel = '';

      if (art) {
        const builtArt = buildXArticleBundle(p, files, user, mode);
        for (const d of builtArt.docs) outFiles.push(d);
        if (mode === 'html') {
          articleReaderRel = encodeRelPath(`${builtArt.artDirRel}/index.html`);
        }
      }

      const metaBits = [`**@${author}**`, dateStr, `[${code}](${postUrl})`];
      if (isRt) metaBits.push(`🔁 Repost by @${p.reposted_by || user}`);
      if (isRep) metaBits.push('💬 Reply');
      if (isQuote) metaBits.push('❝ Quote');
      if (art) metaBits.push('📰 Article');
      if (colName) metaBits.push(`📁 \`${colName}\``);
      mdLines.push(`## ${metaBits.join(' · ')}`, '');
      if (p.title) mdLines.push(`### ${p.title}`, '');
      if (articleReaderRel) mdLines.push(`- 📖 [Open Offline Article Reader](./${articleReaderRel})`, '');
      if (text) mdLines.push(text, '');
      if (ownFiles.length > 0 && !art) {
        for (const f of ownFiles) {
          const enc = encodeRelPath(f.relPath);
          if (f.mediaType === 'image') mdLines.push(`![${f.name}](./${enc})`);
          else mdLines.push(`- 🎬 [${f.name}](./${enc})`);
        }
        mdLines.push('');
      }
      if (qObj && (qObj.text || qObj.author || quoteFiles.length > 0)) {
        const qAuth = qObj.author || 'unknown';
        const qTxt = String(qObj.text || '');
        mdLines.push(`> **Quoted @${qAuth}:**${qTxt ? ` ${qTxt.replace(/\n/g, '\n> ')}` : ''}`);
        for (const f of quoteFiles) {
          const enc = encodeRelPath(f.relPath);
          if (f.mediaType === 'image') mdLines.push(`> ![${f.name}](./${enc})`);
          else mdLines.push(`> - 🎬 [${f.name}](./${enc})`);
        }
        mdLines.push('');
      }
      mdLines.push('---', '');

      htmlCards.push({
        id: code,
        takenAt: typeof p.taken_at === 'number' ? p.taken_at : 0,
        date: dateStr,
        ym,
        cat,
        isRt,
        isRep,
        isQuote,
        art,
        colName,
        author,
        title: p.title || '',
        url: postUrl,
        articleHref: articleReaderRel,
        text,
        quoteAuthor: qObj?.author || '',
        quoteText: qObj?.text || '',
        ownFiles: ownFiles.map((f) => ({ rel: encodeRelPath(f.relPath), type: f.mediaType, name: f.name })),
        quoteFiles: quoteFiles.map((f) => ({ rel: encodeRelPath(f.relPath), type: f.mediaType, name: f.name })),
      });
    }

    outFiles.push({ relPath: 'timeline.md', mimeType: 'text/markdown;charset=utf-8', content: mdLines.join('\n') });

    if (mode === 'html') {
      const monthOptionsHtml = Array.from(monthCounts.entries())
        .sort((a, b) => b[0].localeCompare(a[0]))
        .map(([ym, cnt]) => `<option value="${escHtml(ym)}">${escHtml(ym)} (${cnt})</option>`)
        .join('');
      const authorOptionsHtml = Array.from(authorCounts.entries())
        .sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()))
        .map(([au, cnt]) => `<option value="${escHtml(au.toLowerCase())}">@${escHtml(au)} (${cnt})</option>`)
        .join('');
      const safeJson = JSON.stringify(htmlCards).replace(/</g, '\\u003c');
      const timelineHtml = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>@${escHtml(user)} — Offline Timeline</title>
<style>
body{margin:0;background:#0b1120;color:#e2e8f0;font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
header{position:sticky;top:0;z-index:10;background:#0f172a;border-bottom:1px solid #1e293b;padding:12px 18px;display:flex;flex-wrap:wrap;gap:9px;align-items:center}
header h1{margin:0;font-size:16px;margin-right:auto}
button,select,input[type="search"]{background:#1e293b;color:#f1f5f9;border:1px solid #334155;border-radius:7px;padding:6px 10px;font-size:13px}
button.active{background:#0284c7;border-color:#0284c7}
label.chk{display:inline-flex;align-items:center;gap:5px;font-size:12.5px;color:#cbd5e1;cursor:pointer;user-select:none}
.stats{font-size:12px;color:#94a3b8}
main.timeline{max-width:760px;margin:20px auto;padding:0 16px;display:flex;flex-direction:column;gap:14px}
main.grid{max-width:1280px;margin:20px auto;padding:0 16px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.card{background:#111827;border:1px solid #1f2937;border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px}
.meta{font-size:12px;color:#94a3b8;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}.meta a{color:#38bdf8;text-decoration:none}
.badges{display:inline-flex;gap:5px;flex-wrap:wrap}
.badge{background:#1e293b;color:#cbd5e1;border:1px solid #334155;border-radius:5px;padding:1px 6px;font-size:11px;font-weight:600}
.badge.article{background:rgba(139,92,246,.22);border-color:rgba(139,92,246,.5);color:#e9d5ff}
.badge.quote{background:rgba(56,189,248,.16);border-color:rgba(56,189,248,.4);color:#7dd3fc}
.art-title{margin:0;font-size:16px;color:#f8fafc}
.art-btn{display:inline-flex;align-items:center;align-self:flex-start;padding:6px 11px;border-radius:8px;background:#0284c7;color:#fff;text-decoration:none;font-size:12.5px;font-weight:600}
.art-btn:hover{background:#0369a1}
.text{white-space:pre-wrap;word-break:break-word}
.quote{border-left:3px solid #38bdf8;background:#1e293b;padding:10px 12px;border-radius:8px;font-size:13px;color:#cbd5e1;display:flex;flex-direction:column;gap:8px}
.quote-author{font-weight:700;color:#7dd3fc;font-size:12px}
.media-list{display:flex;flex-direction:column;gap:10px;align-items:flex-start}
img.natural,video.natural{width:auto;height:auto;max-width:100%;max-height:76vh;object-fit:contain;border-radius:8px;cursor:pointer;background:#020617}
.grid-tile{background:#111827;border:1px solid #1f2937;border-radius:10px;overflow:hidden;cursor:pointer;display:flex;flex-direction:column;transition:border-color .14s}
.grid-tile:hover{border-color:#38bdf8}
.grid-thumb{position:relative;aspect-ratio:1/1;background:#020617;overflow:hidden}
.grid-thumb img,.grid-thumb video{width:100%;height:100%;object-fit:cover;display:block}
.grid-text{width:100%;height:100%;padding:34px 12px 12px;background:linear-gradient(155deg,#171d29 0%,#0f172a 100%);color:#cbd5e1;font-size:12.5px;line-height:1.45;overflow:hidden;white-space:pre-wrap}
.grid-badges{position:absolute;top:7px;right:7px;display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end}
.grid-badge{background:rgba(0,0,0,.78);color:#fff;font-size:10.5px;padding:2px 6px;border-radius:5px;font-weight:600}
.grid-cap{padding:8px 10px;font-size:12px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#lb{position:fixed;inset:0;background:rgba(2,6,23,.92);display:none;align-items:center;justify-content:center;flex-direction:column;gap:12px;z-index:99;padding:24px}
#lb.open{display:flex}#lb img,#lb video{width:auto;height:auto;max-width:92vw;max-height:82vh;object-fit:contain;border-radius:8px}
</style></head><body>
<header>
  <h1>@${escHtml(user)} · Offline Archive</h1>
  <button id="btnTimeline" class="active" type="button">Timeline</button>
  <button id="btnGrid" type="button">Grid</button>
  <select id="catFlt"><option value="all">All</option><option value="post">Posts</option><option value="reply">Replies</option><option value="repost">Reposts</option><option value="article">Articles</option></select>
  <select id="sortSel"><option value="new">Newest First / 最新发布</option><option value="old">Oldest First / 最早发布</option><option value="author">By Author / 按作者排序</option></select>
  <select id="authorFlt"><option value="all">All Authors (${authorCounts.size})</option>${authorOptionsHtml}</select>
  <select id="monthFlt"><option value="all">All Dates</option>${monthOptionsHtml}</select>
  <label class="chk"><input id="chkQuote" type="checkbox"/><span>Quotes</span></label>
  <label class="chk"><input id="chkMedia" type="checkbox"/><span>Has Media</span></label>
  <input id="q" type="search" placeholder="Search..."/>
  <span id="statsEl" class="stats"></span>
</header>
<main id="root" class="timeline"></main>
<div id="lb"><div id="lbMedia"></div><div id="lbMeta" style="color:#94a3b8;font-size:13px"></div></div>
<script>
const ITEMS=${safeJson};
let view='timeline';let lbMedia=[];let lbIdx=0;
const root=document.getElementById('root'),lb=document.getElementById('lb'),lbBox=document.getElementById('lbMedia'),lbMeta=document.getElementById('lbMeta');
function buildBadges(it,cls){
  const out=[];
  if(it.art)out.push([cls,'Article']);
  if(it.isRt)out.push([cls,'Repost']);
  if(it.isRep)out.push([cls,'Reply']);
  if(it.isQuote)out.push([cls,'Quote']);
  return out;
}
function appendMediaEl(container,files,it){
  for(const f of files){
    const idx=lbMedia.push({...f,it})-1;
    const el=document.createElement(f.type==='video'?'video':'img');
    el.className='natural';el.src='./'+f.rel;
    if(f.type==='video')el.controls=true;else el.loading='lazy';
    el.onclick=()=>openLb(idx);
    container.appendChild(el);
  }
}
function render(){
  const cat=document.getElementById('catFlt').value;
  const sortMode=document.getElementById('sortSel').value;
  const auth=document.getElementById('authorFlt').value;
  const mon=document.getElementById('monthFlt').value;
  const onlyQuote=document.getElementById('chkQuote').checked;
  const onlyMedia=document.getElementById('chkMedia').checked;
  const q=document.getElementById('q').value.trim().toLowerCase();
  const vis=ITEMS.filter(it=>{
    if(cat!=='all'&&it.cat!==cat)return false;
    if(auth!=='all'&&String(it.author||'').toLowerCase()!==auth)return false;
    if(mon!=='all'&&it.ym!==mon)return false;
    if(onlyQuote&&!it.isQuote)return false;
    const totalFiles=(it.ownFiles?.length||0)+(it.quoteFiles?.length||0);
    if(onlyMedia&&totalFiles===0)return false;
    if(q){
      const hay=(it.title+' '+it.text+' '+it.quoteText+' '+it.author+' '+it.colName+' '+it.id).toLowerCase();
      if(!hay.includes(q))return false;
    }
    return true;
  });
  if(sortMode==='old')vis.sort((a,b)=>(a.takenAt||0)-(b.takenAt||0));
  else if(sortMode==='author')vis.sort((a,b)=>String(a.author||'').toLowerCase().localeCompare(String(b.author||'').toLowerCase())||(b.takenAt||0)-(a.takenAt||0));
  else vis.sort((a,b)=>(b.takenAt||0)-(a.takenAt||0));
  document.getElementById('statsEl').textContent=vis.length+' / '+ITEMS.length;
  root.className=view;root.innerHTML='';lbMedia=[];
  if(view==='grid'){
    for(const it of vis){
      const allF=[...(it.ownFiles||[]),...(it.quoteFiles||[])];
      let firstIdx=-1;
      for(const f of allF){
        const idx=lbMedia.push({...f,it})-1;
        if(firstIdx<0)firstIdx=idx;
      }
      const d=document.createElement('div');d.className='grid-tile';
      const th=document.createElement('div');th.className='grid-thumb';
      if(allF.length>0){
        const f0=allF[0];
        const m=document.createElement(f0.type==='video'?'video':'img');
        m.src='./'+f0.rel;
        if(f0.type==='video'){m.muted=true;m.preload='metadata';}else{m.loading='lazy';}
        th.appendChild(m);
      }else{
        const td=document.createElement('div');td.className='grid-text';
        td.textContent=(it.title||it.text||it.id).slice(0,240);
        th.appendChild(td);
      }
      const gb=document.createElement('div');gb.className='grid-badges';
      for(const [,txt] of buildBadges(it,'grid-badge')){
        const s=document.createElement('span');s.className='grid-badge';s.textContent=txt;gb.appendChild(s);
      }
      if(allF.length>1){const s=document.createElement('span');s.className='grid-badge';s.textContent=allF.length+' items';gb.appendChild(s);}
      if(allF[0]?.type==='video'){const s=document.createElement('span');s.className='grid-badge';s.textContent='▶ Video';gb.appendChild(s);}
      th.appendChild(gb);
      const cap=document.createElement('div');cap.className='grid-cap';
      cap.textContent=it.date+' · @'+it.author+(it.title||it.text?' · '+(it.title||it.text).slice(0,48):'');
      d.append(th,cap);
      d.onclick=()=>{if(firstIdx>=0)openLb(firstIdx);else if(it.articleHref)window.open('./'+it.articleHref,'_blank');};
      root.appendChild(d);
    }
    return;
  }
  for(const it of vis){
    const c=document.createElement('article');c.className='card';
    const meta=document.createElement('div');meta.className='meta';
    const mLeft=document.createElement('span');mLeft.textContent=it.date+' · '+it.cat+' · @'+it.author;
    const bWrap=document.createElement('span');bWrap.className='badges';
    if(it.art){const b=document.createElement('span');b.className='badge article';b.textContent='Article';bWrap.appendChild(b);}
    if(it.isRt){const b=document.createElement('span');b.className='badge';b.textContent='Repost';bWrap.appendChild(b);}
    if(it.isRep){const b=document.createElement('span');b.className='badge';b.textContent='Reply';bWrap.appendChild(b);}
    if(it.isQuote){const b=document.createElement('span');b.className='badge quote';b.textContent='Quote';bWrap.appendChild(b);}
    if(it.colName){const b=document.createElement('span');b.className='badge';b.textContent='📁 '+it.colName;bWrap.appendChild(b);}
    const origA=document.createElement('a');origA.href=it.url;origA.target='_blank';origA.rel='noreferrer';origA.textContent='Original ↗';
    meta.append(mLeft,bWrap,origA);c.appendChild(meta);
    if(it.title){const h=document.createElement('h3');h.className='art-title';h.textContent=it.title;c.appendChild(h);}
    if(it.text){const txtEl=document.createElement('div');txtEl.className='text';txtEl.textContent=it.text;c.appendChild(txtEl);}
    if(it.articleHref){const ab=document.createElement('a');ab.className='art-btn';ab.href='./'+it.articleHref;ab.textContent='📖 Open Offline Article Reader →';c.appendChild(ab);}
    if(it.ownFiles&&it.ownFiles.length>0){const ml=document.createElement('div');ml.className='media-list';appendMediaEl(ml,it.ownFiles,it);c.appendChild(ml);}
    if(it.quoteText||it.quoteAuthor||(it.quoteFiles&&it.quoteFiles.length>0)){
      const qd=document.createElement('div');qd.className='quote';
      const qa=document.createElement('div');qa.className='quote-author';qa.textContent='Quoted @'+(it.quoteAuthor||'unknown');qd.appendChild(qa);
      if(it.quoteText){const qt=document.createElement('div');qt.style.whiteSpace='pre-wrap';qt.textContent=it.quoteText;qd.appendChild(qt);}
      if(it.quoteFiles&&it.quoteFiles.length>0){const qml=document.createElement('div');qml.className='media-list';appendMediaEl(qml,it.quoteFiles,it);qd.appendChild(qml);}
      c.appendChild(qd);
    }
    root.appendChild(c);
  }
}
function openLb(i){lbIdx=i;const f=lbMedia[lbIdx];if(!f)return;lbBox.innerHTML='';const el=document.createElement(f.type==='video'?'video':'img');el.src='./'+f.rel;if(f.type==='video'){el.controls=true;el.autoplay=true;}lbBox.appendChild(el);lbMeta.textContent=(lbIdx+1)+'/'+lbMedia.length+' · '+f.it.date+' · @'+f.it.author;lb.classList.add('open');}
lb.onclick=(e)=>{if(e.target===lb)lb.classList.remove('open');};
document.addEventListener('keydown',(e)=>{if(!lb.classList.contains('open'))return;if(e.key==='Escape')lb.classList.remove('open');if(e.key==='ArrowRight'&&lbIdx<lbMedia.length-1)openLb(lbIdx+1);if(e.key==='ArrowLeft'&&lbIdx>0)openLb(lbIdx-1);});
document.getElementById('btnTimeline').onclick=()=>{view='timeline';btnTimeline.classList.add('active');btnGrid.classList.remove('active');render();};
document.getElementById('btnGrid').onclick=()=>{view='grid';btnGrid.classList.add('active');btnTimeline.classList.remove('active');render();};
document.getElementById('catFlt').onchange=render;document.getElementById('sortSel').onchange=render;document.getElementById('authorFlt').onchange=render;document.getElementById('monthFlt').onchange=render;document.getElementById('chkQuote').onchange=render;document.getElementById('chkMedia').onchange=render;document.getElementById('q').oninput=render;render();
</script></body></html>`;
      outFiles.push({ relPath: 'timeline.html', mimeType: 'text/html;charset=utf-8', content: timelineHtml });
    }

    return outFiles;
  }

  function buildPinterestExports(manifest, fileMap, opts = {}) {
    if (!opts.save_metadata) return [];
    const user = String(manifest.username || 'pinterest_user');
    const posts = (manifest.posts || []).filter((p) => p.selected !== false);
    const lines = [
      `# @${user} — Pinterest Pins Index`,
      '',
      `> Exported by Media Manifest Hub · ${posts.length} pins`,
      '',
      '---',
      '',
    ];
    const galleryItems = [];
    for (const p of posts) {
      const code = getPostId(p);
      const bp = Array.isArray(p.board_path) && p.board_path.length > 0
        ? p.board_path.join(' / ')
        : (p.board_name && p.section_name ? `${p.board_name} / ${p.section_name}` : (p.board_name || p.collection_name || ''));
      const board = bp ? ` · Board: ${bp}` : '';
      const owner = String(p.original_author || p.owner_username || '').trim();
      const title = String(p.title || p.caption || p.text || `Pin ${code}`).trim();
      const pinUrl = `https://www.pinterest.com/pin/${encodeURIComponent(code)}/`;
      lines.push(`## [${title}](${pinUrl})${board}`, '');
      if (p.source_url) lines.push(`- Source: ${p.source_url}`);
      const files = fileMap.get(code) || [];
      for (const f of files) {
        const enc = encodeRelPath(f.relPath);
        if (f.mediaType === 'image') lines.push(`![${f.name}](./${enc})`);
        else lines.push(`- 🎬 [${f.name}](./${enc})`);
      }
      if (files.length > 0) {
        galleryItems.push({
          id: code,
          author: owner ? `@${owner}` : '',
          group: bp || 'unsorted',
          taken_at: typeof p.taken_at === 'number' ? p.taken_at : 0,
          title: title.slice(0, 80),
          text: String(p.caption || p.text || ''),
          url: pinUrl,
          files: files.map((f) => ({ rel: f.relPath, type: f.mediaType })),
        });
      }
      lines.push('', '---', '');
    }
    const lang = String(opts.lang || 'en').toLowerCase() === 'zh' ? 'zh' : 'en';
    return [
      { relPath: 'pins.md', mimeType: 'text/markdown;charset=utf-8', content: lines.join('\n') },
      { relPath: 'gallery.html', mimeType: 'text/html;charset=utf-8', content: renderSimpleGalleryHtml('pinterest', user, galleryItems, lang) },
    ];
  }

  function getPixivCategory(p) {
    const k = String(p?.category || p?.product_type || p?.work_kind || 'illust').toLowerCase();
    if (k === 'manga' || k === 'ugoira' || k === 'novel') return k;
    return 'illust';
  }

  function renderPixivNovelMarkupMd(content, inlineMap) {
    const out = [];
    for (const rawLine of String(content || '').replace(/\r\n/g, '\n').split('\n')) {
      const s = rawLine.trim();
      if (!s) {
        out.push('');
        continue;
      }
      if (s === '[newpage]') {
        out.push('', '---', '');
        continue;
      }
      const mCh = s.match(/^\[chapter:(.+)\]$/);
      if (mCh) {
        out.push('', `## ${mCh[1].trim()}`, '');
        continue;
      }
      const mUp = s.match(/^\[uploadedimage:(\d+)\]$/);
      if (mUp && inlineMap.has(mUp[1])) {
        out.push('', `![inline ${mUp[1]}](${inlineMap.get(mUp[1])})`, '');
        continue;
      }
      let line = rawLine
        .replace(/\[rb:([^\]>]+?)\s*>\s*([^\]]+?)\]/g, '$1($2)')
        .replace(/\[\[jumpuri:([^\]>]+?)\s*>\s*(https?:\/\/[^\]]+?)\]\]/g, '[$1]($2)')
        .replace(/\[pixivimage:(\d+)\]/g, '[Pixiv #$1](https://www.pixiv.net/artworks/$1)');
      out.push(line);
    }
    return out.join('\n');
  }

  function renderPixivNovelMarkupHtml(content, inlineMap) {
    const blocks = [];
    for (const rawLine of String(content || '').replace(/\r\n/g, '\n').split('\n')) {
      const s = rawLine.trim();
      if (!s) continue;
      if (s === '[newpage]') {
        blocks.push('<hr class="page-break" />');
        continue;
      }
      const mCh = s.match(/^\[chapter:(.+)\]$/);
      if (mCh) {
        blocks.push(`<h2>${escHtml(mCh[1].trim())}</h2>`);
        continue;
      }
      const mUp = s.match(/^\[uploadedimage:(\d+)\]$/);
      if (mUp && inlineMap.has(mUp[1])) {
        blocks.push(`<figure><img src="${escHtml(inlineMap.get(mUp[1]))}" alt="inline ${escHtml(mUp[1])}" /></figure>`);
        continue;
      }
      let escaped = escHtml(rawLine)
        .replace(/\[rb:([^&\]>]+?)\s*&gt;\s*([^\]]+?)\]/g, '<ruby>$1<rt>$2</rt></ruby>')
        .replace(/\[\[jumpuri:([^&\]>]+?)\s*&gt;\s*(https?:\/\/[^\]]+?)\]\]/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
        .replace(/\[pixivimage:(\d+)\]/g, '<a href="https://www.pixiv.net/artworks/$1" target="_blank" rel="noreferrer">Pixiv #$1</a>');
      blocks.push(`<p>${escaped}</p>`);
    }
    return blocks.join('\n');
  }

  function buildPixivExports(manifest, fileMap, opts = {}) {
    const user = String(manifest.username || 'pixiv_user');
    const allPosts = Array.isArray(manifest.posts) ? manifest.posts : [];
    const posts = allPosts.filter((p) => p.selected !== false);
    const outFiles = [];
    const initLang = String(opts.lang || 'zh').toLowerCase() === 'en' ? 'en' : 'zh';

    // Include all masked/deleted works in deleted_works.md (even if unchecked for media download)
    const masked = allPosts.filter((p) => p.is_masked);
    if (masked.length > 0) {
      const mLines = [
        '# Pixiv Deleted / Private Works Trace Report',
        '',
        `Generated: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · Total: ${masked.length}`,
        '',
        '> These works were deleted or set to private on Pixiv (`isMasked: true`). Direct download from Pixiv is no longer possible, but public works are often mirrored on archive/booru sites using the original Pixiv ID below:',
        '',
        '| # | Pixiv ID | Visibility | Bookmark ID | Bookmark Tags | Trace Links |',
        '| :---: | :--- | :---: | :--- | :--- | :--- |',
      ];
      masked.forEach((p, idx) => {
        const wid = getPostId(p);
        const rawId = wid.replace(/^novel_/, '');
        const vis = p.bookmark_private ? 'Private' : 'Public';
        const bmId = String(p.bookmark_id || '-');
        const btags = Array.isArray(p.bookmark_tags) && p.bookmark_tags.length > 0 ? p.bookmark_tags.map(String).join(', ') : '-';
        const links = [
          `[Danbooru](https://danbooru.donmai.us/posts?tags=pixiv:${encodeURIComponent(rawId)})`,
          `[Gelbooru](https://gelbooru.com/index.php?page=post&s=list&tags=pixiv_id:${encodeURIComponent(rawId)})`,
          `[Wayback](https://web.archive.org/web/*/https://www.pixiv.net/artworks/${encodeURIComponent(rawId)})`,
          `[Google](https://www.google.com/search?q=${encodeURIComponent(`"${rawId}"`)}+pixiv)`,
        ].join(' · ');
        mLines.push(`| ${idx + 1} | \`${wid}\` | ${vis} | \`${bmId}\` | ${btags} | ${links} |`);
      });
      outFiles.push({
        relPath: 'deleted_works.md',
        mimeType: 'text/markdown;charset=utf-8',
        content: mLines.join('\n') + '\n',
      });
    }

    // Track generated novel HTML/MD docs per work so gallery & works.md link straight to them
    const novelBundleMap = new Map();
    for (const p of posts) {
      const cat = getPixivCategory(p);
      if (p.is_masked || cat !== 'novel') continue;
      const code = getPostId(p);
      const rawId = code.replace(/^novel_/, '');
      const dateStr = formatUtcDate(p.taken_at);
      const title = String(p.title || `Novel ${rawId}`).trim();
      const author = String(p.original_author || p.owner_username || user).trim();
      const url = String(p.url || `https://www.pixiv.net/novel/show.php?id=${encodeURIComponent(rawId)}`);
      const tags = Array.isArray(p.tags) ? p.tags.map(String).filter(Boolean) : [];
      const btags = Array.isArray(p.bookmark_tags) ? p.bookmark_tags.map(String).filter(Boolean) : [];
      const desc = String(p.caption || p.text || '').trim();
      const seriesTitle = String(p.series_title || '').trim();
      const dirName = resolvePixivNovelDirName(p, manifest);
      const baseDir = opts.split_folders ? `novels/${dirName}` : dirName;
      const bodyRaw = String(p.novel_content || p.novel_text || p.text || p.caption || '');
      const nFiles = fileMap.get(code) || [];
      const coverEntry = nFiles.find((f) => f.role === 'cover') || nFiles.find((f) => f.mediaType === 'image');
      const coverHref = coverEntry ? relPathBetween(baseDir, coverEntry.relPath) : '';

      const inlineMap = new Map();
      const mediaArr = Array.isArray(p.media) ? p.media : [];
      mediaArr.forEach((m, idx) => {
        if (m && m.embedded_id) {
          const matched = nFiles.find((f) => f.mediaIndex === idx) || nFiles[idx];
          if (matched) inlineMap.set(String(m.embedded_id), relPathBetween(baseDir, matched.relPath));
        }
      });

      const mdLines = [`# ${title}`, ''];
      if (seriesTitle) mdLines.push(`- **Series**: ${seriesTitle}`);
      if (author) mdLines.push(`- **Author**: ${author}`);
      mdLines.push(`- **Date**: ${dateStr}`);
      mdLines.push(`- **Pixiv**: [${url}](${url})`);
      if (tags.length > 0) mdLines.push(`- **Tags**: ${tags.map((t) => `#${t}`).join(', ')}`);
      if (btags.length > 0) mdLines.push(`- **Bookmark Tags**: ${btags.join(', ')}`);
      mdLines.push('');
      if (coverHref) mdLines.push(`![Cover](${coverHref})`, '');
      if (desc && desc !== bodyRaw.trim()) mdLines.push(`> ${desc}`, '');
      if (bodyRaw.trim()) mdLines.push(renderPixivNovelMarkupMd(bodyRaw, inlineMap), '');

      const novelMdRel = `${baseDir}/novel.md`;
      const novelHtmlRel = `${baseDir}/index.html`;
      outFiles.push({ relPath: novelMdRel, mimeType: 'text/markdown;charset=utf-8', content: mdLines.join('\n') });

      const tagsHtml = tags.map((t) => `<span class="tag">#${escHtml(t)}</span>`).join('');
      const btagsHtml = btags.map((t) => `<span class="btag">📌 ${escHtml(t)}</span>`).join('');
      const bodyHtml = bodyRaw.trim() ? renderPixivNovelMarkupHtml(bodyRaw, inlineMap) : `<p>${escHtml(desc)}</p>`;
      const novelHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escHtml(title)} — Pixiv Novel Archive</title>
<style>:root{--bg:#0f131a;--card:#171d27;--text:#e2e8f0;--muted:#94a3b8;--border:#263042;--accent:#38bdf8}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.85 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans SC",sans-serif;padding:24px 16px 64px}article{max-width:760px;margin:0 auto;background:var(--card);border:1px solid var(--border);border-radius:14px;padding:28px 32px}h1{margin:0 0 10px;font-size:24px;line-height:1.35}.meta{color:var(--muted);font-size:13px;margin-bottom:12px}.series{font-size:13px;color:var(--accent);font-weight:600;margin-bottom:8px}.tags{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:16px}.tag,.btag{font-size:12px;padding:2px 8px;border-radius:999px;border:1px solid var(--border);color:var(--muted)}.btag{border-color:rgba(56,189,248,.45);color:var(--accent)}img.cover{display:block;max-width:100%;max-height:460px;width:auto;height:auto;margin:0 auto 20px;border-radius:10px}figure{margin:18px 0;text-align:center}figure img{max-width:100%;height:auto;border-radius:8px}.desc{padding:12px 14px;border-left:3px solid var(--accent);background:rgba(56,189,248,.08);border-radius:6px;font-size:14px;color:var(--muted);margin-bottom:20px}h2{margin:26px 0 12px;font-size:19px;border-bottom:1px solid var(--border);padding-bottom:6px}p{margin:0 0 12px;white-space:pre-wrap}hr.page-break{border:none;border-top:1px dashed var(--border);margin:28px 0}a{color:var(--accent)}</style>
</head><body><article><h1>${escHtml(title)}</h1>${seriesTitle ? `<div class="series">📚 ${escHtml(seriesTitle)}</div>` : ''}<div class="meta">${escHtml(author)} · ${escHtml(dateStr)} · <a href="${escHtml(url)}" target="_blank" rel="noreferrer">${escHtml(url)}</a></div><div class="tags">${tagsHtml}${btagsHtml}</div>${coverHref ? `<img class="cover" src="${escHtml(coverHref)}" alt="cover"/>` : ''}${desc && desc !== bodyRaw.trim() ? `<div class="desc">${escHtml(desc)}</div>` : ''}<div class="content">${bodyHtml}</div></article></body></html>`;
      outFiles.push({ relPath: novelHtmlRel, mimeType: 'text/html;charset=utf-8', content: novelHtml });

      novelBundleMap.set(code, {
        coverRel: coverEntry ? coverEntry.relPath : '',
        files: [novelHtmlRel, novelMdRel],
      });
    }

    if (!opts.save_metadata) return outFiles;

    const workLines = [
      `# Pixiv Archive — ${user}`,
      '',
      `Exported: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · Works: ${posts.filter((p) => !p.is_masked).length}`,
      '',
    ];
    const prevMeta = opts.prevArchiveMeta || {};
    const metaItems = [];

    for (const p of posts) {
      if (p.is_masked) continue;
      const code = getPostId(p);
      const rawId = code.replace(/^novel_/, '');
      const cat = getPixivCategory(p);
      const dateStr = formatUtcDate(p.taken_at);
      const title = String(p.title || code).trim();
      const author = String(p.original_author || p.owner_username || user).trim();
      const url = String(p.url || (cat === 'novel' ? `https://www.pixiv.net/novel/show.php?id=${rawId}` : `https://www.pixiv.net/artworks/${rawId}`));
      const tags = Array.isArray(p.tags) ? p.tags.map(String).filter(Boolean) : [];
      const btags = Array.isArray(p.bookmark_tags) ? p.bookmark_tags.map(String).filter(Boolean) : [];
      const vis = p.bookmark_private ? 'Private Bookmark' : (Array.isArray(p.sources) && p.sources.includes('bookmark')) ? 'Public Bookmark' : 'Artist Work';
      const diskFiles = fileMap.get(code) || [];

      workLines.push(`## ${title} (\`${code}\`)`);
      workLines.push(`- **Category**: \`${cat}\` · **Source**: ${vis} · **Date**: ${dateStr}${author ? ` · **Author**: ${author}` : ''}`);
      workLines.push(`- **Pixiv**: [${url}](${url})`);
      if (tags.length > 0) workLines.push(`- **Tags**: ${tags.map((t) => `#${t}`).join(', ')}`);
      if (btags.length > 0) workLines.push(`- **Bookmark Tags**: ${btags.join(', ')}`);

      const novelInfo = novelBundleMap.get(code);
      const itemFileRels = novelInfo ? novelInfo.files : diskFiles.map((f) => f.relPath);
      const coverRel = novelInfo ? novelInfo.coverRel : '';

      if (itemFileRels.length > 0) {
        const localLinks = itemFileRels.map((rel) => {
          const fname = rel.split('/').pop() || rel;
          return `[${fname}](./${encodeRelPath(rel)})`;
        });
        workLines.push(`- **Files**: ${localLinks.join(', ')}`);
      }
      for (const f of diskFiles) {
        const enc = encodeRelPath(f.relPath);
        if (f.mediaType === 'image') workLines.push(`![${f.name}](./${enc})`);
      }
      workLines.push('');

      const prevWork = prevMeta[code] || {};
      const keptAiTags = Array.isArray(p.ai_tags) && p.ai_tags.length > 0
        ? p.ai_tags
        : Array.isArray(prevWork.ai_tags) ? prevWork.ai_tags : [];

      if (itemFileRels.length > 0 || cat === 'novel') {
        metaItems.push({
          id: code,
          platform: 'pixiv',
          category: cat,
          title,
          author,
          author_id: String(p.author_id || ''),
          url,
          created_at: typeof p.taken_at === 'number' ? p.taken_at : null,
          caption: String(p.caption || p.text || '').trim().slice(0, 500),
          x_restrict: Number(p.x_restrict || 0),
          ai_type: Number(p.ai_type || 0),
          bookmark_id: String(p.bookmark_id || ''),
          bookmark_private: Boolean(p.bookmark_private),
          bookmark_order: typeof p.bookmark_order === 'number' ? p.bookmark_order : null,
          tags,
          bookmark_tags: btags,
          ai_tags: keptAiTags,
          cover: coverRel,
          files: itemFileRels,
        });
      }
    }

    metaItems.sort((a, b) => {
      const oa = typeof a.bookmark_order === 'number' ? a.bookmark_order : 999999999;
      const ob = typeof b.bookmark_order === 'number' ? b.bookmark_order : 999999999;
      if (oa !== ob) return oa - ob;
      return (b.created_at || 0) - (a.created_at || 0);
    });

    const metaPayload = {
      schema_version: 1,
      platform: 'pixiv',
      account: user,
      updated_at: new Date().toISOString(),
      total: metaItems.length,
      items: metaItems,
    };

    outFiles.push({ relPath: 'works.md', mimeType: 'text/markdown;charset=utf-8', content: workLines.join('\n') });
    outFiles.push({
      relPath: 'archive_meta.json',
      mimeType: 'application/json;charset=utf-8',
      content: JSON.stringify(metaPayload, null, 2),
    });

    const safeJson = JSON.stringify(metaPayload).replace(/</g, '\\u003c');
    const galleryHtml = `<!doctype html>
<html lang="${initLang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Pixiv Gallery — ${escHtml(user)}</title>
  <style>
    :root { --bg:#0d1118; --panel:#151b26; --card:#1b2332; --text:#f1f5f9; --muted:#94a3b8; --border:#2a3548; --accent:#0096fa; }
    body.light { --bg:#f1f5f9; --panel:#ffffff; --card:#ffffff; --text:#0f172a; --muted:#64748b; --border:#cbd5e1; --accent:#0284c7; }
    * { box-sizing:border-box; }
    body { margin:0; background:var(--bg); color:var(--text); font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans SC",sans-serif; }
    header { position:sticky; top:0; z-index:20; background:var(--panel); border-bottom:1px solid var(--border); padding:10px 16px; display:flex; flex-direction:column; gap:8px; }
    .row { display:flex; flex-wrap:wrap; align-items:center; gap:7px; }
    .title { font-weight:800; font-size:16px; margin-right:6px; }
    .stats { margin-left:auto; font-size:12px; color:var(--muted); }
    button, select, input[type="search"] { background:var(--card); color:var(--text); border:1px solid var(--border); border-radius:8px; padding:5px 10px; font-size:12px; cursor:pointer; }
    input[type="search"] { cursor:text; min-width:190px; }
    button.active { background:var(--accent); border-color:var(--accent); color:#fff; font-weight:600; }
    .tag-cloud { display:flex; flex-wrap:wrap; gap:5px; max-height:66px; overflow:auto; padding:4px 0 2px; }
    .tchip { font-size:11px; padding:2px 8px; border-radius:999px; border:1px solid var(--border); background:var(--card); color:var(--muted); cursor:pointer; user-select:none; }
    .tchip:hover { border-color:var(--accent); color:var(--text); }
    .tchip.on { background:var(--accent); border-color:var(--accent); color:#fff; font-weight:600; }
    .tchip.bm { border-color:rgba(0,150,250,0.45); color:#38bdf8; }
    .tchip.bm.on { color:#fff; }
    .tchip.ai { border-color:rgba(168,85,247,0.5); color:#c084fc; }
    #grid { padding:14px 16px 40px; display:grid; grid-template-columns:repeat(auto-fill, minmax(220px, 1fr)); gap:13px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:11px; overflow:hidden; display:flex; flex-direction:column; transition:transform 0.1s, border-color 0.1s; }
    .card:hover { border-color:var(--accent); }
    .thumb { position:relative; aspect-ratio:1/1; background:#0b0f16; cursor:pointer; overflow:hidden; display:flex; align-items:center; justify-content:center; }
    .thumb img, .thumb video { width:100%; height:100%; object-fit:cover; display:block; }
    .novel-placeholder { padding:16px; text-align:center; color:#cbd5e1; font-weight:700; font-size:14px; }
    .badges { position:absolute; top:7px; right:7px; display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end; }
    .badge { background:rgba(0,0,0,0.78); color:#fff; font-size:10px; font-weight:700; padding:2px 6px; border-radius:5px; }
    .badge.ug { background:rgba(22,163,74,0.9); }
    .badge.r18 { background:rgba(225,29,72,0.92); }
    .badge.priv { background:rgba(100,116,139,0.92); }
    .meta { padding:8px 10px; display:flex; flex-direction:column; gap:5px; }
    .ctitle { font-weight:700; font-size:12.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .csub { font-size:11px; color:var(--muted); display:flex; justify-content:space-between; gap:6px; }
    .ctags { display:flex; flex-wrap:wrap; gap:4px; max-height:46px; overflow:hidden; }
    #lb { position:fixed; inset:0; z-index:100; background:rgba(0,0,0,0.9); display:none; align-items:center; justify-content:center; padding:18px; }
    #lb.open { display:flex; }
    .lb-box { background:var(--panel); border:1px solid var(--border); border-radius:14px; max-width:980px; width:100%; max-height:94vh; display:flex; flex-direction:column; overflow:hidden; }
    .lb-head { padding:10px 14px; border-bottom:1px solid var(--border); display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
    .lb-body { padding:14px; overflow:auto; display:flex; flex-direction:column; align-items:center; gap:12px; }
    .lb-media { display:flex; flex-direction:column; align-items:center; gap:8px; width:100%; }
    .lb-media img, .lb-media video { width:auto; height:auto; max-width:100%; max-height:70vh; object-fit:contain; border-radius:8px; background:#000; }
    .lb-tags { width:100%; display:flex; flex-wrap:wrap; gap:5px; }
    .lb-cap { width:100%; font-size:12.5px; color:var(--muted); white-space:pre-wrap; word-break:break-word; }
  </style>
</head>
<body>
  <header>
    <div class="row">
      <span class="title">🎨 Pixiv — ${escHtml(user)}</span>
      <div id="tabs" class="row"></div>
      <select id="authorSel"></select>
      <select id="bmTagSel"></select>
      <select id="fltSel"></select>
      <select id="sortSel"></select>
      <input id="searchBox" type="search" />
      <button id="clearTagsBtn" style="display:none"></button>
      <span class="stats" id="statsEl"></span>
      <button id="themeBtn" type="button">🌓</button>
      <button id="langBtn" type="button"></button>
    </div>
    <div id="tagCloud" class="tag-cloud"></div>
  </header>

  <main id="grid"></main>

  <div id="lb">
    <div class="lb-box">
      <div class="lb-head">
        <span id="lbTitle" style="font-weight:700"></span>
        <div class="row">
          <button id="lbPrevWork" type="button">‹</button>
          <button id="lbNextWork" type="button">›</button>
          <a id="lbPixivLink" target="_blank" rel="noreferrer" style="color:#38bdf8;font-size:12px">Pixiv ↗</a>
          <button id="lbClose" type="button">✕</button>
        </div>
      </div>
      <div id="lbBody" class="lb-body"></div>
    </div>
  </div>

  <script>
    const ARCHIVE = ${safeJson};
    const I18N = {
      zh: {
        all: '全部', illust: '插画', manga: '漫画', ugoira: '动图', novel: '小说',
        bmAll: '全部收藏标签', authorAll: '全部作者', fAll: '所有状态', fPub: '仅公开', fPriv: '仅非公开', fR18: '仅 R-18', fSfw: '仅全年龄', fNoAi: '排除 AI',
        sOrder: '按收藏/默认序', sNew: '最新发布优先', sOld: '最早发布优先', sAuthor: '按作者归类（作者内新→旧）',
        searchPh: '搜索标题 / 作者 / ID / 标签...',
        clearTags: (n) => \`清除已选标签 (\${n})\`,
        stats: (v, t) => \`显示 \${v} / 共 \${t} 件\`,
        openNovel: '📖 打开离线小说阅读页',
        langBtn: 'EN',
      },
      en: {
        all: 'All', illust: 'Illusts', manga: 'Manga', ugoira: 'Ugoira', novel: 'Novels',
        bmAll: 'All bookmark tags', authorAll: 'All authors', fAll: 'All items', fPub: 'Public only', fPriv: 'Private only', fR18: 'R-18 only', fSfw: 'SFW only', fNoAi: 'Hide AI',
        sOrder: 'Bookmark / Default order', sNew: 'Newest created', sOld: 'Oldest created', sAuthor: 'By Author (newest first)',
        searchPh: 'Search title / author / ID / #tag...',
        clearTags: (n) => \`Clear tags (\${n})\`,
        stats: (v, t) => \`Showing \${v} / \${t} works\`,
        openNovel: '📖 Open Offline Novel Reader',
        langBtn: '中文',
      },
    };

    const state = {
      lang: ${JSON.stringify(initLang)},
      tab: 'all',
      author: '',
      bmTag: '',
      flt: 'all',
      sort: 'order',
      search: '',
      activeTags: new Set(),
      visible: [],
      lbIdx: -1,
    };

    const $ = (s) => document.querySelector(s);
    const getT = () => I18N[state.lang] || I18N.en;
    const encPath = (p) => './' + String(p || '').split('/').map(encodeURIComponent).join('/');
    const fmtDate = (ts) => (typeof ts === 'number' && ts > 0) ? new Date(ts * 1000).toISOString().slice(0, 10) : '';

    function toggleTag(tag) {
      if (state.activeTags.has(tag)) state.activeTags.delete(tag);
      else state.activeTags.add(tag);
      render();
    }

    function buildControls() {
      const t = getT();
      $('#langBtn').textContent = t.langBtn;
      $('#searchBox').placeholder = t.searchPh;

      const tabsEl = $('#tabs');
      tabsEl.innerHTML = '';
      for (const k of ['all', 'illust', 'manga', 'ugoira', 'novel']) {
        const cnt = k === 'all' ? ARCHIVE.items.length : ARCHIVE.items.filter((x) => x.category === k).length;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = state.tab === k ? 'active' : '';
        b.textContent = \`\${t[k]} (\${cnt})\`;
        b.onclick = () => { state.tab = k; render(); };
        tabsEl.appendChild(b);
      }

      const bmTags = new Set();
      for (const it of ARCHIVE.items) for (const bt of it.bookmark_tags || []) bmTags.add(bt);
      const bmSel = $('#bmTagSel');
      bmSel.innerHTML = '';
      const o0 = document.createElement('option');
      o0.value = ''; o0.textContent = \`\${t.bmAll} (\${bmTags.size})\`;
      bmSel.appendChild(o0);
      for (const bt of Array.from(bmTags).sort()) {
        const o = document.createElement('option');
        o.value = bt; o.textContent = \`📌 \${bt}\`;
        bmSel.appendChild(o);
      }
      bmSel.value = state.bmTag;
      bmSel.style.display = bmTags.size > 0 ? 'inline-block' : 'none';

      const fltSel = $('#fltSel');
      fltSel.innerHTML = '';
      for (const [v, k] of [['all', 'fAll'], ['pub', 'fPub'], ['priv', 'fPriv'], ['r18', 'fR18'], ['sfw', 'fSfw'], ['no_ai', 'fNoAi']]) {
        const o = document.createElement('option');
        o.value = v; o.textContent = t[k];
        fltSel.appendChild(o);
      }
      fltSel.value = state.flt;

      const authors = new Map();
      for (const it of ARCHIVE.items) if (it.author) authors.set(it.author, (authors.get(it.author) || 0) + 1);
      const aSel = $('#authorSel');
      aSel.innerHTML = '';
      const ao0 = document.createElement('option');
      ao0.value = ''; ao0.textContent = \`\${t.authorAll} (\${authors.size})\`;
      aSel.appendChild(ao0);
      for (const a of Array.from(authors.keys()).sort((x, y) => x.localeCompare(y))) {
        const o = document.createElement('option');
        o.value = a; o.textContent = \`\${a} (\${authors.get(a)})\`;
        aSel.appendChild(o);
      }
      aSel.value = state.author;
      aSel.style.display = authors.size > 0 ? 'inline-block' : 'none';

      const sortSel = $('#sortSel');
      sortSel.innerHTML = '';
      for (const [v, k] of [['order', 'sOrder'], ['new', 'sNew'], ['old', 'sOld'], ['author', 'sAuthor']]) {
        const o = document.createElement('option');
        o.value = v; o.textContent = t[k];
        sortSel.appendChild(o);
      }
      sortSel.value = state.sort;
    }

    function renderTagCloud() {
      const counts = new Map();
      for (const it of ARCHIVE.items) {
        for (const tg of [...(it.tags || []), ...(it.ai_tags || [])]) {
          counts.set(tg, (counts.get(tg) || 0) + 1);
        }
      }
      const top = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 60);
      const box = $('#tagCloud');
      box.innerHTML = '';
      for (const [tg, cnt] of top) {
        const sp = document.createElement('span');
        sp.className = \`tchip\${state.activeTags.has(tg) ? ' on' : ''}\`;
        sp.textContent = \`#\${tg} (\${cnt})\`;
        sp.onclick = () => toggleTag(tg);
        box.appendChild(sp);
      }
      const clr = $('#clearTagsBtn');
      if (state.activeTags.size > 0) {
        clr.style.display = 'inline-block';
        clr.textContent = getT().clearTags(state.activeTags.size);
      } else {
        clr.style.display = 'none';
      }
    }

    function getFiltered() {
      const q = state.search.trim().toLowerCase();
      const out = ARCHIVE.items.filter((it) => {
        if (state.tab !== 'all' && it.category !== state.tab) return false;
        if (state.author && it.author !== state.author) return false;
        if (state.bmTag && !(it.bookmark_tags || []).includes(state.bmTag)) return false;
        if (state.flt === 'pub' && it.bookmark_private) return false;
        if (state.flt === 'priv' && !it.bookmark_private) return false;
        if (state.flt === 'r18' && !(it.x_restrict > 0)) return false;
        if (state.flt === 'sfw' && it.x_restrict > 0) return false;
        if (state.flt === 'no_ai' && it.ai_type === 2) return false;
        if (state.activeTags.size > 0) {
          const allT = new Set([...(it.tags || []), ...(it.bookmark_tags || []), ...(it.ai_tags || [])]);
          for (const req of state.activeTags) if (!allT.has(req)) return false;
        }
        if (q) {
          const hay = [it.id, it.title, it.author, it.caption, ...(it.tags || []), ...(it.bookmark_tags || []), ...(it.ai_tags || [])].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      if (state.sort === 'new') out.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
      else if (state.sort === 'old') out.sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
      else if (state.sort === 'author') out.sort((a, b) => String(a.author || '').localeCompare(String(b.author || '')) || (b.created_at || 0) - (a.created_at || 0));
      return out;
    }

    function openLightbox(idx) {
      if (idx < 0 || idx >= state.visible.length) return;
      state.lbIdx = idx;
      const it = state.visible[idx];
      $('#lbTitle').textContent = \`\${it.title} · \${it.author || it.id}\`;
      $('#lbPixivLink').href = it.url || '#';
      const body = $('#lbBody');
      body.innerHTML = '';

      if (it.category === 'novel') {
        if (it.cover) {
          const img = document.createElement('img');
          img.src = encPath(it.cover);
          img.style.cssText = 'max-width:100%;max-height:50vh;border-radius:8px;';
          body.appendChild(img);
        }
        if (it.files && it.files[0]) {
          const a = document.createElement('a');
          a.href = encPath(it.files[0]);
          a.target = '_blank';
          a.textContent = getT().openNovel;
          a.style.cssText = 'padding:8px 16px;border-radius:8px;background:#0096fa;color:#fff;font-weight:700;text-decoration:none;';
          body.appendChild(a);
        }
      } else {
        const mediaWrap = document.createElement('div');
        mediaWrap.className = 'lb-media';
        for (const f of it.files || []) {
          if (/\\.mp4$/i.test(f)) {
            const v = document.createElement('video');
            v.src = encPath(f); v.controls = true; v.loop = true; v.autoplay = true;
            mediaWrap.appendChild(v);
          } else if (/\\.zip$/i.test(f)) {
            const a = document.createElement('a');
            a.href = encPath(f); a.textContent = \`📦 \${f}\`; a.style.color = '#38bdf8';
            mediaWrap.appendChild(a);
          } else {
            const img = document.createElement('img');
            img.src = encPath(f); img.loading = 'lazy';
            mediaWrap.appendChild(img);
          }
        }
        body.appendChild(mediaWrap);
      }

      const tbar = document.createElement('div');
      tbar.className = 'lb-tags';
      for (const bt of it.bookmark_tags || []) {
        const sp = document.createElement('span');
        sp.className = \`tchip bm\${state.activeTags.has(bt) ? ' on' : ''}\`;
        sp.textContent = \`📌 \${bt}\`;
        sp.onclick = () => { $('#lb').classList.remove('open'); toggleTag(bt); };
        tbar.appendChild(sp);
      }
      for (const tg of it.tags || []) {
        const sp = document.createElement('span');
        sp.className = \`tchip\${state.activeTags.has(tg) ? ' on' : ''}\`;
        sp.textContent = \`#\${tg}\`;
        sp.onclick = () => { $('#lb').classList.remove('open'); toggleTag(tg); };
        tbar.appendChild(sp);
      }
      for (const at of it.ai_tags || []) {
        const sp = document.createElement('span');
        sp.className = \`tchip ai\${state.activeTags.has(at) ? ' on' : ''}\`;
        sp.textContent = \`🤖 \${at}\`;
        sp.onclick = () => { $('#lb').classList.remove('open'); toggleTag(at); };
        tbar.appendChild(sp);
      }
      body.appendChild(tbar);

      if (it.caption) {
        const cap = document.createElement('div');
        cap.className = 'lb-cap';
        cap.textContent = it.caption;
        body.appendChild(cap);
      }
      $('#lb').classList.add('open');
    }

    function render() {
      buildControls();
      renderTagCloud();
      state.visible = getFiltered();
      $('#statsEl').textContent = getT().stats(state.visible.length, ARCHIVE.items.length);

      const grid = $('#grid');
      grid.innerHTML = '';
      const frag = document.createDocumentFragment();
      state.visible.forEach((it, idx) => {
        const card = document.createElement('div');
        card.className = 'card';

        const thumb = document.createElement('div');
        thumb.className = 'thumb';
        thumb.onclick = () => openLightbox(idx);
        const f0 = (it.files || [])[0] || '';
        if (it.category === 'novel') {
          if (it.cover) {
            const img = document.createElement('img'); img.src = encPath(it.cover); img.loading = 'lazy'; thumb.appendChild(img);
          } else {
            const d = document.createElement('div'); d.className = 'novel-placeholder'; d.textContent = \`📖 \${it.title}\`; thumb.appendChild(d);
          }
        } else if (/\\.mp4$/i.test(f0)) {
          const v = document.createElement('video'); v.src = encPath(f0); v.muted = true; v.loop = true; v.preload = 'metadata';
          thumb.onmouseenter = () => v.play().catch(() => {});
          thumb.onmouseleave = () => v.pause();
          thumb.appendChild(v);
        } else if (f0 && !/\\.zip$/i.test(f0)) {
          const img = document.createElement('img'); img.src = encPath(f0); img.loading = 'lazy'; thumb.appendChild(img);
        } else {
          const d = document.createElement('div'); d.className = 'novel-placeholder'; d.textContent = \`🎞 \${it.title}\`; thumb.appendChild(d);
        }

        const badges = document.createElement('div');
        badges.className = 'badges';
        if (it.category === 'ugoira') { const b = document.createElement('span'); b.className = 'badge ug'; b.textContent = /\\.mp4$/i.test(f0) ? 'MP4' : /\\.gif$/i.test(f0) ? 'GIF' : 'ZIP'; badges.appendChild(b); }
        if ((it.files || []).length > 1 && it.category !== 'novel') { const b = document.createElement('span'); b.className = 'badge'; b.textContent = \`\${it.files.length}p\`; badges.appendChild(b); }
        if (it.bookmark_private) { const b = document.createElement('span'); b.className = 'badge priv'; b.textContent = '🔒'; badges.appendChild(b); }
        if (it.x_restrict > 0) { const b = document.createElement('span'); b.className = 'badge r18'; b.textContent = 'R-18'; badges.appendChild(b); }
        thumb.appendChild(badges);

        const meta = document.createElement('div');
        meta.className = 'meta';
        const ct = document.createElement('div'); ct.className = 'ctitle'; ct.textContent = it.title;
        const cs = document.createElement('div'); cs.className = 'csub';
        const csA = document.createElement('span'); csA.textContent = it.author || it.id;
        const csD = document.createElement('span'); csD.textContent = fmtDate(it.created_at);
        cs.append(csA, csD);
        const ctags = document.createElement('div'); ctags.className = 'ctags';
        for (const tg of (it.tags || []).slice(0, 5)) {
          const sp = document.createElement('span');
          sp.className = \`tchip\${state.activeTags.has(tg) ? ' on' : ''}\`;
          sp.textContent = \`#\${tg}\`;
          sp.onclick = (e) => { e.stopPropagation(); toggleTag(tg); };
          ctags.appendChild(sp);
        }
        meta.append(ct, cs, ctags);
        card.append(thumb, meta);
        frag.appendChild(card);
      });
      grid.appendChild(frag);
    }

    $('#authorSel').onchange = (e) => { state.author = e.target.value; render(); };
    $('#bmTagSel').onchange = (e) => { state.bmTag = e.target.value; render(); };
    $('#fltSel').onchange = (e) => { state.flt = e.target.value; render(); };
    $('#sortSel').onchange = (e) => { state.sort = e.target.value; render(); };
    $('#searchBox').oninput = (e) => { state.search = e.target.value; render(); };
    $('#clearTagsBtn').onclick = () => { state.activeTags.clear(); render(); };
    $('#themeBtn').onclick = () => document.body.classList.toggle('light');
    $('#langBtn').onclick = () => { state.lang = state.lang === 'zh' ? 'en' : 'zh'; render(); };
    $('#lbClose').onclick = () => $('#lb').classList.remove('open');
    $('#lb').onclick = (e) => { if (e.target.id === 'lb') $('#lb').classList.remove('open'); };
    $('#lbPrevWork').onclick = () => openLightbox(Math.max(0, state.lbIdx - 1));
    $('#lbNextWork').onclick = () => openLightbox(Math.min(state.visible.length - 1, state.lbIdx + 1));
    document.addEventListener('keydown', (e) => {
      if (!$('#lb').classList.contains('open')) return;
      if (e.key === 'Escape') $('#lb').classList.remove('open');
      else if (e.key === 'ArrowLeft') $('#lbPrevWork').click();
      else if (e.key === 'ArrowRight') $('#lbNextWork').click();
    });

    render();
  </script>
</body>
</html>`;
    outFiles.push({ relPath: 'gallery.html', mimeType: 'text/html;charset=utf-8', content: galleryHtml });

    return outFiles;
  }

  /**
   * Incrementally merge a previous folder index (`.mmh_archive_index.json`) with
   * the current download batch so multi-batch downloads into the same folder
   * NEVER wipe earlier posts from `timeline.html`, `timeline.md`, `captions.md`,
   * `pins.md`, `works.md`, `deleted_works.md`, `archive_meta.json`, or `gallery.html`.
   */
  function mergeArchiveIndex(prevIndex, currentManifest, currentFileMap) {
    const postMap = new Map();
    const mergedFileMap = new Map();

    // 1. Seed previous archived entries (supports both Extension schema & Python downloader schemas!)
    if (prevIndex && Array.isArray(prevIndex.entries)) {
      for (const ent of prevIndex.entries) {
        if (!ent || !ent.id || !ent.post) continue;
        const pid = String(ent.id);
        postMap.set(pid, { ...ent.post, selected: ent.post.is_masked ? false : true });
        if (Array.isArray(ent.files) && ent.files.length > 0) {
          mergedFileMap.set(pid, ent.files.map((f) => ({ ...f })));
        } else if (Array.isArray(ent.file_rels) && ent.file_rels.length > 0) {
          mergedFileMap.set(pid, ent.file_rels.map((rel) => ({
            relPath: rel,
            name: String(rel).split('/').pop() || rel,
            mediaType: /\.(?:mp4|mov|webm)$/i.test(rel) ? 'video' : 'image',
          })));
        }
      }
    }
    if (prevIndex && Array.isArray(prevIndex.posts)) {
      for (const p of prevIndex.posts) {
        const pid = getPostId(p);
        if (!pid || postMap.has(pid)) continue;
        postMap.set(pid, { ...p, selected: p.is_masked ? false : true });
      }
    }
    if (prevIndex && Array.isArray(prevIndex.works)) {
      for (const w of prevIndex.works) {
        if (!w || !w.id || !w.post) continue;
        const pid = String(w.id);
        if (!postMap.has(pid)) postMap.set(pid, { ...w.post, selected: true });
        if (!mergedFileMap.has(pid) && Array.isArray(w.file_rels) && w.file_rels.length > 0) {
          mergedFileMap.set(pid, w.file_rels.map((rel) => ({
            relPath: rel,
            name: String(rel).split('/').pop() || rel,
            mediaType: /\.(?:mp4|mov|webm)$/i.test(rel) ? 'video' : /\.zip$/i.test(rel) ? 'ugoira' : 'image',
          })));
        }
      }
    }
    if (prevIndex && Array.isArray(prevIndex.masked_posts)) {
      for (const mp of prevIndex.masked_posts) {
        const pid = getPostId(mp);
        if (pid && !postMap.has(pid)) postMap.set(pid, { ...mp, is_masked: true, selected: false });
      }
    }

    // 2. Upsert current batch's selected posts (plus Pixiv masked works)
    const curPosts = Array.isArray(currentManifest?.posts) ? currentManifest.posts : [];
    for (const p of curPosts) {
      const pid = getPostId(p);
      if (!pid) continue;
      if (p.selected === false && !p.is_masked) continue;
      const prevPost = postMap.get(pid);
      const mergedPost = prevPost ? { ...prevPost, ...p, selected: p.is_masked ? false : true } : { ...p, selected: p.is_masked ? false : true };
      postMap.set(pid, mergedPost);

      const curFiles = currentFileMap.get(pid);
      if (Array.isArray(curFiles) && curFiles.length > 0) {
        const prevFiles = mergedFileMap.get(pid) || [];
        const curIndices = new Set(curFiles.map((f) => f?.mediaIndex).filter((n) => typeof n === 'number'));
        const byRel = new Map();
        for (const f of prevFiles) {
          if (!f?.relPath) continue;
          if (typeof f.mediaIndex === 'number' && curIndices.has(f.mediaIndex)) continue;
          byRel.set(f.relPath, f);
        }
        for (const f of curFiles) if (f?.relPath) byRel.set(f.relPath, f);
        mergedFileMap.set(pid, Array.from(byRel.values()));
      }
    }

    const mergedPosts = Array.from(postMap.values()).sort((a, b) => {
      const ta = typeof a.taken_at === 'number' ? a.taken_at : 0;
      const tb = typeof b.taken_at === 'number' ? b.taken_at : 0;
      if (tb !== ta) return tb - ta;
      return getPostId(b).localeCompare(getPostId(a));
    });

    const nextIndex = {
      schema_version: 1,
      platform: currentManifest?.platform || prevIndex?.platform || 'instagram',
      username: currentManifest?.username || prevIndex?.username || 'archive',
      updated_at: new Date().toISOString(),
      entries: mergedPosts.map((p) => {
        const pid = getPostId(p);
        return {
          id: pid,
          post: p,
          files: mergedFileMap.get(pid) || [],
        };
      }),
    };

    const mergedManifest = {
      ...currentManifest,
      posts: mergedPosts,
    };

    return { mergedManifest, mergedFileMap, nextIndex };
  }

  function buildExports(platform, manifest, fileMap, opts = {}) {
    if (platform === 'x') return buildXExports(manifest, fileMap, opts);
    if (platform === 'pinterest') return buildPinterestExports(manifest, fileMap, opts);
    if (platform === 'pixiv') return buildPixivExports(manifest, fileMap, opts);
    return buildIgExports(manifest, fileMap, opts);
  }

  root.MMHExtExporters = {
    sanitizeSegment,
    buildSmartLedgerFilename,
    formatUtcDate,
    formatUtcStamp,
    isXArticlePost,
    resolveXArticleDirName,
    isPixivBookmarksManifest,
    buildPixivWorkPrefix,
    resolvePixivMangaDirName,
    resolvePixivNovelDirName,
    mergeArchiveIndex,
    buildIgExports,
    buildXExports,
    buildPinterestExports,
    buildPixivExports,
    buildExports,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
