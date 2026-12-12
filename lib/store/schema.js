'use strict';
/* One typed schema, two SQL dialects.

   Every table is described once here and turned into DDL for SQLite (local
   files) or PostgreSQL (a server, or Supabase). Types, NOT NULL, CHECK lists,
   foreign keys and indexes are enforced by the database itself, not just by
   the app.

   Two groups of tables:
     PLATFORM  — the control database: companies, users, memberships, sessions.
     COMPANY   — created once per company database: documents, items, customers… */

const DOC_TYPES = ['QT', 'INV', 'PI', 'RC', 'DN'];
const DOC_STATUS = ['draft', 'sent', 'accepted', 'paid', 'cancelled'];
const ROLES = ['owner', 'admin', 'accountant', 'sales', 'viewer'];

/* column helpers ------------------------------------------------------- */
const c = (name, type, opt = {}) => ({ name, type, ...opt });
const pk = (name = 'id', type = 'uuid') => c(name, type, { pk: true });
const created = () => c('created_at', 'ts', { notNull: true });
const updated = () => c('updated_at', 'ts');

const COMPANY = {
  settings: {
    cols: [pk('id', 'text'), c('value', 'text')],
  },
  customers: {
    cols: [
      pk(), c('name', 'text', { notNull: true }), c('name_ar', 'text'),
      c('address1', 'text'), c('address2', 'text'), c('city', 'text'), c('country', 'text'),
      c('trn', 'text'), c('contact', 'text'), c('phone', 'text'), c('email', 'text'),
      c('logo', 'text'),
      created(), updated(),
    ],
    indexes: [{ name: 'customers_name', on: 'lower(name)' }],
  },
  items: {
    cols: [
      pk(), c('part_no', 'text', { notNull: true }), c('name', 'text', { notNull: true }),
      c('name_ar', 'text'), c('description', 'text'), c('description_ar', 'text'),
      c('uom', 'text'),
      c('rate', 'money', { notNull: true, default: 0 }),
      c('vat_rate', 'pct', { notNull: true, default: 15 }),
      c('kind', 'text', { notNull: true, default: 'item', check: ['item', 'service'] }),
      c('active', 'bool', { notNull: true, default: true }),
      c('photo', 'text'),
      created(), updated(),
    ],
    indexes: [{ name: 'items_part_no_uq', on: 'lower(part_no)', unique: true }],
  },
  docs: {
    cols: [
      pk(),
      c('doc_type', 'text', { notNull: true, check: DOC_TYPES }),
      c('number', 'text', { notNull: true }),
      c('doc_date', 'date', { notNull: true }),
      c('customer_id', 'uuid', { ref: ['customers', 'RESTRICT'] }),
      c('subject', 'text'), c('subject_ar', 'text'),
      c('ref_quote', 'text'), c('po_no', 'text'),
      c('valid_until', 'date'), c('due_date', 'date'),
      c('delivery_days', 'text'),
      c('vat_rate', 'pct', { notNull: true, default: 15 }),
      c('discount_pct', 'pct', { notNull: true, default: 0 }),
      c('notes', 'text'), c('terms', 'text'),
      c('status', 'text', { notNull: true, default: 'draft', check: DOC_STATUS }),
      c('extra_json', 'json', { notNull: true, default: '{}' }),
      c('created_by', 'text'),
      created(), updated(),
    ],
    indexes: [
      { name: 'docs_type_number_uq', on: 'doc_type, number', unique: true },
      { name: 'docs_customer', on: 'customer_id' },
      { name: 'docs_date', on: 'doc_date' },
    ],
  },
  doc_lines: {
    cols: [
      pk(),
      c('doc_id', 'uuid', { notNull: true, ref: ['docs', 'CASCADE'] }),
      c('seq', 'int', { notNull: true, default: 1 }),
      c('item_id', 'uuid', { ref: ['items', 'SET NULL'] }),
      c('part_no', 'text'), c('name', 'text'),
      c('description', 'text'), c('description_ar', 'text'),
      c('qty', 'qty', { notNull: true, default: 0 }),
      c('uom', 'text'),
      c('rate', 'money', { notNull: true, default: 0 }),
      c('vat_rate', 'pct', { notNull: true, default: 0 }),
    ],
    indexes: [{ name: 'doc_lines_doc', on: 'doc_id, seq' }],
  },
  glossary: {
    cols: [pk(), c('en', 'text', { notNull: true }), c('ar', 'text', { notNull: true }), created()],
    indexes: [{ name: 'glossary_en_uq', on: 'en', unique: true }],
  },
  mt_cache: {
    cols: [pk('id', 'text'), c('provider', 'text'), c('en', 'text'), c('ar', 'text'), created()],
  },
  counters: {
    cols: [pk('id', 'text'), c('seq', 'int', { notNull: true, default: 0 })],
  },
  audit_log: {
    cols: [
      pk(), c('at', 'ts', { notNull: true }),
      c('user_id', 'text'), c('user_name', 'text'),
      c('action', 'text', { notNull: true }), c('entity', 'text'), c('entity_id', 'text'),
      c('summary', 'text'),
    ],
    indexes: [{ name: 'audit_at', on: 'at' }],
  },
  /* customer portal sign-in: kept apart from portal_users so a password hash never reaches a screen or a list.
     id = the portal user's id; sessions are stored as the SHA-256 of the cookie, never the cookie itself */
  portal_secrets: {
    cols: [pk('id', 'text'), c('password_hash', 'text'), c('must_change', 'bool', { notNull: true, default: true }), updated()],
  },
  portal_sessions: {
    cols: [pk('id', 'text'), c('portal_user_id', 'text', { notNull: true }), c('ip', 'text'), c('user_agent', 'text'),
      created(), c('expires_at', 'ts', { notNull: true })],
    indexes: [{ name: 'portal_sessions_user', on: 'portal_user_id' }],
  },
};

