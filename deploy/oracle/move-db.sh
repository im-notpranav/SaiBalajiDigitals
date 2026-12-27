#!/usr/bin/env bash
# Replace the local database (sbd_oms) with a copy of Neon, or with a backup file.
#
#   sudo bash move-db.sh --from-neon               # asks for Neon's DIRECT url (not shown on screen)
#   sudo bash move-db.sh --from-file <x>.dump      # restore one of the nightly backups
#   ... --start                                    # also start the API afterwards
#
# Without --start the API stays stopped: use that for a rehearsal, so a copy never sends
# WhatsApp messages or emails. Neon is only read, never changed.
# It checks the copy by counting the rows of every table on both sides.
set -euo pipefail

ENV_FILE=/etc/sbd/api.env
DB_NAME=sbd_oms
DB_USER=sbd_app
DIR=/var/backups/sbd
APP_API_DIR=/opt/sbd/app/apps/api

MODE=""; FILE=""; START=0
while [ $# -gt 0 ]; do
  case "$1" in
    --from-neon) MODE=neon ;;
    --from-file) MODE=file; FILE="${2:-}"; shift ;;
    --start) START=1 ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
  shift
done
[ -n "$MODE" ] || { sed -n '2,10p' "$0"; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo."; exit 1; }
mkdir -p "$DIR"; chmod 0700 "$DIR"

say() { printf '\n\033[1;34m== %s\033[0m\n' "$*"; }
local_psql() { runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -tA -d "$DB_NAME" "$@"; }

# One query that counts every user table: "schema.table|rows" per line.
COUNT_TABLES_SQL="SELECT string_agg(format('SELECT %L AS t, count(*) AS n FROM %I.%I', schemaname||'.'||relname, schemaname, relname), ' UNION ALL ' ORDER BY schemaname, relname) FROM pg_stat_user_tables"
count_rows() {  # $@ = psql connection args
  local sql
  sql="$(psql -X -tA "$@" -c "$COUNT_TABLES_SQL")"
  # Sorted here, not in SQL, so Neon's and this server's collations cannot order them differently.
  [ -n "$sql" ] && psql -X -tA -F'|' "$@" -c "SELECT t, n FROM ($sql) x" | LC_ALL=C sort
}

SOURCE_COUNTS=""
if [ "$MODE" = neon ]; then
  read -rsp "Neon DIRECT connection URL (Neon console -> Connect, pooling OFF): " NEON_URL; echo
  case "$NEON_URL" in
    *-pooler*) echo "That is the pooled URL. Use the direct one (no '-pooler' in the host)."; exit 1 ;;
    postgres://*|postgresql://*) ;;
    *) echo "That does not look like a Postgres URL."; exit 1 ;;
  esac
  echo "Neon is Postgres $(psql -X -tA "$NEON_URL" -c 'SHOW server_version'); this server's pg_dump is $(pg_dump --version | awk '{print $3}')."
  FILE="$DIR/neon-$(date -u +%Y%m%d-%H%M%SZ).dump"
  say "Copying Neon (read only)"
  pg_dump --format=custom --no-owner --no-privileges --no-comments --dbname="$NEON_URL" --file="$FILE.part"
  mv "$FILE.part" "$FILE"; chmod 0600 "$FILE"
  echo "Saved $(du -h "$FILE" | cut -f1) to $FILE"
  SOURCE_COUNTS="$(count_rows "$NEON_URL")"
else
  [ -f "$FILE" ] || { echo "No such file: $FILE"; exit 1; }
  pg_restore --list "$FILE" > /dev/null || { echo "$FILE is not a readable pg_dump file."; exit 1; }
fi

say "This REPLACES everything in the local database '${DB_NAME}'"
read -rp "Type REPLACE to go on: " ANSWER
[ "$ANSWER" = REPLACE ] || { echo "Stopped. Nothing changed."; exit 1; }

say "Stop the API and recreate the database"
systemctl stop sbd-api 2>/dev/null || true
runuser -u postgres -- dropdb --if-exists --force "$DB_NAME"
runuser -u postgres -- createdb --owner="$DB_USER" "$DB_NAME"
local_psql -c "CREATE EXTENSION IF NOT EXISTS btree_gist" -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements" >/dev/null

say "Restore"
LOG="$DIR/restore-$(date -u +%Y%m%d-%H%M%SZ).log"
# As the superuser, but every object ends up owned by the app login (--role), so migrations work.
if runuser -u postgres -- pg_restore --no-owner --no-privileges --role="$DB_USER" --dbname="$DB_NAME" < "$FILE" 2> "$LOG"; then
  echo "Restored with no errors."
else
  echo "pg_restore reported problems (often harmless, e.g. Neon-only settings). Review them:"
  grep -E "error|ERROR" "$LOG" | head -20 || true
  echo "Full log: $LOG"
fi
local_psql -c "ANALYZE" >/dev/null

say "Check: rows per table"
LOCAL_COUNTS="$(runuser -u postgres -- bash -c "$(declare -f count_rows); COUNT_TABLES_SQL=\"\$1\"; count_rows -d $DB_NAME" _ "$COUNT_TABLES_SQL")"
if [ -n "$SOURCE_COUNTS" ]; then
  DIFF="$(diff <(echo "$SOURCE_COUNTS") <(echo "$LOCAL_COUNTS") || true)"
  if [ -z "$DIFF" ]; then
    echo "All $(echo "$LOCAL_COUNTS" | wc -l) tables match Neon row for row."
  else
    echo "MISMATCH between Neon (<) and this server (>):"; echo "$DIFF"
    echo "Do not switch over. Was something still writing to Neon (Render not suspended)?"
    exit 1
  fi
else
  echo "$LOCAL_COUNTS" | column -t -s'|'
fi

if [ -d "$APP_API_DIR" ]; then
  say "Prisma migration status"
  sudo -u sbd -H bash -c "set -a; . $ENV_FILE; set +a; cd $APP_API_DIR && npx prisma migrate status" || true
fi

if [ "$START" -eq 1 ]; then
  say "Start the API"
  systemctl start sbd-api
  for i in $(seq 1 30); do
    if curl -fsS --max-time 2 "http://127.0.0.1:3001/health" >/dev/null 2>&1; then echo "API is up."; exit 0; fi
    sleep 1
  done
  echo "API did not come up. journalctl -u sbd-api -n 60"; exit 1
else
  echo
  echo "API left STOPPED (rehearsal). Start it only with WHATSAPP_MODE='log', SMTP_HOST and BREVO_API_KEY empty"
  echo "in $ENV_FILE, or with --start on move day after Render is suspended."
fi
