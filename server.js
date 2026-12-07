/**
 * Core5 website mail service (Node.js + Nodemailer + Gmail SMTP).
 *
 * - Serves the static website.
 * - Handles the Contact form (POST /send) and emails the lead to enquiry@core5.co.in.
 *   (The Careers form posts directly to FormSubmit and does not touch this server.)
 * - Every form endpoint is guarded by the shared anti-spam module (./anti-spam):
 *   signed math CAPTCHA, honeypot, timing, keyword/URL scoring, rate limits.
 *
 * SETUP:
 *   1. Put your Gmail account + App Password in mail-config.json
 *      (copy mail-config.sample.json if it's missing). Never commit mail-config.json.
 *   2. npm install
 *   3. npm start      ->  open http://localhost:3000
 */

const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const nodemailer = require('nodemailer');
const antiSpam = require('./anti-spam');

// Config comes from mail-config.json (local dev) and/or environment variables
// (production hosting). Env vars win, so you never upload the secret file.
const cfgPath = path.join(__dirname, 'mail-config.json');
let fileCfg = {};
if (fs.existsSync(cfgPath)) {
  try { fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); }
  catch (e) { console.error('Could not parse mail-config.json:', e.message); }
}

const cfg = {
  smtp_host: process.env.SMTP_HOST || fileCfg.smtp_host || 'smtp.gmail.com',
  smtp_port: parseInt(process.env.SMTP_PORT || fileCfg.smtp_port || 465, 10),
  smtp_secure: process.env.SMTP_SECURE !== undefined
    ? process.env.SMTP_SECURE === 'true'
    : (fileCfg.smtp_secure !== undefined ? fileCfg.smtp_secure : true),
  smtp_user: process.env.SMTP_USER || fileCfg.smtp_user,
  smtp_pass: process.env.SMTP_PASS || fileCfg.smtp_pass,
  from_name: process.env.FROM_NAME || fileCfg.from_name || 'Core5 Website',
  contact_to: process.env.CONTACT_TO || fileCfg.contact_to || process.env.SMTP_USER || fileCfg.smtp_user,
};

const hasSmtp = Boolean(cfg.smtp_user && cfg.smtp_pass);
// Without SMTP, submissions fail visibly (HTTP 503) instead of pretending to succeed.
// For local development only, MAIL_MOCK=true logs the email and reports success.
const mailMock = process.env.MAIL_MOCK === 'true';
if (!hasSmtp) {
  console.error('[Core5] SMTP credentials missing (set SMTP_USER/SMTP_PASS or mail-config.json).');
  console.error(mailMock
    ? '[Core5] MAIL_MOCK=true: contact form emails will only be printed here, not sent.'
    : '[Core5] Contact form submissions will FAIL with an error until SMTP is configured.');
}

const PORT = process.env.PORT || fileCfg.port || 3000;

let transporter = hasSmtp
  ? nodemailer.createTransport({
      host: cfg.smtp_host,
      port: cfg.smtp_port,
      secure: cfg.smtp_secure, // true for 465, false for 587
      auth: {
        user: cfg.smtp_user,
        pass: String(cfg.smtp_pass).replace(/\s+/g, ''), // app passwords are shown with spaces
      },
    })
  : null;

// Check the SMTP login once at startup so a bad password shows up in the logs immediately.
if (transporter && require.main === module) {
  transporter.verify()
    .then(() => console.log('[Core5] SMTP login OK: sending as %s to %s', cfg.smtp_user, cfg.contact_to))
    .catch((err) => console.error('[Core5] SMTP login FAILED (%s:%s as %s): %s',
      cfg.smtp_host, cfg.smtp_port, cfg.smtp_user, err && err.message));
}

const app = express();
// Only trust the configured proxy hops when reading the client IP (never raw X-Forwarded-For).
app.set('trust proxy', antiSpam.config.trustProxy);
app.disable('x-powered-by');
app.use(express.urlencoded({ extended: true, limit: '50kb', parameterLimit: 50 }));
app.use(express.json({ limit: '50kb' }));

