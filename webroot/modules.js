'use strict';
/* SOP modules front end: the module sidebar and tabs, and generic list / board /
   form screens driven by the metadata the server sends in /api/bootstrap.
   Plus the module pages that need more than a form: dashboard, CRM 360,
   follow-ups, expense summary, accounting reports and time & attendance.
   Uses helpers from app.js ($, esc, api, post, go, dialog, toast…) and icons.js. */

const META = () => S.boot.meta;
const ENT = (n) => META().entities[n];
const MODS = () => META().modules;
const tabKey = (t) => t.id || ('e:' + t.entity + ':' + (t.view || 'list'));
const fmtDate = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
  if (!m) return String(d || '');
  return Number(m[3]) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1] + ' ' + m[1];
};
const fmtDT = (d) => d ? new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '';
const short = (n) => { n = Number(n) || 0; const a = Math.abs(n); return a >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (n / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'k' : String(Math.round(n)); };
const hicon = (name) => '<span class="hicon">' + icon(name) + '</span>';
const localToday = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

/* ---------------- permissions ---------------- */
function entityCan(name, kind) {
  const e = ENT(name);
  return can((e.perm && e.perm[kind]) || kind);
}
function tabAllowed(t) {
  if (t.perm && !can(t.perm)) return false;
  if (t.entity && !entityCan(t.entity, 'read')) return false;
  if (/^acc:/.test(t.id || '') && !can('accounts')) return false;
  if (/^tna:/.test(t.id || '') && !can('hr')) return false;
  if (/^sec:/.test(t.id || '') && !can('security')) return false;
  return true;
}
function moduleAllowed(md) {
  if (md.platform) return isPlatform();
  if (!S.boot.company) return false;
  if (md.perm && !can(md.perm)) return false;
  return !md.tabs || md.tabs.some(tabAllowed);
}

/* ---------------- which module a view belongs to ---------------- */
let TABMAP = null;
function moduleOf(view) {
  view = String(view || 'home');
  if (view === 'home' || view.startsWith('search:')) return 'home';
  if (!TABMAP) { TABMAP = {}; for (const md of MODS()) for (const t of md.tabs || []) if (!TABMAP[tabKey(t)]) TABMAP[tabKey(t)] = md.id; }
  if (TABMAP[view]) return TABMAP[view];
  const ent = /^(?:e|rec|enew):([a-z_]+)/.exec(view);
  if (ent && ENT(ent[1])) return ENT(ent[1]).module === 'accounts' ? 'accounts' : ENT(ent[1]).module;
  if (/^(new|edit):/.test(view) || ['docs', 'items', 'glossary'].includes(view)) return 'sales';
  if (view === 'customers' || view.startsWith('crm360')) return 'crm';
  if (view.startsWith('acc:')) return 'accounts';
  if (view.startsWith('tna:')) return 'tna';
  if (view.startsWith('leads:')) return 'leads';
  if (view.startsWith('expenses:')) return 'expenses';
  if (view.startsWith('p:')) return 'platform';
  if (view.startsWith('sec:')) return 'security';
  if (view.startsWith('svc:')) return 'service';
  if (view.startsWith('proj:')) return 'projects';
  if (['settings', 'team', 'audit', 'data', 'demo'].includes(view)) return 'company';
  return 'home';
}
function moduleHome(id) {
  const md = MODS().find(x => x.id === id);
  if (!md || !md.tabs) return 'home';
  const t = md.tabs.find(tabAllowed);
  return t ? tabKey(t) : 'home';
}

function buildModuleNav() {
  let h = '', grp = '';
  for (const md of MODS()) {
    if (md.id !== 'home' && !moduleAllowed(md)) continue;
    if (md.id === 'home' && !S.boot.company) continue;
    if (md.group !== grp) { grp = md.group; h += '<div class="navgrp">' + esc(grp) + '</div>'; }
    h += `<button data-view="m:${md.id}" title="${esc(md.label)}">${icon(md.icon)}<span>${esc(md.label)}</span></button>`;
  }
  $('#nav').innerHTML = h;
}

function renderChrome(view) {
  const mid = moduleOf(view);
  const md = MODS().find(x => x.id === mid) || MODS()[0];
  const tabs = (md.tabs || []).filter(tabAllowed);
  let current = tabs.find(t => tabKey(t) === view);
  if (!current) {
    const ent = /^(?:rec|enew):([a-z_]+)/.exec(view);
    if (ent) current = tabs.find(t => t.entity === ent[1]);
    if (!current && view.startsWith('crm360')) current = tabs.find(t => t.id === 'crm360');
    if (!current && view.startsWith('sec:rules')) current = tabs.find(t => t.id === 'sec:rules');
    if (!current && view.startsWith('proj:dash')) current = tabs.find(t => t.id === 'proj:dash');
    if (!current && /^(?:rec|enew):(camera_rules|sip_accounts|intercom_calls)/.test(view)) current = tabs.find(t => t.id === (/camera_rules/.test(view) ? 'sec:rules' : 'sec:intercom'));
    if (!current && /^(new|edit):/.test(view)) current = tabs.find(t => t.id === view) || tabs.find(t => t.id === 'docs');
  }
  const tabLabel = (t) => t.label || (t.entity ? ENT(t.entity).plural : t.id);
  const tabIcon = (t) => t.icon || (t.entity ? (t.view === 'board' ? 'board' : ENT(t.entity).icon) : 'list');
  $('#where').innerHTML = icon(md.icon) + '<b>' + esc(md.label) + '</b>' + (current ? '<span>›</span><span>' + esc(tabLabel(current)) + '</span>' : '') +
    (S.boot.company ? '<span style="margin-left:6px;opacity:.7">· ' + esc(S.boot.company.name) + '</span>' : '');
  $('#tabs').innerHTML = tabs.length > 1 ? tabs.map(t => `<button data-tab="${esc(tabKey(t))}" class="${current === t ? 'on' : ''}">${icon(tabIcon(t))}${esc(tabLabel(t))}</button>`).join('') : '';
  $$('#tabs button').forEach(b => b.onclick = () => go(b.dataset.tab));
  const on = $('#tabs button.on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function initShell() {
  $('#sidehide').innerHTML = icon('chevronleft');
  $('#sidetoggle').innerHTML = icon('sidebar');
  /* the sidebar choice is remembered for wide screens only: on phones and portrait tablets it opens over the
     page, so it always starts closed there, and a tap outside it closes it */
  const narrow = () => window.innerWidth < 900;
  const set = (hidden, remember = true) => {
    document.body.classList.toggle('side-hidden', hidden);
    if (remember && !narrow()) try { localStorage.setItem('sop.side', hidden ? 'hidden' : 'shown'); } catch (e) {}
  };
  const saved = (() => { try { return localStorage.getItem('sop.side'); } catch (e) { return null; } })();
  set(narrow() ? true : saved ? saved === 'hidden' : false, false);
  requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('shell-ready')));
  let wasNarrow = narrow();
  window.addEventListener('resize', () => {
    if (narrow() === wasNarrow) return;
    wasNarrow = narrow();
    set(wasNarrow ? true : (() => { try { return localStorage.getItem('sop.side') === 'hidden'; } catch (e) { return false; } })(), false);
  });
  $('.wrap').addEventListener('click', (e) => {
    if (narrow() && !document.body.classList.contains('side-hidden') && !e.target.closest('#sidetoggle')) { e.preventDefault(); e.stopPropagation(); set(true, false); }
  }, true);
  $('#sidehide').onclick = () => set(true);
  $('#sidetoggle').onclick = () => set(!document.body.classList.contains('side-hidden'));
  document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); $('#sidetoggle').click(); } });
  $('#nav').addEventListener('click', () => { if (window.innerWidth < 900) set(true); });
  $('#gsearch').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.value.trim()) go('search:' + e.target.value.trim()); });
  if (!S.boot.company) $('.gsearch').style.display = 'none';
  const mo = new MutationObserver(() => { iconize($('#main')); iconize($('#dlgbody')); });
  mo.observe($('#main'), { childList: true, subtree: true });
  mo.observe($('#dlgbody'), { childList: true, subtree: true });
}

/* ---------------- shared data ---------------- */
let REF = {};
async function refRows(ref) {
  if (REF[ref]) return REF[ref];
  let rows;
  if (ref === 'customers') rows = (await api('customers')).map(r => ({ ...r, __label: r.name }));
  else if (ref === 'items') rows = (await api('items')).map(r => ({ ...r, __label: r.part_no + ' · ' + r.name }));
  else rows = (await api('e/' + ref)).map(r => ({ ...r, __label: ref === 'accounts' ? r.code + ' · ' + r.name : r.__label }));
  return (REF[ref] = rows);
}
/* the small logo and second line a picker shows for a record */
function refImg(ref, r) {
  if (ref === 'customers') return imgUrl('customers', r, 'logo');
  if (ref === 'items') return imgUrl('items', r, 'photo');
  const e = ENT(ref);
  return e && e.avatar ? imgUrl(ref, r, e.avatar) : '';
}
function refSub(ref, r) {
  if (ref === 'customers') return [r.city, r.trn && 'VAT ' + r.trn, r.contact].filter(Boolean).join(' · ');
  if (ref === 'items') return r.description || '';
  if (ref === 'suppliers') return [r.code, r.city, r.trn && 'VAT ' + r.trn].filter(Boolean).join(' · ');
  if (ref === 'employees') return [r.code, r.designation].filter(Boolean).join(' · ');
  if (ref === 'contacts') return [r.designation, r.phone].filter(Boolean).join(' · ');
  return '';
}
const refOption = (ref, r, selected) => {
  const img = refImg(ref, r), sub = refSub(ref, r);
  return `<option value="${esc(r.id)}"${selected ? ' selected' : ''}${img ? ` data-img="${esc(img)}"` : ''}${sub ? ` data-sub="${esc(sub)}"` : ''}>${esc(r.__label)}</option>`;
};
const REF_NOUN = { customers: 'customer', items: 'item' };
const refNoun = (ref) => REF_NOUN[ref] || (ENT(ref) ? ENT(ref).label.toLowerCase() : 'entry');
const canAddRef = (ref) => ref === 'customers' || ref === 'items' ? can('write') : !!ENT(ref) && entityCan(ref, 'write');

/* makes every select[data-ref] inside root a search box with "+ Add new …" */
function comboRefs(root, onAdded) {
  $$('select[data-ref]', root).forEach(s => {
    const ref = s.dataset.ref;
    combo(s, { noun: refNoun(ref), placeholder: 'Type to search ' + refNoun(ref) + 's…',
      onAdd: canAddRef(ref) ? async (text) => { const r = await quickAdd(ref, text); if (r && onAdded) onAdded(ref, r.row); return r; } : null });
  });
}

