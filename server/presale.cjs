// Пресейл: заявки на первичный технический аудит, ЛК пресейла, чек-листы, вопросы клиенту, оценка и табель.
// Регламент пресейла (ред. 1 от 07.12.2026). Заявки хранятся в своей таблице, а не в общем снимке CRM:
// пресейл видит только назначенные ему заявки и урезанную карточку клиента, без телефонов, цен и КП.
const crypto = require('node:crypto');
const {M, Communications} = require('./models.cjs');
const store = require('./store.cjs');
const {HttpError} = require('./errors.cjs');
const notify = require('./notify.cjs');
const {contactKeys} = require('./contacts.cjs');
const {upgradeInPlace} = require('./guard.cjs');
const {command} = require('./service.cjs');
const outbound = require('./outbound.cjs');
const lists = require('./presale-checklists.cjs');

const STATUSES = {
  new: 'Новая заявка',
  prep: 'Подготовка к встрече',
  meeting: 'Встреча проведена',
  questions: 'Вопросы у клиента',
  answers: 'Ответы получены',
  estimate: 'Оценка готова',
  accepted: 'Оценка принята',
  cancelled: 'Отменена',
};
const CLOSED = new Set(['accepted', 'cancelled']);
const HOUR_KINDS = {prep: 'Подготовка к встрече', meeting: 'Встреча', questions: 'Список вопросов', estimate: 'Подготовка оценки'};
const MARKS = new Set(['open', 'known', 'answered', 'na']);
const ESTIMATE_TEXT = ['solution', 'scope', 'exclusions', 'deadlines', 'risks', 'assumptions', 'openQuestions'];


const clip = (value, max) => String(value ?? '').trim().slice(0, max);
const now = () => new Date().toISOString();
const isDay = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));

function readRow(row) {
  if (!row) return null;
  const data = JSON.parse(row.data);
  return {...data, id: row.id, seq: row.seq, clientId: row.client_id, presaleId: row.presale_id, managerId: row.manager_id, developerId: row.developer_id, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at};
}

function getRequest(db, id) {
  return readRow(db.get('SELECT * FROM presale_requests WHERE id = ?', String(id || '')));
}

function allRequests(db) {
  return db.all('SELECT * FROM presale_requests ORDER BY seq DESC').map(readRow);
}

function writeRequest(db, request) {
  request.updatedAt = now();
  const {id, seq, clientId, presaleId, managerId, developerId, status, createdAt, updatedAt, ...data} = request;
  db.run(
    'INSERT INTO presale_requests (id, seq, client_id, presale_id, manager_id, developer_id, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET client_id = excluded.client_id, presale_id = excluded.presale_id, manager_id = excluded.manager_id, developer_id = excluded.developer_id, status = excluded.status, data = excluded.data, updated_at = excluded.updated_at',
    id, seq, clientId, presaleId || '', managerId || '', developerId || '', status, JSON.stringify(data), createdAt, updatedAt,
  );
  return request;
}

function snapshot(db, user) {
  const state = store.load(db);
  upgradeInPlace(state);
  const actor = state.users.find(item => item.id === user.id);
  if (!actor || actor.active === false) throw new HttpError(401, 'Нужно войти');
  return {state, actor};
}

// Кто что может по заявке. manage — ставит и правит заявку (админ или менеджер этого клиента),
// work — назначенный пресейл, review — указанный в заявке разработчик.
function access(state, user, request) {
  const client = (state.clients || []).find(item => item.id === request.clientId);
  const admin = user.role === 'admin';
  const manage = admin || (M.has(state, user, 'presale.assign') && !!client && M.canClient(state, user, client));
  const work = admin || (request.presaleId === user.id && M.has(state, user, 'presale.work'));
  const review = admin || (!!request.developerId && request.developerId === user.id && M.has(state, user, 'presale.review'));
  const see = manage || work || review;
  return {see, manage, work, review, readMail: manage || work,
    mail: manage || (work && request.mailByPresale !== false), open: !CLOSED.has(request.status)};
}

function assertSee(state, user, request) {
  if (!request) throw new HttpError(404, 'Заявка не найдена');
  const rights = access(state, user, request);
  if (!rights.see) throw new HttpError(403, 'Эта заявка вам не назначена');
  return rights;
}

// Видит ли сотрудник группу Telegram клиента: по карточке клиента или по открытой заявке пресейла.
function canSeeClientChat(db, user, clientId) {
  const {state, actor} = snapshot(db, user);
  const client = (state.clients || []).find(item => item.id === clientId);
  if (!client) return false;
  if (actor.role === 'admin' || M.canClient(state, actor, client)) return true;
  // Руководитель и РП проекта клиента видят его группу прямо из карточки проекта.
  if (client.project && M.canManage(state, actor, client.project)) return true;
  return db.all('SELECT * FROM presale_requests WHERE client_id = ?', clientId).map(readRow).some(request => {
    const rights = access(state, actor, request);
    return rights.see && rights.open;
  });
}

function canLinkClientChat(db, user, clientId) {
  const {state, actor} = snapshot(db, user);
  const client = (state.clients || []).find(item => item.id === clientId);
  return !!client && (actor.role === 'admin' || (M.has(state, actor, 'presale.assign') && M.canClient(state, actor, client)) || (!!client.project && M.canManage(state, actor, client.project)));
}

function maskPhones(text) {
  return String(text || '').replace(/(?:\+?\d[\d\s().-]{8,}\d)/g, match => (match.replace(/\D/g, '').length >= 10 ? '••• скрыт •••' : match));
}

