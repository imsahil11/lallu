'use strict';

const $ = id => document.getElementById(id);

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmtSize(b) {
  if (!b || b === 0) return '—';
  if (typeof b === 'string') return b;
  return b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.round(b / 1e6)} MB`;
}

function toast(msg) {
  const el = $('toast');
  $('toastMsg').textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2600);
}

function showEl(id, display = 'flex') { const el = $(id); if (el) el.style.display = display; }
function hideEl(id)                   { const el = $(id); if (el) el.style.display = 'none'; }

function getUID() {
  const KEY = 'lallu_uid';
  let uid = localStorage.getItem(KEY);
  if (!uid) {
    uid = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
          const r = Math.random() * 16 | 0;
          return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
        });
    localStorage.setItem(KEY, uid);
  }
  return uid;
}

const UID = getUID();

let _clientHints = null;
let _hintsPromise = null;
function fetchClientHints() {
  _hintsPromise = (async () => {
    try {
      if (!navigator.userAgentData) return;
      const h = await navigator.userAgentData.getHighEntropyValues(['platform', 'platformVersion', 'mobile', 'model']);
      _clientHints = {
        platform: h.platform || null, platformVersion: h.platformVersion || null, mobile: h.mobile ?? false, model: h.model || null,
        brands: (navigator.userAgentData.brands || []).map(b => b.brand),
      };
    } catch {}
  })();
}

// screen facts for the admin panel: iPhone family guess (Apple hides the model) and iPad-vs-Mac
function deviceEnv() {
  try {
    return { sw: screen.width, sh: screen.height, dpr: window.devicePixelRatio || 1, tp: navigator.maxTouchPoints || 0 };
  } catch { return null; }
}

function track(action, data = {}) {
  const fire = () => fetch('/api/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ c: 2, action, data, uid: UID, clientHints: _clientHints, env: deviceEnv() }),
    keepalive: true,
  }).catch(() => {});
  if (_hintsPromise && !_clientHints) {
    Promise.race([_hintsPromise, new Promise(r => setTimeout(r, 300))]).then(fire);
  } else { fire(); }
}

// token logic for pf worker
function b64url(bytes) {
  let s = '';
  bytes.forEach(b => s += String.fromCharCode(b));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makeToken(fileUniqueId, chatId, messageId) {
  const exp = Math.floor(Date.now() / 1000) + 21600;  // 6h expiry
  const tb  = new ArrayBuffer(4);
  new DataView(tb).setUint32(0, exp >>> 0, false);
  const tp = b64url(new Uint8Array(tb));

  const cid = parseInt(String(chatId).replace('-100', ''), 10) >>> 0;
  const mb  = new ArrayBuffer(8);
  const mv  = new DataView(mb);
  mv.setUint32(0, cid, false);
  mv.setUint32(4, messageId >>> 0, false);
  const mp = b64url(new Uint8Array(mb));

  return (fileUniqueId || 'xxx').substring(0, 3) + tp + mp;
}

function dlUrl(token) {
  return `https://potterstreaming.mgodyt2.workers.dev/${token}`;
}

// app state
const S = {
  query:       '',
  results:     [],
  movie:       null,   // { source: 'filmyfly'|'potterflix', ... }
  // filmyfly specific
  parts:       [],
  activePart:  null,
  activeLink:  null,
  ffPage:      1,
  ffTotalPages: 1,
  // potterflix specific
  pfFiles:     [],
  pfSeason:    null,
};

const SCREENS       = ['hero', 'results', 'files', 'download'];
const SCREEN_DISPLAY = { hero: 'flex', results: 'block', files: 'block', download: 'block' };

let _currentScreen = 'hero';
let _resultsScroll = 0;

function show(name) {
  if (_currentScreen === 'results' && name !== 'results') _resultsScroll = window.scrollY;
  _currentScreen = name;

  SCREENS.forEach(id => {
    const el = $(`s-${id}`);
    if (!el) return;
    el.style.display = id === name ? (SCREEN_DISPLAY[id] || 'block') : 'none';
  });
  const homeBtn = $('navHomeBtn');
  if (homeBtn) homeBtn.style.display = name === 'hero' ? 'none' : 'flex';
  // admin gear only on the homepage — it just overlaps content everywhere else
  const fab = $('adminFab');
  if (fab) fab.style.display = (name === 'hero' || name === 'results') ? 'flex' : 'none';
  // nav search: visible only on results screen
  const navSearch = $('navSearch');
  if (navSearch) navSearch.style.display = name === 'results' ? 'flex' : 'none';
  if (name === 'results' && S.query) { const nsi = $('navSearchInput'); if (nsi) nsi.value = S.query; }

  // hash routing — browser back button support
  const newHash = name === 'hero' ? '' : name;
  if (location.hash.replace('#', '') !== newHash) {
    if (newHash) location.hash = newHash;
    else history.pushState(null, '', location.pathname + location.search);
  }

  window.scrollTo({ top: name === 'results' ? _resultsScroll : 0, behavior: 'instant' });
}

// 

let _searchCtrl = null;
// chips hint ref — module-level so loadLatestChips (outside DOMContentLoaded) can call it
let updateChipsHint = () => {};

async function doSearch(q) {
  q = (q || '').trim();
  if (!q) return;
  if (_searchCtrl) _searchCtrl.abort();
  _searchCtrl = new AbortController();
  const signal = _searchCtrl.signal;

  S.query = q;
  track('search', { query: q });
  [$('searchInput'), $('navSearchInput'), $('emptySearchInput')].forEach(el => { if (el) el.value = q; });
  _resultsScroll = 0;
  show('results');
  $('resultsQuery').textContent = q;
  const badge = $('resultsCount');
  badge.textContent = '';
  badge.classList.remove('show');

  const grid = $('resultsGrid');
  grid.innerHTML = '';
  hideEl('searchEmpty');
  hideEl('searchLoading'); // spinner hata do — skeleton le lega jagah

  // 6 shimmer skeleton cards turant inject karo
  for (let i = 0; i < 6; i++) {
    const sk = document.createElement('div');
    sk.className = 'card card-skeleton';
    sk.innerHTML = `
      <div class="skel-poster"></div>
      <div class="skel-info">
        <div class="skel-line skel-title"></div>
        <div class="skel-line skel-year"></div>
      </div>`;
    grid.appendChild(sk);
  }

  try {
    S.results = [];
    S.ffPage = 1;
    S.ffTotalPages = 1;
    hideEl('loadMoreWrap');
    let pending = 2;
    let anyFound = false;

    const finalize = () => {
      pending--;
      if (pending === 0) {
        if (S.query !== q) return; // new search started — don't touch its skeletons
        grid.querySelectorAll('.card-skeleton').forEach(el => {
          el.classList.add('skel-removing');
          el.addEventListener('animationend', () => el.remove(), { once: true });
        });
        if (!anyFound) showEl('searchEmpty');
      }
    };

    const processResults = (data, isFF) => {
      if (S.query !== q) { finalize(); return; } // stale response from aborted search
      const results = data.results || [];
      if (isFF) {
        S.ffTotalPages = data.pages || 1;
        toggleLoadMoreBtn();
      }

      if (results.length > 0) {
        anyFound = true;
        hideEl('searchEmpty');
        S.results.push(...results);
        badge.textContent = `${S.results.length} mili 🎉`;
        badge.classList.add('show');

        const skels = grid.querySelectorAll('.card-skeleton');
        const frag  = document.createDocumentFragment();
        results.forEach((m, i) => {
          const card = makeCard(m);
          if (skels[i]) {
            grid.replaceChild(card, skels[i]); // skeleton → real card
          } else {
            frag.appendChild(card);
          }
        });
        if (frag.childNodes.length) grid.appendChild(frag);
      }
      finalize();
    };

    fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal })
      .then(r => r.json()).then(d => processResults(d, true)).catch(finalize);

    fetch(`/api/pf/search?q=${encodeURIComponent(q)}`, { signal })
      .then(r => r.json()).then(d => processResults(d, false)).catch(finalize);

  } catch (err) {
    if (err.name === 'AbortError') return;
    grid.querySelectorAll('.card-skeleton').forEach(el => el.remove());
    hideEl('searchLoading');
    showEl('searchEmpty');
    hideEl('loadMoreWrap');
  }
}


