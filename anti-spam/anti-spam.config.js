/**
 * Central configuration for the Core5 anti-spam module.
 *
 * Every protected form reads its limits from here. Secrets come ONLY from the
 * environment (CAPTCHA_SECRET); nothing secret is hard-coded.
 */

const crypto = require('crypto');

function int(name, fallback) {
  const v = parseInt(process.env[name], 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const MIN = 60 * 1000;

// ---- CAPTCHA signing secret ------------------------------------------------
let secret = process.env.CAPTCHA_SECRET || '';
let secretIsEphemeral = false;
if (secret && secret.length < 32) {
  throw new Error('[anti-spam] CAPTCHA_SECRET must be at least 32 characters long.');
}
if (!secret) {
  // Safe fallback: a random per-process secret. Tokens stop working after a
  // restart, and multiple instances would reject each other's tokens, so
  // production must set CAPTCHA_SECRET.
  secret = crypto.randomBytes(48).toString('hex');
  secretIsEphemeral = true;
}

// ---- Trusted proxy setting (passed to Express 'trust proxy') ---------------
// Never trust arbitrary X-Forwarded-For headers. Default 'loopback' matches the
// nginx deployment (nginx -> 127.0.0.1:3000). On Render set TRUST_PROXY to the
// number of proxy hops in front of the app (see DEPLOY.md).
function parseTrustProxy(raw) {
  if (raw === undefined || raw === '') return 'loopback';
  if (raw === 'false' || raw === '0') return false;
  if (/^\d+$/.test(raw)) return parseInt(raw, 10);
  if (raw === 'true') {
    // 'true' trusts the left-most (client-controlled) X-Forwarded-For entry.
    throw new Error('[anti-spam] TRUST_PROXY=true is unsafe; use a hop count (e.g. 1) or a subnet list.');
  }
  return raw.split(',').map((s) => s.trim()).filter(Boolean); // e.g. "loopback, 10.0.0.0/8"
}

module.exports = {
  secret,
  secretIsEphemeral,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  redisUrl: process.env.REDIS_URL || '',
  logClientIp: process.env.ANTI_SPAM_LOG_IP === 'true',

  captcha: {
    ttlMs: int('CAPTCHA_TTL_MIN', 10) * MIN,          // challenge validity
    minOperand: 1,
    maxOperand: 20,
    operators: ['+', '-'],
  },

  timing: {
    minFillMs: int('ANTI_SPAM_MIN_FILL_MS', 2000),     // faster than this = bot
  },

  failures: {
    max: int('CAPTCHA_MAX_FAILURES', 6),                // failed CAPTCHAs per IP...
    windowMs: int('CAPTCHA_FAILURE_WINDOW_MIN', 15) * MIN, // ...within this window
  },

  // Rate limits for issuing CAPTCHA challenges (per IP).
  challengeLimit: { max: int('CAPTCHA_ISSUE_MAX', 60), windowMs: 15 * MIN },

  // Per-form limits (per IP).
  //   attempts: every POST to the endpoint (burst protection)
  //   accepted: submissions that passed the CAPTCHA (repeat-submission limit)
  forms: {
    contact: {
      attempts: { max: int('CONTACT_ATTEMPTS_MAX', 20), windowMs: 15 * MIN },
      accepted: { max: int('CONTACT_ACCEPTED_MAX', 5), windowMs: 60 * MIN },
    },
    careers: {
      attempts: { max: int('CAREERS_ATTEMPTS_MAX', 15), windowMs: 15 * MIN },
      accepted: { max: int('CAREERS_ACCEPTED_MAX', 3), windowMs: 60 * MIN },
    },
  },

  // Spam scoring. A submission is treated as spam when score >= threshold.
  // Single weak signals (one keyword, one or two links) stay below it.
  spam: {
    threshold: 5,
    weights: {
      honeypot: 10,      // hidden field filled: decisive on its own
      tooFast: 5,        // < minFillMs between challenge issue and submit: decisive on its own
      keyword: 3,        // per distinct keyword (two keywords = spam)
      urlInName: 5,      // links in a name field: decisive on its own
      perUrl: 1,         // per URL, counted only once urlCountFlag is reached
    },
    urlCountFlag: 3,     // 3 URLs = score 3 (suspicious, still delivered); 5 URLs = spam
    keywords: [
      'seo service', 'seo services', 'search engine optimization', 'backlink', 'backlinks',
      'guest post', 'guest posting', 'link building', 'rank your website', 'first page of google',
      'casino', 'betting', 'poker', 'slot machine', 'gambling',
      'crypto', 'bitcoin', 'forex', 'binary option', 'investment opportunity', 'nft',
      'viagra', 'cialis', 'payday loan', 'buy followers', 'web traffic',
      'unsubscribe', 'click here', 'limited time offer',
    ],
  },
};
