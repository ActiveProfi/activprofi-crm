// Чаты внутри проекта.
// 1) «Обсуждение» — внутренняя переписка сотрудников по проекту. Хранится в своей таблице project_discussion
//    и не связана ни с Telegram, ни с почтой: клиенту она не уходит ни при каких условиях.
// 2) «Чат с клиентом» — переписка с клиентом проекта: группа Telegram, привязанная к проекту (или группа клиента
//    с этапа пресейла) и письма на почту клиента. Это тот же механизм, что и в пресейле.
const crypto = require('node:crypto');
const {M} = require('./models.cjs');
const store = require('./store.cjs');
const {HttpError} = require('./errors.cjs');
const notify = require('./notify.cjs');
const {contactKeys} = require('./contacts.cjs');
const {upgradeInPlace} = require('./guard.cjs');
const {command} = require('./service.cjs');
const outbound = require('./outbound.cjs');

const now = () => new Date().toISOString();
const clip = (value, max) => String(value ?? '').trim().slice(0, max);
const DISCUSSION_MAX = 4000;
const MAIL_MAX = 8000;

function snapshot(db, user) {
  const state = store.load(db);
  upgradeInPlace(state);
  const actor = state.users.find(item => item.id === user?.id);
  if (!actor || actor.active === false) throw new HttpError(401, 'Нужно войти');
  return {state, actor};
}

function projectOf(state, id) {
  const project = M.project(state, String(id || ''));
  if (!project) throw new HttpError(404, 'Проект не найден');
  return project;
}

// Внутреннее обсуждение: админ, все, кто видит проект (руководитель, РП, участники, роли с общим доступом)
// и исполнители задач этого проекта.
function discussionAccess(db, state, user, project) {
  if (!user || user.active === false) return false;
  if (user.role === 'admin') return true;
  // Участник проекта (руководитель, проджект, участник) или исполнитель задач проекта — даже если роль не видит раздел «Проекты».
  if (isParticipant(state, user, project)) return true;
  if (M.canProject(state, user, project.id)) return true;
  // Тот, кого упомянули через @логин в этом чате, может прочитать ответ.
  return wasMentioned(db, project.id, user.id);
}

// Проект, где сотрудник участник: руководитель, проджект, участник или исполнитель задач.
function isParticipant(state, user, project) {
  if (project.leaderId === user.id || project.pmId === user.id || (project.members || []).includes(user.id)) return true;
  return (state.tasks || []).some(task => task.projectId === project.id && task.assigneeId === user.id);
}

function wasMentioned(db, projectId, userId) {
  const rows = db.all("SELECT project_id, mentions FROM project_discussion WHERE deleted_at = '' AND mentions != ''");
  return rows.some(row => row.project_id === projectId && String(row.mentions).split(',').includes(userId));
}

function clientsOf(state, project) {
  return (state.clients || []).filter(client => client.project === project.id);
}

// Called only after the project mail permission check. A shared recipient
// authorizes the address, never the corresponding client's conversation.
function mailClients(state, actor, project, rights) {
  return clientsOf(state, project).filter(client => rights.link || M.canClient(state, actor, client));
}

function mailTargets(state, actor, project, rights) {
  const visible = new Set(mailClients(state, actor, project, rights));
  const targets = new Map();
  const matches = new Map();
  for (const client of clientsOf(state, project)) {
    for (const {kind, value} of contactKeys(client)) {
      if (kind !== 'email' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) continue;
      matches.set(value, matches.has(value) ? null : client);
      if (visible.has(client)) targets.set(value, 'email-personal');
    }
  }
  for (const item of project.recipients || []) {
    const email = String(item.email || '').trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) targets.set(email, 'email-project');
  }
  for (const [email, channel] of targets) {
    const client = matches.get(email);
    targets.set(email, visible.has(client) ? {clientId: client.id, channel: 'email'} : {clientId: '', channel});
  }
  return targets;
}

