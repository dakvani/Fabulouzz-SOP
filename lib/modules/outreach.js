'use strict';
/* Customer communication: the emails and portal notifications that follow help desk tickets,
   quotations and invoices. Every event below does two things at once:
     - a portal notification (the bell in the customer portal), and
     - an email: to the company's support mailbox (Settings → Email & notifications, else the company email)
       for anything the customer did, and to the customer for anything we did, sent through the
       company's own mail server (lib/mailer.js forCompany).

   Ticket raised in the portal   → support is emailed the ticket; the customer gets an automatic reply with the ticket number
   Customer replies / reopens    → support is emailed
   Staff reply (not internal)    → customer emailed + portal notification
   Ticket resolved / closed      → customer emailed + portal notification
   Quotation / invoice issued    → customer emailed + portal notification (with the link to view and reply)
   Customer approves / rejects / holds / asks to revise a quotation → support emailed + staff bell

   Nothing here may break the action that triggered it: every failure is logged and swallowed. */
const mailer = require('../mailer');
const { uid } = require('../store/repo');

const now = () => new Date().toISOString();
const yes = (v) => v === true || v === 1 || v === '1' || v === 'true';
const e = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const DOCN = { QT: 'Quotation', INV: 'Tax invoice', PI: 'Proforma invoice', DN: 'Delivery note', RC: 'Payment receipt' };

/* the company's own support mailbox, else its own general email: never another company's */
const supportAddr = (S) => String(S.support_email || S.email || '').trim();
/* every email leaves through the company's own mail server (Settings → Email) */
const send = (c, m) => mailer.send(c.db, m, mailer.forCompany(c.S, c.company));
const on = (S) => String(S.mail_notify === undefined || S.mail_notify === '' ? '1' : S.mail_notify) !== '0';
const base = (c) => String(process.env.PUBLIC_URL || c.origin || '').replace(/\/+$/, '');
const portalUrl = (c, hash) => base(c) + '/portal/' + c.company.slug + '/' + (hash ? '#' + hash : '');
const staffUrl = (c, entity, id) => base(c) + '/#' + encodeURIComponent('rec:' + entity + ':' + id);
const fromName = (S) => (S.company_en || 'SOP') + ' Support';

const safe = (fn) => async (...a) => { try { return await fn(...a); } catch (err) { console.error('[outreach]', err && err.message); return null; } };

/* ---------- portal notifications ---------- */
const portalNotify = safe(async (db, n) => {
  if (!n.customer_id) return null;
  const row = { id: uid(), title: String(n.title || '').slice(0, 200), body: String(n.body || '').slice(0, 2000), customer_id: n.customer_id,
    portal_user_id: n.portal_user_id || null, link: n.link || null, read_at: null, created_by: n.by || 'system', created_at: now(), updated_at: now() };
  await db.insert('portal_notifications', row);
  return row;
});

/* the customer-side addresses for a ticket: who raised it, else the ticket's email, else the customer's */
async function ticketRecipients(db, t) {
  const out = [];
  if (t.portal_user_id) { const u = await db.get('portal_users', t.portal_user_id); if (u && yes(u.active) && u.email) out.push(u.email); }
  if (!out.length && t.email) out.push(t.email);
  if (!out.length && t.customer_id) { const cu = await db.get('customers', t.customer_id); if (cu && cu.email) out.push(cu.email); }
  return out;
}
/* who at a customer should hear about a document: active portal users allowed to see it, else the customer's email */
async function docRecipients(db, d) {
  const fin = ['INV', 'RC'].includes(d.doc_type);
  const users = (await db.list('portal_users', { customer_id: d.customer_id })).filter(u => yes(u.active) && u.email && (fin ? yes(u.can_finance) : yes(u.can_documents)));
  if (users.length) return { emails: users.map(u => u.email), portal: true };
  const cu = await db.get('customers', d.customer_id);
  return { emails: cu && cu.email ? [cu.email] : [], portal: false };
}

