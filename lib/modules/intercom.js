'use strict';
/* Intercom: calls between door / face terminals and the people using SOP.

   Three ways a call reaches SOP:
     sip     SOP is a SIP extension (a "SIP account" in Security → Intercom). It registers with the
             same SIP server as the terminals (a PBX, the NVR or the main terminal acting as server),
             or, with no server, listens so a terminal can call this computer's IP directly. A terminal
             calling that number rings every SOP screen; answering sends 200 OK and the call's audio
             (G.711 over RTP) is bridged to the browser. SOP can also call a terminal (INVITE).
     device  The terminal reports its own calls on its event stream (Invite, HungupPhone, …) while it
             calls someone else (an indoor monitor, a phone). SOP rings too, and "Answer" talks to the
             terminal through its HTTP two-way audio (audio.cgi), next to the open-door button.
     demo    Demo terminals ring with a chime and echo the microphone back, to try everything without hardware.

   Audio to the browser:  GET  /call/<id>/audio   raw G.711 bytes (x-codec: pcma | pcmu), streamed
   Audio from the browser: POST /call/<id>/mic    G.711 bytes, about every 100 ms
   The picture during a call is the terminal's own live stream (the normal live player). */
const dgram = require('dgram');
const crypto = require('crypto');
const os = require('os');

const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
const nowIso = () => new Date().toISOString();
const rnd = (n) => crypto.randomBytes(n).toString('hex');
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const on = (v) => v === '1' || v === true || v === 1;
const sec = () => require('./security');
const err = (msg, status) => { const { DbError } = require('../store/repo'); return new DbError(msg, status || 400); };

/* ---------------- G.711 ---------------- */
const SILENCE = { pcma: 0xD5, pcmu: 0xFF };
const SEG_END = [0x1F, 0x3F, 0x7F, 0xFF, 0x1FF, 0x3FF, 0x7FF, 0xFFF];
function alaw(x) {                                  // -1..1 -> one A-law byte
  let v = Math.max(-32768, Math.min(32767, Math.round(x * 32767))) >> 3, mask;
  if (v >= 0) mask = 0xD5; else { mask = 0x55; v = -v - 1; }
  let seg = 0; while (seg < 8 && v > SEG_END[seg]) seg++;
  if (seg >= 8) return 0x7F ^ mask;
  return ((seg << 4) | ((seg < 2 ? v >> 1 : v >> seg) & 0x0F)) ^ mask;
}

/* ---------------- state per company ---------------- */
const companies = new Map();        // slug -> { uas: Map(accountId -> UA), calls: Map(id -> call), alarms: [] }
const co = (slug) => { let c = companies.get(slug); if (!c) { c = { uas: new Map(), calls: new Map(), alarms: [] }; companies.set(slug, c); } return c; };

/* ---------------- calls ---------------- */
function newCall(slug, db, o) {
  const call = {
    id: crypto.randomUUID(), slug, db, state: 'ringing', status: 'ringing', started: Date.now(), startedAt: stamp(new Date()),
    listeners: new Set(), mic: [], micBytes: 0, codec: 'pcma', doorOpened: false, ...o,
  };
  co(slug).calls.set(call.id, call);
  db.insert('intercom_calls', { id: call.id, started_at: call.startedAt, camera_id: call.camId || null, peer: String(call.peer || '').slice(0, 80),
    direction: call.direction, via: call.via, status: 'ringing', created_by: 'intercom', created_at: nowIso(), updated_at: nowIso() }).catch(() => {});
  return call;
}

function audioOut(call, buf) {
  for (const res of call.listeners) { try { res.write(buf); } catch (e) { call.listeners.delete(res); } }
}

function finish(call, status, note) {
  if (call.state === 'ended') return;
  const wasActive = call.state === 'active';
  call.state = 'ended'; call.status = status; call.endedAt = Date.now();
  for (const t of call.timers || []) clearTimeout(t);
  if (call.pump) clearInterval(call.pump);
  if (call.rtp) call.rtp.close();
  if (call.talkReq) { try { call.talkReq.destroy(); } catch (e) {} }
  if (call.listenReq) { try { call.listenReq.destroy(); } catch (e) {} }
  for (const res of call.listeners) { try { res.end(); } catch (e) {} }
  call.listeners.clear();
  const dur = wasActive && call.answeredAt ? Math.round((call.endedAt - call.answeredAt) / 1000) : null;
  call.db.update('intercom_calls', call.id, { status, ended_at: stamp(new Date()), duration_sec: dur, door_opened: call.doorOpened,
    ...(note ? { notes: String(note).slice(0, 200) } : {}), updated_at: nowIso() }).catch(() => {});
  /* keep it a little while, so every screen sees how it ended */
  setTimeout(() => co(call.slug).calls.delete(call.id), 20000).unref();
}

function markAnswered(call, by) {
  call.state = 'active'; call.status = 'answered'; call.answeredAt = Date.now(); call.answeredBy = by;
  call.db.update('intercom_calls', call.id, { status: 'answered', answered_by: by || '', updated_at: nowIso() }).catch(() => {});
}

const pub = (c) => ({ id: c.id, camera_id: c.camId || null, camera: c.camName || '', peer: c.peer || '', direction: c.direction, via: c.via,
  state: c.state, status: c.status, started_at: c.startedAt, answered_by: c.answeredBy || '', codec: c.codec,
  talk: c.via !== 'device' || !!c.camId, door: !!c.canDoor, door_opened: c.doorOpened, age: Math.round((Date.now() - c.started) / 1000),
  talk_sec: c.answeredAt ? Math.round(((c.endedAt || Date.now()) - c.answeredAt) / 1000) : 0, note: c.note || '' });

/* ---------------- alarm rings (automations: "ring SOP screens") ---------------- */
function ring(slug, a) {
  const c = co(slug);
  c.alarms.unshift({ id: crypto.randomUUID(), at: Date.now(), time: stamp(new Date()).slice(11, 19), ...a });
  c.alarms = c.alarms.filter(x => Date.now() - x.at < 120000).slice(0, 10);
}

function poll(slug) {
  const c = co(slug);
  c.alarms = c.alarms.filter(x => Date.now() - x.at < 120000);
  return {
    calls: [...c.calls.values()].map(pub),
    alarms: c.alarms.map(({ at, ...x }) => x),
    sip: [...c.uas.values()].map(u => ({ id: u.acc.id, name: u.acc.name, extension: u.acc.extension, server: u.acc.server || '', status: u.status, detail: u.detail, port: u.port })),
  };
}

