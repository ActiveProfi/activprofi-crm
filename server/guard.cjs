const {M, Access, Leads, Communications, Inbox, Delivery} = require('./models.cjs');
const {contactKeys, assertContactShape} = require('./contacts.cjs');
const {HttpError, domainError} = require('./errors.cjs');
const notify = require('./notify.cjs');
const displayFields = require('./display-fields.cjs');
const store = require('./store.cjs');
const {hashPassword} = require('./passwords.cjs');

function same(a, b) {
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  }
  return value;
}

function changedKeys(before, after) {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  return [...keys].filter(key => !same(before?.[key], after?.[key]));
}

function indexById(list, label) {
  const map = new Map();
  for (const item of list || []) {
    if (!item || typeof item !== 'object' || !item.id || typeof item.id !== 'string' || item.id.length > 80) {
      throw new HttpError(400, 'Некорректный идентификатор: ' + label);
    }
    if (map.has(item.id)) throw new HttpError(400, 'Повторяется идентификатор: ' + label);
    map.set(item.id, item);
  }
  return map;
}

function runDomain(fn) {
  try { return fn(); }
  catch (error) { throw domainError(error); }
}

function ensureLostStage(pipeline) {
  if (!pipeline?.stages?.length) return false;
  if (pipeline.stages.some(stage => stage.kind === 'lost')) return false;
  pipeline.stages.push({id: 'lost-' + pipeline.id, name: 'Отказ', kind: 'lost'});
  return true;
}

function upgradeInPlace(state) {
  const before = JSON.stringify(state);
  Leads.upgrade(state);
  Communications.upgrade(state);
  Inbox.upgrade(state);
  Delivery.upgrade(state);
  for (const list of [state.clients, state.projects, state.tasks]) {
    for (const item of list || []) if (!Number.isFinite(Number(item?.recordRev))) item.recordRev = 1;
  }
  for (const pipeline of state.pipelines || []) ensureLostStage(pipeline);
  state.rolePermissions = state.rolePermissions || {};
  if (!state.pmRightsVersion) {
    state.rolePermissions.pm = {...(state.rolePermissions.pm || {}), 'projects.create': true, 'tasks.assign': true};
    state.pmRightsVersion = 1;
  }
  state.desk = state.desk || {dutyUserId: '', defaultLeaderId: '', defaultPmId: ''};
  M.tidyWorkspace(state);
  return JSON.stringify(state) !== before;
}

function workspaceUser(item, actor, projectContacts) {
  const {id, name, role, active, telegram, sipuniExtension, assignmentCategory, permissionsUntil,
    login, permissionOverrides, probation, mustChangePassword, accountDisabled} = item;
  const profile = {id, name, role, active};
  if (actor.role === 'admin' || actor.id === id) {
    return {...profile, telegram, sipuniExtension, assignmentCategory, permissionsUntil,
      login, permissionOverrides, probation, mustChangePassword,
      ...(actor.role === 'admin' ? {accountDisabled} : {})};
  }
  // Team lists active colleagues. Handover also shows historical project contacts.
  if (active !== false || projectContacts.has(id)) profile.telegram = telegram;
  if (projectContacts.has(id)) profile.sipuniExtension = sipuniExtension;
  // LeadModel evaluates the category on the day of assignment, including in an open tab.
  if (assignmentCategory) Object.assign(profile, {assignmentCategory, permissionsUntil});
  return profile;
}

function present(state, user) {
  const view = structuredClone(state);
  upgradeInPlace(view);
  const projects = M.visibleProjects(view, user).map(project => {
    const copy = structuredClone(project);
    if (!M.has(view, user, 'finance.view')) delete copy.budget;
    const all = (view.tasks || []).filter(task => task.projectId === project.id);
    const done = all.filter(task => task.status === 'Готово').length;
    copy.completion = all.length ? Math.round(done / all.length * 100) : 0;
    const mine = all.filter(task => task.assigneeId === user.id);
    copy.myTasks = {done: mine.filter(task => task.status === 'Готово').length, total: mine.length};
    return copy;
  });
  const projectIds = new Set(projects.map(project => project.id));
  const projectContacts = new Set(projects.map(project => project.pmId));
  const members = new Set(projects.flatMap(project => project.members || []));
  for (const person of view.users || []) {
    if (members.has(person.id) && ['developer', 'dev_head'].includes(person.role)) projectContacts.add(person.id);
  }
  const clients = M.visibleClients(view, user).map(client => structuredClone(client));
  const clientIds = new Set(clients.map(client => client.id));
  const tasks = M.visibleTasks(view, user).map(task => structuredClone(task));
  const manageLeads = M.has(view, user, 'leads.manage');
  const batches = (view.leadBatches || []).filter(batch => manageLeads || clients.some(client => client.batchId === batch.id)).map(batch => {
    const copy = structuredClone(batch);
    if (M.onProbation(user)) {
      for (const key of ['funnelTotal', 'funnelSent', 'funnelLoads', 'skipped', 'lastDistribution']) delete copy[key];
    }
    return copy;
  });
  const communications = (view.communications || []).filter(item => {
    try { return Communications.allowed(view, user, item.entityType, item.entityId); }
    catch { return false; }
  }).map(item => {
    if (Communications.validMeeting(item)) return item;
    return {...item, link: '', linkUnavailable: true};
  });
  const voice = M.has(view, user, 'voice.manage')
    ? (view.voiceCampaigns || []).filter(item => item.ownerId === user.id || user.role === 'admin' || user.role === 'rop').map(item => structuredClone(item))
    : [];
  const conversations = Inbox.visible(view, user).map(item => structuredClone(item));
  const conversationIds = new Set(conversations.map(item => item.id));
  const externalMessages = (view.externalMessages || []).filter(item => conversationIds.has(item.conversationId) && (item.status !== 'draft' || item.authorId === user.id)).map(item => structuredClone(item));
  return {
    schema: view.schema,
    leadsVersion: view.leadsVersion,
    manualFunnelVersion: view.manualFunnelVersion,
    coldStageVersion: view.coldStageVersion,
    statusStagesVersion: view.statusStagesVersion,
    googleClientId: view.googleClientId || '',
    users: (view.users || []).map(item => workspaceUser(item, user, projectContacts)),
    rolePermissions: structuredClone(view.rolePermissions || {}),
    permissionAudit: user.role === 'admin' ? structuredClone(view.permissionAudit || []) : [],
    pipelines: structuredClone(view.pipelines || []),
    projects,
    clients,
    tasks,
    materials: (view.materials || []).filter(item => projectIds.has(item.projectId)).map(item => structuredClone(item)),
    messages: (view.messages || []).filter(item => projectIds.has(item.projectId)).map(item => structuredClone(item)),
    outbox: (view.outbox || []).filter(item => projectIds.has(item.projectId)).map(item => structuredClone(item)),
    leadBatches: batches,
    communications,
    voiceCampaigns: voice,
    messengerChannels: structuredClone(view.messengerChannels || []),
    conversations,
    externalMessages,
    desk: structuredClone(view.desk || {dutyUserId: '', defaultLeaderId: '', defaultPmId: ''}),
    revision: view.revision,
  };
}