// Права на чат с клиентом. see — читать и писать в группу Telegram, mail — видеть письма и писать на почту,
// link — привязывать группу к проекту.
function clientRights(state, user, project) {
  const admin = user.role === 'admin';
  const see = admin || M.canProject(state, user, project.id);
  const manage = admin || M.canManage(state, user, project.id);
  const clients = clientsOf(state, project);
  const mailRole = M.has(state, user, 'inbox.reply') || M.has(state, user, 'clients.edit');
  const mail = see && (manage || clients.some(client => M.canClient(state, user, client) && mailRole));
  return {see, mail, link: manage};
}

function readState(db, user, projectId) {
  const {state, actor} = snapshot(db, user);
  const project = projectOf(state, projectId);
  return {state, actor, project};
}

// ---------- Обсуждение ----------

function logins(db) {
  return new Map(db.all('SELECT id, login, active FROM users').map(row => [row.id, row]));
}

function participants(db, state, project) {
  const table = logins(db);
  return (state.users || []).filter(user => {
    const row = table.get(user.id);
    if (user.active === false || (row && row.active === 0)) return false;
    return discussionAccess(db, state, user, project);
  }).map(user => ({id: user.id, name: user.name || '', login: (table.get(user.id)?.login || user.login || ''), role: user.role, roleLabel: M.roles[user.role] || user.role}));
}

function mentionsIn(text, people) {
  const found = new Map();
  const pattern = /(^|[^\p{L}\p{N}_@])@([\p{L}\p{N}_.\-]{1,40})/gu;
  let match;
  while ((match = pattern.exec(text))) {
    const word = match[2].replace(/[.\-]+$/, '').toLowerCase();
    const person = people.find(item => item.login && item.login.toLowerCase() === word);
    if (person) found.set(person.id, person);
  }
  return [...found.values()];
}

function lastRead(db, userId, projectId) {
  return Number(db.get('SELECT last_id FROM project_chat_reads WHERE user_id = ? AND project_id = ?', userId, projectId)?.last_id || 0);
}

function unreadCount(db, userId, projectId) {
  return Number(db.get('SELECT COUNT(*) AS n FROM project_discussion WHERE project_id = ? AND id > ? AND user_id != ? AND deleted_at = \'\'', projectId, lastRead(db, userId, projectId), userId)?.n || 0);
}

function parseAttachment(raw) {
  if (!raw) return null;
  try {
    const a = JSON.parse(raw);
    if (a && a.id && a.name) return {id: a.id, name: a.name, mime: a.mime || 'application/octet-stream', size: Number(a.size) || 0, url: '/api/chat-files/' + a.id};
  } catch {}
  return null;
}

function publicDiscussion(db, state, actor, project, people) {
  const rows = db.all('SELECT * FROM project_discussion WHERE project_id = ? AND deleted_at = \'\' ORDER BY id DESC LIMIT 300', project.id).reverse();
  const byId = new Map((state.users || []).map(user => [user.id, user]));
  return rows.map(row => {
    const author = byId.get(row.user_id);
    const mentionIds = String(row.mentions || '').split(',').filter(Boolean);
    return {
      id: row.id,
      userId: row.user_id,
      author: author?.name || 'Сотрудник',
      role: author?.role || '',
      roleLabel: M.roles[author?.role] || '',
      text: row.text,
      attachment: parseAttachment(row.attachment_json),
      at: row.created_at,
      mine: row.user_id === actor.id,
      canDelete: row.user_id === actor.id || actor.role === 'admin',
      mentions: mentionIds.map(id => people.find(person => person.id === id)).filter(Boolean).map(person => ({id: person.id, name: person.name, login: person.login})),
    };
  });
}

function discussion(db, user, projectId) {
  const {state, actor, project} = readState(db, user, projectId);
  if (!discussionAccess(db, state, actor, project)) throw new HttpError(403, 'Обсуждение проекта вам недоступно');
  const people = participants(db, state, project);
  return {
    project: {id: project.id, title: project.title},
    messages: publicDiscussion(db, state, actor, project, people),
    people,
    unread: unreadCount(db, actor.id, project.id),
    internalOnly: true,
  };
}

