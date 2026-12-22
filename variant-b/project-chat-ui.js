// Карточка проекта: вкладки «Обсуждение» (внутренний чат сотрудников) и «Чат с клиентом» (группа Telegram и почта клиента).
// Внутреннее обсуждение хранится отдельно и клиенту не уходит. Всё, что написано во вкладке «Чат с клиентом», увидит клиент.
const pcState = {discussion: null, client: null, loadedFor: '', sig: {discussion: '', client: ''}};

async function pcApi(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || 'GET',
    credentials: 'same-origin',
    headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi'},
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 409 && data.groupConfirmation && !options.body?.expected) {
    if (!confirm(data.error)) return null;
    return pcApi(path, {...options, body: {...options.body, replace: true, expected: data.groupConfirmation}});
  }
  if (!response.ok) throw Error(data.error || 'Не удалось выполнить действие');
  return data;
}

function pcWhen(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('ru-RU', {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});
}

function pcText(text, people) {
  const logins = new Set((people || []).map(person => String(person.login || '').toLowerCase()).filter(Boolean));
  return esc(text).replace(/(^|[^\p{L}\p{N}_@])(@[\p{L}\p{N}_.\-]{1,40})/gu, (all, before, tag) => {
    const word = tag.slice(1).replace(/[.\-]+$/, '').toLowerCase();
    return logins.has(word) ? before + '<mark class="pc-mention">' + tag + '</mark>' : all;
  });
}

function pcBase() {
  return '/api/projects/' + encodeURIComponent(projectId);
}

// ---------- Обсуждение ----------

function projectDiscussionView() {
  const old = (state.messages || []).filter(item => item.projectId === projectId);
  const legacy = old.length ? `<details class="pc-legacy"><summary>Старые обсуждения по задачам (${old.length})</summary>${typeof discussionView === 'function' ? discussionView() : ''}</details>` : '';
  return `<section class="panel pc-panel" id="project-discussion"><div class="panel-head"><h2>Внутренний чат сотрудников</h2></div>
    <p class="pc-internal"><b>Только для сотрудников, клиент не видит, никуда не отправляется.</b> Переписка хранится только в CRM. Видят администратор, руководитель, проджект, участники проекта и исполнители его задач.</p>
    <div id="pc-discussion-host"><p class="muted">Загрузка обсуждения…</p></div>${legacy}</section>`;
}

function pcDiscussionFeed(data) {
  return data.messages.length
    ? data.messages.map(item => `<article class="pc-msg ${item.mine ? 'mine' : ''}" data-pc-msg="${esc(String(item.id))}"><div class="pc-msg-head"><strong>${esc(item.author)}</strong>${item.roleLabel ? `<span class="pc-role">${esc(item.roleLabel)}</span>` : ''}<time>${esc(pcWhen(item.at))}</time>${item.canDelete ? `<button type="button" class="link pc-del" data-pc="delete" data-id="${esc(item.id)}" aria-label="Удалить сообщение">удалить</button>` : ''}</div>${item.text ? `<p>${pcText(item.text, data.people)}</p>` : ''}${typeof ChatFiles !== 'undefined' ? ChatFiles.renderAttachment(item.attachment) : ''}</article>`).join('')
    : '<p class="muted pc-empty">Пока сообщений нет — напишите первым. Сообщение увидит только команда проекта.</p>';
}

function pcDiscussionHtml(data) {
  const me = u().id;
  const chips = data.people.filter(person => person.id !== me && person.login).map(person => `<button type="button" class="pc-chip" data-pc="mention" data-login="${esc(person.login)}" title="${esc(person.roleLabel)}">@${esc(person.login)} <small>${esc(person.name)}</small></button>`).join('');
  return `<div class="pc-feed" id="pc-feed">${pcDiscussionFeed(data)}</div>
    <form id="pc-discussion-form" class="pc-form"><label class="field">Сообщение для команды<textarea name="text" rows="3" maxlength="4000" placeholder="Что обсудить с командой? Чтобы позвать коллегу, напишите @логин или нажмите на имя ниже"></textarea></label>
    ${chips ? `<div class="pc-chips"><span class="muted">Позвать:</span>${chips}</div>` : ''}
    ${typeof ChatFiles !== 'undefined' ? ChatFiles.pickerHtml('pc-disc') : ''}
    <div class="pc-actions"><span class="muted">Ctrl+Enter — отправить. Упомянутому придёт уведомление.</span><button class="btn primary" type="submit">Отправить команде</button></div></form>`;
}

function pcSignature(items) {
  return items.map(item => item.id + ':' + (item.status || '') + ':' + String(item.text || '').length + ':' + (item.attachment?.id || '')).join('|');
}

