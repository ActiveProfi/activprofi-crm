const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {start} = require('./app.cjs');
const {openDatabase, migrate} = require('./db.cjs');
const {createAdmin} = require('./bootstrap.cjs');
const store = require('./store.cjs');
const {hashPassword} = require('./passwords.cjs');

async function listen() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-'));
  const app = await start({
    host: '127.0.0.1',
    port: 0,
    databasePath: path.join(dir, 'crm.sqlite'),
    seedDemo: true,
    seedPassword: 'demo-pass-1',
    adminLogin: 'admin',
    adminPassword: 'admin-pass-1',
    adminName: 'Ксения',
    sessionDays: 2,
    cookieSecure: false,
  });
  return {app, dir};
}

function request(port, method, pathname, {body, cookie, headers, raw} = {}) {
  return new Promise((resolve, reject) => {
    const data = raw || (body === undefined ? null : Buffer.from(JSON.stringify(body)));
    const req = http.request({
      hostname: '127.0.0.1', port, path: pathname, method,
      headers: {
        ...(data ? {'Content-Type': 'application/json', 'Content-Length': data.length} : {}),
        ...(cookie ? {Cookie: cookie} : {}),
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json;
        try { json = JSON.parse(buf.toString('utf8')); } catch { json = undefined; }
        resolve({status: res.statusCode, headers: res.headers, json, buf});
      });
    });
    req.on('error', reject);
    req.end(data || undefined);
  });
}

function cookieOf(response) {
  const raw = response.headers['set-cookie']?.[0] || '';
  return raw.split(';')[0];
}

async function login(port, loginName, password) {
  const response = await request(port, 'POST', '/api/auth/login', {
    body: {login: loginName, password},
    headers: {'X-Requested-With': 'ActivProfi'},
  });
  assert.equal(response.status, 200, JSON.stringify(response.json));
  return cookieOf(response);
}

test('DB-01 TC-05 FG-02: restored IDs, snapshot history and correlated audit', async t => {
  const {app, dir} = await listen();
  t.after(async () => { await app.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const {port, db} = app;
  const lines = [];
  const log = t.mock.method(console, 'info', line => lines.push(line));
  const headers = {'X-Requested-With': 'ActivProfi'};
  const cookie = await login(port, 'admin', 'admin-pass-1');
  const call = (method, path, body) => request(port, method, path, {cookie, headers, body});
  function event(res) {
    const found = lines.map(line => JSON.parse(line)).find(e => e.requestId === res.headers['x-request-id']);
    assert.ok(found);
    assert.equal(found.status, res.status);
    return found;
  }
  const failed = await call('POST', '/api/auth/login', {login:'probe@example.test', password:'private-password'});
  assert.equal(event(failed).status, 401);
  assert.ok(event(failed).source);
  const snapshot = await call('GET', '/api/migration/export');
  const original = snapshot.json.state;
  const extra = {id:'restore-probe', name:'Private probe', email:'probe@example.test', notes:[], inLeadBase:true};
  const restore = async state => {
    const response = await call('POST', '/api/migration/import', {state});
    assert.equal(response.status, 200, response.json?.error);
    return response;
  };
  const withClient = {...original, clients:[...original.clients, extra]};
  const first = await restore(withClient);
  assert.equal(event(first).historyReplaced, false);
  const prior = first.json.state.clients.find(c => c.id === extra.id);
  await restore(original);
  const again = await restore(withClient);
  const stale = await call('POST', '/api/records', {items:[{kind:'client', id:extra.id,
    rev:prior.recordRev, data:{...prior, name:'Stale'}}]});
  assert.equal(stale.status, 409);
  assert.equal(store.load(db).clients.find(c => c.id === extra.id).name, extra.name);
  assert.equal(event(snapshot).clients, original.clients.length);
  assert.equal(event(again).historyReplaced, true);
  const audit = store.load(db).permissionAudit;
  assert.deepEqual(audit.slice(0, -1), original.permissionAudit);
  assert.equal(audit.at(-1).type, 'snapshot.import');
  assert.equal(audit.at(-1).id, again.headers['x-request-id']);
  const ws = (await call('GET', '/api/workspace')).json;
  ws.state.rolePermissions.sales = {'clients.edit':false};
  const changed = await call('PUT', '/api/workspace', ws);
  assert.equal(changed.status, 200, changed.json.error);
  assert.equal(event(changed).roles, 1);
  const created = await call('POST', '/api/users', {login:'probe-user', name:'Private probe', role:'sales', password:'private-password'});
  assert.equal(created.status, 201);
  assert.equal(event(created).users, 1);
  const disabled = await call('POST', '/api/employees/access', {
    id:created.json.state.users.find(u => u.login === 'probe-user').id,
    accountDisabled:true, revision:created.json.revision,
  });
  assert.equal(event(disabled).status, 200);
  assert.equal(event(disabled).event, 'employees/access');
  const denied = await request(port, 'GET', '/api/integrations/export');
  assert.equal(event(denied).status, 401);
  const key = await call('POST', '/api/integration-keys', {name:'Private probe', scope:'export:read'});
  const get = format => request(port, 'GET', '/api/integrations/export?format=' + format,
    {headers:{'X-API-Key':key.json.key}});
  const json = await get('json');
  const csv = await get('csv');
  assert.equal(event(json).rows, json.json.rows.length);
  assert.equal(event(csv).rows, json.json.rows.length);
  assert.equal(event(csv).format, 'csv');
  assert.ok(!lines.join('').includes(key.json.key));
  assert.doesNotMatch(lines.join(''), /Private probe|probe@example|admin-pass-1|private-password|probe-user/);
  log.mock.mockImplementation(() => { throw Error('collector unavailable'); });
  assert.equal((await get('json')).status, 200);
});

test('P07/P08: workspace, record conflicts, payment history and storage rollback', async t => {
  const {app, dir} = await listen();
  t.after(async () => { await app.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const {port, db} = app;
  const cookie = await login(port, 'admin', 'admin-pass-1');
  const headers = {'X-Requested-With': 'ActivProfi'};
  const read = async () => (await request(port, 'GET', '/api/workspace', {cookie})).json;
  const put = body => request(port, 'PUT', '/api/workspace', {cookie, headers, body});
  const record = (data, session = cookie) => request(port, 'POST', '/api/records', {
    cookie: session, headers, body: {items: [{id: data.id, kind: 'client', rev: data.recordRev, data}]},
  });
  const initial = await read();
  const old = structuredClone(initial.state.clients[0]);
  const client = state => state.clients.find(c => c.id === old.id);
  const forged = {...old, payments: [{kind: 'payment', amount: 1}]};
  assert.equal((await record(forged)).status, 403);
  initial.state.clients[0].name += ' edited';
  initial.state.clients[0].recordRev = 999;
  initial.state.communications.push({id:'local-note', kind:'call', createdBy:initial.user.id,
    entityId:old.id, entityType:'client', createdAt:'old'});
  initial.state.conversations.push({id:'local-chat', clientId:old.id, channelId:'email', readBy:{}});
  const saved = await put(initial);
  assert.equal(saved.status, 200, saved.json.error);
  assert.equal(client(saved.json.state).recordRev, old.recordRev + 1);
  assert.equal((await record(old)).status, 409);
  const ws = await read();
  const note = state => state.communications.find(m => m.id === 'local-note');
  const chat = state => state.conversations.find(m => m.id === 'local-chat');
  assert.notEqual(note(ws.state).createdAt, 'old');
  for (const change of [
    s => { note(s).createdBy = 'other'; },
    s => { note(s).createdAt = 'old'; },
    s => { note(s).entityId = 'missing'; },
    s => { chat(s).readBy.other = 1; },
    s => { client(s).payments = forged.payments; },
  ]) {
    const copy = structuredClone(ws);
    change(copy.state);
    assert.equal((await put(copy)).status, 403);
  }
  chat(ws.state).readBy[ws.user.id] = 1;
  assert.equal((await put(ws)).status, 400);
  chat(ws.state).readBy[ws.user.id] = 0;
  note(ws.state).note = 'update';
  assert.equal((await put(ws)).status, 200);
  const sales = await login(port, 'elena', 'demo-pass-1');
  const visible = (await request(port, 'GET', '/api/workspace', {cookie:sales})).json.state.clients;
  const hidden = initial.state.clients.find(c => !visible.some(v => v.id === c.id));
  assert.ok(hidden);
  const denied = await record(hidden, sales);
  assert.equal(denied.status, 403);
  assert.deepEqual(denied.json, (await record({...hidden, id:'missing'}, sales)).json);
  const before = await read();
  db.run("CREATE TEMP TRIGGER fail_write BEFORE INSERT ON clients BEGIN SELECT RAISE(ABORT, 'private-storage-detail'); END");
  const failed = await record({...client(before.state), name:'rollback'});
  assert.equal(failed.status, 500);
  assert.ok(failed.headers['x-request-id']);
  assert.doesNotMatch(failed.buf.toString(), /private-storage-detail/);
  db.run('DROP TRIGGER temp.fail_write');
  assert.deepEqual(await read(), before);
  const dump = (await request(port, 'GET', '/api/migration/export', {cookie})).json;
  const prior = client(before.state);
  client(dump.state).name += ' imported';
  client(dump.state).recordRev = 1;
  const imported = await request(port, 'POST', '/api/migration/import', {cookie, headers, body:dump});
  assert.equal(imported.status, 200);
  assert.equal(client(store.load(db)).recordRev, prior.recordRev + 1);
  assert.equal((await record(prior)).status, 409);
});

test('A-14: workspace, directory and saves preserve assignments without disclosing peer settings', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {port, db} = app;
  const headers = {'X-Requested-With': 'ActivProfi'};
  const cookie = await login(port, 'elena', 'demo-pass-1');
  const get = path => request(port, 'GET', path, {cookie, headers});
  const put = body => request(port, 'PUT', '/api/workspace', {cookie, headers, body});
  const anna = users => users.find(x => x.id === 'anna');
  const row = db.get('SELECT data FROM users WHERE id = ?', 'anna');
  const data = {...JSON.parse(row.data), telegram: 'test_anna', sipuniExtension: '123',
    permissionOverrides: {'finance.view': true}, permissionsUntil: '2030-01-01', extraPrivate: 'hidden'};
  db.run('UPDATE users SET data = ? WHERE id = ?', JSON.stringify(data), 'anna');
  const ws = (await get('/api/workspace')).json;
  const users = ws.state.users;
  assert.equal(anna(users).telegram, data.telegram);
  assert.equal((await get('/api/employees')).status, 403);
  assert.deepEqual((await get('/api/users')).json.users, users);
  const full = store.load(db).users;
  assert.deepEqual(users.map(x => x.id), full.map(x => x.id));
  assert.equal((await put(ws)).status, 200);
  for (const key of ['login', 'permissionOverrides', 'permissionsUntil', 'extraPrivate', 'probation', 'accountDisabled']) {
    assert.ok(!(key in anna(users)), key);
  }
  const old = structuredClone(ws);
  old.state.users = full.map(({accountDisabled, ...profile}) => profile);
  const saved = await put(old);
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.state.users, users);
  anna(users).permissionOverrides = {'finance.view': false};
  assert.equal((await put(ws)).status, 403);
  assert.deepEqual(anna(store.load(db).users), anna(full));
});

test('TC-01: reject unsafe project and version fields on all general writes and import', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {port, db} = app;
  const cookie = await login(port, 'admin', 'admin-pass-1');
  const headers = {'X-Requested-With': 'ActivProfi'};
  const original = (await request(port, 'GET', '/api/workspace', {cookie})).json;
  const marker = '" data-probe="tc01';
  const snapshot = () => ({revision: store.revision(db), state: store.load(db)});
  const before = snapshot();
  const reject = async (method, url, body) => {
    const result = await request(port, method, url, {body, cookie, headers});
    assert.equal(result.status, 400, url);
    assert.match(result.json.error, /Некорректное поле/, url);
    assert.deepEqual(snapshot(), before);
  };
  for (const [kind, patch] of [
    ['project', {mockup: {data: 'https://example.invalid/'}}],
    ['project', {board: {assets: [{ratio: 0}]}}],
    ['project', {board: {assets: [{annotations: [{x2: marker}]}]}}],
    ['project', {board: {objects: [{kind: 'pen', points: [[marker, 1]]}]}}],
    ['project', {board: {links: [{end: {x: marker}}]}}],
    ['project', {board: {notes: [{color: marker}]}}],
    ['client', {decks: [{version: marker}]}],
    ['client', {proposals: [{version: [1]}]}],
  ]) {
    const workspace = structuredClone(original);
    const list = kind + 's';
    const data = Object.assign(workspace.state[list][0], patch);
    await reject('POST', '/api/' + list, {...data, name: 'Test', title: 'Test', client: 'Test'});
    await reject('PATCH', '/api/' + list + '/' + encodeURIComponent(data.id), patch);
    await reject('POST', '/api/records', {items: [{kind, id: data.id, rev: data.recordRev || 1, data}]});
    await reject('PUT', '/api/workspace', workspace);
    await reject('POST', '/api/migration/import', workspace);
  }
});

test('TC-01: legacy fields survive unrelated edits, including edits to the same board', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {port, db} = app;
  const cookie = await login(port, 'admin', 'admin-pass-1');
  const headers = {'X-Requested-With': 'ActivProfi'};
  const state = store.load(db);
  const project = state.projects[0];
  const client = state.clients[0];
  project.mockup = {data: 'old-format'};
  project.board.notes[0].x = 'invalid';
  client.decks = [{id: 'legacy', version: 'legacy'}];
  db.transaction(() => store.save(db, state));
  project.board.notes[0].text = 'Changed';
  project.board.objects = [{id: 'line', kind: 'arrow', x: '2.5', y: 1, dx: -25.5, dy: 0, stroke: 2}];
  for (const [url, body] of [
    ['/api/projects/' + project.id, {board: project.board}],
    ['/api/clients/' + client.id, {name: 'TC-01'}],
  ]) {
    const result = await request(port, 'PATCH', url, {body, cookie, headers});
    assert.equal(result.status, 200, result.json.error);
  }
  const saved = store.load(db);
  assert.deepEqual(saved.projects[0].mockup, project.mockup);
  assert.deepEqual(saved.projects[0].board, project.board);
  assert.deepEqual(saved.clients[0].decks, client.decks);
  const dump = (await request(port, 'GET', '/api/migration/export', {cookie})).json;
  const board = dump.state.projects[0].board;
  Object.assign(board.objects[0], {color: '#aB0', fill: '#fff'});
  const restore = () => request(port, 'POST', '/api/migration/import', {cookie, headers, body: dump});
  assert.equal((await restore()).status, 200);
  const restored = store.load(db);
  assert.deepEqual(restored.projects[0].board, board);
  assert.deepEqual(restored.projects[0].mockup, project.mockup);
  assert.deepEqual(restored.clients[0].decks, client.decks);
  const rendered = require('../variant-b/assets/display-fields.js').board(board).objects[0];
  assert.equal(rendered.color, '#aaBB00');
  assert.equal(rendered.fill, '#ffffff');
  dump.state.clients[0].decks[0].version = 'different';
  assert.equal((await restore()).status, 400);
  assert.deepEqual(store.load(db), restored);
});

