'use strict';
/* The platform: companies (each with its own database), users, what each user
   may do in each company, and sign-in sessions. Lives in the control database. */
const crypto = require('crypto');
const { SLUG } = require('./store');
const { ROLES, COMPANY } = require('./store/schema');
const { DbError } = require('./store/repo');

const SESSION_DAYS = 14;

const PERMS = {
  owner:      ['read', 'write', 'delete', 'settings', 'team', 'backup', 'audit', 'accounts', 'approve', 'hr', 'security'],
  admin:      ['read', 'write', 'delete', 'settings', 'team', 'backup', 'audit', 'accounts', 'approve', 'hr', 'security'],
  accountant: ['read', 'write', 'delete', 'backup', 'audit', 'accounts', 'approve'],
  sales:      ['read', 'write'],
  viewer:     ['read'],
};
const ROLE_LABEL = {
  owner: 'Owner', admin: 'Administrator', accountant: 'Accountant', sales: 'Sales', viewer: 'Viewer',
};

/* Every company database starts with the full set of settings. */
const DEFAULT_SETTINGS = {
  company_en: '', company_ar: '',
  address_en: '', address_ar: '',
  phone1: '', phone2: '', email: '', website: '',
  vat_no: '', cr_no: '',
  vat_rate: '15',
  mt_provider: 'dictionary', mt_api_key: '',
  bank_name: '', bank_account: '', bank_iban: '', bank_swift: '', bank_logo: '',
  qr_default_image: '',
  logo_image: '',
  doc_ink_color: '#1B1F1C', doc_title_color: '#1E8F2A', doc_accent_color: '#27BB36',
  series_QT: 'QT/{YY}/{0000}', series_INV: 'INV/{YY}/{0000}', series_PI: 'PI/{YY}/{0000}',
  series_RC: 'RC/{YY}/{0000}', series_DN: 'DN/{YY}/{0000}',
  ...require('./modules/meta').SERIES,
  wo_terms: 'The work described above has been carried out to the customer\'s satisfaction. Materials and labour will be invoiced as per agreed rates.',
  tna_auto_sync_min: '0',
  /* help desk and quotation emails (lib/modules/outreach.js), sent through the company's own
     mail server (lib/mailer.js): '' = not set up, 'resend', 'smtp' or 'platform' */
  support_email: '', mail_notify: '1',
  mail_server: '', mail_from: '', mail_resend_key: '',
  mail_smtp_host: '', mail_smtp_port: '587', mail_smtp_user: '', mail_smtp_pass: '',
  terms_default: 'Payment : 50% Advance Amount with PO/Project Approval, and Remaining When Handover\nSupply and Installation : Depends on the Availability',
  terms_QT: 'Payment : 50% Advance Amount with PO/Project Approval, and Remaining When Handover\nSupply and Installation : Depends on the Availability\nValidity : This quotation is valid for 30 days',
  terms_INV: '',
  terms_PI: 'Payment : 50% Advance with PO, balance on handover\nA Tax Invoice will be issued upon delivery.',
  terms_DN: 'Goods received in good order and condition.',
  terms_RC: '',
};
/* Settings that describe *who* a company is, or hold its own accounts and keys: never copied from a template. */
const IDENTITY_KEYS = new Set(['company_en', 'company_ar', 'address_en', 'address_ar', 'phone1', 'phone2',
  'email', 'website', 'vat_no', 'cr_no', 'bank_name', 'bank_account', 'bank_iban', 'bank_swift',
  'bank_logo', 'qr_default_image', 'logo_image',
  'support_email', 'mail_server', 'mail_from', 'mail_resend_key', 'mail_smtp_host', 'mail_smtp_port', 'mail_smtp_user', 'mail_smtp_pass',
  'mt_api_key']);

const HOME_COMPANY = { name: 'Fabulouzz Technologies', name_ar: 'فابيولوز للتقنيات', slug: 'fabulouzz-technologies' };

