// Окно «Подключить Telegram-группу» во вкладке «Чат с клиентом» проекта.
// Каналы подключения группы: telegram (работает) и max (заложен на потом, пока «скоро»).
// Группу можно указать числом (chat_id, у групп он отрицательный), @username или ссылкой t.me/username,
// либо выбрать из списка групп, где бот уже видел сообщения или своё добавление.
const {HttpError} = require('./errors.cjs');

const CHANNELS = [
  {id: 'telegram', label: 'Telegram', available: true},
  {id: 'max', label: 'МАКС', available: false},
];

function parseGroupInput(raw) {
  let value = String(raw || '').trim();
  if (!value) throw new HttpError(400, 'Введите номер группы (chat_id), @username или ссылку t.me/…');
  value = value.replace(/^(chat[_ ]?id)\s*[:=]\s*/i, '').trim();
  const link = value.match(/^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/(.+)$/i);
  if (link) {
    const tail = link[1].replace(/[?#].*$/, '').replace(/\/+$/, '');
    if (/^(\+|joinchat\/)/i.test(tail) || /^c\//i.test(tail)) {
      throw new HttpError(400, 'По ссылке-приглашению бот не может узнать группу. Вставьте номер группы (chat_id) или выберите её из списка ниже.');
    }
    value = '@' + tail.split('/')[0];
  }
  if (/^-?\d{5,20}$/.test(value)) return {kind: 'id', value};
  if (/^@?[A-Za-z][A-Za-z0-9_]{3,31}$/.test(value)) return {kind: 'username', value: '@' + value.replace(/^@/, '')};
  throw new HttpError(400, 'Не понял, что это за группа. Вставьте номер вида -1001234567890, @username или ссылку t.me/username.');
}

function telegramErrorText(error) {
  const text = String(error?.description || error?.message || '');
  if (/chat not found/i.test(text)) return 'Telegram не нашёл такую группу. Проверьте номер или @username и что бот добавлен в группу.';
  if (/bot is not a member|bot was kicked|Forbidden/i.test(text)) return 'Бот не состоит в этой группе. Добавьте бота в группу и повторите.';
  if (/not enough rights/i.test(text)) return 'У бота недостаточно прав в этой группе.';
  return text ? 'Telegram ответил: ' + text.slice(0, 200) : 'Telegram не ответил';
}

// Вызов Bot API с текстом ошибки Telegram (общий call скрывает описание).
async function tgCall(bot, method, body) {
  if (bot.memory) {
    const data = await bot.memory.call(method, body);
    if (!data.ok) { const e = new HttpError(400, telegramErrorText(data)); e.description = data.description; throw e; }
    return data.result;
  }
  const token = bot.token();
  if (!token) throw new HttpError(400, 'Бот Telegram не подключён на сервере');
  let response;
  try {
    response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body || {})});
  } catch {
    throw new HttpError(502, 'Нет связи с Telegram');
  }
  let data = {};
  try { data = await response.json(); } catch { data = {}; }
  if (!data.ok) throw new HttpError(502, telegramErrorText(data));
  return data.result;
}

const {M} = require('./models.cjs');

function linkOf(db, chatId) {
  const rows = db.all('SELECT scope, project_id FROM telegram_links WHERE chat_id = ?', String(chatId));
  return rows.length > 1 ? {scope: 'ambiguous'} : rows[0] || null;
}

function canMove(state, actor, link) {
  if (!link) return true;
  if (link.scope === 'team') return !link.project_id && actor.role === 'admin';
  if (link.scope === 'client') return actor.role === 'admin' && state.clients.some(c => c.id === link.project_id);
  return link.scope === 'project' && M.project(state, link.project_id) &&
    (actor.role === 'admin' || M.canManage(state, actor, link.project_id));
}

function sourceLink(db, state, actor, id) {
  const link = linkOf(db, id);
  if (!canMove(state, actor, link)) throw new HttpError(403, 'Группа недоступна для подключения');
  return link;
}

