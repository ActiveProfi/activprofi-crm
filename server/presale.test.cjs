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
const {M, Access} = require('./models.cjs');
const {start} = require('./app.cjs');
const presale = require('./presale.cjs');
const lists = require('./presale-checklists.cjs');
const {parseMessage, stripQuote} = require('./imap.cjs');

// Только вымышленные телефоны и адреса из зоны example.test.
function baseDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-presale-'));
  const databasePath = path.join(dir, 'crm.sqlite');
  const db = openDatabase(databasePath);
  migrate(db);
  createAdmin(db, {adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ'});
  const state = store.load(db);
  state.users.push({id: 'sales', name: 'Елена', role: 'sales', active: true, login: 'elena'});
  state.users.push({id: 'ps', name: 'Пётр', role: 'presale', active: true, login: 'petr'});
  state.users.push({id: 'ps2', name: 'Глеб', role: 'presale', active: true, login: 'gleb'});
  state.users.push({id: 'dev', name: 'Денис', role: 'developer', active: true, login: 'denis'});
  const pipe = state.pipelines[0];
  state.clients.push({id: 'anna', name: 'Анна Тестова', company: 'Альфа', phone: '+70000000001', email: 'anna@example.test', ownerId: 'sales', project: '', pipelineId: pipe.id, stageId: pipe.stages[0].id, amount: 250000, kpLink: 'https://kp.example.test/1', notes: ['Елена · 2026-12-01: перезвонить на +7 000 000-00-01 после обеда'], inLeadBase: false, clientTask: 'Бот для записи на пробное занятие'});
  state.clients.push({id: 'olga', name: 'Ольга', company: 'Вектор', phone: '+70000000002', email: 'olga@example.test', ownerId: 'sales', project: '', pipelineId: pipe.id, stageId: pipe.stages[0].id, amount: 1000, notes: [], inLeadBase: false});
  store.save(db, state, {passwords: {sales: hashPassword('elena-pass-1'), ps: hashPassword('petr-pass-1'), ps2: hashPassword('gleb-pass-1'), dev: hashPassword('denis-pass-1')}});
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

function fakeSmtp() {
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
          if (line === '.') { messages.push(body); body = ''; mode = 'command'; reply('250 queued'); }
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

// Простейший IMAP-сервер: LOGIN, EXAMINE, UID FETCH, LOGOUT.
function fakeImap(mailbox) {
  const commands = [];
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
        commands.push(cmd + ' ' + rest.join(' '));
        const upper = String(cmd).toUpperCase();
        if (upper === 'LOGIN') socket.write(rest.join(' ') === '"crm@example.test" "app-pass"' ? tag + ' OK logged in\r\n' : tag + ' NO bad login\r\n');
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
            } else {
              out += '* ' + item.uid + ' FETCH (UID ' + item.uid + ' BODY[] {' + raw.length + '}\r\n' + raw.toString('latin1') + ')\r\n';
            }
          }
          socket.write(Buffer.from(out + tag + ' OK fetch done\r\n', 'latin1'));
        } else if (upper === 'LOGOUT') { socket.write('* BYE\r\n' + tag + ' OK bye\r\n'); socket.end(); }
        else socket.write(tag + ' BAD unknown\r\n');
      }
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({server, port: server.address().port, commands})));
}

function mail(from, subject, text) {
  return 'From: ' + from + '\r\nSubject: =?UTF-8?B?' + Buffer.from(subject).toString('base64') + '?=\r\nMessage-ID: <' + Math.random().toString(36).slice(2) + '@example.test>\r\nDate: Tue, 08 Dec 2026 10:00:00 +1000\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + Buffer.from(text).toString('base64') + '\r\n';
}

