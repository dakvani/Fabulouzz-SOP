'use strict';
/* SOP front end: Security & cameras (live view, door control, AI analytics, device
   settings), company data import & export, and demo data.
   Uses helpers from app.js and modules.js. */

const CAT_ORDER = ['face', 'behavior', 'intrusion', 'motion', 'activity', 'occupancy', 'face_id', 'human'];
const CAT_ICON = { face: 'face', face_id: 'idcard', human: 'user', behavior: 'activity', intrusion: 'alert', motion: 'zap', activity: 'box', occupancy: 'users', access: 'door', call: 'phone', system: 'server' };
const catLabel = (c) => { const f = ENT('camera_events').fields.find(x => x.name === 'category'); return optLabel(f, c); };

/* ---------------- live video player ----------------
   Tries, in order: full-motion video (the camera's H.264/H.265 relayed by the server and
   decoded by the browser's own hardware decoder), the camera's MJPEG, then still pictures.
   Streams pause when off screen or when the tab is hidden, and stop when the view closes. */
const PLAYERS = new Set();
const MODE_LABEL = { video: 'LIVE', mjpeg: 'LIVE MJPEG', picture: 'PICTURE', demo: 'DEMO' };

const isAtt = (c) => !!c.attendance_role && c.attendance_role !== 'none';
const ROLE_TXT = { entry: 'ENTRANCE · IN', exit: 'EXIT · OUT', both: 'IN ⇄ OUT' };
const AI_FIELD = { face: 'ai_face', behavior: 'ai_behavior', intrusion: 'ai_intrusion', motion: 'ai_motion', activity: 'ai_activity', occupancy: 'ai_occupancy', face_id: 'ai_faceid', human: 'ai_human' };
const AI_SHORT = { face: 'Face', behavior: 'Behaviour', intrusion: 'Intrusion', motion: 'Motion', activity: 'Activity', occupancy: 'Occupancy', face_id: 'Face ID', human: 'Human' };

function camTile(c) {
  const ev = c.listening ? '<span class="camstate on" title="Receiving events from the device">EVENTS</span>' : '';
  const att = isAtt(c);
  return `<div class="camtile${att ? ' att' : ''}" data-cam="${esc(c.id)}" tabindex="0" aria-label="${esc(c.name)}">
    <div class="camview"></div>
    <div class="camai" aria-hidden="true"></div>
    ${att ? `<div class="flowov role-${esc(c.attendance_role)}" title="Automatic attendance: A is ${esc(c.side_a || 'Outside')}, B is ${esc(c.side_b || 'Inside')}${c.attendance_role === 'both' ? ' · direction from ' + esc({ device: 'the device', line: 'the attendance line', time: 'the time of day', alternate: 'alternating IN / OUT' }[c.direction_source] || 'the device') : ''}">
      <div class="fline"><span class="fend a"><b>A</b><small>${esc(c.side_a || 'Outside')}</small></span>
        <div class="ftrack"><i class="fdir in"></i><i class="fdir out"></i><span class="fdot"></span></div>
        <span class="fend b"><b>B</b><small>${esc(c.side_b || 'Inside')}</small></span></div>
      <div class="fcounts"><span class="cin" title="Came in today">${icon('arrowright')}IN <b data-c="in">0</b></span>
        <span class="cout" title="Went out today">${icon('arrowleft')}OUT <b data-c="out">0</b></span>
        <span class="cins" title="Inside now (all attendance cameras)">${icon('users')}<b data-c="inside">0</b> inside</span></div>
      <div class="fpass" aria-live="polite"></div></div>` : ''}
    <div class="camflash" aria-live="polite"></div>
    <div class="camtop"><span class="camname">${esc(c.name)}</span><span class="camtags">${att ? `<span class="camstate att" title="Automatic attendance">${ROLE_TXT[c.attendance_role] || 'ATTENDANCE'}</span>` : ''}${ev}<span class="camstate ${c.demo ? 'demo' : ''}" data-mode>${c.demo ? 'DEMO' : '…'}</span></span></div>
    <div class="cambar">
      ${c.has_door ? `<button class="dh-btn sm ok" data-door="open" title="Open door ${esc(c.door_channel || 1)}">${icon('door')}<span>Open</span></button>
        <button class="dh-btn sm" data-door="close" title="Close door">${icon('lock')}<span>Close</span></button>` : ''}
      ${can('security') && (c.kind === 'face_terminal' || c.sip_extension) ? `<button class="dh-btn sm" data-call title="Talk to this terminal">${icon('phone')}<span>Call</span></button>` : ''}
      <button class="dh-btn sm" data-aitog title="Show what the AI is watching on this camera" aria-pressed="false">${icon('cpu')}<span>AI</span></button>
      <button class="dh-btn sm" data-sim title="Simulate an event on this camera">${icon('zap')}<span>Event</span></button>
      <button class="dh-btn sm" data-full title="Open large (double-click the picture)">${icon('eye')}</button>
    </div></div>`;
}

/* ---------------- live overlays: IN / OUT counting and the AI layer ----------------
   Fed by the same poll as the event list. New passages animate along A ⇄ B; new AI
   detections flash on the camera that saw them. */
const SEEN = { ev: new Set(), started: false };
function aiOn() { try { return localStorage.getItem('sop.aiOverlay') !== '0'; } catch (e) { return true; } }

function drawFlow(tile, cam, f, total) {
  const ov = $('.flowov', tile); if (!ov || !f) return;
  const set = (k, v) => { const b = $('[data-c="' + k + '"]', ov); if (b && b.textContent !== String(v)) { b.textContent = v; b.parentElement.classList.remove('bump'); void b.offsetWidth; b.parentElement.classList.add('bump'); } };
  set('in', f.in); set('out', f.out); set('inside', total ? total.inside : 0);
}

function passAnim(tile, p) {
  const ov = $('.flowov', tile); if (!ov) return;
  ov.classList.remove('go-in', 'go-out'); void ov.offsetWidth; ov.classList.add('go-' + p.dir);
  const box = $('.fpass', ov);
  const el = document.createElement('div');
  el.className = 'pchip ' + p.dir + (p.known ? '' : ' stranger');
  el.innerHTML = `${icon(p.dir === 'in' ? 'arrowright' : 'arrowleft')}<b>${esc(p.name)}</b><span>${p.dir.toUpperCase()} ${esc(p.t.slice(0, 5))}</span>`;
  box.prepend(el);
  while (box.children.length > 2) box.lastChild.remove();
  setTimeout(() => el.classList.add('fade'), 5200);
  setTimeout(() => el.remove(), 6000);
}

function drawAi(tile, cam, f) {
  const host = $('.camai', tile); if (!host) return;
  if (f) tile._last = f;
  const on = tile.classList.contains('aion');
  if (!on) { host.innerHTML = ''; return; }
  const fams = CAT_ORDER.filter(c => !cam.ai || cam.ai[c] !== false);
  f = f || tile._last;
  const recent = tile._hot && tile._hot.until > Date.now() ? tile._hot.cat : '';
  host.innerHTML = `<div class="aichips">${fams.map(c => `<span class="aichip${c === recent ? ' hot' : ''}" data-cat="${c}" title="${esc(catLabel(c))}: ${(f && f.ai[c]) || 0} today">${icon(CAT_ICON[c])}${esc(AI_SHORT[c])}<b>${(f && f.ai[c]) || 0}</b></span>`).join('')}</div>
    ${f && f.occupancy != null ? `<div class="aiocc${cam.occupancy_limit && f.occupancy > cam.occupancy_limit ? ' over' : ''}">${icon('users')}<b>${f.occupancy}</b>${cam.occupancy_limit ? ' / ' + cam.occupancy_limit : ''} people</div>` : ''}
    <div class="aiscan"></div>`;
  iconize(host);
}

function aiFlash(tile, e) {
  const fl = $('.camflash', tile); if (!fl) return;
  tile._hot = { cat: e.category, until: Date.now() + 6000 };
  $$('.aichip', tile).forEach(ch => ch.classList.toggle('hot', ch.dataset.cat === e.category));
  if (!tile.classList.contains('aion') && !['warning', 'critical'].includes(e.severity) && !['face_id', 'access'].includes(e.category)) return;
  tile.classList.remove('hit-info', 'hit-warning', 'hit-critical'); void tile.offsetWidth;
  tile.classList.add('hit-' + (e.severity || 'info'));
  fl.innerHTML = `<div class="flashchip sev-${esc(e.severity)}">${icon(CAT_ICON[e.category] || 'bell')}<b>${esc(e.category_label)}</b><span>${esc(e.person_name || e.code)}${e.people_count != null && e.category === 'occupancy' ? ' · ' + e.people_count + ' people' : ''}</span></div>`;
  clearTimeout(tile._flashT); tile._flashT = setTimeout(() => { fl.innerHTML = ''; tile.classList.remove('hit-info', 'hit-warning', 'hit-critical'); }, 4500);
}

