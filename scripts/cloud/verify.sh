#!/usr/bin/env bash
# Check a SIM server after the move (or any time). Read-only. Prints a PASS/FAIL table.
#   bash scripts/cloud/verify.sh [--manifest <bundle>/manifest.json] [--db-only] [--strict]
#     --manifest  compare row counts, migration ledger and key fingerprint with the exported bundle
#     --db-only   skip web, SearXNG and worker checks (database checks only)
#     --strict    every table's row count and the ledger must equal the manifest (right after restore,
#                 before migrations and before the application starts); default: key tables may only grow
# Exit 0 when nothing failed (WARN allowed), 1 otherwise.
set -euo pipefail
# shellcheck source=scripts/cloud/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

MANIFEST=""; DB_ONLY=0; STRICT=0
while [ $# -gt 0 ]; do
  case "$1" in
    --manifest) MANIFEST="$2"; shift 2 ;;
    --db-only) DB_ONLY=1; shift ;;
    --strict) STRICT=1; shift ;;
    *) die "未知参数 / unknown option: $1" ;;
  esac
done
[ -f "$ENV_FILE" ] || die "找不到 $ENV_FILE"
[ -z "$MANIFEST" ] || [ -f "$MANIFEST" ] || die "找不到 $MANIFEST"
[ -z "$MANIFEST" ] || need_cmd jq
cd "$SIM_DIR"

ROWS=(); FAILS=0; WARNS=0
record() { # record <PASS|WARN|FAIL> <check> <detail>
  ROWS+=("$1"$'\t'"$2"$'\t'"$3")
  case "$1" in FAIL) FAILS=$((FAILS+1)) ;; WARN) WARNS=$((WARNS+1)) ;; esac
}

DB="$(db_main)"
PORT="$(env_get DASHBOARD_PORT)"; PORT="${PORT:-3100}"

# ---- application --------------------------------------------------------------------------------
if [ "$DB_ONLY" = 0 ]; then
  health="$(curl -s -m 8 "http://127.0.0.1:$PORT/api/health" || true)"
  if printf '%s' "$health" | grep -q '"service":"sim-leadgen"'; then record PASS "工作台 / web" "http://127.0.0.1:$PORT/api/health"
  else record FAIL "工作台 / web" "无应答 / no answer on 127.0.0.1:$PORT"; fi

  domain="$(env_get SIM_DOMAIN)"
  if [ -n "$domain" ]; then
    if curl -s -m 10 "https://$domain/api/health" | grep -q '"service":"sim-leadgen"'; then record PASS "HTTPS 访问 / public address" "https://$domain"
    else record WARN "HTTPS 访问 / public address" "https://$domain 未应答（域名解析或证书可能还没生效）"; fi
  fi

  if [ "$SIM_MODE" = docker ]; then
    searx="$(compose exec -T demo-dashboard wget -qO- -T 5 http://searxng:8080/healthz 2>/dev/null || true)"
  else searx="$(curl -s -m 5 http://127.0.0.1:8080/healthz || true)"; fi
  if printf '%s' "$searx" | grep -qi ok; then record PASS "本地搜索 / SearXNG" "healthz OK"
  else record FAIL "本地搜索 / SearXNG" "无应答 / no answer"; fi

  for w in category-worker outreach-worker data-worker; do
    if [ "$SIM_MODE" = docker ]; then
      id="$(compose ps -q "$w" 2>/dev/null || true)"
      state="$( [ -n "$id" ] && docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo missing)"
      [ "$state" = healthy ] && record PASS "后台任务 / $w" "$state" || record FAIL "后台任务 / $w" "$state"
    else
      state="$(pm2 jlist 2>/dev/null | jq -r --arg n "sim-$w" '.[] | select(.name==$n) | .pm2_env.status' 2>/dev/null || true)"
      [ "$state" = online ] && record PASS "后台任务 / $w" "$state" || record FAIL "后台任务 / $w" "${state:-missing}"
    fi
  done
fi

# ---- database -----------------------------------------------------------------------------------
if ! sql "$DB" "select 1" >/dev/null 2>&1; then
  record FAIL "数据库 / database" "无法连接 $DB / cannot connect"