function postDiscussion(db, user, projectId, body, ctx = {}) {
  const text = String(body?.text ?? '').trim();
  const fileId = String(body?.fileId || '').trim();
  let notified = [];
  const result = db.transaction(() => {
    const {state, actor, project} = readState(db, user, projectId);
    if (!discussionAccess(db, state, actor, project)) throw new HttpError(403, 'Писать в обсуждение проекта вам нельзя');
    let attachmentJson = '';
    let attachmentName = '';
    if (fileId) {
      const chatFiles = require('./chat-files.cjs');
      const rec = chatFiles.getRecord(db, fileId);
      if (!rec || rec.scope !== 'discussion' || rec.ref_id !== project.id) throw new HttpError(403, 'Файл не относится к этому обсуждению');
      attachmentJson = JSON.stringify({id: rec.id, name: rec.name, mime: rec.mime, size: rec.size});
      attachmentName = rec.name;
    }
    if (!text && !attachmentJson) throw new HttpError(400, 'Введите сообщение или прикрепите файл');
    if (text.length > DISCUSSION_MAX) throw new HttpError(400, 'Сообщение длиннее ' + DISCUSSION_MAX + ' символов');
    const people = participants(db, state, project);
    const mentioned = mentionsIn(text, people).filter(person => person.id !== actor.id);
    const info = db.run('INSERT INTO project_discussion (project_id, user_id, text, mentions, created_at, deleted_at, attachment_json) VALUES (?, ?, ?, ?, ?, \'\', ?)', project.id, actor.id, text, mentioned.map(person => person.id).join(','), now(), attachmentJson);
    const id = Number(info?.lastInsertRowid || db.get('SELECT MAX(id) AS id FROM project_discussion')?.id);
    db.run('INSERT INTO project_chat_reads (user_id, project_id, last_id) VALUES (?, ?, ?) ON CONFLICT(user_id, project_id) DO UPDATE SET last_id = excluded.last_id', actor.id, project.id, id);
    notified = mentioned.map(person => ({userId: person.id, kind: 'project-mention', title: (actor.name || 'Коллега') + ' упомянул(а) вас в проекте «' + project.title + '»', body: text.slice(0, 160), refKind: 'project', refId: project.id}));
    notify.insert(db, notified);
    return {id};
  });
  if (notified.length) setImmediate(() => notify.deliver(db, notified));
  return {...discussion(db, user, projectId), id: result.id};
}

function deleteDiscussion(db, user, projectId, messageId, ctx = {}) {
  const {state, actor, project} = readState(db, user, projectId);
  if (!discussionAccess(db, state, actor, project)) throw new HttpError(403, 'Обсуждение проекта вам недоступно');
  const row = db.get('SELECT * FROM project_discussion WHERE id = ? AND project_id = ? AND deleted_at = \'\'', Number(messageId), project.id);
  if (!row) throw new HttpError(404, 'Сообщение не найдено');
  if (row.user_id !== actor.id && actor.role !== 'admin') throw new HttpError(403, 'Удалить сообщение может автор или администратор');
  db.run('UPDATE project_discussion SET deleted_at = ?, deleted_by = ? WHERE id = ?', now(), actor.id, row.id);
  const att = parseAttachment(row.attachment_json);
  if (att) {
    const chatFiles = require('./chat-files.cjs');
    chatFiles.deleteFile(db, ctx.databasePath, att.id);
  }
  return discussion(db, user, projectId);
}

function markDiscussionRead(db, user, projectId) {
  const {state, actor, project} = readState(db, user, projectId);
  if (!discussionAccess(db, state, actor, project)) throw new HttpError(403, 'Обсуждение проекта вам недоступно');
  const last = Number(db.get('SELECT MAX(id) AS id FROM project_discussion WHERE project_id = ?', project.id)?.id || 0);
  db.run('INSERT INTO project_chat_reads (user_id, project_id, last_id) VALUES (?, ?, ?) ON CONFLICT(user_id, project_id) DO UPDATE SET last_id = excluded.last_id', actor.id, project.id, last);
  return {unread: 0};
}

