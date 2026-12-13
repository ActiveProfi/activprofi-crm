const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const id = 'Ж" data-probe="x\'&quot;&<>\\[]:#\r';
const encoded = 'Ж&quot; data-probe=&quot;x&#39;&amp;quot;&amp;&lt;&gt;\\[]:#&#13;';

function views() {
  const element = {addEventListener() {}};
  const context = vm.createContext({
    window: element, document: {...element, querySelector: () => element},
    location: {hash: ''}, fetch: async () => ({ok: false}), setInterval() {},
    CRMModel: {visibleProjects: s => s.projects, visibleTasks: s => s.tasks, canAssign: () => false},
    DeliveryModel: {canMove: () => true, stages: [], stageById: () => null},
  });
  for (const file of ['app.js', 'delivery-ui.js', 'assets/board-studio.js', 'project-chat-ui.js', 'telegram-ui.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), context, {filename: file});
  }
  vm.runInContext('state = {users: [{}], projects: [], tasks: []}', context);
  return context;
}

test('BS-01: project, board and message attributes escape the original ID exactly once', () => {
  const ui = views();
  const card = ui.deliveryCard({id, title: 'Проект'});
  assert.ok(card.includes(`data-drag-project="${encoded}"`));
  assert.ok(card.includes(`class="dev-stage" data-id="${encoded}"`));
  assert.ok(ui.boardObjectSVG({id, kind: 'rect', x: 0, y: 0}).includes(`data-wb-object="${encoded}"`));
  assert.ok(ui.wbPorts({id}).includes(`data-note-id="${encoded}"`));
  const feed = ui.pcDiscussionFeed({people: [], messages: [{id, canDelete: true, text: 'Текст'}]});
  assert.ok(feed.includes(`data-pc="delete" data-id="${encoded}"`));
});

test('BS-01: both Telegram download links encode the file ID as one URL segment', () => {
  const ui = views();
  for (const fileId of [123, id + '/?%']) {
    const href = `href="/api/telegram/files/${encodeURIComponent(fileId)}"`;
    assert.ok(ui.pcFeedItem({id: 1, fileId, channel: 'telegram'}).includes(href));
    assert.ok(ui.telegramMessagesHtml([{id: fileId, hasFile: true}]).includes(href));
  }
});
