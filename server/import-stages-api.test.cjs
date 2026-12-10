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

test('Сервер: этапы воронки по статусам, загрузка «по статусу базы», разложение проверки и ручная смена статуса', async () => {
  const {app, dir} = await listen();
  try {
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const stages = (await request(app.port, 'GET', '/api/workspace', {cookie: admin})).json.state.pipelines.find(p => p.id === 'inbound').stages.map(t => t.name);
    assert.ok(stages.indexOf('Ждут звонка') < stages.indexOf('Ждут КП') && stages.indexOf('Ждут КП') < stages.indexOf('Отправлено КП'));
    const headers = ['Имя', 'Телефон', 'Категория', 'Комментарий'];
    const rows = [['Один', '79991110001', '', 'конт'], ['Два', '79991110002', '', 'перезвонить завтра'], ['Три', '79991110003', 'Ждут КП', 'лпр'], ['Четыре', '79991110004', '', 'отправить кп']];
    const imported = await request(app.port, 'POST', '/api/lead-batches/import', {cookie: admin, body: {headers, rows, map: ['name', 'phone', '', 'notes'], opts: {name: 'Статусы', pipelineId: 'inbound', kind: 'cold', file: 's.xlsx', fileDate: '2026-12-04'}, groups: {2: 'review', 3: 'review', 4: 'review', 5: 'review'}}});
    assert.equal(imported.status, 201, JSON.stringify(imported.json));
    const review = imported.json.groups[0];
    assert.equal(review.group, 'review');
    const sales = await login(app.port, 'elena', 'demo-pass-1');
    const denied = await request(app.port, 'POST', '/api/lead-batches/' + review.id + '/regroup', {cookie: sales, body: {choices: {}}});
    assert.ok([400, 403].includes(denied.status), JSON.stringify(denied.json));assert.match(JSON.stringify(denied.json), /админ или РОП|Нет доступа|недоступ/);
    const clients = imported.json.state.clients.filter(c => c.batchId === review.id);
    const choices = Object.fromEntries(clients.map(c => [c.id, c.name === 'Два' ? 'callback' : c.name === 'Один' ? 'review' : 'proposal']));
    const done = await request(app.port, 'POST', '/api/lead-batches/' + review.id + '/regroup', {cookie: admin, body: {choices}});
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.equal(done.json.moved, 3);
    const after = (await request(app.port, 'GET', '/api/workspace', {cookie: admin})).json.state;
    assert.deepEqual(['Один', 'Два', 'Три', 'Четыре'].map(n => after.clients.find(c => c.name === n).commentGroup), ['review', 'callback', 'proposal', 'proposal']);
    const callback = after.leadBatches.find(b => b.group === 'callback');
    const promoted = await request(app.port, 'POST', '/api/lead-batches/' + callback.id + '/promote', {cookie: admin, body: {pipelineId: 'inbound', stageId: 'auto'}});
    assert.equal(promoted.status, 200, JSON.stringify(promoted.json));
    const lead = promoted.json.state.clients.find(c => c.name === 'Два');
    assert.equal(lead.stage, 'Ждут звонка');
    const proposal = after.leadBatches.find(b => b.group === 'proposal');
    const second = await request(app.port, 'POST', '/api/lead-batches/' + proposal.id + '/promote', {cookie: admin, body: {pipelineId: 'inbound', stageId: 'auto'}});
    assert.deepEqual(second.json.state.clients.filter(c => c.batchId === proposal.id).map(c => c.stage), ['Ждут КП', 'Ждут КП']);
    const again = (await request(app.port, 'GET', '/api/workspace', {cookie: admin})).json.state;
    assert.equal(again.statusStagesVersion, 1);
    assert.equal(again.clients.find(c => c.name === 'Два').stage, 'Ждут звонка');
  } finally { await app.close(); fs.rmSync(dir, {recursive: true, force: true}); }
});