/* "+ Add new customer / item / supplier …" from inside any picker. Resolves {id, label, img, row} or null. */
function quickAdd(ref, text) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); };
    const host = document.createElement('dialog');
    host.className = 'qadd';
    document.body.appendChild(host);
    const closeIt = () => { host.close(); host.remove(); };
    host.addEventListener('close', () => { setTimeout(() => host.remove()); finish(null); });
    const noun = refNoun(ref);
    const t = String(text || '').trim();
    let fields, getPic = () => undefined, picField = null, refsQ = {};
    if (ref === 'customers') {
      picField = 'logo';
      fields = [['name', 'Name *', t], ['name_ar', 'Name (Arabic)', '', 'ar'], ['trn', 'VAT / TRN', ''], ['phone', 'Phone', ''],
        ['email', 'Email', ''], ['contact', 'Contact person', ''], ['address1', 'Address', ''], ['city', 'City', 'Jeddah'], ['country', 'Country', 'Saudi Arabia']];
    } else if (ref === 'items') {
      picField = 'photo';
      fields = [['part_no', 'Part number *', /\s/.test(t) ? '' : t], ['name', 'Name *', t], ['uom', 'Unit', 'Nos'],
        ['rate', 'Rate (SAR)', '0', 'num'], ['vat_rate', 'VAT %', String((S.settings && S.settings.vat_rate) || 15), 'num'], ['description', 'Description', '', 'wide']];
    }
    const e = ENT(ref);
    const go2 = async () => {
      let body;
      if (fields) {
        body = `<div class="qgrid">${fields.map(([k, l, v, cls]) => `<div class="${cls === 'wide' ? 'span2' : ''}"><label for="q_${k}">${esc(l)}</label>
          <input id="q_${k}" value="${esc(v)}"${cls === 'num' ? ' type="number" step="0.01"' : ''}${cls === 'ar' ? ' dir="rtl"' : ''}></div>`).join('')}
          ${ref === 'items' ? `<div><label for="q_kind">Kind</label><select id="q_kind"><option value="item">Item</option><option value="service">Service</option></select></div>` : ''}</div>`;
      } else {
        // a module record: its required fields, its name, its picture and phone / email when it has them
        const pickF = e.fields.filter(f => !f.hidden && !f.readonly && (f.required || f.name === e.display || f.name === e.avatar || ['phone', 'email', 'trn', 'city', 'designation'].includes(f.name)) && f.type !== 'signature');
        const row = {};
        for (const f of e.fields) if (f.default !== undefined) row[f.name] = f.default === '@today' ? localToday() : String(f.default);
        const textF = e.fields.find(f => f.name === e.display) || pickF.find(f => f.type === 'text');
        if (textF) row[textF.name] = t;
        for (const r of [...new Set(pickF.filter(f => f.type === 'ref').map(f => f.ref))]) { try { refsQ[r] = await refRows(r); } catch (err) { refsQ[r] = []; } }
        fields = pickF.filter(f => f.type !== 'image');
        if (e.avatar) picField = e.avatar;
        body = `<div class="qgrid">${fields.map(f => `<div class="${f.span >= 2 || f.type === 'textarea' ? 'span2' : ''}${f.required ? ' req' : ''}"><label for="f_${f.name}">${esc(f.label)}</label>${inputFor(f, row, refsQ, [])}</div>`).join('')}</div>`;
      }
      host.innerHTML = `<form class="dlg" method="dialog"><h2>${icon(ref === 'customers' ? 'users' : ref === 'items' ? 'box' : (e && e.icon) || 'plus')}New ${esc(noun)}</h2>
        <p class="sub">Saved now and picked for you. You can fill in the rest later from ${esc(ref === 'customers' ? 'Customers' : ref === 'items' ? 'Items & Services' : e.plural)}.</p>
        <div class="qwrap">${picField ? `<div class="qpic" id="qpic"></div>` : ''}${body}</div>
        <div class="acts"><button type="button" class="btn alt" data-x>Cancel</button><button type="submit" class="btn gold" id="qsave">Save ${esc(noun)}</button></div></form>`;
      iconize(host);
      if (picField) getPic = imagePicker($('#qpic', host), '', ref === 'customers' || ref === 'suppliers' ? 'Logo' : 'Photo');
      $$('select[data-ref]', host).forEach(s => combo(s, { noun: refNoun(s.dataset.ref) }));
      $('[data-x]', host).onclick = () => closeIt();
      $('form', host).onsubmit = async (ev) => {
        ev.preventDefault();
        const btn = $('#qsave', host); btn.disabled = true;
        try {
          const v = (k) => { const el = $('#q_' + k, host); return el ? el.value : undefined; };
          const pic = getPic();
          let saved, label;
          if (ref === 'customers') {
            saved = await post('customers', { name: v('name').trim(), name_ar: v('name_ar'), trn: v('trn'), phone: v('phone'), email: v('email'),
              contact: v('contact'), address1: v('address1'), city: v('city'), country: v('country'), logo: pic || undefined });
            label = saved.name; saved.__label = label;
            if (S.customers) S.customers.push(saved);
          } else if (ref === 'items') {
            saved = await post('items', { part_no: v('part_no').trim(), name: v('name').trim(), uom: v('uom'), rate: v('rate'), vat_rate: v('vat_rate'),
              description: v('description'), kind: v('kind'), photo: pic || undefined });
            label = saved.part_no + ' · ' + saved.name; saved.__label = label;
            if (S.items) S.items.push(saved);
          } else {
            const b = {};
            for (const f of fields) {
              const el = $('#f_' + f.name, host); if (!el) continue;
              b[f.name] = f.type === 'bool' ? el.checked : el.value;
            }
            if (picField && pic) b[picField] = pic;
            saved = await post('e/' + ref, b);
            label = saved.__label || saved[e.display] || t;
            if (pic) saved[picField] = '1';
          }
          if (REF[ref]) REF[ref].push({ ...saved, __label: label });
          toast(noun.replace(/^./, c => c.toUpperCase()) + ' saved');
          done = true; closeIt();
          resolve({ id: saved.id, label, img: refImg(ref, saved), row: { ...saved, __label: label } });
        } catch (err) { toast(err.message, true); btn.disabled = false; }
      };
      host.showModal();
      const first = $('input:not([type=hidden]),select', host); if (first) { first.focus(); if (first.select) first.select(); }
    };
    go2().catch(err => { toast(err.message, true); host.remove(); finish(null); });
  });
}

let PEOPLE = null;
async function people() { if (!PEOPLE) PEOPLE = await api('people').catch(() => []); return PEOPLE; }

/* status tones */
const TONE = {
  good: 'won completed signed approved paid received done active present achieved resolved positive',
  info: 'contacted qualified sent assigned in_progress submitted scheduled planned proposal partial normal',
  warn: 'negotiation on_hold review pending site_survey unpaid late high missing_out',
  bad: 'lost cancelled rejected blocked urgent negative absent inactive no_answer',
  violet: 'billed invoiced', teal: 'closed present_off_day',
};
const toneOf = (v) => { for (const [k, list] of Object.entries(TONE)) if (list.split(' ').includes(v)) return 'tone-' + k; return 'tone-mute'; };
const optLabel = (f, v) => { const o = (f.options || []).find(x => x.v === v); return o ? o.l : (v || ''); };
const badge = (f, v) => v ? `<span class="st ${toneOf(v)}">${esc(optLabel(f, v))}</span>` : '';
const prog = (v) => `<div class="progcell"><div class="prog" style="flex:1"><i style="width:${Math.max(0, Math.min(100, Number(v) || 0))}%"></i></div><small>${Number(v) || 0}%</small></div>`;

function cell(f, row) {
  const v = row[f.name];
  if (f.progress) return prog(v);
  switch (f.type) {
    case 'select': return f.badge || /status|stage/.test(f.name) ? badge(f, v) : esc(optLabel(f, v));
    case 'money': return v === '' || v == null ? '' : money(v);
    case 'date': return esc(fmtDate(v));
    case 'datetime': return esc(fmtDT(v));
    case 'ref': return esc(row[f.name + '__label'] || '');
    case 'bool': return v === '1' ? icon('check') : '';
    case 'image': case 'signature': return v ? icon(f.type === 'signature' ? 'pen' : 'image') : '';
    case 'textarea': return esc(String(v || '').slice(0, 90)) + (String(v || '').length > 90 ? '…' : '');
    default: return esc(v);
  }
}
const isNum = (f) => ['money', 'number', 'int'].includes(f.type) && !f.progress;

