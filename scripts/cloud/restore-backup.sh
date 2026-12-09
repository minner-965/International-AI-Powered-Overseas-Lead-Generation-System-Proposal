#!/usr/bin/env bash
# Restore a SIM database backup made by backup.sh (or any custom-format pg_dump of this system).
#   bash scripts/cloud/restore-backup.sh <dump file> [--files <sim-files-*.tgz>] [--yes]
# Stops the application, saves the current database first (before-restore-*.dump), replaces the
# database with the backup, applies newer migrations, starts again and runs verify.sh.
# The .env must hold the MERCHANT_SECRET_KEY that was in use when the backup was made.
set -euo pipefail
# shellcheck source=scripts/cloud/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

DUMP=""; FILES=""; YES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --files) FILES="$2"; shift 2 ;;
    --yes) YES=1; shift ;;
    -*) die "未知参数 / unknown option: $1" ;;
    *) DUMP="$1"; shift ;;
  esac
done
[ -n "$DUMP" ] && [ -f "$DUMP" ] || die "用法 / usage: restore-backup.sh <备份文件 .dump> [--files sim-files-*.tgz] [--yes]"
[ -z "$FILES" ] || [ -f "$FILES" ] || die "找不到 $FILES"
[ -f "$ENV_FILE" ] || die "找不到 $ENV_FILE"
[ "$SIM_MODE" = docker ] && need_root
secret_key_valid "$(env_get MERCHANT_SECRET_KEY)" || die ".env 的 MERCHANT_SECRET_KEY 为空或格式不对"
DUMP="$(cd "$(dirname "$DUMP")" && pwd)/$(basename "$DUMP")"
cd "$SIM_DIR"
DB="$(db_main)"

if [ "$YES" = 0 ]; then
  printf '将用 %s 替换数据库 %s。之后产生的数据会丢失（当前数据会先另存一份）。\n' "$DUMP" "$DB"
  read -rp "确认请输入 RESTORE / type RESTORE to continue: " answer
  [ "$answer" = RESTORE ] || die "已取消 / cancelled"
fi

say "1/5 检查备份文件 / check the backup file"
if [ "$SIM_MODE" = docker ]; then compose up -d postgres >/dev/null; db_wait; pg_tool pg_restore --list < "$DUMP" >/dev/null
else db_wait; pg_restore --list "$DUMP" >/dev/null; fi || die "不是有效的备份文件 / not a valid dump"
info "OK"

say "2/5 停止应用并另存当前数据库 / stop the application, save the current database"
app_stop
mkdir -p "$SIM_BACKUP_DIR"; chmod 700 "$SIM_BACKUP_DIR"
if db_exists "$DB"; then
  SAFETY="$SIM_BACKUP_DIR/before-restore-$DB-$(stamp).dump"
  (umask 077; db_dump "$DB" > "$SAFETY"); info "当前数据已另存 / saved: $SAFETY"
fi

say "3/5 恢复 / restore"
db_recreate "$DB"
db_restore "$DB" "$DUMP" || die "恢复失败。当前数据的副本：${SAFETY:-无}，可用本脚本恢复回去 / restore failed"
if [ -n "$FILES" ]; then
  if [ "$SIM_MODE" = docker ]; then
    vol="$(volume_ensure phase7_runtime)"
    docker run --rm -v "$vol:/data" -v "$(dirname "$(readlink -f "$FILES")"):/backup:ro" --entrypoint tar "$PG_IMAGE" -xzf "/backup/$(basename "$FILES")" -C /data
  else mkdir -p "$SIM_RUNTIME_DIR"; tar -xzf "$FILES" -C "$SIM_RUNTIME_DIR"; fi
  info "文件已恢复 / files restored"
fi
IFS='|' read -r last count < <(ledger "$DB"); info "迁移记录 / ledger: $count 条，最新 $last"

say "4/5 数据库迁移 / migrations"
run_migrations

say "5/5 启动并检查 / start and verify"
if [ "${SIM_NO_START:-0}" = 1 ]; then bash "$SIM_DIR/scripts/cloud/verify.sh" --db-only; exit $?; fi
app_start >/dev/null
sleep 25
bash "$SIM_DIR/scripts/cloud/verify.sh"
