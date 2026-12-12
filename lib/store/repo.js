'use strict';
/* Repository: plain table operations over either dialect.

   Values go in typed (numbers, dates, booleans, JSON — validated here, then
   enforced again by the column types and constraints) and come back out as
   strings, which is what the web front end and the print templates expect. */
const crypto = require('crypto');
const { ddl, addColumnSql } = require('./schema');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uid = () => crypto.randomUUID();

class DbError extends Error {
  constructor(msg, status, kind) { super(msg); this.status = status || 400; this.kind = kind || 'invalid'; }
}

/* turn driver errors into something a person can act on */
function friendly(e, table) {
  if (e instanceof DbError) return e;
  const msg = String(e && e.message || e);
  const code = e && e.code;
  if (code === '23505' || /UNIQUE constraint failed/i.test(msg)) {
    return new DbError('That would create a duplicate in ' + table + ' (' + uniqueHint(msg) + ').', 409, 'unique');
  }
  if (code === '23503' || /FOREIGN KEY constraint failed/i.test(msg)) {
    return new DbError('This record is still used elsewhere, or points to a record that does not exist.', 409, 'fk');
  }
  if (code === '23514' || /CHECK constraint failed/i.test(msg)) {
    return new DbError('A value is not one of the allowed choices (' + table + ').', 400, 'check');
  }
  if (code === '23502' || /NOT NULL constraint failed/i.test(msg)) {
    return new DbError('A required field is empty (' + table + ').', 400, 'notnull');
  }
  if (code === '22P02' || code === '22007' || code === '22008' || code === '22003') {
    return new DbError('A value has the wrong format: ' + msg, 400, 'format');
  }
  return e;
}
const uniqueHint = (msg) => {
  const m = /UNIQUE constraint failed: (.+)$/i.exec(msg) || /Key \((.+?)\)=/.exec(msg);
  return m ? m[1].replace(/"/g, '') : 'unique value';
};

function toDb(dialect, col, v) {
  if (v === undefined) return undefined;
  const sqlite = dialect === 'sqlite';
  const empty = v === null || v === '';
  const bad = (what) => { throw new DbError(col.name + ': ' + what, 400, 'format'); };
  switch (col.type) {
    case 'text': return v === null ? null : String(v);
    case 'uuid': {
      if (empty) return null;
      const s = String(v);
      if (!UUID.test(s)) bad('not a valid id');
      return s.toLowerCase();
    }
    case 'int': {
      if (empty) return col.default !== undefined ? col.default : null;
      const n = parseInt(v, 10);
      if (!Number.isFinite(n)) bad('must be a whole number');
      return n;
    }
    case 'money': case 'qty': case 'pct': {
      if (empty) return col.default !== undefined ? col.default : null;
      const n = Number(String(v).replace(/,/g, '').trim());
      if (!Number.isFinite(n)) bad('must be a number');
      return sqlite ? n : String(n);
    }
    case 'date': {
      if (empty) return null;
      const s = String(v).trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s))) bad('must be a date (YYYY-MM-DD)');
      return s;
    }
    case 'ts': {
      if (empty) return null;
      const d = new Date(v);
      if (isNaN(d)) bad('must be a date and time');
      return d.toISOString();
    }
    case 'bool': {
      let b;
      if (empty) b = !!col.default;
      else b = v === true || v === 1 || /^(1|true|yes|on|t)$/i.test(String(v));
      return sqlite ? (b ? 1 : 0) : b;
    }
    case 'json': {
      if (empty) return '{}';
      if (typeof v === 'string') {
        try { JSON.parse(v); } catch (e) { bad('is not valid JSON'); }
        return v;
      }
      return JSON.stringify(v);
    }
    default: return String(v);
  }
}

const pad = (n) => String(n).padStart(2, '0');
function fromDb(col, v) {
  if (v === null || v === undefined) return '';
  if (!col) return typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : String(v);
  switch (col.type) {
    case 'bool': return (v === true || v === 1 || v === '1' || v === 't' || v === 'true') ? '1' : '0';
    case 'int': case 'money': case 'qty': case 'pct': {
      const n = Number(v);
      return Number.isFinite(n) ? String(n) : String(v);
    }
    case 'json': return typeof v === 'object' ? JSON.stringify(v) : String(v);
    case 'ts': return v instanceof Date ? v.toISOString() : String(v);
    case 'date': return v instanceof Date
      ? v.getFullYear() + '-' + pad(v.getMonth() + 1) + '-' + pad(v.getDate())
      : String(v).slice(0, 10);
    default: return String(v);
  }
}

