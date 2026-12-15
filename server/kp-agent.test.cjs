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

const CALC_ANSWER = {title: 'Посчитайте свои часы', lead: 'Подставьте цифры студии.', caption: 'В примере — типичная студия.', groups: [{title: 'Ручная работа сейчас', fields: [{key: 'q1', label: 'Записей в неделю', min: 0, max: 300, step: 5, value: 60}, {key: 'm1', label: 'Минут на запись', min: 0, max: 30, step: 1, value: 7}, {key: 'r', label: 'Ставка часа, ₽', min: 150, max: 1500, step: 50, value: 400}]}], hours: [{qty: 'q1', minutes: 'm1', perWeek: true}], rate: 'r', losses: [], variants: [{auto: 0.5, recover: [], run: 0}], assumptions: []};
const PAGE_PARTS = {
  brief: {brief: {niche: 'учебный центр охраны труда', audience: 'директор центра', decisionMaker: 'директор', size: '40 групп в месяц', pains: ['ошибки в СНИЛС'], gains: ['контроль'], valueDriver: 'risk', tone: 'строгий'},
    design: {style: 'corporate', layout: 'split', fonts: 'pt', cards: 'sharp', icons: 'line', primary: '#1F3A5F', accent: '#C8102E', bg: '#FFFFFF', text: '#1A1A1A', why: 'Официальная ниша'},
    blocks: ['problems', 'solution', 'benefits', 'variants', 'calc', 'stages', 'compare', 'faq', 'terms', 'next'], calcUseful: true,
    cta: {type: 'audit', headline: 'Проверим ваш процесс выдачи удостоверений', text: 'За 30 минут разберём путь заявки.', button: 'Записаться на аудит', secondary: 'Спросить в Макс', placement: ['after-problems', 'after-variants']}},
  story: {cover: {kicker: 'Для учебного центра', title: 'Заявки компаний без ошибок в СНИЛС', sub: 'Автоматизация для учебного центра', weeks: 'от 2', weeksLabel: 'недели до первых заявок'},
    problems: {title: 'Где сейчас теряются часы', lead: 'Типичная неделя администратора.', items: [{icon: 'doc', pain: 'Заявки теряются в почте', solution: 'Каждая заявка в одном списке', gain: 'Ни одной потерянной'}, {icon: 'alert', pain: 'Ошибки в СНИЛС всплывают в удостоверении', solution: 'Проверка формата сразу', gain: 'Без перевыпуска'}, {icon: 'calendar', pain: 'Расписание в голове администратора', solution: 'Свободные места видны сразу', gain: 'Меньше звонков'}, {icon: 'money', pain: 'Оплаты сверяются вручную', solution: 'Оплата видна в карточке', gain: 'Контроль денег'}]},
    solution: {title: 'Как устроено', lead: 'Одна система.', points: [{icon: 'bot', title: 'Бот для компаний', text: 'Принимает заявки'}]},
    benefits: {title: 'Что получит директор', lead: '', items: [{icon: 'clock', value: '−2 часа в день', label: 'на сверке'}]}},
  offer: {variants: {title: 'Три пути к порядку в заявках', lead: '', recLabel: 'Советуем', items: [{benefit: 'Запись без переписки', composition: 'Бот записи и напоминания', head: 'Через 2 недели заявки идут сами', scope: 'Один мессенджер', duration: 'от 2 недель', recommended: true}, {benefit: 'Быстро', composition: 'Бот', head: 'Через неделю', scope: '', duration: 'от 1 недели', recommended: false}]},
    stages: {title: 'Платите за каждый принятый шаг', lead: ''}, compare: {title: 'Разница между путями', lead: '', rows: [{label: 'Запись', cells: ['Бот в Telegram', '—']}]},
    proof: {title: 'Демо', lead: '', steps: []}, faq: {title: 'Вопросы директора', items: [{q: 'Сколько ждать?', a: 'Две недели.'}]},
    terms: {title: 'Условия', lead: '', monthly: 'Хостинг по тарифу', separate: 'Перенос истории'}, next: {title: 'Начнём с аудита', lead: '', steps: [{title: 'Аудит 30 минут', text: 'Разберём заявку'}, {title: 'Пришлите форму заявки', text: 'Excel'}, {title: 'Старт', text: 'Неделя 1'}]}},
  calc: CALC_ANSWER,
};
// Содержание страницы v4 в форме, которую собирает агент (для cleanPage).
const PAGE_ANSWER = {
  v: 4, ...PAGE_PARTS.brief, cover: PAGE_PARTS.story.cover, problems: PAGE_PARTS.story.problems, solution: PAGE_PARTS.story.solution, benefits: PAGE_PARTS.story.benefits,
  heads: {variants: {title: PAGE_PARTS.offer.variants.title}, stages: PAGE_PARTS.offer.stages, calc: {title: CALC_ANSWER.title, lead: CALC_ANSWER.lead}}, recLabel: 'Советуем',
  variants: PAGE_PARTS.offer.variants.items.slice(0, 1), compare: PAGE_PARTS.offer.compare, proof: PAGE_PARTS.offer.proof, faq: PAGE_PARTS.offer.faq, terms: PAGE_PARTS.offer.terms, next: PAGE_PARTS.offer.next, calc: CALC_ANSWER,
};
const STAGES_ANSWER = {stages: [{title: 'Запись без переписки', share: 60, when: 'неделя 1', saves: 'Часы администратора', problem: 'Потерянные заявки', does: 'Бот записи в Telegram', accepts: 'Тестовая запись проходит'}, {title: 'Напоминания', share: 40, when: 'неделя 2', saves: 'Пропуски', problem: 'Неявки', does: 'Напоминания за сутки', accepts: 'Напоминание пришло'}]};

function mockFetch(answers, calls, pageCalls = []) {
  return async (url, init) => {
    const parsedBody = JSON.parse(init.body);
    const system = parsedBody.messages?.[0]?.text || '';
    if (system.includes('редактор продающих коммерческих предложений')) {
      pageCalls.push({url, init, body: parsedBody});
      const answer = {titles: [{key: 'terms', title: 'Оплата только за принятый этап'}, {key: 'proof', title: 'Посмотрите бота на телефоне'}]};
      return {ok: true, status: 200, text: async () => JSON.stringify({result: {alternatives: [{message: {role: 'assistant', text: JSON.stringify(answer)}, status: 'ALTERNATIVE_STATUS_FINAL'}], usage: {inputTextTokens: '900', completionTokens: '100'}, modelVersion: 'test'}})};
    }
    if (system.includes('стратег и арт-директор') || system.includes('РЕЖИМ «СТРАНИЦА КП»') || system.includes('пишешь раздел «Варианты и этапы»') || system.includes('РЕЖИМ «КАЛЬКУЛЯТОР ВЫГОДЫ»')) {
      pageCalls.push({url, init, body: parsedBody});
      const page = mockFetch.page ?? PAGE_PARTS;
      const answer = system.includes('РЕЖИМ «КАЛЬКУЛЯТОР ВЫГОДЫ»') ? page.calc : system.includes('стратег и арт-директор') ? page.brief : system.includes('ЭТА ЧАСТЬ: обложка') ? page.story : system.includes('ЭТА ЧАСТЬ: варианты') ? page.offer : STAGES_ANSWER;
      return {ok: true, status: 200, text: async () => JSON.stringify({result: {alternatives: [{message: {role: 'assistant', text: JSON.stringify(answer)}, status: 'ALTERNATIVE_STATUS_FINAL'}], usage: {inputTextTokens: '9000', completionTokens: '1500'}, modelVersion: 'test'}})};
    }
    calls.push({url, init, body: parsedBody});
    const next = await answers.shift();
    if (next instanceof Error) throw next;
    if (next && next.status) return {ok: false, status: next.status, text: async () => next.text || ''};
    return {ok: true, status: 200, text: async () => JSON.stringify({result: {alternatives: [{message: {role: 'assistant', text: typeof next === 'string' ? next : JSON.stringify(next)}, status: 'ALTERNATIVE_STATUS_FINAL'}], usage: {inputTextTokens: '20000', completionTokens: '900'}, modelVersion: 'test'}})};
  };
}