// Блок «Сообщения по проектам» в личном кабинете.
// Непрочитанные: все новые сообщения внутреннего чата в проектах, где сотрудник участник (или админ — по всем проектам),
// плюс сообщения с его @упоминанием в любом проекте, где у него есть доступ к чату.
// Блок «Мои сообщения» в личном кабинете.
// «Для вас сообщение без ответа»:
//  - внутренний чат сотрудников: чужое сообщение в проекте, где сотрудник участник (админ — во всех проектах),
//    или сообщение с его @упоминанием; после него сотрудник сам в этом чате ещё не писал;
//  - чат с клиентом (если он сотруднику доступен): сообщение клиента из Telegram-группы проекта или письмо клиента,
//    после которого сотрудник сам клиенту в этом проекте ещё не отвечал.
// Прочтение (открытие чата) отметку не снимает — снимает только собственный ответ в этом чате.
const SERVICE_TEXT = 'Сообщение без текста';

function internalPending(db, state, actor, project) {
  if (!discussionAccess(db, state, actor, project)) return [];
  const all = actor.role === 'admin' || isParticipant(state, actor, project);
  const lastOwn = Number(db.get("SELECT MAX(id) AS id FROM project_discussion WHERE project_id = ? AND user_id = ? AND deleted_at = ''", project.id, actor.id)?.id || 0);
  return db.all("SELECT id, user_id, text, mentions, created_at FROM project_discussion WHERE project_id = ? AND id > ? AND user_id != ? AND deleted_at = '' ORDER BY id", project.id, lastOwn, actor.id)
    .filter(row => all || String(row.mentions || '').split(',').includes(actor.id))
    .map(row => ({id: String(row.id), userId: row.user_id, text: row.text, at: row.created_at, mentioned: String(row.mentions || '').split(',').includes(actor.id)}));
}

function clientPending(db, state, actor, project, bot) {
  const rights = clientRights(state, actor, project);
  if (!rights.see) return [];
  const events = [];
  const groups = bot ? groupsOf(db, bot, actor, state, project, rights) : [];
  const chats = new Set(groups.map(group => String(group.chatId)));
  for (const chatId of chats) {
    for (const row of db.all('SELECT id, crm_user_id, tg_name, text, sent_at FROM telegram_messages WHERE chat_id = ? ORDER BY id', chatId)) {
      if (!row.crm_user_id && String(row.text || '').trim() === SERVICE_TEXT) continue;
      events.push({id: 'tg-' + row.id, at: row.sent_at, fromClient: !row.crm_user_id, mine: row.crm_user_id === actor.id, author: row.crm_user_id ? '' : (row.tg_name || 'Клиент'), text: row.text});
    }
  }
  if (rights.mail) {
    for (const item of mailFeed(state, actor, project, rights)) {
      if (item.status === 'draft') continue;
      const raw = (state.externalMessages || []).find(message => message.id === item.id);
      events.push({id: 'mail-' + item.id, at: item.at, fromClient: item.direction === 'in', mine: item.direction === 'out' && raw?.authorId === actor.id, author: item.direction === 'in' ? (item.author || 'Клиент') : '', text: item.subject ? item.subject + ' — ' + item.text : item.text});
    }
    if (events.some(event => event.fromClient)) {
      // Journal-only replies have no corresponding client conversation.
      const reply = db.get(`SELECT MAX(at) AS at FROM project_client_log
        WHERE project_id = ? AND user_id = ? AND status = 'sent'
          AND channel IN ('email-project','email-personal')`, project.id, actor.id);
      if (reply.at) events.push({at: reply.at, mine: true});
    }
  }
  events.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  let lastMine = -1;
  events.forEach((event, index) => { if (event.mine) lastMine = index; });
  return events.slice(lastMine + 1).filter(event => event.fromClient);
}

