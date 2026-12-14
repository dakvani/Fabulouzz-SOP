'use strict';
/* Operations screens: maintenance work order flow and tracker, the IT / service help desk with its
   conversation and notification bell, customer portal access, and project dashboards (SightLine).
   Uses app.js and modules.js helpers. */

/* ---------------- work orders: where this one is, and what to do next ---------------- */
const WO_STEPS = [
  ['scheduled', 'Open', 'calendar'], ['in_progress', 'On site', 'wrench'], ['completed', 'Work done', 'check'],
  ['signed', 'Customer signed', 'pen'], ['closed', 'Closed', 'lock'],
];
function woFlowPanel(host, row, id) {
  if (!id) {
    host.innerHTML = `<div class="banner info">${icon('info')} Fill in only what you know now: the customer (or the lead, for a new prospect's site visit), where the request came from, the site and what was asked.
      Everything else can be written on the printed sheet on site, or entered here after the visit.</div>`;
    return;
  }
  const s = row.status;
  if (s === 'cancelled') { host.innerHTML = `<div class="banner">${icon('x')} This work order was cancelled. Use <b>Reopen</b> to bring it back.</div>`; return; }
  const order = WO_STEPS.map(x => x[0]);
  const at = s === 'on_hold' ? 1 : s === 'invoiced' ? 4 : Math.max(0, order.indexOf(s));
  const signed = !!row.customer_signature || row.signed_on_paper === '1';
  const printed = !!row.printed_at || Number(row.print_count) > 0;
  const paper = row.report_mode === 'print_first';
  let next = '';
  if (s === 'scheduled') next = paper
    ? `<b>Paper first:</b> ${printed ? 'the sheet is printed.' : '<b>print the sheet</b> and take it to the site.'} On site the team fills it in and the customer signs and stamps it.
       Back at the office, enter what was written (work performed, materials, times), tick <b>Customer signed the printed sheet</b>, attach a photo of it, then <b>Close</b>.`
    : `<b>System first:</b> go to the site, do the work, then enter everything here (or on a tablet on site), press <b>Work done</b>, print the report and let the customer sign it — on paper or in the signature box — then <b>Close</b>.`;
  else if (s === 'in_progress') next = 'On site now. When the work is finished, fill in the work performed and press <b>Work done</b>.';
  else if (s === 'on_hold') next = 'On hold. <b>Start visit</b> again when you can continue.';
  else if (s === 'completed') next = 'Work done. Get the customer\'s signature: in the box below, or on the printed report (then tick <b>Customer signed the printed sheet</b>).';
  else if (s === 'signed') next = 'Signed by the customer. Check the details and press <b>Close work order</b>' + (row.customer_id ? ', then invoice it if it is chargeable.' : '.');
  else if (s === 'closed') next = 'Closed' + (row.closed_by ? ' by ' + esc(row.closed_by) : '') + (row.closed_at ? ' on ' + esc(fmtDT(row.closed_at)) : '') + '.' + (row.customer_id && !row.invoice_number ? ' Invoice it if it is chargeable.' : '');
  else if (s === 'invoiced') next = 'Invoiced as ' + esc(row.invoice_number || '') + '.';
  const stamps = [row.printed_at ? 'Printed ' + fmtDT(row.printed_at) + (Number(row.print_count) > 1 ? ' (' + row.print_count + '×)' : '') : '',
    row.started_at ? 'Started ' + fmtDT(row.started_at) : '', row.completed_at ? 'Work done ' + fmtDT(row.completed_at) : '',
    row.signed_at ? (row.signed_on_paper === '1' && !row.customer_signature ? 'Signed on paper ' : 'Signed ') + fmtDT(row.signed_at) : ''].filter(Boolean);
  host.innerHTML = `<section class="card wo-flow"><div class="steps">${WO_STEPS.map((x, i) => `<div class="step ${i < at || (i === at && ['closed', 'invoiced'].includes(s)) ? 'done' : i === at ? 'now' : ''}">
      <span>${icon(i < at ? 'check' : x[2])}</span><b>${esc(x[1])}</b></div>`).join('<i></i>')}</div>
    <p class="sub" style="margin:10px 0 0">${s === 'on_hold' ? '<span class="st tone-warn">On hold</span> ' : ''}${next}</p>
    ${stamps.length ? `<div class="hint" style="margin-top:6px">${stamps.map(esc).join(' · ')}</div>` : ''}
    ${!signed && ['completed', 'signed', 'closed'].includes(s) ? '' : ''}</section>`;
}