function pcRenderDiscussion(data, keepForm) {
  const host = $('#pc-discussion-host');
  if (!host) return;
  pcState.discussion = data;
  if (keepForm && $('#pc-feed')) {
    const feed = $('#pc-feed');
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
    feed.innerHTML = pcDiscussionFeed(data);
    if (atBottom) feed.scrollTop = feed.scrollHeight;
    return;
  }
  host.innerHTML = pcDiscussionHtml(data);
  const feed = $('#pc-feed');
  if (feed) feed.scrollTop = feed.scrollHeight;
}

async function pcLoadDiscussion(keep) {
  const data = await pcApi(pcBase() + '/discussion');
  const signature = pcSignature(data.messages);
  if (keep && signature === pcState.sig.discussion) return;
  pcState.sig.discussion = signature;
  pcRenderDiscussion(data, keep);
  pcJumpToMessage();
  if (data.unread) pcApi(pcBase() + '/discussion/read', {method: 'POST', body: {}}).catch(() => {});
}

// ---------- Чат с клиентом ----------

function projectClientChatView() {
  return `<section class="panel pc-panel" id="project-clientchat"><div class="panel-head"><h2>Чат с клиентом</h2></div>
    <div class="pc-client-warn" role="note"><b>Всё, что вы напишете на этой вкладке, увидит клиент.</b> Сообщение уйдёт в группу Telegram и/или на почту клиента. Рабочие вопросы к команде пишите во вкладке «Обсуждение».</div>
    <div id="pc-client-host"><p class="muted">Загрузка переписки…</p></div></section>`;
}

function pcBadge(ok, yes, no) {
  return `<span class="pc-state ${ok ? 'ok' : 'off'}">${ok ? yes : no}</span>`;
}

function pcStatusHtml(data) {
  const tg = data.telegram;
  const group = tg.groups[0];
  const mail = data.mail;
  const receive = mail.receive;
  const groupText = group ? esc(group.title) : 'не привязана';
  const receiveHtml = receive.configured ? pcBadge(receive.ok !== false, 'подключён', 'ошибка') + (receive.ok === false && receive.error ? ` <small>${esc(receive.error)}</small>` : '') + (receive.lastCheck && receive.ok !== false ? ` <small>проверка ${esc(pcWhen(receive.lastCheck))}</small>` : '') : pcBadge(false, '', 'не подключено');
  return `<dl class="pc-status"><div><dt>Telegram-бот</dt><dd>${pcBadge(tg.connected, tg.mock ? 'учебный режим' : 'подключён', 'не подключено')}</dd></div>
    <div><dt>Группа клиента</dt><dd>${pcBadge(Boolean(group), groupText, 'не привязана')}</dd></div>
    <div><dt>Отправка писем</dt><dd>${data.rights.mail ? pcBadge(mail.send, 'подключена', 'не подключено') : '<span class="muted">нет доступа</span>'}</dd></div>
    <div><dt>Приём ответов на почту</dt><dd>${data.rights.mail ? receiveHtml : '<span class="muted">нет доступа</span>'}</dd></div></dl>`;
}

// ---------- Окно «Подключить группу клиента» (Telegram; МАКС — позже) ----------
const pcGroupUi = {projectId: '', open: false, channel: 'telegram', input: '', check: null, checkedInput: '', error: '', notice: '', overview: null};

function pcGroupResetIfOtherProject(id) {
  if (pcGroupUi.projectId !== id) Object.assign(pcGroupUi, {projectId: id, open: false, channel: 'telegram', input: '', check: null, checkedInput: '', error: '', notice: '', overview: null});
}

function pcGroupBotName(data) {
  return data.telegram.botUsername ? '@' + data.telegram.botUsername : '@CRM_ActivProfi_Bot';
}

function pcGroupStepsHtml(data) {
  const bot = esc(pcGroupBotName(data));
  return `<details class="pc-gc-steps" open><summary>Как подключить — 3 шага</summary><ol>
    <li>В Telegram откройте группу с клиентом → нажмите на название группы → «Добавить участников» → найдите <b>${bot}</b> → добавьте.</li>
    <li>Там же откройте список участников → нажмите на ${bot} → «Назначить администратором» → сохраните. Тогда бот видит все сообщения группы (без этого Telegram по умолчанию показывает боту только команды).</li>
    <li>Напишите в группе любое сообщение, например «тест». Через несколько секунд группа появится в списке ниже — нажмите на неё. Или вставьте номер группы (chat_id) или её @username в поле.</li>
  </ol><p class="hint">Где взять номер группы: проще всего выбрать её из списка ниже. Если группа публичная, подойдёт её @username или ссылка вида t.me/username. Ссылка-приглашение (t.me/+…) не подходит.</p></details>`;
}

