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
    <div class="detail">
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

async function showMeetingMaterials(id) {
  const request = body => presaleApi('/api/telemost/' + encodeURIComponent(id) + '/materials', {method:'POST', body});
  const data = await request({});
  const sections = data.records.map(({key, video, audio, transcript, summary}) => `
    <section class="next-action">
      <strong>Запись · ${esc(key.replace('_', ' ').replace(/(\d\d)(\d\d)(\d\d)$/, '$1:$2:$3'))}</strong>
      <div class="actions">
        ${video ? `<button class="btn" type="button" data-media="video" data-key="${esc(key)}">Видео</button>` : ''}
        ${audio ? `<button class="btn" type="button" data-media="audio" data-key="${esc(key)}">Аудио</button>` : ''}
      </div>
      ${summary ? `<details><summary>ИИ-конспект</summary><p>${psText(summary)}</p></details>` : ''}
      ${transcript ? `<details><summary>Расшифровка</summary><p>${psText(transcript)}</p></details>` : ''}
    </section>`).join('');
  const ready = data.records.some(r => r.transcript || r.summary);
  const edit = data.canEdit && (ready || data.analysis);
  modal('Материалы встречи', (sections || '<p>Ожидаем файлы с Диска. Обработка может занять до 24 часов.</p>') +
    (edit ? area('Потребности клиента', 'analysis', data.analysis) +
      (ready ? '<button type="button" class="btn" id="meeting-ai">Подготовить черновик в YandexGPT</button>' : '') :
      data.analysis ? '<h3>Потребности клиента</h3><p>' + psText(data.analysis) + '</p>' : ''),
    edit ? 'Сохранить анализ' : '', async fd => {
      await request({action:'save', analysis:fd.get('analysis'), version:data.version});
      return 'saved';
    });
  const form = $('#modal-form');
  for (const button of form.querySelectorAll('[data-media], #meeting-ai')) button.onclick = async () => {
    button.disabled = true;
    try {
      if (button.dataset.media) {
        const {href} = await request({...button.dataset});
        if (form.isConnected) window.open(href, '_blank', 'noopener,noreferrer');
      } else {
        const field = form.elements.analysis;
        const result = await request({action:'analyze'});
        if (!form.isConnected || (field.value && !confirm('Заменить текущий текст черновиком?'))) return;
        field.value = result.draft;
        field.focus();
        if (result.truncated) toast('Для анализа использованы первые 24 000 символов');
      }
    } catch (error) { if (form.isConnected) showFormError(error.message); }
    finally { button.disabled = false; }
  };
}
