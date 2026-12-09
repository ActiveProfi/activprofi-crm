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
    ? data.messages.map(item => `<article class="pc-msg ${item.mine ? 'mine' : ''}"><div class="pc-msg-head"><strong>${esc(item.author)}</strong>${item.roleLabel ? `<span class="pc-role">${esc(item.roleLabel)}</span>` : ''}<time>${esc(pcWhen(item.at))}</time>${item.canDelete ? `<button type="button" class="link pc-del" data-pc="delete" data-id="${item.id}" aria-label="Удалить сообщение">удалить</button>` : ''}</div><p>${pcText(item.text, data.people)}</p></article>`).join('')
    : '<p class="muted pc-empty">Пока сообщений нет — напишите первым. Сообщение увидит только команда проекта.</p>';
}

function pcDiscussionHtml(data) {
  const me = u().id;
  const chips = data.people.filter(person => person.id !== me && person.login).map(person => `<button type="button" class="pc-chip" data-pc="mention" data-login="${esc(person.login)}" title="${esc(person.roleLabel)}">@${esc(person.login)} <small>${esc(person.name)}</small></button>`).join('');
  return `<div class="pc-feed" id="pc-feed">${pcDiscussionFeed(data)}</div>
    <form id="pc-discussion-form" class="pc-form"><label class="field">Сообщение для команды<textarea name="text" rows="3" maxlength="4000" required placeholder="Что обсудить с командой? Чтобы позвать коллегу, напишите @логин или нажмите на имя ниже"></textarea></label>
    ${chips ? `<div class="pc-chips"><span class="muted">Позвать:</span>${chips}</div>` : ''}
    <div class="pc-actions"><span class="muted">Ctrl+Enter — отправить. Упомянутому придёт уведомление.</span><button class="btn primary" type="submit">Отправить команде</button></div></form>`;
}