function workspacePayload(db, user) {
  const state = store.load(db);
  if (upgradeInPlace(state)) db.transaction(() => store.save(db, state));
  const actor = state.users.find(item => item.id === user.id) || user;
  const view = present(state, actor);
  view.revision = store.revision(db);
  return {revision: view.revision, user: store.publicUser(actor), state: view};
}

function pullSecrets(incoming) {
  const clone = structuredClone(incoming || {});
  const passwords = {};
  const loginIntents = {};
  for (const user of clone.users || []) {
    if (user && user.password) passwords[user.id] = String(user.password);
    if (user) delete user.password;
    // Пометка из карточки сотрудника: админ сам изменил поле «Логин». В базу не пишется.
    if (user && user.loginChange) loginIntents[user.id] = String(user.login || '').trim().toLowerCase();
    if (user) delete user.loginChange;
  }
  return {clone, passwords, accepted: {}, loginIntents};
}

function applyUsers(state, actor, presented, incoming, secrets) {
  const loginIntents = secrets.loginIntents || {};
  if (actor.role !== 'admin') secrets.passwords = {};
  const prev = indexById(presented.users, 'сотрудник');
  const next = indexById(incoming.users, 'сотрудник');
  const changes = [];
  for (const [id, user] of next) {
    const before = prev.get(id);
    if (!before) {
      if (state.users.some(item => item.id === id)) throw new HttpError(403, 'Нет доступа к сотруднику');
      changes.push({type: 'create', user});
      continue;
    }
    if (!same(before, user) || secrets.passwords[id]) changes.push({type: 'update', user, before});
  }
  const rolesChanged = !same(presented.rolePermissions || {}, incoming.rolePermissions || {});
  if (!changes.length && !rolesChanged) return;
  if (actor.role !== 'admin') throw new HttpError(403, 'Права изменяет только администратор');
  if (rolesChanged) {
    for (const [role, values] of Object.entries(incoming.rolePermissions || {})) {
      if (!same((state.rolePermissions || {})[role], values)) runDomain(() => Access.setRole(state, actor, role, values));
    }
  }
  for (const change of changes) {
    const input = {
      name: change.user.name,
      role: change.user.role,
      active: change.user.active !== false,
      permissionsUntil: change.user.permissionsUntil || '',
      assignmentCategory: change.user.assignmentCategory || '',
      permissionOverrides: change.user.permissionOverrides || {},
    };
    if (change.type === 'create') {
      const login = String(change.user.login || '').trim().toLowerCase();
      const password = secrets.passwords[change.user.id];
      if (!/^[a-z0-9._-]{3,32}$/.test(login)) throw new HttpError(400, 'Логин: 3–32 символа, латиница, цифры, точка, _ или -');
      if (!password || password.length < 8) throw new HttpError(400, 'Пароль нового сотрудника — не короче 8 символов');
      if (state.users.some(item => String(item.login || '').toLowerCase() === login)) throw new HttpError(409, 'Такой логин уже занят');
      state.users.push({id: change.user.id, name: change.user.name || login, role: change.user.role || 'sales', active: true, login});
      runDomain(() => Access.setUser(state, actor, change.user.id, input));
      const saved = state.users.find(item => item.id === change.user.id);
      saved.login = login;
      saved.mustChangePassword = true;
      saved.probation = saved.role !== 'admin' && (change.user.probation === true || (change.user.probation !== false && ['sales', 'sales_intern'].includes(saved.role)));
      secrets.accepted[change.user.id] = password;
    } else {
      const profileChanged = !same(change.before, change.user);
      if (profileChanged) runDomain(() => Access.setUser(state, actor, change.user.id, input));
      if (change.user.login) {
        const login = String(change.user.login).trim().toLowerCase();
        const current = state.users.find(item => item.id === change.user.id);
        const own = String(current?.login || '').trim().toLowerCase();
        const taken = state.users.some(item => item.id !== change.user.id && String(item.login || '').trim().toLowerCase() === login);
        if (login === own) {
          // Логин не менялся.
        } else if (loginIntents[change.user.id] !== login) {
          // Логин в карточке не правили (нет пометки loginChange). Старое поведение: чужой логин из устаревшей
          // карточки не записываем и не мешаем сохранить роль и права.
          if (taken && !own) throw new HttpError(409, 'Такой логин уже занят');
        } else {
          // Админ поменял логин в карточке сотрудника.
          if (!/^[a-z0-9._-]{3,32}$/.test(login)) throw new HttpError(400, 'Логин: 3–32 символа, латиница, цифры, точка, _ или -');
          if (taken) {
            const other = state.users.find(item => item.id !== change.user.id && String(item.login || '').trim().toLowerCase() === login);
            throw new HttpError(409, 'Логин «' + login + '» уже занят сотрудником ' + (other?.name || login) + '. Выберите другой.');
          }
          if (current) current.login = login;
        }
      }
      if (secrets.passwords[change.user.id]) {
        if (secrets.passwords[change.user.id].length < 8) throw new HttpError(400, 'Пароль — не короче 8 символов');
        secrets.accepted[change.user.id] = secrets.passwords[change.user.id];
        const savedUser = state.users.find(item => item.id === change.user.id);
        if (savedUser && change.user.id !== actor.id) savedUser.mustChangePassword = true;
      }
      if (Object.prototype.hasOwnProperty.call(change.user, 'probation')) {
        const savedUser = state.users.find(item => item.id === change.user.id);
        if (savedUser) savedUser.probation = savedUser.role !== 'admin' && change.user.probation === true;
      }
      if (Object.prototype.hasOwnProperty.call(change.user, 'telegram')) {
        const raw = String(change.user.telegram || '').trim().replace(/^@/, '');
        if (raw && !/^([A-Za-z][A-Za-z0-9_]{4,31}|\d{3,20})$/.test(raw)) throw new HttpError(400, 'Telegram: username от 5 символов или числовой id');
        const savedUser = state.users.find(item => item.id === change.user.id);
        if (savedUser) savedUser.telegram = raw;
      }
      if (Object.prototype.hasOwnProperty.call(change.user, 'sipuniExtension')) {
        const raw = String(change.user.sipuniExtension || '').trim();
        if (raw && !/^\d{2,8}$/.test(raw)) throw new HttpError(400, 'Внутренний номер Sipuni — от 2 до 8 цифр');
        const savedUser = state.users.find(item => item.id === change.user.id);
        if (savedUser) savedUser.sipuniExtension = raw;
      }
    }
  }
  // Один внутренний номер Sipuni — у одного сотрудника: иначе звонок не понять, чей он.
  for (const change of changes) {
    if (change.type === 'create' && !Object.prototype.hasOwnProperty.call(change.user, 'sipuniExtension')) continue;
    const mine = state.users.find(item => item.id === change.user.id);
    const ext = String(mine?.sipuniExtension || '').trim();
    if (!ext) continue;
    const other = state.users.find(item => item.id !== mine.id && String(item.sipuniExtension || '').trim() === ext);
    if (other) throw new HttpError(409, 'Внутренний номер Sipuni ' + ext + ' уже записан у сотрудника ' + (other.name || other.login) + '. Один номер — одному сотруднику.');
  }
}

