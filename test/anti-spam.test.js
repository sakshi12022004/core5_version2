/**
 * End-to-end tests for the anti-spam module and both protected forms.
 * Run: npm test   (Node >= 18, no extra dependencies)
 *
 * The server runs in-process with a fake mail transport, so no real email is
 * sent. Requests come from 127.0.0.1 (a trusted proxy under the default
 * TRUST_PROXY=loopback), so each test sets its own X-Forwarded-For to get an
 * independent client IP / rate-limit bucket.
 */

process.env.CAPTCHA_SECRET = 'test-secret-0123456789-abcdefghijklmnopqrstuvwxyz';
process.env.ANTI_SPAM_MIN_FILL_MS = '300'; // shortened for test speed; default (2000) asserted separately
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const { app, setTransporter, cfg } = require('../server.js');
const antiSpam = require('../anti-spam');

const sent = [];
setTransporter({ sendMail: async (m) => { sent.push(m); return { messageId: 'test' }; } });

let base;
let server;
let ipSeq = 10;
const newIp = () => '203.0.113.' + (ipSeq++);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FILL = 350; // > ANTI_SPAM_MIN_FILL_MS

test.before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => server.close());

// The browser only gets an image, so tests take token + answer from the
// service directly (same code path the endpoint uses).
async function getCaptcha(form, ip, prev) {
  const c = antiSpam.captchaService.generate(form, prev);
  return { token: c.token, answer: c.answer, ip };
}

const legitContact = {
  'Full Name': 'Priya Sharma',
  email: 'priya@example.com',
  Phone: '+91 98765 43210',
  'Service of Interest': 'Cloud Strategy & Migration',
  Message: 'We want to migrate our ERP to the cloud. Can we set up a call next week?',
  form_type: 'contact',
  _honey: '',
};

async function postContact(fields, ip) {
  const r = await fetch(base + '/send', {
    method: 'POST',
    headers: { 'X-Forwarded-For': ip, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(fields),
  });
  return { status: r.status, data: await r.json() };
}

async function postApply(fields, file, ip) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append('Resume', new Blob([file.bytes], { type: file.type }), file.name);
  const r = await fetch(base + (file && file.path ? file.path : '/send/apply'), { method: 'POST', headers: { 'X-Forwarded-For': ip, Accept: 'application/json' }, body: fd });
  return { status: r.status, data: await r.json() };
}

const pdf = { bytes: Buffer.from('%PDF-1.4\n%test resume\n'), type: 'application/pdf', name: 'resume.pdf' };
const legitApply = {
  'First Name': 'Rahul', 'Last Name': 'Verma', email: 'rahul@example.com', Phone: '9876543210',
  'Preferred Location': 'Mumbai', Position: 'Business Development Executive', _honey: '',
};

async function submitContact(extra, ip, opts) {
  ip = ip || newIp();
  const c = await getCaptcha('contact', ip);
  if (!opts || !opts.fast) await wait(FILL);
  const before = sent.length;
  const res = await postContact(Object.assign({}, legitContact, { captcha_token: c.token, captcha_answer: String(c.answer) }, extra), ip);
  return Object.assign(res, { mailed: sent.length - before, captcha: c, ip });
}

// ---------------------------------------------------------------------------

test('default config matches the spec (2 s, 10 min, 6 failures / 15 min)', () => {
  const out = execFileSync(process.execPath, ['-e',
    'const c=require("./anti-spam/anti-spam.config");console.log(JSON.stringify([c.timing.minFillMs,c.captcha.ttlMs,c.failures.max,c.failures.windowMs]))'],
  { cwd: path.join(__dirname, '..'), env: Object.assign({}, process.env, { ANTI_SPAM_MIN_FILL_MS: '', CAPTCHA_SECRET: '' }) }).toString().trim();
  assert.deepEqual(JSON.parse(out), [2000, 600000, 6, 900000]);
});

test('TRUST_PROXY=true is refused (would trust spoofable X-Forwarded-For)', () => {
  assert.throws(() => execFileSync(process.execPath, ['-e', 'require("./anti-spam/anti-spam.config")'],
    { cwd: path.join(__dirname, '..'), stdio: 'pipe', env: Object.assign({}, process.env, { TRUST_PROXY: 'true' }) }));
});

