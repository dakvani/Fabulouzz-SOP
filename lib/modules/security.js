'use strict';
/* Security & cameras: IP cameras, NVR channels and face terminals with access control.

   What SOP does with them:
     - live view: SOP fetches still frames from the camera (HTTP digest auth) and the
       browser refreshes them every few seconds; no plug-in needed;
     - door control: open / close the lock wired to a face terminal or access controller;
     - device settings: read and change the device's own configuration from SOP;
     - events: SOP subscribes to each camera's event stream (Dahua eventManager attach,
       Hikvision alertStream) or receives pushes on /hook/camera/<token>. Every event is
       sorted into one of the analytics families (face analytics, behaviour, intrusion,
       motion, activity, occupancy, face ID, human detection) plus door and system;
     - automatic attendance: a recognised face (or card) on a camera marked as entrance or
       exit becomes an IN or OUT punch, inside the camera's time window, without repeats;
     - automations: rules that open doors, record attendance, raise alerts, open tickets or
       call webhooks when an event matches.
   "Demo" cameras need no hardware: they draw a synthetic scene and simulate events. */
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { DbError, uid } = require('../store/repo');

const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
const nowIso = () => new Date().toISOString();
const bad = (msg, status) => { throw new DbError(msg, status || 400); };
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const on = (v) => v === '1' || v === true || v === 1;
const toMin = (hhmm) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

const CAT_LABEL = { face: 'AI face analytics', behavior: 'Human behaviour', intrusion: 'Intrusion', motion: 'Motion', activity: 'Activity',
  occupancy: 'Occupancy', face_id: 'Face ID match', human: 'Human detection', access: 'Door / access control', call: 'Intercom / SIP call', system: 'Device / system' };
const CAT_TOGGLE = { face: 'ai_face', behavior: 'ai_behavior', intrusion: 'ai_intrusion', motion: 'ai_motion', activity: 'ai_activity',
  occupancy: 'ai_occupancy', face_id: 'ai_faceid', human: 'ai_human' };

const isDemo = (cam) => cam.protocol === 'demo' || cam.kind === 'demo';
const isHik = (cam) => cam.protocol === 'hik_isapi';

