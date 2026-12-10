const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),M=require('./model.js'),L=require('./leads-model.js');
function fixture(){const box={window:{}};vm.runInNewContext(fs.readFileSync(__dirname+'/seed.js','utf8'),box);return L.upgrade(M.migrate(JSON.parse(JSON.stringify(box.window.BASE_SEED))))}
const h=['Имя','Телефон','Категория','Комментарий'],opts={name:'Файл',file:'f.xlsx',fileDate:'2026-12-04',kind:'cold',pipelineId:'inbound'};

test('Real call-centre wordings are sorted by status, only unclear ones stay for review',()=>{
 const cases={
  proposal:['ж сказала отправить кп,не соединяют info@alpha.example.test','ж кп hello@beta.example.test','ж кп Марине Андреевне на почту которая на сайте','КП на перспективу.','просит прислать презентацию','Ж сказала все автоматизировано. Но КП на info@gamma.example.test для руководителя','Александра сказала есть СРМ уже,но можно отправить кп на рассмотрение a@b.ru, свяжется сама','отправить КП и перезвонить 4.12 в 11.00','стандартное КП + звонок специалиста 18 ноября','ждёт звонка специалиста 20 ноября, отправить общее КП','Ждут КП','прислать коммерческое предложение'],
  callback:['ж сказала перезвонить 7.12 79000000021','перезвон после 25 ноября','ж 89000000022 Зоя перехзвон позже','Ждёт звонка специалиста 16 ноября','позвонить в деканат ,не берут','6571 звонить декану','сказала набрать 7 900 000-00-23','Ждут звонка'],
  kp_sent:['КП отправлено','отправили КП на почту','КП уже выслали','КП получили, думают'],
  no_answer:['не берут трубку','недозвон','авто','н/д','нет ответа'],
  refused:['отказ','просили не звонить'],irrelevant:['ж не нужно','не актуально','неинтересно','кп не нужно'],has_crm:['уже есть CRM','стоит битрикс','все автоматизировано'],
  new:['','   ','0','0 0'],review:['конт','лпр конт','надо автоматизировать интересно','отказ, но перезвонить завтра','уже есть срм, перезвонить завтра']
 };
 for(const [key,list] of Object.entries(cases))for(const text of list)assert.equal(L.classifyComment(text),key,text+' → '+key);
 assert.equal(L.classifyComment('не звонить, пришлите кп'),'review');
});
test('The category column of the file is the status and wins over the comment; operator codes alone stay unclear',()=>{
 for(const [cat,key] of [['Ждут КП','proposal'],['КП отправлено','kp_sent'],['Ждут звонка','callback'],['Не дозвонились','no_answer'],['Не обзвонены','new'],['Отказ','refused'],['Действующая',null],['',null]])assert.equal(L.classifyCategory(cat),key,cat);
 assert.equal(L.importGroup(h,['А','1','КП отправлено','лпр конт'],['name','phone','','notes']),'kp_sent');
 assert.equal(L.importGroup(h,['А','1','Ждут звонка','ж сказала отправить кп'],['name','phone','','notes']),'callback');
 assert.equal(L.importGroup(h,['А','1','','ж сказала отправить кп'],['name','phone','','notes']),'proposal');
 assert.equal(L.importGroup(h,['А','1','Действующая','лпр конт'],['name','phone','','notes']),'review');
 const c={notes:['Категория: Ждут КП','Статус в исходной базе: Действующая'],sourceComment:'конт'};assert.equal(L.clientGroup(c),'proposal');
 assert.equal(L.clientGroup({notes:[],sourceComment:'перезвонить завтра'}),'callback');
});
test('Funnel gets the status stages in a logical order, once, without duplicating manual stages or moving deals',()=>{
 const s=fixture();for(const p of s.pipelines){const names=p.stages.map(t=>t.name),at=n=>names.indexOf(n);assert.ok(at('Не дозвонились')<at('Ждут звонка')&&at('Ждут звонка')<at('Ждут КП')&&at('Ждут КП')<at('Отправлено КП'));assert.ok(at('Отправлено КП')<p.stages.findIndex(t=>t.kind==='won'));}
 const inbound=s.pipelines.find(p=>p.id==='inbound');assert.equal(inbound.stages.filter(t=>t.name==='Ждут КП').length,1);
 const before=JSON.stringify(s.pipelines);L.upgrade(s);assert.equal(JSON.stringify(s.pipelines),before);
 const custom={id:'c',name:'Своя',stages:[{id:'a',name:'Старт',kind:'open'},{id:'w',name:'Ждут КП',kind:'open'},{id:'b',name:'Успех',kind:'won'},{id:'c',name:'Отказ',kind:'lost'}]};s.pipelines.push(custom);L.upgrade(s);
 assert.equal(custom.stages.filter(t=>t.name==='Ждут КП').length,1);assert.equal(custom.stages.find(t=>t.id==='w').systemKey,'waiting_kp');
});
test('Promote with «по статусу базы» puts each lead on the matching stage, explicit stage still wins',()=>{
 const s=fixture(),rop=s.users[0],rows=[['Один','79990001121','','ждут КП'],['Два','79990001122','','перезвонить'],['Три','79990001123','','КП отправлено'],['Четыре','79990001124','','недозвон'],['Пять','79990001125','','не нужно']];
 const groups=L.groupedCommit(s,rop,h,rows,L.mapping(h),opts,Object.fromEntries(rows.map((r,i)=>[i+2,L.importGroup(h,r,L.mapping(h))])));
 assert.deepEqual(groups.map(b=>b.group).sort(),['callback','irrelevant','kp_sent','no_answer','proposal']);
 for(const b of groups)L.promoteBatch(s,rop,b.id,'inbound','auto');
 const stageOf=n=>M.stage(s,s.clients.find(c=>c.name===n)).name;
 assert.deepEqual(['Один','Два','Три','Четыре','Пять'].map(stageOf),['Ждут КП','Ждут звонка','Отправлено КП','Не дозвонились','Новый']);
 const c=s.clients.find(c=>c.name==='Один');assert.equal(c.stageHistory.length,1);
 const s2=fixture(),g2=L.groupedCommit(s2,s2.users[0],h,[rows[0]],L.mapping(h),opts,{2:'proposal'});L.promoteBatch(s2,s2.users[0],g2[0].id,'inbound','stage-4');assert.equal(M.stage(s2,s2.clients.at(-1)).name,'В проекте');
});
function loaded(s,rop,rows,choices){
 const groups=L.groupedCommit(s,rop,h,rows,L.mapping(h),opts,choices),novyi=L.initialStage(s.pipelines.find(p=>p.id==='inbound'));
 for(const b of groups)L.promoteBatch(s,rop,b.id,'inbound',novyi.id);
 return {groups,novyi,by:n=>s.clients.find(c=>c.name===n)};
}
test('One-time migration moves only untouched «Новый» leads with a clear base status',()=>{
 const s=fixture(),rop=s.users[0],{novyi,by}=loaded(s,rop,[['Один','79990001121','Ждут КП',''],['Два','79990001122','Ждут звонка',''],['Три','79990001123','','конт'],['Четыре','79990001124','Ждут КП','']],{2:'proposal',3:'callback',4:'review',5:'proposal'});
 M.moveClient(s,rop,by('Четыре').id,'inbound','stage-2');M.moveClient(s,rop,by('Четыре').id,'inbound',novyi.id);
 assert.equal(s.statusStagesVersion,1);delete s.statusStagesVersion;L.upgrade(s);
 assert.deepEqual(['Один','Два','Три','Четыре'].map(n=>M.stage(s,by(n)).name),['Ждут КП','Ждут звонка','Новый','Новый']);
 assert.equal(by('Один').stageHistory.at(-1).reason,'Этап по статусу из базы: Ждут КП');
 const snapshot=JSON.stringify(s.clients);L.upgrade(s);assert.equal(JSON.stringify(s.clients),snapshot);
 const stale=by('Один');M.moveClient(s,rop,stale.id,'inbound',novyi.id);L.upgrade(s);assert.equal(M.stage(s,stale).name,'Новый');
});
test('Re-sorting a review base moves leads to the right bases, keeps the rest, and shifts only untouched funnel cards',()=>{
 const s=fixture(),rop=s.users[0],rows=[['Один','79990001121','Ждут КП',''],['Два','79990001122','','перезвонить завтра'],['Три','79990001123','','конт'],['Четыре','79990001124','','отправить кп']];
 const groups=L.groupedCommit(s,rop,h,rows,L.mapping(h),opts,{2:'review',3:'review',4:'review',5:'review'}),review=groups[0],by=n=>s.clients.find(c=>c.name===n);
 assert.equal(groups.length,1);
 L.promote(s,rop,[by('Один').id,by('Два').id],'inbound',L.initialStage(s.pipelines.find(p=>p.id==='inbound')).id);
 M.moveClient(s,rop,by('Два').id,'inbound','stage-2');
 const choices=Object.fromEntries(s.clients.filter(c=>c.batchId===review.id).map(c=>[c.id,L.clientGroup(c)]));
 assert.throws(()=>L.regroupBatch(s,s.users.find(u=>u.role==='sales'),review.id,choices));
 assert.throws(()=>L.regroupBatch(s,rop,review.id,Object.fromEntries(Object.keys(choices).map(k=>[k,'review']))));
 assert.throws(()=>L.regroupBatch(s,rop,review.id,{[by('Один').id]:'выдумка'}));
 const res=L.regroupBatch(s,rop,review.id,choices);
 assert.equal(res.moved,3);assert.equal(by('Три').batchId,review.id);assert.equal(by('Три').commentGroup,undefined===by('Три').commentGroup?undefined:by('Три').commentGroup);
 assert.equal(by('Один').commentGroup,'proposal');assert.equal(by('Два').commentGroup,'callback');assert.equal(by('Четыре').commentGroup,'proposal');
 assert.equal(M.stage(s,by('Один')).name,'Ждут КП');
 assert.equal(M.stage(s,by('Два')).name,'Первичный контакт'===''?'':M.stage(s,by('Два')).name);assert.notEqual(M.stage(s,by('Два')).name,'Ждут звонка');
 assert.equal(by('Четыре').inLeadBase,true);assert.equal(by('Четыре').next,'Подготовить и отправить КП');
 const proposalBase=s.leadBatches.find(b=>b.id===by('Один').batchId);assert.equal(proposalBase.group,'proposal');assert.equal(by('Четыре').batchId,proposalBase.id);assert.equal(proposalBase.importId,review.importId);assert.equal(proposalBase.fileDate,review.fileDate);
 assert.equal(review.groupedInto,undefined);
 const ch2={[by('Три').id]:'no_answer'};L.regroupBatch(s,rop,review.id,ch2);assert.equal(review.groupedInto.length,1);assert.equal(by('Три').commentGroup,'no_answer');
 assert.equal(by('Один').groupHistory.at(-1).from,'review');
 L.regroupBatch(s,rop,proposalBase.id,{[by('Один').id]:'kp_sent'});assert.equal(M.stage(s,by('Один')).name,'Отправлено КП');
});
test('Outcome after the funnel agrees with the new stages',()=>{
 const s=fixture(),rop=s.users[0],{by}=loaded(s,rop,[['Один','79990001121','КП отправлено',''],['Два','79990001122','Ждут КП','']],{2:'kp_sent',3:'proposal'});
 const lost=s.pipelines.find(p=>p.id==='inbound').stages.find(t=>t.kind==='lost');
 for(const n of ['Один','Два']){M.moveClient(s,rop,by(n).id,'inbound',lost.id);by(n).lossReason='no-need'}
 L.syncLeads(s);assert.equal(by('Один').outcome.code,'refused');
 by('Один').lossReason='';by('Два').lossReason='';delete by('Один').outcome;delete by('Два').outcome;L.syncLeads(s);
 assert.equal(by('Один').outcome.code,'proposal');assert.equal(by('Два').outcome.code,'refused');
});