/* Module tables (leads, projects, service, CRM, purchase, expenses, accounts,
   attendance) are described in lib/modules/meta.js and appended here, in
   dependency order, so every company database gets them with full types,
   CHECK lists and foreign keys. */
const FIELD_TYPE = {
  text: 'text', textarea: 'text', email: 'text', phone: 'text', time: 'text', user: 'text',
  image: 'text', signature: 'text', secret: 'text', select: 'text', team: 'text',
  int: 'int', number: 'qty', money: 'money', date: 'date', datetime: 'ts', bool: 'bool', ref: 'uuid',
};
function fieldCol(f) {
  const col = c(f.name, FIELD_TYPE[f.type] || 'text');
  if (f.type === 'select') col.check = f.options.map(o => o.v);
  if (f.default !== undefined && !String(f.default).startsWith('@')) col.default = f.default;
  if (f.required && col.default !== undefined) col.notNull = true;
  if (f.type === 'ref') col.ref = [f.ref, f.cascade ? 'CASCADE' : (f.required ? 'RESTRICT' : 'SET NULL')];
  return col;
}
function moduleTables(ENTITIES) {
  const out = {};
  for (const [name, e] of Object.entries(ENTITIES)) {
    const cols = [pk()];
    if (e.number) cols.push(c('number', 'text', { notNull: true }));
    for (const f of e.fields) cols.push(fieldCol(f));
    cols.push(c('created_by', 'text'), created(), updated());
    const indexes = [];
    if (e.number) indexes.push({ name: name + '_number_uq', on: 'number', unique: true });
    for (const f of e.fields) {
      if (f.unique) indexes.push({ name: name + '_' + f.name + '_uq', on: '"' + f.name + '"', unique: true });
      else if (f.type === 'ref') indexes.push({ name: name + '_' + f.name, on: '"' + f.name + '"' });
    }
    for (const ix of e.indexes || []) indexes.push(ix);
    out[name] = { cols, indexes };
    if (e.lines) {
      const lcols = [pk(), c('parent_id', 'uuid', { notNull: true, ref: [name, 'CASCADE'] }),
        c('seq', 'int', { notNull: true, default: 1 })];
      for (const f of e.lines.fields) {
        const col = fieldCol({ ...f, required: false, cascade: false });
        if (f.type === 'ref' && f.required) col.ref = [f.ref, 'RESTRICT'];
        lcols.push(col);
      }
      out[e.lines.table] = { cols: lcols, indexes: [{ name: e.lines.table + '_parent', on: 'parent_id, seq' }] };
    }
  }
  return out;
}
Object.assign(COMPANY, moduleTables(require('../modules/meta').ENTITIES));

