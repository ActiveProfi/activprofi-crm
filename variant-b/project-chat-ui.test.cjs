const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');

function load() {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]));
  const sandbox = {
    esc, u: () => ({id: 'me'}), $: () => null, setInterval: () => 0, fetch: async () => ({ok: true, json: async () => ({})}),
    document: {addEventListener() {}, querySelector: () => null, hidden: false}, toast() {}, confirm: () => true,
    state: {messages: [], users: []}, projectId: 'p1', projectTab: 'discussions', page: 'project',
  };
  vm.createContext(sandbox);
  vm.runInContext(read('project-chat-ui.js'), sandbox);
  return sandbox;
}

test('project tabs are «Внутренний чат (сотрудники)» and «Чат с клиентом», wired into the page', () => {
  const app = read('app.js');
  assert.match(app, /\['discussions','Внутренний чат \(сотрудники\)'\],\['clientchat','Чат с клиентом'\]/);
  assert.match(app, /clientchat:\(typeof projectClientChatView==='function'/);
  assert.match(app, /projectChatHydrate/);
  assert.match(app, /if\(projectTab==='telegram'\)projectTab='clientchat'/, 'старые ссылки на вкладку Telegram работают');
  const html = read('index.html');
  assert.match(html, /<script src="project-chat-ui\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="project-chat\.css">/);
  assert.ok(html.indexOf('project-chat-ui.js') < html.indexOf('src="app.js"'));
  assert.match(read('notify-ui.js'), /project-mention'\) projectTab = 'discussions'/);
});

test('discussion screen says it is internal and escapes text, highlights only real participants', () => {
  const g = load();
  assert.match(g.projectDiscussionView(), /Только для сотрудников/);
  assert.match(g.projectDiscussionView(), /клиент не видит, никуда не отправляется/);
  const html = g.pcDiscussionHtml({
    messages: [{id: 1, author: 'Лидия', roleLabel: 'Проджект', text: '<img src=x onerror=alert(1)> @denis и @nobody', at: '2026-12-09T10:00:00Z', mine: false, canDelete: true, mentions: []}],
    people: [{id: 'dev', login: 'denis', name: 'Денис', roleLabel: 'Разработчик'}, {id: 'me', login: 'me', name: 'Я', roleLabel: ''}],
  });
  assert.ok(!html.includes('<img'), 'html в сообщении экранирован');
  assert.match(html, /<mark class="pc-mention">@denis<\/mark>/);
  assert.ok(!/<mark[^>]*>@nobody/.test(html));
  assert.match(html, /data-pc="delete"/);
  assert.match(html, /data-login="denis"/);
  assert.ok(!html.includes('data-login="me"'), 'себя звать не нужно');
});

test('client chat marks that the client sees it, requires confirmation, disables what is not connected', () => {
  const g = load();
  const view = g.projectClientChatView();
  assert.match(view, /увидит клиент/);
  const base = {project: {id: 'p1', title: 'Студия'}, rights: {see: true, mail: true, link: true}, telegram: {connected: true, groups: [{chatId: '-1', title: 'Группа клиента', kind: 'project'}], candidates: []}, mail: {send: true, receive: {configured: false}, emails: ['a@example.test']}, feed: []};
  const form = g.pcComposerHtml(base);
  assert.match(form, /name="confirm" required/);
  assert.match(form, /Понимаю, что это сообщение увидит клиент/);
  assert.match(form, /name="telegram" checked/);
  assert.match(form, /<option value="a@example\.test">/);
  const off = g.pcComposerHtml({...base, telegram: {connected: false, groups: [], candidates: []}, mail: {send: false, receive: {configured: false}, emails: []}});
  assert.match(off, /Писать клиенту пока некуда/);
  assert.ok(!/<form/.test(off), 'без каналов формы отправки нет');
  const status = g.pcStatusHtml({...base, telegram: {connected: false, groups: [], candidates: []}, mail: {send: false, receive: {configured: false}, emails: []}});
  assert.match(status, /не подключено/);
  assert.match(status, /не привязана/);
  const noRights = g.pcComposerHtml({...base, rights: {see: true, mail: false, link: false}, mail: {send: true, receive: {configured: true}, emails: []}});
  assert.match(noRights, /name="mail" disabled/);
});

test('feed items show channel and direction, and never render html from messages', () => {
  const g = load();
  const html = g.pcClientFeedHtml({feed: [
    {id: 'tg-1', channel: 'telegram', direction: 'in', author: 'Анна', at: '2026-12-09T01:00:00Z', text: '<b>привет</b>', group: 'Альфа'},
    {id: 'm1', channel: 'email', direction: 'out', author: 'Лидия', at: '2026-12-09T02:00:00Z', text: 'Письмо', subject: 'Тема', status: 'draft'},
  ]});
  assert.ok(!html.includes('<b>привет'));
  assert.match(html, /от клиента/);
  assert.match(html, /мы → клиенту/);
  assert.match(html, /не отправлено: почта не подключена/);
});
test('team: connect in one click and reserve the tab before async requests', async () => {
  for (const [request, expected] of [
    [{action:'start',id:'m'},'start,join'],
    [{action:'join',id:'m',notice:'recording-v1'},'join'],
    [{action:'join',id:'m'},'join']
  ]) {
    const ui=load(), events=[];
    const tab={document:{body:{}},location:{replace:url=>events.push(url)}};
    ui.window={open(){events.push('tab');return tab;}};
    ui.teamRequest=async (base,body)=>{
      events.push(body.action);
      if(body.action==='join') assert.equal(body.notice,request.notice);
      if(body.action!=='create') assert.equal(body.id,'m');
      return {id:'m',url:'target'};
    };
    ui.teamRefresh=ui.pcLkRefresh=async()=>{};
    await ui.teamConnect('/api/projects/p1',{},request);
    assert.equal(events.join(','),'tab,'+expected+',target');
    assert.equal(tab.opener,null);
  }
});
test('team: rejected start closes tab without join, blocked popup uses same tab',async()=>{
  const ui=load(), events=[];
  ui.teamRefresh=ui.pcLkRefresh=async()=>{};
  ui.window={open:()=>({document:{body:{}},close:()=>events.push('closed')})};
  ui.teamRequest=async (_,body)=>{events.push(body.action);throw Error('consent')};
  await assert.rejects(ui.teamConnect('/api/projects/p1',{},{action:'start',id:'m'}),/consent/);
  assert.deepEqual(events,['start','closed']);
  ui.window={open:()=>null,location:{assign:url=>events.push(url)}};
  ui.teamRequest=async()=>({url:'target'});
  await ui.teamConnect('/api/projects/p1',{},{action:'join',id:'m'});
  assert.equal(events.at(-1),'target');
});

test('team: inline recording notice precedes join on every card',()=>{
  const ui=load();
  ui.name=id=>id;
  for(const compact of [true,false]) for(const mode of ['yes','no']){
    const html=ui.teamCards({rows:[{actor:'other',members:[],id:'m',topic:'Test',mode,status:'open',created:new Date().toISOString()}]},compact);
    assert.match(html,/data-call="join"/);
    assert.doesNotMatch(html,/Согласен|Отозвать|Ответить/);
    if(mode==='yes') assert.match(html,/recording-v1.*записывается.*расшифровку и конспект[\s\S]*data-call="join"/);
    else assert.doesNotMatch(html,/recording-v1/);
  }
});

test('team: creation sends invitations without opening Telemost in either mode',async()=>{
  for(const mode of ['no','yes']){
    const ui=load(), requests=[], form={isConnected:true};
    let submit,closed=false,refreshed=false;
    ui.crypto=require('node:crypto');
    ui.name=id=>id;
    ui.$=selector=>selector==='#modal-form'?form:{close(){closed=true}};
    ui.modal=(_,html,label,handler)=>{
      assert.equal(label,'Создать встречу');
      assert.match(html,/recording-v1/);
      submit=handler;
    };
    ui.teamRequest=async (_,body)=>{requests.push(body);return {id:'m'}};
    ui.teamRefresh=async()=>{refreshed=true};
    ui.pcLkRefresh=async()=>{};
    ui.teamCreate(ui.pcBase(),{people:[{id:'lead',name:'Мария'}]});
    await submit({get:k=>k==='mode'?mode:'Test',getAll:()=>['lead']});
    assert.deepEqual(requests.map(r=>r.action),['create']);
    assert.equal(requests[0].mode,mode);
    assert.deepEqual(requests[0].people,['lead']);
    assert.ok(!('notice' in requests[0]) && closed && refreshed);
  }
});

test('team: recording notice opens the selected meeting through the materials action',async()=>{
  const ui=load(), opened=[];
  ui.name=id=>id;
  ui.showMeetingMaterials=id=>opened.push(id);
  ui.$=selector=>selector==='#team-calls'?{team:{base:ui.pcBase()}}:{close(){}};
  const rows=['first','second'].map(id=>({id,actor:'other',members:[],topic:id,mode:'yes',status:'open',created:new Date().toISOString()}));
  for(const compact of [true,false]){
    const html=ui.teamCards({rows},compact);
    for(const [,call,meeting] of html.matchAll(/data-call="(materials)" data-meeting="([^"]+)">Материалы встречи<\/button>/g))
      await ui.teamClick({dataset:{call,meeting}});
  }
  assert.deepEqual(opened,['first','second','first','second']);
  assert.doesNotMatch(ui.teamNotice(),/data-call/);
  assert.doesNotMatch(ui.teamCards({rows:[{...rows[0],mode:'no'}]},true),/data-call="materials"/);
});
