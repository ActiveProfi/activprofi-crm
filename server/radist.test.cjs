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

function req(port, method, urlPath, body, cookie, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {'X-Requested-With': 'ActivProfi', ...extraHeaders};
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

function rawWebhookReq(port, urlPath, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': payload.length,
      ...extraHeaders,
    };
    const r = http.request({hostname: '127.0.0.1', port, path: urlPath, method: 'POST', headers}, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        resolve({status: res.statusCode, json});
      });
    });
    r.on('error', reject);
    r.write(payload);
    r.end();
  });
}

async function login(port, loginName, password) {
  const res = await req(port, 'POST', '/api/auth/login', {login: loginName, password});
  assert.equal(res.status, 200, 'login failed: ' + JSON.stringify(res.json));
  return (res.headers['set-cookie'] || [])[0].split(';')[0];
}

function createMockRadistServer(expectedApiKey) {
  const calls = [];
  let nextChatId = 7001;
  let nextMsgNum = 1;
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', c => chunks.push(c));
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = raw ? JSON.parse(raw) : null; } catch {}
      calls.push({
        method: request.method,
        url: request.url,
        apiKey: request.headers['x-api-key'],
        body: json,
      });
      if (request.headers['x-api-key'] !== expectedApiKey) {
        response.writeHead(401, {'Content-Type': 'application/json'});
        return response.end(JSON.stringify({detail: 'Invalid API key'}));
      }
      if (request.method === 'GET' && request.url.startsWith('/companies/42/connections/')) {
        response.writeHead(200, {'Content-Type': 'application/json'});
        return response.end(JSON.stringify({
          count: 2,
          connections: [
            {
              id: 101,
              name: 'АктивПрофи Telegram',
              type: 'telegram',
              radist_token: 'SECRET-RADIST-TOKEN-SHOULD-NOT-LEAK',
              last_status: {status_type: 'good', status_subtype: 'normal'},
              params: {
                user_id: '999',
                username: 'activprofi_corp',
                phone: '+79990001122',
                connect_url: 'https://radist.online/secret-qr-url',
              },
            },
            {
              id: 202,
              name: 'АктивПрофи MAX',
              type: 'max_personal',
              radist_token: 'SECRET-MAX-TOKEN',
              last_status: {status_type: 'good', status_subtype: 'normal'},
              params: {
                user_id: '888',
                phone: '+79990001133',
                device_id: 'dev-1',
                connect_url: 'https://radist.online/secret-max-qr',
              },
            },
          ],
        }));
      }
      if (request.method === 'POST' && request.url === '/companies/42/messaging/chats/') {
        const chatId = nextChatId++;
        response.writeHead(200, {'Content-Type': 'application/json'});
        return response.end(JSON.stringify({
          created_chat: true,
          created_contact: true,
          chat_id: chatId,
          contact_id: 500 + chatId,
        }));
      }
      if (request.method === 'POST' && request.url === '/companies/42/messaging/messages/') {
        const msgId = '00000000-0000-4000-8000-' + String(nextMsgNum++).padStart(12, '0');
        response.writeHead(200, {'Content-Type': 'application/json'});
        return response.end(JSON.stringify({
          mode: json.mode || 'async',
          chat: {chat_id: json.chat_id, connection_id: 101},
          message: {
            message_id: msgId,
            chat_id: String(json.chat_id),
            direction: 'outbound',
            message_type: 'text',
            text: {text: json.text?.text || ''},
            created_at: new Date().toISOString(),
          },
        }));
      }
      if (request.method === 'POST' && request.url === '/companies/42/webhooks/') {
        response.writeHead(200, {'Content-Type': 'application/json'});
        return response.end(JSON.stringify({
          id: 'wh-' + json.connection_id,
          url: json.url,
          events: json.events,
          connection_id: json.connection_id,
          has_secret: Boolean(json.secret),
        }));
      }
      response.writeHead(404, {'Content-Type': 'application/json'});
      response.end(JSON.stringify({detail: 'Not found'}));
    });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        url: 'http://127.0.0.1:' + server.address().port,
        calls,
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}