/* ---------------- work order tracker ---------------- */
async function viewWoTracker(m) {
  const d = await api('r/wo-tracker');
  const k = d.kpi;
  const woE = ENT('work_orders');
  const F = (n) => woE.fields.find(f => f.name === n);
  const stat = (v, label, ic, filter, cls, small) => `<button class="stat ${cls || ''}" data-f="${filter}"><span class="si">${icon(ic)}</span><b>${v}</b><span>${esc(label)}</span>${small ? `<small>${small}</small>` : ''}</button>`;
  const flt = S.woFilter = S.woFilter || 'open';
  const STAGE = { awaiting_entry: ['Printed · enter the sheet', 'tone-warn'], awaiting_signature: ['Waiting for signature', 'tone-warn'], ready_to_close: ['Signed · ready to close', 'tone-good'] };
  const bars = (rows, f) => {
    const max = Math.max(1, ...rows.map(r => r.count));
    return rows.length ? rows.map(r => `<div class="hbar"><span>${esc(f ? optLabel(f, r.key) : r.key)}</span><div class="prog"><i style="width:${r.count / max * 100}%"></i></div><b>${r.count}</b></div>`).join('') : '<div class="empty" style="padding:12px">Nothing open.</div>';
  };
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('activity')}Work order tracker</h1><p class="sub">Every open maintenance work order and where it is waiting, with how fast orders get closed.</p></div>
    <div class="row"><button class="btn alt" id="blank" data-icon="print">Blank sheet</button>${can('write') ? `<button class="btn gold" id="nwo" data-icon="plus">New work order</button>` : ''}</div></div>
    <div class="stats" style="margin-bottom:14px">
      ${stat(k.open, 'Open work orders', 'wrench', 'open')}
      ${stat(k.overdue, 'Overdue', 'alert', 'overdue', k.overdue ? 'bad' : '')}
      ${stat(k.today, 'Scheduled today', 'calendar', 'today', 'info')}
      ${stat(k.on_site, 'On site now', 'pin', 'in_progress')}
      ${stat(k.awaiting_entry, 'Printed, not entered', 'file', 'awaiting_entry', k.awaiting_entry ? 'warn' : '', 'sheet out on site')}
      ${stat(k.awaiting_signature, 'Waiting for signature', 'pen', 'awaiting_signature', k.awaiting_signature ? 'warn' : '')}
      ${stat(k.ready_to_close, 'Signed, ready to close', 'lock', 'ready_to_close')}
      ${stat(k.closed_month, 'Closed this month', 'check', 'closed', '', k.avg_days_to_close !== null ? 'avg ' + k.avg_days_to_close + ' days to close' : '')}
      ${k.to_invoice ? stat(k.to_invoice, 'Closed, not invoiced', 'receipt', 'to_invoice', 'warn') : ''}
    </div>
    <div class="dgrid">
      <section class="card c8"><div class="ch"><h2>${icon('list')}<span id="lt"></span></h2>
        <div class="right seg" id="segs">${[['open', 'All open'], ['overdue', 'Overdue'], ['today', 'Today'], ['awaiting_entry', 'Enter sheet'], ['awaiting_signature', 'Signature'], ['ready_to_close', 'To close'], ['closed', 'Recently closed']]
          .map(([v, l]) => `<button data-f="${v}" class="${flt === v ? 'on' : ''}">${l}</button>`).join('')}</div></div><div id="wol"></div></section>
      <section class="card c4"><div class="ch"><h2>${icon('target')}Open by source</h2></div>${bars(d.by_source, F('source'))}
        <h2 style="margin-top:16px">${icon('wrench')}Open by type</h2>${bars(d.by_type, F('work_type'))}
        <h2 style="margin-top:16px">${icon('users')}Team load</h2>${d.technicians.length ? `<table class="list"><thead><tr><th>Person</th><th class="num">Open</th><th class="num">Closed 30 d</th></tr></thead><tbody>
          ${d.technicians.map(t => `<tr><td>${esc(t.name)}</td><td class="num">${t.open}</td><td class="num">${t.closed_30}</td></tr>`).join('')}</tbody></table>` : '<div class="empty" style="padding:12px">No team assigned yet.</div>'}</section>
    </div>`;
  const draw = () => {
    const f = S.woFilter;
    let rows = d.open, title = 'All open work orders';
    if (f === 'overdue') { rows = d.open.filter(r => r.overdue); title = 'Overdue'; }
    if (f === 'today') { rows = d.open.filter(r => r.scheduled_date === d.today); title = 'Scheduled today'; }
    if (f === 'in_progress') { rows = d.open.filter(r => r.status === 'in_progress'); title = 'On site now'; }
    if (['awaiting_entry', 'awaiting_signature', 'ready_to_close'].includes(f)) { rows = d.open.filter(r => r.stage === f); title = STAGE[f][0]; }
    if (f === 'closed') { rows = d.recent_closed; title = 'Recently closed'; }
    if (f === 'to_invoice') { rows = d.recent_closed.filter(r => r.status === 'closed' && !r.invoice_number); title = 'Closed, not invoiced'; }
    $('#lt').textContent = title + ' (' + rows.length + ')';
    $$('#segs button').forEach(b => b.classList.toggle('on', b.dataset.f === f));
    $('#wol').innerHTML = rows.length ? `<div class="tw"><table class="list"><thead><tr><th>No.</th><th>Customer / prospect</th><th>Type</th><th>Source</th><th>Status</th><th>Scheduled</th><th>Team</th><th class="num">Age</th></tr></thead><tbody>
      ${rows.map(r => `<tr class="click" data-id="${esc(r.id)}"><td><b>${esc(r.number)}</b>${r.overdue ? ' <span class="st tone-bad">late</span>' : ''}</td><td>${esc(r.party)}</td>
        <td class="sm">${esc(optLabel(F('work_type'), r.work_type))}</td><td class="sm">${esc(optLabel(F('source'), r.source))}</td>
        <td>${STAGE[r.stage] ? `<span class="st ${STAGE[r.stage][1]}">${esc(STAGE[r.stage][0])}</span>` : badge(F('status'), r.status)}${r.printed && r.status === 'scheduled' ? ' ' + icon('print') : ''}</td>
        <td class="sm">${esc(fmtDate(r.scheduled_date))}${r.due_date ? `<div class="${r.due_date < d.today && r.open ? 'neg' : ''}">due ${esc(fmtDate(r.due_date))}</div>` : ''}</td>
        <td class="sm">${esc(r.team)}</td><td class="num">${r.age_days} d</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">${icon('check')}Nothing here.</div>`;
    $$('#wol tr[data-id]').forEach(tr => tr.onclick = () => go('rec:work_orders:' + tr.dataset.id));
  };
  $$('[data-f]', m).forEach(b => b.onclick = () => { S.woFilter = b.dataset.f; draw(); });
  $('#blank').onclick = printNumberedSheet;
  if ($('#nwo')) $('#nwo').onclick = () => go('enew:work_orders|__back=svc%3Atracker');
  draw();
}

