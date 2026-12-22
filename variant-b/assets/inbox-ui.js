let inboxId='',inboxSearch='',inboxUnread=false,inboxSendChannel='';
const CH_ICONS={
 tg:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#229ED9"/><path fill="#fff" d="M5.4 11.6 17 7.1c.5-.2 1 .1.8.9l-2 9.3c-.1.6-.5.8-1.1.5l-3-2.2-1.5 1.4c-.2.2-.3.3-.6.3l.2-3.1 5.6-5.1c.2-.2 0-.3-.4-.1l-6.9 4.4-3-.9c-.6-.2-.6-.6.1-.9Z"/></svg>',
 max:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="7" fill="#6B4EFF"/><path fill="#fff" d="M12 5.2a6.8 6.8 0 0 0-5.9 10.2l-.8 3 3.1-.8A6.8 6.8 0 1 0 12 5.2Zm0 2.6a4.2 4.2 0 1 1 0 8.4 4.2 4.2 0 0 1 0-8.4Z"/></svg>',
 mail:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6" fill="#EA8A2E"/><path fill="none" stroke="#fff" stroke-width="1.8" d="M6 8h12v8H6z M6 8l6 5 6-5"/></svg>',
 crm:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6" fill="#64748B"/><path fill="#fff" d="M6 7h12v8h-7l-3 3v-3H6z"/></svg>'
};
const CH_LABELS={tg:'Telegram',max:'MAX',mail:'Почта',crm:'CRM'};
function chKind(channelId,m){const k=String(m?.channel||channelId||'');if(k==='max'||k==='radist_max')return 'max';if(k==='email'||k==='почта')return 'mail';if(/telegram/.test(k)||k==='telegram_bot')return 'tg';if(channelId==='radist_max')return 'max';if(/telegram/.test(String(channelId||'')))return 'tg';return 'crm'}
function chIcon(kind,title){const k=CH_ICONS[kind]?kind:'crm';return '<span class="ch-icon ch-'+k+'" title="'+esc(title||CH_LABELS[k])+'">'+CH_ICONS[k]+'</span>'}
let inboxChannelFilter='';

