'use strict';
/* Project command center renderer (SightLine inside SOP).
   Stand-alone: used by Projects → Dashboards, the wall display (/wall/…) and the customer portal.
   SL.render(host, data, { theme, widgets, kiosk }) draws every widget the project has switched on.
   Data comes from lib/modules/sightline.js (projectData). */
(function () {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fd = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || '')); return m ? Number(m[3]) + ' ' + MON[Number(m[2]) - 1] + ' ' + m[1] : ''; };
  const fds = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || '')); return m ? Number(m[3]) + ' ' + MON[Number(m[2]) - 1] : ''; };
  const ago = (ts) => {
    const s = (Date.now() - Date.parse(ts)) / 1000;
    if (!isFinite(s)) return '';
    if (s < 90) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago'; return Math.round(s / 86400) + ' d ago';
  };
  const ST = { todo: 'To do', in_progress: 'In progress', review: 'Review', done: 'Done', blocked: 'Blocked' };
  const ST_ORDER = ['done', 'review', 'in_progress', 'todo', 'blocked'];
  const KIND = { update: 'Update', site_log: 'Site log', milestone: 'Milestone', broadcast: 'Announcement', alert: 'Alert', safety: 'Safety' };
  const WO = { scheduled: 'Scheduled', in_progress: 'On site', on_hold: 'On hold', completed: 'Work done', signed: 'Signed', closed: 'Closed', invoiced: 'Closed', cancelled: 'Cancelled' };
  const THEMES = { emerald: 'Command deck · emerald', sapphire: 'Midnight sapphire', titanium: 'Titanium white', matrix: 'Tactical matrix', glass: 'Apex glass' };
  const WIDGETS = {
    ticker: 'Live status ticker', progress: 'Overall progress', health: 'Project health', burndown: 'Burn-down', scurve: 'S-curve (planned vs actual)',
    status_mix: 'Task status mix', safety: 'Site safety index', weather: 'Site weather', milestones: 'Milestone countdown', ongoing: 'Ongoing works',
    info: 'Project info & contacts', feed: 'Activity feed', gantt: 'Gantt timeline', kanban: 'Kanban board', tasks: 'Task checklist',
    workorders: 'Site visits', finance: 'Budget & billing',
  };
  const SIZE = { ticker: 12, progress: 3, health: 3, safety: 3, weather: 3, burndown: 6, scurve: 6, status_mix: 6, milestones: 4, ongoing: 4, info: 4,
    feed: 4, gantt: 12, kanban: 12, tasks: 6, workorders: 6, finance: 6 };

  /* ---------- small charts (SVG) ---------- */
  function ring(pct, label, sub) {
    const r = 54, C = 2 * Math.PI * r, v = Math.max(0, Math.min(100, Number(pct) || 0));
    return `<div class="sl-ring"><svg viewBox="0 0 140 140" role="img" aria-label="${esc(label)} ${v}%">
      <circle cx="70" cy="70" r="${r}" class="sl-track" stroke-width="12" fill="none"/>
      <circle cx="70" cy="70" r="${r}" class="sl-acc" stroke-width="12" fill="none" stroke-linecap="round"
        stroke-dasharray="${(C * v / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 70 70)"/>
      <text x="70" y="68" text-anchor="middle" class="sl-big">${v}%</text><text x="70" y="90" text-anchor="middle" class="sl-cap">${esc(sub || '')}</text></svg></div>`;
  }
  /* speedometer: red / amber / green zones, tick labels and a needle */
  function gauge(v) {
    if (v === null || v === undefined) return '<div class="sl-none">No safety index entered yet.</div>';
    v = Math.max(0, Math.min(100, Number(v) || 0));
    const cx = 90, cy = 92, r = 66;
    const pt = (p, rr) => { const a = Math.PI * (1 - p / 100); return [cx + rr * Math.cos(a), cy - rr * Math.sin(a)]; };
    const arc = (p0, p1, cls) => { const [x0, y0] = pt(p0, r), [x1, y1] = pt(p1, r); return `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}" class="${cls}" stroke-width="13" fill="none"/>`; };
    const tone = v >= 85 ? 'good' : v >= 65 ? 'warn' : 'bad';
    const [nx, ny] = pt(v, r - 14);
    const ticks = [0, 20, 40, 60, 80, 100].map(p => { const [x, y] = pt(p, r - 24); return `<text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}" text-anchor="middle" class="sl-ax">${p}</text>`; }).join('');
    return `<svg viewBox="0 0 180 128" class="sl-gauge" role="img" aria-label="Safety index ${v} of 100">
      ${arc(0, 64.5, 'sl-bad')}${arc(65.5, 84.5, 'sl-warn')}${arc(85.5, 100, 'sl-good')}${ticks}
      <line x1="${cx}" y1="${cy}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" class="sl-needle" stroke-width="3.5" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="6" class="sl-hub"/>
      <text x="${cx}" y="118" text-anchor="middle" class="sl-big sl-${tone}t">${v}%</text></svg>
      <div class="sl-gcap">Current safety score · <b class="${tone}">${tone === 'good' ? 'Safe' : tone === 'warn' ? 'Watch' : 'Act now'}</b></div>`;
  }
  /* burn-down as bars: plan remaining (ghost) and actual remaining (solid), about 14 bars */
  function bars(pts) {
    const n = pts.length;
    if (n < 2) return '<div class="sl-none">Not enough dates yet to draw this chart.</div>';
    const k = Math.max(1, Math.ceil(n / 14)), pick = pts.filter((_, i) => i % k === 0 || i === n - 1);
    const W = 560, H = 210, L = 34, R = 8, T = 12, B = 26, bw = (W - L - R) / pick.length;
    const Y = (v) => T + (H - T - B) * (1 - v / 100);
    let g = '';
    for (const v of [0, 25, 50, 75, 100]) g += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="sl-gl"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" class="sl-ax">${v}%</text>`;
    pick.forEach((p, i) => {
      const x = L + i * bw + bw * .18, w = bw * .64;
      g += `<rect x="${x.toFixed(1)}" y="${Y(p.ideal).toFixed(1)}" width="${w.toFixed(1)}" height="${(H - B - Y(p.ideal)).toFixed(1)}" rx="3" class="sl-barg"><title>${fd(p.d)} · plan ${Math.round(p.ideal)}% left</title></rect>`;
      if (p.left !== null) g += `<rect x="${(x + w * .2).toFixed(1)}" y="${Y(p.left).toFixed(1)}" width="${(w * .6).toFixed(1)}" height="${(H - B - Y(p.left)).toFixed(1)}" rx="3" class="sl-bara"><title>${fd(p.d)} · ${Math.round(p.left)}% of the work left</title></rect>`;
      if (i === 0 || i === pick.length - 1 || i === Math.floor(pick.length / 2)) g += `<text x="${(x + w / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="sl-ax">${fds(p.d)}</text>`;
    });
    return `<div class="sl-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Work remaining over time">${g}</svg>
      <div class="sl-legend"><span><i class="pl"></i>Plan remaining</span><span><i class="ac"></i>Actual remaining</span></div></div>`;
  }
  /* line chart: one or two series over dates, a crosshair + tooltip on hover (bound in bind()) */
  function lines(id, pts, series, yMax) {
    const W = 560, H = 210, L = 34, R = 66, T = 12, B = 26;
    const n = pts.length;
    if (n < 2) return '<div class="sl-none">Not enough dates yet to draw this chart.</div>';
    const X = (i) => L + (W - L - R) * i / (n - 1), Y = (v) => T + (H - T - B) * (1 - v / yMax);
    let g = '';
    for (const v of [0, 25, 50, 75, 100].map(p => yMax * p / 100)) g += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="sl-gl"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" class="sl-ax">${Math.round(v)}${yMax === 100 ? '%' : ''}</text>`;
    const ticks = [0, Math.floor((n - 1) / 2), n - 1];
    for (const i of ticks) g += `<text x="${X(i)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}" class="sl-ax">${fds(pts[i].d)}</text>`;
    const todayI = pts.findIndex(p => p.d >= (window.__slToday || ''));
    if (todayI > 0 && todayI < n - 1) g += `<line x1="${X(todayI)}" x2="${X(todayI)}" y1="${T}" y2="${H - B}" class="sl-today"/><text x="${X(todayI) + 4}" y="${T + 10}" class="sl-ax">today</text>`;
    let labels = [];
    for (const s of series) {
      const seg = pts.map((p, i) => p[s.key] === null || p[s.key] === undefined ? null : [X(i), Y(p[s.key])]).filter(Boolean);
      if (!seg.length) continue;
      if (s.cls === 'ac' && seg.length > 1) g += `<polygon points="${seg[0][0].toFixed(1)},${H - B} ${seg.map(q => q.map(v => v.toFixed(1)).join(',')).join(' ')} ${seg[seg.length - 1][0].toFixed(1)},${H - B}" class="sl-area"/>`;
      g += `<polyline points="${seg.map(q => q.map(v => v.toFixed(1)).join(',')).join(' ')}" class="sl-line ${s.cls}" fill="none"/>`;
      const last = seg[seg.length - 1];
      const lastVal = pts.filter(p => p[s.key] !== null && p[s.key] !== undefined).slice(-1)[0][s.key];
      labels.push({ y: last[1], x: last[0], text: s.label + ' ' + Math.round(lastVal) + (yMax === 100 ? '%' : ''), cls: s.cls });
      g += `<circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="4" class="sl-dot ${s.cls}"/>`;
    }
    // end labels, pushed apart when they would overlap
    labels.sort((a, b) => a.y - b.y);
    for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 13) labels[i].y = labels[i - 1].y + 13;
    for (const l of labels) g += `<text x="${(l.x + 7).toFixed(1)}" y="${(l.y + 4).toFixed(1)}" class="sl-endl">${esc(l.text)}</text>`;
    return `<div class="sl-chart"><svg viewBox="0 0 ${W} ${H}" data-chart="${id}" role="img" aria-label="${esc(series.map(s => s.label).join(' and '))} over time">${g}
      <line class="sl-xh" x1="0" x2="0" y1="${T}" y2="${H - B}" style="display:none"/><rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent" class="sl-hit"/></svg>
      <div class="sl-tip" hidden></div>
      <div class="sl-legend">${series.map(s => `<span><i class="${s.cls}"></i>${esc(s.label)}</span>`).join('')}</div></div>`;
  }

  /* ---------- widgets ---------- */
  const W = {};
  W.ticker = (d) => {
    const items = [];
    for (const u of d.updates.filter(u => u.pinned || ['alert', 'safety', 'broadcast'].includes(u.kind)).slice(0, 6)) items.push({ t: (KIND[u.kind] || 'Update') + ': ' + u.title, tone: u.kind === 'alert' || u.kind === 'safety' ? 'bad' : 'info' });
    const m = d.metrics;
    items.push({ t: 'Progress ' + m.progress + '% (plan ' + m.planned + '%)', tone: m.variance >= -5 ? 'good' : 'warn' });
    if (m.days_left !== null) items.push({ t: m.days_left >= 0 ? m.days_left + ' days to target finish' : Math.abs(m.days_left) + ' days past target finish', tone: m.days_left >= 0 ? 'info' : 'bad' });
    if (m.overdue) items.push({ t: m.overdue + ' task' + (m.overdue > 1 ? 's' : '') + ' past due', tone: 'warn' });
    const next = d.milestones.find(x => x.status !== 'invoiced' && x.status !== 'done' && x.days_to !== null && x.days_to >= 0);
    if (next) items.push({ t: 'Next milestone: ' + next.name + ' in ' + next.days_to + ' d', tone: 'info' });
    for (const t of d.tasks.filter(t => t.status === 'in_progress').slice(0, 4)) items.push({ t: 'Ongoing: ' + t.title, tone: 'mute' });
    const row = items.map(i => `<span class="sl-tk ${i.tone}">${esc(i.t)}</span>`).join('');
    return `<div class="sl-ticker" aria-label="Status ticker"><b class="sl-live">LIVE</b><div class="sl-tkw"><div class="sl-tkr">${row}${row}</div></div></div>`;
  };
  W.progress = (d) => `<h3>Overall progress</h3>${ring(d.metrics.progress, 'Progress', 'plan ' + d.metrics.planned + '%')}
    <div class="sl-kv"><span>${d.metrics.counts.done}/${d.metrics.counts.total} tasks done</span><span>${d.metrics.elapsed_days}/${d.metrics.total_days} days</span></div>`;
  W.health = (d) => {
    const m = d.metrics, tone = m.health >= 75 ? 'good' : m.health >= 50 ? 'warn' : 'bad';
    return `<h3>Project health</h3><div class="sl-health"><div class="sl-score ${tone}">${m.health}<small>/100</small></div><div class="sl-hl ${tone}">${esc(m.health_label)}</div></div>
      <div class="sl-rows"><div><span>Schedule variance</span><b class="${m.variance >= 0 ? 'good' : m.variance >= -10 ? 'warn' : 'bad'}">${m.variance > 0 ? '+' : ''}${m.variance} pts</b></div>
      <div><span>Tasks past due</span><b class="${m.overdue ? 'warn' : ''}">${m.overdue}</b></div>
      <div><span>Blocked</span><b class="${m.counts.blocked ? 'bad' : ''}">${m.counts.blocked}</b></div>
      <div><span>${m.days_left !== null && m.days_left < 0 ? 'Days late' : 'Days left'}</span><b>${m.days_left === null ? '–' : Math.abs(m.days_left)}</b></div></div>`;
  };
  W.safety = (d) => `<h3>Site safety index</h3>${gauge(d.project.safety_score)}`;
  W.weather = (d) => `<h3>Site weather</h3><div class="sl-weather" data-lat="${d.project.latitude ?? ''}" data-lon="${d.project.longitude ?? ''}" data-loc="${esc(d.project.location || '')}"><div class="sl-none">Loading the weather…</div></div>`;
  W.scurve = (d) => `<h3>S-curve · planned vs actual</h3>${lines('scurve', d.series, [{ key: 'planned', label: 'Planned', cls: 'pl' }, { key: 'actual', label: 'Actual', cls: 'ac' }], 100)}`;
  W.burndown = (d) => {
    const pts = d.series.map(p => ({ d: p.d, ideal: 100 - p.planned, left: p.actual === null ? null : 100 - p.actual }));
    const m = d.metrics;
    return `<h3>Remaining work burn-down <small>${m.total_days} days · ${m.days_left === null ? '' : m.days_left >= 0 ? m.days_left + ' left' : Math.abs(m.days_left) + ' late'}</small></h3>${bars(pts)}`;
  };
  W.status_mix = (d) => {
    const c = d.metrics.counts, tot = c.total || 1;
    if (!c.total) return '<h3>Task status mix</h3><div class="sl-none">No tasks yet.</div>';
    const segs = ST_ORDER.filter(k => c[k]).map(k => `<i class="s-${k}" style="flex:${c[k]}" title="${ST[k]}: ${c[k]}"></i>`).join('');
    return `<h3>Task status mix</h3><div class="sl-stack" role="img" aria-label="${ST_ORDER.map(k => ST[k] + ' ' + (c[k] || 0)).join(', ')}">${segs}</div>
      <div class="sl-mix">${ST_ORDER.map(k => `<div><i class="s-${k}"></i><span>${ST[k]}</span><b>${c[k] || 0}</b><small>${Math.round((c[k] || 0) / tot * 100)}%</small></div>`).join('')}</div>`;
  };
  W.milestones = (d) => {
    const ms = d.milestones.slice(0, 6);
    return `<h3>Milestones</h3>${ms.length ? `<div class="sl-list">${ms.map(x => {
      const done = ['done', 'invoiced', 'achieved', 'paid'].includes(x.status);
      const late = !done && x.days_to !== null && x.days_to < 0;
      return `<div class="sl-li"><span class="sl-cd ${done ? 'good' : late ? 'bad' : x.days_to !== null && x.days_to <= 7 ? 'warn' : ''}">${done ? '✓' : x.days_to === null ? '–' : late ? Math.abs(x.days_to) + 'd late' : x.days_to + 'd'}</span>
        <div><b>${esc(x.name)}</b><small>${esc(fd(x.due_date))}${x.status ? ' · ' + esc(String(x.status).replace('_', ' ')) : ''}</small></div></div>`;
    }).join('')}</div>` : '<div class="sl-none">No milestones set.</div>'}`;
  };
  W.ongoing = (d) => {
    const t = d.tasks.filter(x => x.status === 'in_progress' || x.status === 'review').slice(0, 7);
    return `<h3>Ongoing works</h3>${t.length ? `<div class="sl-list">${t.map(x => `<div class="sl-li"><span class="sl-pulse"></span><div><b>${esc(x.title)}</b>
      <small>${esc(x.assignee || '')}${x.due_date ? ' · due ' + fd(x.due_date) : ''}${x.overdue ? ' · <span class="bad">late</span>' : ''}</small></div></div>`).join('')}</div>` : '<div class="sl-none">Nothing in progress right now.</div>'}`;
  };
  W.info = (d) => {
    const p = d.project;
    const row = (k, v) => v ? `<div><span>${k}</span><b>${esc(v)}</b></div>` : '';
    return `<h3>Project information</h3><div class="sl-rows">${row('Client', d.customer)}${row('Reference', p.number)}${row('Location', p.location)}
      ${row('Project manager', p.manager)}${row('Project engineer', p.project_engineer)}${row('Reporting to', p.reporting_to)}
      ${row('Client contact', [p.client_contact, p.client_phone].filter(Boolean).join(' · '))}${row('Start', fd(p.start_date))}${row('Target finish', fd(p.end_date))}</div>`;
  };
  W.feed = (d, o) => {
    const u = d.updates.slice(0, 8);
    return `<h3>Activity feed</h3>${u.length ? `<div class="sl-feed">${u.map(x => `<div class="sl-fi k-${esc(x.kind)}"><div><b>${esc(x.title)}</b>
      <small>${esc(KIND[x.kind] || 'Update')} · ${esc(ago(x.created_at))}${x.by ? ' · ' + esc(x.by) : ''}${o && o.staff && x.visible_to_client === false ? ' · internal' : ''}</small>
      ${x.body ? `<p>${esc(String(x.body).slice(0, 220))}</p>` : ''}${x.photo && o && o.photo ? `<img src="${esc(o.photo(x))}" alt="" loading="lazy">` : ''}</div></div>`).join('')}</div>` : '<div class="sl-none">No updates posted yet.</div>'}`;
  };
  W.gantt = (d) => {
    const t = d.tasks; if (!t.length) return '<h3>Timeline</h3><div class="sl-none">No tasks yet.</div>';
    const s = Date.parse(d.metrics.start), e = Date.parse(d.metrics.end) + 864e5, span = Math.max(864e5, e - s);
    const pos = (x) => Math.max(0, Math.min(100, (Date.parse(x) - s) / span * 100));
    const today = pos(d.today);
    const months = [];
    const m0 = new Date(s); m0.setUTCDate(1);
    for (let x = new Date(m0); x.getTime() < e; x.setUTCMonth(x.getUTCMonth() + 1)) if (x.getTime() >= s) months.push({ l: MON[x.getUTCMonth()] + ' ' + String(x.getUTCFullYear()).slice(2), p: pos(x.toISOString()) });
    return `<h3>Timeline</h3><div class="sl-gantt"><div class="sl-gh"><span></span><div class="sl-gscale">${months.map(m => `<i style="left:${m.p}%">${m.l}</i>`).join('')}</div></div>
      ${t.slice(0, 40).map((x, i) => {
        const a = pos(x.start_date), b = Math.max(a + .8, pos(new Date(Date.parse(x.due_date) + 864e5).toISOString()));
        return `<div class="sl-gr"><span title="${esc(x.title)}"><em>${esc(x.task_no || i + 1)}</em>${esc(x.title)}</span><div class="sl-gt">
          ${today > 0 && today < 100 ? `<b class="sl-gtoday" style="left:${today}%"></b>` : ''}
          <i class="s-${x.status}${x.overdue ? ' late' : ''}" style="left:${a}%;width:${b - a}%" title="${esc(x.title)} · ${fd(x.start_date)} → ${fd(x.due_date)} · ${ST[x.status] || x.status}${x.depends_on ? ' · after ' + esc(x.depends_on) : ''}"></i></div></div>`;
      }).join('')}
      <div class="sl-legend">${ST_ORDER.map(k => `<span><i class="s-${k}"></i>${ST[k]}</span>`).join('')}<span><i class="sl-tl"></i>Today</span></div></div>`;
  };
  W.kanban = (d) => `<h3>Task board</h3><div class="sl-kanban">${['todo', 'in_progress', 'review', 'done', 'blocked'].map(k => {
    const t = d.tasks.filter(x => x.status === k);
    if (k === 'blocked' && !t.length) return '';
    return `<div class="sl-col"><div class="sl-ch"><i class="s-${k}"></i>${ST[k]} <b>${t.length}</b></div>${t.slice(0, 12).map(x => `<div class="sl-card${x.overdue ? ' late' : ''}"><b>${esc(x.title)}</b><small>${esc(x.assignee || '')}${x.due_date ? ' · ' + fds(x.due_date) : ''}</small></div>`).join('')}${t.length > 12 ? `<small class="sl-more">+${t.length - 12} more</small>` : ''}</div>`;
  }).join('')}</div>`;
  W.tasks = (d) => `<h3>Task checklist</h3><div class="sl-checks">${d.tasks.slice(0, 18).map(x => `<div class="${x.status === 'done' ? 'done' : ''}${x.overdue ? ' late' : ''}"><i>${x.status === 'done' ? '✓' : ''}</i><span>${esc(x.title)}</span><small>${x.status === 'done' ? 'Done' : x.due_date ? fds(x.due_date) : ''}</small></div>`).join('') || '<div class="sl-none">No tasks yet.</div>'}</div>`;
  W.workorders = (d) => `<h3>Site visits <small>${d.wo_counts.open} open · ${d.wo_counts.done} closed</small></h3>${d.workorders.length ? `<div class="sl-list">${d.workorders.slice(0, 7).map(w => `<div class="sl-li"><span class="sl-cd ${['closed', 'invoiced', 'signed'].includes(w.status) ? 'good' : w.status === 'in_progress' ? 'warn' : ''}">${esc(WO[w.status] || w.status)}</span><div><b>${esc(w.number)}</b><small>${esc(String(w.work_type || '').replace(/_/g, ' '))}${w.date ? ' · ' + fd(w.date) : ''}</small></div></div>`).join('')}</div>` : '<div class="sl-none">No site visits yet.</div>'}`;
  W.finance = (d) => {
    const f = d.finance; if (!f) return '';
    const max = Math.max(f.contract_value, f.budget, f.costs, f.invoiced, 1);
    const bar = (k, v, cls) => `<div class="sl-fb"><span>${k}</span><div><i class="${cls}" style="width:${(v / max * 100).toFixed(1)}%"></i></div><b>SAR ${Math.round(v).toLocaleString('en-US')}</b></div>`;
    return `<h3>Budget & billing <small>staff only</small></h3>${bar('Contract value', f.contract_value, 'ac')}${bar('Budget', f.budget, 'pl')}${bar('Costs so far', f.costs, f.budget && f.costs > f.budget ? 'bad' : 'warn')}${bar('Invoiced', f.invoiced, 'good')}`;
  };

  /* weather: Open-Meteo (free, no key); the site's coordinates, else its location name */
  const WMO = { 0: 'Clear', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Fog', 51: 'Drizzle', 53: 'Drizzle', 55: 'Drizzle', 61: 'Rain', 63: 'Rain', 65: 'Heavy rain',
    71: 'Snow', 80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 95: 'Thunderstorm', 96: 'Thunderstorm', 99: 'Thunderstorm' };
  async function weather(el) {
    try {
      let lat = el.dataset.lat, lon = el.dataset.lon;
      if (!lat || !lon) {
        const q = String(el.dataset.loc || '').split(/[,·-]/)[0].trim();
        if (!q) { el.innerHTML = '<div class="sl-none">Add the site location or its coordinates to the project.</div>'; return; }
        const g = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?count=1&name=' + encodeURIComponent(q))).json();
        if (!g.results || !g.results.length) { el.innerHTML = '<div class="sl-none">Site location not found for weather. Add its coordinates.</div>'; return; }
        lat = g.results[0].latitude; lon = g.results[0].longitude;
      }
      const w = await (await fetch('https://api.open-meteo.com/v1/forecast?timezone=auto&latitude=' + lat + '&longitude=' + lon +
        '&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min&forecast_days=3')).json();
      const c = w.current;
      const hot = c.temperature_2m >= 40;
      el.innerHTML = `<div class="sl-wnow"><b>${Math.round(c.temperature_2m)}°</b><span>${esc(WMO[c.weather_code] || '')}</span></div>
        <div class="sl-rows"><div><span>Humidity</span><b>${c.relative_humidity_2m}%</b></div><div><span>Wind</span><b>${Math.round(c.wind_speed_10m)} km/h</b></div>
        ${w.daily ? w.daily.time.map((t, i) => `<div><span>${i === 0 ? 'Today' : fds(t)}</span><b>${Math.round(w.daily.temperature_2m_min[i])}° / ${Math.round(w.daily.temperature_2m_max[i])}°</b></div>`).join('') : ''}</div>
        ${hot ? '<div class="sl-warnline">Heat stress: plan breaks and water for the site team.</div>' : ''}`;
    } catch (e) { el.innerHTML = '<div class="sl-none">Weather is not reachable right now.</div>'; }
  }

  function bind(host, d) {
    host.querySelectorAll('.sl-weather').forEach(weather);
    host.querySelectorAll('svg[data-chart]').forEach(svg => {
      const which = svg.dataset.chart, wrap = svg.parentElement, tip = wrap.querySelector('.sl-tip'), xh = svg.querySelector('.sl-xh'), hit = svg.querySelector('.sl-hit');
      const pts = d.series, n = pts.length;
      hit.addEventListener('mousemove', (ev) => {
        const box = svg.getBoundingClientRect(), vb = svg.viewBox.baseVal;
        const x = (ev.clientX - box.left) / box.width * vb.width;
        const L = Number(hit.getAttribute('x')), Wd = Number(hit.getAttribute('width'));
        const i = Math.max(0, Math.min(n - 1, Math.round((x - L) / Wd * (n - 1))));
        const px = L + Wd * i / (n - 1);
        xh.setAttribute('x1', px); xh.setAttribute('x2', px); xh.style.display = '';
        const p = pts[i];
        const a = which === 'burn' ? { k1: 'Plan left', v1: 100 - p.planned, k2: 'Remaining', v2: p.actual === null ? null : 100 - p.actual } : { k1: 'Planned', v1: p.planned, k2: 'Actual', v2: p.actual };
        tip.innerHTML = `<b>${fd(p.d)}</b><div><i class="pl"></i>${a.k1} <b>${a.v1}%</b></div>${a.v2 === null ? '' : `<div><i class="ac"></i>${a.k2} <b>${a.v2}%</b></div>`}`;
        tip.hidden = false;
        const left = (px / vb.width) * box.width;
        tip.style.left = Math.min(box.width - 150, Math.max(0, left + 12)) + 'px';
      });
      hit.addEventListener('mouseleave', () => { tip.hidden = true; xh.style.display = 'none'; });
    });
  }

  /* the headline figures across the top of the dashboard */
  function kpis(d) {
    const m = d.metrics, c = m.counts;
    const k = (label, v, sub, tone, pct) => `<div class="sl-kpi ${tone || ''}"><span>${label}</span><b>${v}</b><small>${sub}</small>${pct === undefined ? '' : `<i><em style="width:${Math.max(0, Math.min(100, pct))}%"></em></i>`}</div>`;
    return `<div class="sl-kpis">
      ${k('Overall progress', m.progress + '%', 'plan ' + m.planned + '% · ' + (m.variance >= 0 ? '+' : '') + m.variance + ' pts', m.variance >= -5 ? 'good' : m.variance >= -15 ? 'warn' : 'bad', m.progress)}
      ${k('Deliverables', c.done + '/' + c.total, (c.in_progress + c.review) + ' in progress', 'info', c.total ? c.done / c.total * 100 : 0)}
      ${k(m.days_left !== null && m.days_left < 0 ? 'Days late' : 'Days left', m.days_left === null ? '–' : Math.abs(m.days_left), m.elapsed_days + ' of ' + m.total_days + ' days used', m.days_left !== null && m.days_left < 0 ? 'bad' : '', m.total_days ? m.elapsed_days / m.total_days * 100 : 0)}
      ${k('Past due', m.overdue, c.blocked ? c.blocked + ' blocked' : 'none blocked', m.overdue ? 'warn' : 'good')}
      ${k('Health', m.health, esc(m.health_label), m.health >= 75 ? 'good' : m.health >= 50 ? 'warn' : 'bad', m.health)}
    </div>`;
  }
  /* the views in the side navigation; each draws only from the same data */
  const VIEWS = {
    dashboard: { l: 'Dashboard', ic: '<path d="M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z"/>' },
    timeline: { l: 'Timeline', ic: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/>' },
    tasks: { l: 'Tasks', ic: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m8 12 3 3 5-6"/>' },
    kanban: { l: 'Kanban', ic: '<rect x="3" y="3" width="5" height="18" rx="1"/><rect x="10" y="3" width="5" height="12" rx="1"/><rect x="17" y="3" width="4" height="8" rx="1"/>' },
    details: { l: 'Project details', ic: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>' },
  };
  function body(d, o, view, list) {
    const sec = (w, span) => W[w] ? `<section class="sl-w sl-span${span || SIZE[w] || 4} w-${w}">${W[w](d, o)}</section>` : '';
    if (view === 'timeline') return `<div class="sl-grid">${sec('gantt', 12)}${sec('milestones', 6)}${sec('scurve', 6)}</div>`;
    if (view === 'tasks') return `<div class="sl-grid">${sec('status_mix', 12)}<section class="sl-w sl-span12">${taskTable(d)}</section></div>`;
    if (view === 'kanban') return `<div class="sl-grid">${sec('kanban', 12)}</div>`;
    if (view === 'details') return `<div class="sl-grid">${sec('info', 6)}${sec('milestones', 6)}${sec('workorders', 6)}${sec('feed', 6)}${d.finance ? sec('finance', 12) : ''}</div>`;
    return `${kpis(d)}<div class="sl-grid">${list.filter(w => w !== 'ticker').map(w => sec(w)).join('')}</div>`;
  }
  function taskTable(d) {
    if (!d.tasks.length) return '<h3>Work breakdown</h3><div class="sl-none">No tasks yet.</div>';
    return `<h3>Work breakdown <small>${d.tasks.length} items</small></h3><div class="sl-tbl"><table><thead><tr><th>#</th><th>Scope of work</th><th>Assignee</th><th>Start</th><th>Due</th><th>Status</th></tr></thead><tbody>
      ${d.tasks.map((x, i) => `<tr class="${x.overdue ? 'late' : ''}"><td>${esc(x.task_no || i + 1)}</td><td><b>${esc(x.title)}</b>${x.description ? `<small>${esc(String(x.description).slice(0, 160))}</small>` : ''}</td>
        <td>${esc(x.assignee || '')}</td><td>${esc(fds(x.start_date))}</td><td>${esc(fds(x.due_date))}${x.overdue ? ' <b class="bad">late</b>' : ''}</td>
        <td><span class="sl-pill"><i class="s-${x.status}"></i>${esc(ST[x.status] || x.status)}</span></td></tr>`).join('')}</tbody></table></div>`;
  }

  function render(host, d, o) {
    o = o || {};
    window.__slToday = d.today;
    const theme = o.theme || d.project.theme || 'emerald';
    const list = (o.widgets || d.widgets).filter(w => W[w] && (w !== 'finance' || d.finance));
    const view = o.kiosk ? 'dashboard' : (VIEWS[host.__slView] ? host.__slView : 'dashboard');
    const top = list.includes('ticker') ? `<div class="sl-w sl-tw">${W.ticker(d)}</div>` : '';
    const tone = d.metrics.health >= 75 ? 'good' : d.metrics.health >= 50 ? 'warn' : 'bad';
    const scroll = host.querySelector('.sl-main') ? host.querySelector('.sl-main').scrollTop : 0;
    host.className = 'sl sl-' + theme + (o.kiosk ? ' sl-kiosk' : '');
    host.innerHTML = `<div class="sl-shell">
      ${o.kiosk ? '' : `<nav class="sl-nav" aria-label="Dashboard views"><div class="sl-brand"><b>${esc(d.company || 'Project')}</b><small>Command center</small></div>
        ${Object.entries(VIEWS).map(([k, v]) => `<button type="button" data-slv="${k}" class="${k === view ? 'on' : ''}" aria-pressed="${k === view}"><svg viewBox="0 0 24 24" aria-hidden="true">${v.ic}</svg><span>${v.l}</span></button>`).join('')}</nav>`}
      <div class="sl-main">
      <header class="sl-head"><div class="sl-ttl"><small>Project command center${d.project.number ? ' · ' + esc(d.project.number) : ''}${d.customer ? ' · ' + esc(d.customer) : ''}</small>
        <h2>${esc(d.project.name)}</h2><span>${esc(d.project.location || '')}</span></div>
        <div class="sl-hr"><span class="sl-state ${tone}">${esc(d.metrics.health_label)}</span>
        <div class="sl-clock" data-clock><b>--</b></div></div></header>
      ${view === 'dashboard' ? top : ''}
      ${body(d, o, view, list)}
      <footer class="sl-foot"><span>Updated ${new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit' })} KSA</span><span>${esc(d.company || '')}${d.company ? ' · ' : ''}SOP · a Fabulouzz product</span></footer>
      </div></div>`;
    host.querySelectorAll('[data-slv]').forEach(b => b.onclick = () => { host.__slView = b.dataset.slv; render(host, d, o); });
    if (scroll) host.querySelector('.sl-main').scrollTop = scroll;
    bind(host, d);
    clock(host);
  }
  /* "14 DEC 2026 · 21:06 KSA (UTC+3)" */
  function clock(host) {
    const el = host.querySelector('[data-clock] b'); if (!el) return;
    const tick = () => {
      if (!document.body.contains(el)) return clearInterval(t);
      const n = new Date();
      const dt = n.toLocaleDateString('en-GB', { timeZone: 'Asia/Riyadh', day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
      el.textContent = dt + ' · ' + n.toLocaleTimeString('en-GB', { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit' }) + ' KSA (UTC+3)';
    };
    const t = setInterval(tick, 15000); tick();
  }

  window.SL = { render, THEMES, WIDGETS, esc, fd };
})();
