// Интерактивная страница КП в стиле эталонных КП студии (учебный центр / центр развития):
// содержание пишет агент (JSON), вёрстку, цены и калькулятор собирает CRM по шаблону.
// PDF печатается из этой же страницы headless-браузером (chrome-headless-shell), а если его нет — простым PDF CRM.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFile} = require('node:child_process');

const ASSETS = path.join(__dirname, 'kp-page-assets');
const BK_TG = 'https://t.me/ActivProfiStudio_Bot';
const BK_MAX = 'https://max.ru/id2543190654_5_bot';
const SITE = 'https://activprofistudio.ru/';
const PROMO = {code: 'AKTIV10', pct: 10, until: '31.12.2026', last: '2026-12-31'};
const DEMO_BASE = 'https://3282e845-f18b-4d28-8a84-9123ffc7c054.selstorage.ru/KP/';
const DEMOS = [
  {id: 'uchebny', url: DEMO_BASE + 'demo-uchebny-centr.html', title: 'Демо учебного центра: заявки, группы, документы, переаттестация',
    words: /учебн|обучени|охран\w* труда|промбез|дпо\b|курс|аттестац|удостоверен|слушател|протокол|госреестр|фис фрдо/i, codes: ['P06', 'P07', 'P15', 'P16', 'P17']},
  {id: 'razvitiya', url: DEMO_BASE + 'demo-centr-razvitiya.html', title: 'Демо центра развития: запись, напоминания, абонементы, оплаты',
    words: /центр\w* развития|детск|психолог|школ|клуб|студи|салон|секци|кружк|репетитор|танц|йог|фитнес|запис\w* на/i, codes: ['P04', 'P05']},
];
const STUDIO_PHONES = ['+7 423 202-58-81', '+7 495 857-01-78'];
const LIMIT = {title: 90, sub: 170, short: 90, text: 420, long: 700, label: 90, cell: 160};

let assetCache = null;
function assets() {
  if (!assetCache) {
    const read = name => fs.readFileSync(path.join(ASSETS, name), 'utf8').trim();
    assetCache = {css: read('kp-page.css'), font: read('golos.b64'), mark: read('logo-mark.b64'), full: read('logo-full.b64')};
  }
  return assetCache;
}

// ---------- очистка текста от модели ----------

