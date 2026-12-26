const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {openDatabase,migrate}=require('./db.cjs');
const {handle}=require('./team-meetings.cjs');
const media=require('./telemost-materials.cjs');
function fixture(t) {
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  migrate(db);
  migrate(db);
  require('./bootstrap.cjs').seedDemo(db,{seedPassword:'DemoPassword123',adminPassword:'DemoPassword123',adminLogin:'admin'});
  const call=(id,b,p='1')=>handle(db,{teamDemo:true},()=>({id}),p,b);
  const input={operation:randomUUID(),action:'create',topic:'Review',people:['lead'],mode:'yes'};
  return {db,call,input};
}
test('team: recording notice, late join, project boundary and analysis version',async t=>{
  const {db,call,input}=fixture(t);
  const {id}=await call('admin',input);
  const join={id,action:'join',notice:'recording-v1'};
  const info=user=>db.get('SELECT answer,informed_at FROM team_meeting_members WHERE meeting=? AND employee=?',id,user);
  await assert.rejects(call('admin',{id,action:'join'}));
  await assert.rejects(call('admin',join,'2'));
  await assert.rejects(call('pm',join));
  assert.equal(info('admin').informed_at,null);
  assert.ok((await call('admin',join)).url);
  assert.ok(info('admin').informed_at);
  assert.equal(info('lead').informed_at,null);
  await assert.rejects(call('lead',{id,action:'join',notice:'old'}));
  assert.ok((await call('lead',join)).url);
  const stamp=info('lead').informed_at;
  assert.ok(stamp);
  assert.equal(info('lead').answer,'');
  await call('lead',join);
  assert.equal(info('lead').informed_at,stamp);
  const read=(user,body)=>media.materials(db,{teamDemo:true},{id:user},id,body);
  await assert.rejects(read('pm'));
  assert.throws(()=>media.access(db,{id:'admin'},id,false));
  assert.equal((await read('lead')).records.length,1);
  await assert.rejects(read('lead',{action:'analyze'}));
  const result=await read('admin',{action:'analyze',version:0});
  assert.match(result.draft,/Мария/);
  assert.equal((await read('lead')).draft,'');
  await assert.rejects(read('admin',{action:'save',version:0,analysis:'x'}));
  await read('admin',{action:'save',version:1,analysis:'approved'});
  assert.equal((await read('lead')).analysis,'approved');
  await call('admin',{id,action:'end'});
  await assert.rejects(call('lead',join));
  assert.equal((await read('admin')).analysis,'approved');
});
test('team: no recording, idempotency and history',async t=>{
  const {db,call,input}=fixture(t);
  input.mode='no';
  const {id}=await call('admin',input);
  assert.equal((await call('admin',input)).id,id);
  assert.equal((await call('lead',{action:'list'})).rows.length,1);
  assert.equal((await call('pm',{action:'list'})).rows.length,0);
  assert.ok((await call('lead',{id,action:'join'})).demo);
  await assert.rejects(media.materials(db,{},{id:'admin'},id));
  await call('admin',{id,action:'end'});
  await assert.rejects(call('lead',{id,action:'join'}));
});
test('team: disabled account, obsolete action and an ambiguous provider response',async t=>{
  const {db,call,input}=fixture(t);
  const {id}=await call('admin',input);
  await assert.rejects(call('lead',{id,action:'revoke'}));
  await assert.rejects(call('admin',{id,action:'start'}));
  await assert.rejects(call('anna',{...input,operation:randomUUID()}));
  const actor=JSON.parse(db.get("SELECT data FROM users WHERE id='lead'").data);
  db.run("UPDATE users SET data=? WHERE id='lead'",JSON.stringify({...actor,accountDisabled:true}));
  await assert.rejects(call('lead',{action:'list'}));
  let requests=0,params;
  const cfg={telemostToken:'mock',telemostCohosts:'{"admin":"host@example.test"}',telemostFetch:async(url,options)=>{
    requests++;
    params=JSON.parse(options.body);
    throw Error('timeout');
  }};
  const body={...input,people:[],mode:'no',operation:randomUUID()};
  const create=()=>handle(db,cfg,()=>({id:'admin'}),'1',body);
  await assert.rejects(create());
  const retry=await create();
  assert.equal(requests,1);
  assert.equal(params.waiting_room_level,'PUBLIC');
  assert.deepEqual(params.cohosts,[{email:'host@example.test'}]);
  assert.equal(params.is_auto_cloud_recording_enabled,false);
  assert.equal(db.get('SELECT status FROM team_meetings WHERE id=?',retry.id).status,'unknown');
});
test('team: OAuth organizer, both modes, fail closed before insert, crash recovery',async t=>{
  const {db,input}=fixture(t);
  const requests=[];
  const cfg={telemostToken:'fake',telemostFetch:async(url,options)=>{
    requests.push(JSON.parse(options.body));
    return Response.json({join_url:'https://telemost.yandex.ru/j/12345678900'+requests.length});
  }};
  const call=b=>handle(db,cfg,()=>({id:'admin'}),'1',b);
  cfg.telemostCohosts=JSON.stringify({admin:'invalid'});
  await assert.rejects(call(input),/соорганизатор/);
  assert.equal(db.get('SELECT count(*) n FROM team_meetings').n,0);
  delete cfg.telemostCohosts;
  const first=await call({...input,mode:'no'});
  const join={action:'join',id:first.id};
  const participant=who=>handle(db,cfg,()=>({id:who}),'1',join);
  assert.deepEqual(await participant('lead'),await participant('admin'));
  await assert.rejects(participant('pm'));
  const second=await call({...input,operation:randomUUID()});
  await assert.rejects(call({action:'start',id:second.id}));
  assert.deepEqual(requests,[{waiting_room_level:'PUBLIC',is_auto_cloud_recording_enabled:false},
    {waiting_room_level:'PUBLIC',is_auto_cloud_recording_enabled:true,is_auto_summarization_enabled:true}]);
  db.run("UPDATE team_meetings SET status='creating',room=NULL,link=NULL WHERE id=?",first.id);
  const {recoverInterrupted}=require('./team-meetings.cjs');
  assert.equal(recoverInterrupted(db),1);
  assert.equal(recoverInterrupted(db),0);
  await call({...input,mode:'no'});
  await assert.rejects(call({id:first.id,action:'start'}));
  assert.equal(db.get('SELECT status FROM team_meetings WHERE id=?',first.id).status,'unknown');
  assert.equal(db.get('SELECT status FROM team_meetings WHERE id=?',second.id).status,'open');
  assert.equal(requests.length,2);
});
test('team: VseGPT uses existing transport, requires opt-in and editor rights',async t=>{
  const {db,call,input}=fixture(t);
  const {id}=await call('admin',input);
  const requests=[];
  const reply={overview:[{text:'Макет утверждён',refs:[1]}],decisions:[],
    tasks:[{text:'проверит форму',owner:'Павел',deadline:'завтра',refs:[1]}],questions:[],risks:[]};
  const cfg={telemostAiProvider:'vsegpt',vseGptApiKey:'mock',vseGptModel:'mock',
    vseGptBaseUrl:'https://api.vsegpt.ru/v1',vseGptFetch:async(url,options)=>{
      requests.push({url,...JSON.parse(options.body)});
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(reply)}}]});
    }};
  const analyze=user=>media.materials(db,cfg,{id:user},id,{action:'analyze',version:0});
  await assert.rejects(analyze('admin'));
  cfg.teamAi=true;
  await assert.rejects(analyze('lead'));
  assert.equal(requests.length,0);
  const {draft}=await analyze('admin');
  assert.match(draft,/1\. Краткое содержание и основные итоги/);
  assert.match(draft,/2\. Принятые решения\s+В расшифровке не зафиксировано/);
  assert.match(draft,/3\. Задачи, ответственные и сроки/);
  assert.match(draft,/Ответственный: не указан · Срок: не указан/);
  assert.doesNotMatch(draft,/Павел|завтра/);
  assert.match(draft,/4\. Риски и ограничения/);
  assert.match(draft,/5\. Открытые вопросы/);
  assert.equal(requests.length,1);
  assert.equal(requests[0].url,'https://api.vsegpt.ru/v1/chat/completions');
  assert.match(requests[0].messages[0].content,/совещания/);
  reply.decisions=[{text:'Макет утверждён',refs:[999]}];
  await assert.rejects(media.materials(db,cfg,{id:'admin'},id,{action:'analyze',version:1}),/формат протокола/);
  reply.decisions=[{text:'Бюджет одобрен',refs:[1]}];
  await assert.rejects(media.materials(db,cfg,{id:'admin'},id,{action:'analyze',version:1}),/подтвердить/);
  assert.equal((await media.materials(db,cfg,{id:'admin'},id)).draft,draft);
});
for(const mode of ['yes','no']) test('team invitations in notifications and inbox: '+mode,async t=>{
  const {db,input,call}=fixture(t);
  const notify=require('./notify.cjs');
  const inbox=user=>require('./project-chat.cjs').inbox(db,{id:user}).items.filter(x=>x.chat==='meeting');
  const alerts=()=>notify.list(db,'lead').items.filter(x=>x.kind==='team-meeting');
  const {id}=await call('admin',{...input,mode});
  await call('admin',{...input,mode});
  assert.equal(alerts().length,1);
  assert.equal(inbox('lead').length,1);
  assert.equal(inbox('admin').length,0);
  assert.equal(inbox('pm').length,0);
  const [entry]=inbox('lead');
  const [alert]=alerts();
  assert.equal(alert.refId,id);
  assert.equal(entry.messageId,id);
  assert.ok(alert.title.includes(mode==='yes'?'С записью':'Без записи'));
  assert.ok(alert.body.includes(entry.author) && alert.body.includes(entry.title));
  assert.ok(alert.title.includes(input.topic));
  const open={action:'invitation',id};
  await assert.rejects(call('pm',open));
  assert.ok(!JSON.stringify(await call('lead',open)).includes('https://'));
  notify.markRead(db,'lead',{id:alert.id});
  assert.equal(inbox('lead').length,1);
  assert.equal(inbox('lead')[0].action,'Подключиться');
  await call('admin',{action:'end',id});
  assert.equal(inbox('lead').length,0);
  assert.equal(alerts().length,0);
  await assert.rejects(call('lead',open));
});
for(const action of ['hide','join']) test('team: personal inbox dismissal by '+action,async t=>{
  const {db,input,call}=fixture(t);
  const notify=require('./notify.cjs');
  const inbox=id=>require('./project-chat.cjs').inbox(db,{id}).items.filter(x=>x.chat==='meeting');
  const {id}=await call('admin',{...input,people:['lead','pm'],mode:'no'});
  assert.equal(inbox('lead')[0].unanswered,1);
  if(action==='hide') {
    await call('lead',{action:'invitation',id});
    assert.equal(inbox('lead')[0].unanswered,0);
  }
  await assert.rejects(call('anna',{action,id}));
  await call('lead',{action,id});
  assert.equal(inbox('lead').length,0);
  assert.equal(inbox('pm')[0].unanswered,1);
  assert.ok(notify.list(db,'lead').items.find(x=>x.refId===id).readAt);
  assert.equal((await call('lead',{action:'list'})).rows[0].id,id);
  assert.ok((await call('lead',{action:'join',id})).url);
  assert.equal(inbox('lead').length,0);
});