async function viewBlankSheet(m) {
  const w = can('write');
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('print')}Blank work order sheet</h1>
    <p class="sub">For a visit that has no work order yet (a walk-in request, an emergency call-out).
    ${w ? `<b>Print numbered sheet</b> reserves the next work order number and prints it with today's date and the time of issue; the team fills
    in the rest on site. Back at the office, open that number from the tracker (<i>Walk-in</i> orders waiting for entry), enter the customer and the sheet,
    tick <b>Customer signed the printed sheet</b>, and attach a photo of it.` : 'The team fills in every box on site.'}</p></div></div>
    <div class="row">${w ? `<button class="btn gold" id="pn" data-icon="print">Print numbered sheet</button>` : ''}
      <button class="btn ${w ? 'alt' : 'gold'}" id="pb" data-icon="print">Print without a number</button>
      ${w ? `<button class="btn alt" id="nw" data-icon="plus">Enter a sheet that has no number</button>` : ''}</div>
    ${w ? `<p class="sub" style="margin-top:10px">Use the unnumbered sheet only when SOP can't be reached, for example with no internet; it gets its number when you enter it.</p>` : ''}`;
  if ($('#pn')) $('#pn').onclick = printNumberedSheet;
  $('#pb').onclick = () => window.open('/print/work_orders/blank?print=1', '_blank');
  if ($('#nw')) $('#nw').onclick = () => go('enew:work_orders|status=completed&report_mode=print_first&signed_on_paper=1&__back=svc%3Atracker');
}

// reserves the next work order number and opens its sheet (the tab is opened first so the browser doesn't block it)
async function printNumberedSheet() {
  if (!can('write')) return window.open('/print/work_orders/blank?print=1', '_blank');
  const tab = window.open('about:blank', '_blank');
  try {
    const r = await post('r/wo-sheet', {});
    if (tab) tab.location = '/print/work_orders/' + r.id + '?print=1'; else window.open('/print/work_orders/' + r.id + '?print=1', '_blank');
    toast('Work order ' + r.number + ' reserved for this sheet');
  } catch (e) { if (tab) tab.close(); toast(e.message || 'Could not reserve a number', true); }
}

/* ---------------- help desk ---------------- */
async function viewHelpdesk(m) {
  const d = await api('r/helpdesk');
  const me = S.boot.user.name || S.boot.user.email;
  const tE = ENT('service_tickets'), F = (n) => tE.fields.find(f => f.name === n);
  const c = d.counts;
  const q = S.hdQ = S.hdQ || (c.unassigned ? 'unassigned' : 'mine');
  const queues = [['unassigned', 'Unassigned', c.unassigned, 'userplus'], ['mine', 'Assigned to me', c.mine, 'user'], ['awaiting_staff', 'Waiting for us', c.awaiting_staff, 'bell'],
    ['waiting_customer', 'Waiting on customer', c.waiting_customer, 'clock'], ['breached', 'Service level missed', c.breached, 'alert'], ['open', 'All open', c.open, 'ticket'],
    ['it', 'IT help desk', c.it, 'cpu'], ['field', 'Field service', c.field, 'wrench'], ['sales', 'Sales requests', c.sales, 'target'], ['portal', 'From the portal', c.portal, 'globe'],
    ['resolved', 'Resolved this week', c.resolved_week, 'check']];
  const pick = (r) => ({ unassigned: r.live && !r.assigned_to, mine: r.live && r.assigned_to === me, awaiting_staff: r.live && (r.awaiting_staff || r.status === 'open'),
    waiting_customer: r.status === 'waiting_customer', breached: r.live && r.sla === 'breached', open: r.live, it: r.live && r.queue === 'it_helpdesk',
    field: r.live && r.queue === 'field_service', sales: r.live && r.queue === 'sales', portal: r.live && r.channel === 'portal', resolved: !r.live })[S.hdQ];
  const due = (r) => {
    if (!r.live) return r.resolved_at ? 'Resolved ' + fmtDT(r.resolved_at) : '';
    const t = !r.first_response_at ? r.sla_respond_by : r.sla_resolve_by;
    if (!t) return '';
    const h = (Date.parse(t) - Date.now()) / 36e5;
    const what = !r.first_response_at ? 'reply' : 'fix';
    return h < 0 ? `<span class="neg">${what} overdue ${Math.abs(h) < 48 ? Math.round(-h) + ' h' : Math.round(-h / 24) + ' d'}</span>` : `${what} in ${h < 48 ? Math.round(h) + ' h' : Math.round(h / 24) + ' d'}`;
  };
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('ticket')}Help desk</h1><p class="sub">IT help desk, field service and customer requests in one inbox. Tickets from the customer portal land here and ring the bell.</p></div>
    <div class="row">${can('write') ? `<button class="btn gold" id="ntk" data-icon="plus">New ticket</button>` : ''}</div></div>
    <div class="hd"><nav class="hdq glass">${queues.map(([k, l, n, ic]) => `<button data-q="${k}" class="${q === k ? 'on' : ''} ${k === 'breached' && n ? 'bad' : ''}">${icon(ic)}<span>${l}</span><b>${n}</b></button>`).join('')}</nav>
    <div id="hdl"></div></div>`;
  const draw = () => {
    const rows = d.rows.filter(pick);
    $$('.hdq button').forEach(b => b.classList.toggle('on', b.dataset.q === S.hdQ));
    $('#hdl').innerHTML = rows.length ? `<div class="tw"><table class="list hdt"><thead><tr><th>Ticket</th><th>Customer</th><th>Queue</th><th>Priority</th><th>Status</th><th>Assigned</th><th>Service level</th></tr></thead><tbody>
      ${rows.map(r => `<tr class="click ${r.awaiting_staff && r.live ? 'unread' : ''}" data-id="${esc(r.id)}"><td><b>${esc(r.number)}</b> ${r.channel === 'portal' ? '<span class="pill">portal</span>' : ''}<div>${esc(r.subject)}</div></td>
        <td class="sm">${esc(r.customer)}</td><td class="sm">${esc(optLabel(F('queue'), r.queue))}<div>${esc(optLabel(F('category'), r.category))}</div></td>
        <td>${r.priority === 'urgent' || r.priority === 'high' ? `<span class="st ${r.priority === 'urgent' ? 'tone-bad' : 'tone-warn'}">${esc(r.priority)}</span>` : esc(r.priority)}</td>
        <td>${badge(F('status'), r.status)}</td><td class="sm">${esc(r.assigned_to || '—')}</td><td class="sm">${due(r)}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">${icon('check')}Nothing in this queue.</div>`;
    $$('#hdl tr[data-id]').forEach(tr => tr.onclick = () => go('rec:service_tickets:' + tr.dataset.id));
  };
  $$('.hdq button').forEach(b => b.onclick = () => { S.hdQ = b.dataset.q; draw(); });
  if ($('#ntk')) $('#ntk').onclick = () => go('enew:service_tickets|queue=it_helpdesk&__back=svc%3Ahelpdesk');
  draw();
}