function clientEmails(state, client) {
  const project = client.project ? M.project(state, client.project) : null;
  const fromCard = contactKeys(client).filter(key => key.kind === 'email').map(key => key.value);
  const fromProject = (project?.recipients || []).map(item => String(item.email || '').trim().toLowerCase());
  return [...new Set([...fromCard, ...fromProject])].filter(value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
}

// Карточка клиента для пресейла: без телефонов, сумм, КП и служебных полей базы.
// ingestMail и outbound.remember также пишут превью переписки в заметки клиента.
function isMailNote(note, users) {
  if (/^Почта · .{0,10}: Входящее письмо от /.test(note)) return true;
  // Проверяем заголовок самой записи, не цитаты внутри заметки.
  const outgoing = /^(.*?) · \d{4}-\d{2}-\d{2}: (?:Не отправлено|Отправлено) \(почта\) кому /s.exec(note);
  if (!outgoing) return false;
  const author = outgoing[1];
  return !/[:·\r\n]/.test(author) || users?.some(user => user.name === author);
}

function safeClient(state, client, rights) {
  if (!client) return null;
  const stage = M.stage(state, client);
  const project = client.project ? M.project(state, client.project) : null;
  return {
    id: client.id,
    name: client.name || '',
    company: client.company || '',
    source: client.source || '',
    stage: stage?.name || client.stage || '',
    task: maskPhones(client.clientTask || client.description || ''),
    managerComment: maskPhones(client.kpManagerComment || ''),
    project: project?.title || '',
    emails: rights.mail ? clientEmails(state, client) : [],
    notes: (client.notes || []).filter(note => rights.readMail || !isMailNote(note, state.users)).slice(0, 12)
      .map(note => maskPhones(note).slice(0, 600)),
  };
}

function addWorkDays(day, count) {
  const date = new Date(day + 'T12:00:00Z');
  let left = count;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const dow = date.getUTCDay();
    if (dow !== 0 && dow !== 6) left -= 1;
  }
  return date.toISOString().slice(0, 10);
}

function estimateDue(request) {
  const days = lists.CATEGORIES[request.category]?.days || 0;
  if (!days || !isDay(request.answersReceivedAt)) return '';
  return addWorkDays(request.answersReceivedAt, days);
}

function hoursUsed(request) {
  return Math.round((request.timesheet || []).reduce((sum, row) => sum + (Number(row.hours) || 0), 0) * 100) / 100;
}

function openQuestions(request) {
  const marks = request.checklist || {};
  const fromList = lists.questionsFor(request.category).filter(item => (marks[item.id]?.state || 'open') === 'open')
    .map(item => ({id: item.id, text: item.text, topic: item.topic, star: item.star}));
  const custom = (request.customQuestions || []).map(item => ({id: item.id, text: item.text, topic: lists.TOPICS.includes(item.topic) ? item.topic : 'Процессы', star: false}));
  return [...fromList, ...custom];
}

function ruDate(day) {
  if (!isDay(day)) return '';
  const [y, m, d] = day.split('-');
  return d + '.' + m + '.' + y;
}

// Письмо клиенту по шаблону раздела 5 регламента. Цену и сроки в письме не называем.
function letter(state, request, sender) {
  const client = (state.clients || []).find(item => item.id === request.clientId) || {};
  const meetingDay = String(request.meetingAt || '').slice(0, 10) || M.today();
  const due = isDay(request.answersDue) ? request.answersDue : addWorkDays(M.today(), 3);
  const questions = openQuestions(request);
  const blocks = [];
  let n = 0;
  for (const topic of lists.TOPICS) {
    const rows = questions.filter(item => item.topic === topic);
    if (!rows.length) continue;
    blocks.push(topic + ':\n' + rows.map(item => (++n) + '. ' + item.text).join('\n'));
  }
  const consent = request.recordingConsent === 'no' ? '' : 'Встреча записана с вашего согласия, запись используем только для подготовки решения.\n\n';
  const greeting = String(client.name || '').trim() ? 'Здравствуйте, ' + String(client.name).trim().split(/\s+/).slice(0, 2).join(' ') + '!' : 'Здравствуйте!';
  const text = greeting + '\n\nСпасибо за встречу. ' + consent +
    'Чтобы подготовить для вас точное решение, просим ответить на вопросы ниже. Они помогут нам понять объёмы и подобрать подходящую архитектуру.\n\n' +
    (blocks.join('\n\n') || '(вопросы ещё не отмечены в чек-листе)') +
    '\n\nКак удобнее ответить: письмом, голосовым сообщением или на коротком звонке, на ваше усмотрение. Если на какой-то вопрос ответа пока нет, так и напишите, это тоже ответ. Приблизительные цифры лучше, чем отсутствие цифр.\n\n' +
    'Будем благодарны за ответы до ' + ruDate(due) + '. Если нужна помощь с формулировками или какой-то вопрос непонятен, напишите мне.\n\nС уважением,\n' + (sender?.name || 'Менеджер') + ', ООО «АктивПрофи»';
  return {subject: 'Уточняющие вопросы по итогам встречи ' + ruDate(meetingDay) + ' [ПС-' + request.seq + ']', text, count: questions.length};
}

function userName(state, id) {
  return (state.users || []).find(item => item.id === id)?.name || '';
}

function chatRows(db, state, requestId) {
  return db.all('SELECT * FROM presale_chat WHERE request_id = ? ORDER BY id DESC LIMIT 200', requestId).reverse()
    .map(row => ({id: row.id, userId: row.user_id, author: userName(state, row.user_id) || 'Сотрудник', text: row.text, at: row.at}));
}

function telegramOf(db, clientId) {
  const link = db.get("SELECT chat_id FROM telegram_links WHERE scope = 'client' AND project_id = ?", clientId);
  if (!link) return null;
  const chat = db.get('SELECT chat_id, title FROM telegram_chats WHERE chat_id = ?', link.chat_id);
  return {chatId: link.chat_id, title: chat?.title || 'Группа'};
}

