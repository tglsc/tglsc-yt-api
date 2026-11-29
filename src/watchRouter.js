const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createRateLimiterFactory } = require('./rateLimiter');
const { createAuthMiddleware } = require('./auth');

const valid = id => typeof id === 'string' && /^[\w-]{11}$/.test(id);
const text = x => typeof x === 'string' ? x : x?.text || '';
const photo = x => x?.[0]?.url || '';
const author = a => ({
 name: a?.name || '',
 avatar: photo(a?.thumbnails),
 verified: !!a?.is_verified,
 artist: !!a?.is_verified_artist,
 channel: a?.id || ''
});

// Tells whether a YouTube node is a Short
const isShortNode = n => n?.content_type === 'SHORT' || /Reel|Shorts/i.test(String(n?.type || ''));

// Finds the video id of a Short node (Shorts shelves use different fields than normal videos)
const shortNodeId = n => n.on_tap_endpoint?.payload?.videoId
 || n.inline_player_data?.payload?.videoId
 || (/Reel/i.test(String(n.type || '')) && n.id)
 || '';

function cards(nodes) {
 const seen = new Set(), out = [];
 for (const n of nodes || []) {
  const short = isShortNode(n);
  const id = n.video_id || (['VIDEO', 'SHORT'].includes(n.content_type) && n.content_id) || (short && shortNodeId(n));
  if (!valid(id) || seen.has(id)) continue;
  seen.add(id);
  const rows = n.metadata?.metadata?.metadata_rows || [];
  const parts = rows.flatMap(r => (r.metadata_parts || []).map(p => text(p.text)));
  out.push({
   id,
   type: short ? 'short' : 'video',
   title: text(n.title) || text(n.metadata?.title) || text(n.overlay_metadata?.primary_text),
   thumbnail: photo(n.thumbnails) || photo(n.thumbnail) || photo(n.content_image?.image),
   creator: n.author?.name || parts[0] || '',
   avatar: photo(n.author?.thumbnails) || photo(n.metadata?.image?.avatar?.image),
   published: text(n.published) || parts.find(x => /ago$/i.test(x)) || '',
   duration: n.is_live ? 'LIVE' : text(n.duration) || text(n.length_text),
   seconds: Number(n.duration?.seconds) || 0,
   views: text(n.short_view_count) || text(n.overlay_metadata?.secondary_text)
  });
 }
 return out;
}

function findYtDlpBinary() {
 if (process.env.YT_DLP_PATH) return process.env.YT_DLP_PATH;
 const binDir = path.resolve(__dirname, '..', 'bin');
 const candidates = process.platform === 'win32'
  ? ['yt-dlp.exe', 'yt-dlp']
  : ['yt-dlp_linux', 'yt-dlp'];
 for (const file of candidates) {
  const full = path.join(binDir, file);
  if (fs.existsSync(full)) return full;
 }
 return 'yt-dlp';
}

