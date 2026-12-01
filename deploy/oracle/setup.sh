#!/usr/bin/env bash
# One-time setup of a fresh Oracle Cloud Ubuntu 24.04 server (Ampere A1, arm64) for the SBD OMS API.
#
#   sudo bash setup.sh api.example.com     # with your own subdomain (DNS A record -> this server)
#   sudo bash setup.sh                     # no domain yet: uses <public-ip>.sslip.io
#   sudo bash setup.sh api.example.com oms.example.com   # also serve the website itself here
#
# Safe to run again: each step checks what is already there. It installs Node 22, PostgreSQL,
# Caddy (HTTPS), rclone (backups to R2), fail2ban and automatic security updates; opens ports
# 80/443; creates the `sbd` user, the database, /etc/sbd/api.env and the systemd units.
# It does NOT start the API: fill in /etc/sbd/api.env, then run deploy.sh.
# See docs/oracle-migration.md.
set -euo pipefail

PG_VERSION="${PG_VERSION:-18}"   # must be >= the Neon project's Postgres version (pg_dump rule); Neon runs 18
NODE_MAJOR=22
APP_USER=sbd
APP_HOME=/opt/sbd
ENV_FILE=/etc/sbd/api.env
DB_NAME=sbd_oms
DB_USER=sbd_app
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

say() { printf '\n\033[1;34m== %s\033[0m\n' "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo."; exit 1; }
. /etc/os-release
[ "${ID}" = ubuntu ] || echo "Warning: written for Ubuntu 24.04, found ${PRETTY_NAME}."
[ "$(uname -m)" = aarch64 ] || echo "Note: not an Arm (A1) server ($(uname -m)). Fine, just unexpected."

API_DOMAIN="${1:-}"
if [ -z "$API_DOMAIN" ]; then
  PUBLIC_IP="$(curl -fsS --max-time 10 https://api.ipify.org || true)"
  [ -n "$PUBLIC_IP" ] || { echo "Could not find the public IP. Pass the domain: sudo bash setup.sh api.example.com"; exit 1; }
  API_DOMAIN="${PUBLIC_IP//./-}.sslip.io"
fi
WEB_DOMAIN="${2:-}"
echo "API address will be: https://${API_DOMAIN}"
[ -z "$WEB_DOMAIN" ] || echo "Website address will be: https://${WEB_DOMAIN}"

export DEBIAN_FRONTEND=noninteractive

say "System packages"
apt-get update -y
apt-get upgrade -y
apt-get install -y ca-certificates curl gnupg git jq rclone fail2ban unattended-upgrades \
  iptables-persistent netfilter-persistent debian-keyring debian-archive-keyring apt-transport-https

say "Node.js ${NODE_MAJOR}"
if ! node -v 2>/dev/null | grep -q "^v${NODE_MAJOR}\."; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt-get update -y
  apt-get install -y nodejs
fi
node -v

say "PostgreSQL ${PG_VERSION} (from apt.postgresql.org)"
if [ ! -d "/etc/postgresql/${PG_VERSION}" ]; then
  apt-get install -y postgresql-common
  /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
  apt-get install -y "postgresql-${PG_VERSION}"
fi

# Tuned for this machine's memory. Only listens on localhost: the database is never on the internet.
MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
SHARED_MB=$(( MEM_MB / 4 ));  [ "$SHARED_MB" -gt 4096 ] && SHARED_MB=4096
CACHE_MB=$(( MEM_MB * 3 / 5 ))
cat > "/etc/postgresql/${PG_VERSION}/main/conf.d/sbd.conf" <<EOF
# Written by deploy/oracle/setup.sh for a ${MEM_MB} MB server. Re-run setup.sh to regenerate.
listen_addresses = 'localhost'
max_connections = 50
shared_buffers = ${SHARED_MB}MB
effective_cache_size = ${CACHE_MB}MB
work_mem = 16MB
maintenance_work_mem = 512MB
random_page_cost = 1.1
effective_io_concurrency = 200
wal_compression = on
checkpoint_completion_target = 0.9
# Lists the slowest queries (SELECT * FROM pg_stat_statements ORDER BY total_exec_time DESC).
shared_preload_libraries = 'pg_stat_statements'
pg_stat_statements.track = top
log_min_duration_statement = 500
timezone = 'UTC'
EOF
systemctl restart postgresql

