const crypto = require('node:crypto');

const senders = new WeakMap();

function setSender(db, fn) {
  if (fn) senders.set(db, fn);
  else senders.delete(db);
}

function people(state, role) {
  return (state.users || []).filter(user => user.role === role && user.active !== false).map(user => user.id);
}

function push(events, event, actorId) {
  if (!event?.userId) return;
  if (actorId && event.userId === actorId && event.kind !== 'missed-call') return;
  if (events.some(item => item.userId === event.userId && item.kind === event.kind && item.refId === event.refId)) return;
  events.push(event);
}

function plan(before, after, actorId) {
  const events = [];
  const oldTasks = new Map((before.tasks || []).map(task => [task.id, task]));
  const projects = new Map((after.projects || []).map(project => [project.id, project]));
  for (const task of after.tasks || []) {
    const prev = oldTasks.get(task.id);
    const project = projects.get(task.projectId);
    if (!prev) {
      if (task.clientId && !task.projectId) {
        events.push({userId: task.assigneeId || actorId, kind: 'sales-task', title: task.kind === 'todo' ? 'Новое дело' : 'Новая задача по клиенту', body: task.title || 'Задача', refKind: 'client', refId: task.clientId});
        continue;
      }
      push(events, {userId: task.assigneeId, kind: 'task-new', title: 'Новая задача', body: task.title || 'Задача', refKind: 'task', refId: task.id}, actorId);
      continue;
    }
    if ((task.assigneeId || '') && task.assigneeId !== (prev.assigneeId || '')) {
      push(events, {userId: task.assigneeId, kind: 'task-new', title: 'Вам назначена задача', body: task.title || 'Задача', refKind: 'task', refId: task.id}, actorId);
    }
    if (task.status === 'На проверке' && prev.status !== 'На проверке') {
      const reviewer = task.reviewerId || project?.leaderId || project?.pmId || '';
      push(events, {userId: reviewer, kind: 'task-review', title: 'Задача на проверке', body: task.title || 'Задача', refKind: 'task', refId: task.id}, actorId);
    }
    if (prev.status === 'На проверке' && (task.status === 'В работе' || task.status === 'В очереди')) {
      push(events, {userId: task.assigneeId, kind: 'task-rework', title: 'Задачу вернули на доработку', body: task.title || 'Задача', refKind: 'task', refId: task.id}, actorId);
    }
  }
  const oldProjects = new Map((before.projects || []).map(project => [project.id, project]));
  for (const project of after.projects || []) {
    const prev = oldProjects.get(project.id);
    const bare = !project.leaderId || !project.pmId;
    const wasBare = prev ? (!prev.leaderId || !prev.pmId) : false;
    if (!bare || wasBare) continue;
    const targets = new Set();
    if (!project.leaderId) {
      const chosen = after.desk?.defaultLeaderId;
      for (const id of (chosen ? [chosen] : people(after, 'leader'))) targets.add(id);
    }
    if (!project.pmId) {
      const chosen = after.desk?.defaultPmId;
      for (const id of (chosen ? [chosen] : people(after, 'pm'))) targets.add(id);
    }
    for (const userId of targets) {
      push(events, {userId, kind: 'project-bare', title: 'Новый проект без команды', body: project.title || 'Проект', refKind: 'project', refId: project.id}, actorId);
    }
  }
  const oldClients = new Map((before.clients || []).map(client => [client.id, client]));
  for (const client of after.clients || []) {
    const prev = oldClients.get(client.id);
    const owner = client.ownerId || '';
    if (owner && owner !== (prev?.ownerId || '')) {
      push(events, {userId: owner, kind: 'lead-assigned', title: 'Вам назначен лид', body: client.name || 'Лид', refKind: 'client', refId: client.id}, actorId);
    }
    if (client.upsellAt && client.upsellAt !== prev?.upsellAt && owner) {
      push(events, {userId: owner, kind: 'upsell', title: 'Пора предложить допродажу', body: client.name || 'Клиент', refKind: 'client', refId: client.id}, actorId);
    }
  }
  return events;
}

