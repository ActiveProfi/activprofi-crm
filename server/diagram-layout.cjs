const {HttpError}=require('./errors.cjs');
const prompt=require('./diagram-prompt.cjs');
const ELK=require('./vendor/elk/lib/elk.bundled.js');
const elk=new ELK();
const ink='#153550',green='#006958';
const hues={fact:'#456579',idea:'#215fc0',hypothesis:'#99641b'};
const fills={person:'#edf2f7',existing:'#e1efed',store:'#ddf5ed',solution:'#deecff',external:'#eee7fc'};
const suffix={fact:'',idea:' ◇',hypothesis:' ?'};
const norm=t=>t.replace(/\s+/gu,' ').trim();
const fail=reason=>{throw new HttpError(422,'Проверьте схему. '+reason);};

function reachable(start,pairs){
  const found=new Set(start);
  for(let n=-1;n!==found.size;){
    n=found.size;
    for(const [a,b] of pairs)if(found.has(a))found.add(b);
  }
  return found;
}

function parse(text,source){
  let a;
  try{a=JSON.parse(text);}catch{fail('Ожидается JSON.');}
  if(a?.insufficient)throw new HttpError(400,'Недостаточно данных. Уточните цель и участников процесса.');
  function check(ok){if(!ok)fail('Неверные поля или неполные связи.');}
  const str=(v,max)=>typeof v==='string'&&v.trim()&&v.length<=max&&!/[\x00-\x08\x0b-\x1f]/.test(v);
  const items=(v,max)=>Array.isArray(v)&&v.length<=max;
  function index(rows){
    const map=new Map();
    for(const r of rows){
      check(str(r?.id,64)&&Object.hasOwn(hues,r.status)&&!map.has(r.id));
      map.set(r.id,r);
    }
    return map;
  }
  check(str(a?.title,72)&&str(a.goal,145)&&items(a.nodes,10)&&a.nodes.length>=2&&items(a.links,18)&&items(a.integrations,80)&&items(a.processes,10)&&a.processes.length);
  const nodes=index(a.nodes);
  for(const n of a.nodes)check(str(n.name,46)&&Object.hasOwn(fills,n.type));
  check(new Set(a.nodes.map(n=>norm(n.name).toLowerCase())).size===a.nodes.length);
  for(const k of ['mvp','limits','questions','future']){
    check(items(a[k],40)&&a[k].every(t=>str(t,180)));
    a[k]=[...new Set(a[k].map(norm))];
  }
  for(const k of ['links','integrations']){
    const seen=new Set();
    a[k]=a[k].filter(l=>{
      check(nodes.has(l?.from)&&nodes.has(l.to)&&l.from!==l.to&&Object.hasOwn(hues,l.status)&&str(l.data,k==='links'?45:165)&&str(l.basis,640));
      if(l.status!=='hypothesis'&&!norm(source).includes(norm(l.basis)))fail('Цитата связи не найдена в исходных данных.');
      const key=JSON.stringify([l.from,l.to,norm(l.data)]);
      if(seen.has(key))return false;
      seen.add(key);return true;
    });
  }
  check(reachable([a.nodes[0].id],a.links.flatMap(l=>[[l.from,l.to],[l.to,l.from]])).size===nodes.size);
  for(const p of a.processes){
    check(str(p?.name,90)&&items(p.steps,18)&&p.steps.length>=2);
    const steps=index(p.steps),pairs=[],ends=[];
    for(const s of p.steps){
      check(str(s.role,36)&&str(s.action,76)&&items(s.next,2));
      if(!s.next.length)ends.push(s.id);
      for(const b of s.next){
        check(steps.has(b?.to)&&typeof b.when==='string'&&b.when.length<=24&&(s.next.length<2||b.when.trim()));
        pairs.push([s.id,b.to]);
      }
    }
    if(reachable([p.steps[0].id],pairs).size!==steps.size||reachable(ends,pairs.map(([a,b])=>[b,a])).size!==steps.size)
      fail('У процесса есть недостижимый шаг или ветка без результата.');
  }
  return a;
}

