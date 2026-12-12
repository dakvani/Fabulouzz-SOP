'use strict';
/* Live video for cameras and face terminals.

   Browsers cannot open RTSP, so SOP relays the camera's stream:

     video  RTSP -> FFmpeg -> fragmented MP4 -> the browser's own decoder (Media Source).
            The camera's H.264 / H.265 is copied, not re-encoded: full resolution and frame
            rate, almost no server CPU, hardware decoding in the browser. H.265 is converted
            to H.264 only for a browser that cannot play H.265 (or when the camera says so).
     mjpeg  the camera's own HTTP motion-JPEG stream (Dahua mjpg/video.cgi, Hikvision
            httpPreview), relayed frame by frame. No extra software on the server.
     picture still pictures, refreshed by the browser (the fallback).

   One connection per camera stream is shared by every viewer; it closes a few seconds
   after the last viewer leaves. New viewers start at once from the last key frame. The
   camera's password is only ever used here, on the server. */
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { DbError } = require('../store/repo');
const sec = require('./security');

const bad = (msg, status) => { throw new DbError(msg, status || 400); };
const MAX_HUBS = Number(process.env.SOP_MAX_STREAMS) || 32;
const MAX_VIEWERS = 25;
const LINGER_MS = 8000;
const hash = (o) => crypto.createHash('md5').update(JSON.stringify(o)).digest('hex').slice(0, 12);

/* ---------------- FFmpeg ---------------- */
/* FFmpeg installed with `winget install Gyan.FFmpeg`, for servers started before PATH changed */
function wingetFfmpeg() {
  const fs = require('fs');
  const base = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet');
  if (!base) return [];
  const out = [path.join(base, 'Links', 'ffmpeg.exe')];
  try {
    for (const pkg of fs.readdirSync(path.join(base, 'Packages')).filter(d => /^Gyan\.FFmpeg/i.test(d))) {
      for (const sub of fs.readdirSync(path.join(base, 'Packages', pkg))) out.push(path.join(base, 'Packages', pkg, sub, 'bin', 'ffmpeg.exe'));
    }
  } catch (e) { /* no winget packages */ }
  return out.filter(p => fs.existsSync(p));
}
let FF;
function ffmpeg(recheck) {
  if (FF !== undefined && !recheck) return FF;
  const root = path.join(__dirname, '..', '..');
  const cands = [process.env.SOP_FFMPEG, path.join(root, 'tools', 'ffmpeg', 'ffmpeg.exe'), path.join(root, 'tools', 'ffmpeg', 'bin', 'ffmpeg.exe'),
    path.join(root, 'tools', 'ffmpeg', 'ffmpeg'), 'ffmpeg', ...wingetFfmpeg()].filter(Boolean);
  FF = null;
  for (const c of cands) {
    const js = /\.js$/i.test(c);
    const cmd = js ? process.execPath : c, pre = js ? [c] : [];
    try {
      const r = spawnSync(cmd, [...pre, '-hide_banner', '-version'], { timeout: 6000, windowsHide: true });
      if (r.status === 0) {
        const first = String(r.stdout).split(/\r?\n/)[0];
        FF = { cmd, pre, path: c, version: (/version (\S+)/.exec(first) || [])[1] || 'unknown', x264: /enable-libx264/.test(String(r.stdout)) };
        break;
      }
    } catch (e) { /* try the next one */ }
  }
  return FF;
}

