// Приём писем клиентов в CRM по IMAP. Без сторонних библиотек: LOGIN, SELECT, UID FETCH, LOGOUT.
// Письма не помечаются прочитанными (BODY.PEEK). Сначала читаются только заголовки; целиком скачиваются
// только письма с адресов, которые есть в карточках клиентов. Остальная почта ящика в CRM не попадает.
const net = require('node:net');
const tls = require('node:tls');

const STATE_KEY = 'imap_state';
const MAX_BODY = 2 * 1024 * 1024;

function imapSettings(env = process.env) {
  const host = String(env.IMAP_HOST || '').trim();
  const user = String(env.IMAP_USER || env.SMTP_USER || '').trim();
  const pass = String(env.IMAP_PASS || env.SMTP_PASS || '');
  const port = Number(env.IMAP_PORT || 993);
  return {
    host, port, user, pass,
    secure: String(env.IMAP_SECURE || '1') !== '0',
    mailbox: String(env.IMAP_MAILBOX || 'INBOX').trim() || 'INBOX',
    pollSeconds: Math.max(30, Number(env.IMAP_POLL_SECONDS || 120)),
    configured: Boolean(host && user && pass),
    missing: [!host && 'IMAP_HOST', !user && 'IMAP_USER (или SMTP_USER)', !pass && 'IMAP_PASS (или SMTP_PASS)'].filter(Boolean),
  };
}

function quote(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

// Разбирает накопленный ответ сервера до строки с нужным тегом, учитывая литералы {n}.
function scan(buf, tag) {
  const items = [];
  let pos = 0;
  let current = '';
  const literals = [];
  while (pos < buf.length) {
    const idx = buf.indexOf('\r\n', pos);
    if (idx < 0) return null;
    const line = buf.slice(pos, idx).toString('latin1');
    const lit = line.match(/\{(\d+)\}$/);
    if (lit) {
      const size = Number(lit[1]);
      const start = idx + 2;
      if (buf.length < start + size) return null;
      current += line;
      literals.push(buf.slice(start, start + size));
      pos = start + size;
      continue;
    }
    current += line;
    items.push({text: current, literals: literals.splice(0)});
    current = '';
    pos = idx + 2;
    if (tag && line.startsWith(tag + ' ')) return {items, end: pos, status: line.slice(tag.length + 1).split(' ')[0], last: line};
    if (!tag && items.length) return {items, end: pos, status: 'OK', last: line};
  }
  return null;
}

function session(socket, timeoutMs = 30000) {
  let buf = Buffer.alloc(0);
  let waiter = null;
  let counter = 0;
  let closed = null;
  socket.on('data', chunk => { buf = Buffer.concat([buf, chunk]); check(); });
  socket.on('error', error => { closed = error; check(); });
  socket.on('close', () => { closed = closed || new Error('Почтовый сервер закрыл соединение'); check(); });
  function check() {
    if (!waiter) return;
    const found = scan(buf, waiter.tag);
    if (found) {
      buf = buf.slice(found.end);
      const done = waiter;
      waiter = null;
      clearTimeout(done.timer);
      done.resolve(found);
    } else if (closed) {
      const done = waiter;
      waiter = null;
      clearTimeout(done.timer);
      done.reject(closed);
    }
  }
  function wait(tag) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiter = null; reject(new Error('Почтовый сервер не ответил вовремя')); }, timeoutMs);
      waiter = {tag, resolve, reject, timer};
      check();
    });
  }
  async function run(command, label) {
    const tag = 'A' + (++counter);
    socket.write(tag + ' ' + command + '\r\n');
    const result = await wait(tag);
    if (result.status !== 'OK') {
      const error = new Error((label || 'Команда почты') + ': ' + result.last.slice(tag.length + 1).slice(0, 160));
      error.imap = result.status;
      throw error;
    }
    return result;
  }
  return {greeting: () => wait(''), run, close: () => socket.destroy()};
}

// ---------- разбор письма ----------

function decodeBytes(bytes, charset) {
  const name = String(charset || 'utf-8').toLowerCase().replace(/^"|"$/g, '');
  try { return new TextDecoder(name === 'utf8' ? 'utf-8' : name).decode(bytes); }
  catch { return new TextDecoder('utf-8').decode(bytes); }
}

function qpBytes(text, header = false) {
  const source = header ? String(text).replace(/_/g, ' ') : String(text).replace(/=\r?\n/g, '');
  const out = [];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '=' && /^[0-9A-Fa-f]{2}$/.test(source.slice(i + 1, i + 3))) {
      out.push(parseInt(source.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const code = source.charCodeAt(i);
      if (code < 256) out.push(code);
      else for (const b of Buffer.from(ch, 'utf8')) out.push(b);
    }
  }
  return Buffer.from(out);
}