test('Вне распределения: менеджер работает с КП своей сделки', async t => {
  const app = await boot([modelAnswer()], []);
  t.after(() => app.close());
  const cookie = await login(app.port, 'elena', 'demo-pass-1');
  const store = require('./store.cjs');
  const state = store.load(app.db);
  state.users.find(u => u.login === 'elena').active = false;
  store.save(app.db, state);
  const body = {clientId: '4', expectedProjectId: ''};
  const read = () => request(app.port, 'GET', '/api/kp/inputs?clientId=4', {cookie});
  assert.equal((await read()).status, 200);
  assert.equal((await request(app.port, 'PUT', '/api/kp/inputs', {cookie, body: {...body, comment: 'Нужен бот'}})).status, 200);
  const file = {...body, role: 'tz', name: 'task.txt', data: Buffer.from('Бот для записи клиентов').toString('base64')};
  assert.equal((await request(app.port, 'POST', '/api/kp/inputs/file', {cookie, body: file})).status, 200);
  const {inputs} = (await read()).json;
  assert.equal(inputs.comment, 'Нужен бот');
  assert.equal(inputs.tz.name, file.name);
  assert.ok((await runAgent(app.port, cookie, {...body, selected: [{code: 'P01'}]})).result.draft);
});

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
  assert.deepEqual(result.form.variants[0].extraLines, [{serviceId: 'P18', name: 'P18 Подключение онлайн-оплаты', qty: 1, price: 40000}]);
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
    assert.deepEqual(result.form.variants[1].prices, {assistant: 80000});
    assert.deepEqual(result.form.variants[1].extraLines.map(item => item.serviceId), ['P02-O1', 'P18']);
    assert.match(result.note, /Отчество клиента/);
    assert.equal(result.sources.presale.name, 'Описание пресейла.docx');
    assert.equal(result.sources.comment, true);

    // Что ушло в YandexGPT
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.equal(call.url, 'https://llm.api.cloud.yandex.net/foundationModels/v1/completion');
    assert.equal(call.init.headers.Authorization, 'Api-Key test-key-not-real');
    assert.equal(call.body.modelUri, 'gpt://folder-test/yandexgpt/latest');
    assert.ok(call.body.jsonSchema && call.body.jsonSchema.schema, 'черновик просим по JSON-схеме');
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

    // 500 у основной модели дважды (повтор) -> запасная yandexgpt-lite
    answers.push({status: 500}, {status: 500}, modelAnswer({variants: [{name: 'Бот', lines: [{code: 'P01'}]}]}));
    const retry = await request(app.port, 'POST', '/api/kp/agent', {cookie: admin, body: {clientId: '1'}});
    const retryDone = await waitJob(app.port, admin, retry.json.jobId);
    assert.equal(retryDone.json.status, 'done', JSON.stringify(retryDone.json));
    assert.equal(retryDone.json.result.model, 'yandexgpt-lite/latest');
    assert.equal(calls.at(-1).body.modelUri, 'gpt://folder-test/yandexgpt-lite/latest');

    // Не JSON от обеих моделей
    answers.push('просто текст', 'опять текст', 'и снова текст');
    const junk = await request(app.port, 'POST', '/api/kp/agent', {cookie: admin, body: {clientId: '1'}});
    const junkDone = await waitJob(app.port, admin, junk.json.jobId);
    assert.equal(junkDone.json.status, 'error');
    assert.match(junkDone.json.error, /не в том формате/);

    // В логах нет ключа и текста документов
    const all = logged.join('\n');
    assert.match(all, /\[kp-agent\] jobId=kpa-[a-f0-9]+ status=ok/);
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

// ---------- окно «Собрать КП»: выбор продуктов, комментарий, расшифровка, файлы, правки ----------

function listen(answers, calls, pageCalls) {
  return mockFetch(answers, calls, pageCalls);
}

async function boot(answers, calls, pageCalls = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-kp-agent2-'));
  const app = await start({
    host: '127.0.0.1', port: 0, databasePath: path.join(dir, 'crm.sqlite'),
    seedDemo: true, seedPassword: 'demo-pass-1', adminLogin: 'admin', adminPassword: 'admin-pass-1', adminName: 'Ксения',
    sessionDays: 2, cookieSecure: false, telegramMock: true, telegramPoll: false, telegramBotToken: '',
    ycApiKey: 'test-key-not-real', ycFolderId: 'folder-test', ycModel: 'yandexgpt/latest', ycFetch: listen(answers, calls, pageCalls),
  });
  return app;
}

test('TC-06: выдача готового КП учитывает текущие права и исходный проект', async t => {
  const app = await boot(Array.from({length: 6}, () => modelAnswer()), []);
  t.after(() => app.close());
  const cookie = await login(app.port, 'elena', 'demo-pass-1');
  const admin = await login(app.port, 'admin', 'admin-pass-1');
  const read = (job, who = cookie) => request(app.port, 'GET', '/api/kp/agent/' + job.id, {cookie: who});
  const change = fn => command(app.db, {id: 'admin'}, s => fn(
    s.clients.find(c => c.id === '4'), s.projects.find(p => p.id === '1'), s.users.find(u => u.login === 'elena')
  ));
  async function ready(clientId) {
    const response = await request(app.port, 'POST', '/api/kp/agent', {cookie, body: {clientId}});
    assert.equal(response.status, 202);
    const job = agent._jobs.get(response.json.jobId);
    await job.promise;
    assert.equal(job.status, 'done');
    return job;
  }
  const deal = await ready('4');
  const project = await ready('1');
  assert.equal((await read(deal, admin)).status, 404);
  change(c => { c.ownerId = 'admin'; });
  assert.equal((await read(deal)).status, 404);
  change((c, p, u) => { c.ownerId = u.id; p.members = p.members.filter(id => id !== u.id); });
  assert.equal((await read(deal)).status, 404);
  assert.equal((await read(project)).status, 404);
  const standalone = await ready('1');
  change((c, p, u) => { p.members.push(u.id); });
  assert.deepEqual((await read(standalone)).json.result, (await read(standalone)).json.result);
  assert.equal((await read(standalone)).json.status, 'done');
  assert.equal((await read(project)).status, 404);
  const expired = await ready('4');
  expired.startedAt -= 16 * 60 * 1000;
  assert.equal((await read(expired)).status, 404);
  change((c, p, u) => { u.role = 'pm'; });
  assert.equal((await read(standalone)).status, 404);
});

test('TC-06: ошибка доступна только при сохранении прав, поздняя ошибка не записывается', async t => {
  const gate = Promise.withResolvers();
  const app = await boot([{status: 401}, gate.promise], []);
  t.after(() => app.close());
  const cookie = await login(app.port, 'elena', 'demo-pass-1');
  const start = async () => {
    const r = await request(app.port, 'POST', '/api/kp/agent', {cookie, body: {clientId: '4'}});
    assert.equal(r.status, 202);
    return agent._jobs.get(r.json.jobId);
  };
  const read = job => request(app.port, 'GET', '/api/kp/agent/' + job.id, {cookie});
  const failed = await start();
  await failed.promise;
  assert.equal((await read(failed)).json.status, 'error');
  const pending = await start();
  try {
    command(app.db, {id: 'admin'}, s => { s.clients.find(c => c.id === '4').ownerId = 'admin'; });
    for (const job of [failed, pending]) {
      const response = await read(job);
      assert.equal(response.status, 404);
      assert.deepEqual(response.json, (await read({id: 'missing'})).json);
    }
  } finally {
    gate.resolve({status: 401});
    await pending.promise;
  }
  assert.equal(pending.error, undefined);
  assert.equal(agent._jobs.has(pending.id), false);
});

