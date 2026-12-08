const zlib = require('node:zlib');
const {spawn} = require('node:child_process');


function materialBytes(material) {
  if (Buffer.isBuffer(material?.bytes)) return material.bytes;
  const data = String(material?.data || '');
  const comma = data.indexOf(',');
  if (data.startsWith('data:') && comma >= 0) return Buffer.from(data.slice(comma + 1), 'base64');
  if (data) return Buffer.from(data, 'base64');
  return Buffer.from(String(material?.text || ''), 'utf8');
}

function unzipEntry(buf, wanted) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('не zip');
  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && pos + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const size = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const local = buf.readUInt32LE(pos + 42);
    const name = buf.slice(pos + 46, pos + 46 + nameLen).toString('utf8');
    if (name === wanted) {
      if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('битый zip');
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.slice(start, start + size);
      if (method === 0) return raw;
      if (method === 8) return zlib.inflateRawSync(raw, {maxOutputLength: 20 * 1024 * 1024});
      throw new Error('неизвестное сжатие');
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function xmlText(xml) {
  return String(xml)
    .replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<\/si>/g, '\n').replace(/<\/w:tc>/g, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&amp;/g, '&');
}

function pdfText(bytes, timeoutMs = 20000) {
  return new Promise(resolve => {
    let child;
    try { child = spawn('pdftotext', ['-q', '-enc', 'UTF-8', '-', '-'], {stdio: ['pipe', 'pipe', 'ignore']}); }
    catch { resolve({text: '', problem: 'на сервере нет pdftotext'}); return; }
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', error => { clearTimeout(timer); resolve({text: '', problem: error.code === 'ENOENT' ? 'на сервере нет pdftotext' : 'PDF не прочитался'}); });
    child.stdout.on('data', chunk => { size += chunk.length; if (size < 4 * 1024 * 1024) chunks.push(chunk); });
    child.on('close', code => {
      clearTimeout(timer);
      const text = Buffer.concat(chunks).toString('utf8');
      resolve(text.trim() ? {text} : {text: '', problem: code === 0 ? 'в PDF нет текстового слоя (скан?)' : 'PDF не прочитался'});
    });
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}

async function documentText(material, options = {}) {
  if (!material) return {text: '', problem: 'файл не загружен'};
  const name = String(material.name || '');
  const ext = (name.split('.').pop() || '').toLowerCase();
  let bytes;
  try { bytes = materialBytes(material); } catch { return {text: '', problem: 'файл повреждён'}; }
  try {
    if (ext === 'txt' || ext === 'csv' || ext === 'md') return {text: bytes.toString('utf8')};
    if (ext === 'docx') {
      const xml = unzipEntry(bytes, 'word/document.xml');
      return xml ? {text: xmlText(xml.toString('utf8'))} : {text: '', problem: 'в docx нет текста'};
    }
    if (ext === 'xlsx') {
      const xml = unzipEntry(bytes, 'xl/sharedStrings.xml');
      return xml ? {text: xmlText(xml.toString('utf8'))} : {text: '', problem: 'в xlsx нет текста'};
    }
    if (ext === 'pdf') return await (options.pdfText || pdfText)(bytes);
  } catch {
    return {text: '', problem: 'не удалось прочитать файл'};
  }
  return {text: '', problem: 'формат ' + (ext || 'без расширения') + ' агент не читает (нужен pdf, docx или txt)'};
}

module.exports = {documentText, unzipEntry, materialBytes, xmlText};
