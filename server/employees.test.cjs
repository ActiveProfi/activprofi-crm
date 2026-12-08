const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {openDatabase, migrate} = require('./db.cjs');
const {createAdmin} = require('./bootstrap.cjs');
const store = require('./store.cjs');
const {hashPassword} = require('./passwords.cjs');
const {start} = require('./app.cjs');

const browser = {'X-Requested-With': 'ActivProfi'};
function request(port, method, pathname, {body, cookie} = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({hostname: '127.0.0.1', port, path: pathname, method, headers: {'Content-Type': 'application/json', ...browser, ...(cookie ? {Cookie: cookie} : {}), ...(data ? {'Content-Length': data.length} : {})}}, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { let json; try { json = JSON.parse(Buffer.concat(chunks).toString()); } catch { json = {}; } resolve({status: res.statusCode, json, cookie: (res.headers['set-cookie'] || [''])[0]}); });
    });
    req.on('error', reject);
    req.end(data || undefined);
  });
}
const login = async (port, l, p) => (await request(port, 'POST', '/api/auth/login', {body: {login: l, password: p}})).cookie.split(';')[0];

test('employees list: admin only, all employees with login, role, status, last login, Sipuni extension; no passwords', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-employees-'));
  const databasePath = path.join(dir, 'crm.sqlite');
  const db = openDatabase(databasePath); migrate(db);
  createAdmin(db, {adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ'});
  const st = store.load(db);
  st.users.push({id: 'ps', name: 'Пётр', role: 'presale', active: true, login: 'petr', sipuniExtension: ''});
  st.users.push({id: 'off', name: 'Отключённый', role: 'sales', active: false, login: 'offuser', sipuniExtension: '205'});
  store.save(db, st, {passwords: {ps: hashPassword('petr-pass-1'), off: hashPassword('off-pass-1')}});
  db.close();
  const app = await start({host: '127.0.0.1', port: 0, databasePath, seedDemo: false, adminLogin: 'admin', adminPassword: 'admin-pass-1', sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, telegramBotToken: '', imapPoll: false, imapEnv: {}, smtp: {}});
  try {
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const petr = await login(app.port, 'petr', 'petr-pass-1');
    const denied = await request(app.port, 'GET', '/api/employees', {cookie: petr});
    assert.equal(denied.status, 403);
    const anon = await request(app.port, 'GET', '/api/employees');
    assert.equal(anon.status, 401);
    const res = await request(app.port, 'GET', '/api/employees', {cookie: admin});
    assert.equal(res.status, 200);
    const list = res.json.employees;
    assert.equal(list.length, 3);
    const text = JSON.stringify(res.json);
    assert.doesNotMatch(text, /password|scrypt|\$2[aby]\$/i);
    const p = list.find(x => x.login === 'petr');
    assert.equal(p.role, 'presale');
    assert.equal(p.active, true);
    assert.ok(p.lastLogin, 'last login recorded for petr');
    const off = list.find(x => x.login === 'offuser');
    assert.equal(off.active, false);
    assert.equal(off.sipuniExtension, '205');
    assert.equal(off.lastLogin, '');
    // page assets wired
    const html = fs.readFileSync(path.join(__dirname, '..', 'variant-b', 'index.html'), 'utf8');
    assert.match(html, /employees-ui\.js/);
    const appjs = fs.readFileSync(path.join(__dirname, '..', 'variant-b', 'app.js'), 'utf8');
    assert.match(appjs, /\['employees','Сотрудники','users'\]/);
  } finally { await app.close(); }
});