function decodeWords(value) {
  return String(value || '')
    .replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, charset, enc, text) => {
      const bytes = enc.toUpperCase() === 'B' ? Buffer.from(text, 'base64') : qpBytes(text, true);
      return decodeBytes(bytes, charset);
    });
}

function splitHead(raw) {
  const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'latin1');
  let idx = buffer.indexOf('\r\n\r\n');
  let gap = 4;
  if (idx < 0) { idx = buffer.indexOf('\n\n'); gap = 2; }
  if (idx < 0) return {head: buffer.toString('latin1'), body: Buffer.alloc(0)};
  return {head: buffer.slice(0, idx).toString('latin1'), body: buffer.slice(idx + gap)};
}

function headers(head) {
  const out = {};
  for (const line of String(head).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i < 1) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    let value = line.slice(i + 1).trim();
    if (/[\x80-\xff]/.test(value)) {
      const utf = Buffer.from(value, 'latin1').toString('utf8');
      if (!utf.includes('\uFFFD')) value = utf;
    }
    if (!(key in out)) out[key] = value;
  }
  return out;
}

function param(value, name) {
  const match = String(value || '').match(new RegExp(name + '\\s*=\\s*("([^"]*)"|[^;\\s]+)', 'i'));
  return match ? (match[2] ?? match[1]) : '';
}

function htmlToText(html) {
  return String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n');
}

function partText(raw, depth = 0) {
  const {head, body} = splitHead(raw);
  const h = headers(head);
  const type = String(h['content-type'] || 'text/plain').toLowerCase();
  if (type.startsWith('multipart/') && depth < 6) {
    const boundary = param(h['content-type'], 'boundary');
    if (!boundary) return {plain: '', html: ''};
    const text = body.toString('latin1');
    const chunks = text.split('--' + boundary).slice(1);
    let plain = '';
    let html = '';
    for (const chunk of chunks) {
      if (chunk.startsWith('--')) break;
      const part = partText(Buffer.from(chunk.replace(/^\r?\n/, ''), 'latin1'), depth + 1);
      if (!plain && part.plain) plain = part.plain;
      if (!html && part.html) html = part.html;
    }
    return {plain, html};
  }
  if (/attachment/i.test(h['content-disposition'] || '')) return {plain: '', html: ''};
  if (!type.startsWith('text/')) return {plain: '', html: ''};
  const encoding = String(h['content-transfer-encoding'] || '').toLowerCase();
  const bytes = encoding === 'base64' ? Buffer.from(body.toString('latin1').replace(/\s+/g, ''), 'base64')
    : encoding === 'quoted-printable' ? qpBytes(body.toString('latin1')) : body;
  const text = decodeBytes(bytes, param(h['content-type'], 'charset') || 'utf-8');
  return type.startsWith('text/html') ? {plain: '', html: htmlToText(text)} : {plain: text, html: ''};
}