/* ---------------- what each camera can play ---------------- */
function subOf(u) {
  if (/subtype=0/i.test(u)) return u.replace(/subtype=0/i, 'subtype=1');
  if (/\/Streaming\/Channels\/\d+01\b/i.test(u)) return u.replace(/(\/Streaming\/Channels\/\d+)01\b/i, '$102');
  return u;
}
const rtspBase = (cam) => String(cam.stream_url || sec.streamUrl(cam) || '').trim();
function rtspFor(cam, q) {
  const main = rtspBase(cam);
  let u = q === 'sub' ? (String(cam.stream_url_sub || '').trim() || subOf(main)) : main;
  if (!u) bad('This camera has no RTSP stream address.');
  if (!/^rtsps?:\/\/[^\s]+$/i.test(u)) bad('The stream address must start with rtsp://');
  try {
    const url = new URL(u);
    if (!url.username && cam.username) { url.username = cam.username; url.password = cam.password || ''; }
    return url.toString();
  } catch (e) { bad('The stream address is not valid.'); }
}
const hasMjpeg = (cam) => (cam.protocol === 'dahua_http' || sec.isHik(cam)) && !!cam.ip_address;
function mjpegPath(cam, q) {
  const ch = Math.max(1, Number(cam.channel) || 1);
  if (sec.isHik(cam)) return '/ISAPI/Streaming/channels/' + ch + (q === 'sub' ? '02' : '01') + '/httpPreview';
  return '/cgi-bin/mjpg/video.cgi?channel=' + ch + '&subtype=' + (q === 'sub' ? 1 : 0);
}

/* the best way to show a camera; the browser falls back video -> mjpeg -> picture by itself */
function plan(cam) {
  if (sec.isDemo(cam)) return { mode: 'picture', demo: true };
  const want = cam.live_mode || 'auto';
  const rtsp = !!rtspBase(cam);
  const ff = ffmpeg();
  if (want === 'picture') return { mode: 'picture' };
  if ((want === 'auto' || want === 'video') && rtsp && ff) return { mode: 'video', fallback: hasMjpeg(cam) ? 'mjpeg' : 'picture' };
  if (want === 'mjpeg' || hasMjpeg(cam)) return { mode: hasMjpeg(cam) ? 'mjpeg' : 'picture', fallback: 'picture', note: want === 'video' && !ff ? 'FFmpeg is not installed on the server' : '' };
  return { mode: 'picture', note: rtsp && !ff ? 'Install FFmpeg on the server for full-motion video' : '' };
}

/* ---------------- MP4 boxes ---------------- */
function codecOf(init) {
  const hex = (n) => n.toString(16).padStart(2, '0');
  let i = init.indexOf('avcC');
  if (i > 0) return { codec: 'avc1.' + hex(init[i + 5]) + hex(init[i + 6]) + hex(init[i + 7]), ...dims(init, ['avc1', 'avc3']), name: 'H.264' };
  i = init.indexOf('hvcC');
  if (i > 0) {
    const b = init[i + 5];
    const space = ['', 'A', 'B', 'C'][b >> 6], tier = (b >> 5) & 1 ? 'H' : 'L', prof = b & 0x1f;
    let compat = init.readUInt32BE(i + 6), rev = 0;
    for (let k = 0; k < 32; k++) { rev = (rev << 1) | (compat & 1); compat >>>= 1; }
    const cons = [...init.subarray(i + 10, i + 16)];
    while (cons.length && cons[cons.length - 1] === 0) cons.pop();
    const entry = init.indexOf('hvc1') > 0 ? 'hvc1' : 'hev1';
    return { codec: entry + '.' + space + prof + '.' + (rev >>> 0).toString(16) + '.' + tier + init[i + 16] + cons.map(x => '.' + x.toString(16)).join(''),
      ...dims(init, ['hvc1', 'hev1']), name: 'H.265' };
  }
  return { codec: 'avc1.640028', name: 'video', width: 0, height: 0 };
}
function dims(init, types) {
  for (const t of types) {
    const i = init.indexOf(t);
    if (i > 0 && i + 32 <= init.length) return { width: init.readUInt16BE(i + 28), height: init.readUInt16BE(i + 30) };
  }
  return { width: 0, height: 0 };
}
/* does this fragment start with a key frame? (trun first-sample flags, else tfhd defaults) */
function isKeyFragment(moof) {
  const flagsKey = (f) => !(f & 0x10000);
  const t = moof.indexOf('trun');
  if (t < 0) return true;
  const fl = moof.readUInt32BE(t + 4) & 0xffffff;
  let o = t + 12;
  if (fl & 0x1) o += 4;
  if (fl & 0x4) return flagsKey(moof.readUInt32BE(o));
  if (fl & 0x400) { let s = o; if (fl & 0x100) s += 4; if (fl & 0x200) s += 4; return flagsKey(moof.readUInt32BE(s)); }
  const h = moof.indexOf('tfhd');
  if (h > 0) {
    const hf = moof.readUInt32BE(h + 4) & 0xffffff;
    let p = h + 12;
    if (hf & 0x1) p += 8; if (hf & 0x2) p += 4; if (hf & 0x8) p += 4; if (hf & 0x10) p += 4;
    if (hf & 0x20) return flagsKey(moof.readUInt32BE(p));
  }
  return true;
}

