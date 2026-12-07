const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),M=require('./model.js'),L=require('./leads-model.js');
function fixture(){const box={window:{}};vm.runInNewContext(fs.readFileSync(__dirname+'/seed.js','utf8'),box);return L.upgrade(M.migrate(JSON.parse(JSON.stringify(box.window.BASE_SEED))))}
const admin=s=>s.users.find(u=>u.role==='admin'),user=(s,id)=>s.users.find(u=>u.id===id);
function base(s,n=3){const rows=Array.from({length:n},(_,i)=>['Лид '+i,'7999123000'+i]);const b=L.commit(s,admin(s),['Имя','Телефон'],rows,['name','phone'],{name:'Ноябрь',pipelineId:'inbound',destination:'base'});return {b,cs:s.clients.filter(c=>c.batchId===b.id)}}
const stageOf=(s,kind,name)=>s.pipelines.find(p=>p.id==='inbound').stages.find(t=>name?t.name===name:t.kind===kind);

test('Итог по этапу: успешная сделка — клиент, отказ по причине, КП без ответа; неясный отказ просит уточнить',()=>{
 const s=fixture(),{cs}=base(s,5),a=admin(s),won=stageOf(s,'won'),lost=stageOf(s,'lost'),kp=s.pipelines.find(p=>p.id==='inbound').stages.find(t=>t.systemKey==='proposal_sent');
 L.promote(s,a,cs.map(c=>c.id),'inbound','stage-1');
 M.moveClient(s,a,cs[0].id,'inbound',won.id);
 cs[1].lossReason='other-vendor';M.moveClient(s,a,cs[1].id,'inbound',lost.id);
 M.moveClient(s,a,cs[2].id,'inbound',kp.id);cs[2].lossReason='no-answer';M.moveClient(s,a,cs[2].id,'inbound',lost.id);
 cs[3].lossReason='price';M.moveClient(s,a,cs[3].id,'inbound',lost.id);
 cs[4].lossReason='other';M.moveClient(s,a,cs[4].id,'inbound',lost.id);
 L.syncLeads(s);
 assert.deepEqual(cs.map(c=>c.outcome.code),['client','other_solution','proposal','refused','refused']);
 assert.equal(cs[0].outcome.auto,true);assert.equal(cs[4].outcome.needsReview,true);assert.equal(cs[3].outcome.needsReview,false);
 cs[1].lossReason='timing';assert.equal(L.autoOutcome(s,cs[1]).code,'not_reached');
});

test('Ручной итог не затирается, а при возврате сделки в работу уходит в историю',()=>{
 const s=fixture(),{cs}=base(s,1),a=admin(s),c=cs[0],lost=stageOf(s,'lost');
 L.promote(s,a,[c.id],'inbound','stage-1');c.lossReason='other';M.moveClient(s,a,c.id,'inbound',lost.id);L.syncLeads(s);
 L.setOutcome(s,a,c.id,{code:'not_reached',summary:'Созвонились, отложили на весну',folder:'https://disk.yandex.ru/d/demo',amount:'150000',project:''});
 L.syncLeads(s);assert.equal(c.outcome.code,'not_reached');assert.equal(c.outcome.auto,false);assert.equal(c.amount,150000);
 assert.throws(()=>L.setOutcome(s,a,c.id,{code:'client',folder:'javascript:alert(1)'}),/http/);
 M.moveClient(s,a,c.id,'inbound','stage-1');L.syncLeads(s);
 assert.equal(c.outcome,undefined);assert.equal(L.lastOutcome(c).code,'not_reached');assert.equal(L.leadStatus(s,c),'work');
});

test('База уходит в архив сама, когда менеджеры перенесли в воронку последний лид; архив помнит базу, дату и менеджеров',()=>{
 const s=fixture(),{b,cs}=base(s,3),a=admin(s);
 const plan=L.distribute(s,a,b.id,'sales');assert.equal(plan.assignments.length,3);
 for(const c of cs){const m=user(s,c.ownerId);L.promote(s,m,[c.id],'inbound','stage-1');L.syncLeads(s);if(c!==cs.at(-1))assert.notEqual(b.archived,true)}
 assert.equal(b.archived,true);assert.equal(b.autoArchived,true);
 assert.equal(b.archiveInfo.baseName,'Ноябрь');assert.equal(b.archiveInfo.distributedAt,b.lastDistribution.at);
 assert.equal(b.archiveInfo.managers.reduce((n,m)=>n+m.count,0),3);assert.ok(b.archiveInfo.managers.every(m=>m.id));
 L.syncLeads(s);assert.equal(b.archived,true);
});

