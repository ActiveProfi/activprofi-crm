const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'app.js'),'utf8');
const fnSrc=src.match(/function lossNote\([^)]*\)\{[^}]*\}/)[0];
const lossNote=new Function(fnSrc+';return lossNote')();
test('loss note without return date',()=>{assert.equal(lossNote('Цена',''),'Отказ: Цена')});
test('loss note with return date',()=>{assert.equal(lossNote('Цена','2027-01-10'),'Отказ: Цена · вернуться 2027-01-10')});
test('returnAt field in loss form is optional',()=>{const f=src.match(/function lossForm[^\n]*/)[0];assert.match(f,/'returnAt','','date',false/);assert.doesNotMatch(f,/'returnAt','','date',true/)});
