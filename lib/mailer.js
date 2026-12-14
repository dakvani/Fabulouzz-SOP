'use strict';
/* Outgoing email for every company: help desk tickets, follow-ups, quotations and invoices.

   Every company sends through ITS OWN mail server, set in its Settings → Email (stored in its own database):
     mail_server  ''        not set up: nothing is sent, messages are only logged
                  resend    mail_resend_key + mail_from
                  smtp      mail_smtp_host, mail_smtp_port (465 = TLS, 587 = STARTTLS), mail_smtp_user, mail_smtp_pass, mail_from
                  platform  the SOP provider's own server from the environment (.env / Vercel):
                            SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM  or  RESEND_API_KEY, MAIL_FROM
   Only the home company (the SOP provider) uses the platform server by default; any other company
   gets it only if a platform administrator chooses it for them. A subscriber's mail never leaves as the provider.
   Not set up → every message is still written to the company's Email log (Company → Email log), so nothing is lost.

   Sending never breaks the action that caused it: errors are logged, not thrown. */
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');
const { uid } = require('./store/repo');

const env = (k) => String(process.env[k] || '').trim();
const now = () => new Date().toISOString();
const ADDR = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

const HOME_SLUG = 'fabulouzz-technologies';
const SECRET_KEYS = ['mail_resend_key', 'mail_smtp_pass'];

/* the provider's own server, from the environment */
function platformConfig() {
  if (env('SMTP_HOST')) return { via: 'smtp', from: env('MAIL_FROM') || env('SMTP_USER'), host: env('SMTP_HOST'), port: Number(env('SMTP_PORT')) || 587,
    user: env('SMTP_USER'), pass: env('SMTP_PASS'), platform: true };
  if (env('RESEND_API_KEY')) return { via: 'resend', from: env('MAIL_FROM'), key: env('RESEND_API_KEY'), platform: true };
  return null;
}
const configured = platformConfig;
const isHome = (company) => !!company && company.slug === HOME_SLUG;
/* which server a company uses: its own setting; unset means "platform" for the home company only */
const mode = (S, company) => {
  const m = String((S && S.mail_server) || '').trim();
  return m || (isHome(company) ? 'platform' : '');
};
/* the company's mail server, or { error } saying why nothing can be sent */
function forCompany(S, company) {
  S = S || {};
  const m = mode(S, company), s = (k) => String(S[k] || '').trim();
  if (m === 'platform') return platformConfig() || { error: 'The platform mail server is not set up on this server.' };
  if (m === 'resend') {
    if (!s('mail_resend_key')) return { error: 'Add the Resend API key in Settings → Email.' };
    return { via: 'resend', key: s('mail_resend_key'), from: s('mail_from') };
  }
  if (m === 'smtp') {
    if (!s('mail_smtp_host')) return { error: 'Add the SMTP server in Settings → Email.' };
    return { via: 'smtp', host: s('mail_smtp_host'), port: Number(s('mail_smtp_port')) || 587, user: s('mail_smtp_user'), pass: s('mail_smtp_pass'),
      from: s('mail_from') || s('mail_smtp_user') };
  }
  return { error: 'This company has no mail server set up (Settings → Email). Emails are only logged.' };
}
const mask = (v) => v ? '••••' + String(v).slice(-4) : '';
const isMasked = (v) => String(v || '').startsWith('••••');
const bareAddr = (s) => { const m = /<([^>]+)>/.exec(String(s || '')); return (m ? m[1] : String(s || '')).trim(); };
const cleanList = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,;]/)).map(s => String(s).trim()).filter(s => ADDR.test(bareAddr(s)));