say "Database and app login"
if ! runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='${DB_USER}'" | grep -q 1; then
  # Reuse the password already in the settings file (e.g. after moving to a new Postgres
  # version), so DATABASE_URL keeps working; otherwise make a new one.
  DB_PASS="$(sed -nE "s#^DATABASE_URL='postgresql://${DB_USER}:([^@]+)@.*#\1#p" "$ENV_FILE" 2>/dev/null || true)"
  [ -n "$DB_PASS" ] || DB_PASS="$(openssl rand -hex 24)"
  runuser -u postgres -- psql -v ON_ERROR_STOP=1 -c "CREATE ROLE ${DB_USER} LOGIN PASSWORD '${DB_PASS}'"
  NEW_DB_PASS="$DB_PASS"
fi
if ! runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" | grep -q 1; then
  runuser -u postgres -- psql -v ON_ERROR_STOP=1 -c "CREATE DATABASE ${DB_NAME} OWNER ${DB_USER}"
fi
# Created as superuser so the app login never needs to be one.
runuser -u postgres -- psql -v ON_ERROR_STOP=1 -d "$DB_NAME" \
  -c "CREATE EXTENSION IF NOT EXISTS btree_gist" -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"

say "App user, folders and settings file"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "$APP_HOME" --shell /bin/bash "$APP_USER"
usermod -aG systemd-journal "$APP_USER"   # lets deploy.sh show the API's log when a start fails
install -d -o root -g "$APP_USER" -m 0750 /etc/sbd
install -d -o root -g root -m 0700 /var/backups/sbd
# The built website. deploy.sh (running as the app user) fills it; Caddy only reads it.
install -d -o "$APP_USER" -g "$APP_USER" -m 0755 /srv/sbd-web
if [ ! -f "$ENV_FILE" ]; then
  [ -n "${NEW_DB_PASS:-}" ] || { echo "The database login exists but ${ENV_FILE} is missing. Reset its password with: sudo -u postgres psql -c \"ALTER ROLE ${DB_USER} PASSWORD '<new>'\", then write ${ENV_FILE} from api.env.example."; exit 1; }
  sed -e "s#__DATABASE_URL__#postgresql://${DB_USER}:${NEW_DB_PASS}@127.0.0.1:5432/${DB_NAME}?schema=public\&connection_limit=15#" \
      -e "s#__API_DOMAIN__#${API_DOMAIN}#g" "$HERE/api.env.example" > "$ENV_FILE"
  echo "Wrote ${ENV_FILE}: fill in the empty values before deploying."
elif [ -n "${NEW_DB_PASS:-}" ] && ! grep -q ":${NEW_DB_PASS}@" "$ENV_FILE"; then
  echo "WARNING: a new database password was made but ${ENV_FILE} already exists. Update DATABASE_URL in it by hand."
fi
chown root:"$APP_USER" "$ENV_FILE"; chmod 0640 "$ENV_FILE"

say "GitHub deploy key for ${APP_USER}"
install -d -o "$APP_USER" -g "$APP_USER" -m 0700 "$APP_HOME/.ssh"
if [ ! -f "$APP_HOME/.ssh/id_ed25519" ]; then
  runuser -u "$APP_USER" -- ssh-keygen -t ed25519 -N "" -C "sbd-oracle-deploy" -f "$APP_HOME/.ssh/id_ed25519" >/dev/null
fi
runuser -u "$APP_USER" -- sh -c "ssh-keyscan -t ed25519 github.com >> ~/.ssh/known_hosts 2>/dev/null; sort -u -o ~/.ssh/known_hosts ~/.ssh/known_hosts"