const getCall = (slug, id) => {
  const call = co(slug).calls.get(id);
  if (!call) throw err('That call has ended.', 404);
  return call;
};

/* ---------------- browser audio ---------------- */
function listen(slug, id, req, res) {
  const call = getCall(slug, id);
  if (call.state === 'ended') throw err('That call has ended.', 410);
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-codec': call.codec, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  if (res.socket) res.socket.setNoDelay(true);
  res.write(Buffer.alloc(160, SILENCE[call.codec]));       // first bytes now: the browser knows the stream is open
  call.listeners.add(res);
  req.on('close', () => call.listeners.delete(res));
}

function mic(slug, id, buf) {
  const call = getCall(slug, id);
  if (call.state !== 'active') return { ok: false };
  if (call.via === 'demo') { demoEcho(call, buf); return { ok: true }; }
  if (call.talkReq) { try { call.talkReq.write(buf); } catch (e) { /* closed */ } return { ok: true }; }
  call.mic.push(buf); call.micBytes += buf.length;
  while (call.micBytes > 8000 && call.mic.length > 1) call.micBytes -= call.mic.shift().length;      // never more than 1 s behind
  return { ok: true };
}
function takeMic(call, n) {
  const out = Buffer.alloc(n, SILENCE[call.codec]);
  let got = 0;
  while (got < n && call.mic.length) {
    const b = call.mic[0], k = Math.min(n - got, b.length);
    b.copy(out, got, 0, k);
    got += k; call.micBytes -= k;
    if (k === b.length) call.mic.shift(); else call.mic[0] = b.subarray(k);
  }
  return out;
}

/* ---------------- SIP messages ---------------- */
const COMPACT = { v: 'via', f: 'from', t: 'to', i: 'call-id', m: 'contact', l: 'content-length', c: 'content-type', k: 'supported' };
function parseSip(buf) {
  const s = buf.toString('utf8');
  const cut = s.indexOf('\r\n\r\n');
  const head = cut < 0 ? s : s.slice(0, cut), body = cut < 0 ? '' : s.slice(cut + 4);
  const lines = head.split(/\r\n(?![ \t])/);
  const first = lines.shift() || '';
  const msg = { headers: {}, body };
  let m;
  if ((m = /^SIP\/2\.0 (\d{3}) ?(.*)$/.exec(first))) { msg.status = Number(m[1]); msg.reason = m[2]; }
  else if ((m = /^([A-Z]+) (\S+) SIP\/2\.0$/.exec(first))) { msg.method = m[1]; msg.uri = m[2]; }
  else return null;
  for (const l of lines) {
    const i = l.indexOf(':'); if (i < 1) continue;
    let k = l.slice(0, i).trim().toLowerCase(); k = COMPACT[k] || k;
    const v = l.slice(i + 1).trim().replace(/\r\n[ \t]+/g, ' ');
    (msg.headers[k] = msg.headers[k] || []).push(v);
  }
  /* several Via values may share one line */
  if (msg.headers.via) msg.headers.via = msg.headers.via.flatMap(v => v.split(/,(?=\s*SIP\/)/).map(x => x.trim()));
  msg.h = (k) => (msg.headers[k] || [])[0] || '';
  const cs = /^(\d+)\s+([A-Z]+)/.exec(msg.h('cseq'));
  msg.cseq = cs ? Number(cs[1]) : 0; msg.cseqMethod = cs ? cs[2] : '';
  return msg;
}
const tagOf = (h) => { const m = /;\s*tag=([^;>\s]+)/i.exec(h || ''); return m ? m[1] : ''; };
const uriOf = (h) => { const m = /<([^>]+)>/.exec(h || ''); return m ? m[1] : String(h || '').split(';')[0].trim(); };
const userOf = (h) => { const m = /sips?:([^@;>]+)@/.exec(uriOf(h)); return m ? decodeURIComponent(m[1]) : ''; };
const nameOf = (h) => { const m = /^\s*"([^"]*)"/.exec(h || '') || /^\s*([^<"]+?)\s*</.exec(h || ''); return m ? m[1].trim() : ''; };
const hostPort = (uri) => { const m = /sips?:(?:[^@]+@)?([^:;>]+)(?::(\d+))?/.exec(uri || ''); return m ? { host: m[1], port: Number(m[2]) || 5060 } : null; };
function build(first, headers, body) {
  const out = [first];
  for (const [k, v] of headers) if (v !== undefined && v !== null && v !== '') out.push(k + ': ' + v);
  const b = body || '';
  out.push((b ? 'Content-Type: application/sdp\r\n' : '') + 'Content-Length: ' + Buffer.byteLength(b));
  return Buffer.from(out.join('\r\n') + '\r\n\r\n' + b);
}

function parseSdp(s) {
  const o = { ip: '', media: [] };
  let cur = null;
  for (const line of String(s || '').split(/\r?\n/)) {
    if (line.startsWith('c=')) { const ip = line.split(' ')[2]; if (cur) cur.ip = ip; else o.ip = ip; }
    else if (line.startsWith('m=')) {
      const [kind, port, proto, ...fmts] = line.slice(2).split(' ');
      cur = { kind, port: Number(port), proto, fmts, rtpmap: {}, dir: 'sendrecv' }; o.media.push(cur);
    } else if (cur && line.startsWith('a=rtpmap:')) { const m = /^a=rtpmap:(\d+) ([^/]+)/.exec(line); if (m) cur.rtpmap[m[1]] = m[2].toLowerCase(); }
    else if (cur && /^a=(sendrecv|sendonly|recvonly|inactive)/.test(line)) cur.dir = line.slice(2).trim();
  }
  return o;
}
function sdpFor(ip, port, pt, dtmf, offer) {
  const lines = ['v=0', 'o=SOP ' + Date.now() + ' 1 IN IP4 ' + ip, 's=SOP', 'c=IN IP4 ' + ip, 't=0 0'];
  const audio = () => {
    const fmts = pt === null ? ['8', '0', '101'] : [String(pt)].concat(dtmf ? [String(dtmf)] : []);
    lines.push('m=audio ' + port + ' RTP/AVP ' + fmts.join(' '));
    for (const f of fmts) lines.push(f === '8' ? 'a=rtpmap:8 PCMA/8000' : f === '0' ? 'a=rtpmap:0 PCMU/8000' : 'a=rtpmap:' + f + ' telephone-event/8000\r\na=fmtp:' + f + ' 0-15');
    lines.push('a=ptime:20', 'a=sendrecv');
  };
  if (!offer) audio();
  else {
    let done = false;
    for (const m of offer.media) {
      if (m.kind === 'audio' && !done) { audio(); done = true; }
      else lines.push('m=' + m.kind + ' 0 ' + m.proto + ' ' + (m.fmts[0] || '0'));     // video and anything else: declined, the picture comes from the live stream
    }
  }
  return lines.join('\r\n') + '\r\n';
}

