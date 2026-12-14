'use strict';
/* SOP — Standard of Operation. Multi-company ERP by Fabulouzz Technologies.
   Run:  node server.js   (or double-click start.bat)

   Storage: SQLite files in .\data by default; PostgreSQL when DATABASE_URL is set.
   Every company has its own database; users, roles and sessions live in the
   platform (control) database. */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
// started directly (start.bat / node server.js): sop\.env may point this PC at the shared Supabase database
if (require.main === module) require('./lib/envfile').loadEnvFile();
const { openStorage } = require('./lib/store');
const { createPlatform, tempPassword, PERMS, ROLE_LABEL, COMPANY_TABLES } = require('./lib/platform');
const { DbError, uid } = require('./lib/store/repo');
const { DOC_TYPES, DOC_STATUS, ROLES } = require('./lib/store/schema');
const { translate, coverage } = require('./lib/translate');
const mt = require('./lib/mt');
const docsView = require('./lib/docs');
const modules = require('./lib/modules/engine');
const accounts = require('./lib/modules/accounts');
const tna = require('./lib/modules/tna');
const sec = require('./lib/modules/security');
const streams = require('./lib/modules/streams');
const intercom = require('./lib/modules/intercom');
const demo = require('./lib/modules/demo');
const dataio = require('./lib/dataio');
const printView = require('./lib/modules/print');
const portal = require('./lib/modules/portal');
const outreach = require('./lib/modules/outreach');
/* the customer's portal reply on a quotation is kept when staff save the document from an editor opened earlier */
function keepPortalReply(extra, existing) {
  if (!existing || extra.portal_response) return extra;
  let ex = {}; try { ex = typeof existing.extra_json === 'string' ? JSON.parse(existing.extra_json || '{}') : (existing.extra_json || {}); } catch (e) {}
  for (const k of ['portal_response', 'portal_history', 'ticket_id', 'lead_id']) if (ex[k] !== undefined && extra[k] === undefined) extra[k] = ex[k];
  return extra;
}
const { ENTITIES, MODULES } = require('./lib/modules/meta');

const APP = { name: 'SOP', long: 'Standard of Operation', tagline: 'a Fabulouzz Product', by: 'Fabulouzz Technologies', version: '3.1.0' };
const ROOT = __dirname;
const DATA = process.env.SOP_DATA_DIR || path.join(ROOT, 'data');
const WEBROOT = path.join(ROOT, 'webroot');
const PORT = Number(process.env.PORT) || 4100;
const HOSTED = !!process.env.VERCEL;
const COOKIE = 'sop_session';

let P = null, startError = null;
try { P = createPlatform(openStorage({ dataDir: DATA, pool: global.__sopTestPool })); }   // test pool: tests only
catch (e) { startError = e; }

/* ---------------- small helpers ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg' };
const now = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);
const escH = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };

/* logos and photos are stored as data URLs; lists send only a version stamp, and the picture
   itself comes from /files/img/<table>/<id>/<field>?v=<stamp>, which the browser caches */
const IMG_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const imageValue = (v, label) => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  if (!IMG_RE.test(String(v)) || String(v).length > 4e6) fail(400, label + ' must be a PNG, JPEG, WebP or GIF image under 3 MB.');
  return String(v);
};
const imgStamp = (row) => String(row.updated_at || '').replace(/\D/g, '').slice(-12) || '1';
const slimImage = (field) => (row) => {
  if (!row) return row;
  const r = { ...row };
  r[field + '_v'] = r[field] ? imgStamp(r) : '';
  delete r[field];
  return r;
};

function send(res, code, body, type, extra) {
  const b = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  res.writeHead(code, Object.assign({ 'content-type': type, 'content-length': b.length,
    'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin' }, extra || {}));
  res.end(b);
}
const sendJSON = (res, obj, code = 200) => send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8', { 'cache-control': 'no-store' });
const sendHTML = (res, html, code = 200, extra) => send(res, code, html, 'text/html; charset=utf-8',
  Object.assign({ 'cache-control': 'no-store', 'x-frame-options': 'SAMEORIGIN' }, extra || {}));
const redirect = (res, to, extra) => { res.writeHead(302, Object.assign({ location: to }, extra || {})); res.end(); };

function readRaw(req, limit = 2e7) {
  return new Promise((resolve, reject) => {
    let d = '', size = 0;
    req.setEncoding('utf8');
    req.on('data', c => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Request too large')); req.destroy(); } else d += c; });
    req.on('end', () => resolve(d));
    req.on('error', reject);
  });
}
async function readJSON(req) {
  const raw = await readRaw(req);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (e) { fail(400, 'The request body is not valid JSON'); }
}
async function readForm(req) {
  const raw = await readRaw(req, 1e5);
  const out = {};
  for (const part of raw.split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const k = decodeURIComponent((i < 0 ? part : part.slice(0, i)).replace(/\+/g, ' '));
    out[k] = decodeURIComponent((i < 0 ? '' : part.slice(i + 1)).replace(/\+/g, ' '));
  }
  return out;
}
const cookieToken = (req) => {
  const m = new RegExp('(?:^|;\\s*)' + COOKIE + '=([A-Za-z0-9_-]{20,})').exec(String(req.headers.cookie || ''));
  return m ? m[1] : '';
};
// behind Cloudflare (a tunnel to this PC) visitors arrive from 127.0.0.1 but carry Cloudflare's headers
const viaProxy = (req) => !!(req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-for'] || req.headers['x-forwarded-proto']);
const secureFlag = (req) => (req.headers['x-forwarded-proto'] === 'https' || /https/.test(String(req.headers['cf-visitor'] || '')) || HOSTED) ? '; Secure' : '';
const setCookie = (req, token) => COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (14 * 86400) + secureFlag(req);
const clearCookie = (req) => COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + secureFlag(req);
const clientIp = (req) => String(req.headers['cf-connecting-ip'] || '').trim() || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
const isLoopback = (req) => !viaProxy(req) && /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || '');

/* sign-in throttling: per IP, in memory */
const failures = new Map();
function throttled(ip) {
  const f = failures.get(ip);
  return f && f.count >= 8 && Date.now() - f.first < 15 * 60e3;
}
function noteFailure(ip) {
  const f = failures.get(ip);
  if (!f || Date.now() - f.first > 15 * 60e3) failures.set(ip, { count: 1, first: Date.now() });
  else f.count++;
}

/* ---------------- branded pages: sign-in and first-run setup ---------------- */
const PAGE = (title, inner) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escH(title)} · SOP</title>
<link rel="icon" href="/brand/sop-mark.svg?v=2" type="image/svg+xml">
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;grid-template-columns:minmax(0,1.05fr) minmax(360px,.95fr);
  font-family:'Segoe UI',system-ui,sans-serif;color:#151816;background:#fff}
.art{background:#0F1411;color:#E9F5EA;padding:48px 56px;display:flex;flex-direction:column;justify-content:space-between;
  background-image:radial-gradient(circle at 85% 15%,rgba(39,187,54,.22),transparent 45%),
  radial-gradient(circle at 10% 95%,rgba(39,187,54,.14),transparent 40%)}
