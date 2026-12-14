'use strict';
/* Customer portal: /portal/<company>/
   Staff decide who on the customer's side may sign in (CRM → Portal access) and what each person sees:
   tickets (IT help desk and service), projects, documents, and payments. Every query below is
   filtered by the signed-in person's customer: a customer never sees another customer's data.

   Sign-in: email + password (scrypt, the same as staff). The session cookie is random, scoped to
   this company's portal path, HttpOnly, SameSite=Lax; only its SHA-256 is stored. */

const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { DbError, uid } = require('../store/repo');
const { hashPassword, verifyPassword, tempPassword } = require('../platform');
const engine = require('./engine');
const sightline = require('./sightline');
const docsView = require('../docs');
const printView = require('./print');
const outreach = require('./outreach');

const COOKIE = 'sop_portal';
const DAYS = 30;
const now = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const bad = (m, s = 400) => { throw new DbError(m, s); };
const yes = (v) => v === true || v === 1 || v === '1' || v === 'true';
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/* ---------- staff side: give access, sign out everywhere ---------- */
async function sendAccess(c, u) {
  if (!yes(u.active)) bad('Switch this person to active first.');
  if (!u.customer_id) bad('Choose the customer this person belongs to.');
  const temp = tempPassword();
  const ex = await c.db.get('portal_secrets', u.id);
  const row = { password_hash: hashPassword(temp), must_change: true, updated_at: now() };
  if (ex) await c.db.update('portal_secrets', u.id, row); else await c.db.insert('portal_secrets', { id: u.id, ...row });
  await c.db.delWhere('portal_sessions', { portal_user_id: u.id });
  await c.db.update('portal_users', u.id, { invited_at: now(), updated_at: now() });
  await c.audit('portal-access', 'portal_users', u.id, 'Portal password issued for ' + u.email);
  const url = (c.origin || '') + '/portal/' + c.company.slug + '/';
  return { message: 'Portal access ready', secret: { title: 'Portal access for ' + u.name, who: u.name + ' (' + u.email + ')', password: temp, url } };
}
async function revokeSessions(c, u) {
  await c.db.delWhere('portal_sessions', { portal_user_id: u.id });
  await c.audit('portal-signout', 'portal_users', u.id, 'Portal sessions ended for ' + u.email);
  return { message: u.name + ' is signed out of the portal everywhere' };
}

/* ---------- the portal itself ---------- */
const WEB = path.join(__dirname, '..', '..', 'webroot');

