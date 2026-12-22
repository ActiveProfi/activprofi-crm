const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {HttpError} = require('./errors.cjs');
const {M, Inbox} = require('./models.cjs');
const store = require('./store.cjs');
const {upgradeInPlace} = require('./guard.cjs');

const MAX_BYTES = 15 * 1024 * 1024;
const ALLOWED_SCOPES = new Set(['discussion', 'project-client', 'inbox', 'telegram']);
const BLOCKED_EXT = new Set(['.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.pif', '.vbs', '.js', '.jse', '.sh', '.ps1']);

const tempDirs = new WeakMap();

function filesDir(db, databasePath) {
  if (databasePath && databasePath !== ':memory:') {
    const dir = path.join(path.dirname(databasePath), 'chat-files');
    fs.mkdirSync(dir, {recursive: true, mode: 0o700});
    return dir;
  }
  let dir = tempDirs.get(db);
  if (!dir) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-chat-files-'));
    tempDirs.set(db, dir);
  }
  return dir;
}

function cleanFileName(raw) {
  let name = path.posix.basename(String(raw || '').replace(/\\/g, '/')).replace(/[\x00-\x1f\x7f]/g, '').trim();
  name = name.replace(/[/\\:"*?<>|]+/g, '_').replace(/^\.+/, '');
  if (!name) name = 'file';
  if (name.length > 180) {
    const ext = path.extname(name).slice(0, 20);
    name = name.slice(0, 180 - ext.length) + ext;
  }
  return name;
}

function assertSafeExtension(name) {
  const ext = path.extname(name).toLowerCase();
  if (ext && BLOCKED_EXT.has(ext)) {
    throw new HttpError(400, 'Файлы этого типа (' + ext + ') загружать нельзя');
  }
}

function cleanMime(raw) {
  const value = String(raw || '').split(';')[0].trim().toLowerCase();
  if (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(value)) return value;
  return 'application/octet-stream';
}

function canAccessScope(db, user, scope, refId, ctx = {}) {
  const state = store.load(db);
  upgradeInPlace(state);
  const actor = state.users.find(item => item.id === user.id);
  if (!actor || actor.active === false || actor.accountDisabled) return false;
  if (scope === 'discussion') {
    const project = state.projects.find(item => item.id === refId);
    return Boolean(project && require('./project-chat.cjs').discussionAccess(db, state, actor, project));
  }
  if (scope === 'project-client') {
    const project = state.projects.find(item => item.id === refId);
    return Boolean(project && require('./project-chat.cjs').clientRights(state, actor, project).see);
  }
  if (scope === 'inbox') {
    Inbox.upgrade(state);
    const conv = (state.conversations || []).find(item => item.id === refId);
    if (conv) return Inbox.canRead(state, actor, conv);
    const client = (state.clients || []).find(item => item.id === refId);
    if (client) return Inbox.canClient(state, actor, client);
    return false;
  }
  if (scope === 'telegram') {
    const bot = ctx.telegram;
    if (!bot || typeof bot.canSee !== 'function') return false;
    return bot.canSee(actor, refId);
  }
  return false;
}

function safePath(dir, id) {
  if (!/^cf_[a-f0-9]{24}$/.test(String(id || ''))) throw new HttpError(400, 'Некорректный идентификатор файла');
  const full = path.resolve(dir, id);
  const root = path.resolve(dir) + path.sep;
  if (!full.startsWith(root)) throw new HttpError(400, 'Некорректный путь файла');
  return full;
}

function upload(db, databasePath, user, body, ctx = {}) {
  const scope = String(body?.scope || '').trim();
  const refId = String(body?.refId || '').trim();
  if (!ALLOWED_SCOPES.has(scope)) throw new HttpError(400, 'Некорректный раздел для файла');
  if (!refId || refId.length > 160) throw new HttpError(400, 'Не указан чат для файла');
  if (!canAccessScope(db, user, scope, refId, ctx)) throw new HttpError(403, 'Нет доступа к этому чату');

  const name = cleanFileName(body?.name);
  assertSafeExtension(name);
  const mime = cleanMime(body?.mime);

  const rawData = String(body?.dataBase64 || '');
  if (!rawData) throw new HttpError(400, 'Файл пустой');
  const comma = rawData.indexOf(',');
  const b64 = rawData.startsWith('data:') && comma >= 0 ? rawData.slice(comma + 1) : rawData;
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length) throw new HttpError(400, 'Файл пустой');
  if (bytes.length > MAX_BYTES) throw new HttpError(413, 'Файл больше 15 МБ');

  const id = 'cf_' + crypto.randomBytes(12).toString('hex');
  const dir = filesDir(db, databasePath);
  const target = safePath(dir, id);
  fs.writeFileSync(target, bytes, {mode: 0o600});

  const now = new Date().toISOString();
  db.run(
    'INSERT INTO chat_files (id, scope, ref_id, message_id, name, mime, size, uploaded_by, created_at) VALUES (?, ?, ?, \'\', ?, ?, ?, ?, ?)',
    id, scope, refId, name, mime, bytes.length, user.id, now,
  );
  return {id, name, mime, size: bytes.length, url: '/api/chat-files/' + id};
}

function getRecord(db, id) {
  if (!/^cf_[a-f0-9]{24}$/.test(String(id || ''))) return null;
  return db.get('SELECT * FROM chat_files WHERE id = ?', id) || null;
}

function readBytes(db, databasePath, id) {
  const row = getRecord(db, id);
  if (!row) return null;
  const dir = filesDir(db, databasePath);
  const target = safePath(dir, row.id);
  if (!fs.existsSync(target)) return null;
  const bytes = fs.readFileSync(target);
  return {
    id: row.id,
    scope: row.scope,
    refId: row.ref_id,
    name: row.name,
    mime: row.mime,
    size: row.size,
    url: '/api/chat-files/' + row.id,
    bytes,
  };
}

function download(db, databasePath, user, id, ctx = {}) {
  const row = getRecord(db, id);
  if (!row) throw new HttpError(404, 'Файл не найден');
  if (!canAccessScope(db, user, row.scope, row.ref_id, ctx)) {
    throw new HttpError(403, 'Нет доступа к файлу');
  }
  const file = readBytes(db, databasePath, id);
  if (!file) throw new HttpError(404, 'Файл не найден на диске');
  return file;
}

function deleteFile(db, databasePath, id) {
  if (!/^cf_[a-f0-9]{24}$/.test(String(id || ''))) return;
  try {
    const dir = filesDir(db, databasePath);
    const target = safePath(dir, id);
    if (fs.existsSync(target)) fs.unlinkSync(target);
  } catch { /* ignore */ }
  db.run('DELETE FROM chat_files WHERE id = ?', id);
}

function contentDisposition(name) {
  const ascii = String(name || 'file').replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(String(name || 'file')).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii || 'file'}"; filename*=UTF-8''${encoded}`;
}

module.exports = {
  MAX_BYTES,
  cleanFileName,
  upload,
  getRecord,
  readBytes,
  download,
  deleteFile,
  contentDisposition,
  canAccessScope,
};