function digest(acc, method, uri, challenge) {
  const user = acc.auth_user || acc.extension, pass = acc.password || '';
  const get = (k) => { const m = new RegExp(k + '="?([^",]+)"?', 'i').exec(challenge); return m ? m[1] : ''; };
  const realm = get('realm'), nonce = get('nonce'), opaque = get('opaque'), algo = get('algorithm'), qop = /auth/.test(get('qop')) ? 'auth' : '';
  const nc = '00000001', cnonce = rnd(8);
  const ha1 = md5(user + ':' + realm + ':' + pass), ha2 = md5(method + ':' + uri);
  const resp = qop ? md5([ha1, nonce, nc, cnonce, qop, ha2].join(':')) : md5([ha1, nonce, ha2].join(':'));
  return 'Digest username="' + user + '", realm="' + realm + '", nonce="' + nonce + '", uri="' + uri + '", response="' + resp + '"' +
    (algo ? ', algorithm=' + algo : '') + (opaque ? ', opaque="' + opaque + '"' : '') + (qop ? ', qop=' + qop + ', nc=' + nc + ', cnonce="' + cnonce + '"' : '');
}

/* the local address that reaches `host` (for Contact and SDP) */
const ipCache = new Map();
function localIpFor(host) {
  if (ipCache.has(host)) return Promise.resolve(ipCache.get(host));
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const fallback = () => { const a = Object.values(os.networkInterfaces()).flat().find(n => n && n.family === 'IPv4' && !n.internal); return a ? a.address : '127.0.0.1'; };
    s.on('error', () => { try { s.close(); } catch (e) {} resolve(fallback()); });
    try {
      s.connect(5060, host, () => { let ip; try { ip = s.address().address; } catch (e) { ip = fallback(); } s.close(); if (ip === '0.0.0.0') ip = fallback(); ipCache.set(host, ip); resolve(ip); });
    } catch (e) { resolve(fallback()); }
  });
}

/* ---------------- RTP ---------------- */
class Rtp {
  constructor(call) { this.call = call; this.seq = crypto.randomInt(0, 65535); this.ts = crypto.randomInt(0, 2 ** 31); this.ssrc = crypto.randomInt(1, 2 ** 31); }
  async open(base) {
    for (let p = base; p < base + 400; p += 2) {
      const sock = dgram.createSocket('udp4');
      const ok = await new Promise((resolve) => { sock.once('error', () => resolve(false)); sock.bind(p, () => resolve(true)); });
      if (ok) { this.sock = sock; this.port = p; break; }
      try { sock.close(); } catch (e) {}
    }
    if (!this.sock) throw err('No free audio (RTP) port from ' + base + '.');
    this.sock.on('error', () => {});
    this.sock.on('message', (b, r) => this.onPacket(b, r));
    return this.port;
  }
  start(remoteIp, remotePort, pt, dtmfPt) {
    this.remote = { ip: remoteIp, port: remotePort }; this.pt = pt; this.dtmfPt = dtmfPt;
    const t0 = Date.now(); let sent = 0;
    this.timer = setInterval(() => {
      const due = Math.floor((Date.now() - t0) / 20) - sent;
      for (let i = 0; i < Math.min(due, 5); i++) this.send(takeMic(this.call, 160));
      sent += due;
    }, 20);
  }
  header(pt, marker, ts) {
    const h = Buffer.alloc(12);
    h[0] = 0x80; h[1] = (marker ? 0x80 : 0) | pt;
    h.writeUInt16BE(this.seq = (this.seq + 1) & 0xffff, 2); h.writeUInt32BE(ts >>> 0, 4); h.writeUInt32BE(this.ssrc, 8);
    return h;
  }
  send(payload) {
    if (!this.sock || !this.remote || !this.remote.port) return;
    this.ts = (this.ts + 160) >>> 0;
    this.sock.send(Buffer.concat([this.header(this.pt, false, this.ts), payload]), this.remote.port, this.remote.ip);
  }
  /* RFC 4733 telephone-event: the door code on terminals that open with a key press */
  dtmf(digits) {
    if (!this.dtmfPt || !this.sock) return false;
    const EV = { '*': 10, '#': 11, A: 12, B: 13, C: 14, D: 15 };
    let at = 0;
    for (const d of String(digits)) {
      const ev = EV[d.toUpperCase()] ?? Number(d);
      if (!(ev >= 0 && ev <= 15)) continue;
      const ts = (this.ts + 160) >>> 0;
      for (let i = 0; i < 6; i++) {
        setTimeout(() => {
          const end = i >= 3, dur = Math.min(i + 1, 4) * 160;
          const p = Buffer.from([ev, (end ? 0x80 : 0) | 10, dur >> 8, dur & 0xff]);
          this.sock && this.sock.send(Buffer.concat([this.header(this.dtmfPt, i === 0, ts), p]), this.remote.port, this.remote.ip);
        }, at + i * 20);
      }
      at += 300;
    }
    return true;
  }
  onPacket(b, r) {
    if (b.length < 12 || (b[0] >> 6) !== 2) return;
    if (!this.latched) { this.remote = { ip: r.address, port: r.port }; this.latched = true; }      // symmetric RTP: answer where it comes from
    const cc = b[0] & 0x0f, x = b[0] & 0x10, pt = b[1] & 0x7f;
    let off = 12 + cc * 4;
    if (x && b.length >= off + 4) off += 4 + b.readUInt16BE(off + 2) * 4;
    if (pt !== this.pt || off >= b.length) return;
    let end = b.length;
    if (b[0] & 0x20) end -= b[b.length - 1];
    audioOut(this.call, b.subarray(off, end));
  }
  close() { clearInterval(this.timer); if (this.sock) { try { this.sock.close(); } catch (e) {} this.sock = null; } }
}