say "systemd units and deploy permission"
install -m 0644 "$HERE/sbd-api.service" /etc/systemd/system/sbd-api.service
install -m 0644 "$HERE/sbd-backup.service" /etc/systemd/system/sbd-backup.service
install -m 0644 "$HERE/sbd-backup.timer" /etc/systemd/system/sbd-backup.timer
install -d -m 0755 /usr/local/lib/sbd
install -m 0755 "$HERE/backup.sh" /usr/local/lib/sbd/backup.sh
cat > /etc/sudoers.d/sbd-deploy <<EOF
${APP_USER} ALL=(root) NOPASSWD: /usr/bin/systemctl restart sbd-api, /usr/bin/systemctl is-active sbd-api
EOF
chmod 0440 /etc/sudoers.d/sbd-deploy
visudo -cf /etc/sudoers.d/sbd-deploy >/dev/null
systemctl daemon-reload
systemctl enable sbd-api.service >/dev/null
systemctl enable --now sbd-backup.timer >/dev/null

say "Caddy (HTTPS in front of the API)"
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi
# Build the new config next to the old one and only swap it in once Caddy accepts it.
sed "s#__API_DOMAIN__#${API_DOMAIN}#g" "$HERE/Caddyfile" > /etc/caddy/Caddyfile.new
if [ -n "$WEB_DOMAIN" ]; then
  { echo; sed "s#__WEB_DOMAIN__#${WEB_DOMAIN}#g" "$HERE/Caddyfile.web"; } >> /etc/caddy/Caddyfile.new
fi
caddy validate --config /etc/caddy/Caddyfile.new --adapter caddyfile >/dev/null
mv -f /etc/caddy/Caddyfile.new /etc/caddy/Caddyfile
systemctl reload caddy || systemctl restart caddy

say "Firewall: allow 80 and 443"
# Oracle's Ubuntu images ship iptables rules ending in REJECT, on top of the console's security
# list. Insert ACCEPT rules above that REJECT and save them so they survive a reboot.
for PORT in 80 443; do
  if ! iptables -C INPUT -p tcp -m state --state NEW --dport "$PORT" -j ACCEPT 2>/dev/null; then
    POS=$(iptables -L INPUT --line-numbers -n | awk '$2=="REJECT"{print $1; exit}')
    if [ -n "$POS" ]; then iptables -I INPUT "$POS" -p tcp -m state --state NEW --dport "$PORT" -j ACCEPT
    else iptables -A INPUT -p tcp -m state --state NEW --dport "$PORT" -j ACCEPT; fi
  fi
done
netfilter-persistent save >/dev/null

say "Security updates, fail2ban, log size"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<EOF
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
systemctl enable --now fail2ban >/dev/null
install -d /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=500M\n' > /etc/systemd/journald.conf.d/sbd.conf
systemctl restart systemd-journald
# SSH: keys only (Oracle's image already does this; make sure).
if grep -qE '^\s*PasswordAuthentication\s+yes' /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf 2>/dev/null; then
  printf 'PasswordAuthentication no\n' > /etc/ssh/sshd_config.d/90-sbd.conf
  systemctl reload ssh || true
fi

say "Done. Next steps"
cat <<EOF
1. Add this key to GitHub as a READ-ONLY deploy key
   (repo -> Settings -> Deploy keys -> Add deploy key, leave "Allow write access" OFF):

$(cat "$APP_HOME/.ssh/id_ed25519.pub")

2. Fill in the empty values:   sudo nano ${ENV_FILE}
   (copy them from Render's Environment tab; keep each value in single quotes)
3. Build and start the API:     sudo bash ${HERE}/deploy.sh
4. Check it:                    curl https://${API_DOMAIN}/health${WEB_DOMAIN:+
5. Website (after deploy.sh):   https://${WEB_DOMAIN}  (add https://${WEB_DOMAIN} to CLIENT_URL first)}
EOF
