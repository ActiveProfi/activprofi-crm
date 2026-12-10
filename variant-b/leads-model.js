(function(root){
const M=root.CRMModel||(typeof require==='function'?require('./model.js'):null);
const categories={sales:'Менеджер 1 категории',sales_intern:'Менеджер-стажёр'};
const fields={name:'Имя / ФИО',company:'Компания',phone:'Телефон',email:'Email',source:'Источник',amount:'Сумма сделки',stage:'Этап',next:'Следующее действие',notes:'Комментарий'};
const aliases={name:['имя','фио','контакт','контактное лицо','name','full name','клиент'],company:['компания','организация','company','название компании'],phone:['телефон','номер телефона','мобильный','phone','тел','phone number'],email:['email','e mail','почта','электронная почта'],source:['источник','канал','source'],amount:['сумма','сумма сделки','бюджет','amount'],stage:['этап','статус','stage','status'],next:['следующее действие','следующий шаг','next'],notes:['комментарий','комментарии','примечание','результат звонка','notes','comment']};
const norm=v=>String(v??'').trim().toLowerCase().replace(/[._-]/g,' ').replace(/\s+/g,' ');
fields.contactBundle='Сайты и мессенджеры';
aliases.contactBundle=['сайты и соцсети','мессенджеры компании','мессенджеры','сайты и социальные сети'];
aliases.phone.push('телефоны','телефоны компании (все)','телефон компании');
aliases.email.push('эл почта (email) компании','эл почта','email компании');
const splitContacts=v=>String(v||'').split(/[\n;,]+/).map(v=>v.trim()).filter(Boolean);
const phone=v=>{let n=String(v??'').replace(/\D/g,'');if(n.length===11&&n[0]==='8')n='7'+n.slice(1);if(n.length===10&&n[0]==='9')n='7'+n;return n};

// Дополнительные колонки: у компании часто несколько колонок с телефонами и почтой (стационарный, мобильный, бесплатный).
// Они складываются в одно поле, поэтому их можно назначать нескольким колонкам сразу.
fields.phoneMore='Ещё телефон (добавится к телефону)';fields.emailMore='Ещё email (добавится к email)';
const multiFields=['socials','contactBundle','phoneMore','emailMore'];
const phoneRe=/(?:\+\s*7|(?<![\d])8|(?<![\d])7)[\s\-().]*\d(?:[\s\-().]*\d){9}(?!\d)/g;
function findPhones(text){
 const found=[];for(const m of String(text??'').matchAll(phoneRe)){const raw=m[0].trim(),digits=raw.replace(/\D/g,'');if(digits.length!==11)continue;
  // 7XXXXXXXXXX без плюса и разделителей похоже на ИНН/ОГРН, а не на телефон.
  if(digits[0]==='7'&&!/^\+/.test(raw)&&!/[\s\-().]/.test(raw))continue;
  found.push(raw)}
 return found;
}
function findEmails(text){
 const found=[];for(const m of String(text??'').matchAll(/[^\s@,;:()<>"'«»]+@[^\s@,;:()<>"'«»]+\.[a-zа-я]{2,}/gi)){const v=m[0].replace(/^[.\-_]+|[.,;]+$/g,'').toLowerCase();if(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)&&!found.includes(v))found.push(v)}
 return found;
}
// Запасное распознавание колонки по смыслу заголовка («Мобильный телефон компании», «Whatsapp*…», «Сайт»…).
function guessField(title){
 const t=norm(title).replace(/ё/g,'е');
 if(!t||/аудио|запис|пост|публикаци|заголовок|описание|адрес|индекс|часы|рейтинг|отзыв|факс|сумма|дата/.test(t))return '';
 if(/(?:^|\s)(?:whats?app|ватсап[а-яa-z0-9]*|вотсап[а-яa-z0-9]*|вацап[а-яa-z0-9]*)/.test(t))return 'whatsapp';
 if(/(?:^|\s)(?:telegram|телеграм[а-яa-z0-9]*|tg|тг)(?:\s|$|\*|\()/.test(t))return 'telegram';
 if(/(?:^|\s)(?:viber|вайбер[а-яa-z0-9]*)/.test(t))return '';
 if(/(?:^|\s)(?:vk|vkontakte|вк|вконтакте)(?:\s|$|\*|\()/.test(t))return 'vk';
 if(/(?:^|\s)(?:instagram|инстаграм[а-яa-z0-9]*)/.test(t))return 'instagram';
 if(/^(?:сайт[а-яa-z0-9]*|веб ?сайт[а-яa-z0-9]*|website|web site|site|url|ссылка на сайт)(?:\s|$|\()/.test(t))return 'contactBundle';
 if(/(?:^|\s)(?:e ?mail|эл почт[а-яa-z0-9]*|электронн[а-яa-z0-9]+ почт[а-яa-z0-9]*|почт[аыу]|емейл|имейл|mail)(?:\s|$|\*|\()/.test(t))return 'email';
 if(/(?:^|\s)(?:мобильн[а-яa-z0-9]*|стационарн[а-яa-z0-9]*|городск[а-яa-z0-9]*|рабоч[а-яa-z0-9]+ телефон|контактн[а-яa-z0-9]+ телефон|телефон[а-яa-z0-9]*|тел|phone[а-яa-z0-9]*|mobile|моб|бесплатн[а-яa-z0-9]*\s+номер)(?:\s|$|\*|\()/.test(t))return 'phone';
 if(/^(?:название|наименование|название компании|наименование компании|название организации|наименование организации|фирма|юрлицо)(?:\s|$|\()/.test(t)&&!/сайт|товар|рубрик/.test(t))return 'company';
 return '';
}
// Формат колл-центра: у компании название только в первой строке, ниже идут её дополнительные телефоны и результаты звонков.
function nameColumns(map){return (map||[]).map((k,i)=>k==='company'||k==='name'?i:-1).filter(i=>i>=0)}
function detectContinuation(rows,map){
 const cols=nameColumns(map);if(!cols.length)return false;let named=false;
 for(const r of rows||[]){if(!(r||[]).some(v=>String(v??'').trim()))continue;const has=cols.some(j=>String(r[j]??'').trim());if(has)named=true;else if(named)return true}
 return false;
}
function mergeContinuation(rows,map){
 const cols=nameColumns(map);if(!cols.length)return rows.map((row,i)=>({row,i,merged:0}));
 const groups=[];
 rows.forEach((row,i)=>{
  const has=cols.some(j=>String(row[j]??'').trim()),last=groups.at(-1);
  if(!has&&last){row.forEach((v,j)=>{const t=String(v??'').trim();if(!t)return;const cur=String(last.row[j]??'').trim();const parts=cur?cur.split('\n'):[];if(!parts.includes(t))parts.push(t);last.row[j]=parts.join('\n')});last.merged++;return}
  groups.push({row:[...row.map(v=>String(v??''))],i,merged:0});
 });
 return groups;
}
const category=u=>(!u.permissionsUntil||u.permissionsUntil>=new Date().toISOString().slice(0,10))&&u.assignmentCategory?u.assignmentCategory:u.role;
const isSales=u=>!!categories[category(u)],canImport=(u,s={})=>M.has(s,u,'leads.manage')&&!M.onProbation(u);
const socialFields={socials:'Соцсети — ссылки на профили',telegram:'Telegram',vk:'ВКонтакте',instagram:'Instagram',whatsapp:'WhatsApp',ok:'Одноклассники'};
Object.assign(fields,socialFields);Object.assign(aliases,{socials:['соцсети','социальные сети','соц сети','профиль','ссылка на профиль','ссылка','social','socials','social media','контакты'],telegram:['telegram','телеграм','телеграмм','tg','тг'],vk:['vk','вк','вконтакте','vkontakte'],instagram:['instagram','инстаграм','инстаграмм','inst'],whatsapp:['whatsapp','ватсап','ватсапп','вотсап'],ok:['ok','одноклассники','ок']});
// Соцсети: одна строка — одна ссылка, после ссылки может быть пояснение, например «(канал «УЦ Годограф Лобня»)».
// Строки делятся только по переводу строки: запятая и «;» внутри строки ссылку не разделяют.
const socialProfileHosts=['t.me','vk.com','instagram.com','wa.me','ok.ru'];
const socialUrlRe=/(?:https?:\/\/|(?:www\.)?(?:t\.me|telegram\.me|vk\.com|vk\.ru|ok\.ru|wa\.me|instagram\.com)\/)[^\s<>"'«»]+/gi;
function trimSocialUrl(token){
 let t=token;
 for(;;){
  const before=t;
  t=t.replace(/[.,;:!?]+$/,'');
  if(t.endsWith(')')&&(t.split('(').length<t.split(')').length))t=t.slice(0,-1);
  if(t.endsWith(']')&&(t.split('[').length<t.split(']').length))t=t.slice(0,-1);
  if(t===before)return t;
 }
}
// Разбирает одну строку: ссылки с их позициями и пояснение (остальной текст строки).
function socialLineParts(line,key='socials'){
 const text=String(line??'').trim();
 const links=[];
 if(!text)return {text,links,note:''};
 socialUrlRe.lastIndex=0;let m;
 while((m=socialUrlRe.exec(text))){
  const token=trimSocialUrl(m[0]);if(!token)continue;
  let value=token;if(!/^https?:\/\//i.test(value))value='https://'+value;
  let url;try{url=new URL(value)}catch{continue}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||!url.hostname.includes('.'))continue;
  let host=url.hostname.toLowerCase().replace(/^www\./,'').replace(/^m\.(vk\.com|ok\.ru)$/,'$1');if(host==='telegram.me')host='t.me';if(host==='vk.ru')host='vk.com';
  // Соцсети и мессенджеры — только ссылка на конкретный профиль; обычный сайт без пути допустим.
  if(!url.pathname.replace(/\//g,'')&&socialProfileHosts.includes(host))continue;
  let path=url.pathname.replace(/\/+$/,'');if(socialProfileHosts.includes(host)){path=path.toLowerCase();url.search='';url.hash=''}
  url.hostname=host;url.protocol='https:';url.pathname=path;
  links.push({start:m.index,end:m.index+token.length,raw:token,url:url.href.replace(/\/$/,'')});
 }
 // Ник (@name) или номер WhatsApp в отдельной колонке соцсети — как раньше.
 if(!links.length&&(key==='whatsapp'||!/\s/.test(text))){
  const handle=text.replace(/^@/,'');let value='';
  if(key==='whatsapp'&&/^\+?[\d\s()-]+$/.test(text))value='https://wa.me/'+phone(text);
  else if(['telegram','vk','instagram','ok'].includes(key)&&/^[\w.]+$/.test(handle))value='https://'+({telegram:'t.me/',vk:'vk.com/',instagram:'instagram.com/',ok:'ok.ru/profile/'}[key])+handle;
  if(value){try{const url=new URL(value);if(url.pathname.replace(/\//g,''))links.push({start:0,end:text.length,raw:text,url:url.href.replace(/\/$/,'')})}catch{}}
 }
 let note='',pos=0;for(const l of links){note+=text.slice(pos,l.start);pos=l.end}note+=text.slice(pos);
 return {text,links,note:note.replace(/\s+/g,' ').trim()};
}
function socialLines(data){
 const out=[];for(const key of Object.keys(socialFields)){for(const line of String(data?.[key]||'').split(/\r?\n/)){const part=socialLineParts(line,key);if(part.text)out.push(part)}}return out;
}
function socialLinks(data){
 const result=[];
 for(const part of socialLines(data)){
  if(!part.links.length)throw Error('В строке нет ссылки: '+part.text);
  for(const l of part.links)if(!result.includes(l.url))result.push(l.url);
 }
 return result;
}

function upgrade(s){s.leadBatches??=[];if(!s.leadsVersion){s.users.push({id:'rop',name:'Ирина',role:'rop',active:true},{id:'intern',name:'Никита',role:'sales_intern',active:true});s.leadsVersion=1}migrateCold(s);
 if(!s.manualFunnelVersion){
  for(const c of s.clients){const b=s.leadBatches.find(b=>b.id===c.batchId),last=c.stageHistory?.at(-1);if(b?.group&&!c.inLeadBase&&!c.processedAt&&['Ждут КП','Ждут звонка','Прислать КП','Перезвонить'].includes(M.stage(s,c)?.name)&&(last?.reason?.startsWith('Распределение по комментариям:')||c.stageHistory?.length===1)){c.inLeadBase=true;c.stageId='';c.stage='';c.stageHistory.push({at:M.today(),stageId:'',reason:'Возврат в базу: воронка только после отработки'});b.baseOnly=true}}
  s.manualFunnelVersion=1;
 }
 for(const c of s.clients){if(!String(c.sourceComment||'').trim()){const text=deriveSourceComment(c);if(text)c.sourceComment=text}}
 for(const pipeline of s.pipelines||[]){ensureProposalStage(pipeline);ensureStatusStages(pipeline)}
 migrateStatusStages(s);
 syncLeads(s);
 return s}
// Этап «Отправлено КП» стоит перед успешной сделкой. Уже лежащие карточки не переносятся.
function ensureProposalStage(pipeline){
 if(!pipeline?.stages?.length)return false;
 if(pipeline.stages.some(stage=>stage.systemKey==='proposal_sent'||norm(stage.name)==='отправлено кп'))return false;
 let id='kp-'+pipeline.id;
 if(pipeline.stages.some(stage=>stage.id===id))id='kp-sent-'+pipeline.id;
 const stage={id,name:'Отправлено КП',kind:'open',systemKey:'proposal_sent'};
 const won=pipeline.stages.findIndex(item=>item.kind==='won');
 const lost=pipeline.stages.findIndex(item=>item.kind==='lost');
 pipeline.stages.splice(won>=0?won:(lost>=0?lost:pipeline.stages.length),0,stage);
 return true;
}
// Этапы воронки по статусам баз: Новый → Не дозвонились → Ждут звонка → Ждут КП → Отправлено КП → В проекте → Сдан → Отказ.
// Уже существующие этапы с такими названиями не дублируются, карточки не переносятся.
function stageByKey(pipeline,key){
 const names={waiting_kp:'ждут кп',waiting_call:'ждут звонка',no_answer:'не дозвонились',proposal_sent:'отправлено кп'};
 return pipeline?.stages?.find(t=>t.systemKey===key)||pipeline?.stages?.find(t=>t.kind==='open'&&t.systemKey!=='cold'&&norm(t.name)===names[key])||null;
}
function ensureStatusStages(pipeline){
 if(!pipeline?.stages?.length)return false;let changed=false;
 for(const def of [...statusStages].reverse()){
  let stage=stageByKey(pipeline,def.key);
  if(stage){if(stage.systemKey!==def.key){stage.systemKey=def.key;changed=true}continue}
  let id=def.key.replace('_','-')+'-'+pipeline.id;if(pipeline.stages.some(t=>t.id===id))id=id+'-'+Date.now().toString(36);
  stage={id,name:def.name,kind:'open',systemKey:def.key};
  const order=['waiting_kp','proposal_sent'],anchorKey=def.key==='waiting_kp'?'proposal_sent':def.key==='waiting_call'?'waiting_kp':'waiting_call';
  let at=pipeline.stages.findIndex(t=>t.systemKey===anchorKey);
  if(at<0&&def.key!=='waiting_kp')at=pipeline.stages.findIndex(t=>order.includes(t.systemKey));
  if(at<0)at=pipeline.stages.findIndex(t=>t.kind==='won'||t.kind==='done'||t.kind==='lost');
  pipeline.stages.splice(at<0?pipeline.stages.length:at,0,stage);changed=true;
 }
 return changed;
}
// Этап «Новый» — первый открытый, не холодный.
function initialStage(pipeline){return pipeline?.stages?.find(t=>t.kind==='open'&&t.systemKey!=='cold'&&norm(t.name)==='новый')||pipeline?.stages?.find(t=>t.kind==='open'&&t.systemKey!=='cold')||pipeline?.stages?.[0]||null}
// Статус лида в базе: выбранная группа базы, а для непроверенных — то, что видно в «Категории» и комментарии.
function baseStatus(c){return c.commentGroup&&c.commentGroup!=='review'?c.commentGroup:clientGroup(c)}
function stageForGroup(pipeline,key){const k=groupStageKeys[key];return k?stageByKey(pipeline,k):null}
// Карточка в воронке, которую менеджер ещё не двигал: единственная запись в истории — сам перенос из базы.
function untouchedInFunnel(s,c,pipeline){
 const t=M.stage(s,c);if(c.inLeadBase||!c.batchId||!t)return false;
 const h=c.stageHistory||[];return h.length<=1&&(!h.length||h[0].stageId===c.stageId)&&t.kind==='open'&&t.systemKey!=='cold'&&(t.id===initialStage(pipeline)?.id)
}
function moveToStage(c,stage,reason){c.stageId=stage.id;c.stage=stage.name;c.stageHistory??=[];c.stageHistory.push({at:M.today(),stageId:stage.id,reason,auto:true})}
// Один раз: карточки с понятным статусом базы, которые стоят на «Новый» и не тронуты менеджером, встают на этап своего статуса.
function migrateStatusStages(s){
 if(s.statusStagesVersion===1)return false;
 for(const c of s.clients||[]){
  const pipeline=s.pipelines?.find(p=>p.id===c.pipelineId);if(!pipeline||!untouchedInFunnel(s,c,pipeline))continue;
  const key=baseStatus(c),target=stageForGroup(pipeline,key);
  if(target&&target.id!==c.stageId)moveToStage(c,target,'Этап по статусу из базы: '+commentGroups[key]);
 }
 s.statusStagesVersion=1;return true;
}
function findStage(pipeline,token){
 const text=norm(token);
 if(!text)return null;
 return pipeline.stages.find(stage=>stage.id===token||stage.systemKey===token||norm(stage.name)===text)||null;
}
function acceptIntegrationDeals(state,records,opts){
 const pipeline=state.pipelines.find(item=>item.id===opts.pipelineId);
 if(!pipeline)throw Error('Воронка не найдена');
 const headers=['name','company','phone','email','vk','telegram','source','notes'];
 const map=['name','company','phone','email','vk','telegram','source','notes'];
 const rows=[],accepted=[];
 for(const record of records){
  if(record.kpLink&&!/^https?:\/\/\S+$/i.test(record.kpLink))throw Error('Ссылка на КП должна начинаться с http:// или https://');
  const token=record.stageId||record.stage||record.stageName||opts.stageId||opts.stage||opts.stageName||'';
  const stage=findStage(pipeline,token);
  if(!stage)throw Error('Этап не найден: '+(token||'не указан'));
  rows.push([record.name||'',record.company||record.description||'',record.phone||'',record.email||'',record.vk||'',record.telegram||'',record.source||opts.source||'Интеграция',record.comment||'']);
  accepted.push({record,stage});
 }
 const previewRows=preview(state,headers,rows,map,{name:opts.name||'Интеграция',pipelineId:pipeline.id,stageId:accepted[0].stage.id,destination:'funnel',kind:'called',source:opts.source||'Интеграция',headerRow:0});
 const deals=[];
 previewRows.forEach((row,index)=>{
  const {record,stage}=accepted[index];
  if(row.status!=='ready'){
   const links=String(row.data.socials||'').split('\n').filter(Boolean);
   const existing=state.clients.find(client=>(row.data.phone&&phone(client.phone)===phone(row.data.phone))||(row.data.email&&norm(client.email)===norm(row.data.email))||(links.length&&(()=>{try{return socialLinks(client).some(link=>links.includes(link))}catch{return false}})()));
   deals.push({id:existing?.id||'',name:record.name||row.data.name||'',status:row.status,reason:row.reason||''});
   return;
  }
  const comment=String(record.comment||'').trim();
  const client={...row.data,id:M.uid(),pipelineId:pipeline.id,stageId:stage.id,stage:stage.name,inLeadBase:false,ownerId:'',batchId:'',project:'',createdAt:M.today(),dealDate:record.date||record.dealDate||M.today(),description:record.description||'',company:row.data.company||record.description||'',clientTask:record.clientTask||'',kpVariants:record.kpVariants||'',kpLink:record.kpLink||'',callAt:record.callAt||'',statusNote:record.statusNote||'',when:record.callAt||'',next:record.statusNote||'Связаться с клиентом',source:record.source||opts.source||'Интеграция',sourceComment:comment,notes:comment?[comment,...(row.data.notes||[]).filter(note=>note!==comment)]:(row.data.notes||[]),stageHistory:[{at:M.today(),stageId:stage.id,reason:'Создано по API'}]};
  const managers=(state.users||[]).filter(user=>user.active!==false&&['sales','sales_intern'].includes(user.role));
  if(managers.length){
   const load=id=>(state.clients||[]).filter(item=>item.ownerId===id&&(item.inLeadBase||M.stage(state,item)?.kind==='open')).length;
   managers.sort((a,b)=>load(a.id)-load(b.id)||a.id.localeCompare(b.id));
   client.ownerId=managers[0].id;
   client.awaitingManager=false;
  }else{client.ownerId='';client.awaitingManager=true}
  state.clients.push(client);
  deals.push({id:client.id,name:client.name,status:'created'});
 });
 return deals;
}
function migrateCold(s){
 if(s.coldStageVersion===2)return;
 const pending=s.clients.filter(c=>{const batch=s.leadBatches.find(b=>b.id===c.batchId),t=M.stage(s,c);return c.batchId&&(c.baseKind==='cold'||batch?.kind==='cold')&&t?.kind==='open'&&(c.stageHistory||[]).length<=1&&['новый','база клиентов','холод'].includes(norm(t.name))});
 for(const c of pending){const t=ensureColdStage(s,c.pipelineId);if(c.stageId!==t.id){c.stageHistory??=[];c.stageHistory.push({at:M.today(),stageId:t.id,reason:'Перенос импортированной холодной базы'})}c.stageId=t.id;c.stage=t.name}
 for(const p of s.pipelines){const t=p.stages.find(t=>t.systemKey==='cold');if(t){t.name='ХОЛОД';for(const c of s.clients.filter(c=>c.stageId===t.id))c.stage=t.name}}
 s.coldStageVersion=2;
}
function isCommentHeader(header){
 const title=norm(header).replace(/ё/g,'е');
 if(!title||/аудио|запись|пост|публикаци/.test(title))return false;
 // \w не включает кириллицу, поэтому русские заголовки ищем по основе слова.
 return /коммент|примеч|заметк|результат\s+звон|итог\s+(?:звон|обзвон|разговор)|(?:^|[^a-z])(?:notes?|comments?|remarks?)(?:$|[^a-z])/.test(title);
}
// В выгрузке колл-центра результат звонка лежит под заголовком «Дата:13.11.2026».
const isCallDateHeader=h=>/^дата:?\s*\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4}$/i.test(String(h??'').trim());
function sourceCommentFrom(headers,row,map){
 const parts=[];(row||[]).forEach((v,i)=>{const text=String(v??'').trim();if(!text)return;if((map&&map[i]==='notes')||isCommentHeader(headers?.[i])||isCallDateHeader(headers?.[i]))parts.push(text)});
 return [...new Set(parts)].join('\n');
}
// Текст ячейки Excel: формула, rich text и подпись ссылки не должны превращаться в пустую строку.
function excelValue(value){
 if(value==null)return '';
 if(value instanceof Date)return value.toISOString().slice(0,10);
 if(typeof value!=='object')return String(value);
 if(Array.isArray(value.richText))return value.richText.map(part=>part?.text||'').join('');
 if(value.text&&typeof value.text==='object')return excelValue(value.text);
 if(value.result!=null&&typeof value.result!=='object')return String(value.result);
 if(value.result&&typeof value.result==='object')return excelValue(value.result);
 if(typeof value.text==='string')return value.text;
 if(value.hyperlink)return String(value.hyperlink);
 return '';
}
function excelNote(note){
 if(!note)return '';
 if(typeof note==='string')return note.trim();
 if(Array.isArray(note.texts))return note.texts.map(part=>part?.text||'').join('').trim();
 if(typeof note.text==='string')return note.text.trim();
 return '';
}
function sheetBounds(sheet){
 let rows=Math.max(sheet?.rowCount||0,sheet?.actualRowCount||0),cols=Math.max(sheet?.columnCount||0,sheet?.actualColumnCount||0);
 if(typeof sheet?.eachRow==='function')sheet.eachRow({includeEmpty:true},row=>{rows=Math.max(rows,row.number||0);cols=Math.max(cols,row.cellCount||0,row.actualCellCount||0);if(typeof row.eachCell==='function')row.eachCell({includeEmpty:false},cell=>{cols=Math.max(cols,cell.col||0)})});
 return {rows,cols};
}
function withCellNotes(headers,dataRows,notes){
 if(!notes?.some(v=>String(v||'').trim()))return {headers,rows:dataRows};
 return {headers:[...headers,'Комментарий ячейки'],rows:dataRows.map((row,i)=>[...row,String(notes[i]||'').trim()])};
}
function nowStamp(){
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Vladivostok',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}).formatToParts(new Date());
 const g=type=>parts.find(part=>part.type===type).value;
 let hour=g('hour');if(hour==='24')hour='00';
 return `${g('year')}-${g('month')}-${g('day')}T${hour}:${g('minute')}:${g('second')}+10:00`;
}
function deriveSourceComment(c){
 if(String(c?.sourceComment||'').trim())return String(c.sourceComment).trim();
 const lines=(c?.notes||[]).map(n=>String(n||'').trim()).filter(Boolean);
 const labeled=lines.map(line=>{const m=line.match(/^([^:]{1,80}):\s*([\s\S]+)$/);return m&&isCommentHeader(m[1])?m[2].trim():''}).filter(Boolean);
 if(labeled.length)return [...new Set(labeled)].join('\n');
 if(c?.batchId&&lines.length){const first=lines[0];if(!/^[^:]{1,80}:\s/.test(first))return first}
 return '';
}
function attachSourceComment(c){
 const text=deriveSourceComment(c);if(!text)return;
 c.sourceComment=text;c.notes??=[];
 const blob=c.notes.join('\n'),parts=text.split('\n').map(x=>x.trim()).filter(Boolean);
 if(blob.includes(text)||parts.every(part=>blob.includes(part)))return;
 c.notes.unshift('Комментарий из базы: '+text);
}
function batchProgress(s,batchId){
 const clients=s.clients.filter(c=>c.batchId===batchId),sent=clients.filter(c=>!c.inLeadBase).length;
 return {total:clients.length,sent,left:clients.length-sent};
}
function canTouchBatch(s,u,b){
 if(!b||b.groupedInto)return false;
 if(canImport(u,s))return true;
 if(!M.has(s,u,'clients.edit'))return false;
 return s.clients.some(c=>c.batchId===b.id&&M.canClient(s,u,c));
}
function mapping(headers,rows){
 let used=new Set();return headers.map((h,i)=>{
  const title=norm(h),samples=(rows||[]).map(r=>String(r[i]??'').trim()).filter(Boolean).slice(0,30);
  if(/запись|пост|публикаци|post|publication/.test(title))return '';
  let k=Object.keys(aliases).find(k=>(['socials','contactBundle'].includes(k)||!used.has(k))&&(aliases[k].includes(title)||Object.keys(socialFields).includes(k)&&aliases[k].some(a=>title===a+' профиль'||title===a+' ссылка')));
  if(!k){const g=guessField(h);if(g){if(g==='phone'&&used.has('phone'))k='phoneMore';else if(g==='email'&&used.has('email'))k='emailMore';else if(multiFields.includes(g)||!used.has(g))k=g}}
  const isProfile=v=>{try{const links=socialLinks({socials:v});return links.length>0&&!links.some(x=>/\/(wall|video|photo|topic|reel|stories|p\/)/i.test(new URL(x).pathname))}catch{return false}};
  // "Профиль" can mean a campaign/search profile, not a person's URL.
  if(k==='socials'&&samples.length&&!samples.some(isProfile))k='';
  if(!k&&samples.length&&samples.every(isProfile)&&!/источник|source/.test(title))k='socials';
  if(!k&&isCommentHeader(h)&&!used.has('notes'))k='notes';
  if(k&&!multiFields.includes(k))used.add(k);return k||'';
 });
}
function preview(s,headers,rows,map,opts){
 if(!opts.name?.trim())throw Error('Укажите название базы');
 const cold=(opts.kind||'cold')==='cold',p=s.pipelines.find(p=>p.id===opts.pipelineId);if(!p)throw Error('Выберите воронку');
 const fallback=cold?(p.stages.find(t=>t.systemKey==='cold'||norm(t.name)==='холод')||{id:'cold-'+p.id,name:'ХОЛОД',kind:'open'}):p.stages.find(t=>t.id===opts.stageId);if(!fallback)throw Error('Выберите этап');
 const chosen=map.filter(k=>k&&!multiFields.includes(k));if(new Set(chosen).size!==chosen.length)throw Error('Одно поле карточки нельзя назначить двум колонкам');
 const hasContactColumn=map.some(k=>['phone','phoneMore','email','emailMore','contactBundle',...Object.keys(socialFields)].includes(k));
 const phones=new Set(s.clients.flatMap(c=>[c.phone,...(c.phones||[])].map(phone)).filter(Boolean)),emails=new Set(s.clients.flatMap(c=>[c.email,...(c.emails||[])].map(norm)).filter(Boolean));
 const profiles=new Set(s.clients.flatMap(c=>{try{return socialLinks(c)}catch{return []}}));
 const nonEmpty=rows.filter(r=>r.some(v=>String(v??'').trim()));
 const units=opts.mergeContinuation?mergeContinuation(nonEmpty,map):nonEmpty.map((row,i)=>({row,i,merged:0}));
 const out=units.map(({row,i,merged})=>{
  let data={},extra=[];row.forEach((v,j)=>{v=String(v??'').trim();if(map[j])data[map[j]]=multiFields.includes(map[j])&&data[map[j]]?data[map[j]]+'\n'+v:v;else if(v)extra.push((headers[j]||'Колонка '+(j+1))+': '+v)});
  let errors=[];
  const seenPhone=new Set();
  data.phones=splitContacts([data.phone,data.phoneMore].filter(Boolean).join('\n')).flatMap(v=>{v=v.replace(/^tel:\/*/i,'');if(/[a-zа-я]/i.test(v)){const f=findPhones(v);if(f.length)return f}return [v]}).filter(v=>{const key=phone(v)||v;if(seenPhone.has(key))return false;seenPhone.add(key);return true});
  data.emails=[...new Set(splitContacts([data.email,data.emailMore].filter(Boolean).join('\n')).map(v=>v.replace(/^mailto:/i,'').toLowerCase()))];
  delete data.phoneMore;delete data.emailMore;
  const commentText=row.filter((v,j)=>map[j]==='notes'||isCommentHeader(headers?.[j])||isCallDateHeader(headers?.[j])).map(v=>String(v??'')).join('\n');
  // Почта из комментария оператора («дала эл. почту для КП…») тоже контакт.
  for(const mail of findEmails(commentText))if(!data.emails.includes(mail)){data.emails.push(mail);extra.push('Email найден в комментарии: '+mail)}
  if(!data.phones.length||(!data.emails.length&&!Object.keys(socialFields).some(k=>String(data[k]||'').trim()))){
   // Запасной вариант: ищем телефон и email по всем ячейкам строки.
   const all=row.map(v=>String(v??'')).join('\n'),found=[];
   if(!data.phones.length)for(const v of findPhones(all)){const key=phone(v);if(!seenPhone.has(key)){seenPhone.add(key);data.phones.push(v);found.push(v)}}
   if(!data.emails.length)for(const mail of findEmails(all))if(!data.emails.includes(mail)){data.emails.push(mail);found.push(mail)}
   if(found.length)extra.push('Контакт найден в тексте строки, колонка не была сопоставлена: '+found.join('; '));
  }
  if(merged)extra.push('Объединено строк файла: '+(merged+1)+' (строки без названия — дополнительные телефоны этой компании)');
  data.phone=data.phones[0]||'';data.email=data.emails[0]||'';const pn=phone(data.phone);
  if(data.phones.length>1)extra.push('Все телефоны: '+data.phones.join('; '));
  if(data.emails.length>1)extra.push('Все email: '+data.emails.join('; '));
  if(data.contactBundle){
   extra.push('Сайты и мессенджеры (исходные данные): '+data.contactBundle);
   for(const value of splitContacts(data.contactBundle)){
    if(!/^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|vk\.com|vk\.ru|ok\.ru|wa\.me|instagram\.com)\//i.test(value))continue;
    try{const found=socialLinks({socials:value});data.socials=[data.socials,...found].filter(Boolean).join('\n')}catch{extra.push('Проверьте контакт: '+value)}
   }
   delete data.contactBundle;
  }
  let links=[];try{links=socialLinks(data);data.socials=socialLines(data).map(part=>part.note?part.text:part.links.map(l=>l.url).join('\n')).join('\n')}catch(e){errors.push(e.message)};for(const k of Object.keys(socialFields))if(k!=='socials')delete data[k];
  if(!pn&&!data.email&&!links.length)errors.push('Нет телефона, email или профиля соцсети');
  if(data.phones.some(v=>phone(v).length<10||phone(v).length>15||/[a-zа-я]/i.test(v)))errors.push('Некорректный телефон');
  if(data.emails.some(v=>! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)))errors.push('Некорректный email');
  const amount=String(data.amount||'0').replace(/[\s₽]/g,'').replace(',','.');if(!Number.isFinite(+amount)||+amount<0)errors.push('Некорректная сумма');
  let stage=cold?fallback:data.stage?p.stages.find(t=>norm(t.name)===norm(data.stage)||t.id===data.stage):fallback;
  let warning=opts.destination==='base'?'Сохранится в базе лидов, вне воронки':cold?'Холодная база → первый этап «ХОЛОД»':'';if(cold&&data.stage)extra.push('Статус в исходной базе: '+data.stage);
  if(!stage&&['new','new lead','новый','новый лид'].includes(norm(data.stage))){stage=fallback;warning='Статус «'+data.stage+'» → выбранный этап «'+fallback.name+'»';extra.push('Статус в исходной базе: '+data.stage)}
  if(!stage)errors.push('Этап не найден: '+data.stage+'. Выберите для этой колонки «Сохранить в заметках» или исправьте этап');
  const duplicate=data.phones.some(v=>phones.has(phone(v)))||data.emails.some(v=>emails.has(norm(v)))||links.some(x=>profiles.has(x));
  const status=errors.length?'error':duplicate?'duplicate':'ready';if(status==='ready'){data.phones.forEach(v=>phones.add(phone(v)));data.emails.forEach(v=>emails.add(norm(v)));links.forEach(x=>profiles.add(x))}
  const sourceComment=sourceCommentFrom(headers,row,map);
  return {row:i+(opts.headerRow||1)+1,merged,status,warning,reason:errors.join('; ')||(duplicate?'Контакт уже в CRM / выше в файле (телефон, email или профиль)':''),data:{...data,name:data.name||data.company||data.phone||data.email||links[0],company:data.company||'',amount:+amount||0,source:data.source||opts.source||opts.name,stageId:stage?.id,notes:[data.notes,...extra].filter(Boolean),sourceComment}};
 });
 if(!hasContactColumn&&!out.some(r=>r.data.phones.length||r.data.emails.length||r.data.socials))throw Error('Сопоставьте телефон, email или профиль соцсети');
 return out;
}
function manualStage(s,pipelineId){const p=s.pipelines.find(p=>p.id===pipelineId);if(!p)throw Error('Воронка не найдена');let t=p.stages.find(t=>norm(t.name)==='новый'&&t.kind==='open'&&t.systemKey!=='cold');if(!t){t={id:M.uid(),name:'Новый',kind:'open'};p.stages.splice(p.stages[0]?.systemKey==='cold'?1:0,0,t)}return t}
function ensureColdStage(s,pipelineId){const p=s.pipelines.find(p=>p.id===pipelineId);if(!p)throw Error('Воронка не найдена');let stage=p.stages.find(t=>t.systemKey==='cold'||norm(t.name)==='холод');if(!stage)stage={id:'cold-'+p.id,name:'ХОЛОД',kind:'open'};stage.systemKey='cold';stage.name='ХОЛОД';stage.kind='open';p.stages=[stage,...p.stages.filter(t=>t.id!==stage.id)];return stage}
function commit(s,u,headers,rows,map,opts){if(!canImport(u,s))throw Error('Импорт доступен админу и РОП');const result=preview(s,headers,rows,map,opts),ready=result.filter(r=>r.status==='ready');if(!ready.length)throw Error('Нет новых корректных лидов');if(opts.destination!=='base'&&(opts.kind||'cold')==='cold'){const cold=ensureColdStage(s,opts.pipelineId);ready.forEach(r=>r.data.stageId=cold.id)}const id=M.uid(),at=M.today();const batch={id,name:opts.name.trim(),pipelineId:opts.pipelineId,ingress:opts.ingress||'file',kind:opts.kind||'cold',source:opts.source||opts.name,file:opts.file||'',at,createdBy:u.id,skipped:result.length-ready.length};
 const clients=ready.map(r=>({...r.data,id:M.uid(),batchId:id,baseKind:batch.kind,ownerId:'',pipelineId:opts.pipelineId,stage:s.pipelines.find(p=>p.id===opts.pipelineId).stages.find(t=>t.id===r.data.stageId)?.name||'',stageHistory:[{at,stageId:r.data.stageId}],createdAt:at,project:'',when:'',next:r.data.next||(batch.kind==='called'?'Повторный контакт':(r.data.phone||r.data.email?'Первый звонок / письмо':'Написать в соцсети'))}));if(opts.destination==='base'){batch.baseOnly=true;for(const c of clients){c.inLeadBase=true;c.stageId='';c.stage='';c.stageHistory=[]}}s.clients.push(...clients);s.leadBatches.push(batch);return batch;
}
function distribution(s,u,batchId,category){if(!canImport(u,s))throw Error('Распределение доступно админу и РОП');if(!categories[category])throw Error('Выберите категорию');if(!s.leadBatches.some(b=>b.id===batchId))throw Error('База не найдена');const managers=s.users.filter(x=>((!x.permissionsUntil||x.permissionsUntil>=M.today())&&x.assignmentCategory?x.assignmentCategory:x.role)===category&&x.active!==false).map(x=>({id:x.id,name:x.name,before:s.clients.filter(c=>c.ownerId===x.id&&M.stage(s,c)?.kind==='open').length,added:0})).sort((a,b)=>a.id.localeCompare(b.id));if(!managers.length)throw Error('В категории нет активных менеджеров');
 const assignments=[];for(const c of s.clients.filter(c=>c.batchId===batchId&&!c.ownerId&&(M.stage(s,c)?.kind==='open'||c.inLeadBase))){const m=[...managers].sort((a,b)=>(a.before+a.added)-(b.before+b.added)||a.id.localeCompare(b.id))[0];m.added++;assignments.push({clientId:c.id,ownerId:m.id})}return {managers:managers.map(m=>({...m,after:m.before+m.added})),assignments};
}
function distribute(s,u,batchId,category){const plan=distribution(s,u,batchId,category);if(!plan.assignments.length)throw Error('Нет нераспределённых активных лидов');plan.assignments.forEach(a=>{const c=s.clients.find(c=>c.id===a.clientId);c.ownerId=a.ownerId;c.assignedAt=M.today()});s.leadBatches.find(b=>b.id===batchId).lastDistribution={at:M.today(),by:u.id,category,count:plan.assignments.length};return plan}
// Shared intake for a future authenticated integration adapter; no external connection here.
function ingestIntegration(s,u,records,opts){const headers=[...new Set(records.flatMap(r=>Object.keys(r)))];return commit(s,u,headers,records.map(r=>headers.map(h=>r[h]??'')),headers.map(h=>fields[h]?h:''),{...opts,ingress:'integration'})}
const commentGroups={irrelevant:'Не актуально',refused:'Отказ',has_crm:'Уже есть решение',proposal:'Ждут КП',callback:'Ждут звонка',kp_sent:'Отправлено КП',no_answer:'Не дозвонились',new:'Без статуса',review:'Требуют проверки'};
// Группа базы → этап воронки. Остальные группы встают на первый этап «Новый».
const groupStageKeys={proposal:'waiting_kp',callback:'waiting_call',kp_sent:'proposal_sent',no_answer:'no_answer'};
const statusStages=[{key:'no_answer',name:'Не дозвонились'},{key:'waiting_call',name:'Ждут звонка'},{key:'waiting_kp',name:'Ждут КП'}];
const nextByGroup={proposal:'Подготовить и отправить КП',callback:'Связаться с клиентом',kp_sent:'Уточнить, получили ли КП',no_answer:'Позвонить повторно',review:'Проверить комментарий',new:'Первый контакт'};
const nextFor=key=>nextByGroup[key]||'Хранится в общей базе';
const CYR='а-яa-z0-9';
const kpWord=new RegExp('(?<![' +CYR+ '])кп(?![' +CYR+ '])|коммерческ\\S*\\s+предложен|презентаци|прайс');
// Статус по тексту комментария. Незнакомое и противоречивое — «Требуют проверки», пустое — «Без статуса».
function classifyComment(value){
 let t=norm(value).replace(/ё/g,'е');
 t=t.replace(/[^\s@]+@[^\s@]+\.[a-z]{2,}/g,' ').replace(/(?:\+|\b)\d[\d\s()]{5,}\d/g,' ');
 const noise=t.replace(/(?<![а-яa-z0-9])(?:лпр[о]?|конт\S*|к|ж|м|авто|на|0|\d+)(?![а-яa-z0-9])/g,' ').replace(/[^а-яa-z]/g,'');
 if(!noise)return /(?<![а-яa-z0-9])(?:конт\S*|лпр[о]?|к)(?![а-яa-z0-9])/.test(t)?'review':/(?<![а-яa-z0-9])(?:авто|на)(?![а-яa-z0-9])/.test(t)?'no_answer':'new';
 const has=re=>re.test(t);
 if(has(/не\s+отказ\S*|не\s+отклонил\S*/))return 'review';
 const kpNo=has(/без\s+кп|кп\s+не\s+(?:нужн|надо|интерес)|не\s+(?:нужн\S*|над\S*|хот\S*|треб\S*|присыла\S*|отправля\S*|высыла\S*|направля\S*)\s+(?:кп|коммерч)/);
 const kpSent=has(/(?<![а-яa-z0-9])кп\s+(?:уже\s+)?(?:отправлен\S*|выслан\S*|высла[лн]\S*|направлен\S*|направил\S*|отправил\S*|ушл\S*|получен\S*|получил\S*)|(?:отправил\S*|выслал\S*|направил\S*|скинул\S*|отправлен\S*|выслан\S*|направлен\S*|получил\S*)\s+(?:уже\s+)?(?:им\s+|ей\s+|ему\s+)?(?:кп|коммерч)|ответ\S*\s+(?:по|на)\s+кп|(?:думают|рассматрива\S+|изучают)\s+(?:над\s+)?кп/);
 const proposal=!kpNo&&has(kpWord);
 const callback=has(/перезвон\S*|перезван\S*|перехзвон\S*|отзвон\S*|(?<![а-я])(?:позвонить|звонить|позвоните|звоните|звонок|звонка|звонку|созвон\S*|набрать|набрат\S*)(?![а-я])/)&&!has(/не\s+звони\S*/);
 const noAnswer=has(/не\s+(?:берут|берет|отвечают|отвечает|дозвон\S*|снимают|снимает)|недозвон\S*|нет\s+ответа|(?<![а-я])н\/д(?![а-я])|(?<![а-я])н\s?а(?![а-я])|сброс\S*|занято|автоответчик|недоступен|гудки/);
 const refused=has(/отказ\S*|отклонил\S*|не\s+звони\S*|не\s+беспоко\S*/);
 const irrelevant=has(/не\s*актуаль\S*|не\s*интерес\S*|не\s*нужд\S*|не\s*заинтерес\S*|не\s+нужн\S*|не\s+надо|не\s+хот\S*|не\s+(?:присыла\S*|отправля\S*)/)||kpNo;
 const hasCrm=(has(/(?:уже\s+)?(?:есть|имеется|стоит|установлена|внедрен\S*|использу\S+|работа\S+\s+в)\s+(?:своя\s+|свое\s+)?(?:crm|срм|црм|битрикс|амо)|(?:crm|срм|црм)\s+(?:уже\s+)?(?:есть|стоит|внедрена|установлена)/)&&!has(/нет\s+(?:crm|срм|црм)/))||has(/(?:уже\s+)?есть\s+(?:свое\s+)?решение|все\s+автоматизирован\S*/);
 const negative=refused||irrelevant||hasCrm,contrast=has(/(?:^|[\s,.;])(?:но|однако|а\s+вот)(?![а-я])|возможно|перспектив\S*|в\s+будущем|потом|позже/);
 // Уже отправленное КП: дальше нужен только звонок, если он назначен.
 if(kpSent&&!callback)return negative&&!contrast?(refused?'refused':hasCrm?'has_crm':'irrelevant'):'kp_sent';
 const positive=proposal?'proposal':callback?'callback':'';
 if(positive){
  if(negative&&!(contrast&&!refused))return 'review';
  return positive;
 }
 if(negative){
  if(hasCrm&&!refused&&!irrelevant)return 'has_crm';
  if(refused)return 'refused';
  if(irrelevant&&!hasCrm)return 'irrelevant';
  return hasCrm?'has_crm':'review';
 }
 if(noAnswer)return 'no_answer';
 return 'review';
}
// Колонка «Категория» / «Статус лида» в файле — готовый статус, он важнее текста комментария.
const categoryHeaders=['категория','статус лида','статус обработки','статус обзвона','результат','результат обзвона','статус звонка','группа','этап обработки'];
function classifyCategory(value){
 const raw=norm(value).replace(/ё/g,'е');if(!raw)return null;
 if(/не\s*обзвон|без\s+статуса|^нов(?:ый|ые|ая)$/.test(raw))return 'new';
 if(/требу\S*\s+проверк/.test(raw))return null;
 const g=classifyComment(raw);return g==='review'||g==='new'?null:g;
}
function importGroup(headers,row,map){
 const i=(headers||[]).findIndex((h,k)=>categoryHeaders.includes(norm(h))&&map?.[k]!=='stage');
 if(i>=0){const g=classifyCategory(row?.[i]);if(g)return g}
 return classifyComment(sourceCommentFrom(headers,row,map));
}
// Статус уже загруженного лида: сначала «Категория:» из заметок, потом комментарий.
function clientGroup(c){
 for(const n of c?.notes||[]){const m=/^(?:Категория|Статус лида)\s*:\s*(.+)$/i.exec(String(n).trim());if(m){const g=classifyCategory(m[1]);if(g)return g}}
 return classifyComment(c?.sourceComment||'');
}
function importComment(headers,row,map){return sourceCommentFrom(headers,row,map)}
function groupedCommit(s,u,headers,rows,map,opts,choices){
 if(!canImport(u,s))throw Error('Нет доступа к импорту');
 const checked=preview(s,headers,rows,map,opts),ready=checked.filter(r=>r.status==='ready');
 if(!ready.length)throw Error('Нет новых корректных лидов');
 if(ready.some(r=>!Object.hasOwn(commentGroups,choices[r.row])))throw Error('Проверьте группы всех новых лидов');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(opts.fileDate||''))throw Error('Укажите дату файла');
 const copy=JSON.parse(JSON.stringify(s)),pipe=copy.pipelines.find(p=>p.id===opts.pipelineId);
 // Reuse validation/deduplication, then route before publishing any changes.
 const batch=commit(copy,u,headers,rows,map,{...opts,destination:'base'}),clients=copy.clients.filter(c=>c.batchId===batch.id),groups=[];
 for(const key of Object.keys(commentGroups)){
  const members=clients.filter((c,i)=>choices[ready[i].row]===key);if(!members.length)continue;
  const active=false,stage=null;
  const group={...batch,id:M.uid(),importId:batch.id,group:key,fileDate:opts.fileDate,baseName:opts.name,name:opts.name+' · '+opts.fileDate+' · '+commentGroups[key],kind:'called',baseOnly:!active};groups.push(group);
  for(const c of members){c.batchId=group.id;c.commentGroup=key;c.inLeadBase=!active;c.baseKind='called';c.stageId=stage?.id||'';c.stage=stage?.name||'';c.stageHistory=stage?[{at:M.today(),stageId:stage.id}]:[];c.next=nextFor(key);}
 }
 copy.leadBatches=copy.leadBatches.filter(b=>b.id!==batch.id).concat(groups);
 s.clients=copy.clients;s.pipelines=copy.pipelines;s.leadBatches=copy.leadBatches;return groups;
}
function batchCandidates(s,u,batchId){return M.visibleClients(s,u).filter(c=>c.batchId===batchId&&c.inLeadBase)}
function promoteBatch(s,u,batchId,pipelineId,stageId){
 const b=s.leadBatches.find(b=>b.id===batchId);if(!b||b.groupedInto)throw Error('База не найдена');
 const clients=batchCandidates(s,u,batchId);if(!clients.length)throw Error('Все доступные контакты этой базы уже в воронке');
 const result=promote(s,u,clients.map(c=>c.id),pipelineId,stageId);
 const at=nowStamp(),progress=batchProgress(s,batchId);
 b.funnelLoads??=[];b.funnelLoads.push({at,by:u.id,pipelineId,stageId,count:result.length});
 b.lastFunnelAt=at;b.funnelSent=progress.sent;b.funnelTotal=progress.total;
 if(progress.total>0&&progress.left===0){b.archived=true;b.archivedAt=at;delete b.keepActive;b.archiveInfo=archiveSnapshot(s,b)}
 syncLeads(s);return result;
}
function archiveBatch(s,u,batchId){
 if(M.onProbation(u))throw Error('Новичку недоступны архив и удаление баз');
 const b=s.leadBatches.find(x=>x.id===batchId);if(!canTouchBatch(s,u,b))throw Error('База не найдена или недоступна');
 const progress=batchProgress(s,batchId);if(!progress.total||progress.left)throw Error('В архив уходит база, только когда в воронку перенесены все её контакты');
 b.archived=true;b.archivedAt=b.archivedAt||b.lastFunnelAt||nowStamp();b.funnelSent=progress.sent;b.funnelTotal=progress.total;delete b.keepActive;b.archiveInfo=archiveSnapshot(s,b);return b;
}
function restoreBatch(s,u,batchId,opts={}){
 if(M.onProbation(u))throw Error('Новичку недоступны архив и удаление баз');
 const b=s.leadBatches.find(x=>x.id===batchId);if(!canTouchBatch(s,u,b))throw Error('База не найдена или недоступна');
 if(!b.archived)throw Error('База не в архиве');
 const codes=Array.isArray(opts.returnCodes)?opts.returnCodes.filter(k=>Object.hasOwn(leadStatuses,k)):[];
 let returned=0;
 if(codes.length){
  if(!canImport(u,s))throw Error('Вернуть лиды на распределение может админ или РОП');
  const at=M.today();for(const c of M.visibleClients(s,u).filter(c=>c.batchId===b.id)){const st=leadStatus(s,c);if(st!=='work'&&st!=='base'&&codes.includes(st)){returnToBase(c,b.id,at,'Возврат из архива базы: снова в работу');returned++}}
 }
 b.archived=false;b.restoredAt=nowStamp();b.keepActive=true;b.returnedFromArchive=returned;syncLeads(s);return b;
}
function promote(s,u,ids,pipelineId,stageId){
 if(!M.has(s,u,'clients.edit')||!ids.length)throw Error('Выберите доступные контакты');
 const auto=stageId==='auto'||stageId==='';
 if(!s.pipelines.find(p=>p.id===pipelineId)?.stages.some(t=>t.id===stageId)&&!auto)throw Error('Выберите этап воронки');
 const clients=[...new Set(ids)].map(id=>s.clients.find(c=>c.id===id));
 if(clients.some(c=>!c||!c.inLeadBase||!M.canClient(s,u,c)))throw Error('Контакт недоступен или уже находится в воронке');
 const pipeline=s.pipelines.find(p=>p.id===pipelineId);
 for(const c of clients){attachSourceComment(c);const stage=auto?(stageForGroup(pipeline,baseStatus(c))||initialStage(pipeline)):null;M.moveClient(s,u,c.id,pipelineId,auto?stage.id:stageId);c.processedAt=M.today();c.processedBy=u.id}
 return clients;
}
// Ручная смена статуса и «Разложить по комментариям»: переносит лидов из базы в базу нужной группы.
// Карточки в воронке сдвигаются на этап нового статуса только если менеджер их не двигал.
function regroupBatch(s,u,batchId,choices){
 if(!canImport(u,s))throw Error('Менять статусы лидов может админ или РОП');
 const src=s.leadBatches.find(b=>b.id===batchId);if(!src||src.groupedInto||!src.group)throw Error('База не найдена или ещё не распределена по результатам');
 choices=choices||{};const clients=s.clients.filter(c=>c.batchId===batchId);
 if(clients.some(c=>choices[c.id]!==undefined&&!Object.hasOwn(commentGroups,choices[c.id])))throw Error('Проверьте группы лидов');
 const changes=clients.filter(c=>choices[c.id]&&choices[c.id]!==(c.commentGroup||src.group));
 if(!changes.length)throw Error('Ничего не изменилось: статусы лидов остались прежними');
 const at=M.today(),root=src.importId||src.id,date=src.fileDate||src.at,touched=new Set(),targets=new Map();
 const target=key=>{
  if(targets.has(key))return targets.get(key);
  let b=s.leadBatches.find(x=>!x.groupedInto&&x.group===key&&(x.importId||x.id)===root&&(x.fileDate||x.at)===date);
  if(!b){b={...src,id:M.uid(),group:key,importId:root,fileDate:date,baseName:src.baseName||src.name,name:(src.baseName||src.name)+' · '+date+' · '+commentGroups[key],kind:'called'};for(const k of ['archived','archivedAt','autoArchived','archiveInfo','funnelLoads','lastFunnelAt','funnelSent','funnelTotal','lastDistribution','keepActive','restoredAt','returnedFromArchive','groupedInto'])delete b[k];s.leadBatches.push(b)}
  targets.set(key,b);touched.add(b);return b;
 };
 let stagesMoved=0;
 for(const c of changes){
  const from=c.commentGroup||src.group,key=choices[c.id],dst=target(key),pipeline=s.pipelines.find(p=>p.id===c.pipelineId);
  if(!c.inLeadBase&&pipeline){
   const cur=M.stage(s,c),oldStage=stageForGroup(pipeline,from)||initialStage(pipeline),last=(c.stageHistory||[]).at(-1);
   const free=cur&&cur.kind==='open'&&cur.systemKey!=='cold'&&(untouchedInFunnel(s,c,pipeline)||(last?.auto&&cur.id===oldStage?.id));
   const to=stageForGroup(pipeline,key)||initialStage(pipeline);
   if(free&&to&&to.id!==cur.id){moveToStage(c,to,'Статус изменён: '+commentGroups[from]+' → '+commentGroups[key]);stagesMoved++}
  }else c.next=nextFor(key);
  c.originalBatchId??=src.importId||src.id;c.groupHistory??=[];c.groupHistory.push({at,from,to:key,by:u.id,batchId:src.id});
  c.batchId=dst.id;c.commentGroup=key;
 }
 touched.add(src);
 if(!s.clients.some(c=>c.batchId===src.id))src.groupedInto=[...targets.values()].map(b=>b.id);
 for(const b of touched){
  if(b.groupedInto)continue;const pr=batchProgress(s,b.id);
  if(b.archived&&pr.left>0){b.archived=false;delete b.archivedAt;delete b.autoArchived;delete b.archiveInfo}
  else if(b.archived)b.archiveInfo=archiveSnapshot(s,b);
 }
 syncLeads(s);
 return {moved:changes.length,stagesMoved,batches:[...targets.values()].map(b=>({id:b.id,group:b.group}))};
}
function groupExisting(s,u,batchId,choices,fileDate){
 if(!canImport(u,s))throw Error('Нет доступа к распределению базы');
 const batch=s.leadBatches.find(b=>b.id===batchId);if(!batch||batch.groupedInto)throw Error('База уже распределена или не найдена');
 const clients=s.clients.filter(c=>c.batchId===batchId);if(!clients.length)throw Error('В базе нет лидов');
 if(clients.some(c=>!Object.hasOwn(commentGroups,choices[c.id])))throw Error('Проверьте группы всех лидов');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(fileDate||''))throw Error('Укажите дату базы');
 const pipe=s.pipelines.find(p=>p.id===batch.pipelineId);if(!pipe)throw Error('Воронка базы не найдена');
 const groups=[];
 for(const key of Object.keys(commentGroups)){
  const members=clients.filter(c=>choices[c.id]===key);if(!members.length)continue;
  const active=false,stage=null;
  const group={...batch,id:M.uid(),importId:batch.importId||batch.id,group:key,fileDate,baseName:batch.baseName||batch.name,name:(batch.baseName||batch.name)+' · '+fileDate+' · '+commentGroups[key],kind:'called',baseOnly:!active};delete group.groupedInto;groups.push(group);
  for(const c of members){c.originalBatchId??=batch.id;c.batchId=group.id;c.commentGroup=key;c.inLeadBase=!active;c.baseKind='called';c.stageId=stage?.id||'';c.stage=stage?.name||'';c.stageHistory??=[];c.stageHistory.push({at:M.today(),stageId:c.stageId,reason:'Распределение по комментариям: '+commentGroups[key]});c.next=nextFor(key);}
 }
 batch.groupedInto=groups.map(b=>b.id);s.leadBatches.push(...groups);return groups;
}

// ===== Итог работы с лидом, архив распределённых баз, отбор и возврат в работу =====
const outcomes={client:'Клиент',not_reached:'Не дошли до сделки',proposal:'Отправлено КП',refused:'Отказ',other_solution:'Есть другое решение'};
const finalKinds=['won','done','lost'];
function wasOnProposal(s,c){const p=s.pipelines?.find(x=>x.id===c.pipelineId);if(!p)return false;const ids=new Set(p.stages.filter(t=>t.systemKey==='proposal_sent'||norm(t.name)==='отправлено кп').map(t=>t.id));return (c.stageHistory||[]).some(h=>ids.has(h.stageId))||!!c.kpSentAt||c.commentGroup==='kp_sent'}
// Итог по этапу воронки. null — сделка ещё в работе (или лид в базе). clear=false — итог только предположен, менеджеру нужно уточнить.
function autoOutcome(s,c){
 if(!c||c.inLeadBase)return null;const t=M.stage(s,c);if(!t||!finalKinds.includes(t.kind))return null;
 if(t.kind==='won'||t.kind==='done')return {code:'client',clear:true};
 const r=c.lossReason||'',kp=wasOnProposal(s,c);
 if(r==='other-vendor'||c.commentGroup==='has_crm'&&!r)return {code:'other_solution',clear:true};
 if(r==='no-answer'||r==='timing')return {code:kp?'proposal':'not_reached',clear:true};
 if(r==='price'||r==='no-need')return {code:'refused',clear:true};
 return {code:kp?'proposal':'refused',clear:false};
}
function lastOutcome(c){return c?.outcome||(c?.outcomeHistory||[]).at(-1)||null}
function syncClientOutcome(s,c){
 const auto=autoOutcome(s,c),cur=c.outcome;
 if(!auto){if(cur){c.outcomeHistory??=[];c.outcomeHistory.push({...cur,closedAt:M.today()});delete c.outcome}return}
 if(cur&&cur.stageId===c.stageId&&(!cur.auto||cur.code===auto.code&&!!cur.needsReview===!auto.clear))return;
 if(cur&&cur.stageId===c.stageId&&!cur.auto)return;
 const keep=cur?{summary:cur.summary||'',folder:cur.folder||''}:{summary:'',folder:''};
 if(cur&&cur.code!==auto.code){c.outcomeHistory??=[];c.outcomeHistory.push({...cur,closedAt:M.today()})}
 c.outcome={code:auto.code,auto:true,needsReview:!auto.clear,stageId:c.stageId,at:cur&&cur.stageId===c.stageId?cur.at:M.today(),...keep};
}
function archiveSnapshot(s,b){
 const cs=(s.clients||[]).filter(c=>c.batchId===b.id),by=new Map();
 for(const c of cs){const k=c.ownerId||'';by.set(k,(by.get(k)||0)+1)}
 const dates=cs.map(c=>c.assignedAt||'').filter(Boolean).sort(),moved=cs.map(c=>c.processedAt||'').filter(Boolean).sort();
 return {at:b.archivedAt||nowStamp(),distributedAt:b.lastDistribution?.at||dates.at(-1)||String(b.lastFunnelAt||b.funnelLoads?.at(-1)?.at||'').slice(0,10)||moved.at(-1)||M.today(),baseName:b.baseName||b.name,total:cs.length,managers:[...by].map(([id,count])=>({id,name:id?(s.users||[]).find(x=>x.id===id)?.name||id:'',count}))};
}
// Вызывается при каждом сохранении: ставит итоги по этапам и уносит в архив базы, все лиды которых уже в воронке.
function syncLeads(s){
 if(!s||!Array.isArray(s.clients)||!Array.isArray(s.pipelines))return s;
 for(const c of s.clients)syncClientOutcome(s,c);
 for(const b of s.leadBatches||[]){
  if(b.groupedInto||b.archived||b.keepActive)continue;
  const pr=batchProgress(s,b.id);
  // Сама в архив уходит только база, где каждый лид уже в воронке и у каждого есть менеджер.
  if(pr.total>0&&pr.left===0&&s.clients.filter(c=>c.batchId===b.id).every(c=>c.ownerId)){b.archived=true;b.autoArchived=true;b.archivedAt=b.lastFunnelAt||b.funnelLoads?.at(-1)?.at||nowStamp();b.funnelSent=pr.sent;b.funnelTotal=pr.total;b.archiveInfo=archiveSnapshot(s,b)}
 }
 return s;
}
// Ручной итог из карточки (менеджер выбирает или поправляет).
function setOutcome(s,u,clientId,data){
 const c=s.clients.find(x=>x.id===clientId);if(!c||!M.canClient(s,u,c)||!M.has(s,u,'clients.edit'))throw Error('Клиент недоступен');
 if(!Object.hasOwn(outcomes,data.code))throw Error('Выберите итог');
 const folder=String(data.folder||'').trim();if(folder&&!/^https?:\/\/\S+$/i.test(folder))throw Error('Ссылка на папку должна начинаться с http:// или https://');
 const amount=String(data.amount??'').replace(/[\s₽]/g,'').replace(',','.');if(amount&&(!Number.isFinite(+amount)||+amount<0))throw Error('Некорректная сумма');
 if(data.project&&!M.canProject(s,u,data.project))throw Error('Проект недоступен');
 if(data.project!==undefined)c.project=data.project||'';if(amount!=='')c.amount=+amount;
 const prev=c.outcome;if(prev&&prev.code!==data.code){c.outcomeHistory??=[];c.outcomeHistory.push({...prev,closedAt:M.today()})}
 c.outcome={code:data.code,auto:false,needsReview:false,stageId:c.inLeadBase?'':c.stageId||'',at:M.today(),by:u.id,summary:String(data.summary||'').trim().slice(0,2000),folder};
 return c.outcome;
}
// Статус лида для фильтра.
function leadStatus(s,c){
 if(c.inLeadBase)return 'base';const t=M.stage(s,c);if(!t||!finalKinds.includes(t.kind))return 'work';
 return c.outcome?.code||'closed';
}
const leadStatuses={base:'В базе лидов',work:'В воронке, в работе',...outcomes,closed:'Закрыто, итог не указан'};
function leadDate(c){return String(c.outcome?.at||(c.stageHistory||[]).at(-1)?.at||c.assignedAt||c.createdAt||'').slice(0,10)}
function filterLeads(s,u,f={}){
 const q=norm(f.search||'');
 return M.visibleClients(s,u).filter(c=>{
  if(f.status){const st=leadStatus(s,c);if(f.status==='final'){if(['base','work'].includes(st))return false}else if(f.status==='previous'){if(lastOutcome(c)?.code!==f.previous)return false}else if(st!==f.status)return false}
  if(f.ownerId!==undefined&&f.ownerId!==''&&(c.ownerId||'none')!==f.ownerId)return false;
  if(f.batchId){const ids=[c.batchId,...(c.batchHistory||[]).map(h=>h.batchId)];if(f.batchId==='none'?c.batchId:!ids.includes(f.batchId))return false}
  const d=leadDate(c);if(f.from&&(!d||d<f.from))return false;if(f.to&&(!d||d>f.to))return false;
  if(q&&!norm([c.name,c.company,c.phone,c.email].join(' ')).includes(q))return false;
  return true;
 });
}
function exportTable(s,clients){
 const headers=['Имя','Компания','Телефон','Все телефоны','Email','Соцсети','Статус','Итог','Итог проставлен','Этап','Менеджер','База лидов','Проект','Сумма сделки','Что сделали','Папка проекта','Комментарий из базы','Источник','Дата'];
 const rows=clients.map(c=>{const o=lastOutcome(c),p=c.project?(s.projects||[]).find(x=>x.id===c.project):null,b=(s.leadBatches||[]).find(x=>x.id===c.batchId);
  return [c.name||'',c.company||'',c.phone||'',(c.phones||[]).join('; '),(c.emails&&c.emails.length?c.emails:[c.email].filter(Boolean)).join('; '),String(c.socials||'').replace(/\n/g,'; '),leadStatuses[leadStatus(s,c)]||'',o?outcomes[o.code]||'':'',o?(o.auto?'автоматически':'вручную')+(c.outcome?'':' (прошлый итог)'):'',M.stage(s,c)?.name||(c.inLeadBase?'База лидов':''),(s.users||[]).find(x=>x.id===c.ownerId)?.name||'',b?(b.baseName||b.name):'',p?.title||'',Number(c.amount)||0,o?.summary||'',o?.folder||'',c.sourceComment||'',c.source||'',leadDate(c)]});
 return {headers,rows};
}
function returnToBase(c,batchId,at,reason){
 if(c.batchId&&c.batchId!==batchId){c.batchHistory??=[];c.batchHistory.push({batchId:c.batchId,at})}
 c.batchId=batchId;c.inLeadBase=true;c.stageId='';c.stage='';c.ownerId='';delete c.assignedAt;c.reactivatedAt=at;c.stageHistory??=[];c.stageHistory.push({at,stageId:'',reason});c.next='Повторный контакт';
}
// Отобранные лиды — в новую активную базу для распределения. Лиды с открытой сделкой не трогаем.
function reactivate(s,u,ids,opts={}){
 if(!canImport(u,s))throw Error('Вернуть лиды в работу может админ или РОП');
 const visible=new Set(M.visibleClients(s,u).map(c=>c.id)),list=[...new Set(ids||[])].map(id=>s.clients.find(c=>c.id===id)).filter(c=>c&&visible.has(c.id));
 const ok=list.filter(c=>leadStatus(s,c)!=='work'),skipped=list.length-ok.length;
 if(!ok.length)throw Error('Нечего возвращать: у выбранных лидов сделки ещё в работе');
 const at=M.today(),pipelineId=opts.pipelineId&&s.pipelines.some(p=>p.id===opts.pipelineId)?opts.pipelineId:(ok.find(c=>c.pipelineId)?.pipelineId||s.pipelines[0]?.id||'');
 const name=String(opts.name||'').trim()||'Повторная работа · '+at;
 const batch={id:M.uid(),name,baseName:name,pipelineId,ingress:'reactivate',kind:'called',source:'Повторная работа',file:'',at,fileDate:at,createdBy:u.id,skipped,baseOnly:true,sourceBatches:[...new Set(ok.map(c=>c.batchId).filter(Boolean))]};
 s.leadBatches.push(batch);
 for(const c of ok)returnToBase(c,batch.id,at,'Возврат в базу лидов для повторной работы');
 syncLeads(s);return {batch,count:ok.length,skipped};
}
const api={outcomes,autoOutcome,lastOutcome,syncLeads,setOutcome,leadStatus,leadStatuses,leadDate,filterLeads,exportTable,reactivate,archiveSnapshot,isCallDateHeader,guessField,findPhones,findEmails,detectContinuation,mergeContinuation,batchCandidates,batchProgress,archiveBatch,restoreBatch,promoteBatch,promote,groupExisting,regroupBatch,importGroup,clientGroup,classifyCategory,groupStageKeys,statusStages,ensureStatusStages,migrateStatusStages,stageForGroup,baseStatus,initialStage,commentGroups,classifyComment,importComment,groupedCommit,manualStage,migrateCold,ensureColdStage,ensureProposalStage,acceptIntegrationDeals,ingestIntegration,socialLinks,socialLines,socialFields,categories,fields,isSales,canImport,upgrade,mapping,preview,commit,distribution,distribute,phone,isCommentHeader,sourceCommentFrom,excelValue,excelNote,sheetBounds,withCellNotes,deriveSourceComment};if(typeof module!=='undefined')module.exports=api;root.LeadModel=api;
})(globalThis);
