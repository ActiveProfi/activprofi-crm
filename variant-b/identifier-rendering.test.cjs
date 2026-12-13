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
  for (const file of ['assets/display-fields.js', 'app.js', 'delivery-ui.js', 'assets/board-studio.js', 'assets/project-tools.js', 'project-chat-ui.js', 'telegram-ui.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), context, {filename: file});
  }
  vm.runInContext('state = {users: [{}], projects: [], tasks: []}', context);
  return context;
}

test('TC-01: render and duplicate legacy geometry without changing the source', () => {
  const ui = views();
  const board = require('./assets/board-model.js');
  const marker = '" data-probe="tc01';
  const original = {
    objects: [{id, kind: 'pen', x: '2.5', y: marker, stroke: marker, points: [[-5, 1], [marker, 2]]}],
    assets: [{id: 'image', ratio: 0, width: marker, annotations: [{x1: marker, y1: '2', x2: 100, y2: -4}]}],
    notes: [{id: 'old', color: marker, fill: 'url(test)', x: marker}],
  };
  const snapshot = structuredClone(original);
  const view = ui.DisplayFields.board(original);
  assert.equal(view.notes[0].color, 'yellow');
  assert.equal(view.assets[0].ratio, 1);
  const shape = ui.boardObjectSVG(original.objects[0]);
  assert.ok(shape.includes('points="-2.5,1"'));
  const annotation = ui.annotationSvg(original.assets[0]);
  assert.ok(annotation.includes('y="8"'));
  assert.doesNotMatch(shape + annotation, /data-probe="|NaN|Infinity/);
  assert.deepEqual(original, snapshot);
  board.duplicate(original, [id], () => 'copy');
  assert.deepEqual(original.objects[0], snapshot.objects[0]);
  assert.equal(original.objects[1].x, 32.5);
  assert.deepEqual(original.objects[1].points, [[-5, 1]]);
});

test('TC-01: mockup type must match its signature and version numbers stay numeric', () => {
  const fields = require('./assets/display-fields.js');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  assert.equal(fields.image(png), png);
  assert.equal(fields.image(png.replace('image/png', 'application/octet-stream')), png);
  for (const value of [png.replace('png', 'jpeg'), png + '"', 'data:image/svg+xml;base64,PHN2Zy8+', [png]]) {
    assert.equal(fields.image(value), '');
  }
  assert.equal(fields.version('12'), 12);
  for (const value of [0, -1, 1.2, [4], true, 'Infinity', '<span>']) assert.equal(fields.version(value), null);
});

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
