(function(root) {
  const MAX_BYTES = 15 * 1024 * 1024;
  const ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.txt,.csv,.rtf,.zip,.rar,.7z,.png,.jpg,.jpeg,.webp,.gif';

  function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '') + ' МБ';
    if (n >= 1024) return Math.round(n / 1024) + ' КБ';
    return n + ' Б';
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  }

  function pickerHtml(key = '') {
    return `<div class="cf-picker" data-cf-picker="${escapeHtml(key)}"><label class="btn cf-attach-btn">📎 Прикрепить файл<input type="file" class="cf-input" accept="${ACCEPT}" hidden></label><span class="cf-chip" hidden></span></div>`;
  }

  function renderAttachment(att) {
    if (!att || !att.id || !att.name) return '';
    const href = att.url || ('/api/chat-files/' + encodeURIComponent(att.id));
    const size = att.size ? ` <small>(${escapeHtml(formatSize(att.size))})</small>` : '';
    return `<div class="cf-attachment"><a class="cf-file-chip" href="${escapeHtml(href)}" download="${escapeHtml(att.name)}">📄 ${escapeHtml(att.name)}${size}</a></div>`;
  }

  function getFile(form) {
    const input = form?.querySelector('.cf-input');
    return input?.files?.[0] || null;
  }

  function clear(form) {
    const input = form?.querySelector('.cf-input');
    const chip = form?.querySelector('.cf-chip');
    if (input) input.value = '';
    if (chip) { chip.hidden = true; chip.innerHTML = ''; }
  }

  function readAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
      reader.readAsDataURL(file);
    });
  }

  async function upload(file, scope, refId) {
    if (!file) return null;
    if (file.size > MAX_BYTES) throw new Error('Файл больше 15 МБ');
    if (!file.size) throw new Error('Файл пустой');
    const dataBase64 = await readAsBase64(file);
    const response = await fetch('/api/chat-files', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {'Content-Type': 'application/json', 'X-Requested-With': 'ActivProfi'},
      body: JSON.stringify({
        scope,
        refId: String(refId || ''),
        name: file.name || 'file',
        mime: file.type || 'application/octet-stream',
        dataBase64,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Не удалось загрузить файл');
    return data;
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('change', event => {
      const input = event.target;
      if (!input.classList?.contains('cf-input')) return;
      const picker = input.closest('.cf-picker');
      const chip = picker?.querySelector('.cf-chip');
      const file = input.files?.[0];
      if (!file) {
        if (chip) { chip.hidden = true; chip.innerHTML = ''; }
        return;
      }
      if (file.size > MAX_BYTES) {
        input.value = '';
        if (chip) { chip.hidden = true; chip.innerHTML = ''; }
        if (typeof toast === 'function') toast('Файл больше 15 МБ');
        return;
      }
      if (chip) {
        chip.hidden = false;
        chip.innerHTML = `<span>📄 ${escapeHtml(file.name)} <small>(${escapeHtml(formatSize(file.size))})</small></span><button type="button" class="cf-clear" title="Убрать файл" aria-label="Убрать файл">×</button>`;
      }
    });

    document.addEventListener('click', event => {
      const btn = event.target.closest('.cf-clear');
      if (!btn) return;
      event.preventDefault();
      const picker = btn.closest('.cf-picker');
      const input = picker?.querySelector('.cf-input');
      const chip = picker?.querySelector('.cf-chip');
      if (input) input.value = '';
      if (chip) { chip.hidden = true; chip.innerHTML = ''; }
    });
  }

  const api = {MAX_BYTES, formatSize, pickerHtml, renderAttachment, getFile, clear, upload};
  if (typeof module !== 'undefined') module.exports = api;
  root.ChatFiles = api;
})(globalThis);