function applyPipelines(state, user, incoming) {
  if (same(state.pipelines, incoming)) return;
  if (!M.has(state, user, 'pipelines.manage')) throw new HttpError(403, 'Настройка воронок недоступна');
  if (!Array.isArray(incoming) || !incoming.length) throw new HttpError(400, 'Нужна хотя бы одна воронка');
  const ids = new Set();
  const stageIds = new Set();
  for (const pipeline of incoming) {
    if (!pipeline?.id || !String(pipeline.name || '').trim()) throw new HttpError(400, 'Проверьте название воронки');
    if (ids.has(pipeline.id)) throw new HttpError(400, 'Повторяется воронка');
    ids.add(pipeline.id);
    if (!Array.isArray(pipeline.stages) || !pipeline.stages.length) throw new HttpError(400, 'В воронке нужен хотя бы один этап');
    if (!pipeline.stages.some(stage => stage.kind === 'lost')) throw new HttpError(400, 'В воронке нужен этап отказа');
    const local = new Set();
    for (const stage of pipeline.stages) {
      if (!stage?.id || !String(stage.name || '').trim()) throw new HttpError(400, 'Проверьте этап');
      if (!['open', 'won', 'lost', 'done'].includes(stage.kind)) throw new HttpError(400, 'Некорректный тип этапа');
      if (local.has(stage.id)) throw new HttpError(400, 'Повторяется этап');
      local.add(stage.id);
      stageIds.add(stage.id);
    }
  }
  for (const client of state.clients) {
    if (client.pipelineId && !ids.has(client.pipelineId)) throw new HttpError(400, 'Нельзя удалить воронку, в которой есть клиенты');
    if (client.stageId && !stageIds.has(client.stageId)) throw new HttpError(400, 'Нельзя убрать этап, на котором есть клиенты');
  }
  state.pipelines = incoming;
}

const PROJECT_SHELL = ['title', 'client', 'type', 'status', 'progress', 'deadline', 'next', 'leaderId', 'pmId', 'members', 'start', 'due', 'budget', 'description', 'kpManagerComment'];

function auditRecipients(state, user, project, before, source) {
  const summary = rows => rows.map(r => ({id: r?.id, name: r?.name, email: r?.email}));
  state.permissionAudit.push({actor: user.id, type: 'project.recipients', id: project.id,
    at: new Date().toISOString(), source, before: summary(before), after: summary(project.recipients)});
}

