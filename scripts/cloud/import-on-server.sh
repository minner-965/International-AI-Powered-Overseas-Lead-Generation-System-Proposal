#!/usr/bin/env bash
# Import a SIM migration bundle (from export-from-windows.ps1 or export-bundle.sh) on the server.
#   bash scripts/cloud/import-on-server.sh <bundle .zip|.tgz|.7z|folder> [options]
#     --domain <host>    public address, e.g. app.example.com (asked when not given)
#     --https caddy|tunnel  caddy: this server gets a Let's Encrypt certificate (ports 80/443);
#                        tunnel: Cloudflare Tunnel on this server (docs/deploy/CLOUDFLARE_TUNNEL.md)
#     --force            replace a database that already holds data (a safety dump is taken first)
#     --yes              do not ask before replacing existing settings files
#     --skip-build       reuse the image already built
#     --no-start         restore and migrate only; leave the application stopped (rehearsal / dry run)
# Steps: verify checksums -> settings files (.env mode 600) -> server address settings -> build ->
# PostgreSQL only -> restore into an empty database -> strict count check -> file volumes ->
# migrations -> full stack -> verify.sh. Stops at the first failure; the PC stays untouched.
set -euo pipefail
# shellcheck source=scripts/cloud/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

BUNDLE_IN=""; DOMAIN="${SIM_DOMAIN:-}"; HTTPS_MODE="${SIM_HTTPS_MODE:-}"; FORCE=0; YES=0; BUILD=1; START=1
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2 ;;
    --https) HTTPS_MODE="$2"; shift 2 ;;
    --force) FORCE=1; shift ;;
    --yes) YES=1; shift ;;
    --skip-build) BUILD=0; shift ;;
    --no-start) START=0; shift ;;
    -*) die "未知参数 / unknown option: $1" ;;
    *) BUNDLE_IN="$1"; shift ;;
  esac
done
[ -n "$BUNDLE_IN" ] || die "用法 / usage: import-on-server.sh <导出包 bundle> [--domain app.example.com] [--https caddy|tunnel]"
[ -e "$BUNDLE_IN" ] || die "找不到 $BUNDLE_IN"
if [ "$SIM_MODE" = docker ]; then need_root; need_cmd docker "先运行 server-bootstrap.sh"; fi
need_cmd jq; need_cmd sha256sum
cd "$SIM_DIR"
confirm() { [ "$YES" = 1 ] && return 0; local a; read -rp "$1 [y/N] " a; [[ "$a" =~ ^[Yy] ]]; }

say "1/9 解开并校验导出包 / unpack and verify the bundle"
BUNDLE_IN="$(cd "$(dirname "$BUNDLE_IN")" && pwd)/$(basename "$BUNDLE_IN")"
if [ -d "$BUNDLE_IN" ]; then BUNDLE="$BUNDLE_IN"
else
  WORK="${SIM_BUNDLE_DIR:-/opt/sim/bundles}/import-$(date +%Y%m%d-%H%M%S)"; mkdir -p "$WORK"; chmod 700 "$(dirname "$WORK")" "$WORK"
  case "$BUNDLE_IN" in
    *.tgz|*.tar.gz) tar -xzf "$BUNDLE_IN" -C "$WORK" ;;
    *.zip) command -v unzip >/dev/null || apt-get install -y -qq unzip >/dev/null; unzip -q "$BUNDLE_IN" -d "$WORK" ;;
    *.7z) command -v 7z >/dev/null || apt-get install -y -qq 7zip >/dev/null 2>&1 || apt-get install -y -qq p7zip-full >/dev/null
          info "请输入导出时设置的压缩包密码 / enter the archive password"; 7z x -y -o"$WORK" "$BUNDLE_IN" >/dev/null ;;
    *) die "不认识的导出包格式 / unknown bundle type: $BUNDLE_IN" ;;
  esac
  BUNDLE="$(find "$WORK" -maxdepth 2 -name manifest.json -printf '%h\n' | head -1)"
  [ -n "$BUNDLE" ] || die "导出包里没有 manifest.json / not a SIM bundle"
fi
MANIFEST="$BUNDLE/manifest.json"
[ -f "$MANIFEST" ] || die "导出包里没有 manifest.json / not a SIM bundle: $BUNDLE"
[ "$(jq -r .format "$MANIFEST")" = "sim-migration-bundle/1" ] || die "导出包格式不对 / unknown bundle format"
(cd "$BUNDLE" && jq -r '.files[] | "\(.sha256)  \(.path)"' manifest.json | sha256sum -c --quiet --strict) \
  || die "校验值不一致：导出包在传输中损坏，请重新传 / checksum mismatch, copy the bundle again"
info "$(jq '.files|length' "$MANIFEST") 个文件校验通过 / files verified (导出于 / exported $(jq -r .created_at "$MANIFEST"))"
info "源数据库 / source: $(jq -r '.postgres.database + " (PostgreSQL " + .postgres.server_version + ")"' "$MANIFEST")，迁移 / ledger $(jq -r .migration.last_key "$MANIFEST")"

