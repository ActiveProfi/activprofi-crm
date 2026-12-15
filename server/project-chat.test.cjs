const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {openDatabase, migrate} = require('./db.cjs');
const {createAdmin} = require('./bootstrap.cjs');
const store = require('./store.cjs');
const {hashPassword} = require('./passwords.cjs');
const {start} = require('./app.cjs');
const chat = require('./project-chat.cjs');

// Только вымышленные адреса из зоны example.test и вымышленные телефоны.
const SECRET = 'ВНУТРЕННЕЕ-не-для-клиента-4417';

function baseDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-project-chat-'));
  const databasePath = path.join(dir, 'crm.sqlite');
  const db = openDatabase(databasePath);
  migrate(db);
  createAdmin(db, {adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ'});
  const state = store.load(db);
  const people = [['lead', 'Лидия', 'leader', 'lidia'], ['pm', 'Павел', 'pm', 'pavel'], ['dev', 'Денис', 'developer', 'denis'], ['dev2', 'Егор', 'developer', 'egor'], ['dev3', 'Глеб', 'developer', 'gleb'], ['sales', 'Елена', 'sales', 'elena'], ['ps', 'Пётр', 'presale', 'petr']];
  for (const [id, name, role, login] of people) state.users.push({id, name, role, active: true, login});
  state.projects.push({id: 'p1', title: 'Студия массажа', client: 'Анна', description: '', type: 'crm', status: 'Проектирование', leaderId: 'lead', pmId: 'pm', members: ['dev'], start: '2026-12-01', due: '2027-01-30', budget: 0, next: '', recipients: [{name: 'Анна', email: 'projectmail@example.test'}], board: {notes: [], links: [], comments: []}, mockup: {name: '', data: ''}});
  state.projects.push({id: 'p2', title: 'Чужой проект', client: 'Ольга', description: '', type: 'crm', status: 'Проектирование', leaderId: 'pm', pmId: '', members: [], start: '2026-12-01', due: '2027-01-30', budget: 0, next: '', recipients: [], board: {notes: [], links: [], comments: []}, mockup: {name: '', data: ''}});
  state.tasks.push({id: 't1', projectId: 'p1', title: 'Сделать экран записи', assigneeId: 'dev2', status: 'В работе', estimate: 4, remaining: 4, priority: 'Средний', due: '2026-12-20', log: [], comments: []});
  const pipe = state.pipelines[0];
  state.clients.push({id: 'anna', name: 'Анна Тестова', company: 'Альфа', phone: '+70000000001', email: 'anna@example.test', ownerId: 'sales', project: 'p1', pipelineId: pipe.id, stageId: pipe.stages[0].id, amount: 250000, notes: [], inLeadBase: false});
  store.save(db, state, {passwords: Object.fromEntries(people.map(([id, , , login]) => [id, hashPassword(login + '-pass-1')]))});
  db.close();
  return {dir, databasePath};
}

function request(port, method, pathname, {body, cookie} = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({hostname: '127.0.0.1', port, path: pathname, method, headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi', ...(cookie ? {Cookie: cookie} : {}), ...(data ? {'Content-Length': data.length} : {})}}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json; try { json = JSON.parse(text); } catch { json = {raw: text}; }
        resolve({status: res.statusCode, json, cookie: res.headers['set-cookie']});
      });
    });
    req.on('error', reject);
    req.end(data || undefined);
  });
}

async function login(port, name, password) {
  const res = await request(port, 'POST', '/api/auth/login', {body: {login: name, password}});
  assert.equal(res.status, 200, name);
  return res.cookie[0].split(';')[0];
}

function fakeSmtp(beforeAccept) {
  const messages = [];
  const server = net.createServer(socket => {
    let buffer = '';
    let mode = 'command';
    let body = '';
    const reply = line => socket.write(line + '\r\n');
    reply('220 fake ready');
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (mode === 'data') {
          if (line === '.') {
            messages.push(body);
            body = '';
            mode = 'command';
            if (beforeAccept) beforeAccept().then(() => reply('250 queued'));
            else reply('250 queued');
          }
          else body += line + '\n';
          continue;
        }
        const upper = line.toUpperCase();
        if (upper === 'DATA') { mode = 'data'; reply('354 go'); }
        else if (upper === 'QUIT') { reply('221 bye'); socket.end(); }
        else reply('250 ok');
      }
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({server, port: server.address().port, messages})));
}