async function boot(extra = {}) {
  const {dir, databasePath} = baseDb();
  const app = await start({host: '127.0.0.1', port: 0, databasePath, seedDemo: false, adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ', sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, telegramBotToken: '', imapPoll: false, imapEnv: {}, smtp: {}, telemostToken: '', telemostCohosts: '', ...extra});
  return {app, dir};
}

test('CRM-06: presale separates lead distribution from account access', async () => {
  const {app, dir} = await boot();
  try {
    const cookie = await login(app.port, 'elena', 'elena-pass-1');
    const state = store.load(app.db);
    const user = state.users.find(u => u.login === 'elena');
    user.active = false;
    store.save(app.db, state);
    const read = () => request(app.port, 'GET', '/api/presale', {cookie});
    assert.equal((await read()).status, 200);
    assert.equal(store.load(app.db).users.find(u => u.id === user.id).active, false);
    // Workspace saves deliberately preserve the access flag from the database.
    app.db.run('UPDATE users SET data = ? WHERE id = ?', JSON.stringify({...user, accountDisabled: true}), user.id);
    assert.equal((await read()).status, 401);
    assert.throws(() => presale.overview(app.db, user), {status: 401});
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('presale role: own ЛК right only, no clients in the shared workspace', () => {
  assert.equal(M.roles.presale, 'Пресейл-менеджер');
  const state = {rolePermissions: {}};
  const user = {id: 'ps', role: 'presale'};
  const rights = Access.effective(state, user);
  assert.equal(rights['presale.work'], true);
  for (const key of ['clients.own', 'clients.all', 'clients.edit', 'inbox.reply', 'finance.view', 'projects.view', 'leads.manage']) assert.equal(rights[key], false, key);
  assert.equal(Access.effective(state, {id: 's', role: 'sales'})['presale.assign'], true);
  assert.equal(Access.effective(state, {id: 'd', role: 'developer'})['presale.review'], true);
});

test('checklists follow the regulation: categories, ★ and deadlines in working days', () => {
  assert.equal(lists.questionsFor('bot').some(item => item.ai), false);
  assert.equal(lists.questionsFor('ai').filter(item => item.ai).length, 3);
  assert.equal(lists.questionsFor('crm').length, 21);
  assert.ok(lists.questionsFor('full').some(item => item.id === 'f1' && item.star));
  assert.equal(lists.CATEGORIES.bot.days, 2);
  assert.equal(lists.CATEGORIES.full.days, 3);
  // Ответы в пятницу 11.12: бот — до вторника 15.12, CRM — до среды 16.12.
  assert.equal(presale.estimateDue({category: 'bot', answersReceivedAt: '2026-12-11'}), '2026-12-15');
  assert.equal(presale.estimateDue({category: 'crm', answersReceivedAt: '2026-12-11'}), '2026-12-16');
  assert.equal(presale.maskPhones('звонить +7 000 000-00-01 или 8(000)0000002, офис 12'), 'звонить ••• скрыт ••• или ••• скрыт •••, офис 12');
});

test('AE-04: limit applies to the first 12 visible technical notes', () => {
  const mail = Array.from({length: 12}, (_, i) => 'Почта · 2026-12-14: Входящее письмо от user' + i + '@example.test');
  const technical = Array.from({length: 13}, (_, i) => 'Требование API ' + i);
  const client = {notes: [...mail, ...technical]};
  const state = {pipelines: []};
  assert.deepEqual(presale.safeClient(state, client, {review: true, readMail: false}).notes, technical.slice(0, 12));
  assert.deepEqual(presale.safeClient(state, client, {readMail: true}).notes, mail);
});

test('AE-04: preserve technical notes quoting an outbound notice but hide the notices themselves', () => {
  const sent = 'Пётр · 2026-12-14: Отправлено (почта) кому anna@example.test';
  const failed = 'Пётр · 2026-12-14: Не отправлено (почта) кому anna@example.test';
  const quotes = ['[[at:2026-12-14T10:00]]Елена · 2026-12-14 10:00: Формат ответа API: ' + sent,
    'Елена · 2026-12-14: Обработать ошибку: ' + failed];
  const state = {pipelines: [], users: [{name: 'Пётр · CRM'}]};
  const client = {notes: [sent, quotes[0], failed, quotes[1], sent.replace('Пётр', 'Пётр · CRM')]};
  assert.deepEqual(presale.safeClient(state, client, {review: true, readMail: false}).notes, quotes.map(presale.maskPhones));
});

test('AE-04: review keeps technical inputs and hours without mail archives or client mail previews', async () => {
  const {app, dir} = await boot();
  try {
    const sales = await login(app.port, 'elena', 'elena-pass-1');
    const ps = await login(app.port, 'petr', 'petr-pass-1');
    const dev = await login(app.port, 'denis', 'denis-pass-1');
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const read = async cookie => (await request(app.port, 'GET', '/api/presale', {cookie})).json.requests;
    const created = await request(app.port, 'POST', '/api/presale/requests', {cookie: sales, body: {
      clientId: 'anna', presaleId: 'ps', developerId: 'dev', category: 'bot', hourLimit: 6,
      brief: 'Bot brief', meetingLink: 'https://telemost.yandex.ru/j/12345678901234'
    }});
    const url = '/api/presale/requests/' + created.json.request.id;
    const patch = async (cookie, body) => {
      const result = await request(app.port, 'PATCH', url, {cookie, body});
      assert.equal(result.status, 200, JSON.stringify(result.json));
      return result.json.request;
    };
    const mail = {to: 'anna@example.test', confirmTo: 'anna@example.test', subject: 'private-subject', text: 'private-out'};
    assert.equal((await request(app.port, 'POST', url + '/mail', {cookie: ps, body: mail})).status, 400);
    presale.ingestMail(app.db, {from: mail.to, subject: 'private-in [ПС-1]', text: 'private-body', messageId: 'private-id'});
    const actor = {id: 'ps'};
    const id = created.json.request.id;
    await assert.rejects(presale.sendMail(app.db, actor, id, mail, {
      settings: {configured: true}, send: async () => { throw new Error('private-error'); }
    }), /private-error/);
    await presale.sendMail(app.db, actor, id, mail, {settings: {configured: true}, send: async () => {}});
    await patch(sales, {mailByPresale: false});
    await patch(ps, {meetingNotes: 'API notes', answers: {g1: 'JSON API'}, answersReceivedAt: '2026-12-11',
      estimate: {solution: 'Bot', hours: [{work: 'Backend', hours: 8}]}});

    const archive = (await read(ps))[0];
    assert.equal(archive.rights.readMail, true);
    assert.equal(archive.rights.mail, false);
    assert.deepEqual(archive.client.emails, []);
    assert.deepEqual(archive.letters.map(item => item.status), ['draft', 'error', 'sent']);
    assert.equal(archive.inbox[0].text, 'private-body');
    assert.equal(archive.client.notes.length, 5);
    function checkReview(card) {
      assert.deepEqual(card.inbox, []);
      assert.deepEqual(card.letters, []);
      assert.deepEqual(card.client.emails, []);
      assert.doesNotMatch(JSON.stringify(card), /private-|anna@example\.test/);
      assert.deepEqual(card.client.notes, archive.client.notes.slice(-1));
      assert.equal(card.rights.readMail, false);
      assert.equal(card.rights.review, true);
      assert.equal(card.meetingNotes, 'API notes');
      assert.equal(card.answers.g1, 'JSON API');
      assert.equal(card.brief, 'Bot brief');
      assert.equal(card.meetingLink, created.json.request.meetingLink);
      assert.deepEqual(card.sections, archive.sections);
    }
    checkReview((await read(dev))[0]);
    assert.equal((await request(app.port, 'POST', url + '/mail', {cookie: dev, body: mail})).status, 403);
    checkReview(await patch(dev, {estimate: {solution: 'API Bot', hours: [{work: 'Backend', hours: 12}]}}));
    checkReview(await patch(dev, {confirmHours: true}));
    for (const cookie of [sales, admin, ps]) {
      const card = (await read(cookie))[0];
      assert.deepEqual(card.letters, archive.letters);
      assert.deepEqual(card.inbox, archive.inbox);
      assert.equal(card.estimate.devConfirmedBy, 'dev');
      assert.equal(card.estimate.hours[0].hours, 12);
    }
    await patch(sales, {developerId: ''});
    assert.deepEqual(await read(dev), []);
    assert.equal((await request(app.port, 'PATCH', url, {cookie: dev, body: {confirmHours: true}})).status, 403);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('presale sees only the assigned request, without phones, prices or KP, and works the checklist', async () => {
  const fake = await fakeSmtp();
  const {app, dir} = await boot({smtp: {host: '127.0.0.1', port: String(fake.port), secure: '0', user: '', pass: '', from: 'crm@example.test', fromName: 'АктивПрофи'}});
  try {
    const sales = await login(app.port, 'elena', 'elena-pass-1');
    const ps = await login(app.port, 'petr', 'petr-pass-1');
    const ps2 = await login(app.port, 'gleb', 'gleb-pass-1');
    const dev = await login(app.port, 'denis', 'denis-pass-1');

    const denied = await request(app.port, 'POST', '/api/presale/requests', {cookie: ps, body: {clientId: 'anna', presaleId: 'ps', category: 'bot', hourLimit: 6}});
    assert.equal(denied.status, 403);
    const created = await request(app.port, 'POST', '/api/presale/requests', {cookie: sales, body: {clientId: 'anna', presaleId: 'ps', developerId: 'dev', category: 'bot', hourLimit: 6, meetingAt: '2026-12-09T11:00', meetingLink: 'https://telemost.yandex.ru/j/12345678901234', recordingConsent: 'yes', brief: 'Нужен бот записи'}});
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const id = created.json.request.id;
    assert.equal(created.json.request.number, 'ПС-1');
    const bad = await request(app.port, 'POST', '/api/presale/requests', {cookie: sales, body: {clientId: 'olga', presaleId: 'ps', category: 'bot', hourLimit: 4, meetingLink: 'https://evil.example.test/meet'}});
    assert.equal(bad.status, 400);

    const workspace = await request(app.port, 'GET', '/api/workspace', {cookie: ps});
    assert.equal(workspace.json.state.clients.length, 0);
    assert.equal((await request(app.port, 'GET', '/api/clients', {cookie: ps})).json.clients.length, 0);
    assert.equal((await request(app.port, 'GET', '/api/kp/inputs?clientId=anna', {cookie: ps})).status, 403);

    const mine = await request(app.port, 'GET', '/api/presale', {cookie: ps});
    assert.equal(mine.status, 200);
    assert.equal(mine.json.requests.length, 1);
    assert.equal(mine.json.canCreate, false);
    assert.deepEqual(mine.json.clients, []);
    const card = mine.json.requests[0];
    const text = JSON.stringify(card);
    assert.ok(!text.includes('+70000000001') && !text.includes('000 000-00-01'), 'телефон скрыт');
    assert.ok(!text.includes('250000') && !text.includes('kp.example.test'), 'нет суммы и КП');
    assert.equal(card.rights.work, true);
    assert.equal(card.rights.manage, false);
    assert.equal(card.meetingLink, 'https://telemost.yandex.ru/j/12345678901234');
    assert.ok(card.sections.length === 2 && card.letter.count === 18);
    assert.equal((await request(app.port, 'GET', '/api/presale', {cookie: ps2})).json.requests.length, 0);
    assert.equal((await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: ps2, body: {meetingNotes: 'чужое'}})).status, 403);
    assert.equal((await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: ps, body: {hourLimit: 50}})).status, 403);

    const marked = await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: ps, body: {checklist: {g1: {state: 'known', note: 'Есть в карточке'}, g2: {state: 'answered', note: '3 администратора'}, zz: {state: 'known'}}, customQuestions: [{text: 'Сколько филиалов подключаем?', topic: 'Объёмы'}]}});
    assert.equal(marked.status, 200, JSON.stringify(marked.json));
    const r1 = marked.json.request;
    assert.equal(r1.checklist.zz, undefined);
    assert.equal(r1.letter.count, 17);
    assert.match(r1.letter.subject, /^Уточняющие вопросы по итогам встречи 09\.12\.2026 \[ПС-1\]$/);
    assert.doesNotMatch(r1.letter.text, /Встреча записана с вашего согласия/);
    assert.match(r1.letter.text, /Объёмы:\n(\d+\. .+\n)*\d+\. Сколько филиалов подключаем\?/);
    assert.ok(!/Какую задачу нужно решить/.test(r1.letter.text), 'известный вопрос не уходит клиенту');
    assert.ok(!/скидк|₽|стоимость работ/i.test(r1.letter.text));

    const sheet = await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: ps, body: {timesheetAdd: {date: '2026-12-08', kind: 'prep', hours: 1.5, note: 'Чек-лист'}}});
    assert.equal(sheet.json.request.hoursUsed, 1.5);
    assert.equal(sheet.json.request.hoursLeft, 4.5);

    const wrongTo = await request(app.port, 'POST', '/api/presale/requests/' + id + '/mail', {cookie: ps, body: {to: 'olga@example.test', confirmTo: 'olga@example.test', text: 'Вопросы'}});
    assert.equal(wrongTo.status, 400);
    const price = await request(app.port, 'POST', '/api/presale/requests/' + id + '/mail', {cookie: ps, body: {to: 'anna@example.test', confirmTo: 'anna@example.test', text: 'Стоимость будет 100 000 ₽'}});
    assert.equal(price.status, 400);
    const sent = await request(app.port, 'POST', '/api/presale/requests/' + id + '/mail', {cookie: ps, body: {to: 'anna@example.test', confirmTo: 'anna@example.test', subject: r1.letter.subject, text: r1.letter.text}});
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    assert.equal(sent.json.request.status, 'questions');
    assert.equal(sent.json.request.letters[0].status, 'sent');
    assert.equal(fake.messages.length, 1);
    assert.match(fake.messages[0], /To: <anna@example\.test>/);
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const to = 'office@example.test';
    const createdProject = await request(app.port, 'POST', '/api/projects', {cookie: admin, body: {
      title: 'Офис', client: 'Анна', recipients: [{email: to}],
    }});
    assert.equal(createdProject.status, 201);
    const project = createdProject.json.state.projects.find(p => p.title === 'Офис');
    assert.equal((await request(app.port, 'PATCH', '/api/clients/anna', {cookie: admin, body: {project: project.id}})).status, 200);
    const send = address => request(app.port, 'POST', '/api/presale/requests/' + id + '/mail', {cookie: ps, body: {to: address, confirmTo: address, text: 'Уточнение'}});
    assert.equal((await send('outside@example.test')).status, 400);
    assert.equal(fake.messages.length, 1);
    assert.equal((await send(to)).status, 200);
    assert.equal(fake.messages.length, 2);

    const off = await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: sales, body: {mailByPresale: false}});
    assert.equal(off.status, 200);
    assert.equal((await request(app.port, 'POST', '/api/presale/requests/' + id + '/mail', {cookie: ps, body: {to: 'anna@example.test', confirmTo: 'anna@example.test', text: 'Ещё вопрос'}})).status, 403);

    const early = await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: ps, body: {estimateReady: true}});
    assert.equal(early.status, 400);
    const answers = await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: sales, body: {answers: {g3: 'amoCRM, сайт на Тильде'}, answersReceivedAt: '2026-12-11'}});
    assert.equal(answers.json.request.estimateDue, '2026-12-15');
    assert.equal(answers.json.request.status, 'answers');
    const est = await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: ps, body: {estimate: {solution: 'Бот в Telegram', scope: 'Сценарий записи', exclusions: 'Оплата', deadlines: '10 рабочих дней', risks: 'Нет API расписания', assumptions: 'Расписание в таблице', openQuestions: '', hours: [{work: 'Сценарий', hours: 8}, {work: 'Интеграция', hours: 12}]}}});
    assert.equal(est.status, 200);
    assert.equal((await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: ps, body: {confirmHours: true}})).status, 403);
    const devView = await request(app.port, 'GET', '/api/presale', {cookie: dev});
    assert.equal(devView.json.requests.length, 1);
    assert.equal(devView.json.requests[0].client.emails.length, 0);
    const confirmed = await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: dev, body: {confirmHours: true}});
    assert.equal(confirmed.json.request.estimate.devConfirmedBy, 'dev');
    const ready = await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: ps, body: {estimateReady: true}});
    assert.equal(ready.json.request.status, 'estimate');
    assert.equal((await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: ps, body: {status: 'accepted'}})).status, 403);

    const chat = await request(app.port, 'POST', '/api/presale/requests/' + id + '/chat', {cookie: ps, body: {text: 'Оценка готова, посмотрите'}});
    assert.equal(chat.json.chat.length, 1);
    const bell = await request(app.port, 'GET', '/api/notifications', {cookie: sales});
    assert.ok(bell.json.items.some(item => item.refKind === 'presale' && /Оценка готова|Техническая оценка/.test(item.title)));
    const workspaceSales = await request(app.port, 'GET', '/api/workspace', {cookie: sales});
    const anna = workspaceSales.json.state.clients.find(item => item.id === 'anna');
    assert.match(anna.notes[0], /Пётр · .*Отправлено \(почта\) кому office@example\.test/);
    assert.match(anna.notes[1], /Пётр · .*Отправлено \(почта\) кому anna@example\.test/);
    assert.ok(workspaceSales.json.state.communications.some(item => item.provider === 'telemost' && item.entityId === 'anna'));
  } finally {
    await app.close();
    fake.server.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('client Telegram group: presale reads it while the request is open', async () => {
  const {app, dir} = await boot();
  try {
    const sales = await login(app.port, 'elena', 'elena-pass-1');
    const ps = await login(app.port, 'petr', 'petr-pass-1');
    const ps2 = await login(app.port, 'gleb', 'gleb-pass-1');
    const created = await request(app.port, 'POST', '/api/presale/requests', {cookie: sales, body: {clientId: 'anna', presaleId: 'ps', category: 'crm', hourLimit: 8}});
    const id = created.json.request.id;
    app.telegram.applyUpdate({update_id: 50, message: {message_id: 5, date: 1765000000, chat: {id: -100777, type: 'supergroup', title: 'Альфа · АктивПрофи'}, from: {id: 9001, first_name: 'Анна'}, text: 'Добрый день, жду вопросы'}});
    const list = await request(app.port, 'GET', '/api/presale', {cookie: sales});
    assert.ok(list.json.freeGroups.some(item => item.chatId === '-100777'));
    assert.equal((await request(app.port, 'POST', '/api/presale/requests/' + id + '/telegram', {cookie: ps, body: {chatId: '-100777'}})).status, 403);
    const linked = await request(app.port, 'POST', '/api/presale/requests/' + id + '/telegram', {cookie: sales, body: {chatId: '-100777'}});
    assert.equal(linked.status, 200, JSON.stringify(linked.json));
    assert.equal(linked.json.request.telegram.chatId, '-100777');
    const read = await request(app.port, 'GET', '/api/telegram/messages?chatId=-100777', {cookie: ps});
    assert.equal(read.status, 200);
    assert.equal(read.json.messages[0].text, 'Добрый день, жду вопросы');
    assert.equal((await request(app.port, 'GET', '/api/telegram/messages?chatId=-100777', {cookie: ps2})).status, 403);
    const sent = await request(app.port, 'POST', '/api/telegram/messages', {cookie: ps, body: {chatId: '-100777', text: 'Здравствуйте, я пресейл'}});
    assert.equal(sent.status, 200);
    const overview = await request(app.port, 'GET', '/api/telegram', {cookie: ps});
    assert.ok(overview.json.chats.some(chat => chat.chatId === '-100777' && chat.visible && chat.link.scope === 'client'));
    await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: sales, body: {status: 'accepted'}});
    assert.equal((await request(app.port, 'GET', '/api/telegram/messages?chatId=-100777', {cookie: ps})).status, 403);
    assert.equal((await request(app.port, 'GET', '/api/telegram/messages?chatId=-100777', {cookie: sales})).status, 200);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('client replies come in by IMAP; other mail of the box is not downloaded', async () => {
  const mailbox = {messages: [{uid: 3, from: 'old@example.test', raw: mail('old@example.test', 'Старое', 'старое письмо')}]};
  const imap = await fakeImap(mailbox);
  const {app, dir} = await boot({imapEnv: {IMAP_HOST: '127.0.0.1', IMAP_PORT: String(imap.port), IMAP_SECURE: '0', SMTP_USER: 'crm@example.test', SMTP_PASS: 'app-pass'}});
  try {
    const sales = await login(app.port, 'elena', 'elena-pass-1');
    const ps = await login(app.port, 'petr', 'petr-pass-1');
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const created = await request(app.port, 'POST', '/api/presale/requests', {cookie: sales, body: {clientId: 'anna', presaleId: 'ps', category: 'bot', hourLimit: 6}});
    const id = created.json.request.id;
    assert.equal((await request(app.port, 'POST', '/api/presale/mail-check', {cookie: ps})).status, 403);
    const first = await request(app.port, 'POST', '/api/presale/mail-check', {cookie: admin});
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.status.imported, 0, 'история ящика не загружается');
    mailbox.messages.push({uid: 4, from: 'Анна <anna@example.test>', raw: mail('Анна <anna@example.test>', 'Re: Уточняющие вопросы [ПС-1]', 'Пользователей 5, CRM нет.\n\nВт, 8 дек. 2026 г., CRM пишет:\n> 1. Кто будет пользоваться?')});
    mailbox.messages.push({uid: 5, from: 'bank@example.test', raw: mail('bank@example.test', 'Выписка', 'конфиденциально')});
    const second = await request(app.port, 'POST', '/api/presale/mail-check', {cookie: admin});
    assert.equal(second.json.status.imported, 1);
    assert.ok(imap.commands.some(line => /UID FETCH 4 \(UID BODY\.PEEK\[\]\)/.test(line)));
    assert.ok(!imap.commands.some(line => /UID FETCH 5 /.test(line)), 'чужое письмо не скачано');
    assert.ok(!imap.commands.some(line => /STORE|\\Seen/i.test(line)), 'письма не помечаются прочитанными');
    const mine = await request(app.port, 'GET', '/api/presale', {cookie: ps});
    const inbox = mine.json.requests.find(item => item.id === id).inbox;
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].text, 'Пользователей 5, CRM нет.');
    const ws = await request(app.port, 'GET', '/api/workspace', {cookie: sales});
    assert.ok(ws.json.state.externalMessages.some(item => item.direction === 'inbound' && item.text === 'Пользователей 5, CRM нет.'));
    const third = await request(app.port, 'POST', '/api/presale/mail-check', {cookie: admin});
    assert.equal(third.json.status.imported, 1, 'повтор не дублирует');
  } finally {
    await app.close();
    imap.server.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('AE-09: the letter stays neutral for every recording consent state', () => {
  const request = {category: 'bot', checklist: {}, meetingAt: '2026-12-09', answersDue: '2026-12-14', seq: 1};
  const neutral = presale.letter({}, {...request, recordingConsent: 'no'}, {});
  assert.match(neutral.text, /Спасибо за встречу\. Чтобы подготовить/);
  assert.doesNotMatch(neutral.text, /записана|с вашего согласия/i);
  for (const fields of [{}, {recordingConsent: 'unknown'}, {recordingConsent: 'yes'}]) {
    assert.deepEqual(presale.letter({}, {...request, ...fields}, {}), neutral);
  }
});

test('Telemost meeting is created by API only with a token; mail parser keeps only the reply', async () => {
  const calls = [];
  let refusal;
  const fetchImpl = async (url, options) => {
    calls.push({url, options});
    if (refusal && JSON.parse(options.body).is_auto_cloud_recording_enabled) {
      return {ok: false, status: refusal, json: async () => ({})};
    }
    return {ok: true, status: 201, json: async () => ({id: 'c1', join_url: 'https://telemost.yandex.ru/j/55500011122233'})};
  };
  const {app, dir} = await boot({telemostToken: 'test-token', telemostFetch: fetchImpl});
  try {
    const sales = await login(app.port, 'elena', 'elena-pass-1');
    const ps = await login(app.port, 'petr', 'petr-pass-1');
    const created = await request(app.port, 'POST', '/api/presale/requests', {cookie: sales, body: {clientId: 'anna', presaleId: 'ps', category: 'ai', hourLimit: 5, recordingConsent: 'yes'}});
    const id = created.json.request.id;
    assert.equal((await request(app.port, 'POST', '/api/presale/requests/' + id + '/telemost', {cookie: ps})).status, 403);
    const made = await request(app.port, 'POST', '/api/presale/requests/' + id + '/telemost', {cookie: sales, body:{recordingConsent:'yes'}});
    assert.equal(made.status, 200, JSON.stringify(made.json));
    assert.equal(made.json.request.meetingLink, 'https://telemost.yandex.ru/j/55500011122233');
    assert.equal(calls[0].url, 'https://cloud-api.yandex.net/v1/telemost-api/conferences');
    assert.equal(JSON.parse(calls[0].options.body).is_auto_cloud_recording_enabled, true);
    assert.equal(calls[0].options.headers.Authorization, 'OAuth test-token');
    assert.equal((await request(app.port, 'POST', '/api/presale/requests/' + id + '/telemost', {cookie: sales, body:{recordingConsent:'yes'}})).status, 409);
    assert.equal(calls.length, 1);
    for (refusal of [400, 402, 403]) {
      const cleared = await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie:sales, body:{meetingLink:''}});
      assert.equal(cleared.status, 200);
      calls.length = 0;
      const retry = await request(app.port, 'POST', '/api/presale/requests/' + id + '/telemost', {cookie: sales, body:{recordingConsent:'yes'}});
      assert.equal(retry.status, 502);
      assert.match(retry.json.error, refusal === 403 ? /корпоративный аккаунт/ : /Ошибка Телемоста/);
      assert.ok(!retry.json.error.includes('test-token'));
      assert.equal(calls.length, 1);
      assert.equal(JSON.parse(calls[0].options.body).is_auto_summarization_enabled, true);
    }
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
  const plain = await boot();
  try {
    const sales = await login(plain.app.port, 'elena', 'elena-pass-1');
    const created = await request(plain.app.port, 'POST', '/api/presale/requests', {cookie: sales, body: {clientId: 'anna', presaleId: 'ps', category: 'ai', hourLimit: 5}});
    const res = await request(plain.app.port, 'POST', '/api/presale/requests/' + created.json.request.id + '/telemost', {cookie: sales, body:{recordingConsent:'yes'}});
    assert.equal(res.status, 400);
    assert.match(res.json.error, /TELEMOST_OAUTH_TOKEN/);
    const manual = await request(plain.app.port, 'POST', '/api/clients/anna/telemost', {
      cookie:sales, body:{link:'https://telemost.yandex.ru/j/321'},
    });
    assert.equal(manual.status, 200);
    assert.ok(manual.json.state.communications.some(item => item.link === 'https://telemost.yandex.ru/j/321'));
  } finally {
    await plain.app.close();
    fs.rmSync(plain.dir, {recursive: true, force: true});
  }
  assert.equal(stripQuote('Да, 5 ролей.\n\n-----Original Message-----\nFrom: x'), 'Да, 5 ролей.');
  const parsed = parseMessage(Buffer.from('From: "Ivan" <IVAN@example.test>\r\nSubject: =?koi8-r?B?8NLJ18XU?=\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Ответ</p><br>ok', 'utf8'));
  assert.equal(parsed.from, 'ivan@example.test');
  assert.equal(parsed.subject, 'Привет');
  assert.equal(parsed.text, 'Ответ\n\nok');
});

test('A-02: assigned presale keeps client meeting, admin sees project, fallback rechecks assignment', async t => {
  const seen = [];
  let revoke = false;
  let reassign = false;
  const {app, dir} = await boot({ycApiKey:'mock', ycFolderId:'mock', ycFallbackModel:'mock', ycFetch:async (_, options) => {
    seen.push(JSON.parse(options.body).messages[1].text);
    if (revoke) {
      const state = store.load(app.db);
      // CRM-06: disabling lead distribution does not revoke a session.
      const user = state.users.find(u => u.id === 'ps');
      app.db.run('UPDATE users SET data = ? WHERE id = ?', JSON.stringify({...user, accountDisabled:true}), user.id);
      return {ok:false,status:503,text:async () => ''};
    }
    return {ok:true, status:200, text:async () => {
      if (reassign) app.db.run('UPDATE presale_requests SET presale_id = ? WHERE id = ?', 'ps2', created.json.request.id);
      const marks = reassign ? [{id:'g2', answered:true, evidence:'late answer'}] : [];
      return JSON.stringify({result:{alternatives:[{message:{text:JSON.stringify({marks})}}]}});
    }};
  }});
  t.after(async () => { await app.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  const sales = await login(app.port,'elena','elena-pass-1');
  const ps = await login(app.port,'petr','petr-pass-1');
  const admin = await login(app.port,'admin','admin-pass-1');
  const created = await request(app.port,'POST','/api/presale/requests',{cookie:sales,body:{clientId:'anna',presaleId:'ps',category:'bot',hourLimit:6}});
  const check = cookie => request(app.port,'POST','/api/presale/requests/'+created.json.request.id+'/ai-check',{cookie});
  const state = store.load(app.db);
  state.clients.find(c => c.id === 'anna').project = 'p';
  state.projects.push({id:'p',title:'Project',members:[],leaderId:'admin'});
  state.communications.push({id:'mp',kind:'meeting',entityType:'project',entityId:'p',createdAt:'2026-02-01',transcript:'PRIVATE '.repeat(10)});
  store.save(app.db,state);
  assert.equal((await check(ps)).status,400);
  assert.equal(seen.length,0);
  state.communications.push({id:'mc',kind:'meeting',entityType:'client',entityId:'anna',createdAt:'2026-01-01',transcript:'PUBLIC '.repeat(10)});
  store.save(app.db,state);
  assert.equal((await check(ps)).status,200);
  assert.match(seen[0],/PUBLIC/);
  assert.doesNotMatch(seen[0],/PRIVATE/);
  assert.equal((await check(admin)).status,200);
  assert.match(seen[1],/PRIVATE/);
  const stored = () => app.db.get('SELECT data FROM presale_requests WHERE id = ?', created.json.request.id).data;
  const before = stored();
  reassign = true;
  assert.equal((await check(ps)).status,403);
  assert.equal(stored(), before);
  assert.equal(seen.length,3);
  app.db.run('UPDATE presale_requests SET presale_id = ? WHERE id = ?', 'ps', created.json.request.id);
  reassign = false;
  revoke = true;
  assert.equal((await check(ps)).status,401);
  assert.equal(seen.length,4);
});

test('AI agent marks answered questions from meeting notes; presale confirms them', async () => {
  const seen = [];
  const ycFetch = async (url, options) => {
    seen.push(JSON.parse(options.body));
    const text = JSON.stringify({marks: [{id: 'g2', answered: true, evidence: 'Пользователей 5: администратор и 4 менеджера'}, {id: 'g7', answered: false, evidence: ''}, {id: 'xx', answered: true}]});
    return {ok: true, status: 200, text: async () => JSON.stringify({result: {alternatives: [{message: {text}}], usage: {}}})};
  };
  const {app, dir} = await boot({ycApiKey: 'fake-key', ycFolderId: 'fake-folder', ycFetch});
  try {
    const sales = await login(app.port, 'elena', 'elena-pass-1');
    const ps = await login(app.port, 'petr', 'petr-pass-1');
    const created = await request(app.port, 'POST', '/api/presale/requests', {cookie: sales, body: {clientId: 'anna', presaleId: 'ps', category: 'bot', hourLimit: 6}});
    const id = created.json.request.id;
    assert.equal((await request(app.port, 'POST', '/api/presale/requests/' + id + '/ai-check', {cookie: ps})).status, 400, 'без текста встречи');
    await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: ps, body: {meetingNotes: 'Клиент: работать будут 5 человек, администратор и четыре менеджера. Сроки пока не знают.'}});
    assert.equal((await request(app.port, 'POST', '/api/presale/requests/' + id + '/ai-check', {cookie: sales})).status, 403);
    const checked = await request(app.port, 'POST', '/api/presale/requests/' + id + '/ai-check', {cookie: ps});
    assert.equal(checked.status, 200, JSON.stringify(checked.json));
    assert.deepEqual(checked.json.request.aiCheck.marks.map(item => item.id), ['g2', 'g7']);
    assert.equal(checked.json.request.checklist.g2, undefined, 'до проверки пресейлом отметки не применяются');
    assert.match(seen[0].messages[1].text, /g2: Кто будет пользоваться решением/);
    const applied = await request(app.port, 'PATCH', '/api/presale/requests/' + id, {cookie: ps, body: {applyAi: true}});
    assert.equal(applied.json.request.checklist.g2.state, 'answered');
    assert.equal(applied.json.request.checklist.g7, undefined);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('TC-02: presale hides historical destinations and accepts a verified replacement', async t => {
  const {app, dir} = await boot();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive:true, force:true});
  });
  const cookie = await login(app.port,'elena','elena-pass-1');
  const meetingLink = 'https://telemost.360.yandex.ru/j/123?token=x%2By#join';
  const result = await request(app.port,'POST','/api/presale/requests',{cookie,
    body:{clientId:'anna',presaleId:'ps',category:'bot',hourLimit:6,meetingLink}});
  assert.equal(result.status,201);
  const card = result.json.request;
  assert.equal(card.meetingLink,meetingLink);
  assert.ok(card.meetings.some(row=>row.link===meetingLink));
  const bad = 'https://example.test/legacy';
  app.db.run("UPDATE presale_requests SET data=json_set(data,'$.meetingLink',?) WHERE id=?",bad,card.id);
  app.db.run("UPDATE communications SET data=json_set(data,'$.link',?) WHERE json_extract(data,'$.link')=?",bad,meetingLink);
  const list = await request(app.port,'GET','/api/presale',{cookie});
  const old = list.json.requests.find(row=>row.id===card.id);
  assert.equal(old.meetingLink,'');
  assert.equal(old.meetingLinkUnavailable,true);
  assert.ok(old.meetings.some(row=>row.linkUnavailable && !row.link && row.provider==='Встреча'));
  const update = body => request(app.port,'PATCH','/api/presale/requests/'+card.id,{cookie,body});
  assert.equal((await update({meetingLink:'https://zoom.us/j/2'})).status,400);
  assert.equal((await update({brief:'Updated'})).status,200);
  assert.equal(JSON.parse(app.db.get('SELECT data FROM presale_requests WHERE id=?',card.id).data).meetingLink,bad);
  assert.equal((await update({meetingLink})).json.request.meetingLink,meetingLink);
});