/* the conversation on a ticket: replies the customer sees (in the portal) and internal notes */
function ticketConversation(host, row, msgs) {
  const sla = [];
  if (row.sla_respond_by && !row.first_response_at) sla.push((Date.parse(row.sla_respond_by) < Date.now() ? '<span class="neg">First reply overdue</span>' : 'First reply due ' + esc(fmtDT(row.sla_respond_by))));
  if (row.sla_resolve_by && !['resolved', 'closed'].includes(row.status)) sla.push((Date.parse(row.sla_resolve_by) < Date.now() ? '<span class="neg">Resolution overdue</span>' : 'Resolve by ' + esc(fmtDT(row.sla_resolve_by))));
  const cw = can('write');
  host.innerHTML = `<section class="card conv"><div class="ch"><h2>${icon('mail')}Conversation</h2><span class="right hint">${sla.join(' · ')}</span></div>
    ${row.portal_user_id || row.channel === 'portal' ? `<div class="banner info" style="margin-bottom:10px">${icon('globe')} Raised in the customer portal: replies (not internal notes) appear there for the customer.</div>` : ''}
    <div class="msgs">${msgs.length ? msgs.map(x => `<div class="msg ${x.author_kind}${x.internal === '1' ? ' internal' : ''}"><div class="mh"><b>${esc(x.author || '')}</b>
      <span>${x.internal === '1' ? 'internal note · ' : x.author_kind === 'customer' ? 'customer · ' : ''}${esc(fmtDT(x.created_at))}</span></div>
      <div class="mb">${esc(x.body).replace(/\n/g, '<br>')}</div>${x.attachment ? `<img src="/files/img/ticket_messages/${esc(x.id)}/attachment" alt="" loading="lazy">` : ''}</div>`).join('')
      : `<div class="empty" style="padding:14px">No messages yet.${row.description ? '' : ''}</div>`}</div>
    ${cw && row.status !== 'closed' ? `<div class="reply"><textarea id="rmsg" rows="3" placeholder="Write a reply…"></textarea>
      <div class="row"><label class="chk"><input type="checkbox" id="rint"> Internal note (the customer does not see it)</label>
      <label class="chk"><input type="checkbox" id="rwait"> Waiting on the customer after this</label>
      <button class="btn alt sm" id="rpic" data-icon="image">Picture</button><span id="rpicn" class="hint"></span>
      <button class="btn gold right" id="rsend" data-icon="send">Send</button></div></div>` : ''}</section>`;
  let pic = '';
  if ($('#rpic', host)) $('#rpic', host).onclick = () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
    inp.onchange = async () => { try { pic = await photoToDataURL(inp.files[0]); $('#rpicn', host).textContent = 'picture added'; } catch (e) { toast(e.message, true); } };
    inp.click();
  };
  if ($('#rsend', host)) $('#rsend', host).onclick = async () => {
    const body = $('#rmsg', host).value.trim();
    if (!body) return toast('Write a message first', true);
    try {
      await post('e/ticket_messages', { ticket_id: row.id, body, internal: $('#rint', host).checked, attachment: pic || '' });
      if ($('#rwait', host).checked && !$('#rint', host).checked) await post('e/service_tickets', { id: row.id, status: 'waiting_customer' });
      toast($('#rint', host).checked ? 'Note added' : 'Reply sent');
      go(S.view, { nohash: true });
    } catch (e) { toast(e.message, true); }
  };
}