// Shared projection for the dashboard and the CRM bell. Never return room URLs.
function meetingInvites(db, userId, state) {
  const rows=db.all(`SELECT m.id,m.actor,m.project,m.topic,m.created,m.mode,m.status,t.hidden_at,
    EXISTS(SELECT 1 FROM notifications n WHERE n.user_id=t.employee AND n.kind='team-meeting'
      AND n.ref_id=m.id AND n.read_at='') AS unread
    FROM team_meetings m JOIN team_meeting_members t ON t.meeting=m.id
    WHERE t.employee=? AND m.actor<>? AND m.status='open'`,
    userId,userId);
  if (!rows.length) return [];
  if (!state) {
    state=store.load(db);
    upgradeInPlace(state);
  }
  const user=state.users.find(u=>u.id===userId);
  if (!user || user.accountDisabled || user.active===false) return [];
  const allowed=new Map();
  return rows.flatMap(row=>{
    if (!allowed.has(row.project)) {
      const project=M.project(state,row.project);
      allowed.set(row.project,project && discussionAccess(db,state,user,project) ? project : null);
    }
    const project=allowed.get(row.project);
    if (!project) return [];
    const mode=row.mode==='yes'?'С записью':'Без записи';
    const action='Подключиться';
    return [{projectId:project.id,title:project.title || 'Проект',chat:'meeting',chatLabel:'Видеовстреча · '+mode,
      author:state.users.find(u=>u.id===row.actor)?.name || 'Сотрудник',preview:row.topic,at:row.created,
      messageId:row.id,action,hidden:!!row.hidden_at,unanswered:row.unread,fullProject:M.canProject(state,user,project.id)}];
  });
}

function inbox(db, user, ctx = {}) {
  const {state, actor} = snapshot(db, user);
  const names = new Map((state.users || []).map(item => [item.id, item.name || 'Сотрудник']));
  const items = [];
  for (const project of state.projects || []) {
    const title = (project.title || 'Проект').trim();
    const internal = internalPending(db, state, actor, project);
    if (internal.length) {
      const first = internal[0];
      const last = internal[internal.length - 1];
      items.push({
        projectId: project.id, title, chat: 'internal', chatLabel: 'Внутренний чат (сотрудники)',
        unanswered: internal.length,
        mentioned: internal.some(row => row.mentioned),
        author: names.get(first.userId) || 'Сотрудник',
        preview: String(first.text || '').replace(/\s+/g, ' ').slice(0, 140),
        at: last.at,
        messageId: first.id,
        fullProject: M.canProject(state, actor, project.id),
      });
    }
    const client = clientPending(db, state, actor, project, ctx.telegram);
    if (client.length) {
      const first = client[0];
      const last = client[client.length - 1];
      items.push({
        projectId: project.id, title, chat: 'client', chatLabel: 'Чат с клиентом',
        unanswered: client.length,
        mentioned: false,
        author: first.author || 'Клиент',
        preview: String(first.text || '').replace(/\s+/g, ' ').slice(0, 140),
        at: last.at,
        messageId: first.id,
        fullProject: M.canProject(state, actor, project.id),
      });
    }
  }
  items.push(...meetingInvites(db, actor.id, state).filter(item=>!item.hidden));
  items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return {total: items.reduce((sum, item) => sum + item.unanswered, 0), projects: new Set(items.map(item => item.projectId)).size, items};
}

function summary(db, user, projectId) {
  const {state, actor, project} = readState(db, user, projectId);
  return {discussionUnread: discussionAccess(db, state, actor, project) ? unreadCount(db, actor.id, project.id) : 0, discussion: discussionAccess(db, state, actor, project), client: clientRights(state, actor, project).see};
}

// ---------- Чат с клиентом ----------

