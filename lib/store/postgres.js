'use strict';
/* PostgreSQL connection. One server, one pool, one schema per database:
     sop_platform        the control database (companies, users, sessions)
     sop_co_<company>    one per company, fully separate tables
   Works with any PostgreSQL 13+ server, including Supabase (use its
   connection string as DATABASE_URL). Needs the "pg" package: npm install. */

const ident = (s) => '"' + String(s).replace(/"/g, '""') + '"';

/* `?` placeholders -> $1, $2 … (the app never writes a literal ? in SQL) */
const numbered = (sql) => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };

/* Return dates and timestamps as plain strings, as the SQLite side does. */
const PARSERS = {
  1082: (v) => v,                                    // date        -> 'YYYY-MM-DD'
  1114: (v) => new Date(v + 'Z').toISOString(),      // timestamp
  1184: (v) => new Date(v).toISOString(),            // timestamptz -> ISO
  114: (v) => v,                                     // json  (raw text)
  3802: (v) => v,                                    // jsonb (raw text)
};

function makePool(url) {
  let pg;
  try { pg = require('pg'); }
  catch (e) {
    throw new Error('DATABASE_URL is set but the "pg" package is missing. Run "npm install" in the app folder.');
  }
  for (const [oid, fn] of Object.entries(PARSERS)) pg.types.setTypeParser(Number(oid), fn);
  const sslMode = (process.env.PGSSL || '').toLowerCase();
  let ssl;
  if (sslMode === 'no-verify') ssl = { rejectUnauthorized: false };
  else if (sslMode === 'require' || sslMode === 'true') ssl = true;
  const pool = new pg.Pool({
    connectionString: url,
    ssl,
    max: Number(process.env.PG_POOL_MAX) || 8,
    idleTimeoutMillis: 20000,
    connectionTimeoutMillis: 15000,
    keepAlive: true,
  });
  /* A hosted database (Supabase's pooler) may drop an idle connection at any
     time. Without this listener Node treats that as a fatal error and the whole
     server stops; with it the pool just discards the connection and opens a
     new one on the next query. */
  pool.on('error', (e) => console.error(new Date().toISOString() + '  database connection dropped (will reconnect): ' + e.message));
  return pool;
}

/* pool: anything with query(text, params) -> {rows} and connect() -> client */
function schemaConn(pool, schema) {
  const table = (n) => ident(schema) + '.' + ident(n);
  const clientConn = (client) => ({
    dialect: 'postgres', schema, table,
    async query(sql, params = []) { return (await client.query(numbered(sql), params)).rows; },
    async tx(fn) { return fn(clientConn(client)); },
  });
  return {
    dialect: 'postgres',
    schema,
    table,
    async query(sql, params = []) { return (await pool.query(numbered(sql), params)).rows; },
    async exec(sql) { await pool.query(sql); },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(clientConn(client));
        await client.query('COMMIT');
        return out;
      } catch (e) {
        try { await client.query('ROLLBACK'); } catch (e2) {}
        throw e;
      } finally { client.release(); }
    },
    async columns(t) {
      const r = await pool.query(
        'SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2',
        [schema, t]);
      return r.rows.map(x => x.column_name);
    },
    async ensureSchema() { await pool.query('CREATE SCHEMA IF NOT EXISTS ' + ident(schema)); },
    async schemaExists() {
      const r = await pool.query('SELECT 1 FROM information_schema.schemata WHERE schema_name = $1', [schema]);
      return r.rows.length > 0;
    },
  };
}

module.exports = { makePool, schemaConn, PARSERS, ident };
