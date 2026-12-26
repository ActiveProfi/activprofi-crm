const fs = require('node:fs');
const path = require('node:path');

// Подхватывает .env, но не затирает переменные, которые уже заданы в системе.
function loadEnv(file = path.resolve(process.cwd(), '.env'), target = process.env) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index < 1) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (target[key] === undefined) target[key] = value;
  }
}

function recordingRetentionDays(value) {
  const raw = String(value ?? '').trim();
  return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : 30;
}

function config() {
  loadEnv();
  return {
    teamDemo: process.env.TEAM_DEMO==='1' && process.env.HOST==='127.0.0.1' && !process.env.TELEMOST_OAUTH_TOKEN,
    teamAi: process.env.TEAM_AI==='1',
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT || 3212),
    databasePath: process.env.DATABASE_PATH || path.resolve(process.cwd(), 'data', 'crm.sqlite'),
    sessionDays: Math.min(90, Math.max(1, Number(process.env.SESSION_DAYS || 14))),
    cookieSecure: process.env.COOKIE_SECURE === '1',
    trustProxy: process.env.TRUST_PROXY === '1',
    adminLogin: process.env.ADMIN_LOGIN || '',
    adminPassword: process.env.ADMIN_PASSWORD || '',
    adminName: process.env.ADMIN_NAME || 'Администратор',
    seedDemo: process.env.SEED_DEMO === '1',
    seedPassword: process.env.SEED_PASSWORD || '',
    integrationPipelineId: process.env.INTEGRATION_PIPELINE_ID || '',
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
    telegramMock: process.env.TELEGRAM_MOCK === '1',
    telegramMockSeed: process.env.TELEGRAM_MOCK_SEED === '1',
    smtp: {
      host: process.env.SMTP_HOST || '',
      port: process.env.SMTP_PORT || '',
      secure: process.env.SMTP_SECURE || '',
      user: process.env.SMTP_USER || '',
      pass: process.env.SMTP_PASS || '',
      from: process.env.SMTP_FROM || '',
      fromName: process.env.SMTP_FROM_NAME || '',
    },
    ycApiKey: process.env.YC_API_KEY || '',
    ycFolderId: process.env.YC_FOLDER_ID || '',
    ycModel: process.env.YC_MODEL || '',
    sipuniUser: process.env.SIPUNI_USER || '',
    sipuniSecret: process.env.SIPUNI_SECRET || '',
    sipuniWebhookToken: process.env.SIPUNI_WEBHOOK_TOKEN || '',
    sipuniMock: process.env.SIPUNI_MOCK === '1',
    // Яндекс Телемост: OAuth-токен с правом telemost-api:conferences.create. Пусто — ссылку на встречу вставляют вручную.
    telemostToken: (process.env.TELEMOST_OAUTH_TOKEN || '').trim(),
    telemostAiProvider: (process.env.TELEMOST_AI_PROVIDER ?? 'yandex').trim().toLowerCase(),
    vseGptApiKey: (process.env.VSEGPT_API_KEY || '').trim(),
    diagramModel: (process.env.CRM06_MODEL || 'openai/gpt-6.2-sol-high').trim(),
    vseGptModel: (process.env.VSEGPT_MODEL ?? 'openai/gpt-6-luna-thinking-high').trim(),
    vseGptBaseUrl: (process.env.VSEGPT_BASE_URL ?? 'https://api.vsegpt.ru/v1').trim().replace(/\/$/, ''),
    telemostRecordingRetentionDays: recordingRetentionDays(process.env.TELEMOST_RECORDING_RETENTION_DAYS),
    telemostCohosts: process.env.TELEMOST_COHOSTS_JSON || '',
    // Приём писем клиентов по IMAP. Без IMAP_HOST приём выключен. Логин и пароль по умолчанию — как у SMTP.
    radist: {
      apiKey: (process.env.RADIST_API_KEY || '').trim(),
      companyId: (process.env.RADIST_COMPANY_ID || '').trim(),
      webhookSecret: (process.env.RADIST_WEBHOOK_SECRET || '').trim(),
      apiBase: (process.env.RADIST_API_BASE || 'https://api.radist.online/v2').trim().replace(/\/$/, ''),
      publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, ''),
    },
    imapEnv: {
      IMAP_HOST: process.env.IMAP_HOST || '',
      IMAP_PORT: process.env.IMAP_PORT || '',
      IMAP_SECURE: process.env.IMAP_SECURE || '',
      IMAP_USER: process.env.IMAP_USER || '',
      IMAP_PASS: process.env.IMAP_PASS || '',
      IMAP_MAILBOX: process.env.IMAP_MAILBOX || '',
      IMAP_POLL_SECONDS: process.env.IMAP_POLL_SECONDS || '',
      SMTP_USER: process.env.SMTP_USER || '',
      SMTP_PASS: process.env.SMTP_PASS || '',
    },
  };
}

module.exports = {loadEnv, config, recordingRetentionDays};
