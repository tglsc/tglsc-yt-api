const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRateLimiterFactory } = require('../src/rateLimiter');
const { createAuthMiddleware } = require('../src/auth');
const { loadEnv } = require('../src/env');

function makeRes() {
 const headers = {};
 return {
  statusCode: 200,
  body: null,
  headers,
  setHeader(k, v) { headers[k.toLowerCase()] = v; },
  status(c) { this.statusCode = c; return this; },
  json(obj) { this.body = obj; return this; }
 };
}

test('rateLimiter enforces per-identity limits and returns 429', () => {
 const { getRateLimiter } = createRateLimiterFactory();
 const mw = getRateLimiter('watch-test', 2, 60000);

 const reqA = { ip: '1.1.1.1', userId: 'alice' };
 const reqB = { ip: '1.1.1.1', userId: 'bob' };

 let nextCalls = 0;
 mw(reqA, makeRes(), () => nextCalls++);
 mw(reqA, makeRes(), () => nextCalls++);
 assert.equal(nextCalls, 2);

 const blockedRes = makeRes();
 mw(reqA, blockedRes, () => nextCalls++);
 assert.equal(nextCalls, 2);
 assert.equal(blockedRes.statusCode, 429);
 assert.ok(Number(blockedRes.headers['retry-after']) >= 1);

 mw(reqB, makeRes(), () => nextCalls++);
 assert.equal(nextCalls, 3);
});

test('authMiddleware permits open access when WATCH_API_KEY is empty and validates when configured', () => {
 const openMw = createAuthMiddleware({ apiKey: '' });
 const reqOpen = { ip: '10.0.0.1', headers: {}, query: {} };
 let passed = false;
 openMw(reqOpen, makeRes(), () => { passed = true; });
 assert.equal(passed, true);
 assert.equal(reqOpen.userId, '10.0.0.1');

 const lockedMw = createAuthMiddleware({ apiKey: 'secret-123' });

 const resFail = makeRes();
 let failNext = false;
 lockedMw({ ip: '10.0.0.1', headers: {}, query: {} }, resFail, () => { failNext = true; });
 assert.equal(failNext, false);
 assert.equal(resFail.statusCode, 401);

 let headerOk = false;
 lockedMw({ ip: '10.0.0.1', headers: { 'x-api-key': 'secret-123' }, query: {} }, makeRes(), () => { headerOk = true; });
 assert.equal(headerOk, true);

 let bearerOk = false;
 lockedMw({ ip: '10.0.0.1', headers: { authorization: 'Bearer secret-123' }, query: {} }, makeRes(), () => { bearerOk = true; });
 assert.equal(bearerOk, true);

 let queryOk = false;
 lockedMw({ ip: '10.0.0.1', headers: {}, query: { api_key: 'secret-123' } }, makeRes(), () => { queryOk = true; });
 assert.equal(queryOk, true);
});

test('loadEnv loads key-value pairs without overriding existing env vars', () => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tglsc-env-'));
 const envFile = path.join(dir, '.env');
 fs.writeFileSync(envFile, '# comment\nTGLSC_TEST_A=hello\nTGLSC_TEST_B="world"\nTGLSC_TEST_EXISTING=from-file\n');
 process.env.TGLSC_TEST_EXISTING = 'from-env';
 try {
  loadEnv(envFile);
  assert.equal(process.env.TGLSC_TEST_A, 'hello');
  assert.equal(process.env.TGLSC_TEST_B, 'world');
  assert.equal(process.env.TGLSC_TEST_EXISTING, 'from-env');
 } finally {
  delete process.env.TGLSC_TEST_A;
  delete process.env.TGLSC_TEST_B;
  delete process.env.TGLSC_TEST_EXISTING;
  fs.rmSync(dir, { recursive: true, force: true });
 }
});
