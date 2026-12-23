async function diagramXML(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.doctype || doc.documentElement.nodeName !== 'mxfile') throw Error('Выберите документ .drawio');
  let remaining = 2097152;
  for (const page of doc.querySelectorAll('diagram')) {
    if (page.firstElementChild) continue;
    const bytes = Uint8Array.from(atob(page.textContent.trim()), c => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    let raw = '';
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      remaining -= value.length;
      if (remaining < 0) { await reader.cancel(); throw Error('Превышен размер XML'); }
      raw += new TextDecoder().decode(value);
    }
    const graph = new DOMParser().parseFromString(decodeURIComponent(raw), 'application/xml');
    page.replaceChildren(graph.documentElement);
  }
  return new XMLSerializer().serializeToString(doc);
}

// Use the drawing's heading for legacy numbered pages without rewriting the document.
function diagramTab(page,index,used){
  const name=page.getAttribute('name')||'Лист '+(index+1);
  if(!/^Процесс\s+\d+$/i.test(name))return {label:name,title:name};
  const heading=page.querySelector('mxCell[vertex="1"][value]')?.getAttribute('value');
  const title=heading?.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim()||name;
  const short=title.replace(/^(Предлагаемое|Текущее)\s+/i,'')
    .replace(/^От (.+?)(ния|тия) (.+?) до (.+)$/i, (_,base,end,obj)=>base+end.slice(0,-1)+'е '+obj)
    .split(/\s+—\s+|:\s+|\s+через предлагаемый\s+/)[0];
  const words=short.split(' ');
  let label=words.shift();
  while(words.length&&label.length+words[0].length<32)label+=' '+words.shift();
  if(words.length)label=label.replace(/\s+(до|от|в|на|с|по|при|из|и|для|через|без)$/i,'')+'…';
  label=label.charAt(0).toUpperCase()+label.slice(1);
  if(used.has(label))label=title;
  used.add(label);
  return {label,title};
}

