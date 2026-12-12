'use strict';
/* Accounts: a double-entry ledger that fills itself.

   Sales invoices, payment receipts, approved expenses, supplier bills and
   supplier payments each post one journal entry, tagged with their source.
   Saving the source again replaces its entry, so the ledger always matches
   the documents. Manual journal entries are for everything else. */
const docsView = require('../docs');
const { DbError } = require('../store/repo');

const now = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => Number(v) || 0;

/* code, name, type, use */
const CHART = [
  ['1000', 'Cash on hand', 'asset', 'cash'],
  ['1010', 'Petty cash', 'asset', 'cash'],
  ['1100', 'Bank', 'asset', 'bank'],
  ['1200', 'Accounts receivable', 'asset', 'receivable'],
  ['1300', 'Inventory', 'asset', 'other'],
  ['1400', 'VAT input (recoverable)', 'asset', 'tax'],
  ['1500', 'Fixed assets', 'asset', 'other'],
  ['2000', 'Accounts payable', 'liability', 'payable'],
  ['2100', 'VAT output (payable)', 'liability', 'tax'],
  ['2200', 'Employee claims payable', 'liability', 'payable'],
  ['2300', 'Salaries payable', 'liability', 'other'],
  ['3000', "Owner's capital", 'equity', 'other'],
  ['3100', 'Retained earnings', 'equity', 'other'],
  ['4000', 'Sales', 'income', 'other'],
  ['4100', 'Service & maintenance income', 'income', 'other'],
  ['4200', 'Other income', 'income', 'other'],
  ['5000', 'Purchases / cost of sales', 'expense', 'other'],
  ['5100', 'Subcontractor costs', 'expense', 'other'],
  ['6000', 'Salaries & wages', 'expense', 'other'],
  ['6100', 'Rent', 'expense', 'other'],
  ['6200', 'Utilities', 'expense', 'other'],
  ['6300', 'Fuel & transport', 'expense', 'other'],
  ['6400', 'Travel & accommodation', 'expense', 'other'],
  ['6500', 'Telephone & internet', 'expense', 'other'],
  ['6600', 'Office supplies', 'expense', 'other'],
  ['6700', 'Tools & consumables', 'expense', 'other'],
  ['6800', 'Repairs & maintenance', 'expense', 'other'],
  ['6900', 'Government fees & visas', 'expense', 'other'],
  ['6950', 'Bank charges', 'expense', 'other'],
  ['6990', 'Other expenses', 'expense', 'other'],
];
const CATEGORIES = [
  ['Fuel & transport', '6300'], ['Travel & accommodation', '6400'], ['Meals & hospitality', '6990'],
  ['Tools & consumables', '6700'], ['Office supplies', '6600'], ['Telephone & internet', '6500'],
  ['Rent', '6100'], ['Utilities', '6200'], ['Repairs & maintenance', '6800'],
  ['Government fees & visas', '6900'], ['Subcontractor', '5100'], ['Site materials', '5000'],
  ['Bank charges', '6950'], ['Other', '6990'],
];

async function seedChart(db) {
  const have = new Set((await db.list('accounts')).map(a => a.code));
  for (const [code, name, type, subtype] of CHART) {
    if (!have.has(code)) await db.insert('accounts', { code, name, type, subtype, is_active: true, created_by: 'system', created_at: now() });
  }
  const acc = await codes(db);
  const cats = new Set((await db.list('expense_categories')).map(c => c.name.toLowerCase()));
  for (const [name, code] of CATEGORIES) {
    if (!cats.has(name.toLowerCase())) await db.insert('expense_categories', { name, account_id: acc[code] ? acc[code].id : null, created_by: 'system', created_at: now() });
  }
}

async function codes(db) {
  const m = {};
  for (const a of await db.list('accounts')) m[a.code] = a;
  return m;
}

/* ---------------- posting ---------------- */
async function unpost(db, type, id) {
  await db.delWhere('journal_entries', { source_type: type, source_id: id });
}

