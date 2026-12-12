'use strict';
/* Lays the document out as real A4 sheets.
   Every sheet gets the letterhead at the top and the one-line footer pinned to
   the bottom; content flows into the space between and spills onto a new sheet
   when it is full. Because we paginate here rather than leaving it to the
   browser, the printed pages and the preview are identical, and the footer is
   always on the bottom edge — including the last page. */
(function () {
  var src = document.getElementById('src');
  var host = document.getElementById('pages');
  var headTpl = document.getElementById('tpl-head');
  var footTpl = document.getElementById('tpl-foot');
  var pageNo = 0, sheets = [];

  function newSheet() {
    var sheet = document.createElement('div');
    sheet.className = 'sheet';
    sheet.appendChild(headTpl.content.cloneNode(true));
    var area = document.createElement('div');
    area.className = 'area';
    sheet.appendChild(area);
    sheet.appendChild(footTpl.content.cloneNode(true));
    var num = document.createElement('span');
    num.className = 'ftpage';
    sheet.querySelector('.ft').appendChild(num);
    host.appendChild(sheet);
    sheets.push(sheet);
    pageNo++;
    return area;
  }

  var area = newSheet();
  var overflows = function () { return area.scrollHeight > area.clientHeight + 1; };

  /* an items table is split row by row; its header repeats on each sheet */
  function placeTable(table) {
    var thead = table.querySelector('thead');
    var rows = Array.prototype.slice.call(table.querySelectorAll('tbody > tr'));
    var shell = null, body = null;

    function fillToFoot(a, shell) {
      var body = shell.querySelector('tbody');
      var cols = shell.querySelectorAll('thead th');
      // how much clear space is left between the table and the foot of the frame
      var ar = a.getBoundingClientRect(), sr = shell.getBoundingClientRect();
      var bw = parseFloat(getComputedStyle(a).borderBottomWidth) || 0;
      var left = ar.bottom - bw - sr.bottom - 1;
      if (left < 2) return;
      var tr = document.createElement('tr');
      tr.className = 'filler';
      for (var i = 0; i < cols.length; i++) {
        var td = document.createElement('td');
        td.className = cols[i].className;
        td.innerHTML = '&nbsp;';
        tr.appendChild(td);
      }
      tr.style.height = left + 'px';
      body.appendChild(tr);
      // a table row treats height as a minimum, so settle any residual gap
      for (var pass = 0; pass < 3; pass++) {
        var gap = ar.bottom - bw - shell.getBoundingClientRect().bottom - 1;
        if (gap < 0.5) break;
        left += gap;
        tr.style.height = left + 'px';
      }
      while (a.scrollHeight > a.clientHeight + 1 && left > 2) {
        left -= 2; tr.style.height = left + 'px';
      }
    }

    function freshShell() {
      shell = document.createElement('table');
      shell.className = table.className;
      if (thead) shell.appendChild(thead.cloneNode(true));
      body = document.createElement('tbody');
      shell.appendChild(body);
      area.appendChild(shell);
    }
    freshShell();
    for (var i = 0; i < rows.length; i++) {
      body.appendChild(rows[i]);
      if (overflows()) {
        body.removeChild(rows[i]);
        var finished = shell, finishedArea = area;
        if (!body.children.length) area.removeChild(shell);   // header alone will not fit
        else fillToFoot(finishedArea, finished);              // close this page's table
        area = newSheet();
        freshShell();
        body.appendChild(rows[i]);
      }
    }
    if (body && !body.children.length) area.removeChild(shell);
    // the closing blocks must not be orphaned from the table on a page of their own
    if (shell) shell.classList.add('split-ok');
  }

  var blocks = Array.prototype.slice.call(src.children);
  for (var b = 0; b < blocks.length; b++) {
    var el = blocks[b];
    if (el.tagName === 'TABLE' && el.classList.contains('items')) { placeTable(el); continue; }
    if (el.classList.contains('tail')) {                 // totals, terms, QR, signatures
      var tailKids = Array.prototype.slice.call(el.children);
      for (var k = 0; k < tailKids.length; k++) {
        area.appendChild(tailKids[k]);
        if (overflows()) { area.removeChild(tailKids[k]); area = newSheet(); area.appendChild(tailKids[k]); }
      }
      continue;
    }
    area.appendChild(el);
    if (overflows()) { area.removeChild(el); area = newSheet(); area.appendChild(el); }
  }

  src.remove();

  /* page numbers, once the count is known */
  for (var s = 0; s < sheets.length; s++) {
    sheets[s].querySelector('.ftpage').textContent =
      sheets.length > 1 ? (s + 1) + ' / ' + sheets.length : '';
  }

  /* hold each item to three lines and the footer to one, condensing if needed */
  function fit(el) {
    var span = el.firstElementChild;
    if (!span) return;
    span.style.transform = ''; el.style.fontSize = '';
    var avail = el.clientWidth;
    if (!avail) return;
    var need = span.getBoundingClientRect().width;
    if (need <= avail + 0.5) return;
    var start = parseFloat(getComputedStyle(el).fontSize), base = start;
    for (var i = 0; i < 6 && need > avail; i++) {
      base *= 0.96;
      if (base < start * 0.8) break;
      el.style.fontSize = base + 'px';
      need = span.getBoundingClientRect().width;
    }
    if (need > avail) span.style.transform = 'scaleX(' + Math.max(avail / need, 0.5) + ')';
  }
  function fitAll() {
    var nodes = document.querySelectorAll('.it-head, .it-desc, .ftline');
    for (var i = 0; i < nodes.length; i++) fit(nodes[i]);
  }

  /* Text fitting changes row heights, so close any residual gap between a
     continued table and the foot of its frame afterwards. */
  function settleFillers() {
    var fillers = document.querySelectorAll('tr.filler');
    for (var i = 0; i < fillers.length; i++) {
      var tr = fillers[i];
      var tbl = tr.closest('table');
      var a = tr.closest('.area');
      if (!tbl || !a) continue;
      var bw = parseFloat(getComputedStyle(a).borderBottomWidth) || 0;
      var h = parseFloat(tr.style.height) || 0;
      for (var pass = 0; pass < 4; pass++) {
        var gap = a.getBoundingClientRect().bottom - bw - tbl.getBoundingClientRect().bottom - 1;
        if (Math.abs(gap) < 0.5) break;
        h = Math.max(2, h + gap);
        tr.style.height = h + 'px';
      }
      while (a.scrollHeight > a.clientHeight + 1 && h > 2) {
        h -= 2; tr.style.height = h + 'px';
      }
    }
  }

  /* Set the company name to the same printed width as the VAT / CR line
     beneath it, so the two form a tidy block under the logo. */
  function fitHeader() {
    var lefts = document.querySelectorAll('.lhleft');
    for (var i = 0; i < lefts.length; i++) {
      var name = lefts[i].querySelector('.lhname');
      var reg = lefts[i].querySelector('.lhreg');
      if (!name || !reg) continue;
      name.style.fontSize = '';
      var target = reg.getBoundingClientRect().width;
      if (!target) continue;
      for (var pass = 0; pass < 6; pass++) {
        var w = name.getBoundingClientRect().width;
        if (!w) break;
        var fs = parseFloat(getComputedStyle(name).fontSize);
        var next = Math.max(9, Math.min(19, fs * (target / w)));
        if (Math.abs(next - fs) < 0.08) break;
        name.style.fontSize = next + 'px';
      }
    }
  }

  function layout() { fitHeader(); fitAll(); settleFillers(); }
  layout();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(layout);
  window.addEventListener('beforeprint', layout);
  document.body.classList.add('ready');
  if (location.search.indexOf('print=1') >= 0) setTimeout(function () { window.print(); }, 400);
})();