function toggleLoadMoreBtn() {
  if (S.ffPage < S.ffTotalPages) {
    showEl('loadMoreWrap');
    $('loadMoreBtn').textContent = 'Load More';
    $('loadMoreBtn').disabled = false;
  } else {
    hideEl('loadMoreWrap');
  }
}

function initLoadMore() {
  $('loadMoreBtn').addEventListener('click', async () => {
    if (S.ffPage >= S.ffTotalPages) return;

    // capture query at the moment of click — guards against mid-flight new searches
    const queryAtClick = S.query;
    S.ffPage++;
    const btn = $('loadMoreBtn');
    btn.textContent = 'Loading...';
    btn.disabled = true;

    try {
      const r = await fetch(`/api/search?q=${encodeURIComponent(queryAtClick)}&page=${S.ffPage}`);
      const data = await r.json();

      // discard if user started a new search while this was loading
      if (S.query !== queryAtClick) return;

      const results = data.results || [];
      if (results.length > 0) {
        S.results.push(...results);
        $('resultsCount').textContent = `${S.results.length} mili 🎉`;
        const frag = document.createDocumentFragment();
        results.forEach(m => frag.appendChild(makeCard(m)));
        $('resultsGrid').appendChild(frag);
      }
      toggleLoadMoreBtn();
    } catch (e) {
      if (S.query !== queryAtClick) return; // new search fired, ignore silently
      btn.textContent = 'Failed. Try again';
      btn.disabled = false;
      S.ffPage--;
    }
  });
}

// 



function makeCard(m) {
  const isPF     = m.source === 'potterflix';
  const isTV     = isPF ? m.mediaType === 'tv' : /web series|series/i.test(m.category || '');
  const badgeTxt = isPF ? 'Server 2' : 'Server 1';
  const badgeCls = isPF ? 'badge-s2'  : 'badge-s1';
  const r        = parseFloat(m.rating || 0);

  const card = document.createElement('div');
  card.className = 'card';
  card.setAttribute('role', 'listitem');
  card.innerHTML = `
    <div class="card-poster">
      ${m.poster
        ? `<img src="${esc(m.poster)}" alt="${esc(m.title)}" loading="lazy" decoding="async"
             sizes="(max-width:480px) 30vw,(max-width:640px) 22vw,155px"
             class="loading" onload="this.classList.remove('loading')"
             onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'card-no-poster',textContent:'🎬'}))">`
        : `<div class="card-no-poster">🎬</div>`}
      ${r > 0 ? `<div class="card-rating">⭐ ${r.toFixed(1)}</div>` : ''}
      <div class="card-type ${isTV ? 'type-tv' : 'type-movie'}">${isTV ? 'TV' : 'Film'}</div>
      <div class="card-server ${badgeCls}">${badgeTxt}</div>
    </div>
    <div class="card-info">
      <div class="card-title">${esc(m.title)}</div>
      <div class="card-year">${esc(isPF ? (m.year || '') : (m.category || ''))}</div>
    </div>`;

  card.addEventListener('click', () => onMovieClick(m), { passive: true });
  return card;
}


// 

function onMovieClick(m) {
  S.movie = m;
  track('movie_click', { title: m.title, source: m.source || 'filmyfly' });
  if (m.source === 'potterflix') {
    loadPFMovie(m);
  } else {
    loadFFMovie(m);
  }
}

// 

async function loadFFMovie(m) {
  S.parts      = [];
  S.activePart = null;
  S.activeLink = null;
  show('files');
  setMovieHead(m);
  setFilesLoading('Links dhoondh rahe hain... 🔍');

  // one request for movie page + links (was two sequential ones). 20s cap, one automatic retry on
  // network/5xx errors; a 404 means the title genuinely has no links, so that is not retried.
  const retry = () => loadFFMovie(m);
  try {
    let r = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { r = await getJSON(`/api/movie-links?id=${encodeURIComponent(m.id)}`, 20000); } catch { r = null; }
      if (r && (r.ok || r.status === 404 || r.status === 400)) break;
    }
    hideFilesLoading();
    if (!r) { showRetry($('filesList'), 'Connection slow hai', 'Internet check karo ya dobara try karo', retry); return; }
    if (r.status === 404 || r.status === 400) {
      $('filesList').innerHTML = emptyHTML('Link nahi mila', 'Ye title abhi available nahi hai');
      return;
    }
    if (!r.ok || !r.data?.links) { showRetry($('filesList'), 'Links abhi load nahi hue', 'Server busy hai, dobara try karo', retry); return; }

    const mv = r.data.movie || {};
    const lk = r.data.links;
    if (mv.poster && !m.poster) { S.movie = { ...m, poster: mv.poster }; setMovieHead(S.movie); }
    if (!lk.parts?.length) {
      $('filesList').innerHTML = emptyHTML('Download links nahi mile', 'Baad mein try karo');
      return;
    }
    S.parts = lk.parts;
    S.parts.length === 1 ? renderQualities(S.parts[0].links) : renderParts(S.parts);
  } catch {
    hideFilesLoading();
    showRetry($('filesList'), 'Kuch gadbad ho gayi', '', retry);
  }
}

function renderParts(parts) {
  const list = $('filesList');
  list.innerHTML = `
    <div class="tv-head"><div class="tv-head-title">📦 Part Select Karo</div></div>
    <div class="tv-grid" id="partsGrid"></div>`;
  const grid = $('partsGrid');
  parts.forEach((part, idx) => {
    const btn = document.createElement('button');
    btn.className = 'tv-btn';
    btn.innerHTML = `<div class="tv-btn-ico">📁</div><div class="tv-btn-lbl">${esc(part.label)}</div>`;
    btn.addEventListener('click', () => {
      S.activePart = idx;
      track('part_click', { title: S.movie?.title, part: part.label });
      renderQualitiesWithBack(part.links, part.label);
    }, { passive: true });
    grid.appendChild(btn);
  });
}

function renderQualitiesWithBack(links, partLabel) {
  const list = $('filesList');
  list.innerHTML = `
    <div class="tv-head">
      <button class="tv-back" id="backToParts">← Parts</button>
      <div class="tv-head-title">${esc(partLabel)}</div>
    </div>`;
  $('backToParts').addEventListener('click', () => { S.activePart = null; renderParts(S.parts); }, { passive: true });
  appendQualityCards(list, links);
}

function renderQualities(links) {
  const list = $('filesList');
  list.innerHTML = '';
  appendQualityCards(list, links);
}

// every quality is listed. cloud ones get fast/cloud buttons; "drive" ones open the FilesDL page
// in the user's own browser (see renderFFServerButtons, reason "external").
function appendQualityCards(list, links) {
  const frag = document.createDocumentFragment();
  // direct (cloud) qualities first, drive (external page) after; original order kept inside each group
  const ordered = [...links.filter(l => l.dltype !== 'drive'), ...links.filter(l => l.dltype === 'drive')];
  ordered.forEach(link => frag.appendChild(makeQualityCard(link)));
  list.appendChild(frag);
  prefetchServers(ordered.filter(l => l.dltype !== 'drive'));   // cloud links only — drive links are heavy (22 proxies), prefetch only on click
}

// filmyfly cards (filename nahi hota isliye quality dikhao)
function makeQualityCard(link) {
  const card = document.createElement('div');
  card.className = 'file-card';
  const qual = link.quality || 'HD';
  const size = link.size   || '—';

  card.innerHTML = `
    <div class="file-ico">🎞️</div>
    <div class="file-meta">
      <div class="file-name">${esc(qual)}</div>
      <div class="file-tags">
        <span class="tag tag-s">💾 ${esc(size)}</span>
      </div>
    </div>
    <div class="file-arrow">›</div>`;

  card.addEventListener('click', () => {
    S.activeLink = link;
    const _pt = (S.parts.length > 1 && S.activePart != null) ? (S.parts[S.activePart]?.label || null) : null;
    track('download_click', { title: S.movie?.title, quality: qual, size, source: 'Server 1', ...(_pt ? { part: _pt } : {}) });
    openFFDownload(link);
  }, { passive: true });
  return card;
}


// filmyfly download page
function openFFDownload(link) {
  show('download');
  const qual  = link.quality || 'HD';
  const size  = link.size   || '—';
  const title = S.movie?.title || '';
  // series: say which part this download belongs to (single-part movies have no label)
  const partLabel = (S.parts.length > 1 && S.activePart != null) ? (S.parts[S.activePart]?.label || '') : '';

  $('dlCard').innerHTML = `
    <div class="dl-bar"></div>
    <div class="dl-header">
      ${S.movie?.poster
        ? `<img class="dl-poster" src="${esc(S.movie.poster)}" alt="" onerror="this.outerHTML='<div class=&quot;dl-icon&quot;>🎬</div>'">`
        : '<div class="dl-icon">🎬</div>'}
      <div class="dl-title">${esc(title)}</div>
    </div>
    <div class="dl-meta">
      <div class="dl-meta-item"><span class="dl-meta-emoji">🏆</span><span class="dl-meta-label">Quality</span><span class="dl-meta-val">${esc(qual)}</span></div>
      <div class="dl-meta-item"><span class="dl-meta-emoji">💾</span><span class="dl-meta-label">Size</span><span class="dl-meta-val">${esc(size)}</span></div>
      ${partLabel ? `<div class="dl-meta-item"><span class="dl-meta-emoji">📁</span><span class="dl-meta-label">Part</span><span class="dl-meta-val">${esc(partLabel)}</span></div>` : ''}
    </div>
    <div class="dl-body">
      <div id="ffServersWrap">
        <div class="state-wrap" style="display:flex">
          <div class="spinner"></div>
          <p>Servers dhoondh rahe hain...</p>
        </div>
      </div>
    </div>`;

  const wrap = $('ffServersWrap');
  const myLink = link;
  const fetchServers = async (attempt = 0) => {
    let r = null;
    const pre = attempt === 0 ? PREFETCH.get(myLink.fid) : null;
    if (pre && Date.now() - pre.t < 300_000) r = await pre.p;
    const empty = d => !d || (!d.cloud && !d.fffast && !d.pixel && d.reason !== 'blocked');
    if (!r || !r.ok || !r.data || (pre && empty(r.data))) {
      PREFETCH.delete(myLink.fid);
      try { r = await getJSON(`/api/servers?c=2&dltype=${encodeURIComponent(myLink.dltype)}&fid=${encodeURIComponent(myLink.fid)}`); }
      catch { r = null; }
    }
    if (S.activeLink !== myLink) return;

    if (r?.ok && r.data?.reason === 'blocked') {
      const p = wrap.querySelector('p');
      if (p) p.textContent = attempt < 4 ? 'Link dhoondh rahe hain...' : `Thoda time lag raha hai... (${attempt + 1})`;
      await new Promise(res => setTimeout(res, 1000));
      if (S.activeLink !== myLink) return;
      return fetchServers(attempt + 1);
    }

    if (r && r.ok && r.data) return renderFFServerButtons(r.data, title, qual, size, () => { PREFETCH.delete(myLink.fid); show1(); });
    // network/timeout — 2s gap, infinite retry
    const p = wrap.querySelector('p');
    if (p) p.textContent = 'Connection slow hai, retry ho rahi hai...';
    await new Promise(res => setTimeout(res, 2000));
    if (S.activeLink !== myLink) return;
    return fetchServers(attempt + 1);
  };
  const show1 = () => {
    wrap.innerHTML = `<div class="state-wrap" style="display:flex"><div class="spinner"></div><p>Servers dhoondh rahe hain...</p></div>`;
    fetchServers(0);
  };
  fetchServers(0);
}

// Pixeldrain refuses its direct file API when the link is opened from elsewhere (a friend's chat:
// "hotlink_detected"), so copy/share hand out the file's page, which has its own Download button.
const pixelPage = u => { const m = /pixeldrain\.[a-z]+\/api\/file\/([A-Za-z0-9]+)/.exec(u || ''); return m ? `https://pixeldrain.dev/u/${m[1]}` : u; };