/* ---------------- the SIP user agent (one per SIP account) ---------------- */
class UA {
  constructor(slug, db, acc, log) {
    Object.assign(this, { slug, db, acc, log, status: 'off', detail: '', tx: new Map(), dialogs: new Map(), cseq: 1, regCallId: rnd(10) + '@sop', tag: rnd(5) });
    this.sig = UA.sig(acc);
  }
  static sig(a) { return [a.server, a.server_port, a.extension, a.auth_user, md5(String(a.password || '')), a.local_port, a.expires, a.rtp_port].join('|'); }
  setStatus(status, detail) {
    this.status = status; this.detail = detail || '';
    this.db.update('sip_accounts', this.acc.id, { status, last_result: String(detail || '').slice(0, 300),
      ...(status === 'registered' ? { registered_at: nowIso() } : {}), updated_at: nowIso() }).catch(() => {});
  }
  async start() {
    this.port = Number(this.acc.local_port) || 5062;
    this.sock = dgram.createSocket('udp4');
    this.sock.on('message', (b, r) => { try { this.onMessage(b, r); } catch (e) { this.log('  sip ' + this.slug + ': ' + e.message); } });
    const bound = await new Promise((resolve) => {
      this.sock.once('error', (e) => resolve(e));
      this.sock.bind(this.port, '0.0.0.0', () => resolve(null));
    });
    if (bound) { this.setStatus('failed', 'Cannot use UDP port ' + this.port + ': ' + bound.message + '. Choose another local SIP port.'); this.sock = null; return; }
    this.sock.on('error', (e) => this.log('  sip ' + this.slug + ': ' + e.message));
    if (this.acc.server) this.register();
    else this.setStatus('listening', 'No SIP server: devices can call sip:' + (this.acc.extension || 'sop') + '@<this computer>:' + this.port);
  }
  stop() {
    if (this.regTimer) clearTimeout(this.regTimer);
    if (this.acc.server && this.status === 'registered') { try { this.register(0); } catch (e) {} }
    setTimeout(() => { if (this.sock) { try { this.sock.close(); } catch (e) {} this.sock = null; } }, 300).unref();
    for (const call of co(this.slug).calls.values()) if (call.ua === this && call.state !== 'ended') this.hangup(call, 'SIP account stopped');
  }
  server() { return { host: this.acc.server, port: Number(this.acc.server_port) || 5060 }; }
  out(buf, host, port) { if (this.sock) this.sock.send(buf, port, host); }

  /* client transaction: send, resend until a response arrives (UDP), hand responses to cb */
  request(buf, host, port, branch, cb, isInvite) {
    const t = { cb, tries: 0, done: false };
    this.tx.set(branch, t);
    const fire = () => {
      if (t.done || t.gotProvisional && isInvite) return;
      if (t.tries > 6) { t.done = true; this.tx.delete(branch); return cb({ status: 408, reason: 'No answer from ' + host + ':' + port, headers: {}, h: () => '' }); }
      this.out(buf, host, port); t.timer = setTimeout(fire, Math.min(4000, 500 * 2 ** t.tries++));
    };
    fire();
    return t;
  }
  async via(branch, host) {
    const ip = await localIpFor(host);
    return { ip, via: 'SIP/2.0/UDP ' + ip + ':' + this.port + ';branch=' + branch + ';rport' };
  }

  async register(expires) {
    if (this.regTimer) clearTimeout(this.regTimer);
    const exp = expires === undefined ? Math.max(60, Number(this.acc.expires) || 300) : expires;
    const { host, port } = this.server();
    const aor = 'sip:' + this.acc.extension + '@' + host;
    const reqUri = 'sip:' + host + (port !== 5060 ? ':' + port : '');
    const send = async (auth, authHdr) => {
      const branch = 'z9hG4bK' + rnd(8);
      const { ip, via } = await this.via(branch, host);
      const buf = build('REGISTER ' + reqUri + ' SIP/2.0', [['Via', via], ['Max-Forwards', 70],
        ['From', '"' + (this.acc.display_name || 'SOP') + '" <' + aor + '>;tag=' + this.tag], ['To', '<' + aor + '>'], ['Call-ID', this.regCallId],
        ['CSeq', (this.cseq++) + ' REGISTER'], ['Contact', '<sip:' + this.acc.extension + '@' + ip + ':' + this.port + '>'], ['Expires', exp],
        ['User-Agent', 'SOP intercom'], ['Allow', 'INVITE, ACK, CANCEL, BYE, OPTIONS, INFO, NOTIFY, MESSAGE'], [authHdr || 'Authorization', auth]]);
      this.request(buf, host, port, branch, (r) => {
        if (r.status < 200) return;
        if ((r.status === 401 || r.status === 407) && !auth) {
          const ch = r.h(r.status === 401 ? 'www-authenticate' : 'proxy-authenticate');
          return send(digest(this.acc, 'REGISTER', reqUri, ch), r.status === 401 ? 'Authorization' : 'Proxy-Authorization');
        }
        if (!exp) return;
        if (r.status >= 200 && r.status < 300) {
          const got = Number((/expires=(\d+)/i.exec(r.h('contact')) || [])[1] || r.h('expires') || exp) || exp;
          this.setStatus('registered', 'Registered as ' + this.acc.extension + ' on ' + host + ':' + port + ' (renews every ' + got + ' s)');
          this.regTimer = setTimeout(() => this.register(), Math.max(20, got * 0.8) * 1000); this.regTimer.unref();
        } else {
          this.setStatus('failed', 'The SIP server answered ' + r.status + ' ' + (r.reason || '') + (r.status === 401 || r.status === 403 ? ' (check extension and password)' : ''));
          this.regTimer = setTimeout(() => this.register(), 60000); this.regTimer.unref();
        }
      });
    };
    if (exp) this.setStatus('registering', 'Registering ' + this.acc.extension + ' on ' + host + ':' + port + '…');
    await send();
  }

  onMessage(b, rinfo) {
    if (b.length < 4 || b.toString('latin1', 0, 4) === '\r\n\r\n') return;       // keep-alive
    const msg = parseSip(b);
    if (!msg) return;
    if (msg.status) {
      const branch = (/branch=([^;\s,]+)/.exec(msg.h('via')) || [])[1];
      const t = branch && this.tx.get(branch);
      if (!t) {
        /* a 200 OK resent for an INVITE we already ACKed: ACK again */
        const d = this.dialogs.get(msg.h('call-id'));
        if (d && msg.cseqMethod === 'INVITE' && msg.status === 200 && d.ack) this.out(d.ack, rinfo.address, rinfo.port);
        return;
      }
      if (msg.status < 200) { t.gotProvisional = true; clearTimeout(t.timer); }
      else { t.done = true; clearTimeout(t.timer); this.tx.delete(branch); }
      return t.cb(msg, rinfo);
    }
    return this.onRequest(msg, rinfo);
  }

