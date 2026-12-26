function communicationPanel(type,id){if(!Communications.allowed(state,u(),type,id))return '';const rows=state.communications.filter(x=>x.entityType===type&&x.entityId===id);return `<section class="panel communication-panel"><div class="panel-head"><h2>Звонки и встречи</h2></div><div class="detail"><p class="footnote">Звонок клиенту — кнопка «Позвонить» в его карточке. Конференция появится, когда сервис будет подключён. Итог разговора пишется в карточке.</p>${rows.map(x=>{
  const link = x.kind === 'meeting' && Communications.meetingUrl(x.provider, x.link);
  const provider = link ? x.provider : x.linkUnavailable || x.link ? 'Ссылка недоступна' : x.kind === 'meeting' ? 'Встреча' : x.provider;
  return `<div class="next-action"><strong>${esc(x.title)}</strong><small>${esc(provider)} · ${esc(x.status)} · ${esc(name(x.createdBy))}</small>${link?`<a href="${esc(link.href)}" target="_blank" rel="noopener noreferrer">Открыть конференцию ↗</a>`:''}${x.note?`<p>${esc(x.note)}</p>`:''}</div>`}).join('')}</div></section>`}
function communicationForm(kind,key){const [entityType,entityId]=key.split(':');if(!Communications.allowed(state,u(),entityType,entityId))throw Error('Нет доступа');const entity=entityType==='client'?state.clients.find(c=>c.id===entityId):M.project(state,entityId);if(kind==='call'&&entityType==='client'&&!entity.phone)return modal('Исходящий звонок','<p class="hint">У клиента нет телефона. Добавьте номер в карточку или свяжитесь по профилю соцсети.</p>','',()=>{});
const body=field('Тема','title',(kind==='call'?'Звонок: ':'Обсуждение: ')+(entity.name||entity.title),'text',true)+(kind==='call'?field(entityType==='project'?'Телефон участника / заказчика':'Телефон клиента','phone',entity.phone||'','tel',true):selectField('Сервис конференции','provider',option('zoom','Zoom','zoom')+option('telemost','Яндекс Телемост',''))+field('Ссылка на уже созданную встречу (необязательно)','link','','url'))+area('Повестка / заметка','note','')+`<p class="hint">${kind==='call'?'Эта форма только сохраняет подготовку и не набирает номер. Чтобы позвонить, нажмите «Позвонить» в карточке клиента.':'Автоматическое создание комнаты появится после подключения сервиса. Сейчас сохраняется план встречи; готовую ссылку можно добавить вручную.'}</p>`;
modal(kind==='call'?'Исходящий звонок · Sipuni':'Онлайн-конференция',body,kind==='call'?'Сохранить подготовку звонка':'Сохранить встречу',fd=>{Communications.prepare(state,u(),{...Object.fromEntries(fd),kind,entityType,entityId});toast('Сохранено в карточке. Внешний сервис не запускался.')});}
function voiceForm(){const p=Communications.voicePreview(state,u(),pipeId);const campaigns=state.voiceCampaigns.filter(c=>c.pipelineId===pipeId&&(c.ownerId===u().id||['admin','rop'].includes(u().role)));modal('Обзвон холодных лидов · голосовой помощник',`<p class="hint">Голосовой помощник пока не подключён. Здесь готовится кампания; звонки не запускаются. Менеджер может выбрать только своих назначенных лидов на этапе «ХОЛОД».</p>${field('Название кампании','title','Обзвон · '+M.today(),'text',true)}${area('Сценарий разговора','script','Представиться как голосовой помощник студии, уточнить удобство разговора и интерес к услугам. При отказе завершить разговор; при интересе предложить связь с менеджером.')}<h3>Доступно для обзвона: ${p.eligible.length}</h3>${p.eligible.map(c=>`<label class="member-choice"><input type="checkbox" name="voiceClient" value="${esc(c.id)}" checked>${esc(c.name)} · ${esc(c.phone)}</label>`).join('')}<h3>Пропущено: ${p.skipped.length}</h3>${p.skipped.length?dataTable(['Лид','Причина'],p.skipped.map(c=>[c.name,c.reason])):''}<h3>Подготовленные кампании</h3>${campaigns.map(c=>`<p><strong>${esc(c.title)}</strong> · ${c.clientIds.length} контактов · ${c.status==='draft'?'Черновик, не запущен':'Отменено'} ${c.status==='draft'?`<button type="button" class="link" data-action="voice-cancel" data-id="${esc(c.id)}">Отменить черновик</button>`:''}</p>`).join('')||'<p>Пока нет</p>'}`,p.eligible.length?'Сохранить кампанию':'',fd=>{Communications.prepareCampaign(state,u(),{pipelineId:pipeId,title:fd.get('title'),script:fd.get('script'),clientIds:fd.getAll('voiceClient')});toast('Кампания сохранена как черновик. Обзвон не запущен.')})}