function pcGroupCheckHtml() {
  const c = pcGroupUi.check;
  if (!c) return '';
  const b = c.bot || {};
  const rows = [];
  rows.push(`<div><dt>Группа</dt><dd><b>${esc(c.title)}</b>${c.username ? ' (@' + esc(c.username) + ')' : ''} · номер ${esc(c.chatId)}</dd></div>`);
  rows.push(`<div><dt>Бот в группе</dt><dd>${b.inGroup ? pcBadge(true, 'да', '') : pcBadge(false, '', 'нет — добавьте бота в группу')}</dd></div>`);
  rows.push(`<div><dt>Бот администратор</dt><dd>${b.isAdmin ? pcBadge(true, 'да', '') : pcBadge(b.readsAll && b.inGroup, 'нет, но режим приватности выключен — бот видит сообщения', 'нет')}</dd></div>`);
  rows.push(`<div><dt>Бот видит сообщения группы</dt><dd>${b.seesMessages ? pcBadge(true, 'да', '') : pcBadge(false, '', 'нет — сделайте бота администратором')}</dd></div>`);
  if (c.link && !c.linkedHere) rows.push(`<div><dt>Уже подключена</dt><dd>${esc(c.link.title)}</dd></div>`);
  if (c.linkedHere) rows.push(`<div><dt>Уже подключена</dt><dd>к этому проекту</dd></div>`);
  return `<dl class="pc-status pc-gc-result">${rows.join('')}</dl>`;
}

function pcGroupRecentHtml() {
  const list = pcGroupUi.overview?.recent || [];
  if (!list.length) return '<p class="muted">Бот пока не видел ни одной группы. Добавьте бота в группу и напишите там сообщение.</p>';
  return `<ul class="pc-gc-recent">${list.map(item => {
    const busy = item.link && !item.thisProject ? ` <small class="muted">— подключена: ${esc(item.link.title)}</small>` : item.thisProject ? ' <small class="muted">— этот проект</small>' : '';
    return `<li><button type="button" class="btn tg-pick" data-gc="pick" data-id="${esc(item.chatId)}">${esc(item.title)}</button> <small class="muted">${esc(item.chatId)}</small>${busy}</li>`;
  }).join('')}</ul>`;
}

function pcConnectHtml(data) {
  const tg = data.telegram;
  pcGroupResetIfOtherProject(data.project.id);
  const own = tg.groups.find(item => item.kind === 'project');
  const channels = (pcGroupUi.overview?.channels) || [{id: 'telegram', label: 'Telegram', available: true}, {id: 'max', label: 'МАКС', available: false}];
  if (!data.rights.link) {
    if (own) return '';
    return `<section class="tg-connect"><h2>Группа клиента не привязана</h2><p>Группу подключает руководитель проекта или администратор.</p><button type="button" class="btn" data-tg="ask" data-scope="project" data-project="${esc(data.project.id)}">Попросить подключить</button></section>`;
  }
  if (!pcGroupUi.open && own) {
    return `<section class="tg-connect pc-gc-compact"><div class="pc-gc-row"><span>Группа Telegram: <b>«${esc(own.title)}»</b></span>
      <button type="button" class="btn" data-gc="test">Отправить тестовое сообщение</button>
      <button type="button" class="btn" data-gc="open">Настроить подключение</button></div>
      ${pcGroupUi.notice ? `<p class="pc-gc-notice">${esc(pcGroupUi.notice)}</p>` : ''}${pcGroupUi.error ? `<p class="form-error">${esc(pcGroupUi.error)}</p>` : ''}</section>`;
  }
  const tabs = `<div class="pc-gc-channels" role="tablist">${channels.map(ch => `<button type="button" class="pc-gc-channel ${pcGroupUi.channel === ch.id ? 'active' : ''}" data-gc="channel" data-id="${esc(ch.id)}" ${ch.available ? '' : 'disabled'}>${esc(ch.label)}${ch.available ? '' : ' <small>скоро</small>'}</button>`).join('')}</div>`;
  if (!tg.connected) return `<section class="tg-connect pc-gc"><h2>Подключить группу клиента</h2>${tabs}<p>Бот ещё не подключён на сервере. Группу клиента можно подключить, когда администратор подключит бота.</p></section>`;
  const checked = pcGroupUi.check && pcGroupUi.checkedInput === pcGroupUi.input.trim();
  const elsewhere = checked && pcGroupUi.check.link && !pcGroupUi.check.linkedHere;
  const canConnect = checked && pcGroupUi.check.bot?.inGroup && !pcGroupUi.check.linkedHere;
  const connectedBlock = own ? `<div class="pc-gc-connected"><p>Сейчас подключена группа <b>«${esc(own.title)}»</b> (номер ${esc(own.chatId)}).</p><div class="pc-gc-row">
      <button type="button" class="btn" data-gc="test">Отправить тестовое сообщение</button>
      <button type="button" class="btn" data-gc="disconnect">Отключить</button></div></div>` : '<p class="muted">Группа к этому проекту пока не подключена.</p>';
  return `<section class="tg-connect pc-gc"><div class="pc-gc-head"><h2>Подключить группу клиента</h2>${own ? '<button type="button" class="link" data-gc="close">Свернуть</button>' : ''}</div>${tabs}
    ${connectedBlock}
    <h3>${own ? 'Подключить другую группу' : 'Telegram-группа'}</h3>
    ${pcGroupStepsHtml(data)}
    <label class="field">Номер группы (chat_id), @username или ссылка t.me/…<input id="pc-gc-input" value="${esc(pcGroupUi.input)}" placeholder="-1001234567890 или @username" autocomplete="off" spellcheck="false"></label>
    <div class="pc-gc-row">
      <button type="button" class="btn" data-gc="check">Проверить</button>
      <button type="button" class="btn primary" data-gc="connect" ${canConnect && !elsewhere ? '' : 'disabled'}>Подключить</button>
      ${elsewhere && pcGroupUi.check.bot?.inGroup ? '<button type="button" class="btn" data-gc="replace">Перенести сюда</button>' : ''}
    </div>
    ${pcGroupUi.error ? `<p class="form-error">${esc(pcGroupUi.error)}</p>` : ''}
    ${pcGroupUi.notice ? `<p class="pc-gc-notice">${esc(pcGroupUi.notice)}</p>` : ''}
    ${checked ? pcGroupCheckHtml() : ''}
    <h3>Группы, которые бот уже видел</h3>
    ${pcGroupRecentHtml()}
  </section>`;
}

