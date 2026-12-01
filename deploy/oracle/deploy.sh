#!/usr/bin/env bash
# Build and (re)start the API on the Oracle server from GitHub.
#
#   sudo bash /opt/sbd/app/deploy/oracle/deploy.sh          # latest main
#   sudo bash /opt/sbd/app/deploy/oracle/deploy.sh <commit>  # a specific commit (roll back code)
#
# Order matters: install -> prisma generate -> migrate deploy -> build -> restart -> health check.
# If any step fails the running API is left alone. Migrations are applied before the new code
# starts, which is what the Render setup never did. A migration cannot be rolled back by this
# script: rolling code back past a migration needs a database restore (docs/oracle-migration.md).
set -euo pipefail

APP_USER=sbd
APP_DIR=/opt/sbd/app
ENV_FILE=/etc/sbd/api.env
REPO="${REPO:-git@github.com:im-notpranav/SaiBalajiDigitals.git}"
BRANCH="${BRANCH:-main}"
REF="${1:-origin/${BRANCH}}"

if [ "$(id -un)" != "$APP_USER" ]; then
  # Run as the app user. Copy this script somewhere that user can read first: on the first
  # deploy it still sits in the admin's home folder, which other users cannot open.
  SELF="$(mktemp /tmp/sbd-deploy.XXXXXX)"
  cp "$0" "$SELF"; chmod 0644 "$SELF"
  # Owned by the app user, or it could not delete the copy (/tmp only lets owners delete).
  chown "$APP_USER" "$SELF"
  exec sudo -u "$APP_USER" -H env REPO="$REPO" BRANCH="$BRANCH" bash "$SELF" "$@"
fi
case "$0" in /tmp/sbd-deploy.*) rm -f "$0" || true ;; esac

say() { printf '\n\033[1;34m== %s\033[0m\n' "$*"; }

say "Code (${REF})"
if [ ! -d "$APP_DIR/.git" ]; then
  git clone --branch "$BRANCH" "$REPO" "$APP_DIR"
fi
cd "$APP_DIR"
git fetch --prune origin
BEFORE="$(git rev-parse --short HEAD)"
git checkout -q --detach "$REF"
git reset -q --hard "$REF"
echo "Was ${BEFORE}, now $(git rev-parse --short HEAD): $(git log -1 --format=%s)"

set -a; . "$ENV_FILE"; set +a

say "Install packages"
npm ci --no-audit --no-fund

say "Database migrations"
cd "$APP_DIR/apps/api"
npx prisma generate
npx prisma migrate deploy

say "Build"
npm run build

say "Restart"
sudo /usr/bin/systemctl restart sbd-api
for i in $(seq 1 30); do
  if curl -fsS --max-time 2 "http://127.0.0.1:${PORT:-3001}/health" >/dev/null 2>&1; then
    echo "API is up (took ${i}s)."
    exit 0
  fi
  sleep 1
done
echo "API did not answer /health within 30s. Last log lines:"
journalctl -u sbd-api -n 60 --no-pager || true
exit 1
