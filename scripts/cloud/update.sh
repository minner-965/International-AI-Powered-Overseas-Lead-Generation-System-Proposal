#!/usr/bin/env bash
# Update SIM on the cloud server: backup -> new code -> build -> migrations -> restart -> verify.
#   cd /opt/sim/app && bash scripts/cloud/update.sh [--no-pull]
# Private repository: run `bash scripts/cloud/server-bootstrap.sh` first (asks for the token and
# updates the code), then `bash scripts/cloud/update.sh --no-pull`.
set -euo pipefail
# shellcheck source=scripts/cloud/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need_root
[ -f "$ENV_FILE" ] || die "还没有导入 / not imported yet ($ENV_FILE missing)"
cd "$SIM_DIR"

say "1/5 先备份 / backup first"
bash "$SIM_DIR/scripts/cloud/backup.sh"
if [ "${1:-}" != --no-pull ]; then
  say "2/5 拉取代码 / git pull"
  GIT_TERMINAL_PROMPT=0 git pull --ff-only || die "拉取失败；私有仓库请先运行 server-bootstrap.sh 再加 --no-pull"
fi
say "3/5 构建 / build"
compose build demo-dashboard
say "4/5 数据库迁移 / migrations"
app_stop
compose up -d postgres >/dev/null; db_wait
run_migrations
say "5/5 启动并检查 / start and verify"
compose up -d
sleep 30
bash "$SIM_DIR/scripts/cloud/verify.sh"