test('TC-06: отзыв во время генерации не снимает busy и не возвращает поздний ответ', async t => {
  const gate = Promise.withResolvers();
  const answers = [gate.promise, modelAnswer()];
  const app = await boot(answers, []);
  t.after(() => app.close());
  const cookie = await login(app.port, 'elena', 'demo-pass-1');
  const start = () => request(app.port, 'POST', '/api/kp/agent', {cookie, body: {clientId: '4'}});
  const job = agent._jobs.get((await start()).json.jobId);
  const read = () => request(app.port, 'GET', '/api/kp/agent/' + job.id, {cookie});
  const transfer = id => command(app.db, {id: 'admin'}, s => { s.clients.find(c => c.id === '4').ownerId = id; });
  try {
    assert.equal((await read()).json.status, 'running');
    transfer('admin');
    assert.equal((await read()).status, 404);
    transfer(job.userId);
    assert.equal((await start()).status, 429);
  } finally {
    gate.resolve(modelAnswer());
    await job.promise;
  }
  assert.equal(job.result, undefined);
  assert.equal((await read()).status, 404);
  assert.equal((await runAgent(app.port, cookie, {clientId: '4'})).status, 'done');
});

async function runAgent(port, cookie, body) {
  const started = await request(port, 'POST', '/api/kp/agent', {cookie, body});
  assert.equal(started.status, 202, JSON.stringify(started.json));
  const done = await waitJob(port, cookie, started.json.jobId);
  return done.json;
}

test('A-13: schema fallback, retry and page generation keep only diagnostic metadata', async t => {
  const marker = 'A13_PRIVATE_FIXTURE';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-a13-'));
  const previous = process.env.KP_AGENT_DEBUG_DIR;
  process.env.KP_AGENT_DEBUG_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.KP_AGENT_DEBUG_DIR;
    else process.env.KP_AGENT_DEBUG_DIR = previous;
    fs.rmdirSync(dir);
  });
  const answers = [{status: 400, text: 'schema ' + marker}, marker, {status: 503, text: marker},
    modelAnswer({diagnosticFixture: marker})];
  const calls = [];
  const pageCalls = [];
  const app = await boot(answers, calls, pageCalls);
  try {
    const cookie = await login(app.port, 'elena', 'demo-pass-1');
    const stdout = t.mock.method(console, 'log', () => {});
    const stderr = t.mock.method(console, 'error', () => {});
    const job = await runAgent(app.port, cookie, {clientId: '4', selected: [{code: 'P02'}]});
    assert.equal(job.status, 'done');
    assert.ok(job.result.page);
    assert.equal(calls.length, 4);
    assert.ok(calls[0].body.jsonSchema);
    assert.equal(calls[1].body.jsonObject, true);
    assert.match(calls[3].body.modelUri, /yandexgpt-lite/);
    const files = fs.readdirSync(dir);
    const output = [...stdout.mock.calls, ...stderr.mock.calls].map(call => call.arguments.join(' ')).join('\n');
    for (const file of files) fs.unlinkSync(path.join(dir, file));
    assert.deepEqual({contentLogged: output.includes(marker), files}, {contentLogged: false, files: []});
    assert.match(output, /schema_rejected/);
    assert.ok(output.split('\n').filter(Boolean).every(line => line.includes('jobId=' + job.jobId)));
  } finally {
    await app.close();
  }
});