test('team: focused late invitation, legacy pending and duplicate alerts',async t=>{
  const {db,input,call}=fixture(t);
  const {id}=await call('admin',input);
  db.run("UPDATE team_meetings SET status='pending',room=NULL,link=NULL WHERE id=?",id);
  await assert.rejects(call('lead',{action:'start',id}));
  await call('admin',{action:'start',id});
  assert.equal(db.get('SELECT COUNT(*) n FROM notifications WHERE ref_id=?',id).n,1);
  for(let i=0;i<21;i++) await call('admin',{...input,mode:'no',operation:randomUUID()});
  const list=await call('lead',{action:'list',focus:id});
  assert.equal(list.rows[0].id,id);
  assert.ok((await call('lead',{action:'join',id,notice:'recording-v1'})).url);
  assert.equal((await call('pm',{action:'list',focus:id})).rows.length,0);
});

test('team: full transcript, later corrections and cross-utterance citations',async t=>{
  const {db,call,input}=fixture(t);
  const {id}=await call('admin',input);
  const lines=['Решили перенести поставку. Илья должен проверить договор до среды.',
    'Обсуждение условий. '.repeat(1300),
    'Отменяем перенос. Сохраняем дату поставки.',
    'Вместо Ильи проверить договор и сверить счета поручаем Зое.',
    'Срок обеих задач — до пятницы.', 'Подготовить отчёт. Кто возьмёт, пока неясно.'];
  const summary='Перенести поставку. '+ 'Обзор. '.repeat(600);
  const group={transcript:{text:lines.join('\n'),segments:lines.map(text=>({text}))},summary:{text:summary}};
  db.run('UPDATE team_meetings SET materials=? WHERE id=?',JSON.stringify({'2026-12-26_224737':group}),id);
  let calls=0;
  const cfg={teamAi:true,telemostAiProvider:'vsegpt',vseGptApiKey:'mock',vseGptModel:'mock',
    vseGptBaseUrl:'https://api.vsegpt.ru/v1',vseGptFetch:async(_,options)=>{
      calls++;
      const {messages}=JSON.parse(options.body);
      assert.match(messages[0].content,/Отменённые решения/);
      const payload=JSON.parse(messages[1].content);
      assert.equal(payload.lines.map(l=>l.text).join(''),lines.join(''));
      assert.equal(payload.summaries[0].text,summary);
      const ref=i=>payload.lines.find(l=>l.text===lines[i]).id;
      const tasks=['проверить договор','сверить счета'].map(text=>({
        text,owner:'Зое',deadline:'до пятницы',refs:[ref(0),ref(3),ref(4)]}));
      tasks.push({text:'Подготовить отчёт',owner:'',deadline:'',refs:[ref(5)]});
      const result={overview:[],decisions:[{text:'Сохраняем дату поставки',refs:[ref(2)]}],
        tasks,risks:[],questions:[{text:'Неясно, кто подготовит отчёт',refs:[ref(5)]}]};
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]});
    }};
  const {draft}=await media.materials(db,cfg,{id:'admin'},id,{action:'analyze',version:0});
  assert.equal(calls,1);
  assert.equal(draft.match(/Ответственный: Зое · Срок: до пятницы/g)?.length,2);
  assert.match(draft,/Подготовить отчёт · Ответственный: не указан · Срок: не указан/);
  assert.match(draft,/Неясно, кто подготовит отчёт/);
  assert.match(draft,/Сохраняем дату поставки/);
  assert.doesNotMatch(draft,/Илья|до среды|перенести поставку/);
});
