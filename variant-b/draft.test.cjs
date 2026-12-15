const test=require('node:test'),assert=require('node:assert/strict'),D=require('./draft.js');
function memory(){const box=new Map();return {getItem:key=>box.has(key)?box.get(key):null,setItem:(key,value)=>box.set(key,String(value)),removeItem:key=>box.delete(key)}}
test('Draft keeps project fields and drops passwords',()=>{
  const storage=memory();
  const saved=D.rememberDraft(storage,'admin','project:new',{title:'Рассылка',client:'Тест',description:'Напоминания',members:['dev-1'],password:'secret-pass',staffPassword:'secret-pass',staffName:'Анна'});
  assert.equal(saved.values.password,undefined);
  assert.equal(saved.values.staffPassword,undefined);
  assert.equal(saved.values.staffName,undefined);
  assert.equal(saved.values.title,'Рассылка');
  assert.deepEqual(saved.values.members,['dev-1']);
  const read=D.readDraft(storage,'admin','project:new');
  assert.equal(read.values.client,'Тест');
  assert.equal(D.readDraft(storage,'other','project:new'),null);
  assert.equal(D.readDraft(storage,'admin','project:other'),null);
});
test('Empty draft is removed and a real duplicate login is not stored as a secret',()=>{
  const storage=memory();
  assert.equal(D.rememberDraft(storage,'admin','client:new',{name:'  ',phone:'',password:'x'}),null);
  assert.equal(D.readDraft(storage,'admin','client:new'),null);
  D.rememberDraft(storage,'admin','client:new',{name:'Марина',phone:'+79990001122'});
  D.forgetDraft(storage,'admin','client:new');
  assert.equal(D.readDraft(storage,'admin','client:new'),null);
  assert.equal(D.draftIsEmpty({members:[]}),true);
  assert.equal(D.draftIsEmpty({title:'А'}),false);
});
test('Broken draft text does not throw',()=>{
  const storage={getItem:()=>'{',setItem(){},removeItem(){}};
  assert.equal(D.readDraft(storage,'admin','task:new'),null);
});