if (antiSpam.config.logClientIp) {
  // Temporary aid for choosing TRUST_PROXY on a new host (see DEPLOY.md).
  app.use(['/send/captcha', '/api/captcha'], (req, res, next) => {
    console.log('[anti-spam] ip=%s ips=%j xff=%s remote=%s', req.ip, req.ips,
      req.headers['x-forwarded-for'] || '', req.socket.remoteAddress);
    next();
  });
}

// CAPTCHA challenge endpoint: GET /send/captcha?form=contact (alias /api/captcha)
app.use(antiSpam.routes);

// Allow the form to post even if the site is served from another origin
app.use('/send', (req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Accept');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// Single-line field: strip control characters (incl. CR/LF, which blocks header
// injection via name/subject) and cap the length.
function line(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}
// Multi-line field: keep newlines/tabs, drop other control characters.
function text(v, max) {
  return String(v == null ? '' : v).replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);
}
const EMAIL_RE = /^[^\s@"<>,;]+@[^\s@"<>,;]+\.[^\s@"<>,;]+$/;
const PHONE_RE = /^[0-9+()\-.\s]{6,25}$/;

function fieldRow(label, valueHtml) {
  return '<tr><td style="padding:0 34px 18px 34px;">'
    + '<div style="font:700 11px/1.4 Arial,Helvetica,sans-serif;letter-spacing:1.5px;text-transform:uppercase;color:#a5761c;margin-bottom:5px;">' + esc(label) + '</div>'
    + '<div style="font:400 16px/1.5 Arial,Helvetica,sans-serif;color:#0a1f4d;">' + valueHtml + '</div>'
    + '</td></tr>';
}

function buildContactEmail(d) {
  var msgHtml = esc(d.message).replace(/\n/g, '<br>') || '&mdash;';
  var telHref = d.phone ? d.phone.replace(/[^0-9+]/g, '') : '';
  var html =
    '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>'
    + '<body style="margin:0;padding:0;background:#eef1f8;">'
    + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef1f8;padding:26px 12px;font-family:Arial,Helvetica,sans-serif;">'
    + '<tr><td align="center">'
    + '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#ffffff;border:1px solid #e3e6f0;border-radius:14px;overflow:hidden;">'
    // header
    + '<tr><td style="background:#0a1f4d;padding:26px 34px 22px 34px;">'
    + '<div style="font:700 20px/1 Arial,Helvetica,sans-serif;color:#ffffff;letter-spacing:.3px;">Core5 <span style="color:#f0b020;">Systems &amp; Services</span></div>'
    + '<div style="height:3px;width:46px;background:#f0b020;margin-top:14px;border-radius:2px;font-size:0;line-height:0;">&nbsp;</div>'
    + '</td></tr>'
    // title
    + '<tr><td style="padding:26px 34px 2px 34px;">'
    + '<div style="font:700 11px/1 Arial,Helvetica,sans-serif;letter-spacing:2px;text-transform:uppercase;color:#a5761c;">New website enquiry</div>'
    + '<div style="font:700 23px/1.3 Arial,Helvetica,sans-serif;color:#0a1f4d;margin-top:7px;">You have a new lead</div>'
    + '<div style="font:400 14px/1.6 Arial,Helvetica,sans-serif;color:#5b6472;margin-top:6px;">Submitted through the contact form on core5.co.in.</div>'
    + '</td></tr>'
    + '<tr><td style="padding:22px 0 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>'
    + fieldRow('Full name', esc(d.name))
    + fieldRow('Email', '<a href="mailto:' + esc(d.email) + '" style="color:#0a1f4d;text-decoration:underline;">' + esc(d.email) + '</a>')
    + fieldRow('Phone', d.phone ? '<a href="tel:' + esc(telHref) + '" style="color:#0a1f4d;text-decoration:none;">' + esc(d.phone) + '</a>' : '&mdash;')
    + fieldRow('Service of interest', esc(d.service || '—'))
    // message
    + '<tr><td style="padding:0 34px 24px 34px;">'
    + '<div style="font:700 11px/1.4 Arial,Helvetica,sans-serif;letter-spacing:1.5px;text-transform:uppercase;color:#a5761c;margin-bottom:8px;">Message</div>'
    + '<div style="font:400 15px/1.65 Arial,Helvetica,sans-serif;color:#1f2733;background:#f5f7fc;border-left:3px solid #f0b020;border-radius:6px;padding:14px 16px;">' + msgHtml + '</div>'
    + '</td></tr>'
    // reply button
    + '<tr><td style="padding:2px 34px 30px 34px;">'
    + '<a href="mailto:' + esc(d.email) + '" style="display:inline-block;background:#0a1f4d;color:#ffffff;font:700 14px/1 Arial,Helvetica,sans-serif;text-decoration:none;padding:14px 26px;border-radius:8px;">Reply to ' + esc(d.name) + ' &rarr;</a>'
    + '</td></tr>'
    // footer
    + '<tr><td style="background:#f7f8fc;border-top:1px solid #eceff5;padding:16px 34px;">'
    + '<div style="font:400 12px/1.6 Arial,Helvetica,sans-serif;color:#8a93a3;">Sent ' + esc(d.ts) + ' &middot; Core5 Systems &amp; Services &middot; core5.co.in</div>'
    + '</td></tr>'
    + '</table></td></tr></table></body></html>';

  var text =
    'NEW WEBSITE ENQUIRY — CORE5\n'
    + '============================================\n\n'
    + 'Full name:           ' + d.name + '\n'
    + 'Email:               ' + d.email + '\n'
    + 'Phone:               ' + (d.phone || '—') + '\n'
    + 'Service of interest: ' + (d.service || '—') + '\n\n'
    + 'Message:\n' + d.message + '\n\n'
    + '--------------------------------------------\n'
    + 'Sent ' + d.ts + ' from core5.co.in';

  return { html: html, text: text };
}

// Contact form. antiSpam.protect() runs CAPTCHA, honeypot, timing, keyword/URL
// and rate-limit checks first; spam never reaches this handler.
const contactGuard = antiSpam.protect('contact', {
  extract: (b) => ({
    text: [b.Message, b['Service of Interest']].join('\n'),
    names: [b['Full Name']],
  }),
});

app.post('/send', contactGuard, async (req, res) => {
  const b = req.body || {};

  const name = line(b['Full Name'], 100);
  const email = line(b.email, 254);
  const phone = line(b.Phone, 25);
  const service = line(b['Service of Interest'], 100);
  const message = text(b.Message, 5000);

  if (!name || !email || !message) {
    return res.status(400).json({ success: false, message: 'Please fill in all required fields.' });
  }
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
  }
  if (phone && !PHONE_RE.test(phone)) {
    return res.status(400).json({ success: false, message: 'Please enter a valid phone number.' });
  }

  const mail = buildContactEmail({
    name: name,
    email: email,
    phone: phone,
    service: service,
    message: message,
    ts: new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }),
  });

  if (!transporter) {
    console.error('[Core5] Contact form submission NOT emailed (SMTP not configured):');
    console.log(mail.text);
    if (mailMock) return res.json({ success: true });
    return res.status(503).json({ success: false, message: 'Mail could not be sent.' });
  }

  try {
    const info = await transporter.sendMail({
      from: '"' + (cfg.from_name || 'Core5 Website') + '" <' + cfg.smtp_user + '>',
      to: cfg.contact_to,
      replyTo: { name: name, address: email },
      subject: 'New website enquiry — ' + name,
      text: mail.text,
      html: mail.html,
    });
    console.log('[Core5] Contact mail sent: to=%s accepted=%j rejected=%j id=%s response=%s',
      cfg.contact_to, info.accepted, info.rejected, info.messageId, info.response);
    res.json({ success: true });
  } catch (err) {
    console.error('[Core5] Contact mail FAILED: to=%s error=%s', cfg.contact_to, err && err.message);
    res.status(502).json({ success: false, message: 'Mail could not be sent.' });
  }
});


