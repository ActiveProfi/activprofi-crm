const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),M=require('./model.js'),L=require('./leads-model.js'),C=require('./assets/communications-model.js');
function fixture(){const box={window:{}};vm.runInNewContext(fs.readFileSync(__dirname+'/seed.js','utf8'),box);return C.upgrade(L.upgrade(M.migrate(JSON.parse(JSON.stringify(box.window.BASE_SEED)))))}
test('Cold migration preserves manual warm, progressed and called leads and owners; rerun is idempotent',()=>{const s=fixture();s.leadBatches=[{id:'b',kind:'cold'}];s.clients=[{id:'cold',batchId:'b',ownerId:'sales2',pipelineId:'inbound',stageId:'stage-0',stageHistory:[{}]},{id:'warm',pipelineId:'inbound',stageId:'stage-0',stageHistory:[{}]},{id:'progressed',batchId:'b',pipelineId:'inbound',stageId:'stage-1',stageHistory:[{},{}]},{id:'called',baseKind:'called',pipelineId:'inbound',stageId:'stage-0',stageHistory:[{}]}];delete s.coldStageVersion;L.migrateCold(s);assert.equal(s.clients[0].stage,'ХОЛОД');assert.equal(s.clients[0].ownerId,'sales2');assert.equal(s.clients[1].stageId,'stage-0');assert.equal(s.clients[2].stageId,'stage-1');assert.equal(s.clients[3].stageId,'stage-0');const saved=JSON.stringify(s);L.migrateCold(s);assert.equal(JSON.stringify(s),saved);assert.equal(L.manualStage(s,'inbound').name,'Новый');assert.notEqual(L.manualStage(s,'inbound').id,s.clients[0].stageId)});
test('Communication rights and meeting links: own client and project membership only',()=>{const s=fixture(),u=id=>s.users.find(x=>x.id===id);assert.equal(C.allowed(s,u('sales'),'client','1'),true);assert.equal(C.allowed(s,u('sales2'),'client','1'),false);assert.equal(C.allowed(s,u('anna'),'project','1'),true);assert.equal(C.allowed(s,u('anna'),'project','3'),false);assert.equal(C.allowed(s,u('sales'),'project','1'),false);const input={entityType:'project',entityId:'1',kind:'meeting',provider:'zoom',title:'Обсудить проект'};assert.throws(()=>C.prepare(s,u('dev2'),input));assert.throws(()=>C.prepare(s,u('anna'),{...input,link:'https://zoom.us.evil.test/123'}));const record=C.prepare(s,u('anna'),input);assert.match(record.status,/не подключён/);assert.equal(s.communications.length,1);assert.equal(C.prepare(s,u('anna'),{...input,provider:'telemost',link:'https://telemost.yandex.ru/j/123'}).status,'Ссылка сохранена')});
test('Voice campaign selects only assigned own cold phones, excludes optout and busy leads; no launch',()=>{const s=fixture(),u=s.users.find(u=>u.id==='sales');const stage=L.ensureColdStage(s,'inbound');s.clients=[{id:'a',name:'A',ownerId:u.id,pipelineId:'inbound',stageId:stage.id,phone:'79991112233'},{id:'b',ownerId:'sales2',pipelineId:'inbound',stageId:stage.id,phone:'79991112234'},{id:'c',ownerId:u.id,pipelineId:'inbound',stageId:stage.id,phone:''},{id:'d',ownerId:u.id,pipelineId:'inbound',stageId:stage.id,phone:'79991112235',doNotCall:true}];const preview=C.voicePreview(s,u,'inbound');assert.deepEqual(preview.eligible.map(c=>c.id),['a']);assert.equal(preview.skipped.length,2);assert.throws(()=>C.prepareCampaign(s,u,{pipelineId:'inbound',title:'x',script:'x',clientIds:['b']}));const campaign=C.prepareCampaign(s,u,{pipelineId:'inbound',title:'x',script:'x',clientIds:['a']});assert.equal(campaign.status,'draft');assert.equal(C.voicePreview(s,u,'inbound').eligible.length,0);C.cancelCampaign(s,u,campaign.id);assert.equal(C.voicePreview(s,u,'inbound').eligible.length,1)});

