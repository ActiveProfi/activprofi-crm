const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const {openDatabase, migrate} = require('./db.cjs');
const store = require('./store.cjs');
const {workspacePayload, upgradeInPlace} = require('./guard.cjs');
const {hashPassword} = require('./passwords.cjs');

test('workspacePayload persists rolesTidyVersion and runs upgrade save in transaction once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-upgrade-idem-'));
  const dbPath = path.join(dir, 'crm.sqlite');
  const db = openDatabase(dbPath);
  try {
    migrate(db);
    const admin = {id: 'admin', login: 'admin', name: 'Admin', role: 'admin', active: true};
    const sales = {id: 'sales1', login: 'viktork', name: 'Виктор', role: 'sales', active: true};
    db.transaction(() => store.save(db, {
      schema: 2, leadsVersion: 2, manualFunnelVersion: 1, coldStageVersion: 1, statusStagesVersion: 1,
      users: [admin, sales],
      pipelines: [{id: 'p1', name: 'Продажи', stages: [{id: 's1', name: 'Новый', kind: 'open'}]}],
      projects: [],
      clients: [],
      tasks: [],
    }, {passwords: {admin: hashPassword('admin-pass-1'), sales1: hashPassword('sales-pass-1')}}));

    let txCount = 0;
    const origTx = db.transaction.bind(db);
    db.transaction = fn => { txCount += 1; return origTx(fn); };

    // First workspacePayload upgrades and saves inside a transaction
    workspacePayload(db, sales);
    assert.equal(txCount, 1, 'first workspacePayload should persist upgrade inside db.transaction');

    const loaded = store.load(db);
    assert.equal(loaded.rolesTidyVersion, 1, 'rolesTidyVersion should be persisted in app_settings');
    assert.equal(upgradeInPlace(loaded), false, 'subsequent upgradeInPlace should be a no-op');

    // Second workspacePayload must not trigger another full DB save
    workspacePayload(db, sales);
    assert.equal(txCount, 1, 'second workspacePayload should not rewrite the database');
  } finally {
    db.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