function renderFFServerButtons(data, title, qual, size, onRetry) {
  const hasShare = !!navigator.share;
  const wrap = $('ffServersWrap');
  if (!data.fffast && !data.cloud && !data.pixel) {
    const msgs = {
      blocked:        'Server abhi busy / blocked hai, thodi der baad dobara try karo',
      not_offered:    'Is quality ke liye Fast/Cloud/Pixeldrain server nahi hai, dusri quality try karo',
      format_changed: 'Site ka format badal gaya lagta hai, developer ko batao',
    };
    // "blocked" after exhausting all auto-retries — show manual retry with explanation
    if (data.reason === 'blocked' && onRetry) { track('server_error', { title, qual, reason: 'blocked' }); showRetry(wrap, 'Server abhi busy hai', msgs.blocked, onRetry); return; }
    // "blocked" without onRetry (shouldn't happen) — fall through to generic message
    track('server_error', { title, qual, reason: data.reason || 'no_server' });
    if (onRetry) { showRetry(wrap, 'Koi server nahi mila', msgs[data.reason] || 'Abhi koi server available nahi hai — dobara try karo', onRetry); return; }
    wrap.innerHTML = `<div class="state-wrap" style="display:flex"><div class="state-icon">😕</div><p>${esc(msgs[data.reason] || 'Koi server available nahi hai abhi')}</p></div>`;
    return;
  }
  wrap.innerHTML = '';

  if (data.fffast) {
    const card = document.createElement('div');
    card.className = 'dl-action-card';
    card.innerHTML = `
      <div class="dl-action-top">
        <div class="dl-action-ico">⚡</div>
        <div class="dl-action-info">
          <div class="dl-action-title">10Gbps Fast Download</div>
          <div class="dl-action-sub">⭐ Recommended · Sabse tez</div>
        </div>
        <div class="dl-action-btns">
          <button class="btn-copy" id="copyFf">📋 Copy</button>
          ${hasShare ? '<button class="btn-share" id="shareFf">📤 Share</button>' : ''}
        </div>
      </div>
      <a class="btn-dl" href="${esc(data.fffast)}" target="_blank" rel="noopener noreferrer">⬇️ Download Karo</a>`;
    wrap.appendChild(card);
    card.querySelector('a.btn-dl').addEventListener('click', () => { track('download_start', { title, qual, source: 'Fast' }); }, { passive: true });
    card.querySelector('#copyFf').addEventListener('click', () => {
      navigator.clipboard.writeText(data.fffast).then(() => toast('📋 Fast link copy ho gaya!')).catch(() => {});
      track('link_copy', { title, qual, source: 'Fast' });
    }, { passive: true });
    const sf = card.querySelector('#shareFf');
    if (sf) sf.addEventListener('click', () => { navigator.share({ title, url: data.fffast }).catch(() => {}); track('link_share', { title, qual, source: 'Fast' }); }, { passive: true });
  }

  if (data.cloud) {
    const card2 = document.createElement('div');
    card2.className = 'dl-action-card';
    card2.style.marginTop = data.fffast ? '12px' : '0';
    card2.innerHTML = `
      <div class="dl-action-top">
        <div class="dl-action-ico">☁️</div>
        <div class="dl-action-info">
          <div class="dl-action-title">Cloud Direct</div>
          <div class="dl-action-sub">${data.fffast ? 'CDN server · Direct file' : '⭐ Recommended · Direct CDN'}</div>
        </div>
        <div class="dl-action-btns">
          <button class="btn-copy" id="copyCloud">📋 Copy</button>
          ${hasShare ? '<button class="btn-share" id="shareCloud">📤 Share</button>' : ''}
        </div>
      </div>
      <a class="btn-dl" href="${esc(data.cloud)}" target="_blank" rel="noopener noreferrer">☁️ Cloud Download</a>`;
    wrap.appendChild(card2);
    card2.querySelector('a.btn-dl').addEventListener('click', () => { track('download_start', { title, qual, source: 'Cloud' }); }, { passive: true });
    card2.querySelector('#copyCloud').addEventListener('click', () => {
      navigator.clipboard.writeText(data.cloud).then(() => toast('📋 Cloud link copy ho gaya!')).catch(() => {});
      track('link_copy', { title, qual, source: 'Cloud' });
    }, { passive: true });
    const sc = card2.querySelector('#shareCloud');
    if (sc) sc.addEventListener('click', () => { navigator.share({ title, url: data.cloud }).catch(() => {}); track('link_share', { title, qual, source: 'Cloud' }); }, { passive: true });
  }

  // Pixeldrain: opens the file's page on pixeldrain (its Download button starts the file). The direct
  // API link is refused in browsers (403 hotlink_detected), so the page is the only link that works here.
  if (data.pixel) {
    const card3 = document.createElement('div');
    card3.className = 'dl-action-card';
    card3.style.marginTop = (data.fffast || data.cloud) ? '12px' : '0';
    card3.innerHTML = `
      <div class="dl-action-top">
        <div class="dl-action-ico">🚀</div>
        <div class="dl-action-info">
          <div class="dl-action-title">Pixeldrain</div>
          <div class="dl-action-sub">${(data.fffast || data.cloud) ? 'Tez · page pe Download dabao' : '⭐ Page khulega · wahan Download dabao'}</div>
        </div>
        <div class="dl-action-btns">
          <button class="btn-copy" id="copyPixel">📋 Copy</button>
          ${hasShare ? '<button class="btn-share" id="sharePixel">📤 Share</button>' : ''}
        </div>
      </div>
      <a class="btn-dl" href="${esc(pixelPage(data.pixel))}" target="_blank" rel="noopener noreferrer">🚀 Pixeldrain Download</a>`;
    wrap.appendChild(card3);
    card3.querySelector('a.btn-dl').addEventListener('click', () => { track('download_start', { title, qual, source: 'Pixeldrain' }); }, { passive: true });
    card3.querySelector('#copyPixel').addEventListener('click', () => {
      navigator.clipboard.writeText(pixelPage(data.pixel)).then(() => toast('📋 Pixeldrain link copy ho gaya!')).catch(() => {});
      track('link_copy', { title, qual, source: 'Pixeldrain' });
    }, { passive: true });
    const sp = card3.querySelector('#sharePixel');
    if (sp) sp.addEventListener('click', () => { navigator.share({ title, url: pixelPage(data.pixel) }).catch(() => {}); track('link_share', { title, qual, source: 'Pixeldrain' }); }, { passive: true });
  }
}


