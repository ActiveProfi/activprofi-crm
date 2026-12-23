const test=require('node:test');
const assert=require('node:assert/strict');
const {openDatabase,migrate}=require('./db.cjs');
const meetings=require('./telemost-materials.cjs');
const {handle,validate}=require('./diagrams.cjs');
const {render,parse}=require('./diagram-layout.cjs');
const source='Отдел передаёт заявку в сервис';

const flow={from:'a',to:'b',data:'Заявка',status:'fact',basis:source};
const report={title:'А & Б',goal:'Обработать заявки',mvp:[],limits:[],questions:['Кто отвечает?'],future:[],
  nodes:[{id:'a',name:'Отдел',type:'person',status:'fact'},{id:'b',name:'Сервис',type:'solution',status:'idea'}],
  links:[flow],integrations:[flow],processes:[{name:'Обработка',steps:[
    {id:'1',role:'Отдел',action:'Отправить заявку',status:'fact',next:[{to:'2',when:''}]},
    {id:'2',role:'Сервис',action:'Заявка получена',status:'hypothesis',next:[]}
  ]}]};
let xml;
test.before(async()=>{xml=await render(report);});
test('CRM06: sources, deduplication, separate pages and pagination',async()=>{
  const text=JSON.stringify({...report,links:[flow,flow]});
  assert.equal(parse(text,source).links.length,1);
  assert.throws(()=>parse(text,'Нет сведений'),{status:422});
  assert.throws(()=>parse('{}',source),{status:422});
  const large=validate(await render({...report,integrations:Array(80).fill(flow)}));
  assert.ok(large.includes('Интеграции · 2'));
  assert.ok(large.includes('А &amp; Б'));
  assert.ok(large.includes('MVP и вопросы'));
  assert.ok(large.includes('Процесс 1'));
});
test('CRM06: reject unreachable results, dangling references and nonterminating loops',()=>{
  for(const id of ['1','absent']){
    const a=structuredClone(report);
    a.processes[0].steps[0].next[0].to=id;
    assert.throws(()=>parse(JSON.stringify(a),source),{status:422});
  }
  const a=structuredClone(report);
  a.nodes.push({id:'c',name:'Клиент',type:'person',status:'fact'});
  assert.throws(()=>parse(JSON.stringify(a),source),{status:422});
});
test('CRM06: XML validation rejects external, malformed and oversized files',()=>{
  for(const x of ['','<mxfile/>','<!DOCTYPE x>'+xml,xml.slice(1),xml.replace('Заявка','https://invalid.test'),
    xml.replace(/source="\d+"/,'source="missing"'),xml.replace('mxGeometry','script'),'x'.repeat(2100000)])
    assert.throws(()=>validate(x),{status:422});
});
test('CRM06: migrated storage, generation, consent, status and stale saves',async t=>{
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  migrate(db);migrate(db);
  const row={analysis:source,version:4,client:'1'};
  let allowed=true, calls=0;
  t.mock.method(meetings,'access',(_db,user,id,edit)=>{
    if(!allowed||edit&&user.id!=='owner')throw Object.assign(Error(),{status:403});
    return {row:{...row},canEdit:user.id==='owner'};
  });
  const cfg={vseGptApiKey:'test',diagramModel:'test-06',vseGptModel:'test-05',vseGptBaseUrl:'https://api.vsegpt.ru/v1',
    vseGptFetch:async(url,{body})=>{
      calls++;
      assert.equal(JSON.parse(body).model,'test-06');
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(report)}}]});
    }};
  const request=(input,user='owner',sessionHash='s')=>handle(db,cfg,()=>({id:user,sessionHash}),'m',input);
  const gen={action:'generate',latest:0,analysisVersion:4,consent:true};
  await assert.rejects(request({...gen,consent:false}),{status:409});
  await assert.rejects(request(gen,'reader'),{status:403});
  assert.equal(calls,0);
  assert.equal((await request(gen)).xml,xml);
  assert.equal(cfg.vseGptModel,'test-05');
  const approval={action:'status',latest:1,version:1,status:'approved',previous:'draft'};
  assert.equal((await request(approval)).log[0].actor,'owner');
  const copy={action:'backup',version:1,xml};
  await request(copy);
  assert.deepEqual((await request({})).recoverable,[1]);
  await assert.rejects(request({action:'recover',version:1},'owner','other'),{status:404});
  await assert.rejects(request(copy,'reader'),{status:403});
  assert.equal((await request({action:'recover',version:1})).xml,xml);
  await assert.rejects(request(approval),{status:409});
  const edit={action:'edit',latest:1,version:1,xml:xml.replace('Заявка','Новая заявка')};
  const v=await request(edit);
  assert.deepEqual(v.recoverable,[]);
  assert.deepEqual(v.versions.map(x=>x.status),['draft','approved']);
  await assert.rejects(request(edit),{status:409});
  assert.equal((await request({version:1},'reader')).xml,xml);
  row.analysis='Другой текст';
  assert.equal((await request({})).versions[0].stale,true);
  row.analysis=source;
  const fetch=cfg.vseGptFetch;
  cfg.vseGptFetch=(...args)=>{allowed=false;return fetch(...args);};
  await assert.rejects(request({...gen,latest:2}),{status:403});
  assert.equal(db.get('select count(*) n from meeting_diagrams').n,2);
});