/* ---------------- shared relays ---------------- */
const hubs = new Map();

class Hub {
  constructor(key, kind, label, camId) {
    Object.assign(this, { key, kind, label, camId, viewers: new Set(), started: Date.now(), bytes: 0, frames: 0, error: '', closed: false });
    this.init = null; this.info = null; this.gop = []; this.last = null; this.lastType = 'image/jpeg';
    this.waiters = []; this.timer = null; this.rate = { at: Date.now(), bytes: 0, frames: 0, kbps: 0, fps: 0 };
  }
  tick(n, frames) {
    this.bytes += n; this.frames += frames || 0;
    const r = this.rate, now = Date.now();
    r.bytes += n; r.frames += frames || 0;
    if (now - r.at >= 2000) { r.kbps = Math.round(r.bytes * 8 / (now - r.at)); r.fps = Math.round(r.frames * 10000 / (now - r.at)) / 10; r.at = now; r.bytes = 0; r.frames = 0; }
  }
  ready() { return new Promise((res, rej) => { if (this.init || this.last) return res(); if (this.closed) return rej(new Error(this.error || 'The stream stopped.')); this.waiters.push([res, rej]); }); }
  wake(err) { const w = this.waiters; this.waiters = []; for (const [res, rej] of w) err ? rej(err) : res(); }
  add(v) { if (this.timer) { clearTimeout(this.timer); this.timer = null; } this.viewers.add(v); }
  drop(v) {
    this.viewers.delete(v);
    if (!this.viewers.size && !this.timer && !this.closed) this.timer = setTimeout(() => this.stop('no viewers'), LINGER_MS);
  }
  stop(why) {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    hubs.delete(this.key);
    if (why && !this.error && why !== 'no viewers') this.error = why;
    try { this.kill && this.kill(); } catch (e) { /* already gone */ }
    this.wake(new Error(this.error || 'The stream stopped.'));
    for (const v of this.viewers) { try { v.res.end(); } catch (e) { /* closed */ } }
    this.viewers.clear();
  }
}

const clean = (s) => String(s || '').replace(/rtsps?:\/\/[^@\s/]*@/gi, 'rtsp://***@').replace(/\s+/g, ' ').trim().slice(-300);

