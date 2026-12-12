'use strict';
/* A database made by an older SOP has shorter choice lists (CHECK constraints) than the current
   version: the upgrade must widen them and keep every row, on SQLite and on PostgreSQL. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { migrate, makeRepo } = require('../lib/store/repo');

const PG = process.argv[2] === 'pglite';
const c = (name, type, opt = {}) => ({ name, type, ...opt });
const v1 = {
  parents: { cols: [c('id', 'uuid', { pk: true }), c('name', 'text', { notNull: true })] },
  events: {
    cols: [c('id', 'uuid', { pk: true }), c('parent_id', 'uuid', { ref: ['parents', 'CASCADE'] }),
      c('category', 'text', { notNull: true, default: 'face', check: ['face', 'motion'] }), c('note', 'text'), c('created_at', 'ts')],
    indexes: [{ name: 'events_cat', on: '"category"' }],
  },
};
const v2 = JSON.parse(JSON.stringify(v1));
v2.events.cols.find(x => x.name === 'category').check = ['face', 'motion', 'call', "o'clock"];
v2.events.cols.push(c('severity', 'text', { default: 'info', check: ['info', 'warning'] }));

(async () => {
  let conn, done = () => {};
  if (PG) {
    const pool = await require('./pglite-pool')();
    const { schemaConn } = require('../lib/store/postgres');
    conn = schemaConn(pool, 'co_migrate');
    await conn.ensureSchema();
  } else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sop-mig-'));
    conn = require('../lib/store/sqlite').openSqlite(path.join(dir, 'old.db'));
    done = () => { conn.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  }
  await migrate(conn, v1);
  let db = makeRepo(conn, v1);
  const pid = await db.insert('parents', { name: 'P' });
  await db.insert('events', { parent_id: pid, category: 'motion', note: 'kept', created_at: new Date().toISOString() });
  await assert.rejects(db.insert('events', { parent_id: pid, category: 'call' }), 'old version refuses the new choice');

  await migrate(conn, v2);                 // the upgrade
  await migrate(conn, v2);                 // and again: nothing left to do
  db = makeRepo(conn, v2);
  const rows = await db.list('events');
  assert.strictEqual(rows.length, 1, 'row kept');
  assert.strictEqual(rows[0].note, 'kept');
  assert.strictEqual(rows[0].parent_id, pid, 'link to the parent kept');
  await db.insert('events', { parent_id: pid, category: 'call' });
  await db.insert('events', { parent_id: pid, category: "o'clock" });
  await assert.rejects(db.insert('events', { parent_id: pid, category: 'nonsense' }), 'still a checked list');
  await assert.rejects(db.insert('events', { parent_id: pid, category: 'face', severity: 'loud' }), 'new column checked too');
  /* the foreign key still works after the table was rebuilt */
  await db.del('parents', pid);
  assert.strictEqual((await db.list('events')).length, 0, 'cascade delete still in force');
  if (!PG) {
    const ix = await conn.query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'events'");
    assert.ok(ix.some(x => x.name === 'events_cat'), 'index recreated');
    const fk = await conn.query('PRAGMA foreign_keys');
    assert.strictEqual(Number(Object.values(fk[0])[0]), 1, 'foreign keys back on');
  }
  done();
  console.log('migration (wider choice lists) checks passed (' + (PG ? 'postgres' : 'sqlite') + ')');
})().catch((e) => { console.error(e); process.exit(1); });