async function generate(source,call){
  const messages=[{role:'system',text:prompt},{role:'user',text:source}];
  for(let i=0;i<2;i++){
    const answer=await call(messages);
    let parsed;
    try{parsed=parse(answer,source);}
    catch(e){
      if(i||e.status!==422)throw e;
      messages[0].text+=' Исправь предыдущую ошибку. '+e.message+' Проверь идентификаторы, длины полей, цитаты, достижимость и завершение всех ветвей.';
      await new Promise(resolve=>setTimeout(resolve,1100));
      continue;
    }
    return render(parsed);
  }
}

const escape=t=>String(t).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\n','&#10;');
const line=(status)=>'strokeColor='+hues[status]+';strokeWidth=2;'+(status==='hypothesis'?'dashed=1;':'');
const legend='Без метки — требование или факт       ◇  Предложение       ?  Гипотеза, требует проверки';
function page(name,title,width){
  let serial=1,cells='';
  function box(t,x,y,w,h,bg='none',style=''){
    const id=++serial;
    cells+='<mxCell id="'+id+'" parent="1" vertex="1" value="'+escape(t)+'" style="rounded=1;arcSize=12;whiteSpace=wrap;fontFamily=Arial;fontSize=17;spacing=7;strokeColor=none;fillColor='+bg+';fontColor='+ink+';'+style+'"><mxGeometry as="geometry" x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'"/></mxCell>';
    return id;
  }
  function edge(a,b,status,points=[],label='',style='',offset){
    const pt=(p,as='')=>'<mxPoint x="'+p.x+'" y="'+p.y+'" '+as+'/>';
    cells+='<mxCell id="'+(++serial)+'" parent="1" edge="1" source="'+a+'" target="'+b+'" value="'+escape(label)+'" style="noEdgeStyle=1;rounded=1;endArrow=block;endFill=1;fontFamily=Arial;fontSize=15;labelBackgroundColor=#ffffff;fontColor='+hues[status]+';'+line(status)+style+'"><mxGeometry relative="1" as="geometry">'+(points.length?'<Array as="points">'+points.map(p=>pt(p)).join('')+'</Array>':'')+(offset?pt(offset,'as="offset"'):'')+'</mxGeometry></mxCell>';
  }
  box(title,0,0,width,66,'#12324a','align=left;spacingLeft=16;fontColor=#ffffff;fontStyle=1;fontSize=22;');
  function finish(y){
    box(legend,0,y+12,width,46,'#f1f5f8','fontSize=15;');
    return '<diagram name="'+escape(name)+'"><mxGraphModel pageWidth="'+(width+40)+'" pageHeight="'+(y+90)+'"><root><mxCell id="0"/><mxCell id="1" parent="0"/>'+cells+'</root></mxGraphModel></diagram>';
  }
  return {box,edge,finish};
}

function midpoint(points){
  const length=points.slice(1).map((p,i)=>Math.hypot(p.x-points[i].x,p.y-points[i].y));
  let d=length.reduce((a,b)=>a+b,0)/2;
  for(const [i,l] of length.entries()){
    if(d<=l&&l)return {x:points[i].x+(points[i+1].x-points[i].x)*d/l,y:points[i].y+(points[i+1].y-points[i].y)*d/l};
    d-=l;
  }
  return points[0];
}