/* applies one poll result to every tile in host */
function applyLive(host, d, firstTime) {
  if (!host || !d.flow) return;
  const byId = Object.fromEntries(d.cameras.map(c => [c.id, c]));
  $$('.camtile[data-cam]', host).forEach(t => {
    const cam = byId[t.dataset.cam]; if (!cam) return;
    const f = d.flow.cameras[cam.id];
    if (t.classList.contains('att')) drawFlow(t, cam, f, d.flow.total);
    drawAi(t, cam, f);
    if (!firstTime && f) for (const p of [...f.passes].reverse()) { const k = 'p' + p.id; if (!SEEN.ev.has(k)) { SEEN.ev.add(k); passAnim(t, p); } }
    else if (f) f.passes.forEach(p => SEEN.ev.add('p' + p.id));
  });
  for (const e of [...d.events].reverse()) {
    const k = 'e' + e.id;
    if (SEEN.ev.has(k)) continue;
    SEEN.ev.add(k);
    if (firstTime) continue;
    const t = $('.camtile[data-cam="' + e.camera_id + '"]', host);
    if (t) aiFlash(t, e);
  }
}

/* ---------------- the side panel: Events · Attendance · AI ---------------- */
function livePanel(host, opts) {
  const st = { tab: opts.tab || 'events', cam: null, d: null };
  host.innerHTML = `<div class="lptabs" role="tablist">
      <button role="tab" data-tab="events">${icon('bell')}Events</button>
      <button role="tab" data-tab="att">${icon('fingerprint')}Attendance</button>
      <button role="tab" data-tab="ai">${icon('cpu')}AI</button></div>
    <div class="lpbody dh-feed camfeed" id="${opts.id || 'lpbody'}"></div>`;
  iconize(host);
  const body = $('.lpbody', host);
  const draw = () => {
    const d = st.d; if (!d) return;
    $$('[data-tab]', host).forEach(b => { b.classList.toggle('on', b.dataset.tab === st.tab); b.setAttribute('aria-selected', b.dataset.tab === st.tab); });
    if (st.tab === 'events') {
      body.innerHTML = d.events.map(camEventRow).join('') || '<div class="dh-empty">No camera events yet.</div>';
      $$('[data-ev]', body).forEach(x => x.onclick = () => go('rec:camera_events:' + x.dataset.ev));
    } else if (st.tab === 'att') body.innerHTML = attPanel(d);
    else body.innerHTML = aiPanel(d, st.cam);
    iconize(body);
    if (st.tab === 'ai') wireAiPanel(body, d, st, draw);
    $$('[data-pickcam]', body).forEach(b => b.onclick = () => { st.cam = b.dataset.pickcam; st.tab = 'ai'; draw(); if (opts.onPick) opts.onPick(st.cam); });
  };
  $$('[data-tab]', host).forEach(b => b.onclick = () => { st.tab = b.dataset.tab; draw(); });
  return {
    update: (d) => { st.d = d; if (!st.cam || !d.cameras.some(c => c.id === st.cam)) st.cam = (d.cameras[0] || {}).id; draw(); },
    pick: (id, show) => { st.cam = id; if (show) st.tab = 'ai'; draw(); },
    get cam() { return st.cam; },
  };
}

function attPanel(d) {
  const cams = d.cameras.filter(isAtt);
  if (!cams.length) return `<div class="dh-empty">No camera is set up for automatic attendance yet. Open a face terminal or camera and set
    <b>Use for attendance</b> to Entrance, Exit or Both ways.</div>`;
  const t = d.flow.total;
  return `<div class="attsum"><div class="k in">${icon('arrowright')}<b>${t.in}</b><span>Came in</span></div>
      <div class="k out">${icon('arrowleft')}<b>${t.out}</b><span>Went out</span></div>
      <div class="k ins">${icon('users')}<b>${t.inside}</b><span>Inside now</span></div></div>
    ${cams.map(c => { const f = d.flow.cameras[c.id] || { in: 0, out: 0, passes: [], people: 0, strangers: 0 };
      return `<div class="attcam"><div class="attch"><b>${esc(c.name)}</b><span class="camstate att">${ROLE_TXT[c.attendance_role] || ''}</span></div>
        <div class="attline"><span>A Outside</span><i class="${c.attendance_role === 'exit' ? 'l' : c.attendance_role === 'entry' ? 'r' : 'lr'}"></i><span>B Inside</span></div>
        <div class="attnums"><span class="in">IN <b>${f.in}</b></span><span class="out">OUT <b>${f.out}</b></span><span>${f.people} people</span>${f.strangers ? `<span class="warn">${f.strangers} unknown</span>` : ''}
          ${c.attendance_from ? `<span class="mut">counts ${esc(c.attendance_from)}–${esc(c.attendance_to || '23:59')}</span>` : ''}</div>
        ${f.passes.length ? f.passes.slice(0, 6).map(p => `<div class="pass ${p.dir}${p.known ? '' : ' stranger'}"><span class="pd">${icon(p.dir === 'in' ? 'arrowright' : 'arrowleft')}${p.dir.toUpperCase()}</span>
          <b>${esc(p.name)}</b><span class="pa">${esc(p.attendance || (p.known ? '' : 'Not recognised'))}</span><time>${esc(p.t.slice(0, 5))}</time></div>`).join('')
          : '<div class="dh-mut" style="padding:6px 0">Nobody has passed today.</div>'}</div>`; }).join('')}
    ${t.inside_names.length ? `<div class="dh-title" style="margin-top:12px">${icon('users')}Inside now</div><div class="inside">${t.inside_names.map(x => `<span>${esc(x.name)}<small>since ${esc(x.since)}</small></span>`).join('')}</div>` : ''}
    ${can('hr') ? `<button class="dh-btn" style="margin-top:10px" onclick="go('tna:today')">${icon('fingerprint')}Today's attendance</button>` : ''}`;
}

