# tglsc-yt-api

Self-hosted YouTube Watch API and adaptive MPEG-DASH / progressive MP4 streaming proxy powered by **[youtubei.js](https://github.com/LuanRT/YouTube.js)** and **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** — complete with a built-in temporary Watch web client so anyone can clone, run, and test immediately, or mount the Express router straight into an existing Node.js application.

---

## Features

- **Dual-engine playback resolution:** Uses `yt-dlp` (with `--remote-components ejs:github`, Node.js EJS runtime, and a client retry ladder) as primary stream extractor, with automatic `youtubei.js` fallback (`ANDROID_VR`, `TV_EMBEDDED`, `ANDROID`, `IOS`).
- **On-demand MPEG-DASH MPD generation:** Probes `googlevideo.com` `sidx` atom boundaries (`bytes=0-16383`) across redirects to build clean ISO-BMFF on-demand `.mpd` manifests paired with `dashjs` (`/engine.js`).
- **Same-origin streaming proxy:** Relays range requests (`206 Partial Content`), `HEAD` probes, progressive MP4 fallbacks, and `.vtt` subtitles through your server with per-client slot caps and idle timeouts.
- **YouTube Shorts:** Endless Shorts feed, Shorts-only search, "what to play next" lookups, and a vertical Shorts player in the web client (scroll, swipe or arrow keys to move between Shorts).
- **Discovery, metadata & community endpoints:** Home feed, search, continuation pagination, video details, clickable chapters, synced transcripts, and nested comment replies.
- **Built-in Temporary Watch Web Page (`/`):** Minimal `#000` web client with search / URL paste, DASH adaptive + MP4 fallback switching, captions, chapters, transcript search/sync, comments + replies, and `/healthz` status inspector.
- **Drop-in Express middleware or standalone server:** Use `npm start` out of the box or `app.use('/api/watch', createWatchRouter({ express }))` inside any existing Express 4/5 app.

---

## Requirements

- **Node.js `>= 20.0.0`** (also used by `yt-dlp` as `--js-runtimes node:<execPath>` for YouTube EJS challenges)
- **npm `>= 9.0.0`**
- **`yt-dlp`** (latest release recommended; built-in setup script installs it into `./bin/` without requiring `sudo`)
- Dependencies installed via `npm install`:
  - `youtubei.js`
  - `dashjs`
  - `express`

---

## Quick Start

```bash
git clone https://github.com/tglsc/tglsc-yt-api.git
cd tglsc-yt-api

# 1. Install Node dependencies (express, youtubei.js, dashjs)
npm install

# 2. Install yt-dlp into ./bin/ (recommended on Linux / cPanel / noexec /tmp servers)
npm run setup:yt-dlp

# 3. Copy example environment config (optional)
cp .env.example .env

# 4. Verify environment & start server
npm run check
npm start
```

Open **`http://localhost:5010/`** for the temporary Watch client, or hit **`http://localhost:5010/api/watch/feed`** directly.

---

## Why `npm run setup:yt-dlp`? (Linux / cPanel `/tmp` `noexec` Note)

On hardened VPS / cPanel servers where `/tmp` is mounted `noexec`, the single-file `yt-dlp` PyInstaller binary fails on startup with:

```text
yt-dlp: error while loading shared libraries: libz.so.1: failed to map segment from shared object
```

`npm run setup:yt-dlp` (`scripts/install-yt-dlp.sh`) automatically downloads the unpackaged `yt-dlp_linux.zip` release into `./bin/` (keeping `_internal/libz.so.1` on an executable filesystem), and `src/watchRouter.js` auto-detects `./bin/yt-dlp_linux` with zero extra config.

If you already have a single-file `yt-dlp` installed elsewhere on a `noexec /tmp` server, set `WATCH_YTDLP_TMPDIR=/path/to/exec/tmp` in `.env`.

---

## Mounting in an Existing Express App

You can import `tglsc-yt-api` directly into your own Express backend:

```js
const express = require('express');
const createWatchRouter = require('./src/watchRouter');

const app = express();

app.use('/api/watch', createWatchRouter({ express }));

app.listen(5010);
```

Or pass custom `authMiddleware` and `getRateLimiter`:

```js
app.use('/api/watch', createWatchRouter({
  express,
  authMiddleware: yourAuthMiddleware,
  getRateLimiter: (type, limit, windowMs) => yourRateLimiter(type, limit, windowMs)
}));
```

> Both `/videos/:id/playback` and `/videos/:id/manifest.mpd` dynamically respect the Express mount prefix (`req.baseUrl`), so mounting at `/youtube` or `/v1/watch` works automatically.

See [`examples/mount-in-express.js`](examples/mount-in-express.js) for a complete runnable snippet.

---

## API Reference

All endpoints below are relative to `WATCH_MOUNT_PATH` (default `/api/watch`).

| Method & Path | Description |
| --- | --- |
| `GET /feed` | Home/discovery video feed + pagination cursor `next` |
| `GET /search?q=...` | Search YouTube videos (`1–160` chars) + cursor `next` |
| `GET /shorts` | Endless Shorts feed (from the home feed, or a `#shorts` search) + cursor `next` |
| `GET /shorts/search?q=...` | Search Shorts only (`1–160` chars) + cursor `next` |
| `GET /shorts/:id/next` | Shorts to play after this one: YouTube's suggestions first, then related Shorts + cursor `next` |
| `GET /videos/:id` | Video metadata, creator info, chapters, tags, and `related` videos |
| `GET /videos/:id/playback` | Playback manifest URL (`dash`), adaptive `qualities`, progressive `sources`, and `captions` |
| `GET /videos/:id/manifest.mpd` | Dynamically generated MPEG-DASH MPD (`?prefer=` and `?lock=` supported) |
| `GET /videos/:id/stream?track=...` | Byte-range media stream proxy (`GET` & `HEAD`) |
| `GET /videos/:id/captions/:track` | Proxied `text/vtt` subtitle track |
| `GET /videos/:id/comments?sort=top\|new` | Comment threads with `replies` & `next` continuation cursors |
| `GET /videos/:id/transcript` | Timestamped transcript segments |
| `GET /pages/:key` | Resolves paginated `next` / `replies` cursors (5-minute TTL, scoped to client) |
| `GET /engine.js` | Serves the bundled `dashjs` UMD player script |
| `GET /healthz` *(root)* | Server readiness JSON (`node`, `yt-dlp` version, `dashjs`, `youtubei.js`) |

### Video cards

Every video in `/feed`, `/search`, `/shorts`, and `related` lists has `id`, `type` (`video` or `short`), `title`, `thumbnail`, `creator`, `avatar`, `published`, `duration`, `seconds`, and `views`.

### Shorts

Shorts play through the same `/videos/:id/playback`, `/manifest.mpd`, and `/stream` routes as every other video. The `next` cursor in `/shorts`, `/shorts/search`, and `/shorts/:id/next` is resolved with `GET /pages/:key`, so the feed never runs out until YouTube stops returning a continuation. Videos of a minute or less count as Shorts in Shorts searches.

### Passing your own youtubei.js client

`createWatchRouter({ express, client })` uses the given `Innertube` instance instead of creating one. This is mainly useful for tests.

---

## Configuration (`.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `5010` | HTTP listen port |
| `HOST` | `0.0.0.0` | HTTP bind host |
| `WATCH_MOUNT_PATH` | `/api/watch` | Mount path for the Watch router |
| `WATCH_API_KEY` | *(empty)* | Optional API key (`x-api-key`, `Bearer`, or `?api_key=`) |
| `TRUST_PROXY` | `false` | Set `true` behind Nginx / Caddy / Cloudflare |
| `CORS_ORIGIN` | `*` | `Access-Control-Allow-Origin` header value |
| `YT_DLP_PATH` | *(auto)* | Custom path to `yt-dlp` binary |
| `WATCH_PLAYBACK_RESOLVER` | `auto` | `auto`, `ytdlp-only`, or `youtubei` |
| `WATCH_YTDLP_REMOTE_COMPONENTS` | `1` | Set `0` to disable `--remote-components ejs:github` |
| `WATCH_YTDLP_IGNORE_CONFIG` | `0` | Set `1` to add `--ignore-config --no-cache-dir` |
| `WATCH_YTDLP_EXTRACTOR_ARGS` | *(empty)* | Override `--extractor-args` |
| `WATCH_YTDLP_COOKIES` | *(empty)* | Path to Netscape `cookies.txt` if VPS IP requires auth |
| `WATCH_YTDLP_PROXY` | *(empty)* | Optional proxy URL passed to `yt-dlp --proxy` |
| `WATCH_YTDLP_TMPDIR` | *(empty)* | Custom `TMPDIR` for single-file PyInstaller `yt-dlp` binaries |
| `WATCH_DISCOVERY_QUERY` | `gaming highlights` | Fallback search query when YouTube home feed is empty |
| `WATCH_RATE_LIMIT` | `80` | Control endpoint limit per 60s window |
| `WATCH_MEDIA_RATE_LIMIT` | `300` | Stream segment limit per 60s window |
| `WATCH_DEBUG_PARSER` | `0` | Set `1` to log non-fatal `youtubei.js` parser warnings |

---

## Docker

```bash
docker compose up --build -d
```

Or build directly:

```bash
docker build -t tglsc-yt-api .
docker run -d -p 5010:5010 --name tglsc-yt-api tglsc-yt-api
```

---

## Project Structure

```text
tglsc-yt-api/
├── public/                 # Temporary dark Watch web UI (feed, search, DASH/MP4 player, tabs)
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── src/
│   ├── server.js           # Standalone Express server + /healthz + static UI
│   ├── watchRouter.js      # Core Watch API router (youtubei.js + yt-dlp + DASH MPD + stream proxy)
│   ├── auth.js             # Optional WATCH_API_KEY middleware & client identity helper
│   ├── rateLimiter.js      # Zero-dep sliding-bucket memory rate limiter
│   └── env.js              # Zero-dep .env file loader
├── scripts/
│   ├── install-yt-dlp.sh   # Installs unpackaged yt-dlp into ./bin/
│   └── doctor.js           # Environment diagnostic CLI (`npm run check`)
├── examples/
│   └── mount-in-express.js # Drop-in integration example
├── test/                   # Native node:test unit & HTTP integration tests (shorts.test.js needs no network)
├── Dockerfile
├── docker-compose.yml
├── .env.example
└── package.json
```

---

## Testing

```bash
npm run check
npm test
```

---

## License

[MIT](LICENSE)
