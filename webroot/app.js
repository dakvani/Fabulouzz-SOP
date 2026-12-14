'use strict';
/* SOP — Standard of Operation · front end. By Fabulouzz Technologies. No framework, no build step. */

const TYPE = {
  QT:  { en: 'Quotation',        ar: 'عرض سعر',       priced: true  },
  INV: { en: 'VAT Invoice',      ar: 'فاتورة ضريبية', priced: true  },
  PI:  { en: 'Proforma Invoice', ar: 'فاتورة مبدئية', priced: true  },
  RC:  { en: 'Payment Receipt',  ar: 'سند قبض',       priced: false },
  DN:  { en: 'Delivery Note',    ar: 'مذكرة تسليم',   priced: false },
};
/* what each document can turn into */
const CONVERT = { QT: ['INV', 'PI', 'DN'], PI: ['INV', 'DN'], INV: ['RC', 'DN'], DN: ['INV'], RC: [] };
const STATUS = ['draft', 'sent', 'accepted', 'paid', 'cancelled'];

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2)
  .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const hit = (needle, ...hay) => !needle ||
  hay.join(' ').toLowerCase().includes(needle.toLowerCase());

async function api(p, opt) {
  const r = await fetch('/api/' + p, opt);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || ('Request failed (' + r.status + ')'));
  return j;
}
const post = (p, body) => api(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const del = (p) => api(p, { method: 'DELETE' });

let toastT;
function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toastT); toastT = setTimeout(() => t.className = 'toast', 3400);
}

const S = { settings: {}, items: [], customers: [], view: 'home' };

/* shrink a pasted or chosen image so the database stays small */
function imageToDataURL(blob, maxPx = 600) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('Could not read that image'));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('That file is not an image'));
      img.onload = () => {
        const scale = Math.min(1, maxPx / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/png'));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(blob);
  });
}

/* ===================== shell ===================== */
const can = (p) => (S.boot.perms || []).includes(p);
const isPlatform = () => !!(S.boot.user && S.boot.user.is_platform_admin);
const roleLabel = (r) => ((S.boot.roles || []).find(x => x.id === r) || {}).label || r;
const rolePill = (r) => `<span class="pill role-${esc(r)}">${esc(roleLabel(r))}</span>`;

function buildNav() { buildModuleNav(); }

