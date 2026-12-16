import { rateLimited } from '../plan/errors.js';

const PRUNE_THRESHOLD = 1000;

/**
 * Per-IP fixed-window rate limiter, held in memory.
 *
 * Scoped to the route it is mounted on — the task CRUD endpoints are not
 * limited. State is per-process and resets on restart, which is fine for the
 * single-process local deployment this backend targets.
 *
 * Behind a reverse proxy the app must set `trust proxy` for `req.ip` to be the
 * real client address; otherwise every caller shares one bucket.
 *
 * @param {{ max: number, windowMs: number, now?: () => number }} options
 */
export function createRateLimiter({ max, windowMs, now = () => Date.now() }) {
  /** @type {Map<string, {count: number, resetAt: number}>} */
  const buckets = new Map();

  function prune(currentTime) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= currentTime) buckets.delete(key);
    }
  }

  return function rateLimit(req, res, next) {
    const currentTime = now();
    if (buckets.size > PRUNE_THRESHOLD) prune(currentTime);

    const key = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= currentTime) {
      bucket = { count: 0, resetAt: currentTime + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;

    const resetSeconds = Math.max(0, Math.ceil((bucket.resetAt - currentTime) / 1000));
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - bucket.count)));
    res.setHeader('RateLimit-Reset', String(resetSeconds));

    if (bucket.count > max) {
      res.setHeader('Retry-After', String(resetSeconds));
      return next(
        rateLimited(
          `Too many plan requests. Try again in ${resetSeconds} second${
            resetSeconds === 1 ? '' : 's'
          }.`,
        ),
      );
    }

    return next();
  };
}
