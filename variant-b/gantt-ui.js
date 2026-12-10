// Классическая дорожная карта проекта (диаграмма Ганта): слева таблица задач (задача, роль, исполнитель,
// начало, срок, длительность, статус), справа компактная шкала по дням или неделям.
let ganttScale = 'day';
const GANTT_DAY = 86400000;
const ganttDayNum = d => { const [y, m, dd] = String(d).slice(0, 10).split('-').map(Number); return Math.round(Date.UTC(y, m - 1, dd) / GANTT_DAY); };
const ganttFromNum = n => new Date(n * GANTT_DAY);
const ganttValid = d => /^\d{4}-\d{2}-\d{2}/.test(String(d || '')) && !Number.isNaN(Date.parse(d));
const ganttShort = n => { const d = ganttFromNum(n); return String(d.getUTCDate()).padStart(2, '0') + '.' + String(d.getUTCMonth() + 1).padStart(2, '0'); };
const ganttFull = n => { const d = ganttFromNum(n); return ganttShort(n) + '.' + d.getUTCFullYear(); };
const ganttMonth = n => { const d = ganttFromNum(n); const s = d.toLocaleDateString('ru-RU', {month: 'long', year: 'numeric', timeZone: 'UTC'}); return s.charAt(0).toUpperCase() + s.slice(1); };
const ganttWeekend = n => { const w = ganttFromNum(n).getUTCDay(); return w === 0 || w === 6; };
const ganttWeekday = n => ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][ganttFromNum(n).getUTCDay()];
function ganttStatusClass(status) {
  return {'В очереди': 'st-queue', 'В работе': 'st-work', 'На проверке': 'st-review', 'Готово': 'st-done'}[status] || 'st-queue';
}

