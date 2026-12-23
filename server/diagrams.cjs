const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const sax = require('./vendor/sax/lib/sax.js');
const {HttpError} = require('./errors.cjs');
const meetings = require('./telemost-materials.cjs');
const {generate} = require('./diagram-layout.cjs');

const digest = text => createHash('sha256').update(text).digest('hex');
// Temporary copies never enter SQLite, logs, localStorage or the workspace.
const drafts=new WeakMap();
function recovery(db,user,id,client,version){
  if(!drafts.has(db))drafts.set(db,new Map());
  const cache=drafts.get(db);
  const key=JSON.stringify([user.sessionHash,user.id,id,client,version]);
  function drop(){
    clearTimeout(cache.get(key)?.timer);
    cache.delete(key);
  }
  return {
    read:()=>cache.get(key)?.xml,
    drop,
    put(xml){
      if(!user.sessionHash)throw new HttpError(403,'Нужна активная сессия');
      if(!cache.has(key)&&cache.size>=64)throw new HttpError(429,'Скачайте копию перед выходом.');
      drop();
      cache.set(key,{xml,timer:setTimeout(drop,30*60*1000).unref()});
    }
  };
}
const pending = new WeakMap();
const conflict = () => { throw new HttpError(409, 'Данные изменились. Откройте материалы заново.'); };

function asset(url, res) {
  const name = url.slice('/drawio/'.length);
  const mime = {html:'text/html', js:'text/javascript', css:'text/css', txt:'text/plain', png:'image/png',
    gif:'image/gif', svg:'image/svg+xml', xml:'application/xml', woff2:'font/woff2'};
  const type = mime[name.split('.').pop()];
  const file = path.join(__dirname, 'drawio', name);
  if (!type || !/^[a-zA-Z0-9_./-]+$/.test(name) || name.includes('..') || !fs.statSync(file,{throwIfNoEntry:false})?.isFile())
    throw new HttpError(404, 'Нет ресурса');
  res.writeHead(200, {'Content-Type':type, 'Access-Control-Allow-Origin':'null',
    'Cache-Control':'no-cache', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
    'Content-Security-Policy':"sandbox allow-scripts allow-modals; default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src data: blob: 'self'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'self'; form-action 'none'; base-uri 'none'"});
  res.end(fs.readFileSync(file));
}