function pcFeedItem(item) {
  const out = item.direction === 'out';
  const channel = item.channel === 'email' ? 'Почта' : 'Telegram';
  let text = String(item.text || '');
  if (out && item.channel === 'telegram' && text.startsWith(item.author + ':\n')) text = text.slice(item.author.length + 2);
  const flag = item.status === 'draft' ? '<span class="pc-state off">не отправлено: почта не подключена</span>' : item.status === 'error' ? `<span class="pc-state off">ошибка${item.error ? ': ' + esc(item.error) : ''}</span>` : '';
  const file = (item.fileId ? `<div><a href="/api/telegram/files/${encodeURIComponent(item.fileId)}">Скачать ${esc(item.fileName || 'файл')}</a></div>` : '') + (typeof ChatFiles !== 'undefined' ? ChatFiles.renderAttachment(item.attachment) : '');
  const meta = item.channel === 'email' ? (item.subject ? 'тема: ' + esc(item.subject) : '') : (item.group ? 'группа «' + esc(item.group) + '»' : '');
  return `<article data-pc-msg="${esc(String(item.id))}" class="pc-msg client-${out ? 'out' : 'in'}"><div class="pc-msg-head"><strong>${esc(item.author)}</strong><span class="pc-chan ${item.channel}">${channel}</span><span class="pc-role">${out ? 'мы → клиенту' : 'от клиента'}</span><time>${esc(pcWhen(item.at))}</time></div>${meta ? `<small>${meta}</small>` : ''}<p>${esc(text)}</p>${file}${flag}</article>`;
}

function pcClientFeedHtml(data) {
  return data.feed.length ? data.feed.map(pcFeedItem).join('') : '<p class="muted pc-empty">Переписки пока нет. Сообщения клиента из группы и письма-ответы появятся здесь сами.</p>';
}

function pcComposerHtml(data) {
  const group = data.telegram.groups[0];
  const tgOk = data.telegram.connected && group;
  const emails = data.mail.emails;
  const mailOk = data.rights.mail && data.mail.send && emails.length;
  const tgWhy = !data.telegram.connected ? 'Telegram не подключён' : !group ? 'группа не привязана' : '';
  const mailWhy = !data.rights.mail ? 'писать на почту клиента могут руководитель, проджект и менеджер клиента' : !data.mail.send ? 'почта не подключена' : !emails.length ? 'в карточке клиента нет почты' : '';
  if (!tgOk && !mailOk) return `<div class="pc-form"><p class="muted">Писать клиенту пока некуда: ${[tgWhy && 'Telegram — ' + tgWhy, mailWhy && 'почта — ' + mailWhy].filter(Boolean).join('; ')}.</p></div>`;
  const tgRow = `<label class="pc-target ${tgOk ? '' : 'off'}"><input type="checkbox" name="telegram" ${tgOk ? 'checked' : 'disabled'}> В группу Telegram${group ? ' «' + esc(group.title) + '»' : ''}${tgOk ? '' : ' <small>(' + esc(tgWhy) + ')</small>'}</label>`;
  const mailRow = `<label class="pc-target ${mailOk ? '' : 'off'}"><input type="checkbox" name="mail" ${mailOk ? '' : 'disabled'}> На почту ${mailOk ? `<select name="to">${emails.map(email => `<option value="${esc(email)}">${esc(email)}</option>`).join('')}</select>` : ''}${mailOk ? '' : '<small>(' + esc(mailWhy) + ')</small>'}</label>`;
  return `<form id="pc-client-form" class="pc-form pc-client-form"><h3>Написать клиенту</h3><div class="pc-targets">${tgRow}${mailRow}</div>
    <label class="field pc-subject" hidden>Тема письма<input name="subject" maxlength="180" placeholder="Проект «${esc(data.project.title)}»"></label>
    <label class="field">Сообщение<textarea name="text" rows="4" maxlength="3500" placeholder="Текст для клиента или прикрепите файл"></textarea></label>
    ${typeof ChatFiles !== 'undefined' ? ChatFiles.pickerHtml('pc-client') : ''}
    <label class="member-choice pc-confirm"><input type="checkbox" name="confirm" required> Понимаю, что это сообщение увидит клиент</label>
    <div class="pc-actions"><span class="muted">Ctrl+Enter — отправить</span><button class="btn primary" type="submit">Отправить клиенту</button></div></form>`;
}