function chatTitle(db, chatId) {
  return db.get('SELECT title FROM telegram_chats WHERE chat_id = ?', String(chatId))?.title || 'Группа';
}

function groupsOf(db, bot, user, state, project, rights) {
  const groups = [];
  const own = db.get("SELECT chat_id FROM telegram_links WHERE scope = 'project' AND project_id = ?", project.id);
  if (own && rights.see) groups.push({chatId: own.chat_id, title: chatTitle(db, own.chat_id), kind: 'project', label: 'Группа проекта'});
  const clients = clientsOf(state, project);
  for (const client of clients) {
    const link = db.get("SELECT chat_id FROM telegram_links WHERE scope = 'client' AND project_id = ?", client.id);
    if (link && bot.canSeeChat(user, link.chat_id)) groups.push({chatId: link.chat_id, title: chatTitle(db, link.chat_id), kind: 'client', label: 'Группа клиента ' + (client.name || client.company || ''), clientId: client.id});
  }
  return groups.map(group => ({...group, label: group.label.trim()}));
}

function mailFeed(state, actor, project, rights) {
  const ids = new Set(mailClients(state, actor, project, rights).map(client => client.id));
  const conversations = (state.conversations || []).filter(item => ids.has(item.clientId) && item.channelId === 'email' && !item.demo).map(item => item.id);
  const names = new Map((state.users || []).map(user => [user.id, user.name || '']));
  return (state.externalMessages || []).filter(item => conversations.includes(item.conversationId) && (item.status !== 'draft' || item.authorId === actor.id)).map(item => ({
    id: item.id,
    channel: 'email',
    direction: item.direction === 'inbound' ? 'in' : 'out',
    author: item.direction === 'inbound' ? (item.from || 'Клиент') : (names.get(item.authorId) || 'Сотрудник'),
    at: item.at,
    subject: item.subject || '',
    text: item.text || '',
    status: item.status || '',
    error: item.error || '',
  }));
}

function clientChat(db, user, projectId, ctx = {}) {
  const {state, actor, project} = readState(db, user, projectId);
  const rights = clientRights(state, actor, project);
  if (!rights.see) throw new HttpError(403, 'Чат с клиентом этого проекта вам недоступен');
  const bot = ctx.telegram;
  const tgStatus = bot ? bot.status(actor) : {connected: false};
  const groups = bot ? groupsOf(db, bot, actor, state, project, rights) : [];
  const feed = [];
  if (bot && tgStatus.connected) {
    for (const group of groups) {
      for (const message of bot.messages(actor, group.chatId)) {
        feed.push({id: 'tg-' + message.id, channel: 'telegram', direction: message.fromCrm ? 'out' : 'in', author: message.author, at: message.sentAt, text: message.text, kind: message.kind, fileName: message.fileName, fileId: message.hasFile ? message.id : 0, group: group.title});
      }
    }
  }
  const targets = rights.mail ? mailTargets(state, actor, project, rights) : new Map();
  if (rights.mail) {
    feed.push(...mailFeed(state, actor, project, rights));
    // Only new journal-only messages. Historical email rows duplicate client history.
    const names = new Map(state.users.map(user => [user.id, user.name]));
    for (const row of db.all("SELECT * FROM project_client_log WHERE project_id = ? AND channel IN ('email-project','email-personal') AND (user_id = ? OR (channel = 'email-project' AND status = 'sent')) ORDER BY id DESC", project.id, actor.id)) {
      // Removing a recipient stops sharing, but preserves the author's history.
      if (row.user_id !== actor.id && (!targets.has(row.target) ||
        !(project.recipients || []).some(r => String(r.email || '').trim().toLowerCase() === row.target))) continue;
      feed.push({id: 'project-mail-' + row.id, channel: 'email', direction: 'out',
        author: names.get(row.user_id) || 'Сотрудник', at: row.at, subject: row.subject,
        text: row.text, status: row.status, error: row.error});
    }
  }
  feed.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const inbox = ctx.inbox ? ctx.inbox.status() : {configured: false};
  const candidates = bot && rights.link && !groups.some(group => group.kind === 'project')
    ? bot.visibleChats(actor).filter(chat => !chat.link).map(chat => ({chatId: chat.chatId, title: chat.title}))
    : [];
  return {
    project: {id: project.id, title: project.title},
    rights,
    clientVisible: true,
    clients: clientsOf(state, project).map(client => ({id: client.id, name: client.name || client.company || 'Клиент'})),
    telegram: {connected: Boolean(tgStatus.connected), mock: Boolean(tgStatus.mock), botUsername: tgStatus.botUsername || '', groups, candidates},
    mail: {
      send: Boolean(ctx.mailConfigured),
      receive: {configured: Boolean(inbox.configured), ok: inbox.ok, lastCheck: inbox.lastCheck || '', error: inbox.configured && inbox.ok === false ? String(inbox.error || '') : ''},
      emails: [...targets.keys()],
      canSend: rights.mail,
    },
    feed: feed.slice(-300),
  };
}