function missedCall({ownerId, dutyUserId, name, phone, clientId}) {
  const userId = ownerId || dutyUserId || '';
  if (!userId) return null;
  const who = name || 'Неизвестный номер';
  return {userId, kind: 'missed-call', title: 'Пропущенный звонок', body: who + (phone ? ' · ' + phone : ''), refKind: clientId ? 'client' : 'call', refId: clientId || phone || ''};
}

function insert(db, events) {
  const at = new Date().toISOString();
  for (const event of events || []) {
    if (!event?.userId) continue;
    db.run(
      'INSERT INTO notifications (id, user_id, kind, title, body, ref_kind, ref_id, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      crypto.randomUUID(), event.userId, event.kind, event.title, event.body || '', event.refKind || '', event.refId || '', at, '',
    );
  }
}

// Personal Telegram copies cannot be recalled when access changes.
const personalText = new Map(Object.entries({
  'sales-task': 'Новое дело по клиенту', 'task-new': 'Новая задача',
  'task-review': 'Задача на проверке', 'task-rework': 'Задачу вернули на доработку',
  'project-bare': 'Новый проект без команды', 'project-mention': 'Вас упомянули в проекте',
  'lead-assigned': 'Вам назначен лид', upsell: 'Пора предложить допродажу',
  'missed-call': 'Пропущенный звонок', 'mail-in': 'Письмо от клиента',
  'presale-new': 'Назначена заявка на пресейл', 'presale-answers': 'Ответы клиента получены',
  'presale-questions': 'Список вопросов готов', 'presale-estimate': 'Техническая оценка готова',
  'presale-review': 'Подтвердите часы оценки', 'presale-chat': 'Сообщение в чате пресейла',
  'presale-mail': 'Письмо по пресейлу отправлено', 'presale-mail-in': 'Ответ клиента по пресейлу',
}));

