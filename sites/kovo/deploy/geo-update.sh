#!/usr/bin/env bash
# Downloads the free DB-IP "IP to Country Lite" list (CC BY 4.0) into /var/lib/kovo/geo/ and restarts KOVO.
# Run by install.sh and monthly by kovo-geo.timer.
set -euo pipefail
DIR=/var/lib/kovo/geo
mkdir -p "$DIR"
TMP=$(mktemp)
for m in "$(date +%Y-%m)" "$(date -d '-1 month' +%Y-%m)"; do
  if curl -fsSL --max-time 120 -o "$TMP" "https://download.db-ip.com/free/dbip-country-lite-$m.csv.gz" && gzip -t "$TMP"; then
    install -o kovo -g kovo -m 640 "$TMP" "$DIR/country.csv.gz"
    rm -f "$TMP"
    echo "IP→country data: $m"
    systemctl try-restart kovo || true
    exit 0
  fi
done
rm -f "$TMP"
echo "Could not download the IP→country list; keeping the previous one (if any)." >&2
exit 1
