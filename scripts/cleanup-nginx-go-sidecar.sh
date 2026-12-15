#!/usr/bin/env bash
set -Eeuo pipefail

UPSTREAM_DST="/etc/nginx/conf.d/ccwhatsapp-go-tier1-upstream.conf"
LOCATIONS_DST="/etc/nginx/snippets/ccwhatsapp-go-tier1-locations.conf"

sudo mkdir -p /etc/nginx/backups
TS="$(date +%Y%m%d_%H%M%S)"
declare -A BACKUPS_BY_SITE=()
MODIFIED_SITES=()

RAW_MATCHES="$(
  sudo grep -RlE "ccwhatsapp-go-tier1-locations\.conf|ccwhatsapp_go_tier1" /etc/nginx/sites-available /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null \
    | grep -vE '\.bak$' || true
)"

mapfile -t TARGET_SITES < <(
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    [ "$f" = "$UPSTREAM_DST" ] && continue
    [ "$f" = "$LOCATIONS_DST" ] && continue
    readlink -f "$f" 2>/dev/null || printf '%s\n' "$f"
  done <<< "$RAW_MATCHES" | sort -u
)

for site in "${TARGET_SITES[@]}"; do
  [ -f "$site" ] || continue
  backup_file="/etc/nginx/backups/$(basename "$site").cleanup-${TS}.bak"
  sudo cp "$site" "$backup_file"
  BACKUPS_BY_SITE["$site"]="$backup_file"

  sudo node -e '
    const fs = require("fs");
    const filePath = process.argv[1];
    const raw = fs.readFileSync(filePath, "utf8");
    const cleaned = raw
      .split(/\r?\n/)
      .filter((line) => !line.includes("ccwhatsapp-go-tier1-locations.conf"))
      .join("\n");
    fs.writeFileSync(filePath, cleaned, "utf8");
  ' "$site"
  MODIFIED_SITES+=("$site")
done

UPSTREAM_BAK=""
LOCATIONS_BAK=""

if [ -f "$UPSTREAM_DST" ]; then
  UPSTREAM_BAK="/etc/nginx/backups/ccwhatsapp-go-tier1-upstream.conf.${TS}.bak"
  sudo cp "$UPSTREAM_DST" "$UPSTREAM_BAK"
  sudo rm -f "$UPSTREAM_DST"
fi

if [ -f "$LOCATIONS_DST" ]; then
  LOCATIONS_BAK="/etc/nginx/backups/ccwhatsapp-go-tier1-locations.conf.${TS}.bak"
  sudo cp "$LOCATIONS_DST" "$LOCATIONS_BAK"
  sudo rm -f "$LOCATIONS_DST"
fi

if ! sudo nginx -t; then
  echo "ERROR: nginx -t failed after sidecar cleanup; restoring backups..."
  for site in "${!BACKUPS_BY_SITE[@]}"; do
    sudo cp "${BACKUPS_BY_SITE[$site]}" "$site"
  done
  if [ -n "$UPSTREAM_BAK" ] && [ -f "$UPSTREAM_BAK" ]; then
    sudo cp "$UPSTREAM_BAK" "$UPSTREAM_DST"
  fi
  if [ -n "$LOCATIONS_BAK" ] && [ -f "$LOCATIONS_BAK" ]; then
    sudo cp "$LOCATIONS_BAK" "$LOCATIONS_DST"
  fi
  sudo nginx -t || true
  exit 1
fi

sudo systemctl reload nginx
echo "SUCCESS: Removed legacy Go port 3070 Nginx routing. All traffic routes directly to 127.0.0.1:3007."
if [ "${#MODIFIED_SITES[@]}" -gt 0 ]; then
  echo "Cleaned site configs:"
  for site in "${MODIFIED_SITES[@]}"; do
    echo "  - ${site}"
  done
fi