/* RTSP -> FFmpeg -> fragmented MP4 */
function startVideo(key, cam, q, tx) {
  const ff = ffmpeg();
  if (!ff) bad('FFmpeg is not installed on the server, so full-motion video is not available. MJPEG or still pictures are used instead.', 501);
  if (tx && !ff.x264 && !/\.js$/i.test(ff.path)) bad('This FFmpeg build cannot convert to H.264 (no libx264).', 501);
  const url = rtspFor(cam, q);
  const hub = new Hub(key, 'video', cam.name + ' · ' + (q === 'sub' ? 'sub' : 'main') + (tx ? ' · converted' : ''), cam.id);
  const args = [...ff.pre, '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-fflags', '+nobuffer+genpts', '-flags', 'low_delay', '-rtsp_transport', 'tcp', '-timeout', '10000000',
    '-analyzeduration', '1500000', '-probesize', '2000000', '-i', url, '-an', '-sn', '-dn',
    ...(tx ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-g', '30', '-bf', '0']
      : ['-c:v', 'copy']),
    '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '250000', 'pipe:1'];
  const proc = spawn(ff.cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  hub.kill = () => proc.kill('SIGKILL');
  let buf = Buffer.alloc(0), initParts = [], moof = null, errText = '';
  proc.stderr.on('data', d => { errText = (errText + d).slice(-2000); });
  proc.on('error', e => hub.stop('FFmpeg could not start: ' + e.message));
  proc.on('close', (code) => hub.stop(code ? 'The camera stream ended: ' + (clean(errText) || 'FFmpeg exit code ' + code) : 'The camera stream ended.'));
  proc.stdout.on('data', (d) => {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    hub.tick(d.length, 0);
    while (buf.length >= 8) {
      let size = buf.readUInt32BE(0);
      const type = buf.toString('latin1', 4, 8);
      if (size === 1) { if (buf.length < 16) break; size = Number(buf.readBigUInt64BE(8)); }
      if (size < 8 || size > 64e6) { hub.stop('The video stream could not be read.'); return; }
      if (buf.length < size) break;
      const box = buf.subarray(0, size);
      buf = buf.subarray(size);
      if (!hub.init) {
        if (type === 'ftyp' || type === 'moov') initParts.push(Buffer.from(box));
        if (type === 'moov') { hub.init = Buffer.concat(initParts); hub.info = codecOf(hub.init); hub.wake(); }
        continue;
      }
      if (type === 'moof') { moof = Buffer.from(box); continue; }
      if (type === 'mdat' && moof) {
        const frag = Buffer.concat([moof, box]);
        moof = null;
        const key = isKeyFragment(frag);
        if (key) hub.gop = [];
        if (key || hub.gop.length) { hub.gop.push(frag); if (hub.gop.length > 120) hub.gop = hub.gop.slice(-120); }
        const tr = frag.indexOf('trun');
        hub.tick(0, tr > 0 ? frag.readUInt32BE(tr + 8) : 1);
        for (const v of hub.viewers) {
          if (!v.ready) continue;
          if (!v.on) { if (!key) continue; v.on = true; }
          if (v.res.writableLength > 24e6) { v.res.destroy(); continue; }
          v.res.write(frag);
        }
      }
    }
  });
  return hub;
}

/* camera's HTTP MJPEG (or the demo scene) -> multipart frames */
const BOUNDARY = 'sopframe';
function pushFrame(hub, frame, type) {
  hub.last = frame; hub.lastType = type; hub.tick(frame.length, 1);
  if (hub.waiters.length) hub.wake();
  const head = Buffer.from('--' + BOUNDARY + '\r\nContent-Type: ' + type + '\r\nContent-Length: ' + frame.length + '\r\n\r\n');
  for (const v of hub.viewers) {
    if (!v.ready) continue;
    if (v.res.writableLength > 3e6) continue; /* a slow viewer skips frames instead of falling behind */
    v.res.write(Buffer.concat([head, frame, Buffer.from('\r\n')]));
  }
}
function startMjpeg(key, cam, q) {
  const hub = new Hub(key, 'mjpeg', cam.name + ' · ' + (q === 'sub' ? 'sub' : 'main') + ' · MJPEG', cam.id);
  if (sec.isDemo(cam)) {
    const t = setInterval(() => pushFrame(hub, Buffer.from(sec.demoFrame(cam)), 'image/svg+xml'), 250);
    hub.kill = () => clearInterval(t);
    setImmediate(() => pushFrame(hub, Buffer.from(sec.demoFrame(cam)), 'image/svg+xml'));
    return hub;
  }
  if (!hasMjpeg(cam)) bad('This camera has no HTTP MJPEG stream.', 501);
  let req = null;
  hub.kill = () => { if (req) req.destroy(); };
  sec.call(cam, 'GET', mjpegPath(cam, q), { stream: true, timeout: 15000 }).then((r) => {
    if (hub.closed) return r.req.destroy();
    req = r.req;
    const ct = String(r.headers['content-type'] || '');
    if (/^image\//i.test(ct)) { /* one picture, not a stream */ }
    const bm = /boundary="?([^";]+)"?/i.exec(ct);
    if (!bm) { req.destroy(); return hub.stop('The camera did not send an MJPEG stream (set its sub stream to MJPEG, or use video).'); }
    const mark = Buffer.from('--' + bm[1].replace(/^--/, ''));
    let buf = Buffer.alloc(0);
    r.res.on('data', (d) => {
      buf = buf.length ? Buffer.concat([buf, d]) : d;
      if (buf.length > 16e6) buf = Buffer.alloc(0);
      for (;;) {
        const s = buf.indexOf(mark);
        if (s < 0) break;
        const h = buf.indexOf('\r\n\r\n', s);
        if (h < 0) break;
        const headers = buf.toString('latin1', s, h);
        const start = h + 4;
        const len = /content-length:\s*(\d+)/i.exec(headers);
        let frame;
        if (len) {
          const n = Number(len[1]);
          if (buf.length < start + n) break;
          frame = buf.subarray(start, start + n); buf = buf.subarray(start + n);
        } else {
          const next = buf.indexOf(mark, start);
          if (next < 0) break;
          let end = next; while (end > start && (buf[end - 1] === 10 || buf[end - 1] === 13)) end--;
          frame = buf.subarray(start, end); buf = buf.subarray(next);
        }
        const type = (/content-type:\s*([^\r\n;]+)/i.exec(headers) || [])[1] || 'image/jpeg';
        if (frame.length) pushFrame(hub, Buffer.from(frame), type.trim());
      }
    });
    r.res.on('end', () => hub.stop('The camera closed the MJPEG stream.'));
    r.res.on('error', (e) => hub.stop(e.message));
  }).catch(e => hub.stop(e.message));
  return hub;
}

function hubFor(company, cam, kind, q, tx) {
  const key = [company, cam.id, kind, q, tx ? 1 : 0, hash([cam.ip_address, cam.port, cam.use_https, cam.username, cam.password, cam.channel, cam.stream_url, cam.stream_url_sub, cam.protocol])].join(':');
  let hub = hubs.get(key);
  if (hub && !hub.closed) return hub;
  if (hubs.size >= MAX_HUBS) bad('Too many live streams are open on this server (' + MAX_HUBS + '). Close some views and try again.', 503);
  hub = kind === 'video' ? startVideo(key, cam, q, tx) : startMjpeg(key, cam, q);
  hubs.set(key, hub);
  return hub;
}

/* attach an HTTP response as a viewer */
async function serve(req, res, company, cam, kind, q, tx) {
  q = q === 'sub' ? 'sub' : 'main';
  const hub = hubFor(company, cam, kind, q, !!tx);
  if (hub.viewers.size >= MAX_VIEWERS) bad('Too many people are watching this camera.', 503);
  const v = { res, on: false };
  hub.add(v);
  const gone = () => hub.drop(v);
  req.on('close', gone);
  try {
    await Promise.race([hub.ready(), new Promise((_, rej) => setTimeout(() => rej(new Error('The camera did not start streaming within 20 seconds.')), 20000))]);
  } catch (e) {
    hub.drop(v);
    if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(clean(e.message)); }
    return;
  }
  if (res.destroyed) return gone();
  const common = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', connection: 'keep-alive' };
  if (kind === 'video') {
    res.writeHead(200, { ...common, 'content-type': 'video/mp4', 'x-codec': hub.info.codec, 'x-codec-name': hub.info.name + (tx ? ' (converted)' : ''),
      'x-video-size': hub.info.width + 'x' + hub.info.height, 'access-control-expose-headers': 'x-codec, x-codec-name, x-video-size' });
    res.write(hub.init);
    for (const f of hub.gop) res.write(f);
    v.on = hub.gop.length > 0;
  } else {
    res.writeHead(200, { ...common, 'content-type': 'multipart/x-mixed-replace; boundary=' + BOUNDARY });
    if (hub.last) res.write(Buffer.concat([Buffer.from('--' + BOUNDARY + '\r\nContent-Type: ' + hub.lastType + '\r\nContent-Length: ' + hub.last.length + '\r\n\r\n'), hub.last, Buffer.from('\r\n')]));
  }
  v.ready = true;
  res.on('error', gone);
}