  reply(req, rinfo, status, reason, extra, body) {
    const hdrs = (req.headers.via || []).map((v, i) => ['Via', i === 0 && /;rport(?!=)/.test(v) ? v.replace(/;rport(?!=)/, ';rport=' + rinfo.port + ';received=' + rinfo.address) : v]);
    hdrs.push(['From', req.h('from')], ['To', req.h('to') + (status > 100 && !tagOf(req.h('to')) && extra && extra.tag ? ';tag=' + extra.tag : '')],
      ['Call-ID', req.h('call-id')], ['CSeq', req.h('cseq')], ['Server', 'SOP intercom']);
    for (const [k, v] of (extra && extra.headers) || []) hdrs.push([k, v]);
    const buf = build('SIP/2.0 ' + status + ' ' + reason, hdrs, body);
    this.out(buf, rinfo.address, rinfo.port);
    return buf;
  }

  async onRequest(req, rinfo) {
    const callId = req.h('call-id');
    const d = this.dialogs.get(callId);
    switch (req.method) {
      case 'INVITE': {
        if (d) {                                         // resent INVITE, or a re-INVITE in an active call
          if (d.call.state === 'ringing') return this.reply(req, rinfo, 180, 'Ringing', { tag: d.localTag, headers: [['Contact', d.contact]] });
          if (d.call.state === 'active' && d.okBody) return this.reply(req, rinfo, 200, 'OK', { tag: d.localTag, headers: [['Contact', d.contact]] }, d.okBody);
          return;
        }
        return this.incoming(req, rinfo);
      }
      case 'ACK':
        if (d && d.okTimer) { clearTimeout(d.okTimer); d.okTimer = null; }
        return;
      case 'CANCEL':
        this.reply(req, rinfo, 200, 'OK', { tag: d && d.localTag });
        if (d && d.call.state === 'ringing') {
          this.reply(d.invite, d.rinfo, 487, 'Request Terminated', { tag: d.localTag });
          finish(d.call, 'missed', 'The caller hung up before anyone answered');
          this.dialogs.delete(callId);
        }
        return;
      case 'BYE':
        this.reply(req, rinfo, 200, 'OK');
        if (d) { finish(d.call, d.call.answeredAt ? 'ended' : 'missed', 'Ended by ' + (d.call.peer || 'the device')); this.dialogs.delete(callId); }
        return;
      case 'OPTIONS': case 'INFO': case 'NOTIFY': case 'MESSAGE': case 'UPDATE':
        return this.reply(req, rinfo, 200, 'OK', { headers: [['Allow', 'INVITE, ACK, CANCEL, BYE, OPTIONS, INFO, NOTIFY, MESSAGE']] });
      default:
        return this.reply(req, rinfo, 501, 'Not Implemented');
    }
  }

  /* a terminal is calling SOP */
  async incoming(req, rinfo) {
    const offer = parseSdp(req.body);
    const audio = offer.media.find(m => m.kind === 'audio' && m.port);
    const pt = audio && (audio.fmts.includes('8') ? 8 : audio.fmts.includes('0') ? 0 : null);
    if (pt === null || pt === undefined) return this.reply(req, rinfo, 488, 'Not Acceptable Here');
    const dtmfPt = Number(Object.keys(audio.rtpmap).find(k => audio.rtpmap[k] === 'telephone-event')) || null;
    const fromUser = userOf(req.h('from')), fromName = nameOf(req.h('from'));
    const cams = await this.db.list('cameras').catch(() => []);
    const cam = cams.find(c => c.sip_extension && String(c.sip_extension) === fromUser) || cams.find(c => c.ip_address && c.ip_address === rinfo.address) || null;
    const localTag = rnd(5);
    const ip = await localIpFor(rinfo.address);
    const contact = '<sip:' + (this.acc.extension || 'sop') + '@' + ip + ':' + this.port + '>';
    const call = newCall(this.slug, this.db, { via: 'sip', direction: 'incoming', ua: this, camId: cam && cam.id, camName: cam ? cam.name : '',
      peer: (fromName ? fromName + ' ' : '') + '(' + (fromUser || rinfo.address) + ')', codec: pt === 8 ? 'pcma' : 'pcmu',
      canDoor: !!(cam && (on(cam.has_door) || cam.kind === 'face_terminal')) || !!dtmfPt });
    const dlg = { call, invite: req, rinfo, localTag, contact, offer, pt, dtmfPt, remoteIp: audio.ip || offer.ip || rinfo.address, remotePort: audio.port,
      remoteTarget: uriOf(req.h('contact')) || uriOf(req.h('from')), cseq: 1 };
    call.dialog = dlg;
    this.dialogs.set(req.h('call-id'), dlg);
    this.reply(req, rinfo, 100, 'Trying');
    this.reply(req, rinfo, 180, 'Ringing', { tag: localTag, headers: [['Contact', contact]] });
    const ringFor = Math.max(10, Number(this.acc.ring_sec) || 45) * 1000;
    call.timers = [setTimeout(() => {
      if (call.state !== 'ringing') return;
      this.reply(req, rinfo, 480, 'Temporarily Unavailable', { tag: localTag });
      finish(call, 'missed', 'Nobody answered in ' + Math.round(ringFor / 1000) + ' s');
      this.dialogs.delete(req.h('call-id'));
    }, ringFor)];
    onRing(this.db, this.slug, call, cam, 'SIP call from ' + call.peer);
  }

  async answer(call) {
    const d = call.dialog;
    call.rtp = new Rtp(call);
    const port = await call.rtp.open(Number(this.acc.rtp_port) || 40000);
    const ip = await localIpFor(d.rinfo.address);
    d.okBody = sdpFor(ip, port, d.pt, d.dtmfPt, d.offer);
    const ok = this.reply(d.invite, d.rinfo, 200, 'OK', { tag: d.localTag, headers: [['Contact', d.contact], ['Allow', 'INVITE, ACK, CANCEL, BYE, OPTIONS, INFO']] }, d.okBody);
    let n = 0;
    const resend = () => { if (call.state === 'ended' || !d.okTimer) return; if (n++ > 7) { d.okTimer = null; return; } this.out(ok, d.rinfo.address, d.rinfo.port); d.okTimer = setTimeout(resend, Math.min(4000, 500 * 2 ** n)); };
    d.okTimer = setTimeout(resend, 500);
    call.rtp.start(d.remoteIp, d.remotePort, d.pt, d.dtmfPt);
  }

  decline(call) {
    const d = call.dialog;
    this.reply(d.invite, d.rinfo, 486, 'Busy Here', { tag: d.localTag });
    this.dialogs.delete(d.invite.h('call-id'));
  }

