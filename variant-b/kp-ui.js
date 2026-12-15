let kpCatalogue = [];
let kpPositions = [];
let kpTemplate = null;
const KP_MAIN_CODES = {bot: 'P01', assistant: 'P02', crm: 'P04', contour: 'P06'};

const KP_STYLE = `<style id="kp-simple-style">
.kp-pick-table{width:100%;border-collapse:collapse;margin:8px 0 12px}
.kp-pick-table th{text-align:left;font-size:12px;color:#31576a;font-weight:600;padding:6px 8px;border-bottom:1px solid #dce6eb}
.kp-pick-table td{padding:8px;border-bottom:1px solid #e8eef1;vertical-align:middle}
.kp-pick-table label{display:flex;align-items:center;gap:8px;margin:0;font-size:14px;color:#163244}
.kp-guide{color:#00646e;font-weight:600;white-space:nowrap}
.kp-pick-table input.kp-price{width:140px}
.kp-pick-table input[type=checkbox]{flex:0 0 auto}
.kp-total{font-size:20px;font-weight:700;color:#007982;margin:8px 0}
.kp-extra{margin:16px 0 8px;border:1px solid #dce6eb;border-radius:8px;padding:10px 16px;background:#f7fafb}
.kp-extra summary{cursor:pointer;font-weight:600;color:#163244;font-size:14px}
.kp-extra .kp-extra-body{margin-top:12px}
.kp-variant-box{border:1px solid #dce6eb;border-radius:8px;padding:12px 14px;margin:0 0 12px;background:#fff}
.kp-service-row{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin:0 0 8px}
.kp-service-row input{flex:1;min-width:120px}
.kp-project-doc{margin:0 0 16px}
#kp-manager-comment{min-height:120px}
.kp-agent{border:1px solid #b9dde0;border-radius:8px;padding:10px 14px;margin:0 0 12px;background:#f2fafa}
.kp-agent .actions{margin:6px 0}
.kp-agent-status{font-size:13px;color:#31576a;margin:4px 0}
.kp-page-box{background:#f2fbfa;border:1px solid #bfe3e0;border-radius:10px;padding:12px 14px;margin:10px 0}.kp-page-box h3{margin:0 0 6px;font-size:15px}.kp-page-box input{width:100%}
.kp-agent-note{white-space:pre-wrap;font-size:13px;line-height:1.45;color:#163244;background:#fff;border:1px solid #dce6eb;border-radius:8px;padding:10px 12px;margin:8px 0 0;max-height:320px;overflow:auto}
.kp-agent-extra td{background:#fbfdf6}
.kp-sec{margin:0 0 14px;padding:12px 14px;border:1px solid #dce6eb;border-radius:8px;background:#fff}
.kp-sec h3{margin:0 0 8px;font-size:15px;color:#163244}
.kp-sec textarea{width:100%;min-height:96px;box-sizing:border-box}
#kp-in-meeting{min-height:140px}
.kp-file-status{margin:0 0 6px}
.kp-more,.kp-vopts{margin:8px 0;border:1px solid #e3edf1;border-radius:8px;padding:6px 12px;background:#f9fcfd}
.kp-more summary,.kp-vopts summary{cursor:pointer;font-size:13px;font-weight:600;color:#31576a}
.kp-regen textarea{min-height:72px}
</style>`;

async function kpApi(path, body, method) {
  const response = await fetch(path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi'},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (data.state) adoptWorkspace(data);
  if (!response.ok) throw Object.assign(Error(data.error || 'Не удалось сохранить КП'), {status: response.status});
  return data;
}

async function loadKp() {
  const response = await fetch('/api/kp', {headers: {'X-Requested-With': 'ActivProfi'}});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) return;
  kpCatalogue = data.catalogue || [];
  kpTemplate = data.template || null;
  kpPositions = data.positions || [];
}

function kpLineTotal(line) {
  return (Number(line.qty) || 0) * (Number(line.price) || 0);
}

function kpVariantTotal(variant) {
  const subtotal = (variant.lines || []).reduce((sum, line) => sum + kpLineTotal(line), 0);
  const discount = Math.min(100, Math.max(0, Number(variant.discount) || 0));
  return Math.round(subtotal * (1 - discount / 100));
}

