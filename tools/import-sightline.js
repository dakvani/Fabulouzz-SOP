'use strict';
/* Bring Fabulouzz SightLine projects into one SOP company: projects, their tasks (scope of work,
   dates, status, dependencies) and the live updates/notifications, so each appears under
   Projects → Dashboards with its timeline, S-curve and feed.

     node tools\import-sightline.js <backup_data.json> --company <short-name> [--dry-run] [--create-customers]

   - --dry-run shows what would be imported and changes nothing. Always run it first.
   - Customers are matched to SightLine's client name (case-insensitive). With --create-customers a
     missing customer is created; otherwise the project is imported without a customer.
   - A project already in SOP with the same name and start date is skipped, so running it twice is safe.
   - The SightLine backup is only read. Its user accounts, roles and email subscribers are NOT imported:
     staff sign in to SOP with their own SOP accounts, and clients get portal access from CRM. */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : undefined; };
const has = (n) => args.includes('--' + n);
const src = args.find(a => !a.startsWith('--') && a !== flag('company'));
if (!src || !fs.existsSync(src) || !flag('company')) {
  console.error('\n  Usage: node tools\\import-sightline.js <backup_data.json> --company <short-name> [--dry-run] [--create-customers]\n');
  process.exit(1);
}
const DRY = has('dry-run');

const STATUS = { Completed: 'done', Processing: 'in_progress', Initiating: 'in_progress', Planning: 'todo' };
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

(async () => {
  require('../lib/envfile').loadEnvFile();
  const data = JSON.parse(fs.readFileSync(path.resolve(src), 'utf8'));
  const { openStorage } = require('../lib/store');
  const { createPlatform } = require('../lib/platform');
  const engine = require('../lib/modules/engine');
  const store = openStorage({ dataDir: path.join(__dirname, '..', 'data') });
  const P = createPlatform(store);
  await P.init();
  const co = (await P.listCompanies()).find(c => c.slug === flag('company'));
  if (!co) { console.error('\n  No company with the short name "' + flag('company') + '". Companies: ' + (await P.listCompanies()).map(c => c.slug).join(', ') + '\n'); process.exit(1); }
  const db = await P.companyDb(co);
  await engine.prepare(db);
  const S = {}; for (const r of await db.list('settings')) S[r.id] = r.value;
  const c = { db, S, company: co, P, user: { id: 'import' }, userName: 'SightLine import', can: () => true, need: () => {}, audit: async () => {} };

  console.log('\n  Storage : ' + store.kind + '  ' + store.label);
  console.log('  Company : ' + co.name + (DRY ? '   (dry run: nothing is changed)' : ''));
  console.log('  Source  : ' + path.resolve(src) + '\n');

  const customers = await db.list('customers');
  const existing = await db.list('projects');
  const totals = { projects: 0, skipped: 0, tasks: 0, updates: 0, customers: 0 };

  for (const sp of data.projects || []) {
    const name = String(sp.title || '').trim() || 'Untitled project';
    if (existing.some(p => p.name === name && (p.start_date || '') === (sp.start_date || ''))) {
      console.log('  = ' + name + ': already in SOP, skipped');
      totals.skipped++; continue;
    }
    const tasks = (data.tasks || []).filter(t => t.project_id === sp.id).sort((a, b) => (a.task_number || 0) - (b.task_number || 0));
    const notes = (data.notifications || []).filter(n => n.project_id === sp.id);
    let cust = customers.find(x => String(x.name || '').trim().toLowerCase() === String(sp.client_name || '').trim().toLowerCase());
    const custNote = cust ? 'customer ' + cust.name : sp.client_name ? (has('create-customers') ? 'new customer ' + sp.client_name : 'no customer (' + sp.client_name + ' not found)') : 'no customer';
    const allDone = tasks.length && tasks.every(t => t.status === 'Completed');
    console.log('  + ' + name + '  · ' + tasks.length + ' tasks, ' + notes.length + ' updates, ' + custNote);
    if (DRY) { totals.projects++; totals.tasks += tasks.length; totals.updates += notes.length; continue; }

    if (!cust && sp.client_name && has('create-customers')) {
      cust = await engine.createRecord(c, 'customers', { name: sp.client_name }).catch(async () => {
        // customers are a core table, not a module entity: insert it directly
        const row = { id: require('crypto').randomUUID(), name: sp.client_name, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        await db.insert('customers', row); return row;
      });
      customers.push(cust); totals.customers++;
    }
    const p = await engine.createRecord(c, 'projects', {
      name, customer_id: cust ? cust.id : '', status: allDone ? 'completed' : 'active', location: sp.location || '',
      manager: sp.project_manager || '', project_engineer: sp.project_engineer || '', reporting_to: sp.reporting_to || '',
      po_ref: sp.project_ref || '', start_date: sp.start_date || '', end_date: sp.end_date || '',
      description: 'Imported from Fabulouzz SightLine' + (sp.company ? ' (' + sp.company + ')' : '') + '.',
      project_type: 'construction', display_theme: 'emerald',
    });
    for (const t of tasks) {
      const start = sp.start_date ? addDays(sp.start_date, Number(t.start_day) || 0) : '';
      const due = start ? addDays(start, Math.max(1, Number(t.duration) || 1) - 1) : '';
      await engine.createRecord(c, 'project_tasks', {
        project_id: p.id, task_no: t.task_number || '', title: t.name || 'Task', status: STATUS[t.status] || 'todo',
        start_date: start, due_date: due, est_hours: Math.max(1, Number(t.duration) || 1) * 8,
        depends_on: Array.isArray(t.dependencies) ? t.dependencies.join(', ') : '',
        description: t.status === 'Initiating' ? 'SightLine status: Initiating' : '',
      });
      totals.tasks++;
    }
    for (const n of notes) {
      const msg = String(n.message || '').trim();
      if (!msg) continue;
      const u = await engine.createRecord(c, 'project_updates', {
        project_id: p.id, title: msg.split('\n')[0].slice(0, 140), body: msg.length > 140 || msg.includes('\n') ? msg : '',
        kind: n.type === 'live_update' ? 'broadcast' : 'update', visible_to_client: true,
      });
      if (n.created_at) await db.update('project_updates', u.id, { created_at: new Date(n.created_at).toISOString() });
      totals.updates++;
    }
    await engine.recalcProject(db, p.id);
    totals.projects++;
  }
  console.log('\n  ' + (DRY ? 'Would import' : 'Imported') + ': ' + totals.projects + ' project(s), ' + totals.tasks + ' task(s), ' + totals.updates + ' update(s)' +
    (totals.customers ? ', ' + totals.customers + ' new customer(s)' : '') + (totals.skipped ? '; ' + totals.skipped + ' already there' : '') + '\n');
  process.exit(0);
})().catch(e => { console.error('\n  Import failed: ' + (e && e.message || e) + '\n'); process.exit(1); });
