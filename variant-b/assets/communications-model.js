(function(root){
const M=root.CRMModel||(typeof require==='function'?require('../model.js'):null);
function upgrade(s){s.communications??=[];s.voiceCampaigns??=[];return s}
function allowed(s,u,type,id){if(type==='client')return M.has(s,u,'comm.client')&&M.canClient(s,u,s.clients.find(c=>c.id===id)||{});return type==='project'&&M.has(s,u,'comm.project')&&M.canProject(s,u,id)}
function meetingUrl(provider, value) {
  if (typeof value !== 'string') return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname;
  if (provider === 'zoom' && (host === 'zoom.us' || host.endsWith('.zoom.us'))) return url;
  if (provider === 'telemost' && ['telemost.yandex.ru','telemost.yandex.com','telemost.360.yandex.ru'].includes(host)) return url;
  return null;
}

function sameMeetingUrl(provider, left, right) {
  const url = meetingUrl(provider, left);
  return !!url && url.href === meetingUrl(provider, right)?.href;
}

function validMeeting(item) {
  const empty = item.link == null || item.link === '';
  if (item.kind !== 'meeting') return empty;
  return ['zoom','telemost'].includes(item.provider) && (empty || !!meetingUrl(item.provider, item.link));
}

function prepare(s,u,input){if(!allowed(s,u,input.entityType,input.entityId))throw Error('Нет доступа к коммуникации');if(!['call','meeting'].includes(input.kind))throw Error('Неизвестный тип');const c=s.clients.find(c=>c.id===input.entityId);if(input.kind==='call'){if(!input.phone||input.phone.replace(/\D/g,'').length<10)throw Error('Нужен телефон для звонка');if(input.entityType==='client'&&input.phone!==c.phone)throw Error('Выберите телефон из карточки клиента')}
if (!input.title?.trim()) throw Error('Укажите тему');
if (!validMeeting(input)) throw Error('Проверьте сервис и HTTPS-ссылку встречи');
const record={...input,id:M.uid(),createdBy:u.id,createdAt:new Date().toISOString(),status:input.link?'Ссылка сохранена':'Подготовлено · сервис не подключён',provider:input.kind==='call'?'sipuni':input.provider};s.communications.push(record);return record}
function candidates(s,u,pipelineId){if(!M.has(s,u,'voice.manage'))throw Error('Обзвон доступен отделу продаж');return M.visibleClients(s,u).filter(c=>c.pipelineId===pipelineId&&M.stage(s,c)?.systemKey==='cold')}
function voicePreview(s,u,pipelineId){const leads=candidates(s,u,pipelineId),busy=new Set(s.voiceCampaigns.filter(c=>['draft','queued','running','paused'].includes(c.status)).flatMap(c=>c.clientIds));const eligible=[],skipped=[];for(const c of leads){let reason=!c.ownerId?'Не назначен менеджер':c.doNotCall?'Запрет на звонки':!c.phone||c.phone.replace(/\D/g,'').length<10?'Нет корректного телефона':busy.has(c.id)?'Уже включён в кампанию':'';if(reason)skipped.push({id:c.id,name:c.name,reason});else eligible.push(c)}return {eligible,skipped}}
function prepareCampaign(s,u,input){const p=voicePreview(s,u,input.pipelineId);if(!p.eligible.length)throw Error('Нет доступных холодных лидов с телефоном');if(!input.title?.trim()||!input.script?.trim())throw Error('Укажите название и сценарий');const ids=[...new Set(input.clientIds||[])];if(!ids.length||ids.some(id=>!p.eligible.some(c=>c.id===id)))throw Error('Список лидов изменился или содержит недоступные контакты');const c={id:M.uid(),ownerId:u.id,pipelineId:input.pipelineId,title:input.title.trim(),script:input.script.trim(),clientIds:ids,status:'draft',timezone:'Asia/Vladivostok',createdAt:new Date().toISOString(),provider:'not-connected'};s.voiceCampaigns.push(c);return c}
function cancelCampaign(s,u,id){const c=s.voiceCampaigns.find(c=>c.id===id);if(!c||!(c.ownerId===u.id||M.has(s,u,'clients.all')))throw Error('Нет доступа');if(c.status!=='draft')throw Error('Можно отменить только черновик');c.status='cancelled'}
const api={meetingUrl,sameMeetingUrl,validMeeting,upgrade,allowed,prepare,voicePreview,prepareCampaign,cancelCampaign};if(typeof module!=='undefined')module.exports=api;root.Communications=api;
})(globalThis);
