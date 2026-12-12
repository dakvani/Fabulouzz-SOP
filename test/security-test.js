'use strict';
/* Security & cameras, demo data and company import / export, over HTTP.
     node test/security-test.js            (SQLite)
     node test/security-test.js pglite     (PostgreSQL; also imports the export the SQLite run left behind) */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sop-sec-'));
process.env.SOP_DATA_DIR = dir;
delete process.env.DATABASE_URL;
const PG = process.argv[2] === 'pglite';
process.env.SOP_FFMPEG = path.join(__dirname, 'fake-ffmpeg.js');
process.env.FAKE_FF_LOG = path.join(dir, 'ffmpeg-args.log');
const CROSS = path.join(os.tmpdir(), 'sop-cross-dialect-export.json');
let handler;
const server = http.createServer((q, s) => handler(q, s));

function client(base) {
  let cookie = '';
  const req = async (method, p, body, form, raw, type) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    let payload;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    else if (raw !== undefined) { headers['content-type'] = type || 'text/plain'; payload = raw; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(base + p, { method, headers, body: payload, redirect: 'manual' });
    const sc = r.headers.get('set-cookie');
    if (sc) { const m = /sop_session=([^;]*)/.exec(sc); if (m) cookie = m[1] ? 'sop_session=' + m[1] : ''; }
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : await r.text();
    return { status: r.status, data, type: ct };
  };
  return {
    get: (p) => req('GET', p), post: (p, b) => req('POST', p, b === undefined ? {} : b), del: (p) => req('DELETE', p),
    form: (p, f) => req('POST', p, undefined, f), raw: (p, t, type) => req('POST', p, undefined, undefined, t, type),
  };
}
const ok = (r, what) => { assert.ok(r.status < 400, what + ': ' + r.status + ' ' + JSON.stringify(r.data && r.data.error || r.data).slice(0, 300)); return r.data; };
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());