test('TC-02: preserve URL spelling and distinguish requests sharing a room', async t => {
  const {app, dir} = await boot();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive:true, force:true});
  });
  const {db, port} = app;
  const cookie = await login(port, 'elena', 'elena-pass-1');
  const raw = 'https://TELEMOST.YANDEX.RU:443/x/../j/123?pwd=a%2Bb&lang=ru#join';
  const canonical = new URL(raw).href;
  const create = async (clientId, meetingLink) => {
    const body = {clientId, presaleId:'ps', category:'bot', hourLimit:6, meetingLink};
    const response = await request(port,'POST','/api/presale/requests',{cookie,body});
    assert.equal(response.status,201);
    return response.json.request.id;
  };
  const id = await create('anna',raw);
  const patch = async body => {
    const response = await request(port,'PATCH','/api/presale/requests/'+id,{cookie,body});
    assert.equal(response.status,200);
  };
  const saved = () => JSON.parse(db.get('SELECT data FROM presale_requests WHERE id=?',id).data).meetingLink;
  const rows = () => store.load(db).communications;
  const initial = store.revision(db);
  assert.equal(rows()[0].link,raw);
  await patch({brief:'Updated',hourLimit:7,meetingLink:canonical});
  assert.equal(saved(),raw);
  assert.equal(store.revision(db),initial);
  assert.equal(rows().length,1);
  // Simulate a pre-upgrade automatic communication.
  db.run("UPDATE communications SET data=json_remove(data,'$.presaleRequestId')");
  await patch({meetingLink:''});
  assert.equal(saved(),'');
  await patch({meetingLink:canonical});
  assert.equal(store.revision(db),initial);
  assert.equal(rows()[0].link,raw);
  await create('anna',canonical);
  await create('olga',canonical);
  assert.equal(rows().length,3);
  assert.equal(new Set(rows().map(item=>item.id)).size,3);
  await patch({meetingLink:canonical.replace('lang=ru','lang=en')});
  await patch({meetingLink:canonical.replace('#join','#other')});
  await patch({meetingLink:raw});
  assert.equal(rows().length,5);
  assert.equal(store.revision(db),initial+4);
  assert.equal(saved(),raw);
  const empty = await create('anna','');
  assert.ok(empty);
  assert.equal(store.revision(db),initial+4);
});