function buildCompanySwitch() {
  const b = S.boot;
  if (!b.company) {
    $('#cosw').innerHTML = '<div class="lbl">Company</div><div class="nm">None selected</div>';
    return;
  }
  /* switching company is for owners, administrators and platform admins only */
  const others = (b.companies || []).filter(c => isPlatform() || c.id === b.company.id || ['owner', 'admin'].includes(c.role));
  const maySwitch = isPlatform() || ['owner', 'admin'].includes(b.role);
  $('#cosw').innerHTML = `<div class="lbl">Company</div>
    <div class="nm" title="${esc(b.company.name)}">${esc(b.company.name)}</div>
    <div class="rl">${esc(roleLabel(b.role))}</div>
    ${maySwitch && others.length > 1 ? `<label class="swl" for="cosel">Switch company</label><select id="cosel" aria-label="Switch company">
      ${others.map(c => `<option value="${esc(c.id)}" ${c.id === b.company.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
    </select>` : ''}`;
  const sel = $('#cosel');
  if (sel) sel.onchange = async () => {
    try { await post('session/company', { company_id: sel.value }); location.reload(); }
    catch (e) { toast(e.message, true); }
  };
}

async function boot() {
  const b = await api('bootstrap');
  S.boot = b;
  S.settings = b.settings || {};
  document.body.classList.toggle('can-write', can('write'));
  document.body.classList.toggle('can-delete', can('delete'));
  document.body.classList.toggle('can-settings', can('settings'));
  document.title = (b.company ? b.company.name + ' · ' : '') + 'SOP · a Fabulouzz Product';
  $('#sidefoot').innerHTML = `<div class="who" title="${esc(b.user.name || b.user.email)}">${esc(b.user.name || b.user.email)}</div>
    <div class="em" title="${esc(b.user.email)}">${esc(b.user.email)}</div>
    ${isPlatform() ? '<div class="pa">Platform admin</div>' : ''}
    <div class="acts"><button class="iconbtn" id="chpw" title="Change password">${icon('key')}Password</button>
      <a class="iconbtn" href="/logout" title="Sign out" style="text-decoration:none">${icon('logout')}Sign out</a></div>
    <div class="pby">Powered by</div>
    <img class="fz" src="/brand/fabulouzz-technologies-dark.png" alt="Fabulouzz Technologies">`;
  $('#chpw').onclick = () => passwordDialog(false);
  buildCompanySwitch();
  buildNav();
  $('#nav').addEventListener('click', e => {
    const btn = e.target.closest('button[data-view]');
    if (btn) go(btn.dataset.view);
  });
  if (b.user.must_change_password) return passwordDialog(true);
  /* one global paste handler — used by whichever QR slot is on screen */
  window.addEventListener('paste', async (e) => {
    const zone = $('[data-qrzone]'); if (!zone) return;
    const it = [...(e.clipboardData ? e.clipboardData.items : [])]
      .find(i => i.type && i.type.startsWith('image/'));
    if (!it) return;
    e.preventDefault();
    try { setQR(await imageToDataURL(it.getAsFile())); toast('QR image pasted'); }
    catch (err) { toast(err.message, true); }
  });
  initShell();
  /* every list table scrolls sideways inside its own box on a small screen, never the whole page */
  const wrapTables = () => $$('#main table.list, #main table.dh-table').forEach(t => {
    const p = t.parentElement;
    if (!p || p.classList.contains('tw') || /auto|scroll/.test(getComputedStyle(p).overflowX)) return;
    const w = document.createElement('div'); w.className = 'tw'; p.insertBefore(w, t); w.appendChild(t);
  });
  new MutationObserver(wrapTables).observe($('#main'), { childList: true, subtree: true });
  /* intercom calls and alarm rings reach every page */
  if (b.company && can('security') && typeof startCallWatch === 'function') startCallWatch();
  window.addEventListener('popstate', () => go(decodeURIComponent(location.hash.slice(1)) || 'home', { nohash: true }));
  go(decodeURIComponent(location.hash.slice(1)) || (b.company ? 'home' : (isPlatform() ? 'p:companies' : 'nocompany')), { nohash: true });
}

const setNav = (view) => { const mod = moduleOf(view); $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.view === 'm:' + mod)); renderChrome(view); };

async function go(view, opts) {
  if (!view) view = 'home';
  if (view.startsWith('m:')) view = moduleHome(view.slice(2));
  S.view = view; setNav(view);
  /* a page can ask for the whole window (the camera wall) */
  document.body.classList.toggle('page-wall', view === 'sec:live');
  if (!(opts && opts.nohash) && decodeURIComponent(location.hash.slice(1)) !== view) history.pushState(null, '', '#' + encodeURIComponent(view));
  const m = $('#main');
  m.innerHTML = '<div class="loading">Loading…</div>';
  window.scrollTo(0, 0);
  try {
    if (view === 'home') return await viewDashboard(m);
    if (view === 'docs') return await viewDocs(m);
    if (view === 'items') return await viewItems(m);
    if (view === 'customers') return await viewCustomers(m);
    if (view === 'glossary') return await viewGlossary(m);
    if (view === 'settings') return await viewSettings(m);
    if (view === 'team') return await viewTeam(m);
    if (view === 'audit') return await viewAudit(m, 'audit', 'Activity Log', 'Every change made in this company, newest first.');
    if (view === 'p:companies') return await viewCompanies(m);
    if (view === 'p:users') return await viewUsers(m);
    if (view === 'p:audit') return await viewAudit(m, 'platform/audit', 'Platform Log', 'Sign-ins, companies, users and access changes across the whole platform.');
    if (view === 'nocompany') {
      m.innerHTML = `<h1>No company yet</h1><p class="sub">Your account is not a member of any company.
        Ask an administrator to add you to one, then sign in again.</p>`;
      return;
    }
    if (view.startsWith('new:')) return await viewDoc(m, view.slice(4), null);
    if (view.startsWith('edit:')) return await viewDoc(m, null, view.slice(5));
    if (await moduleRoute(m, view)) return;
    m.innerHTML = '<div class="empty">Unknown page.</div>';
  } catch (e) { m.innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; }
}

/* ===================== dashboard ===================== */
async function viewHome(m) {
  const docs = await api('docs');
  const by = (t) => docs.filter(d => d.doc_type === t).length;
  const inv = docs.filter(d => d.doc_type === 'INV');
  const invTotal = inv.reduce((s, d) => s + (d.total || 0), 0);
  const unpaid = inv.filter(d => d.status !== 'paid' && d.status !== 'cancelled')
    .reduce((s, d) => s + (d.total || 0), 0);
  const quoted = docs.filter(d => d.doc_type === 'QT' && d.status !== 'cancelled').reduce((s, d) => s + (d.total || 0), 0);
  m.innerHTML = `
    <div class="crumb"><b>${esc(S.boot.company.name)}</b> · ${esc(S.boot.company.storage)}</div>
    <h1>Dashboard</h1>
    <p class="sub">Standard of Operation for ${esc(S.boot.company.name)}.</p>
    ${can('write') ? `<div class="row" style="margin-bottom:16px">
      <button class="btn gold" data-go="new:QT">+ New Quotation</button>
      <button class="btn alt" data-go="new:INV">+ New VAT Invoice</button>
      <button class="btn alt" data-go="new:DN">+ New Delivery Note</button></div>` : ''}
    <div class="stats">
      <div class="stat"><b>${by('QT')}</b><span>Quotations</span></div>
      <div class="stat"><b>${by('INV')}</b><span>VAT Invoices</span></div>
      <div class="stat"><b>${by('PI')}</b><span>Proforma Invoices</span></div>
      <div class="stat"><b>${by('RC')}</b><span>Payment Receipts</span></div>
      <div class="stat"><b>${by('DN')}</b><span>Delivery Notes</span></div>
      <div class="stat"><b>SAR ${money(invTotal)}</b><span>Invoiced to date</span></div>
      <div class="stat"><b>SAR ${money(unpaid)}</b><span>Not marked paid</span></div>
      <div class="stat"><b>SAR ${money(quoted)}</b><span>Quoted (open)</span></div>
    </div>
    <h2>Recent documents</h2>
    <div class="tw">${docTable(docs.slice(0, 12))}</div>`;
  $$('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
  wireDocTable();
}

/* ===================== document list ===================== */
function docTable(rows) {
  if (!rows.length) return '<div class="empty">Nothing here yet.</div>';
  return `<table class="list"><thead><tr>
      <th>Type</th><th>Number</th><th>Date</th><th>Customer</th><th>Subject</th>
      <th>Status</th><th>By</th><th class="num">Total (SAR)</th><th>Actions</th></tr></thead><tbody>
    ${rows.map(d => `<tr>
      <td><span class="pill ${esc(d.doc_type)}">${esc((TYPE[d.doc_type] || {}).en || d.doc_type)}</span></td>
      <td><b>${esc(d.number)}</b></td><td>${esc(d.doc_date)}</td>
      <td>${esc(d.customer_name)}</td><td>${esc(d.subject)}</td>
      <td><span class="st st-${esc(d.status || 'draft')}">${esc(d.status || 'draft')}</span></td>
      <td>${esc(d.created_by || '')}</td>
      <td class="num">${TYPE[d.doc_type] && TYPE[d.doc_type].priced ? money(d.total) : '—'}</td>
      <td class="row">
        <button class="mini" data-open="${esc(d.id)}">Open</button>
        <button class="mini" data-print="${esc(d.id)}">Print</button>
        <button class="mini need-write" data-dup="${esc(d.id)}">Duplicate</button>
        ${(CONVERT[d.doc_type] || []).length ? `<select class="mini conv need-write" data-conv="${esc(d.id)}">
          <option value="">Convert to…</option>
          ${CONVERT[d.doc_type].map(t => `<option value="${t}">${TYPE[t].en}</option>`).join('')}
        </select>` : ''}
        <button class="mini need-delete" data-del="${esc(d.id)}">Delete</button>
      </td></tr>`).join('')}
    </tbody></table>`;
}

function wireDocTable() {
  $$('[data-open]').forEach(b => b.onclick = () => go('edit:' + b.dataset.open));
  $$('[data-print]').forEach(b => b.onclick = () => window.open('/doc/' + b.dataset.print + '?print=1', '_blank'));
  $$('[data-dup]').forEach(b => b.onclick = async () => {
    try { const r = await post('duplicate', { from: b.dataset.dup });
      toast('Copied to ' + r.number); go('edit:' + r.id);
    } catch (e) { toast(e.message, true); }
  });
  $$('[data-conv]').forEach(sel => sel.onchange = async () => {
    if (!sel.value) return;
    try {
      const r = await post('convert', { from: sel.dataset.conv, to: sel.value });
      toast('Created ' + r.number); go('edit:' + r.id);
    } catch (e) { toast(e.message, true); sel.value = ''; }
  });
  $$('[data-del]').forEach(b => b.onclick = async () => {
    if (!confirm('Delete this document permanently?')) return;
    await del('docs/' + b.dataset.del); toast('Document deleted'); go(S.view);
  });
}

async function viewDocs(m) {
  const all = await api('docs');
  m.innerHTML = `<h1>All Documents</h1><p class="sub">${all.length} document(s)</p>
    <div class="row" style="margin-bottom:14px">
      <input id="q" placeholder="Search number, customer or subject…" style="width:320px">
      <select id="ft" style="width:180px"><option value="">All types</option>
        ${Object.entries(TYPE).map(([k, v]) => `<option value="${k}">${v.en}</option>`).join('')}</select>
      <select id="fs" style="width:160px"><option value="">Any status</option>
        ${STATUS.map(s => `<option value="${s}">${s}</option>`).join('')}</select>
    </div>
    <div id="dt"></div>`;
  const draw = () => {
    const q = $('#q').value, t = $('#ft').value, st = $('#fs').value;
    const rows = all.filter(d => (!t || d.doc_type === t) &&
      (!st || (d.status || 'draft') === st) &&
      hit(q, d.number, d.customer_name, d.subject));
    $('#dt').innerHTML = docTable(rows); wireDocTable();
  };
  $('#q').oninput = draw; $('#ft').onchange = draw; $('#fs').onchange = draw;
  draw();
}

/* ===================== document editor ===================== */
let D = null;

function setQR(dataUrl) {
  if (!D) return;
  D.extra.qr_image = dataUrl || '';
  const z = $('[data-qrzone]'); if (!z) return;
  z.innerHTML = dataUrl
    ? `<img src="${dataUrl}" alt="QR">`
    : '<span>Paste an image here (Ctrl + V), or choose a file</span>';
  const c = $('#qrclear'); if (c) c.style.display = dataUrl ? '' : 'none';
}

async function viewDoc(m, type, id) {
  [S.items, S.customers] = await Promise.all([api('items'), api('customers')]);
  if (id) {
    const got = await api('docs/' + id);
    D = { ...got.doc, lines: got.lines, extra: JSON.parse(got.doc.extra_json || '{}') };
  } else {
    D = {
      doc_type: type, number: '', doc_date: today(), customer_id: '', subject: '', subject_ar: '',
      ref_quote: '', po_no: '', valid_until: ['QT', 'PI'].includes(type) ? addDays(30) : '',
      due_date: '', vat_rate: S.settings.vat_rate || '15', discount_pct: '0',
      status: 'draft', notes: '',
      terms: S.settings['terms_' + type] || S.settings.terms_default || '',
      lines: [], extra: {},
    };
  }
  const t = TYPE[D.doc_type];
  setNav(id ? 'docs' : 'new:' + D.doc_type);
  const conv = CONVERT[D.doc_type] || [];

  m.innerHTML = `
    <h1>${id ? 'Edit ' : 'New '}${t.en} <span class="ar">${t.ar}</span></h1>
    <p class="sub">${D.number ? 'Document ' + esc(D.number) : 'The number is assigned when you save.'}</p>
    ${D.extra.portal_response ? (() => { const r = D.extra.portal_response;
      const L = { approved: ['Approved by the customer', 'good'], rejected: ['Rejected by the customer', 'bad'], on_hold: ['Put on hold by the customer', 'warn'], revise: ['Customer asked for a revision', 'warn'] }[r.status] || [r.status, 'warn'];
      return `<div class="banner ${L[1] === 'good' ? 'good' : 'warn'}" style="margin-bottom:14px"><b>${esc(L[0])}</b> in the portal · ${esc(r.by || '')} · ${esc(new Date(r.at).toLocaleString('en-GB'))}
        ${r.po_no ? ' · PO <b>' + esc(r.po_no) + '</b>' : ''}${r.reason ? '<br>“' + esc(r.reason) + '”' : ''}
        ${r.status === 'approved' && conv.includes('INV') ? '<br>Next: <b>Convert to… → VAT invoice</b> below, then set the invoice status to <b>sent</b> to send it to the customer.' : ''}
        ${r.status === 'revise' ? '<br>Next: change the lines, then use <b>Duplicate</b> (a new number) or save this one, and send it again.' : ''}</div>`; })() : ''}

    <div class="card">
      <div class="grid g4">
        <div><label for="cust">Customer</label><select id="cust">${custOptions(D.customer_id)}</select></div>
        <div><label>Date</label><input type="date" id="doc_date" value="${esc(D.doc_date)}"></div>
        ${['QT', 'PI'].includes(D.doc_type) ? `<div><label>Valid Until</label><input type="date" id="valid_until" value="${esc(D.valid_until)}"></div>` : ''}
        ${D.doc_type === 'INV' ? `<div><label>Due Date</label><input type="date" id="due_date" value="${esc(D.due_date)}"></div>` : ''}
        <div><label>Status</label><select id="status">
          ${STATUS.map(s => `<option ${((D.status || 'draft') === s) ? 'selected' : ''}>${s}</option>`).join('')}
        </select></div>
        <div><label>Quote Ref.</label><input id="ref_quote" value="${esc(D.ref_quote)}" placeholder="QT/26/0001"></div>
        <div><label>P.O. Number</label><input id="po_no" value="${esc(D.po_no)}"></div>
        ${D.doc_type === 'DN' ? `<div><label>Delivery Location</label><input id="x_delivery_location" value="${esc(D.extra.delivery_location || '')}"></div>` : ''}
        ${D.doc_type === 'RC' ? `
          <div><label>Amount Received (SAR)</label><input id="x_paid_amount" type="number" step="0.01" value="${esc(D.extra.paid_amount || '')}"></div>
          <div><label>Payment Method</label><select id="x_payment_method">
            ${['Bank Transfer', 'Cheque', 'Cash', 'Card', 'STC Pay'].map(o =>
              `<option ${D.extra.payment_method === o ? 'selected' : ''}>${o}</option>`).join('')}</select></div>
          <div><label>Against Invoice</label><input id="x_against_doc" value="${esc(D.extra.against_doc || '')}"></div>
          <div><label>Reference / Cheque No.</label><input id="x_payment_ref" value="${esc(D.extra.payment_ref || '')}"></div>` : ''}
      </div>
      <div class="grid g2" style="margin-top:12px">
        <div><label>Subject</label><input id="subject" value="${esc(D.subject)}" placeholder="Villa IPCCTV"></div>
        <div class="arwrap"><label>Subject (Arabic)</label>
          <button class="mini" id="trsub" style="position:absolute;right:0;top:0">Translate</button>
          <input class="ar" id="subject_ar" value="${esc(D.subject_ar)}"></div>
      </div>
    </div>

    <h2>Items &amp; Services</h2>
    <div id="lines"></div>
    <div class="row" style="margin-bottom:16px">
      <button class="btn alt sm" id="addline">+ Add line</button>
      <select id="pick" style="width:420px" aria-label="Add from Items &amp; Services"><option value=""></option>
        ${S.items.map(i => refOption('items', { ...i, __label: i.part_no + ' — ' + i.name }, false)).join('')}
      </select>
    </div>

    ${t.priced ? `<div class="card"><div class="row">
      <div style="width:150px"><label>Discount %</label>
        <input id="discount_pct" type="number" step="0.01" value="${esc(D.discount_pct || 0)}"></div>
      <div style="width:150px"><label>Default VAT %</label>
        <input id="vat_rate" type="number" step="0.01" value="${esc(D.vat_rate)}"></div>
      <div class="totbox" id="tot"></div></div></div>` : ''}

    <div class="card">
      <h2 style="margin-top:0">ZATCA QR</h2>
      <div class="row" style="align-items:flex-start">
        <div class="qrzone" data-qrzone tabindex="0"></div>
        <div style="flex:1 1 220px">
          <div class="row">
            <input type="file" id="qrfile" accept="image/*" style="width:230px">
            <button class="btn alt sm" id="qrclear" style="display:none">Remove</button>
          </div>
          <div class="hint">Generate the QR in your ZATCA portal or any QR tool, then paste it here
            with <b>Ctrl + V</b> or pick the image file. It prints inside the box on the document.
            Leave it empty and the box still prints, ready to stick a code onto.
            A default for every invoice can be set in Settings.</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="grid g2">
        <div><label>Terms &amp; Conditions</label><textarea id="terms" rows="4">${esc(D.terms)}</textarea></div>
        <div><label>Notes</label><textarea id="notes" rows="4">${esc(D.notes)}</textarea></div>
      </div>
    </div>

    <div class="row">
      <button class="btn gold need-write" id="save">${id ? 'Save changes' : 'Save ' + t.en}</button>
      <button class="btn alt need-write" id="saveprint">Save &amp; print</button>
      ${['QT', 'INV', 'PI', 'DN'].includes(D.doc_type) && (D.status || 'draft') === 'draft' ? `<button class="btn alt need-write" id="sendcust" data-icon="mail"
        title="Marks it sent: the customer gets it by email and in the portal${D.doc_type === 'QT' ? ', where they can approve, reject, hold or ask for a revision' : ''}">Send to customer</button>` : ''}
      ${id ? `<button class="btn alt" id="preview">Preview</button>
        <button class="btn alt need-write" id="dup">Duplicate</button>
        ${conv.length ? `<select id="convsel" class="need-write" style="width:190px">
          <option value="">Convert to…</option>
          ${conv.map(x => `<option value="${x}">${TYPE[x].en}</option>`).join('')}</select>` : ''}` : ''}
      <button class="btn danger right" id="cancel">Back to list</button>
    </div>`;

  renderLines();
  setQR(D.extra.qr_image || '');
  combo($('#cust'), { noun: 'customer', placeholder: 'Type a customer name…',
    onAdd: can('write') ? (text) => quickAdd('customers', text) : null });
  combo($('#pick'), { noun: 'item', placeholder: 'Add from Items & Services — type part no. or name…',
    onAdd: can('write') ? (text) => quickAdd('items', text) : null });

  $('#addline').onclick = () => {
    D.lines.push(blankLine()); renderLines();
    const last = $(`#lines .line[data-i="${D.lines.length - 1}"]`);
    if (last) $('[data-f="part_no"]', last).focus();
  };
  $('#pick').onchange = (e) => {
    const it = S.items.find(i => i.id === e.target.value);
    if (it) {
      D.lines.push({ item_id: it.id, part_no: it.part_no, name: it.name,
        description: it.description || '', description_ar: it.description_ar || '',
        qty: 1, uom: it.uom || '', rate: it.rate || 0,
        vat_rate: it.vat_rate || D.vat_rate || 15 });
      renderLines();
    }
    e.target.value = '';
  };
  $('#trsub').onclick = async () => {
    const v = $('#subject').value.trim(); if (!v) return;
    $('#subject_ar').value = (await post('translate', { text: v })).ar;
  };
  $('#qrfile').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { setQR(await imageToDataURL(f)); toast('QR image attached'); }
    catch (err) { toast(err.message, true); }
  };
  $('#qrclear').onclick = () => { setQR(''); $('#qrfile').value = ''; };
  if ($('#discount_pct')) $('#discount_pct').oninput = calcTotals;
  if ($('#vat_rate')) $('#vat_rate').oninput = calcTotals;
  $('#save').onclick = () => saveDoc(false);
  $('#saveprint').onclick = () => saveDoc(true);
  if ($('#sendcust')) $('#sendcust').onclick = async () => {
    if (!$('#cust').value) return toast('Choose the customer first', true);
    if (!confirm('Send ' + (D.number || 'this ' + t.en.toLowerCase()) + ' to the customer? It is marked "sent", emailed to them and shown in their portal.')) return;
    $('#status').value = 'sent';
    await saveDoc(false);
  };
  if ($('#preview')) $('#preview').onclick = () => window.open('/doc/' + D.id, '_blank');
  if ($('#dup')) $('#dup').onclick = async () => {
    const r = await post('duplicate', { from: D.id });
    toast('Copied to ' + r.number); go('edit:' + r.id);
  };
  if ($('#convsel')) $('#convsel').onchange = async (e) => {
    if (!e.target.value) return;
    try {
      const r = await post('convert', { from: D.id, to: e.target.value });
      toast('Created ' + r.number); go('edit:' + r.id);
    } catch (err) { toast(err.message, true); }
  };
  $('#cancel').onclick = () => go('docs');
  calcTotals();
}