/* ---------------- passwords ---------------- */
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(pw), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}
function verifyPassword(pw, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, salt, want] = parts;
  const wantBuf = Buffer.from(want, 'base64');
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), wantBuf.length,
    { N: Number(N), r: Number(r), p: Number(p) });
  return crypto.timingSafeEqual(got, wantBuf);
}
function checkPasswordRules(pw) {
  if (String(pw || '').length < 8) throw new DbError('Passwords need at least 8 characters.', 400);
}
const tempPassword = () => crypto.randomBytes(9).toString('base64').replace(/[+/=]/g, '').slice(0, 12);

const normEmail = (e) => String(e || '').trim().toLowerCase();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const now = () => new Date().toISOString();

function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
}

function createPlatform(store) {
  const ctl = store.control;
  const companyRepoCache = new Map();

  const P = {
    store,
    ROLES, ROLE_LABEL, PERMS,

    async init() { await store.init(); },

    /* ---------- audit ---------- */
    async audit(actor, action, entity, entityId, summary, companyId) {
      try {
        await ctl.insert('platform_audit', {
          at: now(), user_id: actor ? actor.id : '', user_name: actor ? (actor.name || actor.email) : 'system',
          company_id: companyId || '', action, entity: entity || '', entity_id: entityId || '', summary: summary || '',
        });
      } catch (e) { console.error('audit failed:', e.message); }
    },

    /* ---------- companies ---------- */
    async companyDb(company) {
      if (!company) throw new DbError('No company selected.', 400);
      return store.company(company.db_ref);
    },
    async listCompanies() { return ctl.list('companies', {}, 'lower("name")'); },
    async getCompany(id) { return ctl.get('companies', id); },

    /* Create a company and its own database, seeded with every setting.
       opts.template: { company_id, settings, items, customers, glossary } */
    async createCompany(opts, actor) {
      const name = String(opts.name || '').trim();
      if (!name) throw new DbError('A company name is required.', 400);
      const slug = slugify(opts.slug || name);
      if (!SLUG.test(slug)) throw new DbError('The short name may use a-z, 0-9 and dashes (2-40 characters).', 400);
      if (await ctl.find('companies', { slug })) throw new DbError('A company with the short name "' + slug + '" already exists.', 409);
      const dbRef = store.dbRefFor(slug);

      const db = await store.provision(dbRef);
      try {
        const settings = { ...DEFAULT_SETTINGS };
        const tpl = opts.template || {};
        let src = null;
        if (tpl.company_id) {
          const srcCo = await ctl.get('companies', tpl.company_id);
          if (!srcCo) throw new DbError('The template company was not found.', 400);
          src = await store.company(srcCo.db_ref);
          if (tpl.settings) {
            for (const r of await src.list('settings')) {
              if (!IDENTITY_KEYS.has(r.id)) settings[r.id] = r.value;
            }
          }
        }
        Object.assign(settings, {
          company_en: name, company_ar: String(opts.name_ar || '').trim(),
        }, opts.settings || {});
        // read the template first: no other database is touched while the transaction is open
        const copy = {
          glossary: src && tpl.glossary ? await src.list('glossary') : [],
          customers: src && tpl.customers ? await src.list('customers') : [],
          items: src && tpl.items ? await src.list('items') : [],
        };
        await db.tx(async (t) => {
          for (const [k, v] of Object.entries(settings)) await t.upsert('settings', { id: k, value: v });
          for (const [table, rows] of Object.entries(copy)) for (const r of rows) await t.insert(table, r);
          await t.insert('audit_log', { at: now(), user_id: actor ? actor.id : '',
            user_name: actor ? (actor.name || actor.email) : 'system', action: 'create', entity: 'company',
            entity_id: slug, summary: 'Company database created' + (src ? ' from a template' : '') });
        });
        const id = await ctl.insert('companies', {
          slug, name, name_ar: opts.name_ar || '', status: 'active', db_ref: dbRef,
          created_by: actor ? actor.email : 'system', created_at: now(),
        });
        await P.audit(actor, 'create', 'company', id, 'Created company "' + name + '" (' + store.describe(dbRef) + ')', id);
        return ctl.get('companies', id);
      } catch (e) {
        await store.drop(dbRef).catch(() => {});
        throw e;
      }
    },

    async updateCompany(id, patch, actor) {
      const co = await ctl.get('companies', id);
      if (!co) throw new DbError('Company not found.', 404);
      const allowed = {};
      if (patch.name !== undefined) allowed.name = String(patch.name).trim() || co.name;
      if (patch.name_ar !== undefined) allowed.name_ar = patch.name_ar;
      if (patch.status !== undefined) allowed.status = patch.status;
      await ctl.update('companies', id, allowed);
      await P.audit(actor, 'update', 'company', id, 'Changed ' + Object.keys(allowed).join(', '), id);
      return ctl.get('companies', id);
    },

    async companyStats(co) {
      try {
        const db = await store.company(co.db_ref);
        return {
          docs: await db.count('docs'), items: await db.count('items'),
          customers: await db.count('customers'),
          members: await ctl.count('memberships', { company_id: co.id }),
          storage: store.describe(co.db_ref),
        };
      } catch (e) { return { error: e.message, storage: store.describe(co.db_ref) }; }
    },

    /* ---------- users ---------- */
    async listUsers() {
      const users = await ctl.list('users', {}, 'lower("email")');
      const ms = await ctl.list('memberships');
      return users.map(u => ({ ...P.publicUser(u), memberships: ms.filter(m => m.user_id === u.id)
        .map(m => ({ company_id: m.company_id, role: m.role })) }));
    },
    publicUser(u) {
      return u && {
        id: u.id, email: u.email, name: u.name, is_platform_admin: u.is_platform_admin === '1',
        active: u.active === '1', must_change_password: u.must_change_password === '1',
        created_at: u.created_at, last_login_at: u.last_login_at,
      };
    },
    async findUserByEmail(email) {
      const e = normEmail(email);
      const rows = await ctl.query('SELECT * FROM ' + ctl.table('users') + ' WHERE lower("email") = ?', [e]);
      return rows[0] ? (await ctl.get('users', rows[0].id)) : null;
    },
    async createUser({ email, name, password, is_platform_admin, must_change_password }, actor) {
      const e = normEmail(email);
      if (!EMAIL.test(e)) throw new DbError('That email address does not look right.', 400);
      if (await P.findUserByEmail(e)) throw new DbError('A user with that email already exists.', 409);
      checkPasswordRules(password);
      const id = await ctl.insert('users', {
        email: e, name: String(name || '').trim(), password_hash: hashPassword(password),
        is_platform_admin: !!is_platform_admin, active: true,
        must_change_password: !!must_change_password, created_at: now(),
      });
      await P.audit(actor, 'create', 'user', id, 'Created user ' + e + (is_platform_admin ? ' (platform admin)' : ''));
      return ctl.get('users', id);
    },
    async updateUser(id, patch, actor) {
      const u = await ctl.get('users', id);
      if (!u) throw new DbError('User not found.', 404);
      const allowed = {};
      if (patch.name !== undefined) allowed.name = String(patch.name).trim();
      if (patch.active !== undefined) allowed.active = !!patch.active;
      if (patch.is_platform_admin !== undefined) allowed.is_platform_admin = !!patch.is_platform_admin;
      if (actor && actor.id === id && (allowed.active === false || allowed.is_platform_admin === false)) {
        throw new DbError('You cannot remove your own access.', 400);
      }
      if (allowed.is_platform_admin === false || allowed.active === false) {
        const admins = (await ctl.list('users', { is_platform_admin: true, active: true })).filter(x => x.id !== id);
        if (u.is_platform_admin === '1' && !admins.length) throw new DbError('At least one active platform administrator must remain.', 400);
      }
      await ctl.update('users', id, allowed);
      if (allowed.active === false) await ctl.delWhere('sessions', { user_id: id });
      await P.audit(actor, 'update', 'user', id, 'Changed ' + Object.keys(allowed).join(', ') + ' for ' + u.email);
      return ctl.get('users', id);
    },
    async setPassword(userId, password, { mustChange, actor, keepSession } = {}) {
      checkPasswordRules(password);
      await ctl.update('users', userId, { password_hash: hashPassword(password), must_change_password: !!mustChange });
      // a password change signs the user out everywhere else
      const keep = keepSession ? sha(keepSession) : null;
      for (const s of await ctl.list('sessions', { user_id: userId })) if (s.id !== keep) await ctl.del('sessions', s.id);
      await P.audit(actor, 'password', 'user', userId, mustChange ? 'Password reset by an administrator' : 'Password changed');
    },

    /* ---------- memberships ---------- */
    async membershipsOf(userId) {
      const ms = await ctl.list('memberships', { user_id: userId });
      const out = [];
      for (const m of ms) {
        const co = await ctl.get('companies', m.company_id);
        if (co) out.push({ ...m, company: co });
      }
      return out;
    },
    async setMembership(userId, companyId, role, actor) {
      if (!ROLES.includes(role)) throw new DbError('Unknown role.', 400);
      const ex = await ctl.find('memberships', { user_id: userId, company_id: companyId });
      if (ex) await ctl.update('memberships', ex.id, { role });
      else await ctl.insert('memberships', { user_id: userId, company_id: companyId, role, created_at: now() });
      const u = await ctl.get('users', userId);
      await P.audit(actor, 'grant', 'membership', userId, (u ? u.email : userId) + ' is now ' + role, companyId);
    },
    async removeMembership(userId, companyId, actor) {
      const ex = await ctl.find('memberships', { user_id: userId, company_id: companyId });
      if (!ex) return;
      if (ex.role === 'owner') {
        const owners = (await ctl.list('memberships', { company_id: companyId, role: 'owner' })).filter(m => m.user_id !== userId);
        if (!owners.length) throw new DbError('Every company needs at least one owner. Make someone else owner first.', 400);
      }
      await ctl.del('memberships', ex.id);
      const u = await ctl.get('users', userId);
      await P.audit(actor, 'revoke', 'membership', userId, 'Removed ' + (u ? u.email : userId) + ' from the company', companyId);
    },
    async companyMembers(companyId) {
      const ms = await ctl.list('memberships', { company_id: companyId });
      const out = [];
      for (const m of ms) {
        const u = await ctl.get('users', m.user_id);
        if (u) out.push({ ...P.publicUser(u), role: m.role });
      }
      return out.sort((a, b) => a.email.localeCompare(b.email));
    },

    /* What `user` may do in `company`: null when no access at all. */
    async access(user, company) {
      if (!user || !company) return null;
      if (user.is_platform_admin === '1') return { role: 'owner', perms: [...PERMS.owner, 'platform'], platform: true };
      if (company.status !== 'active') return null;
      const m = await ctl.find('memberships', { user_id: user.id, company_id: company.id });
      return m ? { role: m.role, perms: PERMS[m.role] || [], platform: false } : null;
    },
    async companiesFor(user) {
      if (user.is_platform_admin === '1') {
        return (await P.listCompanies()).map(c => ({ id: c.id, name: c.name, slug: c.slug, status: c.status, role: 'owner' }));
      }
      return (await P.membershipsOf(user.id)).filter(m => m.company.status === 'active')
        .map(m => ({ id: m.company.id, name: m.company.name, slug: m.company.slug, status: m.company.status, role: m.role }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    /* ---------- first run ---------- */
    async needsSetup() { return (await ctl.count('users')) === 0; },

    /* First administrator + the home company "Fabulouzz Technologies". */
    async setup({ name, email, password, companyName }) {
      if (!(await P.needsSetup())) throw new DbError('Setup has already been done.', 409);
      const user = await P.createUser({ email, name, password, is_platform_admin: true });
      let co = await ctl.find('companies', { slug: HOME_COMPANY.slug });
      if (!co) {
        const nm = String(companyName || '').trim() || HOME_COMPANY.name;
        const home = nm === HOME_COMPANY.name;
        co = await P.createCompany({
          name: nm, name_ar: home ? HOME_COMPANY.name_ar : '',
          slug: home ? HOME_COMPANY.slug : undefined,
          settings: home ? { logo_image: '/brand/fabulouzz-technologies.png' } : {},
        }, P.publicUserRow(user));
      }
      await P.setMembership(user.id, co.id, 'owner', P.publicUserRow(user));
      return { user, company: co };
    },
    publicUserRow(u) { return { id: u.id, email: u.email, name: u.name }; },

    /* ---------- sessions ---------- */
    async login(email, password, meta = {}) {
      const u = await P.findUserByEmail(email);
      // hash even when the user is unknown, so timing does not reveal which emails exist
      const ok = u ? verifyPassword(password, u.password_hash) : (verifyPassword(password, DUMMY_HASH), false);
      if (!ok || u.active !== '1') return null;
      const token = crypto.randomBytes(32).toString('base64url');
      const companies = await P.companiesFor(u);
      const pick = companies.find(c => c.id === u.last_company_id) || companies[0];
      await ctl.insert('sessions', {
        id: sha(token), user_id: u.id, company_id: pick ? pick.id : null,
        ip: meta.ip || '', user_agent: String(meta.ua || '').slice(0, 250),
        created_at: now(), expires_at: new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(),
      });
      await ctl.update('users', u.id, { last_login_at: now() });
      await P.audit(P.publicUserRow(u), 'login', 'session', '', 'Signed in from ' + (meta.ip || 'unknown'));
      return { token, user: u };
    },
    async session(token) {
      if (!token) return null;
      const s = await ctl.get('sessions', sha(token));
      if (!s) return null;
      if (Date.parse(s.expires_at) < Date.now()) { await ctl.del('sessions', s.id); return null; }
      const user = await ctl.get('users', s.user_id);
      if (!user || user.active !== '1') return null;
      let company = s.company_id ? await ctl.get('companies', s.company_id) : null;
      let access = await P.access(user, company);
      if (!access) {          // company gone, suspended, or access removed: fall back to another
        const list = await P.companiesFor(user);
        company = list[0] ? await ctl.get('companies', list[0].id) : null;
        access = await P.access(user, company);
        await ctl.update('sessions', s.id, { company_id: company ? company.id : null });
      }
      return { id: s.id, user, company: access ? company : null, access };
    },
    async switchCompany(sess, companyId) {
      const co = await ctl.get('companies', companyId);
      const access = await P.access(sess.user, co);
      if (!access) throw new DbError('You do not have access to that company.', 403);
      /* switching between companies is for owners, administrators and platform admins */
      if (sess.user.is_platform_admin !== '1' && !['owner', 'admin'].includes(access.role)) {
        throw new DbError('Only an owner or administrator of that company can switch to it.', 403);
      }
      await ctl.update('sessions', sess.id, { company_id: co.id });
      await ctl.update('users', sess.user.id, { last_company_id: co.id });
      return co;
    },
    async logout(token) { if (token) await ctl.del('sessions', sha(token)); },
    async purgeSessions() {
      await ctl.query('DELETE FROM ' + ctl.table('sessions') + ' WHERE "expires_at" < ?',
        [ctl.dialect === 'sqlite' ? now() : now()]);
    },

    /* create the first admin from environment variables (hosted installs) */
    async bootstrapFromEnv(env) {
      if (!env.SOP_ADMIN_EMAIL || !env.SOP_ADMIN_PASSWORD) return false;
      if (!(await P.needsSetup())) return false;
      await P.setup({ name: env.SOP_ADMIN_NAME || 'Administrator', email: env.SOP_ADMIN_EMAIL,
        password: env.SOP_ADMIN_PASSWORD, companyName: env.SOP_COMPANY_NAME });
      return true;
    },
  };
  return P;
}

const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex'));

module.exports = {
  createPlatform, hashPassword, verifyPassword, tempPassword, slugify,
  DEFAULT_SETTINGS, IDENTITY_KEYS, HOME_COMPANY, PERMS, ROLE_LABEL, COMPANY_TABLES: Object.keys(COMPANY),
};
