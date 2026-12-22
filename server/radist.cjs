const crypto = require('node:crypto');
const {M, Inbox} = require('./models.cjs');
const store = require('./store.cjs');
const {upgradeInPlace, updateRecordRevisions} = require('./guard.cjs');
const {command} = require('./service.cjs');
const {HttpError} = require('./errors.cjs');

const DEFAULT_API_BASE = 'https://api.radist.online/v2';
const DEFAULT_CACHE_TTL_MS = 60_000;

const CHANNEL_META = {
  telegram: {
    id: 'radist_telegram',
    provider: 'radist',
    name: 'Telegram (корп.)',
    mode: 'radist',
    connectionTypes: new Set(['telegram']),
  },
  max: {
    id: 'radist_max',
    provider: 'radist',
    name: 'MAX (корп.)',
    mode: 'radist',
    connectionTypes: new Set(['max_personal', 'max_business']),
  },
};

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('8')) return '+7' + digits.slice(1);
  if (digits.length === 10) return '+7' + digits;
  if (digits.length >= 11 && digits.length <= 15) return '+' + digits;
  return '';
}

function extractTelegramUsername(client) {
  const raw = String(client?.socials || '');
  if (!raw) return '';
  const urlMatch = raw.match(/(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/([a-zA-Z][a-zA-Z0-9_]{3,31})(?:[/?#\s,;)]|$)/i);
  if (urlMatch && urlMatch[1] && !/^joinchat$/i.test(urlMatch[1])) {
    return urlMatch[1].toLowerCase();
  }
  const atMatch = raw.match(/(?:^|[\s,;(])@([a-zA-Z][a-zA-Z0-9_]{3,31})(?:[\s,;)]|$)/);
  if (atMatch && atMatch[1]) return atMatch[1].toLowerCase();
  return '';
}

function normalizeUsername(value) {
  const clean = String(value || '').trim().replace(/^@+/, '').toLowerCase();
  return /^[a-z][a-z0-9_]{3,31}$/.test(clean) ? clean : '';
}

function timingSafeSecretEqual(expected, actual) {
  const exp = String(expected || '');
  const act = String(actual || '');
  if (!exp || !act) return false;
  const a = Buffer.from(exp, 'utf8');
  const b = Buffer.from(act, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function ensureRadistChannels(state) {
  Inbox.upgrade(state);
  for (const meta of Object.values(CHANNEL_META)) {
    if (!state.messengerChannels.some(c => c.id === meta.id)) {
      state.messengerChannels.push({
        id: meta.id,
        provider: meta.provider,
        name: meta.name,
        mode: meta.mode,
        status: 'connected',
      });
    }
  }
}

function mapConnectionChannel(type) {
  const t = String(type || '').toLowerCase();
  if (CHANNEL_META.telegram.connectionTypes.has(t)) return 'telegram';
  if (CHANNEL_META.max.connectionTypes.has(t)) return 'max';
  return '';
}

function extractMessageText(message) {
  if (!message || typeof message !== 'object') return '';
  if (typeof message.text === 'string' && message.text.trim()) return message.text.trim();
  if (message.text && typeof message.text.text === 'string' && message.text.text.trim()) return message.text.text.trim();
  if (message.image) return message.image.caption ? '[Изображение] ' + message.image.caption : '[Изображение]';
  if (message.file) return message.file.name ? '[Файл: ' + message.file.name + ']' : '[Файл]';
  if (message.voice) return '[Голосовое сообщение]';
  if (message.audio) return '[Аудио]';
  if (message.video) return message.video.caption ? '[Видео] ' + message.video.caption : '[Видео]';
  return '';
}

function createRadist(options = {}) {
  const db = options.db;
  const apiKey = String(options.apiKey || '').trim();
  const companyId = String(options.companyId || '').trim();
  const webhookSecret = String(options.webhookSecret || '').trim();
  const apiBase = String(options.apiBase || DEFAULT_API_BASE).trim().replace(/\/$/, '');
  const publicBaseUrl = String(options.publicBaseUrl || '').trim().replace(/\/$/, '');
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const cacheTtlMs = Number.isFinite(options.cacheTtlMs) ? options.cacheTtlMs : DEFAULT_CACHE_TTL_MS;

  let connectionsCache = {at: 0, connections: null};

  function isConfigured() {
    return Boolean(apiKey && companyId);
  }

  async function apiRequest(method, apiPath, body) {
    if (!isConfigured()) {
      throw new HttpError(400, 'Radist.Online не подключён — добавьте RADIST_API_KEY и RADIST_COMPANY_ID');
    }
    if (typeof fetchImpl !== 'function') {
      throw new HttpError(500, 'HTTP-клиент недоступен');
    }
    const headers = {
      'X-Api-Key': apiKey,
      'Accept': 'application/json',
    };
    const init = {method, headers};
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      init.signal = AbortSignal.timeout(15000);
    }
    let response;
    try {
      response = await fetchImpl(apiBase + apiPath, init);
    } catch (err) {
      throw new HttpError(502, 'Не удалось связаться с Radist.Online: ' + (err?.message || 'сетевая ошибка'));
    }
    const rawText = await response.text();
    let json = null;
    try { json = rawText ? JSON.parse(rawText) : null; } catch {}
    if (!response.ok) {
      const detail = json?.detail || json?.message || json?.error || rawText.slice(0, 200) || ('HTTP ' + response.status);
      const msg = typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 200);
      throw new HttpError(response.status >= 400 && response.status < 500 ? 400 : 502, 'Radist.Online: ' + msg);
    }
    return json;
  }

  function sanitizeConnection(conn) {
    const channel = mapConnectionChannel(conn?.type);
    if (!channel) return null;
    const statusType = String(conn?.last_status?.status_type || '').toLowerCase();
    const active = !statusType || statusType === 'good';
    return {
      id: Number(conn.id),
      name: String(conn.name || CHANNEL_META[channel].name),
      type: String(conn.type || ''),
      channel,
      active,
      phone: String(conn?.params?.phone || ''),
      username: String(conn?.params?.username || ''),
    };
  }

  async function fetchConnections(forceRefresh = false) {
    if (!isConfigured()) return [];
    const now = Date.now();
    if (!forceRefresh && connectionsCache.connections && (now - connectionsCache.at) < cacheTtlMs) {
      return connectionsCache.connections;
    }
    const data = await apiRequest('GET', '/companies/' + encodeURIComponent(companyId) + '/connections/?limit=100');
    const rawList = Array.isArray(data) ? data : (Array.isArray(data?.connections) ? data.connections : []);
    const list = rawList.map(sanitizeConnection).filter(Boolean);
    connectionsCache = {at: now, connections: list};
    return list;
  }

  async function getStatus({forceRefresh = false} = {}) {
    if (!isConfigured()) {
      return {
        configured: false,
        channels: {telegram: false, max: false},
        connections: [],
      };
    }
    try {
      const connections = await fetchConnections(forceRefresh);
      return {
        configured: true,
        channels: {
          telegram: connections.some(c => c.channel === 'telegram' && c.active),
          max: connections.some(c => c.channel === 'max' && c.active),
        },
        connections,
      };
    } catch (err) {
      return {
        configured: true,
        channels: {telegram: false, max: false},
        connections: [],
        error: err?.message || 'Ошибка проверки статуса Radist.Online',
      };
    }
  }

  async function send(user, body = {}) {
    if (!isConfigured()) {
      throw new HttpError(400, 'Radist.Online не подключён — обратитесь к администратору');
    }
    const channel = String(body.channel || '').trim().toLowerCase();
    const meta = CHANNEL_META[channel];
    if (!meta) throw new HttpError(400, 'Укажите канал: telegram или max');
    const clientId = String(body.clientId || '').trim();
    if (!clientId) throw new HttpError(400, 'Не указан клиент');
    const text = String(body.text || '').trim();
    if (!text) throw new HttpError(400, 'Введите текст сообщения');
    if (text.length > 4096) throw new HttpError(400, 'Сообщение слишком длинное (до 4096 символов)');

    const snapshot = db.transaction(() => {
      const state = store.load(db);
      upgradeInPlace(state);
      const actor = state.users.find(item => item.id === user.id);
      if (!actor) throw new HttpError(401, 'Пользователь не найден');
      const client = state.clients.find(item => item.id === clientId);
      if (!client || !M.canClient(state, actor, client)) throw new HttpError(403, 'Это не ваш клиент');
      if (!M.has(state, actor, 'inbox.reply')) throw new HttpError(403, 'Отправка клиентам отключена в ваших правах');
      const existing = (state.conversations || []).find(
        c => c.clientId === client.id && c.channelId === meta.id && !c.demo
      );
      return {
        actor,
        client,
        existingChatId: existing?.externalChatId ? String(existing.externalChatId) : '',
        existingConnectionId: Number(existing?.radistConnectionId) || 0,
      };
    });

    let connectionId = Number(body.connectionId) || snapshot.existingConnectionId || 0;
    if (!connectionId) {
      const connections = await fetchConnections(false);
      const matched = connections.find(c => c.channel === channel && c.active) || connections.find(c => c.channel === channel);
      if (!matched) {
        throw new HttpError(400, 'В Radist.Online нет активного подключения для канала ' + meta.name);
      }
      connectionId = matched.id;
    }

    let chatId = 0;
    if (snapshot.existingChatId && /^\d+$/.test(snapshot.existingChatId) && (!body.connectionId || Number(body.connectionId) === snapshot.existingConnectionId)) {
      chatId = Number(snapshot.existingChatId);
    } else {
      const phone = normalizePhone(snapshot.client.phone);
      const username = channel === 'telegram' ? extractTelegramUsername(snapshot.client) : '';
      if (channel === 'telegram' && !phone && !username) {
        throw new HttpError(400, 'У клиента не указан телефон или Telegram username');
      }
      if (channel === 'max' && !phone) {
        throw new HttpError(400, 'У клиента не указан телефон для отправки в MAX');
      }
      const createPayload = {
        connection_id: connectionId,
        name: String(snapshot.client.name || snapshot.client.company || 'Клиент').trim().slice(0, 128) || 'Клиент',
      };
      if (phone) createPayload.phone = phone;
      if (username && username.length >= 5) createPayload.user_name = username;
      const created = await apiRequest(
        'POST',
        '/companies/' + encodeURIComponent(companyId) + '/messaging/chats/',
        createPayload
      );
      chatId = Number(created?.chat_id);
      if (!Number.isInteger(chatId) || chatId <= 0) {
        throw new HttpError(502, 'Radist.Online не вернул chat_id при создании чата');
      }
    }

    const sent = await apiRequest(
      'POST',
      '/companies/' + encodeURIComponent(companyId) + '/messaging/messages/',
      {
        chat_id: chatId,
        mode: 'async',
        message_type: 'text',
        text: {text},
      }
    );

    const externalMessageId = String(sent?.message?.message_id || '');
    const sentAt = sent?.message?.created_at || new Date().toISOString();

    const saved = command(db, user, (state, actor) => {
      ensureRadistChannels(state);
      const client = state.clients.find(item => item.id === snapshot.client.id);
      if (!client) throw new HttpError(404, 'Клиент не найден');
      let conversation = state.conversations.find(
        c => c.clientId === client.id && c.channelId === meta.id && !c.demo
      );
      if (!conversation) {
        conversation = {
          id: 'radist-' + client.id + '-' + channel,
          clientId: client.id,
          channelId: meta.id,
          demo: false,
          externalChatId: String(chatId),
          radistConnectionId: connectionId,
          readBy: {},
          createdAt: sentAt,
        };
        state.conversations.push(conversation);
      } else {
        conversation.externalChatId = String(chatId);
        conversation.radistConnectionId = connectionId;
      }

      const sequence = Math.max(
        0,
        ...state.externalMessages
          .filter(entry => entry.conversationId === conversation.id)
          .map(entry => Number(entry.sequence) || 0)
      ) + 1;

      state.externalMessages.push({
        id: 'rad-' + crypto.randomBytes(6).toString('hex'),
        conversationId: conversation.id,
        ...(externalMessageId ? {externalMessageId} : {}),
        authorId: actor.id,
        direction: 'outbound',
        channel,
        text,
        status: 'sent',
        at: sentAt,
        sequence,
      });

      conversation.readBy = conversation.readBy || {};
      conversation.readBy[actor.id] = sequence;

      client.notes = Array.isArray(client.notes) ? client.notes : [];
      const day = new Date().toISOString().slice(0, 10);
      client.notes.unshift(
        actor.name + ' · ' + day + ': Отправлено (' + meta.name + '). ' + text.slice(0, 160)
      );
    });

    return {
      ...saved,
      delivery: {
        status: 'sent',
        channel,
        channelId: meta.id,
        chatId: String(chatId),
        connectionId,
        messageId: externalMessageId,
      },
    };
  }

  async function registerWebhooks(user, body = {}) {
    if (!user || user.role !== 'admin') {
      throw new HttpError(403, 'Подключение вебхуков доступно только администратору');
    }
    if (!isConfigured()) {
      throw new HttpError(400, 'Radist.Online не подключён — добавьте RADIST_API_KEY и RADIST_COMPANY_ID');
    }
    if (!webhookSecret) {
      throw new HttpError(400, 'Не задан RADIST_WEBHOOK_SECRET в .env');
    }
    const baseUrl = String(body.publicBaseUrl || publicBaseUrl || '').trim().replace(/\/$/, '');
    if (!baseUrl) {
      throw new HttpError(400, 'Не задан PUBLIC_BASE_URL для адреса вебхука');
    }
    const targetUrl = baseUrl + '/api/radist/webhook/' + encodeURIComponent(webhookSecret);
    const requestedConnId = Number(body.connectionId) || 0;
    let targetConnectionIds = [];
    if (requestedConnId > 0) {
      targetConnectionIds = [requestedConnId];
    } else {
      const connections = await fetchConnections(true);
      targetConnectionIds = connections.map(c => c.id);
    }
    if (!targetConnectionIds.length) {
      throw new HttpError(400, 'В Radist.Online не найдено подключений Telegram или MAX');
    }

    const registered = [];
    for (const connId of targetConnectionIds) {
      const payload = {
        url: targetUrl,
        events: ['messages.create'],
        connection_id: connId,
      };
      if (targetUrl.startsWith('https://') && /^[A-Za-z0-9_-]{16,256}$/.test(webhookSecret)) {
        payload.secret = webhookSecret;
      }
      const created = await apiRequest(
        'POST',
        '/companies/' + encodeURIComponent(companyId) + '/webhooks/',
        payload
      );
      registered.push({
        connectionId: connId,
        webhookId: created?.id || null,
        events: created?.events || ['messages.create'],
      });
    }
    return {ok: true, registered};
  }

  function resolveChannelForConnection(connectionId, existingConv) {
    if (existingConv?.channelId === CHANNEL_META.max.id) return 'max';
    if (existingConv?.channelId === CHANNEL_META.telegram.id) return 'telegram';
    if (connectionId && Array.isArray(connectionsCache.connections)) {
      const found = connectionsCache.connections.find(c => c.id === connectionId);
      if (found) return found.channel;
    }
    return 'telegram';
  }

  function handleWebhook(secretFromUrl, headerSecret, payload = {}) {
    const validUrlSecret = timingSafeSecretEqual(webhookSecret, secretFromUrl);
    const validHeaderSecret = timingSafeSecretEqual(webhookSecret, headerSecret);
    if (!validUrlSecret && !validHeaderSecret) {
      throw new HttpError(403, 'Неверный секрет вебхука');
    }
    if (payload?.event_type !== 'messages.create') {
      return {ok: true, ignored: true};
    }

    const event = payload.event || {};
    const message = event.message || {};
    const connectionId = Number(event.connection_id) || 0;
    const chatId = String(event.chat_id ?? message.chat_id ?? '').trim();
    const externalMessageId = String(message.message_id || '').trim();
    if (!chatId || !externalMessageId) {
      return {ok: true, ignored: true};
    }

    const direction = message.direction === 'outbound' ? 'outbound' : 'inbound';
    const text = extractMessageText(message);
    const createdAt = message.created_at || new Date().toISOString();
    const authorPhone = normalizePhone(message.author?.phone || event.phone || '');
    const authorUsername = normalizeUsername(
      message.author?.username || event.username || message.author?.external_id || ''
    );
    const authorName = String(message.author?.name || '').trim();

    return db.transaction(() => {
      const state = store.load(db);
      upgradeInPlace(state);
      ensureRadistChannels(state);

      if (state.externalMessages.some(m => m.externalMessageId && String(m.externalMessageId) === externalMessageId)) {
        return {ok: true, duplicate: true};
      }

      const before = structuredClone(state);

      let conversation = state.conversations.find(
        c => !c.demo
          && String(c.externalChatId || '') === chatId
          && (c.channelId === CHANNEL_META.telegram.id || c.channelId === CHANNEL_META.max.id)
          && (!connectionId || !c.radistConnectionId || Number(c.radistConnectionId) === connectionId)
      );

      const channel = resolveChannelForConnection(connectionId, conversation);
      const channelId = CHANNEL_META[channel].id;

      let client = conversation?.clientId
        ? state.clients.find(c => c.id === conversation.clientId)
        : null;

      if (!client) {
        if (authorPhone) {
          client = state.clients.find(c => normalizePhone(c.phone) === authorPhone);
        }
        if (!client && authorUsername) {
          client = state.clients.find(c => extractTelegramUsername(c) === authorUsername);
        }
      }

      if (!conversation && client) {
        conversation = state.conversations.find(
          c => c.clientId === client.id && c.channelId === channelId && !c.demo
        );
      }

      if (!conversation) {
        conversation = {
          id: client ? ('radist-' + client.id + '-' + channel) : ('radist-unassigned-' + chatId),
          clientId: client ? client.id : '',
          channelId,
          demo: false,
          externalChatId: chatId,
          ...(connectionId ? {radistConnectionId: connectionId} : {}),
          ...(authorName ? {contactName: authorName} : {}),
          ...(authorPhone ? {contactPhone: authorPhone} : {}),
          readBy: {},
          createdAt,
        };
        state.conversations.push(conversation);
      } else {
        conversation.externalChatId = chatId;
        if (connectionId) conversation.radistConnectionId = connectionId;
        if (!conversation.clientId && client) conversation.clientId = client.id;
      }

      const sequence = Math.max(
        0,
        ...state.externalMessages
          .filter(entry => entry.conversationId === conversation.id)
          .map(entry => Number(entry.sequence) || 0)
      ) + 1;

      const msgId = 'rad-' + crypto.randomBytes(6).toString('hex');
      state.externalMessages.push({
        id: msgId,
        conversationId: conversation.id,
        externalMessageId,
        authorId: '',
        ...(authorName ? {authorName} : {}),
        direction,
        channel,
        text: text || '[Сообщение без текста]',
        status: direction === 'inbound' ? 'received' : 'sent',
        at: createdAt,
        sequence,
      });

      updateRecordRevisions(before, state);
      store.save(db, state);
      store.bump(db);

      return {
        ok: true,
        conversationId: conversation.id,
        clientId: conversation.clientId || '',
        messageId: msgId,
      };
    });
  }

  return {
    isConfigured,
    getStatus,
    send,
    registerWebhooks,
    handleWebhook,
    invalidateCache() { connectionsCache = {at: 0, connections: null}; },
  };
}

module.exports = {
  createRadist,
  normalizePhone,
  extractTelegramUsername,
  timingSafeSecretEqual,
  CHANNEL_META,
};