test('Telemost deal: manual and automated meetings, permissions and parallel requests', async t => {
  const calls = [];
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const {app, dir} = await boot({telemostToken: 'fake-oauth', telemostCohosts: '{"sales":"manager@example.test"}',
    telemostFetch: async (url, opts) => {
      calls.push({url, opts});
      started();
      await blocked;
      return {ok: true, status: 201, json: async () => ({join_url: 'https://telemost.yandex.ru/j/123'})};
    }});
  t.after(async () => { release(); await app.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const sales = await login(app.port, 'elena', 'elena-pass-1');
  const ps = await login(app.port, 'petr', 'petr-pass-1');
  const post = (body, cookie = sales) => request(app.port, 'POST', '/api/clients/anna/telemost', {cookie, body});
  const roster = store.load(app.db);
  roster.users.find(u => u.id === 'sales').active = false;
  store.save(app.db, roster);
  assert.equal((await post({}, ps)).status, 403);
  assert.equal((await post({link:'https://example.test/'})).status, 400);
  assert.equal((await post({})).status, 400);
  const a = post({recordingConsent:'no'});
  await Promise.race([waiting, a]);
  assert.equal(calls.length, 1);
  assert.equal((await post({recordingConsent:'yes'})).status, 409);
  release();
  const result = await a;
  assert.equal(result.status, 200, JSON.stringify(result.json.error));
  assert.equal(JSON.stringify(result.json).includes('fake-oauth'), false);
  assert.equal(calls[0].opts.redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0].opts.body), {waiting_room_level:'PUBLIC', is_auto_cloud_recording_enabled:false, cohosts:[{email:'manager@example.test'}]});
  assert.equal((await post({recordingConsent:'yes'})).status, 409);
  const ws = await request(app.port, 'GET', '/api/workspace', {cookie:sales});
  assert.equal(ws.json.telemostConfigured, true);
  const rows = ws.json.state.communications.filter(row => row.provider === 'telemost');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].link, 'https://telemost.yandex.ru/j/123');
  assert.equal(rows[0].entityId, 'anna');
  assert.equal((await post({previousId:rows[0].id, link:'https://telemost.360.yandex.ru/j/456'})).status, 200);
  const state = store.load(app.db);
  state.users.find(item => item.id === 'sales').permissionOverrides = {'comm.client':false};
  store.save(app.db, state);
  const denied = await request(app.port, 'POST', '/api/clients/olga/telemost', {cookie:sales, body:{}});
  assert.equal(denied.status, 403);
  assert.equal(calls.length, 1);
});

