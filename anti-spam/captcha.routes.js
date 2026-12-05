/**
 * GET /api/captcha?form=<name>[&prev=<previous token>]  ->  { token, image, expiresIn }
 * `image` is an SVG data URI of the distorted question ("9 + 9 = ?").
 * `prev` lets a replacement challenge keep the original signed form-start time.
 * The response never contains the answer or anything derived from the secret
 * except the opaque signed token.
 */

const express = require('express');

function createCaptchaRouter({ config, captchaService, rateLimiter }) {
  const router = express.Router();

  router.get(
    '/api/captcha',
    rateLimiter.middleware('captcha-issue', config.challengeLimit),
    (req, res) => {
      const form = String(req.query.form || '');
      if (!Object.prototype.hasOwnProperty.call(config.forms, form)) {
        return res.status(400).json({ success: false, message: 'Unknown form.' });
      }
      res.set('Cache-Control', 'no-store');
      const prev = typeof req.query.prev === 'string' ? req.query.prev : '';
      const c = captchaService.generate(form, prev);
      res.json({ token: c.token, image: c.image, expiresIn: c.expiresIn }); // never the answer
    }
  );

  return router;
}

module.exports = { createCaptchaRouter };
