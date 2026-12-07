const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {start} = require('./app.cjs');

async function listen() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-'));
  const app = await start({host: '127.0.0.1', port: 0, databasePath: path.join(dir, 'crm.sqlite'), seedDemo: true, seedPassword: 'demo-pass-1', adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Ксения', sessionDays: 2, cookieSecure: false});
  return {app, dir};
}
function request(port, method, pathname, {body, cookie} = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({hostname: '127.0.0.1', port, path: pathname, method, headers: {...(data ? {'Content-Type': 'application/json', 'Content-Length': data.length} : {}), ...(cookie ? {Cookie: cookie} : {}), 'X-Requested-With': 'ActivProfi'}}, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString(); let json; try { json = JSON.parse(text); } catch {} resolve({status: res.statusCode, json, headers: res.headers}); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
async function login(port, user, password) {
  const res = await request(port, 'POST', '/api/auth/login', {body: {login: user, password}});
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return String(res.headers['set-cookie']).split(';')[0];
}

test('Сервер: база в воронке уходит в архив с менеджерами, возврат в работу доступен только админу, менеджер видит только свои лиды', async () => {
  const {app, dir} = await listen();
  try {
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const imported = await request(app.port, 'POST', '/api/lead-batches/import', {cookie: admin, body: {headers: ['Имя', 'Телефон'], rows: [['Первый', '79991110001'], ['Второй', '79991110002']], map: ['name', 'phone'], opts: {name: 'Архивная', pipelineId: 'inbound', destination: 'base', kind: 'cold', fileDate: '2026-12-07'}}});
    assert.equal(imported.status, 201, JSON.stringify(imported.json));
    const id = imported.json.batch.id;
    const dist = await request(app.port, 'POST', '/api/lead-batches/' + id + '/distribute', {cookie: admin, body: {category: 'sales'}});
    assert.equal(dist.status, 200, JSON.stringify(dist.json));
    const promoted = await request(app.port, 'POST', '/api/lead-batches/' + id + '/promote', {cookie: admin, body: {pipelineId: 'inbound', stageId: 'stage-1'}});
    assert.equal(promoted.status, 200, JSON.stringify(promoted.json));
    const batch = promoted.json.state.leadBatches.find(b => b.id === id);
    assert.equal(batch.archived, true);
    assert.equal(batch.archiveInfo.baseName, 'Архивная');
    assert.equal(batch.archiveInfo.managers.reduce((n, m) => n + m.count, 0), 2);
    const leads = promoted.json.state.clients.filter(c => c.batchId === id);
    const owner = leads[0].ownerId;
    const users = (await request(app.port, 'GET', '/api/workspace', {cookie: admin})).json.state.users;
    const ownerLogin = users.find(u => u.id === owner)?.login;
    assert.ok(ownerLogin, 'логин менеджера');
    const sales = await login(app.port, ownerLogin, 'demo-pass-1');
    const ws = await request(app.port, 'GET', '/api/workspace', {cookie: sales});
    assert.ok(ws.json.state.clients.filter(c => c.batchId === id).every(c => c.ownerId === owner));
    const denied = await request(app.port, 'POST', '/api/leads/reactivate', {cookie: sales, body: {ids: leads.map(c => c.id)}});
    assert.ok(denied.status >= 400 && denied.status < 500, 'менеджеру возврат недоступен: ' + denied.status);
    assert.match(String(denied.json?.error), /админ или РОП/);
    const busy = await request(app.port, 'POST', '/api/leads/reactivate', {cookie: admin, body: {ids: leads.map(c => c.id)}});
    assert.ok(busy.status >= 400, 'сделки в работе не возвращаются');
    const restored = await request(app.port, 'POST', '/api/lead-batches/' + id + '/restore', {cookie: admin, body: {returnCodes: ['refused']}});
    assert.equal(restored.status, 200, JSON.stringify(restored.json));
    assert.equal(restored.json.batch.archived, false);
    const again = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    assert.equal(again.json.state.leadBatches.find(b => b.id === id).archived, false, 'возвращённая база не уходит в архив сама');
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