/* ---------------- list & board ---------------- */
const LISTSTATE = {};
async function viewEntityList(m, name, mode) {
  const e = ENT(name);
  const rows = await api('e/' + name);
  const st = LISTSTATE[name] = LISTSTATE[name] || { q: '', f: {} };
  const cols = e.fields.filter(f => f.list && !f.hidden).slice(0, 8);
  const filters = e.fields.filter(f => f.type === 'select' && (f.badge || f.name === 'type' || f.name === 'priority' || f.name === 'source') && f.list).slice(0, 3);
  const canWrite = entityCan(name, 'write');
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon(e.icon)}${esc(e.plural)}</h1><p class="sub" id="lcount"></p></div>
    <div class="row">
      ${e.board ? `<div class="seg"><button data-mode="list" class="${mode !== 'board' ? 'on' : ''}">${icon('list')}List</button><button data-mode="board" class="${mode === 'board' ? 'on' : ''}">${icon('board')}Board</button></div>` : ''}
      ${canWrite ? `<button class="btn gold" id="newrec" data-icon="plus">New ${esc(e.label.toLowerCase())}</button>` : ''}</div></div>
    <div class="toolbar">
      <div class="search">${icon('search')}<input id="lq" type="search" placeholder="Search ${esc(e.plural.toLowerCase())}…" value="${esc(st.q)}"></div>
      ${filters.map(f => `<select data-filter="${f.name}"><option value="">Any ${esc(f.label.toLowerCase())}</option>${f.options.map(o => `<option value="${esc(o.v)}" ${st.f[f.name] === o.v ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}</select>`).join('')}
      ${e.print ? '' : ''}
      <button class="btn alt sm right" id="csv" data-icon="download">Export CSV</button>
    </div><div id="lbody"></div>`;
  const view = () => rows.filter(r => (!st.q || Object.values(r).some(v => String(v).toLowerCase().includes(st.q.toLowerCase())))
    && Object.entries(st.f).every(([k, v]) => !v || r[k] === v));
  const draw = () => {
    const vs = view();
    $('#lcount').textContent = vs.length + ' of ' + rows.length + ' ' + e.plural.toLowerCase();
    if (mode === 'board') return drawBoard(name, vs);
    if (!vs.length) { $('#lbody').innerHTML = `<div class="empty">${icon(e.icon)}${rows.length ? 'Nothing matches the search.' : 'No ' + esc(e.plural.toLowerCase()) + ' yet.'}</div>`; return; }
    const sums = cols.map(f => f.type === 'money' ? vs.reduce((s, r) => s + (Number(r[f.name]) || 0), 0) : null);
    $('#lbody').innerHTML = `<div class="tw"><table class="list"><thead><tr>${e.number ? '<th>No.</th>' : ''}${cols.map(f => `<th class="${isNum(f) ? 'num' : ''}">${esc(f.label)}</th>`).join('')}</tr></thead>
      <tbody>${vs.map(r => `<tr class="click" data-id="${esc(r.id)}">${e.number ? `<td><b>${esc(r.number)}</b></td>` : ''}${cols.map((f, ci) => `<td class="${isNum(f) ? 'num' : ''}">${ci === Math.max(0, cols.findIndex(x => x.name === e.display)) && e.avatar && !e.number ? `<span class="namecell">${avatar(imgUrl(name, r, e.avatar), r.__label || r[e.display])}${cell(f, r)}</span>` : cell(f, r)}</td>`).join('')}</tr>`).join('')}</tbody>
      ${sums.some(x => x !== null) ? `<tfoot><tr>${e.number ? '<td></td>' : ''}${cols.map((f, i) => `<td class="${isNum(f) ? 'num' : ''}">${sums[i] !== null ? money(sums[i]) : (i === 0 ? 'Total' : '')}</td>`).join('')}</tr></tfoot>` : ''}</table></div>`;
    $$('#lbody tr[data-id]').forEach(tr => tr.onclick = () => go('rec:' + name + ':' + tr.dataset.id));
  };
  $('#lq').oninput = (ev) => { st.q = ev.target.value; draw(); };
  $$('[data-filter]').forEach(s => s.onchange = () => { st.f[s.dataset.filter] = s.value; draw(); });
  $$('[data-mode]').forEach(b => b.onclick = () => go('e:' + name + ':' + b.dataset.mode));
  if ($('#newrec')) $('#newrec').onclick = () => go('enew:' + name);
  $('#csv').onclick = () => downloadCSV(e.plural + '.csv', [(e.number ? ['No.'] : []).concat(cols.map(f => f.label))].concat(view().map(r =>
    (e.number ? [r.number] : []).concat(cols.map(f => f.type === 'ref' ? r[f.name + '__label'] : f.type === 'select' ? optLabel(f, r[f.name]) : r[f.name]))))) ;
  draw();
}

function drawBoard(name, rows) {
  const e = ENT(name);
  const bf = e.fields.find(f => f.name === e.board);
  const refF = e.fields.find(f => f.type === 'ref' && f.list);
  const dateF = e.fields.find(f => f.type === 'date' && f.list);
  const userF = e.fields.find(f => f.type === 'user' && f.list);
  const amtF = e.amount && e.fields.find(f => f.name === e.amount);
  const prioF = e.fields.find(f => f.name === 'priority');
  const canWrite = entityCan(name, 'write');
  $('#lbody').innerHTML = `<div class="board">${bf.options.map(o => {
    const cards = rows.filter(r => r[bf.name] === o.v);
    const total = amtF ? cards.reduce((s, r) => s + (Number(r[amtF.name]) || 0), 0) : 0;
    return `<div class="bcol" data-col="${esc(o.v)}"><h3><span class="st ${toneOf(o.v)}">${esc(o.l)}</span>${amtF && total ? `<span class="v">${short(total)}</span>` : ''}<span class="n">${cards.length}</span></h3>
      ${cards.map(r => `<div class="bcard" draggable="${canWrite}" data-id="${esc(r.id)}">
        ${e.number ? `<div class="n">${esc(r.number)}</div>` : ''}<div class="t">${esc(r[e.display] && e.display !== 'number' ? r[e.display] : (r[refF && refF.name + '__label'] || r.__label))}</div>
        <div class="m">${refF && r[refF.name + '__label'] && e.display !== refF.name ? `<span>${icon(ENT(refF.ref) ? ENT(refF.ref).icon : 'building')}${esc(r[refF.name + '__label'])}</span>` : ''}
          ${dateF && r[dateF.name] ? `<span>${icon('calendar')}${esc(fmtDate(r[dateF.name]))}</span>` : ''}
          ${userF && r[userF.name] ? `<span>${icon('users')}${esc(r[userF.name])}</span>` : ''}
          ${prioF && ['high', 'urgent'].includes(r.priority) ? `<span class="st ${toneOf(r.priority)}">${esc(r.priority)}</span>` : ''}</div>
        ${amtF && Number(r[amtF.name]) ? `<div class="amt2">SAR ${money(r[amtF.name])}</div>` : ''}
        ${e.fields.some(f => f.progress) ? prog(r.progress) : ''}
      </div>`).join('')}</div>`;
  }).join('')}</div>`;
  let dragId = null;
  $$('.bcard').forEach(c => {
    c.onclick = () => go('rec:' + name + ':' + c.dataset.id);
    c.ondragstart = (ev) => { dragId = c.dataset.id; c.classList.add('dragging'); ev.dataTransfer.effectAllowed = 'move'; };
    c.ondragend = () => c.classList.remove('dragging');
  });
  $$('.bcol').forEach(col => {
    col.ondragover = (ev) => { if (dragId) { ev.preventDefault(); col.classList.add('drop'); } };
    col.ondragleave = () => col.classList.remove('drop');
    col.ondrop = async (ev) => {
      ev.preventDefault(); col.classList.remove('drop');
      const r = rows.find(x => x.id === dragId); dragId = null;
      if (!r || r[bf.name] === col.dataset.col) return;
      try {
        await post('e/' + name, { id: r.id, [bf.name]: col.dataset.col });
        toast(esc(r.number || r.__label) + ' → ' + optLabel(bf, col.dataset.col));
        go(S.view, { nohash: true });
      } catch (err) { toast(err.message, true); }
    };
  });
}

function downloadCSV(file, rows) {
  const csv = rows.map(r => r.map(v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
  a.download = file; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------------- record form ---------------- */
function inputFor(f, row, refs, ppl) {
  const v = row[f.name] == null ? '' : row[f.name];
  const id = 'f_' + f.name;
  const ro = f.readonly ? ' readonly' : '';
  switch (f.type) {
    case 'textarea': return `<textarea id="${id}" rows="${f.span === 4 ? 3 : 2}"${ro}>${esc(v)}</textarea>`;
    case 'select': return f.readonly ? `<input id="${id}" value="${esc(optLabel(f, v))}" readonly>` :
      `<select id="${id}">${f.required ? '' : '<option value=""></option>'}${f.options.map(o => `<option value="${esc(o.v)}" ${o.v === v ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}</select>`;
    case 'ref': return f.readonly ? `<input id="${id}" value="${esc(row[f.name + '__label'] || '')}" readonly>` :
      `<select id="${id}" data-ref="${esc(f.ref)}"><option value=""></option>${(refs[f.ref] || []).map(r => refOption(f.ref, r, r.id === v)).join('')}</select>`;
    case 'money': case 'number': return `<input id="${id}" type="number" step="any" value="${esc(v)}"${ro}>`;
    case 'int': return f.progress ? `<div style="padding-top:8px">${prog(v)}</div>` : `<input id="${id}" type="number" step="1" value="${esc(v)}"${ro}>`;
    case 'date': return `<input id="${id}" type="date" value="${esc(v)}"${ro}>`;
    case 'datetime': return `<input id="${id}" value="${esc(fmtDT(v))}" readonly>`;
    case 'time': return `<input id="${id}" type="time" value="${esc(v)}"${ro}>`;
    case 'email': return `<input id="${id}" type="email" value="${esc(v)}"${ro}>`;
    case 'phone': return `<input id="${id}" type="tel" value="${esc(v)}"${ro}>`;
    case 'bool': return `<label class="chk" style="padding-top:8px"><input id="${id}" type="checkbox" ${v === '1' ? 'checked' : ''}> Yes</label>`;
    case 'secret': return `<input id="${id}" type="password" autocomplete="new-password" placeholder="${v ? 'Saved · type to change' : ''}" value="">`;
    case 'user': return `<input id="${id}" list="dl_people" value="${esc(v)}"${ro}>`;
    case 'team': return `<input type="hidden" id="${id}" value="${esc(v)}"><div class="teamed" data-team="${f.name}"></div>`;
    case 'image': return `<div class="imgbox" id="${id}" tabindex="0">${v ? `<img src="${esc(v)}" alt="">` : icon('upload') + '&nbsp;Click to add an image'}</div>
      <div class="sigacts"><button type="button" class="mini" data-imgclear="${f.name}">Clear</button></div>`;
    case 'signature': return `<div class="sigpad" id="${id}">${v ? `<img src="${esc(v)}" alt="Signature">` : '<canvas></canvas><div class="ph">Sign here</div>'}</div>
      <div class="sigacts"><button type="button" class="mini" data-sigclear="${f.name}">Clear</button><button type="button" class="mini" data-sigfull="${f.name}" data-icon="pen">Sign full screen</button></div>`;
    default: return `<input id="${id}" value="${esc(v)}"${ro}${f.ar ? ' dir="rtl"' : ''}>`;
  }
}

/* visit team: one row per person, a role and a name; the hidden input holds the list as JSON */
function teamEditor(host, f, row, editable) {
  const hidden = $('#f_' + f.name);
  let team = [];
  try { team = JSON.parse(hidden.value || '[]'); } catch (err) { team = []; }
  if (!Array.isArray(team)) team = [];
  if (!team.length && row.technicians) team = String(row.technicians).split(',').map(s => s.trim()).filter(Boolean).map(name => ({ role: 'technician', name }));
  if (!team.length) team.push({ role: f.roles[0].v, name: '' });
  const sync = () => { hidden.value = JSON.stringify(team.filter(t => String(t.name || '').trim())); };
  const draw = () => {
    host.innerHTML = team.map((t, i) => `<div class="teamrow" data-i="${i}">
        <select data-k="role" aria-label="Role"${editable ? '' : ' disabled'}>${f.roles.map(o => `<option value="${esc(o.v)}" ${o.v === t.role ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}</select>
        <input data-k="name" list="dl_people" placeholder="Name" aria-label="Name" value="${esc(t.name || '')}"${editable ? '' : ' readonly'}>
        ${editable ? `<button type="button" class="xbtn" data-rm="${i}" title="Remove this person" aria-label="Remove this person">${icon('x')}</button>` : ''}</div>`).join('')
      + (editable ? `<button type="button" class="btn alt sm" data-addp>${icon('plus')}Add person</button>` : '');
    $$('[data-k]', host).forEach(el => {
      el.oninput = el.onchange = () => { team[Number(el.closest('.teamrow').dataset.i)][el.dataset.k] = el.value; sync(); };
    });
    $$('[data-rm]', host).forEach(b => b.onclick = () => {
      team.splice(Number(b.dataset.rm), 1);
      if (!team.length) team.push({ role: f.roles[0].v, name: '' });
      draw();
    });
    const add = $('[data-addp]', host);
    if (add) add.onclick = () => {
      const last = team[team.length - 1];
      team.push({ role: last ? last.role : f.roles[0].v, name: '' });
      draw();
      const inputs = $$('input[data-k="name"]', host); inputs[inputs.length - 1].focus();
    };
    sync();
  };
  draw();
}

/* signature pad: pointer drawing on a canvas */
function sigPad(host, onChange) {
  host.innerHTML = '<canvas></canvas><div class="ph">Sign here</div>';
  const c = host.querySelector('canvas');
  const ratio = window.devicePixelRatio || 1;
  const fit = () => { const r = c.getBoundingClientRect(); c.width = r.width * ratio; c.height = r.height * ratio; const g = c.getContext('2d'); g.scale(ratio, ratio); g.lineWidth = 2.2; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#0D1B2A'; };
  fit();
  const g = c.getContext('2d');
  let drawing = false, any = false, last = null;
  const pt = (ev) => { const r = c.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
  c.onpointerdown = (ev) => { drawing = true; last = pt(ev); c.setPointerCapture(ev.pointerId); host.querySelector('.ph').style.display = 'none'; };
  c.onpointermove = (ev) => { if (!drawing) return; const p = pt(ev); g.beginPath(); g.moveTo(last[0], last[1]); g.lineTo(p[0], p[1]); g.stroke(); last = p; any = true; };
  c.onpointerup = c.onpointercancel = () => { if (drawing && any) onChange(c.toDataURL('image/png')); drawing = false; };
}

/* shrinks a picture before it is saved. keepAlpha: a PNG / WebP / GIF logo stays a transparent PNG */
function photoToDataURL(file, maxPx = 1200, keepAlpha = false) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type || 'image/')) return reject(new Error('That file is not an image'));
    const img = new Image();
    const alpha = keepAlpha && /png|webp|gif|svg/.test(file.type || '');
    img.onerror = () => reject(new Error('That file is not an image'));
    img.onload = () => {
      const s = Math.min(1, maxPx / Math.max(img.width || maxPx, img.height || maxPx));
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round((img.width || maxPx) * s)); c.height = Math.max(1, Math.round((img.height || maxPx) * s));
      const g = c.getContext('2d');
      if (!alpha) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
      g.drawImage(img, 0, 0, c.width, c.height);
      resolve(alpha ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', .86)); URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(file);
  });
}

function actionVisible(name, a, row) {
  const s = row.status || row.stage;
  const rules = {
    leads: { to_project: !['won', 'lost'].includes(s), lost: !['won', 'lost'].includes(s), to_customer: !row.customer_id, to_quotation: s !== 'lost', to_survey: !['won', 'lost'].includes(s) },
    work_orders: { invoice: ['completed', 'signed', 'closed'].includes(s) && !!row.customer_id, start: ['scheduled', 'on_hold'].includes(s),
      complete: ['scheduled', 'in_progress', 'on_hold'].includes(s), hold: ['scheduled', 'in_progress'].includes(s), close: ['completed', 'signed'].includes(s),
      reopen: ['closed', 'cancelled', 'on_hold'].includes(s), follow_up: !['cancelled'].includes(s) },
    portal_users: { revoke: row.active === '1' },
    projects: { to_work_order: !!row.customer_id && !['completed', 'cancelled'].includes(s) },
    project_milestones: { invoice: s !== 'invoiced' },
    expenses: { submit: ['draft', 'rejected'].includes(s), approve: ['draft', 'submitted', 'rejected'].includes(s), reject: s === 'submitted', paid: s === 'approved' },
    purchase_orders: { receive: ['draft', 'sent', 'partial'].includes(s), bill: !['billed', 'cancelled'].includes(s) },
    supplier_bills: { pay: ['unpaid', 'partial'].includes(s) },
    activities: { done: s === 'planned' },
    service_tickets: { to_work_order: !['closed'].includes(s), take: !['resolved', 'closed'].includes(s) && row.assigned_to !== (S.boot.user.name || S.boot.user.email),
      resolve: !['resolved', 'closed'].includes(s), close: s !== 'closed', reopen: ['resolved', 'closed'].includes(s) },
    attendance_devices: { sync: row.protocol === 'dahua_http' },
    cameras: { door_open: row.has_door === '1' || row.kind === 'face_terminal', door_close: row.has_door === '1' || row.kind === 'face_terminal',
      settings: row.protocol !== 'webhook', apply_ai: row.protocol !== 'webhook' },
    camera_events: { ack: row.acknowledged !== '1' },
  };
  const r = rules[name] && rules[name][a.id];
  return r === undefined ? true : r;
}

function parsePreset(str) {
  const o = {};
  for (const kv of String(str || '').split('&')) { if (!kv) continue; const i = kv.indexOf('='); o[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1)); }
  return o;
}

async function viewRecord(m, name, id, preset) {
  const e = ENT(name);
  preset = preset || {};
  const back = preset.__back; delete preset.__back;
  const data = id ? await api('e/' + name + '/' + id) : { row: {}, lines: [], related: {} };
  const row = data.row;
  if (!id) {
    for (const f of e.fields) if (f.default !== undefined) row[f.name] = f.default === '@today' ? localToday() : String(f.default);
    Object.assign(row, preset);
  }
  const allFields = e.fields.concat(e.lines ? e.lines.fields : []);
  const refNames = [...new Set(allFields.filter(f => f.type === 'ref').map(f => f.ref))];
  const refs = {};
  await Promise.all(refNames.map(async r => { try { refs[r] = await refRows(r); } catch (err) { refs[r] = []; } }));
  const ppl = allFields.some(f => f.type === 'user') ? await people() : [];
  const canWrite = entityCan(name, 'write'), canDel = entityCan(name, 'delete');
  const autoJV = name === 'journal_entries' && row.source_type && row.source_type !== 'manual';

  // sections
  const secs = [];
  for (const f of e.fields) {
    if (f.hidden || f.form === false) continue;
    if (!secs.length || f.section) secs.push({ title: f.section || 'Details', fields: [] });
    secs[secs.length - 1].fields.push(f);
  }
  const acts = id ? (e.actions || []).filter(a => !a.panel && can(a.perm || 'write') && actionVisible(name, a, row)) : [];
  const title = id ? (row.number ? row.number : row.__label) : 'New ' + e.label.toLowerCase();
  m.innerHTML = `<div class="crumb"><a href="#${encodeURIComponent(back || 'e:' + name + ':list')}">${esc(e.plural)}</a></div>
    <h1>${hicon(e.icon)}${esc(title)}${id && (row.status || row.stage) ? ' ' + badge(e.fields.find(f => f.name === (row.status ? 'status' : 'stage')), row.status || row.stage) : ''}</h1>
    ${id && row.number && row[e.display] && e.display !== 'number' ? `<p class="sub">${esc(row[e.display])}</p>` : '<p class="sub"></p>'}
    <div class="recbar glass">
      ${canWrite && !autoJV ? '<button class="btn gold" id="rsave" data-icon="save">Save</button>' : ''}
      <button class="btn alt" id="rback" data-icon="chevronleft">Back</button>
      ${id && e.print ? `<button class="btn alt" data-act="print" data-icon="print">${name === 'work_orders' ? 'Print site visit report' : 'Print'}</button>` : ''}
      ${acts.filter(a => a.id !== 'print').map(a => `<button class="btn ${a.danger ? 'danger' : 'alt'}" data-act="${a.id}" data-icon="${a.icon}">${esc(a.label)}</button>`).join('')}
      ${id && canDel && !autoJV ? '<button class="btn danger right" id="rdel" data-icon="trash">Delete</button>' : ''}
    </div>
    ${autoJV ? `<div class="banner info">Posted automatically from <b>${esc(row.source_ref)}</b>. Change or cancel that document to change this entry.</div>` : ''}
    <datalist id="dl_people">${ppl.map(p => `<option value="${esc(p)}">`).join('')}</datalist>
    ${secs.map(s => `<section class="card formsec"><h2>${esc(s.title)}</h2><div class="fgrid">
      ${s.fields.map(f => `<div class="${f.required ? 'req ' : ''}span${f.span || 1}"><label for="f_${f.name}">${esc(f.label)}</label>${inputFor(f, row, refs, ppl)}${f.hint ? `<div class="fhint">${esc(f.hint)}</div>` : ''}</div>`).join('')}
    </div></section>`).join('')}
    ${e.lines ? `<section class="card"><div class="ch"><h2>${icon('list')}${esc(e.lines.label)}</h2><span class="right" id="ltot"></span></div><div id="lines"></div>
      ${canWrite && !autoJV ? '<button class="btn alt sm" id="addline" data-icon="plus">Add line</button>' : ''}</section>` : ''}
    <div id="extra"></div>
    <div class="related" id="related"></div>`;

  // values that are not plain inputs
  const media = {};
  $$('.sigpad', m).forEach(host => {
    const fname = host.id.slice(2);
    if (!host.querySelector('img')) sigPad(host, (url) => { media[fname] = url; });
  });
  $$('[data-sigclear]', m).forEach(b => b.onclick = () => { const host = $('#f_' + b.dataset.sigclear); media[b.dataset.sigclear] = ''; sigPad(host, (url) => { media[b.dataset.sigclear] = url; }); });
  $$('[data-sigfull]', m).forEach(b => b.onclick = () => {
    const fname = b.dataset.sigfull;
    const wrapEl = document.createElement('div');
    wrapEl.className = 'signfull';
    wrapEl.innerHTML = `<h1>${hicon('pen')}${esc(e.fields.find(f => f.name === fname).label)}</h1>
      <p class="sub">${esc(row.number || '')} · ${esc(row.customer_id__label || '')} — sign inside the box with a finger or stylus.</p>
      <div class="sigpad" id="fullpad"></div><div class="row"><button class="btn alt" id="fpclear" data-icon="x">Clear</button>
      <button class="btn alt" id="fpcancel" data-icon="chevronleft">Cancel</button><button class="btn gold right" id="fpok" data-icon="check">Accept signature</button></div>`;
    document.body.appendChild(wrapEl);
    iconize(wrapEl);
    let url = '';
    const start = () => sigPad($('#fullpad'), (u) => { url = u; });
    start();
    $('#fpclear').onclick = () => { url = ''; start(); };
    $('#fpcancel').onclick = () => wrapEl.remove();
    $('#fpok').onclick = () => {
      if (!url) return toast('Please sign first', true);
      media[fname] = url; $('#f_' + fname).innerHTML = `<img src="${url}" alt="Signature">`; wrapEl.remove();
      toast('Signature captured — press Save');
    };
  });
  $$('.imgbox', m).forEach(box => {
    const fname = box.id.slice(2);
    const pick = () => {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; if (fname === 'photo' || fname === 'receipt') inp.capture = 'environment';
      inp.onchange = async () => { try { const url = await photoToDataURL(inp.files[0]); media[fname] = url; box.innerHTML = `<img src="${url}" alt="">`; } catch (err) { toast(err.message, true); } };
      inp.click();
    };
    box.onclick = pick; box.onkeydown = (ev) => { if (ev.key === 'Enter') pick(); };
  });
  $$('[data-imgclear]', m).forEach(b => b.onclick = () => { media[b.dataset.imgclear] = ''; $('#f_' + b.dataset.imgclear).innerHTML = icon('upload') + '&nbsp;Click to add an image'; });
  $$('[data-team]', m).forEach(host => teamEditor(host, e.fields.find(f => f.name === host.dataset.team), row, canWrite && !autoJV));
  $$('.fgrid select[data-ref]', m).forEach(s => { if (!canWrite || autoJV) s.disabled = true; });
  comboRefs(m);

  // lines
  let lines = (data.lines || []).map(l => ({ ...l }));
  const lf = e.lines ? e.lines.fields : [];
  const drawLines = () => {
    if (!e.lines) return;
    if (!lines.length && !id) lines.push({});
    $('#lines').innerHTML = `<table class="ltable"><thead><tr>${lf.map(f => `<th>${esc(f.label)}</th>`).join('')}${['purchase_orders'].includes(name) ? '<th class="num">Amount</th>' : ''}<th></th></tr></thead><tbody>
      ${lines.map((l, i) => `<tr data-i="${i}">${lf.map(f => `<td class="${isNum(f) ? 'n' : ''}" style="${f.span === 2 ? 'min-width:220px' : f.type === 'ref' ? 'min-width:200px' : isNum(f) ? 'width:96px' : 'min-width:90px'}">${
        f.type === 'ref' ? `<select data-lf="${f.name}" data-ref="${esc(f.ref)}"><option value=""></option>${(refs[f.ref] || []).map(r => refOption(f.ref, r, r.id === l[f.name])).join('')}</select>`
        : `<input data-lf="${f.name}" ${isNum(f) ? 'type="number" step="any"' : ''} value="${esc(l[f.name] == null ? (f.default !== undefined ? f.default : '') : l[f.name])}">`}</td>`).join('')}
        ${name === 'purchase_orders' ? `<td class="num" style="padding-top:8px;font-weight:600">${money((Number(l.qty) || 0) * (Number(l.rate) || 0))}</td>` : ''}
        <td>${canWrite ? `<button class="xbtn" data-rm="${i}" title="Remove line">${icon('x')}</button>` : ''}</td></tr>`).join('')}</tbody></table>`;
    $$('#lines [data-lf]').forEach(inp => {
      const i = Number(inp.closest('tr').dataset.i), fname = inp.dataset.lf;
      inp.onchange = inp.oninput = () => {
        lines[i][fname] = inp.value;
        const f = lf.find(x => x.name === fname);
        if (f.fill && inp.value && inp.tagName === 'SELECT') {
          const src = (refs[f.ref] || []).find(r => r.id === inp.value);
          if (src) for (const [to, from] of Object.entries(f.fill)) lines[i][to] = src[from];
          drawLines(); return;
        }
        lineTotals();
      };
    });
    $$('#lines [data-rm]').forEach(b => b.onclick = () => { lines.splice(Number(b.dataset.rm), 1); drawLines(); });
    comboRefs($('#lines'));
    lineTotals();
  };
  const lineTotals = () => {
    if (!$('#ltot')) return;
    if (name === 'purchase_orders') {
      let sub = 0, vat = 0;
      for (const l of lines) { const v = (Number(l.qty) || 0) * (Number(l.rate) || 0); sub += v; vat += v * (Number(l.vat_rate) || 0) / 100; }
      $('#ltot').innerHTML = `Subtotal <b>${money(sub)}</b> · VAT <b>${money(vat)}</b> · Total <b>SAR ${money(sub + vat)}</b>`;
    } else if (name === 'journal_entries') {
      const d = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0), c = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
      $('#ltot').innerHTML = `Debits <b>${money(d)}</b> · Credits <b>${money(c)}</b> · ${Math.abs(d - c) < .005 ? '<span class="st tone-good">Balanced</span>' : '<span class="st tone-bad">Off by ' + money(d - c) + '</span>'}`;
    } else if (name === 'work_orders') {
      const t = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.rate) || 0), 0);
      $('#ltot').innerHTML = `Materials value <b>${money(t)}</b>`;
    }
  };
  if ($('#addline')) $('#addline').onclick = () => { lines.push({}); drawLines(); };
  drawLines();

  // collect & save
  const collect = () => {
    const b = id ? { id } : {};
    for (const f of e.fields) {
      if (f.hidden || f.readonly) continue;
      if (f.type === 'image' || f.type === 'signature') { if (media[f.name] !== undefined) b[f.name] = media[f.name]; continue; }
      const el = $('#f_' + f.name); if (!el) continue;
      if (f.type === 'bool') b[f.name] = el.checked;
      else if (f.type === 'secret') { if (el.value) b[f.name] = el.value; }
      else b[f.name] = el.value;
    }
    if (e.lines) b.lines = lines;
    return b;
  };
  if ($('#rsave')) $('#rsave').onclick = async () => {
    const btn = $('#rsave'); btn.disabled = true;
    try {
      const r = await post('e/' + name, collect());
      REF = {};
      toast((r.number || e.label) + ' saved');
      if (back && !id) return go(back);
      if (!id) { history.replaceState(null, '', '#' + encodeURIComponent('rec:' + name + ':' + r.id)); return go('rec:' + name + ':' + r.id, { nohash: true }); }
      go(S.view, { nohash: true });
    } catch (err) { toast(err.message, true); btn.disabled = false; }
  };
  $('#rback').onclick = () => go(back || ('e:' + name + ':' + (e.board && name !== 'projects' ? 'list' : 'list')));
  if ($('#rdel')) $('#rdel').onclick = () => dialog(`<h2>Delete ${esc(title)}?</h2><p class="sub">This cannot be undone.</p>
    <div class="acts"><button class="btn alt" data-close>Cancel</button><button class="btn danger" id="cdel" data-icon="trash">Delete</button></div>`, (d, close) => {
    $('#cdel', d).onclick = async () => { try { await del('e/' + name + '/' + id); close(); REF = {}; toast('Deleted'); go(back || 'e:' + name + ':list'); } catch (err) { close(); toast(err.message, true); } };
  });
  $$('[data-act]', m).forEach(b => b.onclick = () => runAction(name, b.dataset.act, row));

  // module extras
  if (name === 'attendance_devices' && id) deviceHelp($('#extra'), row);
  if (name === 'cameras' && id) cameraPanel($('#extra'), row);
  if (name === 'work_orders') woFlowPanel($('#extra'), row, id);
  if (name === 'service_tickets' && id) ticketConversation($('#extra'), row, data.messages || []);
  if (name === 'projects' && id) projectDisplayPanel($('#extra'), row);
  if (name === 'portal_users') portalUserHint($('#extra'), row, id);

  // related records
  if (id && e.related) {
    const curView = S.view;
    $('#related').innerHTML = e.related.filter(rel => data.related[rel.entity]).map(rel => {
      const re = ENT(rel.entity);
      const rows = data.related[rel.entity];
      const rc = re.fields.filter(f => f.list && !f.hidden && f.name !== rel.fk).slice(0, 6);
      return `<div class="rhead"><h2>${icon(re.icon)}${esc(re.plural)} <span class="count">(${rows.length})</span></h2>
        ${entityCan(rel.entity, 'write') ? `<button class="btn alt sm right" data-addrel="${rel.entity}" data-fk="${rel.fk}" data-icon="plus">Add ${esc(re.label.toLowerCase())}</button>` : ''}</div>
        ${rows.length ? `<div class="tw"><table class="list"><thead><tr>${re.number ? '<th>No.</th>' : ''}${rc.map(f => `<th class="${isNum(f) ? 'num' : ''}">${esc(f.label)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(r => `<tr class="click" data-rel="${rel.entity}" data-id="${esc(r.id)}">${re.number ? `<td><b>${esc(r.number)}</b></td>` : ''}${rc.map(f => `<td class="${isNum(f) ? 'num' : ''}">${cell(f, r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
        : `<div class="empty" style="padding:16px">None yet.</div>`}`;
    }).join('');
    $$('[data-addrel]').forEach(b => b.onclick = () => go('enew:' + b.dataset.addrel + '|' + b.dataset.fk + '=' + encodeURIComponent(id) + '&__back=' + encodeURIComponent(curView)));
    $$('#related tr[data-rel]').forEach(tr => tr.onclick = () => go('rec:' + tr.dataset.rel + ':' + tr.dataset.id));
  }
}

async function runAction(name, actId, row) {
  const e = ENT(name);
  const a = (e.actions || []).find(x => x.id === actId) || { id: actId };
  if (actId === 'print') return window.open('/print/' + name + '/' + row.id + '?print=1', '_blank');
  if (name === 'cameras' && actId === 'settings') return go('sec:device:' + row.id);
  if (name === 'cameras' && actId === 'simulate') return simulateDialog(row, () => go(S.view, { nohash: true }));
  if (name === 'cameras' && actId === 'call') return callCamera(row);  if (a.create) {
    const pre = Object.entries(a.preset || {}).map(([k, v]) => {
      const val = v === '@id' ? row.id : v === '@balance' ? row.__balance : String(v).startsWith('@') ? row[String(v).slice(1)] : v;
      return encodeURIComponent(k) + '=' + encodeURIComponent(val || '');
    }).join('&');
    return go('enew:' + a.create + '|' + pre + '&__back=' + encodeURIComponent(S.view));
  }
  const exec = async (body) => {
    try {
      const r = await post('e/' + name + '/' + row.id + '/do/' + actId, body || {});
      REF = {};
      if (actId === 'test' || actId === 'sync') {
        dialog(`<h2>${icon(r.ok === false ? 'alert' : 'check')} ${esc(a.label)}</h2><p class="sub">${esc(r.message || 'Done')}</p><div class="acts"><button class="btn gold" data-close>OK</button></div>`);
        return go(S.view, { nohash: true });
      }
      toast(r.message || 'Done');
      if (r.secret) { showPortalSecret(r.secret); return go(S.view, { nohash: true }); }
      if (r.open && r.open.print) { window.open(r.open.print + '?print=1', '_blank'); return; }
      if (r.open && r.open.view) return go(r.open.view);
      if (r.open && r.open.entity) return go('rec:' + r.open.entity + ':' + r.open.id);
      go(S.view, { nohash: true });
    } catch (err) {
      if (actId === 'test' || actId === 'sync') dialog(`<h2>${icon('alert')} ${esc(a.label)}</h2><p class="sub">${esc(err.message)}</p>
        <p class="hint">Check the IP address, port, username and password, and that this server can reach the terminal on the network.</p><div class="acts"><button class="btn gold" data-close>OK</button></div>`);
      else toast(err.message, true);
    }
  };
  if (a.prompt) {
    return dialog(`<h2>${esc(a.label)}</h2><p class="sub">${esc(a.prompt)}</p><textarea id="preason" rows="3"></textarea>
      <div class="acts"><button class="btn alt" data-close>Cancel</button><button class="btn ${a.danger ? 'danger' : 'gold'}" id="pok">${esc(a.label)}</button></div>`,
    (d, close) => { $('#pok', d).onclick = () => { close(); exec({ reason: $('#preason', d).value }); }; });
  }
  exec();
}

/* how to connect a terminal, per protocol */
function deviceHelp(host, d) {
  const origin = location.origin;
  const box = (label, val) => `<div style="margin-bottom:10px"><label>${esc(label)}</label><div class="copybox"><input readonly value="${esc(val)}"><button class="btn alt sm" data-copy="${esc(val)}" data-icon="copy">Copy</button></div></div>`;
  let body = '';
  if (d.protocol === 'dahua_http') body = `<p class="sub">SOP connects to the terminal and downloads its access records (face, card, fingerprint) over the Dahua HTTP API.</p>
    <ol class="hint" style="font-size:13px"><li>On the terminal (or its web page): <b>Network → TCP/IP</b>, give it a fixed IP on the same network as this SOP server.</li>
    <li>Enter that IP, port (80, or 443 with HTTPS) and the terminal's admin username and password here, then <b>Test connection</b>.</li>
    <li>In each employee's record, set <b>Terminal user ID</b> to the person's User ID on the terminal.</li>
    <li>Press <b>Download punches now</b>, or set <i>Settings → tna_auto_sync_min</i> (for example 10) to download automatically every N minutes.</li></ol>`;
  else if (d.protocol === 'zk_adms') body = `<p class="sub">The ZKTeco terminal sends each punch to SOP as it happens (ADMS / "Cloud server" push).</p>
    ${box('Server address', location.hostname)}${box('Server port', location.port || (location.protocol === 'https:' ? '443' : '80'))}
    <ol class="hint" style="font-size:13px"><li>On the terminal: <b>COMM → Cloud Server Setting</b> (ADMS). Enter the address and port above; turn domain name off for an IP; HTTPS off unless SOP runs on HTTPS.</li>
    <li>Make sure the <b>Serial no.</b> on this page matches the terminal (System info → Device info).</li>
    <li>In each employee's record, set <b>Terminal user ID</b> to the person's PIN / user ID on the terminal.</li></ol>`;
  else if (d.protocol === 'webhook') body = `<p class="sub">Any terminal, access-control software or middleware can POST punches as JSON to this device's private address.</p>
    ${box('Webhook URL (POST, JSON)', origin + '/hook/attendance/' + d.push_token)}
    <div class="mono" style="background:rgba(255,255,255,.7);border-radius:10px;padding:10px 12px;white-space:pre;overflow:auto">{"records":[{"user_id":"101","time":"2026-12-12 08:02:11","direction":"in","method":"face"}]}</div>
    <p class="hint">Also accepts Dahua-style keys (UserID, CreateTime as Unix seconds, Type Entry/Exit). Keep the URL private: anyone with it can add punches.</p>`;
  else body = `<p class="sub">Export punches from the terminal software as CSV and import them under <a href="#tna%3Aimport">Attendance → Import punches</a>.</p>`;
  host.innerHTML = `<section class="card"><div class="ch"><h2>${icon('plug')}Connect this terminal</h2>
    <span class="right">${d.last_sync_at ? 'Last contact ' + esc(fmtDT(d.last_sync_at)) : 'No contact yet'}</span></div>${body}
    ${d.last_sync_result ? `<div class="banner ${/fail/i.test(d.last_sync_result) ? '' : 'good'}" style="margin:10px 0 0">${esc(d.last_sync_result)}</div>` : ''}</section>`;
  $$('[data-copy]', host).forEach(b => b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); } catch (err) { toast('Select and copy the text', true); } });
}

