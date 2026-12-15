const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {start} = require('./app.cjs');
const M = require('../variant-b/model.js');
const notify = require('./notify.cjs');

test('AE-06: migration, reissue, expiry and redemption preserve the current chat until success', t => {
  const {openDatabase, migrate} = require('./db.cjs');
  const db = openDatabase(':memory:');
  t.after(() => db.raw.close());
  migrate(db);
  db.run("INSERT INTO telegram_personal VALUES ('anna', '900', 'deadbeef', 'before')");
  const current = () => db.get("SELECT chat_id, linked_at, code FROM telegram_personal WHERE user_id = 'anna'");
  migrate(db);
  const before = {chat_id: '900', linked_at: 'before', code: ''};
  assert.deepEqual(current(), before);
  assert.equal(notify.linkByCode(db, 'deadbeef', 901), false);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const old = notify.issueCode(db, 'anna');
  const fresh = notify.issueCode(db, 'anna');
  assert.equal(current().code.includes(fresh), false);
  assert.equal(notify.linkByCode(db, old, 901), false);
  now += 600000;
  assert.equal(notify.linkByCode(db, fresh, 901), false);
  assert.deepEqual({...current(), code: ''}, before);
  const next = notify.issueCode(db, 'anna');
  migrate(db);
  now += 599999;
  assert.equal(notify.linkByCode(db, next, 902), true);
  assert.equal(notify.linkByCode(db, next, 903), false);
  assert.equal(current().chat_id, '902');
  assert.equal(current().code, '');
});

function request(port, method, pathname, {body, cookie, headers, raw} = {}) {
  return new Promise((resolve, reject) => {
    const data = raw || (body === undefined ? null : Buffer.from(JSON.stringify(body)));
    const req = http.request({hostname: '127.0.0.1', port, path: pathname, method, headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi', ...(cookie ? {Cookie: cookie} : {}), ...(data ? {'Content-Length': data.length} : {}), ...headers}}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json; try { json = JSON.parse(buf.toString('utf8')); } catch { json = undefined; }
        resolve({status: res.statusCode, json, buf, cookie: res.headers['set-cookie']});
      });
    });
    req.on('error', reject);
    req.end(data || undefined);
  });
}

async function login(port, loginName, password) {
  const response = await request(port, 'POST', '/api/auth/login', {body: {login: loginName, password}});
  assert.equal(response.status, 200, JSON.stringify(response.json));
  return response.cookie[0].split(';')[0];
}

test('Вне распределения: история уведомлений и привязка групп', async t => {
  const app = await start({
    host: '127.0.0.1', port: 0, databasePath: ':memory:',
    seedDemo: true, seedPassword: 'demo-pass-1', adminLogin: 'admin', adminPassword: 'admin-pass-1',
    sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, sipuniMock: true, sipuniSync: false,
  });
  t.after(() => app.close());
  const {db, port} = app;
  const store = require('./store.cjs');
  const state = store.load(db);
  const task = state.tasks.find(item => item.assigneeId === 'anna' && item.projectId === '1');
  const anna = await login(port, 'anna', 'demo-pass-1');
  const admin = await login(port, 'admin', 'admin-pass-1');
  const lead = await login(port, 'maria', 'demo-pass-1');
  notify.insert(db, [{userId: 'anna', kind: 'task-new', refKind: 'task', refId: task.id, title: 'Задача', body: task.title}]);
  const bell = async () => (await request(port, 'GET', '/api/notifications', {cookie: anna})).json;
  const before = await bell();
  assert.equal(before.items[0].refId, task.id);
  for (const user of state.users) {
    if (['anna', 'admin', 'maria'].includes(user.login)) user.active = false;
  }
  store.save(db, state);
  await t.test('Содержание и переход к задаче сохранены', async () => {
    assert.deepEqual(await bell(), before);
  });
  await t.test('Администратор и руководитель привязывают свободные группы', async () => {
    for (const [cookie, chatId, scope] of [[admin, '-991', 'team'], [lead, '-992', 'project']]) {
      db.run("INSERT INTO telegram_chats (chat_id,title,username,chat_type,updated_at) VALUES (?, 'CRM', '', 'supergroup', ?)", chatId, new Date().toISOString());
      const body = {chatId, scope, projectId: scope === 'project' ? '1' : ''};
      const result = await request(port, 'POST', '/api/telegram/link', {cookie, body});
      assert.equal(result.status, 200, JSON.stringify(result.json));
      assert.equal(db.get('SELECT scope FROM telegram_links WHERE chat_id = ?', chatId).scope, scope);
    }
  });
});