/* ---------------- notification bell ---------------- */
let BELL = { unread: -1, items: [], timer: null, seen: new Set() };
function initBell() {
  if ($('#bell') || !S.boot || !S.boot.company) return;
  const b = document.createElement('div');
  b.className = 'bellw';
  b.innerHTML = `<button class="iconbtn bell" id="bell" title="Notifications" aria-label="Notifications">${icon('bell')}<b id="bellc" hidden></b></button><div class="bellp glass" id="bellp" hidden></div>`;
  $('.topin').appendChild(b);
  $('#bell').onclick = (e) => { e.stopPropagation(); const p = $('#bellp'); p.hidden = !p.hidden; if (!p.hidden) drawBell(); };
  document.addEventListener('click', (e) => { if (!e.target.closest('.bellw')) { const p = $('#bellp'); if (p) p.hidden = true; } });
  pollBell(true);
  BELL.timer = setInterval(() => pollBell(false), 30000);
}
async function pollBell(first) {
  if (!S.boot || !S.boot.company || document.hidden && !first) return;
  let r; try { r = await api('notify'); } catch (e) { return; }
  const fresh = r.items.filter(n => !n.read && !BELL.seen.has(n.id));
  r.items.forEach(n => BELL.seen.add(n.id));
  BELL.items = r.items; BELL.unread = r.unread;
  const c = $('#bellc'); if (!c) return;
  c.hidden = !r.unread; c.textContent = r.unread > 99 ? '99+' : r.unread;
  if (!first && fresh.length) {
    const n = fresh[0];
    toast('New: ' + n.title);
    chime();
    try { if ('Notification' in window && Notification.permission === 'granted') new Notification(n.title, { body: n.body || '', icon: '/brand/sop-mark.svg?v=2', tag: n.id }); } catch (e) {}
  }
  if (!$('#bellp').hidden) drawBell();
}
function chime() {
  try {
    const a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(), g = a.createGain();
    o.connect(g); g.connect(a.destination); o.type = 'sine'; o.frequency.setValueAtTime(880, a.currentTime); o.frequency.setValueAtTime(1320, a.currentTime + .12);
    g.gain.setValueAtTime(.0001, a.currentTime); g.gain.exponentialRampToValueAtTime(.18, a.currentTime + .02); g.gain.exponentialRampToValueAtTime(.0001, a.currentTime + .45);
    o.start(); o.stop(a.currentTime + .5);
  } catch (e) {}
}
function drawBell() {
  const p = $('#bellp');
  const perm = 'Notification' in window ? Notification.permission : 'denied';
  p.innerHTML = `<div class="bh"><b>Notifications</b>${BELL.unread ? '<button class="lnk" id="ball">Mark all read</button>' : ''}</div>
    ${perm === 'default' ? '<button class="lnk" id="bperm" style="margin:0 12px 8px">Also show them on this computer\'s desktop</button>' : ''}
    <div class="bl">${BELL.items.length ? BELL.items.map(n => `<button class="bi ${n.read ? '' : 'unread'}" data-id="${esc(n.id)}" data-e="${esc(n.entity || '')}" data-r="${esc(n.rid || '')}">
      <span class="bk">${icon({ ticket: 'ticket', message: 'mail', request: 'target', work_order: 'wrench', portal: 'globe' }[n.kind] || 'info')}</span>
      <span><b>${esc(n.title)}</b>${n.body ? `<small>${esc(n.body)}</small>` : ''}<em>${esc(fmtDT(n.at))}</em></span></button>`).join('') : '<div class="empty" style="padding:18px;border:0">Nothing new.</div>'}</div>`;
  if ($('#ball')) $('#ball').onclick = async () => { await post('notify', {}); pollBell(true); };
  if ($('#bperm')) $('#bperm').onclick = async () => { try { await Notification.requestPermission(); } catch (e) {} drawBell(); };
  $$('.bi', p).forEach(b => b.onclick = async () => {
    p.hidden = true;
    try { await post('notify', { id: b.dataset.id }); } catch (e) {}
    pollBell(true);
    if (b.dataset.e === 'docs' && b.dataset.r) go('edit:' + b.dataset.r);   // a quotation the customer answered in the portal
    else if (b.dataset.e && b.dataset.r) go('rec:' + b.dataset.e + ':' + b.dataset.r);
  });
}
(function waitBoot() { if (typeof S !== 'undefined' && S.boot && S.boot.company && document.querySelector('.topin')) initBell(); else setTimeout(waitBoot, 400); })();

