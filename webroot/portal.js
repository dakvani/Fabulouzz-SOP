'use strict';
/* Customer portal: sign-in, overview, help desk (tickets and requests), projects with the live
   dashboard, site visits, documents and payments. Talks only to /portal/<company>/api/… */
(function () {
  const BASE = document.body.dataset.base, CO = document.body.dataset.company;
  const app = document.getElementById('app');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fd = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || '')); return m ? Number(m[3]) + ' ' + MON[Number(m[2]) - 1] + ' ' + m[1] : ''; };
  const fdt = (d) => d ? new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const money = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  let toastT;
  const toast = (m, bad) => { const t = document.getElementById('toast'); t.textContent = m; t.className = 'toast show' + (bad ? ' bad' : ''); clearTimeout(toastT); toastT = setTimeout(() => t.className = 'toast', 3400); };
  async function call(path, body) {
    const r = await fetch(BASE + 'api/' + path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let d = {}; try { d = await r.json(); } catch (e) {}
    if (r.status === 401 && path !== 'login') { ME = null; signIn(); throw new Error('Please sign in again.'); }
    if (!r.ok) throw new Error(d.error || 'Something went wrong.');
    return d;
  }
  const TS = { open: ['Open', 'tone-info'], assigned: ['Assigned', 'tone-info'], in_progress: ['In progress', 'tone-violet'], waiting_customer: ['Waiting for you', 'tone-warn'],
    resolved: ['Resolved', 'tone-good'], closed: ['Closed', ''] };
  const tst = (s) => `<span class="st ${(TS[s] || ['', ''])[1]}">${esc((TS[s] || [s])[0])}</span>`;
  const WS = { scheduled: ['Scheduled', 'tone-info'], in_progress: ['On site', 'tone-violet'], on_hold: ['On hold', 'tone-warn'], completed: ['Work done', 'tone-good'],
    signed: ['Signed', 'tone-good'], closed: ['Completed', 'tone-good'], invoiced: ['Completed', 'tone-good'] };
  const wst = (s) => `<span class="st ${(WS[s] || ['', ''])[1]}">${esc((WS[s] || [s])[0])}</span>`;
  const DT = { QT: 'Quotation', INV: 'VAT invoice', PI: 'Proforma', RC: 'Receipt', DN: 'Delivery note' };
  const cap = (s) => String(s || '').replace(/_/g, ' ');
  let ME = null;

  /* ---------- sign-in ---------- */
  function signIn(msg) {
    app.innerHTML = `<div class="signin"><section class="art"><img src="${BASE}logo" alt="">
      <div><h2>Your projects, service and paperwork with ${esc(CO)}, in one place.</h2>
      <p>Raise a support ticket, follow site visits and live project progress, and find your documents and payments.</p></div>
      <div class="by">Customer portal · SOP, a Fabulouzz Product</div></section>
      <section class="pane"><form id="lf" autocomplete="on"><h1>Sign in</h1><p class="sub">Use the email and password ${esc(CO)} sent you.</p>
      <label for="le">Email</label><input id="le" type="email" autocomplete="username" required autofocus>
      <label for="lp">Password</label><input id="lp" type="password" autocomplete="current-password" required>
      <button class="btn gold block" type="submit">Sign in</button><div class="err" id="lerr">${esc(msg || '')}</div>
      <p class="sub" style="margin-top:18px;font-size:12.5px">Forgot your password? Ask your contact at ${esc(CO)} to send you a new one.</p></form></section></div>`;
    document.getElementById('lf').onsubmit = async (e) => {
      e.preventDefault();
      const b = e.target.querySelector('button'); b.disabled = true;
      try {
        const r = await call('login', { email: document.getElementById('le').value, password: document.getElementById('lp').value });
        await start(r.must_change);
      } catch (err) { document.getElementById('lerr').textContent = err.message; b.disabled = false; }
    };
  }
  function changePassword(forced) {
    app.innerHTML = `<div class="signin"><section class="art"><img src="${BASE}logo" alt=""><div><h2>Choose your own password.</h2>
      <p>${forced ? 'You signed in with a temporary password. Pick a new one to continue.' : 'Other devices signed in with your account are signed out.'}</p></div><div class="by">Customer portal</div></section>
      <section class="pane"><form id="pf"><h1>${forced ? 'Choose a password' : 'Change password'}</h1><p class="sub">At least 8 characters.</p>
      <label>Current (temporary) password</label><input type="password" id="p0" autocomplete="current-password" required>
      <label>New password</label><input type="password" id="p1" autocomplete="new-password" minlength="8" required>
      <label>New password again</label><input type="password" id="p2" autocomplete="new-password" minlength="8" required>
      <button class="btn gold block" type="submit">Save password</button>${forced ? '' : '<a class="btn block" href="#home">Cancel</a>'}<div class="err" id="perr"></div></form></section></div>`;
    document.getElementById('pf').onsubmit = async (e) => {
      e.preventDefault();
      const p1 = document.getElementById('p1').value;
      if (p1 !== document.getElementById('p2').value) { document.getElementById('perr').textContent = 'The two new passwords are different.'; return; }
      try { await call('password', { current: document.getElementById('p0').value, password: p1 }); toast('Password saved'); await start(false); location.hash = '#home'; route(); }
      catch (err) { document.getElementById('perr').textContent = err.message; }
    };
  }

  /* ---------- shell ---------- */
  const NAVICON = {
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
    tickets: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12Z"/><path d="M8.5 10.5h7M8.5 13.5h4.5"/>',
    projects: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>',
    visits: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4 2.6-2.6Z"/>',
    documents: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5Z"/><path d="M14 3v5h5M8.5 13h7M8.5 17h7"/>',
    payments: '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M2.5 10h19M6.5 15h4"/>',
    account: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  };
  async function start(mustChange) {
    ME = await call('me');
    if (mustChange || ME.must_change) return changePassword(true);
    route();
  }
  function shell(active, inner) {
    const p = ME.perm;
    const tabs = [['home', 'Overview', true], ['tickets', 'Help desk', p.tickets], ['projects', 'Projects', p.projects], ['visits', 'Site visits', p.projects],
      ['documents', 'Documents', p.documents || p.finance], ['payments', 'Payments', p.finance], ['account', 'Account', true]].filter(t => t[2]);
    app.innerHTML = `<header class="top"><div class="topin glass"><img src="${BASE}logo" alt=""><div class="co"><b>${esc(ME.company)}</b><small>Customer portal · ${esc(ME.customer)}</small></div>
      <div class="bellw"><button type="button" class="bell" id="bell" aria-label="Notifications" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg><i id="bellc" hidden></i></button>
        <div class="bellp glass" id="bellp" hidden></div></div>
      <div class="me"><b>${esc(ME.name)}</b>${esc(ME.email)} · <a href="#" id="out">Sign out</a></div></div>
      <nav class="nav glass" aria-label="Portal sections">${tabs.map(t => `<a href="#${t[0]}" class="${active === t[0] ? 'on' : ''}"${active === t[0] ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${NAVICON[t[0]] || ''}</svg><span>${esc(t[1])}</span></a>`).join('')}</nav></header>
      <main id="pm">${inner || '<div class="pl-loading">Loading…</div>'}</main>
      <div class="foot">${esc(ME.company)}${ME.company_phone ? ' · ' + esc(ME.company_phone) : ''}${ME.company_email ? ' · ' + esc(ME.company_email) : ''} · SOP, a Fabulouzz Product</div>`;
    document.getElementById('out').onclick = async (e) => { e.preventDefault(); try { await call('logout', {}); } catch (x) {} ME = null; signIn(); };
    bell();
    return document.getElementById('pm');
  }

  /* ---------- the bell: replies, status changes, new quotations and invoices ---------- */
  let BELL = { unread: 0, items: [] };
  async function bell(refresh) {
    const b = document.getElementById('bell'), c = document.getElementById('bellc'), p = document.getElementById('bellp');
    if (!b) return;
    const paint = () => { c.hidden = !BELL.unread; c.textContent = BELL.unread > 9 ? '9+' : BELL.unread; };
    paint();
    if (refresh !== false) { try { BELL = await call('notifications'); paint(); } catch (e) {} }
    b.onclick = (ev) => {
      ev.stopPropagation();
      const open = p.hidden;
      p.hidden = !open; b.setAttribute('aria-expanded', open);
      if (!open) return;
      p.innerHTML = `<div class="bh"><b>Notifications</b>${BELL.unread ? '<button type="button" id="bellall">Mark all read</button>' : ''}</div>
        ${BELL.items.length ? BELL.items.map(n => `<a href="${n.link ? '#' + esc(n.link) : '#home'}" data-n="${esc(n.id)}" class="${n.read ? '' : 'new'}"><b>${esc(n.title)}</b>${n.body ? `<span>${esc(String(n.body).slice(0, 140))}</span>` : ''}<small>${esc(fdt(n.at))}</small></a>`).join('')
          : '<div class="empty" style="padding:16px">Nothing new yet.</div>'}`;
      p.querySelectorAll('[data-n]').forEach(a => a.onclick = () => { p.hidden = true; call('notifications/read', { id: a.dataset.n }).then(() => bell()).catch(() => {}); });
      const all = document.getElementById('bellall');
      if (all) all.onclick = async (e2) => { e2.stopPropagation(); try { await call('notifications/read', {}); BELL.unread = 0; BELL.items.forEach(n => n.read = true); paint(); p.hidden = true; } catch (x) {} };
    };
  }
  document.addEventListener('click', (ev) => {
    const p = document.getElementById('bellp');
    if (p && !p.hidden && !p.contains(ev.target)) { p.hidden = true; document.getElementById('bell').setAttribute('aria-expanded', 'false'); }
  });
  document.addEventListener('keydown', (ev) => { const p = document.getElementById('bellp'); if (ev.key === 'Escape' && p && !p.hidden) { p.hidden = true; document.getElementById('bell').focus(); } });
  setInterval(() => { if (ME && document.getElementById('bell') && document.getElementById('bellp').hidden) bell(); }, 90000);
  const empty = (t) => `<div class="empty">${esc(t)}</div>`;

  async function route() {
    if (!ME) return;
    const h = decodeURIComponent(location.hash.slice(1) || 'home');
    const [v, id] = h.split('/');
    try {
      if (v === 'tickets') return await tickets();
      if (v === 'ticket') return await ticket(id);
      if (v === 'new') return newTicket(id);
      if (v === 'projects') return await projects();
      if (v === 'project') return await project(id);
      if (v === 'visits') return await visits();
      if (v === 'documents') return await documents();
      if (v === 'doc') return await docPage(id);
      if (v === 'payments') return await payments();
      if (v === 'account') return account();
      if (v === 'password') return changePassword(false);
      return await home();
    } catch (e) { if (ME) shell(v, `<div class="banner warn">${esc(e.message)}</div>`); }
  }
  window.addEventListener('hashchange', route);

  /* ---------- overview ---------- */
  async function home() {
    const m = shell('home');
    const d = await call('overview');
    const p = d.perm;
    m.innerHTML = `<div class="pagehead"><div><h1>Welcome, ${esc(ME.name.split(' ')[0])}</h1><p class="sub" style="margin:0">${esc(ME.customer)} with ${esc(ME.company)}</p></div>
      <div class="row">${p.tickets ? '<a class="btn gold" href="#new/it">Raise a ticket</a><a class="btn" href="#new/visit">Request a site visit</a><a class="btn" href="#new/quote">Ask for a quotation</a>' : ''}</div></div>
      <div class="stats">
        ${p.tickets ? `<a class="stat glass" href="#tickets"><b>${d.tickets.open}</b><span>Open tickets</span></a>` : ''}
        ${p.tickets && d.tickets.waiting_you ? `<a class="stat glass warn" href="#tickets"><b>${d.tickets.waiting_you}</b><span>Waiting for your reply</span></a>` : ''}
        ${d.quotes_waiting ? `<a class="stat glass warn" href="#documents"><b>${d.quotes_waiting}</b><span>Quotation${d.quotes_waiting > 1 ? 's' : ''} to review</span></a>` : ''}
        ${p.projects ? `<a class="stat glass" href="#projects"><b>${d.projects.length}</b><span>Projects</span></a>` : ''}
        ${d.balance ? `<a class="stat glass ${d.balance.overdue > 0 ? 'bad' : ''}" href="#payments"><b>SAR ${money(d.balance.due)}</b><span>${d.balance.overdue > 0 ? 'Due · SAR ' + money(d.balance.overdue) + ' overdue' : 'Balance due'}</span></a>` : ''}
      </div>
      <div class="grid">
        ${p.projects ? `<section class="card c8"><h2>Projects<a class="right" href="#projects">All</a></h2>${d.projects.length ? d.projects.map(x => `<a class="pj" href="#project/${esc(x.id)}" style="padding:8px 0;border-bottom:1px solid var(--line-2)">
          <div style="display:flex;gap:10px;align-items:baseline"><b>${esc(x.name)}</b><small>${esc(x.number)}</small><span class="st ${x.health_label === 'On track' || x.health_label === 'Completed' ? 'tone-good' : x.health_label === 'At risk' ? 'tone-warn' : 'tone-bad'}" style="margin-left:auto">${esc(x.health_label)}</span></div>
          <div style="display:flex;gap:10px;align-items:center"><div class="prog" style="flex:1"><i style="width:${x.progress}%"></i></div><b>${x.progress}%</b></div>
          <small>${x.days_left === null ? '' : x.days_left >= 0 ? x.days_left + ' days to target finish (' + fd(x.end) + ')' : Math.abs(x.days_left) + ' days past target finish'}</small></a>`).join('') : empty('No projects yet.')}</section>` : ''}
        ${p.tickets ? `<section class="card c4"><h2>Latest tickets<a class="right" href="#tickets">All</a></h2>${d.tickets.recent.length ? d.tickets.recent.map(t => `<a href="#ticket/${esc(t.id)}" style="display:block;text-decoration:none;color:inherit;padding:8px 0;border-bottom:1px solid var(--line-2)">
          <b>${esc(t.subject)}</b><div class="sm">${esc(t.number)} · ${tst(t.status)}</div></a>`).join('') : empty('No tickets.')}</section>` : ''}
        ${p.projects ? `<section class="card c6"><h2>Site visits<a class="right" href="#visits">All</a></h2>${d.visits.length ? `<table><tbody>${d.visits.map(w => `<tr><td><b>${esc(w.number)}</b><div class="sm">${esc(cap(w.work_type))}</div></td><td>${wst(w.status)}</td><td class="sm">${esc(fd(w.date))}</td></tr>`).join('')}</tbody></table>` : empty('No site visits yet.')}</section>` : ''}
        ${d.documents ? `<section class="card c6"><h2>Recent documents<a class="right" href="#documents">All</a></h2>${d.documents.length ? `<table><tbody>${d.documents.map(x => `<tr class="click" data-doc="${esc(x.id)}"><td><span class="pill">${esc(x.type)}</span> <b>${esc(x.number)}</b><div class="sm">${esc(x.subject || '')}</div></td><td class="sm">${esc(fd(x.date))}</td><td class="num">${money(x.total)}</td></tr>`).join('')}</tbody></table>` : empty('No documents yet.')}</section>` : ''}
      </div>`;
    m.querySelectorAll('[data-doc]').forEach(tr => tr.onclick = () => { location.hash = '#doc/' + tr.dataset.doc; });
  }

  /* ---------- help desk ---------- */
  async function tickets() {
    const m = shell('tickets');
    const rows = await call('tickets');
    const reqs = await call('requests').catch(() => []);
    const open = rows.filter(t => !['resolved', 'closed'].includes(t.status)), done = rows.filter(t => ['resolved', 'closed'].includes(t.status));
    const table = (list) => list.length ? `<div class="tw"><table><thead><tr><th>Ticket</th><th>Type</th><th>Status</th><th>Raised</th><th>Last update</th></tr></thead><tbody>
      ${list.map(t => `<tr class="click" data-t="${esc(t.id)}"><td><b>${esc(t.subject)}</b><div class="sm">${esc(t.number)}${t.priority === 'urgent' || t.priority === 'high' ? ' · ' + esc(t.priority) : ''}</div></td>
        <td class="sm">${esc(t.queue === 'it_helpdesk' ? 'IT support' : t.queue === 'sales' ? 'Quotation request' : t.category === 'visit_request' ? 'Site visit request' : 'Service')}</td>
        <td>${tst(t.status)}</td><td class="sm">${esc(fd(t.reported_at || t.created_at))}</td><td class="sm">${esc(fdt(t.last_message_at || t.created_at))}</td></tr>`).join('')}</tbody></table></div>` : empty('None.');
    m.innerHTML = `<div class="pagehead"><div><h1>Help desk</h1><p class="sub" style="margin:0">IT support and service tickets with ${esc(ME.company)}. We reply here, and you can reply back.</p></div>
      <div class="row"><a class="btn gold" href="#new/it">Raise a ticket</a><a class="btn" href="#new/visit">Request a site visit</a><a class="btn" href="#new/quote">Ask for a quotation</a></div></div>
      <section class="card" style="margin-bottom:14px"><h2>Open (${open.length})</h2>${table(open)}</section>
      <section class="card" style="margin-bottom:14px"><h2>Resolved and closed (${done.length})</h2>${table(done)}</section>
      ${reqs.length ? `<section class="card"><h2>Your quotation requests</h2><table><tbody>${reqs.map(r => `<tr><td><b>${esc(r.title)}</b><div class="sm">${esc(r.number)}</div></td>
        <td><span class="st ${r.stage === 'won' ? 'tone-good' : r.stage === 'lost' ? '' : 'tone-info'}">${esc(r.stage === 'won' ? 'Accepted' : r.stage === 'lost' ? 'Closed' : r.stage === 'proposal' || r.stage === 'negotiation' ? 'Quotation sent' : 'Received')}</span></td>
        <td class="sm">${esc(fd(r.created_at))}</td></tr>`).join('')}</tbody></table></section>` : ''}`;
    m.querySelectorAll('[data-t]').forEach(tr => tr.onclick = () => { location.hash = '#ticket/' + tr.dataset.t; });
  }
  const KINDS = {
    it: ['IT support', 'Computers, network, email, printers, access, software'],
    service: ['Service / repair', 'Something on site is not working: CCTV, access control, equipment'],
    visit: ['Site visit', 'Ask for a technician or engineer to visit'],
    quote: ['Quotation', 'Ask for a price for new work or equipment'],
  };
  const IT_CATS = [['hardware', 'Computer / hardware'], ['software', 'Software'], ['network', 'Network / internet'], ['email', 'Email'], ['account_access', 'Account / password'], ['printer', 'Printer'], ['other', 'Something else']];
  const SV_CATS = [['repair', 'Repair'], ['maintenance', 'Maintenance'], ['cctv', 'CCTV / security'], ['installation', 'Installation'], ['complaint', 'Complaint'], ['other', 'Something else']];
  function newTicket(kind) {
    kind = KINDS[kind] ? kind : 'it';
    const m = shell('tickets');
    m.innerHTML = `<div class="pagehead"><div><h1>New request</h1><p class="sub" style="margin:0">It goes straight to ${esc(ME.company)}'s team; you'll see replies here.</p></div></div>
      <section class="card"><div class="kinds">${Object.entries(KINDS).map(([k, v]) => `<button type="button" class="kind ${k === kind ? 'on' : ''}" data-k="${k}"><b>${v[0]}</b><span>${v[1]}</span></button>`).join('')}</div>
      <form id="tf"><label for="ts">Subject</label><input id="ts" maxlength="200" required placeholder="${kind === 'quote' ? 'What would you like a price for?' : kind === 'visit' ? 'What should we look at?' : 'What is the problem?'}">
      <div class="f2">
        ${kind === 'it' || kind === 'service' ? `<div><label for="tc">Category</label><select id="tc">${(kind === 'it' ? IT_CATS : SV_CATS).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>` : ''}
        ${kind !== 'quote' ? `<div><label for="tp">How urgent?</label><select id="tp"><option value="low">Low · when convenient</option><option value="normal" selected>Normal</option><option value="high">High · affects our work</option><option value="urgent">Urgent · we are stopped</option></select></div>` : ''}
        ${kind === 'quote' ? `<div><label for="tsv">For</label><select id="tsv"><option value="cctv">CCTV & surveillance</option><option value="access_control">Access control</option><option value="time_attendance">Time & attendance</option><option value="networking">Networking</option><option value="it_infra">IT infrastructure</option><option value="amc">Maintenance contract (AMC)</option><option value="software">Software</option><option value="other" selected>Other</option></select></div>` : ''}
        <div><label for="tl">Site / location</label><input id="tl" maxlength="300" placeholder="Building, floor, room"></div>
        ${kind === 'visit' ? '<div><label for="tdt">Preferred date</label><input id="tdt" type="date"></div>' : ''}
      </div>
      <label for="td">Details</label><textarea id="td" rows="6" placeholder="${kind === 'quote' ? 'Quantities, models, site details…' : 'What happened, since when, any error message…'}"></textarea>
      <label>Screenshot or photo (optional)</label><input id="ta" type="file" accept="image/*">
      <div style="display:flex;gap:10px;margin-top:16px"><button class="btn gold" type="submit">Send</button><a class="btn" href="#tickets">Cancel</a></div><div class="err" id="terr"></div></form></section>`;
    m.querySelectorAll('[data-k]').forEach(b => b.onclick = () => { location.hash = '#new/' + b.dataset.k; });
    document.getElementById('tf').onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
      const v = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };
      try {
        const file = document.getElementById('ta').files[0];
        const r = await call('tickets', { kind, subject: v('ts'), category: v('tc'), priority: v('tp') || 'normal', service: v('tsv'), site: v('tl'), preferred_date: v('tdt'),
          description: v('td'), attachment: file ? await shrink(file) : '' });
        toast('Sent: ' + r.number);
        location.hash = '#ticket/' + r.id;
      } catch (err) { document.getElementById('terr').textContent = err.message; btn.disabled = false; }
    };
  }
  async function ticket(id) {
    const m = shell('tickets');
    const d = await call('tickets/' + id);
    const t = d.ticket;
    const live = !['resolved', 'closed'].includes(t.status);
    m.innerHTML = `<div class="pagehead"><div><h1>${esc(t.subject)}</h1><p class="sub" style="margin:0">${esc(t.number)} · ${tst(t.status)} · raised ${esc(fd(t.reported_at || t.created_at))}</p></div>
      <div class="row"><a class="btn" href="#tickets">Back</a></div></div>
      ${t.status === 'waiting_customer' ? '<div class="banner warn">We are waiting for your reply on this ticket.</div>' : ''}
      ${t.status === 'resolved' ? `<div class="banner">We marked this resolved${t.resolution ? ': ' + esc(t.resolution) : '.'} If it is fixed, close it and rate us; if not, reply and it reopens.</div>` : ''}
      <div class="grid"><section class="card c8"><h2>Conversation</h2>
        <div class="msgs"><div class="msg customer"><div class="mh"><b>You</b><span>${esc(fdt(t.created_at))}</span></div><div class="mb">${esc(t.description || t.subject).replace(/\n/g, '<br>')}</div>
          ${t.has_attachment ? `<img src="${BASE}img/ticket/${esc(t.id)}" alt="">` : ''}</div>
        ${d.messages.map(x => `<div class="msg ${x.kind}"><div class="mh"><b>${esc(x.kind === 'customer' ? x.author : x.kind === 'system' ? 'Update' : x.author + ' · ' + ME.company)}</b><span>${esc(fdt(x.at))}</span></div>
          <div class="mb">${esc(x.body).replace(/\n/g, '<br>')}</div>${x.picture ? `<img src="${BASE}img/message/${esc(x.id)}" alt="">` : ''}</div>`).join('')}</div>
        ${t.status !== 'closed' ? `<form id="rf"><label for="rb">Your reply</label><textarea id="rb" rows="3" required></textarea>
          <div style="display:flex;gap:10px;align-items:center;margin-top:10px;flex-wrap:wrap"><input id="ra" type="file" accept="image/*" style="width:auto"><button class="btn gold" type="submit" style="margin-left:auto">Send reply</button></div></form>` : ''}
      </section>
      <section class="card c4"><h2>Details</h2><table><tbody>
        <tr><td class="sm">Status</td><td>${tst(t.status)}</td></tr><tr><td class="sm">Priority</td><td>${esc(t.priority)}</td></tr>
        <tr><td class="sm">Type</td><td>${esc(t.queue === 'it_helpdesk' ? 'IT support' : t.queue === 'sales' ? 'Quotation request' : 'Service')} · ${esc(cap(t.category))}</td></tr>
        ${t.site ? `<tr><td class="sm">Site</td><td>${esc(t.site)}</td></tr>` : ''}<tr><td class="sm">Handled by</td><td>${t.assigned ? 'Assigned to our team' : 'Waiting to be assigned'}</td></tr>
        ${t.satisfaction ? `<tr><td class="sm">Your rating</td><td>${'★'.repeat(Number(t.satisfaction))}</td></tr>` : ''}</tbody></table>
        ${d.work_orders.length ? `<h2 style="margin-top:14px">Site visits</h2>${d.work_orders.map(w => `<div style="padding:6px 0"><b>${esc(w.number)}</b> ${wst(w.status)}<div class="sm">${esc(fd(w.date))}</div></div>`).join('')}` : ''}
        ${t.status !== 'closed' ? `<h2 style="margin-top:14px">Close this ticket</h2><p class="sm">Fixed? Close it and tell us how we did.</p>
          <div class="stars" id="stars">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-n="${n}" aria-label="${n} of 5">★</button>`).join('')}</div>
          <textarea id="cc" rows="2" placeholder="Comment (optional)"></textarea><button class="btn" id="cl" style="margin-top:8px">Close ticket</button>`
          : '<button class="btn" id="ro" style="margin-top:12px">Reopen</button>'}</section></div>`;
    let rating = 0;
    m.querySelectorAll('#stars button').forEach(b => b.onclick = () => { rating = Number(b.dataset.n); m.querySelectorAll('#stars button').forEach(x => x.classList.toggle('on', Number(x.dataset.n) <= rating)); });
    const rf = document.getElementById('rf');
    if (rf) rf.onsubmit = async (e) => {
      e.preventDefault();
      try { const f = document.getElementById('ra').files[0]; await call('tickets/' + id + '/reply', { body: document.getElementById('rb').value, attachment: f ? await shrink(f) : '' }); toast('Reply sent'); route(); }
      catch (err) { toast(err.message, true); }
    };
    const cl = document.getElementById('cl');
    if (cl) cl.onclick = async () => { try { await call('tickets/' + id + '/close', { rating, comment: document.getElementById('cc').value }); toast('Ticket closed. Thank you!'); route(); } catch (err) { toast(err.message, true); } };
    const ro = document.getElementById('ro');
    if (ro) ro.onclick = async () => { try { await call('tickets/' + id + '/reopen', {}); toast('Reopened'); route(); } catch (err) { toast(err.message, true); } };
    if (live) setTimeout(() => { if (location.hash === '#ticket/' + id && !(document.getElementById('rb') || {}).value) route(); }, 60000);
  }

  /* ---------- projects ---------- */
  async function projects() {
    const m = shell('projects');
    const rows = await call('projects');
    m.innerHTML = `<div class="pagehead"><div><h1>Projects</h1><p class="sub" style="margin:0">Live progress of your projects with ${esc(ME.company)}.</p></div></div>
      ${rows.length ? `<div class="pjl">${rows.map(p => `<a class="pj glass" href="#project/${esc(p.id)}"><small>${esc(p.number)}${p.location ? ' · ' + esc(p.location) : ''}</small><b>${esc(p.name)}</b>
        <div style="display:flex;gap:10px;align-items:center"><div class="prog" style="flex:1"><i style="width:${p.progress}%"></i></div><b>${p.progress}%</b></div>
        <small><span class="st ${p.health >= 75 ? 'tone-good' : p.health >= 50 ? 'tone-warn' : 'tone-bad'}">${esc(p.health_label)}</span> · plan ${p.planned}% ·
        ${p.days_left === null ? '' : p.days_left >= 0 ? p.days_left + ' days left' : Math.abs(p.days_left) + ' days late'}</small></a>`).join('')}</div>` : empty('No projects yet.')}`;
  }
  async function project(id) {
    const m = shell('projects');
    const d = await call('projects/' + id);
    d.company = ME.company;
    m.innerHTML = `<div class="pagehead"><div><a href="#projects">← Projects</a></div><div class="row"><button class="btn" id="fs">Full screen</button></div></div><div id="slh"></div>`;
    const host = document.getElementById('slh');
    SL.render(host, d, { theme: d.project.theme, photo: (u) => BASE + 'img/update/' + u.id });
    document.getElementById('fs').onclick = () => { if (host.requestFullscreen) host.requestFullscreen().catch(() => {}); };
    const t = setInterval(async () => { if (location.hash !== '#project/' + id) return clearInterval(t); try { const n = await call('projects/' + id); n.company = ME.company; SL.render(host, n, { theme: n.project.theme, photo: (u) => BASE + 'img/update/' + u.id }); } catch (e) {} }, 120000);
  }
  async function visits() {
    const m = shell('visits');
    const rows = await call('visits');
    m.innerHTML = `<div class="pagehead"><div><h1>Site visits</h1><p class="sub" style="margin:0">Every maintenance and service visit, with the signed report once the work is done.</p></div>
      <div class="row"><a class="btn gold" href="#new/visit">Request a site visit</a></div></div>
      <section class="card">${rows.length ? `<div class="tw"><table><thead><tr><th>Work order</th><th>Type</th><th>Status</th><th>Date</th><th>Work done</th><th></th></tr></thead><tbody>
      ${rows.map(w => `<tr><td><b>${esc(w.number)}</b><div class="sm">${esc(w.site || '')}</div></td><td class="sm">${esc(cap(w.work_type))}</td><td>${wst(w.status)}</td>
        <td class="sm">${esc(fd(w.visit_date || w.scheduled_date))}</td><td class="sm">${esc(String(w.work_performed || w.problem || '').slice(0, 160))}</td>
        <td>${['completed', 'signed', 'closed', 'invoiced'].includes(w.status) ? `<a class="btn sm" href="${BASE}print/wo/${esc(w.id)}" target="_blank" rel="noopener">Report</a>` : ''}</td></tr>`).join('')}</tbody></table></div>` : empty('No site visits yet.')}</section>`;
  }

  /* ---------- documents and payments ---------- */
  async function documents() {
    const m = shell('documents');
    const rows = await call('documents');
    const waiting = rows.filter(x => x.can_respond);
    m.innerHTML = `<div class="pagehead"><div><h1>Documents</h1><p class="sub" style="margin:0">Quotations, invoices, receipts and delivery notes. Open one to view, print, or reply to a quotation.</p></div></div>
      ${waiting.length ? `<div class="banner warn">${waiting.length} quotation${waiting.length > 1 ? 's are' : ' is'} waiting for your reply: ${waiting.map(x => `<a href="#doc/${esc(x.id)}">${esc(x.number)}</a>`).join(', ')}</div>` : ''}
      <section class="card">${rows.length ? `<div class="tw"><table><thead><tr><th>Document</th><th>Type</th><th>Date</th><th>Subject</th><th>Status</th><th class="num">Amount (SAR)</th></tr></thead><tbody>
      ${rows.map(x => `<tr class="click" data-doc="${esc(x.id)}"><td><b>${esc(x.number)}</b></td><td><span class="pill">${esc(DT[x.type] || x.type)}</span></td><td class="sm">${esc(fd(x.date))}</td>
        <td>${esc(x.subject || '')}</td><td>${docState(x)}</td><td class="num">${money(x.total)}</td></tr>`).join('')}</tbody></table></div>` : empty('No documents yet.')}</section>`;
    m.querySelectorAll('[data-doc]').forEach(tr => tr.onclick = () => { location.hash = '#doc/' + tr.dataset.doc; });
  }
  const QR = { approved: ['Approved', 'tone-good'], rejected: ['Rejected', 'tone-bad'], on_hold: ['On hold', 'tone-warn'], revise: ['Revision requested', 'tone-violet'] };
  function docState(x) {
    if (x.type === 'QT') {
      if (x.response && QR[x.response.status]) return `<span class="st ${QR[x.response.status][1]}">${QR[x.response.status][0]}</span>`;
      if (x.can_respond) return '<span class="st tone-warn">Awaiting your reply</span>';
      return x.status === 'accepted' ? '<span class="st tone-good">Accepted</span>' : '<span class="st">Issued</span>';
    }
    return x.status === 'paid' ? '<span class="st tone-good">Paid</span>' : '<span class="st">Issued</span>';
  }

  /* one document: the printable page, and for a quotation the reply panel */
  async function docPage(id) {
    const m = shell(ME.perm.documents ? 'documents' : 'payments');
    const x = await call('documents/' + id);
    const r = x.response;
    const expired = x.type === 'QT' && x.valid_until && String(x.valid_until).slice(0, 10) < new Date().toISOString().slice(0, 10);
    m.innerHTML = `<div class="pagehead"><div><a href="#documents">← Documents</a><h1 style="margin-top:6px">${esc(DT[x.type] || x.type)} ${esc(x.number)}</h1>
        <p class="sub" style="margin:0">${esc(x.subject || '')} · ${esc(fd(x.date))} · SAR ${money(x.total)}${x.type === 'QT' && x.valid_until ? ' · valid until ' + esc(fd(x.valid_until)) : ''}</p></div>
      <div class="row"><a class="btn" href="${BASE}doc/${esc(x.id)}" target="_blank" rel="noopener">Open / print</a></div></div>
      ${r ? `<div class="banner ${r.status === 'approved' ? '' : 'warn'}">You ${esc((QR[r.status] || [r.status])[0].toLowerCase())} this quotation on ${esc(fdt(r.at))}${r.by ? ' (' + esc(r.by) + ')' : ''}.${r.po_no ? ' PO ' + esc(r.po_no) + '.' : ''}${r.reason ? '<br>“' + esc(r.reason) + '”' : ''}</div>` : ''}
      <div class="grid">
        <section class="card ${x.type === 'QT' ? 'c8' : 'c12'} docv"><iframe id="docframe" src="${BASE}doc/${esc(x.id)}" title="${esc(x.number)}" loading="lazy"></iframe></section>
        ${x.type === 'QT' ? `<section class="card c4"><h2>Your reply</h2>
          ${x.can_respond ? `<p class="sm">Tell ${esc(ME.company)} what you decided. They are notified at once by email and in their system.</p>
            <div class="qacts" role="group" aria-label="Your decision">
              ${expired ? '' : '<button type="button" class="qa ok" data-s="approved">Approve</button>'}
              <button type="button" class="qa" data-s="revise">Request revision</button>
              <button type="button" class="qa" data-s="on_hold">Put on hold</button>
              <button type="button" class="qa bad" data-s="rejected">Reject</button></div>
            ${expired ? '<p class="sm bad">This quotation has expired. Ask for a revision to get an updated price.</p>' : ''}
            <form id="qf" hidden><div id="qpo" hidden><label for="qpon">Your PO number (optional)</label><input id="qpon" maxlength="60"></div>
              <label for="qr" id="qrl">Reason</label><textarea id="qr" rows="4" maxlength="2000"></textarea>
              <div style="display:flex;gap:10px;margin-top:10px"><button class="btn gold" type="submit" id="qsend">Send</button><button class="btn" type="button" id="qcancel">Cancel</button></div>
              <div class="err" id="qerr"></div></form>`
          : `<p class="sm">${r ? 'Your answer has been sent. To change it, reply on the request ticket or contact us.' : x.status === 'accepted' ? 'This quotation is accepted.' : 'This quotation is not open for a reply.'}</p>`}
        </section>` : ''}
      </div>`;
    /* on a phone the A4 page is scaled down to the screen's width instead of scrolling sideways */
    const fr = document.getElementById('docframe');
    if (fr) fr.addEventListener('load', () => {
      try {
        const d = fr.contentDocument; if (!d || !d.documentElement) return;
        const fitDoc = () => {
          d.documentElement.style.zoom = '';
          const w = d.documentElement.scrollWidth, avail = fr.clientWidth;
          if (window.innerWidth <= 700 && w > avail + 4) {
            const z = avail / w;
            d.documentElement.style.zoom = z.toFixed(3);
            fr.style.height = Math.max(420, Math.ceil(d.documentElement.scrollHeight * z) + 8) + 'px';
          } else fr.style.height = '';
        };
        fitDoc(); setTimeout(fitDoc, 400);
      } catch (e) { /* another origin: leave it as it is */ }
    });
    let pick = '';
    const f = document.getElementById('qf');
    m.querySelectorAll('.qa').forEach(b => b.onclick = () => {
      pick = b.dataset.s;
      m.querySelectorAll('.qa').forEach(y => y.classList.toggle('on', y === b));
      f.hidden = false;
      document.getElementById('qpo').hidden = pick !== 'approved';
      document.getElementById('qrl').textContent = pick === 'approved' ? 'Comment (optional)' : pick === 'rejected' ? 'Why are you rejecting it? (required)' : pick === 'revise' ? 'What should we change? (required)' : 'Reason (optional)';
      document.getElementById('qsend').textContent = { approved: 'Approve quotation', rejected: 'Reject quotation', on_hold: 'Put on hold', revise: 'Send revision request' }[pick];
      document.getElementById('qr').focus();
    });
    if (f) {
      document.getElementById('qcancel').onclick = () => { f.hidden = true; pick = ''; m.querySelectorAll('.qa').forEach(y => y.classList.remove('on')); };
      f.onsubmit = async (e) => {
        e.preventDefault();
        const btn = document.getElementById('qsend'); btn.disabled = true;
        try {
          await call('documents/' + id + '/respond', { status: pick, reason: document.getElementById('qr').value, po_no: document.getElementById('qpon').value });
          toast({ approved: 'Quotation approved. Thank you!', rejected: 'Your answer was sent.', on_hold: 'Put on hold.', revise: 'Revision requested.' }[pick]);
          route();
        } catch (err) { document.getElementById('qerr').textContent = err.message; btn.disabled = false; }
      };
    }
  }
  async function payments() {
    const m = shell('payments');
    const d = await call('payments');
    m.innerHTML = `<div class="pagehead"><div><h1>Payments</h1><p class="sub" style="margin:0">Your invoices, what is paid and what is still due.</p></div></div>
      <div class="stats"><div class="stat glass"><span>Balance due</span><div class="bal">SAR ${money(d.due)}</div></div>
        <div class="stat glass ${d.overdue > 0 ? 'bad' : ''}"><span>Overdue</span><div class="bal">SAR ${money(d.overdue)}</div></div>
        ${d.credit ? `<div class="stat glass"><span>Unallocated payments</span><div class="bal">SAR ${money(d.credit)}</div></div>` : ''}</div>
      <section class="card" style="margin-bottom:14px"><h2>Invoices</h2>${d.invoices.length ? `<div class="tw"><table><thead><tr><th>Invoice</th><th>Date</th><th>Due</th><th class="num">Total</th><th class="num">Paid</th><th class="num">Open</th></tr></thead><tbody>
        ${d.invoices.map(i => `<tr class="click" data-doc="${esc(i.id)}"><td><b>${esc(i.number)}</b><div class="sm">${esc(i.subject || '')}</div></td><td class="sm">${esc(fd(i.date))}</td>
          <td class="sm ${i.open > 0.009 && i.due_date && i.due_date < new Date().toISOString().slice(0, 10) ? 'bad' : ''}">${esc(fd(i.due_date))}</td>
          <td class="num">${money(i.total)}</td><td class="num">${money(i.paid)}</td><td class="num"><b>${money(Math.max(0, i.open))}</b></td></tr>`).join('')}</tbody></table></div>` : empty('No invoices.')}</section>
      <section class="card"><h2>Receipts</h2>${d.receipts.length ? `<div class="tw"><table><thead><tr><th>Receipt</th><th>Date</th><th>For invoice</th><th class="num">Amount</th></tr></thead><tbody>
        ${d.receipts.map(r => `<tr class="click" data-doc="${esc(r.id)}"><td><b>${esc(r.number)}</b></td><td class="sm">${esc(fd(r.date))}</td><td class="sm">${esc(r.against || '')}</td><td class="num">${money(r.total)}</td></tr>`).join('')}</tbody></table></div>` : empty('No receipts yet.')}</section>`;
    m.querySelectorAll('[data-doc]').forEach(tr => tr.onclick = () => window.open(BASE + 'doc/' + tr.dataset.doc, '_blank'));
  }
  function account() {
    const m = shell('account');
    const p = ME.perm;
    m.innerHTML = `<div class="pagehead"><div><h1>My account</h1></div></div>
      <div class="grid"><section class="card c6"><h2>You</h2><table><tbody><tr><td class="sm">Name</td><td>${esc(ME.name)}</td></tr><tr><td class="sm">Email</td><td>${esc(ME.email)}</td></tr>
        ${ME.designation ? `<tr><td class="sm">Position</td><td>${esc(ME.designation)}</td></tr>` : ''}<tr><td class="sm">Company</td><td>${esc(ME.customer)}</td></tr></tbody></table>
        <a class="btn" href="#password" style="margin-top:12px">Change password</a></section>
      <section class="card c6"><h2>Your access</h2><p class="sm">Set by ${esc(ME.company)}. Ask your contact there to change it.</p>
        <table><tbody>${[['Tickets & help desk', p.tickets], ['Projects & site visits', p.projects], ['Documents', p.documents], ['Invoices & payments', p.finance]]
          .map(([l, on]) => `<tr><td>${l}</td><td>${on ? '<span class="st tone-good">Yes</span>' : '<span class="st">No</span>'}</td></tr>`).join('')}</tbody></table></section></div>`;
  }

  /* pictures are made smaller before they are sent */
  function shrink(file) {
    return new Promise((resolve, reject) => {
      if (!/^image\//.test(file.type)) return reject(new Error('Choose a picture.'));
      const img = new Image();
      img.onload = () => {
        const s = Math.min(1, 1600 / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        resolve(c.toDataURL('image/jpeg', .82));
      };
      img.onerror = () => reject(new Error('That picture could not be read.'));
      img.src = URL.createObjectURL(file);
    });
  }

  call('me').then(me => { ME = me; if (me.must_change) changePassword(true); else route(); }).catch(() => signIn());
})();

/* On a phone, tables with column headings that do not fit become cards: one card per row,
   each value with its column name (the CSS is in portal.css, "phone layout"). */
(function () {
  const phone = () => window.innerWidth <= 700;
  const fit = () => {
    document.querySelectorAll('#pm table').forEach(t => {
      const head = [...t.querySelectorAll('thead tr:last-child th')];
      if (!head.length) return;
      if (!phone()) { t.classList.remove('cards'); return; }
      const names = head.map(th => th.innerText.replace(/\s+/g, ' ').trim());
      t.querySelectorAll('tbody tr').forEach(tr => [...tr.children].forEach((td, i) => {
        td.setAttribute('data-label', names[i] || '');
        td.classList.toggle('c-title', i === 0);
        const text = td.innerText.replace(/\s+/g, ' ').trim();
        td.classList.toggle('c-empty', !td.querySelector('button,a,img,svg') && (text === '' || text === '—'));
      }));
      if (!t.classList.contains('cards') && t.scrollWidth > (t.parentElement ? t.parentElement.clientWidth : innerWidth) + 4) t.classList.add('cards');
    });
  };
  let raf = 0;
  const soon = () => { if (!raf) raf = setTimeout(() => { raf = 0; fit(); }, 40); };
  const start = () => {
    const app = document.getElementById('app') || document.body;
    new MutationObserver(soon).observe(app, { childList: true, subtree: true });
    let was = phone();
    window.addEventListener('resize', () => { if (phone() !== was) { was = phone(); document.querySelectorAll('#pm table.cards').forEach(t => t.classList.remove('cards')); } soon(); });
    soon();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();