function mountDiagram(form, dialog, id, data, field, api) {
  let analysisVersion=data.version;
  const root = document.createElement('section');
  root.className = 'diagram';
  form.querySelector('.mt-content').append(root);
  const lifecycle = new AbortController();
  const url = '/api/telemost/' + encodeURIComponent(id) + '/diagram';
  let state, preview, screen, reader, pages, editor, busy = false;
  const post = body => api(url,{method:'POST',body,signal:lifecycle.signal});
  const message = (text,error=false) => {
    const p=root.querySelector('p');
    p.setAttribute('role',error?'alert':'status');
    p.textContent=text;
  };
  function button(parent,text,action){
    const b=document.createElement('button');
    b.type='button'; b.className='btn'; b.textContent=text;
    b.onclick=async()=>{
      if(busy)return;
      try{await action();}catch(e){message(e.message,true);}
    };
    parent.append(b);
    return b;
  }
  function frame(src){
    const el=document.createElement('iframe');
    el.title='Архитектура решения';
    el.setAttribute('sandbox','allow-scripts allow-modals');
    el.src=src;
    return el;
  }
  let lastCopy, backup=Promise.resolve(), backupTimer, startXML, pageIndex=0, context='';
  function sendPage(target){
    const interactive=target===reader;
    const xml=new XMLSerializer().serializeToString(pages[interactive?pageIndex:0].firstElementChild);
    target.contentWindow.postMessage({xml,interactive},'*');
  }
  function openViewer(){
    if(screen)return;
    pageIndex=0;
    screen=document.createElement('dialog');
    screen.className='diagram-reader';
    screen.setAttribute('aria-label','Просмотр схемы');
    screen.innerHTML='<div class="reader-bar"><nav></nav><div></div></div>';
    const nav=screen.querySelector('nav'),tools=screen.querySelector('.reader-bar div');
    reader=frame('/drawio/view.html');
    const used=new Set();
    pages.forEach((page,i)=>{
      const tab=diagramTab(page,i,used);
      const b=button(nav,tab.label,()=>{
        pageIndex=i;
        for(const item of nav.children)item.setAttribute('aria-pressed',String(item===b));
        sendPage(reader);
      });
      b.title=tab.title;
      b.setAttribute('aria-pressed',String(i===0));
    });
    for(const [label,command,title] of [['−','out','Уменьшить'],['+','in','Увеличить'],['Вписать','fit','Показать весь лист']]){
      button(tools,label,()=>reader.contentWindow.postMessage({command},'*')).title=title;
    }
    button(tools,'Закрыть',()=>screen.close());
    screen.append(reader);
    screen.onclose=()=>{screen.remove();screen=reader=null;};
    document.body.append(screen);
    screen.showModal();
  }
  function download(source=state.xml){
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([source],{type:'application/octet-stream'}));
    a.download='architecture-v'+state.selected+'.drawio';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }
  function base(){
    return {latest:state.versions[0]?.version||0,version:state.selected};
  }
  async function run(body){
    if(busy)throw Error('Дождитесь сохранения');
    busy=true;
    root.querySelectorAll('select,button').forEach(el=>el.disabled=true);
    message(body.action==='generate'?'Формируем архитектуру…':'Загрузка…');
    try{
      state=await post(body);
      draw();
    }catch(e){
      if(state)draw();
      message(e.message,true);
      throw e;
    }finally{busy=false;}
  }
  function edit(source=state.xml){
    startXML=source;
    lastCopy=source;
    const queue=raw=>{
      const version=state.selected;
      backup=backup.then(async()=>{
        const xml=await diagramXML(raw);
        await post({action:'backup',xml,version});
        if(editor&&version===state.selected&&!state.recoverable.includes(version))state.recoverable.push(version);
      }).catch(()=>{if(editor)editor.querySelector('span').textContent='Копия не создана. Скачайте правки перед выходом.';});
    };
    if(document.fullscreenElement)document.exitFullscreen();
    editor=document.createElement('dialog');
    editor.className='diagram-edit';
    editor.innerHTML='<header><span>Draw.io · сохраняйте изменения через Ctrl+S</span></header>';
    const win=frame('/drawio/index.html?embed=1&proto=json&spin=1&lang=ru&offline=1&libraries=0&noSaveBtn=0');
    editor.append(win);
    editor.queue=queue;
    button(editor.querySelector('header'),'Скачать копию',()=>download(lastCopy));
    document.body.append(editor);
    const close=()=>{if(!busy&&confirm('Закрыть редактор? Несохранённые изменения будут потеряны.'))editor.close();};
    button(editor.querySelector('header'),'Закрыть',close);
    editor.oncancel=e=>{e.preventDefault();close();};
    editor.onclose=async()=>{
      if(backupTimer){clearTimeout(backupTimer);backupTimer=null;queue(lastCopy);}
      editor.remove();editor=null;
      await backup;
      if(!busy&&!lifecycle.signal.aborted)run({version:state.selected}).catch(()=>{});
    };
    editor.showModal();
  }
  window.addEventListener('message',async e=>{
    if(e.origin!=='null'||!e.source)return;
    if(e.source===preview?.contentWindow||e.source===reader?.contentWindow){
      if(e.data==='viewer-ready')sendPage(e.source===reader?.contentWindow?reader:preview);
      if(e.data==='viewer-error'){screen?.close();message('Не удалось показать лист. Скачайте документ для проверки.',true);}
      return;
    }
    if(e.source!==editor?.querySelector('iframe').contentWindow)return;
    let m;
    try{m=JSON.parse(e.data);}catch{return;}
    const send=payload=>e.source.postMessage(JSON.stringify(payload),'*');
    if(m.event==='init')send({action:'load',xml:startXML,autosave:1});
    if(m.event==='autosave'&&m.xml&&!busy){
      lastCopy=m.xml;
      clearTimeout(backupTimer);
      backupTimer=setTimeout(()=>{backupTimer=null;editor?.queue(lastCopy);},700);
    }
    if(m.event==='exit'&&!busy&&(!m.modified||confirm('Выйти без сохранения?')))editor.close();
    if(m.event!=='save'||busy)return;
    const note=editor.querySelector('span');
    try{
      note.textContent='Сохранение…';
      clearTimeout(backupTimer);backupTimer=null;lastCopy=m.xml;
      await backup;
      await run({...base(),action:'edit',xml:await diagramXML(m.xml)});
      note.textContent='Сохранено · v'+state.selected;
      send({action:'status',message:'Сохранено',modified:false});
      if(m.exit)editor.close();
    }catch(err){
      if(!editor)return;
      editor.queue(m.xml);
      note.textContent='Не сохранено. '+err.message+' Скачайте копию перед выходом.';
      send({action:'status',message:'Ошибка сохранения',modified:true});
    }
  },{signal:lifecycle.signal});
  dialog.addEventListener('close',()=>{screen?.close();clearTimeout(backupTimer);backupTimer=null;lastCopy=startXML=null;lifecycle.abort();editor?.close();},{once:true});

  function draw(){
    root.innerHTML='<header><strong>Архитектура решения</strong></header><p role="status"></p><footer></footer>';
    const head=root.querySelector('header'), foot=root.querySelector('footer');
    const {versions,selected,canEdit}=state;
    const current=versions.find(v=>v.version===selected);
    const labels={draft:'Черновик',review:'На согласовании',approved:'Согласована'};
    if(current){
      const list=document.createElement('select');
      list.setAttribute('aria-label','Версия схемы');
      for(const v of versions) list.add(new Option('v'+v.version+' · '+new Date(v.created).toLocaleDateString('ru'),v.version));
      list.value=selected;
      list.onchange=()=>run({version:Number(list.value)}).catch(()=>{});
      head.append(list);
      const status=document.createElement('select');
      status.setAttribute('aria-label','Статус схемы');
      for(const [key,label] of Object.entries(labels))status.add(new Option(label,key));
      status.value=current.status;
      status.disabled=!canEdit;
      status.onchange=()=>run({...base(),action:'status',previous:current.status,status:status.value}).catch(()=>{});
      head.append(status);
      const details=document.createElement('details');
      details.innerHTML='<summary>Сведения и история</summary>';
      const info=document.createElement('p');
      details.append(info);
      root.append(details);
      info.textContent=['Автор версии · '+current.author,current.model||({edit:'Draw.io',import:'Загруженный файл'}[current.origin]),new Date(current.created).toLocaleString('ru'),
        ...state.log.map(r=>new Date(r.changed).toLocaleString('ru')+' · '+r.actor+' · '+labels[r.previous]+' → '+labels[r.status])].filter(Boolean).join('\n');
      message(current.stale?'Анализ изменён после создания схемы.':'');
      button(head,'Открыть схему',openViewer);
      for(const version of state.recoverable){
        button(head,'Восстановить правки v'+version,async()=>{
          const copy=await post({action:'recover',version});
          await run({version});
          edit(copy.xml);
        });
        button(details,'Удалить копию v'+version,async()=>{
          if(confirm('Удалить временную копию?')){await post({action:'discard',version});await run({version:selected});}
        });
      }
      pages=new DOMParser().parseFromString(state.xml,'application/xml').querySelectorAll('diagram');
      const thumbnail=button(root,'',openViewer);
      thumbnail.className='diagram-thumbnail';
      thumbnail.setAttribute('aria-label','Открыть схему целиком');
      preview=frame('/drawio/view.html');
      preview.tabIndex=-1;
      thumbnail.append(preview);
      foot.before(thumbnail);
      button(foot,'Скачать .drawio',download);
      if(canEdit)button(foot,'Редактировать в Draw.io',edit);
    }else message(data.analysis?'Схема пока не создана.':'Для генерации сохраните анализ потребностей.');
    if(!canEdit)return;
    const extra=document.createElement('details');
    extra.innerHTML='<summary>Дополнить перед генерацией</summary><textarea maxlength="8000" rows="3" placeholder="Указания или выбранный фрагмент расшифровки. В исходный анализ не записывается."></textarea>';
    const input=extra.querySelector('textarea');
    input.value=context;input.oninput=()=>{context=input.value;};
    if(data.analysis)root.append(extra);
    if(data.analysis)button(foot,current?'Сформировать заново':'Сформировать схему',async()=>{
      if(data.version!==analysisVersion||field&&field.value!==data.analysis.replace(/\r\n/g,'\n'))throw Error('Сначала сохраните изменения анализа.');
      if(confirm('Передать сохранённый анализ этой встречи'+(context?' и введённое дополнение':'')+' в VseGPT ('+state.model+') для создания новой версии? Подтвердите, только если передача разрешена.'))
        await run({...base(),action:'generate',consent:true,analysisVersion,context});
    }).classList.add('primary');
    button(foot,'Загрузить .drawio',()=>{
      const f=document.createElement('input');
      f.type='file'; f.accept='.drawio,.xml';
      f.onchange=async()=>{
        try{
          const file=f.files[0];
          if(!file)return;
          if(file.size>2097152)throw Error('Лимит файла 2 МБ');
          await run({...base(),action:'import',xml:await diagramXML(await file.text())});
        }catch(e){message(e.message,true);}
      };
      f.click();
    });
  }
  root.innerHTML='<p></p>';
  run({}).catch(()=>{});
  return () => {
    analysisVersion=data.version;
    if(state && !busy) draw();
  };
}