function setRecipients(state, user, project, rows) {
  if (!M.canManage(state, user, project.id)) throw new HttpError(403, 'Нет прав на изменение адресатов проекта');
  if (!Array.isArray(rows)) throw new HttpError(400, 'Ожидается список адресатов');
  const before = Array.isArray(project.recipients) ? project.recipients : [];
  // Keep historical entries verbatim, including duplicates imported from a handover.
  const retained = new Map();
  for (const row of before) {
    const token = JSON.stringify(stable(row));
    retained.set(token, (retained.get(token) || 0) + 1);
  }
  const seen = new Set();
  const changed = new Set();
  const recipients = rows.map(row => {
    const email = typeof row?.email === 'string' ? row.email.trim() : '';
    const key = email.toLowerCase();
    const token = JSON.stringify(stable(row));
    if (retained.get(token)) {
      retained.set(token, retained.get(token) - 1);
      if (changed.has(key)) throw new HttpError(400, 'Адресат уже добавлен');
      seen.add(key);
      return row;
    }
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) throw new HttpError(400, 'Проверьте почту адресата');
    if (seen.has(key)) throw new HttpError(400, 'Адресат уже добавлен');
    changed.add(key);
    seen.add(key);
    return {...row, email};
  });
  if (same(project.recipients, recipients)) return false;
  project.recipients = recipients;
  auditRecipients(state, user, project, before, 'manual');
  return true;
}

function applyProjects(state, user, presented, incoming) {
  const prev = indexById(presented.projects, 'проект');
  const next = indexById(incoming.projects, 'проект');
  for (const [id, project] of next) {
    const before = prev.get(id);
    if (!before) {
      if (state.projects.some(item => item.id === id)) throw new HttpError(403, 'Нет доступа к проекту');
      if (!M.has(state, user, 'projects.create')) throw new HttpError(403, 'Создание проектов недоступно');
      if (!String(project.title || '').trim() || !String(project.client || '').trim()) throw new HttpError(400, 'Заполните название и заказчика');
      if (project.start && project.due && project.start > project.due) throw new HttpError(400, 'Начало позже срока');
      const team = runDomain(() => M.normalizeProjectTeam(state.users, user, project, null));
      displayFields.project(project);
      state.projects.push({
        ...project,
        id,
        leaderId: team.leaderId,
        pmId: team.pmId,
        members: team.members,
        devStage: Delivery.stageById(project.devStage) ? project.devStage : 'dev-start',
        budget: M.has(state, user, 'finance.view') ? Number(project.budget) || 0 : 0,
        recipients: [],
        board: project.board || {notes: [], links: [], comments: []},
        mockup: project.mockup || {name: '', data: ''},
      });
      if (project.recipients != null && !same(project.recipients, [])) {
        setRecipients(state, user, state.projects.at(-1), project.recipients);
      }
      continue;
    }
    if (same(before, project)) continue;
    const current = state.projects.find(item => item.id === id);
    if (!current || !M.canProject(state, user, id)) throw new HttpError(403, 'Нет доступа к проекту');
    const keys = changedKeys(before, project);
    displayFields.project(project, before);
    const shell = keys.filter(key => PROJECT_SHELL.includes(key) && !(key === 'budget' && !M.has(state, user, 'finance.view')));
    if (shell.length && !M.canManage(state, user, id)) throw new HttpError(403, 'Настройки проекта меняет руководитель или админ');
    if (shell.some(key => key === 'members' || key === 'leaderId' || key === 'pmId')) {
      const team = runDomain(() => M.normalizeProjectTeam(state.users, user, project, before));
      project.leaderId = team.leaderId;
      project.pmId = team.pmId;
      project.members = team.members;
      for (const key of ['leaderId', 'pmId', 'members']) {
        if (!shell.includes(key) && !same(before[key], project[key])) shell.push(key);
      }
    }
    if (project.start && project.due && project.start > project.due) throw new HttpError(400, 'Начало позже срока');
    if (keys.includes('recipients')) setRecipients(state, user, current, project.recipients);
    for (const key of [...shell, ...keys.filter(key => ['board', 'mockup', 'sheets'].includes(key))]) {
      if (key === 'budget' && !M.has(state, user, 'finance.view')) continue;
      current[key] = project[key];
    }
    if (keys.includes('devStage') && project.devStage !== current.devStage) {
      runDomain(() => Delivery.moveProject(state, user, id, project.devStage));
    }
  }
}

function handoverProject(state, client, user) {
  const count = state.projects.length;
  const project = Delivery.ensureFromWon(state, client, user.id);
  if (state.projects.length > count && project?.recipients.length) {
    auditRecipients(state, user, project, [], 'handover');
  }
}

function clientIndex(clients) {
  const map = new Map();
  for (const client of clients) for (const key of contactKeys(client)) map.set(key.kind + '\0' + key.value, client.id);
  return map;
}

function rememberClient(index, client) {
  for (const key of contactKeys(client)) {
    const token = key.kind + '\0' + key.value;
    const owner = index.get(token);
    if (owner && owner !== client.id) throw new HttpError(409, 'Такой контакт уже есть в базе (телефон, email или профиль)');
    index.set(token, client.id);
  }
}

function forgetClient(index, client) {
  for (const key of contactKeys(client)) {
    const token = key.kind + '\0' + key.value;
    if (index.get(token) === client.id) index.delete(token);
  }
}

