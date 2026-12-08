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

test('Roadmap rows span the full grid width and tasks without dates are shown in a «Без сроков» group', () => {
  const css = fs.readFileSync(path.join(__dirname, 'workspace.css'), 'utf8');
  assert.match(css, /\.road-axis>\.road-row\{grid-column:1\/-1\}/);
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  const road = app.slice(app.indexOf('function roadView(){'), app.indexOf('\n', app.indexOf('function roadView(){')));
  assert.match(road, /Без сроков · \$\{undated\.length\}/);
  assert.match(road, /задач: \$\{ts\.length\}/);
});