const PLATFORM = {
  meta: {
    cols: [pk('id', 'text'), c('value', 'text')],
  },
  companies: {
    cols: [
      pk(), c('slug', 'text', { notNull: true }), c('name', 'text', { notNull: true }),
      c('name_ar', 'text'),
      c('status', 'text', { notNull: true, default: 'active', check: ['active', 'suspended'] }),
      c('db_ref', 'text', { notNull: true }),
      c('created_by', 'text'), created(),
    ],
    indexes: [{ name: 'companies_slug_uq', on: 'slug', unique: true }],
  },
  users: {
    cols: [
      pk(), c('email', 'text', { notNull: true }), c('name', 'text'),
      c('password_hash', 'text', { notNull: true }),
      c('is_platform_admin', 'bool', { notNull: true, default: false }),
      c('active', 'bool', { notNull: true, default: true }),
      c('must_change_password', 'bool', { notNull: true, default: false }),
      c('last_company_id', 'uuid'),
      created(), c('last_login_at', 'ts'),
    ],
    indexes: [{ name: 'users_email_uq', on: 'lower(email)', unique: true }],
  },
  memberships: {
    cols: [
      pk(),
      c('user_id', 'uuid', { notNull: true, ref: ['users', 'CASCADE'] }),
      c('company_id', 'uuid', { notNull: true, ref: ['companies', 'CASCADE'] }),
      c('role', 'text', { notNull: true, check: ROLES }),
      created(),
    ],
    indexes: [{ name: 'memberships_uq', on: 'user_id, company_id', unique: true }],
  },
  sessions: {
    cols: [
      pk('id', 'text'),
      c('user_id', 'uuid', { notNull: true, ref: ['users', 'CASCADE'] }),
      c('company_id', 'uuid', { ref: ['companies', 'SET NULL'] }),
      c('ip', 'text'), c('user_agent', 'text'),
      created(), c('expires_at', 'ts', { notNull: true }),
    ],
    indexes: [{ name: 'sessions_user', on: 'user_id' }],
  },
  platform_audit: {
    cols: [
      pk(), c('at', 'ts', { notNull: true }),
      c('user_id', 'text'), c('user_name', 'text'), c('company_id', 'text'),
      c('action', 'text', { notNull: true }), c('entity', 'text'), c('entity_id', 'text'),
      c('summary', 'text'),
    ],
    indexes: [{ name: 'platform_audit_at', on: 'at' }],
  },
};

/* SQL types per dialect ------------------------------------------------ */
const TYPES = {
  sqlite: {
    text: 'TEXT', uuid: 'TEXT', int: 'INTEGER', money: 'NUMERIC', qty: 'NUMERIC', pct: 'NUMERIC',
    date: 'TEXT', ts: 'TEXT', bool: 'INTEGER', json: 'TEXT',
  },
  postgres: {
    text: 'TEXT', uuid: 'UUID', int: 'INTEGER', money: 'NUMERIC(18,4)', qty: 'NUMERIC(18,4)',
    pct: 'NUMERIC(7,3)', date: 'DATE', ts: 'TIMESTAMPTZ', bool: 'BOOLEAN', json: 'JSONB',
  },
};

const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";

function defaultSql(dialect, col) {
  const v = col.default;
  if (v === undefined) return '';
  if (col.type === 'bool') return dialect === 'postgres' ? (v ? 'TRUE' : 'FALSE') : (v ? '1' : '0');
  if (typeof v === 'number') return String(v);
  if (col.type === 'json' && dialect === 'postgres') return lit(v) + '::jsonb';
  return lit(v);
}

function colSql(dialect, col, qualify) {
  const parts = ['"' + col.name + '"', TYPES[dialect][col.type]];
  if (col.pk) parts.push('PRIMARY KEY');
  if (col.notNull && !col.pk) parts.push('NOT NULL');
  const d = defaultSql(dialect, col);
  if (d) parts.push('DEFAULT ' + d);
  if (col.check) parts.push('CHECK ("' + col.name + '" IN (' + col.check.map(lit).join(', ') + '))');
  if (col.ref) parts.push('REFERENCES ' + qualify(col.ref[0]) + ' ("id") ON DELETE ' + col.ref[1]);
  return parts.join(' ');
}

/* qualify(name) -> the table name as used in SQL, schema included on Postgres */
function createTableSql(dialect, name, def, qualify) {
  return 'CREATE TABLE IF NOT EXISTS ' + qualify(name) + ' (\n  ' +
    def.cols.map(col => colSql(dialect, col, qualify)).join(',\n  ') + '\n)';
}

function indexSql(dialect, name, ix, qualify, prefix) {
  const ixName = '"' + (prefix ? prefix + '_' : '') + ix.name + '"';
  return 'CREATE ' + (ix.unique ? 'UNIQUE ' : '') + 'INDEX IF NOT EXISTS ' + ixName +
    ' ON ' + qualify(name) + ' (' + ix.on + ')';
}

/* columns that can be added to an existing table later (no NOT NULL without default) */
function addColumnSql(dialect, name, col, qualify) {
  const relaxed = { ...col, pk: false, notNull: col.notNull && col.default !== undefined };
  return 'ALTER TABLE ' + qualify(name) + ' ADD COLUMN ' + colSql(dialect, relaxed, qualify);
}

/* the whole DDL for one group, in dependency order (tables listed parents first) */
function ddl(dialect, group, qualify, ixPrefix) {
  const out = [];
  for (const [name, def] of Object.entries(group)) out.push(createTableSql(dialect, name, def, qualify));
  for (const [name, def] of Object.entries(group)) {
    for (const ix of def.indexes || []) out.push(indexSql(dialect, name, ix, qualify, ixPrefix));
  }
  return out;
}

module.exports = {
  COMPANY, PLATFORM, TYPES, DOC_TYPES, DOC_STATUS, ROLES,
  ddl, addColumnSql, createTableSql,
};
