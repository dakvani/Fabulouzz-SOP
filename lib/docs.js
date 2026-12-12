'use strict';
/* Renders a document as a print-ready A4 page.
   Layout: 5mm margins all round. The letterhead and the single-line footer are
   fixed to the page in print, so they repeat and the footer always sits on the
   bottom edge — including on the last page of a multi-page document. */
const { amountWordsEn, amountWordsAr, money } = require('./numwords');

const TYPES = {
  QT:  { en: 'QUOTATION', ar: 'عرض سعر', refEn: 'Quotation No.', refAr: 'رقم العرض', priced: true },
  INV: { en: 'TAX INVOICE', ar: 'فاتورة ضريبية', refEn: 'Invoice No.', refAr: 'فاتورة رقم', priced: true },
  PI:  { en: 'PROFORMA INVOICE', ar: 'فاتورة مبدئية', refEn: 'Ref No.', refAr: 'رقم المرجع', priced: true },
  RC:  { en: 'PAYMENT RECEIPT', ar: 'سند قبض', refEn: 'Receipt No.', refAr: 'رقم السند', priced: false },
  DN:  { en: 'DELIVERY NOTE', ar: 'مذكرة تسليم', refEn: 'Delivery Note No.', refAr: 'رقم المذكرة', priced: false },
};

const fmtDate = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || '').trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(d || '');
};
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function totals(lines, discountPct) {
  let gross = 0;
  for (const l of lines) gross += (Number(l.qty) || 0) * (Number(l.rate) || 0);
  const disc = gross * ((Number(discountPct) || 0) / 100);
  const net = gross - disc;
  let vat = 0;
  for (const l of lines) {
    const amt = (Number(l.qty) || 0) * (Number(l.rate) || 0);
    const share = gross ? amt / gross : 0;
    vat += (amt - disc * share) * ((Number(l.vat_rate) || 0) / 100);
  }
  vat = Math.round(vat * 100) / 100;
  return { gross, disc, net, vat, total: Math.round((net + vat) * 100) / 100 };
}

function lineRows(lines, t, discountPct, gross, disc) {
  return lines.map((l, i) => {
    const qty = Number(l.qty) || 0, rate = Number(l.rate) || 0;
    const amt = qty * rate;
    const net = amt - disc * (gross ? amt / gross : 0);
    const vat = net * ((Number(l.vat_rate) || 0) / 100);
    // exactly three lines per item: part no + name, description, arabic description
    const head = [l.part_no ? esc(l.part_no) : '', esc(l.name)].filter(Boolean).join(' - ');
    const body = `<td class="c-desc">
        <div class="it-head"><span>${head || '&nbsp;'}</span></div>
        <div class="it-desc"><span>${l.description ? esc(l.description) : '&nbsp;'}</span></div>
        <div class="it-desc ar"><span>${l.description_ar ? esc(l.description_ar) : '&nbsp;'}</span></div>
      </td>`;
    if (!t.priced) {
      return `<tr><td class="c-no">${i + 1}</td>${body}
        <td class="c-qty">${money(qty)}</td><td class="c-uom">${esc(l.uom || '')}</td></tr>`;
    }
    return `<tr><td class="c-no">${i + 1}</td>${body}
      <td class="c-qty">${money(qty)}</td>
      <td class="c-num">${money(rate)}</td>
      <td class="c-num">${money(vat)}</td>
      <td class="c-num">${money(net)}</td></tr>`;
  }).join('\n');
}

/* ---- per-company letterhead: logo and colours come from the company's settings ---- */
const HEX = /^#[0-9a-f]{6}$/i;
function themeStyle(S) {
  const ink = HEX.test(S.doc_ink_color || '') ? S.doc_ink_color : '#1B1F1C';
  const title = HEX.test(S.doc_title_color || '') ? S.doc_title_color : '#1E8F2A';
  const accent = HEX.test(S.doc_accent_color || '') ? S.doc_accent_color : '#27BB36';
  return `<style>:root{--maroon:${ink};--maroon-d:${ink};--rule:${ink};--red:${title};` +
    `--gold:${accent};--gold-l:${accent}}</style>`;
}
/* an uploaded logo is served from /files/logo; built-in brand logos by path */
function logoSrc(S) {
  const v = String(S.logo_image || '');
  if (v.startsWith('data:image/')) return '/files/logo?v=' + require('crypto').createHash('md5').update(v).digest('hex').slice(0, 10);
  if (/^\/brand\/[a-z0-9._-]+$/i.test(v)) return v;
  return '';
}
function regLine(S) {
  const parts = [];
  if (S.vat_no) parts.push('VAT ' + esc(S.vat_no));
  if (S.cr_no) parts.push('CR ' + esc(S.cr_no));
  return parts.length ? `<div class="lhreg">${parts.join(' &nbsp;&middot;&nbsp; ')}</div>` : '';
}

