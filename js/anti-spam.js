/**
 * Core5 anti-spam widget: the front-end half of /anti-spam.
 *
 *   var captcha = Core5AntiSpam.attach(formEl, {
 *     form: 'contact',            // must match a form name in anti-spam.config.js
 *     fieldClass: 'form-group',   // host form's field wrapper class, so the input inherits its styling
 *     before: submitButtonEl,     // where to insert the CAPTCHA (defaults to the submit button)
 *   });
 *
 *   captcha.isReady()               -> false while no valid challenge is loaded (shows a message)
 *   captcha.handleResponse(status, data) -> true if it was a CAPTCHA / throttling response it handled
 *   captcha.refresh()               -> load a new question
 *
 * Adds `captcha_token` + `captcha_answer` (and a `_honey` honeypot if the form
 * has none), so FormData(form) carries everything the server needs.
 */
(function () {
  'use strict';

  var ENDPOINT = '/send/captcha';
  var uid = 0;

  var REFRESH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M21 12a9 9 0 11-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';

  function attach(form, opts) {
    opts = opts || {};
    var formName = opts.form;
    var id = 'c5cap' + (++uid);
    var expiresAt = 0;
    var loading = null;
    var lastToken = ''; // sent back on refresh so the server keeps the original form-start time

    // Honeypot: add one if the form does not already have it.
    if (!form.querySelector('[name="_honey"]')) {
      var hp = document.createElement('div');
      hp.className = 'c5-hp';
      hp.setAttribute('aria-hidden', 'true');
      hp.innerHTML = '<label>Leave this field empty<input type="text" name="_honey" tabindex="-1" autocomplete="off"></label>';
      form.appendChild(hp);
    }

    var wrap = document.createElement('div');
    wrap.className = 'c5-captcha ' + (opts.fieldClass || '');
    wrap.innerHTML =
      '<div class="c5-captcha-head">'
      + '<label for="' + id + '">Security check:</label>'
      + '<span class="c5-captcha-img"><img id="' + id + 'q" alt="Security question: solve the sum shown in this image. Press the refresh button for a new one." width="140" height="40" hidden></span>'
      + '<button type="button" class="c5-captcha-refresh" aria-label="Get a different question" title="Get a different question">' + REFRESH_ICON + '</button>'
      + '</div>'
      + '<input type="text" id="' + id + '" name="captcha_answer" inputmode="numeric" autocomplete="off" '
      + 'maxlength="4" pattern="-?[0-9]{1,4}" required aria-describedby="' + id + 'q ' + id + 'm" placeholder="Your answer">'
      + '<input type="hidden" name="captcha_token" value="">'
      + '<p class="c5-captcha-msg" id="' + id + 'm" role="alert" aria-live="assertive"></p>';

    var anchor = opts.before || form.querySelector('[type="submit"]');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(wrap, anchor);
    else form.appendChild(wrap);

    var imgEl = wrap.querySelector('.c5-captcha-img img');
    var imgBox = wrap.querySelector('.c5-captcha-img');
    var input = wrap.querySelector('input[name="captcha_answer"]');
    var tokenEl = wrap.querySelector('input[name="captcha_token"]');
    var refreshBtn = wrap.querySelector('.c5-captcha-refresh');
    var msgEl = wrap.querySelector('.c5-captcha-msg');

    function message(text) {
      msgEl.textContent = text || '';
      wrap.classList.toggle('has-msg', Boolean(text));
    }

    function expired() {
      return !tokenEl.value || Date.now() >= expiresAt;
    }

    function refresh(keepMessage) {
      if (loading) return loading;
      refreshBtn.disabled = true;
      wrap.classList.add('is-loading');
      if (!keepMessage) message('');
      input.value = '';
      tokenEl.value = '';
      var url = ENDPOINT + '?form=' + encodeURIComponent(formName)
        + (lastToken ? '&prev=' + encodeURIComponent(lastToken) : '');
      loading = fetch(url, {
        headers: { 'Accept': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
      })
        .then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (d) {
            // Missing image = server running an older version: show the error state, not a broken <img>.
            if (!r.ok || !d.token || typeof d.image !== 'string' || d.image.indexOf('data:image/') !== 0) {
              throw new Error((d && d.message) || 'captcha-load-failed');
            }
            return d;
          });
        })
        .then(function (d) {
          tokenEl.value = d.token;
          lastToken = d.token;
          imgEl.src = d.image;
          imgEl.hidden = false;
          imgBox.classList.remove('is-error');
          // Treat it as expired 15 s early so a slow submit never races the server.
          expiresAt = Date.now() + Math.max(30, (d.expiresIn || 600) - 15) * 1000;
        })
        .catch(function () {
          imgEl.hidden = true;
          imgEl.removeAttribute('src');
          imgBox.classList.add('is-error');
          message('Could not load the security question. Please press the refresh button to try again.');
        })
        .then(function () {
          loading = null;
          refreshBtn.disabled = false;
          wrap.classList.remove('is-loading');
        });
      return loading;
    }

    refreshBtn.addEventListener('click', function () {
      refresh().then(function () { input.focus(); });
    });

    // No background polling: an expired challenge is replaced the next time
    // the visitor comes back to the tab or touches the form.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && tokenEl.value && expired()) refresh();
    });
    form.addEventListener('focusin', function (e) {
      if (e.target !== refreshBtn && tokenEl.value && expired()) {
        refresh(false);
      }
    });

    refresh();

    return {
      refresh: refresh,

      /** Call before sending. Returns false (and explains why) if not ready. */
      isReady: function () {
        if (loading) { message('Loading the security question, one moment…'); return false; }
        if (expired()) {
          refresh(true).then(function () {
            message('The security question expired, so here is a new one. Please answer it and submit again.');
            input.focus();
          });
          return false;
        }
        if (!/^-?\d{1,4}$/.test(input.value.trim())) {
          message('Please answer the security question (numbers only).');
          input.focus();
          return false;
        }
        message('');
        return true;
      },

      /** Interpret a server reply. Returns true if it was handled here. */
      handleResponse: function (status, data) {
        var code = data && data.code;
        if (code === 'captcha_invalid' || code === 'captcha_expired') {
          var text = data.message || 'Please answer the new security question.';
          refresh(true).then(function () { message(text); input.focus(); });
          return true;
        }
        if (status === 429 || code === 'too_many_failures' || code === 'rate_limited') {
          message((data && data.message) || 'Too many attempts. Please wait a few minutes and try again.');
          refresh(true);
          return true;
        }
        return false;
      },
    };
  }

  window.Core5AntiSpam = { attach: attach };
})();
