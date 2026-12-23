const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

test('CRM-06: save keeps materials open and advances the diagram revision', async () => {
  const field = {value: ''};
  const dialog = {open: true, addEventListener() {}};
  const element = {focus() {}, prepend() {}, classList: {toggle() {}}};
  const form = {
    isConnected: true, elements: {analysis: field},
    querySelector: selector => selector === '#meeting-ai' ? null : element,
    querySelectorAll: () => []
  };
  let save;
  const revisions = [];
  const box = {
    $: selector => selector === '#modal' ? dialog : form,
    modal: (title, body, label, handler) => { save = handler; },
    mountDiagram: (form, dialog, id, data) => () => revisions.push(data.version),
    presaleApi() {}, esc: String
  };
  vm.runInNewContext(fs.readFileSync(__dirname + '/assets/communications-ui.js', 'utf8'), box);
  box.meetingReport = String;
  const data = {records: [], draft: 'test', analysis: '', canEdit: true, version: 3};
  const sent = [];
  await box.renderMeetingMaterials('test', data, async body => sent.push(body.version));
  for (const value of ['first', 'second']) {
    field.value = value;
    assert.equal(await save({get: () => value}), false);
    assert.equal(data.analysis, value);
  }
  assert.deepEqual(sent, [3, 4]);
  assert.deepEqual(revisions, [4, 5]);
});
