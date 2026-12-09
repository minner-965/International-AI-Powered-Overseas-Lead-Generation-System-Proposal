# shellcheck shell=bash
# shellcheck disable=SC2034  # variables are used by the scripts that source this file
# Shared helpers for scripts/cloud/*.sh (sourced, not run). See docs/deploy/CLOUD_MIGRATION.md.
#
# SIM_MODE selects how PostgreSQL and the application are reached:
#   docker (default)  the Docker Compose stack in this repository (cloud server)
#   native            the Docker-free install (scripts/linux/sim-server.sh): local psql/pg_dump, pm2
# In native mode PGHOST/PGPORT/PGUSER/PGPASSWORD override the .env values (used by the dry run).

SIM_DIR="${SIM_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
SIM_MODE="${SIM_MODE:-docker}"
ENV_FILE="${SIM_ENV_FILE:-$SIM_DIR/.env}"
ENV_DIR="$(dirname "$ENV_FILE")"   # the other .env.* files sit next to it
SIM_BACKUP_DIR="${SIM_BACKUP_DIR:-/opt/sim/backups}"
# Native install: data-exchange staging/export files (sim-server.sh uses /var/lib/sim/phase7).
SIM_RUNTIME_DIR="${SIM_RUNTIME_DIR:-/var/lib/sim/phase7}"
COMPOSE_PROJECT="dpv-leadgen"                 # compose.yaml: name
PG_IMAGE="postgres:17-alpine"                 # compose.yaml: postgres image (also used to tar volumes)
# Services that run on the server; the same list scripts/local-setup.ps1 starts (n8n and ollama stay off).
APP_SERVICES=(demo-dashboard category-worker outreach-worker data-worker)
# Docker volumes that hold files (the database itself moves as a pg_dump).
FILE_VOLUMES=(phase7_runtime n8n_data)
# Business tables whose row counts may only grow after the move (checked by verify.sh).
KEY_TABLES=(leadgen.merchants leadgen.workspace_users leadgen.merchant_mailboxes leadgen.provider_credentials
  leadgen.companies leadgen.contacts leadgen.merchant_companies leadgen.outreach_threads leadgen.inbound_messages
  leadgen.opportunity_activities leadgen.crm_quotes leadgen.merchant_payments leadgen.research_jobs)
# Exact count of every leadgen table (read-only; query_to_xml avoids creating a function).
ROW_COUNT_SQL="select table_schema||'.'||table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema='leadgen' and table_type='BASE TABLE' order by 1"
LEDGER_SQL="select case when to_regclass('leadgen.schema_migrations') is null then '|0' else (select coalesce(max(migration_key),'')||'|'||count(*) from leadgen.schema_migrations) end"

say()  { printf '\n== %s\n' "$*"; }
info() { printf '   %s\n' "$*"; }
warn() { printf '提示 / Warning: %s\n' "$*" >&2; }
die()  { printf '错误 / Error: %s\n' "$*" >&2; exit 1; }
need_root() { [ "$(id -u)" -eq 0 ] || die "请用 root 运行（sudo -i）/ run as root"; }
need_cmd() { command -v "$1" >/dev/null 2>&1 || die "缺少命令 $1 / missing command $1${2:+ ($2)}"; }
stamp() { date +%Y%m%d-%H%M; }

