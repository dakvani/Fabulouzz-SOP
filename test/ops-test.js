'use strict';
/* Work order flows, help desk, customer portal, project dashboards and the wall display, over HTTP.
     node test/ops-test.js            (SQLite)
     node test/ops-test.js pglite     (PostgreSQL) */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sop-ops-'));
process.env.SOP_DATA_DIR = dir;
delete process.env.DATABASE_URL;
const PG = process.argv[2] === 'pglite';
let handler;
const server = http.createServer((q, s) => handler(q, s));

function client(base, cookieName = 'sop_session') {
  let cookie = '';
  const req = async (method, p, body, form) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    let payload;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(base + p, { method, headers, body: payload, redirect: 'manual' });
    const sc = r.headers.get('set-cookie');
    if (sc) { const m = new RegExp(cookieName + '=([^;]*)').exec(sc); if (m) cookie = m[1] ? cookieName + '=' + m[1] : ''; }
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : await r.text();
    return { status: r.status, data, headers: r.headers };
  };
  return { get: (p) => req('GET', p), post: (p, b) => req('POST', p, b === undefined ? {} : b), form: (p, f) => req('POST', p, undefined, f) };
}
const ok = (r, what) => { assert.ok(r.status < 400, what + ': ' + r.status + ' ' + JSON.stringify(r.data && r.data.error || r.data)); return r.data; };
const day = (n = 0) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const sig = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

