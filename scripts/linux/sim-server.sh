#!/usr/bin/env bash
# SIM on one Linux server without Docker (Ubuntu, run as root). See runbooks/LINUX_SERVER.md.
#   sim-server.sh install     packages, npm dependencies, SearXNG, pm2, .env
#                             moving an existing system: SIM_FROM_ENV=<old .env or bundle env/ folder> carries
#                             MERCHANT_SECRET_KEY, SESSION_SECRET, tokens and API keys over (required, or the
#                             encrypted mailbox passwords, 2FA secrets and API keys in the database are unreadable)
#   sim-server.sh db-init     create the PostgreSQL cluster, role and database, run every migration file
#   sim-server.sh migrate     record or apply migrations through the project's migration runner
#   sim-server.sh admin       create the first administrator (asks for e-mail and password)
#   sim-server.sh start|stop|restart|status|logs
#   sim-server.sh update      git pull, dependencies, migrations, restart
#   sim-server.sh autostart   start SIM on the first root login after a sandbox restart (no systemd)
#   sim-server.sh backup      database dump + data-exchange files into SIM_BACKUP_DIR (default /opt/sim/backups, 14 days)
#   sim-server.sh restore <dump> [--files <sim-files-*.tgz>]   replace the database with a backup or migration dump
#   sim-server.sh export      migration bundle for a move to a cloud server (docs/deploy/CLOUD_MIGRATION.md)
# Every step can be run again. Only `restore` replaces data, and it saves the current database first.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP="$REPO/services/demo-dashboard"
ENV_FILE="${SIM_ENV_FILE:-$REPO/.env}"
DATA_DIR="${SIM_DATA_DIR:-/var/lib/sim}"
PG_DATA="${SIM_PG_DATA:-/var/lib/postgresql/data}"
PG_VERSION="${SIM_PG_VERSION:-}"
SEARXNG_HOME="${SEARXNG_HOME:-/opt/searxng}"
SEARXNG_COMMIT=22c64b8d394b680c7ea96be25f36dad14126420a   # same version as compose.yaml (2026.10.13-22c64b8d3)
PM2_VERSION=7.1.1
ECOSYSTEM="$REPO/scripts/linux/ecosystem.config.cjs"

# Settings carried over by SIM_FROM_ENV: everything except values that describe this server's layout.
CARRY_SKIP='^(POSTGRES_HOST|POSTGRES_PORT|POSTGRES_DB|POSTGRES_USER|POSTGRES_PASSWORD|SEARXNG_BASE_URL|LIBRETRANSLATE_URL|APP_INTERNAL_BASE_URL|N8N_ENRICHMENT_WEBHOOK_URL|N8N_CATEGORY_PROCUREMENT_WEBHOOK_URL|DASHBOARD_PORT|COMPOSE_FILE|COMPOSE_PROFILES|DATA_EXCHANGE_STAGING_DIR|DATA_EXCHANGE_EXPORT_DIR)$'
cloud() { SIM_MODE=native SIM_ENV_FILE="$ENV_FILE" SIM_RUNTIME_DIR="$DATA_DIR/phase7" bash "$REPO/scripts/cloud/$1" "${@:2}"; }

