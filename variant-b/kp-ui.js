let kpCatalogue = [];
let kpTemplate = null;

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
.kp-agent-note{white-space:pre-wrap;font-size:13px;line-height:1.45;color:#163244;background:#fff;border:1px solid #dce6eb;border-radius:8px;padding:10px 12px;margin:8px 0 0;max-height:320px;overflow:auto}
.kp-agent-extra td{background:#fbfdf6}
</style>`;

async function kpApi(path, body, method) {
  const response = await fetch(path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi'},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (data.state) adoptWorkspace(data);
  if (!response.ok) throw Error(data.error || 'Не удалось сохранить КП');
  return data;
}

async function loadKp() {
  const response = await fetch('/api/kp', {headers: {'X-Requested-With': 'ActivProfi'}});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) return;
  kpCatalogue = data.catalogue || [];
  kpTemplate = data.template || null;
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
  const versions = client.proposals || [];
  const rows = versions.map(item => `<p><b>v${item.version}</b> · ${esc((item.createdAt || '').slice(0, 10))} · ${esc(item.choice || '')} <a href="/api/kp/files/${esc(item.fileId)}" target="_blank" rel="noopener">PDF</a></p>`).join('');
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

function kpVariantBlock(index, preset = {}) {
  const selected = new Set(preset.serviceIds || []);
  const prices = preset.prices || {};
  const rows = (kpCatalogue.length ? kpCatalogue : []).map(item => {
    const on = selected.has(item.id);
    const value = prices[item.id] ?? item.price;
    return `<tr data-kp-service data-service-id="${esc(item.id)}" data-service-name="${esc(item.name)}"><td><label><input class="kp-on" type="checkbox"${on ? ' checked' : ''}><span>${esc(item.name)}</span></label></td><td class="kp-guide">от ${esc(money(item.price))}</td><td><input class="kp-price" type="number" min="0" step="1" value="${esc(value)}" aria-label="Цена для ${esc(item.name)}"${on ? '' : ' disabled'}></td></tr>`;
  }).join('') + (Array.isArray(preset.extraLines) ? preset.extraLines : []).map(item => `<tr data-kp-service data-service-id="${esc(item.serviceId || '')}" data-service-name="${esc(item.name || '')}" class="kp-agent-extra"><td><label><input class="kp-on" type="checkbox" checked><span>${esc(item.name || '')}</span></label></td><td class="kp-guide">из полного прайса</td><td><input class="kp-price" type="number" min="0" step="1" value="${esc(item.price || 0)}" aria-label="Цена для ${esc(item.name || '')}"></td></tr>`).join('');
  const title = index === 0 ? '' : `<p class="hint">Вариант ${index + 1}</p>`;
  return `<section class="kp-variant-box" data-variant data-variant-index="${index}">
    ${title}
    <table class="kp-pick-table"><thead><tr><th>Услуга</th><th>Ориентир</th><th>Цена менеджера, ₽</th></tr></thead><tbody>${rows || '<tr><td colspan="3">В прайсе пока нет услуг.</td></tr>'}</tbody></table>
    <p class="kp-total">от 0 ₽</p>
    <label class="member-choice"><input class="kp-vfrom" type="checkbox"${preset.fromPrice === false ? '' : ' checked'}> показывать сумму как «от»</label>
    <label class="field">Название варианта<input class="kp-vname" value="${esc(preset.name || (index === 0 ? 'Предложение' : 'Вариант ' + (index + 1)))}"></label>
    <label class="field">Срок<input class="kp-vduration" value="${esc(preset.duration || '')}" placeholder="например, от 3 недель"></label>
    <label class="field">Скидка, %<input class="kp-vdiscount" type="number" min="0" max="100" value="${esc(preset.discount || 0)}"></label>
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
  if (!kpCatalogue.length) await loadKp();
  const client = state.clients.find(item => item.id === id);
  if (!client || !M.canClient(state, u(), client)) throw Error('Это не ваша сделка');
  const extras = field('Общий срок', 'timeline', '', 'text') + field('Ссылка на интерактивное КП', 'kpLink', client.kpLink || '', 'text') + `<label class="field">Какой вариант выбран для передачи в проект<select name="choice"><option>Предложение</option></select></label>${area('Задача клиента', 'task', client.clientTask || client.description || '')}${area('Решение', 'solution', '')}${area('Этапы', 'stages', '1. Обследование\n2. Настройка\n3. Запуск')}<div class="actions"><button type="button" class="btn" id="kp-add-variant">Добавить ещё вариант</button><button type="button" class="btn" id="kp-preview-btn">Предпросмотр</button></div><div id="kp-extra-variants"></div><iframe class="kp-preview" id="kp-preview-frame" hidden title="Предпросмотр КП"></iframe>`;
  modal('Собрать КП', `${KP_STYLE}<div id="kp-editor" data-client-id="${esc(client.id)}">${kpAgentPanel()}<p class="hint">Выберите одну или несколько услуг. В поле цены уже стоит ориентир «от» — оставьте его или укажите свою сумму. Итого — сумма цен менеджера. Подробности состава — в документах проекта: описание от пресейла, ТЗ разработчика и комментарий менеджера для КП.</p>${kpVariantBlock(0)}<details class="kp-extra"><summary>Дополнительно</summary><div class="kp-extra-body">${extras}</div></details></div>`, 'Сохранить версию', async () => {
    const documentKp = kpReadForm();
    if (!documentKp.variants.length) throw Error('Выберите хотя бы одну услугу и укажите цену');
    let data;
    try { data = await kpApi('/api/kp/documents', {clientId: client.id, document: documentKp}); }
    catch (error) {
      if (!/изменит сумму сделки/.test(error.message) || !window.confirm(error.message)) throw error;
      data = await kpApi('/api/kp/documents', {clientId: client.id, document: documentKp, confirmAmount: true});
    }
    toast('Сохранена версия КП v' + ((data.state?.clients || []).find(item => item.id === client.id)?.proposals || []).at(-1)?.version);
    return 'saved';
  });
  const root = document.querySelector('#kp-editor');
  root.addEventListener('change', kpRefreshTotals);
  root.addEventListener('input', kpRefreshTotals);
  root.querySelector('#kp-add-variant')?.addEventListener('click', event => {
    event.preventDefault();
    const box = root.querySelector('#kp-extra-variants');
    const count = root.querySelectorAll('[data-variant]').length;
    if (count >= 3) { toast('Можно добавить не больше трёх вариантов'); return; }
    box.insertAdjacentHTML('beforeend', kpVariantBlock(count));
    kpRefreshTotals();
    if (count >= 2) event.currentTarget.hidden = true;
  });
  root.querySelector('#kp-agent-btn')?.addEventListener('click', event => {
    event.preventDefault();
    kpRunAgent(client, root);
  });
  root.querySelector('#kp-preview-btn')?.addEventListener('click', async () => {
    try {
      const data = await kpApi('/api/kp/preview', {clientId: client.id, document: kpReadForm()});
      const frame = root.querySelector('#kp-preview-frame');
      frame.hidden = false;
      frame.srcdoc = data.html;
    } catch (error) { toast(error.message); }
  });
  kpRefreshTotals();
}

function kpAgentPanel() {
  if (!['admin', 'sales'].includes(u()?.role)) return '';
  return `<section class="kp-agent"><div class="actions"><button type="button" class="btn primary" id="kp-agent-btn">Собрать КП агентом</button></div><p class="hint">ИИ-агент «КП-мастер» (YandexGPT) прочитает карточку проекта и сделки, описание от пресейла, ТЗ разработчика, комментарий менеджера и прайс, затем заполнит форму черновиком. Ничего не сохраняется и не отправляется: проверьте, поправьте и нажмите «Сохранить версию» сами.</p><p class="kp-agent-status" id="kp-agent-status" hidden></p><div class="kp-agent-note" id="kp-agent-note" hidden></div></section>`;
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

async function kpRunAgent(client, root) {
  const button = root.querySelector('#kp-agent-btn');
  const status = root.querySelector('#kp-agent-status');
  const note = root.querySelector('#kp-agent-note');
  if (!button || button.disabled) return;
  if (root.dataset.agentFilled && !window.confirm('Форма уже заполнена агентом. Собрать черновик заново? Ваши правки в форме заменятся.')) return;
  button.disabled = true;
  status.hidden = false;
  status.textContent = 'Агент читает материалы проекта и готовит черновик. Обычно это 20–90 секунд…';
  try {
    if (!kpCatalogue.length) await loadKp();
    const started = await kpAgentRequest('/api/kp/agent', {clientId: client.id});
    let data = started;
    const deadline = Date.now() + 5 * 60 * 1000;
    while (data.status === 'running' || !data.status) {
      if (Date.now() > deadline) throw Error('Агент думает дольше пяти минут. Попробуйте ещё раз позже.');
      await new Promise(resolve => setTimeout(resolve, 2500));
      if (!document.body.contains(root)) return;
      data = await kpAgentRequest('/api/kp/agent/' + encodeURIComponent(started.jobId));
      if (data.status === 'running') status.textContent = 'Агент готовит черновик… ' + (data.seconds || 0) + ' с';
    }
    if (data.status === 'error') throw Error(data.error || 'Агент не смог подготовить черновик');
    kpApplyAgent(root, data.result);
    root.dataset.agentFilled = '1';
    const count = (data.result.form?.variants || []).length;
    status.textContent = count ? 'Черновик готов: вариантов — ' + count + '. Он ещё не сохранён — проверьте цены и текст, затем нажмите «Сохранить версию».' : 'Агенту не хватило данных для вариантов. Смотрите записку ниже.';
    note.hidden = false;
    note.textContent = kpAgentNoteText(data.result);
  } catch (error) {
    status.hidden = false;
    status.textContent = error.message;
    toast(error.message);
  } finally {
    button.disabled = false;
  }
}

function kpAgentNoteText(result) {
  const src = result.sources || {};
  const doc = (label, item) => label + ': ' + (item ? item.name + (item.problem ? ' — ' + item.problem : item.cut ? ' (прочитано начало)' : '') : 'не загружено');
  const head = ['Записка менеджеру (клиенту не показывается)', 'Источники: проект — ' + (src.project || 'не привязан') + '; ' + doc('описание от пресейла', src.presale) + '; ' + doc('ТЗ', src.tz) + '; комментарий менеджера — ' + (src.comment ? 'есть' : 'нет') + '.'];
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
  const proposal = (client.proposals || []).at(-1);
  if (!proposal) throw Error('Сначала сохраните версию КП');
  if (!client.email) throw Error('У клиента нет почты');
  const off = typeof mailStatus !== 'undefined' && mailStatus.loaded && !mailStatus.configured;
  modal('Отправить КП', `<p class="mail-confirm"><strong>Кому:</strong> ${esc(client.email)}, <strong>канал:</strong> почта. Вложение: ${esc(proposal.fileName || 'PDF')}, версия v${proposal.version}.</p>` + (off ? '<p class="hint">Почта не подключена — обратитесь к администратору.</p>' : '') + field('Тема', 'subject', 'Коммерческое предложение', 'text', true) + area('Текст', 'text', 'Здравствуйте!\n\nНаправляем коммерческое предложение.'), off ? '' : 'Отправить', async fd => {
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
    for (const proposal of client.proposals || []) {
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