const blankLine = () => ({ item_id: '', part_no: '', name: '', description: '',
  description_ar: '', qty: 1, uom: '', rate: 0, vat_rate: S.settings.vat_rate || 15 });

const custOptions = (sel) => '<option value=""></option>' +
  S.customers.map(c => refOption('customers', { ...c, __label: c.name }, c.id === sel)).join('');

function renderLines() {
  const priced = TYPE[D.doc_type].priced;
  const box = $('#lines');
  if (!D.lines.length) {
    box.innerHTML = '<div class="empty">No lines yet — add one below.</div>';
    calcTotals(); return;
  }
  box.innerHTML = D.lines.map((l, i) => `
    <div class="line" data-i="${i}">
      <div class="line head">
        <div class="cbx"><label>Part No.</label>
          <input data-f="part_no" data-search value="${esc(l.part_no)}" autocomplete="off"
            placeholder="type to search…"><div class="cbxlist" hidden></div></div>
        <div class="cbx"><label>Item / Service name</label>
          <input data-f="name" data-search value="${esc(l.name)}" autocomplete="off"
            placeholder="type to search…"><div class="cbxlist" hidden></div></div>
        <div><label>Qty</label><input data-f="qty" type="number" step="0.01" value="${esc(l.qty)}"></div>
        <div><label>Unit</label><input data-f="uom" value="${esc(l.uom)}"></div>
        <div><label>Rate</label><input data-f="rate" type="number" step="0.01" value="${esc(l.rate)}" ${priced ? '' : 'disabled'}></div>
        <div><label>VAT %</label><input data-f="vat_rate" type="number" step="0.01" value="${esc(l.vat_rate)}" ${priced ? '' : 'disabled'}></div>
        <div><label>Amount</label><div class="amt" data-amt>${money((Number(l.qty) || 0) * (Number(l.rate) || 0))}</div></div>
        <div><button class="xbtn" data-rm title="Remove line">✕</button></div>
      </div>
      <div class="lrow2">
        <div><label>Description — printed under the item name</label>
          <textarea data-f="description" rows="2">${esc(l.description)}</textarea></div>
        <div class="arwrap"><label>Arabic description (auto)</label>
          <button class="mini" data-tr style="position:absolute;right:0;top:0">Re-translate</button>
          <textarea class="ar" data-f="description_ar" rows="2">${esc(l.description_ar)}</textarea>
          <div class="cov" data-cov></div></div>
      </div>
    </div>`).join('');

  $$('#lines .line[data-i]').forEach(el => {
    const i = +el.dataset.i;
    $$('[data-f]', el).forEach(inp => {
      inp.oninput = () => {
        D.lines[i][inp.dataset.f] = inp.value;
        if (inp.dataset.f === 'qty' || inp.dataset.f === 'rate') {
          $('[data-amt]', el).textContent = money((Number(D.lines[i].qty) || 0) * (Number(D.lines[i].rate) || 0));
          calcTotals();
        }
        if (inp.dataset.f === 'vat_rate') calcTotals();
      };
      if (inp.dataset.f === 'description') inp.onblur = () => autoTranslate(i, el, false);
    });
    $('[data-rm]', el).onclick = () => { D.lines.splice(i, 1); renderLines(); };
    $('[data-tr]', el).onclick = () => autoTranslate(i, el, true);
    $$('[data-search]', el).forEach(inp => wireSearch(inp, i, el));
    wireKeys(el, i);
  });
  calcTotals();
}

/* ---- searchable item index -------------------------------------------
   Matches on every word typed, against part number, name, description and
   the Arabic description, so "cisco switch" or "camera 8mp" both land. */
function searchItems(q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return S.items.slice(0, 12);
  return S.items.filter(it => {
    const hay = [it.part_no, it.name, it.description, it.description_ar, it.uom]
      .join(' ').toLowerCase();
    return words.every(w => hay.includes(w));
  }).slice(0, 12);
}

function applyItem(i, el, it) {
  Object.assign(D.lines[i], {
    item_id: it.id, part_no: it.part_no, name: it.name,
    description: it.description || '', description_ar: it.description_ar || '',
    uom: it.uom || '', rate: it.rate || 0,
    vat_rate: it.vat_rate || D.vat_rate || 15,
  });
  const set = (f, v) => { const n = $(`[data-f="${f}"]`, el); if (n) n.value = v; };
  set('part_no', it.part_no); set('name', it.name);
  set('description', it.description || ''); set('description_ar', it.description_ar || '');
  set('uom', it.uom || ''); set('rate', it.rate || 0);
  set('vat_rate', it.vat_rate || D.vat_rate || 15);
  $('[data-amt]', el).textContent = money((Number(D.lines[i].qty) || 0) * (Number(it.rate) || 0));
  calcTotals();
}

function wireSearch(inp, i, el) {
  const list = inp.parentElement.querySelector('.cbxlist');
  let open = false, sel = -1, rows = [];

  const close = () => { list.hidden = true; open = false; sel = -1; };
  const addNew = async () => {
    const text = inp.value.trim(); close();
    const r = await quickAdd('items', text);
    if (!r) { inp.focus(); return; }
    applyItem(i, el, S.items.find(x => x.id === r.id) || r.row);
    const q = $('[data-f="qty"]', el); if (q) { q.focus(); q.select(); }
  };
  const draw = () => {
    rows = searchItems(inp.value);
    const text = inp.value.trim();
    const offerAdd = text && can('write') && !rows.some(it => [it.part_no, it.name].some(x => String(x || '').toLowerCase() === text.toLowerCase()));
    if (!rows.length && !offerAdd) { close(); return; }
    if (offerAdd) rows = rows.concat([{ __add: true }]);
    list.innerHTML = rows.map((it, n) => it.__add
      ? `<div class="cbxrow addrow${n === sel ? ' on' : ''}" data-n="${n}">${icon('plus')}Add <b>“${esc(text)}”</b> as a new item</div>`
      : `<div class="cbxrow${n === sel ? ' on' : ''}" data-n="${n}">
        ${it.photo_v ? `<img src="${esc(imgUrl('items', it, 'photo'))}" alt="" loading="lazy">` : ''}<span><b>${esc(it.part_no)}</b> ${esc(it.name)}
        <small>${esc((it.description || '').slice(0, 64))}</small></span>
      </div>`).join('');
    list.hidden = false; open = true;
    $$('.cbxrow', list).forEach(r => r.onmousedown = (e) => {
      e.preventDefault();
      const it = rows[+r.dataset.n];
      if (it.__add) { addNew(); return; }
      applyItem(i, el, it); close();
      const q = $('[data-f="qty"]', el); if (q) { q.focus(); q.select(); }
    });
  };
  const move = (d) => {
    if (!open) { draw(); return; }
    sel = (sel + d + rows.length) % rows.length;
    $$('.cbxrow', list).forEach((r, n) => r.classList.toggle('on', n === sel));
    const on = $('.cbxrow.on', list); if (on) on.scrollIntoView({ block: 'nearest' });
  };

  inp.addEventListener('input', draw);
  inp.addEventListener('focus', () => { if (inp.value.trim() === '') draw(); });
  inp.addEventListener('blur', () => setTimeout(close, 120));
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); close(); }
    else if (e.key === 'Enter' && open && sel >= 0) {
      e.preventDefault(); e.stopPropagation();
      if (rows[sel].__add) { addNew(); return; }
      applyItem(i, el, rows[sel]); close();
      const q = $('[data-f="qty"]', el); if (q) { q.focus(); q.select(); }
    }
  });
}

/* ---- Tab moves along the line, Enter jumps to the next item ---------- */
function wireKeys(el, i) {
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey) return;
    const list = e.target.parentElement && e.target.parentElement.querySelector('.cbxlist');
    if (list && !list.hidden) return;                 // the dropdown handles Enter
    e.preventDefault();
    if (i === D.lines.length - 1) {                   // last line: start a new one
      D.lines.push(blankLine());
      renderLines();
    }
    const next = $(`#lines .line[data-i="${i + 1}"]`);
    const first = next && $('[data-f="part_no"]', next);
    if (first) { first.focus(); first.select(); }
  });
}

async function autoTranslate(i, el, force) {
  const src = (D.lines[i].description || '').trim();
  const box = $('[data-f="description_ar"]', el);
  const cov = $('[data-cov]', el);
  if (!src) { if (force) { box.value = ''; D.lines[i].description_ar = ''; } return; }
  if (!force && box.value.trim()) return;            // never overwrite a human edit
  try {
    const r = await post('translate', { text: src });
    box.value = r.ar; D.lines[i].description_ar = r.ar;
    const pct = Math.round(r.coverage * 100);
    cov.textContent = pct >= 80
      ? 'Translated ' + pct + '% — check before printing.'
      : 'Only ' + pct + '% translated — edit it, then add the missing words to the Arabic Glossary.';
    cov.className = 'cov' + (pct >= 80 ? '' : ' warn');
  } catch (e) { toast(e.message, true); }
}

function calcTotals() {
  const el = $('#tot'); if (!el) return;
  let gross = 0;
  for (const l of D.lines) gross += (Number(l.qty) || 0) * (Number(l.rate) || 0);
  const dp = Number(($('#discount_pct') || {}).value) || 0;
  const disc = gross * dp / 100;
  let vat = 0;
  for (const l of D.lines) {
    const amt = (Number(l.qty) || 0) * (Number(l.rate) || 0);
    vat += (amt - disc * (gross ? amt / gross : 0)) * ((Number(l.vat_rate) || 0) / 100);
  }
  vat = Math.round(vat * 100) / 100;
  el.innerHTML = `<div><span>Subtotal</span><span>${money(gross)}</span></div>
    ${dp ? `<div><span>Discount (${dp}%)</span><span>-${money(disc)}</span></div>` : ''}
    <div><span>VAT</span><span>${money(vat)}</span></div>
    <div><span>Total</span><span>SAR ${money(Math.round((gross - disc + vat) * 100) / 100)}</span></div>`;
}

