'use strict';
/* Time & attendance.

   Punches arrive four ways and all land in attendance_logs:
     1. Dahua face terminals: SOP pulls access records over the device's HTTP
        API (recordFinder.cgi, HTTP digest auth) - on demand or every N minutes.
     2. ZKTeco terminals: the device pushes to SOP with the ADMS ("iclock")
        protocol; SOP recognises it by serial number.
     3. Any other terminal or middleware: HTTP POST to the device's webhook URL.
     4. File import (CSV / text export from the terminal software) or manual entry.

   Reports work out first in / last out per employee per day against the
   employee's shift: late, early leave, worked hours, overtime, absence. */
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { DbError } = require('../store/repo');

const now = () => new Date().toISOString();
const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const today = () => localDate(new Date());
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const toMin = (hhmm) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const hm = (min) => min == null ? '' : pad(Math.floor(min / 60)) + ':' + pad(min % 60);

/* "2026-12-12 08:03:00" from many inputs: ISO, unix seconds, dd/mm/yyyy hh:mm */
function normTime(v, mode) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number' || /^\d{9,11}$/.test(String(v))) {
    const d = new Date(Number(v) * 1000);
    if (mode === 'utc') return localDate(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    return d.toISOString().slice(0, 19).replace('T', ' ');           // device clock: keep its wall time
  }
  let s = String(v).trim().replace('T', ' ').replace(/Z$|[+-]\d{2}:?\d{2}$/, '');
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (m) s = m[3] + '-' + pad(m[2]) + '-' + pad(m[1]) + ' ' + pad(m[4]) + ':' + m[5] + ':' + (m[6] || '00');
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (!m) return null;
  return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]) + ' ' + pad(m[4]) + ':' + m[5] + ':' + (m[6] || '00');
}

const METHOD_DAHUA = { 0: 'password', 1: 'card', 4: 'fingerprint', 15: 'face', 21: 'face' };
const METHOD_ZK = { 0: 'password', 1: 'fingerprint', 2: 'card', 4: 'card', 15: 'face' };

/* ---------------- storing punches ---------------- */
async function employeeMap(db) {
  const m = {};
  for (const e of await db.list('employees')) if (e.device_user_id) m[e.device_user_id] = e;
  return m;
}

/* records: [{ user_id, time, direction?, method? }] */
async function ingest(db, records, device, by) {
  const emps = await employeeMap(db);
  let added = 0, skipped = 0;
  const unknown = new Set();
  for (const r of records) {
    const uidv = String(r.user_id == null ? '' : r.user_id).trim();
    const t = normTime(r.time, device && device.time_mode);
    if (!uidv || !t) { skipped++; continue; }
    const emp = emps[uidv];
    if (!emp) unknown.add(uidv);
    if (await db.find('attendance_logs', { device_user_id: uidv, punch_time: t })) { skipped++; continue; }
    const dir = ['in', 'out'].includes(r.direction) ? r.direction : (device && ['in', 'out'].includes(device.direction) ? device.direction : 'auto');
    try {
      await db.insert('attendance_logs', {
        employee_id: emp ? emp.id : null, device_user_id: uidv, punch_time: t, punch_date: t.slice(0, 10),
        direction: dir, method: r.method || 'other', device_id: device ? device.id : null,
        note: r.note || '', created_by: by || 'device', created_at: now(), updated_at: now(),
      });
      added++;
    } catch (e) { if (e.kind === 'unique') skipped++; else throw e; }
  }
  return { added, skipped, unknown_users: [...unknown] };
}

/* CSV / TSV text: user id, date time [, direction] - header row optional */
function parseImport(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const cells = line.split(/\t|,|;/).map(s => s.trim().replace(/^"|"$/g, ''));
    if (cells.length < 2) continue;
    let time = cells[1], rest = 2;
    if (/^\d{4}-\d{2}-\d{2}$|^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$/.test(cells[1]) && /^\d{1,2}:\d{2}/.test(cells[2] || '')) { time = cells[1] + ' ' + cells[2]; rest = 3; }
    if (!normTime(time)) continue;                       // header or junk
    const d = String(cells[rest] || '').toLowerCase();
    out.push({ user_id: cells[0], time, direction: /^(in|0|check.?in|entry)$/.test(d) ? 'in' : /^(out|1|check.?out|exit)$/.test(d) ? 'out' : undefined, method: 'import' });
  }
  return out;
}