test('BS-01: reject NUL in identifiers and references before any write', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {port, db} = app;
  const cookie = await login(port, 'admin', 'admin-pass-1');
  const headers = {'X-Requested-With': 'ActivProfi'};
  const load = async () => (await request(port, 'GET', '/api/workspace', {cookie})).json;
  const original = await load();
  const invalid = 'prefix\0suffix';
  const client = original.state.clients[0];
  const record = {kind: 'client', id: client.id, rev: client.recordRev || 1, data: {...client, name: 'Rejected'}};
  const reject = async (method, route, body) => {
    const changes = () => db.get('SELECT total_changes() AS n').n;
    const before = changes();
    const response = await request(port, method, route, {headers, cookie, body});
    assert.equal(response.status, 400, route);
    assert.match(response.json.error, /идентификатор/);
    assert.equal(changes(), before);
  };
  await reject('POST', '/api/records', {items: [record, {...record, id: invalid}]});
  await reject('PATCH', '/api/clients/prefix%00suffix', {name: 'Rejected'});
  await reject('PATCH', '/api/clients/' + encodeURIComponent(client.id), {ownerId: invalid});
  await reject('POST', '/api/sipuni/event', {call_id: invalid});
  for (const patch of [
    {members: [invalid]}, {board: {objects: [{id: invalid}]}},
    {board: {assets: [{fileId: invalid}]}}, {board: {links: [{from: invalid}]}},
    {board: {notes: [{id: [[invalid]]}]}},
  ]) {
    const workspace = structuredClone(original);
    Object.assign(workspace.state.projects[0], patch);
    await reject('PUT', '/api/workspace', workspace);
    await reject('POST', '/api/migration/import', workspace);
  }
  assert.deepEqual(await load(), original);
});

test('BS-01: preserve distinct client IDs, references and ordinary text across API and SQLite', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {port, db} = app;
  const cookie = await login(port, 'admin', 'admin-pass-1');
  const headers = {'X-Requested-With': 'ActivProfi'};
  const {state} = (await request(port, 'GET', '/api/workspace', {cookie})).json;
  const pipe = state.pipelines[0];
  const ids = ['abc', 'abc\ufffddef', 'abc\\u0000def', 'abc\rdef', 'abc\ndef', 'abc\r\ndef', 'Ж"&<>\'[]:#'];
  const items = ids.map((id, i) => ({
    kind: 'client', id, rev: 0,
    data: {id, name: 'BS-01 ' + i, comment: 'free\0text', phone: '+7999555010' + i,
      ownerId: 'admin', pipelineId: pipe.id, stageId: pipe.stages[0].id},
  }));
  const saved = await request(port, 'POST', '/api/records', {cookie, headers, body: {items}});
  assert.equal(saved.status, 200, saved.json.error);
  for (const {id, data} of items) {
    const result = await request(port, 'GET', '/api/clients/' + encodeURIComponent(id), {cookie});
    assert.equal(result.json.client.id, id);
    assert.equal(result.json.client.name, data.name);
    assert.equal(result.json.client.comment, data.comment);
    assert.equal(db.get('SELECT id FROM clients WHERE id = ?', id).id, id);
    assert.equal(db.get('SELECT client_id FROM contact_keys WHERE client_id = ?', id).client_id, id);
  }
});

test('deactivation atomically revokes only the employee sessions and reactivation requires login', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {port, db} = app;
  const admin = await login(port, 'admin', 'admin-pass-1');
  const employee = await login(port, 'elena', 'demo-pass-1');
  const secondSession = await login(port, 'elena', 'demo-pass-1');
  const headers = {'X-Requested-With': 'ActivProfi'};
  const me = cookie => request(port, 'GET', '/api/auth/me', {cookie});
  const employeeId = (await me(employee)).json.user.id;
  const setActive = async active => {
    const workspace = await request(port, 'GET', '/api/workspace', {cookie: admin});
    const {revision, state} = workspace.json;
    state.users.find(user => user.id === employeeId).active = active;
    return request(port, 'PUT', '/api/workspace', {cookie: admin, headers, body: {revision, state}});
  };
  const employeeSessions = () => db.get('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?', employeeId).count;
  const access = (accountDisabled, cookie = admin, revision = store.revision(db)) =>
    request(port, 'POST', '/api/employees/access', {cookie, headers, body: {id: employeeId, accountDisabled, revision}});
  const person = () => store.findUserByLogin(db, 'elena').user;
  assert.equal((await access(true, employee)).status, 403);
  assert.equal((await access('false')).status, 400);
  assert.equal((await access(true, admin, -1)).status, 409);
  for (const active of [false, true, false]) {
    assert.equal((await setActive(active)).status, 200);
    assert.equal((await me(employee)).status, 200);
    assert.equal(employeeSessions(), 2);
  }
  const extra = await login(port, 'elena', 'demo-pass-1');
  assert.equal((await request(port, 'GET', '/api/workspace', {cookie: extra})).status, 200);
  const before = store.revision(db);
  db.exec("CREATE TEMP TRIGGER fail_session_revoke BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
  assert.ok((await access(true)).status >= 400);
  assert.equal(person().accountDisabled, false);
  assert.equal(store.revision(db), before);
  assert.equal((await me(employee)).status, 200);
  assert.equal(employeeSessions(), 3);
  db.exec('DROP TRIGGER fail_session_revoke');

  assert.equal((await access(true)).status, 200);
  assert.equal((await access(true)).status, 200);
  assert.equal(person().active, false);
  assert.equal(store.load(db).permissionAudit.filter(e => e.type === 'account-disabled' && e.id === employeeId).length, 1);
  assert.equal((await setActive(true)).status, 200);
  assert.equal(person().accountDisabled, true);
  assert.equal(employeeSessions(), 0);
  assert.equal((await me(employee)).status, 401);
  assert.equal((await me(secondSession)).status, 401);
  assert.equal((await me(admin)).status, 200);
  const denied = await request(port, 'POST', '/api/auth/login', {headers, body: {login: 'elena', password: 'demo-pass-1'}});
  assert.equal(denied.status, 401);
  assert.equal(denied.headers['set-cookie'], undefined);
  assert.equal(employeeSessions(), 0);

  assert.equal((await access(false)).status, 200);
  assert.equal((await me(employee)).status, 401);
  const fresh = await login(port, 'elena', 'demo-pass-1');
  assert.equal((await me(fresh)).status, 200);

  // Neither SQL activity nor a legacy JSON record without the flag denies login.
  db.run('UPDATE users SET active = 0 WHERE id = ?', employeeId);
  assert.equal((await me(fresh)).status, 200);
  db.run('UPDATE users SET data = ? WHERE id = ?', JSON.stringify({...person(), accountDisabled: true}), employeeId);
  assert.equal((await me(fresh)).status, 401);
  assert.equal(employeeSessions(), 1);
  assert.equal((await access(false)).status, 200);
  assert.equal(employeeSessions(), 0);
  assert.equal((await me(fresh)).status, 401);
});

