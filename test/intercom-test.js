'use strict';
/* SIP intercom checks over real UDP on this computer: a fake SIP server (registrar with a password)
   and a fake door terminal talk to SOP's user agent exactly as devices on the network would. */
const assert = require('assert');
const dgram = require('dgram');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const ic = require('../lib/modules/intercom');

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* a tiny in-memory company database: enough for the intercom */
function memDb(seed) {
  const t = { cameras: [], sip_accounts: [], intercom_calls: [], camera_events: [], ...seed };
  return {
    t,
    async list(name, where) { return (t[name] || []).filter(r => !where || Object.entries(where).every(([k, v]) => r[k] === v)); },
    async get(name, id) { return (t[name] || []).find(r => r.id === id) || null; },
    async insert(name, row) { const r = { id: row.id || crypto.randomUUID(), ...row }; (t[name] = t[name] || []).push(r); return r; },
    async update(name, id, patch) { const r = (t[name] || []).find(x => x.id === id); if (r) Object.assign(r, patch); return r; },
  };
}

function udp(port) {
  const s = dgram.createSocket('udp4');
  const inbox = [];
  const waiters = [];
  s.on('message', (b, r) => { const m = { b, r, text: b.toString('latin1') }; const w = waiters.findIndex(x => x.test(m)); if (w >= 0) waiters.splice(w, 1)[0].resolve(m); else inbox.push(m); });
  return new Promise((res) => s.bind(port || 0, '127.0.0.1', () => res({
    s, port: s.address().port,
    send: (text, p) => s.send(Buffer.isBuffer(text) ? text : Buffer.from(text), p, '127.0.0.1'),
    wait(test, ms = 3000) {
      const i = inbox.findIndex(test);
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const w = { test, resolve }; waiters.push(w);
        setTimeout(() => { const k = waiters.indexOf(w); if (k >= 0) { waiters.splice(k, 1); reject(new Error('timed out waiting')); } }, ms);
      });
    },
    close: () => s.close(),
  })));
}
const hdr = (text, name) => { const m = new RegExp('^' + name + ':\\s*(.+)$', 'mi').exec(text); return m ? m[1].trim() : ''; };
const statusOf = (text) => Number((/^SIP\/2\.0 (\d{3})/.exec(text) || [])[1] || 0);

