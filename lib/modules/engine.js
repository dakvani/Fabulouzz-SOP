'use strict';
/* The module engine: one set of API endpoints for every entity in meta.js.

   GET    /api/e/:entity                 list (?q= search, ?f_<field>= filter)
   GET    /api/e/:entity/:id             one record + its lines + related records
   POST   /api/e/:entity                 create or update (id in body), lines[] included
   DELETE /api/e/:entity/:id
   POST   /api/e/:entity/:id/do/:action  module actions (convert, approve, invoice…)
   GET    /api/r/:report                 dashboards and reports
   GET    /api/people                    team member names, for "assigned to" pickers  */
const { ENTITIES, parseTeam } = require('./meta');
const acc = require('./accounts');
const tna = require('./tna');
const sec = require('./security');
const docsView = require('../docs');
const { DbError, uid } = require('../store/repo');
const portal = () => require('./portal');          // loaded on first use: portal.js uses this file too
const outreach = () => require('./outreach');      // emails + portal notifications (uses this file too)
const sightline = () => require('./sightline');

const now = () => new Date().toISOString();
const today = () => tna.today();
const num = (v) => Number(v) || 0;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const bad = (msg, status) => { throw new DbError(msg, status || 400); };
const SECRET_MASK = '••••';

/* ---------------- numbering ---------------- */
async function nextNumber(db, type, pattern) {
  if (!pattern) {
    const s = await db.get('settings', 'series_' + type);
    const e = Object.values(ENTITIES).find(x => x.number && x.number.type === type);
    pattern = (s && s.value) || (e && e.number.pattern) || '{TYPE}/{YY}/{0000}';
  }
  const yy = String(new Date().getFullYear());
  const seq = await db.bump(type + '-' + yy);
  return pattern.replace('{TYPE}', type).replace('{YYYY}', yy).replace('{YY}', yy.slice(-2))
    .replace('{0000}', String(seq).padStart(4, '0'));
}

/* ---------------- first use of a company database ---------------- */
const prepared = new WeakSet();
async function prepare(db) {
  if (prepared.has(db)) return;
  const flag = await db.get('settings', 'modules_ready');
  if (!flag || flag.value !== '2') {
    await acc.seedChart(db);
    if (!(await db.count('shifts'))) {
      await db.insert('shifts', { name: 'General', start_time: '08:00', end_time: '17:00', grace_minutes: 10, break_minutes: 60,
        work_days: 'Sun,Mon,Tue,Wed,Thu', overtime_after_min: 30, created_by: 'system', created_at: now() });
    }
    await acc.backfill(db, nextNumber);
    await db.upsert('settings', { id: 'modules_ready', value: '2' });
  }
  prepared.add(db);
}

/* ---------------- shaping records ---------------- */
const permFor = (e, kind) => (e.perm && e.perm[kind]) || kind;
const isEmpty = (v) => v === undefined || v === null || String(v).trim() === '';

function labelOf(e, row) {
  if (!row) return '';
  const d = row[e.display] || '';
  if (e.number && e.display !== 'number') return row.number + (d ? ' · ' + d : '');
  return String(d || row.number || '');
}

async function labelMaps(db, e, rows) {
  const maps = {};
  const fields = e.fields.concat(e.lines ? e.lines.fields : []);
  for (const f of fields) {
    if (f.type !== 'ref' || maps[f.ref]) continue;
    const m = {};
    if (f.ref === 'customers') for (const r of await db.list('customers')) m[r.id] = r.name;
    else if (f.ref === 'items') for (const r of await db.list('items')) m[r.id] = r.part_no + ' · ' + r.name;
    else {
      const re = ENTITIES[f.ref];
      for (const r of await db.list(f.ref)) m[r.id] = f.ref === 'accounts' ? r.code + ' · ' + r.name : labelOf(re, r);
    }
    maps[f.ref] = m;
  }
  return maps;
}
function decorate(e, row, maps) {
  const o = { ...row };
  for (const f of e.fields) {
    if (f.type === 'ref' && row[f.name]) o[f.name + '__label'] = (maps[f.ref] || {})[row[f.name]] || '';
    if (f.type === 'secret') o[f.name] = row[f.name] ? SECRET_MASK : '';
  }
  o.__label = labelOf(e, row);
  return o;
}

/* body -> typed row; required, choices and defaults checked here */
function cleanRow(e, b, existing) {
  const row = {};
  for (const f of e.fields) {
    if (f.readonly || (f.hidden && !f.writable)) continue;          // writable: not on the form, but saved (drawn geometry)
    let v = b[f.name];
    if (v === undefined) {
      if (existing) continue;
      if (f.default !== undefined) v = f.default === '@today' ? today() : f.default;
    }
    if (f.type === 'secret' && (v === SECRET_MASK || (existing && isEmpty(v)))) continue;
    if (typeof v === 'string') v = v.trim();
    if (f.type === 'select' && !isEmpty(v) && !f.options.some(o => o.v === String(v))) bad(f.label + ': "' + v + '" is not one of the choices.');
    if (f.type === 'email' && !isEmpty(v) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) bad(f.label + ' does not look like an email address.');
    if (f.type === 'time' && !isEmpty(v) && !/^\d{1,2}:\d{2}$/.test(v)) bad(f.label + ' must be a time like 08:30.');
    if ((f.type === 'image' || f.type === 'signature') && !isEmpty(v) && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(v)) bad(f.label + ' must be an image.');
    row[f.name] = isEmpty(v) ? null : v;
  }
  for (const f of e.fields) {
    if (!f.required || f.readonly) continue;
    const v = row[f.name] !== undefined ? row[f.name] : existing && existing[f.name];
    if (isEmpty(v)) bad(f.label + ' is required.');
  }
  return row;
}

function cleanLines(e, lines) {
  if (!e.lines) return null;
  if (!Array.isArray(lines)) return null;
  return lines.filter(l => l && e.lines.fields.some(f => !isEmpty(l[f.name]) && f.name !== 'qty' && f.name !== 'vat_rate'))
    .map((l, i) => {
      const o = { seq: i + 1 };
      for (const f of e.lines.fields) {
        const v = typeof l[f.name] === 'string' ? l[f.name].trim() : l[f.name];
        o[f.name] = isEmpty(v) ? (f.default !== undefined ? f.default : null) : v;
      }
      return o;
    });
}

