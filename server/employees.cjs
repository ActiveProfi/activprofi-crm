// Список сотрудников для администратора: без паролей и хешей.
const LAST_LOGIN_PREFIX = 'last_login:';

function markLogin(db, userId) {
  if (!userId) return;
  db.run('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', LAST_LOGIN_PREFIX + userId, new Date().toISOString());
}

function lastLogins(db) {
  const result = {};
  for (const row of db.all('SELECT key, value FROM app_settings WHERE key LIKE ?', LAST_LOGIN_PREFIX + '%')) {
    result[row.key.slice(LAST_LOGIN_PREFIX.length)] = row.value;
  }
  // Старые входы: берём время создания сессии, если оно позже записанного.
  for (const row of db.all('SELECT user_id, MAX(created_at) AS at FROM sessions GROUP BY user_id')) {
    if (row.at && (!result[row.user_id] || row.at > result[row.user_id])) result[row.user_id] = row.at;
  }
  return result;
}

function listEmployees(db, state) {
  const logins = new Map(db.all('SELECT id, login, active FROM users').map(row => [row.id, row]));
  const last = lastLogins(db);
  return (state.users || []).map(user => {
    const column = logins.get(user.id);
    return {
      id: user.id,
      name: user.name || '',
      login: (column && column.login) || user.login || '',
      role: user.role || '',
      active: column ? column.active !== 0 : user.active !== false,
      sipuniExtension: String(user.sipuniExtension || '').trim(),
      telegram: String(user.telegram || '').trim(),
      probation: user.probation === true,
      lastLogin: last[user.id] || '',
    };
  });
}

module.exports = {markLogin, listEmployees};
