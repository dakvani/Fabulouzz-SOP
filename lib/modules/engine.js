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
    const sig = row.customer_signature !== undefined ? row.customer_signature : ex && ex.customer_signature;
    const st = row.status || (ex && ex.status) || 'scheduled';
    if (sig && ['scheduled', 'in_progress', 'completed'].includes(st)) row.status = 'signed';
    if (sig && !(ex && ex.signed_at)) row.signed_at = now();
    if (!sig && ex && ex.signed_at && row.customer_signature !== undefined) row.signed_at = null;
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
};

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
  async work_orders(c, row) {
    if (row.ticket_id && ['completed', 'signed'].includes(row.status)) {
      const t = await c.db.get('service_tickets', row.ticket_id);
      if (t && !['resolved', 'closed'].includes(t.status)) await c.db.update('service_tickets', t.id, { status: 'resolved', updated_at: now() });
    }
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
      const d = await createDoc(c, 'QT', { customer_id: cust, subject: lead.title, notes: lead.requirements || '', from: 'lead ' + lead.number }, []);
      const patch = { customer_link: d.number, updated_at: now() };
      if (['new', 'contacted', 'qualified', 'site_survey'].includes(lead.stage)) patch.stage = 'proposal';
      await c.db.update('leads', lead.id, patch);
      return { message: 'Quotation ' + d.number + ' created', open: { view: 'edit:' + d.id } };
    },
    async to_survey(c, lead) {
      const cust = await ensureCustomer(c, lead);
      const wo = await createRecord(c, 'work_orders', { customer_id: cust, lead_id: lead.id, work_type: 'site_survey', status: 'scheduled',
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
    async to_work_order(c, t) {
      if (!t.customer_id) bad('Choose the ticket\'s customer first.');
      const map = { installation: 'installation', maintenance: 'corrective_maintenance', repair: 'repair', inspection: 'inspection', survey: 'site_survey', complaint: 'corrective_maintenance' };
      const wo = await createRecord(c, 'work_orders', { customer_id: t.customer_id, ticket_id: t.id, lead_id: t.lead_id, status: 'scheduled',
        work_type: map[t.category] || 'corrective_maintenance', priority: t.priority, site_address: t.site, contact_person: t.contact_name,
        contact_phone: t.phone, technicians: t.assigned_to, problem_reported: t.subject + (t.description ? '\n' + t.description : ''), scheduled_date: today() });
      if (['open'].includes(t.status)) await c.db.update('service_tickets', t.id, { status: 'assigned', updated_at: now() });
      return { message: 'Work order ' + wo.number + ' created', open: { entity: 'work_orders', id: wo.id } };
    },
  },
  work_orders: {
    async invoice(c, wo) {
      if (wo.status === 'invoiced') bad('Already invoiced: ' + wo.invoice_number);
      if (!['completed', 'signed'].includes(wo.status)) bad('Complete the work order (and get the customer\'s signature) before invoicing.');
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
  };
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

  if (area === 'r') {
    if (name === 'dashboard') { c.need('read'); return dashboard(c); }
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
    if (needle) rows = rows.filter(r => Object.entries(r).some(([k, v]) => !/^(photo|receipt|attachment|customer_signature|technician_signature)$/.test(k) && String(v).toLowerCase().includes(needle)));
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
    if (name === 'journal_entries' || name === 'accounts') { /* nothing extra */ }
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

module.exports = { handle, prepare, nextNumber, dashboard, crm360, recalcProject, createRecord, createDoc, ENTITIES };
