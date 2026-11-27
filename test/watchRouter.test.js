const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const util = require('node:util');
const express = require('express');

function makeMoovAndSidx() {
 const ftypSize = 24;
 const moovSize = 9000;
 const sidxSize = 64;
 const buf = Buffer.alloc(ftypSize + moovSize + sidxSize);
 buf.writeUInt32BE(ftypSize, 0);
 buf.write('ftyp', 4, 'ascii');
 buf.writeUInt32BE(moovSize, ftypSize);
 buf.write('moov', ftypSize + 4, 'ascii');
 buf.writeUInt32BE(sidxSize, ftypSize + moovSize);
 buf.write('sidx', ftypSize + moovSize + 4, 'ascii');
 return buf;
}

test('watchRouter end-to-end HTTP routes, retry ladder, sidx probing, MPD baseUrl, and stream proxy', async () => {
 const execCalls = [];
 let scenario = 'retry_client';
 const origLoad = Module._load;
 const origFetch = global.fetch;

 Module._load = function (req, parent, isMain) {
  if (req === 'node:child_process') {
   const execFile = (bin, args, opts, cb) => {
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    execCalls.push({ bin, args: [...args] });
    if (scenario === 'retry_client') {
     if (!args.includes('--extractor-args')) {
      const err = new Error('exit 1');
      err.code = 1;
      err.stderr = 'ERROR: [youtube] 20xF_J0oWEo: The page needs to be reloaded.';
      return cb(err, '', err.stderr);
     }
     return cb(null, JSON.stringify({
      title: 'Test Video',
      channel: 'Tester',
      duration: 120,
      formats: [
       {
        format_id: '18',
        protocol: 'https',
        ext: 'mp4',
        vcodec: 'avc1.42001E',
        acodec: 'mp4a.40.2',
        height: 360,
        width: 640,
        fps: 30,
        tbr: 500,
        url: 'https://rr1---sn.googlevideo.com/videoplayback?itag=18&expire=' + (Math.floor(Date.now() / 1000) + 3600)
       },
       {
        format_id: '137',
        protocol: 'https',
        ext: 'mp4',
        vcodec: 'avc1.640028',
        acodec: 'none',
        height: 1080,
        width: 1920,
        fps: 60,
        tbr: 4200,
        url: 'https://rr1---sn.googlevideo.com/videoplayback?itag=137&expire=' + (Math.floor(Date.now() / 1000) + 3600)
       },
       {
        format_id: '140',
        protocol: 'https',
        ext: 'm4a',
        vcodec: 'none',
        acodec: 'mp4a.40.2',
        tbr: 128,
        language: 'en',
        language_preference: 1,
        url: 'https://rr1---sn.googlevideo.com/videoplayback?itag=140&expire=' + (Math.floor(Date.now() / 1000) + 3600)
       }
      ],
      subtitles: { en: [{ ext: 'vtt', name: 'English', url: 'https://www.youtube.com/api/timedtext?v=20xF_J0oWEo&lang=en' }] },
      automatic_captions: {}
     }), '');
    }
    if (scenario === 'legacy_flags') {
     if (args.includes('--remote-components')) {
      const err = new Error('exit 2');
      err.code = 2;
      err.stderr = 'yt-dlp: error: unrecognized arguments: --remote-components ejs:github';
      return cb(err, '', err.stderr);
     }
     return cb(null, JSON.stringify({
      title: 'Legacy Video',
      channel: 'Tester',
      duration: 60,
      formats: [
       {
        format_id: '18',
        protocol: 'https',
        ext: 'mp4',
        vcodec: 'avc1.42001E',
        acodec: 'mp4a.40.2',
        height: 360,
        width: 640,
        fps: 30,
        tbr: 500,
        url: 'https://rr1---sn.googlevideo.com/videoplayback?itag=18&expire=' + (Math.floor(Date.now() / 1000) + 3600)
       }
      ]
     }), '');
    }
    const err = new Error('exit 1');
    err.code = 1;
    err.stderr = 'ERROR: [youtube] zjd9IaRB60s: Sign in to confirm you\'re not a bot.';
    return cb(err, '', err.stderr);
   };
   execFile[util.promisify.custom] = (bin, args, opts) => new Promise((resolve, reject) => {
    execFile(bin, args, opts, (err, stdout, stderr) => err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr }));
   });
   return { execFile };
  }
  return origLoad.apply(this, arguments);
 };

 const sidxPayload = makeMoovAndSidx();
 const streamSample = Buffer.from('FAKE_MP4_BYTES_0123456789');

 try {
  delete require.cache[require.resolve('../src/watchRouter')];
  const createWatchRouter = require('../src/watchRouter');

  global.fetch = async (url, opts = {}) => {
   const href = typeof url === 'string' ? url : url.href;
   if (href.includes('timedtext')) {
    return new Response('WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello world\n', {
     status: 200,
     headers: { 'content-type': 'text/vtt' }
    });
   }
   if (href.includes('itag=137') && !href.includes('hop=2')) {
    return {
     status: 302,
     headers: new Headers({ location: 'https://rr2---sn.googlevideo.com/videoplayback?itag=137&hop=2' }),
     body: { cancel: async () => {} }
    };
   }
   if (opts?.headers?.Range === 'bytes=0-16383') {
    return {
     status: 206,
     headers: new Headers({ 'content-range': 'bytes 0-16383/100000' }),
     body: Object.assign((async function* () { yield sidxPayload; })(), { cancel: async () => {} })
    };
   }
   if (href.includes('googlevideo.com')) {
    const isRange = Boolean(opts?.headers?.Range);
    return new Response(opts?.method === 'HEAD' ? null : streamSample, {
     status: isRange ? 206 : 200,
     headers: {
      'content-type': 'video/mp4',
      'content-length': String(streamSample.length),
      ...(isRange ? { 'content-range': `bytes 0-${streamSample.length - 1}/1000` } : {}),
      'accept-ranges': 'bytes'
     }
    });
   }
   return origFetch(url, opts);
  };

  const app = express();
  app.use('/yt', createWatchRouter({ express }));
  const server = await new Promise(resolve => {
   const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
   const badIdRes = await origFetch(`${baseUrl}/yt/videos/bad-id/playback`);
   assert.equal(badIdRes.status, 400);

   const pbRes = await origFetch(`${baseUrl}/yt/videos/20xF_J0oWEo/playback`);
   assert.equal(pbRes.status, 200);
   const pb = await pbRes.json();
   assert.equal(pb.title, 'Test Video');
   assert.equal(pb.dash, '/yt/videos/20xF_J0oWEo/manifest.mpd');
   assert.equal(pb.qualities.length, 1);
   assert.equal(pb.qualities[0].height, 1080);
   assert.equal(pb.sources[0].src, '/yt/videos/20xF_J0oWEo/stream?track=18');
   assert.equal(pb.captions[0].src, '/yt/videos/20xF_J0oWEo/captions/0');
   assert(execCalls.some(c => c.args.includes('--remote-components') && c.args.includes('ejs:github')));
   assert(execCalls.some(c => c.args.includes('--extractor-args') && c.args.includes('youtube:player_client=android_vr,web_safari,web_embedded')));

   const mpdRes = await origFetch(`${baseUrl}/yt/videos/20xF_J0oWEo/manifest.mpd`);
   assert.equal(mpdRes.status, 200);
   const mpdXml = await mpdRes.text();
   assert(mpdXml.includes('<BaseURL>/yt/videos/20xF_J0oWEo/stream?track=137</BaseURL>'));
   assert(mpdXml.includes('indexRange="9024-9087"'));

   const capRes = await origFetch(`${baseUrl}/yt/videos/20xF_J0oWEo/captions/0`);
   assert.equal(capRes.status, 200);
   assert((await capRes.text()).startsWith('WEBVTT'));

   const streamRes = await origFetch(`${baseUrl}/yt/videos/20xF_J0oWEo/stream?track=18`, {
    headers: { Range: 'bytes=0-24' }
   });
   assert.equal(streamRes.status, 206);
   assert.equal(Buffer.from(await streamRes.arrayBuffer()).toString('utf8'), streamSample.toString('utf8'));

   const badRangeRes = await origFetch(`${baseUrl}/yt/videos/20xF_J0oWEo/stream?track=18`, {
    headers: { Range: 'bytes=not-valid' }
   });
   assert.equal(badRangeRes.status, 416);

   const engRes = await origFetch(`${baseUrl}/yt/engine.js`);
   assert.equal(engRes.status, 200);
   const engJs = await engRes.text();
   assert(engJs.length > 50000);

   scenario = 'legacy_flags';
   execCalls.length = 0;
   const legacyRes = await origFetch(`${baseUrl}/yt/videos/kDLbztiaavQ/playback`);
   assert.equal(legacyRes.status, 200);
   assert.equal((await legacyRes.json()).title, 'Legacy Video');
   assert(execCalls.length >= 2 && !execCalls[1].args.includes('--remote-components'));
  } finally {
   server.closeAllConnections?.();
   await new Promise(resolve => server.close(resolve));
  }
 } finally {
  Module._load = origLoad;
  global.fetch = origFetch;
 }
});
