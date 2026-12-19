// ЛК пресейла: назначенные заявки на технический аудит по регламенту пресейла.
// Данные берутся с сервера (/api/presale): пресейл видит только свои заявки и урезанную карточку клиента.
let presaleData = null;
let presaleLoadedAt = 0;
let presaleLoading = null;
let presaleId = '';
let presaleTab = 'request';
let presaleFilter = 'open';
let presaleKept = {};
let presaleTg = {chatId: '', messages: [], error: ''};

const PRESALE_TABS = [['request', 'Заявка'], ['checklist', 'Чек-лист'], ['questions', 'Вопросы и письмо'], ['answers', 'Ответы клиента'], ['estimate', 'Оценка'], ['hours', 'Табель'], ['chat', 'Чат с командой'], ['telegram', 'Группа в Telegram']];
const PRESALE_MARKS = [['open', 'Спросить'], ['known', 'Уже известно'], ['answered', 'Ответил на встрече'], ['na', 'Не относится']];

async function presaleApi(path, options = {}) {
  const response = await fetch(path, {
    signal: options.signal,
    method: options.method || 'GET',
    credentials: 'same-origin',
    headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi'},
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) { showLogin('Сессия закончилась. Войдите снова.'); throw Error('Нужно войти'); }
  if (!response.ok) throw Error(data.error || 'Не удалось выполнить действие');
  return data;
}

function presaleOpen(id) {
  presaleId = id;
  presaleTab = 'request';
  presaleLoadedAt = 0;
}

function presaleCurrent() {
  const list = presaleData?.requests || [];
  return list.find(item => item.id === presaleId) || null;
}

function presalePut(request) {
  if (!presaleData || !request) return;
  const index = presaleData.requests.findIndex(item => item.id === request.id);
  if (index >= 0) presaleData.requests[index] = request;
  else presaleData.requests.unshift(request);
  presaleId = request.id;
}

function psDay(value) {
  if (!value) return '';
  const day = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  const [y, m, d] = day.split('-');
  return d + '.' + m + '.' + y;
}

function psWhen(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('ru-RU', {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Vladivostok'});
}

function psMeeting(value) {
  if (!value) return 'не назначена';
  const [day, time] = String(value).split('T');
  return psDay(day) + (time ? ' ' + time.slice(0, 5) : '');
}

function psText(value) {
  return esc(value).replace(/\n/g, '<br>');
}

// Несохранённый ввод переживает перерисовку экрана (например, когда пришло сообщение в Telegram).
function presaleKeep() {
  const root = document.querySelector('#presale-root');
  if (!root) return;
  for (const el of root.querySelectorAll('[data-dirty="1"]')) {
    const form = el.closest('form')?.dataset.psForm || '';
    if (!el.name) continue;
    presaleKept[form + '|' + el.name + '|' + (el.dataset.key || '')] = el.type === 'checkbox' ? el.checked : el.value;
  }
}

function presaleRestore(root) {
  for (const el of root.querySelectorAll('input[name], textarea[name], select[name]')) {
    const form = el.closest('form')?.dataset.psForm || '';
    const key = form + '|' + el.name + '|' + (el.dataset.key || '');
    if (!(key in presaleKept)) continue;
    if (el.type === 'checkbox') el.checked = !!presaleKept[key];
    else el.value = presaleKept[key];
    el.dataset.dirty = '1';
  }
}

function presaleForget(form) {
  for (const key of Object.keys(presaleKept)) if (key.startsWith(form + '|')) delete presaleKept[key];
}

function presaleView() {
  presaleKeep();
  const fresh = presaleData && Date.now() - presaleLoadedAt < 20000;
  if (!fresh) presaleLoad().catch(error => { const root = $('#presale-root'); if (root) root.innerHTML = `<p class="form-error">${esc(error.message)}</p>`; });
  else queueMicrotask(() => presalePaint());
  return '<div id="presale-root"><p class="muted">Загрузка заявок пресейла…</p></div>';
}

async function presaleLoad() {
  if (!presaleLoading) {
    presaleLoading = presaleApi('/api/presale').then(data => { presaleData = data; presaleLoadedAt = Date.now(); }).finally(() => { presaleLoading = null; });
  }
  await presaleLoading;
  presalePaint();
}

function presaleChip(request) {
  const tone = request.status === 'accepted' ? 'green' : request.status === 'cancelled' ? 'red' : ['estimate'].includes(request.status) ? 'green' : '';
  return badge(request.statusName, tone);
}

function presaleList(requests) {
  const shown = requests.filter(item => presaleFilter === 'all' || !['accepted', 'cancelled'].includes(item.status));
  if (!shown.length) return `<p class="muted">${requests.length ? 'Открытых заявок нет.' : 'Заявок пока нет.'}</p>`;
  return shown.map(item => `<button type="button" class="ps-card ${item.id === presaleId ? 'active' : ''}" data-ps="open" data-id="${esc(item.id)}"><span class="ps-card-top"><strong>${esc(item.number)} · ${esc(item.client?.name || 'Клиент')}</strong>${presaleChip(item)}</span><small>${esc(item.categoryName)} · лимит ${esc(item.hourLimit)} ч · в табеле ${esc(item.hoursUsed)} ч</small><small>Встреча: ${esc(psMeeting(item.meetingAt))}${item.estimateDue ? ' · оценка до ' + esc(psDay(item.estimateDue)) : ''}</small></button>`).join('');
}

function presalePaint() {
  const root = $('#presale-root');
  if (!root || !presaleData) return;
  const data = presaleData;
  const requests = data.requests || [];
  if (!presaleId || !requests.some(item => item.id === presaleId)) presaleId = (requests.find(item => !['accepted', 'cancelled'].includes(item.status)) || requests[0])?.id || '';
  const request = presaleCurrent();
  const mine = u().role === 'presale';
  const sub = mine ? 'Назначенные вам заявки на технический аудит: чек-лист, вопросы клиенту, оценка и табель. Цену и КП ведёт менеджер.' : 'Заявки на технический аудит и их ход. Пресейл видит только назначенные ему заявки.';
  const buttons = (data.canCreate ? '<button class="btn primary" type="button" data-ps="new">Новая заявка пресейлу</button>' : '') + '<button class="btn" type="button" data-ps="reload">Обновить</button>';
  root.innerHTML = `<div class="page-head"><div><h1>${mine ? 'ЛК пресейла' : 'Пресейл'}</h1><p>${esc(sub)}</p></div><div class="actions">${buttons}</div></div>
  <div class="ps-layout"><section class="panel ps-list"><div class="ps-filter"><button type="button" class="link ${presaleFilter === 'open' ? 'on' : ''}" data-ps="filter" data-id="open">Открытые</button><button type="button" class="link ${presaleFilter === 'all' ? 'on' : ''}" data-ps="filter" data-id="all">Все</button></div>${presaleList(requests)}</section>
  <section class="panel ps-detail">${request ? presaleDetail(request, data) : '<div class="detail"><p class="muted">Выберите заявку слева.</p></div>'}</section></div>`;
  presaleRestore(root);
  if (request && presaleTab === 'telegram') presaleFillTelegram(request).catch(error => toast(error.message));
  const box = root.querySelector('.ps-chat-box');
  if (box) box.scrollTop = box.scrollHeight;
}

function presaleDetail(r, data) {
  const join = r.meetingLink ? `<a class="btn primary" href="${esc(r.meetingLink)}" target="_blank" rel="noopener noreferrer">Подключиться к Телемосту ↗</a>` : '';
  const make = r.rights.manage && r.rights.open && !r.meetingLink ? (data.telemost.configured ? '<button class="btn" type="button" data-ps="telemost">Создать встречу в Телемосте</button>' : '<small class="muted">Телемост не подключён: ссылку на встречу вставьте через «Изменить заявку».</small>') : '';
  const edit = r.rights.manage ? '<button class="btn" type="button" data-ps="edit">Изменить заявку</button>' : '';
  const over = r.hoursLeft < 0 ? `<p class="ps-warn">Часы сверх лимита: ${esc(-r.hoursLeft)} ч. Они учитываются, только если менеджер заранее согласовал их письменно.</p>` : '';
  const tabs = PRESALE_TABS.map(([key, label]) => `<button type="button" class="ps-tab ${presaleTab === key ? 'active' : ''}" data-ps="tab" data-id="${key}">${label}${key === 'answers' && r.inbox?.length ? ` <b class="inbox-count">${r.inbox.length}</b>` : ''}${key === 'checklist' && r.openCount ? ` <small>${r.openCount}</small>` : ''}</button>`).join('');
  const body = {request: presaleRequestTab, checklist: presaleChecklistTab, questions: presaleQuestionsTab, answers: presaleAnswersTab, estimate: presaleEstimateTab, hours: presaleHoursTab, chat: presaleChatTab, telegram: presaleTelegramTab}[presaleTab] || presaleRequestTab;
  return `<div class="ps-head"><div><h2>${esc(r.number)} · ${esc(r.client?.name || 'Клиент')}${r.client?.company ? ' <small>' + esc(r.client.company) + '</small>' : ''}</h2>
  <p>${presaleChip(r)} ${esc(r.categoryName)} <span class="muted">(${esc(r.categoryGroup)})</span> · встреча ${esc(psMeeting(r.meetingAt))} · пресейл ${esc(r.presaleName || '—')} · менеджер ${esc(r.managerName || '—')}${r.developerName ? ' · разработчик ' + esc(r.developerName) : ''}</p>
  <p class="ps-hours">Часы: <strong>${esc(r.hoursUsed)}</strong> из ${esc(r.hourLimit)}${r.overLimitApproved ? ' + согласовано ' + esc(r.overLimitApproved.hours) : ''} · осталось ${esc(Math.max(0, r.hoursLeft))} ч${r.estimateDue ? ' · срок оценки до <strong>' + esc(psDay(r.estimateDue)) + '</strong>' : ''}</p>${over}</div>
  <div class="actions">${join}${make}${edit}</div></div><nav class="ps-tabs">${tabs}</nav><div class="ps-body">${body(r, data)}</div>`;
}

function presaleRequestTab(r) {
  const c = r.client || {};
  const consent = {yes: 'Клиент согласен на запись', no: 'Клиент отказался от записи: список вопросов готовим по ходу беседы', unknown: 'Согласие на запись ещё не получено'}[r.recordingConsent] || '';
  const meetings = (r.meetings || []).map(item => `<li>${esc(item.provider)} · ${esc(item.title)}${item.at ? ' · ' + esc(psWhen(item.at)) : ''}${item.link ? ` · <a href="${esc(item.link)}" target="_blank" rel="noopener noreferrer">подключиться ↗</a>` : item.linkUnavailable ? ' · Ссылка недоступна' : ''}${item.materialId ? action('Материалы', 'telemost-materials', item.materialId) : ''}${item.summary ? `<p class="muted">${psText(item.summary)}</p>` : ''}</li>`).join('');
  const notes = (c.notes || []).map(note => `<li>${esc(note)}</li>`).join('');
  const status = r.rights.manage || r.rights.work ? `<form class="ps-inline" data-ps-form="status"><label class="field">Статус заявки<select name="status">${Object.entries(presaleData.statuses).filter(([key]) => r.rights.manage || !['accepted', 'cancelled'].includes(key) || key === r.status).map(([key, label]) => option(key, label, r.status)).join('')}</select></label><button class="btn" type="submit">Сохранить статус</button></form>` : '';
  const history = (r.history || []).slice(-12).reverse().map(item => `<li>${esc(psWhen(item.at))} · ${esc(item.text)}</li>`).join('');
  return `<div class="ps-grid"><div><h3>Заявка от менеджера</h3><p>${r.brief ? psText(r.brief) : '<span class="muted">Менеджер не добавил описание.</span>'}</p>
  <p><strong>Категория:</strong> ${esc(r.categoryName)}. <strong>Лимит часов:</strong> ${esc(r.hourLimit)} ч. <strong>Срок оценки:</strong> ${esc(r.estimateDays)} рабочих дня со дня, следующего за получением ответов.</p>
  <p><strong>Запись встречи:</strong> ${esc(consent)}.</p>${status}
  <h3>Встречи</h3>${r.meetingLink ? `<p>Телемост: <a href="${esc(r.meetingLink)}" target="_blank" rel="noopener noreferrer">${esc(r.meetingLink)}</a></p>` : r.meetingLinkUnavailable ? '<p class="muted">Ссылка недоступна</p>' : '<p class="muted">Ссылки на встречу пока нет. Её добавляет менеджер.</p>'}${meetings ? `<ul class="ps-ul">${meetings}</ul>` : ''}
  <div class="ps-rules"><strong>Правила пресейла</strong><ul><li>Встречу ведёт менеджер. Пресейл слушает и в конце задаёт главные вопросы (★).</li><li>Не продаём, не обсуждаем цену и скидки, не обещаем сроки.</li><li>Записи и расшифровки не копируем, не скачиваем и не пересылаем. Свою запись не ведём.</li><li>Клиенту пишем только по поручению менеджера.</li></ul></div></div>
  <div><h3>Карточка клиента</h3><p><strong>${esc(c.name || '')}</strong>${c.company ? ' · ' + esc(c.company) : ''}</p><p class="muted">${[c.stage && 'Этап: ' + c.stage, c.source && 'Источник: ' + c.source, c.project && 'Проект: ' + c.project].filter(Boolean).map(esc).join(' · ')}</p>
  ${c.task ? `<p><strong>Задача клиента:</strong> ${psText(c.task)}</p>` : ''}${c.managerComment ? `<p><strong>Комментарий менеджера:</strong> ${psText(c.managerComment)}</p>` : ''}
  <p class="muted">Телефоны клиента скрыты: связь с клиентом ведёт менеджер.</p>${notes ? `<details><summary>Заметки из карточки (${(c.notes || []).length})</summary><ul class="ps-ul">${notes}</ul></details>` : ''}
  <h3>История заявки</h3><ul class="ps-ul">${history || '<li class="muted">Пусто</li>'}</ul></div></div>`;
}

function presaleChecklistTab(r) {
  const can = r.rights.work && r.rights.open;
  const marks = r.checklist || {};
  const sections = (r.sections || []).map(section => `<h3>${esc(section.title)}</h3>${section.questions.map(q => {
    const mark = marks[q.id] || {state: 'open', note: ''};
    const ai = r.aiCheck && !r.aiCheck.appliedAt ? (r.aiCheck.marks || []).find(item => item.id === q.id && item.answered) : null;
    return `<div class="ps-q ${mark.state}"><div class="ps-q-text">${q.star ? '<b class="ps-star" title="Главный вопрос">★</b>' : ''}${q.ai ? '<span class="chip">ИИ-ассистент</span> ' : ''}${esc(q.text)}<small>Влияет на: ${esc(q.affects)}</small>${ai ? `<small class="ps-ai">ИИ: похоже, ответ прозвучал — «${esc(ai.evidence)}»</small>` : ''}</div>
    <div class="ps-q-mark"><select name="mark" data-key="${esc(q.id)}" ${can ? '' : 'disabled'}>${PRESALE_MARKS.map(([key, label]) => option(key, label, mark.state)).join('')}</select><input name="note" data-key="${esc(q.id)}" value="${esc(mark.note)}" placeholder="Что уже известно / ответ" ${can ? '' : 'disabled'}></div></div>`;
  }).join('')}`).join('');
  const all = (r.sections || []).flatMap(section => section.questions);
  const starOpen = all.filter(q => q.star && (marks[q.id]?.state || 'open') === 'open').length;
  const aiBox = r.aiCheck ? `<div class="ps-note">ИИ-агент проверил текст встречи ${esc(psWhen(r.aiCheck.at))}: отмечено ответов ${(r.aiCheck.marks || []).filter(item => item.answered).length}. ${r.aiCheck.appliedAt ? 'Отметки приняты.' : (can ? '<button type="button" class="btn" data-ps="ai-apply">Проверил — принять отметки ИИ</button>' : '')}</div>` : '';
  return `<p>Отметьте, что уже известно из карточки (шаг 2), и что клиент ответил на встрече (шаг 3). Всё со статусом «Спросить» попадёт в список вопросов клиенту. Главных вопросов (★) без ответа: <strong>${starOpen}</strong> — их задайте в конце встречи.</p>
  <form data-ps-form="checklist">${sections}<h3>Заметки по ходу встречи</h3><textarea name="meetingNotes" rows="6" placeholder="Технические ответы клиента по ходу встречи" ${can ? '' : 'disabled'}>${esc(r.meetingNotes || '')}</textarea>
  ${can ? `<div class="dialog-actions ps-sticky"><button class="btn" type="button" data-ps="ai-check">ИИ: отметить отвеченные по тексту встречи</button><button class="btn primary" type="submit">Сохранить чек-лист</button></div>` : ''}</form>${aiBox}`;
}

function presaleQuestionsTab(r, data) {
  const work = r.rights.work && r.rights.open;
  const custom = (r.customQuestions || []).map(item => `<li>${esc(item.text)} <small class="muted">${esc(item.topic)}</small>${work ? ` <button type="button" class="link" data-ps="cq-remove" data-id="${esc(item.id)}">убрать</button>` : ''}</li>`).join('');
  const addForm = work ? `<form class="ps-inline" data-ps-form="cq"><label class="field">Свой вопрос<input name="text" maxlength="600" placeholder="Например: сколько филиалов подключаем?" required></label><label class="field">Тема<select name="topic">${(data.topics || []).map(topic => option(topic, topic, 'Процессы')).join('')}</select></label><button class="btn" type="submit">Добавить</button></form>` : '';
  const ready = work ? `<button class="btn" type="button" data-ps="questions-ready">${r.questionsReadyAt ? 'Список передан менеджеру ' + esc(psWhen(r.questionsReadyAt)) + ' · передать ещё раз' : 'Передать список менеджеру'}</button>` : '';
  const emails = r.client?.emails || [];
  const mailOff = !data.mail.send ? '<p class="ps-warn">Почта CRM не подключена: письмо сохранится черновиком, клиент его не получит.</p>' : '';
  const letterForm = r.rights.mail && r.rights.open ? (emails.length ? `<form data-ps-form="mail">${mailOff}<label class="field">Кому<select name="to">${emails.map(item => option(item, item, emails[0])).join('')}</select></label><label class="field">Тема<input name="subject" value="${esc(r.letter.subject)}" maxlength="180"></label><label class="field">Текст письма (шаблон регламента, раздел 5)<textarea name="text" rows="16">${esc(r.letter.text)}</textarea></label><label class="member-choice"><input type="checkbox" name="confirm" required> Проверил(а) адрес и текст: цену и сроки в письме не называем</label><div class="dialog-actions"><button class="btn primary" type="submit">Отправить клиенту</button></div></form>` : '<p class="muted">В карточке клиента нет почты. Попросите менеджера добавить её.</p>')
    : `<p class="muted">${r.rights.work ? 'Письмо клиенту отправляет менеджер. Чтобы вы могли отправить сами, менеджер включает это в заявке.' : ''}</p><details><summary>Текст письма по шаблону</summary><pre class="ps-pre">${esc(r.letter.text)}</pre></details>`;
  const sent = (r.letters || []).slice().reverse().map(item => `<li>${esc(psWhen(item.at))} · ${esc(item.to)} · ${item.status === 'sent' ? 'отправлено' : item.status === 'draft' ? 'черновик (почта не подключена)' : 'ошибка: ' + esc(item.error)} · ${esc(item.subject)}</li>`).join('');
  return `<p>В список входят вопросы чек-листа со статусом «Спросить» и ваши дополнительные вопросы. Сейчас вопросов: <strong>${esc(r.letter.count)}</strong>. По регламенту список уходит клиенту в день встречи.</p>
  <h3>Дополнительные вопросы</h3><ul class="ps-ul">${custom || '<li class="muted">Нет</li>'}</ul>${addForm}<div class="dialog-actions">${ready}</div>
  <h3>Письмо клиенту с вопросами</h3>${letterForm}${sent ? `<h3>Отправленные письма</h3><ul class="ps-ul">${sent}</ul>` : ''}`;
}

function presaleAnswersTab(r, data) {
  const can = (r.rights.work || r.rights.manage) && r.rights.open;
  const marks = r.checklist || {};
  const all = (r.sections || []).flatMap(section => section.questions);
  const asked = [...all.filter(q => (marks[q.id]?.state || 'open') === 'open'), ...(r.customQuestions || []).map(item => ({id: item.id, text: item.text, star: false}))];
  const inbox = (r.inbox || []).slice().reverse().map(item => `<article class="ps-mail"><small>${esc(psWhen(item.at))} · ${esc(item.from)} · ${esc(item.subject)}</small><p>${psText(item.text)}</p></article>`).join('');
  const recv = data.mail.receive || {};
  const recvNote = recv.configured ? `<p class="muted">Ответы клиента на почту CRM попадают сюда сами (проверка раз в пару минут${recv.lastCheck ? ', последняя ' + esc(psWhen(recv.lastCheck)) : ''}${recv.ok === false ? ', ошибка: ' + esc(recv.error) : ''}).</p>` : '<p class="ps-warn">Приём писем в CRM не подключён — ответы клиента перенесите сюда вручную из почты.</p>';
  const rows = asked.map(q => `<label class="field">${q.star ? '★ ' : ''}${esc(q.text)}<textarea name="answer" data-key="${esc(q.id)}" rows="2" ${can ? '' : 'disabled'}>${esc(r.answers?.[q.id] || '')}</textarea></label>`).join('');
  return `${recvNote}${inbox ? `<h3>Письма клиента</h3>${inbox}` : ''}
  <form data-ps-form="answers"><div class="ps-inline"><label class="field">Ответы ждём до<input type="date" name="answersDue" value="${esc(r.answersDue || '')}" ${r.rights.manage ? '' : 'disabled'}></label><label class="field">Ответов достаточно, получены<input type="date" name="answersReceivedAt" value="${esc(r.answersReceivedAt || '')}" ${can ? '' : 'disabled'}></label></div>
  <p class="muted">Дата получения ответов запускает срок оценки: ${esc(r.estimateDays)} рабочих дня со следующего дня.${r.estimateDue ? ' Сейчас: до ' + esc(psDay(r.estimateDue)) + '.' : ''}</p>
  <h3>Ответы по вопросам</h3>${rows || '<p class="muted">Вопросов нет.</p>'}${can ? '<div class="dialog-actions ps-sticky"><button class="btn primary" type="submit">Сохранить ответы</button></div>' : ''}</form>`;
}

function presaleEstimateTab(r) {
  const can = (r.rights.work || r.rights.review) && r.rights.open;
  const e = r.estimate || {};
  const box = (name, label, hint) => `<label class="field">${label}${hint ? ` <small class="muted">— ${hint}</small>` : ''}<textarea name="${name}" rows="4" ${can ? '' : 'disabled'}>${esc(e[name] || '')}</textarea></label>`;
  const hours = (e.hours || []).concat([{id: '', work: '', hours: ''}, {id: '', work: '', hours: ''}]);
  const total = (e.hours || []).reduce((sum, row) => sum + (Number(row.hours) || 0), 0);
  const hourRows = hours.map((row, index) => `<div class="ps-hour-row"><input name="hwork" data-key="${index}" value="${esc(row.work)}" placeholder="Работа" ${can ? '' : 'disabled'}><input name="hhours" data-key="${index}" type="number" min="0" step="0.5" value="${esc(row.hours)}" placeholder="ч" ${can ? '' : 'disabled'}><input type="hidden" name="hid" data-key="${index}" value="${esc(row.id)}"></div>`).join('');
  const confirmed = e.devConfirmedBy ? `<p class="ps-ok">Часы подтвердил разработчик ${esc(presaleData.requests.length ? (e.devConfirmedBy === r.developerId ? r.developerName : 'администратор') : '')} · ${esc(psWhen(e.devConfirmedAt))}</p>` : '<p class="ps-warn">Часы ещё не подтверждены разработчиком. Оценка без подтверждения разработчика не считается результатом.</p>';
  const confirm = r.rights.review && r.rights.open && (e.hours || []).length ? `<button class="btn" type="button" data-ps="confirm-hours" data-id="${e.devConfirmedBy ? '0' : '1'}">${e.devConfirmedBy ? 'Снять подтверждение часов' : 'Подтверждаю часы (разработчик)'}</button>` : '';
  const ready = r.rights.work && r.rights.open ? `<button class="btn" type="button" data-ps="estimate-ready">${e.readyAt ? 'Оценка передана ' + esc(psWhen(e.readyAt)) + ' · передать ещё раз' : 'Оценка готова — передать менеджеру'}</button>` : '';
  return `<p>Письменная техническая оценка по регламенту. Каждый пункт опирается на ответ клиента или помечен как допущение. ${r.estimateDue ? 'Срок: до <strong>' + esc(psDay(r.estimateDue)) + '</strong>.' : 'Срок начнётся, когда будут получены ответы клиента.'} Цену и КП готовит менеджер.</p>
  <form data-ps-form="estimate">${box('solution', 'Техническое решение')}${box('scope', 'Состав работ')}${box('exclusions', 'Исключения', 'Что не входит в работу')}
  <h3>Часы (итого ${esc(total)} ч)</h3>${hourRows}${box('deadlines', 'Сроки', 'Этапы и сколько рабочих дней на каждый')}${box('risks', 'Риски')}${box('assumptions', 'Допущения')}${box('openQuestions', 'Вопросы, оставшиеся без ответа')}
  ${can ? '<div class="dialog-actions ps-sticky"><button class="btn primary" type="submit">Сохранить оценку</button></div>' : ''}</form>${confirmed}<div class="dialog-actions">${confirm}${ready}</div>`;
}

function presaleHoursTab(r, data) {
  const can = r.rights.work;
  const rows = (r.timesheet || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date))).map(row => `<tr><td>${esc(psDay(row.date))}</td><td>${esc(data.hourKinds[row.kind] || row.kind)}</td><td>${esc(row.hours)}</td><td>${esc(row.note || '')}</td><td>${(row.userId === u().id || u().role === 'admin') && can ? `<button type="button" class="link" data-ps="ts-remove" data-id="${esc(row.id)}">удалить</button>` : ''}</td></tr>`).join('');
  const byKind = Object.entries(data.hourKinds).map(([key, label]) => `${label}: ${(r.timesheet || []).filter(row => row.kind === key).reduce((sum, row) => sum + Number(row.hours || 0), 0)} ч`).join(' · ');
  const add = can ? `<form class="ps-inline" data-ps-form="ts"><label class="field">Дата<input type="date" name="date" value="${esc(M.today())}" required></label><label class="field">Работа<select name="kind">${Object.entries(data.hourKinds).map(([key, label]) => option(key, label, 'prep')).join('')}</select></label><label class="field">Часы<input type="number" name="hours" min="0.25" max="24" step="0.25" required></label><label class="field">Комментарий<input name="note" maxlength="300"></label><button class="btn primary" type="submit">Внести</button></form>` : '';
  const approve = r.rights.manage ? `<form class="ps-inline" data-ps-form="over"><label class="field">Согласовано сверх лимита, ч<input type="number" name="hours" min="0" max="200" step="0.5" value="${esc(r.overLimitApproved?.hours || '')}"></label><label class="field">Основание (письменное согласование)<input name="note" maxlength="500" value="${esc(r.overLimitApproved?.note || '')}"></label><button class="btn" type="submit">Сохранить</button></form>` : (r.overLimitApproved ? `<p>Согласовано сверх лимита: ${esc(r.overLimitApproved.hours)} ч. ${esc(r.overLimitApproved.note || '')}</p>` : '');
  return `<p>Табель по заявке: подготовка к встрече, встреча, список вопросов, подготовка оценки. Лимит: <strong>${esc(r.hourLimit)} ч</strong>, внесено <strong>${esc(r.hoursUsed)} ч</strong>. Часы сверх лимита учитываются, только если компания согласовала их письменно заранее.</p><p class="muted">${esc(byKind)}</p>
  <div class="table-wrap"><table><thead><tr><th>Дата</th><th>Работа</th><th>Часы</th><th>Комментарий</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="muted">Пока пусто</td></tr>'}</tbody></table></div>${add}${approve}`;
}

function presaleChatTab(r) {
  const me = u().id;
  const rows = (r.chat || []).map(item => `<article class="tg-msg ${item.userId === me ? 'mine' : 'staff'}"><small>${esc(item.author)} · ${esc(psWhen(item.at))}</small><p>${psText(item.text)}</p></article>`).join('');
  return `<p class="muted">Внутренний чат по заявке: пресейл, менеджер${r.developerName ? ', разработчик' : ''} и администратор. Клиент его не видит. Общий чат команды — в разделе «Чат команды».</p>
  <div class="ps-chat-box">${rows || '<p class="muted">Сообщений пока нет.</p>'}</div><form data-ps-form="chat" class="ps-compose"><div class="tg-compose-row"><textarea name="text" maxlength="4000" required placeholder="Сообщение коллегам"></textarea><button class="btn primary" type="submit">Отправить</button></div></form>`;
}

function presaleTelegramTab(r, data) {
  if (!data.telegram.connected) return '<p class="ps-warn">Бот Telegram в CRM не подключён. Его подключает администратор в разделе «Чат команды».</p>';
  const bot = data.telegram.botUsername ? '@' + data.telegram.botUsername : 'бота CRM';
  if (!r.telegram) {
    if (!r.rights.manage) return `<p>Группа с клиентом в Telegram для этой заявки ещё не подключена. Её подключает менеджер.</p><p class="muted">Когда группа будет подключена, переписка с клиентом на этапе КП и ТЗ будет здесь.</p>`;
    const groups = (data.freeGroups || []).map(item => option(item.chatId, item.title, '')).join('');
    return `<h3>Подключить группу с клиентом</h3><ol><li>Создайте в Telegram группу с клиентом (например, «${esc(r.client?.name || 'Клиент')} · АктивПрофи»). Telegram-бот не может создать группу сам.</li><li>Добавьте в группу ${esc(bot)} и пресейла. Боту нужны права администратора, чтобы видеть сообщения.</li><li>Напишите в группе любое сообщение — группа появится в списке ниже.</li><li>Выберите группу и нажмите «Подключить». Переписка будет видна в этой заявке: менеджеру, пресейлу${r.developerName ? ', разработчику' : ''} и администратору, пока заявка открыта.</li></ol>
    ${groups ? `<form class="ps-inline" data-ps-form="tg-link"><label class="field">Группа<select name="chatId">${groups}</select></label><button class="btn primary" type="submit">Подключить</button></form>` : '<p class="muted">Новых групп пока нет. После сообщения в группе нажмите «Обновить».</p>'}`;
  }
  const unlink = r.rights.manage ? '<button type="button" class="link" data-ps="tg-unlink">Отвязать группу</button>' : '';
  return `<p>Группа «${esc(r.telegram.title)}» с клиентом. Сообщения уходят в группу от вашего имени. ${unlink}</p><p class="muted">Пресейл видит группу, пока заявка открыта. Цену, скидки и сроки в группе обсуждает менеджер.</p><div class="ps-chat-box" id="ps-tg-box"><p class="muted">Загрузка переписки…</p></div>${r.rights.open ? `<form data-ps-form="tg-send" class="ps-compose"><div class="tg-compose-row"><textarea name="text" maxlength="3500" required placeholder="Сообщение в группу"></textarea><button class="btn primary" type="submit">Отправить в Telegram</button></div></form>` : ''}`;
}

async function presaleFillTelegram(r) {
  const box = $('#ps-tg-box');
  if (!box || !r.telegram) return;
  const data = await presaleApi('/api/telegram/messages?chatId=' + encodeURIComponent(r.telegram.chatId));
  const target = $('#ps-tg-box');
  if (!target) return;
  target.innerHTML = typeof telegramMessagesHtml === 'function' ? telegramMessagesHtml(data.messages) : '';
  target.scrollTop = target.scrollHeight;
  presaleApi('/api/telegram/read', {method: 'POST', body: {chatId: r.telegram.chatId}}).catch(() => {});
}

async function presalePatch(body, form) {
  const r = presaleCurrent();
  const data = await presaleApi('/api/presale/requests/' + encodeURIComponent(r.id), {method: 'PATCH', body});
  if (form) presaleForget(form);
  presalePut(data.request);
  presalePaint();
  return data.request;
}

function presaleCreateForm(edit) {
  const data = presaleData;
  const r = edit ? presaleCurrent() : null;
  const clients = (data.clients || []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'ru'));
  const body = (edit ? '' : selectField('Клиент', 'clientId', option('', 'Выберите клиента', '') + clients.map(item => option(item.id, item.name + (item.company ? ' · ' + item.company : ''), '')).join(''))) +
    selectField('Пресейл-менеджер', 'presaleId', (data.presales.length ? '' : option('', 'Нет сотрудников с ролью «Пресейл-менеджер»', '')) + data.presales.map(item => option(item.id, item.name, r?.presaleId || '')).join('')) +
    selectField('Категория проекта', 'category', Object.entries(data.categories).map(([key, item]) => option(key, item.name + ' · оценка ' + item.days + ' раб. дня', r?.category || 'bot')).join('')) +
    field('Лимит часов пресейла', 'hourLimit', r?.hourLimit || '', 'number', true) +
    field('Дата и время встречи', 'meetingAt', r?.meetingAt || '', 'datetime-local') +
    field('Ссылка на встречу в Яндекс Телемосте', 'meetingLink', r?.meetingLink || '', 'url') +
    selectField('Согласие клиента на запись', 'recordingConsent', option('unknown', 'Ещё не спросили', r?.recordingConsent || 'unknown') + option('yes', 'Согласен', r?.recordingConsent || 'unknown') + option('no', 'Отказался — без записи', r?.recordingConsent || 'unknown')) +
    selectField('Разработчик для оценки (необязательно)', 'developerId', option('', 'Не указан', r?.developerId || '') + data.developers.map(item => option(item.id, item.name, r?.developerId || '')).join('')) +
    area('Что известно и что важно для пресейла', 'brief', r?.brief || '') +
    `<label class="member-choice"><input type="checkbox" name="mailByPresale" ${!r || r.mailByPresale !== false ? 'checked' : ''}> Пресейл может сам отправить клиенту письмо с вопросами из CRM (поручение менеджера)</label>` +
    `<p class="hint">Заявку ставим не позднее чем за один рабочий день до встречи. В приглашении клиенту: «Встреча будет записана с вашего согласия; запись используется только для подготовки решения».</p>`;
  const initialLink = r?.meetingLink || '';
  modal(edit ? 'Изменить заявку ' + r.number : 'Новая заявка пресейлу', body, edit ? 'Сохранить' : 'Поставить заявку', async fd => {
    const input = {presaleId: fd.get('presaleId'), category: fd.get('category'), hourLimit: Number(fd.get('hourLimit')), meetingAt: fd.get('meetingAt') || '', meetingLink: fd.get('meetingLink') || '', recordingConsent: fd.get('recordingConsent'), developerId: fd.get('developerId') || '', brief: fd.get('brief') || '', mailByPresale: fd.has('mailByPresale')};
    if (edit && (input.meetingLink === initialLink ||
        Communications.sameMeetingUrl('telemost', initialLink, input.meetingLink))) {
      delete input.meetingLink;
    }
    if (edit) await presalePatch(input);
    else {
      const result = await presaleApi('/api/presale/requests', {method: 'POST', body: {...input, clientId: fd.get('clientId')}});
      presalePut(result.request);
      presaleTab = 'request';
      toast('Заявка поставлена пресейлу. Он получит уведомление.');
    }
    return 'saved';
  });
}

