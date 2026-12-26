const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const {DatabaseSync, backup} = require('node:sqlite');
const {openDatabase, migrate} = require('./db.cjs');
const {checkReady} = require('./update.cjs');

function setup(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-update-'));
  t.after(() => fs.rmSync(cwd, {recursive:true, force:true}));
  const file = path.join(cwd, 'target.sqlite');
  const env = path.join(cwd, '.env');
  fs.writeFileSync(env, 'DATABASE_PATH=target.sqlite\r\n# test\r\n');
  function run(...args) {
    return spawnSync(process.execPath, [path.join(__dirname, 'update.cjs'), ...args],
      {cwd, encoding:'utf8', env:{SystemRoot:process.env.SystemRoot || ''}});
  }
  return {cwd, file, env, run};
}

function populate(db) {
  db.exec(`
    INSERT INTO users VALUES ('u','user','hash','admin',1,'{}');
    INSERT INTO clients (id,data) VALUES ('c','{"name":"Тест"}');
    INSERT INTO projects (id,data) VALUES ('p','{}');
    INSERT INTO tasks (id,project_id,data) VALUES ('t','p','{}');
    INSERT INTO files VALUES ('f','p','test','application/octet-stream',X'00FF10','u','now');
  `);
}

test('7191929 WAL snapshot -> update twice -> restore pre-update snapshot', async t => {
  const {cwd, file, env, run} = setup(t);
  const old = spawnSync('git', ['show','7191929b57adc1763c8b6d54b8da1783f7677953:server/db.cjs'], {cwd:__dirname});
  if (old.status !== 0) return t.skip('Requires Git history of 7191929');
  const modulePath = path.join(cwd, 'old.cjs');
  fs.writeFileSync(modulePath, old.stdout);
  const previous = require(modulePath);
  const source = previous.openDatabase(path.join(cwd, 'old.sqlite'));
  const tables = ['users','clients','projects','tasks','files'];
  const rows = db => tables.map(table => db.all('SELECT * FROM ' + table));
  let expected;
  try {
    previous.migrate(source);
    populate(source);
    expected = rows(source);
    await backup(source.raw, file);
  } finally { source.close(); }
  const original = fs.readFileSync(env);
  for (const args of [['--backup-only'], [], []]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    const db = openDatabase(file);
    try {
      assert.deepEqual(rows(db), expected);
      if (args.length) assert.equal(db.all('PRAGMA table_info(telemost_sessions)').length, 0);
      else checkReady(db);
    } finally { db.close(); }
  }
  assert.deepEqual(fs.readFileSync(env), original);
  const dirs = fs.readdirSync(cwd).filter(name => name.startsWith('crm-backup-'));
  assert.equal(dirs.length, 3);
  let restored = 0;
  for (const dir of dirs) {
    assert.ok(fs.existsSync(path.join(cwd,dir,'READY')));
    assert.deepEqual(fs.readFileSync(path.join(cwd,dir,'.env')), original);
    const restore = path.join(cwd,dir,'restore.sqlite');
    fs.copyFileSync(path.join(cwd,dir,'crm.sqlite'), restore);
    const db = previous.openDatabase(restore);
    try {
      if (!db.all('PRAGMA table_info(telemost_sessions)').length) restored++;
      assert.deepEqual(rows(db), expected);
    } finally { db.close(); }
  }
  assert.equal(restored, 2);
});

test('missing database, foreign database and demo configuration fail closed', t => {
  const {file, env, run} = setup(t);
  assert.notEqual(run().status, 0);
  assert.equal(fs.existsSync(file), false);
  const raw = new DatabaseSync(file);
  raw.exec('CREATE TABLE unrelated (id TEXT)');
  raw.close();
  const original = fs.readFileSync(file);
  assert.notEqual(run().status, 0);
  assert.deepEqual(fs.readFileSync(file), original);
  fs.appendFileSync(env, 'SEED_DEMO=1');
  assert.match(run().stderr, /демонстрационных/);
});

test('update refuses a busy port and a different existing CRM database', async t => {
  const {file, env, run} = setup(t);
  const db = openDatabase(file);
  try { migrate(db); populate(db); } finally { db.close(); }
  const listener = require('node:net').createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  fs.appendFileSync(env, 'PORT=' + listener.address().port + '\n');
  try {
    assert.match(run().stderr, /EADDRINUSE/);
  } finally { await new Promise(resolve => listener.close(resolve)); }
  assert.equal(run().status, 0);
  fs.copyFileSync(file, file + '.other');
  fs.writeFileSync(env, 'DATABASE_PATH=target.sqlite.other\n');
  assert.match(run().stderr, /привязка БД/);
});