function titles(list) {
  return (list?.items || []).map(item => item.title);
}

test('Telegram: исходный формат всех 18 типов личных уведомлений', async t => {
  const app = await start({
    host: '127.0.0.1', port: 0, databasePath: ':memory:',
    seedDemo: true, seedPassword: 'demo-pass-1', adminLogin: 'admin', adminPassword: 'admin-pass-1',
    telegramMock: true, telegramPoll: false, sipuniMock: true, sipuniSync: false,
  });
  t.after(() => app.close());
  const {db} = app;
  const state = require('./store.cjs').load(db);
  const client = state.clients[0];
  const task = state.tasks.find(item => item.projectId === '1');
  db.run("INSERT INTO telegram_personal(user_id,chat_id) VALUES ('admin','901')");
  db.run("INSERT INTO presale_requests(id,seq,client_id,data,created_at,updated_at) VALUES ('ps',1,?,'{}','','')", client.id);
  db.run("INSERT INTO sipuni_unknown(phone,assignee) VALUES ('79991112233','admin')");
  const events = [];
  function add(refKind, refId, kinds) {
    for (const kind of kinds) events.push({
      userId: 'admin', kind, refKind, refId, title: 'Событие · ' + kind,
      body: kind === 'presale-review' ? '' : 'Текст ' + kind + '\nСтрока 2',
    });
  }
  add('client', client.id, ['sales-task', 'lead-assigned', 'upsell', 'mail-in']);
  add('task', task.id, ['task-new', 'task-review', 'task-rework']);
  add('project', '1', ['project-bare', 'project-mention']);
  add('call', '79991112233', ['missed-call']);
  add('presale', 'ps', ['presale-new', 'presale-answers', 'presale-questions', 'presale-estimate',
    'presale-review', 'presale-chat', 'presale-mail', 'presale-mail-in']);
  const sent = [];
  notify.setSender(db, (...args) => sent.push(args));
  notify.deliver(db, events);
  assert.equal(sent.length, 18);
  assert.deepEqual(sent, events.map(event => ['901', [event.title, event.body].filter(Boolean).join('\n')]));
});