say() { printf '\n== %s\n' "$*"; }
die() { printf '错误 / Error: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "请用 root 运行 / run as root"

pg_bin() {
  local v="$PG_VERSION"
  [ -n "$v" ] || v="$(ls /usr/lib/postgresql 2>/dev/null | sort -n | tail -1)"
  [ -n "$v" ] || die "PostgreSQL 未安装，先运行 install / PostgreSQL is not installed"
  echo "/usr/lib/postgresql/$v/bin"
}
env_get() { [ -f "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | tail -1 || true; }
env_set() { # replace or append KEY=VALUE in the .env file
  local key="$1" value="$2"
  if grep -q "^$key=" "$ENV_FILE"; then
    local escaped; escaped="$(printf '%s' "$value" | sed 's/[\/&|]/\\&/g')"
    sed -i "s|^$key=.*|$key=$escaped|" "$ENV_FILE"
  else printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"; fi
}
# shellcheck disable=SC1090
load_env() { [ -f "$ENV_FILE" ] || die "缺少 $ENV_FILE，先运行 install"; set -a; . "$ENV_FILE"; set +a; export POSTGRES_HOST="${POSTGRES_HOST:-127.0.0.1}"; }
psql_admin() { PGPASSWORD="$(env_get POSTGRES_PASSWORD)" psql -h 127.0.0.1 -U "$(env_get POSTGRES_USER)" -d "$(env_get POSTGRES_DB)" -v ON_ERROR_STOP=1 "$@"; }

pg_running() { su postgres -s /bin/sh -c "$(pg_bin)/pg_ctl -D '$PG_DATA' status" >/dev/null 2>&1; }
pg_start() {
  pg_running && return 0
  mkdir -p /var/run/postgresql && chmod 1777 /var/run/postgresql
  su postgres -s /bin/sh -c "$(pg_bin)/pg_ctl -D '$PG_DATA' -l /var/lib/postgresql/server.log -w -o '-c listen_addresses=127.0.0.1 -p 5432' start" >/dev/null
}

cmd_install() {
  say "系统软件 / system packages"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq git curl ca-certificates gnupg openssl postgresql postgresql-client \
    python3 python3-venv python3-dev build-essential libxml2-dev libxslt1-dev zlib1g-dev >/dev/null
  if ! node -v 2>/dev/null | grep -q '^v22\.'; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
    apt-get install -y -qq nodejs >/dev/null
  fi
  node -v
  command -v pm2 >/dev/null && pm2 -v | grep -q "^$PM2_VERSION$" || npm install -g --silent "pm2@$PM2_VERSION"

  say "Node 依赖 / npm dependencies"
  (cd "$APP" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
  # 名片识别语言包（下载并核对校验值）/ business-card OCR language data, checksummed
  (cd "$APP" && npm run ocr:data --silent) || echo "!! 名片识别语言包未下载，稍后运行 cd $APP && npm run ocr:data / OCR data not downloaded; card scan stays off"

  say "SearXNG（免费搜索 / free search）"
  if [ ! -d "$SEARXNG_HOME/src/.git" ]; then
    mkdir -p "$SEARXNG_HOME"
    git -C "$SEARXNG_HOME" init -q src
    git -C "$SEARXNG_HOME/src" remote add origin https://github.com/searxng/searxng.git
  fi
  if [ "$(git -C "$SEARXNG_HOME/src" rev-parse HEAD 2>/dev/null)" != "$SEARXNG_COMMIT" ]; then
    git -C "$SEARXNG_HOME/src" fetch -q --depth 1 origin "$SEARXNG_COMMIT"
    git -C "$SEARXNG_HOME/src" checkout -q --detach FETCH_HEAD
  fi
  [ -x "$SEARXNG_HOME/venv/bin/python" ] || python3 -m venv "$SEARXNG_HOME/venv"
  "$SEARXNG_HOME/venv/bin/pip" install -q --upgrade pip
  "$SEARXNG_HOME/venv/bin/pip" install -q -r "$SEARXNG_HOME/src/requirements.txt" -r "$SEARXNG_HOME/src/requirements-server.txt"

  say "配置文件 / configuration ($ENV_FILE)"
  if [ ! -f "$ENV_FILE" ]; then
    { cat "$REPO/.env.example"; echo; cat "$REPO/.env.phase7-outreach.example"; echo; cat "$REPO/.env.phase7-api.example"; } > "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    for key in TAVILY_API_KEY DATAFORSEO_LOGIN DATAFORSEO_PASSWORD BRAVE_SEARCH_API_KEY CRM_BASE_URL CRM_API_KEY; do env_set "$key" ""; done
    env_set INTERNAL_API_TOKEN "$(openssl rand -hex 32)"
    env_set N8N_ENCRYPTION_KEY "$(openssl rand -hex 32)"
    env_set POSTGRES_HOST 127.0.0.1
    env_set POSTGRES_DB sim_crm
    env_set POSTGRES_USER sim
    env_set POSTGRES_PASSWORD "$(openssl rand -hex 24)"
    env_set SEARXNG_BASE_URL http://127.0.0.1:8080
    env_set LIBRETRANSLATE_URL ""
    # n8n is not run on this server; the two webhook entries stay empty.
    env_set N8N_ENRICHMENT_WEBHOOK_URL ""
    env_set N8N_CATEGORY_PROCUREMENT_WEBHOOK_URL ""
    echo "已生成 / created"
  else echo "已存在，保留 / kept"; fi
  if [ -n "${SIM_FROM_ENV:-}" ]; then
    say "沿用旧系统的密钥和设置 / carry over settings from $SIM_FROM_ENV"
    local sources=() f line key value n=0
    if [ -d "$SIM_FROM_ENV" ]; then
      # Same precedence as compose.yaml: the env_file values, then the root .env on top.
      for f in .env.phase2 .env.phase7-api .env.phase7-outreach .env.phase12-manual-outreach .env; do [ -f "$SIM_FROM_ENV/$f" ] && sources+=("$SIM_FROM_ENV/$f"); done
    else sources=("$SIM_FROM_ENV"); fi
    [ "${#sources[@]}" -gt 0 ] || die "$SIM_FROM_ENV 里没有 .env 文件"
    for f in "${sources[@]}"; do
      while IFS= read -r line || [ -n "$line" ]; do
        line="${line%$'\r'}"; line="${line#$'\xEF\xBB\xBF'}"
        [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
        key="${BASH_REMATCH[1]}"; value="${BASH_REMATCH[2]}"
        [[ "$key" =~ $CARRY_SKIP ]] && continue
        env_set "$key" "$value"; n=$((n+1))
      done < "$f"
    done
    [ -n "$(env_get MERCHANT_SECRET_KEY)" ] || die "旧设置里没有 MERCHANT_SECRET_KEY，不能继续"
    echo "已沿用 / carried over: $n 项（含 MERCHANT_SECRET_KEY、SESSION_SECRET）"
  fi
  # A value already set is never replaced: that would sign everyone out and make saved mailbox passwords unreadable.
  for key in SESSION_SECRET MERCHANT_SECRET_KEY SEARXNG_SECRET; do
    current="$(env_get "$key")"
    if [ -z "$current" ] || [[ "$current" == REPLACE_WITH* ]]; then env_set "$key" "$(openssl rand -hex 32)"; echo "生成 / generated $key"; fi
  done
  if [ -n "${SIM_PORT:-}" ]; then env_set DASHBOARD_PORT "$SIM_PORT"; fi
  env_set APP_INTERNAL_BASE_URL "http://127.0.0.1:$(env_get DASHBOARD_PORT)"
  mkdir -p "$DATA_DIR/phase7/staging" "$DATA_DIR/phase7/exports" "$DATA_DIR/tmp"
  echo "网页端口 / web port: $(env_get DASHBOARD_PORT)"
}

cmd_db_init() {
  local bin; bin="$(pg_bin)"
  say "PostgreSQL 数据目录 / data directory ($PG_DATA)"
  # The data directory is created by the postgres user itself: on some sandbox file systems a
  # directory chowned by root still reports root as its owner, and PostgreSQL refuses to start.
  if [ ! -f "$PG_DATA/PG_VERSION" ]; then
    chmod 1777 "$(dirname "$PG_DATA")"
    su postgres -s /bin/sh -c "mkdir -p '$PG_DATA' && chmod 700 '$PG_DATA'"
    # The postgres superuser gets a random password nobody needs: setup uses a short trust window below.
    local pwfile; pwfile="$(mktemp)"; openssl rand -hex 24 > "$pwfile"; chmod 644 "$pwfile"
    su postgres -s /bin/sh -c "$bin/initdb -D '$PG_DATA' -E UTF8 --locale=C.UTF-8 --auth-local=scram-sha-256 --auth-host=scram-sha-256 --pwfile='$pwfile'" >/dev/null
    rm -f "$pwfile"
    echo "已初始化 / initialised"
  else echo "已存在 / exists"; fi
  pg_start; echo "运行中 / running"

  local user db pass; user="$(env_get POSTGRES_USER)"; db="$(env_get POSTGRES_DB)"; pass="$(env_get POSTGRES_PASSWORD)"
  [ -n "$pass" ] || die "$ENV_FILE 里没有 POSTGRES_PASSWORD"
  if ! psql_admin -tAc 'select 1' >/dev/null 2>&1; then
    say "创建数据库用户和数据库 / create role and database"
    # Socket logins use passwords here, so open a short trust window for the postgres superuser only.
    local hba="$PG_DATA/pg_hba.conf"
    cp "$hba" "$hba.sim-backup"
    sed -i '1i local all postgres trust' "$hba"
    su postgres -s /bin/sh -c "$bin/pg_ctl -D '$PG_DATA' reload" >/dev/null; sleep 1
    psql -h /var/run/postgresql -U postgres -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='$user') THEN ALTER ROLE "$user" LOGIN SUPERUSER PASSWORD '$pass';
  ELSE CREATE ROLE "$user" LOGIN SUPERUSER PASSWORD '$pass'; END IF; END\$\$;
SQL
    psql -h /var/run/postgresql -U postgres -tAc "select 1 from pg_database where datname='$db'" | grep -q 1 \
      || psql -h /var/run/postgresql -U postgres -qc "CREATE DATABASE \"$db\" OWNER \"$user\""
    cp "$hba.sim-backup" "$hba"; rm -f "$hba.sim-backup"
    su postgres -s /bin/sh -c "$bin/pg_ctl -D '$PG_DATA' reload" >/dev/null; sleep 1
  fi
  psql_admin -tAc 'select 1' >/dev/null || die "无法用 .env 里的密码登录数据库 / cannot sign in with the .env password"

  if [ "$(psql_admin -tAc "select to_regclass('leadgen.merchants') is not null")" = "t" ]; then
    echo "表结构已存在，跳过建表脚本 / schema exists, migration files skipped"
  else
    say "执行全部建表脚本 / run every migration file"
    local n=0
    for f in $(ls "$REPO"/database/migrations/*.sql | sort); do PGOPTIONS='-c client_min_messages=warning' psql_admin -q -f "$f" >/dev/null; n=$((n+1)); done
    echo "已执行 / applied: $n"
  fi
  cmd_migrate
}

cmd_migrate() {
  load_env; pg_start
  say "迁移记录 / migration ledger"
  local count
  count="$(psql_admin -tAc "select case when to_regclass('leadgen.schema_migrations') is null then 0 else (select count(*) from leadgen.schema_migrations) end")"
  if [ "$count" = "0" ]; then
    echo "已登记迁移 / baselined: $( (cd "$APP" && node src/phase7/migrationRunner.js --apply --baseline) | grep -o '"status":"BASELINED"' | wc -l)"
  else
    (cd "$APP" && node src/phase7/migrationRunner.js --apply) | grep -oE '"migration_key":"[^"]+","checksum_sha256":"[^"]+","status":"APPLIED"' | sed 's/,"checksum_sha256":"[^"]*"//' || echo "已是最新 / up to date"
  fi
}

cmd_admin() {
  load_env; pg_start
  if (cd "$APP" && node scripts/create-admin.mjs --check) >/dev/null 2>&1; then echo "管理员已存在 / administrator exists"; return 0; fi
  read -rp "管理员邮箱 / admin e-mail: " email
  read -rsp "管理员密码（至少 10 位）/ password (10+): " CREATE_ADMIN_PASSWORD; echo
  export CREATE_ADMIN_PASSWORD
  (cd "$APP" && node scripts/create-admin.mjs --email "$email" --name Simon)
}

cmd_start() {
  load_env; pg_start
  mkdir -p "$DATA_DIR/phase7/staging" "$DATA_DIR/phase7/exports" "$DATA_DIR/tmp"
  pm2 startOrReload "$ECOSYSTEM" --update-env >/dev/null
  pm2 save >/dev/null
  sleep 4; cmd_status
}
cmd_stop() { pm2 stop "$ECOSYSTEM" >/dev/null 2>&1 || true; echo "已停止 / stopped (PostgreSQL 保持运行 / keeps running)"; }
cmd_status() {
  pm2 ls
  local port; port="$(env_get DASHBOARD_PORT)"
  printf 'PostgreSQL: %s\n' "$(pg_running && echo 运行中/running || echo 未运行/stopped)"
  printf '网页 / web http://127.0.0.1:%s/api/health -> %s\n' "$port" "$(curl -s -m 5 "http://127.0.0.1:$port/api/health" || echo 无响应/no answer)"
  printf 'SearXNG -> %s\n' "$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/healthz || true)"
}
cmd_update() {
  say "拉取代码 / git pull"; git -C "$REPO" pull --ff-only
  say "Node 依赖 / npm dependencies"; (cd "$APP" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
  # 名片识别语言包（下载并核对校验值）/ business-card OCR language data, checksummed
  (cd "$APP" && npm run ocr:data --silent) || echo "!! 名片识别语言包未下载，稍后运行 cd $APP && npm run ocr:data / OCR data not downloaded; card scan stays off"
  cmd_migrate
  cmd_start
}

cmd_autostart() {
  # Altare sandboxes have no systemd and no startup hook: a restart stops every process.
  # This line in /root/.bashrc starts SIM when root logs in and the web process is not up.
  local marker='# sim-server autostart'
  local line="pm2 pid sim-web 2>/dev/null | grep -q '^[1-9]' || bash '$REPO/scripts/linux/sim-server.sh' start >/tmp/sim-autostart.log 2>&1 & $marker"
  touch /root/.bashrc
  if grep -qF "$marker" /root/.bashrc; then sed -i "/$marker/d" /root/.bashrc; fi
  printf '%s\n' "$line" >> /root/.bashrc
  echo "已设置：沙盒重启后，用 SSH 登录一次即可自动启动 / set: log in once over SSH after a restart"
}

case "${1:-}" in
  install) cmd_install ;;
  db-init) cmd_db_init ;;
  migrate) cmd_migrate ;;
  admin) cmd_admin ;;
  start) cmd_start ;;
  stop) cmd_stop ;;
  restart) cmd_stop; cmd_start ;;
  status) cmd_status ;;
  logs) pm2 logs --lines 60 --nostream ;;
  update) cmd_update ;;
  autostart) cmd_autostart ;;
  backup) load_env; pg_start; cloud backup.sh ;;
  restore) [ -n "${2:-}" ] || die "用法 / usage: sim-server.sh restore <dump> [--files <tgz>]"; load_env; pg_start; cloud restore-backup.sh "${@:2}" ;;
  export) load_env; pg_start; cloud export-bundle.sh "${@:2}" ;;
  *) sed -n '2,16p' "$0"; exit 1 ;;
esac
