'use strict';
/* Import & export of a whole company database, or one table at a time.

   The export is a JSON file holding every table of the company schema with its
   exact column list, plus the company's users and roles. Because SQLite and
   PostgreSQL companies share one schema, a file exported from either imports into
   either. Before anything is written, the file's tables and columns are compared
   with this server's schema; unknown tables or columns stop the import.

   Single tables move as CSV whose header must name the table's columns. */
const crypto = require('crypto');
const { COMPANY } = require('./store/schema');
const { DbError } = require('./store/repo');

const FORMAT = 'sop-company-export';
const SECRET_COLS = { cameras: ['password'], attendance_devices: ['password'], settings: [] };
const bad = (m, s) => { throw new DbError(m, s || 400); };

/* rows come out of SOP with NULL as ''; put NULL back wherever the column allows it */
function nullify(def, row) {
  for (const c of def.cols) if (row[c.name] === '' && !c.notNull && !c.pk) row[c.name] = null;
  return row;
}

function fingerprint() {
  const s = Object.entries(COMPANY).map(([t, d]) => t + '(' + d.cols.map(c => c.name + ':' + c.type).join(',') + ')').join(';');
  return crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
}

/* ---------------- whole company ---------------- */
async function exportCompany(P, company, db, opts = {}) {
  const tables = {};
  let rowsTotal = 0;
  for (const [name, def] of Object.entries(COMPANY)) {
    const cols = def.cols.map(c => c.name);
    const hide = (opts.secrets ? [] : (SECRET_COLS[name] || [])).concat(name === 'portal_secrets' && !opts.passwords ? ['password_hash'] : []);
    let rows = name === 'portal_sessions' ? [] : await db.list(name);   // sign-ins never leave the server
    if (name === 'settings' && !opts.secrets) rows = rows.map(r => r.id === 'mt_api_key' ? { ...r, value: '' } : r);
    tables[name] = { columns: cols, rows: rows.map(r => cols.map(c => hide.includes(c) ? '' : (r[c] === undefined ? '' : r[c]))) };
    rowsTotal += rows.length;
  }
  const members = await P.companyMembers(company.id);
  const users = [];
  for (const m of members) {
    const u = await P.store.control.get('users', m.id);
    if (!u) continue;
    users.push({ email: u.email, name: u.name, role: m.role, active: u.active === '1', must_change_password: u.must_change_password === '1',
      ...(opts.passwords ? { password_hash: u.password_hash } : {}) });
  }
  return {
    format: FORMAT, version: 1, schema: fingerprint(), app_version: opts.appVersion || '',
    exported_at: new Date().toISOString(), source: { company: company.name, slug: company.slug, storage: P.store.kind },
    includes: { secrets: !!opts.secrets, password_hashes: !!opts.passwords },
    rows: rowsTotal, tables, auth: { users },
  };
}

/* compare a file with this server's schema */
function compare(file) {
  if (!file || file.format !== FORMAT || !file.tables) bad('This is not an SOP company export file.');
  const report = [];
  let ok = true;
  for (const [name, t] of Object.entries(file.tables)) {
    const def = COMPANY[name];
    if (!def) { report.push({ table: name, rows: (t.rows || []).length, status: 'unknown table', extra: t.columns || [] }); ok = false; continue; }
    const want = def.cols.map(c => c.name);
    const have = Array.isArray(t.columns) ? t.columns : [];
    const extra = have.filter(c => !want.includes(c));
    const missing = want.filter(c => !have.includes(c));
    const needed = def.cols.filter(c => missing.includes(c.name) && c.notNull && c.default === undefined && !c.pk);
    const rowsOk = (t.rows || []).every(r => Array.isArray(r) && r.length === have.length);
    const status = extra.length ? 'unknown columns' : !rowsOk ? 'rows do not match the columns' : needed.length ? 'required columns missing' : missing.length ? 'older file: new columns get defaults' : 'match';
    if (extra.length || !rowsOk || needed.length) ok = false;
    report.push({ table: name, rows: (t.rows || []).length, status, missing, extra });
  }
  for (const name of Object.keys(COMPANY)) if (!file.tables[name]) report.push({ table: name, rows: 0, status: 'not in file (will be emptied)', missing: [], extra: [] });
  return { ok, same_schema: file.schema === fingerprint(), source: file.source || {}, exported_at: file.exported_at, report,
    users: ((file.auth && file.auth.users) || []).length, rows: file.rows };
}

