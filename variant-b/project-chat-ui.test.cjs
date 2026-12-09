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