/* ---------- SMTP: a small client (AUTH LOGIN over TLS or STARTTLS) ---------- */
function smtpSend(cfg, { from, to, raw }) {
  const { host, port, user, pass } = cfg;
  return new Promise((resolve, reject) => {
    let sock = port === 465 ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let buf = '', step = 0, done = false;
    const rcpts = to.slice();
    const timer = setTimeout(() => fail(new Error('SMTP timed out')), 20000);
    const fail = (e) => { if (done) return; done = true; clearTimeout(timer); try { sock.destroy(); } catch (x) {} reject(e); };
    const ok = () => { if (done) return; done = true; clearTimeout(timer); try { sock.end(); } catch (x) {} resolve(); };
    const w = (s) => sock.write(s + '\r\n');
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      // wait for the last line of a (possibly multi-line) reply: "250 ..." not "250-..."
      const lines = buf.split('\r\n'); if (lines[lines.length - 1] !== '') return;
      const last = lines.filter(Boolean).pop() || '';
      if (/^\d{3}-/.test(last)) return;
      buf = '';
      const code = Number(last.slice(0, 3));
      handle(code, last);
    };
    const hello = () => w('EHLO sop.fabulouzz');
    const handle = (code, line) => {
      try {
        if (code >= 400) return fail(new Error('SMTP ' + line));
        switch (step) {
          case 0: step = 1; return hello();
          case 1:
            if (port !== 465 && !sock.encrypted) { step = 2; return w('STARTTLS'); }
            step = 3; return user ? w('AUTH LOGIN') : (step = 6, w('MAIL FROM:<' + bareAddr(from) + '>'));
          case 2: {
            sock.removeListener('data', onData);
            sock = tls.connect({ socket: sock, servername: host }, () => { step = 1; hello(); });
            sock.on('data', onData); sock.on('error', fail);
            return;
          }
          case 3: step = 4; return w(Buffer.from(user).toString('base64'));
          case 4: step = 5; return w(Buffer.from(pass).toString('base64'));
          case 5: step = 6; return w('MAIL FROM:<' + bareAddr(from) + '>');
          case 6: case 7:
            if (rcpts.length) { step = 7; return w('RCPT TO:<' + bareAddr(rcpts.shift()) + '>'); }
            step = 8; return w('DATA');
          case 8: step = 9; return w(raw.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..') + '\r\n.');
          case 9: step = 10; w('QUIT'); return ok();
          default: return ok();
        }
      } catch (e) { fail(e); }
    };
    sock.on('data', onData);
    sock.on('error', fail);
  });
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
const hdr = (s) => /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=';
const fromHdr = (f) => { const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(f); return m && m[1] ? hdr(m[1].replace(/"/g, '')) + ' <' + m[2] + '>' : f; };
function mime({ from, to, cc, replyTo, subject, html, text }) {
  const bnd = 'sop' + crypto.randomBytes(8).toString('hex');
  const head = ['From: ' + fromHdr(from), 'To: ' + to.join(', ')];
  if (cc.length) head.push('Cc: ' + cc.join(', '));
  if (replyTo) head.push('Reply-To: ' + replyTo);
  head.push('Subject: ' + hdr(subject), 'Date: ' + new Date().toUTCString(), 'Message-ID: <' + uid() + '@sop.fabulouzz>', 'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="' + bnd + '"');
  return head.concat(['',
    '--' + bnd, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(text),
    '--' + bnd, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(html),
    '--' + bnd + '--', '']).join('\r\n');
}

async function resendSend(cfg, { from, to, cc, replyTo, subject, html, text }) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { authorization: 'Bearer ' + cfg.key, 'content-type': 'application/json' },
    body: JSON.stringify({ from, to, cc: cc.length ? cc : undefined, reply_to: replyTo || undefined, subject, html, text }),
  });
  if (!r.ok) throw new Error('Resend ' + r.status + ': ' + (await r.text()).slice(0, 300));
}

/* send one message through the company's server (cfg from forCompany) and log it in its mail_outbox. Never throws. */
async function send(db, m, cfg) {
  const to = cleanList(m.to), cc = cleanList(m.cc).filter(x => !to.includes(x));
  const row = { id: uid(), to_addr: to.join(', '), cc_addr: cc.join(', '), subject: String(m.subject || '').slice(0, 300),
    body: String(m.html || '').slice(0, 200000), kind: m.kind || 'other', link_entity: m.entity || null, link_id: m.id || null,
    status: 'queued', error: null, sent_at: null, created_by: m.by || 'system', created_at: now(), updated_at: now() };
  if (!to.length) { row.status = 'failed'; row.error = 'No valid recipient address'; }
  if (!cfg) cfg = { error: 'This company has no mail server set up (Settings → Email). Emails are only logged.' };
  if (row.status === 'queued' && cfg.error) { row.status = 'not_configured'; row.error = cfg.error; }
  if (row.status === 'queued' && !ADDR.test(bareAddr(cfg.from))) { row.status = 'not_configured'; row.error = 'Set the sender address in Settings → Email.'; }
  if (row.status === 'queued') {
    const from = m.fromName ? m.fromName.replace(/[<>"]/g, '') + ' <' + bareAddr(cfg.from) + '>' : cfg.from;
    const text = m.text || String(m.html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, '\n\n').trim();
    try {
      if (cfg.via === 'smtp') await smtpSend(cfg, { from, to: to.concat(cc), raw: mime({ from, to, cc, replyTo: m.replyTo, subject: row.subject, html: m.html, text }) });
      else await resendSend(cfg, { from, to, cc, replyTo: m.replyTo, subject: row.subject, html: m.html, text });
      row.status = 'sent'; row.sent_at = now();
    } catch (e) { row.status = 'failed'; row.error = String(e.message || e).slice(0, 500); }
  }
  try { await db.insert('mail_outbox', row); } catch (e) { /* the log must never break the action */ }
  if (row.status !== 'sent') console.warn('[mail] ' + row.status + ' · ' + row.subject + ' → ' + row.to_addr + (row.error ? ' · ' + row.error : ''));
  return row;
}

/* a clean branded message body: the company's colour band, the text, a button, the contact line */
function layout(S, o) {
  const acc = /^#[0-9a-f]{6}$/i.test(S.doc_accent_color || '') ? S.doc_accent_color : '#27BB36';
  const e = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const rows = (o.rows || []).filter(r => r[1]).map(r => `<tr><td style="padding:6px 0;color:#64748B;width:150px;vertical-align:top">${e(r[0])}</td><td style="padding:6px 0;color:#0F172A;font-weight:600">${e(r[1])}</td></tr>`).join('');
  return `<!doctype html><html><body style="margin:0;background:#F1F5F9;font-family:'Segoe UI',Arial,sans-serif;color:#0F172A">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F1F5F9;padding:24px 0"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:10px;overflow:hidden;border:1px solid #E2E8F0">
<tr><td style="background:${acc};height:5px;font-size:0">&nbsp;</td></tr>
<tr><td style="padding:22px 28px 6px"><div style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:${acc};font-weight:700">${e(S.company_en || '')}</div>
<h1 style="margin:8px 0 0;font-size:20px;line-height:1.3">${e(o.title)}</h1></td></tr>
<tr><td style="padding:8px 28px 4px;font-size:14px;line-height:1.6;color:#334155">${o.intro || ''}</td></tr>
${rows ? `<tr><td style="padding:6px 28px"><table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;border-top:1px solid #E2E8F0;border-bottom:1px solid #E2E8F0">${rows}</table></td></tr>` : ''}
${o.quote ? `<tr><td style="padding:10px 28px"><div style="border-left:3px solid ${acc};background:#F8FAFC;padding:10px 14px;font-size:14px;line-height:1.55;color:#0F172A;white-space:pre-wrap">${e(o.quote)}</div></td></tr>` : ''}
${o.button ? `<tr><td style="padding:14px 28px 6px"><a href="${e(o.button.url)}" style="display:inline-block;background:${acc};color:#fff;text-decoration:none;font-weight:700;padding:11px 20px;border-radius:8px;font-size:14px">${e(o.button.label)}</a></td></tr>` : ''}
${o.after ? `<tr><td style="padding:8px 28px;font-size:13px;line-height:1.6;color:#64748B">${o.after}</td></tr>` : ''}
<tr><td style="padding:18px 28px 22px;font-size:12px;color:#94A3B8;border-top:1px solid #F1F5F9">${e([S.company_en, S.phone1, S.email, S.website].filter(Boolean).join('  ·  '))}<br>This message was sent by SOP for ${e(S.company_en || 'our company')}.</td></tr>
</table></td></tr></table></body></html>`;
}

module.exports = { send, layout, configured, platformConfig, forCompany, mode, isHome, cleanList, SECRET_KEYS, mask, isMasked, HOME_SLUG };