function view(db, state, actor, request, ctx = {}) {
  const rights = access(state, actor, request);
  const client = (state.clients || []).find(item => item.id === request.clientId);
  const meetingLink = Communications.meetingUrl('telemost', request.meetingLink)?.href || '';
  const meetings = (state.communications || []).filter(item => item.kind === 'meeting' && item.entityType === 'client' && item.entityId === request.clientId)
    .map(item => {
      const link = Communications.meetingUrl(item.provider, item.link)?.href || '';
      const provider = link ? (item.provider === 'zoom' ? 'Zoom' : 'Яндекс Телемост') : 'Встреча';
      return {title: item.title || 'Встреча', provider, link, linkUnavailable: !!item.link && !link,
        at: item.createdAt || '', summary: clip(item.summary || '', 4000)};
    });
  const telegram = telegramOf(db, request.clientId);
  const used = hoursUsed(request);
  const approved = Number(request.overLimitApproved?.hours) || 0;
  return {
    id: request.id,
    seq: request.seq,
    clientId: request.clientId,
    presaleId: request.presaleId,
    managerId: request.managerId,
    developerId: request.developerId,
    status: request.status,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
    createdBy: request.createdBy,
    category: request.category,
    hourLimit: request.hourLimit,
    meetingAt: request.meetingAt,
    recordingConsent: request.recordingConsent,
    brief: request.brief,
    mailByPresale: request.mailByPresale,
    checklist: request.checklist,
    customQuestions: request.customQuestions,
    meetingNotes: request.meetingNotes,
    answers: request.answers,
    answersDue: request.answersDue,
    answersReceivedAt: request.answersReceivedAt,
    questionsReadyAt: request.questionsReadyAt,
    estimate: request.estimate,
    timesheet: request.timesheet,
    overLimitApproved: request.overLimitApproved,
    aiCheck: request.aiCheck,
    history: request.history,
    inbox: rights.readMail ? request.inbox || [] : [],
    letters: rights.readMail ? request.letters || [] : [],
    meetingLink,
    meetingLinkUnavailable: !!request.meetingLink && !meetingLink,
    number: 'ПС-' + request.seq,
    statusName: STATUSES[request.status] || request.status,
    categoryName: lists.CATEGORIES[request.category]?.name || 'Категория не выбрана',
    categoryGroup: lists.CATEGORIES[request.category]?.group || '',
    estimateDays: lists.CATEGORIES[request.category]?.days || 0,
    estimateDue: estimateDue(request),
    presaleName: userName(state, request.presaleId),
    managerName: userName(state, request.managerId),
    developerName: userName(state, request.developerId),
    client: safeClient(state, client, rights),
    rights,
    sections: lists.checklist(request.category),
    hoursUsed: used,
    hoursLeft: Math.round(((Number(request.hourLimit) || 0) + approved - used) * 100) / 100,
    openCount: openQuestions(request).length,
    letter: letter(state, request, request.presaleId === actor.id && !rights.manage ? actor : (state.users || []).find(item => item.id === request.managerId) || actor),
    meetings,
    telegram: telegram && rights.open ? telegram : (telegram && rights.manage ? telegram : null),
    chat: chatRows(db, state, request.id),
  };
}

function overview(db, user, ctx = {}) {
  const {state, actor} = snapshot(db, user);
  const requests = allRequests(db).filter(request => access(state, actor, request).see).map(request => view(db, state, actor, request, ctx));
  const canCreate = actor.role === 'admin' || M.has(state, actor, 'presale.assign');
  const people = role => (state.users || []).filter(item => item.active !== false && (Array.isArray(role) ? role.includes(item.role) : item.role === role)).map(item => ({id: item.id, name: item.name}));
  const linkedChats = new Set(db.all('SELECT chat_id FROM telegram_links').map(row => row.chat_id));
  return {
    requests,
    canCreate,
    clients: canCreate ? M.visibleClients(state, actor).filter(item => !item.inLeadBase).map(item => ({id: item.id, name: item.name || 'Без имени', company: item.company || ''})).slice(0, 2000) : [],
    presales: canCreate ? people('presale') : [],
    developers: canCreate ? people(['developer', 'dev_head']) : [],
    categories: lists.CATEGORIES,
    topics: lists.TOPICS,
    statuses: STATUSES,
    hourKinds: HOUR_KINDS,
    mail: {send: ctx.mailConfigured === true, receive: ctx.inbox ? ctx.inbox.status() : {configured: false, missing: ['IMAP_HOST']}},
    telemost: {configured: Boolean(ctx.telemostToken)},
    telegram: {connected: ctx.telegram ? ctx.telegram.connected() : false, botUsername: ctx.telegram?.botUsername?.() || ''},
    freeGroups: canCreate ? db.all('SELECT chat_id, title FROM telegram_chats ORDER BY updated_at DESC').filter(row => !linkedChats.has(row.chat_id)).map(row => ({chatId: row.chat_id, title: row.title})) : [],
  };
}

function cleanLink(value) {
  if (value == null || (typeof value === 'string' && !value.trim())) return '';
  const url = Communications.meetingUrl('telemost', value);
  if (!url) throw new HttpError(400, 'Нужна HTTPS-ссылка на Яндекс Телемост');
  return value;
}

function rememberMeeting(state, actor, request) {
  const link = request.meetingLink;
  if (!link) return false;
  const title = 'Аудит с пресейлом · ПС-' + request.seq;
  state.communications ??= [];
  const exists = state.communications.some(item =>
    item.entityType === 'client' && item.entityId === request.clientId &&
    item.kind === 'meeting' && item.provider === 'telemost' &&
    // Older automatic entries only carry the request number in their title.
    (item.presaleRequestId ? item.presaleRequestId === request.id : item.title === title) &&
    Communications.sameMeetingUrl('telemost', item.link, link));
  if (exists) return false;
  state.communications.push({
    id: M.uid(), entityType: 'client', entityId: request.clientId, kind: 'meeting',
    provider: 'telemost', presaleRequestId: request.id, title, link,
    note: request.meetingAt ? 'Встреча ' + String(request.meetingAt).replace('T', ' ') : '',
    createdBy: actor.id, createdAt: now(), status: 'Ссылка сохранена'
  });
  return true;
}

function events(db, list) {
  const rows = list.filter(item => item && item.userId);
  notify.insert(db, rows);
  return rows;
}

