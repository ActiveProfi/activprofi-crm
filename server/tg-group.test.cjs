const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {openDatabase, migrate} = require('./db.cjs');
const {createAdmin} = require('./bootstrap.cjs');
const {start} = require('./app.cjs');
const {parseGroupInput} = require('./tg-group.cjs');

function request(port, method, pathname, {body, cookie} = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({hostname: '127.0.0.1', port, path: pathname, method, headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi', ...(cookie ? {Cookie: cookie} : {}), ...(data ? {'Content-Length': data.length} : {})}}, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { let json; try { json = JSON.parse(Buffer.concat(chunks).toString()); } catch { json = {}; } resolve({status: res.statusCode, json}); });
    });
    req.on('error', reject);
    req.end(data || undefined);
  });
}

test('group input: chat_id, @username, t.me links; invite links rejected', () => {
  assert.deepEqual(parseGroupInput('-1001234567890'), {kind: 'id', value: '-1001234567890'});
  assert.deepEqual(parseGroupInput('chat_id: -5378383434'), {kind: 'id', value: '-5378383434'});
  assert.deepEqual(parseGroupInput('@my_group'), {kind: 'username', value: '@my_group'});
  assert.deepEqual(parseGroupInput('https://t.me/my_group'), {kind: 'username', value: '@my_group'});
  assert.throws(() => parseGroupInput('https://t.me/+AbCdEf123'), /ссылке-приглашению/);
  assert.throws(() => parseGroupInput(''), /Введите/);
  assert.throws(() => parseGroupInput('привет всем'), /Не понял/);
});