function labelFor(l){
  const words=l.data.split(/\s+/);
  const lines=[''];
  for(const w of words){
    if(lines.at(-1)&&lines.at(-1).length+w.length>18)lines.push('');
    lines[lines.length-1]=(lines.at(-1)+' '+w).trim();
  }
  lines[lines.length-1]+=suffix[l.status];
  return {text:lines.join('\n'),width:Math.max(66,...lines.map(t=>t.length*9+12)),height:lines.length*19+6};
}
async function overview(a){
  // Separate numerical IDs isolate the layout engine from model-provided names.
  const ids=new Map(a.nodes.map((n,i)=>[n.id,'v'+i]));
  const layout=direction=>elk.layout({
    id:'root',layoutOptions:{'elk.algorithm':'layered','elk.direction':direction,'elk.edgeRouting':'ORTHOGONAL',
      'elk.spacing.nodeNode':'45','elk.layered.spacing.nodeNodeBetweenLayers':'60','elk.spacing.edgeNode':'24',
      'elk.layered.spacing.edgeEdgeBetweenLayers':'28','elk.spacing.edgeEdge':'26'},
    children:a.nodes.map(n=>({id:ids.get(n.id),width:210,height:n.name.length>31?108:82})),
    edges:a.links.map((l,i)=>({id:'e'+i,sources:[ids.get(l.from)],targets:[ids.get(l.to)],
      labels:[labelFor(l)]}))
  });
  const choices=await Promise.all(['RIGHT','DOWN'].map(layout));
  function clear(g){
    const hits=(a,b)=>a.x<b.x+b.width && a.x+a.width>b.x && a.y<b.y+b.height && a.y+a.height>b.y;
    const boxes=[...g.children,...g.edges.flatMap(e=>e.labels)];
    if(boxes.some((r,i)=>boxes.slice(i+1).some(t=>hits(r,t))))return false;
    return g.edges.every(e=>{
      const s=e.sections[0],pts=[s.startPoint,...s.bendPoints||[],s.endPoint];
      return pts.slice(1).every((p,i)=>{
        const q=pts[i],segment={x:Math.min(p.x,q.x),y:Math.min(p.y,q.y),width:Math.abs(p.x-q.x),height:Math.abs(p.y-q.y)};
        return !g.children.some(v=>hits(v,segment));
      });
    });
  }
  const size=g=>Math.max(g.width/2.1,g.height+200);
  const g=choices.filter(clear).sort((a,b)=>size(a)-size(b))[0];
  if(!g)fail('Не удалось разместить все связи. Уточните границы обзора.');
  const width=Math.max(1000,g.width+48),dx=(width-g.width)/2,dy=150;
  const p=page('Архитектура',a.title,width),nodes=new Map();
  p.box(a.goal,0,72,width,66,'#e0f5ef','fontColor='+green+';fontSize=19;fontStyle=1;');
  for(const v of g.children){
    const n=a.nodes[+v.id.slice(1)];
    const id=p.box(n.name+suffix[n.status],v.x+dx,v.y+dy,v.width,v.height,fills[n.type],
      line(n.status)+'fontStyle=1;'+(n.type==='store'?'shape=cylinder;size=0.15;':n.type==='person'?'arcSize=60;':''));
    nodes.set(v.id,{...v,cell:id});
  }
  for(const e of g.edges){
    const l=a.links[+e.id.slice(1)],s=e.sections[0],label=e.labels[0];
    const start=nodes.get(e.sources[0]),end=nodes.get(e.targets[0]);
    const bends=s.bendPoints||[],mid=midpoint([s.startPoint,...bends,s.endPoint]);
    const anchor=(prefix,v,t)=>prefix+'X='+(t.x-v.x)/v.width+';'+prefix+'Y='+(t.y-v.y)/v.height+';'+prefix+'Perimeter=0;';
    p.edge(start.cell,end.cell,l.status,bends.map(b=>({x:b.x+dx,y:b.y+dy})),label.text,
      anchor('exit',start,s.startPoint)+anchor('entry',end,s.endPoint),
      {x:label.x+label.width/2-mid.x,y:label.y+label.height/2-mid.y});
  }
  return p.finish(g.height+dy);
}

