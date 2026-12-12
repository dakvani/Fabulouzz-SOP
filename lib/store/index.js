'use strict';
/* Storage: the control database plus one database per company.

   DATABASE_URL set   -> PostgreSQL. Control tables live in schema "sop_platform";
                         each company gets its own schema "sop_co_<slug>".
   DATABASE_URL unset -> SQLite files in the data folder:
                           data/platform.db                 control database
                           data/companies/<slug>.db         one file per company

   Either way a company's data is physically separate from every other company's,
   and every company database has exactly the same tables and settings. */
const fs = require('fs');
const path = require('path');
const { COMPANY, PLATFORM } = require('./schema');
const { makeRepo, migrate } = require('./repo');

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const PLATFORM_SCHEMA = 'sop_platform';

function openStorage(opts = {}) {
  const url = (opts.databaseUrl !== undefined ? opts.databaseUrl : process.env.DATABASE_URL || '').trim();
  if (url || opts.pool) return postgresStorage(url, opts.pool);
  return sqliteStorage(opts.dataDir);
}

/* ---------------- SQLite: one file per database ---------------- */
function sqliteStorage(dataDir) {
  const { openSqlite } = require('./sqlite');
  if (process.env.VERCEL) {
    throw new Error('Hosted deployments need DATABASE_URL (PostgreSQL) - there is no writable disk.');
  }
  const coDir = path.join(dataDir, 'companies');
  fs.mkdirSync(coDir, { recursive: true });
  const ctlConn = openSqlite(path.join(dataDir, 'platform.db'));
  const open = new Map();        // dbRef -> { conn, repo }

  const fileFor = (dbRef) => {
    if (!/^[a-z0-9-]+\.db$/.test(dbRef)) throw new Error('Bad database reference');
    return path.join(coDir, dbRef);
  };

  return {
    kind: 'sqlite',
    label: dataDir,
    control: makeRepo(ctlConn, PLATFORM),
    async init() { await migrate(ctlConn, PLATFORM); },
    dbRefFor(slug) { return slug + '.db'; },
    describe(dbRef) { return path.join('data', 'companies', dbRef); },
    async exists(dbRef) { return fs.existsSync(fileFor(dbRef)); },
    async provision(dbRef) {
      if (fs.existsSync(fileFor(dbRef))) throw new Error('A database file with that name already exists: ' + dbRef);
      return this.company(dbRef);
    },
    async company(dbRef) {
      let hit = open.get(dbRef);
      if (!hit) {
        const conn = openSqlite(fileFor(dbRef));
        await migrate(conn, COMPANY);
        hit = { conn, repo: makeRepo(conn, COMPANY) };
        open.set(dbRef, hit);
      }
      return hit.repo;
    },
    async drop(dbRef) {             // only used to undo a half-made company
      const hit = open.get(dbRef);
      if (hit) { hit.conn.close(); open.delete(dbRef); }
      for (const ext of ['', '-wal', '-shm']) { try { fs.rmSync(fileFor(dbRef) + ext, { force: true }); } catch (e) {} }
    },
    async snapshot(dbRef, dest) {
      await this.company(dbRef);
      return open.get(dbRef).conn.snapshot(dest + '.db').then(() => ({ file: dest + '.db', ext: '.db' }));
    },
  };
}

/* ---------------- PostgreSQL: one schema per database ---------------- */
function postgresStorage(url, injectedPool) {
  const { makePool, schemaConn, ident } = require('./postgres');
  const pool = injectedPool || makePool(url);
  const ctlConn = schemaConn(pool, PLATFORM_SCHEMA);
  const open = new Map();

  const schemaFor = (dbRef) => {
    if (!/^sop_co_[a-z0-9_]+$/.test(dbRef)) throw new Error('Bad database reference');
    return dbRef;
  };
  let host = 'PostgreSQL';
  try { const u = new URL(url); host = 'PostgreSQL ' + u.hostname + (u.pathname || ''); } catch (e) {}

  return {
    kind: 'postgres',
    label: host,
    pool,
    control: makeRepo(ctlConn, PLATFORM),
    async init() { await ctlConn.ensureSchema(); await migrate(ctlConn, PLATFORM); },
    dbRefFor(slug) { return 'sop_co_' + slug.replace(/-/g, '_'); },
    describe(dbRef) { return 'schema ' + dbRef; },
    async exists(dbRef) { return schemaConn(pool, schemaFor(dbRef)).schemaExists(); },
    async provision(dbRef) {
      const conn = schemaConn(pool, schemaFor(dbRef));
      if (await conn.schemaExists()) throw new Error('A database schema with that name already exists: ' + dbRef);
      return this.company(dbRef);
    },
    async company(dbRef) {
      let repo = open.get(dbRef);
      if (!repo) {
        const conn = schemaConn(pool, schemaFor(dbRef));
        await conn.ensureSchema();
        await migrate(conn, COMPANY);
        repo = makeRepo(conn, COMPANY);
        open.set(dbRef, repo);
      }
      return repo;
    },
    async drop(dbRef) {
      open.delete(dbRef);
      await pool.query('DROP SCHEMA IF EXISTS ' + ident(schemaFor(dbRef)) + ' CASCADE');
    },
    /* hosted databases export as JSON: every table, every row */
    async snapshot(dbRef, dest) {
      const repo = await this.company(dbRef);
      const data = { format: 'sop-company-export', version: 1, exported_at: new Date().toISOString(), tables: {} };
      for (const t of Object.keys(COMPANY)) data.tables[t] = await repo.list(t);
      fs.writeFileSync(dest + '.json', JSON.stringify(data, null, 1));
      return { file: dest + '.json', ext: '.json' };
    },
  };
}

module.exports = { openStorage, SLUG };