function ganttView() {
  const p = P();
  if (!p || !M.canProject(state, u(), p.id)) return empty('Нет доступа');
  const ts = vt().filter(t => t.projectId === p.id);
  const info = t => {
    const hasStart = ganttValid(t.start), hasDue = ganttValid(t.due);
    const s = hasStart ? ganttDayNum(t.start) : (hasDue ? ganttDayNum(t.due) : null);
    const e = hasDue ? ganttDayNum(t.due) : (hasStart ? ganttDayNum(t.start) : null);
    return {start: s === null ? null : Math.min(s, e), end: e === null ? null : Math.max(s, e), dated: s !== null};
  };
  const today = ganttDayNum(M.today());
  const rows = ts.map(t => ({t, ...info(t)}));
  rows.sort((a, b) => (a.dated === b.dated ? ((a.start ?? 0) - (b.start ?? 0)) || String(a.t.title).localeCompare(String(b.t.title), 'ru') : (a.dated ? -1 : 1)));

  // Диапазон шкалы: от начала проекта/первой задачи до конца проекта/последней задачи, плюс сегодня и запас.
  const pts = [today];
  if (ganttValid(p.start)) pts.push(ganttDayNum(p.start));
  if (ganttValid(p.due)) pts.push(ganttDayNum(p.due));
  for (const r of rows) if (r.dated) pts.push(r.start, r.end);
  const contentFrom = Math.min(...pts), contentTo = Math.max(...pts);
  let from = contentFrom - 1, to = contentTo + 1;
  const week = ganttScale === 'week';
  if (week) { from -= (ganttFromNum(from).getUTCDay() + 6) % 7; to += (7 - ((ganttFromNum(to).getUTCDay() + 6) % 7)) % 7; }
  let colW = week ? 44 : 30;
  const minCols = Math.ceil((week ? 560 : 520) / colW);
  if (to - from + 1 < minCols * (week ? 7 : 1)) to = from + minCols * (week ? 7 : 1) - 1;
  const unit = week ? 7 : 1;
  const cols = [];
  for (let d = from; d <= to; d += unit) cols.push(d);
  const x = day => (day - from) / unit * colW;
  const timelineW = cols.length * colW;

  // Шапка шкалы: месяцы сверху, дни/недели снизу.
  // На шкале «Неделя» неделя относится к месяцу своего четверга (как в ISO), чтобы не было узких обрезков месяца.
  const months = [];
  for (let d = from; d <= to; d++) {
    const label = ganttMonth(week ? d - ((ganttFromNum(d).getUTCDay() + 6) % 7) + 3 : d);
    const last = months[months.length - 1];
    if (last && last.label === label) last.days += 1; else months.push({label, days: 1});
  }
  let monthAcc = 0;
  const ganttMonthShort = label => label.split(' ')[0].slice(0, 3);
  const monthHead = months.map(m => {
    const w = m.days / unit * colW;
    const label = w >= 120 ? m.label : (w >= 34 ? ganttMonthShort(m.label) : '');
    const html = `<div class="g-month" style="left:${monthAcc}px;width:${w}px" title="${esc(m.label)}"><span>${esc(label)}</span></div>`;
    monthAcc += w; return html;
  }).join('');
  const dayHead = cols.map(c => week
    ? `<div class="g-day" style="width:${colW}px" title="Неделя с ${ganttFull(c)}">${ganttShort(c)}</div>`
    : `<div class="g-day${ganttWeekend(c) ? ' weekend' : ''}${c === today ? ' today' : ''}" style="width:${colW}px"><b>${ganttFromNum(c).getUTCDate()}</b><small>${ganttWeekday(c)}</small></div>`).join('');
  const bg = cols.map(c => `<i class="${(!week && ganttWeekend(c)) || (week && c <= today && today < c + 7) ? (week ? 'thisweek' : 'weekend') : ''}" style="width:${colW}px"></i>`).join('');
  const todayX = x(today) + (week ? (((ganttFromNum(today).getUTCDay() + 6) % 7) + 0.5) / 7 * colW : colW / 2);

  const roleOf = id => { const usr = state.users.find(v => v.id === id); return usr ? (M.roles[usr.role] || '') : ''; };
  const leftRows = rows.map(r => {
    const t = r.t;
    const overdue = r.dated && r.end < today && t.status !== 'Готово';
    const dur = r.dated ? (r.end - r.start + 1) : null;
    return `<div class="g-row g-left-row" data-task="${esc(t.id)}">
      <div class="g-c g-title"><button type="button" class="link" data-action="task" data-id="${esc(t.id)}" title="${esc(t.title)}">${esc(t.title)}</button></div>
      <div class="g-c g-role">${esc(roleOf(t.assigneeId) || '—')}</div>
      <div class="g-c g-who">${esc(t.assigneeId ? name(t.assigneeId) : '—')}</div>
      <div class="g-c g-date">${r.dated && ganttValid(t.start) ? ganttShort(ganttDayNum(t.start)) : '—'}</div>
      <div class="g-c g-date${overdue ? ' overdue' : ''}">${r.dated && ganttValid(t.due) ? ganttShort(ganttDayNum(t.due)) : '—'}</div>
      <div class="g-c g-dur">${dur === null ? '—' : dur + ' дн.'}</div>
      <div class="g-c g-status"><span class="g-badge ${ganttStatusClass(t.status)}">${esc(t.status || '')}</span></div>
    </div>`;
  }).join('');
  const rightRows = rows.map(r => {
    const t = r.t;
    let bar = '';
    if (r.dated) {
      const left = x(r.start);
      const width = Math.max(colW * 0.6, x(r.end + 1) - left);
      const overdue = r.end < today && t.status !== 'Готово';
      bar = `<button type="button" class="g-bar ${ganttStatusClass(t.status)}${overdue ? ' overdue' : ''}" data-action="task" data-id="${esc(t.id)}" style="left:${left}px;width:${width}px" title="${esc(t.title)}: ${ganttFull(r.start)} — ${ganttFull(r.end)} · ${esc(t.status)}${overdue ? ' · просрочена' : ''}">${width >= 78 ? `<span>${esc(t.status)}${overdue ? ' · просрочена' : ''}</span>` : ''}</button>`;
    } else {
      bar = `<span class="g-nodates">без сроков</span>`;
    }
    return `<div class="g-row g-right-row" style="width:${timelineW}px"><div class="g-bg">${bg}</div>${bar}</div>`;
  }).join('');

  const scaleBtn = (key, label) => `<button type="button" class="g-scale${ganttScale === key ? ' active' : ''}" data-gantt-scale="${key}">${label}</button>`;
  const toolbar = `<div class="g-toolbar"><span class="muted">Шкала:</span>${scaleBtn('day', 'День')}${scaleBtn('week', 'Неделя')}<span class="g-legend"><i class="st-queue"></i>В очереди<i class="st-work"></i>В работе<i class="st-review"></i>На проверке<i class="st-done"></i>Готово<i class="overdue"></i>Просрочена</span></div>`;

  const body = rows.length ? `<div class="gantt-wrap"><div class="gantt" data-today-x="${Math.round(todayX)}" data-scale="${week ? 'week' : 'day'}" data-cols="${cols.length}" data-colw="${colW}" data-base-colw="${colW}" data-focus-x="${Math.round(Math.max(0, x(contentFrom) - (week ? 0 : colW)))}">
    <div class="g-left">
      <div class="g-head g-left-head"><div class="g-c g-title">Задача</div><div class="g-c g-role">Роль</div><div class="g-c g-who">Исполнитель</div><div class="g-c g-date">Начало</div><div class="g-c g-date">Срок</div><div class="g-c g-dur">Длит.</div><div class="g-c g-status">Статус</div></div>
      ${leftRows}
    </div>
    <div class="g-right" style="width:${timelineW}px">
      <div class="g-head g-right-head" style="width:${timelineW}px"><div class="g-months">${monthHead}</div><div class="g-days">${dayHead}</div></div>
      <div class="g-today-line" style="left:${todayX}px"></div>
      ${rightRows}
    </div>
  </div></div>` : empty('В проекте пока нет задач');

  return heading('Дорожная карта · ' + p.title, (!M.has(state, u(), 'tasks.all') ? 'Ваши задачи и сроки в проекте' : 'Задачи проекта на временной шкале') + ` · задач: ${ts.length}`,
    action('← Все дорожные карты', 'go-roadmap') + action('Перейти в проект', 'project', p.id))
    + toolbar + body
    + `<details class="g-sheets"><summary>Google Sheets · дорожная карта</summary>${typeof sheetsPanel === 'function' ? sheetsPanel() : ''}</details>`;
}

