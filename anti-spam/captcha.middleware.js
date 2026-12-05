/**
 * protect(form, opts): the single Express guard every form endpoint uses.
 *
 * Order of checks (per request):
 *   1. attempts rate limit per IP         -> 429 rate_limited
 *   2. CAPTCHA failure lockout per IP     -> 429 too_many_failures
 *   3. body parser (optional, e.g. multer for file uploads, so a locked-out
 *      IP never gets to upload a file)
 *   4. CAPTCHA verification (signed, single use, 10 min) -> 400 captcha_invalid / captcha_expired
 *   5. accepted-submission rate limit     -> 429 rate_limited
 *   6. spam scoring (honeypot, timing, keywords, URLs). Spam gets a
 *      success-shaped 200 response and the route handler is never called, so
 *      no email or lead is created.
 *
 * On pass, req.antiSpam = { score, reasons } and the anti-spam fields are
 * removed from req.body before the route handler runs.
 */

const { clientIp } = require('./rate-limiter');

const FIELD_TOKEN = 'captcha_token';
const FIELD_ANSWER = 'captcha_answer';
const FIELD_HONEYPOT = '_honey';

function log(event, data) {
  // One JSON line per event: easy to grep in Render / PM2 logs.
  console.warn('[anti-spam] ' + JSON.stringify(Object.assign({ event, at: new Date().toISOString() }, data)));
}

function createProtect({ config, captchaService, rateLimiter, spamDetector, store }) {
  const failKey = (ip) => 'capfail:' + ip;

  return function protect(form, opts) {
    const formCfg = config.forms[form];
    if (!formCfg) throw new Error('[anti-spam] No config for form "' + form + '"');
    const extract = (opts && opts.extract) || (() => ({ text: '', names: [] }));
    const parser = opts && opts.parser;

    const attemptsLimit = rateLimiter.middleware(
      'attempt:' + form, formCfg.attempts,
      'Too many attempts. Please wait a few minutes and try again.'
    );

    async function failureLockout(req, res, next) {
      try {
        const fails = await store.get(failKey(clientIp(req)));
        if (fails >= config.failures.max) {
          log('locked_out', { form, ip: clientIp(req), fails });
          res.set('Retry-After', String(Math.ceil(config.failures.windowMs / 1000)));
          return res.status(429).json({
            success: false,
            code: 'too_many_failures',
            message: 'Too many incorrect answers. Please wait 15 minutes and try again.',
          });
        }
        next();
      } catch (err) { next(err); }
    }

    async function verify(req, res, next) {
      try {
        const b = req.body || {};
        const ip = clientIp(req);
        const result = await captchaService.verify(b[FIELD_TOKEN], b[FIELD_ANSWER], form);

        if (!result.ok) {
          if (result.reason === 'expired') {
            return res.status(400).json({
              success: false, code: 'captcha_expired',
              message: 'The security question expired. A new one has been loaded. Please answer it and submit again.',
            });
          }
          const fails = await store.incr(failKey(ip), config.failures.windowMs);
          log('captcha_failed', { form, ip, reason: result.reason, fails });
          if (fails >= config.failures.max) {
            return res.status(429).json({
              success: false, code: 'too_many_failures',
              message: 'Too many incorrect answers. Please wait 15 minutes and try again.',
            });
          }
          return res.status(400).json({
            success: false, code: 'captcha_invalid',
            message: 'That answer was not correct. Please try the new question.',
          });
        }

        await store.del(failKey(ip)); // success resets the failure counter

        const acc = await rateLimiter.hit('accepted:' + form + ':' + ip, formCfg.accepted);
        if (acc.limited) {
          log('rate_limited', { form, ip, accepted: acc.count });
          return res.status(429).json({
            success: false, code: 'rate_limited',
            message: 'You have already sent several submissions. Please wait a while before sending another.',
          });
        }

        const fields = extract(b);
        const verdict = spamDetector.analyze({
          honeypot: b[FIELD_HONEYPOT],
          issuedAt: result.issuedAt,
          text: fields.text,
          names: fields.names,
        });

        if (verdict.isSpam) {
          log('spam_blocked', { form, ip, score: verdict.score, reasons: verdict.reasons });
          // Same shape the real handlers return on success: reveals nothing.
          return res.json({ success: true });
        }
        if (verdict.score > 0) {
          log('suspicious_allowed', { form, ip, score: verdict.score, reasons: verdict.reasons });
        }

        delete b[FIELD_TOKEN];
        delete b[FIELD_ANSWER];
        delete b[FIELD_HONEYPOT];
        req.antiSpam = { score: verdict.score, reasons: verdict.reasons };
        next();
      } catch (err) { next(err); }
    }

    return [attemptsLimit, failureLockout].concat(parser ? [parser] : [], [verify]);
  };
}

module.exports = { createProtect, log };
