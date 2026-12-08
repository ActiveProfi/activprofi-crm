// Вёрстка страницы КП v4: несколько реально разных раскладок (split, poster, editorial, cards) и тема из kp-design.cjs.
// Содержание (тексты, порядок блоков, CTA, дизайн) выбирает агент, CRM проверяет и собирает HTML; цены, промокод,
// контакты, подпись и калькулятор на JS ставит CRM. Страница самодостаточна: шрифты и логотип встроены, внешних запросов нет.
const design = require('./kp-design.cjs');

const BK_TG = 'https://t.me/ActivProfiStudio_Bot';
const BK_MAX = 'https://max.ru/id2543190654_5_bot';
const SITE = 'https://activprofistudio.ru/';
const PROMO = {code: 'AKTIV10', pct: 10, until: '31.12.2026', last: '2026-12-31'};
const NAV = {problems: 'Проблемы', solution: 'Решение', benefits: 'Выгоды', variants: 'Цены', calc: 'Расчёт', stages: 'Этапы', compare: 'Сравнение', proof: 'Демо', faq: 'Вопросы', terms: 'Условия'};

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
function calcHtml(calc, names, prices, promo, ctaHtml = '') {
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
  const html = `<div class="bc" id="bcalc"><div class="bc-in"><p class="bc-cap">${esc(calc.caption)}</p><h3>Вариант для расчёта</h3><div class="bc-vs" id="bc_vs">${vs}</div>${pr}<p class="bc-ponly" id="bc_vtxt" style="font-size:14px;margin:0 0 8px"></p>${fields}</div>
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
${ctaHtml}`;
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

// ---------- CSS ----------

function baseCss(D, F) {
  const v = D.vars;
  // Панель результата калькулятора: своя для каждой раскладки (инверсная, цветная, светлая с рамкой, акцентная).
  const panel = {split: [v.text, v.bg], poster: [v.primary, v.onPrimary], editorial: [v.surface, v.text], cards: [v.accent, v.onAccent]}[D.layout] || [v.text, v.bg];
  const good = design.ensure(design.contrast('#2EA043', panel[0]) >= 3 ? '#2EA043' : '#7CE38B', panel[0], 4.5), bad = design.ensure(design.contrast('#E5534B', panel[0]) >= 3 ? '#E5534B' : '#FFB4AB', panel[0], 4.5);
  const cards = {
    rounded: '--rad:14px;--brad:12px;--sh:0 1px 3px rgba(0,0,0,.08);--cbd:1px solid transparent',
    soft: '--rad:26px;--brad:999px;--sh:0 12px 32px rgba(0,0,0,.10);--cbd:1px solid transparent',
    sharp: '--rad:2px;--brad:2px;--sh:none;--cbd:1px solid var(--bd)',
    outline: '--rad:10px;--brad:8px;--sh:none;--cbd:2px solid var(--bd)',
  }[D.cards];
  return `${F.css}
:root{--bg:${v.bg};--tx:${v.text};--pr:${v.primary};--onpr:${v.onPrimary};--ac:${v.accent};--onac:${v.onAccent};--prt:${v.primaryText};--act:${v.accentText};--sf:${v.surface};--sf2:${v.surface2};--bd:${v.border};--mu:${v.muted};--hero:${v.hero};--onhero:${v.onHero};--heroac:${v.heroAccent};--panel:${panel[0]};--onpanel:${panel[1]};--good:${good};--bad:${bad};--fh:${F.head},system-ui,sans-serif;--fb:${F.body},system-ui,sans-serif;${cards}}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--tx);font:400 17px/1.6 var(--fb);-webkit-font-smoothing:antialiased}
h1,h2,h3{font-family:var(--fh);line-height:1.18;margin:0 0 .5em;font-weight:700;letter-spacing:-.01em}
h1{font-size:clamp(32px,5vw,54px)}h2{font-size:clamp(26px,3.3vw,38px)}h3{font-size:20px}
p{margin:0 0 12px}a{color:var(--prt)}
.wrap{max-width:1120px;margin:0 auto;padding:0 24px}
.sec{padding:76px 0}.sec.alt{background:var(--sf)}.sec.alt .card{background:var(--bg)}
.lead{font-size:19px;color:var(--mu);max-width:780px;margin:-4px 0 34px}
.kicker{font:700 13px/1.3 var(--fb);letter-spacing:.12em;text-transform:uppercase;color:var(--act);margin:0 0 14px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:14px 24px;border-radius:var(--brad);font:700 16px/1.2 var(--fb);text-decoration:none;border:2px solid transparent;cursor:pointer;text-align:center}
.btn-ac{background:var(--ac);color:var(--onac)}.btn-pr{background:var(--pr);color:var(--onpr)}.btn-gh{border-color:currentColor;color:inherit;background:transparent}
.btns{display:flex;flex-wrap:wrap;gap:12px;align-items:center}
.card{background:var(--sf);border-radius:var(--rad);padding:26px;box-shadow:var(--sh);border:var(--cbd)}
.ic{width:24px;height:24px;flex:none}
.icw{display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--prt);margin-bottom:12px}
.ic-solid .icw{width:50px;height:50px;border-radius:50%;background:var(--pr);color:var(--onpr)}
.ic-numbers .icw{font:700 28px/1 var(--fh);color:var(--act)}.ic-numbers .icw .ic{display:none}
.muted{color:var(--mu)}.ponly{display:none}
header.top{position:sticky;top:0;z-index:30;background:var(--bg);border-bottom:1px solid var(--bd)}
.top .wrap{display:flex;align-items:center;gap:22px;min-height:64px}
.brand{display:flex;gap:10px;align-items:center;font:700 17px/1 var(--fh);color:var(--tx);text-decoration:none;white-space:nowrap}
.lm{display:inline-flex;background:#fff;border-radius:8px;padding:3px}.lm img{height:28px;width:28px;display:block}
.top nav{display:flex;flex-wrap:nowrap;overflow:hidden;gap:14px;min-width:0}.top nav a{color:var(--mu);text-decoration:none;font-size:14px;white-space:nowrap}
.top .btn{margin-left:auto;padding:10px 16px;font-size:14px}
.promo{background:var(--sf2);border-bottom:1px solid var(--bd)}.promo .wrap{display:flex;gap:14px;align-items:center;flex-wrap:wrap;padding-top:10px;padding-bottom:10px;font-size:15px}
.code{display:inline-block;font:700 15px/1 var(--fb);letter-spacing:.08em;padding:6px 10px;border:2px dashed var(--act);color:var(--act);border-radius:6px}
.facts{display:flex;flex-wrap:wrap;gap:28px 44px;margin:28px 0 30px}.fact b{display:block;font:700 34px/1.1 var(--fh)}.fact span{font-size:14px;opacity:.85}
.sig{margin-top:26px;font-size:14px;opacity:.9}.sig b{display:block;font-size:16px}
.caveat{font-size:14px;opacity:.85;margin-top:12px;max-width:640px}
.ctaband{margin:36px 0 0;padding:28px;border-radius:var(--rad);background:var(--sf2);display:flex;gap:20px 32px;align-items:center;justify-content:space-between;flex-wrap:wrap;border:var(--cbd)}
.ctaband h3{margin:0 0 6px}.ctaband p{margin:0;color:var(--tx)}
.gain{color:var(--act);font-weight:700}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:14px 16px;border-bottom:1px solid var(--bd);vertical-align:top}thead th{font:700 15px/1.3 var(--fb);background:var(--sf)}
.tw{overflow-x:auto}
.tabs{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 24px}.tab{font:700 15px/1.3 var(--fb);padding:12px 18px;border-radius:var(--brad);border:2px solid var(--bd);background:var(--bg);color:var(--tx);cursor:pointer;text-align:left}.tab small{display:block;font-weight:400;color:var(--mu)}.tab.on{background:var(--pr);color:var(--onpr);border-color:var(--pr)}.tab.on small{color:var(--onpr);opacity:.9}
.vpanel{display:none}.vpanel.on{display:block}
.vhead{padding:26px;border-radius:var(--rad);background:var(--pr);color:var(--onpr);display:flex;flex-wrap:wrap;gap:16px 30px;justify-content:space-between;align-items:center;margin-bottom:18px}
.vhead h3{margin:0;max-width:640px}.vhead .pz{font:700 30px/1.1 var(--fh)}.vhead small{display:block;font-size:14px;opacity:.9}
.lbl{font:700 12px/1.3 var(--fb);letter-spacing:.08em;text-transform:uppercase;color:var(--mu);margin:0 0 4px}
.price{font:700 30px/1.15 var(--fh);margin:14px 0 4px}.price small,.tlv-h b small,.stp small{display:block;font:400 14px/1.4 var(--fb);color:var(--act)}.pp{color:var(--act);font-weight:700;font-size:15px}
.st4{display:grid;grid-template-columns:1fr 1fr;gap:14px 26px;margin-top:14px}.st4 p{margin:0}
.stpay{margin-top:14px;padding-top:12px;border-top:1px solid var(--bd);font-size:14px;color:var(--mu);display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
.faq details{border-bottom:1px solid var(--bd);padding:16px 0}.faq summary{font:700 18px/1.4 var(--fh);cursor:pointer}.faq details p{margin:10px 0 0}
.terms{display:grid;grid-template-columns:repeat(2,1fr);gap:18px}
.next{background:var(--pr);color:var(--onpr)}.next .kicker,.next .lead{color:var(--onpr);opacity:.92}.next a{color:var(--onpr)}
.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;margin:10px 0 30px}.step{border:1px solid rgba(255,255,255,.35);border-radius:var(--rad);padding:22px}.step b.n{display:block;font:700 30px/1 var(--fh);margin-bottom:10px}
.next .btn-gh{color:var(--onpr)}
footer{padding:22px 0;font-size:14px;color:var(--mu);text-align:center}
/* калькулятор */
.bc{display:grid;grid-template-columns:1fr 1fr;gap:26px;align-items:start}
.bc-in{background:var(--bg);border:var(--cbd);border-radius:var(--rad);padding:24px;box-shadow:var(--sh)}.sec.alt .bc-in{background:var(--bg)}
.bc-cap{background:var(--sf2);padding:12px 14px;border-radius:calc(var(--rad)/2);font-weight:700;font-size:15px}
.bc h3{font-size:16px;margin:18px 0 10px;color:var(--prt)}
.bc-vs{display:flex;flex-wrap:wrap;gap:8px}.bc-vs button{font:700 14px/1.3 var(--fb);padding:9px 12px;border-radius:var(--brad);border:2px solid var(--bd);background:var(--bg);color:var(--tx);cursor:pointer;text-align:left}.bc-vs button small{display:block;font-weight:400;font-size:12px}.bc-vs button.on{background:var(--pr);color:var(--onpr);border-color:var(--pr)}
.bc-pr{display:flex;gap:10px;align-items:flex-start;margin:12px 0;font-size:14px}
.bc-f{margin:0 0 12px}.bc-l{display:flex;justify-content:space-between;gap:12px;align-items:center;font-size:15px}.bc-l input{width:96px;font:700 15px var(--fb);padding:6px 8px;border:1px solid var(--bd);border-radius:6px;text-align:right;background:var(--bg);color:var(--tx)}
.bc-f input[type=range]{width:100%;accent-color:var(--pr)}
.bc-out{background:var(--panel);color:var(--onpanel);border-radius:var(--rad);padding:24px}
.bc-now{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px}.bc-now div{background:rgba(127,127,127,.16);border-radius:10px;padding:12px}.bc-now span,.bc-big span{display:block;font-size:13px;opacity:.85}.bc-now b{font:700 22px var(--fh)}
.bc-row{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-top:1px solid rgba(127,127,127,.3);font-size:14px}.bc-row b{white-space:nowrap}
.bc-row.tot b{font:700 26px var(--fh);color:var(--good)}
.bc-big{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:12px 0}.bc-big div{background:var(--onpanel);color:var(--panel);border-radius:10px;padding:12px}.bc-big b{font:700 22px var(--fh);color:var(--prt)}
.bc-out .neg{color:var(--bad)!important}.bc-big .neg{color:${design.ensure('#C62828', v.bg, 4.5)}!important}
.bc-msg{font-size:14px}.bc-ch{background:rgba(127,127,127,.14);border-radius:10px;padding:12px}.bc-ch .t{font-size:13px;opacity:.85;margin-bottom:8px}
.bc-bars{position:relative;height:120px;display:flex;gap:6px}.bc-bars i{position:absolute;left:0;right:0;border-top:1px dashed rgba(127,127,127,.6)}.bc-bar{flex:1;position:relative}.bc-bar s{position:absolute;left:0;right:0;border-radius:3px}.bc-bar s.p{background:var(--good)}.bc-bar s.n{background:var(--bad)}
.bc-mx{display:flex;gap:6px;font-size:11px;opacity:.8;margin-top:4px}.bc-mx span{flex:1;text-align:center}
.bc-tw{grid-column:1/-1;overflow-x:auto}.bc-tab td,.bc-tab th{font-size:14px;padding:10px}.bc-tab tr.on td{font-weight:700}.bc-tab .neg{color:${design.ensure('#C62828', v.bg, 4.5)}}
.bc-asm{grid-column:1/-1;font-size:14px;color:var(--mu);margin:0;padding-left:20px}
.bc-ponly{display:block}
@media (max-width:820px){.bc,.terms,.steps,.st4{grid-template-columns:1fr}.top nav{display:none}.sec{padding:52px 0}}
@page{size:A4;margin:11mm}
@media print{body{font-size:12.5px;-webkit-print-color-adjust:exact;print-color-adjust:exact}header.top,.noprint,.tabs,.bc-vs,.bc-pr,input[type=range]{display:none!important}.vpanel{display:block!important;margin-bottom:22px}.sec{padding:26px 0}.card,.stg,.prow,.tile,.vcol,.vrow,.step,.tlv-i,.stc,.bc-out,.bc-in{break-inside:avoid}.ponly{display:block!important}h1{font-size:34px}h2{font-size:25px}.cover{min-height:0!important}.bc{grid-template-columns:1fr 1fr}.facts{margin:16px 0}}
`;
}

const STYLE_CSS = {
  minimal: `.kicker{letter-spacing:.06em}.sec{padding:84px 0}`,
  warm: `h1,h2{letter-spacing:0}.sec.alt{background:var(--sf2)}.kicker{text-transform:none;letter-spacing:0;font-size:15px;display:inline-block;background:var(--sf2);padding:6px 12px;border-radius:999px}`,
  corporate: `header.top{border-top:4px solid var(--pr)}h2{border-left:5px solid var(--pr);padding-left:16px}.kicker{color:var(--mu)}`,
  bright: `h1{font-size:clamp(34px,5.4vw,58px)}.kicker{display:inline-block;background:var(--ac);color:var(--onac);padding:6px 12px;border-radius:999px;letter-spacing:.06em}.sec:not(.alt) h2::after{content:"";display:block;width:64px;height:6px;border-radius:3px;background:var(--ac);margin-top:14px}`,
  tech: `.kicker{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.04em;text-transform:none}.kicker::before{content:"// "}.cover{background-image:linear-gradient(var(--bd) 1px,transparent 1px),linear-gradient(90deg,var(--bd) 1px,transparent 1px);background-size:36px 36px}`,
  premium: `h1,h2{font-weight:400;letter-spacing:0}h1{font-size:clamp(36px,5.2vw,60px)}.kicker{font-weight:400;letter-spacing:.24em;font-size:12px}.sec{border-top:1px solid var(--bd)}.card{box-shadow:none}`,
};

const LAYOUT_CSS = {
  split: `.cover{padding:64px 0 70px;background:var(--hero);color:var(--onhero)}.cv-grid{display:grid;grid-template-columns:1.25fr .9fr;gap:40px;align-items:center}
.cv-panel{background:var(--pr);color:var(--onpr);border-radius:var(--rad);padding:30px;box-shadow:var(--sh)}.cv-panel h3{font-size:18px;opacity:.95}.cv-panel ul{list-style:none;margin:0 0 18px;padding:0}.cv-panel li{display:flex;gap:12px;padding:10px 0;border-bottom:1px solid rgba(255,255,255,.25)}.cv-panel li:last-child{border:0}.cv-panel .ic{color:var(--onpr)}.cv-panel .pz{font:700 30px var(--fh)}
.prh,.prow{display:grid;grid-template-columns:1fr 1fr .8fr;gap:16px}.prh{font:700 12px/1 var(--fb);letter-spacing:.1em;text-transform:uppercase;color:var(--mu);margin-bottom:10px}.prow{margin-bottom:14px}.prow>div{padding:18px;border-radius:var(--rad);border:var(--cbd)}.prow .pn{background:var(--sf2)}.prow .ps{background:var(--sf)}.prow .pg{display:flex;gap:10px;align-items:flex-start}.prow .pg .ic{color:var(--act)}
.pts{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}.bens{display:grid;grid-template-columns:repeat(4,1fr);gap:16px}.ben b{display:block;font:700 30px/1.1 var(--fh);color:var(--prt);margin-bottom:6px}
.vgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:18px}.vcard{position:relative;display:flex;flex-direction:column}.vcard.rec{outline:3px solid var(--ac)}.vcard .btn{margin-top:auto}.badge{position:absolute;top:-13px;left:22px;background:var(--ac);color:var(--onac);font:700 12px/1 var(--fb);padding:7px 10px;border-radius:999px}
details.stg{background:var(--bg);border:var(--cbd);border-radius:var(--rad);margin-bottom:12px;padding:0 22px;box-shadow:var(--sh)}details.stg summary{display:flex;gap:16px;align-items:center;padding:18px 0;cursor:pointer;list-style:none}details.stg summary::-webkit-details-marker{display:none}.sn{flex:none;width:38px;height:38px;border-radius:50%;background:var(--pr);color:var(--onpr);display:flex;align-items:center;justify-content:center;font-weight:700}.stt{flex:1;font:700 18px/1.3 var(--fh)}.stp{text-align:right;white-space:nowrap}.stp small{display:block;color:var(--mu)}details.stg>div{padding:0 0 20px}
@media (max-width:820px){.cv-grid,.prow,.prh,.pts,.bens{grid-template-columns:1fr}}`,
  poster: `header.top{background:var(--pr);border:0}header.top .brand,header.top nav a{color:var(--onpr)}header.top .btn{background:var(--ac);color:var(--onac)}
.cover{background:var(--hero);color:var(--onhero);text-align:center;padding:90px 0 96px;position:relative;overflow:hidden}.cover::before,.cover::after{content:"";position:absolute;border-radius:50%;background:var(--ac);opacity:.22}.cover::before{width:420px;height:420px;right:-140px;top:-160px}.cover::after{width:260px;height:260px;left:-90px;bottom:-120px}
.cover .wrap{position:relative;max-width:920px}.cover h1{font-size:clamp(36px,6vw,64px)}.cover .facts,.cover .btns{justify-content:center}.cover .fact{padding:0 22px;border-left:2px solid rgba(255,255,255,.35)}.cover .fact:first-child{border:0}.cover .btn-gh{color:var(--onhero)}.cover .pcode{display:inline-flex;gap:10px;align-items:center;background:rgba(255,255,255,.14);padding:8px 14px;border-radius:999px;margin-bottom:22px;font-size:15px}.cover .code{border-color:var(--heroac);color:var(--onhero)}
.tiles{display:grid;grid-template-columns:repeat(2,1fr);gap:20px}.tile{background:var(--sf);border-radius:var(--rad);overflow:hidden;border:var(--cbd);box-shadow:var(--sh);display:flex;flex-direction:column}.tile .tb{padding:26px 26px 18px;flex:1}.tile h3{font-size:21px}.tile .tg{background:var(--ac);color:var(--onac);padding:14px 26px;font-weight:700}
.pts{display:grid;grid-template-columns:repeat(3,1fr);gap:26px;text-align:center}.pts .icw{margin:0 auto 12px}.bens{display:grid;grid-template-columns:repeat(4,1fr);gap:0;background:var(--pr);color:var(--onpr);border-radius:var(--rad);overflow:hidden}.ben{padding:30px 22px;border-left:1px solid rgba(255,255,255,.25)}.ben:first-child{border:0}.ben b{display:block;font:700 32px/1.1 var(--fh);margin-bottom:8px}
.vcols{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:0;align-items:stretch;border:var(--cbd);border-radius:var(--rad);overflow:visible}.vcol{background:var(--bg);padding:30px 26px;display:flex;flex-direction:column;border-right:1px solid var(--bd)}.vcol:last-child{border-right:0}.vcol.rec{background:var(--pr);color:var(--onpr);transform:scale(1.03);border-radius:var(--rad);box-shadow:0 18px 40px rgba(0,0,0,.18);z-index:1}.vcol.rec .pp,.vcol.rec .muted,.vcol.rec .lbl{color:var(--onpr)}.vcol .btn{margin-top:auto}.vcol.rec .btn-ac{background:var(--ac);color:var(--onac)}.vtag{font:700 12px/1 var(--fb);letter-spacing:.1em;text-transform:uppercase;margin-bottom:14px;color:var(--act)}.vcol.rec .vtag{color:var(--onpr)}
.tlh{display:grid;gap:16px}.tlh-line{display:grid;gap:16px;position:relative;margin-bottom:6px}.tlh-line::before{content:"";position:absolute;left:0;right:0;top:22px;height:4px;background:var(--bd)}.tlh-dot{position:relative;width:46px;height:46px;border-radius:50%;background:var(--ac);color:var(--onac);display:flex;align-items:center;justify-content:center;font:700 18px var(--fh)}.tlh-card{background:var(--sf);border-radius:var(--rad);padding:22px;border:var(--cbd)}.tlh-card .st4{grid-template-columns:1fr}
.sec.alt .tlh-card{background:var(--bg)}
.bc{grid-template-columns:1fr}.bc-in{display:grid;grid-template-columns:1fr 1fr;gap:0 30px}.bc-in>.bc-cap,.bc-in>h3,.bc-in>.bc-vs,.bc-in>.bc-pr,.bc-in>p{grid-column:1/-1}.bc-out{display:grid;grid-template-columns:1fr 1fr;gap:6px 30px}.bc-out>*{grid-column:auto}.bc-out .bc-now,.bc-out .bc-big,.bc-out .bc-ch,.bc-out .bc-msg{grid-column:1/-1}.bc-big{grid-template-columns:1fr 1fr}.bc-row.tot b{color:var(--onpanel)}
@media (max-width:820px){.tiles,.pts,.bens,.tlh-line,.tlh-cards,.bc-in,.bc-out{grid-template-columns:1fr!important}.vcol.rec{transform:none}}`,
  editorial: `header.top{position:static;border-bottom:1px solid var(--tx)}
.cover{padding:84px 0 60px;background:var(--hero);color:var(--onhero)}.ed-meta{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:14px;color:var(--mu);border-bottom:1px solid var(--bd);padding-bottom:14px;margin-bottom:46px}.cover h1{font-size:clamp(38px,6vw,68px);max-width:16ch}.cover .sub{font-size:21px;max-width:720px;color:var(--mu)}.cover .facts{border-top:1px solid var(--tx);border-bottom:1px solid var(--bd);padding:22px 0;display:grid;grid-template-columns:repeat(3,1fr);gap:20px}
.secno{font:400 15px/1 var(--fb);color:var(--act);letter-spacing:.1em;margin-bottom:14px}.sec h2{max-width:22ch}
.olist{counter-reset:p;border-top:1px solid var(--tx)}.orow{display:grid;grid-template-columns:70px 1fr 1fr 1fr;gap:22px;padding:24px 0;border-bottom:1px solid var(--bd)}.orow .on{font:400 34px/1 var(--fh);color:var(--act)}.orow .lbl{margin-bottom:6px}
.pts{display:grid;grid-template-columns:1fr 1fr;gap:0 44px}.pts .pt{display:flex;gap:18px;padding:20px 0;border-bottom:1px solid var(--bd)}.pts .icw{margin:0}
.bens{display:grid;grid-template-columns:repeat(4,1fr);border-top:1px solid var(--tx)}.ben{padding:22px 18px 22px 0}.ben b{display:block;font:400 36px/1.1 var(--fh);color:var(--prt);margin-bottom:6px}
.vrows{border-top:1px solid var(--tx)}.vrow{display:grid;grid-template-columns:1.6fr 1fr;gap:30px;padding:28px 0;border-bottom:1px solid var(--bd);align-items:start}.vrow.rec{border-left:5px solid var(--ac);padding-left:22px}.vrow .price{margin-top:0}.vrow .rt{text-align:right}.vrow .rt .btns{justify-content:flex-end;margin-top:12px}
.tlv{position:relative;padding-left:46px}.tlv::before{content:"";position:absolute;left:15px;top:6px;bottom:6px;width:2px;background:var(--bd)}.tlv-i{position:relative;padding:0 0 30px}.tlv-i::before{content:attr(data-n);position:absolute;left:-46px;top:0;width:32px;height:32px;border-radius:50%;background:var(--bg);border:2px solid var(--act);color:var(--act);display:flex;align-items:center;justify-content:center;font:700 14px var(--fb)}.tlv-h{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}.tlv-h h3{margin:0}
.vhead{background:transparent;color:var(--tx);border:1px solid var(--tx);border-radius:0}
.bc{grid-template-columns:1fr}.bc-in{display:grid;grid-template-columns:1fr 1fr 1fr;gap:0 30px;box-shadow:none}.bc-in>.bc-cap,.bc-in>h3,.bc-in>.bc-vs,.bc-in>.bc-pr,.bc-in>p{grid-column:1/-1}.bc-out{border:1px solid var(--tx);border-radius:0;display:grid;grid-template-columns:1fr 1fr;gap:4px 36px}.bc-out .bc-now,.bc-out .bc-big,.bc-out .bc-ch,.bc-out .bc-msg{grid-column:1/-1}.bc-big div{border:1px solid var(--bd)}
@media (max-width:820px){.orow,.pts,.bens,.vrow,.cover .facts,.bc-in,.bc-out{grid-template-columns:1fr}.vrow .rt{text-align:left}}`,
  cards: `.cover{padding:40px 0 70px;background:var(--bg)}.cv-card{position:relative;overflow:hidden;background:var(--sf);border-radius:calc(var(--rad) + 10px);padding:56px 48px;display:grid;grid-template-columns:1.4fr .8fr;gap:30px;align-items:center}.cv-card::before{content:"";position:absolute;width:380px;height:380px;border-radius:50%;background:var(--sf2);right:-90px;top:-120px}.cv-card>*{position:relative}
.sticker{background:var(--bg);border-radius:var(--rad);padding:28px;box-shadow:0 16px 36px rgba(0,0,0,.12);transform:rotate(-2deg);text-align:center}.sticker .pz{font:700 34px/1.1 var(--fh);color:var(--prt)}.sticker .code{margin-top:10px}
.ptiles{display:grid;grid-template-columns:repeat(2,1fr);gap:20px}.ptile{border-radius:var(--rad);padding:28px;box-shadow:var(--sh);border:var(--cbd)}.ptile:nth-child(4n+1),.ptile:nth-child(4n+4){background:var(--sf)}.ptile:nth-child(4n+2),.ptile:nth-child(4n+3){background:var(--sf2)}.ptile h3{font-size:20px}.ptile .arr{color:var(--act);font-weight:700;margin:8px 0}.chip{display:inline-block;margin-top:12px;background:var(--bg);color:var(--act);font-weight:700;padding:8px 14px;border-radius:999px;font-size:15px}
.pts{display:grid;grid-template-columns:repeat(3,1fr);gap:20px}.pts .pt{background:var(--sf);border-radius:var(--rad);padding:26px;box-shadow:var(--sh)}.bens{display:grid;grid-template-columns:repeat(4,1fr);gap:18px}.ben{background:var(--sf2);border-radius:var(--rad);padding:24px;text-align:center}.ben b{display:block;font:700 30px/1.1 var(--fh);color:var(--prt);margin-bottom:6px}
.vgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:22px}.vcard{position:relative;display:flex;flex-direction:column;overflow:hidden}.vcard.rec{background:var(--sf2)}.vcard .btn{margin-top:auto}.ribbon{position:absolute;top:18px;right:-38px;transform:rotate(35deg);background:var(--ac);color:var(--onac);font:700 12px/1 var(--fb);padding:8px 44px}
.bc-out{border-radius:calc(var(--rad) + 8px);padding:30px}.bc-row.tot b{font-size:34px}.stcs{display:grid;grid-template-columns:repeat(2,1fr);gap:18px}.stc{background:var(--bg);border-radius:var(--rad);padding:24px;box-shadow:var(--sh);border:var(--cbd)}.stc .stn{display:inline-block;background:var(--ac);color:var(--onac);border-radius:999px;padding:6px 14px;font:700 13px var(--fb);margin-bottom:12px}.stc .st4{grid-template-columns:1fr}
@media (max-width:820px){.cv-card,.ptiles,.pts,.bens,.stcs{grid-template-columns:1fr}.cv-card{padding:32px 22px}}`,
};

// ---------- части страницы ----------

function render(ctx) {
  const {page, V, promo, demo, meta, A, D} = ctx;
  const F = design.fontCss(D.fonts);
  const e = esc;
  const L = D.layout;
  const cta = page.cta;
  const icons = D.icons;
  const ic = (name, i) => `<span class="icw">${design.icon(name, i)}${icons === 'numbers' ? String(i + 1).padStart(2, '0') : ''}</span>`;
  const rec = Math.max(0, V.findIndex(v => v.rec));
  const minPrice = Math.min(...V.map(v => v.price));
  const company = ctx.company;
  const author = meta.author || 'Ксения Симанихина';
  const blocks = page.blocks.filter(b => b !== 'proof' || demo).filter(b => b !== 'calc' || page.calc);
  // Менеджер указал демо, а агент не поставил блок демо — ставим его перед условиями.
  if (demo && !blocks.includes('proof')) blocks.splice(Math.max(0, blocks.indexOf('terms')), 0, 'proof');
  const placement = new Set(cta.placement);
  const linkLine = `<p class="ponly">Telegram: t.me/ActivProfiStudio_Bot · Макс: max.ru/id2543190654_5_bot · или ответьте на письмо с этим предложением</p>`;
  const ctaBtns = (main = 'btn-ac', ghost = true) => `<div class="btns noprint"><a class="btn ${main}" href="${BK_TG}" target="_blank" rel="noopener">${e(cta.button)}</a>${ghost ? `<a class="btn btn-gh" href="${BK_MAX}" target="_blank" rel="noopener">${e(cta.secondary)}</a>` : ''}</div>${linkLine}`;
  const band = () => `<div class="ctaband"><div><h3>${e(cta.headline)}</h3><p>${e(cta.text)}</p></div>${ctaBtns()}</div>`;
  let secNo = 0;
  const head = (type, title, lead) => {
    secNo++;
    const no = L === 'editorial' ? `<div class="secno">${String(secNo).padStart(2, '0')} — ${e(NAV[type] || '')}</div>` : '';
    return `${no}<h2>${e(title)}</h2>${lead ? `<p class="lead">${e(lead)}</p>` : ''}`;
  };

  // обложка
  const facts = [
    {value: page.cover.weeks, label: page.cover.weeksLabel},
    {value: from(minPrice), label: 'оплата по этапам'},
    {value: String(V.length), label: V.length === 1 ? 'вариант' : (V.length < 5 ? 'варианта на выбор' : 'вариантов на выбор')},
  ].filter(f => f.value);
  const factsHtml = `<div class="facts">${facts.map(f => `<div class="fact"><b>${e(f.value)}</b><span>${e(f.label)}</span></div>`).join('')}</div>`;
  const sig = `<div class="sig"><b>${e(author)}</b>АктивПрофи · <a href="${SITE}" style="color:inherit">activprofistudio.ru</a> · коммерческое предложение${company ? ' для ' + e(company) : ''} · ${e(meta.date || '')} · версия ${e(meta.version || 'v1')} · предварительный расчёт</div>`;
  const demoBtn = demo ? `<a class="btn btn-gh noprint" href="${e(demo)}" target="_blank" rel="noopener">Открыть демо</a>` : '';
  const demoNote = demo ? `<p class="caveat">Демо — это прототип, а не готовый продукт: разделы и сценарии настраиваются под ваши процессы.</p>` : '';
  const coverBtns = `<div class="btns noprint"><a class="btn btn-ac" href="${BK_TG}" target="_blank" rel="noopener">${e(cta.button)}</a><a class="btn btn-gh" href="${BK_MAX}" target="_blank" rel="noopener">${e(cta.secondary)}</a>${demoBtn}</div>${linkLine}`;
  const kicker = page.cover.kicker ? `<p class="kicker">${e(page.cover.kicker)}</p>` : '';
  const gains = (page.benefits.items.length ? page.benefits.items.map(b => (b.value ? b.value + ' — ' : '') + b.label) : page.problems.items.map(p => p.gain)).filter(Boolean).slice(0, 4);
  const promoLine = promo ? `<span class="code">${PROMO.code}</span>` : '';
  let cover;
  if (L === 'split') {
    cover = `<section class="cover" id="top"><div class="wrap cv-grid"><div>${kicker}<h1>${e(page.cover.title)}</h1><p class="sub" style="font-size:20px">${e(page.cover.sub)}</p>${factsHtml}${coverBtns}${demoNote}${sig}</div>
<aside class="cv-panel">${gains.length ? `<h3>${e(page.benefits.title || page.cover.panelTitle)}</h3><ul>${gains.map((g, i) => `<li>${design.icon('check', i)}<span>${e(g)}</span></li>`).join('')}</ul>` : ''}<div class="pz">${e(from(minPrice))}</div><div>${promo ? `с промокодом ${PROMO.code} — ${e(from(Math.round(minPrice * (1 - PROMO.pct / 100))))}` : 'оплата по этапам'}</div></aside></div></section>`;
  } else if (L === 'poster') {
    cover = `<section class="cover" id="top"><div class="wrap">${promo ? `<div class="pcode">${promoLine} −${PROMO.pct}% до ${PROMO.until}</div>` : ''}${kicker}<h1>${e(page.cover.title)}</h1><p class="sub" style="font-size:21px;max-width:760px;margin:0 auto">${e(page.cover.sub)}</p>${factsHtml}${coverBtns}${demoNote ? `<div style="display:flex;justify-content:center">${demoNote}</div>` : ''}${sig}</div></section>`;
  } else if (L === 'editorial') {
    cover = `<section class="cover" id="top"><div class="wrap"><div class="ed-meta"><span>Коммерческое предложение${company ? ' · ' + e(company) : ''}</span><span>${e(meta.date || '')} · ${e(meta.version || 'v1')}</span></div>${kicker}<h1>${e(page.cover.title)}</h1><p class="sub">${e(page.cover.sub)}</p>${factsHtml}${coverBtns}${demoNote}${sig}</div></section>`;
  } else {
    cover = `<section class="cover" id="top"><div class="wrap"><div class="cv-card"><div>${kicker}<h1>${e(page.cover.title)}</h1><p class="sub" style="font-size:20px">${e(page.cover.sub)}</p>${factsHtml.replace('class="facts"', 'class="facts" style="margin:20px 0"')}${coverBtns}${demoNote}${sig}</div>
<div class="sticker"><div class="lbl">${e(page.cover.weeks ? page.cover.weeks + ' ' + page.cover.weeksLabel : 'оплата по этапам')}</div><div class="pz">${e(from(minPrice))}</div>${promo ? `<div>с промокодом</div><span class="code">${PROMO.code}</span><div class="pp" style="margin-top:8px">${e(from(Math.round(minPrice * (1 - PROMO.pct / 100))))}</div>` : ''}</div></div></div></section>`;
  }

  // проблемы → решение → результат
  const P = page.problems;
  let problems;
  if (L === 'split') {
    problems = `<div class="prh"><span>${e(P.labels[0])}</span><span>${e(P.labels[1])}</span><span>${e(P.labels[2])}</span></div>` + P.items.map((p, i) => `<div class="prow"><div class="pn"><b>${e(p.pain)}</b></div><div class="ps">${e(p.solution)}</div><div class="pg">${design.icon(p.icon || 'check', i)}<span class="gain">${e(p.gain)}</span></div></div>`).join('');
  } else if (L === 'poster') {
    problems = `<div class="tiles">${P.items.map((p, i) => `<div class="tile"><div class="tb">${ic(p.icon, i)}<h3>${e(p.pain)}</h3><p>${e(p.solution)}</p></div><div class="tg">${e(p.gain)}</div></div>`).join('')}</div>`;
  } else if (L === 'editorial') {
    problems = `<div class="olist">${P.items.map((p, i) => `<div class="orow"><div class="on">${String(i + 1).padStart(2, '0')}</div><div><p class="lbl">${e(P.labels[0])}</p><b>${e(p.pain)}</b></div><div><p class="lbl">${e(P.labels[1])}</p>${e(p.solution)}</div><div><p class="lbl">${e(P.labels[2])}</p><span class="gain">${e(p.gain)}</span></div></div>`).join('')}</div>`;
  } else {
    problems = `<div class="ptiles">${P.items.map((p, i) => `<div class="ptile">${ic(p.icon, i)}<h3>${e(p.pain)}</h3><div class="arr">→ ${e(p.solution)}</div><span class="chip">${e(p.gain)}</span></div>`).join('')}</div>`;
  }

  const S = page.solution;
  const solution = `<div class="pts">${S.points.map((p, i) => `<div class="pt${L === 'split' ? ' card' : ''}">${ic(p.icon, i)}<div><h3>${e(p.title)}</h3><p>${e(p.text)}</p></div></div>`).join('')}</div>`;
  const B = page.benefits;
  const benefits = `<div class="bens">${B.items.map((b, i) => `<div class="ben${L === 'split' ? ' card' : ''}">${L === 'cards' ? ic(b.icon, i) : ''}<b>${e(b.value)}</b><span>${e(b.label)}</span></div>`).join('')}</div>`;

  // варианты
  const vPrice = v => `<div class="price">${e(from(v.price))}</div>${promo ? `<div class="pp">с промокодом ${PROMO.code}: ${e(from(v.promoPrice))}</div>` : ''}<p class="muted" style="font-size:14px;margin-top:6px">${e(v.srok)} · этапов: ${v.stages.length}</p>`;
  const vBtn = (v, i) => v.rec ? `<a class="btn btn-ac noprint" href="${BK_TG}" target="_blank" rel="noopener">${e(cta.button)}</a>` : `<a class="btn btn-gh noprint" href="#stages" data-goto="${i + 1}">Этапы и состав</a>`;
  let variants;
  if (L === 'poster') {
    variants = `<div class="vcols">${V.map((v, i) => `<div class="vcol${v.rec ? ' rec' : ''}"><div class="vtag">${v.rec ? e(page.recLabel) : 'Вариант ' + (i + 1)}</div><h3>${e(v.benefit)}</h3><p class="muted">${e(v.composition)}</p>${vPrice(v)}<div style="height:16px"></div>${vBtn(v, i)}</div>`).join('')}</div>`;
  } else if (L === 'editorial') {
    variants = `<div class="vrows">${V.map((v, i) => `<div class="vrow${v.rec ? ' rec' : ''}"><div><p class="lbl">${v.rec ? e(page.recLabel) + ' · ' : ''}вариант ${i + 1} · ${e(v.name)}</p><h3>${e(v.benefit)}</h3><p class="muted">${e(v.composition)}</p></div><div class="rt">${vPrice(v)}<div class="btns">${vBtn(v, i)}</div></div></div>`).join('')}</div>`;
  } else {
    variants = `<div class="vgrid">${V.map((v, i) => `<div class="card vcard${v.rec ? ' rec' : ''}">${v.rec ? (L === 'cards' ? `<div class="ribbon">${e(page.recLabel)}</div>` : `<div class="badge">${e(page.recLabel)}</div>`) : ''}<p class="lbl">Вариант ${i + 1} · ${e(v.name)}</p><h3>${e(v.benefit)}</h3><p class="muted">${e(v.composition)}</p>${vPrice(v)}<div style="height:14px"></div>${vBtn(v, i)}</div>`).join('')}</div>`;
  }

  // этапы
  const st4 = s => `<div class="st4">${s.does ? `<div><p class="lbl">Что делаем</p><p>${e(s.does)}</p></div>` : ''}${s.saves ? `<div><p class="lbl">Что это даёт</p><p>${e(s.saves)}</p></div>` : ''}${s.problem ? `<div><p class="lbl">Какую проблему закрывает</p><p>${e(s.problem)}</p></div>` : ''}${s.accepts ? `<div><p class="lbl">Как принимаем</p><p>${e(s.accepts)}</p></div>` : ''}</div>`;
  const sPrice = s => `${e(from(s.price))}${promo ? `<small>с промокодом ${e(from(s.promoPrice))}</small>` : ''}`;
  const stagePanel = (v, i) => {
    let body;
    if (L === 'split') body = v.stages.map((s, j) => `<details class="stg"${j === 0 ? ' open' : ''}><summary><span class="sn">${j + 1}</span><span class="stt">${e(s.title)}<small class="muted" style="display:block;font:400 14px var(--fb)">${e(s.when)}</small></span><span class="stp"><b>${sPrice(s)}</b></span></summary><div>${st4(s)}</div></details>`).join('');
    else if (L === 'poster') {
      const cols = `grid-template-columns:repeat(${v.stages.length},1fr)`;
      body = `<div class="tlh"><div class="tlh-line" style="${cols}">${v.stages.map((s, j) => `<div><div class="tlh-dot">${j + 1}</div></div>`).join('')}</div><div class="tlh tlh-cards" style="${cols}">${v.stages.map(s => `<div class="tlh-card"><p class="lbl">${e(s.when)}</p><h3>${e(s.title)}</h3><div class="price" style="font-size:22px">${sPrice(s)}</div>${st4(s)}</div>`).join('')}</div></div>`;
    } else if (L === 'editorial') body = `<div class="tlv">${v.stages.map((s, j) => `<div class="tlv-i" data-n="${j + 1}"><div class="tlv-h"><h3>${e(s.title)}</h3><b>${sPrice(s)}</b></div><p class="muted" style="margin:2px 0 0">${e(s.when)}</p>${st4(s)}</div>`).join('')}</div>`;
    else body = `<div class="stcs">${v.stages.map((s, j) => `<div class="stc"><span class="stn">Шаг ${j + 1} · ${e(s.when)}</span><h3>${e(s.title)}</h3><div class="price" style="font-size:22px">${sPrice(s)}</div>${st4(s)}</div>`).join('')}</div>`;
    return `<div class="vpanel${i === rec ? ' on' : ''}" data-v="${i + 1}"><div class="vhead"><div><small>Вариант ${i + 1} из ${V.length} · ${e(v.name)}</small><h3>${e(v.head)}</h3></div><div style="text-align:right"><div class="pz">${e(from(v.price))}</div><small>${e(v.srok)} · первый этап ${e(from(v.stages[0].price))}</small>${promo ? `<small>с промокодом ${PROMO.code}: ${e(from(v.promoPrice))}</small>` : ''}</div></div>${v.scope ? `<p class="muted">${e(v.scope)}</p>` : ''}${body}<p class="muted" style="font-size:14px;margin-top:14px">Каждый этап оплачивается перед стартом; следующий начинаем после того, как вы приняли предыдущий.</p></div>`;
  };
  const stages = (V.length > 1 ? `<div class="tabs noprint">${V.map((v, i) => `<button class="tab${i === rec ? ' on' : ''}" data-v="${i + 1}">Вариант ${i + 1}<small>${e(v.name)}</small></button>`).join('')}</div>` : '') + V.map(stagePanel).join('');

  // сравнение
  const C = page.compare;
  const compare = `<div class="tw"><table><thead><tr><th></th>${V.map((v, i) => `<th>Вариант ${i + 1}<br><span class="muted" style="font-weight:400">${e(v.name)}</span></th>`).join('')}</tr></thead><tbody>${C.rows.map(r => `<tr><td><b>${e(r.label)}</b></td>${r.cells.map(c => `<td>${e(c)}</td>`).join('')}</tr>`).join('')}<tr><td><b>Цена</b></td>${V.map(v => `<td>${e(from(v.price))}${promo ? `<br><span class="pp">${e(from(v.promoPrice))} с ${PROMO.code}</span>` : ''}</td>`).join('')}</tr><tr><td><b>Срок</b></td>${V.map(v => `<td>${e(v.srok)}</td>`).join('')}</tr></tbody></table></div>`;

  // калькулятор
  let calcSec = '';
  if (page.calc) {
    const W = calcHtml(page.calc, V.map(v => v.name), V.map(v => v.price), promo, `<div class="bc-tw">${band()}</div>`);
    calcSec = {html: W.html, js: W.js};
  }

  // демо, вопросы, условия, следующий шаг
  const PR = page.proof;
  const proof = demo ? `${PR.steps.length ? `<div class="pts">${PR.steps.map((s, i) => `<div class="pt${L === 'split' ? ' card' : ''}">${ic('eye', i)}<div><h3>${e(s.title)}</h3><p>${e(s.text)}</p></div></div>`).join('')}</div>` : ''}<div class="btns" style="margin-top:26px"><a class="btn btn-pr" href="${e(demo)}" target="_blank" rel="noopener">Открыть демо</a></div><p class="ponly">Демо: ${e(demo)}</p>${demoNote}` : '';
  const faq = `<div class="faq">${page.faq.items.map(q => `<details><summary>${e(q.q)}</summary><p>${e(q.a)}</p></details>`).join('')}</div>`;
  const T = page.terms;
  const termItems = [
    ['Оплата по этапам', 'Каждый этап оплачивается перед стартом, следующий начинаем только после вашей приёмки. Цены — нижняя граница «от»: точную сумму фиксируем после созвона и уточнения объёма.'],
    T.monthly ? ['Ежемесячные расходы после запуска', T.monthly] : null,
    T.separate ? ['Что оценивается отдельно', T.separate] : null,
    promo ? ['Промокод ' + PROMO.code, `Скидка ${PROMO.pct}% на все этапы при подписании договора до ${PROMO.until}. Назовите промокод при созвоне или в ответе на письмо.`] : null,
  ].filter(Boolean);
  const terms = `<div class="terms">${termItems.map(([t, x]) => `<div class="card"><h3>${e(t)}</h3><p>${e(x)}</p></div>`).join('')}</div>`;
  const N = page.next;
  const next = `<section class="sec next" id="next"><div class="wrap">${head('next', N.title, N.lead)}<div class="steps">${N.steps.map((s, i) => `<div class="step"><b class="n">${i + 1}</b><h3>${e(s.title)}</h3><p>${e(s.text)}</p></div>`).join('')}</div>
<h3>${e(cta.headline)}</h3><p>${e(cta.text)}</p><div class="btns noprint"><a class="btn btn-ac" href="${BK_TG}" target="_blank" rel="noopener">${e(cta.button)} · Telegram</a><a class="btn btn-gh" href="${BK_MAX}" target="_blank" rel="noopener">${e(cta.secondary)}</a>${demo ? `<a class="btn btn-gh" href="${e(demo)}" target="_blank" rel="noopener">Открыть демо</a>` : ''}</div>
<p style="margin-top:16px"><b>Контакты:</b> Telegram <a href="${BK_TG}">t.me/ActivProfiStudio_Bot</a> · Макс <a href="${BK_MAX}">max.ru/id2543190654_5_bot</a> · или просто ответьте на письмо, в котором пришло это предложение.${promo ? ` Промокод <b>${PROMO.code}</b> — скидка ${PROMO.pct}% при договоре до ${PROMO.until}.` : ''}</p>
<p style="margin-top:20px"><b>${e(author)}</b><br>АктивПрофи · автоматизация бизнеса и ИИ · <a href="${SITE}">activprofistudio.ru</a></p></div></section>`;

  const parts = {problems, solution, benefits, variants, stages, compare, proof, faq, terms};
  const titles = {problems: P, solution: S, benefits: B, variants: page.heads.variants, stages: page.heads.stages, compare: C, proof: PR, faq: page.faq, terms: T, calc: page.heads.calc};
  let body = '';
  let alt = false;
  for (const type of blocks) {
    if (type === 'next') continue;
    let inner = type === 'calc' ? (calcSec ? calcSec.html : '') : parts[type];
    if (!inner) continue;
    const t = titles[type] || {};
    alt = !alt;
    const after = type === 'calc' ? '' : (placement.has('after-' + type) ? band() : '');
    body += `<section class="sec${alt ? '' : ' alt'} sec-${type}" id="${type}"><div class="wrap">${head(type, t.title, t.lead)}${inner}${after}</div></section>\n`;
  }
  const navHtml = blocks.filter(b => NAV[b] && b !== 'next').map(b => `<a href="#${b}">${e(NAV[b])}</a>`).join('');
  const promoStrip = promo && L !== 'poster' ? `<div class="promo noprint"><div class="wrap"><span class="code">${PROMO.code}</span><span><b>−${PROMO.pct}%</b> на все этапы при подписании договора до ${PROMO.until}. Назовите промокод при созвоне или в ответе на письмо.</span></div></div>` : '';
  const css = baseCss(D, F) + (STYLE_CSS[D.style] || '') + (LAYOUT_CSS[L] || '');
  const title = page.cover.title + (company ? ' — ' + company : '') + ' · АктивПрофи';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(title)}</title>
<meta name="kp-design" content="${e([D.style, L, D.fonts, D.cards, D.icons].join(' '))}"><style>${css}</style></head>
<body class="l-${L} s-${D.style} c-${D.cards} ic-${D.icons}">
<header class="top"><div class="wrap"><a class="brand" href="#top"><span class="lm"><img src="${A.mark}" alt=""></span>АктивПрофи</a><nav class="noprint">${navHtml}</nav>${placement.has('header') ? `<a class="btn btn-ac noprint" href="${BK_TG}" target="_blank" rel="noopener">${e(cta.button)}</a>` : ''}</div></header>
${promoStrip}
${cover}
${body}${next}
<footer>АктивПрофи · activprofistudio.ru · предложение подготовлено для ${e(company || 'вашей компании')}</footer>
<script>
const $$=s=>[...document.querySelectorAll(s)];
function showV(n){$$('.tab').forEach(t=>t.classList.toggle('on',t.dataset.v==n));$$('.vpanel').forEach(p=>p.classList.toggle('on',p.dataset.v==n))}
$$('.tab').forEach(t=>t.onclick=()=>showV(t.dataset.v));$$('[data-goto]').forEach(a=>a.addEventListener('click',()=>showV(a.dataset.goto)));
window.addEventListener('beforeprint',()=>$$('details').forEach(d=>d.open=true));
${calcSec ? calcSec.js : ''}
</script></body></html>`;
}

module.exports = {render, calcHtml, esc, from, thousand, PROMO, BK_TG, BK_MAX, SITE, NAV};