test('partial CRM-05 keeps meeting data and rolls back incompatible schema', t => {
  const {file, run} = setup(t);
  const db = openDatabase(file);
  try {
  migrate(db);
  populate(db);
  db.exec(`
    DELETE FROM schema_migrations WHERE id='012-telemost-sessions';
    ALTER TABLE telemost_sessions DROP COLUMN analysis_draft;
    INSERT INTO telemost_sessions (id,client,actor,confirmed,mode,room,analysis)
    VALUES ('m','c','u','yes','mode','room','saved');
    ALTER TABLE telemost_sessions RENAME COLUMN room TO bad;
  `);
  assert.notEqual(run().status, 0);
  assert.ok(!db.all('PRAGMA table_info(telemost_sessions)').some(c => c.name === 'analysis_draft'));
  db.exec('ALTER TABLE telemost_sessions RENAME COLUMN bad TO room');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  checkReady(db);
  assert.deepEqual(db.get('SELECT analysis,analysis_draft FROM telemost_sessions'), {analysis:'saved',analysis_draft:''});
  } finally { db.close(); }
});

test('013 chat files: snapshot, restore, update twice and reject missing bytes', t => {
  const {cwd, file, run} = setup(t);
  const id = 'cf_' + 'a'.repeat(24);
  const bytes = Buffer.from([1, 0, 255]);
  const dir = path.join(cwd, 'chat-files');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, id), bytes);
  const db = openDatabase(file);
  try {
    migrate(db);
    populate(db);
    db.exec(`DROP TABLE team_meeting_members; DROP TABLE team_meetings; DROP TABLE diagram_status_log; DROP TABLE meeting_diagrams;
      DELETE FROM schema_migrations WHERE id IN ('014-meeting-diagrams','015-diagram-status','016-team-meetings','017-invite-visibility','018-team-recording-notice');`);
    db.run("INSERT INTO chat_files VALUES (?, 'team','p','','sample','text/plain',3,'u','now')", id);
    assert.throws(() => checkReady(db));
  } finally { db.close(); }
  for (let i=0; i<2; i++) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const current = openDatabase(file);
    try {
      checkReady(current);
      assert.equal(current.get('SELECT count(*) AS n FROM schema_migrations').n, 18);
      assert.equal(current.get('SELECT id FROM chat_files').id, id);
    } finally { current.close(); }
    if (i) continue;
    const saved = fs.readdirSync(cwd).find(n => n.startsWith('crm-backup-'));
    const restored = path.join(cwd, 'restored');
    fs.cpSync(path.join(cwd, saved), restored, {recursive:true});
    const snapshot = new DatabaseSync(path.join(restored,'crm.sqlite'), {readOnly:true});
    try {
      assert.equal(snapshot.prepare('SELECT count(*) AS n FROM schema_migrations').get().n, 13);
      const row = snapshot.prepare('SELECT * FROM chat_files').get();
      assert.deepEqual(fs.readFileSync(path.join(restored, 'chat-files', row.id)), bytes);
      assert.deepEqual(snapshot.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { snapshot.close(); }
  }
  fs.unlinkSync(path.join(dir,id));
  assert.notEqual(run('--backup-only').status, 0);
  assert.equal(fs.readdirSync(cwd).filter(n => n.startsWith('crm-backup-') && fs.existsSync(path.join(cwd,n,'READY'))).length, 2);
});

test('early CRM-06 databases retain diagram XML and status history', t => {
  const {file, run} = setup(t);
  const db = openDatabase(file);
  try {
    migrate(db);
    populate(db);
    db.exec(`DROP TABLE chat_files;
      DELETE FROM schema_migrations WHERE id='013-chat-files';
      UPDATE schema_migrations SET id='013-meeting-diagrams' WHERE id='014-meeting-diagrams';
      UPDATE schema_migrations SET id='014-diagram-status' WHERE id='015-diagram-status';
      INSERT INTO meeting_diagrams (meeting,version,client,xml,source_hash,model,origin,author,created)
        VALUES ('m',1,'c','<xml/>','h','model','manual','u','now');
      INSERT INTO diagram_status_log VALUES (1,'m',1,'draft','draft','u','now');`);
  } finally { db.close(); }
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const current = openDatabase(file);
  try {
    checkReady(current);
    assert.equal(current.get('SELECT xml FROM meeting_diagrams').xml, '<xml/>');
    assert.equal(current.get('SELECT actor FROM diagram_status_log').actor, 'u');
  } finally { current.close(); }
});
