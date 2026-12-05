# Deploying the Core5 website + contact-form mailer

The site is a Node.js app (`server.js`) that:
- serves all the static pages, and
- handles the **Contact** form at `POST /send`, emailing leads to **enquiry@core5.co.in** via Gmail SMTP,
- serves CAPTCHA challenges at `GET /send/captcha?form=contact` (alias `/api/captcha`).

The **Careers** application form posts directly to FormSubmit.co (hr@core5.co.in) and does not use
this server or the CAPTCHA.

All of the app's form traffic lives under `/send`, so a reverse proxy only needs to forward `/send`
(prefix) to Node.

The Contact form is protected by the shared anti-spam module in `anti-spam/` (signed math CAPTCHA,
honeypot, minimum fill time, keyword/URL scoring, CAPTCHA-failure lockout and per-IP rate limits).

The app password is **never** committed — it's read from **environment variables** on the host
(`mail-config.json` is only for local testing and is gitignored).

---

## Recommended host: Render (free tier)

### 1. Put the code on GitHub
Push this project to a GitHub repo you can connect (code only — `mail-config.json` and
`node_modules` are gitignored and will not be uploaded).

### 2. Create the web service on Render
1. Sign up at https://render.com and click **New → Web Service**.
2. Connect your GitHub repo.
3. Settings (Render auto-detects most from `render.yaml`):
   - **Runtime:** Node
   - **Build command:** `npm install`
   - **Start command:** `node server.js`
   - **Plan:** Free (or a paid plan for always-on — see note below)

### 3. Add the secret environment variables
In the service's **Environment** tab, add:

| Key         | Value                                   |
|-------------|-----------------------------------------|
| `SMTP_USER` | `enquiry@core5.co.in` (the sending account) |
| `SMTP_PASS` | your 16-char Google App Password         |
| `CONTACT_TO`| `enquiry@core5.co.in`                    |
| `SMTP_PORT` | `465`                                    |
| `SMTP_SECURE` | `true`                                 |
| `CAPTCHA_SECRET` | random string, 32+ chars (render.yaml generates one) |
| `TRUST_PROXY` | `1` (number of proxy hops in front of the app, see below) |
| `NODE_ENV` | `production`                              |

Generate a secret yourself with: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.
Keep it stable: changing it invalidates CAPTCHA questions that are open in visitors' browsers (they
just get a new question).

(If port 465 is blocked on the host, use `SMTP_PORT=587` and `SMTP_SECURE=false`.)

### 4. Deploy
Click **Create Web Service**. Render runs `npm install` then `node server.js` and gives you
a URL like `https://core5-website.onrender.com`. Open `/contact.html` there and test — the
lead email should arrive at enquiry@core5.co.in.

### 5. Point your domain
In Render → **Settings → Custom Domains**, add `www.core5.co.in` (or your domain) and update
the DNS records Render shows at your domain registrar.

---

## Anti-spam configuration

| Variable | Default | Meaning |
|---|---|---|
| `CAPTCHA_SECRET` | random per process (warning logged) | HMAC-SHA256 key for CAPTCHA tokens. **Required in production.** |
| `TRUST_PROXY` | `loopback` | Which proxies may set `X-Forwarded-For`. `loopback` = nginx on the same box. On Render use the hop count (`1`). `true` is refused because it would let visitors fake their IP. |
| `REDIS_URL` | unset (in-memory store) | Shared store for rate limits and used-CAPTCHA records. Needed only if you run **more than one** app instance. Also run `npm install redis`. |
| `ANTI_SPAM_LOG_IP` | `false` | Set `true` temporarily to log `req.ip` / `X-Forwarded-For` for each CAPTCHA request. Use it to check `TRUST_PROXY`. |
| `CAPTCHA_TTL_MIN` | `10` | Minutes a question stays valid. |
| `CAPTCHA_MAX_FAILURES` / `CAPTCHA_FAILURE_WINDOW_MIN` | `6` / `15` | Failed answers per IP before a temporary lockout. |
| `ANTI_SPAM_MIN_FILL_MS` | `2000` | Submissions faster than this, measured from when the form loaded, are treated as bots. |
| `CONTACT_ACCEPTED_MAX` | `5` per hour | Contact submissions per IP that passed the CAPTCHA. |
| `CONTACT_ATTEMPTS_MAX` | `20` per 15 min | All contact POSTs per IP (burst protection). |

Spam keywords, URL thresholds and scoring weights are in `anti-spam/anti-spam.config.js`.

**Verifying `TRUST_PROXY` after deploying:** set `ANTI_SPAM_LOG_IP=true`, open the contact page from your
phone (mobile data) and from your office network, and check the logs. Each line should show **your**
public IP as `ip=`. If every request shows the same internal or proxy address, raise `TRUST_PROXY` by
one. If `ip=` shows a value you can change by sending your own `X-Forwarded-For` header, lower it.
Then turn the flag off. A wrong value doesn't break the forms. But if it's too low, all visitors share
one rate-limit bucket. If it's too high, a bot can dodge the per-IP limits.

**Logs:** every blocked or throttled submission is logged as one JSON line, prefixed `[anti-spam]`
(`spam_blocked`, `captcha_failed`, `locked_out`, `rate_limited`, `suspicious_allowed`) with its
reasons. The visitor only ever sees a generic "success" for spam.

**Tests:** `npm test` runs the anti-spam and form test suite (no network, no real email).

---

## Contact emails not arriving?

On the server, in the site folder, with the same environment the site runs with:
```
npm run mail-test
```
It shows which SMTP account and recipient are in use, logs in and sends one test email, then tells you
what's wrong: SMTP not configured, wrong or non-App password, port blocked by the host, and so on.

While the site runs, every contact submission writes one line to the Node log (`pm2 logs`, or
wherever you start `node server.js`):
- `[Core5] Contact mail sent: to=... accepted=[...]`: Gmail accepted it. Check the Inbox, Spam, and
  **Sent / All Mail**. Gmail often files mail sent from an account to itself only under Sent.
- `[Core5] Contact mail FAILED: ...`: the reason is on the line; the visitor saw an error.
- `[anti-spam] {"event":"spam_blocked",...}`: classified as spam, so no email by design; the reasons are listed.
- At startup: `[Core5] SMTP login OK` or `[Core5] SMTP login FAILED: ...`.

If SMTP isn't configured, the form now shows the visitor an error instead of a fake "sent".
For local development without SMTP, start with `MAIL_MOCK=true` to only print emails to the console.

---

## Notes
- **Free tier sleeps** after ~15 min of no traffic and cold-starts on the next request
  (first hit can take ~30–50s). For truly always-on, use a paid Render plan or a host like
  Railway / a small VPS.
- Other Node hosts (Railway, Fly.io, a VPS with PM2) work the same way: run `npm install`,
  set the same environment variables, and run `node server.js`.
- **Security:** the Google App Password used during setup was shared in chat — revoke it at
  https://myaccount.google.com/apppasswords and generate a fresh one, then update `SMTP_PASS`
  in the host's environment variables.

---

## Local testing (optional)
```
npm install
node server.js
```
Then open http://localhost:3000/contact.html — uses `mail-config.json` for credentials.
The contact form only works when the site is served by `server.js` (it needs `/send` and `/send/captcha`).
Opening the HTML files directly, or serving them with `app.py`, shows the form, but the security question can't load.