/* ---------------- routing ---------------- */
async function moduleRoute(m, view) {
  REF = {};
  let x;
  if ((x = /^e:([a-z_]+):(list|board)$/.exec(view)) && ENT(x[1])) { await viewEntityList(m, x[1], x[2]); return true; }
  if ((x = /^rec:([a-z_]+):(.+)$/.exec(view)) && ENT(x[1])) { await viewRecord(m, x[1], x[2]); return true; }
  if ((x = /^enew:([a-z_]+)(?:\|(.*))?$/.exec(view)) && ENT(x[1])) { await viewRecord(m, x[1], null, parsePreset(x[2])); return true; }
  if (view === 'crm360') { await viewCrmList(m); return true; }
  if (view.startsWith('crm360:')) { await viewCrm360(m, view.slice(7)); return true; }
  if (view === 'leads:due') { await viewFollowups(m); return true; }
  if (view === 'svc:tracker') { await viewWoTracker(m); return true; }
  if (view === 'svc:helpdesk') { await viewHelpdesk(m); return true; }
  if (view === 'svc:blank') { await viewBlankSheet(m); return true; }
  if (view === 'proj:dash') { await viewProjectDashboards(m); return true; }
  if (view.startsWith('proj:dash:')) { await viewProjectDashboard(m, view.slice(10)); return true; }
  if (view === 'expenses:summary') { await viewExpenseSummary(m); return true; }
  if (view.startsWith('acc:')) { await viewAccounts(m, view.slice(4)); return true; }
  if (view.startsWith('tna:')) { await viewTna(m, view.slice(4)); return true; }
  if (view.startsWith('search:')) { await viewSearch(m, view.slice(7)); return true; }
  if (view === 'sec:live') { await viewSecLive(m); return true; }
  if (view === 'sec:analytics') { await viewSecAnalytics(m); return true; }
  if (view.startsWith('sec:device:')) { await viewSecDevice(m, view.slice(11)); return true; }
  if (view === 'sec:rules' || view.startsWith('sec:rules:')) { await viewSmartRules(m, view.slice(10)); return true; }
  if (view === 'sec:intercom') { await viewIntercom(m); return true; }
  if (view === 'data') { await viewData(m); return true; }
  if (view === 'demo') { await viewDemo(m); return true; }
  return false;
}