  /* end an established call (BYE), or give up on one we are placing (CANCEL) */
  async hangup(call, why) {
    const d = call.dialog;
    if (!d) return finish(call, 'ended', why);
    if (d.outgoing && call.state === 'ringing') {
      if (d.inviteBuf && d.branch) {
        const cancel = build('CANCEL ' + d.reqUri + ' SIP/2.0', [['Via', d.via], ['Max-Forwards', 70], ['From', d.from], ['To', d.to], ['Call-ID', d.callId], ['CSeq', d.inviteCseq + ' CANCEL']]);
        this.out(cancel, d.dest.host, d.dest.port);
      }
      finish(call, 'ended', why || 'Cancelled');
      return;
    }
    if (call.state === 'ringing' && !d.outgoing) { this.decline(call); return finish(call, 'declined', why); }
    const branch = 'z9hG4bK' + rnd(8);
    const target = d.outgoing ? d.remoteTarget : d.remoteTarget;
    const { via } = await this.via(branch, d.rinfo ? d.rinfo.address : d.dest.host);
    const from = d.outgoing ? d.from : d.invite.h('to') + (tagOf(d.invite.h('to')) ? '' : ';tag=' + d.localTag);
    const to = d.outgoing ? d.to : d.invite.h('from');
    const bye = build('BYE ' + target + ' SIP/2.0', [['Via', via], ['Max-Forwards', 70], ['From', from], ['To', to],
      ['Call-ID', d.outgoing ? d.callId : d.invite.h('call-id')], ['CSeq', (d.outgoing ? ++d.inviteCseq : ++d.cseq + 100) + ' BYE']]);
    const dest = d.outgoing ? (d.peerAddr || d.dest) : { host: d.rinfo.address, port: d.rinfo.port };
    this.request(bye, dest.host, dest.port, branch, () => {});
    this.dialogs.delete(d.outgoing ? d.callId : d.invite.h('call-id'));
    finish(call, 'ended', why);
  }

  /* SOP calls a terminal: INVITE to its number on the server, or straight to its IP */
  async dial(call, cam) {
    const viaServer = !!this.acc.server;
    const user = cam.sip_extension || (viaServer ? '' : 'door');
    if (viaServer && !user) throw err('Enter the device SIP number (Intercom section of the camera) so SOP knows whom to call.');
    const dest = viaServer ? this.server() : { host: cam.ip_address, port: 5060 };
    if (!dest.host) throw err('This device has no IP address.');
    const reqUri = 'sip:' + user + '@' + dest.host + (dest.port !== 5060 ? ':' + dest.port : '');
    call.rtp = new Rtp(call);
    const port = await call.rtp.open(Number(this.acc.rtp_port) || 40000);
    const ip = await localIpFor(dest.host);
    const callId = rnd(10) + '@sop';
    const d = { outgoing: true, call, callId, reqUri, dest, inviteCseq: this.cseq++, contact: '<sip:' + this.acc.extension + '@' + ip + ':' + this.port + '>',
      from: '"' + (this.acc.display_name || 'SOP') + '" <sip:' + this.acc.extension + '@' + (viaServer ? dest.host : ip) + '>;tag=' + rnd(5), to: '<' + reqUri + '>',
      sdp: sdpFor(ip, port, null, 101, null) };
    call.dialog = d;
    this.dialogs.set(callId, d);
    const send = async (auth, authHdr) => {
      const branch = d.branch = 'z9hG4bK' + rnd(8);
      d.via = (await this.via(branch, dest.host)).via;
      d.inviteBuf = build('INVITE ' + reqUri + ' SIP/2.0', [['Via', d.via], ['Max-Forwards', 70], ['From', d.from], ['To', d.to], ['Call-ID', callId],
        ['CSeq', d.inviteCseq + ' INVITE'], ['Contact', d.contact], ['User-Agent', 'SOP intercom'], ['Allow', 'INVITE, ACK, CANCEL, BYE, OPTIONS, INFO'], [authHdr || 'Authorization', auth]], d.sdp);
      this.request(d.inviteBuf, dest.host, dest.port, branch, (r, rinfo) => {
        if (call.state === 'ended' && r.status < 300) return;
        if (r.status < 200) { if (r.status >= 180) call.note = 'Ringing on ' + (cam.name || user); return; }
        /* ACK of a failure belongs to the INVITE transaction (same branch); ACK of 200 OK is a new one */
        const ack = (to, uri, fresh) => build('ACK ' + (uri || reqUri) + ' SIP/2.0', [['Via', fresh ? d.via.replace(/branch=[^;]+/, 'branch=z9hG4bK' + rnd(8)) : d.via],
          ['Max-Forwards', 70], ['From', d.from], ['To', to], ['Call-ID', callId], ['CSeq', d.inviteCseq + ' ACK']]);
        if (r.status >= 300) {
          this.out(ack(r.h('to')), dest.host, dest.port);
          if ((r.status === 401 || r.status === 407) && !auth) {
            d.inviteCseq = this.cseq++;
            return send(digest(this.acc, 'INVITE', reqUri, r.h(r.status === 401 ? 'www-authenticate' : 'proxy-authenticate')), r.status === 401 ? 'Authorization' : 'Proxy-Authorization');
          }
          this.dialogs.delete(callId);
          return finish(call, r.status === 487 ? 'ended' : r.status === 486 || r.status === 600 || r.status === 603 ? 'declined' : 'failed', r.status + ' ' + (r.reason || ''));
        }
        /* 200 OK: the terminal answered */
        d.to = r.h('to'); d.remoteTarget = uriOf(r.h('contact')) || reqUri; d.peerAddr = rinfo ? { host: rinfo.address, port: rinfo.port } : dest;
        d.ack = ack(d.to, d.remoteTarget, true);
        this.out(d.ack, d.peerAddr.host, d.peerAddr.port);
        const ans = parseSdp(r.body), a = ans.media.find(m => m.kind === 'audio' && m.port);
        if (!a) return this.hangup(call, 'The device answered without audio');
        const pt = a.fmts.includes('8') ? 8 : a.fmts.includes('0') ? 0 : Number(a.fmts[0]);
        call.codec = pt === 0 ? 'pcmu' : 'pcma';
        const dtmfPt = Number(Object.keys(a.rtpmap).find(k => a.rtpmap[k] === 'telephone-event')) || null;
        call.rtp.start(a.ip || ans.ip || d.peerAddr.host, a.port, pt, dtmfPt);
        markAnswered(call, call.answeredBy || 'SOP');
      }, true);
    };
    await send();
  }