server.listen(0, '127.0.0.1', async () => {
  if (PG) global.__sopTestPool = await require('./pglite-pool')();
  handler = require('../server');
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const a = client(base);
    ok(await a.form('/setup', { name: 'Admin', email: 'admin@ops.test', password: 'admin-pass-123', company: 'Ops Test Co' }), 'setup');
    const boot = ok(await a.get('/api/bootstrap'), 'bootstrap');
    const slug = boot.company.slug;

    /* ---------- each company has its own mail server and support mailbox ---------- */
    const st0 = ok(await a.get('/api/settings'), 'settings');
    assert.strictEqual(st0.support_email || '', '', 'no other company\'s support mailbox by default');
    const m0 = ok(await a.get('/api/mail'), 'mail status');
    assert.strictEqual(m0.configured, false, 'a new company has no mail server');
    assert.strictEqual(m0.mode, '', 'a subscriber does not inherit the platform mail server');
    const st1 = ok(await a.post('/api/settings', { support_email: 'support@opsco.test', email: 'info@opsco.test', mail_server: 'resend',
      mail_from: 'Ops Support <support@opsco.test>', mail_resend_key: 're_test_secret_ABCD' }), 'mail settings');
    assert.strictEqual(st1.mail_resend_key, '••••ABCD', 'the key is never sent back in full');
    ok(await a.post('/api/settings', { mail_resend_key: st1.mail_resend_key, mail_server: 'resend' }), 'save again with the masked key');
    const m1 = ok(await a.get('/api/mail'), 'mail status 2');
    assert.ok(m1.configured && m1.via === 'resend' && /opsco\.test/.test(m1.from), 'company mail server set: ' + JSON.stringify(m1));
    assert.strictEqual(ok(await a.get('/api/bootstrap'), 'boot2').settings.mail_resend_key, '••••ABCD', 'masked in bootstrap too');
    // tests never reach Resend: back to "not set up" so emails are only logged
    ok(await a.post('/api/settings', { mail_server: '', mail_resend_key: '' }), 'mail off');

    const cust = ok(await a.post('/api/customers', { name: 'Gulf Towers Mgmt', phone: '0110000000', email: 'fm@gulftowers.test' }), 'customer');
    const other = ok(await a.post('/api/customers', { name: 'Other Client' }), 'other customer');

    /* ---------- work orders: prospect visit, paper-first and system-first ---------- */
    let r = await a.post('/api/e/work_orders', { work_type: 'site_survey' });
    assert.strictEqual(r.status, 400, 'a customer or a lead is required');
    const lead = ok(await a.post('/api/e/leads', { title: 'Warehouse CCTV', company_name: 'New Prospect LLC', contact_name: 'Omar', phone: '0555', location: 'Dammam' }), 'lead');
    const pv = ok(await a.post('/api/e/work_orders', { lead_id: lead.id, source: 'lead', work_type: 'site_survey' }), 'prospect visit without a customer');
    const pvPrint = (await a.get('/print/work_orders/' + pv.id)).data;
    assert.ok(pvPrint.includes('New Prospect LLC') && pvPrint.includes('prospect'), 'the prospect prints on the sheet');
    assert.ok(pvPrint.includes('Requested via'), 'request source printed');
    r = await a.post('/api/e/work_orders/' + pv.id + '/do/invoice');
    assert.strictEqual(r.status, 400, 'a prospect visit cannot be invoiced');

    const wo = ok(await a.post('/api/e/work_orders', { customer_id: cust.id, source: 'after_sales', work_type: 'corrective_maintenance', report_mode: 'print_first',
      problem_reported: 'Lift lobby camera dark', scheduled_date: day(-2) }), 'paper-first wo');
    assert.strictEqual((await a.get('/print/work_orders/' + wo.id + '?print=1')).status, 200);
    let w = ok(await a.get('/api/e/work_orders/' + wo.id), 'wo').row;
    assert.ok(w.printed_at && w.print_count === '1', 'printing stamps the sheet');
    let t = ok(await a.get('/api/r/wo-tracker'), 'tracker');
    assert.ok(t.open.some(x => x.id === wo.id && x.stage === 'awaiting_entry'), 'printed and past its date: waiting for data entry');
    assert.strictEqual((await a.post('/api/e/work_orders/' + wo.id + '/do/close')).status, 400, 'nothing entered: cannot close');
    ok(await a.post('/api/e/work_orders', { id: wo.id, status: 'completed', work_performed: 'Replaced PSU', visit_date: day(-1), time_in: '09:00', time_out: '10:30', labour_hours: 1.5, labour_rate: 150 }), 'enter the sheet');
    assert.strictEqual((await a.post('/api/e/work_orders/' + wo.id + '/do/close')).status, 400, 'no signature: cannot close');
    ok(await a.post('/api/e/work_orders', { id: wo.id, signed_on_paper: true }), 'signed on paper');
    w = ok(await a.get('/api/e/work_orders/' + wo.id), 'wo').row;
    assert.strictEqual(w.status, 'signed'); assert.ok(w.signed_at && w.completed_at);
    ok(await a.post('/api/e/work_orders/' + wo.id + '/do/close'), 'close');
    w = ok(await a.get('/api/e/work_orders/' + wo.id), 'wo').row;
    assert.strictEqual(w.status, 'closed'); assert.strictEqual(w.closed_by, 'Admin'); assert.ok(w.closed_at);
    t = ok(await a.get('/api/r/wo-tracker'), 'tracker');
    assert.strictEqual(t.kpi.closed_month, 1); assert.strictEqual(t.kpi.to_invoice, 1);
    r = ok(await a.post('/api/e/work_orders/' + wo.id + '/do/invoice'), 'a closed order can be invoiced');
    ok(await a.post('/api/e/work_orders/' + wo.id + '/do/follow_up'), 'follow-up');

    const wo2 = ok(await a.post('/api/e/work_orders', { customer_id: cust.id, source: 'customer_request', report_mode: 'system_first' }), 'system-first wo');
    ok(await a.post('/api/e/work_orders/' + wo2.id + '/do/start'), 'start');
    w = ok(await a.get('/api/e/work_orders/' + wo2.id), 'wo2').row;
    assert.strictEqual(w.status, 'in_progress'); assert.ok(w.started_at && w.time_in && w.visit_date === day() || w.visit_date, 'start stamps the visit');
    ok(await a.post('/api/e/work_orders/' + wo2.id + '/do/hold', { reason: 'Waiting for parts' }), 'hold');
    w = ok(await a.get('/api/e/work_orders/' + wo2.id), 'wo2').row;
    assert.strictEqual(w.status, 'on_hold'); assert.ok(/Waiting for parts/.test(w.internal_notes));
    ok(await a.post('/api/e/work_orders/' + wo2.id + '/do/start'), 'resume');
    ok(await a.post('/api/e/work_orders', { id: wo2.id, work_performed: 'Re-terminated cables' }), 'fill');
    ok(await a.post('/api/e/work_orders/' + wo2.id + '/do/complete'), 'work done');
    ok(await a.post('/api/e/work_orders', { id: wo2.id, customer_signature: sig }), 'sign on screen');
    ok(await a.post('/api/e/work_orders/' + wo2.id + '/do/close'), 'close system-first');
    ok(await a.post('/api/e/work_orders/' + wo2.id + '/do/reopen'), 'reopen');
    assert.strictEqual(ok(await a.get('/api/e/work_orders/' + wo2.id), 'wo2').row.status, 'signed', 'reopened to where it was');
    // numbered blank sheet: a real number, today's date and the time of issue, no customer until it is entered
    const ns = ok(await a.post('/api/r/wo-sheet'), 'numbered sheet');
    assert.ok(/^WO\/\d\d\/\d{4}$/.test(ns.number), 'number reserved ' + ns.number);
    const nsp = (await a.get('/print/work_orders/' + ns.id + '?print=1')).data;
    assert.ok(nsp.includes(ns.number) && nsp.includes('Issued') && /\d\d:\d\d/.test(nsp), 'number, date and time printed');
    assert.ok(!nsp.includes('Corrective maintenance') && !nsp.includes('Walk-in'), 'the rest prints as boxes to write in');
    t = ok(await a.get('/api/r/wo-tracker'), 'tracker');
    assert.ok(t.open.some(x => x.id === ns.id && /customer not entered/.test(x.party)), 'listed in the tracker');
    assert.strictEqual((await a.post('/api/e/work_orders/' + ns.id + '/do/complete')).status, 400, 'customer needed before work done');
    assert.strictEqual((await a.post('/api/e/work_orders', { source: 'customer_request' })).status, 400, 'other orders still need a customer');
    ok(await a.post('/api/e/work_orders', { id: ns.id, customer_id: cust.id, work_performed: 'Reset NVR', signed_on_paper: true }), 'enter the sheet');
    assert.strictEqual(ok(await a.get('/api/e/work_orders/' + ns.id), 'ns').row.status, 'signed');
    const blank = await a.get('/print/work_orders/blank');
    assert.ok(blank.status === 200 && blank.data.includes('MAINTENANCE WORK ORDER'), 'blank sheet');

    /* ---------- help desk ---------- */
    const tk = ok(await a.post('/api/e/service_tickets', { subject: 'Email not syncing', customer_id: cust.id, queue: 'it_helpdesk', category: 'email', priority: 'urgent' }), 'ticket');
    assert.ok(tk.sla_respond_by && tk.sla_resolve_by, 'service level set');
    assert.ok(Date.parse(tk.sla_respond_by) - Date.parse(tk.created_at) <= 36e5 + 5000, 'urgent: reply within an hour');
    ok(await a.post('/api/e/ticket_messages', { ticket_id: tk.id, body: 'Checking the mailbox now.' }), 'reply');
    ok(await a.post('/api/e/ticket_messages', { ticket_id: tk.id, body: 'MFA reset needed', internal: true }), 'internal note');
    let tr = ok(await a.get('/api/e/service_tickets/' + tk.id), 'ticket');
    assert.ok(tr.row.first_response_at, 'first reply recorded'); assert.strictEqual(tr.row.status, 'in_progress');
    assert.strictEqual(tr.messages.length, 2);
    assert.strictEqual((await a.post('/api/e/ticket_messages', { id: tr.messages[0].id, body: 'edit' })).status, 409, 'messages cannot be edited');
    ok(await a.post('/api/e/service_tickets/' + tk.id + '/do/take'), 'take');
    ok(await a.post('/api/e/service_tickets/' + tk.id + '/do/resolve', { reason: 'Reset MFA' }), 'resolve');
    tr = ok(await a.get('/api/e/service_tickets/' + tk.id), 'ticket');
    assert.strictEqual(tr.row.status, 'resolved'); assert.ok(tr.row.resolved_at); assert.strictEqual(tr.row.assigned_to, 'Admin');
    const hd = ok(await a.get('/api/r/helpdesk'), 'help desk');
    assert.ok(hd.counts.resolved_week >= 1 && Array.isArray(hd.rows));

    /* ---------- customer portal ---------- */
    const pu = ok(await a.post('/api/e/portal_users', { name: 'Huda', customer_id: cust.id, email: 'huda@gulftowers.test', can_finance: false }), 'portal user');
    assert.strictEqual((await a.post('/api/e/portal_users', { name: 'Dup', customer_id: cust.id, email: 'huda@gulftowers.test' })).status >= 400, true, 'email unique');
    const inv = ok(await a.post('/api/e/portal_users/' + pu.id + '/do/invite'), 'invite');
    assert.ok(inv.secret && inv.secret.password && inv.secret.url.endsWith('/portal/' + slug + '/'), 'one-time password and address');
    const exp = ok(await a.get('/api/data/export'), 'export');
    const ej = JSON.stringify(exp);
    assert.ok(!ej.includes('scrypt$'), 'portal password hashes never exported by default');

    const c = client(base, 'sop_portal');
    const pb = '/portal/' + slug + '/';
    assert.strictEqual((await c.get(pb)).status, 200, 'portal page');
    assert.strictEqual((await c.get(pb + 'api/me')).status, 401, 'signed out');
    assert.strictEqual((await c.post(pb + 'api/login', { email: 'huda@gulftowers.test', password: 'nope-nope' })).status, 401);
    const lr = await c.post(pb + 'api/login', { email: 'HUDA@gulftowers.test', password: inv.secret.password });
    ok(lr, 'portal login'); assert.strictEqual(lr.data.must_change, true);
    assert.ok(/Path=\/portal\/[a-z0-9-]+\/;.*HttpOnly/i.test(lr.headers.get('set-cookie')), 'cookie scoped to the portal and HttpOnly');
    assert.strictEqual((await c.post(pb + 'api/password', { current: inv.secret.password, password: 'short' })).status, 400);
    ok(await c.post(pb + 'api/password', { current: inv.secret.password, password: 'huda-own-pass-1' }), 'own password');
    const me = ok(await c.get(pb + 'api/me'), 'me');
    assert.strictEqual(me.customer, 'Gulf Towers Mgmt'); assert.strictEqual(me.perm.finance, false); assert.strictEqual(me.must_change, false);
    assert.strictEqual((await c.get(pb + 'api/payments')).status, 403, 'no payments without permission');
    const nt = ok(await c.post(pb + 'api/tickets', { kind: 'it', subject: 'Printer offline', category: 'printer', priority: 'high', attachment: sig }), 'portal ticket');
    const qt = ok(await c.post(pb + 'api/tickets', { kind: 'quote', subject: 'Price for 4 access doors', service: 'access_control' }), 'quotation request');
    ok(await c.post(pb + 'api/tickets', { kind: 'visit', subject: 'Check gate barrier', preferred_date: day(3) }), 'visit request');
    const staffTk = ok(await a.get('/api/e/service_tickets/' + nt.id), 'staff sees it').row;
    assert.strictEqual(staffTk.channel, 'portal'); assert.strictEqual(staffTk.queue, 'it_helpdesk'); assert.strictEqual(staffTk.awaiting_staff, '1'); assert.ok(staffTk.portal_user_id);
    const qrow = ok(await a.get('/api/e/service_tickets/' + qt.id), 'quote ticket').row;
    assert.ok(qrow.lead_id, 'a quotation request becomes a lead too');
    const bell = ok(await a.get('/api/notify'), 'bell');
    assert.ok(bell.unread >= 3 && bell.items.some(n => /Printer offline/.test(n.body)), 'staff are notified');
    ok(await a.post('/api/notify', { id: bell.items[0].id }), 'mark read');
    assert.strictEqual(ok(await a.get('/api/notify'), 'bell').unread, bell.unread - 1);
    ok(await a.post('/api/e/ticket_messages', { ticket_id: nt.id, body: 'Restart the spooler please.' }), 'staff reply');
    ok(await a.post('/api/e/ticket_messages', { ticket_id: nt.id, body: 'secret internal', internal: true }), 'internal');
    let pt = ok(await c.get(pb + 'api/tickets/' + nt.id), 'customer reads ticket');
    assert.strictEqual(pt.messages.length, 1, 'internal notes stay internal'); assert.ok(!JSON.stringify(pt).includes('secret internal'));
    ok(await c.post(pb + 'api/tickets/' + nt.id + '/reply', { body: 'Done, still offline' }), 'customer reply');
    assert.strictEqual(ok(await a.get('/api/e/service_tickets/' + nt.id), 'tk').row.awaiting_staff, '1', 'waiting for staff again');
    ok(await c.post(pb + 'api/tickets/' + nt.id + '/close', { rating: 4 }), 'customer closes');
    assert.strictEqual(ok(await a.get('/api/e/service_tickets/' + nt.id), 'tk').row.satisfaction, '4');
    assert.strictEqual((await c.get(pb + 'img/ticket/' + nt.id)).status, 200, 'own attachment');
    // emails: support@ got the ticket, the customer the automatic reply with the number (logged even without a mail server)
    const ml = ok(await a.get('/api/e/mail_outbox'), 'email log');
    const mails = Array.isArray(ml) ? ml : ml.rows || ml.items || [];
    if (!mails.length) console.log('email log response:', JSON.stringify(ml).slice(0, 400));
    const subj = mails.map(x => x.subject + ' → ' + x.to_addr).join('\n');
    assert.ok(/\[TK\/\d+\/\d+\] Support ticket: Printer offline.*support@opsco\.test/.test(subj), 'support mailbox gets the ticket');
    assert.ok(/Your ticket TK\/\d+\/\d+ has been created.*huda@gulftowers\.test/.test(subj), 'customer gets the reference number');
    assert.ok(/Re: \[TK.*Printer offline.*huda@/.test(subj), 'staff reply emailed to the customer');
    // the quotation request: staff prepare the quotation from the ticket, send it, the customer approves it in the portal
    const mkq = ok(await a.post('/api/e/service_tickets/' + qt.id + '/do/to_quotation'), 'prepare quotation');
    const qid = mkq.open.view.split(':')[1];
    assert.strictEqual(ok(await a.post('/api/e/service_tickets/' + qt.id + '/do/to_quotation'), 'again').open.view, 'edit:' + qid, 'the same quotation opens again');
    const qd = ok(await a.get('/api/docs/' + qid), 'quotation');
    assert.strictEqual((await c.get(pb + 'api/documents/' + qid)).status, 404, 'a draft is not in the portal');
    ok(await a.post('/api/docs', { ...qd.doc, extra: JSON.parse(qd.doc.extra_json), status: 'sent', lines: [{ name: 'Door controller', qty: 4, rate: 1500, vat_rate: 15 }] }), 'send to customer');
    const pn = ok(await c.get(pb + 'api/notifications'), 'portal bell');
    assert.ok(pn.unread >= 1 && pn.items.some(n => /Quotation .* ready for your review/.test(n.title)), 'customer notified of the quotation');
    const pdoc = ok(await c.get(pb + 'api/documents/' + qid), 'portal quotation');
    assert.ok(pdoc.can_respond && pdoc.total === 6900);
    assert.strictEqual((await c.post(pb + 'api/documents/' + qid + '/respond', { status: 'rejected' })).status, 400, 'a rejection needs a reason');
    ok(await c.post(pb + 'api/documents/' + qid + '/respond', { status: 'on_hold', reason: 'Budget next month' }), 'hold');
    ok(await c.post(pb + 'api/documents/' + qid + '/respond', { status: 'approved', po_no: 'PO-778' }), 'approve');
    assert.strictEqual((await c.post(pb + 'api/documents/' + qid + '/respond', { status: 'rejected', reason: 'changed mind' })).status, 409, 'answered once');
    const qa = ok(await a.get('/api/docs/' + qid), 'staff sees the answer').doc;
    assert.strictEqual(qa.status, 'accepted'); assert.strictEqual(qa.po_no, 'PO-778');
    assert.strictEqual(JSON.parse(qa.extra_json).portal_response.status, 'approved');
    assert.strictEqual(ok(await a.get('/api/e/leads/' + qrow.lead_id), 'lead').row.stage, 'won', 'the lead is won');
    assert.ok(ok(await a.get('/api/notify'), 'bell').items.some(n => /Quotation .* approved/.test(n.title)), 'staff bell');
    ok(await c.post(pb + 'api/notifications/read', {}), 'mark all read');
    assert.strictEqual(ok(await c.get(pb + 'api/notifications'), 'portal bell').unread, 0);
    // another customer's data stays out of reach
    const otk = ok(await a.post('/api/e/service_tickets', { subject: 'Not yours', customer_id: other.id }), 'other ticket');
    assert.strictEqual((await c.get(pb + 'api/tickets/' + otk.id)).status, 404);
    assert.strictEqual((await c.post(pb + 'api/tickets/' + otk.id + '/reply', { body: 'x' })).status, 404);
    assert.strictEqual((await c.get(pb + 'img/ticket/' + otk.id)).status, 404);
    assert.ok(!(ok(await c.get(pb + 'api/tickets'), 'list')).some(x => x.id === otk.id));
    assert.strictEqual((await c.get('/api/bootstrap')).status, 401, 'the portal cookie is not a staff session');
    // staff switch someone off: they are out at once
    ok(await a.post('/api/e/portal_users', { id: pu.id, active: false }), 'deactivate');
    assert.strictEqual((await c.get(pb + 'api/me')).status, 401, 'inactive user signed out');

    /* ---------- project dashboards and the wall display ---------- */
    const pr = ok(await a.post('/api/e/projects', { name: 'Tower B fit-out', customer_id: cust.id, status: 'active', start_date: day(-10), end_date: day(20),
      location: 'Riyadh', safety_score: 88, contract_value: 100000 }), 'project');
    assert.strictEqual((await a.post('/api/e/projects', { id: pr.id, safety_score: 140 })).status, 400, 'safety index 0-100');
    ok(await a.post('/api/e/project_tasks', { project_id: pr.id, title: 'Cabling', status: 'done', start_date: day(-10), due_date: day(-3), est_hours: 40 }), 't1');
    ok(await a.post('/api/e/project_tasks', { project_id: pr.id, title: 'Racks', status: 'in_progress', start_date: day(-4), due_date: day(5), est_hours: 20 }), 't2');
    ok(await a.post('/api/e/project_tasks', { project_id: pr.id, title: 'Handover', status: 'todo', due_date: day(20), est_hours: 8, depends_on: '1, 2' }), 't3');
    ok(await a.post('/api/e/project_updates', { project_id: pr.id, title: 'Racks delivered', kind: 'site_log' }), 'update');
    ok(await a.post('/api/e/project_updates', { project_id: pr.id, title: 'Internal: subcontractor late', visible_to_client: false }), 'internal update');
    const dsh = ok(await a.get('/api/r/project-dash?id=' + pr.id), 'dashboard');
    assert.ok(dsh.metrics.progress > 0 && dsh.metrics.planned > 0 && dsh.series.length > 5, 'progress, plan and S-curve');
    assert.ok(dsh.finance && dsh.finance.contract_value === 100000, 'staff with accounts see the money');
    assert.strictEqual(dsh.updates.length, 2);
    const list = ok(await a.get('/api/r/project-list'), 'list');
    assert.ok(list.some(x => x.id === pr.id));
    const rep = await a.get('/print/projects/' + pr.id);
    assert.ok(rep.status === 200 && /project status report/i.test(rep.data) && rep.data.includes('Racks') && rep.data.includes('class="rf"'), 'printed report with footer');
    ok(await a.post('/api/e/projects', { id: pr.id, display_enabled: true }), 'wall on');
    const key = ok(await a.get('/api/e/projects/' + pr.id), 'project').row.display_token;
    assert.ok(/^[0-9a-f]{36}$/.test(key), 'wall key made');
    const pub = client(base);
    const wd = ok(await pub.get('/wall/' + slug + '/' + key + '/data'), 'wall data without sign-in');
    assert.ok(!wd.finance && !JSON.stringify(wd).includes('subcontractor') && !JSON.stringify(wd).includes(key), 'no money, internal notes or key on the wall');
    assert.strictEqual((await pub.get('/wall/' + slug + '/' + key)).status, 200);
    ok(await a.post('/api/e/projects/' + pr.id + '/do/wall_key'), 'new key');
    assert.strictEqual((await pub.get('/wall/' + slug + '/' + key + '/data')).status, 404, 'the old link stops');
    ok(await a.post('/api/e/projects', { id: pr.id, display_enabled: false }), 'wall off');
    const key2 = ok(await a.get('/api/e/projects/' + pr.id), 'project').row.display_token;
    assert.strictEqual((await pub.get('/wall/' + slug + '/' + key2 + '/data')).status, 404, 'switched off');
    const pwo = ok(await a.post('/api/e/projects/' + pr.id + '/do/to_work_order'), 'work order from project');
    assert.strictEqual(ok(await a.get('/api/e/work_orders/' + pwo.open.id), 'wo').row.source, 'project');

    console.log('all work order, help desk, portal and dashboard checks passed (' + (PG ? 'postgres' : 'sqlite') + ')');
  } catch (e) {
    console.error(e); process.exitCode = 1;
  } finally {
    server.close();
    try { const P = handler.platform(); if (P && P.store && P.store.close) await P.store.close(); } catch (e) {}
    if (global.__sopTestPool && global.__sopTestPool.end) await global.__sopTestPool.end().catch(() => {});
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
    process.exit(process.exitCode || 0);
  }
});
