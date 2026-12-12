'use strict';
/* A pg-Pool look-alike over PGlite (PostgreSQL compiled to WebAssembly), so the
   tests exercise real PostgreSQL without a server. Test use only. */
module.exports = async function pglitePool() {
  const { PGlite } = await import('@electric-sql/pglite');
  const { PARSERS } = require('../lib/store/postgres');
  const db = new PGlite({ parsers: PARSERS });
  // one real connection: hand it out to one "client" at a time, and keep
  // plain queries out of the way of an open transaction
  let chain = Promise.resolve();
  const exclusive = (fn) => { const run = chain.then(fn, fn); chain = run.then(() => {}, () => {}); return run; };
  const q = (t, p) => db.query(t, p || []).then(r => ({ rows: r.rows }));
  return {
    query: (t, p) => exclusive(() => q(t, p)),
    connect() {
      return new Promise((resolveClient) => {
        exclusive(() => new Promise((release) => resolveClient({ query: q, release })));
      });
    },
  };
};
