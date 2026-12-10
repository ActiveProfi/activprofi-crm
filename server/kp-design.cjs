// Дизайн-темы страницы КП: агент выбирает стиль, раскладку, палитру, шрифты, форму карточек и иконки по брифу аудитории,
// CRM проверяет выбор: только известные значения, контраст цветов по WCAG AA (при провале CRM сама корректирует цвета),
// шрифты — только из встроенного набора с кириллицей (woff2 в kp-page-assets/fonts, вставляются в HTML — страница работает офлайн).
const fs = require('node:fs');
const path = require('node:path');

const FONT_DIR = path.join(__dirname, 'kp-page-assets', 'fonts');

const STYLES = {
  minimal: {label: 'минималистичный', layout: 'editorial', fonts: 'manrope', cards: 'outline', icons: 'line', palette: {primary: '#1F3A5F', accent: '#E4572E', bg: '#FFFFFF', text: '#16181D'}},
  warm: {label: 'тёплый', layout: 'cards', fonts: 'comfortaa', cards: 'soft', icons: 'solid', palette: {primary: '#E8590C', accent: '#0B7285', bg: '#FFF8F0', text: '#2B2118'}},
  corporate: {label: 'строгий корпоративный', layout: 'split', fonts: 'pt', cards: 'sharp', icons: 'line', palette: {primary: '#1E3A8A', accent: '#D97706', bg: '#F6F8FB', text: '#0F172A'}},
  bright: {label: 'яркий', layout: 'poster', fonts: 'unbounded', cards: 'rounded', icons: 'solid', palette: {primary: '#6D28D9', accent: '#F43F5E', bg: '#FFFFFF', text: '#17112B'}},
  tech: {label: 'технологичный', layout: 'split', fonts: 'plex', cards: 'outline', icons: 'line', palette: {primary: '#0E7C86', accent: '#22D3EE', bg: '#0B1220', text: '#E6EDF6'}},
  premium: {label: 'премиальный', layout: 'editorial', fonts: 'playfair', cards: 'sharp', icons: 'numbers', palette: {primary: '#1C1917', accent: '#A47A3F', bg: '#FAF7F2', text: '#1C1917'}},
};
const LAYOUTS = {
  split: 'деловая: обложка в две колонки с панелью выгод, проблемы строками «проблема → решение → результат», варианты карточками, калькулятор рядом с результатом, этапы раскрывающимся списком',
  poster: 'плакатная: цветная обложка на всю ширину с крупным заголовком по центру, проблемы плитками с иконками, варианты колонками как тарифы, этапы горизонтальной шкалой',
  editorial: 'журнальная: много воздуха, нумерованные разделы 01/02, проблемы нумерованной таблицей, варианты строками с ценой справа, этапы вертикальной линией времени',
  cards: 'карточная: мягкие крупные карточки и цветные плитки, обложка карточкой со «стикером» цены, этапы карточками-шагами, калькулятор с крупным итогом',
};
const FONTS = {
  golos: {label: 'Golos Text — нейтральный современный', head: 'golos-text', body: 'golos-text', headName: 'Golos Text', bodyName: 'Golos Text'},
  manrope: {label: 'Manrope — чистый технологичный', head: 'manrope', body: 'manrope', headName: 'Manrope', bodyName: 'Manrope'},
  plex: {label: 'IBM Plex Sans — инженерный, B2B', head: 'ibm-plex-sans', body: 'ibm-plex-sans', headName: 'IBM Plex Sans', bodyName: 'IBM Plex Sans'},
  pt: {label: 'PT Serif + PT Sans — строгий официальный', head: 'pt-serif', body: 'pt-sans', headName: 'PT Serif', bodyName: 'PT Sans'},
  playfair: {label: 'Playfair Display + Manrope — премиальный', head: 'playfair-display', body: 'manrope', headName: 'Playfair Display', bodyName: 'Manrope'},
  lora: {label: 'Lora + Golos Text — тёплый журнальный', head: 'lora', body: 'golos-text', headName: 'Lora', bodyName: 'Golos Text'},
  comfortaa: {label: 'Comfortaa + Nunito — мягкий, семейный, детский', head: 'comfortaa', body: 'nunito', headName: 'Comfortaa', bodyName: 'Nunito'},
  unbounded: {label: 'Unbounded + Rubik — смелый яркий', head: 'unbounded', body: 'rubik', headName: 'Unbounded', bodyName: 'Rubik'},
  montserrat: {label: 'Montserrat + Nunito — энергичный', head: 'montserrat', body: 'nunito', headName: 'Montserrat', bodyName: 'Nunito'},
};
const CARDS = {rounded: 'скруглённые', soft: 'мягкие с тенью', sharp: 'строгие прямые', outline: 'контурные без тени'};
const ICON_STYLES = {line: 'контурные иконки', solid: 'иконки в цветном круге', numbers: 'номера вместо иконок'};