// 

async function loadPFMovie(m) {
  S.pfFiles  = [];
  S.pfSeason = null;
  show('files');
  setMovieHead(m);
  setFilesLoading('Files dhoondh rahe hain... 🔍');

  try {
    if (m.mediaType === 'tv') {
      // TV — load seasons first
      const { data: sd } = await getJSON(`/api/pf/seasons?title=${encodeURIComponent(m.title)}`);
      hideFilesLoading();
      if (sd?.poster && !m.poster) { S.movie = { ...m, poster: sd.poster }; setMovieHead(S.movie); }
      if (!sd?.seasons?.length) {
        $('filesList').innerHTML = emptyHTML('Seasons nahi mile', 'Baad mein try karo');
        return;
      }
      renderPFSeasons(sd.seasons, m.title);
    } else {
      // Movie — load files directly
      const { data: fd } = await getJSON(`/api/pf/files?title=${encodeURIComponent(m.title)}`);
      hideFilesLoading();
      if (fd?.poster && !m.poster) { S.movie = { ...m, poster: fd.poster }; setMovieHead(S.movie); }
      S.pfFiles = fd?.files || [];
      renderPFFiles(S.pfFiles);
    }
  } catch {
    hideFilesLoading();
    $('filesList').innerHTML = emptyHTML('Kuch gadbad ho gayi', 'Dobara try karo');
  }
}

function renderPFSeasons(seasons, title) {
  const list = $('filesList');
  list.innerHTML = `<div class="tv-head"><div class="tv-head-title">📺 Season Select Karo</div></div><div class="tv-grid" id="seasonsGrid"></div>`;
  const grid = $('seasonsGrid');
  seasons.forEach(s => {
    const btn = document.createElement('button');
    btn.className = 'tv-btn';
    btn.innerHTML = `<div class="tv-btn-ico">📺</div><div class="tv-btn-lbl">Season ${s}</div>`;
    btn.addEventListener('click', () => loadPFEpisodes(title, s), { passive: true });
    grid.appendChild(btn);
  });
}