function create(db, user, body, ctx = {}) {
  let sent = [];
  const result = db.transaction(() => {
    const {state, actor} = snapshot(db, user);
    if (actor.role !== 'admin' && !M.has(state, actor, 'presale.assign')) throw new HttpError(403, 'Ставить заявки пресейлу может менеджер или администратор');
    const client = (state.clients || []).find(item => item.id === String(body?.clientId || ''));
    if (!client || !M.canClient(state, actor, client)) throw new HttpError(403, 'Клиент недоступен');
    const presale = (state.users || []).find(item => item.id === String(body?.presaleId || '') && item.role === 'presale' && item.active !== false);
    if (!presale) throw new HttpError(400, 'Выберите пресейл-менеджера');
    const category = String(body?.category || '');
    if (!lists.CATEGORIES[category]) throw new HttpError(400, 'Выберите категорию проекта');
    const hourLimit = Number(body?.hourLimit);
    if (!Number.isFinite(hourLimit) || hourLimit <= 0 || hourLimit > 200) throw new HttpError(400, 'Укажите лимит часов (от 0,5 до 200)');
    const developer = body?.developerId ? (state.users || []).find(item => item.id === String(body.developerId) && ['developer', 'dev_head'].includes(item.role)) : null;
    if (body?.developerId && !developer) throw new HttpError(400, 'Разработчик не найден');
    const consent = ['yes', 'no', 'unknown'].includes(body?.recordingConsent) ? body.recordingConsent : 'unknown';
    const seq = Number(db.get('SELECT MAX(seq) AS n FROM presale_requests')?.n || 0) + 1;
    const request = {
      id: 'ps-' + crypto.randomBytes(6).toString('hex'), seq, clientId: client.id, presaleId: presale.id, managerId: client.ownerId || actor.id, developerId: developer?.id || '',
      status: 'new', createdAt: now(), updatedAt: now(), createdBy: actor.id,
      category, hourLimit, meetingAt: clip(body?.meetingAt, 16), meetingLink: cleanLink(body?.meetingLink), recordingConsent: consent,
      brief: clip(body?.brief, 4000), mailByPresale: body?.mailByPresale !== false,
      checklist: {}, customQuestions: [], meetingNotes: '', answers: {}, answersDue: '', answersReceivedAt: '', inbox: [], letters: [],
      estimate: {solution: '', scope: '', exclusions: '', deadlines: '', risks: '', assumptions: '', openQuestions: '', hours: [], devConfirmedBy: '', devConfirmedAt: '', readyAt: ''},
      timesheet: [], overLimitApproved: null, aiCheck: null, history: [{at: now(), by: actor.id, text: 'Заявка поставлена пресейлу'}],
    };
    writeRequest(db, request);
    if (rememberMeeting(state, actor, request)) {
      store.save(db, state);
      store.bump(db);
    }
    sent = events(db, [{userId: presale.id, kind: 'presale-new', title: 'Новая заявка на пресейл ПС-' + seq, body: (client.name || 'Клиент') + ' · ' + lists.CATEGORIES[category].name + ' · лимит ' + hourLimit + ' ч', refKind: 'presale', refId: request.id}]);
    return view(db, state, actor, request, ctx);
  });
  notify.deliver(db, sent);
  return {request: result};
}

function cleanEstimate(input, before) {
  const next = {...before};
  for (const key of ESTIMATE_TEXT) if (typeof input?.[key] === 'string') next[key] = clip(input[key], 8000);
  if (Array.isArray(input?.hours)) {
    next.hours = input.hours.slice(0, 60).map(row => ({id: clip(row?.id, 40) || M.uid(), work: clip(row?.work, 300), hours: Math.max(0, Math.min(2000, Number(row?.hours) || 0))})).filter(row => row.work);
  }
  return next;
}