/* ---------------- customer portal access ---------------- */
function showPortalSecret(s) {
  dialog(`<h2>${esc(s.title)}</h2>
    <p class="sub">Send these to <b>${esc(s.who)}</b>. The password is shown only now; they choose their own at first sign-in.</p>
    <label>Portal address</label><div class="copybox"><input readonly value="${esc(s.url)}"><button class="btn alt sm" data-copy="${esc(s.url)}" data-icon="copy">Copy</button></div>
    <label style="margin-top:10px">Temporary password</label><div class="secret">${esc(s.password)}</div>
    <div class="acts"><button class="btn alt" id="cpyall" data-icon="copy">Copy both</button><button class="btn gold" data-close>Done</button></div>`,
  (d) => {
    const cp = async (t) => { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch (e) { toast('Select the text and copy it', true); } };
    $$('[data-copy]', d).forEach(b => b.onclick = () => cp(b.dataset.copy));
    $('#cpyall', d).onclick = () => cp('Customer portal: ' + s.url + '\nTemporary password: ' + s.password);
  });
}
function portalUserHint(host, row, id) {
  host.innerHTML = `<div class="banner info">${icon('globe')} ${id
    ? `${row.invited_at ? 'Access was last sent ' + esc(fmtDT(row.invited_at)) + '.' : 'No access sent yet.'} ${row.last_login_at ? 'Last signed in ' + esc(fmtDT(row.last_login_at)) + '.' : ''}
       Use <b>Send access (new password)</b> to give this person a portal address and a one-time password. Untick <b>Active</b> to stop their access at once.`
    : 'Add the person on the customer\'s side who may use the portal, choose what they can see, save, then press <b>Send access</b>.'}</div>`;
}
function portalCard(host, c, users) {
  if (!host) return;
  const url = location.origin + '/portal/' + S.boot.company.slug + '/';
  const cw = entityCan('portal_users', 'write');
  host.innerHTML = `<div class="ch"><h2>${icon('globe')}Customer portal</h2>${cw ? `<button class="btn alt sm right" id="padd" data-icon="userplus">Give portal access</button>` : ''}</div>
    <p class="hint" style="margin-top:0">The customer's own page: their tickets and IT help desk, site visits, projects with live progress, documents and payments. Address: <a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a></p>
    ${users.length ? `<div class="tw"><table class="list"><thead><tr><th>Name</th><th>Email</th><th>Can see</th><th>Last sign-in</th><th>Status</th></tr></thead><tbody>
      ${users.map(u => `<tr class="click" data-pu="${esc(u.id)}"><td><b>${esc(u.name)}</b><div class="sm">${esc(u.designation || '')}</div></td><td class="sm">${esc(u.email)}</td>
        <td class="sm">${[['can_tickets', 'Tickets'], ['can_projects', 'Projects & visits'], ['can_documents', 'Documents'], ['can_finance', 'Payments']].filter(([k]) => u[k] === '1').map(([, l]) => l).join(', ')}</td>
        <td class="sm">${esc(u.last_login_at ? fmtDT(u.last_login_at) : u.invited_at ? 'Invited, not yet' : 'Not invited')}</td>
        <td>${u.active === '1' ? '<span class="st tone-good">active</span>' : '<span class="st tone-mute">off</span>'}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="empty" style="padding:14px">Nobody from this customer has portal access yet.</div>'}`;
  $$('tr[data-pu]', host).forEach(tr => tr.onclick = () => go('rec:portal_users:' + tr.dataset.pu));
  if ($('#padd', host)) $('#padd', host).onclick = () => go('enew:portal_users|customer_id=' + encodeURIComponent(c.id) + '&name=' + encodeURIComponent(c.contact || '') +
    '&email=' + encodeURIComponent(c.email || '') + '&phone=' + encodeURIComponent(c.phone || '') + '&__back=' + encodeURIComponent('crm360:' + c.id));
}

/* ---------------- project dashboards (SightLine) ---------------- */
async function viewProjectDashboards(m) {
  const rows = await api('r/project-list');
  const tone = (h, s) => s === 'completed' ? 'good' : h >= 75 ? 'good' : h >= 50 ? 'warn' : 'bad';
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('dashboard')}Project dashboards</h1>
    <p class="sub">The live command center of every running project: progress against plan, health, schedule, milestones and site activity.
    Open one to present it, switch it to the wall display for the client's monitor, or print the status report.</p></div>
    <div class="row">${rows.length > 1 ? `<button class="btn alt" id="rot" data-icon="maximize">Rotate on wall (all active)</button>` : ''}</div></div>
    ${rows.length ? `<div class="pjsum">
      <div class="glass"><span>Projects</span><b>${rows.length}</b><small>${rows.filter(r => r.status === 'active').length} active</small></div>
      <div class="glass"><span>Average progress</span><b>${Math.round(rows.reduce((s, r) => s + r.progress, 0) / rows.length)}%</b><small>plan ${Math.round(rows.reduce((s, r) => s + r.planned, 0) / rows.length)}%</small></div>
      <div class="glass"><span>On track</span><b class="k-good">${rows.filter(r => tone(r.health, r.status) === 'good').length}</b><small>health 75+</small></div>
      <div class="glass"><span>At risk / critical</span><b class="k-bad">${rows.filter(r => tone(r.health, r.status) !== 'good').length}</b><small>${rows.filter(r => r.days_left !== null && r.days_left < 0).length} past target finish</small></div>
      <div class="glass"><span>Tasks past due</span><b class="${rows.some(r => r.overdue) ? 'k-warn' : ''}">${rows.reduce((s, r) => s + (r.overdue || 0), 0)}</b><small>across all projects</small></div></div>
    <div class="pjbar"><input type="search" id="pjq" placeholder="Search project, number, customer or site" aria-label="Search projects">
      <div class="seg" role="group" aria-label="Filter">${[['all', 'All'], ['active', 'Active'], ['risk', 'At risk'], ['late', 'Late'], ['completed', 'Completed']].map(([k, l], i) => `<button type="button" data-f="${k}" class="${i ? '' : 'on'}">${l}</button>`).join('')}</div>
      <select id="pjs" aria-label="Sort"><option value="">Newest first</option><option value="health">Lowest health first</option><option value="progress">Most progress first</option><option value="end">Target finish soonest</option></select></div>` : ''}
    ${rows.length ? `<div class="pjgrid" id="pjg">${rows.map(p => `<button class="pjc glass" data-id="${esc(p.id)}" data-st="${esc(p.status)}" data-h="${p.health}" data-pr="${p.progress}" data-end="${esc(p.end_date || '9999')}" data-late="${p.days_left !== null && p.days_left < 0 ? 1 : 0}" data-q="${esc([p.name, p.number, p.customer, p.location].join(' ').toLowerCase())}">
      <div class="pjt"><div><small>${esc(p.number)} · ${esc(p.customer)}</small><b>${esc(p.name)}</b><span>${esc(p.location || '')}</span></div>
        <svg viewBox="0 0 60 60" class="pjr"><circle cx="30" cy="30" r="24" stroke-width="6" fill="none" class="trk"/><circle cx="30" cy="30" r="24" stroke-width="6" fill="none" class="val ${tone(p.health, p.status)}"
          stroke-dasharray="${(150.8 * p.progress / 100).toFixed(1)} 151" transform="rotate(-90 30 30)" stroke-linecap="round"/><text x="30" y="35" text-anchor="middle">${p.progress}%</text></svg></div>
      <div class="pjm"><span class="st tone-${tone(p.health, p.status)}">${esc(p.health_label)}</span>
        <span>Plan ${p.planned}%</span><span>${p.days_left === null ? '' : p.days_left >= 0 ? p.days_left + ' days left' : '<b class="neg">' + Math.abs(p.days_left) + ' days late</b>'}</span>
        <span>${p.counts.done}/${p.counts.total} tasks</span>${p.display_enabled ? `<span title="Wall display link is on">${icon('maximize')} wall</span>` : ''}</div>
      <div class="prog"><i style="width:${p.progress}%"></i></div></button>`).join('')}</div>`
      : `<div class="empty">${icon('kanban')}No projects yet. Create one under Projects, add its tasks with dates, and its dashboard appears here.</div>`}`;
  $$('.pjc', m).forEach(b => b.onclick = () => go('proj:dash:' + b.dataset.id));
  if ($('#pjg')) {
    let f = 'all';
    const apply = () => {
      const q = $('#pjq').value.trim().toLowerCase(), sort = $('#pjs').value, g = $('#pjg');
      const cards = $$('.pjc', g);
      for (const c of cards) {
        const h = Number(c.dataset.h), st = c.dataset.st;
        const okF = f === 'all' || (f === 'active' && st === 'active') || (f === 'completed' && st === 'completed')
          || (f === 'risk' && st !== 'completed' && h < 75) || (f === 'late' && c.dataset.late === '1');
        c.hidden = !(okF && (!q || c.dataset.q.includes(q)));
      }
      if (sort) cards.sort((a, b) => sort === 'health' ? a.dataset.h - b.dataset.h : sort === 'progress' ? b.dataset.pr - a.dataset.pr : a.dataset.end.localeCompare(b.dataset.end)).forEach(c => g.appendChild(c));
    };
    $('#pjq').oninput = apply; $('#pjs').onchange = apply;
    $$('.pjbar [data-f]', m).forEach(b => b.onclick = () => { f = b.dataset.f; $$('.pjbar [data-f]', m).forEach(x => x.classList.toggle('on', x === b)); apply(); });
  }
  if ($('#rot')) $('#rot').onclick = () => kiosk(rows.filter(r => r.status === 'active').map(r => r.id).concat(rows.filter(r => r.status === 'active').length ? [] : rows.map(r => r.id)));
}

async function viewProjectDashboard(m, id) {
  const d = await api('r/project-dash?id=' + encodeURIComponent(id));
  if (!d) { m.innerHTML = `<div class="empty">Project not found.</div>`; return; }
  const p = d.project;
  const cw = entityCan('projects', 'write');
  const pref = S.slPref = S.slPref || {};
  const theme = pref[id] || p.theme;
  const wall = p.display_token ? location.origin + '/wall/' + S.boot.company.slug + '/' + p.display_token : '';
  m.innerHTML = `<div class="crumb"><a href="#proj%3Adash">Dashboards</a> · <a href="#${encodeURIComponent('rec:projects:' + id)}">${esc(p.number)}</a></div>
    <div class="recbar glass">
      <label style="margin:0" for="slth">Theme</label><select id="slth" style="width:auto">${Object.entries(SL.THEMES).map(([k, l]) => `<option value="${k}" ${k === theme ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      ${cw ? `<button class="btn alt" id="slw" data-icon="grid">Widgets</button>` : ''}
      <button class="btn alt" id="slk" data-icon="maximize">Full screen</button>
      <button class="btn alt" id="slp" data-icon="print">Print report</button>
      ${cw ? `<button class="btn alt" id="slu" data-icon="bell">Post site update</button>` : ''}
      ${cw ? `<button class="btn ${p.display_enabled ? 'alt' : 'gold'}" id="slwall" data-icon="link">${p.display_enabled ? 'Wall display link' : 'Turn on wall display'}</button>` : ''}
      <button class="btn alt right" id="slrec" data-icon="edit">Project & tasks</button>
    </div>
    <div id="slhost"></div>`;
  const draw = () => SL.render($('#slhost'), d, { theme: S.slPref[id] || p.theme, staff: true, photo: (u) => '/files/img/project_updates/' + u.id + '/photo' });
  draw();
  $('#slth').onchange = async (e) => {
    S.slPref[id] = e.target.value; draw();
    if (cw) { try { await post('e/projects', { id, display_theme: e.target.value }); } catch (err) {} }
  };
  $('#slk').onclick = () => kiosk([id], S.slPref[id]);
  $('#slp').onclick = () => window.open('/print/projects/' + id + '?print=1', '_blank');
  $('#slrec').onclick = () => go('rec:projects:' + id);
  if ($('#slu')) $('#slu').onclick = () => go('enew:project_updates|project_id=' + encodeURIComponent(id) + '&__back=' + encodeURIComponent(S.view));
  if ($('#slw')) $('#slw').onclick = () => {
    const on = new Set(d.widgets);
    dialog(`<h2>Dashboard widgets</h2><p class="sub">Choose what this project's dashboard and wall display show. Budget & billing is never shown on the wall or in the portal.</p>
      <div class="wpick">${Object.entries(SL.WIDGETS).map(([k, l]) => `<label class="chk"><input type="checkbox" value="${k}" ${on.has(k) ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</div>
      <div class="acts"><button class="btn alt" id="wdef">Template default</button><button class="btn alt" data-close>Cancel</button><button class="btn gold" id="wok">Save</button></div>`,
    (dl, close) => {
      $('#wok', dl).onclick = async () => {
        const list = $$('.wpick input', dl).filter(i => i.checked).map(i => i.value);
        try { await post('e/projects', { id, display_widgets: JSON.stringify(list) }); close(); go(S.view, { nohash: true }); } catch (e) { toast(e.message, true); }
      };
      $('#wdef', dl).onclick = async () => { try { await post('e/projects', { id, display_widgets: '' }); close(); go(S.view, { nohash: true }); } catch (e) { toast(e.message, true); } };
    });
  };
  if ($('#slwall')) $('#slwall').onclick = () => wallDialog(id, p, wall);
  // keep it live while it is on screen
  const t = setInterval(async () => {
    if (!document.body.contains($('#slhost')) || S.view !== 'proj:dash:' + id) return clearInterval(t);
    try { Object.assign(d, await api('r/project-dash?id=' + encodeURIComponent(id))); draw(); } catch (e) {}
  }, 120000);
}

function wallDialog(id, p, wall) {
  dialog(`<h2>${icon('maximize')} Wall display</h2>
    <p class="sub">A read-only, always-on view of this project for the monitor at the client's site or your office. No sign-in: anyone with the link sees the dashboard
    (never money or internal notes). It refreshes by itself every minute.</p>
    ${p.display_enabled && wall ? `<label>Wall display link</label><div class="copybox"><input readonly value="${esc(wall)}"><button class="btn alt sm" id="wcp" data-icon="copy">Copy</button></div>
      <p class="hint">On the wall PC open the link in the browser and press F11 for full screen.</p>` : '<p>The wall display link is off for this project.</p>'}
    <div class="acts">${p.display_enabled ? `<button class="btn alt" id="wnew" data-icon="refresh">New link (old one stops)</button><button class="btn danger" id="woff">Turn off</button><a class="btn alt" href="${esc(wall)}" target="_blank" rel="noopener">Open</a>`
      : '<button class="btn gold" id="won">Turn on</button>'}<button class="btn alt" data-close>Close</button></div>`,
  (d, close) => {
    const re = () => { close(); go(S.view, { nohash: true }); };
    if ($('#wcp', d)) $('#wcp', d).onclick = async () => { try { await navigator.clipboard.writeText(wall); toast('Copied'); } catch (e) { toast('Select and copy the link', true); } };
    if ($('#won', d)) $('#won', d).onclick = async () => { try { await post('e/projects', { id, display_enabled: true }); toast('Wall display is on'); re(); setTimeout(() => $('#slwall') && $('#slwall').click(), 400); } catch (e) { toast(e.message, true); } };
    if ($('#woff', d)) $('#woff', d).onclick = async () => { try { await post('e/projects', { id, display_enabled: false }); toast('Wall display is off'); re(); } catch (e) { toast(e.message, true); } };
    if ($('#wnew', d)) $('#wnew', d).onclick = async () => { try { const r = await post('e/projects/' + id + '/do/wall_key', {}); toast(r.message); re(); } catch (e) { toast(e.message, true); } };
  });
}

/* the project dashboard on the projects record: a shortcut, and the wall link state */
function projectDisplayPanel(host, row) {
  host.innerHTML = `<section class="card"><div class="ch"><h2>${icon('dashboard')}Dashboard & wall display</h2>
    <button class="btn alt sm right" id="pdo" data-icon="dashboard">Open dashboard</button></div>
    <p class="hint" style="margin:0">Progress ${esc(row.progress || 0)}% · wall display ${row.display_enabled === '1' ? '<b>on</b>' : 'off'} · theme ${esc((SL.THEMES[row.display_theme] || SL.THEMES.emerald))}.
    Tasks need a start and finish date (or the project's dates) to draw the timeline, S-curve and burn-down.</p></section>`;
  $('#pdo', host).onclick = () => go('proj:dash:' + row.id);
}

/* full-screen presenting from SOP itself; several projects rotate every 40 seconds */
function kiosk(ids, theme) {
  if (!ids.length) return;
  const wrap = document.createElement('div');
  wrap.className = 'slk';
  wrap.innerHTML = `<div id="slkh"></div><button class="slkx" title="Exit (Esc)">${icon('x')}</button>`;
  document.body.appendChild(wrap);
  let i = 0, stop = false;
  const show = async () => {
    if (stop) return;
    try { const d = await api('r/project-dash?id=' + encodeURIComponent(ids[i % ids.length])); SL.render($('#slkh', wrap), d, { theme: theme || d.project.theme, kiosk: true }); } catch (e) {}
    i++;
  };
  const end = () => { stop = true; clearInterval(t); wrap.remove(); document.removeEventListener('keydown', esc1); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };
  const esc1 = (e) => { if (e.key === 'Escape') end(); };
  document.addEventListener('keydown', esc1);
  $('.slkx', wrap).onclick = end;
  const t = setInterval(show, ids.length > 1 ? 40000 : 60000);
  show();
  if (wrap.requestFullscreen) wrap.requestFullscreen().catch(() => {});
}