function pcRenderClient(data, keepForm) {
  const host = $('#pc-client-host');
  if (!host) return;
  pcState.client = data;
  const settled = !$('#pc-client-form textarea')?.value && document.activeElement?.id !== 'pc-gc-input';
  if (keepForm && $('#pc-client-feed') && !(settled && pcState.statusChanged)) {
    const feed = $('#pc-client-feed');
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
    feed.innerHTML = pcClientFeedHtml(data);
    if (atBottom) feed.scrollTop = feed.scrollHeight;
    return;
  }
  host.innerHTML = `${pcStatusHtml(data)}${pcConnectHtml(data)}<div class="pc-feed" id="pc-client-feed">${pcClientFeedHtml(data)}</div>${pcComposerHtml(data)}`;
  pcJumpToMessage();
  const feed = $('#pc-client-feed');
  if (feed) feed.scrollTop = feed.scrollHeight;
}

async function pcLoadClient(keep) {
  const data = await pcApi(pcBase() + '/client-chat');
  const statusSig = JSON.stringify([data.telegram.groups, data.telegram.connected, data.telegram.candidates, data.mail.send, data.mail.receive, data.mail.emails]);
  const signature = pcSignature(data.feed) + '|' + statusSig;
  if (keep && signature === pcState.sig.client) return;
  pcState.statusChanged = Boolean(keep) && pcState.statusSig !== undefined && pcState.statusSig !== statusSig;
  pcState.statusSig = statusSig;
  pcState.sig.client = signature;
  if (data.rights.link && (!pcGroupUi.overview || pcGroupUi.projectId !== data.project.id)) { pcGroupResetIfOtherProject(data.project.id); await pcGroupLoadOverview(); }
  pcRenderClient(data, keep);
  if (data.feed.some(item => item.channel === 'telegram')) {
    pcApi(pcBase() + '/client-chat/read', {method: 'POST', body: {}}).then(() => { if (typeof telegramTick === 'function') telegramTick().catch(() => {}); }).catch(() => {});
  }
}

// ---------- Общее ----------

async function projectChatHydrate() {
  pcLkRefresh().catch(() => {});
  if (page === 'team-chat') { pcState.sig = {discussion: '', client: ''}; pcState.statusSig = undefined; await pcLoadDiscussion(false); return; }
  if (page !== 'project') return;
  pcState.sig = {discussion: '', client: ''};
  pcState.statusSig = undefined;
  if (projectTab === 'discussions') await pcLoadDiscussion(false);
  else if (projectTab === 'clientchat') await pcLoadClient(false);
  else {
    const info = await pcApi(pcBase() + '/chat-summary').catch(() => null);
    const tab = document.querySelector('[data-action="project-tab"][data-id="discussions"]');
    if (tab && info?.discussionUnread) tab.insertAdjacentHTML('beforeend', `<b class="tg-count">${info.discussionUnread}</b>`);
  }
}

