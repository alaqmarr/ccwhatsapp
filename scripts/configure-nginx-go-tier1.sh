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

TARGET_SITE="$(grep -rlE "chat\.ccapl\.cc|127\.0\.0\.1:3007" /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null | head -n 1 || true)"
if [ -z "$TARGET_SITE" ]; then
  echo "ERROR: Could not locate Nginx site config for chat.ccapl.cc / 127.0.0.1:3007."
  exit 1
fi

BACKUP_FILE="/etc/nginx/backups/$(basename "$TARGET_SITE").$(date +%Y%m%d_%H%M%S).bak"
sudo cp "$TARGET_SITE" "$BACKUP_FILE"

if ! sudo grep -q "ccwhatsapp-go-tier1-locations.conf" "$TARGET_SITE"; then
  sudo node -e '
    const fs = require("fs");
    const filePath = process.argv[1];
    let content = fs.readFileSync(filePath, "utf8");
    const incLine = "    include /etc/nginx/snippets/ccwhatsapp-go-tier1-locations.conf;";
    const serverRe = /(server\s*\{[\s\S]*?\n\})/g;
    let updated = false;
    content = content.replace(serverRe, (block) => {
      if (updated) return block;
      if (!/proxy_pass\s+http:\/\/(?:127\.0\.0\.1|localhost):3007/.test(block)) {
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
  ' "$TARGET_SITE"
fi

if ! sudo nginx -t; then
  echo "ERROR: nginx -t failed; restoring ${BACKUP_FILE}..."
  sudo cp "$BACKUP_FILE" "$TARGET_SITE"
  sudo rm -f "$UPSTREAM_DST" "$LOCATIONS_DST"
  sudo nginx -t
  exit 1
fi

sudo systemctl reload nginx
echo "SUCCESS: Fail-safe Nginx Tier 1 routing enabled in ${TARGET_SITE} (Go 3070 primary, Next.js 3007 backup)."
