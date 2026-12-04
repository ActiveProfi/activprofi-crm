const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {start} = require('./app.cjs');

function request(port, method, pathname, {body, headers} = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(body);
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      method,
      headers: {
        ...(data ? {'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': data.length} : {}),
        ...(headers || {}),
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks)}));
    });
    req.on('error', reject);
    req.end(data || undefined);
  });
}

function jpegSize(buf) {
  let offset = 2;
  while (offset + 8 < buf.length) {
    if (buf[offset] !== 0xff) break;
    const marker = buf[offset + 1];
    const length = buf.readUInt16BE(offset + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return {height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7)};
    offset += 2 + length;
  }
  return null;
}

test('login forms post to the page, a stray post comes back home, and static files answer with an etag', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-login-'));
  const app = await start({
    host: '127.0.0.1',
    port: 0,
    databasePath: path.join(dir, 'crm.sqlite'),
    seedDemo: false,
    adminLogin: 'admin',
    adminPassword: 'admin-pass-1',
    adminName: 'Админ',
    sessionDays: 2,
    cookieSecure: false,
    telegramMock: true,
    telegramPoll: false,
  });
  try {
    const page = await request(app.port, 'GET', '/');
    const html = page.buf.toString('utf8');
    assert.equal(page.status, 200);
    assert.match(page.headers['cache-control'], /no-store/);
    assert.match(html, /<form id="login-form"[^>]*method="post"[^>]*action="\/"/);
    assert.match(html, /<form id="password-form"[^>]*method="post"[^>]*action="\/"/);
    assert.match(html, /id="login-form"[\s\S]*<button[^>]*type="submit"[^>]*disabled>Загрузка…<\/button>/);
    assert.match(html, /id="password-form"[\s\S]*<button[^>]*type="submit"[^>]*disabled>Загрузка…<\/button>/);
    assert.match(html, /history\.replaceState/);

    const posted = await request(app.port, 'POST', '/', {body: 'login=admin&password=secret-value&current=old&again=new'});
    assert.equal(posted.status, 303);
    assert.equal(posted.headers.location, '/');
    assert.equal(posted.headers['set-cookie'], undefined);
    assert.equal(posted.buf.length, 0);
    const elsewhere = await request(app.port, 'POST', '/clients?login=admin&password=secret-value', {body: 'password=secret-value'});
    assert.equal(elsewhere.status, 303);
    assert.equal(elsewhere.headers.location, '/');
    assert.equal(elsewhere.buf.toString('utf8').includes('secret-value'), false);

    const css = await request(app.port, 'GET', '/style.css');
    assert.equal(css.status, 200);
    assert.ok(css.headers.etag);
    assert.match(css.headers['cache-control'], /no-cache/);
    assert.equal(/no-store/.test(css.headers['cache-control'] || ''), false);
    const fresh = await request(app.port, 'GET', '/style.css', {headers: {'If-None-Match': css.headers.etag}});
    assert.equal(fresh.status, 304);
    assert.equal(fresh.buf.length, 0);
    assert.equal(fresh.headers.etag, css.headers.etag);
    const stale = await request(app.port, 'GET', '/style.css', {headers: {'If-None-Match': '"not-the-file"'}});
    assert.equal(stale.status, 200);
    assert.ok(stale.buf.length > 0);

    const logo = fs.readFileSync(path.join(__dirname, '..', 'variant-b', 'assets', 'studio-logo.png'));
    const size = jpegSize(logo);
    assert.ok(logo.length >= 10 * 1024 && logo.length <= 20 * 1024);
    assert.equal(size.width, 256);
    assert.equal(size.height, 256);
  } finally {
    await app.close();
  }
});