document.addEventListener('click', event => {
  const b = event.target.closest('[data-gantt-scale]');
  if (!b) return;
  ganttScale = b.dataset.ganttScale === 'week' ? 'week' : 'day';
  if (page === 'project-roadmap') { render(); ganttScrollToToday(); }
});

function ganttScrollToToday() {
  const wrap = document.querySelector('.gantt-wrap');
  const g = document.querySelector('.gantt');
  if (!wrap || !g) return;
  const left = g.querySelector('.g-left');
  if (left) g.style.setProperty('--g-left-w', left.offsetWidth + 'px');
  // Показываем шкалу с начала диапазона.
  wrap.scrollLeft = 0;
  ganttScrollToFocus();
}

// Если весь период не помещается, прокручиваем шкалу так, чтобы были видны начало работ и «сегодня».
function ganttScrollToFocus() {
  const wrap = document.querySelector('.gantt-wrap');
  const g = document.querySelector('.gantt');
  if (!wrap || !g) return;
  const left = g.querySelector('.g-left');
  if (left) g.style.setProperty('--g-left-w', left.offsetWidth + 'px');
  const visible = wrap.clientWidth - (left ? left.offsetWidth : 0);
  const todayX = Number(g.dataset.todayX) || 0;
  const focusX = Number(g.dataset.focusX) || 0;
  if (todayX + 16 <= visible) { wrap.scrollLeft = 0; return; }
  wrap.scrollLeft = Math.max(0, Math.min(focusX - 8, todayX + 16 - visible));
}
if (typeof window !== 'undefined') window.addEventListener('resize', () => { if (typeof page !== 'undefined' && page === 'project-roadmap') ganttScrollToFocus(); });