function applyClients(state, user, presented, incoming) {
  const prev = indexById(presented.clients, 'клиент');
  const next = indexById(incoming.clients, 'клиент');
  const index = clientIndex(state.clients);
  for (const [id, client] of next) {
    const before = prev.get(id);
    if (!before) {
      if (state.clients.some(item => item.id === id)) throw new HttpError(403, 'Нет доступа к клиенту');
      if (!M.has(state, user, 'clients.edit')) throw new HttpError(403, 'Добавление клиентов недоступно');
      if (client.payments != null && !same(client.payments, [])) throw new HttpError(403, 'Используйте операции счетов и оплат');
      displayFields.client(client);
      const created = {...client, id, ownerId: M.has(state, user, 'leads.manage') && !M.onProbation(user) ? (client.ownerId || '') : user.id};
      if (!String(created.name || '').trim()) throw new HttpError(400, 'Заполните имя');
      if (created.amount != null && (!Number.isFinite(Number(created.amount)) || Number(created.amount) < 0)) throw new HttpError(400, 'Некорректная сумма');
      created.amount = Number(created.amount) || 0;
      if (created.project && !M.canProject(state, user, created.project)) throw new HttpError(403, 'Нет доступа к проекту');
      if (!created.inLeadBase) {
        const pipeline = state.pipelines.find(item => item.id === created.pipelineId);
        if (!pipeline?.stages.some(stage => stage.id === created.stageId)) throw new HttpError(400, 'Выберите этап воронки');
      }
      assertContactShape(created);
      rememberClient(index, created);
      state.clients.push(created);
      handoverProject(state, created, user);
      continue;
    }
    if (same(before, client)) continue;
    const current = state.clients.find(item => item.id === id);
    if (!current || !M.canClient(state, user, current) || !M.has(state, user, 'clients.edit')) throw new HttpError(403, 'Нет доступа к клиенту');
    if (Object.hasOwn(client, 'payments') && !same(client.payments, current.payments) &&
        !(current.payments == null && same(client.payments, []))) {
      throw new HttpError(403, 'Используйте операции счетов и оплат');
    }
    displayFields.client(client, before);
    if ((client.ownerId || '') !== (current.ownerId || '') && (!M.has(state, user, 'leads.manage') || M.onProbation(user))) throw new HttpError(403, 'Назначать менеджера может руководитель отдела или админ');
    if (client.project && client.project !== current.project && !M.canProject(state, user, client.project)) throw new HttpError(403, 'Нет доступа к проекту');
    if (!client.inLeadBase && client.stageId) {
      const pipeline = state.pipelines.find(item => item.id === client.pipelineId);
      if (!pipeline?.stages.some(stage => stage.id === client.stageId)) throw new HttpError(400, 'Этап не найден');
    }
    if (!String(client.name || '').trim()) throw new HttpError(400, 'Заполните имя');
    const nextClient = {...client, id, amount: Number(client.amount) || 0};
    if (!M.has(state, user, 'leads.manage') || M.onProbation(user)) nextClient.ownerId = current.ownerId || '';
    assertContactShape(nextClient);
    forgetClient(index, current);
    rememberClient(index, nextClient);
    if (Object.hasOwn(nextClient, 'archived') && nextClient.archived) {
      nextClient.archived = true;
      nextClient.archivedAt = String(nextClient.archivedAt || current.archivedAt || new Date().toISOString());
    } else {
      nextClient.archived = false;
      delete nextClient.archivedAt;
    }
    const previousProject = current.project;
    Object.assign(current, nextClient);
    if (!current.archived) {
      delete current.archived;
      delete current.archivedAt;
    }
    if ((!current.project || !state.projects.some(item => item.id === current.project)) && previousProject && state.projects.some(item => item.id === previousProject)) {
      current.project = previousProject;
    }
    handoverProject(state, current, user);
  }
  for (const [id] of prev) {
    if (next.has(id)) continue;
    if (user.role !== 'admin') throw new HttpError(403, 'Удалять карточки клиентов может только администратор');
    const idx = state.clients.findIndex(item => item.id === id);
    if (idx >= 0) {
      forgetClient(index, state.clients[idx]);
      state.clients.splice(idx, 1);
      const hasMsg = new Set((state.externalMessages || []).map(m => m.conversationId));
      state.conversations = (state.conversations || []).filter(conv => {
        if (conv.clientId !== id) return true;
        if (!hasMsg.has(conv.id)) return false;
        conv.clientId = '';
        return true;
      });
    }
  }
}

function applyBatches(state, user, presented, incoming) {
  const prev = indexById(presented.leadBatches, 'база');
  const next = indexById(incoming.leadBatches, 'база');
  const can = M.has(state, user, 'leads.manage') && !M.onProbation(user);
  for (const [id, batch] of next) {
    const before = prev.get(id);
    if (!before) {
      if (state.leadBatches.some(item => item.id === id)) throw new HttpError(403, 'Нет доступа к базе лидов');
      if (!can) throw new HttpError(403, 'Импорт баз недоступен');
      state.leadBatches.push(batch);
      continue;
    }
    if (!same(before, batch)) {
      if (!can) throw new HttpError(403, 'Изменение базы лидов недоступно');
      if (!String(batch?.name || '').trim()) throw new HttpError(400, 'Укажите название базы');
      const index = state.leadBatches.findIndex(item => item.id === id);
      if (index >= 0) state.leadBatches[index] = batch;
    }
  }
}

function applyTasks(state, user, presented, incoming) {
  const prev = indexById(presented.tasks, 'задача');
  const next = indexById(incoming.tasks, 'задача');
  for (const [id, task] of next) {
    const before = prev.get(id);
    if (!before) {
      if (state.tasks.some(item => item.id === id)) throw new HttpError(403, 'Нет доступа к задаче');
      const created = runDomain(() => {
        const copy = structuredClone(state);
        return M.addTask(copy, user, {...task, assigneeId: task.assigneeId || ''});
      });
      state.tasks.push({...created, id});
      continue;
    }
    if (same(before, task)) continue;
    const keys = changedKeys(before, task);
    // The UI runs the same model and sends its computed completion date.
    const patch = Object.fromEntries(keys.filter(key => key !== 'completedAt').map(key => [key, task[key]]));
    const updated = runDomain(() => {
      const copy = structuredClone(state);
      return M.updateTask(copy, user, id, patch);
    });
    if (keys.includes('completedAt') && (!Object.keys(patch).length || task.completedAt !== updated.completedAt)) {
      throw new HttpError(403, 'Нет доступа к изменению даты завершения задачи');
    }
    const index = state.tasks.findIndex(item => item.id === id);
    state.tasks[index] = updated;
  }
}

