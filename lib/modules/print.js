'use strict';
/* A4 printouts for module records, on the same page as quotations and invoices
   (lib/docs.js page(): letterhead, legal name, title and number at the top, the
   one-line footer on the bottom edge of every sheet, doc.css + paginate.js):
     work_orders      Maintenance work order / site visit report (customer signs)
     purchase_orders  Purchase order to a supplier
   Empty work-order fields print as ruled blank lines, so a blank sheet can be
   filled by hand on site and the details typed in afterwards. */
const { page, metaRow, termsBlock, esc, fmtDate } = require('../docs');
const { money, amountWordsEn, amountWordsAr } = require('../numwords');
const { ENTITIES, TEAM_ROLES, parseTeam } = require('./meta');
const ROLE_AR = { engineer: 'مهندس', technician: 'فني', salesman: 'مندوب مبيعات', management: 'الإدارة' };
/* the visit team on one wrapping row, grouped by role: "Engineer : A · Technician : B, C".
   An empty team prints every role with a line to write on. */
function teamRow(team) {
  const groups = TEAM_ROLES.map(o => ({ o, names: team.filter(t => t.role === o.v).map(t => t.name) }));
  const shown = team.length ? groups.filter(g => g.names.length) : groups;
  return `<div class="subject team"><span class="slbl tml">Visit team <span class="ar">فريق الزيارة</span> :</span>${shown.map(g =>
    `<span class="tm"><span class="slbl">${esc(g.o.l)} <span class="ar">${ROLE_AR[g.o.v]}</span> :</span> ${g.names.length ? `<b>${esc(g.names.join(', '))}</b>` : '<span class="tmblank"></span>'}</span>`).join('')}</div>`;
}

const optLabel = (entity, field, v) => {
  const f = ENTITIES[entity].fields.find(x => x.name === field);
  const o = f && f.options && f.options.find(x => x.v === v);
  return o ? o.l : (v || '');
};
const ruled = (n) => Array.from({ length: n }, () => '<div class="wline"></div>').join('');
const text = (v) => esc(v).replace(/\n/g, '<br>');
/* a titled section of the matter: the text, or ruled lines to write on */
const sec = (en, ar, v, blank = 3) => `<div class="sec"><div class="blk">${en} <span class="ar">${ar}</span></div>
  ${v ? `<div class="stxt">${text(v)}</div>` : ruled(blank)}</div>`;
/* a one-line row across the frame, like the quotation's subject line */
const line = (en, ar, v) => `<div class="subject"><span class="slbl">${en} <span class="ar">${ar}</span> :</span> <b>${esc(v || '')}</b></div>`;