function presaleFormValues(form) {
  const pick = name => [...form.querySelectorAll(`[name="${name}"]`)];
  return {pick};
}

async function presaleSubmit(form) {
  const kind = form.dataset.psForm;
  const r = presaleCurrent();
  if (!r) return;
  const {pick} = presaleFormValues(form);
  const fd = new FormData(form);
  if (kind === 'status') { await presalePatch({status: fd.get('status')}, kind); toast('Статус сохранён'); return; }
  if (kind === 'checklist') {
    const checklist = {};
    for (const el of pick('mark')) checklist[el.dataset.key] = {state: el.value, note: ''};
    for (const el of pick('note')) if (checklist[el.dataset.key]) checklist[el.dataset.key].note = el.value;
    await presalePatch({checklist, meetingNotes: fd.get('meetingNotes') || ''}, kind);
    toast('Чек-лист сохранён');
    return;
  }
  if (kind === 'cq') {
    const list = [...(r.customQuestions || []), {text: fd.get('text'), topic: fd.get('topic')}];
    await presalePatch({customQuestions: list}, kind);
    return;
  }
  if (kind === 'mail') {
    if (!fd.has('confirm')) throw Error('Подтвердите адрес и текст');
    const to = fd.get('to');
    if (!confirm('Отправить письмо клиенту на ' + to + '?')) return;
    const data = await presaleApi('/api/presale/requests/' + encodeURIComponent(r.id) + '/mail', {method: 'POST', body: {to, confirmTo: to, subject: fd.get('subject'), text: fd.get('text')}});
    presaleForget(kind);
    presalePut(data.request);
    presalePaint();
    toast('Письмо отправлено клиенту');
    return;
  }
  if (kind === 'answers') {
    const answers = {};
    for (const el of pick('answer')) answers[el.dataset.key] = el.value;
    const body = {answers, answersReceivedAt: fd.get('answersReceivedAt') || ''};
    if (r.rights.manage) body.answersDue = fd.get('answersDue') || '';
    await presalePatch(body, kind);
    toast('Ответы сохранены');
    return;
  }
  if (kind === 'estimate') {
    const works = pick('hwork'), nums = pick('hhours'), ids = pick('hid');
    const hours = works.map((el, i) => ({id: ids[i]?.value || '', work: el.value.trim(), hours: Number(nums[i]?.value) || 0})).filter(row => row.work);
    const estimate = {hours};
    for (const key of ['solution', 'scope', 'exclusions', 'deadlines', 'risks', 'assumptions', 'openQuestions']) estimate[key] = fd.get(key) || '';
    await presalePatch({estimate}, kind);
    toast('Оценка сохранена');
    return;
  }
  if (kind === 'ts') {
    await presalePatch({timesheetAdd: {date: fd.get('date'), kind: fd.get('kind'), hours: Number(fd.get('hours')), note: fd.get('note') || ''}}, kind);
    toast('Часы внесены в табель');
    return;
  }
  if (kind === 'over') {
    await presalePatch({overLimitApproved: {hours: Number(fd.get('hours')) || 0, note: fd.get('note') || ''}}, kind);
    toast('Сохранено');
    return;
  }
  if (kind === 'chat') {
    const data = await presaleApi('/api/presale/requests/' + encodeURIComponent(r.id) + '/chat', {method: 'POST', body: {text: fd.get('text')}});
    presaleForget(kind);
    r.chat = data.chat;
    presalePaint();
    return;
  }
  if (kind === 'tg-link') {
    const data = await presaleApi('/api/presale/requests/' + encodeURIComponent(r.id) + '/telegram', {method: 'POST', body: {chatId: fd.get('chatId')}});
    presaleLoadedAt = 0;
    presalePut(data.request);
    await presaleLoad();
    toast('Группа подключена к заявке');
    return;
  }
  if (kind === 'tg-send') {
    await presaleApi('/api/telegram/messages', {method: 'POST', body: {chatId: r.telegram.chatId, text: fd.get('text')}});
    presaleForget(kind);
    form.reset();
    await presaleFillTelegram(r);
  }
}