const uploadResume = multer({
storage: multer.memoryStorage(),
limits: { fileSize: 10 * 1024 * 1024 },
});

app.post('/send/apply', (req, res, next) => {
uploadResume.single('Resume')(req, res, (err) => {
if (err) {
  const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Resume is larger than 10 MB.' : 'Invalid resume upload.';
  return res.status(400).json({ success: false, message: msg });
}
next();
});
}, async (req, res) => {
const b = req.body || {};
const first = String(b['First Name'] || '').trim();
const last = String(b['Last Name'] || '').trim();
const email = String(b.email || '').trim();
const phone = String(b.Phone || '').trim();
const location = String(b['Preferred Location'] || '').trim();
const role = String(b.Role || b.role || 'Careers Application').trim();

if (!first || !email || !phone || !req.file) {
return res.status(400).json({ success: false, message: 'Please complete all required fields and attach a resume.' });
}

const careersTo = process.env.CAREERS_TO || cfg.careers_to || 'hr@core5.co.in';
const text = [
'Role: ' + role,
'Name: ' + [first, last].filter(Boolean).join(' '),
'Email: ' + email,
'Phone: ' + phone,
'Preferred Location: ' + location,
'Resume: ' + req.file.originalname + ' (' + req.file.size + ' bytes)',
].join('\n');

if (!transporter) {
console.error('[Core5] Career application NOT emailed (SMTP not configured):\n' + text);
if (mailMock) return res.json({ success: true });
return res.status(503).json({ success: false, message: 'Mail service is not configured.' });
}

try {
await transporter.sendMail({
  from: '"' + (cfg.from_name || 'Core5 Website') + '" <' + cfg.smtp_user + '>',
  to: careersTo,
  replyTo: { name: [first, last].filter(Boolean).join(' ') || email, address: email },
  subject: 'Job Application — ' + [first, last].filter(Boolean).join(' ') + ' (' + role + ')',
  text: text,
  attachments: [{ filename: req.file.originalname, content: req.file.buffer, contentType: req.file.mimetype }],
});
console.log('[Core5] Career application sent to %s from %s', careersTo, email);
return res.json({ success: true });
} catch (err) {
console.error('[Core5] Career mail FAILED to %s:', careersTo, err && err.message);
return res.status(502).json({ success: false, message: 'Could not send application right now.' });
}
});