const PHONE = /(?:\+7|\b8)[\s(\-]*\d{3}[\s)\-]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2}\b/g;
function text(value, max) {
  let out = String(value ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  out = out.replace(PHONE, match => STUDIO_PHONES.some(phone => phone.replace(/\D/g, '') === match.replace(/\D/g, '').replace(/^8/, '7')) ? match : '[телефон убран]');
  out = out.replace(/<[^>]{0,200}>/g, '');
  if (out.length > max) out = out.slice(0, max - 1).replace(/[\s,;:]+\S*$/, '') + '…';
  return out;
}
function list(value, max) { return Array.isArray(value) ? value.slice(0, max) : []; }
function pick(object, ...keys) { for (const key of keys) if (object && object[key] !== undefined && object[key] !== null && object[key] !== '') return object[key]; return ''; }
function num(value, min, max, fallback) { const n = Number(String(value ?? '').replace(',', '.').replace(/[^\d.\-]/g, '')); return Number.isFinite(n) && String(value ?? '').trim() !== '' ? Math.min(max, Math.max(min, n)) : fallback; }

// ---------- калькулятор выгоды ----------

const DEFAULT_CALC = {
  caption: 'В примере — типичный небольшой бизнес. Подставьте свои цифры.',
  groups: [
    {title: 'Ручная работа сейчас', fields: [
      {key: 'q1', label: 'Заявок и записей в неделю', min: 0, max: 500, step: 5, value: 40},
      {key: 'm1', label: 'Минут переписки и звонков на одну заявку', min: 0, max: 60, step: 1, value: 8},
      {key: 'r', label: 'Стоимость часа администратора с налогами, ₽', min: 150, max: 2000, step: 50, value: 450},
    ]},
    {title: 'Потери', fields: [
      {key: 'lost', label: 'Заявок в месяц остаются без ответа', min: 0, max: 200, step: 1, value: 8},
      {key: 'ch', label: 'Средний чек, ₽', min: 300, max: 100000, step: 100, value: 3000},
      {key: 'mg', label: 'Сколько с чека остаётся вам, %', min: 10, max: 90, step: 5, value: 40},
    ]},
  ],
  hours: [{qty: 'q1', minutes: 'm1', perWeek: true}],
  rate: 'r',
  losses: [{label: 'прибыль от заявок, которые теряются без ответа', factors: ['lost', 'ch'], percents: ['mg']}],
  variants: [],
  assumptions: [],
};

function cleanCalc(raw, count, warnings = []) {
  const source = raw && typeof raw === 'object' ? raw : null;
  const fields = new Map();
  const groups = [];
  for (const group of list(source?.groups, 3)) {
    const items = [];
    for (const field of list(group?.fields, 8)) {
      const key = String(field?.key || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
      if (!/^[a-z]/.test(key) || fields.has(key) || fields.size >= 12) continue;
      const label = text(field?.label, 110);
      if (!label) continue;
      let min = num(field?.min, 0, 1e7, 0);
      let max = num(field?.max, 0, 1e8, min + 100);
      if (max <= min) max = min + Math.max(10, min);
      const step = num(field?.step, 0.01, (max - min) || 1, Math.max(1, Math.round((max - min) / 100)));
      const value = num(field?.value, min, max, min + (max - min) / 4);
      const item = {key, label, min, max, step, value};
      fields.set(key, item);
      items.push(item);
    }
    if (items.length) groups.push({title: text(group?.title, 60) || 'Параметры', fields: items});
  }
  const has = key => fields.has(String(key || '').toLowerCase());
  const hours = list(source?.hours, 5).map(item => ({qty: String(item?.qty || '').toLowerCase(), minutes: String(item?.minutes || '').toLowerCase(), perWeek: item?.perWeek === true}))
    .filter(item => has(item.qty) && has(item.minutes) && item.qty !== item.minutes);
  const rate = String(source?.rate || '').toLowerCase();
  const losses = list(source?.losses, 3).map(item => ({
    label: text(item?.label, 110),
    factors: list(item?.factors, 3).map(key => String(key || '').toLowerCase()).filter(has),
    percents: list(item?.percents, 2).map(key => String(key || '').toLowerCase()).filter(has),
  })).map(item => {
    // Поле в процентах — только множитель «/100», не количество; один ключ не может быть и тем и другим.
    const isPercent = key => /%/.test(fields.get(key)?.label || '');
    const percents = [...new Set([...item.percents, ...item.factors.filter(isPercent)])];
    const factors = [...new Set(item.factors.filter(key => !percents.includes(key)))];
    if (factors.length !== item.factors.length) warnings.push('Калькулятор: в строке потерь «' + item.label + '» процентное поле стояло множителем — исправлено.');
    return {...item, factors, percents: percents.slice(0, 2)};
  }).filter(item => item.label && item.factors.length).map(item => {
    // В строке потерь нужен объём в месяц (поле без ₽ и %). Если агент его забыл — берём объём из ручной работы.
    const isCount = key => !/%|₽|руб/i.test(fields.get(key)?.label || '');
    if (item.factors.some(isCount)) return item;
    const first = list(source?.hours, 5).map(h => String(h?.qty || '').toLowerCase()).find(key => fields.has(key));
    if (!first || fields.size >= 12) return item;
    const qty = fields.get(first);
    const perWeek = list(source?.hours, 5).find(h => String(h?.qty || '').toLowerCase() === first)?.perWeek === true;
    let volume = fields.get('vol');
    if (!volume) {
      const k = perWeek ? 4.3 : 1;
      volume = {key: 'vol', label: (perWeek ? qty.label.replace(/в неделю/i, 'в месяц') : qty.label).replace(/^(?!.*в месяц)(.*)$/, '$1 в месяц'), min: 0, max: Math.round(qty.max * k), step: Math.max(1, Math.round(qty.step * k)), value: Math.round(qty.value * k)};
      fields.set('vol', volume);
      groups[groups.length - 1].fields.push(volume);
    }
    warnings.push('Калькулятор: в строке потерь «' + item.label + '» не было объёма в месяц — добавлено поле «' + volume.label + '».');
    return {...item, factors: ['vol', ...item.factors].slice(0, 3)};
  }).filter(item => {
    // Правдоподобие: при значениях по умолчанию одна строка потерь — не больше 300 тыс. ₽ в месяц.
    const value = item.factors.reduce((acc, key) => acc * fields.get(key).value, 1) * item.percents.reduce((acc, key) => acc * fields.get(key).value / 100, 1);
    if (value > 300000) { warnings.push('Калькулятор: строка потерь «' + item.label + '» даёт ' + Math.round(value).toLocaleString('ru-RU') + ' ₽ в месяц при значениях по умолчанию — неправдоподобно, убрана.'); return false; }
    return true;
  });
  const ok = source && groups.length && hours.length && has(rate);
  if (source && !ok) warnings.push('Калькулятор от агента неполный — поставлен типовой калькулятор (заявки, минуты, ставка, потери).');
  const base = ok ? {caption: text(source.caption, 140) || DEFAULT_CALC.caption, groups, hours, rate, losses} : JSON.parse(JSON.stringify(DEFAULT_CALC));
  const rawVariants = list(source?.variants, 4);
  base.variants = Array.from({length: count}, (_, index) => {
    const item = ok ? rawVariants[index] || {} : {};
    return {
      auto: num(item.auto, 0.05, 0.9, Math.min(0.85, 0.4 + 0.15 * index)),
      recover: base.losses.map((_, i) => num(list(item.recover, 3)[i], 0, 0.6, Math.min(0.5, 0.3 + 0.1 * index))),
      run: (() => { const run = Math.round(num(item.run, 0, 1e9, 0)); if (run > 60000) { warnings.push('Калькулятор: ежемесячные расходы ' + run + ' ₽ похожи на цену, а не на расходы — поставлен 0.'); return 0; } return run; })(),
    };
  });
  base.assumptions = list(source?.assumptions, 4).map(item => text(item, 260)).filter(Boolean);
  return base;
}

// ---------- содержание страницы ----------

function cleanStages(raw, warnings, name) {
  let stages = list(raw, 5).map(item => ({
    title: text(pick(item, 'title', 'benefit', 'name'), LIMIT.short),
    share: num(pick(item, 'share', 'percent'), 0, 100, 0),
    when: text(pick(item, 'when', 'duration', 'srok'), 40),
    saves: text(pick(item, 'saves', 'economy', 'eco'), LIMIT.text),
    problem: text(pick(item, 'problem', 'removes'), LIMIT.text),
    does: text(pick(item, 'does', 'do', 'work'), LIMIT.long),
    accepts: text(pick(item, 'accepts', 'accept', 'acceptance'), LIMIT.text),
  })).filter(item => item.title && (item.does || item.saves));
  if (!stages.length) return [];
  if (stages.length > 4) { stages = stages.slice(0, 4); warnings.push('«' + name + '»: оставлены первые четыре этапа.'); }
  const sum = stages.reduce((total, item) => total + item.share, 0);
  if (!sum) stages.forEach(item => { item.share = 100 / stages.length; });
  else stages.forEach(item => { item.share = item.share ? item.share / sum * 100 : 0; });
  for (const item of stages) if (item.share < 10) item.share = 10;
  const again = stages.reduce((total, item) => total + item.share, 0);
  stages.forEach(item => { item.share = Math.round(item.share / again * 1000) / 10; });
  return stages;
}

// raw — ответ агента (или сохранённая страница), count — число вариантов в форме.
function cleanPage(raw, count, warnings = []) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const unprefix = value => String(value || '').replace(/^\s*(сейчас|после(\s+автоматизации)?|было|стало)\s*[:—–-]\s*/i, '').replace(/^./, c => c.toUpperCase());
  const pains = list(source.pains, 5).map(item => ({now: text(unprefix(pick(item, 'now', 'before', 'сейчас')), 170), after: text(unprefix(pick(item, 'after', 'после')), 170)})).filter(item => item.now && item.after).slice(0, 4);
  const rawVariants = list(source.variants, 4);
  const variants = Array.from({length: count}, (_, index) => {
    const item = rawVariants[index] || {};
    const name = 'вариант ' + (index + 1);
    return {
      benefit: text(pick(item, 'benefit', 'short'), LIMIT.short),
      composition: text(pick(item, 'composition', 'summary'), 200),
      head: text(pick(item, 'head', 'headline'), 150),
      scope: text(item.scope, 400),
      duration: text(pick(item, 'duration', 'srok'), 40),
      firstResult: text(item.firstResult, 40),
      recommended: item.recommended === true,
      stages: cleanStages(item.stages, warnings, name),
    };
  });
  let recommended = variants.findIndex(item => item.recommended);
  if (recommended < 0) recommended = Math.min(count - 1, Math.max(0, Number(source.recommended) - 1 || 0));
  variants.forEach((item, index) => { item.recommended = index === recommended; });
  const compare = list(source.compare, 8).map(row => ({label: text(row?.label, 60), cells: Array.from({length: count}, (_, i) => text(list(row?.cells, 4)[i], LIMIT.cell) || '—')})).filter(row => row.label && !/^срок/i.test(row.label));
  const pairs = (value, max, a, b) => list(value, max).map(item => ({title: text(pick(item, 'title', a), 70), text: text(pick(item, 'text', b), 260)})).filter(item => item.title && item.text);
  return {
    title: text(source.title, LIMIT.title),
    sub: text(source.sub, LIMIT.sub),
    weeks: text(pick(source, 'weeks', 'firstResult'), 20),
    pains,
    variants,
    recommended,
    compare,
    monthly: text(source.monthly, 400),
    separate: text(source.separate, 400),
    demoSteps: pairs(source.demoSteps, 5, 'step', 'what'),
    next: pairs(source.next, 3, 'step', 'what'),
    calc: cleanCalc(source.calc, count, warnings),
  };
}

function suggestDemo(textValue, codes = []) {
  const haystack = String(textValue || '');
  for (const demo of DEMOS) if (demo.words.test(haystack)) return {url: demo.url, title: demo.title, reason: 'по нише клиента'};
  for (const demo of DEMOS) if (codes.some(code => demo.codes.includes(code))) return {url: demo.url, title: demo.title, reason: 'по выбранным позициям прайса'};
  return null;
}

function cleanDemo(value) {
  const url = String(value || '').trim();
  return /^https:\/\/[^\s"'<>]{4,400}$/i.test(url) ? url : '';
}

// ---------- вёрстка ----------

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
}
function thousand(value) {
  const n = Math.round(Number(value) || 0);
  if (n >= 1e6) return (Math.round(n / 1e4) / 100).toLocaleString('ru-RU') + ' млн ₽';
  if (n >= 1e4) return (Math.round(n / 100) / 10).toLocaleString('ru-RU') + ' тыс. ₽';
  return n.toLocaleString('ru-RU') + ' ₽';
}
function from(value) { return 'от ' + thousand(value); }

function variantPrices(variant) {
  const subtotal = (variant.lines || []).reduce((sum, line) => sum + (Number(line.qty) || 0) * (Number(line.price) || 0), 0);
  const discount = Math.min(100, Math.max(0, Number(variant.discount) || 0));
  return {subtotal, discount, total: Math.round(subtotal * (1 - discount / 100))};
}

function stagePrices(total, stages) {
  if (!stages.length) return [];
  const out = [];
  let left = total;
  stages.forEach((stage, index) => {
    const value = index === stages.length - 1 ? left : Math.round(total * stage.share / 100 / 500) * 500;
    out.push(Math.max(0, value));
    left -= value;
  });
  return out;
}

function companyLabel(client) {
  const candidates = [client?.company, client?.name].map(item => String(item || '').trim()).filter(item => item && (item.match(/\d/g) || []).length < 6);
  return candidates[0] || '';
}

function bk(cls = 'o', sm = ' sm') {
  return `<a class="b ${cls}${sm}" href="${BK_TG}" target="_blank" rel="noopener">Записаться в Telegram</a><a class="b ${cls}${sm}" href="${BK_MAX}" target="_blank" rel="noopener">Записаться в Макс</a>`;
}
const PONLY = `<span class="ponly" style="margin-top:6px">Записаться на созвон: Telegram <a href="${BK_TG}">t.me/ActivProfiStudio_Bot</a> · Макс <a href="${BK_MAX}">max.ru/id2543190654_5_bot</a></span>`;

function calcHtml(calc, names, prices, promo) {
  let fields = '';
  for (const group of calc.groups) {
    fields += `<h3>${esc(group.title)}</h3>`;
    for (const f of group.fields) {
      fields += `<div class="bc-f"><div class="bc-l"><label for="bc_${f.key}n">${esc(f.label)}</label><input type="number" id="bc_${f.key}n" min="${f.min}" step="${f.step}" value="${f.value}" data-k="${f.key}"></div><input type="range" id="bc_${f.key}" min="${f.min}" max="${f.max}" step="${f.step}" value="${f.value}" data-k="${f.key}" aria-label="${esc(f.label)}"></div>`;
    }
  }
  const sel = 0;
  const vs = names.map((name, i) => `<button type="button" data-i="${i}" class="${i === sel ? 'on' : ''}">Вариант ${i + 1}<small>${esc(name)}</small></button>`).join('');
  const pr = promo ? `<label class="bc-pr"><input type="checkbox" id="bc_promo"> С промокодом ${PROMO.code}: −${PROMO.pct}% к цене при договоре до ${PROMO.until}</label>` : '';
  const pct = calc.variants.map((v, i) => names[i] + ' ' + Math.round(v.auto * 100) + '%').join(', ');
  const asm = [
    'Доля ручной работы, которую убирает вариант: ' + pct + '.',
    calc.losses.length ? 'Какую часть потерь возвращает вариант: ' + calc.variants.map((v, i) => names[i] + ' ' + Math.round((v.recover[0] || 0) * 100) + '%').join(', ') + '.' : '',
    calc.variants.some(v => v.run) ? 'Ежемесячные расходы на серверы и сервисы вычитаются: ' + calc.variants.map((v, i) => names[i] + ' ' + v.run.toLocaleString('ru-RU') + ' ₽').join(', ') + '.' : 'Ежемесячные расходы на хостинг, сервисы и ИИ в расчёт не входят: точную сумму назовём после выбора состава.',
    'Цена варианта — нижняя граница «от» из предложения.',
    ...calc.assumptions,
  ].filter(Boolean).map(item => `<li>${esc(item)}</li>`).join('');
  const html = `<div class="bc" id="bcalc"><div class="bc-in"><p class="bc-cap">${esc(calc.caption)}</p><h3>Какой вариант посчитать</h3><div class="bc-vs" id="bc_vs">${vs}</div>${pr}<p class="bc-ponly" id="bc_vtxt" style="font-size:14px;margin:0 0 8px"></p>${fields}</div>
<div><div class="bc-out" aria-live="polite"><div class="bc-now"><div><span>Ручная работа сейчас, в месяц</span><b id="bc_h">0 ч</b></div><div><span>Это стоит в месяц</span><b id="bc_c">0 ₽</b></div></div>
<div class="bc-row"${calc.losses.length ? '' : ' style="display:none"'}><span id="bc_lossL"></span><b id="bc_loss"></b></div>
<div class="bc-row"><span>Вариант <span id="bc_vn" style="display:inline;color:#fff"></span>: высвобождается времени</span><b id="bc_sh"></b></div>
<div class="bc-row"><span>Экономия на ручной работе в месяц</span><b id="bc_sr"></b></div>
<div class="bc-row"${calc.losses.length ? '' : ' style="display:none"'}><span id="bc_exL"></span><b id="bc_ex"></b></div>
<div class="bc-row" id="bc_runR"><span>Ежемесячные расходы на серверы и сервисы</span><b id="bc_run" class="neg"></b></div>
<div class="bc-row tot"><span>Чистая выгода в месяц</span><b id="bc_net"></b></div>
<div class="bc-row"><span>Стоимость варианта <span id="bc_pl" style="display:inline"></span></span><b id="bc_p"></b></div>
<div class="bc-big"><div><span>Окупаемость</span><b id="bc_pb"></b></div><div><span>Выгода за 12 месяцев с учётом цены</span><b id="bc_y"></b></div></div>
<p class="bc-msg" id="bc_msg"></p>
<div class="bc-ch"><div class="t">Накопленная выгода минус стоимость варианта, по месяцам</div><div class="bc-bars" id="bc_bars"></div><div class="bc-mx">${Array.from({length: 12}, (_, i) => `<span>${i + 1}</span>`).join('')}</div></div></div>
</div></div>
<div class="bc-tw"><table class="bc-tab"><thead><tr><th>Все варианты при этих цифрах</th><th>Выгода в месяц</th><th>Цена</th><th>Окупаемость</th><th>За 12 месяцев</th></tr></thead><tbody id="bc_tab"></tbody></table></div>
<ul class="bc-asm"><li><b>Пример расчёта. Точно посчитаем по цифрам вашей компании.</b> Допущения ориентировочные, это не гарантия экономии.</li>${asm}</ul>
<div class="bc-cta"><p><b>Проверим расчёт на ваших цифрах.</b> Расчёт ориентировочный, на созвоне уточним.</p><div class="bcb"><a href="${BK_TG}" target="_blank" rel="noopener">Записаться в Telegram</a><a href="${BK_MAX}" target="_blank" rel="noopener">Записаться в Макс</a></div><p class="bc-ponly" style="width:100%">Записаться на созвон: Telegram <a style="background:none;color:var(--t);padding:0;display:inline" href="${BK_TG}">t.me/ActivProfiStudio_Bot</a> · Макс <a style="background:none;color:var(--t);padding:0;display:inline" href="${BK_MAX}">max.ru/id2543190654_5_bot</a></p></div>`;
  const data = {
    V: calc.variants.map((v, i) => ({name: names[i], p: prices[i], pl: from(prices[i]), auto: v.auto, recover: v.recover, run: v.run})),
    sel, pct: promo ? PROMO.pct : 0, hours: calc.hours, rate: calc.rate, losses: calc.losses,
  };
  const js = `(function(){const D=${JSON.stringify(data).replace(/</g, '\\u003c')};const $=i=>document.getElementById(i);let sel=D.sel;
const f=n=>(n<0?'−':'')+Math.abs(Math.round(n)).toLocaleString('ru-RU'),R=n=>f(n)+' ₽',kR=n=>(n<0?'−':'')+(Math.abs(n)>=1e6?(Math.abs(n)/1e6).toFixed(2).replace('.',',')+' млн ₽':(Math.abs(n)<1e5?(Math.round(Math.abs(n)/100)/10).toLocaleString('ru-RU'):Math.round(Math.abs(n)/1000).toLocaleString('ru-RU'))+' тыс. ₽');
const ks=[...document.querySelectorAll('#bcalc input[type=range]')].map(e=>e.dataset.k);
function vals(){const v={};ks.forEach(k=>v[k]=Math.max(0,+$('bc_'+k+'n').value||0));return v}
function model(v,V){let mins=0;D.hours.forEach(x=>{mins+=(v[x.qty]||0)*(x.perWeek?4.3:1)*(v[x.minutes]||0)});const h=mins/60,cost=h*(v[D.rate]||0);
const L=D.losses.map(l=>l.factors.reduce((a,k)=>a*(v[k]||0),1)*l.percents.reduce((a,k)=>a*(v[k]||0)/100,1));const loss=L.reduce((a,b)=>a+b,0);
const sh=h*V.auto,sr=sh*(v[D.rate]||0),ex=L.reduce((a,b,i)=>a+b*(V.recover[i]||0),0);
return {h,cost,loss,lossL:D.losses.map(l=>l.label).join('; '),sh,sr,ex,exL:'возвращённая часть потерь',run:V.run}}
function price(V){const p=$('bc_promo');return V.p*(p&&p.checked?(100-D.pct)/100:1)}
function res(v,i){const V=D.V[i],m=model(v,V),run=m.run||0,net=m.sr+m.ex-run,P=price(V);const pb=net>0?P/net:Infinity;return Object.assign(m,{V,run,net,P,pb,y:12*net-P})}
function pbT(pb){return pb===Infinity?'не окупается':pb<1?'меньше 1 мес.':(pb<10?pb.toFixed(1).replace('.',','):Math.round(pb))+' мес.'}
function calc(){const v=vals(),r=res(v,sel);
 $('bc_h').textContent=f(r.h)+' ч';$('bc_c').textContent=R(r.cost);$('bc_lossL').textContent='Сейчас теряется в месяц: '+r.lossL;$('bc_loss').textContent=R(r.loss);
 $('bc_vn').textContent=(sel+1)+' «'+r.V.name+'»';$('bc_sh').textContent=f(r.sh)+' ч';$('bc_sr').textContent='+'+R(r.sr);
 $('bc_exL').textContent=r.ex>0?'Плюс '+r.exL:'Дополнительный доход в этом варианте не считаем';$('bc_ex').textContent=r.ex>0?'+'+R(r.ex):'0 ₽';
 $('bc_runR').style.display=r.V.run?'':'none';$('bc_run').textContent='−'+R(r.run);
 $('bc_net').textContent=R(r.net);$('bc_net').className=r.net<0?'neg':'';
 const pc=$('bc_promo')&&$('bc_promo').checked;$('bc_pl').textContent='('+r.V.pl+(pc?', с промокодом':'')+')';$('bc_p').textContent=R(r.P);
 $('bc_pb').textContent=pbT(r.pb);$('bc_pb').className=r.pb>12?'neg':'';$('bc_y').textContent=(r.y>0?'+':'')+R(r.y);$('bc_y').className=r.y<0?'neg':'';
 $('bc_msg').textContent=r.net<=0?'При этих цифрах вариант не окупается: экономия меньше ежемесячных расходов. Посмотрите вариант попроще или подставьте свои объёмы.':r.pb<=12?'Вложения возвращаются на '+Math.ceil(r.pb)+'-м месяце, дальше выгода копится каждый месяц.':'За первый год вложения не вернутся полностью: окупаемость около '+pbT(r.pb)+' Это честный расчёт при этих объёмах; при большем потоке срок короче.';
 $('bc_vtxt').textContent='Пример расчёта для варианта '+(sel+1)+' «'+r.V.name+'»'+(pc?', с промокодом':'')+'. Цифры по умолчанию, их можно поменять в онлайн-версии.';
 const cum=[];for(let k=1;k<=12;k++)cum.push(r.net*k-r.P);const mx=Math.max(1,...cum.map(c=>Math.max(c,0))),mn=Math.max(1,...cum.map(c=>Math.max(-c,0))),H=120,z=H*mx/(mx+mn);
 $('bc_bars').innerHTML='<i style="top:'+z+'px"></i>'+cum.map(c=>{const h=Math.max(2,Math.abs(c)/(mx+mn)*H);return '<div class="bc-bar" title="'+R(c)+'"><s class="'+(c>=0?'p':'n')+'" style="'+(c>=0?'top:'+(z-h)+'px;height:'+h+'px':'top:'+z+'px;height:'+h+'px')+'"></s></div>'}).join('');
 $('bc_tab').innerHTML=D.V.map((V,i)=>{const q=res(v,i);const n=document.createElement('td');n.textContent=(i+1)+'. '+V.name;return '<tr class="'+(i===sel?'on':'')+'">'+n.outerHTML+'<td class="'+(q.net<0?'neg':'')+'">'+R(q.net)+'</td><td>'+kR(q.P)+'</td><td class="'+(q.pb>12?'neg':'')+'">'+pbT(q.pb)+'</td><td class="'+(q.y<0?'neg':'')+'">'+(q.y>0?'+':'')+kR(q.y)+'</td></tr>'}).join('')}
document.querySelectorAll('#bcalc input[type=range]').forEach(e=>e.addEventListener('input',()=>{$('bc_'+e.dataset.k+'n').value=e.value;calc()}));
document.querySelectorAll('#bcalc input[type=number]').forEach(e=>e.addEventListener('input',()=>{const r=$('bc_'+e.dataset.k);if(r)r.value=e.value;calc()}));
document.querySelectorAll('#bc_vs button').forEach(b=>b.onclick=()=>{sel=+b.dataset.i;document.querySelectorAll('#bc_vs button').forEach(x=>x.classList.toggle('on',x===b));calc()});
if($('bc_promo'))$('bc_promo').addEventListener('change',calc);calc();window.bcSel=i=>{const b=document.querySelector('#bc_vs button[data-i="'+i+'"]');if(b)b.click()}})();`;
  return {html, js};
}

// page — очищенное содержание (cleanPage), document — форма КП (kp.cleanDocument), meta — {client, author, date, version, demo, today}
function renderPage(pageRaw, document, meta = {}) {
  const A = assets();
  const variantsForm = document.variants || [];
  const page = cleanPage(pageRaw, variantsForm.length);
  const today = String(meta.today || new Date(Date.now() + 10 * 3600e3).toISOString().slice(0, 10));
  const promo = today <= PROMO.last && variantsForm.some(item => Number(item.discount) > 0);
  const demo = cleanDemo(meta.demo);
  const V = variantsForm.map((form, index) => {
    const content = page.variants[index];
    const prices = variantPrices(form);
    const promoTotal = promo ? Math.round(prices.subtotal * (1 - PROMO.pct / 100)) : prices.subtotal;
    const stagesRaw = content.stages.length ? content.stages : [{title: content.benefit || form.name, share: 100, when: content.duration || form.duration || '', saves: '', problem: '', does: (form.lines || []).map(line => line.name).join('; '), accepts: 'Работающий результат на тестовых данных.'}];
    const sp = stagePrices(prices.subtotal, stagesRaw);
    const stages = stagesRaw.map((stage, i) => ({...stage, price: sp[i], promoPrice: promo ? Math.round(sp[i] * (1 - PROMO.pct / 100)) : 0}));
    return {
      name: form.name, benefit: content.benefit || form.name, composition: content.composition || (form.lines || []).map(line => line.name).join(', '),
      head: content.head || content.benefit || form.name, scope: content.scope, srok: content.duration || form.duration || 'срок уточним на созвоне',
      price: prices.subtotal, promoPrice: promoTotal, stages, rec: index === page.recommended,
    };
  });
  if (!V.length) throw new Error('Нет вариантов для страницы КП');
  const rec = Math.max(1, V.findIndex(v => v.rec) + 1);
  const minPrice = Math.min(...V.map(v => v.price));
  const title = page.title || 'Автоматизация без ручной рутины';
  const sub = page.sub || ('Предложение для ' + (companyLabel(meta.client) || 'вашей компании'));
  const weeks = page.weeks || V[rec - 1].stages[0].when || 'от 2';
  const company = companyLabel(meta.client);
  const e = esc;

  const ps = page.pains.map(p => `<div class="pr"><div class="pw">${e(p.now)}</div><div class="parr">→</div><div class="pn">${e(p.after)}</div></div>`).join('');
  const sums = V.map((v, i) => `<div class="sum${v.rec ? ' rec' : ''}">${v.rec ? '<div class="tagrec">Рекомендуем</div>' : ''}<div class="sv">Вариант ${i + 1} · ${e(v.name)}</div><div class="sb">${e(v.benefit)}</div><div class="sh">${e(v.composition)}</div><div class="sp">${e(from(v.price))}</div><div class="ss">${e(v.srok)} · этапов: ${v.stages.length}</div>${promo ? `<div class="pp">С промокодом ${PROMO.code}: ${e(from(v.promoPrice))}</div>` : ''}<a class="b ${v.rec ? 'o' : 's'} noprint" href="#var" data-goto="${i + 1}">Смотреть этапы</a></div>`).join('');
  const tabs = V.map((v, i) => `<button class="tab${i + 1 === rec ? ' on' : ''}" data-v="${i + 1}">Вариант ${i + 1}<small>${e(v.name)}</small></button>`).join('');
  const vps = V.map((v, i) => {
    const st = v.stages.map((s, j) => `<details class="stg"${j === 0 ? ' open' : ''}><summary><span class="snum">Этап ${j + 1}</span><span class="sben">${e(s.title)}</span><span class="spr">${e(from(s.price))}<small>${e(s.when)}</small>${promo ? `<span class="pp">с промокодом ${e(from(s.promoPrice))}</span>` : ''}</span><span class="chev"></span></summary>
<div class="sbody"><p class="ec"><b>Что экономите</b>${e(s.saves || '—')}</p><p class="pb"><b>Какую проблему убирает</b>${e(s.problem || '—')}</p><p><b>Что делаем</b>${e(s.does || '—')}</p><p><b>Что принимаете</b>${e(s.accepts || '—')}</p><div class="pay"><span>Оплата этапа: <strong>${e(from(s.price))}</strong>${promo ? ` (с промокодом ${PROMO.code}: ${e(from(s.promoPrice))})` : ''} перед стартом этапа</span><span>${j + 1 < v.stages.length ? 'Следующий этап только после вашей приёмки' : 'Финальная приёмка и передача системы'}</span></div></div></details>`).join('');
    return `<div class="vpanel${i + 1 === rec ? ' on' : ''}" data-v="${i + 1}"><div class="band"><div><div class="bk">Вариант ${i + 1} из ${V.length} · ${e(v.name)}</div><div class="bt">${e(v.head)}</div></div>
<div class="br"><b>${e(from(v.price))}</b><span>${e(v.srok)} · этапов: ${v.stages.length} · первый этап ${e(from(v.stages[0].price))}</span>${promo ? `<a class="bpromo" href="#promo">С промокодом ${PROMO.code}: ${e(from(v.promoPrice))}</a>` : ''}</div></div>
${v.scope ? `<div class="scope">${e(v.scope)}</div>` : ''}${st}
<div class="vcta"><p><b>Хотите начать с варианта ${i + 1}?</b> Выберите время для созвона на 20 минут или просто ответьте на письмо с этим КП.${promo ? ` Назовите промокод ${PROMO.code} при созвоне или в ответе на письмо.` : ''}${PONLY}</p><div class="bb">${bk()}${demo ? `<a class="b s sm" href="${e(demo)}" target="_blank" rel="noopener">Открыть демо</a>` : ''}</div></div></div>`;
  }).join('');
  const cmpHead = '<tr><th></th>' + V.map((v, i) => `<th>Вариант ${i + 1} · ${e(v.name)}<br><span style="font-weight:400;opacity:.8">${e(from(v.price))}</span></th>`).join('') + '</tr>';
  const cmpRowsData = [...page.compare.map(row => [row.label, ...row.cells]), ['Срок', ...V.map(v => v.srok)], ['Этапов', ...V.map(v => String(v.stages.length))]];
  const cmpRows = cmpRowsData.map(row => '<tr><th>' + e(row[0]) + '</th>' + row.slice(1).map((cell, k) => `<td${k + 1 === rec ? ' class=x2' : ''}>${e(cell)}</td>`).join('') + '</tr>').join('');
  const conds = [
    ['Оплата и приёмка', 'Каждый этап оплачивается перед стартом. Следующий этап начинается только после того, как вы приняли предыдущий. В каждый этап входят тестирование, исправление ошибок при приёмке и обучение ваших сотрудников.'],
    ['Сроки', 'Отсчёт после получения данных, примеров и доступов. При интеграциях и согласованиях срок может вырасти, об этом договоримся до старта.'],
    ['Ежемесячные расходы', page.monthly || 'Хостинг, ИИ, шлюзы мессенджеров и эквайринг оплачиваются отдельно по тарифам сервисов и в стоимость внедрения не входят. Точную сумму назовём после выбора состава.'],
    ['Что оценивается отдельно', page.separate || 'Перенос старой истории, нестандартные интеграции, телефония и доработки сверх согласованного состава этапа.'],
    ...(demo ? [['Демо', 'Демо показывает, как может выглядеть система. Это прототип, а не готовый продукт: данные в нём вымышленные, разделы настраиваются под ваши процессы.']] : []),
    ['Оценка', 'Цены указаны «от» и предварительно. Итоговую цену и срок фиксируем после созвона и согласования состава работ.' + (promo ? ` Промокод ${PROMO.code} даёт скидку ${PROMO.pct}% при подписании договора до ${PROMO.until}.` : '')],
  ].map(([a, b]) => `<div class="cd"><h3>${e(a)}</h3><p>${e(b)}</p></div>`).join('');
  const nextDefault = [
    {title: 'Созвон 20 минут', text: 'Расскажете, как сейчас устроена работа. Подберём вариант и состав первого этапа.'},
    {title: 'Пришлите данные', text: 'Примеры заявок, таблиц и документов, с которыми работаете сейчас.'},
    {title: 'Старт первого этапа', text: 'Фиксируем цену и срок, вы платите только за первый этап.'},
  ];
  const nxt = nextDefault.map((item, i) => page.next[i] || item).map((item, i) => `<div><i>${i + 1}</i><b>${e(item.title)}</b><span>${e(item.text)}</span></div>`).join('');
  const names = V.map(v => v.name);
  const W = calcHtml(page.calc, names, V.map(v => v.price), promo);
  let promoStrip = '';
  let promoSec = '';
  if (promo) {
    promoStrip = `<div class="promo" id="promotop"><div class="w"><span class="pcode">${PROMO.code}</span><span><b>Скидка ${PROMO.pct}%</b> на все этапы при подписании договора до ${PROMO.until}. Назовите промокод при созвоне или в ответе на письмо.</span><a href="#promo">Цены со скидкой →</a></div></div>`;
    const rows = V.map((v, i) => `<tr><td>Вариант ${i + 1} · ${e(v.name)}</td><td>${e(from(v.price))}</td><td class="pp">${e(from(v.promoPrice))}</td><td>${e(from(v.stages[0].price))} → ${e(from(v.stages[0].promoPrice))}</td></tr>`).join('');
    promoSec = `<section class="s g" id="promo"><div class="w"><div class="sk">Промокод</div><h2>Скидка ${PROMO.pct}% по промокоду <span class="pcode" style="font-size:26px">${PROMO.code}</span></h2><p style="margin:-10px 0 18px">Действует при подписании договора до ${PROMO.until} на все этапы выбранного варианта. Назовите промокод при созвоне или в ответе на письмо.</p><div class="tw"><table class="ptab"><thead><tr><th>Вариант</th><th>Цена</th><th>С промокодом</th><th>Первый этап</th></tr></thead><tbody>${rows}</tbody></table></div><div class="vcta" style="margin-top:16px"><p><b>Чтобы успеть до ${PROMO.until},</b> запишитесь на созвон заранее: обсудим вариант и подготовим договор.${PONLY}</p><div class="bb">${bk()}</div></div></div></section>`;
  }
  const demoSteps = page.demoSteps.length ? page.demoSteps : [];
  const demoSec = demo ? `<section class="s" id="demo"><div class="w"><div class="sk">Демо</div><h2>Посмотрите, как это работает</h2><div class="demo">${demoSteps.length ? `<ol class="dl">${demoSteps.map(s => `<li><b>${e(s.title)}</b>${e(s.text)}</li>`).join('')}</ol>` : '<div></div>'}
<div class="dbox"><h3>Интерактивное демо</h3><p>Работает в браузере и с телефона, ничего устанавливать не нужно. Данные в демо вымышленные.</p><p style="color:#FFD9C2"><b>Это прототип, а не готовый продукт.</b> Разделы, поля, документы и сообщения настраиваются под ваши процессы: лишнее уберём, недостающее добавим.</p><a class="b o" href="${e(demo)}" target="_blank" rel="noopener">Открыть демо</a><p class="ponly" style="margin-top:10px">${e(demo)}</p></div></div></div></section>` : '';
  const forWhom = [company ? 'Для: ' + company : '', meta.date ? String(meta.date) : '', meta.version ? 'версия ' + meta.version : '', 'предварительный расчёт'].filter(Boolean).join(' · ');
  const author = text(meta.author, 80) || 'Ксения Симанихина';
  const css = A.css.replace('%FONT%', A.font);
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>КП АктивПрофи: ${e(title)}</title><link rel="icon" href="${A.mark}"><style>${css}</style></head><body>
<header><div class="w"><a class="logo" href="#top"><img src="${A.mark}" alt="">АктивПрофи</a><nav><a href="#pains">Задачи</a><a href="#sum">Варианты</a>${promo ? '<a href="#promo">Промокод</a>' : ''}<a href="#calc">Калькулятор выгоды</a><a href="#var">Этапы</a>${demo ? '<a href="#demo">Демо</a>' : ''}<a href="#cmp">Сравнение</a><a href="#cond">Условия</a></nav>
<div class="hb">${demo ? `<a class="b s sm" href="${e(demo)}" target="_blank" rel="noopener">Открыть демо</a>` : ''}<a class="b o sm" href="#next">Записаться на созвон</a></div></div></header>
${promoStrip}<section class="hero" id="top"><div class="w"><div class="lg"><img src="${A.full}" alt="АктивПрофи"></div><div>
<div class="k">Коммерческое предложение</div><h1>${e(title)}</h1><p class="sub">${e(sub)}</p>
<div class="nums"><div><b>${e(weeks)}</b><span>${/нед/.test(weeks) ? 'до первого результата' : 'недель до первого результата'}</span></div><div><b>${e(minPrice >= 1e6 ? 'от ' + (Math.round(minPrice / 1e4) / 100).toLocaleString('ru-RU') : 'от ' + Math.round(minPrice / 1000).toLocaleString('ru-RU'))}</b><span>${minPrice >= 1e6 ? 'млн' : 'тыс.'} ₽, оплата по этапам</span></div></div>
<div class="sig"><b>${e(author)}</b>АктивПрофи · activprofistudio.ru${forWhom ? '<br>' + e(forWhom) : ''}</div>
<div class="acts">${demo ? `<a class="b o" href="${e(demo)}" target="_blank" rel="noopener">Открыть демо</a>` : ''}<a class="b ${demo ? 'wh' : 'o'}" href="#sum">Смотреть варианты</a><a class="b wh" href="#calc">Посчитать выгоду</a><button class="b wh noprint" onclick="window.print()">Сохранить в PDF</button></div>
${demo ? `<p style="margin:12px 0 0;color:#D7F1F3;font-size:14px">Демо: это прототип, а не готовый продукт. Разделы, документы и сообщения настраиваются под ваши процессы.</p><p class="ponly" style="color:#D7F1F3">Демо: ${e(demo)}</p>` : ''}</div></div></section>
${ps ? `<section class="s" id="pains"><div class="w"><div class="sk">Задачи</div><h2>Что перестанет отнимать время</h2><div class="ph"><span>Сейчас</span><span></span><span>После автоматизации</span></div>${ps}</div></section>` : ''}
<section class="s g" id="sum"><div class="w"><div class="sk">Резюме</div><h2>Выберите, с чего начать</h2><div class="sums n${V.length}" style="grid-template-columns:repeat(${V.length},1fr)">${sums}</div>
<div class="vcta" style="margin-top:18px"><p><b>Не уверены, какой вариант нужен?</b> За 20 минут созвона подберём состав первого этапа под ваш объём.${PONLY}</p><div class="bb">${bk()}</div></div></div></section>
${promoSec}
<section class="s" id="calc"><div class="w"><div class="sk">Калькулятор выгоды</div><h2>Сколько сэкономит автоматизация и когда окупится</h2><p style="margin:-10px 0 18px">Подвигайте ползунки или впишите свои цифры и выберите вариант: калькулятор покажет, сколько часов и денег уходит на ручную работу сейчас, сколько сэкономит вариант и когда окупится. Расчёт ориентировочный, на созвоне уточним.</p>${W.html}</div></section>
<section class="s g" id="var"><div class="w"><div class="sk">Варианты и этапы</div><h2>Каждый этап со своей оплатой и приёмкой</h2><div class="tabs" role="tablist">${tabs}</div>${vps}</div></section>
${demoSec}
<section class="s g" id="cmp"><div class="w"><div class="sk">Сравнение</div><h2>Чем отличаются варианты</h2><div class="tw"><table class="cmp"><thead>${cmpHead}</thead><tbody>${cmpRows}</tbody></table></div></div></section>
<section class="s" id="cond"><div class="w"><div class="sk">Условия</div><h2>Как работаем</h2><div class="conds">${conds}</div></div></section>
<section class="fin" id="next"><div class="w"><div class="k">Следующий шаг</div><h2>Начните с одного этапа и проверьте результат</h2><div class="steps">${nxt}</div>
<div class="acts">${bk('o', '')}${demo ? `<a class="b wh" href="${e(demo)}" target="_blank" rel="noopener">Открыть демо</a>` : ''}</div>
<p class="ponly" style="margin:14px 0 0;color:#fff;font-size:16px"><b>Записаться на созвон:</b> Telegram <a href="${BK_TG}" style="color:#fff">t.me/ActivProfiStudio_Bot</a> · Макс <a href="${BK_MAX}" style="color:#fff">max.ru/id2543190654_5_bot</a></p>
<p class="noprint" style="margin:14px 0 0;color:#D7F1F3">Кнопки открывают онлайн-запись в нашем боте: выберите свободное время, подтверждение придёт сразу.</p>
<p style="margin:16px 0 0;color:#D7F1F3">Удобнее письмом? Просто ответьте на письмо, в котором пришло это КП, и напишите удобное время для созвона.${promo ? ` Не забудьте назвать промокод <b style="color:#fff">${PROMO.code}</b>: скидка ${PROMO.pct}% при подписании договора до ${PROMO.until}.` : ''}</p>
<div class="fsig"><b>${e(author)}</b>АктивПрофи · автоматизация бизнеса и ИИ · <a href="${SITE}" style="color:#fff">activprofistudio.ru</a></div></div></section>
<footer>АктивПрофи · activprofistudio.ru</footer>
<script>
const $$=s=>[...document.querySelectorAll(s)];
function showV(n){$$('.tab').forEach(t=>t.classList.toggle('on',t.dataset.v==n));$$('.vpanel').forEach(p=>p.classList.toggle('on',p.dataset.v==n))}
$$('.tab').forEach(t=>t.onclick=()=>showV(t.dataset.v));$$('[data-goto]').forEach(a=>a.addEventListener('click',()=>showV(a.dataset.goto)));
window.addEventListener('beforeprint',()=>$$('details.stg').forEach(d=>d.open=true));
${W.js}
</script></body></html>`;
}

// ---------- PDF ----------

const CHROME_CANDIDATES = [
  process.env.KP_PDF_CHROME,
  '/opt/crm-pdf/chrome-headless-shell-linux64/chrome-headless-shell',
].filter(Boolean);

function chromePath() {
  return CHROME_CANDIDATES.find(item => { try { fs.accessSync(item, fs.constants.X_OK); return true; } catch { return false; } }) || '';
}

let pdfQueue = Promise.resolve();
function htmlToPdf(html, options = {}) {
  const run = () => new Promise((resolve, reject) => {
    const chrome = options.chrome || chromePath();
    if (!chrome) return reject(Object.assign(new Error('Нет headless-браузера для PDF'), {code: 'NO_CHROME'}));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-pdf-'));
    const input = path.join(dir, 'kp.html');
    const output = path.join(dir, 'kp.pdf');
    // для печати раскрываем все этапы и показываем все варианты сразу
    fs.writeFileSync(input, html.replace('<body>', '<body class="print">').replace(/<details class="stg">/g, '<details class="stg" open>'));
    const args = ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
      '--user-data-dir=' + path.join(dir, 'profile'), '--no-pdf-header-footer', '--print-to-pdf-no-header', '--virtual-time-budget=4000', '--print-to-pdf=' + output, 'file://' + input];
    execFile(chrome, args, {timeout: options.timeoutMs || 60000, maxBuffer: 4 * 1024 * 1024}, error => {
      let bytes = null;
      try { bytes = fs.readFileSync(output); } catch {}
      fs.rmSync(dir, {recursive: true, force: true});
      if (bytes && bytes.length > 1000 && bytes.subarray(0, 5).toString() === '%PDF-') return resolve(bytes);
      reject(Object.assign(new Error('Браузер не напечатал PDF' + (error ? ': ' + String(error.message).slice(0, 200) : '')), {code: 'PDF_FAILED'}));
    });
  });
  const next = pdfQueue.then(run, run);
  pdfQueue = next.catch(() => {});
  return next;
}

// Запасной PDF без браузера: те же разделы текстом (шрифт DejaVu через renderBlocksPdf).
function pageBlocks(pageRaw, document, meta = {}) {
  const page = cleanPage(pageRaw, (document.variants || []).length);
  const blocks = [];
  const add = (value, size = 11, gap = 4) => { if (String(value || '').trim()) blocks.push({text: String(value), size, gap}); };
  add('КОММЕРЧЕСКОЕ ПРЕДЛОЖЕНИЕ · АктивПрофи', 10);
  add(page.title, 20, 8);
  add(page.sub, 12, 8);
  if (page.pains.length) { add('Что перестанет отнимать время', 15, 6); for (const p of page.pains) add('Сейчас: ' + p.now + ' → После: ' + p.after, 10, 4); }
  add('Выберите, с чего начать', 15, 6);
  (document.variants || []).forEach((form, i) => {
    const v = page.variants[i];
    const prices = variantPrices(form);
    add('Вариант ' + (i + 1) + ' · ' + form.name + (v.recommended ? ' (рекомендуем)' : '') + ' — ' + from(prices.subtotal), 12, 4);
    add(v.benefit + '. ' + v.composition, 10, 4);
    const sp = stagePrices(prices.subtotal, v.stages);
    v.stages.forEach((s, j) => {
      add('Этап ' + (j + 1) + '. ' + s.title + ' — ' + from(sp[j]) + (s.when ? ', ' + s.when : ''), 11, 3);
      add('Что экономите: ' + s.saves, 9, 2); add('Какую проблему убирает: ' + s.problem, 9, 2); add('Что делаем: ' + s.does, 9, 2); add('Что принимаете: ' + s.accepts, 9, 6);
    });
  });
  add('Условия: каждый этап оплачивается перед стартом, следующий этап — после вашей приёмки. Цены «от», оценка предварительная.', 10, 6);
  if (meta.demo) add('Демо (прототип, а не готовый продукт): ' + meta.demo, 10, 4);
  add('Записаться на созвон: Telegram t.me/ActivProfiStudio_Bot · Макс max.ru/id2543190654_5_bot', 10, 4);
  add((text(meta.author, 80) || 'Ксения Симанихина') + ', АктивПрофи · activprofistudio.ru', 10, 4);
  return blocks;
}

// Замечания к калькулятору агента (для повторного запроса): пусто — калькулятор годен как есть.
function calcIssues(raw, count = 1) {
  const warnings = [];
  cleanCalc(raw, count, warnings);
  return warnings;
}

module.exports = {calcIssues, cleanPage, cleanCalc, renderPage, htmlToPdf, chromePath, pageBlocks, suggestDemo, cleanDemo, stagePrices, variantPrices, DEMOS, PROMO, DEFAULT_CALC, _text: text};