function kpSection(client) {
  if (!client || !M.canClient(state, u(), client)) return '';
  const versions = DisplayFields.rows(client.proposals);
  const rows = versions.map(item => `<p><b>v${esc(DisplayFields.version(item.version) ?? '—')}</b> · ${esc(String(item.createdAt || '').slice(0, 10))} · ${esc(item.choice || '')} <a href="/api/kp/files/${esc(item.fileId)}" target="_blank" rel="noopener">PDF</a>${item.htmlFileId ? ` · <a href="/api/kp/files/${esc(item.htmlFileId)}" target="_blank" rel="noopener">Страница КП</a>` : ''}</p>`).join('');
  const link = String(client.kpLink || '').trim();
  const linkHtml = link ? `<p>Интерактивное КП: ${/^https?:\/\//i.test(link) ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(link)}</a>` : esc(link)}</p>` : '<p>Ссылка на интерактивное КП не указана. Её можно добавить при сборке.</p>';
  return `<section class="kp-card"><h3>КП</h3>${rows || '<p>Версий пока нет. Соберите первую.</p>'}${linkHtml}<div class="actions">${action('Собрать КП', 'kp-build', client.id, true)}${versions.length ? action('Отправить КП', 'kp-send', client.id) : ''}</div></section>`;
}

function kpReadVariant(box) {
  const lines = [...box.querySelectorAll('[data-kp-service]')].map(row => {
    const on = row.querySelector('.kp-on');
    if (!on || !on.checked) return null;
    const service = kpCatalogue.find(item => item.id === row.dataset.serviceId);
    const name = service?.name || row.dataset.serviceName || '';
    const price = Number(row.querySelector('.kp-price')?.value) || 0;
    if (!name) return null;
    return {
      serviceId: service?.id || row.dataset.serviceId || '',
      name,
      description: service?.description || '',
      unit: service?.unit || 'проект',
      qty: 1,
      price,
    };
  }).filter(Boolean);
  return {
    name: (box.querySelector('.kp-vname')?.value || '').trim() || 'Предложение',
    duration: (box.querySelector('.kp-vduration')?.value || '').trim(),
    discount: Number(box.querySelector('.kp-vdiscount')?.value) || 0,
    fromPrice: box.querySelector('.kp-vfrom') ? box.querySelector('.kp-vfrom').checked : true,
    lines,
  };
}

function kpRefreshTotals() {
  const root = document.querySelector('#kp-editor');
  if (!root) return;
  for (const box of root.querySelectorAll('[data-variant]')) {
    const variant = kpReadVariant(box);
    const total = kpVariantTotal(variant);
    const el = box.querySelector('.kp-total');
    if (el) el.textContent = (variant.fromPrice ? 'от ' : '') + money(total);
    for (const row of box.querySelectorAll('[data-kp-service]')) {
      const on = row.querySelector('.kp-on');
      const price = row.querySelector('.kp-price');
      if (price) price.disabled = !on?.checked;
    }
  }
  const choice = root.querySelector('[name=choice]');
  if (choice) {
    const names = [...root.querySelectorAll('.kp-vname')].map(input => input.value.trim()).filter(Boolean);
    const current = choice.value;
    choice.innerHTML = names.map(name => `<option${name === current ? ' selected' : ''}>${esc(name)}</option>`).join('');
  }
}

function kpPositionRows(preset) {
  const lines = Array.isArray(preset.extraLines) ? preset.extraLines : [];
  const known = new Set(kpPositions.map(item => item.code));
  const rows = kpPositions.slice();
  for (const line of lines) if (!known.has(line.serviceId)) rows.push({code: line.serviceId, name: String(line.name || '').replace(/^P\d+(-O\d)?\s+/, ''), price: line.price, option: false});
  return rows.map(item => {
    const line = lines.find(row => row.serviceId === item.code);
    const on = Boolean(line);
    const price = line ? line.price : item.price;
    const label = item.code + ' ' + item.name + (line && line.qty > 1 ? ' ×' + line.qty : '');
    return `<tr data-kp-service data-service-id="${esc(item.code)}" data-service-name="${esc(label)}" class="kp-agent-extra"><td><label><input class="kp-on" type="checkbox"${on ? ' checked' : ''}><span>${item.option ? '↳ ' : ''}${esc(label)}</span></label></td><td class="kp-guide">от ${esc(money(item.price))}</td><td><input class="kp-price" type="number" min="0" step="1" value="${esc(price)}" aria-label="Цена для ${esc(label)}"${on ? '' : ' disabled'}></td></tr>`;
  }).join('');
}

function kpVariantBlock(index, preset = {}) {
  const selected = new Set(preset.serviceIds || []);
  const prices = preset.prices || {};
  const rows = (kpCatalogue.length ? kpCatalogue : []).map(item => {
    const on = selected.has(item.id);
    const value = prices[item.id] ?? item.price;
    return `<tr data-kp-service data-service-id="${esc(item.id)}" data-service-name="${esc(item.name)}"><td><label><input class="kp-on" type="checkbox"${on ? ' checked' : ''}><span>${esc(item.name)}</span></label></td><td class="kp-guide">от ${esc(money(item.price))}</td><td><input class="kp-price" type="number" min="0" step="1" value="${esc(value)}" aria-label="Цена для ${esc(item.name)}"${on ? '' : ' disabled'}></td></tr>`;
  }).join('');
  const more = kpPositionRows(preset);
  const moreOpen = Array.isArray(preset.extraLines) && preset.extraLines.length ? ' open' : '';
  const title = index === 0 ? '' : `<p class="hint">Вариант ${index + 1}</p>`;
  return `<section class="kp-variant-box" data-variant data-variant-index="${index}">
    ${title}
    <table class="kp-pick-table"><thead><tr><th>Продукт</th><th>Ориентир</th><th>Цена менеджера, ₽</th></tr></thead><tbody>${rows || '<tr><td colspan="3">В прайсе пока нет услуг.</td></tr>'}</tbody></table>
    ${more ? `<details class="kp-more"${moreOpen}><summary>Доп. опции и другие позиции прайса</summary><table class="kp-pick-table"><thead><tr><th>Позиция</th><th>Ориентир</th><th>Цена менеджера, ₽</th></tr></thead><tbody>${more}</tbody></table></details>` : ''}
    <p class="kp-total">от 0 ₽</p>
    <details class="kp-vopts"${preset.name ? ' open' : ''}><summary>Название, срок и скидка варианта</summary>
    <label class="member-choice"><input class="kp-vfrom" type="checkbox"${preset.fromPrice === false ? '' : ' checked'}> показывать сумму как «от»</label>
    <label class="field">Название варианта<input class="kp-vname" value="${esc(preset.name || (index === 0 ? 'Предложение' : 'Вариант ' + (index + 1)))}"></label>
    <label class="field">Срок<input class="kp-vduration" value="${esc(preset.duration || '')}" placeholder="например, от 3 недель"></label>
    <label class="field">Скидка, %<input class="kp-vdiscount" type="number" min="0" max="100" value="${esc(preset.discount || 0)}"></label></details>
  </section>`;
}

function kpReadForm() {
  const root = document.querySelector('#kp-editor');
  if (!root) throw Error('Форма КП закрыта');
  const variants = [...root.querySelectorAll('[data-variant]')].map(kpReadVariant).filter(variant => variant.lines.length);
  const names = variants.map(variant => variant.name);
  const choiceInput = root.querySelector('[name=choice]');
  const choice = (choiceInput?.value || '').trim();
  return {
    task: root.querySelector('[name=task]')?.value.trim() || '',
    solution: root.querySelector('[name=solution]')?.value.trim() || '',
    stages: root.querySelector('[name=stages]')?.value.trim() || '',
    timeline: root.querySelector('[name=timeline]')?.value.trim() || '',
    kpLink: root.querySelector('[name=kpLink]')?.value.trim() || '',
    choice: names.includes(choice) ? choice : (names[0] || ''),
    variants,
  };
}

async function kpBuild(id) {
  if (!kpCatalogue.length || !kpPositions.length) await loadKp();
  const client = state.clients.find(item => item.id === id);
  if (!client || !M.canClient(state, u(), client)) throw Error('Это не ваша сделка');
  const agentOn = ['admin', 'sales'].includes(u()?.role);
  const extras = field('Общий срок', 'timeline', '', 'text') + field('Ссылка на интерактивное КП', 'kpLink', client.kpLink || '', 'text') + `<label class="field">Какой вариант выбран для передачи в проект<select name="choice"><option>Предложение</option></select></label>${area('Задача клиента', 'task', client.clientTask || client.description || '')}${area('Решение', 'solution', '')}${area('Этапы', 'stages', '1. Обследование\n2. Настройка\n3. Запуск')}<div class="actions"><button type="button" class="btn" id="kp-add-variant">Добавить ещё вариант</button><button type="button" class="btn" id="kp-preview-btn">Предпросмотр</button></div><div id="kp-extra-variants"></div><iframe class="kp-preview" id="kp-preview-frame" hidden title="Предпросмотр КП"></iframe>`;
  const fileSection = (role, number, title) => `<section class="kp-sec" data-kp-file="${role}"><h3>${number}. ${title}</h3><p class="kp-file-status hint">Проверяю файлы…</p><input type="file" class="kp-file-input" data-role="${role}" accept=".pdf,.docx,.txt" disabled></section>`;
  const inputsHtml = agentOn ? `<section class="kp-sec"><h3>2. Комментарий менеджера</h3><textarea id="kp-in-comment" maxlength="3000" disabled placeholder="Что вы узнали о клиенте и его аудитории, на что сделать акцент в КП. Можно назвать цену: «договорились на 70 000»."></textarea><p class="hint" id="kp-in-comment-hint"></p></section>
    <section class="kp-sec"><h3>3. Расшифровка видеовстречи с клиентом и саммари</h3><textarea id="kp-in-meeting" disabled placeholder="Вставьте текст расшифровки и саммари встречи с клиентом"></textarea><p class="hint" id="kp-in-meeting-hint"></p></section>
    ${fileSection('presale', 4, 'Файл от пресейла')}${fileSection('tz', 5, 'Файл с ТЗ от разработчика')}
    <section class="kp-sec"><h3>Пожелания по стилю <span class="hint">(не обязательно)</span></h3><textarea id="kp-style" maxlength="600" rows="2" placeholder="Например: строже, без ярких цветов; зелёный цвет; CTA — бесплатный аудит. Пусто — агент сам подберёт дизайн и призыв под аудиторию клиента."></textarea></section>
    <section class="kp-agent"><div class="actions"><button type="button" class="btn primary" id="kp-agent-btn">Собрать КП агентом</button></div><p class="hint">ИИ-агент «КП-мастер» (YandexGPT) построит варианты вокруг выбранных продуктов. Файлы и расшифровка не обязательны: хватит выбора и комментария. Ничего не сохраняется как версия КП и не отправляется клиенту: проверьте, поправьте и нажмите «Сохранить версию» сами.</p><p class="kp-agent-status" id="kp-agent-status" hidden></p>
    <div class="kp-page-box" id="kp-page-box" hidden><h3>Страница КП для клиента</h3><p class="hint">Интерактивное КП под аудиторию клиента: агент сам выбирает оформление (цвета, шрифты, раскладку), блоки «боль → решение → выгода» и призыв к действию. Цены берутся из формы выше.</p><label class="field">Ссылка на демо<input type="url" id="kp-demo" placeholder="https://… (пусто — раздел демо не показывается)"></label><p class="hint" id="kp-demo-hint"></p><div class="actions"><button type="button" class="btn primary" id="kp-open-page">Открыть КП</button><button type="button" class="btn" id="kp-pdf-page">Скачать PDF</button></div><p class="hint" id="kp-page-status"></p></div>
    <div class="kp-agent-note" id="kp-agent-note" hidden></div></section>` : '';
  const regenHtml = agentOn ? `<section class="kp-sec kp-regen kp-agent" id="kp-regen" hidden><h3>Правки к черновику</h3><textarea id="kp-edits" maxlength="2000" placeholder="Например: поменяй цену на 70 000; сделай строже; зелёный цвет; CTA — бесплатный аудит; убери ассистента"></textarea><div class="actions"><button type="button" class="btn" id="kp-regen-btn">Перегенерировать</button></div><p class="kp-agent-status" id="kp-regen-status" hidden></p></section>` : '';
  modal('Собрать КП', `${KP_STYLE}<div id="kp-editor" data-client-id="${esc(client.id)}"><section class="kp-sec"><h3>1. Что делаем</h3><p class="hint">Отметьте один или несколько основных продуктов. В поле цены стоит ориентир «от» — оставьте его или укажите свою сумму. Итого — сумма цен менеджера. Доп. опции и другие позиции прайса — в свёрнутом списке ниже.</p>${kpVariantBlock(0)}</section>${inputsHtml}<details class="kp-extra"><summary>Текст КП, срок, варианты и предпросмотр</summary><div class="kp-extra-body">${extras}</div></details>${regenHtml}</div>`, 'Сохранить версию', async () => {
    const documentKp = kpReadForm();
    if (!documentKp.variants.length) throw Error('Выберите хотя бы одну услугу и укажите цену');
    const editor = document.querySelector('#kp-editor');
    const pageBody = editor?._kpPage ? {page: editor._kpPage, demo: editor.querySelector('#kp-demo')?.value.trim() || ''} : {};
    let data;
    try { data = await kpApi('/api/kp/documents', {clientId: client.id, document: documentKp, ...pageBody}); }
    catch (error) {
      if (!/изменит сумму сделки/.test(error.message) || !window.confirm(error.message)) throw error;
      data = await kpApi('/api/kp/documents', {clientId: client.id, document: documentKp, ...pageBody, confirmAmount: true});
    }
    toast('Сохранена версия КП v' + ((data.state?.clients || []).find(item => item.id === client.id)?.proposals || []).at(-1)?.version + (pageBody.page ? ': страница КП и PDF' : ''));
    return 'saved';
  });
  const root = document.querySelector('#kp-editor');
  root.addEventListener('change', kpRefreshTotals);
  root.addEventListener('input', event => {
    if (event.isTrusted && event.target.classList?.contains('kp-price')) event.target.closest('[data-kp-service]').dataset.dirty = '1';
    kpRefreshTotals();
  });
  root.querySelector('#kp-add-variant')?.addEventListener('click', event => {
    event.preventDefault();
    const box = root.querySelector('#kp-extra-variants');
    const count = root.querySelectorAll('[data-variant]').length;
    if (count >= 3) { toast('Можно добавить не больше трёх вариантов'); return; }
    box.insertAdjacentHTML('beforeend', kpVariantBlock(count));
    kpRefreshTotals();
    if (count >= 2) event.currentTarget.hidden = true;
  });
  root.querySelector('#kp-preview-btn')?.addEventListener('click', async () => {
    try {
      const data = await kpApi('/api/kp/preview', {clientId: client.id, document: kpReadForm()});
      const frame = root.querySelector('#kp-preview-frame');
      frame.hidden = false;
      frame.srcdoc = data.html;
    } catch (error) { toast(error.message); }
  });
  if (agentOn) {
    root.querySelector('#kp-agent-btn').addEventListener('click', event => { event.preventDefault(); kpRunAgent(client, root, false); });
    root.querySelector('#kp-regen-btn').addEventListener('click', event => { event.preventDefault(); kpRunAgent(client, root, true); });
    for (const input of root.querySelectorAll('#kp-in-comment,#kp-in-meeting')) input.addEventListener('change', () => kpSaveInputs(client, root, true));
    for (const input of root.querySelectorAll('.kp-file-input')) input.addEventListener('change', () => kpUploadFile(client, root, input));
    root.querySelector('#kp-open-page').addEventListener('click', event => { event.preventDefault(); kpOpenPage(client, root); });
    root.querySelector('#kp-pdf-page').addEventListener('click', event => { event.preventDefault(); kpDownloadPdf(client, root); });
    kpLoadInputs(client, root);
  }
  kpRefreshTotals();
}

function kpFileLine(slot) {
  return slot ? `Загружен: ${slot.name}${slot.createdAt ? ' · ' + slot.createdAt : ''} · хранится в ${slot.where === 'проект' ? 'проекте («Документы для КП»)' : 'сделке'}. Чтобы заменить, выберите другой файл.` : 'Файл не загружен. Можно прикрепить pdf, docx или txt до 2 МБ. Без файла агент тоже соберёт КП.';
}

function kpShowInputs(root, inputs, first) {
  const comment = root.querySelector('#kp-in-comment');
  const meeting = root.querySelector('#kp-in-meeting');
  if (first) {
    root.dataset.expectedProjectId = inputs.projectId || '';
    comment.value = comment.defaultValue = inputs.comment || '';
    meeting.value = '';
    const manual = inputs.meetingText || '';
    root._kpAuto = '';
    if (manual) { meeting.value = manual; root.querySelector('#kp-in-meeting-hint').textContent = 'Текст внесён менеджером.'; }
    else if (inputs.meetingAuto) { meeting.value = inputs.meetingAuto.text; root._kpAuto = inputs.meetingAuto.text; root.querySelector('#kp-in-meeting-hint').textContent = 'Подставлено автоматически: ' + inputs.meetingAuto.source + '. Можно поправить.'; }
    else root.querySelector('#kp-in-meeting-hint').textContent = 'Встречи с расшифровкой в CRM нет. Вставьте текст вручную или оставьте пустым.';
    meeting.defaultValue = meeting.value;
    root.querySelector('#kp-in-comment-hint').textContent = inputs.projectId ? 'Сохраняется в проекте «' + (inputs.projectTitle || '') + '» («О проекте»).' : 'Комментарий сохранится в сделке.';
  }
  let deal = root.querySelector('#kp-deal-comment');
  if (inputs.dealComment) {
    if (!deal) {
      deal = document.createElement('p');
      deal.id = 'kp-deal-comment';
      deal.className = 'hint';
      root.querySelector('#kp-in-comment-hint').after(deal);
    }
    deal.textContent = 'Комментарий сделки (не включён в КП): ' + inputs.dealComment;
  } else deal?.remove();
  for (const role of ['presale', 'tz']) root.querySelector(`[data-kp-file=${role}] .kp-file-status`).textContent = kpFileLine(inputs[role]);
}

async function kpLoadInputs(client, root) {
  try {
    const response = await fetch('/api/kp/inputs?clientId=' + encodeURIComponent(client.id), {headers: {'X-Requested-With': 'ActivProfi'}});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(data.error || 'Не удалось загрузить данные КП');
    if (!document.body.contains(root)) return;
    kpShowInputs(root, data.inputs, true);
    for (const input of root.querySelectorAll('#kp-in-comment,#kp-in-meeting,.kp-file-input')) input.disabled = false;
    root.dataset.inputsLoaded = '1';
  } catch (error) {
    root.querySelector('#kp-in-comment-hint').textContent = error.message;
    toast(error.message);
  }
}

async function kpWriteInputs(root, body, fileInput, file) {
  const write = payload => fileInput ? kpApi('/api/kp/inputs/file', payload) : kpApi('/api/kp/inputs', payload, 'PUT');
  try {
    return await write(body);
  } catch (error) {
    if (error.status !== 409) throw error;
  }
  const pending = Object.assign(Error('Не сохранено. Ввод остался в форме. Повторите сохранение без перезагрузки.'), {retry: true});
  try {
    const {inputs} = await kpApi('/api/kp/inputs?clientId=' + encodeURIComponent(body.clientId));
    const comment = root.querySelector('#kp-in-comment');
    const meeting = root.querySelector('#kp-in-meeting');
    const unchanged = (field, value) => field.value === (value ?? field.defaultValue);
    const sameText = () => unchanged(comment, body.comment) && unchanged(meeting, body.meetingText);
    if (fileInput ? fileInput.files[0] !== file : !sameText()) throw pending;
    const target = inputs.projectId ? 'проект «' + (inputs.projectTitle || inputs.projectId) + '»' : 'сделка';
    const subject = fileInput ? 'файл «' + body.name + '»' : 'введённый текст';
    if (!document.body.contains(root) || !window.confirm('Место сохранения изменилось. Сейчас это ' + target +
        '. Сохранить ' + subject + ' повторно? Уже сохранённые данные могут быть заменены.')) throw pending;
    const retry = {...body, expectedProjectId: inputs.projectId || ''};
    if (!fileInput && meeting.value === meeting.defaultValue) delete retry.meetingText;
    const saved = await write(retry);
    // A file confirmation never authorizes moving unsaved text to another project.
    if (sameText()) {
      kpShowInputs(root, saved.inputs, true);
    }
    return saved;
  } catch (error) {
    if (error.status === 409) throw pending;
    throw Object.assign(error, {retry: true});
  }
}

function kpRetryButton(anchor, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Повторить сохранение';
  button.onclick = action;
  anchor.after(button);
  return button;
}

async function kpSaveInputs(client, root, quiet) {
  if (root.dataset.inputsLoaded !== '1') return;
  root._kpRetry?.remove();
  const body = {clientId: client.id, expectedProjectId: root.dataset.expectedProjectId};
  const comment = root.querySelector('#kp-in-comment');
  if (comment.value !== comment.defaultValue) body.comment = comment.value;
  const meeting = root.querySelector('#kp-in-meeting').value;
  if (!(root._kpAuto && meeting === root._kpAuto)) body.meetingText = meeting;
  try {
    const key = JSON.stringify(body);
    if (root._kpSaving?.key !== key) root._kpSaving = {key, promise: kpWriteInputs(root, body)};
    const saving = root._kpSaving;
    const data = await saving.promise.finally(() => {
      if (root._kpSaving === saving) root._kpSaving = null;
    });
    if (body.comment !== undefined && comment.value === body.comment) {
      comment.value = comment.defaultValue = data.inputs.comment || '';
    }
    kpShowInputs(root, data.inputs, false);
    if (body.meetingText !== undefined && body.meetingText === root.querySelector('#kp-in-meeting').value) {
      root.querySelector('#kp-in-meeting').defaultValue = body.meetingText;
    }
    if (quiet) root.querySelector('#kp-in-comment-hint').textContent = 'Сохранено ' + new Date().toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'}) + (data.inputs.projectId ? ' в проекте «' + (data.inputs.projectTitle || '') + '».' : ' в сделке.');
  } catch (error) {
    if (error.retry) {
      root._kpRetry?.remove();
      root._kpRetry = kpRetryButton(root.querySelector('#kp-in-comment-hint'), () => kpSaveInputs(client, root, true));
    }
    if (!quiet) throw error;
    toast(error.message);
  }
}

async function kpUploadFile(client, root, input, expectedProjectId = root.dataset.expectedProjectId) {
  const file = input.files[0];
  input._kpRetry?.remove();
  const status = root.querySelector(`[data-kp-file=${input.dataset.role}] .kp-file-status`);
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  try {
    if (!['pdf', 'docx', 'txt'].includes(ext)) throw Error('Нужен файл pdf, docx или txt');
    if (file.size > 2 * 1024 * 1024) throw Error('Файл больше 2 МБ');
    status.textContent = 'Загружаю «' + file.name + '»…';
    const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1] || ''); reader.onerror = () => reject(Error('Не удалось прочитать файл')); reader.readAsDataURL(file); });
    const saved = await kpWriteInputs(root, {clientId: client.id, expectedProjectId, role: input.dataset.role, name: file.name, data}, input, file);
    kpShowInputs(root, saved.inputs, false);
    if (!saved.readable) status.textContent += ' Внимание: ' + (saved.problem || 'текст из файла не прочитался') + '.';
  } catch (error) {
    if (error.retry && input.files[0] === file) {
      input._kpRetry = kpRetryButton(input, () => kpUploadFile(client, root, input, expectedProjectId));
    }
    status.textContent = error.message;
    toast(error.message);
  } finally {
    if (input.files[0] === file && !input._kpRetry?.isConnected) input.value = '';
  }
}

async function kpAgentRequest(path, body) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi'},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.error || 'Агент КП не ответил. Попробуйте ещё раз.');
  return data;
}

function kpSelected(root) {
  const first = root.querySelector('[data-variant]');
  const selected = [];
  for (const row of first.querySelectorAll('[data-kp-service]')) {
    if (!row.querySelector('.kp-on')?.checked) continue;
    const code = KP_MAIN_CODES[row.dataset.serviceId] || row.dataset.serviceId;
    selected.push({code, price: row.dataset.dirty === '1' ? Number(row.querySelector('.kp-price')?.value) || 0 : 0});
  }
  return selected;
}

async function kpRunAgent(client, root, regen) {
  const button = root.querySelector(regen ? '#kp-regen-btn' : '#kp-agent-btn');
  const status = root.querySelector(regen ? '#kp-regen-status' : '#kp-agent-status');
  const note = root.querySelector('#kp-agent-note');
  if (!button || button.disabled) return;
  const edits = regen ? root.querySelector('#kp-edits').value.trim() : '';
  const style = root.querySelector('#kp-style')?.value.trim() || '';
  if (regen && !edits && !style) { status.hidden = false; status.textContent = 'Напишите, что поменять: например, «поменяй цену на 70 000» или «сделай стиль официальнее».'; return; }
  if (regen && !root._kpDraft) { status.hidden = false; status.textContent = 'Сначала соберите черновик кнопкой «Собрать КП агентом».'; return; }
  if (!regen && root._kpDraft && !window.confirm('Черновик уже собран. Собрать заново с нуля? Ваши правки в форме заменятся.')) return;
  if (root.dataset.inputsLoaded !== '1') { toast('Подождите секунду: загружаются данные сделки'); return; }
  const buttons = [...root.querySelectorAll('#kp-agent-btn,#kp-regen-btn')];
  buttons.forEach(item => { item.disabled = true; });
  status.hidden = false;
  status.textContent = 'Агент готовит черновик и страницу КП. Обычно это 30–120 секунд…';
  try {
    if (!kpCatalogue.length) await loadKp();
    await kpSaveInputs(client, root, false);
    const body = {clientId: client.id, expectedProjectId: root.dataset.expectedProjectId, selected: kpSelected(root)};
    if (style) body.style = style;
    if (regen) {
      const value = name => root.querySelector('[name=' + name + ']')?.value.trim() || '';
      body.edits = edits;
      body.previous = {...root._kpDraft, task: value('task'), solution: value('solution'), stages: value('stages'), timeline: value('timeline'), choice: value('choice') || root._kpDraft.choice};
      if (root._kpPage) body.previousPage = root._kpPage;
    }
    const started = await kpAgentRequest('/api/kp/agent', body);
    let data = started;
    const deadline = Date.now() + 5 * 60 * 1000;
    while (data.status === 'running' || !data.status) {
      if (Date.now() > deadline) throw Error('Агент думает дольше пяти минут. Попробуйте ещё раз позже.');
      await new Promise(resolve => setTimeout(resolve, 2500));
      if (!document.body.contains(root)) return;
      data = await kpAgentRequest('/api/kp/agent/' + encodeURIComponent(started.jobId));
      if (data.status === 'running') status.textContent = 'Агент готовит черновик и страницу КП… ' + (data.seconds || 0) + ' с';
    }
    if (data.status === 'error') throw Error(data.error || 'Агент не смог подготовить черновик');
    kpApplyAgent(root, data.result);
    root._kpDraft = data.result.draft;
    kpShowPage(root, data.result, regen);
    const count = (data.result.form?.variants || []).length;
    status.textContent = (regen ? 'Черновик обновлён по правкам' : 'Черновик готов') + (count ? ': вариантов — ' + count : '') + '. Он ещё не сохранён — проверьте цены и текст, затем нажмите «Сохранить версию».';
    const agentStatus = root.querySelector('#kp-agent-status');
    if (regen) { agentStatus.hidden = false; agentStatus.textContent = status.textContent; }
    note.hidden = false;
    note.textContent = kpAgentNoteText(data.result);
    root.querySelector('#kp-regen').hidden = false;
    root.querySelector('#kp-edits').value = '';
  } catch (error) {
    status.hidden = false;
    status.textContent = error.message;
    toast(error.message);
  } finally {
    buttons.forEach(item => { item.disabled = false; });
  }
}

function kpShowPage(root, result, regen) {
  const box = root.querySelector('#kp-page-box');
  if (!box) return;
  root._kpPage = result.page || null;
  box.hidden = !root._kpPage;
  const demo = root.querySelector('#kp-demo');
  const hint = root.querySelector('#kp-demo-hint');
  if (!regen || !demo.value.trim()) demo.value = result.demo?.url || '';
  hint.textContent = result.demo ? 'Предложено демо: ' + result.demo.title + ' (' + result.demo.reason + '). Можно заменить или очистить.' : 'Подходящего демо студии не нашлось. Вставьте ссылку вручную или оставьте пустым — раздел демо не покажется.';
  root.querySelector('#kp-page-status').textContent = '';
}

function kpPageBody(client, root) {
  const documentKp = kpReadForm();
  if (!documentKp.variants.length) throw Error('Выберите хотя бы одну услугу и укажите цену');
  if (!root._kpPage) throw Error('Сначала соберите КП агентом');
  return {clientId: client.id, document: documentKp, page: root._kpPage, demo: root.querySelector('#kp-demo')?.value.trim() || ''};
}

async function kpOpenPage(client, root) {
  const status = root.querySelector('#kp-page-status');
  const win = window.open('', '_blank');
  try {
    status.textContent = 'Собираю страницу…';
    const data = await kpApi('/api/kp/page/html', kpPageBody(client, root));
    const url = URL.createObjectURL(new Blob([data.html], {type: 'text/html'}));
    if (win) win.location.href = url; else window.open(url, '_blank');
    status.textContent = 'Страница открыта в новой вкладке. Это черновик: версия сохранится кнопкой «Сохранить версию».';
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  } catch (error) {
    if (win) win.close();
    status.textContent = error.message;
    toast(error.message);
  }
}

async function kpDownloadPdf(client, root) {
  const status = root.querySelector('#kp-page-status');
  const button = root.querySelector('#kp-pdf-page');
  if (button.disabled) return;
  button.disabled = true;
  status.textContent = 'Готовлю PDF… обычно 5–20 секунд';
  try {
    const response = await fetch('/api/kp/page/pdf', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi'}, body: JSON.stringify(kpPageBody(client, root))});
    if (!response.ok) { const data = await response.json().catch(() => ({})); throw Error(data.error || 'PDF не получился'); }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'КП-черновик-' + (client.company || client.name || 'клиент').replace(/[^\p{L}\d]+/gu, '-').slice(0, 40) + '.pdf';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    status.textContent = response.headers.get('X-KP-PDF-Engine') === 'text' ? 'PDF скачан в упрощённом виде: на сервере нет браузера для печати страницы.' : 'PDF скачан.';
  } catch (error) {
    status.textContent = error.message;
    toast(error.message);
  } finally {
    button.disabled = false;
  }
}

function kpAgentNoteText(result) {
  const src = result.sources || {};
  const doc = (label, item) => label + ': ' + (item ? item.name + (item.problem ? ' — ' + item.problem : item.cut ? ' (прочитано начало)' : '') : 'не загружено');
  const head = ['Записка менеджеру (клиенту не показывается)', 'Источники: выбрано позиций — ' + (src.selected || 0) + '; проект — ' + (src.project || 'не привязан') + '; ' + doc('описание от пресейла', src.presale) + '; ' + doc('ТЗ', src.tz) + '; комментарий менеджера — ' + (src.comment ? 'есть' : 'нет') + '; расшифровка встречи — ' + (src.meeting || 'нет') + '.'];
  const sums = (result.draft?.variants || []).map(variant => '«' + variant.name + '»: ' + variant.lines.map(item => item.code + (item.qty > 1 ? ' ×' + item.qty : '')).join(' + ') + ' = от ' + money(variant.total) + (variant.discount ? ', с промокодом AKTIV10: от ' + money(variant.totalPromo) : ''));
  if (sums.length) head.push('Позиции прайса: ' + sums.join('; ') + '.');
  return head.join('\n') + '\n\n' + (result.note || '');
}

function kpApplyAgent(root, result) {
  const form = result.form || {};
  const set = (name, value) => { const input = root.querySelector('[name=' + name + ']'); if (input && value) input.value = value; };
  set('task', form.task);
  set('solution', form.solution);
  set('stages', form.stages);
  set('timeline', form.timeline);
  const variants = (form.variants || []).slice(0, 3);
  if (variants.length) {
    const first = root.querySelector('[data-variant]');
    if (first) first.outerHTML = kpVariantBlock(0, variants[0]);
    const extra = root.querySelector('#kp-extra-variants');
    if (extra) extra.innerHTML = variants.slice(1).map((variant, index) => kpVariantBlock(index + 1, variant)).join('');
    const add = root.querySelector('#kp-add-variant');
    if (add) add.hidden = variants.length >= 3;
  }
  const details = root.querySelector('.kp-extra');
  if (details) details.open = true;
  kpRefreshTotals();
  const choice = root.querySelector('[name=choice]');
  if (choice && form.choice) { choice.value = form.choice; }
}

function kpSend(id) {
  const client = state.clients.find(item => item.id === id);
  if (!client || !M.canClient(state, u(), client)) throw Error('Это не ваша сделка');
  const proposal = DisplayFields.rows(client.proposals).at(-1);
  if (!proposal) throw Error('Сначала сохраните версию КП');
  if (!client.email) throw Error('У клиента нет почты');
  const off = typeof mailStatus !== 'undefined' && mailStatus.loaded && !mailStatus.configured;
  modal('Отправить КП', `<p class="mail-confirm"><strong>Кому:</strong> ${esc(client.email)}, <strong>канал:</strong> почта. Вложение: ${esc(proposal.fileName || 'PDF')}, версия v${esc(DisplayFields.version(proposal.version) ?? '—')}.</p>` + (off ? '<p class="hint">Почта не подключена — обратитесь к администратору.</p>' : '') + field('Тема', 'subject', 'Коммерческое предложение', 'text', true) + area('Текст', 'text', 'Здравствуйте!\n\nНаправляем коммерческое предложение.'), off ? '' : 'Отправить', async fd => {
    if (!window.confirm('Кому: ' + client.email + ', канал: почта?')) return false;
    const data = await kpApi('/api/kp/send', {clientId: client.id, proposalId: proposal.id, to: client.email, confirmTo: client.email, subject: fd.get('subject'), text: fd.get('text')});
    toast('КП отправлено. Сделка на этапе «' + (data.stage || 'Отправлено КП') + '».');
    return 'saved';
  });
}

async function kpSuggest(id) {
  const client = state.clients.find(item => item.id === id);
  if (!client || !M.canClient(state, u(), client)) throw Error('Это не ваша сделка');
  const data = await kpApi('/api/kp/suggest', {clientId: client.id});
  toast(data.message || 'Автозаполнение нейросетью пока не подключено');
}

async function kpTemplateForm() {
  if (u().role !== 'admin') throw Error('Шаблон КП меняет администратор');
  if (!kpTemplate) await loadKp();
  const template = kpTemplate || {};
  modal('Шаблон КП', field('Заголовок', 'title', template.title || 'Коммерческое предложение', 'text', true) + area('Вступление', 'intro', template.intro || '') + area('Условия', 'terms', template.terms || '') + field('Подвал', 'footer', template.footer || 'АктивПрофи · студия автоматизации', 'text', true) + '<p class="hint">Логотип АктивПрофи подставляется в предпросмотр сам. В PDF в шапке написано «АктивПрофи».</p>', 'Сохранить шаблон', async fd => {
    const data = await kpApi('/api/kp/template', {title: fd.get('title'), intro: fd.get('intro'), terms: fd.get('terms'), footer: fd.get('footer')}, 'PUT');
    kpTemplate = data.template || kpTemplate;
    toast('Шаблон КП сохранён');
    return 'saved';
  });
}

function kpCatalogueStats() {
  const counts = new Map();
  for (const client of (typeof state !== 'undefined' && state.clients) || []) {
    for (const proposal of DisplayFields.rows(client.proposals)) {
      const seen = new Set();
      for (const variant of proposal.variants || []) {
        for (const line of variant.lines || []) {
          const key = line.serviceId || line.name;
          if (!key || seen.has(key)) continue;
          seen.add(key);
          counts.set(key, (counts.get(key) || 0) + 1);
        }
      }
    }
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru')).slice(0, 8);
  if (!top.length) return '<p class="hint">По сохранённым КП статистики ещё нет: здесь появятся услуги, которые выбирали чаще.</p>';
  const names = Object.fromEntries((kpCatalogue || []).map(item => [item.id, item.name]));
  const list = top.map(([key, count]) => `${esc(names[key] || key)} — ${count}`).join('; ');
  return `<p class="hint">По сохранённым КП чаще всего: ${list}.</p>`;
}

function kpServiceRowHtml(item = {}, index = 0) {
  return `<div class="kp-service-row"><input type="hidden" name="id" value="${esc(item.id || '')}"><input name="name" aria-label="Услуга ${index + 1}" value="${esc(item.name || '')}" placeholder="Услуга"><input name="description" aria-label="Описание ${index + 1}" value="${esc(item.description || '')}" placeholder="Кратко, что входит"><input name="unit" aria-label="Единица ${index + 1}" value="${esc(item.unit || 'проект')}"><input name="price" aria-label="Цена «от» ${index + 1}" type="number" min="0" value="${esc(item.price || 0)}"><input name="days" aria-label="Срок в днях ${index + 1}" type="number" min="0" value="${esc(item.days || 0)}"></div>`;
}

async function kpCatalogueForm() {
  if (u().role !== 'admin') throw Error('Прайс меняет администратор');
  if (!kpCatalogue.length) await loadKp();
  const rows = (kpCatalogue.length ? kpCatalogue : [{name: '', unit: 'проект', price: 0, days: 0}]).map((item, index) => kpServiceRowHtml(item, index)).join('');
  modal('Прайс услуг', `${KP_STYLE}<p class="hint">В справочнике четыре услуги. Цена — ориентир «от». В КП менеджер ставит свою сумму на каждую выбранную услугу. Подробный состав живёт в документах проекта (описание от пресейла, ТЗ разработчика) и в комментарии менеджера для КП. Колонки: название, краткое описание, единица, цена «от», срок в днях.</p>${kpCatalogueStats()}<div id="kp-catalogue">${rows}</div><button type="button" class="btn" id="kp-add-service">Добавить услугу</button>`, 'Сохранить прайс', async () => {
    const services = [...document.querySelectorAll('#kp-catalogue .kp-service-row')].map(row => ({
      id: row.querySelector('[name=id]')?.value || '',
      name: row.querySelector('[name=name]').value,
      description: row.querySelector('[name=description]').value,
      unit: row.querySelector('[name=unit]').value,
      price: Number(row.querySelector('[name=price]').value) || 0,
      days: Number(row.querySelector('[name=days]').value) || 0,
    })).filter(item => item.name.trim());
    const data = await kpApi('/api/kp/catalogue', {services}, 'PUT');
    kpCatalogue = data.catalogue || kpCatalogue;
    toast('Прайс сохранён');
    return 'saved';
  });
  document.querySelector('#kp-add-service').onclick = () => {
    document.querySelector('#kp-catalogue').insertAdjacentHTML('beforeend', kpServiceRowHtml({unit: 'проект'}, document.querySelectorAll('#kp-catalogue .kp-service-row').length));
  };
}