// Only ordinary, uncompressed graph pages. Never serve imported markup as HTML.
function validate(xml) {
  const fail = () => {throw new HttpError(422, 'Нужен корректный несжатый .drawio до 2 МБ без ссылок, изображений и внешних ресурсов.');};
  if (typeof xml !== 'string' || Buffer.byteLength(xml)>2097152 || /<!|[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(xml)) fail();
  const parser = sax.parser(true,{strictEntities:true});
  const stack = [];
  let pages=0, roots=0, cells=0, ids, links, graphs, layers;
  parser.ontext = t => {if(t.trim()) fail();};
  parser.onprocessinginstruction = t => {if(t.name!=='xml') fail();};
  parser.onopentag = ({name,attributes:a}) => {
    const parent=stack.at(-1);
    if (!parent && (name!=='mxfile'||++roots>1)) fail();
    if (parent==='mxfile' && name!=='diagram') fail();
    if (name==='diagram') {
      if(parent!=='mxfile'||++pages>40) fail();
      ids=new Set(); links=[]; graphs=0; layers=0;
    }
    if(name==='mxGraphModel'&&++graphs>1||name==='root'&&++layers>1) fail();
    if(name==='mxGraphModel'&&parent!=='diagram'||name==='root'&&parent!=='mxGraphModel'||
      name==='mxCell'&&parent!=='root') fail();
    if(parent==='diagram'&&name!=='mxGraphModel'||parent==='mxGraphModel'&&name!=='root') fail();
    if(!/^(mxfile|diagram|mxGraphModel|root|mxCell|mxGeometry|mxPoint|mxRectangle|Array)$/.test(name)||stack.length>15) fail();
    for(const [k,v] of Object.entries(a)){
      if(/^(link|href|src|on\w+|image|__proto__)$/i.test(k)||/(?:https?:|javascript:|data:|file:|image=|url\s*\(|<\s*\/?(?:a\b|img|script|iframe|style|svg|object|video|audio|form|input|link|embed))/i.test(v)) fail();
      if(['x','y','width','height'].includes(k)&&!(Math.abs(Number(v))<=100000)) fail();
    }
    if(name==='mxCell'){
      if(++cells>6000||!a.id||ids.has(a.id)) fail();
      ids.add(a.id);
      for(const key of ['source','target','parent']) if(a[key]) links.push(a[key]);
    }
    stack.push(name);
  };
  parser.onclosetag = name => {
    stack.pop();
    if(name==='diagram'&&(ids.size<3||links.some(id=>!ids.has(id)))) fail();
  };
  try { parser.write(xml).close(); } catch { fail(); }
  if(!pages) fail();
  return xml;
}

async function handle(db,cfg,actor,id,input) {
  const {action='read',version,latest}=input;
  if(version!=null&&(!Number.isSafeInteger(version)||version<1))throw new HttpError(400,'Проверьте версию');
  const edit=action!=='read';
  const user=actor();
  const {row,canEdit}=meetings.access(db,user,id,edit);
  const args=[id,row.client];
  const where=' WHERE meeting=? AND client=?';
  const history=()=>db.all('SELECT version,origin,status,created,author,changed_by,changed_at,model,source_hash FROM meeting_diagrams'+where+' ORDER BY version DESC',...args);
  const hash=digest(row.analysis);
  function result(v){
    const versions=history().map(({source_hash,...item})=>({...item,stale:source_hash!==hash}));
    const selected=v??versions[0]?.version;
    const xml=selected?db.get('SELECT xml FROM meeting_diagrams'+where+' AND version=?',...args,selected)?.xml:null;
    if(selected&&!xml) conflict();
    const log=selected?db.all('SELECT previous,status,actor,changed FROM diagram_status_log WHERE meeting=? AND version=? ORDER BY id DESC',id,selected):[];
    const recoverable=canEdit?versions.filter(v=>recovery(db,user,id,row.client,v.version).read()).map(v=>v.version):[];
    return {versions,selected,xml,model:cfg.diagramModel,canEdit,log,recoverable};
  }
  if(!edit) return result(version);
  const copy=recovery(db,user,id,row.client,version);
  if(['backup','recover','discard'].includes(action)){
    if(!history().some(v=>v.version===version))conflict();
    if(action==='backup')copy.put(validate(input.xml));
    if(action==='discard')copy.drop();
    if(action==='recover'&&!copy.read())throw new HttpError(404,'Срок хранения копии истёк.');
    return action==='recover'?{xml:copy.read()}:{ok:true};
  }
  const check=()=>{
    const current=actor();
    if(current.id!==user.id) conflict();
    const now=meetings.access(db,current,id,true).row;
    if(now.client!==row.client||now.version!==row.version||now.analysis!==row.analysis||
      (history()[0]?.version??0)!==latest) conflict();
  };
  check();
  if(action==='status'){
    if(!version||!['draft','review','approved'].includes(input.previous)||!['draft','review','approved'].includes(input.status)) throw new HttpError(400,'Неизвестный статус');
    return db.transaction(()=>{
      check();
      if(!db.run('UPDATE meeting_diagrams SET status=?,changed_by=?,changed_at=?'+where+' AND version=? AND status=?',
        input.status,user.id,new Date().toISOString(),...args,version,input.previous).changes) conflict();
      db.run('INSERT INTO diagram_status_log(meeting,version,previous,status,actor,changed) VALUES(?,?,?,?,?,?)',
        id,version,input.previous,input.status,user.id,new Date().toISOString());
      return result(version);
    });
  }
  let xml=input.xml,model='',source=hash;
  if(action==='generate'){
    if(input.consent!==true||!row.analysis.trim()||input.analysisVersion!==row.version) throw new HttpError(409,'Сохраните анализ и подтвердите отправку его текста в VseGPT.');
    if(!cfg.vseGptApiKey||cfg.vseGptBaseUrl!=='https://api.vsegpt.ru/v1'||!cfg.diagramModel) throw new HttpError(422,'Проверьте настройки CRM06_MODEL и VseGPT.');
    if(!pending.has(db))pending.set(db,new Set());
    const jobs=pending.get(db);
    if(jobs.has(id)) throw new HttpError(409,'Схема уже создаётся.');
    jobs.add(id);
    model=cfg.diagramModel;
    try {
      const context=input.context??'';
      if(typeof context!=='string'||context.length>8000)throw new HttpError(400,'Дополнение не должно превышать 8000 символов.');
      const source=context.trim()?row.analysis+'\nДополнение менеджера и выбранные фрагменты встречи\n'+context:row.analysis;
      xml=await generate(source,messages=>{
        check();
        return meetings.callVseGpt({...cfg,vseGptModel:model},messages,32768);
      });
    } finally { jobs.delete(id); }
  } else if(action==='edit'){
    source=history().find(x=>x.version===version)?.source_hash;
    if(!source) conflict();
  } else if(action!=='import') throw new HttpError(400,'Неизвестное действие');
  validate(xml);
  const saved=db.transaction(()=>{
    check();
    db.run('INSERT INTO meeting_diagrams(meeting,version,client,xml,source_hash,model,origin,author,created) VALUES(?,?,?,?,?,?,?,?,?)',
      id,latest+1,row.client,xml,source,model,action,user.id,new Date().toISOString());
    return result(latest+1);
  });
  if(action==='edit'){
    copy.drop();
    saved.recoverable=saved.recoverable.filter(v=>v!==version);
  }
  return saved;
}
module.exports={handle,asset,validate};