async function pcPoll() {
  if (!state || document.hidden || $('#modal')?.open) return;
  if (page === 'team-chat') { if ($('#pc-discussion-host #pc-feed')) await pcLoadDiscussion(true); return; }
  if (page === 'overview' || page === 'presale' || page === 'my-messages') { await pcLkRefresh(true); return; }
  if (page !== 'project') return;
  if (projectTab === 'discussions' && $('#pc-discussion-host #pc-feed')) await pcLoadDiscussion(true);
  else if (projectTab === 'clientchat' && $('#pc-client-host #pc-client-feed')) await pcLoadClient(true);
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-pc]');
  if (!button) return;
  event.preventDefault();
  const kind = button.dataset.pc;
  if (kind === 'open-chat') { pcOpenChat(button.dataset.id, button.dataset.full === '1', button.dataset.chat || 'internal', button.dataset.msg || ''); return; }
  if (kind === 'mention') {
    const box = $('#pc-discussion-form textarea');
    if (!box) return;
    const tag = '@' + button.dataset.login + ' ';
    const start = box.selectionStart ?? box.value.length;
    const before = box.value.slice(0, start);
    box.value = before + (before && !/\s$/.test(before) ? ' ' : '') + tag + box.value.slice(box.selectionEnd ?? start);
    box.focus();
    return;
  }
  if (kind === 'delete') {
    if (!confirm('Удалить это сообщение из обсуждения?')) return;
    pcApi(pcBase() + '/discussion/' + encodeURIComponent(button.dataset.id), {method: 'DELETE'}).then(data => { pcState.sig.discussion = pcSignature(data.messages); pcRenderDiscussion(data, true); toast('Сообщение удалено'); }).catch(error => toast(error.message));
  }
});

document.addEventListener('change', event => {
  const form = event.target.closest('#pc-client-form');
  if (!form) return;
  const subject = form.querySelector('.pc-subject');
  if (subject) subject.hidden = !form.elements.mail?.checked;
});

document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.target.closest?.('#pc-discussion-form, #pc-client-form')) {
    event.preventDefault();
    event.target.closest('form').requestSubmit();
  }
});

document.addEventListener('submit', event => {
  const form = event.target;
  if (form.id === 'pc-discussion-form') {
    event.preventDefault();
    const text = String(new FormData(form).get('text') || '').trim();
    const file = typeof ChatFiles !== 'undefined' ? ChatFiles.getFile(form) : null;
    if (!text && !file) { toast('Введите сообщение или прикрепите файл'); return; }
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    (async () => {
      const uploaded = file ? await ChatFiles.upload(file, 'discussion', projectId) : null;
      const data = await pcApi(pcBase() + '/discussion', {method: 'POST', body: {text, ...(uploaded ? {fileId: uploaded.id} : {})}});
      form.reset();
      if (typeof ChatFiles !== 'undefined') ChatFiles.clear(form);
      pcState.sig.discussion = pcSignature(data.messages);
      pcRenderDiscussion(data, true);
      const feed = $('#pc-feed');
      if (feed) feed.scrollTop = feed.scrollHeight;
    })().catch(error => toast(error.message)).finally(() => { button.disabled = false; });
    return;
  }
  if (form.id === 'pc-client-form') {
    event.preventDefault();
    const data = pcState.client;
    const fd = new FormData(form);
    const text = String(fd.get('text') || '').trim();
    const file = typeof ChatFiles !== 'undefined' ? ChatFiles.getFile(form) : null;
    if (!text && !file) return toast('Введите сообщение или прикрепите файл');
    const sendTelegram = fd.get('telegram') === 'on';
    const sendMail = fd.get('mail') === 'on';
    if (!sendTelegram && !sendMail) return toast('Выберите, куда отправить: в группу Telegram или на почту');
    if (!fd.get('confirm')) return toast('Подтвердите, что сообщение увидит клиент');
    const group = data.telegram.groups[0];
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    const done = [];
    const run = async () => {
      const uploaded = file ? await ChatFiles.upload(file, 'project-client', projectId) : null;
      const extra = uploaded ? {fileId: uploaded.id} : {};
      if (sendTelegram) {
        await pcApi(pcBase() + '/client-chat/telegram', {method: 'POST', body: {chatId: group.chatId, confirmTo: 'группа «' + group.title + '»', text, ...extra}});
        done.push('в группу Telegram');
      }
      if (sendMail) {
        const to = String(fd.get('to') || '');
        await pcApi(pcBase() + '/client-chat/mail', {method: 'POST', body: {to, confirmTo: to, subject: fd.get('subject'), text, ...extra}});
        done.push('на почту ' + to);
      }
      if (typeof ChatFiles !== 'undefined') ChatFiles.clear(form);
    };
    run().then(() => { form.reset(); toast('Отправлено клиенту: ' + done.join(' и ')); }).catch(error => toast((done.length ? 'Уже отправлено ' + done.join(' и ') + '. ' : '') + error.message)).finally(() => { button.disabled = false; pcLoadClient(false).catch(() => {}); });
  }
});

setInterval(() => { pcPoll().catch(() => {}); }, 6000);

// ---------- Блок «Сообщения по проектам» в личном кабинете ----------

const pcLk = {data: null, sig: ''};