function makeRepo(conn, defs) {
  const dialect = conn.dialect;
  const colMap = {};
  for (const [t, d] of Object.entries(defs)) colMap[t] = Object.fromEntries(d.cols.map(c => [c.name, c]));

  const T = (t) => {
    if (!defs[t]) throw new Error('Unknown table: ' + t);
    return conn.table(t);
  };
  const q = (n) => '"' + n + '"';
  const pkCol = (t) => defs[t].cols.find(c => c.pk);
  const out = (t, row) => {
    const o = {};
    for (const k of Object.keys(row)) o[k] = fromDb(colMap[t][k], row[k]);
    return o;
  };
  /* typed values for the known columns present in `row` */
  const values = (t, row) => {
    const cols = [], vals = [];
    for (const c of defs[t].cols) {
      const v = toDb(dialect, c, row[c.name]);
      if (v === undefined) continue;
      cols.push(c.name); vals.push(v);
    }
    return { cols, vals };
  };
  const whereSql = (t, where) => {
    const keys = Object.keys(where || {});
    if (!keys.length) return { sql: '', params: [] };
    const parts = [], params = [];
    for (const k of keys) {
      const col = colMap[t][k];
      if (!col) throw new Error('Unknown column ' + t + '.' + k);
      const v = toDb(dialect, col, where[k]);
      if (v === null || v === undefined) parts.push(q(k) + ' IS NULL');
      else { parts.push(q(k) + ' = ?'); params.push(v); }
    }
    return { sql: ' WHERE ' + parts.join(' AND '), params };
  };
  const validId = (t, id) => {
    const p = pkCol(t);
    if (id === undefined || id === null || id === '') return false;
    return p.type !== 'uuid' || UUID.test(String(id));
  };
  const run = async (t, sql, params) => {
    try { return await conn.query(sql, params); }
    catch (e) { throw friendly(e, t); }
  };

  const repo = {
    dialect,
    defs,
    uid,

    async list(t, where, order) {
      const w = whereSql(t, where);
      const ord = order ? ' ORDER BY ' + order : '';
      return (await run(t, 'SELECT * FROM ' + T(t) + w.sql + ord, w.params)).map(r => out(t, r));
    },
    async get(t, id) {
      if (!validId(t, id)) return null;
      const p = pkCol(t).name;
      const rows = await run(t, 'SELECT * FROM ' + T(t) + ' WHERE ' + q(p) + ' = ?', [toDb(dialect, pkCol(t), id)]);
      return rows[0] ? out(t, rows[0]) : null;
    },
    async find(t, where) { return (await repo.list(t, where))[0] || null; },
    async count(t, where) {
      const w = whereSql(t, where);
      const rows = await run(t, 'SELECT COUNT(*) AS n FROM ' + T(t) + w.sql, w.params);
      return Number(rows[0].n) || 0;
    },
    async insert(t, row) {
      const p = pkCol(t);
      const full = { ...row };
      if ((full[p.name] === undefined || full[p.name] === '') && p.type === 'uuid') full[p.name] = uid();
      const { cols, vals } = values(t, full);
      await run(t, 'INSERT INTO ' + T(t) + ' (' + cols.map(q).join(', ') + ') VALUES (' +
        cols.map(() => '?').join(', ') + ')', vals);
      return full[p.name];
    },
    /* insert, or replace the given columns of the existing row (created_at is kept) */
    async upsert(t, row) {
      const p = pkCol(t);
      const full = { ...row };
      if ((full[p.name] === undefined || full[p.name] === '') && p.type === 'uuid') full[p.name] = uid();
      const { cols, vals } = values(t, full);
      const upd = cols.filter(c => c !== p.name && c !== 'created_at');
      const sql = 'INSERT INTO ' + T(t) + ' (' + cols.map(q).join(', ') + ') VALUES (' +
        cols.map(() => '?').join(', ') + ') ON CONFLICT (' + q(p.name) + ') DO ' +
        (upd.length ? 'UPDATE SET ' + upd.map(c => q(c) + ' = excluded.' + q(c)).join(', ') : 'NOTHING');
      await run(t, sql, vals);
      return full[p.name];
    },
    async update(t, id, patch) {
      if (!validId(t, id)) return 0;
      const p = pkCol(t);
      const { cols, vals } = values(t, { ...patch, [p.name]: undefined });
      if (!cols.length) return 0;
      await run(t, 'UPDATE ' + T(t) + ' SET ' + cols.map(c => q(c) + ' = ?').join(', ') +
        ' WHERE ' + q(p.name) + ' = ?', [...vals, toDb(dialect, p, id)]);
      return 1;
    },
    async del(t, id) {
      if (!validId(t, id)) return;
      const p = pkCol(t);
      await run(t, 'DELETE FROM ' + T(t) + ' WHERE ' + q(p.name) + ' = ?', [toDb(dialect, p, id)]);
    },
    async delWhere(t, where) {
      const w = whereSql(t, where);
      if (!w.sql) throw new Error('delWhere needs a condition');
      await run(t, 'DELETE FROM ' + T(t) + w.sql, w.params);
    },
    /* atomic counter: returns the next value of `key` */
    async bump(key) {
      const rows = await run('counters', 'INSERT INTO ' + T('counters') + ' AS c ("id", "seq") VALUES (?, 1) ' +
        'ON CONFLICT ("id") DO UPDATE SET "seq" = c."seq" + 1 RETURNING "seq"', [String(key)]);
      return Number(rows[0].seq);
    },
    async tx(fn) {
      try { return await conn.tx((c2) => fn(makeRepo(c2, defs))); }
      catch (e) { throw friendly(e, 'transaction'); }
    },
    async query(sql, params) { return conn.query(sql, params); },
    table: T,
  };
  return repo;
}

