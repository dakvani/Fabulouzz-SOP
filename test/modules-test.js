'use strict';
/* End-to-end test of the business modules over HTTP:
   leads -> quotation / site survey / project, service tickets -> work orders ->
   signature -> invoice, purchase orders -> bills -> payments, expenses with
   approval, automatic journal postings, reports, time & attendance and the
   device endpoints (ZKTeco push and webhook).
     node test/modules-test.js            (SQLite)
     node test/modules-test.js pglite     (PostgreSQL) */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sop-mod-'));
process.env.SOP_DATA_DIR = dir;
delete process.env.DATABASE_URL;
const PG = process.argv[2] === 'pglite';
let handler;
const server = http.createServer((q, s) => handler(q, s));

function client(base) {
  let cookie = '';
  const req = async (method, p, body, form, raw) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    let payload;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    else if (raw !== undefined) { headers['content-type'] = 'text/plain'; payload = raw; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(base + p, { method, headers, body: payload, redirect: 'manual' });
    const sc = r.headers.get('set-cookie');
    if (sc) { const m = /sop_session=([^;]*)/.exec(sc); if (m) cookie = m[1] ? 'sop_session=' + m[1] : ''; }
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : await r.text();
    return { status: r.status, data };
  };
  return {
    get: (p) => req('GET', p), post: (p, b) => req('POST', p, b === undefined ? {} : b), del: (p) => req('DELETE', p),
    form: (p, f) => req('POST', p, undefined, f), raw: (p, t) => req('POST', p, undefined, undefined, t),
  };
}
const ok = (r, what) => { assert.ok(r.status < 400, what + ': ' + r.status + ' ' + JSON.stringify(r.data && r.data.error || r.data)); return r.data; };
const near = (a, b, what) => assert.ok(Math.abs(Number(a) - Number(b)) < 0.011, what + ': ' + a + ' != ' + b);
const day = (n = 0) => { const d = new Date(Date.now() + n * 864e5); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

server.listen(0, '127.0.0.1', async () => {
  if (PG) global.__sopTestPool = await require('./pglite-pool')();
  handler = require('../server');
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const a = client(base);
    ok(await a.form('/setup', { name: 'Admin', email: 'admin@fabulouzz.test', password: 'admin-pass-123', company: 'Fabulouzz Technologies' }), 'setup');
    const boot = ok(await a.get('/api/bootstrap'), 'bootstrap');
    assert.ok(boot.meta.entities.work_orders && boot.meta.modules.length >= 10, 'module metadata in bootstrap');
    assert.ok(boot.perms.includes('accounts') && boot.perms.includes('hr'));

    /* chart of accounts and categories are seeded */
    const chart = ok(await a.get('/api/e/accounts'), 'accounts');
    assert.ok(chart.length >= 25 && chart.some(x => x.code === '1200'));
    const cats = ok(await a.get('/api/e/expense_categories'), 'categories');
    assert.ok(cats.length >= 10 && cats[0].account_id__label, 'categories linked to accounts');

    /* ---------- leads ---------- */
    let lead = ok(await a.post('/api/e/leads', { title: 'CCTV for warehouse', company_name: 'Al Noor Logistics', contact_name: 'Fahad',
      phone: '0500000000', source: 'referral', service: 'cctv', est_value: '48000', location: 'Riyadh 2nd Industrial', next_followup: day(-1) }), 'create lead');
    assert.ok(/^LD\/\d\d\/0001$/.test(lead.number), 'lead number ' + lead.number);
    assert.strictEqual(lead.stage, 'new');
    let r = await a.post('/api/e/leads', { title: '' });
    assert.strictEqual(r.status, 400, 'title required');
    r = await a.post('/api/e/leads', { title: 'x', stage: 'bogus' });
    assert.strictEqual(r.status, 400, 'stage choice enforced');
    ok(await a.post('/api/e/lead_followups', { lead_id: lead.id, type: 'call', outcome: 'positive', notes: 'Wants a site survey', next_date: day(3) }), 'follow-up');
    lead = ok(await a.get('/api/e/leads/' + lead.id), 'lead').row;
    assert.strictEqual(lead.stage, 'contacted', 'follow-up moves new -> contacted');
    assert.strictEqual(lead.next_followup, day(3));
    const due = ok(await a.get('/api/r/followups?days=7'), 'followups');
    assert.strictEqual(due.length, 1);

    r = ok(await a.post('/api/e/leads/' + lead.id + '/do/to_survey', {}), 'site survey');
    assert.strictEqual(r.open.entity, 'work_orders');
    const survey = ok(await a.get('/api/e/work_orders/' + r.open.id), 'survey wo').row;
    assert.strictEqual(survey.work_type, 'site_survey');
    assert.ok(survey.customer_id__label === 'Al Noor Logistics', 'customer created from lead');
    const contacts = ok(await a.get('/api/e/contacts'), 'contacts');
    assert.strictEqual(contacts[0].name, 'Fahad');

    r = ok(await a.post('/api/e/leads/' + lead.id + '/do/to_quotation', {}), 'quotation');
    assert.ok(r.open.view.startsWith('edit:'));
    lead = ok(await a.get('/api/e/leads/' + lead.id), 'lead').row;
    assert.strictEqual(lead.stage, 'proposal');
    assert.ok(/^QT\//.test(lead.customer_link));

    r = ok(await a.post('/api/e/leads/' + lead.id + '/do/to_project', {}), 'won');
    const project = ok(await a.get('/api/e/projects/' + r.open.id), 'project').row;
    assert.strictEqual(project.contract_value, '48000');
    lead = ok(await a.get('/api/e/leads/' + lead.id), 'lead').row;
    assert.strictEqual(lead.stage, 'won'); assert.strictEqual(lead.probability, '100');

    /* ---------- projects ---------- */
    const t1 = ok(await a.post('/api/e/project_tasks', { project_id: project.id, title: 'Cabling', status: 'done', est_hours: 30 }), 'task1');
    ok(await a.post('/api/e/project_tasks', { project_id: project.id, title: 'Cameras', status: 'todo', est_hours: 10 }), 'task2');
    let p2 = ok(await a.get('/api/e/projects/' + project.id), 'project').row;
    assert.strictEqual(p2.progress, '75', 'progress weighted by hours');
    ok(await a.post('/api/e/project_tasks', { id: t1.id, status: 'in_progress' }), 'task update');
    p2 = ok(await a.get('/api/e/projects/' + project.id), 'project');
    assert.strictEqual(p2.row.progress, '30');
    assert.strictEqual(p2.related.project_tasks.length, 2, 'related tasks');
    const ms = ok(await a.post('/api/e/project_milestones', { project_id: project.id, name: 'Advance 50%', amount: '24000' }), 'milestone');
    r = ok(await a.post('/api/e/project_milestones/' + ms.id + '/do/invoice', {}), 'milestone invoice');
    const msInv = ok(await a.get('/api/docs/' + r.open.view.slice(5)), 'inv');
    assert.strictEqual(msInv.doc.doc_type, 'INV'); assert.strictEqual(msInv.lines[0].rate, '24000');
    r = await a.post('/api/e/project_milestones/' + ms.id + '/do/invoice', {});
    assert.strictEqual(r.status, 400, 'no double invoicing');

    /* ---------- service: ticket -> work order -> signature -> invoice ---------- */
    const items = ok(await a.post('/api/items', { part_no: 'DH-IPC-HDW1431', name: '4MP dome camera', rate: '320', kind: 'item' }), 'item');
    const tk = ok(await a.post('/api/e/service_tickets', { subject: 'Camera 4 offline', customer_id: project.customer_id, category: 'repair', priority: 'high', site: 'Gate 2' }), 'ticket');
    r = ok(await a.post('/api/e/service_tickets/' + tk.id + '/do/to_work_order', {}), 'ticket -> wo');
    let wo = ok(await a.get('/api/e/work_orders/' + r.open.id), 'wo').row;
    assert.strictEqual(wo.work_type, 'repair'); assert.strictEqual(wo.site_address, 'Gate 2');
    r = await a.post('/api/e/work_orders/' + wo.id + '/do/invoice', {});
    assert.strictEqual(r.status, 400, 'cannot invoice before completion');
    const sig = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    ok(await a.post('/api/e/work_orders', { id: wo.id, status: 'completed', visit_date: day(), time_in: '09:00', time_out: '11:30',
      technicians: 'Imran', work_performed: 'Replaced camera, re-terminated cable', labour_hours: 2.5, labour_rate: 150,
      customer_rep_name: 'Fahad', customer_signature: sig,
      lines: [{ item_id: items.id, part_no: 'DH-IPC-HDW1431', description: '4MP dome camera', qty: 1, uom: 'Nos', rate: 320 }, { description: 'RJ45 connectors', qty: 4, rate: 2.5 }] }), 'complete wo');
    wo = ok(await a.get('/api/e/work_orders/' + wo.id), 'wo');
    assert.strictEqual(wo.row.status, 'signed', 'signature marks the report signed');
    assert.ok(wo.row.signed_at);
    assert.strictEqual(wo.lines.length, 2);
    const printed = await a.get('/print/work_orders/' + wo.row.id);
    assert.strictEqual(printed.status, 200);
    assert.ok(printed.data.includes('MAINTENANCE WORK ORDER') && printed.data.includes('/paginate.js') && printed.data.includes('Replaced camera') && printed.data.includes(sig.slice(0, 40)), 'A4 report');
    // names only (older records, tickets): read as technicians
    assert.deepStrictEqual(JSON.parse(wo.row.team), [{ role: 'technician', name: 'Imran' }], 'names become a technician team');
    // the visit team: role + name per person; names kept in step; printed by role
    ok(await a.post('/api/e/work_orders', { id: wo.row.id, team: JSON.stringify([{ role: 'engineer', name: 'Sara Engineer' },
      { role: 'technician', name: 'Imran' }, { role: 'technician', name: 'Joseph' }, { role: 'salesman', name: ' ' }]) }), 'team');
    let woT = ok(await a.get('/api/e/work_orders/' + wo.row.id), 'wo team').row;
    assert.strictEqual(woT.technicians, 'Sara Engineer, Imran, Joseph', 'names follow the team');
    assert.strictEqual(JSON.parse(woT.team).length, 3, 'blank names dropped');
    const pt = (await a.get('/print/work_orders/' + wo.row.id)).data;
    assert.ok(/Engineer <span class="ar">مهندس<\/span> :<\/span> <b>Sara Engineer<\/b>/.test(pt), 'engineer printed');
    assert.ok(pt.includes('<b>Imran, Joseph</b>') && !pt.includes('Salesman <span'), 'technicians grouped; empty roles left out');
    r = await a.post('/api/e/work_orders', { id: wo.row.id, team: JSON.stringify([{ role: 'boss', name: 'X' }]) });
    assert.strictEqual(r.status, 400, 'unknown role refused');
    ok(await a.post('/api/e/work_orders', { id: wo.row.id, team: '[]' }), 'team cleared');
    woT = ok(await a.get('/api/e/work_orders/' + wo.row.id), 'wo team cleared').row;
    assert.ok(!woT.team && !woT.technicians, 'clearing the team clears the names');
    ok(await a.post('/api/e/work_orders', { id: wo.row.id, team: JSON.stringify([{ role: 'technician', name: 'Imran' }]) }), 'team back');
    r = ok(await a.post('/api/e/work_orders/' + wo.row.id + '/do/invoice', {}), 'wo invoice');
    const woInv = ok(await a.get('/api/docs/' + r.open.view.slice(5)), 'wo inv');
    assert.strictEqual(woInv.lines.length, 3, 'materials + labour');
    near(woInv.lines[2].rate, 150, 'labour rate');
    const tk2 = ok(await a.get('/api/e/service_tickets/' + tk.id), 'ticket').row;
    assert.strictEqual(tk2.status, 'closed');

    /* ---------- purchase ---------- */
    const sup = ok(await a.post('/api/e/suppliers', { name: 'Gulf Security Distribution', trn: '300000000000003' }), 'supplier');
    const po = ok(await a.post('/api/e/purchase_orders', { supplier_id: sup.id, project_id: project.id,
      lines: [{ description: 'Cameras', qty: 10, rate: 200, vat_rate: 15 }, { description: 'NVR', qty: 1, rate: 1000, vat_rate: 15 }] }), 'po');
    assert.strictEqual(po.subtotal, '3000'); assert.strictEqual(po.vat, '450'); assert.strictEqual(po.total, '3450');
    assert.strictEqual((await a.get('/print/purchase_orders/' + po.id)).status, 200);
    ok(await a.post('/api/e/purchase_orders/' + po.id + '/do/receive', {}), 'receive');
    r = ok(await a.post('/api/e/purchase_orders/' + po.id + '/do/bill', {}), 'bill');
    const bill = ok(await a.get('/api/e/supplier_bills/' + r.open.id), 'bill').row;
    assert.strictEqual(bill.total, '3450'); assert.strictEqual(bill.status, 'unpaid'); assert.strictEqual(bill.__balance, '3450');
    const pay = ok(await a.post('/api/e/supplier_payments', { supplier_id: sup.id, bill_id: bill.id, amount: 1450, method: 'bank_transfer' }), 'payment');
    let b2 = ok(await a.get('/api/e/supplier_bills/' + bill.id), 'bill').row;
    assert.strictEqual(b2.status, 'partial'); assert.strictEqual(b2.paid_amount, '1450');
    ok(await a.post('/api/e/supplier_payments', { supplier_id: sup.id, bill_id: bill.id, amount: 2000, method: 'cash' }), 'payment 2');
    b2 = ok(await a.get('/api/e/supplier_bills/' + bill.id), 'bill').row;
    assert.strictEqual(b2.status, 'paid');
    ok(await a.del('/api/e/supplier_payments/' + pay.id), 'delete payment');
    b2 = ok(await a.get('/api/e/supplier_bills/' + bill.id), 'bill').row;
    assert.strictEqual(b2.status, 'partial', 'deleting a payment reopens the bill');

    /* ---------- expenses with approval ---------- */
    const fuel = cats.find(c => c.name === 'Fuel & transport');
    const exp = ok(await a.post('/api/e/expenses', { description: 'Diesel for site van', category_id: fuel.id, amount: 200, vat: 30, paid_via: 'employee', project_id: project.id }), 'expense');
    assert.strictEqual(exp.total, '230'); assert.strictEqual(exp.status, 'draft');
    ok(await a.post('/api/e/expenses/' + exp.id + '/do/submit', {}), 'submit');
    let jv = ok(await a.get('/api/e/journal_entries'), 'journal');
    assert.ok(!jv.some(j => j.source_ref === exp.number), 'not posted before approval');
    ok(await a.post('/api/e/expenses/' + exp.id + '/do/approve', {}), 'approve');
    ok(await a.post('/api/e/expenses/' + exp.id + '/do/paid', {}), 'paid');
    jv = ok(await a.get('/api/e/journal_entries'), 'journal');
    assert.strictEqual(jv.filter(j => j.source_ref === exp.number).length, 2, 'expense + claim payment posted');
    const es = ok(await a.get('/api/r/expenses'), 'expense summary');
    near(es.total, 230, 'expense summary');

    /* ---------- accounts ---------- */
    const tb = ok(await a.get('/api/r/tb'), 'trial balance');
    near(tb.total_debit, tb.total_credit, 'trial balance balances');
    assert.ok(tb.rows.length > 5);
    const pl = ok(await a.get('/api/r/pl?from=' + day().slice(0, 4) + '-01-01&to=' + day()), 'p&l');
    const salesNet = 24000 + (320 + 10 + 375);           // milestone + WO materials + labour (all before VAT)
    near(pl.total_income, salesNet, 'income from invoices');
    near(pl.total_expense, 3000 + 200, 'expenses: bill + diesel');
    const bs = ok(await a.get('/api/r/bs'), 'balance sheet');
    near(bs.total_assets, bs.total_liabilities + bs.total_equity, 'balance sheet balances');
    const vat = ok(await a.get('/api/r/vat?from=' + day().slice(0, 7) + '-01&to=' + day()), 'vat');
    near(vat.output_vat, salesNet * 0.15, 'output VAT'); near(vat.input_vat, 450 + 30, 'input VAT');
    const ar = ok(await a.get('/api/r/ar'), 'receivables');
    near(ar.total, salesNet * 1.15, 'receivables');
    const ap = ok(await a.get('/api/r/ap'), 'payables');
    near(ap.total, 1450, 'payables after one payment');
    const bank = chart.find(x => x.code === '1100');
    const cash = chart.find(x => x.code === '1000');
    const gl = ok(await a.get('/api/r/gl?account=' + cash.id), 'ledger');
    near(gl.closing, -2230, 'cash paid the supplier and the claim');
    assert.strictEqual(gl.rows.length, 2);
    r = await a.post('/api/e/journal_entries', { memo: 'bad', lines: [{ account_id: bank.id, debit: 10 }, { account_id: chart.find(x => x.code === '3000').id, credit: 9 }] });
    assert.strictEqual(r.status, 400, 'unbalanced journal refused');
    ok(await a.post('/api/e/journal_entries', { memo: 'Capital', lines: [{ account_id: bank.id, debit: 50000 }, { account_id: chart.find(x => x.code === '3000').id, credit: 50000 }] }), 'manual journal');
    const auto = jv.find(j => j.source_type === 'bill');
    assert.strictEqual((await a.del('/api/e/journal_entries/' + auto.id)).status, 409, 'automatic entries are protected');
    // a receipt against the milestone invoice clears it from receivables
    r = ok(await a.post('/api/convert', { from: msInv.doc.id, to: 'RC' }), 'receipt');
    const ar2 = ok(await a.get('/api/r/ar'), 'receivables');
    near(ar2.total, salesNet * 1.15 - 24000 * 1.15, 'receipt clears invoice');

    /* ---------- attendance ---------- */
    const dept = ok(await a.post('/api/e/departments', { name: 'Technical' }), 'dept');
    const shifts = ok(await a.get('/api/e/shifts'), 'shifts');
    const emp = ok(await a.post('/api/e/employees', { code: 'E001', name: 'Imran Khan', department_id: dept.id, shift_id: shifts[0].id, device_user_id: '101' }), 'employee');
    ok(await a.post('/api/e/employees', { code: 'E002', name: 'Ali Hassan', shift_id: shifts[0].id, device_user_id: '102' }), 'employee 2');
    r = await a.post('/api/e/employees', { code: 'E003', name: 'Dup', device_user_id: '101' });
    assert.strictEqual(r.status, 409, 'terminal user IDs are unique');
    const dev = ok(await a.post('/api/e/attendance_devices', { name: 'Gate face terminal', brand: 'dahua', protocol: 'webhook' }), 'device');
    assert.ok(/^fabulouzz-technologies\.[a-f0-9]{24}$/.test(dev.push_token));
    // find a working day for the shift
    let wd = 0; while (!['Sun', 'Mon', 'Tue', 'Wed', 'Thu'].includes(new Date(day(-wd) + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short' }))) wd++;
    const D = day(-wd);
    let hook = await fetch(base + '/hook/attendance/' + dev.push_token, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ records: [{ user_id: '101', time: D + ' 08:25:00', method: 'face' }, { user_id: '101', time: D + ' 17:45:10' }, { user_id: '999', time: D + ' 09:00' }] }) });
    let hj = await hook.json();
    assert.strictEqual(hj.added, 3, 'webhook punches'); assert.deepStrictEqual(hj.unknown_users, ['999']);
    hook = await fetch(base + '/hook/attendance/' + dev.push_token, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user_id: '101', time: D + ' 08:25:00' }) });
    assert.strictEqual((await hook.json()).added, 0, 'duplicates ignored');
    assert.strictEqual((await fetch(base + '/hook/attendance/nope.000000000000000000000000', { method: 'POST', body: '{}' })).status, 404);
    // ZKTeco push
    ok(await a.post('/api/e/attendance_devices', { name: 'Office ZK', brand: 'zkteco', protocol: 'zk_adms', serial_no: 'CDQ9201760001' }), 'zk device');
    const zkOpt = await fetch(base + '/iclock/cdata?SN=CDQ9201760001&options=all');
    assert.ok((await zkOpt.text()).includes('GET OPTION FROM: CDQ9201760001'));
    const zk = await fetch(base + '/iclock/cdata?SN=CDQ9201760001&table=ATTLOG&Stamp=1', { method: 'POST', body: '102\t' + D + ' 07:58:00\t0\t15\t0\t0\n102\t' + D + ' 16:10:00\t1\t15\t0\t0\n' });
    assert.ok((await zk.text()).startsWith('OK'));
    // file import
    r = ok(await a.post('/api/tna/import', { text: 'UserID,DateTime,Direction\n102,' + day(-wd - 1) + ' 08:00,in\n' }), 'import');
    assert.strictEqual(r.added, 1);
    const daily = ok(await a.get('/api/r/tna-daily?date=' + D), 'daily');
    const imran = daily.rows.find(x => x.code === 'E001'), ali = daily.rows.find(x => x.code === 'E002');
    assert.strictEqual(imran.status, 'late'); assert.strictEqual(imran.late_min, 25); assert.strictEqual(imran.first_in, '08:25'); assert.strictEqual(imran.last_out, '17:45');
    assert.strictEqual(imran.overtime_min, 45, 'overtime past 30 min threshold');
    assert.strictEqual(ali.status, 'present'); assert.strictEqual(ali.early_min, 50);
    assert.strictEqual(daily.unknown_punches, 1);
    ok(await a.post('/api/e/leaves', { employee_id: emp.id, type: 'annual', from_date: day(1), to_date: day(2) }), 'leave');
    assert.strictEqual((await a.post('/api/e/leaves', { employee_id: emp.id, from_date: day(2), to_date: day(1) })).status, 400);
    const monthly = ok(await a.get('/api/r/tna-monthly?month=' + D.slice(0, 7)), 'monthly');
    assert.strictEqual(monthly.rows.length, 2); assert.ok(monthly.rows[0].grid.length >= 28);
    ok(await a.get('/api/r/tna-today'), 'today');
    r = ok(await a.post('/api/e/attendance_devices/' + dev.id + '/do/test', {}), 'test webhook device');
    assert.ok(r.ok);
    r = await a.post('/api/e/attendance_devices/' + dev.id + '/do/sync', {});
    assert.strictEqual(r.status, 400, 'webhook devices are not pulled');

    /* ---------- dashboard, CRM 360, secrets, permissions ---------- */
    const dash = ok(await a.get('/api/r/dashboard'), 'dashboard');
    assert.strictEqual(dash.series.length, 12);
    assert.ok(dash.kpi.sales_year > 0 && dash.kpi.payable > 0 && dash.attendance);
    const c360 = ok(await a.get('/api/r/crm360?customer=' + project.customer_id), 'crm360');
    assert.ok(c360.customer.invoiced > 0 && c360.projects.length === 1 && c360.work_orders.length === 2);
    const dahua = ok(await a.post('/api/e/attendance_devices', { name: 'Dahua door', protocol: 'dahua_http', ip_address: '192.0.2.10', password: 'secret-pw' }), 'dahua');
    assert.strictEqual(dahua.password, '••••', 'device password never returned');
    ok(await a.post('/api/e/attendance_devices', { id: dahua.id, password: '••••', name: 'Dahua door 1' }), 'save without retyping password');
    // a sales user cannot see accounts or attendance
    const t = ok(await a.post('/api/team', { email: 'sales@fabulouzz.test', name: 'Sara', role: 'sales', password: 'sales-pass-123' }), 'team');
    const s = client(base);
    ok(await s.form('/login', { email: 'sales@fabulouzz.test', password: 'sales-pass-123' }), 'sales sign-in');
    ok(await s.post('/api/account/password', { current: 'sales-pass-123', next: 'sales-pass-456' }), 'change pw');
    assert.strictEqual((await s.get('/api/r/tb')).status, 403);
    assert.strictEqual((await s.get('/api/e/employees')).status, 403);
    assert.strictEqual((await s.get('/api/e/journal_entries')).status, 403);
    ok(await s.get('/api/e/leads'), 'sales can see leads');
    const sExp = ok(await s.post('/api/e/expenses', { description: 'Parking', category_id: fuel.id, amount: 20 }), 'sales expense');
    assert.strictEqual((await s.post('/api/e/expenses/' + sExp.id + '/do/approve', {})).status, 403, 'sales cannot approve');
    assert.strictEqual((await s.post('/api/e/expenses', { id: sExp.id, status: 'approved' })).status, 403, 'nor by editing the status');
    const people = ok(await s.get('/api/people'), 'people');
    assert.ok(people.includes('Sara'));

    console.log('all module checks passed (' + (PG ? 'postgres' : 'sqlite') + ')');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    server.close();
    if (!PG) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} }
    setTimeout(() => process.exit(process.exitCode || 0), 50);
  }
});