server.listen(0, '127.0.0.1', async () => {
  if (PG) global.__sopTestPool = await require('./pglite-pool')();
  handler = require('../server');
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const a = client(base);
    ok(await a.form('/setup', { name: 'Admin', email: 'admin@fabulouzz.test', password: 'admin-pass-123', company: 'Fabulouzz Technologies' }), 'setup');
    const boot = ok(await a.get('/api/bootstrap'), 'bootstrap');
    assert.ok(boot.perms.includes('security'), 'owners get the security permission');
    assert.ok(boot.meta.entities.cameras && boot.meta.modules.some(m => m.id === 'security'));

    /* ---------- unit: event parsing ---------- */
    const sec = require('../lib/modules/security');

    /* ---------- unit: attendance direction and today's IN / OUT counts ---------- */
    {
      const ent = { id: 'E', name: 'Entrance', attendance_role: 'entry', dedupe_min: 3 };
      const ext = { id: 'X', name: 'Exit', attendance_role: 'exit' };
      const both = { id: 'B', name: 'Gate', attendance_role: 'both' };
      const lobby = { id: 'L', name: 'Lobby', attendance_role: 'none' };
      const pd = sec.passDirection;
      assert.strictEqual(pd(ent, { category: 'face_id', employee_id: 'e1' }), 'in');
      assert.strictEqual(pd(ext, { category: 'access', employee_id: 'e1' }), 'out');
      assert.strictEqual(pd(both, { category: 'face_id', employee_id: 'e1', direction: 'out' }), 'out');
      assert.strictEqual(pd(both, { category: 'face_id', employee_id: 'e1', direction: 'none' }), null, 'two-way gate needs the device direction');
      assert.strictEqual(pd(lobby, { category: 'face_id', employee_id: 'e1' }), null, 'not an attendance camera');
      assert.strictEqual(pd(ent, { category: 'motion', employee_id: 'e1' }), null, 'motion is not a passage');
      assert.strictEqual(pd(ent, { category: 'face' }), null, 'a face with no ID is not a passage');
      assert.strictEqual(pd(ent, { category: 'access', code: 'RemoteOpenDoor', person_id: 'SOP' }), null, 'a door command is not a passage');
      const day = '2026-12-12 ';
      const ev = (id, cam, t, extra) => Object.assign({ id, camera_id: cam, event_time: day + t, category: 'face_id', severity: 'info' }, extra);
      const evs = [
        ev(1, 'E', '08:00:00', { employee_id: 'e1', person_name: 'Ali' }),
        ev(2, 'E', '08:01:00', { employee_id: 'e1', person_name: 'Ali' }),           // same passage reported twice: counted once
        ev(3, 'E', '08:05:00', { employee_id: 'e2', person_name: 'Sara' }),
        ev(4, 'E', '08:06:00', { person_id: '9', person_name: '' }),                   // unknown person with a device ID
        ev(5, 'X', '17:00:00', { employee_id: 'e1', person_name: 'Ali', category: 'access' }),
        ev(6, 'L', '09:00:00', { category: 'intrusion', severity: 'warning' }),
        ev(7, 'L', '09:01:00', { category: 'intrusion', severity: 'warning' }),
      ];
      const cams = [ent, ext, lobby];
      const fl = sec.flowOf(cams, cams, evs);
      assert.strictEqual(fl.cameras.E.in, 3, 'Ali once, Sara, the unknown person');
      assert.strictEqual(fl.cameras.E.strangers, 1);
      assert.strictEqual(fl.cameras.E.people, 2);
      assert.strictEqual(fl.cameras.X.out, 1);
      assert.deepStrictEqual([fl.total.in, fl.total.out], [3, 1]);
      assert.strictEqual(fl.total.inside, 2, 'Ali left; Sara and the unknown person are inside');
      assert.ok(!fl.total.inside_names.some(x => x.name === 'Ali'));
      assert.strictEqual(fl.cameras.E.passes[0].t, '08:06:00', 'newest passage first');
      assert.strictEqual(fl.cameras.L.ai.intrusion, 2, 'AI counts per category');
      assert.strictEqual(fl.cameras.L.in + fl.cameras.L.out, 0, 'a camera without attendance counts nobody');
      /* the same person again after the dedupe window is a new passage */
      const later = sec.flowOf(cams, cams, [...evs, ev(8, 'E', '08:10:00', { employee_id: 'e1', person_name: 'Ali' })]);
      assert.strictEqual(later.cameras.E.in, 4);
    }
    const chunk = '--myboundary\r\nContent-Type: text/plain\r\nContent-Length: 40\r\n\r\nCode=VideoMotion;action=Start;index=0\r\n\r\n' +
      '--myboundary\r\nContent-Type: text/plain\r\n\r\nCode=FaceRecognition;action=Pulse;index=0;data={\n "Candidates":[{"Person":{"ID":"7001","Name":"Test"},"Similarity":91}],\n "Face":{"Age":33,"Sex":"Man"}\n}\r\n' +
      '--myboundary\r\nContent-Type: text/plain\r\n\r\nCode=CrossLineDetection;action=Start;index=0;data={"Direction":"Left';
    const [evs, rest] = sec.parseDahuaChunk(chunk);
    assert.strictEqual(evs.length, 2, 'two complete events');
    assert.strictEqual(evs[1].person_id, '7001'); assert.strictEqual(Number(evs[1].confidence), 91);
    assert.ok(/Age: 33/.test(evs[1].attributes));
    assert.ok(rest.startsWith('Code=CrossLineDetection'), 'incomplete JSON kept for the next chunk');
    const [evs2] = sec.parseDahuaChunk(rest + 'ToRight","Object":{"ObjectType":"Human"}}\r\n');
    assert.strictEqual(evs2[0].direction, 'in');
    assert.strictEqual(sec.classify('CrossRegionDetection'), 'intrusion');
    assert.strictEqual(sec.classify('WanderDetection'), 'behavior');
    assert.strictEqual(sec.classify('NumberStat'), 'occupancy');
    assert.strictEqual(sec.classify('SmartMotionHuman'), 'human');
    assert.strictEqual(sec.classify('LeftDetection'), 'activity');
    assert.strictEqual(sec.classify('FaceDetection'), 'face');
    assert.strictEqual(sec.classify('VideoMotion'), 'motion');
    const hik = sec.parseWebhook('<EventNotificationAlert><eventType>AccessControllerEvent</eventType><dateTime>2026-12-12T08:00:00+03:00</dateTime><employeeNoString>7001</employeeNoString><attendanceStatus>checkIn</attendanceStatus></EventNotificationAlert>');
    assert.strictEqual(hik[0].person_id, '7001'); assert.strictEqual(hik[0].direction, 'in');

    /* ---------- cameras ---------- */
    let r = await a.post('/api/e/cameras', { name: 'Gate', protocol: 'dahua_http' });
    assert.strictEqual(r.status, 400, 'a Dahua camera needs an IP');
    const shift = ok(await a.get('/api/e/shifts'), 'shifts')[0];
    const emp = ok(await a.post('/api/e/employees', { code: 'E7', name: 'Camera Person', device_user_id: '7001', shift_id: shift.id }), 'employee');
    const gate = ok(await a.post('/api/e/cameras', { name: 'Main entrance', kind: 'face_terminal', protocol: 'demo', attendance_role: 'entry', attendance_from: '00:00', attendance_to: '23:59', dedupe_min: 3, password: 'pw' }), 'camera');
    assert.strictEqual(gate.has_door, '1', 'face terminals control a door');
    assert.strictEqual(gate.password, '••••', 'camera password never returned');
    assert.ok(/^fabulouzz-technologies\.[a-f0-9]{24}$/.test(gate.push_token));
    const lobby = ok(await a.post('/api/e/cameras', { name: 'Lobby', kind: 'demo', zone: 'Reception', occupancy_limit: 5, ai_motion: false }), 'demo camera');
    assert.strictEqual(lobby.protocol, 'demo');
    ok(await a.post('/api/e/cameras/' + gate.id + '/do/test', {}), 'test demo camera');
    const snap = await a.get('/cam/' + gate.id + '/snapshot');
    assert.strictEqual(snap.status, 200); assert.ok(snap.type.startsWith('image/svg') && snap.data.includes('<svg'), 'demo picture');

    /* automation: open the door for recognised staff */
    ok(await a.post('/api/e/automation_rules', { name: 'Open for staff', trigger: 'face_id', camera_id: gate.id, known_person: 'employee', action: 'open_door', cooldown_sec: 0 }), 'rule');
    ok(await a.post('/api/e/automation_rules', { name: 'Crowded lobby', trigger: 'occupancy', min_count: 6, action: 'alert', cooldown_sec: 0 }), 'rule 2');

    /* a face recognised at the entrance = IN punch + door opened */
    let sim = ok(await a.post('/api/e/cameras/' + gate.id + '/do/simulate', { category: 'face_id' }), 'simulate face id');
    assert.ok(/IN recorded/.test(sim.event.attendance), 'attendance from face: ' + sim.event.attendance);
    assert.ok(/Open for staff: Door 1 on Main entrance opened/.test(sim.event.automations), 'door rule ran: ' + sim.event.automations);
    const logs = ok(await a.get('/api/e/attendance_logs?f_employee_id=' + emp.id), 'punches');
    assert.strictEqual(logs.length, 1); assert.strictEqual(logs[0].direction, 'in'); assert.strictEqual(logs[0].method, 'face');
    sim = ok(await a.post('/api/e/cameras/' + gate.id + '/do/simulate', { category: 'face_id' }), 'again');
    assert.ok(/Repeat within 3 min/.test(sim.event.attendance), 'repeat not counted');
    /* a family switched off on the camera is ignored */
    sim = ok(await a.post('/api/e/cameras/' + lobby.id + '/do/simulate', { category: 'motion' }), 'motion off');
    assert.strictEqual(sim.event, null);
    /* door buttons */
    ok(await a.post('/api/e/cameras/' + gate.id + '/do/door_close', {}), 'close door');
    assert.strictEqual((await a.post('/api/e/cameras/' + lobby.id + '/do/door_open', {})).status, 400, 'no door on the lobby camera');

    /* events pushed by an NVR / middleware */
    const hook = '/hook/camera/' + gate.push_token;
    r = ok(await a.raw(hook, JSON.stringify({ events: [{ code: 'ManNumDetection', count: 9 }, { Code: 'CrossRegionDetection', action: 'Start', data: {} }] }), 'application/json'), 'camera webhook');
    assert.strictEqual(r.stored, 2);
    r = ok(await a.raw('/hook/camera/' + lobby.push_token, JSON.stringify({ code: 'NumberStat', count: 8 }), 'application/json'), 'occupancy push');
    assert.ok(/Crowded lobby: alert raised/.test(r.events[0].automations));
    assert.strictEqual((await a.raw('/hook/camera/fabulouzz-technologies.000000000000000000000000', '{}', 'application/json')).status, 404);
    /* config on a demo device */
    const cfg = ok(await a.get('/api/sec/config/' + gate.id + '?name=MotionDetect'), 'config');
    assert.ok(cfg.values['table.MotionDetect[0].Enable']);
    ok(await a.post('/api/sec/config/' + gate.id, { name: 'MotionDetect', values: { 'table.MotionDetect[0].Level': '5' } }), 'save config');

    /* reports */
    const live = ok(await a.get('/api/r/sec-live'), 'live');
    assert.strictEqual(live.cameras.length, 2); assert.ok(live.events.length >= 5); assert.ok(live.alerts >= 1);
    assert.ok(!('password' in live.cameras[0]), 'no secrets in live view');
    const an = ok(await a.get('/api/r/sec-analytics?days=7'), 'analytics');
    assert.ok(an.totals.face_id >= 2 && an.totals.occupancy >= 2 && an.totals.intrusion >= 1);
    assert.strictEqual(an.auto_attendance_today, 1);
    assert.ok(an.zones.some(z => z.zone === 'Reception' && z.people === 8));
    const dash = ok(await a.get('/api/r/dashboard'), 'dashboard');
    assert.ok(dash.security && dash.security.cameras.length === 2);
    const ev = live.events.find(e => e.severity !== 'info');
    ok(await a.post('/api/e/camera_events/' + ev.id + '/do/ack', {}), 'acknowledge');

    /* ---------- smart rules: drawn on the picture, sent to the camera, linkage in SOP ---------- */
    {
      const bad = await a.post('/api/e/camera_rules', { name: 'Half line', camera_id: lobby.id, type: 'tripwire', geometry: JSON.stringify({ line: [[0.1, 0.5]] }) });
      assert.strictEqual(bad.status, 400, 'a tripwire needs two points');
      const area = await a.post('/api/e/camera_rules', { name: 'Two points', camera_id: lobby.id, type: 'intrusion', geometry: JSON.stringify({ region: [[0.1, 0.1], [0.2, 0.2]] }) });
      assert.strictEqual(area.status, 400, 'an area needs three points');
      const tw = ok(await a.post('/api/e/camera_rules', { name: 'Fence line', camera_id: lobby.id, type: 'tripwire', direction: 'a_to_b',
        geometry: JSON.stringify({ line: [[0.1, 0.7], [0.9, 0.7]] }), sop_alert: true, sop_ring: true, link_alarm_out: 1, cooldown_sec: 0 }), 'tripwire rule');
      const dup = await a.post('/api/e/camera_rules', { name: 'fence line', camera_id: lobby.id, type: 'motion' });
      assert.strictEqual(dup.status, 400, 'rule names are unique per camera (events are matched by name)');
      const pushed = ok(await a.post('/api/e/camera_rules/' + tw.id + '/do/push', {}), 'send rule to demo camera');
      assert.ok(/demo device/.test(pushed.message), pushed.message);
      ok(await a.post('/api/e/camera_rules', { name: 'Motion zone', camera_id: lobby.id, type: 'motion', geometry: JSON.stringify({ region: [[0, 0], [0.5, 0], [0.5, 0.5]] }) }), 'motion rule');
      /* the Dahua values a rule turns into */
      const zone = { name: 'Store', type: 'intrusion', active: true, direction: 'enter', objects: 'any', sensitivity: 7, min_duration: 3,
        geometry: JSON.stringify({ region: [[0, 0], [1, 0], [1, 1]] }), link_record: true, link_beep: true, link_alarm_out: 2, link_alarm_sec: 30, days: 'Mon,Tue', from_time: '18:00', to_time: '06:00' };
      await assert.rejects(sec.pushRule({ get: async () => ({ id: 'c', name: 'Cam', protocol: 'webhook', channel: 1 }), update: async () => {} }, { ...zone, camera_id: 'c' }), /only pushes events/);
      const fired = ok(await a.post('/api/e/camera_rules/' + tw.id + '/do/test', {}), 'test the rule');
      assert.ok(fired.event, 'test produced an event');
      assert.strictEqual(fired.event.severity, 'critical', 'SOP alert linkage raised it: ' + fired.event.automations);
      assert.ok(/Fence line: SOP screens ringing/.test(fired.event.automations), 'ring linkage: ' + fired.event.automations);
      const calls = ok(await a.get('/api/r/sec-calls'), 'calls poll');
      assert.ok(calls.alarms.some(x => /Lobby/.test(x.title)), 'alarm pop-up waiting for the screens');
      const after = ok(await a.get('/api/e/camera_rules/' + tw.id), 'rule after').row;
      assert.strictEqual(Number(after.fired_count), 1);
      /* a device event that names the rule runs the same linkage */
      r = ok(await a.raw('/hook/camera/' + lobby.push_token, JSON.stringify({ code: 'CrossLineDetection', rule: 'Fence line', cross: 'b_to_a' }), 'application/json'), 'rule event from device');
      assert.ok(/Fence line/.test(r.events[0].automations || ''), 'matched by rule name: ' + r.events[0].automations);
      /* read the rules a (demo) camera already has */
      const cam3 = ok(await a.post('/api/e/cameras', { name: 'Yard', kind: 'demo' }), 'yard camera');
      const rd = ok(await a.post('/api/e/cameras/' + cam3.id + '/do/read_rules', {}), 'read rules');
      assert.ok(/3 rule/.test(rd.message), rd.message);
      assert.strictEqual(ok(await a.get('/api/e/camera_rules?f_camera_id=' + cam3.id), 'yard rules').length, 3);
      /* automation filters: by rule name and by direction */
      ok(await a.post('/api/e/automation_rules', { name: 'Fence relay', trigger: 'intrusion', rule_contains: 'fence', direction_is: 'any', action: 'alarm_out', alarm_channel: 2, alarm_sec: 5, cooldown_sec: 0 }), 'relay automation');
      const f2 = ok(await a.post('/api/e/camera_rules/' + tw.id + '/do/test', {}), 'test again');
      assert.ok(/Fence relay: alarm output 2 on for 5 s/.test(f2.event.automations), f2.event.automations);
    }

    /* ---------- attendance direction, programmable ---------- */
    {
      const g2 = ok(await a.post('/api/e/cameras', { name: 'Side gate', kind: 'face_terminal', protocol: 'demo', attendance_role: 'both', direction_source: 'line', line_in_dir: 'b_to_a',
        dedupe_min: 0, side_a_label: 'Street', side_b_label: 'Yard' }), 'two-way gate');
      ok(await a.post('/api/e/camera_rules', { name: 'Gate line', camera_id: g2.id, type: 'tripwire', attendance_line: true, sop_alert: false, geometry: JSON.stringify({ line: [[0.2, 0.6], [0.8, 0.6]] }) }), 'attendance line');
      const s = ok(await a.post('/api/e/cameras/' + g2.id + '/do/simulate', { category: 'face_id' }), 'cross then face');
      const evs = ok(await a.get('/api/e/camera_events?f_camera_id=' + g2.id), 'gate events');
      const crossEv = evs.find(x => x.code === 'CrossLineDetection');
      assert.ok(crossEv && ['in', 'out'].includes(crossEv.direction), 'crossing got a direction');
      assert.strictEqual(crossEv.severity, 'info', 'the attendance line is not an intrusion alarm');
      assert.strictEqual(s.event.direction, crossEv.direction, 'the face takes the direction of the line crossing');
      /* earlier steps already punched this person in the same minute, so the punch itself may be a duplicate */
      assert.ok(new RegExp(crossEv.direction.toUpperCase() + '|Already recorded').test(s.event.attendance), 'punched ' + crossEv.direction + ': ' + s.event.attendance);
      const live2 = ok(await a.get('/api/r/sec-live'), 'live with gate');
      const pc = live2.cameras.find(c => c.id === g2.id);
      assert.deepStrictEqual([pc.side_a, pc.side_b, pc.direction_source], ['Street', 'Yard', 'line']);
      /* the other modes, straight on the resolver */
      const fakeDb = (logs) => ({ list: async () => logs });
      const R = (cam, ev, emp, t, logs) => sec.resolveDirection(fakeDb(logs || []), { attendance_role: 'both', ...cam }, ev, emp, t || '2026-12-12 08:00:00');
      assert.strictEqual(await R({ direction_source: 'time', switch_time: '12:00' }, {}, null, '2026-12-12 08:00:00'), 'in');
      assert.strictEqual(await R({ direction_source: 'time', switch_time: '12:00' }, {}, null, '2026-12-12 13:00:00'), 'out');
      assert.strictEqual(await R({ direction_source: 'alternate' }, {}, { id: 'e' }, null, []), 'in', 'first pass of the day is IN');
      assert.strictEqual(await R({ direction_source: 'alternate' }, {}, { id: 'e' }, null, [{ direction: 'in' }]), 'out');
      assert.strictEqual(await R({ direction_source: 'device', swap_direction: '1' }, { direction: 'in' }), 'out', 'reader mounted the other way');
      assert.strictEqual(await R({ direction_source: 'device' }, { direction: 'in' }), 'in');
      assert.strictEqual(await R({ attendance_role: 'entry' }, {}), 'in');
    }

    /* ---------- intercom: SIP register result and door-station calls ---------- */
    {
      const reg = sec.parseDahuaChunk('--b\r\nContent-Type: text/plain\r\n\r\nCode=SIPRegisterResult;action=Pulse;index=0;data={"Success":false,"Code":401}\r\n')[0][0];
      assert.strictEqual(reg.category, 'call'); assert.strictEqual(reg.sip_ok, false);
      assert.strictEqual(sec.classify('Invite'), 'call'); assert.strictEqual(sec.classify('CallNoAnswered'), 'call');
      const s1 = ok(await a.post('/api/e/cameras/' + gate.id + '/do/simulate', { category: 'sip' }), 'sip register result');
      const gr = ok(await a.get('/api/e/cameras/' + gate.id), 'gate').row;
      assert.ok(['registered', 'failed'].includes(gr.sip_status), 'SIP status kept on the terminal');
      assert.ok(s1.event && s1.event.category === 'call', 'first result is logged');
      /* the same result again is not a new event (terminals repeat it every few minutes) */
      const hookReg = (okv) => a.raw('/hook/camera/' + gate.push_token, JSON.stringify({ Code: 'SIPRegisterResult', action: 'Pulse', data: { Success: okv } }), 'application/json');
      await hookReg(true);
      const before = ok(await a.get('/api/e/camera_events?f_camera_id=' + gate.id), 'gate events').length;
      r = ok(await hookReg(true), 'repeat');
      assert.strictEqual(ok(await a.get('/api/e/camera_events?f_camera_id=' + gate.id), 'gate events').length, before, 'repeat not stored');

      /* the demo terminal calls SOP: ring, answer, open the door, hang up */
      ok(await a.post('/api/e/cameras/' + gate.id + '/do/simulate', { category: 'call' }), 'terminal calls');
      let p = ok(await a.get('/api/r/sec-calls'), 'poll');
      const call = p.calls.find(c => c.camera_id === gate.id && c.state === 'ringing');
      assert.ok(call, 'call ringing');
      const evCall = ok(await a.get('/api/e/camera_events?f_camera_id=' + gate.id), 'events').find(x => x.code === 'Invite');
      assert.ok(evCall, 'the call is in the event monitor too');
      const ans = ok(await a.post('/api/sec/call/' + call.id, { op: 'answer' }), 'answer');
      assert.strictEqual(ans.state, 'active');
      assert.strictEqual((await a.post('/api/sec/call/' + call.id, { op: 'answer' })).status, 409, 'cannot answer twice');
      const dr = ok(await a.post('/api/sec/call/' + call.id, { op: 'door' }), 'open door from the call');
      assert.ok(/opened/i.test(dr.message), dr.message);
      ok(await a.post('/api/sec/call/' + call.id, { op: 'hangup' }), 'hang up');
      p = ok(await a.get('/api/r/sec-calls'), 'poll');
      assert.strictEqual(p.calls.find(c => c.id === call.id).state, 'ended');
      const logRow = ok(await a.get('/api/e/intercom_calls/' + call.id), 'call log').row;
      assert.strictEqual(logRow.status, 'ended'); assert.strictEqual(logRow.door_opened, '1');
      /* SOP calls the terminal (demo talk) */
      const out = ok(await a.post('/api/e/cameras/' + gate.id + '/do/call', {}), 'call the terminal');
      assert.strictEqual(out.call.direction, 'outgoing'); assert.strictEqual(out.call.state, 'active');
      ok(await a.post('/api/sec/call/' + out.call.id, { op: 'hangup' }), 'end');
      /* a SIP account with a bad server name is refused */
      assert.strictEqual((await a.post('/api/e/sip_accounts', { name: 'X', extension: '9901', server: 'sip:bad host' })).status, 400);
    }

    /* ---------- live video ---------- */
    const st = require('../lib/modules/streams');
    assert.strictEqual(st.subOf('rtsp://h:554/cam/realmonitor?channel=1&subtype=0'), 'rtsp://h:554/cam/realmonitor?channel=1&subtype=1');
    assert.strictEqual(st.subOf('rtsp://h:554/Streaming/Channels/101'), 'rtsp://h:554/Streaming/Channels/102');
    assert.strictEqual(st.rtspFor({ stream_url: 'rtsp://10.0.0.5:554/cam/realmonitor?channel=1&subtype=0', username: 'admin', password: 'p@ss:1' }, 'sub'),
      'rtsp://admin:p%40ss%3A1@10.0.0.5:554/cam/realmonitor?channel=1&subtype=1', 'credentials added on the server, sub stream derived');
    assert.throws(() => st.rtspFor({ stream_url: 'file:///etc/passwd' }, 'main'), /rtsp/);
    const hvcInit = Buffer.concat([Buffer.from('....hvc1'), Buffer.alloc(30), Buffer.from('hvcC'), Buffer.from([1, 0x01, 0x60, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 0x5d])]);
    assert.strictEqual(st.codecOf(hvcInit).codec, 'hvc1.1.6.L93.90', 'H.265 codec string');
    assert.strictEqual(st.ffmpeg().version, '9.9-test');

    /* a fake Dahua camera: MJPEG stream and encoding settings, behind basic auth */
    const jpeg = (n) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(300, n), Buffer.from([0xff, 0xd9])]);
    const camLog = [];
    const fakeCam = http.createServer((q, s) => {
      camLog.push(q.url);
      if (q.headers.authorization !== 'Basic ' + Buffer.from('admin:cam-pw').toString('base64')) { s.writeHead(401, { 'www-authenticate': 'Basic realm="cam"' }); return s.end(); }
      if (q.url.startsWith('/cgi-bin/mjpg/video.cgi')) {
        s.writeHead(200, { 'content-type': 'multipart/x-mixed-replace; boundary=myboundary' });
        let n = 0;
        const t = setInterval(() => { n++; const f = jpeg(n); s.write('--myboundary\r\nContent-Type: image/jpeg\r\nContent-Length: ' + f.length + '\r\n\r\n'); s.write(f); s.write('\r\n'); }, 50);
        q.on('close', () => clearInterval(t));
        return;
      }
      if (q.url.includes('action=getConfig&name=Encode')) {
        return s.end(['MainFormat[0].Video.Compression=H.265', 'MainFormat[0].Video.Width=2688', 'MainFormat[0].Video.Height=1520', 'MainFormat[0].Video.FPS=25',
          'MainFormat[0].Video.BitRate=6144', 'MainFormat[0].Video.BitRateControl=VBR', 'MainFormat[0].Video.GOP=100', 'MainFormat[0].Video.Profile=Main',
          'ExtraFormat[0].Video.Compression=H.264', 'ExtraFormat[0].Video.Width=704', 'ExtraFormat[0].Video.Height=576', 'ExtraFormat[0].Video.FPS=15',
          'ExtraFormat[0].Video.BitRate=512', 'ExtraFormat[0].Video.GOP=30'].map(l => 'table.Encode[0].' + l).join('\r\n'));
      }
      if (q.url.includes('action=setConfig')) return s.end('OK');
      s.writeHead(404); s.end();
    });
    await new Promise(r => fakeCam.listen(0, '127.0.0.1', r));
    const ipcam = ok(await a.post('/api/e/cameras', { name: 'Yard', kind: 'ip_camera', protocol: 'dahua_http', ip_address: '127.0.0.1', port: fakeCam.address().port,
      username: 'admin', password: 'cam-pw', listen_events: false }), 'ip camera');
    assert.ok(/^rtsp:\/\/127\.0\.0\.1:554\/cam\/realmonitor\?channel=1&subtype=0$/.test(ipcam.stream_url), 'RTSP address filled in without the password: ' + ipcam.stream_url);
    const info = ok(await a.get('/api/sec/stream/' + ipcam.id), 'stream info');
    assert.strictEqual(info.plan.mode, 'video'); assert.strictEqual(info.plan.fallback, 'mjpeg');
    assert.strictEqual(info.encoding.main.codec, 'H.265'); assert.strictEqual(info.encoding.main.width, 2688); assert.strictEqual(info.encoding.main.gop, 100);
    assert.strictEqual(info.encoding.sub.codec, 'H.264');
    ok(await a.post('/api/sec/stream/' + ipcam.id, { preset: 'video' }), 'tune for video');
    const setUrl = decodeURIComponent(camLog.find(u => u.includes('setConfig')));
    assert.ok(setUrl.includes('Encode[0].MainFormat[0].Video.Compression=H.264') && setUrl.includes('Encode[0].MainFormat[0].Video.GOP=25') && setUrl.includes('ExtraFormat[0].Video.GOP=15'), setUrl);
    assert.ok(!JSON.stringify(info).includes('cam-pw'), 'password never sent to the browser');

    /* read a streaming response until enough bytes have arrived */
    const cookieOf = async () => { const r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'email=admin%40fabulouzz.test&password=admin-pass-123' }); return /sop_session=[^;]+/.exec(r.headers.get('set-cookie'))[0]; };
    const ck = await cookieOf();
    const grab = async (p, want) => {
      const ctl = new AbortController();
      const r = await fetch(base + p, { headers: { cookie: ck }, signal: ctl.signal });
      const chunks = []; let n = 0;
      if (r.ok) { const rd = r.body.getReader(); while (n < want) { const c = await rd.read(); if (c.done) break; chunks.push(Buffer.from(c.value)); n += c.value.length; } }
      else chunks.push(Buffer.from(await r.text()));
      ctl.abort();
      return { status: r.status, headers: r.headers, body: Buffer.concat(chunks) };
    };
    /* MJPEG relay */
    let g = await grab('/cam/' + ipcam.id + '/live.mjpg?q=sub', 1200);
    assert.strictEqual(g.status, 200, String(g.body));
    assert.ok(/multipart\/x-mixed-replace; boundary=sopframe/.test(g.headers.get('content-type')), JSON.stringify([...g.headers]));
    const parts = g.body.toString('latin1').split('--sopframe').filter(x => x.includes('image/jpeg'));
    assert.ok(parts.length >= 2, 'frames relayed: ' + parts.length);
    assert.ok(camLog.some(u => u === '/cgi-bin/mjpg/video.cgi?channel=1&subtype=1'), 'sub stream asked from the camera');
    const still = await a.get('/cam/' + ipcam.id + '/snapshot');
    assert.strictEqual(still.status, 200, 'still picture from the running MJPEG relay');

    /* full-motion video via FFmpeg (fragmented MP4) */
    const v1p = grab('/cam/' + ipcam.id + '/live.mp4?q=sub', 6000);
    const v2p = new Promise(r => setTimeout(r, 400)).then(() => grab('/cam/' + ipcam.id + '/live.mp4?q=sub', 3000));
    const [v1, v2] = await Promise.all([v1p, v2p]);
    assert.strictEqual(v1.status, 200, String(v1.body));
    assert.strictEqual(v1.headers.get('content-type'), 'video/mp4');
    assert.strictEqual(v1.headers.get('x-codec'), 'avc1.64001f');
    assert.strictEqual(v1.headers.get('x-video-size'), '1280x720');
    const boxes = (b) => { const out = []; let o = 0; while (o + 8 <= b.length) { const sz = b.readUInt32BE(o); out.push(b.toString('latin1', o + 4, o + 8)); if (!sz) break; o += sz; } return out; };
    const b1 = boxes(v1.body), b2 = boxes(v2.body);
    assert.deepStrictEqual(b1.slice(0, 4), ['ftyp', 'moov', 'moof', 'mdat'], 'init then fragments: ' + b1.slice(0, 6));
    assert.deepStrictEqual(b2.slice(0, 3), ['ftyp', 'moov', 'moof'], 'a late viewer gets the init segment too');
    const firstMoof = v2.body.indexOf('moof') - 4;
    assert.ok(st.isKeyFragment(v2.body.subarray(firstMoof, firstMoof + 200)), 'a late viewer starts on a key frame');
    const ffRuns = fs.readFileSync(process.env.FAKE_FF_LOG, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.strictEqual(ffRuns.length, 1, 'one FFmpeg for both viewers');
    const ffArgs = ffRuns[0];
    assert.ok(ffArgs.includes('rtsp://admin:cam-pw@127.0.0.1:554/cam/realmonitor?channel=1&subtype=1'), 'RTSP with credentials: ' + ffArgs.join(' '));
    assert.deepStrictEqual(ffArgs.slice(ffArgs.indexOf('-c:v'), ffArgs.indexOf('-c:v') + 2), ['-c:v', 'copy'], 'no re-encoding');
    assert.strictEqual((await grab('/cam/' + ipcam.id + '/live.mp4', 10)).status, 200, 'main stream too');
    fakeCam.close();

    /* ---------- permissions: a sales user sees no cameras, cannot switch companies ---------- */
    ok(await a.post('/api/team', { email: 'sales@fabulouzz.test', name: 'Sara', role: 'sales', password: 'sales-pass-123' }), 'team');
    const s = client(base);
    ok(await s.form('/login', { email: 'sales@fabulouzz.test', password: 'sales-pass-123' }), 'sales sign-in');
    ok(await s.post('/api/account/password', { current: 'sales-pass-123', next: 'sales-pass-456' }), 'change pw');
    assert.strictEqual((await s.get('/api/e/cameras')).status, 403);
    assert.strictEqual((await s.get('/cam/' + gate.id + '/snapshot')).status, 403);
    assert.strictEqual((await s.get('/cam/' + gate.id + '/live.mp4')).status, 403);
    assert.strictEqual((await s.get('/cam/' + gate.id + '/live.mjpg')).status, 403);
    assert.strictEqual((await s.get('/api/data/export')).status, 403);
    assert.strictEqual((await s.post('/api/demo/load', {})).status, 403);

    /* ---------- demo data: load and remove ---------- */
    const before = ok(await a.get('/api/data/tables'), 'tables').tables;
    const countOf = (list, t) => list.find(x => x.table === t).rows;
    const dl = ok(await a.post('/api/demo/load', {}), 'demo load');
    assert.ok(dl.records > 200, 'demo records: ' + dl.records);
    assert.strictEqual((await a.post('/api/demo/load', {})).status, 409, 'not twice');
    const mid = ok(await a.get('/api/data/tables'), 'tables').tables;
    for (const t of ['customers', 'leads', 'docs', 'projects', 'work_orders', 'purchase_orders', 'supplier_bills', 'expenses', 'employees', 'attendance_logs', 'cameras', 'camera_events', 'automation_rules', 'journal_entries']) {
      assert.ok(countOf(mid, t) > countOf(before, t), 'demo adds ' + t);
    }
    const tb = ok(await a.get('/api/r/tb'), 'trial balance');
    assert.ok(Math.abs(tb.total_debit - tb.total_credit) < 0.01, 'books still balance');
    const dst = ok(await a.get('/api/demo'), 'demo status');
    assert.ok(dst.loaded && dst.counts.cameras === 4);

    /* ---------- export -> import into another company ---------- */
    const exp = await a.get('/api/data/export?secrets=1');
    assert.strictEqual(exp.status, 200);
    const file = exp.data;
    assert.strictEqual(file.format, 'sop-company-export');
    assert.ok(file.tables.cameras.columns.includes('password'));
    assert.ok(file.auth.users.some(u => u.email === 'sales@fabulouzz.test' && u.role === 'sales'));
    const check = ok(await a.post('/api/data/check', { file }), 'check');
    assert.ok(check.ok && check.same_schema);
    const bad = JSON.parse(JSON.stringify(file)); bad.tables.customers.columns.push('nickname'); bad.tables.customers.rows.forEach(x => x.push(''));
    assert.strictEqual(ok(await a.post('/api/data/check', { file: bad }), 'check bad').ok, false, 'unknown column found');
    if (!PG) fs.writeFileSync(CROSS, JSON.stringify(file));

    const co2 = ok(await a.post('/api/platform/companies', { name: 'Copy Co' }), 'second company').company;
    ok(await a.post('/api/session/company', { company_id: co2.id }), 'switch');
    assert.strictEqual((await a.post('/api/data/import', { file, confirm: 'wrong' })).status, 400, 'confirmation needed');
    const imp = ok(await a.post('/api/data/import', { file, auth: true, confirm: 'copy-co' }), 'import');
    assert.ok(imp.rows === file.rows, 'every row imported: ' + imp.rows + ' / ' + file.rows);
    assert.strictEqual(imp.auth.linked, 2);
    const after = ok(await a.get('/api/data/tables'), 'tables after import').tables;
    for (const t of Object.keys(file.tables)) assert.strictEqual(countOf(after, t), file.tables[t].rows.length + (t === 'audit_log' ? 1 : 0), 'rows in ' + t);
    const tb2 = ok(await a.get('/api/r/tb'), 'tb in copy');
    assert.ok(Math.abs(tb2.total_debit - tb.total_debit) < 0.01, 'same books after import');
    const camCopy = ok(await a.get('/api/e/cameras'), 'cameras in copy');
    assert.strictEqual(camCopy.length, 9, 'the 7 cameras plus Yard and Side gate from the smart-rule checks');

    /* one table as CSV */
    const tpl = await a.get('/api/data/table/holidays.csv?template=1');
    assert.ok(/^﻿?id,name,date,created_by,created_at,updated_at/.test(tpl.data), 'template header: ' + tpl.data.slice(0, 60));
    ok(await a.post('/api/data/table/holidays', { csv: 'name,date\r\nNational Day,2026-09-23\r\n"Founding Day, test",2026-02-22\r\n', mode: 'append' }), 'csv import');
    const hol = ok(await a.get('/api/e/holidays'), 'holidays');
    assert.ok(hol.some(h => h.name === 'Founding Day, test'));
    assert.strictEqual((await a.post('/api/data/table/holidays', { csv: 'name,day\r\nX,2026-01-01\r\n' })).status, 400, 'wrong columns refused');

    /* a SQLite export loads into PostgreSQL (and the other way round) */
    if (PG && fs.existsSync(CROSS)) {
      const sq = JSON.parse(fs.readFileSync(CROSS, 'utf8'));
      const co3 = ok(await a.post('/api/platform/companies', { name: 'From SQLite' }), 'third company').company;
      ok(await a.post('/api/session/company', { company_id: co3.id }), 'switch 3');
      const imp3 = ok(await a.post('/api/data/import', { file: sq, confirm: 'from-sqlite' }), 'cross-dialect import');
      assert.strictEqual(imp3.rows, sq.rows);
      const tb3 = ok(await a.get('/api/r/tb'), 'tb from sqlite');
      assert.ok(Math.abs(tb3.total_debit - tb.total_debit) < 0.01, 'same books in PostgreSQL');
      fs.rmSync(CROSS, { force: true });
      console.log('  SQLite export imported into PostgreSQL: ' + imp3.rows + ' rows');
      ok(await a.post('/api/session/company', { company_id: boot.company.id }), 'back');
    } else {
      ok(await a.post('/api/session/company', { company_id: boot.company.id }), 'back');
    }

    /* remove demo data: back to where we were */
    const rm = ok(await a.post('/api/demo/remove', {}), 'demo remove');
    assert.strictEqual(rm.kept, 0, 'nothing left behind');
    const end = ok(await a.get('/api/data/tables'), 'tables').tables;
    for (const t of ['customers', 'leads', 'docs', 'doc_lines', 'projects', 'project_tasks', 'work_orders', 'service_tickets', 'purchase_orders', 'po_lines', 'supplier_bills',
      'supplier_payments', 'expenses', 'employees', 'cameras', 'automation_rules', 'journal_entries', 'journal_lines', 'suppliers', 'contacts', 'activities']) {
      assert.strictEqual(countOf(end, t), countOf(before, t), 'demo removed from ' + t);
    }
    const lead = ok(await a.post('/api/e/leads', { title: 'First real lead' }), 'real lead');
    assert.ok(/\/0001$/.test(lead.number), 'numbering restarts after demo: ' + lead.number);
    assert.ok(stamp(new Date()));

    console.log('all security, demo and import/export checks passed (' + (PG ? 'postgres' : 'sqlite') + ')');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    server.close();
    if (!PG) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} }
    setTimeout(() => process.exit(process.exitCode || 0), 50);
  }
});
