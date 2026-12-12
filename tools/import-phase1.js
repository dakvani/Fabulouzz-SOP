'use strict';
/* Bring a Phase 1 (Fabulouzz ERP) database into SOP as a company of its own.

     node tools\import-phase1.js "..\erp\data\erp.db" --name "Supply Stars for Trade Est." --slug supply-stars [--owner you@example.com]

   - Creates a new company database (SQLite file, or a PostgreSQL schema when DATABASE_URL is set).
   - Copies settings, customers, items, documents with their lines, glossary, translation cache
     and the numbering counters, so the next invoice carries on from the same number.
   - The Phase 1 letterhead logo and bank logo are taken from the Phase 1 webroot folder.
   - The Phase 1 database is only read, never changed.
   Run it with SOP stopped (or at least idle). */
const fs = require('fs');
const path = require('path');
const { openStorage } = require('../lib/store');
const { createPlatform } = require('../lib/platform');

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : undefined; };
const src = args.find(a => !a.startsWith('--') && !Object.values({ n: flag('name'), s: flag('slug'), o: flag('owner') }).includes(a));
if (!src || !fs.existsSync(src)) {
  console.error('\n  Usage: node tools\\import-phase1.js <path\\to\\erp.db> --name "Company" [--slug short-name] [--owner email]\n');
  process.exit(1);
}

const dataUrl = (file) => {
  if (!fs.existsSync(file)) return '';
  const ext = path.extname(file).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.svg' ? 'image/svg+xml' : 'image/jpeg';
  return 'data:' + mime + ';base64,' + fs.readFileSync(file).toString('base64');
};

(async () => {
  const { DatabaseSync } = require('node:sqlite');
  const old = new DatabaseSync(path.resolve(src), { readOnly: true });
  const has = (t) => !!old.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t);
  const all = (t) => has(t) ? old.prepare('SELECT * FROM ' + t).all() : [];

  const settings = Object.fromEntries(all('settings').map(r => [r.id, r.value == null ? '' : String(r.value)]));
  const name = flag('name') || settings.company_en || 'Imported company';
  const webroot = path.join(path.dirname(path.resolve(src)), '..', 'webroot');

  // the Phase 1 look: its own logo and maroon/gold colours
  const imported = { ...settings };
  for (const k of ['bank_logo', 'qr_default_image', 'logo_image']) {
    const v = imported[k] || '';
    if (v.startsWith('/')) imported[k] = dataUrl(path.join(webroot, v.replace(/^\/+/, '')));
  }
  if (!imported.logo_image) imported.logo_image = dataUrl(path.join(webroot, 'logo.png'));
  Object.assign(imported, {
    doc_ink_color: settings.doc_ink_color || '#4A2127',
    doc_title_color: settings.doc_title_color || '#A81F26',
    doc_accent_color: settings.doc_accent_color || '#C2922F',
  });

  const store = openStorage({ dataDir: path.join(__dirname, '..', 'data') });
  const P = createPlatform(store);
  await P.init();
  console.log('\n  Storage : ' + store.kind + '  ' + store.label);
  console.log('  Source  : ' + path.resolve(src));

  const co = await P.createCompany({ name, name_ar: settings.company_ar || '', slug: flag('slug'), settings: imported }, null);
  const db = await P.companyDb(co);
  console.log('  Company : ' + co.name + '  ->  ' + store.describe(co.db_ref) + '\n');

  const report = {};
  const note = (t, okd, skipped) => { report[t] = { copied: okd, skipped }; };
  const copy = async (table, rows, map) => {
    let n = 0, skip = 0;
    for (const r of rows) {
      try { await db.insert(table, map(r)); n++; }
      catch (e) { skip++; console.log('  ! ' + table + ' ' + (r.number || r.part_no || r.name || r.id) + ': ' + e.message); }
    }
    note(table, n, skip);
  };
  const clean = (r) => { const o = {}; for (const k in r) o[k] = r[k] == null ? '' : r[k]; return o; };
  const ts = (v) => (v && !isNaN(Date.parse(v))) ? v : new Date().toISOString();

  await copy('customers', all('customers'), r => ({ ...clean(r), created_at: ts(r.created_at), updated_at: null }));
  await copy('items', all('items'), r => ({ ...clean(r), kind: r.kind === 'service' ? 'service' : 'item',
    active: r.active === '' || r.active == null ? true : r.active, created_at: ts(r.created_at) }));
  const custIds = new Set((await db.list('customers')).map(c => c.id));
  const itemIds = new Set((await db.list('items')).map(c => c.id));
  await copy('docs', all('docs'), r => ({
    ...clean(r), customer_json: undefined,
    customer_id: custIds.has(r.customer_id) ? r.customer_id : null,
    status: ['draft', 'sent', 'accepted', 'paid', 'cancelled'].includes(r.status) ? r.status : 'draft',
    doc_date: r.doc_date || String(r.created_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10),
    extra_json: r.extra_json || '{}', created_by: 'Phase 1 import',
    created_at: ts(r.created_at), updated_at: r.updated_at ? ts(r.updated_at) : null,
  }));
  const docIds = new Set((await db.list('docs')).map(d => d.id));
  await copy('doc_lines', all('lines').filter(l => docIds.has(l.doc_id)), r => ({
    ...clean(r), item_id: itemIds.has(r.item_id) ? r.item_id : null, seq: r.seq || 1,
  }));
  await copy('glossary', all('glossary'), r => ({ ...clean(r), created_at: ts(r.created_at) }));
  await copy('mt_cache', all('mtcache'), r => ({ ...clean(r), created_at: ts(r.created_at) }));
  let counters = 0;
  for (const r of all('counters')) { await db.upsert('counters', { id: r.id, seq: Number(r.seq) || 0 }); counters++; }
  note('counters', counters, 0);

  const owner = flag('owner');
  if (owner) {
    const u = await P.findUserByEmail(owner);
    if (u) { await P.setMembership(u.id, co.id, 'owner', null); console.log('  Owner   : ' + u.email); }
    else console.log('  ! No SOP user with email ' + owner + ' - add them from Team & Access instead.');
  }
  await P.audit(null, 'import', 'company', co.id, 'Imported from Phase 1 database ' + path.basename(src), co.id);

  for (const [t, r] of Object.entries(report)) {
    console.log('  ' + (t + '            ').slice(0, 12) + r.copied + ' copied' + (r.skipped ? ', ' + r.skipped + ' skipped (see above)' : ''));
  }
  console.log('\n  Done. Platform administrators see the company under Companies & Databases.\n');
  process.exit(0);
})().catch((e) => { console.error('\n  Import failed: ' + (e && e.message || e) + '\n'); process.exit(1); });
