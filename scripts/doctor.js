const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { loadEnv } = require('../src/env');
const createWatchRouter = require('../src/watchRouter');

loadEnv();

const major = Number(process.versions.node.split('.')[0]);
let ok = true;

console.log('tglsc-yt-api environment check');
console.log('------------------------------');
console.log(`Node.js: ${process.version} ${major >= 20 ? '(OK)' : '(WARNING: Node >= 20 recommended for yt-dlp EJS)'}`);
if (major < 20) ok = false;

for (const pkg of ['express', 'dashjs', 'youtubei.js']) {
 try {
  const resolved = require.resolve(pkg);
  console.log(`${pkg}: OK (${path.relative(process.cwd(), resolved)})`);
 } catch {
  console.log(`${pkg}: MISSING (run npm install)`);
  ok = false;
 }
}

const bin = createWatchRouter.findYtDlpBinary();
try {
 const env = process.env.WATCH_YTDLP_TMPDIR
  ? { ...process.env, TMPDIR: process.env.WATCH_YTDLP_TMPDIR }
  : process.env;
 const ver = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000, env }).trim();
 console.log(`yt-dlp: OK (${ver} at ${bin})`);
} catch (err) {
 console.log(`yt-dlp: NOT READY (${bin}) -> ${err.code || err.message}`);
 console.log('  Tip: run `npm run setup:yt-dlp` or set YT_DLP_PATH in .env');
}

const envPath = path.resolve(process.cwd(), '.env');
console.log(`.env file: ${fs.existsSync(envPath) ? 'present' : 'not set (using defaults)'}`);

process.exit(ok ? 0 : 1);