say "2/9 设置文件 / settings files (.env)"
[ -f "$BUNDLE/env/.env" ] || die "导出包里没有 .env"
# Normalised copies (Windows CRLF / BOM removed); the bundle itself stays as verified.
ENVTMP="$(mktemp -d)"; chmod 700 "$ENVTMP"; trap 'rm -rf "$ENVTMP"' EXIT
for f in "${ENV_FILES[@]}"; do if [ -f "$BUNDLE/env/$f" ]; then cp "$BUNDLE/env/$f" "$ENVTMP/$f"; env_normalize "$ENVTMP/$f"; fi; done
KEY="$(env_get MERCHANT_SECRET_KEY "$ENVTMP/.env")"
secret_key_valid "$KEY" || die "导出包 .env 的 MERCHANT_SECRET_KEY 为空或格式不对。不要继续：商家邮箱密码、二步验证、接口密钥都要靠它解密"
[ "$(key_fingerprint "$KEY")" = "$(jq -r .secrets.merchant_secret_key_fingerprint "$MANIFEST")" ] \
  || die "MERCHANT_SECRET_KEY 和导出时记录的不一致 / key fingerprint differs from the manifest"
[ -n "$(env_get SESSION_SECRET "$ENVTMP/.env")" ] || warn "SESSION_SECRET 为空：导入后所有人需要重新登录"
for f in "${ENV_FILES[@]}"; do
  [ -f "$ENVTMP/$f" ] || continue
  dest="$(env_path "$f")"
  if [ -f "$dest" ] && ! cmp -s "$ENVTMP/$f" "$dest"; then
    # Re-running the import must not prompt about the copy it wrote itself (only address keys differ).
    if [ -f "$dest.imported-from" ] && [ "$(cat "$dest.imported-from")" = "$(sha256sum "$ENVTMP/$f" | cut -d' ' -f1)" ]; then continue; fi
    confirm "服务器上已有 $f，用导出包的替换？（旧文件会备份）/ replace existing $f?" || die "已取消 / cancelled"
    cp -p "$dest" "$dest.before-import-$(stamp)"
  fi
  install -m 600 "$ENVTMP/$f" "$dest"
  sha256sum "$ENVTMP/$f" | cut -d' ' -f1 > "$dest.imported-from"; chmod 600 "$dest.imported-from"
  info "$f"
done
if [ -f "$BUNDLE/config/searxng-settings.yml" ] && ! cmp -s "$BUNDLE/config/searxng-settings.yml" "$SIM_DIR/config/searxng/settings.yml"; then
  warn "电脑上的 config/searxng/settings.yml 和仓库版本不同；导出包里的副本在 $BUNDLE/config/，需要时手动对比"
fi

say "3/9 服务器地址设置 / public address settings"
if [ -z "$DOMAIN" ]; then
  DOMAIN="$(env_get SIM_DOMAIN)"
  [ -n "$DOMAIN" ] || read -rp "商家访问的域名（例如 app.example.com）/ public host name: " DOMAIN
fi
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "域名格式不对 / invalid host name: $DOMAIN"
if [ -z "$HTTPS_MODE" ]; then
  read -rp "HTTPS 方式：1 = 本机自动证书 Caddy（推荐），2 = Cloudflare Tunnel [1/2]: " choice
  HTTPS_MODE=caddy; [ "${choice:-1}" = 2 ] && HTTPS_MODE=tunnel
fi
[[ "$HTTPS_MODE" =~ ^(caddy|tunnel)$ ]] || die "--https 只能是 caddy 或 tunnel"
for f in .env .env.phase2; do
  file="$(env_path "$f")"
  [ -f "$file" ] || continue
  env_set SIM_DOMAIN "$DOMAIN" "$file"
  env_set PUBLIC_BASE_URL "https://$DOMAIN" "$file"
  # One proxy hop (Caddy or cloudflared) in front of the workspace: client IP and HTTPS come from it,
  # so the sign-in cookie is sent with Secure (SESSION_COOKIE_SECURE=auto).
  env_set TRUST_PROXY 1 "$file"
  origins="$(env_get ALLOWED_ORIGINS "$file")"
  case ",$origins," in *",$DOMAIN,"*) ;; *) env_set ALLOWED_ORIGINS "${origins:+$origins,}$DOMAIN" "$file" ;; esac
done
# .env.phase7-api is read after .env.phase2 by the web container, so a blank PUBLIC_BASE_URL there would
# win: set the address there too (payment return pages, callback URLs and approval emails use it).
api_file="$(env_path .env.phase7-api)"
[ -f "$api_file" ] && env_set PUBLIC_BASE_URL "https://$DOMAIN" "$api_file"
if [ "$SIM_MODE" = docker ]; then
  # A plain `docker compose ...` in this folder then uses the cloud overlay (and Caddy) as well.
  env_set COMPOSE_FILE "compose.yaml:compose.cloud.yaml"
  env_set COMPOSE_PROFILES "$( [ "$HTTPS_MODE" = caddy ] && echo caddy || echo '')"
