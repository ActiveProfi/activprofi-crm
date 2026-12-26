const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');

// Схема на обычном SQL: TEXT/INTEGER/BLOB.
// При переходе на PostgreSQL BLOB станет BYTEA, а плейсхолдеры "?" — "$1".
// Вся работа с базой идёт через этот файл, поэтому остальной код менять почти не придётся.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS role_permissions (
  role TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS permission_audit (
  seq INTEGER PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pipelines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  leader_id TEXT NOT NULL DEFAULT '',
  dev_stage TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL DEFAULT '',
  pipeline_id TEXT NOT NULL DEFAULT '',
  stage_id TEXT NOT NULL DEFAULT '',
  project_id TEXT NOT NULL DEFAULT '',
  batch_id TEXT NOT NULL DEFAULT '',
  in_lead_base INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clients_owner ON clients(owner_id);
CREATE INDEX IF NOT EXISTS idx_clients_batch ON clients(batch_id);
CREATE TABLE IF NOT EXISTS contact_keys (
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  client_id TEXT NOT NULL,
  PRIMARY KEY (kind, value)
);
CREATE INDEX IF NOT EXISTS idx_contact_client ON contact_keys(client_id);
CREATE TABLE IF NOT EXISTS lead_batches (
  id TEXT PRIMARY KEY,
  pipeline_id TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  assignee_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id);
CREATE TABLE IF NOT EXISTS materials (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS telemost_sessions (
  id TEXT PRIMARY KEY, client TEXT NOT NULL, actor TEXT NOT NULL, confirmed TEXT NOT NULL,
  mode TEXT NOT NULL, room TEXT NOT NULL, materials TEXT NOT NULL DEFAULT '{}',
  analysis TEXT NOT NULL DEFAULT '', analysis_draft TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS communications (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS voice_campaigns (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messenger_channels (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS external_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes BLOB NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS integration_api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS integration_imports (
  id TEXT PRIMARY KEY,
  key_id TEXT,
  source TEXT NOT NULL,
  received INTEGER NOT NULL,
  created_count INTEGER NOT NULL,
  duplicate_count INTEGER NOT NULL,
  error_count INTEGER NOT NULL,
  batch_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
-- Задел под рассылки. Отправка писем и сообщений намеренно не реализована.
CREATE TABLE IF NOT EXISTS mailings (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  body TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  CHECK (status = 'draft')
);
`;

function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), {recursive: true});
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  return wrap(db);
}

function wrap(raw) {
  return {
    raw,
    exec(sql) { raw.exec(sql); },
    get(sql, ...params) {
      const row = raw.prepare(sql).get(...params);
      return row ? Object.assign({}, row) : undefined;
    },
    all(sql, ...params) {
      return raw.prepare(sql).all(...params).map(row => Object.assign({}, row));
    },
    run(sql, ...params) {
      return raw.prepare(sql).run(...params);
    },
    transaction(fn) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        raw.exec('COMMIT');
        return result;
      } catch (error) {
        try { raw.exec('ROLLBACK'); } catch { /* уже откатили */ }
        throw error;
      }
    },
    close() { raw.close(); },
  };
}

function migrate(db) {
  return db.transaction(() => applyMigrations(db));
}

function applyMigrations(db) {
  db.exec(SCHEMA);
  const done = db.get('SELECT id FROM schema_migrations WHERE id = ?', '001-initial');
  if (!done) db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', '001-initial', new Date().toISOString());
  // Старые базы созданы без колонки этапа разработки. Новые получают её сразу в SCHEMA.
  const projectColumns = db.all('PRAGMA table_info(projects)').map(column => column.name);
  if (!projectColumns.includes('dev_stage')) db.exec("ALTER TABLE projects ADD COLUMN dev_stage TEXT NOT NULL DEFAULT ''");
  db.exec('CREATE INDEX IF NOT EXISTS idx_projects_dev_stage ON projects(dev_stage)');
  const delivery = db.get('SELECT id FROM schema_migrations WHERE id = ?', '002-delivery-board');
  if (!delivery) db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', '002-delivery-board', new Date().toISOString());
  // Сам этап хранится в JSON воронки и добавляется в upgrade. Здесь только отметка, что миграция известна базе.
  const proposal = db.get('SELECT id FROM schema_migrations WHERE id = ?', '003-proposal-stage');
  if (!proposal) db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', '003-proposal-stage', new Date().toISOString());
  db.exec(`
    CREATE TABLE IF NOT EXISTS telegram_chats (
      chat_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL DEFAULT '',
      chat_type TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      tg_user_id TEXT NOT NULL DEFAULT '',
      tg_username TEXT NOT NULL DEFAULT '',
      tg_name TEXT NOT NULL DEFAULT '',
      crm_user_id TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'text',
      file_id TEXT NOT NULL DEFAULT '',
      file_name TEXT NOT NULL DEFAULT '',
      reply_to TEXT NOT NULL DEFAULT '',
      edited INTEGER NOT NULL DEFAULT 0,
      sent_at TEXT NOT NULL,
      UNIQUE (chat_id, message_id)
    );
    CREATE INDEX IF NOT EXISTS idx_tg_messages_chat ON telegram_messages (chat_id, id);
    CREATE TABLE IF NOT EXISTS telegram_reads (
      user_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      last_id INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, chat_id)
    );
    CREATE TABLE IF NOT EXISTS telegram_links (
      scope TEXT NOT NULL,
      project_id TEXT NOT NULL DEFAULT '',
      chat_id TEXT NOT NULL,
      PRIMARY KEY (scope, project_id)
    );
  `);
  const telegram = db.get('SELECT id FROM schema_migrations WHERE id = ?', '004-telegram');
  if (!telegram) db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', '004-telegram', new Date().toISOString());
  db.exec(`
    CREATE TABLE IF NOT EXISTS sipuni_calls (
      call_id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL DEFAULT '',
      owner_id TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL DEFAULT 0,
      record_id TEXT NOT NULL DEFAULT '',
      record_url TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      extension TEXT NOT NULL DEFAULT '',
      missed INTEGER NOT NULL DEFAULT 0,
      seen INTEGER NOT NULL DEFAULT 0,
      at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS sipuni_unknown (
      phone TEXT PRIMARY KEY,
      call_id TEXT NOT NULL DEFAULT '',
      at TEXT NOT NULL DEFAULT '',
      client_id TEXT NOT NULL DEFAULT ''
    );
  `);
  const sipuni = db.get('SELECT id FROM schema_migrations WHERE id = ?', '005-sipuni');
  if (!sipuni) db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', '005-sipuni', new Date().toISOString());
  const unknownColumns = db.all('PRAGMA table_info(sipuni_unknown)').map(column => column.name);
  if (unknownColumns.length && !unknownColumns.includes('assignee')) db.exec("ALTER TABLE sipuni_unknown ADD COLUMN assignee TEXT NOT NULL DEFAULT ''");
  if (unknownColumns.length && !unknownColumns.includes('dismissed_at')) db.exec("ALTER TABLE sipuni_unknown ADD COLUMN dismissed_at TEXT NOT NULL DEFAULT ''");
  db.exec(`
    CREATE TABLE IF NOT EXISTS kp_files (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes BLOB NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS kp_client_docs (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      role TEXT NOT NULL,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes BLOB NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_kp_client_docs_client ON kp_client_docs(client_id);
  `);
  const kp = db.get('SELECT id FROM schema_migrations WHERE id = ?', '006-kp');
  if (!kp) db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', '006-kp', new Date().toISOString());
  db.exec(`
    CREATE TABLE IF NOT EXISTS pitch_files (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes BLOB NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  const pitch = db.get('SELECT id FROM schema_migrations WHERE id = ?', '007-pitch');
  if (!pitch) db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', '007-pitch', new Date().toISOString());
  const keyColumns = db.all('PRAGMA table_info(integration_api_keys)').map(column => column.name);
  if (!keyColumns.includes('scope')) db.exec("ALTER TABLE integration_api_keys ADD COLUMN scope TEXT NOT NULL DEFAULT 'leads:write'");
  db.exec(`
    CREATE TABLE IF NOT EXISTS mailing_selections (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new',
      taken_at TEXT NOT NULL DEFAULT '',
      data TEXT NOT NULL
    );
  `);
  const istok = db.get('SELECT id FROM schema_migrations WHERE id = ?', '008-istok');
  if (!istok) db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', '008-istok', new Date().toISOString());
  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      ref_kind TEXT NOT NULL DEFAULT '',
      ref_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      read_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);
    CREATE TABLE IF NOT EXISTS telegram_personal (
      user_id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL DEFAULT '',
      code TEXT NOT NULL DEFAULT '',
      linked_at TEXT NOT NULL DEFAULT ''
    );
  `);
  // Retire legacy plaintext codes without changing active recipients.
  db.run('UPDATE telegram_personal SET code = ? WHERE length(code) = 8', '');
  const notify = db.get('SELECT id FROM schema_migrations WHERE id = ?', '009-notify');
  if (!notify) db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', '009-notify', new Date().toISOString());
  // Пресейл: заявки на технический аудит и внутренний чат по заявке.
  db.exec(`
    CREATE TABLE IF NOT EXISTS presale_requests (
      id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      client_id TEXT NOT NULL,
      presale_id TEXT NOT NULL DEFAULT '',
      manager_id TEXT NOT NULL DEFAULT '',
      developer_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new',
      data TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_presale_client ON presale_requests(client_id);
    CREATE INDEX IF NOT EXISTS idx_presale_presale ON presale_requests(presale_id);
    CREATE TABLE IF NOT EXISTS presale_chat (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      text TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_presale_chat_request ON presale_chat(request_id, id);
  `);
  if (!db.get('SELECT id FROM schema_migrations WHERE id = ?', '010-presale')) db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', '010-presale', new Date().toISOString());
  // Чаты внутри проекта: внутреннее обсуждение сотрудников и журнал того, что ушло клиенту из проекта.
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_discussion (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      text TEXT NOT NULL,
      mentions TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      deleted_at TEXT NOT NULL DEFAULT '',
      deleted_by TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_project_discussion_project ON project_discussion(project_id, id);
    CREATE TABLE IF NOT EXISTS project_chat_reads (
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      last_id INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, project_id)
    );
    CREATE TABLE IF NOT EXISTS project_client_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      status TEXT NOT NULL,
      error TEXT NOT NULL DEFAULT '',
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_project_client_log_project ON project_client_log(project_id, id);
  `);
  if (!db.get('SELECT id FROM schema_migrations WHERE id = ?', '011-project-chat')) db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', '011-project-chat', new Date().toISOString());

  const columns = db.all('PRAGMA table_info(telemost_sessions)');
  if (!columns.some(column => column.name === 'analysis_draft'))
    db.exec("ALTER TABLE telemost_sessions ADD COLUMN analysis_draft TEXT NOT NULL DEFAULT ''");
  verifyTelemost(db);
  db.run('INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)',
    '012-telemost-sessions', new Date().toISOString());

  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_files (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      ref_id TEXT NOT NULL,
      message_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_files_scope_ref ON chat_files(scope, ref_id);
  `);
  const discCols = db.all('PRAGMA table_info(project_discussion)');
  if (!discCols.some(col => col.name === 'attachment_json')) {
    db.exec("ALTER TABLE project_discussion ADD COLUMN attachment_json TEXT NOT NULL DEFAULT ''");
  }
  const logCols = db.all('PRAGMA table_info(project_client_log)');
  if (!logCols.some(col => col.name === 'attachment_json')) {
    db.exec("ALTER TABLE project_client_log ADD COLUMN attachment_json TEXT NOT NULL DEFAULT ''");
  }
  db.run('INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)',
    '013-chat-files', new Date().toISOString());

  db.exec(`CREATE TABLE IF NOT EXISTS meeting_diagrams (
    meeting TEXT NOT NULL, version INTEGER NOT NULL, client TEXT NOT NULL,
    xml TEXT NOT NULL, source_hash TEXT NOT NULL, model TEXT NOT NULL,
    origin TEXT NOT NULL, author TEXT NOT NULL, created TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft', changed_by TEXT, changed_at TEXT,
    PRIMARY KEY(meeting, version)
  )`);
  db.run('INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)',
    '014-meeting-diagrams', new Date().toISOString());
  db.exec(`CREATE TABLE IF NOT EXISTS diagram_status_log (
    id INTEGER PRIMARY KEY, meeting TEXT NOT NULL, version INTEGER NOT NULL,
    previous TEXT NOT NULL, status TEXT NOT NULL, actor TEXT NOT NULL, changed TEXT NOT NULL,
    FOREIGN KEY(meeting,version) REFERENCES meeting_diagrams(meeting,version)
  );
  CREATE INDEX IF NOT EXISTS diagram_log_version ON diagram_status_log(meeting,version,id)`);
  db.run('INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)',
    '015-diagram-status', new Date().toISOString());
  db.exec(`CREATE TABLE IF NOT EXISTS team_meetings(
    id TEXT PRIMARY KEY, project TEXT NOT NULL, actor TEXT NOT NULL, operation TEXT NOT NULL,
    topic TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL, created TEXT NOT NULL,
    confirmed TEXT DEFAULT '', room TEXT UNIQUE, link TEXT, materials TEXT DEFAULT '{}',
    analysis TEXT DEFAULT '', analysis_draft TEXT DEFAULT '', version INTEGER DEFAULT 0,
    UNIQUE(actor,operation));
    CREATE INDEX IF NOT EXISTS team_history ON team_meetings(project,created);
    CREATE TABLE IF NOT EXISTS team_meeting_members(
      meeting TEXT REFERENCES team_meetings(id), employee TEXT, answer TEXT DEFAULT '',
      decided TEXT, policy TEXT DEFAULT 'v1', PRIMARY KEY(meeting,employee));
    CREATE INDEX IF NOT EXISTS team_invites ON team_meeting_members(employee,meeting);`);
  db.run("INSERT OR IGNORE INTO schema_migrations VALUES (?,?)",'016-team-meetings',new Date().toISOString());
  if (!db.all('PRAGMA table_info(team_meeting_members)').some(c=>c.name==='hidden_at'))
    db.exec("ALTER TABLE team_meeting_members ADD COLUMN hidden_at TEXT NOT NULL DEFAULT ''");
  db.run("INSERT OR IGNORE INTO schema_migrations VALUES (?,?)",'017-invite-visibility',new Date().toISOString());
  if (!db.all('PRAGMA table_info(team_meeting_members)').some(c=>c.name==='informed_at'))
    db.exec("ALTER TABLE team_meeting_members ADD COLUMN informed_at TEXT");
  db.run("INSERT OR IGNORE INTO schema_migrations VALUES (?,?)",'018-team-recording-notice',new Date().toISOString());
}

function verifyTelemost(db) {
  const columns = db.all('PRAGMA table_info(telemost_sessions)');
  for (const name of ['id','client','actor','confirmed','mode','room','materials','analysis','analysis_draft','version']) {
    const column = columns.find(c => c.name === name);
    if (!column || column.type.toUpperCase() !== (name === 'version' ? 'INTEGER' : 'TEXT') ||
        (name === 'id' ? column.pk !== 1 : !column.notnull))
      throw new Error('Несовместимая схема telemost_sessions.' + name);
  }
}

module.exports = {openDatabase, wrap, migrate, applyMigrations, verifyTelemost, SCHEMA};
