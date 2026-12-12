'use strict';
/* Storage + platform test. Runs against SQLite by default; pass "pglite" to run
   the same checks against a real PostgreSQL engine (needs: npm i -D @electric-sql/pglite).
     node test/store-test.js
     node test/store-test.js pglite */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openStorage } = require('../lib/store');
const { createPlatform } = require('../lib/platform');

async function pglitePool() {
  const { PGlite } = await import('@electric-sql/pglite');
  const { PARSERS } = require('../lib/store/postgres');
  const db = new PGlite({ parsers: PARSERS });
  let chain = Promise.resolve();
  // PGlite is a single connection: serialise "clients" so transactions do not interleave
  const pool = {
    async query(text, params) { const r = await db.query(text, params || []); return { rows: r.rows }; },
    async connect() {
      let release; const prev = chain; chain = new Promise(r => { release = r; }); await prev;
      return { query: (t, p) => db.query(t, p || []).then(r => ({ rows: r.rows })), release };
    },
  };
  return pool;
}

(async () => {
  const mode = process.argv[2] || 'sqlite';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sop-test-'));
  const store = mode === 'pglite' ? openStorage({ pool: await pglitePool(), databaseUrl: '' }) : openStorage({ dataDir: dir, databaseUrl: '' });
  const P = createPlatform(store);
  await P.init();
  console.log('storage:', store.kind);

  assert.strictEqual(await P.needsSetup(), true);
  const { user, company } = await P.setup({ name: 'Admin', email: 'Admin@Example.com', password: 'secret-pass-1' });
  assert.strictEqual(company.name, 'Fabulouzz Technologies');
  assert.strictEqual(company.slug, 'fabulouzz-technologies');
  assert.strictEqual(await P.needsSetup(), false);

  // login + session
  assert.strictEqual(await P.login('admin@example.com', 'wrong'), null);
  const L = await P.login('ADMIN@example.com', 'secret-pass-1', { ip: '127.0.0.1' });
  assert.ok(L && L.token);
  const s = await P.session(L.token);
  assert.strictEqual(s.company.id, company.id);
  assert.ok(s.access.perms.includes('platform'));

  // the company database has every table and the full settings set
  const db = await P.companyDb(company);
  const settings = await db.list('settings');
  assert.ok(settings.length >= 30, 'settings seeded: ' + settings.length);
  assert.strictEqual(settings.find(r => r.id === 'company_en').value, 'Fabulouzz Technologies');

  // typed columns and constraints
  const custId = await db.insert('customers', { name: 'ACME', created_at: new Date().toISOString() });
  const itemId = await db.insert('items', { part_no: 'AB-1', name: 'Cable', rate: '12.50', vat_rate: '15', created_at: new Date().toISOString() });
  await assert.rejects(db.insert('items', { part_no: 'ab-1', name: 'dup', created_at: new Date().toISOString() }), /duplicate/);
  await assert.rejects(db.insert('items', { part_no: 'X', name: 'x', kind: 'gadget', created_at: new Date().toISOString() }), /allowed choices/);
  await assert.rejects(db.insert('items', { part_no: 'Y', name: 'y', rate: 'abc', created_at: new Date().toISOString() }), /number/);
  const item = await db.get('items', itemId);
  assert.strictEqual(item.rate, '12.5');
  assert.strictEqual(item.active, '1');

  const docId = await db.tx(async (t) => {
    const id = await t.insert('docs', { doc_type: 'QT', number: 'QT/26/0001', doc_date: '2026-12-12',
      customer_id: custId, extra_json: { a: 1 }, created_at: new Date().toISOString() });
    await t.insert('doc_lines', { doc_id: id, seq: 1, item_id: itemId, name: 'Cable', qty: '2', rate: '12.5', vat_rate: '15' });
    return id;
  });
  const doc = await db.get('docs', docId);
  assert.strictEqual(doc.doc_date, '2026-12-12');
  assert.deepStrictEqual(JSON.parse(doc.extra_json), { a: 1 });
  assert.strictEqual(doc.status, 'draft');
  await assert.rejects(db.insert('docs', { doc_type: 'XX', number: '1', doc_date: '2026-01-01', created_at: new Date().toISOString() }), /allowed/);
  await assert.rejects(db.insert('docs', { doc_type: 'QT', number: '2', doc_date: 'not a date', created_at: new Date().toISOString() }), /date/);

  // a failed transaction leaves nothing behind
  await assert.rejects(db.tx(async (t) => {
    await t.insert('glossary', { en: 'cable', ar: 'كابل', created_at: new Date().toISOString() });
    throw new Error('boom');
  }), /boom/);
  assert.strictEqual(await db.count('glossary'), 0);

  // foreign keys: customer with documents cannot be deleted; deleting a doc removes its lines
  await assert.rejects(db.del('customers', custId), /still used/);
  await db.del('items', itemId);                                   // line keeps its text, item_id cleared
  assert.strictEqual((await db.list('doc_lines', { doc_id: docId }))[0].item_id, '');
  await db.del('docs', docId);
  assert.strictEqual(await db.count('doc_lines'), 0);

  // atomic numbering
  const nums = await Promise.all([1, 2, 3, 4, 5].map(() => db.bump('QT-2026')));
  assert.deepStrictEqual(nums.sort(), [1, 2, 3, 4, 5]);

  // garbage ids are simply "not found"
  assert.strictEqual(await db.get('docs', 'not-a-uuid'), null);

  // a second company: its own database, settings copied from the first, identity not copied
  await db.upsert('settings', { id: 'series_QT', value: 'Q-{YYYY}-{0000}' });
  await db.upsert('settings', { id: 'vat_no', value: '300000000000003' });
  await db.insert('glossary', { en: 'switch', ar: 'محول', created_at: new Date().toISOString() });
  const co2 = await P.createCompany({ name: 'Acme Trading', template: { company_id: company.id, settings: true, glossary: true } }, user);
  const db2 = await P.companyDb(co2);
  const s2 = Object.fromEntries((await db2.list('settings')).map(r => [r.id, r.value]));
  assert.strictEqual(s2.company_en, 'Acme Trading');
  assert.strictEqual(s2.series_QT, 'Q-{YYYY}-{0000}');
  assert.strictEqual(s2.vat_no, '');
  assert.strictEqual(await db2.count('glossary'), 1);
  assert.strictEqual(await db2.count('customers'), 0);        // physically separate
  await assert.rejects(P.createCompany({ name: 'Acme Trading' }, user), /already exists/);

  // users and roles
  const u2 = await P.createUser({ email: 'sales@acme.test', name: 'Sam', password: 'password-22' }, user);
  await P.setMembership(u2.id, co2.id, 'sales', user);
  assert.deepStrictEqual((await P.companiesFor(u2)).map(c => c.name), ['Acme Trading']);
  assert.strictEqual(await P.access(u2, company), null);
  assert.deepStrictEqual((await P.access(u2, co2)).perms, ['read', 'write']);
  await P.updateCompany(co2.id, { status: 'suspended' }, user);
  assert.strictEqual(await P.access(u2, await P.getCompany(co2.id)), null);
  await assert.rejects(P.updateUser(user.id, { is_platform_admin: false }, user), /own access/);

  // password change signs out other sessions
  const L2 = await P.login('sales@acme.test', 'password-22');
  await P.setPassword(u2.id, 'new-password-9', { actor: user });
  assert.strictEqual(await P.session(L2.token), null);

  console.log('all store checks passed (' + store.kind + ')');
  if (store.kind === 'sqlite') console.log('data dir:', dir);
})().catch((e) => { console.error(e); process.exit(1); });