function runAdminCli(dir, login, password) {
  const {spawnSync} = require('node:child_process');
  const result = spawnSync(process.execPath, [path.join(__dirname, 'create-admin.cjs')], {
    cwd: dir,
    env: {DATABASE_PATH: path.join(dir, 'crm.sqlite'), ADMIN_LOGIN: login, ADMIN_PASSWORD: password},
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  assert.equal((result.stdout + result.stderr).includes(password), false);
  assert.equal(result.status, 0);
}

const criticalWrites = [
  ['/api/integration-keys', () => ({name: 'TC-04'})],
  ['/api/telegram/token', () => ({token: '123456:synthetic_token_for_test_only'})],
  ['/api/migration/import', workspace => workspace],
  ['/api/records', ({state}) => {
    const client = state.clients[0];
    return {items: [{kind: 'client', id: client.id, rev: client.recordRev || 1, data: client}]};
  }],
  ['/api/workspace', workspace => workspace],
];

for (const [route, payload] of criticalWrites) {
  test('TC-04: authorization at transaction boundary for ' + route, async t => {
    const {app, dir} = await listen();
    const {port, db} = app;
    const other = openDatabase(path.join(dir, 'crm.sqlite'));
    t.after(async () => {
      other.close();
      await app.close();
      fs.rmSync(dir, {recursive: true, force: true});
    });
    const headers = {'X-Requested-With': 'ActivProfi'};
    const method = route === '/api/workspace' ? 'PUT' : 'POST';
    const transaction = db.transaction.bind(db);
    const deliver = t.mock.method(require('./notify.cjs'), 'deliver');
    const changes = () => db.get('SELECT total_changes() AS n').n;
    let cookie = await login(port, 'admin', 'admin-pass-1');
    const write = async (before, after) => {
      const workspace = (await request(port, 'GET', '/api/workspace', {cookie})).json;
      workspace.state.clients[0].name = 'TC-04 updated';
      const count = changes();
      // Interleave a second writer just before BEGIN or just after COMMIT.
      const boundary = t.mock.method(db, 'transaction', fn => {
        before?.();
        const result = transaction(fn);
        after?.();
        return result;
      }, {times: 1});
      const response = await request(port, method, route, {headers, cookie, body: payload(workspace)});
      assert.equal(boundary.mock.callCount(), 1);
      if (response.status >= 400) assert.equal(changes(), count);
      return response;
    };
    const row = other.get('SELECT data FROM users WHERE login = ?', 'admin');
    const setFlags = patch => {
      const user = {...JSON.parse(row.data), ...patch};
      other.run('UPDATE users SET role = ?, data = ? WHERE id = ?', user.role, JSON.stringify(user), user.id);
    };
    for (const [patch, status] of [[{accountDisabled: true}, 401], [{mustChangePassword: true}, 403], [{role: 'developer'}, 403]]) {
      const response = await write(() => setFlags(patch));
      assert.equal(response.status, status);
      setFlags({});
    }
    const denied = await write(() => runAdminCli(dir, 'admin', 'cli-reset-pass-1'));
    assert.equal(denied.status, 401);
    assert.equal(deliver.mock.callCount(), 0);

    cookie = await login(port, 'admin', 'cli-reset-pass-1');
    const accepted = await write(null, () => runAdminCli(dir, 'admin', 'cli-reset-pass-2'));
    assert.equal(accepted.status, route === '/api/integration-keys' ? 201 : 200, accepted.json?.error);
    assert.equal((await request(port, 'GET', '/api/auth/me', {cookie})).status, 401);
    if (route === '/api/integration-keys') {
      assert.equal(other.get('SELECT COUNT(*) AS n FROM integration_api_keys').n, 1);
    } else if (route === '/api/telegram/token') {
      assert.ok(other.get("SELECT value FROM app_settings WHERE key = 'telegram_bot_token'").value);
    } else {
      assert.ok(store.load(other).clients.some(client => client.name === 'TC-04 updated'));
    }
  });
}

test('TC-04: records and workspace use current client ownership and retain revision conflicts', async t => {
  const {app, dir} = await listen();
  const {port, db} = app;
  const other = openDatabase(path.join(dir, 'crm.sqlite'));
  t.after(async () => {
    other.close();
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const cookie = await login(port, 'elena', 'demo-pass-1');
  const headers = {'X-Requested-With': 'ActivProfi'};
  const workspace = (await request(port, 'GET', '/api/workspace', {cookie})).json;
  const client = workspace.state.clients.find(item => item.ownerId === workspace.user.id);
  assert.ok(client);
  const original = other.get('SELECT data FROM clients WHERE id = ?', client.id).data;
  client.name = 'TC-04 stale edit';
  const record = {kind: 'client', id: client.id, rev: client.recordRev || 1, data: client};
  const save = (method, route, body) => request(port, method, route, {headers, cookie, body});
  assert.equal((await save('POST', '/api/records', {items: [{...record, rev: record.rev + 1}]})).status, 409);
  assert.equal((await save('PUT', '/api/workspace', {...workspace, revision: workspace.revision + 1})).status, 409);
  const transaction = db.transaction.bind(db);
  for (const [method, route, body] of [['POST', '/api/records', {items: [record]}], ['PUT', '/api/workspace', workspace]]) {
    // Keep revisions fixed so the denial must come from the object permission check.
    const transferred = JSON.stringify({...JSON.parse(original), ownerId: 'admin', project: ''});
    t.mock.method(db, 'transaction', fn => {
      other.run("UPDATE clients SET owner_id = 'admin', data = ? WHERE id = ?", transferred, client.id);
      return transaction(fn);
    }, {times: 1});
    assert.equal((await save(method, route, body)).status, 403);
    assert.equal(other.get('SELECT data FROM clients WHERE id = ?', client.id).data, transferred);
    other.run('UPDATE clients SET owner_id = ?, data = ? WHERE id = ?', client.ownerId, original, client.id);
  }
});

test('TC-03: CLI reset between password comparison and session creation rejects stale login', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {db, port} = app;
  const admin = await login(port, 'admin', 'admin-pass-1');
  const crypto = require('node:crypto');
  const compare = crypto.timingSafeEqual;
  // Finish the real comparison, then commit the reset in another process before HTTP resumes.
  const comparison = t.mock.method(crypto, 'timingSafeEqual', (actual, expected) => {
    const matches = compare(actual, expected);
    assert.ok(matches);
    runAdminCli(dir, 'elena', 'recovered-pass-3');
    return matches;
  }, {times: 1});
  const response = await request(port, 'POST', '/api/auth/login', {
    headers: {'X-Requested-With': 'ActivProfi'}, body: {login: 'elena', password: 'demo-pass-1'},
  });
  assert.equal(comparison.mock.callCount(), 1);
  assert.equal(response.status, 401);
  assert.equal(response.headers['set-cookie'], undefined);
  const target = store.findUserByLogin(db, 'elena');
  assert.equal(target.user.role, 'admin');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', target.id).n, 0);
  assert.equal((await request(port, 'GET', '/api/auth/me', {cookie: admin})).status, 200);
  await login(port, 'elena', 'recovered-pass-3');
});

test('TC-03: CLI reset after login commit revokes the token before HTTP responds', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {db, port} = app;
  const transaction = db.transaction.bind(db);
  const commit = t.mock.method(db, 'transaction', fn => {
    const result = transaction(fn);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM sessions').n, 1);
    runAdminCli(dir, 'admin', 'recovered-pass-4');
    return result;
  }, {times: 1});
  const cookie = await login(port, 'admin', 'admin-pass-1');
  assert.equal(commit.mock.callCount(), 1);
  assert.equal((await request(port, 'GET', '/api/auth/me', {cookie})).status, 401);
  await login(port, 'admin', 'recovered-pass-4');
});

test('TC-03: first administrator and recovery by admin ID through CLI', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-cli-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  runAdminCli(dir, 'first-admin', 'initial-pass-1');
  const app = await start({
    host: '127.0.0.1', port: 0, databasePath: path.join(dir, 'crm.sqlite'), sessionDays: 2,
    telegramPoll: false, imapPoll: false, sipuniSync: false,
  });
  try {
    const cookie = await login(app.port, 'first-admin', 'initial-pass-1');
    const workspace = cookie => request(app.port, 'GET', '/api/workspace', {cookie});
    assert.equal((await workspace(cookie)).status, 200);
    runAdminCli(dir, 'recovered-admin', 'recovered-pass-1');
    assert.equal((await workspace(cookie)).status, 401);
    const fresh = await login(app.port, 'recovered-admin', 'recovered-pass-1');
    assert.equal((await workspace(fresh)).status, 200);
    assert.equal(store.userCount(app.db), 1);
  } finally {
    await app.close();
  }
});

test('TC-03: CLI revokes only the promoted user sessions and preserves access flags', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {port, db} = app;
  const headers = {'X-Requested-With': 'ActivProfi'};
  const admin = await login(port, 'admin', 'admin-pass-1');
  const me = cookie => request(port, 'GET', '/api/auth/me', {cookie});
  const post = (url, body) => request(port, 'POST', url, {cookie: admin, headers, body});
  const created = await post('/api/users', {login: 'cli-user', name: 'CLI', password: 'initial-pass-2', role: 'sales'});
  assert.equal(created.status, 201);
  const first = await login(port, 'cli-user', 'initial-pass-2');
  const second = await login(port, 'cli-user', 'initial-pass-2');
  runAdminCli(dir, 'cli-user', 'recovered-pass-2');
  assert.equal((await me(first)).status, 401);
  assert.equal((await me(second)).status, 401);
  assert.equal((await me(admin)).status, 200);
  const signIn = password => request(port, 'POST', '/api/auth/login', {headers, body: {login: 'cli-user', password}});
  assert.equal((await signIn('initial-pass-2')).status, 401);
  const fresh = await login(port, 'cli-user', 'recovered-pass-2');
  const {user} = (await me(fresh)).json;
  assert.equal(user.role, 'admin');
  assert.equal(user.mustChangePassword, true);
  assert.equal((await request(port, 'GET', '/api/workspace', {cookie: fresh})).status, 403);
  assert.equal((await post('/api/employees/access', {id: user.id, accountDisabled: true, revision: store.revision(db)})).status, 200);
  runAdminCli(dir, 'cli-user', 'blocked-pass-2');
  assert.equal((await signIn('blocked-pass-2')).status, 401);
  assert.equal(store.findUserByLogin(db, 'cli-user').user.accountDisabled, true);
});

