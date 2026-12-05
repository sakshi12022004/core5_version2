/**
 * Stateless, HMAC-SHA256 signed math CAPTCHA.
 *
 * Token = base64url(JSON payload) + "." + base64url(HMAC-SHA256(secret, payload))
 * Payload = { v, id, f (form), iat, t0, exp, ah }
 *   ah = HMAC(secret, "ans:" + id + ":" + answer). The payload can be decoded by
 *   anyone, so the answer is never in it. Only a keyed hash is, and without
 *   the secret it can't be brute-forced offline.
 *
 * t0 is the server-signed "form initialised" time used for the minimum
 * fill-time check, so the client cannot forge it. When a visitor refreshes the
 * question (or gets a new one after a wrong answer), the browser sends the
 * previous token and the new challenge inherits its t0. That way a quick
 * human answering a replacement question is not mistaken for a bot.
 *
 * Single use: the first verification attempt on a token records its id in the
 * store, whether the answer is right or wrong. A replayed token is rejected,
 * and a wrong answer means the client must fetch a new challenge (no guessing
 * the same question).
 */

const crypto = require('crypto');
const { renderCaptchaSvg } = require('./captcha.image');

const VERSION = 1;
const MAX_FORM_AGE_MS = 24 * 60 * 60 * 1000; // t0 is carried over for at most a day

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str) {
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function randInt(min, max) {
  return crypto.randomInt(min, max + 1);
}

function createCaptchaService({ secret, store, captcha }) {
  const hmac = (data) => crypto.createHmac('sha256', secret).update(data).digest();
  const answerHash = (id, answer) => b64url(hmac('ans:' + id + ':' + String(answer)));

  function sign(payloadB64) {
    return b64url(hmac('tok:' + payloadB64));
  }

  /** Decode a token if (and only if) its signature is valid. */
  function decodeSigned(token) {
    if (typeof token !== 'string' || token.length > 1024) return null;
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const expected = Buffer.from(sign(parts[0]));
    const given = Buffer.from(parts[1]);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
    try { return JSON.parse(fromB64url(parts[0]).toString('utf8')); }
    catch (e) { return null; }
  }

  /**
   * Create a new challenge for `form`. `prevToken` (optional) is the token this
   * one replaces; its signed form-start time is kept.
   * Returns { token, image, expiresIn, answer }. Only token/image/expiresIn may go to the browser.
   */
  function generate(form, prevToken) {
    let a = randInt(captcha.minOperand, captcha.maxOperand);
    let b = randInt(captcha.minOperand, captcha.maxOperand);
    const op = captcha.operators[randInt(0, captcha.operators.length - 1)];
    if (op === '-' && b > a) { const t = a; a = b; b = t; } // never negative
    const answer = op === '+' ? a + b : a - b;

    const id = b64url(crypto.randomBytes(16));
    const iat = Date.now();
    let t0 = iat;
    const prev = prevToken ? decodeSigned(prevToken) : null;
    const prevT0 = prev && (prev.t0 || prev.iat);
    if (prev && prev.v === VERSION && prev.f === form && Number.isFinite(prevT0)
        && prevT0 <= iat && iat - prevT0 < MAX_FORM_AGE_MS) {
      t0 = prevT0;
    }
    const payload = { v: VERSION, id, f: form, iat, t0, exp: iat + captcha.ttlMs, ah: answerHash(id, answer) };
    const body = b64url(JSON.stringify(payload));
    // `answer` is for server-side use (tests) only; the route never sends it.
    return {
      token: body + '.' + sign(body),
      image: renderCaptchaSvg(a + op + b + '=?'),
      expiresIn: Math.floor(captcha.ttlMs / 1000),
      answer,
    };
  }

  /**
   * Verify `token` + `answer` for `form`.
   * Returns { ok: true, issuedAt } or { ok: false, reason } with reason in:
   *   'missing' | 'malformed' | 'bad_signature' | 'wrong_form' | 'expired' | 'replayed' | 'wrong_answer'
   */
  async function verify(token, answer, form) {
    if (typeof token !== 'string' || !token || token.length > 1024) return { ok: false, reason: 'missing' };
    // A missing / non-numeric answer counts as a wrong answer, checked below
    // once the token itself has been validated and burned.
    const answerStr = String(answer == null ? '' : answer).trim();

    // Constant-time signature check before trusting any payload field.
    const p = decodeSigned(token);
    if (!p) return { ok: false, reason: 'bad_signature' };
    if (p.v !== VERSION || typeof p.id !== 'string' || typeof p.ah !== 'string') {
      return { ok: false, reason: 'malformed' };
    }
    if (p.f !== form) return { ok: false, reason: 'wrong_form' };
    const now = Date.now();
    if (!(p.exp > now)) return { ok: false, reason: 'expired' };

    // Burn the challenge (single use). Keep the record until the token would
    // have expired anyway.
    const fresh = await store.setOnce('cap:used:' + p.id, Math.max(1000, p.exp - now));
    if (!fresh) return { ok: false, reason: 'replayed' };

    if (!/^-?\d{1,4}$/.test(answerStr)) return { ok: false, reason: 'wrong_answer' };
    const want = Buffer.from(p.ah);
    const got = Buffer.from(answerHash(p.id, parseInt(answerStr, 10)));
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) {
      return { ok: false, reason: 'wrong_answer' };
    }
    return { ok: true, issuedAt: Number.isFinite(p.t0) ? p.t0 : p.iat };
  }

  return { generate, verify };
}

module.exports = { createCaptchaService };