fi
info "地址 / address: https://$DOMAIN（$HTTPS_MODE），TRUST_PROXY=1，ALLOWED_ORIGINS 已加入 $DOMAIN"

if [ "$SIM_MODE" = docker ]; then
  say "4/9 构建程序镜像 / build the application image (5–10 分钟 / minutes)"
  if [ "$BUILD" = 1 ]; then compose build demo-dashboard; else info "跳过 / skipped"; fi
fi

say "5/9 只启动数据库 / start PostgreSQL only"
app_stop
[ "$SIM_MODE" = docker ] && compose up -d postgres >/dev/null
db_wait; info "数据库已就绪 / ready"

say "6/9 恢复数据库 / restore the database"
mkdir -p "$SIM_BACKUP_DIR"; chmod 700 "$SIM_BACKUP_DIR"
while IFS=$'\t' read -r name file role; do
  target="$name"; [ "$role" = main ] && target="$(db_main)"
  state="$(db_state "$target")"
  case "$state" in
    missing) info "$target: 新建 / create" ;;
    blank|fresh) info "$target: 空库，重新创建 / empty database, recreated" ;;
    data)
      [ "$FORCE" = 1 ] || die "$target 里已有数据，拒绝覆盖。确认要替换时加 --force（会先备份）/ database holds data; use --force"
      db_dump "$target" > "$SIM_BACKUP_DIR/before-import-$target-$(stamp).dump"
      warn "$target 已有数据，已先备份到 $SIM_BACKUP_DIR 再替换" ;;
  esac
  db_recreate "$target"
  db_restore "$target" "$BUNDLE/$file" || die "恢复 $target 失败 / restore failed"
  info "$target <- $file"
done < <(jq -r '.databases[] | [.name, .file, .role] | @tsv' "$MANIFEST")
bash "$SIM_DIR/scripts/cloud/verify.sh" --manifest "$MANIFEST" --db-only --strict \
  || die "恢复后的数据和导出包不一致，已停止（应用没有启动）/ restored data differs from the bundle"

say "7/9 恢复文件 / file volumes"
for v in $(jq -r '.volumes[]?' "$MANIFEST"); do
  [ -f "$BUNDLE/volumes/$v.tgz" ] || continue
  if [ "$SIM_MODE" = docker ]; then
    name="$(volume_ensure "$v")"
    docker run --rm -v "$name:/data" -v "$BUNDLE/volumes:/backup:ro" --entrypoint tar "$PG_IMAGE" -xzf "/backup/$v.tgz" -C /data
  elif [ "$v" = phase7_runtime ]; then mkdir -p "$SIM_RUNTIME_DIR"; tar -xzf "$BUNDLE/volumes/$v.tgz" -C "$SIM_RUNTIME_DIR"
  else continue; fi
  info "$v"
done

say "8/9 数据库迁移 / migrations"
run_migrations

say "9/9 启动全部服务并检查 / start everything and verify"
if [ "$START" = 0 ]; then
  info "按 --no-start 保持应用停止 / application left stopped"
  bash "$SIM_DIR/scripts/cloud/verify.sh" --manifest "$MANIFEST" --db-only || die "检查未通过 / verification failed"
  exit 0
fi
app_start >/dev/null
PORT="$(env_get DASHBOARD_PORT)"; PORT="${PORT:-3100}"
for _ in $(seq 1 90); do
  curl -s -m 3 "http://127.0.0.1:$PORT/api/health" | grep -q '"service":"sim-leadgen"' && break
  sleep 2
done
sleep 15   # the workers write their readiness files after start-up
bash "$SIM_DIR/scripts/cloud/verify.sh" --manifest "$MANIFEST" || warn "有检查项未通过，见上表；电脑上的系统仍可继续使用（回滚）"
[ "$SIM_MODE" = docker ] && install_backup_cron
cat <<TXT

下一步 / next:
  1. 域名 DNS：A 记录 $DOMAIN -> 本服务器公网 IP$( [ "$HTTPS_MODE" = tunnel ] && printf '（Tunnel 方式：按 docs/deploy/CLOUDFLARE_TUNNEL.md 2B 在本服务器建隧道，服务指向 http://127.0.0.1:%s）' "$PORT")
  2. 打开 https://$DOMAIN 用管理员账号登录（密码和手机验证码不变）
  3. 按 docs/deploy/CLOUD_MIGRATION.md 第 6 节逐项检查收信、发信、企业微信、付款回调
  4. 确认无误后删除导出包：rm -rf $BUNDLE ${BUNDLE_IN%/}
TXT