// Правка заявки. Поля разрешены по ролям: менеджер — сама заявка, пресейл — рабочие разделы,
// разработчик — подтверждение часов оценки. Цен и КП здесь нет.
function update(db, user, id, body, ctx = {}) {
  let sent = [];
  const result = db.transaction(() => {
    const {state, actor} = snapshot(db, user);
    const request = getRequest(db, id);
    const rights = assertSee(state, actor, request);
    const previousLink = request.meetingLink;
    const managerKeys = ['presaleId', 'developerId', 'category', 'hourLimit', 'meetingAt', 'meetingLink', 'recordingConsent', 'brief', 'mailByPresale', 'answersDue', 'overLimitApproved'];
    const workKeys = ['checklist', 'customQuestions', 'meetingNotes', 'estimate', 'timesheetAdd', 'timesheetRemove', 'questionsReady', 'estimateReady', 'applyAi'];
    const sharedKeys = ['answers', 'answersReceivedAt', 'status'];
    const reviewKeys = ['confirmHours'];
    for (const key of Object.keys(body || {})) {
      if (managerKeys.includes(key) && !rights.manage) throw new HttpError(403, 'Эти поля заявки меняет менеджер или администратор');
      if (workKeys.includes(key) && !rights.work && !(key === 'estimate' && rights.review)) throw new HttpError(403, 'Этот раздел заполняет назначенный пресейл');
      if (sharedKeys.includes(key) && !rights.work && !rights.manage) throw new HttpError(403, 'Нет прав на это поле');
      if (reviewKeys.includes(key) && !rights.review) throw new HttpError(403, 'Часы подтверждает разработчик, указанный в заявке');
      if (![...managerKeys, ...workKeys, ...sharedKeys, ...reviewKeys].includes(key)) throw new HttpError(400, 'Неизвестное поле: ' + key);
    }
    if (CLOSED.has(request.status) && !rights.manage && Object.keys(body || {}).some(key => key !== 'timesheetAdd')) throw new HttpError(400, 'Заявка закрыта');
    const log = text => request.history.push({at: now(), by: actor.id, text});
    const notes = [];
    if ('presaleId' in body) {
      const next = (state.users || []).find(item => item.id === String(body.presaleId) && item.role === 'presale' && item.active !== false);
      if (!next) throw new HttpError(400, 'Выберите пресейл-менеджера');
      if (next.id !== request.presaleId) {
        request.presaleId = next.id;
        log('Заявка передана пресейлу ' + next.name);
        notes.push({userId: next.id, kind: 'presale-new', title: 'Вам передана заявка ПС-' + request.seq, body: '', refKind: 'presale', refId: request.id});
      }
    }
    if ('developerId' in body) {
      const dev = body.developerId ? (state.users || []).find(item => item.id === String(body.developerId) && ['developer', 'dev_head'].includes(item.role)) : null;
      if (body.developerId && !dev) throw new HttpError(400, 'Разработчик не найден');
      request.developerId = dev?.id || '';
    }
    if ('category' in body) {
      if (!lists.CATEGORIES[body.category]) throw new HttpError(400, 'Выберите категорию проекта');
      request.category = body.category;
    }
    if ('hourLimit' in body) {
      const value = Number(body.hourLimit);
      if (!Number.isFinite(value) || value <= 0 || value > 200) throw new HttpError(400, 'Лимит часов — от 0,5 до 200');
      request.hourLimit = value;
    }
    if ('meetingAt' in body) request.meetingAt = clip(body.meetingAt, 16);
    if ('meetingLink' in body) {
      const link = cleanLink(body.meetingLink);
      if (!Communications.sameMeetingUrl('telemost', previousLink, link)) request.meetingLink = link;
    }
    if ('recordingConsent' in body) request.recordingConsent = ['yes', 'no', 'unknown'].includes(body.recordingConsent) ? body.recordingConsent : 'unknown';
    if ('brief' in body) request.brief = clip(body.brief, 4000);
    if ('mailByPresale' in body) request.mailByPresale = body.mailByPresale !== false;
    if ('answersDue' in body) request.answersDue = isDay(body.answersDue) ? body.answersDue : '';
    if ('overLimitApproved' in body) {
      const hours = Number(body.overLimitApproved?.hours) || 0;
      request.overLimitApproved = hours > 0 ? {hours: Math.min(200, hours), note: clip(body.overLimitApproved?.note, 500), by: actor.id, at: now()} : null;
      if (hours > 0) log('Согласовано сверх лимита: ' + hours + ' ч');
    }
    if ('checklist' in body) {
      const valid = new Set(lists.questionsFor(request.category).map(item => item.id));
      const next = {...(request.checklist || {})};
      for (const [qid, mark] of Object.entries(body.checklist || {})) {
        if (!valid.has(qid)) continue;
        const stateMark = MARKS.has(mark?.state) ? mark.state : 'open';
        next[qid] = {state: stateMark, note: clip(mark?.note, 1000)};
      }
      request.checklist = next;
    }
    if ('customQuestions' in body) {
      if (!Array.isArray(body.customQuestions)) throw new HttpError(400, 'Список вопросов — массив');
      request.customQuestions = body.customQuestions.slice(0, 60).map(item => ({id: clip(item?.id, 40) || 'cq-' + crypto.randomBytes(4).toString('hex'), text: clip(item?.text, 600), topic: lists.TOPICS.includes(item?.topic) ? item.topic : 'Процессы'})).filter(item => item.text);
    }
    if ('meetingNotes' in body) request.meetingNotes = clip(body.meetingNotes, 20000);
    if ('answers' in body) {
      const next = {...(request.answers || {})};
      for (const [qid, text] of Object.entries(body.answers || {})) next[clip(qid, 40)] = clip(text, 4000);
      request.answers = next;
    }
    if ('answersReceivedAt' in body) {
      request.answersReceivedAt = isDay(body.answersReceivedAt) ? body.answersReceivedAt : '';
      if (request.answersReceivedAt) {
        log('Ответы клиента получены ' + ruDate(request.answersReceivedAt) + ', оценка до ' + ruDate(estimateDue(request)));
        if (!['estimate', 'accepted', 'cancelled'].includes(request.status)) request.status = 'answers';
        notes.push({userId: request.presaleId, kind: 'presale-answers', title: 'Ответы клиента получены · ПС-' + request.seq, body: 'Оценка до ' + ruDate(estimateDue(request)), refKind: 'presale', refId: request.id});
      }
    }
    if ('estimate' in body) {
      if (!rights.work && !rights.review) throw new HttpError(403, 'Оценку готовит пресейл вместе с разработчиком');
      const next = cleanEstimate(body.estimate, request.estimate || {});
      if (JSON.stringify(next.hours) !== JSON.stringify(request.estimate?.hours || [])) { next.devConfirmedBy = ''; next.devConfirmedAt = ''; }
      request.estimate = next;
    }
    if ('confirmHours' in body) {
      if (!(request.estimate?.hours || []).length) throw new HttpError(400, 'В оценке нет строк с часами');
      request.estimate.devConfirmedBy = body.confirmHours ? actor.id : '';
      request.estimate.devConfirmedAt = body.confirmHours ? now() : '';
      if (body.confirmHours) log('Часы оценки подтвердил разработчик ' + actor.name);
    }
    if ('timesheetAdd' in body) {
      if (!rights.work) throw new HttpError(403, 'Табель ведёт пресейл');
      const row = body.timesheetAdd || {};
      const hours = Number(row.hours);
      if (!HOUR_KINDS[row.kind]) throw new HttpError(400, 'Выберите вид работы');
      if (!Number.isFinite(hours) || hours <= 0 || hours > 24) throw new HttpError(400, 'Часы — от 0,25 до 24');
      if (!isDay(row.date)) throw new HttpError(400, 'Укажите дату');
      request.timesheet = request.timesheet || [];
      request.timesheet.push({id: 'ts-' + crypto.randomBytes(4).toString('hex'), date: row.date, kind: row.kind, hours: Math.round(hours * 100) / 100, note: clip(row.note, 300), userId: actor.id, at: now()});
    }
    if ('timesheetRemove' in body) {
      const row = (request.timesheet || []).find(item => item.id === body.timesheetRemove);
      if (!row) throw new HttpError(404, 'Строка табеля не найдена');
      if (row.userId !== actor.id && actor.role !== 'admin') throw new HttpError(403, 'Удалить можно только свою строку');
      request.timesheet = request.timesheet.filter(item => item.id !== row.id);
    }
    if ('applyAi' in body) {
      if (!request.aiCheck) throw new HttpError(400, 'Сначала запустите проверку ИИ-агентом');
      const marks = request.aiCheck?.marks || [];
      const ids = new Set(Array.isArray(body.applyAi) ? body.applyAi : marks.filter(item => item.answered).map(item => item.id));
      for (const mark of marks) {
        if (!ids.has(mark.id) || !mark.answered) continue;
        const current = request.checklist?.[mark.id];
        if (current && current.state !== 'open') continue;
        request.checklist = request.checklist || {};
        request.checklist[mark.id] = {state: 'answered', note: clip(mark.evidence, 1000)};
      }
      request.aiCheck.appliedAt = now();
      log('Пресейл проверил и принял отметки ИИ-агента');
    }
    if (body.questionsReady) {
      request.questionsReadyAt = now();
      if (['new', 'prep'].includes(request.status)) request.status = 'meeting';
      log('Пресейл передал менеджеру список вопросов (' + openQuestions(request).length + ')');
      notes.push({userId: request.managerId, kind: 'presale-questions', title: 'Список вопросов готов · ПС-' + request.seq, body: 'Отправьте клиенту сегодня по шаблону письма', refKind: 'presale', refId: request.id});
    }
    if (body.estimateReady) {
      const est = request.estimate || {};
      const missing = [!est.solution && 'техническое решение', !est.scope && 'состав работ', !(est.hours || []).length && 'часы', !est.deadlines && 'сроки', !est.risks && 'риски'].filter(Boolean);
      if (missing.length) throw new HttpError(400, 'В оценке не заполнено: ' + missing.join(', '));
      request.estimate.readyAt = now();
      if (!CLOSED.has(request.status)) request.status = 'estimate';
      log('Оценка готова' + (est.devConfirmedBy ? '' : ', часы ещё не подтвердил разработчик'));
      notes.push({userId: request.managerId, kind: 'presale-estimate', title: 'Техническая оценка готова · ПС-' + request.seq, body: est.devConfirmedBy ? 'Часы подтверждены разработчиком' : 'Часы ждут подтверждения разработчика', refKind: 'presale', refId: request.id});
      if (request.developerId && !est.devConfirmedBy) notes.push({userId: request.developerId, kind: 'presale-review', title: 'Подтвердите часы оценки · ПС-' + request.seq, body: '', refKind: 'presale', refId: request.id});
    }
    if ('status' in body) {
      if (!STATUSES[body.status]) throw new HttpError(400, 'Неизвестный статус');
      if (['accepted', 'cancelled'].includes(body.status) && !rights.manage) throw new HttpError(403, 'Принимает или отменяет заявку менеджер');
      if (body.status !== request.status) log('Статус: ' + STATUSES[body.status]);
      request.status = body.status;
    }
    writeRequest(db, request);
    if (previousLink !== request.meetingLink && rememberMeeting(state, actor, request)) {
      store.save(db, state);
      store.bump(db);
    }
    sent = events(db, notes.filter(item => item.userId && item.userId !== actor.id));
    return view(db, state, actor, request, ctx);
  });
  notify.deliver(db, sent);
  return {request: result};
}

