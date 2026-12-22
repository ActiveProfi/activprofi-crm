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

function req(port, method, urlPath, body, cookie) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {'X-Requested-With': 'ActivProfi'};
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }
    if (cookie) headers.Cookie = cookie;
    const r = http.request({hostname: '127.0.0.1', port, path: urlPath, method, headers}, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buf.toString('utf8')); } catch {}
        resolve({status: res.statusCode, headers: res.headers, buf, json});
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

async function login(port, loginName, password) {
  const res = await req(port, 'POST', '/api/auth/login', {login: loginName, password});
  assert.equal(res.status, 200, 'login failed: ' + JSON.stringify(res.json));
  return (res.headers['set-cookie'] || [])[0].split(';')[0];
}

test('chat file attachments: upload, download auth, discussion, telegram sendDocument, mail SMTP attachment, limits', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-chat-files-test-'));
  const dbPath = path.join(tmpDir, 'crm.sqlite');
  const db = openDatabase(dbPath);
  migrate(db);
  createAdmin(db, {adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ'});
  const initState = store.load(db);
  initState.users.push({id: 'u_out', name: 'Внешний', role: 'developer', active: true, login: 'outsider'});
  initState.projects.push({
    id: 'p1', title: 'Тестовый проект', client: 'Анна', description: '', type: 'crm',
    status: 'Проектирование', leaderId: '', pmId: '', members: [],
    start: '2026-12-01', due: '2027-01-30', budget: 0, next: '',
    recipients: [{name: 'Анна', email: 'anna@example.test'}],
    board: {notes: [], links: [], comments: []}, mockup: {name: '', data: ''}
  });
  const pipe = initState.pipelines[0];
  initState.clients.push({
    id: 'c1', name: 'Анна Тестова', company: 'Альфа', phone: '+70000000001',
    email: 'anna@example.test', ownerId: '', project: 'p1',
    pipelineId: pipe.id, stageId: pipe.stages[0].id, amount: 100000, notes: [], inLeadBase: false
  });
  initState.conversations.push({
    id: 'conv1', clientId: 'c1', channelId: 'email', contact: 'anna@example.test',
    ownerId: '', unread: 0, updatedAt: new Date().toISOString()
  });
  store.save(db, initState, {passwords: {u_out: hashPassword('outsider-pass-1')}});
  db.close();

  const sentMails = [];
  const mockMailer = {
    settings: {configured: true, from: 'crm@example.test'},
    configured: () => true,
    status: () => ({configured: true, from: 'crm@example.test'}),
    async send(opts) {
      sentMails.push(opts);
      return {messageId: '<mock-msg-1@example.test>'};
    }
  };

  const app = await start({
    host: '127.0.0.1',
    port: 0,
    databasePath: dbPath,
    cookieSecret: 'test-secret-chat-files',
    telegramMock: true,
    telegramBotToken: 'mock-token',
    telegramPoll: false,
    imapPoll: false,
    mailer: mockMailer
  });
  const port = app.port;

  try {
    const adminCookie = await login(port, 'admin', 'admin-pass-1');
    const outsiderCookie = await login(port, 'outsider', 'outsider-pass-1');

    // 1. Security checks: blocked extension (.exe) & oversized (> 15MB)
    const badExt = await req(port, 'POST', '/api/chat-files', {
      scope: 'discussion',
      refId: 'p1',
      name: 'malware.exe',
      mime: 'application/octet-stream',
      dataBase64: Buffer.from('MZ').toString('base64')
    }, adminCookie);
    assert.equal(badExt.status, 400);

    const tooBig = await req(port, 'POST', '/api/chat-files', {
      scope: 'discussion',
      refId: 'p1',
      name: 'huge.bin',
      mime: 'application/octet-stream',
      dataBase64: Buffer.alloc(15 * 1024 * 1024 + 16).toString('base64')
    }, adminCookie);
    assert.equal(tooBig.status, 413);

    // 2. Upload with path traversal in name -> sanitized
    const sampleText = 'Проверка документа CRM — кириллица и байты 12345';
    const sampleBytes = Buffer.from(sampleText, 'utf8');
    const upDisc = await req(port, 'POST', '/api/chat-files', {
      scope: 'discussion',
      refId: 'p1',
      name: '../../secret/договор_2026.txt',
      mime: 'text/plain',
      dataBase64: sampleBytes.toString('base64')
    }, adminCookie);
    assert.equal(upDisc.status, 201, JSON.stringify(upDisc.json));
    const discFile = upDisc.json;
    assert.equal(discFile.name, 'договор_2026.txt');
    assert.equal(discFile.size, sampleBytes.length);

    // 3. Post in project discussion WITHOUT text (only file)
    const postDisc = await req(port, 'POST', '/api/projects/p1/discussion', {
      text: '',
      fileId: discFile.id
    }, adminCookie);
    assert.equal(postDisc.status, 201, JSON.stringify(postDisc.json));
    const createdMsg = postDisc.json.messages.find(m => m.attachment && m.attachment.id === discFile.id);
    assert.ok(createdMsg, 'discussion message contains attachment');
    assert.equal(createdMsg.attachment.name, 'договор_2026.txt');

    // 4. Download auth checks: 401 unauthenticated, 403 outsider, 200 admin with exact bytes
    const dlNoAuth = await req(port, 'GET', `/api/chat-files/${discFile.id}`);
    assert.equal(dlNoAuth.status, 401);

    const dlOutsider = await req(port, 'GET', `/api/chat-files/${discFile.id}`, undefined, outsiderCookie);
    assert.equal(dlOutsider.status, 403);

    const dlAdmin = await req(port, 'GET', `/api/chat-files/${discFile.id}`, undefined, adminCookie);
    assert.equal(dlAdmin.status, 200);
    assert.equal(dlAdmin.headers['x-content-type-options'], 'nosniff');
    assert.match(dlAdmin.headers['content-disposition'], /^attachment;/);
    assert.deepEqual(dlAdmin.buf, sampleBytes);

    // 5. Delete discussion message -> file deleted from disk
    const delDisc = await req(port, 'DELETE', `/api/projects/p1/discussion/${encodeURIComponent(createdMsg.id)}`, undefined, adminCookie);
    assert.equal(delDisc.status, 200);
    const dlDeleted = await req(port, 'GET', `/api/chat-files/${discFile.id}`, undefined, adminCookie);
    assert.equal(dlDeleted.status, 404);

    // 6. Telegram team chat: sendDocument with file (with caption)
    app.telegram.applyUpdate({
      update_id: 1,
      message: {
        message_id: 10,
        date: Math.floor(Date.now() / 1000),
        chat: {id: -100555, type: 'supergroup', title: 'Команда Тест'},
        from: {id: 777, first_name: 'Иван', username: 'ivan'},
        text: 'Привет'
      }
    });
    
    await req(port, 'POST', '/api/telegram/link', {scope: 'team', chatId: '-100555'}, adminCookie);
    const upTg = await req(port, 'POST', '/api/chat-files', {
      scope: 'telegram',
      refId: '-100555',
      name: 'smeta.pdf',
      mime: 'application/pdf',
      dataBase64: Buffer.from('%PDF-1.4 test').toString('base64')
    }, adminCookie);
    assert.equal(upTg.status, 201, JSON.stringify(upTg.json));
    const tgSend = await req(port, 'POST', '/api/telegram/messages', {
      chatId: '-100555',
      text: 'Смета по проекту',
      fileId: upTg.json.id
    }, adminCookie);
    assert.equal(tgSend.status, 200, JSON.stringify(tgSend.json));
    const docCall = app.telegram.memory.sent.find(x => x.method === 'sendDocument');
    assert.ok(docCall, 'Telegram sendDocument was called');
    assert.equal(docCall.chat_id, '-100555');
    assert.match(docCall.caption, /Смета по проекту/);
    assert.equal(docCall.file_name, 'smeta.pdf');

    // 7. Inbox client chat: email with SMTP attachment (without text!)
    const upMail = await req(port, 'POST', '/api/chat-files', {
      scope: 'inbox',
      refId: 'conv1',
      name: 'kp.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      dataBase64: Buffer.from('PK-docx-content').toString('base64')
    }, adminCookie);
    assert.equal(upMail.status, 201, JSON.stringify(upMail.json));
    const mailRes = await req(port, 'POST', '/api/mail/send', {
      clientId: 'c1',
      to: 'anna@example.test',
      confirmTo: 'anna@example.test',
      subject: 'КП',
      text: '',
      fileId: upMail.json.id
    }, adminCookie);
    assert.equal(mailRes.status, 200, JSON.stringify(mailRes.json));
    assert.equal(sentMails.length, 1);
    assert.equal(sentMails[0].attachments.length, 1);
    assert.equal(sentMails[0].attachments[0].name, 'kp.docx');
    assert.deepEqual(sentMails[0].attachments[0].bytes, Buffer.from('PK-docx-content'));
    const savedMailMsg = (mailRes.json.state?.externalMessages || []).find(m => m.attachment && m.attachment.id === upMail.json.id);
    assert.ok(savedMailMsg, 'mail externalMessage saved with attachment');
    assert.equal(savedMailMsg.attachment.name, 'kp.docx');
  } finally {
    await app.close();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});
