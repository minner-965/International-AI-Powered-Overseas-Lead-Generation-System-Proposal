// pm2 process list for a single Linux server without Docker (see runbooks/LINUX_SERVER.md).
// Mirrors compose.yaml: one web process and three pg-boss workers with the same queue
// allowlists and fixed settings. Values come from the .env file next to the repository
// (SIM_ENV_FILE overrides the path); the fixed settings below win, as compose's do.
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..');
const envFile = process.env.SIM_ENV_FILE || path.join(repoRoot, '.env');
const dataDir = process.env.SIM_DATA_DIR || '/var/lib/sim';
const searxngHome = process.env.SEARXNG_HOME || '/opt/searxng';

function readEnv(file) {
  const values = {};
  if (!fs.existsSync(file)) return values;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    values[match[1]] = value;
  }
  return values;
}

const base = readEnv(envFile);
const shared = {
  ...base,
  NODE_ENV: 'production',
  POSTGRES_HOST: base.POSTGRES_HOST || '127.0.0.1',
  DATA_EXCHANGE_STAGING_DIR: path.join(dataDir, 'phase7', 'staging'),
  DATA_EXCHANGE_EXPORT_DIR: path.join(dataDir, 'phase7', 'exports'),
  SEARCH_COST_USD_PER_QUERY_SEARXNG: '0'
};
const offSwitches = {
  OUTREACH_MANUAL_SEND_ONLY: 'true',
  GMAIL_API_ENABLED: 'false',
  GMAIL_INBOUND_SYNC_ENABLED: 'false',
  RESEND_USE_CASE: 'DISABLED'
};
const worker = (name, queues, extra = {}) => {
  const tmp = path.join(dataDir, 'tmp', name);
  fs.mkdirSync(tmp, { recursive: true });
  return {
  name,
  cwd: path.join(repoRoot, 'services', 'demo-dashboard'),
  script: 'src/server.js',
  max_memory_restart: '600M',
  env: {
    ...shared,
    PORT: '3000',
    HTTP_LISTEN_ENABLED: 'false',
    PGBOSS_PROCESS_JOBS: 'true',
    PGBOSS_QUEUE_ALLOWLIST: queues.join(','),
    // Each worker writes its readiness file to its own temp directory.
    TMPDIR: tmp,
    ...extra
  }
  };
};

module.exports = {
  apps: [
    {
      name: 'sim-web',
      cwd: path.join(repoRoot, 'services', 'demo-dashboard'),
      script: 'src/server.js',
      max_memory_restart: '800M',
      env: {
        ...shared,
        ...offSwitches,
        PORT: base.DASHBOARD_PORT || '3100',
        PGBOSS_PROCESS_JOBS: 'false',
        DPV_MANAGEMENT_API_TOKEN: '',
        DPV_MANAGEMENT_API_ACTOR: '',
        DPV_MANAGEMENT_API_ROLE: '',
        DPV_MANAGEMENT_TOKEN_BINDINGS: '',
        DPV_MANAGEMENT_CSRF_SECRET: ''
      }
    },
    worker('sim-category-worker', [
      'enrich-decision-makers', 'collect-category-buyer-evidence', 'classify-buyer-business-model',
      'calculate-category-procurement-match', 'calculate-product-opportunities', 'recalculate-cooperation-v3',
      'recalculate-business-opportunities', 'schedule-auto-evidence', 'discover-opportunity-evidence',
      'normalize-opportunity-category', 'refresh-category-scope-match', 'find-profile-buyer',
      'verify-profile-buyer-email', 'refresh-business-opportunity-v3', 'refresh-auto-evidence-exception',
      'execute-research-job'
    ]),
    worker('sim-outreach-worker', [
      'verify-outreach-contact', 'send-outreach-email', 'send-auto-first-touch', 'send-controlled-application-email',
      'controlled-application-inbound-sync', 'process-controlled-application-inbound', 'process-email-provider-event',
      'process-inbound-message', 'classify-inbound-reply', 'create-sales-followup', 'sync-outreach-to-crm',
      'inbound-email-sync', 'gmail-inbound-sync', 'reconcile-gmail-ambiguous-send', 'crm-followup-scan',
      'crm-followup-send', 'crm-outbox-dispatch'
    ], {
      ...offSwitches,
      PGBOSS_ENABLED: 'true',
      OUTREACH_ENABLED: 'false',
      OUTREACH_SEND_SCOPE: 'DISABLED',
      LIVE_PROSPECT_SEND_APPROVED: 'false'
    }),
    worker('sim-data-worker', [
      'discover-shared-import-files', 'commit-reference-import', 'export-business-data', 'recalculate-after-import'
    ]),
    {
      name: 'sim-searxng',
      cwd: path.join(searxngHome, 'src'),
      script: path.join(searxngHome, 'venv', 'bin', 'granian'),
      args: '--interface wsgi --host 127.0.0.1 --port 8080 searx.webapp:app',
      interpreter: 'none',
      max_memory_restart: '400M',
      env: {
        PYTHONPATH: path.join(searxngHome, 'src'),
        SEARXNG_SETTINGS_PATH: path.join(repoRoot, 'config', 'searxng', 'settings.yml'),
        SEARXNG_SECRET: base.SEARXNG_SECRET || '',
        SEARXNG_BASE_URL: 'http://127.0.0.1:8080/',
        TZ: base.TZ || 'Asia/Shanghai'
      }
    }
  ]
};