  info(call, digits) {
    const d = call.dialog; if (!d) return false;
    const branch = 'z9hG4bK' + rnd(8);
    const dest = d.outgoing ? (d.peerAddr || d.dest) : { host: d.rinfo.address, port: d.rinfo.port };
    this.via(branch, dest.host).then(({ via }) => {
      const from = d.outgoing ? d.from : d.invite.h('to') + (tagOf(d.invite.h('to')) ? '' : ';tag=' + d.localTag);
      const body = 'Signal=' + digits + '\r\nDuration=160\r\n';
      const b = Buffer.from(['INFO ' + d.remoteTarget + ' SIP/2.0', 'Via: ' + via, 'Max-Forwards: 70', 'From: ' + from, 'To: ' + (d.outgoing ? d.to : d.invite.h('from')),
        'Call-ID: ' + (d.outgoing ? d.callId : d.invite.h('call-id')), 'CSeq: ' + (100 + ++d.cseq) + ' INFO', 'Content-Type: application/dtmf-relay',
        'Content-Length: ' + Buffer.byteLength(body), '', body].join('\r\n'));
      this.request(b, dest.host, dest.port, branch, () => {});
    });
    return true;
  }
}

/* ---------------- ringing: picture, event, automations ---------------- */
async function onRing(db, slug, call, cam, what) {
  if (!cam) return;
  try {
    const shot = await sec().snapshot(cam);
    if (/^image\/(jpeg|png|webp)$/.test(shot.type) && shot.body.length < 2.5e6) {
      await db.update('intercom_calls', call.id, { snapshot: 'data:' + shot.type + ';base64,' + shot.body.toString('base64') });
    }
  } catch (e) { /* no picture */ }
  if (call.via !== 'device') {
    try { await sec().ingestEvent(db, cam, { code: 'Invite', category: 'call', state: 'pulse', person_name: call.peer, attributes: what, via: 'intercom', call_id: call.id }, { slug, force: true }); }
    catch (e) { /* the event log is a bonus */ }
  }
}

/* ---------------- calls the terminal reports on its own event stream ---------------- */
async function deviceEvent(db, slug, cam, ev) {
  const c = co(slug);
  const code = String(ev.code || '');
  const mine = [...c.calls.values()].filter(x => x.camId === cam.id && x.via === 'device' && x.state !== 'ended');
  if (/^Invite$/i.test(code)) {
    if (mine.length) return;
    const call = newCall(slug, db, { via: 'device', direction: 'incoming', camId: cam.id, camName: cam.name,
      peer: cam.name + (ev.called ? ' → ' + ev.called : ''), codec: 'pcma', canDoor: on(cam.has_door) || cam.kind === 'face_terminal', deviceCallId: ev.call_id });
    call.timers = [setTimeout(() => { if (call.state === 'ringing') finish(call, 'missed', 'Nobody answered on SOP'); }, 60000)];
    onRing(db, slug, call, cam, 'The device is calling' + (ev.called ? ' ' + ev.called : ''));
    return call;
  }
  if (/^(HungupPhone|PassiveHungup|CallNoAnswered|NoAnswerCall|IgnoreInvite|HangUp)/i.test(code)) {
    for (const call of mine) finish(call, call.answeredAt ? 'ended' : 'missed', 'The device ended the call (' + code + ')');
  }
}

/* ---------------- HTTP two-way audio with a Dahua device (audio.cgi) ---------------- */
async function httpTalk(call, cam) {
  const s = sec();
  if (s.isHik(cam)) throw err('Talking over HTTP is set up for Dahua devices. For Hikvision, use a SIP account.');
  if (cam.protocol !== 'dahua_http') throw err('Talking needs a device SOP connects to (Dahua HTTP API), a SIP account, or a demo camera.');
  const ch = Math.max(1, Number(cam.talk_channel) || 1);
  /* speaker of the browser <- microphone of the device */
  const r = await s.call(cam, 'GET', '/cgi-bin/audio.cgi?action=getAudio&httptype=singlepart&channel=' + ch, { stream: true, timeout: 15000 });
  const type = String(r.headers['content-type'] || '');
  call.codec = /mu|ulaw|pcmu/i.test(type) ? 'pcmu' : 'pcma';
  call.listenReq = r.req;
  r.res.on('data', (b) => audioOut(call, b));
  r.res.on('end', () => { if (call.state === 'active') finish(call, 'ended', 'The device closed the audio'); });
  r.res.on('error', () => {});
  /* microphone of the browser -> speaker of the device: one long POST the device plays as it arrives */
  const path = '/cgi-bin/audio.cgi?action=postAudio&httptype=singlepart&channel=' + ch;
  const probe = await s.send(cam, 'POST', path, { body: '', headers: { 'content-type': 'Audio/G.711A' }, timeout: 8000 }).catch(() => null);
  const auth = probe && probe.status === 401 ? s.authHeader(cam, 'POST', path, probe.headers['www-authenticate']) : undefined;
  const lib = on(cam.use_https) ? require('https') : require('http');
  const req = lib.request({ host: cam.ip_address, port: Number(cam.port) || (on(cam.use_https) ? 443 : 80), path, method: 'POST', rejectUnauthorized: false,
    headers: { 'content-type': call.codec === 'pcmu' ? 'Audio/G.711Mu' : 'Audio/G.711A', 'content-length': '9999999', ...(auth ? { authorization: auth } : {}) } });
  req.on('error', () => { call.talkReq = null; });
  req.on('response', (res) => { res.resume(); if (res.statusCode >= 300) { call.note = 'The device did not accept talk-back audio (' + res.statusCode + ')'; call.talkReq = null; } });
  call.talkReq = req;
}

/* ---------------- demo: a chime, and your own voice back ---------------- */
function demoPump(call) {
  const enc = alaw;
  let n = 0;
  call.echo = [];
  const t0 = Date.now();
  const frame = () => {
    n++;
    const out = Buffer.alloc(160, SILENCE.pcma);
    const tIn = n % 150;                                    // every 3 s: a soft two-tone chime
    if (tIn < 30) for (let i = 0; i < 160; i++) {
      const t = (tIn * 160 + i) / 8000, f = tIn < 15 ? 660 : 880;
      out[i] = enc(Math.sin(2 * Math.PI * f * t) * 0.18 * Math.exp(-(tIn % 15) / 9));
    }
    const back = call.echo.length > 15 ? call.echo.shift() : null;     // 300 ms later
    if (back) back.copy(out, 0, 0, Math.min(160, back.length));
    audioOut(call, out);
  };
  /* by the clock, not by timer ticks: Windows timers fire every ~16-31 ms, not every 20 */
  call.pump = setInterval(() => { const due = Math.floor((Date.now() - t0) / 20) - n; for (let i = 0; i < Math.min(due, 5); i++) frame(); if (due > 5) n += due - 5; }, 20);
}
function demoEcho(call, buf) {
  for (let i = 0; i < buf.length; i += 160) call.echo.push(buf.subarray(i, i + 160));
  while (call.echo.length > 60) call.echo.shift();
}
async function demoRing(db, slug, cam) {
  const call = newCall(slug, db, { via: 'demo', direction: 'incoming', camId: cam.id, camName: cam.name, peer: cam.name + ' (demo)', codec: 'pcma',
    canDoor: on(cam.has_door) || cam.kind === 'face_terminal' });
  call.timers = [setTimeout(() => { if (call.state === 'ringing') finish(call, 'missed', 'Nobody answered'); }, 45000)];
  onRing(db, slug, call, cam, 'Demo call');
  return call;
}