test('TC-03: failed revocation rolls back credentials, role and revision', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {db, port} = app;
  const cookie = await login(port, 'elena', 'demo-pass-1');
  const before = store.findUserByLogin(db, 'elena');
  const revision = store.revision(db);
  db.exec("CREATE TEMP TRIGGER fail_cli_revoke BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
  assert.throws(() => createAdmin(db, {adminLogin: 'elena', adminPassword: 'rollback-pass-1'}), /test rollback/);
  const after = store.findUserByLogin(db, 'elena');
  assert.ok(after.password_hash === before.password_hash);
  assert.equal(after.user.role, before.user.role);
  assert.equal(store.revision(db), revision);
  assert.equal((await request(port, 'GET', '/api/auth/me', {cookie})).status, 200);
});

test('temporary password limits the session until a verified password change', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {port} = app;
  const admin = await login(port, 'admin', 'admin-pass-1');
  const headers = {'X-Requested-With': 'ActivProfi'};
  const old = (await request(port, 'GET', '/api/workspace', {cookie: admin})).json;
  const id = old.state.users.find(user => user.login === 'elena').id;
  const employee = state => state.users.find(user => user.id === id);
  const save = body => request(port, 'PUT', '/api/workspace', {cookie: admin, headers, body});
  const load = async () => (await request(port, 'GET', '/api/workspace', {cookie: admin})).json;
  const reset = await load();
  Object.assign(employee(reset.state), {password: 'temporary-test-pass', mustChangePassword: false});
  assert.equal((await save(reset)).status, 200);
  const edit = await load();
  Object.assign(employee(edit.state), {name: 'A05 сотрудник', mustChangePassword: false});
  assert.equal((await save(edit)).status, 200);
  const restore = () => request(port, 'POST', '/api/migration/import', {cookie: admin, headers, body: old});
  delete employee(old.state).mustChangePassword;
  assert.equal((await restore()).status, 200);
  employee(old.state).mustChangePassword = false;
  assert.equal((await restore()).status, 200);

  const cookie = await login(port, 'elena', 'temporary-test-pass');
  const second = await login(port, 'elena', 'temporary-test-pass');
  const logout = await login(port, 'elena', 'temporary-test-pass');
  const me = token => request(port, 'GET', '/api/auth/me', {cookie: token});
  assert.equal((await me(cookie)).json.user.mustChangePassword, true);
  assert.equal((await request(port, 'POST', '/api/auth/logout', {cookie: logout, headers})).status, 200);
  assert.equal((await me(logout)).status, 401);
  for (const [method, route, body] of [
    ['GET', '/api/workspace'],
    ['POST', '/api/records', {}],
    ['POST', '/api/integration-keys', {}],
  ]) {
    assert.equal((await request(port, method, route, {cookie, headers, body})).status, 403, route);
  }
  const change = currentPassword => request(port, 'POST', '/api/auth/password', {
    cookie, headers, body: {currentPassword, password: 'permanent-test-pass'},
  });
  assert.equal((await change('wrong-password')).status, 400);
  assert.equal((await me(second)).json.user.mustChangePassword, true);
  assert.equal((await change('temporary-test-pass')).status, 200);
  assert.equal((await me(second)).status, 401);
  assert.equal((await request(port, 'GET', '/api/workspace', {cookie})).status, 200);
  employee(old.state).mustChangePassword = true;
  assert.equal((await restore()).status, 200);
  assert.equal((await me(cookie)).json.user.mustChangePassword, false);
  assert.equal((await request(port, 'POST', '/api/auth/login', {
    headers, body: {login: 'elena', password: 'temporary-test-pass'},
  })).status, 401);
});