test('challenge endpoint: unknown form rejected; response is an image, never the answer', async () => {
  const r = await fetch(base + '/api/captcha?form=nope', { headers: { 'X-Forwarded-For': newIp() } });
  assert.equal(r.status, 400);
  const r2 = await fetch(base + '/send/captcha?form=contact', { headers: { 'X-Forwarded-For': newIp() } });
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('cache-control'), 'no-store');
  const d = await r2.json();
  assert.deepEqual(Object.keys(d).sort(), ['expiresIn', 'image', 'token']);
  assert.equal(d.expiresIn, 600);
  assert.match(d.image, /^data:image\/svg\+xml;base64,/);
  const svg = Buffer.from(d.image.split(',')[1], 'base64').toString();
  assert.equal(/<text|What is/i.test(svg), false, 'question is drawn as paths, not readable text');
  const payload = JSON.parse(Buffer.from(d.token.split('.')[0], 'base64').toString());
  assert.equal('answer' in payload || 'a' in payload, false, 'answer must not be in the token');
  for (let i = 0; i < 200; i++) assert.ok(antiSpam.captchaService.generate('contact').answer >= 0, 'never negative');
  // Old path still works as an alias.
  const r3 = await fetch(base + '/api/captcha?form=careers', { headers: { 'X-Forwarded-For': newIp() } });
  assert.equal(r3.status, 200);
  assert.ok((await r3.json()).image);
});

test('careers: legacy /apply path still accepted (alias of /send/apply)', async () => {
  const ip = newIp();
  const c = await getCaptcha('careers', ip);
  await wait(FILL);
  const before = sent.length;
  const r = await postApply(Object.assign({}, legitApply, { captcha_token: c.token, captcha_answer: String(c.answer) }),
    Object.assign({}, pdf, { path: '/apply' }), ip);
  assert.deepEqual(r.data, { success: true });
  assert.equal(sent.length, before + 1);
});

test('1 + 11. correct CAPTCHA, valid contact form -> email delivered with correct details', async () => {
  const r = await submitContact({ 'Full Name': 'Priya "Q" <Sharma>' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { success: true });
  assert.equal(r.mailed, 1);
  const m = sent[sent.length - 1];
  assert.equal(m.to, cfg.contact_to);
  assert.deepEqual(m.replyTo, { name: 'Priya "Q" <Sharma>', address: 'priya@example.com' });
  assert.match(m.html, /Priya &quot;Q&quot; &lt;Sharma&gt;/, 'name is HTML-escaped');
  assert.match(m.text, /migrate our ERP/);
  assert.equal(/captcha|_honey/i.test(m.text), false, 'anti-spam fields are not mailed');
});

test('2. incorrect CAPTCHA -> 400 captcha_invalid, no email', async () => {
  const r = await submitContact({ captcha_answer: '999' });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'captcha_invalid');
  assert.equal(r.mailed, 0);
});

test('missing / tampered / wrong-form tokens are rejected', async () => {
  const ip = newIp();
  let r = await postContact(Object.assign({}, legitContact, { captcha_answer: '3' }), ip);
  assert.equal(r.data.code, 'captcha_invalid');

  const c = await getCaptcha('contact', ip);
  const [body, sig] = c.token.split('.');
  const p = JSON.parse(Buffer.from(body, 'base64').toString());
  p.exp += 3600 * 1000; // try to extend validity
  const forged = Buffer.from(JSON.stringify(p)).toString('base64url') + '.' + sig;
  r = await postContact(Object.assign({}, legitContact, { captcha_token: forged, captcha_answer: String(c.answer) }), ip);
  assert.equal(r.data.code, 'captcha_invalid');

  const careersTok = await getCaptcha('careers', ip);
  await wait(FILL);
  r = await postContact(Object.assign({}, legitContact, { captcha_token: careersTok.token, captcha_answer: String(careersTok.answer) }), ip);
  assert.equal(r.data.code, 'captcha_invalid');
});

test('3. expired CAPTCHA (after 10 min) -> 400 captcha_expired, does not count as a failure', async () => {
  const ip = newIp();
  const c = await getCaptcha('contact', ip);
  const realNow = Date.now;
  Date.now = () => realNow() + 10 * 60 * 1000 + 1000;
  try {
    const before = sent.length;
    const r = await postContact(Object.assign({}, legitContact, { captcha_token: c.token, captcha_answer: String(c.answer) }), ip);
    assert.equal(r.status, 400);
    assert.equal(r.data.code, 'captcha_expired');
    assert.equal(sent.length, before);
  } finally { Date.now = realNow; }
  assert.equal(await antiSpam.store.get('capfail:' + ip), 0);
});

test('4. reused CAPTCHA token (replay) -> rejected, only one email', async () => {
  const r1 = await submitContact({});
  assert.equal(r1.mailed, 1);
  const before = sent.length;
  const r2 = await postContact(Object.assign({}, legitContact, { captcha_token: r1.captcha.token, captcha_answer: String(r1.captcha.answer) }), r1.ip);
  assert.equal(r2.status, 400);
  assert.equal(r2.data.code, 'captcha_invalid');
  assert.equal(sent.length, before);
});

