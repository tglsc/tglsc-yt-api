function createRateLimiterFactory() {
 const buckets = new Map();

 function getRateLimiter(type, limit = 80, windowMs = 60000) {
  let map = buckets.get(type);
  if (!map) {
   map = new Map();
   buckets.set(type, map);
  }

  return function rateLimitMiddleware(req, res, next) {
   const now = Date.now();
   if (map.size > 5000) {
    for (const [k, entry] of map) {
     if (entry.resetAt <= now) map.delete(k);
    }
   }

   const identity = req.userId
    ? `user:${String(req.userId)}`
    : `ip:${String(req.ip || req.socket?.remoteAddress || 'unknown').trim()}`;

   let entry = map.get(identity);
   if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    map.set(identity, entry);
   }

   entry.count += 1;
   const remaining = Math.max(0, limit - entry.count);
   res.setHeader('X-RateLimit-Limit', String(limit));
   res.setHeader('X-RateLimit-Remaining', String(remaining));
   res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

   if (entry.count > limit) {
    const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({
     error: 'Too many requests. Please slow down and try again shortly.',
     retryAfter
    });
   }

   return next();
  };
 }

 return { getRateLimiter, buckets };
}

module.exports = { createRateLimiterFactory };