/* create every table and index; add columns that a newer version introduced */
async function migrate(conn, defs) {
  /* tables first, then columns a newer version added, then indexes (an index may use a new column) */
  const stmts = ddl(conn.dialect, defs, conn.table);
  for (const stmt of stmts.filter(s => s.startsWith('CREATE TABLE'))) await conn.exec(stmt);
  for (const [t, d] of Object.entries(defs)) {
    const have = new Set(await conn.columns(t));
    for (const col of d.cols) {
      if (!have.has(col.name)) await conn.exec(addColumnSql(conn.dialect, t, col, conn.table));
    }
  }
  await widenChecks(conn, defs);
  for (const stmt of stmts.filter(s => !s.startsWith('CREATE TABLE'))) await conn.exec(stmt);
}

/* a newer version may allow more choices in a column (a new event type, a new action):
   widen the column's CHECK list on databases created by an older version */
async function widenChecks(conn, defs) {
  const listIn = (s) => (String(s).match(/'((?:[^']|'')*)'/g) || []).map(x => x.slice(1, -1).replace(/''/g, "'"));
  if (conn.dialect === 'sqlite') {
    for (const [t, d] of Object.entries(defs)) {
      const checked = d.cols.filter(c => c.check);
      if (!checked.length) continue;
      const row = (await conn.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", [t]))[0];
      if (!row || !row.sql) continue;
      const stale = checked.some(c => {
        const m = new RegExp('CHECK \\("' + c.name + '" IN \\(([^)]*)\\)\\)').exec(row.sql);
        if (!m) return false;
        const have = new Set(listIn(m[1]));
        return c.check.some(v => !have.has(String(v)));
      });
      if (!stale) continue;
      /* SQLite cannot alter a CHECK: copy the table into the new definition (the documented 12-step way) */
      const cols = (await conn.columns(t)).filter(n => d.cols.some(c => c.name === n)).map(n => '"' + n + '"').join(', ');
      const tmp = t + '__new';
      const { createTableSql } = require('./schema');
      await conn.exec('PRAGMA foreign_keys = OFF');
      try {
        await conn.tx(async (c2) => {
          await c2.query('DROP TABLE IF EXISTS "' + tmp + '"');
          /* NOT NULL only where the old table could not hold an empty value anyway (the primary key) */
          const relaxed = { ...d, cols: d.cols.map(c => ({ ...c, notNull: false })) };
          await c2.query(createTableSql('sqlite', tmp, relaxed, conn.table).replace(/^CREATE TABLE IF NOT EXISTS/, 'CREATE TABLE'));
          await c2.query('INSERT INTO "' + tmp + '" (' + cols + ') SELECT ' + cols + ' FROM "' + t + '"');
          await c2.query('DROP TABLE "' + t + '"');
          await c2.query('ALTER TABLE "' + tmp + '" RENAME TO "' + t + '"');
        });
      } finally { await conn.exec('PRAGMA foreign_keys = ON'); }
    }
    return;
  }
  if (conn.dialect !== 'postgres') return;
  for (const [t, d] of Object.entries(defs)) {
    const checked = d.cols.filter(c => c.check);
    if (!checked.length) continue;
    const cons = await conn.query(
      'SELECT con.conname AS name, pg_get_constraintdef(con.oid) AS def FROM pg_constraint con ' +
      'JOIN pg_class rel ON rel.oid = con.conrelid JOIN pg_namespace n ON n.oid = rel.relnamespace ' +
      "WHERE con.contype = 'c' AND n.nspname = ? AND rel.relname = ?", [conn.schema || 'public', t]);
    for (const c of checked) {
      const re = new RegExp('\\(\\(?"?' + c.name + '"?\\)?(::text)? = ANY|"?' + c.name + '"? IN');
      const con = cons.find(x => re.test(x.def));
      if (!con) continue;
      const have = new Set(listIn(con.def));
      if (c.check.every(v => have.has(String(v)))) continue;
      const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
      await conn.exec('ALTER TABLE ' + conn.table(t) + ' DROP CONSTRAINT "' + con.name + '"');
      await conn.exec('ALTER TABLE ' + conn.table(t) + ' ADD CONSTRAINT "' + con.name + '" CHECK ("' + c.name + '" IN (' + c.check.map(lit).join(', ') + '))');
    }
  }
}

module.exports = { makeRepo, migrate, DbError, uid, UUID, toDb, fromDb };
