// Входные данные агента КП: комментарий менеджера, расшифровка встречи, файлы пресейла и ТЗ.
// Хранение: комментарий — в проекте (если у сделки есть проект и у менеджера есть к нему доступ), иначе в сделке;
// файлы — в «Документах для КП» проекта (state.materials, role presale/tz), иначе в таблице kp_client_docs у сделки.
const crypto = require('node:crypto');
const store = require('./store.cjs');
const {M} = require('./models.cjs');
const {command} = require('./service.cjs');
const {HttpError} = require('./errors.cjs');
const {documentText} = require('./kp-docs.cjs');

const ALLOWED_ROLES = new Set(['admin', 'sales']);
const FILE_ROLES = {presale: 'Описание от пресейла', tz: 'ТЗ разработчика'};
const FILE_EXT = ['pdf', 'docx', 'txt'];
const MAX_FILE = 2 * 1024 * 1024;
const MAX_COMMENT = 3000;
const MAX_MEETING = 30000;

function clip(value, max) {
  return String(value ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

function accessibleProject(state, actor, client) {
  return client.project && M.canProject(state, actor, client.project) ? M.project(state, client.project) : null;
}

function checkProject(project, expectedId) {
  if (expectedId !== (project?.id || '')) {
    throw new HttpError(409, 'Форма устарела. Скопируйте правки перед обновлением вкладки. После обновления проверьте место сохранения и выберите файл заново.');
  }
}

function checkWriteTarget(client, project, expectedId) {
  // Legacy forms have only one destination on an unlinked deal. A hidden project still counts.
  if (expectedId === undefined && !client.project) return;
  checkProject(project, expectedId);
}

function access(state, user, clientId) {
  const actor = state.users.find(item => item.id === user.id);
  if (!actor || actor.accountDisabled === true || !ALLOWED_ROLES.has(actor.role)) throw new HttpError(403, 'Агент КП доступен администратору и менеджеру по продажам');
  const client = state.clients.find(item => item.id === String(clientId || ''));
  if (!client || !M.canClient(state, actor, client)) throw new HttpError(403, 'Это не ваша сделка');
  const project = accessibleProject(state, actor, client);
  return {actor, client, project};
}

function checkAccess(db, user, body) {
  const current = access(store.load(db), user, body?.clientId);
  if (body?.expectedProjectId !== undefined) checkProject(current.project, body.expectedProjectId);
  return current;
}

function projectDocs(state, projectId) {
  const docs = (state.materials || []).filter(item => item.projectId === projectId);
  const last = list => list.length ? list[list.length - 1] : null;
  const pick = (role, hints) => last(docs.filter(item => item.role === role)) || last(docs.filter(item => {
    const name = String(item.name || '').toLowerCase();
    return hints.some(hint => name.includes(hint));
  }));
  return {presale: pick('presale', ['пресейл', 'описан']), tz: pick('tz', ['тз', 'техническ', 'задани'])};
}

function clientDoc(db, clientId, role) {
  return db.get('SELECT id, name, mime, bytes, created_at FROM kp_client_docs WHERE client_id = ? AND role = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', clientId, role) || null;
}

// Файл для чтения агентом: сначала документ проекта, потом документ сделки.
function docSlot(db, state, client, project, role) {
  const fromProject = project ? projectDocs(state, project.id)[role] : null;
  if (fromProject) return {name: String(fromProject.name || ''), createdAt: fromProject.createdAt || '', where: 'project', material: fromProject};
  const row = clientDoc(db, client.id, role);
  if (row) return {name: row.name, createdAt: String(row.created_at || '').slice(0, 10), where: 'client', material: {name: row.name, bytes: Buffer.from(row.bytes)}};
  return null;
}

function meetingAuto(state, client, project) {
  const rows = (state.communications || []).filter(item => item && item.kind === 'meeting' && (
    (item.entityType === 'client' && item.entityId === client.id) || (project && item.entityType === 'project' && item.entityId === project.id)));
  const found = rows.map(item => {
    const summary = clip(item.summary || item.minutes || '', 8000);
    const transcript = clip(item.transcript || item.transcription || '', 20000);
    const text = [summary && 'Саммари встречи:\n' + summary, transcript && 'Расшифровка:\n' + transcript].filter(Boolean).join('\n\n');
    return {text, item};
  }).filter(row => row.text).sort((a, b) => String(b.item.createdAt || '').localeCompare(String(a.item.createdAt || '')));
  if (!found.length) return null;
  const {text, item} = found[0];
  const provider = item.provider === 'telemost' ? 'Телемост' : item.provider === 'zoom' ? 'Zoom' : 'встреча';
  return {text, source: provider + ' «' + clip(item.title, 120) + '»' + (item.createdAt ? ' от ' + String(item.createdAt).slice(0, 10) : '') + ', из CRM'};
}

function describe(slot) {
  return slot ? {name: slot.name, createdAt: slot.createdAt, where: slot.where === 'project' ? 'проект' : 'сделка'} : null;
}

function inputsOf(db, state, actor, client, project) {
  const projectComment = project ? clip(project.kpManagerComment, MAX_COMMENT) : '';
  const clientComment = clip(client.kpManagerComment, MAX_COMMENT);
  const auto = meetingAuto(state, client, project);
  return {
    clientId: client.id,
    projectId: project ? project.id : '',
    projectTitle: project ? clip(project.title || project.name, 200) : '',
    comment: projectComment || clientComment,
    ...(projectComment && clientComment && projectComment !== clientComment ? {dealComment: clientComment} : {}),
    commentWhere: project ? 'проект' : 'сделка',
    meetingText: clip(client.kpMeetingText, MAX_MEETING),
    meetingAuto: auto,
    presale: describe(docSlot(db, state, client, project, 'presale')),
    tz: describe(docSlot(db, state, client, project, 'tz')),
    canWriteProject: Boolean(project && M.canProject(state, actor, project.id)),
  };
}

function getInputs(db, user, clientId) {
  const state = store.load(db);
  const {actor, client, project} = access(state, user, clientId);
  return inputsOf(db, state, actor, client, project);
}

function saveInputs(db, user, body) {
  return command(db, user, (state, actor) => {
    const {client, project} = access(state, actor, body?.clientId);
    checkWriteTarget(client, project, body.expectedProjectId);
    if (typeof body.comment === 'string') {
      const comment = clip(body.comment, MAX_COMMENT);
      if (project && M.canProject(state, actor, project.id)) {
        const displayed = clip(project.kpManagerComment, MAX_COMMENT) || clip(client.kpManagerComment, MAX_COMMENT);
        if (comment !== displayed) project.kpManagerComment = comment;
      } else {
        client.kpManagerComment = comment;
      }
    }
    if (typeof body.meetingText === 'string') client.kpMeetingText = clip(body.meetingText, MAX_MEETING);
    return {inputs: inputsOf(db, state, actor, client, project)};
  });
}

function decodeFile(body) {
  const name = String(body?.name || '').replace(/[\\/]/g, '_').trim().slice(0, 160);
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (!name || !FILE_EXT.includes(ext)) throw new HttpError(400, 'Нужен файл pdf, docx или txt');
  let data = String(body?.data || '');
  const comma = data.indexOf(',');
  if (data.startsWith('data:') && comma >= 0) data = data.slice(comma + 1);
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length) throw new HttpError(400, 'Файл пустой');
  if (bytes.length > MAX_FILE) throw new HttpError(400, 'Файл больше 2 МБ');
  if (ext === 'pdf' && bytes.slice(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'Это не PDF-файл');
  if (ext === 'docx' && bytes.slice(0, 2).toString('latin1') !== 'PK') throw new HttpError(400, 'Это не docx-файл');
  if (ext === 'txt' && bytes.includes(0)) throw new HttpError(400, 'Это не текстовый файл');
  const mime = ext === 'pdf' ? 'application/pdf' : ext === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'text/plain';
  return {name, bytes, mime};
}

async function saveFile(db, user, body, options = {}) {
  const role = String(body?.role || '');
  if (!FILE_ROLES[role]) throw new HttpError(400, 'Выберите, что это за файл: пресейл или ТЗ');
  const initial = access(store.load(db), user, body.clientId);
  checkWriteTarget(initial.client, initial.project, body.expectedProjectId);
  const file = decodeFile(body);
  const read = await documentText({name: file.name, bytes: file.bytes}, options);
  const saved = command(db, user, (state, actor) => {
    const {client, project} = access(state, actor, body.clientId);
    checkWriteTarget(client, project, body.expectedProjectId);
    if (project && M.canProject(state, actor, project.id)) {
      state.materials.push({id: crypto.randomUUID(), projectId: project.id, name: file.name, mime: file.mime, data: 'data:' + file.mime + ';base64,' + file.bytes.toString('base64'), createdBy: actor.id, createdAt: M.today(), role});
    } else {
      db.run('DELETE FROM kp_client_docs WHERE client_id = ? AND role = ?', client.id, role);
      db.run('INSERT INTO kp_client_docs (id, client_id, role, name, mime, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'kcd-' + crypto.randomBytes(6).toString('hex'), client.id, role, file.name, file.mime, file.bytes, new Date().toISOString());
    }
    return {inputs: inputsOf(db, state, actor, client, project)};
  });
  return {...saved, readable: Boolean(read.text), problem: read.problem || ''};
}

module.exports = {access, accessibleProject, checkProject, checkAccess, getInputs, saveInputs, saveFile, docSlot, meetingAuto, inputsOf, projectDocs, FILE_ROLES, FILE_EXT, MAX_FILE, ALLOWED_ROLES};
