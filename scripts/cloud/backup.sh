#!/usr/bin/env bash
# Nightly SIM backup on the server: database dump (custom format) and the data-exchange files.
# Installed as /etc/cron.d/sim-backup by import-on-server.sh / server-bootstrap.sh (03:17 daily).
#   bash scripts/cloud/backup.sh            backup now; keeps SIM_BACKUP_KEEP_DAYS days (default 14)
# Files: $SIM_BACKUP_DIR/sim-<db>-YYYYMMDD-HHMM.dump and sim-files-YYYYMMDD-HHMM.tgz (default /opt/sim/backups).
# The backups contain no .env: keep MERCHANT_SECRET_KEY separately (password manager), or the
# encrypted mailbox passwords in a restored dump cannot be read.
set -euo pipefail
# shellcheck source=scripts/cloud/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

KEEP_DAYS="${SIM_BACKUP_KEEP_DAYS:-14}"
if [ ! -f "$ENV_FILE" ]; then echo "$(date '+%F %T') 尚未安装，跳过备份 / not installed yet ($ENV_FILE missing)"; exit 0; fi
cd "$SIM_DIR"
mkdir -p "$SIM_BACKUP_DIR"; chmod 700 "$SIM_BACKUP_DIR"
umask 077
DB="$(db_main)"; TS="$(stamp)"
OUT="$SIM_BACKUP_DIR/sim-$DB-$TS.dump"

db_dump "$DB" > "$OUT.partial"
# A dump that pg_restore cannot list is not a backup.
if [ "$SIM_MODE" = docker ]; then pg_tool pg_restore --list < "$OUT.partial" >/dev/null
else pg_restore --list "$OUT.partial" >/dev/null; fi
mv "$OUT.partial" "$OUT"

FILES="$SIM_BACKUP_DIR/sim-files-$TS.tgz"
if [ "$SIM_MODE" = docker ]; then
  vol="$(volume_name phase7_runtime)"
  if [ -n "$vol" ]; then
    docker run --rm -v "$vol:/data:ro" -v "$SIM_BACKUP_DIR:/backup" --entrypoint tar "$PG_IMAGE" -czf "/backup/$(basename "$FILES")" -C /data .
  fi
elif [ -d "$SIM_RUNTIME_DIR" ]; then tar -czf "$FILES" -C "$SIM_RUNTIME_DIR" .; fi

# Rotation: only files this script wrote.
find "$SIM_BACKUP_DIR" -maxdepth 1 -type f \( -name 'sim-*.dump' -o -name 'sim-files-*.tgz' \) -mtime "+$KEEP_DAYS" -delete
echo "$(date '+%F %T') 备份完成 / backup done: $OUT ($(du -h "$OUT" | cut -f1)); 保留 / kept: $(find "$SIM_BACKUP_DIR" -maxdepth 1 -name 'sim-*.dump' | wc -l) 份"

# Off-site copy (optional). A copy on another machine survives a lost server. Examples:
#   rclone copy "$OUT" remote:sim-backups/        # after `rclone config` (S3, OSS, COS, Backblaze ...)
#   scp -q "$OUT" backup@other-host:/srv/sim-backups/
# Add one line here, test it once by hand, and keep MERCHANT_SECRET_KEY somewhere other than the copy.
