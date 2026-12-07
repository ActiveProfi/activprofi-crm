const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const {start} = require('./app.cjs');
const {command} = require('./service.cjs');
const agent = require('./kp-agent.cjs');

const browser = {'X-Requested-With': 'ActivProfi'};

function request(port, method, pathname, {body, cookie} = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({hostname: '127.0.0.1', port, path: pathname, method, headers: {'Content-Type': 'application/json', ...browser, ...(cookie ? {Cookie: cookie} : {}), ...(data ? {'Content-Length': data.length} : {})}}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json; try { json = JSON.parse(text); } catch { json = {raw: text}; }
        const setCookie = res.headers['set-cookie'];
        resolve({status: res.statusCode, json, cookie: Array.isArray(setCookie) ? setCookie[0] : (setCookie || '')});
      });
    });
    req.on('error', reject);
    req.end(data || undefined);
  });
}

async function login(port, loginName, password) {
  const response = await request(port, 'POST', '/api/auth/login', {body: {login: loginName, password}});
  assert.equal(response.status, 200, JSON.stringify(response.json));
  return response.cookie.split(';')[0];
}

// Минимальный docx: zip с word/document.xml (сжатие deflate).
function makeDocx(paragraphs) {
  const xml = Buffer.from('<?xml version="1.0"?><w:document xmlns:w="w"><w:body>' + paragraphs.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('') + '</w:body></w:document>');
  const data = zlib.deflateRawSync(xml);
  const name = Buffer.from('word/document.xml');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(xml.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20); central.writeUInt32LE(xml.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const centralOffset = local.length + name.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12); end.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

function modelAnswer(overrides = {}) {
  return {
    task: 'Учебный центр теряет вечерние заявки.',
    solution: 'ИИ-ассистент отвечает по программам и передаёт заявку менеджеру.',
    stages: '1. Обследование\n2. Настройка\n3. Запуск',
    timeline: 'от 3 недель',
    choice: 'Ассистент в двух мессенджерах',
    variants: [
      {name: 'Ассистент в одном мессенджере', duration: 'от 3 недель', promo: true, lines: [{code: 'P02', qty: 1}]},
      {name: 'Ассистент в двух мессенджерах', duration: 'от 4 недель', promo: true, lines: [{code: 'P02', qty: 1}, {code: 'P02-O1', qty: 1}, {code: 'P18', qty: 1}]},
    ],
    note: {prepared: 'Два варианта', missing: ['Отчество клиента'], decisions: [], risks: ['Промокод до 31.12.2026']},
    ...overrides,
  };
}

function mockFetch(answers, calls) {
  return async (url, init) => {
    calls.push({url, init, body: JSON.parse(init.body)});
    const next = answers.shift();
    if (next instanceof Error) throw next;
    if (next && next.status) return {ok: false, status: next.status, text: async () => next.text || ''};
    return {ok: true, status: 200, text: async () => JSON.stringify({result: {alternatives: [{message: {role: 'assistant', text: typeof next === 'string' ? next : JSON.stringify(next)}, status: 'ALTERNATIVE_STATUS_FINAL'}], usage: {inputTextTokens: '20000', completionTokens: '900'}, modelVersion: 'test'}})};
  };
}

async function waitJob(port, cookie, jobId) {
  for (let i = 0; i < 100; i++) {
    const got = await request(port, 'GET', '/api/kp/agent/' + jobId, {cookie});
    if (got.json.status !== 'running') return got;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('job hang');
}

test('прайс агента: 18 позиций и 10 доп. опций, справочные цены совпадают с CRM', () => {
  assert.equal(agent.PRICE.filter(item => !item.option).length, 18);
  assert.equal(agent.PRICE.length, 28);
  const by = Object.fromEntries(agent.PRICE.map(item => [item.code, item]));
  assert.equal(by.P01.price, 65000); assert.equal(by.P02.price, 80000); assert.equal(by.P04.price, 200000); assert.equal(by.P06.price, 255000);
  assert.equal(by['P01-O1'].parent, 'P01');
  assert.match(agent.systemPrompt(), /КП-мастер/);
  assert.match(agent.systemPrompt(), /Ответь ОДНИМ JSON-объектом/);
});

test('проверка ответа: только позиции прайса, цены прайса, Контур без P02/P04, опции с основой, промокод по дате', () => {
  const now = new Date('2026-12-08T00:00:00Z');
  const result = agent.validateDraft({
    task: 'Задача', choice: 'нет такого',
    variants: [
      {name: 'Контур', promo: true, lines: [{code: 'P06'}, {code: 'p04'}, {code: 'Р02'}, {code: 'X99', name: 'Выдумка'}, {code: 'P18', price: 1}]},
      {name: 'Документы', promo: false, lines: [{code: 'P12'}, {code: 'P12-O1', qty: 2}, {code: 'P13-O1'}]},
      {name: 'Пусто', lines: [{code: 'нет'}]},
      {name: 'Четвёртый', lines: [{code: 'P01'}]},
    ],
    note: {prepared: 'Готово'},
  }, {now});
  assert.equal(result.draft.variants.length, 2);
  const [contour, docs] = result.draft.variants;
  assert.deepEqual(contour.lines.map(item => item.code), ['P06', 'P18']);
  assert.equal(contour.total, 295000);
  assert.equal(contour.discount, 10);
  assert.equal(contour.totalPromo, 265500);
  assert.deepEqual(docs.lines.map(item => [item.code, item.qty, item.price]), [['P12', 1, 120000], ['P12-O1', 2, 10000]]);
  assert.equal(docs.total, 140000);
  assert.equal(docs.discount, 0);
  assert.equal(result.draft.choice, 'Контур');
  assert.ok(result.warnings.some(item => /X99|Выдумка/.test(item)));
  assert.ok(result.warnings.some(item => /P04 убрана/.test(item)));
  assert.ok(result.warnings.some(item => /P13-O1 убрана/.test(item)));
  assert.ok(result.warnings.some(item => /первые три/.test(item)));
  assert.match(result.note, /Проверка CRM/);
  // форма: P06 -> Контур в справочнике, P18 отдельной строкой
  assert.deepEqual(result.form.variants[0].serviceIds, ['contour']);
  assert.equal(result.form.variants[0].prices.contour, 255000);
  assert.deepEqual(result.form.variants[0].extraLines, [{serviceId: 'P18', name: 'P18 Подключение онлайн-оплаты', price: 40000}]);
  const late = agent.validateDraft({variants: [{name: 'A', promo: true, lines: [{code: 'P01'}]}]}, {now: new Date('2027-01-02T00:00:00Z')});
  assert.equal(late.draft.variants[0].discount, 0);
  assert.throws(() => agent.validateDraft(null), /не в том формате/);
});

test('разбор JSON из ответа модели и коды позиций', () => {
  assert.deepEqual(agent.parseJson('```json\n{"a":1}\n```'), {a: 1});
  assert.deepEqual(agent.parseJson('Вот ответ: {"a":2} спасибо'), {a: 2});
  assert.equal(agent.parseJson('нет json'), null);
  assert.equal(agent.normalCode('p1'), 'P01');
  assert.equal(agent.normalCode('Р02-О1'), 'P02-O1');
});

test('текст документов: docx, txt, pdf через pdftotext и неподдерживаемый формат', async () => {
  const docx = makeDocx(['Описание пресейла', 'Клиент &amp; задача']);
  const fromDocx = await agent.documentText({name: 'presale.docx', data: 'data:application/octet-stream;base64,' + docx.toString('base64')});
  assert.match(fromDocx.text, /Описание пресейла\nКлиент & задача/);
  const fromTxt = await agent.documentText({name: 'tz.txt', data: 'data:text/plain;base64,' + Buffer.from('ТЗ: бот').toString('base64')});
  assert.equal(fromTxt.text, 'ТЗ: бот');
  const fromPdf = await agent.documentText({name: 'tz.pdf', data: 'data:application/pdf;base64,JVBERg=='}, {pdfText: async bytes => ({text: 'pdf ' + bytes.length})});
  assert.equal(fromPdf.text, 'pdf 4');
  const png = await agent.documentText({name: 'a.png', data: 'data:image/png;base64,AAAA'});
  assert.match(png.problem, /не читает/);
  const missing = await agent.documentText(null);
  assert.equal(missing.problem, 'файл не загружен');
});

test('эндпоинт агента: права, мок YandexGPT, данные проекта, черновик без сохранения', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-kp-agent-'));
  const calls = [];
  const answers = [];
  const app = await start({
    host: '127.0.0.1', port: 0, databasePath: path.join(dir, 'crm.sqlite'),
    seedDemo: true, seedPassword: 'demo-pass-1', adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Ксения',
    sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, telegramBotToken: '',
    ycApiKey: 'test-key-not-real', ycFolderId: 'folder-test', ycModel: 'yandexgpt/latest', ycFetch: mockFetch(answers, calls),
  });
  const log = console.log;
  const logged = [];
  console.log = (...args) => { logged.push(args.join(' ')); };
  try {
    command(app.db, {id: 'admin'}, state => {
      const project = state.projects.find(item => item.id === '1');
      project.kpManagerComment = 'Акцент на вечерних заявках, владелец ценит цифры.';
      state.materials.push({id: 'm-presale', projectId: '1', name: 'Описание пресейла.docx', role: 'presale', mime: 'application/octet-stream', data: 'data:application/octet-stream;base64,' + makeDocx(['Клиенту нужен ассистент в Telegram', 'пароль: Secret123']).toString('base64'), createdBy: 'admin', createdAt: '2026-12-07'});
      state.materials.push({id: 'm-tz', projectId: '1', name: 'ТЗ.txt', role: 'tz', mime: 'text/plain', data: 'data:text/plain;base64,' + Buffer.from('ТЗ: ответы по базе знаний, передача заявки').toString('base64'), createdBy: 'admin', createdAt: '2026-12-07'});
    });
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    const oleg = await login(app.port, 'oleg', 'demo-pass-1');
    const maria = await login(app.port, 'maria', 'demo-pass-1');
    const admin = await login(app.port, 'admin', 'admin-pass-1');

    assert.equal((await request(app.port, 'POST', '/api/kp/agent', {body: {clientId: '1'}})).status, 401);
    const pm = await request(app.port, 'POST', '/api/kp/agent', {cookie: maria, body: {clientId: '1'}});
    assert.equal(pm.status, 403);
    assert.match(pm.json.error, /администратору и менеджеру/);
    const foreign = await request(app.port, 'POST', '/api/kp/agent', {cookie: oleg, body: {clientId: '1'}});
    assert.equal(foreign.status, 403);
    assert.equal(calls.length, 0);

    const before = JSON.stringify((await request(app.port, 'GET', '/api/workspace', {cookie: admin})).json.state.clients.find(item => item.id === '1'));
    answers.push(modelAnswer());
    const started = await request(app.port, 'POST', '/api/kp/agent', {cookie: elena, body: {clientId: '1'}});
    assert.equal(started.status, 202, JSON.stringify(started.json));
    const done = await waitJob(app.port, elena, started.json.jobId);
    assert.equal(done.json.status, 'done', JSON.stringify(done.json));
    const result = done.json.result;
    assert.equal(result.draft.variants.length, 2);
    assert.equal(result.draft.variants[1].total, 145000);
    assert.equal(result.draft.variants[1].totalPromo, 130500);
    assert.equal(result.draft.choice, 'Ассистент в двух мессенджерах');
    assert.deepEqual(result.form.variants[1].prices, {assistant: 105000});
    assert.equal(result.form.variants[1].extraLines[0].serviceId, 'P18');
    assert.match(result.note, /Отчество клиента/);
    assert.equal(result.sources.presale.name, 'Описание пресейла.docx');
    assert.equal(result.sources.comment, true);

    // Что ушло в YandexGPT
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.equal(call.url, 'https://llm.api.cloud.yandex.net/foundationModels/v1/completion');
    assert.equal(call.init.headers.Authorization, 'Api-Key test-key-not-real');
    assert.equal(call.body.modelUri, 'gpt://folder-test/yandexgpt/latest');
    assert.equal(call.body.jsonObject, true);
    assert.match(call.body.messages[0].text, /КП-мастер/);
    const userText = call.body.messages[1].text;
    assert.match(userText, /Клиенту нужен ассистент в Telegram/);
    assert.match(userText, /ответы по базе знаний/);
    assert.match(userText, /Акцент на вечерних заявках/);
    assert.match(userText, /CRM и обработка заявок/);
    assert.doesNotMatch(userText, /Secret123/);
    assert.doesNotMatch(userText, /anna@example\.test|\+7 999/);

    // Ничего не сохранено
    const after = JSON.stringify((await request(app.port, 'GET', '/api/workspace', {cookie: admin})).json.state.clients.find(item => item.id === '1'));
    assert.equal(after, before);

    // Чужая задача не видна
    assert.equal((await request(app.port, 'GET', '/api/kp/agent/' + started.json.jobId, {cookie: oleg})).status, 404);

    // Ошибка ключа — понятный текст, без запасной модели
    answers.push({status: 401, text: '{"error":"bad key"}'});
    const bad = await request(app.port, 'POST', '/api/kp/agent', {cookie: admin, body: {clientId: '1'}});
    const badDone = await waitJob(app.port, admin, bad.json.jobId);
    assert.equal(badDone.json.status, 'error');
    assert.match(badDone.json.error, /отклонил ключ/);
    assert.equal(calls.length, 2);

    // 500 у основной модели -> запасная yandexgpt-lite
    answers.push({status: 500}, modelAnswer({variants: [{name: 'Бот', lines: [{code: 'P01'}]}]}));
    const retry = await request(app.port, 'POST', '/api/kp/agent', {cookie: admin, body: {clientId: '1'}});
    const retryDone = await waitJob(app.port, admin, retry.json.jobId);
    assert.equal(retryDone.json.status, 'done', JSON.stringify(retryDone.json));
    assert.equal(retryDone.json.result.model, 'yandexgpt-lite/latest');
    assert.equal(calls.at(-1).body.modelUri, 'gpt://folder-test/yandexgpt-lite/latest');

    // Не JSON от обеих моделей
    answers.push('просто текст', 'опять текст');
    const junk = await request(app.port, 'POST', '/api/kp/agent', {cookie: admin, body: {clientId: '1'}});
    const junkDone = await waitJob(app.port, admin, junk.json.jobId);
    assert.equal(junkDone.json.status, 'error');
    assert.match(junkDone.json.error, /не в том формате/);

    // В логах нет ключа и текста документов
    const all = logged.join('\n');
    assert.match(all, /\[kp-agent\] status=ok/);
    assert.doesNotMatch(all, /test-key-not-real|Клиенту нужен|Secret123/);
  } finally {
    console.log = log;
    await app.close();
  }
});

test('эндпоинт агента без ключа: понятная ошибка 409', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-kp-agent-'));
  const saved = {key: process.env.YC_API_KEY, folder: process.env.YC_FOLDER_ID};
  delete process.env.YC_API_KEY; delete process.env.YC_FOLDER_ID;
  const app = await start({
    host: '127.0.0.1', port: 0, databasePath: path.join(dir, 'crm.sqlite'),
    seedDemo: true, seedPassword: 'demo-pass-1', adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Ксения',
    sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, telegramBotToken: '',
    ycApiKey: '', ycFolderId: '',
  });
  try {
    const admin = await login(app.port, 'admin', 'admin-pass-1');
    const response = await request(app.port, 'POST', '/api/kp/agent', {cookie: admin, body: {clientId: '1'}});
    assert.equal(response.status, 409);
    assert.match(response.json.error, /не настроен/);
  } finally {
    if (saved.key !== undefined) process.env.YC_API_KEY = saved.key;
    if (saved.folder !== undefined) process.env.YC_FOLDER_ID = saved.folder;
    await app.close();
  }
});

test('записка: другие ключи и пустая записка', () => {
  const now = new Date('2026-12-08T00:00:00Z');
  const alt = agent.validateDraft({variants: [{name: 'A', lines: [{code: 'P01'}]}], notes: {missing: ['Спросить отчество']}}, {now});
  assert.match(alt.note, /4\. Чего не хватает[\s\S]*Спросить отчество/);
  const empty = agent.validateDraft({variants: [{name: 'A', lines: [{code: 'P01'}, {code: 'P99'}]}]}, {now});
  assert.match(empty.note, /не написал записку/);
  assert.match(empty.note, /Проверка CRM[\s\S]*P99/);
});
