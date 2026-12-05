/**
 * Fixed-window, per-IP counters backed by the shared store.
 * Client IP comes from req.ip, which Express derives using the configured
 * 'trust proxy' setting, so raw X-Forwarded-For headers are never trusted.
 */

function clientIp(req) {
  return req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
}

function createRateLimiter(store) {
  /** Increment and report whether `key` is now over `max`. */
  async function hit(key, { max, windowMs }) {
    const count = await store.incr('rl:' + key, windowMs);
    return { count, limited: count > max };
  }

  async function peek(key) {
    return store.get('rl:' + key);
  }

  async function reset(key) {
    return store.del('rl:' + key);
  }

  /**
   * Express middleware: limit requests per IP for `name`.
   * Responds 429 JSON when exceeded.
   */
  function middleware(name, limit, message) {
    return async function rateLimit(req, res, next) {
      try {
        const { limited } = await hit(name + ':' + clientIp(req), limit);
        if (limited) {
          res.set('Retry-After', String(Math.ceil(limit.windowMs / 1000)));
          return res.status(429).json({
            success: false,
            code: 'rate_limited',
            message: message || 'Too many requests. Please wait a few minutes and try again.',
          });
        }
        next();
      } catch (err) {
        next(err);
      }
    };
  }

  return { hit, peek, reset, middleware };
}

module.exports = { createRateLimiter, clientIp };
