const { timingSafeEqual, createHash } = require('node:crypto');

function safeEquals(a, b) {
 const ha = createHash('sha256').update(String(a)).digest();
 const hb = createHash('sha256').update(String(b)).digest();
 return timingSafeEqual(ha, hb);
}

function createAuthMiddleware(options = {}) {
 return function authMiddleware(req, res, next) {
  const configuredKey = (options.apiKey ?? process.env.WATCH_API_KEY ?? '').trim();
  const clientIp = String(req.ip || req.socket?.remoteAddress || 'anon').trim();
  const clientHeader = typeof req.headers['x-watch-client'] === 'string'
   ? req.headers['x-watch-client'].trim().slice(0, 64)
   : '';

  if (!req.userId) {
   req.userId = clientHeader ? `${clientIp}:${clientHeader}` : clientIp;
  }

  if (!configuredKey) return next();

  const headerKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
  const bearerKey = /^Bearer\s+(.+)$/i.test(authHeader) ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
  const queryKey = typeof req.query?.api_key === 'string' ? req.query.api_key.trim() : '';
  const supplied = headerKey || bearerKey || queryKey;

  if (!supplied || !safeEquals(supplied, configuredKey)) {
   return res.status(401).json({
    error: 'Unauthorized. Provide a valid API key via x-api-key, Bearer token, or ?api_key=.'
   });
  }

  return next();
 };
}

module.exports = { createAuthMiddleware };