function fakeImap(mailbox) {
  const server = net.createServer(socket => {
    let buffer = '';
    socket.write('* OK fake imap ready\r\n');
    socket.on('data', chunk => {
      buffer += chunk.toString('latin1');
      let index;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const [tag, cmd, ...rest] = line.split(' ');
        const upper = String(cmd).toUpperCase();
        if (upper === 'LOGIN') socket.write(tag + ' OK logged in\r\n');
        else if (upper === 'EXAMINE') {
          const next = Math.max(0, ...mailbox.messages.map(item => item.uid)) + 1;
          socket.write('* OK [UIDVALIDITY 77] ok\r\n* OK [UIDNEXT ' + next + '] ok\r\n' + tag + ' OK [READ-ONLY] done\r\n');
        } else if (upper === 'UID' && String(rest[0]).toUpperCase() === 'FETCH') {
          const range = rest[1];
          const what = rest.slice(2).join(' ');
          let picked;
          if (range.includes(':')) {
            const from = Number(range.split(':')[0]);
            picked = mailbox.messages.filter(item => item.uid >= from);
            if (!picked.length && mailbox.messages.length) picked = [mailbox.messages[mailbox.messages.length - 1]];
          } else picked = mailbox.messages.filter(item => item.uid === Number(range));
          let out = '';
          for (const item of picked) {
            const raw = Buffer.from(item.raw, 'utf8');
            if (/HEADER\.FIELDS/i.test(what)) {
              const head = Buffer.from('From: ' + item.from + '\r\n\r\n', 'utf8');
              out += '* ' + item.uid + ' FETCH (UID ' + item.uid + ' RFC822.SIZE ' + raw.length + ' BODY[HEADER.FIELDS (FROM)] {' + head.length + '}\r\n' + head.toString('latin1') + ')\r\n';
            } else out += '* ' + item.uid + ' FETCH (UID ' + item.uid + ' BODY[] {' + raw.length + '}\r\n' + raw.toString('latin1') + ')\r\n';
          }
          socket.write(Buffer.from(out + tag + ' OK fetch done\r\n', 'latin1'));
        } else if (upper === 'LOGOUT') { socket.write('* BYE\r\n' + tag + ' OK bye\r\n'); socket.end(); }
        else socket.write(tag + ' BAD unknown\r\n');
      }
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({server, port: server.address().port})));
}

function mail(from, subject, text) {
  return 'From: ' + from + '\r\nSubject: =?UTF-8?B?' + Buffer.from(subject).toString('base64') + '?=\r\nMessage-ID: <' + Math.random().toString(36).slice(2) + '@example.test>\r\nDate: Tue, 08 Dec 2026 10:00:00 +1000\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + Buffer.from(text).toString('base64') + '\r\n';
}

async function boot(extra = {}) {
  const {dir, databasePath} = baseDb();
  const app = await start({host: '127.0.0.1', port: 0, databasePath, seedDemo: false, adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ', sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, telegramBotToken: '', imapPoll: false, imapEnv: {}, smtp: {}, ...extra});
  return {app, dir};
}

async function logins(port) {
  const out = {};
  for (const [key, name, pass] of [['admin', 'admin', 'admin-pass-1'], ['lead', 'lidia', 'lidia-pass-1'], ['pm', 'pavel', 'pavel-pass-1'], ['dev', 'denis', 'denis-pass-1'], ['dev2', 'egor', 'egor-pass-1'], ['dev3', 'gleb', 'gleb-pass-1'], ['sales', 'elena', 'elena-pass-1'], ['ps', 'petr', 'petr-pass-1']]) out[key] = await login(port, name, pass);
  return out;
}

test('A-03: both Telegram routes protect links, history, files and stale confirmations', async () => {
  const {app, dir} = await boot();
  const db = openDatabase(path.join(dir, 'crm.sqlite'));
  try {
    const c = await logins(app.port);
    const bot = app.telegram;
    const chatId = '-100771';
    const base = '/api/projects/p1/client-chat/group';
    const legacy = '/api/telegram/link';
    const post = (cookie, url, extra = {}) => request(app.port, 'POST', url, {
      cookie, body: {chatId, scope: 'project', projectId: 'p1', ...extra},
    });
    const links = () => db.all('SELECT * FROM telegram_links ORDER BY scope, project_id');
    bot.memory.chats = [771, 772, 773].map(n => ({id: -100000 - n, type: 'supergroup', title: 'Group ' + n}));
    bot.memory.members = {};
    for (const group of bot.memory.chats) {
      bot.memory.members[group.id] = 'administrator';
      bot.applyUpdate({update_id: -group.id, message: {chat: group, message_id: 1, date: 1700000000,
        from: {id: 42, first_name: 'Test'}, caption: 'history', photo: [{file_id: 'photo'}]}});
    }
    assert.equal((await post(c.pm, legacy, {projectId: 'p2'})).status, 200);
    assert.equal((await post(c.lead, legacy, {chatId: '-100772'})).status, 200);
    const before = links();
    for (const url of [base + '/check', base + '/connect', legacy]) {
      const denied = await post(c.lead, url, {replace: true});
      assert.equal(denied.status, 403, url);
      assert.doesNotMatch(JSON.stringify(denied.json), /Group 771|Чужой проект|groupConfirmation/);
    }
    for (const url of [base, '/api/telegram']) {
      const list = await request(app.port, 'GET', url, {cookie: c.lead});
      assert.equal(list.status, 200);
      assert.doesNotMatch(JSON.stringify(list.json), /-100771|Group 771/);
    }
    assert.deepEqual(links(), before);
    const file = db.get('SELECT id FROM telegram_messages WHERE chat_id = ?', chatId).id;
    const get = (cookie, url) => request(app.port, 'GET', url, {cookie});
    const urls = ['/api/telegram/files/' + file, '/api/telegram/messages?chatId=' + chatId];
    for (const url of urls) assert.equal((await get(c.dev, url)).status, 403);
    bot.markRead({id: 'pm', role: 'pm'}, chatId);
    const data = () => [db.all('SELECT * FROM telegram_messages'), db.all('SELECT * FROM telegram_reads')];
    const saved = data();
    const confirmMove = async (cookie, url, extra = {}) => {
      const r = await post(cookie, url, extra);
      assert.equal(r.status, 409);
      assert.ok(r.json.groupConfirmation);
      return {...extra, replace: true, expected: r.json.groupConfirmation};
    };
    const stale = await confirmMove(c.pm, legacy);
    const swap = await confirmMove(c.lead, base + '/connect', {chatId: '-100773'});
    assert.equal((await post(c.lead, base + '/connect', swap)).status, 200);
    const changed = links();
    assert.equal((await post(c.pm, legacy, stale)).status, 409);
    assert.deepEqual(links(), changed);
    const move = await confirmMove(c.pm, legacy);
    db.run("CREATE TRIGGER fail_move BEFORE UPDATE ON telegram_links BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
    assert.throws(() => bot.linkChat({id: 'pm'}, chatId, 'project', 'p1', move), /test rollback/);
    assert.deepEqual(links(), changed);
    db.run('DROP TRIGGER fail_move');
    const repeats = await Promise.all([post(c.pm, legacy, move), post(c.pm, base + '/connect', move)]);
    assert.deepEqual(repeats.map(r => r.status), [200, 200]);
    assert.deepEqual(links().map(r => [r.project_id, r.chat_id]), [['p1', chatId]]);
    assert.deepEqual(data(), saved);
    for (const url of urls) assert.equal((await get(c.dev, url)).status, 200);
    for (const [scope, id] of [['team', ''], ['client', 'anna']]) {
      db.run('UPDATE telegram_links SET scope = ?, project_id = ?', scope, id);
      for (const url of [legacy, base + '/connect']) assert.equal((await post(c.pm, url)).status, 403);
      const adminMove = await confirmMove(c.admin, base + '/connect');
      assert.equal((await post(c.admin, base + '/connect', adminMove)).status, 200);
    }
    db.run("INSERT INTO telegram_links VALUES ('team', '', ?)", chatId);
    const ambiguous = links();
    assert.equal((await post(c.admin, legacy)).status, 403);
    assert.equal((await post(c.admin, base + '/connect')).status, 403);
    assert.equal((await post(c.admin, '/api/telegram/unlink')).status, 409);
    assert.deepEqual(links(), ambiguous);
  } finally {
    db.close();
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('migration 011 creates the project chat tables once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-project-chat-mig-'));
  const db = openDatabase(path.join(dir, 'crm.sqlite'));
  migrate(db);
  migrate(db);
  for (const table of ['project_discussion', 'project_chat_reads', 'project_client_log']) assert.ok(db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", table), table);
  assert.equal(db.all("SELECT id FROM schema_migrations WHERE id = '011-project-chat'").length, 1);
  db.close();
  fs.rmSync(dir, {recursive: true, force: true});
});

test('mentions are matched by login, case-insensitively, and only among participants', () => {
  const people = [{id: 'a', login: 'Denis'}, {id: 'b', login: 'lidia'}];
  assert.deepEqual(chat.mentionsIn('@denis, глянь; а @LIDIA.', people).map(item => item.id), ['a', 'b']);
  assert.deepEqual(chat.mentionsIn('почта test@denis.example.test и @нет', people).map(item => item.id), []);
});

test('discussion: only staff of the project read and write, authors and admin delete, mentions notify', async () => {
  const {app, dir} = await boot();
  try {
    const c = await logins(app.port);
    const url = '/api/projects/p1/discussion';
    assert.equal((await request(app.port, 'GET', url)).status, 401);
    for (const who of ['admin', 'lead', 'pm', 'dev', 'dev2']) assert.equal((await request(app.port, 'GET', url, {cookie: c[who]})).status, 200, who);
    for (const who of ['dev3', 'sales', 'ps']) {
      assert.equal((await request(app.port, 'GET', url, {cookie: c[who]})).status, 403, who);
      assert.equal((await request(app.port, 'POST', url, {cookie: c[who], body: {text: 'я чужой'}})).status, 403, who);
    }
    assert.equal((await request(app.port, 'GET', '/api/projects/p2/discussion', {cookie: c.dev})).status, 403, 'исполнитель другого проекта');
    assert.equal((await request(app.port, 'GET', '/api/projects/nope/discussion', {cookie: c.admin})).status, 404);

    assert.equal((await request(app.port, 'POST', url, {cookie: c.lead, body: {text: '   '}})).status, 400);
    assert.equal((await request(app.port, 'POST', url, {cookie: c.lead, body: {text: 'я'.repeat(4001)}})).status, 400);
    const first = await request(app.port, 'POST', url, {cookie: c.lead, body: {text: '@denis посмотри макет, @gleb тебя не касается, @egor и тебя тоже'}});
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const message = first.json.messages.at(-1);
    assert.equal(message.author, 'Лидия');
    assert.equal(message.roleLabel, 'Проджект');
    assert.ok(message.at && message.mine && message.canDelete);
    assert.deepEqual(message.mentions.map(item => item.login).sort(), ['denis', 'egor']);
    assert.ok(first.json.people.some(item => item.login === 'denis') && !first.json.people.some(item => item.login === 'gleb'), 'в списке только участники');

    const bell = await request(app.port, 'GET', '/api/notifications', {cookie: c.dev});
    const item = bell.json.items.find(entry => entry.kind === 'project-mention');
    assert.ok(item, 'уведомление @упомянутому');
    assert.equal(item.refKind, 'project');
    assert.equal(item.refId, 'p1');
    assert.equal((await request(app.port, 'GET', '/api/notifications', {cookie: c.dev3})).json.items.filter(entry => entry.kind === 'project-mention').length, 0, 'не участник не получает');
    assert.equal((await request(app.port, 'GET', '/api/notifications', {cookie: c.lead})).json.items.filter(entry => entry.kind === 'project-mention').length, 0, 'автору не шлём');

    const unread = await request(app.port, 'GET', '/api/projects/p1/chat-summary', {cookie: c.pm});
    assert.equal(unread.json.discussionUnread, 1);
    assert.equal((await request(app.port, 'GET', '/api/projects/p1/chat-summary', {cookie: c.lead})).json.discussionUnread, 0, 'свои не считаются');
    assert.equal((await request(app.port, 'POST', url + '/read', {cookie: c.pm})).status, 200);
    assert.equal((await request(app.port, 'GET', '/api/projects/p1/chat-summary', {cookie: c.pm})).json.discussionUnread, 0);

    const own = await request(app.port, 'POST', url, {cookie: c.dev, body: {text: 'Принял'}});
    const ownId = own.json.messages.at(-1).id;
    assert.equal((await request(app.port, 'DELETE', url + '/' + ownId, {cookie: c.pm})).status, 403, 'чужое сообщение удалить нельзя');
    assert.equal((await request(app.port, 'DELETE', url + '/' + ownId, {cookie: c.dev3})).status, 403);
    const view = await request(app.port, 'GET', url, {cookie: c.pm});
    assert.equal(view.json.messages.find(entry => entry.id === ownId).canDelete, false);
    assert.equal((await request(app.port, 'DELETE', url + '/' + ownId, {cookie: c.dev})).status, 200);
    const other = await request(app.port, 'POST', url, {cookie: c.dev2, body: {text: 'Тест, удалю'}});
    assert.equal((await request(app.port, 'DELETE', url + '/' + other.json.messages.at(-1).id, {cookie: c.admin})).status, 200, 'админ удаляет любое');
    const after = await request(app.port, 'GET', url, {cookie: c.lead});
    assert.deepEqual(after.json.messages.map(entry => entry.text.slice(0, 5)), ['@deni']);
    assert.equal((await request(app.port, 'DELETE', url + '/999999', {cookie: c.admin})).status, 404);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('internal discussion never reaches the client: Telegram, mail, client card, feed', async () => {
  const smtp = await fakeSmtp();
  const {app, dir} = await boot({smtp: {host: '127.0.0.1', port: String(smtp.port), secure: '0', user: '', pass: '', from: 'crm@example.test', fromName: 'АктивПрофи'}});
  try {
    const c = await logins(app.port);
    app.telegram.applyUpdate({update_id: 1, message: {message_id: 500, date: 1765000000, chat: {id: -100777, type: 'supergroup', title: 'Альфа · АктивПрофи'}, from: {id: 9001, first_name: 'Анна'}, text: 'Добрый день'}});
    assert.equal((await request(app.port, 'POST', '/api/telegram/link', {cookie: c.lead, body: {chatId: '-100777', scope: 'project', projectId: 'p1'}})).status, 200);
    assert.equal((await request(app.port, 'POST', '/api/projects/p1/discussion', {cookie: c.lead, body: {text: SECRET + ' цена, сроки, @denis'}})).status, 201);
    assert.equal((await request(app.port, 'POST', '/api/projects/p1/discussion', {cookie: c.dev, body: {text: SECRET + ' второе'}})).status, 201);

    const sentToClient = await request(app.port, 'POST', '/api/projects/p1/client-chat/telegram', {cookie: c.lead, body: {chatId: '-100777', confirmTo: 'группа «Альфа · АктивПрофи»', text: 'Здравствуйте! Макет готов.'}});
    assert.equal(sentToClient.status, 200, JSON.stringify(sentToClient.json));
    const mailed = await request(app.port, 'POST', '/api/projects/p1/client-chat/mail', {cookie: c.lead, body: {to: 'anna@example.test', confirmTo: 'anna@example.test', subject: 'Макет', text: 'Макет во вложенной ссылке'}});
    assert.equal(mailed.status, 200, JSON.stringify(mailed.json));

    const everything = JSON.stringify([
      app.telegram.memory.sent,
      smtp.messages,
      sentToClient.json,
      mailed.json,
      (await request(app.port, 'GET', '/api/projects/p1/client-chat', {cookie: c.admin})).json,
      (await request(app.port, 'GET', '/api/telegram/messages?chatId=-100777', {cookie: c.admin})).json,
      (await request(app.port, 'GET', '/api/workspace', {cookie: c.admin})).json,
    ]);
    assert.ok(!everything.includes(SECRET), 'внутреннее сообщение не попало в Telegram, почту, карточку клиента и ленту клиента');
    assert.ok(everything.includes('Макет готов'), 'а сообщение клиенту на месте');
    const db = openDatabase(app.databasePath || app.config?.databasePath || path.join(dir, 'crm.sqlite'));
    const log = db.all('SELECT text FROM project_client_log');
    assert.equal(log.length, 2);
    assert.ok(!JSON.stringify(log).includes(SECRET));
    assert.equal(db.get('SELECT COUNT(*) AS n FROM telegram_messages WHERE text LIKE ?', '%' + SECRET + '%').n, 0);
    db.close();
  } finally {
    await app.close();
    smtp.server.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('client chat: access rights, confirmation, Telegram group of the project, mail rules', async () => {
  const smtp = await fakeSmtp();
  const {app, dir} = await boot({smtp: {host: '127.0.0.1', port: String(smtp.port), secure: '0', user: '', pass: '', from: 'crm@example.test', fromName: 'АктивПрофи'}});
  try {
    const c = await logins(app.port);
    const base = '/api/projects/p1/client-chat';
    for (const who of ['dev3', 'sales', 'ps']) assert.equal((await request(app.port, 'GET', base, {cookie: c[who]})).status, 403, who);
    assert.equal((await request(app.port, 'GET', '/api/projects/p2/client-chat', {cookie: c.lead})).status, 403, 'чужой проект');
    app.telegram.applyUpdate({update_id: 1, message: {message_id: 500, date: 1765000000, chat: {id: -100777, type: 'supergroup', title: 'Альфа · АктивПрофи'}, from: {id: 9001, first_name: 'Анна'}, text: 'Добрый день, жду макет'}});
    const empty = await request(app.port, 'GET', base, {cookie: c.lead});
    assert.equal(empty.status, 200);
    assert.equal(empty.json.clientVisible, true);
    assert.equal(empty.json.telegram.groups.length, 0);
    assert.deepEqual(empty.json.telegram.candidates.map(item => item.title), ['Альфа · АктивПрофи']);
    assert.equal((await request(app.port, 'GET', base, {cookie: c.dev})).json.telegram.candidates.length, 0, 'привязывать может руководитель или админ');
    assert.equal((await request(app.port, 'POST', '/api/telegram/link', {cookie: c.dev, body: {chatId: '-100777', scope: 'project', projectId: 'p1'}})).status, 403);
    assert.equal((await request(app.port, 'POST', '/api/telegram/link', {cookie: c.pm, body: {chatId: '-100777', scope: 'project', projectId: 'p1'}})).status, 200);

    const linked = await request(app.port, 'GET', base, {cookie: c.dev});
    assert.equal(linked.json.telegram.groups[0].title, 'Альфа · АктивПрофи');
    assert.ok(linked.json.feed.some(item => item.channel === 'telegram' && item.direction === 'in' && item.author === 'Анна' && /жду макет/.test(item.text)), 'входящее из группы в ленте проекта');
    assert.equal(linked.json.mail.canSend, false, 'исполнитель без прав на почту');
    assert.deepEqual(linked.json.mail.emails, []);

    const text = 'Здравствуйте! Прислали макет.';
    assert.equal((await request(app.port, 'POST', base + '/telegram', {cookie: c.dev, body: {chatId: '-100777', text}})).status, 400, 'нужно подтверждение получателя');
    assert.equal((await request(app.port, 'POST', base + '/telegram', {cookie: c.dev, body: {chatId: '-100777', confirmTo: 'другая группа', text}})).status, 400);
    assert.equal((await request(app.port, 'POST', base + '/telegram', {cookie: c.dev, body: {chatId: '-100888', confirmTo: 'группа «Чужая»', text}})).status, 400, 'чужая группа');
    assert.equal((await request(app.port, 'POST', base + '/telegram', {cookie: c.sales, body: {chatId: '-100777', confirmTo: 'группа «Альфа · АктивПрофи»', text}})).status, 403);
    assert.equal(app.telegram.memory.sent.length, 0, 'до подтверждения ничего не ушло');
    const sent = await request(app.port, 'POST', base + '/telegram', {cookie: c.dev, body: {chatId: '-100777', confirmTo: 'группа «Альфа · АктивПрофи»', text}});
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    assert.equal(app.telegram.memory.sent.length, 1);
    assert.ok(sent.json.feed.some(item => item.direction === 'out' && item.channel === 'telegram' && /Прислали макет/.test(item.text)));

    // Почта: только руководитель/РП/менеджер клиента, только на адреса клиента проекта, с подтверждением.
    assert.equal((await request(app.port, 'POST', base + '/mail', {cookie: c.dev, body: {to: 'anna@example.test', confirmTo: 'anna@example.test', text}})).status, 403);
    assert.equal((await request(app.port, 'POST', base + '/mail', {cookie: c.lead, body: {to: 'stranger@example.test', confirmTo: 'stranger@example.test', text}})).status, 400);
    assert.equal((await request(app.port, 'POST', base + '/mail', {cookie: c.lead, body: {to: 'anna@example.test', text}})).status, 400);
    assert.equal((await request(app.port, 'POST', base + '/mail', {cookie: c.lead, body: {to: 'anna@example.test', confirmTo: 'anna@example.test', text: ' '}})).status, 400);
    assert.equal(smtp.messages.length, 0);
    const leadView = await request(app.port, 'GET', base, {cookie: c.lead});
    assert.deepEqual(leadView.json.mail.emails.sort(), ['anna@example.test', 'projectmail@example.test']);
    assert.equal(leadView.json.mail.send, true);
    const outside = 'outside@example.test';
    assert.equal((await request(app.port, 'POST', base + '/mail', {cookie: c.pm, body: {to: outside, confirmTo: outside, text: 'Тест'}})).status, 400);
    assert.equal(smtp.messages.length, 0);
    const mailed = await request(app.port, 'POST', base + '/mail', {cookie: c.pm, body: {to: 'projectmail@example.test', confirmTo: 'projectmail@example.test', subject: 'Сроки', text: 'Пришлём в пятницу.'}});
    assert.equal(mailed.status, 200, JSON.stringify(mailed.json));
    assert.equal(smtp.messages.length, 1);
    assert.match(smtp.messages[0], /To: <projectmail@example\.test>/);
    assert.ok(mailed.json.feed.some(item => item.channel === 'email' && item.direction === 'out' && item.status === 'sent' && item.subject === 'Сроки'));
    assert.ok(!(await request(app.port, 'GET', base, {cookie: c.dev})).json.feed.some(item => item.channel === 'email'), 'письма видят только те, кто может писать');
    const read = await request(app.port, 'POST', base + '/read', {cookie: c.dev});
    assert.equal(read.status, 200);
  } finally {
    await app.close();
    smtp.server.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('client chat shows «не подключено» and does not crash without mail and Telegram settings', async () => {
  const {app, dir} = await boot({telegramMock: false});
  try {
    const c = await logins(app.port);
    const res = await request(app.port, 'GET', '/api/projects/p1/client-chat', {cookie: c.lead});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.telegram.connected, false);
    assert.equal(res.json.mail.send, false);
    assert.equal(res.json.mail.receive.configured, false);
    assert.deepEqual(res.json.feed, []);
    const tg = await request(app.port, 'POST', '/api/projects/p1/client-chat/telegram', {cookie: c.lead, body: {chatId: '-1', confirmTo: 'x', text: 'привет'}});
    assert.equal(tg.status, 400);
    const mailed = await request(app.port, 'POST', '/api/projects/p1/client-chat/mail', {cookie: c.lead, body: {to: 'anna@example.test', confirmTo: 'anna@example.test', text: 'Письмо без почты'}});
    assert.equal(mailed.status, 400);
    assert.match(mailed.json.error, /не подключена/);
    const after = await request(app.port, 'GET', '/api/projects/p1/client-chat', {cookie: c.lead});
    assert.ok(after.json.feed.some(item => item.channel === 'email' && item.status === 'draft'), 'неотправленное помечено черновиком, а не «отправлено»');
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('client replies by email appear in the project feed', async () => {
  const mailbox = {messages: [{uid: 3, from: 'old@example.test', raw: mail('old@example.test', 'Старое', 'старое письмо')}]};
  const imap = await fakeImap(mailbox);
  const {app, dir} = await boot({imapEnv: {IMAP_HOST: '127.0.0.1', IMAP_PORT: String(imap.port), IMAP_SECURE: '0', SMTP_USER: 'crm@example.test', SMTP_PASS: 'app-pass'}});
  try {
    const c = await logins(app.port);
    assert.equal((await request(app.port, 'POST', '/api/presale/mail-check', {cookie: c.admin})).status, 200);
    mailbox.messages.push({uid: 4, from: 'Анна <anna@example.test>', raw: mail('Анна <anna@example.test>', 'Re: Макет', 'Макет согласован, спасибо.')});
    mailbox.messages.push({uid: 5, from: 'bank@example.test', raw: mail('bank@example.test', 'Выписка', 'конфиденциально')});
    assert.equal((await request(app.port, 'POST', '/api/presale/mail-check', {cookie: c.admin})).json.status.imported, 1);
    const view = await request(app.port, 'GET', '/api/projects/p1/client-chat', {cookie: c.lead});
    assert.equal(view.json.mail.receive.configured, true);
    const incoming = view.json.feed.filter(item => item.channel === 'email' && item.direction === 'in');
    assert.equal(incoming.length, 1);
    assert.match(incoming[0].text, /Макет согласован/);
    assert.ok(!JSON.stringify(view.json).includes('конфиденциально'));
    assert.ok(!(await request(app.port, 'GET', '/api/projects/p1/client-chat', {cookie: c.dev})).json.feed.some(item => item.channel === 'email'), 'без прав на почту письма не видны');
  } finally {
    await app.close();
    imap.server.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('LK block «Сообщения по проектам»: unread per project, mentions, read on opening, rights on server', async () => {
  const {app, dir} = await boot();
  try {
    const c = await logins(app.port);
    const inbox = async who => (await request(app.port, 'GET', '/api/project-chat/inbox', {cookie: c[who]})).json;
    assert.equal((await request(app.port, 'GET', '/api/project-chat/inbox')).status, 401);
    assert.equal((await inbox('admin')).total, 0);

    // Лидия (руководитель p1) пишет Егору (@egor, исполнитель задачи) и просто команде.
    assert.equal((await request(app.port, 'POST', '/api/projects/p1/discussion', {cookie: c.lead, body: {text: 'Коллеги, план на неделю'}})).status, 201);
    assert.equal((await request(app.port, 'POST', '/api/projects/p1/discussion', {cookie: c.lead, body: {text: '@egor проверь экран записи'}})).status, 201);

    const admin = await inbox('admin');
    assert.equal(admin.total, 2);
    assert.equal(admin.items[0].title, 'Студия массажа');
    assert.equal(admin.items[0].author, 'Лидия');
    assert.equal(admin.items[0].unanswered, 2);
    assert.equal(admin.items[0].chat, 'internal');
    assert.equal(admin.items[0].mentioned, false);
    assert.match(admin.items[0].preview, /план на неделю/, 'показываем первое сообщение без ответа — к нему ведёт клик');
    assert.equal(admin.items[0].fullProject, true);

    const egor = await inbox('dev2');
    assert.equal(egor.total, 2);
    assert.equal(egor.mentioned, undefined);
    assert.equal(egor.items[0].mentioned, true, 'пометка «вас упомянули»');
    assert.equal((await inbox('lead')).total, 0, 'свои сообщения не считаются');
    assert.equal((await inbox('dev3')).total, 0, 'чужой проект не показывается');
    assert.equal((await inbox('sales')).total, 0);

    // Прочтение (открытие вкладки) отметку «без ответа» не снимает.
    assert.equal((await request(app.port, 'POST', '/api/projects/p1/discussion/read', {cookie: c.admin})).status, 200);
    assert.equal((await inbox('admin')).total, 2, 'прочитал, но не ответил — остаётся');
    // Снимает только собственный ответ в этом чате.
    assert.equal((await request(app.port, 'POST', '/api/projects/p1/discussion', {cookie: c.admin, body: {text: 'Ответ администратора'}})).status, 201);
    assert.equal((await inbox('admin')).total, 0);
    assert.equal((await inbox('dev2')).total, 3, 'у других остаётся, плюс ответ админа');

    // Удалённое сообщение не считается.
    const list = await request(app.port, 'GET', '/api/projects/p1/discussion', {cookie: c.lead});
    const second = list.json.messages.filter(item => item.author === 'Лидия').at(-1).id;
    assert.equal((await request(app.port, 'DELETE', '/api/projects/p1/discussion/' + second, {cookie: c.lead})).status, 200);
    assert.equal((await inbox('dev2')).total, 2);

    // Чужая роль без проекта ничего не видит, доступ к самому чату проверяет сервер.
    assert.equal((await request(app.port, 'GET', '/api/projects/p2/discussion', {cookie: c.dev3})).status, 403);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('presale listed as project member can use the internal chat, and a mentioned outsider can reply', async () => {
  const {app, dir} = await boot();
  try {
    const c = await logins(app.port);
    // presale-test входит в участники p1 (как на проде), но у роли нет права на раздел «Проекты».
    const db = openDatabase(path.join(dir, 'crm.sqlite'));
    const state = store.load(db);
    state.projects.find(p => p.id === 'p1').members.push('ps');
    store.save(db, state);
    db.close();
    assert.equal((await request(app.port, 'GET', '/api/projects/p1/discussion', {cookie: c.ps})).status, 200);
    assert.equal((await request(app.port, 'POST', '/api/projects/p1/discussion', {cookie: c.ps, body: {text: 'Вопрос по ТЗ от пресейла'}})).status, 201);
    const lead = (await request(app.port, 'GET', '/api/project-chat/inbox', {cookie: c.lead})).json;
    assert.equal(lead.total, 1);
    assert.equal(lead.items[0].author, 'Пётр');
    const ps = (await request(app.port, 'GET', '/api/project-chat/inbox', {cookie: c.ps})).json;
    assert.equal(ps.total, 0);

    // Глеб не участник: чат ему закрыт, пока его не упомянули.
    assert.equal((await request(app.port, 'GET', '/api/projects/p1/discussion', {cookie: c.dev3})).status, 403);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('LK «Мои сообщения»: client chat — client message without our reply; cleared after we reply in that chat', async () => {
  const {app, dir} = await boot();
  try {
    const c = await logins(app.port);
    const inbox = async who => (await request(app.port, 'GET', '/api/project-chat/inbox', {cookie: c[who]})).json;
    const db = openDatabase(path.join(dir, 'crm.sqlite'));
    db.run("INSERT INTO telegram_chats (chat_id, title, username, chat_type, updated_at) VALUES ('-100777', 'Группа с клиентом', '', 'supergroup', '2026-12-10T00:00:00Z')");
    db.run("INSERT INTO telegram_links (scope, project_id, chat_id) VALUES ('project', 'p1', '-100777')");
    const put = (mid, crm, name, text, at) => db.run('INSERT INTO telegram_messages (chat_id, message_id, tg_user_id, tg_username, tg_name, crm_user_id, text, kind, file_id, file_name, reply_to, edited, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)', '-100777', mid, '', '', name, crm, text, 'text', '', '', '', at);
    put('901', '', 'Group', 'Сообщение без текста', '2026-12-10T01:00:00Z');
    put('902', '', 'Анна', 'Когда будет готов макет?', '2026-12-10T02:00:00Z');
    db.close();
    const lead = await inbox('lead');
    const clientItems = lead.items.filter(item => item.chat === 'client');
    assert.equal(clientItems.length, 1, 'служебное «Сообщение без текста» не считается');
    assert.equal(clientItems[0].unanswered, 1);
    assert.equal(clientItems[0].messageId, 'tg-2');
    assert.match(clientItems[0].preview, /макет/);

    // Ответ руководителя клиенту через CRM.
    const sent = await request(app.port, 'POST', '/api/projects/p1/client-chat/telegram', {cookie: c.lead, body: {chatId: '-100777', confirmTo: 'группа «Группа с клиентом»', text: 'Макет будет в пятницу'}});
    assert.equal(sent.status, 200, JSON.stringify(sent.json.error));
    assert.equal((await inbox('lead')).items.filter(item => item.chat === 'client').length, 0);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('BS-02: task edits preserve discussion boundaries and authorized assignments', async () => {
  const {app, dir} = await boot();
  try {
    const c = await logins(app.port);
    const call = (cookie, method, url, body) => request(app.port, method, url, {cookie, body});
    const created = await call(c.sales, 'POST', '/api/tasks', {clientId: 'anna', title: 'Call', due: '2027-01-01'});
    assert.equal(created.status, 201);
    const task = created.json.state.tasks.find(row => row.title === 'Call');
    const discussion = '/api/projects/p2/discussion';
    assert.equal((await call(c.sales, 'GET', discussion)).status, 403);
    assert.equal((await call(c.sales, 'PATCH', '/api/tasks/' + task.id, {projectId: 'p2'})).status, 403);
    assert.equal((await call(c.sales, 'GET', discussion)).status, 403);
    assert.equal((await call(c.sales, 'POST', discussion, {text: 'blocked'})).status, 403);
    const edit = body => call(c.admin, 'PATCH', '/api/tasks/t1', body);
    for (const body of [{projectId: ''}, {projectId: 'p2'}, {support: true}, {timeEntries: [{}]}, {completedAt: '2020-01-01'}]) {
      assert.equal((await edit(body)).status, 403);
    }
    assert.equal((await call(c.dev2, 'GET', '/api/projects/p1/discussion')).status, 200);
    const result = await edit({assigneeId: 'dev', reviewerId: 'dev', remaining: 3, title: 'Updated'});
    assert.equal(result.status, 200);
    const updated = result.json.state.tasks.find(row => row.id === 't1');
    assert.equal(updated.priority, 'Средний');
    assert.equal(updated.assigneeId, 'dev');
    assert.equal(updated.reviewerId, 'dev');
    assert.equal((await call(c.dev, 'GET', '/api/projects/p1/discussion')).status, 200);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

for (const revoke of ['project', 'account', 'session']) {
  test('AE-01: SMTP acknowledgement after revoking ' + revoke, async t => {
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const smtp = await fakeSmtp(() => { entered.resolve(); return resume.promise; });
    const {app, dir} = await boot({smtp: {host: '127.0.0.1', port: String(smtp.port), secure: '0', from: 'crm@example.test'}});
    const db = openDatabase(path.join(dir, 'crm.sqlite'));
    t.after(async () => {
      resume.resolve();
      await app.close();
      smtp.server.close();
      db.close();
      fs.rmSync(dir, {recursive: true, force: true});
    });
    const state = store.load(db);
    state.projects.find(p => p.id === 'p1').members.push('sales');
    store.save(db, state);
    const cookie = await login(app.port, 'elena', 'elena-pass-1');
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const url = '/api/projects/p1/client-chat';
    const to = 'anna@example.test';
    const post = () => request(app.port, 'POST', url + '/mail', {cookie, body: {to, confirmTo: to, text: 'in flight'}});
    const pending = post();
    await Promise.race([entered.promise, pending.then(r => assert.fail('SMTP not reached: ' + r.status))]);
    if (revoke === 'project') {
      const current = store.load(db);
      current.projects.find(p => p.id === 'p1').members = ['dev'];
      store.save(db, current);
    } else {
      const access = accountDisabled => request(app.port, 'POST', '/api/employees/access', {
        cookie: admin, body: {id: 'sales', accountDisabled, revision: store.revision(db)},
      });
      assert.equal((await access(true)).status, 200);
      if (revoke === 'session') assert.equal((await access(false)).status, 200);
    }
    resume.resolve();
    const result = await pending;
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, {sent: true});
    const after = store.load(db);
    assert.deepEqual(after.clients.find(c => c.id === 'anna').notes, []);
    assert.equal(after.externalMessages?.length || 0, 0);
    assert.equal(after.users.find(u => u.id === 'sales').accountDisabled, revoke === 'account');
    const denied = revoke === 'project' ? 403 : 401;
    assert.equal((await request(app.port, 'GET', url, {cookie})).status, denied);
    assert.equal((await post()).status, denied);
    assert.equal(smtp.messages.length, 1);
    assert.deepEqual(db.all('SELECT status FROM project_client_log').map(r => r.status), ['sent']);
  });
}

test('AE-02: inbox follows client group access and current bindings', async t => {
  const {app, dir} = await boot();
  const db = openDatabase(path.join(dir, 'crm.sqlite'));
  t.after(async () => { db.close(); await app.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const state = store.load(db);
  state.projects.find(p => p.id === 'p1').members.push('sales');
  const anna = state.clients.find(c => c.id === 'anna');
  state.clients.push({...anna, id: 'other', ownerId: 'lead', phone: '', email: 'other@example.test'});
  store.save(db, state);
  const cookie = await login(app.port, 'elena', 'elena-pass-1');
  const get = async url => {
    const res = await request(app.port, 'GET', url, {cookie});
    assert.equal(res.status, 200);
    return res.json;
  };
  const inbox = () => get('/api/project-chat/inbox');
  const receive = (id, name) => app.telegram.applyUpdate({update_id: id, message: {
    message_id: id, date: 1765000000 + id, chat: {id: -id, type: 'supergroup', title: name},
    from: {id, first_name: name}, text: name + ' text'
  }});
  const link = (client, id) => db.run("INSERT INTO telegram_links VALUES ('client', ?, ?)", client, String(-id));
  receive(101, 'Hidden');
  link('other', 101);
  const empty = {total: 0, projects: 0, items: []};
  assert.deepEqual((await get('/api/projects/p1/client-chat')).telegram.groups, []);
  assert.deepEqual(await inbox(), empty);
  receive(102, 'Visible');
  link('anna', 102);
  const visible = await inbox();
  assert.equal(visible.total, 1);
  assert.equal(visible.items[0].preview, 'Visible text');
  assert.deepEqual((await get('/api/projects/p1/client-chat')).telegram.groups.map(g => g.chatId), ['-102']);
  const actor = {id: 'sales'};
  assert.deepEqual(chat.inbox(db, actor), empty);
  assert.deepEqual(chat.inbox(db, actor, {telegram: {canSeeChat: app.telegram.canSeeChat, status: () => ({connected: false})}}), visible);
  db.run("DELETE FROM telegram_links WHERE scope = 'client'");
  assert.deepEqual(await inbox(), empty);
  link('anna', 102);
  assert.deepEqual(await inbox(), visible);
  db.run("UPDATE telegram_links SET project_id = 'other' WHERE scope = 'client'");
  assert.deepEqual(await inbox(), empty);
});

test('AE-01: journal replies clear only my pending messages and survive recipient removal', async t => {
  const {dir, databasePath} = baseDb();
  const db = openDatabase(databasePath);
  t.after(() => { db.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const me = {id: 'pm'}, lead = {id: 'lead'};
  const state = store.load(db);
  state.conversations.push({id: 'c', clientId: 'anna', channelId: 'email', demo: false, readBy: {}});
  state.externalMessages.push({id: 'm', conversationId: 'c', direction: 'inbound', text: 'question', at: '2020-01-01', sequence: 1});
  store.save(db, state);
  const to = 'projectmail@example.test';
  const sent = [];
  const smtp = {settings: {configured: true}, send: async m => sent.push(m.to)};
  const send = (text, transport) => chat.sendMail(db, me, 'p1', {to, confirmTo: to, text}, transport);
  const view = user => chat.clientChat(db, user, 'p1');
  assert.equal(chat.inbox(db, me).total, 1);
  await assert.rejects(send('draft'), /не подключена/);
  await assert.rejects(send('failed', {...smtp, send: async () => { throw Error('offline'); }}), /offline/);
  assert.equal(chat.inbox(db, me).total, 1);
  await send('answer', smtp);
  assert.equal(chat.inbox(db, me).total, 0);
  assert.equal(chat.inbox(db, lead).total, 1);
  assert.deepEqual(view(lead).feed.map(m => m.text), ['question', 'answer']);
  const next = store.load(db);
  assert.equal(next.externalMessages.length, 1);
  next.projects.find(p => p.id === 'p1').recipients = [];
  store.save(db, next);
  assert.equal(chat.inbox(db, me).total, 0);
  assert.deepEqual(view(me).feed.map(m => m.text).sort(), ['answer', 'draft', 'failed', 'question']);
  assert.deepEqual(view(lead).feed.map(m => m.text), ['question']);
  assert.deepEqual(view(me).mail.emails, ['anna@example.test']);
  await assert.rejects(send('stale', smtp), /Можно написать/);
  assert.deepEqual(sent, [to]);
  next.externalMessages.push({id: 'new', conversationId: 'c', direction: 'inbound', text: 'later', at: '2099-01-01', sequence: 2});
  store.save(db, next);
  assert.deepEqual(chat.inbox(db, me).items.map(item => item.preview), ['later']);
});

test('AE-01: project mail scopes, private drafts and recipient binding', async t => {
  const {dir, databasePath} = baseDb();
  const db = openDatabase(databasePath);
  t.after(() => { db.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const state = store.load(db);
  state.projects.find(p => p.id === 'p1').members.push('sales');
  const anna = state.clients.find(c => c.id === 'anna');
  state.clients.push({...anna, id: 'other', ownerId: 'lead', phone: '', email: 'other@example.test'});
  const sales = {id: 'sales'}, lead = {id: 'lead'};
  const view = (user = sales) => chat.clientChat(db, user, 'p1');
  const sent = [];
  const smtp = {settings: {configured: true}, send: async m => sent.push(m)};
  const send = (to, text, transport) => chat.sendMail(db, sales, 'p1', {to, confirmTo: to, text}, transport);
  store.save(db, state);
  const loaded = store.load(db);
  for (const id of ['anna', 'other']) {
    loaded.conversations.push({id, clientId: id, channelId: 'email', demo: false, readBy: {}});
    loaded.externalMessages.push({id, conversationId: id, direction: 'inbound', text: id, at: '2026-12-01', sequence: 1});
  }
  loaded.externalMessages.push({id: 'private', conversationId: 'anna', direction: 'outbound', status: 'draft', authorId: 'lead', text: 'private', sequence: 2});
  store.save(db, loaded);
  assert.deepEqual(view().feed.map(m => m.text), ['anna']);
  assert.equal(view(lead).feed.length, 3);
  const inbox = chat.inbox(db, sales);
  assert.equal(inbox.total, 1);
  assert.equal(inbox.items[0].preview, 'anna');
  assert.deepEqual(view().mail.emails, ['anna@example.test', 'projectmail@example.test']);
  await assert.rejects(send('other@example.test', 'blocked', smtp));
  assert.equal(sent.length, 0);
  assert.equal(db.all('SELECT * FROM project_client_log').length, 0);
  const shared = 'projectmail@example.test';
  await assert.rejects(send(shared, 'mine'), /не подключена/);
  assert.ok(view().feed.some(m => m.text === 'mine' && m.status === 'draft'));
  assert.ok(!view(lead).feed.some(m => m.text === 'mine'));
  await send(shared, 'project', smtp);
  assert.ok(view(lead).feed.some(m => m.text === 'project'));
  await send(anna.email, 'normal', smtp);
  assert.equal(view().feed.filter(m => m.text === 'normal').length, 1);
  const current = store.load(db);
  assert.equal(current.externalMessages.length, 4);
  current.clients.find(c => c.id === 'other').email = shared;
  store.save(db, current);
  await send(shared, 'duplicate', smtp);
  assert.equal(store.load(db).externalMessages.length, 4);
  assert.ok(view().feed.some(m => m.text === 'duplicate'));
  await assert.rejects(send(shared, 'failed', {settings: smtp.settings, send: async () => { throw Error('offline'); }}), /offline/);
  assert.ok(view().feed.some(m => m.status === 'error'));
  await send(anna.email, 'in flight', {settings: smtp.settings, send: async () => {
    const revoked = store.load(db);
    revoked.clients.find(c => c.id === 'anna').ownerId = 'lead';
    store.save(db, revoked);
  }});
  assert.equal(store.load(db).externalMessages.length, 4);
  assert.ok(!view(lead).feed.some(m => m.text === 'in flight'));
  await assert.rejects(send(shared, 'stale', smtp));
  assert.equal(sent.length, 3);
  assert.deepEqual(view().feed, []);

  const empty = store.load(db);
  empty.projects.find(p => p.id === 'p2').recipients = [{email: shared}];
  store.save(db, empty);
  const pm = {id: 'pm'};
  await assert.rejects(chat.sendMail(db, pm, 'p2', {to: shared, confirmTo: shared, text: 'standalone'}), /не подключена/);
  assert.deepEqual(chat.clientChat(db, pm, 'p2').feed.map(m => m.text), ['standalone']);
  assert.equal(store.load(db).externalMessages.length, 4);
});

test('AE-03: project recipients require management across saves and preserve stale record protection', async t => {
  const {app, dir} = await boot();
  t.after(async () => { await app.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const c = await logins(app.port);
  const call = (cookie, method, url, body) => request(app.port, method, url, {cookie, body});
  const read = async cookie => (await call(cookie, 'GET', '/api/workspace')).json;
  const path = '/api/projects/p1';
  const workspace = await read(c.dev);
  const p = workspace.state.projects.find(row => row.id === 'p1');
  const original = structuredClone(p);
  const extra = {name: 'Офис', email: ' Office@example.test '};
  const save = cookie => call(cookie, 'POST', '/api/records', {items: [{kind: 'project', id: p.id, rev: p.recordRev, data: p}]});
  p.board.notes.push({id: 'note', text: 'Работа'});
  p.recipients.push(extra);
  assert.equal((await save(c.dev)).status, 403);
  assert.equal((await call(c.dev, 'PUT', '/api/workspace', workspace)).status, 403);
  for (const recipients of [[], [extra], [{...original.recipients[0], name: 'Замена'}]]) {
    assert.equal((await call(c.dev, 'PATCH', path, {recipients})).status, 403);
  }
  assert.deepEqual((await call(c.dev, 'GET', path)).json.project, original);
  p.recipients = original.recipients;
  assert.equal((await save(c.dev)).status, 200);
  const updated = (await call(c.dev, 'GET', path)).json.project;
  assert.deepEqual(updated.board, p.board);
  p.recordRev = updated.recordRev;
  const patch = recipients => call(c.pm, 'PATCH', path, {recipients});
  const failed = await read(c.pm);
  failed.state.projects.find(row => row.id === 'p1').recipients = [extra];
  failed.state.desk = {...failed.state.desk, hourRate: 99999};
  assert.equal((await call(c.pm, 'PUT', '/api/workspace', failed)).status, 403);
  assert.deepEqual((await call(c.pm, 'GET', path)).json.project, updated);
  for (const bad of [null, [{email: 'bad'}], [extra, {email: 'office@example.test'}]]) {
    assert.equal((await patch(bad)).status, 400);
  }
  assert.equal((await patch([...p.recipients, extra])).status, 200);
  assert.equal((await save(c.pm)).status, 409);
  const saved = (await call(c.pm, 'GET', path)).json.project;
  assert.deepEqual(saved.recipients, [...original.recipients, {...extra, email: 'Office@example.test'}]);
  assert.equal((await patch(saved.recipients)).status, 200);
  const audit = async () => (await read(c.admin)).state.permissionAudit.filter(e => e.type === 'project.recipients');
  const events = await audit();
  assert.equal(events.length, 1);
  assert.equal(events[0].actor, 'pm');
  assert.deepEqual(events[0].before, original.recipients);
  assert.deepEqual(events[0].after, saved.recipients);
  assert.equal((await patch([])).status, 200);
  assert.equal((await audit()).length, 2);
  const permissions = await read(c.admin);
  permissions.state.rolePermissions.pm['projects.manage'] = false;
  assert.equal((await call(c.admin, 'PUT', '/api/workspace', permissions)).status, 200);
  assert.equal((await patch([extra])).status, 403);
  const create = (cookie, recipients) => call(cookie, 'POST', '/api/projects', {title: 'Новый', client: 'CRM', recipients});
  assert.equal((await create(c.pm, [extra])).status, 403);
  assert.equal((await create(c.pm, [])).status, 201);
  assert.equal((await create(c.admin, [extra])).status, 201);
});

test('AE-03: manager can clear or replace historical non-array recipients', async t => {
  const {app, dir} = await boot();
  const db = openDatabase(path.join(dir, 'crm.sqlite'));
  t.after(async () => { db.close(); await app.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const state = store.load(db);
  const legacy = {email: 'legacy@example.test'};
  for (const project of state.projects) project.recipients = legacy;
  store.save(db, state);
  const pm = await login(app.port, 'pavel', 'pavel-pass-1');
  const dev = await login(app.port, 'denis', 'denis-pass-1');
  const patch = (cookie, id, recipients) => request(app.port, 'PATCH', '/api/projects/' + id, {cookie, body: {recipients}});
  assert.equal((await patch(dev, 'p1', [])).status, 403);
  assert.deepEqual(store.load(db).projects.find(p => p.id === 'p1').recipients, legacy);
  for (const [id, rows] of [['p1', []], ['p2', [{email: 'office@example.test'}]]]) {
    assert.equal((await patch(pm, id, rows)).status, 200);
    const saved = store.load(db);
    assert.deepEqual(saved.projects.find(p => p.id === id).recipients, rows);
    const event = saved.permissionAudit.at(-1);
    assert.equal(event.id, id);
    assert.deepEqual(event.before, []);
    assert.deepEqual(event.after, rows);
  }
});