// Иконки (24×24, контур) — агент выбирает по имени.
const ICONS = {
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  money: '<rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  growth: '<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  check: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
  chat: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
  fast: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
  settings: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
  truck: '<rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>',
  box: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>',
  book: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/>',
  search: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  alert: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  data: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  bot: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
};
function icon(name, fallbackIndex = 0) {
  const keys = Object.keys(ICONS);
  const key = ICONS[name] ? name : keys[fallbackIndex % keys.length];
  return `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[key]}</svg>`;
}

// ---------- цвета и контраст (WCAG 2.1) ----------
function parseHex(value) {
  const m = String(value || '').trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map(c => c + c).join('') : m[1];
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
}
const hex = rgb => '#' + rgb.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('').toUpperCase();
function lum(rgb) {
  const c = rgb.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  const la = lum(typeof a === 'string' ? parseHex(a) : a), lb = lum(typeof b === 'string' ? parseHex(b) : b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function mix(a, b, t) { const x = parseHex(a), y = parseHex(b); return hex(x.map((v, i) => v + (y[i] - v) * t)); }
// Сдвигает цвет к чёрному или белому (в сторону от фона), пока контраст не станет >= min.
function ensure(fg, bg, min) {
  if (contrast(fg, bg) >= min) return fg;
  const target = lum(parseHex(bg)) > 0.4 ? '#000000' : '#FFFFFF';
  for (let t = 0.05; t <= 1.0001; t += 0.05) { const c = mix(fg, target, t); if (contrast(c, bg) >= min) return c; }
  return target;
}
function onColor(bg) { return contrast('#FFFFFF', bg) >= contrast('#111111', bg) ? '#FFFFFF' : '#111111'; }
// Цвет заливки кнопки, на котором надпись читается (>= 4.5): затемняет или осветляет заливку.
function buttonColor(fill) {
  let color = fill;
  for (let i = 0; i < 20 && Math.max(contrast('#FFFFFF', color), contrast('#111111', color)) < 4.5; i++) {
    color = mix(color, contrast('#FFFFFF', color) >= contrast('#111111', color) ? '#000000' : '#FFFFFF', 0.08);
  }
  return {fill: color, on: onColor(color)};
}

// raw — выбор агента; style — пожелания менеджера не нужны здесь (они ушли в промпт); fixes — список исправлений для записки.
function cleanDesign(raw, fixes = []) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const style = STYLES[src.style] ? src.style : 'corporate';
  if (!STYLES[src.style]) fixes.push('Дизайн: стиль «' + (src.style || 'не указан') + '» неизвестен — взят «' + STYLES[style].label + '».');
  const base = STYLES[style];
  const layout = LAYOUTS[src.layout] ? src.layout : base.layout;
  if (src.layout && !LAYOUTS[src.layout]) fixes.push('Дизайн: раскладка «' + src.layout + '» неизвестна — взята «' + layout + '».');
  const fonts = FONTS[src.fonts] ? src.fonts : base.fonts;
  if (src.fonts && !FONTS[src.fonts]) fixes.push('Дизайн: шрифты «' + src.fonts + '» не из набора — взяты ' + FONTS[fonts].headName + '.');
  const cards = CARDS[src.cards] ? src.cards : base.cards;
  const icons = ICON_STYLES[src.icons] ? src.icons : base.icons;
  const pal = src.palette && typeof src.palette === 'object' ? src.palette : src;
  const pick = key => { const v = parseHex(pal[key]); if (!v && pal[key]) fixes.push('Дизайн: цвет ' + key + ' «' + pal[key] + '» не распознан — взят цвет стиля.'); return v ? hex(v) : base.palette[key]; };
  let bg = pick('bg'), text = pick('text'), primary = pick('primary'), accent = pick('accent');
  // Фон — светлый или тёмный, не средний: на среднем фоне не будет контраста ни у чего.
  // Технологичный стиль — тёмный фон: светлый фон модели заменяем тёмным, текст — светлым.
  if (style === 'tech' && lum(parseHex(bg)) > 0.08) { fixes.push('Дизайн: технологичный стиль на тёмном фоне — фон ' + bg + ' заменён на ' + STYLES.tech.palette.bg + '.'); bg = STYLES.tech.palette.bg; if (lum(parseHex(text)) < 0.5) text = STYLES.tech.palette.text; }
  // Серый основной цвет не задаёт характер странице — берём основной цвет стиля.
  { const h = parseHex(primary); const max = Math.max(...h), min = Math.min(...h); if (!max || (max - min) / max < 0.2) { fixes.push('Дизайн: основной цвет ' + primary + ' серый — заменён на ' + STYLES[style].palette.primary + '.'); primary = STYLES[style].palette.primary; } }
  const L = lum(parseHex(bg));
  if (L > 0.08 && L < 0.6) { const was = bg; bg = mix(bg, L >= 0.3 ? '#FFFFFF' : '#000000', 0.85); fixes.push('Дизайн: фон ' + was + ' слишком средний по яркости — осветлён/затемнён до ' + bg + '.'); }
  const dark = lum(parseHex(bg)) < 0.2;
  const t2 = ensure(text, bg, 7);
  if (t2 !== text) fixes.push('Дизайн: цвет текста ' + text + ' на фоне ' + bg + ' — контраст ' + contrast(text, bg).toFixed(1) + ' ниже нормы, исправлен на ' + t2 + ' (WCAG AA).');
  text = t2;
  // Кнопки и плашки должны быть видны на фоне страницы (≥ 3:1 к фону): иначе белая кнопка на белом или кислотный цвет.
  for (const [name, value] of [['основной', primary], ['акцентный', accent]]) {
    const fixed = ensure(value, bg, 3);
    if (fixed !== value) { fixes.push('Дизайн: ' + name + ' цвет ' + value + ' почти не виден на фоне ' + bg + ' — скорректирован до ' + fixed + '.'); if (name === 'основной') primary = fixed; else accent = fixed; }
  }
  { const h = parseHex(accent); const max = Math.max(...h), min = Math.min(...h); if (!max || (max - min) / max < 0.2) { fixes.push('Дизайн: акцентный цвет ' + accent + ' без цвета — взят акцент стиля ' + base.palette.accent + '.'); accent = ensure(base.palette.accent, bg, 3); } }
  const pBtn = buttonColor(primary);
  if (pBtn.fill !== primary) fixes.push('Дизайн: основной цвет ' + primary + ' — надпись на кнопке читалась плохо, цвет скорректирован до ' + pBtn.fill + '.');
  const aBtn = buttonColor(accent);
  if (aBtn.fill !== accent) fixes.push('Дизайн: акцентный цвет ' + accent + ' — надпись на кнопке читалась плохо, цвет скорректирован до ' + aBtn.fill + '.');
  const surface = mix(bg, pBtn.fill, dark ? 0.12 : 0.07);
  const surface2 = mix(bg, aBtn.fill, dark ? 0.14 : 0.1);
  text = ensure(ensure(text, surface, 4.5), surface2, 4.5);
  const vars = {
    bg, text, primary: pBtn.fill, onPrimary: pBtn.on, accent: aBtn.fill, onAccent: aBtn.on,
    primaryText: ensure(pBtn.fill, surface, 4.5), accentText: ensure(aBtn.fill, surface2, 4.5),
    surface, surface2, border: mix(bg, text, dark ? 0.22 : 0.14),
    muted: ensure(mix(text, bg, 0.32), surface, 4.5),
    hero: layout === 'poster' ? pBtn.fill : (layout === 'cards' ? surface : bg),
  };
  vars.onHero = layout === 'poster' ? pBtn.on : text;
  vars.heroAccent = layout === 'poster' ? ensure(aBtn.fill, pBtn.fill, 3) : vars.accentText;
  vars.primaryText = ensure(vars.primaryText, bg, 4.5);
  vars.accentText = ensure(vars.accentText, bg, 4.5);
  return {style, layout, fonts, cards, icons, dark, palette: {primary: vars.primary, accent: vars.accent, bg, text}, vars};
}

// Отчёт о контрасте всех пар «текст/фон», которые использует шаблон (для тестов и проверки).
function contrastReport(design) {
  const v = design.vars;
  return [
    ['text/bg', v.text, v.bg], ['text/surface', v.text, v.surface], ['text/surface2', v.text, v.surface2], ['muted/bg', v.muted, v.bg], ['muted/surface', v.muted, v.surface],
    ['onPrimary/primary', v.onPrimary, v.primary], ['onAccent/accent', v.onAccent, v.accent], ['primaryText/bg', v.primaryText, v.bg], ['accentText/bg', v.accentText, v.bg],
    ['onHero/hero', v.onHero, v.hero],
  ].map(([name, a, b]) => ({name, ratio: Math.round(contrast(a, b) * 100) / 100}));
}

let fontCache = {};
function fontFace(family, file) {
  const out = [];
  for (const weight of [400, 700]) {
    for (const subset of ['latin', 'cyrillic']) {
      const name = `${file}-${subset}-${weight}.woff2`;
      const key = name;
      if (!fontCache[key]) fontCache[key] = fs.readFileSync(path.join(FONT_DIR, name)).toString('base64');
      const range = subset === 'cyrillic' ? 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116' : 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD,U+20BD';
      out.push(`@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${fontCache[key]}) format('woff2');unicode-range:${range}}`);
    }
  }
  return out.join('\n');
}
function fontCss(id) {
  const f = FONTS[id] || FONTS.golos;
  const faces = [fontFace(f.headName, f.head)];
  if (f.body !== f.head) faces.push(fontFace(f.bodyName, f.body));
  return {css: faces.join('\n'), head: `'${f.headName}'`, body: `'${f.bodyName}'`};
}

module.exports = {STYLES, LAYOUTS, FONTS, CARDS, ICON_STYLES, ICONS, icon, cleanDesign, contrast, contrastReport, ensure, mix, parseHex, fontCss};
