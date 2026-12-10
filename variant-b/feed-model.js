(function (root) {
  function textOf(value) {
    const raw = typeof value === 'string' ? value : (value?.text || '');
    return String(raw).replace(/\[\[[^\]]+\]\]/g, '').trim();
  }
  function whenOf(value, fallback) {
    const raw = typeof value === 'string' ? value : '';
    const dated = raw.match(/\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?/);
    return dated ? dated[0] : (fallback || '');
  }
  function clientFeed(state, client) {
    if (!client) return [];
    const items = [];
    // CRM-17: заметки больше не идут в ленту отдельными карточками — они в одном блоке «Заметки».
    // В ленте остаются только звонки (записи Sipuni), письма, Telegram.
    for (const note of client.notes || []) {
      if (!isCallNote(note)) continue;
      const info = callInfoOf(note);
      items.push({kind: 'call', label: 'Звонок', at: info.at || '', text: textOf(note), id: info.id, source: 'call', record: info.record});
    }
    for (const talk of state.communications || []) {
      if (talk.entityType === 'client' && talk.entityId === client.id) {
        items.push({kind: 'call', label: 'Звонок', at: talk.createdAt || '', text: textOf(talk.title || talk.note || ''), id: talk.id, source: 'call'});
      }
    }
    const email = String(client.email || '').trim().toLowerCase();
    for (const mail of state.outbox || []) {
      if (email && String(mail.to || '').trim().toLowerCase() === email) {
        items.push({kind: 'mail', label: 'Письмо', at: mail.createdAt || mail.at || '', text: textOf(mail.subject || mail.body || ''), id: mail.id, source: 'mail'});
      }
    }
    for (const conversation of state.conversations || []) {
      if (conversation.clientId !== client.id) continue;
      const channel = conversation.channel === 'mail' || conversation.provider === 'mail' ? 'mail' : 'telegram';
      for (const message of state.externalMessages || []) {
        if (message.conversationId !== conversation.id || message.status === 'draft') continue;
        items.push({kind: channel, label: channel === 'mail' ? 'Письмо' : 'Telegram', at: message.at || '', text: textOf(message.text), id: message.id, source: 'message'});
      }
    }
    items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return items;
  }

  // ---------- CRM-17: одно окно заметок и «Данные из базы» ----------
  // Служебные поля из импортированной базы. Они хранятся в client.notes, но показываются компактно в «Данные из базы».
  const BASE_LABELS = /^(Рубрика|Подрубрика|Тип подрубрики.*|Город|Район города|Регион|Федеральный округ|Дата отчёта|Дата отчета|Все телефоны|Все email|Примечание|Дозвонились по|Категория|Адрес компании|Адрес и почтовый индекс компании|Адрес|Часовой пояс|Рейтинг компании в Интернете|Примерное число отзывов в Интернете|Статус в исходной базе|Часы работы компании по местному времени|Заголовок сайта \(title\)|Описание сайта \(description\)|Объединено строк файла.*|Выручка \(тыс\. руб\.\)|Тип компании|Численность сотрудников \(чел\.\)|ИНН|ОГРН|Детализация компании|Руководитель \(по ЕГРЮЛ\)|Email найден в комментарии|Ссылка на аудиозапись разговора|Название|Сайт|Viber компании|Колонка \d+|Контакт найден.*|Сайты и мессенджеры \(исходные данные\)|Проверьте контакт|Комментарий из базы)$/i;
  const rawOf = value => typeof value === 'string' ? value : String(value?.text || '');
  const marker = (raw, name) => (raw.match(new RegExp('\\[\\[' + name + ':([^\\]]+)\\]\\]')) || [])[1] || '';
  const pad = n => String(n).padStart(2, '0');
  // Московское/владивостокское время не важно: показываем в часовом поясе студии (Владивосток, UTC+10).
  function vlParts(date) {
    const parts = new Intl.DateTimeFormat('en-GB', {timeZone: 'Asia/Vladivostok', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'}).formatToParts(date);
    const g = t => parts.find(p => p.type === t).value;
    return {y: g('year'), m: g('month'), d: g('day'), hh: g('hour') === '24' ? '00' : g('hour'), mm: g('minute')};
  }
  // Приводит дату к строке для сортировки YYYY-MM-DDTHH:MM (владивостокское время) и к подписи dd.mm.yyyy[ hh:mm].
  function normDate(value) {
    const v = String(value || '').trim();
    if (!v) return null;
    let m = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/);
    if (m) {
      if (m[4] && m[6]) { const p = vlParts(new Date(v.replace(' ', 'T'))); return {sort: `${p.y}-${p.m}-${p.d}T${p.hh}:${p.mm}`, label: `${p.d}.${p.m}.${p.y} ${p.hh}:${p.mm}`}; }
      if (m[4]) return {sort: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`, label: `${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]}`};
      return {sort: `${m[1]}-${m[2]}-${m[3]}T00:00`, label: `${m[3]}.${m[2]}.${m[1]}`};
    }
    m = v.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})(?:[ T](\d{1,2}):(\d{2}))?/);
    if (m) { const d = pad(m[1]), mo = pad(m[2]); return m[4] ? {sort: `${m[3]}-${mo}-${d}T${pad(m[4])}:${m[5]}`, label: `${d}.${mo}.${m[3]} ${pad(m[4])}:${m[5]}`} : {sort: `${m[3]}-${mo}-${d}T00:00`, label: `${d}.${mo}.${m[3]}`}; }
    return null;
  }
  function isCallNote(note) { return /\[\[call:/.test(rawOf(note)); }
  // Звонок Sipuni: id из маркера, время — из unix-времени в id звонка (1796709367.25…) или из маркера.
  function callInfoOf(note) {
    const raw = rawOf(note);
    const id = marker(raw, 'call');
    const record = marker(raw, 'record');
    let at = marker(raw, 'call-at');
    if (!at) { const u = id.match(/^(\d{10})(?:\.\d+)?$/); if (u) { const p = vlParts(new Date(Number(u[1]) * 1000)); at = `${p.y}-${p.m}-${p.d}T${p.hh}:${p.mm}:00+10:00`; } }
    return {id, record, at};
  }
  function baseLabelOf(raw) {
    const text = raw.replace(/\[\[[^\]]+\]\]/g, '').trim();
    const m = text.match(/^([^:\n]{1,80}):\s*([\s\S]*)$/);
    if (!m) return null;
    const label = m[1].trim();
    if (/^Дата$/i.test(label)) return null; // «Дата:16.11.2026: …» — комментарий оператора, это заметка
    return BASE_LABELS.test(label) ? {label, value: m[2].trim()} : null;
  }
  function recordingDateOf(value) {
    let v = String(value || '');
    try { v = decodeURIComponent(v); } catch {}
    const m = v.match(/(\d{4}-\d{2}-\d{2})[ _](\d{2})[:\-.](\d{2})(?:[:\-.](\d{2}))?/);
    return m ? `${m[1]}T${m[2]}:${m[3]}:00+10:00` : '';
  }
  // Разбирает client.notes на три части: звонки (лента), служебные данные базы, заметки.
  function splitClientNotes(client) {
    const calls = [], base = [], notes = [];
    (client?.notes || []).forEach((note, index) => {
      const raw = rawOf(note);
      if (isCallNote(note)) { calls.push({index, raw, ...callInfoOf(note)}); return; }
      const baseField = baseLabelOf(raw);
      if (baseField) {
        const item = {index, label: baseField.label, value: baseField.value};
        if (/^Ссылка на аудиозапись/i.test(baseField.label)) { item.recording = true; item.at = recordingDateOf(baseField.value); item.id = 'rec-' + index; }
        base.push(item); return;
      }
      // Заметка. Время создания: маркер [[at:…]] или «Автор · 2026-12-07[ 14:30]: текст».
      let created = normDate(marker(raw, 'at'));
      let text = raw.replace(/\[\[[^\]]+\]\]/g, '').trim();
      let author = '';
      const am = text.match(/^([^·\n]{1,60}?)\s+·\s+(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?|\d{1,2}\.\d{1,2}\.\d{4}(?:\s+\d{1,2}:\d{2})?):\s*([\s\S]*)$/);
      if (am) { author = am[1].trim(); if (!created) created = normDate(am[2]); text = am[3].trim(); }
      const dm = text.match(/^Дата:\s*(\d{1,2}[.\-/]\d{1,2}[.\-/]\d{4}):\s*([\s\S]*)$/);
      if (dm) { if (!created) created = normDate(dm[1]); text = dm[2].trim(); }
      if (!created) { const tail = text.match(/(?:·|\s)\s*(\d{4}-\d{2}-\d{2})\s*$/); if (tail) created = normDate(tail[1]); }
      const forCall = marker(raw, 'for-call');
      const callAt = normDate(marker(raw, 'call-at'));
      notes.push({index, raw, text, author, created, forCall, callAt});
    });
    // Звонки клиента — чтобы подписать заметку датой звонка, даже если время звонка не записано в маркере.
    const callTimes = new Map();
    for (const c of calls) if (c.id) callTimes.set(c.id, c.at);
    for (const b of base) if (b.recording) callTimes.set(b.id, b.at);
    for (const n of notes) {
      if (n.forCall && !n.callAt && callTimes.get(n.forCall)) n.callAt = normDate(callTimes.get(n.forCall));
    }
    // Новые сверху: по времени создания; без времени — по позиции (новые дописываются в начало массива).
    notes.sort((a, b) => {
      const ka = a.created?.sort || '', kb = b.created?.sort || '';
      if (ka && kb && ka !== kb) return kb.localeCompare(ka);
      if (ka && !kb) return -1;
      if (!ka && kb) return 1;
      return a.index - b.index;
    });
    return {calls, base, notes};
  }
  function buildNote({text, author, at, forCall, callAt}) {
    const clean = String(text || '').replace(/\[\[|\]\]/g, '').trim();
    const stamp = normDate(at);
    const human = stamp ? stamp.label.replace(/^(\d{2}\.\d{2}\.\d{4}).*$/, '$1') : '';
    let prefix = `[[at:${at}]]`;
    if (forCall) prefix += `[[for-call:${forCall}]]`;
    if (callAt) prefix += `[[call-at:${callAt}]]`;
    const iso = stamp ? stamp.sort.replace('T', ' ') : String(at || '');
    return `${prefix}${author ? author + ' · ' : ''}${iso}: ${clean}`;
  }

  function projectFeed(state, projectId) {
    return (state.messages || []).filter(message => message.projectId === projectId).map(message => ({
      kind: 'team', label: 'Команда', at: message.at || '', text: textOf(message.text), id: message.id, from: message.from, to: message.to, source: 'team',
    })).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }
  const api = {clientFeed, projectFeed, splitClientNotes, buildNote, normDate, callInfoOf};
  if (typeof module !== 'undefined') module.exports = api;
  root.ClientFeed = api;
})(globalThis);