test('TC-02: shared meeting contract', () => {
  for (const host of ['zoom.us','EU.zoom.us','telemost.yandex.ru','telemost.yandex.com','telemost.360.yandex.ru']) {
    const provider = host.endsWith('zoom.us') ? 'zoom' : 'telemost';
    assert.ok(C.meetingUrl(provider,'https://'+host+'/j/42?pwd=x#meeting'));
  }
  for (const link of ['http://zoom.us','https://a:b@zoom.us','https://zoom.us.example.test',
    'https://fakezoom.us','https://telemost.yandex.ru','//zoom.us','invalid',['https://zoom.us']]) {
    assert.equal(C.meetingUrl('zoom',link),null);
  }
  assert.equal(C.validMeeting({kind:'call',provider:'sipuni'}),true);
  assert.equal(C.validMeeting({kind:'meeting',provider:'zoom',link:''}),true);
  assert.equal(C.validMeeting({kind:'meeting',provider:'other'}),false);
});

test('Telemost deal panel: role, manual fallback, open and copy, preserve earlier meetings', async () => {
  const state = fixture();
  const client = state.clients.find(item => item.id === '1');
  let actor = state.users.find(item => item.id === 'sales');
  let copied, submit, posted, calls = 0;
  const box = {
    state, u: () => actor, M, Communications:C, selected:client.id, userId:actor.id,
    field: () => '<input>', render() {}, fmt: () => 'today', esc:String, action:label => label, toast() {},
    navigator:{clipboard:{writeText:async text => {copied = text;}}},
    modal(title, body, label, save) {submit = save;},
    presaleApi:async (url, opts) => {calls++; posted = {url, ...opts.body};return {user:actor, state};},
    recordChanges:() => ({changes:[],other:false}), adoptWorkspace() {},
  };
  const presale = {document:{addEventListener() {}}};
  vm.runInNewContext(fs.readFileSync(__dirname+'/presale-ui.js','utf8'),presale);
  box.psWhen = presale.psWhen;
  vm.runInNewContext(fs.readFileSync(__dirname+'/assets/communications-ui.js','utf8'),box);
  assert.match(box.telemostPanel(client), /Добавить ссылку вручную/);
  assert.doesNotMatch(box.telemostPanel(client), /Создать встречу/);
  vm.runInNewContext('telemostConfigured=true', box);
  assert.match(box.telemostPanel(client), /Создать встречу/);
  const input = {entityType:'client', entityId:client.id, kind:'meeting', provider:'telemost', title:'Встреча'};
  for (const n of [1,2]) C.prepare(state, actor, {...input,link:'https://telemost.yandex.ru/j/'+n});
  assert.match(box.telemostPanel(client), /Предыдущие встречи/);
  const latest = state.communications.at(-1);
  const previous = state.communications.at(-2);
  previous.createdAt = '2026-12-17T10:21:00Z';
  latest.createdAt = '2026-12-17T14:05:00Z';
  const [current, history] = box.telemostPanel(client).split('<details>');
  assert.match(current, /<small>18 дек\., 00:05<\/small>/);
  assert.match(history, /<small>17 дек\., 20:21<\/small>/);
  previous.createdAt = '2026-12-17';
  assert.match(box.telemostPanel(client), /<small>today<\/small>/);
  await box.telemostAction('telemost-copy',latest.id);
  assert.equal(copied,latest.link);
  box.chooseMeetingMode = async () => null;
  await box.telemostAction('telemost-create', client.id);
  assert.equal(calls, 0);
  box.chooseMeetingMode = () => 'yes';
  const pending = box.telemostAction('telemost-create',client.id);
  await Promise.resolve();
  assert.match(box.telemostPanel(client), /disabled aria-busy="true"/);
  await box.telemostAction('telemost-create',client.id);
  await pending;
  assert.equal(calls, 1);
  assert.equal(submit, undefined);
  assert.doesNotMatch(box.telemostPanel(client), /aria-busy/);
  assert.equal(posted.recordingConsent, 'yes');
  assert.equal(posted.previousId,latest.id);
  assert.equal(posted.url,'/api/clients/1/telemost');
  await box.telemostAction('telemost-manual',client.id);
  await submit(new Map([['link',latest.link]]));
  assert.equal(posted.link, latest.link);
  box.presaleApi = async () => { throw Error('API unavailable'); };
  await assert.rejects(box.telemostAction('telemost-create',client.id), /API unavailable/);
  assert.doesNotMatch(box.telemostPanel(client), /aria-busy/);
  actor = state.users.find(item => item.id === 'sales2');
  assert.equal(box.telemostPanel(client),'');
});
