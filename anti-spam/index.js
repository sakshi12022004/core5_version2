/**
 * Core5 anti-spam module: one place for CAPTCHA, honeypot, timing, keyword,
 * URL, failure-lockout and rate-limit protection.
 *
 * Usage (server.js):
 *   const antiSpam = require('./anti-spam');
 *   app.set('trust proxy', antiSpam.config.trustProxy);
 *   app.use(antiSpam.routes);                                  // GET /api/captcha
 *   app.post('/send', ...antiSpam.protect('contact', { extract }), handler);
 *
 * Front end: js/anti-spam.js (Core5AntiSpam.attach(form, { form: 'contact' })).
 */

const config = require('./anti-spam.config');
const { createStore } = require('./store');
const { createCaptchaService } = require('./captcha.service');
const { createRateLimiter } = require('./rate-limiter');
const { createSpamDetector } = require('./spam-detector');
const { createProtect, log } = require('./captcha.middleware');
const { createCaptchaRouter } = require('./captcha.routes');

const store = createStore(config.redisUrl);
const captchaService = createCaptchaService({ secret: config.secret, store, captcha: config.captcha });
const rateLimiter = createRateLimiter(store);
const spamDetector = createSpamDetector(config.spam, config.timing);
const deps = { config, store, captchaService, rateLimiter, spamDetector };

if (config.secretIsEphemeral) {
  console.warn('[anti-spam] CAPTCHA_SECRET not set: using a random per-process secret. '
    + 'Set CAPTCHA_SECRET (32+ chars) in production.');
}
if (!config.redisUrl && process.env.NODE_ENV === 'production') {
  console.warn('[anti-spam] Using the in-memory store. This is correct for ONE app instance only; '
    + 'set REDIS_URL before scaling to multiple instances.');
}

module.exports = {
  config,
  store,
  captchaService,
  spamDetector,
  rateLimiter,
  routes: createCaptchaRouter(deps),
  protect: createProtect(deps),
  log,
};