async function loadPFEpisodes(title, season) {
  S.pfSeason = season;
  setFilesLoading(`Season ${season} ke episodes...`);
  try {
    const { data: ed } = await getJSON(`/api/pf/episodes?title=${encodeURIComponent(title)}&season=${season}`);
    hideFilesLoading();
    if (!ed?.buttons?.length) { $('filesList').innerHTML = emptyHTML('Episodes nahi mile', ''); return; }
    const list = $('filesList');
    list.innerHTML = `
      <div class="tv-head">
        <button class="tv-back" id="backToSeasons">← Seasons</button>
        <div class="tv-head-title">Season ${season}</div>
      </div>
      <div class="tv-grid" id="epsGrid"></div>`;
    $('backToSeasons').addEventListener('click', () => { S.pfSeason = null; loadPFMovie(S.movie); }, { passive: true });
    const grid = $('epsGrid');
    ed.buttons.forEach(ep => {
      const btn = document.createElement('button');
      btn.className = `tv-btn${ep.isComplete ? ' tv-btn-complete' : ''}`;
      btn.innerHTML = `<div class="tv-btn-ico">${ep.isComplete ? '📦' : '▶️'}</div><div class="tv-btn-lbl">${esc(ep.label)}</div>`;
      btn.addEventListener('click', async () => {
        setFilesLoading('Files load ho rahi hain...');
        const tvPath = ep.path.replace(/^\//, '').split('/').map(decodeURIComponent).join('/');
        const { data: fd } = await getJSON(`/api/pf/files?tvPath=${encodeURIComponent(tvPath)}`).catch(() => ({ data: { files: [] } }));
        hideFilesLoading();
        S.pfFiles = fd?.files || [];
        renderPFFilesWithBack(S.pfFiles, title, season);
      }, { passive: true });
      grid.appendChild(btn);
    });
  } catch {
    hideFilesLoading();
    $('filesList').innerHTML = emptyHTML('Load nahi hua', 'Dobara try karo');
  }
}

function renderPFFilesWithBack(files, title, season) {
  const list = $('filesList');
  list.innerHTML = `
    <div class="tv-head">
      <button class="tv-back" id="backToEps">← Episodes</button>
    </div>`;
  $('backToEps').addEventListener('click', () => loadPFEpisodes(title, season), { passive: true });
  const wrap = document.createElement('div');
  list.appendChild(wrap);
  renderPFFilesInto(wrap, files);
}

function renderPFFiles(files) {
  const list = $('filesList');
  list.innerHTML = '';
  renderPFFilesInto(list, files);
}

function renderPFFilesInto(container, files) {
  if (!files.length) {
    container.innerHTML = emptyHTML('Koi file nahi mili', '');
    return;
  }
  // sort highest quality first — same as original
  const sorted = [...files].sort((a, b) => (b.quality || 0) - (a.quality || 0));
  const frag   = document.createDocumentFragment();
  sorted.forEach(f => frag.appendChild(makePFFileCard(f)));
  container.appendChild(frag);
}

function makePFFileCard(f) {
  const card   = document.createElement('div');
  card.className = 'file-card';
  const qual   = f.quality ? `${f.quality}p` : 'HD';
  const size   = fmtSize(f.size);
  const langs  = (f.languages || []).join(' + ') || '—';
  const isDual = (f.languages || []).length > 1;
  const name   = f.name || f.caption || '—';

  card.innerHTML = `
    <div class="file-ico">🎞️</div>
    <div class="file-meta">
      <div class="file-name" title="${esc(name)}">${esc(name)}</div>
      <div class="file-tags">
        <span class="tag tag-q">🏆 ${qual}</span>
        <span class="tag tag-s">💾 ${size}</span>
        <span class="tag tag-l">🎧 ${langs}</span>
        ${isDual ? '<span class="tag tag-d">🌍 DUAL</span>' : ''}
      </div>
    </div>
    <div class="file-arrow">›</div>`;

  card.addEventListener('click', () => {
    track('download_click', { title: S.movie?.title, quality: qual, source: 'Server 2', season: S.pfSeason });
    openPFDownload(f);
  }, { passive: true });
  return card;
}

// pf download logic
function openPFDownload(file) {
  show('download');
  const qual     = file.quality ? `${file.quality}p` : 'HD';
  const size     = fmtSize(file.size);
  const langs    = (file.languages || []).join(' + ') || '—';
  const name     = file.name || file.caption || '—';
  const hasShare = !!navigator.share;

  $('dlCard').innerHTML = `
    <div class="dl-bar"></div>
    <div class="dl-header">
      ${S.movie?.poster
        ? `<img class="dl-poster" src="${esc(S.movie.poster)}" alt="" onerror="this.outerHTML='<div class=&quot;dl-icon&quot;>🎬</div>'">`
        : '<div class="dl-icon">🎬</div>'}
      <div class="dl-title">${esc(name)}</div>
    </div>
    <div class="dl-meta">
      <div class="dl-meta-item"><span class="dl-meta-emoji">🏆</span><span class="dl-meta-label">Quality</span><span class="dl-meta-val">${qual}</span></div>
      <div class="dl-meta-item"><span class="dl-meta-emoji">💾</span><span class="dl-meta-label">Size</span><span class="dl-meta-val">${size}</span></div>
      <div class="dl-meta-item"><span class="dl-meta-emoji">🎧</span><span class="dl-meta-label">Audio</span><span class="dl-meta-val" style="font-size:.7rem">${langs}</span></div>
    </div>
    <div class="dl-body">
      <div class="dl-pill">
        <span class="dl-pill-ico">⚡</span>
        <span>Ek click mein <strong>instant link</strong> milega — 6 ghante valid hoga 🕐</span>
      </div>
      <button class="btn-gen" id="genBtn">✨ Link Generate Karo</button>
      <div class="dl-actions" id="dlActions">
        <div class="dl-action-card">
          <div class="dl-action-top">
            <div class="dl-action-ico">⬇️</div>
            <div class="dl-action-info">
              <div class="dl-action-title">⚡ Direct Download</div>
              <div class="dl-action-sub">Device mein save karo · Full speed</div>
            </div>
            <div class="dl-action-btns">
              <button class="btn-copy" id="copyBtn">📋 Copy</button>
              ${hasShare ? '<button class="btn-share" id="shareBtn">📤 Share</button>' : ''}
            </div>
          </div>
          <a class="btn-dl" id="dlBtn" href="#" target="_blank" rel="noopener noreferrer">⬇️ Download Karo</a>
        </div>
        <div class="expire-row" id="expireRow">Links 6 ghante valid hain ⏱️</div>
      </div>
    </div>`;

  $('genBtn').addEventListener('click', () => generatePFLink(file, name), { once: true });
}

function generatePFLink(file, name) {
  const btn   = $('genBtn');
  btn.disabled = true;
  btn.textContent = '✅ Link Ready!';

  track('link_generate', {
    title: file.name || file.caption,
    quality: file.quality,
    size: fmtSize(file.size),
    languages: (file.languages || []).join('+'),
  });

  const token = makeToken(file.fileUniqueId, file.chatId, file.messageId);
  const url   = dlUrl(token);

  $('dlBtn').href = url;
  $('dlBtn').addEventListener('click', () => { track('download_start', { title: name, source: 'Server 2' }); }, { passive: true, once: true });

  $('copyBtn').addEventListener('click', () => {
    navigator.clipboard.writeText(url).then(() => toast('📋 Link copy ho gaya!')).catch(() => {});
    track('link_copy', { title: name, source: 'Server 2' });
  }, { passive: true, once: true });

  const shareBtn = $('shareBtn');
  if (shareBtn) {
    shareBtn.addEventListener('click', () => {
      navigator.share({ title: name || 'Download Link', text: `🎬 ${name} download karo — 6 ghante valid`, url }).catch(() => {});
      track('link_share', { title: name, source: 'Server 2' });
    }, { passive: true, once: true });
  }

  $('dlActions').classList.add('show');
}

//

function emptyHTML(title, sub) {
  return `<div class="state-wrap" style="display:flex">
    <div class="state-icon">😕</div>
    <h3>${esc(title)}</h3>
    ${sub ? `<p>${esc(sub)}</p>` : ''}
  </div>`;
}

// error state with a "try again" button; onRetry runs when it is pressed
function showRetry(container, title, sub, onRetry) {
  container.innerHTML = `<div class="state-wrap" style="display:flex">
    <div class="state-icon">⚠️</div>
    <h3>${esc(title)}</h3>
    ${sub ? `<p>${esc(sub)}</p>` : ''}
    <button class="btn-gen retry-btn" type="button" style="max-width:220px;margin-top:14px">🔄 Dobara try karo</button>
  </div>`;
  container.querySelector('.retry-btn').addEventListener('click', onRetry, { once: true });
}

// fetch JSON with a hard timeout so a stuck request can never leave a spinner running forever.
// resolves { ok, status, data }; rejects only on network error / timeout.
async function getJSON(url, ms = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    let data = null;
    try { data = await r.json(); } catch { /* non-json body */ }
    return { ok: r.ok, status: r.status, data };
  } finally { clearTimeout(t); }
}

// all qualities are prefetched quietly as soon as the list shows,
// so by the time the user taps one the answer is usually already there (cached 5 min).
const PREFETCH = new Map();
function prefetchServers(links) {
  links.forEach(l => {
    const hit = PREFETCH.get(l.fid);
    if (hit && Date.now() - hit.t < 300_000) return;
    PREFETCH.set(l.fid, {
      t: Date.now(),
      p: getJSON(`/api/servers?c=2&dltype=${encodeURIComponent(l.dltype)}&fid=${encodeURIComponent(l.fid)}`).catch(() => null),
    });
  });
}

