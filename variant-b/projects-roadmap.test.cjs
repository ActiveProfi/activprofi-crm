const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('./model.js');

test('Project leader and PM selects list all active employees, sorted, with role; saved inactive value is kept', () => {
  const users = [
    {id: 'admin', name: 'Администратор', role: 'admin', active: true},
    {id: 'v', name: 'Виталий', role: 'developer', active: true},
    {id: 'k', name: 'Виктор', role: 'sales', active: true},
    {id: 'e', name: 'Эдуард', role: 'presale', active: true},
    {id: 'off', name: 'Бывший', role: 'sales', active: false},
  ];
  assert.deepEqual(M.projectLeaderChoices(users).map(x => x.id), ['admin', 'off'].filter(id => id !== 'off').concat(['k', 'v', 'e']).sort((a, b) => users.find(x => x.id === a).name.localeCompare(users.find(x => x.id === b).name, 'ru')));
  assert.deepEqual(M.projectManagerChoices(users).map(x => x.id).sort(), ['admin', 'e', 'k', 'v']);
  assert.ok(M.projectLeaderChoices(users, ['off']).some(x => x.id === 'off'));
  assert.equal(M.normalizeProjectTeam(users, users[0], {leaderId: 'v', pmId: 'e', members: []}, null).pmId, 'e');
});

test('Project roadmap is the classic compact Gantt: task table on the left, day/week timeline on the right', () => {
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert.match(app, /function roadView\(\)\{return ganttView\(\)\}/);
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  assert.match(html, /<script src="gantt-ui\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="gantt\.css">/);
  const g = fs.readFileSync(path.join(__dirname, 'gantt-ui.js'), 'utf8');
  for (const col of ['Задача', 'Роль', 'Исполнитель', 'Начало', 'Срок', 'Длит.', 'Статус']) assert.ok(g.includes(`>${col}</div>`), col);
  assert.match(g, /class="link" data-action="task"/);
  assert.match(g, /без сроков/);
  assert.match(g, /scaleBtn\('day', 'День'\)/);
  assert.match(g, /scaleBtn\('week', 'Неделя'\)/);
  assert.match(g, /g-today-line/);
  assert.match(g, /overdue/);
  const css = fs.readFileSync(path.join(__dirname, 'gantt.css'), 'utf8');
  assert.match(css, /\.g-row\{display:flex;height:34px/);
  assert.match(css, /\.g-left\{position:sticky;left:0/);
});
