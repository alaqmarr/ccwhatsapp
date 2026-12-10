#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UPSTREAM_SRC="${SCRIPT_DIR}/deploy/nginx/ccwhatsapp-go-tier1-upstream.conf"
LOCATIONS_SRC="${SCRIPT_DIR}/deploy/nginx/ccwhatsapp-go-tier1-locations.conf"
UPSTREAM_DST="/etc/nginx/conf.d/ccwhatsapp-go-tier1-upstream.conf"
LOCATIONS_DST="/etc/nginx/snippets/ccwhatsapp-go-tier1-locations.conf"

if [ ! -f "$UPSTREAM_SRC" ] || [ ! -f "$LOCATIONS_SRC" ]; then
  echo "ERROR: Nginx Go Tier 1 config files missing under ${SCRIPT_DIR}/deploy/nginx/."
  exit 1
fi

sudo mkdir -p /etc/nginx/conf.d /etc/nginx/snippets /etc/nginx/backups
sudo cp "$UPSTREAM_SRC" "$UPSTREAM_DST"
sudo cp "$LOCATIONS_SRC" "$LOCATIONS_DST"

RAW_MATCHES="$(
  sudo grep -RlE "proxy_pass[[:space:]]+http://(127\.0\.0\.1|localhost|\[::1\]):3007\b" /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null \
    | grep -vE 'ccwhatsapp-go-tier1-|\.bak' || true
)"
if [ -z "$RAW_MATCHES" ]; then
  RAW_MATCHES="$(
    sudo grep -RlE ":3007\b" /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null \
      | grep -vE 'ccwhatsapp-go-tier1-|\.bak' || true
  )"
fi

mapfile -t TARGET_SITES < <(
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    readlink -f "$f" 2>/dev/null || printf '%s\n' "$f"
  done <<< "$RAW_MATCHES" | sort -u
)

if [ "${#TARGET_SITES[@]}" -eq 0 ]; then
  echo "ERROR: Could not locate any Nginx site config proxying to port 3007 under /etc/nginx/sites-enabled or /etc/nginx/conf.d."
  exit 1
fi

declare -A BACKUPS_BY_SITE=()
TS="$(date +%Y%m%d_%H%M%S)"
MODIFIED_SITES=()

for site in "${TARGET_SITES[@]}"; do
  [ -f "$site" ] || continue
  backup_file="/etc/nginx/backups/$(basename "$site").${TS}.bak"
  sudo cp "$site" "$backup_file"
  BACKUPS_BY_SITE["$site"]="$backup_file"

  if ! sudo grep -q "ccwhatsapp-go-tier1-locations.conf" "$site"; then
    sudo node -e '
      const fs = require("fs");
      const filePath = process.argv[1];
      let content = fs.readFileSync(filePath, "utf8");
      const incLine = "    include /etc/nginx/snippets/ccwhatsapp-go-tier1-locations.conf;";
      const serverRe = /(server\s*\{[\s\S]*?\n\})/g;
      let updated = false;
      content = content.replace(serverRe, (block) => {
        if (!/proxy_pass\s+http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):3007\b/.test(block)) {
          return block;
        }
        const nextBlock = block.replace(/([ \t]*location\s+\/\s*\{)/, incLine + "\n$1");
        if (nextBlock !== block) {
          updated = true;
        }
        return nextBlock;
      });
      if (!updated) {
        content = content.replace(/([ \t]*location\s+\/\s*\{)/, incLine + "\n$1");
      }
      fs.writeFileSync(filePath, content, "utf8");
    ' "$site"
  fi
  MODIFIED_SITES+=("$site")
done

if ! sudo nginx -t; then
  echo "ERROR: nginx -t failed; restoring backups..."
  for site in "${!BACKUPS_BY_SITE[@]}"; do
    sudo cp "${BACKUPS_BY_SITE[$site]}" "$site"
  done
  sudo rm -f "$UPSTREAM_DST" "$LOCATIONS_DST"
  sudo nginx -t || true
  exit 1
fi

sudo systemctl reload nginx
echo "SUCCESS: Fail-safe Nginx Tier 1/2/3 routing enabled (/api/* & /l/* -> Go 3070 primary, Next.js 3007 backup) in:"
for site in "${MODIFIED_SITES[@]}"; do
  echo "  - ${site}"
done