function logSend(db, project, userId, channel, target, subject, text, status, error, attachment = null) {
  const attJson = attachment ? JSON.stringify({id: attachment.id, name: attachment.name, mime: attachment.mime, size: attachment.size}) : '';
  db.run('INSERT INTO project_client_log (project_id, user_id, channel, target, subject, text, status, error, at, attachment_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', project, userId, channel, target, subject || '', text, status, error || '', now(), attJson);
}

function loadProjectClientFile(db, user, projectId, fileId, ctx = {}) {
  if (!fileId) return null;
  const chatFiles = require('./chat-files.cjs');
  const file = chatFiles.download(db, ctx.databasePath, user, fileId, ctx);
  if (file.scope !== 'project-client' || file.refId !== projectId) throw new HttpError(403, 'Файл не относится к этому проекту');
  return file;
}

async function sendTelegram(db, user, projectId, body, ctx = {}) {
  const bot = ctx.telegram;
  if (!bot) throw new HttpError(500, 'Telegram не запущен');
  const {state, actor, project} = readState(db, user, projectId);
  const rights = clientRights(state, actor, project);
  if (!rights.see) throw new HttpError(403, 'Чат с клиентом этого проекта вам недоступен');
  const group = groupsOf(db, bot, actor, state, project, rights).find(item => item.chatId === String(body?.chatId || ''));
  if (!group) throw new HttpError(400, 'Группа не подключена к этому проекту');
  if (!bot.status(actor).connected) throw new HttpError(400, 'Telegram-бот не подключён');
  const label = 'группа «' + group.title + '»';
  if (String(body?.confirmTo || '') !== label) throw new HttpError(400, 'Подтвердите получателя');
  const uploaded = loadProjectClientFile(db, user, project.id, String(body?.fileId || '').trim(), ctx);
  const text = String(body?.text ?? '').trim();
  if (!text && !uploaded) throw new HttpError(400, 'Введите сообщение или прикрепите файл');
  const attMeta = uploaded ? {id: uploaded.id, name: uploaded.name, mime: uploaded.mime, size: uploaded.size, url: uploaded.url} : null;
  try {
    await bot.send(actor, group.chatId, text, uploaded ? {file: uploaded} : {});
  } catch (error) {
    logSend(db, project.id, actor.id, 'telegram', group.title, '', text.slice(0, 3500), 'error', String(error?.message || ''), attMeta);
    throw error;
  }
  logSend(db, project.id, actor.id, 'telegram', group.title, '', text.slice(0, 3500), 'sent', '', attMeta);
  return clientChat(db, user, projectId, ctx);
}