# ---- .env files -------------------------------------------------------------------------------
# Value of KEY in an env file (last occurrence, surrounding quotes and CR removed).
env_get() {
  local file="${2:-$ENV_FILE}"
  [ -f "$file" ] || return 0
  sed -n "s/^$1=//p" "$file" | tail -1 | sed -e 's/\r$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}
# Replace or append KEY=VALUE.
env_set() {
  local key="$1" value="$2" file="${3:-$ENV_FILE}" escaped
  if grep -q "^$key=" "$file"; then
    escaped="$(printf '%s' "$value" | sed 's/[\/&|\\]/\\&/g')"
    sed -i "s|^$key=.*|$key=$escaped|" "$file"
  else
    [ -s "$file" ] && [ "$(tail -c1 "$file" | od -An -c | tr -d ' ')" != '\n' ] && printf '\n' >> "$file"
    printf '%s=%s\n' "$key" "$value" >> "$file"
  fi
}
# Files written on Windows may carry CRLF line endings or a UTF-8 byte-order mark.
env_normalize() { sed -i -e '1s/^\xEF\xBB\xBF//' -e 's/\r$//' "$1"; }
# The settings files compose.yaml reads, in the order the export copies them.
ENV_FILES=(.env .env.phase2 .env.phase7-api .env.phase7-outreach .env.phase12-manual-outreach)
# Where a settings file lives on this machine (.env is ENV_FILE, the rest next to it).
env_path() { if [ "$1" = .env ]; then printf '%s' "$ENV_FILE"; else printf '%s/%s' "$ENV_DIR" "$1"; fi; }

# MERCHANT_SECRET_KEY must be a 32-byte key (64 hex characters or base64), like src/merchant/secretBox.js.
secret_key_valid() {
  local key="$1"
  [[ "$key" =~ ^[0-9a-fA-F]{64}$ ]] && return 0
  [ -n "$key" ] && [[ "$key" != REPLACE_WITH* ]] && [ "$(printf '%s' "$key" | base64 -d 2>/dev/null | wc -c)" -eq 32 ]
}
# First 16 hex characters of sha256(key): proves the same key arrived without revealing it.
key_fingerprint() { printf '%s' "$1" | sha256sum | cut -c1-16; }

# ---- Docker Compose ---------------------------------------------------------------------------
# On the server .env sets COMPOSE_FILE=compose.yaml:compose.cloud.yaml, so a plain
# `docker compose` there sees the same stack; this wrapper does not depend on that.
compose() {
  local files=(-f "$SIM_DIR/compose.yaml")
  if [ -f "$SIM_DIR/compose.cloud.yaml" ] && [ "${SIM_CLOUD_OVERLAY:-1}" = 1 ]; then files+=(-f "$SIM_DIR/compose.cloud.yaml"); fi
  docker compose --project-directory "$SIM_DIR" "${files[@]}" "$@"
}
# Docker volume name for a compose volume key (empty when it does not exist).
volume_name() {
  docker volume ls -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" --filter "label=com.docker.compose.volume=$1" | head -1
}
volume_ensure() {
  local name; name="$(volume_name "$1")"
  if [ -z "$name" ]; then
    name="${COMPOSE_PROJECT}_$1"
    docker volume create --label "com.docker.compose.project=$COMPOSE_PROJECT" --label "com.docker.compose.volume=$1" "$name" >/dev/null
  fi
  printf '%s' "$name"
}

# ---- PostgreSQL -------------------------------------------------------------------------------
db_user() { if [ "$SIM_MODE" = native ] && [ -n "${PGUSER:-}" ]; then printf '%s' "$PGUSER"; else env_get POSTGRES_USER; fi; }
db_main() { printf '%s' "${SIM_DB_NAME:-$(env_get POSTGRES_DB)}"; }
# pg_tool <psql|pg_dump|pg_restore|pg_dumpall|pg_isready> args...   stdin/stdout pass straight through.
pg_tool() {
  local tool="$1"; shift
  case "$SIM_MODE" in
    docker) compose exec -T postgres "$tool" -U "$(env_get POSTGRES_USER)" "$@" ;;
    native) PGPASSWORD="${PGPASSWORD:-$(env_get POSTGRES_PASSWORD)}" "$tool" -h "${PGHOST:-127.0.0.1}" \
              -p "${PGPORT:-$(env_get POSTGRES_PORT || true)}" -U "$(db_user)" "$@" ;;
    *) die "未知 SIM_MODE=$SIM_MODE" ;;
  esac
}
# sql <db> <statement>   one value per line, fields separated by |
sql() { local db="$1"; shift; pg_tool psql -X -q -tA -F '|' -v ON_ERROR_STOP=1 -d "$db" -c "$1"; }
db_wait() {
  # Docker: ask over TCP. While the image runs its first-start init scripts (every migration file),
  # the temporary server listens on the socket only, so this waits until initialisation finished.
  local args=(-d postgres); [ "$SIM_MODE" = docker ] && args+=(-h 127.0.0.1)
  for _ in $(seq 1 90); do
    if pg_tool pg_isready "${args[@]}" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  die "数据库没有启动 / PostgreSQL did not become ready"
}
db_exists() { [ "$(sql postgres "select count(*) from pg_database where datname='$1'")" = 1 ]; }
# blank: no table outside the system schemas.  fresh: tables exist (created by the PostgreSQL init
# scripts or sim-server.sh db-init) but no account and no company was ever stored.
db_state() {
  local db="$1" tables
  db_exists "$db" || { echo missing; return; }
  tables="$(sql "$db" "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema') and table_type='BASE TABLE'")"
  [ "$tables" = 0 ] && { echo blank; return; }
  if [ "$(sql "$db" "select to_regclass('leadgen.workspace_users') is not null and to_regclass('leadgen.merchants') is not null and to_regclass('leadgen.companies') is not null")" = t ] \
     && [ "$(sql "$db" "select (select count(*) from leadgen.workspace_users)+(select count(*) from leadgen.merchants)+(select count(*) from leadgen.companies)")" = 0 ]; then
    echo fresh; return
  fi
  echo data
}
db_recreate() {
  local db="$1" owner; owner="$(db_user)"
  sql postgres "drop database if exists \"$db\" with (force)" >/dev/null
  sql postgres "create database \"$db\" owner \"$owner\"" >/dev/null
}
# Custom-format dump without owners and grants: the target recreates objects as its own user.
db_dump() { pg_tool pg_dump -d "$1" -Fc --no-owner --no-privileges; }
db_restore() { pg_tool pg_restore -d "$1" --no-owner --no-privileges --exit-on-error --single-transaction < "$2"; }
row_counts() { sql "$1" "$ROW_COUNT_SQL"; }
ledger() { sql "$1" "$LEDGER_SQL"; }