/* ---------------- dashboard ---------------- */
async function viewDashboard(m) {
  const d = await api('r/dashboard');
  const k = d.kpi;
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const name = (S.boot.user.name || '').split(' ')[0];
  const stat = (v, label, ic, go2, cls, small) => `<button class="stat ${cls || ''}" data-go="${go2}"><span class="si">${icon(ic)}</span><b>${v}</b><span>${esc(label)}</span>${small ? `<small>${small}</small>` : ''}</button>`;
  const quick = [
    ['new:QT', 'Quotation', 'file', 'write'], ['new:INV', 'VAT invoice', 'receipt', 'write'], ['enew:leads', 'Lead', 'target', 'write'],
    ['enew:service_tickets', 'Ticket', 'ticket', 'write'], ['enew:work_orders', 'Work order', 'wrench', 'write'], ['enew:expenses', 'Expense', 'wallet', 'write'],
    ['enew:purchase_orders', 'Purchase order', 'cart', 'write'], ['enew:projects', 'Project', 'kanban', 'write'],
  ].filter(q => can(q[3]));
  const sd = d.security;
  m.innerHTML = `
    ${d.demo_loaded ? `<div class="banner warn demo-banner">${icon('layers')}<span><b>Demo data is loaded.</b> The records you see are samples for trying SOP. Remove them before going live.</span>
      ${can('settings') ? '<button class="btn alt sm right" data-go="demo" data-icon="trash">Remove demo data</button>' : ''}</div>` : ''}
    <section class="hero"><h1>${esc(hello)}${name ? ', ' + esc(name) : ''}</h1>
      <p>${esc(S.boot.company.name)} · ${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
      <div class="hk"><div><b>SAR ${money(k.sales_month)}</b><span>Invoiced this month</span></div><div><b>SAR ${money(k.received_month)}</b><span>Received this month</span></div>
        <div><b>SAR ${money(k.sales_year)}</b><span>Invoiced this year</span></div><div><b>SAR ${money(k.weighted_pipeline)}</b><span>Weighted pipeline</span></div></div></section>
    ${quick.length ? `<div class="quick">${quick.map(q => `<button data-go="${q[0]}">${icon('plus')}${esc(q[1])}</button>`).join('')}</div>` : ''}
    <div class="stats" style="margin-bottom:14px">
      ${stat('SAR ' + short(k.receivable), 'Receivable', 'arrowdown', can('accounts') ? 'acc:ar' : 'docs', k.receivable > 0 ? 'info' : '')}
      ${stat('SAR ' + short(k.payable), 'Payable to suppliers', 'arrowup', can('accounts') ? 'acc:ap' : 'e:supplier_bills:list', k.payable > 0 ? 'warn' : '')}
      ${stat(k.quotes_open_count, 'Open quotations', 'file', 'docs', '', 'SAR ' + money(k.quotes_open))}
      ${stat(k.leads_open, 'Open leads', 'target', 'e:leads:board', '', k.followups_due ? k.followups_due + ' follow-up(s) due' : 'SAR ' + short(k.pipeline_value) + ' pipeline')}
      ${stat(k.tickets_open, 'Open service tickets', 'ticket', 'e:service_tickets:board', k.tickets_open ? 'warn' : '')}
      ${stat(k.wo_today, 'Site visits today', 'wrench', 'e:work_orders:board', '', (k.wo_to_sign ? k.wo_to_sign + ' to sign · ' : '') + (k.wo_to_invoice ? k.wo_to_invoice + ' to invoice' : ''))}
      ${stat(k.projects_active, 'Projects in progress', 'kanban', 'e:projects:board', k.tasks_overdue ? 'bad' : '', k.tasks_overdue ? k.tasks_overdue + ' overdue task(s)' : '')}
      ${stat(k.expenses_pending, 'Expenses to approve', 'wallet', 'e:expenses:board', k.expenses_pending ? 'warn' : '', 'SAR ' + money(k.expenses_pending_value))}
      ${d.attendance ? stat(d.attendance.present + ' / ' + d.attendance.employees, 'Present today', 'fingerprint', 'tna:today', d.attendance.absent ? 'bad' : '', d.attendance.late ? d.attendance.late + ' late · ' + d.attendance.absent + ' absent' : d.attendance.absent + ' absent') : ''}
      ${sd ? stat(sd.alerts, 'Security alerts open', 'shield', 'e:camera_events:list', sd.alerts ? 'bad' : '', sd.events_today + ' camera event(s) today · ' + sd.camera_count + ' camera(s)') : ''}
    </div>
    ${sd && sd.cameras.length ? `<section class="card dh-live"><div class="ch"><h2>${icon('camera')}Live view</h2>
      <span class="right row"><button class="btn alt sm" data-go="sec:live" data-icon="grid">All cameras</button><button class="btn alt sm" data-go="sec:analytics" data-icon="chart">AI analytics</button></span></div>
      <div class="dh livewrap dash"><div class="camgrid n${Math.min(4, sd.cameras.length)}" id="dcams">${sd.cameras.map(camTile).join('')}</div>
      <aside class="livepanel" id="dcside"></aside></div></section>` : ''}
    <div class="dgrid">
      <section class="card c8"><div class="ch"><h2>${icon('chart')}Sales and costs, last 12 months</h2>
        <div class="legend right"><span><i style="background:#1E9A2C"></i>Invoiced</span><span><i style="background:#4A64B0"></i>Costs (expenses + bills)</span></div></div>
        <div class="chartbox" id="chart"></div></section>
      <section class="card c4"><div class="ch"><h2>${icon('calendar')}Next 7 days</h2></div><div class="agenda" id="agenda"></div></section>
      <section class="card c6"><div class="ch"><h2>${icon('target')}Lead pipeline</h2><span class="right">SAR ${money(k.pipeline_value)} open</span></div><div class="funnel" id="funnel"></div></section>
      <section class="card c6"><div class="ch"><h2>${icon('kanban')}Active projects</h2></div><div id="dproj"></div></section>
      <section class="card c6"><div class="ch"><h2>${icon('star')}Top customers by sales</h2></div><div id="dtop"></div></section>
      <section class="card c6"><div class="ch"><h2>${icon('history')}Recent activity</h2></div><div class="feed" id="dfeed"></div></section>
    </div>`;
  $$('[data-go]', m).forEach(b => b.onclick = () => go(b.dataset.go));
  if (sd && sd.cameras.length) {
    /* the panel beside the dashboard cameras: attendance counting first when a camera does it */
    const panel = livePanel($('#dcside'), { tab: sd.cameras.some(isAtt) ? 'att' : 'events', id: 'dcfeed' });
    const lp = { cameras: sd.cameras, events: sd.events, alerts: sd.alerts, flow: sd.flow };
    wireCamTiles($('#dcams'), sd.cameras, null, (id, fromAi) => panel.pick(id, fromAi));
    const loop = liveLoop($('#dcams'), { update: (x) => panel.update({ ...x, cameras: x.cameras.filter(c => sd.cameras.some(s => s.id === c.id)) }) }, 12, 4000);
    loop.prime(lp);
  }
  drawBarChart($('#chart'), d.series);
  const maxP = Math.max(1, ...d.pipeline.filter(p => !['won', 'lost'].includes(p.stage)).map(p => p.count));
  $('#funnel').innerHTML = d.pipeline.map(p => `<div class="fr"><span>${esc(p.label)}</span><div class="fb" title="${p.count} lead(s)">
    <i style="width:${['won', 'lost'].includes(p.stage) ? 0 : Math.round(p.count / maxP * 100)}%;${p.stage === 'won' ? 'background:#1E9A2C' : ''}"></i></div>
    <span class="fv">${p.count} · ${short(p.value)}</span></div>`).join('');
  const t0 = localToday();
  $('#agenda').innerHTML = d.agenda.length ? d.agenda.map(a => `<div class="ai" data-ent="${a.entity}" data-id="${esc(a.id)}">
    <div class="dt ${a.date < t0 ? 'late' : ''}">${Number(a.date.slice(8))}<small>${fmtDate(a.date).split(' ')[1]}</small></div>
    <div class="tx"><b>${esc(a.title)}</b><span>${esc(a.kind)}${a.time ? ' · ' + esc(a.time) : ''}${a.who ? ' · ' + esc(a.who) : ''}</span></div></div>`).join('')
    : `<div class="empty" style="padding:18px">Nothing scheduled.</div>`;
  $$('#agenda .ai').forEach(x => x.onclick = () => go('rec:' + x.dataset.ent + ':' + x.dataset.id));
  $('#dproj').innerHTML = d.projects.length ? `<table class="list"><tbody>${d.projects.map(p => `<tr class="click" data-id="${esc(p.id)}"><td><b>${esc(p.number)}</b><div class="sm">${esc(p.name)}</div></td>
    <td class="sm">${esc(p.customer)}</td><td style="width:38%">${prog(p.progress)}</td></tr>`).join('')}</tbody></table>` : `<div class="empty" style="padding:18px">No active projects.</div>`;
  $$('#dproj tr').forEach(tr => tr.onclick = () => go('rec:projects:' + tr.dataset.id));
  const maxC = Math.max(1, ...d.top_customers.map(c => c.total));
  $('#dtop').innerHTML = d.top_customers.length ? `<div class="funnel">${d.top_customers.map(c => `<div class="fr"><span title="${esc(c.name)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.name)}</span>
    <div class="fb"><i style="width:${Math.round(c.total / maxC * 100)}%"></i></div><span class="fv">${short(c.total)}</span></div>`).join('')}</div>` : `<div class="empty" style="padding:18px">No invoices yet.</div>`;
  $('#dfeed').innerHTML = d.recent.map(r => `<div class="fi"><time>${esc(fmtDT(r.at).split(',')[0])}</time><span><b>${esc(r.user_name)}</b> ${esc(r.summary || r.action + ' ' + r.entity)}</span></div>`).join('') || '<div class="empty" style="padding:18px">No activity yet.</div>';
}