else
  record PASS "数据库 / database" "$DB ($(sql "$DB" "show server_version" | cut -d' ' -f1))"
  IFS='|' read -r last count < <(ledger "$DB")
  if [ -n "$MANIFEST" ]; then
    src_last="$(jq -r '.migration.last_key // ""' "$MANIFEST")"; src_count="$(jq -r '.migration.count // 0' "$MANIFEST")"
    if [ "$STRICT" = 1 ]; then
      [ "$last" = "$src_last" ] && [ "$count" = "$src_count" ] && record PASS "迁移记录 / migration ledger" "$count 条，最新 $last" \
        || record FAIL "迁移记录 / migration ledger" "服务器 $count/$last，导出包 $src_count/$src_last"
    elif [[ "$last" > "$src_last" || "$last" == "$src_last" ]] && [ "$count" -ge "$src_count" ]; then
      record PASS "迁移记录 / migration ledger" "最新 $last（导出时 $src_last）"
    else record FAIL "迁移记录 / migration ledger" "服务器 $count/$last 比导出包 $src_count/$src_last 旧"; fi

    declare -A now=()
    while IFS='|' read -r t n; do [ -n "$t" ] && now["$t"]="$n"; done < <(row_counts "$DB")
    if [ "$STRICT" = 1 ]; then tables=$(jq -r '.row_counts | keys[]' "$MANIFEST"); else tables="${KEY_TABLES[*]}"; fi
    diffs=""; checked=0
    for t in $tables; do
      src="$(jq -r --arg t "$t" '.row_counts[$t] // empty' "$MANIFEST")"
      [ -n "$src" ] || continue
      checked=$((checked+1))
      cur="${now[$t]:-missing}"
      if [ "$cur" = missing ]; then diffs+=" $t(缺表)"
      elif [ "$STRICT" = 1 ] && [ "$cur" != "$src" ]; then diffs+=" $t($cur≠$src)"
      elif [ "$cur" -lt "$src" ]; then diffs+=" $t($cur<$src)"; fi
    done
    if [ -z "$diffs" ]; then record PASS "数据行数 / row counts" "$checked 张表与导出包一致$( [ "$STRICT" = 1 ] || echo '或更多')"
    else record FAIL "数据行数 / row counts" "不一致 / differs:$diffs"; fi
  else
    record PASS "迁移记录 / migration ledger" "$count 条，最新 ${last:-无}"
    info_counts=""
    while IFS='|' read -r t n; do for k in "${KEY_TABLES[@]:0:5}"; do [ "$t" = "$k" ] && info_counts+=" ${t#leadgen.}=$n"; done; done < <(row_counts "$DB")
    record PASS "数据行数 / row counts" "${info_counts# }"
  fi

  key="$(env_get MERCHANT_SECRET_KEY)"
  if ! secret_key_valid "$key"; then record FAIL "加密密钥 / MERCHANT_SECRET_KEY" ".env 里为空或格式不对"
  elif [ -n "$MANIFEST" ] && [ "$(jq -r '.secrets.merchant_secret_key_fingerprint // ""' "$MANIFEST")" != "$(key_fingerprint "$key")" ]; then
    record FAIL "加密密钥 / MERCHANT_SECRET_KEY" "与导出时的密钥不同 / differs from the exported key"
  else
    out="$(app_node "$(app_script cloud/check-secrets.mjs)" 2>/dev/null | tail -1 || true)"
    status="$(printf '%s' "$out" | sed -n 's/.*"status":"\([A-Z]*\)".*/\1/p')"
    summary="$(printf '%s' "$out" | sed -n 's/.*"checked":\([0-9]*\),"decrypted":\([0-9]*\),"failed":\([0-9]*\).*/检查 \1 条，解密成功 \2 条，失败 \3 条/p')"
    case "$status" in
      PASS) record PASS "加密资料可解密 / secrets decrypt" "$summary" ;;
      NONE) record PASS "加密资料可解密 / secrets decrypt" "库里还没有加密资料 / nothing stored yet" ;;
      UNKNOWN) record WARN "加密资料可解密 / secrets decrypt" "只有未知类型的加密资料，未能确认 / $out" ;;
      FAIL) record FAIL "加密资料可解密 / secrets decrypt" "$summary；MERCHANT_SECRET_KEY 不对，商家邮箱密码等无法读取" ;;
      *) record FAIL "加密资料可解密 / secrets decrypt" "检查没有运行 / check did not run: ${out:-no output}" ;;
    esac
  fi
  if [ -n "$MANIFEST" ] && [ "$(jq -r '.secrets.session_secret_fingerprint // ""' "$MANIFEST")" != "$(key_fingerprint "$(env_get SESSION_SECRET)")" ]; then
    record WARN "登录密钥 / SESSION_SECRET" "与导出时不同：所有人需要重新登录"
  fi
fi

# ---- report -------------------------------------------------------------------------------------
printf '\n%-6s  %-34s  %s\n' "结果" "检查项 / check" "说明 / detail"
printf '%s\n' "------  ----------------------------------  ------------------------------"
for row in "${ROWS[@]}"; do IFS=$'\t' read -r r c d <<<"$row"; printf '%-6s  %-34s  %s\n' "$r" "$c" "$d"; done
if [ "$FAILS" -gt 0 ]; then printf '\n总体 / overall: FAIL（%s 项失败）\n' "$FAILS"; exit 1; fi
printf '\n总体 / overall: PASS%s\n' "$( [ "$WARNS" -gt 0 ] && printf '（%s 项提示）' "$WARNS")"
