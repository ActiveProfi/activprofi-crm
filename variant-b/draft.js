(function(root){
// Черновик формы живёт только в браузере. Пароль сюда не попадает.
function draftKey(userId, form){
  return 'activprofi-draft:'+String(userId||'')+':'+String(form||'');
}
function isSecret(name){
  return /password|passwd|secret|token/i.test(String(name||''));
}
function scrubDraft(values){
  const out={};
  if(!values||typeof values!=='object')return out;
  for(const [key,value] of Object.entries(values)){
    if(!key||isSecret(key)||String(key).startsWith('staff'))continue;
    if(Array.isArray(value))out[key]=value.map(item=>String(item??'')).filter(Boolean);
    else if(value!=null)out[key]=String(value);
  }
  return out;
}
function draftIsEmpty(values){
  return !Object.values(values||{}).some(value=>Array.isArray(value)?value.length>0:String(value).trim()!=='');
}

const fields=new Map([
  ['client','name company phone email socials amount source dealDate description clientTask kpVariants kpLink callAt statusNote pipelineId ownerId project'],
  ['project','title client description kpManagerComment start due budget leaderId pmId members'],
  ['task','projectId title start due estimate remaining type assigneeId reviewerId peerId status description']
].map(([type,names])=>[type,new Set(names.split(' '))]));
function allowed(form){
  const match=/^(client|project|task):.+$/s.exec(form);
  return match&&fields.get(match[1]);
}
function filtered(form,values){
  const keys=allowed(form);
  return scrubDraft(Object.fromEntries(Object.entries(values||{}).filter(([key])=>keys?.has(key))));
}
// Ключ допускает двоеточия внутри обоих ID. Границу подтверждает сохранённая форма.
function ownsDraft(raw,userId,form){
  if(raw===null)return true;
  let stored;
  try{stored=JSON.parse(raw)?.form}catch{}
  if(typeof stored==='string')return stored===form;
  // Повреждённую запись без формы можно убрать только при единственной границе.
  const boundaries=(userId+':'+form).match(/:(?:client|project|task)(?=:)/g);
  return boundaries?.length===1;
}
function rememberDraft(storage,userId,form,values,generation){
  if(generation!==undefined&&!current(storage,userId,generation))return null;
  if(!storage||!userId||!allowed(form))return null;
  const clean=filtered(form,values);
  if(draftIsEmpty(clean)){forgetDraft(storage,userId,form);return null}
  const record={form,values:clean,at:new Date().toISOString()};
  const key=draftKey(userId,form),raw=JSON.stringify(record);
  try{
    if(!ownsDraft(storage.getItem(key),userId,form))return null;
    storage.setItem(key,raw);
    if(generation!==undefined&&!current(storage,userId,generation)){
      if(storage.getItem(key)===raw)storage.removeItem(key);
      return null;
    }
    return record;
  }catch{return null}
}
function readDraft(storage,userId,form){
  if(!storage||!userId||!allowed(form))return null;
  const key=draftKey(userId,form);
  let raw,data;
  try{raw=storage.getItem(key)}catch{return null}
  if(raw===null||!ownsDraft(raw,userId,form))return null;
  try{data=JSON.parse(raw)}catch{}
  const at=Date.parse(data?.at),age=Date.now()-at;
  if(data?.form===form&&age>=0&&age<7*86400000&&new Date(at).toISOString()===data.at){
    const values=filtered(form,data.values);
    if(!draftIsEmpty(values)){
      const record={form,values,at:data.at};
      const clean=JSON.stringify(record);
      if(clean!==raw){
        try{
          const generation=storage.getItem(generationKey(userId));
          if(storage.getItem(key)===raw)storage.setItem(key,clean);
          if(generation!==storage.getItem(generationKey(userId))&&storage.getItem(key)===clean)storage.removeItem(key);
        }catch{}
      }
      return record;
    }
  }
  forgetDraft(storage,userId,form,raw);
  return null;
}
function forgetDraft(storage,userId,form,expected){
  if(!storage||!userId||!allowed(form))return;
  try{
    const key=draftKey(userId,form),raw=storage.getItem(key);
    if((expected!==undefined&&raw!==expected)||!ownsDraft(raw,userId,form))return;
    storage.removeItem(key);
    const marker='activprofi-draft-return:'+userId;
    if(storage?.getItem(marker)===form)storage.removeItem(marker);
  }catch{}
}
// Общая метка переживает перезагрузку. Выход аннулирует её и для спящих вкладок.
function generationKey(id){return 'activprofi-draft-generation:'+id}
function begin(storage,id){
  if(!id||!storage)return null;
  try{
    const key=generationKey(id);
    if(!storage.getItem(key))storage.setItem(key,Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'));
    return storage.getItem(key);
  }catch{return null}
}
function current(storage,id,generation){
  try{return !!generation&&storage?.getItem(generationKey(id))===generation}catch{return false}
}
function sweep(storage,id,logout=false){
  if(!storage||!id)return;
  const prefix=draftKey(id,'');
  try{
    if(logout)storage.removeItem(generationKey(id));
    const keys=Array.from({length:storage.length},(_,i)=>storage.key(i));
    for(const key of keys){
      if(!key?.startsWith(prefix))continue;
      const form=key.slice(prefix.length);
      if(!allowed(form))continue;
      if(logout)forgetDraft(storage,id,form);
      else readDraft(storage,id,form);
    }
    if(logout)storage.removeItem('activprofi-draft-return:'+id);
  }catch{}
}
const api={draftKey,isSecret,scrubDraft,draftIsEmpty,rememberDraft,readDraft,forgetDraft,begin,current,generationKey,sweep};
if(typeof module!=='undefined')module.exports=api;
root.CRMDraft=api;
})(globalThis);
