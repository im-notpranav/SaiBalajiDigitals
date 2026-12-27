#!/usr/bin/env bash
# Nightly database backup: dump -> check it can be read -> keep 3 days on the server -> upload to
# R2 -> delete R2 copies older than BACKUP_KEEP_DAYS (14). Run by sbd-backup.timer as root;
# run it by hand with:  sudo systemctl start sbd-backup   (log: journalctl -u sbd-backup)
#
# Restore one (replaces the current data; asks first):
#   sudo bash /opt/sbd/app/deploy/oracle/move-db.sh --from-file /var/backups/sbd/<file>.dump --start
# For a copy from R2, download it first:  see docs/oracle-migration.md, "Restore a backup".
set -euo pipefail

ENV_FILE=/etc/sbd/api.env
DB_NAME=sbd_oms
DIR=/var/backups/sbd
LOCAL_KEEP_DAYS=3

set -a; . "$ENV_FILE"; set +a

mkdir -p "$DIR"; chmod 0700 "$DIR"
STAMP="$(date -u +%Y%m%d-%H%M%SZ)"
FILE="$DIR/${DB_NAME}-${STAMP}.dump"

# Voice messages stay out: a backup would keep recordings that must be gone after 15 days.
runuser -u postgres -- pg_dump --exclude-table-data='public."ChatVoice"' --format=custom --compress=6 --dbname="$DB_NAME" > "$FILE.part"
pg_restore --list "$FILE.part" > /dev/null   # a dump that cannot be listed is not a backup
mv "$FILE.part" "$FILE"
chmod 0600 "$FILE"
echo "Dumped $(du -h "$FILE" | cut -f1) to $FILE"

find "$DIR" -maxdepth 1 -name "${DB_NAME}-*.dump" -mtime +"$LOCAL_KEEP_DAYS" -delete
find "$DIR" -maxdepth 1 -name "*.part" -mmin +120 -delete

BUCKET="${BACKUP_R2_BUCKET:-${R2_BUCKET:-}}"
if [ -z "$BUCKET" ] || [ -z "${R2_ACCOUNT_ID:-}" ]; then
  echo "R2 not configured: backup kept on this server only."
  exit 0
fi

# rclone reads its remote from environment variables, so no config file holds the keys.
export RCLONE_CONFIG_R2_TYPE=s3
export RCLONE_CONFIG_R2_PROVIDER=Cloudflare
export RCLONE_CONFIG_R2_ENDPOINT="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
export RCLONE_CONFIG_R2_ACCESS_KEY_ID="${BACKUP_R2_ACCESS_KEY_ID:-$R2_ACCESS_KEY_ID}"
export RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="${BACKUP_R2_SECRET_ACCESS_KEY:-$R2_SECRET_ACCESS_KEY}"
export RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true

export RCLONE_CONFIG=/dev/null   # everything is above; stops the "config file not found" notice

REMOTE="r2:${BUCKET}/backups/db"
NAME="$(basename "$FILE")"
# R2 sometimes answers a first upload with "501 Not Implemented"; rclone's retries get past it.
rclone copyto --retries 5 "$FILE" "$REMOTE/$NAME"

# Only trust the copy in R2 if it is there at full size.
LOCAL_SIZE="$(stat -c %s "$FILE")"
REMOTE_SIZE="$(rclone lsf --format s "$REMOTE/$NAME" 2>/dev/null | head -1)"
if [ "$REMOTE_SIZE" != "$LOCAL_SIZE" ]; then
  echo "R2 copy is missing or the wrong size (R2: ${REMOTE_SIZE:-none}, here: ${LOCAL_SIZE}). Old R2 backups were kept."
  exit 1
fi

rclone delete "$REMOTE" --min-age "${BACKUP_KEEP_DAYS:-14}d" --include "${DB_NAME}-*.dump"
echo "Uploaded to ${REMOTE}/${NAME} (${LOCAL_SIZE} bytes, size checked)"