test('AE-05: bell and personal Telegram recheck access at delivery', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-bell-'));
  const app = await start({
    host: '127.0.0.1', port: 0, databasePath: path.join(dir, 'crm.sqlite'),
    seedDemo: true, seedPassword: 'demo-pass-1', adminLogin: 'admin', adminPassword: 'admin-pass-1',
    sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, sipuniMock: true, sipuniSync: false,
  });
  t.after(() => app.close());
  const {db, port} = app;
  const store = require('./store.cjs');
  const state = store.load(db);
  const client = state.clients.find(c => c.ownerId === 'sales');
  const task = state.tasks.find(item => item.assigneeId === 'anna' && item.projectId === '1');
  const events = [
    {userId: 'sales', kind: 'lead-assigned', refKind: 'client', refId: client.id},
    {userId: 'anna', kind: 'task-new', refKind: 'task', refId: task.id},
  ].map(event => ({...event, title: 'Private title', body: 'Private body'}));
  const cookies = [await login(port, 'elena', 'demo-pass-1'), await login(port, 'anna', 'demo-pass-1')];
  notify.insert(db, events);
  for (const event of events) assert.equal(notify.list(db, event.userId).items[0].body, event.body);
  db.run("INSERT INTO telegram_personal(user_id,chat_id) VALUES ('anna','900')");
  const sent = [];
  notify.setSender(db, (...args) => sent.push(args));
  state.users.find(user => user.id === 'anna').active = false;
  store.save(db, state);
  notify.deliver(db, events);
  assert.deepEqual(sent.splice(0), [['900', 'Private title\nPrivate body']]);
  client.ownerId = 'admin';
  task.assigneeId = 'lead';
  store.save(db, state);
  for (const cookie of cookies) {
    const list = (await request(port, 'GET', '/api/notifications', {cookie})).json;
    assert.equal(list.unread, 1);
    const item = list.items[0];
    assert.deepEqual([item.title, item.body, item.refKind, item.refId], ['Объект больше недоступен', '', '', '']);
    const read = (await request(port, 'POST', '/api/notifications/read', {cookie, body: {id: item.id}})).json;
    assert.equal(read.unread, 0);
    assert.ok(read.items[0].readAt);
    assert.equal(read.items[0].title, item.title);
    assert.equal(read.items[0].refId, '');
  }
  notify.deliver(db, events);
  assert.deepEqual(sent.splice(0), [['900', 'Новая задача']]);
  const code = notify.issueCode(db, 'anna');
  assert.equal(notify.linkByCode(db, code, '902'), true);
  assert.equal(notify.linkByCode(db, code, '903'), false);
  db.run("INSERT INTO presale_requests(id,seq,client_id,data,created_at,updated_at) VALUES ('ps',1,?,'{}','','')", client.id);
  notify.deliver(db, [{...events[1], kind: 'presale-mail-in', refKind: 'presale', refId: 'ps'}]);
  assert.deepEqual(sent.splice(0), [['902', 'Ответ клиента по пресейлу']]);
  db.run("INSERT INTO telegram_personal(user_id,chat_id) VALUES ('sales','901')");
  const call = notify.missedCall({dutyUserId: 'sales', phone: '+7 999 111-22-33'});
  db.run("INSERT INTO sipuni_unknown(phone,assignee) VALUES ('79991112233','sales')");
  notify.insert(db, [call]);
  assert.ok(notify.list(db, 'sales').items.some(item => item.refId === call.refId));
  db.run("UPDATE sipuni_unknown SET assignee = 'admin' WHERE phone = '79991112233'");
  notify.deliver(db, [events[0], call]);
  assert.deepEqual(sent.splice(0), [['901', 'Вам назначен лид'], ['901', 'Пропущенный звонок']]);
  assert.ok(!JSON.stringify(notify.list(db, 'sales')).includes(call.refId));
  notify.setSender(db, () => { throw Error('offline'); });
  notify.insert(db, [events[1]]);
  notify.deliver(db, [events[1]]);
  assert.equal(notify.list(db, 'anna').unread, 1);
  notify.insert(db, Array(51).fill(events[0]));
  assert.equal(notify.list(db, 'sales').unread, 50);
  assert.equal(notify.markRead(db, 'sales', {all: true}).unread, 0);
  assert.equal(db.get("SELECT count(*) n FROM notifications WHERE user_id = 'sales' AND read_at = ''").n, 0);
  const admin = await login(port, 'admin', 'admin-pass-1');
  const result = await request(port, 'POST', '/api/employees/access', {
    cookie: admin, body: {id: 'sales', accountDisabled: true, revision: store.revision(db)},
  });
  assert.equal(result.status, 200);
  notify.setSender(db, (...args) => sent.push(args));
  notify.deliver(db, [events[0]]);
  assert.deepEqual(sent, []);
});