test('a wrong answer burns the challenge (no guessing the same question twice)', async () => {
  const ip = newIp();
  const c = await getCaptcha('contact', ip);
  await wait(FILL);
  await postContact(Object.assign({}, legitContact, { captcha_token: c.token, captcha_answer: String(c.answer + 1) }), ip);
  const r = await postContact(Object.assign({}, legitContact, { captcha_token: c.token, captcha_answer: String(c.answer) }), ip);
  assert.equal(r.data.code, 'captcha_invalid');
});

test('5. honeypot filled -> generic success, no email', async () => {
  const r = await submitContact({ _honey: 'http://spam.example' });
  assert.deepEqual([r.status, r.data], [200, { success: true }]);
  assert.equal(r.mailed, 0);
});

test('6. submitted faster than the minimum fill time -> generic success, no email', async () => {
  const r = await submitContact({}, null, { fast: true });
  assert.deepEqual([r.status, r.data], [200, { success: true }]);
  assert.equal(r.mailed, 0);
});

test('7. multiple promotional URLs -> silent reject; a couple of links still delivered', async () => {
  const spam = await submitContact({ Message: 'Great deals http://a.xyz http://b.top www.c.ru d-shop.online https://e.biz' });
  assert.deepEqual(spam.data, { success: true });
  assert.equal(spam.mailed, 0);

  const ok = await submitContact({ Message: 'Our current site is https://acme.com and the staging one is https://staging.acme.com, please review.' });
  assert.equal(ok.mailed, 1);
});

test('8. spam keywords -> silent reject; one keyword alone is not enough', async () => {
  const spam = await submitContact({ Message: 'We offer SEO services and high quality backlinks for your website.' });
  assert.deepEqual(spam.data, { success: true });
  assert.equal(spam.mailed, 0);

  const ok = await submitContact({ Message: 'Do you build crypto exchange platforms? We need a vendor.' });
  assert.equal(ok.mailed, 1, 'a single weak signal must not drop a genuine lead');
});

test('regression: quick answer to a replacement question (after a wrong answer) is NOT treated as spam', async () => {
  const ip = newIp();
  const c1 = await getCaptcha('contact', ip);
  await wait(FILL);
  const wrong = await postContact(Object.assign({}, legitContact, { captcha_token: c1.token, captcha_answer: String(c1.answer + 1) }), ip);
  assert.equal(wrong.data.code, 'captcha_invalid');
  // Widget fetches the replacement with ?prev=<old token>; the visitor answers it instantly.
  const d = await getCaptcha('contact', ip, c1.token);
  const before = sent.length;
  const res = await postContact(Object.assign({}, legitContact, { captcha_token: d.token, captcha_answer: String(d.answer) }), ip);
  assert.deepEqual(res.data, { success: true });
  assert.equal(sent.length, before + 1, 'lead delivered');

  // A forged / foreign-form prev token does not carry its start time over.
  const other = await getCaptcha('careers', ip);
  const r2 = await fetch(base + '/api/captcha?form=contact&prev=' + encodeURIComponent(other.token), { headers: { 'X-Forwarded-For': ip } });
  const d2 = await r2.json();
  const p2 = JSON.parse(Buffer.from(d2.token.split('.')[0], 'base64').toString());
  assert.equal(p2.t0, p2.iat);
});

test('links in the name field -> silent reject', async () => {
  const r = await submitContact({ 'Full Name': 'Buy now www.cheap-pills.biz' });
  assert.equal(r.mailed, 0);
});

test('9. six failed CAPTCHAs lock the IP for 15 min; success resets the counter', async () => {
  const ip = newIp();
  const fail = async () => {
    const c = await getCaptcha('contact', ip);
    return postContact(Object.assign({}, legitContact, { captcha_token: c.token, captcha_answer: String(c.answer + 1) }), ip);
  };
  for (let i = 1; i <= 5; i++) assert.equal((await fail()).status, 400, 'attempt ' + i);
  const sixth = await fail();
  assert.equal(sixth.status, 429);
  assert.equal(sixth.data.code, 'too_many_failures');

  // Even a correct answer is refused while locked out.
  const locked = await submitContact({}, ip);
  assert.equal(locked.status, 429);
  assert.equal(locked.mailed, 0);

  // Lockout is per IP: other visitors are unaffected.
  assert.equal((await submitContact({})).status, 200);

  // Reset-on-success: 5 failures, then a success, then 5 more failures are still allowed.
  const ip2 = newIp();
  const fail2 = async () => {
    const c = await getCaptcha('contact', ip2);
    return postContact(Object.assign({}, legitContact, { captcha_token: c.token, captcha_answer: '9999' }), ip2);
  };
  for (let i = 0; i < 5; i++) await fail2();
  assert.equal((await submitContact({}, ip2)).status, 200);
  assert.equal(await antiSpam.store.get('capfail:' + ip2), 0);
  assert.equal((await fail2()).status, 400);
});

