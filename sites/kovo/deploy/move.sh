#!/usr/bin/env bash
# Move KOVO to another server in one go (run from the PC):
#   OLD=root@45.9.190.236 NEW=root@NEW.IP bash sites/kovo/deploy/move.sh
# 1) installs KOVO on NEW, 2) stops OLD, copies /var/lib/kovo and .env, 3) starts NEW.
# Then point the DNS record of the domain to NEW's IP and run deploy.sh once more (VPS=NEW) for HTTPS.
set -euo pipefail
OLD=${OLD:?OLD=root@old-server}
NEW=${NEW:?NEW=root@new-server}
cd "$(dirname "$0")/.."
DOMAIN=$(ssh -o BatchMode=yes "$OLD" "grep -E '^PUBLIC_URL=' /home/kovo/.env | sed 's#.*://##'")
echo "Moving KOVO ($DOMAIN) from $OLD to $NEW"
VPS="$NEW" DOMAIN="$DOMAIN" bash deploy/deploy.sh
ssh -o BatchMode=yes "$OLD" 'systemctl stop kovo && tar -C / -czf /root/kovo-move.tgz var/lib/kovo home/kovo/.env'
scp -q -o BatchMode=yes "$OLD":/root/kovo-move.tgz /tmp/kovo-move.tgz
scp -q -o BatchMode=yes /tmp/kovo-move.tgz "$NEW":/root/kovo-move.tgz
rm -f /tmp/kovo-move.tgz
ssh -o BatchMode=yes "$NEW" 'systemctl stop kovo && tar -C / -xzf /root/kovo-move.tgz && chown -R kovo:kovo /var/lib/kovo && chown root:kovo /home/kovo/.env && chmod 640 /home/kovo/.env && systemctl start kovo && rm /root/kovo-move.tgz'
ssh -o BatchMode=yes "$OLD" 'rm /root/kovo-move.tgz'
echo "Done. Now: DNS $DOMAIN → $(ssh -o BatchMode=yes "$NEW" 'curl -fsS4 --max-time 5 https://api.ipify.org') ; then  VPS=$NEW DOMAIN=$DOMAIN bash sites/kovo/deploy/deploy.sh"
echo "Users' message history is on their devices, so nothing else has to move. Keep $OLD stopped (systemctl disable kovo) once DNS has switched."
