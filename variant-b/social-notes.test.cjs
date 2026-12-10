const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('./leads-model.js');

const example = `https://t.me/godograf_lobnya (канал «УЦ Годограф Лобня»)
https://vk.com/uc_godograf (группы ВК по филиалам, поиск: «Уц Годограф»)
https://yandex.ru/maps/213/moscow/chain/godograf/190723293769/ (карточки филиалов на Яндексе)
https://uts-godograf.clients.site`;

test('Socials: lines with a link and a note in brackets (even with commas) are accepted; links are extracted without notes', () => {
  assert.deepEqual(L.socialLinks({socials: example}), [
    'https://t.me/godograf_lobnya',
    'https://vk.com/uc_godograf',
    'https://yandex.ru/maps/213/moscow/chain/godograf/190723293769',
    'https://uts-godograf.clients.site',
  ]);
  const lines = L.socialLines({socials: example});
  assert.equal(lines.length, 4);
  assert.equal(lines[1].note, '(группы ВК по филиалам, поиск: «Уц Годограф»)');
});

test('Socials: empty lines are ignored; several links in one line separated by comma, semicolon or space still work', () => {
  assert.deepEqual(L.socialLinks({socials: '\nhttps://t.me/a\n\n  \nhttps://vk.com/b\n'}), ['https://t.me/a', 'https://vk.com/b']);
  assert.deepEqual(L.socialLinks({socials: 'https://t.me/a; https://vk.com/b'}), ['https://t.me/a', 'https://vk.com/b']);
  assert.deepEqual(L.socialLinks({socials: 'vk.com/a, t.me/b'}), ['https://vk.com/a', 'https://t.me/b']);
});

test('Socials: commas inside a URL are kept; brackets around a link are not part of it', () => {
  assert.deepEqual(L.socialLinks({socials: 'https://example.com/a,b'}), ['https://example.com/a,b']);
  assert.deepEqual(L.socialLinks({socials: '(https://t.me/abc)'}), ['https://t.me/abc']);
});

test('Socials: error only for a line without any link, and it quotes the whole line', () => {
  assert.throws(() => L.socialLinks({socials: 'группы ВК, поиск: «Уц Годограф»'}), e => e.message === 'В строке нет ссылки: группы ВК, поиск: «Уц Годограф»');
  assert.throws(() => L.socialLinks({socials: example + '\nпозвонить менеджеру, спросить про КП'}), /В строке нет ссылки: позвонить менеджеру, спросить про КП/);
  assert.throws(() => L.socialLinks({socials: 'javascript:alert(1)'}));
  assert.throws(() => L.socialLinks({socials: 'https://vk.com/'}));
});

test('Socials: handles and WhatsApp numbers in their own columns still work', () => {
  assert.deepEqual(L.socialLinks({telegram: '@demo'}), ['https://t.me/demo']);
  assert.deepEqual(L.socialLinks({whatsapp: '+7 999 123-45-67'}), ['https://wa.me/79991234567']);
});

test('Socials: client form keeps the entered text with notes instead of replacing it with bare links', () => {
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert.doesNotMatch(app, /v\.socials=profiles\.join/);
  assert.match(app, /const profiles=LeadModel\.socialLinks\(v\);v\.socials=String\(v\.socials\|\|''\)/);
});
