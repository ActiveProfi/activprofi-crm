// Интерактивная страница КП: содержание, порядок блоков, CTA и дизайн-тему выбирает агент под аудиторию клиента (JSON),
// CRM проверяет их (kp-design.cjs — тема и контраст), собирает вёрстку (kp-render.cjs — раскладки), цены и калькулятор.
// PDF печатается из этой же страницы headless-браузером (chrome-headless-shell), а если его нет — простым PDF CRM.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFile} = require('node:child_process');

const ASSETS = path.join(__dirname, 'kp-page-assets');
const kpDesign = require('./kp-design.cjs');
const kpRender = require('./kp-render.cjs');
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
    assetCache = {mark: read('logo-mark.b64')};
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
// ---------- библиотека блоков, заголовки, CTA ----------

const BLOCKS = ['problems', 'solution', 'benefits', 'variants', 'calc', 'stages', 'compare', 'proof', 'faq', 'terms', 'next'];
const REQUIRED_BLOCKS = ['problems', 'variants', 'terms', 'next'];
// Заголовки эталонных КП студии: эталоны задают уровень, а не формулировки — такие заголовки не пропускаем.
const BANNED_TITLES = ['Что перестанет отнимать время', 'Выберите, с чего начать', 'Каждый этап со своей оплатой и приёмкой', 'Сколько сэкономит автоматизация', 'Чем отличаются варианты', 'Как работаем', 'Начните с одного этапа', 'Посмотрите, как это работает', 'Скидка 10% по промокоду'];
const FALLBACK_TITLES = {problems: 'Где сейчас уходят время и деньги', solution: 'Что мы сделаем', benefits: 'Что это даст', variants: 'Варианты и цены', calc: 'Посчитайте на своих цифрах', stages: 'План работ по этапам', compare: 'Варианты рядом', proof: 'Демо', faq: 'Частые вопросы', terms: 'Условия', next: 'Что дальше'};
const CTA_TYPES = {call: 'созвон 20 минут', demo: 'показ демо', audit: 'бесплатный аудит процессов', calc: 'расчёт на цифрах клиента', consult: 'консультация', pilot: 'пилотный этап'};
const CTA_DEFAULT = {
  call: {headline: 'Обсудим за 20 минут', button: 'Записаться на созвон'},
  demo: {headline: 'Покажем, как это будет работать у вас', button: 'Записаться на показ демо'},
  audit: {headline: 'Разберём ваши процессы бесплатно', button: 'Записаться на бесплатный аудит'},
  calc: {headline: 'Посчитаем выгоду на ваших цифрах', button: 'Получить расчёт'},
  consult: {headline: 'Ответим на вопросы до решения', button: 'Получить консультацию'},
  pilot: {headline: 'Начните с небольшого пилота', button: 'Обсудить пилот'},
};
const PLACEMENTS = ['header', 'after-problems', 'after-solution', 'after-benefits', 'after-variants', 'after-stages', 'after-compare', 'after-faq'];

function normTitle(value) { return String(value || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim(); }
function bannedTitle(value) { const n = normTitle(value); return !!n && BANNED_TITLES.some(item => n.includes(normTitle(item))); }
function cleanTitle(value, type, warnings) {
  const title = text(value, 90);
  if (title && !bannedTitle(title)) return title;
  if (title) warnings.push('Заголовок «' + title + '» повторяет эталонное КП — заменён на «' + FALLBACK_TITLES[type] + '». Перегенерируйте, если нужен свой.');
  return FALLBACK_TITLES[type];
}

// Порядок блоков выбирает агент; CRM добавляет обязательные и держит «боль → решение → выгода» и логику страницы.
function cleanBlocks(raw, warnings = []) {
  let blocks = [...new Set(list(raw, 20).map(item => String(item || '').trim().toLowerCase()).filter(item => BLOCKS.includes(item)))];
  for (const need of REQUIRED_BLOCKS) if (!blocks.includes(need)) { if (raw && list(raw, 20).length) warnings.push('Блок «' + FALLBACK_TITLES[need] + '» обязательный — добавлен.'); blocks.push(need); }
  // проблемы → решение → выгоды в этом порядке, на местах, которые выбрал агент
  const story = ['problems', 'solution', 'benefits'].filter(item => blocks.includes(item));
  const slots = blocks.map((item, index) => story.includes(item) ? index : -1).filter(index => index >= 0);
  slots.forEach((slot, i) => { blocks[slot] = story[i]; });
  // варианты — после истории; этапы и сравнение — после вариантов; условия и следующий шаг — в конце
  const move = (item, after) => { if (!blocks.includes(item) || !blocks.includes(after)) return; if (blocks.indexOf(item) < blocks.indexOf(after)) { blocks.splice(blocks.indexOf(item), 1); blocks.splice(blocks.indexOf(after) + 1, 0, item); } };
  move('variants', 'problems');
  move('stages', 'variants');
  move('compare', 'variants');
  blocks = blocks.filter(item => item !== 'terms' && item !== 'next').concat(['terms', 'next']);
  return blocks;
}

function cleanCta(raw, warnings = []) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const type = CTA_TYPES[src.type] ? src.type : 'call';
  const def = CTA_DEFAULT[type];
  const placement = [...new Set(list(src.placement, 8).map(item => String(item || '').trim().toLowerCase()).filter(item => PLACEMENTS.includes(item)))];
  return {
    type,
    headline: text(src.headline, 90) || def.headline,
    text: text(src.text, 260) || 'Выберите удобное время в нашем боте — подтверждение придёт сразу. Или просто ответьте на письмо с этим предложением.',
    // Главная кнопка ведёт в Telegram, вторая — в Макс: подписи с другим мессенджером заменяем.
    button: (/(^|[^a-zа-яё])(max|макс)([^a-zа-яё]|$)/i.test(String(src.button || '')) ? '' : text(src.button, 40)) || def.button,
    secondary: (/telegram|телеграм/i.test(String(src.secondary || '')) ? '' : text(src.secondary, 40)) || 'Написать в Макс',
    placement: placement.length ? placement : ['after-variants'],
  };
}

