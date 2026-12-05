/**
 * Mail diagnostics: run ON THE SERVER, in the site folder, with the same
 * environment the website uses:
 *
 *   npm run mail-test
 *
 * Uses the exact SMTP settings server.js uses (env vars / mail-config.json),
 * logs in, sends one test email to the contact-form address and prints the
 * mail server's reply. Never prints the password.
 */

process.env.CAPTCHA_SECRET = process.env.CAPTCHA_SECRET || require('crypto').randomBytes(32).toString('hex');

const { cfg, getTransporter } = require('../server.js');

function mask(s) {
  if (!s) return '(not set)';
  const str = String(s).replace(/\s+/g, '');
  return '(set, ' + str.length + ' characters)';
}

(async () => {
  console.log('\n== Core5 mail test ==');
  console.log('SMTP host     :', cfg.smtp_host + ':' + cfg.smtp_port, cfg.smtp_secure ? '(SSL)' : '(STARTTLS)');
  console.log('SMTP user     :', cfg.smtp_user || '(not set)');
  console.log('SMTP password :', mask(cfg.smtp_pass));
  console.log('Send to       :', cfg.contact_to || '(not set)');
  console.log('From name     :', cfg.from_name);

  const t = getTransporter();
  if (!t) {
    console.log('\nRESULT: SMTP is NOT configured on this server, so no email can be sent.');
    console.log('Fix: set SMTP_USER and SMTP_PASS (and CONTACT_TO) in the environment the website runs with,');
    console.log('     or create mail-config.json in this folder (copy mail-config.sample.json), then restart the site.');
    process.exit(1);
  }

  try {
    await t.verify();
    console.log('\nStep 1 OK: logged in to the mail server.');
  } catch (err) {
    console.log('\nRESULT: SMTP login FAILED:', err.message);
    if (/535|Username and Password not accepted|Invalid login|BadCredentials/i.test(err.message)) {
      console.log('Fix: the password is wrong or not a Google App Password. Create a new App Password at');
      console.log('     https://myaccount.google.com/apppasswords (2-Step Verification must be on) and set SMTP_PASS.');
    } else if (/ETIMEDOUT|ECONNREFUSED|ENOTFOUND|ESOCKET|Greeting never received/i.test(err.message)) {
      console.log('Fix: this server cannot reach ' + cfg.smtp_host + ':' + cfg.smtp_port + '. The hosting provider may block it.');
      console.log('     Try SMTP_PORT=587 with SMTP_SECURE=false, or ask the provider to open outbound SMTP.');
    }
    process.exit(1);
  }

  try {
    const info = await t.sendMail({
      from: '"' + (cfg.from_name || 'Core5 Website') + '" <' + cfg.smtp_user + '>',
      to: cfg.contact_to,
      subject: 'Core5 website mail test — ' + new Date().toLocaleString('en-IN'),
      text: 'This is a test email from the Core5 website server (npm run mail-test).\n'
        + 'If you can read this, contact-form emails can be delivered to this address.',
    });
    console.log('Step 2 OK: mail server accepted the email.');
    console.log('  accepted :', JSON.stringify(info.accepted));
    console.log('  rejected :', JSON.stringify(info.rejected));
    console.log('  response :', info.response);
    console.log('\nRESULT: sent. Check the inbox of ' + cfg.contact_to + ' (also the Spam folder).');
    if (String(cfg.smtp_user).toLowerCase() === String(cfg.contact_to).toLowerCase()) {
      console.log('NOTE: you are sending FROM and TO the same Gmail account (' + cfg.contact_to + ').');
      console.log('      Gmail often puts such emails only in "Sent", not the Inbox. Look under Sent / All Mail,');
      console.log('      or set CONTACT_TO to a different address.');
    }
    process.exit(0);
  } catch (err) {
    console.log('\nRESULT: login worked but sending FAILED:', err.message);
    process.exit(1);
  }
})();