function pcLkRowsHtml(data) {
  const items = (data && data.items) || [];
  return items.map(item => `<button type="button" class="pc-lk-row" data-pc="open-chat" data-id="${esc(item.projectId)}" data-full="${item.fullProject ? '1' : '0'}" data-chat="${esc(item.chat || 'internal')}" data-msg="${esc(item.messageId || '')}">
      <span class="pc-lk-main"><strong>${esc(item.title)}</strong><span class="pc-lk-forYou">для вас сообщение без ответа</span>${item.mentioned ? '<span class="pc-lk-mention">вас упомянули</span>' : ''}<span class="pc-lk-chat">${esc(item.chatLabel || 'Внутренний чат (сотрудники)')}</span><span class="pc-lk-text"><b>${esc(item.author)}:</b> ${esc(item.preview)}</span></span>
      <span class="pc-lk-side"><time>${esc(pcWhen(item.at))}</time><b class="pc-lk-count" title="Сообщений без ответа">${item.unanswered ?? item.unread ?? 0}</b></span></button>`).join('');
}

const PC_LK_HINT = 'Нажмите на проект — откроется нужный чат, сообщение будет подсвечено. Отметка снимается, когда вы сами ответите в этом чате.';

function pcLkHtml(data) {
  return `<section class="panel pc-lk" id="pc-lk"><div class="panel-head"><h2>Мои сообщения${data && data.total ? ` <b class="tg-count">${data.total}</b>` : ''}</h2><small class="muted">Чаты проектов</small></div>
    ${pcLkRowsHtml(data) || '<p class="muted pc-lk-empty">Сообщений без ответа для вас нет.</p>'}
    ${data && data.items && data.items.length ? `<p class="hint pc-lk-hint">${PC_LK_HINT}</p>` : ''}</section>`;
}

function pcMyMessagesPage() {
  return `<div class="page-head"><div><h1>Мои сообщения</h1><p>Проекты, где для вас есть сообщение без ответа: во внутреннем чате сотрудников или в чате с клиентом. ${PC_LK_HINT}</p></div></div>
    <div id="pc-lk-host">${pcLkHtml(pcLk.data)}</div>`;
}

function pcLkMount() {
  if (!state || !(page === 'overview' || page === 'presale' || page === 'my-messages')) return;
  const app = $('#app');
  if (!app) return;
  let host = $('#pc-lk-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'pc-lk-host';
    app.insertBefore(host, app.firstChild);
  }
  const html = pcLkHtml(pcLk.data);
  host.innerHTML = page === 'my-messages' ? html.replace('<h2>Мои сообщения', '<h2 class="pc-lk-sub">Сообщения без ответа') : html;
}

async function pcLkRefresh(keep) {
  if (!state) return;
  const data = await pcApi('/api/project-chat/inbox').catch(() => null);
  if (!data) return;
  const sig = JSON.stringify(data);
  const changed = sig !== pcLk.sig;
  pcLk.data = data;
  pcLk.sig = sig;
  pcLkBadge(data.total);
  if (page === 'overview' || page === 'presale' || page === 'my-messages') {
    if (!keep || changed || !$('#pc-lk')) pcLkMount();
  }
}

function pcLkBadge(total) {
  for (const button of document.querySelectorAll('#sidebar [data-go="my-messages"]')) pcLkBadgeOne(button, total);
}

function pcLkBadgeOne(button, total) {
  let badge = button.querySelector('.pc-lk-nav');
  if (!total) { badge?.remove(); return; }
  if (!badge) { badge = document.createElement('b'); badge.className = 'tg-count pc-lk-nav'; button.appendChild(badge); }
  badge.textContent = String(total);
}

function pcOpenChat(id, full, chat = 'internal', messageId = '') {
  projectId = id;
  pcState.jump = messageId ? {chat, id: String(messageId)} : null;
  if (chat === 'client' && full) { projectTab = 'clientchat'; go('project'); return; }
  if (full) { projectTab = 'discussions'; go('project'); }
  else go('team-chat');
}

function pcJumpToMessage() {
  const jump = pcState.jump;
  if (!jump) return;
  const node = document.querySelector(`[data-pc-msg="${CSS.escape(jump.id)}"]`);
  if (!node) return;
  pcState.jump = null;
  node.scrollIntoView({block: 'center', behavior: 'smooth'});
  node.classList.add('pc-jump');
  setTimeout(() => node.classList.remove('pc-jump'), 6000);
}

function pcTeamChatPage() {
  return `<div class="page-head"><div><h1>Внутренний чат сотрудников</h1><p>Переписка команды по проекту. Только для сотрудников, клиент не видит, никуда не отправляется.</p></div></div>
    <section class="panel pc-panel" id="project-discussion"><div id="pc-discussion-host"><p class="muted">Загрузка чата…</p></div></section>`;
}

function pcDashBanner(p) {
  return `<section class="pc-dash-banner"><div><b>Внутренний чат сотрудников</b><span>Только для сотрудников, клиент не видит, никуда не отправляется.</span></div><button type="button" class="btn primary" data-action="project-tab" data-id="discussions">Открыть внутренний чат</button></section>`;
}