test('10. repeated submissions from one IP are rate limited (contact: 5 accepted / hour)', async () => {
  const ip = newIp();
  for (let i = 0; i < 5; i++) assert.equal((await submitContact({}, ip)).status, 200, 'submission ' + (i + 1));
  const r = await submitContact({}, ip);
  assert.equal(r.status, 429);
  assert.equal(r.data.code, 'rate_limited');
  assert.equal(r.mailed, 0);
});

test('burst protection: too many raw POSTs from one IP -> 429', async () => {
  const ip = newIp();
  let last;
  for (let i = 0; i < 21; i++) last = await postContact(legitContact, ip);
  assert.equal(last.status, 429);
});

test('server-side validation still applies after the CAPTCHA', async () => {
  const r = await submitContact({ email: 'not-an-email' });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /valid email/);
  assert.equal(r.mailed, 0);
});

test('12. careers / Business Development Executive application -> email to HR with resume', async () => {
  const ip = newIp();
  const c = await getCaptcha('careers', ip);
  await wait(FILL);
  const before = sent.length;
  const r = await postApply(Object.assign({}, legitApply, { captcha_token: c.token, captcha_answer: String(c.answer) }), pdf, ip);
  assert.deepEqual([r.status, r.data], [200, { success: true }]);
  assert.equal(sent.length, before + 1);
  const m = sent[sent.length - 1];
  assert.equal(m.to, 'hr@core5.co.in');
  assert.equal(m.subject, 'New job application — Business Development Executive');
  assert.deepEqual(m.replyTo, { name: 'Rahul Verma', address: 'rahul@example.com' });
  assert.equal(m.attachments.length, 1);
  assert.equal(m.attachments[0].filename, 'Resume-Rahul-Verma.pdf');
  assert.ok(m.attachments[0].content.equals(pdf.bytes));
});

test('careers: CAPTCHA required, honeypot silent, bad files rejected', async () => {
  // no captcha
  let r = await postApply(legitApply, pdf, newIp());
  assert.equal(r.data.code, 'captcha_invalid');

  const go = async (fields, file) => {
    const ip = newIp();
    const c = await getCaptcha('careers', ip);
    await wait(FILL);
    const before = sent.length;
    const res = await postApply(Object.assign({}, legitApply, { captcha_token: c.token, captcha_answer: String(c.answer) }, fields), file, ip);
    return Object.assign(res, { mailed: sent.length - before });
  };

  r = await go({ _honey: 'x' }, pdf);
  assert.deepEqual([r.data, r.mailed], [{ success: true }, 0]);

  r = await go({}, { bytes: Buffer.from('MZ\x90\x00 not a pdf'), type: 'application/pdf', name: 'resume.pdf' });
  assert.equal(r.status, 400);
  assert.equal(r.mailed, 0);

  r = await go({}, { bytes: Buffer.from('#!/bin/sh'), type: 'application/x-sh', name: 'resume.sh' });
  assert.equal(r.status, 400);

  r = await go({}, { bytes: Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(10 * 1024 * 1024 + 10)]), type: 'application/pdf', name: 'big.pdf' });
  assert.equal(r.status, 400);
  assert.match(r.data.message, /10 MB/);

  r = await go({ 'Preferred Location': 'Mars' }, pdf);
  assert.equal(r.status, 400);

  r = await go({}, null);
  assert.equal(r.status, 400);
  assert.match(r.data.message, /resume/i);
});

test('MemoryStore: counters expire and setOnce is single-use', async () => {
  const { MemoryStore } = require('../anti-spam/store');
  const s = new MemoryStore();
  assert.equal(await s.incr('k', 50), 1);
  assert.equal(await s.incr('k', 50), 2);
  assert.equal(await s.setOnce('u', 50), true);
  assert.equal(await s.setOnce('u', 50), false);
  await wait(70);
  assert.equal(await s.get('k'), 0);
  assert.equal(await s.setOnce('u', 50), true);
  clearInterval(s.timer);
});

test('private server files are not served', async () => {
  for (const p of ['/server.js', '/anti-spam/anti-spam.config.js', '/package.json', '/mail-config.json', '/test/anti-spam.test.js']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
  assert.equal((await fetch(base + '/contact.html')).status, 200);
  assert.equal((await fetch(base + '/js/anti-spam.js')).status, 200);
});