/* replace every table of the company with the file's rows */
async function importCompany(P, company, db, file, opts = {}) {
  const cmp = compare(file);
  if (!cmp.ok) bad('The file does not match this database: ' + cmp.report.filter(r => !/^(match|older|not in file)/.test(r.status)).map(r => r.table + ' (' + r.status + ')').join(', '));
  const names = Object.keys(COMPANY);
  let inserted = 0;
  await db.tx(async (t) => {
    for (const name of [...names].reverse()) await t.query('DELETE FROM ' + t.table(name), []);
    for (const name of names) {
      const src = file.tables[name];
      if (!src) continue;
      const def = COMPANY[name];
      const self = def.cols.filter(c => c.ref && c.ref[0] === name).map(c => c.name);
      const later = [];
      for (const arr of src.rows) {
        const row = {};
        src.columns.forEach((c, i) => { row[c] = arr[i]; });
        nullify(def, row);
        const fix = {};
        for (const s of self) if (row[s]) { fix[s] = row[s]; row[s] = null; }
        await t.insert(name, row);
        if (Object.keys(fix).length) later.push([row.id, fix]);
        inserted++;
      }
      for (const [id, fix] of later) await t.update(name, id, fix);
    }
  });
  /* people and roles */
  const auth = { added: 0, linked: 0, skipped: [] };
  if (opts.auth) {
    for (const u of (file.auth && file.auth.users) || []) {
      if (!u || !u.email) continue;
      let user = await P.findUserByEmail(u.email);
      if (!user) {
        if (!opts.createUsers) { auth.skipped.push(u.email + ' (no account on this server)'); continue; }
        const hash = /^scrypt\$/.test(u.password_hash || '') ? u.password_hash : null;
        const temp = crypto.randomBytes(12).toString('base64url');
        user = await P.createUser({ email: u.email, name: u.name, password: temp, must_change_password: true }, opts.actor);
        if (hash) await P.store.control.update('users', user.id, { password_hash: hash, must_change_password: !!u.must_change_password });
        auth.added++;
      }
      if (!['owner', 'admin', 'accountant', 'sales', 'viewer'].includes(u.role)) { auth.skipped.push(u.email + ' (unknown role)'); continue; }
      await P.setMembership(user.id, company.id, u.role, opts.actor);
      auth.linked++;
    }
  }
  return { ok: true, rows: inserted, tables: names.length, auth, same_schema: cmp.same_schema };
}

/* ---------------- one table as CSV ---------------- */
const csvCell = (v) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
async function tableCsv(db, name, opts = {}) {
  const def = COMPANY[name];
  if (!def) bad('Unknown table ' + name, 404);
  const cols = def.cols.map(c => c.name);
  const hide = opts.secrets ? [] : (SECRET_COLS[name] || []);
  const rows = opts.empty ? [] : await db.list(name);
  return '﻿' + [cols.join(',')].concat(rows.map(r => cols.map(c => csvCell(hide.includes(c) ? '' : r[c])).join(','))).join('\r\n') + '\r\n';
}
function parseCsv(text) {
  const out = []; let row = [], cell = '', q = false;
  const s = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cell); out.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); out.push(row); }
  return out.filter(r => r.some(c => c !== ''));
}
async function importTableCsv(db, name, text, mode) {
  const def = COMPANY[name];
  if (!def) bad('Unknown table ' + name, 404);
  const rows = parseCsv(text);
  if (!rows.length) bad('The file is empty.');
  const header = rows[0].map(h => h.trim());
  const want = def.cols.map(c => c.name);
  const extra = header.filter(h => !want.includes(h));
  if (extra.length) bad('These columns are not in the ' + name + ' table: ' + extra.join(', ') + '. Download the template for the exact columns.');
  const needed = def.cols.filter(c => c.notNull && c.default === undefined && !c.pk && c.name !== 'created_at' && !header.includes(c.name)).map(c => c.name);
  if (needed.length) bad('Required columns are missing: ' + needed.join(', '));
  let n = 0;
  await db.tx(async (t) => {
    if (mode === 'replace') await t.query('DELETE FROM ' + t.table(name), []);
    for (const r of rows.slice(1)) {
      const o = {};
      header.forEach((h, i) => { o[h] = r[i] === undefined ? '' : r[i]; });
      nullify(def, o);
      if (want.includes('created_at') && !o.created_at) o.created_at = new Date().toISOString();
      if (def.cols.find(c => c.pk).type === 'uuid' && !o.id) delete o.id;
      if (def.cols.find(c => c.pk).type === 'text' && !o.id) bad('Every row needs an id in the ' + name + ' table.');
      await t.upsert(name, o);
      n++;
    }
  });
  return { ok: true, rows: n, table: name, mode: mode === 'replace' ? 'replace' : 'append' };
}

const tableList = async (db) => {
  const out = [];
  for (const [name, def] of Object.entries(COMPANY)) out.push({ table: name, columns: def.cols.map(c => c.name), rows: await db.count(name) });
  return out;
};

module.exports = { exportCompany, importCompany, compare, tableCsv, importTableCsv, parseCsv, tableList, fingerprint, FORMAT };