module.exports = function createWatchRouter(options = {}) {
 const express = options.express || require('express');
 const authMiddleware = options.authMiddleware || createAuthMiddleware();
 const getRateLimiter = options.getRateLimiter || createRateLimiterFactory().getRateLimiter;
 const defaultBasePath = typeof options.basePath === 'string' ? options.basePath : '/api/watch';

 const router = express.Router();
 const saved = new Map();
 let client;
 let parserConfigured = false;

 const yt = () => options.client ? Promise.resolve(options.client) : client ||= import('youtubei.js').then(({ Innertube, Parser }) => {
  if (!parserConfigured && typeof Parser?.setParserErrorHandler === 'function') {
   parserConfigured = true;
   Parser.setParserErrorHandler(err => {
    if (process.env.WATCH_DEBUG_PARSER === '1') {
     console.warn('[watch-parser]', err?.error_type || err?.message || err);
    }
   });
  }
  return Innertube.create({
   enable_safety_mode: false,
   retrieve_player: false,
   lang: 'en',
   location: 'US',
   fetch: (url, opts = {}) => fetch(url, {
    ...opts,
    signal: opts.signal
     ? AbortSignal.any([opts.signal, AbortSignal.timeout(18000)])
     : AbortSignal.timeout(18000)
   })
  });
 }).catch(e => {
  client = null;
  throw e;
 });

 const controlMax = Number(process.env.WATCH_RATE_LIMIT) || 80;
 const mediaMax = Number(process.env.WATCH_MEDIA_RATE_LIMIT) || 300;
 const controlLimit = getRateLimiter('watch', controlMax, 60000);
 const segmentLimit = getRateLimiter('watch-media', mediaMax, 60000);

 router.use(
  (req, res, next) => {
   res.set('Cache-Control', 'private, no-store');
   next();
  },
  authMiddleware,
  (req, res, next) => (/^\/videos\/[\w-]{11}\/stream$/.test(req.path) ? segmentLimit : controlLimit)(req, res, next)
 );

 const clientId = req => String(req.userId || req.ip || req.socket?.remoteAddress || 'anonymous');

 function save(req, fn) {
  for (const [key, e] of saved) if (e.until < Date.now()) saved.delete(key);
  while (saved.size >= 350) saved.delete(saved.keys().next().value);
  const key = randomUUID();
  saved.set(key, { user: clientId(req), until: Date.now() + 300000, fn });
  return key;
 }

 function feed(req, p) {
  return {
   videos: cards(p.videos),
   next: p.has_continuation ? save(req, async () => feed(req, await p.getContinuation())) : null
  };
 }

 function threads(req, p, replies = false) {
  return {
   total: text(p.header?.comments_count),
   items: (replies ? (p.replies || []) : (p.contents || []))
    .filter(t => t.comment)
    .map(t => {
     const c = t.comment;
     return {
      ...author(c.author),
      body: text(c.content),
      age: c.published_time,
      likes: c.like_count,
      pinned: c.is_pinned,
      hearted: c.is_hearted,
      owner: c.author_is_channel_owner,
      member: c.member_badge?.a11y,
      replyCount: c.reply_count,
      replies: t.has_replies
       ? save(req, async () => threads(req, t.is_prepopulated ? t : await t.getReplies(), true))
       : null
     };
    }),
   next: p.has_continuation ? save(req, async () => threads(req, await p.getContinuation(), replies)) : null
  };
 }

 function related(req, i) {
  return {
   videos: cards(i.watch_next_feed),
   next: i.wn_has_continuation ? save(req, async () => related(req, await i.getWatchNextContinuation())) : null
  };
 }

 // Collects the video nodes of a feed or search page, including the ones inside Shorts shelves
 function pageNodes(p) {
  const nodes = [...(p.videos || []), ...(p.results || []), ...(p.shelves || []).flatMap(s => s.items || s.contents || [])];
  return nodes.flatMap(n => (Array.isArray(n.items) && isShortNode(n) ? n.items : [n]));
 }

 // Builds one page of Shorts with a cursor for the next page (loose also accepts videos of a minute or less)
 function shortsPage(req, p, { loose = false, seen = new Set() } = {}) {
  const known = new Set(seen);
  const videos = cards(pageNodes(p))
   .filter(v => (v.type === 'short' || (loose && v.seconds > 0 && v.seconds <= 60)) && !known.has(v.id))
   .map(v => ({ ...v, type: 'short' }));
  videos.forEach(v => known.add(v.id));
  return {
   videos,
   next: p.has_continuation ? save(req, async () => shortsPage(req, await p.getContinuation(), { loose, seen: known })) : null
  };
 }

 // Asks YouTube for the Shorts it suggests after a given Short
 async function suggestedShorts(c, id) {
  try {
   const loadInfo = c.getShortsVideoInfo || c.getShortsWatchItem;
   if (typeof loadInfo !== 'function') return [];
   const info = await loadInfo.call(c, id);
   return cards(info.watch_next_feed || info.watch_next?.contents || [])
    .filter(v => v.type === 'short' && v.id !== id)
    .map(v => ({ ...v, type: 'short' }));
  } catch {
   return [];
  }
 }

 function get(route, fn) {
  router.get(route, async (req, res) => {
   try {
    res.json(await fn(req));
   } catch (e) {
    if (!e.publicMessage) console.warn('[watch-api]', req.path, e?.message || e);
    res.status(e.statusCode || 502).json({
     error: e.publicMessage || 'YouTube could not supply this content right now.'
    });
   }
  });
 }

 function fail(statusCode, publicMessage) {
  throw Object.assign(new Error(publicMessage), { statusCode, publicMessage });
 }

 router.param('id', (req, res, next, id) => valid(id) ? next() : res.status(400).json({ error: 'Invalid video ID.' }));

 const active = new Map();
 const mediaInfo = new Map();
 const xml = x => String(x ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;'
 }[ch]));

 const validCdnUrl = raw => {
  try {
   const u = new URL(raw);
   if (u.protocol !== 'https:' || !u.hostname.endsWith('.googlevideo.com') || u.port || u.username || u.password) return null;
   return u;
  } catch {
   return null;
  }
 };

 async function fetchCdn(startUrl, opts = {}) {
  let url = validCdnUrl(startUrl);
  if (!url) throw Error('invalid-cdn');
  for (let hop = 0; hop <= 3; hop++) {
   const r = await fetch(url, { ...opts, redirect: 'manual' });
   if (![301, 302, 303, 307, 308].includes(r.status)) return r;
   const dest = r.headers.get('location');
   await r.body?.cancel?.().catch(() => {});
   if (!dest || hop === 3) throw Error('cdn-redirect');
   url = validCdnUrl(new URL(dest, url).href);
   if (!url) throw Error('invalid-cdn');
  }
  throw Error('cdn-redirect');
 }

 let resolving = 0;

 async function runDlp(bin, args) {
  const exec = require('node:util').promisify(require('node:child_process').execFile);
  const env = process.env.WATCH_YTDLP_TMPDIR
   ? { ...process.env, TMPDIR: process.env.WATCH_YTDLP_TMPDIR }
   : process.env;
  const { stdout } = await exec(bin, args, {
   timeout: 22000,
   killSignal: 'SIGKILL',
   maxBuffer: 16 * 1024 * 1024,
   env
  });
  return JSON.parse(stdout);
 }

 async function extractDlpMedia(id, d) {
  const fm = new Map(), mux = [], adaptive = [], caps = [], jobs = [];
  for (const raw of d.formats || []) {
   if (raw.has_drm || raw.protocol !== 'https' || !['mp4', 'm4a'].includes(raw.ext) || !raw.url) continue;
   const u = validCdnUrl(raw.url);
   if (!u) continue;
   const hv = !!raw.vcodec && raw.vcodec !== 'none';
   const ha = !!raw.acodec && raw.acodec !== 'none';
   if (!hv && !ha) continue;
   const key = String(raw.format_id);
   if (!/^[\w.-]{1,90}$/.test(key)) continue;
   const headers = {};
   for (const h of ['User-Agent', 'Accept', 'Accept-Language', 'Referer', 'Origin']) {
    if (raw.http_headers?.[h]) headers[h] = raw.http_headers[h];
   }
   const f = {
    url: u.href,
    headers,
    itag: key,
    has_video: hv,
    has_audio: ha,
    mime_type: (hv ? 'video' : 'audio') + '/mp4; codecs="' + [hv && raw.vcodec, ha && raw.acodec].filter(Boolean).join(', ') + '"',
    content_length: raw.filesize,
    height: raw.height,
    width: raw.width,
    fps: raw.fps,
    bitrate: Math.round(1000 * (raw.tbr || raw.abr || 1)),
    quality_label: raw.height ? raw.height + 'p' : '',
    audio_track: ha && !hv
     ? { id: raw.language || 'und', display_name: raw.language || 'Original audio', audio_is_default: raw.language_preference > 0 }
     : null
   };
   if (hv && ha) {
    fm.set(key, f);
    mux.push([key, f]);
   } else {
    jobs.push([key, f]);
   }
  }

  let index = 0;
  async function probe() {
   while (index < jobs.length) {
    const [key, f] = jobs[index++];
    let r;
    try {
     r = await fetchCdn(f.url, {
      headers: { ...f.headers, Range: 'bytes=0-16383', 'Accept-Encoding': 'identity' },
      signal: AbortSignal.timeout(5500)
     });
     if (r.status !== 206 || !/^bytes 0-\d+\/\d+$/.test(r.headers.get('content-range') || '')) continue;
     const pieces = [];
     let size = 0;
     for await (const piece of r.body) {
      size += piece.length;
      if (size > 16384) break;
      pieces.push(piece);
     }
     if (size > 16384) continue;
     const b = Buffer.concat(pieces);
     for (let off = 0; off + 8 <= b.length;) {
      const len = b.readUInt32BE(off);
      if (len < 8) break;
      if (b.toString('ascii', off + 4, off + 8) === 'sidx' && off > 0 && len <= 4 * 1024 * 1024) {
       f.init_range = { start: 0, end: off - 1 };
       f.index_range = { start: off, end: off + len - 1 };
       fm.set(key, f);
       adaptive.push([key, f]);
       break;
      }
      off += len;
     }
    } catch {} finally {
     await r?.body?.cancel?.().catch(() => {});
    }
   }
  }

  await Promise.all(Array.from({ length: 4 }, probe));
  if (!mux.length && !(adaptive.some(([, f]) => f.has_audio) && adaptive.some(([, f]) => f.has_video))) return null;

  for (const [lang, list] of Object.entries({ ...d.automatic_captions, ...d.subtitles })) {
   const t = list.find(x => x.ext === 'vtt' && x.url);
   if (t) caps.push({ name: t.name || lang, language_code: lang, base_url: t.url });
  }

  return {
   id,
   fm,
   mux: mux.sort((a, b) => b[1].height - a[1].height),
   adaptive,
   caps,
   duration: Number(d.duration) || 0,
   title: d.title,
   creator: d.channel || d.uploader
  };
 }

 async function resolveDlp(id) {
  if (!valid(id)) fail(400, 'Invalid video ID.');
  if (resolving >= 3) fail(503, 'Playback resolver busy. Retry shortly.');
  resolving++;
  try {
   const bin = findYtDlpBinary();
   const useIgnore = process.env.WATCH_YTDLP_IGNORE_CONFIG === '1';
   const useRemote = process.env.WATCH_YTDLP_REMOTE_COMPONENTS !== '0';
   const makeArgs = (extra = [], includeRemote = useRemote, includeRuntimes = true) => [
    ...(useIgnore ? ['--ignore-config', '--no-cache-dir'] : []),
    '--no-playlist',
    '--skip-download',
    '--dump-single-json',
    '--socket-timeout', '10',
    '--retries', '2',
    '--extractor-retries', '2',
    ...(includeRuntimes ? ['--js-runtimes', 'deno', '--js-runtimes', 'node:' + process.execPath] : []),
    ...(includeRemote ? ['--remote-components', 'ejs:github'] : []),
    ...(process.env.WATCH_YTDLP_COOKIES ? ['--cookies', process.env.WATCH_YTDLP_COOKIES] : []),
    ...(process.env.WATCH_YTDLP_PROXY ? ['--proxy', process.env.WATCH_YTDLP_PROXY] : []),
    ...extra,
    '--',
    'https://www.youtube.com/watch?v=' + id
   ];
   const clientAttempts = process.env.WATCH_YTDLP_EXTRACTOR_ARGS
    ? [['--extractor-args', process.env.WATCH_YTDLP_EXTRACTOR_ARGS]]
    : [
       [],
       ['--extractor-args', 'youtube:player_client=android_vr,web_safari,web_embedded'],
       ['--extractor-args', 'youtube:player_client=tv,web_embedded;player_skip=webpage']
      ];

   let lastErr = null;
   for (const extra of clientAttempts) {
    let d;
    try {
     d = await runDlp(bin, makeArgs(extra));
    } catch (e) {
     const stderr = String(e.stderr || '');
     if (e.code !== 'ENOENT' && /unrecognized arguments:.*(?:--remote-components|--js-runtimes)/i.test(stderr)) {
      try {
       d = await runDlp(bin, makeArgs(extra, !/remote-components/i.test(stderr) && useRemote, !/js-runtimes/i.test(stderr)));
      } catch (e2) {
       lastErr = e2;
       if (e2.code === 'ENOENT') break;
       continue;
      }
     } else {
      lastErr = e;
      if (e.code === 'ENOENT') break;
      continue;
     }
    }
    const parsed = await extractDlpMedia(id, d);
    if (parsed) return parsed;
    lastErr = Object.assign(new Error('No supported formats'), { code: 'NO_FORMATS' });
   }

   const detail = String(lastErr?.stderr || lastErr?.stdout || '')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-3)
    .join(' | ')
    .slice(0, 400);
   console.warn('[watch-resolver]', id, lastErr?.code || lastErr?.signal || 'extract-failed', detail);
   if (lastErr?.code === 'ENOENT') fail(502, 'yt-dlp is not installed at the configured path.');
   if (lastErr?.code === 'NO_FORMATS') fail(422, 'No supported on-demand MP4 stream is available.');
   fail(502, 'yt-dlp could not resolve this video.');
  } finally {
   resolving--;
  }
 }

 async function resolveYoutubei(id) {
  const ytClient = await yt();
  const candidates = ['ANDROID_VR', 'TV_EMBEDDED', 'ANDROID', 'IOS'];
  let primary = null, lastStatus = null;
  for (const name of candidates) {
   let info;
   try {
    info = await ytClient.getBasicInfo(id, { client: name });
   } catch {
    continue;
   }
   if (info?.playability_status?.status !== 'OK') {
    lastStatus = info?.playability_status || lastStatus;
    continue;
   }
   const sData = info.streaming_data || {};
   const hasDirect = [...(sData.formats || []), ...(sData.adaptive_formats || [])].some(f => f?.url && validCdnUrl(f.url));
   if (hasDirect) {
    primary = { name, info };
    break;
   }
  }
  if (!primary) {
   const reason = text(lastStatus?.reason).trim().slice(0, 350);
   fail(
    422,
    reason
     ? 'YouTube: ' + reason
     : lastStatus?.status === 'LOGIN_REQUIRED'
      ? 'YouTube requires a signed-in YouTube session for this video.'
      : 'YouTube did not provide playback for this video.'
   );
  }

  const i = primary.info, data = i.streaming_data || {}, fm = new Map();
  let alt = null;
  if (!(data.adaptive_formats || []).some(f => f.url && f.has_video)) {
   for (const altName of ['IOS', 'ANDROID_VR']) {
    if (altName === primary.name) continue;
    try {
     const candidate = await ytClient.getBasicInfo(id, { client: altName });
     if (candidate?.playability_status?.status === 'OK' && (candidate.streaming_data?.adaptive_formats || []).some(f => f.url && f.has_video)) {
      alt = candidate;
      break;
     }
    } catch {}
   }
  }

  for (const f of [...(data.formats || []), ...(data.adaptive_formats || []), ...(alt?.streaming_data?.adaptive_formats || [])]) {
   if (!f.url || !f.mime_type || !(f.has_video || f.has_audio)) continue;
   if (!validCdnUrl(f.url)) continue;
   const key = f.itag + '-' + String(f.audio_track?.id || '').replace(/[^a-z0-9._-]/gi, '');
   if (!fm.has(key) || (f.is_original && !fm.get(key).is_original)) fm.set(key, f);
  }

  const mux = [...fm].filter(([, f]) => f.has_video && f.has_audio && f.mime_type.startsWith('video/mp4')).sort((a, b) => b[1].height - a[1].height);
  const adaptive = [...fm].filter(([, f]) => f.init_range && f.index_range && f.has_video !== f.has_audio && /^(audio|video)\/(mp4|webm);/.test(f.mime_type));
  if (!mux.length && !(adaptive.some(([, f]) => f.has_audio) && adaptive.some(([, f]) => f.has_video))) {
   fail(422, 'No supported on-demand stream is available.');
  }

  let caps = i.captions?.caption_tracks || alt?.captions?.caption_tracks || [];
  if (!caps.length) {
   try {
    caps = (await ytClient.getInfo(id)).captions?.caption_tracks || [];
   } catch {}
  }

  return {
   id,
   fm,
   mux,
   adaptive,
   caps,
   duration: Number(i.basic_info?.duration) || 0,
   title: i.basic_info?.title,
   creator: i.basic_info?.author
  };
 }

 async function media(id) {
  const e = mediaInfo.get(id);
  if (e && e.until > Date.now()) return e.p;
  const p = (async () => {
   const mode = process.env.WATCH_PLAYBACK_RESOLVER || 'auto';
   if (mode === 'youtubei') return resolveYoutubei(id);
   if (mode === 'ytdlp-only') return resolveDlp(id);
   try {
    return await resolveDlp(id);
   } catch (dlpErr) {
    try {
     return await resolveYoutubei(id);
    } catch (ytErr) {
     if (ytErr?.statusCode === 422 && dlpErr?.statusCode !== 422) throw ytErr;
     throw dlpErr;
    }
   }
  })();

  if (mediaInfo.size >= 128) mediaInfo.delete(mediaInfo.keys().next().value);
  const entry = { until: Date.now() + 180000, p };
  mediaInfo.set(id, entry);
  try {
   const m = await p;
   m.entry = entry;
   const expiries = [...m.fm.values()]
    .map(f => Number(new URL(f.url).searchParams.get('expire')) * 1000)
    .filter(t => Number.isFinite(t) && t > Date.now() + 60000);
   if (expiries.length) entry.until = Math.min(Date.now() + 1800000, Math.min(...expiries) - 60000);
   return m;
  } catch (err) {
   if (mediaInfo.get(id) === entry) mediaInfo.delete(id);
   throw err;
  }
 }

 function mpd(m, prefer, lock, basePrefix = defaultBasePath) {
  if (lock && !m.adaptive.some(([k, f]) => k === lock && f.has_video)) fail(422, 'Selected quality is unavailable.');
  const target = m.fm.get(prefer), family = f => f.mime_type.split('.')[0], sets = new Map();
  const baseUrlPrefix = (basePrefix || '').replace(/\/$/, '') + '/videos/' + m.id + '/stream?track=';
  for (const [key, f] of m.adaptive) {
   if (lock && f.has_video && key !== lock) continue;
   if (target?.has_video && f.has_video && family(f) !== family(target)) continue;
   const type = f.has_video ? 'video' : 'audio';
   const lang = f.audio_track?.id?.split('.')[0] || 'und';
   const mime = f.mime_type.split(';')[0];
   const codec = /codecs="([^"]+)"/.exec(f.mime_type)?.[1] || '';
   const group = type + mime + codec.split('.')[0] + (f.audio_track?.id || '');
   if (!sets.has(group)) {
    sets.set(group, {
     type,
     lang,
     mime,
     label: f.audio_track?.display_name || '',
     default: f.audio_track?.audio_is_default,
     reps: []
    });
   }
   sets.get(group).reps.push(
    `<Representation id="${xml(key)}" bandwidth="${Number(f.bitrate) || 1}" codecs="${xml(codec)}" ${type === 'video' ? `width="${Number(f.width)}" height="${Number(f.height)}" frameRate="${Number(f.fps) || 30}"` : ''}><BaseURL>${baseUrlPrefix}${encodeURIComponent(key)}</BaseURL><SegmentBase indexRange="${Number(f.index_range.start)}-${Number(f.index_range.end)}"><Initialization range="${Number(f.init_range.start)}-${Number(f.init_range.end)}"/></SegmentBase></Representation>`
   );
  }
  return `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" mediaPresentationDuration="PT${m.duration}S" minBufferTime="PT2S"><Period>${[...sets.values()].sort((a, b) => Number(!!b.default) - Number(!!a.default)).map((s, j) => `<AdaptationSet id="${j}" contentType="${s.type}" mimeType="${s.mime}" lang="${xml(s.lang)}" subsegmentAlignment="true">${s.label ? `<Label>${xml(s.label)}</Label>` : ''}${s.default ? '<Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"/>' : ''}${s.reps.join('')}</AdaptationSet>`).join('')}</Period></MPD>`;
 }

 router.get('/engine.js', (req, res) => res.sendFile(require.resolve('dashjs')));

 get('/videos/:id/playback', async req => {
  const m = await media(req.params.id);
  const prefix = (req.baseUrl || defaultBasePath || '').replace(/\/$/, '');
  const base = prefix + '/videos/' + m.id;
  return {
   qualities: m.adaptive
    .filter(([, f]) => f.has_video)
    .map(([id, f]) => ({ id, height: f.height, fps: Number(f.fps) || 30, mime: f.mime_type, bitrate: f.bitrate })),
   title: m.title,
   creator: m.creator,
   dash: m.duration > 0 && m.adaptive.some(([, f]) => f.has_video) && m.adaptive.some(([, f]) => f.has_audio)
    ? base + '/manifest.mpd'
    : null,
   sources: m.mux.map(([k, f]) => ({
    src: base + '/stream?track=' + encodeURIComponent(k),
    label: f.quality_label || f.height + 'p'
   })),
   captions: m.caps.map((c, j) => ({
    label: text(c.name) || c.language_code,
    lang: c.language_code,
    src: base + '/captions/' + j
   }))
  };
 });

 router.get('/videos/:id/manifest.mpd', async (req, res) => {
  try {
   const prefix = req.baseUrl || defaultBasePath;
   res.type('application/dash+xml').send(mpd(await media(req.params.id), req.query.prefer, req.query.lock, prefix));
  } catch (e) {
   res.sendStatus(e.statusCode || 502);
  }
 });

 router.get('/videos/:id/captions/:track', async (req, res) => {
  const ctl = new AbortController();
  res.once('close', () => ctl.abort());
  try {
   const c = (await media(req.params.id)).caps[Number(req.params.track)];
   if (!c) return res.sendStatus(404);
   const u = new URL(c.base_url);
   if (u.protocol !== 'https:' || u.port || !['www.youtube.com', 'youtube.com', 'www.youtube-nocookie.com'].includes(u.hostname)) {
    return res.sendStatus(502);
   }
   u.searchParams.set('fmt', 'vtt');
   const r = await fetch(u, { signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(12000)]), redirect: 'error' });
   if (!r.ok) return res.sendStatus(502);
   let size = 0;
   const chunks = [];
   for await (const chunk of r.body) {
    size += chunk.length;
    if (size > 4000000) return res.sendStatus(502);
    chunks.push(chunk);
   }
   const v = Buffer.concat(chunks).toString('utf8');
   if (!/^\uFEFF?WEBVTT/.test(v)) return res.sendStatus(404);
   res.type('text/vtt').send(v);
  } catch {
   if (!res.destroyed) res.sendStatus(502);
  } finally {
   ctl.abort();
  }
 });

 router.get('/videos/:id/stream', async (req, res) => {
  const user = clientId(req), id = req.params.id, range = req.headers.range;
  if (range && (range.length > 80 || !/^bytes=(?:\d+-\d*|-\d+)$/.test(range))) return res.sendStatus(416);
  if (!active.has(user) && active.size >= 48) return res.status(503).json({ error: 'All playback slots are busy.' });
  let slots = active.get(user);
  if (!slots || slots.id !== id) {
   if (slots) for (const c of slots.requests) c.abort();
   slots = { id, requests: new Set() };
   active.set(user, slots);
  }
  if (slots.requests.size >= 8) return res.sendStatus(429);
  const ctl = new AbortController();
  slots.requests.add(ctl);
  const stop = () => ctl.abort();
  const expiry = setTimeout(stop, 4 * 60 * 60 * 1000);
  const idle = setTimeout(stop, 45000);
  res.once('close', stop);
  try {
   let m = await media(id), up, f, original, phase = 'resolve';
   const key = req.query.track, method = req.method === 'HEAD' ? 'HEAD' : 'GET';
   for (let attempt = 0; attempt < 2; attempt++) {
    ctl.signal.throwIfAborted();
    f = key ? m.fm.get(key) : m.mux[0]?.[1];
    if (!f) return res.status(422).json({ error: 'Requested track is unavailable.' });
    const fingerprint = [f.itag, f.mime_type, f.content_length, f.last_modified?.toString(), f.index_range?.end].join('|');
    if (original && original !== fingerprint) return res.status(409).json({ error: 'Track encoding changed. Reload the video.' });
    original = fingerprint;
    try {
     up = await fetchCdn(f.url, {
      method,
      headers: { ...f.headers, 'Accept-Encoding': 'identity', ...(range ? { Range: range } : {}) },
      signal: ctl.signal
     });
    } catch (err) {
     if (ctl.signal.aborted) throw err;
     up = null;
     phase = 'upstream-connect';
    }
    if (up?.status === 416) {
     const cr = up.headers.get('content-range');
     await up.body?.cancel?.().catch(() => {});
     if (cr) res.set('Content-Range', cr);
     return res.sendStatus(416);
    }
    if (up && [200, 206].includes(up.status) && /^(?:video|audio)\/(?:mp4|webm)\b/i.test(up.headers.get('content-type') || '') && (!range || up.status === 206)) break;
    phase = up ? 'cdn-' + up.status : phase;
    await up?.body?.cancel?.().catch(() => {});
    if (attempt === 1 || up?.status === 429) {
     const ref = randomUUID();
     console.warn('[watch-stream]', JSON.stringify({ ref, video: id, track: key, range, phase }));
     return res.status(up?.status === 429 ? 503 : 502).set('X-Watch-Request', ref).json({
      error: 'Media source failed for this track.',
      stage: phase,
      requestId: ref
     });
    }
    if (mediaInfo.get(id) === m.entry) mediaInfo.delete(id);
    m = await media(id);
   }
   res.status(up.status).set({
    'Content-Type': f.mime_type.split(';')[0],
    'X-Accel-Buffering': 'no',
    'Cache-Control': 'private, no-store, no-transform'
   });
   for (const h of ['content-length', 'content-range', 'accept-ranges']) {
    const value = up.headers.get(h);
    if (value) res.set(h, value);
   }
   if (req.method === 'HEAD') return res.end();
   const meter = new (require('node:stream').Transform)({
    transform(chunk, enc, cb) {
     idle.refresh();
     cb(null, chunk);
    }
   });
   await require('node:stream/promises').pipeline(require('node:stream').Readable.fromWeb(up.body), meter, res, { signal: ctl.signal });
  } catch (err) {
   if (!res.destroyed && !res.writableEnded) {
    const ref = randomUUID();
    console.warn('[watch-stream]', JSON.stringify({
     ref,
     video: id,
     track: req.query.track,
     range,
     phase: ctl.signal.aborted ? 'cancelled-or-timeout' : 'relay',
     code: err.cause?.code || err.code || err.name
    }));
    if (!res.headersSent) res.status(502).set('X-Watch-Request', ref).json({ error: 'Playback interrupted.', requestId: ref });
    else res.destroy();
   }
  } finally {
   clearTimeout(expiry);
   clearTimeout(idle);
   ctl.abort();
   res.off('close', stop);
   slots.requests.delete(ctl);
   if (active.get(user) === slots && !slots.requests.size) active.delete(user);
  }
 });

 get('/feed', async req => {
  const c = await yt();
  const home = await c.getHomeFeed().catch(() => null);
  if (home && cards(home.videos).length) return feed(req, home);
  return feed(req, await c.search(process.env.WATCH_DISCOVERY_QUERY || 'gaming highlights', { type: 'video' }));
 });

 get('/search', async req => {
  const q = req.query.q;
  if (typeof q !== 'string' || !q.trim() || q.length > 160) fail(400, 'Enter 1–160 characters.');
  return feed(req, await (await yt()).search(q.trim(), { type: 'video' }));
 });

 get('/videos/:id', async req => {
  const i = await (await yt()).getInfo(req.params.id);
  const b = i.basic_info, p = i.primary_info, s = i.secondary_info, a = author(s?.owner?.author);
  return {
   id: req.params.id,
   title: b.title || text(p?.title),
   description: text(s?.description) || b.short_description,
   published: text(p?.published) || b.publish_date,
   views: b.view_count,
   likes: b.like_count,
   status: b.is_live ? 'LIVE' : b.is_upcoming ? 'Upcoming' : '',
   starts: b.start_timestamp,
   category: b.category,
   tags: b.keywords || [],
   hashtags: text(p?.super_title_link),
   creator: {
    ...a,
    name: a.name || b.author,
    channel: a.channel || b.channel_id,
    subscribers: text(s?.owner?.subscriber_count)
   },
   captions: (i.captions?.caption_tracks || []).map(t => text(t.name) || t.language_code),
   chapters: (i.player_overlays?.decorated_player_bar?.player_bar?.markers_map || [])
    .flatMap(m => (m.value?.chapters || []).map(c => ({
     label: text(c.title),
     seconds: Math.floor(c.time_range_start_millis / 1000)
    }))),
   music: i.music_tracks,
   related: related(req, i)
  };
 });

 get('/videos/:id/comments', async req => threads(
  req,
  await (await yt()).getComments(req.params.id, req.query.sort === 'new' ? 'NEWEST_FIRST' : 'TOP_COMMENTS')
 ));

 get('/videos/:id/transcript', async req => {
  const i = await (await yt()).getInfo(req.params.id);
  const t = await i.getTranscript();
  return {
   segments: (t.transcript?.content?.body?.initial_segments || [])
    .filter(s => s.snippet)
    .map(s => ({ seconds: Math.floor(Number(s.start_ms) / 1000), label: text(s.snippet) }))
  };
 });

 get('/pages/:key', async req => {
  const e = saved.get(req.params.key);
  if (!e || e.until < Date.now() || e.user !== clientId(req)) {
   fail(410, 'This list expired. Reload it to continue.');
  }
  return e.fn();
 });

 // Endless Shorts feed: Shorts from the home feed, or a #shorts search when the home feed has too few
 get('/shorts', async req => {
  const c = await yt();
  const home = await c.getHomeFeed().catch(() => null);
  const page = home ? shortsPage(req, home) : null;
  if (page && page.videos.length >= 3) return page;
  return shortsPage(req, await c.search('#shorts', { type: 'video' }), { loose: true });
 });

 // Searches Shorts only
 get('/shorts/search', async req => {
  const q = req.query.q;
  if (typeof q !== 'string' || !q.trim() || q.length > 160) fail(400, 'Enter 1–160 characters.');
  return shortsPage(req, await (await yt()).search(q.trim() + ' #shorts', { type: 'video' }), { loose: true });
 });

 // Shorts to play after a given Short: YouTube's suggestions first, then related Shorts, endless through next
 get('/shorts/:id/next', async req => {
  const c = await yt();
  const id = req.params.id;
  const suggested = await suggestedShorts(c, id);
  const details = await c.getBasicInfo(id).catch(() => null);
  const title = details?.basic_info?.title || 'shorts';
  const related = shortsPage(req, await c.search(title + ' #shorts', { type: 'video' }), {
   loose: true,
   seen: new Set([id, ...suggested.map(v => v.id)])
  });
  return { videos: [...suggested, ...related.videos], next: related.next };
 });

 router.use((req, res) => res.status(404).json({ error: 'Unknown Watch endpoint.' }));
 return router;
};

module.exports.findYtDlpBinary = findYtDlpBinary;