function aiPanel(d, camId) {
  const cam = d.cameras.find(c => c.id === camId) || d.cameras[0];
  if (!cam) return '<div class="dh-empty">No cameras.</div>';
  const f = d.flow.cameras[cam.id] || { ai: {} };
  const total = CAT_ORDER.reduce((s, c) => s + (f.ai[c] || 0), 0);
  return `<div class="aisel"><label for="aicam">Camera</label><select id="aicam" class="dh-input">${d.cameras.map(c => `<option value="${esc(c.id)}" ${c.id === cam.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
    <div class="aihead"><div><b>${total}</b><span>detections today</span></div>${f.occupancy != null ? `<div><b>${f.occupancy}</b><span>people now</span></div>` : ''}
      ${f.last ? `<div class="wide"><b class="sm">${esc(f.last.label)}</b><span>last at ${esc(f.last.t.slice(0, 5))}${f.last.person ? ' · ' + esc(f.last.person) : ''}</span></div>` : ''}</div>
    <div class="aifams">${CAT_ORDER.map((c, i) => `<label class="aifam${cam.ai && cam.ai[c] === false ? ' off' : ''}">
      <span class="ai-i">${icon(CAT_ICON[c])}</span><span class="ai-t"><b>${i + 1}. ${esc(catLabel(c))}</b><small>${(f.ai[c] || 0)} today</small></span>
      ${can('security') ? `<input type="checkbox" class="aisw" data-fam="${c}" ${cam.ai && cam.ai[c] === false ? '' : 'checked'} aria-label="Watch for ${esc(catLabel(c))}">` : ''}</label>`).join('')}</div>
    <div class="aiacts">${can('security') ? `<button class="dh-btn" data-aipush>${icon('upload')}Push to device</button><button class="dh-btn" data-aisim>${icon('zap')}Simulate</button>` : ''}
      <button class="dh-btn" data-aiall>${icon('chart')}AI analytics</button><button class="dh-btn" data-airules>${icon('target')}Smart rules</button></div>
    <p class="dh-mut">Switching a family off stops SOP recording it from this camera. <b>Push to device</b> also turns the matching rules on or off in the camera itself.
      Draw tripwires, intrusion areas and motion zones, with their linkage, under <b>Smart rules</b>.</p>`;
}

function wireAiPanel(body, d, st, redraw) {
  const cam = d.cameras.find(c => c.id === st.cam) || d.cameras[0]; if (!cam) return;
  const sel = $('#aicam', body); if (sel) sel.onchange = () => { st.cam = sel.value; redraw(); };
  $$('.aisw', body).forEach(sw => sw.onchange = async () => {
    const fam = sw.dataset.fam, val = sw.checked;
    try {
      await post('e/cameras', { id: cam.id, [AI_FIELD[fam]]: val });
      cam.ai = { ...(cam.ai || {}), [fam]: val };
      sw.closest('.aifam').classList.toggle('off', !val);
      toast(catLabel(fam) + (val ? ' on' : ' off') + ' for ' + cam.name);
      $$('.camtile[data-cam="' + cam.id + '"]').forEach(t => drawAi(t, cam, d.flow.cameras[cam.id]));
    } catch (e) { sw.checked = !val; toast(e.message, true); }
  });
  const push = $('[data-aipush]', body);
  if (push) push.onclick = async () => { try { const r = await post('e/cameras/' + cam.id + '/do/apply_ai', {}); toast(r.message || 'Sent'); } catch (e) { toast(e.message, true); } };
  const sim = $('[data-aisim]', body); if (sim) sim.onclick = () => simulateDialog(cam);
  $('[data-aiall]', body).onclick = () => go('sec:analytics');
  const rl = $('[data-airules]', body); if (rl) rl.onclick = () => go('sec:rules:' + cam.id);
}

/* one poll for a whole live screen: tiles, overlays and the panel */
function liveLoop(host, panel, limit, every) {
  let first = true;
  const tick = async () => {
    if (!document.body.contains(host)) return false;
    if (document.hidden) return true;
    try {
      const d = await api('r/sec-live?limit=' + limit);
      applyLive(host, d, first); first = false;
      if (panel) panel.update(d);
    } catch (e) { /* keep the last picture */ }
    return true;
  };
  const timer = setInterval(async () => { if (!(await tick())) clearInterval(timer); }, every || 3000);
  return { tick, prime: (d) => { applyLive(host, d, true); first = false; if (panel) panel.update(d); } };
}

/* still pictures for the 'picture' mode and as the last fallback */
let CAMTIMER = null;
function startCamRefresh() {
  if (CAMTIMER) return;
  CAMTIMER = setInterval(() => {
    const imgs = $$('img[data-src]');
    if (!imgs.length) { clearInterval(CAMTIMER); CAMTIMER = null; return; }
    if (document.hidden) return;
    const t = Date.now();
    for (const img of imgs) {
      if (img.dataset.busy === '1' && t - (Number(img.dataset.at) || 0) < 15000) continue;
      if (t - (Number(img.dataset.at) || 0) < Math.max(1, Number(img.dataset.every) || 2) * 1000) continue;
      img.dataset.busy = '1'; img.dataset.at = t;
      img.onload = img.onerror = () => { img.dataset.busy = '0'; };
      img.src = img.dataset.src + '?t=' + t;
    }
  }, 300);
}

function livePlayer(box, cam, which, onState) {
  const p = { box, cam, which, q: which === 'full' ? (cam.full_stream || 'main') : (cam.grid_stream || 'sub'), mode: null, stats: {}, stopFn: null, retry: 0, visible: true, stopped: false };
  const plan = cam.live || { mode: 'picture' };
  const chain = [plan.mode, plan.fallback, 'picture'].filter((m, i, a) => m && a.indexOf(m) === i);
  const say = (mode, text) => { p.mode = mode; p.stats.label = text; if (onState) onState(p); };

  async function playVideo(tx) {
    const ctrl = new AbortController();
    const v = document.createElement('video');
    v.muted = true; v.autoplay = true; v.playsInline = true; v.disableRemotePlayback = true;
    let r;
    try { r = await fetch('/cam/' + cam.id + '/live.mp4?q=' + p.q + (tx ? '&tx=1' : ''), { signal: ctrl.signal }); }
    catch (e) { throw new Error('Could not reach the server.'); }
    if (!r.ok) { const t = await r.text().catch(() => ''); throw new Error(t || 'HTTP ' + r.status); }
    const codec = r.headers.get('x-codec') || 'avc1.640028';
    const mime = 'video/mp4; codecs="' + codec + '"';
    const MS = window.ManagedMediaSource || window.MediaSource;
    if (!MS || !MS.isTypeSupported(mime)) {
      ctrl.abort();
      if (!tx && /^(hev1|hvc1)/.test(codec) && cam.transcode !== 'never') return playVideo(true);
      throw new Error('This browser cannot play ' + (r.headers.get('x-codec-name') || codec) + '.');
    }
    const ms = new MS();
    v.disableRemotePlayback = true;
    v.src = URL.createObjectURL(ms);
    box.replaceChildren(v);
    await new Promise(res => ms.addEventListener('sourceopen', res, { once: true }));
    const sb = ms.addSourceBuffer(mime);
    sb.mode = 'segments';
    const queue = [];
    let ended = false;
    const pump = () => {
      if (sb.updating || !queue.length || ms.readyState !== 'open') return;
      const n = queue.reduce((s, b) => s + b.length, 0), all = new Uint8Array(n);
      let o = 0; for (const b of queue.splice(0)) { all.set(b, o); o += b.length; }
      try { sb.appendBuffer(all); }
      catch (e) {
        if (e.name === 'QuotaExceededError' && v.buffered.length) { queue.unshift(all); try { sb.remove(0, Math.max(0, v.currentTime - 2)); } catch (x) { /* busy */ } }
        else throw e;
      }
    };
    sb.addEventListener('updateend', () => {
      const b = v.buffered;
      if (b.length) {
        const start = b.start(0), end = b.end(b.length - 1);
        if (v.currentTime < start || end - v.currentTime > 2.5) v.currentTime = Math.max(start, end - 0.25);
        v.playbackRate = end - v.currentTime > 0.8 ? 1.15 : 1;
        p.stats.delay = Math.max(0, end - v.currentTime);
        if (!sb.updating && v.currentTime - start > 30) { try { sb.remove(start, v.currentTime - 10); return; } catch (e) { /* next time */ } }
      }
      pump();
    });
    v.play().catch(() => {});
    /* frame rate = frames decoded per second (what the camera delivers), not frames painted */
    let lastTotal = 0, bytes = 0, t0 = performance.now();
    const meter = setInterval(() => {
      const dt = (performance.now() - t0) / 1000; t0 = performance.now();
      const qd = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
      p.stats.fps = qd ? Math.round((qd.totalVideoFrames - lastTotal) / dt) : null;
      if (qd) lastTotal = qd.totalVideoFrames;
      p.stats.kbps = Math.round(bytes * 8 / dt / 1000); bytes = 0;
      p.stats.size = v.videoWidth ? v.videoWidth + '×' + v.videoHeight : '';
      p.stats.dropped = qd ? qd.droppedVideoFrames : null;
      if (onState) onState(p);
    }, 1000);
    p.stopFn = () => { ended = true; clearInterval(meter); ctrl.abort(); try { if (ms.readyState === 'open') ms.endOfStream(); } catch (e) { /* closed */ } v.removeAttribute('src'); v.load(); };
    p.stats.codec = r.headers.get('x-codec-name') || codec;
    say('video', p.stats.codec);
    const reader = r.body.getReader();
    for (;;) {
      let chunk;
      try { chunk = await reader.read(); } catch (e) { break; }
      if (chunk.done) break;
      bytes += chunk.value.length; p.retry = 0;
      queue.push(chunk.value); pump();
    }
    if (!ended) throw new Error('The stream ended.');
  }

  function playMjpeg() {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.alt = cam.name;
      let shown = false;
      img.onload = () => { if (!shown) { shown = true; say('mjpeg', 'MJPEG'); } };
      img.onerror = () => { p.stopFn = null; reject(new Error(shown ? 'The MJPEG stream ended.' : 'The camera has no MJPEG stream.')); };
      img.src = '/cam/' + cam.id + '/live.mjpg?q=' + p.q + '&t=' + Date.now();
      box.replaceChildren(img);
      p.stopFn = () => { img.onerror = null; img.removeAttribute('src'); img.src = 'data:,'; resolve(); };
    });
  }

  function playPicture() {
    const img = document.createElement('img');
    img.alt = cam.name; img.dataset.src = '/cam/' + cam.id + '/snapshot'; img.dataset.every = cam.demo ? 1 : Math.max(1, Number(cam.refresh_sec) || 2);
    img.src = img.dataset.src + '?t=' + Date.now();
    box.replaceChildren(img);
    p.stopFn = () => { delete img.dataset.src; };
    say('picture', 'Picture every ' + img.dataset.every + ' s');
    startCamRefresh();
  }

  async function run() {
    for (let i = 0; i < chain.length && !p.stopped && p.visible; i++) {
      const m = chain[i];
      if (m === 'picture') return playPicture();
      try {
        if (m === 'video') await playVideo(cam.transcode === 'always');
        else await playMjpeg();
        return; /* stopped on purpose */
      } catch (e) {
        if (p.stopFn) { try { p.stopFn(); } catch (x) { /* gone */ } p.stopFn = null; }
        if (p.stopped || !p.visible) return;
        p.stats.error = e.message;
        /* a stream that was playing and dropped: try the same mode again before falling back */
        if (p.mode === m && p.retry < 4) { p.retry++; say(m, 'Reconnecting…'); await new Promise(r => setTimeout(r, 1500 * p.retry)); i--; continue; }
      }
    }
  }
  p.start = () => { if (p.stopped) return; p.visible = true; if (!p.stopFn) run(); };
  p.pause = () => { p.visible = false; if (p.stopFn) { const f = p.stopFn; p.stopFn = null; f(); } };
  p.stop = () => { p.stopped = true; p.pause(); PLAYERS.delete(p); if (p.io) p.io.disconnect(); };
  p.setQuality = (q) => { p.q = q; p.pause(); p.retry = 0; p.start(); };
  PLAYERS.add(p);
  if ('IntersectionObserver' in window) {
    let hideTimer = null;
    p.io = new IntersectionObserver((ents) => {
      const on = ents.some(e => e.isIntersecting);
      if (on) { clearTimeout(hideTimer); if (!document.hidden) p.start(); }
      else hideTimer = setTimeout(() => p.pause(), 4000);
    });
    p.io.observe(box);
  } else p.start();
  return p;
}
/* stop players whose view was closed; pause everything while the tab is hidden */
setInterval(() => { for (const p of [...PLAYERS]) if (!document.body.contains(p.box)) p.stop(); }, 1500);
document.addEventListener('visibilitychange', () => {
  for (const p of PLAYERS) document.hidden ? p.pause() : (p.box.getBoundingClientRect().height && p.start());
});

function modeBadge(el, p) {
  if (!el) return;
  const m = p.mode;
  el.textContent = m === 'video' ? 'LIVE ' + (p.stats.codec || '').replace(/ \(converted\)/, '→H.264') : p.cam.demo ? 'DEMO' : (MODE_LABEL[m] || '…');
  el.className = 'camstate ' + (m === 'video' || m === 'mjpeg' ? 'live' : '') + (p.cam.demo ? ' demo' : '');
  el.title = p.stats.error && m === 'picture' ? 'Live stream not available: ' + p.stats.error : '';
}

async function doorCmd(cam, what) {
  try { const r = await post('e/cameras/' + cam.id + '/do/door_' + what, {}); toast(r.message || 'Done'); }
  catch (e) { toast(e.message, true); }
}

function wireCamTiles(host, cams, after, onPick) {
  const byId = Object.fromEntries(cams.map(c => [c.id, c]));
  $$('.camtile', host).forEach(t => {
    const cam = byId[t.dataset.cam];
    $$('[data-door]', t).forEach(b => b.onclick = (e) => { e.stopPropagation(); doorCmd(cam, b.dataset.door); });
    const sim = $('[data-sim]', t); if (sim) sim.onclick = (e) => { e.stopPropagation(); simulateDialog(cam, after); };
    const cl = $('[data-call]', t); if (cl) cl.onclick = (e) => { e.stopPropagation(); callCamera(cam); };
    const full = $('[data-full]', t); if (full) full.onclick = (e) => { e.stopPropagation(); camFull(cam); };
    const ai = $('[data-aitog]', t);
    const setAi = (v) => { t.classList.toggle('aion', v); if (ai) { ai.classList.toggle('on', v); ai.setAttribute('aria-pressed', v); } if (t._last) drawAi(t, cam, t._last); };
    if (ai) ai.onclick = (e) => { e.stopPropagation(); setAi(!t.classList.contains('aion')); if (onPick) onPick(cam.id, true); };
    t._setAi = setAi;
    setAi(aiOn());
    t.onclick = (e) => { if (e.target.closest('button')) return; if (onPick) onPick(cam.id); };
    t.onkeydown = (e) => { if (e.key === 'Enter') camFull(cam); };
    $('.camview', t).ondblclick = () => camFull(cam);
    livePlayer($('.camview', t), cam, 'grid', (p) => modeBadge($('[data-mode]', t), p));
  });
}

function statsLine(p) {
  const s = p.stats;
  if (p.mode === 'video') return [s.codec, s.size, s.fps != null ? s.fps + ' fps' : '', s.kbps ? (s.kbps >= 1000 ? (s.kbps / 1000).toFixed(1) + ' Mbps' : s.kbps + ' kbps') : '',
    s.delay != null ? 'buffer ' + s.delay.toFixed(1) + ' s' : '', s.dropped ? s.dropped + ' dropped' : ''].filter(Boolean).join(' · ');
  if (p.mode === 'mjpeg') return 'MJPEG from the camera' + (p.cam.demo ? ' (demo)' : '');
  if (p.mode === 'picture') return (s.label || 'Still pictures') + (s.error ? ' · live stream not available: ' + s.error : '');
  return 'Connecting…';
}

function camFull(cam) {
  dialog(`<div class="camfull"><div class="ch"><h2>${icon('camera')}${esc(cam.name)}</h2><span class="right hint">${esc(cam.location || '')}</span></div>
    <div class="fullwrap" id="fwrap"><div class="camview" id="fview"></div>
      <div class="fstats" id="fstats">Connecting…</div>
      <div class="fbar">
        <div class="seg" role="group" aria-label="Stream"><button data-q="main" title="Main stream: full resolution">HD</button><button data-q="sub" title="Sub stream: lighter">SD</button></div>
        ${cam.has_door ? `<button class="dh-btn sm ok" id="fopen">${icon('door')}Open door</button><button class="dh-btn sm" id="fclose">${icon('lock')}Close</button>` : ''}
        <button class="dh-btn sm" id="fshot" title="Save the current picture">${icon('download')}Picture</button>
        <button class="dh-btn sm" id="fsim">${icon('zap')}Event</button>
        <button class="dh-btn sm" id="ffs" title="Full screen (or double-click the video)">${icon('grid')}Full screen</button>
      </div></div>
    <div class="acts"><button class="btn alt" data-close>Close</button></div></div>`, (d, close) => {
    $('#dlg').classList.add('wide');
    const pl = livePlayer($('#fview', d), cam, 'full', (p) => {
      $('#fstats', d).textContent = statsLine(p);
      $$('[data-q]', d).forEach(b => b.classList.toggle('on', b.dataset.q === p.q));
    });
    $('#dlg').addEventListener('close', () => { $('#dlg').classList.remove('wide'); pl.stop(); }, { once: true });
    $$('[data-q]', d).forEach(b => b.onclick = () => pl.setQuality(b.dataset.q));
    const fs = () => { const w = $('#fwrap', d); document.fullscreenElement ? document.exitFullscreen() : (w.requestFullscreen && w.requestFullscreen()); };
    $('#ffs', d).onclick = fs; $('#fview', d).ondblclick = fs;
    $('#fshot', d).onclick = () => {
      const m = $('#fview video, #fview img', d);
      if (!m) return;
      const cv = document.createElement('canvas');
      cv.width = m.videoWidth || m.naturalWidth || 1280; cv.height = m.videoHeight || m.naturalHeight || 720;
      try {
        cv.getContext('2d').drawImage(m, 0, 0, cv.width, cv.height);
        const a = document.createElement('a');
        a.href = cv.toDataURL('image/jpeg', 0.92);
        a.download = cam.name.replace(/[^\w-]+/g, '_') + '_' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.jpg';
        a.click();
      } catch (e) { toast('Could not save this picture.', true); }
    };
    if ($('#fopen', d)) $('#fopen', d).onclick = () => doorCmd(cam, 'open');
    if ($('#fclose', d)) $('#fclose', d).onclick = () => doorCmd(cam, 'close');
    $('#fsim', d).onclick = () => { close(); simulateDialog(cam); };
  });
}

function simulateDialog(cam, after) {
  const cats = CAT_ORDER.concat(['access', 'call']);
  dialog(`<h2>${icon('zap')}Simulate an event</h2><p class="sub">Sends a test event through ${esc(cam.name)} exactly as if the camera had seen it:
    attendance and automations run for real. Useful for demo cameras and for checking your rules.</p>
    <div class="simgrid">${cats.map(c => `<button class="btn alt" data-cat="${c}">${icon(CAT_ICON[c])}${esc(catLabel(c))}</button>`).join('')}</div>
    <div class="acts"><button class="btn alt" data-close>Close</button></div>`, (d, close) => {
    $$('[data-cat]', d).forEach(b => b.onclick = async () => {
      try { const r = await post('e/cameras/' + cam.id + '/do/simulate', { category: b.dataset.cat }); toast(r.message); close(); if (after) after(); }
      catch (e) { toast(e.message, true); }
    });
  });
}

function camEventRow(e) {
  const cnt = e.category === 'occupancy' && e.people_count !== '' && e.people_count != null ? ' · ' + e.people_count + ' people' : '';
  return `<div class="dh-punch sev-${esc(e.severity)}" data-ev="${esc(e.id)}"><span class="dh-m">${icon(CAT_ICON[e.category] || 'bell')}</span>
    <div><b>${esc(e.category_label)}${e.person_name ? ' · ' + esc(e.person_name) : ''}</b>
    <span>${esc(e.camera)} · ${esc(e.code)}${cnt}${e.direction && e.direction !== 'none' ? ' · ' + esc(e.direction.toUpperCase()) : ''}${e.attendance ? ' · ' + esc(e.attendance) : ''}${e.automations ? ' · ' + esc(e.automations) : ''}</span></div>
    <time>${esc(String(e.event_time).slice(11, 16))}</time></div>`;
}

/* keep an event feed fresh while it is on screen */
function liveFeed(host, limit) {
  const draw = (events) => {
    host.innerHTML = events.map(camEventRow).join('') || '<div class="dh-empty">No camera events yet.</div>';
    $$('[data-ev]', host).forEach(x => x.onclick = () => go('rec:camera_events:' + x.dataset.ev));
  };
  $$('[data-ev]', host).forEach(x => x.onclick = () => go('rec:camera_events:' + x.dataset.ev));
  const timer = setInterval(async () => {
    if (!document.body.contains(host)) return clearInterval(timer);
    if (document.hidden) return;
    try { draw((await api('r/sec-live?limit=' + limit)).events); } catch (e) { /* keep the last list */ }
  }, 5000);
  return draw;
}

/* ---------------- Security → Live view ---------------- */
/* The camera wall fills the window: the grid gets every pixel left under the header, rows and
   columns follow the chosen layout, the picture keeps its own shape (no cropping), and the side
   panel (Events · Attendance · AI) can be hidden. Phones get one camera per row and scroll. */
async function viewSecLive(m) {
  const d = await api('r/sec-live?limit=40');
  const get = (k, dflt) => { try { return localStorage.getItem(k) || dflt; } catch (e) { return dflt; } };
  const put = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } };
  const st = { n: Number(get('sop.camLayout', 0)) || (d.cameras.length > 9 ? 16 : d.cameras.length > 4 ? 9 : d.cameras.length > 1 ? 4 : 1), page: 0,
    panel: get('sop.livePanel', '1') === '1', ai: aiOn(), tab: d.cameras.some(isAtt) ? 'att' : 'events' };
  m.innerHTML = `<div class="dh dh-panel livepage" id="lpage">
    <div class="dh-head lhead"><div class="lh-t"><div class="dh-h1">${icon('camera')}Live view</div>
      <div class="dh-date" id="lsum"></div></div>
      <div class="dh-acts">
        <div class="seg dark" role="group" aria-label="Cameras per screen">${[1, 4, 9, 16].map(n => `<button data-lay="${n}" title="${n} camera${n > 1 ? 's' : ''} per screen">${n}</button>`).join('')}</div>
        <span class="lpager" id="lpager" hidden><button class="dh-btn" data-pg="-1" aria-label="Previous cameras">${icon('chevronleft')}</button><span id="lpgn"></span><button class="dh-btn" data-pg="1" aria-label="Next cameras">${icon('chevronright')}</button></span>
        <button class="dh-btn" id="laitog" aria-pressed="${st.ai}" title="Show what the AI is watching on every camera">${icon('cpu')}<span>AI overlay</span></button>
        <button class="dh-btn" id="lpanel" aria-pressed="${st.panel}" title="Show or hide the side panel">${icon('panelright')}<span>Panel</span></button>
        <button class="dh-btn" id="lfs" title="Full screen (Esc to leave)">${icon('maximize')}<span>Full screen</span></button>
        <button class="dh-btn" data-go="e:cameras:list" title="Cameras & terminals">${icon('settings')}</button>
        ${can('security') ? `<button class="dh-btn primary" data-go="enew:cameras">${icon('plus')}<span>Add camera</span></button>` : ''}</div></div>
    ${d.cameras.length ? `<div class="livewrap wall" id="lwall"><div class="wallmain"><div class="camgrid" id="lcams"></div></div>
      <aside class="livepanel" id="lside"></aside></div>`
    : `<div class="dh-empty" style="padding:40px">No cameras yet. Add your face terminals and IP cameras under <b>Cameras &amp; terminals</b>,
       or load <b>Demo data</b> (Company → Demo data) to see simulated cameras.</div>`}
  </div>`;
  $$('[data-go]', m).forEach(b => b.onclick = () => go(b.dataset.go));
  const page = $('#lpage'), wall = $('#lwall');
  const summary = (x) => {
    const t = x.flow ? x.flow.total : null;
    $('#lsum').innerHTML = `${x.cameras.length} camera(s) · ${x.alerts} open alert(s)${t && x.cameras.some(isAtt) ? ` · <span class="sin">IN ${t.in}</span> · <span class="sout">OUT ${t.out}</span> · ${t.inside} inside` : ''}`;
  };
  summary(d);
  if (!d.cameras.length) return;

  const panel = livePanel($('#lside'), { tab: st.tab, id: 'lfeed' });
  const pick = (id, show) => { panel.pick(id, show); $$('.camtile', wall).forEach(t => t.classList.toggle('sel', t.dataset.cam === id)); };
  let loop;

  /* the grid gets exactly the height that is left in the window (wide screens) */
  const fit = () => {
    if (!document.body.contains(page)) { window.removeEventListener('resize', fit); return; }
    const narrow = window.innerWidth < 900;
    page.classList.toggle('narrow', narrow);
    if (narrow) { wall.style.height = ''; return; }
    const top = wall.getBoundingClientRect().top;
    const pad = document.fullscreenElement ? 12 : 18;
    wall.style.height = Math.max(320, window.innerHeight - top - pad) + 'px';
    arrange();
  };
  /* columns × rows that give each picture the most 16:9 area in the space there is:
     2×2 on a normal screen, wider rows on ultrawide, taller columns on a portrait screen */
  const arrange = () => {
    const g = $('#lcams'); if (!g) return;
    const count = g.children.length || 1;
    if (page.classList.contains('narrow')) { ['--cols', '--rows', '--tw', '--th'].forEach(k => g.style.removeProperty(k)); return; }
    const W = g.clientWidth, H = g.clientHeight, gap = 8;
    let best = { c: 1, r: count, a: 0, vw: 0, vh: 0 };
    for (let c = 1; c <= count; c++) {
      const r = Math.ceil(count / c);
      const w = (W - gap * (c - 1)) / c, h = (H - gap * (r - 1)) / r;
      const vw = Math.min(w, h * 16 / 9), vh = vw * 9 / 16;
      const a = vw * vh * count - (r * c - count) * 1;      // prefer no empty cells on a tie
      if (a > best.a) best = { c, r, a, vw, vh };
    }
    g.style.setProperty('--cols', best.c);
    g.style.setProperty('--rows', best.r);
    /* every tile exactly 16:9 and the block centred, so overlays sit on the picture, not on black bars */
    g.style.setProperty('--tw', Math.floor(best.vw) + 'px');
    g.style.setProperty('--th', Math.floor(best.vh) + 'px');
  };
  const render = () => {
    const cols = Math.round(Math.sqrt(st.n));
    const pages = Math.max(1, Math.ceil(d.cameras.length / st.n));
    st.page = Math.min(st.page, pages - 1);
    const shown = d.cameras.slice(st.page * st.n, st.page * st.n + st.n);
    const g = $('#lcams');
    g.className = 'camgrid wallgrid';
    g.style.setProperty('--cols', Math.min(cols, Math.max(1, shown.length)));
    g.style.setProperty('--rows', Math.max(1, Math.ceil(shown.length / cols)));
    g.innerHTML = shown.map(camTile).join('');
    requestAnimationFrame(arrange);
    iconize(g);
    $$('[data-lay]', m).forEach(b => b.classList.toggle('on', Number(b.dataset.lay) === st.n));
    $('#lpager').hidden = pages < 2;
    $('#lpgn').textContent = (st.page + 1) + ' / ' + pages;
    wireCamTiles(g, d.cameras, null, (id, fromAi) => { pick(id, fromAi); if (fromAi && !st.panel) { togglePanel(true); requestAnimationFrame(arrange); } });
    if (panel.cam) $$('.camtile', g).forEach(t => t.classList.toggle('sel', t.dataset.cam === panel.cam));
    if (loop) loop.tick();
  };
  const togglePanel = (v) => {
    st.panel = v; put('sop.livePanel', v ? '1' : '0');
    wall.classList.toggle('nopanel', !v);
    $('#lpanel').setAttribute('aria-pressed', v); $('#lpanel').classList.toggle('on', v);
  };
  $$('[data-lay]', m).forEach(b => b.onclick = () => { st.n = Number(b.dataset.lay); st.page = 0; put('sop.camLayout', st.n); render(); });
  $$('[data-pg]', m).forEach(b => b.onclick = () => { const pages = Math.ceil(d.cameras.length / st.n); st.page = (st.page + Number(b.dataset.pg) + pages) % pages; render(); });
  $('#lpanel').onclick = () => { togglePanel(!st.panel); requestAnimationFrame(arrange); };
  $('#laitog').onclick = () => {
    st.ai = !st.ai; put('sop.aiOverlay', st.ai ? '1' : '0');
    $('#laitog').setAttribute('aria-pressed', st.ai); $('#laitog').classList.toggle('on', st.ai);
    $$('.camtile', wall).forEach(t => t._setAi && t._setAi(st.ai));
  };
  $('#laitog').classList.toggle('on', st.ai);
  $('#lfs').onclick = () => { document.fullscreenElement ? document.exitFullscreen() : page.requestFullscreen && page.requestFullscreen().catch(() => toast('Full screen is not available here.', true)); };
  document.addEventListener('fullscreenchange', () => { if (document.body.contains(page)) { $('#lfs span').textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen'; setTimeout(fit, 50); } });
  window.addEventListener('resize', fit);
  togglePanel(st.panel);
  render();
  requestAnimationFrame(fit);
  loop = liveLoop(wall, { update: (x) => { panel.update(x); summary(x); } }, 40, 3000);
  loop.prime(d);
  pick(panel.cam);
}

/* ---------------- Security → AI analytics ---------------- */
async function viewSecAnalytics(m) {
  const days = S.secDays || 7;
  const d = await api('r/sec-analytics?days=' + days);
  const max7 = (c) => Math.max(1, ...d.by_day.map(x => x[c]));
  const spark = (c) => `<div class="spark" aria-hidden="true">${d.by_day.map((x, i) => `<i title="${fmtDate(x.date)}: ${x[c]}" style="height:${Math.round(x[c] / max7(c) * 100)}%" class="${i === d.by_day.length - 1 ? 'now' : ''}"></i>`).join('')}</div>`;
  const tile = (c, i) => `<button class="stat fam" data-go="e:camera_events:list"><span class="si">${icon(CAT_ICON[c])}</span><b>${d.totals[c] || 0}</b>
    <span>${i + 1}. ${esc(d.labels[c])}</span><small>${d.by_day.reduce((s, x) => s + x[c], 0)} in ${d.days} days</small>${spark(c)}</button>`;
  const hmax = Math.max(1, ...d.hours.map(h => h.count));
  const bars = (obj) => { const tot = Object.values(obj).reduce((s, v) => s + v, 0) || 1; return Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="fr"><span>${esc(k)}</span><div class="fb"><i style="width:${Math.round(v / tot * 100)}%"></i></div><span class="fv">${v}</span></div>`).join(''); };
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('chart')}AI analytics</h1><p class="sub">What the cameras saw today, and over the last ${d.days} days. ${d.alerts_open} alert(s) waiting.</p></div>
    <div class="row"><select id="sdays">${[1, 7, 14, 30].map(n => `<option value="${n}" ${n === d.days ? 'selected' : ''}>Last ${n} day${n > 1 ? 's' : ''}</option>`).join('')}</select>
      <button class="btn alt" data-go="sec:live" data-icon="camera">Live view</button><button class="btn alt" data-go="e:camera_events:list" data-icon="list">Event monitor</button></div></div>
    <div class="stats fams">${CAT_ORDER.map(tile).join('')}</div>
    <div class="dgrid">
      <section class="card c6"><div class="ch"><h2>${icon('users')}Occupancy now</h2><span class="right hint">latest count per camera, last 30 min</span></div>
        ${d.zones.length ? `<div class="funnel">${d.zones.map(z => `<div class="fr"><span>${esc(z.zone)}</span><div class="fb ${z.limit && z.people > z.limit ? 'over' : ''}"><i style="width:${z.limit ? Math.min(100, Math.round(z.people / z.limit * 100)) : Math.min(100, z.people * 5)}%"></i></div>
          <span class="fv">${z.people}${z.limit ? ' / ' + z.limit : ''}</span></div>`).join('')}</div>` : '<div class="empty" style="padding:18px">No occupancy counts in the last 30 minutes.</div>'}</section>
      <section class="card c6"><div class="ch"><h2>${icon('idcard')}Face ID & automatic attendance, today</h2></div>
        <div class="minis"><div><b>${d.faces.recognised_people}</b><span>People recognised</span></div><div><b>${d.faces.recognitions}</b><span>Recognitions</span></div>
        <div class="${d.faces.strangers ? 'warn' : ''}"><b>${d.faces.strangers}</b><span>Strangers seen</span></div><div><b>${d.auto_attendance_today}</b><span>Punches from cameras</span></div></div></section>
      <section class="card c8"><div class="ch"><h2>${icon('clock')}Events by hour, today</h2></div>
        <div class="hours">${d.hours.map(h => `<div title="${String(h.hour).padStart(2, '0')}:00 · ${h.count} event(s)"><i style="height:${Math.round(h.count / hmax * 100)}%"></i><span>${h.hour % 3 ? '' : String(h.hour).padStart(2, '0')}</span></div>`).join('')}</div></section>
      <section class="card c4"><div class="ch"><h2>${icon('face')}Face analytics</h2><span class="right hint">today</span></div>
        ${Object.keys(d.attributes).length ? Object.entries(d.attributes).map(([k, v]) => `<div class="attrh">${esc(k)}</div><div class="funnel">${bars(v)}</div>`).join('') : '<div class="empty" style="padding:18px">No face attributes reported today.</div>'}</section>
      <section class="card c6"><div class="ch"><h2>${icon('camera')}By camera, today</h2></div>
        ${d.by_camera.length ? `<table class="list"><thead><tr><th>Camera</th><th class="num">Events</th><th class="num">Warnings</th></tr></thead><tbody>${d.by_camera.map(c => `<tr><td>${esc(c.camera)}</td><td class="num">${c.count}</td><td class="num">${c.warnings || ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty" style="padding:18px">No events today.</div>'}</section>
      <section class="card c6"><div class="ch"><h2>${icon('zap')}Automations</h2><button class="btn alt sm right" data-go="enew:automation_rules" data-icon="plus">New rule</button></div>
        ${d.rules.length ? `<table class="list"><thead><tr><th>Rule</th><th>When</th><th>Then</th><th class="num">Runs</th></tr></thead><tbody>${d.rules.map(r => `<tr class="click" data-rule="${esc(r.id)}"><td><b>${esc(r.name)}</b>${r.active ? '' : ' <span class="st tone-mute">Off</span>'}</td>
          <td class="sm">${esc(r.trigger === 'any' ? 'Any event' : d.labels[r.trigger] || r.trigger)}</td><td class="sm">${esc(optLabel(ENT('automation_rules').fields.find(f => f.name === 'action'), r.action))}</td><td class="num">${r.fired_count}</td></tr>`).join('')}</tbody></table>`
          : '<div class="empty" style="padding:18px">No automations yet.</div>'}</section>
    </div>`;
  $$('[data-go]', m).forEach(b => b.onclick = () => go(b.dataset.go));
  $$('[data-rule]', m).forEach(r => r.onclick = () => go('rec:automation_rules:' + r.dataset.rule));
  $('#sdays').onchange = () => { S.secDays = Number($('#sdays').value); go(S.view, { nohash: true }); };
}

/* ---------------- camera record: live picture and connection details ---------------- */
function cameraPanel(host, cam) {
  const origin = location.origin;
  const box = (label, val) => `<div style="margin-bottom:10px"><label>${esc(label)}</label><div class="copybox"><input readonly value="${esc(val)}"><button class="btn alt sm" data-copy="${esc(val)}" data-icon="copy">Copy</button></div></div>`;
  const help = cam.protocol === 'dahua_http'
    ? `<ol class="hint" style="font-size:13px"><li>Give the camera or face terminal a fixed IP that this SOP server can reach, and enter it with the admin user here.</li>
       <li><b>Test connection</b> fills in model and serial. Live view then works at once.</li>
       <li>With <b>Receive events in real time</b> ticked, SOP keeps an event stream open to the device (motion, smart rules, face recognition, door events).</li>
       <li>For automatic attendance: set <b>Use for attendance</b> to Entrance or Exit, and give each employee the same <b>Terminal user ID</b> as their face record on the device.</li></ol>`
    : cam.protocol === 'hik_isapi'
      ? `<ol class="hint" style="font-size:13px"><li>Enable ISAPI and digest authentication on the device, then enter its IP and admin user here.</li>
       <li>SOP reads still pictures, opens doors and listens to the alert stream. Face recognition events give the employee number for attendance.</li></ol>`
      : cam.protocol === 'webhook'
        ? `<p class="sub">The device, NVR or video management software posts each event to SOP. Point its "HTTP event / alarm server" at:</p>${box('Event URL (POST, JSON or Hikvision XML)', origin + '/hook/camera/' + cam.push_token)}
          <div class="mono" style="background:rgba(255,255,255,.7);border-radius:10px;padding:10px 12px;white-space:pre;overflow:auto">{"events":[{"code":"FaceRecognition","person_id":"101","similarity":93,"direction":"in","time":"2026-12-12 08:01:10"}]}</div>`
        : `<p class="sub">A demo camera: no hardware. The picture is simulated; use <b>Simulate event</b> to try face ID, attendance and automations.</p>`;
  const pc = { ...cam, has_door: cam.has_door === '1' || cam.kind === 'face_terminal', demo: cam.protocol === 'demo' || cam.kind === 'demo',
    live: { mode: 'picture' }, grid_stream: cam.full_stream || 'main', full_stream: cam.full_stream || 'main', transcode: cam.transcode || 'auto' };
  host.innerHTML = `<section class="card"><div class="ch"><h2>${icon('camera')}Live view and connection</h2><span class="right">${cam.last_seen_at ? 'Last contact ' + esc(fmtDT(cam.last_seen_at)) : 'No contact yet'}</span></div>
    <div class="camrec"><div class="camtile solo"><div class="camview" id="recview"></div>
      <div class="camtop"><span class="camname">${esc(cam.name)}</span><span class="camtags"><span class="camstate" id="recmode">…</span></span></div>
      <div class="cambar"><button class="dh-btn sm" id="recfull">${icon('eye')}Large view</button></div></div>
    <div>${help}${cam.stream_url ? box('RTSP stream (VLC, NVR, video wall)', cam.stream_url) : ''}${cam.protocol !== 'webhook' && cam.push_token ? box('Or push events from an NVR / VMS to', origin + '/hook/camera/' + cam.push_token) : ''}
    ${cam.last_result ? `<div class="banner ${/fail|closed/i.test(cam.last_result) ? '' : 'good'}" style="margin:10px 0 0">${esc(cam.last_result)}</div>` : ''}</div></div></section>
    <section class="card" id="streamcard"><div class="ch"><h2>${icon('signal')}Video stream &amp; encoding</h2></div><div class="hint">Reading the camera…</div></section>`;
  $$('[data-copy]', host).forEach(b => b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); } catch (err) { toast('Select and copy the text', true); } });
  $('#recfull', host).onclick = () => camFull(pc);
  $('#recview', host).ondblclick = () => camFull(pc);
  streamCard($('#streamcard', host), pc, (info) => {
    pc.live = info.plan;
    livePlayer($('#recview', host), pc, 'full', (p) => modeBadge($('#recmode', host), p));
  });
}

/* what the server and the camera can do for live video, and one-click tuning */
async function streamCard(card, cam, ready, recheck) {
  let info;
  try { info = await api('sec/stream/' + cam.id + (recheck ? '?recheck=1' : '')); }
  catch (e) { card.innerHTML = `<div class="ch"><h2>${icon('signal')}Video stream &amp; encoding</h2></div><div class="banner">${esc(e.message)}</div>`; return; }
  if (ready) ready(info);
  const MODE = { video: 'Full-motion video: the camera\'s own H.264 / H.265, copied without re-encoding', mjpeg: 'MJPEG straight from the camera', picture: 'Still pictures' };
  const enc = info.encoding || {};
  const row = (label, s) => s ? `<tr><td><b>${label}</b></td><td>${esc(s.codec || '')}${s.profile ? ' <span class="sm">' + esc(s.profile) + '</span>' : ''}</td>
    <td class="num">${s.width ? s.width + '×' + s.height : ''}</td><td class="num">${s.fps != null ? s.fps : ''}</td><td class="num">${s.bitrate_kbps != null ? s.bitrate_kbps + ' kbps' : ''}${s.control ? ' <span class="sm">' + esc(s.control) + '</span>' : ''}</td>
    <td class="num">${s.gop != null ? s.gop + (s.fps ? ' <span class="sm">(' + Math.round(s.gop / s.fps * 10) / 10 + ' s)</span>' : '') : ''}</td></tr>` : '';
  const tips = [];
  const main = enc.main, sub = enc.sub;
  if (main && /265|hevc/i.test(main.codec)) tips.push('The main stream is H.265. Edge and Safari usually play it with hardware decoding; other browsers get it converted to H.264, which costs server CPU. For the lightest load, use H.264.');
  if (main && main.gop && main.fps && main.gop / main.fps > 2) tips.push('Key frames come every ' + Math.round(main.gop / main.fps) + ' seconds, so the video takes that long to start. A key frame every second starts it almost at once.');
  if (!info.ffmpeg && info.plan.mode !== 'video') tips.push('FFmpeg is not installed on the SOP server, so full-motion video is not available yet. Put ffmpeg.exe in the sop\\tools\\ffmpeg folder (or set SOP_FFMPEG) and press Check again.');
  if (!info.ffmpeg && sub && !/mjpe?g/i.test(sub.codec)) tips.push('Without FFmpeg, set the sub stream to MJPEG for moving pictures (button below).');
  const canTune = can('settings') && enc.source && enc.source !== 'none';
  card.innerHTML = `<div class="ch"><h2>${icon('signal')}Video stream &amp; encoding</h2><button class="btn alt sm right" id="srecheck" data-icon="refresh">Check again</button></div>
    <div class="minis three"><div><b>${esc((MODE_LABEL[info.plan.mode] || info.plan.mode).replace('LIVE MJPEG', 'MJPEG'))}</b><span>${esc(MODE[info.plan.mode] || '')}</span></div>
      <div class="${info.ffmpeg ? '' : 'warn'}"><b>${info.ffmpeg ? 'FFmpeg ' + esc(info.ffmpeg.version) : 'No FFmpeg'}</b><span>${info.ffmpeg ? 'Relays video without re-encoding' + (info.ffmpeg.convert ? '; can convert H.265' : '') : 'Needed for full-motion video'}</span></div>
      <div><b>${info.running.length ? info.running.reduce((s, r) => s + r.viewers, 0) + ' watching' : 'Idle'}</b><span>${info.running.map(r => esc(r.stream + ': ' + [r.codec, r.size, r.fps ? r.fps + ' fps' : '', r.kbps ? r.kbps + ' kbps' : ''].filter(Boolean).join(' · '))).join('<br>') || 'No stream open right now'}</span></div></div>
    ${enc.main || enc.sub ? `<div class="tw" style="margin-top:12px"><table class="list"><thead><tr><th>Stream</th><th>Codec</th><th class="num">Resolution</th><th class="num">FPS</th><th class="num">Bit rate</th><th class="num">Key frame every</th></tr></thead>
      <tbody>${row('Main (HD)', main)}${row('Sub (SD)', sub)}</tbody></table></div>` : info.encoding_error ? `<div class="banner" style="margin-top:12px">Could not read the camera's encoding: ${esc(info.encoding_error)}</div>` : ''}
    ${tips.length ? `<ul class="tips">${tips.map(t => '<li>' + esc(t) + '</li>').join('')}</ul>` : ''}
    ${canTune ? `<div class="acts" style="justify-content:flex-start;flex-wrap:wrap">${Object.entries(info.presets).map(([k, v]) => `<button class="btn alt" data-preset="${k}" data-icon="${k === 'video' ? 'zap' : 'camera'}">${k === 'video' ? 'Tune for full-motion video' : 'Sub stream as MJPEG'}<span class="sm" style="display:block;font-weight:400">${esc(v)}</span></button>`).join('')}</div>` : ''}`;
  iconize(card);
  $('#srecheck', card).onclick = () => streamCard(card, cam, null, true);
  $$('[data-preset]', card).forEach(b => b.onclick = () => dialog(`<h2>Change the camera's encoding?</h2><p class="sub">${esc(info.presets[b.dataset.preset])}.
    This is saved on the camera itself and also applies to its recordings and to any NVR that records it.</p>
    <div class="acts"><button class="btn alt" data-close>Cancel</button><button class="btn gold" id="pok">Save to camera</button></div>`, (d, close) => {
    $('#pok', d).onclick = async () => {
      try { const r = await post('sec/stream/' + cam.id, { preset: b.dataset.preset }); close(); toast(r.message); streamCard(card, cam); }
      catch (e) { close(); toast(e.message, true); }
    };
  }));
}

/* ---------------- Security → device settings (read from / written to the device) ---------------- */
async function viewSecDevice(m, id) {
  const cam = (await api('e/cameras/' + id)).row;
  const name = S.secGroup && S.secGroup.cam === id ? S.secGroup.name : '';
  let cfg, err = '';
  try { cfg = await api('sec/config/' + id + (name ? '?name=' + encodeURIComponent(name) : '')); } catch (e) { err = e.message; }
  m.innerHTML = `<div class="crumb"><a href="#${encodeURIComponent('rec:cameras:' + id)}">${esc(cam.name)}</a></div>
    <h1>${hicon('settings')}Device settings</h1><p class="sub">${esc(cam.name)} · ${esc(cam.model || cam.brand)} · read from the device and saved back to it${cfg && cfg.demo ? ' (demo device)' : ''}.</p>
    <div class="recbar glass"><button class="btn alt" data-act="test" data-icon="plug">Test connection</button><button class="btn alt" data-act="apply_ai" data-icon="upload">Push analytics to device</button>
      ${cam.has_door === '1' || cam.kind === 'face_terminal' ? '<button class="btn alt" data-act="door_open" data-icon="door">Open door</button><button class="btn alt" data-act="door_close" data-icon="lock">Close door</button>' : ''}
      <button class="btn alt right" data-go="rec:cameras:${esc(id)}" data-icon="edit">Camera record</button></div>
    ${err ? `<div class="banner">${icon('alert')} ${esc(err)}</div>` : `
    <section class="card"><div class="ch"><h2>${icon('layers')}Settings page</h2>
      <select id="cgroup" class="right" style="max-width:360px">${cfg.groups.map(g => `<option ${g === cfg.name ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></div>
      ${cfg.kind === 'kv' ? `<div class="tw"><table class="list kvtable"><thead><tr><th>Setting</th><th>Value</th></tr></thead><tbody>
        ${Object.entries(cfg.values).map(([k, v]) => `<tr><td class="mono sm">${esc(k.replace(/^table\./, ''))}</td><td><input data-k="${esc(k)}" data-orig="${esc(v)}" value="${esc(v)}"></td></tr>`).join('') || '<tr><td colspan="2" class="empty">Nothing returned for this page.</td></tr>'}</tbody></table></div>`
      : `<textarea id="cxml" rows="18" class="mono" style="width:100%">${esc(cfg.text)}</textarea>`}
      <div class="acts" style="justify-content:flex-start"><button class="btn gold" id="csave" data-icon="save">Save to device</button><span class="hint">Only changed values are sent.</span></div></section>`}`;
  $$('[data-go]', m).forEach(b => b.onclick = () => go(b.dataset.go));
  $$('[data-act]', m).forEach(b => b.onclick = () => runAction('cameras', b.dataset.act, cam));
  if (err) return;
  $('#cgroup').onchange = () => { S.secGroup = { cam: id, name: $('#cgroup').value }; go(S.view, { nohash: true }); };
  $('#csave').onclick = async () => {
    try {
      let body;
      if (cfg.kind === 'kv') {
        const values = {};
        $$('[data-k]', m).forEach(i => { if (i.value !== i.dataset.orig) values[i.dataset.k] = i.value; });
        if (!Object.keys(values).length) return toast('Nothing changed');
        body = { name: cfg.name, values };
      } else body = { name: cfg.name, text: $('#cxml').value };
      const r = await post('sec/config/' + id, body);
      toast(r.message || 'Saved'); go(S.view, { nohash: true });
    } catch (e) { toast(e.message, true); }
  };
}

/* ---------------- Company → Import & export ---------------- */
async function viewData(m) {
  const t = await api('data/tables');
  const slug = S.boot.company.slug;
  const owner = ['owner', 'admin'].includes(S.boot.role) || isPlatform();
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('database')}Import &amp; export</h1>
    <p class="sub">Move ${esc(S.boot.company.name)}'s data between SOP servers. SQLite and PostgreSQL companies share one schema (${esc(t.schema)}), so a file from either imports into either.</p></div></div>
    <div class="dgrid">
      <section class="card c6"><div class="ch"><h2>${icon('download')}Export the whole company</h2></div>
        <p class="sub">One JSON file with every table, exactly as stored, plus the company's users and their roles.</p>
        ${can('settings') ? '<label class="chk"><input type="checkbox" id="xsec"> Include device passwords and API keys (cameras, terminals, translation)</label>' : ''}
        ${isPlatform() ? '<label class="chk"><input type="checkbox" id="xpw"> Include password hashes, so people keep their passwords on the new server</label>' : ''}
        <div class="hint" style="margin:8px 0 12px">Keep the file private: it holds all of the company's records${can('settings') ? ', and the passwords you tick above' : ''}.</div>
        <button class="btn gold" id="xgo" data-icon="download">Download export</button></section>
      <section class="card c6"><div class="ch"><h2>${icon('upload')}Import a company export</h2></div>
        <p class="sub">The file is checked against this database first: every table and column must match. Importing <b>replaces all data</b> in ${esc(S.boot.company.name)}.</p>
        ${owner ? `<button class="btn alt" id="ifile" data-icon="upload">Choose export file…</button><div id="ireport"></div>` : '<div class="banner">Only an owner or administrator can import.</div>'}</section>
    </div>
    <section class="card"><div class="ch"><h2>${icon('table')}Tables</h2><span class="right hint">CSV with the table's exact columns. Download a template, fill it in, import it back.</span></div>
      <div class="tw"><table class="list"><thead><tr><th>Table</th><th class="num">Rows</th><th>Columns</th><th></th></tr></thead><tbody>
      ${t.tables.map(x => `<tr><td><b>${esc(x.table)}</b></td><td class="num">${x.rows}</td><td class="sm" style="max-width:520px">${esc(x.columns.join(', '))}</td>
        <td class="row" style="justify-content:flex-end;flex-wrap:nowrap"><a class="mini" href="/api/data/table/${esc(x.table)}.csv">CSV</a><a class="mini" href="/api/data/table/${esc(x.table)}.csv?template=1">Template</a>
        ${owner ? `<button class="mini" data-imp="${esc(x.table)}">Import</button>` : ''}</td></tr>`).join('')}</tbody></table></div></section>`;
  $('#xgo').onclick = () => {
    const q = [$('#xsec') && $('#xsec').checked ? 'secrets=1' : '', $('#xpw') && $('#xpw').checked ? 'passwords=1' : ''].filter(Boolean).join('&');
    location.href = '/api/data/export' + (q ? '?' + q : '');
  };
  const pickFile = (accept, cb) => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.onchange = async () => { if (i.files[0]) cb(await i.files[0].text(), i.files[0].name); }; i.click(); };
  if ($('#ifile')) $('#ifile').onclick = () => pickFile('.json,application/json', async (text, fname) => {
    let file;
    try { file = JSON.parse(text); } catch (e) { return toast('That file is not JSON.', true); }
    try {
      const r = await post('data/check', { file });
      const rows = r.report.filter(x => x.rows || x.status !== 'not in file (will be emptied)');
      $('#ireport').innerHTML = `<div class="banner ${r.ok ? 'good' : ''}" style="margin:12px 0">${icon(r.ok ? 'check' : 'alert')}
        <span><b>${esc(fname)}</b> · ${esc(r.source.company || '')} (${esc(r.source.storage || '')}) · exported ${esc(fmtDT(r.exported_at))} · ${r.rows} rows · ${r.users} user(s).
        ${r.ok ? (r.same_schema ? 'Every table and column matches this database.' : 'Compatible: tables match; columns added since then get their defaults.') : 'This file does not match this database.'}</span></div>
        <div class="tw" style="max-height:260px;overflow:auto"><table class="list"><thead><tr><th>Table</th><th class="num">Rows</th><th>Check</th></tr></thead><tbody>
        ${rows.map(x => `<tr><td>${esc(x.table)}</td><td class="num">${x.rows}</td><td class="sm"><span class="st ${x.status === 'match' ? 'tone-good' : /older|not in file/.test(x.status) ? 'tone-info' : 'tone-bad'}">${esc(x.status)}</span>
          ${x.extra && x.extra.length ? ' ' + esc(x.extra.join(', ')) : ''}${x.missing && x.missing.length && x.status !== 'match' ? ' ' + esc(x.missing.join(', ')) : ''}</td></tr>`).join('')}</tbody></table></div>
        ${r.ok ? `<label class="chk" style="margin-top:12px"><input type="checkbox" id="iauth" checked> Also give the file's users their roles here${isPlatform() ? ' (accounts that do not exist yet are created with their saved passwords)' : ' (only people who already have an account)'}</label>
          <label style="margin-top:10px">Type <b>${esc(slug)}</b> to replace all data in ${esc(S.boot.company.name)}</label><input id="iconf" autocomplete="off">
          <div class="acts" style="justify-content:flex-start"><button class="btn danger" id="igo" data-icon="upload">Replace all data with this file</button></div>` : ''}`;
      if ($('#igo')) $('#igo').onclick = async () => {
        if ($('#iconf').value.trim() !== slug) return toast('Type ' + slug + ' to confirm.', true);
        $('#igo').disabled = true;
        try {
          const res = await post('data/import', { file, auth: $('#iauth').checked, confirm: slug });
          toast('Imported ' + res.rows + ' rows' + (res.auth.linked ? ' · ' + res.auth.linked + ' role(s)' : ''));
          REF = {}; setTimeout(() => location.reload(), 900);
        } catch (e) { toast(e.message, true); $('#igo').disabled = false; }
      };
    } catch (e) { toast(e.message, true); }
  });
  $$('[data-imp]', m).forEach(b => b.onclick = () => pickFile('.csv,text/csv', (csv, fname) => {
    dialog(`<h2>${icon('upload')}Import ${esc(b.dataset.imp)}</h2><p class="sub">${esc(fname)}: the header row must use the table's column names.
      Rows with an existing <b>id</b> are updated; rows without one are added. Business rules (numbering, postings) are not re-run for raw table imports.</p>
      <label class="chk"><input type="radio" name="imode" value="append" checked> Add and update rows</label>
      <label class="chk"><input type="radio" name="imode" value="replace"> Replace the whole table</label>
      <div class="acts"><button class="btn alt" data-close>Cancel</button><button class="btn gold" id="tgo" data-icon="upload">Import</button></div>`, (d, close) => {
      $('#tgo', d).onclick = async () => {
        try { const r = await post('data/table/' + b.dataset.imp, { csv, mode: $('input[name=imode]:checked', d).value }); close(); toast(r.rows + ' row(s) imported into ' + r.table); go(S.view, { nohash: true }); }
        catch (e) { toast(e.message, true); }
      };
    });
  }));
}

/* ---------------- Company → Demo data ---------------- */
async function viewDemo(m) {
  const s = await api('demo');
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('layers')}Demo data</h1>
    <p class="sub">Sample customers, leads, quotations, invoices, projects, work orders, purchases, expenses, employees, attendance, cameras, events and automations,
    so every module can be tried before go-live. Removing it deletes exactly those records and nothing you entered yourself.</p></div></div>
    ${s.loaded ? `<section class="card"><div class="ch"><h2>${icon('check')}Loaded</h2><span class="right hint">${esc(fmtDT(s.loaded_at))} by ${esc(s.by || '')}</span></div>
      <p class="sub">${s.records} demo records in this company:</p>
      <div class="chips">${Object.entries(s.counts).map(([t, n]) => `<span class="st tone-info">${esc((ENT(t) && ENT(t).plural) || t.replace(/_/g, ' '))} · ${n}</span>`).join(' ')}</div>
      <div class="acts" style="justify-content:flex-start;margin-top:16px"><button class="btn danger" id="drm" data-icon="trash">Remove demo data (go live)</button></div></section>`
    : `<section class="card"><div class="ch"><h2>${icon('layers')}Not loaded</h2></div>
      <p class="sub">Loads about 200 records into ${esc(S.boot.company.name)}. Your own records are not touched.</p>
      <div class="acts" style="justify-content:flex-start"><button class="btn gold" id="dld" data-icon="plus">Load demo data</button></div></section>`}`;
  if ($('#dld')) $('#dld').onclick = async () => {
    $('#dld').disabled = true; $('#dld').textContent = 'Loading…';
    try { const r = await post('demo/load', {}); toast(r.message); REF = {}; go('home'); } catch (e) { toast(e.message, true); go(S.view, { nohash: true }); }
  };
  if ($('#drm')) $('#drm').onclick = () => dialog(`<h2>Remove demo data?</h2><p class="sub">Deletes the ${s.records} demo records and the journal entries posted from them, and restarts
    numbering that only demo records used. Records you created yourself stay. This cannot be undone.</p>
    <div class="acts"><button class="btn alt" data-close>Cancel</button><button class="btn danger" id="drmok" data-icon="trash">Remove</button></div>`, (d, close) => {
    $('#drmok', d).onclick = async () => { try { const r = await post('demo/remove', {}); close(); toast(r.message); REF = {}; go('home'); } catch (e) { close(); toast(e.message, true); } };
  });
}