/* ---------- tickets ---------- */
const ticketCreated = safe(async (c, t, who, cust) => {
  const S = c.S;
  await portalNotify(c.db, { customer_id: t.customer_id, portal_user_id: t.portal_user_id, title: 'Ticket ' + t.number + ' received', body: t.subject, link: 'ticket/' + t.id });
  if (!on(S)) return;
  const kind = t.category === 'quotation_request' ? 'Quotation request' : t.category === 'visit_request' ? 'Site visit request' : 'Support ticket';
  const rows = [['Ticket no.', t.number], ['Customer', cust && cust.name], ['Raised by', who], ['Priority', t.priority], ['Site', t.site], ['Category', String(t.category || '').replace(/_/g, ' ')]];
  await send(c, { to: supportAddr(S), replyTo: t.email || undefined, kind: 'ticket', entity: 'service_tickets', id: t.id, fromName: fromName(S),
    subject: '[' + t.number + '] ' + kind + ': ' + t.subject + (cust ? ' · ' + cust.name : ''),
    html: mailer.layout(S, { title: kind + ' ' + t.number, intro: 'A new ' + kind.toLowerCase() + ' was raised in the customer portal.', rows, quote: t.description || t.subject,
      button: base(c) ? { label: 'Open the ticket in SOP', url: staffUrl(c, 'service_tickets', t.id) } : null }) });
  const to = await ticketRecipients(c.db, t);
  if (to.length) await send(c, { to, replyTo: supportAddr(S), kind: 'ticket-ack', entity: 'service_tickets', id: t.id, fromName: fromName(S),
    subject: 'Your ticket ' + t.number + ' has been created · ' + t.subject,
    html: mailer.layout(S, { title: 'We have received your request',
      intro: 'Thank you' + (t.contact_name ? ', ' + e(t.contact_name) : '') + '. Your ' + kind.toLowerCase() + ' has been created with the reference number <b>' + e(t.number) + '</b>. Our team will reply in the portal and by email. Please quote this number in any follow-up.',
      rows: [['Reference no.', t.number], ['Subject', t.subject], ['Priority', t.priority], ['Status', 'Open']],
      button: { label: 'View your ticket', url: portalUrl(c, 'ticket/' + t.id) } }) });
});

const ticketCustomerReply = safe(async (c, t, who, cust, text, reopened) => {
  const S = c.S;
  if (!on(S)) return;
  await send(c, { to: supportAddr(S), replyTo: t.email || undefined, kind: 'ticket-reply', entity: 'service_tickets', id: t.id, fromName: fromName(S),
    subject: 'Re: [' + t.number + '] ' + t.subject + (reopened ? ' (reopened)' : ''),
    html: mailer.layout(S, { title: (reopened ? 'Ticket reopened · ' : 'Customer reply · ') + t.number, intro: e(who) + (reopened ? ' reopened this ticket.' : ' replied in the portal.'),
      rows: [['Customer', cust && cust.name], ['Ticket', t.number + ' · ' + t.subject], ['Assigned to', t.assigned_to || 'nobody yet']], quote: text,
      button: base(c) ? { label: 'Reply in SOP', url: staffUrl(c, 'service_tickets', t.id) } : null }) });
});

const ticketStaffReply = safe(async (c, t, msg) => {
  const S = c.S;
  await portalNotify(c.db, { customer_id: t.customer_id, portal_user_id: t.portal_user_id, title: 'New reply on ' + t.number, body: String(msg.body || '').slice(0, 300), link: 'ticket/' + t.id });
  if (!on(S) || !t.customer_id && !t.email) return;
  const to = await ticketRecipients(c.db, t);
  if (!to.length) return;
  await send(c, { to, replyTo: supportAddr(S), kind: 'ticket-reply', entity: 'service_tickets', id: t.id, fromName: fromName(S), by: c.userName,
    subject: 'Re: [' + t.number + '] ' + t.subject,
    html: mailer.layout(S, { title: 'Update on your ticket ' + t.number, intro: e(msg.author || c.userName || 'Our team') + ' replied:', quote: msg.body,
      button: { label: 'Reply in the portal', url: portalUrl(c, 'ticket/' + t.id) }, after: 'You can also reply to this email; please keep the ticket number in the subject.' }) });
});

const ticketStatus = safe(async (c, t, status, note) => {
  const S = c.S;
  const label = { resolved: 'resolved', closed: 'closed', waiting_customer: 'waiting for your reply', in_progress: 'in progress' }[status];
  if (!label) return;
  await portalNotify(c.db, { customer_id: t.customer_id, portal_user_id: t.portal_user_id, title: t.number + ' is ' + label, body: note || t.subject, link: 'ticket/' + t.id });
  if (!on(S) || !['resolved', 'closed', 'waiting_customer'].includes(status)) return;
  const to = await ticketRecipients(c.db, t);
  if (!to.length) return;
  await send(c, { to, replyTo: supportAddr(S), kind: 'ticket-status', entity: 'service_tickets', id: t.id, fromName: fromName(S), by: c.userName,
    subject: '[' + t.number + '] ' + t.subject + ' · ' + label,
    html: mailer.layout(S, { title: 'Your ticket ' + t.number + ' is ' + label,
      intro: status === 'resolved' ? 'We believe this is fixed. If it is not, reopen the ticket in the portal and tell us what is still wrong. Otherwise you can close it and rate our service.'
        : status === 'waiting_customer' ? 'We need some information from you to continue.' : 'This ticket is now closed. Thank you.',
      quote: note || t.resolution || '', rows: [['Reference no.', t.number], ['Subject', t.subject]],
      button: { label: 'Open the ticket', url: portalUrl(c, 'ticket/' + t.id) } }) });
});

