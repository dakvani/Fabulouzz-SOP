'use strict';
/* SOP front end: intercom (door-station calls with sound, ring, open door), alarm rings,
   the Intercom page and Smart rules (draw lines and areas on the camera picture and program
   the camera's own analytics and linkage). Uses helpers from app.js, modules.js and security.js. */

/* ---------------- G.711 (the telephone sound format the terminals speak) ---------------- */
const G711 = (() => {
  const a2l = new Float32Array(256), u2l = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    let a = i ^ 0x55, t = (a & 0x0f) << 4; const seg = (a & 0x70) >> 4;
    t = seg === 0 ? t + 8 : seg === 1 ? t + 0x108 : (t + 0x108) << (seg - 1);
    a2l[i] = ((a & 0x80) ? t : -t) / 32768;
    let u = ~i & 0xff, v = ((u & 0x0f) << 3) + 0x84; v <<= (u & 0x70) >> 4;
    u2l[i] = ((u & 0x80) ? (0x84 - v) : (v - 0x84)) / 32768;
  }
  const AEND = [0x1F, 0x3F, 0x7F, 0xFF, 0x1FF, 0x3FF, 0x7FF, 0xFFF];
  const alaw = (pcm) => {
    let p = pcm >> 3, mask;
    if (p >= 0) mask = 0xD5; else { mask = 0x55; p = -p - 1; }
    let seg = 0; while (seg < 8 && p > AEND[seg]) seg++;
    if (seg >= 8) return 0x7F ^ mask;
    return ((seg << 4) | ((seg < 2 ? p >> 1 : p >> seg) & 0x0F)) ^ mask;
  };
  const ulaw = (pcm) => {
    let sign = (pcm >> 8) & 0x80; if (sign) pcm = -pcm;
    if (pcm > 32635) pcm = 32635; pcm += 0x84;
    let e = 7; for (let m = 0x4000; (pcm & m) === 0 && e > 0; e--, m >>= 1) { /* find exponent */ }
    return ~(sign | (e << 4) | ((pcm >> (e + 3)) & 0x0F)) & 0xFF;
  };
  return { decode: (codec) => codec === 'pcmu' ? u2l : a2l, encode: (codec) => codec === 'pcmu' ? ulaw : alaw };
})();

/* one audio context for the page, unlocked by the first click (browsers block sound before that) */
const SND = { ctx: null };
function audioCtx() {
  if (!SND.ctx) { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null; SND.ctx = new AC(); }
  if (SND.ctx.state === 'suspended') SND.ctx.resume().catch(() => {});
  return SND.ctx;
}
document.addEventListener('pointerdown', () => { if (SND.ctx || CALLS.watching) audioCtx(); }, { capture: true });

/* ring tone: a soft two-note chime; an alarm is a sharper triple beep */
function chime(kind) {
  const ctx = audioCtx(); if (!ctx || ctx.state !== 'running') return false;
  const t0 = ctx.currentTime + 0.02;
  const notes = kind === 'alarm' ? [[1320, 0], [1320, 0.22], [1320, 0.44]] : [[784, 0], [659, 0.38], [784, 1.0], [659, 1.38]];
  for (const [f, at] of notes) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = kind === 'alarm' ? 'square' : 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(0, t0 + at); g.gain.linearRampToValueAtTime(kind === 'alarm' ? 0.08 : 0.22, t0 + at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + at + (kind === 'alarm' ? 0.18 : 0.34));
    o.connect(g).connect(ctx.destination); o.start(t0 + at); o.stop(t0 + at + 0.4);
  }
  return true;
}

/* ---------------- the call's sound: speaker (stream from the server) and microphone (small posts) ---------------- */
function callAudio(call, onState) {
  const a = { muted: false, micOn: false, micErr: '', stopped: false };
  const ctx = audioCtx();
  const ctrl = new AbortController();
  let next = 0;
  const out = ctx ? ctx.createGain() : null;
  if (out) out.connect(ctx.destination);
  (async () => {
    try {
      const r = await fetch('/call/' + call.id + '/audio', { signal: ctrl.signal, cache: 'no-store' });
      if (!r.ok) throw new Error(await r.text().catch(() => 'No sound'));
      const table = G711.decode(r.headers.get('x-codec') || call.codec);
      const reader = r.body.getReader();
      let carry = new Uint8Array(0);
      for (;;) {
        const { done, value } = await reader.read();
        if (done || a.stopped) break;
        if (!ctx) continue;
        let buf = value;
        if (carry.length) { buf = new Uint8Array(carry.length + value.length); buf.set(carry); buf.set(value, carry.length); }
        const n = buf.length - (buf.length % 160);
        carry = buf.slice(n);
        if (!n) continue;
        const ab = ctx.createBuffer(1, n, 8000), ch = ab.getChannelData(0);
        for (let i = 0; i < n; i++) ch[i] = table[buf[i]];
        const now = ctx.currentTime;
        if (next < now + 0.04 || next > now + 0.5) next = now + 0.08;        // keep the delay short: drop what is late
        const s = ctx.createBufferSource(); s.buffer = ab; s.connect(out); s.start(next);
        next += n / 8000;
      }
    } catch (e) { if (!a.stopped) { a.spkErr = e.message; if (onState) onState(a); } }
  })();

  /* microphone: 8 kHz G.711, posted about ten times a second */
  let stream = null, proc = null, src = null, timer = null, pending = [], busy = false;
  const enc = G711.encode(call.codec);
  a.startMic = async () => {
    if (a.micOn) return;
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      a.micErr = 'The microphone needs SOP opened over https:// (or on this computer as localhost). You can still listen and open the door.';
      if (onState) onState(a); return;
    }
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) { a.micErr = e.name === 'NotAllowedError' ? 'Microphone blocked: allow it for this site in the browser.' : 'No microphone: ' + e.message; if (onState) onState(a); return; }
    if (a.stopped) { stream.getTracks().forEach(t => t.stop()); return; }
    src = ctx.createMediaStreamSource(stream);
    proc = ctx.createScriptProcessor(2048, 1, 1);
    const ratio = ctx.sampleRate / 8000;
    let pos = 0;
    proc.onaudioprocess = (ev) => {
      if (!a.micOn) return;
      const inp = ev.inputBuffer.getChannelData(0);
      const outB = [];
      /* average each 1/8000 s slice: a simple low-pass and down-sample in one */
      for (; pos < inp.length; pos += ratio) {
        const s0 = Math.floor(pos), s1 = Math.min(inp.length, Math.floor(pos + ratio));
        let sum = 0; for (let k = s0; k < s1; k++) sum += inp[k];
        const v = Math.max(-1, Math.min(1, sum / Math.max(1, s1 - s0)));
        outB.push(enc(Math.round(v * 32767)));
      }
      pos -= inp.length;
      pending.push(Uint8Array.from(outB));
    };
    const sink = ctx.createGain(); sink.gain.value = 0;
    src.connect(proc); proc.connect(sink); sink.connect(ctx.destination);
    timer = setInterval(async () => {
      if (busy || !pending.length) return;
      let n = pending.reduce((s, b) => s + b.length, 0);
      const all = new Uint8Array(Math.min(n, 4000)); let o = 0;
      while (pending.length && o < all.length) { const b = pending.shift(); const k = Math.min(b.length, all.length - o); all.set(b.subarray(0, k), o); o += k; }
      pending = [];
      busy = true;
      try { await fetch('/call/' + call.id + '/mic', { method: 'POST', body: all, headers: { 'content-type': 'application/octet-stream' } }); }
      catch (e) { /* the next post tries again */ }
      busy = false;
    }, 100);
    a.micOn = true; a.micErr = '';
    if (onState) onState(a);
  };
  a.setMic = (v) => { if (v && !stream) return a.startMic(); a.micOn = v && !!stream; if (stream) stream.getAudioTracks().forEach(t => t.enabled = a.micOn); if (onState) onState(a); };
  a.setMute = (v) => { a.muted = v; if (out) out.gain.value = v ? 0 : 1; if (onState) onState(a); };
  a.stop = () => {
    a.stopped = true; ctrl.abort(); clearInterval(timer);
    if (proc) proc.disconnect(); if (src) src.disconnect();
    if (stream) stream.getTracks().forEach(t => t.stop());
    if (out) out.disconnect();
  };
  return a;
}

