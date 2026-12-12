'use strict';
/* tools/copy-to-postgres.js: a SQLite install (two companies, users, rows with
   self-references) copies into PostgreSQL (PGlite) row for row, users can sign in
   with the same password, and a second run needs --replace. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openStorage } = require('../lib/store');
const { createPlatform } = require('../lib/platform');
const { copyAll } = require('../tools/copy-to-postgres');
const { COMPANY } = require('../lib/store/schema');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sop-copy-'));
  try {
    const src = openStorage({ databaseUrl: '', dataDir: dir });
    const P = createPlatform(src);
    await P.init();
    const pw = 'Copy-test-' + Math.random().toString(36).slice(2) + 'A1';
    await P.setup({ name: 'Test Admin', email: 'admin@copy.test', password: pw, companyName: 'Alpha Test Co' });
    const admin = await P.findUserByEmail('admin@copy.test');
    const beta = await P.createCompany({ name: 'Beta Test Co', slug: 'beta-test' }, admin);
    await P.setMembership(admin.id, beta.id, 'owner', admin);

    const now = new Date().toISOString();
    const alpha = (await P.listCompanies()).find(c => c.slug !== 'beta-test');
    const a = await P.companyDb(alpha);
    const cust = await a.insert('customers', { name: 'Northwind Facility Services', created_at: now, updated_at: now });
    await a.insert('customers', { name: 'Gulf Electric', created_at: now, updated_at: now });
    const b = await P.companyDb(beta);
    await b.insert('customers', { name: 'Al Noor Trading', created_at: now, updated_at: now });

    const counts = async (db) => { const o = {}; for (const t of Object.keys(COMPANY)) o[t] = await db.count(t); return o; };
    const before = { alpha: await counts(a), beta: await counts(b) };

    const pool = await require('./pglite-pool')();
    const dst = openStorage({ pool });
    const r = await copyAll(src, dst);
    assert.strictEqual(r.companies.length, 2, 'both companies copied');

    const Q = createPlatform(dst);
    await Q.init();
    const cos = await Q.listCompanies();
    assert.deepStrictEqual(cos.map(c => c.slug).sort(), [alpha.slug, 'beta-test'].sort(), 'same companies');
    for (const c of cos) assert.ok(/^sop_co_/.test(c.db_ref), 'db_ref points at a PostgreSQL schema');
    const qa = await Q.companyDb(cos.find(c => c.slug === alpha.slug));
    const qb = await Q.companyDb(cos.find(c => c.slug === 'beta-test'));
    assert.deepStrictEqual(await counts(qa), before.alpha, 'alpha: same row counts');
    assert.deepStrictEqual(await counts(qb), before.beta, 'beta: same row counts');
    assert.strictEqual((await qa.get('customers', cust)).name, 'Northwind Facility Services', 'ids kept');

    const login = await Q.login('admin@copy.test', pw, {});
    assert.ok(login && login.token, 'same password signs in on PostgreSQL');
    assert.strictEqual((await Q.companiesFor(login.user || admin)).length, 2, 'memberships kept');

    await assert.rejects(copyAll(src, dst), /--replace/, 'a second copy needs --replace');
    await b.insert('customers', { name: 'Late Addition', created_at: now, updated_at: now });
    await copyAll(src, dst, { replace: true });
    const qb2 = await Q.companyDb((await Q.listCompanies()).find(c => c.slug === 'beta-test'));
    assert.strictEqual(await qb2.count('customers'), before.beta.customers + 1, '--replace brings the newer rows');
    assert.strictEqual(await dst.control.count('users'), 1, 'no duplicate users after --replace');

    console.log('copy-test: all checks passed');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