// raw — ответ агента (или сохранённая страница), count — число вариантов в форме.
function cleanPage(rawInput, count, warnings = []) {
  let raw = rawInput && typeof rawInput === 'object' ? rawInput : {};
  // Страница v3 (до тем и блоков): переводим в новую форму.
  if (!raw.v && !raw.problems && Array.isArray(raw.pains)) {
    raw = {...raw, cover: {title: raw.title, sub: raw.sub, weeks: raw.weeks}, problems: {items: raw.pains.map(item => ({pain: item.now, solution: item.after, gain: ''}))},
      compare: {rows: raw.compare}, proof: {steps: raw.demoSteps}, terms: {monthly: raw.monthly, separate: raw.separate}, next: {steps: raw.next},
      blocks: ['problems', 'variants', 'calc', 'stages', 'compare', 'proof', 'terms', 'next'], calcUseful: true};
  }
  const unprefix = value => String(value || '').replace(/^\s*(сейчас|после(\s+автоматизации)?|было|стало|проблема|решение|результат)\s*[:—–-]\s*/i, '').replace(/^./, c => c.toUpperCase());
  const iconName = value => { const name = String(value || '').trim().toLowerCase(); return kpDesign.ICONS[name] ? name : ''; };
  const brief = raw.brief && typeof raw.brief === 'object' ? raw.brief : {};
  const designFixes = [];
  const chosen = kpDesign.cleanDesign(raw.design, designFixes);
  warnings.push(...designFixes);
  const cover = raw.cover && typeof raw.cover === 'object' ? raw.cover : {};
  const P = raw.problems && typeof raw.problems === 'object' ? raw.problems : {};
  const S = raw.solution && typeof raw.solution === 'object' ? raw.solution : {};
  const B = raw.benefits && typeof raw.benefits === 'object' ? raw.benefits : {};
  const heads = raw.heads && typeof raw.heads === 'object' ? raw.heads : {};
  const head = (type, value) => ({title: cleanTitle(value?.title, type, warnings), lead: text(value?.lead, 260)});
  const pairs = (value, max, a, b) => list(value, max).map(item => ({title: text(pick(item, 'title', a), 80), text: text(pick(item, 'text', b), 300)})).filter(item => item.title && item.text);
  const rawVariants = list(raw.variants, 4);
  const variants = Array.from({length: count}, (_, index) => {
    const item = rawVariants[index] || {};
    return {
      benefit: text(pick(item, 'benefit', 'short'), LIMIT.short),
      composition: text(pick(item, 'composition', 'summary'), 220),
      head: text(pick(item, 'head', 'headline'), 150),
      scope: text(item.scope, 400),
      duration: text(pick(item, 'duration', 'srok'), 40),
      recommended: item.recommended === true,
      stages: cleanStages(item.stages, warnings, 'вариант ' + (index + 1)),
    };
  });
  let recommended = variants.findIndex(item => item.recommended);
  if (recommended < 0) recommended = Math.min(count - 1, Math.max(0, Number(raw.recommended) - 1 || 0));
  variants.forEach((item, index) => { item.recommended = index === recommended; });
  const compareRaw = Array.isArray(raw.compare) ? {rows: raw.compare} : (raw.compare || {});
  const rows = list(compareRaw.rows, 8).map(row => ({label: text(row?.label, 60), cells: Array.from({length: count}, (_, i) => text(list(row?.cells, 4)[i], LIMIT.cell) || '—')})).filter(row => row.label && !/^(срок|цена)/i.test(row.label));
  const faqRaw = raw.faq && typeof raw.faq === 'object' ? raw.faq : {};
  const termsRaw = raw.terms && typeof raw.terms === 'object' ? raw.terms : {};
  const nextRaw = raw.next && typeof raw.next === 'object' && !Array.isArray(raw.next) ? raw.next : {steps: raw.next};
  const proofRaw = raw.proof && typeof raw.proof === 'object' ? raw.proof : {};
  const page = {
    v: 4,
    brief: {
      niche: text(brief.niche, 120), audience: text(brief.audience, 200), decisionMaker: text(brief.decisionMaker, 120), size: text(brief.size, 120),
      pains: list(brief.pains, 5).map(item => text(item, 160)).filter(Boolean), gains: list(brief.gains, 5).map(item => text(item, 160)).filter(Boolean),
      valueDriver: text(brief.valueDriver, 40), tone: text(brief.tone, 60),
    },
    design: {style: chosen.style, layout: chosen.layout, fonts: chosen.fonts, cards: chosen.cards, icons: chosen.icons, palette: chosen.palette, why: text(raw.design?.why, 300)},
    blocks: cleanBlocks(raw.blocks, warnings),
    cta: cleanCta(raw.cta, warnings),
    cover: {kicker: text(cover.kicker, 70), title: text(cover.title, LIMIT.title) || 'Автоматизация без ручной рутины', sub: text(cover.sub, LIMIT.sub), weeks: text(pick(cover, 'weeks', 'firstResult'), 20), weeksLabel: text(cover.weeksLabel, 50) || 'недели до первого результата', panelTitle: 'Что изменится'},
    problems: {...head('problems', P), labels: list(P.labels, 3).length === 3 ? P.labels.map(item => text(item, 30) || '—') : ['Как сейчас', 'Что меняем', 'Что получаете'],
      items: list(P.items, 5).map(item => ({icon: iconName(item?.icon), pain: text(unprefix(pick(item, 'pain', 'now')), 170), solution: text(unprefix(pick(item, 'solution', 'after')), 220), gain: text(unprefix(item?.gain), 140)})).filter(item => item.pain && item.solution)},
    solution: {...head('solution', S), points: list(S.points, 6).map(item => ({icon: iconName(item?.icon), title: text(item?.title, 80), text: text(item?.text, 260)})).filter(item => item.title)},
    benefits: {...head('benefits', B), items: list(B.items, 4).map(item => ({icon: iconName(item?.icon), value: text(item?.value, 40), label: text(item?.label, 140)})).filter(item => item.value && item.label)},
    heads: {variants: head('variants', heads.variants), stages: head('stages', heads.stages), calc: head('calc', heads.calc)},
    recLabel: text(raw.recLabel, 30) || 'Рекомендуем',
    variants,
    recommended,
    compare: {...head('compare', compareRaw), rows},
    proof: {...head('proof', proofRaw), steps: pairs(proofRaw.steps, 5, 'step', 'what')},
    faq: {...head('faq', faqRaw), items: list(faqRaw.items, 6).map(item => ({q: text(pick(item, 'q', 'question'), 160), a: text(pick(item, 'a', 'answer'), 420)})).filter(item => item.q && item.a)},
    terms: {...head('terms', termsRaw), monthly: text(termsRaw.monthly, 400), separate: text(termsRaw.separate, 400)},
    next: {...head('next', nextRaw), steps: pairs(nextRaw.steps, 3, 'step', 'what')},
    calc: null,
  };
  if (page.problems.items.length > 4) page.problems.items = page.problems.items.slice(0, 4);
  const drop = (type, why) => { if (page.blocks.includes(type)) { page.blocks = page.blocks.filter(item => item !== type); if (why) warnings.push(why); } };
  // Этапы с оплатой и приёмкой — стандарт студии: если агент их расписал, а блок не поставил, ставим после вариантов (и калькулятора).
  if (!page.blocks.includes('stages') && variants.some(item => item.stages.length)) {
    const after = Math.max(page.blocks.indexOf('variants'), page.blocks.indexOf('calc'));
    page.blocks.splice(after + 1, 0, 'stages');
  }
  if (!page.solution.points.length) drop('solution');
  if (!page.benefits.items.length) drop('benefits');
  if (!page.compare.rows.length || count < 2) drop('compare');
  if (!page.faq.items.length) drop('faq');
  if (raw.calcUseful === false) drop('calc');
  if (page.blocks.includes('calc')) {
    if (raw.calc && typeof raw.calc === 'object') page.calc = cleanCalc(raw.calc, count, warnings);
    else drop('calc', 'Калькулятор выгоды не собран — блок убран со страницы.');
  }
  if (!page.next.steps.length) page.next.steps = [{title: CTA_DEFAULT[page.cta.type].button, text: page.cta.text}, {title: 'Фиксируем состав и цену', text: 'Уточняем объём и закрепляем этапы в договоре.'}, {title: 'Старт первого этапа', text: 'Первый результат — в срок, указанный в варианте.'}];
  return page;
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

// page — содержание (cleanPage), document — форма КП (kp.cleanDocument), meta — {client, author, date, version, demo, today}
function renderPage(pageRaw, document, meta = {}) {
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
  const D = kpDesign.cleanDesign(page.design);
  return kpRender.render({page, V, promo, demo, meta, A: assets(), D, company: companyLabel(meta.client)});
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
// Запасной PDF без браузера: те же разделы текстом (шрифт DejaVu через renderBlocksPdf).
function pageBlocks(pageRaw, document, meta = {}) {
  const page = cleanPage(pageRaw, (document.variants || []).length);
  const blocks = [];
  const add = (value, size = 11, gap = 4) => { if (String(value || '').trim()) blocks.push({text: String(value), size, gap}); };
  add('КОММЕРЧЕСКОЕ ПРЕДЛОЖЕНИЕ · АктивПрофи', 10);
  add(page.cover.title, 20, 8);
  add(page.cover.sub, 12, 8);
  add(page.problems.title, 15, 6);
  for (const p of page.problems.items) add(p.pain + ' → ' + p.solution + (p.gain ? ' → ' + p.gain : ''), 10, 4);
  if (page.blocks.includes('solution')) { add(page.solution.title, 15, 6); for (const p of page.solution.points) add(p.title + ': ' + p.text, 10, 3); }
  if (page.blocks.includes('benefits')) { add(page.benefits.title, 15, 6); for (const b of page.benefits.items) add(b.value + ' — ' + b.label, 10, 3); }
  add(page.heads.variants.title, 15, 6);
  (document.variants || []).forEach((form, i) => {
    const v = page.variants[i];
    const prices = variantPrices(form);
    add('Вариант ' + (i + 1) + ' · ' + form.name + (v.recommended ? ' (' + page.recLabel.toLowerCase() + ')' : '') + ' — ' + kpRender.from(prices.subtotal), 12, 4);
    add(v.benefit + '. ' + v.composition, 10, 4);
    const sp = stagePrices(prices.subtotal, v.stages);
    v.stages.forEach((s, j) => {
      add('Этап ' + (j + 1) + '. ' + s.title + ' — ' + kpRender.from(sp[j]) + (s.when ? ', ' + s.when : ''), 11, 3);
      add('Что делаем: ' + s.does, 9, 2); add('Что это даёт: ' + s.saves, 9, 2); add('Как принимаем: ' + s.accepts, 9, 6);
    });
  });
  add(page.terms.title, 15, 6);
  add('Каждый этап оплачивается перед стартом, следующий — после вашей приёмки. Цены «от», оценка предварительная.', 10, 4);
  if (page.terms.monthly) add('Ежемесячные расходы: ' + page.terms.monthly, 10, 4);
  if (meta.demo) add('Демо (прототип, а не готовый продукт): ' + meta.demo, 10, 4);
  add(page.cta.headline + '. ' + page.cta.text, 11, 4);
  add('Telegram t.me/ActivProfiStudio_Bot · Макс max.ru/id2543190654_5_bot · или ответьте на письмо с этим предложением', 10, 4);
  add((text(meta.author, 80) || 'Ксения Симанихина') + ', АктивПрофи · activprofistudio.ru', 10, 4);
  return blocks;
}

// Замечания к калькулятору агента (для повторного запроса): пусто — калькулятор годен как есть.
function calcIssues(raw, count = 1) {
  const warnings = [];
  cleanCalc(raw, count, warnings);
  return warnings;
}

module.exports = {calcIssues, cleanBlocks, cleanCta, bannedTitle, BLOCKS, REQUIRED_BLOCKS, BANNED_TITLES, CTA_TYPES, PLACEMENTS, cleanPage, cleanCalc, renderPage, htmlToPdf, chromePath, pageBlocks, suggestDemo, cleanDemo, stagePrices, variantPrices, DEMOS, PROMO, DEFAULT_CALC, _text: text};