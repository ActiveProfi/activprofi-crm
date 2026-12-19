const {start} = require('./app.cjs');

const runtime = require('./runtime.cjs');
async function launch() {
  if (!process.argv.includes('--existing') && !runtime.previous()) return start();
  const cfg = require('./update.cjs').existingConfig();
  await runtime.stopped(cfg);
  const instance = require('node:crypto').randomUUID();
  const state = runtime.fingerprint(cfg);
  const app = await start({existingOnly:true, instance});
  runtime.save({...state, instance, pid:process.pid, host:cfg.host, port:app.port});
  return app;
}

launch().then(({url, exposure}) => {
  console.log('АктивПрофи CRM: ' + url);
  if (exposure?.publicBind) console.log('CRM слушает не только этот компьютер. Открывайте её через HTTPS-прокси. Порт программы в интернет напрямую не открывайте.');
  else console.log('Сервер слушает только этот компьютер. Удалённому менеджеру нужен сервер с HTTPS.');
}).catch(error => {
  console.error(error.message || error);
  process.exit(1);
});
