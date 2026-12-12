'use strict';
/* SQLite connection (node:sqlite, built into Node 22.5+). One file per database.
   node:sqlite is synchronous, so a transaction is guarded by a small async lock:
   while one runs, other callers wait instead of slipping statements into it. */
const fs = require('fs');

function openSqlite(file) {
  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); }
  catch (e) {
    throw new Error('This Node.js has no built-in SQLite. Install Node.js 22 LTS or newer, ' +
      'or set DATABASE_URL to use PostgreSQL.');
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');

  const returnsRows = (sql) => /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
  const run = (sql, params = []) => {
    const st = db.prepare(sql);
    if (returnsRows(sql)) return st.all(...params);
    st.run(...params);
    return [];
  };

  let current = null;                       // the running transaction, if any
  const waitTurn = async () => { while (current) await current; };

  const inner = {
    dialect: 'sqlite',
    table: (n) => '"' + n + '"',
    async query(sql, params) { return run(sql, params); },
    async tx(fn) { return fn(inner); },     // already inside one
  };

  return {
    dialect: 'sqlite',
    file,
    table: (n) => '"' + n + '"',
    async query(sql, params) { await waitTurn(); return run(sql, params); },
    async exec(sql) { await waitTurn(); db.exec(sql); },
    async tx(fn) {
      await waitTurn();
      let release;
      current = new Promise(r => { release = r; });
      try {
        db.exec('BEGIN IMMEDIATE');
        const out = await fn(inner);
        db.exec('COMMIT');
        return out;
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch (e2) {}
        throw e;
      } finally {
        current = null;
        release();
      }
    },
    async columns(table) {
      await waitTurn();
      return run('PRAGMA table_info("' + table + '")').map(r => r.name);
    },
    /* a clean single-file copy of a live database */
    async snapshot(dest) {
      await waitTurn();
      try { fs.rmSync(dest, { force: true }); } catch (e) {}
      db.exec("VACUUM INTO '" + dest.replace(/'/g, "''") + "'");
      return 'file';
    },
    close() { try { db.close(); } catch (e) {} },
  };
}

module.exports = { openSqlite };
