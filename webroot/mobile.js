'use strict';
/* SOP on a phone. Everything here only changes how the app looks and is reached on a narrow screen;
   the desktop layout is untouched (the matching CSS lives at the end of style.css, "phone layout").
     - a bottom bar: Home, the main modules this user may open, and Menu (the full sidebar)
     - a search button in the top bar (the search box itself is hidden on narrow screens)
     - list tables that do not fit become cards: one card per row, each value with its column name */
(function () {
  const PHONE = 700, NARROW = 900;
  const isPhone = () => window.innerWidth <= PHONE;
  const q = (s, r) => (r || document).querySelector(s);
  const qa = (s, r) => [...(r || document).querySelectorAll(s)];
  const ico = (n) => (typeof icon === 'function' ? icon(n) : '');

  /* ---------- bottom bar ---------- */
  const PRIORITY = ['sales', 'service', 'projects', 'crm', 'leads', 'tna', 'expenses', 'purchase', 'accounts', 'security', 'company'];
  const SHORT = { sales: 'Sales', service: 'Service', projects: 'Projects', crm: 'CRM', leads: 'Leads', tna: 'Attendance',
    expenses: 'Expenses', purchase: 'Purchase', accounts: 'Accounts', security: 'Security', company: 'Company', home: 'Home' };
  let bar = null;
  function buildBar() {
    const nav = qa('#nav button[data-view]');
    if (!nav.length) return;
    const have = nav.map(b => b.dataset.view.slice(2));
    const picks = ['home'].filter(x => have.includes(x)).concat(PRIORITY.filter(x => have.includes(x)).slice(0, 3));
    if (!bar) {
      bar = document.createElement('nav');
      bar.className = 'mbar glass'; bar.setAttribute('aria-label', 'Quick navigation');
      document.body.appendChild(bar);
      bar.addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.menu) { const t = q('#sidetoggle'); if (t) t.click(); return; }
        if (typeof go === 'function') go('m:' + b.dataset.m);
      });
    }
    bar.innerHTML = picks.map(id => {
      const src = nav.find(b => b.dataset.view === 'm:' + id);
      const svg = src ? (q('svg', src) || {}).outerHTML || '' : '';
      return `<button type="button" data-m="${id}">${svg}<span>${SHORT[id] || id}</span></button>`;
    }).join('') + `<button type="button" data-menu="1">${ico('menu') || ico('sidebar')}<span>Menu</span></button>`;
    markBar();
  }
  function markBar() {
    if (!bar) return;
    const on = q('#nav button.on');
    const cur = on ? on.dataset.view.slice(2) : '';
    let hit = false;
    qa('button[data-m]', bar).forEach(b => { const yes = b.dataset.m === cur; b.classList.toggle('on', yes); hit = hit || yes; });
    const menu = q('button[data-menu]', bar); if (menu) menu.classList.toggle('on', !hit && !!cur);
  }

  /* ---------- search button ---------- */
  function addSearch() {
    const gs = q('.gsearch'); if (!gs || q('#msearch')) return;
    const b = document.createElement('button');
    b.id = 'msearch'; b.type = 'button'; b.className = 'iconbtn msearchbtn'; b.title = 'Search'; b.setAttribute('aria-label', 'Search');
    b.innerHTML = ico('search');
    gs.parentNode.insertBefore(b, gs);
    b.onclick = () => {
      const on = document.body.classList.toggle('msearch');
      if (on) setTimeout(() => { const i = q('#gsearch'); if (i) i.focus(); }, 30);
    };
    const i = q('#gsearch');
    if (i) i.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') document.body.classList.remove('msearch'); });
    if (gs.style.display === 'none') b.hidden = true;
  }

  /* ---------- tables become cards ---------- */
  function labelTable(t) {
    const head = qa(':scope > thead tr:last-child th, :scope > thead tr:last-child td', t);
    const names = [];   // a table without headings still becomes cards, just without labels
    head.forEach(th => { const n = Number(th.getAttribute('colspan')) || 1; const tx = th.innerText.replace(/\s+/g, ' ').trim(); for (let i = 0; i < n; i++) names.push(tx); });
    qa(':scope > tbody > tr, :scope > tfoot > tr', t).forEach(tr => {
      let col = 0, first = true;
      qa(':scope > td, :scope > th', tr).forEach(td => {
        const lbl = names[col] || '';
        if (td.getAttribute('data-label') !== lbl) td.setAttribute('data-label', lbl);
        const span = Number(td.getAttribute('colspan')) || 1; col += span;
        const ctrl = td.querySelector('button,select,a.btn,a.mini,input:not([type=checkbox])');
        const text = td.innerText.replace(/\s+/g, ' ').trim();
        td.classList.toggle('c-act', !!ctrl && (!lbl || /^actions?$/i.test(lbl)));
        td.classList.toggle('c-empty', !ctrl && !td.querySelector('img,svg,input') && (text === '' || text === '—' || text === '-'));
        td.classList.toggle('c-title', first && tr.parentElement.tagName === 'TBODY' && (!names.length || span < names.length));
        if (!td.classList.contains('c-empty')) first = false;
      });
    });
    return true;
  }
  function fit() {
    qa('#main table.list, #main table.dh-table, #dlgbody table.list').forEach(t => {
      if (t.classList.contains('nocards')) return;
      if (!isPhone()) { t.classList.remove('cards'); return; }
      if (!labelTable(t)) return;
      if (t.classList.contains('cards')) return;
      const box = t.parentElement;
      if (t.scrollWidth > (box ? box.clientWidth : window.innerWidth) + 4) t.classList.add('cards');
    });
  }
  let pending = 0;
  const soon = () => { if (pending) return; pending = setTimeout(() => { pending = 0; fit(); }, 40); };

  /* ---------- wiring ---------- */
  function start() {
    const nav = q('#nav'), main = q('#main');
    if (!nav || !main) return;
    new MutationObserver(() => { buildBar(); }).observe(nav, { childList: true });
    new MutationObserver(markBar).observe(nav, { subtree: true, attributes: true, attributeFilter: ['class'] });
    new MutationObserver(soon).observe(main, { childList: true, subtree: true });
    const dlg = q('#dlgbody'); if (dlg) new MutationObserver(soon).observe(dlg, { childList: true, subtree: true });
    let wasPhone = isPhone();
    window.addEventListener('resize', () => {
      if (isPhone() !== wasPhone) { wasPhone = isPhone(); qa('table.cards').forEach(t => t.classList.remove('cards')); }
      soon();
      if (window.innerWidth > NARROW) document.body.classList.remove('msearch');
    });
    buildBar(); addSearch(); soon();
    // the search box is shown or hidden once the company is known
    setTimeout(addSearch, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
