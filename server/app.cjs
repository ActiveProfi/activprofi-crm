const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {config} = require('./config.cjs');
const {openDatabase, migrate} = require('./db.cjs');
const store = require('./store.cjs');
const {hashPassword, verifyPassword} = require('./passwords.cjs');
const {HttpError, domainError} = require('./errors.cjs');
const {workspacePayload, mergeWorkspace, saveRecords} = require('./guard.cjs');
const {M} = require('./models.cjs');
const service = require('./service.cjs');
const {ensureBoot} = require('./bootstrap.cjs');
const {createTelegram} = require('./telegram.cjs');
const {mailSettings, createSmtp} = require('./mail.cjs');
const outbound = require('./outbound.cjs');
const {createSipuni} = require('./sipuni.cjs');
const {createRadist} = require('./radist.cjs');
const kp = require('./kp.cjs');
const kpAgent = require('./kp-agent.cjs');
const kpInputs = require('./kp-inputs.cjs');
const pitch = require('./pitch.cjs');
const {assertExposure, clientIp, cookieIsSecure} = require('./exposure.cjs');
const {createLoginGuard, LOCK_MESSAGE} = require('./login-guard.cjs');
const notify = require('./notify.cjs');
const presale = require('./presale.cjs');
const telemostMaterials = require('./telemost-materials.cjs');
const telemost = require('./telemost.cjs');
const projectChat = require('./project-chat.cjs');
const chatFiles = require('./chat-files.cjs');
const tgGroup = require('./tg-group.cjs');
const employees = require('./employees.cjs');
const {imapSettings, createMailInbox} = require('./imap.cjs');

const telegramByDb = new WeakMap();
const sipuniByDb = new WeakMap();
const inboxByDb = new WeakMap();
const radistByDb = new WeakMap();

function getRadist(db, cfg) {
  let instance = radistByDb.get(db);
  if (!instance) {
    instance = createRadist({
      db,
      M,
      ...(cfg?.radist || {}),
      fetchImpl: cfg?.radistFetch,
    });
    radistByDb.set(db, instance);
  }
  return instance;
}

function presaleCtx(db, cfg) {
  return {databasePath: cfg.databasePath,
    mailConfigured: currentMailer(cfg).settings.configured,
    inbox: inboxByDb.get(db),
    telemostToken: cfg.telemostToken || '',
    telemostFetch: cfg.telemostFetch,
    telemostCohosts: cfg.telemostCohosts,
    telegram: telegramByDb.get(db),
    cfg,
  };
}

function currentMailer(cfg) {
  if (cfg.mailer) return cfg.mailer;
  const smtp = cfg.smtp || {};
  return createSmtp({settings: mailSettings({
    SMTP_HOST: smtp.host || '',
    SMTP_PORT: smtp.port || '',
    SMTP_SECURE: smtp.secure || '',
    SMTP_USER: smtp.user || '',
    SMTP_PASS: smtp.pass || '',
    SMTP_FROM: smtp.from || '',
    SMTP_FROM_NAME: smtp.fromName || '',
  })});
}

const root = path.join(__dirname, '..', 'variant-b');
const types = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon'};
const loginGuard = createLoginGuard();
let dummyHash = '';

