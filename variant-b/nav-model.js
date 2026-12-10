// История экранов CRM: чистая логика без DOM, чтобы её можно было проверять тестами.
// Снимок экрана — обычный объект с полями page, projectId, projectTab, selected, leadCategory, leadBatchId и фильтрами.
(function(root){
// Поля, смена которых считается переходом на другой экран (новая запись в истории).
function screenKey(s){
 const p=s.page||'overview';
 if(p==='project')return ['project',s.projectId||'',s.projectTab||'',s.docTask||''].join('|');
 if(p==='project-roadmap')return ['project-roadmap',s.projectId||''].join('|');
 if(p==='team-chat')return ['team-chat',s.projectId||''].join('|');
 if(p==='leads')return ['leads',s.leadCategory||'',s.leadBatchId||''].join('|');
 if(p==='clients')return ['clients',s.selected||''].join('|');
 if(p==='inbox')return ['inbox',s.inboxId||''].join('|');
 if(p==='telegram')return ['telegram',s.telegramChatId||''].join('|');
 return p;
}
// Поля-фильтры: их смена не создаёт новую запись, а обновляет текущую.
const filterFields=['search','filterStage','taskProject','taskStatus','reportProject','reportFrom','reportTo','pipeId','leadPage','inboxSearch','inboxUnread','mailingStage','mailingBatch','mailingSource','mailingOwner','mailingLoss'];
function sameFilters(a,b){return filterFields.every(k=>String(a?.[k]??'')===String(b?.[k]??''))}
// Что делать с историей после отрисовки: 'push' — новый экран, 'replace' — тот же экран или поменялись только фильтры.
function decide(prev,next){
 if(!prev)return 'replace';
 if(screenKey(prev)===screenKey(next))return 'replace';
 // Поиск или фильтр на странице может сам поменять выбранную карточку — это не переход.
 if(!sameFilters(prev,next)&&prev.page===next.page)return 'replace';
 return 'push';
}
// Экран вложенный, если на нём нужна кнопка «← Назад».
function isNested(s,drill){
 const p=s.page;
 if(p==='project'||p==='project-roadmap'||p==='team-chat')return true;
 if(p==='leads')return !!s.leadBatchId;
 if(p==='clients')return !!drill;
 return false;
}
// Куда вести «← Назад», если истории нет (страница открыта по ссылке или обновлена). Возвращает поля для подстановки.
function parentOf(s,client){
 const p=s.page;
 if(p==='project')return {page:'projects',docTask:''};
 if(p==='project-roadmap')return {page:'roadmap'};
 if(p==='team-chat')return {page:'overview'};
 if(p==='leads'&&s.leadBatchId)return {leadBatchId:''};
 if(p==='clients'){if(client?.batchId&&client.inLeadBase!==false)return {page:'leads',leadBatchId:client.batchId};return {page:'overview'}}
 return {page:'overview'};
}
const enc=v=>encodeURIComponent(String(v));
function hashFor(s){
 const p=s.page||'overview';
 if(p==='project')return '#project/'+enc(s.projectId||'')+(s.projectTab&&s.projectTab!=='dashboard'?'/'+enc(s.projectTab):'');
 if(p==='project-roadmap')return '#project-roadmap/'+enc(s.projectId||'');
 if(p==='team-chat')return '#team-chat/'+enc(s.projectId||'');
 if(p==='leads')return '#leads'+(s.leadBatchId?'/'+enc(s.leadBatchId):'');
 if(p==='clients')return '#clients'+(s.selected?'/'+enc(s.selected):'');
 return '#'+p;
}
function parseHash(h){
 const parts=String(h||'').replace(/^#/,'').split('/').filter(Boolean).map(x=>{try{return decodeURIComponent(x)}catch{return x}});
 if(!parts.length)return null;
 const [page,a,b]=parts,out={page};
 if(page==='project'){out.projectId=a||'';if(b)out.projectTab=b}
 else if(page==='project-roadmap')out.projectId=a||'';
 else if(page==='team-chat')out.projectId=a||'';
 else if(page==='leads'&&a)out.leadBatchId=a;
 else if(page==='clients'&&a)out.selected=a;
 return out;
}
const api={screenKey,filterFields,sameFilters,decide,isNested,parentOf,hashFor,parseHash};
if(typeof module!=='undefined')module.exports=api;root.NavModel=api;
})(globalThis);