// Client deals share the communication history with presale.
let telemostConfigured = false;

function dealMeetings(id) {
  return state.communications.filter(item => item.entityType === 'client' && item.entityId === id &&
    item.kind === 'meeting' && item.provider === 'telemost' && Communications.meetingUrl('telemost', item.link));
}

const creatingMeetings = new Set();

function telemostPanel(client) {
  if (!Communications.allowed(state, u(), 'client', client.id)) return '';
  const meetings = dealMeetings(client.id).reverse();
  const edit = M.has(state, u(), 'clients.edit');
  if (!edit && !meetings.length) return '';
  const create = telemostConfigured ? action(meetings.length ? 'Новая встреча' : 'Создать встречу', 'telemost-create', client.id, true) : '';
  const row = item => {
    const href = Communications.meetingUrl('telemost', item.link).href;
    const created = item.createdAt?.length > 10 ? psWhen(item.createdAt) : fmt(item.createdAt);
    return `<div class="next-action"><strong>${esc(item.title)}</strong><small>${esc(created)}${item.telemostDecision ? ' · ' + (item.telemostDecision.mode === 'yes' ? 'С записью' : 'Без записи') + ' · ' + esc(name(item.telemostDecision.actor)) + ' · выбор ' + esc(psWhen(item.telemostDecision.confirmed)) : ''}</small>
      <div class="actions"><a class="btn" href="${esc(href)}" target="_blank" rel="noopener noreferrer">Подключиться ↗</a>
      ${action('Скопировать ссылку', 'telemost-copy', item.id)}
      ${item.telemostDecision?.mode === 'yes' ? action('Материалы', 'telemost-materials', item.id) : ''}</div></div>`;
  };
  return `<section class="kp-card telemost-card"><h3>Яндекс Телемост</h3>
    ${edit ? '<div class="actions">' + (creatingMeetings.has(client.id)
      ? '<button class="btn primary" disabled aria-busy="true">Создаём встречу…</button>'
      : create + action('Добавить ссылку вручную', 'telemost-manual', client.id)) + '</div>' : ''}
    ${meetings.length ? row(meetings[0]) : ''}
    ${meetings.length > 1 ? '<details><summary>Предыдущие встречи (' + (meetings.length - 1) + ')</summary>' + meetings.slice(1).map(row).join('') + '</details>' : ''}
  </section>`;
}

function chooseMeetingMode() {
  const dialog = $('#modal');
  modal('Клиент согласен на запись встречи?', `
    <p class="hint">Запись включает видео, аудио, расшифровку и ИИ-конспект.</p>
    <div class="meeting-mode">
      <button type="button" class="btn primary" data-mode="yes">Да, создать с записью</button>
      <button type="button" class="btn" data-mode="no">Нет, создать без записи</button>
    </div>`, '');
  dialog.querySelector('[data-action="close-modal"]').focus();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(null), {once:true});
    for (const button of dialog.querySelectorAll('[data-mode]')) button.onclick = () => {
      resolve(button.dataset.mode);
      dialog.close();
    };
  });
}

async function telemostAction(kind, id) {
  if (kind === 'telemost-materials') return showMeetingMaterials(id);
  if (kind === 'telemost-copy') {
    const item = dealMeetings(selected).find(row => row.id === id);
    if (!item) throw Error('Встреча недоступна');
    try {
      await navigator.clipboard.writeText(item.link);
      toast('Ссылка скопирована');
    } catch {
      modal('Скопируйте ссылку', '<input readonly class="field" value="' + esc(item.link) + '">', '');
      $('#modal input').select();
    }
    return;
  }
  const manual = kind === 'telemost-manual';
  const previousId = dealMeetings(id).at(-1)?.id || '';
  if (creatingMeetings.has(id)) return;
  let recordingConsent;
  async function save(fd) {
    const owner = userId;
    const data = await presaleApi('/api/clients/' + encodeURIComponent(id) + '/telemost', {
      method: 'POST', body: manual ? {previousId, link: fd.get('link')} : {previousId, recordingConsent},
    });
    if (userId !== owner || data.user?.id !== owner || !data.state) throw Error('Обновите карточку встречи');
    const dirty = recordChanges();
    if (dirty?.changes.length || dirty?.other || state.revision > data.revision) {
      toast('Встреча сохранена. Обновите карточку после сохранения правок.');
    } else {
      adoptWorkspace(data);
      toast('Ссылка на встречу сохранена');
    }
    return 'saved';
  }
  if (manual) {
    return modal('Добавить ссылку Телемоста', field('Ссылка на встречу', 'link', '', 'url', true), 'Сохранить', save);
  }
  if (kind !== 'telemost-create' || !telemostConfigured) return;
  recordingConsent = await chooseMeetingMode();
  if (!recordingConsent || selected !== id || creatingMeetings.has(id)) return;
  creatingMeetings.add(id);
  try {
    render();
    await save();
  } finally {
    creatingMeetings.delete(id);
    if (userId && selected === id) render();
  }
}