function cookie(token, cfg, clear = false, secure = false) {
  const parts = [`ap_session=${clear ? '' : encodeURIComponent(token)}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${clear ? 0 : cfg.sessionDays * 86400}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

function integrationKey(db, req, scope) {
  const header = req.headers['x-api-key'] || '';
  const bearer = String(req.headers.authorization || '').startsWith('Bearer ') ? String(req.headers.authorization).slice(7).trim() : '';
  const key = service.findIntegrationKey(db, header || bearer);
  if (!key) throw new HttpError(401, 'Неверный ключ интеграции');
  req.auditActor = 'key:' + key.id;
  if (key.scope !== scope) throw new HttpError(403, scope === 'export:read' ? 'Этим ключом нельзя забирать выборки' : 'Этим ключом нельзя принимать лиды');
  return key;
}

function sendExport(res, exported) {
  res.audit.format = exported.kind;
  res.audit.rows = exported.kind === 'json' ? exported.body.rows.length : exported.count;
  if (exported.kind === 'json') return send(res, 200, exported.body);
  const body = Buffer.from(exported.body, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Length': body.length,
    'Content-Disposition': `attachment; filename="${exported.filename || 'export.csv'}"`,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function send(res, status, body, extra = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra});
  res.end(payload);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, 'Слишком большой запрос'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readSipuniEvent(req, url) {
  const fields = Object.fromEntries(url.searchParams);
  if ((req.method || 'GET') === 'GET') return fields;
  const raw = await readBody(req, 64 * 1024);
  if (!raw.length) return fields;
  const type = String(req.headers['content-type'] || '');
  let body = {};
  if (type.includes('application/json')) {
    try { body = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'Некорректный JSON'); }
  } else body = Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
  return {...fields, ...body};
}

// References without the usual id / *Id / *Ids suffix, including board links.
const referenceFields = new Set([
  'project', 'members', 'group', 'from', 'to', 'actor', 'author', 'by',
  'createdBy', 'updatedBy', 'assignedBy', 'readBy', 'devStage', 'timesheetRemove',
]);

function checkIdentifiers(body) {
  const pending = [{item: body, reference: false}];
  while (pending.length) {
    const {item, reference} = pending.pop();
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item)) {
      for (const value of item) {
        if (reference) checkIdentifier(value);
        if (value && typeof value === 'object') pending.push({item: value, reference});
      }
      continue;
    }
    for (const key of Object.keys(item)) {
      const value = item[key];
      checkIdentifier(key);
      const isReference = /^(?:id|ids)$|(?:Id|_id)s?$/.test(key) || referenceFields.has(key);
      if (isReference) checkIdentifier(value);
      if (value && typeof value === 'object') pending.push({item: value, reference: isReference});
    }
  }
}

function checkIdentifier(value) {
  if (typeof value === 'string' && value.includes('\0')) throw new HttpError(400, 'Недопустимый символ в идентификаторе');
}

async function readJson(req, limit = 32 * 1024 * 1024) {
  const raw = await readBody(req, limit);
  if (!raw.length) return {};
  let body;
  try { body = JSON.parse(raw.toString('utf8')); }
  catch { throw new HttpError(400, 'Некорректный JSON'); }
  // JSON can only contain a NUL in escaped form. Skip the walk for ordinary requests.
  if (raw.includes('\\u0000')) checkIdentifiers(body);
  return body;
}

function assertBrowser(req) {
  if (req.headers['x-requested-with'] !== 'ActivProfi') throw new HttpError(403, 'Запрос отклонён');
  const origin = req.headers.origin;
  if (!origin) return;
  let host = '';
  try { host = new URL(origin).host; } catch { throw new HttpError(403, 'Запрос отклонён'); }
  if (host !== req.headers.host) throw new HttpError(403, 'Запрос отклонён');
}

function auth(db, req) {
  const session = store.readSession(db, readCookie(req, 'ap_session'));
  if (!session) return null;
  session.user.sessionHash = session.tokenHash;
  req.auditActor = 'user:' + session.user.id;
  return session;
}

function requireUser(db, req, {allowTemporaryPassword = false} = {}) {
  const session = auth(db, req);
  if (!session) throw new HttpError(401, 'Нужно войти');
  if (!allowTemporaryPassword && session.user.mustChangePassword === true) {
    throw new HttpError(403, 'Сначала смените временный пароль');
  }
  return session;
}

async function editWorkspace(db, session, mutate, audit) {
  const current = workspacePayload(db, session.user);
  const draft = structuredClone(current.state);
  const result = mutate(draft) || {};
  const saved = mergeWorkspace(db, () => session.user, current.revision, draft, audit);
  return {...saved, ...result};
}

function visible(db, user) {
  return workspacePayload(db, user).state;
}

function staticPath(urlPath) {
  let pathname = '/';
  try { pathname = decodeURIComponent(new URL(urlPath, 'http://localhost').pathname); }
  catch { return null; }
  const file = path.resolve(root, '.' + pathname);
  const target = file === root ? path.join(root, 'index.html') : file;
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
  if (!types[path.extname(target)]) return null;
  return target;
}

function fileEtag(data) {
  return '"' + crypto.createHash('sha1').update(data).digest('hex') + '"';
}

function etagMatches(header, etag) {
  return String(header || '').split(',').some(part => {
    const token = part.trim();
    return token === '*' || token === etag || token === 'W/' + etag;
  });
}

async function route(req, res, db, cfg) {
  const url = new URL(req.url, 'http://localhost');
  const method = req.method || 'GET';
  const pathname = url.pathname;
  const api = pathname === '/api' || pathname.startsWith('/api/');
  if (api) {
    const operation = pathname.match(/^\/api\/(auth\/(?:login|logout|password)|employees\/access|migration\/(?:import|export)|integration-keys|integrations\/(?:export|selections))(?:\/|$)/)?.[1];
    const audit = res.audit = {requestId: crypto.randomUUID()};
    res.setHeader('X-Request-Id', audit.requestId);
    res.once('finish', () => {
      const status = res.statusCode;
      const permissions = status < 400 && (audit.roles || audit.users);
      if (!operation && !permissions && ![401, 403, 429].includes(status) && !res.storageFailure) return;
      try {
        const digest = value => value && crypto.createHash('sha256').update(value).digest('hex');
        console.info(JSON.stringify({at: new Date().toISOString(), event: operation || (permissions ? 'permissions' : 'api'),
          method, status, requestId: audit.requestId, actor: digest(req.auditActor),
          source: digest(clientIp(req, cfg)), ...(status < 400 && audit),
          ...(res.storageFailure && {cause: 'sqlite'})}));
      } catch {
        // A logging failure must not terminate the HTTP process after a completed operation.
      }
    });
  }
  if (api && pathname.includes('%00')) throw new HttpError(400, 'Недопустимый символ в идентификаторе');

  // Форма входа без скрипта не должна разбирать пароль и ставить куку. Просто вернуть на главную.
  if (method === 'POST' && !api) {
    res.writeHead(303, {Location: '/', 'Cache-Control': 'no-store', 'Content-Length': 0});
    res.end();
    req.resume();
    return;
  }

  if (pathname === '/api/health' && method === 'GET') {
    if (cfg.instance) res.setHeader('X-CRM-Instance', cfg.instance);
    return send(res, 200, {ok: true});
  }

  if (pathname === '/api/integrations/leads' && method === 'POST') {
    const header = req.headers['x-api-key'] || '';
    const bearer = String(req.headers.authorization || '').startsWith('Bearer ') ? String(req.headers.authorization).slice(7).trim() : '';
    integrationKey(db, req, 'leads:write');
    const body = await readJson(req);
    const key = service.findIntegrationKey(db, header || bearer);
    return send(res, 200, service.ingestLeads(db, key, body, cfg));
  }

  const selectionExport = pathname.match(/^\/api\/integrations\/selections\/([^/]+)(?:\/(ack))?$/);
  if (pathname === '/api/integrations/selections' && method === 'GET') {
    integrationKey(db, req, 'export:read');
    return send(res, 200, {selections: service.istok.listNewSelections(db, url.searchParams.get('status') || 'new')});
  }
  if (pathname === '/api/integrations/export' && method === 'GET') {
    integrationKey(db, req, 'export:read');
    return sendExport(res, service.istok.filteredExport(db, Object.fromEntries(url.searchParams)));
  }
  if (selectionExport && !selectionExport[2] && method === 'GET') {
    integrationKey(db, req, 'export:read');
    return sendExport(res, service.istok.selectionExport(db, decodeURIComponent(selectionExport[1]), url.searchParams.get('format') || 'csv'));
  }
  if (selectionExport && selectionExport[2] === 'ack' && method === 'POST') {
    integrationKey(db, req, 'export:read');
    return send(res, 200, service.istok.ackSelection(db, decodeURIComponent(selectionExport[1])));
  }

  if (pathname === '/api/sipuni/event' && (method === 'GET' || method === 'POST')) {
    const sipuni = sipuniByDb.get(db);
    const fields = await readSipuniEvent(req, url);
    checkIdentifiers(fields);
    const result = sipuni.ingest(fields);
    return send(res, result.status || 200, {success: result.success === true});
  }
  const radistWebhook = pathname.match(/^\/api\/radist\/webhook\/([^/]+)$/);
  if (radistWebhook && method === 'POST') {
    const body = await readJson(req, 512 * 1024);
    const secretFromUrl = decodeURIComponent(radistWebhook[1]);
    const headerSecret = String(req.headers['x-radist-webhook-secret'] || '');
    return send(res, 200, getRadist(db, cfg).handleWebhook(secretFromUrl, headerSecret, body));
  }

  if (pathname.startsWith('/api/') && method !== 'GET' && method !== 'HEAD') assertBrowser(req);

  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readJson(req, 32 * 1024);
    const login = String(body.login || '').trim().toLowerCase();
    const ip = clientIp(req, cfg);
    if (loginGuard.status(ip, login).locked) throw new HttpError(429, LOCK_MESSAGE);
    const found = store.findUserByLogin(db, login);
    const hash = found?.password_hash || (dummyHash ||= hashPassword('not-a-real-password'));
    const ok = verifyPassword(body.password || '', hash) && found && !found.user.accountDisabled;
    // A separate CLI process can reset credentials while scrypt is running.
    const session = ok && db.transaction(() => {
      const current = store.findUserByLogin(db, login);
      if (!current || current.id !== found.id || current.password_hash !== hash || current.user.accountDisabled) {
        return null;
      }
      db.run('DELETE FROM sessions WHERE expires_at <= ?', new Date().toISOString());
      const token = store.createSession(db, current.id, cfg.sessionDays);
      return {token, user: store.publicUser(current.user)};
    });
    if (!session) {
      loginGuard.fail(ip, login);
      throw new HttpError(401, 'Неверный логин или пароль');
    }
    loginGuard.success(login);
    req.auditActor = 'user:' + found.id;
    try { employees.markLogin(db, found.id); } catch { /* список сотрудников не должен мешать входу */ }
    return send(res, 200, {user: session.user}, {'Set-Cookie': cookie(session.token, cfg, false, cookieIsSecure(req, cfg))});
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    store.deleteSession(db, readCookie(req, 'ap_session'));
    return send(res, 200, {ok: true}, {'Set-Cookie': cookie('', cfg, true, cookieIsSecure(req, cfg))});
  }

  if (pathname === '/api/auth/password' && method === 'POST') {
    requireUser(db, req, {allowTemporaryPassword: true});
    const body = await readJson(req, 32 * 1024);
    const next = String(body.password || '');
    const current = String(body.currentPassword || '');
    if (next.length < 8) throw new HttpError(400, 'Новый пароль — не короче 8 символов');
    if (next === current) throw new HttpError(400, 'Новый пароль должен отличаться от текущего');
    const saved = db.transaction(() => {
      const session = requireUser(db, req, {allowTemporaryPassword: true});
      const state = store.load(db);
      const actor = state.users.find(item => item.id === session.user.id);
      if (!actor) throw new HttpError(401, 'Нужно войти');
      const row = store.findUserByLogin(db, actor.login);
      if (!row || !verifyPassword(current, row.password_hash)) throw new HttpError(400, 'Текущий пароль не подошёл');
      actor.mustChangePassword = false;
      store.save(db, state, {passwords: {[actor.id]: hashPassword(next)}, dropSessionsFor: [actor.id], keepSession: session.user.sessionHash, keepUserId: actor.id});
      store.bump(db);
      return store.publicUser(actor);
    });
    return send(res, 200, {user: saved});
  }

  if (pathname === '/api/auth/me' && method === 'GET') {
    const session = requireUser(db, req, {allowTemporaryPassword: true});
    return send(res, 200, {user: store.publicUser(session.user)});
  }

  if (pathname === '/api/workspace' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, {...workspacePayload(db, session.user), telemostConfigured: Boolean(cfg.telemostToken)});
  }

  if (pathname === '/api/records' && method === 'POST') {
    requireUser(db, req);
    const body = await readJson(req);
    return send(res, 200, saveRecords(db, () => requireUser(db, req).user, body.items));
  }

  if (pathname === '/api/workspace' && method === 'PUT') {
    requireUser(db, req);
    const body = await readJson(req);
    if (!body.state || typeof body.state !== 'object') throw new HttpError(400, 'Нет данных для сохранения');
    return send(res, 200, mergeWorkspace(db, () => requireUser(db, req).user, body.revision, body.state, res.audit));
  }

  if (pathname === '/api/employees/access' && method === 'POST') {
    const {id, accountDisabled, revision} = await readJson(req, 4096);
    const result = db.transaction(() => {
      const {user} = requireUser(db, req);
      if (user.role !== 'admin') throw new HttpError(403, 'Доступ изменяет только администратор');
      if (typeof id !== 'string' || typeof accountDisabled !== 'boolean') throw new HttpError(400, 'Некорректный статус доступа');
      if (revision !== store.revision(db)) throw new HttpError(409, 'Данные изменились. Обновите страницу.');
      const row = db.get('SELECT data FROM users WHERE id = ?', id);
      if (!row) throw new HttpError(404, 'Сотрудник не найден');
      const target = JSON.parse(row.data);
      if (accountDisabled && target.role === 'admin' &&
          !store.load(db).users.some(other => other.id !== id && other.role === 'admin' && !other.accountDisabled)) {
        throw new HttpError(403, 'Нельзя заблокировать последнего доступного администратора');
      }
      if ((target.accountDisabled ?? false) === accountDisabled) return {revision};
      target.accountDisabled = accountDisabled;
      db.run('UPDATE users SET data = ? WHERE id = ?', JSON.stringify(target), id);
      db.run('DELETE FROM sessions WHERE user_id = ?', id);
      const event = {actor: user.id, id, type: accountDisabled ? 'account-disabled' : 'account-enabled', at: new Date().toISOString()};
      db.run('INSERT INTO permission_audit (data) VALUES (?)', JSON.stringify(event));
      return {revision: store.bump(db)};
    });
    return send(res, 200, result);
  }

  if (pathname === '/api/employees' && method === 'GET') {
    const session = requireUser(db, req);
    if (session.user.role !== 'admin') throw new HttpError(403, 'Список сотрудников видит только администратор');
    return send(res, 200, {employees: employees.listEmployees(db, store.load(db))});
  }

  if (pathname === '/api/users' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, {users: visible(db, session.user).users});
  }

  if (pathname === '/api/users' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 64 * 1024);
    const saved = await editWorkspace(db, session, draft => {
      draft.users.push({id: crypto.randomUUID(), name: body.name, login: body.login, password: body.password, role: body.role || 'sales', active: body.active !== false, permissionOverrides: body.permissionOverrides || {}, permissionsUntil: body.permissionsUntil || '', assignmentCategory: body.assignmentCategory || ''});
    }, res.audit);
    return send(res, 201, saved);
  }

  if (pathname === '/api/clients' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, {clients: visible(db, session.user).clients});
  }

  const clientMatch = pathname.match(/^\/api\/clients\/([^/]+)$/);
  if (clientMatch && method === 'GET') {
    const session = requireUser(db, req);
    const client = visible(db, session.user).clients.find(item => item.id === decodeURIComponent(clientMatch[1]));
    if (!client) throw new HttpError(404, 'Клиент не найден');
    return send(res, 200, {client});
  }
  if (clientMatch && method === 'PATCH') {
    const session = requireUser(db, req);
    const body = await readJson(req);
    const id = decodeURIComponent(clientMatch[1]);
    const saved = await editWorkspace(db, session, draft => {
      const client = draft.clients.find(item => item.id === id);
      if (!client) throw new HttpError(404, 'Клиент не найден');
      Object.assign(client, body, {id});
      return {client};
    });
    return send(res, 200, saved);
  }
  if (pathname === '/api/clients' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req);
    const id = crypto.randomUUID();
    const saved = await editWorkspace(db, session, draft => {
      const pipeline = draft.pipelines.find(item => item.id === (body.pipelineId || draft.pipelines[0]?.id)) || draft.pipelines[0];
      draft.clients.push({notes: [], stageHistory: [], ...body, id, pipelineId: body.pipelineId || pipeline?.id, stageId: body.stageId || pipeline?.stages?.[0]?.id, ownerId: body.ownerId || ''});
      return {id};
    });
    return send(res, 201, saved);
  }

  if (pathname === '/api/lead-batches' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, {leadBatches: visible(db, session.user).leadBatches});
  }
  if (pathname === '/api/leads/reactivate' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, service.reactivateLeads(db, session.user, await readJson(req)));
  }
  if (pathname === '/api/lead-batches/import' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 201, service.importLeads(db, session.user, await readJson(req)));
  }
  const batchAction = pathname.match(/^\/api\/lead-batches\/([^/]+)\/(distribute|promote|group|regroup|archive|restore)$/);
  if (batchAction && method === 'POST') {
    const session = requireUser(db, req);
    const id = decodeURIComponent(batchAction[1]);
    const body = await readJson(req);
    const action = batchAction[2];
    const result = action === 'distribute' ? service.distributeBatch(db, session.user, id, body) : action === 'promote' ? service.promoteBatch(db, session.user, id, body) : action === 'archive' ? service.archiveBatch(db, session.user, id) : action === 'restore' ? service.restoreBatch(db, session.user, id, body) : action === 'regroup' ? service.regroupBatch(db, session.user, id, body) : service.groupBatch(db, session.user, id, body);
    return send(res, 200, result);
  }

  if (pathname === '/api/pipelines' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, {pipelines: visible(db, session.user).pipelines});
  }
  if (pathname === '/api/pipelines' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 64 * 1024);
    const saved = await editWorkspace(db, session, draft => {
      draft.pipelines.push({id: crypto.randomUUID(), name: body.name, stages: [{id: crypto.randomUUID(), name: 'Новый', kind: 'open'}]});
    });
    return send(res, 201, saved);
  }

  if (pathname === '/api/projects' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, {projects: visible(db, session.user).projects});
  }
  const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (projectMatch && method === 'GET') {
    const session = requireUser(db, req);
    const project = visible(db, session.user).projects.find(item => item.id === decodeURIComponent(projectMatch[1]));
    if (!project) throw new HttpError(404, 'Проект не найден');
    return send(res, 200, {project});
  }
  if (pathname === '/api/projects' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req);
    const saved = await editWorkspace(db, session, draft => {
      draft.projects.push({recipients: [], board: {notes: [], links: [], comments: []}, mockup: {name: '', data: ''}, members: [], status: 'Проектирование', type: 'crm', ...body, id: crypto.randomUUID()});
    });
    return send(res, 201, saved);
  }
  if (projectMatch && method === 'PATCH') {
    const session = requireUser(db, req);
    const body = await readJson(req);
    const id = decodeURIComponent(projectMatch[1]);
    const saved = await editWorkspace(db, session, draft => {
      const project = draft.projects.find(item => item.id === id);
      if (!project) throw new HttpError(404, 'Проект не найден');
      Object.assign(project, body, {id});
    });
    return send(res, 200, saved);
  }

  if (pathname === '/api/tasks' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, {tasks: visible(db, session.user).tasks});
  }
  const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (taskMatch && method === 'GET') {
    const session = requireUser(db, req);
    const task = visible(db, session.user).tasks.find(item => item.id === decodeURIComponent(taskMatch[1]));
    if (!task) throw new HttpError(404, 'Задача не найдена');
    return send(res, 200, {task});
  }
  if (pathname === '/api/tasks' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req);
    const saved = await editWorkspace(db, session, draft => {
      draft.tasks.push({type: 'work', estimate: 1, remaining: 1, assigneeId: '', ...body, id: crypto.randomUUID()});
    });
    return send(res, 201, saved);
  }
  if (taskMatch && method === 'PATCH') {
    const session = requireUser(db, req);
    const body = await readJson(req);
    const id = decodeURIComponent(taskMatch[1]);
    const saved = await editWorkspace(db, session, draft => {
      const task = draft.tasks.find(item => item.id === id);
      if (!task) throw new HttpError(404, 'Задача не найдена');
      draft.tasks[draft.tasks.indexOf(task)] = {...task, ...body, id};
    });
    return send(res, 200, saved);
  }

  if (pathname === '/api/materials' && method === 'GET') {
    const session = requireUser(db, req);
    const projectId = url.searchParams.get('projectId');
    let materials = visible(db, session.user).materials;
    if (projectId) materials = materials.filter(item => item.projectId === projectId);
    return send(res, 200, {materials});
  }
  if (pathname === '/api/materials' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req);
    const saved = await editWorkspace(db, session, draft => {
      draft.materials.push({...body, id: crypto.randomUUID(), createdBy: session.user.id, createdAt: M.today()});
    });
    return send(res, 201, saved);
  }

  if (pathname === '/api/messages' && method === 'GET') {
    const session = requireUser(db, req);
    const projectId = url.searchParams.get('projectId');
    let messages = visible(db, session.user).messages;
    if (projectId) messages = messages.filter(item => item.projectId === projectId);
    return send(res, 200, {messages});
  }
  if (pathname === '/api/messages' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req);
    const saved = await editWorkspace(db, session, draft => {
      draft.messages.push({...body, id: crypto.randomUUID(), from: session.user.id, at: new Date().toISOString()});
    });
    return send(res, 201, saved);
  }

  const fileMatch = pathname.match(/^\/api\/files\/([^/]+)$/);
  if (fileMatch && method === 'PUT') {
    const session = requireUser(db, req);
    const id = decodeURIComponent(fileMatch[1]);
    if (!/^[A-Za-z0-9._-]{8,80}$/.test(id)) throw new HttpError(400, 'Некорректный идентификатор файла');
    const projectId = String(req.headers['x-project-id'] || '');
    if (!projectId) throw new HttpError(400, 'Не указан проект');
    const checkAccess = user => {
      const state = store.load(db);
      const actor = state.users.find(item => item.id === user.id);
      if (!actor || !M.canProject(state, actor, projectId)) throw new HttpError(403, 'Нет доступа к файлу проекта');
    };
    checkAccess(session.user);
    const bytes = await readBody(req, 20 * 1024 * 1024);
    if (!bytes.length) throw new HttpError(400, 'Пустой файл');
    let name = 'file';
    try { name = decodeURIComponent(String(req.headers['x-file-name'] || 'file')); } catch { name = 'file'; }
    name = path.basename(name).slice(0, 180) || 'file';
    db.transaction(() => {
      const {user} = requireUser(db, req);
      checkAccess(user);
      const saved = store.putFile(db, {
        id, projectId, name, mime: String(req.headers['content-type'] || 'application/octet-stream').slice(0, 120),
        bytes, createdBy: user.id, createdAt: new Date().toISOString(),
      });
      if (!saved) throw new HttpError(403, 'Нет доступа к файлу проекта');
    });
    return send(res, 201, {id, name});
  }
  if (fileMatch && method === 'GET') {
    const session = requireUser(db, req);
    const file = store.getFile(db, decodeURIComponent(fileMatch[1]));
    if (!file) throw new HttpError(404, 'Файл не найден');
    const state = store.load(db);
    const actor = state.users.find(item => item.id === session.user.id);
    if (!M.canProject(state, actor, file.project_id)) throw new HttpError(403, 'Нет доступа к файлу проекта');
    res.writeHead(200, {'Content-Type': file.mime || 'application/octet-stream', 'Content-Length': file.bytes.length, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'});
    return res.end(file.bytes);
  }

  if (pathname === '/api/integration-keys' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, {keys: service.listIntegrationKeys(db, session.user)});
  }
  if (pathname === '/api/integration-keys' && method === 'POST') {
    requireUser(db, req);
    const body = await readJson(req, 32 * 1024);
    const key = db.transaction(() => service.createIntegrationKey(db, requireUser(db, req).user, body.name, body.scope));
    return send(res, 201, key);
  }
  const keyMatch = pathname.match(/^\/api\/integration-keys\/([^/]+)$/);
  if (keyMatch && method === 'DELETE') {
    const session = requireUser(db, req);
    return send(res, 200, service.revokeIntegrationKey(db, session.user, decodeURIComponent(keyMatch[1])));
  }

  if (pathname === '/api/notifications' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, notify.list(db, session.user.id));
  }
  if (pathname === '/api/notifications/read' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, notify.markRead(db, session.user.id, await readJson(req, 8 * 1024)));
  }
  if (pathname === '/api/notifications/telegram' && method === 'POST') {
    const session = requireUser(db, req);
    const bot = telegramByDb.get(db);
    const code = notify.issueCode(db, session.user.id);
    return send(res, 200, notify.linkStatus(db, session.user.id, bot?.botUsername?.() || '', code));
  }
  if (pathname === '/api/tasks/time' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, service.logTime(db, session.user, await readJson(req, 16 * 1024)));
  }
  if (pathname === '/api/mailing-selections/preview' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, service.istok.previewSelection(db, session.user, await readJson(req, 16 * 1024)));
  }
  if (pathname === '/api/mailing-selections' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, {selections: service.istok.listSelections(db, session.user)});
  }
  if (pathname === '/api/mailing-selections' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 64 * 1024);
    return send(res, 201, service.istok.createSelection(db, session.user, body));
  }

  if (pathname === '/api/migration/export' && method === 'GET') {
    const session = requireUser(db, req);
    const dump = service.exportDump(db, session.user);
    res.audit.clients = dump.state.clients.length;
    return send(res, 200, dump);
  }
  if (pathname === '/api/migration/import' && method === 'POST') {
    requireUser(db, req);
    const body = await readJson(req, 48 * 1024 * 1024);
    return send(res, 200, service.importDump(db, () => requireUser(db, req).user, body, res.audit));
  }

  if (pathname.startsWith('/api/telegram')) {
    const session = requireUser(db, req);
    const bot = telegramByDb.get(db);
    if (!bot) throw new HttpError(500, 'Telegram не запущен');
    if (pathname === '/api/telegram/files' || pathname.startsWith('/api/telegram/files/')) {
      const id = decodeURIComponent(pathname.slice('/api/telegram/files/'.length));
      const file = await bot.file(session.user, id);
      const name = String(file.name || 'file').replace(/[\r\n"]/g, '_');
      res.writeHead(200, {'Content-Type': file.mime || 'application/octet-stream', 'Content-Length': file.bytes.length, 'Content-Disposition': 'attachment; filename="' + name + '"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'});
      res.end(file.bytes);
      return;
    }
    if (pathname === '/api/telegram/badge' && method === 'GET') {
      const status = bot.status(session.user);
      return send(res, 200, {unread: status.unread, byProject: status.byProject || {}, linkedProjects: status.linkedProjects || []});
    }
    if (pathname === '/api/telegram' && method === 'GET') return send(res, 200, bot.overview(session.user));
    if (pathname === '/api/telegram/token' && method === 'POST') {
      const body = await readJson(req, 16 * 1024);
      const status = db.transaction(() => bot.setToken(requireUser(db, req).user, body.token));
      return send(res, 200, status);
    }
    if (pathname === '/api/telegram/token' && method === 'DELETE') return send(res, 200, bot.setToken(session.user, ''));
    if (pathname === '/api/telegram/link' && method === 'POST') {
      const body = await readJson(req, 16 * 1024);
      return send(res, 200, {chats: bot.linkChat(session.user, body.chatId, body.scope, body.projectId, body)});
    }
    if (pathname === '/api/telegram/unlink' && method === 'POST') {
      const body = await readJson(req, 16 * 1024);
      return send(res, 200, {chats: bot.unlinkChat(session.user, body.chatId)});
    }
    if (pathname === '/api/telegram/ask' && method === 'POST') {
      const body = await readJson(req, 8 * 1024);
      return send(res, 200, bot.askLink(session.user, body.scope, body.projectId));
    }
    if (pathname === '/api/telegram/project-send' && method === 'POST') {
      const body = await readJson(req, 16 * 1024);
      return send(res, 200, await bot.sendProject(session.user, body.projectId, body.text, body.confirmTo));
    }
    if (pathname === '/api/telegram/client-send' && method === 'POST') {
      const body = await readJson(req, 32 * 1024);
      try {
        return send(res, 200, await outbound.sendTelegram(db, session.user, bot, body, {databasePath: cfg.databasePath, telegram: bot}));
      } catch (error) {
        if (error.payload) return send(res, error.status || 400, {error: error.message, ...error.payload});
        throw error;
      }
    }
    if (pathname === '/api/telegram/messages' && method === 'GET') return send(res, 200, {messages: bot.messages(session.user, url.searchParams.get('chatId'))});
    if (pathname === '/api/telegram/messages' && method === 'POST') {
      const body = await readJson(req, 32 * 1024);
      let file = null;
      if (body.fileId) {
        file = chatFiles.download(db, cfg.databasePath, session.user, String(body.fileId), {telegram: bot});
        if (file.scope !== 'telegram' || String(file.refId) !== String(body.chatId)) throw new HttpError(403, 'Файл не относится к этому чату');
      }
      return send(res, 200, {messages: await bot.send(session.user, body.chatId, body.text, file ? {file} : {})});
    }
    if (pathname === '/api/telegram/read' && method === 'POST') {
      const body = await readJson(req, 8 * 1024);
      return send(res, 200, bot.markRead(session.user, body.chatId));
    }
    if (pathname === '/api/telegram/mock' && method === 'POST') {
      if (!bot.memory) throw new HttpError(404, 'Не найдено');
      if (session.user.role !== 'admin') throw new HttpError(403, 'Только администратор');
      const body = await readJson(req, 64 * 1024);
      bot.applyUpdate(body.update || body);
      return send(res, 200, {ok: true});
    }
    if (pathname === '/api/telegram/mock-sent' && method === 'GET') {
      if (!bot.memory) throw new HttpError(404, 'Не найдено');
      if (session.user.role !== 'admin') throw new HttpError(403, 'Только администратор');
      return send(res, 200, {sent: bot.memory.sent});
    }
  }

  if (pathname === '/api/kp' && method === 'GET') {
    requireUser(db, req);
    return send(res, 200, {template: kp.templateOf(db), catalogue: kp.catalogueOf(db), positions: kpAgent.positions()});
  }
  if (pathname === '/api/kp/template' && method === 'PUT') {
    const session = requireUser(db, req);
    return send(res, 200, kp.saveTemplate(db, session.user, await readJson(req, 64 * 1024)));
  }
  if (pathname === '/api/kp/catalogue' && method === 'PUT') {
    const session = requireUser(db, req);
    return send(res, 200, kp.saveCatalogue(db, session.user, await readJson(req, 128 * 1024)));
  }
  if (pathname === '/api/kp/preview' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, kp.preview(db, session.user, await readJson(req, 128 * 1024)));
  }
  if (pathname === '/api/kp/documents' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 512 * 1024);
    if (body.page) {
      const prepared = await kp.pagePdf(db, session.user, body);
      return send(res, 200, {...kp.saveDocument(db, session.user, body, prepared), pdfEngine: prepared.pdf.engine});
    }
    return send(res, 200, kp.saveDocument(db, session.user, body));
  }
  if (pathname === '/api/kp/page/html' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, kp.pageHtml(db, session.user, await readJson(req, 512 * 1024)));
  }
  if (pathname === '/api/kp/page/pdf' && method === 'POST') {
    const session = requireUser(db, req);
    const made = await kp.pagePdf(db, session.user, await readJson(req, 512 * 1024));
    res.writeHead(200, {'Content-Type': 'application/pdf', 'Content-Length': made.pdf.bytes.length, 'Content-Disposition': 'attachment; filename="KP-draft.pdf"', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-KP-PDF-Engine': made.pdf.engine});
    return res.end(made.pdf.bytes);
  }
  if (pathname === '/api/kp/send' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, await kp.sendProposal(db, session.user, currentMailer(cfg), await readJson(req, 64 * 1024)));
  }
  if (pathname === '/api/kp/suggest' && method === 'POST') {
    requireUser(db, req);
    return send(res, 200, kp.suggestProposal());
  }
  if (pathname === '/api/kp/inputs' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, {inputs: kpInputs.getInputs(db, session.user, url.searchParams.get('clientId'))});
  }
  if (pathname === '/api/kp/inputs' && method === 'PUT') {
    const session = requireUser(db, req);
    return send(res, 200, kpInputs.saveInputs(db, session.user, await readJson(req, 128 * 1024)));
  }
  if (pathname === '/api/kp/inputs/file' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, await kpInputs.saveFile(db, session.user, await readJson(req, 4 * 1024 * 1024)));
  }
  if (pathname === '/api/kp/agent' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 256 * 1024);
    const job = kpAgent.startJob(db, session.user, body, cfg);
    return send(res, 202, {jobId: job.id, status: 'running'});
  }
  const kpAgentJob = pathname.match(/^\/api\/kp\/agent\/([^/]+)$/);
  if (kpAgentJob && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, kpAgent.jobFor(db, session.user, decodeURIComponent(kpAgentJob[1])));
  }
  const kpFile = pathname.match(/^\/api\/kp\/files\/([^/]+)$/);
  if (kpFile && method === 'GET') {
    const session = requireUser(db, req);
    const file = kp.fileFor(db, session.user, decodeURIComponent(kpFile[1]));
    const isHtml = file.mime === 'text/html';
    res.writeHead(200, {'Content-Type': isHtml ? 'text/html; charset=utf-8' : 'application/pdf', 'Content-Length': file.bytes.length, 'Content-Disposition': 'inline; filename="' + file.name + '"', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', ...(isHtml ? {'Content-Security-Policy': "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals; default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"} : {})});
    return res.end(file.bytes);
  }

  if (pathname === '/api/pitch' && method === 'GET') {
    requireUser(db, req);
    return send(res, 200, {template: pitch.templateOf(db)});
  }
  if (pathname === '/api/pitch/template' && method === 'PUT') {
    const session = requireUser(db, req);
    return send(res, 200, pitch.saveTemplate(db, session.user, await readJson(req, 32 * 1024)));
  }
  if (pathname === '/api/pitch/preview' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, pitch.previewDeck(db, session.user, await readJson(req, 64 * 1024)));
  }
  if (pathname === '/api/pitch/documents' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, pitch.saveDeck(db, session.user, await readJson(req, 64 * 1024)));
  }
  if (pathname === '/api/pitch/send' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, await pitch.sendDeck(db, session.user, currentMailer(cfg), await readJson(req, 32 * 1024)));
  }
  if (pathname === '/api/pitch/suggest' && method === 'POST') {
    requireUser(db, req);
    return send(res, 200, pitch.suggestDeck());
  }
  const pitchFile = pathname.match(/^\/api\/pitch\/files\/([^/]+)$/);
  if (pitchFile && method === 'GET') {
    const session = requireUser(db, req);
    const file = pitch.fileFor(db, session.user, decodeURIComponent(pitchFile[1]));
    const isHtml = file.mime === 'text/html';
    res.writeHead(200, {'Content-Type': isHtml ? 'text/html; charset=utf-8' : 'application/pdf', 'Content-Length': file.bytes.length, 'Content-Disposition': 'inline; filename="' + file.name + '"', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', ...(isHtml ? {'Content-Security-Policy': "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals; default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"} : {})});
    return res.end(file.bytes);
  }
  if (pathname === '/api/payments/invoice' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, pitch.addInvoice(db, session.user, await readJson(req, 16 * 1024)));
  }
  if (pathname === '/api/payments' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, pitch.addPayment(db, session.user, await readJson(req, 16 * 1024)));
  }

  if (pathname === '/api/mail' && method === 'GET') {
    requireUser(db, req);
    const settings = currentMailer(cfg).settings;
    return send(res, 200, {configured: settings.configured, from: settings.configured ? settings.from : '', fromName: settings.fromName});
  }
  if (pathname === '/api/mail/test' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 8 * 1024);
    return send(res, 200, await outbound.testMail(session.user, currentMailer(cfg), body));
  }
  if (pathname === '/api/sipuni' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, sipuniByDb.get(db).feed(session.user));
  }
  if (pathname === '/api/sipuni/call' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 16 * 1024);
    return send(res, 200, await sipuniByDb.get(db).callClient(session.user, body));
  }
  if (pathname === '/api/radist/status' && method === 'GET') {
    requireUser(db, req);
    const forceRefresh = url.searchParams.get('refresh') === '1';
    return send(res, 200, await getRadist(db, cfg).getStatus({forceRefresh}));
  }
  if (pathname === '/api/radist/send' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 64 * 1024);
    return send(res, 200, await getRadist(db, cfg).send(session.user, body));
  }
  if (pathname === '/api/radist/webhooks/register' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 16 * 1024);
    return send(res, 200, await getRadist(db, cfg).registerWebhooks(session.user, body));
  }
  if (pathname === '/api/sipuni/test' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 200, await sipuniByDb.get(db).test(session.user));
  }
  if (pathname === '/api/sipuni/seen' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 8 * 1024);
    return send(res, 200, sipuniByDb.get(db).seen(session.user, body.clientId));
  }
  if (pathname === '/api/sipuni/unknown' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 8 * 1024);
    return send(res, 200, sipuniByDb.get(db).dismissUnknown(session.user, body.phone || body.digits));
  }
  if (pathname === '/api/sipuni/lead' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 16 * 1024);
    return send(res, 200, sipuniByDb.get(db).createLead(session.user, body));
  }
  if (pathname === '/api/sipuni/record' && method === 'GET') {
    const session = requireUser(db, req);
    const file = await sipuniByDb.get(db).recordFor(session.user, url.searchParams.get('id'));
    res.writeHead(200, {'Content-Type': file.mime, 'Content-Length': file.bytes.length, 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline; filename="call.mp3"', 'X-Content-Type-Options': 'nosniff'});
    res.end(file.bytes);
    return;
  }

  if (pathname === '/api/mail/send' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 64 * 1024);
    try {
      return send(res, 200, await outbound.sendEmail(db, session.user, currentMailer(cfg), body, {databasePath: cfg.databasePath, telegram: telegramByDb.get(db)}));
    } catch (error) {
      if (error.payload) return send(res, error.status || 400, {error: error.message, ...error.payload});
      throw error;
    }
  }

  if (pathname === '/api/chat-files' && method === 'POST') {
    const session = requireUser(db, req);
    const body = await readJson(req, 22 * 1024 * 1024);
    const result = chatFiles.upload(db, cfg.databasePath, session.user, body, {telegram: telegramByDb.get(db)});
    return send(res, 201, result);
  }
  if (pathname.startsWith('/api/chat-files/') && method === 'GET') {
    const session = requireUser(db, req);
    const id = decodeURIComponent(pathname.slice('/api/chat-files/'.length));
    const file = chatFiles.download(db, cfg.databasePath, session.user, id, {telegram: telegramByDb.get(db)});
    res.writeHead(200, {
      'Content-Type': file.mime || 'application/octet-stream',
      'Content-Length': file.bytes.length,
      'Content-Disposition': chatFiles.contentDisposition(file.name),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(file.bytes);
    return;
  }

  if (pathname === '/api/project-chat/inbox' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, projectChat.inbox(db, session.user, {telegram: telegramByDb.get(db)}));
  }

  // Чаты проекта: «Обсуждение» (внутреннее) и «Чат с клиентом».
  const team = pathname.match(/^\/api\/projects\/([^/]+)\/meetings$/);
  if (team && method === 'POST') {
    const body = await readJson(req, 16384);
    return send(res, 200, await require('./team-meetings.cjs').handle(db,cfg,
      () => requireUser(db, req).user, decodeURIComponent(team[1]), body));
  }
  const chatMatch = pathname.match(/^\/api\/projects\/([^/]+)\/(chat-summary|discussion|client-chat)(?:\/([^/]+)(?:\/([^/]+))?)?$/);
  if (chatMatch) {
    const session = requireUser(db, req);
    const id = decodeURIComponent(chatMatch[1]);
    const part = chatMatch[2];
    const sub = chatMatch[3] ? decodeURIComponent(chatMatch[3]) : '';
    if (part === 'chat-summary' && !sub && method === 'GET') return send(res, 200, projectChat.summary(db, session.user, id));
    if (part === 'discussion') {
      if (!sub && method === 'GET') return send(res, 200, projectChat.discussion(db, session.user, id));
      if (!sub && method === 'POST') return send(res, 201, projectChat.postDiscussion(db, session.user, id, await readJson(req, 32 * 1024), {databasePath: cfg.databasePath}));
      if (sub === 'read' && method === 'POST') return send(res, 200, projectChat.markDiscussionRead(db, session.user, id));
      if (sub && !chatMatch[4] && method === 'DELETE') return send(res, 200, projectChat.deleteDiscussion(db, session.user, id, sub, {databasePath: cfg.databasePath}));
    }
    if (part === 'client-chat') {
      const ctx = presaleCtx(db, cfg);
      if (!sub && method === 'GET') return send(res, 200, projectChat.clientChat(db, session.user, id, ctx));
      if (sub === 'telegram' && method === 'POST') return send(res, 200, await projectChat.sendTelegram(db, session.user, id, await readJson(req, 32 * 1024), ctx));
      if (sub === 'mail' && method === 'POST') {
        const body = await readJson(req, 64 * 1024);
        const sessionCurrent = () => auth(db, req)?.tokenHash === session.tokenHash;
        return send(res, 200, await projectChat.sendMail(db, session.user, id, body, currentMailer(cfg), {...ctx, sessionCurrent}));
      }
      if (sub === 'read' && method === 'POST') return send(res, 200, projectChat.markClientRead(db, session.user, id, ctx));
      if (sub === 'group') {
        const gc = tgGroup.createGroupConnect({db, projectChat});
        const action = chatMatch[4] || '';
        if (!action && method === 'GET') return send(res, 200, gc.overview(session.user, id, ctx.telegram));
        if (action === 'check' && method === 'POST') return send(res, 200, await gc.check(session.user, id, await readJson(req, 8 * 1024), ctx.telegram));
        if (action === 'connect' && method === 'POST') return send(res, 200, await gc.connect(session.user, id, await readJson(req, 8 * 1024), ctx.telegram));
        if (action === 'disconnect' && method === 'POST') return send(res, 200, gc.disconnect(session.user, id, ctx.telegram));
        if (action === 'test' && method === 'POST') return send(res, 200, await gc.test(session.user, id, ctx.telegram));
      }
    }
    throw new HttpError(405, 'Метод не поддерживается');
  }

  if (pathname === '/api/presale' && method === 'GET') {
    const session = requireUser(db, req);
    return send(res, 200, presale.overview(db, session.user, presaleCtx(db, cfg)));
  }
  if (pathname === '/api/presale/requests' && method === 'POST') {
    const session = requireUser(db, req);
    return send(res, 201, presale.create(db, session.user, await readJson(req, 64 * 1024), presaleCtx(db, cfg)));
  }
  if (pathname === '/api/presale/mail-check' && method === 'POST') {
    const session = requireUser(db, req);
    if (session.user.role !== 'admin') throw new HttpError(403, 'Проверку почты запускает администратор');
    const inbox = inboxByDb.get(db);
    if (!inbox || !inbox.settings.configured) throw new HttpError(400, 'Приём писем не подключён: на сервере не задан IMAP_HOST');
    try { await inbox.pollOnce(); } catch (error) { throw new HttpError(502, String(error?.message || 'Почта не ответила')); }
    return send(res, 200, {status: inbox.status()});
  }
  const recording = pathname.match(/^\/api\/telemost\/([^/]+)\/media\/(\d{4}-\d\d-\d\d_\d{6})\/(video|audio)$/);
  if (recording && method === 'GET') {
    if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
      throw new HttpError(403, 'Запрос отклонён');
    return telemostMaterials.streamMedia(db, cfg, () => requireUser(db, req).user,
      decodeURIComponent(recording[1]), recording[2], recording[3], url.searchParams.get('download') === '1', req, res);
  }
  if (method === 'GET' && pathname.startsWith('/drawio/'))
    return require('./diagrams.cjs').asset(pathname, res);
  const diagram = pathname.match(/^\/api\/telemost\/([^/]+)\/diagram$/);
  if (diagram && method === 'POST') {
    const actor = () => requireUser(db, req).user;
    actor();
    const input = await readJson(req, 3 * 1024 * 1024);
    return send(res, 200, await require('./diagrams.cjs').handle(db, cfg, actor, decodeURIComponent(diagram[1]), input || {}));
  }
  const materials = pathname.match(/^\/api\/telemost\/([^/]+)\/materials$/);
  if (materials && method === 'POST') {
    const session = requireUser(db, req);
    const input = await readJson(req, 128 * 1024);
    return send(res, 200, await telemostMaterials.materials(db, {...cfg,teamCurrent:()=>requireUser(db,req).user}, session.user, decodeURIComponent(materials[1]), input || {}));
  }
  const meeting = pathname.match(/^\/api\/clients\/([^/]+)\/telemost$/);
  if (meeting && method === 'POST') {
    const session = requireUser(db, req);
    const input = await readJson(req, 16 * 1024);
    return send(res, 200, await telemost.deal(db, session.user, decodeURIComponent(meeting[1]), input, cfg));
  }
  const presaleMatch = pathname.match(/^\/api\/presale\/requests\/([^/]+)(?:\/(chat|mail|telemost|ai-check|telegram))?$/);
  if (presaleMatch) {
    const session = requireUser(db, req);
    const id = decodeURIComponent(presaleMatch[1]);
    const ctx = presaleCtx(db, cfg);
    const sub = presaleMatch[2] || '';
    if (!sub && method === 'PATCH') return send(res, 200, presale.update(db, session.user, id, await readJson(req, 512 * 1024), ctx));
    if (sub === 'chat' && method === 'POST') return send(res, 200, presale.chat(db, session.user, id, await readJson(req, 64 * 1024)));
    if (sub === 'mail' && method === 'POST') return send(res, 200, await presale.sendMail(db, session.user, id, await readJson(req, 64 * 1024), currentMailer(cfg), ctx));
    if (sub === 'telemost' && method === 'POST') return send(res, 200, await presale.createTelemost(db, session.user, id, ctx, await readJson(req, 1024)));
    if (sub === 'ai-check' && method === 'POST') return send(res, 200, await presale.aiCheck(db, session.user, id, ctx));
    if (sub === 'telegram' && method === 'POST') return send(res, 200, presale.linkTelegram(db, session.user, id, await readJson(req, 16 * 1024), ctx));
    throw new HttpError(405, 'Метод не поддерживается');
  }

  if (method === 'GET' || method === 'HEAD') {
    const file = staticPath(pathname);
    if (!file) {
      res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8'});
      return res.end('Не найдено');
    }
    const data = fs.readFileSync(file);
    const type = types[path.extname(file)];
    if (path.extname(file) === '.html') {
      res.writeHead(200, {'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'});
      return res.end(method === 'HEAD' ? undefined : data);
    }
    const etag = fileEtag(data);
    const headers = {ETag: etag, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff'};
    if (etagMatches(req.headers['if-none-match'], etag)) {
      res.writeHead(304, headers);
      return res.end();
    }
    res.writeHead(200, {...headers, 'Content-Type': type, 'Content-Length': data.length});
    return res.end(method === 'HEAD' ? undefined : data);
  }

  throw new HttpError(404, 'Не найдено');
}

function handler(db, cfg, req, res) {
  route(req, res, db, cfg).catch(error => {
    const wrapped = error instanceof HttpError ? error : domainError(error);
    const status = wrapped.status || 500;
    if (wrapped.storage) res.storageFailure = true;
    else if (status >= 500) console.error(error);
    if (!res.headersSent) send(res, status, {groupConfirmation: wrapped.groupConfirmation, error: status >= 500 && !(wrapped instanceof telemost.MeetingError) ? 'Внутренняя ошибка сервера' : wrapped.message});
  });
}

function start(overrides = {}) {
  const cfg = {...config(), ...overrides};
  const exposure = assertExposure(cfg);
  cfg.host = exposure.host;
  cfg.port = exposure.port;
  const db = openDatabase(cfg.databasePath);
  if (cfg.existingOnly) require('./update.cjs').checkReady(db);
  else migrate(db);
  ensureBoot(db, cfg);
  const telegram = createTelegram({db, M, store, fetchImpl: globalThis.fetch, envToken: cfg.telegramBotToken || '', mock: cfg.telegramMock === true || cfg.telegramMock === '1', canSeeClient: (user, clientId) => presale.canSeeClientChat(db, user, clientId)});
  telegramByDb.set(db, telegram);
  notify.setSender(db, (chatId, text) => {
    if (!telegram.connected()) return;
    return telegram.call('sendMessage', {chat_id: chatId, text});
  });
  const sipuni = createSipuni({
    db, M,
    user: cfg.sipuniUser || '',
    secret: cfg.sipuniSecret || '',
    webhookToken: cfg.sipuniWebhookToken || '',
    mock: cfg.sipuniMock === true || cfg.sipuniMock === '1',
    fetchImpl: cfg.sipuniFetch,
    sync: cfg.sipuniSync !== false,
  });
  sipuniByDb.set(db, sipuni);
  sipuni.start();
  const radist = getRadist(db, cfg);
  if (cfg.telegramMockSeed === true || cfg.telegramMockSeed === '1') telegram.seedDemo();
  if (cfg.telegramPoll !== false) telegram.start();
  const inbox = createMailInbox({
    db,
    settings: imapSettings(cfg.imapEnv || {}),
    connect: cfg.imapConnect,
    knownSender: email => presale.knownSender(db, email),
    onMessage: message => presale.ingestMail(db, message),
    log: line => console.log(line),
  });
  inboxByDb.set(db, inbox);
  if (cfg.imapPoll !== false) inbox.start();
  const server = http.createServer((req, res) => handler(db, cfg, req, res));
  server.requestTimeout = 0;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, () => {
      const port = server.address().port;
      try {
        require('./team-meetings.cjs').recoverInterrupted(db);
      } catch (error) {
        server.close();
        db.close();
        reject(error);
        return;
      }
      const stopMaterials = telemostMaterials.start(db, cfg);
      resolve({
        server, db, cfg: {...cfg, port}, port, telegram, sipuni, radist, exposure, inbox,
        url: `http://${cfg.host}:${port}`,
        close() {
          telegram.stop();
          sipuni.stop();
          inbox.stop();
          return stopMaterials().then(() => new Promise((done, fail) => server.close(error => error ? fail(error) : done()))).finally(() => db.close());
        },
      });
    });
  });
}

module.exports = {start, handler};
