const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');
const http = require('node:http');
const {start} = require('./app.cjs');

function request(port, method, pathname, {body, cookie} = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      hostname: '127.0.0.1', port, path: pathname, method,
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'ActivProfi',
        ...(cookie ? {Cookie: cookie} : {}),
        ...(data ? {'Content-Length': data.length} : {}),
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        let json; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { json = undefined; }
        resolve({status: res.statusCode, json, cookie: res.headers['set-cookie']});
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

async function startApp({seedDemo = false} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-sales-ux-'));
  const app = await start({
    host: '127.0.0.1',
    port: 0,
    databasePath: path.join(dir, 'crm.sqlite'),
    adminLogin: 'admin',
    adminPassword: 'admin-pass-1',
    adminName: 'Администратор',
    seedDemo,
    seedPassword: 'demo-pass-1',
    sessionDays: 1,
    cookieSecure: false,
    trustProxy: false,
    telegramMock: true,
    sipuniMock: true,
  });
  return {
    port: app.port,
    close: async () => {
      await app.close();
      fs.rmSync(dir, {recursive: true, force: true});
    },
  };
}

test('stage kind "done" ("Сдан") allows saving client edits and opening conversations', async () => {
  const app = await startApp({seedDemo: true});
  try {
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const ws = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    assert.equal(ws.status, 200);
    const next = structuredClone(ws.json.state);
    const pipe = next.pipelines[0];
    if (!pipe.stages.some(s => s.kind === 'done')) {
      pipe.stages.push({id: 'stage-done-test', name: 'Сдан', kind: 'done'});
    }
    const client = next.clients[0];
    client.company = 'Обновлённая компания ООО';
    next.conversations.push({
      id: 'conv-done-test',
      clientId: client.id,
      channelId: 'telegram',
      demo: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      unreadBy: {},
    });
    const saved = await request(app.port, 'PUT', '/api/workspace', {
      cookie: admin,
      body: {revision: ws.json.revision, state: next},
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.ok(saved.json.state.pipelines[0].stages.some(s => s.kind === 'done'));
    assert.equal(saved.json.state.clients.find(c => c.id === client.id).company, 'Обновлённая компания ООО');
    assert.ok(saved.json.state.conversations.some(c => c.id === 'conv-done-test'));
  } finally {
    await app.close();
  }
});

test('client archive/unarchive, admin-only delete, and lead batch editing', async () => {
  const app = await startApp({seedDemo: true});
  try {
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const elena = await login(app.port, 'elena', 'demo-pass-1');

    // 1. Sales archives and unarchives own client
    let wsSales = await request(app.port, 'GET', '/api/workspace', {cookie: elena});
    const own = wsSales.json.state.clients.find(c => c.ownerId === 'sales');
    assert.ok(own, 'expected sales client in demo seed');

    let next = structuredClone(wsSales.json.state);
    next.clients.find(c => c.id === own.id).archived = true;
    next.clients.find(c => c.id === own.id).archivedAt = '2026-12-22T01:00:00.000Z';
    let res = await request(app.port, 'PUT', '/api/workspace', {
      cookie: elena,
      body: {revision: wsSales.json.revision, state: next},
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.state.clients.find(c => c.id === own.id).archived, true);

    next = structuredClone(res.json.state);
    delete next.clients.find(c => c.id === own.id).archived; delete next.clients.find(c => c.id === own.id).archivedAt;
    res = await request(app.port, 'PUT', '/api/workspace', {
      cookie: elena,
      body: {revision: res.json.revision, state: next},
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.state.clients.find(c => c.id === own.id).archived, undefined);

    // 2. Sales cannot delete client (403)
    next = structuredClone(res.json.state);
    next.clients = next.clients.filter(c => c.id !== own.id);
    res = await request(app.port, 'PUT', '/api/workspace', {
      cookie: elena,
      body: {revision: res.json.revision, state: next},
    });
    assert.equal(res.status, 403);

    // 3. Admin deletes client and linked conversation is cleanly unbound
    let wsAdmin = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    next = structuredClone(wsAdmin.json.state);
    next.conversations.push({
      id: 'conv-empty-deleted',
      clientId: own.id,
      channelId: 'telegram',
      demo: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      unreadBy: {},
    }, {
      id: 'conv-for-deleted',
      clientId: own.id,
      channelId: 'telegram',
      demo: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      unreadBy: {},
    });
    next.externalMessages.push({
      id: 'msg-for-deleted',
      conversationId: 'conv-for-deleted',
      direction: 'outbound',
      authorId: 'admin',
      text: 'Тест истории',
      status: 'draft',
      at: new Date().toISOString(),
    });
    res = await request(app.port, 'PUT', '/api/workspace', {
      cookie: admin,
      body: {revision: wsAdmin.json.revision, state: next},
    });
    assert.equal(res.status, 200);

    next = structuredClone(res.json.state);
    next.clients = next.clients.filter(c => c.id !== own.id);
    res = await request(app.port, 'PUT', '/api/workspace', {
      cookie: admin,
      body: {revision: res.json.revision, state: next},
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.ok(!res.json.state.clients.some(c => c.id === own.id));
    assert.ok(!res.json.state.conversations.some(c => c.id === 'conv-empty-deleted'));
    assert.equal(res.json.state.conversations.find(c => c.id === 'conv-for-deleted').clientId, '');

    // 4. Admin can edit lead batch name, fileDate, group; empty name -> 400
    next = structuredClone(res.json.state);
    const batchId = 'batch-edit-test';
    next.leadBatches.push({id: batchId, name: 'Старая база', baseName: 'Старая база', fileDate: '2026-12-01', at: '2026-12-01', file: 'test.csv', skipped: 0});
    res = await request(app.port, 'PUT', '/api/workspace', {
      cookie: admin,
      body: {revision: res.json.revision, state: next},
    });
    assert.equal(res.status, 200);

    next = structuredClone(res.json.state);
    const b = next.leadBatches.find(x => x.id === batchId);
    b.name = 'Новая база 22.12';
    b.baseName = 'Новая база 22.12';
    b.fileDate = '2026-12-22';
    b.group = 'proposal';
    res = await request(app.port, 'PUT', '/api/workspace', {
      cookie: admin,
      body: {revision: res.json.revision, state: next},
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const savedBatch = res.json.state.leadBatches.find(x => x.id === batchId);
    assert.equal(savedBatch.name, 'Новая база 22.12');
    assert.equal(savedBatch.fileDate, '2026-12-22');
    assert.equal(savedBatch.group, 'proposal');

    next = structuredClone(res.json.state);
    next.leadBatches.find(x => x.id === batchId).name = '   ';
    const bad = await request(app.port, 'PUT', '/api/workspace', {
      cookie: admin,
      body: {revision: res.json.revision, state: next},
    });
    assert.equal(bad.status, 400);
  } finally {
    await app.close();
  }
});

test('frontend inbox search and client channel link helpers', () => {
  const inboxSrc = fs.readFileSync(path.join(__dirname, '..', 'variant-b', 'assets', 'inbox-ui.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'variant-b', 'app.js'), 'utf8');
  const leadsSrc = fs.readFileSync(path.join(__dirname, '..', 'variant-b', 'leads-ui.js'), 'utf8');

  // Check UI markers
  assert.ok(inboxSrc.includes('placeholder="Имя, компания, телефон, почта или Telegram"'));
  assert.ok(inboxSrc.includes('id="inbox-choose-search"'));
  assert.ok(appSrc.includes('!c.inLeadBase&&!c.archived&&c.pipelineId===pipe.id'));
  assert.ok(appSrc.includes('id="client-archive-filter"'));
  assert.ok(leadsSrc.includes('id="lead-archive-filter"'));
  assert.ok(leadsSrc.includes("action('Изменить базу','edit-batch',b.id)"));
  assert.ok(appSrc.includes("'edit-batch'"));

  // Evaluate inboxClientMatches in VM
  const inboxMatchCode = inboxSrc.match(/function inboxClientMatches[\s\S]*?\nfunction inboxClientSummary/)?.[0].replace(/\nfunction inboxClientSummary$/, '');
  assert.ok(inboxMatchCode, 'inboxClientMatches must exist');
  const ctx = {};
  vm.runInNewContext(inboxMatchCode, ctx);
  const sample = {
    name: 'Иван Петров',
    company: 'ООО Ромашка',
    phone: '+7 (999) 123-45-67',
    email: 'ivan@romashka.example',
    socials: 'https://t.me/ivan_tg\nhttps://max.ru/u/ivan_max',
  };
  assert.equal(ctx.inboxClientMatches(sample, 'ромашка'), true);
  assert.equal(ctx.inboxClientMatches(sample, 'ivan_tg'), true);
  assert.equal(ctx.inboxClientMatches(sample, '9991234567'), true);
  assert.equal(ctx.inboxClientMatches(sample, 'ivan@romashka'), true);
  assert.equal(ctx.inboxClientMatches(sample, 'несуществующий'), false);

  // Evaluate normalizePhoneForTg and clientChannelLinks in VM
  const normCode = appSrc.match(/function normalizePhoneForTg[\s\S]*?\nfunction clientChannelsBlock/)?.[0].replace(/\nfunction clientChannelsBlock$/, '');
  assert.ok(normCode, 'normalizePhoneForTg & clientChannelLinks must exist');
  const ctx2 = {};
  vm.runInNewContext(normCode, ctx2);
  assert.equal(ctx2.normalizePhoneForTg('8 (999) 123-45-67'), '+79991234567');
  assert.equal(ctx2.normalizePhoneForTg('9991234567'), '+79991234567');
  assert.equal(ctx2.normalizePhoneForTg('+375 29 123-45-67'), '+375291234567');

  const bySocial = ctx2.clientChannelLinks(sample);
  assert.equal(bySocial.tgUrl, 'https://t.me/ivan_tg');
  assert.equal(bySocial.tgByPhone, false);
  assert.equal(bySocial.maxUrl, 'https://max.ru/u/ivan_max');

  const byPhone = ctx2.clientChannelLinks({phone: '8 (914) 555-01-02', email: 'a@b.test', socials: ''});
  assert.equal(byPhone.tgUrl, 'https://t.me/+79145550102');
  assert.equal(byPhone.tgByPhone, true);
  assert.equal(byPhone.maxUrl, '');
});