function applyProjectList(state, user, presented, incoming, name, onWrite) {
  const prev = indexById(presented[name], name);
  const next = indexById(incoming[name], name);
  const visible = new Set(M.visibleProjects(state, user).map(project => project.id));
  for (const [id, item] of next) {
    if (!visible.has(item.projectId)) throw new HttpError(403, 'Нет доступа к проекту');
    const before = prev.get(id);
    if (!before) {
      if (state[name].some(row => row.id === id)) throw new HttpError(403, 'Нет доступа');
      onWrite(item, null);
      state[name].push(item);
      continue;
    }
    if (!same(before, item)) onWrite(item, before);
    if (!same(before, item)) {
      const index = state[name].findIndex(row => row.id === id);
      state[name][index] = item;
    }
  }
}

function checkMeeting(item, {importing = false} = {}) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, 'Некорректная коммуникация');
  // Imported history is stored verbatim. present() hides incompatible URLs.
  const historical = importing && (item.link == null || typeof item.link === 'string');
  if (!historical && !Communications.validMeeting(item)) {
    throw new HttpError(400, 'Проверьте сервис и HTTPS-ссылку коммуникации ' + item.id);
  }
  delete item.linkUnavailable;
}

function applyCommunications(state, user, presented, incoming) {
  function allowed(item) {
    const rows = item.entityType === 'client' ? state.clients : state.projects;
    return rows.some(row => row.id === item.entityId) &&
      Communications.allowed(state, user, item.entityType, item.entityId);
  }
  const prev = indexById(presented.communications, 'коммуникация');
  const next = indexById(incoming.communications, 'коммуникация');
  for (const [id, item] of next) {
    const before = prev.get(id);
    if (!before) {
      if (state.communications.some(row => row.id === id)) throw new HttpError(403, 'Нет доступа к коммуникации');
      if (item.createdBy !== user.id) throw new HttpError(403, 'Нельзя сохранить чужую коммуникацию');
      if (!allowed(item)) throw new HttpError(403, 'Нет доступа к коммуникации');
      checkMeeting(item);
      delete item.telemostDecision;
      item.createdAt = new Date().toISOString();
      state.communications.push(item);
      continue;
    }
    if (!same(before, item)) {
      if (before.createdBy !== user.id && user.role !== 'admin') throw new HttpError(403, 'Нет доступа к коммуникации');
      const index = state.communications.findIndex(row => row.id === id);
      const stored = state.communications[index];
      if (stored.telemostDecision || item.telemostDecision) throw new HttpError(403, 'Режим и привязка встречи защищены');
      if (item.createdBy !== stored.createdBy || item.createdAt !== stored.createdAt ||
          !allowed(stored) || !allowed(item)) {
        throw new HttpError(403, 'Нет доступа к коммуникации');
      }
      // The workspace hides legacy URLs. Preserve the original on unrelated edits.
      if (!Communications.validMeeting(stored) && item.kind === stored.kind &&
          item.provider === stored.provider && (item.link === '' || item.link === stored.link)) {
        if (item.entityId !== stored.entityId || item.entityType !== stored.entityType) {
          throw new HttpError(400, 'Проверьте ссылку перед переносом коммуникации');
        }
        delete item.linkUnavailable;
        if (Object.hasOwn(stored, 'link')) item.link = stored.link;
        else delete item.link;
      } else {
        checkMeeting(item);
        if (item.kind === 'meeting' && stored.kind === item.kind && stored.provider === item.provider &&
            Communications.sameMeetingUrl(item.provider, stored.link, item.link)) {
          item.link = stored.link;
        }
      }
      state.communications[index] = item;
    }
  }
}

function applyVoice(state, user, presented, incoming) {
  const prev = indexById(presented.voiceCampaigns, 'обзвон');
  const next = indexById(incoming.voiceCampaigns, 'обзвон');
  for (const [id, item] of next) {
    const before = prev.get(id);
    if (!M.has(state, user, 'voice.manage')) throw new HttpError(403, 'Обзвон недоступен');
    if (!before) {
      if (state.voiceCampaigns.some(row => row.id === id)) throw new HttpError(403, 'Нет доступа к кампании');
      if (item.ownerId !== user.id) throw new HttpError(403, 'Кампанию можно создать только от своего имени');
      state.voiceCampaigns.push(item);
      continue;
    }
    if (!same(before, item)) {
      if (before.ownerId !== user.id && !M.has(state, user, 'clients.all')) throw new HttpError(403, 'Нет доступа к кампании');
      const index = state.voiceCampaigns.findIndex(row => row.id === id);
      state.voiceCampaigns[index] = item;
    }
  }
}

