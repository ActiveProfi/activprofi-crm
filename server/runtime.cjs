const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const {randomUUID, createHash} = require('node:crypto');

const receipt = '.crm-instance.json';
function previous() {
  return fs.existsSync(receipt) ? JSON.parse(fs.readFileSync(receipt, 'utf8')) : null;
}

function target(cfg) {
  const file = fs.realpathSync(cfg.databasePath);
  const stat = fs.statSync(file, {bigint:true});
  const identity = file + ':' + stat.dev + ':' + stat.ino;
  const last = previous();
  if (last && last.identity !== identity)
    throw new Error('Изменилась привязка БД. Сверьте DATABASE_PATH и файл по docs/UPDATE.md');
  return identity;
}

function save(state) {
  const tmp = receipt + '.' + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(state), {mode:0o600, flag:'wx'});
  fs.renameSync(tmp, receipt);
}

// Check both the configured endpoint and the last endpoint if the port changed.
async function stopped(cfg) {
  const last = previous();
  for (const endpoint of [cfg, ...(last?.port ? [last] : [])]) {
    const {host, port} = endpoint;
    if (!port) throw new Error('Для действующей CRM нужен постоянный PORT');
    await new Promise((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', e => reject(new Error('CRM не остановлена или порт недоступен: ' + host + ':' + port + ' ' + e.code)));
      probe.listen({host, port, exclusive:true}, () => probe.close(resolve));
    });
  }
}

function fingerprint(cfg) {
  const hash = createHash('sha256');
  const root = path.dirname(__dirname);
  for (const folder of ['server','variant-b']) {
    const dir = path.join(root, folder);
    for (const name of fs.readdirSync(dir, {recursive:true}).sort()) {
      if (!/\.(cjs|js|css|html|png|woff2|b64)$/i.test(name) || name.endsWith('.test.cjs')) continue;
      hash.update(name.replaceAll('\\','/')).update(fs.readFileSync(path.join(dir,name)));
    }
  }
  return {
    code:hash.digest('hex'),
    config:createHash('sha256').update(JSON.stringify(cfg)).update(fs.readFileSync('.env')).digest('hex'),
    identity:target(cfg)
  };
}

async function check() {
  const {existingConfig, checkReady} = require('./update.cjs');
  const cfg = existingConfig();
  const state = previous();
  if (!state?.instance) throw new Error('Нет подтверждённого запуска с --existing');
  const current = fingerprint(cfg);
  for (const key of Object.keys(current)) {
    if (state[key] !== current[key]) throw new Error('Отличается ' + key + '. Проверьте релиз, .env и перезапустите CRM');
  }
  const raw = new (require('node:sqlite').DatabaseSync)(cfg.databasePath, {readOnly:true});
  try { checkReady(require('./db.cjs').wrap(raw)); } finally { raw.close(); }
  const host = cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host === '::' ? '::1' : cfg.host;
  const url = 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + cfg.port;
  const res = await fetch(url + '/api/health', {redirect:'error', signal:AbortSignal.timeout(4000)});
  if (!res.ok || res.headers.get('x-crm-instance') !== state.instance || !(await res.json()).ok)
    throw new Error('На порту отвечает другой процесс CRM');
  console.log(url, 'PID', state.pid, 'код', state.code.slice(0,16), 'конфигурация совпадает, 018-team-recording-notice, БД', fs.realpathSync(cfg.databasePath));
}

if (require.main === module) check().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = {previous, target, save, stopped, fingerprint};