/* lines: [{ code | account_id, debit, credit, description, party }] */
async function post(db, src, entry, nextNumber) {
  const acc = await codes(db);
  const lines = [];
  for (const l of entry.lines) {
    const d = r2(l.debit), c = r2(l.credit);
    if (!d && !c) continue;
    const account_id = l.account_id || (acc[l.code] && acc[l.code].id);
    if (!account_id) throw new DbError('Account ' + (l.code || '?') + ' is missing from the chart of accounts.', 400);
    lines.push({ account_id, debit: d, credit: c, description: l.description || '', party: l.party || '' });
  }
  await unpost(db, src.type, src.id);
  if (!lines.length) return null;
  const dr = r2(lines.reduce((s, l) => s + l.debit, 0)), cr = r2(lines.reduce((s, l) => s + l.credit, 0));
  if (Math.abs(dr - cr) > 0.01) throw new DbError('Posting for ' + src.ref + ' does not balance (' + dr + ' / ' + cr + ').', 400);
  const id = await db.insert('journal_entries', {
    number: await nextNumber(db, 'JV'), date: entry.date || today(), memo: entry.memo || '',
    source_type: src.type, source_id: src.id, source_ref: src.ref || '', total: dr,
    created_by: 'auto', created_at: now(), updated_at: now(),
  });
  let seq = 1;
  for (const l of lines) await db.insert('journal_lines', { ...l, parent_id: id, seq: seq++ });
  return id;
}

async function postDoc(db, doc, nextNumber) {
  if (!doc) return;
  if (!['INV', 'RC'].includes(doc.doc_type) || doc.status === 'cancelled') return unpost(db, 'doc', doc.id);
  const cust = doc.customer_id ? await db.get('customers', doc.customer_id) : null;
  const party = cust ? cust.name : '';
  if (doc.doc_type === 'INV') {
    const lines = await db.list('doc_lines', { doc_id: doc.id });
    const items = {};
    for (const it of await db.list('items')) items[it.id] = it;
    const t = docsView.totals(lines, doc.discount_pct);
    // split income between products and services by line value
    let svc = 0, all = 0;
    for (const l of lines) {
      const v = num(l.qty) * num(l.rate);
      all += v;
      if (l.item_id && items[l.item_id] && items[l.item_id].kind === 'service') svc += v;
    }
    const svcNet = all ? r2(t.net * svc / all) : 0;
    return post(db, { type: 'doc', id: doc.id, ref: doc.number }, {
      date: doc.doc_date, memo: 'Sales invoice ' + doc.number + (party ? ' · ' + party : ''),
      lines: [
        { code: '1200', debit: t.total, party, description: doc.number },
        { code: '4000', credit: r2(t.net - svcNet), party, description: 'Sales' },
        { code: '4100', credit: svcNet, party, description: 'Services' },
        { code: '2100', credit: t.vat, party, description: 'Output VAT' },
      ],
    }, nextNumber);
  }
  let extra = {};
  try { extra = JSON.parse(doc.extra_json || '{}'); } catch (e) {}
  const paid = r2(extra.paid_amount);
  const cash = /cash/i.test(extra.payment_method || '');
  return post(db, { type: 'doc', id: doc.id, ref: doc.number }, {
    date: doc.doc_date, memo: 'Receipt ' + doc.number + (extra.against_doc ? ' against ' + extra.against_doc : '') + (party ? ' · ' + party : ''),
    lines: [
      { code: cash ? '1000' : '1100', debit: paid, party, description: extra.payment_method || '' },
      { code: '1200', credit: paid, party, description: extra.against_doc || doc.number },
    ],
  }, nextNumber);
}

const VIA = { cash: '1000', petty_cash: '1010', bank: '1100', card: '1100', employee: '2200' };