/* ---------------- calls and alarm rings on every page ---------------- */
const CALLS = { watching: false, mine: new Set(), audio: new Map(), players: new Map(), cams: {}, dismissed: new Set(), seenAlarms: new Set(), last: [], ringT: 0, timer: null };

async function camInfo(id) {
  if (!id) return null;
  if (!CALLS.cams[id]) {
    try { for (const c of (await api('r/sec-live?limit=1')).cameras) CALLS.cams[c.id] = c; } catch (e) { /* no picture then */ }
  }
  return CALLS.cams[id] || null;
}

function callHost() {
  let h = $('#callpop');
  if (!h) { h = document.createElement('div'); h.id = 'callpop'; h.className = 'callpop'; h.setAttribute('role', 'region'); h.setAttribute('aria-label', 'Intercom calls and alarms'); document.body.appendChild(h); }
  return h;
}

function startCallWatch() {
  if (CALLS.watching) return;
  CALLS.watching = true;
  const tick = async () => {
    let d;
    try { d = await api('r/sec-calls'); } catch (e) { return; }
    renderCalls(d);
  };
  tick();
  CALLS.timer = setInterval(() => { if (!document.hidden || CALLS.last.some(c => c.state !== 'ended')) tick(); }, 2000);
  CALLS.tick = tick;
}