function meetingMarkdown(value) {
  const blocks = [];
  let list = false;
  for (const raw of value.split('\n')) {
    const line = raw.trim();
    const bullet = /^[-*+]\s+/.test(line);
    if (list && !bullet) blocks.push('</ul>');
    if (!list && bullet) blocks.push('<ul>');
    list = bullet;
    if (!line) continue;
    const heading = /^(?:#{1,6}\s+|\d+[.)]\s+)/.test(line);
    const tag = bullet ? 'li' : heading ? 'h4' : 'p';
    const text = esc(line.replace(/^(?:#{1,6}|[-*+])\s+/, ''))
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    blocks.push(`<${tag}>${text}</${tag}>`);
  }
  if (list) blocks.push('</ul>');
  return blocks.join('');
}

function meetingTranscript(record) {
  return record.transcript.split('\n').map(line => {
    const match = /^\[((\d+):(\d\d):(\d\d)\.(\d{3}))(?:–([\d:.]+))?\]\s*(.*)$/.exec(line);
    if (!match) return '<p>' + esc(line) + '</p>';
    const [, start, hours, minutes, seconds, ms, end, speech] = match;
    const offset = hours * 3600 + minutes * 60 + Number(seconds) + ms / 1000;
    const time = start + (end ? '–' + end : '');
    const stamp = record.video || record.audio
      ? `<button type="button" class="mt-time" data-seek="${offset}" title="Перейти к реплике">${time}</button>`
      : `<span>${time}</span>`;
    const split = speech.indexOf(': ');
    const name = split > 0 ? '<strong>' + esc(speech.slice(0, split)) + '</strong>' : '';
    return `<div class="mt-turn">${stamp}${name}<p>${esc(name ? speech.slice(split + 2) : speech)}</p></div>`;
  }).join('');
}

function meetingRecord(record, index) {
  const {key, video, audio, transcript, summary} = record;
  const date = new Date(key.slice(0,10) + 'T00:00:00').toLocaleDateString('ru-RU',
    {day:'numeric', month:'long', year:'numeric'});
  const section = (kind, title, body) => `<details>
    <summary>${title}</summary>
    <button class="mt-copy" type="button" data-copy="${kind}">Скопировать ${kind === 'summary' ? 'конспект' : 'расшифровку'}</button>
    <div class="mt-text">${body}</div></details>`;
  return `<section class="mt-record" data-record="${index}">
    <div class="mt-date">${esc(date)} · ${esc(key.slice(11).replace(/(..)(..)(..)/,'$1:$2:$3'))} МСК</div>
    ${video || audio ? `<div class="mt-choices">
      ${video ? '<button class="btn" type="button" data-play="video" aria-pressed="false">▶ Смотреть видео</button>' : ''}
      ${audio ? '<button class="btn" type="button" data-play="audio" aria-pressed="false">♫ Слушать аудио</button>' : ''}
    </div><div class="mt-player"></div>` : ''}
    ${summary ? section('summary','ИИ-конспект',meetingMarkdown(summary)) : ''}
    ${transcript ? section('transcript','Расшифровка разговора',meetingTranscript(record)) : ''}
  </section>`;
}

function bindMeetingPlayer(section, record, id) {
  const slot = section.querySelector('.mt-player');
  const choices = section.querySelectorAll('[data-play]');
  let player;
  let update;
  const failed = () => update('Не удалось открыть запись. Проверьте доступ и повторите попытку.');
  function play(kind, offset) {
    if (player?.localName !== kind || player.error) {
      if (player) {
        player.pause();
        player.removeAttribute('src');
        player.load();
      }
      const url = '/api/telemost/' + encodeURIComponent(id) + '/media/' + encodeURIComponent(record.key) + '/' + kind;
      slot.innerHTML = `<div class="mt-tools">
        <a download href="${esc(url)}?download=1">↓ Скачать ${kind === 'video' ? 'видео' : 'аудио'}</a>
        <label>Скорость <select>${[0.5,0.75,1,1.25,1.5,1.75,2].map(rate =>
          `<option value="${rate}" ${rate === 1 ? 'selected' : ''}>${rate}×</option>`).join('')}</select></label>
        </div><div role="status"></div>`;
      player = document.createElement(kind);
      player.controls = true;
      player.playsInline = true;
      const current = player;
      const status = slot.querySelector('[role=status]');
      const loading = kind === 'video' ? 'Загрузка видео…' : 'Загрузка аудио…';
      update = (message = '', busy = false) => {
        if (current !== player || !slot.isConnected) return;
        status.classList.toggle('mt-loading', busy);
        status.textContent = message;
        for (const button of choices) button.disabled = busy && button.dataset.play === kind;
      };
      player.onerror = () => { if (current === player) failed(); };
      player.onwaiting = () => {
        if (current === player && !current.paused && !current.error) update(current.readyState ? 'Буферизация…' : loading, true);
      };
      player.onplaying = player.onpause = player.onended = () => {
        if (current === player && !current.error) update();
      };
      update(loading, true);
      slot.prepend(player);
      player.src = url;
      slot.querySelector('select').onchange = e => { player.playbackRate = Number(e.target.value); };
      for (const button of choices) button.setAttribute('aria-pressed', String(button.dataset.play === kind));
    }
    for (const other of $('#modal-form').querySelectorAll('audio,video')) if (other !== player) other.pause();
    if (offset !== undefined) {
      player.currentTime = offset;
      player.scrollIntoView({block:'nearest'});
    }
    const active = player;
    active.play().catch(error => {
      if (active !== player || !slot.isConnected || !active.hasAttribute('src') || error.name === 'AbortError') return;
      if (error.name === 'NotAllowedError') {
        update();
        toast('Нажмите воспроизведение в плеере');
      } else failed();
    });
  }
  for (const button of choices) button.onclick = () => play(button.dataset.play);
  for (const button of section.querySelectorAll('[data-seek]'))
    button.onclick = () => play(player?.localName || (record.video ? 'video' : 'audio'), Number(button.dataset.seek));
  for (const button of section.querySelectorAll('[data-copy]')) button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(record[button.dataset.copy]);
      toast('Скопировано');
    } catch { toast('Браузер запретил копирование'); }
  };
}

function isMeetingSource(line) {
  const value = line.trim();
  return /^\[.*\]$/.test(value) &&
    /(?:^\[|; | · )(?:Участник \d+|Говорящий неизвестен|Строка \d+|Конспект)(?= · |; |\])/.test(value);
}

function meetingReport(text) {
  return text.split(/\r?\n/).map(line => {
    const value = line.trim();
    if (!value) return '';
    if (/^(Резюме переговоров$|Ограничения исходных данных$|\d+\.\s)/.test(value))
      return '<h4>' + esc(value) + '</h4>';
    if (isMeetingSource(line)) {
      const sources = value.slice(1,-1).split('; ');
      return `<details class="mt-sources"><summary>${sources.length === 1 ? 'Источник' : 'Источники · ' + sources.length}</summary>
        ${sources.map(source => '<small>' + esc(source) + '</small>').join('')}</details>`;
    }
    return '<p>' + esc(line) + '</p>';
  }).join('');
}

const pendingMeetingAnalyses = new Map();

async function showMeetingMaterials(id) {
  const dialog = $('#modal');
  if (dialog.open) return;
  const request = (body, signal) => presaleApi('/api/telemost/' + encodeURIComponent(id) + '/materials', {method:'POST', body, signal});
  modal('Материалы встречи', '<div class="mt-content"><div class="mt-loading" role="status">Загружаем материалы…</div></div>', '', () => false);
  const pending = $('#modal-form');
  const isCurrent = () => dialog.open && pending === $('#modal-form');
  const load = async () => {
    const container = pending.querySelector('.mt-content');
    const trigger = document.querySelector('[data-action="telemost-materials"][data-id="' + CSS.escape(id) + '"]');
    if (trigger) trigger.disabled = true;
    const controller = new AbortController();
    const cancel = () => { if (!isCurrent()) controller.abort(); };
    dialog.addEventListener('close', cancel);
    try {
      const data = await request({}, controller.signal);
      if (isCurrent()) return renderMeetingMaterials(id, data, request);
    } catch (error) {
      if (!isCurrent()) return;
      const message = container.querySelector('[role=status]');
      message.classList.remove('mt-loading');
      message.textContent = error.message || 'Не удалось загрузить материалы';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn';
      retry.textContent = 'Повторить';
      retry.onclick = () => {
        retry.remove();
        message.classList.add('mt-loading');
        message.textContent = 'Загружаем материалы…';
        load();
      };
      container.append(retry);
    } finally {
      dialog.removeEventListener('close', cancel);
      if (trigger) trigger.disabled = false;
    }
  };
  return load();
}

async function renderMeetingMaterials(id, data, request) {
  const team=String(id).startsWith('team-');
  const label=team?'Протокол совещания':'Потребности клиента';
  const sections = data.records.map((record,index) => {
    const content = meetingRecord(record,index);
    if (team || !data.canEdit || !record.speakers?.length) return content;
    return content + `<details class="mt-record" data-roles="${index}">
      <summary>Уточнить роли для анализа${data.records.length > 1 ? ' · Запись ' + (index + 1) : ''}</summary>
      ${record.speakers.map(name => `<label class="field">${esc(name)}
        <select><option value="">По контексту</option><option>Клиент</option><option>Менеджер</option></select>
      </label>`).join('')}</details>`;
  }).join('');
  const ready = data.records.some(r => r.transcript || (!team && r.summary));
  const initial = data.analysis || data.draft || '';
  const edit = data.canEdit && (ready || initial);
  const analysis = edit || initial ? `<section class="mt-analysis">
    ${team && edit && ready ? `<label class="field">Сеанс для протокола<select name="teamSession">${data.records.map((r,i)=>r.transcript?`<option value="${esc(r.key)}">Запись ${i+1}</option>`:'').join('')}</select></label>`:''}
    <div class="mt-report-head"><strong>${label}</strong>
      ${edit ? '<button type="button" class="mt-link" id="meeting-edit">Редактировать</button>' : ''}
    </div>
    <div class="mt-report" tabindex="0">${meetingReport(initial)}</div>
    ${edit ? `<textarea name="analysis" aria-label="${label}" maxlength="24000" hidden
      placeholder="${label}"></textarea>
      <div class="mt-report-meta"><span role="status"></span>
        <button type="button" class="mt-link" id="meeting-restore" hidden></button>
      </div>` : ''}
    <div class="mt-report-actions"><button type="button" class="btn" id="meeting-copy">${team?'Копировать протокол':'Копировать анализ'}</button></div>
    ${edit && ready ? '<button type="button" class="btn" id="meeting-ai" aria-live="polite"></button>' : ''}
  </section>` : '';
  modal('Материалы встречи', '<div class="mt-content">' +
    (sections || '<p class="mt-loading mt-waiting" role="status">После завершения встречи Яндекс обрабатывает запись, расшифровку и ИИ-конспект. По мере готовности материалы автоматически появятся в CRM. Это окно можно закрыть.</p>') + analysis + '</div>',
    edit ? (team?'Сохранить протокол':'Сохранить анализ') : '', async fd => {
      const analysis = fd.get('analysis');
      if (!analysis.trim() && !confirm(team?'Удалить протокол совещания и черновик?':'Удалить анализ потребностей клиента и ИИ-черновик? Это действие нельзя отменить.')) return false;
      const version = data.version;
      await request({action:'save', analysis, version});
      if (!form.isConnected || !dialog.open || data.version !== version) return false;
      data.version = version + 1;
      data.analysis = analysis.trim() ? analysis : '';
      if (!data.analysis) data.draft = '';
      if (field.value === analysis) showVersion(data.analysis);
      else updateReport();
      refreshDiagram();
      return false;
    });
  const form = $('#modal-form');
  const dialog = $('#modal');
  form.querySelector('button')?.focus({preventScroll:true});
  const field = form.elements.analysis;
  const refreshDiagram = team ? ()=>{} : mountDiagram(form, dialog, id, data, field, presaleApi);
  const button = form.querySelector('#meeting-ai');
  const preview = form.querySelector('.mt-report');
  const toggle = form.querySelector('#meeting-edit');
  const status = form.querySelector('.mt-report-meta span');
  const copy = form.querySelector('#meeting-copy');
  const submit = form.querySelector('[type=submit]');
  const restore = form.querySelector('#meeting-restore');
  if (copy) copy.onclick = async () => {
    try {
      const text = field ? field.value : initial;
      const report = text.split(/\r?\n/).filter(line => !isMeetingSource(line)).join('\n');
      await navigator.clipboard.writeText(report);
      toast(team?'Протокол скопирован':'Анализ скопирован');
    } catch { toast('Браузер запретил копирование'); }
  };
  function updateReport() {
    const value = field.value;
    const filled = Boolean(value.trim());
    const saved = value === data.analysis && filled;
    const draft = value === data.draft && filled;
    status.textContent = saved ? (team?'Протокол сохранён':'Анализ сохранён') : draft ? 'Черновик автоматически сохранён'
      : value || initial ? 'Есть несохранённые изменения' : '';
    status.classList.toggle('mt-saved', saved || draft);
    copy.hidden = !filled;
    submit.hidden = !filled && !data.analysis && !data.draft;
    toggle.hidden = !filled;
    toggle.textContent = field.hidden ? 'Редактировать' : 'Просмотр';
    if (button && !button.disabled) {
      const repeat = Boolean(filled || data.analysis || data.draft);
      button.textContent = team ? 'Сформировать протокол совещания' : repeat ? 'Проанализировать повторно' : 'Выявить потребности клиента';
      button.classList.toggle('primary', !repeat);
    }
  }
  function setEditing(editing) {
    field.hidden = !editing;
    preview.hidden = editing;
    if (!editing) {
      preview.innerHTML = meetingReport(field.value);
      preview.scrollTop = 0;
    }
    updateReport();
  }
  function showVersion(text) {
    field.value = text;
    setEditing(!text.trim());
    restore.hidden = !data.analysis?.trim() || !data.draft?.trim() || data.analysis.trim() === data.draft.trim();
    restore.textContent = text === data.analysis ? 'Открыть ИИ-черновик' : 'Открыть ручную редакцию';
    restore.onclick = () => {
      if (field.value !== text && !confirm('Заменить несохранённые правки?')) return;
      showVersion(text === data.analysis ? data.draft : data.analysis);
    };
  }
  if (edit) {
    form.querySelector('.mt-report-actions').prepend(submit);
    field.oninput = updateReport;
    toggle.onclick = () => {
      setEditing(field.hidden);
      (field.hidden ? preview : field).focus();
    };
    showVersion(initial);
  }
  dialog.scrollTop = 0;
  dialog.addEventListener('close', () => {
    for (const media of form.querySelectorAll('audio,video')) {
      media.pause();
      media.removeAttribute('src');
      media.load();
    }
  }, {once:true});
  for (const section of form.querySelectorAll('[data-record]'))
    bindMeetingPlayer(section, data.records[section.dataset.record], id);
  if (!button) return;
  async function displayAnalysis(pending) {
    button.disabled = submit.disabled = restore.disabled = toggle.disabled = field.readOnly = true;
    button.setAttribute('aria-busy','true');
    button.textContent = team?'Формируем протокол…':'Анализируем встречу…';
    try {
      const result = await pending;
      if (!form.isConnected || !dialog.open || result.version <= data.version) return;
      data.version = result.version;
      data.draft = result.draft;
      showVersion(result.draft);
      preview.focus();
    } catch (error) { if (form.isConnected && dialog.open) showFormError(error.message); }
    finally {
      if (pendingMeetingAnalyses.get(id) === pending) pendingMeetingAnalyses.delete(id);
      button.disabled = submit.disabled = restore.disabled = toggle.disabled = field.readOnly = false;
      button.removeAttribute('aria-busy');
      updateReport();
    }
  }
  button.onclick = () => {
    if (field.value && !confirm('Сформировать новый ИИ-черновик и заменить текст в редакторе?')) return;
    const roles = {};
    for (const section of form.querySelectorAll('[data-roles]')) {
      const record = data.records[section.dataset.roles];
      roles[record.key] = Array.from(section.querySelectorAll('select'), select => select.value);
    }
    const pending = request({action:'analyze', roles, version:data.version,key:form.querySelector('[name=teamSession]')?.value});
    pendingMeetingAnalyses.set(id, pending);
    return displayAnalysis(pending);
  };
  if (pendingMeetingAnalyses.has(id)) await displayAnalysis(pendingMeetingAnalyses.get(id));
}