async function postExpense(db, e, nextNumber) {
  if (!e) return;
  const active = ['approved', 'paid'].includes(e.status);
  if (!active) { await unpost(db, 'expense', e.id); return unpost(db, 'expense-pay', e.id); }
  const cat = e.category_id ? await db.get('expense_categories', e.category_id) : null;
  const sup = e.supplier_id ? await db.get('suppliers', e.supplier_id) : null;
  const emp = e.employee_id ? await db.get('employees', e.employee_id) : null;
  const party = sup ? sup.name : (emp ? emp.name : '');
  const byEmployee = e.paid_via === 'employee';
  const credit = byEmployee ? { code: '2200' } : (e.paid_from ? { account_id: e.paid_from } : { code: VIA[e.paid_via] || '1000' });
  await post(db, { type: 'expense', id: e.id, ref: e.number }, {
    date: e.date, memo: 'Expense ' + e.number + ' · ' + (e.description || ''),
    lines: [
      cat && cat.account_id ? { account_id: cat.account_id, debit: e.amount, party, description: e.description } : { code: '6990', debit: e.amount, party, description: e.description },
      { code: '1400', debit: e.vat, party, description: 'Input VAT' },
      { ...credit, credit: r2(num(e.amount) + num(e.vat)), party, description: e.paid_via },
    ],
  }, nextNumber);
  if (byEmployee && e.status === 'paid') {
    await post(db, { type: 'expense-pay', id: e.id, ref: e.number }, {
      date: today(), memo: 'Claim paid ' + e.number + (party ? ' · ' + party : ''),
      lines: [
        { code: '2200', debit: r2(num(e.amount) + num(e.vat)), party },
        e.paid_from ? { account_id: e.paid_from, credit: r2(num(e.amount) + num(e.vat)), party } : { code: '1000', credit: r2(num(e.amount) + num(e.vat)), party },
      ],
    }, nextNumber);
  } else await unpost(db, 'expense-pay', e.id);
}

async function postBill(db, b, nextNumber) {
  if (!b) return;
  if (b.status === 'cancelled') return unpost(db, 'bill', b.id);
  const sup = await db.get('suppliers', b.supplier_id);
  const party = sup ? sup.name : '';
  return post(db, { type: 'bill', id: b.id, ref: b.number }, {
    date: b.bill_date, memo: 'Supplier bill ' + b.number + (b.supplier_invoice_no ? ' (' + b.supplier_invoice_no + ')' : '') + ' · ' + party,
    lines: [
      b.expense_account_id ? { account_id: b.expense_account_id, debit: b.subtotal, party } : { code: '5000', debit: b.subtotal, party },
      { code: '1400', debit: b.vat, party, description: 'Input VAT' },
      { code: '2000', credit: r2(num(b.subtotal) + num(b.vat)), party, description: b.supplier_invoice_no || b.number },
    ],
  }, nextNumber);
}

async function postPayment(db, p, nextNumber) {
  if (!p) return;
  const sup = await db.get('suppliers', p.supplier_id);
  const party = sup ? sup.name : '';
  return post(db, { type: 'payment', id: p.id, ref: p.number }, {
    date: p.date, memo: 'Payment ' + p.number + ' · ' + party,
    lines: [
      { code: '2000', debit: p.amount, party, description: p.reference || p.method },
      p.paid_from ? { account_id: p.paid_from, credit: p.amount, party } : { code: p.method === 'cash' ? '1000' : '1100', credit: p.amount, party },
    ],
  }, nextNumber);
}

/* a bill's paid amount and status follow its payments */
async function refreshBill(db, billId) {
  if (!billId) return;
  const b = await db.get('supplier_bills', billId);
  if (!b) return;
  const paid = r2((await db.list('supplier_payments', { bill_id: billId })).reduce((s, p) => s + num(p.amount), 0));
  const total = r2(b.total);
  let status = b.status;
  if (status !== 'cancelled') status = paid <= 0 ? 'unpaid' : (paid + 0.009 >= total ? 'paid' : 'partial');
  await db.update('supplier_bills', billId, { paid_amount: paid, status, updated_at: now() });
}

/* post everything that exists but has no entry yet (first run on an existing company) */
async function backfill(db, nextNumber) {
  const posted = new Set((await db.list('journal_entries')).map(j => j.source_type + ':' + j.source_id));
  for (const d of await db.list('docs')) if (['INV', 'RC'].includes(d.doc_type) && !posted.has('doc:' + d.id)) await postDoc(db, d, nextNumber);
}

/* ---------------- reports ---------------- */
const NORMAL_DEBIT = { asset: true, expense: true };
const sign = (type, d, c) => NORMAL_DEBIT[type] ? d - c : c - d;