test('Telemost provider errors never expose credentials or retry a deal', async () => {
  const {createRoom, once} = require('./telemost.cjs');
  for (const status of [401, 403, 429, 500, 201, 0]) {
    let count = 0;
    const ctx = {telemostToken:'fake-only', telemostFetch: async () => {
      count++;
      if (!status) throw Error('timeout fake-only');
      return {status, ok:status === 201, json:async () => ({join_url:'https://example.test/fake-only'})};
    }};
    await assert.rejects(createRoom(ctx), e => e.status === 502 && !e.message.includes('fake-only'));
    assert.equal(count, 1);
  }
  await assert.rejects(createRoom({}), e => e.status === 400);
  const db = {};
  let calls = 0;
  const create = async () => {calls++; return 'link';};
  await assert.rejects(once(db, 'test', create, () => { throw Error('disk'); }), e => e.status === 503);
  assert.equal(await once(db, 'test', create, link => link), 'link');
  assert.equal(calls, 1);
});

test('CRM-05: retention accepts whole days and only explicit zero disables expiry', () => {
  const {recordingRetentionDays} = require('./config.cjs');
  for (const raw of [undefined, '', ' ', '-1', '1.5', '0x0', 'NaN', 'Infinity', '9007199254740992'])
    assert.equal(recordingRetentionDays(raw), 30);
  for (const days of [0, 1, 30, 60, 90, 365]) assert.equal(recordingRetentionDays(' '+days+' '), days);
});