/* ---- the parts every printout shares: meta boxes, terms, letterhead, footer, page ---- */
const metaRow = (en, ar, val) => val
  ? `<div class="mbox"><span class="mk">${en} <span class="ar">${ar}</span></span><span class="mv">${esc(val)}</span></div>` : '';

function termsBlock(termsText) {
  return termsText ? `
      <div class="terms">
        <div class="blk">Terms &amp; Conditions : <span class="ar">الشروط والأحكام</span></div>
        ${esc(termsText).split('\n').map(x => x.trim()).filter(Boolean).map(x => {
          const i = x.indexOf(':');
          return i > 0
            ? `<div class="tline"><span class="tk">${x.slice(0, i).trim()}</span><span class="tv">: ${x.slice(i + 1).trim()}</span></div>`
            : `<div class="tline plain">${x}</div>`;
        }).join('')}
      </div>` : '';
}

/* One A4 printout: the letterhead (logo, legal name, VAT / CR, title, number)
   and the one-line footer repeat on every sheet; `src` is the matter between
   them, laid out into sheets by paginate.js. */
function page(S, o) {
  // the footer is one line; overlong text is condensed to fit by the fit() script
  const compactAddr = String(S.address_en || '')
    .replace(/\s+/g, ' ')
    .replace(/Building No:/i, 'Bldg').replace(/P\.O\./i, 'P.O.')
    .replace(/CR\./i, 'CR').replace(/VAT No:/i, 'VAT').trim();
  const footParts = [
    S.company_en, compactAddr, S.phone1, S.phone2, S.email,
  ].filter(Boolean).map(esc);

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${esc(o.en)} ${esc(o.number)}</title>
<link rel="stylesheet" href="/doc.css?v=2">
${themeStyle(S)}
</head><body>

<template id="tpl-head">
  <header class="lh">
    <div class="lhleft${logoSrc(S) ? '' : ' nologo'}">
      ${logoSrc(S) ? `<img class="logo" src="${esc(logoSrc(S))}" alt="${esc(S.company_en)}">` : ''}
      <div class="lhname">${esc(S.company_en || '')}</div>
      ${regLine(S)}
    </div>
    <div class="ttl">
      <div class="t1${(o.en + o.ar).length > 30 ? ' long' : ''}">${esc(o.en)} <span class="ar">${esc(o.ar)}</span></div>
      <div class="t2">${esc(o.refEn)} <span class="ar">${esc(o.refAr)}</span> : <b>${esc(o.number)}</b></div>
    </div>
  </header>
</template>

<template id="tpl-foot">
  <footer class="ft">
    <div class="ftline"><span>${footParts.join(' &nbsp;&middot;&nbsp; ')}</span></div>
  </footer>
</template>

<div id="src" hidden>
${o.src}
</div>

<div id="pages"></div>

<script src="/paginate.js?v=2"></script>
</body></html>`;
}

function render(doc, lines, cust, S) {
  const t = TYPES[doc.doc_type] || TYPES.QT;
  const extra = (() => { try { return JSON.parse(doc.extra_json || '{}'); } catch (e) { return {}; } })();
  const { gross, disc, vat, total } = totals(lines, doc.discount_pct);
  const isRC = doc.doc_type === 'RC';
  const paid = Number(extra.paid_amount) || 0;

  const meta = [
    metaRow('Date', 'التاريخ', fmtDate(doc.doc_date)),
    ['QT', 'PI'].includes(doc.doc_type) ? metaRow('Valid Until', 'صالح حتى', fmtDate(doc.valid_until)) : '',
    doc.doc_type === 'INV' ? metaRow('Due Date', 'تاريخ الاستحقاق', fmtDate(doc.due_date)) : '',
    metaRow('Ref', 'المرجع', doc.ref_quote),
    metaRow('P.O. No.', 'رقم طلب الشراء', doc.po_no),
    isRC ? metaRow('Against Invoice', 'مقابل فاتورة', extra.against_doc) : '',
    isRC ? metaRow('Payment Method', 'طريقة الدفع', extra.payment_method) : '',
    isRC ? metaRow('Reference', 'المرجع', extra.payment_ref) : '',
  ].filter(Boolean).join('');

  const refBar = doc.subject
    ? `<div class="subject"><span class="slbl">Subject <span class="ar">الموضوع</span> :</span> <b>${esc(doc.subject)}</b>${doc.subject_ar ? ` <span class="ar">${esc(doc.subject_ar)}</span>` : ''}</div>`
    : '';

  const billLabel = { QT: ['Submitted To', 'مقدم إلى'], INV: ['Bill To', 'فوترة إلى'],
    PI: ['Proforma To', 'فوترة مبدئية إلى'], RC: ['Received From', 'استلمنا من'],
    DN: ['Deliver To', 'تسليم إلى'] }[doc.doc_type] || ['Bill To', 'فوترة إلى'];

  const addr = [cust && cust.address1, cust && cust.address2,
    [cust && cust.city, cust && cust.country].filter(Boolean).join(' · ')]
    .filter(Boolean).map(x => `<div>${esc(x)}</div>`).join('');

  const notice = doc.doc_type === 'PI'
    ? `<div class="notice"><span>This is not a Tax Invoice. Issued for quotation, advance payment and customs purposes only.</span><span class="ar">هذه ليست فاتورة ضريبية</span></div>` : '';

  const head = t.priced
    ? `<tr>
        <th class="c-no"><span class="ar">رقم</span><br>S.No.</th>
        <th class="c-desc"><span class="ar">الوصف</span> Description</th>
        <th class="c-qty"><span class="ar">الكمية</span><br>QTY</th>
        <th class="c-num"><span class="ar">السعر</span><br>Rate</th>
        <th class="c-num"><span class="ar">ضريبة</span><br>VAT ${esc(doc.vat_rate || 15)}%</th>
        <th class="c-num"><span class="ar">المبلغ</span><br>Amount</th></tr>`
    : `<tr>
        <th class="c-no"><span class="ar">رقم</span><br>S.No.</th>
        <th class="c-desc"><span class="ar">الوصف</span> Description</th>
        <th class="c-qty"><span class="ar">الكمية</span><br>QTY</th>
        <th class="c-uom"><span class="ar">الوحدة</span><br>Unit</th></tr>`;

  const itemsBlock = isRC && !lines.length ? '' : `
    <table class="items">
      <thead>${head}</thead>
      <tbody>${lineRows(lines, t, doc.discount_pct, gross, disc)}</tbody>
    </table>`;

  const termsText = doc.terms || S['terms_' + doc.doc_type] || S.terms_default || '';
  const showBank = ['QT', 'PI', 'INV'].includes(doc.doc_type)
    && (S.bank_name || S.bank_iban || S.bank_account);
  const bankInner = showBank ? `
      <div class="bankcell">
        ${S.bank_logo ? `<img class="blogo" src="${esc(S.bank_logo)}" alt="${esc(S.bank_name || 'Bank')}">` : ''}
        <div class="brow"><span class="bk">Account Name</span><span class="bv">${esc(S.company_en || '')}</span></div>
        ${S.bank_name ? `<div class="brow"><span class="bk">Bank</span><span class="bv">${esc(S.bank_name)}</span></div>` : ''}
        ${S.bank_account ? `<div class="brow"><span class="bk">Account No.</span><span class="bv">${esc(S.bank_account)}</span></div>` : ''}
        ${S.bank_iban ? `<div class="brow"><span class="bk">IBAN</span><span class="bv">${esc(S.bank_iban)}</span></div>` : ''}
        ${S.bank_swift ? `<div class="brow"><span class="bk">SWIFT</span><span class="bv">${esc(S.bank_swift)}</span></div>` : ''}
      </div>` : '<div class="bankcell"></div>';
  const termsInner = termsBlock(termsText);
  const strip = termsInner ? `<div class="strip">${termsInner}</div>` : '';

  const totalsBlock = t.priced ? `
    <div class="sumrow">
    ${bankInner}
    <div class="totals">
      <div class="trow"><span><span class="ar">المجموع الفرعي</span> &nbsp;Subtotal</span><span>${money(gross)}</span></div>
      ${Number(doc.discount_pct) ? `<div class="trow"><span><span class="ar">الخصم</span> &nbsp;Discount (${esc(doc.discount_pct)}%)</span><span>-${money(disc)}</span></div>` : ''}
      <div class="trow"><span>VAT (${esc(doc.vat_rate || 15)}%) <span class="ar">ضريبة القيمة المضافة</span></span><span>${money(vat)}</span></div>
      <div class="trow grand"><span><span class="ar">الإجمالي</span> &nbsp;Total</span><span>SAR ${money(total)}</span></div>
    </div>
    </div>
    <div class="words">
      <div class="wl"><b>Total In Words :</b> ${esc(amountWordsEn(total))}</div>
      <div class="wl ar"><b>المبلغ بالحروف :</b> ${esc(amountWordsAr(total))}</div>
    </div>` : '';

  const receiptBlock = isRC ? `
    <div class="rcbox">
      <div class="rcamt"><span>Amount Received <span class="ar">المبلغ المستلم</span></span><b>SAR ${money(paid)}</b></div>
      <div class="words">
        <div class="wl"><b>In Words :</b> ${esc(amountWordsEn(paid))}</div>
        <div class="wl ar"><b>المبلغ بالحروف :</b> ${esc(amountWordsAr(paid))}</div>
      </div>
    </div>` : '';


  const qrImg = extra.qr_image || S.qr_default_image || '';
  const showQr = doc.doc_type === 'INV' || !!qrImg;
  const qrBlock = showQr ? `
    <div class="qr">
      <div class="qrbox${qrImg ? ' filled' : ''}">${qrImg
        ? `<img src="${esc(qrImg)}" alt="ZATCA QR code">`
        : '<span class="qrph">QR</span>'}</div>
      <div class="qrtxt"><div>This QR code has been generated as per ZATCA's regulations.</div>
      <div class="ar">تم إنشاء رمز الاستجابة السريعة وفقاً للوائح هيئة الزكاة والضريبة والجمارك.</div></div></div>` : '';

  const signDn = doc.doc_type === 'DN', signRc = isRC;
  const showSign = ['QT', 'PI'].includes(doc.doc_type) || signDn || signRc;
  const signBlock = showSign ? `
    <div class="signs">
      <div class="sign"><div class="slab">${signDn ? 'Received By (Client)' : signRc ? 'Received By' : 'Accepted By (Client)'}
        <span class="ar">${signDn ? 'استلمها' : signRc ? 'المستلم' : 'موافقة العميل'}</span></div>
        <div class="sline">Name · Signature · Stamp &nbsp;<span class="ar">الاسم · التوقيع · الختم</span></div></div>
      <div class="sign"><div class="slab">For ${esc(S.company_en || '')} <span class="ar">عن المؤسسة</span></div>
        <div class="sline">Authorised Signature &nbsp;<span class="ar">التوقيع المعتمد</span></div></div>
    </div>` : '';

  return page(S, { en: t.en, ar: t.ar, refEn: t.refEn, refAr: t.refAr, number: doc.number, src: `
  ${notice}
  <div class="info">
    <div class="icell ibill">
      <div class="blab">${billLabel[0]} <span class="ar">${billLabel[1]}</span> :</div>
      <div class="bname">${esc(cust ? cust.name : '')}</div>
      ${addr}
      ${cust && cust.trn ? `<div>TRN ${esc(cust.trn)}</div>` : ''}
      ${cust && cust.contact ? `<div>Attn: ${esc(cust.contact)}</div>` : ''}
    </div>
    <div class="icell imeta">${meta}</div>
  </div>
  ${refBar}
  ${itemsBlock}
  <div class="tail">
    ${totalsBlock}
    ${receiptBlock}
    ${strip}
    ${qrBlock}
    ${doc.notes ? `<div class="note"><b>Notes :</b> ${esc(doc.notes)}</div>` : ''}
    ${signBlock}
  </div>` });
}

module.exports = { render, totals, TYPES, themeStyle, logoSrc, regLine, esc, fmtDate, page, metaRow, termsBlock };