function ensureRadistChannel(channelId){
 if(!state||!Array.isArray(state.messengerChannels))return;
 const defs={radist_telegram:{id:'radist_telegram',provider:'radist',name:'Telegram (корп.)',mode:'radist',status:'connected'},radist_max:{id:'radist_max',provider:'radist',name:'MAX (корп.)',mode:'radist',status:'connected'}};
 if(defs[channelId]&&!state.messengerChannels.some(x=>x.id===channelId))state.messengerChannels.push(defs[channelId]);
}
function inboxChannelBadge(channelId,m){
 const key=m?.channel||channelId||'';
 if(key==='radist_telegram'||key==='telegram'&&channelId==='radist_telegram')return 'Telegram (корп.)';
 if(key==='radist_max'||key==='max')return 'MAX (корп.)';
 if(key==='email')return 'Почта';
 const ch=state?.messengerChannels?.find(x=>x.id===channelId);
 return ch?.name||'Мессенджер';
}
function inboxSendOptions(client,c){
 const opts=[];
 const radistTg=typeof radistStatus!=='undefined'&&radistStatus.configured&&radistStatus.channels?.telegram;
 const radistMax=typeof radistStatus!=='undefined'&&radistStatus.configured&&radistStatus.channels?.max;
 if(radistTg&&!c?.demo)opts.push({id:'radist_telegram',label:'Telegram (корп.)',to:client?.name||client?.phone||'Клиент',button:'Отправить в Telegram (корп.)'});
 if(radistMax&&!c?.demo)opts.push({id:'radist_max',label:'MAX (корп.)',to:client?.name||client?.phone||'Клиент',button:'Отправить в MAX (корп.)'});
 const hint=inboxSendHint(client,c);
 if(!hint.off&&!hint.missing){
  const id=hint.channel==='почта'?'email':'telegram_bot';
  opts.push({id,label:hint.channel==='почта'?'Почта':'Telegram (бот/группа)',to:hint.to,button:hint.button,hint});
 }
 return opts;
}
function inboxActiveOption(client,c){
 const opts=inboxSendOptions(client,c);
 if(!opts.length)return null;
 if(inboxSendChannel&&opts.some(o=>o.id===inboxSendChannel))return opts.find(o=>o.id===inboxSendChannel);
 if(c?.channelId&&opts.some(o=>o.id===c.channelId))return opts.find(o=>o.id===c.channelId);
 return opts[0];
}
function inboxCount(){return CRMInbox.visible(state,u()).reduce((sum,c)=>sum+CRMInbox.unread(state,u(),c),0)}
function inboxClientName(c){return state.clients.find(x=>x.id===c.clientId)?.name||'Новый контакт · не привязан'}
function inboxClientMatches(client,query){const q=String(query||'').trim().toLowerCase();if(!q)return true;if(!client)return false;const hay=[client.name,client.company,client.phone,client.email,client.socials].filter(Boolean).join(' ').toLowerCase();if(hay.includes(q))return true;const digits=q.replace(/\D/g,'');if(digits.length>=4){const phoneDigits=String(client.phone||'').replace(/\D/g,'');if(phoneDigits.includes(digits))return true}return false}
function inboxClientSummary(c){return [c.company,c.phone,c.email,(String(c.socials||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean)[0]||'')].filter(Boolean).join(' · ')}
function inboxCards(type,id){const cs=type==='client'?state.clients.filter(c=>c.id===id):state.clients.filter(c=>c.project===id),available=cs.filter(c=>CRMInbox.canClient(state,u(),c));if(!available.length)return '';const count=CRMInbox.visible(state,u()).filter(c=>available.some(x=>x.id===c.clientId)).reduce((n,c)=>n+CRMInbox.unread(state,u(),c),0);const mail=type==='client'&&available[0]?action('Написать письмо','mail-client',available[0].id):'';return `<div class="inbox-card-entry">${action('Чат с клиентом'+(count?' · '+count+' новых':''),'inbox-context',type+':'+id)}${mail}<small>Это диалог с клиентом, не группа проекта. Его видите вы и коллеги с доступом к клиенту.</small></div>`}
function inboxView(){const all=CRMInbox.visible(state,u()),list=all.filter(c=>(!inboxChannelFilter||chKind(c.channelId)===inboxChannelFilter)&&(!inboxUnread||CRMInbox.unread(state,u(),c)>0)&&inboxClientMatches(state.clients.find(x=>x.id===c.clientId)||{name:inboxClientName(c)},inboxSearch));const c=all.find(c=>c.id===inboxId),client=c&&state.clients.find(x=>x.id===c.clientId),project=client?.project&&M.project(state,client.project);return heading('Чаты с клиентами','Диалог с клиентом. Письмо уходит на его почту. Сообщение в Telegram уходит в группу проекта, если она подключена.',(u().role==='admin'?action('Каналы связи','inbox-settings')+action('Проверить почту','mail-test'):'')+action('Открыть чат клиента','inbox-new')+action('Проверить на демо','inbox-demo'))+(typeof mailBanner==='function'?mailBanner():'<div class="inbox-banner"><strong>Почта не подключена — обратитесь к администратору.</strong></div>')+`<div class="inbox-layout"><section class="panel inbox-list"><label class="field">Поиск клиента<input id="inbox-search" value="${esc(inboxSearch)}" placeholder="Имя, компания, телефон, почта или Telegram"></label><label class="member-choice"><input id="inbox-unread" type="checkbox" ${inboxUnread?'checked':''}> Только непрочитанные</label><div class="ch-filter" role="group" aria-label="Канал">${[['','Все'],['tg','Telegram'],['max','MAX'],['mail','Почта'],['crm','CRM']].map(([k,l])=>`<button type="button" class="ch-pill ${inboxChannelFilter===k?'active':''}" data-ch-filter="${k}">${k?chIcon(k):''}${l}</button>`).join('')}</div>${list.map(t=>{const msgs=CRMInbox.messages(state,u(),t.id),last=msgs.at(-1),count=CRMInbox.unread(state,u(),t);return `<button class="inbox-thread ${t.id===inboxId?'active':''}" data-action="inbox-open" data-id="${esc(t.id)}"><strong>${esc(inboxClientName(t))}${count?`<b class="inbox-count">${count}</b>`:''}</strong><small>${t.demo?'ДЕМО · ':''}${chIcon(chKind(t.channelId))}${esc(state.messengerChannels.find(x=>x.id===t.channelId)?.name||'Мессенджер')}</small><p>${esc(last?.text?.slice(0,95)||'Переписка ещё не начата')}</p></button>`}).join('')||empty('Нет переписок по выбранному фильтру')}</section><section class="panel inbox-chat">${c?`<div class="inbox-chat-head"><div><h2>${esc(inboxClientName(c))}</h2><p>${c.demo?'Демонстрационный чат · ':''}${chIcon(chKind(c.channelId))}${esc(state.messengerChannels.find(x=>x.id===c.channelId)?.name)} · ${esc(project?.title||'Без проекта')}</p></div><div class="actions">${client&&M.canClient(state,u(),client)?action('Карточка клиента','client',client.id):''}${project&&M.canProject(state,u(),project.id)?action('Проект','project',project.id):''}${!client&&M.has(state,u(),'inbox.unassigned')?action('Привязать к клиенту','inbox-bind',c.id):''}${c.demo?action('Демо-входящее','inbox-incoming',c.id):''}</div></div><div class="inbox-history">${CRMInbox.messages(state,u(),c.id).map(m=>`<article class="inbox-message ${m.direction==='outbound'?'outbound':''}"><small>${m.direction==='inbound'?esc(m.authorName||'Клиент'):esc(name(m.authorId))} · <span class="badge ch-badge">${chIcon(chKind(c.channelId,m))}${esc(inboxChannelBadge(c.channelId,m))}</span> · ${new Date(m.at).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}</small>${m.text?`<p>${esc(m.text)}</p>`:''}${typeof ChatFiles!=='undefined'?ChatFiles.renderAttachment(m.attachment):''}<small class="inbox-status">${m.status==='sent'?'Отправлено':m.status==='error'?'Ошибка: '+esc(m.error||'не ушло'):m.status==='draft'?'Черновик · не отправлено':m.status==='demo'?'Демонстрация · не из Telegram':m.direction==='inbound'?'Входящее':'Сообщение из канала'}</small></article>`).join('')||empty('Здесь появится история сообщений клиента. Ссылка на профиль сама по себе не подключает переписку.')}</div>${M.has(state,u(),'inbox.reply')?`<form id="inbox-compose">${(()=>{const opts=inboxSendOptions(client,c),active=inboxActiveOption(client,c);const selector=opts.length>1?'<label class="field">Канал отправки<select id="inbox-channel" name="channel">'+opts.map(o=>option(o.id,o.label,active?.id)).join('')+'</select></label>':'';if(active)return selector+'<p class="mail-confirm"><strong>Кому:</strong> '+esc(active.to)+', <strong>канал:</strong> '+chIcon(chKind(active.id))+esc(active.label)+'</p>';const hint=inboxSendHint(client,c);if(hint.missing)return '<p class="mail-confirm">У клиента нет почты и нет чата Telegram, который видит бот.</p>';if(hint.off)return '<p class="mail-confirm">Почта не подключена — обратитесь к администратору. Черновик сохранится.</p>';return '<p class="mail-confirm"><strong>Кому:</strong> '+esc(hint.to)+', <strong>канал:</strong> '+esc(hint.channel)+'</p>'})()}<label class="field">Ответ клиенту<textarea name="text" maxlength="4096" placeholder="Напишите ответ или прикрепите файл…"></textarea></label><div class="inbox-send">${typeof ChatFiles!=='undefined'?ChatFiles.pickerHtml('inbox'):''}<button class="btn primary">${esc(inboxActiveOption(client,c)?.button||inboxSendHint(client,c).button)}</button></div></form>`:'<p class="hint">Ответы отключены в ваших правах. Обратитесь к администратору.</p>'}`:empty('Выберите переписку слева или откройте чат из карточки клиента / проекта')}</section></div>`}
let inboxChooseClients=[],inboxChooseDemo=false;
function inboxChooseItems(list,query=''){const matched=list.filter(c=>inboxClientMatches(c,query));if(!matched.length)return '<p class="empty">Никого не нашли. Проверьте имя, компанию, телефон, почту или Telegram.</p>';return matched.slice(0,100).map(c=>{const meta=inboxClientSummary(c);return `<button type="button" class="inbox-choose-item" data-inbox-pick="${esc(c.id)}"><strong>${esc(c.name)}</strong>${meta?`<small>${esc(meta)}</small>`:''}</button>`}).join('')+(matched.length>100?`<p class="hint">Показаны первые 100 из ${matched.length}. Уточните поиск.</p>`:'')}
function inboxChoose(clients,demo=false){const active=(clients||[]).filter(c=>!c.archived);const list=active.length?active:(clients||[]);if(!list.length)return toast('Нет доступных клиентов для переписки');inboxChooseClients=list;inboxChooseDemo=!!demo;modal(demo?'Демонстрация переписки':'Открыть чат клиента',`<label class="field">Поиск клиента<input id="inbox-choose-search" type="search" autocomplete="off" placeholder="Имя, компания, телефон, почта или Telegram"></label><div class="inbox-choose-list" id="inbox-choose-list">${inboxChooseItems(list,'')}</div><p class="hint">${demo?'Будет создан явно помеченный тестовый чат.':'Нажмите на клиента, чтобы сразу открыть переписку.'}</p>`,'',()=>{});setTimeout(()=>{const el=$('#inbox-choose-search');if(el)el.focus()},0)}
function inboxSettings(){if(u().role!=='admin')throw Error('Каналы настраивает админ');const channel=state.messengerChannels.find(c=>c.id==='telegram');modal('Telegram · подготовка подключения',field('Название канала','name',channel.name,'text',true)+selectField('Как клиенты пишут вам сейчас','mode',option('business','В рабочий Telegram-аккаунт',channel.mode)+option('bot','В Telegram-бот компании',channel.mode))+'<p><strong>Статус: не подключён.</strong> Для переписки рабочего аккаунта предусмотрен подключённый бизнес-бот Telegram. Для отдельного бота — чаты, в которых клиент написал боту.</p><p>На серверном этапе: подключение выбранного аккаунта/бота, приём входящих, уведомления менеджерам и отправка ответов. Токены в этой форме не запрашиваются.</p><p>Другие мессенджеры подключаются отдельными адаптерами к тому же разделу переписок.</p>','Сохранить настройку',fd=>{if(!fd.get('name').trim())throw Error('Введите название');channel.name=fd.get('name').trim();channel.mode=fd.get('mode');channel.status='disconnected';toast('Настройка сохранена. Telegram ещё не подключён.')})}
function inboxAction(a,id){if(a==='inbox-settings')return inboxSettings();if(a==='inbox-new'||a==='inbox-demo')return inboxChoose(state.clients.filter(c=>CRMInbox.canClient(state,u(),c)),a==='inbox-demo');if(a==='inbox-open'){CRMInbox.read(state,u(),id);inboxId=id;const opened=state.conversations.find(x=>x.id===id);inboxSendChannel=opened?.channelId||'';persist();return go('inbox')}if(a==='inbox-radist'){const [ch,cid]=id.split(':');const channelId=ch==='max'?'radist_max':'radist_telegram';ensureRadistChannel(channelId);const c=CRMInbox.open(state,u(),cid,channelId);inboxId=c.id;inboxSendChannel=channelId;inboxSearch='';inboxUnread=false;CRMInbox.read(state,u(),c.id);persist();return go('inbox')}if(a==='inbox-context'){const [type,entity]=id.split(':');const cs=state.clients.filter(c=>(type==='client'?c.id===entity:c.project===entity)&&CRMInbox.canClient(state,u(),c));if(cs.length!==1)return inboxChoose(cs);const c=CRMInbox.open(state,u(),cs[0].id);inboxId=c.id;inboxSearch='';inboxUnread=false;CRMInbox.read(state,u(),c.id);persist();return go('inbox')}if(a==='inbox-incoming'){CRMInbox.demoIncoming(state,u(),id);persist();render();return toast('Добавлено тестовое входящее. Непрочитанное видно в списке и меню.')}if(a==='inbox-bind'){modal('Привязать переписку к клиенту',selectField('Клиент','clientId',state.clients.filter(c=>CRMInbox.canClient(state,u(),c)).map(c=>option(c.id,c.name,'')).join('')),'Привязать',fd=>CRMInbox.bind(state,u(),id,fd.get('clientId')))}}
document.addEventListener('submit',async e=>{
 if(e.target.id!=='inbox-compose')return;
 e.preventDefault();
 const form=e.target;
 const conversation=state.conversations.find(entry=>entry.id===inboxId);
 const client=state.clients.find(item=>item.id===conversation?.clientId);
 const fd=new FormData(form);
 const selectedChannel=String(fd.get('channel')||inboxActiveOption(client||{},conversation)?.id||'');
 const hint=inboxSendHint(client||{},conversation);
 const text=String(fd.get('text')||'').trim();
 const file=typeof ChatFiles!=='undefined'?ChatFiles.getFile(form):null;
 if(!text&&!file){toast('Введите сообщение или прикрепите файл');return}
 const submitBtn=form.querySelector('button[type="submit"], button.primary');
 if(submitBtn)submitBtn.disabled=true;
 try{
  if(selectedChannel==='radist_telegram'||selectedChannel==='radist_max'){
   if(!text){toast('Для корпоративного канала введите текст сообщения');return}
   const radistCh=selectedChannel==='radist_max'?'max':'telegram';
   const label=radistCh==='max'?'MAX (корп.)':'Telegram (корп.)';
   if(!window.confirm('Кому: '+(client?.name||'Клиент')+', канал: '+label+'?'))return;
   await mailApi('/api/radist/send',{clientId:client.id,channel:radistCh,text});
   const next=state.conversations.find(entry=>entry.clientId===client.id&&entry.channelId===selectedChannel&&!entry.demo);
   if(next)inboxId=next.id;
   inboxSendChannel=selectedChannel;
   toast('Отправлено');
   render();
   return;
  }
  if(hint.off||hint.missing){
   const uploaded=file?await ChatFiles.upload(file,'inbox',conversation.id):null;
   const m=CRMInbox.draft(state,u(),inboxId,text,uploaded);
   if(!persist()){state.externalMessages=state.externalMessages.filter(x=>x.id!==m.id);return}
   if(typeof ChatFiles!=='undefined')ChatFiles.clear(form);
   toast(hint.missing?'Сообщение сохранено в CRM':'Почта не подключена — сохранено в CRM');
   render();
   return;
  }
  if(!window.confirm('Кому: '+hint.to+', канал: '+hint.channel+(file?', файл: '+file.name:'')+'?'))return;
  const uploaded=file?await ChatFiles.upload(file,'inbox',conversation.id):null;
  const body=hint.channel==='почта'
   ?{clientId:client.id,to:hint.to,confirmTo:hint.to,subject:'Сообщение из CRM',text,...(uploaded?{fileId:uploaded.id}:{})}
   :{clientId:client.id,text,confirmTo:hint.to,...(uploaded?{fileId:uploaded.id}:{})};
  await mailApi(hint.channel==='почта'?'/api/mail/send':'/api/telegram/client-send',body);
  if(typeof ChatFiles!=='undefined')ChatFiles.clear(form);
  const channelId=hint.channel==='почта'?'email':'telegram';
  const next=state.conversations.find(entry=>entry.clientId===client.id&&entry.channelId===channelId&&!entry.demo);
  if(next)inboxId=next.id;
  toast('Отправлено');
  render();
 }catch(err){toast(err.message)}finally{if(submitBtn)submitBtn.disabled=false}
});
document.addEventListener('input',e=>{if(e.target.id==='inbox-search'){const at=e.target.selectionStart;inboxSearch=e.target.value;render();$('#inbox-search').focus();$('#inbox-search').setSelectionRange(at,at)}});
document.addEventListener('change',e=>{if(e.target.id==='inbox-unread'){inboxUnread=e.target.checked;render()}if(e.target.id==='inbox-channel'){inboxSendChannel=e.target.value;render()}});
document.addEventListener('input',e=>{if(e.target.id==='inbox-choose-search'){const box=$('#inbox-choose-list');if(box)box.innerHTML=inboxChooseItems(inboxChooseClients,e.target.value)}});
document.addEventListener('click',e=>{const btn=e.target.closest('[data-inbox-pick]');if(!btn)return;const clientId=btn.dataset.inboxPick;try{const c=CRMInbox.open(state,u(),clientId,'telegram',inboxChooseDemo);if(inboxChooseDemo&&!state.externalMessages.some(m=>m.conversationId===c.id))CRMInbox.demoIncoming(state,u(),c.id);inboxId=c.id;inboxSearch='';inboxUnread=false;CRMInbox.read(state,u(),c.id);if(!persist())return;const d=$('#modal');if(d?.open)d.close();go('inbox')}catch(err){toast(err.message)}});

document.addEventListener('click',e=>{const b=e.target.closest('[data-ch-filter]');if(!b)return;inboxChannelFilter=b.dataset.chFilter;render()});
