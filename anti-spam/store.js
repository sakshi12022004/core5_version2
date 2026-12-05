/**
 * Counter / single-use key store used by the rate limiter, the CAPTCHA
 * failure counter and CAPTCHA replay protection.
 *
 *  - MemoryStore (default): correct for a single Node process (the current
 *    Render / PM2-single-instance setup). Bounded in size and self-cleaning.
 *  - RedisStore: used automatically when REDIS_URL is set. Required if the app
 *    ever runs as more than one instance, so limits and used-token records are
 *    shared. Needs `npm install redis`. If Redis errors at runtime, the call
 *    falls back to the in-process store and logs the error rather than
 *    blocking every lead.
 *
 * Interface (all async):
 *   incr(key, ttlMs)      -> new count (TTL starts on first increment)
 *   get(key)              -> count or 0
 *   del(key)
 *   setOnce(key, ttlMs)   -> true if newly set, false if it already existed
 */

const MAX_KEYS = 100000;

class MemoryStore {
  constructor() {
    this.map = new Map(); // key -> { v, exp }
    this.timer = setInterval(() => this.sweep(), 60 * 1000);
    this.timer.unref();
  }

  _live(key) {
    const e = this.map.get(key);
    if (!e) return null;
    if (e.exp <= Date.now()) { this.map.delete(key); return null; }
    return e;
  }

  _ensureRoom() {
    if (this.map.size < MAX_KEYS) return;
    this.sweep();
    // Still full: evict oldest entries (Map keeps insertion order).
    const it = this.map.keys();
    while (this.map.size >= MAX_KEYS) this.map.delete(it.next().value);
  }

  sweep() {
    const now = Date.now();
    for (const [k, e] of this.map) if (e.exp <= now) this.map.delete(k);
  }

  async incr(key, ttlMs) {
    const e = this._live(key);
    if (e) { e.v += 1; return e.v; }
    this._ensureRoom();
    this.map.set(key, { v: 1, exp: Date.now() + ttlMs });
    return 1;
  }

  async get(key) {
    const e = this._live(key);
    return e ? e.v : 0;
  }

  async del(key) {
    this.map.delete(key);
  }

  async setOnce(key, ttlMs) {
    if (this._live(key)) return false;
    this._ensureRoom();
    this.map.set(key, { v: 1, exp: Date.now() + ttlMs });
    return true;
  }
}

class RedisStore {
  constructor(url, fallback) {
    // Lazy require so the dependency is only needed when Redis is configured.
    let redis;
    try { redis = require('redis'); }
    catch (e) {
      throw new Error('[anti-spam] REDIS_URL is set but the "redis" package is not installed. Run: npm install redis');
    }
    this.fallback = fallback;
    this.client = redis.createClient({ url });
    this.client.on('error', (err) => console.error('[anti-spam] Redis error:', err.message));
    this.ready = this.client.connect().catch((err) => {
      console.error('[anti-spam] Redis connect failed, using in-memory store:', err.message);
    });
    this.prefix = 'c5as:';
  }

  async _run(fn, fallbackFn) {
    try {
      await this.ready;
      if (!this.client.isReady) throw new Error('not connected');
      return await fn(this.client);
    } catch (err) {
      console.error('[anti-spam] Redis unavailable, falling back to memory:', err.message);
      return fallbackFn(this.fallback);
    }
  }

  incr(key, ttlMs) {
    const k = this.prefix + key;
    return this._run(async (c) => {
      const n = await c.incr(k);
      if (n === 1) await c.pExpire(k, ttlMs);
      return n;
    }, (f) => f.incr(key, ttlMs));
  }

  get(key) {
    return this._run(async (c) => parseInt((await c.get(this.prefix + key)) || '0', 10), (f) => f.get(key));
  }

  del(key) {
    return this._run((c) => c.del(this.prefix + key), (f) => f.del(key));
  }

  setOnce(key, ttlMs) {
    return this._run(
      async (c) => (await c.set(this.prefix + key, '1', { NX: true, PX: ttlMs })) === 'OK',
      (f) => f.setOnce(key, ttlMs)
    );
  }
}

function createStore(redisUrl) {
  const memory = new MemoryStore();
  if (!redisUrl) return memory;
  return new RedisStore(redisUrl, memory);
}

module.exports = { createStore, MemoryStore, RedisStore };