async function sums(db, from, to) {
  const where = [], params = [];
  if (from) { where.push('j."date" >= ?'); params.push(from); }
  if (to) { where.push('j."date" <= ?'); params.push(to); }
  const rows = await db.query('SELECT l."account_id" AS account_id, SUM(l."debit") AS d, SUM(l."credit") AS c FROM ' +
    db.table('journal_lines') + ' l JOIN ' + db.table('journal_entries') + ' j ON j."id" = l."parent_id"' +
    (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' GROUP BY l."account_id"', params);
  const m = {};
  for (const r of rows) m[String(r.account_id)] = { d: num(r.d), c: num(r.c) };
  return m;
}

async function trialBalance(db, to) {
  const s = await sums(db, null, to || today());
  const rows = [];
  let td = 0, tc = 0;
  for (const a of (await db.list('accounts', {}, '"code"'))) {
    const x = s[a.id];
    if (!x) continue;
    const net = r2(x.d - x.c);
    const debit = net > 0 ? net : 0, credit = net < 0 ? -net : 0;
    td += debit; tc += credit;
    rows.push({ id: a.id, code: a.code, name: a.name, type: a.type, debit, credit });
  }
  return { to: to || today(), rows, total_debit: r2(td), total_credit: r2(tc) };
}

async function profitLoss(db, from, to) {
  const s = await sums(db, from, to);
  const income = [], expense = [];
  for (const a of await db.list('accounts', {}, '"code"')) {
    if (!['income', 'expense'].includes(a.type) || !s[a.id]) continue;
    const amt = r2(sign(a.type, s[a.id].d, s[a.id].c));
    if (!amt) continue;
    (a.type === 'income' ? income : expense).push({ id: a.id, code: a.code, name: a.name, amount: amt });
  }
  const ti = r2(income.reduce((x, r) => x + r.amount, 0)), te = r2(expense.reduce((x, r) => x + r.amount, 0));
  return { from, to, income, expense, total_income: ti, total_expense: te, net: r2(ti - te) };
}

async function balanceSheet(db, to) {
  const s = await sums(db, null, to || today());
  const groups = { asset: [], liability: [], equity: [] };
  let earnings = 0;
  for (const a of await db.list('accounts', {}, '"code"')) {
    const x = s[a.id];
    if (!x) continue;
    const amt = r2(sign(a.type, x.d, x.c));
    if (a.type === 'income') earnings += amt;
    else if (a.type === 'expense') earnings -= amt;
    else if (amt) groups[a.type].push({ id: a.id, code: a.code, name: a.name, amount: amt });
  }
  if (r2(earnings)) groups.equity.push({ code: '', name: 'Profit / loss to date', amount: r2(earnings) });
  const tot = (k) => r2(groups[k].reduce((x, r) => x + r.amount, 0));
  return { to: to || today(), ...groups, total_assets: tot('asset'), total_liabilities: tot('liability'), total_equity: tot('equity') };
}

async function ledger(db, accountId, from, to) {
  const a = await db.get('accounts', accountId);
  if (!a) throw new DbError('Account not found.', 404);
  const open = from ? ((await sums(db, null, prevDay(from)))[a.id] || { d: 0, c: 0 }) : { d: 0, c: 0 };
  let bal = r2(sign(a.type, open.d, open.c));
  const params = [accountId];
  let where = ' WHERE l."account_id" = ?';
  if (from) { where += ' AND j."date" >= ?'; params.push(from); }
  if (to) { where += ' AND j."date" <= ?'; params.push(to); }
  const rows = await db.query('SELECT j."id" AS entry_id, j."date" AS date, j."number" AS number, j."memo" AS memo, j."source_type" AS source_type, ' +
    'j."source_ref" AS source_ref, l."description" AS description, l."party" AS party, l."debit" AS debit, l."credit" AS credit FROM ' +
    db.table('journal_lines') + ' l JOIN ' + db.table('journal_entries') + ' j ON j."id" = l."parent_id"' + where +
    ' ORDER BY j."date", j."number"', params);
  const opening = bal;
  const out = rows.map(r => {
    const d = num(r.debit), c = num(r.credit);
    bal = r2(bal + sign(a.type, d, c));
    const date = r.date instanceof Date ? r.date.toISOString().slice(0, 10) : String(r.date).slice(0, 10);
    return { entry_id: String(r.entry_id), date, number: r.number, memo: r.memo, source_ref: r.source_ref, description: r.description, party: r.party, debit: d, credit: c, balance: bal };
  });
  return { account: a, from, to, opening, closing: bal, rows: out };
}
const prevDay = (d) => new Date(Date.parse(d) - 864e5).toISOString().slice(0, 10);

async function vatReturn(db, from, to) {
  const s = await sums(db, from, to);
  const acc = await codes(db);
  const net = (code, debitNormal) => {
    const a = acc[code]; const x = a && s[a.id];
    if (!x) return 0;
    return r2(debitNormal ? x.d - x.c : x.c - x.d);
  };
  const output = net('2100', false), input = net('1400', true);
  const sales = r2(net('4000', false) + net('4100', false) + net('4200', false));
  let purchases = 0;
  for (const a of Object.values(acc)) if (a.type === 'expense' && s[a.id]) purchases += s[a.id].d - s[a.id].c;
  return { from, to, sales: r2(sales), output_vat: output, purchases: r2(purchases), input_vat: input, net_payable: r2(output - input) };
}

const ageBucket = (date, asOf) => {
  const days = Math.floor((Date.parse(asOf) - Date.parse(date)) / 864e5);
  return days <= 30 ? 'b0' : days <= 60 ? 'b30' : days <= 90 ? 'b60' : 'b90';
};

async function receivables(db) {
  const asOf = today();
  const cust = {};
  for (const c of await db.list('customers')) cust[c.id] = c.name;
  const docs = await db.list('docs');
  const lines = {};
  for (const l of await db.list('doc_lines')) (lines[l.doc_id] = lines[l.doc_id] || []).push(l);
  const paidAgainst = {}, unallocated = {};
  for (const d of docs) {
    if (d.doc_type !== 'RC' || d.status === 'cancelled') continue;
    let x = {}; try { x = JSON.parse(d.extra_json || '{}'); } catch (e) {}
    const amt = num(x.paid_amount);
    if (x.against_doc) paidAgainst[x.against_doc] = (paidAgainst[x.against_doc] || 0) + amt;
    else unallocated[d.customer_id] = (unallocated[d.customer_id] || 0) + amt;
  }
  const invoices = [], by = {};
  for (const d of docs) {
    if (d.doc_type !== 'INV' || d.status === 'cancelled') continue;
    const total = docsView.totals(lines[d.id] || [], d.discount_pct).total;
    const paid = r2(paidAgainst[d.number] || 0);
    const due = r2(total - paid);
    if (due <= 0.009) continue;
    const bucket = ageBucket(d.due_date || d.doc_date, asOf);
    invoices.push({ id: d.id, number: d.number, date: d.doc_date, due_date: d.due_date, customer: cust[d.customer_id] || '', total, paid, due, bucket });
    const k = d.customer_id || '-';
    const p = by[k] = by[k] || { customer: cust[d.customer_id] || '(no customer)', b0: 0, b30: 0, b60: 0, b90: 0, total: 0, credit: r2(unallocated[d.customer_id] || 0) };
    p[bucket] = r2(p[bucket] + due); p.total = r2(p.total + due);
  }
  const parties = Object.values(by).sort((a, b) => b.total - a.total);
  return { as_of: asOf, invoices, parties, total: r2(parties.reduce((s, p) => s + p.total, 0)) };
}

async function payables(db) {
  const asOf = today();
  const sup = {};
  for (const s of await db.list('suppliers')) sup[s.id] = s.name;
  const bills = [], by = {};
  for (const b of await db.list('supplier_bills')) {
    if (b.status === 'cancelled') continue;
    const due = r2(num(b.total) - num(b.paid_amount));
    if (due <= 0.009) continue;
    const bucket = ageBucket(b.due_date || b.bill_date, asOf);
    bills.push({ id: b.id, number: b.number, supplier_invoice_no: b.supplier_invoice_no, date: b.bill_date, due_date: b.due_date, supplier: sup[b.supplier_id] || '', total: num(b.total), paid: num(b.paid_amount), due, bucket });
    const p = by[b.supplier_id] = by[b.supplier_id] || { supplier: sup[b.supplier_id] || '', b0: 0, b30: 0, b60: 0, b90: 0, total: 0 };
    p[bucket] = r2(p[bucket] + due); p.total = r2(p.total + due);
  }
  const parties = Object.values(by).sort((a, b) => b.total - a.total);
  return { as_of: asOf, bills, parties, total: r2(parties.reduce((s, p) => s + p.total, 0)) };
}

module.exports = {
  CHART, CATEGORIES, seedChart, codes, post, unpost, postDoc, postExpense, postBill, postPayment, refreshBill, backfill,
  trialBalance, profitLoss, balanceSheet, ledger, vatReturn, receivables, payables, sums,
};