function applyInbox(state, user, presented, incoming) {
  if (!same(presented.messengerChannels, incoming.messengerChannels)) {
    if (user.role !== 'admin') throw new HttpError(403, 'Каналы настраивает админ');
    state.messengerChannels = incoming.messengerChannels || [];
  }
  const cursors = [];
  const prev = indexById(presented.conversations, 'переписка');
  const next = indexById(incoming.conversations, 'переписка');
  for (const [id, item] of next) {
    const before = prev.get(id);
    if (!same(before?.readBy, item.readBy)) {
      const marks = item.readBy;
      if (!marks || typeof marks !== 'object' || Array.isArray(marks) ||
          changedKeys(before?.readBy, marks).some(key => key !== user.id)) {
        throw new HttpError(403, 'Можно менять только свою отметку прочтения');
      }
      if (Object.hasOwn(marks, user.id)) cursors.push(item);
    }
    if (!before) {
      if (state.conversations.some(row => row.id === id)) throw new HttpError(403, 'Нет доступа к переписке');
      const client = state.clients.find(row => row.id === item.clientId);
      if (item.clientId && !Inbox.canClient(state, user, client)) throw new HttpError(403, 'Нет доступа к переписке клиента');
      if (!item.clientId && !M.has(state, user, 'inbox.unassigned')) throw new HttpError(403, 'Нет доступа к непривязанным диалогам');
      state.conversations.push(item);
      continue;
    }
    if (same(before, item)) continue;
    if (!Inbox.canRead(state, user, before)) throw new HttpError(403, 'Нет доступа к переписке');
    for (const key of changedKeys(before, item)) {
      if (key === 'readBy') continue;
      if (key === 'clientId') {
        if (!M.has(state, user, 'inbox.unassigned')) throw new HttpError(403, 'Нет прав на привязку диалога');
        const client = state.clients.find(row => row.id === item.clientId);
        if (!Inbox.canClient(state, user, client)) throw new HttpError(403, 'Нет прав на привязку диалога');
        continue;
      }
      throw new HttpError(403, 'Нельзя изменять это поле переписки');
    }
    const index = state.conversations.findIndex(row => row.id === id);
    state.conversations[index] = {...state.conversations[index], ...item, id};
  }
  const known = new Set(state.conversations.map(item => item.id));
  const prevMessages = indexById(presented.externalMessages, 'сообщение');
  const nextMessages = indexById(incoming.externalMessages, 'сообщение');
  for (const [id, item] of nextMessages) {
    if (!known.has(item.conversationId)) throw new HttpError(403, 'Нет доступа к переписке');
    const conversation = state.conversations.find(row => row.id === item.conversationId);
    if (!Inbox.canRead(state, user, conversation)) throw new HttpError(403, 'Нет доступа к переписке');
    const before = prevMessages.get(id);
    if (!before) {
      if (state.externalMessages.some(row => row.id === id)) throw new HttpError(403, 'Нет доступа к сообщению');
      const ownDraft = item.direction === 'outbound' && item.status === 'draft' && item.authorId === user.id && M.has(state, user, 'inbox.reply');
      const demo = item.direction === 'inbound' && item.status === 'demo' && conversation.demo;
      if (!ownDraft && !demo) throw new HttpError(403, 'Нельзя добавить это сообщение');
      if (String(item.text || '').length > 4096) throw new HttpError(400, 'Сообщение длиннее 4096 символов');
      state.externalMessages.push(item);
      continue;
    }
    if (!same(before, item)) throw new HttpError(403, 'Сообщения мессенджера не редактируются из CRM');
  }
  for (const item of cursors) {
    const value = item.readBy[user.id];
    const max = state.externalMessages.reduce((n, m) => m.conversationId === item.id ? Math.max(n, Number(m.sequence) || 0) : n, 0);
    if (!Inbox.canRead(state, user, item)) throw new HttpError(403, 'Нет доступа к переписке');
    if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new HttpError(400, 'Некорректная отметка прочтения');
  }
}

function applyGoogle(state, user, incoming) {
  const next = incoming || '';
  if ((state.googleClientId || '') === next) return;
  const can = user.role === 'admin' || state.projects.some(project => M.canManage(state, user, project.id));
  if (!can) throw new HttpError(403, 'Подключение таблицы настраивает руководитель проекта или админ');
  state.googleClientId = String(next).slice(0, 200);
}

function saveRecords(db, requireActor, items) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Нет изменений для сохранения');
  let events = [];
  const result = db.transaction(() => {
    const user = requireActor();
    const state = store.load(db);
    upgradeInPlace(state);
    const before = structuredClone(state);
    const actor = state.users.find(item => item.id === user.id);
    if (!actor) throw new HttpError(401, 'Пользователь не найден');
    const names = {client: 'clients', project: 'projects', task: 'tasks'};
    const fresh = new Set();
    const presented = present(state, actor);
    const incoming = structuredClone(presented);
    for (const change of items) {
      const listName = names[change?.kind];
      if (!listName || !change.id) throw new HttpError(400, 'Некорректная запись');
      const server = (state[listName] || []).find(item => item.id === change.id);
      const rev = Number(change.rev) || 0;
      const visible = presented[listName].some(item => item.id === change.id);
      if (!visible && rev) throw new HttpError(403, 'Нет доступа к записи');
      if (visible && server && rev !== (Number(server.recordRev) || 1)) {
        throw new HttpError(409, 'Эту карточку уже изменили. Текст в форме сохранён — откройте карточку заново и перенесите правки.');
      }
      if (!server) fresh.add(change.id);
      const copy = structuredClone(change.data || {});
      copy.id = change.id;
      copy.recordRev = server ? (Number(server.recordRev) || 1) : 1;
      const index = incoming[listName].findIndex(item => item.id === change.id);
      if (index >= 0) incoming[listName][index] = copy;
      else incoming[listName].push(copy);
    }
    applyProjects(state, actor, presented, incoming);
    applyClients(state, actor, presented, incoming);
    applyTasks(state, actor, presented, incoming);
    for (const change of items) {
      const row = (state[names[change.kind]] || []).find(item => item.id === change.id);
      if (row) row.recordRev = fresh.has(change.id) ? 1 : (Number(row.recordRev) || 1) + 1;
    }
    events = notify.publish(db, before, state, actor.id);
    store.save(db, state);
    const next = store.bump(db);
    const view = present(state, actor);
    view.revision = next;
    return {revision: next, user: store.publicUser(actor), state: view};
  });
  notify.deliver(db, events);
  return result;
}

