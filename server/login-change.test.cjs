const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {openDatabase, migrate} = require('./db.cjs');
const {createAdmin} = require('./bootstrap.cjs');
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

test('admin changes employee login from the card: column updated, password kept, old sessions closed, taken login rejected', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-login-'));
  const databasePath = path.join(dir, 'crm.sqlite');
  const db = openDatabase(databasePath); migrate(db);
  createAdmin(db, {adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ'});
  db.close();
  const app = await start({host: '127.0.0.1', port: 0, databasePath, seedDemo: false, adminLogin: 'admin', adminPassword: 'admin-pass-1', sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, telegramBotToken: '', imapPoll: false, imapEnv: {}, smtp: {}});
  try {
    const admin = (await request(app.port, 'POST', '/api/auth/login', {body: {login: 'admin', password: 'admin-pass-1'}})).cookie.split(';')[0];
    let ws = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    let st = structuredClone(ws.json.state);
    st.users.push({id: 'presale-test', name: 'Эдуард', role: 'presale', active: true, permissionOverrides: {}, login: 'presale-test', password: 'Eduard-pass-1'});
    st.users.push({id: 'other-1', name: 'Другой', role: 'sales', active: true, permissionOverrides: {}, login: 'other', password: 'Other-pass-1'});
    let saved = await request(app.port, 'PUT', '/api/workspace', {cookie: admin, body: {revision: ws.json.revision, state: st}});
    assert.equal(saved.status, 200, JSON.stringify(saved.json.error));

    const employeeSession = (await request(app.port, 'POST', '/api/auth/login', {body: {login: 'presale-test', password: 'Eduard-pass-1'}}));
    assert.equal(employeeSession.status, 200);
    const employeeCookie = employeeSession.cookie.split(';')[0];
    const hashBefore = (() => { const d = openDatabase(databasePath); const row = d.get('SELECT password_hash FROM users WHERE id = ?', 'presale-test'); d.close(); return row.password_hash; })();

    // change login
    ws = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    st = structuredClone(ws.json.state);
    st.users.find(x => x.id === 'presale-test').login = 'EduRakov';
    st.users.find(x => x.id === 'presale-test').loginChange = true;
    saved = await request(app.port, 'PUT', '/api/workspace', {cookie: admin, body: {revision: ws.json.revision, state: st}});
    assert.equal(saved.status, 200, JSON.stringify(saved.json.error));

    const d = openDatabase(databasePath);
    const row = d.get('SELECT id, login, password_hash, data FROM users WHERE id = ?', 'presale-test');
    const sessions = d.all('SELECT user_id FROM sessions WHERE user_id = ?', 'presale-test');
    d.close();
    assert.equal(row.login, 'edurakov');
    assert.equal(JSON.parse(row.data).login, 'edurakov');
    assert.equal(row.password_hash, hashBefore, 'password hash must not change');
    assert.equal(sessions.length, 0, 'old sessions closed');
    assert.equal((await request(app.port, 'GET', '/api/workspace', {cookie: employeeCookie})).status, 401);

    assert.equal((await request(app.port, 'POST', '/api/auth/login', {body: {login: 'edurakov', password: 'Eduard-pass-1'}})).status, 200);
    assert.equal((await request(app.port, 'POST', '/api/auth/login', {body: {login: 'presale-test', password: 'Eduard-pass-1'}})).status, 401);

    // taken login -> clear 409
    ws = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    st = structuredClone(ws.json.state);
    st.users.find(x => x.id === 'presale-test').login = 'other';
    st.users.find(x => x.id === 'presale-test').loginChange = true;
    const taken = await request(app.port, 'PUT', '/api/workspace', {cookie: admin, body: {revision: ws.json.revision, state: st}});
    assert.equal(taken.status, 409);
    assert.match(taken.json.error, /уже занят сотрудником Другой/);

    // bad format -> 400
    st = structuredClone(ws.json.state);
    st.users.find(x => x.id === 'presale-test').login = 'эдуард';
    st.users.find(x => x.id === 'presale-test').loginChange = true;
    const bad = await request(app.port, 'PUT', '/api/workspace', {cookie: admin, body: {revision: ws.json.revision, state: st}});
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /Логин: 3–32/);
  } finally { await app.close(); }
});

test('employee card has a login field and sends it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'variant-b', 'assets', 'access-ui.js'), 'utf8');
  const card = src.slice(src.indexOf('function permissionCard('), src.indexOf('function saveNewEmployee('));
  assert.match(card, /Логин для входа<input name="login"/);
  assert.match(card, /target\.login=login;target\.loginChange=true/);
});