/* ---------------- what the screens ask for ---------------- */
async function answer(slug, db, id, by) {
  const call = getCall(slug, id);
  if (call.state !== 'ringing' || call.direction !== 'incoming') {
    if (call.state === 'active') throw err('Already answered by ' + (call.answeredBy || 'someone else') + '.', 409);
    throw err('This call has ended.', 410);
  }
  call.state = 'connecting';
  try {
    if (call.via === 'sip') await call.ua.answer(call);
    else if (call.via === 'demo') demoPump(call);
    else if (call.via === 'device') { const cam = await db.get('cameras', call.camId); await httpTalk(call, cam); }
  } catch (e) { finish(call, 'failed', e.message); throw e; }
  markAnswered(call, by);
  return pub(call);
}

async function hangup(slug, id, by) {
  const call = getCall(slug, id);
  if (call.state === 'ended') return pub(call);
  if (call.via === 'sip' && call.ua) await call.ua.hangup(call, 'Ended by ' + (by || 'SOP'));
  else finish(call, call.state === 'ringing' ? (call.direction === 'incoming' ? 'declined' : 'ended') : 'ended', 'Ended by ' + (by || 'SOP'));
  return pub(call);
}

async function door(slug, db, id, by) {
  const call = getCall(slug, id);
  const cam = call.camId ? await db.get('cameras', call.camId) : null;
  let message;
  if (cam && (on(cam.has_door) || cam.kind === 'face_terminal') && cam.protocol !== 'webhook') {
    message = (await sec().door(db, cam, 'open', by + ' (intercom)')).message;
  } else if (call.via === 'sip' && call.state === 'active') {
    const code = (call.ua.acc.door_dtmf || '#');
    if (!call.rtp.dtmf(code)) call.ua.info(call, code);
    message = 'Door code ' + code + ' sent on the call';
  } else throw err('SOP cannot open a door for this call: link the caller to a face terminal with a door.');
  call.doorOpened = true;
  db.update('intercom_calls', call.id, { door_opened: true, updated_at: nowIso() }).catch(() => {});
  return { message };
}

async function dtmf(slug, id, digits) {
  const call = getCall(slug, id);
  if (call.via !== 'sip' || call.state !== 'active') throw err('Key presses can only be sent on an answered SIP call.');
  if (!/^[0-9*#A-D]{1,16}$/i.test(String(digits || ''))) throw err('Keys 0-9, * and # only.');
  if (!call.rtp.dtmf(digits)) call.ua.info(call, digits);
  return { message: 'Sent ' + digits };
}

/* SOP starts a call to a terminal: SIP when there is an account, otherwise HTTP talk-back (or demo) */
async function dial(slug, db, cam, by, how) {
  const c = co(slug);
  if ([...c.calls.values()].some(x => x.camId === cam.id && x.state !== 'ended')) throw err('There is already a call with ' + cam.name + '.', 409);
  const ua = [...c.uas.values()].find(u => u.sock && ['registered', 'listening'].includes(u.status));
  const demo = sec().isDemo(cam);
  const mode = how === 'http' ? 'http' : how === 'sip' ? 'sip' : demo ? 'demo' : ua && (cam.sip_extension || !ua.acc.server) ? 'sip' : 'http';
  if (mode === 'sip' && !ua) throw err('No SIP account is working. Add one in Security → Intercom, or talk over HTTP.');
  const call = newCall(slug, db, { via: mode === 'http' ? 'http' : mode, direction: 'outgoing', camId: cam.id, camName: cam.name, peer: cam.name + (cam.sip_extension ? ' (' + cam.sip_extension + ')' : ''),
    ua: mode === 'sip' ? ua : null, canDoor: on(cam.has_door) || cam.kind === 'face_terminal', answeredBy: by });
  try {
    if (mode === 'sip') {
      await ua.dial(call, cam);
      call.timers = [setTimeout(() => { if (call.state === 'ringing') ua.hangup(call, 'No answer'); }, 60000)];
    } else if (mode === 'demo') { demoPump(call); markAnswered(call, by); }
    else { await httpTalk(call, cam); markAnswered(call, by); }
  } catch (e) { finish(call, 'failed', e.message); throw e; }
  return pub(call);
}

/* ---------------- keep one user agent per active SIP account ---------------- */
async function sync(list, log) {
  const want = new Set();
  for (const { co: company, db } of list) {
    let accs = [];
    try { accs = (await db.list('sip_accounts')).filter(a => on(a.active)); } catch (e) { continue; }
    const c = co(company.slug);
    for (const acc of accs) {
      const key = company.slug + '/' + acc.id;
      want.add(key);
      const ex = c.uas.get(acc.id);
      if (ex && ex.sig === UA.sig(acc) && (ex.sock || Date.now() - (ex.startedAt || 0) < 60000)) { ex.acc = acc; ex.db = db; continue; }
      if (ex) ex.stop();
      const ua = new UA(company.slug, db, acc, log || (() => {}));
      ua.startedAt = Date.now();
      c.uas.set(acc.id, ua);
      await ua.start();
    }
  }
  for (const [slug, c] of companies) {
    for (const [id, ua] of c.uas) {
      if (!want.has(slug + '/' + id)) {
        ua.stop(); c.uas.delete(id);
        ua.db.update('sip_accounts', id, { status: 'off', last_result: 'Switched off', updated_at: nowIso() }).catch(() => {});
      }
    }
  }
}

module.exports = { sync, poll, ring, listen, mic, answer, hangup, door, dtmf, dial, deviceEvent, demoRing,
  _parseSip: parseSip, _parseSdp: parseSdp, _companies: companies };
