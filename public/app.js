(() => {
 const state = {
  mountPath: '/api/watch',
  authRequired: false,
  apiKey: sessionStorage.getItem('tglsc_yt_api_key') || '',
  dashPromise: null,
  player: null,
  currentVideoId: null,
  playback: null,
  feedNext: null,
  relatedNext: null,
  commentsNext: null,
  commentsSort: 'top',
  transcriptSegments: [],
  loadedTranscriptFor: null
 };

 const el = id => document.getElementById(id);
 const feedView = el('feed-view');
 const watchView = el('watch-view');
 const feedGrid = el('feed-grid');
 const feedHeading = el('feed-heading');
 const feedFooter = el('feed-footer');
 const feedMoreBtn = el('feed-more-btn');
 const bannerArea = el('banner-area');
 const videoEl = el('video-player');
 const playerOverlay = el('player-overlay');
 const streamMode = el('stream-mode');
 const qualitySelect = el('quality-select');
 const captionSelect = el('caption-select');

 function stripMount(fullPath) {
  if (!state.mountPath) return fullPath;
  return fullPath.startsWith(state.mountPath + '/') ? fullPath.slice(state.mountPath.length) : fullPath;
 }

 function apiUrl(path) {
  const clean = path.startsWith('/') ? path : '/' + path;
  const full = state.mountPath + clean;
  if (!state.apiKey) return full;
  const sep = full.includes('?') ? '&' : '?';
  return full + sep + 'api_key=' + encodeURIComponent(state.apiKey);
 }

 async function apiJson(path) {
  const headers = {};
  if (state.apiKey) headers['x-api-key'] = state.apiKey;
  const res = await fetch(state.mountPath + (path.startsWith('/') ? path : '/' + path), { headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
   el('api-key-btn').classList.remove('hidden');
   openApiKeyModal();
   throw new Error(data.error || 'API key required');
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
 }

 function showBanner(msg) {
  if (!msg) {
   bannerArea.classList.add('hidden');
   bannerArea.textContent = '';
   return;
  }
  bannerArea.textContent = msg;
  bannerArea.classList.remove('hidden');
 }

 function extractVideoId(input) {
  const s = String(input || '').trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  try {
   const u = new URL(s.startsWith('http') ? s : 'https://' + s);
   if (u.hostname.includes('youtu.be')) {
    const seg = u.pathname.split('/').filter(Boolean)[0];
    if (seg && /^[\w-]{11}$/.test(seg)) return seg;
   }
   const v = u.searchParams.get('v');
   if (v && /^[\w-]{11}$/.test(v)) return v;
   const m = u.pathname.match(/\/(?:shorts|embed|live|v)\/([\w-]{11})/);
   if (m) return m[1];
  } catch {}
  return null;
 }

 function formatCount(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '';
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(num);
 }

 function formatTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return h > 0
   ? `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
   : `${m}:${String(rem).padStart(2, '0')}`;
 }

 function createVideoCard(v) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'card';
  btn.addEventListener('click', () => openVideo(v.id));

  const thumb = document.createElement('div');
  thumb.className = 'thumb';
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.alt = v.title || '';
  img.src = v.thumbnail || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
  thumb.appendChild(img);

  if (v.duration) {
   const dur = document.createElement('span');
   dur.className = 'dur' + (v.duration === 'LIVE' ? ' live' : '');
   dur.textContent = v.duration;
   thumb.appendChild(dur);
  }

  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = v.title || v.id;
  const sub = document.createElement('div');
  sub.className = 'card-sub';
  sub.textContent = [v.creator, v.published].filter(Boolean).join(' · ');

  btn.append(thumb, title, sub);
  return btn;
 }

 function renderFeedVideos(videos, append = false) {
  if (!append) feedGrid.innerHTML = '';
  if (!videos.length && !append) {
   feedGrid.innerHTML = '<p class="dim">No videos found.</p>';
   return;
  }
  for (const v of videos) feedGrid.appendChild(createVideoCard(v));
 }

 async function loadFeed() {
  document.title = 'tglsc-yt-api';
  showBanner('');
  destroyPlayer();
  feedView.classList.remove('hidden');
  watchView.classList.add('hidden');
  history.replaceState(null, '', '/');
  feedHeading.textContent = 'Feed';
  feedFooter.classList.add('hidden');
  feedGrid.innerHTML = '<p class="dim">Loading...</p>';
  try {
   const data = await apiJson('/feed');
   state.feedNext = data.next;
   renderFeedVideos(data.videos || [], false);
   feedFooter.classList.toggle('hidden', !state.feedNext);
  } catch (err) {
   feedGrid.innerHTML = '';
   showBanner(err.message);
  }
 }

 async function runSearch(query) {
  const directId = extractVideoId(query);
  if (directId) return openVideo(directId);
  showBanner('');
  destroyPlayer();
  feedView.classList.remove('hidden');
  watchView.classList.add('hidden');
  feedHeading.textContent = `Search: ${query}`;
  feedFooter.classList.add('hidden');
  feedGrid.innerHTML = '<p class="dim">Searching...</p>';
  try {
   const data = await apiJson('/search?q=' + encodeURIComponent(query));
   state.feedNext = data.next;
   renderFeedVideos(data.videos || [], false);
   feedFooter.classList.toggle('hidden', !state.feedNext);
  } catch (err) {
   feedGrid.innerHTML = '';
   showBanner(err.message);
  }
 }

 async function loadMoreFeed() {
  if (!state.feedNext) return;
  feedMoreBtn.disabled = true;
  try {
   const data = await apiJson('/pages/' + encodeURIComponent(state.feedNext));
   state.feedNext = data.next;
   renderFeedVideos(data.videos || [], true);
   feedFooter.classList.toggle('hidden', !state.feedNext);
  } catch (err) {
   showBanner(err.message);
  } finally {
   feedMoreBtn.disabled = false;
  }
 }

 function ensureDashLoaded() {
  if (window.dashjs) return Promise.resolve(window.dashjs);
  if (state.dashPromise) return state.dashPromise;
  state.dashPromise = new Promise((resolve, reject) => {
   const s = document.createElement('script');
   s.src = apiUrl('/engine.js');
   s.onload = () => resolve(window.dashjs);
   s.onerror = () => reject(new Error('Failed to load DASH engine'));
   document.head.appendChild(s);
  });
  return state.dashPromise;
 }

 function destroyPlayer() {
  if (state.player) {
   try { state.player.reset(); } catch {}
   try { state.player.destroy(); } catch {}
   state.player = null;
  }
  videoEl.pause();
  videoEl.removeAttribute('src');
  for (const track of [...videoEl.querySelectorAll('track')]) track.remove();
  videoEl.load();
 }

 function attachCaptions(captions) {
  for (const track of [...videoEl.querySelectorAll('track')]) track.remove();
  captionSelect.innerHTML = '<option value="-1">Off</option>';
  (captions || []).forEach((cap, i) => {
   const tr = document.createElement('track');
   tr.kind = 'subtitles';
   tr.label = cap.label || cap.lang || `Track ${i + 1}`;
   tr.srclang = cap.lang || 'en';
   tr.src = apiUrl(stripMount(cap.src));
   videoEl.appendChild(tr);

   const opt = document.createElement('option');
   opt.value = String(i);
   opt.textContent = tr.label;
   captionSelect.appendChild(opt);
  });
  captionSelect.disabled = !(captions && captions.length);
 }

 async function playWithPlayback(pb, lockQualityId = 'auto', resumeTime = 0) {
  destroyPlayer();
  attachCaptions(pb.captions);
  playerOverlay.classList.remove('hidden');

  const canDash = Boolean(pb.dash) && typeof MediaSource !== 'undefined';
  if (canDash && lockQualityId !== 'mp4') {
   try {
    const dashjs = await ensureDashLoaded();
    const player = dashjs.MediaPlayer().create();
    if (state.apiKey && typeof player.addRequestInterceptor === 'function') {
     player.addRequestInterceptor(async req => {
      req.headers = req.headers || {};
      req.headers['x-api-key'] = state.apiKey;
      return req;
     });
    }
    const manifestPath = stripMount(pb.dash) +
     (lockQualityId !== 'auto' ? `?lock=${encodeURIComponent(lockQualityId)}` : '');
    player.initialize(videoEl, apiUrl(manifestPath), true);
    state.player = player;

    const hideOverlay = () => playerOverlay.classList.add('hidden');
    player.on('streamInitialized', () => {
     hideOverlay();
     if (resumeTime > 0 && Number.isFinite(resumeTime)) videoEl.currentTime = resumeTime;
    });
    videoEl.addEventListener('loadeddata', hideOverlay, { once: true });
    player.on('error', e => {
     if (pb.sources && pb.sources.length) {
      fallbackToMp4(pb, resumeTime);
     } else {
      hideOverlay();
      showBanner('DASH playback error: ' + (e?.error?.message || 'Unable to play stream.'));
     }
    });

    streamMode.textContent = lockQualityId === 'auto'
     ? `DASH (${pb.qualities.length} tracks)`
     : `DASH (${lockQualityId})`;
    return;
   } catch {}
  }

  fallbackToMp4(pb, resumeTime, lockQualityId);
 }

 function fallbackToMp4(pb, resumeTime = 0, selectedSrc = null) {
  destroyPlayer();
  attachCaptions(pb.captions);
  const srcObj = (selectedSrc && pb.sources.find(s => s.src === selectedSrc)) || pb.sources?.[0];
  if (!srcObj) {
   playerOverlay.classList.add('hidden');
   showBanner('No playable streams found.');
   return;
  }
  videoEl.src = apiUrl(stripMount(srcObj.src));
  videoEl.addEventListener('loadedmetadata', () => {
   playerOverlay.classList.add('hidden');
   if (resumeTime > 0) videoEl.currentTime = resumeTime;
   videoEl.play().catch(() => {});
  }, { once: true });
  videoEl.addEventListener('error', () => {
   playerOverlay.classList.add('hidden');
   showBanner('Direct MP4 stream failed to load.');
  }, { once: true });
  streamMode.textContent = `MP4 (${srcObj.label || 'direct'})`;
 }

 function populateQualitySelect(pb) {
  qualitySelect.innerHTML = '';
  const hasDash = Boolean(pb.dash) && typeof MediaSource !== 'undefined';
  if (hasDash) {
   const autoOpt = document.createElement('option');
   autoOpt.value = 'auto';
   autoOpt.textContent = 'Auto';
   qualitySelect.appendChild(autoOpt);

   const seen = new Set();
   const sorted = [...(pb.qualities || [])].sort((a, b) => (b.height - a.height) || (b.fps - a.fps));
   for (const q of sorted) {
    if (!q.height || seen.has(q.id)) continue;
    seen.add(q.id);
    const opt = document.createElement('option');
    opt.value = q.id;
    const codec = /codecs="([^."]+)/.exec(q.mime || '')?.[1] || '';
    opt.textContent = `${q.height}p${q.fps > 30 ? q.fps : ''}${codec ? ` ${codec}` : ''}`;
    qualitySelect.appendChild(opt);
   }
  }
  for (const s of pb.sources || []) {
   const opt = document.createElement('option');
   opt.value = 'mp4:' + s.src;
   opt.textContent = `${s.label} MP4`;
   qualitySelect.appendChild(opt);
  }
  qualitySelect.disabled = qualitySelect.options.length <= 1;
 }

 function parseTimestampToSec(label) {
  const parts = label.split(':').map(Number);
  if (parts.some(n => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
 }

 function renderDescription(text) {
  const box = el('video-description');
  box.innerHTML = '';
  const str = String(text || '');
  const re = /\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b/g;
  let last = 0;
  for (const m of str.matchAll(re)) {
   if (m.index > last) box.appendChild(document.createTextNode(str.slice(last, m.index)));
   const btn = document.createElement('button');
   btn.type = 'button';
   btn.className = 'ts-btn';
   btn.textContent = m[0];
   btn.addEventListener('click', () => {
    videoEl.currentTime = parseTimestampToSec(m[0]);
    videoEl.play().catch(() => {});
   });
   box.appendChild(btn);
   last = m.index + m[0].length;
  }
  if (last < str.length) box.appendChild(document.createTextNode(str.slice(last)));
  const long = str.length > 220 || str.split('\n').length > 3;
  box.classList.toggle('collapsed', long);
  const toggleBtn = el('desc-toggle-btn');
  toggleBtn.classList.toggle('hidden', !long);
  toggleBtn.textContent = 'More';
 }

 function renderChapters(chapters) {
  const list = el('chapters-list');
  el('chapters-count').textContent = chapters.length ? `(${chapters.length})` : '';
  list.innerHTML = '';
  if (!chapters.length) {
   list.innerHTML = '<p class="dim">None</p>';
   return;
  }
  for (const ch of chapters) {
   const btn = document.createElement('button');
   btn.type = 'button';
   btn.className = 'line-btn';
   btn.innerHTML = `<span class="mono dim">${formatTime(ch.seconds)}</span><span></span>`;
   btn.lastElementChild.textContent = ch.label;
   btn.addEventListener('click', () => {
    videoEl.currentTime = ch.seconds;
    videoEl.play().catch(() => {});
   });
   list.appendChild(btn);
  }
 }

 function renderRelated(items, append = false) {
  const list = el('related-list');
  if (!append) list.innerHTML = '';
  if (!items.length && !append) {
   list.innerHTML = '<p class="dim">None</p>';
   return;
  }
  for (const v of items) {
   const btn = document.createElement('button');
   btn.type = 'button';
   btn.className = 'rel-card';
   btn.addEventListener('click', () => openVideo(v.id));

   const wrap = document.createElement('div');
   wrap.className = 'thumb rel-thumb';
   const img = document.createElement('img');
   img.loading = 'lazy';
   img.alt = '';
   img.src = v.thumbnail || `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`;
   wrap.appendChild(img);
   if (v.duration) {
    const dur = document.createElement('span');
    dur.className = 'dur' + (v.duration === 'LIVE' ? ' live' : '');
    dur.textContent = v.duration;
    wrap.appendChild(dur);
   }

   const info = document.createElement('div');
   info.style.minWidth = '0';
   const title = document.createElement('div');
   title.className = 'card-title';
   title.textContent = v.title || v.id;
   const sub = document.createElement('div');
   sub.className = 'card-sub';
   sub.textContent = [v.creator, v.published].filter(Boolean).join(' · ');
   info.append(title, sub);
   btn.append(wrap, info);
   list.appendChild(btn);
  }
 }

 function createCommentNode(c) {
  const wrap = document.createElement('div');
  wrap.className = 'comment';

  const head = document.createElement('div');
  head.className = 'comment-head';
  const name = document.createElement('strong');
  name.textContent = c.name || 'User';
  head.appendChild(name);
  if (c.owner) head.appendChild(document.createTextNode('[creator]'));
  if (c.pinned) head.appendChild(document.createTextNode('[pinned]'));
  if (c.age) head.appendChild(document.createTextNode(c.age));
  if (c.likes) head.appendChild(document.createTextNode(`♥ ${c.likes}`));

  const body = document.createElement('div');
  body.className = 'comment-body';
  body.textContent = c.body || '';

  wrap.append(head, body);

  if (c.replies) {
   const btn = document.createElement('button');
   btn.type = 'button';
   btn.className = 'text-btn';
   btn.textContent = c.replyCount ? `Replies (${c.replyCount})` : 'Replies';
   const box = document.createElement('div');
   box.className = 'replies hidden';
   let loaded = false;
   btn.addEventListener('click', async () => {
    if (!loaded) {
     btn.disabled = true;
     try {
      const data = await apiJson('/pages/' + encodeURIComponent(c.replies));
      for (const r of data.items || []) box.appendChild(createCommentNode(r));
      loaded = true;
     } catch (err) {
      btn.textContent = err.message;
     } finally {
      btn.disabled = false;
     }
    }
    const hidden = box.classList.toggle('hidden');
    btn.textContent = hidden ? (c.replyCount ? `Replies (${c.replyCount})` : 'Replies') : 'Hide';
   });
   wrap.append(btn, box);
  }

  return wrap;
 }

 async function loadComments(id, sort = state.commentsSort, append = false) {
  if (!id) return;
  const list = el('comments-list');
  const moreWrap = el('comments-more-wrap');
  if (!append) {
   list.innerHTML = '<p class="dim">Loading...</p>';
   moreWrap.classList.add('hidden');
  }
  try {
   const data = append && state.commentsNext
    ? await apiJson('/pages/' + encodeURIComponent(state.commentsNext))
    : await apiJson(`/videos/${id}/comments?sort=${encodeURIComponent(sort)}`);
   state.commentsNext = data.next;
   if (!append) list.innerHTML = '';
   el('comments-total').textContent = data.total || '';
   el('comments-count').textContent = data.total ? `(${data.total})` : '';
   if (!(data.items && data.items.length) && !append) {
    list.innerHTML = '<p class="dim">None</p>';
   } else {
    for (const item of data.items || []) list.appendChild(createCommentNode(item));
   }
   moreWrap.classList.toggle('hidden', !state.commentsNext);
  } catch (err) {
   if (!append) list.innerHTML = `<p class="dim">${err.message}</p>`;
  }
 }

 async function loadTranscript(id) {
  const list = el('transcript-list');
  list.innerHTML = '<p class="dim">Loading...</p>';
  try {
   const data = await apiJson(`/videos/${id}/transcript`);
   state.loadedTranscriptFor = id;
   state.transcriptSegments = data.segments || [];
   renderTranscript(el('transcript-filter').value);
  } catch (err) {
   state.transcriptSegments = [];
   list.innerHTML = `<p class="dim">${err.message}</p>`;
  }
 }

 function renderTranscript(filterText = '') {
  const list = el('transcript-list');
  const q = filterText.trim().toLowerCase();
  const rows = q
   ? state.transcriptSegments.filter(s => s.label.toLowerCase().includes(q))
   : state.transcriptSegments;
  list.innerHTML = '';
  if (!rows.length) {
   list.innerHTML = '<p class="dim">None</p>';
   return;
  }
  for (const seg of rows) {
   const btn = document.createElement('button');
   btn.type = 'button';
   btn.className = 'line-btn';
   btn.dataset.seconds = String(seg.seconds);
   btn.innerHTML = `<span class="mono dim">${formatTime(seg.seconds)}</span><span></span>`;
   btn.lastElementChild.textContent = seg.label;
   btn.addEventListener('click', () => {
    videoEl.currentTime = seg.seconds;
    videoEl.play().catch(() => {});
   });
   list.appendChild(btn);
  }
 }

 async function openVideo(id) {
  if (!/^[\w-]{11}$/.test(id)) return showBanner('Invalid YouTube video ID.');
  showBanner('');
  state.currentVideoId = id;
  state.loadedTranscriptFor = null;
  state.transcriptSegments = [];
  history.replaceState(null, '', '?v=' + encodeURIComponent(id));
  feedView.classList.add('hidden');
  watchView.classList.remove('hidden');
  window.scrollTo(0, 0);

  el('video-title').textContent = 'Loading...';
  el('video-meta').textContent = '';
  el('video-description').textContent = '';
  el('related-list').innerHTML = '<p class="dim">Loading...</p>';
  el('related-more-wrap').classList.add('hidden');
  selectTab('comments');

  playerOverlay.classList.remove('hidden');

  const [pbRes, infoRes] = await Promise.allSettled([
   apiJson(`/videos/${id}/playback`),
   apiJson(`/videos/${id}`)
  ]);

  if (state.currentVideoId !== id) return;

  if (infoRes.status === 'fulfilled') {
   const info = infoRes.value;
   document.title = (info.title || id) + ' — tglsc-yt-api';
   el('video-title').textContent = info.title || id;
   const parts = [
    info.creator?.name,
    info.creator?.subscribers,
    info.views ? `${formatCount(info.views)} views` : '',
    info.likes ? `${formatCount(info.likes)} likes` : '',
    info.published,
    info.status
   ].filter(Boolean);
   el('video-meta').textContent = parts.join(' · ');

   renderDescription(info.description);
   renderChapters(info.chapters || []);
   state.relatedNext = info.related?.next || null;
   renderRelated(info.related?.videos || [], false);
   el('related-more-wrap').classList.toggle('hidden', !state.relatedNext);
  } else {
   el('related-list').innerHTML = '';
  }

  if (pbRes.status === 'fulfilled') {
   const pb = pbRes.value;
   state.playback = pb;
   if (infoRes.status !== 'fulfilled') {
    el('video-title').textContent = pb.title || id;
    el('video-meta').textContent = pb.creator || '';
   }
   populateQualitySelect(pb);
   await playWithPlayback(pb, 'auto', 0);
  } else {
   playerOverlay.classList.add('hidden');
   streamMode.textContent = 'unavailable';
   showBanner(pbRes.reason?.message || 'Could not resolve playback streams.');
  }

  loadComments(id, state.commentsSort, false);
 }

 function selectTab(name) {
  for (const btn of document.querySelectorAll('.tab')) {
   btn.classList.toggle('active', btn.dataset.tab === name);
  }
  for (const panel of document.querySelectorAll('.tab-body')) {
   panel.classList.toggle('hidden', panel.id !== 'tab-' + name);
  }
  if (name === 'transcript' && state.currentVideoId && state.loadedTranscriptFor !== state.currentVideoId) {
   loadTranscript(state.currentVideoId);
  }
 }

 async function checkHealth(openModal = false) {
  const btn = el('health-btn');
  try {
   const res = await fetch('/healthz');
   const data = await res.json();
   const healthy = res.ok && data.status === 'ok';
   btn.textContent = healthy ? `ok (${data.dependencies?.ytdlp?.version || 'yt-dlp'})` : 'degraded';
   if (openModal) {
    el('health-body').textContent = JSON.stringify(data, null, 2);
    el('health-dialog').showModal();
   }
  } catch (err) {
   btn.textContent = 'offline';
   if (openModal) {
    el('health-body').textContent = err.message;
    el('health-dialog').showModal();
   }
  }
 }

 function openApiKeyModal() {
  el('apikey-input').value = state.apiKey;
  el('apikey-dialog').showModal();
 }

 qualitySelect.addEventListener('change', () => {
  if (!state.playback) return;
  const val = qualitySelect.value;
  const t = videoEl.currentTime || 0;
  if (val.startsWith('mp4:')) fallbackToMp4(state.playback, t, val.slice(4));
  else playWithPlayback(state.playback, val, t);
 });

 captionSelect.addEventListener('change', () => {
  const idx = Number(captionSelect.value);
  const tracks = videoEl.textTracks;
  for (let i = 0; i < tracks.length; i++) {
   tracks[i].mode = i === idx ? 'showing' : 'disabled';
  }
 });

 videoEl.addEventListener('timeupdate', () => {
  if (!state.transcriptSegments.length) return;
  const now = videoEl.currentTime;
  const items = el('transcript-list').querySelectorAll('.line-btn');
  let active = null;
  for (const item of items) {
   if (Number(item.dataset.seconds) <= now) active = item;
   item.classList.remove('active');
  }
  if (active) active.classList.add('active');
 });

 el('search-form').addEventListener('submit', e => {
  e.preventDefault();
  const q = el('search-input').value.trim();
  if (q) runSearch(q);
 });

 el('brand-btn').addEventListener('click', loadFeed);
 el('home-btn').addEventListener('click', loadFeed);
 el('back-to-feed-btn').addEventListener('click', loadFeed);
 el('feed-more-btn').addEventListener('click', loadMoreFeed);
 el('health-btn').addEventListener('click', () => checkHealth(true));
 el('close-health-btn').addEventListener('click', () => el('health-dialog').close());
 el('api-key-btn').addEventListener('click', openApiKeyModal);
 el('close-apikey-btn').addEventListener('click', () => el('apikey-dialog').close());
 el('clear-apikey-btn').addEventListener('click', () => {
  sessionStorage.removeItem('tglsc_yt_api_key');
  state.apiKey = '';
  el('apikey-dialog').close();
  location.reload();
 });
 el('apikey-form').addEventListener('submit', e => {
  e.preventDefault();
  state.apiKey = el('apikey-input').value.trim();
  if (state.apiKey) sessionStorage.setItem('tglsc_yt_api_key', state.apiKey);
  else sessionStorage.removeItem('tglsc_yt_api_key');
  el('apikey-dialog').close();
  location.reload();
 });

 el('copy-link-btn').addEventListener('click', async () => {
  try {
   await navigator.clipboard.writeText(location.href);
   el('copy-link-btn').textContent = 'Copied';
   setTimeout(() => { el('copy-link-btn').textContent = 'Copy URL'; }, 1200);
  } catch {}
 });

 el('desc-toggle-btn').addEventListener('click', () => {
  const collapsed = el('video-description').classList.toggle('collapsed');
  el('desc-toggle-btn').textContent = collapsed ? 'More' : 'Less';
 });

 for (const btn of document.querySelectorAll('.tab')) {
  btn.addEventListener('click', () => selectTab(btn.dataset.tab));
 }

 el('sort-top-btn').addEventListener('click', () => {
  state.commentsSort = 'top';
  el('sort-top-btn').classList.add('active');
  el('sort-new-btn').classList.remove('active');
  loadComments(state.currentVideoId, 'top', false);
 });

 el('sort-new-btn').addEventListener('click', () => {
  state.commentsSort = 'new';
  el('sort-new-btn').classList.add('active');
  el('sort-top-btn').classList.remove('active');
  loadComments(state.currentVideoId, 'new', false);
 });

 el('comments-more-btn').addEventListener('click', () => loadComments(state.currentVideoId, state.commentsSort, true));
 el('transcript-filter').addEventListener('input', e => renderTranscript(e.target.value));
 el('transcript-load-btn').addEventListener('click', () => state.currentVideoId && loadTranscript(state.currentVideoId));

 el('related-more-btn').addEventListener('click', async () => {
  if (!state.relatedNext) return;
  el('related-more-btn').disabled = true;
  try {
   const data = await apiJson('/pages/' + encodeURIComponent(state.relatedNext));
   state.relatedNext = data.next;
   renderRelated(data.videos || [], true);
   el('related-more-wrap').classList.toggle('hidden', !state.relatedNext);
  } catch (err) {
   showBanner(err.message);
  } finally {
   el('related-more-btn').disabled = false;
  }
 });

 document.addEventListener('keydown', e => {
  if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
   e.preventDefault();
   el('search-input').focus();
  }
 });

 async function init() {
  try {
   const cfg = await fetch('/config.json').then(r => r.json());
   if (typeof cfg.mountPath === 'string') state.mountPath = cfg.mountPath;
   state.authRequired = Boolean(cfg.authRequired);
   if (state.authRequired) el('api-key-btn').classList.remove('hidden');
  } catch {}

  checkHealth(false);
  const v = new URLSearchParams(location.search).get('v');
  if (v && /^[\w-]{11}$/.test(v)) openVideo(v);
  else loadFeed();
 }

 init();
})();