function setMovieHead(info) {
  $('movieHead').innerHTML = `
    ${info.poster ? `<img class="movie-thumb" src="${esc(info.poster)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}
    <div>
      <div class="movie-head-title">${esc(info.title)}</div>
      ${info.category ? `<div class="movie-head-sub">📂 ${esc(info.category)}</div>` : info.year ? `<div class="movie-head-sub">📅 ${esc(info.year)}</div>` : ''}
    </div>`;
}

function setFilesLoading(msg) {
  $('filesList').innerHTML = '';
  $('filesLoadingMsg').textContent = msg;
  showEl('filesLoading');
}

function hideFilesLoading() { hideEl('filesLoading'); }

// back from download screen
function handleBackToFiles() {
  S.activeLink = null;
  show('files');
  if (!S.movie) { show('results'); return; }

  if (S.movie.source === 'potterflix') {
    // re-render whatever was showing
    if (S.pfFiles.length) {
      if (S.pfSeason !== null) {
        renderPFFilesWithBack(S.pfFiles, S.movie.title, S.pfSeason);
      } else {
        renderPFFiles(S.pfFiles);
      }
    } else {
      loadPFMovie(S.movie);
    }
    return;
  }

  // filmyfly
  if (!S.parts.length) { show('results'); return; }
  if (S.parts.length > 1 && S.activePart !== null) {
    renderQualitiesWithBack(S.parts[S.activePart].links, S.parts[S.activePart].label);
  } else if (S.parts.length > 1) {
    renderParts(S.parts);
  } else {
    renderQualities(S.parts[0].links);
  }
}

// 

let _adminPass = '';

function openAdmin() { showEl('adminOverlay', 'flex'); $('adminPassInput').focus(); }
function closeAdmin() {
  hideEl('adminOverlay');
  showEl('adminAuth', 'block');
  hideEl('adminLogs');
  $('adminPassInput').value = '';
  $('adminPassErr').textContent = '';
  if($('adminClearBtn')) $('adminClearBtn').style.display = 'none';
  _adminPass = '';
}

async function submitAdminPass() {
  const pass = $('adminPassInput').value;
  const btn  = $('adminPassBtn');
  if (!pass) return;
  btn.disabled = true;
  btn.textContent = 'Checking...';
  $('adminPassErr').textContent = '';
  try {
    const res  = await fetch('/api/admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pass }) });
    const data = await res.json();
    if (!data.ok) {
      $('adminPassErr').textContent = '❌ Wrong password';
      $('adminPassInput').value = '';
      $('adminPassInput').focus();
    } else {
      _adminPass = pass;
      hideEl('adminAuth');
      showEl('adminLogs', 'flex');
      renderAdminLogs(data.logs || [], data.stats || {}, data.users || {});
    }
  } catch { $('adminPassErr').textContent = '❌ Server error, try again'; }
  finally { btn.disabled = false; btn.textContent = 'Unlock →'; }
}


async function clearAdminLogs() {
  if (!_adminPass || !confirm('Sach me saare logs delete karne hain?')) return;
  const btn = $('adminClearBtn');
  btn.textContent = 'Clearing...';
  try {
    const res = await fetch('/api/admin/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: _adminPass }) });
    const data = await res.json();
    if (data.ok) await refreshAdmin(); // refresh — renderAdminLogs button chhupa dega
  } catch {}
  btn.textContent = '🗑️ Clear';
}

const ACTION_LABEL = {
  visit: '👋 Site kholi', search: '🔍 Search', movie_click: '🎬 Movie Clicked', part_click: '📁 Part Clicked',
  download_click: '⬇️ Quality Chuna', download_start: '🚀 Download Shuru',
  link_generate: '🔗 Link Banaya',
  link_copy: '📋 Copied', link_share: '📤 Shared', server_error: '❌ Error',
  // from the Android app
  app_open: '📲 App kholi', movie_open: '🎬 Movie kholi', watch: '▶️ Online dekhi',
  watch_offline: '📼 Download se dekhi', download_done: '✅ Download pura', update_install: '⬆️ Update install',
  // website → app
  app_strip: '🐣 App guide khola', app_download: '📥 App APK download',
};
const isApp = l => l.data?.src === 'app';
const SERVER_NAME = { cloud: 'Cloud', pixel: 'Pixeldrain', fast: 'Fast' };

function fmtTime(ts) {
  if (!ts) return '';
  const d   = new Date(ts);
  const now = new Date();
  const isSameDay  = d.toDateString() === now.toDateString();
  const yesterday  = new Date(now); yesterday.setDate(now.getDate() - 1);
  const isYesterday = d.toDateString() === yesterday.toDateString();
  const time = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
  if (isSameDay)    return time;
  if (isYesterday)  return `Kal ${time}`;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ', ' + time;
}

let _adminTab = 'all';
let _adminLogs = [];
let _adminUsers = {};        // uid -> { device, os, browser, name, num, first, last }
let _adminUserFilter = null; // uid to filter logs by, or null = show all

function buildLogEntry(log) {
  const d = log.data || {};
  let detail = '';
  if (d.query) detail = `"${d.query}"`;
  else if (d.title && d.quality) detail = `${d.title} · ${d.quality}${d.part ? ` · ${d.part}` : ''}`;
  else if (d.title) detail = d.title;
  else if (d.part)  detail = d.part;
  const u     = (log.uid && _adminUsers[log.uid]) || null;
  const model = log.device || 'Unknown';
  const label = u?.name || (u?.num ? `${model} #${u.num}` : model);
  const icon  = log.kind === 'pc' ? '💻' : log.kind === 'tablet' ? '📟' : '📱';
  const meta  = [u?.name ? model : null, log.os, log.browser].filter(Boolean).join(' · ');
  const srcTxt = isApp(log)
    ? ['📲 App', SERVER_NAME[d.server] || d.server, d.auto ? 'auto' : null, d.late ? `${d.late} min late` : null].filter(Boolean).join(' · ')
    : d.source;
  const src = srcTxt ? ` <span class="admin-log-src">${esc(srcTxt)}</span>` : '';
  const isActive = _adminUserFilter === log.uid;
  const cls = ['download_click','download_start','download_done'].includes(log.action) ? ' entry-download'
             : log.action === 'server_error' ? ' entry-error'
             : ['link_copy','link_share'].includes(log.action) ? ' entry-copy' : '';
  const entry = document.createElement('div');
  entry.className = `admin-log-entry${cls}${isActive ? ' entry-focused' : ''}`;
  entry.innerHTML = `
    <div class="admin-log-row1">
      <span class="admin-log-device${log.uid ? ' can-filter' : ''}" ${log.uid ? `data-uid="${esc(log.uid)}" title="Filter karo"` : ''}>
        ${log.uid ? `<span class="admin-log-dot" style="background:${uidColor(log.uid)}"></span>` : ''}${icon} ${esc(label)}
      </span>
      <span class="admin-log-time">${fmtTime(log.ts)}</span>
    </div>
    <div class="admin-log-action">${ACTION_LABEL[log.action] || esc(log.action)}${detail ? ` — <span class="admin-log-movie">${esc(detail)}</span>` : ''}${src}</div>
    ${meta ? `<div class="admin-log-meta">${esc(meta)}</div>` : ''}`;
  return entry;
}

// every friend keeps one fixed colour, so two same-model phones are easy to tell apart at a glance
function uidColor(uid) {
  let h = 0;
  for (let i = 0; i < uid.length; i++) h = (h * 31 + uid.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360} 75% 60%)`;
}

async function refreshAdmin() {
  if (!_adminPass) return;
  try {
    const res  = await fetch('/api/admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: _adminPass }) });
    const data = await res.json();
    if (data.ok) renderAdminLogs(data.logs || [], data.stats || {}, data.users || {});
  } catch {}
}

async function renameFriend(uid, u) {
  if (!_adminPass) return;
  if (!u) { toast('❌ User nahi mila'); return; }
  const name = prompt(`${u.device}${u.num ? ` #${u.num}` : ''} — naam do (khaali = naam hatao)`, u.name || '');
  if (name === null) return;
  try {
    const res  = await fetch('/api/admin/name', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: _adminPass, uid, name }) });
    const data = await res.json();
    if (data.ok) { await refreshAdmin(); toast(name.trim() ? '✅ Naam save ho gaya' : '🗑️ Naam hata diya'); }
    else toast('❌ Naam save nahi hua');
  } catch { toast('❌ Naam save nahi hua'); }
}

function renderFriendsTab(users) {
  const listEl = $('adminLogList');
  const sortedUsers = Object.entries(users).sort((a, b) => (b[1].last || 0) - (a[1].last || 0));
  if (!sortedUsers.length) {
    listEl.innerHTML = `<div class="admin-empty">📭 ${_adminSrc === 'app' ? 'Abhi kisi phone ne app nahi kholi' : 'Koi friend abhi tak nahi aaya'}</div>`;
    return;
  }
  const dlByUid = {};
  _adminLogs.forEach(l => { if (l.uid && l.action === 'download_start') dlByUid[l.uid] = (dlByUid[l.uid] || 0) + 1; });

  const frag = document.createDocumentFragment();
  sortedUsers.forEach(([uid, u]) => {
    const icon  = u.kind === 'pc' ? '💻' : u.kind === 'tablet' ? '📟' : '📱';
    const label = u.name || (u.num ? `${u.device} #${u.num}` : u.device);
    const dls   = dlByUid[uid] || 0;
    const card  = document.createElement('div');
    card.className = 'admin-friend-card';
    card.innerHTML = `
      <div class="admin-friend-top">
        <span class="admin-log-dot" style="background:${uidColor(uid)}"></span>
        <span class="admin-friend-name">${icon} ${esc(label)}</span>
        <button class="admin-friend-rename" data-uid="${esc(uid)}" title="Naam do">✏️</button>
      </div>
      <div class="admin-friend-meta">${esc([u.os, u.browser].filter(Boolean).join(' · '))}</div>
      <div class="admin-friend-stats">
        <span>📊 ${u.events || 0}</span>
        <span>🚀 ${dls}</span>
        <span>🕐 ${fmtTime(u.last)}</span>
      </div>`;
    card.querySelector('.admin-friend-rename').addEventListener('click', e => { e.stopPropagation(); renameFriend(uid, u); });
    card.addEventListener('click', () => {
      _adminTab = 'all';
      _adminUserFilter = uid;
      $('adminTabs')?.querySelectorAll('.admin-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === 'all'));
      renderFilteredLogs();
    });
    frag.appendChild(card);
  });
  listEl.innerHTML = '';
  listEl.appendChild(frag);
}

