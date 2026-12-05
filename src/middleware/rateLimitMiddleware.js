const buckets = new Map();

const createRateLimiter = ({
  windowMs = 15 * 60 * 1000,
  max = 20,
  message = 'Too many requests, please try again later.',
  keyGenerator,
} = {}) => {
  return (req, res, next) => {
    const now = Date.now();
    const key = keyGenerator
      ? keyGenerator(req)
      : `${req.baseUrl || ''}:${req.path}:${req.ip || req.headers['x-forwarded-for'] || 'unknown'}`;

    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;

    const remaining = Math.max(0, max - entry.count);
    const resetSeconds = Math.ceil((entry.resetAt - now) / 1000);
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(resetSeconds));

    if (entry.count > max) {
      res.setHeader('Retry-After', String(resetSeconds));
      return res.status(429).json({
        success: false,
        message,
      });
    }

    // Opportunistic cleanup to keep memory bounded
    if (buckets.size > 5000) {
      for (const [bucketKey, bucketValue] of buckets.entries()) {
        if (bucketValue.resetAt <= now) buckets.delete(bucketKey);
      }
    }

    return next();
  };
};

const clearRateLimitBuckets = () => {
  buckets.clear();
};

module.exports = { createRateLimiter, clearRateLimitBuckets };