// JSON errors for the form endpoints (malformed bodies, store errors).
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  let status = err.status || err.statusCode || 500;
  let message = status < 500 ? (err.expose === false ? 'Invalid request.' : err.message) : 'Something went wrong. Please try again.';
  if (err.type === 'entity.too.large') {
    message = 'Your message is too long.';
  }
  if (status >= 500) console.error('[Core5] Error:', err && (err.stack || err.message));
  res.status(status).json({ success: false, message: message });
});

// Never serve server-side code, config or secrets from the project folder
// (mail-config.json holds the SMTP password; anti-spam/ holds the spam rules).
const PRIVATE_PATH = /^\/(?:server\.js|app\.py|package(?:-lock)?\.json|mail-config[^/]*|render\.yaml|nginx\.conf|requirements\.txt|DEPLOY\.md|README[^/]*|anti-spam(?:\/|$)|test(?:\/|$)|scripts(?:\/|$)|node_modules(?:\/|$)|\.)/i;
app.use((req, res, next) => {
  let p = req.path;
  try { p = decodeURIComponent(p); } catch (e) { return res.sendStatus(400); }
  if (PRIVATE_PATH.test(p.replace(/\/{2,}/g, '/'))) return res.sendStatus(404);
  next();
});

// Serve the static website (so the form is same-origin)
app.use(express.static(__dirname, { dotfiles: 'ignore' }));

if (require.main === module) {
  app.listen(PORT, () => {
    console.log('Core5 site + mailer running on http://localhost:' + PORT);
  });
}

module.exports = { app, setTransporter: (t) => { transporter = t; }, getTransporter: () => transporter, cfg };