function renderFilteredLogs() {
  const listEl = $('adminLogList');

  // Filter bar — always reconcile before any early return
  let filterBar = $('adminFilterBar');
  if (_adminUserFilter) {
    const u = _adminUsers[_adminUserFilter];
    const lbl = u?.name || (u?.num ? `${u.device} #${u.num}` : u?.device) || '—';
    if (!filterBar) {
      filterBar = document.createElement('div');
      filterBar.id = 'adminFilterBar';
      filterBar.className = 'admin-filter-bar';
      listEl.parentNode.insertBefore(filterBar, listEl);
    }
    filterBar.innerHTML = `🔍 <strong>${esc(lbl)}</strong> <button class="admin-filter-clear" id="adminFilterClear">✕ Clear</button>`;
    $('adminFilterClear')?.addEventListener('click', () => { _adminUserFilter = null; renderFilteredLogs(); });
  } else {
    if (filterBar) filterBar.remove();
  }

  // Friends tab has its own render
  if (_adminTab === 'friends') { renderFriendsTab(_adminUsers); return; }

  let filtered = TAB_FILTER[_adminTab] ? _adminLogs.filter(TAB_FILTER[_adminTab]) : _adminLogs;
  if (_adminUserFilter) filtered = filtered.filter(l => l.uid === _adminUserFilter);

  if (!filtered.length) {
    listEl.innerHTML = `<div class="admin-empty">📭 ${_adminTab === 'all' && !_adminUserFilter ? 'Abhi tak koi activity nahi' : 'Yahan kuch nahi'}</div>`;
    return;
  }
  const frag = document.createDocumentFragment();
  filtered.forEach(log => frag.appendChild(buildLogEntry(log)));
  listEl.innerHTML = '';
  listEl.appendChild(frag);
}

// The panel has two sections — 🌐 Website and 📲 App (the Android app) — each with its own numbers,
// tabs and people. Events from the app carry data.src = 'app'; app phones report browser "Lallu App".
let _adminSrc = 'web';
let _adminAllLogs = [];
let _adminAllUsers = {};
const TAB_FILTER = {
  downloads: l => ['download_start', 'download_done'].includes(l.action),
  errors:    l => l.action === 'server_error',
  copies:    l => ['link_copy', 'link_share'].includes(l.action),
  search:    l => l.action === 'search',
  watch:     l => ['watch', 'watch_offline'].includes(l.action),
};
const SRC_TABS = { web: ['all', 'downloads', 'errors', 'copies', 'friends'], app: ['all', 'search', 'watch', 'downloads', 'copies', 'friends'] };

function renderAdminLogs(logs, stats, users = {}) {
  _adminAllLogs  = logs;
  _adminAllUsers = users;
  const clearBtn = $('adminClearBtn');
  if (clearBtn) clearBtn.style.display = logs.length ? 'block' : 'none';
  renderAdminSection();
}

function renderAdminSection() {
  const app = _adminSrc === 'app';
  const isAppUser = u => u?.browser === 'Lallu App';
  _adminLogs  = _adminAllLogs.filter(l => isApp(l) === app);
  _adminUsers = Object.fromEntries(Object.entries(_adminAllUsers).filter(([, u]) => isAppUser(u) === app));
  const logs  = _adminLogs;
  const count = f => logs.filter(f).length;

  const statsEl = $('adminStats');
  const listEl  = $('adminLogList');

  // Website / App switch (built once, above the numbers)
  let srcEl = $('adminSrc');
  if (!srcEl) {
    srcEl = document.createElement('div');
    srcEl.id = 'adminSrc';
    srcEl.className = 'admin-src';
    srcEl.innerHTML = `<button data-src="web">🌐 Website</button><button data-src="app">📲 App</button>`;
    statsEl.parentNode.insertBefore(srcEl, statsEl);
    srcEl.addEventListener('click', e => {
      const b = e.target.closest('[data-src]');
      if (!b || b.dataset.src === _adminSrc) return;
      _adminSrc = b.dataset.src;
      _adminTab = 'all';
      _adminUserFilter = null;
      renderAdminSection();
    });
  }
  const appEvents = _adminAllLogs.filter(isApp).length;
  srcEl.querySelectorAll('[data-src]').forEach(b => {
    b.classList.toggle('active', b.dataset.src === _adminSrc);
    const n = b.dataset.src === 'app' ? appEvents : _adminAllLogs.length - appEvents;
    b.innerHTML = `${b.dataset.src === 'app' ? '📲 App' : '🌐 Website'} <span>${n}</span>`;
  });

  const people    = Object.keys(_adminUsers).length || new Set(logs.map(l => l.uid).filter(Boolean)).size;
  const downloads = count(TAB_FILTER.downloads);
  const fourth    = app ? count(TAB_FILTER.watch) : count(TAB_FILTER.errors);
  statsEl.innerHTML = `
    <div class="admin-stat"><span class="admin-stat-n">${logs.length}</span><span class="admin-stat-l">Events</span></div>
    <div class="admin-stat"><span class="admin-stat-n">${people}</span><span class="admin-stat-l">${app ? 'Phones' : 'Friends'}</span></div>
    <div class="admin-stat"><span class="admin-stat-n">${downloads}</span><span class="admin-stat-l">Downloads</span></div>
    <div class="admin-stat"><span class="admin-stat-n">${fourth}</span><span class="admin-stat-l">${app ? 'Online dekhi' : 'Errors'}</span></div>
    <button class="admin-refresh-btn" id="adminRefreshBtn" title="Refresh">🔄</button>`;
  $('adminRefreshBtn')?.addEventListener('click', async () => {
    const btn = $('adminRefreshBtn');
    if (btn) { btn.textContent = '⏳'; btn.disabled = true; }
    await refreshAdmin();
  });

  const label = tab => {
    const n = TAB_FILTER[tab] ? count(TAB_FILTER[tab]) : 0;
    switch (tab) {
      case 'all':       return `All ${logs.length}`;
      case 'downloads': return `⬇️ ${n || ''}`.trim();
      case 'errors':    return `❌ ${n || ''}`.trim();
      case 'copies':    return `📋 ${n || ''}`.trim();
      case 'search':    return `🔍 ${n || ''}`.trim();
      case 'watch':     return `▶️ ${n || ''}`.trim();
      case 'friends':   return `${app ? '📱' : '👥'} ${people}`;
      default:          return tab;
    }
  };

  // tabs are rebuilt when the section changes (each section has its own set)
  const tabs = SRC_TABS[_adminSrc];
  if (!tabs.includes(_adminTab)) _adminTab = 'all';
  let tabsEl = $('adminTabs');
  if (!tabsEl) {
    tabsEl = document.createElement('div');
    tabsEl.id = 'adminTabs';
    tabsEl.className = 'admin-tabs';
    listEl.parentNode.insertBefore(tabsEl, listEl);
    tabsEl.addEventListener('click', e => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      _adminTab = btn.dataset.tab;
      _adminUserFilter = null;
      tabsEl.querySelectorAll('.admin-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === _adminTab));
      renderFilteredLogs();
    });
  }
  if (tabsEl.dataset.src !== _adminSrc) {
    tabsEl.dataset.src = _adminSrc;
    tabsEl.innerHTML = tabs.map(t => `<button class="admin-tab" data-tab="${t}"></button>`).join('');
  }
  tabsEl.querySelectorAll('.admin-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === _adminTab);
    b.textContent = label(b.dataset.tab);
  });

  renderFilteredLogs();
}


