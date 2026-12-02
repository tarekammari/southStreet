#!/usr/bin/env bash
# Runs ON THE SERVER as root. Same script for the first install, every update, and a move to a new server.
#   DOMAIN=kovo.1zayd1.tech bash install.sh <kovo.tgz>
# Needs: Ubuntu/Debian, Node.js >= 22.13, nginx, certbot. Everything KOVO keeps is in /var/lib/kovo + /home/kovo/.env.
set -euo pipefail
BUNDLE=${1:?bundle}
HERE=$(cd "$(dirname "$0")" && pwd)
DOMAIN=${DOMAIN:-kovo.1zayd1.tech}
PORT=${PORT:-3400}
APP_USER=kovo
APP=/home/$APP_USER/app
ENVF=/home/$APP_USER/.env

node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' || { echo "Node.js >= 22.13 is required"; exit 1; }
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/$APP_USER --shell /usr/sbin/nologin "$APP_USER"
chmod 750 /home/$APP_USER
mkdir -p /var/lib/kovo && chown $APP_USER:$APP_USER /var/lib/kovo && chmod 750 /var/lib/kovo

# ---- code: new release folder, then atomic switch (5 kept for rollback) ----
REL=/home/$APP_USER/releases/$(date +%Y%m%d-%H%M%S)
mkdir -p "$REL"
tar -xzf "$BUNDLE" -C "$REL"
chown -R root:$APP_USER "$REL"; chmod -R g+rX,o-rwx "$REL"
ln -sfn "$REL" "$APP.new" && mv -Tf "$APP.new" "$APP"
ls -1dt /home/$APP_USER/releases/* | tail -n +6 | xargs -r rm -rf

# ---- settings: created once, never overwritten ----
if [ ! -f "$ENVF" ]; then
  # Reuse the call relay (coturn) already on this server, if South Street set one up.
  TURN_URLS=""; TURN_SECRET=""
  for f in /home/southstreet/app/.env /home/southstreet/.env; do
    [ -f "$f" ] || continue
    TURN_URLS=$(grep -E '^TURN_URLS=' "$f" | tail -1 | cut -d= -f2- || true)
    TURN_SECRET=$(grep -E '^TURN_SECRET=' "$f" | tail -1 | cut -d= -f2- || true)
    [ -n "$TURN_URLS" ] && break
  done
  cat > "$ENVF" <<EOF
NODE_ENV=production
PORT=$PORT
HOST=127.0.0.1
APP_NAME=KOVO
PUBLIC_URL=https://$DOMAIN
DATA_DIR=/var/lib/kovo
APP_SECRET=$(openssl rand -hex 32)
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
# Sign in with e-mail (one-time links). Gmail: SMTP_HOST=smtp.gmail.com SMTP_PORT=465, SMTP_PASS = an app password.
SMTP_HOST=
SMTP_PORT=465
SMTP_USER=
SMTP_PASS=
MAIL_FROM=
# The only Super Admin(s). Changing it needs a restart; nothing in the app can add one.
SUPER_ADMIN_EMAILS=${SUPER_ADMIN_EMAILS:-}
# Countries (ISO codes, comma separated) the admin dashboard can be opened from.
ADMIN_COUNTRIES=${ADMIN_COUNTRIES:-DZ}
TURN_URLS=$TURN_URLS
TURN_SECRET=$TURN_SECRET
TERMS_VERSION=1
INBOX_DAYS=30
MAX_BLOB_MB=25
EOF
fi
chown root:$APP_USER "$ENVF"; chmod 640 "$ENVF"

# ---- service + monthly IP→country refresh ----
install -m 644 "$HERE/kovo.service" /etc/systemd/system/kovo.service
install -m 755 "$HERE/geo-update.sh" /usr/local/sbin/kovo-geo-update
cat > /etc/systemd/system/kovo-geo.service <<'EOF'
[Unit]
Description=KOVO: refresh the IP to country list
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/kovo-geo-update
EOF
cat > /etc/systemd/system/kovo-geo.timer <<'EOF'
[Unit]
Description=KOVO: refresh the IP to country list monthly
[Timer]
OnCalendar=*-*-03 04:00
Persistent=true
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now kovo-geo.timer >/dev/null
systemctl enable kovo >/dev/null
[ -f /var/lib/kovo/geo/country.csv.gz ] || /usr/local/sbin/kovo-geo-update || true
systemctl restart kovo

# ---- nginx + HTTPS ----
mkdir -p /var/www/letsencrypt
CONF=/etc/nginx/sites-available/kovo
sed -e "s/__DOMAIN__/$DOMAIN/g" -e "s/__PORT__/$PORT/g" "$HERE/nginx-kovo.conf" > "$CONF.http"
if [ -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then sed 's/^#HTTPS#//' "$CONF.http" > "$CONF"; else cp "$CONF.http" "$CONF"; fi
rm -f "$CONF.http"
ln -sfn "$CONF" /etc/nginx/sites-enabled/kovo
nginx -t && systemctl reload nginx
if [ ! -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
  if certbot certonly --webroot -w /var/www/letsencrypt -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring --quiet; then
    sed -e "s/__DOMAIN__/$DOMAIN/g" -e "s/__PORT__/$PORT/g" -e 's/^#HTTPS#//' "$HERE/nginx-kovo.conf" > "$CONF"
    nginx -t && systemctl reload nginx
    echo "HTTPS ready: https://$DOMAIN"
  else
    echo "No certificate yet: add the DNS record  $DOMAIN  A  $(curl -fsS4 --max-time 5 https://api.ipify.org || echo '<server IP>')  and run install.sh again."
  fi
fi

# ---- health ----
for i in $(seq 1 15); do
  if curl -fsS -A 'KOVO-HealthCheck/1.0' "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then echo "KOVO is up ($REL)"; exit 0; fi
  sleep 1
done
echo "KOVO did not answer on :$PORT"; journalctl -u kovo -n 40 --no-pager; exit 1