async function saveDoc(andPrint) {
  const g = (id) => { const e = $('#' + id); return e ? e.value : ''; };
  if (!g('cust')) return toast('Pick a customer first', true);
  if (!D.lines.length && D.doc_type !== 'RC') return toast('Add at least one line', true);

  const extra = { ...D.extra };
  $$('[id^="x_"]').forEach(e => extra[e.id.slice(2)] = e.value);

  try {
    const saved = await post('docs', {
      id: D.id, doc_type: D.doc_type, number: D.number,
      customer_id: g('cust'), doc_date: g('doc_date'),
      valid_until: g('valid_until'), due_date: g('due_date'),
      ref_quote: g('ref_quote'), po_no: g('po_no'), status: g('status'),
      subject: g('subject'), subject_ar: g('subject_ar'),
      vat_rate: g('vat_rate') || D.vat_rate, discount_pct: g('discount_pct') || '0',
      terms: g('terms'), notes: g('notes'),
      extra, created_at: D.created_at, lines: D.lines,
    });
    toast(TYPE[D.doc_type].en + ' ' + saved.number + ' saved');
    if (andPrint) window.open('/doc/' + saved.id + '?print=1', '_blank');
    go('edit:' + saved.id);
  } catch (e) { toast(e.message, true); }
}

/* ===================== items ===================== */
let editItem = null;

async function viewItems(m) {
  S.items = await api('items');
  const e = editItem || {};
  m.innerHTML = `
    <h1>Items &amp; Services</h1>
    <p class="sub">Every item carries a part number. The Arabic description is filled in automatically and stays editable.</p>
    <div class="card need-write"><h2 style="margin-top:0">${editItem ? 'Edit ' + esc(e.part_no) : 'Add item or service'}</h2>
      <div class="withpic"><div id="i_photo"></div><div>
      <div class="grid g4">
        <div><label>Part Number *</label><input id="i_part" value="${esc(e.part_no || '')}" placeholder="HIK-2CD2T83G2-4I"></div>
        <div><label>Name *</label><input id="i_name" value="${esc(e.name || '')}" placeholder="8 MP Bullet Network Camera"></div>
        <div><label>Kind</label><select id="i_kind">
          <option value="item" ${e.kind === 'item' ? 'selected' : ''}>Item</option>
          <option value="service" ${e.kind === 'service' ? 'selected' : ''}>Service</option></select></div>
        <div><label>Unit</label><input id="i_uom" value="${esc(e.uom || '')}" placeholder="Nos / Roll / Lot"></div>
        <div><label>Rate (SAR)</label><input id="i_rate" type="number" step="0.01" value="${esc(e.rate || 0)}"></div>
        <div><label>VAT %</label><input id="i_vat" type="number" step="0.01" value="${esc(e.vat_rate || S.settings.vat_rate || 15)}"></div>
      </div>
      <div class="grid g2" style="margin-top:12px">
        <div><label>Description</label><textarea id="i_desc" rows="3">${esc(e.description || '')}</textarea></div>
        <div class="arwrap"><label>Arabic description</label>
          <button class="mini" id="i_tr" style="position:absolute;right:0;top:0">Translate</button>
          <textarea id="i_desc_ar" class="ar" rows="3">${esc(e.description_ar || '')}</textarea></div>
      </div></div></div>
      <div class="row" style="margin-top:12px">
        <button class="btn gold" id="i_save">${editItem ? 'Save changes' : 'Save item'}</button>
        ${editItem ? '<button class="btn alt" id="i_cancel">Cancel</button>' : ''}
      </div>
    </div>
    <div class="row" style="margin-bottom:12px">
      <input id="iq" placeholder="Search part number, name or description…" style="width:340px">
      <button class="btn alt sm need-settings" id="i_retr">Re-translate all Arabic</button>
      <span class="right hint">${S.items.length} item(s)</span></div>
    <div id="itab"></div>`;

  const draw = () => {
    const q = $('#iq').value;
    const rows = S.items.filter(i => hit(q, i.part_no, i.name, i.description, i.description_ar));
    $('#itab').innerHTML = rows.length ? `<table class="list"><thead><tr>
        <th>Part No.</th><th>Name</th><th>Description</th><th>Arabic</th>
        <th>Unit</th><th class="num">Rate</th><th class="num">VAT%</th><th></th></tr></thead><tbody>
      ${rows.map(i => `<tr>
        <td><span class="namecell">${avatar(imgUrl('items', i, 'photo'), i.name, 'sq')}<b>${esc(i.part_no)}</b></span></td><td>${esc(i.name)}</td>
        <td>${esc(i.description)}</td><td class="ar">${esc(i.description_ar)}</td>
        <td>${esc(i.uom)}</td><td class="num">${money(i.rate)}</td><td class="num">${esc(i.vat_rate)}</td>
        <td class="row"><button class="mini need-write" data-ei="${esc(i.id)}">Edit</button>
          <button class="mini need-delete" data-di="${esc(i.id)}">Delete</button></td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">No matching items.</div>';
    $$('[data-ei]').forEach(b => b.onclick = () => {
      editItem = S.items.find(x => x.id === b.dataset.ei); go('items');
    });
    $$('[data-di]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this item?')) return;
      await del('items/' + b.dataset.di); toast('Item deleted'); editItem = null; go('items');
    });
  };
  $('#iq').oninput = draw; draw();
  const getPhoto = imagePicker($('#i_photo'), imgUrl('items', e, 'photo'), 'Photo');
  $('#i_retr').onclick = async () => {
    if (!confirm('Re-translate the Arabic description of every item?\n\nThis replaces the Arabic text you have now, including any you edited by hand.')) return;
    toast('Translating…');
    try {
      const r = await post('retranslate', {});
      toast(r.failed
        ? r.done + ' translated, ' + r.failed + ' failed — ' + r.error
        : r.done + ' of ' + r.total + ' item descriptions translated', !!r.failed);
      go('items');
    } catch (e) { toast(e.message, true); }
  };

  $('#i_tr').onclick = async () => {
    const v = $('#i_desc').value.trim(); if (!v) return;
    $('#i_desc_ar').value = (await post('translate', { text: v })).ar;
  };
  $('#i_desc').onblur = async () => {
    const v = $('#i_desc').value.trim();
    if (v && !$('#i_desc_ar').value.trim()) $('#i_desc_ar').value = (await post('translate', { text: v })).ar;
  };
  if ($('#i_cancel')) $('#i_cancel').onclick = () => { editItem = null; go('items'); };
  $('#i_save').onclick = async () => {
    try {
      await post('items', {
        id: editItem ? editItem.id : undefined,
        created_at: editItem ? editItem.created_at : undefined,
        part_no: $('#i_part').value.trim(), name: $('#i_name').value.trim(),
        kind: $('#i_kind').value, uom: $('#i_uom').value, rate: $('#i_rate').value,
        vat_rate: $('#i_vat').value, description: $('#i_desc').value,
        description_ar: $('#i_desc_ar').value,
        photo: getPhoto(),
      });
      toast(editItem ? 'Item updated' : 'Item saved'); editItem = null; go('items');
    } catch (err) { toast(err.message, true); }
  };
}

/* ===================== customers ===================== */
let editCust = null;

async function viewCustomers(m) {
  S.customers = await api('customers');
  const e = editCust || {};
  const f = (id, label, val, cls) => `<div><label>${label}</label>
    <input id="c_${id}" class="${cls || ''}" value="${esc(val || '')}"></div>`;
  m.innerHTML = `
    <h1>Customers</h1><p class="sub">Used for Bill To / Submitted To on every document.</p>
    <div class="card need-write"><h2 style="margin-top:0">${editCust ? 'Edit ' + esc(e.name) : 'Add customer'}</h2>
      <div class="withpic"><div id="c_logo"></div>
      <div class="grid g3">
        ${f('name', 'Name *', e.name)}
        ${f('name_ar', 'Name (Arabic)', e.name_ar, 'ar')}
        ${f('trn', 'VAT / TRN', e.trn)}
        ${f('a1', 'Address line 1', e.address1)}
        ${f('a2', 'Address line 2', e.address2)}
        ${f('city', 'City', e.city === undefined ? 'Jeddah' : e.city)}
        ${f('country', 'Country', e.country === undefined ? 'Saudi Arabia' : e.country)}
        ${f('contact', 'Contact person', e.contact)}
        ${f('phone', 'Phone', e.phone)}
        ${f('email', 'Email', e.email)}
      </div></div>
      <div class="row" style="margin-top:12px">
        <button class="btn gold" id="c_save">${editCust ? 'Save changes' : 'Save customer'}</button>
        ${editCust ? '<button class="btn alt" id="c_cancel">Cancel</button>' : ''}
      </div>
    </div>
    <div class="row" style="margin-bottom:12px">
      <input id="cq" placeholder="Search name, city or TRN…" style="width:320px">
      <span class="right hint">${S.customers.length} customer(s)</span></div>
    <div id="ctab"></div>`;

  const draw = () => {
    const q = $('#cq').value;
    const rows = S.customers.filter(c => hit(q, c.name, c.city, c.trn, c.contact));
    $('#ctab').innerHTML = rows.length ? `<table class="list"><thead><tr>
        <th>Name</th><th>City</th><th>TRN</th><th>Contact</th><th>Phone</th><th></th></tr></thead><tbody>
      ${rows.map(c => `<tr><td><span class="namecell">${avatar(imgUrl('customers', c, 'logo'), c.name)}<b>${esc(c.name)}</b></span></td><td>${esc(c.city)}</td>
        <td>${esc(c.trn)}</td><td>${esc(c.contact)}</td><td>${esc(c.phone)}</td>
        <td class="row"><button class="mini need-write" data-ec="${esc(c.id)}">Edit</button>
          <button class="mini need-delete" data-dc="${esc(c.id)}">Delete</button></td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">No matching customers.</div>';
    $$('[data-ec]').forEach(b => b.onclick = () => {
      editCust = S.customers.find(x => x.id === b.dataset.ec); go('customers');
    });
    $$('[data-dc]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this customer?')) return;
      await del('customers/' + b.dataset.dc); toast('Customer deleted'); editCust = null; go('customers');
    });
  };
  $('#cq').oninput = draw; draw();
  const getLogo = imagePicker($('#c_logo'), imgUrl('customers', e, 'logo'), 'Logo / photo');

  if ($('#c_cancel')) $('#c_cancel').onclick = () => { editCust = null; go('customers'); };
  $('#c_save').onclick = async () => {
    try {
      await post('customers', {
        id: editCust ? editCust.id : undefined,
        created_at: editCust ? editCust.created_at : undefined,
        name: $('#c_name').value.trim(), name_ar: $('#c_name_ar').value,
        trn: $('#c_trn').value, address1: $('#c_a1').value, address2: $('#c_a2').value,
        city: $('#c_city').value, country: $('#c_country').value,
        contact: $('#c_contact').value, phone: $('#c_phone').value, email: $('#c_email').value,
        logo: getLogo(),
      });
      toast(editCust ? 'Customer updated' : 'Customer saved'); editCust = null; go('customers');
    } catch (err) { toast(err.message, true); }
  };
}