function chat(db, user, id, body) {
  let sent = [];
  const result = db.transaction(() => {
    const {state, actor} = snapshot(db, user);
    const request = getRequest(db, id);
    assertSee(state, actor, request);
    const text = clip(body?.text, 4000);
    if (!text) throw new HttpError(400, 'Введите сообщение');
    db.run('INSERT INTO presale_chat (request_id, user_id, text, at) VALUES (?, ?, ?, ?)', request.id, actor.id, text, now());
    const targets = [...new Set([request.presaleId, request.managerId, request.developerId].filter(item => item && item !== actor.id))];
    sent = events(db, targets.map(userId => ({userId, kind: 'presale-chat', title: actor.name + ' · ПС-' + request.seq, body: text.slice(0, 200), refKind: 'presale', refId: request.id})));
    return chatRows(db, state, request.id);
  });
  notify.deliver(db, sent);
  return {chat: result};
}

// Письмо клиенту с вопросами. Пресейл отправляет только по поручению менеджера (галочка в заявке).
async function sendMail(db, user, id, body, mailer, ctx = {}) {
  const prepared = db.transaction(() => {
    const {state, actor} = snapshot(db, user);
    const request = getRequest(db, id);
    const rights = assertSee(state, actor, request);
    if (!rights.mail) throw new HttpError(403, 'Писать клиенту пресейл может только по поручению менеджера. Попросите менеджера включить это в заявке.');
    if (!rights.open) throw new HttpError(400, 'Заявка закрыта');
    const client = (state.clients || []).find(item => item.id === request.clientId);
    if (!client) throw new HttpError(404, 'Клиент не найден');
    const allowed = clientEmails(state, client);
    const to = clip(body?.to || allowed[0] || '', 200).toLowerCase();
    if (!to || !allowed.includes(to)) throw new HttpError(400, 'Можно отправить только на почту из карточки клиента или адресата его проекта');
    if (clip(body?.confirmTo, 200).toLowerCase() !== to) throw new HttpError(400, 'Подтвердите получателя');
    const subject = clip(body?.subject, 180) || letter(state, request, actor).subject;
    const text = String(body?.text || '').trim();
    if (!text) throw new HttpError(400, 'Введите текст письма');
    if (text.length > 8000) throw new HttpError(400, 'Письмо длиннее 8000 символов');
    if (/(скидк|стоимост[ьи]\s+(работ|проекта|разработки|решения)|сколько\s+(это\s+)?стоит|\d[\d\s]*(₽|руб))/i.test(text)) throw new HttpError(400, 'По регламенту в письме с вопросами не называем цену и скидки. Уберите эти слова или передайте вопрос менеджеру.');
    return {request, to, subject: /\[ПС-\d+\]/.test(subject) ? subject : subject + ' [ПС-' + request.seq + ']', text};
  });
  const finish = (status, error) => command(db, user, (state, actor) => {
    const request = getRequest(db, id);
    const client = state.clients.find(item => item.id === request.clientId);
    outbound.remember(state, actor, client, {channel: 'почта', toLabel: prepared.to, text: prepared.text, subject: prepared.subject, status, error});
    request.letters = request.letters || [];
    request.letters.push({at: now(), by: actor.id, to: prepared.to, subject: prepared.subject, status, error: error || '', text: prepared.text.slice(0, 8000)});
    if (status === 'sent') {
      if (['new', 'prep', 'meeting'].includes(request.status)) request.status = 'questions';
      request.history.push({at: now(), by: actor.id, text: 'Письмо с вопросами отправлено клиенту'});
    }
    writeRequest(db, request);
    const target = actor.id === request.managerId ? request.presaleId : request.managerId;
    if (status === 'sent' && target && target !== actor.id) {
      const rows = events(db, [{userId: target, kind: 'presale-mail', title: 'Клиенту ушло письмо с вопросами · ПС-' + request.seq, body: prepared.subject, refKind: 'presale', refId: request.id}]);
      setImmediate(() => notify.deliver(db, rows));
    }
    return {};
  });
  if (!mailer?.settings?.configured) {
    finish('draft', outbound.MAIL_OFF);
    throw new HttpError(400, outbound.MAIL_OFF);
  }
  try {
    await mailer.send({to: prepared.to, subject: prepared.subject, text: prepared.text});
  } catch (error) {
    finish('error', String(error?.message || 'Письмо не ушло'));
    throw new HttpError(502, String(error?.message || 'Письмо не ушло'));
  }
  finish('sent');
  return overviewOne(db, user, id, ctx);
}