// ---------- Действия окна подключения группы ----------
function pcGroupReadInput() {
  const input = $('#pc-gc-input');
  if (input) pcGroupUi.input = input.value;
}

function pcGroupRedraw() {
  if (pcState.client) pcRenderClient(pcState.client, false);
  const input = $('#pc-gc-input');
  if (input && document.activeElement !== input && pcGroupUi.focusInput) { input.focus(); pcGroupUi.focusInput = false; }
}

async function pcGroupLoadOverview() {
  try {
    pcGroupUi.overview = await pcApi(pcBase() + '/client-chat/group');
  } catch (error) {
    pcGroupUi.overview = null;
  }
}

async function pcGroupAction(kind, id) {
  if (kind !== 'pick') pcGroupReadInput();
  pcGroupUi.error = '';
  if (kind !== 'test') pcGroupUi.notice = '';
  if (kind === 'channel') { if (id === 'telegram') pcGroupUi.channel = id; pcGroupRedraw(); return; }
  if (kind === 'open') { pcGroupUi.open = true; await pcGroupLoadOverview(); pcGroupRedraw(); return; }
  if (kind === 'close') { pcGroupUi.open = false; pcGroupUi.check = null; pcGroupRedraw(); return; }
  const picked = kind === 'pick';
  if (picked) kind = 'check';
  if (kind === 'check') {
    if (picked) pcGroupUi.input = id;
    if (!pcGroupUi.input.trim()) { pcGroupUi.error = 'Введите номер группы (chat_id), @username или выберите группу из списка.'; pcGroupRedraw(); return; }
    try {
      pcGroupUi.check = await pcApi(pcBase() + '/client-chat/group/check', {method: 'POST', body: {input: pcGroupUi.input}});
      pcGroupUi.checkedInput = pcGroupUi.input.trim();
    } catch (error) {
      pcGroupUi.check = null;
      pcGroupUi.error = error.message;
    }
    pcGroupRedraw();
    return;
  }
  if (kind === 'connect' || kind === 'replace') {
    const ref = pcGroupUi.check?.chatId || pcGroupUi.input;
    try {
      const result = await pcApi(pcBase() + '/client-chat/group/connect', {method: 'POST', body: {chatId: ref}});
      if (!result) return;
      pcGroupUi.notice = 'Группа «' + result.group.title + '» подключена к проекту.';
      pcGroupUi.check = null;
      pcGroupUi.input = '';
      pcState.client = result.chat;
      await pcGroupLoadOverview();
    } catch (error) {
      pcGroupUi.error = error.message;
    }
    pcGroupRedraw();
    return;
  }
  if (kind === 'disconnect') {
    if (!confirm('Отключить группу от этого проекта? Сообщения из неё перестанут попадать в проект.')) return;
    try {
      const result = await pcApi(pcBase() + '/client-chat/group/disconnect', {method: 'POST', body: {}});
      pcState.client = result.chat;
      pcGroupUi.notice = 'Группа отключена от проекта.';
      pcGroupUi.open = true;
      await pcGroupLoadOverview();
    } catch (error) {
      pcGroupUi.error = error.message;
    }
    pcGroupRedraw();
    return;
  }
  if (kind === 'test') {
    const group = pcState.client?.telegram?.groups?.find(item => item.kind === 'project');
    if (!group) { pcGroupUi.error = 'Сначала подключите группу.'; pcGroupRedraw(); return; }
    if (!confirm('Отправить тестовое сообщение в группу «' + group.title + '»? Его увидят все участники группы, включая клиента.')) return;
    try {
      const result = await pcApi(pcBase() + '/client-chat/group/test', {method: 'POST', body: {}});
      pcState.client = result.chat;
      pcGroupUi.notice = 'Тестовое сообщение отправлено в группу «' + result.group.title + '».';
    } catch (error) {
      pcGroupUi.error = error.message;
    }
    pcGroupRedraw();
  }
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-gc]');
  if (!button || button.disabled) return;
  event.preventDefault();
  pcGroupAction(button.dataset.gc, button.dataset.id || '').catch(error => { pcGroupUi.error = error.message; pcGroupRedraw(); });
});

document.addEventListener('input', event => {
  if (event.target?.id === 'pc-gc-input') {
    pcGroupUi.input = event.target.value;
    // Проверка устарела, если текст изменили: кнопку «Подключить» снова выключаем.
    const connect = $('[data-gc="connect"]');
    if (connect && pcGroupUi.checkedInput !== pcGroupUi.input.trim()) connect.disabled = true;
  }
});

document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && event.target?.id === 'pc-gc-input') {
    event.preventDefault();
    pcGroupAction('check', '').catch(() => {});
  }
});
