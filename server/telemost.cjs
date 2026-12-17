const {HttpError} = require('./errors.cjs');
const {Communications, M} = require('./models.cjs');
const {command} = require('./service.cjs');
const {workspacePayload} = require('./guard.cjs');

const endpoint = 'https://cloud-api.yandex.net/v1/telemost-api/conferences';
const jobs = new WeakMap();

function validLink(value, status) {
  const url = Communications.meetingUrl('telemost', value);
  if (!url || url.port || url.pathname === '/' || value.length > 4096) {
    throw new HttpError(status, status === 400 ? 'Укажите HTTPS-ссылку на встречу Телемоста' :
      'Ответ Телемоста без корректной ссылки. Проверьте встречу до повтора.');
  }
  return url.href;
}

async function createRoom(ctx, ownerId, record = false) {
  if (!ctx.telemostToken) throw new HttpError(400, 'Не задан TELEMOST_OAUTH_TOKEN. Вставьте ссылку вручную.');
  const body = {waiting_room_level: 'PUBLIC', is_auto_cloud_recording_enabled: record};
  if (ctx.telemostCohosts && ownerId) {
    let email;
    try { email = JSON.parse(ctx.telemostCohosts)?.[ownerId]; } catch { email = false; }
    if (email !== undefined) {
      if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email)) {
        throw new HttpError(500, 'Проверьте настройку соорганизаторов Телемоста');
      }
      body.cohosts = [{email}];
    }
  }
  const call = async () => {
    try {
      const response = await (ctx.telemostFetch || globalThis.fetch)(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: {Authorization: 'OAuth ' + ctx.telemostToken, 'Content-Type': 'application/json'},
        body: JSON.stringify(body),
      });
      return {status: response.status, ok: response.ok, data: response.ok ? await response.json() : null};
    } catch {
      throw new HttpError(502, 'Результат неизвестен. Проверьте встречу в Телемосте до повтора.');
    }
  };
  let result = await call();
  // Preserve the presale fallback only after an explicit refusal of recording.
  if (!result.ok && record && [400, 402, 403].includes(result.status)) {
    delete body.is_auto_cloud_recording_enabled;
    result = await call();
  }
  if (!result.ok) {
    if ([401, 403].includes(result.status)) throw new HttpError(502, 'Телемост отклонил доступ. Проверьте токен и права приложения.');
    throw new HttpError(502, 'Ошибка Телемоста (HTTP ' + result.status + '). Проверьте встречу до повтора.');
  }
  return validLink(result.data?.join_url, 502);
}

// Single CRM process. A failed local write can be retried without another POST.
async function once(db, key, create, save) {
  if (!jobs.has(db)) jobs.set(db, new Map());
  const pending = jobs.get(db);
  const old = pending.get(key);
  if (old?.busy) throw new HttpError(409, 'Встреча уже создаётся. Обновите карточку.');
  const job = {busy: true};
  pending.set(key, job);
  try {
    job.link = old?.link || await create();
    try {
      const result = save(job.link);
      pending.delete(key);
      return result;
    } catch (error) {
      job.busy = false;
      setTimeout(() => {
        if (pending.get(key) === job) pending.delete(key);
      }, 600000).unref();
      if (error instanceof HttpError && [401, 403, 409].includes(error.status)) throw error;
      throw new HttpError(503, 'Встреча создана. Не удалось сохранить ссылку. Повторите сохранение в течение 10 минут до перезапуска CRM.');
    }
  } catch (error) {
    if (job.busy) pending.delete(key);
    throw error;
  }
}

function checkDeal(state, actor, id, previousId) {
  const client = state.clients.find(item => item.id === id);
  if (!client || actor.active === false || !M.has(state, actor, 'clients.edit') ||
      !Communications.allowed(state, actor, 'client', id)) throw new HttpError(403, 'Нет доступа к встречам клиента');
  const latest = state.communications.findLast(item => item.entityType === 'client' && item.entityId === id &&
    item.kind === 'meeting' && item.provider === 'telemost' && item.link && Communications.validMeeting(item));
  if ((latest?.id || '') !== previousId) throw new HttpError(409, 'Список встреч изменился. Обновите карточку.');
  return client;
}

async function deal(db, user, id, input, ctx) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Неверные параметры встречи');
  const current = workspacePayload(db, user);
  const previous = input?.previousId ?? '';
  // The session summary omits individual permission overrides.
  const actor = current.state.users.find(person => person.id === user.id);
  if (!actor) throw new HttpError(403, 'Нет доступа к встречам клиента');
  const client = checkDeal(current.state, actor, id, previous);
  const manual = input?.link !== undefined;
  const link = manual ? validLink(input.link, 400) : '';
  const key = JSON.stringify(['deal', id, previous, client.ownerId]);
  const save = href => command(db, user, (state, actor) => {
    const fresh = checkDeal(state, actor, id, previous);
    if (fresh.ownerId !== client.ownerId) throw new HttpError(409, 'Менеджер изменился. Обновите карточку.');
    const exists = state.communications.some(item => item.entityType === 'client' && item.entityId === id &&
      item.provider === 'telemost' && Communications.sameMeetingUrl('telemost', item.link, href));
    if (!exists) Communications.prepare(state, actor, {
      entityType: 'client', entityId: id, kind: 'meeting', provider: 'telemost',
      title: 'Телемост · ' + fresh.name, link: href,
    });
  });
  if (manual) {
    if (jobs.get(db)?.get(key)?.busy) throw new HttpError(409, 'Дождитесь создания встречи');
    return save(link);
  }
  return once(db, key, () => createRoom(ctx, client.ownerId), save);
}

module.exports = {deal, createRoom, once};