/* ===================== glossary ===================== */
async function viewGlossary(m) {
  const g = await api('glossary');
  m.innerHTML = `
    <h1>Arabic Glossary</h1>
    <p class="sub">The translator works from a built-in dictionary plus the terms you add here.
      Anything you add wins over the built-in word, so corrections stick for every future document.</p>
    <div class="card need-write"><div class="grid g3">
      <div><label>English word or phrase</label><input id="g_en" placeholder="thermal camera"></div>
      <div><label>Arabic</label><input id="g_ar" class="ar" placeholder="كاميرا حرارية"></div>
      <div style="align-self:end"><button class="btn gold" id="g_save">Add to glossary</button></div>
    </div><div class="hint">Add whole phrases as well as single words — longer phrases are matched first.</div></div>
    <h2>${g.length} saved term(s)</h2>
    ${g.length ? `<table class="list"><thead><tr><th>English</th><th>Arabic</th><th></th></tr></thead><tbody>
      ${g.map(x => `<tr><td>${esc(x.en)}</td><td class="ar">${esc(x.ar)}</td>
        <td><button class="mini need-write" data-dg="${esc(x.id)}">Delete</button></td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">No custom terms yet.</div>'}`;
  $('#g_save').onclick = async () => {
    try {
      await post('glossary', { en: $('#g_en').value.trim(), ar: $('#g_ar').value.trim() });
      toast('Term added'); go('glossary');
    } catch (e) { toast(e.message, true); }
  };
  $$('[data-dg]').forEach(b => b.onclick = async () => {
    await del('glossary/' + b.dataset.dg); toast('Term removed'); go('glossary');
  });
}

/* ===================== settings ===================== */
async function viewSettings(m) {
  const s = await api('settings'); S.settings = s;
  const f = (id, label, cls, ph) => `<div><label>${label}</label>
    <input id="s_${id}" class="${cls || ''}" value="${esc(s[id] || '')}" autocomplete="off"${ph ? ` placeholder="${esc(ph)}"` : ''}></div>`;
  const pw = (id, label, ph) => `<div><label>${label}</label>
    <input id="s_${id}" type="password" value="${esc(s[id] || '')}" autocomplete="new-password" placeholder="${esc(ph || '')}"></div>`;
  const color = (id, label, def) => `<div><label>${label}</label>
    <input type="color" id="s_${id}" value="${esc(/^#[0-9a-f]{6}$/i.test(s[id] || '') ? s[id] : def)}"></div>`;
  m.innerHTML = `
    <div class="crumb"><b>${esc(S.boot.company.name)}</b> · company database ${esc(S.boot.company.storage)}</div>
    <h1>Settings</h1><p class="sub">These belong to this company only. They print on the letterhead and footer of every document.</p>
    <div class="card"><h2>Company</h2><div class="grid g2">
      ${f('company_en', 'Company name (English)')}
      ${f('company_ar', 'Company name (Arabic)', 'ar')}
      ${f('address_en', 'Footer address line (English)')}
      ${f('address_ar', 'Footer address line (Arabic)', 'ar')}
      ${f('phone1', 'Phone 1')}${f('phone2', 'Phone 2')}
      ${f('email', 'Email')}${f('website', 'Website')}
      ${f('vat_no', 'VAT number')}${f('cr_no', 'CR number')}
      ${f('vat_rate', 'Default VAT %')}
    </div></div>

    <div class="card"><h2>Branding</h2>
      <div class="row" style="align-items:flex-start">
        <div class="blogobox wide" id="slogo">${s.logo_image
          ? `<img src="${esc(s.logo_image.startsWith('data:') ? s.logo_image : s.logo_image)}" alt="Logo">` : '<span>No logo — the company name prints instead</span>'}</div>
        <div style="flex:1 1 240px">
          <label>Letterhead logo</label>
          <div class="row"><input type="file" id="slogofile" accept="image/*" style="width:230px">
            <button class="btn alt sm" id="slogoclear">Remove</button></div>
          <div class="hint">Printed at the top left of every page. A wide PNG with a transparent background works best.</div>
        </div>
      </div>
      <div class="grid g3" style="margin-top:14px">
        ${color('doc_title_color', 'Document title colour', '#1E8F2A')}
        ${color('doc_accent_color', 'Accent rule colour', '#27BB36')}
        ${color('doc_ink_color', 'Text and frame colour', '#1B1F1C')}
      </div>
      <div class="hint">Each company prints in its own colours. Open any document's Preview to see the result.</div>
    </div>

    <div class="card"><h2>Email &amp; customer notifications</h2>
      <p class="hint" style="margin-top:0">Portal tickets are emailed to the support mailbox, and the customer gets an automatic reply with the ticket number.
      Staff replies, resolved tickets, and quotations or invoices you issue (status <b>sent</b>) are emailed to the customer and shown under the bell in their portal.
      When a customer approves, rejects, holds or asks to revise a quotation, the support mailbox and the bell here are told. Every email is kept in Company → Email log.</p>
      <div class="grid g3">
        ${f('support_email', 'Support mailbox (receives tickets and replies)', '', s.email ? 'empty = ' + s.email : 'e.g. support@yourcompany.com')}
        <div><label>Send emails</label><select id="s_mail_notify"><option value="1" ${s.mail_notify !== '0' ? 'selected' : ''}>On</option><option value="0" ${s.mail_notify === '0' ? 'selected' : ''}>Off (portal notifications only)</option></select></div>
        <div><label>Status</label><div id="mailst" class="hint" style="margin:8px 0 0">Checking…</div></div>
      </div>
      <h3 style="margin:16px 0 4px;font-size:14px">This company's mail server</h3>
      <div class="hint" style="margin-top:0">Emails leave from this company's own account and sender address. Nothing is shared with other companies on SOP.</div>
      <div class="grid g3" style="margin-top:8px">
        <div><label>Send through</label><select id="s_mail_server">
          <option value="">Not set up (emails are only logged)</option>
          <option value="resend">Resend (API key)</option>
          <option value="smtp">SMTP (Microsoft 365, Google Workspace, your host…)</option>
          <option value="platform" id="mailplat" hidden>Platform mail server (SOP provider)</option>
        </select></div>
        ${f('mail_from', 'Sender', '', (s.company_en || 'Company') + ' Support <support@yourcompany.com>')}
      </div>
      <div class="grid g3 mailgrp" data-m="resend" style="margin-top:8px">${pw('mail_resend_key', 'Resend API key', 're_…')}
        <div class="hint" style="align-self:end">The sender's domain must be verified in your Resend account.</div></div>
      <div class="grid g3 mailgrp" data-m="smtp" style="margin-top:8px">
        ${f('mail_smtp_host', 'SMTP server', '', 'smtp.office365.com')}${f('mail_smtp_port', 'Port (587 STARTTLS / 465 TLS)', '', '587')}
        ${f('mail_smtp_user', 'User name')}${pw('mail_smtp_pass', 'Password / app password')}</div>
      <div class="hint">Keys and passwords are stored in this company's own database and never shown again in full. Save settings, then send a test.</div>
      <div class="row" style="margin-top:10px"><button class="btn alt sm" id="mailtest" data-icon="mail">Send a test email to the support mailbox</button></div>
    </div>

    <div class="card"><h2>Bank details</h2><div class="grid g2">
      ${f('bank_name', 'Bank name')}${f('bank_account', 'Bank account number')}
      ${f('bank_iban', 'IBAN')}${f('bank_swift', 'SWIFT / BIC code')}
    </div>
    <div class="row" style="margin-top:14px;align-items:flex-start">
      <div class="blogobox" id="sbl">${s.bank_logo
        ? `<img src="${esc(s.bank_logo)}" alt="Bank logo">` : '<span>No bank logo</span>'}</div>
      <div style="flex:1 1 220px">
        <label>Bank logo</label>
        <div class="row"><input type="file" id="sblfile" accept="image/*" style="width:230px">
          <button class="btn alt sm" id="sblclear">Remove</button></div>
        <div class="hint">Printed in the Bank Details panel next to the totals.</div>
      </div>
    </div></div>

    <div class="card"><h2>Default ZATCA QR</h2>
      <div class="row" style="align-items:flex-start">
        <div class="qrzone" id="sqr">${s.qr_default_image
          ? `<img src="${esc(s.qr_default_image)}" alt="QR">`
          : '<span>No default set</span>'}</div>
        <div style="flex:1 1 220px">
          <div class="row"><input type="file" id="sqrfile" accept="image/*" style="width:230px">
            <button class="btn alt sm" id="sqrclear">Remove</button></div>
          <div class="hint">Used on any invoice that has no QR of its own. A QR attached to a single
            document always wins. Leave both empty and the box prints blank, ready to stick a code onto.</div>
        </div></div></div>

    <div class="card"><h2>Automatic Arabic translation</h2>
      <div class="grid g3">
        <div><label>Engine</label><select id="s_mt_provider">
          <option value="dictionary" ${(s.mt_provider||'dictionary')==='dictionary'?'selected':''}>Offline dictionary — no internet, rough</option>
          <option value="google" ${s.mt_provider==='google'?'selected':''}>Google Cloud Translation</option>
          <option value="deepl" ${s.mt_provider==='deepl'?'selected':''}>DeepL</option>
        </select></div>
        <div><label>API key</label><input id="s_mt_api_key" type="password" value="${esc(s.mt_api_key||'')}" placeholder="paste your key"></div>
        <div style="align-self:end"><button class="btn alt" id="mt_test">Test the connection</button></div>
      </div>
      <div class="hint" id="mt_msg">Save the key first, then test. Translations are cached in this company's
        database, so the same description is never charged twice. If the service is unreachable the offline
        dictionary is used instead. <b>Anything in the Arabic Glossary still overrides the engine.</b></div>
    </div>

    <div class="card"><h2>Numbering</h2>
      <div class="grid g3">${Object.keys(TYPE).map(k => f('series_' + k, TYPE[k].en)).join('')}</div>
      <div class="hint">Use <b>{YY}</b> or <b>{YYYY}</b> for the year and <b>{0000}</b> for the running number.
        Each type counts separately, restarts every year, and is numbered atomically by the database.</div></div>

    <div class="card"><h2>Default terms</h2><div class="grid g2">
      ${Object.keys(TYPE).map(k => `<div><label>${TYPE[k].en}</label>
        <textarea id="s_terms_${k}" rows="3">${esc(s['terms_' + k] || '')}</textarea></div>`).join('')}
    </div></div>

    ${can('backup') ? `<div class="card"><h2>Backup</h2>
      <div class="row"><a class="btn alt" href="/api/backup">Download this company's database</a></div>
      <div class="hint">Local installs download the company's own SQLite file; PostgreSQL installs download every
        table as JSON. Keep a copy somewhere safe.</div></div>` : ''}

    <div class="row"><button class="btn gold" id="s_save">Save settings</button></div>`;

  const imgSlot = (fileId, clearId, boxId, empty, maxPx, onSet) => {
    $('#' + fileId).onchange = async (e) => {
      const file = e.target.files[0]; if (!file) return;
      try {
        const url = await imageToDataURL(file, maxPx);
        onSet(url); $('#' + boxId).innerHTML = `<img src="${url}" alt="">`;
        toast('Image set — press Save settings');
      } catch (err) { toast(err.message, true); }
    };
    $('#' + clearId).onclick = () => {
      onSet(''); $('#' + boxId).innerHTML = '<span>' + empty + '</span>';
      $('#' + fileId).value = ''; toast('Cleared — press Save settings');
    };
  };
  const img = { logo_image: s.logo_image || '', bank_logo: s.bank_logo || '', qr_default_image: s.qr_default_image || '' };
  imgSlot('slogofile', 'slogoclear', 'slogo', 'No logo — the company name prints instead', 1400, v => img.logo_image = v);
  imgSlot('sblfile', 'sblclear', 'sbl', 'No bank logo', 420, v => img.bank_logo = v);
  imgSlot('sqrfile', 'sqrclear', 'sqr', 'No default set', 600, v => img.qr_default_image = v);

  const mailGroups = () => $$('.mailgrp').forEach(g => { g.hidden = g.dataset.m !== $('#s_mail_server').value; });
  $('#s_mail_server').onchange = mailGroups;
  const mailStatus = () => api('mail').then(r => {
    if (r.platform_allowed || r.mode === 'platform') $('#mailplat').hidden = false;
    $('#s_mail_server').value = r.mode || ''; mailGroups();
    $('#mailst').innerHTML = r.configured ? `<b style="color:var(--brand-d)">Set up</b> · ${esc(r.platform ? 'platform server' : r.via === 'smtp' ? 'SMTP' : 'Resend')}${r.from ? ' · from ' + esc(r.from) : ''}`
      : '<b style="color:var(--red)">Not set up</b> · ' + esc(r.problem || 'choose how this company sends email below.');
  }).catch(() => { $('#mailst').textContent = 'Unknown'; });
  if (s.mail_server === 'platform') $('#mailplat').hidden = false;
  $('#s_mail_server').value = s.mail_server || '';
  mailGroups(); mailStatus();
  $('#mailtest').onclick = async () => {
    try {
      const r = await post('mail/test', { to: $('#s_support_email').value });
      if (r.status === 'sent') toast('Test email sent to ' + r.to); else toast((r.status === 'not_configured' ? 'Not sent: ' : 'Failed: ') + (r.error || r.status), true);
    } catch (e) { toast(e.message, true); }
  };
  $('#mt_test').onclick = async () => {
    const box = $('#mt_msg');
    if ($('#s_mt_provider').value === 'dictionary') return toast('The offline dictionary needs no connection', true);
    box.textContent = 'Testing…';
    try {
      const r = await post('translate/test', {});
      box.innerHTML = r.ok
        ? 'Working. Sample: <b class="ar">' + esc(r.sample) + '</b>'
        : '<b style="color:var(--red)">Failed: ' + esc(r.error) + '</b>';
    } catch (e) { box.innerHTML = '<b style="color:var(--red)">' + esc(e.message) + '</b>'; }
  };
  $('#s_save').onclick = async () => {
    const body = { ...img };
    $$('input[id^="s_"],select[id^="s_"],textarea[id^="s_"]').forEach(e => { body[e.id.slice(2)] = e.value; });
    try {
      S.settings = await post('settings', body);
      toast('Settings saved');
      ['mail_resend_key', 'mail_smtp_pass'].forEach(k => { $('#s_' + k).value = S.settings[k] || ''; });
      mailStatus();
    } catch (e) { toast(e.message, true); }
  };
}

/* ===================== dialogs ===================== */
function dialog(html, wire) {
  const d = $('#dlg');
  $('#dlgbody').innerHTML = html;
  d.showModal();
  const close = () => d.close();
  $$('[data-close]', d).forEach(b => b.onclick = close);
  if (wire) wire(d, close);
  const first = $('input,select,textarea', d); if (first) first.focus();
  return close;
}

/* ===================== pictures of records ===================== */
/* customers.logo, items.photo and module image fields: lists carry a version stamp, the picture is a cached URL */
function imgUrl(table, row, field) {
  if (!row || !row.id) return '';
  const v = row[field + '_v'] || (row[field] === '1' ? String(row.updated_at || '1').replace(/\D/g, '').slice(-12) : '');
  if (row[field] && String(row[field]).startsWith('data:')) return row[field];
  return v ? '/files/img/' + table + '/' + row.id + '/' + field + '?v=' + encodeURIComponent(v) : '';
}
function avatar(url, name, cls) {
  const ini = String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '?';
  return url ? `<span class="ava ${cls || ''}"><img src="${esc(url)}" alt="" loading="lazy"></span>`
    : `<span class="ava ini ${cls || ''}" aria-hidden="true">${esc(ini)}</span>`;
}

/* a logo / photo chooser: click or drop a file, or paste with Ctrl+V. Returns get() → data URL, '' (removed) or undefined (unchanged) */
function imagePicker(host, current, label) {
  let val;
  const draw = (url) => {
    host.innerHTML = `<div class="logopick" tabindex="0" role="button" aria-label="${esc(label)}: choose a picture">
        ${url ? `<img src="${esc(url)}" alt="">` : `${icon('upload')}<span>${esc(label)}<small>Click, drop or paste</small></span>`}</div>
      ${url ? '<button type="button" class="mini" data-rmimg>Remove</button>' : ''}`;
    iconize(host);
    const box = $('.logopick', host);
    const take = async (file) => {
      if (!file) return;
      try { val = await photoToDataURL(file, 600, true); draw(val); } catch (err) { toast(err.message, true); }
    };
    const pick = () => { const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.onchange = () => take(inp.files[0]); inp.click(); };
    box.onclick = pick;
    box.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); } };
    box.ondragover = (ev) => { ev.preventDefault(); box.classList.add('over'); };
    box.ondragleave = () => box.classList.remove('over');
    box.ondrop = (ev) => { ev.preventDefault(); box.classList.remove('over'); take(ev.dataTransfer.files[0]); };
    box.onpaste = (ev) => { const f = [...(ev.clipboardData || {}).files || []].find(x => /^image\//.test(x.type)); if (f) { ev.preventDefault(); take(f); } };
    const rm = $('[data-rmimg]', host); if (rm) rm.onclick = () => { val = ''; draw(''); };
  };
  draw(current);
  return () => val;
}

/* ===================== type-to-search pickers ===================== */
/* Turns a <select> into a search box. The select stays in the page (hidden), so code that reads
   .value or listens for 'change' keeps working. opt.onAdd(text) → Promise<{id,label}|null> adds
   a "+ Add new …" choice; opt.noun names it. Options may carry data-img for a small logo. */
function combo(sel, opt = {}) {
  if (!sel || sel.dataset.combo) return;
  sel.dataset.combo = '1';
  const wrap = document.createElement('div');
  wrap.className = 'combo' + (sel.classList.contains('mini') ? ' mini' : '');
  if (sel.style.width) { wrap.style.width = sel.style.width; sel.style.width = ''; }
  const inp = document.createElement('input');
  inp.type = 'text'; inp.autocomplete = 'off'; inp.spellcheck = false;
  inp.placeholder = opt.placeholder || 'Type to search…';
  inp.setAttribute('role', 'combobox'); inp.setAttribute('aria-autocomplete', 'list'); inp.setAttribute('aria-expanded', 'false');
  if (sel.id) { inp.id = sel.id + '__q'; const lab = document.querySelector('label[for="' + sel.id + '"]'); if (lab) lab.htmlFor = inp.id; }
  const lab = sel.previousElementSibling && sel.previousElementSibling.tagName === 'LABEL' ? sel.previousElementSibling.textContent : (sel.getAttribute('aria-label') || '');
  if (lab) inp.setAttribute('aria-label', lab);
  if (sel.disabled) inp.disabled = true;
  const pic = document.createElement('span'); pic.className = 'combopic';
  const caret = document.createElement('button');
  caret.type = 'button'; caret.className = 'combocaret'; caret.tabIndex = -1; caret.setAttribute('aria-label', 'Show all');
  caret.innerHTML = icon('chevrondown');
  sel.parentNode.insertBefore(wrap, sel);
  wrap.append(pic, inp, caret, sel);
  sel.hidden = true; sel.tabIndex = -1;
  const lid = 'cl' + Math.random().toString(36).slice(2, 9);
  inp.setAttribute('aria-controls', lid);

  let list = null, rows = [], on = -1, typed = false;
  const choices = () => [...sel.options].filter(o => o.value !== '').map(o => ({ v: o.value, l: o.textContent, img: o.dataset.img || '', sub: o.dataset.sub || '' }));
  const show = () => {
    const o = sel.selectedOptions[0];
    inp.value = o && o.value ? o.textContent : '';
    const img = o && o.value && o.dataset.img;
    pic.innerHTML = img ? `<img src="${esc(img)}" alt="">` : '';
    wrap.classList.toggle('haspic', !!img);
    typed = false;
  };
  const onMove = (ev) => { if (!wrap.isConnected) close(); else if (!(ev && ev.target === list)) place(); };
  const close = () => {
    if (list) { list.remove(); list = null; window.removeEventListener('scroll', onMove, true); window.removeEventListener('resize', onMove); }
    inp.setAttribute('aria-expanded', 'false'); inp.removeAttribute('aria-activedescendant'); on = -1;
  };
  const place = () => {
    if (!list) return;
    const r = inp.getBoundingClientRect(), below = window.innerHeight - r.bottom;
    list.style.left = Math.max(4, Math.min(r.left - (wrap.classList.contains('haspic') ? 30 : 0), window.innerWidth - 340)) + 'px';
    list.style.minWidth = Math.max(r.width, 280) + 'px';
    if (below < 220 && r.top > below) { list.style.top = ''; list.style.bottom = (window.innerHeight - r.top + 4) + 'px'; list.style.maxHeight = Math.min(300, r.top - 12) + 'px'; }
    else { list.style.bottom = ''; list.style.top = (r.bottom + 4) + 'px'; list.style.maxHeight = Math.min(300, below - 12) + 'px'; }
  };
  const draw = () => {
    const q = typed ? inp.value.trim().toLowerCase() : '';
    const words = q.split(/\s+/).filter(Boolean);
    const all = choices();
    rows = all.filter(o => words.every(w => (o.l + ' ' + o.sub).toLowerCase().includes(w)));
    rows.sort((a, b) => (b.l.toLowerCase().startsWith(q) ? 1 : 0) - (a.l.toLowerCase().startsWith(q) ? 1 : 0));
    rows = rows.slice(0, 100);
    const text = typed ? inp.value.trim() : '';
    if (opt.onAdd && !all.some(o => o.l.toLowerCase() === text.toLowerCase() && text)) rows.push({ add: true, text });
    if (!list) {
      list = document.createElement('div');
      list.className = 'cbxlist combolist'; list.id = lid; list.setAttribute('role', 'listbox');
      document.body.appendChild(list);
      // top layer, so the list also shows above an open dialog and is never clipped
      if (list.showPopover) { list.popover = 'manual'; try { list.showPopover(); } catch (err) { /* older browser */ } }
      list.onmousedown = (ev) => ev.preventDefault();
      window.addEventListener('scroll', onMove, true);
      window.addEventListener('resize', onMove);
    }
    on = typed ? (rows.length ? 0 : -1) : rows.findIndex(o => o.v === sel.value);
    list.innerHTML = rows.length ? rows.map((o, n) => o.add
      ? `<div class="cbxrow addrow${n === on ? ' on' : ''}" role="option" id="${lid}_${n}" data-n="${n}">${icon('plus')}${o.text ? `Add <b>“${esc(o.text)}”</b> as a new ${esc(opt.noun || 'entry')}` : `Add a new ${esc(opt.noun || 'entry')}…`}</div>`
      : `<div class="cbxrow${n === on ? ' on' : ''}${o.v === sel.value ? ' cur' : ''}" role="option" id="${lid}_${n}" data-n="${n}" aria-selected="${o.v === sel.value}">${o.img ? `<img src="${esc(o.img)}" alt="" loading="lazy">` : ''}<span>${esc(o.l)}${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</span></div>`).join('')
      : '<div class="cbxrow none">No match</div>';
    iconize(list);
    $$('.cbxrow[data-n]', list).forEach(r => r.onclick = () => pickRow(+r.dataset.n));
    inp.setAttribute('aria-expanded', 'true');
    if (on >= 0) inp.setAttribute('aria-activedescendant', lid + '_' + on); else inp.removeAttribute('aria-activedescendant');
    place();
    const cur = $('.cbxrow.on', list) || $('.cbxrow.cur', list); if (cur) cur.scrollIntoView({ block: 'nearest' });
  };
  const setVal = (v) => { if (sel.value !== v) { sel.value = v; sel.dispatchEvent(new Event('change', { bubbles: true })); } show(); };
  const pickRow = async (n) => {
    const o = rows[n]; if (!o) return;
    close();
    if (!o.add) { setVal(o.v); return; }
    show();
    const made = await opt.onAdd(o.text);
    if (!made) { inp.focus(); return; }
    let op = [...sel.options].find(x => x.value === made.id);
    if (!op) { op = new Option(made.label, made.id); if (made.img) op.dataset.img = made.img; sel.add(op); }
    setVal(made.id);
    inp.focus();
  };
  inp.addEventListener('focus', () => { inp.select(); });
  inp.addEventListener('click', () => { if (!list) draw(); });
  inp.addEventListener('input', () => { typed = true; on = 0; draw(); });
  inp.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement === inp) return;
    close();
    if (typed && !inp.value.trim() && sel.value) setVal('');   // text cleared: clear the field
    else show();                                               // anything else typed and not chosen: put the name back
  }, 150));
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!list) { draw(); return; }
      if (!rows.length) return;
      on = (on + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      $$('.cbxrow', list).forEach((r, n) => r.classList.toggle('on', n === on));
      inp.setAttribute('aria-activedescendant', lid + '_' + on);
      const c = $('.cbxrow.on', list); if (c) c.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && list) {
      e.preventDefault(); e.stopPropagation();
      if (on >= 0) pickRow(on);
    } else if (e.key === 'Escape' && list) { e.preventDefault(); e.stopPropagation(); close(); show(); }
    else if (e.key === 'Tab' && list && typed && on >= 0 && !rows[on].add) pickRow(on);
  });
  caret.onclick = () => { if (list) { close(); return; } typed = false; inp.focus(); draw(); };
  sel.addEventListener('change', () => setTimeout(show));
  show();
  return { refresh: show, input: inp };
}