function workOrder(wo, mats, cust, ticket, project, S) {
  const r = Number(wo.rating) || 0;
  const RATES = [[5, 'Excellent', 'ممتاز'], [4, 'Good', 'جيد'], [3, 'Fair', 'مقبول'], [2, 'Poor', 'ضعيف']];
  const addr = cust ? [cust.address1, cust.address2, [cust.city, cust.country].filter(Boolean).join(' · ')].filter(Boolean) : [];
  const site = wo.site_address ? [wo.site_address] : addr;
  const contact = wo.contact_person || (cust && cust.contact);
  const phone = wo.contact_phone || (cust && cust.phone);
  // header boxes show only what was filled in; the sections below keep ruled lines to write on

  const matRows = mats.length
    ? mats.map((m, i) => `<tr><td class="c-no">${i + 1}</td><td class="c-part">${esc(m.part_no)}</td><td class="c-desc">${esc(m.description)}</td>
        <td class="c-qty">${esc(Number(m.qty) || '')}</td><td class="c-uom">${esc(m.uom)}</td></tr>`).join('')
    : Array.from({ length: 4 }, (_, i) => `<tr class="blank"><td class="c-no">${i + 1}</td><td class="c-part"></td><td class="c-desc"></td><td class="c-qty"></td><td class="c-uom"></td></tr>`).join('');

  const team = parseTeam(wo.team, false, wo.technicians);
  // the company's signer: the first engineer, else the first technician, else whoever is listed first
  const lead = team.find(t => t.role === 'engineer') || team.find(t => t.role === 'technician') || team[0];
  const leadRole = lead && TEAM_ROLES.find(o => o.v === lead.role);
  const pad = (img) => `<div class="spad">${img ? `<img src="${esc(img)}" alt="">` : ''}</div>`;
  const signedAt = wo.signed_at ? new Date(wo.signed_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '';

  const src = `
  <div class="info">
    <div class="icell ibill">
      <div class="blab">Customer <span class="ar">العميل</span> :</div>
      ${cust ? `<div class="bname">${esc(cust.name)}</div>` : ruled(3)}
      ${site.map(x => `<div>${esc(x)}</div>`).join('')}
      ${contact ? `<div>Attn: ${esc(contact)}</div>` : ''}
      ${phone ? `<div>Tel: ${esc(phone)}</div>` : ''}
    </div>
    <div class="icell imeta">
      ${metaRow('Work type', 'نوع العمل', optLabel('work_orders', 'work_type', wo.work_type))}
      ${metaRow('Visit date', 'تاريخ الزيارة', fmtDate(wo.visit_date || wo.scheduled_date || ''))}
      ${metaRow('Priority', 'الأولوية', optLabel('work_orders', 'priority', wo.priority))}
      ${metaRow('Ticket No.', 'رقم البلاغ', ticket ? ticket.number : '')}
      ${metaRow('Project', 'المشروع', project ? project.number : '')}
      ${metaRow('Time in', 'وقت الدخول', wo.time_in)}
      ${metaRow('Time out', 'وقت الخروج', wo.time_out)}
    </div>
  </div>
  ${teamRow(team)}
  ${sec('Problem reported / scope of work', 'المشكلة المبلغ عنها / نطاق العمل', wo.problem_reported, 2)}
  ${sec('Equipment attended (model / serial no.)', 'المعدات (الطراز / الرقم التسلسلي)', wo.equipment, 1)}
  ${sec('Work performed', 'الأعمال المنفذة', wo.work_performed, 4)}
  <div class="pair">${sec('Findings', 'الملاحظات', wo.findings, 2)}${sec('Recommendations', 'التوصيات', wo.recommendations, 2)}</div>
  <table class="items">
    <thead><tr>
      <th class="c-no"><span class="ar">رقم</span><br>S.No.</th>
      <th class="c-part"><span class="ar">رقم القطعة</span><br>Part No.</th>
      <th class="c-desc"><span class="ar">المواد وقطع الغيار</span> Materials &amp; spare parts used</th>
      <th class="c-qty"><span class="ar">الكمية</span><br>QTY</th>
      <th class="c-uom"><span class="ar">الوحدة</span><br>Unit</th></tr></thead>
    <tbody>${matRows}</tbody>
  </table>
  <div class="tail">
    <div class="sec fb"><div class="blk">Customer feedback <span class="ar">تقييم العميل</span></div>
      <div class="rating">${RATES.map(([v, en, ar]) => `<span><i>${r === v ? '✓' : ''}</i>${en} <span class="ar">${ar}</span></span>`).join('')}
        <span class="hrs">Labour hours <span class="ar">ساعات العمل</span> : <b>${esc(wo.labour_hours ? Number(wo.labour_hours) : '______')}</b></span></div>
      ${wo.customer_remarks ? `<div class="stxt">${text(wo.customer_remarks)}</div>` : ruled(1)}
    </div>
    <div class="note">${esc(S.wo_terms || '')} <span class="ar">نؤكد بتوقيعنا أدناه إتمام الأعمال الموضحة.</span></div>
    <div class="signs three">
      <div class="sign"><div class="slab">${lead ? `${esc(leadRole.l)} <span class="ar">${ROLE_AR[lead.role]}</span>` : 'Engineer / Technician <span class="ar">المهندس / الفني</span>'}</div>${pad(wo.technician_signature)}
        <div class="sline">${esc(lead ? lead.name : 'Name · Signature')}<br>For ${esc(S.company_en || '')}</div></div>
      <div class="sign"><div class="slab">Customer Representative <span class="ar">ممثل العميل</span></div>${pad(wo.customer_signature)}
        <div class="sline">${wo.customer_rep_name ? esc(wo.customer_rep_name) + (wo.customer_rep_designation ? ' · ' + esc(wo.customer_rep_designation) : '') : 'Name · Signature'}<br>Date / time : ${esc(signedAt)}</div></div>
      <div class="sign stamp"><div class="slab">Customer Stamp <span class="ar">ختم العميل</span></div><div class="sbox"></div></div>
    </div>
  </div>`;
  return page(S, { en: 'MAINTENANCE WORK ORDER', ar: 'أمر عمل صيانة', refEn: 'Work Order No.', refAr: 'رقم أمر العمل', number: wo.number, src });
}

function purchaseOrder(po, poLines, sup, project, S) {
  const rows = poLines.map((l, i) => {
    const qty = Number(l.qty) || 0, rate = Number(l.rate) || 0, amt = qty * rate;
    const vat = amt * ((Number(l.vat_rate) || 0) / 100);
    const head = [l.part_no ? esc(l.part_no) : '', esc(l.description)].filter(Boolean).join(' - ');
    return `<tr><td class="c-no">${i + 1}</td><td class="c-desc"><div class="it-head"><span>${head || '&nbsp;'}</span></div></td>
      <td class="c-qty">${money(qty)}</td><td class="c-uom">${esc(l.uom || '')}</td>
      <td class="c-num">${money(rate)}</td><td class="c-num">${money(vat)}</td><td class="c-num">${money(amt)}</td></tr>`;
  }).join('');
  const total = Number(po.total) || 0;
  const supAddr = sup ? [sup.address, [sup.city, sup.country].filter(Boolean).join(' · ')].filter(Boolean) : [];
  const terms = termsBlock(po.terms || '');

  const src = `
  <div class="info">
    <div class="icell ibill">
      <div class="blab">Supplier <span class="ar">المورد</span> :</div>
      <div class="bname">${esc(sup ? sup.name : '')}</div>
      ${sup && sup.name_ar ? `<div class="ar">${esc(sup.name_ar)}</div>` : ''}
      ${supAddr.map(x => `<div>${esc(x)}</div>`).join('')}
      ${sup && sup.trn ? `<div>TRN ${esc(sup.trn)}</div>` : ''}
      ${sup && (sup.contact || sup.phone) ? `<div>Attn: ${esc([sup.contact, sup.phone].filter(Boolean).join(' · '))}</div>` : ''}
    </div>
    <div class="icell imeta">
      ${metaRow('Date', 'التاريخ', fmtDate(po.date))}
      ${metaRow('Delivery By', 'موعد التسليم', fmtDate(po.expected_date || ''))}
      ${metaRow('Your Quote Ref', 'مرجع عرض المورد', po.reference)}
      ${metaRow('Project', 'المشروع', project ? project.number : '')}
    </div>
  </div>
  ${line('Deliver To', 'التسليم إلى', po.deliver_to || S.address_en)}
  <table class="items">
    <thead><tr>
      <th class="c-no"><span class="ar">رقم</span><br>S.No.</th>
      <th class="c-desc"><span class="ar">الوصف</span> Description</th>
      <th class="c-qty"><span class="ar">الكمية</span><br>QTY</th>
      <th class="c-uom"><span class="ar">الوحدة</span><br>Unit</th>
      <th class="c-num"><span class="ar">السعر</span><br>Rate</th>
      <th class="c-num"><span class="ar">ضريبة</span><br>VAT</th>
      <th class="c-num"><span class="ar">المبلغ</span><br>Amount</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="tail">
    <div class="sumrow">
      <div class="bankcell"></div>
      <div class="totals">
        <div class="trow"><span><span class="ar">المجموع الفرعي</span> &nbsp;Subtotal</span><span>${money(Number(po.subtotal) || 0)}</span></div>
        <div class="trow"><span>VAT <span class="ar">ضريبة القيمة المضافة</span></span><span>${money(Number(po.vat) || 0)}</span></div>
        <div class="trow grand"><span><span class="ar">الإجمالي</span> &nbsp;Total</span><span>SAR ${money(total)}</span></div>
      </div>
    </div>
    <div class="words">
      <div class="wl"><b>Total In Words :</b> ${esc(amountWordsEn(total))}</div>
      <div class="wl ar"><b>المبلغ بالحروف :</b> ${esc(amountWordsAr(total))}</div>
    </div>
    ${terms ? `<div class="strip">${terms}</div>` : ''}
    ${po.notes ? `<div class="note"><b>Notes :</b> ${esc(po.notes)}</div>` : ''}
    <div class="signs">
      <div class="sign"><div class="slab">Prepared By <span class="ar">أعدها</span></div>
        <div class="sline">${esc(po.created_by || 'Name · Signature')}</div></div>
      <div class="sign"><div class="slab">For ${esc(S.company_en || '')} <span class="ar">عن المؤسسة</span></div>
        <div class="sline">Authorised Signature &nbsp;<span class="ar">التوقيع المعتمد</span></div></div>
    </div>
  </div>`;
  return page(S, { en: 'PURCHASE ORDER', ar: 'أمر شراء', refEn: 'P.O. No.', refAr: 'رقم أمر الشراء', number: po.number, src });
}

async function render(db, entity, id, S) {
  if (entity === 'work_orders') {
    const wo = await db.get('work_orders', id);
    if (!wo) return null;
    return workOrder(wo, await db.list('wo_materials', { parent_id: id }, '"seq"'),
      await db.get('customers', wo.customer_id), wo.ticket_id ? await db.get('service_tickets', wo.ticket_id) : null,
      wo.project_id ? await db.get('projects', wo.project_id) : null, S);
  }
  if (entity === 'purchase_orders') {
    const po = await db.get('purchase_orders', id);
    if (!po) return null;
    return purchaseOrder(po, await db.list('po_lines', { parent_id: id }, '"seq"'), await db.get('suppliers', po.supplier_id),
      po.project_id ? await db.get('projects', po.project_id) : null, S);
  }
  return null;
}

module.exports = { render };
