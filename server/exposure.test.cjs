const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {assertExposure, clientIp, cookieIsSecure} = require('./exposure.cjs');
const {createLoginGuard, LOCK_MESSAGE} = require('./login-guard.cjs');
const {start} = require('./app.cjs');

test('public address requires https proxy and refuses demo data and example passwords', () => {
  assert.equal(assertExposure({host: '127.0.0.1', port: 0, cookieSecure: false, trustProxy: false}).publicBind, false);
  assert.throws(() => assertExposure({host: '0.0.0.0', port: 3212, seedDemo: true, cookieSecure: true, trustProxy: true}), /SEED_DEMO/);
  assert.throws(() => assertExposure({host: '0.0.0.0', port: 3212, cookieSecure: false, trustProxy: true}), /COOKIE_SECURE/);
  assert.throws(() => assertExposure({host: '0.0.0.0', port: 3212, cookieSecure: true, trustProxy: false}), /TRUST_PROXY/);
  assert.throws(() => assertExposure({host: '0.0.0.0', port: 3212, cookieSecure: true, trustProxy: true, adminPassword: 'change-me-now'}), /ADMIN_PASSWORD/);
  assert.equal(assertExposure({host: '0.0.0.0', port: 3212, cookieSecure: true, trustProxy: true, adminPassword: 'own-secret-1'}).publicBind, true);
});

test('proxy headers are trusted only when asked', () => {
  const req = {socket: {remoteAddress: '10.0.0.8'}, headers: {'x-forwarded-for': '203.0.113.9, 10.0.0.8', 'x-forwarded-proto': 'https'}};
  assert.equal(clientIp(req, {trustProxy: false}), '10.0.0.8');
  assert.equal(clientIp(req, {trustProxy: true}), '203.0.113.9');
  assert.equal(cookieIsSecure(req, {cookieSecure: false, trustProxy: false}), false);
  assert.equal(cookieIsSecure(req, {cookieSecure: false, trustProxy: true}), true);
  assert.equal(cookieIsSecure({headers: {}, socket: {}}, {cookieSecure: true, trustProxy: false}), true);
});

test('login lockout counts wrong passwords and then lets the right one through after the window', () => {
  let now = 1_000;
  const guard = createLoginGuard({now: () => now, accountLimit: 2, windowMs: 1000});
  assert.equal(guard.status('1.1.1.1', 'ivan').locked, false);
  guard.fail('1.1.1.1', 'ivan');
  guard.fail('1.1.1.1', 'ivan');
  assert.equal(guard.status('1.1.1.1', 'ivan').locked, true);
  assert.equal(guard.status('1.1.1.1', 'other').locked, false);
  guard.success('ivan');
  assert.equal(guard.status('1.1.1.1', 'ivan').locked, false);
  guard.fail('1.1.1.1', 'ivan');
  guard.fail('1.1.1.1', 'ivan');
  now += 1001;
  assert.equal(guard.status('1.1.1.1', 'ivan').locked, false);
  assert.match(LOCK_MESSAGE, /15 минут/);
});

test('A-08: main locks and partial counts survive overflow, reserve survives a free slot', () => {
  let time = 0;
  const guard = createLoginGuard({now: () => time, capacity: 2, reserveSize: 1});
  const window = 15 * 60 * 1000;
  for (let i = 0; i < 8; i++) guard.fail('ip', 'locked');
  for (let i = 0; i < 7; i++) guard.fail('ip', 'partial');
  time = 100;
  for (let i = 0; i < 7; i++) guard.fail('ip', 'reserve');
  assert.equal(guard.status('ip', 'locked').retryMs, window - 100);
  assert.equal(guard.fail('ip', 'partial').locked, true);
  guard.success('partial');
  assert.equal(guard.status('ip', 'reserve').locked, false);
  assert.equal(guard.fail('ip', ' RESERVE ').locked, true);
  guard.success('reserve');
  time = window;
  assert.equal(guard.status('ip', 'reserve').retryMs, 100);
  time += 100;
  assert.equal(guard.status('ip', 'reserve').locked, false);
  guard.fail('ip', 'one');
  guard.fail('ip', 'two');
  guard.fail('ip', 'three');
  for (let i = 0; i < 7; i++) guard.fail('ip', 'three');
  assert.equal(guard.status('ip', 'one').locked, false);
  assert.equal(guard.status('ip', 'two').locked, false);
  assert.equal(guard.status('ip', 'four').locked, true);
});