async function presaleAction(button) {
  const kind = button.dataset.ps;
  const id = button.dataset.id || '';
  const r = presaleCurrent();
  if (kind === 'open') { presaleId = id; presaleTg = {chatId: '', messages: [], error: ''}; presalePaint(); return; }
  if (kind === 'tab') { presaleTab = id; presalePaint(); return; }
  if (kind === 'filter') { presaleFilter = id; presalePaint(); return; }
  if (kind === 'reload') { presaleLoadedAt = 0; await presaleLoad(); toast('Обновлено'); return; }
  if (kind === 'new') return presaleCreateForm(false);
  if (kind === 'edit') return presaleCreateForm(true);
  if (!r) return;
  if (kind === 'telemost') {
    const recordingConsent = await chooseMeetingMode();
    if (!recordingConsent || presaleCurrent()?.id !== r.id) return;
    button.disabled = true;
    const data = await presaleApi('/api/presale/requests/' + encodeURIComponent(r.id) + '/telemost', {method: 'POST', body:{recordingConsent}}).finally(() => { button.disabled = false; });
    presalePut(data.request); presalePaint(); toast('Встреча в Телемосте создана, ссылка в заявке'); return;
  }
  if (kind === 'ai-check') {
    button.disabled = true;
    button.textContent = 'ИИ читает текст встречи…';
    try {
      const data = await presaleApi('/api/presale/requests/' + encodeURIComponent(r.id) + '/ai-check', {method: 'POST'});
      presalePut(data.request); presalePaint(); toast('ИИ-агент отметил вопросы. Проверьте отметки и примите их.');
    } finally { button.disabled = false; }
    return;
  }
  if (kind === 'ai-apply') { await presalePatch({applyAi: true}); toast('Отметки ИИ приняты'); return; }
  if (kind === 'cq-remove') { await presalePatch({customQuestions: (r.customQuestions || []).filter(item => item.id !== id)}); return; }
  if (kind === 'questions-ready') { await presalePatch({questionsReady: true}); toast('Менеджер получил уведомление: список вопросов готов'); return; }
  if (kind === 'estimate-ready') { await presalePatch({estimateReady: true}); toast('Оценка передана менеджеру'); return; }
  if (kind === 'confirm-hours') { await presalePatch({confirmHours: id === '1'}); toast(id === '1' ? 'Часы подтверждены' : 'Подтверждение снято'); return; }
  if (kind === 'ts-remove') { await presalePatch({timesheetRemove: id}); return; }
  if (kind === 'tg-unlink') {
    if (!confirm('Отвязать группу Telegram от заявки?')) return;
    const data = await presaleApi('/api/presale/requests/' + encodeURIComponent(r.id) + '/telegram', {method: 'POST', body: {unlink: true}});
    presaleLoadedAt = 0; presalePut(data.request); await presaleLoad(); return;
  }
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-ps]');
  if (!button) return;
  event.preventDefault();
  presaleAction(button).catch(error => toast(error.message));
});
document.addEventListener('submit', event => {
  const form = event.target.closest?.('[data-ps-form]');
  if (!form) return;
  event.preventDefault();
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  presaleSubmit(form).catch(error => toast(error.message)).finally(() => { if (submit) submit.disabled = false; });
});
document.addEventListener('input', event => {
  if (event.target.closest?.('#presale-root')) event.target.dataset.dirty = '1';
});
document.addEventListener('change', event => {
  if (event.target.closest?.('#presale-root')) event.target.dataset.dirty = '1';
});