test('«Вернуть в активные»: база снова в группе, закрытые лиды по выбору — в базу без менеджера, сделки в работе не трогаем',()=>{
 const s=fixture(),{b,cs}=base(s,3),a=admin(s),lost=stageOf(s,'lost'),won=stageOf(s,'won');
 L.distribute(s,a,b.id,'sales');L.promoteBatch(s,a,b.id,'inbound','stage-1');assert.equal(b.archived,true);
 cs[0].lossReason='price';M.moveClient(s,a,cs[0].id,'inbound',lost.id);M.moveClient(s,a,cs[1].id,'inbound',won.id);L.syncLeads(s);
 const sales=s.users.find(u=>u.role==='sales'&&cs.some(c=>c.ownerId===u.id));
 assert.throws(()=>L.restoreBatch(s,sales,b.id,{returnCodes:['refused']}),/админ или РОП/);
 L.restoreBatch(s,a,b.id,{returnCodes:['refused']});
 assert.equal(b.archived,false);assert.equal(b.returnedFromArchive,1);
 assert.equal(cs[0].inLeadBase,true);assert.equal(cs[0].ownerId,'');assert.equal(L.lastOutcome(cs[0]).code,'refused');
 assert.equal(cs[1].inLeadBase,false);assert.equal(cs[2].inLeadBase,false);assert.ok(cs[2].ownerId);
 L.syncLeads(s);assert.equal(b.archived,false);
 assert.ok(L.distribution(s,a,b.id,'sales').assignments.some(x=>x.clientId===cs[0].id));
 // Без выбора: старое поведение — только база возвращается, контакты в воронке
 const t=fixture(),r=base(t,1);L.promoteBatch(t,admin(t),r.b.id,'inbound','stage-1');L.restoreBatch(t,admin(t),r.b.id);L.syncLeads(t);assert.equal(r.b.archived,false);assert.equal(r.cs[0].inLeadBase,false);
});

test('Отбор: фильтр по итогу, менеджеру, базе и датам; менеджер видит только свои лиды; выгрузка и возврат — только админ/РОП',()=>{
 const s=fixture(),{b,cs}=base(s,4),a=admin(s),lost=stageOf(s,'lost'),won=stageOf(s,'won');
 L.distribute(s,a,b.id,'sales');L.promoteBatch(s,a,b.id,'inbound','stage-1');
 cs[0].lossReason='price';M.moveClient(s,a,cs[0].id,'inbound',lost.id);cs[1].lossReason='price';M.moveClient(s,a,cs[1].id,'inbound',lost.id);M.moveClient(s,a,cs[2].id,'inbound',won.id);L.syncLeads(s);
 const refused=L.filterLeads(s,a,{status:'refused'});assert.deepEqual(refused.map(c=>c.id).sort(),[cs[0].id,cs[1].id].sort());
 assert.equal(L.filterLeads(s,a,{status:'client',batchId:b.id}).length,1);
 assert.equal(L.filterLeads(s,a,{status:'final',batchId:b.id}).length,3);
 assert.equal(L.filterLeads(s,a,{batchId:b.id,from:'2999-01-01'}).length,0);
 const owner=cs[0].ownerId,m=user(s,owner);assert.ok(L.filterLeads(s,m,{batchId:b.id}).every(c=>c.ownerId===owner));
 assert.equal(L.filterLeads(s,a,{batchId:b.id,ownerId:owner}).every(c=>c.ownerId===owner),true);
 const t=L.exportTable(s,refused);assert.equal(t.rows.length,2);assert.equal(t.rows[0][t.headers.indexOf('Итог')],'Отказ');assert.ok(t.headers.includes('Папка проекта'));
 assert.throws(()=>L.reactivate(s,m,[cs[0].id]),/админ или РОП/);
 const r=L.reactivate(s,a,[cs[0].id,cs[1].id,cs[3].id],{name:'Повторно'});
 assert.equal(r.count,2);assert.equal(r.skipped,1);assert.equal(r.batch.name,'Повторно');
 assert.ok([cs[0],cs[1]].every(c=>c.batchId===r.batch.id&&c.inLeadBase&&!c.ownerId&&c.batchHistory.at(-1).batchId===b.id));
 assert.equal(cs[3].batchId,b.id);
 assert.equal(L.filterLeads(s,a,{batchId:b.id}).length,4,'старая база в фильтре находит и вернувшихся лидов');
 assert.equal(L.distribution(s,a,r.batch.id,'sales').assignments.length,2);
});
test('Без менеджера база сама в архив не уходит',()=>{
 const s=fixture(),{b,cs}=base(s,2),a=admin(s);L.promote(s,a,cs.map(c=>c.id),'inbound','stage-1');L.syncLeads(s);assert.notEqual(b.archived,true);
 cs.forEach(c=>c.ownerId='sales');L.syncLeads(s);assert.equal(b.archived,true);
});