test('CRM-05: recording audit, incremental Disk import, permissions and analysis', async t => {
  const {sync} = require('./telemost-materials.cjs');
  const files = [];
  let destination = 'https://mds.storage.yandex.net.evil.example/file';
  const downloads = [];
  const prompts = [];
  const empty = {overview:[],situation:[],needs:[],solutions:[],budget:[],risks:[],agreements:[],questions:[],actions:[]};
  const example = {...empty,overview:[{text:'Тестовая встреча',refs:[1]}]};
  let respond = () => JSON.stringify(example);
  const cfg = {telemostToken:'fake', ycApiKey:'test', ycFolderId:'test',
    telemostAiProvider:'yandex',
    ycFetch:async (url, opts) => {
      const body = JSON.parse(opts.body);
      prompts.push(body);
      return Response.json({result:{alternatives:[{message:{text:respond(body.messages[1].text)}}]}});
    },
    telemostFetch:async (url, opts) => {
      if (opts.method === 'POST') {
        assert.equal(JSON.parse(opts.body).is_auto_summarization_enabled, true);
        return Response.json({join_url:'https://telemost.360.yandex.ru/j/1234'});
      }
      if (url.startsWith('https://downloader.disk.yandex.ru/')) {
        assert.equal(opts.headers?.Authorization, undefined);
        assert.equal(opts.redirect,'manual');
        return Response.redirect(destination,302);
      }
      if (url.startsWith('https://mds.')) {
        if (opts.headers?.Range) {
          assert.deepEqual(opts.headers,{Range:'bytes=1-2'});
          return new Response('ab',{status:206,headers:{'Content-Range':'bytes 1-2/4'}});
        }
        downloads.push(url);
        assert.equal(opts.headers, undefined);
        assert.equal(opts.redirect,'error');
        if (url.endsWith('/timed')) return Response.json({subtitles:[
          {speaker_name:'A',speaker_peer_id:'one',start_time_ms:0,end_time_ms:1234,text:'First'},
          {speaker_name:'A',speaker_peer_id:'two',start_time_ms:43758,end_time_ms:64498,text:'Second'}
        ]});
        return Response.json({subtitles:[{text:'Hello'}]});
      }
      if (url.includes('/download?')) return Response.json({href:'https://downloader.disk.yandex.ru/file'});
      return Response.json({items:files});
    }};
  const {app, dir} = await boot(cfg);
  t.after(async () => { await app.close(); fs.rmSync(dir, {recursive:true, force:true}); });
  const sales = await login(app.port, 'elena', 'elena-pass-1');
  const ps = await login(app.port, 'petr', 'petr-pass-1');
  const result = await request(app.port, 'POST', '/api/clients/anna/telemost', {cookie:sales, body:{recordingConsent:'yes'}});
  const item = result.json.state.communications.at(-1);
  assert.equal(item.telemostDecision.actor, 'sales');
  assert.ok(Date.parse(item.telemostDecision.confirmed));
  const read = (body={}, cookie=sales) => request(app.port, 'POST', '/api/telemost/'+item.id+'/materials', {cookie, body});
  assert.equal((await read({}, ps)).status,403);
  const add = (time, suffix) => {
    const name = '2026-12-18_'+time+'_Meeting_in_Yandex_Telemost_1234'+suffix;
    files.push({name,path:'disk:/'+name,size:10,created:new Date().toISOString()});
  };
  add('123456','.webm');
  await sync(app.db,cfg);
  add('123456','.json');
  add('125500','_audio_only.mp3');
  await sync(app.db,cfg);
  assert.deepEqual(downloads,[]);
  destination = 'https://mds.storage.yandex.net/file';
  await sync(app.db,cfg,true);
  destination = 'https://mds.storage.yandex.net/timed';
  add('125500','.json');
  await sync(app.db,cfg);
  await sync(app.db,cfg);
  assert.equal(downloads.length,2);
  const data = (await read()).json;
  assert.equal(data.records[1].transcript, '[00:00:00.000–00:00:01.234] A · Участник 1: First\n[00:00:43.758–00:01:04.498] A · Участник 2: Second');
  assert.equal(data.records.length,2);
  assert.equal(data.records[0].transcript,'Hello');
  assert.equal(data.records[1].audio,true);
  const {href} = (await read({media:'video',key:data.records[0].key})).json;
  assert.ok(href.startsWith('/api/telemost/'));
  const stream = cookie => fetch('http://127.0.0.1:'+app.port+href,{headers:{cookie,Range:'bytes=1-2'}});
  assert.equal((await stream(ps)).status,403);
  const chunk = await stream(sales);
  assert.equal(chunk.status,206);
  assert.equal(chunk.headers.get('content-range'),'bytes 1-2/4');
  assert.equal(await chunk.text(),'ab');
  assert.equal(JSON.stringify(data).includes('disk:/'),false);
  const analyze = () => read({action:'analyze'});
  assert.equal((await read({action:'analyze'}, ps)).status,403);
  assert.equal(prompts.length,0);
  const blank = (await analyze()).json.draft;
  assert.match(blank,/Тестовая встреча/);
  assert.equal((await read()).json.draft,blank);
  assert.equal((await read()).json.version,1);
  assert.deepEqual(prompts[0].jsonSchema.schema.required,Object.keys(empty));
  const input = JSON.parse(prompts[0].messages[1].text);
  assert.deepEqual(input.lines.map(l=>l.text),['Hello','First','Second']);
  assert.notEqual(input.lines[1].speaker,input.lines[2].speaker);
  assert.equal(input.lines[2].speaker_peer_id,undefined);
  const save = {action:'save', analysis:'edited', version:1};
  assert.equal((await read(save)).status,200);
  assert.equal((await read({...save,analysis:'stale'})).status,409);
  assert.equal((await read()).json.analysis,'edited');
  await t.test('CRM-05: only a complete Disk scan with original files restores access', async () => {
    const before = (await read()).json;
    const original = files[0];
    files.push({...original,path:'disk:/copy/'+original.name});
    await sync(app.db,cfg,true);
    assert.equal((await stream(sales)).status,409);
    await sync(app.db,cfg,true);
    assert.equal((await read()).status,409);
    files.shift();
    await sync(app.db,cfg,true);
    assert.equal((await read()).status,409);
    files.pop();
    files.unshift(original);
    await sync(app.db,cfg);
    assert.equal((await read()).status,409);
    await assert.rejects(sync(app.db,{...cfg,telemostFetch:async()=>new Response('',{status:503})},true));
    assert.equal((await read()).status,409);
    await sync(app.db,cfg,true);
    assert.deepEqual((await read()).json,before);
    assert.equal((await stream(sales)).status,206);
    assert.equal((await stream(ps)).status,403);
  });
  const {materials} = require('./telemost-materials.cjs');
  const groups = JSON.parse(app.db.get('SELECT materials FROM telemost_sessions WHERE id=?',item.id).materials);
  await t.test('CRM-05: VseGPT uses the same prompt and draft, independent credentials and no fallback', async () => {
    const calls = [];
    const yandexCount = prompts.length;
    const vse = {
      ...cfg, telemostAiProvider:'vsegpt', vseGptBaseUrl:'https://api.vsegpt.ru/v1',
      vseGptApiKey:'fake-vse', vseGptModel:'openai/gpt-6-luna-thinking-high',
      vseGptFetch:async (url, opts) => {
        calls.push({url, opts, body:JSON.parse(opts.body)});
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(example)}}]});
      }
    };
    const run = overrides => materials(app.db, {...vse,...overrides}, {id:'sales'},item.id,{action:'analyze'});
    assert.equal((await run({ycApiKey:'',ycFolderId:''})).draft,blank);
    assert.equal(calls.length,1);
    for (const [i,call] of calls.entries()) {
      assert.equal(call.url,'https://api.vsegpt.ru/v1/chat/completions');
      assert.equal(call.opts.headers.Authorization,'Bearer fake-vse');
      assert.equal(call.opts.redirect,'error');
      assert.equal(call.body.model,vse.vseGptModel);
      assert.equal(call.body.max_tokens,8192);
      assert.deepEqual(call.body.messages,prompts[i].messages.map(({role,text})=>({role,content:text})));
    }
    for (const bad of [{telemostAiProvider:'other'},{vseGptApiKey:''},{vseGptModel:''},{vseGptBaseUrl:'https://example.org'}])
      await assert.rejects(run(bad), e=>e.status===400);
    assert.equal(calls.length,1);
    for (const [result,status] of [
      [new Response('private',{status:401}),422],
      [new Response('',{status:429}),429],
      [Response.json({choices:[{finish_reason:'length',message:{content:JSON.stringify(empty)}}]}),422],
      [Response.json({choices:[{finish_reason:'stop',message:{content:'{}'}}]}),422]
    ]) await assert.rejects(run({vseGptFetch:async()=>result}), e=>e.status===status && !e.message.includes('private'));
    assert.equal(prompts.length,yandexCount);
    assert.equal((await read()).json.analysis,'edited');
  });
  const setRecords = value => app.db.run('UPDATE telemost_sessions SET materials=? WHERE id=?',JSON.stringify(value),item.id);
  await t.test('CRM-05: attribution, grounding and incomplete sources', async () => {
    respond = () => JSON.stringify({...empty,needs:[{text:'Second',refs:[3]}]});
    const roles = {[data.records[1].key]:['Менеджер','Клиент']};
    assert.match((await read({action:'analyze',roles})).json.draft,/A · Участник 2 · 00:00:43/);
    assert.match(JSON.parse(prompts.at(-1).messages[1].text).lines[2].speaker,/Клиент/);
    respond = () => JSON.stringify({budget:[{text:'30 000 ₽, 12,5%, 10 дней, 19.12.2026',refs:['1',999]}],
      needs:['3 магазина',{text:'Задача',refs:[999]}], extra:true});
    const partial = (await analyze()).json;
    assert.match(partial.draft,/30 000 ₽, 12,5%, 10 дней, 19.12.2026/);
    assert.match(partial.draft,/3 магазина/);
    assert.doesNotMatch(partial.draft,/999|\[\]/);
    assert.equal((await read()).json.draft,partial.draft);
    for (const bad of ['{','{}',JSON.stringify(empty)]) {
      respond = () => bad;
      assert.equal((await analyze()).status,422);
    }
    assert.equal((await read()).json.draft,partial.draft);
    assert.equal((await read()).json.analysis,'edited');
    assert.equal((await read({action:'analyze',version:0})).status,409);
    const long = 'начало ' + 'а'.repeat(25000) + ' конец';
    setRecords({
      '2026-12-18_120000':{transcript:{text:long}},
      '2026-12-18_130000':{audio:{}},
      '2026-12-18_140000':{summary:{text:'Позвонить в среду.'}}
    });
    prompts.length = 0;
    respond = text => {
      const {lines} = JSON.parse(text);
      const agreements = lines.filter(l=>l.text.includes('среду')).map(l=>({text:l.text,refs:[l.id]}));
      return JSON.stringify({...empty,agreements});
    };
    const {draft} = (await analyze()).json;
    assert.equal(prompts.length,3);
    const chunks = prompts.map(p=>JSON.parse(p.messages[1].text));
    assert.equal(chunks.slice(0,2).flatMap(p=>p.lines).slice(0,3).map(l=>l.text).join(''),long);
    assert.equal(chunks[2].findings.length,2);
    assert.match(draft,/Позвонить в среду/);
    assert.match(draft,/запись пропущена/);
    assert.match(draft,/только конспект/);
    prompts.length = 0;
    setRecords({'2026-12-18_120000':{transcript:{text:'я'.repeat(300000)}}});
    assert.equal((await analyze()).status,413);
    setRecords({});
    assert.equal((await analyze()).status,400);
    assert.equal(prompts.length,0);
    assert.equal((await read()).json.analysis,'edited');
  });
  const [first, second] = Object.values(groups);
  first.video.created = new Date(Date.now() - 45 * 86400000).toISOString();
  second.audio.created = new Date(Date.now() - 75 * 86400000).toISOString();
  first.summary = {text:'Summary'};
  app.db.run('UPDATE telemost_sessions SET materials=? WHERE id=?',JSON.stringify(groups),item.id);
  assert.equal((await stream(sales)).status,404);
  for (const [days, video, audio] of [[undefined,false,false],[30,false,false],[60,true,false],[90,true,true],[0,true,true]]) {
    const get = body => materials(app.db, {...cfg, telemostRecordingRetentionDays:days}, {id:'sales'}, item.id, body);
    const view = await get({});
    assert.equal(view.records[0].video,video);
    assert.equal(view.records[1].audio,audio);
    assert.equal(view.records[0].audio,false);
    assert.equal(view.records[0].transcript,'Hello');
    assert.equal(view.records[0].summary,'Summary');
    assert.equal(view.analysis,'edited');
    const media = {media:'video',key:view.records[0].key};
    if (video) assert.ok((await get(media)).href);
    else await assert.rejects(get(media), e => e.status === 404);
  }
  await t.test('CRM-05: clear both versions and reject a late generation', async () => {
    const before = (await read()).json;
    assert.ok(before.analysis && before.draft);
    const clear = {action:'save', analysis:'', version:before.version};
    assert.equal((await read(clear, ps)).status,403);
    assert.equal((await read({...clear,version:before.version-1})).status,409);
    assert.deepEqual((await read()).json,before);

    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const slow = materials(app.db, {...cfg, ycFetch:async (...args) => {
      started.resolve();
      await release.promise;
      return cfg.ycFetch(...args);
    }}, {id:'sales'}, item.id, {action:'analyze', version:before.version});
    respond = () => JSON.stringify(example);
    await Promise.race([started.promise, slow]);
    try {
      assert.equal((await read(clear)).status,200);
    } finally { release.resolve(); }
    await assert.rejects(slow, e => e.status === 409);
    const cleared = {...before, analysis:'', draft:'', version:before.version+1};
    assert.deepEqual((await read()).json,cleared);
    assert.equal((await read(clear)).status,409);
    assert.ok((await analyze()).json.draft);
    const draftOnly = (await read()).json;
    assert.equal((await read({...clear,analysis:'  \n',version:draftOnly.version})).status,200);
    assert.deepEqual((await read()).json,{...cleared,version:draftOnly.version+1});
    assert.equal((await read({...clear,analysis:'manual',version:draftOnly.version+1})).status,200);
    assert.equal((await read()).json.analysis,'manual');
  });
  app.db.run('INSERT INTO communications(id,data) VALUES(?,?)','other', JSON.stringify({...item,id:'other',entityId:'olga'}));
  assert.equal((await read()).status,409);
});