function overviewOne(db, user, id, ctx) {
  const {state, actor} = snapshot(db, user);
  const request = getRequest(db, id);
  assertSee(state, actor, request);
  return {request: view(db, state, actor, request, ctx)};
}

// Входящее письмо клиента (из IMAP). Возвращает true, если письмо привязано к клиенту.
function knownSender(db, email) {
  const state = store.load(db);
  const value = String(email || '').toLowerCase();
  return (state.clients || []).some(client => clientEmails(state, client).includes(value));
}

function ingestMail(db, message) {
  let sent = [];
  const done = db.transaction(() => {
    const state = store.load(db);
    upgradeInPlace(state);
    const from = String(message.from || '').toLowerCase();
    const clients = (state.clients || []).filter(client => clientEmails(state, client).includes(from));
    if (!clients.length) return false;
    const tag = Number((String(message.subject || '').match(/ПС-(\d+)/) || [])[1] || 0);
    let request = tag ? readRow(db.get('SELECT * FROM presale_requests WHERE seq = ?', tag)) : null;
    if (request && !clients.some(client => client.id === request.clientId)) request = null;
    if (!request) {
      request = clients.map(client => db.all('SELECT * FROM presale_requests WHERE client_id = ? ORDER BY seq DESC', client.id).map(readRow)).flat()
        .find(item => !CLOSED.has(item.status)) || null;
    }
    const client = request ? clients.find(item => item.id === request.clientId) : clients[0];
    const key = String(message.messageId || ('uid-' + message.uid));
    const conversationId = 'mail-' + client.id + '-email';
    if (state.externalMessages.some(item => item.conversationId === conversationId && item.externalMessageId === key)) return false;
    if (!state.messengerChannels.some(channel => channel.id === 'email')) state.messengerChannels.push({id: 'email', provider: 'email', name: 'Почта', mode: 'smtp', status: 'ready'});
    let conversation = state.conversations.find(item => item.id === conversationId);
    if (!conversation) {
      conversation = {id: conversationId, clientId: client.id, channelId: 'email', demo: false, externalChatId: '', readBy: {}, createdAt: now()};
      state.conversations.push(conversation);
    }
    const sequence = Math.max(0, ...state.externalMessages.filter(item => item.conversationId === conversationId).map(item => Number(item.sequence) || 0)) + 1;
    state.externalMessages.push({id: 'in-' + crypto.randomBytes(6).toString('hex'), conversationId, externalMessageId: key, direction: 'inbound', status: 'received', subject: message.subject || '', text: message.text || '(пустое письмо)', from, at: message.date || now(), sequence});
    client.notes = Array.isArray(client.notes) ? client.notes : [];
    client.notes.unshift('Почта · ' + String(message.date || now()).slice(0, 10) + ': Входящее письмо от ' + from + (message.subject ? '. Тема: ' + message.subject : '') + '. ' + String(message.text || '').slice(0, 160));
    store.save(db, state);
    store.bump(db);
    const rows = [];
    if (client.ownerId) rows.push({userId: client.ownerId, kind: 'mail-in', title: 'Письмо от клиента', body: (client.name || from) + (message.subject ? ' · ' + message.subject : ''), refKind: 'client', refId: client.id});
    if (request) {
      request.inbox = request.inbox || [];
      request.inbox.push({id: key, at: message.date || now(), from, subject: message.subject || '', text: message.text || ''});
      request.history.push({at: now(), by: '', text: 'Пришёл ответ клиента на почту'});
      writeRequest(db, request);
      for (const userId of [request.presaleId, request.managerId]) {
        if (userId && !rows.some(item => item.userId === userId)) rows.push({userId, kind: 'presale-mail-in', title: 'Ответ клиента · ПС-' + request.seq, body: message.subject || '', refKind: 'presale', refId: request.id});
      }
    }
    sent = events(db, rows);
    return true;
  });
  notify.deliver(db, sent);
  return done;
}

