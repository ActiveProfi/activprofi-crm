const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync, backup} = require('node:sqlite');
const {config, loadEnv} = require('./config.cjs');
const {assertExposure} = require('./exposure.cjs');
const {openDatabase, applyMigrations, verifyTelemost} = require('./db.cjs');

function existingConfig(backupOnly = false) {
  if (!fs.existsSync('.env')) throw new Error('Нет .env существующей установки');
  const saved = Object.create(null);
  loadEnv('.env', saved);
  const cfg = config();
  if (!saved.DATABASE_PATH?.trim() || path.resolve(saved.DATABASE_PATH) !== path.resolve(cfg.databasePath))
    throw new Error('Укажите DATABASE_PATH в .env и устраните расхождение с окружением');
  const stat = fs.statSync(cfg.databasePath, {throwIfNoEntry:false});
  if (!stat?.isFile() || !stat.size)
    throw new Error('DATABASE_PATH должен указывать на существующую непустую БД');
  if (backupOnly) return cfg;
  assertExposure(cfg);
  if (cfg.seedDemo || cfg.telegramMockSeed) throw new Error('Отключите загрузку демонстрационных данных');
  if (!['yandex','vsegpt'].includes(cfg.telemostAiProvider)) throw new Error('Проверьте TELEMOST_AI_PROVIDER');
  if (cfg.telemostAiProvider === 'vsegpt' && (!cfg.vseGptApiKey || !cfg.vseGptModel ||
      cfg.vseGptBaseUrl !== 'https://api.vsegpt.ru/v1')) throw new Error('Проверьте настройки VSEGPT');
  if (cfg.telemostAiProvider === 'yandex' && (!cfg.ycApiKey || !cfg.ycFolderId))
    console.warn('Анализ YandexGPT недоступен без YC_API_KEY и YC_FOLDER_ID');
  if (process.env.TELEMOST_RECORDING_RETENTION_DAYS !== undefined &&
      !/^\d+$/.test(process.env.TELEMOST_RECORDING_RETENTION_DAYS.trim()))
    throw new Error('Проверьте TELEMOST_RECORDING_RETENTION_DAYS');
  return cfg;
}

function checkSource(raw) {
  if (!raw.prepare("SELECT 1 FROM schema_migrations WHERE id='011-project-chat'").get() ||
      !raw.prepare('SELECT 1 FROM users LIMIT 1').get()) throw new Error('Ожидается действующая CRM с миграцией 011');
  for (const table of ['clients','projects','tasks','files','kp_files','kp_client_docs','pitch_files'])
    raw.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get();
}

function checkIntegrity(raw) {
  if (raw.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
    throw new Error('Ошибка целостности SQLite');
}

function checkReady(db) {
  checkSource(db.raw);
  if (!db.get("SELECT 1 FROM schema_migrations WHERE id='013-chat-files'")) throw new Error('Выполните npm run update');
  db.all('SELECT id,scope,ref_id,message_id,name,mime,size,uploaded_by,created_at FROM chat_files LIMIT 0');
  db.all('SELECT attachment_json FROM project_discussion LIMIT 0');
  db.all('SELECT attachment_json FROM project_client_log LIMIT 0');
  db.get('SELECT m.id,m.materials,m.version,t.answer,t.hidden_at,t.informed_at FROM team_meetings m JOIN team_meeting_members t ON m.id=t.meeting LIMIT 0');
  if (!db.get("SELECT 1 FROM schema_migrations WHERE id='017-invite-visibility'")) throw new Error('Выполните npm run update');
  if (!db.get("SELECT 1 FROM schema_migrations WHERE id='018-team-recording-notice'")) throw new Error('Выполните npm run update');
  if (!db.get("SELECT 1 FROM schema_migrations WHERE id='016-team-meetings'")) throw new Error('Выполните npm run update');
  if (!db.get("SELECT 1 FROM schema_migrations WHERE id='015-diagram-status'")) throw new Error('Выполните npm run update');
  db.all('SELECT meeting,version,previous,status,actor,changed FROM diagram_status_log LIMIT 0');
  verifyTelemost(db);
  if (!db.get("SELECT 1 FROM schema_migrations WHERE id='014-meeting-diagrams'")) throw new Error('Выполните npm run update');
  db.all('SELECT meeting,version,client,xml,source_hash,model,origin,author,created,status,changed_by,changed_at FROM meeting_diagrams LIMIT 0');
  if (!db.get("SELECT 1 FROM schema_migrations WHERE id='012-telemost-sessions'"))
    throw new Error('Сначала выполните npm run update');
}

// Copy exactly the objects referenced by the SQLite snapshot, even during online backup.
function backupAttachments(raw, root, dir) {
  const dest = path.join(dir, 'chat-files');
  fs.mkdirSync(dest, {mode:0o700});
  if (!raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_files'").get()) return;
  const source = path.join(root, 'chat-files');
  for (const {id, size} of raw.prepare('SELECT id,size FROM chat_files').iterate()) {
    if (!/^cf_[a-f0-9]{24}$/.test(id)) throw new Error('Некорректный ID вложения');
    const file = path.join(source, id);
    const target = path.join(dest, id);
    if (!fs.lstatSync(source).isDirectory() || !fs.lstatSync(file).isFile())
      throw new Error('Неверный путь вложения');
    const bytes = fs.readFileSync(file);
    if (bytes.length !== size) throw new Error('Неверный размер вложения');
    fs.writeFileSync(target, bytes, {flag:'wx', mode:0o600});
    if (!fs.readFileSync(target).equals(bytes)) throw new Error('Ошибка копирования вложения');
  }
}

async function update(backupOnly) {
  const runtime = require('./runtime.cjs');
  const cfg = existingConfig(backupOnly);
  const file = path.resolve(cfg.databasePath);
  const identity = runtime.target(cfg);
  if (!backupOnly) await runtime.stopped(cfg);
  console.log('БД:', file);
  const source = new DatabaseSync(file, {readOnly:true});
  try {
    checkSource(source);
    if (typeof backup !== 'function') throw new Error('Для резервирования используйте Node.js 24');
    const dir = fs.mkdtempSync(path.join(path.dirname(file), 'crm-backup-'));
    const snapshot = path.join(dir, 'crm.sqlite');
    fs.writeFileSync(path.join(dir, '.env'), fs.readFileSync('.env'), {mode:0o600});
    await backup(source, snapshot);
    const copy = new DatabaseSync(snapshot, {readOnly:true});
    try {
      checkIntegrity(copy);
      checkSource(copy);
      backupAttachments(copy, path.dirname(file), dir);
    } finally { copy.close(); }
    fs.writeFileSync(path.join(dir, 'READY'), new Date().toISOString());
    console.log('Проверенная копия:', dir);
  } finally { source.close(); }
  if (backupOnly) return;
  if (runtime.target(cfg) !== identity) throw new Error('Файл БД изменился во время резервирования');
  const db = openDatabase(file);
  try {
    db.transaction(() => {
      checkSource(db.raw);
      applyMigrations(db);
      checkReady(db);
      checkIntegrity(db.raw);
    });
    runtime.save({identity, host:cfg.host, port:cfg.port});
    console.log('Готово: 018-team-recording-notice');
  } finally { db.close(); }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--backup-only'))
    throw new Error('Ожидается npm run update [-- --backup-only]');
  update(args.length === 1).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = {existingConfig, checkReady};
