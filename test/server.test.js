const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');

test('standalone server serves temp Watch UI, /config.json, /healthz, and optional API key guard', async () => {
 process.env.WATCH_MOUNT_PATH = '/api/watch';
 process.env.WATCH_API_KEY = 'demo-secret';
 const { app } = createApp();
 const server = await new Promise(resolve => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
 });
 const base = `http://127.0.0.1:${server.address().port}`;

 try {
  const htmlRes = await fetch(`${base}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert(html.includes('tglsc-yt-api') && html.includes('video-player'));

  const jsRes = await fetch(`${base}/app.js`);
  assert.equal(jsRes.status, 200);
  const cssRes = await fetch(`${base}/styles.css`);
  assert.equal(cssRes.status, 200);

  const cfgRes = await fetch(`${base}/config.json`);
  assert.equal(cfgRes.status, 200);
  const cfg = await cfgRes.json();
  assert.deepEqual(cfg, { mountPath: '/api/watch', authRequired: true });

  const healthRes = await fetch(`${base}/healthz`);
  const health = await healthRes.json();
  assert.equal(health.mountPath, '/api/watch');
  assert.equal(health.dependencies.dashjs, true);
  assert.equal(health.dependencies.youtubei, true);

  const unauthRes = await fetch(`${base}/api/watch/videos/bad-id/playback`);
  assert.equal(unauthRes.status, 401);

  const authBadIdRes = await fetch(`${base}/api/watch/videos/bad-id/playback`, {
   headers: { 'x-api-key': 'demo-secret' }
  });
  assert.equal(authBadIdRes.status, 400);
 } finally {
  delete process.env.WATCH_MOUNT_PATH;
  delete process.env.WATCH_API_KEY;
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
 }
});