test('A-08: a newly expired main slot is reused between reserve sweeps', () => {
  let time = 10;
  const guard = createLoginGuard({now: () => time, windowMs: 1000, capacity: 1, reserveSize: 1, accountLimit: 2});
  guard.fail('ip', 'old');
  time = 1000;
  guard.status('ip', 'old');
  time = 1010;
  guard.fail('ip', 'new');
  guard.fail('ip', 'new');
  assert.equal(guard.status('ip', 'new').locked, true);
  assert.equal(guard.status('ip', 'unrelated').locked, false);
});

test('A-08: late collisions and successful login cannot clear shared failures', () => {
  let time = 0;
  const guard = createLoginGuard({now: () => time, windowMs: 1000, capacity: 1, reserveSize: 1, accountLimit: 3});
  guard.fail('ip', 'main');
  guard.fail('ip', 'first');
  time = 999;
  guard.fail('ip', 'second');
  guard.success('second');
  time = 1000;
  assert.equal(guard.fail('ip', 'second').retryMs, 1000);
  guard.success('first');
  time = 1999;
  assert.equal(guard.status('ip', 'first').retryMs, 1);
  time = 2000;
  assert.equal(guard.status('ip', 'second').locked, false);
});

test('A-08: IP threshold stays at 40 when main expires and reserve remains active', () => {
  let time = 0;
  const guard = createLoginGuard({now: () => time, capacity: 1, reserveSize: 1, windowMs: 1000});
  guard.fail('main', 'a');
  guard.success('a');
  time = 500;
  for (let i = 0; i < 39; i++) {
    assert.equal(guard.fail('reserve', 'a').locked, false);
    guard.success('a');
  }
  time = 1000;
  assert.equal(guard.fail('reserve', 'b').retryMs, 500);
  guard.success('b');
  assert.equal(guard.status('reserve', 'other').locked, true);
  time = 1500;
  assert.equal(guard.status('reserve', 'other').locked, false);
});

test('A-08: bounded keys retain long distinct inputs and repeated windows recover capacity', () => {
  let time = 0;
  const guard = createLoginGuard({now: () => time, windowMs: 1000, capacity: 2, reserveSize: 1, accountLimit: 2});
  const prefix = 'x'.repeat(16000);
  for (let cycle = 0; cycle < 5; cycle++) {
    const login = prefix + cycle;
    guard.fail('ip', login);
    assert.equal(guard.fail('ip', login.toUpperCase()).locked, true);
    assert.equal(guard.fail('ip', login + 'b').locked, false);
    guard.fail('ip', 'overflow');
    assert.equal(guard.fail('ip', 'overflow').locked, true);
    assert.equal(guard.status('ip', login + 'b').locked, false);
    time += 1000;
  }
});

function request(port, method, pathname, {body, headers} = {}) {
  const http = require('node:http');
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({hostname: '127.0.0.1', port, path: pathname, method, headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi', ...(data ? {'Content-Length': data.length} : {}), ...headers}}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json; try { json = JSON.parse(text); } catch { json = {}; }
        resolve({status: res.statusCode, headers: res.headers, json});
      });
    });
    req.on('error', reject);
    req.end(data || undefined);
  });
}

test('secure cookie follows https behind the proxy and a locked login stays locked', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-expose-'));
  const app = await start({host: '127.0.0.1', port: 0, databasePath: path.join(dir, 'crm.sqlite'), seedDemo: false, adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Ксения', sessionDays: 2, cookieSecure: false, trustProxy: true, telegramPoll: false, sipuniSync: false});
  try {
    const plain = await request(app.port, 'POST', '/api/auth/login', {body: {login: 'admin', password: 'admin-pass-1'}});
    assert.equal(plain.status, 200);
    assert.equal(String(plain.headers['set-cookie']).includes('Secure'), false);
    const secure = await request(app.port, 'POST', '/api/auth/login', {body: {login: 'admin', password: 'admin-pass-1'}, headers: {'X-Forwarded-Proto': 'https'}});
    assert.match(String(secure.headers['set-cookie']), /Secure/);
    for (let i = 0; i < 8; i += 1) {
      const failed = await request(app.port, 'POST', '/api/auth/login', {body: {login: 'nobody-lock', password: 'wrong-pass-1'}});
      assert.equal(failed.status, 401);
    }
    const locked = await request(app.port, 'POST', '/api/auth/login', {body: {login: 'nobody-lock', password: 'admin-pass-1'}});
    assert.equal(locked.status, 429);
    assert.equal(locked.json.error, LOCK_MESSAGE);
    const admin = await request(app.port, 'POST', '/api/auth/login', {body: {login: 'admin', password: 'admin-pass-1'}});
    assert.equal(admin.status, 200);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
