'use strict';
/* End-to-end test over HTTP against a throwaway data folder.
     node test/api-test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sop-api-'));
process.env.SOP_DATA_DIR = dir;
delete process.env.DATABASE_URL;
const PG = process.argv[2] === 'pglite';
let handler;

const server = http.createServer((q, s) => handler(q, s));

function client(base) {
  let cookie = '';
  const req = async (method, p, body, form) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    let payload;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(base + p, { method, headers, body: payload, redirect: 'manual' });
    const sc = r.headers.get('set-cookie');
    if (sc) { const m = /sop_session=([^;]*)/.exec(sc); if (m) cookie = m[1] ? 'sop_session=' + m[1] : ''; }
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, data, headers: r.headers };
  };
  return {
    get: (p) => req('GET', p),
    post: (p, b) => req('POST', p, b === undefined ? {} : b),
    del: (p) => req('DELETE', p),
    form: (p, f) => req('POST', p, undefined, f),
    signIn: async (email, password) => {
      const r = await req('POST', '/login', undefined, { email, password });
      assert.strictEqual(r.status, 302, 'sign-in for ' + email + ' failed with ' + r.status);
    },
  };
}
const ok = (r, what) => { assert.ok(r.status < 300, what + ': ' + r.status + ' ' + JSON.stringify(r.data && r.data.error || '')); return r.data; };

server.listen(0, '127.0.0.1', async () => {
  if (PG) global.__sopTestPool = await require('./pglite-pool')();
  handler = require('../server');
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const admin = client(base);

    // first run goes to setup; setup creates the admin and the Fabulouzz Technologies database
    let r = await admin.get('/');
    assert.strictEqual(r.status, 302); assert.strictEqual(r.headers.get('location'), '/setup');
    r = await admin.form('/setup', { name: 'Platform Admin', email: 'admin@fabulouzz.test', password: 'admin-pass-123', company: 'Fabulouzz Technologies' });
    assert.strictEqual(r.status, 302);
    let boot = ok(await admin.get('/api/bootstrap'), 'bootstrap');
    assert.strictEqual(boot.company.name, 'Fabulouzz Technologies');
    assert.ok(boot.perms.includes('platform'));
    assert.strictEqual(boot.settings.logo_image, '/brand/fabulouzz-technologies.png');
    const fabId = boot.company.id;
    assert.strictEqual((await admin.get('/setup')).status, 302, 'setup is closed afterwards');

    // documents, as in Phase 1
    const cust = ok(await admin.post('/api/customers', { name: 'Gulf Builders', city: 'Jeddah', trn: '300000000000003' }), 'customer');
    const item = ok(await admin.post('/api/items', { part_no: 'CAM-8MP', name: 'IP Camera', description: 'Network camera 8MP', rate: '450', vat_rate: '15' }), 'item');
    assert.ok(item.description_ar, 'Arabic description auto-filled');
    assert.strictEqual((await admin.post('/api/items', { part_no: 'cam-8mp', name: 'dup' })).status, 400);
    const qt = ok(await admin.post('/api/docs', { doc_type: 'QT', customer_id: cust.id, subject: 'Villa CCTV', valid_until: '2027-01-10',
      lines: [{ item_id: item.id, part_no: 'CAM-8MP', name: 'IP Camera', description: 'Network camera 8MP', qty: 4, rate: 450, vat_rate: 15 },
              { part_no: 'SRV-1', name: 'Installation', qty: 1, rate: '', vat_rate: '' }] }), 'quotation');
    assert.match(qt.number, /^QT\/\d\d\/0001$/);
    const full = ok(await admin.get('/api/docs/' + qt.id), 'doc');
    assert.strictEqual(full.lines.length, 2);
    assert.strictEqual(full.lines[1].rate, '0');
    const list = ok(await admin.get('/api/docs'), 'docs');
    assert.strictEqual(list[0].total, 2070);
    const inv = ok(await admin.post('/api/convert', { from: qt.id, to: 'INV' }), 'convert');
    assert.match(inv.number, /^INV\/\d\d\/0001$/);
    const rc = ok(await admin.post('/api/convert', { from: inv.id, to: 'RC' }), 'receipt');
    const dup = ok(await admin.post('/api/duplicate', { from: qt.id }), 'duplicate');
    assert.match(dup.number, /0002$/);
    const page = await admin.get('/doc/' + qt.id);
    assert.strictEqual(page.status, 200);
    const html = page.data.toString();
    assert.ok(html.includes(qt.number) && html.includes('/brand/fabulouzz-technologies.png') && html.includes('--red:#1E8F2A'));
    ok(await admin.get('/doc/' + rc.id), 'receipt prints');
    assert.strictEqual((await admin.del('/api/customers/' + cust.id)).status, 409, 'customer with documents is protected');

    // customer logo and item photo: stored once, lists carry only a version stamp, the picture has its own cached URL
    const logoBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const logoUrl = 'data:image/png;base64,' + logoBytes.toString('base64');
    let lc = ok(await admin.post('/api/customers', { id: cust.id, name: 'Gulf Builders', city: 'Jeddah', logo: logoUrl }), 'customer logo');
    assert.ok(lc.logo_v && lc.logo === undefined, 'saved customer comes back with a stamp, not the picture');
    let clist = ok(await admin.get('/api/customers'), 'customers');
    const withLogo = clist.find(c => c.id === cust.id);
    assert.ok(withLogo.logo_v && !('logo' in withLogo), 'list carries no picture data');
    r = await admin.get('/files/img/customers/' + cust.id + '/logo');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get('content-type'), 'image/png');
    assert.ok(Buffer.compare(r.data, logoBytes) === 0, 'logo bytes served back');
    ok(await admin.post('/api/customers', { id: cust.id, name: 'Gulf Builders', city: 'Jeddah' }), 'save without logo field');
    assert.strictEqual((await admin.get('/files/img/customers/' + cust.id + '/logo')).status, 200, 'saving without the field keeps the logo');
    assert.strictEqual((await admin.post('/api/customers', { name: 'X', logo: 'data:text/html;base64,PGI+' })).status, 400, 'non-image rejected');
    assert.strictEqual((await admin.post('/api/customers', { name: 'X', logo: 'javascript:alert(1)' })).status, 400, 'script URL rejected');
    ok(await admin.post('/api/items', { id: item.id, part_no: 'CAM-8MP', name: 'IP Camera', rate: '450', vat_rate: '15', photo: logoUrl }), 'item photo');
    assert.ok(ok(await admin.get('/api/items'), 'items').find(i => i.id === item.id).photo_v, 'item list has photo stamp');
    assert.strictEqual((await admin.get('/files/img/items/' + item.id + '/photo')).status, 200);
    assert.strictEqual((await admin.get('/files/img/items/' + item.id + '/logo')).status, 404, 'only the known picture field');
    assert.strictEqual((await admin.get('/files/img/users/' + item.id + '/photo')).status, 404, 'other tables are not served');
    ok(await admin.post('/api/customers', { id: cust.id, name: 'Gulf Builders', city: 'Jeddah', logo: '' }), 'remove logo');
    assert.strictEqual((await admin.get('/files/img/customers/' + cust.id + '/logo')).status, 404, 'logo removed');
    assert.strictEqual(ok(await admin.get('/api/customers'), 'customers').find(c => c.id === cust.id).logo_v, '');
    ok(await admin.post('/api/customers', { id: cust.id, name: 'Gulf Builders', city: 'Jeddah', logo: logoUrl }), 'logo back');

    // settings: an uploaded logo is served per company
    const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    ok(await admin.post('/api/settings', { logo_image: png, doc_title_color: '#123456',
      support_email: 'support@home.test', mail_server: 'resend', mail_from: 'Home <support@home.test>', mail_resend_key: 're_home_secret_WXYZ' }), 'settings');
    r = await admin.get('/files/logo');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get('content-type'), 'image/png');
    assert.ok((await admin.get('/doc/' + qt.id)).data.toString().includes('/files/logo?v='));

    // a second company database, set up from the first; new owner with a temporary password
    const made = ok(await admin.post('/api/platform/companies', { name: 'Acme Trading Est.', slug: 'acme',
      template: { company_id: fabId, settings: true, items: true, glossary: true }, owner_email: 'owner@acme.test', owner_name: 'Olive' }), 'create company');
    assert.ok(made.temp_password);
    const acmeId = made.company.id;
    assert.strictEqual((await admin.post('/api/platform/companies', { name: 'Acme again', slug: 'acme' })).status, 409);
    const cos = ok(await admin.get('/api/platform/companies'), 'companies');
    const acme = cos.find(c => c.id === acmeId);
    assert.strictEqual(acme.stats.items, 1); assert.strictEqual(acme.stats.docs, 0);
    if (!PG) assert.ok(fs.existsSync(path.join(dir, 'companies', 'acme.db')), 'separate database file');
    else assert.strictEqual(acme.stats.storage, 'schema sop_co_acme', 'separate schema');

    // the owner must change the temporary password first
    const owner = client(base);
    await owner.signIn('owner@acme.test', made.temp_password);
    boot = ok(await owner.get('/api/bootstrap'), 'owner bootstrap');
    assert.strictEqual(boot.user.must_change_password, true);
    assert.strictEqual((await owner.get('/api/docs')).status, 403);
    ok(await owner.post('/api/account/password', { current: made.temp_password, next: 'owner-pass-456' }), 'change password');
    boot = ok(await owner.get('/api/bootstrap'), 'owner bootstrap 2');
    assert.strictEqual(boot.company.name, 'Acme Trading Est.');
    assert.deepStrictEqual(boot.companies.map(c => c.name), ['Acme Trading Est.']);
    assert.strictEqual(boot.settings.company_en, 'Acme Trading Est.');
    assert.strictEqual(boot.settings.logo_image, '', 'identity (logo) not copied');
    assert.strictEqual(boot.settings.doc_title_color, '#123456', 'branding colours copied');
    for (const k of ['support_email', 'mail_server', 'mail_from', 'mail_resend_key']) assert.strictEqual(boot.settings[k] || '', '', k + ' (own mail account) not copied');
    const am = ok(await owner.get('/api/mail'), 'acme mail');
    assert.ok(!am.configured && am.mode === '' && !am.platform_allowed, 'a subscriber has no mail server until it sets its own: ' + JSON.stringify(am));
    assert.strictEqual((await owner.post('/api/settings', { mail_server: 'platform' })).status, 403, 'only a platform admin can grant the platform mail server');
    ok(await admin.post('/api/settings', { mail_server: '', mail_resend_key: '' }), 'home mail off again');
    assert.strictEqual(ok(await owner.get('/api/docs'), 'acme docs').length, 0, 'documents are isolated');
    assert.strictEqual((await owner.post('/api/session/company', { company_id: fabId })).status, 403, 'no access to Fabulouzz');
    assert.strictEqual((await owner.get('/doc/' + qt.id)).status, 404, 'cannot print another company\'s document');
    assert.strictEqual((await owner.get('/files/img/customers/' + cust.id + '/logo')).status, 404, 'cannot load another company\'s customer logo');
    assert.strictEqual((await owner.get('/api/platform/companies')).status, 403);
    const acmeQt = ok(await owner.post('/api/docs', { doc_type: 'QT', lines: [] }), 'acme quotation');
    assert.match(acmeQt.number, /0001$/, 'numbering is per company');

    // the owner adds a sales person; sales can write but not delete or change settings
    const added = ok(await owner.post('/api/team', { email: 'sam@acme.test', name: 'Sam', role: 'sales' }), 'add member');
    const sales = client(base);
    await sales.signIn('sam@acme.test', added.temp_password);
    ok(await sales.post('/api/account/password', { current: added.temp_password, next: 'sales-pass-789' }), 'sales password');
    ok(await sales.post('/api/customers', { name: 'Walk-in' }), 'sales can add customers');
    assert.strictEqual((await sales.del('/api/docs/' + acmeQt.id)).status, 403, 'sales cannot delete');
    assert.strictEqual((await sales.post('/api/settings', { vat_rate: '5' })).status, 403, 'sales cannot change settings');
    assert.strictEqual((await sales.get('/api/team')).status, 403);
    assert.strictEqual((await sales.get('/api/backup')).status, 403);
    assert.strictEqual((await owner.post('/api/team/' + added.user.id, { role: 'viewer' })).status, 200);
    assert.strictEqual((await sales.post('/api/customers', { name: 'Blocked' })).status, 403, 'viewer is read-only');
    assert.strictEqual((await owner.del('/api/team/' + boot.user.id)).status, 400, 'last owner cannot be removed');

    // backups are the company's own database
    r = await owner.get('/api/backup');
    assert.strictEqual(r.status, 200);
    if (!PG) assert.strictEqual(r.data.slice(0, 15).toString(), 'SQLite format 3');
    else assert.strictEqual(JSON.parse(r.data.toString()).tables.docs.length, 1, 'JSON export of the company');
    assert.match(r.headers.get('content-disposition'), /sop-acme-backup/);

    // suspending a company locks its members out; the admin still gets in
    ok(await admin.post('/api/platform/companies/' + acmeId, { status: 'suspended' }), 'suspend');
    boot = ok(await sales.get('/api/bootstrap'), 'suspended bootstrap');
    assert.strictEqual(boot.company, null);
    ok(await admin.post('/api/session/company', { company_id: acmeId }), 'admin opens suspended company');
    ok(await admin.post('/api/platform/companies/' + acmeId, { status: 'active' }), 'reactivate');

    // audit trails
    const log = ok(await owner.get('/api/audit'), 'company log');
    assert.ok(log.some(e => e.summary.includes('sam@acme.test')));
    const plog = ok(await admin.get('/api/platform/audit'), 'platform log');
    assert.ok(plog.some(e => e.summary.includes('Acme Trading')));

    // security basics
    assert.strictEqual((await client(base).get('/api/docs')).status, 401);
    assert.strictEqual((await client(base).get('/')).status, 302);
    const bad = await fetch(base + '/api/customers', { method: 'POST', headers: { cookie: 'x=1', 'content-type': 'text/plain' }, body: '{}' });
    assert.strictEqual(bad.status, 401);
    r = await client(base).form('/login', { email: 'admin@fabulouzz.test', password: 'nope' });
    assert.strictEqual(r.status, 401);
    ok(await admin.get('/logout').then(x => ({ status: 200, data: x.data })), 'logout');
    assert.strictEqual((await admin.get('/api/bootstrap')).status, 401, 'signed out');

    console.log('all API checks passed (' + (PG ? 'postgres' : 'sqlite') + ')');
    console.log('data dir:', dir);
    server.close(); process.exit(0);
  } catch (e) {
    console.error(e); server.close(); process.exit(1);
  }
});