async function sendMail(db, user, projectId, body, mailer, ctx = {}) {
  const authorized = actor => actor.active !== false && !actor.accountDisabled &&
    !actor.mustChangePassword && (!ctx.sessionCurrent || ctx.sessionCurrent());
  const uploaded = loadProjectClientFile(db, user, projectId, String(body?.fileId || '').trim(), ctx);
  const attMeta = uploaded ? {id: uploaded.id, name: uploaded.name, mime: uploaded.mime, size: uploaded.size, url: uploaded.url} : null;
  const prepared = db.transaction(() => {
    const {state, actor, project} = readState(db, user, projectId);
    if (!authorized(actor)) throw new HttpError(401, 'Нужно войти');
    const rights = clientRights(state, actor, project);
    if (!rights.mail) throw new HttpError(403, 'Писать клиенту на почту из проекта может руководитель, РП или менеджер клиента');
    const targets = mailTargets(state, actor, project, rights);
    const to = clip(body?.to || targets.keys().next().value || '', 200).toLowerCase();
    if (!to || !targets.has(to)) throw new HttpError(400, 'Можно написать только на почту клиента проекта или адресата проекта');
    if (clip(body?.confirmTo, 200).toLowerCase() !== to) throw new HttpError(400, 'Подтвердите получателя');
    let text = String(body?.text ?? '').trim();
    if (!text && !uploaded) throw new HttpError(400, 'Введите текст письма или прикрепите файл');
    if (!text && uploaded) text = 'Во вложении: ' + uploaded.name;
    if (text.length > MAIL_MAX) throw new HttpError(400, 'Письмо длиннее ' + MAIL_MAX + ' символов');
    const subject = clip(body?.subject, 180) || 'Проект «' + project.title + '»';
    return {projectId: project.id, ...targets.get(to), to, subject, text};
  });
  const finish = (status, error) => command(db, user, (state, actor) => {
    // SMTP may have yielded while contacts or rights changed. Never rebind.
    const project = state.projects.find(item => item.id === prepared.projectId);
    const rights = project && authorized(actor) && clientRights(state, actor, project);
    const current = rights?.mail && mailTargets(state, actor, project, rights).get(prepared.to);
    const client = prepared.clientId && current?.clientId === prepared.clientId
      ? state.clients.find(item => item.id === prepared.clientId) : null;
    const channel = !current || (!client && prepared.clientId) ? 'email-personal' : prepared.channel;
    logSend(db, prepared.projectId, actor.id, channel, prepared.to, prepared.subject, prepared.text, status, error, attMeta);
    if (client) outbound.remember(state, actor, client, {channel: 'почта', toLabel: prepared.to, text: prepared.text, subject: prepared.subject, status, error, attachment: attMeta});
    return {canRefresh: Boolean(current)};
  });
  if (!mailer?.settings?.configured) {
    finish('draft', outbound.MAIL_OFF);
    throw new HttpError(400, outbound.MAIL_OFF);
  }
  try {
    const attachments = uploaded ? [{name: uploaded.name, mime: uploaded.mime, bytes: uploaded.bytes}] : [];
    await mailer.send({to: prepared.to, subject: prepared.subject, text: prepared.text, attachments});
  } catch (error) {
    finish('error', String(error?.message || 'Письмо не ушло'));
    throw new HttpError(502, String(error?.message || 'Письмо не ушло'));
  }
  // SMTP accepted the message. Losing access must not suggest a retry or disclose the chat.
  if (!finish('sent').canRefresh) return {sent: true};
  return clientChat(db, user, projectId, ctx);
}

function markClientRead(db, user, projectId, ctx = {}) {
  const bot = ctx.telegram;
  const {state, actor, project} = readState(db, user, projectId);
  const rights = clientRights(state, actor, project);
  if (!rights.see) throw new HttpError(403, 'Чат с клиентом этого проекта вам недоступен');
  if (!bot) return {unread: 0};
  for (const group of groupsOf(db, bot, actor, state, project, rights)) bot.markRead(actor, group.chatId);
  return {ok: true};
}

module.exports = {meetingInvites, readState, discussion, postDiscussion, deleteDiscussion, markDiscussionRead, summary, clientChat, sendTelegram, sendMail, markClientRead, discussionAccess, clientRights, mentionsIn, inbox};
