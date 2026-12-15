const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function form() {
  const calls = [], prompts = [], buttons = [];
  const element = () => ({
    after(button) { buttons.push(button); button.isConnected = true; },
    remove() { this.isConnected = false; },
  });
  const nodes = {};
  const root = {dataset: {inputsLoaded: '1'}, querySelector: key => nodes[key] ??= element()};
  const inputs = {projectId: 'old', comment: 'Старый проект', meetingText: 'Встреча'};
  const client = {id: '1'};
  const ui = {
    document: {body: {contains: el => el === root}, createElement: element},
    window: {confirm(message) { prompts.push(message); return ui.accept; }},
    FileReader: class { readAsDataURL(file) { this.result = file.data; this.onload(); } },
    toast() {},
    async fetch(path, options) {
      const body = options.body && JSON.parse(options.body);
      calls.push({path, body});
      if (body && body.expectedProjectId !== inputs.projectId) {
        return {ok: false, status: 409, json: async () => ({error: 'Конфликт'})};
      }
      if (body?.comment !== undefined) inputs.comment = body.comment;
      if (body?.meetingText !== undefined) inputs.meetingText = body.meetingText;
      return {ok: true, json: async () => ({inputs: {...inputs}, readable: true})};
    },
  };
  vm.runInNewContext(fs.readFileSync(__dirname + '/kp-ui.js', 'utf8'), ui);
  ui.kpShowInputs(root, inputs, true);
  return {inputs, calls, prompts, buttons, ui, comment: nodes['#kp-in-comment'], meeting: nodes['#kp-in-meeting'],
    save: (quiet = true) => ui.kpSaveInputs(client, root, quiet),
    upload: input => ui.kpUploadFile(client, root, input), element};
}

test('КП: обычное сохранение без диалога, при 409 повтор только после подтверждения', async () => {
  const f = form();
  f.comment.value = 'Правка';
  await f.save();
  assert.equal(f.calls.length, 1);
  assert.equal(f.prompts.length, 0);
  Object.assign(f.inputs, {projectId: '', comment: 'Сделка'});
  f.comment.value = 'Черновик';
  f.meeting.value = 'Итоги';
  await assert.rejects(f.save(false), /Не сохранено/);
  assert.equal(f.inputs.comment, 'Сделка');
  assert.equal(f.comment.value, 'Черновик');
  assert.equal(f.meeting.value, 'Итоги');
  assert.match(f.prompts[0], /сделка/);
  f.ui.accept = true;
  await f.buttons.at(-1).onclick();
  assert.equal(f.inputs.comment, 'Черновик');
  assert.equal(f.inputs.meetingText, 'Итоги');
  await f.save();
  assert.equal(f.calls.at(-1).body.expectedProjectId, '');
  assert.equal(f.prompts.length, 2);
});

test('КП: повторный конфликт не запускает цикл записи и не стирает правки', async () => {
  const f = form();
  f.inputs.projectId = 'new';
  f.comment.value = 'Правка';
  f.ui.window.confirm = () => { f.inputs.projectId = 'other'; return true; };
  await assert.rejects(f.save(false), /Не сохранено/);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[2].body.expectedProjectId, 'new');
  assert.equal(f.comment.value, 'Правка');
  assert.ok(f.buttons.at(-1).isConnected);
});

test('КП: отмена сохраняет выбранный файл, повтор не переносит текст в новый проект', async () => {
  const f = form();
  Object.assign(f.inputs, {projectId: 'new', projectTitle: 'Студия', comment: 'Новый проект'});
  f.comment.value = 'Несохранённый текст';
  const file = {name: 'task.txt', size: 3, data: 'data:text/plain;base64,YWJj'};
  const input = {...f.element(), files: [file], value: file.name, dataset: {role: 'tz'}};
  await f.upload(input);
  assert.equal(input.value, file.name);
  assert.equal(f.calls.length, 2);
  assert.match(f.prompts[0], /Студия/);
  f.ui.accept = true;
  await f.buttons.at(-1).onclick();
  assert.equal(input.value, '');
  assert.deepEqual(f.calls.at(-1).body, {...f.calls[0].body, expectedProjectId: 'new'});
  assert.equal(f.comment.value, 'Несохранённый текст');
  assert.equal(f.inputs.comment, 'Новый проект');
  await f.save();
  assert.equal(f.prompts.length, 3);
});