/* ---------------- HTTP with digest / basic auth ---------------- */
function send(dev, method, pathQ, opts = {}) {
  const lib = on(dev.use_https) ? https : http;
  return new Promise((resolve, reject) => {
    const headers = Object.assign({}, opts.headers || {});
    if (opts.auth) headers.authorization = opts.auth;
    if (opts.body != null) headers['content-length'] = Buffer.byteLength(opts.body);
    const req = lib.request({
      host: dev.ip_address, port: Number(dev.port) || (on(dev.use_https) ? 443 : 80), path: pathQ, method, headers,
      timeout: opts.timeout || 10000, rejectUnauthorized: false,
    }, (res) => {
      if (opts.stream && res.statusCode >= 200 && res.statusCode < 300) return resolve({ status: res.statusCode, headers: res.headers, res, req });
      const chunks = []; let size = 0;
      res.on('data', c => { size += c.length; if (size > 1.2e7) req.destroy(new Error('Response too large')); else chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('The device did not answer in time')));
    req.on('error', reject);
    if (opts.body != null) req.write(opts.body);
    req.end();
  });
}
function authHeader(dev, method, pathQ, challenge) {
  const user = dev.username || 'admin', pass = dev.password || '';
  const h = String(challenge || '');
  if (!/^Digest/i.test(h)) return 'Basic ' + Buffer.from(user + ':' + pass).toString('base64');
  const get = (k) => { const m = new RegExp(k + '="?([^",]+)"?', 'i').exec(h); return m ? m[1] : ''; };
  const realm = get('realm'), nonce = get('nonce'), opaque = get('opaque'), qop = /auth/.test(get('qop')) ? 'auth' : '';
  const nc = '00000001', cnonce = crypto.randomBytes(8).toString('hex');
  const ha1 = md5(user + ':' + realm + ':' + pass), ha2 = md5(method + ':' + pathQ);
  const resp = qop ? md5([ha1, nonce, nc, cnonce, qop, ha2].join(':')) : md5([ha1, nonce, ha2].join(':'));
  return 'Digest username="' + user + '", realm="' + realm + '", nonce="' + nonce + '", uri="' + pathQ + '", ' +
    (qop ? 'qop=' + qop + ', nc=' + nc + ', cnonce="' + cnonce + '", ' : '') + 'response="' + resp + '"' + (opaque ? ', opaque="' + opaque + '"' : '');
}
async function call(dev, method, pathQ, opts = {}) {
  if (!dev.ip_address) bad('Enter the camera\'s IP address first.');
  let r = await send(dev, method, pathQ, opts);
  if (r.status === 401) r = await send(dev, method, pathQ, { ...opts, auth: authHeader(dev, method, pathQ, r.headers['www-authenticate']) });
  if (r.status === 401) bad('The camera refused the username or password.');
  if (r.status < 200 || r.status >= 300) bad('The camera answered HTTP ' + r.status + (r.body ? ': ' + String(r.body).slice(0, 120).replace(/\s+/g, ' ') : '') + '.');
  return r;
}
const kv = (body) => {
  const o = {};
  for (const line of String(body).split(/\r?\n/)) { const i = line.indexOf('='); if (i > 0) o[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return o;
};
const xmlTag = (xml, tag) => { const m = new RegExp('<' + tag + '>([^<]*)</' + tag + '>', 'i').exec(String(xml)); return m ? m[1].trim() : ''; };

/* ---------------- device paths ---------------- */
function paths(cam) {
  const ch = Math.max(1, Number(cam.channel) || 1), host = cam.ip_address || '<ip>';
  if (isHik(cam)) return {
    info: '/ISAPI/System/deviceInfo', snapshot: '/ISAPI/Streaming/channels/' + ch + '01/picture',
    events: '/ISAPI/Event/notification/alertStream', rtsp: 'rtsp://' + host + ':554/Streaming/Channels/' + ch + '01',
  };
  return {
    info: '/cgi-bin/magicBox.cgi?action=getSystemInfo', snapshot: '/cgi-bin/snapshot.cgi?channel=' + ch,
    events: '/cgi-bin/eventManager.cgi?action=attach&codes=%5BAll%5D&heartbeat=20',
    rtsp: 'rtsp://' + host + ':554/cam/realmonitor?channel=' + ch + '&subtype=0',
  };
}
const streamUrl = (cam) => (cam.protocol === 'dahua_http' || isHik(cam)) && cam.ip_address ? paths(cam).rtsp : '';

/* ---------------- connection test ---------------- */
async function test(db, cam) {
  if (isDemo(cam)) {
    await db.update('cameras', cam.id, { last_seen_at: nowIso(), last_result: 'Demo camera: simulated picture and events', updated_at: nowIso() });
    return { ok: true, message: 'Demo camera: no hardware needed. Live view draws a simulated scene; use "Simulate event" to try automations.' };
  }
  if (cam.protocol === 'webhook') {
    return { ok: true, message: 'This device pushes its events to SOP at /hook/camera/' + cam.push_token + '. ' + (cam.last_seen_at ? 'Last push ' + cam.last_seen_at : 'No push received yet.') };
  }
  const p = paths(cam);
  const r = await call(cam, 'GET', p.info);
  const patch = { last_seen_at: nowIso(), updated_at: nowIso() };
  let msg;
  if (isHik(cam)) {
    const model = xmlTag(r.body, 'model'), serial = xmlTag(r.body, 'serialNumber');
    if (model && !cam.model) patch.model = model;
    if (serial && !cam.serial_no) patch.serial_no = serial;
    msg = 'Connected: ' + (model || 'Hikvision device') + (serial ? ' · serial ' + serial : '');
  } else {
    const info = kv(r.body);
    if (info.deviceType && !cam.model) patch.model = info.deviceType;
    if (info.serialNumber && !cam.serial_no) patch.serial_no = info.serialNumber;
    msg = 'Connected: ' + (info.deviceType || 'Dahua device') + (info.serialNumber ? ' · serial ' + info.serialNumber : '');
  }
  if (!cam.stream_url) patch.stream_url = streamUrl(cam);
  patch.last_result = msg;
  await db.update('cameras', cam.id, patch);
  return { ok: true, message: msg };
}

/* ---------------- live picture ---------------- */
async function snapshot(cam) {
  if (isDemo(cam) || cam.protocol === 'webhook') return { type: 'image/svg+xml', body: Buffer.from(demoFrame(cam)) };
  const r = await call(cam, 'GET', paths(cam).snapshot, { timeout: 8000 });
  const type = String(r.headers['content-type'] || 'image/jpeg').split(';')[0];
  if (!/^image\//.test(type)) bad('The camera did not return a picture.');
  return { type, body: r.body };
}

/* a synthetic camera scene: people walking through a door, detection boxes, on-screen time */
function demoFrame(cam) {
  const seed = parseInt(md5(String(cam.id || cam.name)).slice(0, 6), 16);
  const t = Date.now() / 1000;
  const W = 640, H = 360;
  const name = String(cam.name || 'Camera').replace(/[<&>]/g, '');
  const people = [];
  const n = 1 + (seed % 3);
  for (let i = 0; i < n; i++) {
    const speed = 22 + ((seed >> (i * 3)) % 18);
    const phase = ((t * speed + i * 230 + seed) % (W + 160)) - 80;
    const x = i % 2 ? W - phase : phase;
    const depth = 0.75 + 0.25 * ((i + (seed % 5)) % 3) / 2;
    people.push({ x, y: 300 - (1 - depth) * 120, s: depth, id: i });
  }
  const NAMES = ['Employee 101', 'Employee 102', 'Stranger', 'Employee 104'];
  let g = '';
  for (const p of people) {
    const h = 150 * p.s, w = 52 * p.s, top = p.y - h;
    const known = (p.id + seed) % 3 !== 2;
    g += `<g opacity=".95"><ellipse cx="${p.x}" cy="${p.y}" rx="${w * .55}" ry="${6 * p.s}" fill="rgba(0,0,0,.35)"/>
      <rect x="${p.x - w * .32}" y="${top + h * .24}" width="${w * .64}" height="${h * .5}" rx="${10 * p.s}" fill="#3B4A63"/>
      <rect x="${p.x - w * .26}" y="${top + h * .7}" width="${w * .2}" height="${h * .3}" fill="#2B3446"/><rect x="${p.x + w * .06}" y="${top + h * .7}" width="${w * .2}" height="${h * .3}" fill="#2B3446"/>
      <circle cx="${p.x}" cy="${top + h * .13}" r="${h * .11}" fill="#C8A07E"/></g>
      <rect x="${p.x - w * .62}" y="${top - 4}" width="${w * 1.24}" height="${h + 8}" fill="none" stroke="#2AB5FC" stroke-width="1.6"/>
      <rect x="${p.x - w * .62}" y="${top - 19}" width="${Math.max(64, w * 1.24)}" height="15" fill="#2AB5FC"/>
      <text x="${p.x - w * .62 + 4}" y="${top - 8}" font-size="10" fill="#001A2B" font-family="Arial">Human ${92 + (p.id * 3 + seed) % 7}%</text>
      <rect x="${p.x - h * .14}" y="${top + h * .01}" width="${h * .28}" height="${h * .26}" fill="none" stroke="${known ? '#52C41A' : '#F5222D'}" stroke-width="1.6"/>
      <text x="${p.x + h * .16}" y="${top + h * .1}" font-size="10" fill="${known ? '#B7F59A' : '#FFB3B3'}" font-family="Arial">${known ? NAMES[(p.id + seed) % 4] + ' · ' + (88 + p.id * 2) + '%' : 'Stranger'}</text>`;
  }
  const d = new Date();
  const door = cam.has_door === '1' || cam.kind === 'face_terminal';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#20262E"/><stop offset=".55" stop-color="#2C333C"/><stop offset="1" stop-color="#3A3F45"/></linearGradient></defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>
<path d="M0 205 L${W} 205 L${W} ${H} L0 ${H} Z" fill="#4A4F55"/>
${Array.from({ length: 9 }, (_, i) => `<line x1="${W / 2}" y1="205" x2="${-200 + i * 130}" y2="${H}" stroke="rgba(255,255,255,.06)"/>`).join('')}
${door ? `<rect x="270" y="80" width="100" height="125" fill="#1B2027" stroke="#5B6470" stroke-width="3"/><rect x="352" y="140" width="6" height="14" rx="2" fill="#FCAC15"/>
<text x="320" y="72" font-size="11" fill="#A6ADB4" text-anchor="middle" font-family="Arial">DOOR ${Number(cam.door_channel) || 1}</text>` : `<rect x="60" y="70" width="140" height="90" fill="#262C34" stroke="#3E4651"/><rect x="440" y="60" width="150" height="110" fill="#262C34" stroke="#3E4651"/>`}
<line x1="0" y1="262" x2="${W}" y2="262" stroke="#FCAC15" stroke-width="1.5" stroke-dasharray="8 6" opacity=".8"/>
<text x="8" y="256" font-size="10" fill="#FCAC15" font-family="Arial">IN ⟶   tripwire   ⟵ OUT</text>
${g}
<text x="10" y="20" font-size="14" fill="#fff" font-family="Arial" stroke="#000" stroke-width=".4">${stamp(d)}</text>
<text x="${W - 10}" y="${H - 12}" font-size="13" fill="#fff" text-anchor="end" font-family="Arial" stroke="#000" stroke-width=".4">${name}</text>
<circle cx="${W - 20}" cy="16" r="5" fill="#F5222D"><animate attributeName="opacity" values="1;.2;1" dur="1.2s" repeatCount="indefinite"/></circle>
<text x="${W - 30}" y="20" font-size="11" fill="#fff" text-anchor="end" font-family="Arial">DEMO · LIVE</text>
</svg>`;
}

/* ---------------- door control ---------------- */
async function door(db, cam, what, who) {
  if (!on(cam.has_door) && cam.kind !== 'face_terminal') bad('This camera is not set up to control a door. Tick "Controls a door / lock" first.');
  const n = Math.max(1, Number(cam.door_channel) || 1);
  if (!isDemo(cam)) {
    if (cam.protocol === 'webhook') bad('This device only pushes events; SOP cannot send it commands.');
    if (isHik(cam)) {
      const cmd = what === 'open' ? 'open' : 'close';
      await call(cam, 'PUT', '/ISAPI/AccessControl/RemoteControl/door/' + n, { headers: { 'content-type': 'application/xml' },
        body: '<RemoteControlDoor version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema"><cmd>' + cmd + '</cmd></RemoteControlDoor>' });
    } else {
      const q = what === 'open'
        ? '/cgi-bin/accessControl.cgi?action=openDoor&channel=' + n + '&UserID=SOP&Type=Remote'
        : '/cgi-bin/accessControl.cgi?action=closeDoor&channel=' + n;
      await call(cam, 'GET', q);
    }
  }
  const t = stamp(new Date());
  await db.insert('camera_events', { event_time: t, event_date: t.slice(0, 10), camera_id: cam.id, category: 'access',
    code: what === 'open' ? 'RemoteOpenDoor' : 'RemoteCloseDoor', severity: 'info', state: 'pulse', direction: 'none',
    person_name: who || 'SOP', attributes: 'Door ' + n + (isDemo(cam) ? ' (demo)' : ''), acknowledged: true,
    created_by: who || 'SOP', created_at: nowIso(), updated_at: nowIso() });
  return { ok: true, message: 'Door ' + n + ' on ' + cam.name + (what === 'open' ? ' opened' : ' closed') + (isDemo(cam) ? ' (demo)' : '') };
}

/* ---------------- device configuration ---------------- */
const DAHUA_GROUPS = ['General', 'Network', 'NTP', 'Locales', 'Encode', 'VideoWidget', 'MotionDetect', 'VideoAnalyseRule',
  'AccessControl', 'AccessControlGeneral', 'Snap', 'RecordMode', 'Alarm', 'AlarmOut', 'BlindDetect', 'SIP', 'VideoTalkPhoneGeneral', 'VideoTalkPhoneBasic'];
const HIK_GROUPS = ['/ISAPI/System/deviceInfo', '/ISAPI/System/time', '/ISAPI/System/Network/interfaces', '/ISAPI/Streaming/channels/101',
  '/ISAPI/System/Video/inputs/channels/1/motionDetection', '/ISAPI/Smart/FieldDetection/1', '/ISAPI/Smart/LineDetection/1',
  '/ISAPI/AccessControl/Door/param/1', '/ISAPI/AccessControl/AcsCfg'];
const DEMO_CONFIG = {
  MotionDetect: { 'table.MotionDetect[0].Enable': 'true', 'table.MotionDetect[0].Level': '3', 'table.MotionDetect[0].EventHandler.RecordEnable': 'true' },
  VideoAnalyseRule: { 'table.VideoAnalyseRule[0][0].Name': 'Entrance tripwire', 'table.VideoAnalyseRule[0][0].Type': 'CrossLineDetection', 'table.VideoAnalyseRule[0][0].Enable': 'true',
    'table.VideoAnalyseRule[0][1].Name': 'Store room', 'table.VideoAnalyseRule[0][1].Type': 'CrossRegionDetection', 'table.VideoAnalyseRule[0][1].Enable': 'true',
    'table.VideoAnalyseRule[0][2].Name': 'Lobby loitering', 'table.VideoAnalyseRule[0][2].Type': 'WanderDetection', 'table.VideoAnalyseRule[0][2].Enable': 'false' },
  AccessControl: { 'table.AccessControl[0].Name': 'Main door', 'table.AccessControl[0].UnlockHoldInterval': '5000', 'table.AccessControl[0].State': 'Normal' },
  General: { 'table.General.MachineName': 'Demo device', 'table.General.LocalNo': '8' },
  NTP: { 'table.NTP.Enable': 'true', 'table.NTP.Address': 'pool.ntp.org', 'table.NTP.TimeZone': '13' },
  SIP: { 'table.SIP.Enable': 'true', 'table.SIP.SIPServer': '192.168.1.108', 'table.SIP.SIPServerPort': '5060', 'table.SIP.UserID': '8001', 'table.SIP.RegExpiration': '3600' },
};

async function getConfig(cam, name) {
  if (isDemo(cam)) {
    const g = name && DEMO_CONFIG[name] ? name : 'MotionDetect';
    return { kind: 'kv', groups: Object.keys(DEMO_CONFIG), name: g, values: DEMO_CONFIG[g], demo: true };
  }
  if (cam.protocol === 'webhook') bad('This device only pushes events; open its own web page to change settings.');
  if (isHik(cam)) {
    const p = name && /^\/ISAPI\/[A-Za-z0-9/_-]+$/.test(name) ? name : HIK_GROUPS[0];
    const r = await call(cam, 'GET', p);
    return { kind: 'xml', groups: HIK_GROUPS, name: p, text: String(r.body) };
  }
  const g = name && /^[A-Za-z0-9_]+$/.test(name) ? name : 'General';
  const r = await call(cam, 'GET', '/cgi-bin/configManager.cgi?action=getConfig&name=' + g);
  return { kind: 'kv', groups: DAHUA_GROUPS, name: g, values: kv(r.body) };
}

async function setConfig(cam, b) {
  if (isDemo(cam)) {
    const g = DEMO_CONFIG[b.name];
    if (g && b.values) for (const [k, v] of Object.entries(b.values)) if (k in g) g[k] = String(v);
    return { ok: true, message: 'Saved (demo device, kept in memory only)' };
  }
  if (cam.protocol === 'webhook') bad('This device only pushes events; SOP cannot change its settings.');
  if (isHik(cam)) {
    if (!/^\/ISAPI\/[A-Za-z0-9/_-]+$/.test(b.name || '')) bad('Choose a setting page first.');
    if (!/^\s*</.test(b.text || '')) bad('The settings must be the XML the device returned.');
    await call(cam, 'PUT', b.name, { headers: { 'content-type': 'application/xml' }, body: String(b.text) });
    return { ok: true, message: 'Saved to the device' };
  }
  const pairs = Object.entries(b.values || {}).filter(([k]) => /^(table\.)?[A-Za-z0-9_.[\]]+$/.test(k));
  if (!pairs.length) bad('Nothing to save.');
  const q = pairs.map(([k, v]) => encodeURIComponent(k.replace(/^table\./, '')).replace(/%5B/g, '[').replace(/%5D/g, ']') + '=' + encodeURIComponent(String(v))).join('&');
  const r = await call(cam, 'GET', '/cgi-bin/configManager.cgi?action=setConfig&' + q);
  if (!/OK/i.test(String(r.body))) bad('The device did not accept the change: ' + String(r.body).slice(0, 120));
  return { ok: true, message: 'Saved ' + pairs.length + ' value(s) to the device' };
}

/* switch the device's own analytics on or off to match the camera's AI toggles */
const RULE_CAT = (type) => classify(String(type || ''));
async function applyAi(cam) {
  if (isDemo(cam)) return { ok: true, message: 'Demo camera: analytics settings saved in SOP.' };
  if (cam.protocol !== 'dahua_http') return { ok: true, message: 'SOP records only the analytics families ticked here. Switch the rules on in the camera\'s own web page.' };
  const ch = Math.max(0, (Number(cam.channel) || 1) - 1);
  const set = { ['MotionDetect[' + ch + '].Enable']: on(cam.ai_motion) ? 'true' : 'false' };
  let rules = {};
  try { rules = kv((await call(cam, 'GET', '/cgi-bin/configManager.cgi?action=getConfig&name=VideoAnalyseRule')).body); } catch (e) { /* camera without smart rules */ }
  let n = 0;
  for (const [k, v] of Object.entries(rules)) {
    const m = /^table\.VideoAnalyseRule\[(\d+)\]\[(\d+)\]\.Type$/.exec(k);
    if (!m || Number(m[1]) !== ch) continue;
    const tog = CAT_TOGGLE[RULE_CAT(v)];
    if (!tog) continue;
    set['VideoAnalyseRule[' + m[1] + '][' + m[2] + '].Enable'] = on(cam[tog]) ? 'true' : 'false';
    n++;
  }
  await setConfig(cam, { values: set });
  return { ok: true, message: 'Motion detection ' + (on(cam.ai_motion) ? 'on' : 'off') + ', ' + n + ' smart rule(s) updated on the camera.' };
}

/* ---------------- smart rules: program the camera's own analytics ----------------
   A rule is drawn in SOP (a line or an area on the camera's picture, 0..1 coordinates) and sent to
   the device: Dahua VideoAnalyseRule / MotionDetect / BlindDetect through configManager, Hikvision
   LineDetection / FieldDetection / motion through ISAPI. The device then detects by itself and its
   events (carrying the rule name) come back to SOP, where the rule's SOP linkage runs. */
const DAHUA_TYPE = { tripwire: 'CrossLineDetection', intrusion: 'CrossRegionDetection', loitering: 'WanderDetection', abandoned: 'LeftDetection',
  missing: 'TakenAwayDetection', parking: 'ParkingDetection', crowd: 'RioterDetection', people_count: 'NumberStat', face_detect: 'FaceDetection' };
const TYPE_OF = Object.fromEntries(Object.entries(DAHUA_TYPE).map(([k, v]) => [v, k]));
const DEMO_RULES = new Map();               // camera id -> [{ index, values }] for demo devices

function geometryOf(rule) {
  let g = {};
  try { g = JSON.parse(rule.geometry || '{}') || {}; } catch (e) { g = {}; }
  const pts = (a) => (Array.isArray(a) ? a : []).filter(p => Array.isArray(p) && p.length === 2).map(([x, y]) => [Math.min(1, Math.max(0, Number(x) || 0)), Math.min(1, Math.max(0, Number(y) || 0))]);
  return { line: pts(g.line).slice(0, 2), region: pts(g.region).slice(0, 20) };
}
function validateRule(rule) {
  const g = geometryOf(rule);
  if (rule.type === 'tripwire' && g.line.length !== 2) bad('Draw the line: two points on the picture.');
  if (['intrusion', 'loitering', 'abandoned', 'missing', 'parking', 'crowd', 'people_count'].includes(rule.type) && g.region.length < 3) bad('Draw the area: at least three points on the picture.');
  return g;
}
const daysOf = (s) => { const D = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']; const xs = String(s || '').toLowerCase().split(/[ ,;]+/).map(x => x.slice(0, 3)).filter(x => D.includes(x)); return xs.length ? xs.map(x => D.indexOf(x)) : [0, 1, 2, 3, 4, 5, 6]; };
const hms = (t, end) => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? pad(m[1]) + ':' + m[2] + (end ? ':59' : ':00') : (end ? '23:59:59' : '00:00:00'); };

/* the device's EventHandler: what the camera itself does when the rule fires */
function dahuaHandler(p, r, tier) {
  const v = {};
  v[p + 'RecordEnable'] = on(r.link_record) ? 'true' : 'false';
  v[p + 'SnapshotEnable'] = on(r.link_snapshot) ? 'true' : 'false';
  v[p + 'BeepEnable'] = on(r.link_beep) ? 'true' : 'false';
  v[p + 'MailEnable'] = on(r.link_email) ? 'true' : 'false';
  const ao = Number(r.link_alarm_out) || 0;
  v[p + 'AlarmOutEnable'] = ao > 0 ? 'true' : 'false';
  if (ao > 0) { v[p + 'AlarmOutChannels[0]'] = String(ao - 1); v[p + 'AlarmOutLatch'] = String(Math.max(1, Number(r.link_alarm_sec) || 10)); }
  if (tier === 'full') {
    v[p + 'VoiceEnable'] = on(r.link_voice) ? 'true' : 'false';
    v[p + 'LightingLink.Enable'] = on(r.link_light) ? 'true' : 'false';
    const days = daysOf(r.days);
    for (let d = 0; d < 7; d++) v[p + 'TimeSection[' + d + '][0]'] = (days.includes(d) ? '1 ' : '0 ') + hms(r.from_time) + '-' + hms(r.to_time, true);
  }
  return v;
}
const D8 = (x) => String(Math.round(x * 8191));

function dahuaRuleValues(r, ch, idx, tier, cls) {
  const p = 'VideoAnalyseRule[' + ch + '][' + idx + '].';
  const g = geometryOf(r);
  const v = { [p + 'Name']: String(r.name).slice(0, 60), [p + 'Type']: DAHUA_TYPE[r.type], [p + 'Enable']: on(r.active) ? 'true' : 'false' };
  if (cls) v[p + 'Class'] = cls;
  if (g.line.length === 2 && r.type === 'tripwire') g.line.forEach(([x, y], i) => { v[p + 'Config.DetectLine[' + i + '][0]'] = D8(x); v[p + 'Config.DetectLine[' + i + '][1]'] = D8(y); });
  if (r.type !== 'tripwire' && g.region.length >= 3) g.region.forEach(([x, y], i) => { v[p + 'Config.DetectRegion[' + i + '][0]'] = D8(x); v[p + 'Config.DetectRegion[' + i + '][1]'] = D8(y); });
  if (r.type === 'tripwire') v[p + 'Config.Direction'] = r.direction === 'a_to_b' ? 'LeftToRight' : r.direction === 'b_to_a' ? 'RightToLeft' : 'Both';
  if (r.type === 'intrusion') v[p + 'Config.Direction'] = r.direction === 'enter' ? 'Enter' : r.direction === 'exit' ? 'Leave' : 'Both';
  if (tier !== 'basic') {
    if (['loitering', 'abandoned', 'missing', 'parking', 'crowd', 'intrusion'].includes(r.type) && Number(r.min_duration) > 0) v[p + 'Config.MinDuration'] = String(Number(r.min_duration));
    v[p + 'Config.Sensitivity'] = String(Math.min(10, Math.max(1, Number(r.sensitivity) || 5)));
    const objs = r.objects === 'vehicle' ? ['Vehicle'] : r.objects === 'any' ? ['Human', 'Vehicle'] : ['Human'];
    if (['tripwire', 'intrusion', 'loitering', 'parking'].includes(r.type)) objs.forEach((o, i) => { v[p + 'ObjectTypes[' + i + ']'] = o; });
    Object.assign(v, dahuaHandler(p + 'EventHandler.', r, tier));
  }
  return v;
}

/* motion and tampering are separate settings on Dahua: MotionDetect[ch], BlindDetect[ch] */
function dahuaMotionValues(r, ch, tier, legacy) {
  const p = 'MotionDetect[' + ch + '].';
  const v = { [p + 'Enable']: on(r.active) ? 'true' : 'false', [p + 'Level']: String(Math.min(6, Math.max(1, Math.round((Number(r.sensitivity) || 5) * 0.6)))) };
  const g = geometryOf(r);
  if (g.region.length >= 3) {
    /* 22 x 18 grid, one bit per cell whose centre is inside the area */
    const inside = (x, y) => { let c = false; for (let i = 0, j = g.region.length - 1; i < g.region.length; j = i++) { const [xi, yi] = g.region[i], [xj, yj] = g.region[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
    for (let row = 0; row < 18; row++) {
      let bits = 0;
      for (let col = 0; col < 22; col++) if (inside((col + 0.5) / 22, (row + 0.5) / 18)) bits |= (1 << col);
      v[(legacy ? p + 'Region[' : p + 'MotionDetectWindow[0].Region[') + row + ']'] = String(bits);
    }
  }
  if (tier !== 'basic') Object.assign(v, dahuaHandler(p + 'EventHandler.', r, tier));
  return v;
}

async function pushRule(db, rule) {
  const cam = await db.get('cameras', rule.camera_id);
  if (!cam) bad('The rule\'s camera no longer exists.');
  validateRule(rule);
  const ch = Math.max(0, (Number(cam.channel) || 1) - 1);
  const save = (msg, idx) => db.update('camera_rules', rule.id, { pushed_at: nowIso(), push_result: msg.slice(0, 300), ...(idx !== undefined ? { device_index: idx } : {}), updated_at: nowIso() }).then(() => ({ ok: true, message: msg }));
  if (cam.protocol === 'webhook') bad('This device only pushes events; program the rule in the device or NVR itself. SOP still runs the rule\'s SOP linkage on its events.');
  if (isDemo(cam)) {
    const list = DEMO_RULES.get(cam.id) || [];
    let item = list.find(x => x.name === rule.name);
    if (!item) { item = { index: list.length, name: rule.name }; list.push(item); }
    item.rule = { ...rule };
    DEMO_RULES.set(cam.id, list);
    return save('Sent to demo device (kept in memory): ' + ruleSummary(rule), item.index);
  }
  if (isHik(cam)) return save(await pushHik(cam, rule, ch + 1));

  /* Dahua: a full rule first; if the firmware refuses some keys, fewer; the essentials last */
  const tries = ['full', 'standard', 'basic'];
  if (rule.type === 'motion' || rule.type === 'tamper') {
    let lastErr;
    for (const tier of tries) {
      for (const legacy of rule.type === 'motion' ? [false, true] : [false]) {
        const values = rule.type === 'motion' ? dahuaMotionValues(rule, ch, tier, legacy)
          : { ['BlindDetect[' + ch + '].Enable']: on(rule.active) ? 'true' : 'false', ['BlindDetect[' + ch + '].Level']: String(Math.min(6, Math.max(1, Math.round((Number(rule.sensitivity) || 5) * 0.6)))),
            ...(tier !== 'basic' ? dahuaHandler('BlindDetect[' + ch + '].EventHandler.', rule, tier) : {}) };
        try { await setConfig(cam, { values }); return save('Sent to ' + cam.name + ' (' + (rule.type === 'motion' ? 'motion detection' : 'tampering') + ', ' + tier + ' settings)'); }
        catch (e) { lastErr = e; }
      }
    }
    throw lastErr;
  }
  if (!DAHUA_TYPE[rule.type]) bad('This rule type cannot be sent to the device.');
  let existing = {};
  try { existing = kv((await call(cam, 'GET', '/cgi-bin/configManager.cgi?action=getConfig&name=VideoAnalyseRule')).body); } catch (e) { bad('Could not read the camera\'s smart rules: ' + e.message + '. Does this camera support smart (IVS) rules?'); }
  let idx = -1, max = -1, cls = '';
  for (const [k, v] of Object.entries(existing)) {
    const m = /^table\.VideoAnalyseRule\[(\d+)\]\[(\d+)\]\.(Name|Class)$/.exec(k);
    if (!m || Number(m[1]) !== ch) continue;
    max = Math.max(max, Number(m[2]));
    if (m[3] === 'Name' && v === rule.name) idx = Number(m[2]);
    if (m[3] === 'Class' && v) cls = cls || v;
  }
  if (idx < 0) idx = max + 1;                        // a new rule goes after the device's last one
  let lastErr;
  for (const tier of tries) {
    try {
      await setConfig(cam, { values: dahuaRuleValues(rule, ch, idx, tier, existing['table.VideoAnalyseRule[' + ch + '][' + idx + '].Class'] ? '' : cls) });
      return save('Sent to ' + cam.name + ' as rule ' + (idx + 1) + ' (' + tier + ' settings' + (tier === 'full' ? '' : '; the device refused some linkage options') + ')', idx);
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

/* Hikvision: line crossing, intrusion (field) and motion; the device's own linkage stays on its web page */
async function pushHik(cam, r, ch) {
  const g = geometryOf(r);
  const H = (x) => Math.round(x * 1000), HY = (y) => Math.round((1 - y) * 1000);         // ISAPI: 0..1000, origin bottom-left
  const sens = Math.min(100, Math.max(1, (Number(r.sensitivity) || 5) * 10));
  const xml = (tag, inner) => '<?xml version="1.0" encoding="UTF-8"?><' + tag + ' version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">' + inner + '</' + tag + '>';
  const coords = (pts, tag) => '<' + tag + '>' + pts.map(([x, y]) => '<' + (tag === 'CoordinatesList' ? 'Coordinates' : 'RegionCoordinates') + '><positionX>' + H(x) + '</positionX><positionY>' + HY(y) + '</positionY></' + (tag === 'CoordinatesList' ? 'Coordinates' : 'RegionCoordinates') + '>').join('') + '</' + tag + '>';
  const put = (path, body) => call(cam, 'PUT', path, { headers: { 'content-type': 'application/xml' }, body });
  const size = '<normalizedScreenSize><normalizedScreenWidth>1000</normalizedScreenWidth><normalizedScreenHeight>1000</normalizedScreenHeight></normalizedScreenSize>';
  if (r.type === 'tripwire') {
    await put('/ISAPI/Smart/LineDetection/' + ch, xml('LineDetection', '<id>' + ch + '</id><enabled>' + on(r.active) + '</enabled>' + size + '<LineItemList><LineItem><id>1</id><enabled>' + on(r.active) + '</enabled>' +
      '<sensitivityLevel>' + sens + '</sensitivityLevel><directionSensitivity>' + (r.direction === 'a_to_b' ? 'left-right' : r.direction === 'b_to_a' ? 'right-left' : 'any') + '</directionSensitivity>' +
      coords(g.line, 'CoordinatesList') + '</LineItem></LineItemList>'));
    return 'Sent to ' + cam.name + ' (line crossing 1)';
  }
  if (r.type === 'intrusion') {
    await put('/ISAPI/Smart/FieldDetection/' + ch, xml('FieldDetection', '<id>' + ch + '</id><enabled>' + on(r.active) + '</enabled>' + size + '<FieldDetectionRegionList><FieldDetectionRegion><id>1</id><enabled>' + on(r.active) + '</enabled>' +
      '<sensitivityLevel>' + sens + '</sensitivityLevel><timeThreshold>' + Math.max(0, Number(r.min_duration) || 0) + '</timeThreshold>' + coords(g.region, 'RegionCoordinatesList') + '</FieldDetectionRegion></FieldDetectionRegionList>'));
    return 'Sent to ' + cam.name + ' (intrusion area 1)';
  }
  if (r.type === 'motion') {
    const path = '/ISAPI/System/Video/inputs/channels/' + ch + '/motionDetection';
    let x = String((await call(cam, 'GET', path)).body);
    x = x.replace(/<enabled>(true|false)<\/enabled>/, '<enabled>' + on(r.active) + '</enabled>').replace(/<sensitivityLevel>\d+<\/sensitivityLevel>/g, '<sensitivityLevel>' + sens + '</sensitivityLevel>');
    await put(path, x);
    return 'Sent to ' + cam.name + ' (motion detection on/off and sensitivity; draw the motion area in the camera\'s web page)';
  }
  bad('For Hikvision, SOP programs line crossing, intrusion and motion. Set other rules in the camera\'s web page; SOP still runs this rule\'s SOP linkage on their events.');
}

function ruleSummary(r) {
  const g = geometryOf(r);
  return (r.type === 'tripwire' ? 'line' : g.region.length ? g.region.length + '-point area' : 'whole picture') + (r.direction && r.direction !== 'both' ? ', ' + r.direction.replace('_', ' ') : '');
}

/* the device's own rules, brought into SOP (so they can be edited and linked) */
async function readRules(db, cam) {
  const ch = Math.max(0, (Number(cam.channel) || 1) - 1);
  const found = [];
  if (isDemo(cam)) {
    const list = DEMO_RULES.get(cam.id);
    if (list && list.length) for (const it of list) found.push({ ...it.rule, device_index: it.index });
    else for (const [i, [name, type, line]] of [['Entrance tripwire', 'tripwire', [[0.08, 0.72], [0.92, 0.72]]], ['Store room', 'intrusion'], ['Lobby loitering', 'loitering']].entries()) {
      found.push({ name, type, active: type !== 'loitering', device_index: i, direction: 'both',
        geometry: JSON.stringify(line ? { line } : { region: [[0.62, 0.2], [0.94, 0.2], [0.94, 0.6], [0.62, 0.6]] }) });
    }
  } else if (isHik(cam)) bad('Reading rules is available for Dahua devices. Draw Hikvision rules in SOP and send them.');
  else if (cam.protocol === 'webhook') bad('This device only pushes events.');
  else {
    const v = kv((await call(cam, 'GET', '/cgi-bin/configManager.cgi?action=getConfig&name=VideoAnalyseRule')).body);
    const by = {};
    for (const [k, val] of Object.entries(v)) {
      const m = /^table\.VideoAnalyseRule\[(\d+)\]\[(\d+)\]\.(.+)$/.exec(k);
      if (!m || Number(m[1]) !== ch) continue;
      (by[m[2]] = by[m[2]] || {})[m[3]] = val;
    }
    for (const [i, o] of Object.entries(by)) {
      const type = TYPE_OF[o.Type];
      if (!type) continue;
      const pts = (key) => { const out = []; for (let n = 0; n < 20; n++) { const x = o[key + '[' + n + '][0]'], y = o[key + '[' + n + '][1]']; if (x === undefined) break; out.push([Number(x) / 8191, Number(y) / 8191]); } return out; };
      const line = pts('Config.DetectLine'), region = pts('Config.DetectRegion');
      const dir = o['Config.Direction'] || '';
      found.push({ name: o.Name || DAHUA_TYPE[type] + ' ' + (Number(i) + 1), type, active: o.Enable === 'true', device_index: Number(i),
        direction: /LeftToRight/i.test(dir) ? 'a_to_b' : /RightToLeft/i.test(dir) ? 'b_to_a' : /^Enter/i.test(dir) ? 'enter' : /^Leave/i.test(dir) ? 'exit' : 'both',
        geometry: JSON.stringify(type === 'tripwire' ? { line } : { region }),
        sensitivity: Number(o['Config.Sensitivity']) || 5, min_duration: Number(o['Config.MinDuration']) || 0,
        objects: o['ObjectTypes[0]'] === 'Vehicle' ? (o['ObjectTypes[1]'] === 'Human' ? 'any' : 'vehicle') : o['ObjectTypes[1]'] === 'Vehicle' ? 'any' : 'human',
        link_record: o['EventHandler.RecordEnable'] === 'true', link_snapshot: o['EventHandler.SnapshotEnable'] === 'true',
        link_beep: o['EventHandler.BeepEnable'] === 'true', link_email: o['EventHandler.MailEnable'] === 'true',
        link_alarm_out: o['EventHandler.AlarmOutEnable'] === 'true' ? Number(o['EventHandler.AlarmOutChannels[0]'] || 0) + 1 : 0 });
    }
    try {
      const md = kv((await call(cam, 'GET', '/cgi-bin/configManager.cgi?action=getConfig&name=MotionDetect')).body);
      if (md['table.MotionDetect[' + ch + '].Enable'] !== undefined) {
        found.push({ name: 'Motion detection', type: 'motion', active: md['table.MotionDetect[' + ch + '].Enable'] === 'true',
          sensitivity: Math.round((Number(md['table.MotionDetect[' + ch + '].Level']) || 3) / 0.6), geometry: '{}',
          link_record: md['table.MotionDetect[' + ch + '].EventHandler.RecordEnable'] === 'true', link_snapshot: md['table.MotionDetect[' + ch + '].EventHandler.SnapshotEnable'] === 'true' });
      }
    } catch (e) { /* no motion settings */ }
  }
  let added = 0, updated = 0;
  const mine = await db.list('camera_rules', { camera_id: cam.id });
  for (const f of found) {
    const ex = mine.find(r => r.name === f.name);
    const row = { ...f, camera_id: cam.id, pushed_at: nowIso(), push_result: 'Read from ' + cam.name, updated_at: nowIso() };
    delete row.id;
    if (ex) { await db.update('camera_rules', ex.id, row); updated++; }
    else { await db.insert('camera_rules', { ...row, created_by: 'device', created_at: nowIso() }); added++; }
  }
  return { ok: true, message: found.length ? 'Read ' + found.length + ' rule(s) from ' + cam.name + ': ' + added + ' new, ' + updated + ' updated.' : 'The device has no smart rules on channel ' + (ch + 1) + '.' };
}

/* fire a rule as if the camera had detected it: the device event goes through SOP exactly like a real one */
const RULE_SIM_CODE = { tripwire: 'CrossLineDetection', intrusion: 'CrossRegionDetection', loitering: 'WanderDetection', abandoned: 'LeftDetection', missing: 'TakenAwayDetection',
  parking: 'ParkingDetection', crowd: 'RioterDetection', people_count: 'NumberStat', face_detect: 'FaceDetection', motion: 'VideoMotion', tamper: 'VideoBlind' };
async function testRule(db, rule, ctx) {
  const cam = await db.get('cameras', rule.camera_id);
  if (!cam) bad('The rule\'s camera no longer exists.');
  const cross = rule.type === 'tripwire' ? (rule.direction === 'a_to_b' || rule.direction === 'b_to_a' ? rule.direction : Math.random() < 0.5 ? 'a_to_b' : 'b_to_a')
    : rule.type === 'intrusion' ? (rule.direction === 'exit' ? 'exit' : 'enter') : undefined;
  const ev = { code: RULE_SIM_CODE[rule.type], state: 'pulse', rule_name: rule.name, cross, attributes: 'Rule: ' + rule.name + ' (test)',
    people_count: ['crowd', 'people_count'].includes(rule.type) ? Math.max(Number(rule.min_count) || 0, 3) + 2 : undefined };
  const row = await ingestEvent(db, cam, ev, { ...ctx, force: true });
  return { ok: true, event: row, message: 'Rule "' + rule.name + '" fired on ' + cam.name + (cross ? ' (' + cross.replace(/_/g, ' ') + ')' : '') +
    (row && row.automations ? ' · ' + row.automations : row ? '' : ' · ignored: that analytics family is switched off on the camera') };
}

/* ---------------- events: classify and normalise ---------------- */
/* intercom codes a Dahua door station / face terminal sends while it calls or registers with SIP */
const CALL_RE = /^(Invite|CallNoAnswered|NoAnswerCall|HungupPhone|PassiveHungup|IgnoreInvite|HangUp|RequestCallState|CallSnap|PhoneCallDetect|VideoTalk\w*|SIPRegisterResult|SIPRegister\w*|SIPRegist\w*|DialRecord|BackKeyLight|CallStatus|CallState|Ring\w*)$/i;
/* chatter that says nothing new on its own: SOP keeps the state, not one row per report */
const CALL_NOISE = /^(BackKeyLight|RequestCallState|CallStatus|CallState|VideoTalk\w*)$/i;
const CODE_CAT = [
  [CALL_RE, 'call'],
  [/^(FaceRecognition|FaceMatch|FaceCompar|faceMatch|FaceSnapMatch|blackList|whiteList)/i, 'face_id'],
  [/(AccessControl|AccessEvent|Door|OpenDoor|CardSwipe|AcsEvent)/i, 'access'],
  [/(Face)/i, 'face'],
  [/(CrossRegion|CrossLine|Intrusion|Tripwire|FieldDetection|LineDetection|regionEntrance|regionExiting|Fence|PerimeterAlarm)/i, 'intrusion'],
  [/(Wander|Loiter|Fight|Rioter|Gather|Fall|RunDetection|Running|Climb|Violent|Sleep|Smok|CallPhone|Phone|Leave(Post|Position)|HighToss|Spitting)/i, 'behavior'],
  [/(NumberStat|ManNum|Crowd|Queue|PeopleCount|Occupancy|HeatMap|PeopleNum|StereoNumber)/i, 'occupancy'],
  [/(HumanTrait|SmartMotionHuman|HumanDetect|VideoHuman|humanBody|PeopleDetection|Human)/i, 'human'],
  [/(LeftDetection|TakenAway|Parking|StayDetection|Abandon|attendedBaggage|unattendedBaggage|ObjectRemoval|Activity|Moving)/i, 'activity'],
  [/(VideoMotion|SmartMotion|Motion|VMD)/i, 'motion'],
];
function classify(code) {
  for (const [re, cat] of CODE_CAT) if (re.test(code)) return cat;
  return 'system';
}

const first = (...xs) => { for (const x of xs) if (x !== undefined && x !== null && x !== '') return x; return undefined; };
function attrsOf(o) {
  if (!o || typeof o !== 'object') return '';
  const pick = [];
  const add = (k, v) => { if (v !== undefined && v !== null && v !== '' && typeof v !== 'object') pick.push(k + ': ' + v); };
  add('Age', first(o.Age, o.age)); add('Gender', first(o.Sex, o.Gender, o.sex, o.gender)); add('Mask', first(o.Mask, o.mask));
  add('Glasses', first(o.Glass, o.Glasses, o.glass)); add('Emotion', first(o.Emotion, o.Expression, o.emotion));
  add('Beard', o.Beard); add('Coat', first(o.CoatColor, o.UpperBodyColor)); add('Trousers', first(o.TrousersColor, o.LowerBodyColor));
  add('Hat', first(o.Hat, o.HasHat)); add('Bag', first(o.Bag, o.HasBag));
  return pick.join(', ');
}

/* a Dahua event (Code, action, data JSON) -> normalised event */
function fromDahua(code, action, data) {
  const d = data && typeof data === 'object' ? data : {};
  const cand = Array.isArray(d.Candidates) && d.Candidates[0] ? d.Candidates[0] : null;
  const person = cand && cand.Person ? cand.Person : {};
  const face = d.Face || d.FaceAttributes || (d.Object && d.Object.ObjectType === 'HumanFace' ? d.Object : null);
  const human = d.HumanAttributes || d.Human || null;
  let direction;
  const dir = String(first(d.Direction, d.Type, d.EnterType, '') || '');
  if (/^(Entry|Enter|LeftToRight|In)$/i.test(dir)) direction = 'in';
  else if (/^(Exit|Leave|RightToLeft|Out)$/i.test(dir)) direction = 'out';
  let count = first(d.Number, d.ManNum, d.InsideSubtotal && d.InsideSubtotal.Total, d.CrowdNum);
  if (count === undefined && Array.isArray(d.ManList)) count = d.ManList.length;
  if (count === undefined && Array.isArray(d.CrowdList)) count = d.CrowdList.length;
  const ok = !(code === 'AccessControl' && (String(d.Status) === '0' || d.ErrorCode && String(d.ErrorCode) !== '0'));
  /* which way an object crossed a line, as drawn: point 1 -> point 2 has side A on its left, B on its right */
  const cross = /^LeftToRight$/i.test(dir) ? 'a_to_b' : /^RightToLeft$/i.test(dir) ? 'b_to_a' : /^(Enter|Entry)$/i.test(dir) ? 'enter' : /^(Leave|Exit)$/i.test(dir) ? 'exit' : undefined;
  if (CALL_RE.test(code)) {
    /* SIPRegisterResult: did the device manage to register with its SIP server; Invite & co.: its own calls */
    const sipOk = /^SIPRegist/i.test(code) ? !(d.Success === false || String(d.Success) === 'false' || String(d.Result || '').match(/fail|error/i) || (d.Code && Number(d.Code) >= 300)) : undefined;
    return {
      code, state: /start/i.test(action) ? 'start' : /stop/i.test(action) ? 'stop' : 'pulse', category: 'call',
      call_id: first(d.CallID, d.CallId, d.SessionID), called: first(d.UserID, d.Number, d.CallNumber, d.RoomNo, d.To),
      sip_ok: sipOk, sip_detail: /^SIPRegist/i.test(code) ? [first(d.Server, d.ServerIP, d.SIPServer), first(d.Reason, d.Result, d.Code, d.ErrorCode)].filter(x => x !== undefined && x !== '').join(' · ') : undefined,
      attributes: Object.entries(d).filter(([, v]) => typeof v !== 'object').slice(0, 8).map(([k, v]) => k + ': ' + v).join(', '),
      success: sipOk !== false, time: d.UTC ? Number(d.UTC) : undefined,
    };
  }
  return {
    code, state: /start/i.test(action) ? 'start' : /stop/i.test(action) ? 'stop' : 'pulse',
    person_id: first(person.ID, person.UID, d.UserID, d.CardNo),
    person_name: first(person.Name, d.CardName, d.UserName),
    confidence: first(cand && cand.Similarity, d.Similarity),
    direction, cross, people_count: count, rule_name: typeof d.Name === 'string' ? d.Name : undefined,
    attributes: [d.Name && typeof d.Name === 'string' ? 'Rule: ' + d.Name : '', attrsOf(face), attrsOf(human), attrsOf(person)].filter(Boolean).join(' · '),
    method: code === 'AccessControl' ? ({ 0: 'password', 1: 'card', 4: 'fingerprint', 15: 'face', 21: 'face' })[d.Method] || 'face' : 'face',
    success: ok, time: d.UTC ? Number(d.UTC) : undefined,
  };
}

/* split a multipart event stream into Dahua events; returns [events, leftover text] */
function parseDahuaChunk(buf) {
  const out = [];
  const re = /Code=([^;\r\n]+);action=([^;\r\n]+);index=(\d+)(?:;data=)?/g;
  const idx = [];
  let m;
  while ((m = re.exec(buf))) idx.push({ at: m.index, end: re.lastIndex, code: m[1], action: m[2], hasData: m[0].endsWith('data=') });
  if (!idx.length) return [out, buf.length > 2e5 ? '' : buf];
  for (let i = 0; i < idx.length; i++) {
    const last = i === idx.length - 1;
    const stop = last ? buf.length : idx[i + 1].at;
    const tail = buf.slice(idx[i].end, stop).replace(/--[A-Za-z0-9_-]*boundary[\s\S]*$/i, '').trim();
    let data = null;
    if (idx[i].hasData) {
      try { data = JSON.parse(tail); } catch (e) {
        if (last && buf.length - idx[i].at < 2e5) return [out, buf.slice(idx[i].at)];   // JSON still arriving
      }
    }
    if (idx[i].code === 'HeartBeat') continue;
    out.push(fromDahua(idx[i].code, idx[i].action, data));
  }
  return [out, ''];
}

/* Hikvision EventNotificationAlert (XML or JSON) -> normalised event */
function fromHik(x) {
  if (typeof x === 'string') {
    const t = (tag) => xmlTag(x, tag);
    x = { eventType: t('eventType'), eventState: t('eventState'), dateTime: t('dateTime'), employeeNoString: t('employeeNoString'),
      name: t('name'), similarity: t('similarity'), direction: t('direction'), attendanceStatus: t('attendanceStatus'), peopleNum: t('enter') || t('peopleNum') };
  }
  const acs = x.AccessControllerEvent || {};
  const code = first(x.eventType, x.EventType, 'Event');
  const st = String(first(acs.attendanceStatus, x.attendanceStatus, x.direction, '') || '');
  return {
    code: code === 'AccessControllerEvent' ? 'AccessControl' : code,
    state: /inactive/i.test(x.eventState || '') ? 'stop' : 'pulse',
    person_id: first(acs.employeeNoString, acs.employeeNo, x.employeeNoString, x.employeeNo, x.FaceID),
    person_name: first(acs.name, x.name),
    confidence: first(x.similarity, acs.similarity),
    direction: /checkIn|in|enter|entry/i.test(st) ? 'in' : /checkOut|out|exit|leave/i.test(st) ? 'out' : undefined,
    people_count: first(x.peopleNum, x.PeopleCounting && x.PeopleCounting.enter),
    attributes: attrsOf(x.FaceInfo || x.faceAttributes || x.humanAttributes || {}),
    method: acs.currentVerifyMode && /card/i.test(acs.currentVerifyMode) ? 'card' : 'face',
    success: true, time: first(x.dateTime, x.time),
  };
}

/* webhook body from any NVR / middleware: our own simple shape, Dahua-style or Hikvision */
function parseWebhook(body) {
  if (typeof body === 'string') return /<EventNotificationAlert/i.test(body) ? [fromHik(body)] : [];
  const list = Array.isArray(body) ? body : Array.isArray(body && body.events) ? body.events : [body];
  return list.filter(Boolean).map(e => {
    if (e.eventType || e.EventType || e.AccessControllerEvent) return fromHik(e);
    if (e.Code) return fromDahua(e.Code, e.action || 'Pulse', e.Data || e.data || {});
    return {
      code: String(first(e.code, e.event, e.type, 'Event')), category: e.category,
      state: e.state || 'pulse', person_id: first(e.person_id, e.user_id, e.employee_code, e.face_id),
      person_name: first(e.person_name, e.name), confidence: first(e.confidence, e.similarity),
      direction: /^(in|entry|enter)$/i.test(String(e.direction || '')) ? 'in' : /^(out|exit|leave)$/i.test(String(e.direction || '')) ? 'out' : undefined,
      cross: ['a_to_b', 'b_to_a', 'enter', 'exit'].includes(e.cross) ? e.cross : undefined, rule_name: e.rule || e.rule_name,
      people_count: first(e.count, e.people_count, e.occupancy), attributes: typeof e.attributes === 'string' ? e.attributes : attrsOf(e.attributes || {}),
      method: e.method || 'face', success: e.success !== false, time: e.time,
    };
  });
}

function eventTime(t) {
  if (t === undefined || t === null || t === '') return stamp(new Date());
  if (typeof t === 'number' || /^\d{9,11}$/.test(String(t))) return stamp(new Date(Number(t) * 1000));
  const d = new Date(String(t));
  if (!isNaN(d) && /[TZ+]/.test(String(t))) return stamp(d);
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(t));
  return m ? m[1] + '-' + m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5] + ':' + (m[6] || '00') : stamp(new Date());
}

/* ---------------- storing an event: attendance + automations ---------------- */
const recent = new Map();                         // camera|code -> last time (noise filter for motion-type events)

async function findEmployee(db, personId) {
  if (!personId) return null;
  const id = String(personId).trim();
  return (await db.find('employees', { device_user_id: id })) || (await db.find('employees', { code: id }));
}

async function recordAttendance(db, cam, emp, direction, t, method, dedupeMin) {
  const recentLogs = await db.list('attendance_logs', { employee_id: emp.id, punch_date: t.slice(0, 10) }, '"punch_time" DESC');
  const tMs = Date.parse(t.replace(' ', 'T'));
  const dup = recentLogs.find(l => Math.abs(tMs - Date.parse(String(l.punch_time).replace(' ', 'T'))) < (Number(dedupeMin) || 0) * 60e3 &&
    (l.direction === direction || direction === 'auto' || l.direction === 'auto'));
  if (dup) return 'Repeat within ' + (Number(dedupeMin) || 0) + ' min, not counted';
  try {
    await db.insert('attendance_logs', {
      employee_id: emp.id, device_user_id: emp.device_user_id || emp.code, punch_time: t, punch_date: t.slice(0, 10),
      direction, method: ['face', 'card', 'fingerprint', 'password'].includes(method) ? method : 'face', camera_id: cam.id,
      note: 'Camera: ' + cam.name, created_by: 'camera', created_at: nowIso(), updated_at: nowIso(),
    });
  } catch (e) { if (e.kind === 'unique') return 'Already recorded'; throw e; }
  return (direction === 'auto' ? 'Punch' : direction.toUpperCase()) + ' recorded ' + t.slice(11, 16);
}

/* ---------------- which way a recognised person went (programmable per camera) ----------------
   entry -> IN, exit -> OUT; both ways -> one of:
     device     what the reader / terminal reports (optionally swapped, for a reader mounted the other way)
     line       the latest crossing of this camera's attendance line (drawn in Smart rules), within a few seconds
     time       IN before the change-over time, OUT after
     alternate  the person's first pass of the day IN, the next OUT, and so on */
const crossings = new Map();                      // camera id -> { dir: 'in'|'out', at: ms }
const inWindow = (minute, fromS, toS) => { const from = toMin(fromS) ?? 0, to = toMin(toS) ?? 1439; return from <= to ? minute >= from && minute <= to : minute >= from || minute <= to; };
const flip = (d) => d === 'in' ? 'out' : d === 'out' ? 'in' : d;

function lineDir(cam, cross) {
  if (cross !== 'a_to_b' && cross !== 'b_to_a') return null;
  return cross === (cam.line_in_dir || 'a_to_b') ? 'in' : 'out';
}

async function resolveDirection(db, cam, ev, emp, t) {
  const role = cam.attendance_role || 'none';
  if (role === 'entry') return 'in';
  if (role === 'exit') return 'out';
  if (role !== 'both') return null;
  const src = cam.direction_source || 'device';
  if (src === 'line') {
    const c = crossings.get(cam.id);
    const win = Math.max(1, Number(cam.line_window_sec) || 8) * 1000;
    if (c && Date.now() - c.at <= win) return c.dir;
    return ev.cross ? lineDir(cam, ev.cross) : null;
  }
  if (src === 'time') return toMin(t.slice(11, 16)) < (toMin(cam.switch_time) ?? 720) ? 'in' : 'out';
  if (src === 'alternate') {
    if (!emp) return null;
    const logs = await db.list('attendance_logs', { employee_id: emp.id, punch_date: t.slice(0, 10) }, '"punch_time" DESC');
    const last = logs.find(l => l.direction === 'in' || l.direction === 'out');
    return last && last.direction === 'in' ? 'out' : 'in';
  }
  const d = ev.direction === 'in' || ev.direction === 'out' ? ev.direction : null;
  return d && on(cam.swap_direction) ? flip(d) : d;
}

/* ev: normalised event. ctx: { nextNumber, by, slug } */
async function ingestEvent(db, cam, ev, ctx = {}) {
  if (ev.state === 'stop') return null;
  const category = ev.category && CAT_LABEL[ev.category] ? ev.category : classify(ev.code || '');
  const tog = CAT_TOGGLE[category];
  if (tog && cam[tog] !== undefined && cam[tog] !== '' && !on(cam[tog])) return null;          // family switched off on this camera
  if (['motion', 'human', 'activity'].includes(category) && !ctx.force) {
    const key = cam.id + '|' + ev.code, last = recent.get(key) || 0;
    if (Date.now() - last < 15000) return null;
    recent.set(key, Date.now());
  }
  const t = eventTime(ev.time);

  /* intercom: SIP registration is a state of the terminal, calls ring SOP */
  if (category === 'call') {
    if (CALL_NOISE.test(String(ev.code || ''))) return null;
    if (/^SIPRegist/i.test(String(ev.code || ''))) {
      const status = ev.sip_ok === false ? 'failed' : 'registered';
      const changed = cam.sip_status !== status;
      await db.update('cameras', cam.id, { sip_status: status, sip_checked_at: nowIso(),
        sip_detail: ((status === 'registered' ? 'Registered with its SIP server' : 'Could not register with its SIP server') + (ev.sip_detail ? ' · ' + ev.sip_detail : '')).slice(0, 300), updated_at: nowIso() });
      if (!changed && !ctx.force) return null;                // the device repeats this every few minutes: log changes only
      ev.attributes = (status === 'registered' ? 'SIP registration OK' : 'SIP registration FAILED') + (ev.sip_detail ? ' · ' + ev.sip_detail : '');
    } else if (ev.via !== 'intercom' && ctx.slug) {
      try { await require('./intercom').deviceEvent(db, ctx.slug, cam, ev); } catch (e) { /* ringing is best effort */ }
    }
  }

  /* a line crossing remembered for the attendance direction of the next recognised face */
  const lineRule = ['intrusion'].includes(category) && ev.cross ? await attendanceLine(db, cam, ev) : null;
  if (lineRule) { const d = lineDir(cam, ev.cross); if (d) { crossings.set(cam.id, { dir: d, at: Date.now() }); ev.direction = d; } }

  const emp = category === 'call' ? null : await findEmployee(db, ev.person_id);
  let severity = 'info';
  if (['intrusion', 'behavior'].includes(category) && !lineRule) severity = 'warning';
  if (category === 'occupancy' && cam.occupancy_limit && Number(ev.people_count) > Number(cam.occupancy_limit)) severity = 'warning';
  if (category === 'access' && ev.success === false) severity = 'warning';
  if (category === 'face_id' && !emp && ev.person_id) severity = 'warning';
  if (category === 'call' && (/^(CallNoAnswered|NoAnswerCall)$/i.test(ev.code) || ev.sip_ok === false)) severity = 'warning';

  /* automatic attendance from entrance / exit cameras */
  let attendance = '';
  let direction = ev.direction;
  const role = cam.attendance_role || 'none';
  if (role !== 'none' && ['face_id', 'access', 'face'].includes(category) && ev.success !== false && (emp || ev.person_id)) {
    direction = (await resolveDirection(db, cam, ev, emp, t)) || undefined;
    if (emp) {
      if (!inWindow(toMin(t.slice(11, 16)), cam.attendance_from, cam.attendance_to)) attendance = 'Outside attendance hours (' + (cam.attendance_from || '00:00') + '-' + (cam.attendance_to || '23:59') + ')';
      else attendance = await recordAttendance(db, cam, emp, direction || 'auto', t, ev.method, cam.dedupe_min);
    }
  }

  const row = {
    id: uid(), event_time: t, event_date: t.slice(0, 10), camera_id: cam.id, category, code: String(ev.code || CAT_LABEL[category]).slice(0, 80),
    severity, state: ev.state || 'pulse', person_id: ev.person_id == null ? null : String(ev.person_id).slice(0, 60),
    employee_id: emp ? emp.id : null, person_name: (emp && emp.name) || (ev.person_name ? String(ev.person_name).slice(0, 80) : null),
    direction: direction === 'in' || direction === 'out' ? direction : 'none', people_count: ev.people_count === undefined || ev.people_count === '' ? null : Number(ev.people_count) || 0,
    confidence: ev.confidence === undefined || ev.confidence === '' ? null : Number(ev.confidence) || 0,
    attributes: ev.attributes ? String(ev.attributes).slice(0, 300) : (ev.rule_name ? 'Rule: ' + String(ev.rule_name).slice(0, 80) : null), attendance: attendance || null,
    acknowledged: severity === 'info', details: ev.raw ? String(ev.raw).slice(0, 4000) : null,
    created_by: ctx.by || 'camera', created_at: nowIso(), updated_at: nowIso(),
  };
  await db.insert('camera_events', row);
  row.rule_name = ev.rule_name || '';
  row.cross = ev.cross || '';
  const ran = await runRules(db, cam, row, emp, ctx);
  const linked = await runLinkage(db, cam, row, emp, ctx);
  for (const x of linked) ran.push(x);
  if (linked.alert) ran.alert = true;
  if (ran.length || ran.alert) {
    await db.update('camera_events', row.id, { automations: ran.join(' · ').slice(0, 500) || null,
      ...(ran.alert ? { severity: 'critical', acknowledged: false } : {}), ...(ran.attendance ? { attendance: ran.attendance } : {}) });
  }
  return db.get('camera_events', row.id);
}

/* the smart rule (Security → Smart rules) an event came from: by the rule name the device sends, else by type */
const RULE_CODE = { tripwire: /CrossLine|Tripwire|LineDetection/i, intrusion: /CrossRegion|Intrusion|FieldDetection|regionEntrance|regionExiting/i,
  loitering: /Wander|Loiter/i, abandoned: /LeftDetection|Abandon|unattendedBaggage/i, missing: /TakenAway|ObjectRemoval|attendedBaggage/i,
  parking: /Parking/i, crowd: /Rioter|Gather|Crowd/i, people_count: /NumberStat|ManNum|PeopleCount/i, face_detect: /^FaceDetection/i,
  motion: /VideoMotion|SmartMotion|^Motion|VMD/i, tamper: /VideoBlind|Tamper|Blind|VideoAbnormal/i };
async function rulesFor(db, cam, ev) {
  let list = [];
  try { list = (await db.list('camera_rules', { camera_id: cam.id })).filter(r => on(r.active)); } catch (e) { return []; }
  if (!list.length) return [];
  const byName = ev.rule_name ? list.filter(r => String(r.name).trim().toLowerCase() === String(ev.rule_name).trim().toLowerCase()) : [];
  if (byName.length) return byName;
  const byType = list.filter(r => RULE_CODE[r.type] && RULE_CODE[r.type].test(String(ev.code || '')));
  return byType.length === 1 || !ev.rule_name ? byType.slice(0, 1) : [];
}
async function attendanceLine(db, cam, ev) {
  if ((cam.attendance_role || 'none') !== 'both' || cam.direction_source !== 'line') return null;
  if (!/CrossLine|Tripwire|LineDetection/i.test(String(ev.code || ''))) return null;
  const rs = (await rulesFor(db, cam, ev)).filter(r => on(r.attendance_line));
  if (rs.length) return rs[0];
  /* no rule marked: any line crossing on this camera counts, when the camera has no smart rules at all */
  const any = await db.list('camera_rules', { camera_id: cam.id }).catch(() => []);
  return any.some(r => on(r.attendance_line)) ? null : { name: 'line' };
}

/* what a smart rule says SOP should do when it fires */
async function runLinkage(db, cam, ev, emp, ctx) {
  const done = [];
  const rules = await rulesFor(db, cam, ev);
  for (const r of rules) {
    if (r.last_fired_at && Date.now() - Date.parse(r.last_fired_at) < (Number(r.cooldown_sec) || 0) * 1000) { continue; }
    const acts = [];
    if (on(r.sop_alert)) acts.push({ action: 'alert' });
    if (on(r.sop_ring)) acts.push({ action: 'ring' });
    if (r.sop_door === 'open' || r.sop_door === 'close') acts.push({ action: r.sop_door + '_door', target_camera_id: r.sop_door_camera_id });
    if (on(r.sop_ticket)) acts.push({ action: 'ticket' });
    if (r.sop_webhook) acts.push({ action: 'webhook', webhook_url: r.sop_webhook });
    for (const a of acts) {
      const res = await runAction(db, cam, ev, emp, ctx, { ...a, name: r.name }, done);
      done.push(r.name + ': ' + res);
    }
    await db.update('camera_rules', r.id, { fired_count: (Number(r.fired_count) || 0) + 1, last_fired_at: nowIso(), updated_at: nowIso() }).catch(() => {});
  }
  return done;
}

async function alarmOut(db, cam, n, secs) {
  const ch = Math.max(1, Number(n) || 1), hold = Math.max(1, Math.min(600, Number(secs) || 10));
  if (isDemo(cam)) return 'alarm output ' + ch + ' on for ' + hold + ' s (demo)';
  if (cam.protocol === 'webhook') return 'this device only pushes events';
  if (isHik(cam)) {
    const put = (st) => call(cam, 'PUT', '/ISAPI/System/IO/outputs/' + ch + '/trigger', { headers: { 'content-type': 'application/xml' },
      body: '<IOPortData version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema"><outputState>' + st + '</outputState></IOPortData>' });
    await put('high');
    setTimeout(() => put('low').catch(() => {}), hold * 1000).unref();
  } else {
    await setConfig(cam, { values: { ['AlarmOut[' + (ch - 1) + '].Mode']: '1' } });
    setTimeout(() => setConfig(cam, { values: { ['AlarmOut[' + (ch - 1) + '].Mode']: '0' } }).catch(() => {}), hold * 1000).unref();
  }
  return 'alarm output ' + ch + ' on for ' + hold + ' s';
}

/* one action of an automation or a smart rule; `done` collects flags for the event row */
async function runAction(db, cam, ev, emp, ctx, r, done) {
  const t = ev.event_time;
  try {
    const target = r.target_camera_id ? (await db.get('cameras', r.target_camera_id)) || cam : cam;
    if (r.action === 'open_door' || r.action === 'close_door') return (await door(db, target, r.action === 'open_door' ? 'open' : 'close', 'Rule: ' + r.name)).message;
    if (r.action === 'attendance_in' || r.action === 'attendance_out') {
      if (!emp) return 'no employee recognised';
      const res = await recordAttendance(db, cam, emp, r.action === 'attendance_in' ? 'in' : 'out', t, 'face', cam.dedupe_min || 3);
      done.attendance = res; return res;
    }
    if (r.action === 'alert') { done.alert = true; return 'alert raised'; }
    if (r.action === 'ring') {
      if (!ctx.slug) return 'no screen to ring';
      require('./intercom').ring(ctx.slug, { camera_id: cam.id, camera: cam.name, title: (CAT_LABEL[ev.category] || ev.code) + ' · ' + cam.name,
        detail: [ev.person_name, ev.attributes, r.name].filter(Boolean).join(' · '), severity: ev.severity === 'info' ? 'warning' : ev.severity, event_id: ev.id });
      return 'SOP screens ringing';
    }
    if (r.action === 'alarm_out') return await alarmOut(db, target, r.alarm_channel, r.alarm_sec);
    if (r.action === 'call') {
      if (!ctx.slug) return 'no SIP account';
      const c = await require('./intercom').dial(ctx.slug, db, target, 'Rule: ' + r.name);
      return 'calling ' + target.name + ' (' + c.via + ')';
    }
    if (r.action === 'ticket') {
      const number = ctx.nextNumber ? await ctx.nextNumber(db, 'TK') : 'TK-' + Date.now();
      await db.insert('service_tickets', { number, subject: CAT_LABEL[ev.category] + ' on ' + cam.name + (ev.person_name ? ' · ' + ev.person_name : ''),
        status: 'open', priority: ev.severity === 'info' ? 'normal' : 'high', category: 'inspection', site: cam.location || '', reported_at: t.slice(0, 10),
        description: 'Raised automatically by rule "' + r.name + '" from event ' + ev.code + ' at ' + t + '.', created_by: 'automation', created_at: nowIso(), updated_at: nowIso() });
      return 'ticket ' + number;
    }
    if (r.action === 'webhook') {
      if (!/^https?:\/\//i.test(r.webhook_url || '')) return 'no webhook URL';
      await postJson(r.webhook_url, { rule: r.name, camera: cam.name, event: { ...ev, details: undefined } });
      return 'webhook sent';
    }
    return 'nothing to do';
  } catch (e) { return 'failed: ' + e.message; }
}

async function runRules(db, cam, ev, emp, ctx) {
  const done = [];
  const rules = (await db.list('automation_rules')).filter(r => on(r.active));
  const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const t = ev.event_time;
  const dow = DAYS[new Date(t.slice(0, 10) + 'T12:00:00').getDay()];
  const minute = toMin(t.slice(11, 16));
  for (const r of rules) {
    if (r.trigger !== 'any' && r.trigger !== ev.category) continue;
    if (r.camera_id && r.camera_id !== cam.id) continue;
    if (r.code_contains && !String(ev.code).toLowerCase().includes(r.code_contains.toLowerCase())) continue;
    if (r.rule_contains && !String(ev.rule_name || ev.attributes || '').toLowerCase().includes(r.rule_contains.toLowerCase())) continue;
    if (r.direction_is && r.direction_is !== 'any' && ev.direction !== r.direction_is) continue;
    if (r.known_person === 'employee' && !emp) continue;
    if (r.known_person === 'stranger' && (emp || !['face', 'face_id', 'human', 'access'].includes(ev.category))) continue;
    if (r.min_count && !(Number(ev.people_count) >= Number(r.min_count))) continue;
    const days = String(r.days || '').toLowerCase().split(/[ ,;]+/).map(s => s.slice(0, 3)).filter(Boolean);
    if (days.length && !days.includes(dow)) continue;
    if (!inWindow(minute, r.from_time, r.to_time)) continue;
    if (r.last_fired_at && Date.now() - Date.parse(r.last_fired_at) < (Number(r.cooldown_sec) || 0) * 1000) continue;
    done.push(r.name + ': ' + await runAction(db, cam, ev, emp, ctx, r, done));
    await db.update('automation_rules', r.id, { fired_count: (Number(r.fired_count) || 0) + 1, last_fired_at: nowIso(), updated_at: nowIso() });
  }
  return done;
}

function postJson(url, obj) {
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? https : http;
  const body = JSON.stringify(obj);
  return new Promise((resolve, reject) => {
    const req = lib.request({ host: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, timeout: 5000 }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('timeout', () => req.destroy(new Error('no answer')));
    req.on('error', reject);
    req.end(body);
  });
}

/* ---------------- simulated events (demo cameras, and for testing rules) ---------------- */
async function simulate(db, cam, category, ctx) {
  const emps = (await db.list('employees')).filter(e => e.status !== 'inactive' && e.device_user_id);
  const cats = Object.keys(CAT_TOGGLE);
  const cat = CAT_LABEL[category] ? category : cats[Math.floor(Math.random() * cats.length)];
  const emp = emps.length ? emps[Math.floor(Math.random() * emps.length)] : null;
  const CODE = { face: 'FaceDetection', behavior: 'WanderDetection', intrusion: 'CrossRegionDetection', motion: 'VideoMotion', activity: 'LeftDetection',
    occupancy: 'ManNumDetection', face_id: 'FaceRecognition', human: 'SmartMotionHuman', access: 'AccessControl', system: 'VideoBlind', call: 'Invite' };
  if (category === 'call') {
    /* a door-station call: demo cameras ring with a chime; real devices go through the same path as their Invite event */
    if (!ctx.slug) bad('Calls need a signed-in company.');
    const ic = require('./intercom');
    if (isDemo(cam)) { await ic.demoRing(db, ctx.slug, cam); return { ok: true, message: 'Calling SOP from ' + cam.name + ' (demo): answer on the pop-up.' }; }
    await ingestEvent(db, cam, { code: 'Invite', category: 'call', state: 'pulse', attributes: 'Simulated call' }, { ...ctx, force: true });
    return { ok: true, message: cam.name + ' is ringing SOP (simulated device call).' };
  }
  if (category === 'sip') {
    const ok = Math.random() < 0.8;
    const row = await ingestEvent(db, cam, { code: 'SIPRegisterResult', category: 'call', state: 'pulse', sip_ok: ok, sip_detail: ok ? '' : 'Code: 401' }, { ...ctx, force: true });
    return { ok: true, event: row, message: 'SIP registration ' + (ok ? 'OK' : 'failed') + ' reported by ' + cam.name };
  }
  const ev = { code: CODE[cat], category: cat, state: 'pulse', method: 'face', success: true };
  /* attendance by line crossing: a person crosses the line, then the face is recognised */
  if ((cat === 'face_id' || cat === 'access') && cam.attendance_role === 'both' && cam.direction_source === 'line') {
    const line = (await db.list('camera_rules', { camera_id: cam.id }).catch(() => [])).find(r => on(r.attendance_line));
    await ingestEvent(db, cam, { code: 'CrossLineDetection', state: 'pulse', rule_name: line ? line.name : undefined, cross: Math.random() < 0.5 ? 'a_to_b' : 'b_to_a' }, { ...ctx, force: true });
  }
  if (cat === 'face_id' || cat === 'access') {
    if (emp) { ev.person_id = emp.device_user_id; ev.person_name = emp.name; ev.confidence = 86 + Math.round(Math.random() * 12); }
    else { ev.person_id = '9' + Math.floor(Math.random() * 900 + 100); ev.confidence = 0; }
    ev.direction = Math.random() < .5 ? 'in' : 'out';
  }
  if (cat === 'face' || cat === 'face_id') ev.attributes = 'Age: ' + (24 + Math.floor(Math.random() * 30)) + ', Gender: ' + (Math.random() < .7 ? 'Male' : 'Female') + ', Mask: no, Glasses: ' + (Math.random() < .3 ? 'yes' : 'no');
  if (cat === 'occupancy') ev.people_count = Math.floor(Math.random() * 18) + 1;
  if (cat === 'human') ev.attributes = 'Coat: ' + ['blue', 'white', 'black', 'grey'][Math.floor(Math.random() * 4)];
  const row = await ingestEvent(db, cam, ev, { ...ctx, force: true });
  return { ok: true, event: row, message: CAT_LABEL[cat] + ' simulated on ' + cam.name + (row && row.attendance ? ' · ' + row.attendance : '') + (row && row.automations ? ' · ' + row.automations : '') };
}

/* ---------------- live listeners (one per camera that reports events) ---------------- */
const listeners = new Map();          // key -> { sig, req, alive, since }
function sigOf(cam) { return [cam.protocol, cam.ip_address, cam.port, cam.use_https, cam.username, md5(String(cam.password || '')), cam.channel].join('|'); }

async function startListener(key, co, db, cam, ctx, log) {
  const entry = { sig: sigOf(cam), alive: true, since: Date.now(), req: null };
  listeners.set(key, entry);
  try {
    const r = await call(cam, 'GET', paths(cam).events, { stream: true, timeout: 90000, headers: { connection: 'keep-alive' } });
    entry.req = r.req;
    await db.update('cameras', cam.id, { last_seen_at: nowIso(), last_result: 'Listening for events', updated_at: nowIso() }).catch(() => {});
    let buf = '';
    r.res.setEncoding('utf8');
    r.res.on('data', async (chunk) => {
      buf += chunk;
      let events = [];
      if (isHik(cam)) {
        const parts = buf.split(/<\/EventNotificationAlert>/i);
        buf = parts.pop();
        events = parts.map(p => p.slice(p.search(/<EventNotificationAlert/i))).filter(p => /<EventNotificationAlert/i.test(p)).map(p => fromHik(p + '</EventNotificationAlert>'))
          .filter(e => !(e.code === 'videoloss' && e.state === 'stop'));
      } else {
        [events, buf] = parseDahuaChunk(buf);
      }
      for (const ev of events) {
        try { const fresh = (await db.get('cameras', cam.id)) || cam; await ingestEvent(db, fresh, ev, ctx); }
        catch (e) { log('  camera event ' + co.slug + '/' + cam.name + ': ' + e.message); }
      }
    });
    const end = (why) => { if (!entry.alive) return; entry.alive = false; db.update('cameras', cam.id, { last_result: 'Event stream closed: ' + why, updated_at: nowIso() }).catch(() => {}); };
    r.res.on('end', () => end('the camera ended it'));
    r.res.on('error', (e) => end(e.message));
    r.req.on('error', (e) => end(e.message));
  } catch (e) {
    entry.alive = false;
    await db.update('cameras', cam.id, { last_result: 'Event stream failed: ' + e.message, updated_at: nowIso() }).catch(() => {});
  }
}

/* called every minute: start new listeners, restart dropped ones (after a pause), stop removed ones */
async function syncListeners(companies, ctxFor, log) {
  const wanted = new Set();
  for (const { co, db } of companies) {
    let cams = [];
    try { cams = await db.list('cameras'); } catch (e) { continue; }
    for (const cam of cams) {
      if (cam.status !== 'active' || !on(cam.listen_events) || !['dahua_http', 'hik_isapi'].includes(cam.protocol) || !cam.ip_address) continue;
      const key = co.slug + '/' + cam.id;
      wanted.add(key);
      const ex = listeners.get(key);
      if (ex && ex.sig === sigOf(cam) && (ex.alive || Date.now() - ex.since < 60e3)) continue;
      if (ex && ex.req) try { ex.req.destroy(); } catch (e) {}
      startListener(key, co, db, cam, { ...ctxFor(db), slug: co.slug }, log);
    }
  }
  for (const [key, ex] of listeners) if (!wanted.has(key)) { if (ex.req) try { ex.req.destroy(); } catch (e) {} listeners.delete(key); }
}
const listenerState = () => Object.fromEntries([...listeners].map(([k, v]) => [k.split('/')[1], v.alive]));

/* ---------------- reports ---------------- */
const publicCam = (c, live) => ({ id: c.id, name: c.name, kind: c.kind, brand: c.brand, protocol: c.protocol, status: c.status, location: c.location, zone: c.zone,
  has_door: on(c.has_door) || c.kind === 'face_terminal', door_channel: c.door_channel, attendance_role: c.attendance_role, refresh_sec: Number(c.refresh_sec) || 2,
  show_on_dashboard: on(c.show_on_dashboard), last_seen_at: c.last_seen_at, last_result: c.last_result, stream_url: c.stream_url,
  listening: live[c.id] === true, demo: isDemo(c),
  live: require('./streams').plan(c), grid_stream: c.grid_stream || 'sub', full_stream: c.full_stream || 'main', transcode: c.transcode || 'auto',
  attendance_from: c.attendance_from || '', attendance_to: c.attendance_to || '', occupancy_limit: c.occupancy_limit == null ? null : Number(c.occupancy_limit),
  direction_source: c.direction_source || 'device', line_in_dir: c.line_in_dir || 'a_to_b', switch_time: c.switch_time || '',
  side_a: c.side_a_label || 'Outside', side_b: c.side_b_label || 'Inside', sip_extension: c.sip_extension || '', sip_status: c.sip_status || 'unknown',
  sip_detail: c.sip_detail || '', sip_checked_at: c.sip_checked_at || '', channel: Number(c.channel) || 1,
  talk: isDemo(c) || c.protocol === 'dahua_http',
  ai: Object.fromEntries(Object.entries(CAT_TOGGLE).map(([cat, f]) => [cat, c[f] === undefined || c[f] === null || c[f] === '' ? true : on(c[f])])) });

const evOut = (e, names) => ({ id: e.id, event_time: String(e.event_time), camera: names[e.camera_id] || '', camera_id: e.camera_id, category: e.category, category_label: CAT_LABEL[e.category] || e.category,
  code: e.code, severity: e.severity, person_name: e.person_name, employee_id: e.employee_id, direction: e.direction, people_count: e.people_count,
  confidence: e.confidence, attendance: e.attendance, automations: e.automations, acknowledged: e.acknowledged === '1' });

/* which way a person went past an attendance camera: entrance = IN, exit = OUT, both ways = what the device reported */
function passDirection(cam, e) {
  const role = cam.attendance_role || 'none';
  if (role === 'none' || !['face_id', 'access', 'face'].includes(e.category)) return null;
  /* a passage needs a person: a recognised employee or an unknown face the device gave an ID to.
     Door commands, door-open-by-rule and face boxes without an ID are not people going past */
  if (!e.employee_id && !e.person_id) return null;
  if (/^Remote(Open|Close)Door$/.test(String(e.code || ''))) return null;
  if (role === 'entry') return 'in';
  if (role === 'exit') return 'out';
  return e.direction === 'in' || e.direction === 'out' ? e.direction : null;
}

/* today's traffic: IN / OUT per attendance camera, who is inside now, and what the AI saw per camera */
function flowOf(cams, rawCams, todays) {
  const byCam = Object.fromEntries(rawCams.map(c => [c.id, c]));
  const names = Object.fromEntries(cams.map(c => [c.id, c.name]));
  const cutoff = stamp(new Date(Date.now() - 30 * 60e3));
  const per = {};
  const lastDir = new Map();                      // person -> { dir, t, name }
  const seen = new Map();                         // camera|person|dir -> last time counted
  const asc = [...todays].sort((a, b) => String(a.event_time).localeCompare(String(b.event_time)));
  for (const c of cams) per[c.id] = { in: 0, out: 0, strangers: 0, people: 0, passes: [], ai: {}, occupancy: null, last: null };
  for (const e of asc) {
    const f = per[e.camera_id], cam = byCam[e.camera_id];
    if (!f || !cam) continue;
    f.ai[e.category] = (f.ai[e.category] || 0) + 1;
    f.last = { t: String(e.event_time).slice(11, 19), category: e.category, label: CAT_LABEL[e.category] || e.category, code: e.code, severity: e.severity, person: e.person_name || '', id: e.id };
    if (e.category === 'occupancy' && e.people_count != null && String(e.event_time) >= cutoff) f.occupancy = Number(e.people_count);
    const dir = passDirection(cam, e);
    if (!dir) continue;
    const who = e.employee_id || (e.person_id ? 'p:' + e.person_id : null);
    /* a terminal often reports one passage twice (face seen + face matched, or face + door): count it once */
    if (who) {
      const k = cam.id + '|' + who + '|' + dir, tm = Date.parse(String(e.event_time).replace(' ', 'T'));
      const prev = seen.get(k);
      seen.set(k, tm);
      if (prev && tm - prev < Math.max(1, Number(cam.dedupe_min) || 3) * 60e3) continue;
    }
    f[dir]++;
    if (!e.employee_id) f.strangers++;
    if (who) lastDir.set(who, { dir, t: String(e.event_time), name: e.person_name || '' });
    f.passes.push({ id: e.id, t: String(e.event_time).slice(11, 19), dir, name: e.person_name || 'Unknown person', known: !!e.employee_id,
      attendance: e.attendance || '', confidence: e.confidence });
  }
  for (const f of Object.values(per)) {
    f.people = new Set(f.passes.filter(p => p.known).map(p => p.name)).size;
    f.passes = f.passes.slice(-12).reverse();
  }
  const inside = [...lastDir.values()].filter(x => x.dir === 'in').sort((a, b) => b.t.localeCompare(a.t));
  const att = cams.filter(c => c.attendance_role && c.attendance_role !== 'none');
  return {
    cameras: per,
    total: { in: att.reduce((s, c) => s + per[c.id].in, 0), out: att.reduce((s, c) => s + per[c.id].out, 0), inside: inside.length,
      inside_names: inside.slice(0, 30).map(x => ({ name: x.name || 'Unknown person', since: x.t.slice(11, 16) })) },
    names,
  };
}

async function liveView(db, limit) {
  const live = listenerState();
  const raw = (await db.list('cameras', {}, '"name"')).filter(c => c.status === 'active');
  const cams = raw.map(c => publicCam(c, live));
  const names = Object.fromEntries(cams.map(c => [c.id, c.name]));
  const events = (await db.list('camera_events', {}, '"event_time" DESC LIMIT ' + (Number(limit) || 30))).map(e => evOut(e, names));
  const alerts = await db.count('camera_events', { acknowledged: false });
  const todays = await db.list('camera_events', { event_date: stamp(new Date()).slice(0, 10) });
  const flow = flowOf(cams, raw, todays);
  delete flow.names;
  return { cameras: cams, events, alerts, flow, server_time: stamp(new Date()) };
}

async function analytics(db, days) {
  days = Math.min(90, Math.max(1, Number(days) || 7));
  const today = stamp(new Date()).slice(0, 10);
  const from = stamp(new Date(Date.now() - (days - 1) * 864e5)).slice(0, 10);
  const rows = await db.query('SELECT * FROM ' + db.table('camera_events') + ' WHERE "event_date" >= ?', [from]);
  const ev = rows.map(r => ({ ...r, event_date: r.event_date instanceof Date ? stamp(r.event_date).slice(0, 10) : String(r.event_date).slice(0, 10), event_time: String(r.event_time) }));
  const cams = await db.list('cameras');
  const camName = Object.fromEntries(cams.map(c => [c.id, c.name]));
  const dates = Array.from({ length: days }, (_, i) => stamp(new Date(Date.now() - (days - 1 - i) * 864e5)).slice(0, 10));
  const cats = Object.keys(CAT_LABEL);
  const byDay = dates.map(d => { const o = { date: d }; for (const c of cats) o[c] = ev.filter(e => e.event_date === d && e.category === c).length; return o; });
  const tod = ev.filter(e => e.event_date === today);
  const totals = Object.fromEntries(cats.map(c => [c, tod.filter(e => e.category === c).length]));
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, count: tod.filter(e => Number(e.event_time.slice(11, 13)) === h).length }));
  /* occupancy now: the latest count per camera in the last 30 minutes, summed by zone */
  const cutoff = stamp(new Date(Date.now() - 30 * 60e3));
  const latest = {};
  for (const e of ev.filter(x => x.category === 'occupancy' && x.event_time >= cutoff && x.people_count !== null)) {
    if (!latest[e.camera_id] || latest[e.camera_id].event_time < e.event_time) latest[e.camera_id] = e;
  }
  const zones = {};
  for (const [cid, e] of Object.entries(latest)) {
    const cam = cams.find(c => c.id === cid) || {};
    const z = cam.zone || cam.location || camName[cid] || 'Unzoned';
    zones[z] = zones[z] || { zone: z, people: 0, limit: 0, cameras: 0 };
    zones[z].people += Number(e.people_count) || 0; zones[z].limit += Number(cam.occupancy_limit) || 0; zones[z].cameras++;
  }
  const recog = tod.filter(e => ['face_id', 'access'].includes(e.category));
  const known = new Set(recog.filter(e => e.employee_id).map(e => e.employee_id));
  const strangers = tod.filter(e => ['face', 'face_id'].includes(e.category) && !e.employee_id).length;
  const autoAtt = (await db.query('SELECT COUNT(*) AS n FROM ' + db.table('attendance_logs') + ' WHERE "camera_id" IS NOT NULL AND "punch_date" = ?', [today]))[0];
  const byCamera = Object.values(tod.reduce((m, e) => { const k = e.camera_id || '-'; m[k] = m[k] || { camera: camName[e.camera_id] || '(removed)', count: 0, warnings: 0 }; m[k].count++; if (e.severity !== 'info') m[k].warnings++; return m; }, {}))
    .sort((a, b) => b.count - a.count);
  const attrs = {};
  for (const e of tod.filter(x => x.attributes)) for (const part of String(e.attributes).split(/,\s*|\s·\s/)) {
    const m = /^(Gender|Mask|Glasses|Age):\s*(.+)$/.exec(part.trim());
    if (!m) continue;
    let v = m[2].trim();
    if (m[1] === 'Age') { const a = Number(v); v = a < 25 ? 'under 25' : a < 40 ? '25-39' : a < 55 ? '40-54' : '55+'; }
    attrs[m[1]] = attrs[m[1]] || {}; attrs[m[1]][v] = (attrs[m[1]][v] || 0) + 1;
  }
  return { days, from, today, labels: CAT_LABEL, by_day: byDay, totals, hours, zones: Object.values(zones), by_camera: byCamera,
    faces: { recognised_people: known.size, recognitions: recog.length, strangers }, auto_attendance_today: Number(autoAtt && autoAtt.n) || 0,
    attributes: attrs, alerts_open: await db.count('camera_events', { acknowledged: false }),
    rules: (await db.list('automation_rules', {}, '"name"')).map(r => ({ id: r.id, name: r.name, active: on(r.active), trigger: r.trigger, action: r.action, fired_count: Number(r.fired_count) || 0, last_fired_at: r.last_fired_at })) };
}

module.exports = {
  CAT_LABEL, classify, test, snapshot, demoFrame, door, getConfig, setConfig, applyAi, ingestEvent, simulate,
  parseWebhook, parseDahuaChunk, fromDahua, fromHik, syncListeners, listenerState, liveView, analytics, streamUrl, isDemo,
  isHik, call, paths, kv, xmlTag, publicCam, flowOf, passDirection, send, authHeader,
  pushRule, readRules, testRule, validateRule, resolveDirection, alarmOut, RULE_TYPES: Object.keys(RULE_SIM_CODE),
};