/* ---------------- Dahua HTTP API (digest auth) ---------------- */
function httpGet(dev, pathQ, authHeader) {
  const lib = dev.use_https === '1' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request({
      host: dev.ip_address, port: Number(dev.port) || (dev.use_https === '1' ? 443 : 80), path: pathQ, method: 'GET',
      headers: authHeader ? { authorization: authHeader } : {}, timeout: 10000, rejectUnauthorized: false,
    }, (res) => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => { d += c; if (d.length > 8e6) req.destroy(new Error('Response too large')); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: d }));
    });
    req.on('timeout', () => req.destroy(new Error('The device did not answer within 10 seconds')));
    req.on('error', reject);
    req.end();
  });
}
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
async function dahuaGet(dev, pathQ) {
  if (!dev.ip_address) throw new DbError('Enter the device IP address first.', 400);
  let r = await httpGet(dev, pathQ);
  if (r.status === 401) {
    const h = String(r.headers['www-authenticate'] || '');
    const get = (k) => { const m = new RegExp(k + '="?([^",]+)"?', 'i').exec(h); return m ? m[1] : ''; };
    const user = dev.username || 'admin', pass = dev.password || '';
    if (/^Digest/i.test(h)) {
      const realm = get('realm'), nonce = get('nonce'), opaque = get('opaque'), qop = get('qop') ? 'auth' : '';
      const nc = '00000001', cnonce = crypto.randomBytes(8).toString('hex');
      const ha1 = md5(user + ':' + realm + ':' + pass), ha2 = md5('GET:' + pathQ);
      const resp = qop ? md5([ha1, nonce, nc, cnonce, qop, ha2].join(':')) : md5([ha1, nonce, ha2].join(':'));
      const auth = 'Digest username="' + user + '", realm="' + realm + '", nonce="' + nonce + '", uri="' + pathQ + '", ' +
        (qop ? 'qop=' + qop + ', nc=' + nc + ', cnonce="' + cnonce + '", ' : '') + 'response="' + resp + '"' + (opaque ? ', opaque="' + opaque + '"' : '');
      r = await httpGet(dev, pathQ, auth);
    } else {
      r = await httpGet(dev, pathQ, 'Basic ' + Buffer.from(user + ':' + pass).toString('base64'));
    }
  }
  if (r.status === 401) throw new DbError('The device refused the username or password.', 400);
  if (r.status !== 200) throw new DbError('The device answered HTTP ' + r.status + '.', 400);
  return r.body;
}
const kv = (body) => {
  const o = {};
  for (const line of String(body).split(/\r?\n/)) { const i = line.indexOf('='); if (i > 0) o[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return o;
};

async function testDevice(db, dev) {
  if (dev.protocol === 'zk_adms') {
    return { ok: true, message: 'ZKTeco push: set the terminal\'s Cloud/ADMS server to this SOP address and port. ' +
      (dev.last_sync_at ? 'Last contact ' + dev.last_sync_at : 'No contact from serial ' + (dev.serial_no || '(enter the serial)') + ' yet.') };
  }
  if (dev.protocol === 'webhook') return { ok: true, message: 'Webhook devices push to SOP; nothing to test from here. ' + (dev.last_sync_at ? 'Last push ' + dev.last_sync_at : 'No push received yet.') };
  if (dev.protocol === 'csv') return { ok: true, message: 'File-import device: use Attendance → Import punches.' };
  const info = kv(await dahuaGet(dev, '/cgi-bin/magicBox.cgi?action=getSystemInfo'));
  const patch = {};
  if (info.deviceType && !dev.model) patch.model = info.deviceType;
  if (info.serialNumber && !dev.serial_no) patch.serial_no = info.serialNumber;
  if (Object.keys(patch).length) await db.update('attendance_devices', dev.id, { ...patch, updated_at: now() });
  return { ok: true, message: 'Connected: ' + (info.deviceType || 'Dahua device') + (info.serialNumber ? ' · serial ' + info.serialNumber : '') };
}

async function syncDahua(db, dev) {
  const end = Math.floor(Date.now() / 1000) + 86400;
  const since = dev.last_sync_at ? Math.floor(Date.parse(dev.last_sync_at) / 1000) - 86400 : end - 45 * 86400;
  let start = since, records = [], pages = 0;
  while (pages++ < 30) {
    const body = await dahuaGet(dev, '/cgi-bin/recordFinder.cgi?action=find&name=AccessControlCardRec&StartTime=' + start + '&EndTime=' + end + '&count=500');
    const o = kv(body);
    const found = Number(o.found || 0);
    const batch = [];
    for (let i = 0; i < found; i++) {
      const p = 'records[' + i + '].';
      if (o[p + 'Status'] === '0') continue;                       // refused at the door
      const userId = o[p + 'UserID'] || o[p + 'CardNo'];
      const t = Number(o[p + 'CreateTime']);
      if (!userId || !t) continue;
      batch.push({ user_id: userId, time: t, method: METHOD_DAHUA[o[p + 'Method']] || 'other',
        direction: /exit/i.test(o[p + 'Type'] || '') ? 'out' : /entry/i.test(o[p + 'Type'] || '') ? 'in' : undefined, ct: t });
    }
    records = records.concat(batch);
    if (found < 500 || !batch.length) break;
    start = Math.max(...batch.map(b => b.ct)) + 1;
  }
  return ingest(db, records, dev, 'device');
}

async function syncDevice(db, dev) {
  if (dev.protocol !== 'dahua_http') throw new DbError('Only Dahua HTTP devices are pulled; this device sends punches to SOP by itself.', 400);
  let res, msg;
  try {
    res = await syncDahua(db, dev);
    msg = 'Downloaded: ' + res.added + ' new, ' + res.skipped + ' already in SOP' + (res.unknown_users.length ? ', unknown terminal IDs: ' + res.unknown_users.slice(0, 8).join(', ') : '');
  } catch (e) {
    msg = 'Failed: ' + e.message;
    await db.update('attendance_devices', dev.id, { last_sync_result: msg.slice(0, 300), updated_at: now() });
    throw e;
  }
  await db.update('attendance_devices', dev.id, { last_sync_at: now(), last_sync_result: msg.slice(0, 300), updated_at: now() });
  return { ...res, message: msg };
}

/* ---------------- ZKTeco ADMS push ("iclock") ---------------- */
function zkOptions(sn) {
  return ['GET OPTION FROM: ' + sn, 'ATTLOGStamp=None', 'OPERLOGStamp=9999', 'ATTPHOTOStamp=None', 'ErrorDelay=30',
    'Delay=10', 'TransTimes=00:00;14:05', 'TransInterval=1', 'TransFlag=TransData AttLog', 'TimeZone=3', 'Realtime=1', 'Encrypt=None'].join('\n');
}
function zkParseAttlog(body) {
  const out = [];
  for (const line of String(body || '').split(/\r?\n/)) {
    const c = line.split('\t');
    if (c.length < 2 || !c[0].trim()) continue;
    const st = String(c[2] || '').trim();
    out.push({ user_id: c[0].trim(), time: c[1].trim(), direction: st === '0' ? 'in' : st === '1' ? 'out' : undefined,
      method: METHOD_ZK[String(c[3] || '').trim()] || 'other' });
  }
  return out;
}

/* webhook body: {records:[...]} | [...] | {...}; accepts Dahua-style keys too */
function parseWebhook(b) {
  const list = Array.isArray(b) ? b : Array.isArray(b && b.records) ? b.records : Array.isArray(b && b.punches) ? b.punches : [b];
  return list.filter(Boolean).map(r => ({
    user_id: r.user_id ?? r.userId ?? r.UserID ?? r.pin ?? r.PIN ?? r.employee_code ?? r.CardNo,
    time: r.time ?? r.punch_time ?? r.timestamp ?? r.CreateTime ?? r.datetime,
    direction: /^(in|entry|0)$/i.test(String(r.direction ?? r.Type ?? r.status ?? '')) ? 'in' : /^(out|exit|1)$/i.test(String(r.direction ?? r.Type ?? r.status ?? '')) ? 'out' : undefined,
    method: String(r.method ?? r.verify ?? '').toLowerCase().match(/face|card|finger|password/) ? String(r.method ?? r.verify).toLowerCase().replace('finger', 'fingerprint').replace('fingerprintprint', 'fingerprint') : (METHOD_DAHUA[r.Method] || 'other'),
  }));
}

/* ---------------- reports ---------------- */
async function context(db) {
  const shifts = {}, depts = {};
  for (const s of await db.list('shifts')) shifts[s.id] = s;
  for (const d of await db.list('departments')) depts[d.id] = d.name;
  const fallback = Object.values(shifts)[0] || { name: 'Default', start_time: '08:00', end_time: '17:00', grace_minutes: '10', break_minutes: '60', work_days: 'Sun,Mon,Tue,Wed,Thu', overtime_after_min: '30' };
  const employees = (await db.list('employees', {}, '"code"')).filter(e => e.status !== 'inactive');
  const holidays = {};
  for (const h of await db.list('holidays')) holidays[h.date] = h.name;
  const leaves = (await db.list('leaves')).filter(l => l.status === 'approved');
  return { shifts, depts, fallback, employees, holidays, leaves };
}

function evaluate(ctxT, emp, date, punches) {
  const sh = ctxT.shifts[emp.shift_id] || ctxT.fallback;
  const dow = DAYS[new Date(date + 'T12:00:00').getDay()];
  const workday = String(sh.work_days || '').toLowerCase().split(/[ ,;]+/).map(s => s.slice(0, 3)).includes(dow);
  const holiday = ctxT.holidays[date];
  const leave = ctxT.leaves.find(l => l.employee_id === emp.id && l.from_date <= date && l.to_date >= date);
  const times = punches.map(p => p.punch_time.slice(11, 16)).sort();
  const ins = punches.filter(p => p.direction === 'in').map(p => p.punch_time.slice(11, 16)).sort();
  const outs = punches.filter(p => p.direction === 'out').map(p => p.punch_time.slice(11, 16)).sort();
  const first = ins[0] || times[0] || '', last = outs.length ? outs[outs.length - 1] : (times.length > 1 ? times[times.length - 1] : '');
  const start = toMin(sh.start_time), end = toMin(sh.end_time), grace = Number(sh.grace_minutes) || 0;
  const f = toMin(first), l = toMin(last);
  let status, late = 0, early = 0, worked = 0, overtime = 0;
  if (f != null && l != null && l > f) {
    worked = l - f;
    if (worked > 300) worked -= Number(sh.break_minutes) || 0;
  }
  if (!times.length) status = holiday ? 'holiday' : leave ? 'leave' : !workday ? 'weekend' : (date > today() ? 'upcoming' : 'absent');
  else {
    if (workday && !holiday && !leave) {
      if (start != null && f > start + grace) late = f - start;
      if (end != null && l != null && l < end) early = end - l;
      if (end != null && l != null && l > end + (Number(sh.overtime_after_min) || 0)) overtime = l - end;
      status = l == null ? 'missing_out' : late ? 'late' : 'present';
    } else {
      overtime = worked;
      status = 'present_off_day';
    }
  }
  return { status, first_in: first, last_out: last, punches: times.length, late_min: late, early_min: early,
    worked_min: worked, worked: hm(worked), overtime_min: overtime, shift: sh.name, note: holiday || (leave ? leave.type + ' leave' : '') };
}

async function daily(db, date) {
  date = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : today();
  const ctxT = await context(db);
  const logs = await db.list('attendance_logs', { punch_date: date }, '"punch_time"');
  const by = {};
  for (const p of logs) if (p.employee_id) (by[p.employee_id] = by[p.employee_id] || []).push(p);
  const rows = ctxT.employees.map(e => ({ employee_id: e.id, code: e.code, name: e.name, department: ctxT.depts[e.department_id] || '',
    photo: e.photo ? '1' : '', ...evaluate(ctxT, e, date, by[e.id] || []) }));
  const count = (s) => rows.filter(r => r.status === s).length;
  return { date, rows, summary: {
    employees: rows.length, present: rows.filter(r => ['present', 'late', 'missing_out', 'present_off_day'].includes(r.status)).length,
    late: count('late'), absent: count('absent'), leave: count('leave'), missing_out: count('missing_out'),
  }, unknown_punches: logs.filter(p => !p.employee_id).length };
}

async function monthly(db, month) {
  month = /^\d{4}-\d{2}$/.test(month || '') ? month : today().slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const days = new Date(y, m, 0).getDate();
  const ctxT = await context(db);
  const from = month + '-01', to = month + '-' + pad(days);
  const logs = (await db.query('SELECT * FROM ' + db.table('attendance_logs') + ' WHERE "punch_date" >= ? AND "punch_date" <= ?', [from, to]));
  const by = {};
  for (const p of logs) {
    const pd = p.punch_date instanceof Date ? localDate(p.punch_date) : String(p.punch_date).slice(0, 10);
    if (p.employee_id) ((by[String(p.employee_id)] = by[String(p.employee_id)] || {})[pd] = by[String(p.employee_id)][pd] || []).push({ punch_time: String(p.punch_time), direction: p.direction });
  }
  const CODE = { present: 'P', late: 'L', absent: 'A', leave: 'LV', holiday: 'H', weekend: 'W', missing_out: 'M', present_off_day: 'OT', upcoming: '' };
  const rows = ctxT.employees.map(e => {
    const grid = [], tot = { present: 0, late: 0, absent: 0, leave: 0, holiday: 0, weekend: 0, missing_out: 0, worked_min: 0, late_min: 0, overtime_min: 0 };
    for (let d = 1; d <= days; d++) {
      const date = month + '-' + pad(d);
      const ev = evaluate(ctxT, e, date, ((by[e.id] || {})[date]) || []);
      grid.push(CODE[ev.status] || '');
      if (['present', 'late', 'missing_out', 'present_off_day'].includes(ev.status)) tot.present++;
      if (tot[ev.status] !== undefined && ev.status !== 'present') tot[ev.status]++;
      tot.worked_min += ev.worked_min; tot.late_min += ev.late_min; tot.overtime_min += ev.overtime_min;
    }
    return { employee_id: e.id, code: e.code, name: e.name, department: ctxT.depts[e.department_id] || '', grid, ...tot,
      worked: hm(tot.worked_min), overtime: hm(tot.overtime_min) };
  });
  return { month, days, rows };
}

async function live(db) {
  const d = await daily(db, today());
  const recent = (await db.list('attendance_logs', { punch_date: today() }, '"punch_time" DESC')).slice(0, 25);
  const emps = {};
  for (const e of await db.list('employees')) emps[e.id] = e.name;
  const devices = (await db.list('attendance_devices')).map(x => ({ id: x.id, name: x.name, brand: x.brand, protocol: x.protocol,
    status: x.status, last_sync_at: x.last_sync_at, last_sync_result: x.last_sync_result }));
  return { ...d, recent: recent.map(p => ({ ...p, employee_name: emps[p.employee_id] || '' })), devices };
}

module.exports = {
  ingest, parseImport, testDevice, syncDevice, zkOptions, zkParseAttlog, parseWebhook, normTime,
  daily, monthly, live, today,
};