// Both callers hold BEGIN IMMEDIATE and reload the actor before assigning.
function assignGroup(db, state, actor, id, scope, projectId, body) {
  const source = sourceLink(db, state, actor, id);
  const target = db.get('SELECT chat_id FROM telegram_links WHERE scope = ? AND project_id = ?', scope, projectId);
  if (target?.chat_id === id) return;
  if (target) sourceLink(db, state, actor, target.chat_id);
  const expected = JSON.stringify([id, source?.scope, source?.project_id, scope, projectId, target?.chat_id]);
  if (body?.expected !== undefined && body.expected !== expected) {
    throw new HttpError(409, 'Привязка изменилась. Обновите список групп.');
  }
  if ((source || target) && !(body?.replace === true && body.expected === expected)) {
    const from = source ? 'Группа уже подключена: ' + linkLabel(state, source).title + '. ' : '';
    const swap = target ? 'Текущая группа «' + (db.get('SELECT title FROM telegram_chats WHERE chat_id = ?', target.chat_id)?.title || target.chat_id) + '» будет отключена. ' : '';
    const error = new HttpError(409, from + swap + 'Подключить группу вместе с историей и вложениями?');
    error.groupConfirmation = expected;
    throw error;
  }
  if (source) db.run('DELETE FROM telegram_links WHERE chat_id = ?', id);
  db.run('INSERT INTO telegram_links (scope, project_id, chat_id) VALUES (?, ?, ?) ON CONFLICT(scope, project_id) DO UPDATE SET chat_id = excluded.chat_id', scope, projectId, id);
}

function linkLabel(state, link) {
  if (!link) return null;
  if (link.scope === 'team') return {scope: 'team', title: 'Командный чат'};
  if (link.scope === 'project') {
    const project = (state.projects || []).find(item => item.id === link.project_id);
    return {scope: 'project', projectId: link.project_id, title: 'проект «' + (project?.title || 'без названия').trim() + '»'};
  }
  if (link.scope === 'client') {
    const client = (state.clients || []).find(item => item.id === link.project_id);
    return {scope: 'client', title: 'группа клиента ' + (client?.name || client?.company || '').trim()};
  }
  return {scope: link.scope, title: link.scope};
}

async function inspect(bot, ref) {
  const chat = await tgCall(bot, 'getChat', {chat_id: ref});
  if (!chat || !['group', 'supergroup'].includes(chat.type)) {
    throw new HttpError(400, chat?.type === 'channel' ? 'Это канал, а не группа. Нужна группа Telegram с клиентом.' : 'Это личный чат, а не группа. Нужна группа Telegram с клиентом.');
  }
  const me = await tgCall(bot, 'getMe', {});
  let member = null;
  try { member = await tgCall(bot, 'getChatMember', {chat_id: chat.id, user_id: me.id}); } catch { member = null; }
  const status = member?.status || 'unknown';
  const inGroup = ['creator', 'administrator', 'member', 'restricted'].includes(status);
  const isAdmin = ['creator', 'administrator'].includes(status);
  const readsAll = Boolean(me.can_read_all_group_messages);
  return {
    chatId: String(chat.id),
    title: String(chat.title || chat.username || 'Группа').slice(0, 200),
    username: chat.username || '',
    type: chat.type,
    bot: {
      username: me.username ? '@' + me.username : '',
      inGroup,
      status,
      isAdmin,
      readsAll,
      seesMessages: inGroup && (isAdmin || readsAll),
    },
  };
}

function rememberChat(db, info) {
  db.run(
    'INSERT INTO telegram_chats (chat_id, title, username, chat_type, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET title = excluded.title, username = excluded.username, chat_type = excluded.chat_type',
    info.chatId, info.title, info.username || '', info.type, new Date().toISOString(),
  );
}

function recentGroups(db, state, projectId, actor) {
  const rows = db.all(`SELECT c.chat_id, c.title, c.username, c.chat_type, c.updated_at,
      (SELECT MAX(sent_at) FROM telegram_messages m WHERE m.chat_id = c.chat_id) AS last_message
    FROM telegram_chats c WHERE c.chat_type IN ('group', 'supergroup')`);
  return rows.map(row => {
    const source = linkOf(db, row.chat_id);
    if (!canMove(state, actor, source)) return null;
    const link = linkLabel(state, source);
    return {
      chatId: row.chat_id,
      title: row.title || 'Группа',
      username: row.username || '',
      lastSeen: row.last_message || row.updated_at || '',
      link,
      thisProject: Boolean(link && link.scope === 'project' && link.projectId === projectId),
    };
  }).filter(Boolean).sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen))).slice(0, 20);
}

module.exports = {CHANNELS, parseGroupInput, tgCall, inspect, rememberChat, linkOf, linkLabel, recentGroups, assignGroup};

function requireBot(bot) {
  if (!bot) throw new HttpError(500, 'Telegram не запущен');
  if (!bot.connected()) throw new HttpError(400, 'Бот Telegram не подключён на сервере');
}