// Отрезает цитату предыдущего письма, чтобы в CRM попал только ответ клиента.
function stripQuote(text) {
  const out = [];
  for (const line of String(text || '').replace(/\r\n/g, '\n').split('\n')) {
    if (/^-{2,}\s*(Original Message|Исходное сообщение|Пересылаемое сообщение)/i.test(line.trim())) break;
    if (/(пишет|написал\(а\)|wrote)\s*:\s*$/i.test(line.trim()) && out.length) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function address(value) {
  const decoded = decodeWords(value);
  const email = (decoded.match(/<([^<>\s@]+@[^<>\s@]+)>/) || decoded.match(/([^\s<>"',;:]+@[^\s<>"',;:]+)/) || [])[1] || '';
  const name = decoded.replace(/<[^>]*>/, '').replace(/"/g, '').trim();
  return {email: email.toLowerCase(), name: name && name.toLowerCase() !== email.toLowerCase() ? name : ''};
}

function parseMessage(raw) {
  const {head} = splitHead(raw);
  const h = headers(head);
  const from = address(h.from || '');
  const text = partText(raw);
  const body = stripQuote(text.plain || text.html || '');
  const date = Date.parse(h.date || '');
  return {
    from: from.email,
    fromName: from.name,
    subject: decodeWords(h.subject || '').slice(0, 300),
    messageId: String(h['message-id'] || '').slice(0, 300),
    date: Number.isFinite(date) ? new Date(date).toISOString() : new Date().toISOString(),
    text: body.slice(0, 8000),
  };
}

// ---------- опрос ящика ----------

function createMailInbox({db, settings, connect, onMessage, knownSender, log = () => {}}) {
  let timer = null;
  let stopped = true;
  let busy = false;
  let last = {at: '', ok: null, error: '', imported: 0};

  function readState() {
    try { return JSON.parse(db.get('SELECT value FROM app_settings WHERE key = ?', STATE_KEY)?.value || '{}'); }
    catch { return {}; }
  }
  function writeState(value) {
    db.run('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', STATE_KEY, JSON.stringify(value));
  }
  function open() {
    if (connect) return connect(settings);
    if (settings.secure) return tls.connect({host: settings.host, port: settings.port, servername: settings.host});
    return net.connect({host: settings.host, port: settings.port});
  }

  async function pollOnce() {
    if (!settings.configured) return {skipped: true};
    if (busy) return {busy: true};
    busy = true;
    const socket = open();
    const imap = session(socket);
    let imported = 0;
    try {
      await imap.greeting();
      await imap.run('LOGIN ' + quote(settings.user) + ' ' + quote(settings.pass), 'Вход в почту').catch(error => {
        throw new Error('Почта не приняла логин или пароль для IMAP. Нужен пароль приложения с доступом к IMAP.' + (error.imap ? '' : ' ' + error.message));
      });
      const selected = await imap.run('EXAMINE ' + quote(settings.mailbox), 'Папка почты');
      const all = selected.items.map(item => item.text).join('\n');
      const validity = Number((all.match(/UIDVALIDITY (\d+)/i) || [])[1] || 0);
      const next = Number((all.match(/UIDNEXT (\d+)/i) || [])[1] || 0);
      const saved = readState();
      if (!saved.validity || saved.validity !== validity) {
        // Первое подключение: старые письма не тянем, начинаем с новых.
        writeState({validity, last: Math.max(0, next - 1), since: new Date().toISOString()});
      } else if (next - 1 > saved.last) {
        const heads = await imap.run('UID FETCH ' + (saved.last + 1) + ':* (UID RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM)])', 'Заголовки писем');
        const list = [];
        for (const item of heads.items) {
          const uid = Number((item.text.match(/UID (\d+)/i) || [])[1] || 0);
          if (!uid || uid <= saved.last) continue;
          const size = Number((item.text.match(/RFC822\.SIZE (\d+)/i) || [])[1] || 0);
          const head = item.literals[0] ? headers(item.literals[0].toString('latin1')) : {};
          list.push({uid, size, from: address(head.from || '').email});
        }
        let top = saved.last;
        for (const row of list.sort((a, b) => a.uid - b.uid)) {
          top = Math.max(top, row.uid);
          if (!row.from || !knownSender(row.from)) continue;
          const part = row.size > MAX_BODY ? 'BODY.PEEK[HEADER]' : 'BODY.PEEK[]';
          const full = await imap.run('UID FETCH ' + row.uid + ' (UID ' + part + ')', 'Письмо');
          const raw = full.items.find(item => item.literals.length)?.literals[0];
          if (!raw) continue;
          const message = parseMessage(raw);
          if (row.size > MAX_BODY) message.text = (message.text ? message.text + '\n\n' : '') + 'Письмо большое (с вложениями) — откройте его в почте.';
          message.uid = row.uid;
          try { if (onMessage(message)) imported += 1; }
          catch (error) { log('[mail-in] message skipped: ' + String(error?.message || error).slice(0, 160)); }
        }
        writeState({...saved, last: Math.max(top, next - 1)});
      }
      await imap.run('LOGOUT', 'Выход').catch(() => {});
      last = {at: new Date().toISOString(), ok: true, error: '', imported: last.imported + imported};
      return {imported};
    } catch (error) {
      last = {...last, at: new Date().toISOString(), ok: false, error: String(error?.message || error).slice(0, 240)};
      throw error;
    } finally {
      imap.close();
      busy = false;
    }
  }

  function start() {
    if (!settings.configured) return;
    stopped = false;
    const tick = async () => {
      if (stopped) return;
      try { await pollOnce(); } catch (error) { log('[mail-in] ' + String(error?.message || error).slice(0, 200)); }
      if (!stopped) timer = setTimeout(tick, settings.pollSeconds * 1000);
    };
    timer = setTimeout(tick, 3000);
  }
  function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
  }
  function status() {
    return {configured: settings.configured, missing: settings.missing, host: settings.host, lastCheck: last.at, ok: last.ok, error: last.error, imported: last.imported};
  }
  return {pollOnce, start, stop, status, settings};
}

module.exports = {imapSettings, createMailInbox, parseMessage, stripQuote, decodeWords, scan};
