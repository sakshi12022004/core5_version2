/**
 * Content/behaviour scoring. Returns { score, isSpam, reasons }.
 * Signals are combined so one weak signal (e.g. a single keyword or a couple
 * of links) does not reject a genuine enquiry. Strong signals (honeypot,
 * sub-2-second fill, links in a name) are decisive on their own.
 */

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+|\b[a-z0-9-]+\.(?:com|net|org|info|biz|xyz|top|ru|cn|io|co|in|online|site|shop|club)(?:\/[^\s<>"']*)?/gi;

const URL_TEST = new RegExp(URL_RE.source, 'i'); // non-global: safe for .test()

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function createSpamDetector(spamCfg, timingCfg) {
  const keywordRes = spamCfg.keywords.map((k) => ({
    keyword: k,
    re: new RegExp('\\b' + escapeRe(k).replace(/\s+/g, '\\s+') + '\\b', 'i'),
  }));

  /**
   * @param {object} input
   *   honeypot: value of the hidden field
   *   issuedAt: server-signed challenge issue time (ms)
   *   text:     free-text fields concatenated (message etc.)
   *   names:    array of name-like fields that should never contain links
   */
  function analyze({ honeypot, issuedAt, text, names }) {
    const w = spamCfg.weights;
    const reasons = [];
    let score = 0;

    if (honeypot && String(honeypot).trim() !== '') {
      score += w.honeypot; reasons.push('honeypot');
    }

    if (typeof issuedAt === 'number') {
      const elapsed = Date.now() - issuedAt;
      if (elapsed < timingCfg.minFillMs) {
        score += w.tooFast; reasons.push('too_fast:' + elapsed + 'ms');
      }
    }

    const body = String(text || '');
    // Don't count email addresses as URLs ("name@company.com").
    const withoutEmails = body.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, ' ');

    const hits = keywordRes.filter((k) => k.re.test(body)).map((k) => k.keyword);
    // "seo service" and "seo services" are one signal: dedupe by prefix.
    const distinct = hits.filter((k) => !hits.some((o) => o !== k && k.startsWith(o)));
    if (distinct.length) {
      score += distinct.length * w.keyword;
      reasons.push('keywords:' + distinct.join('|'));
    }

    const urls = withoutEmails.match(URL_RE) || [];
    if (urls.length >= spamCfg.urlCountFlag) {
      score += urls.length * w.perUrl;
      reasons.push('urls:' + urls.length);
    }

    if ((names || []).some((n) => URL_TEST.test(String(n || '')))) {
      score += w.urlInName; reasons.push('url_in_name');
    }

    return { score, isSpam: score >= spamCfg.threshold, reasons };
  }

  return { analyze };
}

module.exports = { createSpamDetector };
