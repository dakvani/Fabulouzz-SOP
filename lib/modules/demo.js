'use strict';
/* Demo data: a believable set of records in every module, so a new company can be
   explored before go-live. Every record created here is listed in the setting
   "demo_data"; "Remove demo data" deletes exactly those records (and the journal
   entries posted from them) and resets numbering that only demo records used.
   Names are fictional. */
const { ENTITIES } = require('./meta');
const acc = require('./accounts');
const { DbError } = require('../store/repo');

const pad = (n) => String(n).padStart(2, '0');
const dayStr = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const day = (offset) => dayStr(new Date(Date.now() + offset * 864e5));
const nowIso = () => new Date().toISOString();
const pick = (arr, i) => arr[((i % arr.length) + arr.length) % arr.length];

async function status(db) {
  const s = await db.get('settings', 'demo_data');
  if (!s || !s.value) return { loaded: false };
  let v = {};
  try { v = JSON.parse(s.value); } catch (e) { return { loaded: false }; }
  const counts = {};
  for (const [t] of v.ids || []) counts[t] = (counts[t] || 0) + 1;
  return { loaded: true, loaded_at: v.loaded_at, by: v.by, records: (v.ids || []).length, counts };
}

/* engine: { createRecord, createDoc, nextNumber }  c: the request context */
async function load(c, engine) {
  const db = c.db;
  if ((await status(db)).loaded) throw new DbError('Demo data is already loaded. Remove it first to load it again.', 409);
  const ids = [];
  const keep = (table, id) => { if (id) ids.push([table, id]); return id; };
  /* demo records are created quietly: one audit line at the end, not hundreds */
  const q = { ...c, audit: async () => {}, userName: c.userName };
  const rec = async (entity, body) => { const r = await engine.createRecord(q, entity, body); keep(entity, r.id); return r; };
  const doc = async (type, fields, lines, patch) => {
    const d = await engine.createDoc(q, type, { ...fields, from: 'demo data' }, lines);
    keep('docs', d.id);
    if (patch) { await db.update('docs', d.id, { ...patch, updated_at: nowIso() }); await acc.postDoc(db, await db.get('docs', d.id), engine.nextNumber); }
    return d;
  };
  const ins = async (table, row) => keep(table, await db.insert(table, { created_at: nowIso(), updated_at: nowIso(), ...row }));

  try {
    /* ---- customers & items ---- */
    const CUST = [
      ['Al Waha Mall Management', 'Riyadh', 'Faisal Al-Harbi', '+966 11 000 1101'],
      ['Najd Logistics Park', 'Riyadh', 'Omar Al-Qahtani', '+966 11 000 1102'],
      ['Green Crescent Hospital', 'Jeddah', 'Dr. Sara Al-Zahrani', '+966 12 000 1103'],
      ['Horizon Schools Group', 'Dammam', 'Khalid Al-Dossary', '+966 13 000 1104'],
    ];
    const cust = [];
    for (const [name, city, contact, phone] of CUST) {
      cust.push(await ins('customers', { name, city, country: 'Saudi Arabia', contact, phone, email: '', address1: city + ' (demo address)' }));
    }
    const ITEMS = [
      ['DEMO-CAM-4MP', 'Dahua 4MP IR bullet camera', 'Nos', 420, 'item'], ['DEMO-NVR-16', 'Dahua 16-channel NVR', 'Nos', 1650, 'item'],
      ['DEMO-FT-ASI', 'Dahua face recognition access terminal', 'Nos', 2350, 'item'], ['DEMO-HDD-4T', '4TB surveillance hard disk', 'Nos', 480, 'item'],
      ['DEMO-CAT6', 'CAT6 cable, 305 m box', 'Box', 390, 'item'], ['DEMO-SVC-INST', 'Installation & commissioning', 'Lot', 2500, 'service'],
    ];
    const items = [];
    for (const [part_no, name, uom, rate, kind] of ITEMS) {
      const ex = await db.find('items', { part_no });
      items.push(ex ? ex.id : await ins('items', { part_no, name, uom, rate, vat_rate: 15, kind, active: true, description: name }));
    }
    const it = async (i) => db.get('items', items[i]);
    const line = async (i, qty) => { const x = await it(i); return x ? { item_id: x.id, part_no: x.part_no, name: x.name, description: x.name, qty, uom: x.uom, rate: x.rate } : null; };

    /* ---- CRM ---- */
    const contacts = [];
    for (let i = 0; i < CUST.length; i++) contacts.push(await rec('contacts', { name: CUST[i][2], customer_id: cust[i], designation: pick(['Facility Manager', 'IT Manager', 'Procurement', 'Security Head'], i), phone: CUST[i][3], is_primary: true }));
    const ACT = [['Quarterly review meeting', 'meeting', 1, 'planned'], ['Send revised CCTV layout', 'email', 0, 'planned'], ['Call about AMC renewal', 'call', 2, 'planned'],
      ['Site walk-through', 'visit', -2, 'done'], ['WhatsApp follow-up on PO', 'whatsapp', -1, 'done']];
    for (let i = 0; i < ACT.length; i++) await rec('activities', { subject: ACT[i][0], type: ACT[i][1], status: ACT[i][3], due_date: day(ACT[i][2]), due_time: pick(['10:00', '11:30', '14:00'], i), customer_id: cust[i % cust.length], contact_id: contacts[i % contacts.length].id, owner: c.userName });

    /* ---- leads ---- */
    const LEADS = [
      ['CCTV upgrade - 3 floors', 'qualified', 'referral', 'Al Waha Mall Management', 185000, 'cctv', 2],
      ['Face terminals for 4 gates', 'proposal', 'website', 'Najd Logistics Park', 64000, 'access_control', 1],
      ['Time attendance for 600 staff', 'negotiation', 'existing_customer', 'Green Crescent Hospital', 98000, 'time_attendance', 0],
      ['Campus network refresh', 'new', 'exhibition', 'Horizon Schools Group', 240000, 'networking', 3],
      ['Warehouse perimeter alarm', 'contacted', 'phone', 'Desert Rose Warehousing', 52000, 'cctv', -1],
      ['Annual maintenance contract', 'won', 'existing_customer', 'Al Waha Mall Management', 36000, 'amc', 0],
    ];
    const leads = [];
    for (let i = 0; i < LEADS.length; i++) {
      const [title, stage, source, company_name, est_value, service, fu] = LEADS[i];
      const custId = cust.find((_, k) => CUST[k][0] === company_name) || null;
      leads.push(await rec('leads', { title, stage, source, company_name, customer_id: custId, contact_name: pick(CUST, i)[2], phone: pick(CUST, i)[3], est_value, service,
        owner: c.userName, next_followup: day(fu), expected_close: day(20 + i * 7), priority: pick(['normal', 'high', 'normal', 'urgent'], i), location: pick(CUST, i)[1],
        requirements: 'Demo requirement: ' + title.toLowerCase() + '.' }));
    }
    const FU = [['Discussed camera positions and storage days', 'positive', -6], ['Client asked for an alternative brand', 'neutral', -4], ['Sent proposal, awaiting feedback', 'positive', -2],
      ['No answer, will call again', 'no_answer', -1], ['Price negotiation meeting', 'positive', 0]];
    for (let i = 0; i < FU.length; i++) await rec('lead_followups', { lead_id: leads[i].id, date: day(FU[i][2]), type: pick(['call', 'meeting', 'email', 'whatsapp', 'visit'], i), outcome: FU[i][1], notes: FU[i][0], next_date: day(i + 1), by_user: c.userName });

    /* ---- sales documents ---- */
    const l = async (...xs) => (await Promise.all(xs.map(([i, n]) => line(i, n)))).filter(Boolean);
    await doc('QT', { customer_id: cust[0], subject: 'CCTV upgrade - phase 1' }, await l([0, 24], [1, 2], [3, 4], [5, 1]), { status: 'sent' });
    await doc('QT', { customer_id: cust[1], subject: 'Face terminals for gates' }, await l([2, 4], [4, 2], [5, 1]), { status: 'draft' });
    const inv1 = await doc('INV', { customer_id: cust[2], subject: 'Time attendance terminals' }, await l([2, 6], [5, 1]), { status: 'sent', doc_date: day(-20) });
    await doc('INV', { customer_id: cust[3], subject: 'Network cabling' }, await l([4, 10], [5, 1]), { status: 'sent', doc_date: day(-5) });
    await doc('RC', { customer_id: cust[2], subject: 'Payment received', extra: { against_doc: inv1.number, paid_amount: '10000', payment_method: 'Bank Transfer' } }, [], { status: 'paid', doc_date: day(-3) });

    /* ---- projects ---- */
    const p1 = await rec('projects', { name: 'Green Crescent attendance roll-out', status: 'active', customer_id: cust[2], manager: c.userName, location: 'Jeddah', start_date: day(-25), end_date: day(35), contract_value: 98000, budget: 61000, description: 'Supply, install and configure face terminals and SOP attendance.' });
    const p2 = await rec('projects', { name: 'Al Waha CCTV upgrade', status: 'planning', customer_id: cust[0], manager: c.userName, location: 'Riyadh', start_date: day(5), end_date: day(60), contract_value: 185000, budget: 120000 });
    const TASKS = [[p1, 'Site survey', 'done', -20, 6], [p1, 'Install terminals', 'in_progress', 3, 24], [p1, 'Enrol faces', 'todo', 10, 12], [p1, 'Training', 'todo', 20, 4],
      [p2, 'Design camera layout', 'in_progress', 4, 10], [p2, 'Order equipment', 'todo', 8, 3]];
    for (const [p, title, st, due, h] of TASKS) await rec('project_tasks', { project_id: p.id, title, status: st, due_date: day(due), est_hours: h, assignee: c.userName, priority: 'normal' });
    await rec('project_milestones', { project_id: p1.id, name: 'Advance 50%', due_date: day(-20), amount: 49000, status: 'achieved' });
    await rec('project_milestones', { project_id: p1.id, name: 'Handover', due_date: day(35), amount: 49000, status: 'pending' });
    await rec('project_milestones', { project_id: p2.id, name: 'Mobilisation', due_date: day(10), amount: 55500, status: 'pending' });
    await engine.recalcProject(db, p1.id); await engine.recalcProject(db, p2.id);

    /* ---- service ---- */
    const t1 = await rec('service_tickets', { subject: 'Camera 12 offline', status: 'open', priority: 'high', customer_id: cust[0], category: 'repair', contact_name: CUST[0][2], phone: CUST[0][3], site: 'Level 2 car park', assigned_to: c.userName, reported_at: day(0) });
    const t2 = await rec('service_tickets', { subject: 'Door terminal not recognising faces', status: 'assigned', priority: 'normal', customer_id: cust[2], category: 'maintenance', site: 'Main gate', assigned_to: c.userName, reported_at: day(-1) });
    await rec('service_tickets', { subject: 'Quarterly preventive maintenance', status: 'resolved', priority: 'low', customer_id: cust[3], category: 'maintenance', site: 'Campus A', reported_at: day(-9) });
    const wo1 = await rec('work_orders', { customer_id: cust[0], ticket_id: t1.id, status: 'scheduled', work_type: 'repair', priority: 'high', site_address: 'Level 2 car park', contact_person: CUST[0][2], scheduled_date: day(0), technicians: c.userName, problem_reported: 'Camera 12 offline since morning.' });
    const wo2 = await rec('work_orders', { customer_id: cust[2], ticket_id: t2.id, status: 'completed', work_type: 'corrective_maintenance', site_address: 'Main gate', scheduled_date: day(-1), visit_date: day(-1), time_in: '09:10', time_out: '11:40',
      technicians: c.userName, labour_hours: 2.5, labour_rate: 150, problem_reported: 'Terminal does not recognise enrolled faces.', work_performed: 'Cleaned lens, updated firmware, re-enrolled 14 faces, tested OK.', customer_rep_name: 'Gate supervisor' });
    void wo1; void wo2;

    /* ---- purchase ---- */
    const sup = [];
    for (const [name, terms] of [['Gulf Security Distribution', 'net_30'], ['Arabian Cable Supplies', 'net_15'], ['Coastal IT Wholesale', 'cash']]) sup.push(await rec('suppliers', { name, payment_terms: terms, city: 'Riyadh', country: 'Saudi Arabia', contact: 'Sales desk' }));
    const poLines = async (...xs) => (await Promise.all(xs.map(async ([i, n, r]) => { const x = await it(i); return x ? { item_id: x.id, part_no: x.part_no, description: x.name, qty: n, uom: x.uom, rate: r, vat_rate: 15, received_qty: 0 } : null; }))).filter(Boolean);
    const po1 = await rec('purchase_orders', { supplier_id: sup[0].id, status: 'sent', date: day(-6), expected_date: day(4), project_id: p1.id, deliver_to: 'Main warehouse' });
    let sub = 0, vat = 0, seq = 1;
    for (const pl of await poLines([2, 6, 1700], [3, 4, 330])) {
      await db.insert('po_lines', { ...pl, parent_id: po1.id, seq: seq++ });
      sub += pl.qty * pl.rate; vat += pl.qty * pl.rate * 0.15;
    }
    await db.update('purchase_orders', po1.id, { subtotal: sub, vat: Math.round(vat * 100) / 100, total: Math.round((sub + vat) * 100) / 100 });
    const bill = await rec('supplier_bills', { supplier_id: sup[1].id, supplier_invoice_no: 'ACS-55102', bill_date: day(-8), due_date: day(7), subtotal: 2600, vat: 390, project_id: p1.id });
    await rec('supplier_payments', { supplier_id: sup[1].id, bill_id: bill.id, date: day(-2), amount: 1500, method: 'bank_transfer', reference: 'TRF-DEMO-01' });

    /* ---- expenses ---- */
    const cats = await db.list('expense_categories');
    const cat = (re) => (cats.find(x => re.test(x.name)) || cats[0] || {}).id;
    const EXP = [['Fuel for site vans', /fuel|transport/i, 380, 'approved', -3], ['Team lunch at site', /meal|food|staff/i, 240, 'submitted', -1], ['Cable ties and connectors', /material|supplies|tools/i, 155, 'draft', 0],
      ['Parking at hospital', /transport|travel/i, 60, 'paid', -6], ['Mobile data recharge', /phone|telecom|internet/i, 115, 'submitted', -2]];
    for (const [description, re, amount, st, d] of EXP) {
      const cid = cat(re);
      if (!cid) continue;
      await rec('expenses', { description, category_id: cid, amount, vat: Math.round(amount * 0.15 * 100) / 100, status: st, date: day(d), paid_via: 'cash', project_id: p1.id });
    }

    /* ---- people & attendance ---- */
    const depId = async (name) => { const ex = await db.find('departments', { name }); return ex ? ex.id : (await rec('departments', { name, manager: c.userName })).id; };
    const deps = [await depId('Installation'), await depId('Sales'), await depId('Administration')];
    const shift = (await db.list('shifts'))[0];
    const EMP = [['Ahmed Al-Saleh', 'Site engineer', 0], ['Yousef Al-Amri', 'CCTV technician', 0], ['Rakesh Menon', 'Network technician', 0], ['Noura Al-Fahad', 'Sales executive', 1], ['Imran Sheikh', 'Storekeeper', 2], ['Maria Santos', 'Accountant', 2]];
    const emps = [];
    for (let i = 0; i < EMP.length; i++) {
      const code = 'DEMO' + pad(i + 1), dev = String(9001 + i);
      if (await db.find('employees', { code }) || await db.find('employees', { device_user_id: dev })) continue;
      emps.push(await rec('employees', { code, name: EMP[i][0], designation: EMP[i][1], department_id: deps[EMP[i][2]], shift_id: shift ? shift.id : null, status: 'active', device_user_id: dev, join_date: day(-400 + i * 30) }));
    }
    if (emps[5]) await rec('leaves', { employee_id: emps[5].id, type: 'annual', status: 'approved', from_date: day(0), to_date: day(4), reason: 'Demo leave' });
    const dev = await rec('attendance_devices', { name: 'Head office terminal (demo)', brand: 'dahua', protocol: 'webhook', model: 'ASI7213X (demo)', location: 'Head office', status: 'active', direction: 'auto' });

    /* ---- cameras, automations, events ---- */
    const CAMS = [
      { name: 'Main entrance face terminal', kind: 'face_terminal', protocol: 'demo', location: 'Head office - main door', zone: 'Reception', attendance_role: 'entry', has_door: true, door_channel: 1 },
      { name: 'Staff exit face terminal', kind: 'face_terminal', protocol: 'demo', location: 'Head office - rear door', zone: 'Reception', attendance_role: 'exit', has_door: true, door_channel: 1 },
      { name: 'Lobby camera', kind: 'demo', protocol: 'demo', location: 'Reception lobby', zone: 'Reception', occupancy_limit: 12 },
      { name: 'Warehouse perimeter', kind: 'demo', protocol: 'demo', location: 'Warehouse yard', zone: 'Warehouse', occupancy_limit: 6 },
    ];
    const cams = [];
    for (const cm of CAMS) cams.push(await rec('cameras', { ...cm, brand: 'dahua', status: 'active', listen_events: true, show_on_dashboard: true, refresh_sec: 2, attendance_from: '05:00', attendance_to: '23:59', dedupe_min: 3 }));
    await rec('automation_rules', { name: 'Open main door for recognised staff', active: true, trigger: 'face_id', camera_id: cams[0].id, known_person: 'employee', action: 'open_door', from_time: '06:00', to_time: '22:00', cooldown_sec: 5 });
    await rec('automation_rules', { name: 'Alert: stranger at main entrance', active: true, trigger: 'face_id', camera_id: cams[0].id, known_person: 'stranger', action: 'alert', cooldown_sec: 30 });
    await rec('automation_rules', { name: 'After-hours intrusion in warehouse', active: true, trigger: 'intrusion', camera_id: cams[3].id, action: 'alert', from_time: '19:00', to_time: '06:00', cooldown_sec: 60 });
    await rec('automation_rules', { name: 'Lobby over capacity', active: true, trigger: 'occupancy', camera_id: cams[2].id, min_count: 12, action: 'alert', cooldown_sec: 300 });

    /* punches for the last six working days, from the entrance / exit terminals */
    for (let back = 6; back >= 0; back--) {
      const date = day(-back);
      const dow = new Date(date + 'T12:00:00').getDay();
      if (dow === 5 || dow === 6) continue;
      for (let i = 0; i < emps.length; i++) {
        if (i === 5 && back <= 0) continue;                                    // on leave today
        if ((i + back) % 9 === 4) continue;                                    // the odd absence
        const late = (i * 7 + back * 3) % 5 === 0 ? 14 + i : (i + back) % 6;
        const inT = date + ' ' + pad(7 + Math.floor((50 + late) / 60)) + ':' + pad((50 + late) % 60) + ':' + pad((i * 13) % 60);
        await ins('attendance_logs', { employee_id: emps[i].id, device_user_id: emps[i].device_user_id, punch_time: inT, punch_date: date, direction: 'in', method: 'face', camera_id: cams[0].id, note: 'Camera: ' + cams[0].name, created_by: 'demo' });
        if (back === 0) continue;
        const outM = 17 * 60 + ((i * 11 + back * 5) % 40);
        const outT = date + ' ' + pad(Math.floor(outM / 60)) + ':' + pad(outM % 60) + ':' + pad((i * 7) % 60);
        await ins('attendance_logs', { employee_id: emps[i].id, device_user_id: emps[i].device_user_id, punch_time: outT, punch_date: date, direction: 'out', method: i === 2 ? 'card' : 'face', camera_id: cams[1].id, device_id: dev.id, note: 'Camera: ' + cams[1].name, created_by: 'demo' });
      }
    }
    /* camera events over the last three days, every family represented */
    const EV = [
      ['face_id', 'FaceRecognition', 0], ['face', 'FaceDetection', 2], ['human', 'SmartMotionHuman', 2], ['motion', 'VideoMotion', 3], ['intrusion', 'CrossRegionDetection', 3],
      ['behavior', 'WanderDetection', 2], ['activity', 'LeftDetection', 3], ['occupancy', 'ManNumDetection', 2], ['access', 'AccessControl', 0], ['face_id', 'FaceRecognition', 1],
    ];
    let k = 0;
    for (let back = 2; back >= 0; back--) {
      const hours = back === 0 ? Math.max(1, new Date().getHours()) : 23;
      for (let n = 0; n < 22; n++) {
        const [category, code, camIdx] = EV[(n + back) % EV.length];
        const h = Math.min(hours, 6 + Math.floor(n * (hours - 6) / 22)), mi = (n * 17 + back * 7) % 60;
        if (back === 0 && h > new Date().getHours()) continue;
        const time = day(-back) + ' ' + pad(h) + ':' + pad(mi) + ':' + pad((n * 31) % 60);
        const emp = ['face_id', 'access'].includes(category) && (n % 5 !== 3) ? emps[(n + back) % Math.max(1, emps.length)] : null;
        const sev = ['intrusion', 'behavior'].includes(category) || (category === 'face_id' && !emp) ? 'warning' : 'info';
        const cnt = category === 'occupancy' ? 2 + ((n * 5 + back) % 13) : null;
        await ins('camera_events', { event_time: time, event_date: time.slice(0, 10), camera_id: cams[camIdx].id, category, code, state: 'pulse',
          severity: cnt && cnt > 12 ? 'warning' : sev, person_id: emp ? emp.device_user_id : (category === 'face_id' ? '9' + (100 + n) : null), employee_id: emp ? emp.id : null,
          person_name: emp ? emp.name : null, direction: ['face_id', 'access'].includes(category) ? (camIdx === 1 ? 'out' : 'in') : 'none', people_count: cnt,
          confidence: emp ? 86 + (n % 12) : null,
          attributes: ['face', 'face_id'].includes(category) ? 'Age: ' + (24 + (n * 3) % 30) + ', Gender: ' + (n % 4 ? 'Male' : 'Female') + ', Mask: no, Glasses: ' + (n % 3 ? 'no' : 'yes') : category === 'human' ? 'Coat: ' + pick(['blue', 'white', 'black', 'grey'], n) : null,
          attendance: emp && camIdx === 0 && category === 'face_id' ? 'IN recorded ' + time.slice(11, 16) : null,
          acknowledged: sev === 'info' || back > 0, created_by: 'demo' });
        k++;
      }
    }
  } catch (e) {
    /* leave nothing half-loaded */
    await removeIds(db, ids);
    throw e;
  }
  await db.upsert('settings', { id: 'demo_data', value: JSON.stringify({ loaded_at: nowIso(), by: c.userName, ids }) });
  await c.audit('create', 'demo', '', 'Loaded demo data (' + ids.length + ' records)');
  return { ok: true, records: ids.length, message: 'Demo data loaded: ' + ids.length + ' records across every module.' };
}