function pcSignature(items) {
  return items.map(item => item.id + ':' + (item.status || '') + ':' + String(item.text || '').length).join('|');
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

function pcConnectHtml(data) {
  const tg = data.telegram;
  if (tg.groups.some(group => group.kind === 'project')) {
    const group = tg.groups.find(item => item.kind === 'project');
    return data.rights.link ? `<p class="pc-unlink"><button type="button" class="link" data-tg="unlink" data-id="${esc(group.chatId)}">Отвязать группу «${esc(group.title)}»</button></p>` : '';
  }
  const bot = tg.botUsername ? '@' + tg.botUsername : '@CRM_ActivProfi_Bot';
  const steps = `<ol><li>Добавьте ${esc(bot)} в Telegram-группу с клиентом и сделайте его администратором.</li><li>Напишите в группе любое сообщение.</li><li>Группа появится здесь. Нажмите «Подключить».</li></ol>`;
  if (!tg.connected) return `<section class="tg-connect"><h2>Telegram не подключён</h2><p>Бот ещё не подключён на сервере. Группу клиента можно привязать, когда администратор подключит бота.</p></section>`;
  if (!data.rights.link) return `<section class="tg-connect"><h2>Группа клиента не привязана</h2><p>Группу подключает руководитель проекта или администратор.</p><button type="button" class="btn" data-tg="ask" data-scope="project" data-project="${esc(data.project.id)}">Попросить подключить</button></section>`;
  const buttons = tg.candidates.map(chat => `<button type="button" class="btn tg-pick" data-tg="project" data-id="${esc(chat.chatId)}" data-project="${esc(data.project.id)}">Подключить «${esc(chat.title)}»</button>`).join('');
  return `<section class="tg-connect"><h2>Привязать группу клиента к проекту</h2><p>Переписка группы будет внутри проекта «${esc(data.project.title)}». Одна группа — один проект.</p>${steps}${buttons || '<p class="muted">Новых групп пока нет. После сообщения в группе подождите несколько секунд.</p>'}</section>`;
}

function pcFeedItem(item) {
  const out = item.direction === 'out';
  const channel = item.channel === 'email' ? 'Почта' : 'Telegram';
  let text = String(item.text || '');
  if (out && item.channel === 'telegram' && text.startsWith(item.author + ':\n')) text = text.slice(item.author.length + 2);
  const flag = item.status === 'draft' ? '<span class="pc-state off">не отправлено: почта не подключена</span>' : item.status === 'error' ? `<span class="pc-state off">ошибка${item.error ? ': ' + esc(item.error) : ''}</span>` : '';
  const file = item.fileId ? `<div><a href="/api/telegram/files/${item.fileId}">Скачать ${esc(item.fileName || 'файл')}</a></div>` : '';
  const meta = item.channel === 'email' ? (item.subject ? 'тема: ' + esc(item.subject) : '') : (item.group ? 'группа «' + esc(item.group) + '»' : '');
  return `<article class="pc-msg client-${out ? 'out' : 'in'}"><div class="pc-msg-head"><strong>${esc(item.author)}</strong><span class="pc-chan ${item.channel}">${channel}</span><span class="pc-role">${out ? 'мы → клиенту' : 'от клиента'}</span><time>${esc(pcWhen(item.at))}</time></div>${meta ? `<small>${meta}</small>` : ''}<p>${esc(text)}</p>${file}${flag}</article>`;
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
    <label class="field">Сообщение<textarea name="text" rows="4" maxlength="3500" required placeholder="Текст для клиента"></textarea></label>
    <label class="member-choice pc-confirm"><input type="checkbox" name="confirm" required> Понимаю, что это сообщение увидит клиент</label>
    <div class="pc-actions"><span class="muted">Ctrl+Enter — отправить</span><button class="btn primary" type="submit">Отправить клиенту</button></div></form>`;
}

function pcRenderClient(data, keepForm) {
  const host = $('#pc-client-host');
  if (!host) return;
  pcState.client = data;
  const settled = !$('#pc-client-form textarea')?.value;
  if (keepForm && $('#pc-client-feed') && !(settled && pcState.statusChanged)) {
    const feed = $('#pc-client-feed');
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
    feed.innerHTML = pcClientFeedHtml(data);
    if (atBottom) feed.scrollTop = feed.scrollHeight;
    return;
  }
  host.innerHTML = `${pcStatusHtml(data)}${pcConnectHtml(data)}<div class="pc-feed" id="pc-client-feed">${pcClientFeedHtml(data)}</div>${pcComposerHtml(data)}`;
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
  if (page === 'overview' || page === 'presale') { await pcLkRefresh(true); return; }
  if (page !== 'project') return;
  if (projectTab === 'discussions' && $('#pc-discussion-host #pc-feed')) await pcLoadDiscussion(true);
  else if (projectTab === 'clientchat' && $('#pc-client-host #pc-client-feed')) await pcLoadClient(true);
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-pc]');
  if (!button) return;
  event.preventDefault();
  const kind = button.dataset.pc;
  if (kind === 'open-chat') { pcOpenChat(button.dataset.id, button.dataset.full === '1'); return; }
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
    const text = new FormData(form).get('text');
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    pcApi(pcBase() + '/discussion', {method: 'POST', body: {text}}).then(data => {
      form.reset();
      pcState.sig.discussion = pcSignature(data.messages);
      pcRenderDiscussion(data, true);
      const feed = $('#pc-feed');
      if (feed) feed.scrollTop = feed.scrollHeight;
    }).catch(error => toast(error.message)).finally(() => { button.disabled = false; });
    return;
  }
  if (form.id === 'pc-client-form') {
    event.preventDefault();
    const data = pcState.client;
    const fd = new FormData(form);
    const text = String(fd.get('text') || '').trim();
    const sendTelegram = fd.get('telegram') === 'on';
    const sendMail = fd.get('mail') === 'on';
    if (!sendTelegram && !sendMail) return toast('Выберите, куда отправить: в группу Telegram или на почту');
    if (!fd.get('confirm')) return toast('Подтвердите, что сообщение увидит клиент');
    const group = data.telegram.groups[0];
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    const done = [];
    const run = async () => {
      if (sendTelegram) {
        await pcApi(pcBase() + '/client-chat/telegram', {method: 'POST', body: {chatId: group.chatId, confirmTo: 'группа «' + group.title + '»', text}});
        done.push('в группу Telegram');
      }
      if (sendMail) {
        const to = String(fd.get('to') || '');
        await pcApi(pcBase() + '/client-chat/mail', {method: 'POST', body: {to, confirmTo: to, subject: fd.get('subject'), text}});
        done.push('на почту ' + to);
      }
    };
    run().then(() => { form.reset(); toast('Отправлено клиенту: ' + done.join(' и ')); }).catch(error => toast((done.length ? 'Уже отправлено ' + done.join(' и ') + '. ' : '') + error.message)).finally(() => { button.disabled = false; pcLoadClient(false).catch(() => {}); });
  }
});

setInterval(() => { pcPoll().catch(() => {}); }, 6000);

// ---------- Блок «Сообщения по проектам» в личном кабинете ----------

const pcLk = {data: null, sig: ''};

function pcLkHtml(data) {
  const items = (data && data.items) || [];
  const rows = items.map(item => `<button type="button" class="pc-lk-row" data-pc="open-chat" data-id="${esc(item.projectId)}" data-full="${item.fullProject ? '1' : '0'}">
      <span class="pc-lk-main"><strong>${esc(item.title)}</strong>${item.mentioned ? '<span class="pc-lk-mention">вас упомянули</span>' : ''}<span class="pc-lk-text"><b>${esc(item.author)}:</b> ${esc(item.preview)}</span></span>
      <span class="pc-lk-side"><time>${esc(pcWhen(item.at))}</time><b class="pc-lk-count" title="Непрочитанных сообщений">${item.unread}</b></span></button>`).join('');
  return `<section class="panel pc-lk" id="pc-lk"><div class="panel-head"><h2>Сообщения по проектам${data && data.total ? ` <b class="tg-count">${data.total}</b>` : ''}</h2><small class="muted">Внутренний чат сотрудников</small></div>
    ${rows || '<p class="muted pc-lk-empty">Новых сообщений во внутренних чатах проектов нет.</p>'}</section>`;
}

function pcLkMount() {
  if (!state || !(page === 'overview' || page === 'presale')) return;
  const app = $('#app');
  if (!app) return;
  let host = $('#pc-lk-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'pc-lk-host';
    app.insertBefore(host, app.firstChild);
  }
  host.innerHTML = pcLkHtml(pcLk.data);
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
  if (page === 'overview' || page === 'presale') {
    if (!keep || changed || !$('#pc-lk')) pcLkMount();
  }
}

function pcLkBadge(total) {
  const button = document.querySelector('#sidebar [data-go="overview"]');
  if (!button) return;
  let badge = button.querySelector('.pc-lk-nav');
  if (!total) { badge?.remove(); return; }
  if (!badge) { badge = document.createElement('b'); badge.className = 'tg-count pc-lk-nav'; button.appendChild(badge); }
  badge.textContent = String(total);
}

function pcOpenChat(id, full) {
  projectId = id;
  if (full) { projectTab = 'discussions'; go('project'); }
  else go('team-chat');
}

function pcTeamChatPage() {
  return `<div class="page-head"><div><h1>Внутренний чат сотрудников</h1><p>Переписка команды по проекту. Только для сотрудников, клиент не видит, никуда не отправляется.</p></div></div>
    <section class="panel pc-panel" id="project-discussion"><div id="pc-discussion-host"><p class="muted">Загрузка чата…</p></div></section>`;
}

function pcDashBanner(p) {
  return `<section class="pc-dash-banner"><div><b>Внутренний чат сотрудников</b><span>Только для сотрудников, клиент не видит, никуда не отправляется.</span></div><button type="button" class="btn primary" data-action="project-tab" data-id="discussions">Открыть внутренний чат</button></section>`;
}
