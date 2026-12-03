#!/usr/bin/env bash
# From the PC: test, pack and install KOVO on a server.
#   bash sites/kovo/deploy/deploy.sh                               (current VPS)
#   VPS=root@NEW.IP DOMAIN=kovo.example.com bash sites/kovo/deploy/deploy.sh   (another server)
set -euo pipefail
cd "$(dirname "$0")/.."
VPS=${VPS:-root@45.9.190.236}
DOMAIN=${DOMAIN:-kovo.1zayd1.tech}
npm test --silent
TMP=$(mktemp -d)
tar -czf "$TMP/kovo.tgz" server.js package.json lib public scripts
ssh -o BatchMode=yes "$VPS" 'rm -rf /root/kovo-deploy && mkdir -p /root/kovo-deploy'
scp -q -o BatchMode=yes "$TMP/kovo.tgz" deploy/install.sh deploy/kovo.service deploy/nginx-kovo.conf deploy/geo-update.sh "$VPS":/root/kovo-deploy/
ssh -o BatchMode=yes "$VPS" "DOMAIN='$DOMAIN' SUPER_ADMIN_EMAILS='${SUPER_ADMIN_EMAILS:-}' ADMIN_COUNTRIES='${ADMIN_COUNTRIES:-DZ}' bash /root/kovo-deploy/install.sh /root/kovo-deploy/kovo.tgz"
rm -rf "$TMP"