.art img{width:260px}
.art h2{font-weight:300;font-size:30px;line-height:1.25;margin:0 0 14px;max-width:430px}
.art p{color:#A9C2AC;max-width:430px;line-height:1.6;margin:0}
.art .by{font-size:12px;color:#7E957F;letter-spacing:.08em;text-transform:uppercase}
.pane{display:flex;align-items:center;justify-content:center;padding:40px 24px}
form{width:100%;max-width:360px}
h1{font-size:24px;margin:0 0 6px;font-weight:600}
.lead{color:#5D665F;margin:0 0 24px;font-size:14px;line-height:1.5}
label{display:block;font-size:12px;font-weight:600;color:#4B544D;margin:14px 0 5px}
input{width:100%;padding:11px 12px;border:1px solid #D5DCD6;border-radius:8px;font-size:15px;font-family:inherit}
input:focus{outline:2px solid #9BE0A2;border-color:#27BB36}
button{width:100%;margin-top:22px;padding:12px;border:0;border-radius:8px;background:#27BB36;color:#fff;
  font-weight:600;font-size:15px;cursor:pointer;font-family:inherit}
button:hover{background:#1FA02D}
.err{color:#B42318;font-size:13px;margin-top:14px;min-height:18px}
.note{font-size:12px;color:#6B746D;margin-top:18px;line-height:1.5}
.fz{display:block;width:150px;margin:28px 0 0;opacity:.9}
@media(max-width:820px){body{grid-template-columns:1fr}.art{display:none}}
</style></head><body>
<section class="art">
  <img src="/brand/sop-logo-dark.svg?v=2" alt="SOP - a Fabulouzz Product">
  <div><h2>Quotations, invoices and operations, one standard across every company.</h2>
  <p>Each company keeps its own database, with its own letterhead, numbering, items and customers.</p></div>
  <div class="by">Fabulouzz Technologies</div>
</section>
<section class="pane">${inner}</section>
</body></html>`;

const LOGIN_PAGE = (msg, email) => PAGE('Sign in', `<form method="POST" action="/login" autocomplete="on">
  <h1>Sign in</h1><p class="lead">Use the email and password your administrator gave you.</p>
  <label for="e">Email</label><input id="e" type="email" name="email" value="${escH(email || '')}" autocomplete="username" required ${email ? '' : 'autofocus'}>
  <label for="p">Password</label><input id="p" type="password" name="password" autocomplete="current-password" required ${email ? 'autofocus' : ''}>
  <button type="submit">Sign in</button>
  <div class="err">${escH(msg || '')}</div>
  <img class="fz" src="/brand/fabulouzz-technologies.png" alt="Fabulouzz Technologies">
</form>`);

const SETUP_PAGE = (msg, v = {}, tokenField = '') => PAGE('Set up', `<form method="POST" action="/setup">
  <h1>Set up SOP</h1>
  <p class="lead">Create the first administrator. The home company database,
    <b>Fabulouzz Technologies</b>, is created with it. You can add more companies afterwards.</p>
  ${tokenField}
  <label for="n">Your name</label><input id="n" name="name" value="${escH(v.name || '')}" required autofocus>
  <label for="e">Email</label><input id="e" type="email" name="email" value="${escH(v.email || '')}" autocomplete="username" required>
  <label for="p">Password (8 characters or more)</label><input id="p" type="password" name="password" minlength="8" autocomplete="new-password" required>
  <label for="c">Home company</label><input id="c" name="company" value="${escH(v.company || 'Fabulouzz Technologies')}" required>
  <button type="submit">Create administrator</button>
  <div class="err">${escH(msg || '')}</div>
  <div class="note">This administrator can create company databases and users for everyone else.</div>
</form>`);

const SETUP_BLOCKED = PAGE('Set up', `<form onsubmit="return false"><h1>Setup needed</h1>
  <p class="lead">No administrator exists yet. For safety the first one can only be created from this
  server itself: open <b>http://localhost:${PORT}/setup</b> on the computer running SOP, or set the
  <code>SOP_ADMIN_EMAIL</code> and <code>SOP_ADMIN_PASSWORD</code> environment variables (or <code>SOP_SETUP_TOKEN</code>) and restart.</p></form>`);

/* ---------------- translation (per company: its glossary, cache and engine) ---------------- */
async function companySettings(db) {
  const out = {};
  for (const r of await db.list('settings')) out[r.id] = r.value;
  return out;
}
/* passwords and API keys never go back to the browser: only "••••" and the last 4 characters */
function hideSecrets(s, canSettings) {
  const mailer = require('./lib/mailer');
  for (const k of mailer.SECRET_KEYS) if (s[k]) s[k] = mailer.mask(s[k]);
  if (!canSettings && s.mt_api_key) s.mt_api_key = '••••';
  return s;
}
async function glossaryMap(db) {
  const m = {};
  for (const g of await db.list('glossary')) if (g.en) m[g.en.toLowerCase().trim()] = g.ar;
  return m;
}
async function translateText(db, text) {
  const src = String(text || '').trim();
  if (!src) return { ar: '', engine: 'none', coverage: 1 };
  const S = await companySettings(db);
  const map = await glossaryMap(db);
  const exact = map[src.toLowerCase()];
  if (exact) return { ar: exact, engine: 'glossary', coverage: 1 };
  const provider = S.mt_provider || 'dictionary';
  if (provider !== 'dictionary' && S.mt_api_key) {
    const key = provider + '|' + src.toLowerCase();
    const hit = await db.get('mt_cache', key);
    if (hit) return { ar: hit.ar, engine: provider, coverage: 1, cached: true };
    try {
      const ar = await mt.translate(provider, S.mt_api_key, src);
      await db.upsert('mt_cache', { id: key, provider, en: src, ar, created_at: now() });
      return { ar, engine: provider, coverage: 1 };
    } catch (e) {
      const ar = translate(src, map);
      return { ar, engine: 'dictionary', coverage: coverage(src, ar), error: String(e.message || e) };
    }
  }
  const ar = translate(src, map);
  return { ar, engine: 'dictionary', coverage: coverage(src, ar) };
}

async function nextNumber(db, type, pattern) {
  const yy = String(new Date().getFullYear());
  const seq = await db.bump(type + '-' + yy);
  return (pattern || '{TYPE}/{YY}/{0000}')
    .replace('{TYPE}', type).replace('{YYYY}', yy).replace('{YY}', yy.slice(-2))
    .replace('{0000}', String(seq).padStart(4, '0'));
}

const docLines = async (db, docId) => db.list('doc_lines', { doc_id: docId }, '"seq"');
const lineRow = (docId, l, i, S) => ({
  id: uid(), doc_id: docId, seq: i + 1,
  item_id: l.item_id || null, part_no: l.part_no || '', name: l.name || '',
  description: l.description || '', description_ar: l.description_ar || '',
  qty: l.qty === '' || l.qty == null ? 0 : l.qty, uom: l.uom || '',
  rate: l.rate === '' || l.rate == null ? 0 : l.rate,
  vat_rate: l.vat_rate === '' || l.vat_rate == null ? (S.vat_rate || 15) : l.vat_rate,
});

/* ---------------- API ---------------- */
async function api(ctx) {
  const { req, res, url } = ctx;
  const seg = url.pathname.split('/').filter(Boolean).slice(1);    // drop 'api'
  const [resource, id, sub, subId] = seg;
  const method = req.method;
  const user = ctx.sess.user;
  const actor = { id: user.id, email: user.email, name: user.name };

  // a JSON content type on every write blocks cross-site form posts
  if (method !== 'GET' && method !== 'HEAD' && method !== 'DELETE' &&
      !/^application\/json/i.test(req.headers['content-type'] || '')) fail(415, 'Send JSON');

  const can = (p) => !!(ctx.access && ctx.access.perms.includes(p));
  const need = (p) => { if (!can(p)) fail(403, 'Your role does not allow this.'); };
  const needCompany = () => { if (!ctx.company) fail(409, 'No company is selected. Ask an administrator for access to a company.'); };
  const body = () => readJSON(req);

  /* ----- account: always allowed, even before choosing a company ----- */
  if (resource === 'account' && id === 'password' && method === 'POST') {
    const b = await body();
    const { verifyPassword } = require('./lib/platform');
    if (!verifyPassword(b.current || '', user.password_hash)) fail(400, 'Your current password is not right.');
    if (String(b.next || '') === String(b.current || '')) fail(400, 'Choose a password different from the current one.');
    await P.setPassword(user.id, b.next, { actor, keepSession: cookieToken(req) });
    return sendJSON(res, { ok: true });
  }
  if (user.must_change_password === '1' && resource !== 'bootstrap') {
    fail(403, 'Please change your password first.');
  }

  if (resource === 'bootstrap') {
    let settings = {}, counts = {};
    if (ctx.company) {
      settings = await companySettings(ctx.db);
      hideSecrets(settings, can('settings'));
      counts = { items: await ctx.db.count('items'), customers: await ctx.db.count('customers'), docs: await ctx.db.count('docs') };
    }
    return sendJSON(res, {
      app: APP,
      user: P.publicUser(user),
      company: ctx.company ? { id: ctx.company.id, name: ctx.company.name, name_ar: ctx.company.name_ar,
        slug: ctx.company.slug, storage: P.store.describe(ctx.company.db_ref) } : null,
      role: ctx.access ? ctx.access.role : null,
      perms: ctx.access ? ctx.access.perms : (user.is_platform_admin === '1' ? ['platform'] : []),
      companies: await P.companiesFor(user),
      roles: ROLES.map(r => ({ id: r, label: ROLE_LABEL[r], perms: PERMS[r] })),
      storage: { kind: P.store.kind, label: P.store.label },
      settings, counts,
      meta: { entities: ENTITIES, modules: MODULES },
    });
  }

  if (resource === 'session' && id === 'company' && method === 'POST') {
    const b = await body();
    const co = await P.switchCompany(ctx.sess, b.company_id);
    return sendJSON(res, { ok: true, company: { id: co.id, name: co.name } });
  }

  /* ----- platform administration ----- */
  if (resource === 'platform') {
    if (user.is_platform_admin !== '1') fail(403, 'Only platform administrators can do this.');
    return platformApi(ctx, seg.slice(1), actor);
  }

  /* ----- everything below works inside the current company ----- */
  needCompany();
  const db = ctx.db;
  const audit = (action, entity, entityId, summary) => db.insert('audit_log', {
    at: now(), user_id: user.id, user_name: user.name || user.email, action, entity, entity_id: entityId || '', summary: summary || '',
  }).catch(e => console.error('audit failed:', e.message));
  await modules.prepare(db);
  const postDoc = async (docId) => accounts.postDoc(db, await db.get('docs', docId), modules.nextNumber);

  /* ----- modules: leads, CRM, projects, service, purchase, expenses, accounts, attendance ----- */
  if (['e', 'r', 'people', 'tna', 'sec', 'notify'].includes(resource)) {
    const S = await companySettings(db);
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    const proto = (viaProxy(req) && secureFlag(req)) || HOSTED ? 'https' : 'http';
    const c = { db, user, company: ctx.company, P, S, can, need, audit, userName: user.name || user.email, origin: host ? proto + '://' + host : '' };
    const b = method === 'POST' ? await body() : {};
    return sendJSON(res, await modules.handle(c, seg, method, b, url));
  }

  /* ----- demo data: load for a trial, remove before go-live ----- */
  if (resource === 'demo') {
    if (method === 'GET') { need('read'); return sendJSON(res, await demo.status(db)); }
    need('settings');
    const S = await companySettings(db);
    const c = { db, user, company: ctx.company, P, S, can, need, audit, userName: user.name || user.email };
    if (method === 'POST' && id === 'load') return sendJSON(res, await demo.load(c, modules));
    if (method === 'POST' && id === 'remove') return sendJSON(res, await demo.remove(c));
  }

  /* ----- import & export: the whole company database, or one table ----- */
  if (resource === 'data') {
    need('backup');
    const isOwner = ['owner', 'admin'].includes(ctx.access.role);
    if (method === 'GET' && id === 'tables') return sendJSON(res, { tables: await dataio.tableList(db), schema: dataio.fingerprint(), storage: P.store.kind });
    if (method === 'GET' && id === 'export') {
      const secrets = url.searchParams.get('secrets') === '1';
      const passwords = url.searchParams.get('passwords') === '1';
      if (secrets) need('settings');
      if (passwords && user.is_platform_admin !== '1') fail(403, 'Only a platform administrator can export password hashes.');
      const file = await dataio.exportCompany(P, ctx.company, db, { secrets, passwords, appVersion: APP.version });
      await audit('export', 'company', ctx.company.slug, 'Exported the company database (' + file.rows + ' rows' + (secrets ? ', with device passwords' : '') + (passwords ? ', with password hashes' : '') + ')');
      return send(res, 200, JSON.stringify(file), 'application/json; charset=utf-8', { 'cache-control': 'no-store',
        'content-disposition': 'attachment; filename="sop-' + ctx.company.slug + '-export-' + today() + '.json"' });
    }
    if (method === 'GET' && id === 'table' && sub) {
      const name = sub.replace(/\.csv$/, '');
      const template = url.searchParams.get('template') === '1';
      const csv = await dataio.tableCsv(db, name, { empty: template, secrets: can('settings') && url.searchParams.get('secrets') === '1' });
      if (!template) await audit('export', name, '', 'Exported table ' + name + ' as CSV');
      return send(res, 200, csv, 'text/csv; charset=utf-8', { 'cache-control': 'no-store',
        'content-disposition': 'attachment; filename="sop-' + ctx.company.slug + '-' + name + (template ? '-template' : '') + '.csv"' });
    }
    if (method === 'POST') {
      let b;
      try { b = JSON.parse(await readRaw(req, 3e8) || '{}'); } catch (e) { fail(400, 'The request body is not valid JSON'); }
      if (id === 'check') return sendJSON(res, dataio.compare(b.file));
      if (id === 'import') {
        if (!isOwner) fail(403, 'Only an owner or administrator can replace the whole company database.');
        if (b.confirm !== ctx.company.slug) fail(400, 'Type the company short name (' + ctx.company.slug + ') to confirm.');
        const r = await dataio.importCompany(P, ctx.company, db, b.file, { auth: !!b.auth, createUsers: !!b.auth && user.is_platform_admin === '1', actor });
        await audit('import', 'company', ctx.company.slug, 'Imported a company export (' + r.rows + ' rows' + (b.auth ? ', ' + r.auth.linked + ' user role(s)' : '') + ')');
        return sendJSON(res, r);
      }
      if (id === 'table' && sub) {
        need('write');
        if (!isOwner) fail(403, 'Only an owner or administrator can import tables.');
        const r = await dataio.importTableCsv(db, sub, b.csv, b.mode);
        await audit('import', sub, '', 'Imported ' + r.rows + ' row(s) into ' + sub + ' (' + r.mode + ')');
        return sendJSON(res, r);
      }
    }
  }

  if (resource === 'backup' && method === 'GET') {
    need('backup');
    await audit('backup', 'company', ctx.company.slug, 'Downloaded a backup');
    return sendBackup(res, ctx.company);
  }

  /* email set-up: is mail configured on this server, and a test message to the support mailbox */
  if (resource === 'mail') {
    need('settings');
    const mailer = require('./lib/mailer');
    if (method === 'GET') {
      const S = await companySettings(db);
      const cfg = mailer.forCompany(S, ctx.company);
      return sendJSON(res, { configured: !cfg.error, via: cfg.via || null, from: cfg.from || '', problem: cfg.error || '', mode: mailer.mode(S, ctx.company),
        platform: !!cfg.platform, platform_allowed: !!mailer.platformConfig() && (user.is_platform_admin === '1' || mailer.isHome(ctx.company)) });
    }
    if (method === 'POST' && id === 'test') {
      const S = await companySettings(db);
      const to = (await body()).to || outreach.supportAddr(S);
      const r = await mailer.send(db, { to, kind: 'test', by: user.name || user.email, fromName: (S.company_en || 'SOP') + ' Support', subject: 'SOP test email · ' + (S.company_en || ''),
        html: mailer.layout(S, { title: 'Email works', intro: 'This is a test message from SOP. Ticket, quotation and invoice emails will be sent the same way.' }) },
        mailer.forCompany(S, ctx.company));
      return sendJSON(res, { status: r.status, error: r.error, to: r.to_addr });
    }
  }

  if (resource === 'settings') {
    if (method === 'GET') {
      need('read');
      return sendJSON(res, hideSecrets(await companySettings(db), can('settings')));
    }
    need('settings');
    const b = await body();
    const mailer = require('./lib/mailer');
    const before = await companySettings(db);
    // the provider's mail server is not for subscribers unless a platform administrator says so
    if (b.mail_server === 'platform' && mailer.mode(before, ctx.company) !== 'platform' && user.is_platform_admin !== '1') {
      fail(403, 'Only a platform administrator can let a company send through the platform mail server. Set up your own Resend or SMTP account instead.');
    }
    const changed = [];
    await db.tx(async (t) => {
      for (const [k, v] of Object.entries(b)) {
        if (!/^[a-z][a-z0-9_]{0,60}$/.test(k)) continue;
        if ((mailer.SECRET_KEYS.includes(k) || k === 'mt_api_key') && mailer.isMasked(v)) continue;   // shown masked, left unchanged
        await t.upsert('settings', { id: k, value: v == null ? '' : String(v) });
        changed.push(k);
      }
    });
    await audit('update', 'settings', '', 'Changed ' + changed.length + ' setting(s)');
    return sendJSON(res, hideSecrets(await companySettings(db), true));
  }

  if (resource === 'items') {
    if (method === 'GET') { need('read'); return sendJSON(res, (await db.list('items', {}, 'lower("part_no")')).map(slimImage('photo'))); }
    if (method === 'POST') {
      need('write');
      const b = await body();
      if (!String(b.part_no || '').trim() || !String(b.name || '').trim()) fail(400, 'Part number and name are required');
      b.part_no = String(b.part_no).trim();
      const dup = (await db.query('SELECT "id" FROM ' + db.table('items') + ' WHERE lower("part_no") = ?', [b.part_no.toLowerCase()]))
        .find(r => String(r.id) !== String(b.id || ''));
      if (dup) fail(400, 'That part number already exists: ' + b.part_no);
      if (b.description && !b.description_ar) b.description_ar = (await translateText(db, b.description)).ar;
      const row = {
        id: b.id || undefined, part_no: b.part_no, name: String(b.name).trim(), name_ar: b.name_ar,
        description: b.description, description_ar: b.description_ar, uom: b.uom,
        rate: b.rate, vat_rate: b.vat_rate, kind: b.kind || 'item',
        active: b.active === undefined ? true : b.active,
        photo: imageValue(b.photo, 'Photo'),
        created_at: b.created_at || now(), updated_at: now(),
      };
      const newId = await db.upsert('items', row);
      await audit(b.id ? 'update' : 'create', 'item', newId, row.part_no + ' - ' + row.name);
      return sendJSON(res, slimImage('photo')(await db.get('items', newId)));
    }
    if (method === 'DELETE') {
      need('delete');
      const it = await db.get('items', id);
      await db.del('items', id);
      if (it) await audit('delete', 'item', id, it.part_no + ' - ' + it.name);
      return sendJSON(res, { ok: true });
    }
  }

  if (resource === 'customers') {
    if (method === 'GET') { need('read'); return sendJSON(res, (await db.list('customers', {}, 'lower("name")')).map(slimImage('logo'))); }
    if (method === 'POST') {
      need('write');
      const b = await body();
      if (!String(b.name || '').trim()) fail(400, 'Customer name is required');
      const row = {
        id: b.id || undefined, name: String(b.name).trim(), name_ar: b.name_ar,
        address1: b.address1, address2: b.address2, city: b.city, country: b.country,
        trn: b.trn, contact: b.contact, phone: b.phone, email: b.email,
        logo: imageValue(b.logo, 'Logo'),
        created_at: b.created_at || now(), updated_at: now(),
      };
      const newId = await db.upsert('customers', row);
      await audit(b.id ? 'update' : 'create', 'customer', newId, row.name);
      return sendJSON(res, slimImage('logo')(await db.get('customers', newId)));
    }
    if (method === 'DELETE') {
      need('delete');
      const c = await db.get('customers', id);
      try { await db.del('customers', id); }
      catch (e) {
        if (e.kind === 'fk') fail(409, 'This customer has documents, so it cannot be deleted. The documents would lose their Bill To.');
        throw e;
      }
      if (c) await audit('delete', 'customer', id, c.name);
      return sendJSON(res, { ok: true });
    }
  }

  if (resource === 'translate' && method === 'POST') {
    need('write');
    const b = await body();
    if (id === 'test') {
      need('settings');
      const S = await companySettings(db);
      try {
        const out = await mt.translate(S.mt_provider, S.mt_api_key, 'Supply and installation of network switch');
        return sendJSON(res, { ok: true, sample: out });
      } catch (e) { return sendJSON(res, { ok: false, error: String(e.message || e) }); }
    }
    return sendJSON(res, await translateText(db, b.text || ''));
  }

  if (resource === 'retranslate' && method === 'POST') {
    need('settings');
    const items = (await db.list('items')).filter(i => (i.description || '').trim());
    let done = 0, failed = 0, lastError = '';
    for (const it of items) {
      try {
        const r = await translateText(db, it.description);
        if (r.engine === 'dictionary' && r.error) { failed++; lastError = r.error; continue; }
        await db.update('items', it.id, { description_ar: r.ar, updated_at: now() });
        done++;
      } catch (e) { failed++; lastError = String(e.message || e); }
    }
    await audit('update', 'item', '', 'Re-translated ' + done + ' item description(s)');
    return sendJSON(res, { done, failed, total: items.length, error: lastError });
  }

  if (resource === 'glossary') {
    if (method === 'GET') { need('read'); return sendJSON(res, await db.list('glossary', {}, '"en"')); }
    if (method === 'POST') {
      need('write');
      const b = await body();
      if (!b.en || !b.ar) fail(400, 'Both sides are required');
      const key = String(b.en).toLowerCase().trim();
      const ex = await db.find('glossary', { en: key });
      await db.upsert('glossary', { id: ex ? ex.id : undefined, en: key, ar: String(b.ar).trim(), created_at: now() });
      await audit('update', 'glossary', key, key + ' = ' + b.ar);
      return sendJSON(res, { ok: true });
    }
    if (method === 'DELETE') { need('write'); await db.del('glossary', id); return sendJSON(res, { ok: true }); }
  }

  if (resource === 'docs') {
    if (method === 'GET' && !id) {
      need('read');
      const type = url.searchParams.get('type');
      const cust = Object.fromEntries((await db.list('customers')).map(c => [c.id, c.name]));
      let rows = (await db.list('docs', type ? { doc_type: type } : {}, '"created_at" DESC'))
        .map(d => ({ ...d, customer_name: cust[d.customer_id] || '' }));
      const byDoc = {};
      for (const l of await db.list('doc_lines')) (byDoc[l.doc_id] = byDoc[l.doc_id] || []).push(l);
      for (const d of rows) {
        const ls = byDoc[d.id] || [];
        d.total = docsView.totals(ls, d.discount_pct).total;
        d.line_count = ls.length;
      }
      return sendJSON(res, rows);
    }
    if (method === 'GET' && id) {
      need('read');
      const doc = await db.get('docs', id);
      if (!doc) fail(404, 'Not found');
      return sendJSON(res, { doc, lines: await docLines(db, id), customer: await db.get('customers', doc.customer_id) });
    }
    if (method === 'POST') {
      need('write');
      const b = await body();
      const S = await companySettings(db);
      const type = b.doc_type || 'QT';
      if (!DOC_TYPES.includes(type)) fail(400, 'Unknown document type');
      if (b.status && !DOC_STATUS.includes(b.status)) fail(400, 'Unknown status');
      const existing = b.id ? await db.get('docs', b.id) : null;
      if (b.id && !existing) fail(404, 'That document no longer exists');
      const doc = {
        id: existing ? existing.id : uid(),
        doc_type: existing ? existing.doc_type : type,
        number: existing ? existing.number : await nextNumber(db, type, S['series_' + type]),
        doc_date: b.doc_date || today(),
        customer_id: b.customer_id || null,
        subject: b.subject || '', subject_ar: b.subject_ar || '',
        ref_quote: b.ref_quote || '', po_no: b.po_no || '',
        valid_until: b.valid_until || null, due_date: b.due_date || null,
        delivery_days: b.delivery_days || '',
        vat_rate: b.vat_rate || S.vat_rate || '15',
        discount_pct: b.discount_pct || '0',
        notes: b.notes || '', terms: b.terms === undefined ? '' : b.terms,
        status: b.status || 'draft',
        extra_json: keepPortalReply(b.extra || {}, existing),
        created_by: existing ? undefined : (user.name || user.email),
        created_at: existing ? existing.created_at : now(),
        updated_at: now(),
      };
      const incoming = Array.isArray(b.lines) ? b.lines : [];
      await db.tx(async (t) => {
        await t.upsert('docs', doc);
        await t.delWhere('doc_lines', { doc_id: doc.id });
        for (let i = 0; i < incoming.length; i++) {
          const l = incoming[i];
          if (l.item_id && !(await t.get('items', l.item_id))) l.item_id = null;   // item deleted meanwhile
          await t.insert('doc_lines', lineRow(doc.id, l, i, S));
        }
      });
      await postDoc(doc.id);
      await audit(existing ? 'update' : 'create', 'document', doc.id, doc.number + (existing ? ' saved' : ' created'));
      // issued (out of draft) for the first time: the customer is emailed and sees it in the portal
      if (doc.status !== 'draft' && doc.status !== 'cancelled' && (!existing || existing.status === 'draft') && doc.customer_id) {
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
        const oc = { db, S, company: ctx.company, userName: user.name || user.email, origin: host ? ((viaProxy(req) && secureFlag(req)) || HOSTED ? 'https' : 'http') + '://' + host : '' };
        await outreach.docIssued(oc, await db.get('docs', doc.id), docsView.totals(await docLines(db, doc.id), doc.discount_pct).total);
      }
      return sendJSON(res, { ...(await db.get('docs', doc.id)), isNew: !existing });
    }
    if (method === 'DELETE') {
      need('delete');
      const d = await db.get('docs', id);
      await db.del('docs', id);                       // lines go with it (ON DELETE CASCADE)
      await accounts.unpost(db, 'doc', id);
      if (d) await audit('delete', 'document', id, d.number);
      return sendJSON(res, { ok: true });
    }
  }

  if (resource === 'convert' && method === 'POST') {
    need('write');
    const b = await body();
    const src = await db.get('docs', b.from);
    if (!src) fail(404, 'Source document not found');
    const type = b.to;
    if (!DOC_TYPES.includes(type)) fail(400, 'Unknown target type');
    const S = await companySettings(db);
    const srcLines = await docLines(db, src.id);
    const srcExtra = (() => { try { return JSON.parse(src.extra_json || '{}'); } catch (e) { return {}; } })();
    const extra = {};
    if (type === 'RC') {
      extra.against_doc = src.number;
      extra.paid_amount = String(docsView.totals(srcLines, src.discount_pct).total);
      extra.payment_method = 'Bank Transfer';
    }
    if (type === 'DN') extra.delivery_location = srcExtra.delivery_location || '';
    if (type === 'INV' && srcExtra.qr_image) extra.qr_image = srcExtra.qr_image;
    const newId = uid();
    const number = await nextNumber(db, type, S['series_' + type]);
    await db.tx(async (t) => {
      await t.insert('docs', {
        id: newId, doc_type: type, number, doc_date: today(),
        customer_id: src.customer_id || null,
        subject: src.subject, subject_ar: src.subject_ar,
        ref_quote: ['QT', 'PI'].includes(src.doc_type) ? src.number : src.ref_quote,
        po_no: src.po_no,
        valid_until: ['QT', 'PI'].includes(type) ? (src.valid_until || null) : null,
        due_date: null, delivery_days: src.delivery_days,
        vat_rate: src.vat_rate, discount_pct: src.discount_pct,
        notes: '', terms: S['terms_' + type] || S.terms_default || '',
        status: 'draft', extra_json: extra, created_by: user.name || user.email,
        created_at: now(), updated_at: now(),
      });
      if (type !== 'RC') for (let i = 0; i < srcLines.length; i++) await t.insert('doc_lines', lineRow(newId, srcLines[i], i, S));
    });
    await postDoc(newId);
    await audit('create', 'document', newId, number + ' converted from ' + src.number);
    return sendJSON(res, { id: newId, number });
  }

  if (resource === 'duplicate' && method === 'POST') {
    need('write');
    const b = await body();
    const src = await db.get('docs', b.from);
    if (!src) fail(404, 'Document not found');
    const S = await companySettings(db);
    const newId = uid();
    const number = await nextNumber(db, src.doc_type, S['series_' + src.doc_type]);
    const srcLines = await docLines(db, src.id);
    await db.tx(async (t) => {
      await t.insert('docs', { ...src, id: newId, number, doc_date: today(), status: 'draft',
        customer_id: src.customer_id || null, valid_until: src.valid_until || null, due_date: src.due_date || null,
        created_by: user.name || user.email, created_at: now(), updated_at: now() });
      for (let i = 0; i < srcLines.length; i++) await t.insert('doc_lines', lineRow(newId, srcLines[i], i, S));
    });
    await postDoc(newId);
    await audit('create', 'document', newId, number + ' copied from ' + src.number);
    return sendJSON(res, { id: newId, number });
  }

  if (resource === 'audit' && method === 'GET') {
    need('audit');
    const rows = await db.list('audit_log', {}, '"at" DESC');
    return sendJSON(res, rows.slice(0, 500));
  }

  /* ----- the company's team ----- */
  if (resource === 'team') {
    need('team');
    const co = ctx.company;
    const actorIsOwner = ctx.access.role === 'owner';
    const assignable = (role) => {
      if (!ROLES.includes(role)) fail(400, 'Unknown role');
      if (role === 'owner' && !actorIsOwner) fail(403, 'Only an owner can make someone an owner.');
    };
    const memberOrFail = async (uidv) => {
      const m = (await P.companyMembers(co.id)).find(x => x.id === uidv);
      if (!m) fail(404, 'That person is not a member of this company.');
      return m;
    };
    if (method === 'GET' && !id) return sendJSON(res, await P.companyMembers(co.id));
    if (method === 'POST' && !id) {
      const b = await body();
      const role = b.role || 'sales';
      assignable(role);
      let u = await P.findUserByEmail(b.email);
      let temp = '';
      if (!u) {
        temp = b.password ? '' : tempPassword();
        u = await P.createUser({ email: b.email, name: b.name, password: b.password || temp, must_change_password: true }, actor);
      }
      if (await P.store.control.find('memberships', { user_id: u.id, company_id: co.id })) fail(409, u.email + ' is already in this company.');
      await P.setMembership(u.id, co.id, role, actor);
      await audit('grant', 'user', u.id, u.email + ' added as ' + role);
      return sendJSON(res, { ok: true, user: P.publicUser(u), temp_password: temp || undefined });
    }
    if (method === 'POST' && id && sub === 'reset') {
      const m = await memberOrFail(id);
      const elsewhere = (await P.membershipsOf(id)).some(x => x.company_id !== co.id);
      if (m.is_platform_admin || elsewhere) fail(403, 'This person also works in other companies; ask a platform administrator to reset the password.');
      const temp = tempPassword();
      await P.setPassword(id, temp, { mustChange: true, actor });
      await audit('password', 'user', id, 'Password reset for ' + m.email);
      return sendJSON(res, { ok: true, temp_password: temp });
    }
    if (method === 'POST' && id) {
      const m = await memberOrFail(id);
      const b = await body();
      assignable(b.role);
      if (m.role === 'owner' && !actorIsOwner) fail(403, 'Only an owner can change an owner.');
      if (m.role === 'owner' && b.role !== 'owner') {
        const owners = (await P.companyMembers(co.id)).filter(x => x.role === 'owner' && x.id !== id);
        if (!owners.length) fail(400, 'Every company needs at least one owner.');
      }
      await P.setMembership(id, co.id, b.role, actor);
      await audit('grant', 'user', id, m.email + ' is now ' + b.role);
      return sendJSON(res, { ok: true });
    }
    if (method === 'DELETE' && id) {
      const m = await memberOrFail(id);
      if (m.role === 'owner' && !actorIsOwner) fail(403, 'Only an owner can remove an owner.');
      await P.removeMembership(id, co.id, actor);
      await audit('revoke', 'user', id, m.email + ' removed');
      return sendJSON(res, { ok: true });
    }
  }

  fail(404, 'Unknown endpoint');
}

/* ---------------- platform administration API ---------------- */
async function platformApi(ctx, seg, actor) {
  const { req, res } = ctx;
  const [resource, id, sub, subId] = seg;
  const method = req.method;
  const body = () => readJSON(req);

  if (resource === 'info') {
    return sendJSON(res, { storage: { kind: P.store.kind, label: P.store.label }, app: APP });
  }

  if (resource === 'companies') {
    if (method === 'GET' && !id) {
      const list = await P.listCompanies();
      const out = [];
      for (const c of list) out.push({ ...c, stats: await P.companyStats(c) });
      return sendJSON(res, out);
    }
    if (method === 'GET' && id && sub === 'backup') {
      const co = await P.getCompany(id);
      if (!co) fail(404, 'Company not found');
      await P.audit(actor, 'backup', 'company', id, 'Downloaded a backup of ' + co.name, id);
      return sendBackup(res, co);
    }
    if (method === 'POST' && !id) {
      const b = await body();
      const tpl = b.template && b.template.company_id ? {
        company_id: b.template.company_id, settings: !!b.template.settings, items: !!b.template.items,
        customers: !!b.template.customers, glossary: !!b.template.glossary,
      } : null;
      // validate the owner before creating anything
      let owner = null, temp = '';
      const ownerEmail = String(b.owner_email || '').trim();
      if (ownerEmail) owner = await P.findUserByEmail(ownerEmail);
      if (ownerEmail && !owner) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) fail(400, 'The owner email address does not look right.');
        if (b.owner_password && String(b.owner_password).length < 8) fail(400, 'Passwords need at least 8 characters.');
      }
      const co = await P.createCompany({ name: b.name, name_ar: b.name_ar, slug: b.slug, template: tpl }, actor);
      if (ownerEmail) {
        if (!owner) {
          temp = b.owner_password ? '' : tempPassword();
          owner = await P.createUser({ email: ownerEmail, name: b.owner_name, password: b.owner_password || temp, must_change_password: true }, actor);
        }
        await P.setMembership(owner.id, co.id, 'owner', actor);
      }
      return sendJSON(res, { ok: true, company: co, owner: owner ? P.publicUser(owner) : null, temp_password: temp || undefined });
    }
    if (method === 'POST' && id) {
      const b = await body();
      if (b.status && !['active', 'suspended'].includes(b.status)) fail(400, 'Unknown status');
      return sendJSON(res, await P.updateCompany(id, b, actor));
    }
  }

  if (resource === 'users') {
    if (method === 'GET' && !id) return sendJSON(res, await P.listUsers());
    if (method === 'POST' && !id) {
      const b = await body();
      const temp = b.password ? '' : tempPassword();
      const u = await P.createUser({ email: b.email, name: b.name, password: b.password || temp,
        is_platform_admin: !!b.is_platform_admin, must_change_password: true }, actor);
      for (const m of Array.isArray(b.memberships) ? b.memberships : []) {
        if (m && m.company_id && m.role) await P.setMembership(u.id, m.company_id, m.role, actor);
      }
      return sendJSON(res, { ok: true, user: P.publicUser(u), temp_password: temp || undefined });
    }
    if (method === 'POST' && id && sub === 'password') {
      const temp = tempPassword();
      await P.setPassword(id, temp, { mustChange: true, actor });
      return sendJSON(res, { ok: true, temp_password: temp });
    }
    if (method === 'POST' && id && sub === 'memberships') {
      const b = await body();
      if (!(await P.getCompany(b.company_id))) fail(404, 'Company not found');
      await P.setMembership(id, b.company_id, b.role, actor);
      return sendJSON(res, { ok: true });
    }
    if (method === 'DELETE' && id && sub === 'memberships' && subId) {
      await P.removeMembership(id, subId, actor);
      return sendJSON(res, { ok: true });
    }
    if (method === 'POST' && id) {
      const b = await body();
      return sendJSON(res, P.publicUser(await P.updateUser(id, b, actor)));
    }
  }

  if (resource === 'audit' && method === 'GET') {
    const rows = await P.store.control.list('platform_audit', {}, '"at" DESC');
    const names = Object.fromEntries((await P.listCompanies()).map(c => [c.id, c.name]));
    return sendJSON(res, rows.slice(0, 500).map(r => ({ ...r, company_name: names[r.company_id] || '' })));
  }

  fail(404, 'Unknown endpoint');
}

async function sendBackup(res, company) {
  const tmpBase = path.join(os.tmpdir(), 'sop-backup-' + process.pid + '-' + Date.now());
  let out;
  try {
    out = await P.store.snapshot(company.db_ref, tmpBase);
    const buf = fs.readFileSync(out.file);
    const name = 'sop-' + company.slug + '-backup-' + today() + out.ext;
    send(res, 200, buf, 'application/octet-stream', { 'content-disposition': 'attachment; filename="' + name + '"', 'cache-control': 'no-store' });
  } finally {
    if (out) try { fs.rmSync(out.file, { force: true }); } catch (e) {}
  }
}

/* ---------------- static files ---------------- */
async function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
  const file = path.resolve(WEBROOT, rel);
  if (file !== WEBROOT && !file.startsWith(WEBROOT + path.sep)) return send(res, 403, 'Forbidden', 'text/plain');
  try {
    const buf = await fs.promises.readFile(file);
    const ext = path.extname(file);
    send(res, 200, buf, MIME[ext] || 'application/octet-stream',
      { 'cache-control': 'no-cache' });
  } catch (err) { send(res, 404, 'Not found', 'text/plain'); }
}

/* ---------------- attendance terminals (no sign-in: they authenticate by serial or token) ---------------- */
async function findDevice(test) {
  for (const co of await P.listCompanies()) {
    if (co.status !== 'active') continue;
    const db = await P.companyDb(co);
    await modules.prepare(db);
    const dev = (await db.list('attendance_devices')).find(d => d.status === 'active' && test(d, co));
    if (dev) return { co, db, dev };
  }
  return null;
}
async function deviceEndpoint(req, res, url, p) {
  const text = (body, code = 200) => send(res, code, body, 'text/plain; charset=utf-8', { 'cache-control': 'no-store' });
  /* ZKTeco ADMS push protocol */
  if (p.startsWith('/iclock/')) {
    // ADMS identifies a terminal by serial number only: accept it on the office network, never through
    // a public proxy or tunnel (Cloudflare), where anyone who learned a serial number could post punches
    if (viaProxy(req)) return text('Not available through the public address', 403);
    const sn = String(url.searchParams.get('SN') || '').trim();
    const hit = sn ? await findDevice(d => d.protocol === 'zk_adms' && d.serial_no === sn) : null;
    const raw = req.method === 'POST' ? await readRaw(req, 5e6) : '';
    if (!hit) return text('OK');
    if (p === '/iclock/cdata' && req.method === 'GET') {
      await hit.db.update('attendance_devices', hit.dev.id, { last_sync_at: now(), last_sync_result: 'Device connected', updated_at: now() });
      return text(tna.zkOptions(sn));
    }
    if (p === '/iclock/cdata' && req.method === 'POST' && /^ATTLOG$/i.test(url.searchParams.get('table') || '')) {
      const r = await tna.ingest(hit.db, tna.zkParseAttlog(raw), hit.dev, 'device');
      await hit.db.update('attendance_devices', hit.dev.id, { last_sync_at: now(), last_sync_result: 'Pushed ' + r.added + ' new punch(es)', updated_at: now() });
      return text('OK: ' + (r.added + r.skipped));
    }
    return text('OK');
  }
  /* camera / NVR events: POST JSON (or Hikvision XML) to /hook/camera/<push token> */
  if (p.startsWith('/hook/camera/')) {
    const tok = decodeURIComponent(p.split('/')[3] || '');
    if (req.method !== 'POST' || !/^[a-z0-9-]+\.[a-f0-9]{24}$/.test(tok)) return sendJSON(res, { error: 'Not found' }, 404);
    let hit = null;
    for (const co of await P.listCompanies()) {
      if (co.status !== 'active' || co.slug !== tok.split('.')[0]) continue;
      const db = await P.companyDb(co);
      await modules.prepare(db);
      const cam = (await db.list('cameras')).find(cm => cm.status === 'active' && cm.push_token === tok);
      if (cam) hit = { co, db, cam };
    }
    if (!hit) return sendJSON(res, { error: 'Unknown camera token' }, 404);
    const raw = await readRaw(req, 5e6);
    let b = raw;
    if (/^\s*[[{]/.test(raw)) { try { b = JSON.parse(raw); } catch (e) { return sendJSON(res, { error: 'Send JSON or event XML' }, 400); } }
    const out = [];
    for (const ev of sec.parseWebhook(b)) {
      const row = await sec.ingestEvent(hit.db, hit.cam, ev, { nextNumber: modules.nextNumber, by: 'device' });
      if (row) out.push({ id: row.id, category: row.category, attendance: row.attendance || undefined, automations: row.automations || undefined });
    }
    await hit.db.update('cameras', hit.cam.id, { last_seen_at: now(), last_result: 'Pushed ' + out.length + ' event(s)', updated_at: now() });
    return sendJSON(res, { ok: true, stored: out.length, events: out });
  }
  /* generic webhook: POST JSON to /hook/attendance/<push token> */
  const token = decodeURIComponent(p.split('/')[3] || '');
  if (req.method !== 'POST' || !/^[a-z0-9-]+\.[a-f0-9]{24}$/.test(token)) return sendJSON(res, { error: 'Not found' }, 404);
  const slug = token.split('.')[0];
  const hit = await findDevice((d, co) => co.slug === slug && d.push_token === token);
  if (!hit) return sendJSON(res, { error: 'Unknown device token' }, 404);
  let b;
  try { b = JSON.parse(await readRaw(req, 5e6) || '{}'); } catch (e) { return sendJSON(res, { error: 'Send JSON' }, 400); }
  const r = await tna.ingest(hit.db, tna.parseWebhook(b), hit.dev, 'device');
  await hit.db.update('attendance_devices', hit.dev.id, { last_sync_at: now(), last_sync_result: 'Pushed ' + r.added + ' new punch(es)', updated_at: now() });
  return sendJSON(res, { ok: true, ...r });
}

/* pull Dahua terminals every N minutes (Settings → tna_auto_sync_min, 0 = off) */
let syncing = false;
async function autoSync() {
  if (syncing || !P) return;
  syncing = true;
  try {
    for (const co of await P.listCompanies()) {
      if (co.status !== 'active') continue;
      const db = await P.companyDb(co);
      const every = Number(((await db.get('settings', 'tna_auto_sync_min')) || {}).value || 0);
      if (!every) continue;
      for (const d of await db.list('attendance_devices')) {
        if (d.status !== 'active' || d.protocol !== 'dahua_http') continue;
        if (d.last_sync_at && Date.now() - Date.parse(d.last_sync_at) < every * 60e3) continue;
        try { await tna.syncDevice(db, d); } catch (e) { console.error('  attendance sync ' + co.slug + '/' + d.name + ': ' + e.message); }
      }
    }
  } catch (e) { console.error('  attendance sync: ' + e.message); }
  finally { syncing = false; }
}

/* keep one live event stream open per camera that reports events */
async function cameraListeners() {
  if (!P) return;
  try {
    const list = [];
    for (const co of await P.listCompanies()) {
      if (co.status !== 'active') continue;
      const db = await P.companyDb(co);
      await modules.prepare(db);
      list.push({ co, db });
    }
    await sec.syncListeners(list, () => ({ nextNumber: modules.nextNumber, by: 'camera' }), (m) => console.error(m));
    await intercom.sync(list, (m) => console.error(m));
  } catch (e) { console.error('  camera events: ' + e.message); }
}

function portalHelpers() {
  return { P, send, sendHTML, sendJSON, redirect, escH, clientIp, secureFlag, companySettings, throttled, noteFailure,
    clearFailures: (k) => failures.delete(k),
    readJSON: async (req, limit) => { const raw = await readRaw(req, limit); try { return raw ? JSON.parse(raw) : {}; } catch (e) { throw new DbError('That request could not be read.', 400); } } };
}

const PUBLIC_PREFIX = ['/brand/'];
const PUBLIC_EXACT = new Set(['/login', '/logout', '/setup', '/favicon.ico']);

/* ---------------- request handling ---------------- */
async function handleRequest(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const rewritten = url.searchParams.get('__path');           // Vercel rewrite
  if (rewritten !== null) {
    url.searchParams.delete('__path');
    url.pathname = rewritten.startsWith('/') ? rewritten : '/' + rewritten;
  }
  const p = url.pathname;
  try {
    if (startError) {
      return sendHTML(res, '<h1>SOP is not configured</h1><p>' + escH(startError.message) + '</p>', 503);
    }
    if (p === '/favicon.ico') return redirect(res, '/brand/sop-mark.svg?v=2');
    if (PUBLIC_PREFIX.some(x => p.startsWith(x))) return serveStatic(res, p);
    if (p === '/doc.css' || p === '/paginate.js') return serveStatic(res, p);   // print pages in the customer portal use them too
    if (p.startsWith('/iclock/') || p.startsWith('/hook/attendance/') || p.startsWith('/hook/camera/')) return await deviceEndpoint(req, res, url, p);
    /* the customer portal and the wall display sign in their own way (or not at all) */
    if (p === '/portal' || p.startsWith('/portal/')) {
      const asset = /^\/portal\/assets\/(portal\.js|portal\.css|sightline\.js|sightline\.css|wall\.js)$/.exec(p);
      if (asset) return serveStatic(res, '/' + asset[1]);
      try { return await portal.handle(req, res, url, portalHelpers()); }
      catch (e) { if (res.headersSent) return res.end(); return sendJSON(res, { error: String(e.message || e) }, e.status || 500); }
    }
    if (p.startsWith('/wall/')) return await portal.wall(req, res, url, portalHelpers());

    /* first run */
    if (await P.needsSetup()) {
      const token = process.env.SOP_SETUP_TOKEN || '';
      const allowed = (!HOSTED && isLoopback(req)) || (token && (url.searchParams.get('token') === token));
      if (p.startsWith('/api/')) return sendJSON(res, { error: 'Setup needed' }, 401);
      if (p !== '/setup') return redirect(res, '/setup' + (url.searchParams.get('token') ? '?token=' + encodeURIComponent(url.searchParams.get('token')) : ''));
      const tokenField = token ? `<input type="hidden" name="token" value="${escH(url.searchParams.get('token') || '')}">` : '';
      if (req.method === 'POST') {
        const f = await readForm(req);
        const ok = (!HOSTED && isLoopback(req)) || (token && f.token === token);
        if (!ok) return sendHTML(res, SETUP_BLOCKED, 403);
        try {
          await P.setup({ name: f.name, email: f.email, password: f.password, companyName: f.company });
          const L = await P.login(f.email, f.password, { ip: clientIp(req), ua: req.headers['user-agent'] });
          return redirect(res, '/', { 'set-cookie': setCookie(req, L.token) });
        } catch (e) {
          return sendHTML(res, SETUP_PAGE(e.message, f, tokenField), 400);
        }
      }
      return sendHTML(res, allowed ? SETUP_PAGE('', {}, tokenField) : SETUP_BLOCKED, allowed ? 200 : 403);
    }
    if (p === '/setup') return redirect(res, '/');

    if (p === '/login') {
      if (req.method === 'POST') {
        const ip = clientIp(req);
        const f = await readForm(req);
        if (throttled(ip)) return sendHTML(res, LOGIN_PAGE('Too many attempts. Wait 15 minutes and try again.', f.email), 429);
        const L = await P.login(f.email, f.password, { ip, ua: req.headers['user-agent'] });
        if (L) { failures.delete(ip); return redirect(res, '/', { 'set-cookie': setCookie(req, L.token) }); }
        noteFailure(ip);
        await new Promise(r => setTimeout(r, 600));
        return sendHTML(res, LOGIN_PAGE('That email and password do not match.', f.email), 401);
      }
      return sendHTML(res, LOGIN_PAGE(''));
    }
    if (p === '/logout') {
      await P.logout(cookieToken(req));
      return redirect(res, '/login', { 'set-cookie': clearCookie(req) });
    }

    /* signed-in from here on */
    const sess = await P.session(cookieToken(req));
    if (!sess) {
      if (p.startsWith('/api/')) return sendJSON(res, { error: 'Not signed in' }, 401);
      return redirect(res, '/login', { 'set-cookie': clearCookie(req) });
    }
    const ctx = { req, res, url, sess, company: sess.company, access: sess.access, db: null };
    if (ctx.company) ctx.db = await P.companyDb(ctx.company);

    if (p.startsWith('/api/')) return await api(ctx);

    if (p === '/files/logo') {
      if (!ctx.db) return send(res, 404, 'Not found', 'text/plain');
      const v = (await ctx.db.get('settings', 'logo_image') || {}).value || '';
      const m = /^data:(image\/(?:png|jpeg|gif|webp|svg\+xml));base64,(.+)$/.exec(v);
      if (!m) return send(res, 404, 'Not found', 'text/plain');
      return send(res, 200, Buffer.from(m[2], 'base64'), m[1], { 'cache-control': 'private, max-age=86400',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
    }

    /* a record's logo or photo: customers.logo, items.photo, or any image field of a module record */
    const im = /^\/files\/img\/([a-z_]+)\/([0-9a-f-]{36})\/([a-z_]+)$/.exec(p);
    if (im) {
      if (!ctx.db || !ctx.access) return send(res, 404, 'Not found', 'text/plain');
      const [, table, rid, field] = im;
      const core = { customers: 'logo', items: 'photo' };
      let perm;
      if (core[table]) { if (core[table] !== field) return send(res, 404, 'Not found', 'text/plain'); perm = 'read'; }
      else {
        const e = modules.ENTITIES[table];
        if (!e || !e.fields.some(f => f.name === field && f.type === 'image')) return send(res, 404, 'Not found', 'text/plain');
        perm = (e.perm && e.perm.read) || 'read';
        await modules.prepare(ctx.db);
      }
      if (!ctx.access.perms.includes(perm)) return send(res, 403, 'No access', 'text/plain');
      const row = await ctx.db.get(table, rid);
      const m = row && /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/.exec(String(row[field] || ''));
      if (!m) return send(res, 404, 'No picture', 'text/plain');
      return send(res, 200, Buffer.from(m[2], 'base64'), m[1], { 'cache-control': 'private, max-age=604800',
        'content-security-policy': "default-src 'none'", 'x-content-type-options': 'nosniff' });
    }

    /* live view: one still frame from a camera, fetched by the server (the camera's password never reaches the browser) */
    if (/^\/cam\/[0-9a-f-]{36}\/snapshot$/.test(p)) {
      if (!ctx.db || !ctx.access || !ctx.access.perms.includes('security')) return send(res, 403, 'No access', 'text/plain');
      await modules.prepare(ctx.db);
      const cam = await ctx.db.get('cameras', p.split('/')[2]);
      if (!cam) return send(res, 404, 'Not found', 'text/plain');
      try {
        const shot = streams.lastFrame(ctx.company.slug, cam.id) || await sec.snapshot(cam);
        return send(res, 200, shot.body, shot.type, { 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
      } catch (e) {
        return send(res, 502, Buffer.from(sec.demoFrame({ ...cam, name: cam.name + ' · offline: ' + String(e.message).slice(0, 60) })), 'image/svg+xml', { 'cache-control': 'no-store', 'x-camera-error': encodeURIComponent(String(e.message).slice(0, 200)) });
      }
    }

    /* live video: /cam/<id>/live.mp4 (camera's H.264/H.265 via FFmpeg) or /cam/<id>/live.mjpg (camera's MJPEG);
       ?q=main|sub, &tx=1 converts H.265 to H.264 */
    if (/^\/cam\/[0-9a-f-]{36}\/live\.(mp4|mjpg)$/.test(p)) {
      if (!ctx.db || !ctx.access || !ctx.access.perms.includes('security')) return send(res, 403, 'No access', 'text/plain');
      await modules.prepare(ctx.db);
      const cam = await ctx.db.get('cameras', p.split('/')[2]);
      if (!cam) return send(res, 404, 'Not found', 'text/plain');
      if (cam.status !== 'active') return send(res, 409, 'This camera is switched off in SOP.', 'text/plain');
      const kind = p.endsWith('.mp4') ? 'video' : 'mjpeg';
      try {
        return await streams.serve(req, res, ctx.company.slug, cam, kind, url.searchParams.get('q'), url.searchParams.get('tx') === '1' || cam.transcode === 'always');
      } catch (e) {
        if (!res.headersSent) return send(res, e.status || 502, String(e.message).slice(0, 300), 'text/plain');
        return res.end();
      }
    }

    /* intercom audio: the call's sound to the browser (streamed), the browser's microphone to the call (small posts) */
    const ca = /^\/call\/([0-9a-f-]{36})\/(audio|mic)$/.exec(p);
    if (ca) {
      if (!ctx.db || !ctx.access || !ctx.access.perms.includes('security')) return send(res, 403, 'No access', 'text/plain');
      try {
        if (ca[2] === 'audio' && req.method === 'GET') return intercom.listen(ctx.company.slug, ca[1], req, res);
        if (ca[2] === 'mic' && req.method === 'POST') {
          const chunks = []; let size = 0;
          for await (const ch of req) { size += ch.length; if (size > 65536) return send(res, 413, 'Too much audio at once', 'text/plain'); chunks.push(ch); }
          return sendJSON(res, intercom.mic(ctx.company.slug, ca[1], Buffer.concat(chunks)));
        }
        return send(res, 405, 'Method not allowed', 'text/plain');
      } catch (e) { return send(res, e.status || 500, String(e.message), 'text/plain'); }
    }

    if (p.startsWith('/print/')) {
      if (!ctx.db || !ctx.access || !ctx.access.perms.includes('read')) return sendHTML(res, '<h1>No access</h1>', 403);
      const [, , entity, rid] = p.split('/');
      const html = await printView.render(ctx.db, entity, rid, await companySettings(ctx.db));
      if (!html) return sendHTML(res, '<h1>Not found</h1><p>It may belong to another company - switch company and try again.</p>', 404);
      // a work order sheet printed to take to the site: the tracker shows it as "printed, not entered" until the visit is entered
      if (entity === 'work_orders' && rid !== 'blank' && url.searchParams.get('print') === '1' && ctx.access.perms.includes('write')) {
        const wo = await ctx.db.get('work_orders', rid);
        if (wo) await ctx.db.update('work_orders', rid, { printed_at: wo.printed_at || new Date().toISOString(), print_count: (Number(wo.print_count) || 0) + 1 });
      }
      return sendHTML(res, html);
    }

    if (p.startsWith('/doc/')) {
      if (!ctx.db || !ctx.access || !ctx.access.perms.includes('read')) return sendHTML(res, '<h1>No access</h1>', 403);
      const docId = p.split('/')[2];
      const doc = await ctx.db.get('docs', docId);
      if (!doc) return sendHTML(res, '<h1>Document not found</h1><p>It may belong to another company - switch company and try again.</p>', 404);
      return sendHTML(res, docsView.render(doc, await docLines(ctx.db, docId),
        doc.customer_id ? await ctx.db.get('customers', doc.customer_id) : null, await companySettings(ctx.db)));
    }
    return await serveStatic(res, p);
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    if (res.headersSent) { if (!res.writableEnded) res.end(); return; }
    if (p.startsWith('/api/')) return sendJSON(res, { error: String(e && e.message || e) }, status);
    return sendHTML(res, '<h1>Something went wrong</h1><p>' + escH(e.message) + '</p>', status);
  }
}

/* ---------------- start ---------------- */
let ready = null;
function prepare() {
  if (!ready) {
    ready = (async () => {
      if (startError) return;
      await P.init();
      if (await P.bootstrapFromEnv(process.env)) console.log('  Created the first administrator from SOP_ADMIN_EMAIL.');
      await P.purgeSessions().catch(() => {});
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

const handler = async (req, res) => {
  try { await prepare(); }
  catch (e) {
    console.error(e);
    // where it tried to connect, never the password: helps spot an outdated DATABASE_URL
    let where = '';
    try {
      const u = new URL((process.env.DATABASE_URL || '').trim());
      where = '\nTried: ' + decodeURIComponent(u.username) + ' @ ' + u.hostname + ':' + (u.port || '5432') +
        (process.env.VERCEL_GIT_COMMIT_SHA ? '\nDeployment: ' + process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7) : '');
    } catch (x) {}
    return send(res, 503, 'Database not reachable: ' + (e && e.message || e) + where, 'text/plain; charset=utf-8');
  }
  return handleRequest(req, res);
};

function lanAddresses() {
  const out = [];
  for (const [name, nets] of Object.entries(os.networkInterfaces())) {
    for (const n of nets || []) if (n.family === 'IPv4' && !n.internal) out.push({ name, address: n.address });
  }
  return out;
}

if (require.main === module) {
  const BIND = process.env.BIND || '0.0.0.0';
  const stamp = () => new Date().toISOString();
  /* A failed background job (camera poll, terminal sync, a dropped database
     call) is logged and the server keeps running. A truly unexpected error
     ends the process so tools\supervise.ps1 starts a clean one within seconds. */
  process.on('unhandledRejection', (e) => console.error(stamp() + '  background error: ' + (e && e.stack || e)));
  process.on('uncaughtException', (e) => { console.error(stamp() + '  fatal error, restarting: ' + (e && e.stack || e)); process.exit(1); });
  prepare().then(async () => {
    if (startError) throw startError;
    const server = http.createServer(handler);
    server.listen(PORT, BIND, async () => {
      console.log('');
      console.log('  SOP  ·  a Fabulouzz Product  ·  v' + APP.version);
      console.log('  ------------------------------------------------------------------');
      console.log('  On this computer : http://localhost:' + PORT);
      if (BIND !== '127.0.0.1') {
        for (const a of lanAddresses()) console.log('  On the network   : http://' + a.address + ':' + PORT + '   (' + a.name + ')');
      }
      console.log('  Storage          : ' + P.store.kind + '  ' + P.store.label);
      const cos = await P.listCompanies();
      console.log('  Companies        : ' + (cos.length ? cos.map(c => c.name).join(', ') : 'none yet'));
      if (await P.needsSetup()) console.log('  First run        : open http://localhost:' + PORT + '/setup on this computer');
      console.log('  Terminals        : ZKTeco push -> http://<this-server>:' + PORT + '/iclock/   ·   webhook -> /hook/attendance/<token>');
      const ff = streams.ffmpeg();
      console.log('  Live video       : ' + (ff ? 'FFmpeg ' + ff.version + ' (full-motion H.264 / H.265)' : 'FFmpeg not found: MJPEG and still pictures (put ffmpeg.exe in tools\\ffmpeg\\ or set SOP_FFMPEG)'));
      console.log('  Started          : ' + new Date().toString());
      console.log('  Stop             : Ctrl + C');
      setInterval(autoSync, 60e3).unref();
      setTimeout(cameraListeners, 3000).unref();
      setInterval(cameraListeners, 60e3).unref();
      console.log('');
    });
  }).catch((e) => { console.error('\n  Could not start: ' + (e && e.message || e) + '\n'); process.exit(1); });
}

module.exports = handler;
module.exports.handler = handler;
module.exports.platform = () => P;