function updateRecordRevisions(before, state, initialRevision = 1) {
  for (const name of ['clients', 'tasks', 'projects']) {
    const prior = new Map((before[name] || []).map(row => [row.id, row]));
    for (const row of state[name] || []) {
      const old = prior.get(row.id);
      if (!old) {
        row.recordRev = initialRevision;
        continue;
      }
      const rev = Number(old.recordRev) || 1;
      row.recordRev = old.recordRev;
      row.recordRev = same(old, row) ? rev : rev + 1;
    }
  }
}

function mergeWorkspace(db, requireActor, revision, incoming, audit) {
  let events = [];
  const result = db.transaction(() => {
    const user = requireActor();
    const current = store.revision(db);
    if (Number(revision) !== current) throw new HttpError(409, 'Данные изменились на сервере. Обновите страницу и повторите действие.');
    const state = store.load(db);
    const actor = state.users.find(item => item.id === user.id);
    if (!actor) throw new HttpError(401, 'Пользователь не найден');
    upgradeInPlace(state);
    const original = structuredClone(state);
    const secrets = pullSecrets(incoming);
    const clean = secrets.clone;
    const presented = present(state, actor);
    presented.revision = current;
    // A tab opened before A-14 can still echo the entire previous directory unchanged.
    if (actor.role !== 'admin' && clean.users?.some(u => u.id !== actor.id && u.login)) {
      const previous = state.users.map(({password, password_hash, accountDisabled, ...profile}) => profile);
      if (same(previous, clean.users)) clean.users = presented.users;
    }
    applyUsers(state, actor, presented, clean, secrets);
    if (audit && state.permissionAudit.length > original.permissionAudit.length) {
      const added = state.permissionAudit.slice(original.permissionAudit.length);
      audit.roles = added.filter(entry => entry.type === 'role').length;
      audit.users = added.filter(entry => entry.type === 'user').length;
    }
    applyPipelines(state, actor, clean.pipelines);
    applyProjects(state, actor, presented, clean);
    applyClients(state, actor, presented, clean);
    applyBatches(state, actor, presented, clean);
    applyTasks(state, actor, presented, clean);
    applyProjectList(state, actor, presented, clean, 'materials', (item, before) => {
      if (before && before.projectId !== item.projectId) throw new HttpError(403, 'Нельзя перенести материал в другой проект');
      item.createdBy = before?.createdBy || actor.id;
    });
    applyProjectList(state, actor, presented, clean, 'messages', (item, before) => {
      if (before) throw new HttpError(403, 'Сообщения обсуждения не редактируются');
      if (item.from !== actor.id) throw new HttpError(403, 'Нельзя отправить сообщение от другого пользователя');
      if (!String(item.text || '').trim() || String(item.text).length > 4000) throw new HttpError(400, 'Введите сообщение до 4000 символов');
    });
    applyProjectList(state, actor, presented, clean, 'outbox', (item, before) => {
      if (before) throw new HttpError(403, 'Подготовленное письмо не редактируется');
      item.createdBy = actor.id;
    });
    applyCommunications(state, actor, presented, clean);
    applyVoice(state, actor, presented, clean);
    applyInbox(state, actor, presented, clean);
    applyGoogle(state, actor, clean.googleClientId);
    if (clean.desk && !same(state.desk, clean.desk)) {
      if (actor.role !== 'admin') throw new HttpError(403, 'Назначения по умолчанию меняет администратор');
      const rate = Math.round(Number(clean.desk.hourRate) || 0);
      state.desk = {
        dutyUserId: String(clean.desk.dutyUserId || ''),
        defaultLeaderId: String(clean.desk.defaultLeaderId || ''),
        defaultPmId: String(clean.desk.defaultPmId || ''),
        hourRate: rate > 0 ? rate : 0,
      };
    }
    const passwords = {};
    for (const [id, password] of Object.entries(secrets.accepted)) passwords[id] = hashPassword(password);
    updateRecordRevisions(original, state);
    const changedState = !same(stripVolatile(state), stripVolatile(store.load(db)));
    if (changedState || Object.keys(passwords).length) {
      const before = store.load(db);
      events = notify.publish(db, before, state, actor.id);
      // Сменили логин — старые сессии сотрудника закрываем: войти нужно уже с новым логином.
      const dropSessions = new Set(Object.keys(passwords));
      const beforeLogins = new Map((before.users || []).map(item => [item.id, String(item.login || '').trim().toLowerCase()]));
      for (const item of state.users || []) {
        const was = beforeLogins.get(item.id);
        if (was && was !== String(item.login || '').trim().toLowerCase()) dropSessions.add(item.id);
      }
      store.save(db, state, {passwords, dropSessionsFor: [...dropSessions], keepSession: user.sessionHash, keepUserId: actor.id});
      const next = store.bump(db);
      const view = present(state, actor);
      view.revision = next;
      return {revision: next, user: store.publicUser(actor), state: view};
    }
    return {revision: current, user: store.publicUser(actor), state: presented};
  });
  notify.deliver(db, events);
  return result;
}

function stripVolatile(state) {
  const copy = structuredClone(state);
  delete copy.revision;
  // tidyWorkspace sets this in memory on every load. Actual role changes are compared above.
  delete copy.rolesTidyVersion;
  return copy;
}

module.exports = {updateRecordRevisions, checkMeeting, present, workspacePayload, mergeWorkspace, saveRecords, same, upgradeInPlace, ensureLostStage};