/* grouped bars, two series, one axis, hover tooltip per month */
function drawBarChart(host, series) {
  const W = 720, H = 250, P = { l: 44, r: 8, t: 10, b: 26 };
  const max = Math.max(4, ...series.map(s => Math.max(s.sales, s.costs)));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step / (max / step > 5 ? 2 : 1)) * step * (max / step > 5 ? 2 : 1);
  const y = (v) => P.t + (H - P.t - P.b) * (1 - v / top);
  const gw = (W - P.l - P.r) / series.length, bw = Math.min(16, (gw - 10) / 2);
  const bar = (x, v, color) => { const h = Math.max(0, y(0) - y(v)); if (!h) return ''; const r = Math.min(4, h, bw / 2);
    return `<path d="M${x} ${y(0)}V${y(v) + r}Q${x} ${y(v)} ${x + r} ${y(v)}H${x + bw - r}Q${x + bw} ${y(v)} ${x + bw} ${y(v) + r}V${y(0)}Z" fill="${color}"/>`; };
  let g = '';
  for (let i = 0; i <= 4; i++) { const v = top * i / 4; g += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" stroke="rgba(17,40,22,.12)"/><text x="${P.l - 6}" y="${y(v) + 4}" text-anchor="end" font-size="10.5" fill="#4A564D">${short(v)}</text>`; }
  series.forEach((s, i) => {
    const x0 = P.l + gw * i + (gw - bw * 2 - 2) / 2;
    g += bar(x0, s.sales, '#1E9A2C') + bar(x0 + bw + 2, s.costs, '#4A64B0');
    g += `<text x="${P.l + gw * i + gw / 2}" y="${H - 8}" text-anchor="middle" font-size="10.5" fill="#4A564D">${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(s.month.slice(5)) - 1]}</text>`;
    g += `<rect data-i="${i}" x="${P.l + gw * i}" y="${P.t}" width="${gw}" height="${H - P.t - P.b}" fill="transparent"/>`;
  });
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Invoiced and costs per month">${g}<line x1="${P.l}" x2="${W - P.r}" y1="${y(0)}" y2="${y(0)}" stroke="rgba(17,40,22,.4)"/></svg><div class="tip"></div>`;
  const tip = host.querySelector('.tip');
  host.querySelectorAll('rect[data-i]').forEach(r => {
    r.onmouseenter = () => {
      const s = series[Number(r.dataset.i)];
      const box = host.getBoundingClientRect(), rb = r.getBoundingClientRect();
      tip.innerHTML = `<b>${fmtDate(s.month + '-01').split(' ').slice(1).join(' ')}</b><br>Invoiced SAR ${money(s.sales)}<br>Received SAR ${money(s.received)}<br>Costs SAR ${money(s.costs)}`;
      tip.style.left = (rb.left - box.left + rb.width / 2) + 'px'; tip.style.top = (rb.top - box.top + 20) + 'px'; tip.style.opacity = 1;
      r.setAttribute('fill', 'rgba(39,187,54,.06)');
    };
    r.onmouseleave = () => { tip.style.opacity = 0; r.setAttribute('fill', 'transparent'); };
  });
}

/* ---------------- CRM ---------------- */
async function viewCrmList(m) {
  const rows = await api('r/crm360');
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('eye')}Customer 360</h1><p class="sub">Every customer with sales, balance and open work at a glance.</p></div>
    <div class="row"><button class="btn gold" id="ncust" data-icon="plus">New customer</button></div></div>
    <div class="toolbar"><div class="search">${icon('search')}<input id="cq" type="search" placeholder="Search customers…"></div></div><div id="cbody"></div>`;
  $('#ncust').onclick = () => go('customers');
  const draw = (q) => {
    const vs = rows.filter(r => !q || (r.name + ' ' + r.city + ' ' + r.contact).toLowerCase().includes(q.toLowerCase()));
    $('#cbody').innerHTML = vs.length ? `<div class="tw"><table class="list"><thead><tr><th>Customer</th><th>City</th><th class="num">Invoiced</th><th class="num">Outstanding</th>
      <th class="num">Open leads</th><th class="num">Projects</th><th class="num">Open tickets</th><th>Last activity</th></tr></thead><tbody>
      ${vs.map(r => `<tr class="click" data-id="${esc(r.id)}"><td><b>${esc(r.name)}</b><div class="sm">${esc(r.contact || '')}${r.phone ? ' · ' + esc(r.phone) : ''}</div></td><td class="sm">${esc(r.city)}</td>
        <td class="num">${money(r.invoiced)}</td><td class="num ${r.outstanding > 0 ? 'neg' : ''}">${money(r.outstanding)}</td><td class="num">${r.leads_open || ''}</td>
        <td class="num">${r.projects || ''}</td><td class="num">${r.tickets_open || ''}</td><td class="sm">${esc(fmtDate(r.last_activity))}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">${icon('users')}No customers.</div>`;
    $$('#cbody tr[data-id]').forEach(tr => tr.onclick = () => go('crm360:' + tr.dataset.id));
  };
  $('#cq').oninput = (e) => draw(e.target.value);
  draw('');
}