/* ---------- quotations and invoices ---------- */
const docIssued = safe(async (c, d, total) => {
  if (!d.customer_id || !['QT', 'INV', 'PI', 'DN'].includes(d.doc_type)) return;
  const S = c.S;
  const name = DOCN[d.doc_type];
  const r = await docRecipients(c.db, d);
  await portalNotify(c.db, { customer_id: d.customer_id, title: name + ' ' + d.number + (d.doc_type === 'QT' ? ' is ready for your review' : ' issued'),
    body: [d.subject, total ? 'SAR ' + Number(total).toLocaleString('en-US', { minimumFractionDigits: 2 }) : ''].filter(Boolean).join(' · '), link: 'doc/' + d.id });
  if (!on(S) || !r.emails.length) return;
  const rows = [[name + ' no.', d.number], ['Subject', d.subject], ['Date', d.doc_date], ['Amount', total ? 'SAR ' + Number(total).toLocaleString('en-US', { minimumFractionDigits: 2 }) : ''],
    [d.doc_type === 'QT' ? 'Valid until' : 'Due date', d.doc_type === 'QT' ? d.valid_until : d.due_date]];
  await send(c, { to: r.emails, replyTo: supportAddr(S), kind: 'doc-' + d.doc_type, entity: 'docs', id: d.id, fromName: (S.company_en || 'SOP'), by: c.userName,
    subject: name + ' ' + d.number + (d.subject ? ' · ' + d.subject : '') + ' · ' + (S.company_en || ''),
    html: mailer.layout(S, { title: name + ' ' + d.number,
      intro: d.doc_type === 'QT' ? 'Please find our quotation below. You can view it, and approve it, reject it with a reason, put it on hold or ask for a revision, in your customer portal.'
        : d.doc_type === 'INV' ? 'Please find our invoice below. You can view and print it in your customer portal.' : 'Your document is ready in the customer portal.',
      rows, button: r.portal ? { label: d.doc_type === 'QT' ? 'Review and reply' : 'View ' + name.toLowerCase(), url: portalUrl(c, 'doc/' + d.id) } : null,
      after: r.portal ? '' : 'Reply to this email for any question about this ' + name.toLowerCase() + '.' }) });
});

const RESP = { approved: 'approved', rejected: 'rejected', on_hold: 'put on hold', revise: 'asked to revise' };
const quoteResponse = safe(async (c, d, resp, who, cust) => {
  const S = c.S;
  const verb = RESP[resp.status];
  const engine = require('./engine');
  await engine.notify(c.db, { kind: 'portal', by: who, title: 'Quotation ' + d.number + ' ' + verb + ' · ' + (cust ? cust.name : ''),
    body: (resp.reason ? resp.reason + ' · ' : '') + (d.subject || ''), entity: 'docs', id: d.id });
  await portalNotify(c.db, { customer_id: d.customer_id, title: 'You ' + verb + ' quotation ' + d.number, body: resp.reason || d.subject, link: 'doc/' + d.id });
  if (!on(S)) return;
  await send(c, { to: supportAddr(S), kind: 'quote-' + resp.status, entity: 'docs', id: d.id, fromName: fromName(S), by: who,
    subject: 'Quotation ' + d.number + ' ' + verb + ' by ' + (cust ? cust.name : 'the customer'),
    html: mailer.layout(S, { title: 'Quotation ' + d.number + ' ' + verb, intro: e(who) + ' ' + verb + ' this quotation in the customer portal.' +
        (resp.status === 'approved' ? ' Convert it to an invoice (or proforma) from the document when you are ready.' : ''),
      rows: [['Customer', cust && cust.name], ['Quotation', d.number + ' · ' + (d.subject || '')], ['Customer PO no.', resp.po_no]], quote: resp.reason || '',
      button: base(c) ? { label: 'Open the quotation in SOP', url: base(c) + '/#' + encodeURIComponent('edit:' + d.id) } : null }) });
});

module.exports = { portalNotify, ticketCreated, ticketCustomerReply, ticketStaffReply, ticketStatus, docIssued, quoteResponse, supportAddr };
