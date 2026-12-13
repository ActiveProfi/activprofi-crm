// Раздел «Сотрудники» (только администратор): список всех заведённых сотрудников, поиск, фильтр по роли,
// переход в карточку сотрудника и кнопка «Добавить сотрудника». Пароли и хеши сюда не приходят.
let employeesData = {loaded: false, loading: false, list: [], error: ''};
let employeesSearch = '';
let employeesRole = '';

async function loadEmployees() {
  if (employeesData.loading) return;
  employeesData.loading = true;
  try {
    const response = await fetch('/api/employees', {headers: {'X-Requested-With': 'ActivProfi'}});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(data.error || 'Не удалось загрузить список сотрудников');
    employeesData = {loaded: true, loading: false, list: data.employees || [], error: ''};
  } catch (error) {
    employeesData = {...employeesData, loading: false, error: error.message};
  }
  if (page === 'employees') renderEmployeesBody();
}

function employeesWhen(iso) {
  if (!iso) return 'Ещё не входил';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Ещё не входил';
  return new Intl.DateTimeFormat('ru-RU', {timeZone: 'Asia/Vladivostok', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'}).format(date);
}

function employeesRows() {
  const q = employeesSearch.trim().toLowerCase();
  // Основа — общий список сотрудников в состоянии: он сразу показывает только что сохранённые правки. Последний вход берём с сервера.
  const extra = new Map(employeesData.list.map(x => [x.id, x]));
  return (state.users || []).map(user => ({
    id: user.id,
    name: user.name || '',
    login: user.login || extra.get(user.id)?.login || '',
    role: user.role || '',
    active: user.active !== false,
    accountDisabled: user.accountDisabled === true,
    probation: user.probation === true,
    sipuniExtension: String(user.sipuniExtension || '').trim(),
    lastLogin: extra.get(user.id)?.lastLogin || '',
  }))
    .filter(item => !employeesRole || item.role === employeesRole)
    .filter(item => !q || [item.name, item.login, M.roles[item.role] || ''].some(v => String(v || '').toLowerCase().includes(q)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ru'));
}

function employeesTable() {
  if (!employeesData.loaded && !employeesData.error) return '<p class="hint">Загружаем список…</p>';
  const rows = employeesRows();
  const total = (state.users || []).length;
  const body = rows.map(item => `<tr class="emp-row" data-emp-id="${esc(item.id)}" tabindex="0" title="Открыть карточку сотрудника">
    <td><button type="button" class="link emp-open" data-action="access-user" data-id="${esc(item.id)}">${esc(item.name || 'Без имени')}</button>${item.probation ? '<small> · новичок</small>' : ''}</td>
    <td>${esc(item.login || '—')}</td>
    <td>${esc(M.roles[item.role] || item.role || '—')}</td>
    <td>${item.active ? 'Да' : 'Нет'}</td>
    <td><span class="emp-status ${item.accountDisabled ? 'off' : 'on'}">${item.accountDisabled ? 'Вход запрещён' : 'Вход разрешён'}</span>
      <button type="button" class="link" data-account-access="${esc(item.id)}">${item.accountDisabled ? 'Разблокировать' : 'Заблокировать'}</button></td>
    <td>${esc(employeesWhen(item.lastLogin))}</td>
    <td>${esc(item.sipuniExtension || '—')}</td>
  </tr>`).join('');
  return `${employeesData.error ? `<p class="form-error">${esc(employeesData.error)}</p>` : ''}
  <p class="muted emp-count">Показано ${rows.length} из ${total}</p>
  <section class="panel table-wrap"><table class="compact-clients employees-table"><thead><tr><th>Имя</th><th>Логин</th><th>Основная роль</th><th>Распределение лидов</th><th>Доступ в CRM</th><th>Последний вход</th><th>Внутренний номер Sipuni</th></tr></thead>
  <tbody>${body || '<tr><td colspan="7">Никого не нашли. Измените поиск или фильтр.</td></tr>'}</tbody></table></section>`;
}

function renderEmployeesBody() {
  const box = document.querySelector('#employees-body');
  if (box) box.innerHTML = employeesTable();
}

function employeesView() {
  if (u().role !== 'admin') return heading('Сотрудники', 'Список сотрудников видит только администратор.');
  if (!employeesData.loaded) loadEmployees();
  const roles = Object.entries(M.roles).map(([k, v]) => option(k, v, employeesRole)).join('');
  return heading('Сотрудники', 'Все сотрудники, которые уже занесены в CRM. Нажмите на строку, чтобы открыть карточку и доступы.',
    action('Добавить сотрудника', 'access-create', '', true) + '<button class="btn" type="button" data-emp-refresh>Обновить</button>')
    + `<div class="toolbar emp-toolbar"><label class="field">Поиск<input id="employees-search" type="search" placeholder="Имя или логин" value="${esc(employeesSearch)}"></label>
    <label class="field">Роль<select id="employees-role">${option('', 'Все роли', employeesRole)}${roles}</select></label></div>
    <div id="employees-body">${employeesTable()}</div>`;
}

document.addEventListener('input', event => {
  if (event.target.id === 'employees-search') { employeesSearch = event.target.value; renderEmployeesBody(); }
});
document.addEventListener('change', event => {
  if (event.target.id === 'employees-role') { employeesRole = event.target.value; renderEmployeesBody(); }
});
async function changeAccountAccess(button) {
  const person = state.users.find(item => item.id === button.dataset.accountAccess);
  if (!person || u().role !== 'admin') return;
  const accountDisabled = !person.accountDisabled;
  const message = accountDisabled ? 'Заблокировать вход и завершить все сеансы' : 'Разрешить новый вход';
  if (!confirm(message + ' для ' + person.name + ' (' + person.login + ')? Распределение лидов не изменится.')) return;
  button.disabled = true;
  try {
    const response = await fetch('/api/employees/access', {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi'},
      body: JSON.stringify({id: person.id, accountDisabled, revision: state.revision}),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Не удалось изменить доступ');
    if (person.id === userId || !button.isConnected) return location.reload();
    const workspace = await fetch('/api/workspace', {headers: {'X-Requested-With': 'ActivProfi'}});
    if (!workspace.ok) return location.reload();
    adoptWorkspace(await workspace.json());
    renderEmployeesBody();
  } catch (error) {
    toast(error.message + ' Проверьте статус после обновления страницы.');
  } finally { button.disabled = false; }
}
document.addEventListener('click', event => {
  const access = event.target.closest('[data-account-access]');
  if (access) return changeAccountAccess(access);
  const refresh = event.target.closest("[data-emp-refresh]");
  if (refresh) { employeesData.loaded = false; loadEmployees(); return; }
  const row = event.target.closest('tr.emp-row');
  if (row && !event.target.closest('button')) { try { permissionCard(row.dataset.empId); } catch (error) { toast(error.message); } }
});
document.addEventListener('keydown', event => {
  const row = event.target.closest && event.target.closest('tr.emp-row');
  if (row && event.target === row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); try { permissionCard(row.dataset.empId); } catch (error) { toast(error.message); } }
});

// После закрытия карточки сотрудника или формы «Новый сотрудник» обновляем список (логин, статус, новый сотрудник).
(function () {
  const d = document.querySelector('#modal');
  if (!d) return;
  d.addEventListener('close', () => { if (page === 'employees' && u()?.role === 'admin') loadEmployees(); });
})();
