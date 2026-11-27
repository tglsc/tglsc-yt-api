const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const express = require('express');
const { loadEnv } = require('./env');
const createWatchRouter = require('./watchRouter');

loadEnv();

const execFileAsync = promisify(execFile);

function normalizeMountPath(raw) {
 const trimmed = String(raw || '/api/watch').trim();
 if (!trimmed || trimmed === '/') return '/';
 return '/' + trimmed.replace(/^\/+|\/+$/g, '');
}

async function probeYtDlp(bin) {
 try {
  const env = process.env.WATCH_YTDLP_TMPDIR
   ? { ...process.env, TMPDIR: process.env.WATCH_YTDLP_TMPDIR }
   : process.env;
  const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 5000, env });
  return { ok: true, bin, version: String(stdout).trim() };
 } catch (err) {
  return {
   ok: false,
   bin,
   error: err?.code === 'ENOENT'
    ? 'yt-dlp binary not found'
    : String(err?.stderr || err?.message || 'yt-dlp failed to execute').trim().split(/\r?\n/)[0]
  };
 }
}

function createApp() {
 const app = express();
 const mountPath = normalizeMountPath(process.env.WATCH_MOUNT_PATH || '/api/watch');
 const trustProxy = String(process.env.TRUST_PROXY || 'false').toLowerCase();
 if (trustProxy === 'true' || trustProxy === '1') app.set('trust proxy', 1);

 const corsOrigin = (process.env.CORS_ORIGIN || '*').trim();
 if (corsOrigin) {
  app.use((req, res, next) => {
   res.setHeader('Access-Control-Allow-Origin', corsOrigin);
   res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
   res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Watch-Client, Range');
   res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, X-Watch-Request');
   if (req.method === 'OPTIONS') return res.sendStatus(204);
   next();
  });
 }

 app.get('/config.json', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
   mountPath: mountPath === '/' ? '' : mountPath,
   authRequired: Boolean((process.env.WATCH_API_KEY || '').trim())
  });
 });

 app.get('/healthz', async (req, res) => {
  const bin = createWatchRouter.findYtDlpBinary();
  const ytdlp = await probeYtDlp(bin);
  let dashjsOk = false;
  let youtubeiOk = false;
  try {
   require.resolve('dashjs');
   dashjsOk = true;
  } catch {}
  try {
   require.resolve('youtubei.js');
   youtubeiOk = true;
  } catch {}

  res.status(ytdlp.ok && dashjsOk && youtubeiOk ? 200 : 503).json({
   status: ytdlp.ok && dashjsOk && youtubeiOk ? 'ok' : 'degraded',
   node: process.version,
   mountPath,
   authRequired: Boolean((process.env.WATCH_API_KEY || '').trim()),
   dependencies: {
    ytdlp,
    dashjs: dashjsOk,
    youtubei: youtubeiOk
   }
  });
 });

 const publicDir = path.resolve(__dirname, '..', 'public');
 app.use(express.static(publicDir, {
  extensions: ['html'],
  setHeaders: res => res.setHeader('Cache-Control', 'no-store')
 }));

 app.use(mountPath, createWatchRouter({
  express,
  basePath: mountPath === '/' ? '' : mountPath
 }));

 app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith(mountPath === '/' ? '/videos/' : mountPath + '/') && req.accepts('html')) {
   return res.sendFile(path.join(publicDir, 'index.html'));
  }
  return next();
 });

 return { app, mountPath };
}

if (require.main === module) {
 const port = Number(process.env.PORT) || 3000;
 const host = process.env.HOST || '0.0.0.0';
 const { app, mountPath } = createApp();
 const server = app.listen(port, host, async () => {
  const ytdlp = await probeYtDlp(createWatchRouter.findYtDlpBinary());
  console.log(`[tglsc-yt-api] Listening on http://${host}:${port}`);
  console.log(`[tglsc-yt-api] Watch API mounted at ${mountPath}`);
  console.log(`[tglsc-yt-api] Temp Watch UI available at http://localhost:${port}/`);
  if (ytdlp.ok) {
   console.log(`[tglsc-yt-api] yt-dlp ready (${ytdlp.version}) -> ${ytdlp.bin}`);
  } else {
   console.warn(`[tglsc-yt-api] yt-dlp warning: ${ytdlp.error} (${ytdlp.bin})`);
   console.warn('[tglsc-yt-api] Run `npm run setup:yt-dlp` or set YT_DLP_PATH in .env');
  }
 });

 const shutdown = signal => {
  console.log(`[tglsc-yt-api] Received ${signal}, shutting down...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
 };
 process.on('SIGINT', () => shutdown('SIGINT'));
 process.on('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = { createApp, probeYtDlp, normalizeMountPath };
