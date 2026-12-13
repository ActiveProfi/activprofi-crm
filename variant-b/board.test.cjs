const {test}=require('node:test'),assert=require('node:assert/strict'),B=require('./assets/board-model.js');
test('Connections follow side anchors after move/resize; free endpoints survive unrelated deletion',()=>{const b={notes:[{id:'a',x:10,y:20,w:200,h:100},{id:'b',x:400,y:300}],objects:[{id:'x'}],assets:[],links:[{from:'a',fromSide:'bottom',to:'b',toSide:'top'},{from:'a',fromSide:'left',end:{x:0,y:400}}]};assert.deepEqual(B.connection(b,b.links[0]),{start:{x:110,y:120},end:{x:505,y:300}});B.move(b,['a'],20,30);b.notes[0].w=300;assert.deepEqual(B.connection(b,b.links[0]).start,{x:180,y:150});B.remove(b,['x']);assert.equal(b.links.length,2);B.remove(b,['b']);assert.equal(b.links.length,1);assert.deepEqual(B.connection(b,b.links[0]).end,{x:0,y:400})});
test('History undo/redo preserves images, annotations and links, new edit clears redo',()=>{const b={notes:[{id:'n',x:0,y:0}],assets:[{id:'a',annotations:[{text:'fix'}]}],links:[],objects:[]},h=B.history();B.record(h,b);b.notes[0].x=10;B.record(h,b);assert.equal(B.travel(h,true).notes[0].x,0);assert.equal(B.travel(h,false).notes[0].x,10);const prev=B.travel(h,true);prev.notes[0].y=20;B.record(h,prev);assert.equal(B.travel(h,false),null);assert.equal(prev.assets[0].annotations[0].text,'fix')});
test('Multi-select move and remove respect locks and clean dangling links',()=>{const b={notes:[{id:'a',x:5,y:5},{id:'b',x:20,y:20,locked:true}],assets:[],objects:[],links:[{from:'a',to:'b'}]};B.move(b,['a','b'],-20,10);assert.deepEqual([b.notes[0].x,b.notes[0].y],[0,15]);assert.equal(b.notes[1].y,20);B.remove(b,['a','b']);assert.equal(b.notes.length,1);assert.equal(b.links.length,0)});
test('Copy preserves immutable binary reference, annotation IDs and internal links are new',()=>{let n=0;const b={notes:[{id:'n',x:0,y:0}],assets:[{id:'a',x:1,y:1,annotations:[{id:'c',text:'fix'}]}],objects:[],links:[{id:'l',from:'n',to:'a'}]};const ids=B.duplicate(b,['n','a'],()=>String(++n));assert.equal(ids.length,2);assert.equal(b.assets[1].fileId,'a');assert.notEqual(b.assets[1].annotations[0].id,'c');assert.equal(b.links.length,2);assert.equal(b.links[1].from,ids[0]);assert.equal(b.links[1].to,ids[1])});

test('TC-01: Undo restores only repaired axes and retains Redo after saving', () => {
  const b = {notes:[{id:'n',x:'invalid',y:'3.5'},{id:'other',x:'old'}],
    assets:[{id:'a',x:10,y:'invalid'}],objects:[{id:'o',x:'bad',y:7}],links:[]};
  const h = B.history();
  B.record(h,b);
  b.notes[0].text = 'edit';
  B.record(h,b);
  B.move(b,['n','a','o'],10,15);
  B.record(h,b);
  const undo = B.travel(h,true,b);
  assert.deepEqual(undo.notes,[{id:'n',x:0,y:'3.5',text:'edit'},{id:'other',x:'old'}]);
  assert.equal(undo.assets[0].y,0);
  assert.equal(undo.objects[0].x,0);
  B.record(h,undo);
  const earlier = B.travel(h,true,undo);
  assert.equal(earlier.notes[0].x,0);
  assert.equal(earlier.notes[0].text,undefined);
  B.record(h,earlier);
  assert.deepEqual(B.travel(h,false),undo);
  assert.deepEqual(B.travel(h,false),b);
});

const validateBoard = (board, before) => require('../server/display-fields.cjs').project({board},{board:before});
const display = require('./assets/display-fields.js');
for (const [list, legacy, fixed] of [
  ['notes',{x:'bad',y:null,z:'bad',w:-7,h:0,color:'bad',fill:'bad'},
    {x:9,y:2,z:5,w:270,h:50,color:'green',fill:'none'}],
  ['objects',{dx:'bad',dy:'bad',stroke:0,color:'bad',fill:'bad',w:-2,h:-3},
    {dx:4,dy:8,stroke:1,color:'#112233',fill:'none',w:9,h:12}],
  ['assets',{width:-1,ratio:0,annotations:[{id:'a',text:'keep',x1:'bad',x2:null,y1:'bad',y2:false}]},
    {width:600,ratio:2,annotations:[{id:'a',text:'keep',x1:1,x2:2,y1:3,y2:4}]}],
  ['links',{end:{x:'bad',y:null}},{end:{x:1,y:2}}]
]) {
  test('TC-01: history validates edits and restoration after deletion in '+list, () => {
    const row = {id:'item',text:'keep',...legacy};
    const b = {notes:[],assets:[],objects:[],links:[],[list]:[row,{id:'other',x:'legacy'}]};
    if (list==='links') row.from='note';
    else b.links.push({id:'edge',from:'item',to:'other'});
    const edited = structuredClone(b);
    Object.assign(edited[list][0],fixed);
    const removed = structuredClone(b);
    removed[list].shift();
    if (list!=='links') removed.links=[];
    for (const next of [edited,removed]) {
      const h=B.history();
      validateBoard(next,b);
      B.record(h,b);
      B.record(h,next);
      const undo=B.travel(h,true,next);
      validateBoard(undo,next);
      assert.deepEqual(display.board(undo),display.board(b));
      assert.deepEqual(undo[list][1],b[list][1]);
      assert.equal(undo[list][0].id,'item');
      B.record(h,undo);
      const redo=B.travel(h,false,undo);
      validateBoard(redo,undo);
      assert.deepEqual(redo,next);
    }
  });
}
for (const [key,invalid,valid] of [['text',{raw:'keep'},'edited'],['points',[[1,2],['bad',3]],[[1,2]]]]) {
  test('TC-01: history never strips damaged '+key+' to bypass validation', () => {
    const b={objects:[{id:'a',kind:'pen',points:[['1',2]],x:'3.50',w:'bad',[key]:invalid}]};
    const edited=structuredClone(b);
    edited.objects[0][key]=valid;
    validateBoard(edited,b);
    const h=B.history();
    B.record(h,b);
    B.record(h,edited);
    const undo=B.travel(h,true);
    assert.deepEqual(undo,b);
    assert.throws(()=>validateBoard(undo,edited),e=>e.message.endsWith(key));
    assert.deepEqual(B.travel(h,false),edited);
  });
}

test('TC-01: preserve exact drawing data and untouched rows without reliable IDs', () => {
  const b={objects:[{id:'p',kind:'pen',points:[['1.00',2],[3,4]],text:'original',w:-1}],
    notes:[{w:-4},{id:'a',x:'bad'},{id:'a',x:3}]};
  const edited=structuredClone(b);
  Object.assign(edited.objects[0],{points:[[5,6]],text:'edited',w:123});
  const h=B.history();
  B.record(h,b);
  B.record(h,edited);
  const undo=B.travel(h,true);
  validateBoard(undo,edited);
  delete b.objects[0].w;
  assert.deepEqual(undo,b);
  assert.deepEqual(B.travel(h,false),edited);
});
