// Synthetic fixtures only. No network calls.
function groups(created) {
  const key=created.slice(0,19).replace('T','_').replaceAll(':','');
  return {[key]:{audio:{created,path:'demo.mp3'},video:{created,path:'demo.webm'},
    summary:{text:'### План запуска\nСогласовали макет. Проверка формы до пятницы.'},
    transcript:{text:'00:00:01 Макет утверждён. Мария проверит форму до пятницы.\n00:00:05 Когда показываем результат?',
      segments:[{start_time_ms:1000,text:'Макет утверждён. Мария проверит форму до пятницы.'},
        {start_time_ms:5000,text:'Когда показываем результат?'}]}}};
}
function analyze() {
  return JSON.stringify({overview:[{text:'Обсудили макет и проверку формы',refs:[1]}],decisions:[{text:'Макет утверждён',refs:[1]}],
    tasks:[{text:'проверит форму',owner:'Мария',deadline:'до пятницы',refs:[1]}],
    risks:[],questions:[{text:'Когда показываем результат?',refs:[2]}]});
}
function file(media,range) {
  const data=require('node:fs').readFileSync(media==='audio'?'data/demo.mp3':'data/demo.webm');
  if(!range) return new Response(data);
  const [a,b]=range.slice(6).split('-');
  const start=a?Number(a):Math.max(0,data.length-Number(b));
  const end=a && b?Math.min(data.length-1,Number(b)):data.length-1;
  if(start>end) return new Response(null,{status:416,headers:{'content-range':'bytes */'+data.length}});
  return new Response(data.subarray(start,end+1),{status:206,headers:{'content-range':'bytes '+start+'-'+end+'/'+data.length}});
}
module.exports={groups,analyze,file};
