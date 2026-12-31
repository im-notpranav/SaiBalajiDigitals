#!/usr/bin/env bash
# Build and (re)start the API on the Oracle server from GitHub.
#
#   sudo bash /opt/sbd/app/deploy/oracle/deploy.sh          # latest main
#   sudo bash /opt/sbd/app/deploy/oracle/deploy.sh <commit>  # a specific commit (roll back code)
#
# Order matters: install -> prisma generate -> build -> migrate deploy -> restart -> health check.
# If install or build fails, the database is untouched and the running API is left alone. But the
# new files are already on disk, so fix the fault and run this again, or run it with the last good
# commit: a restart before that would start whatever was built. Migrations are applied last before
# the restart, so the old code runs on the new database only for that moment. A migration cannot be rolled back by this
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

WEB_ROOT=/srv/sbd-web   # exists only when setup.sh was given a website domain

# Copy the built website to where Caddy serves it. Old hashed files stay for 30 days, so a page
# someone already has open can still load its pieces; index.html goes last, so nobody gets a
# page whose files are not there yet.
publish_web() {
  local dist="$APP_DIR/apps/web/dist"
  [ -d "$WEB_ROOT" ] && [ -f "$dist/index.html" ] || return 0
  say "Publish website"
  mkdir -p "$WEB_ROOT/assets"
  cp -a "$dist/assets/." "$WEB_ROOT/assets/"
  find "$dist" -mindepth 1 -maxdepth 1 ! -name assets ! -name index.html ! -name _headers ! -name _redirects \
    -exec cp -a {} "$WEB_ROOT/" \;
  cp "$dist/index.html" "$WEB_ROOT/index.html.new"
  mv -f "$WEB_ROOT/index.html.new" "$WEB_ROOT/index.html"
  find "$WEB_ROOT/assets" -type f -mtime +30 -delete
  echo "Website updated."
}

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
# Build tools (vite, its plugins) are devDependencies, and NODE_ENV=production from the
# settings file would make npm skip them.
npm ci --include=dev --no-audit --no-fund

say "Build"
cd "$APP_DIR/apps/api"
npx prisma generate
npm run build
if [ -d "$WEB_ROOT" ]; then
  (cd "$APP_DIR" && npm run build -w @sb-oms/web)
fi

say "Database migrations"
npx prisma migrate deploy

say "Restart"
sudo /usr/bin/systemctl restart sbd-api
for i in $(seq 1 30); do
  if curl -fsS --max-time 2 "http://127.0.0.1:${PORT:-3001}/health" >/dev/null 2>&1; then
    echo "API is up (took ${i}s)."
    publish_web
    exit 0
  fi
  sleep 1
done
echo "API did not answer /health within 30s. Last log lines:"
journalctl -u sbd-api -n 60 --no-pager || true
exit 1
