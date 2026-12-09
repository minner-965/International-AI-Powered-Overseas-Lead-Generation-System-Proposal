#!/usr/bin/env bash
# Prepare a fresh Ubuntu 22.04 / 24.04 cloud server for SIM (run as root; safe to run again).
#   curl -fsSLO https://raw.githubusercontent.com/<owner>/<repo>/<branch>/scripts/cloud/server-bootstrap.sh   (public repo)
#   bash server-bootstrap.sh [--branch <branch>] [--repo <https url>] [--dir /opt/sim]
# Does: apt update, base tools, Docker Engine + compose plugin (Docker's official apt repository),
# Docker log rotation, ufw (SSH, 80, 443), 2 GB swap when there is none, automatic security
# updates, /opt/sim/{app,backups,bundles}, clone or update the repository, nightly backup entry.
# A private repository asks for a GitHub token (read-only "Contents" permission is enough); it is
# read without echo, passed to git through the environment and never written to disk.
# Optional: DOCKER_VERSION=5:28.5.2-1~ubuntu.24.04~noble pins docker-ce; SSH_PORT=2222 if sshd is not on 22.
set -euo pipefail

BRANCH="claude/gifted-hypatia-59rtaf"
REPO_URL="https://github.com/minner-965/International-AI-Powered-Overseas-Lead-Generation-System-Proposal.git"
BASE="/opt/sim"
while [ $# -gt 0 ]; do
  case "$1" in
    --branch) BRANCH="$2"; shift 2 ;;
    --repo) REPO_URL="$2"; shift 2 ;;
    --dir) BASE="$2"; shift 2 ;;
    *) echo "未知参数 / unknown option: $1" >&2; exit 1 ;;
  esac
done
APP="$BASE/app"
say() { printf '\n== %s\n' "$*"; }
die() { printf '错误 / Error: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "请用 root 运行（sudo -i）/ run as root"
. /etc/os-release
[ "${ID:-}" = ubuntu ] || die "只支持 Ubuntu 22.04 / 24.04（当前 ${PRETTY_NAME:-unknown}）"
case "${VERSION_ID:-}" in 22.04|24.04) ;; *) echo "提示：未测试的 Ubuntu 版本 ${VERSION_ID:-}，继续" ;; esac
export DEBIAN_FRONTEND=noninteractive

say "1/7 系统软件 / base packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg git jq ufw cron unzip unattended-upgrades >/dev/null
echo "OK"

say "2/7 Docker Engine + Compose（Docker 官方源 / official repository）"
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  if [ -n "${DOCKER_VERSION:-}" ]; then
    apt-get install -y -qq "docker-ce=$DOCKER_VERSION" "docker-ce-cli=$DOCKER_VERSION" containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
  else
    apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
  fi
fi
# Container logs: at most 3 x 10 MB per container (SIM's own services set smaller limits).
if [ ! -f /etc/docker/daemon.json ]; then
  mkdir -p /etc/docker
  printf '{\n  "log-driver": "json-file",\n  "log-opts": {"max-size": "10m", "max-file": "3"}\n}\n' > /etc/docker/daemon.json
  systemctl restart docker
fi
systemctl enable --now docker >/dev/null 2>&1
compose_version="$(docker compose version --short | sed 's/^v//')"
# compose.cloud.yaml uses the !override tag (Compose 2.24.4+).
if [ "$(printf '%s\n2.24.4\n' "$compose_version" | sort -V | head -1)" != 2.24.4 ]; then
  die "Docker Compose $compose_version 太旧，需要 2.24.4 以上：apt-get install --only-upgrade docker-compose-plugin"
fi
echo "$(docker --version)；Compose $compose_version"

say "3/7 防火墙 / firewall (ufw: SSH, 80, 443)"
ufw allow "${SSH_PORT:-22}/tcp" >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null
ufw status | sed -n '1,12p'
echo "云服务商控制台的安全组也要放行 TCP 22、80、443 / open the same ports in the provider's security group"

say "4/7 交换空间 / swap"
if [ -z "$(swapon --show --noheadings)" ]; then
  [ -f /swapfile ] || { fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none; }
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo 'vm.swappiness=10' > /etc/sysctl.d/90-sim-swap.conf; sysctl -q -p /etc/sysctl.d/90-sim-swap.conf
  echo "已创建 2 GB / created"
else echo "已有 / present: $(swapon --show --noheadings | awk '{print $1" "$3}' | head -1)"; fi

say "5/7 自动安全更新 / automatic security updates"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF
echo "OK（只装安全更新，不自动重启 / security updates only, no automatic reboot）"

say "6/7 代码 / repository ($APP, $BRANCH)"
mkdir -p "$BASE/backups" "$BASE/bundles"; chmod 700 "$BASE/backups" "$BASE/bundles"
# git with a token in the environment only (GIT_CONFIG_*), so it never reaches .git/config or the process list.
git_auth() {
  if GIT_TERMINAL_PROMPT=0 git ls-remote --heads "$REPO_URL" >/dev/null 2>&1; then git "$@"; return; fi
  local token header
  read -rsp "仓库是私有的，请输入 GitHub 令牌（不显示，不保存）/ GitHub token: " token; echo
  [ -n "$token" ] || die "没有令牌 / no token"
  header="Authorization: Basic $(printf 'x-access-token:%s' "$token" | base64 -w0)"
  GIT_TERMINAL_PROMPT=0 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraheader GIT_CONFIG_VALUE_0="$header" git "$@"
}
if [ -d "$APP/.git" ]; then
  git -C "$APP" diff --quiet || die "$APP 有本地改动，先处理 / local changes in $APP"
  git_auth -C "$APP" fetch -q origin "$BRANCH"
  git -C "$APP" checkout -q "$BRANCH" 2>/dev/null || git -C "$APP" checkout -q -b "$BRANCH" "origin/$BRANCH"
  git -C "$APP" merge -q --ff-only "origin/$BRANCH"
  echo "已更新 / updated: $(git -C "$APP" log -1 --format='%h %cd' --date=short)"
else
  git_auth clone -q --branch "$BRANCH" "$REPO_URL" "$APP"
  echo "已下载 / cloned: $(git -C "$APP" log -1 --format='%h %cd' --date=short)"
fi

say "7/7 每晚备份 / nightly backup"
export SIM_DIR="$APP" SIM_MODE=docker SIM_BACKUP_DIR="$BASE/backups"
# shellcheck source=scripts/cloud/lib.sh
. "$APP/scripts/cloud/lib.sh"
install_backup_cron

cat <<TXT

服务器准备完成 / server ready.
下一步：在电脑上运行 export-from-windows.ps1，把导出包 scp 到 $BASE/bundles/，然后：
  cd $APP && bash scripts/cloud/import-on-server.sh $BASE/bundles/<导出包>.zip --domain <你的域名>
TXT