async function removeIds(db, ids) {
  const all = new Set(ids.map(x => x[1]));
  /* journal entries posted from demo documents, expenses, bills and payments */
  for (const je of await db.list('journal_entries')) if (je.source_id && all.has(je.source_id)) await db.del('journal_entries', je.id);
  let failed = 0;
  for (const [table, id] of [...ids].reverse()) {
    try { await db.del(table, id); } catch (e) { failed++; }
  }
  /* second pass for anything a later record still pointed at */
  if (failed) for (const [table, id] of [...ids].reverse()) { try { await db.del(table, id); } catch (e) {} }
  return failed;
}

async function remove(c) {
  const db = c.db;
  const s = await db.get('settings', 'demo_data');
  if (!s || !s.value) throw new DbError('No demo data is loaded.', 409);
  const v = JSON.parse(s.value);
  const ids = v.ids || [];
  await removeIds(db, ids);
  let left = 0;
  for (const [t, id] of ids) if (await db.get(t, id)) left++;
  /* numbering: forget counters whose series has no records left, so production starts at 0001 */
  const TABLE = {};
  for (const [name, e] of Object.entries(ENTITIES)) if (e.number) TABLE[e.number.type] = name;
  for (const ctr of await db.list('counters')) {
    const m = /^([A-Z]+)-\d{4}$/.exec(ctr.id);
    if (!m) continue;
    const type = m[1];
    const n = ['QT', 'INV', 'PI', 'RC', 'DN'].includes(type) ? await db.count('docs', { doc_type: type }) : TABLE[type] ? await db.count(TABLE[type]) : -1;
    if (n === 0) await db.del('counters', ctr.id);
  }
  await db.del('settings', 'demo_data');
  await c.audit('delete', 'demo', '', 'Removed demo data (' + (ids.length - left) + ' records)');
  return { ok: true, removed: ids.length - left, kept: left,
    message: 'Demo data removed (' + (ids.length - left) + ' records).' + (left ? ' ' + left + ' record(s) are used by your own data and were kept.' : '') };
}

module.exports = { status, load, remove };