async function handle(req, res, url, H) {
  const m = /^\/portal\/([a-z0-9-]{2,40})(\/.*)?$/.exec(url.pathname);
  if (!m) return H.send(res, 404, 'Not found', 'text/plain');
  const slug = m[1], rest = m[2] || '';
  if (!rest) return H.redirect(res, '/portal/' + slug + '/');
  const co = (await H.P.listCompanies()).find(x => x.slug === slug && x.status === 'active');
  if (!co) return H.sendHTML(res, '<h1>Portal not found</h1>', 404);
  const db = await H.P.companyDb(co);
  await engine.prepare(db);
  const S = await H.companySettings(db);
  const base = '/portal/' + slug + '/';
  const cookiePath = 'Path=' + base + '; HttpOnly; SameSite=Lax' + H.secureFlag(req);

  if (rest === '/' || rest === '/index.html') {
    const html = fs.readFileSync(path.join(WEB, 'portal.html'), 'utf8')
      .replace(/__COMPANY__/g, H.escH(S.company_en || co.name)).replace(/__BASE__/g, base);
    return H.send(res, 200, html, 'text/html; charset=utf-8', { 'cache-control': 'no-store', 'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https://api.open-meteo.com https://geocoding-api.open-meteo.com; frame-ancestors 'none'" });
  }
  if (rest === '/logo') {
    const v = String(S.logo_image || '');
    const lm = /^data:(image\/(?:png|jpeg|gif|webp|svg\+xml));base64,(.+)$/.exec(v);
    if (!lm) return H.redirect(res, '/brand/sop-mark.svg?v=2');
    return H.send(res, 200, Buffer.from(lm[2], 'base64'), lm[1], { 'cache-control': 'public, max-age=3600', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
  }

  const tokenRaw = (new RegExp('(?:^|;\\s*)' + COOKIE + '=([A-Za-z0-9_-]{30,})').exec(String(req.headers.cookie || '')) || [])[1] || '';
  const json = (o, s) => H.sendJSON(res, o, s || 200);
  const ip = H.clientIp(req);
  const post = req.method === 'POST';
  if (post && !/^application\/json/i.test(String(req.headers['content-type'] || ''))) return json({ error: 'Send JSON' }, 415);
  const body = post ? await H.readJSON(req, 3e6) : {};

  /* sign in */
  if (rest === '/api/login' && post) {
    const key = 'portal:' + ip;
    if (H.throttled(key)) return json({ error: 'Too many attempts. Wait 15 minutes and try again.' }, 429);
    const email = String(body.email || '').trim().toLowerCase();
    const u = email && (await db.list('portal_users')).find(x => String(x.email || '').toLowerCase() === email);
    const sec = u && await db.get('portal_secrets', u.id);
    const ok = u && yes(u.active) && sec && sec.password_hash && verifyPassword(String(body.password || ''), sec.password_hash);
    if (!ok) { H.noteFailure(key); await new Promise(r => setTimeout(r, 600)); return json({ error: 'That email and password do not match.' }, 401); }
    H.clearFailures(key);
    const token = crypto.randomBytes(32).toString('base64url');
    await db.insert('portal_sessions', { id: sha(token), portal_user_id: u.id, ip, user_agent: String(req.headers['user-agent'] || '').slice(0, 200),
      created_at: now(), expires_at: new Date(Date.now() + DAYS * 864e5).toISOString() });
    await db.update('portal_users', u.id, { last_login_at: now() });
    res.setHeader('set-cookie', COOKIE + '=' + token + '; ' + cookiePath + '; Max-Age=' + DAYS * 86400);
    return json({ ok: true, must_change: yes(sec.must_change) });
  }
  if (rest === '/api/logout' && post) {
    if (tokenRaw) await db.del('portal_sessions', sha(tokenRaw)).catch(() => {});
    res.setHeader('set-cookie', COOKIE + '=; ' + cookiePath + '; Max-Age=0');
    return json({ ok: true });
  }

  /* signed in from here */
  let me = null;
  if (tokenRaw) {
    const s = await db.get('portal_sessions', sha(tokenRaw));
    if (s && Date.parse(s.expires_at) > Date.now()) {
      const u = await db.get('portal_users', s.portal_user_id);
      if (u && yes(u.active)) me = u;
    } else if (s) await db.del('portal_sessions', s.id);
  }
  const isApi = rest.startsWith('/api/');
  if (!me) return isApi ? json({ error: 'Not signed in' }, 401) : H.redirect(res, base);
  const cust = await db.get('customers', me.customer_id);
  if (!cust) return json({ error: 'Your company is no longer set up for the portal. Please contact us.' }, 403);
  const perm = { tickets: yes(me.can_tickets), projects: yes(me.can_projects), documents: yes(me.can_documents), finance: yes(me.can_finance) };
  const need = (k) => { if (!perm[k]) bad('Your portal account does not include this. Ask us to add it.', 403); };
  const who = me.name + ' (' + cust.name + ')';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  const cc = { db, S, company: co, user: { id: 'portal:' + me.id, name: who }, userName: who, P: H.P,
    origin: host ? (H.secureFlag(req) || process.env.VERCEL ? 'https' : 'http') + '://' + host : '',
    can: () => false, need: () => {}, audit: async (action, entity, id, summary) => H.P.audit({ id: null, name: who }, action, entity, id, 'Portal: ' + summary, co.id).catch(() => {}) };
  const sec = await db.get('portal_secrets', me.id);

  if (rest === '/api/password' && post) {
    if (!sec || !verifyPassword(String(body.current || ''), sec.password_hash)) bad('Your current password is not right.');
    const pw = String(body.password || '');
    if (pw.length < 8) bad('Use at least 8 characters.');
    if (pw === String(body.current)) bad('Choose a password different from the temporary one.');
    await db.update('portal_secrets', me.id, { password_hash: hashPassword(pw), must_change: false, updated_at: now() });
    for (const s of await db.list('portal_sessions', { portal_user_id: me.id })) if (s.id !== sha(tokenRaw)) await db.del('portal_sessions', s.id);
    return json({ ok: true });
  }

  /* the documents, receipts and money owed: only finalised paperwork (no drafts, no cancelled) */
  const myDocs = async () => {
    const all = (await db.list('docs', { customer_id: cust.id }, '"doc_date" DESC')).filter(d => d.status !== 'draft' && d.status !== 'cancelled');
    const lines = {};
    for (const d of all) lines[d.id] = await db.list('doc_lines', { doc_id: d.id });
    return all.map(d => {
      let x = {}; try { x = typeof d.extra_json === 'string' ? JSON.parse(d.extra_json || '{}') : (d.extra_json || {}); } catch (e) {}
      const resp = x.portal_response || null;
      return { id: d.id, type: d.doc_type, number: d.number, date: d.doc_date, due_date: d.due_date, valid_until: d.valid_until, subject: d.subject, status: d.status,
        total: d.doc_type === 'RC' ? r2(x.paid_amount) : docsView.totals(lines[d.id] || [], d.discount_pct).total, against: x.against_doc || null,
        response: resp ? { status: resp.status, reason: resp.reason || '', by: resp.by, at: resp.at, po_no: resp.po_no || '' } : null,
        can_respond: d.doc_type === 'QT' && d.status === 'sent' && (!resp || ['on_hold', 'revise'].includes(resp.status)) };
    });
  };
  const visibleDoc = (d) => (['INV', 'RC'].includes(d.type) ? perm.finance : perm.documents);
  const balance = (docs) => {
    const paid = {};
    let credit = 0;
    for (const d of docs) if (d.type === 'RC') { if (d.against) paid[d.against] = (paid[d.against] || 0) + d.total; else credit += d.total; }
    const invoices = docs.filter(d => d.type === 'INV').map(d => ({ ...d, paid: r2(paid[d.number] || 0), open: r2(d.total - (paid[d.number] || 0)) }));
    const due = r2(invoices.reduce((s, i) => s + Math.max(0, i.open), 0));
    return { invoices, due, credit: r2(credit), overdue: r2(invoices.filter(i => i.open > 0.009 && i.due_date && i.due_date < today()).reduce((s, i) => s + i.open, 0)) };
  };
  const myTickets = async () => (await db.list('service_tickets', { customer_id: cust.id }, '"created_at" DESC'));
  const ticketOut = (t) => ({ id: t.id, number: t.number, subject: t.subject, status: t.status, priority: t.priority, queue: t.queue, category: t.category,
    site: t.site, created_at: t.created_at, reported_at: t.reported_at, last_message_at: t.last_message_at, resolved_at: t.resolved_at,
    resolution: t.resolution, satisfaction: t.satisfaction, assigned: t.assigned_to ? true : false, mine: t.portal_user_id === me.id });
  const myProjects = async () => (await db.list('projects', { customer_id: cust.id }, '"created_at" DESC')).filter(p => p.status !== 'cancelled');

  if (rest === '/api/me') {
    return json({ name: me.name, email: me.email, designation: me.designation, customer: cust.name, company: S.company_en || co.name,
      company_phone: S.phone1 || '', company_email: S.email || '', perm, must_change: !!(sec && yes(sec.must_change)) });
  }

  if (rest === '/api/overview') {
    const out = { perm };
    if (perm.tickets) {
      const t = await myTickets();
      out.tickets = { open: t.filter(x => !['resolved', 'closed'].includes(x.status)).length, waiting_you: t.filter(x => x.status === 'waiting_customer').length,
        recent: t.slice(0, 5).map(ticketOut) };
    }
    if (perm.projects) {
      out.projects = [];
      for (const p of (await myProjects()).slice(0, 6)) {
        const d = await sightline.projectData(db, p.id, {});
        out.projects.push({ id: p.id, number: p.number, name: p.name, status: p.status, progress: d.metrics.progress, health_label: d.metrics.health_label, days_left: d.metrics.days_left, end: d.metrics.end });
      }
      out.visits = (await db.list('work_orders', { customer_id: cust.id }, '"scheduled_date" DESC')).filter(w => w.status !== 'cancelled').slice(0, 5)
        .map(w => ({ id: w.id, number: w.number, status: w.status, work_type: w.work_type, date: w.visit_date || w.scheduled_date }));
    }
    if (perm.documents || perm.finance) {
      const docs = await myDocs();
      out.documents = docs.filter(visibleDoc).slice(0, 6);
      if (perm.documents) out.quotes_waiting = docs.filter(x => x.can_respond).length;
      if (perm.finance) { const b = balance(docs); out.balance = { due: b.due, overdue: b.overdue, credit: b.credit }; }
    }
    return json(out);
  }

  if (rest === '/api/documents') {
    if (!perm.documents && !perm.finance) need('documents');
    return json((await myDocs()).filter(visibleDoc));
  }
  const dd = /^\/api\/documents\/([0-9a-f-]{36})$/.exec(rest);
  if (dd && !post) {
    const x = (await myDocs()).find(d => d.id === dd[1]);
    if (!x || !visibleDoc(x)) return json({ error: 'Not found' }, 404);
    return json(x);
  }

  /* the customer's answer to a quotation: approve (with their PO no.), reject with a reason, put on hold, or ask for a revision */
  const qr = /^\/api\/documents\/([0-9a-f-]{36})\/respond$/.exec(rest);
  if (qr && post) {
    need('documents');
    const d = await db.get('docs', qr[1]);
    if (!d || d.customer_id !== cust.id || d.doc_type !== 'QT' || ['draft', 'cancelled'].includes(d.status)) return json({ error: 'Not found' }, 404);
    let x = {}; try { x = typeof d.extra_json === 'string' ? JSON.parse(d.extra_json || '{}') : (d.extra_json || {}); } catch (e) {}
    const prev = x.portal_response;
    if (d.status !== 'sent' || (prev && !['on_hold', 'revise'].includes(prev.status))) bad('This quotation has already been answered. Contact us to change your answer.', 409);
    const st = String(body.status || '');
    if (!['approved', 'rejected', 'on_hold', 'revise'].includes(st)) bad('Choose approve, reject, hold or revise.');
    const reason = String(body.reason || '').trim().slice(0, 2000);
    if ((st === 'rejected' || st === 'revise') && reason.length < 3) bad(st === 'rejected' ? 'Please tell us why you are rejecting the quotation.' : 'Please tell us what to change.');
    if (d.valid_until && st === 'approved' && String(d.valid_until).slice(0, 10) < today()) bad('This quotation expired on ' + String(d.valid_until).slice(0, 10) + '. Ask us for a revision instead.');
    const resp = { status: st, reason, po_no: String(body.po_no || '').trim().slice(0, 60), by: who, by_id: me.id, at: now() };
    x.portal_response = resp;
    x.portal_history = (Array.isArray(x.portal_history) ? x.portal_history : []).concat([resp]).slice(-20);
    const patch = { extra_json: x, updated_at: now() };
    if (st === 'approved') { patch.status = 'accepted'; if (resp.po_no) patch.po_no = resp.po_no; }
    await db.update('docs', d.id, patch);
    await cc.audit('quote-' + st, 'document', d.id, d.number + ' ' + st + (reason ? ': ' + reason.slice(0, 120) : ''));
    // keep the request's ticket and lead in step
    const label = { approved: 'Approved', rejected: 'Rejected', on_hold: 'Put on hold', revise: 'Revision requested' }[st];
    if (x.ticket_id) {
      const t = await db.get('service_tickets', x.ticket_id);
      if (t && t.customer_id === cust.id) {
        await db.insert('ticket_messages', { id: uid(), ticket_id: t.id, author: who, author_kind: 'customer', internal: false,
          body: 'Quotation ' + d.number + ': ' + label + (resp.po_no ? ' · PO ' + resp.po_no : '') + (reason ? '\n' + reason : ''), created_by: who, created_at: now(), updated_at: now() });
        await db.update('service_tickets', t.id, { last_message_at: now(), awaiting_staff: true, updated_at: now() });
      }
    }
    if (x.lead_id) {
      const l = await db.get('leads', x.lead_id);
      if (l && !['won', 'lost'].includes(l.stage)) {
        const lp = { updated_at: now() };
        if (st === 'approved') { lp.stage = 'won'; lp.probability = 100; }
        else if (st === 'rejected') { lp.stage = 'lost'; lp.probability = 0; lp.lost_reason = reason.slice(0, 300); }
        else lp.stage = 'negotiation';
        await db.update('leads', l.id, lp);
      }
    }
    await outreach.quoteResponse(cc, d, resp, who, cust);
    return json({ ok: true, status: st });
  }

  /* the portal bell: what we did for this customer (replies, status changes, new documents) */
  const mineN = async () => (await db.list('portal_notifications', { customer_id: cust.id }, '"created_at" DESC'))
    .filter(n => !n.portal_user_id || n.portal_user_id === me.id)
    .filter(n => perm.finance || !/^doc\//.test(n.link || '') || !/^(Tax invoice|Proforma|Payment)/.test(n.title || ''));
  if (rest === '/api/notifications' && !post) {
    const all = await mineN();
    return json({ unread: all.filter(n => !n.read_at).length, items: all.slice(0, 40).map(n => ({ id: n.id, title: n.title, body: n.body, link: n.link, at: n.created_at, read: !!n.read_at })) });
  }
  if (rest === '/api/notifications/read' && post) {
    for (const n of await mineN()) if (!n.read_at && (!body.id || n.id === body.id)) await db.update('portal_notifications', n.id, { read_at: now(), updated_at: now() });
    return json({ ok: true });
  }
  if (rest === '/api/payments') {
    need('finance');
    const docs = await myDocs();
    const b = balance(docs);
    return json({ ...b, receipts: docs.filter(d => d.type === 'RC') });
  }
  const dm = /^\/doc\/([0-9a-f-]{36})$/.exec(rest);
  if (dm) {
    const d = await db.get('docs', dm[1]);
    if (!d || d.customer_id !== cust.id || ['draft', 'cancelled'].includes(d.status)) return H.sendHTML(res, '<h1>Not found</h1>', 404);
    if (!visibleDoc({ type: d.doc_type })) return H.sendHTML(res, '<h1>Not included in your portal access</h1>', 403);
    return H.sendHTML(res, docsView.render(d, await db.list('doc_lines', { doc_id: d.id }, '"seq"'), cust, S).replace(/"\/files\/logo\?/g, '"' + base + 'logo?'));
  }

  /* projects: the same command-center figures as the wall display, client view */
  if (rest === '/api/projects') {
    need('projects');
    const out = [];
    for (const p of await myProjects()) {
      const d = await sightline.projectData(db, p.id, {});
      out.push({ id: p.id, number: p.number, name: p.name, status: p.status, location: p.location, ...d.metrics });
    }
    return json(out);
  }
  const pm = /^\/api\/projects\/([0-9a-f-]{36})$/.exec(rest);
  if (pm) {
    need('projects');
    const p = await db.get('projects', pm[1]);
    if (!p || p.customer_id !== cust.id) return json({ error: 'Not found' }, 404);
    return json(await sightline.projectData(db, p.id, {}));
  }
  if (rest === '/api/visits') {
    need('projects');
    return json((await db.list('work_orders', { customer_id: cust.id }, '"created_at" DESC')).filter(w => w.status !== 'cancelled').map(w => ({
      id: w.id, number: w.number, status: w.status, work_type: w.work_type, scheduled_date: w.scheduled_date, visit_date: w.visit_date,
      site: w.site_address, problem: w.problem_reported, work_performed: ['completed', 'signed', 'closed', 'invoiced'].includes(w.status) ? w.work_performed : '',
      recommendations: ['completed', 'signed', 'closed', 'invoiced'].includes(w.status) ? w.recommendations : '', team: w.technicians })));
  }
  const wm = /^\/print\/wo\/([0-9a-f-]{36})$/.exec(rest);
  if (wm) {
    if (!perm.projects) return H.sendHTML(res, '<h1>Not included in your portal access</h1>', 403);
    const w = await db.get('work_orders', wm[1]);
    if (!w || w.customer_id !== cust.id) return H.sendHTML(res, '<h1>Not found</h1>', 404);
    return H.sendHTML(res, (await printView.render(db, 'work_orders', w.id, S)).replace(/"\/files\/logo\?/g, '"' + base + 'logo?'));
  }
  if (rest === '/api/requests') {
    // the quotation requests this customer made, and how far each one got
    need('tickets');
    const leads = (await db.list('leads', { customer_id: cust.id }, '"created_at" DESC'));
    return json(leads.map(l => ({ id: l.id, number: l.number, title: l.title, stage: l.stage, created_at: l.created_at, service: l.service })));
  }

  /* help desk */
  if (rest === '/api/tickets' && !post) { need('tickets'); return json((await myTickets()).map(ticketOut)); }
  if (rest === '/api/tickets' && post) {
    need('tickets');
    const kind = ['it', 'service', 'visit', 'quote'].includes(body.kind) ? body.kind : 'it';
    const subject = String(body.subject || '').trim().slice(0, 200);
    if (!subject) bad('Write a short subject.');
    const details = String(body.description || '').trim().slice(0, 8000);
    const prio = ['low', 'normal', 'high', 'urgent'].includes(body.priority) ? body.priority : 'normal';
    const cat = kind === 'visit' ? 'visit_request' : kind === 'quote' ? 'quotation_request'
      : ENT_OPTS('service_tickets', 'category').includes(body.category) ? body.category : (kind === 'it' ? 'other' : 'maintenance');
    if (body.attachment && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(String(body.attachment))) bad('The attachment must be a picture.');
    let lead = null;
    if (kind === 'quote') {
      lead = await engine.createRecord(cc, 'leads', { title: subject, stage: 'new', source: 'existing_customer', company_name: cust.name, customer_id: cust.id,
        contact_name: me.name, phone: me.phone || cust.phone, email: me.email, location: body.site || cust.city, requirements: details,
        service: ENT_OPTS('leads', 'service').includes(body.service) ? body.service : 'other', priority: prio === 'urgent' ? 'high' : prio });
    }
    const t = await engine.createRecord(cc, 'service_tickets', {
      subject, description: details + (kind === 'visit' && body.preferred_date ? '\n\nPreferred visit date: ' + String(body.preferred_date).slice(0, 10) : ''),
      priority: prio, queue: kind === 'it' ? 'it_helpdesk' : kind === 'quote' ? 'sales' : 'field_service', category: cat, channel: 'portal',
      customer_id: cust.id, lead_id: lead ? lead.id : null, contact_name: me.name, phone: me.phone, email: me.email, site: String(body.site || '').slice(0, 300),
      attachment: body.attachment || null, reported_at: today() });
    await db.update('service_tickets', t.id, { portal_user_id: me.id, awaiting_staff: true, last_message_at: now() });
    await engine.notify(db, { kind: kind === 'quote' ? 'request' : 'ticket', by: who,
      title: (kind === 'quote' ? 'Quotation request ' : kind === 'visit' ? 'Site visit request ' : 'New portal ticket ') + t.number + ' · ' + cust.name,
      body: subject + (prio === 'urgent' || prio === 'high' ? ' (' + prio + ')' : ''), entity: 'service_tickets', id: t.id });
    // support@ hears about it, and the customer gets the reference number by email
    await outreach.ticketCreated(cc, await db.get('service_tickets', t.id), who, cust);
    return json({ ok: true, id: t.id, number: t.number });
  }
  const tm = /^\/api\/tickets\/([0-9a-f-]{36})(?:\/(reply|close|reopen))?$/.exec(rest);
  if (tm) {
    need('tickets');
    const t = await db.get('service_tickets', tm[1]);
    if (!t || t.customer_id !== cust.id) return json({ error: 'Not found' }, 404);
    if (!tm[2] && !post) {
      const msgs = (await db.list('ticket_messages', { ticket_id: t.id }, '"created_at"')).filter(x => !yes(x.internal))
        .map(x => ({ id: x.id, author: x.author_kind === 'staff' ? (x.author || 'Support') : x.author, kind: x.author_kind, body: x.body, at: x.created_at, picture: !!x.attachment }));
      const wos = (await db.list('work_orders', { ticket_id: t.id })).map(w => ({ id: w.id, number: w.number, status: w.status, date: w.visit_date || w.scheduled_date }));
      return json({ ticket: { ...ticketOut(t), description: t.description, has_attachment: !!t.attachment }, messages: msgs, work_orders: wos });
    }
    if (tm[2] === 'reply' && post) {
      const text = String(body.body || '').trim().slice(0, 8000);
      if (!text) bad('Write your message.');
      if (body.attachment && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(String(body.attachment))) bad('The attachment must be a picture.');
      await db.insert('ticket_messages', { id: uid(), ticket_id: t.id, author: who, author_kind: 'customer', body: text, internal: false,
        attachment: body.attachment || null, created_by: who, created_at: now(), updated_at: now() });
      const patch = { last_message_at: now(), awaiting_staff: true, updated_at: now() };
      if (['waiting_customer', 'resolved'].includes(t.status)) patch.status = t.assigned_to ? 'in_progress' : 'open';
      if (t.status === 'resolved') { patch.resolved_at = null; }
      await db.update('service_tickets', t.id, patch);
      await engine.notify(db, { kind: 'message', by: who, title: 'Reply on ' + t.number + ' · ' + cust.name, body: text.slice(0, 200), entity: 'service_tickets', id: t.id, for_user: t.assigned_to || null });
      await outreach.ticketCustomerReply(cc, t, who, cust, text, false);
      return json({ ok: true });
    }
    if (tm[2] === 'close' && post) {
      if (t.status === 'closed') bad('This ticket is already closed.');
      const rating = ['1', '2', '3', '4', '5'].includes(String(body.rating)) ? String(body.rating) : null;
      await db.update('service_tickets', t.id, { status: 'closed', closed_at: now(), resolved_at: t.resolved_at || now(), satisfaction: rating, awaiting_staff: false, updated_at: now() });
      await db.insert('ticket_messages', { id: uid(), ticket_id: t.id, author: who, author_kind: 'customer', internal: false,
        body: 'Closed by the customer' + (rating ? ' · rating ' + rating + '/5' : '') + (body.comment ? '\n' + String(body.comment).slice(0, 2000) : ''), created_by: who, created_at: now(), updated_at: now() });
      await engine.notify(db, { kind: 'ticket', by: who, title: t.number + ' closed by ' + cust.name + (rating ? ' · ' + rating + '/5' : ''), body: t.subject, entity: 'service_tickets', id: t.id, for_user: t.assigned_to || null });
      return json({ ok: true });
    }
    if (tm[2] === 'reopen' && post) {
      if (!['resolved', 'closed'].includes(t.status)) bad('This ticket is still open.');
      await db.update('service_tickets', t.id, { status: t.assigned_to ? 'assigned' : 'open', resolved_at: null, closed_at: null, awaiting_staff: true, updated_at: now() });
      await engine.notify(db, { kind: 'ticket', by: who, title: t.number + ' reopened by ' + cust.name, body: t.subject, entity: 'service_tickets', id: t.id, for_user: t.assigned_to || null });
      await outreach.ticketCustomerReply(cc, t, who, cust, String(body.reason || '').slice(0, 2000) || 'The customer reopened this ticket.', true);
      return json({ ok: true });
    }
  }
  const im = /^\/img\/(ticket|message|update)\/([0-9a-f-]{36})$/.exec(rest);
  if (im) {
    let v = '';
    if (im[1] === 'ticket') { const t = await db.get('service_tickets', im[2]); if (t && t.customer_id === cust.id && perm.tickets) v = t.attachment; }
    if (im[1] === 'message') { const x = await db.get('ticket_messages', im[2]); const t = x && !yes(x.internal) && await db.get('service_tickets', x.ticket_id); if (t && t.customer_id === cust.id && perm.tickets) v = x.attachment; }
    if (im[1] === 'update') { const u = await db.get('project_updates', im[2]); const p = u && yes(u.visible_to_client) && await db.get('projects', u.project_id); if (p && p.customer_id === cust.id && perm.projects) v = u.photo; }
    const mm = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/.exec(String(v || ''));
    if (!mm) return H.send(res, 404, 'No picture', 'text/plain');
    return H.send(res, 200, Buffer.from(mm[2], 'base64'), mm[1], { 'cache-control': 'private, max-age=86400', 'content-security-policy': "default-src 'none'", 'x-content-type-options': 'nosniff' });
  }
  return isApi ? json({ error: 'Not found' }, 404) : H.redirect(res, base);
}

const { ENTITIES } = require('./meta');
const ENT_OPTS = (ent, field) => ((ENTITIES[ent].fields.find(f => f.name === field) || {}).options || []).map(o => o.v);

/* ---------- the wall display: /wall/<company>/<key>, read only, no sign-in ---------- */
async function wall(req, res, url, H) {
  const m = /^\/wall\/([a-z0-9-]{2,40})\/([0-9a-f]{36})(\/data)?$/.exec(url.pathname);
  if (!m) return H.send(res, 404, 'Not found', 'text/plain');
  const co = (await H.P.listCompanies()).find(x => x.slug === m[1] && x.status === 'active');
  if (!co) return H.send(res, 404, 'Not found', 'text/plain');
  const db = await H.P.companyDb(co);
  await engine.prepare(db);
  const p = (await db.list('projects', { display_token: m[2] }))[0];
  if (!p || !yes(p.display_enabled)) return m[3] ? H.sendJSON(res, { error: 'This display link is switched off.' }, 404) : H.sendHTML(res, '<h1>This display link is switched off</h1>', 404);
  if (m[3]) {
    const S = await H.companySettings(db);
    const d = await sightline.projectData(db, p.id, {});
    d.company = S.company_en || co.name;
    return H.sendJSON(res, d);
  }
  const html = fs.readFileSync(path.join(WEB, 'wall.html'), 'utf8').replace(/__DATA__/g, url.pathname + '/data');
  return H.send(res, 200, html, 'text/html; charset=utf-8', { 'cache-control': 'no-store', 'x-robots-tag': 'noindex',
    'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https://api.open-meteo.com https://geocoding-api.open-meteo.com" });
}

module.exports = { sendAccess, revokeSessions, handle, wall };
