const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {openDatabase, migrate} = require('./db.cjs');
const {createAdmin} = require('./bootstrap.cjs');
const store = require('./store.cjs');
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

test('admin creates and edits employees of every role, including Пресейл-менеджер, with a mixed-case login', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-emp-'));
  const databasePath = path.join(dir, 'crm.sqlite');
  const db = openDatabase(databasePath); migrate(db);
  createAdmin(db, {adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ'});
  db.close();
  const app = await start({host: '127.0.0.1', port: 0, databasePath, seedDemo: false, adminLogin: 'admin', adminPassword: 'admin-pass-1', sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, telegramBotToken: '', imapPoll: false, imapEnv: {}, smtp: {}});
  try {
    const admin = (await request(app.port, 'POST', '/api/auth/login', {body: {login: 'admin', password: 'admin-pass-1'}})).cookie.split(';')[0];
    const roles = ['presale', 'sales', 'rop', 'pm', 'dev_head', 'developer', 'admin'];
    for (const role of roles) {
      const ws = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
      const st = structuredClone(ws.json.state);
      const id = 'emp-' + role;
      st.users.push({id, name: 'Тест ' + role, role, active: true, permissionOverrides: {}, login: 'EDU' + role.replace('_', ''), password: 'Temp-pass-123', probation: false});
      const saved = await request(app.port, 'PUT', '/api/workspace', {cookie: admin, body: {revision: ws.json.revision, state: st}});
      assert.equal(saved.status, 200, role + ': ' + JSON.stringify(saved.json.error));
      const user = saved.json.state.users.find(x => x.id === id);
      assert.equal(user.role, role);
      assert.equal(user.login, ('edu' + role.replace('_', '')).toLowerCase());
      // edit: rename and change role to presale
      const ws2 = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
      const st2 = structuredClone(ws2.json.state);
      const u = st2.users.find(x => x.id === id);
      u.name = 'Изменён ' + role;
      if (role !== 'admin') u.role = 'presale';
      const edited = await request(app.port, 'PUT', '/api/workspace', {cookie: admin, body: {revision: ws2.json.revision, state: st2}});
      assert.equal(edited.status, 200, 'edit ' + role + ': ' + JSON.stringify(edited.json.error));
      assert.equal(edited.json.state.users.find(x => x.id === id).name, 'Изменён ' + role);
    }
  } finally { await app.close(); }
});

test('repeated Sipuni statistics import of the same calls does not move the workspace revision', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-sip-rev-'));
  const databasePath = path.join(dir, 'crm.sqlite');
  const db = openDatabase(databasePath); migrate(db);
  createAdmin(db, {adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ'});
  const state = store.load(db);
  state.clients.push({id: 'anna', name: 'Анна', phone: '+7 999 000-00-01', ownerId: 'admin', pipelineId: state.pipelines[0].id, stageId: state.pipelines[0].stages[0].id, notes: []});
  store.save(db, state);
  db.close();
  const app = await start({host: '127.0.0.1', port: 0, databasePath, seedDemo: false, adminLogin: 'admin', adminPassword: 'admin-pass-1', sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, telegramBotToken: '', imapPoll: false, imapEnv: {}, smtp: {}, sipuniMock: true});
  try {
    const csv = [
      'Тип;Статус;Время;Откуда;Куда;Длительность разговора, сек;ID записи;Запись существует;ID заказа звонка',
      'Входящий;Отвечен;23.11.2026 10:00:00;79990000001;201;30;rec.1;1;ord-1',
    ].join('\n');
    app.sipuni.importCsv(csv);
    const after1 = store.revision(app.db);
    const notes1 = store.load(app.db).clients.find(c => c.id === 'anna').notes.slice();
    assert.equal(notes1.length, 1);
    app.sipuni.importCsv(csv);
    app.sipuni.importCsv(csv);
    assert.equal(store.revision(app.db), after1, 'revision must stay the same');
    assert.deepEqual(store.load(app.db).clients.find(c => c.id === 'anna').notes, notes1);
    // a changed call (duration) still updates the note
    app.sipuni.importCsv(csv.replace(';30;', ';95;'));
    assert.equal(store.revision(app.db), after1 + 1);
  } finally { await app.close(); }
});