test('radist dormant mode when unconfigured', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-radist-off-'));
  const dbPath = path.join(tmpDir, 'crm.sqlite');
  const db = openDatabase(dbPath);
  migrate(db);
  createAdmin(db, {adminLogin: 'admin', adminPassword: 'Password123!', adminName: 'Админ'});
  db.close();

  const app = await start({
    host: '127.0.0.1',
    port: 0,
    databasePath: dbPath,
    telegramPoll: false,
    sipuniSync: false,
    imapPoll: false,
    radist: {apiKey: '', companyId: '', webhookSecret: '', apiBase: 'http://127.0.0.1:1', publicBaseUrl: ''},
  });
  try {
    const cookie = await login(app.port, 'admin', 'Password123!');
    const statusRes = await req(app.port, 'GET', '/api/radist/status', undefined, cookie);
    assert.equal(statusRes.status, 200);
    assert.deepEqual(statusRes.json, {
      configured: false,
      channels: {telegram: false, max: false},
      connections: [],
    });

    const whRes = await rawWebhookReq(app.port, '/api/radist/webhook/any-secret', {event_type: 'messages.create'});
    assert.equal(whRes.status, 403);
  } finally {
    await app.close();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

test('radist full flow: status, send by phone/username, chatId reuse, sales ACL, webhooks, dedup, 403 secret', async () => {
  const apiKey = 'radist-test-secret-api-key-999';
  const webhookSecret = 'whsec_test_radist_1234567890';
  const mock = await createMockRadistServer(apiKey);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-radist-on-'));
  const dbPath = path.join(tmpDir, 'crm.sqlite');

  const db = openDatabase(dbPath);
  migrate(db);
  createAdmin(db, {adminLogin: 'admin', adminPassword: 'Password123!', adminName: 'Админ'});
  const state = store.load(db);
  const salesUser = {id: 'u-sales1', name: 'Менеджер 1', role: 'sales', active: true, login: 'sales1'};
  const otherSales = {id: 'u-sales2', name: 'Менеджер 2', role: 'sales', active: true, login: 'sales2'};
  state.users.push(salesUser, otherSales);
  const pipe = state.pipelines[0];
  state.clients.push(
    {id: 'c-phone', name: 'Иван Телефон', company: 'ООО Тест', phone: '8 (914) 555-01-01', socials: '', ownerId: 'u-sales1', pipelineId: pipe.id, stageId: pipe.stages[0].id, notes: []},
    {id: 'c-user', name: 'Ольга Ник', company: 'ООО Ник', phone: '', socials: 'https://t.me/olga_client_tg', ownerId: 'u-sales1', pipelineId: pipe.id, stageId: pipe.stages[0].id, notes: []},
    {id: 'c-foreign', name: 'Чужой Клиент', company: 'ООО Чужой', phone: '+79145550199', socials: '', ownerId: 'u-sales2', pipelineId: pipe.id, stageId: pipe.stages[0].id, notes: []},
    {id: 'c-inbound-phone', name: 'Пётр Входящий', company: '', phone: '+7 914 777-88-99', socials: '', ownerId: 'u-sales1', pipelineId: pipe.id, stageId: pipe.stages[0].id, notes: []}
  );
  store.save(db, state, {
    passwords: {
      'u-sales1': hashPassword('SalesPass123!'),
      'u-sales2': hashPassword('SalesPass123!'),
    },
  });
  db.close();

  const app = await start({
    host: '127.0.0.1',
    port: 0,
    databasePath: dbPath,
    telegramPoll: false,
    sipuniSync: false,
    imapPoll: false,
    radist: {
      apiKey,
      companyId: '42',
      webhookSecret,
      apiBase: mock.url,
      publicBaseUrl: 'https://crm.activprofistudio.ru',
    },
  });

  try {
    const adminCookie = await login(app.port, 'admin', 'Password123!');
    const salesCookie = await login(app.port, 'sales1', 'SalesPass123!');

    // 1. GET /api/radist/status — no secret leaks
    const statusRes = await req(app.port, 'GET', '/api/radist/status', undefined, salesCookie);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.configured, true);
    assert.deepEqual(statusRes.json.channels, {telegram: true, max: true});
    assert.equal(statusRes.json.connections.length, 2);
    const serialized = JSON.stringify(statusRes.json);
    assert.ok(!serialized.includes(apiKey), 'API key must never leak');
    assert.ok(!serialized.includes('SECRET-RADIST-TOKEN'), 'radist_token must never leak');
    assert.ok(!serialized.includes('secret-qr-url'), 'connect_url must never leak');

    // 2. First message by phone -> creates chat & sends message
    const send1 = await req(app.port, 'POST', '/api/radist/send', {
      clientId: 'c-phone',
      channel: 'telegram',
      text: 'Добрый день от АктивПрофи!',
    }, salesCookie);
    assert.equal(send1.status, 200, JSON.stringify(send1.json));
    assert.equal(send1.json.delivery.status, 'sent');
    assert.equal(send1.json.delivery.chatId, '7001');
    assert.equal(send1.json.delivery.connectionId, 101);
    const createChatCall1 = mock.calls.find(c => c.url === '/companies/42/messaging/chats/');
    assert.ok(createChatCall1);
    assert.equal(createChatCall1.body.phone, '+79145550101');
    assert.equal(createChatCall1.body.connection_id, 101);

    // 3. Second message to same client -> reuses saved chatId (no second POST /messaging/chats/)
    const chatCreatesBefore = mock.calls.filter(c => c.url === '/companies/42/messaging/chats/').length;
    const send2 = await req(app.port, 'POST', '/api/radist/send', {
      clientId: 'c-phone',
      channel: 'telegram',
      text: 'Уточняю детали',
    }, salesCookie);
    assert.equal(send2.status, 200);
    assert.equal(send2.json.delivery.chatId, '7001');
    const chatCreatesAfter = mock.calls.filter(c => c.url === '/companies/42/messaging/chats/').length;
    assert.equal(chatCreatesAfter, chatCreatesBefore, 'Should reuse saved chatId without recreating chat');

    // 4. First message by Telegram username (no phone)
    const sendUser = await req(app.port, 'POST', '/api/radist/send', {
      clientId: 'c-user',
      channel: 'telegram',
      text: 'Привет по нику!',
    }, salesCookie);
    assert.equal(sendUser.status, 200, JSON.stringify(sendUser.json));
    const userChatCall = mock.calls.filter(c => c.url === '/companies/42/messaging/chats/').at(-1);
    assert.equal(userChatCall.body.user_name, 'olga_client_tg');
    assert.equal(userChatCall.body.phone, undefined);

    // 5. MAX message by phone -> picks connection 202
    const sendMax = await req(app.port, 'POST', '/api/radist/send', {
      clientId: 'c-phone',
      channel: 'max',
      text: 'Сообщение в MAX',
    }, salesCookie);
    assert.equal(sendMax.status, 200, JSON.stringify(sendMax.json));
    assert.equal(sendMax.json.delivery.connectionId, 202);
    assert.equal(sendMax.json.delivery.channelId, 'radist_max');

    // 6. Access control: sales1 cannot send to sales2's client -> 403
    const forbiddenSend = await req(app.port, 'POST', '/api/radist/send', {
      clientId: 'c-foreign',
      channel: 'telegram',
      text: 'Попытка написать чужому клиенту',
    }, salesCookie);
    assert.equal(forbiddenSend.status, 403);

    // 7. Webhook registration: sales -> 403, admin -> 200
    const forbiddenReg = await req(app.port, 'POST', '/api/radist/webhooks/register', {}, salesCookie);
    assert.equal(forbiddenReg.status, 403);

    const regRes = await req(app.port, 'POST', '/api/radist/webhooks/register', {}, adminCookie);
    assert.equal(regRes.status, 200, JSON.stringify(regRes.json));
    assert.equal(regRes.json.ok, true);
    assert.equal(regRes.json.registered.length, 2);
    const whRegCalls = mock.calls.filter(c => c.url === '/companies/42/webhooks/');
    assert.equal(whRegCalls.length, 2);
    assert.equal(whRegCalls[0].body.url, 'https://crm.activprofistudio.ru/api/radist/webhook/' + webhookSecret);
    assert.deepEqual(whRegCalls[0].body.events, ['messages.create']);

    // 8. Incoming webhook with wrong secret -> 403
    const badWh = await rawWebhookReq(app.port, '/api/radist/webhook/wrong_secret_value', {
      company_id: 42,
      event_type: 'messages.create',
      event: {},
    });
    assert.equal(badWh.status, 403);

    // 9. Incoming webhook matching saved chatId (7001 -> c-phone) + deduplication
    const inboundPayload1 = {
      company_id: 42,
      event_type: 'messages.create',
      event: {
        connection_id: 101,
        contact_id: 555,
        chat_id: '7001',
        message: {
          message_id: '11111111-1111-4111-8111-111111111111',
          chat_id: '7001',
          direction: 'inbound',
          message_type: 'text',
          author: {id: 'a1', name: 'Иван', external_id: 'tg1', phone: null, actor: null},
          created_at: new Date().toISOString(),
          text: {text: 'Ответ клиента по chatId'},
        },
      },
    };
    const wh1 = await rawWebhookReq(app.port, '/api/radist/webhook/' + webhookSecret, inboundPayload1);
    assert.equal(wh1.status, 200);
    assert.equal(wh1.json.ok, true);
    assert.equal(wh1.json.clientId, 'c-phone');

    // Duplicate webhook -> deduped
    const wh1Dup = await rawWebhookReq(app.port, '/api/radist/webhook/' + webhookSecret, inboundPayload1);
    assert.equal(wh1Dup.status, 200);
    assert.equal(wh1Dup.json.duplicate, true);

    // 10. Incoming webhook matching client by phone (new chat_id 8888 -> c-inbound-phone)
    const whByPhone = await rawWebhookReq(app.port, '/api/radist/webhook/' + webhookSecret, {
      company_id: 42,
      event_type: 'messages.create',
      event: {
        connection_id: 101,
        contact_id: null,
        chat_id: '8888',
        message: {
          message_id: '22222222-2222-4222-8222-222222222222',
          chat_id: '8888',
          direction: 'inbound',
          message_type: 'text',
          author: {id: 'a2', name: 'Пётр', external_id: 'tg2', phone: '+79147778899', actor: null},
          created_at: new Date().toISOString(),
          text: {text: 'Здравствуйте, интересует автоматизация'},
        },
      },
    });
    assert.equal(whByPhone.status, 200);
    assert.equal(whByPhone.json.clientId, 'c-inbound-phone');

    // Verify stored messages in DB via workspace API
    const ws = await req(app.port, 'GET', '/api/workspace', undefined, salesCookie);
    assert.equal(ws.status, 200);
    const msgs1 = ws.json.state.externalMessages.filter(m => m.externalMessageId === '11111111-1111-4111-8111-111111111111');
    assert.equal(msgs1.length, 1, 'Duplicate webhook must not create 2 messages');
    assert.equal(msgs1[0].text, 'Ответ клиента по chatId');

    const msgsPhone = ws.json.state.externalMessages.filter(m => m.externalMessageId === '22222222-2222-4222-8222-222222222222');
    assert.equal(msgsPhone.length, 1);
    const convPhone = ws.json.state.conversations.find(c => c.id === msgsPhone[0].conversationId);
    assert.equal(convPhone.clientId, 'c-inbound-phone');
    assert.equal(convPhone.externalChatId, '8888');
  } finally {
    await app.close();
    await mock.close();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});