(async () => {
  const SIP_PORT = 45000 + Math.floor(Math.random() * 3000);
  /* ---------------- 1. registration with digest password ---------------- */
  const registrar = await udp();
  const db = memDb({
    sip_accounts: [{ id: 'acc1', name: 'Reception', active: true, server: '127.0.0.1', server_port: registrar.port, extension: '9901', password: 's3cret',
      local_port: SIP_PORT, rtp_port: SIP_PORT + 1000, expires: 120, ring_sec: 30, door_dtmf: '#' }],
    cameras: [{ id: 'cam1', name: 'Gate terminal', kind: 'face_terminal', protocol: 'webhook', ip_address: '127.0.0.1', sip_extension: '8001', has_door: false }],
  });
  const company = { slug: 'acme' };
  const syncing = ic.sync([{ co: company, db }]);
  const r1 = await registrar.wait(m => /^REGISTER /.test(m.text));
  assert.ok(/^To: <sip:9901@127\.0\.0\.1>/mi.test(r1.text), 'registers its extension');
  const via1 = hdr(r1.text, 'Via');
  registrar.send(['SIP/2.0 401 Unauthorized', 'Via: ' + via1, 'From: ' + hdr(r1.text, 'From'), 'To: ' + hdr(r1.text, 'To') + ';tag=r1',
    'Call-ID: ' + hdr(r1.text, 'Call-ID'), 'CSeq: ' + hdr(r1.text, 'CSeq'), 'WWW-Authenticate: Digest realm="acme", nonce="abc123", qop="auth"', 'Content-Length: 0', '', ''].join('\r\n'), r1.r.port);
  const r2 = await registrar.wait(m => /^REGISTER /.test(m.text) && /Authorization: Digest/i.test(m.text));
  const auth = hdr(r2.text, 'Authorization');
  const g = (k) => (new RegExp(k + '="?([^",]+)"?').exec(auth) || [])[1];
  const expect = md5([md5('9901:acme:s3cret'), 'abc123', g('nc'), g('cnonce'), 'auth', md5('REGISTER:' + g('uri'))].join(':'));
  assert.strictEqual(g('response'), expect, 'digest answer matches the password');
  registrar.send(['SIP/2.0 200 OK', 'Via: ' + hdr(r2.text, 'Via'), 'From: ' + hdr(r2.text, 'From'), 'To: ' + hdr(r2.text, 'To') + ';tag=r1',
    'Call-ID: ' + hdr(r2.text, 'Call-ID'), 'CSeq: ' + hdr(r2.text, 'CSeq'), 'Contact: ' + hdr(r2.text, 'Contact') + ';expires=120', 'Content-Length: 0', '', ''].join('\r\n'), r2.r.port);
  await syncing;
  await sleep(150);
  assert.strictEqual(ic.poll('acme').sip[0].status, 'registered', 'shows as registered');
  assert.strictEqual(db.t.sip_accounts[0].status, 'registered', 'status saved on the account');

  /* ---------------- 2. the terminal calls SOP ---------------- */
  const term = await udp();
  const termRtp = await udp();
  const callId = 'c' + Date.now() + '@term';
  const invite = (cseq) => ['INVITE sip:9901@127.0.0.1:' + SIP_PORT + ' SIP/2.0', 'Via: SIP/2.0/UDP 127.0.0.1:' + term.port + ';branch=z9hG4bKinv1;rport',
    'Max-Forwards: 70', 'From: "Gate" <sip:8001@127.0.0.1>;tag=t1', 'To: <sip:9901@127.0.0.1>', 'Call-ID: ' + callId, 'CSeq: ' + cseq + ' INVITE',
    'Contact: <sip:8001@127.0.0.1:' + term.port + '>', 'Content-Type: application/sdp'];
  const offer = ['v=0', 'o=- 1 1 IN IP4 127.0.0.1', 's=-', 'c=IN IP4 127.0.0.1', 't=0 0',
    'm=audio ' + termRtp.port + ' RTP/AVP 8 0 101', 'a=rtpmap:8 PCMA/8000', 'a=rtpmap:0 PCMU/8000', 'a=rtpmap:101 telephone-event/8000', 'a=sendrecv',
    'm=video 30000 RTP/AVP 96', 'a=rtpmap:96 H264/90000', ''].join('\r\n');
  const inv = invite(1).concat(['Content-Length: ' + Buffer.byteLength(offer), '', offer]).join('\r\n');
  term.send(inv, SIP_PORT);
  assert.strictEqual(statusOf((await term.wait(m => statusOf(m.text) === 100)).text), 100);
  const ringing = await term.wait(m => statusOf(m.text) === 180);
  const sopTag = (/;tag=([^;\s]+)/.exec(hdr(ringing.text, 'To')) || [])[1];
  assert.ok(sopTag, '180 Ringing carries SOP\'s tag');
  await sleep(100);
  let calls = ic.poll('acme').calls;
  assert.strictEqual(calls.length, 1, 'one call ringing');
  assert.strictEqual(calls[0].state, 'ringing');
  assert.strictEqual(calls[0].camera, 'Gate terminal', 'caller matched to the terminal by its SIP number');
  assert.strictEqual(db.t.intercom_calls[0].status, 'ringing', 'call logged');

  /* answer from SOP */
  const answered = await ic.answer('acme', db, calls[0].id, 'Tester');
  assert.strictEqual(answered.state, 'active');
  const ok = await term.wait(m => statusOf(m.text) === 200 && /INVITE/.test(hdr(m.text, 'CSeq')));
  const sdp = ok.text.split('\r\n\r\n')[1];
  const sopRtpPort = Number((/m=audio (\d+) RTP\/AVP 8/.exec(sdp) || [])[1]);
  assert.ok(sopRtpPort > 0, 'answer picks PCMA and gives an audio port');
  assert.ok(/m=video 0 /.test(sdp), 'video declined in the answer (the picture comes from the live stream)');
  term.send(['ACK sip:9901@127.0.0.1:' + SIP_PORT + ' SIP/2.0', 'Via: SIP/2.0/UDP 127.0.0.1:' + term.port + ';branch=z9hG4bKack1', 'From: "Gate" <sip:8001@127.0.0.1>;tag=t1',
    'To: <sip:9901@127.0.0.1>;tag=' + sopTag, 'Call-ID: ' + callId, 'CSeq: 1 ACK', 'Content-Length: 0', '', ''].join('\r\n'), SIP_PORT);

  /* the call's sound reaches the browser */
  const got = [];
  const res = { writeHead() {}, write(b) { got.push(Buffer.from(b)); return true; }, end() {}, socket: null };
  const req = new EventEmitter();
  ic.listen('acme', calls[0].id, req, res);
  const pkt = Buffer.concat([Buffer.from([0x80, 8, 0, 1, 0, 0, 0, 160, 1, 2, 3, 4]), Buffer.alloc(160, 0x11)]);
  termRtp.send(pkt, sopRtpPort);
  await sleep(150);
  assert.ok(got.some(b => b.length === 160 && b[0] === 0x11), 'terminal audio forwarded to the browser');

  /* the browser's microphone reaches the terminal */
  ic.mic('acme', calls[0].id, Buffer.alloc(320, 0x22));
  const rtpIn = await termRtp.wait(m => m.b.length >= 172 && (m.b[1] & 0x7f) === 8 && m.b[12] === 0x22, 2000);
  assert.ok(rtpIn, 'microphone audio sent as RTP PCMA');

  /* door code as a key press (RFC 4733), since this terminal has no HTTP door */
  const door = await ic.door('acme', db, calls[0].id, 'Tester');
  assert.ok(/#/.test(door.message));
  const dt = await termRtp.wait(m => (m.b[1] & 0x7f) === 101, 2000);
  assert.strictEqual(dt.b[12], 11, 'DTMF # sent');

  /* the terminal hangs up */
  term.send(['BYE sip:9901@127.0.0.1:' + SIP_PORT + ' SIP/2.0', 'Via: SIP/2.0/UDP 127.0.0.1:' + term.port + ';branch=z9hG4bKbye1', 'From: "Gate" <sip:8001@127.0.0.1>;tag=t1',
    'To: <sip:9901@127.0.0.1>;tag=' + sopTag, 'Call-ID: ' + callId, 'CSeq: 2 BYE', 'Content-Length: 0', '', ''].join('\r\n'), SIP_PORT);
  assert.strictEqual(statusOf((await term.wait(m => /BYE/.test(hdr(m.text, 'CSeq')))).text), 200, 'BYE answered');
  await sleep(100);
  calls = ic.poll('acme').calls;
  assert.strictEqual(calls[0].state, 'ended');
  assert.strictEqual(db.t.intercom_calls[0].status, 'ended');
  assert.strictEqual(db.t.intercom_calls[0].door_opened, true);
  assert.strictEqual(db.t.intercom_calls[0].answered_by, 'Tester');

  /* ---------------- 3. a call nobody answers before the caller gives up ---------------- */
  const cid2 = 'c2' + Date.now() + '@term';
  const inv2 = inv.replace(new RegExp(callId, 'g'), cid2).replace('branch=z9hG4bKinv1', 'branch=z9hG4bKinv2');
  term.send(inv2, SIP_PORT);
  await term.wait(m => statusOf(m.text) === 180 && hdr(m.text, 'Call-ID') === cid2);
  term.send(['CANCEL sip:9901@127.0.0.1:' + SIP_PORT + ' SIP/2.0', 'Via: SIP/2.0/UDP 127.0.0.1:' + term.port + ';branch=z9hG4bKinv2', 'From: "Gate" <sip:8001@127.0.0.1>;tag=t1',
    'To: <sip:9901@127.0.0.1>', 'Call-ID: ' + cid2, 'CSeq: 1 CANCEL', 'Content-Length: 0', '', ''].join('\r\n'), SIP_PORT);
  await term.wait(m => statusOf(m.text) === 487 && hdr(m.text, 'Call-ID') === cid2);
  await sleep(50);
  assert.strictEqual(db.t.intercom_calls[1].status, 'missed', 'cancelled before answer = missed');

  /* ---------------- 4. SOP calls the terminal (through the SIP server) ---------------- */
  const dialing = ic.dial('acme', db, db.t.cameras[0], 'Tester', 'sip');
  const oinv = await registrar.wait(m => /^INVITE sip:8001@127\.0\.0\.1/.test(m.text));
  const ocid = hdr(oinv.text, 'Call-ID');
  await dialing;
  const answerSdp = ['v=0', 'o=- 2 2 IN IP4 127.0.0.1', 's=-', 'c=IN IP4 127.0.0.1', 't=0 0', 'm=audio ' + termRtp.port + ' RTP/AVP 0', 'a=rtpmap:0 PCMU/8000', ''].join('\r\n');
  const base = ['Via: ' + hdr(oinv.text, 'Via'), 'From: ' + hdr(oinv.text, 'From'), 'To: ' + hdr(oinv.text, 'To') + ';tag=d1', 'Call-ID: ' + ocid, 'CSeq: ' + hdr(oinv.text, 'CSeq')];
  registrar.send(['SIP/2.0 180 Ringing'].concat(base, ['Content-Length: 0', '', '']).join('\r\n'), oinv.r.port);
  registrar.send(['SIP/2.0 200 OK'].concat(base, ['Contact: <sip:8001@127.0.0.1:' + registrar.port + '>', 'Content-Type: application/sdp', 'Content-Length: ' + Buffer.byteLength(answerSdp), '', answerSdp]).join('\r\n'), oinv.r.port);
  const ack = await registrar.wait(m => /^ACK /.test(m.text) && hdr(m.text, 'Call-ID') === ocid);
  assert.ok(/;tag=d1/.test(hdr(ack.text, 'To')), 'ACK carries the terminal\'s tag');
  await sleep(50);
  let out = ic.poll('acme').calls.find(c => c.direction === 'outgoing');
  assert.strictEqual(out.state, 'active', 'outgoing call answered');
  assert.strictEqual(out.codec, 'pcmu', 'codec from the answer');
  await ic.hangup('acme', out.id, 'Tester');
  const bye = await registrar.wait(m => /^BYE /.test(m.text) && hdr(m.text, 'Call-ID') === ocid);
  assert.ok(/;tag=d1/.test(hdr(bye.text, 'To')));
  registrar.send(['SIP/2.0 200 OK', 'Via: ' + hdr(bye.text, 'Via'), 'From: ' + hdr(bye.text, 'From'), 'To: ' + hdr(bye.text, 'To'), 'Call-ID: ' + ocid, 'CSeq: ' + hdr(bye.text, 'CSeq'), 'Content-Length: 0', '', ''].join('\r\n'), bye.r.port);
  out = ic.poll('acme').calls.find(c => c.direction === 'outgoing');
  assert.strictEqual(out.state, 'ended');

  /* ---------------- 5. parsing ---------------- */
  const sp = ic._parseSdp(offer);
  assert.strictEqual(sp.media.length, 2);
  assert.strictEqual(sp.media[0].rtpmap['101'], 'telephone-event');

  /* switching the account off stops the agent */
  db.t.sip_accounts[0].active = false;
  await ic.sync([{ co: company, db }]);
  assert.strictEqual(ic.poll('acme').sip.length, 0);

  for (const x of [registrar, term, termRtp]) x.close();
  console.log('all intercom (SIP) checks passed');
  setTimeout(() => process.exit(0), 400);
})().catch((e) => { console.error(e); process.exit(1); });