async function viewCrm360(m, id) {
  const d = await api('r/crm360?customer=' + encodeURIComponent(id));
  const c = d.customer;
  const mini = (ent, rows, cols) => {
    const e = ENT(ent);
    const fs = cols.map(n => e.fields.find(f => f.name === n));
    return rows.length ? `<div class="tw"><table class="list"><thead><tr>${e.number ? '<th>No.</th>' : ''}${fs.map(f => `<th class="${isNum(f) ? 'num' : ''}">${esc(f.label)}</th>`).join('')}</tr></thead><tbody>
      ${rows.map(r => `<tr class="click" data-ent="${ent}" data-id="${esc(r.id)}">${e.number ? `<td><b>${esc(r.number)}</b></td>` : ''}${fs.map(f => `<td class="${isNum(f) ? 'num' : ''}">${cell(f, r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
      : '<div class="empty" style="padding:14px">None.</div>';
  };
  const pre = (ent, extra) => 'enew:' + ent + '|customer_id=' + encodeURIComponent(id) + (extra || '') + '&__back=' + encodeURIComponent('crm360:' + id);
  m.innerHTML = `<div class="crumb"><a href="#crm360">Customer 360</a></div>
    <h1>${hicon('building')}${esc(c.name)}${c.name_ar ? ` <span class="ar">${esc(c.name_ar)}</span>` : ''}</h1>
    <p class="sub">${esc([c.address1, c.city, c.country].filter(Boolean).join(' · '))}${c.trn ? ' · TRN ' + esc(c.trn) : ''}${c.phone ? ' · ' + esc(c.phone) : ''}${c.email ? ' · ' + esc(c.email) : ''}</p>
    <div class="quick">
      <button data-go="${pre('activities')}">${icon('calendar')}Log activity</button><button data-go="${pre('leads')}">${icon('target')}New lead</button>
      <button data-go="${pre('service_tickets')}">${icon('ticket')}New ticket</button><button data-go="${pre('work_orders', '&source=customer_request')}">${icon('wrench')}Visit request</button>
      <button data-go="${pre('work_orders', '&source=after_sales&work_type=corrective_maintenance')}">${icon('wrench')}After-sales service</button>
      <button data-go="${pre('contacts')}">${icon('contact')}Add contact</button><button data-go="new:QT">${icon('file')}Quotation</button></div>
    <div class="stats" style="margin-bottom:14px">
      <div class="stat"><span class="si">${icon('receipt')}</span><b>SAR ${short(c.invoiced)}</b><span>Invoiced</span></div>
      <div class="stat ${c.outstanding > 0 ? 'warn' : ''}"><span class="si">${icon('arrowdown')}</span><b>SAR ${short(c.outstanding)}</b><span>Outstanding</span></div>
      <div class="stat info"><span class="si">${icon('file')}</span><b>SAR ${short(c.quoted)}</b><span>Quoted</span></div>
      <div class="stat"><span class="si">${icon('target')}</span><b>${c.leads_open}</b><span>Open leads</span></div>
      <div class="stat"><span class="si">${icon('ticket')}</span><b>${c.tickets_open}</b><span>Open tickets</span></div></div>
    <div class="dgrid">
      <section class="card c6"><div class="ch"><h2>${icon('contact')}Contacts</h2></div>${mini('contacts', d.contacts, ['name', 'designation', 'phone', 'email'])}</section>
      <section class="card c6"><div class="ch"><h2>${icon('calendar')}Activities</h2></div>${mini('activities', d.activities, ['subject', 'type', 'status', 'due_date'])}</section>
      <section class="card c12"><div class="ch"><h2>${icon('files')}Documents</h2></div>${d.docs.length ? `<div class="tw"><table class="list"><thead><tr><th>No.</th><th>Type</th><th>Date</th><th>Subject</th><th>Status</th><th class="num">Total</th></tr></thead><tbody>
        ${d.docs.map(x => `<tr class="click" data-doc="${esc(x.id)}"><td><b>${esc(x.number)}</b></td><td><span class="pill ${esc(x.doc_type)}">${esc(x.doc_type)}</span></td><td>${esc(fmtDate(x.doc_date))}</td>
        <td>${esc(x.subject)}</td><td><span class="st ${toneOf(x.status)}">${esc(x.status)}</span></td><td class="num">${money(x.total)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty" style="padding:14px">None.</div>'}</section>
      <section class="card c6"><div class="ch"><h2>${icon('target')}Leads</h2></div>${mini('leads', d.leads, ['title', 'stage', 'est_value'])}</section>
      <section class="card c6"><div class="ch"><h2>${icon('kanban')}Projects</h2></div>${mini('projects', d.projects, ['name', 'status', 'progress'])}</section>
      <section class="card c6"><div class="ch"><h2>${icon('wrench')}Work orders</h2></div>${mini('work_orders', d.work_orders, ['work_type', 'status', 'visit_date'])}</section>
      <section class="card c6"><div class="ch"><h2>${icon('ticket')}Service tickets</h2></div>${mini('service_tickets', d.tickets, ['subject', 'status', 'priority'])}</section>
      <section class="card c12" id="portalcard"></section>
    </div>`;
  portalCard($('#portalcard', m), c, d.portal_users || []);
  $$('[data-go]', m).forEach(b => b.onclick = () => go(b.dataset.go));
  $$('tr[data-ent]', m).forEach(tr => tr.onclick = () => go('rec:' + tr.dataset.ent + ':' + tr.dataset.id));
  $$('tr[data-doc]', m).forEach(tr => tr.onclick = () => go('edit:' + tr.dataset.doc));
}

async function viewFollowups(m) {
  const rows = await api('r/followups?days=0');
  const e = ENT('leads');
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('bell')}Follow-ups due</h1><p class="sub">Open leads whose next follow-up is today or overdue.</p></div></div>
    ${rows.length ? `<div class="tw"><table class="list"><thead><tr><th>No.</th><th>Lead</th><th>Prospect</th><th>Stage</th><th>Owner</th><th>Due</th><th class="num">Value</th><th></th></tr></thead><tbody>
    ${rows.map(r => `<tr><td><b>${esc(r.number)}</b></td><td><a href="#${encodeURIComponent('rec:leads:' + r.id)}">${esc(r.title)}</a></td><td>${esc(r.company_name || r.customer_id__label)}<div class="sm">${esc(r.contact_name)} ${esc(r.phone)}</div></td>
      <td>${badge(e.fields.find(f => f.name === 'stage'), r.stage)}</td><td class="sm">${esc(r.owner)}</td><td class="${r.next_followup < localToday() ? 'neg' : ''}">${esc(fmtDate(r.next_followup))}</td>
      <td class="num">${money(r.est_value)}</td><td><button class="btn alt sm" data-fu="${esc(r.id)}" data-icon="phone">Log follow-up</button></td></tr>`).join('')}</tbody></table></div>`
    : `<div class="empty">${icon('check')}All caught up — no follow-ups due.</div>`}`;
  $$('[data-fu]').forEach(b => b.onclick = () => go('enew:lead_followups|lead_id=' + encodeURIComponent(b.dataset.fu) + '&__back=leads%3Adue'));
}

async function viewExpenseSummary(m) {
  const from = S.expFrom || localToday().slice(0, 7) + '-01', to = S.expTo || localToday();
  const d = await api('r/expenses?from=' + from + '&to=' + to);
  const table = (rows, label) => {
    const max = Math.max(1, ...rows.map(r => r.total));
    return rows.length ? `<table class="list"><thead><tr><th>${label}</th><th class="num">Count</th><th style="width:30%"></th><th class="num">Approved</th><th class="num">Pending</th><th class="num">Total</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>${esc(r.name)}</td><td class="num">${r.count}</td><td><div class="prog"><i style="width:${Math.round(r.total / max * 100)}%"></i></div></td>
      <td class="num">${money(r.approved)}</td><td class="num">${money(r.pending)}</td><td class="num"><b>${money(r.total)}</b></td></tr>`).join('')}</tbody></table>` : '<div class="empty" style="padding:16px">No expenses in this period.</div>';
  };
  m.innerHTML = `<div class="pagehead"><div><h1>${hicon('chart')}Expense summary</h1><p class="sub">${d.count} expense(s) · SAR ${money(d.total)} (rejected excluded)</p></div></div>
    <div class="toolbar"><label style="margin:0">From</label><input type="date" id="xf" value="${from}" style="width:auto"><label style="margin:0">To</label><input type="date" id="xt" value="${to}" style="width:auto">
      <button class="btn alt sm" id="xgo" data-icon="refresh">Show</button></div>
    <div class="dgrid"><section class="card c6"><div class="ch"><h2>${icon('tag')}By category</h2></div>${table(d.by_category, 'Category')}</section>
    <section class="card c6"><div class="ch"><h2>${icon('kanban')}By project</h2></div>${table(d.by_project, 'Project')}</section></div>`;
  $('#xgo').onclick = () => { S.expFrom = $('#xf').value; S.expTo = $('#xt').value; go(S.view, { nohash: true }); };
}

/* ---------------- accounts reports ---------------- */
async function viewAccounts(m, rep) {
  const y = localToday().slice(0, 4);
  const R = S.accR = S.accR || { from: y + '-01-01', to: localToday(), account: '' };
  const range = (both) => `<div class="toolbar noprint">${both ? `<label style="margin:0">From</label><input type="date" id="rf" value="${R.from}" style="width:auto">` : ''}
    <label style="margin:0">${both ? 'To' : 'As of'}</label><input type="date" id="rt" value="${R.to}" style="width:auto"><button class="btn alt sm" id="rgo" data-icon="refresh">Show</button>
    <button class="btn alt sm right" onclick="print()" data-icon="print">Print</button></div>`;
  const wire = () => { if ($('#rgo')) $('#rgo').onclick = () => { if ($('#rf')) R.from = $('#rf').value; R.to = $('#rt').value; if ($('#racc')) R.account = $('#racc').value; go(S.view, { nohash: true }); }; };
  const acct = (id, code, nm) => id ? `<a href="#acc%3Agl" data-acc="${esc(id)}">${esc(code)} · ${esc(nm)}</a>` : esc(nm);
  const linkAcc = () => $$('[data-acc]', m).forEach(a => a.onclick = (ev) => { ev.preventDefault(); R.account = a.dataset.acc; go('acc:gl'); });
  const head = (ic, t, s) => `<div class="pagehead"><div><h1>${hicon(ic)}${t}</h1><p class="sub">${s}</p></div></div>`;
  if (rep === 'tb') {
    const d = await api('r/tb?to=' + R.to);
    m.innerHTML = head('scale', 'Trial balance', 'All posted entries up to ' + fmtDate(d.to) + '.') + range(false) +
      `<div class="tw"><table class="list rep"><thead><tr><th>Account</th><th>Type</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead><tbody>
      ${d.rows.map(r => `<tr><td>${acct(r.id, r.code, r.name)}</td><td class="sm">${esc(r.type)}</td><td class="num">${r.debit ? money(r.debit) : ''}</td><td class="num">${r.credit ? money(r.credit) : ''}</td></tr>`).join('')}
      <tr class="grand"><td colspan="2">Total ${Math.abs(d.total_debit - d.total_credit) < .01 ? '· balanced' : '· NOT balanced'}</td><td class="num">${money(d.total_debit)}</td><td class="num">${money(d.total_credit)}</td></tr></tbody></table></div>`;
  } else if (rep === 'pl') {
    const d = await api('r/pl?from=' + R.from + '&to=' + R.to);
    const rows = (list) => list.map(r => `<tr><td class="lvl1">${acct(r.id, r.code, r.name)}</td><td class="num">${money(r.amount)}</td></tr>`).join('');
    m.innerHTML = head('chart', 'Profit &amp; loss', fmtDate(d.from) + ' to ' + fmtDate(d.to)) + range(true) +
      `<div class="tw"><table class="list rep"><tbody><tr><td><b>Income</b></td><td></td></tr>${rows(d.income)}<tr class="tot"><td>Total income</td><td class="num">${money(d.total_income)}</td></tr>
      <tr><td><b>Expenses</b></td><td></td></tr>${rows(d.expense)}<tr class="tot"><td>Total expenses</td><td class="num">${money(d.total_expense)}</td></tr>
      <tr class="grand"><td>Net ${d.net >= 0 ? 'profit' : 'loss'}</td><td class="num">SAR ${money(d.net)}</td></tr></tbody></table></div>`;
  } else if (rep === 'bs') {
    const d = await api('r/bs?to=' + R.to);
    const block = (t, list, tot) => `<tr><td><b>${t}</b></td><td></td></tr>${list.map(r => `<tr><td class="lvl1">${acct(r.id, r.code, r.name)}</td><td class="num">${money(r.amount)}</td></tr>`).join('')}<tr class="tot"><td>Total ${t.toLowerCase()}</td><td class="num">${money(tot)}</td></tr>`;
    m.innerHTML = head('layers', 'Balance sheet', 'As of ' + fmtDate(d.to)) + range(false) +
      `<div class="dgrid"><section class="c6"><table class="list rep"><tbody>${block('Assets', d.asset, d.total_assets)}</tbody></table></section>
      <section class="c6"><table class="list rep"><tbody>${block('Liabilities', d.liability, d.total_liabilities)}${block('Equity', d.equity, d.total_equity)}
      <tr class="grand"><td>Liabilities + equity</td><td class="num">${money(d.total_liabilities + d.total_equity)}</td></tr></tbody></table></section></div>`;
  } else if (rep === 'gl') {
    const accs = await refRows('accounts');
    if (!R.account && accs.length) R.account = (accs.find(a => a.code === '1100') || accs[0]).id;
    const d = R.account ? await api('r/gl?account=' + R.account + '&from=' + R.from + '&to=' + R.to) : null;
    m.innerHTML = head('ledger', 'Ledger', d ? esc(d.account.code + ' · ' + d.account.name) : '') +
      `<div class="toolbar noprint"><select id="racc" style="min-width:260px">${accs.map(a => `<option value="${esc(a.id)}" ${a.id === R.account ? 'selected' : ''}>${esc(a.__label)}</option>`).join('')}</select>
      <label style="margin:0">From</label><input type="date" id="rf" value="${R.from}" style="width:auto"><label style="margin:0">To</label><input type="date" id="rt" value="${R.to}" style="width:auto">
      <button class="btn alt sm" id="rgo" data-icon="refresh">Show</button><button class="btn alt sm right" onclick="print()" data-icon="print">Print</button></div>` +
      (d ? `<div class="tw"><table class="list rep"><thead><tr><th>Date</th><th>Entry</th><th>Narration</th><th>Party</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead><tbody>
      <tr><td></td><td></td><td><i>Opening balance</i></td><td></td><td></td><td></td><td class="num">${money(d.opening)}</td></tr>
      ${d.rows.map(r => `<tr class="click" data-jv="${esc(r.entry_id)}"><td>${esc(fmtDate(r.date))}</td><td><b>${esc(r.number)}</b><div class="sm">${esc(r.source_ref)}</div></td><td>${esc(r.memo)}</td><td class="sm">${esc(r.party)}</td>
        <td class="num">${r.debit ? money(r.debit) : ''}</td><td class="num">${r.credit ? money(r.credit) : ''}</td><td class="num ${r.balance < 0 ? 'neg' : ''}">${money(r.balance)}</td></tr>`).join('')}
      <tr class="grand"><td colspan="6">Closing balance</td><td class="num">${money(d.closing)}</td></tr></tbody></table></div>` : '');
    $$('tr[data-jv]', m).forEach(tr => tr.onclick = () => go('rec:journal_entries:' + tr.dataset.jv));
  } else if (rep === 'vat') {
    const q0 = new Date(); const qs = new Date(q0.getFullYear(), Math.floor(q0.getMonth() / 3) * 3, 1);
    if (!S.vatSet) { R.from = qs.getFullYear() + '-' + String(qs.getMonth() + 1).padStart(2, '0') + '-01'; S.vatSet = 1; }
    const d = await api('r/vat?from=' + R.from + '&to=' + R.to);
    m.innerHTML = head('percent', 'VAT return', fmtDate(d.from) + ' to ' + fmtDate(d.to) + ' · figures from posted entries, for preparing the ZATCA return') + range(true) +
      `<div class="stats"><div class="stat"><span class="si">${icon('arrowup')}</span><b>SAR ${money(d.sales)}</b><span>Standard-rated sales (net)</span></div>
      <div class="stat"><span class="si">${icon('percent')}</span><b>SAR ${money(d.output_vat)}</b><span>Output VAT</span></div>
      <div class="stat info"><span class="si">${icon('arrowdown')}</span><b>SAR ${money(d.purchases)}</b><span>Purchases &amp; expenses (net)</span></div>
      <div class="stat info"><span class="si">${icon('percent')}</span><b>SAR ${money(d.input_vat)}</b><span>Input VAT recoverable</span></div>
      <div class="stat ${d.net_payable > 0 ? 'warn' : ''}"><span class="si">${icon('scale')}</span><b>SAR ${money(d.net_payable)}</b><span>${d.net_payable >= 0 ? 'Net VAT payable' : 'Net VAT refundable'}</span></div></div>`;
  } else if (rep === 'ar' || rep === 'ap') {
    const d = await api('r/' + rep);
    const isAR = rep === 'ar';
    const list = isAR ? d.invoices : d.bills;
    m.innerHTML = head(isAR ? 'arrowdown' : 'arrowup', isAR ? 'Receivables' : 'Payables', 'Open balances by age, as of ' + fmtDate(d.as_of) + ' · total SAR ' + money(d.total)) +
      `<div class="toolbar noprint"><button class="btn alt sm right" onclick="print()" data-icon="print">Print</button></div>
      <div class="tw"><table class="list"><thead><tr><th>${isAR ? 'Customer' : 'Supplier'}</th><th class="num">0–30 days</th><th class="num">31–60</th><th class="num">61–90</th><th class="num">Over 90</th><th class="num">Total</th>${isAR ? '<th class="num">Unallocated receipts</th>' : ''}</tr></thead><tbody>
      ${d.parties.map(p => `<tr><td><b>${esc(isAR ? p.customer : p.supplier)}</b></td><td class="num">${money(p.b0)}</td><td class="num">${money(p.b30)}</td><td class="num ${p.b60 ? 'neg' : ''}">${money(p.b60)}</td><td class="num ${p.b90 ? 'neg' : ''}">${money(p.b90)}</td><td class="num"><b>${money(p.total)}</b></td>${isAR ? `<td class="num">${p.credit ? money(p.credit) : ''}</td>` : ''}</tr>`).join('') || `<tr><td colspan="7" class="sm">Nothing outstanding.</td></tr>`}
      </tbody></table></div>
      <h2>${icon(isAR ? 'receipt' : 'files')}Open ${isAR ? 'invoices' : 'bills'}</h2>
      <div class="tw"><table class="list"><thead><tr><th>No.</th><th>${isAR ? 'Customer' : 'Supplier'}</th><th>Date</th><th>Due</th><th class="num">Total</th><th class="num">Paid</th><th class="num">Balance</th></tr></thead><tbody>
      ${list.map(x => `<tr class="click" data-open="${esc(x.id)}"><td><b>${esc(x.number)}</b>${x.supplier_invoice_no ? `<div class="sm">${esc(x.supplier_invoice_no)}</div>` : ''}</td><td>${esc(isAR ? x.customer : x.supplier)}</td><td>${esc(fmtDate(x.date))}</td>
        <td class="${x.bucket !== 'b0' ? 'neg' : ''}">${esc(fmtDate(x.due_date))}</td><td class="num">${money(x.total)}</td><td class="num">${money(x.paid)}</td><td class="num"><b>${money(x.due)}</b></td></tr>`).join('')}</tbody></table></div>`;
    $$('tr[data-open]', m).forEach(tr => tr.onclick = () => go(isAR ? 'edit:' + tr.dataset.open : 'rec:supplier_bills:' + tr.dataset.open));
  }
  wire(); linkAcc();
}

/* ---------------- time & attendance (Dahua terminal design language) ---------------- */
const TNA_LABEL = { present: 'Present', late: 'Late', absent: 'Absent', leave: 'On leave', holiday: 'Holiday', weekend: 'Weekend', missing_out: 'No check-out', present_off_day: 'Worked day off', upcoming: '—' };
const hm = (min) => min ? Math.floor(min / 60) + 'h ' + String(min % 60).padStart(2, '0') + 'm' : '';
async function viewTna(m, sub) {
  if (sub === 'today') {
    const d = await api('r/tna-today');
    const s = d.summary;
    m.innerHTML = `<div class="dh dh-panel">
      <div class="dh-head"><div><div class="dh-time" id="dhclock"></div><div class="dh-date">${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div></div>
        <div class="dh-acts"><button class="dh-btn" data-go="tna:daily">${icon('table')}Daily report</button><button class="dh-btn" data-go="e:attendance_devices:list">${icon('scan')}Devices</button>
        <a class="dh-btn" href="/dahua-ds.html" target="_blank" style="text-decoration:none">${icon('layers')}Terminal design system</a>
        <button class="dh-btn primary" id="dhsync">${icon('refresh')}Sync Dahua devices</button></div></div>
      <div class="dh-kpis">
        <div class="dh-kpi"><b>${s.employees}</b><span>Employees</span></div><div class="dh-kpi ok"><b>${s.present}</b><span>Present</span></div>
        <div class="dh-kpi warn"><b>${s.late}</b><span>Late</span></div><div class="dh-kpi bad"><b>${s.absent}</b><span>Absent</span></div>
        <div class="dh-kpi info"><b>${s.leave}</b><span>On leave</span></div><div class="dh-kpi"><b>${s.missing_out}</b><span>No check-out</span></div></div>
      <div class="dh-cols"><div><div class="dh-title">${icon('users')}Today</div><div class="dh-tiles">
        ${d.rows.map(r => `<div class="dh-emp ${r.status}" data-emp="${esc(r.employee_id)}"><div class="dh-av">${esc(r.name.split(' ').map(x => x[0]).slice(0, 2).join(''))}</div>
          <div class="dh-et"><b>${esc(r.name)}</b><span>${esc(TNA_LABEL[r.status] || r.status)}${r.first_in ? ' · in ' + r.first_in : ''}${r.last_out ? ' · out ' + r.last_out : ''}${r.late_min ? ' · ' + r.late_min + ' min late' : ''}</span></div></div>`).join('') || '<div class="dh-empty">Add employees under Attendance → Employees.</div>'}
      </div></div>
      <div><div class="dh-title">${icon('activity')}Latest punches</div><div class="dh-feed">
        ${d.recent.map(p => `<div class="dh-punch"><span class="dh-m">${icon(p.method === 'face' ? 'face' : p.method === 'card' ? 'idcard' : p.method === 'fingerprint' ? 'fingerprint' : 'clock')}</span>
          <div><b>${esc(p.employee_name || 'Unknown ID ' + p.device_user_id)}</b><span>${esc(p.method)}${p.direction !== 'auto' ? ' · ' + esc(p.direction) : ''}</span></div><time>${esc(p.punch_time.slice(11, 16))}</time></div>`).join('') || '<div class="dh-empty">No punches yet today.</div>'}
      </div>
      <div class="dh-title" style="margin-top:14px">${icon('scan')}Terminals</div>
        ${d.devices.map(x => `<div class="dh-dev"><span class="dot ${x.status === 'active' ? (x.last_sync_result && /fail/i.test(x.last_sync_result) ? 'bad' : 'ok') : ''}"></span><div><b>${esc(x.name)}</b>
          <span>${esc(x.brand)} · ${esc(x.protocol.replace('_', ' '))} · ${x.last_sync_at ? esc(fmtDT(x.last_sync_at)) : 'no contact yet'}</span></div></div>`).join('') || '<div class="dh-empty">No terminals yet.</div>'}
      </div></div></div>`;
    const tick = () => { const el = $('#dhclock'); if (!el) return clearInterval(clk); el.textContent = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
    const clk = setInterval(tick, 1000); tick();
    $$('[data-go]', m).forEach(b => b.onclick = () => go(b.dataset.go));
    $$('[data-emp]', m).forEach(b => b.onclick = () => go('rec:employees:' + b.dataset.emp));
    $('#dhsync').onclick = async () => {
      const devs = d.devices.filter(x => x.protocol === 'dahua_http' && x.status === 'active');
      if (!devs.length) return toast('No Dahua HTTP devices to pull. ZKTeco and webhook devices push by themselves.', true);
      let msg = [];
      for (const x of devs) { try { const r = await post('e/attendance_devices/' + x.id + '/do/sync', {}); msg.push(x.name + ': ' + r.message); } catch (err) { msg.push(x.name + ': ' + err.message); } }
      toast(msg.join(' · ')); go(S.view, { nohash: true });
    };
    return;
  }
  if (sub === 'daily') {
    const date = S.tnaDate || localToday();
    const d = await api('r/tna-daily?date=' + date);
    m.innerHTML = `<div class="dh dh-panel"><div class="dh-head"><div><div class="dh-h1">${icon('table')}Daily attendance</div><div class="dh-date">${fmtDate(d.date)} · ${d.summary.present} present · ${d.summary.late} late · ${d.summary.absent} absent${d.unknown_punches ? ' · ' + d.unknown_punches + ' punch(es) from unknown terminal IDs' : ''}</div></div>
      <div class="dh-acts"><input type="date" id="tdate" class="dh-input" value="${date}"><button class="dh-btn" id="tcsv">${icon('download')}Export</button><button class="dh-btn" onclick="print()">${icon('print')}Print</button></div></div>
      <table class="dh-table"><thead><tr><th>Emp. no.</th><th>Name</th><th>Department</th><th>Shift</th><th>Status</th><th>First in</th><th>Last out</th><th>Worked</th><th>Late</th><th>Early out</th><th>Overtime</th><th>Note</th></tr></thead><tbody>
      ${d.rows.map(r => `<tr><td>${esc(r.code)}</td><td><b>${esc(r.name)}</b></td><td>${esc(r.department)}</td><td>${esc(r.shift)}</td><td><span class="dh-tag ${r.status}">${esc(TNA_LABEL[r.status] || r.status)}</span></td>
        <td>${esc(r.first_in)}</td><td>${esc(r.last_out)}</td><td>${esc(r.worked)}</td><td>${r.late_min ? r.late_min + 'm' : ''}</td><td>${r.early_min ? r.early_min + 'm' : ''}</td><td>${hm(r.overtime_min)}</td><td>${esc(r.note)}</td></tr>`).join('')}</tbody></table></div>`;
    $('#tdate').onchange = () => { S.tnaDate = $('#tdate').value; go(S.view, { nohash: true }); };
    $('#tcsv').onclick = () => downloadCSV('attendance-' + d.date + '.csv', [['Emp no', 'Name', 'Department', 'Shift', 'Status', 'First in', 'Last out', 'Worked', 'Late min', 'Early min', 'Overtime min', 'Note']]
      .concat(d.rows.map(r => [r.code, r.name, r.department, r.shift, TNA_LABEL[r.status] || r.status, r.first_in, r.last_out, r.worked, r.late_min, r.early_min, r.overtime_min, r.note])));
    return;
  }
  if (sub === 'monthly') {
    const month = S.tnaMonth || localToday().slice(0, 7);
    const d = await api('r/tna-monthly?month=' + month);
    m.innerHTML = `<div class="dh dh-panel"><div class="dh-head"><div><div class="dh-h1">${icon('calendar')}Monthly attendance</div><div class="dh-date">P present · L late · A absent · LV leave · H holiday · W weekend · M no check-out · OT worked day off</div></div>
      <div class="dh-acts"><input type="month" id="tmonth" class="dh-input" value="${month}"><button class="dh-btn" id="mcsv">${icon('download')}Export</button><button class="dh-btn" onclick="print()">${icon('print')}Print</button></div></div>
      <div style="overflow:auto"><table class="dh-table mgrid"><thead><tr><th class="nm">Employee</th>${Array.from({ length: d.days }, (_, i) => `<th>${i + 1}</th>`).join('')}<th>P</th><th>L</th><th>A</th><th>LV</th><th>Worked</th><th>OT</th></tr></thead><tbody>
      ${d.rows.map(r => `<tr><td class="nm"><b>${esc(r.name)}</b> <span class="dh-mut">${esc(r.code)}</span></td>${r.grid.map(c => `<td>${c ? `<span class="code ${c}">${c}</span>` : ''}</td>`).join('')}
        <td>${r.present}</td><td>${r.late}</td><td>${r.absent}</td><td>${r.leave}</td><td>${esc(r.worked)}</td><td>${esc(r.overtime)}</td></tr>`).join('')}</tbody></table></div></div>`;
    $('#tmonth').onchange = () => { S.tnaMonth = $('#tmonth').value; go(S.view, { nohash: true }); };
    $('#mcsv').onclick = () => downloadCSV('attendance-' + d.month + '.csv', [['Emp no', 'Name', ...Array.from({ length: d.days }, (_, i) => String(i + 1)), 'Present', 'Late', 'Absent', 'Leave', 'Worked', 'Overtime']]
      .concat(d.rows.map(r => [r.code, r.name, ...r.grid, r.present, r.late, r.absent, r.leave, r.worked, r.overtime])));
    return;
  }
  if (sub === 'import') {
    m.innerHTML = `<div class="dh dh-panel"><div class="dh-head"><div><div class="dh-h1">${icon('upload')}Import punches</div>
      <div class="dh-date">From a terminal export (Dahua SmartPSS / DSS, ZKTeco ZKTime / ZKBio, or any CSV)</div></div></div>
      <p class="dh-p">One punch per line: <b>terminal user ID</b>, <b>date and time</b>, optionally <b>direction</b> (in / out). Separated by comma, semicolon or tab. A header row is ignored.
        Date formats: 2026-12-12 08:01, 12/12/2026 08:01, or date and time in two columns.</p>
      <div class="dh-row"><button class="dh-btn" id="ifile">${icon('upload')}Choose file…</button></div>
      <textarea id="itext" class="dh-input" rows="12" placeholder="101,2026-12-12 08:01:22,in&#10;101,2026-12-12 17:05:10,out"></textarea>
      <div class="dh-row"><button class="dh-btn primary" id="igo">${icon('check')}Import</button><span id="ires" class="dh-mut"></span></div></div>`;
    $('#ifile').onclick = () => { const i = document.createElement('input'); i.type = 'file'; i.accept = '.csv,.txt,.tsv,text/*'; i.onchange = async () => { $('#itext').value = await i.files[0].text(); }; i.click(); };
    $('#igo').onclick = async () => {
      try { const r = await post('tna/import', { text: $('#itext').value });
        $('#ires').textContent = r.added + ' added · ' + r.skipped + ' skipped' + (r.unknown_users.length ? ' · unknown IDs: ' + r.unknown_users.slice(0, 12).join(', ') : '');
        toast(r.added + ' punch(es) imported');
      } catch (err) { toast(err.message, true); }
    };
    return;
  }
}

/* ---------------- global search ---------------- */
async function viewSearch(m, q) {
  $('#gsearch').value = q;
  const targets = ['leads', 'projects', 'work_orders', 'service_tickets', 'contacts', 'suppliers', 'purchase_orders', 'expenses', 'employees'].filter(n => entityCan(n, 'read'));
  const res = await Promise.all(targets.map(n => api('e/' + n + '?limit=8&q=' + encodeURIComponent(q)).then(r => [n, r]).catch(() => [n, []])));
  const custs = (await api('customers')).filter(c => (c.name + ' ' + c.contact + ' ' + c.phone + ' ' + c.email).toLowerCase().includes(q.toLowerCase())).slice(0, 8);
  const docs = (await api('docs')).filter(d => (d.number + ' ' + d.subject + ' ' + d.customer_name).toLowerCase().includes(q.toLowerCase())).slice(0, 8);
  const block = (title, ic, items) => items.length ? `<section class="card"><div class="ch"><h2>${icon(ic)}${esc(title)}</h2></div><div class="agenda">${items.join('')}</div></section>` : '';
  const item = (go2, t, s) => `<div class="ai" data-go="${esc(go2)}"><div class="tx"><b>${esc(t)}</b><span>${esc(s || '')}</span></div></div>`;
  const html = block('Customers', 'building', custs.map(c => item('crm360:' + c.id, c.name, [c.contact, c.phone, c.city].filter(Boolean).join(' · ')))) +
    block('Documents', 'files', docs.map(d => item('edit:' + d.id, d.number + ' · ' + (d.subject || ''), d.customer_name))) +
    res.map(([n, rows]) => block(ENT(n).plural, ENT(n).icon, rows.map(r => item('rec:' + n + ':' + r.id, r.__label, [r.customer_id__label, r.status || r.stage].filter(Boolean).join(' · '))))).join('');
  m.innerHTML = `<h1>${hicon('search')}Search: ${esc(q)}</h1><p class="sub">&nbsp;</p>` + (html || `<div class="empty">${icon('search')}Nothing found.</div>`);
  $$('[data-go]', m).forEach(x => x.onclick = () => go(x.dataset.go));
}