test('A-16: legacy fields are filtered without changing the original date',t=>{
  const storage=memory(),form='client:new',key=D.draftKey('a',form);
  const now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const at=new Date(now-365*86400000).toISOString();
  storage.setItem(key,JSON.stringify({form,at,values:{phone:'123',extra:'x',password:'x'}}));
  assert.deepEqual(D.readDraft(storage,'a',form),{form,at,values:{phone:'123'}});
  assert.deepEqual(JSON.parse(storage.getItem(key)).values,{phone:'123'});
  for(const date of [now+1,null,'bad',undefined]){
    storage.setItem(key,JSON.stringify({form,at:typeof date==='number'?new Date(date).toISOString():date,values:{name:'x'}}));
    assert.equal(D.readDraft(storage,'a',form),null);
    assert.equal(storage.getItem(key),null);
  }
});
function shared(){
  const data=new Map();
  return {get length(){return data.size},key:i=>[...data.keys()][i],getItem:k=>data.get(k)??null,
    setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
}
test('A-16: scoped logout and stale writers after login',()=>{
  const s=shared(),g=D.begin(s,'a');
  assert.ok(g);
  assert.equal(g,D.begin(s,'a'));
  for(const id of ['a','aa']){
    for(const form of ['project:new','task:5','client:12'])D.rememberDraft(s,id,form,{description:id,extra:'no'});
    s.setItem('activprofi-draft-return:'+id,'project:new');
  }
  s.setItem('activprofi-draft:a:other:1','keep');
  D.sweep(s,'a',true);
  D.sweep(s,'a',true);
  assert.equal(s.length,9);
  assert.equal(s.getItem('activprofi-draft:a:other:1'),'keep');
  assert.equal(s.getItem('activprofi-draft-return:aa'),'project:new');
  assert.notEqual(D.begin(s,'a'),g);
  for(const form of ['project:new','task:5','client:12']){
    assert.equal(D.rememberDraft(s,'a',form,{description:'late'},g),null);
    assert.deepEqual(D.readDraft(s,'a',form).values,{description:'a'});
    assert.deepEqual(D.readDraft(s,'aa',form).values,{description:'aa'});
  }
});
test('A-16: logout concurrent with write cannot resurrect values',()=>{
  const s=shared(),g=D.begin(s,'a'),put=s.setItem;
  s.setItem=(key,value)=>{D.sweep(s,'a',true);put(key,value)};
  assert.equal(D.rememberDraft(s,'a','task:new',{title:'late'},g),null);
  assert.equal(s.length,0);
});
test('A-16: startup removes malformed drafts and matching marker but retains old drafts',()=>{
  const s=shared(),form='project:1';
  s.setItem('activprofi-draft-return:a','task:new');
  s.setItem(D.draftKey('a',form),JSON.stringify({form,at:new Date(0).toISOString(),values:{title:'old'}}));
  s.setItem(D.draftKey('a','task:new'),'{');
  D.rememberDraft(s,'a','client:new',{name:'fresh'});
  D.sweep(s,'a');
  assert.equal(s.length,2);
  assert.equal(D.readDraft(s,'a',form).values.title,'old');
  assert.equal(D.readDraft(s,'a','client:new').values.name,'fresh');
});
test('A-16: unavailable storage and quota do not throw',()=>{
  const fail=()=>{throw Error('storage')},s={getItem:fail,setItem:fail,removeItem:fail};
  assert.equal(D.begin(s,'a'),null);
  assert.equal(D.readDraft(s,'a','client:new'),null);
  assert.equal(D.rememberDraft(s,'a','client:new',{name:'test'}),null);
  D.sweep(s,'a',true);
  D.forgetDraft(s,'a','client:new');
});

test('A-16: either owner of a colliding key keeps their record',()=>{
  const pair=[['a','client:client:x'],['a:client','client:x']];
  for(const [owner,other] of [pair,[...pair].reverse()]){
    const s=shared(),key=D.draftKey(...owner);
    assert.equal(key,D.draftKey(...other));
    D.rememberDraft(s,...owner,{name:'original'});
    const raw=s.getItem(key);
    assert.equal(D.readDraft(s,...other),null);
    assert.equal(D.rememberDraft(s,...other,{name:'replacement'}),null);
    D.rememberDraft(s,...other,{});
    D.forgetDraft(s,...other);
    D.sweep(s,other[0]);
    D.sweep(s,other[0],true);
    assert.equal(s.getItem(key),raw);
    assert.equal(D.readDraft(s,...owner).values.name,'original');
    D.sweep(s,owner[0],true);
    assert.equal(s.getItem(key),raw);
  }
});
test('A-16: malformed ambiguous key survives either logout and write',()=>{
  const s=shared(),key=D.draftKey('a:project','task:5');
  for(const raw of ['{','{}']){
    s.setItem(key,raw);
    for(const [id,form] of [['a','project:task:5'],['a:project','task:5']]){
      assert.equal(D.readDraft(s,id,form),null);
      D.rememberDraft(s,id,form,{title:'edit'});
      D.sweep(s,id,true);
      assert.equal(s.getItem(key),raw);
    }
  }
});
test('A-16: cleanup compares the entire submitted record even with equal timestamps',()=>{
  const s=shared(),form='project:new',marker='activprofi-draft-return:a';
  const submitted=D.rememberDraft(s,'a',form,{title:'one'});
  const newer=JSON.stringify({...submitted,values:{title:'two'}});
  s.setItem(D.draftKey('a',form),newer);
  s.setItem(marker,form);
  D.forgetDraft(s,'a',form,JSON.stringify(submitted));
  assert.equal(s.getItem(marker),form);
  assert.equal(D.readDraft(s,'a',form).values.title,'two');
  D.forgetDraft(s,'a',form,newer);
  assert.equal(s.length,0);
});
test('A-16: line breaks in object IDs survive draft round-trip and legacy logout',()=>{
  for(const separator of ['\n','\r','\r\n','\u2028','\u2029']){
    const s=shared(),form='client:a'+separator+'b',key=D.draftKey('a',form);
    const saved=D.rememberDraft(s,'a',form,{name:'new'});
    assert.equal(saved.values.name,'new');
    assert.deepEqual(D.readDraft(s,'a',form),saved);
    s.setItem(key,JSON.stringify({form,values:{name:'legacy'},at:new Date().toISOString()}));
    D.sweep(s,'a',true);
    assert.equal(D.readDraft(s,'a',form).values.name,'legacy');
  }
});

test('Logout during autosave preserves the previous draft',()=>{
  const s=shared(),g=D.begin(s,'a'),put=s.setItem;
  const saved=D.rememberDraft(s,'a','task:new',{title:'before'},g);
  s.setItem=(key,value)=>{D.sweep(s,'a',true);put(key,value)};
  assert.equal(D.rememberDraft(s,'a','task:new',{title:'late'},g),null);
  assert.deepEqual(D.readDraft(s,'a','task:new'),saved);
});
test('A paused autosave cannot roll back a fresh draft after re-login',()=>{
  const s=shared(),g=D.begin(s,'a'),form='task:new',key=D.draftKey('a',form);
  D.rememberDraft(s,'a',form,{title:'before'},g);
  const get=s.getItem;
  let fresh;
  s.getItem=k=>{
    const value=get(k);
    if(k===key){
      s.getItem=get;
      D.sweep(s,'a',true);
      fresh=D.rememberDraft(s,'a',form,{title:'fresh'},D.begin(s,'a'));
    }
    return value;
  };
  assert.equal(D.rememberDraft(s,'a',form,{title:'late'},g),null);
  assert.equal(fresh.values.title,'fresh');
  assert.deepEqual(D.readDraft(s,'a',form),fresh);
});
test('Drafts remain editable after long breaks and re-login',()=>{
  for(const days of [7,30,365]){
    for(const form of ['client:new','project:1','task:new']){
      const s=shared(),at=new Date(Date.now()-days*86400000).toISOString();
      D.begin(s,'a');
      s.setItem(D.draftKey('a',form),JSON.stringify({form,at,values:{description:'first'}}));
      D.sweep(s,'a',true);
      const g=D.begin(s,'a');
      D.sweep(s,'a');
      assert.equal(D.readDraft(s,'a',form).values.description,'first');
      D.rememberDraft(s,'a',form,{description:'edited'},g);
      assert.equal(D.readDraft(s,'a',form).values.description,'edited');
    }
  }
});