// 

// ── App strip + install guide ──────────────────────────────────────────────
// Shown on every visit (✕ hides it only for this visit). The APK links come from /app/version.json,
// the same feed the app's own updater reads, so the newest build is always offered.
function initAppStrip() {
  const strip = $('appStrip'), guide = $('appGuide');
  if (!strip || !guide) return;
  const isAndroid = /Android/i.test(navigator.userAgent);
  let apks = null;
  const feed = fetch('/app/version.json', { cache: 'no-store' }).then(r => r.json()).then(f => { apks = f; return f; }).catch(() => null);

  const showStrip = () => { strip.hidden = false; document.body.classList.add('has-app-strip'); requestAnimationFrame(() => requestAnimationFrame(() => strip.classList.add('show'))); };
  const hideStrip = () => { strip.classList.remove('show'); document.body.classList.remove('has-app-strip'); setTimeout(() => { strip.hidden = true; }, 420); };
  setTimeout(showStrip, 1200);

  const mb = b => b ? ` (${Math.round(b / 1e6)} MB)` : '';
  const openGuide = async () => {
    track('app_strip');
    guide.hidden = false;
    const f = apks || await feed;
    const main = f?.apks?.['arm64-v8a'], old = f?.apks?.['armeabi-v7a'];
    const dl = $('appGuideDl'), alt = $('appGuideAlt');
    $('appGuideSub').textContent = isAndroid
      ? `Android · Lallu ${f?.version || ''} · 2 minute ka kaam`
      : 'Ye app sirf Android phone ke liye hai — link phone pe kholo';
    if (main) { dl.href = main.url; dl.textContent = `⬇️ APK Download karo${mb(main.size)}`; }
    alt.hidden = !old;
    alt.onclick = () => { if (!old) return; track('app_download', { abi: 'armeabi-v7a', v: f.version }); location.href = old.url; };
    dl.onclick = () => track('app_download', { abi: 'arm64-v8a', v: f?.version });
  };
  const closeGuide = () => { guide.hidden = true; };

  $('appStripGet').addEventListener('click', openGuide);
  $('appStripClose').addEventListener('click', hideStrip);
  $('appGuideClose').addEventListener('click', closeGuide);
  guide.addEventListener('click', e => { if (e.target === guide) closeGuide(); });
}

document.addEventListener('DOMContentLoaded', () => {
  initAppStrip();
  fetchClientHints();
  // once per tab session, so a friend shows up in the admin panel as soon as they open the site
  try {
    if (!sessionStorage.getItem('lallu_visit')) { sessionStorage.setItem('lallu_visit', '1'); track('visit'); }
  } catch { track('visit'); }

  const si = $('searchInput');
  const sb = $('searchBtn');

  si.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(si.value); });
  sb.addEventListener('click', () => doSearch(si.value), { passive: true });
  initLoadMore();

  // Chips scroll hint — sirf tab dikhao jab overflow ho
  const chipsEl = $('trendingChips');
  const hintEl  = document.getElementById('chipsScrollHint');
  updateChipsHint = function() {
    if (!chipsEl || !hintEl) return;
    const hasOverflow = chipsEl.scrollHeight > chipsEl.clientHeight + 4;
    const atBottom    = chipsEl.scrollHeight - chipsEl.scrollTop <= chipsEl.clientHeight + 4;
    hintEl.classList.toggle('hidden', !hasOverflow || atBottom);
  };
  if (chipsEl) {
    chipsEl.addEventListener('scroll', updateChipsHint, { passive: true });
    // loadLatestChips ke baad bhi re-check karo
    setTimeout(updateChipsHint, 1200);
  }

  // Event delegation — hardcoded + dynamic chips dono handle karta hai
  $('trendingChips')?.addEventListener('click', e => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    const q = chip.dataset.query || chip.textContent.trim();
    si.value = q;
    doSearch(q);
  }, { passive: true });

  $('navLogo')?.addEventListener('click', () => { show('hero'); setTimeout(() => si.focus(), 60); }, { passive: true });
  $('navHomeBtn')?.addEventListener('click', () => { show('hero'); setTimeout(() => si.focus(), 60); }, { passive: true });

  $('backToHero')?.addEventListener('click', () => show('hero'), { passive: true });
  $('backToResults')?.addEventListener('click', () => show('results'), { passive: true });
  $('backToFiles')?.addEventListener('click', handleBackToFiles, { passive: true });

  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); show('hero'); setTimeout(() => si.focus(), 80); }
    if (e.key === 'Escape') closeAdmin();
  });

  $('adminFab')?.addEventListener('click', openAdmin, { passive: true });
  $('adminClose')?.addEventListener('click', closeAdmin, { passive: true });
  $('adminPassBtn')?.addEventListener('click', submitAdminPass, { passive: true });
  $('adminClearBtn')?.addEventListener('click', clearAdminLogs, { passive: true });
  $('adminPassInput')?.addEventListener('keydown', e => { if (e.key === 'Enter') submitAdminPass(); });
  $('adminOverlay')?.addEventListener('click', e => { if (e.target === $('adminOverlay')) closeAdmin(); }, { passive: true });
  $('adminLogList')?.addEventListener('click', e => {
    const el = e.target.closest('.admin-log-device[data-uid]');
    if (!el) return;
    const uid = el.dataset.uid;
    _adminUserFilter = _adminUserFilter === uid ? null : uid;
    renderFilteredLogs();
  });

  // hashchange — browser back button support
  window.addEventListener('hashchange', () => {
    const name = location.hash.replace('#', '') || 'hero';
    if (SCREENS.includes(name) && name !== _currentScreen) show(name);
  });

  // nav search (visible on results screen)
  $('navSearchInput')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { doSearch($('navSearchInput').value); $('navSearchInput').blur(); }
  });

  // empty state re-search
  $('emptySearchBtn')?.addEventListener('click', () => doSearch($('emptySearchInput').value), { passive: true });
  $('emptySearchInput')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') doSearch($('emptySearchInput').value);
  });

  // clean any stale hash on fresh load — always start at hero
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  show('hero');
  // Mobile pe keyboard auto-open nahi — sirf desktop pe focus
  if (!('ontouchstart' in window)) si.focus();
  loadLatestChips();
});

// ── Latest chips for trending section ────────────────
function loadLatestChips(attempt) {
  attempt = attempt || 1;
  fetch('/api/latest?c=2', { signal: AbortSignal.timeout(8000) })
    .then(r => r.json())
    .then(data => {
      const items = data.items || [];
      if (!items.length) {
        if (attempt < 3) setTimeout(() => loadLatestChips(attempt + 1), attempt * 4000);
        return;
      }
      const wrap = $('trendingChips');
      if (!wrap) return;
      const frag = document.createDocumentFragment();
      items.forEach(item => {
        const btn = document.createElement('button');
        btn.className = 'chip';
        btn.setAttribute('role', 'listitem');
        btn.textContent = item.title;
        frag.appendChild(btn);
      });
      wrap.appendChild(frag);
      const outer = $('chipsOuter');
      if (outer) outer.hidden = false;
      updateChipsHint();
    })
    .catch(() => { if (attempt < 3) setTimeout(() => loadLatestChips(attempt + 1), attempt * 4000); });
}