test('account block survives edits, password reset, old imports and restart', async t => {
  const {app, dir} = await listen();
  let running = app;
  t.after(async () => {
    await running.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {port} = app;
  const cookie = await login(port, 'admin', 'admin-pass-1');
  const headers = {'X-Requested-With': 'ActivProfi'};
  const workspace = async () => (await request(port, 'GET', '/api/workspace', {cookie})).json;
  const post = (url, body) => request(port, 'POST', url, {cookie, headers, body});
  const original = await workspace();
  const target = state => state.users.find(item => item.login === 'elena');
  const {id} = target(original.state);
  const access = '/api/employees/access';
  assert.equal((await post(access, {id, accountDisabled: true, revision: original.revision})).status, 200);
  assert.equal((await post(access, {id, accountDisabled: false, revision: original.revision})).status, 409);
  const {state, revision} = await workspace();
  assert.equal(target(state).accountDisabled, true);
  Object.assign(target(state), {accountDisabled: false, name: 'Test A01', password: 'changed-test-pass'});
  assert.equal((await request(port, 'PUT', '/api/workspace', {cookie, headers, body: {state, revision}})).status, 200);
  const saved = target((await workspace()).state);
  assert.equal(saved.name, 'Test A01');
  assert.equal(saved.accountDisabled, true);
  assert.equal(saved.mustChangePassword, true);
  delete target(original.state).accountDisabled;
  const migration = '/api/migration/import';
  assert.equal((await post(migration, original)).status, 200);
  assert.equal(target((await workspace()).state).accountDisabled, true);
  target(original.state).accountDisabled = false;
  assert.equal((await post(migration, original)).status, 200);
  assert.equal(target((await workspace()).state).accountDisabled, true);
  original.state.users.push({...target(original.state), id: 'replacement'});
  assert.equal((await post(migration, original)).status, 409);
  original.state.users.pop();
  const stale = structuredClone(original);
  stale.state.users.find(item => item.login === 'admin').login = 'elena';
  const restored = await post(migration, stale);
  assert.equal(restored.status, 200);
  assert.equal(restored.json.user.login, 'admin');
  assert.equal(target(restored.json.state).accountDisabled, true);
  assert.deepEqual(restored.json.temporaryPasswords, []);
  target(original.state).id = 'replacement';
  const conflict = await post(migration, original);
  assert.equal(conflict.status, 409, conflict.json.error);
  const databasePath = path.join(dir, 'crm.sqlite');
  await app.close();
  running = await start({host: '127.0.0.1', port: 0, databasePath, seedDemo: false, sessionDays: 2});
  assert.equal((await request(running.port, 'POST', '/api/auth/login', {
    headers, body: {login: 'elena', password: 'changed-test-pass'},
  })).status, 401);
  assert.equal(store.findUserByLogin(running.db, 'elena').user.accountDisabled, true);
});

test('the last active administrator cannot be disabled through workspace or migration', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {port} = app;
  const admin = await login(port, 'admin', 'admin-pass-1');
  const headers = {'X-Requested-With': 'ActivProfi'};
  const me = cookie => request(port, 'GET', '/api/auth/me', {cookie});
  const disableAdmin = async (method, endpoint) => {
    const workspace = await request(port, 'GET', '/api/workspace', {cookie: admin});
    const {state, revision} = workspace.json;
    state.users.find(user => user.login === 'admin').active = false;
    return request(port, method, endpoint, {cookie: admin, headers, body: {state, revision}});
  };
  const block = id => request(port, 'POST', '/api/employees/access', {
    cookie: admin, headers, body: {id, accountDisabled: true, revision: store.revision(app.db)},
  });
  assert.equal((await disableAdmin('PUT', '/api/workspace')).status, 200);
  assert.equal((await disableAdmin('POST', '/api/migration/import')).status, 200);
  assert.equal((await block('admin')).status, 403);
  assert.equal((await me(admin)).status, 200);

  const created = await request(port, 'POST', '/api/users', {
    cookie: admin, headers, body: {name: 'Резервный администратор', login: 'backup-admin', password: 'demo-backup-pass', role: 'admin'},
  });
  assert.equal(created.status, 201);
  const backup = await login(port, 'backup-admin', 'demo-backup-pass');
  assert.equal((await request(port, 'GET', '/api/workspace', {cookie: backup})).status, 403);
  assert.equal((await request(port, 'POST', '/api/auth/password', {
    cookie: backup, headers, body: {currentPassword: 'demo-backup-pass', password: 'changed-backup-pass'},
  })).status, 200);
  assert.equal((await block('admin')).status, 200);
  assert.equal((await me(admin)).status, 401);
  assert.equal((await me(backup)).status, 200);
  const {state, revision} = (await request(port, 'GET', '/api/workspace', {cookie: backup})).json;
  state.users.find(item => item.login === 'backup-admin').role = 'sales';
  state.users.find(item => item.id === 'admin').accountDisabled = false;
  for (const [method, url] of [['PUT', '/api/workspace'], ['POST', '/api/migration/import']]) {
    assert.equal((await request(port, method, url, {cookie: backup, headers, body: {state, revision}})).status, 403);
  }
});

test('login, workspace scope and logout', async () => {
  const {app, dir} = await listen();
  try {
    const anon = await request(app.port, 'GET', '/api/workspace');
    assert.equal(anon.status, 401);
    const bad = await request(app.port, 'POST', '/api/auth/login', {body: {login: 'admin', password: 'wrong-pass'}, headers: {'X-Requested-With': 'ActivProfi'}});
    assert.equal(bad.status, 401);
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const mine = await request(app.port, 'GET', '/api/auth/me', {cookie: admin});
    assert.equal(mine.json.user.login, 'admin');
    assert.equal(mine.json.user.password, undefined);
    const ws = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    assert.equal(ws.status, 200);
    assert.equal(ws.json.state.clients.length, 5);
    assert.ok(ws.json.state.projects[0].budget > 0);
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    const sales = await request(app.port, 'GET', '/api/clients', {cookie: elena});
    assert.equal(sales.status, 200);
    assert.ok(sales.json.clients.length > 0);
    assert.ok(sales.json.clients.every(client => client.ownerId === 'sales'));
    const hidden = ws.json.state.clients.find(client => client.ownerId === 'sales2');
    const denied = await request(app.port, 'GET', '/api/clients/' + hidden.id, {cookie: elena});
    assert.equal(denied.status, 404);
    const anna = await login(app.port, 'anna', 'demo-pass-1');
    const devClients = await request(app.port, 'GET', '/api/clients', {cookie: anna});
    assert.equal(devClients.json.clients.length, 0);
    const devProjects = await request(app.port, 'GET', '/api/projects', {cookie: anna});
    assert.ok(devProjects.json.projects.every(project => project.budget === undefined));
    const out = await request(app.port, 'POST', '/api/auth/logout', {cookie: elena, headers: {'X-Requested-With': 'ActivProfi'}});
    assert.equal(out.status, 200);
    const again = await request(app.port, 'GET', '/api/auth/me', {cookie: elena});
    assert.equal(again.status, 401);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('manager cannot edit foreign data; own client and task rights hold', async () => {
  const {app, dir} = await listen();
  try {
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const full = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    const foreign = full.json.state.clients.find(client => client.ownerId === 'sales2');
    const tamper = await request(app.port, 'PUT', '/api/workspace', {
      cookie: elena,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {revision: full.json.revision, state: {...(await request(app.port, 'GET', '/api/workspace', {cookie: elena})).json.state, clients: [...(await request(app.port, 'GET', '/api/clients', {cookie: elena})).json.clients, {...foreign, notes: ['чужая правка']}] }},
    });
    assert.equal(tamper.status, 403);

    const own = await request(app.port, 'GET', '/api/workspace', {cookie: elena});
    const client = own.json.state.clients[0];
    const patched = await request(app.port, 'PATCH', '/api/clients/' + client.id, {
      cookie: elena,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {notes: ['Созвон согласован', ...client.notes]},
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.json));
    const seen = await request(app.port, 'GET', '/api/clients/' + client.id, {cookie: admin});
    assert.equal(seen.json.client.notes[0], 'Созвон согласован');

    const dup = await request(app.port, 'POST', '/api/clients', {
      cookie: elena,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {name: 'Дубль', phone: client.phone, email: 'other@example.test', source: 'Тест', pipelineId: client.pipelineId, stageId: client.stageId},
    });
    assert.equal(dup.status, 409);

    const created = await request(app.port, 'POST', '/api/clients', {
      cookie: elena,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {name: 'Новый контакт Елены', phone: '+7 999 111-22-33', email: 'elena-new@example.test', source: 'Вручную', ownerId: 'sales2', pipelineId: client.pipelineId, stageId: client.stageId},
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const createdClient = created.json.state.clients.find(item => item.name === 'Новый контакт Елены');
    assert.equal(createdClient.ownerId, 'sales');

    const tasks = await request(app.port, 'GET', '/api/tasks', {cookie: elena});
    const task = tasks.json.tasks.find(item => item.assigneeId === 'sales');
    const assign = await request(app.port, 'PATCH', '/api/tasks/' + task.id, {
      cookie: elena,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {assigneeId: 'anna'},
    });
    assert.equal(assign.status, 403);
    const anna = await login(app.port, 'anna', 'demo-pass-1');
    const annaTasks = await request(app.port, 'GET', '/api/tasks', {cookie: anna});
    const ownTask = annaTasks.json.tasks.find(item => item.status !== 'Готово');
    const status = await request(app.port, 'PATCH', '/api/tasks/' + ownTask.id, {
      cookie: anna,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {status: 'В работе', remaining: 4},
    });
    assert.equal(status.status, 200, JSON.stringify(status.json));
    const title = await request(app.port, 'PATCH', '/api/tasks/' + ownTask.id, {
      cookie: anna,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {title: 'Нельзя менять название'},
    });
    assert.equal(title.status, 403);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('import deduplicates on the server and integration key accepts Istok leads', async () => {
  const {app, dir} = await listen();
  try {
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    const denied = await request(app.port, 'POST', '/api/lead-batches/import', {
      cookie: elena,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {headers: ['Имя', 'Телефон'], rows: [['А', '+79990001122']], map: ['name', 'phone'], opts: {name: 'База', pipelineId: 'outbound', destination: 'base', kind: 'cold'}},
    });
    assert.equal(denied.status, 403);

    const irina = await login(app.port, 'irina', 'demo-pass-1');
    const headers = ['Имя', 'Телефон', 'Email', 'Комментарий'];
    const rows = [
      ['Сергей Тестов', '+7 999 222-33-44', 'sergey@example.test', 'Перезвонить завтра'],
      ['Повтор', '8 999 222-33-44', 'other@example.test', ''],
      ['Мария Тестова', '', 'maria.lead@example.test', 'Ждут КП'],
    ];
    const opts = {name: 'Проверка импорта', pipelineId: 'outbound', destination: 'base', kind: 'cold', source: 'Тест', file: 'test.csv', fileDate: '2026-11-01'};
    const imported = await request(app.port, 'POST', '/api/lead-batches/import', {
      cookie: irina,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {headers, rows, map: ['name', 'phone', 'email', 'notes'], opts},
    });
    assert.equal(imported.status, 201, JSON.stringify(imported.json));
    assert.equal(imported.json.batch.skipped, 1);
    const again = await request(app.port, 'POST', '/api/lead-batches/import', {
      cookie: irina,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {headers, rows: [['Сергей ещё раз', '+79992223344', 'third@example.test', '']], map: ['name', 'phone', 'email', 'notes'], opts: {...opts, name: 'Повторная база'}},
    });
    assert.equal(again.status, 400);

    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const forbiddenKey = await request(app.port, 'POST', '/api/integration-keys', {cookie: elena, headers: {'X-Requested-With': 'ActivProfi'}, body: {name: 'Исток'}});
    assert.equal(forbiddenKey.status, 403);
    const key = await request(app.port, 'POST', '/api/integration-keys', {cookie: admin, headers: {'X-Requested-With': 'ActivProfi'}, body: {name: 'Исток тест'}});
    assert.equal(key.status, 201);
    assert.ok(key.json.key.startsWith('apk_'));
    const noKey = await request(app.port, 'POST', '/api/integrations/leads', {body: [{name: 'Без ключа', phone: '+79990000000'}]});
    assert.equal(noKey.status, 401);
    const leads = [
      {name: 'Иван Истоков', vk: 'https://vk.com/ivan_istok', telegram: '@ivan_istok', phone: '+7 999 555-66-77', email: 'ivan@example.test', comment: 'Интересовался CRM', postUrl: 'https://vk.com/wall-1_2', source: 'Исток', date: '2026-11-02'},
      {name: 'Тот же Иван', vk: 'https://vk.com/ivan_istok', comment: 'повтор'},
    ];
    const ingested = await request(app.port, 'POST', '/api/integrations/leads', {body: {leads, batchName: 'Исток тест'}, headers: {Authorization: 'Bearer ' + key.json.key}});
    assert.equal(ingested.status, 200, JSON.stringify(ingested.json));
    assert.equal(ingested.json.created, 1);
    assert.equal(ingested.json.duplicates, 1);
    const second = await request(app.port, 'POST', '/api/integrations/leads', {body: leads, headers: {'X-API-Key': key.json.key}});
    assert.equal(second.status, 200);
    assert.equal(second.json.created, 0);
    assert.ok(second.json.duplicates >= 1);
    const listed = await request(app.port, 'GET', '/api/clients', {cookie: admin});
    const ivan = listed.json.clients.find(client => client.email === 'ivan@example.test');
    assert.ok(ivan);
    assert.ok(ivan.socials.includes('vk.com/ivan_istok'));
    assert.ok(ivan.socials.includes('t.me/ivan_istok'));
    assert.equal(ivan.ownerId, '');
    const revoke = await request(app.port, 'DELETE', '/api/integration-keys/' + key.json.id, {cookie: admin, headers: {'X-Requested-With': 'ActivProfi'}});
    assert.equal(revoke.status, 200);
    const after = await request(app.port, 'POST', '/api/integrations/leads', {body: leads, headers: {'X-API-Key': key.json.key}});
    assert.equal(after.status, 401);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('source comments are stored on the contact and a fully transferred file is archived with a timestamp', async () => {
  const {app, dir} = await listen();
  try {
    const irina = await login(app.port, 'irina', 'demo-pass-1');
    const headers = ['Имя', 'Телефон', 'Комментарий менеджера', 'Примечания', 'Город'];
    const rows = [['Анна Пример', '+7 999 111-22-33', 'Ждёт коммерческое предложение', 'Уточнить бюджет', 'Москва']];
    const imported = await request(app.port, 'POST', '/api/lead-batches/import', {
      cookie: irina,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {headers, rows, map: ['name', 'phone', '', '', ''], opts: {name: 'База с комментарием', pipelineId: 'outbound', destination: 'base', kind: 'cold', file: 'comments.csv', fileDate: '2026-11-17'}},
    });
    assert.equal(imported.status, 201, JSON.stringify(imported.json));
    const batchId = imported.json.batch.id;
    const listed = await request(app.port, 'GET', '/api/clients', {cookie: irina});
    const client = listed.json.clients.find(item => item.phone?.includes('111-22-33') || item.name === 'Анна Пример');
    assert.ok(client);
    assert.equal(client.sourceComment, 'Ждёт коммерческое предложение\nУточнить бюджет');
    assert.equal(String(client.sourceComment).includes('Москва'), false);
    const promoted = await request(app.port, 'POST', '/api/lead-batches/' + encodeURIComponent(batchId) + '/promote', {
      cookie: irina,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {pipelineId: 'outbound', stageId: 'out-2'},
    });
    assert.equal(promoted.status, 200, JSON.stringify(promoted.json));
    assert.equal(promoted.json.loaded, 1);
    const stored = promoted.json.state.clients.find(item => item.id === client.id);
    assert.equal(stored.sourceComment, 'Ждёт коммерческое предложение\nУточнить бюджет');
    assert.equal(stored.inLeadBase, false);
    assert.equal(stored.stageId, 'out-2');
    const batch = promoted.json.state.leadBatches.find(item => item.id === batchId);
    assert.equal(batch.archived, true);
    assert.match(batch.lastFunnelAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+10:00$/);
    const again = await request(app.port, 'GET', '/api/workspace', {cookie: irina});
    const savedBatch = again.json.state.leadBatches.find(item => item.id === batchId);
    assert.equal(savedBatch.archived, true);
    assert.equal(savedBatch.lastFunnelAt, batch.lastFunnelAt);
    const restored = await request(app.port, 'POST', '/api/lead-batches/' + encodeURIComponent(batchId) + '/restore', {
      cookie: irina,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {},
    });
    assert.equal(restored.status, 200, JSON.stringify(restored.json));
    assert.equal(restored.json.batch.archived, false);
    assert.equal(restored.json.batch.lastFunnelAt, batch.lastFunnelAt);
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    const denied = await request(app.port, 'POST', '/api/lead-batches/' + encodeURIComponent(batchId) + '/archive', {
      cookie: elena,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {},
    });
    assert.equal(denied.status, 403);
    const archived = await request(app.port, 'POST', '/api/lead-batches/' + encodeURIComponent(batchId) + '/archive', {
      cookie: irina,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {},
    });
    assert.equal(archived.status, 200, JSON.stringify(archived.json));
    assert.equal(archived.json.batch.archived, true);
    const partial = await request(app.port, 'POST', '/api/lead-batches/import', {
      cookie: irina,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {
        headers: ['Имя', 'Телефон', 'Комментарий'],
        rows: [['Борис Часть', '+7 999 444-55-66', 'Перезвонить'], ['Вера Часть', '+7 999 444-55-67', 'Ждут КП']],
        map: ['name', 'phone', 'notes'],
        opts: {name: 'Частичная база', pipelineId: 'outbound', destination: 'base', kind: 'cold', file: 'partial.csv', fileDate: '2026-11-17'},
      },
    });
    assert.equal(partial.status, 201, JSON.stringify(partial.json));
    const partialId = partial.json.batch.id;
    const boris = partial.json.state.clients.find(item => item.name === 'Борис Часть');
    boris.ownerId = 'sales';
    const moved = await request(app.port, 'PUT', '/api/workspace', {
      cookie: irina,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {revision: partial.json.state.revision, state: partial.json.state},
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.json?.error || moved.status));
    const elenaLoad = await request(app.port, 'POST', '/api/lead-batches/' + encodeURIComponent(partialId) + '/promote', {
      cookie: elena,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {pipelineId: 'outbound', stageId: 'out-2'},
    });
    assert.equal(elenaLoad.status, 200, JSON.stringify(elenaLoad.json));
    assert.equal(elenaLoad.json.loaded, 1);
    const openBatch = elenaLoad.json.state.leadBatches.find(item => item.id === partialId);
    assert.equal(openBatch.archived, undefined);
    assert.equal(openBatch.funnelSent, 1);
    assert.equal(openBatch.funnelTotal, 2);
    assert.match(openBatch.lastFunnelAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+10:00$/);
    assert.equal(elenaLoad.json.state.clients.find(item => item.id === boris.id).sourceComment, 'Перезвонить');
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('A-06: board upload, import retry and project isolation', async t => {
  const {app, dir} = await listen();
  const {db, port} = app;
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const anna = await login(port, 'anna', 'demo-pass-1');
  const oleg = await login(port, 'oleg', 'demo-pass-1');
  const admin = await login(port, 'admin', 'admin-pass-1');
  const put = (id, cookie, project, name) => request(port, 'PUT', '/api/files/' + id, {
    cookie, raw: Buffer.from(name),
    headers: {'X-Requested-With': 'ActivProfi', 'X-Project-Id': project,
      'X-File-Name': encodeURIComponent(name), 'Content-Type': 'text/plain'},
  });
  const id = 'board-file-1';
  await t.test('create, repeat and download', async () => {
    for (const name of ['old.txt', 'заметка.txt']) {
      const saved = await put(id, anna, '1', name);
      assert.equal(saved.status, 201);
      assert.deepEqual(saved.json, {id, name});
      const read = await request(port, 'GET', '/api/files/' + id, {cookie: anna});
      assert.equal(read.status, 200);
      assert.equal(read.buf.toString(), name);
    }
    assert.equal((await request(port, 'GET', '/api/files/' + id, {cookie: oleg})).status, 403);
  });
  await t.test('reject reassignment even for admin', async () => {
    const before = store.getFile(db, id);
    for (const cookie of [oleg, admin]) {
      assert.equal((await put(id, cookie, '3', 'other.txt')).status, 403);
      assert.deepEqual(store.getFile(db, id), before);
    }
  });
  await t.test('concurrent creates preserve the winning file', async () => {
    const key = 'board-race';
    const results = await Promise.all([put(key, anna, '1', 'one'), put(key, oleg, '3', 'three')]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 403]);
    const row = store.getFile(db, key);
    const first = results[0].status === 201;
    assert.equal(row.project_id, first ? '1' : '3');
    assert.equal(row.name, first ? 'one' : 'three');
    assert.equal(Buffer.from(row.bytes).toString(), row.name);
  });
  await t.test('removed project membership at write boundary', async t => {
    const before = store.getFile(db, id);
    const transaction = db.transaction.bind(db);
    t.mock.method(db, 'transaction', fn => {
      const state = store.load(db);
      const project = state.projects.find(p => p.id === '1');
      project.members = project.members.filter(member => member !== 'anna');
      transaction(() => store.save(db, state));
      return transaction(fn);
    });
    assert.equal((await put(id, anna, '1', 'late.txt')).status, 403);
    assert.deepEqual(store.getFile(db, id), before);
  });
  await t.test('revoked session at write boundary', async () => {
    const before = store.getFile(db, id);
    const transaction = db.transaction.bind(db);
    t.mock.method(db, 'transaction', fn => {
      db.run('DELETE FROM sessions');
      return transaction(fn);
    });
    assert.equal((await put(id, admin, '1', 'late.txt')).status, 401);
    assert.deepEqual(store.getFile(db, id), before);
  });
});

test('project file is stored on the server and hidden from other projects', async () => {
  const {app, dir} = await listen();
  try {
    const anna = await login(app.port, 'anna', 'demo-pass-1');
    const id = 'file-anna-1';
    const uploaded = await request(app.port, 'PUT', '/api/files/' + id, {
      cookie: anna,
      raw: Buffer.from('demo-file'),
      headers: {'X-Requested-With': 'ActivProfi', 'Content-Type': 'text/plain', 'X-File-Name': encodeURIComponent('заметка.txt'), 'X-Project-Id': '1'},
    });
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.json));
    const read = await request(app.port, 'GET', '/api/files/' + id, {cookie: anna});
    assert.equal(read.status, 200);
    assert.equal(read.buf.toString(), 'demo-file');
    const oleg = await login(app.port, 'oleg', 'demo-pass-1');
    const foreignProject = await request(app.port, 'PUT', '/api/files/file-oleg-1', {
      cookie: oleg,
      raw: Buffer.from('nope'),
      headers: {'X-Requested-With': 'ActivProfi', 'Content-Type': 'text/plain', 'X-File-Name': 'x.txt', 'X-Project-Id': '1'},
    });
    assert.equal(foreignProject.status, 403);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('admin export and import keeps passwords and synthetic scope', async () => {
  const {app, dir} = await listen();
  try {
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    const denied = await request(app.port, 'GET', '/api/migration/export', {cookie: elena});
    assert.equal(denied.status, 403);
    const exported = await request(app.port, 'GET', '/api/migration/export', {cookie: admin});
    assert.equal(exported.status, 200);
    assert.equal(exported.json.state.users.some(user => user.password || user.password_hash), false);
    exported.json.state.clients.push({id: 'import-1', name: 'Импортированный', phone: '+7 999 777-66-55', email: 'import@example.test', source: 'JSON', ownerId: 'sales', pipelineId: 'inbound', stageId: 'stage-0', notes: [], inLeadBase: false, stageHistory: []});
    const imported = await request(app.port, 'POST', '/api/migration/import', {cookie: admin, headers: {'X-Requested-With': 'ActivProfi'}, body: exported.json});
    assert.equal(imported.status, 200, JSON.stringify(imported.json?.error || imported.json?.temporaryPasswords));
    const again = await login(app.port, 'admin', 'admin-pass-1');
    const clients = await request(app.port, 'GET', '/api/clients', {cookie: again});
    assert.ok(clients.json.clients.some(client => client.id === 'import-1'));
    const tables = app.db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map(row => row.name);
    assert.ok(tables.includes('integration_api_keys'));
    assert.ok(tables.includes('mailings'));
    assert.ok(tables.includes('contact_keys'));
    const migrations = app.db.all('SELECT id FROM schema_migrations').map(row => row.id);
    assert.ok(migrations.includes('003-proposal-stage'));
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('integration key can place a deal on Отправлено КП and returns its id', async () => {
  const {app, dir} = await listen();
  try {
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const key = await request(app.port, 'POST', '/api/integration-keys', {
      cookie: admin,
      headers: {'X-Requested-With': 'ActivProfi'},
      body: {name: 'Колл-центр'},
    });
    const payload = {
      pipelineId: 'inbound',
      stage: 'Отправлено КП',
      leads: [{
        name: 'Ирина Колл',
        description: 'Сеть кофеен, нужен учёт заявок',
        email: 'irina-call@example.test',
        phone: '+7 999 555-01-99',
        source: 'колл-центр',
        date: '2026-11-18',
        clientTask: 'Автоматизировать приём заявок с сайта',
        kpVariants: 'Базовый 90 000 ₽ / 3 недели; Расширенный 160 000 ₽ / 6 недель',
        kpLink: 'https://kp.example.test/maya',
        callAt: '2026-11-20T15:00',
        statusNote: 'ждём решения',
        comment: 'Просили смету на два варианта',
      }],
    };
    const created = await request(app.port, 'POST', '/api/integrations/leads', {
      body: payload,
      headers: {Authorization: 'Bearer ' + key.json.key},
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    assert.equal(created.json.created, 1);
    assert.ok(created.json.id);
    assert.deepEqual(created.json.ids, [created.json.id]);
    const seen = await request(app.port, 'GET', '/api/clients/' + created.json.id, {cookie: admin});
    assert.equal(seen.status, 200);
    const deal = seen.json.client;
    assert.equal(deal.stage, 'Отправлено КП');
    assert.equal(deal.inLeadBase, false);
    assert.equal(deal.source, 'колл-центр');
    assert.equal(deal.email, 'irina-call@example.test');
    assert.equal(deal.description, 'Сеть кофеен, нужен учёт заявок');
    assert.equal(deal.clientTask, 'Автоматизировать приём заявок с сайта');
    assert.match(deal.kpVariants, /90 000/);
    assert.equal(deal.kpLink, 'https://kp.example.test/maya');
    assert.equal(deal.callAt, '2026-11-20T15:00');
    assert.equal(deal.statusNote, 'ждём решения');
    assert.equal(deal.dealDate, '2026-11-18');
    assert.match(deal.sourceComment, /два варианта/);
    const before = (await request(app.port, 'GET', '/api/clients', {cookie: admin})).json.clients.find(client => client.id === '1');
    const duplicate = await request(app.port, 'POST', '/api/integrations/leads', {
      body: payload,
      headers: {'X-API-Key': key.json.key},
    });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.json.created, 0);
    assert.equal(duplicate.json.deals[0].status, 'duplicate');
    assert.equal(duplicate.json.deals[0].id, created.json.id);
    const after = (await request(app.port, 'GET', '/api/clients', {cookie: admin})).json.clients.find(client => client.id === '1');
    assert.equal(after.stageId, before.stageId);
    const missing = await request(app.port, 'POST', '/api/integrations/leads', {
      body: {pipelineId: 'inbound', stage: 'Нет такого этапа', leads: [{name: 'Пустой этап', phone: '+7 999 555-01-98'}]},
      headers: {'X-API-Key': key.json.key},
    });
    assert.equal(missing.status, 400);
    const oleg = await login(app.port, 'oleg', 'demo-pass-1');
    assert.equal((await request(app.port, 'GET', '/api/clients/' + created.json.id, {cookie: oleg})).status, 404);
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('project team accepts admin, dev head and pm, and keeps developer task scope', async () => {
  const {app, dir} = await listen();
  try {
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const browser = {'X-Requested-With': 'ActivProfi'};
    const created = await request(app.port, 'POST', '/api/projects', {
      cookie: admin,
      headers: browser,
      body: {
        title: 'Напоминания о сеансе',
        client: 'Студия массажа',
        description: 'Проверка команды проекта',
        start: '2026-11-18',
        due: '2026-12-25',
        budget: 250000,
        leaderId: 'devhead',
        pmId: 'pm',
        members: ['anna', 'sales'],
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const project = created.json.state.projects.find(item => item.title === 'Напоминания о сеансе');
    assert.equal(project.leaderId, 'devhead');
    assert.equal(project.pmId, 'pm');
    assert.deepEqual(project.members, ['anna', 'sales', 'devhead', 'pm']);

    const blank = await request(app.port, 'POST', '/api/projects', {
      cookie: admin,
      headers: browser,
      body: {title: 'Без команды', client: 'Заказчик', start: '2026-11-18', due: '2026-12-01', leaderId: '', pmId: '', members: []},
    });
    assert.equal(blank.status, 201, JSON.stringify(blank.json));
    const fallback = blank.json.state.projects.find(item => item.title === 'Без команды');
    assert.equal(fallback.leaderId, 'admin');
    assert.equal(fallback.pmId, '');
    assert.deepEqual(fallback.members, ['admin']);

    const badLeader = await request(app.port, 'POST', '/api/projects', {
      cookie: admin,
      headers: browser,
      body: {title: 'Чужой руководитель', client: 'Заказчик', leaderId: 'anna', pmId: '', members: []},
    });
    assert.equal(badLeader.status, 201, JSON.stringify(badLeader.json));
    assert.equal(badLeader.json.state.projects.find(item => item.title === 'Чужой руководитель').leaderId, 'anna');

    const badPm = await request(app.port, 'POST', '/api/projects', {
      cookie: admin,
      headers: browser,
      body: {title: 'Чужой проджект', client: 'Заказчик', leaderId: 'admin', pmId: 'sales', members: []},
    });
    assert.equal(badPm.status, 201, JSON.stringify(badPm.json));
    assert.equal(badPm.json.state.projects.find(item => item.title === 'Чужой проджект').pmId, 'sales');

    const missing = await request(app.port, 'POST', '/api/projects', {
      cookie: admin,
      headers: browser,
      body: {title: 'Пустой id', client: 'Заказчик', leaderId: 'lead', pmId: 'ghost', members: []},
    });
    assert.equal(missing.status, 400);

    const taskBody = {projectId: project.id, start: '2026-11-18', due: '2026-12-01', estimate: 4, remaining: 4, type: 'work'};
    const own = await request(app.port, 'POST', '/api/tasks', {
      cookie: admin,
      headers: browser,
      body: {...taskBody, title: 'Задача Анны', assigneeId: 'anna'},
    });
    assert.equal(own.status, 201, JSON.stringify(own.json));
    const foreign = await request(app.port, 'POST', '/api/tasks', {
      cookie: admin,
      headers: browser,
      body: {...taskBody, title: 'Задача Елены', assigneeId: 'sales'},
    });
    assert.equal(foreign.status, 201, JSON.stringify(foreign.json));

    const anna = await login(app.port, 'anna', 'demo-pass-1');
    const annaProjects = await request(app.port, 'GET', '/api/projects', {cookie: anna});
    assert.ok(annaProjects.json.projects.some(item => item.id === project.id));
    assert.ok(annaProjects.json.projects.some(item => item.id === '1'));
    const annaTasks = await request(app.port, 'GET', '/api/tasks', {cookie: anna});
    const annaOnProject = annaTasks.json.tasks.filter(item => item.projectId === project.id);
    assert.deepEqual(annaOnProject.map(item => item.title), ['Задача Анны']);

    const elena = await login(app.port, 'elena', 'demo-pass-1');
    const elenaProjects = await request(app.port, 'GET', '/api/projects', {cookie: elena});
    assert.ok(elenaProjects.json.projects.some(item => item.id === project.id));
    const elenaTasks = await request(app.port, 'GET', '/api/tasks', {cookie: elena});
    assert.deepEqual(elenaTasks.json.tasks.filter(item => item.projectId === project.id).map(item => item.title), ['Задача Елены']);

    const maria = await login(app.port, 'maria', 'demo-pass-1');
    const mariaProjects = await request(app.port, 'GET', '/api/projects', {cookie: maria});
    assert.equal(mariaProjects.json.projects.some(item => item.id === project.id), false);
    assert.ok(mariaProjects.json.projects.every(item => item.leaderId === 'lead'));

    const moved = await request(app.port, 'PATCH', '/api/projects/' + project.id, {
      cookie: admin,
      headers: browser,
      body: {devStage: 'dev-r1'},
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    const updated = moved.json.state.projects.find(item => item.id === project.id);
    assert.equal(updated.devStage, 'dev-r1');
    assert.equal(updated.leaderId, 'devhead');
    assert.equal(updated.pmId, 'pm');
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('copied profile login does not block employees, and a real duplicate still fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-login-'));
  const databasePath = path.join(dir, 'crm.sqlite');
  const setup = openDatabase(databasePath);
  migrate(setup);
  createAdmin(setup, {adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ'});
  const adminRow = setup.get('SELECT data FROM users WHERE id = ?', 'admin');
  const copied = JSON.parse(adminRow.data);
  copied.id = 'test';
  copied.name = 'Тестовый';
  copied.login = 'admin';
  setup.run(
    'INSERT INTO users (id, login, password_hash, role, active, data) VALUES (?, ?, ?, ?, ?, ?)',
    'test', 'test', hashPassword('test-pass-1'), 'admin', 1, JSON.stringify(copied),
  );
  const project = {
    id: 'kept-project', title: 'Существующий проект', client: 'Старый заказчик', description: 'Нельзя потерять',
    type: 'crm', status: 'Проектирование', leaderId: 'admin', pmId: '', members: ['admin'],
    start: '2026-11-01', due: '2026-12-01', budget: 1000, next: '', recipients: [],
    board: {notes: [], links: [], comments: []}, mockup: {name: '', data: ''}, devStage: 'dev-start',
  };
  setup.run('INSERT INTO projects (id, leader_id, dev_stage, data) VALUES (?, ?, ?, ?)', project.id, 'admin', 'dev-start', JSON.stringify(project));
  const client = {
    id: 'kept-client', name: 'Старый клиент', company: 'Фирма', phone: '+7 999 000-11-22', email: 'old@example.test',
    socials: '', amount: 5000, source: 'Вручную', pipelineId: 'inbound', stageId: 'stage-new', ownerId: 'admin',
    inLeadBase: false, project: 'kept-project', notes: ['уже был'], stageHistory: [], createdAt: '2026-11-01',
  };
  setup.run(
    'INSERT INTO clients (id, owner_id, pipeline_id, stage_id, project_id, batch_id, in_lead_base, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    client.id, 'admin', 'inbound', 'stage-new', 'kept-project', '', 0, JSON.stringify(client),
  );
  setup.close();

  const boot = {
    host: '127.0.0.1', port: 0, databasePath, seedDemo: false,
    adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Админ', sessionDays: 2, cookieSecure: false,
  };
  const browser = {'X-Requested-With': 'ActivProfi'};
  let app = await start(boot);
  try {
    const healed = openDatabase(databasePath);
    const testRow = healed.get('SELECT login, data FROM users WHERE id = ?', 'test');
    assert.equal(testRow.login, 'test');
    assert.equal(JSON.parse(testRow.data).login, 'test');
    assert.equal(healed.get('SELECT id FROM projects WHERE id = ?', 'kept-project').id, 'kept-project');
    healed.close();

    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const testLogin = await login(app.port, 'test', 'test-pass-1');
    assert.equal(testLogin.length > 0, true);
    const ws = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    assert.equal(ws.status, 200);
    assert.deepEqual(ws.json.state.users.map(user => user.login).sort(), ['admin', 'test']);
    assert.equal(ws.json.state.projects.some(item => item.id === 'kept-project'), true);
    assert.equal(ws.json.state.clients.some(item => item.id === 'kept-client'), true);

    const stale = structuredClone(ws.json.state);
    const staleTest = stale.users.find(user => user.id === 'test');
    staleTest.login = 'admin';
    staleTest.role = 'leader';
    staleTest.name = 'Тестовый руководитель';
    const keptRole = await request(app.port, 'PUT', '/api/workspace', {cookie: admin, headers: browser, body: {revision: ws.json.revision, state: stale}});
    assert.equal(keptRole.status, 200, JSON.stringify(keptRole.json));
    const healedTest = keptRole.json.state.users.find(user => user.id === 'test');
    assert.equal(healedTest.login, 'test');
    assert.equal(healedTest.role, 'leader');
    assert.equal(healedTest.name, 'Тестовый руководитель');

    const fresh = await request(app.port, 'GET', '/api/workspace', {cookie: admin});
    const people = [
      {id: 'u-maria', name: 'Мария', login: 'maria', password: 'maria-pass-1', role: 'leader'},
      {id: 'u-pavel', name: 'Павел', login: 'Pavel', password: 'pavel-pass-1', role: 'dev_head'},
      {id: 'u-anna', name: 'Анна', login: 'anna', password: 'anna-pass-1', role: 'developer'},
    ];
    const draft = structuredClone(fresh.json.state);
    for (const person of people) draft.users.push({...person, active: true, permissionOverrides: {}});
    const created = await request(app.port, 'PUT', '/api/workspace', {cookie: admin, headers: browser, body: {revision: fresh.json.revision, state: draft}});
    assert.equal(created.status, 200, JSON.stringify(created.json));
    assert.deepEqual(created.json.state.users.map(user => user.login).sort(), ['admin', 'anna', 'maria', 'pavel', 'test']);

    const renamed = structuredClone(created.json.state);
    renamed.users.find(user => user.id === 'u-maria').role = 'pm';
    renamed.users.find(user => user.id === 'admin').name = 'Главный админ';
    const saved = await request(app.port, 'PUT', '/api/workspace', {cookie: admin, headers: browser, body: {revision: created.json.revision, state: renamed}});
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.equal(saved.json.state.users.find(user => user.id === 'u-maria').role, 'pm');
    assert.equal(saved.json.state.users.find(user => user.id === 'admin').name, 'Главный админ');

    const duplicate = await request(app.port, 'POST', '/api/users', {
      cookie: admin, headers: browser,
      body: {name: 'Ещё Мария', login: 'Maria', password: 'maria-pass-2', role: 'sales'},
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.json.error, 'Такой логин уже занят');
    const duplicateTest = await request(app.port, 'POST', '/api/users', {
      cookie: admin, headers: browser,
      body: {name: 'Второй тест', login: 'TEST', password: 'test-pass-2', role: 'developer'},
    });
    assert.equal(duplicateTest.status, 409);

    await app.close();
    app = await start(boot);
    const again = await login(app.port, 'admin', 'admin-pass-1');
    const after = await request(app.port, 'GET', '/api/workspace', {cookie: again});
    assert.equal(after.json.state.users.find(user => user.id === 'u-maria').role, 'pm');
    assert.equal(after.json.state.users.find(user => user.id === 'u-pavel').role, 'dev_head');
    assert.equal(after.json.state.users.find(user => user.id === 'u-anna').role, 'developer');
    assert.equal(after.json.state.users.find(user => user.id === 'admin').name, 'Главный админ');
    assert.equal(after.json.state.users.find(user => user.id === 'test').login, 'test');
    assert.equal(after.json.state.projects.find(item => item.id === 'kept-project').title, 'Существующий проект');
    assert.equal(after.json.state.clients.find(item => item.id === 'kept-client').name, 'Старый клиент');
    const maria = await login(app.port, 'maria', 'maria-pass-1');
    const me = await request(app.port, 'GET', '/api/auth/me', {cookie: maria});
    assert.equal(me.json.user.login, 'maria');
    assert.equal(me.json.user.role, 'pm');
  } finally {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('TC-02: workspace, import and legacy meeting round trip', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {port, db} = app;
  const cookie = await login(port, 'admin', 'admin-pass-1');
  const headers = {'X-Requested-With': 'ActivProfi'};
  const state = store.load(db);
  const old = {id:'old', entityType:'client', entityId:state.clients[0].id, createdBy:'admin',
    kind:'meeting', provider:'zoom', link:'https://example.test/old', title:'Old'};
  state.communications.push(old);
  db.transaction(() => store.save(db,state));
  const read = async () => (await request(port,'GET','/api/workspace',{cookie})).json;
  const write = body => request(port,'PUT','/api/workspace',{cookie,headers,body});
  const body = await read();
  const row = body.state.communications.find(item => item.id === old.id);
  assert.equal(row.link,'');
  assert.equal(row.linkUnavailable,true);
  row.note = 'edited';
  assert.equal((await write(body)).status,200);
  assert.deepEqual(store.load(db).communications.find(item => item.id === old.id),{...old,note:'edited'});
  const valid = await read();
  const link='https://eu.zoom.us/j/2?pwd=a%2Bb&lang=ru#join';
  valid.state.communications.push({...old,id:'new',link});
  assert.equal((await write(valid)).status,200);
  const saved = await read();
  assert.equal(saved.state.communications.find(item=>item.id==='new').link,link);
  for (const patch of [{provider:'telemost'},{kind:'call'},{link:old.link}]) {
    const changed = structuredClone(saved);
    Object.assign(changed.state.communications.find(item=>item.id==='new'),patch);
    assert.equal((await write(changed)).status,400);
  }
  saved.state.communications.push({...old,id:'bad'});
  assert.equal((await write(saved)).status,400);
  const dump = (await request(port,'GET','/api/migration/export',{cookie})).json;
  dump.state.communications.push({...old,id:'bad'}, {...old,id:'call',kind:'call'});
  const imported = await request(port,'POST','/api/migration/import',{cookie,headers,body:dump});
  assert.equal(imported.status,200);
  for (const id of ['bad','call']) {
    const row = imported.json.state.communications.find(item => item.id === id);
    assert.equal(row.link,'');
    assert.equal(row.linkUnavailable,true);
  }
  assert.deepEqual((await request(port,'GET','/api/migration/export',{cookie})).json.state.communications,
    dump.state.communications);
});

test('TC-02: import and resave preserve distinct communication IDs and URL spelling', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive:true, force:true});
  });
  const {db, port} = app;
  const cookie = await login(port,'admin','admin-pass-1');
  const headers = {'X-Requested-With':'ActivProfi'};
  const state = store.load(db);
  const raw = 'https://EU.ZOOM.US:443/j/123?pwd=ABC&x=1#room';
  const links = [raw,new URL(raw).href,'https://zoom.us'];
  state.communications = links.map((link,index) => ({
    id:'meeting-'+index, entityType:'client', entityId:state.clients[0].id,
    createdBy:'admin', kind:'meeting', provider:'zoom', link
  }));
  const imported = await request(port,'POST','/api/migration/import',{cookie,headers,body:{state}});
  assert.equal(imported.status,200);
  const body = (await request(port,'GET','/api/workspace',{cookie})).json;
  assert.deepEqual(body.state.communications,state.communications);
  for (const row of body.state.communications) row.link = new URL(row.link).href;
  const response = await request(port,'PUT','/api/workspace',{cookie,headers,body});
  assert.equal(response.status,200);
  assert.equal(store.revision(db),body.revision);
  assert.deepEqual(store.load(db).communications,state.communications);
  body.state.communications[0].note = 'real change';
  const changed = await request(port,'PUT','/api/workspace',{cookie,headers,body});
  assert.equal(changed.status,200);
  assert.equal(store.revision(db),body.revision+1);
  assert.equal(store.load(db).communications[0].link,raw);
  assert.equal(store.load(db).communications[0].note,'real change');
});

test('BS-02: sales task boundaries survive all save routes and SQLite reload', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const cookie = await login(app.port, 'elena', 'demo-pass-1');
  const call = (method, route, body) => request(app.port, method, route, {
    cookie, headers: {'X-Requested-With': 'ActivProfi'}, body,
  });
  const load = async () => (await call('GET', '/api/workspace')).json;
  const initial = await load();
  const clientId = initial.state.clients.find(c => c.ownerId === initial.user.id).id;
  const created = await call('POST', '/api/tasks', {clientId, title: 'BS-02', due: '2027-01-01', kind: 'todo'});
  assert.equal(created.status, 201);
  const ws = await load();
  const task = ws.state.tasks.find(row => row.title === 'BS-02');
  const route = '/api/tasks/' + task.id;
  const read = () => app.db.get('SELECT data FROM tasks WHERE id = ?', task.id).data;
  const original = read();
  assert.equal((await call('PATCH', route, {createdBy: 'other', title: 'invalid'})).status, 403);
  const record = data => ({items: [{kind: 'task', id: task.id, rev: task.recordRev || 1, data}]});
  assert.equal((await call('POST', '/api/records', record({...task, assigneeId: 'anna'}))).status, 403);
  const invalid = structuredClone(ws);
  invalid.state.tasks.find(row => row.id === task.id).clientId = 'other';
  assert.equal((await call('PUT', '/api/workspace', invalid)).status, 403);
  assert.equal(read(), original);
  for (const remaining of [-1, null, '4', false]) {
    assert.equal((await call('PATCH', route, {remaining})).status, 400);
    assert.equal(read(), original);
  }
  assert.equal((await call('POST', '/api/records', record({...task, remaining: 4, reviewerId: 'anna'}))).status, 403);
  assert.equal(read(), original);
  const done = {...task, remaining: 4, status: 'Готово', completedAt: require('./models.cjs').M.today()};
  const saved = await call('POST', '/api/records', record(done));
  assert.equal(saved.status, 200, JSON.stringify(saved.json?.error));
  assert.equal(JSON.parse(read()).remaining, 4);
  assert.equal(JSON.parse(read()).completedAt, done.completedAt);
  assert.equal((await call('POST', '/api/records', record(done))).status, 409);
});

test('BS-02: saving previously completed tasks preserves the date until a status transition', async t => {
  const {app, dir} = await listen();
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const {M} = require('./models.cjs');
  const cookie = await login(app.port, 'admin', 'admin-pass-1');
  const call = (method, route, body) => request(app.port, method, route, {
    cookie, headers: {'X-Requested-With': 'ActivProfi'}, body,
  });
  const load = async () => (await call('GET', '/api/workspace')).json;
  const initial = await load();
  const old = '2001-01-01';
  const clientId = initial.state.clients[0].id;
  const projectId = initial.state.projects[0].id;
  for (const link of [{projectId}, {clientId}]) {
    const title = 'BS-02 ' + Object.keys(link)[0];
    const created = await call('POST', '/api/tasks', {...link, title, due: '2027-01-01'});
    assert.equal(created.status, 201);
    const task = created.json.state.tasks.find(row => row.title === title);
    const read = () => JSON.parse(app.db.get('SELECT data FROM tasks WHERE id = ?', task.id).data);
    app.db.run('UPDATE tasks SET status = ?, data = ? WHERE id = ?', 'Готово',
      JSON.stringify({...read(), status: 'Готово', remaining: 0, completedAt: old}), task.id);
    const ws = await load();
    const row = ws.state.tasks.find(item => item.id === task.id);
    const before = structuredClone(row);
    const edit = patch => M.updateTask(ws.state, ws.user, task.id, patch);
    const save = () => call('POST', '/api/records', {items: [
      {kind: 'task', id: row.id, rev: row.recordRev || 1, data: row},
    ]});
    edit({status: row.status, ...(link.projectId ? {remaining: 0} : {})});
    assert.equal((await save()).status, 200);
    assert.deepEqual(row, before);
    assert.equal(read().completedAt, old);
    // With no changed records the UI falls back to a workspace save.
    const fresh = await load();
    M.updateTask(fresh.state, fresh.user, task.id, {status: 'Готово'});
    assert.equal((await call('PUT', '/api/workspace', fresh)).status, 200);
    assert.equal(read().completedAt, old);
    const patch = body => call('PATCH', '/api/tasks/' + row.id, body);
    assert.equal((await patch({title: 'Invalid', completedAt: M.today()})).status, 403);
    assert.equal(read().title, title);
    assert.equal((await patch({title: 'Edited'})).status, 200);
    assert.equal(read().completedAt, old);
    assert.equal((await patch({status: 'В работе'})).status, 200);
    assert.equal(read().completedAt, '');
    assert.equal((await patch({status: 'Готово'})).status, 200);
    assert.equal(read().completedAt, M.today());
    delete row.completedAt;
    edit({status: 'Готово'});
    assert.equal(Object.hasOwn(row, 'completedAt'), false);
  }
});