test('completion is the same for everyone and money splits by stage', () => {
  const state = {
    users: [{id: 'admin', role: 'admin', name: 'Ксения'}, {id: 'anna', role: 'developer', name: 'Анна'}, {id: 'lead', role: 'leader', name: 'Мария', active: true}, {id: 'pm', role: 'pm', name: 'Дмитрий', active: true}],
    pipelines: [{id: 'in', stages: [{id: 'open', kind: 'open'}, {id: 'won', kind: 'won'}, {id: 'lost', kind: 'lost'}]}],
    projects: [{id: 'p', leaderId: 'lead', pmId: '', members: ['anna', 'lead'], title: 'Сайт'}],
    tasks: [
      {id: 't1', projectId: 'p', status: 'Готово', assigneeId: 'anna'},
      {id: 't2', projectId: 'p', status: 'В работе', assigneeId: 'lead'},
    ],
    clients: [
      {id: 'a', ownerId: 'sales', inLeadBase: false, pipelineId: 'in', stageId: 'open', amount: 100, createdAt: '2026-11-02'},
      {id: 'b', ownerId: 'sales', inLeadBase: false, pipelineId: 'in', stageId: 'won', amount: 40, createdAt: '2026-11-03'},
      {id: 'c', ownerId: '', inLeadBase: false, pipelineId: 'in', stageId: 'open', amount: 10, createdAt: '2026-11-25', source: 'Исток'},
      {id: 'd', ownerId: 'sales', inLeadBase: false, pipelineId: 'in', stageId: 'lost', amount: 7, createdAt: '2026-11-01'},
    ],
    desk: {},
  };
  const admin = state.users[0];
  const anna = state.users[1];
  assert.equal(M.progress(state, admin, 'p'), 50);
  assert.equal(M.progress(state, anna, 'p'), 50);
  assert.deepEqual(M.ownTaskShare(state, anna, 'p'), {done: 1, total: 1});
  assert.deepEqual(M.ownTaskShare(state, admin, 'p'), {done: 0, total: 0});
  const report = M.report(state, admin);
  assert.equal(report.openTotal, 110);
  assert.equal(report.wonTotal, 40);
  assert.equal(report.lostTotal, 7);
  const snap = M.salesSnapshot(state, admin, {today: '2026-11-27', missed: [{name: 'Анна', phone: '1'}]});
  assert.equal(snap.waiting.length, 1);
  assert.equal(snap.istok.length, 1);
  assert.equal(snap.month.openTotal, 110);
  assert.equal(snap.missed.length, 1);
  const bare = notify.plan({projects: [], tasks: [], clients: [], users: state.users, desk: {}}, state, 'sales');
  assert.ok(bare.some(item => item.kind === 'project-bare' && item.userId === 'pm'));
});