function createGroupConnect({db, projectChat}) {
  function access(user, projectId, needLink) {
    const {state, actor, project} = projectChat.readState(db, user, projectId);
    const rights = projectChat.clientRights(state, actor, project);
    if (!rights.see) throw new HttpError(403, 'Чат с клиентом этого проекта вам недоступен');
    if (needLink && !rights.link) throw new HttpError(403, 'Подключить или отключить группу может руководитель проекта или администратор');
    return {state, actor, project};
  }

  function overview(user, projectId, bot) {
    const {state, actor, project} = access(user, projectId, false);
    const rights = projectChat.clientRights(state, actor, project);
    const own = db.get("SELECT chat_id FROM telegram_links WHERE scope = 'project' AND project_id = ?", project.id);
    const connected = own ? {chatId: own.chat_id, title: db.get('SELECT title FROM telegram_chats WHERE chat_id = ?', own.chat_id)?.title || 'Группа'} : null;
    const canList = rights.link;
    return {
      channels: CHANNELS,
      canLink: rights.link,
      botConnected: Boolean(bot && bot.connected()),
      connected,
      recent: canList ? recentGroups(db, state, project.id, actor) : [],
    };
  }

  async function resolve(bot, body) {
    requireBot(bot);
    let ref;
    if (body?.chatId) ref = String(body.chatId).trim();
    else ref = parseGroupInput(body?.input).value;
    if (!/^-?\d{5,20}$/.test(ref) && !/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(ref)) ref = parseGroupInput(ref).value;
    return inspect(bot, ref);
  }

  async function check(user, projectId, body, bot) {
    access(user, projectId, true);
    const info = await resolve(bot, body);
    const {state, actor, project} = access(user, projectId, true);
    const link = linkLabel(state, sourceLink(db, state, actor, info.chatId));
    rememberChat(db, info);
    return {...info, link, linkedHere: Boolean(link && link.scope === 'project' && link.projectId === project.id)};
  }

  async function connect(user, projectId, body, bot) {
    access(user, projectId, true);
    const info = await resolve(bot, body);
    const {actor, project} = db.transaction(() => {
      const current = access(user, projectId, true);
      sourceLink(db, current.state, current.actor, info.chatId);
      if (!info.bot.inGroup) throw new HttpError(400, 'Бот ' + (info.bot.username || '') + ' не состоит в группе «' + info.title + '». Добавьте его в группу и повторите.');
      rememberChat(db, info);
      assignGroup(db, current.state, current.actor, info.chatId, 'project', current.project.id, body);
      return current;
    });
    return {ok: true, group: {chatId: info.chatId, title: info.title}, bot: info.bot, chat: projectChat.clientChat(db, actor, project.id, {telegram: bot})};
  }

  function disconnect(user, projectId, bot) {
    const {actor, project} = access(user, projectId, true);
    db.run("DELETE FROM telegram_links WHERE scope = 'project' AND project_id = ?", project.id);
    return {ok: true, chat: projectChat.clientChat(db, actor, project.id, {telegram: bot})};
  }

  async function test(user, projectId, bot) {
    const {state, actor, project} = access(user, projectId, true);
    requireBot(bot);
    const own = db.get("SELECT chat_id FROM telegram_links WHERE scope = 'project' AND project_id = ?", project.id);
    if (!own) throw new HttpError(400, 'Сначала подключите группу');
    const title = db.get('SELECT title FROM telegram_chats WHERE chat_id = ?', own.chat_id)?.title || 'Группа';
    const text = 'Тестовое сообщение из CRM АктивПрофи: группа подключена к проекту «' + String(project.title || '').trim() + '». Отвечать не нужно.';
    const result = await tgCall(bot, 'sendMessage', {chat_id: own.chat_id, text});
    const sentAt = new Date((result?.date || Math.floor(Date.now() / 1000)) * 1000).toISOString();
    db.run(
      'INSERT INTO telegram_messages (chat_id, message_id, tg_user_id, tg_username, tg_name, crm_user_id, text, kind, file_id, file_name, reply_to, edited, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?) ON CONFLICT(chat_id, message_id) DO NOTHING',
      String(own.chat_id), String(result?.message_id || ''), '', '', actor.name || '', actor.id, text, 'text', '', '', '', sentAt,
    );
    db.run('INSERT INTO project_client_log (project_id, user_id, channel, target, subject, text, status, error, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', project.id, actor.id, 'telegram', title, '', text, 'sent', '', new Date().toISOString());
    return {ok: true, group: {chatId: own.chat_id, title}, chat: projectChat.clientChat(db, actor, project.id, {telegram: bot})};
  }

  return {overview, check, connect, disconnect, test};
}

module.exports.createGroupConnect = createGroupConnect;