# ---- Application ------------------------------------------------------------------------------
app_stop() {
  case "$SIM_MODE" in
    docker) compose stop "${APP_SERVICES[@]}" >/dev/null 2>&1 || true ;;
    native) bash "$SIM_DIR/scripts/linux/sim-server.sh" stop ;;
  esac
}
app_start() {
  case "$SIM_MODE" in
    docker) compose up -d ;;
    native) bash "$SIM_DIR/scripts/linux/sim-server.sh" start ;;
  esac
}
# Run a Node command with the application's settings (migration runner, secret check).
# shellcheck disable=SC1090
app_node() {
  case "$SIM_MODE" in
    docker) compose run --rm --no-deps -T demo-dashboard node "$@" ;;
    native) (set -a; . "$ENV_FILE"; set +a; export POSTGRES_HOST="${PGHOST:-${POSTGRES_HOST:-127.0.0.1}}"
             [ -n "${PGPORT:-}" ] && export POSTGRES_PORT="$PGPORT"; [ -n "${PGUSER:-}" ] && export POSTGRES_USER="$PGUSER"
             [ -n "${PGPASSWORD:-}" ] && export POSTGRES_PASSWORD="$PGPASSWORD"; [ -n "${SIM_DB_NAME:-}" ] && export POSTGRES_DB="$SIM_DB_NAME"
             cd "$SIM_DIR/services/demo-dashboard" && node "$@") ;;
  esac
}
# Path of a repository script as the application sees it (the image copies scripts/ to project-scripts/).
app_script() { if [ "$SIM_MODE" = docker ]; then printf 'project-scripts/%s' "$1"; else printf '%s/scripts/%s' "$SIM_DIR" "$1"; fi; }
# Record (new database) or apply (existing ledger) migrations, as local-setup.ps1 does.
run_migrations() {
  local count out
  count="$(ledger "$(db_main)" | cut -d'|' -f2)"
  if [ "${count:-0}" = 0 ]; then out="$(app_node src/phase7/migrationRunner.js --apply --baseline)"
  else out="$(app_node src/phase7/migrationRunner.js --apply)"; fi
  printf '%s' "$out" | grep -oE '"migration_key":"[^"]+","checksum_sha256":"[^"]+","status":"(APPLIED|BASELINED)"' \
    | sed -E 's/"migration_key":"([^"]+)".*"status":"([A-Z]+)"/   \2 \1/' || info "数据库结构已是最新 / schema up to date"
}

# Nightly backup at 03:17 server time.
install_backup_cron() {
  local file=/etc/cron.d/sim-backup
  [ -d /etc/cron.d ] || { warn "没有 /etc/cron.d，跳过定时备份 / no cron"; return 0; }
  cat > "$file" <<CRON
# SIM nightly database backup (scripts/cloud/backup.sh), 14 days kept in $SIM_BACKUP_DIR
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
17 3 * * * root SIM_MODE=$SIM_MODE SIM_BACKUP_DIR=$SIM_BACKUP_DIR bash $SIM_DIR/scripts/cloud/backup.sh >> /var/log/sim-backup.log 2>&1
CRON
  chmod 644 "$file"
  info "定时备份已设置 / nightly backup installed: $file"
}