/* the latest frame of a running MJPEG relay, for a quick still picture */
function lastFrame(company, camId) {
  for (const h of hubs.values()) if (h.kind === 'mjpeg' && h.key.startsWith(company + ':' + camId + ':') && h.last && !h.closed) return { type: h.lastType, body: h.last };
  return null;
}

function status(company, camId) {
  const out = [];
  for (const h of hubs.values()) {
    if (company && !h.key.startsWith(company + ':')) continue;
    if (camId && h.camId !== camId) continue;
    out.push({ stream: h.label, kind: h.kind, viewers: h.viewers.size, kbps: h.rate.kbps, fps: h.rate.fps, codec: h.info ? h.info.name : (h.kind === 'mjpeg' ? 'MJPEG' : ''),
      size: h.info && h.info.width ? h.info.width + '×' + h.info.height : '', since: new Date(h.started).toISOString(), mb: Math.round(h.bytes / 1e5) / 10 });
  }
  return out;
}
function stopAll() { for (const h of [...hubs.values()]) h.stop('Server stopping'); }
process.on('exit', stopAll);

/* ---------------- the camera's own encoding settings ---------------- */
const DEMO_ENC = {
  main: { codec: 'H.264', width: 1920, height: 1080, fps: 25, bitrate_kbps: 4096, control: 'VBR', gop: 50, profile: 'High' },
  sub: { codec: 'MJPEG', width: 704, height: 576, fps: 10, bitrate_kbps: 1024, control: 'CBR', gop: 10, profile: '' },
};
const num = (v) => (v === undefined || v === '' ? null : Number(v));
async function encoding(cam) {
  if (sec.isDemo(cam)) return { source: 'demo', ...JSON.parse(JSON.stringify(DEMO_ENC)) };
  if (cam.protocol === 'webhook' || !cam.ip_address) return { source: 'none' };
  const ch = Math.max(1, Number(cam.channel) || 1);
  if (sec.isHik(cam)) {
    const one = async (n) => {
      const x = String((await sec.call(cam, 'GET', '/ISAPI/Streaming/channels/' + ch + n)).body), t = (k) => sec.xmlTag(x, k);
      const rc = t('videoQualityControlType');
      return { codec: t('videoCodecType').replace(/^H\.?264.*/i, 'H.264').replace(/^H\.?265.*/i, 'H.265'), width: num(t('videoResolutionWidth')), height: num(t('videoResolutionHeight')),
        fps: t('maxFrameRate') ? Number(t('maxFrameRate')) / 100 : null, bitrate_kbps: num(/cbr/i.test(rc) ? t('constantBitRate') : t('vbrUpperCap')), control: rc,
        gop: num(t('GovLength')), profile: t('H264Profile') || t('H265Profile') };
    };
    return { source: 'hikvision', main: await one('01'), sub: await one('02').catch(() => null) };
  }
  const v = sec.kv((await sec.call(cam, 'GET', '/cgi-bin/configManager.cgi?action=getConfig&name=Encode')).body);
  const one = (fmt) => {
    const p = 'table.Encode[' + (ch - 1) + '].' + fmt + '[0].';
    if (!(p + 'Video.Compression' in v)) return null;
    const g = (k) => v[p + k];
    return { codec: String(g('Video.Compression') || '').replace(/^MJPG$/i, 'MJPEG'), width: num(g('Video.Width')), height: num(g('Video.Height')), fps: num(g('Video.FPS')),
      bitrate_kbps: num(g('Video.BitRate')), control: g('Video.BitRateControl') || '', gop: num(g('Video.GOP')), profile: g('Video.Profile') || '',
      enabled: g('VideoEnable') === undefined ? true : g('VideoEnable') === 'true' };
  };
  return { source: 'dahua', main: one('MainFormat'), sub: one('ExtraFormat') };
}