test('connect window: check, connect by id or from list, conflict with another project, test message only to connected group, disconnect', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-tg-group-'));
  const databasePath = path.join(dir, 'crm.sqlite');
  const db = openDatabase(databasePath); migrate(db);
  createAdmin(db, {adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ'});
  db.close();
  const app = await start({host: '127.0.0.1', port: 0, databasePath, seedDemo: false, adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ', sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, telegramBotToken: '', imapPoll: false, imapEnv: {}, smtp: {}});
  try {
    const admin = (await new Promise((resolve, reject) => {
      const data = Buffer.from(JSON.stringify({login: 'admin', password: 'admin-pass-1'}));
      const req = http.request({hostname: '127.0.0.1', port: app.port, path: '/api/auth/login', method: 'POST', headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi', 'Content-Length': data.length}}, res => { res.resume(); res.on('end', () => resolve((res.headers['set-cookie'] || [''])[0].split(';')[0])); });
      req.on('error', reject); req.end(data);
    }));
    // два проекта
    let ws = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    const st = structuredClone(ws.json.state);
    st.projects.push({id: 'pg1', title: 'тест ( проерка работы CRM)', client: 'Тест', description: '', type: 'crm', status: 'Проектирование', leaderId: 'admin', members: [], start: '2026-12-01', due: '2027-01-30'});
    st.projects.push({id: 'pg2', title: 'Другой проект', client: 'Тест', description: '', type: 'crm', status: 'Проектирование', leaderId: 'admin', members: [], start: '2026-12-01', due: '2027-01-30'});
    const saved = await request(app.port, 'PUT', '/api/workspace', {cookie: admin, body: {revision: ws.json.revision, state: st}});
    assert.equal(saved.status, 200, JSON.stringify(saved.json.error));

    const memory = app.telegram.memory;
    memory.chats = [
      {id: -1001111111111, type: 'supergroup', title: 'Тестовая группа', username: 'test_group_x'},
      {id: -1002222222222, type: 'supergroup', title: 'Группа без бота'},
    ];
    memory.members = {'-1001111111111': 'administrator', '-1002222222222': 'left'};

    const base = '/api/projects/pg1/client-chat/group';
    let ov = await request(app.port, 'GET', base, {cookie: admin});
    assert.equal(ov.status, 200);
    assert.deepEqual(ov.json.channels.map(c => [c.id, c.available]), [['telegram', true], ['max', false]]);
    assert.equal(ov.json.connected, null);

    // тест до подключения — ничего не отправлено
    const early = await request(app.port, 'POST', base + '/test', {cookie: admin, body: {}});
    assert.equal(early.status, 400);
    assert.equal(memory.sent.length, 0);

    // проверка по ссылке t.me
    const check = await request(app.port, 'POST', base + '/check', {cookie: admin, body: {input: 'https://t.me/test_group_x'}});
    assert.equal(check.status, 200, JSON.stringify(check.json));
    assert.equal(check.json.chatId, '-1001111111111');
    assert.equal(check.json.title, 'Тестовая группа');
    assert.equal(check.json.bot.isAdmin, true);
    assert.equal(memory.sent.length, 0, 'проверка ничего не отправляет');

    // бот не в группе — подключить нельзя
    const notIn = await request(app.port, 'POST', base + '/connect', {cookie: admin, body: {input: '-1002222222222'}});
    assert.equal(notIn.status, 400);
    assert.match(notIn.json.error, /не состоит в группе/);

    // неизвестная группа
    const unknown = await request(app.port, 'POST', base + '/check', {cookie: admin, body: {input: '-1009999999999'}});
    assert.equal(unknown.status, 400);
    assert.match(unknown.json.error, /не нашёл/);

    // подключение
    const conn = await request(app.port, 'POST', base + '/connect', {cookie: admin, body: {input: '-1001111111111'}});
    assert.equal(conn.status, 200, JSON.stringify(conn.json));
    assert.equal(conn.json.group.title, 'Тестовая группа');
    const d = openDatabase(databasePath);
    assert.equal(d.get("SELECT chat_id FROM telegram_links WHERE scope = 'project' AND project_id = 'pg1'").chat_id, '-1001111111111');
    d.close();

    // та же группа в другом проекте — понятный конфликт, перенос по подтверждению
    const conflict = await request(app.port, 'POST', '/api/projects/pg2/client-chat/group/connect', {cookie: admin, body: {chatId: '-1001111111111'}});
    assert.equal(conflict.status, 409);
    assert.match(conflict.json.error, /уже подключена: проект «тест/);
    const moved = await request(app.port, 'POST', '/api/projects/pg2/client-chat/group/connect', {cookie: admin, body: {chatId: '-1001111111111', replace: true, expected: conflict.json.groupConfirmation}});
    assert.equal(moved.status, 200);
    const reverse = await request(app.port, 'POST', base + '/connect', {cookie: admin, body: {chatId: '-1001111111111', replace: true}});
    assert.equal(reverse.status, 409);
    const back = await request(app.port, 'POST', base + '/connect', {cookie: admin, body: {chatId: '-1001111111111', replace: true, expected: reverse.json.groupConfirmation}});
    assert.equal(back.status, 200);

    // список виденных групп
    ov = await request(app.port, 'GET', base, {cookie: admin});
    assert.equal(ov.json.connected.chatId, '-1001111111111');
    assert.ok(ov.json.recent.some(item => item.chatId === '-1001111111111' && item.thisProject));

    // тестовое сообщение — только в подключённую группу
    const sent = await request(app.port, 'POST', base + '/test', {cookie: admin, body: {}});
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    assert.equal(memory.sent.length, 1);
    assert.equal(memory.sent[0].chat_id, '-1001111111111');
    assert.match(memory.sent[0].text, /^Тестовое сообщение из CRM/);

    // отключить
    const off = await request(app.port, 'POST', base + '/disconnect', {cookie: admin, body: {}});
    assert.equal(off.status, 200);
    ov = await request(app.port, 'GET', base, {cookie: admin});
    assert.equal(ov.json.connected, null);
  } finally { await app.close(); }
});

test('client chat tab has the connect window with Telegram/МАКС switch', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'variant-b', 'project-chat-ui.js'), 'utf8');
  assert.match(src, /Подключить группу клиента/);
  assert.match(src, /data-gc="check"/);
  assert.match(src, /data-gc="connect"/);
  assert.match(src, /data-gc="test"/);
  assert.match(src, /data-gc="disconnect"/);
  assert.match(src, /label: 'МАКС', available: false/);
});