// Встреча в Яндекс Телемосте через API (нужен OAuth-токен с правом telemost-api:conferences.create).
async function createTelemost(db, user, id, ctx = {}) {
  const {state, actor} = snapshot(db, user);
  const request = getRequest(db, id);
  const rights = assertSee(state, actor, request);
  if (!rights.manage) throw new HttpError(403, 'Встречу создаёт менеджер или администратор');
  if (!ctx.telemostToken) throw new HttpError(400, 'Создание встречи из CRM не подключено: на сервере нет TELEMOST_OAUTH_TOKEN. Пока создайте встречу в Телемосте и вставьте ссылку в заявку.');
  const fetchImpl = ctx.telemostFetch || globalThis.fetch;
  const call = async body => {
    let response;
    try {
      response = await fetchImpl('https://cloud-api.yandex.net/v1/telemost-api/conferences', {method: 'POST', headers: {Authorization: 'OAuth ' + ctx.telemostToken, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    } catch {
      throw new HttpError(502, 'Нет связи с Телемостом');
    }
    const data = await response.json().catch(() => ({}));
    return {ok: response.ok, status: response.status, data};
  };
  const wantRecord = request.recordingConsent === 'yes';
  let answer = await call({waiting_room_level: 'PUBLIC', ...(wantRecord ? {is_auto_cloud_recording_enabled: true} : {})});
  if (!answer.ok && wantRecord && [400, 402, 403].includes(answer.status)) answer = await call({waiting_room_level: 'PUBLIC'});
  if (!answer.ok || !answer.data?.join_url) {
    if (answer.status === 401) throw new HttpError(502, 'Телемост не принял токен TELEMOST_OAUTH_TOKEN (истёк или без права telemost-api:conferences.create)');
    throw new HttpError(502, 'Телемост не создал встречу (код ' + answer.status + ')');
  }
  const link = cleanLink(answer.data.join_url);
  return update(db, user, id, {meetingLink: link}, ctx);
}

// ИИ-агент по заметкам и расшифровке встречи отмечает вопросы чек-листа, на которые прозвучал ответ.
// Отметки — только подсказка: пресейл проверяет и принимает их сам.
async function aiCheck(db, user, id, ctx = {}) {
  const {state, actor} = snapshot(db, user);
  const request = getRequest(db, id);
  const rights = assertSee(state, actor, request);
  if (!rights.work) throw new HttpError(403, 'Проверку запускает пресейл');
  const kpAgent = require('./kp-agent.cjs');
  const {meetingAuto, accessibleProject, checkProject} = require('./kp-inputs.cjs');
  const settings = kpAgent.agentSettings(ctx.cfg || {});
  if (!settings.apiKey || !settings.folder) throw new HttpError(400, 'ИИ-агент не подключён: на сервере нет YC_API_KEY или YC_FOLDER_ID');
  const client = state.clients.find(item => item.id === request.clientId) || {};
  const project = accessibleProject(state, actor, client);
  const auto = meetingAuto(state, client, project);
  function currentRequest() {
    const now = snapshot(db, user);
    const fresh = getRequest(db, id);
    if (!assertSee(now.state, now.actor, fresh).work || fresh.clientId !== request.clientId) {
      throw new HttpError(403, 'Доступ к заявке изменился');
    }
    const current = now.state.clients.find(item => item.id === fresh.clientId);
    if (!current) throw new HttpError(409, 'Сделка недоступна');
    checkProject(accessibleProject(now.state, now.actor, current), project?.id || '');
    return fresh;
  }
  settings.beforeSend = currentRequest;
  const material = [request.meetingNotes && 'Заметки пресейла по ходу встречи:\n' + request.meetingNotes, client.kpMeetingText && 'Текст встречи из карточки:\n' + client.kpMeetingText, auto?.text].filter(Boolean).join('\n\n').slice(0, 24000);
  if (material.length < 40) throw new HttpError(400, 'Нет текста встречи: впишите заметки по ходу встречи или добавьте расшифровку в карточку клиента');
  const questions = lists.questionsFor(request.category).filter(item => (request.checklist?.[item.id]?.state || 'open') === 'open');
  if (!questions.length) throw new HttpError(400, 'Открытых вопросов в чек-листе нет');
  const messages = [
    {role: 'system', text: 'Ты помощник пресейла. По тексту встречи определи, на какие вопросы чек-листа клиент уже ответил. Отвечай строго JSON: {"marks":[{"id":"g1","answered":true,"evidence":"короткая цитата или пересказ ответа, до 200 символов"}]}. Если ответа не было или он неясен — answered=false и пустой evidence. Ничего не придумывай.'},
    {role: 'user', text: 'Вопросы:\n' + questions.map(item => item.id + ': ' + item.text).join('\n') + '\n\nТекст встречи:\n' + material},
  ];
  let answer;
  try { answer = await kpAgent.callModel(settings, settings.model, messages, {maxTokens: 3000, temperature: 0.1}); }
  catch (error) {
    if (!error.retry || !settings.fallback) throw error;
    answer = await kpAgent.callModel(settings, settings.fallback, messages, {maxTokens: 3000, temperature: 0.1});
  }
  const parsed = kpAgent.parseJson(answer.text) || {};
  const valid = new Set(questions.map(item => item.id));
  const marks = (Array.isArray(parsed.marks) ? parsed.marks : []).filter(item => valid.has(item?.id)).map(item => ({id: item.id, answered: item.answered === true, evidence: clip(item.evidence, 300)}));
  db.transaction(() => {
    const fresh = currentRequest();
    fresh.aiCheck = {at: now(), model: answer.model, marks};
    writeRequest(db, fresh);
  });
  return overviewOne(db, user, id, ctx);
}

function linkTelegram(db, user, id, body, ctx = {}) {
  db.transaction(() => {
    const {state, actor} = snapshot(db, user);
    const request = getRequest(db, id);
    const rights = assertSee(state, actor, request);
    if (!rights.manage) throw new HttpError(403, 'Группу подключает менеджер или администратор');
    if (body?.unlink) {
      db.run("DELETE FROM telegram_links WHERE scope = 'client' AND project_id = ?", request.clientId);
      return;
    }
    const chatId = clip(body?.chatId, 40);
    const chat = db.get('SELECT chat_id FROM telegram_chats WHERE chat_id = ?', chatId);
    if (!chat) throw new HttpError(404, 'Группа ещё не видна боту: добавьте бота в группу и напишите там сообщение');
    const other = db.get('SELECT scope, project_id FROM telegram_links WHERE chat_id = ?', chatId);
    if (other && !(other.scope === 'client' && other.project_id === request.clientId)) throw new HttpError(409, 'Эта группа уже привязана к другому чату CRM');
    db.run("DELETE FROM telegram_links WHERE scope = 'client' AND project_id = ?", request.clientId);
    db.run('INSERT INTO telegram_links (scope, project_id, chat_id) VALUES (?, ?, ?)', 'client', request.clientId, chatId);
  });
  return overviewOne(db, user, id, ctx);
}

module.exports = {
  overview, create, update, chat, sendMail, ingestMail, knownSender, createTelemost, aiCheck, linkTelegram,
  canSeeClientChat, canLinkClientChat, access, getRequest, letter, openQuestions, addWorkDays, estimateDue, maskPhones, safeClient, STATUSES, HOUR_KINDS,
};
