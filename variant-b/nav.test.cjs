const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),N=require('./nav-model.js');
const base={page:'leads',leadCategory:'',leadBatchId:'b1',selected:'1',projectId:'1',projectTab:'dashboard',search:'',leadPage:0};
test('Открытие базы лидов и карточки клиента — это новые экраны (новая запись в истории)',()=>{
 assert.equal(N.decide({...base,leadBatchId:''},base),'push');
 assert.equal(N.decide(base,{...base,page:'clients',selected:'c7'}),'push');
 assert.equal(N.decide({page:'overview'},{page:'tasks'}),'push');
 assert.equal(N.decide({page:'project',projectId:'1',projectTab:'dashboard'},{page:'project',projectId:'1',projectTab:'board'}),'push');
});
test('Тот же экран, листание страниц, поиск и фильтры не засоряют историю',()=>{
 assert.equal(N.decide(base,{...base}),'replace');
 assert.equal(N.decide(base,{...base,leadPage:3}),'replace');
 assert.equal(N.decide({page:'clients',selected:'1',search:''},{page:'clients',selected:'2',search:'иван'}),'replace');
 assert.equal(N.decide({page:'tasks',taskStatus:''},{page:'tasks',taskStatus:'Готово'}),'replace');
 assert.equal(N.decide(null,base),'replace');
});
test('Кнопка «← Назад» есть только на вложенных экранах',()=>{
 assert.equal(N.isNested({page:'overview'},true),false);
 assert.equal(N.isNested({page:'leads',leadBatchId:''},true),false);
 assert.equal(N.isNested({page:'leads',leadBatchId:'b1'},false),true);
 assert.equal(N.isNested({page:'project'},false),true);
 assert.equal(N.isNested({page:'project-roadmap'},false),true);
 assert.equal(N.isNested({page:'clients'},false),false);
 assert.equal(N.isNested({page:'clients'},true),true);
});
test('Если истории нет, «Назад» ведёт в родительский раздел',()=>{
 assert.deepEqual(N.parentOf({page:'project'}),{page:'projects',docTask:''});
 assert.deepEqual(N.parentOf({page:'project-roadmap'}),{page:'roadmap'});
 assert.deepEqual(N.parentOf({page:'leads',leadBatchId:'b1'}),{leadBatchId:''});
 assert.deepEqual(N.parentOf({page:'clients'},{batchId:'b1',inLeadBase:true}),{page:'leads',leadBatchId:'b1'});
 assert.deepEqual(N.parentOf({page:'clients'},{}),{page:'overview'});
});
test('Адрес страницы записывает экран и читается обратно, в том числе старый #funnel',()=>{
 for(const s of [{page:'leads',leadBatchId:'b 1'},{page:'clients',selected:'c/7'},{page:'project',projectId:'p1',projectTab:'board'},{page:'tasks'}]){const back=N.parseHash(N.hashFor(s));assert.equal(back.page,s.page);for(const k of ['leadBatchId','selected','projectId','projectTab'])if(s[k])assert.equal(back[k],s[k])}
 assert.equal(N.hashFor({page:'project',projectId:'p1',projectTab:'dashboard'}),'#project/p1');
 assert.deepEqual(N.parseHash('#funnel'),{page:'funnel'});assert.equal(N.parseHash(''),null);
});
test('Подключение: nav-model.js грузится перед app.js, у app.js есть обработчик popstate и действие nav-back',()=>{
 const html=fs.readFileSync(__dirname+'/index.html','utf8'),app=fs.readFileSync(__dirname+'/app.js','utf8');
 assert.ok(html.indexOf('nav-model.js')>0&&html.indexOf('nav-model.js')<html.indexOf('src="app.js"'));
 assert.match(app,/addEventListener\('popstate'/);assert.match(app,/a==='nav-back'/);assert.match(app,/function render\(\)\{if\(!state\)return;const before=window\.scrollY;renderScreen\(\)/);
});