/* ---------------- module rules (before / after save) ---------------- */
const BEFORE = {
  async expenses(c, row, ex) {
    const amount = row.amount !== undefined ? row.amount : ex && ex.amount;
    const vat = row.vat !== undefined ? row.vat : ex && ex.vat;
    row.total = r2(num(amount) + num(vat));
    const was = ex ? ex.status : 'draft';
    if (row.status && row.status !== was && ['approved', 'paid', 'rejected'].includes(row.status) && !c.can('approve')) bad('Only an approver can set an expense to ' + row.status + '.', 403);
    if (ex && ['approved', 'paid'].includes(ex.status) && !c.can('approve')) bad('This expense is already ' + ex.status + '; ask an approver to change it.', 403);
  },
  async supplier_bills(c, row, ex) {
    const s = row.subtotal !== undefined ? row.subtotal : ex && ex.subtotal;
    const v = row.vat !== undefined ? row.vat : ex && ex.vat;
    row.total = r2(num(s) + num(v));
    if (!ex) row.paid_amount = 0;
    if (!row.status && !ex) row.status = 'unpaid';
  },
  async purchase_orders(c, row, ex, lines) {
    if (!lines) return;
    let sub = 0, vat = 0;
    for (const l of lines) { const v = num(l.qty) * num(l.rate); sub += v; vat += v * num(l.vat_rate) / 100; }
    row.subtotal = r2(sub); row.vat = r2(vat); row.total = r2(sub + vat);
  },
  async journal_entries(c, row, ex, lines) {
    if (ex && ex.source_type && ex.source_type !== 'manual') bad('This entry was posted automatically from ' + ex.source_ref + '. Change that document instead.', 409);
    if (!lines || !lines.length) bad('Add at least two lines (a debit and a credit).');
    let d = 0, cr = 0;
    for (const l of lines) {
      if (!l.account_id) bad('Every line needs an account.');
      if (num(l.debit) && num(l.credit)) bad('A line can have a debit or a credit, not both.');
      d += num(l.debit); cr += num(l.credit);
    }
    if (r2(d) <= 0 || Math.abs(r2(d) - r2(cr)) > 0.009) bad('Debits (' + r2(d) + ') and credits (' + r2(cr) + ') must be equal.');
    row.total = r2(d); row.source_type = 'manual';
  },
  async attendance_logs(c, row, ex) {
    const t = tna.normTime(row.punch_time !== undefined ? row.punch_time : ex && ex.punch_time);
    if (!t) bad('Punch time must look like 2026-12-12 08:00.');
    row.punch_time = t; row.punch_date = t.slice(0, 10);
    const devId = row.device_user_id !== undefined ? row.device_user_id : ex && ex.device_user_id;
    const empId = row.employee_id !== undefined ? row.employee_id : ex && ex.employee_id;
    if (empId && !devId) { const e = await c.db.get('employees', empId); if (e) row.device_user_id = e.device_user_id || e.code; }
    if (devId && !empId) { const e = await c.db.find('employees', { device_user_id: devId }); if (e) row.employee_id = e.id; }
  },
  async attendance_devices(c, row, ex) {
    if (!ex || !ex.push_token) row.push_token = c.company.slug + '.' + require('crypto').randomBytes(12).toString('hex');
  },
  async cameras(c, row, ex) {
    if (!ex || !ex.push_token) row.push_token = c.company.slug + '.' + require('crypto').randomBytes(12).toString('hex');
    if ((row.kind || (ex && ex.kind)) === 'demo') row.protocol = 'demo';
    const merged = { ...(ex || {}), ...row };
    if (merged.kind === 'face_terminal' && !ex) row.has_door = true;
    if (merged.sip_extension && !/^[\w.+*#-]{1,32}$/.test(String(merged.sip_extension))) bad('The device SIP number may only hold letters, digits and . + * # - _');
    if (!merged.stream_url && merged.ip_address) row.stream_url = sec.streamUrl(merged) || null;
    if (['dahua_http', 'hik_isapi'].includes(merged.protocol) && !merged.ip_address && merged.status !== 'inactive') bad('Enter the camera\'s IP address, or choose "Event push only" / "Demo".');
  },
  async camera_rules(c, row, ex) {
    const merged = { ...(ex || {}), ...row };
    if (!sec.RULE_TYPES.includes(merged.type)) bad('Choose a rule type.');
    if (row.geometry !== undefined && row.geometry !== null && row.geometry !== '') {
      try { JSON.parse(row.geometry); } catch (e) { bad('The drawn line or area could not be read.'); }
    }
    sec.validateRule(merged);
    const dup = (await c.db.list('camera_rules', { camera_id: merged.camera_id })).find(r => r.id !== merged.id && String(r.name).trim().toLowerCase() === String(merged.name).trim().toLowerCase());
    if (dup) bad('This camera already has a rule called "' + merged.name + '". Events are matched by name, so names must differ.');
  },
  async sip_accounts(c, row, ex) {
    const merged = { ...(ex || {}), ...row };
    if (!/^[\w.+*#-]{1,32}$/.test(String(merged.extension || ''))) bad('Enter SOP\'s extension number (letters, digits, . + * # - _).');
    if (merged.server && !/^[\w.-]{1,253}$/.test(String(merged.server))) bad('Enter the SIP server as a host name or IP address, without sip: or a port.');
    const lp = Number(merged.local_port) || 5062;
    if (lp < 1024 || lp > 65000) bad('Choose a local SIP port between 1024 and 65000.');
    const clash = (await c.db.list('sip_accounts')).find(a => a.id !== merged.id && Number(a.local_port || 5062) === lp && a.active !== false && a.active !== '0');
    if (clash) bad('Another SIP account already uses local port ' + lp + '.');
  },
  async work_orders(c, row, ex) {
    const val = (k) => row[k] !== undefined ? row[k] : ex && ex[k];
    const sig = val('customer_signature');
    const paper = truthy(val('signed_on_paper'));
    const signedNow = !!sig || paper;
    let st = row.status || (ex && ex.status) || 'scheduled';
    if (!val('customer_id') && !val('lead_id')) {
      // a numbered blank sheet goes out before anyone knows the customer; it is written on site and entered after
      const early = ['scheduled', 'in_progress', 'on_hold', 'cancelled'].includes(st) && !signedNow;
      if (val('source') !== 'walk_in') bad('Choose the customer, or the lead for a new prospect\'s site visit.');
      if (!early) bad('Enter the customer from the sheet first.');
    }
    if (signedNow && ['scheduled', 'in_progress', 'on_hold', 'completed'].includes(st)) st = row.status = 'signed';
    if (signedNow && !(ex && ex.signed_at)) row.signed_at = now();
    if (!signedNow && ex && ex.signed_at && (row.customer_signature !== undefined || row.signed_on_paper !== undefined)) {
      row.signed_at = null;
      if (['signed'].includes(st)) row.status = 'completed';
    }
    // when each stage was reached: the tracker works out ages and times to close from these
    const was = ex ? ex.status : null;
    if (st !== was) {
      if (st === 'in_progress' && !(ex && ex.started_at)) row.started_at = now();
      if (['completed', 'signed'].includes(st) && !(ex && ex.completed_at)) row.completed_at = now();
      if (st === 'closed') {
        if (!String(val('work_performed') || '').trim() && val('work_type') !== 'site_survey' && val('work_type') !== 'consultation') bad('Enter the work performed before closing the work order.');
        if (!signedNow) bad('Close it once the customer has signed: on screen, or tick "Customer signed the printed sheet".');
        row.closed_at = now(); row.closed_by = c.userName;
        if (!(ex && ex.completed_at)) row.completed_at = row.completed_at || now();
      }
      if (was === 'closed' && st !== 'closed' && st !== 'invoiced') { row.closed_at = null; row.closed_by = null; }
    }
    // the visit team: [{ role, name }]; `technicians` keeps the names for lists, boards and search
    if (row.team !== undefined) {
      const team = parseTeam(row.team, true);
      row.team = team.length ? JSON.stringify(team) : null;
      row.technicians = team.map(t => t.name).join(', ') || null;
    } else if (row.technicians && !(ex && ex.team)) {
      row.team = JSON.stringify(parseTeam(null, false, row.technicians));   // set from a ticket's assignee, demo data, imports
    }
  },
  async leads(c, row, ex) {
    const PROB = { new: 10, contacted: 20, qualified: 40, site_survey: 50, proposal: 60, negotiation: 75, won: 100, lost: 0 };
    if (row.stage && (!ex || ex.stage !== row.stage) && (row.probability === undefined || !ex || String(row.probability) === String(ex.probability))) row.probability = PROB[row.stage];
  },
  async leaves(c, row, ex) {
    const f = row.from_date || (ex && ex.from_date), t = row.to_date || (ex && ex.to_date);
    if (f && t && t < f) bad('The leave ends before it starts.');
  },
  async service_tickets(c, row, ex) {
    const val = (k) => row[k] !== undefined ? row[k] : ex && ex[k];
    if (!ex) {
      const due = slaDue(c.S, val('priority') || 'normal');
      row.sla_respond_by = due.respond; row.sla_resolve_by = due.resolve;
    } else if (row.priority && row.priority !== ex.priority && !['resolved', 'closed'].includes(val('status'))) {
      const due = slaDue(c.S, row.priority, ex.created_at);
      row.sla_respond_by = due.respond; row.sla_resolve_by = due.resolve;
    }
    // someone is named: an open ticket becomes "assigned"
    if (row.assigned_to && (!ex || ex.assigned_to !== row.assigned_to) && (row.status || (ex && ex.status) || 'open') === 'open') row.status = 'assigned';
    const st = row.status || (ex && ex.status) || 'open', was = ex ? ex.status : null;
    if (st !== was) {
      if (st === 'resolved' && !(ex && ex.resolved_at)) row.resolved_at = now();
      if (st === 'closed') { row.closed_at = now(); if (!(ex && ex.resolved_at)) row.resolved_at = now(); }
      if (['open', 'assigned', 'in_progress', 'waiting_customer'].includes(st) && was && ['resolved', 'closed'].includes(was)) { row.resolved_at = null; row.closed_at = null; }
    }
  },
  async ticket_messages(c, row, ex) {
    if (ex) bad('Messages cannot be changed once sent. Add a new one instead.', 409);
    const t = await c.db.get('service_tickets', row.ticket_id);
    if (!t) bad('Ticket not found.', 404);
    row.author = row.author || c.userName;
    row.author_kind = row.author_kind === 'system' ? 'system' : 'staff';
  },
  async projects(c, row, ex) {
    const val = (k) => row[k] !== undefined ? row[k] : ex && ex[k];
    const s = val('safety_score');
    if (s !== null && s !== undefined && s !== '' && (Number(s) < 0 || Number(s) > 100)) bad('Site safety index must be between 0 and 100.');
    for (const k of ['latitude', 'longitude']) {
      const v = val(k), lim = k === 'latitude' ? 90 : 180;
      if (v !== null && v !== undefined && v !== '' && (isNaN(Number(v)) || Math.abs(Number(v)) > lim)) bad('Site ' + k + ' must be a number between -' + lim + ' and ' + lim + '.');
    }
    if (row.display_widgets) {
      let w; try { w = JSON.parse(row.display_widgets); } catch (e) { bad('Dashboard widgets could not be read.'); }
      if (!Array.isArray(w) || w.some(x => typeof x !== 'string' || !/^[a-z_]{2,30}$/.test(x))) bad('Dashboard widgets must be a list of widget names.');
    }
    // the wall display key is made the first time the link is switched on, and kept after that
    if (truthy(val('display_enabled')) && !(ex && ex.display_token)) row.display_token = require('crypto').randomBytes(18).toString('hex');
  },
};

const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true';

/* help desk service levels: hours to the first reply and to the fix, by priority.
   Settings sla_respond_<priority> / sla_resolve_<priority> (hours) override them. */
const SLA = { respond: { urgent: 1, high: 4, normal: 8, low: 24 }, resolve: { urgent: 8, high: 24, normal: 72, low: 120 } };
function slaDue(S, priority, from) {
  const base = from ? Date.parse(from) : Date.now();
  const h = (kind) => Number((S || {})['sla_' + kind + '_' + priority]) || SLA[kind][priority] || SLA[kind].normal;
  return { respond: new Date(base + h('respond') * 36e5).toISOString(), resolve: new Date(base + h('resolve') * 36e5).toISOString() };
}

/* staff notifications: the bell at the top of every page. for_user empty = everyone in the company */
async function notify(db, n) {
  const row = { id: uid(), title: String(n.title || '').slice(0, 200), body: String(n.body || '').slice(0, 2000), kind: n.kind || 'info',
    link_entity: n.entity || null, link_id: n.id || null, for_user: n.for_user || null, read_by: '[]',
    created_by: n.by || 'system', created_at: now(), updated_at: now() };
  await db.insert('notifications', row);
  return row;
}

const AFTER = {
  async expenses(c, row) { await acc.postExpense(c.db, row, nextNumber); },
  async supplier_bills(c, row) { await acc.postBill(c.db, row, nextNumber); },
  async supplier_payments(c, row, ex) {
    await acc.postPayment(c.db, row, nextNumber);
    await acc.refreshBill(c.db, row.bill_id);
    if (ex && ex.bill_id && ex.bill_id !== row.bill_id) await acc.refreshBill(c.db, ex.bill_id);
  },
  async project_tasks(c, row) { await recalcProject(c.db, row.project_id); },
  async lead_followups(c, row) {
    const lead = await c.db.get('leads', row.lead_id);
    if (!lead) return;
    const patch = { updated_at: now() };
    if (row.next_date) patch.next_followup = row.next_date;
    if (lead.stage === 'new') patch.stage = 'contacted';
    await c.db.update('leads', lead.id, patch);
  },
  async work_orders(c, row, ex) {
    if (row.ticket_id && ['completed', 'signed', 'closed'].includes(row.status)) {
      const t = await c.db.get('service_tickets', row.ticket_id);
      if (t && !['resolved', 'closed'].includes(t.status)) {
        await c.db.update('service_tickets', t.id, { status: 'resolved', resolved_at: t.resolved_at || now(),
          resolution: t.resolution || ('Site visit ' + row.number + ' completed.' + (row.work_performed ? '\n' + row.work_performed : '')), updated_at: now() });
        await c.db.insert('ticket_messages', { id: uid(), ticket_id: t.id, author: c.userName, author_kind: 'system', internal: false,
          body: 'Work order ' + row.number + ' is done' + (row.visit_date ? ' (visit ' + row.visit_date + ')' : '') + '. The ticket is resolved.', created_by: c.userName, created_at: now(), updated_at: now() });
      }
    }
    // a newly named technician hears about the visit
    if (row.technicians && (!ex || ex.technicians !== row.technicians) && !['closed', 'invoiced', 'cancelled'].includes(row.status)) {
      const before = new Set(String(ex && ex.technicians || '').split(',').map(s => s.trim()));
      for (const name of String(row.technicians).split(',').map(s => s.trim()).filter(n => n && !before.has(n) && n !== c.userName)) {
        await notify(c.db, { kind: 'work_order', title: 'Work order ' + row.number + ' assigned to you', body: [row.site_address, row.scheduled_date ? 'Scheduled ' + row.scheduled_date : ''].filter(Boolean).join(' · '),
          entity: 'work_orders', id: row.id, for_user: name, by: c.userName });
      }
    }
  },
  async service_tickets(c, row, ex) {
    if (row.assigned_to && (!ex || ex.assigned_to !== row.assigned_to) && row.assigned_to !== c.userName) {
      await notify(c.db, { kind: 'ticket', title: 'Ticket ' + row.number + ' assigned to you', body: row.subject, entity: 'service_tickets', id: row.id, for_user: row.assigned_to, by: c.userName });
    }
    // the customer hears when staff resolve, close or wait on them (email + portal bell)
    if (ex && row.status && row.status !== ex.status && c.user && !String(c.user.id || '').startsWith('portal:')) {
      const t = await c.db.get('service_tickets', ex.id);
      if (t) await outreach().ticketStatus(c, t, row.status, row.resolution || t.resolution || '');
    }
  },
  async ticket_messages(c, row) {
    const t = await c.db.get('service_tickets', row.ticket_id);
    if (!t) return;
    const patch = { last_message_at: now(), updated_at: now() };
    if (row.author_kind === 'staff' && !truthy(row.internal)) {
      patch.awaiting_staff = false;
      if (!t.first_response_at) patch.first_response_at = now();
      if (['open', 'assigned'].includes(t.status)) patch.status = 'in_progress';
    }
    await c.db.update('service_tickets', t.id, patch);
    // a staff reply reaches the customer by email and in the portal ("Resolved: …" goes out with the status change instead)
    if (row.author_kind === 'staff' && !truthy(row.internal) && !/^Resolved: /.test(String(row.body || ''))) await outreach().ticketStaffReply(c, t, row);
  },
};
const AFTER_DELETE = {
  async expenses(c, row) { await acc.unpost(c.db, 'expense', row.id); await acc.unpost(c.db, 'expense-pay', row.id); },
  async supplier_bills(c, row) { await acc.unpost(c.db, 'bill', row.id); },
  async supplier_payments(c, row) { await acc.unpost(c.db, 'payment', row.id); await acc.refreshBill(c.db, row.bill_id); },
  async project_tasks(c, row) { await recalcProject(c.db, row.project_id); },
};
const BEFORE_DELETE = {
  async journal_entries(c, row) { if (row.source_type && row.source_type !== 'manual') bad('Automatic entries go away when their source document is deleted or cancelled.', 409); },
};

async function recalcProject(db, projectId) {
  if (!projectId) return 0;
  const tasks = (await db.list('project_tasks', { project_id: projectId })).filter(t => t.status !== 'blocked' || true);
  let w = 0, done = 0;
  for (const t of tasks) {
    const weight = num(t.est_hours) || 1;
    w += weight;
    if (t.status === 'done') done += weight; else if (t.status === 'review') done += weight * 0.8; else if (t.status === 'in_progress') done += weight * 0.4;
  }
  const progress = w ? Math.round(done / w * 100) : 0;
  await db.update('projects', projectId, { progress, updated_at: now() });
  return progress;
}

/* ---------------- helpers used by actions ---------------- */
async function ensureCustomer(c, lead) {
  if (lead.customer_id) return lead.customer_id;
  const name = lead.company_name || lead.contact_name;
  if (!name) bad('Enter the prospect company or contact name first.');
  const ex = (await c.db.list('customers')).find(x => x.name.toLowerCase() === name.toLowerCase());
  const id = ex ? ex.id : await c.db.insert('customers', { name, contact: lead.contact_name || '', phone: lead.phone || '', email: lead.email || '',
    address1: lead.location || '', country: 'Saudi Arabia', created_at: now(), updated_at: now() });
  if (!ex && lead.contact_name) {
    await c.db.insert('contacts', { name: lead.contact_name, customer_id: id, phone: lead.phone || null, email: lead.email || null,
      is_primary: true, created_by: c.userName, created_at: now(), updated_at: now() });
  }
  await c.db.update('leads', lead.id, { customer_id: id, updated_at: now() });
  if (!ex) await c.audit('create', 'customer', id, name + ' (from lead ' + lead.number + ')');
  return id;
}

async function createDoc(c, type, fields, lines) {
  const S = c.S;
  const id = uid();
  const number = await nextNumber(c.db, type, S['series_' + type]);
  await c.db.tx(async (t) => {
    await t.insert('docs', {
      id, doc_type: type, number, doc_date: today(), customer_id: fields.customer_id || null,
      subject: fields.subject || '', subject_ar: fields.subject_ar || '', ref_quote: fields.ref_quote || '', po_no: fields.po_no || '',
      valid_until: type === 'QT' ? new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10) : null, due_date: null,
      delivery_days: '', vat_rate: S.vat_rate || '15', discount_pct: '0', notes: fields.notes || '',
      terms: S['terms_' + type] || S.terms_default || '', status: 'draft', extra_json: fields.extra || {},
      created_by: c.userName, created_at: now(), updated_at: now(),
    });
    let seq = 1;
    for (const l of lines || []) {
      await t.insert('doc_lines', { id: uid(), doc_id: id, seq: seq++, item_id: l.item_id || null, part_no: l.part_no || '', name: l.name || '',
        description: l.description || '', description_ar: l.description_ar || '', qty: l.qty || 0, uom: l.uom || '',
        rate: l.rate || 0, vat_rate: l.vat_rate === undefined || l.vat_rate === '' ? (S.vat_rate || 15) : l.vat_rate });
    }
  });
  await acc.postDoc(c.db, await c.db.get('docs', id), nextNumber);
  await c.audit('create', 'document', id, number + ' created from ' + fields.from);
  return { id, number };
}

/* ---------------- actions ---------------- */
const ACTIONS = {
  leads: {
    async to_customer(c, lead) {
      const id = await ensureCustomer(c, lead);
      return { message: 'Customer ready', open: { view: 'crm360:' + id } };
    },
    async to_quotation(c, lead) {
      const cust = await ensureCustomer(c, lead);
      const d = await createDoc(c, 'QT', { customer_id: cust, subject: lead.title, notes: lead.requirements || '', from: 'lead ' + lead.number, extra: { lead_id: lead.id } }, []);
      const patch = { customer_link: d.number, updated_at: now() };
      if (['new', 'contacted', 'qualified', 'site_survey'].includes(lead.stage)) patch.stage = 'proposal';
      await c.db.update('leads', lead.id, patch);
      return { message: 'Quotation ' + d.number + ' created', open: { view: 'edit:' + d.id } };
    },
    async to_survey(c, lead) {
      const cust = await ensureCustomer(c, lead);
      const wo = await createRecord(c, 'work_orders', { customer_id: cust, lead_id: lead.id, work_type: 'site_survey', status: 'scheduled', source: 'lead',
        site_address: lead.location, contact_person: lead.contact_name, contact_phone: lead.phone, problem_reported: lead.requirements || lead.title,
        scheduled_date: today() });
      if (['new', 'contacted', 'qualified'].includes(lead.stage)) await c.db.update('leads', lead.id, { stage: 'site_survey', updated_at: now() });
      return { message: 'Site survey ' + wo.number + ' scheduled', open: { entity: 'work_orders', id: wo.id } };
    },
    async to_project(c, lead) {
      const cust = await ensureCustomer(c, lead);
      const p = await createRecord(c, 'projects', { name: lead.title, customer_id: cust, lead_id: lead.id, status: 'planning',
        contract_value: lead.est_value, location: lead.location, description: lead.requirements, manager: lead.owner, start_date: today() });
      await c.db.update('leads', lead.id, { stage: 'won', probability: 100, project_link: p.number, updated_at: now() });
      return { message: 'Lead won · project ' + p.number + ' created', open: { entity: 'projects', id: p.id } };
    },
    async lost(c, lead, b) {
      await c.db.update('leads', lead.id, { stage: 'lost', probability: 0, lost_reason: b.reason || lead.lost_reason || '', updated_at: now() });
      return { message: 'Marked lost' };
    },
  },
  projects: {
    async recalc(c, p) { return { message: 'Progress ' + await recalcProject(c.db, p.id) + '%' }; },
    async dashboard(c, p) { return { open: { view: 'proj:dash:' + p.id } }; },
    async report(c, p) { return { open: { print: '/print/projects/' + p.id } }; },
    async wall_key(c, p) {
      // a new link: screens showing the old one stop updating
      await c.db.update('projects', p.id, { display_token: require('crypto').randomBytes(18).toString('hex'), updated_at: now() });
      return { message: 'New wall display link made. Update it on the wall screen.' };
    },
    async to_work_order(c, p) {
      if (!p.customer_id) bad('Set the project\'s customer first.');
      const wo = await createRecord(c, 'work_orders', { customer_id: p.customer_id, project_id: p.id, source: 'project', work_type: 'installation',
        status: 'scheduled', site_address: p.location, contact_person: p.client_contact, contact_phone: p.client_phone,
        problem_reported: p.name, scheduled_date: today(), report_mode: 'print_first' });
      return { message: 'Work order ' + wo.number + ' created for ' + p.number, open: { entity: 'work_orders', id: wo.id } };
    },
  },
  portal_users: {
    async invite(c, u) { return portal().sendAccess(c, u); },
    async revoke(c, u) { return portal().revokeSessions(c, u); },
  },
  project_milestones: {
    async invoice(c, m) {
      if (m.status === 'invoiced') bad('This milestone is already invoiced (' + m.invoice_number + ').');
      const p = await c.db.get('projects', m.project_id);
      if (!p || !p.customer_id) bad('Set the project\'s customer first.');
      const d = await createDoc(c, 'INV', { customer_id: p.customer_id, subject: p.name, po_no: p.po_ref, ref_quote: p.number, from: 'milestone ' + m.name },
        [{ name: m.name, description: p.name + ' - ' + m.name, qty: 1, uom: 'Lot', rate: m.amount }]);
      await c.db.update('project_milestones', m.id, { status: 'invoiced', invoice_number: d.number, updated_at: now() });
      return { message: 'Invoice ' + d.number + ' created', open: { view: 'edit:' + d.id } };
    },
  },
  service_tickets: {
    /* a quotation request from the portal: open the quotation already made for it, or start one */
    async to_quotation(c, t) {
      const docs = (await c.db.list('docs', { doc_type: 'QT' })).filter(d => { try { return JSON.parse(d.extra_json || '{}').ticket_id === t.id; } catch (e) { return false; } });
      if (docs.length) return { message: 'Quotation ' + docs[0].number + ' for this request', open: { view: 'edit:' + docs[0].id } };
      let custId = t.customer_id, lead = t.lead_id ? await c.db.get('leads', t.lead_id) : null;
      if (!custId && lead) custId = await ensureCustomer(c, lead);
      if (!custId) bad('Choose the ticket\'s customer first.');
      const d = await createDoc(c, 'QT', { customer_id: custId, subject: t.subject, notes: t.description || '', from: 'ticket ' + t.number,
        extra: { ticket_id: t.id, lead_id: t.lead_id || null } }, []);
      if (lead) {
        const patch = { customer_link: d.number, updated_at: now() };
        if (['new', 'contacted', 'qualified', 'site_survey'].includes(lead.stage)) patch.stage = 'proposal';
        await c.db.update('leads', lead.id, patch);
      }
      await c.db.insert('ticket_messages', { id: uid(), ticket_id: t.id, author: c.userName, author_kind: 'system', internal: false,
        body: 'Quotation ' + d.number + ' is being prepared. You will be able to review and approve it here in the portal.', created_by: c.userName, created_at: now(), updated_at: now() });
      if (['open', 'assigned'].includes(t.status)) await c.db.update('service_tickets', t.id, { status: 'in_progress', updated_at: now() });
      return { message: 'Quotation ' + d.number + ' created', open: { view: 'edit:' + d.id } };
    },
    async to_work_order(c, t) {
      if (!t.customer_id && !t.lead_id) bad('Choose the ticket\'s customer first.');
      const map = { installation: 'installation', maintenance: 'corrective_maintenance', repair: 'repair', inspection: 'inspection', survey: 'site_survey',
        complaint: 'corrective_maintenance', visit_request: 'inspection', quotation_request: 'site_survey', hardware: 'repair', network: 'corrective_maintenance',
        printer: 'repair', cctv: 'corrective_maintenance' };
      const wo = await createRecord(c, 'work_orders', { customer_id: t.customer_id, ticket_id: t.id, lead_id: t.lead_id, status: 'scheduled',
        source: t.channel === 'portal' ? 'portal' : 'helpdesk',
        work_type: map[t.category] || 'corrective_maintenance', priority: t.priority, site_address: t.site, contact_person: t.contact_name,
        contact_phone: t.phone, technicians: t.assigned_to, problem_reported: t.subject + (t.description ? '\n' + t.description : ''), scheduled_date: today() });
      if (['open'].includes(t.status)) await c.db.update('service_tickets', t.id, { status: 'assigned', updated_at: now() });
      await c.db.insert('ticket_messages', { id: uid(), ticket_id: t.id, author: c.userName, author_kind: 'system', internal: false,
        body: 'A site visit is planned: work order ' + wo.number + '.', created_by: c.userName, created_at: now(), updated_at: now() });
      return { message: 'Work order ' + wo.number + ' created', open: { entity: 'work_orders', id: wo.id } };
    },
    async take(c, t) {
      return saveVia(c, 'service_tickets', t, { assigned_to: c.userName, status: ['open', 'assigned'].includes(t.status) ? 'in_progress' : t.status }, 'Assigned to you');
    },
    async resolve(c, t, b) {
      if (['resolved', 'closed'].includes(t.status)) bad('This ticket is already ' + t.status + '.');
      const text = String(b.reason || '').trim();
      if (text) await createRecord(c, 'ticket_messages', { ticket_id: t.id, body: 'Resolved: ' + text });
      return saveVia(c, 'service_tickets', await c.db.get('service_tickets', t.id), { status: 'resolved', resolution: text || t.resolution }, 'Resolved');
    },
    async close(c, t) {
      if (t.status === 'closed') bad('This ticket is already closed.');
      return saveVia(c, 'service_tickets', t, { status: 'closed' }, 'Closed');
    },
    async reopen(c, t) {
      if (!['resolved', 'closed'].includes(t.status)) bad('Only a resolved or closed ticket can be reopened.');
      return saveVia(c, 'service_tickets', t, { status: t.assigned_to ? 'assigned' : 'open' }, 'Reopened');
    },
  },
  work_orders: {
    async start(c, wo) {
      if (!['scheduled', 'on_hold'].includes(wo.status)) bad('Only an open or on-hold work order can be started.');
      const t = new Date();
      return saveVia(c, 'work_orders', wo, { status: 'in_progress', visit_date: wo.visit_date || today(),
        time_in: wo.time_in || String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0') }, 'Visit started');
    },
    async complete(c, wo) {
      if (!['scheduled', 'in_progress', 'on_hold'].includes(wo.status)) bad('This work order is already ' + wo.status.replace('_', ' ') + '.');
      const t = new Date();
      return saveVia(c, 'work_orders', wo, { status: 'completed', visit_date: wo.visit_date || today(),
        time_out: wo.time_out || String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0') }, 'Work done · waiting for the customer\'s signature');
    },
    async hold(c, wo, b) {
      if (['closed', 'invoiced', 'cancelled'].includes(wo.status)) bad('This work order is already ' + wo.status + '.');
      const why = String(b.reason || '').trim();
      return saveVia(c, 'work_orders', wo, { status: 'on_hold', internal_notes: [wo.internal_notes, why ? 'On hold ' + today() + ': ' + why : ''].filter(Boolean).join('\n') }, 'On hold');
    },
    async close(c, wo) {
      if (['closed', 'invoiced'].includes(wo.status)) bad('This work order is already ' + wo.status + '.');
      if (wo.status === 'cancelled') bad('A cancelled work order cannot be closed. Reopen it first.');
      return saveVia(c, 'work_orders', wo, { status: 'closed' }, 'Closed');
    },
    async reopen(c, wo) {
      if (!['closed', 'cancelled', 'on_hold'].includes(wo.status)) bad('Only a closed, cancelled or on-hold work order can be reopened.');
      const signed = !!wo.customer_signature || truthy(wo.signed_on_paper);
      return saveVia(c, 'work_orders', wo, { status: signed ? 'signed' : wo.completed_at ? 'completed' : wo.started_at ? 'in_progress' : 'scheduled' }, 'Reopened');
    },
    async follow_up(c, wo) {
      const nwo = await createRecord(c, 'work_orders', { customer_id: wo.customer_id, lead_id: wo.lead_id, project_id: wo.project_id, ticket_id: wo.ticket_id,
        source: wo.source, work_type: wo.work_type, priority: wo.priority, site_address: wo.site_address, contact_person: wo.contact_person,
        contact_phone: wo.contact_phone, team: wo.team, report_mode: wo.report_mode, scheduled_date: wo.next_visit || today(),
        problem_reported: 'Follow-up of ' + wo.number + (wo.recommendations ? '\n' + wo.recommendations : wo.problem_reported ? '\n' + wo.problem_reported : '') });
      return { message: 'Follow-up ' + nwo.number + ' scheduled', open: { entity: 'work_orders', id: nwo.id } };
    },
    async invoice(c, wo) {
      if (wo.status === 'invoiced') bad('Already invoiced: ' + wo.invoice_number);
      if (!['completed', 'signed', 'closed'].includes(wo.status)) bad('Complete the work order (and get the customer\'s signature) before invoicing.');
      if (!wo.customer_id) bad('Choose the customer first: a prospect from a lead becomes a customer with the lead\'s "Make customer" button.');
      const mats = await c.db.list('wo_materials', { parent_id: wo.id }, '"seq"');
      const lines = mats.map(m => ({ item_id: m.item_id, part_no: m.part_no, name: m.description, description: m.description, qty: m.qty, uom: m.uom, rate: m.rate }));
      const labour = r2(num(wo.labour_hours) * num(wo.labour_rate));
      if (labour > 0) lines.push({ name: 'Labour', description: 'Technician labour - ' + num(wo.labour_hours) + ' hours (' + wo.number + ')', qty: wo.labour_hours, uom: 'Hour', rate: wo.labour_rate });
      if (!lines.length) bad('Add materials or labour hours to the work order first.');
      const tk = wo.ticket_id ? await c.db.get('service_tickets', wo.ticket_id) : null;
      const d = await createDoc(c, 'INV', { customer_id: wo.customer_id, subject: 'Maintenance service as per site visit report ' + wo.number,
        ref_quote: wo.number, po_no: '', notes: tk ? 'Ticket ' + tk.number : '', extra: { work_order: wo.number }, from: 'work order ' + wo.number }, lines);
      await c.db.update('work_orders', wo.id, { status: 'invoiced', invoice_number: d.number, invoice_doc_id: d.id, updated_at: now() });
      if (tk) await c.db.update('service_tickets', tk.id, { status: 'closed', updated_at: now() });
      return { message: 'Invoice ' + d.number + ' created from ' + wo.number, open: { view: 'edit:' + d.id } };
    },
  },
  activities: {
    async done(c, a) { await c.db.update('activities', a.id, { status: 'done', updated_at: now() }); return { message: 'Done' }; },
  },
  expenses: {
    async submit(c, e) {
      if (e.status !== 'draft' && e.status !== 'rejected') bad('Only draft or rejected expenses can be submitted.');
      return setStatus(c, 'expenses', e, { status: 'submitted' }, 'Submitted for approval');
    },
    async approve(c, e) {
      if (!['draft', 'submitted', 'rejected'].includes(e.status)) bad('This expense is already ' + e.status + '.');
      return setStatus(c, 'expenses', e, { status: 'approved', approved_by: c.userName, approved_at: now() }, 'Approved and posted to accounts');
    },
    async reject(c, e) { return setStatus(c, 'expenses', e, { status: 'rejected' }, 'Rejected'); },
    async paid(c, e) {
      if (!['approved', 'submitted', 'draft'].includes(e.status)) bad('This expense is ' + e.status + '.');
      return setStatus(c, 'expenses', e, { status: 'paid', approved_by: e.approved_by || c.userName, approved_at: e.approved_at || now() }, 'Marked paid');
    },
  },
  purchase_orders: {
    async receive(c, po) {
      for (const l of await c.db.list('po_lines', { parent_id: po.id })) await c.db.update('po_lines', l.id, { received_qty: l.qty });
      await c.db.update('purchase_orders', po.id, { status: 'received', updated_at: now() });
      return { message: 'All items received' };
    },
    async bill(c, po) {
      if (po.status === 'billed') bad('A bill already exists for this PO.');
      const b = await createRecord(c, 'supplier_bills', { supplier_id: po.supplier_id, po_id: po.id, project_id: po.project_id, bill_date: today(),
        subtotal: po.subtotal, vat: po.vat, notes: 'Against ' + po.number });
      await c.db.update('purchase_orders', po.id, { status: 'billed', updated_at: now() });
      return { message: 'Bill ' + b.number + ' created', open: { entity: 'supplier_bills', id: b.id } };
    },
  },
  attendance_devices: {
    async test(c, d) { return tna.testDevice(c.db, d); },
    async sync(c, d) { return tna.syncDevice(c.db, d); },
  },
  cameras: {
    async test(c, cam) { return sec.test(c.db, cam); },
    async settings(c, cam) { return { open: { view: 'sec:device:' + cam.id } }; },
    async apply_ai(c, cam) { return sec.applyAi(cam); },
    async door_open(c, cam) { return sec.door(c.db, cam, 'open', c.userName); },
    async door_close(c, cam) { return sec.door(c.db, cam, 'close', c.userName); },
    async simulate(c, cam, b) { return sec.simulate(c.db, cam, b.category, { nextNumber, by: c.userName, slug: c.company.slug }); },
    async read_rules(c, cam) { return sec.readRules(c.db, cam); },
    async call(c, cam, b) { const call = await require('./intercom').dial(c.company.slug, c.db, cam, c.userName, b.via); return { message: 'Calling ' + cam.name, call }; },
  },
  camera_rules: {
    async push(c, r) { return sec.pushRule(c.db, r); },
    async test(c, r) { return sec.testRule(c.db, r, { nextNumber, by: c.userName, slug: c.company.slug }); },
  },
  camera_events: {
    async ack(c, ev) { await c.db.update('camera_events', ev.id, { acknowledged: true, updated_at: now() }); return { message: 'Acknowledged' }; },
  },
};

/* change a record through the same checks as a save from the form (choices, required fields, module rules) */
async function saveVia(c, entity, row, patch, message) {
  const e = ENTITIES[entity];
  const clean = cleanRow(e, patch, row);
  if (BEFORE[entity]) await BEFORE[entity](c, clean, row, null);
  clean.updated_at = now();
  await c.db.update(entity, row.id, clean);
  const fresh = await c.db.get(entity, row.id);
  if (AFTER[entity]) await AFTER[entity](c, fresh, row);
  return { message };
}

async function setStatus(c, entity, row, patch, message) {
  await c.db.update(entity, row.id, { ...patch, updated_at: now() });
  const fresh = await c.db.get(entity, row.id);
  if (AFTER[entity]) await AFTER[entity](c, fresh, row);
  await c.audit('update', entity, row.id, (row.number || '') + ' ' + message.toLowerCase());
  return { message };
}

/* create a record through the same rules as the API */
async function createRecord(c, entity, body) {
  const e = ENTITIES[entity];
  const row = cleanRow(e, body, null);
  if (BEFORE[entity]) await BEFORE[entity](c, row, null, null);
  row.id = uid();
  if (e.number) row.number = await nextNumber(c.db, e.number.type, c.S['series_' + e.number.type]);
  Object.assign(row, { created_by: c.userName, created_at: now(), updated_at: now() });
  await c.db.insert(entity, row);
  const fresh = await c.db.get(entity, row.id);
  if (AFTER[entity]) await AFTER[entity](c, fresh, null);
  await c.audit('create', entity, row.id, labelOf(e, fresh));
  return fresh;
}

/* ---------------- reports ---------------- */
async function docTotals(db) {
  const lines = {};
  for (const l of await db.list('doc_lines')) (lines[l.doc_id] = lines[l.doc_id] || []).push(l);
  return (await db.list('docs')).map(d => ({ ...d, total: docsView.totals(lines[d.id] || [], d.discount_pct).total }));
}
const ym = (d) => String(d || '').slice(0, 7);
function lastMonths(n) {
  const out = [], d = new Date();
  d.setDate(1);
  for (let i = n - 1; i >= 0; i--) { const x = new Date(d.getFullYear(), d.getMonth() - i, 1); out.push(x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0')); }
  return out;
}

async function dashboard(c) {
  const db = c.db, t = today(), month = t.slice(0, 7), year = t.slice(0, 4);
  const docs = await docTotals(db);
  const live = (d) => d.status !== 'cancelled';
  const inv = docs.filter(d => d.doc_type === 'INV' && live(d));
  const rc = docs.filter(d => d.doc_type === 'RC' && live(d)).map(d => { let x = {}; try { x = JSON.parse(d.extra_json || '{}'); } catch (e) {} return { ...d, paid: num(x.paid_amount) }; });
  const months = lastMonths(12);
  const expenses = (await db.list('expenses')).filter(e => ['approved', 'paid'].includes(e.status));
  const bills = (await db.list('supplier_bills')).filter(b => b.status !== 'cancelled');
  const series = months.map(m => ({
    month: m,
    sales: r2(inv.filter(d => ym(d.doc_date) === m).reduce((s, d) => s + d.total, 0)),
    received: r2(rc.filter(d => ym(d.doc_date) === m).reduce((s, d) => s + d.paid, 0)),
    costs: r2(expenses.filter(e => ym(e.date) === m).reduce((s, e) => s + num(e.total), 0) + bills.filter(b => ym(b.bill_date) === m).reduce((s, b) => s + num(b.total), 0)),
  }));
  const ar = await acc.receivables(db);
  const ap = await acc.payables(db);
  const leads = await db.list('leads');
  const openLeads = leads.filter(l => !['won', 'lost'].includes(l.stage));
  const STAGES = ENTITIES.leads.fields.find(f => f.name === 'stage').options;
  const pipeline = STAGES.map(s => ({ stage: s.v, label: s.l, count: leads.filter(l => l.stage === s.v).length,
    value: r2(leads.filter(l => l.stage === s.v).reduce((x, l) => x + num(l.est_value), 0)) }));
  const tickets = await db.list('service_tickets');
  const wos = await db.list('work_orders');
  const projects = await db.list('projects');
  const tasks = await db.list('project_tasks');
  const activities = await db.list('activities');
  const cust = {};
  for (const x of await db.list('customers')) cust[x.id] = x.name;
  const pendingExp = (await db.list('expenses')).filter(e => e.status === 'submitted');
  const pos = (await db.list('purchase_orders')).filter(p => ['draft', 'sent', 'partial'].includes(p.status));
  const out = {
    today: t,
    kpi: {
      sales_month: r2(inv.filter(d => ym(d.doc_date) === month).reduce((s, d) => s + d.total, 0)),
      sales_year: r2(inv.filter(d => String(d.doc_date).startsWith(year)).reduce((s, d) => s + d.total, 0)),
      received_month: r2(rc.filter(d => ym(d.doc_date) === month).reduce((s, d) => s + d.paid, 0)),
      receivable: ar.total, payable: ap.total,
      quotes_open: r2(docs.filter(d => d.doc_type === 'QT' && ['draft', 'sent'].includes(d.status)).reduce((s, d) => s + d.total, 0)),
      quotes_open_count: docs.filter(d => d.doc_type === 'QT' && ['draft', 'sent'].includes(d.status)).length,
      pipeline_value: r2(openLeads.reduce((s, l) => s + num(l.est_value), 0)),
      weighted_pipeline: r2(openLeads.reduce((s, l) => s + num(l.est_value) * num(l.probability) / 100, 0)),
      leads_open: openLeads.length,
      followups_due: openLeads.filter(l => l.next_followup && l.next_followup <= t).length,
      tickets_open: tickets.filter(x => !['resolved', 'closed'].includes(x.status)).length,
      wo_today: wos.filter(w => w.scheduled_date === t && !['cancelled', 'invoiced'].includes(w.status)).length,
      wo_to_sign: wos.filter(w => w.status === 'completed').length,
      wo_to_invoice: wos.filter(w => w.status === 'signed').length,
      projects_active: projects.filter(p => ['active', 'planning'].includes(p.status)).length,
      tasks_overdue: tasks.filter(x => x.due_date && x.due_date < t && x.status !== 'done').length,
      expenses_pending: pendingExp.length, expenses_pending_value: r2(pendingExp.reduce((s, e) => s + num(e.total), 0)),
      expenses_month: r2(expenses.filter(e => ym(e.date) === month).reduce((s, e) => s + num(e.total), 0)),
      po_open: pos.length, po_open_value: r2(pos.reduce((s, p) => s + num(p.total), 0)),
    },
    series, pipeline,
    projects: projects.filter(p => ['active', 'planning'].includes(p.status)).slice(0, 6).map(p => ({ id: p.id, number: p.number, name: p.name, progress: num(p.progress), end_date: p.end_date, customer: cust[p.customer_id] || '' })),
    agenda: [
      ...activities.filter(a => a.status === 'planned' && a.due_date && a.due_date <= addDays(7)).map(a => ({ kind: 'activity', entity: 'activities', id: a.id, date: a.due_date, time: a.due_time, title: a.subject, who: cust[a.customer_id] || '', type: a.type })),
      ...openLeads.filter(l => l.next_followup && l.next_followup <= addDays(7)).map(l => ({ kind: 'follow-up', entity: 'leads', id: l.id, date: l.next_followup, title: l.title, who: l.company_name || cust[l.customer_id] || '', type: 'follow-up' })),
      ...wos.filter(w => w.scheduled_date && w.scheduled_date <= addDays(7) && ['scheduled', 'in_progress'].includes(w.status)).map(w => ({ kind: 'visit', entity: 'work_orders', id: w.id, date: w.scheduled_date, title: w.number + ' · ' + (w.work_type || '').replace(/_/g, ' '), who: cust[w.customer_id] || '', type: 'visit' })),
    ].sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || ''))).slice(0, 12),
    recent: (await db.list('audit_log', {}, '"at" DESC')).slice(0, 8),
    top_customers: Object.values(inv.reduce((m, d) => { const k = d.customer_id || '-'; m[k] = m[k] || { name: cust[d.customer_id] || '(none)', total: 0 }; m[k].total = r2(m[k].total + d.total); return m; }, {}))
      .sort((a, b) => b.total - a.total).slice(0, 5),
  };
  if (c.can('hr')) out.attendance = (await tna.daily(db, t)).summary;
  if (c.can('security')) {
    const lv = await sec.liveView(db, 8);
    /* attendance cameras first: their IN / OUT counting is what the dashboard shows live */
    const dashCams = lv.cameras.filter(x => x.show_on_dashboard)
      .sort((a, b) => (b.attendance_role && b.attendance_role !== 'none' ? 1 : 0) - (a.attendance_role && a.attendance_role !== 'none' ? 1 : 0));
    out.security = { cameras: dashCams.slice(0, 4), camera_count: lv.cameras.length, events: lv.events, alerts: lv.alerts, flow: lv.flow,
      events_today: await db.count('camera_events', { event_date: t }) };
  }
  const demo = await db.get('settings', 'demo_data');
  out.demo_loaded = !!(demo && demo.value);
  return out;
}
const addDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

async function crm360(db, customerId) {
  const docs = await docTotals(db);
  const customers = await db.list('customers', {}, 'lower("name")');
  const leads = await db.list('leads'), projects = await db.list('projects'), wos = await db.list('work_orders');
  const tickets = await db.list('service_tickets'), contacts = await db.list('contacts'), acts = await db.list('activities', {}, '"due_date" DESC');
  const ar = await acc.receivables(db);
  const sum = (c) => {
    const mine = docs.filter(d => d.customer_id === c.id && d.status !== 'cancelled');
    return {
      ...c,
      invoiced: r2(mine.filter(d => d.doc_type === 'INV').reduce((s, d) => s + d.total, 0)),
      quoted: r2(mine.filter(d => d.doc_type === 'QT').reduce((s, d) => s + d.total, 0)),
      outstanding: r2(ar.invoices.filter(i => mine.some(d => d.id === i.id)).reduce((s, i) => s + i.due, 0)),
      docs: mine.length,
      leads_open: leads.filter(l => l.customer_id === c.id && !['won', 'lost'].includes(l.stage)).length,
      projects: projects.filter(p => p.customer_id === c.id).length,
      tickets_open: tickets.filter(t => t.customer_id === c.id && !['resolved', 'closed'].includes(t.status)).length,
      last_activity: (acts.find(a => a.customer_id === c.id) || {}).due_date || '',
    };
  };
  if (!customerId) return customers.map(sum).sort((a, b) => b.invoiced - a.invoiced);
  const c = customers.find(x => x.id === customerId);
  if (!c) bad('Customer not found.', 404);
  return {
    customer: sum(c),
    contacts: contacts.filter(x => x.customer_id === c.id),
    docs: docs.filter(d => d.customer_id === c.id).sort((a, b) => b.doc_date.localeCompare(a.doc_date)).slice(0, 30),
    leads: leads.filter(l => l.customer_id === c.id), projects: projects.filter(p => p.customer_id === c.id),
    work_orders: wos.filter(w => w.customer_id === c.id), tickets: tickets.filter(t => t.customer_id === c.id),
    activities: acts.filter(a => a.customer_id === c.id).slice(0, 30),
    portal_users: (await db.list('portal_users', { customer_id: c.id }, '"name"')),
  };
}

/* ---------------- work order tracker: every open order, where it is stuck, and how fast orders close ---------------- */
const OPEN_WO = ['scheduled', 'in_progress', 'on_hold', 'completed', 'signed'];
const dayOf = (ts) => String(ts || '').slice(0, 10);
const daysBetween = (a, b) => Math.max(0, Math.round((Date.parse(dayOf(b)) - Date.parse(dayOf(a))) / 864e5));
async function woTracker(db) {
  const t = today(), month = t.slice(0, 7);
  const wos = await db.list('work_orders', {}, '"created_at" DESC');
  const cust = {}, lead = {};
  for (const x of await db.list('customers')) cust[x.id] = x.name;
  for (const x of await db.list('leads')) lead[x.id] = x.company_name || x.contact_name || x.title;
  const rows = wos.map(w => {
    const open = OPEN_WO.includes(w.status);
    const stage = w.status === 'scheduled' && w.printed_at && w.scheduled_date && w.scheduled_date < t ? 'awaiting_entry'
      : w.status === 'completed' ? 'awaiting_signature' : w.status === 'signed' ? 'ready_to_close' : w.status;
    const overdue = open && !['completed', 'signed'].includes(w.status) &&
      ((w.due_date && w.due_date < t) || (w.status === 'scheduled' && w.scheduled_date && w.scheduled_date < t && !w.printed_at));
    const team = parseTeam(w.team, false, w.technicians).map(x => x.name).join(', ');
    return { id: w.id, number: w.number, status: w.status, stage, source: w.source, work_type: w.work_type, priority: w.priority,
      party: cust[w.customer_id] || (w.lead_id ? (lead[w.lead_id] || '') + ' (lead)' : w.source === 'walk_in' ? 'Walk-in sheet · customer not entered yet' : ''), team, scheduled_date: w.scheduled_date,
      visit_date: w.visit_date, due_date: w.due_date, printed: !!w.printed_at, signed: !!w.customer_signature || truthy(w.signed_on_paper),
      report_mode: w.report_mode, age_days: daysBetween(w.created_at, open ? t : (w.closed_at || w.updated_at)), overdue, open,
      closed_at: w.closed_at, invoice_number: w.invoice_number, created_at: w.created_at };
  });
  const open = rows.filter(r => r.open);
  const closedRecent = wos.filter(w => w.closed_at && Date.now() - Date.parse(w.closed_at) < 90 * 864e5);
  const avgClose = closedRecent.length ? Math.round(closedRecent.reduce((s, w) => s + daysBetween(w.created_at, w.closed_at), 0) / closedRecent.length * 10) / 10 : null;
  const group = (key, list) => Object.entries(list.reduce((m, r) => { const k = r[key] || 'other'; m[k] = (m[k] || 0) + 1; return m; }, {}))
    .map(([k, n]) => ({ key: k, count: n })).sort((a, b) => b.count - a.count);
  const techs = {};
  for (const r of rows) for (const n of String(r.team || '').split(',').map(s => s.trim()).filter(Boolean)) {
    techs[n] = techs[n] || { name: n, open: 0, closed_30: 0 };
    if (r.open) techs[n].open++;
    else if (r.closed_at && Date.now() - Date.parse(r.closed_at) < 30 * 864e5) techs[n].closed_30++;
  }
  return {
    today: t,
    kpi: {
      open: open.length, overdue: open.filter(r => r.overdue).length, today: open.filter(r => r.scheduled_date === t).length,
      on_site: open.filter(r => r.status === 'in_progress').length, on_hold: open.filter(r => r.status === 'on_hold').length,
      awaiting_entry: open.filter(r => r.stage === 'awaiting_entry').length, awaiting_signature: open.filter(r => r.stage === 'awaiting_signature').length,
      ready_to_close: open.filter(r => r.stage === 'ready_to_close').length,
      closed_month: wos.filter(w => dayOf(w.closed_at).startsWith(month)).length,
      to_invoice: wos.filter(w => w.status === 'closed' && !w.invoice_number && w.customer_id).length,
      avg_days_to_close: avgClose,
    },
    by_status: group('status', rows), by_source: group('source', open), by_type: group('work_type', open),
    technicians: Object.values(techs).sort((a, b) => b.open - a.open),
    open: open.sort((a, b) => (b.overdue - a.overdue) || String(a.scheduled_date || '9').localeCompare(String(b.scheduled_date || '9'))),
    recent_closed: rows.filter(r => r.status === 'closed' || r.status === 'invoiced').sort((a, b) => String(b.closed_at || '').localeCompare(String(a.closed_at || ''))).slice(0, 15),
  };
}

/* ---------------- help desk: queues and service levels ---------------- */
async function helpdesk(db, me) {
  const nowMs = Date.now();
  const cust = {};
  for (const x of await db.list('customers')) cust[x.id] = x.name;
  const all = await db.list('service_tickets', {}, '"created_at" DESC');
  const live = (x) => !['resolved', 'closed'].includes(x.status);
  const rows = all.filter(x => live(x) || (x.resolved_at && nowMs - Date.parse(x.resolved_at) < 7 * 864e5)).map(x => {
    const respondLate = !x.first_response_at && x.sla_respond_by && Date.parse(x.sla_respond_by) < nowMs && live(x);
    const resolveLate = live(x) && x.sla_resolve_by && Date.parse(x.sla_resolve_by) < nowMs;
    const soon = live(x) && !resolveLate && x.sla_resolve_by && Date.parse(x.sla_resolve_by) - nowMs < 4 * 36e5;
    return { id: x.id, number: x.number, subject: x.subject, status: x.status, priority: x.priority, queue: x.queue, category: x.category,
      channel: x.channel, customer: cust[x.customer_id] || x.contact_name || '', assigned_to: x.assigned_to, created_at: x.created_at,
      last_message_at: x.last_message_at, awaiting_staff: truthy(x.awaiting_staff), sla_respond_by: x.sla_respond_by, sla_resolve_by: x.sla_resolve_by,
      first_response_at: x.first_response_at, resolved_at: x.resolved_at, sla: respondLate || resolveLate ? 'breached' : soon ? 'due_soon' : 'ok', live: live(x) };
  });
  const L = rows.filter(r => r.live);
  const PR = { urgent: 0, high: 1, normal: 2, low: 3 };
  return {
    counts: {
      unassigned: L.filter(r => !r.assigned_to).length, mine: L.filter(r => r.assigned_to === me).length,
      awaiting_staff: L.filter(r => r.awaiting_staff || r.status === 'open').length, waiting_customer: L.filter(r => r.status === 'waiting_customer').length,
      breached: L.filter(r => r.sla === 'breached').length, open: L.length,
      it: L.filter(r => r.queue === 'it_helpdesk').length, field: L.filter(r => r.queue === 'field_service').length, sales: L.filter(r => r.queue === 'sales').length,
      portal: L.filter(r => r.channel === 'portal').length,
      resolved_week: rows.filter(r => !r.live).length,
    },
    rows: rows.sort((a, b) => (b.live - a.live) || ((b.sla === 'breached') - (a.sla === 'breached')) || (b.awaiting_staff - a.awaiting_staff) ||
      ((PR[a.priority] ?? 2) - (PR[b.priority] ?? 2)) || String(b.created_at).localeCompare(String(a.created_at))),
  };
}

/* ---------------- the notification bell ---------------- */
async function notifications(c, method, body) {
  const me = c.userName, uidv = c.user.id;
  const mine = (n) => !n.for_user || n.for_user === me;
  const readSet = (n) => { try { return new Set(JSON.parse(n.read_by || '[]')); } catch (e) { return new Set(); } };
  const list = (await c.db.list('notifications', {}, '"created_at" DESC')).filter(mine).slice(0, 200);
  if (method === 'POST') {
    const ids = body.id ? [body.id] : list.map(n => n.id);
    for (const n of list.filter(x => ids.includes(x.id))) {
      const s = readSet(n);
      if (s.has(uidv)) continue;
      s.add(uidv);
      await c.db.update('notifications', n.id, { read_by: JSON.stringify([...s].slice(-200)) });
    }
    return { ok: true };
  }
  const items = list.slice(0, 40).map(n => ({ id: n.id, title: n.title, body: n.body, kind: n.kind, entity: n.link_entity, rid: n.link_id,
    at: n.created_at, read: readSet(n).has(uidv) }));
  return { unread: list.filter(n => !readSet(n).has(uidv)).length, items };
}

async function expenseSummary(db, from, to) {
  const cats = {}, projects = {};
  for (const x of await db.list('expense_categories')) cats[x.id] = x.name;
  for (const x of await db.list('projects')) projects[x.id] = x.number + ' · ' + x.name;
  const rows = (await db.list('expenses')).filter(e => e.status !== 'rejected' && (!from || e.date >= from) && (!to || e.date <= to));
  const group = (key, names) => Object.values(rows.reduce((m, e) => {
    const k = e[key] || '-';
    m[k] = m[k] || { name: names[k] || '(none)', count: 0, total: 0, approved: 0, pending: 0 };
    m[k].count++; m[k].total = r2(m[k].total + num(e.total));
    if (['approved', 'paid'].includes(e.status)) m[k].approved = r2(m[k].approved + num(e.total)); else m[k].pending = r2(m[k].pending + num(e.total));
    return m;
  }, {})).sort((a, b) => b.total - a.total);
  return { from, to, by_category: group('category_id', cats), by_project: group('project_id', projects), total: r2(rows.reduce((s, e) => s + num(e.total), 0)), count: rows.length };
}

/* ---------------- HTTP ---------------- */
async function handle(c, seg, method, body, url) {
  const db = c.db;
  await prepare(db);
  const [area, name, id, sub, action] = seg;
  const q = (k) => url.searchParams.get(k) || '';

  if (area === 'people') {
    c.need('read');
    return (await c.P.companyMembers(c.company.id)).map(m => m.name || m.email).sort();
  }

  if (area === 'notify') { c.need('read'); return notifications(c, method, body); }

  if (area === 'r') {
    if (name === 'dashboard') { c.need('read'); return dashboard(c); }
    if (name === 'wo-tracker') { c.need('read'); return woTracker(db); }
    if (name === 'wo-sheet' && method === 'POST') {
      // numbered blank sheet: reserves the next work order number, dated now, for a visit with no work order yet
      c.need('write');
      const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
      const wo = await createRecord(c, 'work_orders', { source: 'walk_in', report_mode: 'print_first', status: 'scheduled',
        scheduled_date: today(), internal_notes: 'Numbered blank sheet issued ' + today() + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ' by ' + c.userName });
      return { id: wo.id, number: wo.number };
    }
    if (name === 'helpdesk') { c.need('read'); return helpdesk(db, c.userName); }
    if (name === 'project-dash') { c.need('read'); return sightline().projectData(db, q('id'), { staff: true, finance: c.can('accounts') }); }
    if (name === 'project-list') { c.need('read'); return sightline().projectList(db); }
    if (name === 'crm360') { c.need('read'); return crm360(db, q('customer')); }
    if (name === 'expenses') { c.need('read'); return expenseSummary(db, q('from'), q('to')); }
    if (name === 'followups') {
      c.need('read');
      const cust = {};
      for (const x of await db.list('customers')) cust[x.id] = x.name;
      return (await db.list('leads', {}, '"next_followup"')).filter(l => !['won', 'lost'].includes(l.stage) && l.next_followup && l.next_followup <= addDays(Number(q('days') || 0)))
        .map(l => ({ ...l, customer_id__label: cust[l.customer_id] || '' }));
    }
    if (['tb', 'pl', 'bs', 'gl', 'vat', 'ar', 'ap'].includes(name)) {
      c.need('accounts');
      if (name === 'tb') return acc.trialBalance(db, q('to'));
      if (name === 'pl') return acc.profitLoss(db, q('from'), q('to'));
      if (name === 'bs') return acc.balanceSheet(db, q('to'));
      if (name === 'gl') return acc.ledger(db, q('account'), q('from'), q('to'));
      if (name === 'vat') return acc.vatReturn(db, q('from'), q('to'));
      if (name === 'ar') return acc.receivables(db);
      if (name === 'ap') return acc.payables(db);
    }
    if (name === 'tna-daily') { c.need('hr'); return tna.daily(db, q('date')); }
    if (name === 'tna-monthly') { c.need('hr'); return tna.monthly(db, q('month')); }
    if (name === 'tna-today') { c.need('hr'); return tna.live(db); }
    if (name === 'sec-live') { c.need('security'); return sec.liveView(db, q('limit') || 30); }
    if (name === 'sec-analytics') { c.need('security'); return sec.analytics(db, q('days')); }
    if (name === 'sec-calls') { c.need('security'); return require('./intercom').poll(c.company.slug); }
    bad('Unknown report', 404);
  }

  /* device settings, read from and written to the camera itself */
  if (area === 'sec' && name === 'stream' && id) {
    c.need('security');
    const st = require('./streams');
    const cam = await db.get('cameras', id);
    if (!cam) bad('Camera not found', 404);
    if (method === 'POST') {
      c.need('settings');
      const r = await st.tune(cam, body.preset);
      await c.audit('update', 'cameras', id, cam.name + ': encoding tuned for live view (' + body.preset + ')');
      return r;
    }
    const ff = st.ffmpeg(q('recheck') === '1');
    let enc, encError = '';
    try { enc = await st.encoding(cam); } catch (e) { encError = e.message; }
    return { plan: st.plan(cam), ffmpeg: ff ? { version: ff.version, convert: ff.x264 } : null, encoding: enc || null, encoding_error: encError,
      running: st.status(c.company && c.company.slug, id), presets: st.PRESETS };
  }

  /* intercom: answer, decline, hang up, open the door, send keys */
  if (area === 'sec' && name === 'call' && id && method === 'POST') {
    c.need('security');
    const ic = require('./intercom');
    const op = String(body.op || '');
    if (op === 'answer') { const r = await ic.answer(c.company.slug, db, id, c.userName); await c.audit('action', 'intercom_calls', id, 'Answered ' + (r.camera || r.peer)); return r; }
    if (op === 'hangup' || op === 'decline') return ic.hangup(c.company.slug, id, c.userName);
    if (op === 'door') { const r = await ic.door(c.company.slug, db, id, c.userName); await c.audit('action', 'intercom_calls', id, 'Door opened from a call'); return r; }
    if (op === 'dtmf') return ic.dtmf(c.company.slug, id, body.digits);
    bad('Unknown call action');
  }

  if (area === 'sec' && name === 'config' && id) {
    c.need('security');
    const cam = await db.get('cameras', id);
    if (!cam) bad('Camera not found', 404);
    if (method === 'GET') return sec.getConfig(cam, q('name'));
    if (method === 'POST') {
      const r = await sec.setConfig(cam, body);
      await c.audit('update', 'cameras', id, cam.name + ': device settings ' + (body.name || '') + ' changed');
      return r;
    }
  }

  if (area === 'tna' && name === 'import' && method === 'POST') {
    c.need('hr');
    const recs = tna.parseImport(body.text);
    if (!recs.length) bad('No punches found. Each line needs: terminal user ID, date and time.');
    const r = await tna.ingest(db, recs, null, c.userName);
    await c.audit('import', 'attendance', '', r.added + ' punch(es) imported');
    return r;
  }

  if (area !== 'e') bad('Unknown endpoint', 404);
  const e = ENTITIES[name];
  if (!e) bad('Unknown module: ' + name, 404);

  if (method === 'GET' && !id) {
    c.need(permFor(e, 'read'));
    const where = {};
    for (const [k, v] of url.searchParams) if (k.startsWith('f_') && e.fields.some(f => f.name === k.slice(2))) where[k.slice(2)] = v;
    let rows = await db.list(name, where, e.order || '"created_at" DESC');
    const maps = await labelMaps(db, e, rows);
    rows = rows.map(r => decorate(e, r, maps));
    const needle = q('q').toLowerCase();
    if (needle) rows = rows.filter(r => Object.entries(r).some(([k, v]) => !/^(photo|receipt|attachment|customer_signature|technician_signature|signed_copy|display_token)$/.test(k) && String(v).toLowerCase().includes(needle)));
    // images stay out of lists
    for (const r of rows) for (const f of e.fields) if (['image', 'signature'].includes(f.type) && r[f.name]) r[f.name] = '1';
    return rows.slice(0, Number(q('limit')) || 1000);
  }

  if (method === 'GET' && id) {
    c.need(permFor(e, 'read'));
    const row = await db.get(name, id);
    if (!row) bad('Not found', 404);
    const maps = await labelMaps(db, e, [row]);
    const out = { row: decorate(e, row, maps) };
    if (name === 'supplier_bills') out.row.__balance = String(r2(num(row.total) - num(row.paid_amount)));
    if (e.lines) {
      const lmaps = maps;
      out.lines = (await db.list(e.lines.table, { parent_id: id }, '"seq"')).map(l => {
        const o = { ...l };
        for (const f of e.lines.fields) if (f.type === 'ref' && l[f.name]) o[f.name + '__label'] = (lmaps[f.ref] || {})[l[f.name]] || '';
        return o;
      });
    }
    out.related = {};
    for (const rel of e.related || []) {
      const re = ENTITIES[rel.entity];
      if (!c.can(permFor(re, 'read'))) continue;
      const rows = await db.list(rel.entity, { [rel.fk]: id }, re.order || '"created_at" DESC');
      const rm = await labelMaps(db, re, rows);
      out.related[rel.entity] = rows.map(r => decorate(re, r, rm));
    }
    if (name === 'service_tickets') out.messages = await db.list('ticket_messages', { ticket_id: id }, '"created_at"');
    return out;
  }

  if (method === 'POST' && id && sub === 'do') {
    const row = await db.get(name, id);
    if (!row) bad('Not found', 404);
    const def = (e.actions || []).find(a => a.id === action);
    const fn = ACTIONS[name] && ACTIONS[name][action];
    if (!def || !fn) bad('Unknown action', 404);
    c.need(def.perm || 'write');
    const r = await fn(c, row, body || {});
    if (!['test', 'sync', 'settings', 'simulate', 'call'].includes(action)) await c.audit('action', name, id, labelOf(e, row) + ': ' + def.label);
    return r;
  }

  if (method === 'POST' && !id) {
    const existing = body.id ? await db.get(name, body.id) : null;
    if (body.id && !existing) bad('That record no longer exists.', 404);
    c.need(permFor(e, 'write'));
    const row = cleanRow(e, body, existing);
    const lines = cleanLines(e, body.lines);
    if (BEFORE[name]) await BEFORE[name](c, row, existing, lines);
    row.updated_at = now();
    let rid;
    if (existing) {
      rid = existing.id;
      await db.tx(async (t) => {
        await t.update(name, rid, row);
        if (lines) {
          await t.delWhere(e.lines.table, { parent_id: rid });
          for (const l of lines) await t.insert(e.lines.table, { ...l, parent_id: rid });
        }
      });
    } else {
      rid = uid();
      const number = e.number ? await nextNumber(db, e.number.type, c.S['series_' + e.number.type]) : undefined;
      await db.tx(async (t) => {
        await t.insert(name, { ...row, id: rid, number, created_by: c.userName, created_at: now() });
        for (const l of lines || []) await t.insert(e.lines.table, { ...l, parent_id: rid });
      });
    }
    const fresh = await db.get(name, rid);
    if (AFTER[name]) await AFTER[name](c, fresh, existing);
    await c.audit(existing ? 'update' : 'create', name, rid, labelOf(e, fresh));
    const maps = await labelMaps(db, e, [fresh]);
    return { ...decorate(e, await db.get(name, rid), maps), isNew: !existing };
  }

  if (method === 'DELETE' && id) {
    c.need(permFor(e, 'delete'));
    const row = await db.get(name, id);
    if (!row) return { ok: true };
    if (BEFORE_DELETE[name]) await BEFORE_DELETE[name](c, row);
    try { await db.del(name, id); }
    catch (err) {
      if (err.kind === 'fk') bad('This ' + e.label.toLowerCase() + ' is still used by other records, so it cannot be deleted.', 409);
      throw err;
    }
    if (AFTER_DELETE[name]) await AFTER_DELETE[name](c, row);
    await c.audit('delete', name, id, labelOf(e, row));
    return { ok: true };
  }
  bad('Unknown endpoint', 404);
}

module.exports = { handle, prepare, nextNumber, dashboard, crm360, recalcProject, createRecord, createDoc, ENTITIES, notify, slaDue, truthy, docTotals, woTracker, helpdesk };
