'use strict';
/* Copies everything in this PC's SQLite databases (data\platform.db and
   data\companies\*.db) into the PostgreSQL database named by DATABASE_URL, such as
   the Supabase database the hosted copy uses.

     1. Stop SOP on this PC, so nothing changes while it copies.
     2. Put DATABASE_URL (and PGSSL=no-verify for Supabase) in sop\.env.
     3. node tools\copy-to-postgres.js            (an empty database)
        node tools\copy-to-postgres.js --replace  (a database that already has SOP data,
                                                    such as the hosted copy's first admin)

   Users keep their passwords; sign-in sessions are not copied, so everyone signs in
   again. Each company moves as one transaction, and the row counts are checked
   afterwards. The local files are only read, never changed. */
const path = require('path');
const { openStorage } = require('../lib/store');
const { COMPANY, PLATFORM } = require('../lib/store/schema');
const { importCompany, fingerprint, FORMAT } = require('../lib/dataio');

/* rows come out of SOP with NULL as ''; put NULL back wherever the column allows it */
function nullify(def, row) {
  for (const c of def.cols) if (row[c.name] === '' && !c.notNull && !c.pk) row[c.name] = null;
  return row;
}

const PLATFORM_ORDER = ['meta', 'users', 'companies', 'memberships', 'platform_audit'];   // sessions are not copied

async function copyAll(src, dst, { replace = false, log = () => {} } = {}) {
  if (src.kind !== 'sqlite') throw new Error('The source must be this PC\'s SQLite data folder.');
  if (dst.kind !== 'postgres') throw new Error('The target must be PostgreSQL (set DATABASE_URL).');
  await src.init();
  await dst.init();

  const srcCos = await src.control.list('companies');
  if (!srcCos.length) throw new Error('There are no companies in the local data folder to copy.');

  /* the target must be empty, or replace was asked for */
  const dstCos = await dst.control.list('companies');
  const dstUsers = await dst.control.count('users');
  if ((dstCos.length || dstUsers) && !replace) {
    throw new Error('The target already has SOP data (' + dstUsers + ' user(s); companies: ' +
      (dstCos.map(c => c.name).join(', ') || 'none') + '). Run again with --replace to overwrite it with this PC\'s data.');
  }
  if (replace) {
    for (const co of dstCos) { await dst.drop(co.db_ref); log('  removed the target\'s ' + co.name + ' (' + dst.describe(co.db_ref) + ')'); }
    await dst.control.tx(async (t) => {
      for (const name of ['sessions', ...[...PLATFORM_ORDER].reverse()]) await t.query('DELETE FROM ' + t.table(name), []);
    });
  }

  /* each company's own database, one transaction each */
  const result = { companies: [], platform: {} };
  for (const co of srcCos) {
    const from = await src.company(co.db_ref);
    const ref = dst.dbRefFor(co.slug);
    const to = await dst.company(ref);
    const file = { format: FORMAT, version: 1, schema: fingerprint(), tables: {} };
    let rows = 0;
    for (const [name, def] of Object.entries(COMPANY)) {
      const cols = def.cols.map(c => c.name);
      const list = await from.list(name);
      file.tables[name] = { columns: cols, rows: list.map(r => cols.map(c => (r[c] === undefined ? '' : r[c]))) };
      rows += list.length;
    }
    await importCompany(null, co, to, file, {});
    /* check: every table has the same number of rows */
    for (const name of Object.keys(COMPANY)) {
      const a = file.tables[name].rows.length, b = await to.count(name);
      if (a !== b) throw new Error(co.name + ': ' + name + ' has ' + a + ' row(s) here but ' + b + ' after copying.');
    }
    result.companies.push({ slug: co.slug, name: co.name, rows, target: dst.describe(ref) });
    log('  ' + co.name + ': ' + rows + ' row(s) -> ' + dst.describe(ref));
  }

  /* users, companies, memberships: ids and password hashes kept */
  await dst.control.tx(async (t) => {
    for (const name of PLATFORM_ORDER) {
      const def = PLATFORM[name];
      let n = 0;
      for (const r of await src.control.list(name)) {
        const row = nullify(def, { ...r });
        if (name === 'companies') row.db_ref = dst.dbRefFor(row.slug);
        await t.insert(name, row);
        n++;
      }
      result.platform[name] = n;
    }
  });
  for (const name of PLATFORM_ORDER) {
    const b = await dst.control.count(name);
    if (b !== result.platform[name]) throw new Error(name + ': ' + result.platform[name] + ' row(s) here but ' + b + ' after copying.');
  }
  log('  users ' + result.platform.users + ', companies ' + result.platform.companies + ', memberships ' + result.platform.memberships);
  return result;
}

module.exports = { copyAll };

/* ---------------- command line ---------------- */
if (require.main === module) {
  require('../lib/envfile').loadEnvFile();
  const args = process.argv.slice(2);
  const replace = args.includes('--replace');
  const di = args.indexOf('--data');
  const dataDir = di >= 0 ? path.resolve(args[di + 1]) : (process.env.SOP_DATA_DIR || path.join(__dirname, '..', 'data'));
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url) {
    console.error('DATABASE_URL is not set. Put it in sop\\.env (see DEPLOY.md), then run this again.');
    process.exit(1);
  }
  (async () => {
    const src = openStorage({ databaseUrl: '', dataDir });
    const dst = openStorage({ databaseUrl: url });
    console.log('Copying ' + dataDir + '\n     to ' + dst.label + (replace ? '  (replacing what is there)' : ''));
    try {
      const r = await copyAll(src, dst, { replace, log: (m) => console.log(m) });
      console.log('Done: ' + r.companies.length + ' company database(s) and ' + r.platform.users + ' user(s) copied and checked.');
      process.exit(0);
    } catch (e) {
      console.error('Stopped: ' + (e && e.message || e));
      process.exit(1);
    }
  })();
}