/* a password shown exactly once, to hand to the person */
function showSecret(title, who, pw) {
  dialog(`<h2>${esc(title)}</h2>
    <p class="sub">Give this temporary password to <b>${esc(who)}</b>. It is shown only now.
      They will be asked to choose their own password when they sign in.</p>
    <div class="secret">${esc(pw)}</div>
    <div class="acts"><button class="btn alt" id="cpy">Copy</button><button class="btn gold" data-close>Done</button></div>`,
  (d) => { $('#cpy', d).onclick = async () => {
    try { await navigator.clipboard.writeText(pw); toast('Copied'); } catch (e) { toast('Select the text and copy it', true); }
  }; });
}

function passwordDialog(forced) {
  dialog(`<h2>${forced ? 'Choose your own password' : 'Change password'}</h2>
    <p class="sub">${forced ? 'You signed in with a temporary password. Pick a new one to continue.' : 'You will stay signed in here; other devices are signed out.'}</p>
    <div class="grid"><div><label>Current password</label><input type="password" id="pw0" autocomplete="current-password"></div>
    <div><label>New password (8+ characters)</label><input type="password" id="pw1" autocomplete="new-password"></div>
    <div><label>New password again</label><input type="password" id="pw2" autocomplete="new-password"></div></div>
    <div class="acts">${forced ? '<a class="btn alt" href="/logout">Sign out</a>' : '<button class="btn alt" data-close>Cancel</button>'}
      <button class="btn gold" id="pwok">Save password</button></div>`,
  (d, close) => {
    if (forced) d.addEventListener('cancel', e => e.preventDefault(), { once: true });
    $('#pwok', d).onclick = async () => {
      if ($('#pw1').value !== $('#pw2').value) return toast('The new passwords do not match', true);
      try {
        await post('account/password', { current: $('#pw0').value, next: $('#pw1').value });
        close(); toast('Password changed');
        if (forced) location.reload();
      } catch (e) { toast(e.message, true); }
    };
  });
}