function deliver(db, events) {
  const sender = senders.get(db);
  if (!sender) return;
  for (const event of events || []) {
    const chat = db.get('SELECT chat_id FROM telegram_personal WHERE user_id = ?', event.userId)?.chat_id;
    if (!chat) continue;
    try {
      const row = {kind: event.kind, ref_kind: event.refKind, ref_id: event.refId};
      const visible = visibility(db, event.userId, [row]);
      if (!visible) continue;
      const text = personalText.has(event.kind) && visible(row)
        ? event.title + (event.body ? '\n' + event.body : '')
        : personalText.get(event.kind) || 'Новое уведомление в CRM';
      const result = sender(chat, text);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch { /* без бота остаётся колокольчик */ }
  }
}

function publish(db, before, after, actorId) {
  const events = plan(before, after, actorId);
  insert(db, events);
  return events;
}

function visibility(db, userId, rows) {
  const {M, Leads} = require('./models.cjs');
  const state = require('./store.cjs').load(db);
  require('./guard.cjs').upgradeInPlace(state);
  const user = state.users.find(item => item.id === userId && !item.accountDisabled);
  if (!user) return null;
  const clients = new Set(M.visibleClients(state, user).map(item => item.id));
  const taskIds = new Set(rows.filter(row => row.ref_kind === 'task').map(row => row.ref_id));
  const tasks = M.visibleTasks({...state, tasks: state.tasks.filter(task => taskIds.has(task.id))}, user);
  return row => {
    const id = row.ref_id;
    if (!id) return false;
    switch (row.ref_kind) {
      case 'client': return clients.has(id);
      case 'task': return tasks.some(task => task.id === id);
      case 'project': {
        const project = M.project(state, id);
        return project && (['project-mention','team-meeting'].includes(row.kind)
          ? require('./project-chat.cjs').discussionAccess(db, state, user, project)
          : M.canProject(state, user, id));
      }
      case 'presale': {
        const presale = require('./presale.cjs');
        const request = presale.getRequest(db, id);
        if (!request) return false;
        const rights = presale.access(state, user, request);
        return ['presale-mail', 'presale-mail-in'].includes(row.kind) ? rights.readMail : rights.see;
      }
      case 'call': {
        const call = db.get("SELECT assignee FROM sipuni_unknown WHERE phone = ? AND client_id = '' AND dismissed_at = ''", Leads.phone(id));
        return call && !M.onProbation(user) && (user.role === 'admin' || user.role === 'rop' || call.assignee === userId);
      }
      default: return false;
    }
  };
}

function list(db, userId) {
  const rows = db.all(`SELECT id, kind, title, body, ref_kind, ref_id, created_at, read_at FROM notifications
    WHERE user_id=? AND (kind!='team-meeting' OR EXISTS (
      SELECT 1 FROM team_meetings m WHERE m.id=notifications.ref_id AND m.status='open'
    )) ORDER BY created_at DESC LIMIT 50`,userId);
  if (!rows.length) return {unread: 0, items: []};
  const invites=new Map();
  if (rows.some(r=>r.kind==='team-meeting')) {
    for(const entry of require('./project-chat.cjs').meetingInvites(db,userId)) invites.set(entry.messageId,entry);
  }
  const visible = visibility(db, userId, rows);
  const active=rows.filter(r=>r.kind!=='team-meeting'||invites.has(r.ref_id));
  return {
    unread: active.filter(row => !row.read_at).length,
    items: active.map(row => {
      const invite=invites.get(row.ref_id);
      if(row.kind==='team-meeting') return {
        id:row.id,createdAt:row.created_at,readAt:row.read_at || '',kind:row.kind,
        refKind:row.ref_kind,refId:row.ref_id,projectId:invite.projectId,
        title:invite.chatLabel+' · '+invite.preview,
        body:invite.author+' · '+invite.title+' · '+invite.action
      };
      return {id: row.id, createdAt: row.created_at, readAt: row.read_at || '',
      ...(visible?.(row)
        ? {kind: row.kind, title: row.title, body: row.body, refKind: row.ref_kind, refId: row.ref_id}
        : {kind: '', title: 'Объект больше недоступен', body: '', refKind: '', refId: ''}),
    };}),
  };
}

function markRead(db, userId, body) {
  if (body?.all) db.run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at = ?', new Date().toISOString(), userId, '');
  else if (body?.id) db.run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND id = ? AND read_at = ?', new Date().toISOString(), userId, String(body.id), '');
  return list(db, userId);
}

function linkStatus(db, userId, botUsername, code = '') {
  const row = db.get('SELECT chat_id FROM telegram_personal WHERE user_id = ?', userId);
  const username = String(botUsername || '').replace(/^@/, '');
  return {
    linked: Boolean(row?.chat_id),
    code,
    bot: username,
    url: username && code ? 'https://t.me/' + username + '?start=' + code : '',
    bellOnly: !username,
  };
}

function codeHash(code) {
  return crypto.createHash('sha256').update(code).digest('hex');
}

function issueCode(db, userId) {
  const code = crypto.randomBytes(16).toString('hex');
  const stored = codeHash(code) + ':' + (Date.now() + 10 * 60 * 1000);
  const existing = db.get('SELECT chat_id, linked_at FROM telegram_personal WHERE user_id = ?', userId);
  db.run(
    'INSERT INTO telegram_personal (user_id, chat_id, code, linked_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET code = excluded.code',
    userId, existing?.chat_id || '', stored, existing?.linked_at || '',
  );
  return code;
}

function linkByCode(db, code, chatId) {
  const value = String(code || '').trim();
  if (!/^[a-f0-9]{32}$/.test(value)) return false;
  return db.transaction(() => {
    const row = db.get("SELECT user_id, code FROM telegram_personal WHERE code GLOB ?", codeHash(value) + ':*');
    if (!row || !(Number(row.code.split(':')[1]) > Date.now())) return false;
    db.run("UPDATE telegram_personal SET chat_id = ?, linked_at = ?, code = '' WHERE user_id = ?", String(chatId), new Date().toISOString(), row.user_id);
    return true;
  });
}

module.exports = {setSender, plan, missedCall, insert, deliver, publish, list, markRead, linkStatus, issueCode, linkByCode};
