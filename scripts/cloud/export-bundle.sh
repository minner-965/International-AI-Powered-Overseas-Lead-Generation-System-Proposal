#!/usr/bin/env bash
# Export a SIM migration bundle on Linux: the same bundle format as export-from-windows.ps1
# (database dump, settings files, file volumes, manifest with checksums). For moving the
# Docker-free install (sim-server.sh export) or one server to another.
#   bash scripts/cloud/export-bundle.sh [--out <parent dir>] [--keep-running] [--restart] [--no-archive] [--all-databases]
#     --keep-running  do not stop the application first (rehearsal only: new data may be missed)
#     --restart       start the application again afterwards (rehearsal); default leaves it stopped
#     --all-databases also dump other databases on the same PostgreSQL (default: only POSTGRES_DB,
#                     which holds everything: leadgen, pg-boss queue tables, n8n tables, sessions)
set -euo pipefail
# shellcheck source=scripts/cloud/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

OUT_PARENT="$(dirname "$SIM_DIR")"; KEEP_RUNNING=0; RESTART=0; ARCHIVE=1; ALL_DBS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT_PARENT="$2"; shift 2 ;;
    --keep-running) KEEP_RUNNING=1; shift ;;
    --restart) RESTART=1; shift ;;
    --no-archive) ARCHIVE=0; shift ;;
    --all-databases) ALL_DBS=1; shift ;;
    *) die "未知参数 / unknown option: $1" ;;
  esac
done
[ -f "$ENV_FILE" ] || die "找不到 $ENV_FILE"
mkdir -p "$OUT_PARENT"; OUT_PARENT="$(cd "$OUT_PARENT" && pwd)"
need_cmd jq; need_cmd sha256sum
[ "$SIM_MODE" = docker ] && need_cmd docker
cd "$SIM_DIR"

KEY="$(env_get MERCHANT_SECRET_KEY)"
secret_key_valid "$KEY" || die ".env 里的 MERCHANT_SECRET_KEY 为空或格式不对；没有它，商家邮箱密码等加密资料在新服务器上无法读取"
DB="$(db_main)"; [ -n "$DB" ] || die ".env 里没有 POSTGRES_DB"
NAME="sim-migration-$(stamp)"; BUNDLE="$OUT_PARENT/$NAME"
[ -e "$BUNDLE" ] && die "$BUNDLE 已存在，请一分钟后再运行 / already exists"
mkdir -p "$BUNDLE/db" "$BUNDLE/env" "$BUNDLE/volumes" "$BUNDLE/config"
chmod 700 "$BUNDLE"

say "1/6 停止后台任务和工作台（数据库保持运行）/ stop the application, keep PostgreSQL"
if [ "$KEEP_RUNNING" = 1 ]; then warn "未停止应用：导出期间新写入的数据可能不在导出包里（只适合演练）"
else app_stop; info "已停止 / stopped"; fi
[ "$SIM_MODE" = docker ] && compose up -d postgres >/dev/null
db_wait

say "2/6 导出数据库 / dump databases"
dbs=("$DB")
others="$(sql postgres "select string_agg(datname, ' ' order by datname) from pg_database where not datistemplate and datname not in ('postgres','$DB')")"
if [ -n "$others" ]; then
  if [ "$ALL_DBS" = 1 ]; then read -r -a extra <<<"$others"; dbs+=("${extra[@]}"); warn "一并导出其他数据库 / also exported: $others"
  else warn "同一 PostgreSQL 里还有其他数据库（未导出，需要时加 --all-databases）/ not exported: $others"; fi
fi
db_json="[]"
for d in "${dbs[@]}"; do
  db_dump "$d" > "$BUNDLE/db/$d.dump"
  role=extra; [ "$d" = "$DB" ] && role=main
  db_json="$(jq -c --arg n "$d" --arg f "db/$d.dump" --arg r "$role" '. + [{name:$n,file:$f,role:$r}]' <<<"$db_json")"
  info "$d -> db/$d.dump ($(du -h "$BUNDLE/db/$d.dump" | cut -f1))"
done
# Role list for reference only (no passwords); the import recreates objects as the server's own user.
pg_tool pg_dumpall --roles-only --no-role-passwords > "$BUNDLE/db/roles.sql" 2>/dev/null || warn "角色清单未导出（不影响恢复）"

say "3/6 统计核对数据 / row counts and migration ledger"
counts_json="$(row_counts "$DB" | jq -R -s -c 'split("\n") | map(select(length>0) | split("|")) | map({(.[0]): (.[1]|tonumber)}) | add // {}')"
IFS='|' read -r last_key ledger_count < <(ledger "$DB")
pg_version="$(sql "$DB" "show server_version")"
info "迁移记录 / ledger: ${ledger_count:-0} 条，最新 / latest ${last_key:-无}"
info "数据表 / tables: $(jq 'length' <<<"$counts_json")"