/* ===================== team (this company) ===================== */
async function viewTeam(m) {
  const members = await api('team');
  const roles = S.boot.roles;
  const mine = S.boot.role;
  const assignable = roles.filter(r => r.id !== 'owner' || mine === 'owner');
  m.innerHTML = `
    <div class="crumb"><b>${esc(S.boot.company.name)}</b></div>
    <h1>Team &amp; Access</h1>
    <p class="sub">Who can use this company's database, and what each person may do.</p>
    <div class="row" style="margin-bottom:14px"><button class="btn gold" id="tadd">+ Add a person</button></div>
    <table class="list"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Last sign-in</th><th>Status</th><th></th></tr></thead><tbody>
    ${members.map(u => `<tr>
      <td><b>${esc(u.name || '—')}</b>${u.id === S.boot.user.id ? ' <span class="hint">(you)</span>' : ''}</td>
      <td>${esc(u.email)}</td>
      <td>${u.id === S.boot.user.id || (u.role === 'owner' && mine !== 'owner') ? rolePill(u.role)
        : `<select class="mini" data-role="${esc(u.id)}">${assignable.map(r => `<option value="${r.id}" ${r.id === u.role ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select>`}</td>
      <td>${esc((u.last_login_at || '').slice(0, 16).replace('T', ' ') || 'never')}</td>
      <td>${u.active ? '<span class="pill ok">Active</span>' : '<span class="pill off">Disabled</span>'}${u.must_change_password ? ' <span class="pill">Temp password</span>' : ''}</td>
      <td class="row">${u.id === S.boot.user.id ? '' : `<button class="mini" data-reset="${esc(u.id)}" data-email="${esc(u.email)}">Reset password</button>
        <button class="mini warn" data-rm="${esc(u.id)}" data-email="${esc(u.email)}">Remove</button>`}</td></tr>`).join('')}
    </tbody></table>
    <h2>What each role can do</h2>
    <table class="list"><thead><tr><th>Role</th><th>Documents &amp; master data</th><th>Delete</th><th>Settings</th><th>Team</th><th>Backup &amp; log</th></tr></thead><tbody>
      ${roles.map(r => `<tr><td>${rolePill(r.id)}</td>
        <td>${r.perms.includes('write') ? 'Create and edit' : 'View only'}</td>
        <td>${r.perms.includes('delete') ? 'Yes' : '—'}</td><td>${r.perms.includes('settings') ? 'Yes' : '—'}</td>
        <td>${r.perms.includes('team') ? 'Yes' : '—'}</td><td>${r.perms.includes('backup') ? 'Yes' : '—'}</td></tr>`).join('')}
    </tbody></table>`;

  $$('[data-role]').forEach(sel => sel.onchange = async () => {
    try { await post('team/' + sel.dataset.role, { role: sel.value }); toast('Role changed'); }
    catch (e) { toast(e.message, true); go('team'); }
  });
  $$('[data-reset]').forEach(b => b.onclick = async () => {
    if (!confirm('Reset the password for ' + b.dataset.email + '? Their current password stops working.')) return;
    try { const r = await post('team/' + b.dataset.reset + '/reset', {}); showSecret('Password reset', b.dataset.email, r.temp_password); }
    catch (e) { toast(e.message, true); }
  });
  $$('[data-rm]').forEach(b => b.onclick = async () => {
    if (!confirm('Remove ' + b.dataset.email + ' from ' + S.boot.company.name + '? Their account stays; they just lose access here.')) return;
    try { await del('team/' + b.dataset.rm); toast('Removed'); go('team'); } catch (e) { toast(e.message, true); }
  });
  $('#tadd').onclick = () => dialog(`<h2>Add a person to ${esc(S.boot.company.name)}</h2>
    <p class="sub">If they already have an SOP account they are simply given access. Otherwise an account is created
      with a temporary password for you to hand over.</p>
    <div class="grid g2">
      <div><label>Email</label><input id="t_email" type="email"></div>
      <div><label>Name</label><input id="t_name"></div>
      <div><label>Role</label><select id="t_role">${assignable.map(r => `<option value="${r.id}" ${r.id === 'sales' ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></div>
    </div>
    <div class="acts"><button class="btn alt" data-close>Cancel</button><button class="btn gold" id="t_ok">Add</button></div>`,
  (d, close) => { $('#t_ok', d).onclick = async () => {
    try {
      const r = await post('team', { email: $('#t_email').value.trim(), name: $('#t_name').value.trim(), role: $('#t_role').value });
      close(); go('team');
      if (r.temp_password) showSecret('Account created', r.user.email, r.temp_password);
      else toast(r.user.email + ' now has access');
    } catch (e) { toast(e.message, true); }
  }; });
}

/* ===================== activity logs ===================== */
async function viewAudit(m, endpoint, title, sub) {
  const rows = await api(endpoint);
  const platform = endpoint.startsWith('platform');
  m.innerHTML = `<h1>${esc(title)}</h1><p class="sub">${esc(sub)} Showing the latest ${rows.length}.</p>
    <div class="row" style="margin-bottom:12px"><input id="aq" placeholder="Filter by person, action or text…" style="width:320px"></div>
    <div id="atab"></div>`;
  const draw = () => {
    const q = $('#aq').value;
    const list = rows.filter(r => hit(q, r.user_name, r.action, r.entity, r.summary, r.company_name));
    $('#atab').innerHTML = list.length ? `<table class="list"><thead><tr><th>When</th><th>Who</th>
      ${platform ? '<th>Company</th>' : ''}<th>Action</th><th>What</th><th>Details</th></tr></thead><tbody>
      ${list.map(r => `<tr><td style="white-space:nowrap">${esc(new Date(r.at).toLocaleString())}</td>
        <td>${esc(r.user_name)}</td>${platform ? `<td>${esc(r.company_name || '')}</td>` : ''}
        <td><span class="pill">${esc(r.action)}</span></td><td>${esc(r.entity)}</td><td>${esc(r.summary)}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">Nothing recorded yet.</div>';
  };
  $('#aq').oninput = draw; draw();
}

/* ===================== platform: companies & databases ===================== */
async function viewCompanies(m) {
  const [cos, users, info] = await Promise.all([api('platform/companies'), api('platform/users'), api('platform/info')]);
  m.innerHTML = `
    <div class="crumb"><b>Fabulouzz Technologies</b> · platform</div>
    <h1>Companies &amp; Databases</h1>
    <p class="sub">Every company runs on its own database (${esc(info.storage.kind === 'postgres'
      ? 'a separate PostgreSQL schema on ' + info.storage.label : 'a separate SQLite file')}), with the same
      tables, settings and features.</p>
    <div class="row" style="margin-bottom:14px"><button class="btn gold" id="cnew">+ Create a new company database</button></div>
    ${cos.length ? `<div class="tw"><table class="list"><thead><tr><th>Company</th><th>Database</th><th class="num">Documents</th>
      <th class="num">Items</th><th class="num">Customers</th><th class="num">Members</th><th>Status</th><th>Created</th><th></th></tr></thead><tbody>
      ${cos.map(c => `<tr>
        <td><b>${esc(c.name)}</b>${c.name_ar ? `<div class="ar hint">${esc(c.name_ar)}</div>` : ''}<div class="hint mono">${esc(c.slug)}</div></td>
        <td class="mono">${esc(c.stats.storage || '')}${c.stats.error ? `<div style="color:var(--red)">${esc(c.stats.error)}</div>` : ''}</td>
        <td class="num">${esc(c.stats.docs ?? '—')}</td><td class="num">${esc(c.stats.items ?? '—')}</td>
        <td class="num">${esc(c.stats.customers ?? '—')}</td><td class="num">${esc(c.stats.members ?? '—')}</td>
        <td>${c.status === 'active' ? '<span class="pill ok">Active</span>' : '<span class="pill off">Suspended</span>'}</td>
        <td>${esc((c.created_at || '').slice(0, 10))}</td>
        <td class="row">
          ${S.boot.company && S.boot.company.id === c.id ? '<span class="hint">current</span>' : `<button class="mini" data-open-co="${esc(c.id)}">Open</button>`}
          <button class="mini" data-ren="${esc(c.id)}">Rename</button>
          <a class="mini" href="/api/platform/companies/${esc(c.id)}/backup" style="text-decoration:none">Backup</a>
          <button class="mini ${c.status === 'active' ? 'warn' : ''}" data-stat="${esc(c.id)}" data-to="${c.status === 'active' ? 'suspended' : 'active'}">
            ${c.status === 'active' ? 'Suspend' : 'Reactivate'}</button></td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">No companies yet.</div>'}`;

  $$('[data-open-co]').forEach(b => b.onclick = async () => {
    try { await post('session/company', { company_id: b.dataset.openCo }); location.reload(); }
    catch (e) { toast(e.message, true); }
  });
  $$('[data-stat]').forEach(b => b.onclick = async () => {
    const co = cos.find(c => c.id === b.dataset.stat);
    if (b.dataset.to === 'suspended' && !confirm('Suspend ' + co.name + '?\n\nIts members can no longer open it. Nothing is deleted; you can reactivate it at any time.')) return;
    try { await post('platform/companies/' + co.id, { status: b.dataset.to }); toast(co.name + (b.dataset.to === 'active' ? ' reactivated' : ' suspended')); location.reload(); }
    catch (e) { toast(e.message, true); }
  });
  $$('[data-ren]').forEach(b => b.onclick = () => {
    const co = cos.find(c => c.id === b.dataset.ren);
    dialog(`<h2>Rename company</h2><p class="sub">The database itself keeps its name (${esc(co.slug)}).</p>
      <div class="grid g2"><div><label>Name</label><input id="r_name" value="${esc(co.name)}"></div>
      <div><label>Name (Arabic)</label><input id="r_name_ar" class="ar" value="${esc(co.name_ar)}"></div></div>
      <div class="acts"><button class="btn alt" data-close>Cancel</button><button class="btn gold" id="r_ok">Save</button></div>`,
    (d, close) => { $('#r_ok', d).onclick = async () => {
      try { await post('platform/companies/' + co.id, { name: $('#r_name').value, name_ar: $('#r_name_ar').value }); close(); location.reload(); }
      catch (e) { toast(e.message, true); }
    }; });
  });

  $('#cnew').onclick = () => {
    dialog(`<h2>Create a new company database</h2>
      <p class="sub">A brand-new, separate database with every SOP table and setting. Optionally copy setup from an existing company.</p>
      <div class="grid g2">
        <div><label>Company name *</label><input id="n_name" placeholder="Acme Trading Est."></div>
        <div><label>Name (Arabic)</label><input id="n_name_ar" class="ar"></div>
        <div><label>Short name (database name)</label><input id="n_slug" class="mono" placeholder="acme-trading"></div>
        <div><label>Copy setup from</label><select id="n_tpl"><option value="">Nothing — start with defaults</option>
          ${cos.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></div>
      </div>
      <div id="n_what" class="row" style="margin-top:10px;display:none">
        <label class="chk"><input type="checkbox" id="n_set" checked> Settings (numbering, terms, VAT, colours, translation)</label>
        <label class="chk"><input type="checkbox" id="n_items"> Items &amp; services</label>
        <label class="chk"><input type="checkbox" id="n_cust"> Customers</label>
        <label class="chk"><input type="checkbox" id="n_glo" checked> Arabic glossary</label>
      </div>
      <h2 style="margin-top:18px">Owner</h2>
      <div class="grid g2">
        <div><label>Owner email</label><input id="n_oemail" type="email" list="n_users" placeholder="optional"></div>
        <div><label>Owner name (new accounts)</label><input id="n_oname"></div>
      </div>
      <datalist id="n_users">${users.map(u => `<option value="${esc(u.email)}">${esc(u.name || '')}</option>`).join('')}</datalist>
      <div class="hint">An existing user becomes owner. A new email gets an account with a temporary password.
        Leave empty to manage it yourself as platform administrator.</div>
      <div class="acts"><button class="btn alt" data-close>Cancel</button><button class="btn gold" id="n_ok">Create database</button></div>`,
    (d, close) => {
      let slugTouched = false;
      const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
      $('#n_name').oninput = () => { if (!slugTouched) $('#n_slug').value = slugify($('#n_name').value); };
      $('#n_slug').oninput = () => { slugTouched = true; };
      $('#n_tpl').onchange = () => { $('#n_what').style.display = $('#n_tpl').value ? '' : 'none'; };
      $('#n_ok', d).onclick = async () => {
        const btn = $('#n_ok', d); btn.disabled = true; btn.textContent = 'Creating…';
        try {
          const tpl = $('#n_tpl').value;
          const r = await post('platform/companies', {
            name: $('#n_name').value.trim(), name_ar: $('#n_name_ar').value.trim(), slug: $('#n_slug').value.trim(),
            template: tpl ? { company_id: tpl, settings: $('#n_set').checked, items: $('#n_items').checked,
              customers: $('#n_cust').checked, glossary: $('#n_glo').checked } : null,
            owner_email: $('#n_oemail').value.trim(), owner_name: $('#n_oname').value.trim(),
          });
          close();
          toast(r.company.name + ' created');
          if (r.temp_password) showSecret('Owner account created', r.owner.email, r.temp_password);
          await reloadBoot(); go('p:companies');
        } catch (e) { toast(e.message, true); btn.disabled = false; btn.textContent = 'Create database'; }
      };
    });
  };
}

/* the company list in the switcher changes when companies are added */
async function reloadBoot() {
  S.boot = await api('bootstrap');
  buildCompanySwitch(); buildNav(); setNav(S.view);
}

/* ===================== platform: users ===================== */
async function viewUsers(m) {
  const [users, cos] = await Promise.all([api('platform/users'), api('platform/companies')]);
  const coName = Object.fromEntries(cos.map(c => [c.id, c.name]));
  const roles = S.boot.roles;
  m.innerHTML = `
    <div class="crumb"><b>Fabulouzz Technologies</b> · platform</div>
    <h1>Users</h1>
    <p class="sub">Everyone who can sign in to SOP, and which company databases they can open.</p>
    <div class="row" style="margin-bottom:12px">
      <button class="btn gold" id="unew">+ New user</button>
      <input id="uq" placeholder="Search name or email…" style="width:280px"></div>
    <div id="utab"></div>`;
  const draw = () => {
    const q = $('#uq').value;
    const list = users.filter(u => hit(q, u.email, u.name));
    $('#utab').innerHTML = `<table class="list"><thead><tr><th>User</th><th>Companies &amp; roles</th><th>Last sign-in</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.map(u => `<tr>
        <td><b>${esc(u.name || '—')}</b>${u.is_platform_admin ? ' <span class="pill role-owner">Platform admin</span>' : ''}<div class="hint">${esc(u.email)}</div></td>
        <td>${u.memberships.length ? u.memberships.map(ms => `<div class="row" style="gap:6px;margin-bottom:3px">
            ${rolePill(ms.role)} <span>${esc(coName[ms.company_id] || '?')}</span>
            <button class="mini" data-unmem="${esc(u.id)}" data-co="${esc(ms.company_id)}" title="Remove access">✕</button></div>`).join('')
          : '<span class="hint">' + (u.is_platform_admin ? 'All companies (platform admin)' : 'No company yet') + '</span>'}
          <button class="mini" data-mem="${esc(u.id)}">+ Give access</button></td>
        <td>${esc((u.last_login_at || '').slice(0, 16).replace('T', ' ') || 'never')}</td>
        <td>${u.active ? '<span class="pill ok">Active</span>' : '<span class="pill off">Disabled</span>'}</td>
        <td class="row">${u.id === S.boot.user.id ? '<span class="hint">you</span>' : `
          <button class="mini" data-pw="${esc(u.id)}">Reset password</button>
          <button class="mini" data-adm="${esc(u.id)}" data-to="${u.is_platform_admin ? 0 : 1}">${u.is_platform_admin ? 'Remove admin' : 'Make admin'}</button>
          <button class="mini ${u.active ? 'warn' : ''}" data-act="${esc(u.id)}" data-to="${u.active ? 0 : 1}">${u.active ? 'Disable' : 'Enable'}</button>`}</td></tr>`).join('')}
      </tbody></table>`;
    const user = (id) => users.find(x => x.id === id);
    $$('[data-pw]').forEach(b => b.onclick = async () => {
      const u = user(b.dataset.pw);
      if (!confirm('Reset the password for ' + u.email + '?')) return;
      try { const r = await post('platform/users/' + u.id + '/password', {}); showSecret('Password reset', u.email, r.temp_password); }
      catch (e) { toast(e.message, true); }
    });
    $$('[data-adm]').forEach(b => b.onclick = async () => {
      const u = user(b.dataset.adm);
      if (b.dataset.to === '1' && !confirm('Make ' + u.email + ' a platform administrator?\n\nThey will be able to open every company database and manage all users.')) return;
      try { await post('platform/users/' + u.id, { is_platform_admin: b.dataset.to === '1' }); go('p:users'); }
      catch (e) { toast(e.message, true); }
    });
    $$('[data-act]').forEach(b => b.onclick = async () => {
      const u = user(b.dataset.act);
      if (b.dataset.to === '0' && !confirm('Disable ' + u.email + '? They are signed out at once and cannot sign in.')) return;
      try { await post('platform/users/' + u.id, { active: b.dataset.to === '1' }); go('p:users'); }
      catch (e) { toast(e.message, true); }
    });
    $$('[data-unmem]').forEach(b => b.onclick = async () => {
      const u = user(b.dataset.unmem);
      if (!confirm('Remove ' + u.email + ' from ' + coName[b.dataset.co] + '?')) return;
      try { await del('platform/users/' + u.id + '/memberships/' + b.dataset.co); go('p:users'); }
      catch (e) { toast(e.message, true); }
    });
    $$('[data-mem]').forEach(b => b.onclick = () => {
      const u = user(b.dataset.mem);
      dialog(`<h2>Give ${esc(u.email)} access</h2>
        <div class="grid g2"><div><label>Company</label><select id="m_co">${cos.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></div>
        <div><label>Role</label><select id="m_role">${roles.map(r => `<option value="${r.id}" ${r.id === 'sales' ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></div></div>
        <div class="hint">If they already have access to that company, their role is changed.</div>
        <div class="acts"><button class="btn alt" data-close>Cancel</button><button class="btn gold" id="m_ok">Save</button></div>`,
      (d, close) => { $('#m_ok', d).onclick = async () => {
        try { await post('platform/users/' + u.id + '/memberships', { company_id: $('#m_co').value, role: $('#m_role').value }); close(); go('p:users'); }
        catch (e) { toast(e.message, true); }
      }; });
    });
  };
  $('#uq').oninput = draw; draw();

  $('#unew').onclick = () => dialog(`<h2>New user</h2>
    <p class="sub">They get a temporary password to change when they first sign in.</p>
    <div class="grid g2">
      <div><label>Email</label><input id="u_email" type="email"></div>
      <div><label>Name</label><input id="u_name"></div>
      <div><label>First company</label><select id="u_co"><option value="">— none for now —</option>
        ${cos.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></div>
      <div><label>Role there</label><select id="u_role">${roles.map(r => `<option value="${r.id}" ${r.id === 'sales' ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></div>
    </div>
    <label class="chk" style="margin-top:12px"><input type="checkbox" id="u_adm"> Platform administrator (all companies, all users)</label>
    <div class="acts"><button class="btn alt" data-close>Cancel</button><button class="btn gold" id="u_ok">Create user</button></div>`,
  (d, close) => { $('#u_ok', d).onclick = async () => {
    try {
      const co = $('#u_co').value;
      const r = await post('platform/users', { email: $('#u_email').value.trim(), name: $('#u_name').value.trim(),
        is_platform_admin: $('#u_adm').checked, memberships: co ? [{ company_id: co, role: $('#u_role').value }] : [] });
      close(); go('p:users');
      showSecret('User created', r.user.email, r.temp_password);
    } catch (e) { toast(e.message, true); }
  }; });
}

boot().catch(e => { $('#main').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