test('агент без файлов и расшифровки: только выбор продуктов и комментарий; пустой ответ модели не даёт «вариантов нет»', async () => {
  const calls = []; const answers = [];
  const app = await boot(answers, calls);
  try {
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    // клиент 4 — без проекта, без документов
    const saved = await request(app.port, 'PUT', '/api/kp/inputs', {cookie: elena, body: {expectedProjectId: '', clientId: '4', comment: 'Салон красоты, хотят запись и напоминания. Клиент ценит скорость.'}});
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.equal(saved.json.inputs.commentWhere, 'сделка');
    answers.push(modelAnswer({variants: []}));
    const result = (await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P01'}, {code: 'P18'}]})).result;
    assert.ok(result, 'должен быть результат');
    assert.equal(result.draft.variants.length, 1);
    assert.deepEqual(result.draft.variants[0].lines.map(item => item.code), ['P01', 'P18']);
    assert.equal(result.draft.variants[0].total, 105000);
    assert.match(result.note, /CRM собрала вариант из выбранных/);
    assert.equal(result.sources.presale, null);
    assert.equal(result.sources.comment, true);
    const prompt = calls[0].body.messages[1].text;
    assert.match(prompt, /ВЫБОР МЕНЕДЖЕРА[\s\S]*- P01 Чат-бот[\s\S]*- P18 Подключение/);
    assert.match(prompt, /Салон красоты, хотят запись/);
    assert.match(prompt, /ОПИСАНИЕ ОТ ПРЕСЕЙЛА\n— нет: файл не загружен/);
    assert.match(calls[0].body.messages[0].text, /КП составляй ВСЕГДА/);
    // выбранный продукт добавляется в первый вариант, если модель его пропустила
    answers.push(modelAnswer({variants: [{name: 'Только ассистент', promo: true, lines: [{code: 'P02'}]}]}));
    const second = (await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P04'}]})).result;
    assert.deepEqual(second.draft.variants[0].lines.map(item => item.code), ['P02', 'P04']);
    assert.match(second.note, /P04 добавлена в первый вариант/);
    // Контур покрывает выбранные ассистента и CRM
    answers.push(modelAnswer({variants: [{name: 'Контур', promo: false, lines: [{code: 'P06'}]}]}));
    const third = (await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P02'}, {code: 'P06'}]})).result;
    assert.deepEqual(third.draft.variants[0].lines.map(item => item.code), ['P06']);
    assert.equal(third.draft.variants[0].discount, 0);
  } finally { await app.close(); }
});

test('явная цена менеджера: из выбора, из комментария и из правок; неявная цена берётся из прайса', async () => {
  const calls = []; const answers = [];
  const app = await boot(answers, calls);
  try {
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    await request(app.port, 'PUT', '/api/kp/inputs', {cookie: elena, body: {expectedProjectId: '', clientId: '4', comment: 'Договорились на 70 000 за бота.'}});
    // модель называет цену 70 000 (она есть в комментарии) и выдуманную 12 345 для ассистента
    answers.push(modelAnswer({variants: [{name: 'Бот и ассистент', promo: true, lines: [{code: 'P01', price: 70000}, {code: 'P02', price: 12345}]}]}));
    const first = (await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P01'}, {code: 'P02'}]})).result;
    const lines = first.draft.variants[0].lines;
    assert.deepEqual(lines.map(item => [item.code, item.price, item.custom]), [['P01', 70000, true], ['P02', 80000, false]]);
    assert.match(first.note, /Цены менеджера вне прайса[\s\S]*P01 — 70\s000 ₽ вместо 65\s000 ₽/);
    assert.match(first.note, /12\s345 ₽ для P02 не названа менеджером/);
    // цена, вручную поставленная в форме, сохраняется даже без поля price у модели
    await request(app.port, 'PUT', '/api/kp/inputs', {cookie: elena, body: {expectedProjectId: '', clientId: '4', comment: ''}});
    answers.push(modelAnswer({variants: [{name: 'Бот', promo: true, lines: [{code: 'P01'}]}]}));
    const second = (await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P01', price: 59000}]})).result;
    assert.equal(second.draft.variants[0].lines[0].price, 59000);
    assert.equal(second.form.variants[0].prices.bot, 59000);
    assert.match(calls.at(-1).body.messages[1].text, /цена менеджера: 59\s000 ₽ \(указана вручную/);
    // правки: «поменяй цену на 90 000» разрешает цену 90 000
    answers.push(modelAnswer({variants: [{name: 'Бот', promo: true, lines: [{code: 'P01', price: 90000}]}]}));
    const third = (await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P01'}], edits: 'поменяй цену на 90 000', previous: second.draft})).result;
    assert.equal(third.draft.variants[0].lines[0].price, 90000);
    assert.equal(third.regenerated, true);
  } finally { await app.close(); }
});

test('перегенерация: предыдущий черновик и правки уходят в модель, цены менеджера сохраняются, «убери ассистента» не возвращает его', async () => {
  const calls = []; const answers = [];
  const app = await boot(answers, calls);
  try {
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    answers.push(modelAnswer({variants: [{name: 'Бот и ассистент', promo: true, lines: [{code: 'P01', price: 70000}, {code: 'P02'}]}], note: {prepared: 'ok'}}));
    await request(app.port, 'PUT', '/api/kp/inputs', {cookie: elena, body: {expectedProjectId: '', clientId: '4', comment: 'бот за 70000'}});
    const first = (await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P01'}, {code: 'P02'}]})).result;
    assert.equal(first.draft.variants[0].lines[0].price, 70000);
    // без правок и без черновика — понятные ошибки
    const noEdits = await request(app.port, 'POST', '/api/kp/agent', {cookie: elena, body: {clientId: '4', previous: first.draft, edits: ''}});
    assert.equal(noEdits.status, 400);
    assert.match(noEdits.json.error, /что поменять/);
    const noPrev = await request(app.port, 'POST', '/api/kp/agent', {cookie: elena, body: {clientId: '4', edits: 'сделай официальнее'}});
    assert.equal(noPrev.status, 400);
    // модель убирает ассистента и забывает поле price у бота: цена менеджера 70 000 остаётся
    answers.push(modelAnswer({task: 'Уважаемые коллеги, предлагаем…', variants: [{name: 'Бот', promo: true, lines: [{code: 'P01'}]}]}));
    const form = {...first.draft, task: 'Текст, который менеджер поправил руками'};
    const second = (await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P01'}], previous: form, edits: 'сделай стиль официальнее, убери ассистента'})).result;
    assert.deepEqual(second.draft.variants[0].lines.map(item => [item.code, item.price, item.custom]), [['P01', 70000, true]]);
    assert.equal(second.draft.task, 'Уважаемые коллеги, предлагаем…');
    const text = calls.at(-1).body.messages[1].text;
    assert.match(text, /ПРЕДЫДУЩИЙ ЧЕРНОВИК[\s\S]*Текст, который менеджер поправил руками/);
    assert.match(text, /"code":"P01","qty":1,"price":70000/);
    assert.match(text, /ПРАВКИ МЕНЕДЖЕРА[\s\S]*<<<ПРАВКИ>>>\nсделай стиль официальнее, убери ассистента\n<<<КОНЕЦ ПРАВОК>>>/);
    assert.match(text, /<<<ДАННЫЕ>>>[\s\S]*бот за 70000/);
    assert.match(calls.at(-1).body.messages[0].text, /РЕЖИМ ПРАВОК/);
    // если модель после правок вернула пустые варианты — остаётся предыдущий черновик
    answers.push(modelAnswer({variants: []}));
    const third = (await runAgent(app.port, elena, {clientId: '4', selected: [], previous: second.draft, edits: 'сделай короче'})).result;
    assert.equal(third.draft.variants[0].lines[0].code, 'P01');
    assert.match(third.note, /оставлены варианты предыдущего черновика/);
  } finally { await app.close(); }
});

test('поля окна: комментарий в проект или сделку, расшифровка встречи, автоподстановка из Телемоста, права', async () => {
  const calls = []; const answers = [];
  const app = await boot(answers, calls);
  try {
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    const oleg = await login(app.port, 'oleg', 'demo-pass-1');
    const maria = await login(app.port, 'maria', 'demo-pass-1');
    // клиент 1 привязан к проекту 1, elena состоит в проекте
    const saved = await request(app.port, 'PUT', '/api/kp/inputs', {cookie: elena, body: {expectedProjectId: '1', clientId: '1', comment: 'Акцент на скорости', meetingText: 'Клиент: «хотим бота». Саммари: бот и напоминания.'}});
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.equal(saved.json.inputs.projectId, '1');
    assert.equal(saved.json.inputs.commentWhere, 'проект');
    assert.equal(saved.json.state.projects.find(item => item.id === '1').kpManagerComment, 'Акцент на скорости');
    assert.equal(saved.json.state.clients.find(item => item.id === '1').kpMeetingText, 'Клиент: «хотим бота». Саммари: бот и напоминания.');
    const got = await request(app.port, 'GET', '/api/kp/inputs?clientId=1', {cookie: elena});
    assert.equal(got.json.inputs.comment, 'Акцент на скорости');
    assert.equal(got.json.inputs.meetingAuto, null);
    // чужая сделка и не те роли
    assert.equal((await request(app.port, 'GET', '/api/kp/inputs?clientId=1', {cookie: oleg})).status, 403);
    assert.equal((await request(app.port, 'PUT', '/api/kp/inputs', {cookie: oleg, body: {clientId: '1', comment: 'взлом'}})).status, 403);
    assert.equal((await request(app.port, 'GET', '/api/kp/inputs?clientId=1', {cookie: maria})).status, 403);
    // автоподстановка: встреча Телемоста с расшифровкой в CRM, ручного текста нет
    command(app.db, {id: 'admin'}, state => {
      state.clients.find(item => item.id === '2').kpMeetingText = '';
      state.communications.push({id: 'cm1', kind: 'meeting', provider: 'telemost', entityType: 'client', entityId: '2', title: 'Знакомство', createdAt: '2026-12-05T10:00:00Z', summary: 'Нужен ассистент для вечерних заявок', transcript: 'Менеджер: добрый день…'});
      state.communications.push({id: 'cm2', kind: 'meeting', provider: 'zoom', entityType: 'client', entityId: '2', title: 'Без текста', createdAt: '2026-12-06T10:00:00Z'});
    });
    const auto = await request(app.port, 'GET', '/api/kp/inputs?clientId=2', {cookie: elena});
    assert.match(auto.json.inputs.meetingAuto.source, /Телемост «Знакомство» от 2026-12-05/);
    assert.match(auto.json.inputs.meetingAuto.text, /Саммари встречи:\nНужен ассистент[\s\S]*Расшифровка:\nМенеджер: добрый день/);
    answers.push(modelAnswer());
    const run1 = (await runAgent(app.port, elena, {clientId: '2', selected: [{code: 'P02'}]})).result;
    assert.match(calls.at(-1).body.messages[1].text, /РАСШИФРОВКА ВИДЕОВСТРЕЧИ С КЛИЕНТОМ И САММАРИ \(Телемост «Знакомство» от 2026-12-05, из CRM\)\nСаммари встречи:\nНужен ассистент/);
    assert.match(run1.sources.meeting, /Телемост/);
    // ручной текст важнее автоподстановки
    await request(app.port, 'PUT', '/api/kp/inputs', {cookie: elena, body: {expectedProjectId: auto.json.inputs.projectId, clientId: '2', meetingText: 'Мой текст встречи'}});
    answers.push(modelAnswer());
    await runAgent(app.port, elena, {clientId: '2', selected: [{code: 'P02'}]});
    assert.match(calls.at(-1).body.messages[1].text, /\(вставлено менеджером\)\nМой текст встречи/);
  } finally { await app.close(); }
});

test('файлы пресейла и ТЗ: в проект сделки или к сделке, проверка формата и размера, чтение агентом', async () => {
  const calls = []; const answers = [];
  const app = await boot(answers, calls);
  try {
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    const oleg = await login(app.port, 'oleg', 'demo-pass-1');
    const docx = makeDocx(['Нужен бот для записи на стрижку']);
    // сделка 1 с проектом: файл попадает в «Документы для КП» проекта
    const up = await request(app.port, 'POST', '/api/kp/inputs/file', {cookie: elena, body: {expectedProjectId: '1', clientId: '1', role: 'presale', name: 'пресейл.docx', data: docx.toString('base64')}});
    assert.equal(up.status, 200, JSON.stringify(up.json).slice(0, 300));
    assert.equal(up.json.readable, true);
    assert.deepEqual([up.json.inputs.presale.name, up.json.inputs.presale.where], ['пресейл.docx', 'проект']);
    const material = up.json.state.materials.find(item => item.projectId === '1' && item.role === 'presale');
    assert.equal(material.name, 'пресейл.docx');
    // сделка 4 без проекта: файл хранится у сделки, повторная загрузка заменяет
    const txt1 = await request(app.port, 'POST', '/api/kp/inputs/file', {cookie: elena, body: {expectedProjectId: '', clientId: '4', role: 'tz', name: 'тз.txt', data: Buffer.from('ТЗ: версия 1').toString('base64')}});
    assert.equal(txt1.json.inputs.tz.where, 'сделка');
    await request(app.port, 'POST', '/api/kp/inputs/file', {cookie: elena, body: {expectedProjectId: '', clientId: '4', role: 'tz', name: 'тз-v2.txt', data: 'data:text/plain;base64,' + Buffer.from('ТЗ: версия 2, нужна оплата').toString('base64')}});
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM kp_client_docs WHERE client_id = ?', '4').n, 1);
    assert.equal((await request(app.port, 'GET', '/api/kp/inputs?clientId=4', {cookie: elena})).json.inputs.tz.name, 'тз-v2.txt');
    // отказы
    const bad = async body => request(app.port, 'POST', '/api/kp/inputs/file', {cookie: elena, body: {expectedProjectId: '', clientId: '4', role: 'tz', ...body}});
    assert.match((await bad({name: 'a.exe', data: 'QQ=='})).json.error, /pdf, docx или txt/);
    assert.match((await bad({name: 'a.pdf', data: Buffer.from('не pdf').toString('base64')})).json.error, /не PDF/);
    assert.match((await bad({name: 'a.docx', data: Buffer.from('xx').toString('base64')})).json.error, /не docx/);
    assert.match((await bad({name: 'a.txt', data: Buffer.alloc(2 * 1024 * 1024 + 10, 65).toString('base64')})).json.error, /больше 2 МБ/);
    assert.match((await bad({name: 'a.txt', data: ''})).json.error, /пустой/);
    assert.match((await bad({role: 'other', name: 'a.txt', data: 'QQ=='})).json.error, /пресейл или ТЗ/);
    assert.equal((await request(app.port, 'POST', '/api/kp/inputs/file', {cookie: oleg, body: {clientId: '1', role: 'tz', name: 'a.txt', data: 'QQ=='}})).status, 403);
    // нечитаемый pdf сообщает о проблеме, но сохраняется
    const scan = await request(app.port, 'POST', '/api/kp/inputs/file', {cookie: elena, body: {expectedProjectId: '', clientId: '4', role: 'presale', name: 'скан.pdf', data: Buffer.from('%PDF-1.4 пусто').toString('base64')}});
    assert.equal(scan.status, 200);
    assert.equal(scan.json.readable, false);
    assert.ok(scan.json.problem);
    // агент читает оба источника
    answers.push(modelAnswer());
    const result = (await runAgent(app.port, elena, {clientId: '1', selected: [{code: 'P01'}]})).result;
    assert.match(calls.at(-1).body.messages[1].text, /Нужен бот для записи на стрижку/);
    assert.equal(result.sources.presale.name, 'пресейл.docx');
    answers.push(modelAnswer());
    await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P01'}]});
    assert.match(calls.at(-1).body.messages[1].text, /ТЗ: версия 2, нужна оплата/);
    // «Собрать КП» отдаёт позиции прайса для свёрнутого блока
    const kp = await request(app.port, 'GET', '/api/kp', {cookie: elena});
    assert.equal(kp.json.positions.length, 24);
    assert.ok(!kp.json.positions.some(item => ['P01', 'P02', 'P04', 'P06'].includes(item.code)));
  } finally { await app.close(); }
});

test('числа менеджера: 70 000, 90к, 12,5 тыс', () => {
  assert.deepEqual([...agent.numbersIn('цена 70 000 или 90к; 12,5 тыс; 40 клиентов')].sort((a, b) => a - b), [40, 12500, 70000, 90000]);
});

// ---------- v3: страница КП (содержание агента + вёрстка CRM) ----------
const kpPage = require('./kp-page.cjs');
const kpDesign = require('./kp-design.cjs');

function pageDocument(result) {
  return {...result.form, variants: result.form.variants.map(v => ({name: v.name, duration: v.duration, discount: v.discount, fromPrice: true,
    lines: [...Object.entries(v.prices).map(([id, p]) => ({serviceId: id, name: id, qty: 1, price: p})), ...v.extraLines.map(l => ({serviceId: l.serviceId, name: l.name, qty: l.qty || 1, price: l.price / (l.qty || 1)}))]}))};
}

test('страница КП: проверка разделов, калькулятор, цены этапов из суммы варианта', () => {
  const warnings = [];
  const raw = {...PAGE_ANSWER,
    problems: {...PAGE_ANSWER.problems, items: [...PAGE_ANSWER.problems.items, {pain: 'Сейчас: звонит вручную', solution: 'После: бот'}, {pain: 'лишняя', solution: 'лишняя'}]},
    variants: [{...PAGE_ANSWER.variants[0], recommended: false, stages: STAGES_ANSWER.stages}, {benefit: 'Второй', composition: 'CRM', head: 'Шапка', scope: '', duration: 'от 3 недель', recommended: false, stages: [{title: 'Один', share: 100, when: '', saves: '', problem: '', does: '<b>CRM</b>', accepts: ''}]}],
    calc: {...PAGE_ANSWER.calc, variants: [{auto: 5, recover: [], run: 265000}]}};
  const page = kpPage.cleanPage(raw, 2, warnings);
  assert.equal(page.problems.items.length, 4, 'болей не больше четырёх');
  assert.ok(!page.problems.items.some(item => /^(Сейчас|После)/.test(item.pain + item.solution)), 'префиксы «Сейчас:» убраны');
  assert.equal(page.variants.length, 2);
  assert.equal(page.variants.filter(v => v.recommended).length, 1, 'ровно один рекомендуемый');
  assert.ok(page.calc.variants.length === 2, 'параметры калькулятора на каждый вариант');
  assert.ok(page.calc.variants[0].auto <= 0.9 && page.calc.variants[0].run === 0, 'доля и ежемесячные расходы в пределах');
  assert.doesNotMatch(JSON.stringify(page), /<b>/);
  // Неверный калькулятор → калькулятор по умолчанию с предупреждением
  const w2 = [];
  const fallback = kpPage.cleanCalc({groups: [{title: 'x', fields: [{key: 'q', label: 'q', min: 0, max: 10, step: 1, value: 5}]}], hours: [{qty: 'nope', minutes: 'q'}], rate: 'zz'}, 2, w2);
  assert.ok(fallback.groups.length >= 1 && fallback.variants.length === 2);
  assert.ok(w2.length, 'предупреждение о калькуляторе по умолчанию');
  // Потери: поле «%» уходит в проценты, один ключ не дважды; неправдоподобные потери убираются
  const w3 = [];
  const lossCalc = kpPage.cleanCalc({...PAGE_ANSWER.calc, groups: [...PAGE_ANSWER.calc.groups, {title: 'Потери', fields: [{key: 'lost', label: 'Заявок теряется, %', min: 0, max: 50, step: 1, value: 20}, {key: 'ch', label: 'Средний чек, ₽', min: 0, max: 50000, step: 100, value: 10000}, {key: 'comp', label: 'Компаний в месяц', min: 0, max: 100, step: 1, value: 30}]}],
    losses: [{label: 'выручка', factors: ['lost', 'comp', 'ch'], percents: ['lost']}, {label: 'ерунда', factors: ['comp', 'ch', 'q1'], percents: []}]}, 1, w3);
  assert.deepEqual(lossCalc.losses.map(item => [item.factors, item.percents]), [[['comp', 'ch'], ['lost']]]);
  assert.match(w3.join(' '), /неправдоподобно/);
  // Строка потерь без объёма (только чек × %) — CRM добавляет «… в месяц» из ручной работы
  const w4 = [];
  const noVolume = kpPage.cleanCalc({...PAGE_ANSWER.calc, groups: [...PAGE_ANSWER.calc.groups, {title: 'Потери', fields: [{key: 'miss', label: 'Заявок теряется, %', min: 0, max: 50, step: 1, value: 20}, {key: 'ch', label: 'Средний чек, ₽', min: 0, max: 50000, step: 100, value: 5000}]}],
    losses: [{label: 'потерянные заявки', factors: ['ch'], percents: ['miss']}]}, 1, w4);
  assert.deepEqual(noVolume.losses[0].factors, ['vol', 'ch']);
  assert.equal(noVolume.groups.at(-1).fields.at(-1).value, 258, '60 в неделю × 4,3');
  assert.ok(kpPage.calcIssues({...PAGE_ANSWER.calc}, 1).length === 0, 'хороший калькулятор без замечаний');
  // Цены этапов: сумма этапов равна цене варианта, шаг 500
  const prices = kpPage.stagePrices(265000, [{share: 30}, {share: 70}]);
  assert.deepEqual(prices, [79500, 185500]);
  assert.equal(prices.reduce((a, b) => a + b, 0), 265000);
  assert.deepEqual(kpPage.variantPrices({discount: 10, lines: [{qty: 1, price: 65000}, {qty: 1, price: 200000}]}), {subtotal: 265000, discount: 10, total: 238500});
  // Демо: по нише и только https
  assert.match(kpPage.suggestDemo('Учебный центр по охране труда', ['P01']).url, /demo-uchebny-centr\.html$/);
  assert.equal(kpPage.cleanDemo('javascript:alert(1)'), '');
  assert.equal(kpPage.cleanDemo('http://example.com'), '');
});

test('страница КП: рендер — все разделы, промокод, цены, без чужих телефонов, демо только если есть', () => {
  const page = kpPage.cleanPage({...PAGE_ANSWER, variants: [{...PAGE_ANSWER.variants[0], stages: STAGES_ANSWER.stages}],
    problems: {...PAGE_ANSWER.problems, items: [{pain: 'Клиент звонит на +7 999 123-45-67', solution: 'Запись в боте', gain: ''}, ...PAGE_ANSWER.problems.items.slice(1)]}}, 1);
  const document = {variants: [{name: 'Бот', duration: 'от 2 недель', discount: 10, fromPrice: true, lines: [{serviceId: 'P01', name: 'P01', qty: 1, price: 65000}]}]};
  const meta = {client: {name: 'Тест', company: 'Учебный центр'}, author: 'Ксения Симанихина', date: '08.12.2026', today: '2026-12-08', version: 'v1', demo: ''};
  const html = kpPage.renderPage(page, document, meta);
  for (const id of ['top', 'problems', 'solution', 'benefits', 'variants', 'calc', 'stages', 'faq', 'terms', 'next']) assert.match(html, new RegExp('id="' + id + '"'), 'раздел ' + id);
  assert.doesNotMatch(html, /id="compare"/, 'сравнение скрыто при одном варианте');
  assert.match(html, /Записаться на аудит/, 'CTA агента');
  assert.match(html, /name="kp-design" content="corporate split pt sharp line"/);
  assert.match(html, /@font-face/);
  assert.doesNotMatch(html, /fonts\.googleapis|<link[^>]+stylesheet/, 'шрифты встроены');
  assert.match(html, /AKTIV10/);
  assert.match(html, /КОММЕРЧЕСКОЕ ПРЕДЛОЖЕНИЕ|Коммерческое предложение/i);
  assert.match(html, /от 65 тыс/);
  assert.match(html, /58,5 тыс|58 500/);
  assert.match(html, /Ксения Симанихина/);
  assert.match(html, /t\.me\/ActivProfiStudio_Bot/);
  assert.doesNotMatch(html, /123-45-67/);
  assert.doesNotMatch(html, /id="proof"/, 'без демо раздел скрыт');
  assert.doesNotMatch(html, /<script[^>]*src=/, 'всё встроено, без внешних скриптов');
  const withDemo = kpPage.renderPage(page, document, {...meta, demo: 'https://3282e845-f18b-4d28-8a84-9123ffc7c054.selstorage.ru/KP/demo-uchebny-centr.html'});
  assert.match(withDemo, /id="proof"/);
  assert.match(withDemo, /demo-uchebny-centr\.html/);
  // После промокода (2027) скидки нет
  const late = kpPage.renderPage(page, document, {...meta, today: '2027-01-02'});
  assert.doesNotMatch(late, /58,5 тыс/);
});

test('агент v4: бриф аудитории, страница КП, «Быстрый старт», HTML и PDF без сохранения, версия КП с HTML и PDF', async () => {
  const calls = []; const answers = []; const pageCalls = [];
  const app = await boot(answers, calls, pageCalls);
  const before = process.env.KP_PDF_CHROME;
  process.env.KP_PDF_CHROME = '/nonexistent/chrome';
  try {
    const elena = await login(app.port, 'elena', 'demo-pass-1');
    await request(app.port, 'PUT', '/api/kp/inputs', {cookie: elena, body: {expectedProjectId: '', clientId: '4', comment: 'Учебный центр, нужна запись через бота и CRM для заявок компаний.'}});
    answers.push(modelAnswer({variants: [{name: 'Бот и CRM', promo: true, lines: [{code: 'P01'}, {code: 'P04'}]}]}));
    const result = (await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P01'}, {code: 'P04'}]})).result;
    assert.equal(result.draft.variants.length, 2, 'CRM добавила второй вариант');
    assert.match(result.draft.variants[1].name, /Быстрый старт/);
    assert.deepEqual(result.draft.variants[1].lines.map(item => item.code), ['P01']);
    assert.match(result.note, /Быстрый старт/);
    assert.ok(result.page && result.page.v === 4 && result.page.problems.items.length && result.page.calc.groups.length, 'есть содержание страницы');
    assert.equal(result.page.design.style, 'corporate');
    assert.equal(result.page.cta.type, 'audit');
    assert.equal(result.page.terms.title, 'Оплата только за принятый этап', 'общий заголовок «Условия» переписан отдельным запросом');
    assert.match(result.note, /Оформление страницы: строгий корпоративный|Оформление страницы/);
    assert.match(result.note, /Записаться на аудит/);
    const kinds = pageCalls.map(item => item.body.messages[0].text).map(t => t.includes('редактор продающих') ? 'titles' : t.includes('стратег и арт-директор') ? 'brief' : t.includes('ЭТА ЧАСТЬ: обложка') ? 'story' : t.includes('ЭТА ЧАСТЬ: варианты') ? 'offer' : t.includes('КАЛЬКУЛЯТОР') ? 'calc' : 'stages');
    assert.equal(kinds[0], 'brief', 'сначала бриф аудитории');
    assert.deepEqual([...new Set(kinds)].sort(), ['brief', 'calc', 'offer', 'stages', 'story', 'titles']);
    assert.match(pageCalls[1].body.messages[1].text, /БРИФ АУДИТОРИИ[\s\S]*учебный центр охраны труда/, 'бриф уходит в запросы текстов');
    assert.match(pageCalls[0].body.messages[0].text, /только уровень качества и конкретики/i);
    assert.equal(result.page.variants.length, 2);
    const document = pageDocument(result);
    const body = {clientId: '4', document, page: result.page, demo: ''};
    const html = await request(app.port, 'POST', '/api/kp/page/html', {cookie: elena, body});
    assert.equal(html.status, 200, JSON.stringify(html.json).slice(0, 300));
    assert.match(html.json.html, /id="calc"/);
    assert.match(html.json.html, /от 265 тыс/);
    // PDF: через headless-браузер, если он есть на сервере, иначе запасной текстовый PDF — файл есть в любом случае
    const pdf = await request(app.port, 'POST', '/api/kp/page/pdf', {cookie: elena, body});
    assert.equal(pdf.status, 200);
    assert.match(pdf.json.raw, /^%PDF/);
    // Без содержания — понятная ошибка
    const empty = await request(app.port, 'POST', '/api/kp/page/html', {cookie: elena, body: {clientId: '4', document}});
    assert.equal(empty.status, 400);
    // Сохранить версию: PDF + HTML в сделке
    const saved = await request(app.port, 'POST', '/api/kp/documents', {cookie: elena, body});
    assert.equal(saved.status, 200, JSON.stringify(saved.json).slice(0, 300));
    assert.ok(['text', 'browser'].includes(saved.json.pdfEngine), 'PDF через браузер, если он установлен, иначе текстовый');
    const state = await request(app.port, 'GET', '/api/clients', {cookie: elena});
    const list = Array.isArray(state.json) ? state.json : (state.json.clients || state.json.items || []);
    const client = list.find(item => item.id === '4');
    const proposal = client && (client.proposals || []).at(-1);
    assert.ok(proposal && proposal.htmlFileId, 'у версии есть HTML');
    const htmlFile = await request(app.port, 'GET', '/api/kp/files/' + proposal.htmlFileId, {cookie: elena});
    assert.equal(htmlFile.status, 200);
    assert.match(htmlFile.json.raw, /версия v\d+/);
    // Перегенерация передаёт прошлую страницу и правки
    answers.push(modelAnswer({variants: [{name: 'Бот и CRM', promo: true, lines: [{code: 'P01'}, {code: 'P04'}]}]}));
    const pageCallsBefore = calls.length;
    const regen = (await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P01'}, {code: 'P04'}], edits: 'Сделай стиль официальнее', previous: result.draft, previousPage: result.page})).result;
    assert.ok(regen.page);
    assert.ok(calls.length > pageCallsBefore);
    // Пожелания по стилю без правок: перегенерация по стилю, пожелание уходит в бриф
    answers.push(modelAnswer({variants: [{name: 'Бот и CRM', promo: true, lines: [{code: 'P01'}, {code: 'P04'}]}]}));
    const briefsBefore = pageCalls.length;
    const styled = (await runAgent(app.port, elena, {clientId: '4', selected: [{code: 'P01'}, {code: 'P04'}], style: 'зелёный цвет; CTA — бесплатный аудит', previous: regen.draft, previousPage: regen.page})).result;
    assert.ok(styled.page);
    const briefCall = pageCalls.slice(briefsBefore).find(item => item.body.messages[0].text.includes('стратег и арт-директор'));
    assert.match(briefCall.body.messages[1].text, /ПОЖЕЛАНИЯ МЕНЕДЖЕРА ПО СТИЛЮ[\s\S]*зелёный цвет/);
    assert.match(briefCall.body.messages[1].text, /ПРЕДЫДУЩИЙ БРИФ И ОФОРМЛЕНИЕ/);
  } finally {
    if (before === undefined) delete process.env.KP_PDF_CHROME; else process.env.KP_PDF_CHROME = before;
    await app.close();
  }
});

test('тема страницы: палитра проверяется на контраст WCAG AA и исправляется', () => {
  const fixes = [];
  const bad = kpDesign.cleanDesign({style: 'bright', layout: 'poster', fonts: 'unbounded', cards: 'rounded', icons: 'solid', primary: '#FFFF66', accent: '#FFFFAA', bg: '#888888', text: '#999999'}, fixes);
  assert.ok(fixes.length >= 1, 'CRM сообщает об исправлениях');
  const report = kpDesign.contrastReport(bad);
  for (const item of report) assert.ok(item.ratio >= 4.5, item.name + ' контраст ' + item.ratio);
  assert.ok(kpDesign.contrast(bad.vars.text, bad.vars.bg) >= 7, 'основной текст ≥ 7:1');
  // Белый акцент на белом фоне и кислотный зелёный — кнопки видны на фоне (≥ 3:1)
  const neon = kpDesign.cleanDesign({style: 'corporate', primary: '#00FF00', accent: '#FFFFFF', bg: '#FFFFFF', text: '#000000'}, []);
  assert.ok(kpDesign.contrast(neon.vars.accent, neon.vars.bg) >= 3 && kpDesign.contrast(neon.vars.primary, neon.vars.bg) >= 3);
  // Мусор вместо цветов и названий → тема по умолчанию стиля
  const junk = kpDesign.cleanDesign({style: 'nope', layout: 'x', fonts: 'Comic Sans', primary: 'red', accent: 'javascript:1', bg: '', text: '#12'}, []);
  assert.ok(kpDesign.STYLES[junk.style] && kpDesign.LAYOUTS[junk.layout] && kpDesign.FONTS[junk.fonts]);
  assert.match(junk.palette.primary, /^#[0-9A-F]{6}$/i);
  for (const style of Object.keys(kpDesign.STYLES)) {
    const d = kpDesign.cleanDesign({style}, []);
    for (const item of kpDesign.contrastReport(d)) assert.ok(item.ratio >= 4.5, style + ' ' + item.name + ' ' + item.ratio);
  }
  // Шрифты только из встроенного набора с кириллицей
  for (const id of Object.keys(kpDesign.FONTS)) assert.match(kpDesign.fontCss(id).css, /@font-face[\s\S]*data:font\/woff2;base64,/);
});

test('страница КП: обязательные блоки, порядок «боль → решение → выгода», заголовки эталонов заменяются, CTA', () => {
  const w = [];
  const blocks = kpPage.cleanBlocks(['faq', 'benefits', 'variants', 'solution', 'unknown', 'faq'], w);
  for (const type of kpPage.REQUIRED_BLOCKS) assert.ok(blocks.includes(type), 'обязательный блок ' + type);
  assert.ok(blocks.indexOf('problems') < blocks.indexOf('solution') && blocks.indexOf('solution') < blocks.indexOf('benefits'), 'цепочка боль → решение → выгода');
  assert.deepEqual(blocks.slice(-2), ['terms', 'next']);
  assert.equal(new Set(blocks).size, blocks.length, 'без повторов');
  assert.ok(kpPage.bannedTitle('Что перестанет отнимать время'));
  assert.ok(kpPage.bannedTitle('Выберите, с чего начать'));
  assert.ok(kpPage.bannedTitle('Каждый этап со своей оплатой и приёмкой'));
  assert.ok(!kpPage.bannedTitle('Где сейчас теряются часы'));
  const w2 = [];
  const page = kpPage.cleanPage({...PAGE_ANSWER, problems: {...PAGE_ANSWER.problems, title: 'Что перестанет отнимать время'}, heads: {...PAGE_ANSWER.heads, variants: {title: 'Выберите, с чего начать'}}}, 1, w2);
  assert.notEqual(page.problems.title, 'Что перестанет отнимать время');
  assert.notEqual(page.heads.variants.title, 'Выберите, с чего начать');
  const cta = kpPage.cleanCta({type: 'hack', button: '', placement: ['after-problems', 'nowhere', 'after-problems']}, []);
  assert.equal(cta.type, 'call');
  assert.ok(cta.button.length > 3);
  assert.deepEqual(cta.placement, ['after-problems']);
  // Калькулятор не нужен этой нише — блок убран
  const noCalc = kpPage.cleanPage({...PAGE_ANSWER, calcUseful: false}, 1, []);
  assert.ok(!noCalc.blocks.includes('calc') && noCalc.calc === null);
  // Страница v3 (сохранённая ранее) открывается в новой форме
  const old = kpPage.cleanPage({title: 'Старое КП', sub: 'x', weeks: 'от 2', pains: [{now: 'a', after: 'b'}], variants: [{benefit: 'b', stages: []}], next: [{title: 'Созвон', text: 't'}]}, 1, []);
  assert.equal(old.cover.title, 'Старое КП');
  assert.equal(old.problems.items.length, 1);
});

test('страница КП: разные раскладки и стили дают разную вёрстку', () => {
  const document = {variants: [{name: 'Бот', duration: 'от 2 недель', discount: 10, fromPrice: true, lines: [{serviceId: 'P01', name: 'P01', qty: 1, price: 65000}]}, {name: 'CRM', duration: 'от 4 недель', discount: 10, fromPrice: true, lines: [{serviceId: 'P04', name: 'P04', qty: 1, price: 200000}]}]};
  const meta = {client: {name: 'Тест', company: 'Клиент'}, author: 'Ксения Симанихина', date: '08.12.2026', today: '2026-12-08', version: 'v1', demo: ''};
  const variants = PAGE_PARTS.offer.variants.items.map(item => ({...item, stages: STAGES_ANSWER.stages}));
  const html = {};
  for (const [style, layout, fonts] of [['corporate', 'split', 'pt'], ['bright', 'poster', 'unbounded'], ['premium', 'editorial', 'playfair'], ['warm', 'cards', 'comfortaa']]) {
    const page = kpPage.cleanPage({...PAGE_ANSWER, variants, design: {style, layout, fonts}}, 2, []);
    html[layout] = kpPage.renderPage(page, document, meta);
    assert.match(html[layout], new RegExp('<body class="l-' + layout + ' s-' + style), 'раскладка ' + layout);
    assert.match(html[layout], new RegExp('name="kp-design" content="' + style + ' ' + layout + ' ' + fonts));
    assert.match(html[layout], /id="compare"/);
    assert.match(html[layout], /AKTIV10/);
  }
  const sizes = new Set(Object.values(html).map(item => item.replace(/@font-face[^}]+}/g, '').length));
  assert.equal(sizes.size, 4, 'вёрстка разная');
});

test('КП: старый контракт сохраняет исходники сделки без привязки', async t => {
  const app = await boot([], []);
  t.after(() => app.close());
  const cookie = await login(app.port, 'elena', 'demo-pass-1');
  const clientId = '4';
  const body = {clientId, comment: 'Сделка', meetingText: 'Встреча'};
  assert.equal((await request(app.port, 'PUT', '/api/kp/inputs', {cookie, body})).status, 200);
  const upload = {clientId, role: 'tz', name: 'task.txt', data: Buffer.from('Запись через бота').toString('base64')};
  assert.equal((await request(app.port, 'POST', '/api/kp/inputs/file', {cookie, body: upload})).status, 200);
  const {inputs} = (await request(app.port, 'GET', '/api/kp/inputs?clientId=4', {cookie})).json;
  assert.equal(inputs.comment, body.comment);
  assert.equal(inputs.meetingText, body.meetingText);
  assert.equal(inputs.tz.name, upload.name);
  assert.equal(inputs.tz.where, 'сделка');
});

test('КП: комментарий сделки переживает возврат доступа к проекту и генерацию', async t => {
  const calls = [];
  const app = await boot([modelAnswer()], calls);
  t.after(() => app.close());
  const cookie = await login(app.port, 'elena', 'demo-pass-1');
  const change = fn => command(app.db, {id: 'admin'}, s => fn(s.projects.find(p => p.id === '1')));
  const read = async () => (await request(app.port, 'GET', '/api/kp/inputs?clientId=1', {cookie})).json.inputs;
  const save = async (expectedProjectId, comment) => {
    const body = {clientId: '1', expectedProjectId, comment, meetingText: 'Встреча'};
    assert.equal((await request(app.port, 'PUT', '/api/kp/inputs', {cookie, body})).status, 200);
  };
  change(p => { p.kpManagerComment = 'PROJECT_A'; p.members = p.members.filter(id => id !== 'sales'); });
  await save('', 'DEAL_B');
  change(p => p.members.push('sales'));
  const restored = await read();
  assert.equal(restored.comment, 'PROJECT_A');
  await save('1', restored.comment);
  assert.ok((await runAgent(app.port, cookie, {clientId: '1', expectedProjectId: '1', selected: [{code: 'P01'}]})).result.draft);
  assert.match(JSON.stringify(calls), /PROJECT_A/);
  assert.doesNotMatch(JSON.stringify(calls), /DEAL_B/);
  assert.equal(require('./store.cjs').load(app.db).clients.find(c => c.id === '1').kpManagerComment, 'DEAL_B');
  assert.equal(restored.dealComment, 'DEAL_B');
  assert.equal((await read()).dealComment, 'DEAL_B');
  await save('1', 'PROJECT_C');
  assert.equal((await read()).dealComment, 'DEAL_B');
  change(p => { p.members = p.members.filter(id => id !== 'sales'); });
  const hidden = await read();
  assert.equal(hidden.comment, 'DEAL_B');
  assert.doesNotMatch(JSON.stringify(hidden), /PROJECT_/);
});

test('A-02: independent document slots, meeting, stale form and model retries', async t => {
  const calls = [], pages = [];
  const app = await boot([modelAnswer()], calls, pages);
  t.after(() => app.close());
  const cookie = await login(app.port, 'elena', 'demo-pass-1');
  const clientId = '1';
  const change = fn => command(app.db, {id:'admin'}, state => {
    const client = state.clients.find(c => c.id === clientId);
    fn(state, state.projects.find(p => p.id === client.project), client.ownerId);
  });
  let actor;
  change((s,p,id) => {
    actor = {id};
    p.members = p.members.filter(x => x !== id);
    p.title = 'PRIVATE_TITLE';
    p.kpManagerComment = 'PRIVATE_COMMENT';
    s.materials = s.materials.filter(m => m.projectId !== p.id);
    s.materials.push({id:'m-a02', projectId:p.id, role:'tz', name:'PRIVATE.txt', data:'data:text/plain;base64,' + Buffer.from('PRIVATE_CONTENT').toString('base64')});
    for (const entityType of ['client','project']) s.communications.push({id:'a02-'+entityType, kind:'meeting', entityType, entityId:'1',
      createdAt:entityType === 'client' ? '2026-01-01' : '2026-02-01', transcript:entityType === 'client' ? 'PUBLIC_MEETING' : 'PRIVATE_MEETING'});
  });
  const get = async () => (await request(app.port,'GET','/api/kp/inputs?clientId=1',{cookie})).json.inputs;
  const put = body => request(app.port,'PUT','/api/kp/inputs',{cookie,body:{clientId,...body}});
  const dto = await get();
  assert.equal(dto.projectId, '');
  assert.match(dto.meetingAuto.text,/PUBLIC_MEETING/);
  assert.equal((await put({expectedProjectId:'1',comment:'PRIVATE_COMMENT'})).status,409);
  const saved = await put({expectedProjectId:'',comment:'PUBLIC_COMMENT'});
  assert.equal(saved.json.inputs.comment,'PUBLIC_COMMENT');
  for (const role of ['presale','tz']) {
    const up = await request(app.port,'POST','/api/kp/inputs/file',{cookie,body:{expectedProjectId:'',clientId,role,name:role+'.txt',data:Buffer.from('PUBLIC_'+role).toString('base64')}});
    assert.equal(up.json.inputs[role].where,'сделка');
    assert.doesNotMatch(JSON.stringify(up.json.inputs),/PRIVATE/);
  }
  async function rejectLegacyWrites(comment) {
    const snapshot = () => {
      const state = require('./store.cjs').load(app.db);
      return {
        client: state.clients.find(c => c.id === clientId),
        project: state.projects.find(p => p.id === '1'),
        materials: state.materials,
        files: app.db.all('SELECT * FROM kp_client_docs WHERE client_id = ? ORDER BY id', clientId),
      };
    };
    const before = snapshot();
    const response = await put({comment, meetingText:'stale transcript'});
    assert.equal(response.status, 409);
    assert.match(response.json.error, /Скопируйте/);
    for (const role of ['presale', 'tz']) {
      const body = {clientId, role, name:'stale.txt', data:Buffer.from('stale content').toString('base64')};
      assert.equal((await request(app.port, 'POST', '/api/kp/inputs/file', {cookie, body})).status, 409);
    }
    assert.deepEqual(snapshot(), before);
  }
  await rejectLegacyWrites('PRIVATE_COMMENT');
  const body = {clientId,selected:[{code:'P02'}]};
  const {result} = await runAgent(app.port,cookie,body);
  assert.ok(result.draft);
  assert.doesNotMatch(JSON.stringify([dto,saved.json.inputs,calls,pages,result]),/PRIVATE/);
  for (const marker of ['PUBLIC_presale','PUBLIC_tz','PUBLIC_COMMENT','PUBLIC_MEETING']) assert.ok(JSON.stringify(calls).includes(marker),marker);
  change((s,p,id) => p.members.push(id));
  await rejectLegacyWrites('PUBLIC_COMMENT');
  const allowed = await agent.collect(app.db,actor,body);
  for (const marker of ['PUBLIC_presale','PRIVATE_CONTENT','PRIVATE_MEETING','PRIVATE_COMMENT','PRIVATE_TITLE']) assert.ok(allowed.text.includes(marker),marker);
  let sent = 0;
  await assert.rejects(agent.run(app.db,actor,body,{ycApiKey:'mock',ycFolderId:'mock',ycFetch:async () => {
    sent++;
    change((s,p,id) => { p.members = p.members.filter(x => x !== id); });
    return {ok:false,status:400,text:async () => 'schema'};
  }}), {status:409});
  assert.equal(sent,1);
});