say "4/6 复制设置和文件 / settings files and file volumes"
env_list="[]"
for f in "${ENV_FILES[@]}"; do
  src="$(env_path "$f")"
  if [ -f "$src" ]; then cp -p "$src" "$BUNDLE/env/$f"; chmod 600 "$BUNDLE/env/$f"; env_list="$(jq -c --arg f "$f" '. + [$f]' <<<"$env_list")"; info "$f"; fi
done
[ -f "$SIM_DIR/config/searxng/settings.yml" ] && cp "$SIM_DIR/config/searxng/settings.yml" "$BUNDLE/config/searxng-settings.yml"
vol_list="[]"
if [ "$SIM_MODE" = docker ]; then
  for v in "${FILE_VOLUMES[@]}"; do
    name="$(volume_name "$v")"; [ -n "$name" ] || continue
    docker run --rm -v "$name:/data:ro" -v "$BUNDLE/volumes:/backup" --entrypoint tar "$PG_IMAGE" -czf "/backup/$v.tgz" -C /data .
    vol_list="$(jq -c --arg v "$v" '. + [$v]' <<<"$vol_list")"; info "卷 / volume $v"
  done
elif [ -d "$SIM_RUNTIME_DIR" ]; then
  tar -czf "$BUNDLE/volumes/phase7_runtime.tgz" -C "$SIM_RUNTIME_DIR" .
  vol_list='["phase7_runtime"]'; info "文件目录 / files $SIM_RUNTIME_DIR"
fi

say "5/6 写清单和校验值 / manifest and checksums"
files_json="$(cd "$BUNDLE" && find . -type f ! -name manifest.json -printf '%P\n' | sort | while IFS= read -r p; do
  printf '%s\t%s\t%s\n' "$p" "$(sha256sum "$p" | cut -d' ' -f1)" "$(stat -c %s "$p")"; done \
  | jq -R -s -c 'split("\n") | map(select(length>0) | split("\t") | {path:.[0], sha256:.[1], bytes:(.[2]|tonumber)})')"
jq -n --arg created "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg kind "linux-$SIM_MODE" --arg host "$(hostname)" \
  --arg commit "$(git -C "$SIM_DIR" rev-parse HEAD 2>/dev/null || true)" --arg branch "$(git -C "$SIM_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || true)" \
  --arg pgv "$pg_version" --arg db "$DB" --arg user "$(db_user)" --argjson dbs "$db_json" \
  --arg last "${last_key:-}" --argjson lcount "${ledger_count:-0}" --argjson counts "$counts_json" \
  --arg fp "$(key_fingerprint "$KEY")" --arg sfp "$(key_fingerprint "$(env_get SESSION_SECRET)")" \
  --argjson envs "$env_list" --argjson vols "$vol_list" --argjson files "$files_json" '{
    format:"sim-migration-bundle/1", created_at:$created,
    source:{kind:$kind, host:$host, git_commit:$commit, git_branch:$branch},
    postgres:{server_version:$pgv, database:$db, user:$user}, databases:$dbs,
    migration:{last_key:$last, count:$lcount}, row_counts:$counts,
    secrets:{merchant_secret_key_fingerprint:$fp, session_secret_fingerprint:$sfp},
    env_files:$envs, volumes:$vols, files:$files}' > "$BUNDLE/manifest.json"
info "manifest.json: $(jq '.files|length' "$BUNDLE/manifest.json") 个文件 / files"

say "6/6 打包 / pack"
if [ "$ARCHIVE" = 1 ]; then
  tar -czf "$BUNDLE.tgz" -C "$OUT_PARENT" "$NAME"; chmod 600 "$BUNDLE.tgz"; rm -rf "$BUNDLE"
  info "导出包 / bundle: $BUNDLE.tgz"
else info "导出目录 / bundle folder: $BUNDLE"; fi
if [ "$RESTART" = 1 ]; then app_start >/dev/null; info "应用已重新启动 / application restarted"
elif [ "$KEEP_RUNNING" = 0 ]; then info "应用保持停止（迁移窗口）。回滚 / to resume here: $( [ "$SIM_MODE" = docker ] && echo 'docker compose up -d' || echo 'bash scripts/linux/sim-server.sh start')"; fi
cat <<'TXT'

注意：导出包里有 .env（含 MERCHANT_SECRET_KEY、数据库密码、邮箱和接口密钥）。
只用 scp 直接传到新服务器，不要发邮件、微信或放网盘；导入成功后删除所有副本。
TXT