const fmtSec = (s) => { s = Math.max(0, Number(s) || 0); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const STATE_TXT = { ringing: 'Ringing', connecting: 'Connecting…', active: 'Talking', ended: 'Ended' };

async function renderCalls(d) {
  const host = callHost();
  CALLS.last = d.calls;
  const calls = d.calls.filter(c => c.state !== 'ended' || (Date.now() - (CALLS.endedSeen && CALLS.endedSeen[c.id] || Date.now()) < 4000));
  CALLS.endedSeen = CALLS.endedSeen || {};
  for (const c of d.calls) if (c.state === 'ended' && !CALLS.endedSeen[c.id]) CALLS.endedSeen[c.id] = Date.now();
  const alarms = d.alarms.filter(a => !CALLS.dismissed.has(a.id));

  /* sound: chime while a call rings here; one beep per new alarm */
  const ringing = calls.some(c => c.state === 'ringing' && c.direction === 'incoming');
  let soundOk = true;
  if (ringing && Date.now() - CALLS.ringT > 2900) { soundOk = chime('call'); CALLS.ringT = Date.now(); }
  for (const a of alarms) if (!CALLS.seenAlarms.has(a.id)) { CALLS.seenAlarms.add(a.id); soundOk = chime('alarm') && soundOk; }
  document.title = ringing ? '☎ Call · ' + document.title.replace(/^☎ Call · /, '') : document.title.replace(/^☎ Call · /, '');

  /* audio follows the call: on while it is ours and talking, off otherwise */
  for (const [id, a] of CALLS.audio) {
    const c = d.calls.find(x => x.id === id);
    if (!c || c.state === 'ended') { a.stop(); CALLS.audio.delete(id); }
  }
  for (const c of calls) if (CALLS.mine.has(c.id) && c.state === 'active' && !CALLS.audio.has(c.id)) startTalk(c);

  /* keep the cards that are already there (their video keeps playing); add, update and remove the rest */
  const want = new Set([...calls.map(c => 'c' + c.id), ...alarms.map(a => 'a' + a.id)]);
  $$('.cp-card', host).forEach(el => { if (!want.has(el.dataset.k)) { const p = CALLS.players.get(el.dataset.k); if (p) { p.stop(); CALLS.players.delete(el.dataset.k); } el.remove(); } });
  for (const c of calls) {
    let el = $('[data-k="c' + c.id + '"]', host);
    if (!el) {
      el = document.createElement('div'); el.className = 'cp-card call'; el.dataset.k = 'c' + c.id;
      el.innerHTML = `<div class="cp-video"><div class="camview"></div><span class="cp-live"></span></div><div class="cp-body"></div>`;
      host.prepend(el);
      const cam = await camInfo(c.camera_id);
      if (cam) {
        const pl = livePlayer($('.camview', el), cam, 'grid', (p) => { const b = $('.cp-live', el); if (b) b.textContent = p.mode === 'video' ? 'LIVE' : p.mode === 'mjpeg' ? 'LIVE' : p.mode ? 'PICTURE' : ''; });
        CALLS.players.set(el.dataset.k, pl);
      } else $('.cp-video', el).innerHTML = `<div class="cp-noimg">${icon('phone')}</div>`;
    }
    drawCallCard(el, c, soundOk);
  }
  for (const a of alarms) {
    let el = $('[data-k="a' + a.id + '"]', host);
    if (el) continue;
    el = document.createElement('div'); el.className = 'cp-card alarm sev-' + (a.severity || 'warning'); el.dataset.k = 'a' + a.id;
    el.innerHTML = `<div class="cp-body"><div class="cp-h">${icon('bellring')}<div><b>${esc(a.title || 'Alarm')}</b><span>${esc(a.detail || '')}</span></div><time>${esc(a.time || '')}</time></div>
      <div class="cp-acts">${a.camera_id ? `<button class="dh-btn sm" data-live>${icon('eye')}Live</button>` : ''}${a.event_id ? `<button class="dh-btn sm" data-ev>${icon('list')}Event</button>` : ''}
      <button class="dh-btn sm" data-x>${icon('check')}Dismiss</button></div></div>`;
    host.appendChild(el);
    const lv = $('[data-live]', el); if (lv) lv.onclick = async () => { const cam = await camInfo(a.camera_id); if (cam) camFull(cam); };
    const ev = $('[data-ev]', el); if (ev) ev.onclick = () => go('rec:camera_events:' + a.event_id);
    $('[data-x]', el).onclick = () => { CALLS.dismissed.add(a.id); el.remove(); };
  }
  host.classList.toggle('show', !!(calls.length || alarms.length));
}

function drawCallCard(el, c, soundOk) {
  const mine = CALLS.mine.has(c.id);
  const a = CALLS.audio.get(c.id);
  const elsewhere = c.state === 'active' && !mine;
  const title = c.camera || c.peer || 'Intercom';
  const sub = c.direction === 'incoming' ? (c.state === 'ringing' ? 'is calling' : elsewhere ? 'answered by ' + (c.answered_by || 'someone else') : '') : (c.state === 'ringing' ? 'calling…' : '');
  const time = c.state === 'active' ? fmtSec(c.talk_sec) : c.state === 'ringing' ? fmtSec(c.age) : c.state === 'ended' ? (c.status || 'ended') : '';
  el.classList.toggle('ringing', c.state === 'ringing' && c.direction === 'incoming');
  el.classList.toggle('ended', c.state === 'ended');
  const btn = (k, ic, label, cls) => `<button class="dh-btn ${cls || ''}" data-op="${k}">${icon(ic)}<span>${label}</span></button>`;
  let acts = '';
  if (c.state === 'ringing' && c.direction === 'incoming') acts = btn('answer', 'phone', 'Answer', 'ok') + (c.door ? btn('door', 'door', 'Open door') : '') + btn('hangup', 'phoneoff', 'Decline', 'bad');
  else if (c.state === 'ringing' || c.state === 'connecting') acts = btn('hangup', 'phoneoff', 'Cancel', 'bad');
  else if (c.state === 'active' && mine) acts = btn('mic', a && a.micOn ? 'mic' : 'micoff', a && a.micOn ? 'Mic on' : 'Mic off', a && a.micOn ? 'on' : '') +
    btn('mute', a && a.muted ? 'volumeoff' : 'volume', a && a.muted ? 'Sound off' : 'Sound', a && a.muted ? '' : 'on') +
    (c.via === 'sip' ? btn('keys', 'grid', 'Keys') : '') + (c.door ? btn('door', 'door', 'Open door', 'ok') : '') + btn('hangup', 'phoneoff', 'Hang up', 'bad');
  else if (c.state === 'active') acts = c.door ? btn('door', 'door', 'Open door') : '';
  const note = [
    c.door_opened ? 'Door opened' : '',
    a && a.micErr ? a.micErr : '',
    a && a.spkErr ? 'No sound from the terminal: ' + a.spkErr : '',
    c.state === 'ringing' && c.direction === 'incoming' && soundOk === false ? 'Click anywhere in SOP once to allow the ring sound.' : '',
    c.state === 'ended' && c.note ? c.note : '',
  ].filter(Boolean);
  /* rebuilt only when something changes (a rebuild under the pointer would swallow a click); the clock ticks on its own */
  const html = `<div class="cp-h">${icon(c.direction === 'incoming' ? 'bellring' : 'phone')}<div><b>${esc(title)}</b><span>${esc(sub)} <em class="cp-via">${esc(c.via === 'sip' ? 'SIP' : c.via === 'device' ? 'Device' : c.via === 'http' ? 'Talk-back' : 'Demo')}</em></span></div>
    <time class="cp-time"></time></div>
    ${note.length ? `<div class="cp-note">${note.map(esc).join('<br>')}</div>` : ''}
    <div class="cp-acts">${acts}</div>
    <div class="cp-keys" hidden>${'123456789*0#'.split('').map(k => `<button class="dh-btn sm" data-key="${k}">${k}</button>`).join('')}</div>`;
  el._call = c;
  if (el._html !== html) {
    const keysOpen = $('.cp-keys', el) && !$('.cp-keys', el).hidden;
    el._html = html;
    $('.cp-body', el).innerHTML = html;
    if (keysOpen && $('.cp-keys', el)) $('.cp-keys', el).hidden = false;
    $$('[data-op]', el).forEach(b => b.onclick = () => callOp(el._call, b.dataset.op, el));
    $$('[data-key]', el).forEach(b => b.onclick = async () => { try { await post('sec/call/' + el._call.id, { op: 'dtmf', digits: b.dataset.key }); } catch (e) { toast(e.message, true); } });
  }
  $('.cp-time', el).textContent = (c.state === 'ended' ? '' : (STATE_TXT[c.state] || '') + ' ') + time;
}

function startTalk(c) {
  const a = callAudio(c, () => { const el = $('[data-k="c' + c.id + '"]'); const cur = CALLS.last.find(x => x.id === c.id); if (el && cur) drawCallCard(el, cur); });
  CALLS.audio.set(c.id, a);
  a.startMic();
}

async function callOp(c, op, el) {
  try {
    if (op === 'answer') {
      audioCtx();                                             // this click unlocks sound
      CALLS.mine.add(c.id);
      const r = await post('sec/call/' + c.id, { op: 'answer' });
      if (r.state === 'active' && !CALLS.audio.has(c.id)) startTalk(r);
    } else if (op === 'hangup') { await post('sec/call/' + c.id, { op: 'hangup' }); }
    else if (op === 'door') { const r = await post('sec/call/' + c.id, { op: 'door' }); toast(r.message || 'Door opened'); }
    else if (op === 'mic') { const a = CALLS.audio.get(c.id); if (a) a.setMic(!a.micOn); return; }
    else if (op === 'mute') { const a = CALLS.audio.get(c.id); if (a) a.setMute(!a.muted); return; }
    else if (op === 'keys') { const k = $('.cp-keys', el); k.hidden = !k.hidden; return; }
  } catch (e) { toast(e.message, true); if (op === 'answer') CALLS.mine.delete(c.id); }
  if (CALLS.tick) CALLS.tick();
}

/* SOP calls a terminal (Intercom page, live tiles) */
async function callCamera(cam, via) {
  audioCtx();
  try {
    const r = await post('e/cameras/' + cam.id + '/do/call', via ? { via } : {});
    if (r.call) { CALLS.mine.add(r.call.id); CALLS.cams[cam.id] = CALLS.cams[cam.id] || (cam.live ? cam : undefined); }
    toast(r.message || 'Calling');
    startCallWatch();
    if (CALLS.tick) CALLS.tick();
  } catch (e) { toast(e.message, true); }
}

/* ---------------- Security → Intercom ---------------- */
async function viewIntercom(m) {
  const [d, live, log] = await Promise.all([api('r/sec-calls'), api('r/sec-live?limit=1'), api('e/intercom_calls?limit=25')]);
  for (const c of live.cameras) CALLS.cams[c.id] = c;
  const cams = live.cameras.filter(c => c.kind === 'face_terminal' || c.sip_extension || c.talk || c.has_door);
  const ST = { registered: ['ok', 'Registered'], listening: ['ok', 'Listening'], registering: ['', 'Registering…'], failed: ['bad', 'Failed'], off: ['', 'Off'], unknown: ['', 'Not reported yet'] };
  const pill = (s) => { const x = ST[s] || ['', s || '—']; return `<span class="sip-pill ${x[0]}">${esc(x[1])}</span>`; };
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('phone')}Intercom</h1><p class="sub">Door stations and face terminals call SOP: the call rings on every SOP screen with the live picture,
    you answer with sound both ways and open the door from the call. SOP can also call a terminal.</p></div>
    <div class="row"><button class="btn alt" data-go="e:intercom_calls:list" data-icon="list">Call log</button><button class="btn alt" data-go="e:sip_accounts:list" data-icon="settings">SIP accounts</button>
      ${can('security') ? `<button class="btn gold" data-go="enew:sip_accounts" data-icon="plus">SIP account</button>` : ''}</div></div>
    <div class="dgrid">
      <section class="card c6"><div class="ch"><h2>${icon('phone')}SOP's own SIP phone</h2></div>
        ${d.sip.length ? d.sip.map(s => `<div class="sip-row"><div><b>${esc(s.name)}</b><span>Extension ${esc(s.extension)} · ${s.server ? 'registers with ' + esc(s.server) : 'no server: devices call this computer directly'} · UDP port ${esc(s.port || '')}</span>
            ${s.detail ? `<small>${esc(s.detail)}</small>` : ''}</div>${pill(s.status)}</div>`).join('')
        : `<div class="empty" style="padding:14px 4px">No SIP account yet. Calls still ring SOP through the terminal's own events (talk-back over HTTP);
            add a SIP account so SOP is a real extension that terminals can dial, with sound both ways.</div>`}
        <details class="howto"><summary>How to connect a terminal by SIP</summary><ol class="hint">
          <li><b>With a SIP server</b> (PBX, NVR or the main door station acting as SIP server): create an extension for SOP there, enter the server, extension and password in a SIP account here. When it shows <b>Registered</b>, set the terminal's call button (room / management number) to SOP's extension.</li>
          <li><b>Without a server</b>: leave the server empty. SOP listens on this computer's IP at the local port (5062 unless changed). Set the terminal to call <span class="mono">sip:EXTENSION@SOP-IP:5062</span>.</li>
          <li>Give each terminal its own SIP number in its camera record (<b>Device SIP number</b>) so SOP shows who is calling and SOP can call it back.</li>
          <li>Allow UDP on the SIP port and the audio ports (40000 and up) in this computer's firewall.</li></ol></details></section>
      <section class="card c6"><div class="ch"><h2>${icon('info')}SIP register result: what it means</h2></div>
        <p class="hint" style="font-size:13.5px">A terminal with SIP switched on signs in (<b>registers</b>) with its SIP server when it starts and again every few minutes.
          Each time, it reports the outcome as a <b>SIPRegisterResult</b> event: <b>success</b> means the terminal can make and receive calls through that server;
          <b>failed</b> (wrong password, server unreachable) means its call button will not reach anyone.</p>
        <p class="hint" style="font-size:13.5px">SOP no longer lists every repeat as an event. It shows the latest result as the terminal's <b>SIP status</b> below, and logs only a change (a failed registration is a warning).
          Call events from the device (<b>Invite</b>: someone pressed the call button, <b>Hangup</b>, <b>CallNoAnswered</b>) ring SOP and fill the call log.</p></section>
      <section class="card c12"><div class="ch"><h2>${icon('door')}Door stations &amp; terminals</h2><span class="right hint">${cams.length} device(s)</span></div>
        ${cams.length ? `<div class="tw"><table class="list"><thead><tr><th>Device</th><th>SIP number</th><th>SIP status</th><th>Last result</th><th></th></tr></thead><tbody>
          ${cams.map(c => `<tr><td><b>${esc(c.name)}</b><div class="sm">${esc(c.location || '')}</div></td><td class="mono">${esc(c.sip_extension || '—')}</td><td>${pill(c.sip_status)}</td>
            <td class="sm">${esc(c.sip_detail || '')}${c.sip_checked_at ? '<br>' + esc(fmtDT(c.sip_checked_at)) : ''}</td>
            <td class="right nowrap">${can('security') ? `<button class="btn alt sm" data-call="${esc(c.id)}" data-icon="phone">Call</button>
              <button class="btn alt sm" data-ring="${esc(c.id)}" data-icon="bellring" title="${c.demo ? 'Ring SOP from this demo terminal' : 'Simulate the terminal pressing its call button'}">Test ring</button>
              <button class="btn alt sm" data-go="rec:cameras:${esc(c.id)}" data-icon="edit" title="Camera record">Edit</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="empty" style="padding:14px 4px">No terminals yet. Add a face terminal or door station under Cameras &amp; terminals.</div>'}</section>
      <section class="card c12"><div class="ch"><h2>${icon('clock')}Recent calls</h2><button class="btn alt sm right" data-go="e:intercom_calls:list" data-icon="list">All calls</button></div>
        ${log.length ? `<div class="tw"><table class="list"><thead><tr><th>When</th><th>Device</th><th>Direction</th><th>Via</th><th>Result</th><th>Answered by</th><th class="num">Talk</th><th>Door</th></tr></thead><tbody>
          ${log.map(r => `<tr class="click" data-rec="${esc(r.id)}"><td class="nowrap">${esc(fmtDT(r.started_at))}</td><td>${esc(r.camera_id__label || r.peer || '')}</td><td>${esc(r.direction === 'incoming' ? 'In' : 'Out')}</td>
            <td>${esc(String(r.via || '').toUpperCase())}</td><td><span class="st tone-${r.status === 'missed' || r.status === 'failed' ? 'bad' : r.status === 'ended' || r.status === 'answered' ? 'good' : 'mute'}">${esc(r.status)}</span></td>
            <td>${esc(r.answered_by || '')}</td><td class="num">${r.duration_sec ? fmtSec(r.duration_sec) : ''}</td><td>${r.door_opened === '1' || r.door_opened === true ? 'Opened' : ''}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="empty" style="padding:14px 4px">No calls yet.</div>'}</section>
    </div>`;
  iconize(m);
  $$('[data-go]', m).forEach(b => b.onclick = () => go(b.dataset.go));
  $$('[data-rec]', m).forEach(r => r.onclick = () => go('rec:intercom_calls:' + r.dataset.rec));
  $$('[data-call]', m).forEach(b => b.onclick = () => callCamera(CALLS.cams[b.dataset.call]));
  $$('[data-ring]', m).forEach(b => b.onclick = async () => {
    audioCtx();
    try { const r = await post('e/cameras/' + b.dataset.ring + '/do/simulate', { category: 'call' }); toast(r.message); startCallWatch(); if (CALLS.tick) CALLS.tick(); }
    catch (e) { toast(e.message, true); }
  });
  /* status changes while the page is open */
  const t = setInterval(async () => {
    if (!document.body.contains(m) || S.view !== 'sec:intercom') return clearInterval(t);
    if (document.hidden) return;
    try { const x = await api('r/sec-calls'); $$('.sip-row', m).forEach((row, i) => { const s = x.sip[i]; if (s) row.querySelector('.sip-pill').outerHTML = pill(s.status); }); } catch (e) { /* keep */ }
  }, 5000);
}

/* ---------------- Security → Smart rules ---------------- */
const RULE_NEEDS = {
  tripwire: { geo: 'line', dir: ['a_to_b', 'b_to_a', 'both'], obj: true },
  intrusion: { geo: 'area', dir: ['enter', 'exit', 'both'], obj: true, dur: true },
  loitering: { geo: 'area', obj: true, dur: true },
  abandoned: { geo: 'area', dur: true },
  missing: { geo: 'area', dur: true },
  parking: { geo: 'area', obj: true, dur: true },
  crowd: { geo: 'area', count: true, dur: true },
  people_count: { geo: 'area', count: true },
  face_detect: { geo: 'area?' },
  motion: { geo: 'area?' },
  tamper: { geo: null },
};
const RULE_HELP = {
  tripwire: 'Click two points to draw the line. Side A is on the left when you look from point 1 to point 2.',
  intrusion: 'Click to outline the protected area (3 or more points). It fires when someone enters, leaves or is inside.',
  loitering: 'Outline the area. It fires when someone stays there longer than the minimum time.',
  abandoned: 'Outline the area. It fires when an object is left there longer than the minimum time.',
  missing: 'Outline the area around the object. It fires when the object is taken away.',
  parking: 'Outline the no-parking area. It fires when a vehicle stops there longer than the minimum time.',
  crowd: 'Outline the area. It fires when at least the given number of people gather there.',
  people_count: 'Outline the counting area. The camera reports how many people are inside.',
  face_detect: 'Optional: outline where faces are looked for. Empty = the whole picture.',
  motion: 'Optional: outline where motion counts. Empty = the whole picture.',
  tamper: 'Fires when the lens is covered, sprayed or turned away. Nothing to draw.',
};

async function viewSmartRules(m, camId) {
  const live = await api('r/sec-live?limit=1');
  for (const c of live.cameras) CALLS.cams[c.id] = c;
  const cams = live.cameras.filter(c => c.protocol !== 'webhook' || true);
  if (!cams.length) { m.innerHTML = `<h1>${hicon('target')}Smart rules</h1><div class="empty">No cameras yet. Add one under Cameras &amp; terminals.</div>`; return; }
  const cam = cams.find(c => c.id === camId) || cams.find(c => c.id === S.ruleCam) || cams[0];
  S.ruleCam = cam.id;
  let rules = await api('e/camera_rules?f_camera_id=' + encodeURIComponent(cam.id));
  const F = Object.fromEntries(ENT('camera_rules').fields.map(f => [f.name, f]));
  const defaults = () => { const o = {}; for (const f of ENT('camera_rules').fields) if (f.default !== undefined) o[f.name] = f.default; return { ...o, camera_id: cam.id, name: '', geometry: '{}' }; };
  const st = { sel: rules[0] ? rules[0].id : null, draft: null, dirty: false };
  const bool = (v) => v === true || v === '1' || v === 1;
  const geo = (r) => { try { const g = JSON.parse(r.geometry || '{}') || {}; return { line: g.line || [], region: g.region || [] }; } catch (e) { return { line: [], region: [] }; } };
  const cur = () => st.draft;
  const pickRule = (id) => {
    if (st.dirty && !confirm('Discard the changes to this rule?')) return false;
    st.sel = id; st.dirty = false;
    const r = rules.find(x => x.id === id);
    st.draft = r ? { ...r, geometry: r.geometry || '{}' } : null;
    return true;
  };
  pickRule(st.sel);

  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('target')}Smart rules</h1><p class="sub">Draw lines and areas on the camera picture, choose what the camera does (record, buzzer, light, relay)
      and what SOP does (alert, ring screens, open a door, ticket). <b>Send to camera</b> programs the camera's own analytics.</p></div>
    <div class="row"><select id="rcam" aria-label="Camera">${cams.map(c => `<option value="${esc(c.id)}" ${c.id === cam.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      ${can('security') ? `<button class="btn alt" id="rread" data-icon="download">Read from camera</button><button class="btn gold" id="rnew" data-icon="plus">New rule</button>` : ''}</div></div>
    <div class="rulesgrid">
      <section class="card rdraw"><div class="ch"><h2>${icon('camera')}${esc(cam.name)}</h2><span class="right hint" id="rhint"></span></div>
        <div class="rcanvas" id="rcv"><img id="rimg" alt="${esc(cam.name)}" src="/cam/${esc(cam.id)}/snapshot?t=${Date.now()}"><svg id="rsvg" aria-label="Drawn lines and areas"></svg></div>
        <div class="rtools"><button class="dh-btn sm" id="rclear">${icon('undo')}Clear drawing</button><button class="dh-btn sm" id="rundo">${icon('undo')}Remove last point</button>
          <button class="dh-btn sm" id="rsnap">${icon('refresh')}New picture</button><span class="hint" id="rpts"></span></div>
        <div class="rlist" id="rlist"></div>
        <div class="attline hint" id="rattn"></div></section>
      <section class="card rform" id="rform"></section>
    </div>`;
  iconize(m);
  $('#rcam').onchange = () => { if (!st.dirty || confirm('Discard the changes to this rule?')) go('sec:rules:' + $('#rcam').value); };
  if ($('#rnew')) $('#rnew').onclick = () => { if (!pickRule(null)) return; st.draft = defaults(); st.draft.name = 'Rule ' + (rules.length + 1); st.dirty = true; drawAll(); };
  if ($('#rread')) $('#rread').onclick = async () => {
    try { const r = await post('e/cameras/' + cam.id + '/do/read_rules', {}); toast(r.message); st.dirty = false; go('sec:rules:' + cam.id, { nohash: true }); }
    catch (e) { toast(e.message, true); }
  };
  $('#rsnap').onclick = () => { $('#rimg').src = '/cam/' + cam.id + '/snapshot?t=' + Date.now(); };
  $('#rimg').onload = () => drawSvg();
  $('#rclear').onclick = () => { const d = cur(); if (!d) return; d.geometry = '{}'; st.dirty = true; drawSvg(); drawForm(); };
  $('#rundo').onclick = () => { const d = cur(); if (!d) return; const g = geo(d); const key = (RULE_NEEDS[d.type] || {}).geo === 'line' ? 'line' : 'region'; g[key].pop(); d.geometry = JSON.stringify(g); st.dirty = true; drawSvg(); };
  const attn = cam.attendance_role === 'both' ? `Attendance on this camera: both ways, direction from <b>${esc({ device: 'the device', line: 'the attendance line', time: 'the time of day', alternate: 'alternating IN / OUT' }[cam.direction_source] || cam.direction_source)}</b>.
    ${cam.direction_source === 'line' ? 'Mark one line rule as <b>attendance line</b>; crossing ' + (cam.line_in_dir === 'b_to_a' ? 'B → A' : 'A → B') + ' counts as IN.' : ''} <a href="#${encodeURIComponent('rec:cameras:' + cam.id)}">Change in the camera record</a>`
    : cam.attendance_role && cam.attendance_role !== 'none' ? `Attendance on this camera: ${cam.attendance_role === 'entry' ? 'every pass is IN' : 'every pass is OUT'}. <a href="#${encodeURIComponent('rec:cameras:' + cam.id)}">Change</a>` : '';
  $('#rattn').innerHTML = attn;

  /* ---- the drawing ---- */
  const svg = $('#rsvg'), box = $('#rcv');
  const size = () => { const r = box.getBoundingClientRect(); return { w: r.width || 1, h: r.height || 1 }; };
  const toXY = (ev) => { const r = box.getBoundingClientRect(); return [Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height))]; };
  function shape(r, active, W, H) {
    const g = geo(r), need = RULE_NEEDS[r.type] || {};
    const P = ([x, y]) => [x * W, y * H];
    let s = '';
    const cls = active ? 'act' : 'oth';
    if (need.geo === 'line' && g.line.length) {
      const [a, b] = [P(g.line[0]), g.line[1] ? P(g.line[1]) : null];
      if (b) {
        s += `<line class="rl ${cls}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`;
        const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
        const nx = dy / len, ny = -dx / len;              // pointing to side A (left of point 1 → point 2)
        const off = 26;
        const la = cam.attendance_role === 'both' && bool(r.attendance_line) ? cam.side_a : 'A', lb = cam.attendance_role === 'both' && bool(r.attendance_line) ? cam.side_b : 'B';
        s += `<g class="rside ${cls}"><circle cx="${mx + nx * off}" cy="${my + ny * off}" r="11"/><text x="${mx + nx * off}" y="${my + ny * off + 4}">A</text>
          <circle cx="${mx - nx * off}" cy="${my - ny * off}" r="11"/><text x="${mx - nx * off}" y="${my - ny * off + 4}">B</text></g>`;
        if (active && la !== 'A') s += `<text class="rsidel" x="${mx + nx * (off + 24)}" y="${my + ny * (off + 24) + 4}">${esc(la)}</text><text class="rsidel" x="${mx - nx * (off + 24)}" y="${my - ny * (off + 24) + 4}">${esc(lb)}</text>`;
        const arrow = (sgn) => { const x0 = mx + nx * 10 * sgn, y0 = my + ny * 10 * sgn, x1 = mx - nx * 10 * sgn, y1 = my - ny * 10 * sgn;
          return `<line class="rarrow ${cls}" x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" marker-end="url(#rah${active ? 'a' : 'o'})"/>`; };
        if (r.direction === 'a_to_b' || r.direction === 'both' || !r.direction) s += arrow(1);
        if (r.direction === 'b_to_a' || r.direction === 'both' || !r.direction) s += arrow(-1);
        const right = b[0] > W * 0.7;                      // keep the name inside the picture
        s += `<text class="rname ${cls}" x="${b[0] + (right ? -6 : 6)}" y="${b[1] - 12}" text-anchor="${right ? 'end' : 'start'}">${esc(r.name)}</text>`;
      }
      if (active) g.line.forEach((p, i) => { const [x, y] = P(p); s += `<circle class="rh" data-h="line:${i}" cx="${x}" cy="${y}" r="8"/><text class="rhn" x="${x}" y="${y - 12}">${i + 1}</text>`; });
    } else if (need.geo && g.region.length) {
      const pts = g.region.map(P);
      s += `<polygon class="ra ${cls}" points="${pts.map(p => p.join(',')).join(' ')}"/>`;
      const right = pts[0][0] > W * 0.7;
      s += `<text class="rname ${cls}" x="${pts[0][0] + (right ? -6 : 6)}" y="${Math.max(14, pts[0][1] - 6)}" text-anchor="${right ? 'end' : 'start'}">${esc(r.name)}</text>`;
      if (active) pts.forEach(([x, y], i) => { s += `<circle class="rh" data-h="region:${i}" cx="${x}" cy="${y}" r="8"/>`; });
    }
    return s;
  }
  function drawSvg() {
    const { w, h } = size();
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    const d = cur();
    const others = rules.filter(r => !d || r.id !== d.id).filter(r => bool(r.active));
    svg.innerHTML = `<defs>${['a', 'o'].map(k => `<marker id="rah${k}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" class="rmk ${k}"/></marker>`).join('')}</defs>` +
      others.map(r => shape(r, false, w, h)).join('') + (d ? shape(d, true, w, h) : '');
    const need = d ? RULE_NEEDS[d.type] || {} : {};
    const g = d ? geo(d) : { line: [], region: [] };
    $('#rhint').textContent = d ? RULE_HELP[d.type] || '' : 'Pick a rule or make a new one.';
    $('#rpts').textContent = d && need.geo ? (need.geo === 'line' ? g.line.length + ' / 2 points' : g.region.length + ' point(s)' + (g.region.length && g.region.length < 3 && need.geo === 'area' ? ' (3 or more needed)' : '')) : '';
    box.classList.toggle('drawing', !!(d && need.geo && can('security')));
  }
  let drag = null, moved = false;
  svg.addEventListener('pointerdown', (ev) => {
    const d = cur(); if (!d || !can('security')) return;
    const need = RULE_NEEDS[d.type] || {}; if (!need.geo) return;
    const h = ev.target.closest('[data-h]');
    if (h) { const [k, i] = h.dataset.h.split(':'); drag = { k, i: Number(i) }; moved = false; svg.setPointerCapture(ev.pointerId); ev.preventDefault(); return; }
    const g = geo(d), p = toXY(ev).map(v => Math.round(v * 1000) / 1000);
    if (need.geo === 'line') { if (g.line.length >= 2) g.line = []; g.line.push(p); }
    else { if (g.region.length >= 20) return toast('20 points at most', true); g.region.push(p); }
    d.geometry = JSON.stringify(g); st.dirty = true; drawSvg();
  });
  svg.addEventListener('pointermove', (ev) => {
    if (!drag) return; const d = cur(); const g = geo(d);
    g[drag.k][drag.i] = toXY(ev).map(v => Math.round(v * 1000) / 1000); moved = true;
    d.geometry = JSON.stringify(g); st.dirty = true; drawSvg();
  });
  svg.addEventListener('pointerup', () => { drag = null; });
  svg.addEventListener('dblclick', (ev) => {
    const h = ev.target.closest('[data-h]'); const d = cur(); if (!h || !d) return;
    const [k, i] = h.dataset.h.split(':'); const g = geo(d); g[k].splice(Number(i), 1); d.geometry = JSON.stringify(g); st.dirty = true; drawSvg();
  });
  const ro = new ResizeObserver(() => { if (!document.body.contains(box)) return ro.disconnect(); drawSvg(); });
  ro.observe(box);

  /* ---- the list ---- */
  function drawList() {
    const typeL = (t) => optLabel(F.type, t);
    $('#rlist').innerHTML = rules.length || st.draft ? `<table class="list"><thead><tr><th>Rule</th><th>Type</th><th>On</th><th>On camera</th><th class="num">Fired</th></tr></thead><tbody>
      ${rules.map(r => `<tr class="click ${st.draft && r.id === st.draft.id ? 'sel' : ''}" data-r="${esc(r.id)}"><td><b>${esc(r.name)}</b>${bool(r.attendance_line) ? ' <span class="st tone-good">Attendance line</span>' : ''}</td>
        <td class="sm">${esc(typeL(r.type))}</td><td>${bool(r.active) ? 'Yes' : '<span class="st tone-mute">Off</span>'}</td>
        <td class="sm">${r.pushed_at ? esc(fmtDT(r.pushed_at)) : '<span class="hint">not sent</span>'}</td><td class="num">${Number(r.fired_count) || ''}</td></tr>`).join('')}
      ${st.draft && !st.draft.id ? `<tr class="sel"><td><b>${esc(st.draft.name || 'New rule')}</b> <span class="st tone-mute">New</span></td><td class="sm">${esc(typeL(st.draft.type))}</td><td></td><td></td><td></td></tr>` : ''}</tbody></table>`
      : '<div class="empty" style="padding:14px 4px">No smart rules on this camera yet. Press <b>New rule</b>, or <b>Read from camera</b> to bring in the rules already set on it.</div>';
    $$('[data-r]', $('#rlist')).forEach(tr => tr.onclick = () => { if (pickRule(tr.dataset.r)) drawAll(); });
  }

  /* ---- the form ---- */
  function drawForm() {
    const d = cur(), f = $('#rform');
    if (!d) { f.innerHTML = `<div class="empty" style="padding:30px 10px">${icon('target')}<br>Pick a rule on the left, or press <b>New rule</b>.</div>`; return; }
    const need = RULE_NEEDS[d.type] || {};
    const ro = !can('security');
    const sel = (name, opts) => `<select data-f="${name}" ${ro ? 'disabled' : ''}>${opts.map(o => `<option value="${esc(o.v)}" ${String(d[name] ?? '') === String(o.v) ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}</select>`;
    const optsOf = (name, only) => F[name].options.filter(o => !only || only.includes(o.v));
    const inp = (name, type, extra) => `<input data-f="${name}" type="${type}" value="${esc(d[name] ?? '')}" ${ro ? 'disabled' : ''} ${extra || ''}>`;
    const chk = (name) => `<label class="rchk"><input type="checkbox" data-f="${name}" ${bool(d[name]) ? 'checked' : ''} ${ro ? 'disabled' : ''}><span>${esc(F[name].label)}</span></label>`;
    const fld = (label, html, hint) => `<div class="rf"><label>${esc(label)}</label>${html}${hint ? `<small class="hint">${esc(hint)}</small>` : ''}</div>`;
    const doorCams = cams.filter(c => c.has_door);
    f.innerHTML = `<div class="ch"><h2>${icon('target')}${d.id ? esc(d.name) : 'New rule'}</h2>${d.id && st.dirty ? '<span class="right st tone-mute">Not saved</span>' : ''}</div>
      <div class="rfgrid">
        ${fld('Rule name', inp('name', 'text', 'maxlength="60" required'), 'The camera sends this name with each event.')}
        ${fld('Rule type', sel('type', optsOf('type')))}
        ${chk('active')}
        ${d.type === 'tripwire' ? chk('attendance_line') : ''}
      </div>
      ${need.dir || need.obj || need.dur || need.count || d.type !== 'tamper' ? `<h3 class="rsec">Detection</h3><div class="rfgrid">
        ${need.dir ? fld('Direction', sel('direction', optsOf('direction', need.dir))) : ''}
        ${need.obj ? fld('Detect', sel('objects', optsOf('objects'))) : ''}
        ${fld('Sensitivity (1-10)', inp('sensitivity', 'number', 'min="1" max="10"'))}
        ${need.dur ? fld('Minimum time (s)', inp('min_duration', 'number', 'min="0" max="3600"')) : ''}
        ${need.count ? fld('People at least', inp('min_count', 'number', 'min="1" max="500"')) : ''}
      </div>` : ''}
      <h3 class="rsec">Schedule</h3><div class="rfgrid">
        <div class="rf span2"><label>Days</label><div class="rdays">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(x => `<label><input type="checkbox" data-day="${x}" ${!d.days || String(d.days).toLowerCase().includes(x.toLowerCase()) ? 'checked' : ''} ${ro ? 'disabled' : ''}>${x}</label>`).join('')}</div></div>
        ${fld('From', inp('from_time', 'time'))}${fld('Until', inp('to_time', 'time'))}
      </div>
      <h3 class="rsec">What the camera does</h3><div class="rfgrid">
        ${['link_record', 'link_snapshot', 'link_beep', 'link_light', 'link_voice', 'link_email'].map(chk).join('')}
        ${fld('Alarm output (relay)', inp('link_alarm_out', 'number', 'min="0" max="16"'), '0 = none')}${fld('Relay on for (s)', inp('link_alarm_sec', 'number', 'min="1" max="600"'))}
      </div>
      <h3 class="rsec">What SOP does</h3><div class="rfgrid">
        ${chk('sop_alert')}${chk('sop_ring')}${chk('sop_ticket')}
        ${fld('Door', sel('sop_door', optsOf('sop_door')))}
        ${fld('Door on device', `<select data-f="sop_door_camera_id" ${ro ? 'disabled' : ''}><option value="">This camera</option>${doorCams.map(c => `<option value="${esc(c.id)}" ${d.sop_door_camera_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>`)}
        ${fld('Wait between actions (s)', inp('cooldown_sec', 'number', 'min="0" max="86400"'))}
        <div class="rf span2"><label>Call webhook (URL)</label>${inp('sop_webhook', 'url', 'placeholder="https://"')}</div>
      </div>
      ${d.id && (d.push_result || d.last_fired_at) ? `<div class="rres hint">${d.push_result ? esc(d.push_result) + (d.pushed_at ? ' · ' + esc(fmtDT(d.pushed_at)) : '') : ''}${d.last_fired_at ? '<br>Last triggered ' + esc(fmtDT(d.last_fired_at)) + ' · ' + (Number(d.fired_count) || 0) + ' time(s)' : ''}</div>` : ''}
      ${ro ? '' : `<div class="acts rfacts"><button class="btn gold" id="rsave" data-icon="save">Save</button><button class="btn alt" id="rpush" data-icon="upload">Save &amp; send to camera</button>
        ${d.id ? `<button class="btn alt" id="rtest" data-icon="zap">Test</button><button class="btn alt bad" id="rdel" data-icon="trash">Delete</button>` : `<button class="btn alt" id="rcancel">Cancel</button>`}</div>`}`;
    iconize(f);
    $$('[data-f]', f).forEach(el => el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', () => {
      const k = el.dataset.f;
      d[k] = el.type === 'checkbox' ? el.checked : el.value;
      st.dirty = true;
      if (k === 'type') {
        const nd = RULE_NEEDS[d.type] || {};
        if (nd.dir && !nd.dir.includes(d.direction)) d.direction = 'both';
        const g = geo(d); if (nd.geo === 'line') g.region = []; else g.line = []; d.geometry = JSON.stringify(g);
        drawForm();
      }
      if (['type', 'direction', 'name', 'attendance_line', 'active'].includes(k)) { drawSvg(); drawList(); }
    }));
    $$('[data-day]', f).forEach(el => el.onchange = () => { d.days = $$('[data-day]', f).filter(x => x.checked).map(x => x.dataset.day).join(','); st.dirty = true; });
    if (ro) return;
    const save = async () => {
      const body = {};
      for (const k of Object.keys(F)) if (!F[k].readonly && d[k] !== undefined) body[k] = d[k];
      for (const k of Object.keys(F)) if (F[k].type === 'bool' && body[k] !== undefined) body[k] = bool(body[k]);
      if (d.id) body.id = d.id;
      body.camera_id = cam.id;
      const r = await post('e/camera_rules', body);
      st.dirty = false;
      rules = await api('e/camera_rules?f_camera_id=' + encodeURIComponent(cam.id));
      st.sel = r.id; st.draft = { ...rules.find(x => x.id === r.id) };
      return r;
    };
    $('#rsave').onclick = async () => { try { await save(); toast('Rule saved'); drawAll(); } catch (e) { toast(e.message, true); } };
    $('#rpush').onclick = async () => {
      try {
        const r = await save();
        let msg;
        try { msg = (await post('e/camera_rules/' + r.id + '/do/push', {})).message; }
        catch (e) { msg = null; toast('Saved, but the camera refused it: ' + e.message, true); }
        rules = await api('e/camera_rules?f_camera_id=' + encodeURIComponent(cam.id));
        st.draft = { ...rules.find(x => x.id === r.id) };
        if (msg) toast(msg);
        drawAll();
      } catch (e) { toast(e.message, true); }
    };
    if ($('#rtest')) $('#rtest').onclick = async () => {
      try { if (st.dirty) await save(); const r = await post('e/camera_rules/' + d.id + '/do/test', {}); toast(r.message);
        rules = await api('e/camera_rules?f_camera_id=' + encodeURIComponent(cam.id)); st.draft = { ...rules.find(x => x.id === d.id) }; drawAll(); if (CALLS.tick) CALLS.tick(); }
      catch (e) { toast(e.message, true); }
    };
    if ($('#rdel')) $('#rdel').onclick = () => dialog(`<h2>Delete "${esc(d.name)}"?</h2><p class="sub">The rule is removed from SOP. On the camera it stays until you remove it there (or send another rule with the same name).</p>
      <div class="acts"><button class="btn alt" data-close>Cancel</button><button class="btn bad" id="rdok">Delete</button></div>`, (dl, close) => {
      $('#rdok', dl).onclick = async () => {
        try { await del('e/camera_rules/' + d.id); close(); rules = rules.filter(x => x.id !== d.id); st.dirty = false; pickRule(rules[0] ? rules[0].id : null); drawAll(); toast('Deleted'); }
        catch (e) { close(); toast(e.message, true); }
      };
    });
    if ($('#rcancel')) $('#rcancel').onclick = () => { st.dirty = false; pickRule(rules[0] ? rules[0].id : null); drawAll(); };
  }
  function drawAll() { drawList(); drawForm(); drawSvg(); }
  drawAll();
}