/* one-click tuning for live view:
     video  main and sub stream H.264 with a key frame every second (plays in every browser,
            starts within a second, lowest delay)
     mjpeg  sub stream MJPEG at 10 fps (live view with no software on the server)  */
const PRESETS = { video: 'H.264, key frame every second, on main and sub stream', mjpeg: 'Sub stream as MJPEG, 10 frames a second' };
async function tune(cam, preset) {
  if (!PRESETS[preset]) bad('Unknown setting.');
  if (sec.isDemo(cam)) {
    if (preset === 'mjpeg') Object.assign(DEMO_ENC.sub, { codec: 'MJPEG', fps: 10, gop: 10 });
    else { Object.assign(DEMO_ENC.main, { codec: 'H.264', gop: DEMO_ENC.main.fps }); Object.assign(DEMO_ENC.sub, { codec: 'H.264', gop: DEMO_ENC.sub.fps }); }
    return { ok: true, message: 'Demo camera: ' + PRESETS[preset] };
  }
  const now = await encoding(cam);
  if (now.source === 'none') bad('SOP cannot reach this camera\'s settings.');
  const ch = Math.max(1, Number(cam.channel) || 1);
  if (sec.isHik(cam)) {
    const put = async (n, codec, gov) => {
      const p = '/ISAPI/Streaming/channels/' + ch + n;
      let x = String((await sec.call(cam, 'GET', p)).body);
      x = x.replace(/<videoCodecType>[^<]*<\/videoCodecType>/, '<videoCodecType>' + codec + '</videoCodecType>');
      if (gov) x = /<GovLength>/.test(x) ? x.replace(/<GovLength>[^<]*<\/GovLength>/, '<GovLength>' + gov + '</GovLength>') : x;
      if (codec === 'MJPEG') x = x.replace(/<maxFrameRate>[^<]*<\/maxFrameRate>/, '<maxFrameRate>1000</maxFrameRate>');
      await sec.call(cam, 'PUT', p, { headers: { 'content-type': 'application/xml' }, body: x });
    };
    if (preset === 'video') { await put('01', 'H.264', Math.round((now.main && now.main.fps) || 25)); if (now.sub) await put('02', 'H.264', Math.round(now.sub.fps || 15)); }
    else await put('02', 'MJPEG');
    return { ok: true, message: 'Saved to the camera: ' + PRESETS[preset] };
  }
  const base = 'Encode[' + (ch - 1) + '].';
  const values = {};
  if (preset === 'video') {
    values[base + 'MainFormat[0].Video.Compression'] = 'H.264';
    values[base + 'MainFormat[0].Video.GOP'] = String(Math.round((now.main && now.main.fps) || 25));
    if (now.sub) { values[base + 'ExtraFormat[0].Video.Compression'] = 'H.264'; values[base + 'ExtraFormat[0].Video.GOP'] = String(Math.round(now.sub.fps || 15)); }
  } else {
    values[base + 'ExtraFormat[0].Video.Compression'] = 'MJPG';
    values[base + 'ExtraFormat[0].Video.FPS'] = '10';
    values[base + 'ExtraFormat[0].VideoEnable'] = 'true';
  }
  await sec.setConfig(cam, { name: 'Encode', values });
  return { ok: true, message: 'Saved to the camera: ' + PRESETS[preset] };
}

module.exports = { ffmpeg, plan, serve, status, lastFrame, stopAll, encoding, tune, PRESETS, rtspFor, codecOf, isKeyFragment, subOf };