test('bell, reviewer, time, balance, mailing preview and telegram link', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-audit2-'));
  const app = await start({
    host: '127.0.0.1', port: 0, databasePath: path.join(dir, 'crm.sqlite'),
    seedDemo: true, seedPassword: 'demo-pass-1', adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Ксения',
    sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, telegramBotToken: '',
    sipuniUser: '012345', sipuniSecret: 'test-secret', sipuniWebhookToken: 'hook-test-key', sipuniMock: true, sipuniSync: false,
  });
  try {
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const anna = await login(app.port, 'anna', 'demo-pass-1');
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    const adminView = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    const annaView = await request(app.port, 'GET', '/api/workspace', {cookie: anna});
    const adminProject = adminView.json.state.projects.find(item => item.id === '1');
    const annaProject = annaView.json.state.projects.find(item => item.id === '1');
    assert.equal(adminProject.completion, annaProject.completion);
    assert.ok(annaProject.myTasks.total > 0);
    assert.ok(annaProject.myTasks.total < adminView.json.state.tasks.filter(task => task.projectId === '1').length);

    const created = await request(app.port, 'POST', '/api/records', {cookie: admin, body: {items: [{kind: 'task', id: 'task-bell', rev: 0, data: {projectId: '1', title: 'Проверить макет', due: '2026-12-01', start: '2026-11-27', estimate: 8, remaining: 8, type: 'work', assigneeId: 'anna', reviewerId: 'lead'}}]}});
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const annaNotes = await request(app.port, 'GET', '/api/notifications', {cookie: anna});
    assert.ok(titles(annaNotes.json).includes('Новая задача'));
    const task = created.json.state.tasks.find(item => item.id === 'task-bell');
    const review = await request(app.port, 'POST', '/api/records', {cookie: admin, body: {items: [{kind: 'task', id: 'task-bell', rev: task.recordRev, data: {...task, status: 'На проверке'}}]}});
    assert.equal(review.status, 200, JSON.stringify(review.json));
    const maria = await login(app.port, 'maria', 'demo-pass-1');
    const reviewNotes = await request(app.port, 'GET', '/api/notifications', {cookie: maria});
    assert.ok(titles(reviewNotes.json).includes('Задача на проверке'));
    const reviewed = review.json.state.tasks.find(item => item.id === 'task-bell');
    const back = await request(app.port, 'POST', '/api/records', {cookie: maria, body: {items: [{kind: 'task', id: 'task-bell', rev: reviewed.recordRev, data: {...reviewed, status: 'В работе'}}]}});
    assert.equal(back.status, 200, JSON.stringify(back.json));
    const rework = await request(app.port, 'GET', '/api/notifications', {cookie: anna});
    assert.ok(titles(rework.json).includes('Задачу вернули на доработку'));

    const lead = await request(app.port, 'POST', '/api/clients', {cookie: admin, body: {name: 'Лид Елене', phone: '+79995550111', email: 'lead-elena@example.test', ownerId: 'sales', pipelineId: 'inbound', stageId: 'stage-0', amount: 1000, source: 'Исток'}});
    assert.equal(lead.status, 201, JSON.stringify(lead.json));
    const elenaNotes = await request(app.port, 'GET', '/api/notifications', {cookie: elena});
    assert.ok(titles(elenaNotes.json).includes('Вам назначен лид'));

    const desk = structuredClone((await request(app.port, 'GET', '/api/workspace', {cookie: admin})).json);
    desk.state.desk = {dutyUserId: 'sales', defaultLeaderId: '', defaultPmId: '', hourRate: 2000};
    const savedDesk = await request(app.port, 'PUT', '/api/workspace', {cookie: admin, body: {revision: desk.revision, state: desk.state}});
    assert.equal(savedDesk.status, 200, JSON.stringify(savedDesk.json));
    const open = savedDesk.json.state.pipelines.find(item => item.id === 'inbound').stages.find(stage => stage.kind === 'open');
    const won = savedDesk.json.state.pipelines.find(item => item.id === 'inbound').stages.find(stage => stage.kind === 'won');
    const bareClient = await request(app.port, 'POST', '/api/clients', {cookie: admin, body: {name: 'Без команды 2', phone: '+79995550112', email: 'bare2@example.test', ownerId: 'sales', pipelineId: 'inbound', stageId: open.id, amount: 500}});
    const bareWon = await request(app.port, 'PATCH', '/api/clients/' + bareClient.json.id, {cookie: elena, body: {stageId: won.id, inLeadBase: false, handover: {sold: 'Сайт', amount: 500, due: '', contacts: '', kp: '', kpLink: '', files: []}}});
    assert.equal(bareWon.status, 200, JSON.stringify(bareWon.json));
    const mariaNotes = await request(app.port, 'GET', '/api/notifications', {cookie: maria});
    const dmitry = await login(app.port, 'dmitry', 'demo-pass-1');
    const dmitryNotes = await request(app.port, 'GET', '/api/notifications', {cookie: dmitry});
    assert.ok(titles(mariaNotes.json).includes('Новый проект без команды') || titles(dmitryNotes.json).includes('Новый проект без команды'));

    const missed = await request(app.port, 'POST', '/api/sipuni/event', {raw: 'event=2&call_id=miss-1&src_num=79990000001&src_type=1&dst_num=012345201&dst_type=2&status=NOANSWER&token=hook-test-key', headers: {'Content-Type': 'application/x-www-form-urlencoded'}});
    assert.equal(missed.status, 200, String(missed.buf));
    const afterCall = await request(app.port, 'GET', '/api/notifications', {cookie: elena});
    assert.ok(titles(afterCall.json).includes('Пропущенный звонок'));

    const link = await request(app.port, 'POST', '/api/notifications/telegram', {cookie: anna, body: {}});
    assert.equal(link.status, 200, JSON.stringify(link.json));
    assert.equal(link.json.bellOnly, false);
    assert.match(link.json.code, /^[a-f0-9]{32}$/);
    assert.equal(link.json.url, 'https://t.me/' + link.json.bot + '?start=' + link.json.code);
    app.telegram.applyUpdate({update_id: 50, message: {message_id: 50, date: 1, chat: {id: 900, type: 'private'}, text: '/start ' + link.json.code}});
    const logged = await request(app.port, 'POST', '/api/tasks/time', {cookie: anna, body: {taskId: 'task-bell', hours: 2.5, date: '2026-11-27', comment: 'Макет'}});
    assert.equal(logged.status, 200, JSON.stringify(logged.json));
    const stored = logged.json.state.tasks.find(item => item.id === 'task-bell');
    assert.equal(M.loggedHours(stored), 2.5);
    const again = await request(app.port, 'POST', '/api/records', {cookie: admin, body: {items: [{kind: 'task', id: 'task-bell-2', rev: 0, data: {projectId: '1', title: 'Вторая задача', due: '2026-12-02', start: '2026-11-27', estimate: 4, remaining: 4, type: 'work', assigneeId: 'anna'}}]}});
    assert.equal(again.status, 200, JSON.stringify(again.json));
    const sentAfter = app.telegram.memory.sent.filter(item => String(item.chat_id) === '900');
    assert.ok(sentAfter.some(item => item.text.includes('Готово')));
    assert.equal(sentAfter.filter(item => item.text === 'Новая задача\nВторая задача').length, 1);
    const manual = await request(app.port, 'POST', '/api/notifications/telegram', {cookie: anna, body: {}});
    assert.equal(manual.json.linked, true);
    for (const id of [901, 902]) {
      app.telegram.applyUpdate({update_id: id, message: {chat: {id, type: 'private'}, text: manual.json.code}});
    }
    assert.deepEqual(app.telegram.memory.sent.filter(x => x.text?.includes('Готово') && Number(x.chat_id) >= 901).map(x => String(x.chat_id)), ['901']);
    const local = await request(app.port, 'GET', '/api/notifications', {cookie: anna});
    assert.ok(local.json.items.some(item => item.refId === 'task-bell-2' && item.body === 'Вторая задача'));

    const tooBig = await request(app.port, 'POST', '/api/payments/invoice', {cookie: elena, body: {clientId: '4', amount: 90000, note: 'Много'}});
    assert.equal(tooBig.status, 409);
    assert.match(tooBig.json.error, /больше суммы сделки/);
    const invoice = await request(app.port, 'POST', '/api/payments/invoice', {cookie: elena, body: {clientId: '4', amount: 90000, note: 'Много', confirmOver: true}});
    assert.equal(invoice.status, 200, JSON.stringify(invoice.json));
    const paid = await request(app.port, 'POST', '/api/payments', {cookie: elena, body: {clientId: '4', amount: 10000, note: 'Часть'}});
    const card = paid.json.state.clients.find(item => item.id === '4');
    assert.equal(M.clientMoney(card).balance, 45000);

    const kp = {task: 'Сайт', solution: 'Форма', stages: '1. Макет', timeline: 'неделя', choice: 'Старт', variants: [{name: 'Старт', duration: 'неделя', discount: 0, fromPrice: false, lines: [{name: 'Сайт', unit: 'проект', qty: 1, price: 70000}]}]};
    const savedKp = await request(app.port, 'POST', '/api/kp/documents', {cookie: elena, body: {clientId: '4', document: kp}});
    assert.equal(savedKp.status, 200, JSON.stringify(savedKp.json));
    assert.equal(savedKp.json.state.clients.find(item => item.id === '4').amount, 55000);
    assert.equal(savedKp.json.state.clients.find(item => item.id === '4').kpChoice || '', '');

    const preview = await request(app.port, 'POST', '/api/mailing-selections/preview', {cookie: admin, body: {}});
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    assert.equal(preview.json.people.some(item => item.id === '5'), false);
    const withWon = await request(app.port, 'POST', '/api/mailing-selections/preview', {cookie: admin, body: {includeWon: true}});
    assert.equal(withWon.json.people.some(item => item.id === '5'), true);
    assert.ok(withWon.json.count > preview.json.count);

    const read = await request(app.port, 'POST', '/api/notifications/read', {cookie: anna, body: {all: true}});
    assert.equal(read.json.unread, 0);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