function processPage(process,i){
  const roles=[...new Set(process.steps.map(s=>s.role))];
  const lane=Math.max(300,Math.ceil(990/roles.length));
  const jumps=process.steps.flatMap((s,i)=>s.next.filter(b=>b.to!==process.steps[i+1]?.id));
  const width=roles.length*lane+ (jumps.length?80+36*jumps.length:0);
  const p=page('Процесс '+(i+1),process.name,width),cells=new Map();
  const heights=process.steps.map(s=>s.next.length===2?164:90);
  const height=heights.reduce((n,h)=>n+h+60,0);
  roles.forEach((role,j)=>{
    p.box('',j*lane,79,lane-6,height+54,j%2?'#f4f7fa':'#eef4f7','connectable=0;');
    p.box(role,j*lane,79,lane-6,58,'#dae9ef','fontStyle=1;');
  });
  let top=166;
  for(const [j,s] of process.steps.entries()){
    const x=roles.indexOf(s.role)*lane+(lane-6)/2,h=heights[j],decision=s.next.length===2;
    const type=decision?'shape=rhombus;spacing=0;labelWidth=153;fontSize=15;':
      !s.next.length||!j?'arcSize=75;fontStyle=1;':'';
    const id=p.box(s.action+suffix[s.status],x-136,top,272,h,decision?'#fff1c8':!s.next.length?'#cff2e4':'#ffffff',line(s.status)+type);
    cells.set(s.id,{id,x,top,h});
    top+=h+60;
  }
  let side=roles.length*lane+26;
  for(const [j,s] of process.steps.entries()){
    const a=cells.get(s.id);
    for(const b of s.next){
      const t=cells.get(b.to),y=a.top+a.h+24;
      let points=[{x:a.x,y},{x:t.x,y}];
      if(b.to!==process.steps[j+1]?.id){
        points=[{x:a.x,y:y-10},{x:side,y:y-10},{x:side,y:t.top-15},{x:t.x,y:t.top-15}];
        side+=36;
      }
      p.edge(a.id,t.id,s.status,points,b.when,'exitX=0.5;exitY=1;entryX=0.5;entryY=0;');
    }
  }
  return p.finish(top);
}

async function render(a){
  const pages=[await overview(a),...a.processes.map(processPage)];
  const nodes=new Map(a.nodes.map(n=>[n.id,n.name]));
  for(let i=0;i<a.integrations.length;i+=7){
    const p=page(i?'Интеграции · '+(1+i/7):'Интеграции','Обмен данными',1160);
    let y=90;
    for(const l of a.integrations.slice(i,i+7)){
      const left=p.box(nodes.get(l.from),0,y,235,118,'#edf2f7','fontStyle=1;');
      const middle=p.box(l.data+suffix[l.status],290,y,580,118,'#f5f8fc',line(l.status));
      const right=p.box(nodes.get(l.to),925,y,235,118,'#dbf2ed','fontStyle=1;');
      p.edge(left,middle,l.status);p.edge(middle,right,l.status);y+=136;
    }
    pages.push(p.finish(y));
  }
  const topics=[['mvp','Первая версия','#dbf2ed'],['limits','Ограничения','#edf2f7'],['questions','Уточнить','#fff2d6'],['future','В перспективе','#eeeafe']];
  const rows=topics.flatMap(([k,label,color])=>a[k].map(text=>({text,label,color})));
  for(let i=0;i<rows.length;i+=9){
    const p=page(i?'MVP · '+(1+i/9):'MVP и вопросы','Границы решения',1120);
    let y=84;
    for(const r of rows.slice(i,i+9)){
      p.box(r.label,0,y,210,90,r.color,'fontStyle=1;');
      p.box(r.text,220,y,900,90,'#f6f9fa','align=left;spacingLeft=12;');
      y+=100;
    }
    pages.push(p.finish(y));
  }
  return '<mxfile>'+pages.map((p,i)=>p.replace('<diagram ','<diagram id="p'+i+'" ')).join('')+'</mxfile>';
}
module.exports={generate,parse,render};
